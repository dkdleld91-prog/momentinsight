// 구글 서치콘솔 연결 시험. 실제 구글에 접속하지 않는다. 열쇠는 돌릴 때마다 새로 만들고 어디에도 저장하지 않는다.
import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import { test } from "node:test";
import { inspect } from "node:util";
import { AI_FIRST_DAY, createSearchConsole, SearchConsoleError } from "./google.mjs";

const SITE = "https://www.example-a.co.kr/";
const NOW = Date.parse("2026-12-23T03:00:00Z"); // 태평양 시간으로는 12월 22일
const FINAL = "2026-12-19";
const TODAY = "2026-12-22"; // 구글 오늘(태평양 시간)
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const API = "https://www.googleapis.com/webmasters/v3";

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const account = (over = {}) => ({
  type: "service_account",
  private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
  private_key_id: "0a1b2c3d4e5f60718293a4b5c6d7e8f901234567",
  client_email: "sample-reader@sample-project.iam.gserviceaccount.com",
  token_uri: "https://attacker.example/token",
  ...over,
});
const KEY = JSON.stringify(account());

// 두 번째 연결 방식(구글 계정 연결). 값은 모두 지어낸 것이다.
const USER_SECRET = "GOCSPX-sample_client-secret_0123456789";
const USER_REFRESH = `1//0g-sample_refresh-token_${"r".repeat(60)}`;
const user = (over = {}) => ({
  type: "authorized_user",
  client_id: "123456789012-abcdefghijklmnopqrstuvwxyz012345.apps.googleusercontent.com",
  client_secret: USER_SECRET,
  refresh_token: USER_REFRESH,
  account: "agency.sample@example.com",
  token_uri: "https://attacker.example/token",
  ...over,
});
const USER_KEY = JSON.stringify(user());

const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const fill = (from, to, value) => { const out = {}; for (let d = from; d <= to; d = addDays(d, 1)) out[d] = value; return out; };
const numbers = (impressions, clicks, position = 8) => ({ impressions, clicks, position });
const FULL = { days: fill("2026-04-01", "2026-12-22", numbers(50, 2)), aiDays: fill(AI_FIRST_DAY, "2026-12-22", numbers(8, 1)) };

const reply = (status, body, headers = {}) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers });
const refusal = (status, reason, message = "x") => reply(status, { error: { code: status, message, errors: [{ reason, message }] } });

// 문서에 적힌 규칙대로 답하는 가짜 구글. change 로 답을 바꾸고, queue 에 넣은 것은 먼저 내준다.
function fakeGoogle({ days = FULL.days, aiDays = FULL.aiDays, final = FINAL, items = [], sites = [], change = (query, body) => body, expiresIn = 3600, credentials = KEY } = {}) {
  const state = { calls: [], queue: [], now: NOW, waits: [], tokens: 0 };
  const answer = (query) => {
    const ai = query.scope === "generativeAi";
    const row = (key, { impressions, clicks, position }) => ({ keys: [key], impressions, clicks, ctr: impressions ? clicks / impressions : 0, ...(ai ? {} : { position }) });
    if (query.dimensions[0] !== "date") return { rows: items.slice(query.startRow, query.startRow + query.rowLimit).map(([name, value]) => row(name, value)), responseAggregationType: "byPage" };
    const rows = Object.entries(ai ? aiDays : days)
      .filter(([day]) => day >= query.startDate && day <= query.endDate && (query.dataState === "all" || !final || day <= final))
      .map(([day, value]) => row(day, value));
    const first = final && addDays(final, 1);
    return {
      ...(rows.length ? { rows } : {}), responseAggregationType: "byProperty",
      ...(query.dataState === "all" && first && first <= query.endDate ? { metadata: { first_incomplete_date: first } } : {}),
    };
  };
  const fetchImpl = async (url, init) => {
    const call = { url: String(url), init, query: init.method === "POST" && url !== TOKEN_URL ? JSON.parse(init.body) : null };
    state.calls.push(call);
    const next = state.queue.findIndex((step) => (step.on === "token") === (url === TOKEN_URL));
    if (next >= 0) return state.queue.splice(next, 1)[0].give(init);
    if (url === TOKEN_URL) { state.tokens += 1; return reply(200, { access_token: `ya29.sample-token-${state.tokens}-${"z".repeat(40)}`, expires_in: expiresIn }); }
    if (url === `${API}/sites`) return reply(200, sites.length ? { siteEntry: sites } : {});
    return reply(200, change(call.query, answer(call.query)));
  };
  const google = createSearchConsole({ credentials, fetchImpl, now: () => state.now, sleep: async (ms) => { state.waits.push(ms); } });
  return { ...state, state, google, fail: (...steps) => state.queue.push(...steps.map((step) => ({ on: "api", ...step }))), queries: () => state.calls.map((c) => c.query).filter(Boolean) };
}
const caught = async (promise) => { try { await promise; } catch (error) { return error; } return assert.fail("오류가 나야 합니다"); };
const week = { site: SITE, start: "2026-12-13", end: FINAL };

test("열쇠: 글자 그대로와 base64 로 싼 것을 모두 받고, 없거나 모양이 틀리면 configured 가 false 다. 밖으로 내는 것은 서비스 계정 주소(account)뿐이다", async () => {
  const good = [KEY, `  ${KEY}\n`, Buffer.from(KEY).toString("base64"), JSON.stringify(account({ private_key: account().private_key.replaceAll("\n", "\\n") }))];
  for (const credentials of good) {
    const google = createSearchConsole({ credentials });
    assert.deepEqual([google.configured, google.account], [true, "sample-reader@sample-project.iam.gserviceaccount.com"]);
    // 서치콘솔에 사용자로 더할 주소만 싣는다. 비밀 열쇠·열쇠 번호는 어떤 방법으로 들여다봐도 나오지 않는다.
    assert.deepEqual(Object.keys(google), ["configured", "account", "listSites", "queryDaily", "queryItems"]);
    const seen = `${JSON.stringify(google)}${inspect(google, { depth: 9, showHidden: true })}`;
    for (const secret of ["PRIVATE KEY", "private_key", account().private_key_id, account().private_key.split("\n")[1]]) assert.equal(seen.includes(secret), false);
  }
  const small = generateKeyPairSync("rsa", { modulusLength: 1024 }).privateKey.export({ type: "pkcs8", format: "pem" });
  const ec = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" });
  const bad = [undefined, null, "", "   ", "x", "{}", "[]", "null", KEY.slice(0, -20), Buffer.from("x").toString("base64"), ...[
    { type: "authorized_user" }, { client_email: "sample@example.com" }, { client_email: undefined }, { private_key: undefined }, { private_key: "SECRET-VALUE" }, { private_key: small }, { private_key: ec },
  ].map((over) => JSON.stringify(account(over)))];
  for (const credentials of bad) {
    let calls = 0;
    const google = createSearchConsole({ credentials, fetchImpl: async () => { calls += 1; return reply(200, {}); } });
    assert.deepEqual([google.configured, google.account], [false, ""]);
    for (const call of [google.listSites(), google.queryDaily({ ...week, scope: "all" }), google.queryItems({ ...week, kind: "query" })]) {
      const error = await caught(call);
      assert.equal(error.code, "not_configured"); assert.ok(error instanceof SearchConsoleError); assert.ok(!inspect(error).includes("SECRET-VALUE"));
    }
    assert.equal(calls, 0);
  }
  assert.deepEqual([createSearchConsole().configured, createSearchConsole().account], [false, ""]);
});

