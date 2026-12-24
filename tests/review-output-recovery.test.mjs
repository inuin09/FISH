import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const plain = (value) => JSON.parse(JSON.stringify(value));
const SECTION = "4";
const DOI = "10.0000/review-output-recovery";
let harnessSequence = 0;
const overview = () => ({
  publication: {
    title: "Review output recovery fixture",
    doi: DOI,
    authors: ["Fixture Author"],
    study_type: "review",
    paper_type: "Narrative review",
  },
  toxicants: [{ id: "T1", name: "lead", cas: "NR" }],
  organisms: [],
  groups: [],
  methods_pages: [1],
  results_sections: [],
  review_sections: [
    {
      id: SECTION,
      title: "Reviewed toxic effects",
      pages: [2, 3],
      tables: [],
      figures: [],
    },
  ],
  figures: [],
  tables: [],
  supplementary: [],
  evidence: [],
});

function sectionOutput(page) {
  const ref = page === 2 ? "11" : "22";
  return {
    studies: [
      {
        ref,
        toxicant_name: "lead",
        scientific_name_reported: `Species ${page}`,
        exposure_concentration: `${page} mg/L`,
        exposure_duration: "7 d",
        source_page: page,
        source_text: `Study [${ref}] exposed Species ${page} at ${page} mg/L.`,
      },
    ],
    rows: [
      {
        ref,
        toxicant_name: "lead",
        scientific_name_reported: `Species ${page}`,
        endpoint: `Endpoint ${page}`,
        quantitative_result: page === 2 ? "0" : "5",
        evidence_type: "Secondary evidence",
        link_status: "clear",
        source_page: page,
        source_text: `Study [${ref}] reported Endpoint ${page}.`,
      },
    ],
  };
}

const bibliography = (refs = ["11", "22"]) => ({
  refs: refs.map((ref) => ({
    ref,
    authors: `Author ${ref}`,
    year: "2020",
    title: `Study ${ref}`,
    journal: "Fixture journal",
    doi: `10.0000/study-${ref}`,
  })),
});
const findings = () => ({
  findings: {
    fixture: [
      {
        finding: "Review synthesis",
        evidence_type: "Synthesized evidence",
        source_page: 3,
        source_text: "Synthesis evidence.",
      },
    ],
  },
});
const limited = (reason = "max_output_tokens") => ({
  target: "review:all",
  fail: "incomplete_response",
  meta: { ...(reason === null ? {} : { incomplete_reason: reason }) },
});

