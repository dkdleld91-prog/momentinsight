import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { COUPANG_NEWS_QUERIES, NAVER_NEWS_QUERIES, OPENMARKET_NEWS_QUERIES, dedupeKey, similarTitles } from "./handlers/home-feed.mjs";
import { MARKETING_NEWS_QUERIES, OPEN_NEWS_CACHE, createOpenNewsLoader, passesMarketingTitleGate, sameStory } from "./public-open-news.mjs";

const NOW = Date.parse("2026-12-24T03:00:00Z");
const HOUR = 3_600_000;
const MINUTE = 60_000;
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
    assert.equal(target.searchParams.get("display"), "100");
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
  "성공시킨 브랜드 마케팅의 공통점, 데이터로 보니",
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
// 버릴 말이 다른 낱말 속에 우연히 든 제목 — 살려야 한다. (왼쪽은 우연히 든 글자)
const LOOKALIKE = [
  ["주가", "광고주가 알아야 할 검색광고 전략"],
  ["주가", "점주가 직접 하는 네이버 광고"],
  ["매수", "판매수수료와 광고비 함께 줄이는 법"],
  ["매수", "구매수보다 재방문이 중요한 퍼포먼스 마케팅"],
  ["실적", "현실적인 온라인 광고 예산 세우기"],
  ["실적", "사실적인 AI 광고 영상, 어디까지 허용되나"],
  ["지분", "메시지분석으로 본 CRM 마케팅"],
  ["공시", "개인정보 제공시 달라지는 맞춤형 광고"],
  ["적자", "최적자동입찰 시대, 검색광고 담당자의 일"],
  ["인사", "1인사업자를 위한 네이버 광고 첫걸음"],
  ["인사", "온라인사업 시작 전 알아 둘 키워드 광고"],
  ["부고", "일부고객만 보는 타겟팅 광고, 구글이 바꾼다"],
  ["구인", "친구인증 사라진 카카오 광고, 무엇이 달라지나"],
  ["내정", "내정보 보호 강화…맞춤형 광고 줄어든다"],
  ["국비", "한국비즈니스 광고 시장, 모바일이 절반"],
  ["선정", "네이버, 검색광고 순위 선정 기준 공개"],
  ["수상", "특수상권 노리는 네이버 지역 광고"],
  ["기부", "다음 분기부터 바뀌는 네이버 검색광고 과금"],
  ["성금", "목표 달성금액 대신 ROAS를 봐야 하는 이유"],
  ["가수", "추가수익 만드는 리테일 미디어"],
  ["영화", "운영화면 바뀐 구글 광고 관리자"],
  ["화보", "전화보다 챗봇, 광고주 상담이 바뀐다"],
  ["포토", "포토리뷰와 인스타그램 광고의 효과"],
  ["출시", "광고 노출시간 늘리는 법, 마케터가 답하다"],
  ["출시", "수출시장 넓히는 퍼포먼스 마케팅"],
];
// 위 예외를 두고도 여전히 버려야 하는 제목
const STILL_REJECT = [
  "예시애드 주가 상승, 디지털 광고 시장 기대", "[공시] 예시애드, 온라인 광고 자회사 설립", "예시그룹 정기인사, 디지털 마케팅 조직 확대", "광고홍보학과가 본 AI 검색",
  "[포토] 디지털 광고 전시장", "가수 예시, 유튜브 광고 화제", "예시랩, 마케팅 자동화 도구 출시", "올해의 디지털 광고 시상식",
];

test("마케팅 제목 거르개: 실무 기사는 통과한다", () => {
  for (const title of PASS) assert.equal(passesMarketingTitleGate(title), true, title);
});
test("마케팅 제목 거르개: 주가·인사·채용·수상·행사·지역·정치·연예·스포츠는 버린다", () => {
  for (const [why, title] of REJECT) assert.equal(passesMarketingTitleGate(title), false, `${why}: ${title}`);
  for (const title of ["", null, undefined]) assert.equal(passesMarketingTitleGate(title), false);
});
test("마케팅 제목 거르개: 버릴 말이 다른 낱말 속에 든 제목은 살리고, 진짜는 계속 버린다", () => {
  for (const [part, title] of LOOKALIKE) {
    assert.ok(title.includes(part), `${part}: ${title}`);
    assert.equal(passesMarketingTitleGate(title), true, `${part}: ${title}`);
  }
  for (const title of STILL_REJECT) assert.equal(passesMarketingTitleGate(title), false, title);
});
test("마케팅 검색어는 겹치지 않는 10개 이하", () => {
  assert.ok(MARKETING_NEWS_QUERIES.length <= 10);
  assert.equal(new Set(MARKETING_NEWS_QUERIES).size, MARKETING_NEWS_QUERIES.length);
});

