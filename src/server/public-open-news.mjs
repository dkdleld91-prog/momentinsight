// 공개 첫 화면 뉴스 — GET /api/public/open-news
//
// 네이버·쿠팡·11번가·G마켓은 home-feed 의 기사 규칙을 그대로 쓰고(최근 14일 전체), 마케팅·광고 분류만 여기서 새로 거른다.
// 기사 제목·매체·날짜·주소만 내보낸다. 광고주·순위·데이터랩 자료는 읽지 않는다.
//
// ★ 마케팅 기사 규칙을 고칠 때: 아래 "마케팅·광고 규칙" 의 낱말 표만 바꾸고 public-open-news.test.mjs 의 제목 표에 예를 더한다.
import { naverApiProviderConfig } from "./naver-api-hub.mjs";
import { fetchHubSearch } from "./naver-search-limits.mjs";
import {
  COUPANG_NEWS_QUERIES, NAVER_NEWS_QUERIES, OPENMARKET_NEWS_QUERIES,
  articleTopic, buildBrandSection, dedupeKey, isWithinWindow, sourceHost, stripHtml, titleTokens,
} from "./handlers/home-feed.mjs";

const DAY_MS = 24 * 60 * 60_000;
const WINDOW_DAYS = 14; // 화면은 최근 7일을 앞에, 그 앞 7일을 '지난 기사'에 쓴다(대표 2026-12-25 "뉴스는 더 길게")
const MAX_ARTICLES = 300; // 넘으면 최신 300건만 내보내고 truncated: true 를 붙인다(화면은 받은 첫날부터라고 적는다)
const MAX_PER_SECTION = 200; // 제목 비교 상한: 분류마다 최신 200건
const ITEMS_PER_QUERY = 100; // 네이버 뉴스 검색의 한 번 최대. 묻는 횟수는 그대로 두고 한 번에 더 받는다.
// 2027-01-25 부터는 naver-search-limits 가 20 으로 줄여 보낸다(네이버 공지 2366: display 최대 20). 묻는 횟수는 그대로다.
const CONCURRENCY = 4;
const QUERY_TIMEOUT_MS = 4_000;
const TOTAL_TIMEOUT_MS = 9_000; // 거르기까지 10초 안에 끝나게 검색은 9초에서 끊는다
// 네이버에 다시 묻기까지 기다리는 시간
const FRESH_MS = 60 * 60_000; // 모두 성공
const PARTIAL_HOLD_MS = 10 * 60_000; // 일부 실패
const LIMITED_HOLD_MS = 10 * 60_000; // 429(요청 한도)를 한 번이라도 받음
const FAILURE_HOLD_MS = 2 * 60_000; // 전부 실패·만들다가 오류

export const OPEN_NEWS_CACHE = Object.freeze({
  ok: "public, s-maxage=1800, stale-while-revalidate=3600",
  degraded: "public, s-maxage=300, stale-while-revalidate=300", // 일부 실패했거나 이전 기사로 답할 때
  retrying: "public, s-maxage=60, stale-while-revalidate=60", // 전부 실패해 이전 기사로 답할 때(서버는 2분 뒤 다시 묻는다)
  failed: "public, s-maxage=120",
});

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
  "퍼포먼스 마케팅", "인플루언서 마케팅", "바이럴 마케팅", "검색 마케팅", "그로스 마케팅", "AI 마케팅", "CRM 마케팅",
  "마케팅 자동화", "마케팅 전략", "마케팅 트렌드", "마케팅 솔루션", "마케팅 플랫폼", "마케팅 성과", "마케팅 효율", "마케팅 대행", "마케팅 예산", "마케팅 데이터", "마케팅 업계",
  "마케터", "AI 검색", "AI 브리핑", "AI 오버뷰", "검색 엔진 최적화", "생성형 엔진 최적화", "답변 엔진 최적화",
  "GEO", "AEO", "SEO", "ROAS",
]);
// ② 뜻이 넓은 말은 광고 매체·온라인 판매 낱말이 함께 있을 때만 받는다.
const BROAD_RE = wordsRe(["광고", "마케팅", "브랜딩"]);
const CONTEXT_RE = wordsRe([
  "네이버", "카카오", "구글", "유튜브", "메타(?!버스|펫)", "인스타그램", "페이스북", "틱톡", "스레드", "링크드인", "쿠팡", "토스(?!트)", "당근", "아마존", "챗GPT", "퍼플렉시티",
  "AI", "SNS", "소셜미디어", "숏폼", "커머스", "온라인몰", "자사몰", "플랫폼", "알고리즘", "타겟팅", "타깃팅", "검색 결과", "검색 노출", "협찬", "데이터", "트렌드", "전망", "예산",
]);
//    "브랜드·디지털·콘텐츠 마케팅"도 여기다: 소주·가전 회사의 홍보 기사가 이 말을 많이 쓴다(2026-12-24 실제 결과로 조임).
// ③ 사람·회사 낱말은 연예 기사가 많아, 광고·판매 이야기일 때만 받는다.
const PEOPLE_RE = wordsRe(["인플루언서", "크리에이터", "퍼포먼스", "대행사"]);
const PEOPLE_CONTEXT_RE = wordsRe(["광고", "마케팅", "협찬", "커머스", "수익화"]);

