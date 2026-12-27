import assert from "node:assert/strict";
import test from "node:test";
import {
  LIMITS,
  OUR_SITE_LABEL,
  RECHECK_BUDGET_MS,
  SITE_VISIBILITY_BODY_MAX_BYTES,
  checkAddress,
  findGoogleSite,
  handleSiteVisibilityRequest,
  workHref,
} from "./site-visibility.mjs";
import { SAMPLE_NOW_MS, SAMPLE_TODAY, sampleClientId, sampleExpected, samplePropertyId, sampleSeed } from "../site-visibility/sample.mjs";
import { StoreError, UNIQUE_VIOLATION, createMemoryStore } from "../site-visibility/store.mjs";
import { CHECK_KEYS } from "../site-visibility/summary.mjs";

// '검색·AI 노출' 1단계: 총관리자 전용. 구글·홈페이지 점검은 가짜로 넣는다(실제 요청 없음).
const OWNER = Object.freeze({ role: "owner", ownerCode: "mml93-a01" });
const SECRET = "SERVICE-ACCOUNT-PRIVATE-KEY-VALUE";
const A = samplePropertyId("a");
const B = samplePropertyId("b");
const D = samplePropertyId("d");
const E = samplePropertyId("e");
const C_ID = samplePropertyId("c");

