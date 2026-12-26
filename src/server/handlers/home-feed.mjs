// 시장 홈 피드 — 운영 홈(admin)과 광고주 대시보드(client)가 함께 쓰는 읽기 전용 집계.
//
// 이 파일은 순위추적 수집·판정에 절대 관여하지 않는다.
//   - naver_rank_trackers / naver_rank_snapshots 는 select 만 한다(insert/update/delete/RPC 금지).
//   - 순위 관련 잠금 파일은 import 만 하고 수정하지 않는다.
//   - 새 외부 호출(뉴스·데이터랩·검색광고)은 전부 자체 타임아웃·메모리 캐시를 가져
//     실패하더라도 순위 수집과 자원을 다투지 않는다.
//
// 응답은 섹션별로 독립이다. 한 섹션이 실패해도 다른 섹션은 그대로 채워지고,
// 실패한 섹션만 { ok: false, reason } 으로 내려간다. 화면은 그 자리에 빈 상태를 그린다.
import crypto from "node:crypto";
import { withSupabase } from "@supabase/server";

import { corsHeaders, protectedJson } from "../security.mjs";
import {
  naverApiErrorMessage,
  naverApiProviderConfig,
  naverDatalabRequest,
} from "../naver-api-hub.mjs";
import { fetchHubSearch, mapWithLimit, plainNewsActive, searchLimitsActive } from "../naver-search-limits.mjs";
import { RANK_NEVER_FOUND_MIN_CHECKS } from "../naver-rank-requeue.mjs";
import { datalabAllowedForRole } from "../datalab-access.mjs";
import { trialSampleRankRows } from "../trial-sample-trackers.mjs";

const SEARCHAD_BASE_URL = "https://api.searchad.naver.com";

const NEWS_CACHE_TTL_MS = 60 * 60 * 1000; // 기사 1시간
const METRIC_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 지표·키워드 뉴스 24시간
const NEWS_FETCH_TIMEOUT_MS = 4000;
const SEARCHAD_TIMEOUT_MS = 4000;
const DATALAB_TIMEOUT_MS = 6000;
const HANDLER_BUDGET_MS = 15000; // 화면 miFetch 기본 타임아웃(20초)보다 짧게 — 초과분은 부분 결과

const VOLUME_KEYWORD_LIMIT = 20; // 비용 보호: 검색량 조회는 최대 20개
const KEYWORD_NEWS_LIMIT = 6;
const NEWS_ITEMS_PER_QUERY = 30; // 2027-01-25 부터는 naver-search-limits 가 20 으로 줄여 보낸다(네이버 공지 2366)
const NEWS_CONCURRENCY = 6; // 17개를 한꺼번에 보내지 않는다(초당 상한은 naver-search-limits 가 따로 지킨다). 묻는 횟수는 그대로다
const NEWS_BATCH_BUDGET_MS = 8000; // 이 시간이 지나면 아직 안 보낸 검색은 보내지 않는다(네이버가 느려도 화면 15초 안에 끝나게)
const NEWS_RETRY_HOLD_MS = 10 * 60 * 1000; // 기사를 못 모았으면 10분은 다시 묻지 않는다(화면을 열 때마다 17건씩 나가지 않게)
const DATALAB_GROUP_LIMIT = 5; // 데이터랩은 keywordGroups 5개를 넘기면 400
const SEARCHAD_CONCURRENCY = 2;
const SEARCHAD_GAP_MS = 120;
const RANK_SWING_MIN_DELTA = 10;
const RANK_SWING_LIMIT = 6;

// ── 기사 규칙 ────────────────────────────────────────────────────
export const NAVER_NEWS_QUERIES = ['"네이버 커머스"', '"네이버쇼핑"', '"스마트스토어"'];
export const COUPANG_NEWS_QUERIES = [
  '"쿠팡"',
  '"쿠팡" 입점',
  '"쿠팡 정산"',
  '"쿠팡" "셀러"',
  '"쿠팡" 수수료',
  '"쿠팡" 판매자',
];

const COMMERCE_CONTEXT_RE = /셀러|판매자|입점|수수료|정산|물류|배송|풀필먼트|커머스|쇼핑|마켓플레이스|이커머스|스마트스토어|오픈마켓|유통|납품|가격비교|검색 ?광고|공정위|거래액|플랫폼/;
const COMMERCE_EXCLUDE_RE = /드라마|배우|영화|예능|OTT|아이돌|가수|앨범|콘서트|시청률|야구|축구|파병|국방|외교|로또|코인|쿠팡이츠|쿠팡플레이|와우 ?히어로|쿠팡친구|쿠팡맨|도로|개통|화재 진압|최대 \d+% ?할인|할인전|기념 이벤트/;
// 11번가·G마켓(오픈마켓) — 2026-09-06 대표 요청. 셀러 영향 기사만(쿠팡과 같은 셀러 문맥·PR 배제 규칙).
// 2026-09-07: 전체보기(/news)에서 11번가·G마켓을 나눠 보이도록 각각 수집한다. 홈 패널·로그인 화면의 "11번가 · G마켓" 칸은 둘을 합친 openmarket 을 그대로 쓴다.
export const ELEVENST_NEWS_QUERIES = ['"11번가" 셀러', '"11번가" 판매자', '"11번가" 수수료', '"11번가" 정산'];
export const GMARKET_NEWS_QUERIES = ['"G마켓" 셀러', '"G마켓" 판매자', '"G마켓" 수수료', '"지마켓" 정산'];
export const OPENMARKET_NEWS_QUERIES = [...ELEVENST_NEWS_QUERIES, ...GMARKET_NEWS_QUERIES];
const ELEVENST_TITLE_RE = /11번가/;
const GMARKET_TITLE_RE = /G마켓|지마켓|옥션/;
const OPENMARKET_TITLE_RE = /11번가|G마켓|지마켓|옥션/;
const NAVER_TITLE_RE = /네이버|스마트스토어/;
const COUPANG_SELLER_RE = /셀러|판매자|입점|수수료|정산|납품|마켓플레이스|공정위|규제|법안|검색|노출|리뷰|광고|가격|플랫폼|이커머스|커머스|유통업계|점유율|거래액/;
const COUPANG_PR_RE = /로지스틱스|CLS|봉사|기부|후원|지원|채용|인재|어워즈|선정|새단장|장학|캠페인/;
// 셀러 영향 신호(강): 있으면 홍보성 표현이 섞여도 남긴다. 없고 홍보성(적립·포인트·팝업·새단장 등)만 있으면 버린다.
// 2026-09-06 대표 지시: 우리(셀러)에게 영향 있을 법안·규제·이커머스 기사만, 필요 없는 기사는 제외.
const SELLER_STRONG_RE = /정산|수수료|입점|판매자|셀러|규제|법안|공정위|과징금|광고비|물류비|배송비|정책|약관|알고리즘|플랫폼법|온플법|유통법|중복규제|현장조사|지위남용|납품|거래액|점유율|제재|고발/;
const PROMO_RE = /적립|페이백|포인트|증권|카드사|이벤트|경품|팝업|쿠폰|할인 ?혜택|새단장|런칭|출시 기념|공식 ?스토어|리뉴얼/;
const NAVER_SELLER_RE = /셀러|판매자|입점|수수료|정산|납품|마켓플레이스|공정위|규제|법안|검색|노출|리뷰|광고|가격|플랫폼|이커머스|커머스|유통업계|점유율|거래액|스마트스토어|멤버십|배송|물류|알고리즘|정책|약관|과징금|경쟁|추격|연합|제휴|장보기|풀필먼트/;
const TOPIC_KEYWORDS = ["정산", "수수료", "물류", "규제", "광고", "시장", "결제", "기획전", "커머스"];

