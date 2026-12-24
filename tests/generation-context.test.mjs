import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const sources = await Promise.all(
  ["app.js", "statistics.js", "source-audit.js"].map((name) =>
    readFile(new URL(`../${name}`, import.meta.url), "utf8"),
  ),
);
const [appSource, statisticsSource, sourceAuditSource] = sources;
const marker = "  /* ---------- 이벤트 ---------- */";
assert.ok(appSource.includes(marker));
const context = vm.createContext({
  addEventListener() {},
  document: { getElementById: () => ({ checked: true }) },
});
vm.runInContext("globalThis.window = globalThis", context);
vm.runInContext(statisticsSource, context);
vm.runInContext(sourceAuditSource, context);
// 실제 앱의 프롬프트 함수를 실행하되 UI 초기화와 네트워크는 시작하지 않습니다.
vm.runInContext(
  appSource.slice(0, appSource.indexOf(marker)) +
    "\n globalThis.__prompts = {promptOverview,promptSection,resultRowTemplate};\n}",
  context,
);
const app = context.__prompts;
const plain = (value) => JSON.parse(JSON.stringify(value));
const doc = {
  text: "=== Page 2 ===\nCohort-specific source evidence.",
  lineNumbers: false,
};

function overview() {
  return {
    toxicants: [{ id: "T1", name: "Example substance" }],
    organisms: [
      {
        id: "O_parent",
        scientific_name: "Example species",
        life_stage: "F0 adult parents",
        larvae: "no",
        sample_size: "12 parents per tank",
        tissues: ["ovary"],
      },
      {
        id: "O_child",
        scientific_name: "Example species",
        life_stage: "F1 embryos and larvae, sampled at 96 hpf",
        larvae: "yes",
        sample_size: "40 larvae pooled per replicate",
        tissues: ["whole larva"],
      },
    ],
    groups: [
      {
        id: "G_parent",
        label: "부모 직접 노출",
        organism_id: "O_parent",
        toxicant_ids: ["T1"],
        route: "waterborne",
        regime: "renewed daily",
        medium: "exposure water",
        concentrations: ["0 mg/L", "7 mg/L"],
        durations: ["direct parental exposure: 14 days"],
        control: "0 mg/L",
        recovery_period: "not studied",
        other_conditions: [
          { name: "acclimation", value: "5 days before exposure" },
        ],
        experiments: [
          {
            id: "E_parent",
            label: "adult cohort",
            durations: ["14 days"],
            sample_size: "12 parents per tank",
            pooling_note: "unpooled",
            source_page: 2,
            source_text: "Parents were exposed for 14 days.",
          },
        ],
      },
      {
        id: "G_child",
        label: "부모 노출 후 자손 관찰",
        organism_id: "O_child",
        toxicant_ids: ["T1"],
        route: "parental transfer; no direct dosing",
        regime: "clean medium throughout offspring development",
        medium: "embryonic medium without the tested substance",
        concentrations: [
          "parental treatment: 0 mg/L",
          "parental treatment: 7 mg/L",
        ],
        durations: [],
        control: "offspring of control parents",
        recovery_period: "NA",
        other_conditions: [{ name: "sampling age", value: "96 hpf" }],
        experiments: [
          {
            id: "E_child",
            label: "offspring observation",
            durations: [
              "parental exposure: 14 days",
              "offspring sampled at 96 hpf",
            ],
            sample_size: "40 larvae pooled per replicate",
            pooling_note: "three independent pools",
            source_page: 2,
            source_text:
              "Offspring developed in clean medium and were sampled at 96 hpf.",
          },
        ],
      },
    ],
    figures: [{ label: "Fig. A", page: 3 }],
    tables: [{ label: "Table A", page: 3 }],
  };
}

function identified(prompt) {
  const start =
    prompt.indexOf("Already identified: ") + "Already identified: ".length;
  const end = prompt.indexOf("\nTarget:", start);
  assert.ok(start > 0 && end > start);
  return JSON.parse(prompt.slice(start, end));
}

