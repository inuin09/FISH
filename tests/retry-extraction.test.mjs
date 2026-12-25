import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const PAPER = "retry-paper";
const HASH = "same-pdf-fingerprint";
const TASK3 = "3.3::table:Table 3";
const TASK4 = "3.3::table:Table 4";
const plain = (value) => JSON.parse(JSON.stringify(value));

function workspace() {
  return {
    papers: {
      [PAPER]: {
        id: PAPER,
        title: "Retry checkpoint fixture",
        doi: "10.0000/retry-fixture",
        saved: "2026-12-20",
        nrows: 2,
      },
    },
    data: {
      [PAPER]: {
        publication: {
          title: "Retry checkpoint fixture",
          doi: "10.0000/retry-fixture",
          paper_type: "Original research article",
          paper_type_source: "manual",
          study_type: "research",
        },
        toxicants: [],
        organisms: [],
        groups: [],
        results_sections: [
          {
            id: "3.1",
            title: "Oxidative stress",
            kind: "endpoint",
            pages: [2],
          },
          {
            id: "3.3",
            title: "Biochemistry",
            kind: "endpoint",
            pages: [3, 4],
            tables: ["Table 3", "Table 4"],
            figures: ["Fig. 3"],
          },
        ],
        review_sections: [],
        supplementary: [],
        evidence: [],
        methods_pages: [1],
        figures: [{ label: "Fig. 3", page: 3 }],
        tables: [
          { label: "Table 3", page: 3 },
          { label: "Table 4", page: 4 },
        ],
        analyses: [
          {
            id: "original-pca",
            method: "PCA",
            group: "Integrated",
            section: "3.2 Integrated findings",
            extraction_task: "3.2",
            extraction_prompt_version: "fish-openai-v3",
            source_text: "Original PCA evidence",
          },
        ],
        figimgs: [
          {
            label: "Fig. 3",
            url: "data:image/png;base64,b3JpZ2luYWw=",
            region_method: "pdf_image_region",
            verification_status: "미검증",
            structure: { panels: [{ id: "A", plot_type: "boxplot" }] },
          },
        ],
        tabledata: [
          {
            label: "Table 3",
            columns: ["Endpoint", "Value"],
            rows: [["Original", 4.5]],
          },
        ],
        fig_extracted: "2026-12-20",
        external_snapshot: {
          retrieved_at: "2026-12-20T00:00:00Z",
          enrich: {
            "7439-92-1": {
              status: "ok",
              source_url: "https://example.org/original",
            },
          },
          species: {
            "test species": { accepted_scientific_name: "Test species" },
          },
        },
        external_lookups: [
          {
            provider: "Original source",
            status: "ok",
            checked_at: "2026-12-20",
          },
        ],
        meta: {
          provider: "openai",
          file_sha256: HASH,
          file_name: "fixture.pdf",
          started_at: "2026-12-20T00:00:00Z",
          extracted: "2026-12-20",
          prompt_version: "fish-openai-v3",
          statistics_version: "old-statistics",
          figure_version: "old-figures",
          context_mode: "full-text",
          graph_reading: false,
          status: "partial",
          failed_sections: ["3.3"],
          failed_tasks: [TASK3, TASK4],
          api_calls: [
            {
              id: "original-overview",
              model: "mock-old-model",
              status: "completed",
              input_tokens: 30,
              output_tokens: 20,
            },
            {
              id: "original-explicit-version",
              status: "completed",
              prompt_version: "older-explicit-version",
              context_mode: "old-explicit-context",
              run_started_at: "2026-12-19T00:00:00Z",
            },
          ],
        },
      },
    },
    rows: {
      [PAPER]: [
        {
          id: "old-verified",
          section: "3.1 Oxidative stress",
          extraction_task: "3.1",
          extraction_prompt_version: "fish-openai-v3",
          verification_status: "원문 확인 완료",
          verified_by: "human-reviewer",
          mean: 4.5,
          sd: 0.2,
          value_unit: "U/mg",
          value_source: "table",
          source_text: "Exact original verified evidence",
        },
        {
          id: "old-text",
          section: "3.3 Biochemistry",
          extraction_task: "3.3::text",
          verification_status: "미검증",
          source_text: "Previously extracted narrative",
        },
      ],
    },
    enrich: { cached: { status: "ok", original: true } },
    casmap: {},
    kosha: {},
    species: {},
    runs: [],
  };
}