const NEWS_WINDOW_DAYS = 7;
const DEDUPE_KEY_LENGTH = 22;
const LIST_ITEM_LIMIT = 3;

// 모듈 스코프 메모리 캐시. 마이그레이션·캐시 테이블 없이 인스턴스 수명 동안만 산다.
const TRIAL_SAMPLE_METRICS_SCOPE = "trial-sample";
const newsCache = new Map();
const NEWS_CACHE_KEY = "market-news";
let newsRetryAt = 0;
let newsPending = null;
const metricCache = new Map();

function cacheRead(store, key, ttlMs, nowMs) {
  const hit = store.get(key);
  if (!hit) return { fresh: null, stale: null };
  if (nowMs - hit.storedAt <= ttlMs) return { fresh: hit.value, stale: hit.value };
  return { fresh: null, stale: hit.value };
}

function cacheWrite(store, key, value, nowMs) {
  store.set(key, { storedAt: nowMs, value });
  return value;
}

export function resetHomeFeedCaches() {
  newsCache.clear();
  metricCache.clear();
  newsRetryAt = 0;
  newsPending = null;
}

// ── 순수 함수: 문자열·기사 ────────────────────────────────────────
export function stripHtml(value) {
  return String(value || "")
    .replace(/<[^>]*>/g, "")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function dedupeKey(title) {
  return String(title || "").replace(/\s+/g, "").slice(0, DEDUPE_KEY_LENGTH);
}

export function articleTopic(title) {
  const text = String(title || "");
  return TOPIC_KEYWORDS.find((topic) => text.includes(topic)) || "";
}

export function sourceHost(link) {
  try {
    return new URL(String(link || "")).host.replace(/^www\./, "");
  } catch {
    return "";
  }
}

export function isWithinWindow(publishedMs, nowMs, days = NEWS_WINDOW_DAYS) {
  if (!Number.isFinite(publishedMs)) return false;
  if (publishedMs > nowMs + 60 * 60 * 1000) return false; // 미래 날짜는 버린다
  return nowMs - publishedMs <= days * 24 * 60 * 60 * 1000;
}

export function passesBrandTitleGate(brand, title) {
  const text = String(title || "");
  // 셀러 영향 신호 없이 홍보성 표현만 있는 기사(적립·팝업·새단장 등)는 브랜드와 무관하게 버린다.
  if (!SELLER_STRONG_RE.test(text) && PROMO_RE.test(text)) return false;
  if (brand === "naver") return NAVER_TITLE_RE.test(text) && NAVER_SELLER_RE.test(text);
  if (brand === "coupang") {
    return text.includes("쿠팡") && COUPANG_SELLER_RE.test(text) && !COUPANG_PR_RE.test(text);
  }
  if (brand === "openmarket") {
    return OPENMARKET_TITLE_RE.test(text) && COUPANG_SELLER_RE.test(text) && !COUPANG_PR_RE.test(text);
  }
  if (brand === "elevenst") {
    return ELEVENST_TITLE_RE.test(text) && COUPANG_SELLER_RE.test(text) && !COUPANG_PR_RE.test(text);
  }
  if (brand === "gmarket") {
    return GMARKET_TITLE_RE.test(text) && COUPANG_SELLER_RE.test(text) && !COUPANG_PR_RE.test(text);
  }
  return false;
}

export function passesCommerceGate(title, description) {
  const text = `${String(title || "")} ${String(description || "")}`;
  if (!COMMERCE_CONTEXT_RE.test(text)) return false;
  if (COMMERCE_EXCLUDE_RE.test(text)) return false;
  return true;
}

// 질의 순서를 우선하고, 같은 질의 안에서는 API 반환 순서(=관련도)를 우선한다.
// 그 다음 중복을 제거한다. 결과 배열의 0번이 곧 관련도 1위다.
// 같은 사건을 다르게 쓴 제목(같은 보도자료를 받아쓴 기사 여러 건)을 한 건만 남긴다. 낱말 겹침 비율 ≥ 0.5 = 같은 기사.
const TITLE_STOP_RE = /^(네이버|쿠팡|11번가|g마켓|지마켓|옥션|기사|뉴스|단독|속보|기획|종합)/;
const TITLE_PARTICLE_RE = /(에서|으로|에게|부터|까지|서|에|은|는|이|가|을|를|도|로|와|과)$/;
function normalizeToken(token) {
  let text = String(token || "").replace(/챗gpt/g, "chatgpt");
  if (text.length > 2) text = text.replace(TITLE_PARTICLE_RE, "");
  return text;
}
export function titleTokens(title) {
  return new Set(String(title || "").toLowerCase().replace(/[^0-9a-z가-힣\s]/g, " ").split(/\s+/).map(normalizeToken).filter((token) => token.length >= 2 && !TITLE_STOP_RE.test(token)));
}
// 같은 날 나온 기사는 낱말 2개만 겹쳐도 같은 보도자료로 본다(다른 날이면 3개).
export function similarTitles(a, b, aMs = NaN, bMs = NaN) {
  const left = titleTokens(a);
  const right = titleTokens(b);
  if (left.size < 3 || right.size < 3) return false;
  let shared = 0;
  for (const token of left) if (right.has(token)) shared += 1;
  const sameDay = Number.isFinite(aMs) && Number.isFinite(bMs) && Math.abs(aMs - bMs) < 24 * 60 * 60 * 1000;
  const need = sameDay ? 2 : 3;
  return shared >= need && shared / Math.min(left.size, right.size) >= 0.5;
}

export function collectArticles(brand, groups, nowMs) {
  const seen = new Set();
  const articles = [];
  groups.forEach((items, queryIndex) => {
    (Array.isArray(items) ? items : []).forEach((item, itemIndex) => {
      const title = stripHtml(item?.title);
      const description = stripHtml(item?.description);
      if (!title) return;
      const publishedMs = Date.parse(item?.pubDate || "");
      if (!isWithinWindow(publishedMs, nowMs)) return;
      if (!passesBrandTitleGate(brand, title)) return;
      if (!passesCommerceGate(title, description)) return;
      const key = dedupeKey(title);
      if (!key || seen.has(key)) return;
      seen.add(key);
      if (articles.some((kept) => similarTitles(kept.title, title, kept.publishedMs, publishedMs))) return;
      const link = String(item?.originallink || item?.link || "");
      articles.push({
        title,
        link,
        source: sourceHost(item?.originallink || item?.link),
        publishedAt: new Date(publishedMs).toISOString(),
        publishedMs,
        topic: articleTopic(title),
        queryIndex,
        itemIndex,
      });
    });
  });
  return articles;
}

// 리드 = 관련도 1위(질의 순서 → 반환 순서). 동률이면 최신.
export function selectLead(articles) {
  if (!articles.length) return null;
  let lead = articles[0];
  for (const candidate of articles) {
    const sameRank = candidate.queryIndex === lead.queryIndex && candidate.itemIndex === lead.itemIndex;
    const better = candidate.queryIndex < lead.queryIndex
      || (candidate.queryIndex === lead.queryIndex && candidate.itemIndex < lead.itemIndex);
    if (better || (sameRank && candidate.publishedMs > lead.publishedMs)) lead = candidate;
  }
  return lead;
}

export function buildBrandSection(brand, groups, nowMs) {
  const articles = collectArticles(brand, groups, nowMs);
  const lead = selectLead(articles);
  const rest = articles
    .filter((article) => article !== lead)
    .sort((a, b) => b.publishedMs - a.publishedMs)
    .slice(0, LIST_ITEM_LIMIT);
  return {
    count7d: articles.length,
    lead: lead ? publicArticle(lead) : null,
    items: rest.map(publicArticle),
    // 공개 /news 페이지용 7일치 전체(최신순). 홈 패널·로그인 뉴스 화면은 lead·items만 쓴다.
    all: articles.slice().sort((a, b) => b.publishedMs - a.publishedMs).map(publicArticle),
  };
}

function publicArticle(article) {
  return {
    title: article.title,
    link: article.link,
    source: article.source,
    publishedAt: article.publishedAt,
    topic: article.topic,
  };
}

// ── 순수 함수: 주간 검색 트렌드 ──────────────────────────────────
// 데이터랩 주간 버킷은 시작일 기준이다. 오늘이 포함된 주는 아직 덜 쌓였으므로
// 그대로 비교하면 모든 키워드가 급락한 것처럼 보인다. 완결된 주만 쓴다.
export function weekIsComplete(period, nowMs) {
  const startMs = Date.parse(`${String(period || "")}T00:00:00Z`);
  if (!Number.isFinite(startMs)) return false;
  return startMs + 7 * 24 * 60 * 60 * 1000 <= nowMs;
}

export function completeWeeklyPoints(dataPoints, nowMs) {
  return (Array.isArray(dataPoints) ? dataPoints : []).filter((point) => weekIsComplete(point?.period, nowMs));
}

export function weeklyChangePct(dataPoints, nowMs) {
  const complete = completeWeeklyPoints(dataPoints, nowMs);
  if (complete.length < 2) return null;
  const last = Number(complete[complete.length - 1]?.ratio || 0);
  const prev = Number(complete[complete.length - 2]?.ratio || 0);
  if (!(prev > 0)) return null;
  return Math.round(((last - prev) / prev) * 1000) / 10;
}

export function chunk(list, size) {
  const source = Array.isArray(list) ? list : [];
  const out = [];
  for (let index = 0; index < source.length; index += size) out.push(source.slice(index, index + size));
  return out;
}

// ── 순수 함수: 검색량 파싱(검색광고 "< 10" 규약을 그대로 따른다) ──
export function parseSearchCount(value) {
  if (typeof value === "number") return value;
  const text = String(value || "").trim();
  if (!text) return 0;
  if (text.includes("<")) return 0;
  return Number(text.replace(/,/g, "")) || 0;
}

// PC·모바일 중 하나라도 검색광고가 "< 10"(10 미만)으로 준 값이면, 합계는 정확한 수가 아니라 아래 한계다
// ("< 10"을 0으로 더하므로). 화면이 "1,230+" / "20 미만"처럼 범위로 보여 주게 표시한다(Codex 검토 2026-11-13).
export function volumeIsLowerBound(item) {
  if (!item) return false;
  return [item.monthlyPcQcCnt, item.monthlyMobileQcCnt].some((value) => String(value ?? "").includes("<"));
}

export function monthlyVolumeOf(item) {
  if (!item) return null;
  return parseSearchCount(item.monthlyPcQcCnt) + parseSearchCount(item.monthlyMobileQcCnt);
}

// ── 순수 함수: 순위(읽기 전용 집계) ──────────────────────────────
export function normalizeAgencyCode(value) {
  return String(value || "").trim().toLowerCase();
}

export function agencyCodeScope(agencyCode, env = process.env) {
  const primary = normalizeAgencyCode(env.MI_PRIMARY_AGENCY_CODE || "mml93-a01");
  const legacy = String(env.MI_LEGACY_AGENCY_CODES || "")
    .split(",")
    .map((value) => normalizeAgencyCode(value))
    .filter(Boolean);
  const code = normalizeAgencyCode(agencyCode);
  if (!code) return [];
  const canonical = legacy.includes(code) ? primary : code;
  const scope = [canonical];
  if (canonical === primary) scope.push(...legacy);
  return [...new Set(scope.filter(Boolean))];
}

// 원부 미매칭은 이 저장소의 기존 규약(neverFound)을 그대로 쓴다.
// naver_rank_trackers 에는 매칭 전용 컬럼이 없다.
export function trackerNeverFound(tracker) {
  return Number(tracker?.check_count || 0) >= RANK_NEVER_FOUND_MIN_CHECKS
    && Number(tracker?.found_count || 0) === 0;
}

function dayKey(value) {
  const ms = Date.parse(String(value || ""));
  if (!Number.isFinite(ms)) return "";
  return new Date(ms).toISOString().slice(0, 10);
}

// 트래커별로 최신 2일치 스냅샷을 뽑아 어제 대비 변동을 만든다.
export function latestTwoDayRanks(snapshots) {
  const byTracker = new Map();
  for (const snapshot of Array.isArray(snapshots) ? snapshots : []) {
    const trackerId = snapshot?.tracker_id;
    if (!trackerId) continue;
    const day = dayKey(snapshot?.checked_at);
    if (!day) continue;
    if (!byTracker.has(trackerId)) byTracker.set(trackerId, new Map());
    const days = byTracker.get(trackerId);
    const existing = days.get(day);
    const checkedMs = Date.parse(snapshot.checked_at);
    if (!existing || checkedMs > existing.checkedMs) {
      days.set(day, {
        checkedMs,
        // rank 0 은 "검사 범위 안에서 못 찾음"이라 순위가 아니다 — 급변·요약 비교에서 제외한다.
        rank: Number.isFinite(Number(snapshot.rank)) && Number(snapshot.rank) >= 1 ? Number(snapshot.rank) : null,
        matched: snapshot.matched === true,
      });
    }
  }
  const out = new Map();
  for (const [trackerId, days] of byTracker) {
    const ordered = [...days.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1)).map((entry) => entry[1]);
    out.set(trackerId, { latest: ordered[0] || null, previous: ordered[1] || null });
  }
  return out;
}

