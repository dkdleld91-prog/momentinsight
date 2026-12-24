import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { COUPANG_NEWS_QUERIES, NAVER_NEWS_QUERIES, OPENMARKET_NEWS_QUERIES } from "./handlers/home-feed.mjs";
import {
  MARKETING_NEWS_QUERIES, OPEN_NEWS_CACHE_FAILED, OPEN_NEWS_CACHE_OK,
  createOpenNewsLoader, mergeOpenNews, openNewsCacheControl, passesMarketingTitleGate, sameStory,
} from "./public-open-news.mjs";

const NOW = Date.parse("2026-12-24T03:00:00Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const env = { NAVER_API_HUB_MODE: "hub", NAVER_API_HUB_CLIENT_ID: "hub-test-id", NAVER_API_HUB_CLIENT_SECRET: "hub-test-secret" };
const TOTAL_QUERIES = NAVER_NEWS_QUERIES.length + COUPANG_NEWS_QUERIES.length + OPENMARKET_NEWS_QUERIES.length + MARKETING_NEWS_QUERIES.length;
let serial = 0;
const news = (title, { hours = 5, link = `https://news.example.com/${++serial}`, originallink = link, description = "셀러 수수료 정산 이야기" } = {}) => (
  { title, description, link, originallink, pubDate: new Date(NOW - hours * HOUR).toUTCString() });
const groupOf = (query) => MARKETING_NEWS_QUERIES.includes(query) ? "marketing" : NAVER_NEWS_QUERIES.includes(query) ? "naver" : COUPANG_NEWS_QUERIES.includes(query) ? "coupang" : "openmarket";
const SAMPLE = {
  naver: [news("네이버 스마트스토어 정산 주기 개편 안내", { hours: 3 })],
  coupang: [news("쿠팡 판매자 수수료 체계 손본다", { hours: 2 })],
  openmarket: [news("11번가 셀러 정산일 앞당긴다", { hours: 4 })],
  marketing: [news("디지털 광고 시장 올해 두 자릿수 성장 전망", { hours: 1 })],
};

function fixture(byGroup = SAMPLE) {
  const state = { now: NOW, queries: [], active: 0, peak: 0, byGroup: { ...byGroup } };
  state.fetchImpl = async (url, options) => {
    const target = new URL(url);
    assert.match(target.pathname, /\/search\/v1\/news$/u);
    assert.deepEqual(Object.keys(options.headers), ["X-NCP-APIGW-API-KEY-ID", "X-NCP-APIGW-API-KEY"]);
    assert.equal(target.searchParams.get("display"), "30");
    const query = target.searchParams.get("query");
    state.queries.push(query);
    state.peak = Math.max(state.peak, ++state.active);
    await new Promise((resolve) => setImmediate(resolve));
    state.active -= 1;
    const items = state.byGroup[groupOf(query)];
    if (items instanceof Error) throw items;
    if (items instanceof Response) return items.clone();
    return Response.json({ items });
  };
  state.load = createOpenNewsLoader({ env, fetchImpl: state.fetchImpl, now: () => state.now });
  return state;
}
async function quiet(run) {
  const warn = console.warn;
  const lines = [];
  console.warn = (line) => lines.push(line);
  try { return { value: await run(), lines }; } finally { console.warn = warn; }
}

// ── 마케팅·광고 제목 거르개 (모두 지어낸 제목) ─────────────────────
const PASS = [
  "네이버 검색광고 입찰 방식 개편…소액 광고주 부담 줄어드나",
  "퍼포먼스 마케팅 한계 왔다, 브랜드로 돌아서는 기업들",
  "AI 검색 시대, GEO가 SEO를 대체할까",
  "네이버 AI 브리핑 확대에 콘텐츠 노출 판도 바뀐다",
  "구글, AI 모드에 광고 넣는다",
  "메타, 인스타그램 릴스 광고 상품 개편",
  "리테일 미디어, 유통사 새 먹거리로",
  "온라인 광고 시장 성장세 둔화…모바일은 견조",
  "공정위, SNS 뒷광고 점검 강화",
  "숏폼 커머스에 몰리는 인플루언서 마케팅 예산",
  "쿠키 없는 시대의 리타겟팅 해법",
  "광고비 줄인 중소 셀러, 자사몰로 눈 돌린다",
  "마케터가 배우는 생성형 AI 활용법",
  "수수료보다 무서운 광고비, 셀러 마케팅 전략은",
  "디지털 마케팅 인사이트: 고객 데이터로 성과 읽기",
  "성공시킨 브랜드 마케팅의 공통점",
  "개인사업자도 쉽게 하는 키워드 광고",
  "콘텐츠 다양성이 만든 유튜브 광고 효과",
  "세일즈와 마케팅 데이터를 잇는 CRM 마케팅",
  "네이버, 새 검색 광고 상품 출시",
  "챗GPT에 광고 붙는다…오픈AI 수익화 시동",
  "틱톡 크리에이터 협찬 단가 공개",
  "팝업 광고 규제 어디까지 왔나, 온라인 광고 업계 촉각",
  "ROAS만 보면 놓치는 것들",
];
const REJECT = [
  ["마케팅 낱말 없음", "겨울철 난방비 아끼는 방법"],
  ["넓은 말뿐", "버스 정류장 광고 눈길"],
  ["다른 영문의 일부", "SEOUL 겨울 안내"],
  ["주가", "디지털 광고 대장주 주가 급등"],
  ["실적", "광고 플랫폼 기업 3분기 영업이익 20% 늘어"],
  ["공시", "애드테크 기업, 유상증자 공시"],
  ["인사", "[인사] 예시기획 디지털 마케팅 본부"],
  ["선임", "예시커머스, 마케팅 플랫폼 총괄 선임"],
  ["부고", "[부고] 예시광고대행 대표 모친상"],
  ["채용", "예시컴퍼니, 퍼포먼스 마케팅 경력 채용"],
  ["교육생 모집", "디지털 마케팅 교육생 모집"],
  ["수료", "검색광고 실무 과정 수료식 열려"],
  ["수상", "예시애드, 디지털 광고 대상 수상"],
  ["업무협약", "예시시-예시대행사, 온라인 광고 업무협약"],
  ["봉사·기부", "광고 대행사 임직원 연탄 나눔 봉사"],
  ["이벤트", "네이버 광고 신규 광고주 이벤트"],
  ["할인", "인스타그램 광고 보고 온 고객 30% 할인"],
  ["경품", "브랜드 마케팅 설문 참여하면 경품"],
  ["세미나", "AI 검색 최적화 무료 세미나"],
  ["신제품", "예시식품, 신제품 디지털 마케팅 돌입"],
  ["작은 회사 출시", "예시테크, AI 마케팅 솔루션 출시"],
  ["지역 관광", "예시군, 유튜브로 관광 마케팅"],
  ["정치", "지방선거 앞두고 온라인 광고 급증"],
  ["연예", "예시가수, 유튜브 광고 모델 발탁"],
  ["연예 퍼포먼스", "신인 그룹 퍼포먼스 영상 유튜브 1천만 돌파"],
  ["크리에이터 근황", "유튜브 크리에이터 예시, 결혼 발표"],
  ["스포츠", "프로야구 구단의 디지털 마케팅"],
  ["다른 뜻", "불법 광고물 정비 플랫폼 도입"],
  ["메타버스", "메타버스 광고 눈길"],
];
test("마케팅 제목 거르개: 실무 기사는 통과한다", () => {
  for (const title of PASS) assert.equal(passesMarketingTitleGate(title), true, title);
});
test("마케팅 제목 거르개: 주가·인사·채용·수상·행사·지역·정치·연예·스포츠는 버린다", () => {
  for (const [why, title] of REJECT) assert.equal(passesMarketingTitleGate(title), false, `${why}: ${title}`);
  for (const title of ["", null, undefined]) assert.equal(passesMarketingTitleGate(title), false);
});
test("마케팅 검색어는 겹치지 않는 10개 이하", () => {
  assert.ok(MARKETING_NEWS_QUERIES.length <= 10);
  assert.equal(new Set(MARKETING_NEWS_QUERIES).size, MARKETING_NEWS_QUERIES.length);
});

// ── 합치기 ───────────────────────────────────────────────────────
const article = (title, { hours = 1, link = `https://a.example.com/${++serial}` } = {}) => ({ title, link, source: "a.example.com", publishedAt: new Date(NOW - hours * HOUR).toISOString(), topic: "" });

test("같은 기사 판정: 주소·제목이 같거나 비슷하면 하나, 서로 다른 회사 이야기면 따로", () => {
  assert.ok(sameStory(article("가나다", { link: "https://a.example.com/x" }), article("전혀 다른 제목", { link: "https://a.example.com/x" })));
  assert.ok(sameStory(article("구글 검색 광고 정책 개편 발표"), article("구글, 검색 광고 정책 바꾼다…개편 발표")));
  assert.ok(!sameStory(article("구글 1분기 광고 매출 급증"), article("메타 1분기 광고 매출 급증")));
  assert.ok(!sameStory(article("네이버 검색 결과 바뀐다"), article("쿠팡 물류 센터 늘린다")));
});

test("분류가 겹치면 marketing 이 물러나고, 최신순·약속한 칸만 남는다", () => {
  const shared = "네이버 검색광고 수수료 정산 개편";
  const merged = mergeOpenNews(new Map([
    ["marketing", [article(shared, { hours: 1 }), article("리테일 미디어 새 먹거리로", { hours: 9 })]],
    ["naver", [article(shared, { hours: 2 })]],
    ["coupang", [article("쿠팡 입점 규제 법안 논의", { hours: 1 })]],
  ]), NOW);
  assert.deepEqual(merged.map(({ group }) => group), ["coupang", "naver", "marketing"]);
  assert.ok(merged.every((row) => JSON.stringify(Object.keys(row)) === JSON.stringify(["title", "link", "source", "publishedAt", "topic", "group"])));
});

test("7일 밖·미래·http(s) 가 아닌 주소는 버리고 80건을 넘기지 않는다", () => {
  const many = Array.from({ length: 95 }, (_, n) => article(`가${n} 나${n} 다${n}`, { hours: n }));
  const merged = mergeOpenNews(new Map([["marketing", many]]), NOW);
  assert.equal(merged.length, 80);
  assert.equal(merged[0].publishedAt, new Date(NOW).toISOString());
  assert.equal(merged[79].publishedAt, new Date(NOW - 79 * HOUR).toISOString());
  assert.deepEqual(mergeOpenNews(new Map([["naver", [
    article("지난 기사", { hours: 7 * 24 + 1 }), article("미래 기사", { hours: -2 }), article("나쁜 주소", { link: "javascript:alert(1)" }), article("빈 주소", { link: "" }),
  ]]]), NOW), []);
});

// ── 모으기 ───────────────────────────────────────────────────────
test("정상: 네 분류를 모으고 1시간 저장한다", async () => {
  const f = fixture();
  const body = await f.load();
  assert.equal(body.ok, true);
  assert.equal(body.updatedAt, new Date(NOW).toISOString());
  assert.deepEqual(body.articles.map(({ group }) => group), ["marketing", "coupang", "naver", "openmarket"]);
  assert.equal(body.articles[0].source, "news.example.com");
  assert.equal(f.queries.length, TOTAL_QUERIES);
  assert.ok(f.peak <= 8, `동시 요청 ${f.peak}`);
  assert.equal(openNewsCacheControl(body), OPEN_NEWS_CACHE_OK);
  f.now += HOUR - 1;
  assert.equal(await f.load(), body);
  assert.equal(f.queries.length, TOTAL_QUERIES);
  f.now += 1;
  await f.load();
  assert.equal(f.queries.length, TOTAL_QUERIES * 2);
});

test("같은 순간의 요청은 한 번으로 합친다", async () => {
  const f = fixture();
  const bodies = await Promise.all(Array.from({ length: 20 }, () => f.load()));
  assert.ok(bodies.every((body) => body === bodies[0]));
  assert.equal(f.queries.length, TOTAL_QUERIES);
});

test("마케팅 기사: 태그를 벗기고, 비슷한 제목은 하나만, 원문 주소가 이상하면 네이버 주소를 쓴다", async () => {
  const f = fixture({ ...SAMPLE, marketing: [
    news("<b>검색광고</b> &quot;자동 입찰&quot; 늘리는 광고주들", { originallink: "javascript:alert(1)", link: "https://n.news.naver.com/1" }),
    news("검색광고 자동 입찰 늘리는 광고주들 많아져"),
    news("디지털 광고 업계 지난달 소식", { hours: 24 * 8 }),
    news("디지털 광고 기업 주가 급등"),
  ] });
  const rows = (await f.load()).articles.filter(({ group }) => group === "marketing");
  assert.deepEqual(rows.map(({ title, link, source }) => [title, link, source]), [["검색광고 \"자동 입찰\" 늘리는 광고주들", "https://n.news.naver.com/1", "n.news.naver.com"]]);
});

test("한 분류가 실패해도 나머지는 돌려주고 10분 뒤 다시 모은다", async () => {
  const f = fixture({ ...SAMPLE, marketing: Response.json({ errorMessage: "hub-test-secret" }, { status: 429 }) });
  const { value: body, lines } = await quiet(f.load);
  assert.equal(body.ok, true);
  assert.deepEqual(body.articles.map(({ group }) => group), ["coupang", "naver", "openmarket"]);
  assert.deepEqual(JSON.parse(lines[0]), { level: "warn", event: "open_news_incomplete", failed: ["marketing"], failedQueries: 10, reasons: ["http_429"] });
  f.byGroup.marketing = SAMPLE.marketing;
  f.now += 10 * 60_000;
  assert.equal((await f.load()).articles.length, 4);
});

test("전에 모아 둔 분류는 실패해도 남는다", async () => {
  const f = fixture();
  await f.load();
  f.now += HOUR;
  f.byGroup.coupang = new Error("network");
  const { value: body } = await quiet(f.load);
  assert.equal(body.articles.length, 4);
  assert.equal(body.updatedAt, new Date(f.now).toISOString());
});

test("전부 실패: 옛 결과가 있으면 그 시각 그대로, 없으면 ok:false — 2분은 다시 묻지 않는다", async () => {
  const down = Object.fromEntries(Object.keys(SAMPLE).map((group) => [group, new Error("hub-test-secret")]));
  const cold = fixture(down);
  const { value: failed, lines } = await quiet(cold.load);
  assert.deepEqual(failed, { ok: false, reason: "news_unavailable", articles: [] });
  assert.equal(openNewsCacheControl(failed), OPEN_NEWS_CACHE_FAILED);
  assert.doesNotMatch(lines.join(), /hub-test/u);
  assert.equal(await cold.load(), failed);
  assert.equal(cold.queries.length, TOTAL_QUERIES);
  cold.byGroup = SAMPLE;
  cold.now += 2 * 60_000;
  assert.equal((await cold.load()).ok, true);

  const warm = fixture();
  await warm.load();
  warm.byGroup = down;
  warm.now += 2 * HOUR;
  const { value: stale } = await quiet(warm.load);
  assert.equal(stale.ok, true);
  assert.equal(stale.articles.length, 4);
  assert.equal(stale.updatedAt, new Date(NOW).toISOString(), "옛 결과를 새 것처럼 보이지 않는다");
  warm.now += 8 * DAY;
  assert.equal((await quiet(warm.load)).value.ok, false, "옛 결과도 7일이 지나면 없는 것과 같다");
});

test("네이버가 답하지 않아도 10초 안에 끝나고, 시간이 지난 뒤에는 새 검색을 보내지 않는다", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let sent = 0;
  const load = createOpenNewsLoader({ env, now: () => NOW, fetchImpl: (url, { signal }) => new Promise((resolve, reject) => {
    sent += 1;
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  }) });
  const { value: body, lines } = await quiet(async () => {
    const work = load();
    for (const ms of [4_000, 4_000, 2_000]) { t.mock.timers.tick(ms); for (let n = 0; n < 5; n++) await new Promise((resolve) => setImmediate(resolve)); }
    return work;
  });
  assert.equal(body.ok, false);
  assert.equal(sent, 24);
  assert.deepEqual(JSON.parse(lines[0]).reasons, ["timeout"]);
});

