import http from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { ApiError } from "./errors.mjs";
import { sampleOpenAI, MAX_IMAGES, MAX_PROMPT_CHARS } from "./openai.mjs";
import { createEnricher } from "./enrichment.mjs";
import { referenceLookup } from "./providers-reference.mjs";
import { domesticConfiguration } from "./providers-domestic.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const BODY_LIMIT = 26 * 1024 * 1024;
// 정적 파일의 명시적 허용 목록: .env와 서버 코드는 절대 제공하지 않습니다.
const PUBLIC_FILES = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/index.html", ["index.html", "text/html; charset=utf-8"]],
  ["/extraction.js", ["extraction.js", "text/javascript; charset=utf-8"]],
  ["/conditions.js", ["conditions.js", "text/javascript; charset=utf-8"]],
  ["/source-audit.js", ["source-audit.js", "text/javascript; charset=utf-8"]],
  ["/review-links.js", ["review-links.js", "text/javascript; charset=utf-8"]],
  ["/app.js", ["app.js", "text/javascript; charset=utf-8"]],
  ["/statistics.js", ["statistics.js", "text/javascript; charset=utf-8"]],
  ["/figures.js", ["figures.js", "text/javascript; charset=utf-8"]],
  ["/client.js", ["client.js", "text/javascript; charset=utf-8"]],
  ["/config.js", ["config.js", "text/javascript; charset=utf-8"]],
  ["/styles.css", ["styles.css", "text/css; charset=utf-8"]],
  ["/kr_reg.json", ["kr_reg.json", "application/json; charset=utf-8"]],
  ["/.nojekyll", [".nojekyll", "text/plain; charset=utf-8"]],
]);

function integer(env, name, fallback, min, max) {
  const value = Number(env[name] || fallback);
  if (!Number.isInteger(value) || value < min || value > max)
    throw new Error(`${name} 설정 범위: ${min}~${max}`);
  return value;
}

export function loadConfig(env = process.env) {
  const port = integer(env, "PORT", 8787, 1, 65535);
  const origins = (
    env.ALLOWED_ORIGINS || `http://127.0.0.1:${port},http://localhost:${port}`
  )
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
  for (const origin of origins) {
    const url = new URL(origin);
    if (!["http:", "https:"].includes(url.protocol) || url.origin !== origin) {
      throw new Error(
        "ALLOWED_ORIGINS에는 경로 없이 정확한 http(s) origin을 지정하세요.",
      );
    }
  }
  const accessMode = (env.ACCESS_MODE || "token").trim();
  if (!["public", "token"].includes(accessMode))
    throw new Error("ACCESS_MODE는 public 또는 token이어야 합니다.");
  const trustProxy = (env.TRUST_PROXY || "none").trim();
  if (!["none", "render"].includes(trustProxy))
    throw new Error("TRUST_PROXY는 none 또는 render이어야 합니다.");
  return {
    accessMode,
    trustProxy,
    maxRequestsPerDay: integer(env, "MAX_REQUESTS_PER_DAY", 200, 1, 100000),
    perIpRequestsPerMinute: integer(
      env,
      "PER_IP_REQUESTS_PER_MINUTE",
      12,
      1,
      1000,
    ),
    apiKey: (env.OPENAI_API_KEY || "").trim(),
    accessToken: (env.DASHBOARD_ACCESS_TOKEN || "").trim(),
    model: (env.OPENAI_MODEL || "gpt-5.6-sol").trim(),
    maxOutputTokens: integer(
      env,
      "OPENAI_MAX_OUTPUT_TOKENS",
      16000,
      512,
      128000,
    ),
    timeoutMs: integer(env, "OPENAI_TIMEOUT_MS", 180000, 1000, 600000),
    maxConcurrent: integer(env, "MAX_CONCURRENT_REQUESTS", 2, 1, 10),
    maxRequestsPerMinute: integer(env, "MAX_REQUESTS_PER_MINUTE", 60, 1, 1000),
    host: env.HOST || "127.0.0.1",
    port,
    origins: new Set(origins),
  };
}

function authorize(req, config) {
  if (config.accessMode === "public") {
    // Origin 제한은 허용한 브라우저 출처를 거르는 장치이며 사용자 인증이 아닙니다.
    if (!req.headers.origin || !config.origins.has(req.headers.origin)) {
      throw new ApiError(
        403,
        "origin_denied",
        "지정된 대시보드에서 추출을 시작해 주세요.",
      );
    }
    return;
  }
  if (config.accessToken.length < 24) {
    throw new ApiError(
      503,
      "not_configured",
      "서버 .env에 24자 이상의 DASHBOARD_ACCESS_TOKEN을 설정하세요.",
    );
  }
  const incoming = Buffer.from(req.headers.authorization || "");
  const expected = Buffer.from(`Bearer ${config.accessToken}`);
  if (
    incoming.length !== expected.length ||
    !timingSafeEqual(incoming, expected)
  ) {
    throw new ApiError(
      401,
      "unauthorized",
      "대시보드 접근 토큰을 확인하세요. OpenAI API 키를 입력하는 칸이 아닙니다.",
    );
  }
}

