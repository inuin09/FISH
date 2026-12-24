import test from "node:test";
import assert from "node:assert/strict";
import { createLookup } from "../server/external-http.mjs";
import { lookupKosis } from "../server/providers-kosis.mjs";

const env = { KOSIS_API_KEY: "fake-kosis-test-key" };
const json = (data) => new Response(JSON.stringify(data));
const base = (table, axis, code, name, ordinal) => ({
  ORG_ID: "101",
  TBL_ID: table,
  OBJ_ID: axis,
  ITM_ID: code,
  ITM_NM: name,
  OBJ_ID_SN: ordinal,
});
function metadata(table) {
  const method = table === "DT_1EW0005";
  return [
    base(table, "ITEM", "T01", "생산량:계"),
    base(table, "A", "00", "계", method ? "4" : "3"),
    base(table, "B", "0", "계", method ? "5" : "4"),
    base(table, "C", "1", "연근해어업", "1"),
    base(table, "C", "2", "해면양식업", "1"),
    base(table, "C", "4", "내수면어업", "1"),
    // 실제 메타데이터 469/544행에서 뒤쪽 분류도 캐시 잘림 없이 검증해야 합니다.
    ...Array.from({ length: 210 }, (_, i) =>
      base(table, "E", `test${i}`, `추가품종${i}`, "2"),
    ),
    base(table, "E", "410015", "틸라피아(민물돔)", "2"),
    base(table, "E", "110099", "조피볼락", "2"),
    base(table, "E", "210099", "조피볼락", "2"),
    base(table, "E", "410060", "잉어", "2"),
    base(table, "E", "410057", "비단잉어", "2"),
    base(table, "D", "4300100", "어로", "3"),
    base(table, "D", "4300200", "양식", "3"),
  ];
}
function observation(overrides = {}) {
  return {
    ORG_ID: "101",
    TBL_ID: "DT_1EW0004",
    TBL_NM: "어업별 품종별 통계",
    ITM_ID: "T01",
    ITM_NM: "생산량:계",
    UNIT_NM: "톤 천원",
    PRD_SE: "A",
    PRD_DE: "2025",
    DT: "146.818",
    C1: "4",
    C1_NM: "내수면어업",
    C2: "410015",
    C2_NM: "틸라피아(민물돔)",
    C3: "00",
    C3_NM: "계",
    C4: "0",
    C4_NM: "계",
    ...overrides,
  };
}
function makeLookup(data, modifyMetadata = (value) => value) {
  const calls = [];
  const lookup = createLookup(
    async (value) => {
      const url = new URL(value);
      calls.push(url);
      assert.equal(url.origin, "https://kosis.kr");
      assert.equal(url.searchParams.get("apiKey"), env.KOSIS_API_KEY);
      const table = url.searchParams.get("tblId");
      if (url.searchParams.get("method") === "getMeta")
        return json(modifyMetadata(metadata(table)));
      assert.equal(url.searchParams.get("itmId"), "T01");
      assert.equal(url.searchParams.get("prdSe"), "Y");
      assert.equal(url.searchParams.get("newEstPrdCnt"), "3");
      return json(data(table, url));
    },
    { env, spacingMs: 0 },
  );
  return { lookup, calls };
}

test("tilapia live statistics keep group scope, annual units, and method totals separate", async () => {
  const { lookup, calls } = makeLookup((table, url) => {
    if (table === "DT_1EW0005") {
      assert.equal(url.searchParams.get("objL3"), "4300100+4300200");
      return [
        observation({
          TBL_ID: table,
          C3: "4300200",
          C3_NM: "양식",
          C4: "00",
          C5: "0",
          C5_NM: "계",
        }),
      ];
    }
    return [observation()];
  });
  const result = await lookupKosis("Oreochromis niloticus", lookup, env);
  assert.equal(result.status, "ok");
  assert.equal(result.scope, "statistical_variety_group");
  assert.equal(result.is_species_total, false);
  assert.equal(result.source_mode, "live_api");
  assert.equal(result.observations.length, 1);
  assert.equal(result.observations[0].DT, "146.818");
  assert.equal(result.observations[0].numeric_tonnes, 146.818);
  assert.equal(result.observations[0].UNIT_NM, "톤");
  assert.equal(result.observations[0].UNIT_NM_RAW, "톤 천원");
  assert.equal(result.method_observations.length, 1);
  assert.equal(result.group_rows.length, 1);
  assert.equal(result.korea_t, undefined);
  assert.equal(result.rows, undefined);
  assert.equal(calls.length, 4);
  assert.ok(!JSON.stringify(result).includes(env.KOSIS_API_KEY));
  const again = await lookupKosis("Oreochromis niloticus", lookup, env);
  assert.equal(again.observations[0].DT, "146.818");
  assert.equal(calls.length, 4);
});

test("rockfish requests exact fishery/variety pairs without total or money double counting", async () => {
  const { lookup, calls } = makeLookup((table, url) => {
    assert.equal(url.searchParams.get("objL1"), "1+2");
    assert.equal(url.searchParams.get("objL2"), "110099+210099");
    return [
      observation({
        C1: "1",
        C1_NM: "연근해어업",
        C2: "110099",
        C2_NM: "조피볼락",
        DT: "0",
      }),
      observation({
        C1: "2",
        C1_NM: "해면양식업",
        C2: "210099",
        C2_NM: "조피볼락",
        DT: "-",
      }),
      observation({
        C1: "0",
        C1_NM: "계",
        C2: "110099",
        C2_NM: "조피볼락",
        DT: "999",
      }),
    ];
  });
  const result = await lookupKosis("Sebastes schlegelii", lookup, env);
  assert.equal(result.observations.length, 2);
  assert.equal(result.observations[0].numeric_tonnes, 0);
  assert.equal(result.observations[1].DT, "-");
  assert.equal(result.observations[1].numeric_tonnes, null);
  assert.equal(result.method_observations, undefined);
  assert.equal(calls.length, 2);
});

