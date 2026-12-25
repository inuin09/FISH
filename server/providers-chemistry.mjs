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
  /^(?:cyanotoxins?|microcystins?|phycotoxins?|mycotoxins?|metals?|heavy metals?|metalloids?|metals? and metalloids?|organic compounds?|inorganic compounds?|polymers?|polymer type|microplastics?|nanoplastics?|pesticides?|herbicides?|insecticides?|fungicides?|antibiotics?|pharmaceuticals?|금속|중금속|남조독소|고분자|미세플라스틱|나노플라스틱)$/i;
const uncertainSubtype =
  /\b(?:mixture|mixed|unspecified|unknown|various|salt|salts|compound|compounds|form|forms|type|types|nanoparticles?|microparticles?|particles?)\b|[;\n]|\b(?:or|and)\b|혼합|불명|미상|염류|화합물|종류|^(?:nitrate|nitrite|sulfate|sulphate|chloride|bromide|iodide|oxide|hydroxide|phosphate|acetate|carbonate|hydrate)$/i;

// 부분 문자열이 아니라 전체 토큰을 비교합니다. LR/LA, 산화수, 수화물 및 α/β 등은 버리지 않습니다.
const chemicalTokens = (value) =>
  chemicalNameKey(value).match(/[\p{L}\p{N}]+/gu) || [];
const containsChemicalName = (longer, shorter) =>
  shorter.length > 0 &&
  longer.some((_, start) =>
    shorter.every((token, offset) => longer[start + offset] === token),
  );

/** 원문 이름을 보존하고, 두 필드의 관계가 명시적일 때만 더 구체적인 원문 형태를 선택합니다. */
function chemicalQuery(toxicant, name) {
  const subtype =
    typeof toxicant.subtype === "string" ? toxicant.subtype.trim() : "";
  // 맨 앞의 waterborne/water-borne은 노출 경로 설명입니다. 화학명 내부나 염·수화물·입자 표기는 제거하지 않습니다.
  const stripRoute = (value) =>
    value.replace(/^water(?:borne|-borne)\s+/i, "").trim();
  const routeName = stripRoute(name),
    routeSubtype = stripRoute(subtype);
  if (routeName !== name || routeSubtype !== subtype) {
    const selected = chemicalQuery(
      { ...toxicant, subtype: routeSubtype },
      routeName,
    );
    return {
      ...selected,
      identity_basis: `${selected.identity_basis}_route_descriptor_removed`,
      identity_note: [
        "이름 앞의 waterborne/water-borne 노출 경로 표현만 분리했습니다. 원문 이름과 세부 유형을 보존하고, 남은 화학명 관계 및 정확한 PubChem 동의어·CAS 조건을 그대로 적용합니다.",
        selected.identity_note,
      ]
        .filter(Boolean)
        .join(" "),
    };
  }
  // 강화 효모와 상업 혼합물의 셀레늄 성분을 제품 전체의 단일 CAS로 대체하지 않습니다.
  if (
    /\b(?:(?:se|selenium)[-\s]+enriched|seleni[sz]ed)\s+yeast\b|\bselsaf\b/i.test(
      `${name} ${subtype}`,
    )
  )
    return {
      query: name || subtype,
      identity_basis: "reported_name",
      blocked: true,
      reason_code: "ambiguous_form",
      reason:
        "셀레늄 강화 효모 또는 상업 혼합 제품은 단일 화학물질로 식별하지 않습니다. 구성 성분이나 원소의 CAS를 제품 전체에 대신 부여하지 않습니다.",
    };
  // Se 공급원의 분류 설명 전체가 일치하는 경우만 허용합니다. 'source' 단어를 임의로 삭제하지 않습니다.
  if (
    /^(?:inorganic|organic)\s+(?:se|selenium)\s+sources?$/i.test(subtype) &&
    /\bselen(?:ite|ate|ide|ium|o[\p{L}\p{N}-]+)\b/iu.test(name)
  )
    return {
      query: name,
      identity_basis: "reported_name_with_class_descriptor",
      identity_note:
        "세부 유형은 organic/inorganic Se source라는 공급원 분류 설명입니다. 원문에 명시된 셀레늄 화합물 이름 자체를 정확한 PubChem 동의어와 유일한 유효 CAS로 별도 확인하며, source가 붙은 임의의 화학명이나 혼합 제품을 축약하지 않습니다.",
    };
  // 명명된 microcystin 변이체의 이름을 반복한 분류 표현만 제거합니다.
  // 일반적인 'X의 유사체/유도체'나 염·수화물을 원래 물질로 바꾸는 규칙은 아닙니다.
  if (
    /^microcystin-[a-z]{2,4}$/i.test(name) &&
    ["analogue", "analog", "congener"].some(
      (label) => nameKey(subtype) === `${nameKey(name)} ${label}`,
    )
  )
    return {
      query: name,
      identity_basis: "reported_name_with_class_descriptor",
      identity_note:
        "명명된 microcystin 변이체 이름을 그대로 반복한 analogue/congener 분류 표현입니다. 원문 물질명 자체를 정확한 PubChem 동의어로 별도 확인합니다.",
    };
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
  if (!usableName(name) || genericSubtype.test(name))
    return { query: subtype, identity_basis: "reported_subtype" };
  const nameTokens = chemicalTokens(name),
    subtypeTokens = chemicalTokens(subtype);
  if (containsChemicalName(nameTokens, subtypeTokens))
    return {
      query: name,
      identity_basis: "reported_name",
      identity_note:
        "세부 유형이 원문 물질명보다 짧거나 같은 화학명 토큰을 담고 있어 원문 이름을 그대로 조회합니다. 변이체·염·수화물 식별 부분을 제거하지 않습니다.",
    };
  if (containsChemicalName(subtypeTokens, nameTokens))
    return {
      query: subtype,
      identity_basis: "reported_subtype",
      identity_note:
        "세부 유형에 원문 물질명의 전체 토큰과 추가 형태가 명시되어 있습니다. 더 구체적인 원문 문자열을 그대로 조회하며 CAS는 그 이름의 정확한 동의어로 별도 확인합니다.",
    };
  return {
    query: name,
    identity_basis: "reported_name",
    blocked: true,
    reason_code: "conflicting_reported_names",
    reason:
      "원문 물질명과 세부 유형의 동일성·구체성 관계가 명확하지 않습니다. 다른 변이체·염·동의어라고 추측하거나 이름을 축약해 CAS를 확정하지 않습니다.",
  };
}

