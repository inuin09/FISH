import test from "node:test";
import assert from "node:assert/strict";
import { createDashboardServer, loadConfig } from "../server/index.mjs";
import { sampleOpenAI } from "../server/openai.mjs";
import { createEnricher } from "../server/enrichment.mjs";

const token = "test-only-dashboard-token-at-least-24-chars";
const env = {
  OPENAI_API_KEY: "test-only-not-a-real-openai-key",
  DASHBOARD_ACCESS_TOKEN: token,
  ALLOWED_ORIGINS: "https://allowed.example",
};
const complete = (text = '{"rows":[]}', extra = {}) => ({
  status: "completed",
  id: "resp_test",
  model: "gpt-test-snapshot",
  output: [{ type: "message", content: [{ type: "output_text", text }] }],
  usage: { input_tokens: 120, output_tokens: 30, total_tokens: 150 },
  ...extra,
});
const jsonResponse = (payload, status = 200) =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
async function start(t, fetchImpl, overrides = {}, options = {}) {
  const server = createDashboardServer({
    env: { ...env, ...overrides },
    fetchImpl,
    ...options,
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(
    () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      }),
  );
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    server,
    base,
    post: (body, headers = {}) =>
      fetch(`${base}/api/sample`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          ...headers,
        },
        body: JSON.stringify(body),
      }),
  };
}

test("health is public and never includes secret values", async (t) => {
  const { base } = await start(t, () => {
    throw new Error("must not call upstream");
  });
  const response = await fetch(`${base}/api/health`);
  const text = await response.text();
  assert.equal(response.status, 200);
  assert.equal(JSON.parse(text).configured, true);
  assert.equal(JSON.parse(text).maxImages, 4);
  assert.ok(!text.includes(token));
  assert.ok(!text.includes(env.OPENAI_API_KEY));
});

test("static allowlist refuses environment, server source, traversal, and git files", async (t) => {
  const { base } = await start(t, () => {
    throw new Error("must not call upstream");
  });
  for (const path of [
    "/.env",
    "/.env.example",
    "/server/index.mjs",
    "/.git/config",
    "/x/../.env",
    "/%2eenv",
    "/package.json",
  ]) {
    assert.equal((await fetch(base + path)).status, 404, path);
  }
  assert.equal((await fetch(base + "/")).status, 200);
  assert.equal((await fetch(base + "/app.js", { method: "HEAD" })).status, 200);
  assert.equal((await fetch(base + "/conditions.js")).status, 200);
  assert.equal((await fetch(base + "/source-audit.js")).status, 200);
  assert.equal((await fetch(base + "/review-links.js")).status, 200);
});

test("auth is mandatory even without browser Origin, and unconfigured token fails closed", async (t) => {
  let calls = 0;
  const { post } = await start(t, () => {
    calls++;
    return jsonResponse(complete());
  });
  assert.equal(
    (await post({ prompt: "JSON please" }, { Authorization: "" })).status,
    401,
  );
  assert.equal(
    (await post({ prompt: "JSON please" }, { Authorization: "Bearer wrong" }))
      .status,
    401,
  );
  const noToken = await start(
    t,
    () => {
      calls++;
      return jsonResponse(complete());
    },
    { DASHBOARD_ACCESS_TOKEN: "" },
  );
  assert.equal((await noToken.post({ prompt: "JSON please" })).status, 503);
  assert.equal(calls, 0);
});

test("CORS accepts only configured exact origin", async (t) => {
  const { base, post } = await start(t, () => jsonResponse(complete()));
  assert.equal(
    (
      await post(
        { prompt: "JSON" },
        { Origin: "https://allowed.example.evil.test" },
      )
    ).status,
    403,
  );
  const preflight = await fetch(`${base}/api/sample`, {
    method: "OPTIONS",
    headers: { Origin: "https://allowed.example" },
  });
  assert.equal(preflight.status, 204);
  assert.equal(
    preflight.headers.get("access-control-allow-origin"),
    "https://allowed.example",
  );
  assert.equal(preflight.headers.get("access-control-allow-credentials"), null);
});

