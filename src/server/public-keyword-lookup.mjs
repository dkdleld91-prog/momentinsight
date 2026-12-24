// 로그인 없는 키워드 조회 — GET /api/public/keyword-lookup?keyword=낱말
//
// 네이버 검색광고 키워드 도구 1회로 조회어 자신의 줄(exact)과 연관 키워드(related)를 함께 돌려준다.
// 쇼핑·데이터랩·순위 모듈은 부르지 않는다. 한도 열쇠는 /api/public/related-keywords 와 같은 것이라 두 곳을 합쳐 센다.
import { isIP } from "node:net";
import { normalizeRelatedKeyword } from "./category-source-utils.mjs";
import {
  PUBLIC_DAILY_LIMIT_MESSAGE, PUBLIC_RELATED_LIMITS, PublicRelatedLimitError, consumePublicDailyLimit, createPublicRateConsumer,
} from "./public-related-keywords.mjs";
import { createRelatedKeywordSource } from "./related-keyword-source.mjs";

const MAX_RELATED = 50;
const ROW_FIELDS = ["keyword", "volume", "volumeLabel", "pcVolume", "mobileVolume", "pcVolumeLabel", "mobileVolumeLabel", "clicks", "ctr", "competition"];

// 실패 응답은 이 표의 고정 문구만 내보낸다. 안쪽 오류 글·주소·열쇠는 어디에도 싣지 않는다.
const FAILURES = Object.freeze({
  method_not_allowed: [405, "GET 요청만 가능합니다."],
  closed: [503, "키워드 조회를 잠시 닫아 두었습니다."],
  keyword_required: [400, "60자 이내의 키워드를 입력해주세요."],
  daily_limit: [429, PUBLIC_DAILY_LIMIT_MESSAGE],
  rate_limited: [429, "조회가 몰려 잠시 쉬는 중입니다. 잠시 후 다시 조회해주세요."],
  source_unavailable: [503, "현재 조회를 처리하지 못했습니다. 잠시 후 다시 조회해주세요."],
});

function json(body, status, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: {
    "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", ...headers,
  } });
}

export function keywordLookupFailure(reason, retryAfter) {
  const [status, message] = FAILURES[reason];
  return json({ ok: false, reason, message }, status, {
    ...(status === 405 ? { allow: "GET" } : {}),
    ...(retryAfter ? { "retry-after": String(retryAfter) } : {}),
  });
}

// 끄기: 환경 값 MI_PUBLIC_KEYWORD_ENABLED 가 false 일 때만 닫는다(없거나 다른 값이면 열림).
export function publicKeywordClosed(env = process.env) {
  return String(env.MI_PUBLIC_KEYWORD_ENABLED ?? "").trim().toLowerCase() === "false";
}

// 입력 규칙은 /api/public/related-keywords 와 같다: 하나만, 60자 이내, 제어문자 거절, 앞뒤·연속 공백 정리.
function keywordFrom(url) {
  const raw = new URL(url).searchParams.getAll("keyword");
  if (raw.length !== 1 || raw[0].length > 360 || raw[0].normalize("NFC").replace(/\s+/gu, " ").trim().length > 60
    || /[\u0000-\u001f\u007f]/u.test(raw[0])) return "";
  return normalizeRelatedKeyword(raw[0]);
}

const pick = (row, fields) => Object.fromEntries(fields.map((field) => [field, row[field] ?? null]));

export function createPublicKeywordLookupHandler({ env = process.env, fetchImpl = globalThis.fetch, now = Date.now,
  consume = createPublicRateConsumer({ env, fetchImpl }), loadRows,
} = {}) {
  const source = loadRows || createRelatedKeywordSource({ env, fetchImpl, now, includeExact: true,
    beforeSourceFetch: () => consume("source-minute", "", 60, PUBLIC_RELATED_LIMITS.sourceMinute),
  });

  return async function handleKeywordLookup(request, { clientIp = "" } = {}) {
    if (request.method !== "GET") return keywordLookupFailure("method_not_allowed");
    if (publicKeywordClosed(env)) return keywordLookupFailure("closed");
    const keyword = keywordFrom(request.url);
    if (!keyword) return keywordLookupFailure("keyword_required");
    if (!isIP(clientIp)) return keywordLookupFailure("source_unavailable", 60);
    try {
      await consume("ip-minute", clientIp, 60, PUBLIC_RELATED_LIMITS.ipMinute);
      await consumePublicDailyLimit(consume, clientIp);
      await consume("all-hour", "", 3600, PUBLIC_RELATED_LIMITS.globalHour);
      const startedAt = now();
      const { exact, related } = await source(keyword);
      return json({
        ok: true, keyword, checkedAt: new Date(startedAt).toISOString(), source: "naver_searchad_keywordstool",
        exact: exact ? pick(exact, [...ROW_FIELDS, "adDepth"]) : null,
        related: related.slice(0, MAX_RELATED).map((row) => pick(row, ROW_FIELDS)),
      }, 200);
    } catch (error) {
      const retryAfter = error instanceof PublicRelatedLimitError ? error.retryAfter : 60;
      if (error instanceof PublicRelatedLimitError && error.code === "daily_limit") return keywordLookupFailure("daily_limit", retryAfter);
      if (error instanceof PublicRelatedLimitError && error.code === "rate_limited"
        || ["rate_limited", "source_cooldown"].includes(error?.message)) return keywordLookupFailure("rate_limited", retryAfter);
      return keywordLookupFailure("source_unavailable", retryAfter);
    }
  };
}

export const handlePublicKeywordLookup = createPublicKeywordLookupHandler();