export function computeRankSwings(trackers, snapshots, limit = RANK_SWING_LIMIT) {
  const ranks = latestTwoDayRanks(snapshots);
  const swings = [];
  for (const tracker of Array.isArray(trackers) ? trackers : []) {
    const pair = ranks.get(tracker?.id);
    if (!pair?.latest || !pair?.previous) continue;
    const toRank = pair.latest.rank;
    const fromRank = pair.previous.rank;
    if (!Number.isFinite(toRank) || !Number.isFinite(fromRank)) continue;
    const delta = fromRank - toRank; // 양수 = 순위 상승
    if (Math.abs(delta) < RANK_SWING_MIN_DELTA) continue;
    swings.push({
      accountCode: tracker.agency_code || "",
      keyword: tracker.keyword || "",
      fromRank,
      toRank,
      delta,
    });
  }
  return swings.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta)).slice(0, limit);
}

export function computeRankSummary(trackers, snapshots) {
  const ranks = latestTwoDayRanks(snapshots);
  const list = Array.isArray(trackers) ? trackers : [];
  let up = 0;
  let down = 0;
  let unchanged = 0;
  let unmatched = 0;
  let lastCollectedMs = 0;
  for (const tracker of list) {
    if (trackerNeverFound(tracker)) unmatched += 1;
    const checkedMs = Date.parse(String(tracker?.last_checked_at || ""));
    if (Number.isFinite(checkedMs) && checkedMs > lastCollectedMs) lastCollectedMs = checkedMs;
    const pair = ranks.get(tracker?.id);
    if (!pair?.latest || !pair?.previous) continue;
    const toRank = pair.latest.rank;
    const fromRank = pair.previous.rank;
    if (!Number.isFinite(toRank) || !Number.isFinite(fromRank)) continue;
    if (toRank < fromRank) up += 1;
    else if (toRank > fromRank) down += 1;
    else unchanged += 1;
  }
  return {
    trackedCount: list.length,
    up,
    down,
    unchanged,
    unmatched,
    lastCollectedAt: lastCollectedMs ? new Date(lastCollectedMs).toISOString() : null,
  };
}

