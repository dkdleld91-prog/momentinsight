import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { publicKeywordLookupNodeResponse, writeKeywordLookupResponse } from "./public-keyword-lookup-adapter.mjs";
import { createPublicKeywordLookupHandler } from "./public-keyword-lookup.mjs";
import { PUBLIC_DAILY_LIMIT_MESSAGE, createPublicRelatedKeywordsHandler, publicRelatedRateKey } from "./public-related-keywords.mjs";

const env = { SUPABASE_URL: "https://project.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "server-test-secret", NAVER_SEARCHAD_API_KEY: "search-test-key", NAVER_SEARCHAD_SECRET_KEY: "search-test-secret", NAVER_SEARCHAD_CUSTOMER_ID: "123" };
const ip = "203.0.113.7";
const DAY = 86_400;
const ROW_FIELDS = ["keyword", "volume", "volumeLabel", "pcVolume", "mobileVolume", "pcVolumeLabel", "mobileVolumeLabel", "clicks", "ctr", "competition"];
const request = (keyword = "기준어", headers = {}, method = "GET") => new Request(`https://insight.momentlabs.co.kr/api/public/keyword-lookup?keyword=${encodeURIComponent(keyword)}`, { method, headers });
const item = (keyword, extra = {}) => ({ relKeyword: keyword, monthlyPcQcCnt: 20, monthlyMobileQcCnt: 100, monthlyAvePcClkCnt: 0, monthlyAveMobileClkCnt: 1, monthlyAvePcCtr: 0, monthlyAveMobileCtr: 1, compIdx: "중간", plAvgDepth: 9, ...extra });

// 한도 DB(고정 창)와 네이버 키워드 도구를 흉내 낸다. 그 밖의 주소로 나가면 시험이 실패한다.
function fixture({ count = 3, withExact = true, rateFailure, providerStatus = 200, providerThrows = false, settings = {} } = {}) {
  const state = { now: 1_790_000_000_000, rpc: [], search: [], buckets: new Map(), env: { ...env, ...settings } };
  state.fetchImpl = async (url, options) => {
    const target = new URL(url);
    if (target.pathname === "/rest/v1/rpc/consume_code_login_rate_limit") {
      const params = JSON.parse(options.body);
      state.rpc.push([params.p_window_seconds, params.p_attempt_limit]);
      if (rateFailure) return rateFailure();
      let bucket = state.buckets.get(params.p_key_hash);
      if (!bucket || bucket.startedAt + params.p_window_seconds * 1000 <= state.now) { bucket = { startedAt: state.now, count: 0 }; state.buckets.set(params.p_key_hash, bucket); }
      const allowed = bucket.count < params.p_attempt_limit;
      if (allowed) bucket.count += 1;
      return Response.json([{ allowed, retry_after: allowed ? 0 : Math.ceil((bucket.startedAt + params.p_window_seconds * 1000 - state.now) / 1000) }]);
    }
    assert.equal(target.origin + target.pathname, "https://api.searchad.naver.com/keywordstool", "네이버 키워드 도구 말고는 부르지 않는다");
    state.search.push(target.searchParams.get("hintKeywords"));
    if (providerThrows) throw new Error("private-provider-detail");
    const own = withExact ? [item(target.searchParams.get("hintKeywords"))] : [];
    return Response.json({ keywordList: [...own, ...Array.from({ length: count }, (_, i) => item(`연관${i}`))] }, { status: providerStatus });
  };
  state.make = () => createPublicKeywordLookupHandler({ env: state.env, fetchImpl: state.fetchImpl, now: () => state.now });
  state.makeRelated = () => createPublicRelatedKeywordsHandler({ env: state.env, fetchImpl: state.fetchImpl, now: () => state.now });
  return state;
}
async function failure(response, status, reason) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const text = await response.text();
  assert.doesNotMatch(text, /secret|private|supabase|searchad|203\.0\.113/iu);
  const body = JSON.parse(text);
  assert.deepEqual(Object.keys(body), ["ok", "reason", "message"]);
  assert.equal(body.ok, false);
  assert.equal(body.reason, reason);
  assert.match(body.message, /[가-힣]/u);
  return body;
}

