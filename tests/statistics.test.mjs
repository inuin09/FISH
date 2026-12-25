import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const context = vm.createContext({ structuredClone });
vm.runInContext(
  await readFile(new URL("../statistics.js", import.meta.url), "utf8"),
  context,
);
const stats = context.FishStatistics;
const plain = (value) => JSON.parse(JSON.stringify(value));

test("body prompt distinguishes missing request images from enabled overall graph reading", () => {
  const prompt = stats.promptInstructions({
    withImages: false,
    graphRequested: true,
    separateFigureStage: true,
  });
  assert.match(prompt, /전체 논문 작업의 그래프 수치 판독 옵션은 활성화/);
  assert.match(prompt, /현재 본문 추출 요청에 그래프 이미지가 제공되지 않아/);
  assert.match(prompt, /별도 그림 단계에서 Graph readings를 추출하도록 설정/);
  assert.match(prompt, /별도 단계가 완료됐다고 미리 단정하지도 않는다/);
  const disabled = stats.promptInstructions({ graphRequested: false });
  assert.match(disabled, /옵션은 비활성화/);
  assert.doesNotMatch(
    disabled,
    /별도 그림 단계에서 Graph readings를 추출하도록 설정/,
  );
  const unknown = stats.promptInstructions({ withImages: true });
  assert.match(unknown, /옵션 상태는 이 요청만으로 추정하지 않는다/);
  assert.doesNotMatch(
    unknown,
    /현재 본문 추출 요청에 그래프 이미지가 제공되지 않아/,
  );
});

test("separate graph stage counts never make a qualitative Results row numerical", () => {
  const row = {
    statistic_type: "qualitative",
    value_source: "text",
    graph_reading_status: "qualitative_only",
    graph_reading_requested: true,
    graph_uncertainty: "그래프 수치 판독은 요청되지 않았음",
  };
  const figures = [
    {
      label: "Fig. 2",
      canOpen: true,
      rows: [
        { reading_status: "numerical_estimate", mean: 0 },
        { reading_status: "numerical_estimate", n: 8 },
        { reading_status: "unreadable", mean: "" },
      ],
    },
  ];
  const before = JSON.stringify({ row, figures });
  const view = stats.graphStageContext(row, figures);
  assert.equal(view.total, 3);
  assert.equal(view.numerical, 1);
  assert.equal(view.resultRowHasNumber, false);
  assert.match(view.note, /개별 행과 자동 대응하거나 검증한 값은 아닙니다/);
  assert.equal(row.graph_reading_status, "qualitative_only");
  assert.equal(row.mean, undefined);
  assert.equal(JSON.stringify({ row, figures }), before);
  assert.equal(stats.graphStageContext(row, []), null);
  assert.equal(
    stats.graphStageContext(row, [{ label: "Fig. 2", rows: [] }]),
    null,
  );
});

test("legacy fold values move out of mean without changing source data or direction", () => {
  const raw = Object.freeze({
    mean: "2.6",
    sd: "",
    se: "",
    n: "10",
    value_unit: "fold",
    value_source: "text",
    response: "Decrease",
    source_text: "Expression was suppressed 2.6-fold versus control.",
  });
  const row = stats.normalizeRow(raw);
  assert.equal(row.statistic_type, "fold_change");
  assert.equal(row.value, "2.6");
  assert.equal(row.mean, "");
  assert.equal(row.comparison_direction, "decrease");
  assert.equal(row.statistic_original.mean, "2.6");
  assert.equal(row.source_text, raw.source_text);
  assert.equal(raw.mean, "2.6");
  assert.match(stats.formatValue(row), /배수 변화: 2\.6 fold.*감소/);
  assert.deepEqual(plain(stats.normalizeRow(row)), plain(row));
});