async function harness(
  plans,
  { initial: initialWorkspace, enableOptions = false, figureResult } = {},
) {
  // 실제 app.extract와 저장·참고문헌 연결을 실행하고 PDF/모델/DOM 경계만 대체합니다.
  const names = [
    "app.js",
    "statistics.js",
    "figures.js",
    "extraction.js",
    "source-audit.js",
  ];
  const sources = await Promise.all(
    names.map((name) =>
      readFile(new URL(`../${name}`, import.meta.url), "utf8"),
    ),
  );
  const marker = "  /* ---------- 이벤트 ---------- */";
  assert.ok(sources[0].includes(marker));
  const initial = initialWorkspace || {
    papers: {},
    data: {},
    rows: {},
    enrich: {},
    casmap: {},
    kosha: {},
    species: {},
    runs: [],
  };
  let stored = structuredClone(initial);
  const pending = structuredClone(plans),
    requests = [],
    saves = [],
    calls = [],
    steps = [];
  const runId = ++harnessSequence;
  const elements = new Map();
  const element = (id) => {
    if (!elements.has(id))
      elements.set(id, {
        checked:
          id === "focused" ||
          (enableOptions && ["graph", "figs", "external"].includes(id)),
        value: "",
        textContent: "",
        innerHTML: "",
        hidden: false,
        disabled: false,
        classList: { add() {}, remove() {} },
      });
    return elements.get(id);
  };
  const pages = [
    "Review introduction and literature methods. ".repeat(8),
    "Review section 4. Study [11], Species 2, 2 mg/L, Endpoint 2 value 0. ".repeat(
      8,
    ),
    "Review section 4 continued. Study [22], Species 3, 3 mg/L, Endpoint 3 value 5. ".repeat(
      8,
    ),
    "References\n11. Author 11. Study 11. 2020.\n22. Author 22. Study 22. 2020. ".repeat(
      5,
    ),
  ];
  const context = vm.createContext({
    structuredClone,
    AbortController,
    Blob,
    URL,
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
      createSample: () => ({
        calls,
        limits: async () => ({ images: { maxCount: 4 } }),
        json: async (prompt, options) => {
          const scope = prompt.match(
            /primary source_page is one of \[([^\]]+)\]/,
          );
          const outputPages = scope
            ? scope[1].split(",").map((value) => Number(value.trim()))
            : [];
          const target = prompt.includes("Target: body section")
            ? `review:${outputPages.length ? outputPages.join(",") : "all"}`
            : prompt.includes("Task: find these citations")
              ? "references"
              : prompt.includes("Task: summarise its integrated findings")
                ? "findings"
                : "overview";
          requests.push({
            target,
            prompt,
            outputPages,
            image_count: options.images?.length || 0,
          });
          const next = pending.shift();
          assert.ok(next, `Unexpected model call: ${target}`);
          assert.equal(
            target,
            next.target,
            "The actual review workflow must request each task once in order",
          );
          const usage =
            next.fail === "incomplete_response"
              ? { input_tokens: 170, output_tokens: 16000, total_tokens: 16170 }
              : next.fail
                ? undefined
                : { input_tokens: 13, output_tokens: 7, total_tokens: 20 };
          const record = {
            response_id: `mock-review-response-${runId}-${calls.length + 1}`,
            model: "mock-model",
            status: next.fail ? "failed" : "completed",
            usage,
            duration_ms: 10,
            ...(next.fail ? { error_code: next.fail, ...next.meta } : {}),
          };
          calls.push(record);
          if (next.fail) {
            if (next.fail === "cancelled") context.__app.S.ctl.abort();
            throw Object.assign(new Error("Mock extraction failure"), {
              code: next.fail,
              meta: { ...next.meta, usage },
            });
          }
          return structuredClone(next.output);
        },
      }),
    },
    __deps: {
      doc: {
        pdf: {},
        doi: DOI,
        lineNumbers: false,
        pages,
        text: pages
          .map((page, i) => `=== Page ${i + 1} ===\n${page}`)
          .join("\n\n"),
      },
      step: (list, index, status, message) => {
        list[index].cls = status;
        if (message) list[index].t = message;
        steps.push({ status, message: message || list[index].t });
      },
      figureTask: async () => {
        assert.ok(figureResult, "Unexpected figure extraction");
        calls.push({
          response_id: `figure-mock-${runId}`,
          status: "completed",
          usage: { total_tokens: 10 },
        });
        return structuredClone(figureResult);
      },
      prohibited: async () => {
        throw new Error(
          "Figure extraction/external enrichment must not run in this fixture",
        );
      },
    },
  });
  vm.runInContext("globalThis.window = globalThis;", context);
  for (const source of sources.slice(1)) vm.runInContext(source, context);
  vm.runInContext(
    sources[0].slice(0, sources[0].indexOf(marker)) +
      `
    readPdf = async () => __deps.doc;
    fileHash = async () => "review-fixture-fingerprint";
    render = () => {};
    renderSheet = () => {};
    step = __deps.step;
    pageImage = __deps.prohibited;
    figTables = __deps.figureTask;
    enrichPaper = __deps.prohibited;
    globalThis.__app = { S, hydrate, extract, redoFigs };
  }`,
    context,
  );
  const app = context.__app;
  app.hydrate(structuredClone(initial));
  app.S.storageReady = true;
  app.S.serviceReady = true;
  app.S.file = { name: "review-fixture.pdf" };
  return {
    requests,
    calls,
    saves,
    steps,
    pending,
    run: (again = null, options = {}) => app.extract(again, options),
    redo: (id) => app.redoFigs(id),
    extractionStatus: () => app.S.extractionStatus,
    workspace: () => structuredClone(stored),
    result: () => {
      assert.equal(
        Object.keys(stored.data).length,
        1,
        `Exactly one review must be stored: ${element("upmsg").textContent}`,
      );
      const id = Object.keys(stored.data)[0];
      return {
        data: plain(stored.data[id]),
        rows: plain(stored.rows[id]),
        runs: plain(stored.runs),
      };
    },
  };
}

function recoveryPlans(child3 = sectionOutput(3), refs = ["11", "22"]) {
  return [
    { target: "overview", output: overview() },
    limited(),
    { target: "review:2", output: sectionOutput(2) },
    { target: "review:3", output: child3 },
    { target: "references", output: bibliography(refs) },
    { target: "findings", output: findings() },
  ];
}

function compactReview(page) {
  const original = sectionOutput(page);
  const encode = (record, id) => ({
    columns: [
      ...Object.keys(record).filter(
        (key) => !["source_page", "source_text"].includes(key),
      ),
      "evidence_id",
    ],
    evidence: {
      id,
      source_page: record.source_page,
      source_text: record.source_text,
    },
  });
  const study = encode(original.studies[0], "S"),
    row = encode(original.rows[0], "R");
  return {
    evidence: [study.evidence, row.evidence],
    study_columns: study.columns,
    studies: [
      study.columns.map((column) =>
        column === "evidence_id" ? "S" : original.studies[0][column],
      ),
    ],
    columns: row.columns,
    rows: [
      row.columns.map((column) =>
        column === "evidence_id" ? "R" : original.rows[0][column],
      ),
    ],
  };
}