// ── 역할·대상 판정 ───────────────────────────────────────────────
// 세션 게이트가 심어 준 헤더만 신뢰한다. 쿼리스트링으로는 대상을 바꿀 수 없다.
export function resolveScope(request, env = process.env) {
  const role = String(request.headers.get("x-mi-session-role") || "").trim().toLowerCase();
  const headerCode = normalizeAgencyCode(request.headers.get("x-mi-agency-code") || "");
  const teamCode = normalizeAgencyCode(request.headers.get("x-mi-team-code") || "");
  const primary = normalizeAgencyCode(env.MI_PRIMARY_AGENCY_CODE || "mml93-a01");
  const ownerSession = role === "owner"
    && normalizeAgencyCode(request.headers.get("x-mi-owner-agency-code") || "") === primary;

  if (role === "client") return { ok: true, role, accountCode: headerCode };
  if (role === "team") return { ok: true, role, accountCode: headerCode || teamCode };
  if (role === "owner") {
    const placeholder = !headerCode || headerCode === "owner-session" || headerCode === "session";
    // 총관리자가 대상을 비우면("총관리자 내부") 본인 내부 계정(primary)의 추적 키워드를 집계한다.
    return { ok: true, role, accountCode: placeholder && ownerSession ? primary : headerCode };
  }
  return { ok: false, role: "", accountCode: "" };
}

