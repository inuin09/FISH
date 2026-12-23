/*
 * 브라우저와 서버 사이의 공통 기능입니다.
 * OpenAI API 키는 서버에서만 읽습니다. 공개 화면은 배포 시 지정한 주소로 요청합니다.
 * 논문 결과와 잘라낸 그림은 브라우저의 IndexedDB에 저장합니다.
 */
(function (global) {
  "use strict";

  const DATABASE = "fish-dashboard-v1";
  const STORE = "workspace";
  const LEGACY_KEY = "txd-local-v1";
  const copy = (value) => structuredClone(value);

  function failure(code, message, cause) {
    const error = new Error(message, cause ? { cause } : undefined);
    error.code = code;
    return error;
  }

  function emptyWorkspace() {
    return {
      papers: {},
      data: {},
      rows: {},
      enrich: {},
      casmap: {},
      kosha: {},
      species: {},
      figrule: null,
    };
  }

  function normalizeWorkspace(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw failure(
        "invalid_storage",
        "저장된 논문 데이터 형식을 확인해 주세요.",
      );
    }
    const result = { ...emptyWorkspace(), ...value };
    for (const key of [
      "papers",
      "data",
      "rows",
      "enrich",
      "casmap",
      "kosha",
      "species",
    ]) {
      if (
        !result[key] ||
        typeof result[key] !== "object" ||
        Array.isArray(result[key])
      ) {
        throw failure(
          "invalid_storage",
          `저장된 ${key} 데이터 형식을 확인해 주세요.`,
        );
      }
    }
    return result;
  }

  function storageError(error) {
    if (typeof error?.code === "string") return error;
    if (error?.name === "QuotaExceededError") {
      return failure(
        "storage_full",
        "브라우저 저장 공간이 부족합니다. JSON을 백업하고 불필요한 논문을 삭제한 뒤 다시 시도하세요.",
        error,
      );
    }
    return failure(
      "storage_unavailable",
      "브라우저에 저장하지 못했습니다. 사이트의 저장 권한과 남은 공간을 확인하세요.",
      error,
    );
  }

  let workspace = emptyWorkspace();
  let database = null;
  let initializing = null;
  let ready = false;
  let saveQueue = Promise.resolve();

  function openDatabase() {
    return new Promise((resolve, reject) => {
      if (!global.indexedDB) {
        reject(
          failure(
            "storage_unavailable",
            "이 브라우저는 IndexedDB 저장을 지원하지 않습니다.",
          ),
        );
        return;
      }
      const request = global.indexedDB.open(DATABASE, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE)) {
          request.result.createObjectStore(STORE);
        }
      };
      request.onerror = () => reject(storageError(request.error));
      request.onblocked = () =>
        reject(
          failure(
            "storage_blocked",
            "다른 대시보드 탭을 닫고 다시 열어 주세요.",
          ),
        );
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          ready = false;
          database = null;
          initializing = null;
        };
        resolve(db);
      };
    });
  }

  // 요청 성공뿐 아니라 트랜잭션 완료까지 기다려 디스크 저장 실패를 놓치지 않습니다.
  function transact(mode, operation) {
    return new Promise((resolve, reject) => {
      try {
        const transaction = database.transaction(STORE, mode);
        const request = operation(transaction.objectStore(STORE));
        transaction.oncomplete = () => resolve(request.result);
        transaction.onerror = () =>
          reject(storageError(transaction.error || request.error));
        transaction.onabort = () =>
          reject(storageError(transaction.error || request.error));
      } catch (error) {
        reject(storageError(error));
      }
    });
  }

  async function initStorage() {
    if (ready) return load();
    if (!initializing) {
      initializing = (async () => {
        database = await openDatabase();
        let saved = await transact("readonly", (store) =>
          store.get("workspace"),
        );
        if (saved === undefined) {
          // 이전 버전의 localStorage는 복사만 하고 지우지 않아 원본을 보존합니다.
          let legacy;
          try {
            legacy = global.localStorage.getItem(LEGACY_KEY);
          } catch (error) {
            throw storageError(error);
          }
          try {
            saved = normalizeWorkspace(
              legacy ? JSON.parse(legacy) : emptyWorkspace(),
            );
          } catch (error) {
            throw failure(
              "invalid_storage",
              "이전 저장 데이터를 읽지 못했습니다. 기존 데이터를 백업한 뒤 형식을 확인해 주세요.",
              error,
            );
          }
          await transact("readwrite", (store) => store.put(saved, "workspace"));
        }
        workspace = normalizeWorkspace(saved);
        ready = true;
        return load();
      })().catch((error) => {
        initializing = null;
        if (database) database.close();
        database = null;
        throw storageError(error);
      });
    }
    return initializing;
  }

  function load() {
    // 호출부의 수정이 저장 성공 전에 현재 데이터까지 바꾸지 않도록 복사본을 줍니다.
    return copy(workspace);
  }

  function save(value) {
    let next;
    try {
      next = copy(normalizeWorkspace(value));
    } catch (error) {
      return Promise.reject(storageError(error));
    }
    const task = saveQueue
      .catch(() => {})
      .then(async () => {
        await initStorage();
        await transact("readwrite", (store) => store.put(next, "workspace"));
        workspace = next;
      });
    saveQueue = task;
    return task;
  }

  function validateBaseUrl(value) {
    const input = String(value || "").trim();
    if (!input) return "";
    let url;
    try {
      url = new URL(input);
    } catch {
      throw failure(
        "invalid_config",
        "백엔드 주소는 https://로 시작하는 전체 주소를 입력하세요.",
      );
    }
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
      throw failure(
        "invalid_config",
        "백엔드에는 HTTPS를 사용하세요. 로컬 개발 주소만 HTTP를 허용합니다.",
      );
    }
    if (url.username || url.password || url.search || url.hash) {
      throw failure(
        "invalid_config",
        "백엔드 주소에 로그인 정보, 쿼리 또는 # 문자를 넣을 수 없습니다.",
      );
    }
    return url.href.replace(/\/+$/, "");
  }

  // 이전 버전의 로컬 주소 설정은 읽지 않습니다. 배포 설정만 사용합니다.
  let baseUrl = "";
  let configurationError = null;
  try {
    baseUrl = validateBaseUrl(global.FISH_CONFIG?.apiBaseUrl || "");
  } catch (error) {
    configurationError = error;
  }
  let accessMode = "public";
  let maxImages = 4;

  // 테스트와 관리 코드용 설정 함수입니다. 화면에는 연결 입력란을 두지 않습니다.
  function configure(options = {}) {
    if (Object.hasOwn(options, "baseUrl")) {
      baseUrl = validateBaseUrl(options.baseUrl);
      configurationError = null;
    }
    return getConfiguration();
  }

  function getConfiguration() {
    return { baseUrl, accessMode, maxImages };
  }

  function checkAbort(signal) {
    if (signal?.aborted) throw failure("cancelled", "중지했습니다.");
  }

  async function request(path, { body, signal, authenticated = true } = {}) {
    checkAbort(signal);
    if (configurationError) throw configurationError;
    if (authenticated && accessMode !== "public") {
      throw failure(
        "service_unavailable",
        "추출 서비스가 준비되지 않았습니다. 관리자에게 문의해 주세요.",
      );
    }
    if (!baseUrl && global.location?.protocol === "file:") {
      throw failure(
        "invalid_config",
        "HTML 파일을 직접 열지 말고 npm start로 실행한 주소에서 접속하세요.",
      );
    }
    const headers = {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    let response;
    try {
      response = await global.fetch(`${baseUrl}${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal,
        credentials: "omit",
        cache: "no-store",
      });
    } catch (error) {
      if (signal?.aborted || error?.name === "AbortError")
        throw failure("cancelled", "중지했습니다.", error);
      throw failure(
        "network_error",
        "추출 서비스에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.",
        error,
      );
    }
    let payload;
    try {
      payload = await response.json();
    } catch (error) {
      if (signal?.aborted || error?.name === "AbortError")
        throw failure("cancelled", "중지했습니다.", error);
      throw failure(
        "invalid_json",
        "추출 서비스를 준비 중이거나 일시적으로 사용할 수 없습니다. 잠시 후 다시 시도해 주세요.",
        error,
      );
    }
    if (!response.ok) {
      const defaultCode =
        response.status === 429
          ? "rate_limited"
          : response.status === 401
            ? "not_granted"
            : "server_error";
      const error = failure(
        payload?.error?.code || defaultCode,
        payload?.error?.message ||
          `서버 요청에 실패했습니다 (${response.status}).`,
      );
      // 거절·출력 잘림에도 이미 사용한 토큰이 있을 수 있으므로 서버의 사용량을 보존합니다.
      if (payload?.meta && typeof payload.meta === "object")
        error.meta = payload.meta;
      throw error;
    }
    return payload;
  }

  async function checkHealth({ signal } = {}) {
    const health = await request("/api/health", {
      authenticated: false,
      signal,
    });
    accessMode = health.accessMode || "token";
    if (Number.isInteger(health.maxImages) && health.maxImages > 0)
      maxImages = health.maxImages;
    return health;
  }

  function blobDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new global.FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () =>
        reject(
          failure(
            "file_read_error",
            "이미지 파일을 읽지 못했습니다.",
            reader.error,
          ),
        );
      reader.onabort = () =>
        reject(failure("cancelled", "이미지 읽기를 중지했습니다."));
      reader.readAsDataURL(blob);
    });
  }

  function createSample() {
    const calls = [];
    return {
      calls,
      async limits() {
        return { images: { maxCount: maxImages } };
      },
      async json(prompt, { signal, images = [] } = {}) {
        const startedAt = new Date().toISOString();
        const started = Date.now();
        const record = {
          started_at: startedAt,
          prompt_characters: String(prompt).length,
          image_count: images.length,
        };
        try {
          checkAbort(signal);
          if (images.length > maxImages)
            throw failure(
              "too_many_images",
              `한 번에 이미지 ${maxImages}개까지 전송할 수 있습니다.`,
            );
          const encoded = await Promise.all(images.map(blobDataUrl));
          checkAbort(signal);
          const output = await request("/api/sample", {
            body: { prompt, images: encoded },
            signal,
          });
          if (
            !output?.data ||
            typeof output.data !== "object" ||
            Array.isArray(output.data)
          ) {
            throw failure(
              "invalid_json",
              "추출 응답에 올바른 JSON 객체가 없습니다.",
            );
          }
          calls.push({
            ...record,
            ...output.meta,
            status: "completed",
            client_duration_ms: Date.now() - started,
          });
          return output.data;
        } catch (error) {
          calls.push({
            ...record,
            ...error.meta,
            status: "failed",
            error_code: error.code || "unknown",
            client_duration_ms: Date.now() - started,
          });
          throw error;
        }
      },
    };
  }

  const assets = {
    async upload(blob) {
      if (!(blob instanceof global.Blob))
        throw failure(
          "invalid_image",
          "저장할 그림이 올바른 Blob 형식이 아닙니다.",
        );
      return {
        id: `local-${global.crypto.randomUUID()}`,
        url: await blobDataUrl(blob),
      };
    },
    async delete() {
      // 그림은 논문 데이터 안에 포함되므로 해당 논문을 다시 저장하거나 지우면 함께 정리됩니다.
    },
  };

  async function download(name, data) {
    const blob =
      data instanceof global.Blob
        ? data
        : new global.Blob([data], {
            type: /\.json$/i.test(name)
              ? "application/json;charset=utf-8"
              : /\.csv$/i.test(name)
                ? "text/csv;charset=utf-8"
                : "application/octet-stream",
          });
    const url = global.URL.createObjectURL(blob);
    const anchor = global.document.createElement("a");
    anchor.href = url;
    anchor.download = name;
    anchor.hidden = true;
    global.document.body.append(anchor);
    try {
      anchor.click();
    } finally {
      anchor.remove();
      global.setTimeout(() => global.URL.revokeObjectURL(url), 1000);
    }
  }

  global.FishRuntime = Object.freeze({
    initStorage,
    load,
    save,
    configure,
    getConfiguration,
    checkHealth,
    createSample,
    assets,
    download,
    enrich: (entities, signal) =>
      request("/api/enrich", { body: entities, signal }),
  });
})(window);
