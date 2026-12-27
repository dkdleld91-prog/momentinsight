import assert from "node:assert/strict";
import test from "node:test";

import { requiresCodeSession } from "../session-gate.mjs";
import { createSearchConsole } from "../site-visibility/google.mjs";
import { StoreError, createMemoryStore } from "../site-visibility/store.mjs";
import { kstDay } from "../site-visibility/summary.mjs";
import {
  SITE_VISIBILITY_CRON_PATH,
  handleSiteVisibilityCronRequest,
  runSiteVisibilityCron,
} from "./site-visibility-cron.mjs";

// '검색·AI 노출' 매일 수집 크론. 구글·홈페이지는 가짜를 넣는다(실제 요청 없음). 예시 주소만 쓴다.

const NOW_MS = Date.parse("2026-12-23T06:10:00+09:00");
const TODAY = kstDay(NOW_MS);
const URL_ = `https://insight.momentlabs.co.kr${SITE_VISIBILITY_CRON_PATH}`;
const ENV = { CRON_SECRET: "cron-test-secret" };
const CHECK_KEYS = ["접속", "검색 허용", "제목", "큰 제목", "검색용 정보", "자주 묻는 질문", "사이트맵"];

function property(letter, extra = {}) {
  const n = "abcdefgh".indexOf(letter) + 1;
  return {
    id: `10000000-0000-4000-8000-00000000000${n}`,
    client_id: null,
    label: `예시 홈페이지 ${letter.toUpperCase()}`,
    site_host: `example-${letter}.co.kr`,
    google_site: `sc-domain:example-${letter}.co.kr`,
    google_kind: "domain",
    state: "ok",
    paused: false,
    created_at: `2026-12-0${n}T00:00:00.000Z`,
    ...extra,
  };
}

// 구글 가짜: 호출을 세고, 곳마다 정해 둔 답을 준다.
function fakeSearchConsole(plan = {}, { configured = true } = {}) {
  const calls = [];
  const answer = (site) => plan[site] ?? "rows";
  return {
    calls,
    configured,
    async listSites() { return []; },
    async queryDaily({ site, scope }) {
      calls.push(`daily:${scope}:${site}`);
      const kind = answer(site);
      if (kind === "down") throw Object.assign(new Error("search_console_failed"), { code: "network" });
      if (kind === "denied") throw Object.assign(new Error("search_console_failed"), { code: "permission_denied" });
      const rows = kind === "empty" || scope === "ai" ? [] : [
        { day: "2026-12-19", impressions: 40, clicks: 2, position: 11.5 },
        { day: "2026-12-20", impressions: 44, clicks: 3, position: 10.25 },
      ];
      return { rows, finalThrough: rows.length ? "2026-12-20" : null, firstIncomplete: null, googleToday: "2026-12-22", unsure: false };
    },
    async queryItems({ site, kind }) {
      calls.push(`items:${kind}:${site}`);
      return [];
    },
  };
}

function fakeChecker(plan = {}) {
  const calls = [];
  const check = async ({ host }) => {
    calls.push(host);
    if (plan[host] === "throw") throw new Error("boom");
    return { pages: 1, findings: CHECK_KEYS.map((key) => ({ key, status: "ok", code: "", where: "", count: null })) };
  };
  check.calls = calls;
  return check;
}

const request = (init = {}) => new Request(URL_, { method: "POST", ...init });
const withSecret = (init = {}) => request({ ...init, headers: { authorization: "Bearer cron-test-secret", ...(init.headers || {}) } });

test("크론 경로는 비밀키가 있어야 하고 로그인 문지기 밖이다", async () => {
  assert.equal(requiresCodeSession(new Request(URL_)), false);
  const store = createMemoryStore({ properties: [property("a")] });
  const deps = { env: ENV, store, searchConsole: fakeSearchConsole(), checkHomepage: fakeChecker(), nowMs: NOW_MS };
  assert.equal((await handleSiteVisibilityCronRequest(request(), {}, deps)).status, 401);
  assert.equal((await handleSiteVisibilityCronRequest(request({ headers: { authorization: "Bearer nope" } }), {}, deps)).status, 401);
  assert.equal((await handleSiteVisibilityCronRequest(withSecret({ method: "PUT" }), {}, deps)).status, 405);
  assert.equal(deps.searchConsole.calls.length, 0, "거절한 요청은 구글에 묻지 않는다");
  assert.equal(deps.checkHomepage.calls.length, 0);
  const ok = await handleSiteVisibilityCronRequest(withSecret(), {}, deps);
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).ok, true);
  // 비밀키가 서버에 없으면 누구도 통과하지 못한다
  assert.equal((await handleSiteVisibilityCronRequest(withSecret(), {}, { ...deps, env: {} })).status, 401);
});