// ── 같은 기사 가리기 ─────────────────────────────────────────────
const article = (title, { hours = 1, link = `https://a.example.com/${++serial}` } = {}) => ({ title, link, publishedAt: new Date(NOW - hours * HOUR).toISOString() });

// 2026-12-24 밤 운영에서 실제로 모인 제목으로 고른 표. 회사 홍보는 버리고 업계 소식은 살린다.
test("마케팅 제목 거르개: 실제 결과에서 고른 업계 소식은 살리고 회사 홍보는 버린다", () => {
  for (const title of [
    "고객 대신 AI가 쇼핑하는 시대…브랜드 마케팅도 달라진다",
    "연말 광고 업계 '전운' 비딩 시즌 총력전…내년 성적표 '바로미터'",
    "AI 답변 안으로 들어가는 광고, 구글·오픈AI·앤트로픽의 서로 다른 선택",
    "AI에 뺏긴 쇼핑·구매·예약… 플랫폼 \"광고·수수료 수익 위태\"",
    "구글, AI 검색에 상품 캐러셀·스폰서 영역 도입 시험",
    "AI와 나눈 대화가 인스타그램 광고로…메타, 타깃팅 정교화",
    "생성형 AI 검색 시대, 'GEO 최적화' 주목…기업 홍보 전략 변화",
    "\"AI가 결제까지\"…2027 디지털 마케팅 키워드 '크로스오버'",
    "소상공인 노린 온라인 광고대행…'전액 환불' 믿어도 될까",
  ]) assert.equal(passesMarketingTitleGate(title), true, title);
  for (const title of [
    "오비맥주, 을지로 상권서 소주 ‘찰랑’ 브랜드 마케팅 확대",
    "린나이, 청년들과 전기레인지 브랜드 마케팅 전략 모색",
    "교원 웰스, 유튜브 채널 이원화로 디지털 마케팅 강화",
    "데이터 기반 브랜딩부터 AI 검색 대응까지… 플라노바, 병원 맞춤형 통합 서비스",
    "연봉 협상만 연 최대 4회…AI 마케팅 기업 NNT, 1년 새 고용 33.9% 늘려",
    "메타펫, AI 검색 인용을 위한 콘텐츠 자동화 서비스 ‘머스크 마케팅’ 공개",
    "온라인 의료기기 불법광고 잡는다…플랫폼까지 관리 강화",
  ]) assert.equal(passesMarketingTitleGate(title), false, title);
});

test("한 회사의 발표를 여러 매체가 다르게 쓴 기사는 최신 2건만, 흔한 말은 회사 이름으로 보지 않는다", async () => {
  const f = fixture({ ...SAMPLE, marketing: [
    news("KT나스미디어 \"2027년 디지털 광고 재편\"", { hours: 1 }),
    news("검색부터 결제까지 AI가 대신한다…KT나스미디어, 광고 시장 전망", { hours: 2 }),
    news("KT나스미디어 \"AI가 반복 구매 대행\" 마케팅 경계 사라진다", { hours: 3 }),
    news("소상공인 온라인 광고대행 피해 주의보", { hours: 4 }),
    news("소상공인 검색광고 비용 부담 커졌다", { hours: 5 }),
    news("소상공인 인스타그램 광고 갈아타기", { hours: 6 }),
  ] });
  const titles = (await f.load()).body.articles.filter(({ group }) => group === "marketing").map(({ title }) => title);
  assert.equal(titles.filter((title) => title.includes("나스미디어")).length, 2, titles.join(" / "));
  assert.equal(titles.filter((title) => title.includes("소상공인")).length, 3);
});

