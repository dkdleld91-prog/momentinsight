import assert from "node:assert/strict";
import test from "node:test";

import {
  HUB_SEARCH_LIMITS_FROM_MS,
  fetchHubSearch,
  mapWithLimit,
  plainNewsActive,
  plainNewsQuery,
  resetSearchLimitsForTest,
  searchLimitsActive,
  searchParamsFor,
  searchTotalCapped,
} from "./naver-search-limits.mjs";
import { naverApiProviderConfig } from "./naver-api-hub.mjs";
import { createOpenNewsLoader } from "./public-open-news.mjs";
import { loadPublicMarketNews } from "./handlers/home-feed.mjs";
import { handleKeywordResearchRequest } from "./handlers/keyword-research.mjs";

const HUB_ENV = { NAVER_API_HUB_MODE: "hub", NAVER_API_HUB_CLIENT_ID: "hub-test-id", NAVER_API_HUB_CLIENT_SECRET: "hub-test-secret" };
const BEFORE = Date.parse("2027-01-24T23:59:00+09:00");
const AFTER = Date.parse("2027-01-25T00:00:00+09:00");
const config = naverApiProviderConfig(HUB_ENV);

function withEnv(values, run) {
  const saved = {};
  for (const [key, value] of Object.entries(values)) {
    saved[key] = process.env[key];
    process.env[key] = value;
  }
  return Promise.resolve().then(run).finally(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

async function withFetch(fetchImpl, run) {
  const saved = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  try { return await run(); } finally { globalThis.fetch = saved; }
}

test("적용일(2027-01-25 0시 한국 시간) 전에는 지금 요청 그대로, 그 뒤에는 새 상한으로 보낸다", () => {
  resetSearchLimitsForTest();
  assert.equal(HUB_SEARCH_LIMITS_FROM_MS, Date.parse("2027-01-24T15:00:00Z"));
  const params = new URLSearchParams({ query: '"쿠팡" 수수료', sort: "date", display: "100", start: "300" });
  assert.equal(searchLimitsActive(BEFORE), false);
  assert.equal(searchParamsFor("news", params, BEFORE).toString(), params.toString());
  const after = searchParamsFor("news", params, AFTER);
  assert.equal(searchLimitsActive(AFTER), true);
  assert.equal(after.get("display"), "20");
  assert.equal(after.get("start"), "181");
  assert.equal(after.has("sort"), false);
  // 따옴표는 거절을 받기 전까지 그대로 둔다(듣지 않을 뿐 오류가 아닐 수 있다)
  assert.equal(after.get("query"), '"쿠팡" 수수료');
  assert.equal(plainNewsQuery('"쿠팡" "셀러"'), "쿠팡 셀러");
});

test("200 에 닿은 총 건수는 적용 뒤에만 '더 많을 수 있음'으로 본다", () => {
  resetSearchLimitsForTest();
  assert.equal(searchTotalCapped(200, BEFORE), false);
  assert.equal(searchTotalCapped(200, AFTER), true);
  assert.equal(searchTotalCapped(199, AFTER), false);
  assert.equal(searchTotalCapped(null, AFTER), false);
});

test("적용 전에 네이버가 400 으로 거절하면 고쳐서 한 번 더 보내고, 성공했을 때만 새 규칙을 익힌다", async () => {
  resetSearchLimitsForTest();
  const sent = [];
  const fetchImpl = async (url) => {
    const target = new URL(url);
    sent.push(target.searchParams.toString());
    return Number(target.searchParams.get("display")) > 20
      ? new Response(JSON.stringify({ errorCode: "SE01" }), { status: 400 })
      : Response.json({ items: [] });
  };
  const params = new URLSearchParams({ query: "원두", display: "100", sort: "date" });
  const first = await fetchHubSearch(config, "blog", params, { fetchImpl, nowMs: BEFORE });
  assert.equal(first.response.ok, true);
  assert.equal(first.params.get("display"), "20");
  assert.equal(first.params.has("sort"), false);
  assert.equal(sent.length, 2);
  // 익힌 뒤에는 처음부터 새 규칙으로 보낸다(실패 요청이 다시 나가지 않는다)
  await fetchHubSearch(config, "blog", params, { fetchImpl, nowMs: BEFORE });
  assert.equal(sent.length, 3);
  assert.match(sent[2], /display=20/);
  assert.equal(searchLimitsActive(BEFORE), true);
});

test("고쳐도 거절되면(이상한 키워드 등) 아무 규칙도 익히지 않는다", async () => {
  resetSearchLimitsForTest();
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return new Response("{}", { status: 400 }); };
  const result = await fetchHubSearch(config, "news", new URLSearchParams({ query: '"쿠팡"', display: "100" }), { fetchImpl, nowMs: BEFORE });
  assert.equal(result.response.status, 400);
  assert.equal(calls, 3); // 원래 → 20개 → 따옴표 없이, 세 번에서 끝
  assert.equal(searchLimitsActive(BEFORE), false);
  assert.equal(plainNewsActive(), false);
});

test("뉴스 따옴표 검색이 거절되고 따옴표 없이 성공하면 그 뒤로는 따옴표를 뺀다", async () => {
  resetSearchLimitsForTest();
  const sent = [];
  const fetchImpl = async (url) => {
    const query = new URL(url).searchParams.get("query");
    sent.push(query);
    return query.includes('"') ? new Response("{}", { status: 400 }) : Response.json({ items: [] });
  };
  const result = await fetchHubSearch(config, "news", new URLSearchParams({ query: '"쿠팡" 수수료', display: "20" }), { fetchImpl, nowMs: AFTER });
  assert.equal(result.response.ok, true);
  assert.deepEqual(sent, ['"쿠팡" 수수료', "쿠팡 수수료"]);
  assert.equal(plainNewsActive(), true);
  await fetchHubSearch(config, "news", new URLSearchParams({ query: '"11번가" 정산', display: "20" }), { fetchImpl, nowMs: AFTER });
  assert.equal(sent.at(-1), "11번가 정산");
  // 429·500 은 고칠 것이 아니다 — 다시 보내지 않는다
  resetSearchLimitsForTest();
  let calls = 0;
  const limited = await fetchHubSearch(config, "news", new URLSearchParams({ query: '"쿠팡"', display: "100" }), {
    fetchImpl: async () => { calls += 1; return new Response("{}", { status: 429 }); },
    nowMs: BEFORE,
  });
  assert.equal(limited.response.status, 429);
  assert.equal(calls, 1);
});

test("동시에 돌리는 수를 지키고 결과 순서를 유지한다", async () => {
  let active = 0;
  let peak = 0;
  const results = await mapWithLimit([5, 1, 4, 2, 3, 6, 7], 3, async (value) => {
    peak = Math.max(peak, ++active);
    await new Promise((resolve) => setTimeout(resolve, value));
    active -= 1;
    return value * 10;
  });
  assert.deepEqual(results, [50, 10, 40, 20, 30, 60, 70]);
  assert.equal(peak, 3);
  assert.deepEqual(await mapWithLimit([], 4, async () => 1), []);
});

test("첫 화면 뉴스는 적용 뒤 한 번에 20개만 묻고 묻는 횟수는 그대로다", async () => {
  resetSearchLimitsForTest();
  const displays = [];
  const loader = createOpenNewsLoader({
    env: HUB_ENV,
    now: () => AFTER,
    fetchImpl: async (url) => {
      displays.push(new URL(url).searchParams.get("display"));
      return Response.json({ items: [] });
    },
  });
  await loader();
  assert.ok(displays.length > 0);
  assert.deepEqual([...new Set(displays)], ["20"]);
});

test("로그인 화면 뉴스(home-feed)는 적용 뒤 20개씩, 한 번에 4개까지만 묻는다", async () => {
  resetSearchLimitsForTest();
  const displays = [];
  let active = 0;
  let peak = 0;
  await withEnv(HUB_ENV, () => withFetch(async (url) => {
    displays.push(new URL(String(url)).searchParams.get("display"));
    peak = Math.max(peak, ++active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active -= 1;
    return Response.json({ items: [] });
  }, () => loadPublicMarketNews(AFTER)));
  assert.equal(displays.length, 17);
  assert.deepEqual([...new Set(displays)], ["20"]);
  assert.ok(peak <= 4, `동시 ${peak}개`);
});

test("키워드 조회 콘텐츠 칸: 날짜순이 막히면 '상위 20개 중' 표시값과 200 상한 표식을 준다", async () => {
  resetSearchLimitsForTest();
  const today = new Date();
  const ymd = `${today.getUTCFullYear()}${String(today.getUTCMonth() + 1).padStart(2, "0")}${String(today.getUTCDate()).padStart(2, "0")}`;
  const response = await withEnv(HUB_ENV, () => withFetch(async (url) => {
    const target = new URL(String(url));
    if (!target.pathname.includes("/search/v1/")) return new Response("{}", { status: 503 }); // 검색광고 쪽은 이 시험과 무관
    if (target.searchParams.get("sort") === "date" || Number(target.searchParams.get("display")) > 20) {
      return new Response(JSON.stringify({ errorCode: "SE01" }), { status: 400 });
    }
    return Response.json({ total: 200, items: [{ title: "질문", link: "https://kin.example/1", postdate: ymd }] });
  }, () => handleKeywordResearchRequest(new Request("https://insight.momentlabs.co.kr/api/client/keyword-research?keyword=시험전용원두키워드", {
    headers: { "x-mi-session-role": "owner" },
  }))));
  const payload = await response.json();
  const content = payload.content;
  assert.equal(content.ok, true);
  assert.equal(content.blog.total, 200);
  assert.equal(content.blog.totalCapped, true); // 거절로 새 규칙을 익힌 뒤라 적용일 전이라도 상한으로 본다
  assert.equal(content.blog.recentSort, "sim");
  assert.equal(content.blog.recentSample, 20);
  assert.equal(content.blog.recent30d, 1);
  assert.equal(content.cafe.totalCapped, true);
  assert.equal(content.kin.questionsSort, "sim");
  assert.equal(content.kin.questions.length, 1);
});
