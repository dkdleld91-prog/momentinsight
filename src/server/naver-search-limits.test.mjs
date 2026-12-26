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
import {
  COUPANG_NEWS_QUERIES, NAVER_NEWS_QUERIES, OPENMARKET_NEWS_QUERIES, loadPublicMarketNews, resetHomeFeedCaches,
} from "./handlers/home-feed.mjs";
import { MARKETING_NEWS_QUERIES } from "./public-open-news.mjs";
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

test("총 건수가 정확히 200 일 때만, 적용 뒤에만 '더 많을 수 있음'으로 본다", () => {
  resetSearchLimitsForTest();
  assert.equal(searchTotalCapped(200, BEFORE), false);
  assert.equal(searchTotalCapped(200, AFTER), true);
  assert.equal(searchTotalCapped(199, AFTER), false);
  assert.equal(searchTotalCapped(756, AFTER), false); // 200 을 넘는 값은 상한에 걸리지 않은 실제 값
  assert.equal(searchTotalCapped(null, AFTER), false);
});

test("다른 요청이 먼저 규칙을 익혀도, 옛 값으로 나갔다가 거절된 요청은 고쳐서 다시 보낸다", async () => {
  resetSearchLimitsForTest();
  const fetchImpl = async (url) => {
    const target = new URL(url);
    if (target.searchParams.get("sort") === "date") {
      await new Promise((resolve) => setTimeout(resolve, target.pathname.endsWith("/kin") ? 30 : 1));
      return new Response("{}", { status: 400 });
    }
    return Response.json({ total: 3, items: [] });
  };
  const [blog, kin] = await Promise.all([
    fetchHubSearch(config, "blog", new URLSearchParams({ query: "원두", display: "100", sort: "date" }), { fetchImpl, nowMs: BEFORE }),
    fetchHubSearch(config, "kin", new URLSearchParams({ query: "원두", display: "2", sort: "date" }), { fetchImpl, nowMs: BEFORE }),
  ]);
  assert.equal(blog.response.ok, true);
  assert.equal(kin.response.ok, true);
  assert.equal(kin.params.has("sort"), false);
});

test("여러 번 고쳐서 성공하면 마지막에 고친 것 하나만 익힌다", async () => {
  resetSearchLimitsForTest();
  const fetchImpl = async (url) => (new URL(url).searchParams.get("query").includes('"')
    ? new Response("{}", { status: 400 })
    : Response.json({ items: [] }));
  const result = await fetchHubSearch(config, "news", new URLSearchParams({ query: '"쿠팡" 수수료', display: "100" }), { fetchImpl, nowMs: BEFORE });
  assert.equal(result.response.ok, true);
  assert.equal(plainNewsActive(), true);
  assert.equal(searchLimitsActive(BEFORE), false); // 20개로 줄인 것은 원인이 아니었다 → 뉴스를 미리 줄이지 않는다
});

test("고친 요청이 200 이어도 본문이 깨졌거나 오류 코드면 익히지 않는다", async () => {
  for (const body of ['{"items": [', '{"errorCode":"SE01","errorMessage":"x"}', '{"hello":1}']) {
    resetSearchLimitsForTest();
    const fetchImpl = async (url) => (Number(new URL(url).searchParams.get("display")) > 20
      ? new Response("{}", { status: 400 })
      : new Response(body, { status: 200 }));
    await fetchHubSearch(config, "blog", new URLSearchParams({ query: "원두", display: "100" }), { fetchImpl, nowMs: BEFORE });
    assert.equal(searchLimitsActive(BEFORE), false, body);
  }
});

test("새 규칙에서는 한 서버가 1초에 10건까지만 보낸다(네이버 상한 20)", async () => {
  resetSearchLimitsForTest();
  const starts = [];
  const fetchImpl = async () => { starts.push(Date.now()); return Response.json({ items: [] }); };
  await Promise.all(Array.from({ length: 20 }, () => (
    fetchHubSearch(config, "news", new URLSearchParams({ query: "쿠팡", display: "20" }), { fetchImpl, nowMs: AFTER })
  )));
  assert.equal(starts.length, 20);
  const first = starts[0];
  assert.ok(starts.filter((at) => at - first < 1000).length <= 10, "첫 1초에 10건을 넘겼다");
  // 적용 전에는 기다리지 않는다(지금 동작 그대로)
  resetSearchLimitsForTest();
  const quick = Date.now();
  await Promise.all(Array.from({ length: 20 }, () => (
    fetchHubSearch(config, "news", new URLSearchParams({ query: "쿠팡", display: "20" }), { fetchImpl, nowMs: BEFORE })
  )));
  assert.ok(Date.now() - quick < 500);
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
  const queries = NAVER_NEWS_QUERIES.length + COUPANG_NEWS_QUERIES.length + OPENMARKET_NEWS_QUERIES.length + MARKETING_NEWS_QUERIES.length;
  assert.equal(displays.length, queries); // 묻는 횟수는 질의 수 그대로
  assert.deepEqual([...new Set(displays)], ["20"]);
});