// Render 앞단 프록시가 전달하는 첫 IP만 명시적으로 신뢰합니다.
// 로컬/직접 노출 서버에서는 none을 사용하며 전달 헤더를 무시합니다.
function clientAddress(req, config) {
  if (config.trustProxy === "render") {
    const forwarded = String(req.headers["x-forwarded-for"] || "")
      .split(",")[0]
      .trim();
    if (isIP(forwarded)) return forwarded;
  }
  return req.socket.remoteAddress || "unknown";
}

function readJSON(req) {
  if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] || "")) {
    throw new ApiError(
      415,
      "invalid_content_type",
      "application/json 요청만 받을 수 있습니다.",
    );
  }
  if (Number(req.headers["content-length"]) > BODY_LIMIT) {
    req.resume();
    throw new ApiError(
      413,
      "payload_too_large",
      "요청 용량 제한을 초과했습니다.",
    );
  }
  return new Promise((resolveBody, rejectBody) => {
    const chunks = [];
    let total = 0,
      oversized = false;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > BODY_LIMIT) {
        oversized = true;
        chunks.length = 0;
      } else if (!oversized) chunks.push(chunk);
    });
    req.on("end", () => {
      if (oversized)
        return rejectBody(
          new ApiError(
            413,
            "payload_too_large",
            "요청 용량 제한을 초과했습니다.",
          ),
        );
      try {
        resolveBody(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        rejectBody(
          new ApiError(
            400,
            "invalid_json",
            "요청 본문이 올바른 JSON이 아닙니다.",
          ),
        );
      }
    });
    req.on("error", rejectBody);
  });
}

function json(res, status, body) {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(body));
}