function outputFor(label) {
  // 실제 압축 응답 형식도 앱의 열/행 복원과 통계 정규화를 통과시킵니다.
  return {
    columns: [
      "endpoint",
      "statistic_type",
      "mean",
      "sd",
      "value_unit",
      "value_source",
      "figure_table",
      "source_text",
    ],
    rows: [
      [
        `${label} endpoint`,
        "mean",
        0,
        0.25,
        "U/mg",
        "table",
        label,
        `${label}: mean 0 ± 0.25 U/mg`,
      ],
    ],
  };
}

function pageOutput(label, page, value = 0) {
  return {
    columns: [
      "endpoint",
      "mean",
      "statistic_type",
      "source_page",
      "source_text",
    ],
    rows: [[label, value, "mean", page, `Exact evidence on page ${page}`]],
  };
}

test("an incomplete task is split without repeating successful tables and finishes complete", async () => {
  const initial = workspace();
  const run = await harness(initial, [
    { target: "Table 3" },
    { target: "Table 4", fail: "incomplete_response" },
    { target: "Table 4", output: pageOutput("A", 3) },
    { target: "Table 4", output: pageOutput("B", 4, 2) },
  ]);
  assert.equal(await run.run(), "complete");
  const saved = run.stored();
  assertPreserved(initial, saved);
  assert.equal(run.requests.length, 4);
  assert.match(run.requests[2].prompt, /OUTPUT SCOPE[\s\S]*\[3\]/);
  assert.match(run.requests[3].prompt, /OUTPUT SCOPE[\s\S]*\[4\]/);
  assert.equal(saved.rows[PAPER].length, initial.rows[PAPER].length + 3);
  assert.deepEqual(plain(saved.data[PAPER].meta.failed_tasks), []);
  assert.equal(
    saved.data[PAPER].meta.api_calls.filter(
      (c) => c.error_code === "incomplete_response",
    ).length,
    1,
  );
  assert.equal(saved.data[PAPER].meta.recovery_history.length, 1);
  assert.ok(
    !saved.data[PAPER].meta.section_tasks.some((t) => t.task_id === TASK4),
  );
});

test("a cancelled split task resumes only its pending leaf and preserves completed sibling rows", async () => {
  const initial = workspace();
  const first = await harness(initial, [
    { target: "Table 3" },
    { target: "Table 4", fail: "incomplete_response" },
    { target: "Table 4", output: pageOutput("A", 3) },
    { target: "Table 4", fail: "cancelled" },
  ]);
  await first.run();
  const partial = first.stored();
  const pending = partial.data[PAPER].meta.failed_tasks;
  assert.equal(pending.length, 1);
  assert.match(pending[0], /pages:4$/);
  assert.equal(partial.rows[PAPER].length, initial.rows[PAPER].length + 2);
  const second = await harness(partial, [
    { target: "Table 4", output: pageOutput("B", 4, 2) },
  ]);
  assert.equal(await second.run(), "complete");
  const saved = second.stored();
  assertPreserved(initial, saved);
  assert.equal(second.requests.length, 1);
  assert.match(second.requests[0].prompt, /OUTPUT SCOPE[\s\S]*\[4\]/);
  assert.deepEqual(
    plain(saved.rows[PAPER].filter((r) => r.endpoint === "A")),
    plain(partial.rows[PAPER].filter((r) => r.endpoint === "A")),
  );
  assert.equal(saved.rows[PAPER].length, initial.rows[PAPER].length + 3);
  assert.equal(saved.data[PAPER].meta.recovery_history.length, 1);
});

test("a page split with out-of-scope evidence fails that entire leaf while retaining the valid sibling", async () => {
  const initial = workspace();
  const invalid = pageOutput("invalid", 4);
  invalid.rows.unshift(pageOutput("valid-before-invalid", 3).rows[0]);
  const run = await harness(initial, [
    { target: "Table 3" },
    { target: "Table 4", fail: "incomplete_response" },
    { target: "Table 4", output: invalid },
    { target: "Table 4", output: pageOutput("B", 4, 2) },
  ]);
  assert.equal(await run.run(), "partial");
  const saved = run.stored();
  assert.equal(
    saved.rows[PAPER].some((r) => /invalid/.test(r.endpoint)),
    false,
  );
  assert.equal(
    saved.rows[PAPER].some((r) => r.endpoint === "B"),
    true,
  );
  assert.equal(saved.data[PAPER].meta.failed_tasks.length, 1);
  assert.match(saved.data[PAPER].meta.failed_tasks[0], /pages:3$/);
});