// ── 외부 호출 ────────────────────────────────────────────────────
function withTimeout(ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return { signal: controller.signal, done: () => clearTimeout(timer) };
}

async function searchNews(config, query, display, nowMs = Date.now()) {
  const params = new URLSearchParams({ query, sort: "sim", display: String(display), start: "1" });
  const guard = withTimeout(NEWS_FETCH_TIMEOUT_MS);
  try {
    const { response } = await fetchHubSearch(config, "news", params, { signal: guard.signal, nowMs });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(naverApiErrorMessage(payload, `HTTP ${response.status}`));
    return Array.isArray(payload?.items) ? payload.items : [];
  } finally {
    guard.done();
  }
}

async function loadNewsSection(config, nowMs) {
  const cached = cacheRead(newsCache, NEWS_CACHE_KEY, NEWS_CACHE_TTL_MS, nowMs);
  if (cached.fresh) return cached.fresh;
  if (nowMs < newsRetryAt) return cached.stale || { ok: false, reason: "news_retry_wait" };
  // 같은 순간에 여러 화면이 열려도 네이버에는 한 번만 묻는다.
  if (!newsPending) {
    const pending = collectNews(config, nowMs, cached).finally(() => { if (newsPending === pending) newsPending = null; });
    newsPending = pending;
  }
  return newsPending;
}

async function collectNews(config, nowMs, cached) {
  try {
    // 적용일(2027-01-25) 전에는 지금처럼 17개를 한꺼번에 보낸다. 새 규칙이 켜지면 6개씩 보내고 8초가 지나면
    // 아직 안 보낸 검색은 보내지 않는다(초당 상한은 naver-search-limits 가 따로 지킨다). 결과 순서는 질의 순서 그대로다.
    const limited = searchLimitsActive(nowMs);
    const batchStartedAt = Date.now();
    const groups = [NAVER_NEWS_QUERIES, COUPANG_NEWS_QUERIES, ELEVENST_NEWS_QUERIES, GMARKET_NEWS_QUERIES];
    const jobs = groups.flatMap((queries, group) => queries.map((query) => ({ group, query })));
    const answers = await mapWithLimit(jobs, limited ? NEWS_CONCURRENCY : jobs.length, ({ query }) => (
      limited && Date.now() - batchStartedAt > NEWS_BATCH_BUDGET_MS
        ? null
        : searchNews(config, query, NEWS_ITEMS_PER_QUERY, nowMs).catch(() => null)
    ));
    // 검색이 하나도 답하지 못했으면 실패다. 빈 결과를 1시간 동안 '성공'으로 남기지 않고 10분 뒤 다시 묻는다.
    if (answers.every((answer) => answer === null)) {
      newsRetryAt = nowMs + NEWS_RETRY_HOLD_MS;
      return cached.stale || { ok: false, reason: "news_unavailable" };
    }
    const [naverGroups, coupangGroups, elevenstGroups, gmarketGroups] = groups.map((_, group) => (
      answers.filter((_, index) => jobs[index].group === group).map((answer) => answer || [])
    ));
    const naver = buildBrandSection("naver", naverGroups, nowMs);
    const coupang = buildBrandSection("coupang", coupangGroups, nowMs);
    const elevenst = buildBrandSection("elevenst", elevenstGroups, nowMs);
    const gmarket = buildBrandSection("gmarket", gmarketGroups, nowMs);
    // 합본(11번가 · G마켓): 홈 패널·로그인 화면 칸용. 추가 호출 없이 같은 결과를 다시 거른다.
    const openmarket = buildBrandSection("openmarket", [...elevenstGroups, ...gmarketGroups], nowMs);
    if (!naver.count7d && !coupang.count7d && !openmarket.count7d && cached.stale) {
      // 이번에 거른 기사가 없으면 예전 기사로 답하고, 화면을 열 때마다 17건씩 다시 묻지 않게 10분 쉰다.
      newsRetryAt = nowMs + NEWS_RETRY_HOLD_MS;
      return cached.stale;
    }
    return cacheWrite(newsCache, NEWS_CACHE_KEY, {
      ok: true,
      updatedAt: new Date(nowMs).toISOString(),
      naver,
      coupang,
      openmarket,
      elevenst,
      gmarket,
    }, nowMs);
  } catch (error) {
    newsRetryAt = nowMs + NEWS_RETRY_HOLD_MS;
    if (cached.stale) return cached.stale;
    return { ok: false, reason: String(error?.message || "news_unavailable") };
  }
}

function searchAdConfigured(env) {
  return Boolean(env.NAVER_SEARCHAD_API_KEY && env.NAVER_SEARCHAD_SECRET_KEY && env.NAVER_SEARCHAD_CUSTOMER_ID);
}

function searchAdHeaders(env, method, path) {
  const timestamp = String(Date.now());
  const signature = crypto
    .createHmac("sha256", env.NAVER_SEARCHAD_SECRET_KEY)
    .update(`${timestamp}.${method}.${path}`)
    .digest("base64");
  return {
    "Content-Type": "application/json; charset=UTF-8",
    "X-Timestamp": timestamp,
    "X-API-KEY": env.NAVER_SEARCHAD_API_KEY,
    "X-Customer": String(env.NAVER_SEARCHAD_CUSTOMER_ID),
    "X-Signature": signature,
  };
}

