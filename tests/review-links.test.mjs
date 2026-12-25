import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const context = vm.createContext({});
vm.runInContext(
  await readFile(new URL("../review-links.js", import.meta.url), "utf8"),
  context,
);
const links = context.FishReviewLinks;
const plain = (value) => JSON.parse(JSON.stringify(value));
const frozen = (value) => {
  if (value && typeof value === "object") {
    Object.values(value).forEach(frozen);
    Object.freeze(value);
  }
  return value;
};
const study = (id, changes = {}) => ({
  id,
  section: "2 Bioaccumulation",
  ref: "Example et al., 2020",
  toxicant_name: "polystyrene",
  scientific_name_reported: "Danio rerio",
  exposure_concentration: "1",
  concentration_unit: "mg/L",
  exposure_duration: "7 days",
  ...changes,
});
const row = (changes = {}) => ({
  section: "2 Bioaccumulation",
  ref: "Example et al., 2020",
  toxicant_name: "polystyrene",
  scientific_name_reported: "Danio rerio",
  study_ids: ["S1"],
  link_status: "clear",
  verification_status: "미검증",
  concentration_text: "1 mg/L",
  duration_text: "7 days",
  quantitative_result: "ND",
  ...changes,
});

test("cross-section links are excluded only from a derived view; raw records remain unchanged", () => {
  const input = frozen(row({ study_ids: ["S1", "S34"] }));
  const studies = frozen([
    study("S1"),
    study("S34", { section: "6 Neurotoxicity" }),
  ]);
  const before = JSON.stringify({ input, studies });
  const audit = plain(links.auditRow(input, studies));
  assert.equal(audit.status, "filtered");
  assert.deepEqual(audit.original_study_ids, ["S1", "S34"]);
  assert.deepEqual(audit.resolved_ids, ["S1"]);
  assert.deepEqual(audit.rejected[0].codes, ["section_mismatch"]);
  assert.equal(audit.requires_review, true);
  assert.equal(JSON.stringify({ input, studies }), before);
});

test("resolution is not tied to a paper number, study ID, or array order", () => {
  const input = row({ study_ids: ["study-z", "study-a"] });
  const audit = plain(
    links.auditRow(input, [
      study("study-a"),
      study("study-z", { section: "5 Immunity" }),
    ]),
  );
  assert.deepEqual(audit.resolved_ids, ["study-a"]);
  assert.deepEqual(
    audit.rejected.map((value) => value.id),
    ["study-z"],
  );
});

test("an absent study ID is diagnosed without creating a replacement", () => {
  const audit = plain(
    links.auditRow(row({ study_ids: ["missing"] }), [study("S1")]),
  );
  assert.equal(audit.status, "unresolved");
  assert.deepEqual(audit.resolved_ids, []);
  assert.deepEqual(audit.candidate_ids, ["S1"]);
  assert.deepEqual(audit.rejected[0].codes, ["missing_study"]);
  assert.ok(
    audit.warnings.some((warning) => warning.code === "unrecorded_candidate"),
  );
});

test("reference, toxicant and organism contradictions are not treated as aliases", () => {
  for (const [field, value, code] of [
    ["ref", "Different et al., 2020", "reference_mismatch"],
    ["toxicant_name", "polyethylene", "toxicant_mismatch"],
    ["scientific_name_reported", "Oryzias latipes", "organism_mismatch"],
  ]) {
    const audit = plain(
      links.auditRow(row(), [study("S1", { [field]: value })]),
    );
    assert.deepEqual(audit.resolved_ids, []);
    assert.ok(audit.rejected[0].codes.includes(code));
  }
});

test("missing and NR identity fields are not wildcards", () => {
  for (const field of [
    "section",
    "ref",
    "toxicant_name",
    "scientific_name_reported",
  ]) {
    const audit = plain(links.auditRow(row({ [field]: "NR" }), [study("S1")]));
    assert.deepEqual(audit.resolved_ids, []);
    assert.equal(audit.requires_review, true);
  }
});

test("same citation with multiple exposure conditions remains ambiguous even with one recorded ID", () => {
  const audit = plain(
    links.auditRow(row(), [
      study("S1"),
      study("S2", {
        exposure_concentration: "10",
        exposure_duration: "14 days",
      }),
    ]),
  );
  assert.equal(audit.status, "ambiguous");
  assert.deepEqual(audit.resolved_ids, []);
  assert.deepEqual(audit.compatible_ids, ["S1"]);
  assert.deepEqual(audit.candidate_ids, ["S1", "S2"]);
  assert.ok(
    audit.warnings.some((warning) => warning.code === "multiple_candidates"),
  );
});

test("multiple references and abbreviated year lists are not silently assigned", () => {
  for (const citation of [
    "Example et al., 2020; Another et al., 2021",
    "Example et al., 2020a, 2020b",
  ]) {
    const audit = plain(
      links.auditRow(row({ ref: citation }), [study("S1", { ref: citation })]),
    );
    assert.equal(audit.status, "ambiguous");
    assert.deepEqual(audit.resolved_ids, []);
    assert.ok(
      audit.warnings.some((warning) => warning.code === "multiple_references"),
    );
  }
});