test("actual section prompts preserve parent/offspring identity, medium, age, and scoped sample sizes", () => {
  const ov = overview();
  const before = JSON.stringify(ov);
  for (const options of [
    { kind: "endpoint" },
    { kind: "endpoint", part: "table", target_table: "Table A" },
    { kind: "endpoint", part: "text" },
    { kind: "integrated" },
    { kind: "prediction" },
  ]) {
    const prompt = app.promptSection(
      doc,
      ov,
      {
        id: "results",
        title: "Cohort findings",
        figures: ["Fig. A"],
        tables: ["Table A"],
        ...options,
      },
      true,
    );
    const ctx = identified(prompt);
    assert.deepEqual(
      ctx.organisms,
      ov.organisms.map(({ scientific_name, ...o }) => ({
        id: o.id,
        name: scientific_name,
        life_stage: o.life_stage,
        larvae: o.larvae,
        sample_size: o.sample_size,
        tissues: o.tissues,
      })),
    );
    assert.deepEqual(ctx.groups, ov.groups);
    assert.deepEqual(ctx.figures, ov.figures);
    assert.deepEqual(ctx.tables, ov.tables);
    assert.equal(ctx.groups[1].organism_id, ctx.organisms[1].id);
    assert.deepEqual(
      ctx.groups[1].durations,
      [],
      "sampling age must not be synthesized as exposure duration",
    );
    assert.match(prompt, /measured generation\/life-stage cohort/);
  }
  assert.equal(
    JSON.stringify(ov),
    before,
    "prompt construction must not rewrite the extracted overview",
  );
});

test("directly exposed offspring retain both histories instead of being relabelled as unexposed", () => {
  const ov = overview();
  Object.assign(ov.groups[1], {
    label: "자손 직접 노출과 부모 노출",
    route: "waterborne",
    medium: "offspring exposure water",
    concentrations: ["offspring: 2 mg/L; parental: 7 mg/L"],
    durations: ["offspring direct exposure: 48 h; parental exposure: 14 days"],
    recovery_period: "offspring clean-water recovery: 6 h",
  });
  const prompt = app.promptSection(
    doc,
    ov,
    { id: "r", title: "combined histories", kind: "endpoint" },
    false,
  );
  assert.deepEqual(identified(prompt).groups[1], ov.groups[1]);
  assert.match(prompt, /never label directly exposed offspring as unexposed/);
  assert.deepEqual(plain(app.resultRowTemplate.phase.split("|")), [
    "exposure",
    "recovery",
    "parental_exposure",
    "observation",
    "NR",
  ]);
});

test("overview and row guidance separate acclimation, parental treatment and sampling age without hardcoded paper values", () => {
  const prompt = app.promptOverview(doc);
  assert.match(
    prompt,
    /separate organisms even when scientific_name is identical/,
  );
  assert.match(prompt, /Put acclimation in other_conditions/);
  const section = app.promptSection(
    doc,
    overview(),
    { id: "r", title: "offspring", kind: "endpoint" },
    false,
  );
  assert.match(
    section,
    /never copy the parent's numeric dose or duration into those fields/,
  );
  // 프롬프트는 특정 개발 논문의 21일·120hpf를 정답처럼 주입하지 않습니다.
  assert.doesNotMatch(prompt + section, /21 days|120 hpf|440\.4|740\.72/);
  const old = {
    toxicants: [],
    organisms: [{ id: "O1", scientific_name: "Legacy species" }],
    groups: [{ id: "G1", label: "Legacy group" }],
    figures: [],
    tables: [],
  };
  const ctx = identified(
    app.promptSection(
      doc,
      old,
      { id: "r", title: "legacy", kind: "endpoint" },
      false,
    ),
  );
  assert.deepEqual(ctx.organisms, [{ id: "O1", name: "Legacy species" }]);
  assert.deepEqual(ctx.groups, [{ id: "G1", label: "Legacy group" }]);
});