test("토큰: RS256 으로 서명하고 읽기 범위만 청하며, 열쇠 파일의 token_uri 는 믿지 않는다", async () => {
  const { google, calls } = fakeGoogle();
  await google.listSites();
  const [{ url, init }, api] = calls;
  assert.equal(url, TOKEN_URL); assert.equal(init.redirect, "error"); assert.ok(init.signal instanceof AbortSignal);
  const form = new URLSearchParams(init.body); assert.equal(form.get("grant_type"), "urn:ietf:params:oauth:grant-type:jwt-bearer");
  const [header, claims, signature] = form.get("assertion").split(".");
  const read = (part) => JSON.parse(Buffer.from(part, "base64url"));
  assert.deepEqual(read(header), { alg: "RS256", typ: "JWT", kid: account().private_key_id });
  const iat = NOW / 1000 - 30;
  assert.deepEqual(read(claims), { iss: account().client_email, scope: "https://www.googleapis.com/auth/webmasters.readonly", aud: TOKEN_URL, iat, exp: iat + 3600 });
  assert.ok(verify("RSA-SHA256", Buffer.from(`${header}.${claims}`), publicKey, Buffer.from(signature, "base64url")));
  assert.equal(api.url, `${API}/sites`); assert.match(api.init.headers.authorization, /^Bearer ya29\.sample-token-1-/);
});

test("토큰: 만료 5분 전까지 다시 쓰고, 그 뒤와 구글이 거절한 뒤에는 새로 받는다. 동시에 불러도 한 번만 받는다", async () => {
  const { google, state, fail } = fakeGoogle();
  await Promise.all([google.listSites(), google.listSites(), google.listSites()]); assert.equal(state.tokens, 1);
  state.now = NOW + 55 * 60000 - 1; await google.listSites(); assert.equal(state.tokens, 1);
  state.now = NOW + 55 * 60000; await google.listSites(); assert.equal(state.tokens, 2);
  fail({ give: () => refusal(401, "authError") }); assert.equal((await caught(google.listSites())).code, "auth_failed"); assert.equal(state.tokens, 2);
  await google.listSites(); assert.equal(state.tokens, 3);
  // 토큰을 못 받았으면 다음에 다시 시도한다
  state.now += 3600000; fail({ on: "token", give: () => reply(400, { error: "invalid_grant" }) });
  assert.equal((await caught(google.listSites())).code, "auth_failed"); await google.listSites(); assert.equal(state.tokens, 4);
});

test("사이트 목록: 도메인과 https·http 주소만 정리해 돌려주고, 모르는 모양과 권한은 옮기지 않는다", async () => {
  const entry = (siteUrl, permissionLevel = "siteRestrictedUser") => ({ siteUrl, permissionLevel });
  const { google } = fakeGoogle({ sites: [
    entry("sc-domain:example-a.co.kr", "siteOwner"), entry(SITE), entry("https://example-b.com/Shop/%EA%B0%80/", "siteFullUser"), entry("https://example-c.com/", "siteUnverifiedUser"), entry("https://example-d.com/", "새 권한"),
    entry("http://example-e.com/"), entry("ftp://example-e.com/"), entry("sc-creator-profile:tiktok.com/user/x"), entry("https://a@example-f.com/"), entry("https://example-g.com/?k=1"), entry("https://example-h.com"), entry("이상한 글"), entry(7), null,
  ] });
  assert.deepEqual(await google.listSites(), [
    { site: "sc-domain:example-a.co.kr", kind: "domain", host: "example-a.co.kr", permission: "owner" },
    { site: SITE, kind: "prefix", host: "www.example-a.co.kr", permission: "restricted" },
    { site: "https://example-b.com/Shop/%EA%B0%80/", kind: "prefix", host: "example-b.com", permission: "full" },
    { site: "https://example-c.com/", kind: "prefix", host: "example-c.com", permission: "unverified" },
    { site: "https://example-d.com/", kind: "prefix", host: "example-d.com", permission: "unknown" },
    { site: "http://example-e.com/", kind: "prefix", host: "example-e.com", permission: "restricted" }, // http 로만 등록한 홈페이지도 있다
  ]);
  assert.deepEqual(await fakeGoogle().google.listSites(), []);
});

test("날짜별: 전체와 AI 요청의 몸통, 돌려주는 모양", async () => {
  for (const [scope, sent, position] of [["all", "overall", 8], ["ai", "generativeAi", null]]) {
    const { google, calls, queries } = fakeGoogle();
    const { rows, finalThrough } = await google.queryDaily({ ...week, scope });
    assert.equal(finalThrough, FINAL); assert.equal(rows.length, 7);
    assert.deepEqual(rows[0], { day: "2026-12-13", impressions: scope === "ai" ? 8 : 50, clicks: scope === "ai" ? 1 : 2, position });
    const same = { dimensions: ["date"], type: "web", scope: sent, rowLimit: 25000, startRow: 0 };
    assert.deepEqual(queries(), [
      { startDate: "2026-12-08", endDate: "2026-12-22", dataState: "final", ...same }, { startDate: "2026-12-08", endDate: "2026-12-22", dataState: "all", ...same }, { startDate: "2026-12-13", endDate: FINAL, dataState: "final", ...same },
    ]);
    assert.equal(calls.at(-1).url, `${API}/sites/${encodeURIComponent(SITE)}/searchAnalytics/query`);
  }
});