test("연결된 곳은 수집하고, 멈춘 곳은 건너뛰고, 연결 전인 곳은 점검만 한다 — 응답에는 건수와 고정 코드뿐", async () => {
  const store = createMemoryStore({ properties: [
    property("a"),
    property("b", { paused: true }),
    property("c", { google_site: null, google_kind: null, state: "perm" }),
    property("d"),
    property("e"),
  ] });
  const searchConsole = fakeSearchConsole({ "sc-domain:example-d.co.kr": "down", "sc-domain:example-e.co.kr": "empty" });
  const checkHomepage = fakeChecker();
  const summary = await runSiteVisibilityCron({ store, searchConsole, checkHomepage, nowMs: NOW_MS });
  assert.equal(summary.ok, true);
  assert.equal(summary.configured, true);
  assert.equal(summary.sites, 4, "멈춘 곳은 세지 않는다");
  assert.equal(summary.collected, 1);
  assert.equal(summary.noNew, 1, "구글이 줄을 주지 않은 곳은 실패가 아니다");
  assert.equal(summary.failed, 1);
  assert.deepEqual(summary.codes, { google_no_response: 1 });
  assert.equal(summary.checks, 4);
  assert.equal(summary.checkFailed, 0);
  assert.equal(summary.remaining, 0);
  assert.ok(!searchConsole.calls.some((call) => call.includes("example-b") || call.includes("example-c")), "멈춘 곳·연결 전인 곳은 구글에 묻지 않는다");
  assert.deepEqual([...checkHomepage.calls].sort(), ["example-a.co.kr", "example-c.co.kr", "example-d.co.kr", "example-e.co.kr"]);
  const text = JSON.stringify(summary);
  assert.doesNotMatch(text, /example|예시|sc-domain|co\.kr/u, "주소·이름이 응답에 없다");
  // 실패한 곳은 기록을 남기고 오류 상태가 된다. 성공한 곳은 숫자가 저장된다.
  const after = Object.fromEntries((await store.listProperties()).map((row) => [row.site_host, row]));
  assert.equal(after["example-d.co.kr"].state, "error");
  assert.equal(after["example-a.co.kr"].state, "ok");
  assert.equal(after["example-a.co.kr"].final_through >= "2026-12-20", true);
  assert.equal(after["example-b.co.kr"].collect_tried_at, undefined);
});

test("같은 날 다시 불러도 구글과 홈페이지에 다시 묻지 않는다(하루 한 번)", async () => {
  const store = createMemoryStore({ properties: [property("a"), property("d")] });
  const searchConsole = fakeSearchConsole({ "sc-domain:example-d.co.kr": "down" });
  const checkHomepage = fakeChecker({ "example-d.co.kr": "throw" });
  const first = await runSiteVisibilityCron({ store, searchConsole, checkHomepage, nowMs: NOW_MS });
  assert.equal(first.failed, 1);
  assert.equal(first.checkFailed, 1);
  const googleCalls = searchConsole.calls.length;
  const checkCalls = checkHomepage.calls.length;
  const second = await runSiteVisibilityCron({ store, searchConsole, checkHomepage, nowMs: NOW_MS + 60 * 60 * 1000 });
  assert.equal(searchConsole.calls.length, googleCalls, "실패한 곳도 같은 날 다시 묻지 않는다");
  assert.equal(checkHomepage.calls.length, checkCalls, "점검이 끊긴 곳도 같은 날 다시 접속하지 않는다");
  assert.deepEqual(
    { collected: second.collected, noNew: second.noNew, failed: second.failed, checks: second.checks, checkFailed: second.checkFailed, remaining: second.remaining },
    { collected: 0, noNew: 0, failed: 0, checks: 0, checkFailed: 0, remaining: 0 },
  );
  // 다음 날에는 다시 한다
  const nextDay = await runSiteVisibilityCron({ store, searchConsole, checkHomepage, nowMs: NOW_MS + 24 * 60 * 60 * 1000 });
  assert.ok(searchConsole.calls.length > googleCalls);
  assert.equal(nextDay.checks + nextDay.checkFailed, 2);
});

test("시간이 모자라면 멈추고 남은 곳 수를 알려 주며, 이어서 부르면 남은 곳만 한다", async () => {
  const store = createMemoryStore({ properties: ["a", "b", "c", "d"].map((letter) => property(letter)) });
  const searchConsole = fakeSearchConsole();
  const checkHomepage = fakeChecker();
  let now = 0;
  // 한 곳을 수집하거나 점검할 때마다(작업 표를 쥘 때마다) 100초가 흐른 것으로 친다.
  const slowStore = new Proxy(store, { get: (target, key) => (key === "beginRun"
    ? async (...args) => { now += 100_000; return target.beginRun(...args); }
    : target[key]) });
  const first = await runSiteVisibilityCron({ store: slowStore, searchConsole, checkHomepage, nowMs: NOW_MS, clock: () => now, budgetMs: 200_000 });
  assert.ok(first.remaining > 0, "남은 곳이 있다");
  assert.ok(first.collected + first.noNew >= 1);
  let rounds = 1;
  let last = first;
  while (last.remaining > 0 && rounds < 10) {
    now = 0;
    last = await runSiteVisibilityCron({ store: slowStore, searchConsole, checkHomepage, nowMs: NOW_MS + rounds * 60_000, clock: () => now, budgetMs: 200_000 });
    rounds += 1;
  }
  assert.equal(last.remaining, 0);
  assert.ok(rounds > 1 && rounds < 10);
  // 네 곳 모두 한 번씩만 수집·점검됐다
  const dailyAll = searchConsole.calls.filter((call) => call.startsWith("daily:all:"));
  assert.equal(new Set(dailyAll).size, 4);
  assert.equal(dailyAll.length, 4);
  assert.equal(checkHomepage.calls.length, 4);
  assert.equal(new Set(checkHomepage.calls).size, 4);
});