async function searchAdVolume(env, keyword) {
  const path = "/keywordstool";
  const params = new URLSearchParams({ hintKeywords: keyword.replace(/\s/g, ""), showDetail: "1" });
  const guard = withTimeout(SEARCHAD_TIMEOUT_MS);
  try {
    const response = await fetch(`${SEARCHAD_BASE_URL}${path}?${params.toString()}`, {
      method: "GET",
      headers: searchAdHeaders(env, "GET", path),
      signal: guard.signal,
    });
    if (!response.ok) return null;
    const payload = await response.json().catch(() => ({}));
    const list = Array.isArray(payload?.keywordList) ? payload.keywordList : [];
    const compare = (value) => String(value || "").replace(/\s/g, "").toLowerCase();
    const exact = list.find((item) => compare(item.relKeyword) === compare(keyword));
    if (!exact) return null;
    return { volume: monthlyVolumeOf(exact), lowerBound: volumeIsLowerBound(exact) };
  } catch {
    return null;
  } finally {
    guard.done();
  }
}

// 검색광고는 동시성 2 · 간격 120ms 로만 두드린다(순위 수집 쿼터와 분리된 별도 API).
async function collectVolumes(env, keywords, deadlineMs) {
  const volumes = new Map();
  if (!searchAdConfigured(env)) return volumes;
  const queue = [...keywords];
  const workers = Array.from({ length: Math.min(SEARCHAD_CONCURRENCY, queue.length) }, async () => {
    while (queue.length) {
      if (Date.now() > deadlineMs) return;
      const keyword = queue.shift();
      const volume = await searchAdVolume(env, keyword);
      if (volume !== null) volumes.set(keyword, volume);
      await new Promise((resolve) => setTimeout(resolve, SEARCHAD_GAP_MS));
    }
  });
  await Promise.all(workers);
  return volumes;
}

async function datalabWeekly(config, keywords, nowMs) {
  const request = naverDatalabRequest(config, "search-trend");
  const end = new Date(nowMs);
  const start = new Date(nowMs - 34 * 24 * 60 * 60 * 1000);
  const format = (date) => date.toISOString().slice(0, 10);
  const body = {
    startDate: format(start),
    endDate: format(end),
    timeUnit: "week",
    keywordGroups: keywords.map((keyword) => ({ groupName: keyword, keywords: [keyword] })),
  };
  const guard = withTimeout(DATALAB_TIMEOUT_MS);
  try {
    const response = await fetch(request.url, {
      method: "POST",
      headers: request.headers,
      body: JSON.stringify(body),
      signal: guard.signal,
    });
    if (!response.ok) return [];
    const payload = await response.json().catch(() => ({}));
    return Array.isArray(payload?.results) ? payload.results : [];
  } catch {
    return [];
  } finally {
    guard.done();
  }
}

async function collectChanges(config, keywords, nowMs, deadlineMs) {
  const changes = new Map();
  for (const group of chunk(keywords, DATALAB_GROUP_LIMIT)) {
    if (Date.now() > deadlineMs) break;
    const results = await datalabWeekly(config, group, nowMs);
    for (const result of results) {
      const pct = weeklyChangePct(result?.data, nowMs);
      if (pct !== null) changes.set(String(result?.title || ""), pct);
    }
  }
  return changes;
}

async function activeTrackers(ctx, accountCode, env) {
  const scope = agencyCodeScope(accountCode, env);
  if (!scope.length) return [];
  const { data, error } = await ctx.supabaseAdmin
    .from("naver_rank_trackers")
    .select("id, agency_code, keyword, status, current_rank, last_checked_at, check_count, found_count")
    .in("agency_code", scope)
    .eq("status", "active")
    .limit(500);
  if (error) throw error;
  return data || [];
}

async function recentSnapshots(ctx, trackerIds, nowMs) {
  if (!trackerIds.length) return [];
  const since = new Date(nowMs - 3 * 24 * 60 * 60 * 1000).toISOString();
  const { data, error } = await ctx.supabaseAdmin
    .from("naver_rank_snapshots")
    .select("tracker_id, checked_at, rank, matched")
    .in("tracker_id", trackerIds.slice(0, 300))
    .gte("checked_at", since)
    .order("checked_at", { ascending: false })
    .limit(2000);
  if (error) throw error;
  return data || [];
}

function distinctKeywords(trackers) {
  const seen = new Set();
  const keywords = [];
  for (const tracker of trackers) {
    const keyword = String(tracker?.keyword || "").trim();
    if (!keyword || seen.has(keyword)) continue;
    seen.add(keyword);
    keywords.push(keyword);
  }
  return keywords;
}

