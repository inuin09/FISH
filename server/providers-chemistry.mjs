import {
  list,
  nameKey,
  statusRecord,
  textValue,
  today,
} from "./external-http.mjs";

/** 형식 검사는 물질 식별의 증명이 아닙니다. 원문 CAS를 외부 값으로 덮어쓰지 않습니다. */
export function validCas(value) {
  if (typeof value !== "string" || !/^\d{2,7}-\d{2}-\d$/.test(value))
    return false;
  const digits = value.replaceAll("-", "");
  let sum = 0;
  for (let i = 0; i < digits.length - 1; i++)
    sum += (digits.length - 1 - i) * Number(digits[i]);
  return sum % 10 === Number(digits.at(-1));
}
const PUBCHEM = "https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/";
export const usableName = (value) =>
  value.length >= 2 &&
  value.length <= 300 &&
  !/^(NR|NA|N\/A|unknown|not reported)$/i.test(value);

// 일반명 하나에 다른 염·수화물 등이 공존할 수 있으므로 원문 세부 형태까지 키에 포함합니다.
export const chemicalIdentityKey = (toxicant) =>
  `identity:${JSON.stringify([nameKey(toxicant.name), nameKey(toxicant.subtype)])}`;

// 산화수 괄호 주변의 공백만 정규화합니다. 염, 수화물, 이성질체 표기는 제거하지 않습니다.
const chemicalNameKey = (value) =>
  nameKey(value).replace(
    /\s*\(\s*(i|ii|iii|iv|v|vi|vii|viii|ix|x)\s*\)\s*/g,
    "($1)",
  );
const genericSubtype =
  /^(?:cyanotoxins?|phycotoxins?|mycotoxins?|metals?|heavy metals?|metalloids?|metals? and metalloids?|organic compounds?|inorganic compounds?|polymers?|polymer type|microplastics?|nanoplastics?|pesticides?|herbicides?|insecticides?|fungicides?|antibiotics?|pharmaceuticals?|금속|중금속|남조독소|고분자|미세플라스틱|나노플라스틱)$/i;
const uncertainSubtype =
  /\b(?:mixture|mixed|unspecified|unknown|various|salt|salts|compound|compounds|form|forms|type|types|nanoparticles?|microparticles?|particles?)\b|[;\n]|\b(?:or|and)\b|혼합|불명|미상|염류|화합물|종류|^(?:nitrate|nitrite|sulfate|sulphate|chloride|bromide|iodide|oxide|hydroxide|phosphate|acetate|carbonate|hydrate)$/i;

/** 추출된 subtype을 화학 형태 후보로 사용하되 범주·혼합물에서 특정 물질을 추측하지 않습니다. */
function chemicalQuery(toxicant, name) {
  const subtype =
    typeof toxicant.subtype === "string" ? toxicant.subtype.trim() : "";
  if (
    !usableName(subtype) ||
    nameKey(subtype) === nameKey(name) ||
    genericSubtype.test(subtype)
  )
    return { query: name, identity_basis: "reported_name" };
  if (uncertainSubtype.test(subtype) || subtype.length > 200)
    return {
      query: subtype,
      identity_basis: "reported_subtype",
      blocked: true,
    };
  return { query: subtype, identity_basis: "reported_subtype" };
}