test("Responses request keeps key on server, converts images, records usage, and disables storage", async (t) => {
  let received;
  const { post } = await start(t, async (url, options) => {
    received = { url, options, body: JSON.parse(options.body) };
    return jsonResponse(complete());
  });
  const result = await post({
    prompt: "Extract JSON",
    images: ["data:image/jpeg;base64,YQ=="],
  });
  assert.equal(result.status, 200);
  const payload = await result.json();
  assert.ok(payload.meta.duration_ms >= 0);
  payload.meta.duration_ms = 0;
  assert.deepEqual(payload, {
    data: { rows: [] },
    meta: {
      model: "gpt-test-snapshot",
      response_id: "resp_test",
      usage: { input_tokens: 120, output_tokens: 30, total_tokens: 150 },
      duration_ms: 0,
    },
  });
  assert.equal(received.url, "https://api.openai.com/v1/responses");
  assert.equal(
    received.options.headers.Authorization,
    `Bearer ${env.OPENAI_API_KEY}`,
  );
  assert.equal(received.body.store, false);
  assert.deepEqual(received.body.text.format, { type: "json_object" });
  assert.equal(received.body.input[0].content[1].type, "input_image");
  assert.equal(received.body.model, "gpt-5.6-sol");
});

test("bad requests are rejected before paid API requests", async (t) => {
  let calls = 0;
  const { post } = await start(t, () => {
    calls++;
    return jsonResponse(complete());
  });
  for (const body of [
    {},
    { prompt: "" },
    { prompt: 12 },
    { prompt: "x", images: ["https://example.com/image.png"] },
    { prompt: "x", images: Array(5).fill("data:image/png;base64,YQ==") },
  ]) {
    assert.equal((await post(body)).status, 400);
  }
  assert.equal((await post({ prompt: "x".repeat(600001) })).status, 413);
  assert.equal(calls, 0);
});

test("refusal, incomplete, malformed JSON and wrong root shape never become successful extraction", async () => {
  const config = loadConfig(env);
  for (const [payload, code] of [
    [
      complete("", {
        output: [
          { type: "message", content: [{ type: "refusal", refusal: "no" }] },
        ],
      }),
      "refused",
    ],
    [complete("{}", { status: "incomplete" }), "incomplete_response"],
    [complete('{"rows":'), "invalid_json"],
    [complete("[]"), "invalid_json"],
    [complete("null"), "invalid_json"],
  ]) {
    await assert.rejects(
      sampleOpenAI(
        { prompt: "JSON" },
        config,
        async () => jsonResponse(payload),
        new AbortController().signal,
      ),
      (error) => {
        assert.equal(error.code, code);
        assert.equal(error.meta.usage.total_tokens, 150);
        return true;
      },
    );
  }
});

test("incomplete responses distinguish output limits from filtering and retain billed usage", async () => {
  for (const [reason, expected] of [
    ["max_output_tokens", "max_output_tokens"],
    ["content_filter", "content_filter"],
    ["unrecognized", "unknown"],
    [undefined, "unknown"],
  ]) {
    await assert.rejects(
      sampleOpenAI(
        { prompt: "JSON" },
        loadConfig(env),
        async () =>
          jsonResponse(
            complete('{"rows":', {
              status: "incomplete",
              incomplete_details: { reason },
            }),
          ),
        new AbortController().signal,
      ),
      (error) => {
        assert.equal(error.code, "incomplete_response");
        assert.equal(error.meta.incomplete_reason, expected);
        assert.equal(error.meta.response_id, "resp_test");
        assert.equal(error.meta.usage.total_tokens, 150);
        return true;
      },
    );
  }
});

test("upstream errors hide raw body and are not automatically retried", async (t) => {
  let calls = 0;
  const { post } = await start(t, async () => {
    calls++;
    return jsonResponse({ error: "sensitive upstream details" }, 429);
  });
  const response = await post({ prompt: "JSON" });
  assert.equal(response.status, 429);
  const text = await response.text();
  assert.ok(!text.includes("sensitive upstream details"));
  assert.equal(calls, 1);
});

