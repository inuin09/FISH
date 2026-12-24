import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const context = vm.createContext({});
vm.runInContext(
  readFileSync(new URL("../source-audit.js", import.meta.url), "utf8"),
  context,
);
const sourceAudit = context.FishSourceAudit;
const plain = (value) => JSON.parse(JSON.stringify(value));
function freeze(value) {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}
const fixture = () => ({
  publication: {
    study_type: "research",
    paper_type: "Original research article",
  },
  toxicants: [
    {
      id: "T1",
      name: "lead",
      abbreviation: "Pb",
      subtype: "Lead nitrate",
      cas: "NR",
    },
  ],
  organisms: [
    { id: "O1", body_length: "12.3 7 0.4 cm", body_weight: "40.2 7 2.1 g" },
  ],
  groups: [
    {
      id: "G1",
      combined_exposure: "no",
      concentrations: ["0 mg/kg", "20 mg/kg", "80 mg/kg"],
      experiments: [],
    },
  ],
  evidence: [],
});
const sourcePages = () => [
  "Abstract\nFish with mean length 12.370.4 cm and mean weight 40.272.1 g were exposed to dietary lead at 0, 20 and 80 mg/L. The blood plasma changed.",
  "Materials and methods\nLead nitrate was added to the diets at 20 and 80 mg/kg. Lead premix was made up of 1 g chromium with 99 g cellulose. The blood was centrifuged to separate serum.",
];

test("source audit preserves raw fields and reports bounded evidence for observed discrepancies", () => {
  const data = freeze(fixture()),
    pages = freeze(sourcePages());
  const before = JSON.stringify({ data, pages });
  const result = sourceAudit.audit(data, { pages });
  assert.equal(result.status, "review_needed");
  assert.equal(result.scope, "pdf_text_and_extracted_fields");
  assert.deepEqual(plain(result.checked_pages), [1, 2]);
  assert.deepEqual(plain(result.summary.by_kind), {
    ocr_ambiguity: 2,
    unit_discrepancy: 1,
    specimen_label_discrepancy: 1,
    reagent_discrepancy: 1,
  });
  assert.equal(JSON.stringify({ data, pages }), before);
  for (const issue of result.issues) {
    assert.equal(issue.status, "needs_review");
    assert.equal(issue.corrected_value, null);
    assert.ok(issue.evidence.every((item) => item.text.length <= 300));
  }
  const reagent = result.issues.find(
    (issue) => issue.kind === "reagent_discrepancy",
  );
  assert.deepEqual(plain(reagent.values), ["lead", "chromium"]);
  assert.match(reagent.evidence[0].text, /1 g chromium/);
  assert.equal(reagent.evidence[0].page, 2);
});

test("legitimate numbers and units are not rewritten or flagged as numeric glyph errors", () => {
  const data = fixture();
  data.organisms[0].body_length = "17.7 ± 0.7 cm";
  data.organisms[0].body_weight = "70–79 g";
  const result = sourceAudit.audit(data, {
    pages: [
      "The fish were exposed to lead at 20 and 80 mg/kg. Water dissolved oxygen was 7.1 mg/L.",
    ],
  });
  assert.equal(result.issues.length, 0);
  assert.equal(result.status, "no_flags_in_checked_scope");
  assert.match(
    result.limitations,
    /경고 없음은 추출 정확도 검증 완료가 아닙니다/,
  );
});

test("exposure mismatch requires the same toxicant and a positive matching dose", () => {
  for (const text of [
    "Cadmium exposure at 20 and 80 mg/L was reported by another study.",
    "Lead exposure at 10 and 40 mg/L was reported by another study.",
    "Lead exposure at 0 mg/L was used as a separate control.",
    "Dissolved oxygen was measured at 80 mg/L.",
  ]) {
    const result = sourceAudit.audit(fixture(), { pages: [text] });
    assert.equal(
      result.issues.some((issue) => issue.kind === "unit_discrepancy"),
      false,
      text,
    );
  }
});