test("compact review studies and result rows preserve distinct source evidence, zero and citation links", async () => {
  const plans = recoveryPlans(compactReview(3));
  plans[2].output = compactReview(2);
  const h = await harness(plans);
  assert.equal(await h.run(), "complete");
  const result = h.result();
  assertCallLedger(h, result, 6);
  assert.equal(result.rows[0].quantitative_result, "0");
  assert.equal(
    result.data.reviewed_studies[0].source_text,
    sectionOutput(2).studies[0].source_text,
  );
  assert.equal(
    result.rows[0].source_text,
    sectionOutput(2).rows[0].source_text,
  );
  assert.deepEqual(result.rows[0].study_ids, ["S1"]);
  assert.deepEqual(result.rows[1].study_ids, ["S2"]);
  assert.ok(result.rows.every((row) => !Object.hasOwn(row, "evidence_id")));
});

test("a truncated compact review study rejects its entire child without leaking results or references", async () => {
  const plans = recoveryPlans(sectionOutput(3), ["22"]);
  plans[2].output = compactReview(2);
  plans[2].output.studies[0].pop();
  const h = await harness(plans);
  assert.equal(await h.run(), "partial");
  const result = h.result();
  assert.equal(result.rows.length, 1);
  assert.equal(result.data.reviewed_studies.length, 1);
  assert.equal(result.data.reviewed_studies[0].ref, "22");
  assert.equal(result.rows[0].source_page, 3);
});

function assertCallLedger(h, result, count) {
  assert.equal(
    h.pending.length,
    0,
    "All planned calls including references and synthesis must execute",
  );
  assert.equal(result.data.meta.api_calls.length, count);
  assert.equal(
    new Set(result.data.meta.api_calls.map((call) => call.response_id)).size,
    count,
  );
  const failed = result.data.meta.api_calls.filter(
    (call) => call.status === "failed",
  );
  assert.equal(failed.length, 1);
  assert.equal(failed[0].error_code, "incomplete_response");
  assert.deepEqual(failed[0].usage, {
    input_tokens: 170,
    output_tokens: 16000,
    total_tokens: 16170,
  });
  assert.equal(
    result.data.meta.api_calls.reduce(
      (sum, call) => sum + call.usage.total_tokens,
      0,
    ),
    16170 + (count - 1) * 20,
  );
  assert.deepEqual(
    result.runs,
    [],
    "Saved review calls must not also be recorded as orphaned failed runs",
  );
}

test("actual review extraction recovers a capped two-page section and links separate studies without duplicates", async () => {
  const h = await harness(recoveryPlans());
  assert.equal(await h.run(), "complete");
  const result = h.result(),
    data = result.data;
  assert.equal(data.review_structure, true);
  assert.equal(data.meta.status, "complete");
  assert.deepEqual(data.meta.failed_sections, []);
  assert.deepEqual(data.meta.failed_tasks, []);
  assert.deepEqual(
    h.requests.map((request) => request.target),
    [
      "overview",
      "review:all",
      "review:2",
      "review:3",
      "references",
      "findings",
    ],
  );
  assert.deepEqual(
    data.reviewed_studies.map((study) => [
      study.id,
      study.ref,
      study.source_page,
      study.reference_doi,
    ]),
    [
      ["S1", "11", 2, "10.0000/study-11"],
      ["S2", "22", 3, "10.0000/study-22"],
    ],
  );
  assert.deepEqual(
    result.rows.map((row) => [
      row.ref,
      row.endpoint,
      row.quantitative_result,
      row.source_page,
      row.study_ids,
    ]),
    [
      ["11", "Endpoint 2", "0", 2, ["S1"]],
      ["22", "Endpoint 3", "5", 3, ["S2"]],
    ],
  );
  assert.equal(data.findings.fixture[0].finding, "Review synthesis");
  assert.equal(data.meta.section_tasks.length, 2);
  assert.deepEqual(
    data.meta.section_tasks.map((task) => task.output_pages),
    [[2], [3]],
  );
  assert.deepEqual(
    result.rows.map((row) => row.extraction_task),
    data.meta.section_tasks.map((task) => task.task_id),
  );
  assert.equal(data.meta.recovery_history.length, 1);
  assert.equal(data.meta.recovery_history[0].task_id, SECTION);
  assert.equal(data.meta.recovery_history[0].reason, "incomplete_response");
  assert.deepEqual(data.meta.recovery_history[0].output_pages, [[2], [3]]);
  for (const request of h.requests.filter(
    (request) =>
      request.target.startsWith("review:") && request.outputPages.length,
  )) {
    assert.match(
      request.prompt,
      /Do not change a source_page to fit the assignment/,
    );
    assert.match(request.prompt, /=== Page 2 ===/);
    assert.match(request.prompt, /=== Page 3 ===/);
  }
  assertCallLedger(h, result, 6);
});