test("열쇠가 없으면 configured:false 로 알리고, 한 곳에서 난 내부 오류는 그 곳만 실패로 센다", async () => {
  const store = createMemoryStore({ properties: [property("a"), property("d")] });
  const unconfigured = fakeSearchConsole({}, { configured: false });
  unconfigured.queryDaily = async () => { throw Object.assign(new Error("search_console_failed"), { code: "not_configured" }); };
  const first = await runSiteVisibilityCron({ store, searchConsole: unconfigured, checkHomepage: fakeChecker(), nowMs: NOW_MS });
  assert.equal(first.configured, false);
  assert.equal(first.failed, 2);
  assert.deepEqual(first.codes, { google_unconfigured: 2 });

  const store2 = createMemoryStore({ properties: [property("a"), property("d")] });
  const searchConsole = fakeSearchConsole();
  const original = searchConsole.queryDaily;
  searchConsole.queryDaily = async (args) => {
    if (args.site.includes("example-a")) throw new TypeError("caller bug with secret-looking text sk_live_abcdef");
    return original(args);
  };
  const second = await runSiteVisibilityCron({ store: store2, searchConsole, checkHomepage: fakeChecker(), nowMs: NOW_MS });
  assert.equal(second.failed, 1);
  assert.equal(second.collected, 1, "다른 곳은 계속 수집한다");
  assert.doesNotMatch(JSON.stringify(second), /sk_live|caller bug/u, "오류 글은 응답에 없다");
  assert.ok(Object.keys(second.codes).every((code) => /^[a-z_]+$/u.test(code)));
});

test("표를 만들기 전이면 실패가 아니라 ready:false 로 답하고, 다른 DB 오류는 500 이다", async () => {
  const calls = [];
  const missing = (code) => ({ listProperties: async () => { calls.push(code); throw new StoreError(code); } });
  const searchConsole = fakeSearchConsole();
  const checkHomepage = fakeChecker();
  for (const code of ["42P01", "PGRST205"]) {
    const summary = await runSiteVisibilityCron({ store: missing(code), searchConsole, checkHomepage, nowMs: NOW_MS });
    assert.equal(summary.ok, true);
    assert.equal(summary.ready, false);
    assert.equal(summary.sites, 0);
    assert.equal(summary.remaining, 0);
  }
  assert.equal(searchConsole.calls.length, 0, "구글을 부르지 않는다");
  assert.equal(checkHomepage.calls.length, 0, "홈페이지를 열지 않는다");

  const post = (store) => handleSiteVisibilityCronRequest(
    new Request(URL_, { method: "POST", headers: { authorization: `Bearer ${ENV.CRON_SECRET}` } }),
    { supabaseAdmin: null },
    { env: ENV, store, searchConsole, checkHomepage, nowMs: NOW_MS },
  );
  const notReady = await post(missing("PGRST205"));
  assert.equal(notReady.status, 200);
  assert.equal((await notReady.json()).ready, false);
  // 열이 빠졌거나(42703) 권한이 없으면(42501) 준비 전이 아니라 오류다 — 조용히 넘어가지 않는다.
  for (const code of ["42703", "42501", ""]) {
    const failed = await post(missing(code));
    assert.equal(failed.status, 500);
    assert.equal((await failed.json()).ok, false);
  }
  const ready = await runSiteVisibilityCron({ store: createMemoryStore({ properties: [] }), searchConsole, checkHomepage, nowMs: NOW_MS });
  assert.equal(ready.ready, true);
});

test("다른 실행이 돌고 있는 곳은 '남은 곳'으로 세고, 그 실행이 끝난 뒤 다시 부르면 한다(그날 빠지지 않는다)", async () => {
  const store = createMemoryStore({ properties: [property("a"), property("d")] });
  const searchConsole = fakeSearchConsole();
  const checkHomepage = fakeChecker();
  const A = property("a").id;
  // 손으로 누른 수집·점검이 A 의 작업 표를 쥐고 있다
  const token = await store.beginRun(A, 120, NOW_MS);
  assert.equal(typeof token, "string");
  const first = await runSiteVisibilityCron({ store, searchConsole, checkHomepage, nowMs: NOW_MS + 1000 });
  assert.equal(first.busy, 2, "A 의 수집과 점검");
  assert.equal(first.remaining, 2);
  assert.equal(first.failed, 0);
  assert.equal(first.checkFailed, 0);
  assert.equal(first.collected, 1, "다른 곳은 그대로 한다");
  assert.equal(first.checks, 1);
  assert.ok(!searchConsole.calls.some((call) => call.includes("example-a")), "쥐지 못한 곳은 구글에 묻지 않는다");
  assert.deepEqual(checkHomepage.calls, ["example-d.co.kr"]);
  const held = await store.getProperty(A);
  assert.equal(held.collect_tried_at ?? null, null, "시도 시각을 적지 않는다 — 다음 부름에서 다시 고른다");
  assert.equal(held.check_tried_at ?? null, null);
  // 그 실행이 끝났다. 1분 뒤 다시 부르면 남은 곳만 한다.
  await store.endRun(A, token);
  const second = await runSiteVisibilityCron({ store, searchConsole, checkHomepage, nowMs: NOW_MS + 61_000 });
  assert.deepEqual(
    { busy: second.busy, remaining: second.remaining, collected: second.collected, checks: second.checks },
    { busy: 0, remaining: 0, collected: 1, checks: 1 },
  );
  assert.deepEqual(checkHomepage.calls, ["example-d.co.kr", "example-a.co.kr"]);
});