async function harness(
  initial,
  plans,
  {
    focused = true,
    graph = true,
    figures = true,
    sourcePages,
    fingerprint = HASH,
    beforeCall,
  } = {},
) {
  // 브라우저/파일 입출력만 대체하고 실제 extract·retryPlan·savePaper·통계 함수를 실행합니다.
  // 작업 중인 앱 변경을 반영하도록 하네스 생성 때마다 파일을 새로 읽습니다.
  const [
    appSource,
    statisticsSource,
    figuresSource,
    extractionSource,
    sourceAuditSource,
  ] = await Promise.all(
    [
      "app.js",
      "statistics.js",
      "figures.js",
      "extraction.js",
      "source-audit.js",
    ].map((file) => readFile(new URL(`../${file}`, import.meta.url), "utf8")),
  );
  const marker = "  /* ---------- 이벤트 ---------- */";
  assert.ok(
    appSource.includes(marker),
    "app initialization boundary must exist",
  );
  let stored = structuredClone(initial);
  const saves = [],
    requests = [],
    samples = [],
    pageImages = [];
  const unexpected = { figures: 0, external: 0 };
  const elements = new Map();
  const element = (id) => {
    if (!elements.has(id))
      elements.set(id, {
        checked:
          id === "focused"
            ? focused
            : id === "graph"
              ? graph
              : id === "figs"
                ? figures
                : ["figs", "external"].includes(id),
        value: "",
        textContent: "",
        innerHTML: "",
        hidden: false,
        disabled: false,
        classList: { add() {}, remove() {} },
      });
    return elements.get(id);
  };
  let app;
  const context = vm.createContext({
    structuredClone,
    AbortController,
    URL,
    Blob,
    addEventListener() {},
    document: {
      getElementById: element,
      querySelectorAll: () => [],
      createElement: () => ({
        innerHTML: "",
        get value() {
          return this.innerHTML;
        },
      }),
    },
    FishRuntime: {
      load: () => structuredClone(stored),
      save: async (value) => {
        stored = structuredClone(value);
        saves.push(structuredClone(value));
      },
      createSample: () => {
        const sample = {
          calls: [],
          limits: async () => ({ images: { maxCount: 4 } }),
          json: async (prompt, options) => {
            const match = prompt.match(/Extract values only from (Table \d+),/);
            const target =
              match?.[1] ||
              prompt.match(/Target: results subsection (\S+)/)?.[1] ||
              "unexpected-overview";
            requests.push({
              target,
              prompt,
              image_count: options.images?.length || 0,
            });
            beforeCall?.(target, {
              stored: structuredClone(stored),
              saves,
              requests,
            });
            const next = plans.shift();
            assert.ok(next, `unexpected model call: ${target}`);
            assert.equal(
              target,
              next.target,
              "only pending tasks may invoke the model",
            );
            const record = {
              id: `retry-call-${samples.indexOf(sample)}-${sample.calls.length + 1}`,
              target,
              model: "mock-retry-model",
              input_tokens: 10,
              output_tokens: next.fail ? 0 : 5,
              status: next.fail ? "failed" : "completed",
              ...(next.fail ? { error_code: next.fail } : {}),
            };
            sample.calls.push(record);
            if (next.fail) {
              if (next.fail === "cancelled") app.S.ctl.abort();
              throw Object.assign(
                new Error(
                  next.fail === "rate_limited"
                    ? "HTTP 429 mock"
                    : "Cancelled mock",
                ),
                {
                  code: next.fail,
                  ...(next.fail === "incomplete_response"
                    ? { meta: { incomplete_reason: "max_output_tokens" } }
                    : {}),
                },
              );
            }
            return structuredClone(next.output || outputFor(target));
          },
        };
        samples.push(sample);
        return sample;
      },
    },
    __deps: {
      fingerprint,
      doc: {
        pdf: {},
        doi: "10.0000/retry-fixture",
        lineNumbers: false,
        pages:
          sourcePages ||
          Array.from({ length: 4 }, (_, i) =>
            `Page ${i + 1}. Methods and exact source evidence. `.repeat(8),
          ),
        text: "Complete source text. ".repeat(50),
      },
      pageImage: async (_pdf, page) => {
        pageImages.push(page);
        return new Blob([`mock page ${page}`], { type: "image/png" });
      },
      figureTask: async () => {
        unexpected.figures++;
        throw new Error(
          "Figures must not be re-extracted during a section retry",
        );
      },
      externalTask: async () => {
        unexpected.external++;
        throw new Error(
          "External sources must not be refetched during a section retry",
        );
      },
    },
  });
  vm.runInContext("globalThis.window = globalThis;", context);
  for (const source of [
    statisticsSource,
    figuresSource,
    extractionSource,
    sourceAuditSource,
  ])
    vm.runInContext(source, context);
  vm.runInContext(
    appSource.slice(0, appSource.indexOf(marker)) +
      `
    readPdf = async () => __deps.doc;
    fileHash = async () => __deps.fingerprint;
    render = () => {};
    step = (list, i, cls, text) => { list[i].cls = cls; if (text) list[i].t = text; };
    pageImage = __deps.pageImage;
    figTables = __deps.figureTask;
    enrichPaper = __deps.externalTask;
    globalThis.__app = { S, hydrate, extract };
  }`,
    context,
  );
  app = context.__app;
  app.hydrate(structuredClone(initial));
  app.S.storageReady = true;
  app.S.serviceReady = true;
  app.S.file = { name: "fixture.pdf" };
  return {
    app,
    saves,
    requests,
    samples,
    pageImages,
    unexpected,
    stored: () => structuredClone(stored),
    message: () => element("upmsg").textContent,
    run: () => app.extract(PAPER, { retryFailed: true }),
  };
}