test("날짜별: 확정일 뒤는 묻지 않고, 구글이 뺀 날은 채우지 않으며, 노출 0인 날의 순위는 없음이다", async () => {
  const days = { ...FULL.days, "2026-12-15": numbers(0, 0, 0) }; delete days["2026-12-14"];
  const { google, queries } = fakeGoogle({ days });
  const { rows, finalThrough } = await google.queryDaily({ ...week, end: "2026-12-22", scope: "all" });
  assert.equal(finalThrough, FINAL); assert.equal(queries().at(-1).endDate, FINAL);
  assert.deepEqual(rows.map(({ day }) => day.slice(-2)), ["13", "15", "16", "17", "18", "19"]); assert.equal(rows[1].position, null);
  assert.deepEqual(await google.queryDaily({ ...week, start: "2026-12-21", end: "2026-12-22", scope: "all" }), { rows: [], finalThrough: FINAL, firstIncomplete: "2026-12-20", googleToday: TODAY, unsure: false });
});

test("AI: 자료가 시작된 날보다 앞은 묻지 않는다", async () => {
  const { google, queries } = fakeGoogle();
  const { rows } = await google.queryDaily({ site: SITE, start: "2026-05-01", end: "2026-05-20", scope: "ai" });
  assert.deepEqual(rows.map(({ day }) => day), ["2026-05-18", "2026-05-19", "2026-05-20"]); assert.equal(queries().at(-1).startDate, AI_FIRST_DAY);
  const before = { site: SITE, start: "2026-04-01", end: "2026-05-17" }; const count = queries().length;
  assert.deepEqual((await google.queryDaily({ ...before, scope: "ai" })).rows, []); assert.deepEqual(await google.queryItems({ ...before, kind: "ai_page" }), []);
  assert.equal(queries().length, count + 2, "확정일만 묻고 숫자는 묻지 않는다");
});

test("확정일: 마지막 확정 줄까지(알린 날보다 앞일 때만), 두 답이 어긋나거나 모르면 null 이고 줄도 돌려주지 않는다", async () => {
  // 확정일 찾는 조회(12-08 부터)의 답만 바꾼다. [확정 줄의 날들, 확정 답의 미확정 시작일, 최근 줄의 날들, 최근 답의 미확정 시작일]
  const row = (day) => ({ keys: [day], impressions: 5, clicks: 0, position: 3 });
  const ask = async ([finalDays, finalFirst, recentDays, recentFirst], days = {}) => {
    const change = (query, body) => {
      if (query.startDate !== "2026-12-08") return body;
      const [list, first] = query.dataState === "final" ? [finalDays, finalFirst] : [recentDays, recentFirst];
      return { rows: list.map((d) => row(`2026-12-${d}`)), responseAggregationType: "byProperty", ...(first ? { metadata: { first_incomplete_date: `2026-12-${first}` } } : {}) };
    };
    const result = await fakeGoogle({ days, final: null, change }).google.queryDaily({ site: SITE, start: "2026-11-01", end: "2026-12-05", scope: "all" });
    if (result.finalThrough === null) assert.deepEqual(result.rows, []);
    assert.equal(result.googleToday, TODAY);
    // 앞뒤가 안 맞아 모르는 것(unsure)과 줄이 없어서 null 인 것을 가른다. 모를 때는 알린 날도 내보내지 않는다.
    assert.deepEqual([result.unsure, result.firstIncomplete], unsure[name] ? [true, null] : [false, told[name] ?? null], name);
    return result.finalThrough;
  };
  let name = "";
  const unsure = { "최근 답이 알린 날에 확정 줄이 있음": 1, "최근 답이 알린 날 뒤에 확정 줄이 있음": 1, "최근 줄이 알린 날보다 앞": 1, "최근 줄이 있는데 알림 없음": 1, "그때 확정 답이 다른 날을 알림": 1, "확정 줄인데 스스로 미확정": 1, "확정 줄이 오늘": 1, "미확정 시작일이 조회 전": 1, "미확정 시작일이 미래": 1 };
  const told = { "확정은 비었고 최근 줄은 알린 날부터": "2026-12-20", "둘이 맞음": "2026-12-20", "알린 날 바로 앞까지 확정 줄": "2026-12-19", "확정 줄이 더 이름": "2026-12-20", "둘 다 비었고 알려 줌": "2026-12-20", "둘 다 비었는데 두 답이 다름": "2026-12-16" };
  const old = fill("2026-11-01", "2026-11-30", numbers(5, 0));
  for (const [label, replies, want, days] of [
    ["둘이 맞음", [[18, 19], null, [18, 19, 20], 20], "2026-12-19"], ["알린 날 바로 앞까지 확정 줄", [[17, 18], null, [17, 18], 19], "2026-12-18"],
    // 두 답이 어긋난다: 한쪽이 '집계 중'이라고 알린 날이나 그 뒤에 확정 줄이 있다 → 전날을 확정일로 잡지 않고 모름
    ["최근 답이 알린 날에 확정 줄이 있음", [[17, 18], null, [17, 18], 18], null], ["최근 답이 알린 날 뒤에 확정 줄이 있음", [[18, 19], null, [18, 19], 18], null], ["확정 줄이 더 이름", [[10], null, [10], 20], "2026-12-10"], ["알려 주지 않음", [[19], null, [19, 20], null], "2026-12-19"],
    ["둘 다 비었고 알려 줌", [[], null, [], 20], "2026-12-19"], ["둘 다 비었는데 두 답이 다름", [[], 16, [], 20], "2026-12-15"], ["둘 다 비고 지난 자료 있음", [[], null, [], null], "2026-11-30", old],
    ["아무것도 없음", [[], null, [], null], null], ["확정은 비었고 최근 줄은 알린 날부터", [[], null, [20, 21], 20], "2026-12-19", old], ["최근 줄이 알린 날보다 앞", [[], null, [18, 20], 20], null, old], ["최근 줄이 있는데 알림 없음", [[], null, [20], null], null, old], ["그때 확정 답이 다른 날을 알림", [[], 16, [15, 20], 20], null, old],
    ["확정 줄인데 스스로 미확정", [[18, 19], 19, [18, 19], 20], null], ["확정 줄이 오늘", [[22], null, [22], null], null], ["미확정 시작일이 조회 전", [[19], null, [19], "01"], null], ["미확정 시작일이 미래", [[19], null, [19], 25], null],
  ]) { name = label; assert.equal(await ask(replies, days), want, name); }
  // 확정된 기간만 다시 물었는데 그 안에 미확정 날이 있다고 하면 확정이라고 하지 않는다
  const odd = fakeGoogle({ change: (query, body) => (query.startDate === week.start ? { ...body, metadata: { first_incomplete_date: "2026-12-16" } } : body) });
  assert.deepEqual(await odd.google.queryDaily({ ...week, scope: "all" }), { rows: [], finalThrough: null, firstIncomplete: null, googleToday: TODAY, unsure: true });
});