function request(method, body, { role, ownerCode, path = "/api/site-visibility", headers = {}, raw } = OWNER) {
  const all = new Headers(headers);
  if (role) all.set("x-mi-session-role", role);
  if (ownerCode) all.set("x-mi-owner-agency-code", ownerCode);
  if (body !== undefined && !all.has("content-type")) all.set("content-type", "application/json");
  return new Request(`https://insight.momentlabs.co.kr${path}`, { method, headers: all, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
}

const googleError = (code) => Object.assign(new Error(`구글이 보낸 글 ${code} ${SECRET}`), { name: "SearchConsoleError", code });

// 명세 4장 모양의 가짜 구글. final: 구글이 확정이라고 알린 마지막 날(그다음 날부터 '집계 중'). null 이면 답의 앞뒤가 안 맞아 모르는 경우.
function fakeGoogle({ sites = [], configured = true, listError = null, daily = {}, ai = {}, final = "2026-12-20", dailyError = null } = {}) {
  const calls = [];
  return {
    calls,
    configured,
    async listSites() {
      calls.push("listSites");
      if (listError) throw listError;
      return sites;
    },
    async queryDaily({ start, end, scope }) {
      calls.push(`daily:${scope}`);
      if (dailyError) throw dailyError;
      const googleToday = "2026-12-22";
      if (!final) return { rows: [], finalThrough: null, firstIncomplete: null, googleToday, unsure: true };
      const data = scope === "ai" ? ai : daily;
      const days = Object.keys(data).filter((day) => day <= final).sort();
      const rows = days.filter((day) => day >= start && day <= end).map((day) => ({ day, impressions: data[day], clicks: 0, ...(scope === "ai" ? {} : { position: 5 }) }));
      const firstIncomplete = new Date(Date.parse(`${final}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
      return { rows, finalThrough: days.at(-1) ?? final, firstIncomplete, googleToday, unsure: false };
    },
    async queryItems({ kind }) {
      calls.push(`items:${kind}`);
      return [];
    },
  };
}
const domainEntry = (host, permission = "restricted") => ({ site: `sc-domain:${host}`, kind: "domain", host, permission });
const prefixEntry = (host, path = "/", permission = "full") => ({ site: `https://${host}${path}`, kind: "prefix", host, permission });
const httpEntry = (host, path = "/", permission = "full") => ({ site: `http://${host}${path}`, kind: "prefix", host, permission });
const MINUTE = 61_000; // [다시 수집]·[다시 점검]은 60초 안에 이어 누르면 막힌다. 시험에서 이어 누를 때 이만큼 뒤로 민다.
// 시험 준비용: 작업 표를 쥐고 저장한 뒤 놓는다(수집·점검이 저장하는 방식 그대로).
async function held(store, id, work, nowMs = SAMPLE_NOW_MS - 3_600_000) {
  const token = await store.beginRun(id, 120, nowMs);
  try {
    return await work(token);
  } finally {
    await store.endRun(id, token);
  }
}
const okChecks = () => CHECK_KEYS.map((key) => ({ item_key: key, status: "ok", code: "", where_label: "", count: null, first_seen: SAMPLE_TODAY, last_seen: SAMPLE_TODAY }));

function harness(seed = sampleSeed(), extra = {}) {
  const store = createMemoryStore(seed);
  const deps = { store, nowMs: SAMPLE_NOW_MS, searchConsole: fakeGoogle(), checkHomepage: async () => ({ pages: [], findings: [] }), ...extra };
  const call = async (method, body, options = OWNER, override = {}) => {
    const response = await handleSiteVisibilityRequest(request(method, body, options), { supabaseAdmin: null }, { ...deps, ...override });
    const text = await response.text();
    return { status: response.status, text, body: text ? JSON.parse(text) : null };
  };
  const post = (body, override) => call("POST", body, OWNER, override);
  const rows = async (id) => (await store.loadSiteRows([id]))[id];
  return { store, call, post, rows, property: (id) => store.getProperty(id) };
}

test("로그인 없음 401 · 운영팀·광고주·다른 코드의 총관리자 403 (GET·POST 모두) — DB 를 부르지 않는다", async () => {
  const untouched = new Proxy({}, { get: (_target, name) => () => { throw new Error(`store.${String(name)} 을 불렀다`); } });
  for (const method of ["GET", "POST"]) {
    const body = method === "POST" ? { action: "erase", id: A, name: "예시 광고주 A" } : undefined;
    for (const [label, options, status, message] of [
      ["로그인 없음", {}, 401, "로그인이 필요합니다."],
      ["모르는 역할", { role: "guest" }, 401, "로그인이 필요합니다."],
      ["운영팀", { role: "team" }, 403, "총관리자 전용 기능입니다."],
      ["광고주", { role: "client" }, 403, "총관리자 전용 기능입니다."],
      ["코드가 다른 총관리자", { role: "owner", ownerCode: "mml93-a02" }, 403, "총관리자 전용 기능입니다."],
      ["코드가 없는 총관리자", { role: "owner" }, 403, "총관리자 전용 기능입니다."],
    ]) {
      const response = await handleSiteVisibilityRequest(request(method, body, options), {}, { store: untouched, nowMs: SAMPLE_NOW_MS });
      assert.equal(response.status, status, `${method} ${label}`);
      assert.deepEqual(await response.json(), { ok: false, message }, `${method} ${label}`);
    }
  }
  const { call } = harness();
  assert.equal((await call("GET", undefined, { ...OWNER, path: "/api/site-visibility/x" })).status, 404);
  assert.equal((await call("DELETE")).status, 405);
  assert.equal((await handleSiteVisibilityRequest(request("OPTIONS", undefined, {}), {}, {})).status, 204);
});

test("GET: 목업의 clients 와 같은 모양으로 6곳을 돌려준다(점검 글은 진짜 표에서)", async () => {
  const seed = sampleSeed();
  // 추가 창의 광고주 목록: 이용 중이고 아직 홈페이지가 없는 광고주만, 이름 가나다순
  seed.clients.push({ id: "00000002-0000-4000-8000-000000000093", name: "예시 광고주 하", status: "active" }, { id: "00000002-0000-4000-8000-000000000091", name: "예시 광고주 가", status: "active" },
    { id: "00000002-0000-4000-8000-000000000092", name: "예시 광고주 멈춤", status: "paused" }, { id: "00000002-0000-4000-8000-000000000094", name: "예시 광고주 보관", status: "archived" });
  const { call, post } = harness(seed);
  const { status, body } = await call("GET");
  assert.equal(status, 200);
  assert.deepEqual(Object.keys(body), ["ok", "today", "ais", "google", "stage", "advertisers", "sites", "aiBalance"]);
  assert.deepEqual([body.ok, body.today, body.google, body.stage], [true, SAMPLE_TODAY, { configured: true, account: "" }, { publicEnabled: false }]);
  assert.deepEqual(body.ais, ["챗GPT", "제미나이", "퍼플렉시티", "네이버 AI 브리핑"]);
  assert.deepEqual(body.advertisers, [{ id: "00000002-0000-4000-8000-000000000091", name: "예시 광고주 가" }, { id: "00000002-0000-4000-8000-000000000093", name: "예시 광고주 하" }],
    "홈페이지가 이미 있는 6곳과 멈춤·보관 상태는 빠진다");
  const expected = sampleExpected().clients;
  assert.equal(body.sites.length, 6);
  for (const [index, want] of expected.entries()) {
    const site = body.sites[index];
    assert.deepEqual(Object.keys(site), ["id", "clientId", "name", "site", "googleSite", "kind", "open", "paused", "tried", "state", "err", "run", "checkRun",
      "cur", "prev", "sum", "queries", "pages", "aipages", "checks", "excluded", "works", "questions", "logs", "auto"], want.id);
    assert.deepEqual([site.id, site.clientId], [samplePropertyId(want.id), sampleClientId(want.id)]);
    for (const key of ["name", "site", "kind", "open", "state", "err", "run", "checkRun", "sum", "queries", "pages", "aipages", "questions"]) {
      assert.deepEqual(site[key], want[key], `${want.id}.${key}`);
    }
    // 점검 글: 주입 없이 check-catalog.mjs 의 글이 목업과 글자까지 같아야 한다
    assert.deepEqual(site.checks, want.checks, `${want.id}.checks`);
  }
  assert.deepEqual(body.sites.map((site) => site.googleSite), ["sc-domain:example-a.co.kr", "sc-domain:example-b.co.kr", "https://example-c.co.kr/", "", "sc-domain:example-e.co.kr", "sc-domain:example-f.co.kr"]);
  // 홈페이지를 넣으면 그 광고주는 목록에서 빠지고, 기록을 지우면 다시 나온다
  const added = await post({ action: "add", clientId: "00000002-0000-4000-8000-000000000091", site: "example-ga.co.kr", consent: true });
  assert.deepEqual((await call("GET")).body.advertisers.map((row) => row.name), ["예시 광고주 하"]);
  await post({ action: "erase", id: added.body.site.id, name: "예시 광고주 가" });
  assert.deepEqual((await call("GET")).body.advertisers.map((row) => row.name), ["예시 광고주 가", "예시 광고주 하"]);
  // 이용 중이 아닌 광고주는 주소를 직접 보내도 넣지 않는다
  for (const id of ["00000002-0000-4000-8000-000000000092", "00000002-0000-4000-8000-000000000094"]) {
    assert.deepEqual((await post({ action: "add", clientId: id, site: "example-stop.co.kr", consent: true })).body, { ok: false, message: "광고주를 확인해 주세요." });
  }
  // 홈페이지가 하나도 없을 때
  const empty = await harness({}).call("GET");
  assert.deepEqual([empty.status, empty.body.sites, empty.body.advertisers], [200, [], []]);
});

test("구글 열쇠가 없거나 모양이 다르면 configured:false 이고, 응답에 열쇠가 실리지 않는다", async () => {
  const before = process.env.MI_GSC_SERVICE_ACCOUNT;
  try {
    for (const value of [undefined, SECRET]) {
      if (value === undefined) delete process.env.MI_GSC_SERVICE_ACCOUNT;
      else process.env.MI_GSC_SERVICE_ACCOUNT = value;
      const { call, post } = harness(sampleSeed(), { searchConsole: undefined }); // 주입 없이: 진짜 구글 모듈을 불러온다(요청은 나가지 않는다)
      const listed = await call("GET");
      assert.deepEqual([listed.status, listed.body.google], [200, { configured: false, account: "" }]);
      const connected = await post({ action: "connect", id: D });
      assert.deepEqual([connected.status, connected.body.ok, connected.body.result, connected.body.message], [200, true, "unconfigured", "구글 연결 설정 전입니다."]);
      assert.deepEqual([connected.body.site.state, connected.body.site.tried], ["perm", true]);
      assert.equal(`${listed.text}${connected.text}`.includes(SECRET), false);
    }
  } finally {
    if (before === undefined) delete process.env.MI_GSC_SERVICE_ACCOUNT;
    else process.env.MI_GSC_SERVICE_ACCOUNT = before;
  }
});

test("POST: JSON 만 받고 64KB 를 넘으면 413, 모르는 동작·없는 홈페이지는 거절", async () => {
  const { call, post } = harness();
  assert.equal((await call("POST", undefined, { ...OWNER, headers: { "content-type": "text/plain" }, raw: "action=pause" })).status, 415);
  assert.equal((await call("POST", undefined, { ...OWNER, headers: { "content-type": "application/json", "content-length": String(SITE_VISIBILITY_BODY_MAX_BYTES + 1) }, raw: "{}" })).status, 413);
  const huge = await post({ action: "pause", id: A, filler: "가".repeat(30000) }); // 한글 3만 자 = 9만 바이트
  assert.deepEqual([huge.status, huge.body], [413, { ok: false, message: "요청이 너무 큽니다." }]);
  assert.equal((await post({ action: "pause", id: A, filler: "x".repeat(60000) })).status, 200, "64KB 안쪽은 받는다");
  assert.equal(SITE_VISIBILITY_BODY_MAX_BYTES, 65536);
  for (const [label, options] of [["깨진 JSON", { raw: "{" }], ["배열", { raw: "[]" }], ["글자", { raw: "\"pause\"" }], ["동작 없음", { raw: "{\"id\":1}" }]]) {
    const bad = await call("POST", undefined, { ...OWNER, headers: { "content-type": "application/json" }, ...options });
    assert.deepEqual([bad.status, bad.body], [400, { ok: false, message: "요청 내용을 확인해 주세요." }], label);
  }
  assert.equal((await post({ action: "없는 동작", id: A })).status, 400);
  for (const id of [undefined, 7, "a", "00000001-0000-4000-8000-00000000ffff", `${A}'; drop table`]) {
    const missing = await post({ action: "pause", id });
    assert.deepEqual([missing.status, missing.body], [404, { ok: false, message: "홈페이지를 찾을 수 없습니다." }], String(id));
  }
});

test("주소 검사: 다른 광고주가 쓰는 주소(같은 도메인·www·하위 주소·뒤 경로)·네이버·내부 주소를 거절한다", () => {
  const others = [{ name: "예시 광고주 A", site: "example-a.co.kr" }, { name: "예시 광고주 B", site: "shop.example-b.co.kr/store" }];
  const taken = (name) => ({ error: `${name}에 이미 등록된 홈페이지입니다.` });
  for (const raw of ["example-a.co.kr", "EXAMPLE-A.co.kr", "www.example-a.co.kr", "https://example-a.co.kr/", "http://www.example-a.co.kr/care?x=1",
    "blog.example-a.co.kr", "example-a.co.kr:8443/shop", "example-a.co.kr."]) {
    assert.deepEqual(checkAddress(raw, others), taken("예시 광고주 A"), raw);
  }
  // 등록된 것이 하위 주소일 때는 윗 도메인도 같은 홈페이지로 본다
  for (const raw of ["example-b.co.kr", "www.example-b.co.kr/other", "shop.example-b.co.kr", "m.shop.example-b.co.kr"]) {
    assert.deepEqual(checkAddress(raw, others), taken("예시 광고주 B"), raw);
  }
  // 이름이 비슷할 뿐인 다른 도메인은 등록할 수 있다
  assert.deepEqual(checkAddress("my-example-a.co.kr", others), { site: "my-example-a.co.kr" });
  assert.deepEqual(checkAddress("example-a.co.kr.example.org", others), { site: "example-a.co.kr.example.org" });
  for (const raw of ["naver.com", "blog.naver.com/someone", "https://smartstore.naver.com/shop", "m.blog.naver.com"]) {
    assert.deepEqual(checkAddress(raw, others), { error: "네이버 계열 주소는 등록할 수 없습니다." }, raw);
  }
  for (const raw of ["localhost", "localhost:3000", "app.localhost", "127.0.0.1", "10.0.0.5/admin", "192.168.0.1", "2130706433", "0x7f.1", "[::1]", "http://[fe80::1]/"]) {
    assert.deepEqual(checkAddress(raw, others), { error: "숫자 IP와 localhost 같은 내부 주소는 등록할 수 없습니다." }, raw);
  }
  for (const raw of ["", "   ", null, 7, "example", "exa mple.co.kr", "user@example-c.co.kr", "example-c.co.kr\\x", "javascript:alert(1)", "ftp://example-c.co.kr",
    "file:///etc/passwd", "-bad.example", "bad-.example", "exa_mple.co.kr", `${"a".repeat(290)}.example-c.co.kr`, "a.b"]) {
    assert.deepEqual(checkAddress(raw, others), { error: "홈페이지 주소를 확인해 주세요." }, String(raw));
  }
  // 통과: 1단계는 홈페이지 첫 주소만 다룬다. 뒤에 붙은 경로·물음표·#·포트는 버리고 호스트만(소문자) 남긴다. www 는 적은 대로.
  for (const [raw, site] of [
    ["  https://WWW.Example-C.co.kr/Shop/?a=1#top ", "www.example-c.co.kr"],
    ["Example-C.co.kr/Shop/Item", "example-c.co.kr"],
    ["http://example-c.co.kr:8080/a?b=1", "example-c.co.kr"],
    ["example-c.co.kr./", "example-c.co.kr"],
    ["shop.example-c.co.kr/#/Cart", "shop.example-c.co.kr"],
    ["example-c.co.kr", "example-c.co.kr"],
  ]) assert.deepEqual(checkAddress(raw, others), { site }, raw);
  assert.equal(LIMITS.address, 300);
});

test("add: 광고주 홈페이지는 동의가 있어야 넣고, 우리 홈페이지는 동의 없이 넣는다", async () => {
  const seed = sampleSeed();
  seed.clients.push({ id: "00000002-0000-4000-8000-000000000099", name: "예시 광고주 G" });
  const { post, store } = harness(seed);
  const G = "00000002-0000-4000-8000-000000000099";
  const count = async () => (await store.listProperties()).length;
  for (const [label, body, status, message] of [
    ["동의 없음", { clientId: G, site: "example-g.co.kr" }, 400, "광고주 동의를 확인해 주세요."],
    ["동의가 참이 아님", { clientId: G, site: "example-g.co.kr", consent: "true" }, 400, "광고주 동의를 확인해 주세요."],
    ["없는 광고주", { clientId: "00000002-0000-4000-8000-000000000098", site: "example-g.co.kr", consent: true }, 400, "광고주를 확인해 주세요."],
    ["광고주 칸이 빠짐", { site: "example-g.co.kr" }, 400, "광고주를 확인해 주세요."],
    ["광고주를 고르지 않음", { clientId: "", site: "example-g.co.kr", consent: true }, 400, "광고주를 확인해 주세요."],
    ["이미 홈페이지가 있는 광고주", { clientId: sampleClientId("a"), site: "example-g.co.kr", consent: true }, 409, "이미 홈페이지를 등록한 광고주입니다."],
    ["다른 광고주의 주소", { clientId: G, site: "www.example-a.co.kr/care", consent: true }, 400, "예시 광고주 A에 이미 등록된 홈페이지입니다."],
    ["다른 광고주의 하위 주소", { clientId: null, site: "shop.example-b.co.kr" }, 400, "예시 광고주 B에 이미 등록된 홈페이지입니다."],
    ["네이버", { clientId: G, site: "smartstore.naver.com/example", consent: true }, 400, "네이버 계열 주소는 등록할 수 없습니다."],
    ["내부 주소", { clientId: null, site: "192.168.0.10" }, 400, "숫자 IP와 localhost 같은 내부 주소는 등록할 수 없습니다."],
    ["주소 없음", { clientId: null }, 400, "홈페이지 주소를 확인해 주세요."],
  ]) {
    const refused = await post({ action: "add", ...body });
    assert.deepEqual([refused.status, refused.body], [status, { ok: false, message }], label);
  }
  assert.equal(await count(), 6);

  const own = await post({ action: "add", clientId: null, site: "https://www.example-own.co.kr/" });
  assert.deepEqual([own.status, own.body.ok, own.body.message], [200, true, "홈페이지를 추가했습니다."]);
  assert.deepEqual([own.body.site.name, own.body.site.clientId, own.body.site.site, own.body.site.state, own.body.site.tried, own.body.site.open],
    [OUR_SITE_LABEL, null, "www.example-own.co.kr", "perm", false, false]);
  assert.deepEqual([own.body.site.sum.why, own.body.site.cur, own.body.site.checks], ["연결 전", [], { bad: [], unknown: [], ok: [] }]);
  const ownRow = await store.getProperty(own.body.site.id);
  assert.deepEqual([ownRow.consent_by, ownRow.consent_at, ownRow.label], [null, null, "우리 홈페이지"]);

  const added = await post({ action: "add", clientId: G, site: "Example-G.co.kr/Shop/Item?id=1#Top", consent: true }); // 경로가 붙어 와도 호스트만 저장한다
  assert.deepEqual([added.status, added.body.site.name, added.body.site.site, added.body.site.clientId], [200, "예시 광고주 G", "example-g.co.kr", G]);
  const row = await store.getProperty(added.body.site.id);
  assert.deepEqual([row.consent_by, row.consent_at, row.state, row.is_public], ["owner", new Date(SAMPLE_NOW_MS).toISOString(), "perm", false]);
  assert.equal(await count(), 8);
  // 방금 넣은 우리 홈페이지의 주소도 이제 다른 곳이 쓸 수 없다
  const again = await post({ action: "add", clientId: null, site: "example-own.co.kr" });
  assert.deepEqual([again.status, again.body.message], [400, "우리 홈페이지에 이미 등록된 홈페이지입니다."]);
});

test("address: 연결한 적 없는 '권한 필요' 홈페이지만 주소를 고친다", async () => {
  const { post, store } = harness();
  await store.updateProperty(D, { connect_tried: true });
  assert.deepEqual((await post({ action: "address", id: A, site: "example-new.co.kr" })).status, 409, "연결된 곳");
  const taken = await post({ action: "address", id: D, site: "www.example-a.co.kr" });
  assert.deepEqual([taken.status, taken.body.message], [400, "예시 광고주 A에 이미 등록된 홈페이지입니다."]);
  // 자기 주소의 www 는 자기 것이라 걸리지 않는다
  const www = await post({ action: "address", id: D, site: "www.example-d.co.kr" });
  assert.deepEqual([www.status, www.body.message, www.body.site.site, www.body.site.tried], [200, "주소를 고쳤습니다.", "www.example-d.co.kr", false]);
  const same = await post({ action: "address", id: D, site: "www.example-d.co.kr" });
  assert.deepEqual([same.status, same.body.site.site], [200, "www.example-d.co.kr"]);
  // 권한이 끊겨 '권한 필요'로 돌아간 곳은 쌓인 숫자가 있어 주소를 바꾸지 못한다
  await store.updateProperty(E, { state: "perm", error_code: "google_permission_denied" });
  const lost = await post({ action: "address", id: E, site: "example-new.co.kr" });
  assert.deepEqual([lost.status, (await store.getProperty(E)).site_host], [409, "example-e.co.kr"]);
});

test("구글 속성 고르기: 도메인 속성이 덮으면 ok, 첫 주소(/)의 접두어는 호스트가 같아야 ok, www 만 다르면 mismatch, 하위 경로 속성은 고르지 않는다", () => {
  const pick = (host, entries) => {
    const { result, entry } = findGoogleSite(host, entries);
    return [result, entry?.site ?? null];
  };
  assert.deepEqual(pick("example-d.co.kr", [domainEntry("example-d.co.kr")]), ["ok", "sc-domain:example-d.co.kr"]);
  assert.deepEqual(pick("www.example-d.co.kr", [domainEntry("example-d.co.kr")]), ["ok", "sc-domain:example-d.co.kr"]);
  assert.deepEqual(pick("shop.example-d.co.kr", [prefixEntry("www.example-d.co.kr"), domainEntry("example-d.co.kr")]), ["ok", "sc-domain:example-d.co.kr"]);
  assert.deepEqual(pick("example-d.co.kr", [prefixEntry("example-d.co.kr", "/blog/"), prefixEntry("example-d.co.kr")]), ["ok", "https://example-d.co.kr/"]);
  assert.deepEqual(pick("example-d.co.kr", [prefixEntry("www.example-d.co.kr")]), ["mismatch", "https://www.example-d.co.kr/"]);
  assert.deepEqual(pick("www.example-d.co.kr", [prefixEntry("example-d.co.kr")]), ["mismatch", "https://example-d.co.kr/"]);
  // 남의 도메인, 이름이 비슷한 도메인, 하위 주소만 등록된 접두어, 숫자를 볼 수 없는 권한은 '권한 없음'
  assert.deepEqual(pick("example-d.co.kr", [domainEntry("example-a.co.kr"), domainEntry("d.co.kr"), domainEntry("my-example-d.co.kr"),
    prefixEntry("shop.example-d.co.kr"), domainEntry("example-d.co.kr", "unverified"), prefixEntry("example-d.co.kr", "/", "unverified")]), ["perm", null]);
  assert.deepEqual(pick("example-d.co.kr", null), ["perm", null]);
  // 이미 연결해 쓰던 속성이 그대로 있으면 더 넓은 속성이 생겨도 바꾸지 않는다(숫자가 세는 범위가 달라지므로)
  const both = [domainEntry("example-d.co.kr"), prefixEntry("example-d.co.kr")];
  assert.equal(findGoogleSite("example-d.co.kr", both, "https://example-d.co.kr/").entry.site, "https://example-d.co.kr/");
  assert.equal(findGoogleSite("example-d.co.kr", both, "https://www.example-d.co.kr/").entry.site, "sc-domain:example-d.co.kr", "쓰던 속성이 없어졌으면 새로 고른다");
  assert.equal(findGoogleSite("example-d.co.kr", both, "sc-domain:example-a.co.kr").entry.site, "sc-domain:example-d.co.kr");
  assert.deepEqual(pick("example-d.co.kr", [null, {}, { site: 1, host: 2, kind: "domain" }]), ["perm", null]);

  // 1단계는 홈페이지 첫 주소만: 하위 경로 속성(https://host/a/)은 홈페이지 전체의 숫자가 아니라서 절대 고르지 않는다
  assert.deepEqual(pick("example-d.co.kr", [prefixEntry("example-d.co.kr", "/blog/")]), ["perm", null]);
  assert.deepEqual(pick("example-d.co.kr", [prefixEntry("example-d.co.kr", "/blog/"), httpEntry("example-d.co.kr", "/shop/")]), ["perm", null]);
  assert.deepEqual(pick("example-d.co.kr", [prefixEntry("www.example-d.co.kr", "/shop/")]), ["perm", null], "www 만 다른 하위 경로 속성도 '주소 다름'으로 권하지 않는다");
  assert.deepEqual(pick("example-d.co.kr", [prefixEntry("example-d.co.kr", "/blog/"), prefixEntry("www.example-d.co.kr")]), ["mismatch", "https://www.example-d.co.kr/"]);
  // 쓰던 속성이 하위 경로 속성이었어도 그것을 이어 쓰지 않는다
  assert.equal(findGoogleSite("example-d.co.kr", [prefixEntry("example-d.co.kr", "/blog/"), prefixEntry("example-d.co.kr")], "https://example-d.co.kr/blog/").entry.site, "https://example-d.co.kr/");
  assert.deepEqual(findGoogleSite("example-d.co.kr", [prefixEntry("example-d.co.kr", "/blog/")], "https://example-d.co.kr/blog/"), { result: "perm", entry: null });
  // 고르는 순서: 도메인 → https 접두어 → http 접두어 (목록에 적힌 순서와 상관없다)
  const three = [httpEntry("example-d.co.kr"), prefixEntry("example-d.co.kr"), domainEntry("example-d.co.kr")];
  assert.deepEqual(pick("example-d.co.kr", three), ["ok", "sc-domain:example-d.co.kr"]);
  assert.deepEqual(pick("example-d.co.kr", three.slice(0, 2)), ["ok", "https://example-d.co.kr/"]);
  assert.deepEqual(pick("example-d.co.kr", three.slice(0, 1)), ["ok", "http://example-d.co.kr/"]);
  assert.deepEqual(pick("www.example-d.co.kr", [httpEntry("www.example-d.co.kr"), prefixEntry("www.example-d.co.kr")]), ["ok", "https://www.example-d.co.kr/"]);
  assert.deepEqual(pick("example-d.co.kr", [httpEntry("www.example-d.co.kr")]), ["mismatch", "http://www.example-d.co.kr/"]);
  assert.deepEqual(pick("example-d.co.kr", [httpEntry("www.example-d.co.kr"), prefixEntry("www.example-d.co.kr")]), ["mismatch", "https://www.example-d.co.kr/"]);
  assert.equal(findGoogleSite("example-d.co.kr", three, "http://example-d.co.kr/").entry.site, "http://example-d.co.kr/", "쓰던 http 속성이 그대로 있으면 이어 쓴다");
  // 주소와 호스트가 서로 안 맞는 줄은 믿지 않는다
  assert.deepEqual(pick("example-d.co.kr", [{ site: "https://example-a.co.kr/", kind: "prefix", host: "example-d.co.kr", permission: "full" },
    { site: "sc-domain:example-a.co.kr", kind: "domain", host: "example-d.co.kr", permission: "full" }, { site: "ftp://example-d.co.kr/", kind: "prefix", host: "example-d.co.kr", permission: "full" }]), ["perm", null]);
});

test("connect: 권한 없음 → 주소 다름 → 구글 주소로 바꾸기(match) → 첫 수집까지", async () => {
  const { post, store, rows } = harness();
  const none = await post({ action: "connect", id: D }, { searchConsole: fakeGoogle({ sites: [domainEntry("example-a.co.kr"), domainEntry("example-d.co.kr", "unverified")] }) });
  assert.deepEqual([none.status, none.body.ok, none.body.result, none.body.message], [200, true, "perm", "아직 구글 권한이 없습니다"]);
  assert.deepEqual([none.body.site.state, none.body.site.tried, none.body.site.googleSite], ["perm", true, ""]);

  const www = fakeGoogle({ sites: [prefixEntry("www.example-d.co.kr")], daily: { "2026-12-19": 40, "2026-12-20": 60 } });
  const differs = await post({ action: "connect", id: D }, { searchConsole: www });
  assert.deepEqual([differs.body.result, differs.body.googleSite, differs.body.site.state, differs.body.site.site], ["mismatch", "www.example-d.co.kr", "perm", "example-d.co.kr"]);
  assert.deepEqual(www.calls, ["listSites"], "주소가 다르면 숫자를 읽지 않는다");
  assert.equal((await store.getProperty(D)).google_site, null);

  // 연결·첫 수집에는 홈페이지 점검을 붙이지 않는다(점검은 따로 누르거나 정기 실행이 한다)
  const noCheck = async () => { throw new Error("연결하면서 점검을 불렀다"); };
  const matched = await post({ action: "match", id: D }, { searchConsole: www, checkHomepage: noCheck });
  assert.deepEqual([matched.status, matched.body.result, matched.body.message], [200, "ok", "연결했습니다."]);
  assert.deepEqual([matched.body.site.site, matched.body.site.googleSite, matched.body.site.kind, matched.body.site.state, matched.body.site.run],
    ["www.example-d.co.kr", "https://www.example-d.co.kr/", "주소 하나", "new", "오늘 09:00"]);
  assert.deepEqual([matched.body.site.sum.cur.imp, matched.body.site.sum.cur.days, matched.body.site.sum.why], [100, 2, "12월 19일부터 모으는 중 · 비교는 2월 12일 자료부터"]);
  assert.deepEqual(www.calls.slice(1), ["listSites", "daily:all", "daily:ai", "items:query", "items:page", "items:ai_page"]);
  assert.equal((await rows(D)).daily.length, 2);
  // 연결된 곳은 구글 주소로 바꾸기를 다시 할 수 없다
  assert.equal((await post({ action: "match", id: D }, { searchConsole: www })).status, 409);
});

test("connect: 도메인 속성이면 바로 연결하고, 구글이 답하지 않으면 고정 문구만 돌려준다", async () => {
  const { post, store } = harness();
  const google = fakeGoogle({ sites: [domainEntry("example-d.co.kr")], final: null });
  const ok = await post({ action: "connect", id: D }, { searchConsole: google });
  assert.deepEqual([ok.body.result, ok.body.message, ok.body.site.kind, ok.body.site.state, ok.body.site.sum.why], ["ok", "연결했습니다. 구글에 확정된 숫자가 아직 없습니다.", "도메인 전체", "new", "구글 자료 없음"]);
  // 목록은 받았는데 숫자를 읽다가 실패: 연결은 됐고 상태는 오류
  await store.updateProperty(D, { state: "perm", google_site: null, google_kind: null });
  const half = await post({ action: "connect", id: D }, { searchConsole: fakeGoogle({ sites: [domainEntry("example-d.co.kr")], dailyError: googleError("timeout") }) });
  assert.deepEqual([half.body.result, half.body.message, half.body.site.state, half.body.site.err], ["ok", "연결했습니다. 첫 수집은 하지 못했습니다.", "error", "구글 응답 없음 · 12월 23일부터"]);
  // 목록에는 있는데 숫자를 볼 권한이 없음
  const denied = await post({ action: "connect", id: D }, { searchConsole: fakeGoogle({ sites: [domainEntry("example-d.co.kr", "unknown")], dailyError: googleError("permission_denied") }) });
  assert.deepEqual([denied.body.result, denied.body.site.state, denied.body.site.err], ["perm", "perm", "구글 권한 없음 · 12월 23일부터"]);
  // 목록을 받지 못함: 구글이 잠깐 답하지 않은 것은 상태를 바꾸지 않는다. 열쇠가 거절된 것은 수집과 같은 길('구글 연결 설정 전')로 적는다.
  for (const [code, result, message, state, err] of [["timeout", "error", "구글 응답 없음", "ok", ""], ["quota", "error", "구글 응답 없음", "ok", ""], ["permission_denied", "error", "구글 권한 없음", "ok", ""],
    ["auth_failed", "unconfigured", "구글 연결 설정 전입니다.", "error", "구글 연결 설정 전 · 12월 23일부터"], ["not_configured", "unconfigured", "구글 연결 설정 전입니다.", "error", "구글 연결 설정 전 · 12월 23일부터"]]) {
    const google = fakeGoogle({ listError: googleError(code) });
    const failed = await post({ action: "connect", id: B }, { searchConsole: google });
    assert.deepEqual([failed.status, failed.body.ok, failed.body.result, failed.body.message, failed.body.site.state, failed.body.site.err], [200, true, result, message, state, err], code);
    assert.deepEqual(google.calls, ["listSites"], code);
    assert.equal(failed.text.includes(SECRET) || failed.text.includes("구글이 보낸 글"), false, code);
  }
  assert.deepEqual([(await store.getProperty(B)).error_code, (await store.getProperty(B)).final_through], ["google_unconfigured", "2026-12-20"]);
  await store.updateProperty(B, { paused: true });
  assert.equal((await post({ action: "connect", id: B })).status, 409);
});

test("응답에 열쇠·구글 원문·DB 가 준 글이 없다", async () => {
  const { post, call, store } = harness();
  // 구글 모듈이 예상 밖 오류를 던져도 고정 문구만. 수집이 돌다가 난 오류는 '수집 못 함'으로 답한다(기록·상태는 그대로).
  const thrown = await post({ action: "recollect", id: A }, { searchConsole: { configured: true, queryDaily: async () => { throw new Error(`Bearer ya29.${SECRET} https://www.googleapis.com/webmasters`); } } });
  assert.deepEqual([thrown.status, thrown.body.ok, thrown.body.collected, thrown.body.message, thrown.body.site.state], [200, true, false, "수집 못 함 · 12월 20일까지의 기록을 유지합니다.", "ok"]);
  assert.equal(thrown.text.includes(SECRET) || thrown.text.includes("googleapis") || thrown.text.includes("Bearer"), false);
  // 수집을 시작도 못 한 오류(작업 표를 쥐는 DB 호출이 실패)는 일반 실패 문구다. 시도한 시각도 적히지 않는다.
  const stuck = new Proxy(store, { get: (target, name) => (name === "beginRun" ? async () => { throw new StoreError("57014"); } : target[name]) });
  for (const action of ["recollect", "recheck"]) {
    const unstarted = await post({ action, id: B }, { store: stuck });
    assert.deepEqual([unstarted.status, unstarted.body], [500, { ok: false, message: "처리하지 못했습니다. 잠시 뒤 다시 시도해 주세요." }], action);
  }
  assert.deepEqual([(await store.getProperty(B)).collect_tried_at, (await store.getProperty(B)).check_tried_at], ["2026-12-23T06:11:00+09:00", "2026-12-23T06:21:00+09:00"]);
  const denied = await post({ action: "recollect", id: A }, { searchConsole: fakeGoogle({ dailyError: googleError("permission_denied") }) });
  assert.equal(denied.text.includes(SECRET) || denied.text.includes("구글이 보낸 글"), false);
  assert.equal(JSON.stringify(await store.getProperty(A)).includes(SECRET), false);
  // DB 오류(표가 없는 경우는 맨 아래 '준비 전' 시험에서 따로 본다)
  const broken = new Proxy(store, { get: (target, name) => (name === "listProperties" ? async () => { throw new StoreError("08006"); } : target[name]) });
  const failed = await call("GET", undefined, OWNER, { store: broken });
  assert.deepEqual([failed.status, failed.body], [500, { ok: false, message: "처리하지 못했습니다. 잠시 뒤 다시 시도해 주세요." }]);
  const racing = new Proxy(store, { get: (target, name) => (name === "insertProperty" ? async () => { throw new StoreError(UNIQUE_VIOLATION); } : target[name]) });
  const duplicate = await post({ action: "add", clientId: null, site: "example-own.co.kr" }, { store: racing });
  assert.deepEqual([duplicate.status, duplicate.body], [409, { ok: false, message: "이미 등록된 홈페이지입니다." }]);
});

test("recollect: 새로 확정된 날 수를 알리고, 실패하면 기록을 그대로 둔 채 어디까지 있는지 알린다", async () => {
  const { post, store, rows } = harness();
  const before = (await rows(A)).daily.length;
  // 구글은 다시 읽는 구간(지난 확정일에서 거슬러 7일째부터)의 줄을 그대로 다시 준다 — 받아 둔 줄로 가짜 답을 만든다
  const stored = async (scope) => Object.fromEntries((await rows(A)).daily.filter((row) => row.scope === scope).map((row) => [row.day, row.impressions]));
  const answer = { final: "2026-12-21", daily: { ...(await stored("all")), "2026-12-21": 50 }, ai: await stored("ai") };
  const fresh = await post({ action: "recollect", id: A }, { searchConsole: fakeGoogle(answer) });
  assert.deepEqual([fresh.status, fresh.body.ok, fresh.body.collected, fresh.body.message], [200, true, true, "새로 확정된 숫자 1일치를 가져왔습니다."]);
  assert.deepEqual([fresh.body.site.cur.at(-1), fresh.body.site.run], [{ d: "2026-12-21", imp: 50, clk: 0, ai: 0, aic: 0, pos: 5 }, "오늘 09:00"]);
  assert.equal((await rows(A)).daily.length, before + 1);
  // 60초 안에 이어 누르면 구글에 묻지 않는다
  const tooSoon = fakeGoogle(answer);
  for (const gap of [0, 59_999]) {
    const blocked = await post({ action: "recollect", id: A }, { searchConsole: tooSoon, nowMs: SAMPLE_NOW_MS + gap });
    assert.deepEqual([blocked.status, blocked.body], [409, { ok: false, message: "방금 수집했습니다. 1분 뒤 다시 눌러 주세요." }], `${gap}ms 뒤`);
  }
  assert.deepEqual(tooSoon.calls, []);
  const nothing = await post({ action: "recollect", id: A }, { searchConsole: fakeGoogle(answer), nowMs: SAMPLE_NOW_MS + 60_000 });
  assert.deepEqual([nothing.status, nothing.body.message, (await rows(A)).daily.length], [200, "새로 확정된 숫자가 없습니다.", before + 1]);
  // 정기 실행이 방금 시도한 곳도 같다(실패한 시도여도 시도한 시각으로 막는다)
  await store.updateProperty(B, { collect_tried_at: new Date(SAMPLE_NOW_MS - 30_000).toISOString() });
  assert.equal((await post({ action: "recollect", id: B }, { searchConsole: tooSoon })).status, 409);
  assert.deepEqual(tooSoon.calls, []);
  // 멈춰 있던 곳이 또 실패: 12-15 까지의 기록은 그대로
  const kept = (await rows(E)).daily.length;
  const failed = await post({ action: "recollect", id: E }, { searchConsole: fakeGoogle({ dailyError: googleError("network") }) });
  assert.deepEqual([failed.status, failed.body.ok, failed.body.collected, failed.body.message], [200, true, false, "수집 못 함 · 12월 15일까지의 기록을 유지합니다."]);
  assert.deepEqual([failed.body.site.state, failed.body.site.err, failed.body.site.sum.miss, (await rows(E)).daily.length], ["error", "구글 응답 없음 · 12월 19일부터", 5, kept]);
  assert.deepEqual((await post({ action: "recollect", id: D })).body, { ok: false, message: "먼저 구글 연결을 확인해 주세요." });
  await store.updateProperty(A, { paused: true });
  assert.deepEqual((await post({ action: "recollect", id: A })).body, { ok: false, message: "수집을 멈춘 홈페이지입니다." });
});

test("pause · resume · 연결 전 공개 거절 · publish/hide 는 1단계에서 409", async () => {
  const { post, store } = harness();
  const paused = await post({ action: "pause", id: A });
  assert.deepEqual([paused.status, paused.body.message, paused.body.site.paused, (await store.getProperty(A)).paused], [200, "수집을 멈췄습니다. 기록은 남아 있습니다.", true, true]);
  assert.equal(paused.body.site.sum.cur.imp, 1240, "기록은 그대로 보인다");
  const resumed = await post({ action: "resume", id: A });
  assert.deepEqual([resumed.body.message, resumed.body.site.paused], ["다시 연결했습니다. 빠진 날은 다시 채웁니다.", false]);
  // 연결 전인 곳은 공개할 수 없다(2단계에서도 지킬 규칙)
  assert.deepEqual(await post({ action: "publish", id: D }).then((result) => [result.status, result.body]), [409, { ok: false, message: "연결된 뒤에 공개할 수 있습니다." }]);
  for (const [action, id] of [["publish", A], ["hide", A], ["hide", B], ["hide", D]]) {
    const refused = await post({ action, id });
    assert.deepEqual([refused.status, refused.body], [409, { ok: false, message: "2단계에서 엽니다." }], `${action} ${id}`);
  }
  assert.deepEqual([(await store.getProperty(A)).is_public, (await store.getProperty(B)).is_public, (await store.getProperty(D)).is_public], [false, true, false], "공개 값은 바뀌지 않는다");
});

test("erase: 이름을 그대로 적었을 때만 홈페이지와 딸린 기록을 지운다", async () => {
  const { post, store, rows } = harness();
  for (const name of [undefined, "", "예시 광고주 B", "예시 광고주 A ", "예시 광고주 a", ["예시 광고주 A"]]) {
    const refused = await post({ action: "erase", id: A, name });
    assert.deepEqual([refused.status, refused.body], [400, { ok: false, message: "이름을 그대로 입력해 주세요." }], String(name));
  }
  assert.equal((await rows(A)).logs.length, 80);
  const erased = await post({ action: "erase", id: A, name: "예시 광고주 A" });
  assert.deepEqual([erased.status, erased.body], [200, { ok: true, erased: true, message: "기록을 지웠습니다." }]);
  assert.equal(await store.getProperty(A), null);
  assert.deepEqual(await rows(A), { daily: [], items: [], checks: [], changes: [], questions: [], logs: [] });
  assert.equal((await store.listProperties()).length, 5);
  assert.equal((await rows(B)).logs.length, 80, "다른 홈페이지의 기록은 그대로");
  assert.equal((await post({ action: "erase", id: A, name: "예시 광고주 A" })).status, 404);
  // 우리 홈페이지는 '우리 홈페이지'를 적어야 지운다
  const own = (await post({ action: "add", clientId: null, site: "example-own.co.kr" })).body.site;
  assert.equal((await post({ action: "erase", id: own.id, name: "example-own.co.kr" })).status, 400);
  assert.equal((await post({ action: "erase", id: own.id, name: OUR_SITE_LABEL })).body.erased, true);
});

test("확인 주소: 그 홈페이지 안쪽(같은 도메인·www·하위 도메인)만 받는다", () => {
  const site = "example-a.co.kr";
  for (const [raw, href] of [
    ["example-a.co.kr/care", "https://example-a.co.kr/care"], ["https://www.example-a.co.kr/faq?x=1#top", "https://www.example-a.co.kr/faq?x=1#top"],
    ["http://example-a.co.kr", "http://example-a.co.kr/"], ["shop.example-a.co.kr/item/3", "https://shop.example-a.co.kr/item/3"],
    ["EXAMPLE-A.co.kr:8443/x", "https://example-a.co.kr:8443/x"], ["example-a.co.kr.", "https://example-a.co.kr./"], // 끝의 점은 같은 주소다
  ]) assert.equal(workHref(site, raw), href, raw);
  for (const raw of [
    "example-b.co.kr/care", "https://example-a.co.kr.evil.example/care", "evil-example-a.co.kr", "notexample-a.co.kr/care", "example-a.co.kr.example.org", // 다른 도메인·비슷한 도메인
    "javascript:alert(1)", "javascript://example-a.co.kr/%0aalert(1)", "data:text/html,example-a.co.kr", "ftp://example-a.co.kr/x", "//example-a.co.kr/x",
    "user@example-a.co.kr", "https://example-a.co.kr@evil.example/", "https://evil.example/@example-a.co.kr/../", "example-a.co.kr:pass@evil.example",
    "example-a.co.kr /care", "example-a.co.kr\\care", "example-a.co.kr\n/care", "/care", "care", "", "   ", null, 7,
  ]) assert.equal(workHref(site, raw), "", String(raw));
  assert.equal(workHref("example-a.co.kr.", "example-a.co.kr./care"), "https://example-a.co.kr./care");
  // 등록한 주소에 www·경로가 붙어 있어도 같은 도메인으로 본다
  assert.equal(workHref("www.example-a.co.kr/shop", "example-a.co.kr/care"), "https://example-a.co.kr/care");
});

test("work-save: 끝낸 일은 오늘까지만, 날짜가 지나도 저절로 끝나지 않는다, 예정일 되살리기, 확인 주소 검사", async () => {
  const { post, rows } = harness();
  const works = async () => (await rows(A)).changes;
  const save = (work) => post({ action: "work-save", id: A, work });
  const find = (site, title) => site.works.find((work) => work.t === title);

  const added = await save({ d: SAMPLE_TODAY, t: "  상세 페이지\n고침  ", url: " example-a.co.kr/care ", pub: false, done: true });
  assert.deepEqual([added.status, added.body.message], [200, "작업을 추가했습니다."]);
  assert.equal((await works()).length, 6);
  const mine = find(added.body.site, "상세 페이지 고침");
  assert.deepEqual({ ...mine, id: "" }, { id: "", d: SAMPLE_TODAY, t: "상세 페이지 고침", pub: false, done: true, url: "example-a.co.kr/care" });

  // 내일 날짜는 '끝낸 일'로 보내도 예정으로 저장된다. pub 을 보내지 않으면 보이기(true).
  const future = find((await save({ d: "2026-12-30", t: "예정 작업", done: true })).body.site, "예정 작업");
  assert.deepEqual([future.done, future.pub, future.url, Object.hasOwn(future, "scheduled")], [false, true, "", false]);

  // 날짜 지난 미완료 작업: 날짜가 지났어도 끝낸 일이 아니다(목업 b 의 12-21 '제품 사진 교체'와 같은 경우)
  const overdue = find((await save({ d: "2026-12-10", t: "밀린 작업", done: false })).body.site, "밀린 작업");
  assert.deepEqual([overdue.d, overdue.done], ["2026-12-10", false]);
  const edited = find((await save({ id: overdue.id, d: "2026-12-10", t: "밀린 작업 고침", url: "", pub: true, done: false })).body.site, "밀린 작업 고침");
  assert.deepEqual([edited.id, edited.d, edited.done], [overdue.id, "2026-12-10", false]);
  assert.equal((await works()).length, 8, "고치면 줄이 늘지 않는다");

  // 완료하기: 예정일(12-30) 전에 오늘 끝냄 → 원래 예정일을 기억한다
  const done = find((await save({ id: future.id, d: SAMPLE_TODAY, t: "예정 작업", url: "", pub: true, done: true })).body.site, "예정 작업");
  assert.deepEqual([done.d, done.done, done.scheduled], [SAMPLE_TODAY, true, "2026-12-30"]);
  // 끝낸 채로 다른 칸만 고치면 예정일 기억은 남는다
  const renamed = find((await save({ id: future.id, d: SAMPLE_TODAY, t: "예정 작업 2", url: "", pub: true, done: true })).body.site, "예정 작업 2");
  assert.deepEqual([renamed.done, renamed.scheduled], [true, "2026-12-30"]);
  // 되돌리기: 날짜를 건드리지 않고 '끝낸 일'을 끄면 원래 예정일로 돌아간다
  const reverted = find((await save({ id: future.id, d: SAMPLE_TODAY, t: "예정 작업 2", url: "", pub: true, done: false })).body.site, "예정 작업 2");
  assert.deepEqual([reverted.d, reverted.done, Object.hasOwn(reverted, "scheduled")], ["2026-12-30", false, false]);
  // 직접 바꾼 날짜가 우선이다: 끝낸 뒤 날짜를 고치면 예정일 기억을 버린다
  await save({ id: future.id, d: SAMPLE_TODAY, t: "예정 작업 2", url: "", pub: true, done: true });
  const moved = find((await save({ id: future.id, d: "2026-12-22", t: "예정 작업 2", url: "", pub: true, done: true })).body.site, "예정 작업 2");
  assert.deepEqual([moved.d, moved.done, Object.hasOwn(moved, "scheduled")], ["2026-12-22", true, false]);
  const undone = find((await save({ id: future.id, d: "2026-12-22", t: "예정 작업 2", url: "", pub: true, done: false })).body.site, "예정 작업 2");
  assert.deepEqual([undone.d, undone.done], ["2026-12-22", false], "기억한 예정일이 없으면 날짜는 그대로");

  const count = (await works()).length;
  for (const [label, work, status, message] of [
    ["다른 도메인", { d: SAMPLE_TODAY, t: "작업", url: "example-b.co.kr/care" }, 400, "홈페이지 주소를 확인해 주세요."],
    ["비슷한 도메인", { d: SAMPLE_TODAY, t: "작업", url: "https://example-a.co.kr.evil.example/" }, 400, "홈페이지 주소를 확인해 주세요."],
    ["앞에 붙인 도메인", { d: SAMPLE_TODAY, t: "작업", url: "evil-example-a.co.kr" }, 400, "홈페이지 주소를 확인해 주세요."],
    ["javascript:", { d: SAMPLE_TODAY, t: "작업", url: "javascript:alert(1)" }, 400, "홈페이지 주소를 확인해 주세요."],
    ["@ 든 주소", { d: SAMPLE_TODAY, t: "작업", url: "https://example-a.co.kr@evil.example/" }, 400, "홈페이지 주소를 확인해 주세요."],
    ["글자가 아닌 주소", { d: SAMPLE_TODAY, t: "작업", url: 7 }, 400, "홈페이지 주소를 확인해 주세요."],
    ["너무 긴 주소", { d: SAMPLE_TODAY, t: "작업", url: `example-a.co.kr/${"a".repeat(300)}` }, 400, "홈페이지 주소를 확인해 주세요."],
    ["내용 없음", { d: SAMPLE_TODAY, t: "   " }, 400, "작업 내용을 입력해 주세요."],
    ["내용 61자", { d: SAMPLE_TODAY, t: "가".repeat(61) }, 400, "작업 내용은 60자까지 입력할 수 있습니다."],
    ["없는 날짜", { d: "2026-02-30", t: "작업" }, 400, "날짜를 확인해 주세요."],
    ["날짜 모양", { d: "12/23", t: "작업" }, 400, "날짜를 확인해 주세요."],
    ["작업 없음", undefined, 400, "요청 내용을 확인해 주세요."],
    ["없는 작업", { id: "00000004-0000-4000-8000-00000000ffff", d: SAMPLE_TODAY, t: "작업" }, 404, "작업을 찾을 수 없습니다."],
    ["다른 홈페이지의 작업", { id: (await rows(B)).changes[0].id, d: SAMPLE_TODAY, t: "작업" }, 404, "작업을 찾을 수 없습니다."],
  ]) {
    const refused = await save(work);
    assert.deepEqual([refused.status, refused.body], [status, { ok: false, message }], label);
  }
  assert.equal((await works()).length, count);
  assert.equal((await rows(B)).changes[0].title, "제품 비교표 추가");
  assert.equal((await save({ d: SAMPLE_TODAY, t: "가".repeat(60), url: "https://www.example-a.co.kr/faq" })).status, 200);

  // 지우기: 그 홈페이지의 작업만
  assert.equal((await post({ action: "work-delete", id: B, workId: future.id })).status, 404);
  const removed = await post({ action: "work-delete", id: A, workId: future.id });
  assert.deepEqual([removed.status, removed.body.message, removed.body.site.works.some((work) => work.id === future.id)], [200, "작업을 지웠습니다.", false]);
  assert.equal((await post({ action: "work-delete", id: A, workId: future.id })).status, 404);
});

test("questions-save: 5개·80자·중복 금지, 질문을 빼도 지난 기록은 남는다", async () => {
  const { post, rows } = harness();
  const saved = await post({ action: "questions-save", id: A, questions: ["  새 질문  하나 ", "", "새 질문 둘"] });
  assert.deepEqual([saved.status, saved.body.message, saved.body.site.questions], [200, "질문을 저장했습니다.", ["새 질문 하나", "새 질문 둘"]]);
  assert.deepEqual([saved.body.site.logs.length, saved.body.site.sum.ask["챗GPT"]], [80, { total: 20, name: 6, cite: 3 }]);
  for (const [label, questions, message] of [
    ["6개", ["1", "2", "3", "4", "5", "6"], "질문은 5개까지 넣을 수 있습니다."],
    ["81자", ["가".repeat(81)], "질문은 80자까지 입력할 수 있습니다."],
    ["같은 질문", ["같은 질문", " 같은  질문 "], "같은 질문은 한 번만 넣어 주세요."],
    ["목록이 아님", "질문", "질문은 5개까지 넣을 수 있습니다."],
    ["글자가 아님", [1], "요청 내용을 확인해 주세요."],
  ]) {
    const refused = await post({ action: "questions-save", id: A, questions });
    assert.deepEqual([refused.status, refused.body], [400, { ok: false, message }], label);
  }
  assert.equal((await rows(A)).questions.length, 2);
  const cleared = await post({ action: "questions-save", id: A, questions: [] });
  assert.deepEqual([cleared.body.message, cleared.body.site.questions, cleared.body.site.logs.length], ["질문을 뺐습니다. 지난 기록은 남아 있습니다.", [], 80]);
  assert.deepEqual((await post({ action: "questions-save", id: A, questions: ["", " "] })).body, { ok: false, message: "먼저 질문을 넣어 주세요." });
  assert.equal((await post({ action: "questions-save", id: A, questions: ["가".repeat(80), "2", "3", "4", "5"] })).status, 200);
});

test("logs-save: 같은 날·AI·질문은 덮어쓰고, 묻지 않은 질문은 횟수에 들어가지 않는다", async () => {
  const { post, rows } = harness();
  const [q1, q2, q3] = ["맞춤 원목 식탁 잘하는 곳", "6인용 식탁 크기 추천", "원목 식탁 관리 방법"];
  const ask = (site) => site.sum.ask["챗GPT"];
  const first = await post({ action: "logs-save", id: A, date: SAMPLE_TODAY, entries: [
    { ai: "챗GPT", q: q1, name: 1, cite: 1, url: " /care " },
    { ai: "챗GPT", q: q2, name: 0, cite: 0, url: "/적었지만 출처가 아님" },
    { ai: "챗GPT", q: q3, name: null }, // 안 물음
    { ai: "챗GPT", q: "맞춤 가구 주문할 때 볼 것" }, // 안 물음(칸이 없음)
    { ai: "제미나이", q: q1, name: true },
  ] });
  assert.deepEqual([first.status, first.body.saved, first.body.removed, first.body.message], [200, 3, 0, "12.23 챗GPT 2개, 제미나이 1개를 저장했습니다."]);
  assert.deepEqual(ask(first.body.site), { total: 22, name: 7, cite: 4 }, "20 + 물어본 2개. 안 물은 2개는 세지 않는다");
  assert.deepEqual([first.body.site.sum.ask["제미나이"].total, first.body.site.sum.lastAsk, first.body.site.logs.length], [21, SAMPLE_TODAY, 83]);
  const today = (site) => site.logs.filter((log) => log.date === SAMPLE_TODAY).map(({ id, ...log }) => log);
  assert.deepEqual(today(first.body.site), [
    { date: SAMPLE_TODAY, ai: "챗GPT", q: q1, name: 1, cite: 1, url: "/care" },
    { date: SAMPLE_TODAY, ai: "챗GPT", q: q2, name: 0, cite: 0, url: "" },
    { date: SAMPLE_TODAY, ai: "제미나이", q: q1, name: 1, cite: 0, url: "" },
  ]);
  assert.equal((await rows(A)).logs.filter((row) => row.asked_on === SAMPLE_TODAY).every((row) => row.method === "manual"), true);

  // 다시 저장: 줄이 늘지 않고 값만 바뀐다. 안 물음으로 바꾼 것은 removed 로 지운다.
  const again = await post({ action: "logs-save", id: A, date: SAMPLE_TODAY,
    entries: [{ ai: "chatgpt", q: q1, name: 0, cite: 0 }, { ai: "챗GPT", q: q1, name: 1, cite: false }],
    removed: [{ ai: "챗GPT", q: q2 }, { ai: "챗GPT", q: q3 }, { ai: "챗GPT", q: q1 }] });
  assert.deepEqual([again.body.saved, again.body.removed, again.body.message], [1, 1, "12.23 챗GPT 1개를 저장했습니다. 12.23 챗GPT 1개를 지웠습니다."]);
  assert.deepEqual(today(again.body.site), [
    { date: SAMPLE_TODAY, ai: "챗GPT", q: q1, name: 1, cite: 0, url: "" },
    { date: SAMPLE_TODAY, ai: "제미나이", q: q1, name: 1, cite: 0, url: "" },
  ]);
  assert.deepEqual([ask(again.body.site), again.body.site.logs.length], [{ total: 21, name: 7, cite: 3 }, 82]);
  // 지난 날짜의 기록을 고쳐도 그날 줄 하나만 바뀐다
  const past = await post({ action: "logs-save", id: A, date: "2026-12-22", entries: [{ ai: "챗GPT", q: q1, name: 0, cite: 0 }] });
  assert.deepEqual([past.body.site.logs.length, ask(past.body.site)], [82, { total: 21, name: 6, cite: 2 }]);

  const entry = { ai: "챗GPT", q: q1, name: 1 };
  for (const [label, body, message] of [
    ["내일 날짜", { date: "2026-12-24", entries: [entry] }, "2025-12-23부터 오늘까지의 날짜를 확인해 주세요."],
    ["1년보다 앞", { date: "2025-12-22", entries: [entry] }, "2025-12-23부터 오늘까지의 날짜를 확인해 주세요."],
    ["없는 날짜", { date: "2026-13-01", entries: [entry] }, "2025-12-23부터 오늘까지의 날짜를 확인해 주세요."],
    ["21개", { date: SAMPLE_TODAY, entries: Array.from({ length: 21 }, (_, index) => ({ ...entry, q: `질문 ${index}` })) }, "한 번에 20개까지 저장할 수 있습니다."],
    ["모르는 AI", { date: SAMPLE_TODAY, entries: [{ ...entry, ai: "다른 AI" }] }, "요청 내용을 확인해 주세요."],
    ["객체에 원래 있는 이름", { date: SAMPLE_TODAY, entries: [{ ...entry, ai: "constructor" }] }, "요청 내용을 확인해 주세요."],
    ["지울 것의 AI 가 이상함", { date: SAMPLE_TODAY, removed: [{ ai: "toString", q: q1 }] }, "요청 내용을 확인해 주세요."],
    ["기록이 객체가 아님", { date: SAMPLE_TODAY, entries: [null] }, "요청 내용을 확인해 주세요."],
    ["질문 81자", { date: SAMPLE_TODAY, entries: [{ ...entry, q: "가".repeat(81) }] }, "요청 내용을 확인해 주세요."],
    ["질문 없음", { date: SAMPLE_TODAY, entries: [{ ai: "챗GPT", name: 1 }] }, "요청 내용을 확인해 주세요."],
    ["이름 값이 이상함", { date: SAMPLE_TODAY, entries: [{ ...entry, name: "예" }] }, "요청 내용을 확인해 주세요."],
    ["출처 주소 301자", { date: SAMPLE_TODAY, entries: [{ ...entry, cite: 1, url: "a".repeat(301) }] }, "요청 내용을 확인해 주세요."],
    ["목록이 아님", { date: SAMPLE_TODAY, entries: "x" }, "요청 내용을 확인해 주세요."],
    ["아무것도 안 물음", { date: SAMPLE_TODAY, entries: [{ ai: "챗GPT", q: q2, name: null }] }, "물어본 질문을 골라 주세요"],
    ["빈 요청", { date: SAMPLE_TODAY }, "물어본 질문을 골라 주세요"],
  ]) {
    const refused = await post({ action: "logs-save", id: A, ...body });
    assert.deepEqual([refused.status, refused.body], [400, { ok: false, message }], label);
  }
  assert.equal((await rows(A)).logs.length, 82);
  assert.equal((await post({ action: "logs-save", id: A, date: "2025-12-23", entries: [entry] })).status, 200, "꼭 1년 전까지는 받는다");
  assert.deepEqual((await post({ action: "logs-save", id: A, date: SAMPLE_TODAY, removed: [{ ai: "네이버 AI 브리핑", q: q3 }] })).body.message, "지울 기록이 없습니다.");

  // 한 줄 지우기: 그 홈페이지의 기록만
  const target = again.body.site.logs.find((log) => log.date === SAMPLE_TODAY && log.ai === "제미나이");
  assert.equal((await post({ action: "log-delete", id: B, logId: target.id })).status, 404);
  const removed = await post({ action: "log-delete", id: A, logId: target.id });
  assert.deepEqual([removed.status, removed.body.message, removed.body.site.logs.some((log) => log.id === target.id)], [200, "기록을 지웠습니다.", false]);
  assert.equal((await post({ action: "log-delete", id: A, logId: target.id })).status, 404);
  assert.equal((await post({ action: "log-delete", id: A, logId: "x" })).status, 404);
});

test("점검 항목 제외·복원과 다시 점검", async () => {
  const findings = (changes = []) => CHECK_KEYS.map((key) => changes.find((item) => item.key === key) ?? { key, status: "ok", code: "", where: "", count: null, reason: null });
  const { post, store } = harness();
  const excluded = await post({ action: "check-exclude", id: A, key: "큰 제목" });
  assert.deepEqual([excluded.status, excluded.body.message, excluded.body.site.excluded], [200, "큰 제목 항목을 제외했습니다.", ["큰 제목"]]);
  assert.equal(excluded.body.site.checks.bad.some((item) => item.k === "큰 제목"), true, "목록에는 남고 화면이 거른다");
  const more = await post({ action: "check-exclude", id: A, key: "접속" }, { nowMs: SAMPLE_NOW_MS + 1000 });
  assert.deepEqual(more.body.site.excluded, ["큰 제목", "접속"]);
  // 다시 점검해도 제외 표시와 처음 발견일은 남는다
  const hosts = [];
  const asked = [];
  const rechecked = await post({ action: "recheck", id: A }, { checkHomepage: async (options) => {
    asked.push(options);
    const { host } = options;
    hosts.push(host);
    return { pages: [], findings: findings([
      { key: "큰 제목", status: "bad", code: "h1_multiple", where: "첫 화면", count: 3, reason: null },
      { key: "자주 묻는 질문", status: "bad", code: "faq_mismatch", where: "자주 묻는 질문", count: null, reason: null },
      { key: "사이트맵", status: "unknown", code: "sitemap_unknown", where: "", count: null, reason: "robots" },
    ]) };
  } });
  assert.deepEqual([rechecked.status, rechecked.body.ok, rechecked.body.message, hosts], [200, true, "다시 점검했습니다. 달라진 항목이 없습니다.", ["example-a.co.kr"]]);
  assert.deepEqual([rechecked.body.site.excluded, rechecked.body.site.checkRun], [["큰 제목", "접속"], "오늘 09:00"]);
  // 시간 예산 90초와 호스트만 넘긴다. 전송 방법(fetchImpl·lookup)은 넘기지 않는다 = 점검 모듈의 기본 전송(확인한 IP 로만 접속)을 쓴다.
  assert.deepEqual(asked, [{ budgetMs: 90000, host: "example-a.co.kr" }]);
  assert.equal(RECHECK_BUDGET_MS, 90_000);
  assert.deepEqual(rechecked.body.site.checks.bad[0], { k: "큰 제목", t: "큰 제목이 3개", where: "첫 화면", since: "2026-12-14", fix: "하나만 남기고 본문 글자로 바꾸기", p: "첫 화면 제목 정리", plan: "2026-12-28" });
  assert.deepEqual(rechecked.body.site.checks.unknown, [{ k: "사이트맵", t: "사이트맵 확인 못 함", where: "", since: "2026-12-22", fix: "홈페이지 설정이 점검을 막음 · 직접 열어 확인", p: "구글에 주는 페이지 목록" }]);
  // 60초 안에 이어 누르면 홈페이지에 다시 접속하지 않는다
  const noCheck = async () => { throw new Error("이어 눌렀는데 점검을 불렀다"); };
  for (const gap of [0, 59_999]) {
    const blocked = await post({ action: "recheck", id: A }, { checkHomepage: noCheck, nowMs: SAMPLE_NOW_MS + gap });
    assert.deepEqual([blocked.status, blocked.body], [409, { ok: false, message: "방금 점검했습니다. 1분 뒤 다시 눌러 주세요." }], `${gap}ms 뒤`);
  }
  const fixed = await post({ action: "recheck", id: A }, { checkHomepage: async () => ({ pages: [], findings: findings() }), nowMs: SAMPLE_NOW_MS + 60_000 });
  assert.deepEqual([fixed.body.message, fixed.body.site.checks.bad, fixed.body.site.checks.ok.length], ["다시 점검했습니다. 달라진 항목 3개.", [], 7]);
  const restored = await post({ action: "check-restore", id: A, key: "큰 제목" });
  assert.deepEqual([restored.body.message, restored.body.site.excluded], ["큰 제목 항목을 복원했습니다.", ["접속"]]);

  // 점검하지 못하면 지난 결과를 그대로 둔다(정상으로 바꾸지 않는다). 5xx 가 아니다.
  const before = (await post({ action: "recheck", id: E }, { checkHomepage: async () => { throw new Error("<html>홈페이지에서 온 글</html>"); } }));
  assert.deepEqual([before.status, before.body.ok, before.body.message], [200, false, "점검하지 못했습니다. 잠시 뒤 다시 시도해 주세요."]);
  assert.deepEqual([before.body.site.checks.bad.length, before.body.site.checkRun, before.text.includes("<html>")], [3, "오늘 06:24", false]);
  // 점검하지 못한 시도도 '방금 시도함'으로 남는다(이어 누르면 막는다). 점검한 시각과 지난 판정은 그대로다.
  assert.deepEqual([(await store.getProperty(E)).check_tried_at, (await store.getProperty(E)).checked_at], [new Date(SAMPLE_NOW_MS).toISOString(), "2026-12-23T06:24:00+09:00"]);
  assert.equal((await post({ action: "recheck", id: E }, { checkHomepage: noCheck, nowMs: SAMPLE_NOW_MS + 30_000 })).status, 409);
  const partial = await post({ action: "recheck", id: E }, { checkHomepage: async () => ({ findings: findings().slice(0, 6) }), nowMs: SAMPLE_NOW_MS + MINUTE });
  assert.deepEqual([partial.body.ok, partial.body.site.checks.bad.length], [false, 3]);
  // 점검 모듈이 내부 오류를 알리며 돌려준 결과(전부 '확인 못 함' + error)는 저장하지 않는다
  const broken = await post({ action: "recheck", id: E }, { nowMs: SAMPLE_NOW_MS + 2 * MINUTE,
    checkHomepage: async () => ({ pages: [], requests: 0, findings: CHECK_KEYS.map((key) => ({ key, status: "unknown", code: "", where: "", count: null, reason: "unreadable" })), error: "internal" }) });
  assert.deepEqual([broken.status, broken.body.ok, broken.body.message], [200, false, "점검하지 못했습니다. 잠시 뒤 다시 시도해 주세요."]);
  assert.deepEqual([broken.body.site.checks.bad.length, broken.body.site.checks.ok.length, broken.body.site.checks.unknown.length, broken.body.site.checkRun], [3, 4, 0, "오늘 06:24"]);
  // 오늘은 전부 '확인 못 함'(홈페이지가 안 열림): 어제의 '고칠 것' 3개와 처음 발견일은 그대로, 정상이던 4개만 '확인 못 함'이 된다
  const down = await post({ action: "recheck", id: E }, { nowMs: SAMPLE_NOW_MS + 3 * MINUTE, checkHomepage: async () => ({ pages: [], findings: CHECK_KEYS.map((key) => ({ key, status: "unknown", code: "", where: "", count: null, reason: "connect" })) }) });
  assert.deepEqual([down.body.ok, down.body.message, down.body.site.checks.ok], [true, "다시 점검했습니다. 달라진 항목 4개.", []]);
  assert.deepEqual(down.body.site.checks.bad.map((item) => [item.k, item.since]), [["접속", "2026-12-19"], ["제목", "2026-12-11"], ["자주 묻는 질문", "2026-12-11"]]);
  assert.deepEqual(down.body.site.checks.unknown.map((item) => item.k), ["검색 허용", "큰 제목", "검색용 정보", "사이트맵"]);
  // 첫 점검
  const own = (await post({ action: "add", clientId: null, site: "example-own.co.kr" })).body.site;
  assert.equal((await post({ action: "check-exclude", id: own.id, key: "제목" })).status, 404, "점검 전에는 제외할 것이 없다");
  const first = await post({ action: "recheck", id: own.id }, { checkHomepage: async () => ({ pages: [], findings: findings([{ key: "제목", status: "bad", code: "title_missing", where: "첫 화면", count: null, reason: null }]) }) });
  assert.deepEqual([first.body.message, first.body.site.checks.bad.map((item) => [item.k, item.since, item.p]), first.body.site.checks.ok.length], ["점검했습니다.", [["제목", SAMPLE_TODAY, "첫 화면에 제목 넣기"]], 6]);
  for (const key of [undefined, "없는 항목", 7]) assert.equal((await post({ action: "check-exclude", id: A, key })).status, 400);
  await store.updateProperty(A, { paused: true });
  assert.equal((await post({ action: "recheck", id: A })).status, 409);
});

test("표를 만들기 전이면 409 '준비 전'으로 답하고, 다른 DB 오류는 고정 문구 500 이다", async () => {
  const broken = (code) => new Proxy({}, { get: () => async () => { throw new StoreError(code); } });
  for (const code of ["42P01", "PGRST205"]) {
    const response = await handleSiteVisibilityRequest(request("GET"), {}, { store: broken(code), nowMs: SAMPLE_NOW_MS });
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { ok: false, code: "SITE_VISIBILITY_NOT_READY", message: "DB 표를 만들기 전입니다." });
  }
  const response = await handleSiteVisibilityRequest(request("GET"), {}, { store: broken("42703"), nowMs: SAMPLE_NOW_MS });
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { ok: false, message: "처리하지 못했습니다. 잠시 뒤 다시 시도해 주세요." });
});

// ───────── 배포 전 검수에서 더한 규칙

test("구글 설정: 서치콘솔에 사용자로 더할 주소(account)만 싣고, 설정 전이면 \"\" 이며, 비밀 열쇠·연결 값은 응답 어디에도 없다", async () => {
  const { generateKeyPairSync } = await import("node:crypto");
  const pem = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }); // 돌릴 때마다 새로 만들고 저장하지 않는다
  const keyId = "0a1b2c3d4e5f60718293a4b5c6d7e8f901234567";
  const key = JSON.stringify({ type: "service_account", client_email: "example@example-project.iam.gserviceaccount.com", private_key: pem, private_key_id: keyId });
  const before = process.env.MI_GSC_SERVICE_ACCOUNT;
  try {
    process.env.MI_GSC_SERVICE_ACCOUNT = key;
    const { call } = harness(sampleSeed(), { searchConsole: undefined }); // 진짜 구글 모듈(목록 조회는 구글에 묻지 않는다)
    const listed = await call("GET");
    assert.deepEqual([listed.status, listed.body.google], [200, { configured: true, account: "example@example-project.iam.gserviceaccount.com" }]);
    for (const secret of ["private_key", "PRIVATE KEY", keyId, pem.split("\n")[1]]) assert.equal(listed.text.includes(secret), false, secret.slice(0, 12));
    // 두 번째 연결 방식(구글 계정 연결): 같은 환경 변수에 연결 값을 넣는다. 화면에는 연결한 계정 주소만 간다.
    const userSecret = "GOCSPX-sample_client-secret_0123456789";
    const userRefresh = `1//0g-sample_refresh-token_${"r".repeat(60)}`;
    const clientId = "123456789012-abcdefghijklmnopqrstuvwxyz012345.apps.googleusercontent.com";
    process.env.MI_GSC_SERVICE_ACCOUNT = Buffer.from(JSON.stringify({ type: "authorized_user", client_id: clientId, client_secret: userSecret, refresh_token: userRefresh, account: "agency.sample@example.com" })).toString("base64");
    const linked = await harness(sampleSeed(), { searchConsole: undefined }).call("GET");
    assert.deepEqual([linked.status, linked.body.google], [200, { configured: true, account: "agency.sample@example.com" }]);
    for (const secret of [userSecret, userRefresh, clientId, "client_secret", "refresh_token"]) assert.equal(linked.text.includes(secret), false, secret.slice(0, 12));
    // 다시 연결해 값을 바꾸면(다른 계정) 새 값이 쓰인다. 앞 값의 계정 주소는 남지 않는다.
    process.env.MI_GSC_SERVICE_ACCOUNT = JSON.stringify({ type: "authorized_user", client_id: clientId, client_secret: userSecret, refresh_token: `${userRefresh}-second`, account: "second.sample@example.com" });
    const relinked = await harness(sampleSeed(), { searchConsole: undefined }).call("GET");
    assert.deepEqual(relinked.body.google, { configured: true, account: "second.sample@example.com" });
    assert.equal(relinked.text.includes("agency.sample@example.com"), false);
    // 서비스 계정 열쇠로 되돌려도 마찬가지다.
    process.env.MI_GSC_SERVICE_ACCOUNT = key;
    assert.deepEqual((await harness(sampleSeed(), { searchConsole: undefined }).call("GET")).body.google, { configured: true, account: "example@example-project.iam.gserviceaccount.com" });
    delete process.env.MI_GSC_SERVICE_ACCOUNT;
    assert.deepEqual((await harness(sampleSeed(), { searchConsole: undefined }).call("GET")).body.google, { configured: false, account: "" });
  } finally {
    if (before === undefined) delete process.env.MI_GSC_SERVICE_ACCOUNT;
    else process.env.MI_GSC_SERVICE_ACCOUNT = before;
  }
  // 구글 모듈이 주는 값이 주소 모양이 아니면 싣지 않는다. 설정 전이면 값이 있어도 "" 다.
  const shown = async (searchConsole) => (await harness(sampleSeed(), { searchConsole }).call("GET")).body.google;
  assert.deepEqual(await shown({ ...fakeGoogle(), account: "example@example-project.iam.gserviceaccount.com" }), { configured: true, account: "example@example-project.iam.gserviceaccount.com" });
  // 서비스 계정 주소는 예전 검사 그대로 싣는다(사람 계정용 검사가 막는 글자가 들어 있어도).
  assert.deepEqual(await shown({ ...fakeGoogle(), account: "sample-reader@example_project.iam.gserviceaccount.com" }), { configured: true, account: "sample-reader@example_project.iam.gserviceaccount.com" });
  // 구글 계정 연결. 구글 모듈·연결 도구가 받는 주소의 끝값(라벨 10개, 전체 254자, 전체 6자)도 그대로 보인다.
  for (const account of ["agency.sample@example.com", "u@a.b.c.d.e.f.g.h.i.co", "a@b.co", `${"l".repeat(64)}@${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(57)}.com`, `u@example.${"t".repeat(24)}`, "a.b_c%d+e-f@sub-1.example.co.kr"]) {
    assert.deepEqual(await shown({ ...fakeGoogle(), account }), { configured: true, account }, account.slice(0, 40));
  }
  for (const account of [undefined, null, 7, "", "주소가 아닌 글", "example@example", "example@@example.com", `${"a".repeat(65)}@example.com`, "a b@example-project.iam.gserviceaccount.com", { private_key: SECRET }, `-----BEGIN PRIVATE KEY----- ${SECRET}`]) {
    assert.deepEqual(await shown({ ...fakeGoogle(), account }), { configured: true, account: "" }, String(account));
  }
  assert.deepEqual(await shown({ ...fakeGoogle({ configured: false }), account: "example@example-project.iam.gserviceaccount.com" }), { configured: false, account: "" });
});

test("열쇠가 없는 서버: [다시 수집]·[연결 확인]은 500 이 아니라 '구글 연결 설정 전'으로 답하고, 시도한 시각과 상태를 그 길대로 남긴다", async () => {
  const none = { configured: false }; // 함수가 하나도 없는 객체(핸들러의 기본값과 같다)
  const { post, store, rows } = harness(sampleSeed(), { searchConsole: none });
  const kept = (await rows(A)).daily.length;
  const again = await post({ action: "recollect", id: A });
  assert.deepEqual([again.status, again.body.ok, again.body.collected, again.body.message], [200, true, false, "수집 못 함 · 12월 20일까지의 기록을 유지합니다."]);
  assert.deepEqual([again.body.site.state, again.body.site.err, (await rows(A)).daily.length], ["error", "구글 연결 설정 전 · 12월 23일부터", kept]);
  let saved = await store.getProperty(A);
  assert.deepEqual([saved.error_code, saved.error_since, saved.collect_tried_at, saved.final_through, saved.collected_at],
    ["google_unconfigured", SAMPLE_TODAY, new Date(SAMPLE_NOW_MS).toISOString(), "2026-12-20", "2026-12-23T06:10:00+09:00"]);
  // 이미 연결된 곳의 [연결 확인]도 같은 길
  const checked = await post({ action: "connect", id: B });
  assert.deepEqual([checked.status, checked.body.ok, checked.body.result, checked.body.message], [200, true, "unconfigured", "구글 연결 설정 전입니다."]);
  assert.deepEqual([checked.body.site.state, checked.body.site.err], ["error", "구글 연결 설정 전 · 12월 23일부터"]);
  saved = await store.getProperty(B);
  assert.deepEqual([saved.error_code, saved.collect_tried_at, saved.google_site, saved.final_through], ["google_unconfigured", new Date(SAMPLE_NOW_MS).toISOString(), "sc-domain:example-b.co.kr", "2026-12-20"]);
  // 연결 전인 곳은 확인했다는 표시만 남는다
  const first = await post({ action: "connect", id: D });
  assert.deepEqual([first.status, first.body.result, first.body.site.state, first.body.site.tried, first.body.site.err], [200, "unconfigured", "perm", true, ""]);
  assert.deepEqual([(await store.getProperty(D)).error_code, (await store.getProperty(D)).collect_tried_at], [null, null]);
  // 열쇠를 넣은 뒤 수집이 되면 오류 표시가 풀린다
  const stored = Object.fromEntries((await rows(A)).daily.filter((row) => row.scope === "all").map((row) => [row.day, row.impressions]));
  const fixed = await post({ action: "recollect", id: A }, { searchConsole: fakeGoogle({ daily: stored }), nowMs: SAMPLE_NOW_MS + MINUTE });
  assert.deepEqual([fixed.body.collected, fixed.body.site.state, fixed.body.site.err, (await store.getProperty(A)).error_code], [true, "ok", "", null]);
});

test("connect: 숫자를 받은 곳은 쓰던 구글 속성이 목록에서 사라져도 다른 속성으로 바꾸지 않고 '권한 필요'로 둔다. 다시 나타나면 회복한다", async () => {
  const { post, store, rows } = harness();
  const kept = (await rows(A)).daily.length;
  // 쓰던 도메인 속성은 사라지고 같은 호스트의 접두어 속성만 남았다 → 바꾸면 세는 범위가 달라진다
  const other = fakeGoogle({ sites: [prefixEntry("example-a.co.kr"), prefixEntry("www.example-a.co.kr")], daily: { "2026-12-20": 1 } });
  const lost = await post({ action: "connect", id: A }, { searchConsole: other });
  assert.deepEqual([lost.status, lost.body.ok, lost.body.result, lost.body.message], [200, true, "perm", "아직 구글 권한이 없습니다"]);
  assert.deepEqual([lost.body.site.state, lost.body.site.err, lost.body.site.googleSite, lost.body.site.sum.cur.imp], ["perm", "주소 다름 · 12월 23일부터", "sc-domain:example-a.co.kr", 1240]);
  assert.deepEqual(other.calls, ["listSites"], "숫자를 읽지 않는다");
  let saved = await store.getProperty(A);
  assert.deepEqual([saved.state, saved.error_code, saved.error_since, saved.google_site, saved.google_kind, saved.final_through, (await rows(A)).daily.length],
    ["perm", "google_site_missing", SAMPLE_TODAY, "sc-domain:example-a.co.kr", "domain", "2026-12-20", kept]);
  // '구글에 등록된 주소로 바꾸기'로도 바꾸지 못한다. 주소도 고치지 못한다(쌓인 숫자가 옛 속성의 것이다).
  const forced = await post({ action: "match", id: A }, { searchConsole: other });
  assert.deepEqual([forced.status, forced.body.message, (await store.getProperty(A)).google_site], [409, "구글에 등록된 주소를 찾지 못했습니다.", "sc-domain:example-a.co.kr"]);
  assert.equal((await post({ action: "address", id: A, site: "example-new.co.kr" })).status, 409);
  // 며칠 이어져도 처음 사라진 날을 유지한다
  await post({ action: "connect", id: A }, { searchConsole: fakeGoogle({ sites: [] }), nowMs: SAMPLE_NOW_MS + 86_400_000 });
  assert.equal((await store.getProperty(A)).error_since, SAMPLE_TODAY);
  // 다시 나타남: 같은 속성으로 이어서 수집하고, 수집이 성공했을 때 오류 표시가 풀린다
  const stored = Object.fromEntries((await rows(A)).daily.filter((row) => row.scope === "all").map((row) => [row.day, row.impressions]));
  const back = fakeGoogle({ sites: [prefixEntry("example-a.co.kr"), domainEntry("example-a.co.kr")], daily: stored });
  const again = await post({ action: "connect", id: A }, { searchConsole: back });
  assert.deepEqual([again.body.result, again.body.message, again.body.site.state, again.body.site.err, again.body.site.googleSite], ["ok", "연결했습니다.", "ok", "", "sc-domain:example-a.co.kr"]);
  saved = await store.getProperty(A);
  assert.deepEqual([saved.error_code, saved.error_since, saved.google_site], [null, null, "sc-domain:example-a.co.kr"]);
  // 확인을 누르지 않아도 정기 수집·[다시 수집]이 성공하면 회복한다
  await store.updateProperty(A, { state: "perm", error_code: "google_site_missing", error_since: "2026-12-21" });
  const collected = await post({ action: "recollect", id: A }, { searchConsole: fakeGoogle({ daily: stored }), nowMs: SAMPLE_NOW_MS + MINUTE });
  assert.deepEqual([collected.body.collected, collected.body.site.state, collected.body.site.err], [true, "ok", ""]);

  // 숫자를 받은 적 없는 곳은 새로 고른다(연결만 됐고 자료 첫 날이 없다)
  const first = await post({ action: "connect", id: D }, { searchConsole: fakeGoogle({ sites: [domainEntry("example-d.co.kr")], final: null }) });
  assert.deepEqual([first.body.result, (await store.getProperty(D)).google_site, (await store.getProperty(D)).data_from], ["ok", "sc-domain:example-d.co.kr", null]);
  // 줄이 하나도 없던 속성이라 확정일만 잡혀 있다(12-20). 다른 속성으로 바뀌면 그것을 비워 새 속성을 처음부터(90일치) 읽는다.
  await post({ action: "recollect", id: D }, { searchConsole: fakeGoogle(), nowMs: SAMPLE_NOW_MS + MINUTE });
  assert.deepEqual([(await store.getProperty(D)).final_through, (await store.getProperty(D)).ai_final_through, (await store.getProperty(D)).data_from], ["2026-12-20", "2026-12-20", null]);
  const starts = [];
  const httpOnly = fakeGoogle({ sites: [httpEntry("example-d.co.kr"), prefixEntry("example-d.co.kr", "/blog/")], final: null });
  const moved = await post({ action: "connect", id: D }, { searchConsole: { ...httpOnly, queryDaily: async (asked) => { starts.push([asked.site, asked.scope, asked.start]); return httpOnly.queryDaily(asked); } } });
  assert.deepEqual([moved.body.result, (await store.getProperty(D)).google_site, (await store.getProperty(D)).google_kind, moved.body.site.kind], ["ok", "http://example-d.co.kr/", "prefix", "주소 하나"]);
  assert.deepEqual(starts, [["http://example-d.co.kr/", "all", "2026-09-22"]]);
  assert.deepEqual([(await store.getProperty(D)).final_through, (await store.getProperty(D)).ai_final_through, (await store.getProperty(D)).items_at], [null, null, null]);
  // 같은 속성을 다시 확인한 것은 '바뀐 것'이 아니다: 읽은 곳을 비우지 않는다
  await post({ action: "recollect", id: D }, { searchConsole: fakeGoogle(), nowMs: SAMPLE_NOW_MS + 2 * MINUTE });
  await post({ action: "connect", id: D }, { searchConsole: fakeGoogle({ sites: [httpEntry("example-d.co.kr")], final: null }) });
  assert.equal((await store.getProperty(D)).final_through, "2026-12-20");
  // 연결돼 있던 곳인데 쓸 속성이 하나도 없다: 응답뿐 아니라 저장 상태도 '권한 필요'. 구글 속성 값은 지우지 않는다.
  const gone = await post({ action: "connect", id: D }, { searchConsole: fakeGoogle({ sites: [prefixEntry("example-d.co.kr", "/blog/"), domainEntry("example-d.co.kr", "unverified")] }) });
  assert.deepEqual([gone.body.result, gone.body.site.state, gone.body.site.err], ["perm", "perm", "주소 다름 · 12월 23일부터"]);
  saved = await store.getProperty(D);
  assert.deepEqual([saved.state, saved.error_code, saved.error_since, saved.google_site], ["perm", "google_site_missing", SAMPLE_TODAY, "http://example-d.co.kr/"]);
  // www 만 다른 속성만 남았으면 '주소 다름'으로 알리고(저장 상태는 권한 필요), 구글 주소로 바꾸면 다시 연결된다
  const www = fakeGoogle({ sites: [prefixEntry("www.example-d.co.kr")], daily: { "2026-12-20": 9 } });
  const differs = await post({ action: "connect", id: D }, { searchConsole: www });
  assert.deepEqual([differs.body.result, differs.body.googleSite, (await store.getProperty(D)).state, (await store.getProperty(D)).google_site], ["mismatch", "www.example-d.co.kr", "perm", "http://example-d.co.kr/"]);
  const matched = await post({ action: "match", id: D }, { searchConsole: www });
  assert.deepEqual([matched.body.result, matched.body.site.site, matched.body.site.googleSite, matched.body.site.state, matched.body.site.err], ["ok", "www.example-d.co.kr", "https://www.example-d.co.kr/", "new", ""]);
  // 처음 연결하는 곳(연결한 적 없음)의 '권한 없음'은 오류 표시를 남기지 않는다
  const never = await post({ action: "connect", id: (await post({ action: "add", clientId: null, site: "example-own.co.kr" })).body.site.id }, { searchConsole: fakeGoogle({ sites: [] }) });
  assert.deepEqual([never.body.result, never.body.site.state, never.body.site.err], ["perm", "perm", ""]);
});

test("connect: 목록에서 찾았다고 오류 표시를 미리 지우지 않는다 — 처음 실패한 날은 수집이 성공할 때까지 이어진다", async () => {
  const { post, store, rows } = harness();
  // E 는 12-19 부터 '구글 응답 없음'. 목록에는 있지만 숫자를 읽다가 또 실패했다.
  const sites = [domainEntry("example-e.co.kr")];
  const half = await post({ action: "connect", id: E }, { searchConsole: fakeGoogle({ sites, dailyError: googleError("timeout") }) });
  assert.deepEqual([half.body.result, half.body.message, half.body.site.state, half.body.site.err], ["ok", "연결했습니다. 첫 수집은 하지 못했습니다.", "error", "구글 응답 없음 · 12월 19일부터"]);
  assert.deepEqual([(await store.getProperty(E)).error_code, (await store.getProperty(E)).error_since], ["google_no_response", "2026-12-19"]);
  // 구글 답의 앞뒤가 안 맞아 확정일을 모르는 날도(수집 성공이 아니다) 지우지 않는다
  await post({ action: "connect", id: E }, { searchConsole: fakeGoogle({ sites, final: null }), nowMs: SAMPLE_NOW_MS + MINUTE });
  assert.deepEqual([(await store.getProperty(E)).error_code, (await store.getProperty(E)).error_since], ["google_no_response", "2026-12-19"]);
  // 수집이 성공하면 그때 지운다
  const stored = Object.fromEntries((await rows(E)).daily.filter((row) => row.scope === "all").map((row) => [row.day, row.impressions]));
  const ok = await post({ action: "connect", id: E }, { searchConsole: fakeGoogle({ sites, daily: stored }), nowMs: SAMPLE_NOW_MS + 2 * MINUTE });
  assert.deepEqual([ok.body.result, ok.body.site.state, ok.body.site.err], ["ok", "ok", ""]);
  assert.deepEqual([(await store.getProperty(E)).error_code, (await store.getProperty(E)).error_since, (await store.getProperty(E)).final_through], [null, null, "2026-12-20"]);
});

test("address: 호스트가 실제로 바뀌면 옛 주소의 점검 결과와 받아 둔 목록을 한 묶음으로 지우고, www 만 다르면 아무것도 지우지 않는다", async () => {
  const { post, store, rows } = harness();
  const item = { name: "옛 주소의 검색어", impressions: 3, clicks: 0, position: 4, range_start: "2026-11-23", range_end: "2026-12-20" };
  await held(store, D, async (token) => store.applyItems(D, token, (await store.getProperty(D)).google_site, { query: [item] }, true));
  await store.saveWork(D, { work_date: "2026-12-20", title: "첫 화면 문구 정리", url: "", is_public: true, done: true, scheduled: null });
  await store.saveLogs(D, "2026-12-22", [{ ai: "chatgpt", question: "맞춤 가구 추천", named: true, cited: false, cite_url: "", method: "manual" }], []);
  const count = async () => Object.fromEntries(Object.entries(await rows(D)).map(([name, list]) => [name, list.length]));
  const before = await count();
  assert.deepEqual([before.checks, before.items, before.changes, before.logs, before.questions], [7, 1, 1, 1, 5]);
  const itemsAt = (await store.getProperty(D)).items_at;
  assert.equal(typeof itemsAt, "string");
  // www 만 붙임: 같은 홈페이지다
  const www = await post({ action: "address", id: D, site: "https://WWW.example-d.co.kr/Shop?x=1" });
  assert.deepEqual([www.status, www.body.site.site, www.body.site.checkRun, await count()], [200, "www.example-d.co.kr", "오늘 06:23", before]);
  assert.deepEqual([(await store.getProperty(D)).items_at, (await store.getProperty(D)).check_tried_at], [itemsAt, "2026-12-23T06:23:00+09:00"]);
  // 다른 호스트: 점검 결과·목록만 지운다. 작업 기록·AI 기록·질문은 남는다.
  const moved = await post({ action: "address", id: D, site: "example-new.co.kr/About" });
  assert.deepEqual([moved.status, moved.body.message, moved.body.site.site, moved.body.site.checkRun, moved.body.site.checks, moved.body.site.queries],
    [200, "주소를 고쳤습니다.", "example-new.co.kr", "", { bad: [], unknown: [], ok: [] }, []]);
  assert.deepEqual(await count(), { ...before, checks: 0, items: 0 });
  const saved = await store.getProperty(D);
  assert.deepEqual([saved.site_host, saved.checked_at, saved.check_tried_at, saved.items_at, saved.connect_tried], ["example-new.co.kr", null, null, null, false]);
  // 하위 주소로 바꾸는 것도 다른 호스트다
  await held(store, D, (token) => store.applyChecks(D, token, "example-new.co.kr", okChecks()));
  await post({ action: "address", id: D, site: "shop.example-new.co.kr" });
  assert.equal((await count()).checks, 0);

  // 묶음: 주소 바꾸기가 실패하면 주소도 점검 결과도 점검한 시각도 그대로다(지워진 채 옛 주소로 남지 않는다)
  await held(store, D, (token) => store.applyChecks(D, token, "shop.example-new.co.kr", okChecks()));
  const checkedAt = (await store.getProperty(D)).checked_at;
  const calls = [];
  const failing = (error) => new Proxy(store, { get: (target, name) => (typeof target[name] !== "function" ? target[name] : async (...args) => {
    calls.push(name);
    if (name === "changeAddress") throw error;
    return target[name](...args);
  }) });
  const failed = await post({ action: "address", id: D, site: "example-other.co.kr" }, { store: failing(new StoreError("57014")) });
  assert.deepEqual([failed.status, failed.body], [500, { ok: false, message: "처리하지 못했습니다. 잠시 뒤 다시 시도해 주세요." }]);
  assert.deepEqual([(await store.getProperty(D)).site_host, (await store.getProperty(D)).checked_at, (await count()).checks], ["shop.example-new.co.kr", checkedAt, 7]);
  assert.equal(calls.includes("updateProperty"), false, "주소 바꾸기가 성공한 뒤에만 다른 칸을 고친다");
  // 그 사이 다른 곳이 같은 주소를 등록했으면(DB 의 유일 조건) '이미 등록된 홈페이지'
  const raced = await post({ action: "address", id: D, site: "example-other.co.kr" }, { store: failing(new StoreError(UNIQUE_VIOLATION)) });
  assert.deepEqual([raced.status, raced.body, (await count()).checks], [409, { ok: false, message: "이미 등록된 홈페이지입니다." }, 7]);
  // 저장이 거절되면(그 사이 지워졌거나, 주소가 이미 바뀌었거나, 연결이 끝남) '그 사이 내용이 바뀌었습니다'
  const gone = new Proxy(store, { get: (target, name) => (name === "changeAddress" ? async () => false : target[name]) });
  const refused = await post({ action: "address", id: D, site: "example-other.co.kr" }, { store: gone });
  assert.deepEqual([refused.status, refused.body], [409, { ok: false, message: "그 사이 내용이 바뀌었습니다. 다시 눌러 주세요." }]);
  // 다시 누르면 끝까지 간다
  const retried = await post({ action: "address", id: D, site: "example-other.co.kr" });
  assert.deepEqual([retried.status, retried.body.site.site, (await count()).checks], [200, "example-other.co.kr", 0]);

  // 점검이 도는 사이 주소를 바꾸면: 옛 주소를 본 결과는 저장되지 않는다(작업 표가 무효가 된다)
  let during = null;
  const slow = await post({ action: "recheck", id: D }, { checkHomepage: async () => {
    during = await post({ action: "address", id: D, site: "example-latest.co.kr" });
    return { pages: [], findings: CHECK_KEYS.map((key) => ({ key, status: "bad", code: "title_missing", where: "옛 주소의 쪽", count: null, reason: null })) };
  } });
  assert.deepEqual([during.status, during.body.site.site], [200, "example-latest.co.kr"]);
  assert.deepEqual([slow.status, slow.body.ok, slow.body.message, slow.body.site.site, slow.body.site.checks], [200, false, "점검하지 못했습니다. 잠시 뒤 다시 시도해 주세요.", "example-latest.co.kr", { bad: [], unknown: [], ok: [] }]);

  // 연결을 확인하는 사이 지워진 곳은 500 이 아니라 '찾을 수 없음'
  let reads = 0;
  const vanishing = new Proxy(store, { get: (target, name) => (name === "getProperty" ? async (...args) => { reads += 1; return reads === 1 ? target.getProperty(...args) : null; } : target[name]) });
  const vanished = await post({ action: "connect", id: D }, { store: vanishing, searchConsole: fakeGoogle({ sites: [domainEntry("example-latest.co.kr")] }) });
  assert.deepEqual([vanished.status, vanished.body], [404, { ok: false, message: "홈페이지를 찾을 수 없습니다." }]);
});

test("logs-save · questions-save: 저장과 지우기는 한 묶음이다. 실패하면 둘 다 일어나지 않고 오류로 답하며, 다시 누르면 끝까지 간다", async () => {
  const { post, store, rows } = harness();
  const calls = [];
  const watch = (broken = null) => new Proxy(store, { get: (target, name) => (typeof target[name] !== "function" ? target[name] : async (...args) => {
    if (["saveLogs", "saveQuestions"].includes(name)) calls.push([name, ...args.slice(1)]);
    if (name === broken) throw new StoreError("57014");
    return target[name](...args);
  }) });
  const q = "맞춤 원목 식탁 잘하는 곳";
  const today = async () => (await rows(A)).logs.filter((log) => log.asked_on === SAMPLE_TODAY).map((log) => `${log.ai}:${log.question}:${log.named}`).sort();
  await post({ action: "logs-save", id: A, date: SAMPLE_TODAY, entries: [{ ai: "제미나이", q, name: 1 }] });
  const start = await today();
  const body = { action: "logs-save", id: A, date: SAMPLE_TODAY, entries: [{ ai: "챗GPT", q, name: 1, cite: 1, url: " /care " }], removed: [{ ai: "제미나이", q }] };
  // 실패: 새 기록도 들어가지 않고 지우려던 기록도 그대로다(반쯤 저장된 날이 없다). 응답은 오류다.
  const half = await post(body, { store: watch("saveLogs") });
  assert.deepEqual([half.status, half.body, await today()], [500, { ok: false, message: "처리하지 못했습니다. 잠시 뒤 다시 시도해 주세요." }, start]);
  // 저장소에는 한 번만, 그날의 줄(정해진 칸만)과 지울 것을 함께 넘긴다
  assert.deepEqual(calls.splice(0), [["saveLogs", SAMPLE_TODAY, [{ ai: "chatgpt", question: q, named: true, cited: true, cite_url: "/care", method: "manual" }], [{ ai: "gemini", question: q }]]]);
  // 다시 누르면 끝까지 간다
  const done = await post(body, { store: watch() });
  assert.deepEqual([done.status, done.body.saved, done.body.removed, done.body.message, calls.splice(0).length], [200, 1, 1, "12.23 챗GPT 1개를 저장했습니다. 12.23 제미나이 1개를 지웠습니다.", 1]);
  const end = await today();
  assert.deepEqual(end, [...start.filter((line) => !line.startsWith("gemini:")), `chatgpt:${q}:true`].sort());
  const again = await post(body, { store: watch() });
  assert.deepEqual([again.status, again.body.removed, await today()], [200, 0, end], "한 번 더 눌러도 그대로(지울 것이 없을 뿐)");
  calls.splice(0);
  // 질문 저장도 한 묶음(통째로 바꾸기)이다. 실패하면 오류로 답하고 목록은 그대로다.
  const asked = await post({ action: "questions-save", id: A, questions: ["새 질문 하나", " 새  질문 둘 "] }, { store: watch("saveQuestions") });
  assert.deepEqual([asked.status, asked.body, (await rows(A)).questions.length], [500, { ok: false, message: "처리하지 못했습니다. 잠시 뒤 다시 시도해 주세요." }, 5]);
  assert.deepEqual(calls.splice(0), [["saveQuestions", ["새 질문 하나", "새 질문 둘"]]]);
  const saved = await post({ action: "questions-save", id: A, questions: ["새 질문 하나", " 새  질문 둘 "] });
  assert.deepEqual([saved.status, (await rows(A)).questions.map((row) => [row.position, row.question])], [200, [[1, "새 질문 하나"], [2, "새 질문 둘"]]]);
});

test("겹쳐 누를 때: 정기 실행이나 다른 창이 수집·점검 중인 곳의 [다시 수집]·[다시 점검]·[연결 확인]은 409 '지금 수집·점검 중'이고 구글·홈페이지에 묻지 않는다", async () => {
  const { post, store, rows } = harness();
  const busy = { ok: false, message: "지금 수집·점검 중입니다. 잠시 뒤 다시 눌러 주세요." };
  const noCheck = async () => { throw new Error("수집·점검 중인데 홈페이지를 읽었다"); };
  // 정기 실행이 A 를 돌고 있다(작업 표를 쥠). 시도한 시각은 한참 전이라 60초 규칙에는 걸리지 않는다.
  const token = await store.beginRun(A, 120, SAMPLE_NOW_MS);
  const before = JSON.stringify([await store.getProperty(A), await rows(A)]);
  const google = fakeGoogle({ sites: [domainEntry("example-a.co.kr")], daily: { "2026-12-20": 1 } });
  for (const action of ["recollect", "recheck"]) {
    const refused = await post({ action, id: A }, { searchConsole: google, checkHomepage: noCheck });
    assert.deepEqual([refused.status, refused.body], [409, busy], action);
  }
  assert.deepEqual(google.calls, []);
  assert.equal(JSON.stringify([await store.getProperty(A), await rows(A)]), before, "거절된 실행은 시도한 시각도 적지 않는다");
  // [연결 확인]은 구글의 속성 목록까지만 보고(연결 표시는 저장), 숫자는 읽지 않는다
  const checked = await post({ action: "connect", id: A }, { searchConsole: google });
  assert.deepEqual([checked.status, checked.body, google.calls], [409, busy, ["listSites"]]);
  assert.deepEqual([(await rows(A)).daily.length, (await store.getProperty(A)).final_through, (await store.getProperty(A)).collect_tried_at], [JSON.parse(before)[1].daily.length, "2026-12-20", "2026-12-23T06:10:00+09:00"]);
  // 다른 홈페이지는 상관없다
  assert.equal((await post({ action: "recheck", id: B }, { checkHomepage: async () => ({ findings: CHECK_KEYS.map((key) => ({ key, status: "ok", code: "", where: "", count: null })) }) })).status, 200);
  // 실행이 끝나면(표를 놓으면) 바로 된다
  await store.endRun(A, token);
  const stored = Object.fromEntries((await rows(A)).daily.filter((row) => row.scope === "all").map((row) => [row.day, row.impressions]));
  const after = await post({ action: "recollect", id: A }, { searchConsole: fakeGoogle({ daily: stored }) });
  assert.deepEqual([after.status, after.body.collected], [200, true]);
  // 죽은 실행이 놓지 못한 표는 만료(120초)가 지나면 풀린다
  await store.beginRun(E, 120, SAMPLE_NOW_MS);
  const findings = CHECK_KEYS.map((key) => ({ key, status: "ok", code: "", where: "", count: null }));
  assert.equal((await post({ action: "recheck", id: E }, { checkHomepage: noCheck, nowMs: SAMPLE_NOW_MS + 120_000 })).status, 409);
  assert.equal((await post({ action: "recheck", id: E }, { checkHomepage: async () => ({ findings }), nowMs: SAMPLE_NOW_MS + 120_001 })).status, 200);
  // 60초 규칙이 먼저다: 방금 시도한 곳은 표와 상관없이 '방금 수집했습니다'
  await store.beginRun(B, 120, SAMPLE_NOW_MS);
  await store.updateProperty(B, { collect_tried_at: new Date(SAMPLE_NOW_MS - 5_000).toISOString() });
  assert.deepEqual((await post({ action: "recollect", id: B }, { searchConsole: google })).body, { ok: false, message: "방금 수집했습니다. 1분 뒤 다시 눌러 주세요." });
});

test("connect 의 상태: '오류'였던 곳은 목록에서 찾아도 수집이 성공해야 '정상'이 되고, '권한 필요'였던 곳은 권한을 확인했으니 '정상'으로 바꾼다", async () => {
  const { post, store, rows } = harness();
  const sites = [domainEntry("example-e.co.kr"), domainEntry("example-a.co.kr"), domainEntry("example-d.co.kr")];
  // E: 12-19 부터 오류. 목록에는 있지만 구글 답의 앞뒤가 안 맞아 이번에도 숫자를 받지 못했다(수집 성공이 아니다) → 여전히 오류
  const unsure = await post({ action: "connect", id: E }, { searchConsole: fakeGoogle({ sites, final: null }) });
  assert.deepEqual([unsure.body.result, unsure.body.message, unsure.body.site.state, unsure.body.site.err], ["ok", "연결했습니다. 구글에 확정된 숫자가 아직 없습니다.", "error", "구글 응답 없음 · 12월 19일부터"]);
  assert.equal((await store.getProperty(E)).state, "error");
  // 수집이 다른 실행에 막힌 경우에도 '정상'으로 바뀌어 있지 않다
  const token = await store.beginRun(E, 120, SAMPLE_NOW_MS + MINUTE);
  assert.equal((await post({ action: "connect", id: E }, { searchConsole: fakeGoogle({ sites }), nowMs: SAMPLE_NOW_MS + MINUTE })).status, 409);
  assert.deepEqual([(await store.getProperty(E)).state, (await store.getProperty(E)).error_since], ["error", "2026-12-19"]);
  await store.endRun(E, token);
  // 수집이 성공하면 그때 정상
  const stored = Object.fromEntries((await rows(E)).daily.filter((row) => row.scope === "all").map((row) => [row.day, row.impressions]));
  const ok = await post({ action: "connect", id: E }, { searchConsole: fakeGoogle({ sites, daily: stored }), nowMs: SAMPLE_NOW_MS + 2 * MINUTE });
  assert.deepEqual([ok.body.site.state, ok.body.site.err, (await store.getProperty(E)).state], ["ok", "", "ok"]);
  // '권한 필요'였던 곳(처음 연결): 목록에서 찾으면 '정상'(숫자 대기)으로 바꾼다 — 확정일을 아직 모르는 날이어도
  const first = await post({ action: "connect", id: D }, { searchConsole: fakeGoogle({ sites, final: null }) });
  assert.deepEqual([first.body.result, first.body.site.state, (await store.getProperty(D)).state], ["ok", "new", "ok"]);
  // '권한 필요'로 돌아갔던 곳(쓰던 속성이 사라졌다가 다시 나타남)도 같다. 오류 표시는 수집이 성공할 때까지 남는다.
  await store.updateProperty(A, { state: "perm", error_code: "google_site_missing", error_since: "2026-12-21" });
  await post({ action: "connect", id: A }, { searchConsole: fakeGoogle({ sites, final: null }) });
  assert.deepEqual([(await store.getProperty(A)).state, (await store.getProperty(A)).error_code, (await store.getProperty(A)).error_since], ["ok", "google_site_missing", "2026-12-21"]);
});

// ───────── 배포 전 검수 3차: 연결 확인·주소 바꾸기·정기 수집이 겹칠 때

const CHANGED = { ok: false, message: "그 사이 내용이 바뀌었습니다. 다시 눌러 주세요." };

test("연결 확인이 구글 목록을 기다리는 사이 주소가 바뀌면 연결 저장이 거절된다(409) — 새 주소에 옛 주소의 구글 속성·숫자가 붙지 않는다", async () => {
  const { post, store, rows } = harness();
  // 구글 목록 조회가 느린 사이, 다른 창에서 주소를 바꿨다
  let moved = null;
  const slow = fakeGoogle({ sites: [domainEntry("example-d.co.kr")], daily: { "2026-12-19": 40, "2026-12-20": 60 } });
  const google = { ...slow, calls: slow.calls, listSites: async () => {
    moved = await post({ action: "address", id: D, site: "example-new.co.kr" });
    return slow.listSites();
  } };
  const connected = await post({ action: "connect", id: D }, { searchConsole: google });
  assert.deepEqual([moved.status, moved.body.site.site], [200, "example-new.co.kr"]);
  assert.deepEqual([connected.status, connected.body], [409, CHANGED]);
  assert.deepEqual(slow.calls, ["listSites"], "숫자를 읽지 않는다");
  const saved = await store.getProperty(D);
  assert.deepEqual([saved.site_host, saved.google_site, saved.google_kind, saved.state, saved.connect_tried, saved.final_through, (await rows(D)).daily.length],
    ["example-new.co.kr", null, null, "perm", false, null, 0]);
  // 다시 누르면 새 주소로 확인한다(구글에는 옛 주소만 등록돼 있다 → 권한 없음)
  const again = await post({ action: "connect", id: D }, { searchConsole: slow });
  assert.deepEqual([again.status, again.body.result, again.body.site.site, again.body.site.googleSite], [200, "perm", "example-new.co.kr", ""]);

  // 확인했다는 표시만 남기는 길(권한 없음·주소 다름·구글 응답 없음·설정 전)도 같다: 그 사이 바뀌었으면 아무것도 적지 않는다
  for (const searchConsole of [fakeGoogle({ sites: [] }), fakeGoogle({ sites: [prefixEntry("www.example-own.co.kr")] }), fakeGoogle({ listError: googleError("timeout") }), { configured: false }]) {
    const own = (await post({ action: "add", clientId: null, site: "example-own.co.kr" })).body.site;
    const during = { ...searchConsole, listSites: async () => {
      await post({ action: "address", id: own.id, site: "example-own2.co.kr" });
      return searchConsole.listSites();
    } };
    // 설정 전인 서버는 구글에 묻지 않으므로, 그때는 핸들러가 줄을 읽은 직후(저장 전)에 주소를 바꾼다
    const racing = searchConsole.configured === false
      ? new Proxy(store, { get: (target, name) => (name === "connectSite" ? async (...args) => { await target.changeAddress(own.id, "example-own.co.kr", "example-own2.co.kr", true); return target.connectSite(...args); } : target[name]) })
      : store;
    const refused = await post({ action: "connect", id: own.id }, { searchConsole: during, store: racing });
    assert.deepEqual([refused.status, refused.body], [409, CHANGED]);
    assert.deepEqual([(await store.getProperty(own.id)).site_host, (await store.getProperty(own.id)).connect_tried], ["example-own2.co.kr", false]);
    await post({ action: "erase", id: own.id, name: OUR_SITE_LABEL });
  }
});

test("주소 바꾸기의 사전 검사 뒤에 연결이 끝나면 주소 바꾸기가 거절된다(409) — 연결된 곳의 주소가 바뀌지 않고 점검 결과도 지워지지 않는다", async () => {
  const { post, store, rows } = harness();
  // 주소 바꾸기가 '권한 필요·연결 전'임을 확인하고 다른 홈페이지 목록을 읽는 사이, 다른 창의 [연결 확인]이 끝났다
  let connected = null;
  const racing = new Proxy(store, { get: (target, name) => (name !== "listProperties" ? target[name] : async (...args) => {
    connected ??= await post({ action: "connect", id: D }, { searchConsole: fakeGoogle({ sites: [domainEntry("example-d.co.kr")], daily: { "2026-12-19": 40, "2026-12-20": 60 } }) });
    return target.listProperties(...args);
  }) });
  const changed = await post({ action: "address", id: D, site: "example-new.co.kr" }, { store: racing });
  assert.deepEqual([connected.status, connected.body.result], [200, "ok"]);
  assert.deepEqual([changed.status, changed.body], [409, CHANGED]);
  const saved = await store.getProperty(D);
  assert.deepEqual([saved.site_host, saved.google_site, saved.state, saved.final_through, (await rows(D)).daily.length, (await rows(D)).checks.length],
    ["example-d.co.kr", "sc-domain:example-d.co.kr", "ok", "2026-12-20", 2, 7]);
  // 그 사이 다른 창이 먼저 주소를 바꾼 경우도 같다(내가 본 주소가 아니다)
  let first = null;
  const twice = new Proxy(store, { get: (target, name) => (name !== "listProperties" ? target[name] : async (...args) => {
    first ??= await post({ action: "address", id: B_NEW.id, site: "example-first.co.kr" });
    return target.listProperties(...args);
  }) });
  const B_NEW = (await post({ action: "add", clientId: null, site: "example-own.co.kr" })).body.site;
  const second = await post({ action: "address", id: B_NEW.id, site: "example-second.co.kr" }, { store: twice });
  assert.deepEqual([first.status, second.status, second.body, (await store.getProperty(B_NEW.id)).site_host], [200, 409, CHANGED, "example-first.co.kr"]);
});

test("숫자가 없다고 읽은 연결 확인이 늦게 끝나는 사이 정기 수집이 첫 숫자를 저장하면 속성 교체가 거절된다(409) — 쌓인 숫자가 다른 속성의 것과 섞이지 않는다", async () => {
  const { collectProperty } = await import("../site-visibility/collect.mjs");
  const { post, store, rows } = harness();
  // D 는 어제 도메인 속성으로 연결만 됐고 아직 숫자가 없다(자료 첫 날 없음)
  await post({ action: "connect", id: D }, { searchConsole: fakeGoogle({ sites: [domainEntry("example-d.co.kr")], final: null }), nowMs: SAMPLE_NOW_MS - 86_400_000 });
  assert.deepEqual([(await store.getProperty(D)).google_site, (await store.getProperty(D)).data_from], ["sc-domain:example-d.co.kr", null]);
  // [연결 확인]을 다시 눌렀다. 구글 목록에는 이제 주소 접두어 속성만 있다(교체 대상). 목록을 기다리는 사이 정기 수집이 도메인 속성의 첫 숫자를 저장했다.
  const cron = fakeGoogle({ daily: { "2026-12-18": 10, "2026-12-19": 40, "2026-12-20": 60 } });
  const list = fakeGoogle({ sites: [prefixEntry("example-d.co.kr")], daily: { "2026-12-20": 999 } });
  let collected = null;
  const google = { ...list, calls: list.calls, listSites: async () => {
    collected = await collectProperty({ store, searchConsole: cron, property: await store.getProperty(D), todayKst: SAMPLE_TODAY, nowMs: SAMPLE_NOW_MS, onlyIfDue: true });
    return list.listSites();
  } };
  const switched = await post({ action: "connect", id: D }, { searchConsole: google, nowMs: SAMPLE_NOW_MS + MINUTE });
  assert.deepEqual([collected.ok, collected.newDays], [true, 3]);
  assert.deepEqual([switched.status, switched.body], [409, CHANGED]);
  assert.deepEqual(list.calls, ["listSites"], "접두어 속성의 숫자를 읽지 않는다");
  const saved = await store.getProperty(D);
  assert.deepEqual([saved.google_site, saved.google_kind, saved.data_from, saved.final_through, saved.state], ["sc-domain:example-d.co.kr", "domain", "2026-12-18", "2026-12-20", "ok"]);
  assert.deepEqual((await rows(D)).daily.filter((row) => row.scope === "all").map((row) => [row.day, row.impressions]), [["2026-12-18", 10], ["2026-12-19", 40], ["2026-12-20", 60]]);
  // 다시 누르면 이제 '숫자를 받은 곳'으로 읽는다: 쓰던 속성이 목록에 없으니 '권한 필요'로 두고 속성·숫자는 그대로
  const again = await post({ action: "connect", id: D }, { searchConsole: list, nowMs: SAMPLE_NOW_MS + 2 * MINUTE });
  assert.deepEqual([again.status, again.body.result, again.body.site.state, again.body.site.err, again.body.site.googleSite, (await rows(D)).daily.length],
    [200, "perm", "perm", "주소 다름 · 12월 23일부터", "sc-domain:example-d.co.kr", 3]);
});

test("유일 조건 오류(23505)를 '이미 등록된 홈페이지'로 읽는 것은 주소를 정하는 동작(add·address·connect·match)뿐이다. 다른 동작에서는 일반 실패다", async () => {
  const { post, call, store } = harness();
  const duplicate = { ok: false, message: "이미 등록된 홈페이지입니다." };
  const failure = { ok: false, message: "처리하지 못했습니다. 잠시 뒤 다시 시도해 주세요." };
  const throwing = (name) => new Proxy(store, { get: (target, key) => (key === name ? async () => { throw new StoreError(UNIQUE_VIOLATION); } : target[key]) });
  const google = fakeGoogle({ sites: [prefixEntry("www.example-d.co.kr")] });
  await store.connectSite(D, "example-d.co.kr", null, { connect_tried: true });
  for (const [body, broken, override] of [
    [{ action: "add", clientId: null, site: "example-own.co.kr" }, "insertProperty", {}],
    [{ action: "address", id: D, site: "example-new.co.kr" }, "changeAddress", {}],
    [{ action: "connect", id: D }, "connectSite", { searchConsole: google }],
    [{ action: "match", id: D }, "connectSite", { searchConsole: google }], // 구글에 등록된 주소(www)로 바꾸려는데 그 주소가 이미 있다
  ]) {
    const refused = await post(body, { store: throwing(broken), ...override });
    assert.deepEqual([refused.status, refused.body], [409, duplicate], body.action);
  }
  for (const [body, broken] of [
    [{ action: "logs-save", id: A, date: SAMPLE_TODAY, entries: [{ ai: "챗GPT", q: "질문", name: 1 }] }, "saveLogs"],
    [{ action: "questions-save", id: A, questions: ["질문"] }, "saveQuestions"],
    [{ action: "work-save", id: A, work: { d: SAMPLE_TODAY, t: "작업", done: true } }, "saveWork"],
    [{ action: "check-exclude", id: A, key: "제목" }, "setCheckExcluded"],
    [{ action: "pause", id: A }, "updateProperty"],
    [{ action: "erase", id: A, name: "예시 광고주 A" }, "deleteProperty"],
  ]) {
    const failed = await post(body, { store: throwing(broken) });
    assert.deepEqual([failed.status, failed.body], [500, failure], body.action);
  }
  const listed = await call("GET", undefined, OWNER, { store: throwing("listProperties") });
  assert.deepEqual([listed.status, listed.body], [500, failure]);
  // 실제로 겹치는 경우: 주소가 다르다고 나온 곳을 구글 주소(www)로 바꾸려는데, 그 사이 다른 홈페이지가 그 주소로 등록됐다
  await store.insertProperty({ client_id: null, label: "우리 홈페이지", site_host: "www.example-d.co.kr", state: "perm" });
  const matched = await post({ action: "match", id: D }, { searchConsole: google });
  assert.deepEqual([matched.status, matched.body, (await store.getProperty(D)).site_host, (await store.getProperty(D)).google_site], [409, duplicate, "example-d.co.kr", null]);
});

test("같은 옛 줄을 읽은 [다시 수집]·[다시 점검] 두 요청이 차례로 들어와도 두 번째는 구글·홈페이지에 묻지 않는다(409 '방금 …')", async () => {
  const { post, store, rows } = harness();
  // 둘째 요청은 첫 요청이 끝나기 전에 그 홈페이지 줄을 읽어 두었다(낡은 줄). 그 뒤에 읽는 것(작업 표를 쥔 뒤의 다시 읽기)은 지금 값이다.
  const staleFirstRead = async (id) => {
    const stale = await store.getProperty(id);
    let reads = 0;
    return new Proxy(store, { get: (target, name) => (name === "getProperty" ? async (...args) => { reads += 1; return reads === 1 ? stale : target.getProperty(...args); } : target[name]) });
  };
  const stored = Object.fromEntries((await rows(A)).daily.filter((row) => row.scope === "all").map((row) => [row.day, row.impressions]));
  const late = await staleFirstRead(A);
  const first = await post({ action: "recollect", id: A }, { searchConsole: fakeGoogle({ daily: stored }) });
  assert.deepEqual([first.status, first.body.collected], [200, true]);
  const google = fakeGoogle({ daily: stored });
  const second = await post({ action: "recollect", id: A }, { searchConsole: google, store: late, nowMs: SAMPLE_NOW_MS + 2_000 });
  assert.deepEqual([second.status, second.body, google.calls], [409, { ok: false, message: "방금 수집했습니다. 1분 뒤 다시 눌러 주세요." }, []]);
  assert.equal((await store.getProperty(A)).collect_tried_at, new Date(SAMPLE_NOW_MS).toISOString(), "둘째 요청은 아무것도 적지 않았다");

  const findings = CHECK_KEYS.map((key) => ({ key, status: "ok", code: "", where: "", count: null }));
  const lateCheck = await staleFirstRead(A);
  const checked = await post({ action: "recheck", id: A }, { checkHomepage: async () => ({ findings }) });
  assert.equal(checked.status, 200);
  let visits = 0;
  const again = await post({ action: "recheck", id: A }, { checkHomepage: async () => { visits += 1; return { findings }; }, store: lateCheck, nowMs: SAMPLE_NOW_MS + 2_000 });
  assert.deepEqual([again.status, again.body, visits], [409, { ok: false, message: "방금 점검했습니다. 1분 뒤 다시 눌러 주세요." }, 0]);
  // 1분이 지나면 낡은 줄을 읽고 들어와도 된다
  const later = await staleFirstRead(A);
  const fine = await post({ action: "recheck", id: A }, { checkHomepage: async () => { visits += 1; return { findings }; }, store: later, nowMs: SAMPLE_NOW_MS + 60_000 });
  assert.deepEqual([fine.status, visits], [200, 1]);
  // 먼저 들어온 요청이 늦게 처리되면 저장된 시도 시각이 그 요청의 '지금'보다 조금 뒤다 → 그래도 '방금'이다(사전 검사·표를 쥔 뒤의 검사 모두).
  // 아주 먼 미래 시각(시계가 틀린 값)은 막지 않는다.
  const setTried = (values) => held(store, A, (token) => store.patchRun(A, token, values));
  const at = (ahead) => new Date(SAMPLE_NOW_MS + ahead).toISOString();
  for (const [ahead, status] of [[1_000, 409], [59_999, 409], [300_000, 200]]) {
    assert.equal(await setTried({ collect_tried_at: at(ahead), check_tried_at: at(ahead) }), true);
    // 사전 검사에서 걸리면 작업 표도 쥐지 않는다(begun 이 늘지 않는다)
    let begun = 0;
    const counting = new Proxy(store, { get: (target, name) => (name === "beginRun" ? async (...args) => { begun += 1; return target.beginRun(...args); } : target[name]) });
    const early = fakeGoogle({ daily: stored });
    const pressed = await post({ action: "recollect", id: A }, { searchConsole: early, store: counting });
    assert.deepEqual([pressed.status, early.calls.length > 0, begun], [status, status === 200, status === 200 ? 1 : 0], `수집: 지금 + ${ahead}ms`);
    if (status === 409) assert.equal(pressed.body.message, "방금 수집했습니다. 1분 뒤 다시 눌러 주세요.");
    let touched = 0;
    begun = 0;
    const rechecked = await post({ action: "recheck", id: A }, { checkHomepage: async () => { touched += 1; return { findings }; }, store: counting });
    assert.deepEqual([rechecked.status, touched, begun], [status, status === 200 ? 1 : 0, status === 200 ? 1 : 0], `점검: 지금 + ${ahead}ms`);
    if (status === 409) assert.equal(rechecked.body.message, "방금 점검했습니다. 1분 뒤 다시 눌러 주세요.");
  }
  // 낡은 줄을 읽고 들어온 요청(사전 검사는 통과)도 표를 쥔 뒤의 검사에서 같은 규칙으로 막힌다
  await setTried({ collect_tried_at: "2026-12-22T06:00:00+09:00" });
  const staleAgain = await staleFirstRead(A);
  await setTried({ collect_tried_at: at(1_000) });
  const ahead = fakeGoogle({ daily: stored });
  const blocked = await post({ action: "recollect", id: A }, { searchConsole: ahead, store: staleAgain });
  assert.deepEqual([blocked.status, blocked.body.message, ahead.calls], [409, "방금 수집했습니다. 1분 뒤 다시 눌러 주세요.", []]);
  await setTried({ collect_tried_at: "2026-12-22T06:00:00+09:00" });
  // [연결 확인]이 도는 수집은 이 규칙을 보지 않는다(방금 수집한 곳도 연결을 확인하면 숫자를 다시 읽는다)
  const connected = fakeGoogle({ sites: [domainEntry("example-a.co.kr")], daily: stored });
  const confirm = await post({ action: "connect", id: A }, { searchConsole: connected, nowMs: SAMPLE_NOW_MS + 3_000 });
  assert.deepEqual([confirm.status, confirm.body.result, connected.calls.slice(0, 2)], [200, "ok", ["listSites", "daily:all"]]);
});

// ───────── 챗GPT·제미나이 매일 묻기(대표 승인 2026-12-27): 찾는 이름·질문 저장, 켜기, 끄기, 화면 자료

const AI_OFF = { engines: [], questions: [], rivals: {}, sites: {}, changes: [] };
const autoOf = async (call, id) => (await call("GET")).body.sites.find((site) => site.id === id).auto;

test("매일 묻기: GET 은 곳마다 auto 와 모두가 함께 쓰는 aiBalance 를 싣고, 표를 만들기 전에도 화면은 열린다", async () => {
  const { store, call } = harness(sampleSeed(), { aiTopup: "https://billing.example.com/topup" });
  await store.saveQuestions(B, []);
  const { body } = await call("GET");
  assert.deepEqual(body.aiBalance, { state: "ok", since: "", topup: "https://billing.example.com/topup" });
  assert.deepEqual(body.sites[0].auto, { names: ["예시 광고주 A"], stopReason: "", stopped: "", state: "off", ...AI_OFF }, "찾는 이름을 정하기 전에는 광고주 이름");
  assert.equal(body.sites[1].auto.state, "noquestion");

  // 충전 금액이 떨어진 날을 싣는다. 금액 자체는 싣지 않는다.
  await store.saveAiAccount({ balance: 0.004, state: "out", out_since: "2026-12-22" });
  const out = await call("GET");
  assert.deepEqual(out.body.aiBalance, { state: "out", since: "2026-12-22", topup: "https://billing.example.com/topup" });
  assert.equal(out.text.includes("0.004"), false);

  // 대표가 SQL 을 실행하기 전(표 없음): 다른 화면은 그대로 열리고 매일 묻기는 '시작 전'이다.
  const missing = { ...store, listAiSettings: async () => { throw new StoreError("42P01"); } };
  const early = await call("GET", undefined, OWNER, { store: missing });
  assert.equal(early.status, 200);
  assert.deepEqual([early.body.sites.length, early.body.sites[0].auto.state, early.body.aiBalance.state], [6, "off", "ok"]);
  const on = await call("POST", { action: "auto-on", id: A }, OWNER, { store: missing, aiReady: () => true });
  assert.deepEqual([on.status, on.body], [409, { ok: false, code: "SITE_VISIBILITY_NOT_READY", message: "DB 표를 만들기 전입니다." }]);
  // 다른 DB 오류는 숨기지 않고 실패로 답한다.
  const broken = { ...store, listAiAsks: async () => { throw new StoreError("57014"); } };
  assert.equal((await call("GET", undefined, OWNER, { store: broken })).status, 500);
});

test("auto-setup: 찾는 이름과 질문을 함께 저장하고, 거절할 때는 고칠 칸(field)을 알려 준다", async () => {
  const { store, post, rows } = harness();
  const saved = await post({ action: "auto-setup", id: A, names: [" 예시가구 ", "Example Furniture"], questions: ["원목 식탁 추천해줘", "", "식탁 잘 만드는 곳 알려줘"] });
  assert.deepEqual([saved.status, saved.body.ok, saved.body.message], [200, true, "저장했습니다."]);
  assert.deepEqual(saved.body.site.questions, ["원목 식탁 추천해줘", "식탁 잘 만드는 곳 알려줘"]);
  assert.deepEqual(saved.body.site.auto, { names: ["예시가구", "Example Furniture"], stopReason: "", stopped: "", state: "off", ...AI_OFF }, "저장만으로는 켜지지 않는다");
  assert.deepEqual((await store.listAiSettings([A])).map((row) => [row.names, row.state]), [[["예시가구", "Example Furniture"], "off"]]);
  assert.equal((await rows(A)).logs.length > 0, true, "직접 확인 기록은 그대로다");

  for (const [input, message, field] of [
    [{ names: [], questions: ["원목 식탁 추천해줘"] }, "찾는 이름을 1~5개 적어 주세요.", "names"],
    [{ names: "예시가구", questions: ["원목 식탁 추천해줘"] }, "찾는 이름을 1~5개 적어 주세요.", "names"],
    [{ names: ["예시가구"], questions: [] }, "질문을 1~5개 적어 주세요.", 0],
    [{ names: ["예시가구"] }, "질문을 1~5개 적어 주세요.", 0],
    [{ names: ["예시가구"], questions: ["원목 식탁 추천해줘", "예시 가구 어때?"] }, "질문에서 업체 이름을 빼 주세요.", 1],
    [{ names: ["예시가구"], questions: ["문의 hello@example.com"] }, "질문에서 전화번호·이메일을 빼 주세요.", 0],
    [{ names: ["예시가구"], questions: ["가", "가"] }, "같은 질문은 한 번만 넣어 주세요.", 1],
  ]) {
    // eslint-disable-next-line no-await-in-loop
    const refused = await post({ action: "auto-setup", id: A, ...input });
    assert.deepEqual([refused.status, refused.body], [400, { ok: false, message, field }], message);
  }
  assert.deepEqual((await rows(A)).questions.map((row) => row.question), ["원목 식탁 추천해줘", "식탁 잘 만드는 곳 알려줘"], "거절된 요청은 아무것도 바꾸지 않는다");
});

test("auto-on · auto-off: 질문·찾는 이름·수집 업체 값이 있어야 켜지고, 끄면 그날부터 묻지 않는다", async () => {
  const { store, call, post } = harness(sampleSeed(), { aiReady: () => true });
  // 광고주 홈페이지: 찾는 이름을 정하지 않았으면 광고주 이름으로 켠다.
  const on = await post({ action: "auto-on", id: A });
  assert.deepEqual([on.status, on.body.message, on.body.site.auto.state, on.body.site.auto.names], [200, "켰습니다.", "on", ["예시 광고주 A"]]);
  assert.deepEqual([on.body.site.auto.next, on.body.site.auto.nextSlot, on.body.site.auto.days], [SAMPLE_TODAY, "pm", 0], "09:00 에 켰다: 첫 실행은 오늘 오후");
  assert.deepEqual((await store.listAiSettings([A])).map((row) => [row.state, row.names, row.stopped_on, row.started_at]), [["on", ["예시 광고주 A"], null, new Date(SAMPLE_NOW_MS).toISOString()]]);
  assert.deepEqual((await post({ action: "auto-on", id: A })).body.message, "켜져 있습니다.", "다시 눌러도 그대로다");

  // 켜져 있는 동안 질문은 바깥으로 나간다: 손으로 고치는 질문에도 같은 검사를 한다.
  const named = await post({ action: "questions-save", id: A, questions: ["예시 광고주 A 후기"] });
  assert.deepEqual([named.status, named.body], [400, { ok: false, message: "질문에서 업체 이름을 빼 주세요." }]);
  assert.equal((await post({ action: "questions-save", id: B, questions: ["예시 광고주 B 후기"] })).status, 200, "켜지 않은 곳의 질문은 예전 그대로 받는다");
  // 그렇게 넣어 둔 질문이 있으면 켤 수 없다.
  assert.deepEqual((await post({ action: "auto-on", id: B })).body, { ok: false, message: "질문에서 업체 이름을 빼 주세요." });

  const off = await post({ action: "auto-off", id: A });
  assert.deepEqual([off.status, off.body.message], [200, "껐습니다. 지난 숫자는 남아 있습니다."]);
  assert.deepEqual(off.body.site.auto, { names: ["예시 광고주 A"], stopReason: "user", stopped: SAMPLE_TODAY, state: "off", ...AI_OFF }, "첫 답을 받기 전에 껐다");
  assert.deepEqual((await post({ action: "auto-off", id: A })).body, { ok: false, message: "이미 꺼져 있습니다." });
  assert.equal((await post({ action: "auto-off", id: C_ID })).status, 409, "켠 적 없는 곳");
  const again = await post({ action: "auto-on", id: A });
  assert.deepEqual([again.body.site.auto.state, (await store.listAiSettings([A]))[0].stopped_on], ["on", null]);

  // 켤 수 없는 경우
  await store.saveQuestions(D, []);
  assert.deepEqual((await post({ action: "auto-on", id: D })).body, { ok: false, message: "먼저 질문을 정해 주세요." });
  await store.updateProperty(E, { paused: true });
  assert.deepEqual((await post({ action: "auto-on", id: E })).body, { ok: false, message: "수집을 멈춘 홈페이지입니다." });
  const noKey = await call("POST", { action: "auto-on", id: C_ID }, OWNER, { aiReady: () => false });
  assert.deepEqual([noKey.status, noKey.body], [409, { ok: false, message: "수집 업체 값을 넣기 전이라 켤 수 없습니다." }]);
  assert.equal((await store.listAiSettings([C_ID])).length, 0);

  // 우리 홈페이지는 이름표('우리 홈페이지')가 업체 이름이 아니다: 찾는 이름을 적어야 켤 수 있다.
  const own = (await post({ action: "add", clientId: null, site: "example-own.co.kr" })).body.site;
  assert.deepEqual([own.name, own.auto.names, own.auto.state], [OUR_SITE_LABEL, [], "noquestion"]);
  await store.saveQuestions(own.id, ["마케팅 대행사 추천해줘"]);
  assert.deepEqual((await post({ action: "auto-on", id: own.id })).body, { ok: false, message: "찾는 이름을 먼저 적어 주세요." });
  await post({ action: "auto-setup", id: own.id, names: ["예시랩스"], questions: ["마케팅 대행사 추천해줘"] });
  assert.equal((await post({ action: "auto-on", id: own.id })).body.site.auto.state, "on");
});

test("매일 묻기 화면 자료: 받은 답의 숫자와 펼쳐 볼 원문을 싣고, 끈 뒤에도 지난 숫자는 남는다", async () => {
  const { store, call, post } = harness(sampleSeed(), { aiReady: () => true });
  const question = "원목 식탁 추천해줘";
  await post({ action: "auto-setup", id: A, names: ["예시가구"], questions: [question] });
  await post({ action: "auto-on", id: A });
  const made = await store.insertAiAsks(["chatgpt", "gemini"].map((ai) => ({ property_id: A, day: "2026-12-22", slot: "pm", ai, question, attempt: 0 })));
  await store.insertAiAsks([{ property_id: B, day: "2026-12-22", slot: "pm", ai: "chatgpt", question, attempt: 0 }]); // 다른 곳의 줄은 섞이지 않는다
  for (const row of made) {
    // eslint-disable-next-line no-await-in-loop
    await store.updateAiAsk(row.id, "queued", {
      status: "done", named: row.ai === "chatgpt", cited: false, sources_ok: true, model: "판-1", excerpt: "예시가구를 추천합니다.",
      answer: `${row.ai} 가 한 답 원문`, sources: [{ url: "https://blog.example.com/1", domain: "blog.example.com" }], brands: ["예시가구", "보기공방"],
    });
  }
  const auto = await autoOf(call, A);
  assert.deepEqual([auto.state, auto.from, auto.to, auto.days, auto.next], ["on", "2026-12-22", SAMPLE_TODAY, 2, undefined]);
  assert.deepEqual(auto.engines.map((engine) => [engine.id, engine.got, engine.name]), [["chatgpt", 1, { n: 1, d: 1 }], ["gemini", 1, { n: 0, d: 1 }]]);
  assert.deepEqual(auto.questions[0].samples.map((sample) => [sample.ai, sample.at, sample.slot, sample.text, sample.named]),
    [["chatgpt", "2026-12-22", "pm", "chatgpt 가 한 답 원문", true], ["gemini", "2026-12-22", "pm", "gemini 가 한 답 원문", false]]);
  assert.deepEqual(auto.rivals.chatgpt, [{ name: "예시가구", n: 1, d: 1, me: true }, { name: "보기공방", n: 1, d: 1 }]);
  assert.equal((await autoOf(call, B)).state, "off");

  const off = (await post({ action: "auto-off", id: A })).body.site.auto;
  assert.deepEqual([off.state, off.stopReason, off.stopped, off.engines[0].name], ["stopped", "user", SAMPLE_TODAY, { n: 1, d: 1 }]);
  // 질문을 바꾸면 바꾼 질문은 처음부터 다시 센다(지난 줄은 지우지 않는다).
  await post({ action: "auto-setup", id: A, names: ["예시가구"], questions: ["식탁 잘 만드는 곳 알려줘"] });
  const changed = await autoOf(call, A);
  assert.deepEqual([changed.state, changed.stopReason, changed.engines], ["off", "user", []]);
  assert.equal((await store.listAiAsks([A], "2000-01-01")).length, 2);
});

test("매일 묻기: 질문에 등록한 홈페이지 주소·실제 광고주 이름이 들어 있으면 저장·켜기·고치기 어디서도 받지 않는다", async () => {
  const { store, post } = harness(sampleSeed(), { aiReady: () => true });
  // 찾는 이름은 별칭만 적었다. 실제 광고주 이름('예시 광고주 A')과 등록한 주소(example-a.co.kr)는 그래도 막는다.
  for (const [question, message] of [
    ["예시 광고주 A 후기 알려줘", "질문에서 업체 이름을 빼 주세요."],
    ["example-a.co.kr 어때?", "질문에서 홈페이지 주소를 빼 주세요."],
    ["https://blog.example.com 요약해줘", "질문에서 홈페이지 주소를 빼 주세요."],
    ["문의 1588-1234", "질문에서 전화번호·이메일을 빼 주세요."],
  ]) {
    // eslint-disable-next-line no-await-in-loop
    const refused = await post({ action: "auto-setup", id: A, names: ["에이가구"], questions: ["원목 식탁 추천해줘", question] });
    assert.deepEqual([refused.status, refused.body], [400, { ok: false, message, field: 1 }], question);
  }
  assert.equal((await store.listAiSettings([A])).length, 0, "거절된 요청은 설정을 만들지 않는다");
  // 손으로 넣어 둔 질문에 주소가 있으면 켤 수 없고, 켜진 뒤에는 그런 질문으로 고칠 수 없다.
  await store.saveQuestions(B, ["example-b.co.kr 후기"]);
  assert.deepEqual((await post({ action: "auto-on", id: B })).body, { ok: false, message: "질문에서 홈페이지 주소를 빼 주세요." });
  await post({ action: "auto-on", id: A });
  assert.deepEqual((await post({ action: "questions-save", id: A, questions: ["www.example-a.co.kr 어때?"] })).body, { ok: false, message: "질문에서 홈페이지 주소를 빼 주세요." });
});

test("auto-setup: 질문 저장이 실패하면 이름도 되돌리고, 찾는 이름을 바꾸면 받아 둔 답을 새 이름으로 다시 센다", async () => {
  const { store, call, post } = harness(sampleSeed(), { aiReady: () => true });
  const question = "원목 식탁 추천해줘";
  await post({ action: "auto-setup", id: A, names: ["예시가구"], questions: [question] });
  await post({ action: "auto-on", id: A });
  const made = await store.insertAiAsks(["chatgpt", "gemini"].map((ai) => ({ property_id: A, day: "2026-12-22", slot: "pm", ai, question, attempt: 0 })));
  for (const row of made) {
    // eslint-disable-next-line no-await-in-loop
    await store.updateAiAsk(row.id, "queued", { status: "sent", vendor_id: `task-${row.ai}` });
    // eslint-disable-next-line no-await-in-loop
    await store.updateAiAsk(row.id, "sent", {
      status: "done", named: row.ai === "chatgpt", cited: false, sources_ok: true, excerpt: "첫 문장입니다.",
      answer: row.ai === "chatgpt" ? "첫 문장입니다. 예시가구를 추천합니다." : "첫 문장입니다. Example Furniture 가 좋습니다.", sources: [], brands: [],
    });
  }
  const counts = async () => (await autoOf(call, A)).engines.map((engine) => engine.name.n);
  assert.deepEqual(await counts(), [1, 0]);

  // 질문 저장이 실패한다: 이름만 바뀐 설정이 남지 않는다.
  const broken = { ...store, saveQuestions: async () => { throw new StoreError("57014"); } };
  const failed = await call("POST", { action: "auto-setup", id: A, names: ["다른이름"], questions: [question] }, OWNER, { store: broken });
  assert.equal(failed.status, 500);
  assert.deepEqual((await store.listAiSettings([A]))[0].names, ["예시가구"]);
  assert.deepEqual(await counts(), [1, 0], "답도 다시 세지 않았다");

  // 별칭을 더한다: 제미나이 답도 '이름 나옴'이 된다.
  await post({ action: "auto-setup", id: A, names: ["예시가구", "Example Furniture"], questions: [question] });
  assert.deepEqual(await counts(), [1, 1]);
  // 이름을 통째로 바꾼다: 옛 이름으로 센 답은 더는 세지 않는다.
  const renamed = await post({ action: "auto-setup", id: A, names: ["Example Furniture"], questions: [question] });
  assert.deepEqual(renamed.body.site.auto.engines.map((engine) => engine.name.n), [0, 1]);
  // 판정이 도중에 끊겨 어긋난 줄이 남았어도(이름은 이미 바뀜), 같은 이름으로 다시 저장하면 마저 맞춰진다.
  const stale = (await store.listAiAsks([A], "2000-01-01")).find((row) => row.ai === "gemini");
  await store.updateAiAsk(stale.id, "done", { named: false });
  assert.deepEqual(await counts(), [0, 0]);
  await post({ action: "auto-setup", id: A, names: ["Example Furniture"], questions: [question] });
  assert.deepEqual(await counts(), [0, 1]);
  // 처음 정하는 곳에서 질문 저장이 실패하면 이름도 남기지 않는다.
  const first = await call("POST", { action: "auto-setup", id: B, names: ["비가구"], questions: ["캠핑 의자 추천해줘"] }, OWNER, { store: broken });
  assert.equal(first.status, 500);
  assert.deepEqual((await store.listAiSettings([B])).map((row) => [row.names, row.state]), [[[], "off"]]);
  assert.deepEqual((await autoOf(call, B)).names, ["예시 광고주 B"], "정하기 전 모양 그대로다");
});

test("매일 묻기: 광고주 이름이 찾는 이름으로 쓸 수 없는 모양이면 기본값으로 쓰지 않고 먼저 적게 한다", async () => {
  const seed = sampleSeed();
  seed.clients.find((row) => row.id === sampleClientId("c")).name = "씨";
  const { post, call } = harness(seed, { aiReady: () => true });
  assert.deepEqual((await autoOf(call, C_ID)).names, []);
  assert.deepEqual((await post({ action: "auto-on", id: C_ID })).body, { ok: false, message: "찾는 이름을 먼저 적어 주세요." });
});
