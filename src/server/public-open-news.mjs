// 공개 첫 화면 뉴스 — GET /api/public/open-news
//
// 네이버·쿠팡·11번가·G마켓은 home-feed 의 기사 규칙을 그대로 쓰고(7일 전체), 마케팅·광고 분류만 여기서 새로 거른다.
// 기사 제목·매체·날짜·주소만 내보낸다. 광고주·순위·데이터랩 자료는 읽지 않는다.
//
// ★ 마케팅 기사 규칙을 고칠 때: 아래 "마케팅·광고 규칙" 의 낱말 표만 바꾸고 public-open-news.test.mjs 의 제목 표에 예를 더한다.
import { naverApiProviderConfig, naverSearchRequest } from "./naver-api-hub.mjs";
import {
  COUPANG_NEWS_QUERIES, NAVER_NEWS_QUERIES, OPENMARKET_NEWS_QUERIES,
  articleTopic, buildBrandSection, dedupeKey, isWithinWindow, similarTitles, sourceHost, stripHtml,
} from "./handlers/home-feed.mjs";

const MAX_ARTICLES = 80;
const ITEMS_PER_QUERY = 30;
const FRESH_MS = 60 * 60_000; // 모두 성공: 1시간
const PARTIAL_FRESH_MS = 10 * 60_000; // 일부 실패: 10분 뒤 다시 모은다
const FAILURE_HOLD_MS = 2 * 60_000; // 전부 실패: 2분 동안 네이버에 다시 묻지 않는다
const QUERY_TIMEOUT_MS = 4_000;
const TOTAL_TIMEOUT_MS = 10_000;
const CONCURRENCY = 8; // 검색어가 27개라 한꺼번에 보내지 않는다(home-feed 와 같은 키를 쓴다)

export const OPEN_NEWS_CACHE_OK = "public, s-maxage=1800, stale-while-revalidate=3600";
export const OPEN_NEWS_CACHE_FAILED = "public, s-maxage=120";

// ── 마케팅·광고 규칙 ─────────────────────────────────────────────
export const MARKETING_NEWS_QUERIES = [
  '"검색광고"',
  '"퍼포먼스 마케팅"',
  '"디지털 마케팅"',
  '"AI 검색" 마케팅',
  '"네이버 광고"',
  '"인스타그램 광고"',
  '"구글 광고"',
  '"온라인 광고" 시장',
  '"브랜드 마케팅"',
  '"리테일 미디어"',
];

// 낱말 표의 빈칸은 "띄어도 붙여도 같은 말"이다. 영문 줄임말은 앞뒤에 다른 영문이 붙으면 다른 말로 본다(SEO ≠ SEOUL).
const wordsRe = (words) => new RegExp(words.map((word) => {
  const body = word.replace(/ /g, " ?");
  return /^[A-Z]+$/.test(word) ? `(?<![A-Za-z])${body}(?![A-Za-z])` : body;
}).join("|"), "i");

// ① 이 말이 제목에 있으면 마케팅 실무 기사다.
const PRACTICE_RE = wordsRe([
  "검색 광고", "키워드 광고", "디지털 광고", "온라인 광고", "모바일 광고", "디스플레이 광고", "맞춤형 광고", "뒷광고",
  "광고주", "광고비", "광고 시장", "광고 업계", "광고 플랫폼", "광고 상품", "광고 단가", "광고 효율", "광고 성과", "광고 집행", "광고 소재", "광고 대행", "광고 기술",
  "애드테크", "리테일 미디어", "리타겟팅", "리타게팅", "캠페인 성과",
  "퍼포먼스 마케팅", "디지털 마케팅", "콘텐츠 마케팅", "브랜드 마케팅", "인플루언서 마케팅", "바이럴 마케팅", "검색 마케팅", "그로스 마케팅", "AI 마케팅", "CRM 마케팅",
  "마케팅 자동화", "마케팅 전략", "마케팅 트렌드", "마케팅 솔루션", "마케팅 플랫폼", "마케팅 성과", "마케팅 효율", "마케팅 대행", "마케팅 예산", "마케팅 데이터", "마케팅 업계",
  "마케터", "AI 검색", "AI 브리핑", "AI 오버뷰", "검색 엔진 최적화", "생성형 엔진 최적화", "답변 엔진 최적화",
  "GEO", "AEO", "SEO", "ROAS",
]);
// ② 뜻이 넓은 말은 광고 매체·온라인 판매 낱말이 함께 있을 때만 받는다.
const BROAD_RE = wordsRe(["광고", "마케팅", "브랜딩"]);
const CONTEXT_RE = wordsRe([
  "네이버", "카카오", "구글", "유튜브", "메타(?!버스)", "인스타그램", "페이스북", "틱톡", "스레드", "링크드인", "쿠팡", "토스(?!트)", "당근", "아마존", "챗GPT", "퍼플렉시티",
  "AI", "SNS", "소셜미디어", "숏폼", "커머스", "온라인몰", "자사몰", "플랫폼", "알고리즘", "타겟팅", "타깃팅", "검색 결과", "검색 노출", "협찬",
]);
// ③ 사람·회사 낱말은 연예 기사가 많아, 광고·판매 이야기일 때만 받는다.
const PEOPLE_RE = wordsRe(["인플루언서", "크리에이터", "퍼포먼스", "대행사"]);
const PEOPLE_CONTEXT_RE = wordsRe(["광고", "마케팅", "협찬", "커머스", "수익화"]);