export async function lookupChemical(toxicant, lookup, signal) {
  const reported = typeof toxicant.cas === "string" ? toxicant.cas.trim() : "";
  const paperCAS =
    validCas(reported) && toxicant.cas_source === "paper" ? reported : "";
  const name = typeof toxicant.name === "string" ? toxicant.name.trim() : "";
  const selected = paperCAS
    ? { query: paperCAS, identity_basis: "reported_cas" }
    : chemicalQuery(toxicant, name);
  const { query, identity_basis } = selected;
  const identity = {
    name,
    subtype:
      typeof toxicant.subtype === "string" ? toxicant.subtype.trim() : "",
    identity_query: query,
    identity_basis,
  };
  if (selected.blocked) {
    const reason =
      "세부 유형이 혼합물·범주 또는 불명확한 화학 형태여서 일반명으로 대체하거나 CAS를 추측하지 않습니다.";
    return {
      lookups: [statusRecord("PubChem", query, "ambiguous", reason)],
      casMapping: {
        ...identity,
        status: "check",
        match_status: "ambiguous",
        cas: "",
        candidates: [],
        source: "unresolved reported chemical form",
        fetched: today(),
        reason,
      },
    };
  }
  if (!paperCAS && !usableName(query))
    return {
      lookups: [
        statusRecord(
          "PubChem",
          query,
          "skipped",
          "원문 CAS 또는 조회 가능한 물질명이 없습니다.",
        ),
      ],
    };
  const property = await lookup(
    {
      provider: "PubChem",
      query,
      url: `${PUBCHEM}name/${encodeURIComponent(query)}/property/MolecularFormula,MolecularWeight,InChIKey,IUPACName/JSON`,
      transform(payload) {
        const rows = list(payload?.PropertyTable?.Properties);
        if (!rows.length) return { status: "notfound" };
        if (rows.length !== 1)
          return {
            status: "ambiguous",
            candidates: rows.slice(0, 20).map((row) => row.CID),
          };
        const row = rows[0];
        if (!Number.isSafeInteger(row.CID) || row.CID <= 0)
          throw new Error("invalid_pubchem_cid");
        const raw = Object.fromEntries(
          [
            "CID",
            "MolecularFormula",
            "MolecularWeight",
            "InChIKey",
            "IUPACName",
          ]
            .filter((key) => row[key] != null)
            .map((key) => [
              key,
              typeof row[key] === "string"
                ? textValue(row[key], 2000)
                : row[key],
            ]),
        );
        return { status: "ok", raw };
      },
    },
    signal,
  );
  const lookups = [property];
  let cas = paperCAS,
    casMapping;
  if (!paperCAS) {
    if (property.status !== "ok")
      return {
        lookups,
        casMapping: {
          status: property.status === "ambiguous" ? "check" : property.status,
          match_status: property.status,
          ...identity,
          cas: "",
          candidates: property.candidates || [],
          source: "PubChem",
          source_url: property.source_url,
          fetched: today(),
        },
      };
    // 이름 검색의 첫 CID를 그대로 채택하지 않고 정확한 동의어를 다시 확인합니다.
    const synonyms = await lookup(
      {
        provider: "PubChem synonyms",
        query,
        url: `${PUBCHEM}cid/${property.raw.CID}/synonyms/JSON`,
        transform(payload) {
          const info = list(payload?.InformationList?.Information).find(
            (row) => row.CID === property.raw.CID,
          );
          const terms = list(info?.Synonym);
          const exact = terms.some(
            (term) => chemicalNameKey(term) === chemicalNameKey(query),
          );
          const candidates = [
            ...new Set(terms.filter((term) => validCas(term))),
          ].slice(0, 30);
          return {
            status: exact
              ? candidates.length === 1
                ? "ok"
                : candidates.length
                  ? "ambiguous"
                  : "notfound"
              : "ambiguous",
            exact_name_match: exact,
            candidates,
            matched_name: exact ? query : "",
            cid: property.raw.CID,
            reason: !exact
              ? "동의어에서 물질명이 정확히 일치하지 않아 자동 연결하지 않습니다."
              : candidates.length !== 1
                ? "유일한 유효 CAS를 확인하지 못했습니다."
                : "정확한 물질명 동의어와 유일한 유효 CAS를 확인했습니다.",
          };
        },
      },
      signal,
    );
    lookups.push(synonyms);
    cas = synonyms.status === "ok" ? synonyms.candidates[0] : "";
    casMapping = {
      status: cas ? "confirmed" : "check",
      match_status: synonyms.status,
      ...identity,
      cas,
      candidates: synonyms.candidates || [],
      cid: property.raw.CID,
      source: "PubChem exact synonym",
      source_url: synonyms.source_url,
      fetched: today(),
      cas_source: "external_db",
      match_type: "exact synonym + unique valid CAS",
      reason: synonyms.reason,
      note: "외부 DB CAS입니다. 논문 미보고(NR)를 바꾸지 않습니다. 원문 세부 형태가 있으면 그 화학 형태를 식별하며 일반명·원소의 CAS로 대체하지 않습니다. 입자 크기·제형·혼합물 구성은 별도 검토해야 합니다.",
    };
  }
  if (!cas) return { lookups, casMapping };
  const data =
    property.status === "ok"
      ? {
          status: "ok",
          cid: property.raw.CID,
          formula: property.raw.MolecularFormula || "",
          mw: property.raw.MolecularWeight ?? "",
          inchikey: property.raw.InChIKey || "",
          iupac: property.raw.IUPACName || "",
          source: "PubChem PUG REST",
          source_url: property.source_url,
          fetched: property.fetched,
          match_type: paperCAS
            ? "reported CAS"
            : "exact synonym + unique valid CAS",
          cas_source: paperCAS ? "paper" : "external_db",
          ...identity,
          eu_status: "not_integrated",
          vendors_status: "not_integrated",
        }
      : {
          status: property.status,
          reason: property.reason || "",
          source_url: property.source_url,
          fetched: property.fetched,
        };
  return { cas, data, casMapping, lookups };
}