test("정상: 조회어 줄과 연관 키워드를 약속한 칸만 돌려주고 네이버는 한 번 부른다", async () => {
  const f = fixture({ count: 60 });
  const response = await f.make()(request("  기준   어 "), { clientIp: ip });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const body = await response.json();
  assert.deepEqual(Object.keys(body), ["ok", "keyword", "checkedAt", "source", "exact", "related"]);
  assert.equal(body.keyword, "기준 어");
  assert.equal(body.checkedAt, new Date(f.now).toISOString());
  assert.equal(body.source, "naver_searchad_keywordstool");
  assert.deepEqual(Object.keys(body.exact), [...ROW_FIELDS, "adDepth"]);
  assert.equal(body.exact.keyword, "기준어");
  assert.equal(body.exact.volume, 120);
  assert.equal(body.exact.adDepth, 9);
  assert.equal(body.related.length, 50);
  assert.ok(body.related.every((row) => JSON.stringify(Object.keys(row)) === JSON.stringify(ROW_FIELDS)));
  assert.ok(body.related.every((row) => row.keyword !== "기준어"));
  assert.deepEqual(f.search, ["기준어"]);
  assert.deepEqual(f.rpc, [[60, 5], [DAY, 15], [3600, 100], [60, 6]], "분 → 하루 → 전체 시간 → 네이버 순서");
});

test("조회어가 원자료에 없으면 exact 는 null 이고, 노출 광고 수를 모르면 adDepth 가 null 이다", async () => {
  const none = await (await fixture({ withExact: false }).make()(request(), { clientIp: ip })).json();
  assert.equal(none.exact, null);
  assert.equal(none.related.length, 3);
  const empty = await (await fixture({ withExact: false, count: 0 }).make()(request(), { clientIp: ip })).json();
  assert.deepEqual([empty.ok, empty.exact, empty.related], [true, null, []]);
  const unknown = createPublicKeywordLookupHandler({ env, consume: async () => {}, loadRows: async () => ({ exact: { keyword: "기준어", volume: null, volumeLabel: "< 20" }, related: [] }) });
  const body = await (await unknown(request(), { clientIp: ip })).json();
  assert.equal(body.exact.adDepth, null);
  assert.equal(body.exact.volumeLabel, "< 20");
});

test("한도 ① 같은 접속 주소 분당 5 — 저장된 결과도 센다", async () => {
  const f = fixture(), handler = f.make();
  for (let n = 0; n < 5; n++) assert.equal((await handler(request(), { clientIp: ip })).status, 200);
  assert.equal(f.search.length, 1);
  const denied = await f.make()(request(), { clientIp: ip });
  assert.equal(denied.headers.get("retry-after"), "60");
  await failure(denied, 429, "rate_limited");
  f.now += 60_000;
  assert.equal((await handler(request(), { clientIp: ip })).status, 200);
});

test("한도 ② 하루 15 — daily_limit, /related-keywords 와 합쳐 센다", async () => {
  const f = fixture(), lookup = f.make(), related = f.makeRelated();
  for (let n = 0; n < 15; n++) {
    if (n && n % 5 === 0) f.now += 60_000;
    assert.equal((await (n % 2 ? lookup : related)(request(), { clientIp: ip })).status, 200);
  }
  f.now += 60_000;
  const denied = await lookup(request(), { clientIp: ip });
  assert.equal(denied.headers.get("retry-after"), String(DAY - 180));
  assert.equal((await failure(denied, 429, "daily_limit")).message, PUBLIC_DAILY_LIMIT_MESSAGE);
  assert.equal((await (await related(request(), { clientIp: ip })).json()).reason, "daily_limit");
  assert.equal((await lookup(request(), { clientIp: "203.0.113.8" })).status, 200);
  assert.equal(f.buckets.get(publicRelatedRateKey("all-hour", "", env)).count, 16, "하루 한도에 걸린 요청은 전체 횟수를 쓰지 않는다");
});

test("한도 ③ 모든 방문자 합쳐 시간당 100", async () => {
  const f = fixture(), handler = f.make();
  for (let n = 0; n < 100; n++) assert.equal((await handler(request(), { clientIp: `198.51.100.${n + 1}` })).status, 200);
  const denied = await handler(request(), { clientIp: ip });
  assert.equal(denied.headers.get("retry-after"), "3600");
  await failure(denied, 429, "rate_limited");
  assert.equal(f.search.length, 1);
});