// ④ 하나라도 있으면 버린다. (?<!…)·(?!…) 는 다른 낱말 속에 우연히 든 글자를 살리려는 것이다
//    (수수료·인사이트·개인사업자·성공시킨·다양성·세일즈·강화보다·포토샵·배우는 …).
export const MARKETING_EXCLUDES = Object.freeze({
  주가실적: /주가|증시|코스피|코스닥|상한가|하한가|특징주|목표가|투자의견|매수|시총|시가총액|(?<!성)공시|영업이익|영업익|순이익|실적|매출액|흑자|적자|상장|유상증자|배당|주주|자사주|지분|증권|코인|투자 ?유치|(?<![A-Za-z])(?:IPO|ETF)(?![A-Za-z])/i,
  인사부고: /(?<![개법])인사(?!이트|이드)|부고|별세|승진|선임|취임|임명|영입|내정|신임|퇴임|임원/,
  채용교육: /채용|공채|인턴|구인|취업|일자리|교육생|수강|(?<!수)수료|모집|(?<!다)양성|아카데미|부트캠프|강좌|특강|교육 ?과정|국비|직업 ?훈련|학과|대학교|대학생|대학원|공모전|서포터즈|기자단|체험단/,
  수상협약: /수상(?!한|하)|시상|어워드|어워즈|선정|인증 ?획득|협약|맞손|손잡|(?<![A-Za-z])MOU(?![A-Za-z])/i,
  사회공헌: /봉사|기부|후원|나눔|성금|사회공헌|장학/,
  행사할인: /이벤트|할인|경품|쿠폰|증정|적립|페이백|프로모션|특가|기획전|팝업(?! ?광고)|응모|추첨|세일(?!즈)|페스타|세미나|웨비나|설명회|컨퍼런스|콘퍼런스|포럼|간담회|개최|성료/,
  신제품: /신제품|신상품|신메뉴|런칭|론칭|출시 ?기념/,
  지역관광: /관광|축제|지자체|군청|구청|도청|특산|농산물|수산물|전통시장|박람회|엑스포|여행|고향사랑|지역 ?경제/,
  정치: /대통령|여당|야당|민주당|국민의힘|(?<![가-힣])(?:총선|대선)|지방선거|선거|공천|탄핵|시의원|도의원|정치/,
  연예: /배우(?!는|기|고|자|려|며|면|다)|가수|아이돌|걸그룹|보이그룹|드라마|영화|예능|콘서트|앨범|컴백|팬미팅|뮤직비디오|화보(?!다)|열애|광고 ?모델|전속 ?모델|앰버서더|앰배서더|홍보대사|발탁/,
  스포츠: /야구|축구|농구|배구|골프|월드컵|올림픽|선수|구단|스포츠|마라톤|KBO|K리그/,
  뜻이다름: /음란|도박|마약|성매매|보이스피싱|광고물|현수막|전단지|분양|아파트|오피스텔|의료 ?광고|포토(?!샵)/,
});
// "출시"는 작은 회사의 제품 홍보가 대부분이라 버리되, 큰 광고 매체의 새 상품 소식은 남긴다.
const LAUNCH_RE = /출시|선보[여이였인]|선봬/;
const BIG_MEDIA_RE = /네이버|카카오|구글|유튜브|메타|인스타그램|틱톡|쿠팡|오픈AI|챗GPT|아마존|토스|당근/i;