/** fetchImpl 주입으로 유료 호출 없이 API 흐름을 테스트할 수 있습니다. */
export function createDashboardServer({
  env = process.env,
  fetchImpl = fetch,
  root = ROOT,
  now = Date.now,
} = {}) {
  const config = loadConfig(env);
  const enrich = createEnricher(fetchImpl, { env, referenceLookup });
  let active = 0;
  let requests = [];
  const perIpRequests = new Map();
  let dailyDate = "",
    dailyCount = 0;

  function reserveRequest(req, res) {
    const timestamp = now();
    const day = new Date(timestamp).toISOString().slice(0, 10);
    if (day !== dailyDate) {
      dailyDate = day;
      dailyCount = 0;
    }
    if (dailyCount >= config.maxRequestsPerDay) {
      const midnight = Date.parse(day + "T00:00:00.000Z") + 86400000;
      res.setHeader(
        "Retry-After",
        Math.max(1, Math.ceil((midnight - timestamp) / 1000)),
      );
      throw new ApiError(
        429,
        "rate_limited",
        "오늘의 서버 요청 한도에 도달했습니다. 다음 UTC 날짜에 다시 이용해 주세요.",
      );
    }
    requests = requests.filter((time) => timestamp - time < 60_000);
    if (requests.length >= config.maxRequestsPerMinute) {
      res.setHeader("Retry-After", "60");
      throw new ApiError(
        429,
        "rate_limited",
        "서버의 분당 요청 한도에 도달했습니다. 잠시 후 다시 시도하세요.",
      );
    }
    // 만료된 IP 기록을 정리하며, IP 주소는 디스크나 로그에 저장하지 않습니다.
    for (const [address, times] of perIpRequests) {
      const recent = times.filter((time) => timestamp - time < 60_000);
      if (recent.length) perIpRequests.set(address, recent);
      else perIpRequests.delete(address);
    }
    const address = clientAddress(req, config);
    const recent = perIpRequests.get(address) || [];
    if (recent.length >= config.perIpRequestsPerMinute) {
      res.setHeader("Retry-After", "60");
      throw new ApiError(
        429,
        "rate_limited",
        "이 접속의 분당 요청 한도에 도달했습니다. 1분 뒤 다시 시도하세요.",
      );
    }
    recent.push(timestamp);
    perIpRequests.set(address, recent);
    requests.push(timestamp);
    dailyCount++;
  }
  const server = http.createServer(async (req, res) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "same-origin");
    res.setHeader("Vary", "Origin");
    const origin = req.headers.origin;
    try {
      if (origin && !config.origins.has(origin)) {
        throw new ApiError(
          403,
          "origin_denied",
          "이 웹사이트의 주소가 서버 ALLOWED_ORIGINS에 등록되지 않았습니다.",
        );
      }
      if (origin) res.setHeader("Access-Control-Allow-Origin", origin);
      if (req.method === "OPTIONS") {
        res.writeHead(204, {
          "Access-Control-Allow-Methods": "GET, HEAD, POST, OPTIONS",
          "Access-Control-Allow-Headers": "Authorization, Content-Type",
          "Access-Control-Max-Age": "600",
        });
        return res.end();
      }
      const path = new URL(req.url, "http://dashboard.invalid").pathname;
      if (path === "/api/health" && req.method === "GET") {
        return json(res, 200, {
          configured: Boolean(
            config.apiKey &&
            (config.accessMode === "public" || config.accessToken.length >= 24),
          ),
          accessMode: config.accessMode,
          limits: {
            maxConcurrent: config.maxConcurrent,
            requestsPerMinute: config.maxRequestsPerMinute,
            requestsPerDay: config.maxRequestsPerDay,
            perIpRequestsPerMinute: config.perIpRequestsPerMinute,
          },
          model: config.model,
          buildCommit: /^[a-f0-9]{40}$/i.test(env.RENDER_GIT_COMMIT || "")
            ? env.RENDER_GIT_COMMIT
            : "local",
          maxImages: MAX_IMAGES,
          maxPromptChars: MAX_PROMPT_CHARS,
          maxOutputTokens: config.maxOutputTokens,
          integrations: [
            "PubChem identity, properties, GHS and product references",
            "WoRMS exact name",
            "GBIF and OBIS occurrences",
            "FishBase/SeaLifeBase and FAO official-source snapshots",
            "EU REACH/CLP dated official law snapshots",
            "KR regulation snapshot (frontend)",
            ...domesticConfiguration(env).map(
              (entry) => `${entry.provider}: ${entry.status}`,
            ),
          ],
        });
      }
      if (path === "/api/sample" || path === "/api/enrich") {
        if (req.method !== "POST")
          throw new ApiError(
            405,
            "method_not_allowed",
            "POST 요청이 필요합니다.",
          );
        authorize(req, config);
        if (active >= config.maxConcurrent) {
          throw new ApiError(
            429,
            "rate_limited",
            "다른 추출 요청을 처리 중입니다. 완료 후 다시 시도하세요.",
          );
        }
        reserveRequest(req, res);
        active++;
        const controller = new AbortController();
        const timeout = setTimeout(
          () => controller.abort(new Error("timeout")),
          config.timeoutMs,
        );
        const disconnected = () => {
          if (!res.writableEnded) controller.abort(new Error("disconnected"));
        };
        res.once("close", disconnected);
        try {
          const body = await readJSON(req);
          const result =
            path === "/api/sample"
              ? await sampleOpenAI(body, config, fetchImpl, controller.signal)
              : await enrich(body, controller.signal);
          return json(res, 200, result);
        } catch (error) {
          if (controller.signal.aborted) {
            throw new ApiError(
              504,
              "timeout",
              "요청이 중지되었거나 제한 시간을 초과했습니다. 중지 전 처리한 API 사용량은 발생할 수 있습니다.",
            );
          }
          throw error;
        } finally {
          active--;
          clearTimeout(timeout);
          res.off("close", disconnected);
        }
      }
      if (!["GET", "HEAD"].includes(req.method) || !PUBLIC_FILES.has(path)) {
        throw new ApiError(404, "not_found", "요청한 경로가 없습니다.");
      }
      const [file, type] = PUBLIC_FILES.get(path);
      let data;
      try {
        data = await readFile(resolve(root, file));
      } catch {
        throw new ApiError(404, "not_found", "요청한 파일이 없습니다.");
      }
      res.writeHead(200, {
        "Content-Type": type,
        "Content-Length": data.length,
        "Cache-Control": "no-cache",
      });
      res.end(req.method === "HEAD" ? undefined : data);
    } catch (error) {
      const known = error instanceof ApiError;
      json(res, known ? error.status : 500, {
        error: {
          code: known ? error.code : "internal_error",
          message: known
            ? error.message
            : "서버에서 요청을 처리하지 못했습니다.",
        },
        ...(known && error.meta ? { meta: error.meta } : {}),
      });
    }
  });
  server.requestTimeout = 60_000;
  server.headersTimeout = 15_000;
  return server;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const config = loadConfig();
  const server = createDashboardServer();
  server.listen(config.port, config.host, () => {
    console.log(`대시보드: http://${config.host}:${config.port}`);
    console.log(`OpenAI 모델: ${config.model}`);
    if (!config.apiKey)
      console.log(".env에 OPENAI_API_KEY를 입력한 뒤 서버를 다시 시작하세요.");
    console.log(`접근 모드: ${config.accessMode}`);
    if (config.accessMode === "token" && config.accessToken.length < 24)
      console.log(".env에 24자 이상의 DASHBOARD_ACCESS_TOKEN이 필요합니다.");
  });
}
