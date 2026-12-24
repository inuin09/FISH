import { setTimeout as delay } from "node:timers/promises";

export const nameKey = (value) =>
  String(value || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
export const today = () => new Date().toISOString().slice(0, 10);
export const list = (value) =>
  Array.isArray(value) ? value : value == null ? [] : [value];
export const textValue = (value, limit = 5000) =>
  String(value ?? "").slice(0, limit);

export function publicURL(value) {
  const url = new URL(value);
  for (const key of [...url.searchParams.keys()]) {
    if (/^(servicekey|apikey|oc|authorization|token)$/i.test(key))
      url.searchParams.delete(key);
  }
  return url.toString();
}

export function endpoint(base, params = {}) {
  const url = new URL(base);
  for (const [key, value] of Object.entries(params))
    if (value != null) url.searchParams.set(key, String(value));
  return url.toString();
}

// 공공데이터포털은 인코딩/디코딩 키를 모두 보여 줍니다. URLSearchParams가 인코딩을 한 번만 수행합니다.
export function decodedKey(value) {
  try {
    return decodeURIComponent(String(value || "").trim());
  } catch {
    return String(value || "").trim();
  }
}

export function statusRecord(provider, query, status, reason, extra = {}) {
  return {
    provider,
    query,
    status,
    reason,
    fetched: today(),
    fetched_at: new Date().toISOString(),
    ...extra,
  };
}

export function decodeXML(value) {
  return String(value || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#(x[0-9a-f]+|\d+);/gi, (_, code) => {
      const n =
        code[0].toLowerCase() === "x"
          ? parseInt(code.slice(1), 16)
          : Number(code);
      return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff)
        ? String.fromCodePoint(n)
        : "";
    })
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

export function xmlField(xml, field) {
  if (!/^[\w가-힣]+$/.test(field)) throw new Error("invalid_xml_field");
  const match = String(xml || "").match(
    new RegExp(`<${field}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${field}>`),
  );
  return match ? decodeXML(match[1]).trim() : "";
}

/** 알려진 단순 XML 응답만 읽습니다. DTD/외부 엔티티를 해석하는 XML 엔진은 사용하지 않습니다. */
export function xmlItems(xml, fields) {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error("invalid_xml");
  const result = [];
  for (const item of String(xml).matchAll(
    /<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/g,
  )) {
    if (result.length >= 100) break;
    result.push(
      Object.fromEntries(
        fields.map((field) => [field, textValue(xmlField(item[1], field))]),
      ),
    );
  }
  return result;
}

export function assertServiceSuccess(payload) {
  const code =
    typeof payload === "string"
      ? xmlField(payload, "resultCode") || xmlField(payload, "returnReasonCode")
      : (payload?.header?.resultCode ??
        payload?.response?.header?.resultCode ??
        payload?.OpenAPI_ServiceResponse?.cmmMsgHeader?.returnReasonCode ??
        payload?.err);
  if (
    code != null &&
    code !== "" &&
    !["0", "00", "0000", "200"].includes(String(code))
  ) {
    const error = new Error("provider_error");
    error.providerCode = /^[A-Za-z0-9_-]{1,30}$/.test(String(code))
      ? String(code)
      : "unknown";
    throw error;
  }
}

