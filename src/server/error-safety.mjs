const SAFE_REQUEST_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;
const NAVER_RANK_CRON_ITEM_FAILURE = "NAVER_RANK_CRON_ITEM_FAILURE";
const SAFE_SHOPPING_PROVIDER_FAILURES = new Map([
  ["NAVER_RANK_PROVIDER_WARMING", {
    status: "warming",
    retryable: true,
    message: "네이버 상품 순위 수집원을 준비하고 있어 대기열을 아직 시작하지 않았습니다.",
  }],
  ["SHOPPING_RANK_PROVIDER_WARMING", {
    status: "warming",
    retryable: true,
    message: "네이버 쇼핑 순위 수집원을 준비하고 있습니다. 잠시 후 다시 시도해주세요.",
  }],
  ["NAVER_RANK_PROVIDER_UNAVAILABLE", {
    status: "unavailable",
    retryable: false,
    message: "네이버 상품 순위 수집원의 실데이터 검증이 완료되지 않았습니다.",
  }],
  ["SHOPPING_RANK_SOURCE_UNAVAILABLE", {
    status: "unavailable",
    retryable: false,
    message: "네이버 쇼핑 순위 수집원의 실데이터 검증이 완료되지 않았습니다.",
  }],
]);

// C 30일 순위(쿠팡) 계약 §3.4 의 핸들러 5xx. 코드·상태가 계약과 똑같고 사람이 읽을 문구가 있을 때만
// 그대로 둔다(2026-10-16: 대표 SQL 전 503 COUPANG_SETUP_REQUIRED 가 500 SERVER_ERROR 로 바뀌어
// 설치기가 auth=setup_required 대신 auth=error 를 냈다). 비밀 문자열이 있으면 아래에서 그대로 봉인한다.
const COUPANG_RANK_HANDLER_FAILURES = new Map([
  ["COUPANG_SETUP_REQUIRED", 503],
  ["COUPANG_RANK_TRACKERS_FAILED", 500],
  ["COUPANG_RANK_WORKER_FAILED", 500],
]);

// 순위 깨우기 크론(naver-rank-cron.mjs)이 내는 "작업기 쪽" 503 다섯 가지(2026-12-23). 여기에 없어서 모두
// 500 SERVER_ERROR 로 바뀌었고, 10-04 이후 GitHub 실패 21번이 전부 "rank cron returned HTTP 500" 한 줄이라
// 런북 ①의 첫 조치(코드로 원인 가르기)를 쓸 수 없었다. 본문은 그대로 흘려보내지 않고 코드와 아래 고정
// 문구만 새로 만든다. 코드·상태·sourceStatus 가 맞지 않으면 예전처럼 봉인한다.
const RANK_WORKER_FAILURES = new Map([
  ["NAVER_RANK_WORKER_SILENT", {
    status: "worker_silent",
    message: "순위 수집 작업기의 신호와 수집 성공이 모두 없습니다. 데스크탑 전원과 맥의 크롬 '개발' 프로필을 확인해주세요.",
  }],
  ["NAVER_RANK_WORKER_SIGNAL_UNKNOWN", {
    status: "worker_signal_unknown",
    message: "순위 수집 작업기의 기록을 읽지 못했습니다. 크롬이 아니라 데이터베이스 연결을 확인해주세요.",
  }],
  ["NAVER_RANK_WORKER_OUTDATED", {
    status: "worker_outdated",
    message: "순위 수집 작업기가 서버가 요구하는 버전보다 낮아 요청이 거절되고 있습니다. 수집기를 업데이트해주세요.",
  }],
  ["NAVER_RANK_WORKER_NO_COMMIT", {
    status: "worker_no_commit",
    message: "순위 수집 작업기는 살아 있지만 수집 성공이 끊겼습니다. 네이버 로그인·보안 확인 화면이 떠 있는지 확인해주세요.",
  }],
  ["NAVER_RANK_WORKER_WAKE_FAILED", {
    status: "",
    message: "순위 수집 작업기에 깨우기 요청을 남기지 못했습니다. 데이터베이스 연결을 확인해주세요.",
  }],
]);

function safeRankWorkerFailure(response, payload) {
  if (response.status !== 503 || payload?.ok !== false) return null;
  const code = typeof payload?.code === "string" ? payload.code : "";
  const contract = RANK_WORKER_FAILURES.get(code);
  if (!contract) return null;
  // 강제 변환 없이 본다. WAKE_FAILED 는 핸들러가 sourceStatus 를 아예 싣지 않는 모양만 맞다.
  if (contract.status
    ? payload.sourceStatus?.shoppingRank?.status !== contract.status
    : payload.sourceStatus !== undefined) return null;
  return {
    status: 503,
    body: {
      ok: false,
      code,
      message: contract.message,
      claimed: 0,
      ...(contract.status ? { sourceStatus: { shoppingRank: { status: contract.status } } } : {}),
    },
  };
}

function isCoupangRankHandlerFailure(response, payload) {
  const code = typeof payload?.code === "string" ? payload.code : "";
  const status = COUPANG_RANK_HANDLER_FAILURES.get(code);
  return status !== undefined
    && response.status === status
    && payload?.ok === false
    && typeof payload?.message === "string"
    && payload.message.trim() !== "";
}

function nonNegativeInteger(value) {
  return typeof value === "number" && Number.isInteger(value) && value >= 0
    ? value
    : null;
}