function assertOnlySuccessfulChild(h, result) {
  assert.equal(result.data.meta.status, "partial");
  assert.deepEqual(result.data.meta.failed_sections, [SECTION]);
  const failedTask = result.data.meta.section_tasks.find((task) =>
    task.output_pages.includes(3),
  );
  assert.deepEqual(result.data.meta.failed_tasks, [failedTask.task_id]);
  assert.deepEqual(
    result.data.reviewed_studies.map((study) => study.ref),
    ["11"],
  );
  assert.deepEqual(
    result.rows.map((row) => [row.ref, row.source_page, row.study_ids]),
    [["11", 2, ["S1"]]],
  );
  assert.match(
    h.requests.find((request) => request.target === "references").prompt,
    /Citations: \["11"\]/,
  );
  assert.equal(result.data.findings.fixture[0].finding, "Review synthesis");
  assertCallLedger(h, result, 6);
}

test("an out-of-scope row rejects its whole review child but retains the other successful child", async () => {
  const child = sectionOutput(3);
  child.rows.push({
    ...child.rows[0],
    endpoint: "Must not leak",
    source_page: 2,
  });
  const h = await harness(recoveryPlans(child, ["11"]));
  assert.equal(await h.run(), "partial");
  assertOnlySuccessfulChild(h, h.result());
  assert.ok(
    h.steps.some(
      (step) => step.status === "err" && /분할 구간 밖/.test(step.message),
    ),
  );
});

test("valid reviewed studies cannot leak when the same child has malformed rows", async () => {
  for (const malformed of [null, [sectionOutput(3).rows[0], null]]) {
    const child = sectionOutput(3);
    child.rows = malformed;
    const h = await harness(recoveryPlans(child, ["11"]));
    assert.equal(await h.run(), "partial");
    assertOnlySuccessfulChild(h, h.result());
  }
});

test("review content filtering and unspecified incomplete causes never trigger automatic page retries", async () => {
  for (const reason of ["content_filter", "unknown", null]) {
    const h = await harness([
      { target: "overview", output: overview() },
      limited(reason),
      { target: "findings", output: findings() },
    ]);
    assert.equal(await h.run(), "partial");
    const result = h.result();
    assert.deepEqual(result.data.meta.recovery_history, []);
    assert.deepEqual(result.data.meta.failed_tasks, [SECTION]);
    assert.deepEqual(result.data.reviewed_studies, []);
    assert.deepEqual(result.rows, []);
    assert.deepEqual(
      h.requests.map((request) => request.target),
      ["overview", "review:all", "findings"],
    );
    assertCallLedger(h, result, 3);
  }
});

const EXISTING = "review-existing";
function retryWorkspace() {
  const data = overview();
  data.review_structure = true;
  data.review_sections.unshift({
    id: "3",
    title: "Earlier reviewed effects",
    pages: [1],
    figures: [],
    tables: [],
  });
  data.publication.paper_type_source = "manual";
  data.reviewed_studies = [
    {
      id: "S7",
      ref: "11",
      section: "3 Earlier reviewed effects",
      extraction_task: "3",
      source_page: 1,
      source_text: "Previously verified study evidence",
      toxicant_name: "lead",
      scientific_name_reported: "Species 2",
      verification_status: "원문 확인 완료",
      verified_by: "human-reviewer",
      reference_authors: "Verified Author",
      reference_year: "2020",
      reference_title: "Verified existing study",
      reference_journal: "Verified journal",
      reference_doi: "10.0000/study-11",
      reference_status: "complete",
    },
  ];
  data.findings = {
    original: [
      {
        finding: "Previously reviewed synthesis",
        source_page: 3,
        verification_status: "원문 확인 완료",
      },
    ],
  };
  data.figimgs = [
    { label: "Fig. 1", url: "data:image/png;base64,b3JpZ2luYWw=" },
  ];
  data.tabledata = [
    {
      label: "Table 1",
      columns: ["Endpoint", "Value"],
      rows: [["Original", 0]],
    },
  ];
  data.external_snapshot = {
    enrich: { original: { status: "ok", preserved: true } },
  };
  data.external_lookups = [{ provider: "Fixture original", status: "ok" }];
  data.meta = {
    provider: "openai",
    prompt_version: "fish-openai-v5",
    figure_version: "old-figure-version",
    statistics_version: "old-statistics-version",
    context_mode: "full-text",
    started_at: "2026-12-20T00:00:00Z",
    extracted: "2026-12-20",
    file_sha256: "review-fixture-fingerprint",
    file_name: "review-fixture.pdf",
    pages: 4,
    status: "partial",
    failed_sections: [SECTION],
    failed_tasks: [SECTION],
    api_calls: [
      {
        response_id: "original-overview",
        status: "completed",
        usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
      },
      {
        response_id: "original-failed-review",
        status: "failed",
        error_code: "incomplete_response",
        incomplete_reason: "max_output_tokens",
        usage: { input_tokens: 10, output_tokens: 16000, total_tokens: 16010 },
      },
    ],
  };
  return {
    papers: {
      [EXISTING]: {
        id: EXISTING,
        doi: DOI,
        title: data.publication.title,
        saved: "2026-12-20",
        nrows: 1,
      },
    },
    data: { [EXISTING]: data },
    rows: {
      [EXISTING]: [
        {
          id: "old-verified-row",
          ref: "11",
          section: "3 Earlier reviewed effects",
          extraction_task: "3",
          study_ids: ["S7"],
          source_page: 1,
          source_text: "Verified endpoint text",
          quantitative_result: "0",
          verification_status: "원문 확인 완료",
          verified_by: "human-reviewer",
          link_status: "clear",
        },
      ],
    },
    enrich: {},
    casmap: {},
    kosha: {},
    species: {},
    runs: [],
  };
}