test("흔한 말과 비슷한 글자를 구인·회사 이름으로 잘못 보지 않는다", async () => {
  const platform = ["네이버 스마트스토어 신입점 판매자 수수료 인하", "네이버, 스마트스토어 광고 도구인 애드부스트 개편"];
  const ads = ["온라인광고 시장 새해 전망, 검색광고가 이끈다", "소상공인 온라인광고 예산 늘린다", "온라인광고 분쟁 줄이는 계약 기준 나왔다"];
  const f = fixture({ ...SAMPLE, naver: platform.map((title, i) => news(title, { hours: i + 1 })), marketing: ads.map((title, i) => news(title, { hours: i + 1 })) });
  const titles = (await f.load()).body.articles.map((article) => article.title);
  for (const title of [...platform, ...ads]) assert.ok(titles.includes(title), `${title} ← ${titles.join(" / ")}`);
});

test("구인 글은 플랫폼 분류에서도 뺀다", async () => {
  const f = fixture({ ...SAMPLE, naver: [news("네이버, 스마트스토어 판매자센터 운영 담당 모집…신입 지원 가능", { hours: 1 }), news("네이버 스마트스토어 정산 주기 개편 안내", { hours: 3 })] });
  assert.deepEqual((await f.load()).body.articles.filter(({ group }) => group === "naver").map(({ title }) => title), ["네이버 스마트스토어 정산 주기 개편 안내"]);
});

test("같은 기사 판정: 주소·제목이 같거나 비슷하면 하나, 서로 다른 회사 이야기면 따로", () => {
  assert.ok(sameStory(article("가나다", { link: "https://a.example.com/x" }), article("전혀 다른 제목", { link: "https://a.example.com/x" })));
  assert.ok(sameStory(article("구글 검색 광고 정책 개편 발표"), article("구글, 검색 광고 정책 바꾼다…개편 발표")));
  assert.ok(!sameStory(article("구글 1분기 광고 매출 급증"), article("메타 1분기 광고 매출 급증")));
  assert.ok(!sameStory(article("네이버 검색 결과 바뀐다"), article("쿠팡 물류 센터 늘린다")));
});

test("제목 앞 22자가 같아도 회사가 다르면 다른 기사다", () => {
  const [a, b] = ["네이버", "쿠팡"].map((name) => `공정위 온라인 광고 대행 계약 불공정 약관 시정 명령 대상에 ${name}`);
  assert.equal(dedupeKey(a), dedupeKey(b));
  assert.ok(!sameStory(article(a), article(b)));
  assert.ok(sameStory(article(a), article(`${a} 포함`)));
});

test("제목 비교 규칙은 home-feed 의 similarTitles 와 같다", () => {
  const words = ["검색광고를", "정책은", "개편", "발표", "광고비", "셀러", "인상", "플랫폼에서", "단가", "모바일"];
  let same = 0;
  for (let n = 0; n < 2_000; n++) {
    const pick = (seed) => Array.from({ length: 2 + (seed % 5) }, (_, i) => words[(seed * 7 + i * (1 + (seed % 3))) % words.length]).join(" ");
    const [a, b] = [article(pick(n), { hours: n % 40 }), article(pick(n * 3 + 1), { hours: 0 })];
    const expected = dedupeKey(a.title) === dedupeKey(b.title) || similarTitles(a.title, b.title, Date.parse(a.publishedAt), Date.parse(b.publishedAt));
    assert.equal(sameStory(a, b), expected, `${a.title} / ${b.title}`);
    same += Number(expected);
  }
  assert.ok(same > 200 && same < 1_800, `한쪽으로 쏠린 시험이 아니다(${same})`);
});

// ── 모으기 ───────────────────────────────────────────────────────
test("정상: 네 분류를 최신순으로 모으고 1시간 저장한다", async () => {
  const f = fixture();
  const { body, cacheControl } = await f.load();
  assert.deepEqual(Object.keys(body), ["ok", "updatedAt", "asOf", "articles"]);
  assert.equal(body.ok, true);
  assert.equal(body.updatedAt, new Date(NOW).toISOString());
  assert.equal(cacheControl, "public, s-maxage=1800, stale-while-revalidate=3600");
  assert.deepEqual(body.articles.map(({ group }) => group), ["marketing", "coupang", "naver", "openmarket"]);
  assert.ok(body.articles.every((row) => JSON.stringify(Object.keys(row)) === JSON.stringify(["title", "link", "source", "publishedAt", "topic", "group"])));
  assert.equal(body.articles[0].source, "news.example.com");
  assert.equal(f.queries.length, TOTAL_QUERIES);
  assert.equal(f.peak, 4, "동시에 네 건까지만");
  f.now += HOUR - 1;
  assert.deepEqual((await f.load()).body, { ...body, asOf: new Date(NOW + HOUR - 1).toISOString() });
  assert.equal(f.queries.length, TOTAL_QUERIES);
  f.now += 1;
  await f.load();
  assert.equal(f.queries.length, TOTAL_QUERIES * 2);
});