test("an explicitly unclear source link stays unconfirmed even with a unique candidate", () => {
  const audit = plain(
    links.auditRow(row({ link_status: "unclear" }), [study("S1")]),
  );
  assert.equal(audit.status, "ambiguous");
  assert.deepEqual(audit.resolved_ids, []);
  assert.ok(
    audit.warnings.some((warning) => warning.code === "source_link_unclear"),
  );
});

test("human verification is preserved and a contradiction is shown separately", () => {
  const input = frozen(
    row({ study_ids: ["S1", "S2"], verification_status: "검증 완료" }),
  );
  const audit = plain(
    links.auditRow(input, [
      study("S1"),
      study("S2", { section: "6 Neurotoxicity" }),
    ]),
  );
  assert.equal(input.verification_status, "검증 완료");
  assert.equal(audit.original_verification_status, "검증 완료");
  assert.equal(audit.derived_human_verified, false);
  assert.deepEqual(audit.resolved_ids, ["S1"]);
  assert.ok(
    audit.warnings.some((warning) => warning.code === "verification_conflict"),
  );
});

test("an agreeing human-verified link retains its status without a new verification claim", () => {
  const input = row({ verification_status: "verified" });
  const audit = plain(links.auditRow(input, [study("S1")]));
  assert.equal(audit.status, "matched");
  assert.equal(audit.original_verification_status, "verified");
  assert.equal(audit.derived_human_verified, false);
  assert.equal(audit.requires_review, false);
});

test("pending review labels are preserved but are not described as a completed human verification", () => {
  const input = row({
    study_ids: ["S1", "S2"],
    verification_status: "확인 필요",
  });
  const audit = plain(
    links.auditRow(input, [
      study("S1"),
      study("S2", { section: "6 Neurotoxicity" }),
    ]),
  );
  assert.equal(audit.original_verification_status, "확인 필요");
  assert.ok(
    !audit.warnings.some((warning) => warning.code === "verification_conflict"),
  );
});

test("a unique unrecorded candidate is a suggestion only", () => {
  const audit = plain(links.auditRow(row({ study_ids: [] }), [study("S1")]));
  assert.deepEqual(audit.original_study_ids, []);
  assert.deepEqual(audit.candidate_ids, ["S1"]);
  assert.deepEqual(audit.resolved_ids, []);
  assert.equal(audit.status, "unresolved");
});

test("duplicate study IDs cannot be resolved by taking the last record", () => {
  const audit = plain(
    links.auditRow(row(), [
      study("S1"),
      study("S1", { section: "6 Neurotoxicity" }),
    ]),
  );
  assert.deepEqual(audit.resolved_ids, []);
  assert.deepEqual(audit.rejected[0].codes, ["duplicate_study_id"]);
});

test("invalid stored ID shapes remain visible and never produce a resolved connection", () => {
  for (const ids of ["S1", ["S1", null], ["S1", 7]]) {
    const audit = plain(links.auditRow(row({ study_ids: ids }), [study("S1")]));
    assert.deepEqual(audit.original_study_ids, ids);
    assert.deepEqual(audit.resolved_ids, []);
    assert.ok(
      audit.warnings.some((warning) => warning.code === "invalid_study_ids"),
    );
  }
});

test("author synthesis with no recorded citation is not forced onto a study", () => {
  const audit = plain(
    links.auditRow(
      row({ ref: "", study_ids: [], evidence_type: "Synthesized evidence" }),
      [study("S1")],
    ),
  );
  assert.equal(audit.status, "not_applicable");
  assert.equal(audit.requires_review, false);
  assert.deepEqual(audit.resolved_ids, []);
});

test("format-only case and whitespace variation can match while values are preserved", () => {
  const input = row({
    section: " 2  BIOACCUMULATION ",
    ref: "[Example et al., 2020]",
    scientific_name_reported: " Danio   rerio ",
  });
  const audit = plain(links.auditRow(input, [study("S1")]));
  assert.equal(audit.status, "matched");
  assert.deepEqual(audit.resolved_ids, ["S1"]);
  assert.equal(input.quantitative_result, "ND");
});

test("audit results are detached copies and summary is about link fields, not accuracy", () => {
  const rows = frozen([row({ study_ids: ["S1", "S2"] }), row()]);
  const data = frozen({
    reviewed_studies: [
      study("S1"),
      study("S2", { section: "6 Neurotoxicity" }),
    ],
  });
  const audit = plain(links.audit(data, rows));
  assert.equal(audit.summary.total_rows, 2);
  assert.equal(audit.summary.filtered, 1);
  assert.equal(audit.summary.matched, 1);
  assert.equal(audit.summary.cross_section_rows, 1);
  assert.equal(audit.source_modified, false);
  audit.rows[0].original_study_ids.push("new");
  assert.deepEqual(rows[0].study_ids, ["S1", "S2"]);
  assert.equal(rows[0].verification_status, "미검증");
});
