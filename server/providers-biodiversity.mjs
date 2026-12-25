import {
  endpoint,
  list,
  nameKey,
  statusRecord,
  textValue,
  today,
} from "./external-http.mjs";
import { lookupKosis } from "./providers-domestic.mjs";
import { lookupWikimediaSpecies } from "./providers-wikimedia.mjs";

export async function lookupSpecies(name, lookup, env, signal) {
  const key = nameKey(name),
    lookups = [];
  const worms = await lookup(
    {
      provider: "WoRMS",
      query: name,
      url: endpoint(
        `https://www.marinespecies.org/rest/AphiaRecordsByName/${encodeURIComponent(name)}`,
        { like: false, marine_only: false },
      ),
      transform(payload) {
        const matches = list(payload).filter(
          (row) =>
            nameKey(row.scientificname) === key &&
            row.valid_name &&
            row.valid_AphiaID,
        );
        if (!matches.length) return { status: "notfound" };
        if (matches.length !== 1)
          return {
            status: "ambiguous",
            candidates: matches.slice(0, 20).map((row) => ({
              id: row.AphiaID,
              name: row.scientificname,
              authority: row.authority,
            })),
          };
        const fields = [
          "AphiaID",
          "valid_AphiaID",
          "scientificname",
          "valid_name",
          "authority",
          "valid_authority",
          "status",
          "kingdom",
          "phylum",
          "class",
          "order",
          "family",
          "genus",
          "isMarine",
          "isBrackish",
          "isFreshwater",
          "isTerrestrial",
        ];
        return {
          status: "ok",
          raw: Object.fromEntries(
            fields.map((field) => [field, matches[0][field] ?? null]),
          ),
        };
      },
    },
    signal,
  );
  lookups.push(worms);
  const w = worms.raw;
  const data = {
    status: worms.status,
    scientific_name_reported: name,
    accepted_scientific_name: w?.valid_name || "",
    taxonomic_match_status: w?.status || worms.status,
    taxonomic_match_type: "exact scientific name",
    sources: [worms.source_url],
    fetched: today(),
    unavailable: ["photos"],
  };
  if (worms.status === "ok")
    data.worms = {
      aphia_id: w.valid_AphiaID,
      matched_aphia_id: w.AphiaID,
      url: `https://www.marinespecies.org/aphia.php?p=taxdetails&id=${w.valid_AphiaID}`,
      authority: w.valid_authority || "",
      habitat: [
        ["isMarine", "marine"],
        ["isBrackish", "brackish"],
        ["isFreshwater", "freshwater"],
        ["isTerrestrial", "terrestrial"],
      ]
        .filter(([field]) => w[field] === 1)
        .map(([, label]) => label),
      taxonomy: Object.fromEntries(
        ["kingdom", "phylum", "class", "order", "family", "genus"].map(
          (field) => [field, w[field] || ""],
        ),
      ),
    };
  // WoRMS의 저자명을 동명이종 구별에 사용하되 두 DB의 유효 학명도 교차 확인합니다.
  const gbif = await lookup(
    {
      provider: "GBIF",
      query: name,
      url: endpoint("https://api.gbif.org/v2/species/match", {
        scientificName: w?.authority ? `${name} ${w.authority}` : name,
        strict: true,
        verbose: true,
      }),
      transform(payload) {
        const usage = payload?.usage,
          diagnostics = payload?.diagnostics,
          accepted = payload?.acceptedUsage || usage;
        if (!usage?.key || diagnostics?.matchType === "NONE")
          return { status: "notfound" };
        const exact =
          nameKey(usage.canonicalName) === key &&
          diagnostics?.matchType === "EXACT";
        const alternatives = list(diagnostics?.alternatives).filter(
          (row) =>
            nameKey(row.usage?.canonicalName) === key &&
            row.diagnostics?.matchType === "EXACT" &&
            Number(row.diagnostics?.confidence) >=
              Number(diagnostics.confidence) &&
            (row.acceptedUsage || row.usage)?.key !== accepted.key,
        );
        const authorityVerified =
          w?.authority &&
          nameKey(usage.authorship) === nameKey(w.authority) &&
          !alternatives.some(
            (row) => nameKey(row.usage?.authorship) === nameKey(w.authority),
          );
        const conflict =
          w?.valid_name &&
          nameKey(accepted.canonicalName) !== nameKey(w.valid_name);
        if (!exact || conflict || (alternatives.length && !authorityVerified))
          return {
            status: "ambiguous",
            reason: conflict
              ? "WoRMS와 GBIF의 유효 학명이 일치하지 않습니다."
              : "정확한 학명 일치 또는 동명이종 구분을 확인하지 못했습니다.",
            candidates: [usage, ...alternatives.map((row) => row.usage)]
              .slice(0, 10)
              .map((row) => ({
                id: row.key,
                name: row.canonicalName,
                authority: row.authorship,
              })),
          };
        return {
          status: "ok",
          taxon_key: accepted.key,
          scientific_name: usage.canonicalName,
          accepted_scientific_name: accepted.canonicalName,
          authority: usage.authorship || "",
          rank: usage.rank,
          match_type: "EXACT",
          confidence: diagnostics.confidence,
          crosscheck: w
            ? "WoRMS accepted name agrees"
            : "WoRMS unavailable; exact GBIF match",
          url: `https://www.gbif.org/species/${encodeURIComponent(accepted.key)}`,
        };
      },
    },
    signal,
  );
  lookups.push(gbif);
  data.gbif = gbif;
  data.sources.push(gbif.source_url);
  // 두 분류 DB 중 하나에서 정확히 확인한 유효 학명만 대표 종 자료에 사용합니다.
  if (worms.status === "ok" || gbif.status === "ok") {
    const wikimedia = await lookupWikimediaSpecies(
      w?.valid_name || gbif.accepted_scientific_name || name,
      lookup,
      signal,
    );
    Object.assign(data, wikimedia.data);
    lookups.push(...wikimedia.lookups);
    data.sources.push(
      ...wikimedia.lookups.map((row) => row.source_url).filter(Boolean),
    );
    if (data.photo)
      data.unavailable = data.unavailable.filter((item) => item !== "photos");
  }
  if (gbif.status === "ok") {
    if (worms.status !== "ok") {
      data.status = "ok";
      data.accepted_scientific_name = gbif.accepted_scientific_name;
      data.taxonomic_match_status = "GBIF exact match";
    }
    const occurrence = await lookup(
      {
        provider: "GBIF occurrences",
        query: name,
        url: endpoint("https://api.gbif.org/v1/occurrence/search", {
          taxonKey: gbif.taxon_key,
          limit: 0,
        }),
        transform(payload) {
          if (!Number.isSafeInteger(payload?.count) || payload.count < 0)
            throw new Error("invalid_count");
          return {
            status: "ok",
            records: payload.count,
            scope: "global published occurrence records",
            note: "분포 관측자료의 건수이며 개체수·생산량·실험 표본수가 아닙니다.",
          };
        },
      },
      signal,
    );
    lookups.push(occurrence);
    data.gbif.occurrence = occurrence;
    if (!data.photo) {
      const photo = await lookup(
        {
          provider: "GBIF photo",
          query: name,
          url: endpoint("https://api.gbif.org/v1/occurrence/search", {
            taxonKey: gbif.taxon_key,
            mediaType: "StillImage",
            license: "CC_BY_4_0",
            limit: 10,
          }),
          transform(payload) {
            if (!Array.isArray(payload?.results))
              throw new Error("invalid_gbif_media_response");
            const candidates = [];
            for (const record of payload.results) {
              // 상위 분류·근연종 사진과 출처 불명 라이선스 사진을 채택하지 않습니다.
              if (String(record.speciesKey) !== String(gbif.taxon_key))
                continue;
              for (const media of list(record.media)) {
                if (
                  media.type !== "StillImage" ||
                  !/^https:\/\//.test(media.identifier || "")
                )
                  continue;
                const license = String(media.license || "");
                if (
                  !/^https?:\/\/creativecommons\.org\/(licenses\/by\/4\.0|publicdomain\/zero\/1\.0)\//.test(
                    license,
                  )
                )
                  continue;
                const author = textValue(
                  media.creator || media.rightsHolder,
                  200,
                );
                if (!license.includes("/zero/") && !author) continue;
                const description = textValue(
                  media.title || media.description || record.occurrenceRemarks,
                  800,
                );
                const quality =
                  (/lateral|side view|full.body|whole fish|portrait/i.test(
                    description,
                  )
                    ? 10
                    : 0) -
                  (/holding|held by|fisherman|angler|person|people|dissect|histolog|otolith|x-ray/i.test(
                    description,
                  )
                    ? 20
                    : 0);
                candidates.push({
                  quality,
                  photo: {
                    url: media.identifier,
                    author,
                    license: license.includes("/zero/")
                      ? "CC0 1.0"
                      : "CC BY 4.0",
                    license_url: license,
                    source:
                      "GBIF · " +
                      textValue(
                        media.publisher ||
                          record.datasetName ||
                          "public occurrence",
                        150,
                      ),
                    page: `https://www.gbif.org/occurrence/${record.key}`,
                    note: "동일 종으로 등록된 공개 관측 사진입니다. 논문의 시험 개체 사진이 아닙니다.",
                    occurrence_key: record.key,
                    description,
                    selection_basis:
                      "GBIF 관측 사진 대체 · 동일 speciesKey · 사진별 공개 이용조건 · 메타데이터 선별",
                  },
                });
              }
            }
            candidates.sort((a, b) => b.quality - a.quality);
            if (candidates.length)
              return { status: "ok", photo: candidates[0].photo };
            return {
              status: "notfound",
              reason:
                "조회한 10건에서 정확한 종 식별자와 사진별 CC BY/CC0 이용조건을 함께 확인하지 못했습니다.",
            };
          },
        },
        signal,
      );
      lookups.push(photo);
      data.photo_lookup = photo;
      if (photo.photo) {
        data.photo = photo.photo;
        data.unavailable = data.unavailable.filter((item) => item !== "photos");
      }
    }
  }
  if (worms.status === "ok") {
    const obis = await lookup(
      {
        provider: "OBIS",
        query: name,
        url: endpoint("https://api.obis.org/v3/statistics", {
          taxonid: w.valid_AphiaID,
        }),
        transform(payload) {
          if (!Number.isSafeInteger(payload?.records) || payload.records < 0)
            throw new Error("invalid_count");
          return {
            status: "ok",
            records: payload.records,
            datasets: payload.datasets ?? null,
            year_range: list(payload.yearrange).slice(0, 2),
            aphia_id: w.valid_AphiaID,
            scope: "global OBIS occurrence records",
            note: "관측자료의 건수이며 개체수·생산량·위험도가 아닙니다. 0건은 생물의 부재를 뜻하지 않습니다.",
          };
        },
      },
      signal,
    );
    lookups.push(obis);
    data.obis = obis;
    data.sources.push(obis.source_url);
  } else {
    data.obis = statusRecord(
      "OBIS",
      name,
      "skipped",
      "일치하는 WoRMS AphiaID가 없어 자동 종 연결을 건너뛰었습니다.",
    );
    lookups.push(data.obis);
  }
  data.kosis = await lookupKosis(name, lookup, env, signal);
  lookups.push(data.kosis);
  return { data, lookups };
}
