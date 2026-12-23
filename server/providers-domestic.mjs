import {
  decodedKey,
  endpoint,
  list,
  nameKey,
  statusRecord,
  textValue,
  today,
  xmlField,
  xmlItems,
} from "./external-http.mjs";

const KECO = "https://apis.data.go.kr/B552584/kecoapi/ncissbstn/chemSbstnList";
const KOSHA = "https://apis.data.go.kr/B552468/msdschem1/";
const KOSIS = "https://kosis.kr/openapi/Param/statisticsParameterData.do";
const KOSHA_SECTIONS = [
  ["021", "hazard", "유해성·위험성"],
  ["121", "ecology", "환경에 미치는 영향"],
  ["151", "regulation", "법적 규제현황"],
];

export async function lookupKeco(cas, lookup, env, signal) {
  if (!env.KECO_API_KEY)
    return statusRecord(
      "KECO",
      cas,
      "not_configured",
      "Render에 KECO_API_KEY가 등록되지 않았습니다.",
    );
  const url = endpoint(KECO, {
    serviceKey: decodedKey(env.KECO_API_KEY),
    pageNo: 1,
    numOfRows: 50,
    searchGubun: 2,
    searchNm: cas,
    returnType: "JSON",
  });
  return lookup(
    {
      provider: "KECO",
      query: cas,
      url,
      transform(payload) {
        const body = payload?.body ?? payload?.response?.body;
        if (
          payload &&
          (!body ||
            (!Object.hasOwn(body, "items") &&
              !Object.hasOwn(body, "totalCount")))
        )
          throw new Error("invalid_keco_response");
        const all = list(body?.items?.item ?? body?.items);
        const matches = all.filter(
          (item) => String(item.casNo || "").trim() === cas,
        );
        const records = matches.map((item) => ({
          substance_id: textValue(item.sbstnId, 100),
          cas,
          name_kor: textValue(item.sbstnNmKor),
          name_eng: textValue(item.sbstnNmEng),
          ke_number: textValue(item.korexst, 100),
          classifications: list(item.typeList)
            .slice(0, 50)
            .map((entry) => ({
              classification: textValue(entry.sbstnClsfTypeNm),
              number: textValue(entry.unqNo, 200),
              concentration: textValue(entry.contInfo),
              exceptions: textValue(entry.excpInfo),
              notice_date: textValue(entry.ancmntYmd, 20),
              notice: textValue(entry.ancmntInfo),
            })),
        }));
        const total = Number(body?.totalCount ?? all.length);
        const status = !records.length
          ? "notfound"
          : records.length > 1 || total > all.length
            ? "ambiguous"
            : "ok";
        return {
          status,
          match_type: "exact CAS",
          records,
          total_count: total,
          truncated: total > all.length,
          reason:
            status === "ambiguous"
              ? "같은 CAS에 여러 물질 형태·조건이 있습니다. 입자 크기, 함량, 용도 및 예외를 원문과 대조해야 합니다."
              : status === "notfound"
                ? "조회 범위에서 일치하는 CAS가 없습니다. 미규제를 의미하지 않습니다."
                : "규제 항목의 함량·용도·예외 조건을 함께 확인하세요.",
        };
      },
    },
    signal,
  );
}