export function passesMarketingTitleGate(title) {
  const text = String(title || "");
  const relevant = PRACTICE_RE.test(text)
    || (BROAD_RE.test(text) && CONTEXT_RE.test(text))
    || (PEOPLE_RE.test(text) && PEOPLE_CONTEXT_RE.test(text));
  if (!relevant) return false;
  if (Object.values(MARKETING_EXCLUDES).some((re) => re.test(text))) return false;
  return !LAUNCH_RE.test(text) || BIG_MEDIA_RE.test(text);
}

// ── 같은 기사 가리기 ─────────────────────────────────────────────
// 제목이 비슷해도 서로 다른 회사 이야기("구글 …" 과 "메타 …")면 다른 기사로 본다.
const COMPANIES = [/네이버|스마트스토어/, /쿠팡/, /11번가/, /G마켓|지마켓|옥션/i, /카카오/, /구글|유튜브|제미나이/, /메타|인스타그램|페이스북/, /틱톡/, /오픈AI|챗GPT/i, /아마존/, /토스/, /당근/];
const companiesOf = (title) => COMPANIES.flatMap((re, index) => re.test(title) ? [index] : []);

export function sameStory(a, b) {
  if (a.link === b.link || dedupeKey(a.title) === dedupeKey(b.title)) return true;
  if (!similarTitles(a.title, b.title, Date.parse(a.publishedAt), Date.parse(b.publishedAt))) return false;
  const left = companiesOf(a.title);
  const right = companiesOf(b.title);
  return !left.length || !right.length || left.some((company) => right.includes(company));
}

const isWebLink = (link) => { try { return ["http:", "https:"].includes(new URL(link).protocol); } catch { return false; } };

function marketingArticles(groups, nowMs) {
  const kept = [];
  for (const item of groups.flat()) {
    const title = stripHtml(item?.title);
    const publishedMs = Date.parse(item?.pubDate || "");
    if (!isWithinWindow(publishedMs, nowMs) || !passesMarketingTitleGate(title)) continue;
    const link = [item?.originallink, item?.link].find(isWebLink);
    if (!link) continue;
    const article = { title, link, source: sourceHost(link), publishedAt: new Date(publishedMs).toISOString(), topic: articleTopic(title) };
    if (!kept.some((other) => sameStory(other, article))) kept.push(article);
  }
  return kept;
}

// 앞에 있는 분류가 같은 기사를 먼저 갖는다. 그래서 marketing 이 맨 뒤다.
const SECTIONS = [
  { group: "naver", queries: NAVER_NEWS_QUERIES, build: (groups, nowMs) => buildBrandSection("naver", groups, nowMs).all },
  { group: "coupang", queries: COUPANG_NEWS_QUERIES, build: (groups, nowMs) => buildBrandSection("coupang", groups, nowMs).all },
  { group: "openmarket", queries: OPENMARKET_NEWS_QUERIES, build: (groups, nowMs) => buildBrandSection("openmarket", groups, nowMs).all },
  { group: "marketing", queries: MARKETING_NEWS_QUERIES, build: marketingArticles },
];

// sections: Map(group → 기사 목록). 겹침을 없애고 최신순 80건만 남긴다.
export function mergeOpenNews(sections, nowMs) {
  const kept = [];
  for (const { group } of SECTIONS) {
    for (const article of sections.get(group) || []) {
      if (!isWebLink(article.link) || !isWithinWindow(Date.parse(article.publishedAt), nowMs)) continue;
      if (!kept.some((other) => sameStory(other, article))) kept.push({ ...article, group });
    }
  }
  return kept.sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt)).slice(0, MAX_ARTICLES)
    .map(({ title, link, source, publishedAt, topic, group }) => ({ title, link, source, publishedAt, topic, group }));
}