test("external matching ignores inferred CAS and caches provider provenance", async () => {
  const seen = [];
  const enrich = createEnricher(
    async (url) => {
      seen.push(url);
      if (url.includes("/compound/name/7439-92-1/"))
        return jsonResponse({
          PropertyTable: {
            Properties: [
              { CID: 23925, MolecularFormula: "Pb", MolecularWeight: "207.2" },
            ],
          },
        });
      if (url.includes("marinespecies"))
        return jsonResponse([
          {
            AphiaID: 127160,
            scientificname: "Danio rerio",
            valid_name: "Danio rerio",
            valid_AphiaID: 127160,
            status: "accepted",
            kingdom: "Animalia",
            isFreshwater: 1,
          },
        ]);
      if (url.includes("api.obis.org"))
        return jsonResponse({ records: 0, datasets: 0, yearrange: [] });
      return jsonResponse({}, 404);
    },
    { spacingMs: 0 },
  );
  const input = {
    toxicants: [
      { name: "Lead", cas: "7439-92-1", cas_source: "paper" },
      { name: "Guess", cas: "50-00-0", cas_source: "model" },
    ],
    organisms: [{ scientific_name: "Danio rerio" }],
  };
  const result = await enrich(input, new AbortController().signal);
  assert.equal(result.enrich["7439-92-1"].formula, "Pb");
  assert.equal(result.enrich["50-00-0"], undefined);
  assert.equal(
    result.species["danio rerio"].accepted_scientific_name,
    "Danio rerio",
  );
  assert.ok(
    !seen.some((url) => url.includes("50-00-0")),
    "model-inferred CAS is never sent to providers",
  );
  assert.equal(result.casmap.guess.status, "notfound");
  assert.ok(
    result.lookups[0].source_url.startsWith(
      "https://pubchem.ncbi.nlm.nih.gov/",
    ),
  );
  assert.equal(result.lookups[0].raw.CID, 23925);
  const callsBeforeCache = seen.length;
  const second = await enrich(input, new AbortController().signal);
  assert.equal(seen.length, callsBeforeCache);
  assert.equal(
    seen.filter((url) => url.includes("/compound/name/7439-92-1/")).length,
    1,
  );
  assert.equal(seen.filter((url) => url.includes("marinespecies")).length, 1);
  assert.equal(second.lookups[0].cache_hit, true);
  assert.equal(result.enrich["7439-92-1"].eu_status, "ok");
  const eu = result.enrich["7439-92-1"].eu_regulatory;
  assert.equal(eu.is_regulatory_decision, false);
  assert.ok(eu.lists.clp_annex_vi.records.length >= 2);
  assert.equal(eu.candidate_list.status, "manual_check_required");
});

test("external ambiguity and provider failure are distinct from missing entries", async () => {
  const enrich = createEnricher(async (url) => {
    if (url.includes("pubchem"))
      return jsonResponse({
        PropertyTable: { Properties: [{ CID: 1 }, { CID: 2 }] },
      });
    return jsonResponse({ error: "unavailable" }, 503);
  });
  const result = await enrich(
    {
      toxicants: [{ cas: "7439-92-1", cas_source: "paper" }],
      organisms: [{ scientific_name: "Danio rerio" }],
    },
    new AbortController().signal,
  );
  assert.equal(result.enrich["7439-92-1"].status, "ambiguous");
  assert.equal(result.species["danio rerio"].status, "error");
});

test("concurrency limit protects paid requests and aborted client releases the slot", async (t) => {
  let calls = 0,
    observedAbort = false;
  let signalStarted;
  const started = new Promise((resolve) => {
    signalStarted = resolve;
  });
  const { base, post } = await start(
    t,
    async (_url, { signal }) => {
      calls++;
      if (calls > 1) return jsonResponse(complete());
      signalStarted();
      return new Promise((resolve, reject) =>
        signal.addEventListener(
          "abort",
          () => {
            observedAbort = true;
            reject(signal.reason);
          },
          { once: true },
        ),
      );
    },
    { MAX_CONCURRENT_REQUESTS: "1" },
  );
  const abort = new AbortController();
  const running = fetch(`${base}/api/sample`, {
    method: "POST",
    signal: abort.signal,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ prompt: "JSON" }),
  });
  await started;
  assert.equal((await post({ prompt: "JSON" })).status, 429);
  abort.abort();
  await assert.rejects(running, { name: "AbortError" });
  for (let n = 0; n < 20 && !observedAbort; n++)
    await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(observedAbort, true);
  assert.equal((await post({ prompt: "JSON" })).status, 200);
  assert.equal(calls, 2);
});

test("server timeout aborts upstream and returns a bounded error", async (t) => {
  const { post } = await start(
    t,
    async (_url, { signal }) =>
      new Promise((resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        });
      }),
    { OPENAI_TIMEOUT_MS: "1000" },
  );
  const response = await post({ prompt: "JSON" });
  assert.equal(response.status, 504);
  assert.equal((await response.json()).error.code, "timeout");
});

