import { readFileSync } from "node:fs";
import {
  endpoint,
  nameKey,
  statusRecord,
  textValue,
} from "./external-http.mjs";
import { KOSIS_GROUPS, KOSIS_MAPPING_REVIEWED } from "./kosis-mappings.mjs";

const DATA = "https://kosis.kr/openapi/Param/statisticsParameterData.do";
const META = "https://kosis.kr/openapi/statisticsData.do";
const TABLE = "DT_1EW0004";
const METHODS = "DT_1EW0005";
const snapshot = JSON.parse(
  readFileSync(
    new URL("./data/kosis-fisheries-2025.json", import.meta.url),
    "utf8",
  ),
);
const fisheryNames = { 1: "연근해어업", 2: "해면양식업", 4: "내수면어업" };
const fieldNames = [
  "ORG_ID",
  "TBL_ID",
  "TBL_NM",
  "ITM_ID",
  "ITM_NM",
  "UNIT_NM",
  "PRD_SE",
  "PRD_DE",
  "DT",
  "LST_CHN_DE",
  ...Array.from({ length: 8 }, (_, i) => [`C${i + 1}`, `C${i + 1}_NM`]).flat(),
];
const tableURL = (table = TABLE) =>
  endpoint("https://kosis.kr/statHtml/statHtml.do", {
    orgId: "101",
    tblId: table,
  });
const summary = ({
  provider,
  query,
  status,
  source_url,
  fetched,
  fetched_at,
  reason,
  provider_code,
  http_status,
  error_kind,
  timeout_ms,
  duration_ms,
  cache_hit,
}) => ({
  provider,
  query,
  status,
  source_url,
  fetched,
  fetched_at,
  reason,
  provider_code,
  http_status,
  error_kind,
  timeout_ms,
  duration_ms,
  cache_hit,
});

/** 통계 부호·빈 칸은 결측으로 남깁니다. '0'만 수치 0으로 해석합니다. */
const tonnes = (value) =>
  /^\d+(?:\.\d+)?$/.test(String(value).trim()) ? Number(value) : null;
const pairKey = (row) => `${row.C1}:${row.C2}`;
const groupPairs = (group) =>
  new Map(
    group.pairs.map(([fishery, variety, label]) => [
      `${fishery}:${variety}`,
      label,
    ]),
  );

function metadataMatches(metadata, group, table) {
  const items = metadata.items || {};
  const expected = [
    ["ITEM:T01", "생산량:계", null],
    ["A:00", "계", table === TABLE ? "3" : "4"],
    ["B:0", "계", table === TABLE ? "4" : "5"],
    ...group.pairs.flatMap(([fishery, variety, label]) => [
      [`C:${fishery}`, fisheryNames[fishery], "1"],
      [`E:${variety}`, label, "2"],
    ]),
  ];
  if (table === METHODS)
    expected.push(["D:4300100", "어로", "3"], ["D:4300200", "양식", "3"]);
  return expected.every(
    ([key, label, axis]) =>
      items[key]?.name === label &&
      (axis === null || items[key]?.axis === axis),
  );
}

async function getMetadata(table, lookup, env, signal) {
  return lookup(
    {
      provider: "KOSIS metadata",
      query: table,
      timeoutMs: 30_000,
      url: endpoint(META, {
        method: "getMeta",
        type: "ITM",
        apiKey: env.KOSIS_API_KEY,
        format: "json",
        jsonVD: "Y",
        orgId: "101",
        tblId: table,
      }),
      transform(payload) {
        if (!Array.isArray(payload) || !payload.length || payload.length > 3000)
          throw new Error("invalid_kosis_metadata");
        const items = {};
        for (const row of payload) {
          if (row.TBL_ID !== table || String(row.ORG_ID) !== "101")
            throw new Error("unexpected_kosis_metadata");
          const key = `${row.OBJ_ID}:${row.ITM_ID}`;
          if (items[key]) throw new Error("duplicate_kosis_metadata");
          items[key] = {
            name: textValue(row.ITM_NM, 200),
            axis: String(row.OBJ_ID_SN),
            parent: textValue(row.UP_ITM_ID, 40),
          };
        }
        // 분류가 200개 이상이므로 배열을 잘라 캐시하지 않고 코드 사전을 보존합니다.
        return { status: "ok", items };
      },
    },
    signal,
  );
}