test("시작도 못 한 곳(작업 표를 쥐는 호출이 실패)은 시도 시각을 적지 않고 '남은 곳'으로 센다", async () => {
  const store = createMemoryStore({ properties: [property("a")] });
  const searchConsole = fakeSearchConsole();
  const checkHomepage = fakeChecker();
  let down = true;
  const flaky = new Proxy(store, { get: (target, key) => (key === "beginRun"
    ? async (...args) => { if (down) throw new StoreError("08006"); return target.beginRun(...args); }
    : target[key]) });
  const first = await runSiteVisibilityCron({ store: flaky, searchConsole, checkHomepage, nowMs: NOW_MS });
  assert.deepEqual(
    { notStarted: first.notStarted, remaining: first.remaining, failed: first.failed, checkFailed: first.checkFailed },
    { notStarted: 2, remaining: 2, failed: 0, checkFailed: 0 },
  );
  assert.equal(searchConsole.calls.length, 0);
  assert.equal(checkHomepage.calls.length, 0);
  const row = await store.getProperty(property("a").id);
  assert.equal(row.collect_tried_at ?? null, null);
  assert.equal(row.check_tried_at ?? null, null);
  down = false;
  const second = await runSiteVisibilityCron({ store: flaky, searchConsole, checkHomepage, nowMs: NOW_MS + 61_000 });
  assert.deepEqual({ notStarted: second.notStarted, remaining: second.remaining, collected: second.collected, checks: second.checks }, { notStarted: 0, remaining: 0, collected: 1, checks: 1 });
});

test("고르는 사이 손으로 누른 실행이 먼저 끝낸 곳은 다시 묻지 않는다(건너뜀)", async () => {
  const store = createMemoryStore({ properties: [property("a")] });
  const searchConsole = fakeSearchConsole();
  const checkHomepage = fakeChecker();
  const A = property("a").id;
  // 크론이 목록을 읽은 직후(고른 뒤) 손으로 누른 수집·점검이 끝났다고 친다: 목록은 옛 줄을 주고, 그 뒤 저장소에는 오늘 시도 시각이 있다.
  let listed = false;
  const racing = new Proxy(store, { get: (target, key) => (key === "listProperties"
    ? async () => {
      const rows = await target.listProperties();
      if (!listed) {
        listed = true;
        const stamp = new Date(NOW_MS).toISOString();
        await target.updateProperty(A, { collect_tried_at: stamp, check_tried_at: stamp });
      }
      return rows;
    }
    : target[key]) });
  const summary = await runSiteVisibilityCron({ store: racing, searchConsole, checkHomepage, nowMs: NOW_MS + 5000 });
  assert.deepEqual(
    { skipped: summary.skipped, collected: summary.collected, noNew: summary.noNew, checks: summary.checks, remaining: summary.remaining },
    { skipped: 2, collected: 0, noNew: 0, checks: 0, remaining: 0 },
  );
  assert.equal(searchConsole.calls.length, 0);
  assert.equal(checkHomepage.calls.length, 0);
});

// 아직 구글에 연결하지 않은 홈페이지 한 곳(수집 대상 0, 점검 대상 1)을 정기 점검하는 동안 총관리자가 연결을 끝낸 경우를 만든다.
// 연결은 저장되고, 손으로 누른 첫 수집은 점검이 작업 표를 쥐고 있어 '수집·점검 중'으로 밀렸다.
function connectDuringCheck() {
  const C = property("c", { google_site: null, google_kind: null, state: "perm" });
  const store = createMemoryStore({ properties: [C] });
  const searchConsole = fakeSearchConsole();
  const checkHomepage = async ({ host }) => {
    checkHomepage.calls.push(host);
    assert.equal(await store.connectSite(C.id, C.site_host, null, { connect_tried: true, google_site: `sc-domain:${C.site_host}`, google_kind: "domain", state: "ok" }), true);
    return { pages: 1, findings: CHECK_KEYS.map((key) => ({ key, status: "ok", code: "", where: "", count: null })) };
  };
  checkHomepage.calls = [];
  return { C, store, searchConsole, checkHomepage };
}

test("점검이 도는 사이 처음 연결된 곳은 같은 부름에서 바로 첫 수집을 한다(마지막 부름이어도 그날 빠지지 않는다)", async () => {
  const { store, searchConsole, checkHomepage } = connectDuringCheck();
  const summary = await runSiteVisibilityCron({ store, searchConsole, checkHomepage, nowMs: NOW_MS });
  assert.deepEqual(
    { checks: summary.checks, collected: summary.collected, failed: summary.failed, busy: summary.busy, remaining: summary.remaining },
    { checks: 1, collected: 1, failed: 0, busy: 0, remaining: 0 },
  );
  assert.equal(checkHomepage.calls.length, 1, "점검은 한 번만");
  assert.equal(searchConsole.calls.filter((call) => call.startsWith("daily:all:")).length, 1, "구글 날짜 조회는 한 번만");
  // 다시 불러도 바깥에 다시 묻지 않는다
  const calls = searchConsole.calls.length;
  const again = await runSiteVisibilityCron({ store, searchConsole, checkHomepage, nowMs: NOW_MS + 61_000 });
  assert.deepEqual({ collected: again.collected, checks: again.checks, remaining: again.remaining }, { collected: 0, checks: 0, remaining: 0 });
  assert.equal(searchConsole.calls.length, calls);
});