test("public mode needs no token but requires an exact browser Origin", async (t) => {
  let calls = 0;
  const { base, post } = await start(
    t,
    () => {
      calls++;
      return jsonResponse(complete());
    },
    {
      ACCESS_MODE: "public",
      DASHBOARD_ACCESS_TOKEN: "",
    },
  );
  const health = await (await fetch(base + "/api/health")).json();
  assert.equal(health.configured, true);
  assert.equal(health.accessMode, "public");
  assert.equal(health.limits.requestsPerDay, 200);
  assert.equal(
    (await post({ prompt: "JSON" }, { Authorization: "" })).status,
    403,
  );
  assert.equal(
    (await post({ prompt: "JSON" }, { Authorization: "", Origin: "null" }))
      .status,
    403,
  );
  assert.equal(
    (
      await post(
        { prompt: "JSON" },
        { Authorization: "", Origin: "https://allowed.example.evil" },
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await post(
        { prompt: "JSON", model: "another-model", max_output_tokens: 999999 },
        {
          Authorization: "",
          Origin: "https://allowed.example",
        },
      )
    ).status,
    200,
  );
  assert.equal(calls, 1);
});

test("public daily request cap blocks calls and resets at UTC midnight", async (t) => {
  let calls = 0;
  let timestamp = Date.parse("2026-12-24T23:59:00Z");
  const { post } = await start(
    t,
    () => {
      calls++;
      return jsonResponse(complete());
    },
    {
      ACCESS_MODE: "public",
      DASHBOARD_ACCESS_TOKEN: "",
      MAX_REQUESTS_PER_DAY: "2",
    },
    { now: () => timestamp },
  );
  const headers = { Origin: "https://allowed.example", Authorization: "" };
  assert.equal((await post({ prompt: "JSON" }, headers)).status, 200);
  assert.equal((await post({ prompt: "JSON" }, headers)).status, 200);
  const limited = await post({ prompt: "JSON" }, headers);
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("retry-after"), "60");
  assert.equal((await limited.json()).error.code, "rate_limited");
  assert.equal(calls, 2);
  timestamp += 60000;
  assert.equal((await post({ prompt: "JSON" }, headers)).status, 200);
  assert.equal(calls, 3);
});

test("per-IP quota ignores spoofed forwarded headers unless Render trust is explicit", async (t) => {
  let calls = 0;
  const stub = () => {
    calls++;
    return jsonResponse(complete());
  };
  const direct = await start(t, stub, {
    ACCESS_MODE: "public",
    PER_IP_REQUESTS_PER_MINUTE: "1",
  });
  const headers = {
    Origin: "https://allowed.example",
    "X-Forwarded-For": "203.0.113.1",
  };
  assert.equal((await direct.post({ prompt: "JSON" }, headers)).status, 200);
  assert.equal(
    (
      await direct.post(
        { prompt: "JSON" },
        { ...headers, "X-Forwarded-For": "203.0.113.2" },
      )
    ).status,
    429,
  );
  const proxied = await start(t, stub, {
    ACCESS_MODE: "public",
    TRUST_PROXY: "render",
    PER_IP_REQUESTS_PER_MINUTE: "1",
  });
  assert.equal((await proxied.post({ prompt: "JSON" }, headers)).status, 200);
  assert.equal(
    (
      await proxied.post(
        { prompt: "JSON" },
        { ...headers, "X-Forwarded-For": "203.0.113.2, 10.0.0.1" },
      )
    ).status,
    200,
  );
  assert.equal(
    (
      await proxied.post(
        { prompt: "JSON" },
        { ...headers, "X-Forwarded-For": "203.0.113.2, 10.0.0.9" },
      )
    ).status,
    429,
  );
  assert.equal(calls, 3);
});

test("invalid deployment access or proxy modes fail at startup", () => {
  assert.throws(
    () => loadConfig({ ...env, ACCESS_MODE: "unexpected" }),
    /ACCESS_MODE/,
  );
  assert.throws(
    () => loadConfig({ ...env, TRUST_PROXY: "true" }),
    /TRUST_PROXY/,
  );
  assert.equal(loadConfig(env).accessMode, "token");
});