test("explicit fold_change fills only missing display units with an idempotent source audit", () => {
  for (const unit of ["", "NR", null, undefined]) {
    const raw = Object.freeze({
      statistic_type: "fold_change",
      value: "2.6",
      value_unit: unit,
      comparison_direction: "decrease",
      source_text: "2.6-fold decrease",
    });
    const row = stats.normalizeRow(raw);
    assert.equal(row.value_unit, "fold");
    assert.equal(row.value, "2.6");
    assert.equal(row.mean, undefined);
    assert.equal(row.statistic_original.value_unit, unit);
    assert.equal(raw.value_unit, unit);
    assert.equal(row.source_text, raw.source_text);
    assert.ok(
      row.normalization_notes.some((note) => note.includes("표시 단위")),
    );
    assert.match(stats.formatValue(row), /2\.6 fold.*감소/);
    assert.deepEqual(plain(stats.normalizeRow(row)), plain(row));
  }
  const explicitUnit = stats.normalizeRow({
    statistic_type: "fold_change",
    value: 3,
    value_unit: "times",
  });
  assert.equal(explicitUnit.value_unit, "times");
  assert.equal(explicitUnit.statistic_original, undefined);
  const misplaced = stats.normalizeRow({
    statistic_type: "fold_change",
    mean: "2.6",
    value_unit: "",
  });
  assert.equal(misplaced.mean, "");
  assert.equal(misplaced.value, "2.6");
  assert.equal(misplaced.value_unit, "fold");
  assert.equal(misplaced.statistic_original.mean, "2.6");
  assert.equal(misplaced.statistic_original.value_unit, "");
  assert.deepEqual(plain(stats.normalizeRow(misplaced)), plain(misplaced));
});

test("explicit mean and median keep their statistical meaning when their measurement unit is fold", () => {
  for (const type of ["mean", "median"]) {
    const row = stats.normalizeRow({
      statistic_type: type,
      [type]: 0,
      value_unit: "fold",
      q1: type === "median" ? 0 : "",
      q3: type === "median" ? 1.2 : "",
      value_source: "graph_estimate",
    });
    assert.equal(row.statistic_type, type);
    assert.equal(row[type], 0);
    assert.equal(row.value, 0);
    assert.equal(row.value_unit, "fold");
    assert.equal(row.statistic_original, undefined);
    assert.equal(row.graph_reading_status, "numerical");
    assert.deepEqual(plain(stats.normalizeRow(row)), plain(row));
    assert.match(
      stats.formatValue(row),
      type === "mean" ? /^평균: 0 fold/ : /^중앙값: 0 fold/,
    );
  }
});

test("zero means and boxplot quartiles remain valid without invented deviations", () => {
  const mean = stats.normalizeRow({
    statistic_type: "mean",
    mean: 0,
    sd: 0,
    n: 10,
    value_unit: "mg/L",
  });
  assert.equal(mean.value, 0);
  assert.equal(mean.has_numeric_result, true);
  assert.match(stats.formatValue(mean), /평균: 0 mg\/L.*SD 0/);
  const box = stats.normalizeRow({
    statistic_type: "median",
    median: 0,
    q1: 0,
    q3: 0.4,
    whisker_low: 0,
    whisker_high: 1.2,
    value_source: "graph_estimate",
  });
  assert.equal(box.graph_reading_status, "numerical");
  assert.equal(box.mean, undefined);
  assert.equal(box.sd, undefined);
  assert.equal(box.se, undefined);
  assert.match(stats.formatValue(box), /중앙값: 0.*Q1 0, Q3 0\.4/);
});

test("sample size and significance alone never count as graph numerical extraction", () => {
  const row = stats.normalizeRow({
    mean: "",
    sd: "",
    se: "",
    n: "20",
    significance: "NS",
    response: "No change",
    value_source: "graph_estimate",
    graph_reading_status: "numerical",
  });
  assert.equal(row.has_numeric_result, false);
  assert.equal(row.graph_reading_status, "qualitative_only");
  assert.equal(row.mean, "");
  assert.equal(row.median, undefined);
  assert.ok(row.normalization_notes.length > 0);
  const unreadable = stats.normalizeRow({
    ...row,
    missing_reason: "해상도 부족으로 판독 불가",
  });
  assert.equal(unreadable.graph_reading_status, "unreadable");
  const pvalue = stats.normalizeRow({
    evidence_sources: [
      { source_type: "graph", claim_type: "pvalue", value: "0.01" },
    ],
  });
  assert.equal(pvalue.graph_reading_status, "qualitative_only");
});