// 화면 기간의 끝(제품 규칙)은 collect.mjs 가 정한다: 알린 날이 있으면 그 전날, 없으면 마지막 확정 줄과 '구글 오늘 − 3일' 중 늦은 날.
// 여기서는 그 계산에 쓰는 값이 사이트 모양마다 맞게 나오는지 본다.
test("확정일에 쓰는 값: 노출이 드문 사이트·알림이 있을 때·모를 때·줄이 없는 새 사이트", async () => {
  const ask = (options, range = { start: "2026-11-01", end: TODAY }) => fakeGoogle(options).google.queryDaily({ site: SITE, ...range, scope: "all" });
  const quiet = fill("2026-11-01", "2026-12-14", numbers(5, 0)); // 12-15 부터(최근 5일 넘게) 노출이 없다
  // 알림 없음: 마지막 확정 줄은 12-14. 제품 확정일은 구글 오늘 − 3일(12-19)이 된다(그 사이 날은 줄이 없다 = 노출 0).
  const silent = await ask({ days: quiet, final: null });
  assert.deepEqual([silent.finalThrough, silent.firstIncomplete, silent.googleToday, silent.unsure], ["2026-12-14", null, TODAY, false]);
  assert.deepEqual([silent.rows.length, silent.rows.at(-1).day], [44, "2026-12-14"]);
  assert.equal(addDays(silent.googleToday, -3), "2026-12-19");
  // 알림 있음(12-20 부터 집계 중): 제품 확정일은 그 전날(12-19). 줄은 마지막 확정 줄까지만 온다.
  const toldCase = await ask({ days: quiet });
  assert.deepEqual([toldCase.finalThrough, toldCase.firstIncomplete, toldCase.unsure, toldCase.rows.at(-1).day], ["2026-12-14", "2026-12-20", false, "2026-12-14"]);
  // 알림이 있는데 확정 답의 마지막 줄이 그날이거나 그 뒤: 모름. 줄도 내보내지 않는다.
  const row = (day) => ({ keys: [day], impressions: 5, clicks: 0, position: 3 });
  const odd = await ask({ days: quiet, change: (query, body) => (query.dataState === "final" && query.startDate === "2026-12-08"
    ? { rows: [row("2026-12-18"), row("2026-12-19")], responseAggregationType: "byProperty", metadata: { first_incomplete_date: "2026-12-18" } } : body) });
  assert.deepEqual(odd, { rows: [], finalThrough: null, firstIncomplete: null, googleToday: TODAY, unsure: true });
  // 줄이 전혀 없는 새 사이트: 모르는 것이 아니라 없는 것이다.
  assert.deepEqual(await ask({ days: {}, final: null }), { rows: [], finalThrough: null, firstIncomplete: null, googleToday: TODAY, unsure: false });
  assert.deepEqual(await ask({ days: {} }), { rows: [], finalThrough: "2026-12-19", firstIncomplete: "2026-12-20", googleToday: TODAY, unsure: false });
  // 같은 날 두 번 물어도 같은 답. 나중에 빈 날(12-16)에 줄이 생기면 그 줄이 온다.
  assert.deepEqual(await ask({ days: quiet }), toldCase);
  const later = await ask({ days: { ...quiet, "2026-12-16": numbers(3, 1) } }, { start: "2026-12-13", end: TODAY });
  assert.deepEqual([later.rows.map(({ day }) => day), later.finalThrough, later.firstIncomplete], [["2026-12-13", "2026-12-14", "2026-12-16"], "2026-12-16", "2026-12-20"]);
});

test("항목: 검색어·쪽·AI 쪽을 노출 큰 순으로 돌려주고, AI 에는 검색어를 묻지 않는다", async () => {
  const items = [["가", numbers(10, 9)], ["나", numbers(300, 5, 2.5)], ["다", numbers(300, 6)], ["라", numbers(0, 0)]];
  for (const [kind, dimension, scope] of [["query", "query", "overall"], ["page", "page", "overall"], ["ai_page", "page", "generativeAi"]]) {
    const { google, queries } = fakeGoogle({ items }); const rows = await google.queryItems({ ...week, kind, limit: 3 });
    assert.deepEqual(rows.map(({ name }) => name), ["다", "나", "가"]); assert.deepEqual(rows[1], { name: "나", impressions: 300, clicks: 5, position: kind === "ai_page" ? null : 2.5 });
    assert.deepEqual(queries()[0], { startDate: week.start, endDate: week.end, dimensions: [dimension], type: "web", scope, dataState: "final", rowLimit: 25000, startRow: 0 });
  }
  assert.deepEqual(await fakeGoogle().google.queryItems({ ...week, kind: "query" }), []);
});

test("쪽 넘김: 25,000줄씩 빈 쪽이 나올 때까지 받아 뒤쪽의 노출 큰 줄도 놓치지 않고, 겹친 줄은 한 번만 센다", async () => {
  const items = Array.from({ length: 50001 }, (_, i) => [`k${i}`, numbers(1, 0)]); items[50000] = ["늦게 온 큰 줄", numbers(900, 0)]; items[25000] = items[24999];
  const { google, queries } = fakeGoogle({ items }); const rows = await google.queryItems({ ...week, kind: "query", limit: 60000 });
  assert.equal(rows.length, 50000); assert.equal(rows[0].name, "늦게 온 큰 줄"); assert.deepEqual(queries().map(({ startRow }) => startRow), [0, 25000, 50000, 50001]);
  const endless = fakeGoogle({ change: (query) => ({ rows: [{ keys: [`k${query.startRow}`], impressions: 1, clicks: 0, position: 1 }] }) });
  assert.equal((await caught(endless.google.queryItems({ ...week, kind: "page" }))).code, "bad_response"); assert.equal(endless.queries().length, 11);
});

