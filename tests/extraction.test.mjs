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

test("explicit empty compact results accept no columns without hiding malformed evidence or rows", () => {
  for (const response of [
    { columns: [], rows: [] },
    { columns: [], rows: [], evidence: [] },
    { rows: [], evidence: [] },
  ]) {
    const input = frozen(response);
    const before = JSON.stringify(input);
    assert.deepEqual(plain(extraction.resultRows(input, columns)), []);
    assert.equal(JSON.stringify(input), before);
  }
  for (const response of [
    { columns: [], rows: [[]] },
    { columns: [], rows: [{}] },
    { columns: [], rows: [null] },
    { columns: null, rows: [] },
    { columns: "", rows: [] },
    { columns: ["mean", "mean"], rows: [] },
    { columns: ["invented_metric"], rows: [] },
    { columns: ["__proto__"], rows: [] },
    { columns: [], rows: [], evidence: null },
    { columns: [], rows: [], evidence: [{ id: "E1", mean: 42 }] },
    { columns: [], rows: [], evidence: [{ id: "E1" }, { id: "E1" }] },
  ])
    assert.throws(() => extraction.resultRows(response, columns), /열|근거/);
});

test("shared evidence expands losslessly without overwriting row values or sharing mutable arrays", () => {
  const shared = {
    id: "E1",
    source_text: "Shared figure caption",
    evidence_sources: [
      { source_type: "graph", source_text: "Bars represent SEM" },
    ],
  };
  const output = frozen({
    evidence: [shared],
    columns: ["mean", "n", "evidence_id"],
    rows: [
      [0, 3, "E1"],
      [2, null, "E1"],
    ],
  });
  const before = JSON.stringify(output);
  const rows = extraction.resultRows(output, columns);
  assert.deepEqual(plain(rows[0]), {
    mean: 0,
    n: 3,
    source_text: shared.source_text,
    evidence_sources: shared.evidence_sources,
  });
  assert.equal(rows[1].n, null);
  assert.equal(Object.hasOwn(rows[0], "evidence_id"), false);
  rows[0].evidence_sources[0].source_text = "edited only one row";
  assert.equal(rows[1].evidence_sources[0].source_text, "Bars represent SEM");
  assert.equal(JSON.stringify(output), before);
  const overrides = extraction.resultRows(
    {
      evidence: [shared],
      rows: [
        { mean: 0, evidence_id: "E1", source_text: null, evidence_sources: [] },
        { mean: 2, evidence_id: null, source_text: "Independent text" },
      ],
    },
    columns,
  );
  assert.equal(overrides[0].source_text, null);
  assert.deepEqual(plain(overrides[0].evidence_sources), []);
  assert.equal(overrides[1].source_text, "Independent text");
});

test("invalid shared references reject the complete task rather than dropping provenance", () => {
  const valid = { id: "E1", source_text: "The source" };
  for (const output of [
    { columns: ["mean", "evidence_id"], rows: [[0, "E1"]] },
    {
      evidence: [valid],
      columns: ["mean", "evidence_id"],
      rows: [
        [0, "E1"],
        [1, "missing"],
      ],
    },
    { evidence: [valid, valid], rows: [{ evidence_id: "E1" }] },
    { evidence: [{ ...valid, mean: 42 }], rows: [{ evidence_id: "E1" }] },
    { evidence: [{ ...valid, group_id: "G1" }], rows: [{ evidence_id: "E1" }] },
    { evidence: [valid], rows: [{ evidence_id: ["E1"] }] },
    { evidence: [{ id: "__proto__", source_text: "bad" }], rows: [] },
  ])
    assert.throws(() => extraction.resultRows(output, columns), /근거/);
});