// includeDatalab=false(광고주·체험 홈): 데이터랩 증감률을 부르지 않고 저장본도 따로 쓴다(네이버 답변 2026-11-13).
async function loadMetrics(config, env, accountCode, trackers, nowMs, deadlineMs, { includeDatalab = true } = {}) {
  const keywords = distinctKeywords(trackers);
  const cacheKey = `metrics:${includeDatalab ? "staff" : "external"}:${accountCode}:${keywords.slice(0, VOLUME_KEYWORD_LIMIT).join("|")}`;
  const cached = cacheRead(metricCache, cacheKey, METRIC_CACHE_TTL_MS, nowMs);
  if (cached.fresh) return cached.fresh;
  try {
    const sampled = keywords.slice(0, VOLUME_KEYWORD_LIMIT);
    const volumes = await collectVolumes(env, sampled, deadlineMs);
    const changes = includeDatalab ? await collectChanges(config, sampled, nowMs, deadlineMs) : new Map();
    const volumeChange = sampled
      .map((keyword) => ({
        keyword,
        monthlyVolume: volumes.has(keyword) ? volumes.get(keyword).volume : null,
        volumeLowerBound: volumes.has(keyword) ? volumes.get(keyword).lowerBound : false,
        changePct: changes.has(keyword) ? changes.get(keyword) : null,
      }))
      .filter((row) => row.changePct !== null || row.monthlyVolume !== null)
      .sort((a, b) => (includeDatalab ? Math.abs(b.changePct || 0) - Math.abs(a.changePct || 0) : (b.monthlyVolume || 0) - (a.monthlyVolume || 0)))
      .slice(0, 6);
    const payload = {
      ok: true,
      scope: { accountCode, keywordCount: keywords.length },
      volumeChange,
      // 쇼핑인사이트 조회 함수가 naver-keyword.mjs 에서 export 되지 않는다.
      // 잠금 파일을 고쳐야만 되므로 이 배포에서는 연결하지 않는다.
      categoryTrend: { ok: false, reason: "not_wired" },
      demographics: { ok: false, reason: "not_wired" },
    };
    // 검색량을 하나도 못 받았으면(429·장애) 빈 값을 24시간 굳히지 않는다: 이전 정상값이 있으면 그것을 보이고, 10분 뒤 다시 묻는다.
    if (sampled.length && searchAdConfigured(env) && volumes.size === 0) {
      const usable = cached.stale?.volumeChange?.some((row) => row.monthlyVolume !== null) ? cached.stale : payload;
      return cacheWrite(metricCache, cacheKey, usable, nowMs - METRIC_CACHE_TTL_MS + 10 * 60 * 1000);
    }
    return cacheWrite(metricCache, cacheKey, payload, nowMs);
  } catch (error) {
    if (cached.stale) return cached.stale;
    return { ok: false, reason: String(error?.message || "metrics_unavailable") };
  }
}

// '내 순위'는 캐시에 넣지 않고 요청마다 그 계정의 추적에서 붙인다(점검 2026-11-02 F33: 캐시 열쇠에 계정이 없어
// 키워드 목록이 같은 다른 계정의 순위가 섞일 수 있었고, 24시간 늦은 순위가 보였다). 캐시된 기사는 바꾸지 않는다.
export function keywordNewsWithRanks(articles, trackers) {
  const rankByKeyword = new Map();
  for (const tracker of trackers || []) {
    const keyword = String(tracker?.keyword || "").trim();
    const rank = Number(tracker?.current_rank);
    // current_rank 0 은 미발견(순위 아님) → null 로 두어 화면이 "순위 미확인"을 보이게 한다.
    if (keyword && Number.isFinite(rank) && rank >= 1 && !rankByKeyword.has(keyword)) rankByKeyword.set(keyword, rank);
  }
  if (!articles?.ok) return articles;
  return {
    ...articles,
    items: (articles.items || []).map((item) => ({ ...item, myRank: rankByKeyword.has(item.keyword) ? rankByKeyword.get(item.keyword) : null })),
  };
}

// 키워드별 기사 찾기 결과만 키워드 기준으로 캐시한다(계정 정보 없음).
async function loadKeywordArticles(config, keywords, nowMs, deadlineMs) {
  const cacheKey = `keyword-news:v2:${JSON.stringify(keywords)}`; // '|' 가 든 키워드끼리 열쇠가 겹치지 않게
  const cached = cacheRead(metricCache, cacheKey, METRIC_CACHE_TTL_MS, nowMs);
  if (cached.fresh) return cached.fresh;
  try {
    const items = [];
    for (const keyword of keywords) {
      if (Date.now() > deadlineMs) break;
      const raw = await searchNews(config, `"${keyword}"`, 10, nowMs).catch(() => []);
      // 따옴표(구문 검색)가 듣지 않을 수 있는 때(2027-01-25 뒤 · 따옴표가 거절된 뒤)는 키워드가 제목·요약에 든 기사만 쓴다.
      const needsKeyword = searchLimitsActive(nowMs) || plainNewsActive();
      const compactKeyword = String(keyword || "").replace(/\s+/g, "").toLowerCase();
      const match = raw
        .map((item) => ({
          title: stripHtml(item?.title),
          description: stripHtml(item?.description),
          link: String(item?.originallink || item?.link || ""),
          publishedMs: Date.parse(item?.pubDate || ""),
        }))
        .find((item) => item.title
          && (!needsKeyword || [item.title, item.description].some((text) => String(text || "").replace(/\s+/g, "").toLowerCase().includes(compactKeyword)))
          && isWithinWindow(item.publishedMs, nowMs)
          && !COMMERCE_EXCLUDE_RE.test(`${item.title} ${item.description}`));
      if (!match) continue;
      items.push({
        keyword,
        title: match.title,
        link: match.link,
        source: sourceHost(match.link),
        publishedAt: new Date(match.publishedMs).toISOString(),
      });
    }
    return cacheWrite(metricCache, cacheKey, { ok: true, items }, nowMs);
  } catch (error) {
    if (cached.stale) return cached.stale;
    return { ok: false, reason: String(error?.message || "keyword_news_unavailable") };
  }
}

async function loadKeywordNews(config, keywords, trackers, nowMs, deadlineMs) {
  return keywordNewsWithRanks(await loadKeywordArticles(config, keywords, nowMs, deadlineMs), trackers);
}

function json(request, body, status = 200) {
  return protectedJson(request, body, status, {
    methods: "GET, OPTIONS",
    headers: "content-type, x-mi-agency-code",
  });
}

// 직원이 아닌 홈 응답에서 데이터랩 증감률을 지운다(옛 저장본·오류 때 옛 값 경로 포함).
export function stripMetricsDatalab(metrics) {
  if (!metrics || typeof metrics !== "object" || !Array.isArray(metrics.volumeChange)) return metrics;
  return {
    ...metrics,
    datalab: "staff_only",
    volumeChange: metrics.volumeChange
      .map((row) => ({ keyword: row.keyword, monthlyVolume: row.monthlyVolume ?? null, volumeLowerBound: Boolean(row.volumeLowerBound), changePct: null }))
      .filter((row) => row.monthlyVolume !== null),
  };
}