const MAX_COMPOUND_CANDIDATES = 5;
const MAX_CAS_PER_COMPOUND = 200;
const compoundURL = (cid) => `https://pubchem.ncbi.nlm.nih.gov/compound/${cid}`;
const lookupErrorFields = (record) =>
  Object.fromEntries(
    ["http_status", "provider_code"]
      .filter((key) => record[key] != null)
      .map((key) => [key, record[key]]),
  );

function compoundProperties(row) {
  if (!Number.isSafeInteger(row?.CID) || row.CID <= 0)
    throw new Error("invalid_pubchem_cid");
  return Object.fromEntries(
    ["CID", "MolecularFormula", "MolecularWeight", "InChIKey", "IUPACName"]
      .filter((key) => row[key] != null)
      .map((key) => [
        key,
        typeof row[key] === "string" ? textValue(row[key], 2000) : row[key],
      ]),
  );
}

/** CID 응답을 캐시하되 검색어별 이름 일치 판단은 캐시 밖에서 수행합니다. */
async function compoundSynonyms(row, query, lookup, signal) {
  const response = await lookup(
    {
      provider: "PubChem synonyms",
      query: String(row.CID),
      url: `${PUBCHEM}cid/${row.CID}/synonyms/JSON`,
      transform(payload) {
        if (!payload) return { status: "notfound" };
        const infos = list(payload?.InformationList?.Information);
        const info = infos.find((item) => item.CID === row.CID);
        if (!info) {
          if (!infos.length && payload?.InformationList)
            return { status: "notfound" };
          throw new Error("pubchem_synonym_cid_mismatch");
        }
        const terms = list(info.Synonym).filter(
          (term) => typeof term === "string",
        );
        // 문자열로 내부 캐시에 보관해 공통 배열 제한(200개) 때문에 이름 일치나 총수가 바뀌지 않게 합니다.
        // 이 두 내부 필드는 외부 응답/조회 기록에는 포함하지 않습니다.
        return {
          status: "ok",
          _names:
            "\n" + [...new Set(terms.map(chemicalNameKey))].join("\n") + "\n",
          _cas: [...new Set(terms.filter(validCas))].join("\n"),
        };
      },
    },
    signal,
  );
  const { _names, _cas, ...record } = response;
  record.query = query;
  record.cid = row.CID;
  record.compound_url = compoundURL(row.CID);
  if (record.status === "error")
    return {
      record: { ...record, reason_code: "lookup_error" },
      allCandidates: [],
    };
  const allCandidates = _cas ? _cas.split("\n") : [];
  const exact =
    typeof _names === "string"
      ? _names.includes("\n" + chemicalNameKey(query) + "\n")
      : null;
  const reasonCode = !allCandidates.length
    ? "no_cas"
    : !exact
      ? "name_mismatch"
      : allCandidates.length > 1
        ? "multiple_cas"
        : "unique_cas";
  const reason = {
    no_cas:
      "해당 PubChem CID의 동의어에서 형식·검사숫자가 유효한 CAS 후보를 찾지 못했습니다.",
    name_mismatch:
      "CAS 후보는 있지만 조회한 물질명이 PubChem 동의어와 정확히 일치하지 않아 확정하지 않습니다.",
    multiple_cas: `해당 PubChem CID에서 유효한 CAS 후보 ${allCandidates.length}개를 찾았습니다. 후보를 모두 같은 물질의 확정 CAS로 취급하지 않습니다.`,
    unique_cas: "정확한 물질명 동의어와 유일한 유효 CAS를 확인했습니다.",
  }[reasonCode];
  return {
    allCandidates,
    record: {
      ...record,
      status:
        reasonCode === "unique_cas"
          ? "ok"
          : reasonCode === "no_cas"
            ? "notfound"
            : "ambiguous",
      reason_code: reasonCode,
      reason,
      exact_name_match: exact,
      matched_name: exact ? query : "",
      candidates: allCandidates.slice(0, MAX_CAS_PER_COMPOUND),
      candidate_count: allCandidates.length,
      candidates_truncated: allCandidates.length > MAX_CAS_PER_COMPOUND,
    },
  };
}