test("unverified taxon never borrows a broader variety or a fuzzy species", async () => {
  let calls = 0;
  const result = await lookupKosis(
    "Oreochromis sp.",
    async () => {
      calls++;
    },
    env,
  );
  assert.equal(result.status, "not_configured");
  assert.equal(result.credential_configured, true);
  assert.equal(calls, 0);
});

test("official CSV fallback exposes its date and failure status instead of claiming live values", async () => {
  const result = await lookupKosis(
    "Sebastes schlegelii",
    async () => {
      throw new Error("must not request without key");
    },
    {},
  );
  assert.equal(result.status, "ok");
  assert.equal(result.source_mode, "official_csv_snapshot");
  assert.equal(result.live_status, "not_configured");
  assert.equal(result.snapshot_year, "2025");
  assert.equal(result.snapshot_downloaded, "2026-12-24");
  assert.equal(result.observations.find((x) => x.C1 === "1").DT, "1313.8471");
  assert.equal(result.observations.find((x) => x.C1 === "2").DT, "11820.6009");
  assert.match(
    result.source_url,
    /^https:\/\/kosis.kr\/statisticsList\/mass\//,
  );
});

test("KOSIS retains timeout diagnostics and uses a bounded longer wait without retrying", async () => {
  let calls = 0;
  const result = await lookupKosis(
    "Sebastes schlegelii",
    async (request) => {
      calls++;
      assert.equal(request.timeoutMs, 30_000);
      return {
        provider: request.provider,
        query: request.query,
        status: "error",
        error_kind: "timeout",
        timeout_ms: 30_000,
        duration_ms: 30_002,
        http_status: 504,
        source_url: "https://kosis.kr/",
        reason: "응답 시간 초과",
      };
    },
    env,
  );
  assert.equal(calls, 1);
  assert.equal(result.source_mode, "official_csv_snapshot");
  assert.equal(result.live_status, "error");
  assert.equal(result.requests[0].error_kind, "timeout");
  assert.equal(result.requests[0].http_status, 504);
  assert.equal(result.requests[0].duration_ms, 30_002);
});

test("changed category metadata prevents live linkage and labels the dated fallback", async () => {
  const { lookup, calls } = makeLookup(
    () => {
      throw new Error("must not request unmatched code");
    },
    (items) =>
      items.map((item) =>
        item.ITM_ID === "410015" ? { ...item, ITM_NM: "분류변경" } : item,
      ),
  );
  const result = await lookupKosis("Oreochromis niloticus", lookup, env);
  assert.equal(calls.length, 1);
  assert.equal(result.live_status, "ambiguous");
  assert.equal(result.source_mode, "official_csv_snapshot");
});

test("no-data code means missing, not zero, and method failures preserve the valid total", async () => {
  const { lookup } = makeLookup((table) =>
    table === "DT_1EW0005"
      ? { err: "30", errMsg: "자료 없음" }
      : [observation()],
  );
  const result = await lookupKosis("Oreochromis niloticus", lookup, env);
  assert.equal(result.source_mode, "live_api");
  assert.equal(result.observations.length, 1);
  assert.equal(result.method_status, "notfound");
  assert.deepEqual(result.method_observations, []);
  const missing = makeLookup(() => ({ err: "30", errMsg: "자료 없음" }));
  const empty = await lookupKosis("Sebastes schlegelii", missing.lookup, env);
  assert.equal(empty.status, "notfound");
  assert.equal(empty.source_mode, "live_api");
  assert.deepEqual(empty.observations, []);
});

test("conflicting duplicate values or unexpected monetary units are not accepted as production", async () => {
  for (const data of [
    [observation(), observation({ DT: "999" })],
    [observation({ UNIT_NM: "천원" })],
  ]) {
    const { lookup } = makeLookup(() => data);
    const result = await lookupKosis("Oreochromis niloticus", lookup, env);
    assert.equal(result.source_mode, "official_csv_snapshot");
    assert.equal(result.live_status, "error");
    assert.equal(result.observations[0].DT, "146.8180");
  }
});

test("multiple inland varieties use bounded independent method requests and preserve partial success", async () => {
  const { lookup, calls } = makeLookup((table, url) => {
    if (table === "DT_1EW0004")
      return [
        observation({ C2: "410060", C2_NM: "잉어", DT: "671.85519" }),
        observation({ C2: "410057", C2_NM: "비단잉어", DT: "14.3115" }),
      ];
    const variety = url.searchParams.get("objL2");
    assert.ok(!variety.includes("+"));
    if (variety === "410057") return { err: "31", errMsg: "임시 오류" };
    return [
      observation({
        TBL_ID: table,
        C2: "410060",
        C2_NM: "잉어",
        C3: "4300200",
        C3_NM: "양식",
        C4: "00",
        C5: "0",
        C5_NM: "계",
        DT: "500",
      }),
    ];
  });
  const result = await lookupKosis("Cyprinus carpio", lookup, env);
  assert.equal(result.observations.length, 2);
  assert.equal(result.method_observations.length, 1);
  assert.equal(result.method_status, "ok");
  assert.equal(result.method_partial, true);
  assert.equal(
    calls.filter(
      (x) =>
        x.searchParams.get("tblId") === "DT_1EW0005" &&
        x.searchParams.get("method") === "getList",
    ).length,
    2,
  );
});