test("이상한 답은 어느 조회에 오든 통과시키지 않는다", async () => {
  const cell = (over) => (body) => ({ ...body, rows: body.rows.map((row, i) => (i ? row : { ...row, ...over })) });
  const every = { "노출이 글자": cell({ impressions: "50" }), "노출이 없음": cell({ impressions: undefined }), "노출이 소수": cell({ impressions: 1.5 }), "클릭이 음수": cell({ clicks: -1 }), "클릭이 노출보다 큼": cell({ clicks: 51 }), "줄 목록이 아님": (body) => ({ ...body, rows: {} }), "줄이 비었음": (body) => ({ ...body, rows: [null] }) };
  const daily = { "날짜 모양 틀림": cell({ keys: ["12월 13일"] }), "없는 날짜": cell({ keys: ["2026-02-30"] }), "날짜 없음": cell({ keys: undefined }), "기간 밖": cell({ keys: ["2026-01-01"] }), "겹친 날": (body) => ({ ...body, rows: [...body.rows, body.rows[0]] }), "쪽 기준": (body) => ({ ...body, responseAggregationType: "byPage" }), "기준을 안 알려 줌": ({ responseAggregationType: _, ...body }) => body, "미확정 시작일이 날짜 아님": (body) => ({ ...body, metadata: { first_incomplete_date: "soon" } }) };
  const all = { "순위 없음": cell({ position: undefined }), "순위가 글자": cell({ position: "8" }), "순위가 음수": cell({ position: -1 }) }; const ai = { "AI 에 순위가 옴": cell({ position: 3 }), "AI 순위가 0": cell({ position: 0 }) };
  const stages = { "확정 조회": (q) => q.startDate === "2026-12-08" && q.dataState === "final", "최근 조회": (q) => q.dataState === "all", "숫자 조회": (q) => q.startDate === week.start };
  let change = (query, body) => body; const one = fakeGoogle({ items: [["가", numbers(50, 2)]], change: (query, body) => change(query, body) }).google;
  for (const [scope, more] of [["all", all], ["ai", ai]]) for (const [name, spoil] of Object.entries({ ...every, ...daily, ...more })) for (const [stage, when] of Object.entries(stages)) {
    change = (query, body) => (when(query) ? spoil(body) : body);
    assert.equal((await caught(one.queryDaily({ ...week, scope }))).code, "bad_response", `${scope} ${stage} ${name}`);
  }
  for (const [kind, more] of [["query", all], ["page", all], ["ai_page", ai]]) for (const [name, spoil] of Object.entries({ ...every, "이름 없음": cell({ keys: [] }), "이름이 숫자": cell({ keys: [7] }), ...more })) {
    change = (query, body) => (query.startRow ? body : spoil(body));
    assert.equal((await caught(one.queryItems({ ...week, kind }))).code, "bad_response", `${kind} ${name}`);
  }
  for (const body of ["<html>", "[]", "null", { siteEntry: {} }]) { const { google, fail } = fakeGoogle(); fail({ give: () => reply(200, body) }); assert.equal((await caught(google.listSites())).code, "bad_response"); }
  const { google, fail } = fakeGoogle(); fail({ on: "token", give: () => reply(200, { access_token: 7 }) }); assert.equal((await caught(google.listSites())).code, "bad_response");
});

test("끝 시각(deadlineMs): 지났으면 보내지 않고, 남은 시간만 기다리며, 다시 물을 시간이 없으면 다시 묻지 않는다", async () => {
  // 이미 지난 끝 시각: 구글에 보내지 않는다(세 함수 모두)
  const past = fakeGoogle({ sites: [{ siteUrl: SITE, permissionLevel: "siteOwner" }] });
  for (const call of [() => past.google.listSites({ deadlineMs: NOW }), () => past.google.queryDaily({ ...week, scope: "all", deadlineMs: NOW - 1 }), () => past.google.queryItems({ ...week, kind: "query", deadlineMs: NOW })]) {
    assert.equal((await caught(call())).code, "timeout");
  }
  assert.equal(past.calls.length, 0);
  // 끝 시각이 넉넉하면 평소와 같다
  assert.equal((await past.google.listSites({ deadlineMs: NOW + 60_000 })).length, 1);
  assert.equal((await past.google.queryDaily({ ...week, scope: "all", deadlineMs: NOW + 60_000 })).finalThrough, FINAL);
  // 다시 묻기(1초 뒤)는 끝 시각 안에 들어갈 때만
  for (const [left, calls, waits] of [[500, 2, []], [1000, 2, []], [1001, 3, [1000]]]) {
    const { google, fail, state } = fakeGoogle({ sites: [{ siteUrl: SITE, permissionLevel: "siteOwner" }] });
    fail({ give: () => reply(503, "x") });
    const result = await google.listSites({ deadlineMs: NOW + left }).catch((error) => error.code);
    assert.deepEqual([Array.isArray(result) ? "ok" : result, state.calls.length, state.waits], [waits.length ? "ok" : "network", calls, waits], `남은 ${left}ms`);
  }
  // 요청 하나의 제한(15초)보다 끝 시각이 가까우면 남은 시간만 기다린다
  const hanging = createSearchConsole({ credentials: KEY, now: () => NOW, fetchImpl: () => new Promise(() => {}) });
  const started = Date.now();
  assert.equal((await caught(hanging.listSites({ deadlineMs: NOW + 30 }))).code, "timeout");
  assert.ok(Date.now() - started < 5000, "15초를 다 기다리지 않는다");
});

test("오류 부호: 상황마다 하나이고, 429 와 5xx 만 한 번 더 묻는다", async () => {
  const drop = () => { throw new TypeError("fetch failed"); };
  for (const [name, steps, code, waits] of [
    ["로그인 거절", [{ on: "token", give: () => reply(400, { error: "invalid_grant" }) }], "auth_failed", 0], ["API 가 토큰 거절", [{ give: () => refusal(401, "authError") }], "auth_failed", 0], ["API 꺼짐", [{ give: () => refusal(403, "accessNotConfigured") }], "auth_failed", 0], ["범위 모자람", [{ give: () => refusal(403, "insufficientPermissions", "Request had insufficient authentication scopes.") }], "auth_failed", 0],
    ["권한 없음", [{ give: () => refusal(403, "forbidden") }], "permission_denied", 0], ["주소 없음", [{ give: () => refusal(404, "notFound") }], "not_found", 0], ["주소 모양 다름", [{ give: () => refusal(400, "invalidParameter", "'x' is not a valid Search Console site URL.") }], "not_found", 0], ["조건 틀림", [{ give: () => refusal(400, "invalidParameter") }], "bad_response", 0],
    ["한도 403", [{ give: () => refusal(403, "quotaExceeded") }], "quota", 0], ["한도 429 두 번", Array(2).fill({ give: () => refusal(429, "rateLimitExceeded") }), "quota", 1], ["토큰 한도", Array(2).fill({ on: "token", give: () => reply(429, "x") }), "quota", 1],
    ["서버 오류 두 번", Array(2).fill({ give: () => reply(503, "<html>") }), "network", 1], ["토큰 서버 오류", Array(2).fill({ on: "token", give: () => reply(500, "") }), "network", 1], ["연결 끊김", [{ give: drop }], "network", 0], ["토큰 연결 끊김", [{ on: "token", give: drop }], "network", 0],
  ]) {
    const { google, fail, state } = fakeGoogle(); fail(...steps); const error = await caught(google.listSites());
    assert.equal(error.code, code, name); assert.ok(error instanceof SearchConsoleError); assert.match(error.message, /^[가-힣A-Za-z .]+$/); assert.equal(state.waits.length, waits, name); assert.equal(state.queue.length, 0, name);
  }
  for (const status of [429, 500, 503]) { const { google, fail, state } = fakeGoogle({ sites: [{ siteUrl: SITE, permissionLevel: "siteOwner" }] }); fail({ give: () => reply(status, "x") }); assert.equal((await google.listSites()).length, 1); assert.deepEqual(state.waits, [1000]); }
  // 구글에 묻기 전에 막는 것
  const { google, calls } = fakeGoogle();
  for (const site of [undefined, "example-a.co.kr", "ftp://example-a.co.kr/", "http://example-a.co.kr", "https://example-a.co.kr"]) assert.equal((await caught(google.queryDaily({ ...week, site, scope: "all" }))).code, "not_found");
  for (const over of [{ start: "12-13" }, { end: "2026-02-30" }, { start: "2026-12-20" }, { scope: "x" }]) assert.ok(await caught(google.queryDaily({ ...week, scope: "all", ...over })) instanceof TypeError);
  for (const over of [{ kind: "ai_query" }, { kind: "toString" }, { limit: 0 }, { limit: "5" }]) assert.ok(await caught(google.queryItems({ ...week, kind: "query", ...over })) instanceof TypeError);
  assert.equal(calls.length, 0);
});