test("같은 순간의 요청은 한 번으로 합치고, 서버가 둘이면 각자 한 번씩만 모은다", async () => {
  const f = fixture();
  const answers = await Promise.all(Array.from({ length: 20 }, () => f.load()));
  assert.ok(answers.every(({ body }) => body.articles.length === 4));
  assert.equal(f.queries.length, TOTAL_QUERIES);
  const other = createOpenNewsLoader({ env, fetchImpl: f.fetchImpl, now: () => f.now });
  await Promise.all([f.load(), other(), other()]);
  assert.equal(f.queries.length, TOTAL_QUERIES * 2);
});

test("분류가 겹치면 marketing 이 물러난다", async () => {
  const shared = "네이버 검색광고 수수료 정산 개편";
  const f = fixture({ ...SAMPLE, naver: [news(shared, { hours: 2 })], marketing: [news(shared, { hours: 1 }), news("리테일 미디어 새 먹거리로", { hours: 9 })] });
  const rows = (await f.load()).body.articles;
  assert.deepEqual(rows.filter(({ title }) => title === shared).map(({ group }) => group), ["naver"]);
  assert.deepEqual(rows.filter(({ group }) => group === "marketing").map(({ title }) => title), ["리테일 미디어 새 먹거리로"]);
});

test("태그를 벗기고, 비슷한 제목은 하나만, http(s) 가 아닌 주소는 쓰지 않는다", async () => {
  const f = fixture({ ...SAMPLE, marketing: [
    news("<b>검색광고</b> &quot;자동 입찰&quot; 늘리는 광고주들", { originallink: "javascript:alert(1)", link: "https://n.news.naver.com/1" }),
    news("검색광고 자동 입찰 늘리는 광고주들 많아져"),
    news("디지털 광고 업계 지난달 소식", { hours: 24 * 15 }),
    news("디지털 광고 업계 내일 소식", { hours: -24 }),
    news("디지털 광고 기업 주가 급등"),
    news("온라인 광고 업계 주소 없는 소식", { link: "javascript:alert(1)" }),
    null,
  ] });
  const rows = (await f.load()).body.articles.filter(({ group }) => group === "marketing");
  assert.deepEqual(rows.map(({ title, link, source }) => [title, link, source]), [["검색광고 \"자동 입찰\" 늘리는 광고주들", "https://n.news.naver.com/1", "n.news.naver.com"]]);
});

const LEAD = { naver: "네이버 셀러", coupang: "쿠팡 셀러", openmarket: "11번가 셀러", marketing: "검색광고" };
// 검색어마다 서로 다른 기사 30건씩(모두 810건). 제목은 어느 둘도 비슷하지 않다.
function flood() {
  let n = 0;
  const f = fixture();
  const inner = f.fetchImpl;
  f.fetchImpl = async (url, options) => {
    await inner(url, options);
    const lead = LEAD[groupOf(new URL(url).searchParams.get("query"))];
    return Response.json({ items: Array.from({ length: 100 }, () => { n += 1; return news(`${lead} 가${n}x 나${n}x 다${n}x 라${n}x 마${n}x`, { hours: n % 330 }); }) });
  };
  f.load = createOpenNewsLoader({ env, fetchImpl: f.fetchImpl, now: () => f.now });
  return f;
}

test("서로 다른 기사 2,700건도 1초 안에 추리고, 300건을 넘으면 최신만 남기고 truncated 를 붙인다", async () => {
  const f = flood();
  const started = performance.now();
  const { body } = await f.load();
  const took = performance.now() - started;
  assert.ok(took < 1_000, `${Math.round(took)}ms`);
  assert.equal(body.articles.length, 300);
  assert.equal(body.truncated, true);
  const times = body.articles.map(({ publishedAt }) => Date.parse(publishedAt));
  assert.deepEqual(times, [...times].sort((a, b) => b - a));
  assert.equal(new Set(body.articles.map(({ group }) => group)).size, 4);
});

