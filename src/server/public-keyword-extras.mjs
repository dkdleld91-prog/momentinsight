// 로그인 없는 키워드 조회에 덧붙이는 자료 — 예상 입찰가·한 달 예상·후보 비교(검색광고), 글 수·질문(네이버 검색 API).
//
// 로그인 화면(광고주·체험)에 이미 나오는 것과 같은 자료다(2026-12-31 대표: 비로그인에서도 같은 정보를 하루 3번).
// 검색 추이·요일·연령·성별·시즌은 여기 없다. 네이버 데이터랩 값이라 회사 밖에는 보여 줄 수 없다(2026-11-13 네이버 답변).
// 덧붙이는 자료는 저마다 따로 실패한다(null). 무엇이 실패해도 월 검색수와 연관 키워드는 그대로 나간다.
// missing = 이번에 받지 못한 것의 이름(bids · expected · compare · content). 다시 받으면 나올 수 있는 것만 적는다 —
// 네이버가 입찰가를 주지 않는 낱말이나 글 수 한도를 다 쓴 것은 적지 않는다.
import crypto from "node:crypto";
import { normalizeRelatedKeyword, readBoundedJson, relatedKeywordKey } from "./category-source-utils.mjs";
import { naverApiProviderConfig } from "./naver-api-hub.mjs";
import { fetchHubSearch, searchTotalCapped } from "./naver-search-limits.mjs";
import { PublicRelatedLimitError } from "./public-related-keywords.mjs";
import { exactRowFromSearchAd } from "./related-keyword-source.mjs";

const SEARCHAD_ORIGIN = "https://api.searchad.naver.com";
const POSITIONS = [1, 3, 5];
const TIMEOUT_MS = 4_000;
const TOTAL_TIMEOUT_MS = 6_000; // 덧붙이는 자료 때문에 월 검색수가 늦어지는 상한
const SETTLE_MS = 250; // 끊은 뒤, 이미 받은 것을 추슬러 돌려줄 시간
const DAY_MS = 24 * 60 * 60_000;
const KST_MS = 9 * 60 * 60_000;
const CACHE_TTL_MS = 24 * 60 * 60_000;
const MAX_CACHE_SIZE = 256;
const COOLDOWN_MS = 60_000;
const RECENT_DAYS = 30;
const QUESTION_LIMIT = 2;
const QUESTION_FETCH = 10; // 답이 여러 개 달린 질문은 같은 제목으로 여러 줄 온다. 한 번에 넉넉히 받아 겹친 것을 뺀다(부르는 횟수는 그대로).
const KIN_ORIGIN = "https://kin.naver.com/";
// 글 수는 조회 한 번에 검색 API 를 네 번 부른다. 2027-01-25 부터 하루 5,000건이라 로그인 없는 조회가 쓰는 몫을
// 6시간에 100번(하루 최대 1,600건)으로 묶는다. 넘으면 글 수 칸만 비운다.
export const PUBLIC_CONTENT_LIMIT = Object.freeze({ windowSeconds: 21_600, count: 100 });
export const PUBLIC_COMPARE_MAX = 4; // 첫 낱말을 빼고
// 덧붙이는 검색광고 조회(입찰가·견줌)는 모든 방문자를 합쳐 분당 6번. 저장된 답은 세지 않는다.
// 조회어의 분당 한도는 조회어가 저장돼 있으면 지나가므로, 견줄 낱말만 바꿔 가며 네이버를 계속 부르는 길을 여기서 막는다.
export const PUBLIC_EXTRA_LIMIT = Object.freeze({ windowSeconds: 60, count: 6 });

function numberOrNull(value) {
  if (typeof value !== "number" && typeof value !== "string") return null;
  const text = String(value).replace(/,/gu, "").trim();
  if (!/^\d+(?:\.\d+)?$/u.test(text)) return null;
  return Number(text);
}

