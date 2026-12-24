import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const context = vm.createContext({});
vm.runInContext(
  await readFile(new URL("../extraction.js", import.meta.url), "utf8"),
  context,
);
const extraction = context.FishExtraction;
const plain = (value) => JSON.parse(JSON.stringify(value));
function frozen(value) {
  if (value && typeof value === "object") {
    Object.values(value).forEach(frozen);
    Object.freeze(value);
  }
  return value;
}

const columns = [
  "group_id",
  "statistic_type",
  "value",
  "mean",
  "median",
  "sd",
  "n",
  "source_text",
  "evidence_sources",
];
const sections = () => [
  {
    id: "3.2",
    title: "Oxidative response",
    kind: "endpoint",
    pages: [3],
    tables: [],
    figures: ["Fig. 2"],
  },
  {
    id: "3.3",
    title: "Biochemical response",
    kind: "endpoint",
    pages: [4, 5],
    tables: ["Table 3", "Table 4", "Table 3"],
    figures: ["Fig. 3"],
    scope: "liver",
  },
  {
    id: "3.4",
    title: "Recovery",
    kind: "endpoint",
    pages: [6],
    tables: ["Table 5"],
    figures: [],
  },
];
const result = (id, section, extraction_task) => ({
  id,
  section,
  ...(extraction_task ? { extraction_task } : {}),
  mean: 0,
  source_text: `Original evidence ${id}`,
});

test("compact rows follow declared column order and preserve zero, null, and nested evidence", () => {
  const output = frozen({
    columns: [
      "source_text",
      "median",
      "n",
      "group_id",
      "evidence_sources",
      "value",
      "sd",
    ],
    rows: [
      [
        "Zero is reported",
        0,
        0,
        "G1",
        [
          {
            source_type: "graph",
            value: 0,
            uncertainty: { low: 0, high: 0.2 },
            symbols: ["#"],
          },
        ],
        null,
        0,
      ],
      [
        "A second group",
        1.5,
        10,
        "G2",
        [{ source_type: "text", source_text: "P < 0.05" }],
        "",
        null,
      ],
    ],
  });
  const before = JSON.stringify(output);
  const rows = extraction.resultRows(output, columns);
  assert.deepEqual(plain(rows[0]), {
    source_text: "Zero is reported",
    median: 0,
    n: 0,
    group_id: "G1",
    evidence_sources: [
      {
        source_type: "graph",
        value: 0,
        uncertainty: { low: 0, high: 0.2 },
        symbols: ["#"],
      },
    ],
    value: null,
    sd: 0,
  });
  assert.equal(rows[1].group_id, "G2");
  assert.equal(rows[1].median, 1.5);
  assert.equal(rows[1].value, "");
  assert.equal(
    rows[0].mean,
    undefined,
    "missing columns must not be fabricated",
  );
  assert.equal(JSON.stringify(output), before);
});

test("legacy object rows and empty responses remain compatible without rewriting evidence", () => {
  const legacy = frozen({
    rows: [
      {
        group_id: "G1",
        mean: 0,
        source_text: "Original text",
        evidence_sources: [{ value: 0 }],
      },
    ],
  });
  assert.deepEqual(
    plain(extraction.resultRows(legacy, columns)),
    plain(legacy.rows),
  );
  assert.equal(extraction.resultRows(legacy, columns)[0], legacy.rows[0]);
  assert.deepEqual(plain(extraction.resultRows({ rows: [] }, columns)), []);
  assert.deepEqual(
    plain(extraction.resultRows({ columns: ["mean"], rows: [] }, columns)),
    [],
  );
});

test("truncated and overlong rows reject the whole response instead of returning partial results", () => {
  for (const malformed of [[1], [1, 2, 3], null, { mean: 1 }, "1,2"]) {
    const output = frozen({
      columns: ["mean", "n"],
      rows: [[0, 10], malformed],
    });
    let returned = "unchanged";
    assert.throws(() => {
      returned = extraction.resultRows(output, columns);
    }, /개수|형식/);
    assert.equal(returned, "unchanged");
    assert.deepEqual(plain(output.rows[0]), [0, 10]);
  }
  for (const malformed of [
    null,
    {},
    { rows: null },
    { rows: [null] },
    { rows: [[0, 1]] },
  ])
    assert.throws(() => extraction.resultRows(malformed, columns), /rows|형식/);
});

test("duplicate, unsupported, unsafe, and explicitly malformed column declarations are rejected", () => {
  for (const declaration of [
    ["mean", "mean"],
    ["invented_metric"],
    [],
    ["__proto__"],
    ["constructor"],
    ["prototype"],
    "mean",
    false,
    0,
    "",
    null,
  ]) {
    // columns를 명시했으면 값이 falsy여도 legacy object 응답으로 간주하지 않습니다.
    const output = {
      columns: declaration,
      rows: Array.isArray(declaration)
        ? [declaration.map(() => 0)]
        : [{ mean: 0 }],
    };
    assert.throws(
      () =>
        extraction.resultRows(output, [
          ...columns,
          "__proto__",
          "constructor",
          "prototype",
        ]),
      /열/,
    );
  }
  assert.equal({}.polluted, undefined);
});