test("unspecified legacy mean is retained as unknown quantity instead of asserted mean", () => {
  const row = stats.normalizeRow({
    mean: "0.7",
    value_unit: "ratio",
    value_source: "text",
  });
  assert.equal(row.statistic_type, "unknown");
  assert.equal(row.mean, "");
  assert.equal(row.value, "0.7");
  assert.equal(row.statistic_original.mean, "0.7");
  const estimate = stats.normalizeRow({
    statistic_type: "point_estimate",
    mean: "24",
  });
  assert.equal(estimate.value, "24");
  assert.equal(estimate.mean, "");
});

test("range is not averaged and ambiguous boxplot mean requires review", () => {
  const range = stats.normalizeRow({
    statistic_type: "range",
    range_min: "0.44",
    range_max: "2.86",
  });
  assert.equal(range.value, undefined);
  assert.equal(range.mean, undefined);
  assert.match(stats.formatValue(range), /범위: 0\.44–2\.86/);
  const box = stats.normalizeRow({
    statistic_type: "mean",
    mean: "1.2",
    value_source: "graph_estimate",
    graph_details: { chart_type: "boxplot" },
  });
  assert.equal(box.statistic_type, "mean");
  assert.equal(box.median, undefined);
  assert.equal(box.requires_manual_review, true);
  assert.ok(box.normalization_notes.some((note) => note.includes("범례")));
});

test("contradictory typed evidence is preserved and flagged only for matching comparison", () => {
  const sources = [
    {
      source_type: "text",
      endpoint: "gene",
      duration_value: "12",
      significance: "NS",
      source_text: "not significant",
    },
    {
      source_type: "graph",
      endpoint: "gene",
      duration_value: "12",
      significance: "p < 0.05",
      source_text: "# p < 0.05",
    },
  ];
  const before = JSON.stringify(sources);
  const row = stats.normalizeRow({ evidence_sources: sources });
  assert.equal(row.evidence_conflict, true);
  assert.equal(row.evidence_conflict_status, "detected");
  assert.equal(row.requires_manual_review, true);
  assert.equal(JSON.stringify(sources), before);
  assert.equal(row.evidence_sources.length, 2);
  const otherTime = stats.normalizeRow({
    evidence_sources: [sources[0], { ...sources[1], duration_value: "24" }],
  });
  assert.equal(otherTime.evidence_conflict, false);
  assert.equal(otherTime.evidence_conflict_status, "not_detected");
  assert.equal(
    stats.normalizeRow({ evidence_sources: [sources[0]] })
      .evidence_conflict_status,
    "not_checked",
  );
});

test("explicit graph opt-out remains stable across subsequent display normalization", () => {
  const row = stats.normalizeRow(
    { statistic_type: "median", median: "1.5", value_source: "graph_estimate" },
    { graphRequested: false },
  );
  assert.equal(row.graph_reading_status, "not_requested");
  assert.equal(stats.describeRow(row).graphStatus, "not_requested");
  assert.deepEqual(plain(stats.normalizeRow(row)), plain(row));
});

test("appended Excel fields do not duplicate legacy fields and preserve audit JSON", () => {
  const legacy = [
    "mean",
    "sd",
    "se",
    "n",
    "value_unit",
    "value_source",
    "response",
    "significance",
    "missing_reason",
  ];
  assert.equal(new Set(stats.exportColumns).size, stats.exportColumns.length);
  assert.ok(stats.exportColumns.every((key) => !legacy.includes(key)));
  const values = stats.exportValues({ mean: "3.5", value_unit: "fold" });
  assert.equal(values.length, stats.exportColumns.length);
  const audit = JSON.parse(
    values[stats.exportColumns.indexOf("statistic_original")],
  );
  assert.equal(audit.mean, "3.5");
  assert.equal(values[stats.exportColumns.indexOf("value")], "3.5");
});

test("numeric recognition excludes missing values, censored values, ranges and units", () => {
  for (const value of [
    "",
    "NR",
    "N/A",
    "-",
    null,
    undefined,
    false,
    "<0.05",
    "1–2",
    "1 mg/L",
  ])
    assert.equal(stats.isNumeric(value), false, String(value));
  for (const value of [0, "0", "−0.5", ".25", "1e-3"])
    assert.equal(stats.isNumeric(value), true, String(value));
  assert.throws(() => stats.normalizeRows([null]), /객체/);
});

