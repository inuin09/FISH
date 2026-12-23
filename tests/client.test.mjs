import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { webcrypto } from "node:crypto";

const source = await readFile(new URL("../client.js", import.meta.url), "utf8");

// 브라우저 트랜잭션의 완료·실패만 재현하는 메모리 저장소입니다.
function fakeIndexedDB() {
  const data = new Map();
  let nextWriteFailure = null;
  const api = {
    data,
    failNextWrite(error) {
      nextWriteFailure = error;
    },
    open() {
      const request = {};
      queueMicrotask(() => {
        request.result = {
          objectStoreNames: { contains: () => true },
          close() {},
          transaction(_name, mode) {
            const transaction = {};
            transaction.objectStore = () => ({
              get(key) {
                const operation = { result: structuredClone(data.get(key)) };
                queueMicrotask(() => transaction.oncomplete());
                return operation;
              },
              put(value, key) {
                const operation = { result: key };
                const failure = nextWriteFailure;
                nextWriteFailure = null;
                queueMicrotask(() => {
                  if (failure && mode === "readwrite") {
                    transaction.error = failure;
                    transaction.onabort();
                  } else {
                    data.set(key, structuredClone(value));
                    transaction.oncomplete();
                  }
                });
                return operation;
              },
            });
            return transaction;
          },
        };
        request.onsuccess();
      });
      return request;
    },
  };
  return api;
}

function harness({
  indexedDB = fakeIndexedDB(),
  storage = new Map(),
  fetch: fetcher,
  config = {},
} = {}) {
  const fetchCalls = [];
  const window = {
    FISH_CONFIG: config,
    indexedDB,
    localStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
    },
    location: { protocol: "http:" },
    crypto: webcrypto,
    Blob,
    fetch: async (...args) => {
      fetchCalls.push(args);
      return fetcher
        ? fetcher(...args)
        : new Response(
            JSON.stringify({
              data: { title: "논문" },
              meta: {
                model: "test-model",
                usage: { input_tokens: 5, output_tokens: 3 },
              },
            }),
            { headers: { "Content-Type": "application/json" } },
          );
    },
  };
  vm.runInNewContext(source, {
    window,
    URL,
    structuredClone,
    Date,
    Error,
    Promise,
    Object,
  });
  return { runtime: window.FishRuntime, fetchCalls, storage, indexedDB };
}

test("migrates legacy results once, preserves original, and survives a new page", async () => {
  const storage = new Map([
    [
      "txd-local-v1",
      JSON.stringify({
        papers: { p1: { title: "Legacy" } },
        data: {},
        rows: {},
      }),
    ],
  ]);
  const indexedDB = fakeIndexedDB();
  const first = harness({ storage, indexedDB });
  await first.runtime.initStorage();
  assert.equal(first.runtime.load().papers.p1.title, "Legacy");
  const next = first.runtime.load();
  next.papers.p1.title = "Saved";
  assert.equal(first.runtime.load().papers.p1.title, "Legacy");
  await first.runtime.save(next);
  assert.equal(
    JSON.parse(storage.get("txd-local-v1")).papers.p1.title,
    "Legacy",
  );
  const reloaded = harness({ storage, indexedDB });
  await reloaded.runtime.initStorage();
  assert.equal(reloaded.runtime.load().papers.p1.title, "Saved");
});

test("failed transaction leaves persisted and active data intact and can recover", async () => {
  const { runtime, indexedDB } = harness();
  await runtime.initStorage();
  const next = runtime.load();
  next.papers.p1 = { title: "Pending" };
  indexedDB.failNextWrite(new DOMException("Full", "QuotaExceededError"));
  await assert.rejects(runtime.save(next), { code: "storage_full" });
  assert.equal(runtime.load().papers.p1, undefined);
  assert.equal(indexedDB.data.get("workspace").papers.p1, undefined);
  await runtime.save(next);
  assert.equal(runtime.load().papers.p1.title, "Pending");
});

