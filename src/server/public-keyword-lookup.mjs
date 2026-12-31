// 로그인 없는 키워드 조회 — GET /api/public/keyword-lookup?keyword=낱말
//
// 네이버 검색광고 키워드 도구 1회로 조회어 자신의 줄(exact)과 연관 키워드(related)를 함께 돌려준다.
// compare=낱말 을 네 개까지 더 받아 같은 조회 1번으로 견준다. 입찰가·견줌·글 수는 public-keyword-extras 가 맡고, 실패하면 그 칸만 null 이다.
// 쇼핑·데이터랩·순위 모듈은 부르지 않는다. 한도 열쇠는 /api/public/related-keywords 와 같은 것이라 두 곳을 합쳐 센다.
import { isIP } from "node:net";
import { normalizeRelatedKeyword, relatedKeywordKey } from "./category-source-utils.mjs";
import { PUBLIC_COMPARE_MAX, createPublicKeywordExtras } from "./public-keyword-extras.mjs";
import {
  PUBLIC_DAILY_LIMIT_MESSAGE, PUBLIC_RELATED_LIMITS, PublicRelatedLimitError, consumePublicDailyLimit, createPublicRateConsumer, publicKeywordClosed,
} from "./public-related-keywords.mjs";
import { createRelatedKeywordSource } from "./related-keyword-source.mjs";

const MAX_RELATED = 50;
const ANSWER_BUDGET_MS = 10_000; // 화면은 12초에 끊는다. 덧붙이는 자료는 남은 시간 안에서만 기다린다.
const ROW_FIELDS = ["keyword", "volume", "volumeLabel", "pcVolume", "mobileVolume", "pcVolumeLabel", "mobileVolumeLabel", "clicks", "ctr", "competition"];

// 실패 응답은 이 표의 고정 문구만 내보낸다. 안쪽 오류 글·주소·열쇠는 어디에도 싣지 않는다.
const FAILURES = Object.freeze({
  method_not_allowed: [405, "GET 요청만 가능합니다."],
  closed: [503, "키워드 조회를 잠시 닫아 두었습니다."],
  keyword_required: [400, "60자 이내의 키워드를 입력해주세요."],
  too_many: [400, "한 번에 5개까지 조회할 수 있습니다."],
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

// 입력 규칙은 /api/public/related-keywords 와 같다: 하나만, 60자 이내, 제어문자 거절, 앞뒤·연속 공백 정리.
// 쉼표는 네이버 키워드 도구가 낱말을 나누는 글자라 낱말 안에 둘 수 없다(한 칸에 여러 낱말을 넣어 한도를 피하지 못하게).
function cleanKeyword(raw) {
  if (raw.length > 360 || /[,，]/u.test(raw) || raw.normalize("NFC").replace(/\s+/gu, " ").trim().length > 60 || /[\u0000-\u001f\u007f]/u.test(raw)) return "";
  return normalizeRelatedKeyword(raw);
}
function keywordFrom(url) {
  const raw = new URL(url).searchParams.getAll("keyword");
  return raw.length === 1 ? cleanKeyword(raw[0]) : "";
}
// 견줄 낱말. 잘못된 낱말이 하나라도 있으면 null(요청 전체를 돌려보낸다). 띄어쓰기·대소문자만 다른 같은 말은 한 번만 센다.
function compareFrom(url, keyword) {
  const words = [];
  const seen = new Set([relatedKeywordKey(keyword)]);
  for (const raw of new URL(url).searchParams.getAll("compare")) {
    const word = cleanKeyword(raw);
    if (!word) return null;
    if (seen.has(relatedKeywordKey(word))) continue;
    seen.add(relatedKeywordKey(word));
    words.push(word);
  }
  return words;
}

const pick = (row, fields) => Object.fromEntries(fields.map((field) => [field, row[field] ?? null]));

export function createPublicKeywordLookupHandler({ env = process.env, fetchImpl = globalThis.fetch, now = Date.now,
  consume = createPublicRateConsumer({ env, fetchImpl }), loadRows,
  loadExtras = createPublicKeywordExtras({ env, fetchImpl, now, consume }),
} = {}) {
  const source = loadRows || createRelatedKeywordSource({ env, fetchImpl, now, includeExact: true,
    beforeSourceFetch: () => consume("source-minute", "", 60, PUBLIC_RELATED_LIMITS.sourceMinute),
  });

  return async function handleKeywordLookup(request, { clientIp = "" } = {}) {
    if (request.method !== "GET") return keywordLookupFailure("method_not_allowed");
    const arrivedAt = now();
    if (publicKeywordClosed(env)) return keywordLookupFailure("closed");
    const keyword = keywordFrom(request.url);
    if (!keyword) return keywordLookupFailure("keyword_required");
    const others = compareFrom(request.url, keyword);
    if (!others) return keywordLookupFailure("keyword_required");
    if (others.length > PUBLIC_COMPARE_MAX) return keywordLookupFailure("too_many");
    if (!isIP(clientIp)) return keywordLookupFailure("source_unavailable", 60);
    try {
      await consume("ip-minute", clientIp, 60, PUBLIC_RELATED_LIMITS.ipMinute);
      await consumePublicDailyLimit(consume, clientIp);
      await consume("all-hour", "", 3600, PUBLIC_RELATED_LIMITS.globalHour);
      const startedAt = now();
      const { exact, related } = await source(keyword);
      const words = [keyword, ...others];
      // 덧붙이는 자료가 어떻게 되든 월 검색수와 연관 키워드는 나간다.
      const extras = await Promise.resolve().then(() => loadExtras(words, exact, ANSWER_BUDGET_MS - (now() - arrivedAt))).catch(() => null);
      return json({
        ok: true, keyword, words, checkedAt: new Date(startedAt).toISOString(), source: "naver_searchad_keywordstool",
        exact: exact ? pick(exact, [...ROW_FIELDS, "adDepth"]) : null,
        related: related.slice(0, MAX_RELATED).map((row) => pick(row, ROW_FIELDS)),
        bids: extras?.bids ?? null, compare: extras ? extras.compare : others.length ? null : [], content: extras?.content ?? null,
        missing: extras ? extras.missing : ["bids", ...(others.length ? ["compare"] : []), "content"], keep: extras?.keep === true,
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