// 응답 줄에는 키워드 이름과 순위가 있다. 이름이 없는 줄은 낱말을 하나만 물었을 때만 믿는다(다른 낱말의 값을 붙이지 않는다).
export function bidsByKeyword(payload, keywords) {
  if (!Array.isArray(payload?.estimate)) throw new Error("invalid_response");
  const out = new Map(keywords.map((keyword) => [relatedKeywordKey(keyword), {}]));
  let known = 0;
  for (const entry of payload.estimate) {
    const name = entry?.keyword ?? entry?.key;
    const key = typeof name === "string" && name ? relatedKeywordKey(name) : keywords.length === 1 ? relatedKeywordKey(keywords[0]) : "";
    const position = Number(entry?.position);
    const bid = numberOrNull(entry?.bid);
    if (!out.has(key) || !POSITIONS.includes(position) || bid === null) continue;
    known += 1;
    if (bid > 0) out.get(key)[position] = bid; // 0 은 입찰가를 주지 않은 것이다
  }
  // 줄은 있는데 알아볼 수 있는 줄이 하나도 없으면 모양이 바뀐 것이다. '입찰가 없음'으로 저장하지 않는다.
  if (payload.estimate.length && !known) throw new Error("invalid_response");
  return out;
}

// 서버 기록에는 어느 칸이 어떤 이유로 비었는지만 남긴다. 오류 문구에는 낱말·주소가 섞일 수 있어 아는 이름만 쓴다.
const CONTENT_PARTS = ["blog", "recent", "cafe", "kin"];
function failureName(error) {
  if (error?.name === "TimeoutError" || error?.name === "AbortError") return "timeout";
  const message = String(error?.message || "");
  return /^(?:http_\d{3}|invalid_response|response_too_large)$/u.test(message) ? message : error?.code === "NAVER_API_NOT_CONFIGURED" ? "not_configured" : "network";
}