test("repeated caption transport reduces size while preserving all 120 result rows", () => {
  const source =
    "Measured transcription after the parental exposure; offspring remained in clean medium. ".repeat(
      3,
    );
  const old = {
    columns: ["group_id", "mean", "source_text", "evidence_sources"],
    rows: Array.from({ length: 120 }, (_, i) => [
      "G" + i,
      i,
      source,
      [{ source_type: "text", source_text: source }],
    ]),
  };
  const compact = {
    evidence: [
      {
        id: "E1",
        source_text: source,
        evidence_sources: [{ source_type: "text", source_text: source }],
      },
    ],
    columns: ["group_id", "mean", "evidence_id"],
    rows: old.rows.map((row) => [row[0], row[1], "E1"]),
  };
  assert.deepEqual(
    plain(extraction.resultRows(compact, columns)),
    plain(extraction.resultRows(old, columns)),
  );
  assert.ok(JSON.stringify(compact).length < JSON.stringify(old).length / 10);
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

test("page recovery unions only cited evidence pages, partitions without overlap, and copies the original context", () => {
  const task = frozen({
    id: "S1",
    task_id: "S1",
    title: "Results",
    pages: [5, 2, 2, 0, 99, "4"],
    figures: ["Figure 2"],
    tables: ["Table 1"],
    context: { exposure: { doses: [0, 5] } },
  });
  const overview = frozen({
    figures: [
      { label: "Fig. 2", page: 7 },
      { label: "Fig. 3", page: 9 },
    ],
    tables: [{ label: "Table 1", page: 4 }],
  });
  const before = JSON.stringify({ task, overview });
  const children = extraction.splitTask(task, overview, 10);
  assert.deepEqual(plain(children.map((t) => t.output_pages)), [
    [2, 4],
    [5, 7],
  ]);
  assert.deepEqual(plain(children.map((t) => t.task_id)), [
    "S1::pages:2,4",
    "S1::pages:5,7",
  ]);
  for (const child of children) {
    assert.equal(child.recovery_parent, "S1");
    assert.equal(child.recovery_root, "S1");
    assert.equal(child.recovery_depth, 1);
    assert.deepEqual(plain(child.pages), plain(task.pages));
  }
  children[0].context.exposure.doses.push(99);
  children[0].figures.push("new label");
  assert.deepEqual(plain(children[1].context.exposure.doses), [0, 5]);
  assert.equal(JSON.stringify({ task, overview }), before);
});

test("recovery has at most seven attempts per root and descendants never expand beyond their assigned pages", () => {
  const root = {
    id: "all",
    task_id: "all",
    pages: [1, 2, 3, 4, 5, 6, 7, 8],
    figures: ["Fig. 1"],
  };
  const overview = { figures: [{ label: "Fig. 1", page: 10 }] };
  const queue = [root],
    leaves = [];
  for (let i = 0; i < queue.length; i++) {
    const children = extraction.splitTask(queue[i], overview, 10);
    if (children.length) queue.push(...children);
    else leaves.push(queue[i]);
  }
  assert.equal(queue.length, 7);
  assert.equal(leaves.length, 4);
  const pages = leaves.flatMap((t) => Array.from(t.output_pages));
  assert.deepEqual(pages, [1, 2, 3, 4, 5, 6, 7, 8, 10]);
  assert.equal(new Set(pages).size, pages.length);
  assert.ok(
    leaves.every((t) => t.recovery_depth === 2 && t.recovery_root === "all"),
  );
  assert.deepEqual(
    plain(
      extraction
        .splitTask(
          { ...root, output_pages: [4, 5], recovery_depth: 1 },
          overview,
          10,
        )
        .map((t) => t.output_pages),
    ),
    [[4], [5]],
  );
});

test("single-page, unknown, explicit-empty and invalid-depth scopes cannot trigger repeated paid recovery", () => {
  for (const task of [
    { id: "S", task_id: "S", pages: [2] },
    { id: "S", task_id: "S" },
    { id: "S", task_id: "S", pages: [2, 3], output_pages: [] },
    { id: "S", task_id: "S", pages: [2, 3], recovery_depth: 2 },
    { id: "S", task_id: "S", pages: [2, 3], recovery_depth: -1 },
  ])
    assert.deepEqual(plain(extraction.splitTask(task, {}, 10)), []);
  assert.deepEqual(
    plain(extraction.splitTask({ id: "S", pages: [2, 3] }, {}, 0)),
    [],
  );
});

const recoverySection = () => ({
  id: "S",
  title: "Exposure response",
  kind: "endpoint",
  pages: [2, 3, 4, 5],
  tables: [],
  figures: [],
  exposure: { doses: [0, 1] },
});

test("saved leaf definitions retry only a failed child, preserving successful children and unattributed legacy rows", () => {
  const section = recoverySection(),
    root = extraction.tasks([section])[0];
  const [good, failed] = extraction.splitTask(root, {}, 5);
  const data = frozen({
    results_sections: [section],
    meta: {
      pages: 5,
      section_tasks: [good, failed],
      failed_sections: ["S"],
      failed_tasks: [failed.task_id],
    },
    analyses: [
      result("analysis-good", "S Exposure response", good.task_id),
      result("analysis-replace", "S Exposure response", failed.task_id),
    ],
  });
  const rows = frozen([
    result("good", "S Exposure response", good.task_id),
    result("replace", "S Exposure response", failed.task_id),
    result("legacy", "S Exposure response"),
  ]);
  const original = JSON.stringify({ data, rows });
  const plan = extraction.retryPlan(data, rows);
  assert.deepEqual(plain(plan.tasks.map((t) => t.task_id)), [failed.task_id]);
  assert.deepEqual(plain(plan.tasks[0].output_pages), [4, 5]);
  assert.deepEqual(plain(plan.retainedRows.map((r) => r.id)), [
    "good",
    "legacy",
  ]);
  assert.deepEqual(plain(plan.retainedAnalyses.map((r) => r.id)), [
    "analysis-good",
  ]);
  assert.equal(plan.retainedRows[0], rows[0]);
  plan.tasks[0].exposure.doses.push(999);
  assert.equal(JSON.stringify({ data, rows }), original);
});

test("stale or inconsistent saved child metadata never deletes another section's rows", () => {
  const section = recoverySection(),
    root = extraction.tasks([section])[0];
  const child = plain(extraction.splitTask(root, {}, 5)[0]);
  const variants = [
    { ...child, title: "Changed section" },
    { ...child, id: "different" },
    { ...child, task_id: "S::pages:9", output_pages: [9] },
    { ...child, recovery_depth: 3 },
  ];
  for (const invalid of variants) {
    const rows = [
      result("keep", "S Exposure response", invalid.task_id),
      result("legacy", "S Exposure response"),
    ];
    const plan = extraction.retryPlan(
      {
        results_sections: [section],
        meta: {
          pages: 5,
          section_tasks: [invalid],
          failed_sections: ["S"],
          failed_tasks: [invalid.task_id],
        },
      },
      rows,
    );
    assert.equal(plan.tasks.length, 0);
    assert.deepEqual(plain(plan.retainedRows), rows);
  }
  const plan = extraction.retryPlan(
    {
      results_sections: [section],
      meta: {
        section_tasks: [root, child],
        failed_sections: ["S"],
        failed_tasks: [root.task_id],
      },
    },
    [result("root-row", "S Exposure response", root.task_id)],
  );
  assert.equal(
    plan.tasks.length,
    0,
    "a stale parent is not a leaf when a child exists",
  );
  assert.equal(plan.retainedRows.length, 1);
});

test("retry metadata replaces recovered ancestors with leaves and retains untouched tasks and execution evidence", () => {
  const root = extraction.tasks([recoverySection()])[0],
    [first, sibling] = extraction.splitTask(root, {}, 5);
  const grandchildren = extraction.splitTask(first, {}, 5);
  const untouched = { id: "other", task_id: "other", pages: [1] };
  const oldHistory = {
    task_id: root.task_id,
    children: [first.task_id, sibling.task_id],
    at: "before",
  };
  const history = {
    task_id: first.task_id,
    children: grandchildren.map((t) => t.task_id),
    output_pages: grandchildren.map((t) => t.output_pages),
    reason: "incomplete_response",
    at: "now",
  };
  const previous = frozen({
    prompt_version: "v5",
    figure_version: "figure-old",
    graph_reading: true,
    section_tasks: [root, first, sibling, untouched],
    recovery_history: [oldHistory],
    retry_history: [],
    api_calls: [{ usage: { total_tokens: 1 } }],
  });
  const run = frozen({
    prompt_version: "v6",
    context_mode: "focused-pages",
    started_at: "now",
    section_tasks: grandchildren,
    recovery_history: [history],
    api_calls: [{ usage: { total_tokens: 2 }, status: "failed" }],
  });
  const before = JSON.stringify({ previous, run });
  const merged = extraction.retryMetadata(
    previous,
    run,
    ["S"],
    [grandchildren[1].task_id],
  );
  assert.deepEqual(plain(merged.section_tasks.map((t) => t.task_id)), [
    sibling.task_id,
    "other",
    ...grandchildren.map((t) => t.task_id),
  ]);
  assert.equal(merged.recovery_history.length, 2);
  assert.equal(merged.retry_history[0].recovery_history.length, 1);
  assert.equal(merged.retry_history[0].section_tasks.length, 2);
  assert.equal(merged.figure_version, "figure-old");
  assert.equal(merged.graph_reading, true);
  assert.equal(merged.status, "partial");
  assert.equal(merged.api_calls[1].usage.total_tokens, 2);
  merged.section_tasks.at(-1).exposure.doses.push(99);
  merged.api_calls[1].usage.total_tokens = 500;
  assert.equal(JSON.stringify({ previous, run }), before);
});

test("review retries use review sections without endpoint table splitting and preserve successful study records", () => {
  const reviewSections = [
    {
      id: "R1",
      title: "Mechanisms",
      kind: "endpoint",
      pages: [2, 3],
      tables: ["Table 1", "Table 2"],
    },
    { id: "R2", title: "Responses", pages: [4, 5] },
  ];
  const studies = frozen([
    {
      ref: "Paper A",
      extraction_task: "R1",
      section: "R1 Mechanisms",
      exposure: { concentration: 0 },
    },
    { ref: "Paper B", extraction_task: "R2", section: "R2 Responses" },
  ]);
  const data = frozen({
    review_structure: true,
    review_sections: reviewSections,
    reviewed_studies: studies,
    meta: { failed_sections: ["R2"], failed_tasks: ["R2"] },
  });
  const plan = extraction.retryPlan(data, []);
  assert.deepEqual(plain(plan.tasks.map((t) => t.task_id)), ["R2"]);
  assert.equal(plan.retainedStudies.length, 1);
  assert.equal(plan.retainedStudies[0], studies[0]);
  const tables = extraction.retryPlan(
    { ...data, meta: { failed_sections: ["R1"], failed_tasks: ["R1"] } },
    [],
  );
  assert.deepEqual(plain(tables.tasks.map((t) => t.task_id)), ["R1"]);
  assert.deepEqual(plain(tables.tasks[0].tables), ["Table 1", "Table 2"]);
});

test("review recovery resumes a failed leaf and retains a completed sibling's citation identity", () => {
  const section = { id: "R", title: "Review findings", pages: [2, 3, 4, 5] };
  const [good, bad] = extraction.splitTask({ ...section, task_id: "R" }, {}, 5);
  const studies = frozen([
    {
      id: "S5",
      ref: "Author 2020",
      section: "R Review findings",
      extraction_task: good.task_id,
    },
    {
      id: "S6",
      ref: "Author 2021",
      section: "R Review findings",
      extraction_task: bad.task_id,
    },
    { id: "S4", ref: "Legacy citation", section: "R Review findings" },
  ]);
  const data = frozen({
    review_structure: true,
    review_sections: [section],
    reviewed_studies: studies,
    meta: {
      pages: 5,
      section_tasks: [good, bad],
      failed_sections: ["R"],
      failed_tasks: [bad.task_id],
    },
  });
  const plan = extraction.retryPlan(data, []);
  assert.deepEqual(plain(plan.tasks.map((t) => t.task_id)), [bad.task_id]);
  assert.deepEqual(plain(plan.retainedStudies.map((s) => s.id)), ["S5", "S4"]);
  assert.equal(plan.retainedStudies[0], studies[0]);
  const fallback = extraction.retryPlan(
    {
      review_structure: true,
      reviewed_studies: [],
      meta: { failed_sections: ["all"] },
    },
    [],
  );
  assert.equal(fallback.tasks[0].title, "본문 전체");
});

test("reference-only review recovery preserves all body rows, study IDs, and successful analyses", () => {
  const rows = frozen([{ study_id: "S8", mean: 0, extraction_task: "R1" }]);
  const studies = frozen([
    {
      id: "S8",
      ref: "Author 2020",
      reference_status: "pending",
      exposure: { dose: 0 },
    },
  ]);
  for (const section_tasks of [undefined, []]) {
    const data = frozen({
      review_structure: true,
      review_sections: [{ id: "R1", title: "Body", pages: [2] }],
      reviewed_studies: studies,
      analyses: [{ id: "analysis-ok" }],
      meta: {
        failed_sections: ["references"],
        failed_tasks: [],
        ...(section_tasks ? { section_tasks } : {}),
      },
    });
    const plan = extraction.retryPlan(data, rows);
    assert.equal(plan.canRetry, true);
    assert.equal(plan.pendingReviewReferences, true);
    assert.equal(plan.pendingReviewFindings, false);
    assert.equal(plan.tasks.length, 0);
    assert.equal(plan.retainedRows[0], rows[0]);
    assert.equal(plan.retainedStudies[0], studies[0]);
    assert.equal(plan.retainedAnalyses[0].id, "analysis-ok");
  }
});

test("pending citation states or failed findings allow review resume without inventing body tasks", () => {
  for (const [meta, studies, refs, findings] of [
    [{}, [{ id: "S1", reference_status: "pending" }], true, false],
    [
      { failed_sections: ["findings"] },
      [{ id: "S1", reference_status: "complete" }],
      false,
      true,
    ],
    [{ failed_sections: ["references", "findings"] }, [], true, true],
  ]) {
    const plan = extraction.retryPlan(
      { review_structure: true, reviewed_studies: studies, meta },
      [],
    );
    assert.equal(plan.canRetry, true);
    assert.equal(plan.tasks.length, 0);
    assert.equal(plan.pendingReviewReferences, refs);
    assert.equal(plan.pendingReviewFindings, findings);
  }
  const original = extraction.retryPlan(
    {
      reviewed_studies: [{ reference_status: "pending" }],
      meta: { failed_sections: ["references", "findings"] },
    },
    [],
  );
  assert.equal(original.canRetry, false);
  assert.equal(original.pendingReviewReferences, false);
  assert.equal(original.pendingReviewFindings, false);
});