test("does not replace malformed legacy data with an empty workspace", async () => {
  const { runtime, indexedDB } = harness({
    storage: new Map([["txd-local-v1", "{bad"]]),
  });
  await assert.rejects(runtime.initStorage(), { code: "invalid_storage" });
  assert.equal(indexedDB.data.has("workspace"), false);
});

test("public extraction uses configured backend without a token or saved URL", async () => {
  const storage = new Map([["fish-api-base-url", "http://localhost:9999"]]);
  const { runtime, fetchCalls } = harness({
    storage,
    config: { apiBaseUrl: "https://backend.example/" },
  });
  const sample = runtime.createSample();
  const data = await sample.json("Extract JSON");
  assert.equal(data.title, "논문");
  assert.equal(fetchCalls[0][0], "https://backend.example/api/sample");
  assert.equal(fetchCalls[0][1].headers.Authorization, undefined);
  assert.equal(fetchCalls[0][1].credentials, "omit");
  assert.deepEqual(JSON.parse(fetchCalls[0][1].body), {
    prompt: "Extract JSON",
    images: [],
  });
  assert.equal(storage.get("fish-api-base-url"), "http://localhost:9999");
  assert.equal(sample.calls.length, 1);
  assert.equal(sample.calls[0].usage.input_tokens, 5);
  assert.equal(sample.calls[0].model, "test-model");
});

test("a token-protected service stays unavailable without exposing token configuration", async () => {
  const { runtime, fetchCalls } = harness({
    fetch: async () =>
      new Response(
        JSON.stringify({ configured: true, accessMode: "token", maxImages: 4 }),
      ),
  });
  await runtime.checkHealth();
  await assert.rejects(runtime.createSample().json("Extract JSON"), {
    code: "service_unavailable",
  });
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0][1].headers.Authorization, undefined);
});

test("bad deployed configuration does not silently fall back to the page origin", async () => {
  const { runtime, fetchCalls } = harness({
    config: { apiBaseUrl: "http://remote.example" },
  });
  await assert.rejects(runtime.checkHealth(), { code: "invalid_config" });
  assert.equal(fetchCalls.length, 0);
});

test("rejects insecure remote or credential-bearing backend URLs", () => {
  const { runtime } = harness();
  for (const baseUrl of [
    "http://example.com",
    "https://name:pass@example.com",
    "https://example.com?key=x",
    "javascript:alert(1)",
  ]) {
    assert.throws(() => runtime.configure({ baseUrl }), {
      code: "invalid_config",
    });
  }
  runtime.configure({ baseUrl: "http://localhost:3000" });
  assert.equal(runtime.getConfiguration().baseUrl, "http://localhost:3000");
});

test("records refused responses without a success record or paid retries", async () => {
  const { runtime, fetchCalls } = harness({
    fetch: async () =>
      new Response(
        JSON.stringify({
          error: { code: "refused", message: "refused" },
          meta: {
            model: "test-model",
            usage: { input_tokens: 9, output_tokens: 1 },
          },
        }),
        { status: 422 },
      ),
  });
  const sample = runtime.createSample();
  await assert.rejects(sample.json("Extract JSON"), { code: "refused" });
  assert.equal(fetchCalls.length, 1);
  assert.equal(sample.calls.length, 1);
  assert.equal(sample.calls[0].error_code, "refused");
  assert.equal(sample.calls[0].usage.input_tokens, 9);
});

test("cancelled work never calls the server", async () => {
  const { runtime, fetchCalls } = harness();
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    runtime.createSample().json("Extract JSON", { signal: controller.signal }),
    { code: "cancelled" },
  );
  assert.equal(fetchCalls.length, 0);
});

test("health works without a token and updates the advertised image limit", async () => {
  const { runtime, fetchCalls } = harness({
    fetch: async () =>
      new Response(
        JSON.stringify({
          configured: true,
          accessMode: "public",
          maxImages: 2,
        }),
      ),
  });
  await runtime.checkHealth();
  assert.equal(fetchCalls[0][1].headers.Authorization, undefined);
  assert.equal((await runtime.createSample().limits()).images.maxCount, 2);
});