function assertExistingReviewPreserved(initial, current) {
  const before = initial.data[EXISTING],
    after = current.data[EXISTING];
  for (const field of [
    "publication",
    "figimgs",
    "tabledata",
    "external_snapshot",
    "external_lookups",
    "findings",
  ])
    assert.deepEqual(
      plain(after[field]),
      before[field],
      `Existing ${field} must remain unchanged`,
    );
  for (const field of [
    "prompt_version",
    "figure_version",
    "statistics_version",
    "context_mode",
    "started_at",
    "extracted",
    "file_sha256",
  ])
    assert.equal(
      after.meta[field],
      before.meta[field],
      `Initial ${field} must not be replaced by retry settings`,
    );
  assert.deepEqual(
    plain(after.reviewed_studies.find((study) => study.id === "S7")),
    before.reviewed_studies[0],
  );
  assert.deepEqual(
    plain(current.rows[EXISTING].find((row) => row.id === "old-verified-row")),
    initial.rows[EXISTING][0],
  );
  assert.equal(current.papers[EXISTING].saved, initial.papers[EXISTING].saved);
  for (const original of before.meta.api_calls) {
    const matches = after.meta.api_calls.filter(
      (call) => call.response_id === original.response_id,
    );
    assert.equal(matches.length, 1);
    for (const [key, value] of Object.entries(original))
      assert.deepEqual(plain(matches[0][key]), value);
  }
  assert.deepEqual(
    current.runs,
    [],
    "Checkpointed retry calls must not be duplicated in failed runs",
  );
}

test("review retry preserves verified records and synthesis, queries only new references, and assigns new stable study IDs", async () => {
  const initial = retryWorkspace(),
    original = JSON.stringify(initial);
  const h = await harness(
    [
      limited(),
      { target: "review:2", output: sectionOutput(2) },
      { target: "review:3", output: sectionOutput(3) },
      { target: "references", output: bibliography(["22"]) },
    ],
    { initial, enableOptions: true },
  );
  assert.equal(await h.run(EXISTING, { retryFailed: true }), "complete");
  assert.equal(h.pending.length, 0);
  const current = h.workspace(),
    data = current.data[EXISTING];
  assertExistingReviewPreserved(initial, current);
  assert.deepEqual(
    h.requests.map((request) => request.target),
    ["review:all", "review:2", "review:3", "references"],
  );
  assert.match(h.requests.at(-1).prompt, /Citations: \["22"\]/);
  assert.deepEqual(
    plain(data.reviewed_studies.map((study) => [study.id, study.ref])),
    [
      ["S7", "11"],
      ["S8", "11"],
      ["S9", "22"],
    ],
  );
  assert.equal(
    data.reviewed_studies.find((study) => study.id === "S8").reference_title,
    "Verified existing study",
  );
  assert.deepEqual(plain(current.rows[EXISTING].map((row) => row.study_ids)), [
    ["S7"],
    ["S8"],
    ["S9"],
  ]);
  assert.equal(data.meta.status, "complete");
  assert.deepEqual(plain(data.meta.failed_sections), []);
  assert.deepEqual(plain(data.meta.failed_tasks), []);
  assert.equal(data.meta.api_calls.length, 6);
  assert.equal(
    data.meta.api_calls.filter((call) => call.status === "failed").length,
    2,
  );
  assert.equal(
    data.meta.api_calls
      .filter((call) => call.response_id.startsWith("mock-review-response"))
      .reduce((sum, call) => sum + call.usage.total_tokens, 0),
    16230,
  );
  assert.equal(data.meta.retry_history.length, 1);
  assert.equal(JSON.stringify(initial), original);
});