test("한도 ④ 네이버 호출 분당 6 — 새 낱말만 세고, 저장된 낱말은 계속 답한다", async () => {
  const f = fixture();
  const first = f.make();
  assert.equal((await first(request("낱말0"), { clientIp: "198.51.100.1" })).status, 200);
  for (let n = 1; n < 6; n++) assert.equal((await f.make()(request(`낱말${n}`), { clientIp: `198.51.100.${n + 1}` })).status, 200);
  await failure(await f.make()(request("일곱째"), { clientIp: ip }), 429, "rate_limited");
  assert.equal(f.search.length, 6);
  assert.equal((await first(request("낱말0"), { clientIp: ip })).status, 200);
});

test("끄기: false 일 때만 닫히고 DB·네이버를 부르지 않는다", async () => {
  for (const value of ["false", " FALSE "]) {
    const f = fixture({ settings: { MI_PUBLIC_KEYWORD_ENABLED: value } });
    await failure(await f.make()(request(""), { clientIp: ip }), 503, "closed");
    assert.equal(f.rpc.length + f.search.length, 0);
  }
  for (const value of [undefined, "", "true"]) {
    assert.equal((await fixture({ settings: { MI_PUBLIC_KEYWORD_ENABLED: value } }).make()(request(), { clientIp: ip })).status, 200);
  }
});

test("입력 규칙은 /related-keywords 와 같고, 잘못된 요청은 한도도 쓰지 않는다", async () => {
  const f = fixture(), lookup = f.make(), related = f.makeRelated();
  for (const keyword of ["", "   ", "\u0000bad", "탭\t낱말", "x".repeat(61), "x".repeat(400)]) {
    await failure(await lookup(request(keyword), { clientIp: ip }), 400, "keyword_required");
    assert.equal((await related(request(keyword), { clientIp: ip })).status, 400);
  }
  for (const query of ["", "?keyword=a&keyword=b"]) await failure(await lookup(new Request(`https://x/api/public/keyword-lookup${query}`), { clientIp: ip }), 400, "keyword_required");
  assert.equal(f.rpc.length + f.search.length, 0);
  assert.equal((await lookup(request("x".repeat(60)), { clientIp: ip })).status, 200);
  const post = await lookup(request("x", {}, "POST"), { clientIp: ip });
  assert.equal(post.headers.get("allow"), "GET");
  await failure(post, 405, "method_not_allowed");
});

test("접속 주소를 모르거나 한도 DB 가 안 되면 막는다", async () => {
  const f = fixture();
  await failure(await f.make()(request(), {}), 503, "source_unavailable");
  assert.equal(f.rpc.length + f.search.length, 0);
  for (const rateFailure of [() => Response.json({ private: "server-test-secret" }, { status: 500 }), () => Response.json([]), () => { throw new Error("private-db-detail"); }]) {
    const broken = fixture({ rateFailure });
    await failure(await broken.make()(request(), { clientIp: ip }), 503, "source_unavailable");
    assert.equal(broken.search.length, 0);
  }
  const missing = fixture({ settings: { SUPABASE_URL: "" } });
  await failure(await missing.make()(request(), { clientIp: ip }), 503, "source_unavailable");
});

test("원자료 장애: 네이버 오류는 503, 네이버가 몰렸다고 하면 429", async () => {
  await failure(await fixture({ providerThrows: true }).make()(request(), { clientIp: ip }), 503, "source_unavailable");
  await failure(await fixture({ providerStatus: 500 }).make()(request(), { clientIp: ip }), 503, "source_unavailable");
  await failure(await fixture({ providerStatus: 403 }).make()(request(), { clientIp: ip }), 503, "source_unavailable");
  await failure(await fixture({ settings: { NAVER_SEARCHAD_API_KEY: "" } }).make()(request(), { clientIp: ip }), 503, "source_unavailable");
  const f = fixture({ providerStatus: 429 }), handler = f.make();
  await failure(await handler(request(), { clientIp: ip }), 429, "rate_limited");
  await failure(await handler(request("다른낱말"), { clientIp: ip }), 429, "rate_limited");
  assert.equal(f.search.length, 1, "쉬는 동안 다시 부르지 않는다");
});

