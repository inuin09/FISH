import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const file = (name, size = 1_000_000) => ({
  name,
  size,
  type: "application/pdf",
});
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

async function harness(onCall) {
  // 실제 파일 선택·버튼 이벤트·큐·extract·단계 표시를 실행합니다.
  // 네트워크, PDF 해독, 결과 카드 렌더러만 로컬 가짜 입출력으로 바꿉니다.
  const names = [
    "app.js",
    "statistics.js",
    "figures.js",
    "extraction.js",
    "source-audit.js",
  ];
  const [appSource, ...modules] = await Promise.all(
    names.map((name) =>
      readFile(new URL(`../${name}`, import.meta.url), "utf8"),
    ),
  );
  const startup =
    "  renderRule();\n  render();\n  updateControls();\n  loadKR();";
  assert.ok(appSource.includes(startup));
  let stored = {
    papers: {},
    data: {},
    rows: {},
    enrich: {},
    casmap: {},
    kosha: {},
    species: {},
  };
  let app;
  const requests = [];
  const elements = new Map();
  const element = (id) => {
    if (!elements.has(id))
      elements.set(id, {
        textContent: "",
        innerHTML: "",
        value: "",
        checked: id === "focused",
        disabled: false,
        hidden: false,
        open: false,
        parentElement: { dataset: {} },
        classList: {
          add() {},
          remove() {},
          contains() {
            return false;
          },
        },
      });
    return elements.get(id);
  };
  const context = vm.createContext({
    structuredClone,
    AbortController,
    URL,
    Blob,
    setTimeout,
    clearTimeout,
    addEventListener() {},
    document: {
      getElementById: element,
      querySelectorAll: () => [],
      addEventListener() {},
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
      },
      checkHealth: async () => ({ configured: true, accessMode: "public" }),
      createSample: () => ({
        calls: [],
        json: async (prompt, options) => {
          const request = { file: app.S.file.name, prompt, options };
          requests.push(request);
          const custom = await onCall?.(request, requests.length);
          if (custom !== undefined) return custom;
          return prompt.includes("Target: results subsection")
            ? {
                rows: [
                  {
                    endpoint: "Endpoint",
                    source_text: "Exact source evidence.",
                  },
                ],
              }
            : {
                publication: {
                  title: app.S.file.name,
                  paper_type: "Original research article",
                },
                toxicants: [],
                organisms: [],
                groups: [],
                review_sections: [],
                figures: [],
                tables: [],
                supplementary: [],
                evidence: [],
                methods_pages: [1],
                results_sections: [
                  {
                    id: "3.1",
                    title: "Endpoint",
                    kind: "endpoint",
                    pages: [1],
                  },
                ],
              };
        },
      }),
    },
  });
  vm.runInContext("globalThis.window = globalThis;", context);
  for (const source of modules) vm.runInContext(source, context);
  vm.runInContext(
    appSource.slice(0, appSource.indexOf(startup)) +
      `
    readPdf = async () => ({ pdf: {}, doi: "", pages: ["Methods and results with exact evidence. ".repeat(10)], text: "Exact source evidence. ".repeat(20) });
    fileHash = async (file) => file.name + "-fingerprint";
    render = renderSheet = () => {};
    globalThis.__app = { S, hydrate, pickMany, startQueue, extract, updateControls, checkService };
  }`,
    context,
  );
  app = context.__app;
  app.S.storageReady = true;
  app.S.serviceReady = true;
  app.updateControls();
  return { app, element, requests, stored: () => structuredClone(stored) };
}