test("시간 제한: 답이나 본문이 늦으면 끊고 다시 묻지 않는다", async () => {
  const never = () => new Promise(() => {}); const slowBody = async () => ({ status: 200, text: never }); let signal = null; let calls = 0;
  for (const hang of [never, slowBody, async () => { throw new DOMException("x", "TimeoutError"); }]) {
    const google = createSearchConsole({ credentials: KEY, timeoutMs: 20, now: () => NOW, fetchImpl: (url, init) => { calls += 1; signal = init.signal; return hang(); } });
    assert.equal((await caught(google.listSites())).code, "timeout");
  }
  assert.equal(calls, 3); assert.equal(signal instanceof AbortSignal, true);
});

test("비밀: 열쇠·토큰·구글 답의 조각(3~40자)을 어디에 섞어도 오류와 돌려주는 값은 한 글자도 달라지지 않는다", async () => {
  const shown = (value) => `${inspect(value, { depth: 9, showHidden: true })}${JSON.stringify(value)}${value?.message ?? ""}`;
  // 같은 상황을 piece 만 바꿔 되풀이한다. 정상 답에는 모르는 칸·머리글·권한 이름에, 오류에는 구글이 글을 적을 수 있는 모든 칸에 넣는다.
  const run = async (piece) => {
    const out = [];
    const noise = (body) => ({ ...body, note: piece, [piece]: piece, rows: body.rows?.map((row) => ({ ...row, extra: piece })) });
    const { google } = fakeGoogle({ items: [["가", numbers(5, 1)]], sites: [{ siteUrl: SITE, permissionLevel: piece, note: piece }, { siteUrl: piece }, { siteUrl: `https://${piece}@example-a.co.kr/` }], change: (query, body) => noise(body) });
    out.push(await google.listSites(), await google.queryDaily({ ...week, scope: "all" }), await google.queryDaily({ ...week, scope: "ai" }), await google.queryItems({ ...week, kind: "query" }), google);
    const { google: other, fail, state } = fakeGoogle();
    for (const on of ["token", "api"]) for (const status of [200, 400, 401, 403, 404, 418, 429, 500]) {
      const body = { error: { code: status, status: piece, message: `${piece} x`, errors: [{ reason: piece, message: piece }], details: [{ reason: piece }] }, error_description: piece };
      for (const give of [() => reply(status, body, { "x-note": encodeURIComponent(piece) }), () => reply(status, `<html>${piece}`)]) {
        state.now += 3600000; fail({ on, give }, ...(status === 429 || status >= 500 ? [{ on, give }] : [])); // 토큰이 만료돼 다시 받는다
        try { out.push(await other.listSites()); } catch (error) { out.push(error); }
      }
    }
    const broken = fakeGoogle(); broken.fail({ give: () => { throw Object.assign(new TypeError(piece, { cause: { code: piece } }), { name: piece, stack: piece }); } }); out.push(await caught(broken.google.listSites()));
    const daily = fakeGoogle({ change: (query, body) => ({ ...body, responseAggregationType: piece, metadata: { first_incomplete_date: piece } }) }); out.push(await caught(daily.google.queryDaily({ ...week, scope: "all" })));
    out.push(await caught(google.queryDaily({ ...week, site: piece, scope: "all" })), await caught(google.queryDaily({ ...week, start: piece, scope: "all" })), await caught(google.queryItems({ ...week, kind: piece })));
    out.push(createSearchConsole({ credentials: piece }), createSearchConsole({ credentials: JSON.stringify(account({ private_key: piece })) }));
    return out.map(shown).join("\n").replace(/google\.test\.mjs:\d+:\d+/g, "google.test.mjs"); // 부른 줄 번호만 뺀다
  };
  const plain = await run("plain"); assert.doesNotMatch(plain, /plain/); assert.match(plain, /permission_denied/);
  const secrets = { "열쇠": account().private_key.split("\n")[5], "키 ID": account().private_key_id, "토큰": `ya29.sample-token-1-${"z".repeat(40)}`, "계정 주소": account().client_email };
  for (const [name, secret] of Object.entries(secrets)) for (const length of [3, 7, 16, 40]) assert.equal(await run(secret.slice(0, length)), plain, `${name} ${length}자`);
});