test("앞 분류의 12일 전 기사가 뒤 분류의 오늘 기사를 밀어내지 않는다", async () => {
  const title = "네이버 스마트스토어 판매자 대상 디지털 광고 지원 확대";
  const f = fixture({ ...SAMPLE, naver: [news(title, { hours: 12 * 24 })], marketing: [news(title, { hours: 2 })] });
  const same = (await f.load()).body.articles.filter((row) => row.title === title);
  assert.equal(same.length, 1, "같은 이야기는 하나만");
  assert.equal(same[0].publishedAt, new Date(NOW - 2 * HOUR).toISOString(), "새 기사를 남긴다");
  // 뒤 분류가 한 시간 전 저장분이고 앞 분류만 방금 다시 모았어도 새 기사를 남긴다.
  const g = fixture({ ...SAMPLE, marketing: [news(title, { hours: 2 })] });
  await g.load();
  g.now += HOUR;
  g.byGroup.marketing = new Error("network");
  g.byGroup.naver = [news(title, { hours: 12 * 24 })];
  const mixed = (await quiet(g.load)).value.body.articles.filter((row) => row.title === title);
  assert.deepEqual(mixed.map((row) => row.publishedAt), [new Date(NOW - 2 * HOUR).toISOString()]);
  // 최근 7일은 화면과 같은 한국 날짜로 센다: 시간으로는 168시간 안이어도 여드레째 날짜면 오늘 기사가 먼저다.
  g.now += HOUR;
  g.byGroup.naver = [{ ...news(title), pubDate: new Date(g.now - 7 * 24 * HOUR + HOUR).toUTCString() }];
  const edge = (await quiet(g.load)).value.body.articles.filter((row) => row.title === title);
  assert.deepEqual(edge.map((row) => row.publishedAt), [new Date(NOW - 2 * HOUR).toISOString()]);
});

test("답하는 순간에 14일이 지난 기사는 뺀다", async () => {
  const f = fixture({ ...SAMPLE, naver: [news("네이버 스마트스토어 정산 주기 개편 안내", { hours: 14 * 24 - 0.5 })] });
  assert.equal((await f.load()).body.articles.length, 4);
  f.now += 40 * MINUTE;
  const { body } = await f.load();
  assert.deepEqual(body.articles.map(({ group }) => group), ["marketing", "coupang", "openmarket"]);
  assert.equal(f.queries.length, TOTAL_QUERIES, "저장된 결과에서 뺀 것이다");
});

test("8~14일 전 기사도 같은 제목 규칙으로 남는다(지난 기사 자리에 쓴다)", async () => {
  const f = fixture({ ...SAMPLE, naver: [
    news("네이버 스마트스토어 정산 주기 개편 안내", { hours: 24 * 12 }),
    news("네이버 웹툰 주말 추천작", { hours: 24 * 12 }), // 판매자 이야기가 아니다
    news("네이버, 스마트스토어 판매자센터 운영 담당 모집…신입 지원 가능", { hours: 24 * 12 }), // 구인 글
  ] });
  const rows = (await f.load()).body.articles.filter(({ group }) => group === "naver");
  assert.deepEqual(rows.map(({ title }) => title), ["네이버 스마트스토어 정산 주기 개편 안내"]);
});

test("429 를 받으면 남은 검색을 멈추고 10분 동안 다시 묻지 않는다", async () => {
  const f = fixture(Object.fromEntries(Object.keys(SAMPLE).map((group) => [group, Response.json({ errorMessage: "hub-test-secret" }, { status: 429 })])));
  const { value: cold, lines } = await quiet(f.load);
  assert.equal(cold.body.ok, false);
  assert.ok(f.queries.length <= 4, `보낸 검색 ${f.queries.length}건`);
  assert.deepEqual(JSON.parse(lines[0]).reasons, ["http_429"]);
  assert.doesNotMatch(lines[0], /hub-test/u);
  const sent = f.queries.length;
  f.byGroup = SAMPLE;
  f.now += 10 * MINUTE - 1;
  assert.equal((await f.load()).body.ok, false);
  assert.equal(f.queries.length, sent);
  f.now += 1;
  assert.equal((await f.load()).body.ok, true);
});

test("429 로 멈출 때 답을 기다리던 검색도 끊는다", async () => {
  let cancelled = 0;
  let sent = 0;
  const load = createOpenNewsLoader({ env, now: () => NOW, fetchImpl: (url, { signal }) => {
    sent += 1;
    if (sent === 4) return Promise.resolve(new Response("{}", { status: 429 }));
    return new Promise((resolve, reject) => signal.addEventListener("abort", () => { cancelled += 1; reject(signal.reason); }, { once: true }));
  } });
  const { value } = await quiet(load);
  assert.equal(value.body.ok, false);
  assert.deepEqual([sent, cancelled], [4, 3]);
});

