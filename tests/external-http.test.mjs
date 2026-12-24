import test from "node:test";
import assert from "node:assert/strict";
import { createLookup } from "../server/external-http.mjs";

const request = {
  provider: "Test source",
  query: "test",
  url: "https://example.test/data?apiKey=private-test-key",
};

test("a bounded provider timeout is recorded without retries or credential disclosure", async () => {
  let calls = 0;
  const lookup = createLookup(
    (_url, { signal }) =>
      new Promise((resolve, reject) => {
        calls++;
        const timer = setTimeout(() => resolve(new Response("{}")), 300);
        signal.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            reject(signal.reason);
          },
          { once: true },
        );
      }),
    { env: { KOSIS_API_KEY: "private-test-key" }, spacingMs: 0 },
  );
  const result = await lookup({ ...request, timeoutMs: 10 });
  assert.equal(result.status, "error");
  assert.equal(result.error_kind, "timeout");
  assert.equal(result.timeout_ms, 10);
  assert.ok(result.duration_ms >= 0);
  assert.equal(calls, 1);
  assert.doesNotMatch(JSON.stringify(result), /private-test-key|apiKey=/);
});

test("external diagnostics distinguish HTTP, provider, malformed data and network failures", async () => {
  for (const [fetcher, kind, extra] of [
    [
      async () => new Response("denied", { status: 503 }),
      "http",
      { http_status: 503 },
    ],
    [
      async () => new Response('{"err":"20","errMsg":"private-test-key"}'),
      "provider",
      { provider_code: "20" },
    ],
    [async () => new Response("private-test-key"), "invalid_json", {}],
    [
      async () => {
        throw new Error("https://example.test/?apiKey=private-test-key");
      },
      "network",
      {},
    ],
  ]) {
    const result = await createLookup(fetcher, {
      env: { KOSIS_API_KEY: "private-test-key" },
      spacingMs: 0,
    })(request);
    assert.equal(result.error_kind, kind);
    for (const [key, value] of Object.entries(extra))
      assert.equal(result[key], value);
    assert.doesNotMatch(JSON.stringify(result), /private-test-key|apiKey=/);
  }
});

test("user cancellation remains cancellation instead of a provider outage", async () => {
  const controller = new AbortController();
  const lookup = createLookup(
    async (_url, { signal }) => {
      controller.abort(new Error("user stopped"));
      signal.throwIfAborted();
    },
    { spacingMs: 0 },
  );
  await assert.rejects(lookup(request, controller.signal), /user stopped/);
});
