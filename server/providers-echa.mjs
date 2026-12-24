import { readFile } from "node:fs/promises";
import { gunzip } from "node:zlib";
import { promisify } from "node:util";
import { validCas } from "./providers-chemistry.mjs";
import { statusRecord } from "./external-http.mjs";

const unzip = promisify(gunzip);
const DEFAULT_DIRECTORY = new URL("./data/echa/", import.meta.url);
const SOURCES = Object.freeze([
  ["reach_annex_xiv", "EU REACH Annex XIV", "reach"],
  ["reach_annex_xvii", "EU REACH Annex XVII", "reach"],
  ["clp_annex_vi", "EU CLP Annex VI harmonised classification", "clp"],
]);
export const ECHA_CANDIDATE_SOURCE =
  "https://echa.europa.eu/candidate-list-table";

/** 날짜가 명시된 EU 법령 참조자료이며 PubChem GHS 신고정보와 별도로 반환합니다. */
export function createEchaLookup({ directory = DEFAULT_DIRECTORY } = {}) {
  let loading;
  const file = (name) =>
    directory instanceof URL
      ? new URL(name, directory)
      : `${directory}/${name}`;
  async function load() {
    loading ||= Promise.all([
      readFile(file("manifest.json"), "utf8").then(JSON.parse),
      readFile(file("eu-regulatory.json.gz"))
        .then((bytes) => unzip(bytes, { maxOutputLength: 32 * 1024 * 1024 }))
        .then((bytes) => JSON.parse(bytes.toString("utf8"))),
    ])
      .then(([manifest, snapshot]) => {
        if (
          manifest.schema_version !== 1 ||
          !Array.isArray(snapshot.records) ||
          !snapshot.index ||
          snapshot.records.length !== manifest.records
        )
          throw new Error("invalid_eu_snapshot");
        return { manifest, snapshot };
      })
      .catch((error) => {
        loading = undefined;
        throw error;
      });
    return loading;
  }
  const candidateStatus = (query) =>
    statusRecord(
      "ECHA Candidate List",
      query,
      "manual_check_required",
      "공식 Candidate List와 SCIP CSV 제공은 확인했으나 사이트 접근 제한과 데이터베이스 재사용 조건 때문에 자동 복제하지 않았습니다. CAS·그룹·수화물 범위를 공식 목록에서 확인해야 합니다.",
      {
        source_url: ECHA_CANDIDATE_SOURCE,
        source_type: "official_source_link",
        availability:
          "official_download_exists_access_and_reuse_review_required",
        checked_at: "2026-12-24",
        is_regulatory_decision: false,
      },
    );
  async function lookup(cas, signal) {
    signal?.throwIfAborted();
    const query = String(cas || "").trim();
    if (!validCas(query))
      return {
        data: {},
        lookups: [
          statusRecord(
            "EU REACH/CLP",
            query,
            "skipped",
            "형식과 검사 숫자가 유효한 CAS로만 정확한 식별자 열을 조회합니다.",
          ),
        ],
      };
    try {
      const { manifest, snapshot } = await load();
      signal?.throwIfAborted();
      const matches = (snapshot.index[query] || [])
        .map((i) => snapshot.records[i])
        .filter((row) => row?.cas_numbers?.includes(query));
      const lookups = [];
      const regulatory = {
        status: matches.length ? "ok" : "notfound",
        source_type: "official_consolidated_law_snapshot",
        snapshot_generated: manifest.generated_at,
        coverage: manifest.coverage,
        freshness: manifest.freshness,
        date_semantics: manifest.date_semantics,
        attribution: manifest.attribution,
        license_url: manifest.license_url,
        is_regulatory_decision: false,
        requires_manual_review: true,
        lists: {},
      };
      for (const [key, provider, source] of SOURCES) {
        const records = matches.filter((row) => row.list === key);
        const sourceInfo = manifest.sources[source];
        const record = statusRecord(
          provider,
          query,
          records.length ? "ok" : "notfound",
          records.length
            ? "명시된 CAS가 정확히 일치하는 법령 참조 항목입니다. 농도·용도·형태·예외·시행일을 확인해야 하며 규제 적용을 자동 판정하지 않습니다."
            : "이 날짜의 명시적 CAS 인덱스에서 찾지 못했습니다. 그룹 항목·다른 식별자·변경 법령 때문에 규제 없음으로 해석할 수 없습니다.",
          {
            source_url: sourceInfo.source_url,
            source_type: "official_consolidated_law_snapshot",
            snapshot_version: sourceInfo.celex,
            consolidation_date: sourceInfo.consolidation_date,
            production_date: sourceInfo.production_date,
            formex_last_modification_date:
              sourceInfo.formex_last_modification_date,
            version_checked_at: sourceInfo.version_discovery?.checked_at,
            future_versions_excluded:
              sourceInfo.version_discovery?.future_versions_excluded || [],
            source_retrieved_at: sourceInfo.retrieved_at,
            snapshot_generated: manifest.generated_at,
            match_type: "exact explicit CAS",
            records: structuredClone(records),
            coverage: manifest.coverage,
            requires_manual_review: true,
            is_regulatory_decision: false,
            legal_authenticity:
              "Consolidation is informative; the Official Journal act and amendments are authoritative.",
          },
        );
        regulatory.lists[key] = record;
        lookups.push(record);
      }
      const candidate = candidateStatus(query);
      regulatory.candidate_list = candidate;
      lookups.push(candidate);
      return {
        data: { eu_regulatory: regulatory, eu_status: regulatory.status },
        lookups,
      };
    } catch (error) {
      if (signal?.aborted) throw error;
      return {
        data: {},
        lookups: [
          statusRecord(
            "EU REACH/CLP",
            query,
            "error",
            "법령 참조 스냅샷을 읽지 못했습니다. 조회 실패는 규제 없음이 아닙니다.",
          ),
          candidateStatus(query),
        ],
      };
    }
  }
  /** 미세플라스틱처럼 CAS로 범위를 판정할 수 없는 조항의 일반 조건 전체입니다. */
  lookup.generalRule = async (entry, signal) => {
    signal?.throwIfAborted();
    if (!/^\d{1,3}$/.test(String(entry)))
      return statusRecord(
        "EU REACH Annex XVII",
        String(entry),
        "skipped",
        "유효한 조항 번호가 필요합니다.",
      );
    const { manifest, snapshot } = await load();
    signal?.throwIfAborted();
    const rule = snapshot.general_rules?.[String(entry)];
    return statusRecord(
      "EU REACH Annex XVII",
      `Entry ${entry}`,
      rule ? "ok" : "notfound",
      "조항의 일반 참고정보이며 특정 물질·제품에 적용되는지 판정한 결과가 아닙니다.",
      {
        source_url: manifest.sources.reach.source_url,
        snapshot_version: manifest.sources.reach.celex,
        source_type: "official_consolidated_law_snapshot",
        applicability: "not_assessed",
        requires_manual_review: true,
        rule: rule ? structuredClone(rule) : null,
      },
    );
  };
  return lookup;
}

export const echaLookup = createEchaLookup();