const sourceURL = (value) => {
  try {
    const url = new URL(String(value || ""));
    return ["http:", "https:"].includes(url.protocol) ? url.toString() : "";
  } catch {
    return "";
  }
};

/** ECHA 등을 출처로 하는 GHS 신고정보와 판매처 기탁정보를 법적 규제·재고와 구분합니다. */
export async function lookupChemicalAnnotations(cid, lookup, signal) {
  const ghs = await lookup(
    {
      provider: "PubChem GHS",
      query: String(cid),
      url: `https://pubchem.ncbi.nlm.nih.gov/rest/pug_view/data/compound/${cid}/JSON?heading=GHS%20Classification`,
      transform(payload) {
        if (!payload) return { status: "notfound", annotations: [] };
        const record = payload.Record;
        if (record?.RecordType !== "CID" || record.RecordNumber !== cid)
          throw new Error("pubchem_record_mismatch");
        const references = list(record.Reference)
          .slice(0, 50)
          .map((row) => ({
            number: row.ReferenceNumber,
            name: textValue(row.SourceName, 200),
            description: textValue(row.Description, 1500),
            url: sourceURL(row.URL),
            license_url: sourceURL(row.LicenseURL),
            license_note: textValue(row.LicenseNote, 3000),
          }));
        const annotations = [];
        function walk(sections, depth = 0) {
          if (depth > 8 || annotations.length >= 80) return;
          for (const section of list(sections)) {
            for (const info of list(section.Information)) {
              if (annotations.length >= 80) break;
              const ref = references.find(
                (row) => row.number === info.ReferenceNumber,
              );
              for (const value of list(info.Value?.StringWithMarkup).slice(
                0,
                20,
              )) {
                if (annotations.length >= 80) break;
                if (!String(value.String || "").trim()) continue;
                annotations.push({
                  name: textValue(info.Name || section.TOCHeading, 200),
                  text: textValue(value.String, 2500),
                  source: ref?.name || "",
                  source_url: ref?.url || "",
                  license_url: ref?.license_url || "",
                });
              }
            }
            walk(section.Section, depth + 1);
          }
        }
        walk(record.Section);
        return {
          status: annotations.length ? "ok" : "notfound",
          annotations,
          references,
          scope: "reported hazard classifications",
          note: "PubChem이 제공하는 출처별 GHS 주석입니다. ECHA C&L 신고정보는 EU 금지·허가·제한 여부 또는 조화분류 판정과 다릅니다. 출처와 이용조건을 함께 보존합니다.",
        };
      },
    },
    signal,
  );
  const vendors = await lookup(
    {
      provider: "PubChem vendors",
      query: String(cid),
      url: `https://pubchem.ncbi.nlm.nih.gov/rest/pug_view/categories/compound/${cid}/JSON`,
      maxBytes: 2 * 1024 * 1024,
      transform(payload) {
        if (!payload) return { status: "notfound", vendors: [] };
        const record = payload.SourceCategories;
        if (record?.RecordType !== "CID" || record.RecordNumber !== cid)
          throw new Error("pubchem_record_mismatch");
        const sources = list(record.Categories)
          .filter((row) => row.Category === "Chemical Vendors")
          .flatMap((row) => list(row.Sources));
        const unique = new Map();
        for (const row of sources) {
          const item = {
            name: textValue(row.SourceName, 200),
            url: sourceURL(row.SourceRecordURL || row.SourceURL),
            product_id: textValue(row.RegistryID, 200),
            sid: row.SID,
            source_url: sourceURL(row.SourceDetail),
          };
          unique.set(`${item.name}:${item.product_id}`, item);
        }
        return {
          status: sources.length ? "ok" : "notfound",
          vendors: [...unique.values()].slice(0, 50),
          total_count: unique.size,
          truncated: unique.size > 50,
          scope: "PubChem depositor product references",
          note: "PubChem 기탁 판매처 목록입니다. 판매 가능 여부·현재 재고·가격·순도·권장 구매처를 확인한 결과가 아닙니다.",
        };
      },
    },
    signal,
  );
  return {
    lookups: [ghs, vendors],
    data: {
      ghs,
      vendors: vendors.vendors || [],
      vendors_status: vendors.status,
      vendors_source_url: vendors.source_url,
      vendors_total_count: vendors.total_count ?? 0,
      vendors_note: vendors.note || vendors.reason || "",
    },
  };
}