// 이 모듈의 답으로 collect.mjs 가 화면 기간의 끝(제품 확정일)을 정해 저장하는 데까지 이어서 본다.
test("수집까지 이어서: 노출이 드문 사이트도 기간이 멈추지 않고, 늦게 생긴 줄은 다시 읽을 때 채워진다", async () => {
  const { collectProperty } = await import("./collect.mjs");
  const { createMemoryStore } = await import("./store.mjs");
  const ID = "00000001-0000-4000-8000-000000000001";
  const DAY_MS = 86400000;
  const fresh = () => createMemoryStore({ properties: [{ id: ID, site_host: "www.example-a.co.kr", google_site: SITE, google_kind: "prefix", state: "ok", paused: false, final_through: null, data_from: null, items_at: null, ai_seen: false, ai_collected_at: null, created_at: "2026-12-01T00:00:00.000Z" }] });
  // 끝 시각(deadlineMs)은 수집과 구글 모듈이 같은 시계로 재야 한다. 시험은 둘 다 가짜 시계를 쓴다(운영은 둘 다 Date.now).
  const run = async (store, fake) => collectProperty({ store, searchConsole: fake.google, property: await store.getProperty(ID), todayKst: new Date(fake.state.now + 9 * 3600000).toISOString().slice(0, 10), nowMs: fake.state.now, clock: () => fake.state.now });
  const allDays = async (store) => (await store.loadSiteRows([ID]))[ID].daily.filter((row) => row.scope === "all").map((row) => row.day).sort();
  const quiet = fill("2026-11-01", "2026-12-14", numbers(5, 0)); // 12-15 부터(최근 5일 넘게) 노출 없음

  // 알림 없음: 마지막 확정 줄은 12-14, 확정일은 구글 오늘(12-22) − 3일 = 12-19. 줄은 받은 것만.
  const store = fresh();
  const first = await run(store, fakeGoogle({ days: quiet, aiDays: {}, final: null }));
  assert.deepEqual([first.ok, first.noFinal, first.aiFailed, first.aiUnsure], [true, undefined, false, undefined]);
  let saved = await store.getProperty(ID);
  assert.deepEqual([saved.final_through, saved.data_from, saved.state, Boolean(saved.ai_collected_at)], ["2026-12-19", "2026-11-01", "ok", true]);
  assert.deepEqual([(await allDays(store)).length, (await allDays(store)).at(-1)], [44, "2026-12-14"]);
  // 같은 날 두 번 돌려도 같은 결과
  const again = await run(store, fakeGoogle({ days: quiet, aiDays: {}, final: null }));
  assert.deepEqual([again.newDays, (await store.getProperty(ID)).final_through, (await allDays(store)).length], [0, "2026-12-19", 44]);
  // 다음 날: 빈 날이던 12-16 에 줄이 생겼다 → 최근 7일을 다시 읽어 채운다. 확정일은 하루 나아간다.
  const next = fakeGoogle({ days: { ...quiet, "2026-12-16": numbers(3, 1) }, aiDays: {}, final: null });
  next.state.now = NOW + DAY_MS;
  assert.equal((await run(store, next)).newDays, 1);
  assert.deepEqual([(await store.getProperty(ID)).final_through, (await allDays(store)).slice(-2)], ["2026-12-20", ["2026-12-14", "2026-12-16"]]);

  // 알림 있음(12-21 부터 집계 중): 그 전날 12-20 까지 확정
  const told = fresh();
  await run(told, fakeGoogle({ days: quiet, aiDays: {}, final: "2026-12-20" }));
  assert.deepEqual([(await told.getProperty(ID)).final_through, (await allDays(told)).at(-1)], ["2026-12-20", "2026-12-14"]);

  // 알림이 있는데 확정 답의 마지막 줄이 그날이거나 그 뒤: 모름 → 기록·상태 그대로(noFinal)
  const row = (day) => ({ keys: [day], impressions: 5, clicks: 0, position: 3 });
  const odd = fresh();
  const result = await run(odd, fakeGoogle({ days: quiet, aiDays: {}, change: (query, body) => (query.dataState === "final" && query.startDate === "2026-12-08"
    ? { rows: [row("2026-12-18"), row("2026-12-19")], responseAggregationType: "byProperty", metadata: { first_incomplete_date: "2026-12-18" } } : body) }));
  assert.deepEqual(result, { ok: true, newDays: 0, code: null, noFinal: true });
  assert.deepEqual([(await odd.getProperty(ID)).final_through, (await odd.getProperty(ID)).state, await allDays(odd)], [null, "ok", []]);

  // 줄이 전혀 없는 새 사이트: 확정일은 잡히고(구글 오늘 − 3일) 자료 첫 날은 비어 있다
  const empty = fresh();
  assert.equal((await run(empty, fakeGoogle({ days: {}, aiDays: {}, final: null }))).ok, true);
  assert.deepEqual([(await empty.getProperty(ID)).final_through, (await empty.getProperty(ID)).data_from, await allDays(empty)], ["2026-12-19", null, []]);
});

// ───────── 두 번째 연결 방식: 구글 계정 연결(authorized_user)

test("구글 계정 연결: 글자 그대로와 base64 를 모두 받고, 밖으로 내는 것은 연결한 계정 주소(account)뿐이다. 모양이 틀리면 configured 가 false 다", async () => {
  // 연결 도구가 받아 저장하는 모양의 끝값들(클라이언트 ID 의 대문자·짧은 번호, 비밀값 8·256자, 연결 값 16·2048자)도 받는다.
  const edges = [
    { client_id: "1234-AbCdEf12.apps.googleusercontent.com" }, { client_id: `${"9".repeat(30)}-${"Z9".repeat(40)}.apps.googleusercontent.com` },
    { client_secret: "s".repeat(8) }, { client_secret: "S".repeat(256) }, { refresh_token: "1//" + "r".repeat(13) }, { refresh_token: "1//" + "R".repeat(2045) },
    { client_secret: `!${"s".repeat(6)}~` }, { refresh_token: `!${"r".repeat(14)}~` }, // 허용 글자의 양 끝
    { account: "a.b_c%d+e-f@sub-1.example.co.kr" }, { account: "u@a.b.c.d.e.f.g.h.i.co" }, { account: "a@b.co" }, // 라벨 10개, 전체 6자
    { account: `${"l".repeat(64)}@${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(57)}.com` }, // 전체 254자 · 앞부분 64자 · 라벨 63자
    { account: `u@example.${"t".repeat(24)}` },
  ];
  assert.equal(`${"l".repeat(64)}@${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(57)}.com`.length, 254);
  for (const over of edges) assert.equal(createSearchConsole({ credentials: JSON.stringify(user(over)) }).configured, true, JSON.stringify(over).slice(0, 60));
  for (const credentials of [USER_KEY, `  ${USER_KEY}\n`, Buffer.from(USER_KEY).toString("base64")]) {
    const google = createSearchConsole({ credentials });
    assert.deepEqual([google.configured, google.account], [true, "agency.sample@example.com"]);
    assert.equal(Object.isFrozen(google), true);
    assert.deepEqual(Object.keys(google), ["configured", "account", "listSites", "queryDaily", "queryItems"]);
    const seen = `${JSON.stringify(google)}${inspect(google, { depth: 9, showHidden: true })}`;
    for (const secret of [USER_SECRET, USER_REFRESH, "client_secret", "refresh_token", user().client_id]) assert.equal(seen.includes(secret), false);
  }
  const bad = [
    { client_id: undefined }, { client_id: "" }, { client_id: "123456789012-abc.apps.googleusercontent.com.attacker.example" }, { client_id: "abc.apps.googleusercontent.com" },
    { client_secret: undefined }, { client_secret: "" }, { client_secret: "short" }, { client_secret: "has space inside the secret" }, { client_secret: `line\nbreak-secret-value` }, { client_secret: 12345678 },
    { refresh_token: undefined }, { refresh_token: "" }, { refresh_token: "1//0g has space" }, { refresh_token: "x".repeat(2049) }, { refresh_token: ["1//0g-list"] },
    { account: undefined }, { account: "" }, { account: "주소가 아닌 글" }, { account: "a b@example.com" }, { account: "agency@example" }, { account: "agency@@example.com" },
    { account: "sample-reader@sample-project.iam.gserviceaccount.com" }, { account: `${"a".repeat(65)}@example.com` },
    { account: "a@b.c" }, { account: `${"l".repeat(64)}@${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(58)}.com` }, { account: `u@${"a".repeat(64)}.com` }, { account: `u@example.${"t".repeat(25)}` }, { account: "u@-example.com" }, { account: "u@example.c0m" },
  ].map((over) => JSON.stringify(user(over)));
  for (const credentials of bad) {
    let calls = 0;
    const google = createSearchConsole({ credentials, fetchImpl: async () => { calls += 1; return reply(200, {}); } });
    assert.deepEqual([google.configured, google.account], [false, ""], credentials.slice(0, 80));
    const error = await caught(google.listSites());
    assert.equal(error.code, "not_configured");
    for (const secret of [USER_SECRET, USER_REFRESH]) assert.equal(inspect(error).includes(secret), false);
    assert.equal(calls, 0);
  }
});