test("중간에 429 를 받아도 그 전에 모은 분류는 쓰고, 저장 시간은 짧게 한다", async () => {
  const f = fixture({ ...SAMPLE, marketing: new Response("{}", { status: 429 }) });
  const { value: { body, cacheControl } } = await quiet(f.load);
  assert.deepEqual(body.articles.map(({ group }) => group), ["coupang", "naver", "openmarket"]);
  assert.equal(cacheControl, "public, s-maxage=300, stale-while-revalidate=300");
});

test("한 분류가 실패해도 나머지는 돌려주고 10분 뒤 다시 모은다", async () => {
  const f = fixture({ ...SAMPLE, marketing: new Response("{}", { status: 500 }) });
  const { value: { body, cacheControl }, lines } = await quiet(f.load);
  assert.deepEqual(body.articles.map(({ group }) => group), ["coupang", "naver", "openmarket"]);
  assert.equal(cacheControl, OPEN_NEWS_CACHE.degraded);
  assert.deepEqual(JSON.parse(lines[0]), { level: "warn", event: "open_news_incomplete", failed: ["marketing"], failedQueries: 10, reasons: ["http_500"] });
  f.byGroup.marketing = SAMPLE.marketing;
  f.now += 10 * MINUTE;
  const healed = await f.load();
  assert.equal(healed.body.articles.length, 4);
  assert.equal(healed.cacheControl, OPEN_NEWS_CACHE.ok);
});

test("실패한 분류는 이전 기사를 남기고, updatedAt 은 그 기사를 모은 시각을 말한다", async () => {
  const f = fixture();
  await f.load();
  f.now += HOUR;
  f.byGroup.coupang = new Error("network");
  const { value: { body, cacheControl } } = await quiet(f.load);
  assert.equal(body.articles.length, 4);
  assert.equal(body.updatedAt, new Date(NOW).toISOString());
  assert.equal(body.asOf, new Date(NOW + HOUR).toISOString(), "날짜를 세는 기준은 답한 때다(이전 기사가 섞여도 오늘 기사가 빠지지 않는다)");
  assert.equal(cacheControl, OPEN_NEWS_CACHE.degraded);
  f.now += HOUR;
  f.byGroup.coupang = SAMPLE.coupang;
  assert.equal((await f.load()).body.updatedAt, new Date(NOW + 2 * HOUR).toISOString());
});

test("새 결과가 0건이어도 14일 안의 이전 기사는 남긴다: 모두 답했으면 온전한 결과로, 일부 실패·원자료 0건이면 장애로 본다", async () => {
  const old = [news("디지털 광고 업계 지난달 소식", { hours: 24 * 16 })];
  const groups = ({ body }) => body.articles.map(({ group }) => group);
  const zero = fixture();
  await zero.load();
  zero.now += HOUR;
  zero.byGroup.marketing = old;
  const kept0 = await zero.load();
  assert.deepEqual(groups(kept0), ["marketing", "coupang", "naver", "openmarket"]);
  assert.equal(kept0.cacheControl, OPEN_NEWS_CACHE.ok);
  assert.equal(kept0.body.updatedAt, new Date(NOW).toISOString(), "섞인 이전 기사를 모은 때를 말한다");

  // 모든 분류가 답했는데 새 기사가 하나도 없으면 이전 기사를 보이되 10분 뒤 다시 묻는다.
  const stuck = fixture();
  await stuck.load();
  stuck.now += HOUR;
  stuck.byGroup = Object.fromEntries(Object.keys(SAMPLE).map((group) => [group, old]));
  const same = await stuck.load();
  assert.deepEqual([same.body.articles.length, same.cacheControl], [4, OPEN_NEWS_CACHE.degraded]);
  const asked = stuck.queries.length;
  stuck.now += 10 * MINUTE;
  await stuck.load();
  assert.equal(stuck.queries.length, asked + TOTAL_QUERIES);

  // 처음부터 모두 답했는데 14일 안 기사가 하나도 없으면: 빈 목록이지만 오래 저장하지 않고 10분 뒤 다시 묻는다.
  const none = fixture(Object.fromEntries(Object.keys(SAMPLE).map((group) => [group, old])));
  const empty = await none.load();
  assert.deepEqual([empty.body.ok, empty.body.articles.length, empty.cacheControl], [true, 0, OPEN_NEWS_CACHE.degraded]);
  none.byGroup = SAMPLE;
  none.now += 10 * MINUTE;
  assert.equal((await none.load()).body.articles.length, 4);

  const partial = fixture();
  let flaky = false;
  const load = createOpenNewsLoader({ env, now: () => partial.now, fetchImpl: (url, options) => (
    flaky && new URL(url).searchParams.get("query") === MARKETING_NEWS_QUERIES[3] ? Promise.reject(new Error("network")) : partial.fetchImpl(url, options)) });
  await load();
  partial.now += HOUR;
  partial.byGroup.marketing = old;
  flaky = true;
  const { value: kept } = await quiet(load);
  assert.ok(groups(kept).includes("marketing"));
  assert.equal(kept.cacheControl, OPEN_NEWS_CACHE.degraded);

  const blank = fixture();
  await blank.load();
  blank.now += HOUR;
  blank.byGroup.marketing = [];
  const { value: held } = await quiet(blank.load);
  assert.ok(groups(held).includes("marketing"));
  assert.equal(held.cacheControl, OPEN_NEWS_CACHE.degraded);
});