test("점검 뒤 시간이 남지 않았으면 새로 연결된 곳은 '남은 곳'으로 알리고, 다시 부르면 첫 수집을 한다", async () => {
  const { store, searchConsole, checkHomepage } = connectDuringCheck();
  let now = 0;
  // 점검 한 곳에 시간을 다 쓴 것으로 친다(작업 표를 쥘 때 200초가 흐름).
  const slow = new Proxy(store, { get: (target, key) => (key === "beginRun"
    ? async (...args) => { now += 200_000; return target.beginRun(...args); }
    : target[key]) });
  const first = await runSiteVisibilityCron({ store: slow, searchConsole, checkHomepage, nowMs: NOW_MS, clock: () => now, budgetMs: 180_000 });
  assert.deepEqual({ checks: first.checks, collected: first.collected, remaining: first.remaining }, { checks: 1, collected: 0, remaining: 1 });
  assert.equal(searchConsole.calls.length, 0);
  const second = await runSiteVisibilityCron({ store, searchConsole, checkHomepage, nowMs: NOW_MS + 61_000 });
  assert.deepEqual({ collected: second.collected, checks: second.checks, skipped: second.skipped, remaining: second.remaining }, { collected: 1, checks: 0, skipped: 0, remaining: 0 });
  assert.equal(checkHomepage.calls.length, 1, "점검은 한 번만");
});

// n 번째부터 m 번째까지의 목록 읽기를 실패시킨다(1 = 크론의 첫 읽기).
function failReads(store, from, to) {
  let reads = 0;
  return new Proxy(store, { get: (target, key) => (key === "listProperties"
    ? async () => { reads += 1; if (reads >= from && reads <= to) throw new StoreError("08006"); return target.listProperties(); }
    : target[key]) });
}

test("끝에서 목록을 한 번 못 읽어도 다시 읽어 정확히 세고, 두 번 다 못 읽으면 한 번 더 부르게 한다", async () => {
  // 한 번 실패: 다시 읽어 정확히 센다(끝난 일을 다시 부르지 않는다)
  const once = createMemoryStore({ properties: [property("a")] });
  const done = await runSiteVisibilityCron({ store: failReads(once, 2, 2), searchConsole: fakeSearchConsole(), checkHomepage: fakeChecker(), nowMs: NOW_MS });
  assert.deepEqual({ collected: done.collected, checks: done.checks, remaining: done.remaining }, { collected: 1, checks: 1, remaining: 0 });
  // 두 번 다 실패: 무엇이 남았는지 모른다 → 적어도 1. 다시 부르면 이미 한 곳은 바깥에 다시 묻지 않고 0 으로 끝난다.
  const twice = createMemoryStore({ properties: [property("a")] });
  const searchConsole = fakeSearchConsole();
  const checkHomepage = fakeChecker();
  const flaky = failReads(twice, 2, 3);
  const first = await runSiteVisibilityCron({ store: flaky, searchConsole, checkHomepage, nowMs: NOW_MS });
  assert.deepEqual({ collected: first.collected, checks: first.checks, remaining: first.remaining }, { collected: 1, checks: 1, remaining: 1 });
  const googleCalls = searchConsole.calls.length;
  const second = await runSiteVisibilityCron({ store: flaky, searchConsole, checkHomepage, nowMs: NOW_MS + 61_000 });
  assert.equal(second.remaining, 0);
  assert.equal(searchConsole.calls.length, googleCalls);
  assert.equal(checkHomepage.calls.length, 1);
});