test("구글 계정 연결: 저장해 둔 연결 값으로 토큰을 받는다. 받는 곳은 고정 주소이고, 넘기라는 답은 따라가지 않으며, 열쇠 서명은 보내지 않는다", async () => {
  const { google, calls } = fakeGoogle({ credentials: USER_KEY, sites: [{ siteUrl: SITE, permissionLevel: "siteOwner" }] });
  assert.deepEqual(await google.listSites(), [{ site: SITE, kind: "prefix", host: "www.example-a.co.kr", permission: "owner" }]);
  const [{ url, init }, api] = calls;
  assert.equal(url, TOKEN_URL); assert.equal(init.method, "POST"); assert.equal(init.redirect, "error"); assert.ok(init.signal instanceof AbortSignal);
  assert.equal(init.headers["content-type"], "application/x-www-form-urlencoded");
  assert.deepEqual(Object.fromEntries(new URLSearchParams(init.body)), {
    grant_type: "refresh_token", client_id: user().client_id, client_secret: USER_SECRET, refresh_token: USER_REFRESH,
  });
  // 연결 값은 토큰 주소로만 간다. 조회 요청에는 받은 토큰만 싣는다.
  assert.equal(api.url, `${API}/sites`); assert.match(api.init.headers.authorization, /^Bearer ya29\.sample-token-1-/);
  for (const secret of [USER_SECRET, USER_REFRESH]) assert.equal(JSON.stringify(api.init).includes(secret), false);
});

test("구글 계정 연결: 토큰을 다시 쓰는 규칙과 숫자 읽기는 서비스 계정과 같다", async () => {
  const { google, state, queries } = fakeGoogle({ credentials: USER_KEY });
  await Promise.all([google.listSites(), google.listSites(), google.listSites()]); assert.equal(state.tokens, 1);
  state.now = NOW + 55 * 60000 - 1; await google.listSites(); await google.listSites(); assert.equal(state.tokens, 1); // 만료 5분 전까지는 차례로 불러도 다시 받지 않는다
  state.now = NOW + 55 * 60000; await google.listSites(); assert.equal(state.tokens, 2);
  const daily = await google.queryDaily({ ...week, scope: "all" });
  assert.deepEqual([daily.finalThrough, daily.unsure, daily.rows.length, daily.rows.at(-1).day], [FINAL, false, 7, FINAL]);
  assert.equal(queries().every((query) => query.type === "web"), true);
});

test("구글 계정 연결: 구글이 연결을 거절하면(끊김·만료) auth_failed 이고, 오류에 연결 값과 구글이 보낸 글이 없다. 다음 호출은 다시 시도한다", async () => {
  const { google, state, fail } = fakeGoogle({ credentials: USER_KEY });
  const cases = [
    [400, { error: "invalid_grant", error_description: `Token has been expired or revoked. ${USER_REFRESH}` }, "auth_failed"],
    [401, { error: "invalid_client", error_description: `The OAuth client was not found. ${USER_SECRET}` }, "auth_failed"],
    [429, { error: "rate_limit" }, "quota"],
  ];
  for (const [status, body, code] of cases) {
    fail({ on: "token", give: () => reply(status, body) }, { on: "token", give: () => reply(status, body) }); // 429 는 한 번 더 묻는다
    const error = await caught(google.listSites());
    assert.equal(error.code, code);
    const shown = `${error.message}${inspect(error, { depth: 9, showHidden: true })}`;
    for (const secret of [USER_SECRET, USER_REFRESH, "expired or revoked", "was not found"]) assert.equal(shown.includes(secret), false, secret.slice(0, 12));
    state.queue.length = 0;
  }
  await google.listSites(); assert.equal(state.tokens, 1);
  // 토큰 주소가 다른 곳으로 넘기라고 답해도(redirect) 따라가지 않는다: fetch 가 던지는 오류는 network 로만 알린다.
  const thrown = createSearchConsole({ credentials: USER_KEY, fetchImpl: async () => { throw new TypeError(`redirect mode is set to error ${USER_REFRESH}`); } });
  const error = await caught(thrown.listSites());
  assert.equal(error.code, "network"); assert.equal(inspect(error, { depth: 9 }).includes(USER_REFRESH), false);
});

test("구글 계정 연결: 토큰 답에 토큰이 없으면 bad_response 이고 조회 요청은 보내지 않는다", async () => {
  for (const body of [{}, { access_token: "" }, { access_token: 7 }, { expires_in: 3600, scope: "https://www.googleapis.com/auth/webmasters.readonly" }]) {
    const { google, calls, fail } = fakeGoogle({ credentials: USER_KEY });
    fail({ on: "token", give: () => reply(200, body) });
    const error = await caught(google.listSites());
    assert.equal(error.code, "bad_response");
    assert.deepEqual(calls.map((call) => call.url), [TOKEN_URL], "토큰 주소 한 번뿐이다");
    await google.listSites(); // 다음에는 다시 받아 정상으로 돈다
    assert.equal(calls.at(-1).url, `${API}/sites`);
  }
});