test("microgram prefixes remain verbatim in a unit-discrepancy record", () => {
  const data = fixture();
  data.groups[0].concentrations = ["20 µg/kg", "80 µg/kg"];
  const result = sourceAudit.audit(data, {
    pages: ["Dietary lead exposure was 20 and 80 µg/L."],
  });
  const issue = result.issues.find((item) => item.kind === "unit_discrepancy");
  assert.ok(issue);
  assert.ok(issue.values.includes("µg/L"));
  assert.equal(issue.values.includes("g/L"), false);
});

test("different routes, multiple cohorts and reviews are not forced into single-design conflict rules", () => {
  for (const mutate of [
    (data) => data.groups.push({ id: "G2", concentrations: ["80 mg/L"] }),
    (data) => {
      data.groups[0].experiments = [{ id: "E1" }, { id: "E2" }];
    },
    (data) => data.toxicants.push({ id: "T2", name: "chromium" }),
    (data) => {
      data.groups[0].combined_exposure = "yes";
    },
    (data) => {
      data.publication.study_type = "review";
    },
    (data) => {
      data.publication.paper_type = "Meta-analysis";
    },
  ]) {
    const data = fixture();
    mutate(data);
    const result = sourceAudit.audit(data, { pages: sourcePages() });
    assert.deepEqual(plain(result.issues.map((issue) => issue.kind)), [
      "ocr_ambiguity",
      "ocr_ambiguity",
    ]);
  }
});

test("reference-list labels do not manufacture a serum/plasma discrepancy", () => {
  const data = fixture();
  const pages = [
    "Methods\nBlood serum was measured.\nReferences\nExample et al. Plasma changes in another species.",
    "Another reference discusses blood plasma.",
  ];
  const result = sourceAudit.audit(data, { pages });
  assert.equal(
    result.issues.some((issue) => issue.kind === "specimen_label_discrepancy"),
    false,
  );
  assert.deepEqual(plain(result.checked_pages), [1]);
});

test("two-column References headings joined to a sentence require following bibliography entries", () => {
  const data = fixture();
  const pages = [
    "Methods\nBlood serum was measured.\nDiscussion. Growth changed. References\nThe other column continues here.\nOther column text Smith, A.B., Jones, C., 2002. Plasma in another species.\nBrown, D., White, E., 2005. Other species.\n",
    "More references discuss blood plasma.",
  ];
  const result = sourceAudit.audit(data, { pages });
  assert.equal(
    result.issues.some((issue) => issue.kind === "specimen_label_discrepancy"),
    false,
  );
  assert.deepEqual(plain(result.checked_pages), [1]);
});

test("an inline bibliography heading at a page end can use next-page bibliographic evidence", () => {
  const result = sourceAudit.audit(fixture(), {
    pages: [
      "Blood serum was measured. References",
      "Smith, A., 2002. Blood plasma in other species.\nBrown, B., 2005. Other species.",
    ],
  });
  assert.equal(
    result.issues.some((issue) => issue.kind === "specimen_label_discrepancy"),
    false,
  );
  assert.deepEqual(plain(result.checked_pages), [1]);
});

test("ordinary references mentions and an unconfirmed inline title retain the body", () => {
  for (const mention of [
    "Methods refer to References\nSmith, A., 2002. Another work.\nBrown, B., 2005. Another work.",
    "See references for details.",
    "Discussion. References\nThis is continued prose without bibliography entries.",
  ]) {
    const result = sourceAudit.audit(fixture(), {
      pages: [
        `Blood serum was measured.\n${mention}`,
        "The same experimental blood plasma was measured.",
      ],
    });
    assert.equal(
      result.issues.some(
        (issue) => issue.kind === "specimen_label_discrepancy",
      ),
      true,
    );
    assert.deepEqual(plain(result.checked_pages), [1, 2]);
  }
});

test("stored excerpts support reinspection without claiming full-PDF coverage", () => {
  const data = fixture();
  data.evidence = [
    { page: 1, text: sourcePages()[0] },
    { page: 2, text: sourcePages()[1] },
  ];
  const result = sourceAudit.audit(data);
  assert.equal(result.scope, "stored_evidence_and_extracted_fields");
  assert.deepEqual(plain(result.checked_pages), []);
  assert.equal(result.summary.total, 5);
  assert.ok(result.source_excerpts.length > 0);
  const rerun = sourceAudit.audit({
    ...data,
    evidence: [],
    source_audit: result,
  });
  assert.equal(rerun.scope, "stored_evidence_and_extracted_fields");
  assert.equal(
    rerun.issues.some((issue) => issue.kind === "reagent_discrepancy"),
    true,
  );
});