export async function lookupKosha(cas, lookup, env, signal) {
  const lookups = [];
  if (!env.KOSHA_API_KEY) {
    const record = statusRecord(
      "KOSHA",
      cas,
      "not_configured",
      "Render에 KOSHA_API_KEY가 등록되지 않았습니다.",
    );
    return { data: record, lookups: [record] };
  }
  const key = decodedKey(env.KOSHA_API_KEY);
  const record = await lookup(
    {
      provider: "KOSHA",
      query: cas,
      url: endpoint(`${KOSHA}getChemList001`, {
        serviceKey: key,
        searchWrd: cas,
        searchCnd: 1,
        numOfRows: 50,
        pageNo: 1,
      }),
      format: "xml",
      transform(payload) {
        if (payload && !xmlField(payload, "resultCode"))
          throw new Error("invalid_kosha_response");
        const items = xmlItems(payload || "", [
          "chemId",
          "casNo",
          "chemNameKor",
          "lastDate",
          "keNo",
          "enNo",
        ]);
        const matches = items.filter((item) => item.casNo === cas);
        const total = Number(xmlField(payload, "totalCount") || items.length);
        if (!matches.length)
          return {
            status: "notfound",
            reason:
              "일치하는 CAS의 KOSHA 자료가 없습니다. 안전 또는 미규제를 의미하지 않습니다.",
          };
        if (matches.length !== 1 || total > items.length)
          return {
            status: "ambiguous",
            candidates: matches,
            total_count: total,
          };
        return { status: "ok", raw: matches[0] };
      },
    },
    signal,
  );
  lookups.push(record);
  if (record.status !== "ok") return { data: record, lookups };
  const sections = {};
  for (const [code, section, label] of KOSHA_SECTIONS) {
    const item = await lookup(
      {
        provider: `KOSHA ${label}`,
        query: cas,
        url: endpoint(`${KOSHA}getChemDetail${code}`, {
          serviceKey: key,
          chemId: record.raw.chemId,
        }),
        format: "xml",
        transform(payload) {
          if (payload && !xmlField(payload, "resultCode"))
            throw new Error("invalid_kosha_response");
          const entries = xmlItems(payload || "", [
            "msdsItemCode",
            "upMsdsItemCode",
            "msdsItemNameKor",
            "itemDetail",
            "lev",
            "ordrIdx",
          ]).map((row) => ({
            code: row.msdsItemCode,
            parent: row.upMsdsItemCode,
            name: row.msdsItemNameKor,
            text: row.itemDetail,
            level: row.lev,
          }));
          return { status: entries.length ? "ok" : "notfound", entries };
        },
      },
      signal,
    );
    lookups.push(item);
    sections[section] = item;
  }
  const hazard = sections.hazard.entries || [];
  const field = (code) =>
    hazard.find((entry) => entry.code === code)?.text || "";
  const values = (code) =>
    field(code)
      .split("|")
      .map((value) => value.trim())
      .filter(Boolean);
  return {
    lookups,
    data: {
      status: "ok",
      partial: Object.values(sections).some((entry) => entry.status !== "ok"),
      chem_id: record.raw.chemId,
      name_kor: record.raw.chemNameKor,
      cas,
      last_updated: record.raw.lastDate,
      ghs_class: values("B02"),
      pictograms: values("B0402").map((value) => ({
        code: value.replace(/\.gif$/i, ""),
        name: "",
      })),
      signal: field("B0404"),
      h_statements: values("B0406"),
      eco: sections.ecology.entries || [],
      regulations: sections.regulation.entries || [],
      sections,
      fetched: today(),
      source: "KOSHA MSDS",
      source_url: record.source_url,
      sources: lookups.map((item) => item.source_url).filter(Boolean),
      note: "KOSHA 참고 자료입니다. 제조·수입자의 MSDS 및 현행 법령 원문과 구분해서 확인하세요.",
    },
  };
}