test("file selection, active stages, completion and reselection keep upload state consistent", async () => {
  const entered = deferred(),
    release = deferred();
  const h = await harness(async (_request, count) => {
    if (count === 1) {
      entered.resolve();
      await release.promise;
    }
  });
  assert.match(h.element("serviceStatus").textContent, /PDF 선택 대기/);
  h.app.pickMany([file("first.pdf"), file("second.pdf", 2_000_000)]);
  assert.match(h.element("upmsg").textContent, /2편 · 3.0 MB/);
  assert.equal(h.element("run").disabled, false);
  const run = h.element("run").onclick();
  await entered.promise;
  assert.match(h.element("serviceStatus").textContent, /추출 진행 중/);
  assert.match(h.element("upmsg").textContent, /first.pdf · 논문 개요/);
  assert.doesNotMatch(h.element("upmsg").textContent, /추출 시작을 누르세요/);
  assert.equal(
    h.element("serviceStatus").parentElement.dataset.state,
    "loading",
  );
  assert.equal(h.element("run").disabled, true);
  assert.equal(h.element("pdf").disabled, true);
  assert.equal(h.element("stop").hidden, false);
  for (const id of ["xlsx", "csv", "json"])
    assert.equal(h.element(id).disabled, false);
  h.app.pickMany([file("blocked-during-run.pdf")]);
  assert.equal(h.app.S.files.length, 2);
  release.resolve();
  await run;
  assert.equal(h.app.S.extractionStatus, "complete");
  assert.equal(h.element("serviceStatus").textContent, "추출 완료");
  assert.match(h.element("upmsg").textContent, /완료 2편/);
  assert.equal(
    h.element("progressSummary").textContent,
    h.element("upmsg").textContent,
  );
  assert.equal(h.element("dropT").textContent, "PDF 2편 선택됨");
  assert.equal(h.element("stop").hidden, true);
  assert.equal(h.element("run").disabled, false);
  assert.equal(Object.keys(h.stored().papers).length, 2);
  const calls = h.requests.length;
  await h.element("run").onclick();
  assert.equal(h.app.S.extractionStatus, "skipped");
  assert.match(h.element("upmsg").textContent, /건너뜀 2편/);
  assert.equal(
    h.requests.length,
    calls,
    "already complete PDFs make no model requests",
  );
  h.app.pickMany([file("new.pdf")]);
  assert.equal(h.element("serviceStatus").textContent, "추출 준비 완료");
  assert.match(h.element("upmsg").textContent, /추출 시작을 누르세요/);
  assert.equal(h.element("progressPanel").hidden, true);
});

test("a later successful paper cannot hide an earlier partial extraction", async () => {
  const h = await harness(async ({ file, prompt }) => {
    if (file === "partial.pdf" && prompt.includes("Target: results subsection"))
      throw new Error("해당 표 판독 실패");
  });
  h.app.pickMany([file("partial.pdf"), file("success.pdf")]);
  await h.element("run").onclick();
  assert.equal(h.app.S.extractionStatus, "partial");
  assert.match(h.element("serviceStatus").textContent, /일부 작업 완료/);
  assert.match(h.element("upmsg").textContent, /완료 1편 · 일부 실패 1편/);
  assert.match(
    h.element("queueStatus").textContent,
    /partial.pdf: 일부 작업 실패/,
  );
  assert.equal(Object.keys(h.stored().papers).length, 2);
});

test("stop request shows stopping then stopped, and leaves remaining files unprocessed", async () => {
  const entered = deferred();
  const h = await harness(async ({ options }) => {
    entered.resolve();
    return new Promise((_resolve, reject) =>
      options.signal.addEventListener(
        "abort",
        () =>
          reject(Object.assign(new Error("Cancelled"), { code: "cancelled" })),
        { once: true },
      ),
    );
  });
  h.app.pickMany([file("cancelled.pdf"), file("waiting.pdf")]);
  const run = h.element("run").onclick();
  await entered.promise;
  h.element("stop").onclick();
  assert.match(h.element("serviceStatus").textContent, /중지 중/);
  assert.match(h.element("progressSummary").textContent, /중지를 요청/);
  await run;
  assert.equal(h.app.S.extractionStatus, "cancelled");
  assert.equal(h.element("serviceStatus").textContent, "추출 중지됨");
  assert.match(h.element("upmsg").textContent, /중지 1편 · 미처리 1편/);
  assert.doesNotMatch(
    h.element("queueStatus").textContent,
    /cancelled.pdf: 실패/,
  );
  assert.equal(h.element("stop").hidden, true);
  assert.equal(h.requests.length, 1);
});

test("fatal extraction error keeps its error text and a service recheck does not imply ready", async () => {
  const h = await harness(async () => {
    throw new Error("응답 형식 오류 fixture");
  });
  h.app.pickMany([file("failed.pdf"), file("waiting.pdf")]);
  await h.element("run").onclick();
  assert.equal(h.app.S.extractionStatus, "failed");
  assert.match(
    h.element("upmsg").textContent,
    /실패 1편 · 미처리 1편.*응답 형식 오류/,
  );
  assert.match(h.element("serviceStatus").textContent, /추출 실패/);
  await h.app.checkService();
  assert.match(h.element("serviceStatus").textContent, /추출 실패/);
  assert.equal(h.element("run").disabled, false);
});