// ④ 하나라도 있으면 버린다. (?<!…)·(?!…) 는 다른 낱말 속에 우연히 든 글자를 살리려는 것이다.
//    (?<![가-힣]) 는 "낱말의 첫머리일 때만" — 광고주가(주가)·성공시킨(공시)·추가수익(가수)·일부고객(부고) 을 살린다.
export const MARKETING_EXCLUDES = Object.freeze({
  주가실적: /(?<![가-힣])주가|증시|코스피|코스닥|상한가|하한가|특징주|목표가|투자의견|(?<![구판])매수|시총|시가총액|(?<![가-힣])공시|전자공시|영업이익|영업익|순이익|(?<![사현])실적|매출액|흑자|(?<!최)적자|상장|유상증자|배당|주주|자사주|지분(?!석|류|할)|증권|코인|투자 ?유치|(?<![A-Za-z])(?:IPO|ETF)(?![A-Za-z])/i,
  인사부고: /(?<![가-힣])인사(?!이트|이드|업|용)|(?:정기|임원|승진|조직)인사|(?<![가-힣])(?:부고|별세)|승진|선임|취임|임명|영입|내정(?!보)|신임|퇴임|임원/,
  채용교육: /채용|공채|인턴|(?<![가-힣])구인|취업|일자리|교육생|수강|(?<!수)수료|모집|(?<!다)양성|아카데미|부트캠프|강좌|특강|교육 ?과정|(?<![가-힣])국비|직업 ?훈련|(?:홍보|경영|마케팅)학과|학과 ?(?:개설|신설)|대학교|대학생|대학원|공모전|서포터즈|기자단|체험단/,
  수상협약: /(?<!특)수상(?!한|하)|(?<![가-힣])시상|어워드|어워즈|선정(?! ?(?:기준|방식|방법|적))|인증 ?획득|협약|맞손|손잡|(?<![A-Za-z])MOU(?![A-Za-z])/i,
  사회공헌: /봉사|기부(?!터)|후원|나눔|(?<![가-힣])성금|사회공헌|장학/,
  행사할인: /이벤트|할인|경품|쿠폰|증정|적립|페이백|프로모션|특가|기획전|팝업(?! ?광고)|응모|추첨|세일(?!즈)|페스타|세미나|웨비나|설명회|컨퍼런스|콘퍼런스|포럼|간담회|개최|성료/,
  신제품: /신제품|신상품|신메뉴|런칭|론칭|(?<![노수매배])출시 ?기념/,
  지역관광: /관광|축제|지자체|군청|구청|도청|특산|농산물|수산물|전통시장|박람회|엑스포|여행|고향사랑|지역 ?경제/,
  정치: /대통령|여당|야당|민주당|국민의힘|(?<![가-힣])(?:총선|대선)|지방선거|선거|공천|탄핵|시의원|도의원|정치/,
  연예: /배우(?!는|기|고|자|려|며|면|다)|(?<![가-힣])가수(?!요)|아이돌|걸그룹|보이그룹|드라마|(?<!운)영화|예능|콘서트|앨범|컴백|팬미팅|뮤직비디오|화보(?!다)|열애|광고 ?모델|전속 ?모델|앰버서더|앰배서더|홍보대사|발탁/,
  스포츠: /야구|축구|농구|배구|골프|월드컵|올림픽|선수|구단|스포츠|마라톤|KBO|K리그/,
  회사홍보: /마케팅 ?(?:강화|확대|박차|시동|나[서선]|전략 모색)|(?:서비스|솔루션|플랫폼|프로그램) ?[‘'「]|제작 ?서비|맞춤형 통|고용 ?\d|연봉|창립|\d+주년|업무 ?협/,
  의료: /병원|의원(?!회)|치과|한의|의료 ?기기|피부과|(?<!생)성형/,
  뜻이다름: /음란|도박|마약|성매매|보이스피싱|광고물|현수막|전단지|분양|아파트|오피스텔|의료 ?광고|\[포토|포토뉴스/,
});
// "출시"는 작은 회사의 제품 홍보가 대부분이라 버리되, 큰 광고 매체의 새 상품 소식은 남긴다.
const LAUNCH_RE = /(?<![노수매배])출시|선보[여이였인]|선봬/; // 노출시간·수출시장·매출시 는 출시가 아니다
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
const COMPANIES = [/네이버|스마트스토어/, /쿠팡/, /11번가/, /G마켓|지마켓|옥션/i, /카카오/, /구글|유튜브|제미나이/, /메타(?!버스)|인스타그램|페이스북/, /틱톡/, /오픈AI|챗GPT/i, /아마존/, /토스(?!트)/, /당근/];

// 비교에 쓰는 값은 기사마다 한 번만 셈해 둔다(견줄 때마다 다시 셈하면 800건에 20초가 걸린다).
function prepare(article) {
  return {
    ...article,
    publishedMs: Date.parse(article.publishedAt),
    key: dedupeKey(article.title),
    tokens: titleTokens(article.title),
    companies: COMPANIES.flatMap((re, index) => re.test(article.title) ? [index] : []),
  };
}
const differentCompanies = (a, b) => a.companies.length > 0 && b.companies.length > 0 && !a.companies.some((company) => b.companies.includes(company));

// home-feed 의 similarTitles 와 같은 규칙(같은 날 2낱말, 다른 날 3낱말, 짧은 쪽의 절반 이상). 미리 셈한 낱말만 쓴다.
function similarWords(a, b) {
  const [small, large] = a.tokens.size <= b.tokens.size ? [a.tokens, b.tokens] : [b.tokens, a.tokens];
  if (small.size < 3) return false;
  const need = Math.max(Math.abs(a.publishedMs - b.publishedMs) < DAY_MS ? 2 : 3, small.size / 2);
  let shared = 0;
  for (const token of small) if (large.has(token)) shared += 1;
  return shared >= need;
}
const sameTitle = (a, b) => !differentCompanies(a, b) && (a.key === b.key || similarWords(a, b));
export function sameStory(a, b) {
  return a.link === b.link || sameTitle(prepare(a), prepare(b));
}

// 앞에 있는 기사를 남긴다. 주소와 제목 열쇠는 표에서 바로 찾고, 거기서 남은 최신 limit 건만 제목 낱말을 견준다.
function distinct(entries, limit = Infinity) {
  const links = new Set();
  const byKey = new Map();
  let rows = entries.filter((entry) => {
    const twins = byKey.get(entry.key) || [];
    if (links.has(entry.link) || twins.some((twin) => !differentCompanies(twin, entry))) return false;
    links.add(entry.link);
    byKey.set(entry.key, [...twins, entry]);
    return true;
  });
  if (rows.length > limit) {
    const newest = new Set([...rows].sort((a, b) => b.publishedMs - a.publishedMs).slice(0, limit));
    rows = rows.filter((entry) => newest.has(entry));
  }
  const kept = [];
  for (const entry of rows) if (!kept.some((other) => sameTitle(other, entry))) kept.push(entry);
  return kept;
}

// 한 회사의 발표를 매체마다 다른 제목으로 쓴 기사("KT나스미디어 …" 4건)는 최신 2건만 남긴다.
// 흔한 낱말이 회사 이름으로 잡히지 않게 다섯 글자 이상이고 아래 표에 없는 말만 본다.
const COMMON_WORD_RE = /^(?:인스타그램|페이스북|스마트스토어|라이브커머스|이커머스|크리에이터|인플루언서|디지털마케팅|퍼포먼스|에이전트|알고리즘|마케팅|플랫폼|오버뷰|캠페인|콘텐츠|네이버|카카오|유튜브|크로스오버|소상공인|자영업자|개인정보)/;
// "온라인광고", "브랜드마케팅"처럼 붙여 쓴 흔한 말도 회사 이름이 아니다.
const COMMON_TAIL_RE = /(?:광고|마케팅|플랫폼|시장|브랜드|서비스|커머스|캠페인|전략|콘텐츠|데이터|트렌드|컨설팅|대행사|솔루션|매출|판매자|소비자|이용자|마케터)$/;
const MAX_SAME_NAME = 2;
function limitRepeatedNames(rows) {
  const seen = new Map();
  return rows.filter(({ title }) => {
    const names = new Set((title.match(/[A-Za-z]*[가-힣]{4,}|[A-Z]{2,}[가-힣]{2,}/gu) || []).map((name) => name.replace(/(?:에서|으로|까지|부터|이|가|은|는|을|를|의|와|과|도|에|로)$/u, "")).filter((name) => name.length >= 5 && !COMMON_WORD_RE.test(name) && !COMMON_TAIL_RE.test(name)));
    if ([...names].some((name) => (seen.get(name) || 0) >= MAX_SAME_NAME)) return false;
    for (const name of names) seen.set(name, (seen.get(name) || 0) + 1);
    return true;
  });
}

// ── 분류 ─────────────────────────────────────────────────────────
const isWebLink = (link) => { try { return ["http:", "https:"].includes(new URL(link).protocol); } catch { return false; } };

function marketingArticle(item, nowMs) {
  const title = stripHtml(item.title);
  const publishedMs = Date.parse(item.pubDate || "");
  if (!isWithinWindow(publishedMs, nowMs, WINDOW_DAYS) || !passesMarketingTitleGate(title)) return undefined;
  return { title, link: item.originallink, source: sourceHost(item.originallink), publishedAt: new Date(publishedMs).toISOString(), topic: articleTopic(title) };
}
// home-feed 의 기사 규칙(날짜·제목·문맥)을 한 건씩 물어본다. 여러 건을 한꺼번에 넣으면 그 안의 제목 비교가 느리다.
// 구인 글은 공개 첫 화면에서만 더 뺀다("판매자센터 운영 담당 모집…신입 지원 가능").
// "신입점 판매자", "광고 도구인 AI" 같은 말은 구인 글이 아니다.
const JOB_RE = /채용|(?<![가-힣])신입(?!점)|경력직|담당 ?모집|직원 ?모집|(?<![가-힣])구인/;
// 기간은 여기서 먼저 본다(14일). home-feed 의 7일 규칙에는 "기사가 나온 순간"을 지금으로 건네 제목·문맥 규칙만 쓴다.
const brandArticle = (brand) => (item, nowMs) => {
  const publishedMs = Date.parse(item.pubDate || "");
  if (!isWithinWindow(publishedMs, nowMs, WINDOW_DAYS) || JOB_RE.test(stripHtml(item.title))) return undefined;
  return buildBrandSection(brand, [[item]], publishedMs).all[0];
};

// 앞에 있는 분류가 같은 기사를 먼저 갖는다. 그래서 marketing 이 맨 뒤다.
const SECTIONS = [
  { group: "naver", queries: NAVER_NEWS_QUERIES, pick: brandArticle("naver") },
  { group: "coupang", queries: COUPANG_NEWS_QUERIES, pick: brandArticle("coupang") },
  { group: "openmarket", queries: OPENMARKET_NEWS_QUERIES, pick: brandArticle("openmarket") },
  { group: "marketing", queries: MARKETING_NEWS_QUERIES, pick: marketingArticle },
];

function sectionEntries({ group, pick }, items, nowMs) {
  const entries = [];
  for (const item of items) {
    const link = [item?.originallink, item?.link].find(isWebLink);
    const article = link && pick({ ...item, originallink: link }, nowMs);
    if (article) entries.push(prepare({ ...article, group }));
  }
  const rows = distinct(entries.sort((a, b) => b.publishedMs - a.publishedMs), MAX_PER_SECTION); // 같은 이야기는 최신 것을 남긴다
  return group === "marketing" ? limitRepeatedNames(rows) : rows;
}

// ── 모으기 ───────────────────────────────────────────────────────
async function searchNews(config, query, fetchImpl, stopSignal, nowMs) {
  const params = new URLSearchParams({ query, sort: "sim", display: String(ITEMS_PER_QUERY), start: "1" });
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timer = setTimeout(abort, QUERY_TIMEOUT_MS);
  stopSignal.addEventListener("abort", abort, { once: true });
  try {
    const { response } = await fetchHubSearch(config, "news", params, { fetchImpl, signal: controller.signal, nowMs });
    if (!response.ok) {
      response.body?.cancel().catch(() => {}); // 기다리지 않는다: 본문 정리가 늦어져도 나머지 검색을 막지 않게
      throw new Error(`http_${response.status}`);
    }
    const payload = await response.json();
    if (!Array.isArray(payload?.items)) throw new Error("invalid_response");
    return payload.items;
  } finally {
    clearTimeout(timer);
    stopSignal.removeEventListener("abort", abort);
  }
}

// 기록에는 정해 둔 원인 이름만 남긴다(주소·열쇠·원문 오류 글은 남기지 않는다).
function failureReason(error) {
  if (/^(?:http_\d{3}|invalid_response)$/.test(error?.message || "")) return error.message;
  if (error?.code === "NAVER_API_NOT_CONFIGURED") return "not_configured";
  return error?.name === "AbortError" ? "timeout" : "network";
}

// 분류마다 검색어별 결과. 못 받은 검색어는 null 이다.
// 429 를 하나라도 받거나 10초가 지나면, 아직 안 보낸 검색은 버리고 보내 둔 검색은 끊는다.
async function searchAll(config, fetchImpl, nowMs) {
  const jobs = SECTIONS.flatMap(({ group, queries }) => queries.map((query, index) => ({ group, query, index })));
  const results = new Map(SECTIONS.map(({ group, queries }) => [group, queries.map(() => null)]));
  const reasons = new Set();
  const stop = new AbortController();
  const timer = setTimeout(() => { reasons.add("timeout"); stop.abort(); }, TOTAL_TIMEOUT_MS);
  const worker = async () => {
    while (jobs.length && !stop.signal.aborted) {
      const job = jobs.shift();
      try {
        results.get(job.group)[job.index] = await searchNews(config, job.query, fetchImpl, stop.signal, nowMs);
      } catch (error) {
        const reason = failureReason(error);
        if (stop.signal.aborted && reason !== "http_429") return; // 멈춘 까닭은 이미 적었다
        reasons.add(reason);
        if (reason === "http_429") stop.abort();
      }
    }
  };
  try { await Promise.all(Array.from({ length: CONCURRENCY }, worker)); } finally { clearTimeout(timer); }
  return { results, reasons: [...reasons] };
}

// 던지지 않는다. { body, cacheControl } 을 돌려준다.
export function createOpenNewsLoader({ env = process.env, fetchImpl = globalThis.fetch, now = Date.now } = {}) {
  let sections = new Map(); // 분류 → 마지막으로 제대로 모은 { entries, at }
  let merged = []; // 분류를 합쳐 겹침을 없앤 최신순 목록
  let degraded = false; // 마지막 모으기가 온전하지 않았다
  let nextAt = 0; // 이 시각까지는 네이버에 다시 묻지 않는다
  let cacheControl = OPEN_NEWS_CACHE.failed;
  let pending = null;

  async function refresh() {
    const startedAt = now();
    let holdMs = FAILURE_HOLD_MS;
    let report;
    cacheControl = OPEN_NEWS_CACHE.retrying; // 끝까지 가지 못하면 이 값으로 남는다
    try {
      const { results, reasons } = await searchAll(naverApiProviderConfig(env), fetchImpl, startedAt);
      const limited = reasons.includes("http_429");
      if (limited) holdMs = LIMITED_HOLD_MS; // 아래에서 오류가 나도 10분은 쉰다
      const next = new Map(sections);
      const failed = [];
      let fresh = 0; // 이번에 새로 거른 기사 수
      for (const section of SECTIONS) {
        const answers = results.get(section.group);
        const items = answers.flatMap((answer) => answer || []);
        const entries = sectionEntries(section, items, startedAt);
        // 거른 기사가 있으면 바꾼다. 모든 검색이 답했는데 걸러 보니 0건이면 이전 기사(기간 안의 것만 보인다)를 그대로 둔다.
        // 원자료까지 0건이거나 답이 빠졌는데 0건이면 장애로 본다.
        fresh += entries.length;
        if (entries.length) next.set(section.group, { entries, at: startedAt });
        else if (!(items.length && answers.every(Boolean))) failed.push(section.group);
        else if (!next.has(section.group)) next.set(section.group, { entries, at: startedAt });
      }
      // 기간이 지난 기사를 먼저 뺀다. 안 그러면 곧 사라질 옛 기사가 같은 제목의 새 기사를 밀어낸다.
      // 같은 이야기는 최근 7일 → 이번에 새로 모은 분류 → 앞 분류 순으로 하나만 남긴다(marketing 이 맨 뒤인 까닭). 분류 안에서는 이미 최신 것을 남겼다.
      // 최근 7일을 먼저 보지 않으면 앞 분류(또는 방금 다시 모은 분류)의 12일 전 기사가 다른 분류의 오늘 기사를 밀어낸다.
      const renewed = (entry) => next.get(entry.group).at === startedAt;
      const kstDay = (ms) => Math.floor((ms + 9 * 60 * 60_000) / DAY_MS); // 화면의 '최근 7일'과 같은 한국 날짜 기준
      const thisWeek = (entry) => kstDay(startedAt) - kstDay(entry.publishedMs) < 7;
      const rows = distinct(SECTIONS.flatMap(({ group }) => next.get(group)?.entries || [])
        .sort((a, b) => Number(thisWeek(b)) - Number(thisWeek(a)) || Number(renewed(b)) - Number(renewed(a))).filter(({ publishedMs }) => isWithinWindow(publishedMs, startedAt, WINDOW_DAYS)))
        .sort((a, b) => b.publishedMs - a.publishedMs);
      // 여기까지 오류 없이 끝났을 때만 한꺼번에 바꾼다.
      const failedQueries = [...results.values()].flat().filter((answer) => !answer).length;
      sections = next;
      merged = rows;
      degraded = failed.length > 0 || failedQueries > 0;
      const allFailed = failed.length === SECTIONS.length;
      const sound = !degraded && fresh > 0; // 모두 답했고 새 기사도 있다
      if (!limited) holdMs = sound ? FRESH_MS : allFailed ? FAILURE_HOLD_MS : PARTIAL_HOLD_MS;
      cacheControl = sound ? OPEN_NEWS_CACHE.ok : allFailed && !limited ? OPEN_NEWS_CACHE.retrying : OPEN_NEWS_CACHE.degraded;
      if (degraded) report = { event: "open_news_incomplete", failed, failedQueries, reasons };
    } catch {
      degraded = true; // 이전 기사는 그대로 두고 잠시 쉰다
      report = { event: "open_news_build_failed" };
    }
    nextAt = now() + holdMs;
    if (report) console.warn(JSON.stringify({ level: "warn", ...report }));
  }

  function answer() {
    const nowMs = now();
    const live = merged.filter(({ publishedMs }) => isWithinWindow(publishedMs, nowMs, WINDOW_DAYS));
    if (!live.length && degraded) return { body: { ok: false, reason: "news_unavailable", articles: [] }, cacheControl: OPEN_NEWS_CACHE.failed };
    // 실제로 내보내는 기사의 분류 가운데 가장 먼저 모은 시각. 이전 기사가 섞였으면 그 기사를 모은 때를 말한다.
    const articles = live.slice(0, MAX_ARTICLES);
    const shown = new Set(articles.map(({ group }) => group));
    const times = [...sections].filter(([group]) => !live.length || shown.has(group)).map(([, { at }]) => at);
    return {
      body: {
        ok: true,
        updatedAt: new Date(Math.min(...times)).toISOString(),
        asOf: new Date(nowMs).toISOString(), // 화면이 오늘·최근 7일·14일을 세는 기준
        articles: articles.map(({ title, link, source, publishedAt, topic, group }) => ({ title, link, source, publishedAt, topic, group })),
        ...(live.length > MAX_ARTICLES ? { truncated: true } : {}),
      },
      cacheControl,
    };
  }

  // 같은 순간에 여러 명이 와도 네이버에는 한 번만 묻는다.
  return async function loadOpenNews() {
    if (now() >= nextAt) {
      pending ??= refresh().finally(() => { pending = null; });
      await pending;
    }
    return answer();
  };
}

export const loadPublicOpenNews = createOpenNewsLoader();