function candidateDetails(row, synonym) {
  const common = {
    cid: row.CID,
    name: synonym.matched_name || row.IUPACName || "",
    formula: row.MolecularFormula || "",
    molecular_weight: row.MolecularWeight ?? "",
    source_url: synonym.source_url,
    compound_url: compoundURL(row.CID),
    exact_name_match: synonym.exact_name_match ?? null,
    lookup_status: synonym.status,
    reason_code: synonym.reason_code,
    reason: synonym.reason,
    candidate_count: synonym.candidate_count ?? null,
    candidates_truncated: !!synonym.candidates_truncated,
    ...lookupErrorFields(synonym),
  };
  return (synonym.candidates?.length ? synonym.candidates : [""]).map(
    (cas) => ({ ...common, cas }),
  );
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
    ...(selected.identity_note
      ? { identity_note: selected.identity_note }
      : {}),
  };
  const emptyCandidates = {
    candidates: [],
    candidate_details: [],
    candidate_count: 0,
    candidates_truncated: false,
    compound_candidate_count: 0,
    compound_candidates_checked: 0,
    compound_candidates_truncated: false,
    candidate_count_is_lower_bound: false,
  };
  if (selected.blocked) {
    const reason =
      selected.reason ||
      "세부 유형이 혼합물·범주 또는 불명확한 화학 형태여서 일반명으로 대체하거나 CAS를 추측하지 않습니다.";
    const reasonCode = selected.reason_code || "ambiguous_form";
    return {
      lookups: [
        statusRecord("PubChem", query, "ambiguous", reason, {
          reason_code: reasonCode,
        }),
      ],
      casMapping: {
        ...identity,
        ...emptyCandidates,
        status: "check",
        match_status: "ambiguous",
        reason_code: reasonCode,
        cas: "",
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
          { reason_code: "identifier_missing" },
        ),
      ],
    };
  const property = await lookup(
    {
      provider: "PubChem",
      query,
      url: `${PUBCHEM}name/${encodeURIComponent(query)}/property/MolecularFormula,MolecularWeight,InChIKey,IUPACName/JSON`,
      transform(payload) {
        if (!payload)
          return {
            status: "notfound",
            reason_code: "notfound",
            reason:
              "조회한 물질명에 해당하는 PubChem 화합물을 찾지 못했습니다.",
          };
        if (
          !payload.PropertyTable ||
          !Array.isArray(payload.PropertyTable.Properties)
        )
          throw new Error("invalid_pubchem_properties");
        const rows = [
          ...new Map(
            payload.PropertyTable.Properties.map(compoundProperties).map(
              (row) => [row.CID, row],
            ),
          ).values(),
        ];
        if (!rows.length)
          return {
            status: "notfound",
            reason_code: "notfound",
            reason:
              "조회한 물질명에 해당하는 PubChem 화합물을 찾지 못했습니다.",
          };
        if (rows.length > 1)
          return {
            status: "ambiguous",
            reason_code: "multiple_compounds",
            reason: `PubChem 화합물 후보 CID ${rows.length}개를 찾았습니다. 하나로 자동 확정하지 않습니다.`,
            compound_candidates: rows.slice(0, MAX_COMPOUND_CANDIDATES),
            compound_candidate_count: rows.length,
            compound_candidates_truncated:
              rows.length > MAX_COMPOUND_CANDIDATES,
          };
        return { status: "ok", raw: rows[0] };
      },
    },
    signal,
  );
  const lookups = [property];
  let cas = paperCAS,
    casMapping;
  if (!paperCAS) {
    if (property.status !== "ok" && property.status !== "ambiguous") {
      return {
        lookups,
        casMapping: {
          ...identity,
          ...emptyCandidates,
          status: property.status,
          match_status: property.status,
          ...(property.status === "error"
            ? {
                candidate_count: null,
                candidate_count_is_lower_bound: true,
                candidate_collection_status: "error",
              }
            : {}),
          reason_code:
            property.status === "error" ? "lookup_error" : "notfound",
          reason:
            property.reason ||
            "조회한 물질명에 해당하는 PubChem 화합물을 찾지 못했습니다.",
          cas: "",
          source: "PubChem",
          source_url: property.source_url,
          fetched: property.fetched || today(),
          ...lookupErrorFields(property),
        },
      };
    }
    const multiple = property.status === "ambiguous";
    const rows = multiple ? property.compound_candidates : [property.raw];
    const candidates = new Set(),
      allCandidates = new Set(),
      details = [],
      synonymRecords = [];
    for (const row of rows) {
      const { record, allCandidates: found } = await compoundSynonyms(
        row,
        query,
        lookup,
        signal,
      );
      lookups.push(record);
      synonymRecords.push(record);
      for (const value of found) allCandidates.add(value);
      for (const value of record.candidates || []) candidates.add(value);
      details.push(...candidateDetails(row, record));
    }
    const synonym = synonymRecords[0];
    const partialError = synonymRecords.some(
      (record) => record.status === "error",
    );
    // 다른 CID의 조회가 실패하거나 CAS가 없어도 복수 화합물을 단일 물질로 확정하지 않습니다.
    cas = !multiple && synonym.status === "ok" ? synonym.candidates[0] : "";
    casMapping = {
      ...identity,
      status: cas
        ? "confirmed"
        : multiple || synonym.status === "ambiguous"
          ? "check"
          : synonym.status,
      match_status: multiple ? "ambiguous" : synonym.status,
      reason_code: multiple ? "multiple_compounds" : synonym.reason_code,
      reason: multiple
        ? property.reason +
          (partialError
            ? " 일부 후보의 추가 CAS 조회에서 오류가 발생했습니다."
            : "")
        : synonym.reason,
      cas,
      candidates: [...candidates],
      candidate_details: details,
      candidate_count: !multiple && partialError ? null : allCandidates.size,
      candidate_count_scope: "checked_compounds",
      candidate_count_is_lower_bound:
        !!property.compound_candidates_truncated || partialError,
      candidates_truncated: candidates.size < allCandidates.size,
      compound_candidate_count: multiple
        ? property.compound_candidate_count
        : 1,
      compound_candidates_checked: rows.length,
      compound_candidates_truncated: !!property.compound_candidates_truncated,
      candidate_collection_status: partialError
        ? "partial_error"
        : property.compound_candidates_truncated ||
            candidates.size < allCandidates.size
          ? "limited"
          : "complete",
      ...(multiple
        ? {}
        : { cid: property.raw.CID, ...lookupErrorFields(synonym) }),
      source: "PubChem name and synonym records",
      source_url: multiple ? property.source_url : synonym.source_url,
      property_source_url: property.source_url,
      fetched: today(),
      cas_source: "external_db",
      match_type: cas
        ? "exact synonym + unique valid CAS"
        : "unconfirmed PubChem candidates",
      note:
        (cas
          ? "정확한 이름과 유일한 유효 CAS로 확인한 외부 DB 식별정보이며 논문 미보고(NR)를 바꾸지 않습니다. "
          : "확정하지 않은 외부 DB 후보이며 논문 미보고(NR)를 바꾸지 않습니다. ") +
        "CID는 PubChem 화합물 식별자이며 CAS 번호가 아닙니다. 염·수화물·이성질체·입자 형태를 하나로 합치지 않습니다. 복수 또는 이름 불일치 후보로 후속 규제 DB를 자동 조회하지 않습니다.",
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
          reason_code:
            property.status === "error" ? "lookup_error" : property.reason_code,
          source_url: property.source_url,
          fetched: property.fetched,
          ...(property.compound_candidates
            ? {
                compound_candidates: property.compound_candidates,
                compound_candidate_count: property.compound_candidate_count,
                compound_candidates_truncated:
                  property.compound_candidates_truncated,
              }
            : {}),
          ...lookupErrorFields(property),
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