async function getProduction(name, group, table, lookup, env, signal) {
  const method = table === METHODS;
  const pairs = groupPairs(group);
  const params = {
    orgId: "101",
    tblId: table,
    itmId: "T01",
    objL1: [...new Set(group.pairs.map((x) => x[0]))].join("+"),
    objL2: [...new Set(group.pairs.map((x) => x[1]))].join("+"),
    ...(method
      ? { objL3: "4300100+4300200", objL4: "00", objL5: "0" }
      : { objL3: "00", objL4: "0" }),
    prdSe: "Y",
    newEstPrdCnt: 3,
  };
  const result = await lookup(
    {
      provider: method ? "KOSIS fishing methods" : "KOSIS",
      query: name,
      timeoutMs: 30_000,
      url: endpoint(DATA, {
        ...params,
        method: "getList",
        apiKey: env.KOSIS_API_KEY,
        format: "json",
        jsonVD: "Y",
      }),
      transform(payload) {
        if (!Array.isArray(payload) || payload.length > 150)
          throw new Error("invalid_kosis_data");
        const unique = new Map();
        for (const row of payload) {
          // 총계와 하위 분류를 더하지 않습니다. 검토한 어업/품종 쌍, 전국·판매형태 '계'만 선택합니다.
          if (!pairs.has(pairKey(row))) continue;
          if (
            row.TBL_ID !== table ||
            String(row.ORG_ID) !== "101" ||
            row.ITM_ID !== "T01" ||
            row.ITM_NM !== "생산량:계" ||
            row.C2_NM !== pairs.get(pairKey(row)) ||
            row.C1_NM !== fisheryNames[row.C1] ||
            !/^\d{4}$/.test(row.PRD_DE) ||
            !["A", "Y"].includes(row.PRD_SE)
          )
            throw new Error("unexpected_kosis_series");
          if (
            method
              ? row.C4 !== "00" ||
                row.C5 !== "0" ||
                !["4300100", "4300200"].includes(row.C3)
              : row.C3 !== "00" || row.C4 !== "0"
          )
            throw new Error("unexpected_kosis_scope");
          if (!/톤|\bton\b/i.test(row.UNIT_NM || ""))
            throw new Error("unexpected_kosis_unit");
          const observation = Object.fromEntries(
            fieldNames
              .filter((key) => row[key] != null)
              .map((key) => [key, textValue(row[key], 300)]),
          );
          observation.UNIT_NM_RAW = observation.UNIT_NM;
          observation.UNIT_NM = "톤";
          observation.numeric_tonnes = tonnes(observation.DT);
          const key = [
            row.PRD_DE,
            row.C1,
            row.C2,
            row.C3,
            row.C4,
            row.C5 || "",
          ].join(":");
          if (unique.has(key) && unique.get(key).DT !== observation.DT)
            throw new Error("conflicting_kosis_values");
          unique.set(key, observation);
        }
        return {
          status: unique.size ? "ok" : "notfound",
          observations: [...unique.values()],
          mapping: params,
        };
      },
    },
    signal,
  );
  // 공식 오류 30은 이 메타데이터 검증을 거친 요청에서만 '자료 없음'으로 구분합니다.
  if (result.provider_code === "30")
    return {
      ...result,
      status: "notfound",
      observations: [],
      reason:
        "검증한 분류·기간에 KOSIS 자료가 없습니다. 0톤을 의미하지 않습니다.",
    };
  return result;
}