test("만드는 도중 오류가 나도 이전 결과가 남고, 2분 동안 다시 묻지 않는다", async () => {
  const f = fixture();
  let broken = false;
  let sent = 0;
  const load = createOpenNewsLoader({ env, now: () => f.now, fetchImpl: async (url, options) => {
    sent += 1;
    if (!broken) return f.fetchImpl(url, options);
    return { ok: true, json: async () => ({ items: [{ link: "https://news.example.com/x", get title() { throw new Error("hub-test-secret"); } }] }) };
  } });
  const first = await load();
  broken = true;
  f.now += HOUR;
  const { value, lines } = await quiet(load);
  assert.deepEqual(value.body, { ...first.body, asOf: new Date(NOW + HOUR).toISOString() });
  assert.equal(value.cacheControl, OPEN_NEWS_CACHE.retrying);
  assert.deepEqual(lines, ['{"level":"warn","event":"open_news_build_failed"}']);
  assert.equal(sent, TOTAL_QUERIES * 2);
  f.now += 2 * MINUTE - 1;
  await load();
  assert.equal(sent, TOTAL_QUERIES * 2);
  broken = false;
  f.now += 1;
  assert.equal((await load()).cacheControl, OPEN_NEWS_CACHE.ok);
});

test("429 를 받은 뒤 만들다가 오류가 나도 10분은 다시 묻지 않는다", async () => {
  let sent = 0;
  let now = NOW;
  const load = createOpenNewsLoader({ env, now: () => now, fetchImpl: async () => {
    sent += 1;
    if (sent > 1) return new Response("", { status: 429 });
    return { ok: true, json: async () => ({ items: [{ link: "https://news.example.com/x", get title() { throw new Error("hub-test-secret"); } }] }) };
  } });
  await quiet(load);
  const first = sent;
  now += 10 * MINUTE - 1;
  await quiet(load);
  assert.equal(sent, first);
  now += 1;
  await quiet(load);
  assert.ok(sent > first);
});

test("이전 분류의 기사와 같은 제목이면 이번에 새로 모은 기사가 남는다", async () => {
  const title = "네이버 검색광고 입찰 방식 개편, 광고주 대응은";
  const f = fixture({ ...SAMPLE, naver: [news(title, { hours: 24 })] });
  await f.load();
  f.now += HOUR;
  f.byGroup = { ...SAMPLE, naver: new Error("network"), marketing: [news(title, { hours: 0 })] };
  const { value } = await quiet(f.load);
  assert.deepEqual(value.body.articles.filter((article) => article.title === title).map((article) => article.group), ["marketing"]);
});

test("같은 분류에 같은 제목이 둘이면 먼저 받은 옛 기사가 아니라 최신 기사가 남는다", async () => {
  const title = "디지털 광고 시장 올해 두 자릿수 성장 전망";
  const f = fixture({ ...SAMPLE, marketing: [news(title, { hours: 48, link: "https://news.example.com/old" }), news(title, { hours: 0, link: "https://news.example.com/new" })] });
  const { body } = await f.load();
  assert.deepEqual(body.articles.filter((article) => article.title === title).map((article) => article.link), ["https://news.example.com/new"]);
});

