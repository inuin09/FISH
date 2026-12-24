import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { gunzip } from "node:zlib";
import { promisify } from "node:util";
import { nameKey, statusRecord } from "./external-http.mjs";
import {
  createReferenceVersionChecker,
  compareReferenceVersions,
} from "./reference-versions.mjs";

const unzip = promisify(gunzip);
const DEFAULT_DIRECTORY = new URL("./data/reference/", import.meta.url);

/** 공식 원본에서 재생성한 공개 참조 인덱스. 논문·사용자 결과를 저장하지 않습니다. */
export function createReferenceLookup({
  directory = DEFAULT_DIRECTORY,
  cacheLimit = 2,
  versionChecker = null,
} = {}) {
  const cache = new Map();
  let manifestPromise;
  const resource = (filename) =>
    directory instanceof URL
      ? new URL(filename, directory)
      : `${directory}/${filename}`;
  const manifest = () =>
    (manifestPromise ||= readFile(resource("manifest.json"), "utf8")
      .then(JSON.parse)
      .catch((error) => {
        manifestPromise = undefined;
        throw error;
      }));
  async function bucket(name) {
    const shard = createHash("sha256").update(name).digest("hex")[0];
    if (cache.has(shard)) {
      const value = cache.get(shard);
      cache.delete(shard);
      cache.set(shard, value);
      return value;
    }
    const promise = readFile(resource(`references-${shard}.json.gz`))
      .then((bytes) => unzip(bytes, { maxOutputLength: 16 * 1024 * 1024 }))
      .then((bytes) => JSON.parse(bytes.toString("utf8")))
      .catch((error) => {
        cache.delete(shard);
        throw error;
      });
    cache.set(shard, promise);
    while (cache.size > Math.max(1, cacheLimit))
      cache.delete(cache.keys().next().value);
    return promise;
  }
  return async function referenceLookup(name, signal, options = {}) {
    signal?.throwIfAborted();
    const key = nameKey(name),
      lookups = [],
      data = {};
    if (
      !/^[a-z][a-z-]+ [a-z][a-z-]+(?: [a-z][a-z-]+)?$/.test(key) ||
      /\b(?:spp?|cf|aff|nei)\b/.test(key)
    ) {
      return {
        data,
        lookups: [
          statusRecord(
            "FishBase/SeaLifeBase",
            name,
            "skipped",
            "종이 확정된 전체 학명만 조회합니다.",
          ),
          statusRecord(
            "FAO ASFIS/FishStat",
            name,
            "skipped",
            "미확정 종을 생산량 통계에 추측 연결하지 않습니다.",
          ),
        ],
      };
    }
    try {
      const [meta, records, latest] = await Promise.all([
        manifest(),
        bucket(key),
        versionChecker?.(),
      ]);
      signal?.throwIfAborted();
      const record = records[key] || {};
      const acceptedKey = nameKey(options?.acceptedName);
      const evidence = options?.acceptedNameEvidence;
      // 원명에 대한 WoRMS의 정확 일치 응답으로 확인된 유효명만 사용합니다. 일반 이명 추측은 하지 않습니다.
      const verifiedAccepted =
        acceptedKey &&
        acceptedKey !== key &&
        /^[a-z][a-z-]+ [a-z][a-z-]+(?: [a-z][a-z-]+)?$/.test(acceptedKey) &&
        evidence?.provider === "WoRMS" &&
        evidence.status === "ok" &&
        nameKey(evidence.raw?.scientificname) === key &&
        nameKey(evidence.raw?.valid_name) === acceptedKey &&
        Number.isSafeInteger(Number(evidence.raw?.valid_AphiaID)) &&
        Number(evidence.raw.valid_AphiaID) > 0 &&
        /^https:\/\/www\.marinespecies\.org\/rest\//.test(
          evidence.source_url || "",
        );
      let acceptedRecord;
      for (const [field, provider] of [
        ["fishbase", "FishBase/SeaLifeBase"],
        ["fao", "FAO ASFIS/FishStat"],
      ]) {
        let matches = record[field] || [];
        let matchedName = name,
          mapping = null;
        if (!matches.length && verifiedAccepted) {
          acceptedRecord ||= (await bucket(acceptedKey))[acceptedKey] || {};
          signal?.throwIfAborted();
          matches = acceptedRecord[field] || [];
          matchedName = evidence.raw.valid_name;
          mapping = {
            provider: "WoRMS",
            scientific_name_reported: name,
            accepted_scientific_name: matchedName,
            aphia_id: Number(evidence.raw.valid_AphiaID),
            source_url: evidence.source_url,
            match_type: "exact original name to verified accepted name",
          };
        }
        const freshness = latest
          ? compareReferenceVersions(
              meta,
              latest,
              field,
              matches.length === 1 ? matches[0].db : undefined,
            )
          : null;
        const source =
          field === "fishbase"
            ? "https://docs.ropensci.org/rfishbase/"
            : "https://www.fao.org/fishery/en/collection/asfis";
        const info = {
          source_url: source,
          source_type: "official_source_snapshot",
          snapshot_generated: meta.generated_at,
          snapshot_version:
            field === "fishbase"
              ? matches.length === 1 && matches[0].db === "SeaLifeBase"
                ? meta.sealifebase_version || meta.fishbase_version
                : meta.fishbase_version
              : meta.fao_version,
          exact_match: true,
          scientific_name_reported: name,
          matched_scientific_name: matchedName,
          match_method: mapping
            ? "verified_accepted_name_exact"
            : "original_name_exact",
          ...(mapping ? { taxonomic_mapping: mapping } : {}),
          ...(freshness ? { freshness } : {}),
        };
        if (matches.length === 1) {
          data[field] = structuredClone(matches[0]);
          data[field].snapshot_generated = meta.generated_at;
          data[field].source_type = "official_source_snapshot";
          data[field].status = "ok";
          data[field].scientific_name_reported = name;
          data[field].matched_scientific_name = matchedName;
          data[field].match_method = info.match_method;
          if (mapping) {
            data[field].taxonomic_mapping = mapping;
            data[field].match = "WoRMS로 확인한 유효 학명 정확 일치";
            data[field].note = [
              data[field].note,
              `논문 학명 ${name} → WoRMS 유효 학명 ${matchedName}로 정확 연결했습니다.`,
            ]
              .filter(Boolean)
              .join(" ");
          }
          if (freshness) {
            data[field].freshness = freshness;
            data[field].note = [data[field].note, freshness.note]
              .filter(Boolean)
              .join(" ");
          }
          const result = statusRecord(
            provider,
            name,
            "ok",
            (field === "fishbase"
              ? "공식 공개 원본의 정확한 학명 일치; 논문의 사육 조건과 구분해야 하는 종 일반 정보입니다."
              : "정확한 ASFIS 종 코드에 연결했습니다. 생산량 없음·미보고는 0이 아닙니다.") +
              (freshness ? " " + freshness.note : ""),
            info,
          );
          result.source_url = data[field].url || source;
          lookups.push(result);
        } else {
          const status = matches.length ? "ambiguous" : "notfound";
          lookups.push(
            statusRecord(
              provider,
              name,
              status,
              matches.length
                ? "동일 학명에 복수 기록이 있어 자동 선택하지 않았습니다."
                : "현재 공식 원본 스냅샷에 정확히 일치하는 학명이 없습니다. 이명·속 단위로 추측 연결하지 않습니다.",
              {
                ...info,
                exact_match: false,
                candidates: matches.map((row) => ({
                  db: row.db,
                  scientific_name: row.scientific_name || row.asfis_name,
                  id: row.spec_code || row.asfis_code,
                })),
              },
            ),
          );
        }
      }
    } catch (error) {
      if (signal?.aborted) throw error;
      lookups.push(
        statusRecord(
          "FishBase/SeaLifeBase",
          name,
          "error",
          "공개 참조 스냅샷을 읽지 못했습니다.",
        ),
        statusRecord(
          "FAO ASFIS/FishStat",
          name,
          "error",
          "공개 참조 스냅샷을 읽지 못했습니다.",
        ),
      );
    }
    return { data, lookups };
  };
}

export const referenceLookup = createReferenceLookup({
  versionChecker: createReferenceVersionChecker(),
});