function withScope(record, name, group) {
  const observations = record.observations || [];
  return {
    ...record,
    provider: "KOSIS",
    query: name,
    scope: "statistical_variety_group",
    is_species_total: false,
    group_label: group.label,
    matched_scientific_name: name,
    match_type: "reviewed scientific name to statistical variety group",
    group_note: group.note,
    mapping_reviewed: KOSIS_MAPPING_REVIEWED,
    mapping_sources: group.sources,
    matched_groups: group.pairs.map(([fishery_code, variety_code, label]) => ({
      fishery_code,
      fishery: fisheryNames[fishery_code],
      variety_code,
      label,
    })),
    table_url: tableURL(),
    unit_basis:
      "DT_1EW0004/5의 T01(생산량:계)은 톤입니다. 응답의 표 공통 단위(톤·천원)는 UNIT_NM_RAW에 보존하고 생산금액(T05~08)은 조회하지 않습니다.",
    // 종별 국내 생산량 필드(korea_t)에 넣지 않습니다. 품종군임을 유지해 별도 내보내기합니다.
    group_rows: observations.map((row) => ({
      year: row.PRD_DE,
      group: row.C2_NM,
      fishery: row.C1_NM,
      value: row.DT,
      tonnes: tonnes(row.DT),
      unit: "톤",
    })),
    missing_series: group.pairs
      .filter(([f, v]) => !observations.some((x) => x.C1 === f && x.C2 === v))
      .map(([fishery_code, variety_code, label]) => ({
        fishery_code,
        variety_code,
        label,
        status: "notfound",
        note: "조회기간의 자료 미제공; 0으로 해석하지 않음",
      })),
    note: `${group.note} 전국·판매형태 전체의 연간 생산량이며 어업/품종/어법 총계와 하위 항목을 합산하지 않습니다. 결측·통계부호는 0으로 바꾸지 않습니다.`,
  };
}

function fallback(name, group, live, requests) {
  const pairs = groupPairs(group);
  const observations = snapshot.observations
    .filter((row) => pairs.has(pairKey(row)))
    .map((row) => ({ ...row, numeric_tonnes: tonnes(row.DT) }));
  return withScope(
    statusRecord(
      "KOSIS",
      name,
      observations.length ? "ok" : "notfound",
      "실시간 조회 대신 날짜가 명시된 KOSIS 공식 CSV 예비자료를 제공합니다.",
      {
        observations,
        source_mode: "official_csv_snapshot",
        source_url: snapshot.source_url,
        source_file: snapshot.source_file,
        snapshot_downloaded: snapshot.downloaded,
        snapshot_generated: snapshot.catalogue_generated,
        snapshot_year: "2025",
        live_status: live.status,
        live_reason: live.reason || "실시간 조회를 완료하지 못했습니다.",
        requests,
      },
    ),
    name,
    group,
  );
}

export async function lookupKosis(name, lookup, env, signal) {
  let configured;
  try {
    configured = JSON.parse(env.KOSIS_SPECIES_MAP_JSON || "{}");
    if (
      !configured ||
      Array.isArray(configured) ||
      typeof configured !== "object"
    )
      throw new Error("invalid_mapping");
  } catch {
    return statusRecord(
      "KOSIS",
      name,
      "not_configured",
      "KOSIS_SPECIES_MAP_JSON 형식을 확인하세요.",
    );
  }
  const custom = Object.entries(configured).find(
    ([key]) => nameKey(key) === nameKey(name),
  )?.[1];
  if (custom) return lookupOperatorSeries(name, custom, lookup, env, signal);
  const group = KOSIS_GROUPS.find((entry) =>
    entry.names.some((n) => nameKey(n) === nameKey(name)),
  );
  if (!group)
    return statusRecord(
      "KOSIS",
      name,
      "not_configured",
      "이 학명과 KOSIS 품종군의 대응은 아직 검토되지 않았습니다. 다른 품종의 생산량을 대신 사용하지 않습니다.",
      { credential_configured: Boolean(env.KOSIS_API_KEY) },
    );
  if (!env.KOSIS_API_KEY)
    return fallback(
      name,
      group,
      {
        status: "not_configured",
        reason: "Render에 KOSIS_API_KEY가 등록되지 않았습니다.",
      },
      [],
    );
  const meta = await getMetadata(TABLE, lookup, env, signal);
  const requests = [summary(meta)];
  if (meta.status !== "ok") return fallback(name, group, meta, requests);
  if (!metadataMatches(meta, group, TABLE))
    return fallback(
      name,
      group,
      {
        status: "ambiguous",
        reason:
          "공식 통계표 분류가 검토한 매핑과 달라 실시간 값을 연결하지 않았습니다.",
      },
      requests,
    );
  const live = await getProduction(name, group, TABLE, lookup, env, signal);
  requests.push(summary(live));
  if (live.status === "error") return fallback(name, group, live, requests);
  const result = withScope(
    { ...live, source_mode: "live_api", live_status: live.status, requests },
    name,
    group,
  );
  const inland = { ...group, pairs: group.pairs.filter((x) => x[0] === "4") };
  if (inland.pairs.length && live.status === "ok") {
    const methodMeta = await getMetadata(METHODS, lookup, env, signal);
    requests.push(summary(methodMeta));
    let methodResults = [methodMeta];
    if (methodMeta.status === "ok") {
      // 품종·어법을 모두 복수 지정하면 KOSIS가 오래 걸리는 경우가 있어 품종별로 나눕니다.
      methodResults = metadataMatches(methodMeta, inland, METHODS)
        ? await Promise.all(
            inland.pairs.map((pair) =>
              getProduction(
                name,
                { ...inland, pairs: [pair] },
                METHODS,
                lookup,
                env,
                signal,
              ),
            ),
          )
        : [
            statusRecord(
              "KOSIS fishing methods",
              name,
              "ambiguous",
              "어법별 분류가 검토한 코드와 다릅니다.",
            ),
          ];
      requests.push(...methodResults.map(summary));
    }
    result.method_status = methodResults.some((item) => item.status === "ok")
      ? "ok"
      : methodResults[0].status;
    result.method_partial = methodResults.some(
      (item) => !["ok", "notfound"].includes(item.status),
    );
    result.method_observations = methodResults.flatMap(
      (item) => item.observations || [],
    );
    result.method_table_url = tableURL(METHODS);
    result.method_note =
      "내수면 어로·양식은 별도 참고 분류입니다. 위 내수면 전체 생산량과 더하지 않습니다. 응답에 없는 어법을 0으로 채우지 않습니다.";
  }
  return result;
}

