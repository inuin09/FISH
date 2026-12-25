import {
  decodeXML,
  endpoint,
  list,
  nameKey,
  textValue,
} from "./external-http.mjs";

const WIKI_API = "https://en.wikipedia.org/w/api.php";
const DATA_API = "https://www.wikidata.org/w/api.php";
const COMMONS_API = "https://commons.wikimedia.org/w/api.php";
const plain = (value, limit = 600) =>
  textValue(
    decodeXML(
      String(value || "")
        .replace(
          /<span\b[^>]*\bstyle=["'][^"']*display\s*:\s*none[^"']*["'][^>]*>[\s\S]*?<\/span>/gi,
          "",
        )
        .replace(/<[^>]*>/g, " "),
    )
      .replace(/\s+/g, " ")
      .trim(),
    limit,
  );
const fileKey = (value) =>
  String(value || "")
    .replace(/^File:/i, "")
    .replaceAll("_", " ")
    .trim();
const imageURL = (value) => {
  try {
    const url = new URL(value);
    return url.protocol === "https:" &&
      ["upload.wikimedia.org", "thumb.wikimedia.org"].includes(url.hostname)
      ? url.toString()
      : "";
  } catch {
    return "";
  }
};
function assertWikiResponse(payload) {
  if (payload?.error) {
    const error = new Error("provider_error");
    error.providerCode = /^[\w-]{1,30}$/.test(payload.error.code || "")
      ? payload.error.code
      : "wikimedia_error";
    throw error;
  }
}
const claimValues = (entity, property) =>
  list(entity?.claims?.[property])
    .filter(
      (row) => row.rank !== "deprecated" && row.mainsnak?.snaktype === "value",
    )
    .sort(
      (a, b) => Number(b.rank === "preferred") - Number(a.rank === "preferred"),
    )
    .map((row) => row.mainsnak.datavalue?.value);

/** 위키 문서의 제목만으로 종을 연결하지 않습니다. Wikidata P225 학명을 먼저 대조합니다. */
export async function lookupWikimediaSpecies(name, lookup, signal) {
  const lookups = [],
    data = {};
  const page = await lookup(
    {
      provider: "Wikipedia species page",
      query: name,
      url: endpoint(WIKI_API, {
        action: "query",
        titles: name,
        redirects: 1,
        prop: "pageprops|pageimages",
        piprop: "name",
        pilicense: "free",
        format: "json",
        formatversion: 2,
      }),
      transform(payload) {
        assertWikiResponse(payload);
        if (!payload) return { status: "notfound" };
        const pages = list(payload.query?.pages).filter(
          (row) =>
            !row.missing &&
            row.ns === 0 &&
            /^Q\d+$/.test(row.pageprops?.wikibase_item || ""),
        );
        if (pages.length !== 1)
          return {
            status: pages.length ? "ambiguous" : "notfound",
            reason:
              "학명에 연결된 단일 Wikipedia/Wikidata 항목을 확인하지 못했습니다.",
          };
        const row = pages[0];
        return {
          status: "ok",
          entity_id: row.pageprops.wikibase_item,
          title: row.title,
          image_name: fileKey(row.pageimage),
          page_url: `https://en.wikipedia.org/wiki/${encodeURIComponent(row.title.replaceAll(" ", "_"))}`,
        };
      },
    },
    signal,
  );
  lookups.push(page);
  if (page.status !== "ok") return { data, lookups };
  const entityResult = await lookup(
    {
      provider: "Wikidata species identity",
      query: name,
      url: endpoint(DATA_API, {
        action: "wbgetentities",
        ids: page.entity_id,
        props: "claims|labels",
        languages: "ko",
        format: "json",
      }),
      transform(payload) {
        assertWikiResponse(payload);
        const entity = payload?.entities?.[page.entity_id];
        if (!entity || entity.missing !== undefined)
          return { status: "notfound" };
        const names = claimValues(entity, "P225").filter(
          (value) => typeof value === "string",
        );
        const rank = claimValues(entity, "P105").map((value) => value?.id);
        return {
          status: "ok",
          entity_id: page.entity_id,
          scientific_names: names,
          ranks: rank,
          korean_label:
            entity.labels?.ko?.language === "ko" &&
            /[가-힣]/.test(entity.labels.ko.value)
              ? textValue(entity.labels.ko.value, 150)
              : "",
          image_names: claimValues(entity, "P18")
            .filter((value) => typeof value === "string")
            .map(fileKey)
            .slice(0, 3),
          url: `https://www.wikidata.org/wiki/${page.entity_id}`,
        };
      },
    },
    signal,
  );
  // 같은 항목 URL이 캐시되어도 다른 검색 학명의 일치 판정을 재사용하지 않습니다.
  const identity = { ...entityResult, query: name };
  if (identity.status === "ok") {
    if (
      !identity.scientific_names.some(
        (value) => nameKey(value) === nameKey(name),
      )
    ) {
      identity.status = "ambiguous";
      identity.reason =
        "연결된 Wikidata P225 학명이 조회 학명과 정확히 일치하지 않아 사진·한국명을 사용하지 않았습니다.";
    } else if (identity.ranks.length && !identity.ranks.includes("Q7432")) {
      identity.status = "ambiguous";
      identity.reason =
        "Wikidata 항목이 종(species) 계급인지 확인하지 못했습니다.";
    } else {
      identity.matched_scientific_name = name;
      identity.match_type = "exact Wikidata P225 taxon name";
    }
  }
  lookups.push(identity);
  data.wikimedia = { status: identity.status, identity };
  if (identity.status !== "ok") return { data, lookups };
  if (identity.korean_label)
    data.korean_name = {
      name: identity.korean_label,
      source: "Wikidata 한국어 이름",
      source_url: identity.url,
      matched_scientific_name: name,
      match_type: identity.match_type,
      note: "정확한 학명에 연결된 외부 한국어 이름입니다. 논문 원문 common_name을 수정하지 않으며, 국내 기관의 공식 표준명 판정은 아닙니다.",
    };
  const files = [
    ...new Set([...identity.image_names, page.image_name].filter(Boolean)),
  ].slice(0, 4);
  if (!files.length) return { data, lookups };
  const photo = await lookup(
    {
      provider: "Wikimedia Commons representative image",
      query: name,
      url: endpoint(COMMONS_API, {
        action: "query",
        titles: files.map((file) => `File:${file}`).join("|"),
        prop: "imageinfo",
        iiprop: "url|size|mime|extmetadata",
        iiurlwidth: 800,
        iiextmetadatafilter:
          "Artist|Credit|LicenseShortName|LicenseUrl|UsageTerms|Copyrighted|ImageDescription|AttributionRequired",
        format: "json",
        formatversion: 2,
      }),
      transform(payload) {
        assertWikiResponse(payload);
        if (!payload) return { status: "notfound" };
        const pages = list(payload.query?.pages);
        // P18 대표 이미지를 먼저 사용하고, 없으면 같은 종 Wikipedia의 free 대표 이미지로 대체합니다.
        for (const file of files) {
          const row = pages.find((item) => fileKey(item.title) === file),
            info = row?.imageinfo?.[0];
          if (
            !info ||
            !/^image\/(?:jpeg|png|webp)$/.test(info.mime || "") ||
            info.width < 180 ||
            info.height < 60
          )
            continue;
          const meta = info.extmetadata || {},
            license = plain(meta.LicenseShortName?.value, 100),
            licenseURL = plain(meta.LicenseUrl?.value, 500);
          const cc =
            /^https?:\/\/creativecommons\.org\/(?:licenses\/(?:by|by-sa)\/[1-4]\.0|publicdomain\/(?:zero|mark)\/1\.0)\/?$/i.test(
              licenseURL,
            );
          const pd =
            /^public domain$/i.test(license) &&
            /^false$/i.test(plain(meta.Copyrighted?.value)) &&
            (!licenseURL ||
              /^https?:\/\/creativecommons\.org\/publicdomain\/(?:zero|mark)\/1\.0\/?$/i.test(
                licenseURL,
              ));
          const author = plain(meta.Artist?.value, 400);
          if ((!cc && !pd) || (!pd && !/\/zero\//.test(licenseURL) && !author))
            continue;
          const url = imageURL(info.thumburl) || imageURL(info.url);
          if (
            !url ||
            !/^https:\/\/commons\.wikimedia\.org\//.test(
              info.descriptionurl || "",
            )
          )
            continue;
          return {
            status: "ok",
            photo: {
              url,
              original_url: imageURL(info.url),
              author,
              credit: plain(meta.Credit?.value),
              license,
              license_url: licenseURL || info.descriptionurl,
              source: "Wikimedia Commons",
              page: info.descriptionurl,
              description: plain(meta.ImageDescription?.value),
              width: info.width,
              height: info.height,
              selected_file: file,
              note: "외부 자료의 대표 종 이미지입니다. 사진 또는 도해일 수 있으며 논문 시험 개체의 사진이 아닙니다. 이미지별 저작자·이용조건과 전체 구도를 보존합니다.",
            },
          };
        }
        return {
          status: "notfound",
          reason:
            "대표 이미지 후보에서 표시 가능한 이미지와 사진별 공개 이용조건을 함께 확인하지 못했습니다.",
        };
      },
    },
    signal,
  );
  photo.query = name;
  if (photo.photo)
    photo.photo = {
      ...photo.photo,
      selection_basis: identity.image_names.includes(photo.photo.selected_file)
        ? "Wikidata P18 대표 이미지 · 정확한 P225 학명 일치"
        : "Wikipedia free 대표 이미지 · Wikidata P225 학명 일치",
      identity_source_url: identity.url,
      matched_scientific_name: name,
    };
  lookups.push(photo);
  data.wikimedia.photo_lookup = photo;
  if (photo.photo) {
    data.photo = photo.photo;
    data.photo_lookup = photo;
  }
  return { data, lookups };
}