test("도는 사이 멈춤이 풀린 곳: 끝에서 목록을 못 읽어도 그날 빠지지 않는다(한 번 더 부르면 수집·점검한다)", async () => {
  const P = property("a", { paused: true });
  const store = createMemoryStore({ properties: [P] });
  const searchConsole = fakeSearchConsole();
  const checkHomepage = fakeChecker();
  // 크론이 첫 목록(멈춘 곳뿐 → 할 일 0)을 읽은 직후 총관리자가 멈춤을 풀었고, 끝의 다시 읽기는 두 번 다 실패했다.
  let reads = 0;
  const racing = new Proxy(store, { get: (target, key) => (key === "listProperties"
    ? async () => {
      reads += 1;
      if (reads === 1) { const rows = await target.listProperties(); await target.updateProperty(P.id, { paused: false }); return rows; }
      if (reads <= 3) throw new StoreError("08006");
      return target.listProperties();
    }
    : target[key]) });
  const first = await runSiteVisibilityCron({ store: racing, searchConsole, checkHomepage, nowMs: NOW_MS });
  assert.deepEqual({ sites: first.sites, collected: first.collected, checks: first.checks, remaining: first.remaining }, { sites: 0, collected: 0, checks: 0, remaining: 1 });
  const second = await runSiteVisibilityCron({ store: racing, searchConsole, checkHomepage, nowMs: NOW_MS + 61_000 });
  assert.deepEqual({ collected: second.collected, checks: second.checks, remaining: second.remaining }, { collected: 1, checks: 1, remaining: 0 });
  // 다시 읽기가 되는 날에는 같은 부름에서 바로 수집하고, 점검은 남은 곳으로 알린다
  const store2 = createMemoryStore({ properties: [P] });
  let reads2 = 0;
  const racing2 = new Proxy(store2, { get: (target, key) => (key === "listProperties"
    ? async () => {
      reads2 += 1;
      const rows = await target.listProperties();
      if (reads2 === 1) await target.updateProperty(P.id, { paused: false });
      return rows;
    }
    : target[key]) });
  const same = await runSiteVisibilityCron({ store: racing2, searchConsole: fakeSearchConsole(), checkHomepage: fakeChecker(), nowMs: NOW_MS });
  assert.deepEqual({ collected: same.collected, checks: same.checks, remaining: same.remaining }, { collected: 1, checks: 0, remaining: 1 });
});

test("바깥에 물은 뒤 결과를 저장하지 못한 곳은 그 자리에서 실패로 알린다 — 끝의 목록 읽기가 실패해도 조용히 성공으로 끝나지 않는다", async () => {
  // 저장이 거절된다(도는 사이 다른 실행이 작업 표를 가져간 것과 같은 결과). 끝의 목록 다시 읽기는 되는 날과 두 번 다 안 되는 날 모두.
  for (const lastReadFails of [false, true]) {
    for (const [refusedCall, expected] of [
      ["applyDaily", { failed: 1, checkFailed: 0 }],
      ["applyChecks", { failed: 0, checkFailed: 1 }],
    ]) {
      const store = createMemoryStore({ properties: [property("a")] });
      const refusing = new Proxy(store, { get: (target, key) => (key === refusedCall ? async () => false : target[key]) });
      const summary = await runSiteVisibilityCron({
        store: lastReadFails ? failReads(refusing, 2, 3) : refusing,
        searchConsole: fakeSearchConsole(), checkHomepage: fakeChecker(), nowMs: NOW_MS,
      });
      const label = `${refusedCall} · 끝 읽기 ${lastReadFails ? "실패" : "정상"}`;
      assert.deepEqual({ failed: summary.failed, checkFailed: summary.checkFailed, changed: summary.changed }, { ...expected, changed: 0 }, label);
      assert.deepEqual(summary.codes, { changed: 1 }, label);
    }
  }
});

test("바깥에 묻기 전에 취소된 곳(그 사이 지워짐)은 실패가 아니다 — 다시 할 일로도 남지 않는다", async () => {
  const A = property("a");
  const store = createMemoryStore({ properties: [A] });
  const searchConsole = fakeSearchConsole();
  const checkHomepage = fakeChecker();
  // 크론이 첫 목록을 읽은 직후 총관리자가 그 홈페이지 기록을 지웠다.
  let listed = false;
  const racing = new Proxy(store, { get: (target, key) => (key === "listProperties"
    ? async () => {
      const rows = await target.listProperties();
      if (!listed) { listed = true; await target.deleteProperty(A.id); }
      return rows;
    }
    : target[key]) });
  const summary = await runSiteVisibilityCron({ store: racing, searchConsole, checkHomepage, nowMs: NOW_MS });
  assert.deepEqual(
    { failed: summary.failed, checkFailed: summary.checkFailed, notStarted: summary.notStarted, remaining: summary.remaining, codes: summary.codes },
    { failed: 0, checkFailed: 0, notStarted: 0, remaining: 0, codes: {} },
  );
  assert.equal(searchConsole.calls.length, 0);
  assert.equal(checkHomepage.calls.length, 0);
});

test("바깥에 묻기 전에 취소된 곳(도는 사이 주소가 바뀜)은 실패로 세지 않고, 다시 부르면 새 주소로 한다", async () => {
  const C = property("c", { google_site: null, google_kind: null, state: "perm" });
  const store = createMemoryStore({ properties: [C] });
  const checkHomepage = fakeChecker();
  // 점검이 작업 표를 쥔 직후 총관리자가 주소를 바꿨다(작업 표가 무효가 된다).
  let moved = false;
  const racing = new Proxy(store, { get: (target, key) => (key === "beginRun"
    ? async (...args) => {
      const token = await target.beginRun(...args);
      if (!moved) { moved = true; assert.equal(await target.changeAddress(C.id, C.site_host, "example-new.co.kr", true), true); }
      return token;
    }
    : target[key]) });
  const first = await runSiteVisibilityCron({ store: racing, searchConsole: fakeSearchConsole(), checkHomepage, nowMs: NOW_MS });
  assert.deepEqual(
    { changed: first.changed, checkFailed: first.checkFailed, failed: first.failed, remaining: first.remaining, codes: first.codes },
    { changed: 1, checkFailed: 0, failed: 0, remaining: 1, codes: {} },
  );
  assert.equal(checkHomepage.calls.length, 0, "옛 주소를 열지 않는다");
  const second = await runSiteVisibilityCron({ store: racing, searchConsole: fakeSearchConsole(), checkHomepage, nowMs: NOW_MS + 61_000 });
  assert.deepEqual({ checks: second.checks, changed: second.changed, remaining: second.remaining }, { checks: 1, changed: 0, remaining: 0 });
  assert.deepEqual(checkHomepage.calls, ["example-new.co.kr"]);
});

