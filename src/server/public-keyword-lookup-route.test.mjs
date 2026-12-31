// 실제 경로(api/public/[resource].mjs)와 기본 핸들러를 끝까지 돌려 본다.
// 기본 핸들러는 모듈을 읽는 순간의 fetch 를 쥐므로, 가짜 fetch 와 환경 값을 먼저 놓고 나서 경로를 불러온다(그래서 파일을 따로 둔다).
import assert from "node:assert/strict";
import test from "node:test";

const IP = "203.0.113.7";
const state = { rate: "open", searchad: 200, news: 200, calls: { rate: 0, searchad: 0, news: 0 } };
Object.assign(process.env, {
  VERCEL: "1", SUPABASE_URL: "https://project.supabase.co", SUPABASE_SECRET_KEY: "", SUPABASE_SERVICE_ROLE_KEY: "server-test-secret",
  NAVER_SEARCHAD_API_KEY: "search-test-key", NAVER_SEARCHAD_SECRET_KEY: "search-test-secret", NAVER_SEARCHAD_CUSTOMER_ID: "123",
  NAVER_API_HUB_MODE: "hub", NAVER_API_HUB_CLIENT_ID: "hub-test-id", NAVER_API_HUB_CLIENT_SECRET: "hub-test-secret",
});
delete process.env.MI_PUBLIC_KEYWORD_ENABLED;
globalThis.fetch = async (input) => {
  const url = new URL(input);
  if (url.hostname === "project.supabase.co") {
    state.calls.rate += 1;
    if (state.rate === "down") return Response.json({ detail: "server-test-secret" }, { status: 500 });
    return Response.json([state.rate === "open" ? { allowed: true, retry_after: 0 } : { allowed: false, retry_after: 40 }]);
  }
  if (url.hostname === "api.searchad.naver.com") {
    state.calls.searchad += 1;
    return Response.json({ keywordList: [{ relKeyword: url.searchParams.get("hintKeywords"), monthlyPcQcCnt: 1, monthlyMobileQcCnt: 2 }], detail: "search-test-secret" }, { status: state.searchad });
  }
  assert.equal(url.hostname, "naverapihub.apigw.ntruss.com", `모르는 주소로 나갔다: ${url.hostname}`);
  state.calls.news += 1;
  return Response.json({ items: [{ title: "디지털 광고 시장 성장 전망", link: "https://news.example.com/1", pubDate: new Date(Date.now() - 3_600_000).toUTCString() }] }, { status: state.news });
};
const { default: route } = await import("../../api/public/[resource].mjs");

async function call(url, { method = "GET", ip = IP } = {}) {
  const res = { statusCode: 0, headers: {}, setHeader(key, value) { this.headers[key.toLowerCase()] = value; }, end(body = "") { this.body = String(body); } };
  await route({ method, url, headers: { ...(ip ? { "x-vercel-forwarded-for": ip } : {}), cookie: "private", "x-mi-session-role": "owner" }, socket: {} }, res);
  assert.doesNotMatch(res.body, /test-secret|test-key|SERVER_ERROR/u);
  return { status: res.statusCode, headers: res.headers, body: JSON.parse(res.body) };
}
const LOOKUPS = ["keyword-lookup", "related-keywords"];

test("두 조회 주소: 정상이면 한도 DB 와 네이버를 약속한 만큼만 부른다", async () => {
  for (const name of LOOKUPS) {
    state.calls = { rate: 0, searchad: 0, news: 0 };
    const ok = await call(`/api/public/${name}?keyword=a`);
    assert.equal(ok.status, 200);
    assert.equal(ok.headers["cache-control"], "no-store");
    // keyword-lookup 은 입찰가(한도 1 · 검색광고 1)와 글 수(한도 1 · 검색 API 4)를 덧붙여 묻는다. 이 가짜 답에는 입찰가가 없어 한 달 예상은 묻지 않는다.
    assert.deepEqual(state.calls, name === "keyword-lookup" ? { rate: 6, searchad: 2, news: 4 } : { rate: 5, searchad: 1, news: 0 });
  }
});

test("두 조회 주소: 503 의 이유(closed · source_unavailable · rate_unavailable)가 화면까지 그대로 간다", async () => {
  for (const name of LOOKUPS) {
    const expectFailure = async (reason, options) => {
      const res = await call(`/api/public/${name}?keyword=${encodeURIComponent(reason)}`, options);
      assert.deepEqual([res.status, res.body.reason, res.headers["cache-control"]], [503, reason, "no-store"], name);
      assert.match(res.body.message, /[가-힣]/u);
    };
    process.env.MI_PUBLIC_KEYWORD_ENABLED = "false";
    state.calls = { rate: 0, searchad: 0, news: 0 };
    await expectFailure("closed");
    assert.deepEqual(state.calls, { rate: 0, searchad: 0, news: 0 });
    delete process.env.MI_PUBLIC_KEYWORD_ENABLED;
    state.searchad = 500;
    await expectFailure("source_unavailable");
    assert.equal(state.calls.searchad, 1);
    state.searchad = 200;
    state.rate = "down";
    await expectFailure("source_unavailable");
    assert.equal(state.calls.searchad, 1, "한도 DB 가 안 되면 네이버까지 가지 않는다");
    state.rate = "open";
    await expectFailure(name === "keyword-lookup" ? "source_unavailable" : "rate_unavailable", { ip: "" });
  }
});

test("두 조회 주소: 한도에 걸리면 429 와 retry-after, 입력이 없으면 400, 모르는 이름은 404", async () => {
  state.rate = "full";
  for (const name of LOOKUPS) {
    const res = await call(`/api/public/${name}?keyword=a`);
    assert.deepEqual([res.status, res.body.reason, res.headers["retry-after"]], [429, "rate_limited", "40"]);
    assert.equal((await call(`/api/public/${name}`)).status, 400);
    assert.equal((await call(`/api/public/${name}?keyword=a`, { method: "POST" })).status, 405);
  }
  state.rate = "open";
  assert.equal((await call("/api/public/keyword-lookup-route")).status, 404);
});

test("뉴스: 실패하면 200 · 빈 목록 · 짧은 저장이고 27건을 다 부르지 않는다. 예전 뉴스 경로 모양은 그대로다", async () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    state.news = 429;
    state.calls.news = 0;
    const res = await call("/api/public/open-news");
    assert.equal(res.status, 200);
    assert.equal(res.headers["cache-control"], "public, s-maxage=120");
    assert.deepEqual(res.body, { ok: false, reason: "news_unavailable", articles: [] });
    assert.ok(state.calls.news <= 4, `${state.calls.news}건`);
    const sent = state.calls.news;
    await call("/api/public/open-news");
    assert.equal(state.calls.news, sent);
  } finally { console.warn = warn; }
  assert.equal((await call("/api/public/open-news", { method: "POST" })).status, 405);
  state.news = 200;
  const old = await call("/api/public/market-news");
  assert.deepEqual(Object.keys(old.body), ["ok", "news"]);
  assert.doesNotMatch(JSON.stringify(old.body), /"all"/u);
});