function stripTags(value) {
  return String(value || "").replace(/<[^>]*>/gu, "").replace(/&quot;/gu, '"').replace(/&#39;/gu, "'").replace(/&lt;/gu, "<").replace(/&gt;/gu, ">").replace(/&amp;/gu, "&").replace(/\s+/gu, " ").trim().slice(0, 120);
}

// 회원 화면(handlers/keyword-research.mjs 의 countRecentPostdates)과 같은 셈이다: 지금에서 24시간 × 30 앞까지, 날짜(postdate)는 그날 0시(UTC)로 본다.
// 한국 날짜로 꼭 30일을 세던 것을 바꿨다(2027-01-02) — 같은 키워드를 두 화면에서 나란히 볼 때 자정 ~ 오전 9시에 하루치가 달라 보였다.
function recentCount(items, nowMs) {
  const cutoff = nowMs - RECENT_DAYS * DAY_MS;
  return items.filter((item) => {
    const text = String(item?.postdate || "");
    return /^\d{8}$/u.test(text) && Date.UTC(Number(text.slice(0, 4)), Number(text.slice(4, 6)) - 1, Number(text.slice(6, 8))) >= cutoff;
  }).length;
}

export function createPublicKeywordExtras({ env = process.env, fetchImpl = globalThis.fetch, now = Date.now, consume = async () => {}, warn = console.warn } = {}) {
  const cache = new Map();
  let cooldownUntil = 0;

  function remember(key, value, expiresAt = now() + CACHE_TTL_MS) {
    for (const [entryKey, entry] of cache) if (entry.expiresAt <= now()) cache.delete(entryKey);
    if (cache.size >= MAX_CACHE_SIZE) cache.delete(cache.keys().next().value);
    cache.set(key, { value, expiresAt });
    return value;
  }
  // 기록이 실패해도 받은 자료는 그대로 나간다.
  function note(parts) {
    try { warn(`public_keyword_content_incomplete ${parts.join(" ")}`); } catch { /* 기록만 포기한다 */ }
  }

  // 다 받은 것만 담는다. 받지 못했거나(null) 일부만 받은 것(whole 이 false)은 다음 조회에서 다시 받는다.
  async function cached(key, load, whole = () => true, expiresAt) {
    const hit = cache.get(key);
    if (hit?.expiresAt > now()) return hit.value;
    const value = await load();
    return value !== null && whole(value) ? remember(key, value, expiresAt) : value;
  }

  async function searchAd(method, path, { query = {}, body, signal }) {
    const apiKey = String(env.NAVER_SEARCHAD_API_KEY || "").trim();
    const secret = String(env.NAVER_SEARCHAD_SECRET_KEY || "").trim();
    const customer = String(env.NAVER_SEARCHAD_CUSTOMER_ID || "").trim();
    if (!apiKey || !secret || !customer || now() < cooldownUntil) throw new Error("source_unavailable");
    const url = new URL(path, SEARCHAD_ORIGIN);
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
    const timestamp = String(now());
    const response = await fetchImpl(url.href, {
      method, redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
      headers: {
        ...(body ? { "content-type": "application/json; charset=UTF-8" } : {}),
        "X-Timestamp": timestamp, "X-API-KEY": apiKey, "X-Customer": customer,
        "X-Signature": crypto.createHmac("sha256", secret).update(`${timestamp}.${method}.${path}`).digest("base64"),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok) {
      if ([403, 418, 429].includes(response.status)) cooldownUntil = Math.max(cooldownUntil, now() + COOLDOWN_MS);
      await response.body?.cancel().catch(() => {});
      throw new Error("source_unavailable");
    }
    return readBoundedJson(response, 2 * 1024 * 1024);
  }

  // 낱말마다 1·3·5위를 한 번에 묻는다(다섯 낱말이면 15줄, 호출은 1번).
  async function loadBids(words, signal) {
    const keys = words.map((word) => word.replace(/\s+/gu, ""));
    const items = keys.flatMap((key) => POSITIONS.map((position) => ({ key, position })));
    const payload = await searchAd("POST", "/estimate/average-position-bid/keyword", { signal, body: { device: "MOBILE", items } });
    const found = bidsByKeyword(payload, words);
    const own = found.get(relatedKeywordKey(words[0]));
    // 1위 입찰가를 넣었을 때 네이버가 내놓는 한 달 예상 클릭·비용(곱셈이 아니다). 조회어는 로그인 화면과 같은 주소로, 나머지는 묶음 주소로 한 번에 묻는다.
    const expected = new Map();
    // 물은 입찰가에 대한 답일 때만 쓴다(다른 금액의 예상을 붙이지 않는다).
    const keep = (key, bid, row) => {
      if (typeof row?.keyword === "string" && relatedKeywordKey(row.keyword) !== key) return;
      if (numberOrNull(row?.bid) !== bid) return;
      const clicks = numberOrNull(row?.clicks), cost = numberOrNull(row?.cost);
      if (clicks !== null && cost !== null) expected.set(key, { clicks, cost });
    };
    const others = words.slice(1).map((word, index) => ({ key: relatedKeywordKey(word), keyword: keys[index + 1], bid: found.get(relatedKeywordKey(word))[1] })).filter((entry) => entry.bid);
    await Promise.allSettled([
      own[1] && searchAd("POST", "/estimate/performance/keyword", { signal, body: { device: "MOBILE", keywordplus: false, key: keys[0], bids: [own[1]] } })
        .then((performance) => {
          const key = relatedKeywordKey(words[0]);
          if (typeof performance?.keyword === "string" && relatedKeywordKey(performance.keyword) !== key) return;
          for (const row of Array.isArray(performance?.estimate) ? performance.estimate : []) if (!expected.has(key)) keep(key, own[1], row);
        }),
      others.length && searchAd("POST", "/estimate/performance-bulk", { signal, body: { items: others.map(({ keyword, bid }) => ({ keyword, bid, device: "MOBILE", keywordplus: false })) } })
        .then((performance) => {
          const asked = new Map(others.map((entry) => [entry.key, entry.bid]));
          for (const row of Array.isArray(performance?.items) ? performance.items : []) {
            const key = typeof row?.keyword === "string" ? relatedKeywordKey(row.keyword) : "";
            if (asked.has(key)) keep(key, asked.get(key), row);
          }
        }),
    ]);
    return {
      first: Object.keys(own).length ? { device: "MOBILE", rank1: own[1] ?? null, rank3: own[3] ?? null, rank5: own[5] ?? null, expected: expected.get(relatedKeywordKey(words[0])) ?? null } : null,
      byKey: Object.fromEntries([...found].map(([key, bids]) => [key, { bid1: bids[1] ?? null, bid3: bids[3] ?? null, bid5: bids[5] ?? null, ...(expected.get(key) ?? { clicks: null, cost: null }) }])),
    };
  }

  // 나머지 낱말의 줄. 원자료에 없는 낱말은 숫자를 비워 둔다(다른 낱말로 대신 채우지 않는다).
  async function loadRows(words, signal) {
    const payload = await searchAd("GET", "/keywordstool", { signal, query: { hintKeywords: words.map((word) => word.replace(/\s+/gu, "")).join(","), showDetail: "1" } });
    return words.map((word) => exactRowFromSearchAd(payload, word));
  }

  async function loadContent(keyword, signal) {
    const config = naverApiProviderConfig(env);
    const at = now();
    try {
      await consume("content-6h", "", PUBLIC_CONTENT_LIMIT.windowSeconds, PUBLIC_CONTENT_LIMIT.count);
    } catch (error) {
      if (error instanceof PublicRelatedLimitError && error.code === "rate_limited") return { limited: true };
      note(["limit=unavailable"]);
      throw error;
    }
    const search = async (resource, params) => {
      const { response, params: sent } = await fetchHubSearch(config, resource, new URLSearchParams({ query: keyword, ...params }),
        { fetchImpl, nowMs: at, signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) });
      if (!response.ok) { await response.body?.cancel().catch(() => {}); throw new Error(`http_${response.status}`); }
      const payload = await readBoundedJson(response, 1024 * 1024, { requireJsonType: false });
      const total = numberOrNull(payload?.total);
      if (total === null || !Array.isArray(payload.items)) throw new Error("invalid_response");
      return { total, capped: searchTotalCapped(total, at), items: payload.items, sort: sent.get("sort") === "date" ? "date" : "sim" };
    };
    const settled = await Promise.allSettled([
      search("blog", { display: "1" }), search("blog", { display: "100", sort: "date" }),
      search("cafearticle", { display: "1" }), search("kin", { display: String(QUESTION_FETCH), sort: "date" }),
    ]);
    const failed = settled.flatMap((entry, index) => entry.status === "rejected" ? [`${CONTENT_PARTS[index]}=${failureName(entry.reason)}`] : []);
    if (failed.length) note(failed);
    const [blog, recent, cafe, kin] = settled.map((entry) => entry.status === "fulfilled" ? entry.value : null);
    if (!blog && !cafe && !kin) throw new Error("source_unavailable");
    return {
      blog: blog ? { total: blog.total, capped: blog.capped,
        // 글의 날짜만 붙든다. '최근 30일' 개수는 보낼 때마다 그때 기준으로 센다(아래 datedContent).
        recentDates: recent ? recent.items.map((item) => String(item?.postdate || "")) : null, recentOf: recent ? recent.items.length : null, recentSort: recent ? recent.sort : null } : null,
      cafe: cafe ? { total: cafe.total, capped: cafe.capped } : null,
      kin: kin ? { total: kin.total, capped: kin.capped, questionsSort: kin.sort,
        questions: kin.items.map((item) => ({ title: stripTags(item?.title), link: String(item?.link || "") }))
          .filter((item, index, all) => item.title && item.link.startsWith(KIN_ORIGIN) && all.findIndex((other) => other.title === item.title && other.link.startsWith(KIN_ORIGIN)) === index)
          .slice(0, QUESTION_LIMIT) } : null,
    };
  }

  // 글 수는 한국 날짜가 바뀔 때까지 붙들지만, '최근 30일' 개수는 지금 기준으로 다시 센다.
  // 회원 화면과 같은 셈(UTC 0시 = 한국 오전 9시에 하루가 넘어간다)이라, 붙든 값을 그대로 보내면 오전 9시 앞뒤로 두 화면의 숫자가 갈린다.
  function datedContent(content) {
    if (!content.blog) return content;
    const { recentDates, ...blog } = content.blog;
    return { ...content, blog: { ...blog, recent30d: recentDates ? recentCount(recentDates.map((postdate) => ({ postdate })), now()) : null } };
  }

  // words[0] = 조회어, 나머지 = 견줄 낱말(최대 4). exact = 조회어 자신의 줄(없으면 null). budgetMs = 화면이 기다려 주는 남은 시간.
  return async function loadExtras(words, exact, budgetMs = TOTAL_TIMEOUT_MS) {
    const budget = Math.min(TOTAL_TIMEOUT_MS, budgetMs - SETTLE_MS);
    // 화면이 기다려 줄 시간이 남지 않았으면 한도도 쓰지 않는다.
    if (budget <= 0) return { bids: null, compare: words.length > 1 ? null : [], content: null, missing: ["bids", ...(words.length > 1 ? ["compare"] : []), "content"], keep: true };
    const guard = new AbortController();
    const timers = [];
    // undefined = 받지 못함, null = 받았지만 보여 줄 것이 없음
    // 시간이 되면 남은 요청을 끊는다. 끊긴 요청은 바로 실패로 끝나, 그때까지 받은 것(입찰가는 왔는데 예상만 늦은 때 등)은 살아서 나간다.
    const deadline = new Promise((resolve) => {
      timers.push(setTimeout(() => { guard.abort(); timers.push(setTimeout(() => resolve(undefined), SETTLE_MS)); }, budget));
    });
    const quiet = (work) => Promise.race([Promise.resolve().then(work).catch(() => undefined), deadline]);
    const wholeBids = (value) => Object.values(value.byKey).every((entry) => !entry.bid1 || entry.cost !== null);
    const wholeContent = (value) => !value.limited && Boolean(value.blog?.recentSort && value.cafe && value.kin);
    const set = words.map(relatedKeywordKey).join("\n");
    const others = words.slice(1);
    // 저장된 답이 없어 검색광고를 불러야 할 때, 조회 한 번에 한도를 한 번만 쓴다.
    let admitted;
    const nextKstDay = (Math.floor((now() + KST_MS) / DAY_MS) + 1) * DAY_MS - KST_MS; // 최근 30일 글 수는 날이 바뀌면 다시 센다
    const admit = () => (admitted ??= consume("extra-minute", "", PUBLIC_EXTRA_LIMIT.windowSeconds, PUBLIC_EXTRA_LIMIT.count));
    try {
      const [bids, rows, content] = await Promise.all([
        quiet(() => cached(`bids\n${set}`, async () => { await admit(); return loadBids(words, guard.signal); }, wholeBids)),
        others.length ? quiet(() => cached(`rows\n${set}`, async () => { await admit(); return loadRows(others, guard.signal); })) : [],
        quiet(() => cached(`content\n${normalizeRelatedKeyword(words[0]).toLowerCase()}`, () => loadContent(words[0], guard.signal), wholeContent, nextKstDay)),
      ]);
      const line = (word, row) => {
        const estimate = bids?.byKey[relatedKeywordKey(word)];
        return {
          keyword: word, volume: row?.volume ?? null, volumeLabel: row?.volumeLabel ?? null,
          // 견줌표의 '모바일 비중'(회원 화면과 같은 칸)에 쓴다. 검색광고 키워드 도구가 준 PC·모바일 검색수 그대로다.
          // 10 미만은 숫자가 아니라 상한 글('< 10')로 온다. ①과 같은 셈이 되도록 그 글도 함께 보낸다.
          pcVolume: row?.pcVolume ?? null, mobileVolume: row?.mobileVolume ?? null,
          pcVolumeLabel: row?.pcVolumeLabel ?? null, mobileVolumeLabel: row?.mobileVolumeLabel ?? null, clicks: row?.clicks ?? null, ctr: row?.ctr ?? null,
          competition: row?.competition ?? null, bid1: estimate?.bid1 ?? null, bid3: estimate?.bid3 ?? null, bid5: estimate?.bid5 ?? null, expectedClicks: estimate?.clicks ?? null, expectedCost: estimate?.cost ?? null,
        };
      };
      return {
        bids: bids?.first ?? null,
        // [] = 견줄 낱말을 넣지 않음, null = 넣었지만 아무것도 받지 못함. 검색수나 입찰가 한쪽만 왔으면 온 것만 채운다.
        compare: !others.length ? [] : rows || bids ? [line(words[0], exact), ...others.map((word, index) => line(word, rows?.[index]))] : null,
        content: content && !content.limited ? datedContent(content) : null,
        missing: [
          !bids ? "bids" : wholeBids(bids) ? "" : "expected",
          rows ? "" : "compare",
          content === undefined || (content && !content.limited && !wholeContent(content)) ? "content" : "",
        ].filter(Boolean),
        // 글 수 한도를 다 써서 비었으면 화면이 하루 동안 붙들지 않게 한다(한도가 풀리면 나온다).
        keep: !content?.limited,
      };
    } finally { timers.forEach(clearTimeout); }
  };
}