test("review reference cancellation checkpoints new studies and IDs, then resumes bibliography only after reload", async () => {
  const initial = retryWorkspace();
  const first = await harness(
    [
      limited(),
      { target: "review:2", output: sectionOutput(2) },
      { target: "review:3", output: sectionOutput(3) },
      { target: "references", fail: "cancelled" },
    ],
    { initial, enableOptions: true },
  );
  assert.equal(await first.run(EXISTING, { retryFailed: true }), "failed");
  assert.equal(first.pending.length, 0);
  const checkpoint = first.workspace();
  assertExistingReviewPreserved(initial, checkpoint);
  assert.equal(checkpoint.data[EXISTING].meta.status, "partial");
  assert.deepEqual(
    plain(checkpoint.data[EXISTING].reviewed_studies.map((study) => study.id)),
    ["S7", "S8", "S9"],
  );
  assert.deepEqual(
    plain(checkpoint.rows[EXISTING].map((row) => row.study_ids)),
    [["S7"], ["S8"], ["S9"]],
  );
  assert.equal(
    checkpoint.data[EXISTING].reviewed_studies.find(
      (study) => study.id === "S9",
    ).reference_status,
    "pending",
  );
  const savedRows = plain(checkpoint.rows[EXISTING]);
  const second = await harness(
    [{ target: "references", output: bibliography(["22"]) }],
    { initial: checkpoint, enableOptions: true },
  );
  assert.equal(await second.run(EXISTING, { retryFailed: true }), "complete");
  assert.equal(second.pending.length, 0);
  const complete = second.workspace();
  assertExistingReviewPreserved(initial, complete);
  assert.deepEqual(
    second.requests.map((request) => request.target),
    ["references"],
  );
  assert.match(second.requests[0].prompt, /Citations: \["22"\]/);
  assert.deepEqual(plain(complete.rows[EXISTING]), savedRows);
  assert.deepEqual(
    plain(complete.data[EXISTING].reviewed_studies.map((study) => study.id)),
    ["S7", "S8", "S9"],
  );
  assert.equal(
    complete.data[EXISTING].reviewed_studies.find((study) => study.id === "S9")
      .reference_status,
    "matched",
  );
  assert.equal(complete.data[EXISTING].meta.status, "complete");
  assert.deepEqual(plain(complete.data[EXISTING].meta.failed_sections), []);
  assert.equal(complete.data[EXISTING].meta.api_calls.length, 7);
  assert.equal(
    complete.data[EXISTING].meta.api_calls.filter(
      (call) => call.error_code === "cancelled",
    ).length,
    1,
  );
});

for (const interruption of ["cancelled", "rate_limited"]) {
  test(`first extraction checkpoints a successful page before ${interruption} and resumes only the remaining work`, async () => {
    const first = await harness([
      { target: "overview", output: overview() },
      limited(),
      { target: "review:2", output: sectionOutput(2) },
      { target: "review:3", fail: interruption },
    ]);
    assert.equal(await first.run(), "failed");
    const checkpoint = first.workspace();
    const id = Object.keys(checkpoint.data)[0];
    assert.ok(
      id,
      "A paid overview and completed child must survive the first run",
    );
    const partial = checkpoint.data[id];
    assert.equal(partial.meta.status, "partial");
    assert.deepEqual(
      plain(partial.meta.failed_sections).sort(),
      [SECTION, "findings", "references"].sort(),
    );
    assert.equal(partial.meta.failed_tasks.length, 1);
    assert.match(partial.meta.failed_tasks[0], /::pages:3$/);
    assert.deepEqual(plain(partial.reviewed_studies.map((s) => s.id)), ["S1"]);
    assert.equal(partial.meta.api_calls.length, 4);
    assert.deepEqual(plain(checkpoint.runs), []);
    const oldRow = plain(checkpoint.rows[id][0]);
    const second = await harness(
      [
        { target: "review:3", output: sectionOutput(3) },
        { target: "references", output: bibliography() },
        { target: "findings", output: findings() },
      ],
      { initial: checkpoint },
    );
    assert.equal(await second.run(id, { retryFailed: true }), "complete");
    const complete = second.workspace();
    assert.deepEqual(
      second.requests.map((r) => r.target),
      ["review:3", "references", "findings"],
    );
    assert.deepEqual(plain(complete.rows[id][0]), oldRow);
    assert.deepEqual(plain(complete.rows[id].map((r) => r.study_ids)), [
      ["S1"],
      ["S2"],
    ]);
    assert.deepEqual(
      plain(complete.data[id].reviewed_studies.map((s) => s.id)),
      ["S1", "S2"],
    );
    assert.equal(complete.data[id].meta.status, "complete");
    assert.equal(complete.data[id].meta.api_calls.length, 7);
    assert.equal(
      new Set(complete.data[id].meta.api_calls.map((c) => c.response_id)).size,
      7,
    );
    assert.equal(complete.data[id].meta.retry_history.length, 1);
    assert.deepEqual(plain(complete.data[id].meta.failed_tasks), []);
    assert.deepEqual(plain(complete.data[id].meta.failed_sections), []);
    assert.deepEqual(plain(complete.runs), []);
  });
}