test("14일이 지난 이전 기사가 같은 제목의 새 기사를 밀어내지 않는다", async () => {
  const title = "네이버 검색광고 입찰 방식 개편, 광고주 대응은";
  const f = fixture({ ...SAMPLE, naver: [news(title, { hours: 24 * 13 })] });
  await f.load();
  f.now += 2 * DAY;
  f.byGroup = { ...SAMPLE, naver: new Error("network"), marketing: [news(title, { hours: -47 })] };
  const { value } = await quiet(f.load);
  assert.ok(value.body.articles.some((article) => article.title === title), JSON.stringify(value.body.articles.map((article) => article.title)));
});

test("전부 실패: 이전 기사가 있으면 그 시각 그대로, 없거나 14일이 지났으면 ok:false — 2분은 다시 묻지 않는다", async () => {
  const down = Object.fromEntries(Object.keys(SAMPLE).map((group) => [group, new Error("hub-test-secret")]));
  const cold = fixture(down);
  const { value: failed, lines } = await quiet(cold.load);
  assert.deepEqual(failed, { body: { ok: false, reason: "news_unavailable", articles: [] }, cacheControl: "public, s-maxage=120" });
  assert.doesNotMatch(lines.join(), /hub-test/u);
  assert.equal((await cold.load()).body.ok, false);
  assert.equal(cold.queries.length, TOTAL_QUERIES);
  cold.byGroup = SAMPLE;
  cold.now += 2 * MINUTE;
  assert.equal((await cold.load()).body.ok, true);

  const warm = fixture();
  await warm.load();
  warm.byGroup = down;
  warm.now += 2 * HOUR;
  const { value: stale } = await quiet(warm.load);
  assert.equal(stale.body.articles.length, 4);
  assert.equal(stale.body.updatedAt, new Date(NOW).toISOString());
  assert.equal(stale.cacheControl, OPEN_NEWS_CACHE.retrying);
  warm.now += 15 * DAY;
  const { value: gone } = await quiet(warm.load);
  assert.deepEqual([gone.body.ok, gone.cacheControl], [false, OPEN_NEWS_CACHE.failed]);
});

test("네이버가 답하지 않아도 10초 안에 끝나고, 시간이 지난 뒤에는 새 검색을 보내지 않는다", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let sent = 0;
  const load = createOpenNewsLoader({ env, now: () => NOW, fetchImpl: (url, { signal }) => new Promise((resolve, reject) => {
    sent += 1;
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  }) });
  const { value, lines } = await quiet(async () => {
    const work = load();
    for (const ms of [4_000, 4_000, 2_000]) { t.mock.timers.tick(ms); for (let n = 0; n < 5; n++) await new Promise((resolve) => setImmediate(resolve)); }
    return work;
  });
  assert.equal(value.body.ok, false);
  assert.equal(sent, 12);
  assert.deepEqual(JSON.parse(lines[0]).reasons, ["timeout"]);
});

test("원자료가 한 건도 없거나 모양이 다르거나 열쇠가 없으면 실패로 본다", async () => {
  const empty = Object.fromEntries(Object.keys(SAMPLE).map((group) => [group, []]));
  assert.equal((await quiet(fixture(empty).load)).value.body.ok, false);
  const odd = Object.fromEntries(Object.keys(SAMPLE).map((group) => [group, Response.json({ hello: 1 })]));
  assert.equal((await quiet(fixture(odd).load)).value.body.ok, false);
  const { value, lines } = await quiet(createOpenNewsLoader({ env: {}, fetchImpl: () => assert.fail("열쇠가 없으면 나가지 않는다"), now: () => NOW }));
  assert.equal(value.body.ok, false);
  assert.deepEqual(JSON.parse(lines[0]).reasons, ["not_configured"]);
});

test("순위·데이터랩·세션 모듈을 직접 가져오지 않는다", () => {
  const source = fs.readFileSync(new URL("./public-open-news.mjs", import.meta.url), "utf8");
  assert.deepEqual([...source.matchAll(/from "([^"]+)"/gu)].map((match) => match[1]), ["./naver-api-hub.mjs", "./naver-search-limits.mjs", "./handlers/home-feed.mjs"]);
  assert.doesNotMatch(source, /naverDatalabRequest|supabase/iu);
});