test("남은 곳을 다시 세지 못하면(끝에서 목록을 못 읽음) 도는 동안 센 값을 쓴다", async () => {
  const store = createMemoryStore({ properties: [property("a")] });
  const token = await store.beginRun(property("a").id, 120, NOW_MS);
  assert.equal(typeof token, "string");
  let reads = 0;
  const flaky = new Proxy(store, { get: (target, key) => (key === "listProperties"
    ? async () => { reads += 1; if (reads > 1) throw new StoreError("08006"); return target.listProperties(); }
    : target[key]) });
  const summary = await runSiteVisibilityCron({ store: flaky, searchConsole: fakeSearchConsole(), checkHomepage: fakeChecker(), nowMs: NOW_MS + 1000 });
  assert.equal(summary.ok, true);
  assert.equal(summary.busy, 2);
  assert.equal(summary.remaining, 2);
});

test("실제 구글 모듈과 같은 모양(얼려 둔 객체)으로도 수집한다 — 감싸는 과정에서 깨지지 않는다", async () => {
  // 실제 모듈은 Object.freeze 한 객체를 돌려준다. 열쇠가 없어도 모양은 같다.
  const real = createSearchConsole({ credentials: "" });
  assert.equal(Object.isFrozen(real), true);
  assert.deepEqual(Object.keys(real).sort(), ["account", "configured", "listSites", "queryDaily", "queryItems"]);
  // 같은 모양으로 얼린 가짜: 수집이 끝까지 간다
  const frozen = Object.freeze(fakeSearchConsole());
  const store = createMemoryStore({ properties: [property("a")] });
  const summary = await runSiteVisibilityCron({ store, searchConsole: frozen, checkHomepage: fakeChecker(), nowMs: NOW_MS });
  assert.deepEqual(
    { collected: summary.collected, failed: summary.failed, notStarted: summary.notStarted, checks: summary.checks, remaining: summary.remaining, codes: summary.codes },
    { collected: 1, failed: 0, notStarted: 0, checks: 1, remaining: 0, codes: {} },
  );
  assert.ok(frozen.calls.some((call) => call.startsWith("daily:all:")));
  // 열쇠가 없는 실제 모듈: 깨지지 않고 '구글 연결 설정 전'으로 센다(구글에 묻지 않는다)
  const store2 = createMemoryStore({ properties: [property("a")] });
  const unconfigured = await runSiteVisibilityCron({ store: store2, searchConsole: real, checkHomepage: fakeChecker(), nowMs: NOW_MS });
  assert.equal(unconfigured.configured, false);
  assert.deepEqual({ failed: unconfigured.failed, notStarted: unconfigured.notStarted, codes: unconfigured.codes }, { failed: 1, notStarted: 0, codes: { google_unconfigured: 1 } });
});

// ───────── 챗GPT·제미나이 매일 묻기(?part=ai, 대표 승인 2026-12-27). 수집 업체는 가짜를 넣는다.

const AI_URL = `${URL_}?part=ai`;
const aiRequest = (init = {}) => new Request(AI_URL, { method: "POST", headers: { authorization: "Bearer cron-test-secret" }, ...init });
function fakeAiVendor({ configured = true } = {}) {
  const calls = [];
  let serial = 0;
  return {
    calls,
    configured,
    async balance() {
      calls.push("balance");
      return 1;
    },
    async post(ai, asks) {
      calls.push(`post:${ai}:${asks.length}`);
      return asks.map((ask) => ({ id: ask.id, vendorId: `task-${String(serial += 1).padStart(6, "0")}`, cost: 0.0012 }));
    },
    async get(ai, vendorId) {
      calls.push(`get:${ai}`);
      return { id: vendorId, state: "done", keyword: null, text: "예시가구 공방을 추천합니다. 보기공방도 있습니다.", sources: [{ url: "https://example-a.co.kr/", domain: "example-a.co.kr" }], brands: ai === "chatgpt" ? ["보기공방"] : [], model: "판-1", sourcesOk: true, cost: 0 };
    },
  };
}
const aiSeed = () => {
  const site = property("a");
  return {
    properties: [site],
    questions: [{ property_id: site.id, position: 1, question: "원목 식탁 추천해줘" }],
    aiSettings: [{ property_id: site.id, names: ["예시가구"], state: "on", stopped_on: null, started_at: null }],
  };
};