test("new overview receives condition page images only when a visual option is enabled", async () => {
  for (const visual of [true, false]) {
    const initial = workspace();
    initial.papers = {};
    initial.data = {};
    initial.rows = {};
    const h = await harness(
      initial,
      [{ target: "unexpected-overview", fail: "cancelled" }],
      {
        graph: false,
        figures: visual,
        sourcePages: [
          "Materials and methods. Body length 14.2 7 1.9 cm. ".repeat(4),
          "Table 1. Water quality and experimental conditions. Temperature 18 C. ".repeat(
            4,
          ),
        ],
      },
    );
    await h.app.extract(null);
    assert.equal(h.requests.length, 1);
    assert.equal(h.requests[0].image_count, visual ? 2 : 0);
    assert.deepEqual(h.pageImages, visual ? [1, 2] : []);
    assert.match(h.requests[0].prompt, /source_issues/);
    assert.equal(
      h.requests[0].prompt.includes("Attached images are PDF pages 1, 2"),
      visual,
    );
  }
});

function assertPreserved(initial, current) {
  const original = initial.data[PAPER],
    actual = current.data[PAPER];
  for (const key of [
    "figimgs",
    "tabledata",
    "fig_extracted",
    "external_snapshot",
    "external_lookups",
  ])
    assert.deepEqual(
      plain(actual[key]),
      plain(original[key]),
      `${key} must survive retry checkpoints`,
    );
  for (const key of [
    "prompt_version",
    "statistics_version",
    "figure_version",
    "started_at",
    "extracted",
    "context_mode",
    "graph_reading",
    "file_sha256",
  ])
    assert.equal(
      actual.meta[key],
      original.meta[key],
      `initial ${key} must not become the retry setting`,
    );
  for (const row of initial.rows[PAPER].filter(
    (row) => row.id === "old-verified" || row.id === "old-text",
  ))
    assert.deepEqual(
      plain(current.rows[PAPER].find((candidate) => candidate.id === row.id)),
      row,
      "successful original rows must not be normalized or reset",
    );
  assert.deepEqual(
    plain(actual.analyses),
    original.analyses || [],
    "endpoint extraction must not fabricate analysis records",
  );
  assert.deepEqual(plain(current.enrich), initial.enrich);
  assert.equal(current.papers[PAPER].saved, initial.papers[PAPER].saved);
}