test("multiple endpoint tables become separate tasks and retain a dedicated prose/figure task", () => {
  const input = frozen(sections());
  const before = JSON.stringify(input);
  const tasks = extraction.tasks(input);
  assert.deepEqual(plain(tasks.map((task) => task.task_id)), [
    "3.2",
    "3.3::text",
    "3.3::table:Table 3",
    "3.3::table:Table 4",
    "3.4",
  ]);
  const text = tasks.find((task) => task.task_id === "3.3::text");
  assert.equal(text.part, "text");
  assert.deepEqual(plain(text.tables), []);
  assert.deepEqual(plain(text.figures), ["Fig. 3"]);
  for (const [index, label] of [
    [2, "Table 3"],
    [3, "Table 4"],
  ]) {
    assert.equal(tasks[index].part, "table");
    assert.equal(tasks[index].target_table, label);
    assert.deepEqual(plain(tasks[index].tables), [label]);
    assert.deepEqual(plain(tasks[index].figures), []);
    assert.deepEqual(plain(tasks[index].pages), [4, 5]);
    assert.equal(tasks[index].scope, "liver");
  }
  assert.equal(tasks[0].part, undefined);
  assert.equal(tasks[4].part, undefined);
  assert.equal(JSON.stringify(input), before);
});

test("non-endpoint analyses are not split merely because they cite multiple tables", () => {
  const input = {
    id: "A1",
    title: "Integrated analysis",
    kind: "analysis",
    tables: ["Table 3", "Table 4"],
    figures: ["Fig. 4"],
  };
  const tasks = extraction.tasks([input]);
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].task_id, "A1");
  assert.deepEqual(plain(tasks[0].tables), input.tables);
  assert.deepEqual(plain(tasks[0].figures), input.figures);
});

test("task-aware retry replaces only the failed task and preserves successful task objects", () => {
  const data = frozen({
    results_sections: sections(),
    meta: { failed_sections: ["3.3"], failed_tasks: ["3.3::table:Table 4"] },
  });
  const rows = frozen([
    result("other", "3.2 Oxidative response", "3.2"),
    result("text-ok", "3.3 Biochemical response", "3.3::text"),
    result("table3-ok", "3.3 Biochemical response", "3.3::table:Table 3"),
    result("replace-table4", "3.3 Biochemical response", "3.3::table:Table 4"),
    result("legacy-other", "3.4 Recovery"),
  ]);
  const before = JSON.stringify({ data, rows });
  const plan = extraction.retryPlan(data, rows);
  assert.deepEqual(plain(plan.tasks.map((task) => task.task_id)), [
    "3.3::table:Table 4",
  ]);
  assert.deepEqual(plain(plan.retainedRows.map((row) => row.id)), [
    "other",
    "text-ok",
    "table3-ok",
    "legacy-other",
  ]);
  assert.equal(plan.retainedRows[1], rows[1]);
  assert.equal(plan.retainedRows[2].mean, 0);
  assert.equal(JSON.stringify({ data, rows }), before);
});

test("legacy failed-section retry replaces that section while keeping unrelated legacy sections", () => {
  const data = {
    results_sections: sections(),
    meta: { failed_sections: ["3.3"] },
  };
  const rows = frozen([
    result("legacy-ok", "3.2 Oxidative response"),
    result("legacy-failed", "3.3 Biochemical response"),
    result("similar-id", "3.30 Biochemical response"),
    result("other", "3.4 Recovery"),
  ]);
  const plan = extraction.retryPlan(data, rows);
  assert.deepEqual(plain(plan.tasks.map((task) => task.task_id)), [
    "3.3::text",
    "3.3::table:Table 3",
    "3.3::table:Table 4",
  ]);
  assert.deepEqual(plain(plan.retainedRows.map((row) => row.id)), [
    "legacy-ok",
    "similar-id",
    "other",
  ]);
});

test("no matching retry task never deletes stored legacy rows", () => {
  const rows = frozen([
    result("keep-3.3", "3.3 Biochemical response"),
    result("keep-3.4", "3.4 Recovery"),
  ]);
  for (const meta of [
    {},
    { failed_sections: [] },
    { failed_sections: ["3.3"], failed_tasks: ["obsolete-task-id"] },
  ]) {
    const plan = extraction.retryPlan(
      { results_sections: sections(), meta },
      rows,
    );
    assert.equal(plan.tasks.length, 0);
    assert.deepEqual(plain(plan.retainedRows), plain(rows));
  }
});

test("legacy rows outside the actual pending sections survive stale failure metadata", () => {
  const data = {
    results_sections: sections(),
    meta: {
      failed_sections: ["3.3", "3.4"],
      failed_tasks: ["3.3::table:Table 4"],
    },
  };
  const rows = frozen([
    result("replace", "3.3 Biochemical response"),
    result("keep", "3.4 Recovery"),
  ]);
  const plan = extraction.retryPlan(data, rows);
  assert.deepEqual(plain(plan.tasks.map((task) => task.task_id)), [
    "3.3::table:Table 4",
  ]);
  assert.deepEqual(plain(plan.retainedRows.map((row) => row.id)), ["keep"]);
});