test("?part=ai 는 매일 묻기만 한다: 비밀키가 있어야 하고, 구글·홈페이지에는 묻지 않으며, 응답에는 건수와 고정 부호뿐이다", async () => {
  const store = createMemoryStore(aiSeed());
  const aiVendor = fakeAiVendor();
  const deps = { env: ENV, store, searchConsole: fakeSearchConsole(), checkHomepage: fakeChecker(), aiVendor, nowMs: NOW_MS, clock: () => 0 };
  assert.equal((await handleSiteVisibilityCronRequest(new Request(AI_URL, { method: "POST" }), {}, deps)).status, 401);
  assert.equal(aiVendor.calls.length, 0, "거절한 요청은 업체에 묻지 않는다");

  const first = await handleSiteVisibilityCronRequest(aiRequest(), {}, deps);
  const text = await first.text();
  assert.equal(first.status, 200);
  assert.deepEqual(JSON.parse(text), { ok: true, part: "ai", ready: true, configured: true, busy: false, day: TODAY, slot: "am", sites: 1, asked: 2, received: 0, failed: 0, missed: 0, waiting: 2, unsent: false, blocked: 0, idle: 0, balance: "ok", capped: 0, codes: {} });
  assert.deepEqual(aiVendor.calls, ["balance", "post:chatgpt:1", "post:gemini:1"]);
  for (const secret of ["원목", "예시가구", "example-a", "task-", "0.0012"]) assert.equal(text.includes(secret), false, secret);
  assert.deepEqual([deps.searchConsole.calls.length, deps.checkHomepage.calls.length], [0, 0]);

  // 1분 뒤 답만 받으러 다시 부른다(&poll=1): 새로 보내지 않고 금액도 묻지 않는다.
  const pollRequest = new Request(`${AI_URL}&poll=1`, { method: "POST", headers: { authorization: "Bearer cron-test-secret" } });
  const second = await (await handleSiteVisibilityCronRequest(pollRequest, {}, { ...deps, nowMs: NOW_MS + 60_000 })).json();
  assert.deepEqual([second.asked, second.received, second.waiting], [0, 2, 0]);
  assert.deepEqual(aiVendor.calls.slice(3), ["get:chatgpt", "get:gemini"]);
  // 오후에 답만 받으러 부르면(&poll=1) 오후 묶음을 보내지 않는다. part=ai 만으로 부르면 보낸다.
  const evening = NOW_MS + 12 * 3_600_000;
  const later = new Request(`${AI_URL}&poll=1`, { method: "POST", headers: { authorization: "Bearer cron-test-secret" } });
  assert.equal((await (await handleSiteVisibilityCronRequest(later, {}, { ...deps, nowMs: evening })).json()).asked, 0);
  // 다시 보내 보는 부름이 처음 부름의 묶음(오전)을 알려 줬는데 이미 오후다: 오후 묶음을 대신 보내지 않고 못 보냈다고 답한다.
  const pinned = new Request(`${AI_URL}&day=${TODAY}&slot=am`, { method: "POST", headers: { authorization: "Bearer cron-test-secret" } });
  const moved = await (await handleSiteVisibilityCronRequest(pinned, {}, { ...deps, nowMs: evening })).json();
  assert.deepEqual([moved.asked, moved.unsent, moved.slot], [0, true, "pm"]);
  // 모양이 틀린 day·slot 은 없는 것으로 본다(그냥 보낸다).
  const odd = new Request(`${AI_URL}&day=내일&slot=noon`, { method: "POST", headers: { authorization: "Bearer cron-test-secret" } });
  assert.equal((await (await handleSiteVisibilityCronRequest(odd, {}, { ...deps, nowMs: evening })).json()).asked, 2);
  const rows = (await store.listAiAsks([property("a").id], "2000-01-01")).filter((row) => row.slot === "am");
  assert.deepEqual(rows.map((row) => [row.ai, row.slot, row.status, row.named, row.cited, row.brands]), [
    ["chatgpt", "am", "done", true, true, ["보기공방"]], ["gemini", "am", "done", true, true, ["보기공방"]],
  ]);

  // part 가 없는 부름(구글 수집·점검)은 업체에 묻지 않는다.
  const before = aiVendor.calls.length;
  const plain = await (await handleSiteVisibilityCronRequest(withSecret(), {}, deps)).json();
  assert.equal(Object.hasOwn(plain, "asked"), false);
  assert.equal(aiVendor.calls.length, before);
});

test("?part=ai: 업체 값을 넣기 전·표를 만들기 전은 실패가 아니고, DB 오류는 글 없이 500 이다", async () => {
  const store = createMemoryStore(aiSeed());
  const base = { env: ENV, store, nowMs: NOW_MS, clock: () => 0 };
  const unset = await (await handleSiteVisibilityCronRequest(aiRequest(), {}, { ...base, aiVendor: fakeAiVendor({ configured: false }) })).json();
  assert.deepEqual([unset.ok, unset.ready, unset.configured, unset.sites, unset.asked], [true, true, false, 1, 0]);
  const missing = { ...store, listAiSettings: async () => { throw new StoreError("PGRST205"); } };
  const early = await (await handleSiteVisibilityCronRequest(aiRequest(), {}, { ...base, store: missing, aiVendor: fakeAiVendor() })).json();
  assert.deepEqual([early.ok, early.ready], [true, false]);
  const broken = { ...store, listAiSettings: async () => { throw new StoreError("57014", "비밀 글 원목 식탁"); } };
  const failed = await handleSiteVisibilityCronRequest(aiRequest(), {}, { ...base, store: broken, aiVendor: fakeAiVendor() });
  const body = await failed.text();
  assert.equal(failed.status, 500);
  assert.equal(body.includes("원목"), false);
});