test("a cancelled retry checkpoints new source discrepancies instead of retaining a stale clean audit", async () => {
  const initial = workspace();
  initial.data[PAPER].toxicants = [{ id: "T1", name: "lead" }];
  initial.data[PAPER].groups = [{ id: "G1", concentrations: ["80 mg/kg"] }];
  initial.rows[PAPER][0].source_text = "The blood plasma was analyzed.";
  initial.data[PAPER].source_audit = {
    version: "2026-12-24.1",
    scope: "pdf_text_and_extracted_fields",
    status: "no_flags_in_checked_scope",
    issues: [],
    summary: { total: 0 },
    source_excerpts: [],
  };
  const output = outputFor("Table 3");
  output.rows[0][7] = "The blood serum was analyzed.";
  const h = await harness(initial, [
    { target: "Table 3", output },
    { target: "Table 4", fail: "cancelled" },
  ]);
  assert.equal(await h.run(), "failed");
  const saved = h.stored();
  const audit = saved.data[PAPER].source_audit;
  assert.equal(saved.data[PAPER].meta.status, "partial");
  assert.equal(saved.data[PAPER].meta.prompt_version, "fish-openai-v3");
  assert.equal(audit.scope, "pdf_text_and_extracted_fields");
  assert.equal(audit.status, "review_needed");
  const issue = audit.issues.find(
    (item) => item.kind === "specimen_label_discrepancy",
  );
  assert.ok(
    issue,
    "newly saved evidence must be included even if the next task is cancelled",
  );
  assert.equal(issue.status, "needs_review");
  assert.equal(issue.corrected_value, null);
  assert.ok(issue.evidence.some((item) => item.text.includes("serum")));
  assert.ok(issue.evidence.some((item) => item.text.includes("plasma")));
  assert.equal(initial.data[PAPER].source_audit.issues.length, 0);
});

for (const interruption of ["cancelled", "rate_limited"]) {
  test(`actual extract checkpoints Table 3 before Table 4 ${interruption}, then retries only Table 4 after reload`, async () => {
    const initial = workspace();
    const originalJson = JSON.stringify(initial);
    const first = await harness(
      initial,
      [{ target: "Table 3" }, { target: "Table 4", fail: interruption }],
      {
        beforeCall(target, state) {
          if (target !== "Table 4") return;
          assert.ok(
            state.saves.length >= 1,
            "Table 3 must be durable before the next request begins",
          );
          assert.equal(
            state.stored.rows[PAPER].filter((r) => r.extraction_task === TASK3)
              .length,
            1,
          );
          assert.deepEqual(plain(state.stored.data[PAPER].meta.failed_tasks), [
            TASK4,
          ]);
        },
      },
    );
    assert.equal(await first.run(), "failed");
    assert.deepEqual(
      first.requests.map((r) => r.target),
      ["Table 3", "Table 4"],
    );
    assert.deepEqual(
      first.requests.map((r) => r.image_count),
      [1, 1],
    );
    assert.deepEqual(first.pageImages, [3, 4]);
    const partial = first.stored();
    assertPreserved(initial, partial);
    assert.equal(first.app.S.busy, false);
    assert.equal(partial.data[PAPER].meta.status, "partial");
    assert.deepEqual(plain(partial.data[PAPER].meta.failed_sections), ["3.3"]);
    assert.deepEqual(plain(partial.data[PAPER].meta.failed_tasks), [TASK4]);
    assert.equal(partial.rows[PAPER].length, initial.rows[PAPER].length + 1);
    const table3 = partial.rows[PAPER].find((r) => r.extraction_task === TASK3);
    assert.equal(
      table3.mean,
      0,
      "reported zero must survive model output decoding",
    );
    assert.equal(table3.verification_status, "미검증");
    assert.equal(table3.extraction_prompt_version, "fish-openai-v6.1");
    assert.equal(
      partial.data[PAPER].meta.retry_history.length,
      1,
      "multiple checkpoints must not duplicate a run",
    );
    assert.deepEqual(
      plain(partial.data[PAPER].meta.retry_history[0].completed_tasks),
      [TASK3],
    );
    assert.equal(partial.data[PAPER].meta.api_calls.length, 4);
    assert.equal(
      partial.data[PAPER].meta.api_calls.at(-1).error_code,
      interruption,
    );
    assert.deepEqual(
      plain(partial.runs),
      [],
      "checkpointed calls must not also be counted in orphaned runs",
    );
    assert.deepEqual(first.unexpected, { figures: 0, external: 0 });

    // 브라우저를 다시 열어도 저장된 완료 작업으로부터 이어서 진행해야 합니다.
    const second = await harness(partial, [{ target: "Table 4" }], {
      graph: false,
      focused: false,
    });
    assert.equal(await second.run(), "complete");
    assert.deepEqual(
      second.requests.map((r) => r.target),
      ["Table 4"],
    );
    assert.deepEqual(second.pageImages, []);
    assert.deepEqual(second.unexpected, { figures: 0, external: 0 });
    const complete = second.stored();
    assertPreserved(initial, complete);
    assert.equal(complete.data[PAPER].meta.status, "complete");
    assert.deepEqual(plain(complete.data[PAPER].meta.failed_sections), []);
    assert.deepEqual(plain(complete.data[PAPER].meta.failed_tasks), []);
    assert.equal(complete.rows[PAPER].length, initial.rows[PAPER].length + 2);
    assert.deepEqual(
      plain(complete.rows[PAPER].find((r) => r.extraction_task === TASK3)),
      plain(table3),
    );
    assert.equal(
      complete.rows[PAPER].filter((r) => r.extraction_task === TASK4).length,
      1,
    );
    const meta = complete.data[PAPER].meta;
    assert.equal(meta.latest_prompt_version, "fish-openai-v6.1");
    assert.equal(meta.retry_history.length, 2);
    assert.deepEqual(plain(meta.retry_history.map((run) => run.tasks)), [
      [TASK3, TASK4],
      [TASK4],
    ]);
    assert.deepEqual(
      plain(meta.retry_history.map((run) => run.completed_tasks)),
      [[TASK3], [TASK4]],
    );
    assert.deepEqual(plain(meta.retry_history.map((run) => run.context_mode)), [
      "focused-pages",
      "full-text",
    ]);
    assert.equal(
      meta.api_calls.length,
      5,
      "old and retry API calls must each appear exactly once",
    );
    assert.equal(meta.api_calls[0].prompt_version, "fish-openai-v3");
    assert.equal(meta.api_calls[0].context_mode, "full-text");
    assert.equal(
      meta.api_calls[0].run_started_at,
      initial.data[PAPER].meta.started_at,
    );
    assert.equal(meta.api_calls[1].prompt_version, "older-explicit-version");
    assert.equal(meta.api_calls[1].context_mode, "old-explicit-context");
    assert.equal(meta.api_calls[1].run_started_at, "2026-12-19T00:00:00Z");
    for (const call of meta.api_calls.slice(2))
      assert.equal(call.prompt_version, "fish-openai-v6.1");
    assert.deepEqual(
      plain(meta.api_calls.slice(2).map((call) => call.context_mode)),
      ["focused-pages", "focused-pages", "full-text"],
    );
    assert.equal(
      meta.api_calls[2].run_started_at,
      meta.retry_history[0].started_at,
    );
    assert.equal(
      meta.api_calls[3].run_started_at,
      meta.retry_history[0].started_at,
    );
    assert.equal(
      meta.api_calls[4].run_started_at,
      meta.retry_history[1].started_at,
    );
    assert.equal(
      JSON.stringify(initial),
      originalJson,
      "test fixture must remain immutable through app execution",
    );
  });
}