async function boundedText(response, maxBytes) {
  if (Number(response.headers?.get?.("content-length")) > maxBytes)
    throw new Error("response_too_large");
  if (!response.body?.getReader) {
    const value = await response.text();
    if (Buffer.byteLength(value) > maxBytes)
      throw new Error("response_too_large");
    return value;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > maxBytes) {
        await reader.cancel();
        throw new Error("response_too_large");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** 인증정보는 요청 URL 안에서만 사용하고 캐시·출처·오류 응답에서 제거합니다. */
export function createLookup(fetchImpl, { env = {}, spacingMs = 250 } = {}) {
  const secrets = [
    env.KECO_API_KEY,
    env.KOSHA_API_KEY,
    env.KOSIS_API_KEY,
    env.LAW_API_OC,
  ]
    .filter(Boolean)
    .flatMap((s) => [
      String(s),
      decodedKey(s),
      encodeURIComponent(decodedKey(s)),
    ]);
  const clean = (value) => {
    if (typeof value === "string")
      return secrets.reduce(
        (s, key) => (key.length > 2 ? s.replaceAll(key, "[REDACTED]") : s),
        value,
      );
    if (Array.isArray(value)) return value.slice(0, 200).map(clean);
    if (value && typeof value === "object")
      return Object.fromEntries(
        Object.entries(value)
          .filter(
            ([key]) =>
              !/^(servicekey|apikey|oc|authorization|token)$/i.test(key),
          )
          .map(([key, item]) => [key, clean(item)]),
      );
    return value;
  };
  const cache = new Map();
  let cacheBytes = 0;
  let nextLookupAt = 0;
  return async function lookup(
    {
      provider,
      query,
      url,
      format = "json",
      transform = (raw) => ({ status: "ok", raw }),
      maxBytes = 1024 * 1024,
      timeoutMs = 12_000,
    },
    signal = new AbortController().signal,
  ) {
    signal.throwIfAborted();
    const source_url = publicURL(url);
    const cacheKey = `${provider}:${source_url}`;
    const prior = cache.get(cacheKey);
    if (prior && Date.now() - prior.time < 24 * 60 * 60 * 1000)
      return { ...structuredClone(prior.record), cache_hit: true };
    // 통계처럼 느린 공급자만 대기 상한을 늘립니다. 재시도나 무제한 대기는 하지 않습니다.
    const requestTimeout = Math.min(
      30_000,
      Math.max(1, Number(timeoutMs) || 12_000),
    );
    const started = performance.now();
    let deadline;
    try {
      signal.throwIfAborted();
      const waitMs = Math.max(0, nextLookupAt - Date.now());
      nextLookupAt = Math.max(Date.now(), nextLookupAt) + spacingMs;
      if (waitMs) await delay(waitMs, undefined, { signal });
      deadline = AbortSignal.timeout(requestTimeout);
      const response = await fetchImpl(url, {
        headers: {
          Accept:
            format === "xml" ? "application/xml,text/xml" : "application/json",
          "User-Agent":
            "FISH research dashboard (https://github.com/inuin09/FISH)",
        },
        // API 인증값을 다른 호스트로 리디렉션하지 않습니다.
        redirect: "error",
        signal: AbortSignal.any([signal, deadline]),
      });
      if (response.status !== 404 && response.status !== 204 && !response.ok) {
        const error = new Error("http_error");
        error.httpStatus = response.status;
        throw error;
      }
      let payload = null;
      if (![404, 204].includes(response.status)) {
        const body = await boundedText(response, maxBytes);
        payload = format === "xml" ? body : JSON.parse(body);
        assertServiceSuccess(payload);
      }
      const record = clean({
        provider,
        query,
        source_url,
        fetched: today(),
        fetched_at: new Date().toISOString(),
        duration_ms: Math.round(performance.now() - started),
        ...(await transform(payload)),
      });
      const bytes = Buffer.byteLength(JSON.stringify(record));
      // 무료 서버의 메모리를 보호하기 위해 개수와 총 캐시 크기를 함께 제한합니다.
      if (bytes <= 1024 * 1024) {
        if (cache.has(cacheKey)) {
          cacheBytes -= cache.get(cacheKey).bytes;
          cache.delete(cacheKey);
        }
        while (
          cache.size &&
          (cache.size >= 1000 || cacheBytes + bytes > 32 * 1024 * 1024)
        ) {
          const oldest = cache.keys().next().value;
          cacheBytes -= cache.get(oldest).bytes;
          cache.delete(oldest);
        }
        cache.set(cacheKey, { time: Date.now(), record, bytes });
        cacheBytes += bytes;
      }
      return structuredClone(record);
    } catch (error) {
      if (signal.aborted) throw error;
      // 원시 오류 메시지에는 인증 URL이 섞일 수 있어 안전한 원인 코드만 남깁니다.
      const errorKind = deadline?.aborted
        ? "timeout"
        : error.httpStatus
          ? "http"
          : error.providerCode
            ? "provider"
            : error instanceof SyntaxError
              ? "invalid_json"
              : /^(invalid_|unexpected_|conflicting_|duplicate_|pubchem_|response_too_large)/.test(
                    error.message || "",
                  )
                ? "invalid_response"
                : "network";
      const reason = {
        timeout: `외부 API가 ${requestTimeout / 1000}초 안에 응답하지 않았습니다.`,
        http: `외부 API가 HTTP ${error.httpStatus} 오류를 반환했습니다.`,
        provider: `외부 API가 오류 코드 ${error.providerCode}를 반환했습니다.`,
        invalid_json: "외부 API 응답을 JSON으로 읽을 수 없습니다.",
        invalid_response:
          "외부 API 응답의 형식·조회 범위를 확인하지 못했습니다.",
        network: "외부 API와 네트워크 연결을 완료하지 못했습니다.",
      }[errorKind];
      return clean(
        statusRecord(
          provider,
          query,
          "error",
          reason + " 미조회·오류는 미규제 또는 안전을 뜻하지 않습니다.",
          {
            source_url,
            error_kind: errorKind,
            timeout_ms: requestTimeout,
            duration_ms: Math.round(performance.now() - started),
            ...(error.httpStatus ? { http_status: error.httpStatus } : {}),
            ...(error.providerCode
              ? { provider_code: error.providerCode }
              : {}),
          },
        ),
      );
    }
  };
}
