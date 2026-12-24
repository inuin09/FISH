/** 대형 자료 대신 공식 목록과 ZIP 끝부분만 읽어 공개 최신판을 확인합니다. */
export const REFERENCE_ENDPOINTS = Object.freeze({
  fishbase:
    "https://s3.us-west-2.amazonaws.com/us-west-2.opendata.source.coop?list-type=2&prefix=cboettig/fishbase/fb/&delimiter=/",
  sealifebase:
    "https://s3.us-west-2.amazonaws.com/us-west-2.opendata.source.coop?list-type=2&prefix=cboettig/fishbase/slb/&delimiter=/",
  production: "https://www.fao.org/fishery/static/Data/",
  asfis: "https://www.fao.org/fishery/static/ASFIS/ASFIS_sp.zip",
});

function newest(versions) {
  if (!versions.length) throw new Error("version_not_found");
  return [...new Set(versions)]
    .sort((a, b) => {
      const aa = a.split(".").map(Number),
        bb = b.split(".").map(Number);
      for (let i = 0; i < Math.max(aa.length, bb.length); i++)
        if ((aa[i] || 0) !== (bb[i] || 0)) return (aa[i] || 0) - (bb[i] || 0);
      return 0;
    })
    .at(-1);
}

export function parseFishBaseVersion(xml, database) {
  if (
    !["fb", "slb"].includes(database) ||
    /<IsTruncated>\s*true\s*<\/IsTruncated>/i.test(xml)
  )
    throw new Error("incomplete_catalogue");
  return newest(
    [
      ...xml.matchAll(
        new RegExp(
          `<Prefix>cboettig/fishbase/${database}/v(\\d{2}\\.\\d{2})/</Prefix>`,
          "g",
        ),
      ),
    ].map((m) => m[1]),
  );
}

export function parseProductionVersion(html, category) {
  if (!["Capture", "Aquaculture"].includes(category))
    throw new Error("unknown_category");
  return newest(
    [
      ...html.matchAll(
        new RegExp(
          `href=["']${category}_(\\d{4}\\.\\d+\\.\\d+)\\.zip["']`,
          "gi",
        ),
      ),
    ].map((m) => m[1]),
  );
}

export function parseAsfisVersion(bytes) {
  return newest(
    [
      ...Buffer.from(bytes)
        .toString("latin1")
        .matchAll(/ASFIS_sp_(\d{4}(?:\.\d+)?)\.csv/g),
    ].map((m) => m[1]),
  );
}

export async function smallResponse(response, maxBytes = 128 * 1024) {
  if (Number(response.headers?.get?.("content-length")) > maxBytes) {
    await response.body?.cancel?.();
    throw new Error("metadata_too_large");
  }
  if (!response.body?.getReader) {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > maxBytes) throw new Error("metadata_too_large");
    return buffer;
  }
  const reader = response.body.getReader(),
    chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxBytes) {
        await reader.cancel();
        throw new Error("metadata_too_large");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks);
}

export function sourceFingerprint(response) {
  return {
    etag: response.headers.get("etag") || null,
    last_modified: response.headers.get("last-modified") || null,
  };
}

export async function discoverReferenceVersions(
  fetchImpl = fetch,
  { timeoutMs = 5000, now = Date.now } = {},
) {
  const checked_at = new Date(now()).toISOString();
  async function request(url, range = false) {
    const response = await fetchImpl(url, {
      headers: range
        ? { Range: "bytes=-16384" }
        : { Accept: "application/xml,text/html" },
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "error",
    });
    // Range를 무시한 서버의 2 MB ZIP을 Render로 내려받지 않습니다.
    if (!response.ok || (range && response.status !== 206)) {
      await response.body?.cancel?.();
      throw new Error(range ? "range_unavailable" : "catalogue_unavailable");
    }
    return {
      bytes: await smallResponse(response, range ? 64 * 1024 : 128 * 1024),
      fingerprint: sourceFingerprint(response),
    };
  }
  const tasks = {
    fishbase: async () => ({
      version: parseFishBaseVersion(
        (await request(REFERENCE_ENDPOINTS.fishbase)).bytes.toString(),
        "fb",
      ),
      source_url: REFERENCE_ENDPOINTS.fishbase,
    }),
    sealifebase: async () => ({
      version: parseFishBaseVersion(
        (await request(REFERENCE_ENDPOINTS.sealifebase)).bytes.toString(),
        "slb",
      ),
      source_url: REFERENCE_ENDPOINTS.sealifebase,
    }),
    production: async () => {
      const { bytes } = await request(REFERENCE_ENDPOINTS.production);
      return {
        capture: parseProductionVersion(bytes.toString(), "Capture"),
        aquaculture: parseProductionVersion(bytes.toString(), "Aquaculture"),
        source_url: REFERENCE_ENDPOINTS.production,
      };
    },
    asfis: async () => {
      const { bytes, fingerprint } = await request(
        REFERENCE_ENDPOINTS.asfis,
        true,
      );
      return {
        version: parseAsfisVersion(bytes),
        ...fingerprint,
        source_url: REFERENCE_ENDPOINTS.asfis,
      };
    },
  };
  const result = { checked_at };
  await Promise.all(
    Object.entries(tasks).map(async ([key, fn]) => {
      try {
        result[key] = { status: "ok", checked_at, ...(await fn()) };
      } catch {
        result[key] = {
          status: "error",
          checked_at,
          source_url: REFERENCE_ENDPOINTS[key],
          reason:
            "공식 최신판 목록을 확인하지 못했습니다. 기존 스냅샷을 유지합니다.",
        };
      }
    }),
  );
  return result;
}