/** 운영자의 명시적 매핑은 기본 품종군 연결보다 우선합니다. 임의 코드 생성은 하지 않습니다. */
async function lookupOperatorSeries(name, entry, lookup, env, signal) {
  if (!env.KOSIS_API_KEY)
    return statusRecord(
      "KOSIS",
      name,
      "not_configured",
      "Render에 KOSIS_API_KEY가 등록되지 않았습니다.",
    );
  const params = {};
  for (const key of [
    "orgId",
    "tblId",
    "itmId",
    "objL1",
    "objL2",
    "objL3",
    "objL4",
    "objL5",
    "objL6",
    "objL7",
    "objL8",
    "prdSe",
  ]) {
    if (entry[key] != null) {
      if (!/^[A-Za-z0-9_.+ -]{1,200}$/.test(String(entry[key])))
        return statusRecord(
          "KOSIS",
          name,
          "not_configured",
          "통계표 매핑 코드 형식이 올바르지 않습니다.",
        );
      params[key] = String(entry[key]);
    }
  }
  if (["orgId", "tblId", "itmId", "objL1", "prdSe"].some((key) => !params[key]))
    return statusRecord(
      "KOSIS",
      name,
      "not_configured",
      "통계표 매핑에 orgId/tblId/itmId/objL1/prdSe가 필요합니다.",
    );
  return lookup(
    {
      provider: "KOSIS",
      query: name,
      url: endpoint(DATA, {
        ...params,
        method: "getList",
        apiKey: env.KOSIS_API_KEY,
        format: "json",
        jsonVD: "Y",
        newEstPrdCnt: Math.min(
          10,
          Math.max(1, Number(entry.newEstPrdCnt) || 3),
        ),
      }),
      transform(payload) {
        if (!Array.isArray(payload)) throw new Error("invalid_kosis_response");
        return {
          status: payload.length ? "ok" : "notfound",
          source_mode: "live_api",
          observations: payload
            .slice(0, 100)
            .map((row) =>
              Object.fromEntries(
                fieldNames
                  .filter((key) => row[key] != null)
                  .map((key) => [key, textValue(row[key], 300)]),
              ),
            ),
          truncated: payload.length > 100,
          mapping: params,
          match_type: "operator-confirmed species/table mapping",
          note: "운영자가 지정한 분류입니다. 단위·어업 분류·연도를 보존하며 결측·통계부호를 0으로 바꾸지 않습니다.",
        };
      },
    },
    signal,
  );
}