test("first-run interruption before the first section preserves the overview for retry", async () => {
  const first = await harness([
    { target: "overview", output: overview() },
    { target: "review:all", fail: "rate_limited" },
  ]);
  assert.equal(await first.run(), "failed");
  const checkpoint = first.workspace();
  const id = Object.keys(checkpoint.data)[0];
  assert.ok(id);
  assert.equal(checkpoint.data[id].meta.status, "partial");
  assert.deepEqual(plain(checkpoint.data[id].meta.failed_tasks), [SECTION]);
  assert.equal(checkpoint.data[id].meta.api_calls.length, 2);
  assert.deepEqual(plain(checkpoint.rows[id]), []);
  const output2 = sectionOutput(2),
    output3 = sectionOutput(3);
  const second = await harness(
    [
      {
        target: "review:all",
        output: {
          studies: [...output2.studies, ...output3.studies],
          rows: [...output2.rows, ...output3.rows],
        },
      },
      { target: "references", output: bibliography() },
      { target: "findings", output: findings() },
    ],
    { initial: checkpoint },
  );
  assert.equal(await second.run(id, { retryFailed: true }), "complete");
  assert.ok(second.requests.every((r) => r.target !== "overview"));
  assert.equal(second.workspace().data[id].meta.api_calls.length, 5);
});

test("first-run reference chunk checkpoint skips already paid bibliography after reload", async () => {
  const output = sectionOutput(2);
  output.studies = Array.from({ length: 41 }, (_, n) => ({
    ...output.studies[0],
    ref: String(n + 1),
  }));
  output.rows = output.studies.map((s) => ({ ...output.rows[0], ref: s.ref }));
  const first = await harness([
    { target: "overview", output: overview() },
    { target: "review:all", output },
    {
      target: "references",
      output: bibliography(Array.from({ length: 40 }, (_, n) => String(n + 1))),
    },
    { target: "references", fail: "cancelled" },
  ]);
  assert.equal(await first.run(), "failed");
  const checkpoint = first.workspace(),
    id = Object.keys(checkpoint.data)[0];
  assert.ok(id);
  assert.equal(
    checkpoint.data[id].reviewed_studies.filter(
      (s) => s.reference_status === "matched",
    ).length,
    40,
  );
  assert.equal(
    checkpoint.data[id].reviewed_studies.at(-1).reference_status,
    "pending",
  );
  assert.deepEqual(plain(checkpoint.data[id].meta.failed_tasks), []);
  assert.deepEqual(plain(checkpoint.data[id].meta.failed_sections).sort(), [
    "findings",
    "references",
  ]);
  assert.equal(checkpoint.data[id].meta.api_calls.length, 4);
  const rowsBefore = plain(checkpoint.rows[id]);
  const firstForty = plain(checkpoint.data[id].reviewed_studies.slice(0, 40));
  const second = await harness(
    [
      { target: "references", output: bibliography(["41"]) },
      { target: "findings", output: findings() },
    ],
    { initial: checkpoint },
  );
  assert.equal(await second.run(id, { retryFailed: true }), "complete");
  const completed = second.workspace();
  assert.deepEqual(
    second.requests.map((r) => r.target),
    ["references", "findings"],
  );
  assert.match(second.requests[0].prompt, /Citations: \["41"\]/);
  assert.deepEqual(plain(completed.rows[id]), rowsBefore);
  assert.deepEqual(
    plain(completed.data[id].reviewed_studies.slice(0, 40)),
    firstForty,
  );
  assert.equal(completed.data[id].meta.api_calls.length, 6);
  assert.equal(
    new Set(completed.data[id].meta.api_calls.map((c) => c.response_id)).size,
    6,
  );
  assert.deepEqual(plain(completed.runs), []);
});

test("cross-page results link the same section's existing study without rewriting stored verified rows", async () => {
  const later = sectionOutput(2);
  later.studies = [];
  later.rows[0].source_page = 3;
  later.rows[0].endpoint = "Second endpoint from the same cited experiment";
  const first = await harness([
    { target: "overview", output: overview() },
    limited(),
    { target: "review:2", output: sectionOutput(2) },
    { target: "review:3", fail: "cancelled" },
  ]);
  assert.equal(await first.run(), "failed");
  const checkpoint = first.workspace(),
    id = Object.keys(checkpoint.data)[0];
  checkpoint.rows[id][0].verification_status = "원문 확인 완료";
  checkpoint.rows[id][0].verified_by = "Fixture researcher";
  const verified = plain(checkpoint.rows[id][0]);
  const second = await harness(
    [
      { target: "review:3", output: later },
      { target: "references", output: bibliography(["11"]) },
      { target: "findings", output: findings() },
    ],
    { initial: checkpoint },
  );
  assert.equal(await second.run(id, { retryFailed: true }), "complete");
  const completed = second.workspace();
  assert.deepEqual(plain(completed.rows[id][0]), verified);
  assert.deepEqual(plain(completed.rows[id][1].study_ids), ["S1"]);
  assert.equal(completed.rows[id][1].link_status, "clear");
  assert.equal(completed.data[id].reviewed_studies.length, 1);
});