test("로그인 화면 뉴스(home-feed)는 적용 뒤 20개씩, 한 번에 6개까지만 묻는다", async () => {
  resetSearchLimitsForTest();
  resetHomeFeedCaches();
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
  assert.ok(peak <= 6, `동시 ${peak}개`);
});

test("로그인 화면 뉴스: 적용일 전에는 지금처럼 17개를 한꺼번에 보낸다", async () => {
  resetSearchLimitsForTest();
  resetHomeFeedCaches();
  let active = 0;
  let peak = 0;
  const displays = new Set();
  await withEnv(HUB_ENV, () => withFetch(async (url) => {
    displays.add(new URL(String(url)).searchParams.get("display"));
    peak = Math.max(peak, ++active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active -= 1;
    return Response.json({ items: [] });
  }, () => loadPublicMarketNews(BEFORE)));
  assert.equal(peak, 17);
  assert.deepEqual([...displays], ["30"]);
  resetHomeFeedCaches();
});

test("로그인 화면 뉴스: 같은 순간 두 화면이 열려도 네이버에는 한 번만 묻는다", async () => {
  resetSearchLimitsForTest();
  resetHomeFeedCaches();
  let calls = 0;
  await withEnv(HUB_ENV, () => withFetch(async () => {
    calls += 1;
    await new Promise((resolve) => setTimeout(resolve, 5));
    return Response.json({ items: [] });
  }, () => Promise.all([loadPublicMarketNews(BEFORE), loadPublicMarketNews(BEFORE)])));
  assert.equal(calls, 17);
  resetHomeFeedCaches();
});

test("로그인 화면 뉴스: 처음부터 전부 실패하면 빈 결과를 1시간 남기지 않고 10분 뒤 다시 묻는다", async () => {
  resetSearchLimitsForTest();
  resetHomeFeedCaches();
  let calls = 0;
  await withEnv(HUB_ENV, () => withFetch(async () => { calls += 1; return new Response("{}", { status: 500 }); }, async () => {
    const first = await loadPublicMarketNews(BEFORE);
    assert.equal(first.ok, false);
    assert.equal(calls, 17);
    await loadPublicMarketNews(BEFORE + 5 * 60_000);
    assert.equal(calls, 17);
    await loadPublicMarketNews(BEFORE + 11 * 60_000);
    assert.equal(calls, 34);
  }));
  resetHomeFeedCaches();
});

test("로그인 화면 뉴스를 못 모아 예전 기사로 답할 때는 10분 동안 다시 묻지 않는다(화면 열 때마다 17건씩 나가지 않게)", async () => {
  resetSearchLimitsForTest();
  resetHomeFeedCaches();
  let calls = 0;
  let failing = false;
  const item = {
    title: "쿠팡 판매자 수수료 체계 손본다",
    description: "셀러 수수료 정산 이야기",
    link: "https://news.example.com/coupang-fee",
    originallink: "https://news.example.com/coupang-fee",
    pubDate: new Date(AFTER - 2 * 3_600_000).toUTCString(),
  };
  await withEnv(HUB_ENV, () => withFetch(async () => {
    calls += 1;
    return failing ? new Response("{}", { status: 500 }) : Response.json({ items: [item] });
  }, async () => {
    const first = await loadPublicMarketNews(AFTER);
    assert.equal(calls, 17);
    assert.ok(first.coupang.count7d >= 1);
    failing = true;
    const stale = await loadPublicMarketNews(AFTER + 61 * 60_000); // 1시간이 지나 다시 묻지만 모두 실패 → 예전 기사
    assert.equal(calls, 34);
    assert.ok(stale.coupang.count7d >= 1);
    await loadPublicMarketNews(AFTER + 62 * 60_000);
    await loadPublicMarketNews(AFTER + 70 * 60_000);
    assert.equal(calls, 34); // 10분 안에는 다시 묻지 않는다
    await loadPublicMarketNews(AFTER + 72 * 60_000);
    assert.equal(calls, 51);
  }));
  resetHomeFeedCaches();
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
  assert.equal(content.blog.recentSample, 1); // 실제로 받은 글 수(요청 상한 20 이 아니라)
  assert.equal(content.blog.recent30d, 1);
  assert.equal(content.cafe.totalCapped, true);
  assert.equal(content.kin.questionsSort, "sim");
  assert.equal(content.kin.questions.length, 1);
});