test("actual extract retries a legacy all fallback without inventing integrated analyses", async () => {
  const initial = workspace();
  initial.data[PAPER].results_sections = [];
  delete initial.data[PAPER].analyses;
  initial.data[PAPER].meta.failed_sections = ["all"];
  delete initial.data[PAPER].meta.failed_tasks;
  initial.rows[PAPER].push({
    id: "replace-failed-all",
    section: "all 결과 전체",
    mean: 999,
    source_text: "failed legacy row",
  });
  const app = await harness(
    initial,
    [{ target: "all", output: { rows: [] } }],
    { graph: false },
  );
  assert.equal(await app.run(), "complete");
  assert.deepEqual(
    app.requests.map((r) => r.target),
    ["all"],
  );
  const result = app.stored();
  assertPreserved(initial, result);
  assert.equal(result.rows[PAPER].length, 2);
  assert.ok(result.rows[PAPER].every((row) => row.id !== "replace-failed-all"));
  assert.deepEqual(plain(result.data[PAPER].analyses), []);
  assert.deepEqual(plain(result.data[PAPER].meta.failed_tasks), []);
  assert.deepEqual(plain(result.data[PAPER].meta.retry_history[0].tasks), [
    "all",
  ]);
  assert.deepEqual(
    plain(result.data[PAPER].meta.retry_history[0].completed_tasks),
    ["all"],
  );
});

test("actual extract rejects a different PDF before model calls and preserves the old paper", async () => {
  const initial = workspace();
  const app = await harness(initial, [], { fingerprint: "different-pdf" });
  assert.equal(await app.run(), "failed");
  assert.deepEqual(app.requests, []);
  assert.match(app.message(), /동일한 PDF/);
  const result = app.stored();
  assert.deepEqual(plain(result.data[PAPER]), initial.data[PAPER]);
  assert.deepEqual(plain(result.rows[PAPER]), initial.rows[PAPER]);
  assert.equal(result.runs.length, 1);
  assert.deepEqual(plain(result.runs[0].api_calls), []);
});