// ── 모으기 ───────────────────────────────────────────────────────
async function searchNews(config, query, fetchImpl, totalSignal) {
  totalSignal.throwIfAborted();
  const params = new URLSearchParams({ query, sort: "sim", display: String(ITEMS_PER_QUERY), start: "1" });
  const request = naverSearchRequest(config, "news", params);
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timer = setTimeout(abort, QUERY_TIMEOUT_MS);
  totalSignal.addEventListener("abort", abort, { once: true });
  try {
    const response = await fetchImpl(request.url, { headers: request.headers, signal: controller.signal });
    if (!response.ok) {
      response.body?.cancel().catch(() => {}); // 기다리지 않는다: 본문 정리가 늦어져도 나머지 검색을 막지 않게
      throw new Error(`http_${response.status}`);
    }
    const payload = await response.json();
    if (!Array.isArray(payload?.items)) throw new Error("invalid_response");
    return payload.items;
  } finally {
    clearTimeout(timer);
    totalSignal.removeEventListener("abort", abort);
  }
}

// 기록에는 정해 둔 원인 이름만 남긴다(주소·열쇠·원문 오류 글은 남기지 않는다).
function failureReason(error) {
  if (/^(?:http_\d{3}|invalid_response)$/.test(error?.message || "")) return error.message;
  if (error?.code === "NAVER_API_NOT_CONFIGURED") return "not_configured";
  return error?.name === "AbortError" ? "timeout" : "network";
}

// 분류마다 검색어별 결과. 실패한 검색어는 null 이고, 까닭은 reasons 에 모은다.
async function searchAll(config, fetchImpl) {
  const jobs = SECTIONS.flatMap(({ group, queries }) => queries.map((query, index) => ({ group, query, index })));
  const results = new Map(SECTIONS.map(({ group, queries }) => [group, queries.map(() => null)]));
  const reasons = [];
  const total = new AbortController();
  const timer = setTimeout(() => total.abort(), TOTAL_TIMEOUT_MS);
  const worker = async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) {
      results.get(job.group)[job.index] = await searchNews(config, job.query, fetchImpl, total.signal)
        .catch((error) => { reasons.push(failureReason(error)); return null; });
    }
  };
  try { await Promise.all(Array.from({ length: CONCURRENCY }, worker)); } finally { clearTimeout(timer); }
  return { results, reasons };
}

const newsUnavailable = () => ({ ok: false, reason: "news_unavailable", articles: [] });

export function createOpenNewsLoader({ env = process.env, fetchImpl = globalThis.fetch, now = Date.now } = {}) {
  const sections = new Map(); // 분류별로 마지막에 성공한 기사
  let saved = null; // { body, freshUntil }
  let updatedAt = "";
  let pending = null;

  async function refresh() {
    const startedAt = now();
    const { results, reasons } = await searchAll(naverApiProviderConfig(env), fetchImpl);
    // 검색어가 전부 실패했거나 원자료가 한 건도 없으면 그 분류는 실패로 본다. 전에 모아 둔 것이 있으면 그대로 쓴다.
    const failed = SECTIONS.filter(({ group, build }) => {
      const groups = results.get(group).map((items) => items || []);
      if (!groups.flat().length) return true;
      sections.set(group, build(groups, startedAt));
      return false;
    }).map(({ group }) => group);
    const complete = !failed.length && !reasons.length;
    if (!complete) console.warn(JSON.stringify({ level: "warn", event: "open_news_incomplete", failed, failedQueries: reasons.length, reasons: [...new Set(reasons)] }));
    const allFailed = failed.length === SECTIONS.length;
    if (!allFailed) updatedAt = new Date(startedAt).toISOString();
    const articles = mergeOpenNews(sections, startedAt);
    const body = allFailed && !articles.length ? newsUnavailable() : { ok: true, updatedAt, articles };
    saved = { body, freshUntil: startedAt + (complete ? FRESH_MS : allFailed ? FAILURE_HOLD_MS : PARTIAL_FRESH_MS) };
    return body;
  }

  // 던지지 않는다. 같은 순간에 여러 명이 와도 네이버에는 한 번만 묻는다.
  return function loadOpenNews() {
    if (saved && now() < saved.freshUntil) return Promise.resolve(saved.body);
    pending ??= refresh()
      .catch(newsUnavailable)
      .finally(() => { pending = null; });
    return pending;
  };
}

export const loadPublicOpenNews = createOpenNewsLoader();
export const openNewsCacheControl = (body) => body.ok ? OPEN_NEWS_CACHE_OK : OPEN_NEWS_CACHE_FAILED;