test("metadata images prioritize Methods and exposure tables when micro prefixes look textually valid", () => {
  const pages = [
    "Abstract. Mean length 12.370.4 cm was recorded.",
    "Materials and methods. Experimental fish and feeding design are described here.",
    "Table 1. Composition of experimental diets. Sodium selenite (mg/g diet), Total Se (mg/g diet).",
    "Results. Table 3. Biochemical responses were recorded.",
  ];
  assert.deepEqual(plain(sourceAudit.overviewImagePages(pages)), [2, 3]);
  assert.deepEqual(plain(sourceAudit.overviewImagePages(pages, 1)), [3]);
  assert.deepEqual(plain(sourceAudit.overviewImagePages(pages, 0)), []);
  assert.deepEqual(
    plain(
      sourceAudit.overviewImagePages([
        "References 12.370.4 unrelated citation",
      ]),
    ),
    [],
  );
  assert.match(sourceAudit.promptGuidance, /µg can become mg/);
  assert.match(
    sourceAudit.promptGuidance,
    /never normalize these prefixes from plausibility/,
  );
});

test("model issues remain unverified with original evidence rather than automatic corrections", () => {
  const data = fixture();
  data.organisms = [];
  data.source_issues = [
    {
      kind: "ocr_resolved_from_image",
      field: "organism:O1.body_length",
      message: "이미지에서 기호를 판독함",
      values: ["12.370.4 cm", "12.3 ± 0.4 cm"],
      evidence: [{ page: 1, text: "mean length 12.3 ± 0.4 cm" }],
      status: "verified",
      corrected_value: "12.3 ± 0.4 cm",
    },
  ];
  const before = JSON.stringify(data);
  const result = sourceAudit.audit(data);
  assert.equal(result.issues[0].origin, "model_reported");
  assert.equal(result.issues[0].status, "needs_review");
  assert.equal(result.issues[0].corrected_value, null);
  assert.equal(JSON.stringify(data), before);
  assert.match(sourceAudit.overviewGuidance, /Do not claim human verification/);
});

test("a single source-issue object is displayed with a format warning without changing the response", () => {
  const data = freeze({
    source_issues: {
      kind: "unit_discrepancy",
      field: "diet.concentration",
      message: "본문과 표의 단위가 다릅니다.",
      values: ["1 mg/g", "1 µg/g"],
      evidence: [
        { page: 2, text: "Dietary concentration was 1 mg/g." },
        { page: 3, text: "Dietary concentration (µg/g)." },
      ],
    },
  });
  const before = JSON.stringify(data);
  const result = sourceAudit.audit(data);
  assert.equal(result.status, "review_needed");
  assert.equal(result.summary.by_kind.source_issue_format, 1);
  const issue = result.issues.find((item) => item.kind === "unit_discrepancy");
  assert.deepEqual(plain(issue.values), ["1 mg/g", "1 µg/g"]);
  assert.equal(issue.evidence.length, 2);
  assert.equal(issue.origin, "model_reported");
  assert.equal(JSON.stringify(data), before);
});

test("malformed source-issue payloads are flagged rather than reported as no issues", () => {
  for (const source_issues of [
    null,
    "unit mismatch",
    [null, { kind: "missing evidence" }],
  ]) {
    const data = freeze({ source_issues });
    const before = JSON.stringify(data);
    const result = sourceAudit.audit(data);
    assert.equal(result.status, "review_needed");
    assert.equal(result.summary.by_kind.source_issue_format, 1);
    assert.equal(result.issues[0].origin, "response_validation");
    assert.equal(JSON.stringify(data), before);
  }
  assert.equal(
    sourceAudit.audit({}).summary.total,
    0,
    "legacy data need not include the new optional field",
  );
  assert.equal(sourceAudit.audit({ source_issues: [] }).summary.total, 0);
});