/** 통계표와 종·분류 코드의 대응은 운영자가 확인한 매핑만 사용합니다. */
export async function lookupKosis(name, lookup, env, signal) {
  if (!env.KOSIS_API_KEY)
    return statusRecord(
      "KOSIS",
      name,
      "not_configured",
      "Render에 KOSIS_API_KEY가 등록되지 않았습니다.",
    );
  let mappings = {};
  try {
    mappings = JSON.parse(env.KOSIS_SPECIES_MAP_JSON || "{}");
  } catch {
    return statusRecord(
      "KOSIS",
      name,
      "not_configured",
      "KOSIS_SPECIES_MAP_JSON 형식을 확인하세요.",
    );
  }
  const entry = Object.entries(mappings).find(
    ([key]) => nameKey(key) === nameKey(name),
  )?.[1];
  if (!entry || typeof entry !== "object")
    return statusRecord(
      "KOSIS",
      name,
      "not_configured",
      "API 키는 등록됐지만 이 학명에 대응하는 통계표·항목·분류 코드가 지정되지 않았습니다.",
      { credential_configured: true },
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
      const value = String(entry[key]);
      if (!/^[A-Za-z0-9_.+ -]{1,200}$/.test(value))
        return statusRecord(
          "KOSIS",
          name,
          "not_configured",
          "통계표 매핑 코드 형식이 올바르지 않습니다.",
        );
      params[key] = value;
    }
  }
  if (["orgId", "tblId", "itmId", "objL1", "prdSe"].some((key) => !params[key]))
    return statusRecord(
      "KOSIS",
      name,
      "not_configured",
      "통계표 매핑에 orgId/tblId/itmId/objL1/prdSe가 필요합니다.",
    );
  const periods = Math.min(10, Math.max(1, Number(entry.newEstPrdCnt) || 3));
  return lookup(
    {
      provider: "KOSIS",
      query: name,
      url: endpoint(KOSIS, {
        ...params,
        method: "getList",
        apiKey: env.KOSIS_API_KEY,
        format: "json",
        jsonVD: "Y",
        newEstPrdCnt: periods,
      }),
      transform(payload) {
        if (!Array.isArray(payload)) throw new Error("invalid_kosis_response");
        const fields = [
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
          ...Array.from({ length: 8 }, (_, i) => [
            `C${i + 1}`,
            `C${i + 1}_NM`,
          ]).flat(),
        ];
        const observations = payload
          .slice(0, 100)
          .map((row) =>
            Object.fromEntries(
              fields
                .filter((key) => row[key] != null)
                .map((key) => [key, textValue(row[key], 300)]),
            ),
          );
        return {
          status: observations.length ? "ok" : "notfound",
          observations,
          truncated: payload.length > 100,
          mapping: params,
          match_type: "operator-confirmed species/table mapping",
          note: "단위·어업 분류·연도를 보존한 원자료입니다. 빈 값과 통계부호를 0으로 바꾸지 않습니다.",
        };
      },
    },
    signal,
  );
}

/** 통계표 검색은 정상 연결 여부와 원본 표를 제공할 뿐, 학명과 어종 집계의 대응을 확정하지 않습니다. */
export async function lookupKosisCatalogue(lookup, env, signal) {
  if (!env.KOSIS_API_KEY)
    return statusRecord(
      "KOSIS catalogue",
      "어업생산동향조사",
      "not_configured",
      "Render에 KOSIS_API_KEY가 등록되지 않았습니다.",
    );
  return lookup(
    {
      provider: "KOSIS catalogue",
      query: "어업별 품종별 통계",
      url: endpoint("https://kosis.kr/openapi/statisticsSearch.do", {
        method: "getList",
        apiKey: env.KOSIS_API_KEY,
        format: "json",
        jsonVD: "Y",
        searchNm: "어업별 품종별 통계",
        orgId: "101",
        startCount: 1,
        resultCount: 10,
        sort: "RANK",
      }),
      transform(payload) {
        if (!Array.isArray(payload)) throw new Error("invalid_kosis_catalogue");
        const tables = payload
          .filter(
            (row) =>
              row.STAT_NM === "어업생산동향조사" &&
              /^어업별 품종별/.test(row.TBL_NM || ""),
          )
          .slice(0, 10)
          .map((row) => ({
            organization_id: textValue(row.ORG_ID, 30),
            table_id: textValue(row.TBL_ID, 60),
            title: textValue(row.TBL_NM, 200),
            survey: textValue(row.STAT_NM, 100),
            url: endpoint("https://kosis.kr/statHtml/statHtml.do", {
              orgId: row.ORG_ID,
              tblId: row.TBL_ID,
            }),
          }));
        return {
          status: tables.length ? "ok" : "notfound",
          tables,
          scope: "statistics table catalogue",
          note: "통계표 연결입니다. 품종별 집계는 단일 학명과 다를 수 있으므로 종별 생산량 매핑과 구분합니다.",
        };
      },
    },
    signal,
  );
}