// 체험 계정 응답에서 플랫폼별 7일 전체 목록(all)만 떼어 낸다. lead·items(메인에 뜬 기사)는 그대로다.
export function withoutFullNews(news) {
  if (!news || typeof news !== "object" || Array.isArray(news)) return news;
  const copy = { ...news };
  for (const [key, value] of Object.entries(copy)) {
    if (value && typeof value === "object" && !Array.isArray(value) && Array.isArray(value.all)) {
      const { all, ...rest } = value;
      copy[key] = rest;
    }
  }
  return copy;
}

export async function handleHomeFeedRequest(request, ctx) {
  if (request.method !== "GET") return json(request, { ok: false, message: "Method not allowed" }, 405);

  const env = process.env;
  const nowMs = Date.now();
  const deadlineMs = nowMs + HANDLER_BUDGET_MS;
  const scope = resolveScope(request, env);
  if (!scope.ok) return json(request, { ok: false, message: "세션 역할을 확인할 수 없습니다." }, 401);

  const config = naverApiProviderConfig(env);
  const newsPromise = loadNewsSection(config, nowMs).catch((error) => ({
    ok: false,
    reason: String(error?.message || "news_unavailable"),
  }));

  // 체험 계정: 순위 요약·내 키워드 지표를 순위 화면과 같은 예시 3건으로 채운다(DB 무접촉, 2026-09-07 검토 후속).
  const trial = String(request.headers.get("x-mi-session-scope") || "").trim().toLowerCase() === "trial";
  const trialRows = trial ? trialSampleRankRows(scope.accountCode, nowMs) : null;

  let trackers = [];
  let trackerError = "";
  if (trialRows) {
    trackers = trialRows.trackers;
  } else if (scope.accountCode) {
    try {
      trackers = await activeTrackers(ctx, scope.accountCode, env);
    } catch (error) {
      trackerError = String(error?.message || "tracker_unavailable");
    }
  } else {
    trackerError = "no_target_account";
  }

  const keywords = distinctKeywords(trackers);
  // 체험 계정의 예시 키워드 지표는 모든 체험 계정이 같으므로 캐시 열쇠를 하나로 묶는다(2026-11-12) — 계정마다
  // 데이터랩을 다시 부르지 않게. 응답의 scope.accountCode 도 공용 값이라 다른 체험 계정 코드가 섞이지 않는다.
  // 데이터랩 증감률은 직원(총관리자·운영팀) 홈에만(네이버 답변 2026-11-13). 광고주·체험 홈은 월 검색수만.
  // 광고주 화면(client.html)은 view=client 를 붙여 부른다 — 총관리자·운영팀이 광고주 화면을 미리 볼 때도 광고주가
  // 받는 것과 같은 응답(월 검색수 순 상위)을 받게(Codex 검토 2026-11-13). 스스로 외부 모양을 고르는 것뿐이라 권한은 줄기만 한다.
  const clientView = new URL(request.url).searchParams.get("view") === "client";
  const staff = datalabAllowedForRole(scope.role) && !clientView;
  const metricsPromise = trackerError
    ? Promise.resolve({ ok: false, reason: trackerError })
    : loadMetrics(config, env, trialRows ? TRIAL_SAMPLE_METRICS_SCOPE : scope.accountCode, trackers, nowMs, deadlineMs, { includeDatalab: staff });
  const keywordNewsPromise = trackerError
    ? Promise.resolve({ ok: false, reason: trackerError })
    : loadKeywordNews(config, keywords.slice(0, KEYWORD_NEWS_LIMIT), trackers, nowMs, deadlineMs);

  let rank = { ok: false, reason: trackerError || "rank_unavailable" };
  if (!trackerError) {
    try {
      const snapshots = trialRows
        ? trialRows.snapshots
        : await recentSnapshots(ctx, trackers.map((tracker) => tracker.id), nowMs);
      // 광고주 화면(view=client)으로 부르면 직원이어도 광고주와 같은 순위 요약 모양을 준다(Codex 2회차).
      rank = scope.role === "client" || clientView
        ? { ok: true, summary: computeRankSummary(trackers, snapshots) }
        : { ok: true, swings: computeRankSwings(trackers, snapshots) };
    } catch (error) {
      rank = { ok: false, reason: String(error?.message || "rank_unavailable") };
    }
  }

  const [news, metrics, keywordNews] = await Promise.all([newsPromise, metricsPromise, keywordNewsPromise]);

  // 체험 계정은 메인에 뜬 기사(플랫폼별 lead+items)만 본다. 7일 전체(all)는 도입 후 계정에만 실린다(대표 결정 2026-09-07).
  return json(request, {
    ok: true,
    role: scope.role,
    accountCode: scope.accountCode || null,
    news: trial ? withoutFullNews(news) : news,
    metrics: staff ? metrics : stripMetricsDatalab(metrics),
    keywordNews,
    rank,
  });
}

const homeFeedFetch = withSupabase({ auth: "none" }, handleHomeFeedRequest);


// 공개 홈페이지용: 세션 없이 플랫폼 뉴스만 돌려준다(광고주 데이터 없음). api/public/[resource].mjs 가 직접 호출한다.
export async function loadPublicMarketNews(nowMs = Date.now()) {
  // A안(대표 결정 2026-09-07): 공개 JSON에도 7일 전체 목록(all)을 싣지 않는다. "전체 보기는 로그인 후만"이
  // 화면뿐 아니라 주소 단위까지 같아진다. count7d·lead·items(플랫폼별 미리보기)는 그대로다.
  return withoutFullNews(await loadNewsSection(naverApiProviderConfig(process.env), nowMs));
}

export default {
  fetch(request) {
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: corsHeaders(request, { methods: "GET, OPTIONS", headers: "content-type, x-mi-agency-code" }),
      });
    }
    return homeFeedFetch(request);
  },
};