test("어댑터: 쿠키·인증·x-mi-* 머리글과 다른 값은 넘기지 않고, 접속 주소는 플랫폼 값만 믿는다", async () => {
  const req = { method: "GET", url: "/api/public/keyword-lookup?keyword=a&agency=private&resource=keyword-lookup", headers: { host: "evil.example", "x-vercel-forwarded-for": "203.0.113.9", "x-forwarded-for": "198.51.100.1", cookie: "private", authorization: "private", "x-mi-session-role": "owner" }, socket: { remoteAddress: "127.0.0.1" } };
  const response = await publicKeywordLookupNodeResponse(req, { env: { VERCEL: "1" }, handler: (webRequest, meta) => {
    assert.equal(meta.clientIp, "203.0.113.9");
    assert.equal([...webRequest.headers].length, 0);
    assert.equal(webRequest.url, "https://insight.momentlabs.co.kr/api/public/keyword-lookup?keyword=a");
    return Response.json({ ok: true });
  } });
  assert.equal(response.status, 200);
  const never = () => assert.fail("들어가면 안 된다");
  await failure(await publicKeywordLookupNodeResponse({ ...req, method: "POST" }, { handler: never }), 405, "method_not_allowed");
  await failure(await publicKeywordLookupNodeResponse({ ...req, url: `/api/public/keyword-lookup?keyword=${"x".repeat(4096)}` }, { handler: never }), 400, "keyword_required");
  await failure(await publicKeywordLookupNodeResponse(req, { handler: async () => { throw new Error("private-secret"); } }), 503, "source_unavailable");
});

function nodeResponse() {
  return { statusCode: 0, headers: {}, body: "", setHeader(key, value) { this.headers[key.toLowerCase()] = value; }, end(body = "") { this.body = String(body); } };
}

test("실제 경로: 503 의 이유(closed · source_unavailable)가 화면까지 그대로 간다", async () => {
  const saved = process.env.MI_PUBLIC_KEYWORD_ENABLED;
  const realFetch = globalThis.fetch;
  globalThis.fetch = () => assert.fail("이 시험은 밖으로 나가지 않는다");
  try {
    const { default: route } = await import("../../api/public/[resource].mjs");
    const call = async (url) => { const res = nodeResponse(); await route({ method: "GET", url, headers: {}, socket: {} }, res); return res; };
    process.env.MI_PUBLIC_KEYWORD_ENABLED = "false";
    const closed = await call("/api/public/keyword-lookup?keyword=a");
    assert.equal(closed.statusCode, 503);
    assert.equal(JSON.parse(closed.body).reason, "closed");
    assert.equal(closed.headers["cache-control"], "no-store");
    delete process.env.MI_PUBLIC_KEYWORD_ENABLED;
    const unavailable = await call("/api/public/keyword-lookup?keyword=a");
    assert.equal(unavailable.statusCode, 503);
    assert.equal(JSON.parse(unavailable.body).reason, "source_unavailable");
    assert.equal((await call("/api/public/keyword-lookup")).statusCode, 400);
    assert.equal((await call("/api/public/keyword-lookup-adapter")).statusCode, 404);
  } finally {
    globalThis.fetch = realFetch;
    if (saved === undefined) delete process.env.MI_PUBLIC_KEYWORD_ENABLED; else process.env.MI_PUBLIC_KEYWORD_ENABLED = saved;
  }
  const res = nodeResponse();
  await writeKeywordLookupResponse(res, Response.json({ ok: true }, { status: 200, headers: { "retry-after": "5" } }));
  assert.deepEqual([res.statusCode, res.headers["retry-after"], res.body], [200, "5", "{\"ok\":true}"]);
});

test("쇼핑·데이터랩·순위·세션 모듈을 가져오지 않는다", () => {
  for (const file of ["public-keyword-lookup.mjs", "public-keyword-lookup-adapter.mjs"]) {
    const source = fs.readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
    const imports = [...source.matchAll(/from "([^"]+)"/gu)].map((match) => match[1]);
    assert.ok(imports.every((path) => ["node:net", "./category-source-utils.mjs", "./public-related-keywords.mjs", "./related-keyword-source.mjs", "./public-keyword-lookup.mjs", "./public-related-keyword-adapter.mjs"].includes(path)), imports.join());
  }
});
