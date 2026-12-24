import { ApiError } from "./errors.mjs";
import { createLookup, nameKey, statusRecord } from "./external-http.mjs";
import {
  chemicalIdentityKey,
  lookupChemical,
  lookupChemicalAnnotations,
  usableName,
} from "./providers-chemistry.mjs";
import { lookupSpecies } from "./providers-biodiversity.mjs";
import { echaLookup } from "./providers-echa.mjs";
import {
  domesticConfiguration,
  lookupKeco,
  lookupKosha,
  lookupKosisCatalogue,
  lookupNotices,
} from "./providers-domestic.mjs";
export { validCas } from "./providers-chemistry.mjs";

/** 외부 참고자료는 별도 맵에 반환합니다. 추출된 논문 객체를 수정하거나 서버에 저장하지 않습니다. */
export function createEnricher(
  fetchImpl,
  { env = {}, spacingMs = 250, referenceLookup, euLookup = echaLookup } = {},
) {
  const lookup = createLookup(fetchImpl, { env, spacingMs });
  return async function enrich(input, signal = new AbortController().signal) {
    const toxicants = input?.toxicants ?? [],
      organisms = input?.organisms ?? [];
    if (
      !Array.isArray(toxicants) ||
      !Array.isArray(organisms) ||
      toxicants.length + organisms.length > 100 ||
      [...toxicants, ...organisms].some(
        (item) => !item || typeof item !== "object" || Array.isArray(item),
      )
    ) {
      throw new ApiError(
        400,
        "invalid_request",
        "물질·생물 목록은 합계 100개 이하의 배열이어야 합니다.",
      );
    }
    const output = {
      enrich: {},
      species: {},
      casmap: {},
      kosha: {},
      lookups: [],
      regulatory_sources: [],
      general_regulatory_sources: [],
      statistics_sources: [],
      providers: domesticConfiguration(env),
      unavailable: [
        "ECHA Candidate List automatic update",
        "Vendor live price and stock",
      ],
    };
    // 같은 일반명에 여러 형태가 있으면 구버전 이름 별칭을 만들지 않습니다.
    const identitiesByName = new Map();
    for (const toxicant of toxicants) {
      const name = nameKey(toxicant.name);
      if (!identitiesByName.has(name)) identitiesByName.set(name, new Set());
      identitiesByName.get(name).add(chemicalIdentityKey(toxicant));
    }
    const seenChemicals = new Set(),
      seenCAS = new Set();
    for (const toxicant of toxicants) {
      const identityKey = chemicalIdentityKey(toxicant);
      const key = `${identityKey}:${toxicant.cas_source === "paper" ? toxicant.cas : ""}`;
      if (seenChemicals.has(key)) continue;
      seenChemicals.add(key);
      const result = await lookupChemical(toxicant, lookup, signal);
      output.lookups.push(...result.lookups);
      if (result.casMapping) {
        output.casmap[identityKey] = result.casMapping;
        if (
          usableName(String(toxicant.name || "")) &&
          identitiesByName.get(nameKey(toxicant.name)).size === 1
        )
          output.casmap[nameKey(toxicant.name)] = result.casMapping;
      }
      if (!result.cas || seenCAS.has(result.cas)) continue;
      seenCAS.add(result.cas);
      output.enrich[result.cas] = result.data;
      const eu = await euLookup(result.cas, signal);
      Object.assign(output.enrich[result.cas], eu.data);
      output.lookups.push(...eu.lookups);
      if (result.data.status === "ok" && result.data.cid) {
        const annotation = await lookupChemicalAnnotations(
          result.data.cid,
          lookup,
          signal,
        );
        Object.assign(output.enrich[result.cas], annotation.data);
        output.lookups.push(...annotation.lookups);
      }
      const keco = await lookupKeco(result.cas, lookup, env, signal);
      output.lookups.push(keco);
      output.enrich[result.cas].keco = keco;
      const kosha = await lookupKosha(result.cas, lookup, env, signal);
      output.lookups.push(...kosha.lookups);
      output.kosha[result.cas] = kosha.data;
    }
    // 입자 형태·용도에 따라 적용 범위가 달라지는 조항은 특정 물질 규제 판정과 분리합니다.
    if (
      toxicants.some((item) =>
        /microplastic|nanoplastic|미세.*플라스틱|나노.*플라스틱/i.test(
          [
            item.name,
            item.category,
            item.subcategory,
            item.subtype,
            item.particle_size,
          ].join(" "),
        ),
      )
    ) {
      const rule = await euLookup.generalRule?.(78, signal);
      if (rule) {
        output.general_regulatory_sources.push(rule);
        output.lookups.push(rule);
      }
    }
    const seenNames = new Set();
    if (organisms.length) {
      const catalogue = await lookupKosisCatalogue(lookup, env, signal);
      output.statistics_sources.push(catalogue);
      output.lookups.push(catalogue);
    }
    for (const organism of organisms) {
      const name =
        typeof organism.scientific_name === "string"
          ? organism.scientific_name.trim()
          : "";
      const key = nameKey(name);
      if (seenNames.has(key)) continue;
      seenNames.add(key);
      if (
        !/^[A-Za-z][A-Za-z .()'-]{2,150}$/.test(name) ||
        /^(NR|NA)$/i.test(name)
      ) {
        output.lookups.push(
          statusRecord(
            "WoRMS",
            name,
            "skipped",
            "조회 가능한 학명이 없습니다.",
          ),
        );
        continue;
      }
      const result = await lookupSpecies(name, lookup, env, signal);
      output.species[key] = result.data;
      output.lookups.push(...result.lookups);
      output.species[key].kosis.catalogue = output.statistics_sources[0];
      if (referenceLookup) {
        // 구학명은 WoRMS가 확인한 유효명에 한해서만 공식 참조자료와 다시 대조합니다.
        const reference = await referenceLookup(name, signal, {
          acceptedName: result.data.accepted_scientific_name,
          acceptedNameEvidence: result.lookups.find(
            (record) => record.provider === "WoRMS",
          ),
        });
        Object.assign(output.species[key], reference.data || {});
        output.species[key].sources = [
          ...new Set([
            ...(output.species[key].sources || []),
            ...(reference.lookups || [])
              .map((record) => record.source_url)
              .filter(Boolean),
          ]),
        ];
        output.lookups.push(...(reference.lookups || []));
      }
    }
    if (toxicants.length) {
      output.regulatory_sources = await lookupNotices(lookup, env, signal);
      output.lookups.push(...output.regulatory_sources);
    }
    return output;
  };
}