test("first-run findings cancellation remains retryable without repeating body or references", async () => {
  const first = await harness([
    { target: "overview", output: overview() },
    { target: "review:all", output: sectionOutput(2) },
    { target: "references", output: bibliography(["11"]) },
    { target: "findings", fail: "cancelled" },
  ]);
  assert.equal(await first.run(), "failed");
  const checkpoint = first.workspace(),
    id = Object.keys(checkpoint.data)[0];
  assert.deepEqual(plain(checkpoint.data[id].meta.failed_sections), [
    "findings",
  ]);
  assert.deepEqual(plain(checkpoint.data[id].meta.failed_tasks), []);
  const rows = plain(checkpoint.rows[id]);
  const studies = plain(checkpoint.data[id].reviewed_studies);
  const second = await harness([{ target: "findings", output: findings() }], {
    initial: checkpoint,
  });
  assert.equal(await second.run(id, { retryFailed: true }), "complete");
  assert.deepEqual(
    second.requests.map((r) => r.target),
    ["findings"],
  );
  assert.deepEqual(plain(second.workspace().rows[id]), rows);
  assert.deepEqual(
    plain(second.workspace().data[id].reviewed_studies),
    studies,
  );
  assert.equal(second.workspace().data[id].meta.api_calls.length, 5);
});

test("full re-extraction interrupted before a new section succeeds preserves the original paper", async () => {
  const initial = retryWorkspace();
  const first = await harness(
    [
      { target: "overview", output: overview() },
      { target: "review:all", fail: "rate_limited" },
    ],
    { initial },
  );
  assert.equal(await first.run(EXISTING), "failed");
  const after = first.workspace();
  assert.deepEqual(plain(after.data[EXISTING]), initial.data[EXISTING]);
  assert.deepEqual(plain(after.rows[EXISTING]), initial.rows[EXISTING]);
  assert.equal(after.runs.length, 1);
  assert.equal(after.runs[0].api_calls.length, 2);
});

for (const scenario of [
  {
    name: "clears only the recovered figure failure",
    failed: ["figures_tables"],
    tasks: [],
    result: { figimgs: [], tabledata: [] },
    expected: [],
    status: "complete",
  },
  {
    name: "preserves body failures after successful figures",
    failed: [SECTION, "figures_tables"],
    tasks: [SECTION],
    result: { figimgs: [], tabledata: [] },
    expected: [SECTION],
    status: "partial",
  },
  {
    name: "adds a returned figure failure without clearing body failures",
    failed: [SECTION],
    tasks: [SECTION],
    result: {
      figimgs: [],
      tabledata: [{ label: "Table 1", error: "Mock incomplete response" }],
    },
    expected: [SECTION, "figures_tables"],
    status: "partial",
  },
]) {
  test(`figure retry ${scenario.name}`, async () => {
    const initial = retryWorkspace();
    initial.data[EXISTING].meta.failed_sections = scenario.failed;
    initial.data[EXISTING].meta.failed_tasks = scenario.tasks;
    const h = await harness([], { initial, figureResult: scenario.result });
    await h.redo(EXISTING);
    const saved = h.workspace();
    assert.equal(saved.data[EXISTING].meta.status, scenario.status);
    assert.equal(h.extractionStatus(), scenario.status);
    assert.deepEqual(
      plain(saved.data[EXISTING].meta.failed_sections),
      scenario.expected,
    );
    assert.deepEqual(
      plain(saved.data[EXISTING].meta.failed_tasks),
      scenario.tasks,
    );
    assert.deepEqual(plain(saved.rows[EXISTING]), initial.rows[EXISTING]);
    assert.deepEqual(
      plain(saved.data[EXISTING].reviewed_studies),
      initial.data[EXISTING].reviewed_studies,
    );
    assert.deepEqual(
      plain(saved.data[EXISTING].meta.api_calls),
      initial.data[EXISTING].meta.api_calls,
    );
    assert.equal(saved.data[EXISTING].meta.figure_api_calls.length, 1);
    assert.deepEqual(
      h.requests,
      [],
      "Figure retry cannot invoke body, overview, or references",
    );
  });
}