test("single middle-dot decimals are recognized without accepting expressions or malformed numbers", () => {
  for (const value of [
    "7·1",
    "8·7",
    "0·0",
    "−0·5",
    "+12·34",
    " 7·1 ",
    "7·1e-3",
    "−8·7E+2",
    "1·2e−3",
    "1.2e-3",
    "−1.2E+3",
  ])
    assert.equal(stats.isNumeric(value), true, value);
  for (const value of [
    "1·2·3",
    "7·1.2",
    "7.1·2",
    "·1",
    "1·",
    "1e2·3",
    "1·2e3·4",
    "7 · 1",
    "7· 1",
    "7·1 mg/L",
    "mg·L−1",
    "7·1×10³",
    "7·1 * 2",
    "a·b",
    "7·1a",
    "7·1 ± 0·2",
    "7·1–8·7",
    "7·1-8·7",
    "<7·1",
    "ND",
    "N.D.",
    "7⋅1",
    "7•1",
    "1·2e309",
    "NaN",
    "Infinity",
  ])
    assert.equal(stats.isNumeric(value), false, value);
});

test("middle-dot means stay verbatim in display and export while numeric flags are recalculated", () => {
  const raw = Object.freeze({
    statistic_type: "mean",
    mean: "7·1",
    se: "0·2",
    value_source: "table",
    value_unit: "%",
    has_numeric_result: false,
    source_text: "Final body weight: 7·1, SE 0·2",
  });
  const before = JSON.stringify(raw);
  const row = stats.normalizeRow(raw);
  assert.equal(row.has_numeric_result, true);
  assert.equal(row.mean, "7·1");
  assert.equal(row.value, "7·1");
  assert.equal(row.se, "0·2");
  assert.equal(row.source_text, raw.source_text);
  assert.equal(stats.formatValue(row), "평균: 7·1 % (SE 0·2)");
  assert.equal(
    stats.exportValues(row)[stats.exportColumns.indexOf("value")],
    "7·1",
  );
  assert.deepEqual(plain(stats.normalizeRow(row)), plain(row));
  assert.equal(JSON.stringify(raw), before);
});

test("legacy middle-dot graph values preserve originals and do not promote invalid quantities", () => {
  const raw = Object.freeze({
    mean: "8·7",
    value_source: "graph_estimate",
    graph_reading_requested: true,
    has_numeric_result: false,
  });
  const row = stats.normalizeRow(raw);
  assert.equal(row.value, "8·7");
  assert.equal(row.statistic_original.mean, "8·7");
  assert.equal(row.has_numeric_result, true);
  assert.equal(row.graph_reading_status, "numerical");
  assert.equal(raw.mean, "8·7");
  assert.equal(raw.has_numeric_result, false);
  assert.deepEqual(plain(stats.normalizeRow(row)), plain(row));
  for (const value of ["1·2·3", "7·1 mg/L", "7·1–8·7", "ND"])
    assert.equal(
      stats.normalizeRow({ value, value_source: "graph_estimate" })
        .has_numeric_result,
      false,
    );
});

test("paper 88 private baseline: all 11 fold cases corrected and 16 blank graph rows remain qualitative", async (t) => {
  const fixture = new URL(
    "../local-data/smoke-20261224-011647/toxicity_all_20261224.json",
    import.meta.url,
  );
  let data;
  try {
    data = JSON.parse(await readFile(fixture, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT")
      return t.skip("Private local baseline is intentionally not committed");
    throw error;
  }
  const rows = data.papers[0].results;
  const before = JSON.stringify(rows);
  const normalized = stats.normalizeRows(rows);
  assert.equal(rows.length, 35);
  const folds = normalized.filter(
    (row) => row.statistic_type === "fold_change",
  );
  assert.equal(folds.length, 11);
  assert.ok(
    folds.every(
      (row) =>
        row.mean === "" &&
        stats.isNumeric(row.value) &&
        row.statistic_original.mean === row.value,
    ),
  );
  const graphs = normalized.filter(
    (row) => row.value_source === "graph_estimate",
  );
  assert.equal(graphs.length, 16);
  assert.ok(
    graphs.every(
      (row) =>
        row.graph_reading_status === "qualitative_only" &&
        !row.has_numeric_result,
    ),
  );
  assert.equal(stats.summarizeRows(rows).graph_numerical, 0);
  assert.equal(JSON.stringify(rows), before);
});
