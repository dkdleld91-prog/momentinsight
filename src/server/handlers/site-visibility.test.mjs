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

function request(method, body, { role, ownerCode, path = "/api/site-visibility", headers = {}, raw } = OWNER) {
  const all = new Headers(headers);
  if (role) all.set("x-mi-session-role", role);
  if (ownerCode) all.set("x-mi-owner-agency-code", ownerCode);
  if (body !== undefined && !all.has("content-type")) all.set("content-type", "application/json");
  return new Request(`https://insight.momentlabs.co.kr${path}`, { method, headers: all, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
}

const googleError = (code) => Object.assign(new Error(`구글이 보낸 글 ${code} ${SECRET}`), { name: "SearchConsoleError", code });

// 명세 4장 모양의 가짜 구글. final: 구글이 확정이라고 알린 마지막 날(그다음 날부터 '집계 중'). null 이면 답의 앞뒤가 안 맞아 모르는 경우.
function fakeGoogle({ sites = [], configured = true, listError = null, daily = {}, final = "2026-12-20", dailyError = null } = {}) {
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
      const days = scope === "ai" ? [] : Object.keys(daily).filter((day) => day <= final).sort();
      const rows = days.filter((day) => day >= start && day <= end).map((day) => ({ day, impressions: daily[day], clicks: 0, position: 5 }));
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
  assert.deepEqual(Object.keys(body), ["ok", "today", "ais", "google", "stage", "advertisers", "sites"]);
  assert.deepEqual([body.ok, body.today, body.google, body.stage], [true, SAMPLE_TODAY, { configured: true }, { publicEnabled: false }]);
  assert.deepEqual(body.ais, ["챗GPT", "퍼플렉시티", "제미나이", "네이버 AI 브리핑"]);
  assert.deepEqual(body.advertisers, [{ id: "00000002-0000-4000-8000-000000000091", name: "예시 광고주 가" }, { id: "00000002-0000-4000-8000-000000000093", name: "예시 광고주 하" }],
    "홈페이지가 이미 있는 6곳과 멈춤·보관 상태는 빠진다");
  const expected = sampleExpected().clients;
  assert.equal(body.sites.length, 6);
  for (const [index, want] of expected.entries()) {
    const site = body.sites[index];
    assert.deepEqual(Object.keys(site), ["id", "clientId", "name", "site", "googleSite", "kind", "open", "paused", "tried", "state", "err", "run", "checkRun",
      "cur", "prev", "sum", "queries", "pages", "aipages", "checks", "excluded", "works", "questions", "logs"], want.id);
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
      assert.deepEqual([listed.status, listed.body.google], [200, { configured: false }]);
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
  // 통과: 적은 주소를 소문자로, 경로는 남긴다(목업과 같다). 물음표·샵 뒤는 버린다.
  assert.deepEqual(checkAddress("  https://WWW.Example-C.co.kr/Shop/?a=1#top ", others), { site: "www.example-c.co.kr/shop/" });
  assert.deepEqual(checkAddress("example-c.co.kr", others), { site: "example-c.co.kr" });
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

  const added = await post({ action: "add", clientId: G, site: "Example-G.co.kr", consent: true });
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

test("구글 속성 고르기: 도메인 속성이 덮으면 ok, 접두어는 호스트가 같아야 ok, www 만 다르면 mismatch", () => {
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
  for (const [code, result, message] of [["timeout", "error", "구글 응답 없음"], ["quota", "error", "구글 응답 없음"], ["permission_denied", "error", "구글 권한 없음"],
    ["auth_failed", "unconfigured", "구글 연결 설정 전입니다."], ["not_configured", "unconfigured", "구글 연결 설정 전입니다."]]) {
    const failed = await post({ action: "connect", id: B }, { searchConsole: fakeGoogle({ listError: googleError(code) }) });
    assert.deepEqual([failed.status, failed.body.ok, failed.body.result, failed.body.message, failed.body.site.state], [200, true, result, message, "ok"], code);
    assert.equal(failed.text.includes(SECRET) || failed.text.includes("구글이 보낸 글"), false, code);
  }
  await store.updateProperty(B, { paused: true });
  assert.equal((await post({ action: "connect", id: B })).status, 409);
});

test("응답에 열쇠·구글 원문·DB 가 준 글이 없다", async () => {
  const { post, call, store } = harness();
  // 구글 모듈이 예상 밖 오류를 던져도 고정 문구만
  const thrown = await post({ action: "recollect", id: A }, { searchConsole: { configured: true, queryDaily: async () => { throw new Error(`Bearer ya29.${SECRET} https://www.googleapis.com/webmasters`); } } });
  assert.deepEqual([thrown.status, thrown.body], [500, { ok: false, message: "처리하지 못했습니다. 잠시 뒤 다시 시도해 주세요." }]);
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
  const fresh = await post({ action: "recollect", id: A }, { searchConsole: fakeGoogle({ final: "2026-12-21", daily: { "2026-12-21": 50 } }) });
  assert.deepEqual([fresh.status, fresh.body.ok, fresh.body.collected, fresh.body.message], [200, true, true, "새로 확정된 숫자 1일치를 가져왔습니다."]);
  assert.deepEqual([fresh.body.site.cur.at(-1), fresh.body.site.run], [{ d: "2026-12-21", imp: 50, clk: 0, ai: 0, aic: 0, pos: 5 }, "오늘 09:00"]);
  assert.equal((await rows(A)).daily.length, before + 1);
  const nothing = await post({ action: "recollect", id: A }, { searchConsole: fakeGoogle({ final: "2026-12-21", daily: { "2026-12-21": 50 } }) });
  assert.deepEqual([nothing.body.message, (await rows(A)).daily.length], ["새로 확정된 숫자가 없습니다.", before + 1]);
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
  const fixed = await post({ action: "recheck", id: A }, { checkHomepage: async () => ({ pages: [], findings: findings() }) });
  assert.deepEqual([fixed.body.message, fixed.body.site.checks.bad, fixed.body.site.checks.ok.length], ["다시 점검했습니다. 달라진 항목 3개.", [], 7]);
  const restored = await post({ action: "check-restore", id: A, key: "큰 제목" });
  assert.deepEqual([restored.body.message, restored.body.site.excluded], ["큰 제목 항목을 복원했습니다.", ["접속"]]);

  // 점검하지 못하면 지난 결과를 그대로 둔다(정상으로 바꾸지 않는다). 5xx 가 아니다.
  const before = (await post({ action: "recheck", id: E }, { checkHomepage: async () => { throw new Error("<html>홈페이지에서 온 글</html>"); } }));
  assert.deepEqual([before.status, before.body.ok, before.body.message], [200, false, "점검하지 못했습니다. 잠시 뒤 다시 시도해 주세요."]);
  assert.deepEqual([before.body.site.checks.bad.length, before.body.site.checkRun, before.text.includes("<html>")], [3, "오늘 06:24", false]);
  const partial = await post({ action: "recheck", id: E }, { checkHomepage: async () => ({ findings: findings().slice(0, 6) }) });
  assert.deepEqual([partial.body.ok, partial.body.site.checks.bad.length], [false, 3]);
  // 오늘은 전부 '확인 못 함'(홈페이지가 안 열림): 어제의 '고칠 것' 3개와 처음 발견일은 그대로, 정상이던 4개만 '확인 못 함'이 된다
  const down = await post({ action: "recheck", id: E }, { checkHomepage: async () => ({ pages: [], findings: CHECK_KEYS.map((key) => ({ key, status: "unknown", code: "", where: "", count: null, reason: "connect" })) }) });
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