function safeNaverRankCronSummary(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const checked = nonNegativeInteger(value.checked);
  const succeeded = nonNegativeInteger(value.succeeded);
  const failed = nonNegativeInteger(value.failed);
  const remaining = nonNegativeInteger(value.remaining);
  const drained = typeof value.drained === "boolean" ? value.drained : null;
  const configured = typeof value.configured === "boolean" ? value.configured : null;
  const now = String(value.now || "");
  if (
    checked === null
    || succeeded === null
    || failed === null
    || remaining === null
    || drained === null
    || configured === null
    || !Number.isFinite(Date.parse(now))
    || checked !== succeeded + failed
    || checked === 0
    || failed === 0
    || configured !== true
    || drained !== (remaining === 0)
  ) return null;

  return { now, checked, succeeded, failed, remaining, drained, configured };
}

function safeShoppingProviderFailure(response, payload) {
  if (response.status !== 503) return null;
  const code = String(payload?.code || payload?.errorCode || "");
  const contract = SAFE_SHOPPING_PROVIDER_FAILURES.get(code);
  if (!contract) return null;
  const retryAfter = nonNegativeInteger(payload?.retryAfter);
  const sourceStatus = payload?.sourceStatus?.shoppingRank?.status;
  if (sourceStatus !== contract.status || payload?.retryable !== contract.retryable) return null;
  const summary = safeNaverRankCronSummary(payload?.summary);
  return {
    status: 503,
    body: {
      ok: false,
      code,
      errorCode: code,
      message: contract.message,
      retryable: contract.retryable,
      retryAfter: retryAfter === null ? 0 : Math.min(300, retryAfter),
      rankSourceReady: false,
      ...(nonNegativeInteger(payload?.claimed) !== null ? { claimed: nonNegativeInteger(payload.claimed) } : {}),
      ...(summary ? { summary } : {}),
      providerStatus: {
        status: contract.status,
        retryable: contract.retryable,
        retryAfter: retryAfter === null ? 0 : Math.min(300, retryAfter),
      },
      sourceStatus: {
        shoppingRank: { status: contract.status },
      },
    },
  };
}

export function safeErrorPayload(response, text) {
  if (response.status < 500) return null;

  const sensitive = /\b(?:SUPABASE_[A-Z0-9_]+|MISSING_[A-Z0-9_]+|[A-Z][A-Z0-9_]*(?:SECRET|TOKEN|KEY|JWKS)[A-Z0-9_]*)\b/.test(text)
    || /\b(?:secret|token|api[_ -]?key|private[_ -]?key|service[_ -]?role(?:[_ -]?key)?|jwks)\b\s*(?:=|:)\s*\S+/i.test(text);
  let requestId = "";
  let expectedServerResponse = false;
  let safeRankCronFailure = null;
  let safeProviderFailure = null;
  let safeWorkerFailure = null;
  try {
    const payload = JSON.parse(text || "{}");
    const code = String(payload?.code || "");
    const statuses = Object.values(payload?.sourceStatus || {});
    const isExpectedConfigPending = /_NOT_CONFIGURED$/.test(code)
      || statuses.some((item) => item?.status === "not_configured");
    // Handler-authored failures that already carry a person-facing message and
    // a stable code keep it (2026-09-11: tracker-page failures and a
    // disconnected collector both surfaced as the generic server error).
    const handlerCode = code || String(payload?.errorCode || "");
    const isHandlerAuthoredFailure = handlerCode === "NAVER_RANK_TRACKERS_FAILED"
      || handlerCode === "SHOPPING_RANK_SOURCE_UNAVAILABLE"
      || handlerCode === "SEARCH_TREND_SOURCE_FAILED";
    expectedServerResponse = isExpectedConfigPending
      || code === "SERVER_NOT_READY"
      || isHandlerAuthoredFailure
      || isCoupangRankHandlerFailure(response, payload);
    if (SAFE_REQUEST_ID.test(String(payload?.requestId || ""))) requestId = String(payload.requestId);
    if (response.status === 502 && code === NAVER_RANK_CRON_ITEM_FAILURE) {
      safeRankCronFailure = safeNaverRankCronSummary(payload?.summary);
    }
    safeProviderFailure = safeShoppingProviderFailure(response, payload);
    safeWorkerFailure = safeRankWorkerFailure(response, payload);
  } catch {}

  if (safeWorkerFailure && !sensitive) {
    if (requestId) safeWorkerFailure.body.requestId = requestId;
    return safeWorkerFailure;
  }

  if (safeProviderFailure && !sensitive) {
    if (requestId) safeProviderFailure.body.requestId = requestId;
    return safeProviderFailure;
  }
  if (expectedServerResponse && !sensitive) return null;
  if (safeRankCronFailure && !sensitive) {
    return {
      status: 502,
      body: {
        ok: false,
        code: NAVER_RANK_CRON_ITEM_FAILURE,
        message: "일부 네이버 상품 순위 자동 갱신이 실패했습니다.",
        summary: safeRankCronFailure,
        ...(requestId ? { requestId } : {}),
      },
    };
  }

  return {
    status: sensitive ? 503 : 500,
    body: {
      ok: false,
      message: sensitive
        ? "서버 연결이 준비되지 않았습니다. 관리자 설정을 확인해주세요."
        : "서버 처리 중 오류가 발생했습니다.",
      code: sensitive ? "SERVER_CONFIGURATION_PENDING" : "SERVER_ERROR",
      ...(requestId ? { requestId } : {}),
    },
  };
}