test("원자료가 한 건도 없거나 모양이 다르거나 열쇠가 없으면 실패로 본다", async () => {
  const empty = Object.fromEntries(Object.keys(SAMPLE).map((group) => [group, []]));
  assert.equal((await quiet(fixture(empty).load)).value.ok, false);
  const odd = Object.fromEntries(Object.keys(SAMPLE).map((group) => [group, Response.json({ hello: 1 })]));
  assert.equal((await quiet(fixture(odd).load)).value.ok, false);
  const { value, lines } = await quiet(createOpenNewsLoader({ env: {}, fetchImpl: () => assert.fail("열쇠가 없으면 나가지 않는다"), now: () => NOW }));
  assert.equal(value.ok, false);
  assert.deepEqual(JSON.parse(lines[0]).reasons, ["not_configured"]);
});

test("실제 경로: 실패해도 200 · 빈 목록 · 짧은 저장, 다른 요청 방식은 405, 예전 뉴스 경로는 그대로", async () => {
  const saved = { mode: process.env.NAVER_API_HUB_MODE, fetch: globalThis.fetch };
  process.env.NAVER_API_HUB_MODE = "not-configured";
  globalThis.fetch = () => assert.fail("이 시험은 밖으로 나가지 않는다");
  try {
    const { default: route } = await import("../../api/public/[resource].mjs");
    const call = async (url, method = "GET") => {
      const res = { headers: {}, setHeader(key, value) { this.headers[key] = value; }, end(body) { this.body = body; } };
      await route({ method, url, headers: { cookie: "private" } }, res);
      return res;
    };
    const { value: res } = await quiet(() => call("/api/public/open-news"));
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers["cache-control"], "public, s-maxage=120");
    assert.deepEqual(JSON.parse(res.body), { ok: false, reason: "news_unavailable", articles: [] });
    assert.equal((await call("/api/public/open-news", "POST")).statusCode, 405);
    assert.equal((await call("/api/public/open-news2")).statusCode, 404);
    const old = JSON.parse((await call("/api/public/market-news")).body);
    assert.equal(old.ok, true);
    assert.doesNotMatch(JSON.stringify(old), /"all"/u);
  } finally {
    globalThis.fetch = saved.fetch;
    if (saved.mode === undefined) delete process.env.NAVER_API_HUB_MODE; else process.env.NAVER_API_HUB_MODE = saved.mode;
  }
});

test("성공 저장 머리글은 약속대로이고, 순위·데이터랩·세션 모듈을 직접 가져오지 않는다", () => {
  assert.equal(OPEN_NEWS_CACHE_OK, "public, s-maxage=1800, stale-while-revalidate=3600");
  assert.equal(OPEN_NEWS_CACHE_FAILED, "public, s-maxage=120");
  const source = fs.readFileSync(new URL("./public-open-news.mjs", import.meta.url), "utf8");
  assert.deepEqual([...source.matchAll(/from "([^"]+)"/gu)].map((match) => match[1]), ["./naver-api-hub.mjs", "./handlers/home-feed.mjs"]);
  assert.doesNotMatch(source, /naverDatalabRequest|supabase/iu);
});