export function domesticConfiguration(env) {
  return [
    {
      provider: "KECO",
      status: env.KECO_API_KEY ? "configured" : "not_configured",
      purpose: "CAS별 물질분류·함량·예외·고시",
    },
    {
      provider: "KOSHA",
      status: env.KOSHA_API_KEY ? "configured" : "not_configured",
      purpose: "CAS별 MSDS 유해성·생태독성·규제",
    },
    {
      provider: "KOSIS",
      status: env.KOSIS_API_KEY ? "configured" : "not_configured",
      species_mapping_configured: Boolean(env.KOSIS_SPECIES_MAP_JSON),
      purpose: "어업 통계표 검색 및 운영자가 지정한 종별 통계표 조회",
    },
    {
      provider: "국가법령정보센터",
      status: env.LAW_API_OC ? "configured" : "not_configured",
      purpose: "규제 고시 원문·시행일 확인",
    },
  ];
}

// 전달받은 고시 XML의 제목을 출발점으로 현행 버전을 조회합니다. 검색 성공을 물질별 규제 판정으로 사용하지 않습니다.
const NOTICE_TITLES = [
  "인체급성유해성물질, 인체만성유해성물질 및 생태유해성물질의 지정고시",
  "잔류성오염물질의 종류 및 특정면제에 관한 규정",
  "제한물질·금지물질의 지정",
  "중점관리물질의 지정",
];
export async function lookupNotices(lookup, env, signal) {
  if (!env.LAW_API_OC)
    return [
      statusRecord(
        "국가법령정보센터",
        "규제 고시",
        "not_configured",
        "Render에 LAW_API_OC가 등록되지 않았습니다.",
      ),
    ];
  const records = [];
  for (const title of NOTICE_TITLES) {
    records.push(
      await lookup(
        {
          provider: "국가법령정보센터",
          query: title,
          url: endpoint("https://www.law.go.kr/DRF/lawSearch.do", {
            OC: env.LAW_API_OC,
            target: "admrul",
            type: "JSON",
            query: title,
            search: 1,
            nw: 1,
            display: 10,
            page: 1,
          }),
          transform(payload) {
            const result = payload?.AdmRulSearch;
            if (!result || (result.resultCode && result.resultCode !== "00"))
              throw new Error("law_response_error");
            const normalized = (value) =>
              nameKey(value).replace(/[\s·ㆍ,]/g, "");
            const matches = list(result.admrul).filter(
              (row) => normalized(row.행정규칙명) === normalized(title),
            );
            const notices = matches.slice(0, 10).map((row) => ({
              title: textValue(row.행정규칙명),
              id: textValue(row.행정규칙ID, 30),
              sequence: textValue(row.행정규칙일련번호, 30),
              notice_number: textValue(row.발령번호, 60),
              notice_date: textValue(row.발령일자, 20),
              effective_date: textValue(row.시행일자, 20),
              ministry: textValue(row.소관부처명, 100),
              current_status: textValue(row.현행연혁구분, 50),
              url: /^\d+$/.test(String(row.행정규칙일련번호))
                ? endpoint("https://www.law.go.kr/LSW/admRulInfoP.do", {
                    admRulSeq: row.행정규칙일련번호,
                  })
                : "",
            }));
            return {
              status:
                notices.length === 1
                  ? "ok"
                  : notices.length
                    ? "ambiguous"
                    : "notfound",
              notices,
              scope: "regulatory_source_metadata",
              note: "법제처 국가법령정보센터 제공 고시 제목·발령일·시행일입니다. 해당 물질에 대한 규제 적용 판정은 아닙니다.",
            };
          },
        },
        signal,
      ),
    );
  }
  return records;
}