export function createReferenceVersionChecker({
  fetchImpl = fetch,
  ttlMs = 24 * 60 * 60 * 1000,
  errorTtlMs = 60 * 60 * 1000,
  timeoutMs = 5000,
  now = Date.now,
} = {}) {
  let pending,
    last,
    expires = 0;
  return async function check() {
    if (last && now() < expires) return structuredClone(last);
    if (!pending)
      pending = discoverReferenceVersions(fetchImpl, { timeoutMs, now })
        .then((result) => {
          last = result;
          expires =
            now() +
            (["fishbase", "sealifebase", "production", "asfis"].every(
              (key) => result[key].status === "ok",
            )
              ? ttlMs
              : errorTtlMs);
          return result;
        })
        .finally(() => {
          pending = undefined;
        });
    return structuredClone(await pending);
  };
}

export function compareReferenceVersions(manifest, latest, field, database) {
  const requested =
    field === "fao"
      ? ["capture", "aquaculture", "asfis"]
      : database === "SeaLifeBase"
        ? ["sealifebase"]
        : database === "FishBase"
          ? ["fishbase"]
          : ["fishbase", "sealifebase"];
  const current = {
    fishbase: manifest.fishbase_version,
    sealifebase: manifest.sealifebase_version || manifest.fishbase_version,
    capture: manifest.capture_version || manifest.fao_version,
    aquaculture: manifest.aquaculture_version || manifest.fao_version,
    asfis: manifest.asfis_version,
  };
  const labels = {
    fishbase: "FishBase",
    sealifebase: "SeaLifeBase",
    capture: "FAO Capture",
    aquaculture: "FAO Aquaculture",
    asfis: "ASFIS",
  };
  const sources = requested.map((key) => {
    const remote = ["capture", "aquaculture"].includes(key)
      ? latest.production
      : latest[key];
    const version = ["capture", "aquaculture"].includes(key)
      ? remote?.[key]
      : remote?.version;
    return {
      provider: labels[key],
      current_version: current[key],
      latest_version: version || null,
      status:
        remote?.status === "ok" && version
          ? version === current[key]
            ? "current"
            : current[key] &&
                current[key].localeCompare(version, "en", { numeric: true }) > 0
              ? "unverified"
              : "update_available"
          : "unverified",
      checked_at: latest.checked_at,
      source_url: remote?.source_url,
    };
  });
  const status = sources.some((x) => x.status === "update_available")
    ? "update_available"
    : sources.every((x) => x.status === "current")
      ? "current"
      : "unverified";
  return {
    status,
    checked_at: latest.checked_at,
    sources,
    note:
      sources
        .map(
          (x) =>
            `${x.provider} 사용판 ${x.current_version || "미확인"} / 공개 최신판 ${x.latest_version || "확인 실패"}`,
        )
        .join("; ") +
      ` · 확인 ${latest.checked_at}${status === "update_available" ? " · 자동 갱신 대기" : ""}${status === "unverified" ? " · 최신 여부 미확인" : ""}`,
  };
}

export function referenceSourceURLs(versions) {
  const sources = [];
  for (const [db, version] of [
    ["fb", versions.fishbase.version],
    ["slb", versions.sealifebase.version],
  ]) {
    if (!/^\d{2}\.\d{2}$/.test(version)) throw new Error("invalid_version");
    for (const table of ["species", "stocks", "ecology"])
      sources.push({
        file: `${db}_${table}.parquet`,
        url: `https://data.source.coop/cboettig/fishbase/${db}/v${version}/parquet/${table}.parquet`,
      });
  }
  for (const [category, version] of [
    ["Capture", versions.production.capture],
    ["Aquaculture", versions.production.aquaculture],
  ]) {
    if (!/^\d{4}\.\d+\.\d+$/.test(version)) throw new Error("invalid_version");
    sources.push({
      file: `${category}_${version}.zip`,
      url: `${REFERENCE_ENDPOINTS.production}${category}_${version}.zip`,
    });
  }
  sources.push({ file: "ASFIS_current.zip", url: REFERENCE_ENDPOINTS.asfis });
  return sources;
}
