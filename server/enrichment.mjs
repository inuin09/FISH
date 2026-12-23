import { ApiError } from "./errors.mjs";
import { setTimeout as delay } from "node:timers/promises";

const nameKey = (value) =>
  String(value || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
const date = () => new Date().toISOString().slice(0, 10);

/** CAS 형식/검사 숫자만 확인합니다. 물질과 CAS가 실제로 일치하는지는 원문 검토 대상입니다. */
export function validCas(value) {
  if (typeof value !== "string" || !/^\d{2,7}-\d{2}-\d$/.test(value))
    return false;
  const digits = value.replaceAll("-", "");
  let sum = 0;
  for (let i = 0; i < digits.length - 1; i++)
    sum += (digits.length - 1 - i) * Number(digits[i]);
  return sum % 10 === Number(digits.at(-1));
}

async function fetchJSON(url, fetchImpl, signal) {
  const response = await fetchImpl(url, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
  });
  if (response.status === 404 || response.status === 204) return null;
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

/** API 결과를 논문 추출값과 분리합니다. 제공되지 않은 규제·서식·생산량은 생성하지 않습니다. */
export function createEnricher(fetchImpl) {
  const cache = new Map();
  let nextLookupAt = 0;
  async function lookup(provider, query, url, signal, transform) {
    const key = `${provider}:${query}`;
    const prior = cache.get(key);
    if (prior && Date.now() - prior.time < 24 * 60 * 60 * 1000) {
      return { ...structuredClone(prior.record), cache_hit: true };
    }
    let record;
    try {
      // 여러 사용자가 조회해도 외부 공개 API를 초당 4회 이하로 호출합니다.
      const waitMs = Math.max(0, nextLookupAt - Date.now());
      nextLookupAt = Math.max(Date.now(), nextLookupAt) + 250;
      if (waitMs) await delay(waitMs, undefined, { signal });
      const payload = await fetchJSON(url, fetchImpl, signal);
      record = {
        provider,
        query,
        source_url: url,
        fetched: date(),
        fetched_at: new Date().toISOString(),
        ...transform(payload),
      };
    } catch (error) {
      if (signal.aborted) throw error;
      return {
        provider,
        query,
        source_url: url,
        fetched: date(),
        status: "error",
        error: "외부 API 응답을 받지 못했습니다.",
      };
    }
    if (cache.size >= 1000) cache.delete(cache.keys().next().value);
    cache.set(key, { time: Date.now(), record });
    return structuredClone(record);
  }
  return async function enrich(input, signal) {
    const toxicants = input?.toxicants ?? [];
    const organisms = input?.organisms ?? [];
    if (
      !Array.isArray(toxicants) ||
      !Array.isArray(organisms) ||
      toxicants.length + organisms.length > 100 ||
      toxicants.some((x) => !x || typeof x !== "object") ||
      organisms.some((x) => !x || typeof x !== "object")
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
      lookups: [],
      unavailable: [
        "KOSHA MSDS",
        "ECHA",
        "PubChem vendors",
        "FishBase/SeaLifeBase",
        "OBIS/GBIF",
        "FAO/KOSIS",
      ],
    };
    const seenCAS = new Set();
    for (const toxicant of toxicants) {
      const cas = typeof toxicant.cas === "string" ? toxicant.cas.trim() : "";
      if (!validCas(cas) || toxicant.cas_source !== "paper") {
        output.lookups.push({
          provider: "PubChem",
          query: cas || String(toxicant.name || ""),
          status: "skipped",
          reason: "논문에 보고된 유효한 CAS가 있어야 자동 조회합니다.",
        });
        continue;
      }
      if (seenCAS.has(cas)) continue;
      seenCAS.add(cas);
      const url = `https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/name/${encodeURIComponent(cas)}/property/MolecularFormula,MolecularWeight,InChIKey,IUPACName/JSON`;
      const record = await lookup("PubChem", cas, url, signal, (payload) => {
        const properties = payload?.PropertyTable?.Properties || [];
        if (!properties.length) return { status: "notfound" };
        if (properties.length !== 1)
          return {
            status: "ambiguous",
            candidates: properties.map((x) => x.CID),
          };
        const x = properties[0];
        return {
          status: "ok",
          raw: x,
          data: {
            status: "ok",
            cid: x.CID,
            formula: x.MolecularFormula || "",
            mw: x.MolecularWeight ?? "",
            inchikey: x.InChIKey || "",
            iupac: x.IUPACName || "",
            source: "PubChem PUG REST",
            source_url: url,
            fetched: date(),
            eu_status: "not_integrated",
            vendors_status: "not_integrated",
          },
        };
      });
      output.lookups.push(record);
      output.enrich[cas] = record.data || {
        status: record.status,
        fetched: record.fetched,
        source_url: url,
      };
    }
    const seenNames = new Set();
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
        output.lookups.push({
          provider: "WoRMS",
          query: name,
          status: "skipped",
          reason: "조회 가능한 학명이 없습니다.",
        });
        continue;
      }
      const url = `https://www.marinespecies.org/rest/AphiaRecordsByName/${encodeURIComponent(name)}?like=false&marine_only=false`;
      const record = await lookup("WoRMS", name, url, signal, (payload) => {
        const matches = (Array.isArray(payload) ? payload : []).filter(
          (x) =>
            nameKey(x.scientificname) === key &&
            x.valid_name &&
            x.valid_AphiaID,
        );
        if (!matches.length) return { status: "notfound" };
        if (matches.length !== 1)
          return {
            status: "ambiguous",
            candidates: matches.map((x) => ({
              id: x.AphiaID,
              name: x.scientificname,
            })),
          };
        const x = matches[0];
        const habitat = [
          ["isMarine", "marine"],
          ["isBrackish", "brackish"],
          ["isFreshwater", "freshwater"],
          ["isTerrestrial", "terrestrial"],
        ]
          .filter(([field]) => x[field] === 1)
          .map(([, label]) => label);
        return {
          status: "ok",
          raw: x,
          data: {
            status: "ok",
            scientific_name_reported: name,
            accepted_scientific_name: x.valid_name,
            taxonomic_match_status: x.status,
            taxonomic_match_type: "exact scientific name",
            worms: {
              aphia_id: x.valid_AphiaID,
              matched_aphia_id: x.AphiaID,
              url: `https://www.marinespecies.org/aphia.php?p=taxdetails&id=${x.valid_AphiaID}`,
              authority: x.valid_authority || "",
              habitat,
              taxonomy: Object.fromEntries(
                ["kingdom", "phylum", "class", "order", "family", "genus"].map(
                  (field) => [field, x[field] || ""],
                ),
              ),
            },
            sources: [url],
            fetched: date(),
            unavailable: [
              "FishBase/SeaLifeBase",
              "OBIS/GBIF",
              "FAO/KOSIS",
              "photos",
            ],
          },
        };
      });
      output.lookups.push(record);
      output.species[key] = record.data || {
        status: record.status,
        scientific_name_reported: name,
        accepted_scientific_name: "",
        taxonomic_match_status: record.status,
        taxonomic_match_type: "exact scientific name",
        sources: [url],
        fetched: record.fetched,
      };
    }
    return output;
  };
}
