import assert from "node:assert/strict";
import test from "node:test";
import { collectProperty, googleErrorCode, productFinalDay, runHomepageCheck } from "./collect.mjs";
import { StoreError, createMemoryStore } from "./store.mjs";
import { CHECK_KEYS, addDays, buildSite } from "./summary.mjs";

const TODAY = "2026-12-23";
const NOW_MS = Date.parse("2026-12-23T06:10:00+09:00");
const P = "00000001-0000-4000-8000-000000000001";
const SITE = "sc-domain:example-a.co.kr";

function seedProperty(overrides = {}) {
  return {
    id: P, client_id: null, label: "우리 홈페이지", site_host: "example-a.co.kr", google_site: SITE, google_kind: "domain", state: "ok",
    error_code: null, error_since: null, is_public: false, paused: false, data_from: null, final_through: null, collected_at: null,
    collect_tried_at: null, items_at: null, checked_at: null, check_tried_at: null, ai_seen: false, ai_collected_at: null, ai_final_through: null, connect_tried: true, created_at: "2026-12-01T00:00:00.000Z", ...overrides,
  };
}
const googleError = (code) => Object.assign(new Error(`구글이 보낸 글 ${code} key=SECRET`), { name: "SearchConsoleError", code });
const span = (start, n, make) => Object.fromEntries(Array.from({ length: n }, (_, index) => [addDays(start, index), make(index)]));

// 명세 4장 모양의 가짜 구글. 진짜 모듈처럼 답한다: 줄은 마지막 확정 줄(finalThrough)까지만 주고,
// 구글이 "아직 집계 중"이라고 알린 첫날(incomplete, 알리지 않으면 null)과 구글 오늘을 함께 돌려준다.
// unsure[scope] 는 답의 앞뒤가 안 맞아 모르는 경우다(줄도 없다).
const GOOGLE_TODAY = "2026-12-22"; // 한국 12-23 아침은 태평양 시간으로 12-22
function fakeConsole({ all = {}, ai = {}, incomplete = "2026-12-21", googleToday = GOOGLE_TODAY, unsure = {}, items = {}, fail = {} } = {}) {
  const calls = [];
  return {
    calls,
    configured: true,
    async queryDaily({ site, start, end, scope }) {
      calls.push(["daily", scope, start, end, site]);
      if (fail[scope]) throw fail[scope];
      if (unsure[scope]) return { rows: [], finalThrough: null, firstIncomplete: null, googleToday, unsure: true };
      const data = scope === "all" ? all : ai;
      const before = incomplete ? addDays(incomplete, -1) : null;
      const settled = Object.keys(data).filter((day) => day < googleToday && (!before || day <= before)).sort();
      const finalThrough = settled.at(-1) ?? before; // 확정 줄이 없으면 알린 날의 전날, 그것도 없으면 null
      const rows = settled.filter((day) => day >= start && day <= end).map((day) => ({ day, ...data[day] }));
      return { rows, finalThrough, firstIncomplete: incomplete, googleToday, unsure: false };
    },
    async queryItems({ site, start, end, kind, limit }) {
      calls.push(["items", kind, start, end, limit, site]);
      if (fail[kind]) throw fail[kind];
      return (items[kind] ?? []).slice(0, limit);
    },
  };
}

async function setup(propertyOverrides = {}, rows = {}) {
  const store = createMemoryStore({ properties: [seedProperty(propertyOverrides)], ...rows });
  const collect = async (searchConsole, when = {}) => collectProperty({
    store, searchConsole, property: await store.getProperty(P), todayKst: TODAY, nowMs: NOW_MS, ...when,
  });
  const rowsOf = async () => (await store.loadSiteRows([P]))[P];
  return { store, collect, rowsOf, property: () => store.getProperty(P) };
}

const ITEMS = {
  query: [{ name: "원목 식탁", impressions: 30, clicks: 3, position: 8.2 }, { name: "맞춤 식탁", impressions: 12, clicks: 1, position: 10.6 }],
  page: [{ name: "https://example-a.co.kr/", impressions: 40, clicks: 4, position: 9.1 }],
  ai_page: [{ name: "https://example-a.co.kr/care", impressions: 7, clicks: 1 }],
};

test("처음 수집: '오늘 − 3일'까지 90일치를 묻고 날짜별 줄·목록·확정일·자료 첫 날을 적는다", async () => {
  const { collect, rowsOf, property } = await setup();
  const google = fakeConsole({
    all: span("2026-11-01", 50, (index) => ({ impressions: 10 + index, clicks: 1, position: 12.345678 })),
    ai: span("2026-11-10", 41, () => ({ impressions: 2, clicks: 1 })), // 구글 AI 답에는 순위가 없다
    items: ITEMS,
  });
  assert.deepEqual(await collect(google), { ok: true, newDays: 50, code: null, aiFailed: false, itemsFailed: false });
  assert.deepEqual(google.calls, [
    ["daily", "all", "2026-09-22", TODAY, SITE],
    ["daily", "ai", "2026-09-22", TODAY, SITE],
    ["items", "query", "2026-11-23", "2026-12-20", 100, SITE],
    ["items", "page", "2026-11-23", "2026-12-20", 50, SITE],
    ["items", "ai_page", "2026-11-23", "2026-12-20", 50, SITE],
  ]);
  assert.equal(addDays("2026-12-20", -89), "2026-09-22");
  const rows = await rowsOf();
  assert.deepEqual([rows.daily.filter((row) => row.scope === "all").length, rows.daily.filter((row) => row.scope === "ai").length], [50, 41]);
  assert.deepEqual(rows.daily.find((row) => row.day === "2026-12-20" && row.scope === "all"),
    { property_id: P, day: "2026-12-20", scope: "all", impressions: 59, clicks: 1, position: 12.345678 }); // 받은 시각(fetched_at)은 DB 가 적는다
  assert.equal(rows.daily.filter((row) => row.scope === "ai").every((row) => row.position === null), true, "AI 줄의 순위는 비운다");
  assert.deepEqual(rows.items.map((row) => [row.kind, row.rank, row.name, row.impressions, row.position, row.range_start, row.range_end]), [
    ["query", 1, "원목 식탁", 30, 8.2, "2026-11-23", "2026-12-20"], ["page", 1, "https://example-a.co.kr/", 40, 9.1, "2026-11-23", "2026-12-20"],
    ["ai_page", 1, "https://example-a.co.kr/care", 7, null, "2026-11-23", "2026-12-20"], ["query", 2, "맞춤 식탁", 12, 10.6, "2026-11-23", "2026-12-20"],
  ]);
  const saved = await property();
  assert.deepEqual([saved.state, saved.error_code, saved.final_through, saved.data_from, saved.ai_seen], ["ok", null, "2026-12-20", "2026-11-01", true]);
  assert.deepEqual([saved.collected_at, saved.collect_tried_at, saved.items_at], Array(3).fill(new Date(NOW_MS).toISOString()));
  // 화면까지: 순위 없는 AI 줄이 '그중 AI'로 들어가고 AI 쪽 목록의 순위는 없다
  const site = buildSite({ property: saved, ...rows }, { todayKst: TODAY, nowMs: NOW_MS });
  assert.deepEqual([site.state, site.run, site.sum.cur.days, site.sum.cur.ai, site.sum.cur.aic, site.sum.aiNone], ["ok", "오늘 06:10", 28, 56, 28, false]);
  assert.deepEqual([site.sum.compare, site.sum.why, site.prev.filter((row) => row.pre).length], [false, "비교는 12월 26일 자료부터", 6]);
  assert.deepEqual(site.aipages, [{ n: "https://example-a.co.kr/care", imp: 7, clk: 1, pos: null }]);
  assert.equal(site.cur.at(-1).pos, 12.3);
});

test("같은 날 두 번 수집해도 줄이 늘지 않고, 일주일 안에는 목록을 다시 묻지 않는다", async () => {
  const { collect, rowsOf } = await setup();
  const data = { all: span("2026-10-01", 81, () => ({ impressions: 10, clicks: 1, position: 9 })), ai: span("2026-10-01", 81, () => ({ impressions: 1, clicks: 0 })), items: ITEMS };
  await collect(fakeConsole(data));
  const first = await rowsOf();
  const again = fakeConsole(data);
  assert.deepEqual(await collect(again), { ok: true, newDays: 0, code: null, aiFailed: false, itemsFailed: false });
  const second = await rowsOf();
  assert.deepEqual([second.daily.length, second.items.length], [first.daily.length, first.items.length]);
  assert.deepEqual(second.daily, first.daily);
  // 둘째부터는 최근 7일(12-14 ~ 12-20)만 다시 읽는다
  assert.deepEqual(again.calls, [["daily", "all", "2026-12-14", TODAY, SITE], ["daily", "ai", "2026-12-14", TODAY, SITE]]);
});

test("빠진 날 다시 채우기: 지난 확정일에서 거슬러 7일째부터 읽어, 빠진 날을 채우고 최근 7일은 새 값으로 바꾼다", async () => {
  const old = span("2026-11-01", 40, () => ({ impressions: 5, clicks: 0, position: 20 })); // 12-10 까지
  const { collect, rowsOf, property } = await setup(
    { final_through: "2026-12-10", data_from: "2026-11-01", collected_at: "2026-12-13T06:00:00+09:00", items_at: "2026-12-22T06:00:00+09:00" },
    { daily: Object.entries(old).map(([day, numbers]) => ({ property_id: P, day, scope: "all", ...numbers })) },
  );
  const google = fakeConsole({ all: { ...old, ...span("2026-12-05", 16, () => ({ impressions: 8, clicks: 1, position: 15 })) } });
  assert.deepEqual(await collect(google), { ok: true, newDays: 10, code: null, aiFailed: false, itemsFailed: false });
  assert.deepEqual(google.calls[0], ["daily", "all", "2026-12-04", TODAY, SITE], "지난 확정일(12-10) − 6일. 새 확정일이 열흘 뒤여도 그때의 최근 7일이 빠지지 않는다");
  const daily = (await rowsOf()).daily.filter((row) => row.scope === "all").sort((a, b) => a.day.localeCompare(b.day));
  assert.deepEqual([daily.length, daily[0].day, daily.at(-1).day], [50, "2026-11-01", "2026-12-20"]);
  assert.deepEqual(daily.filter((row) => row.day >= "2026-12-03").map((row) => row.impressions), [5, 5, ...Array(16).fill(8)], "12-03 은 범위 밖이라 그대로, 12-04 는 같은 값, 12-05 부터 새 값");
  assert.deepEqual([(await property()).final_through, (await property()).data_from], ["2026-12-20", "2026-11-01"]);

  // 이미 받은 날(확정)도 최근 7일 안이면 다시 읽어 덮어쓴다
  const { collect: recollect, rowsOf: after } = await setup(
    { final_through: "2026-12-20", data_from: "2026-11-01", items_at: "2026-12-22T06:00:00+09:00" },
    { daily: [{ property_id: P, day: "2026-12-18", scope: "all", impressions: 1, clicks: 0, position: 30 }, { property_id: P, day: "2026-12-13", scope: "all", impressions: 1, clicks: 0, position: 30 }] },
  );
  await recollect(fakeConsole({ all: { "2026-12-18": { impressions: 9, clicks: 2, position: 7 }, "2026-12-13": { impressions: 9, clicks: 2, position: 7 } } }));
  assert.deepEqual((await after()).daily.map((row) => [row.day, row.impressions]).sort(), [["2026-12-13", 1], ["2026-12-18", 9]]);
});

test("권한이 끊겼을 때: 기록은 그대로 두고 '권한 필요'로 돌리며 처음 실패한 날을 유지한다", async () => {
  const kept = [{ property_id: P, day: "2026-12-15", scope: "all", impressions: 7, clicks: 1, position: 11 }];
  const before = { final_through: "2026-12-15", data_from: "2026-10-01", collected_at: "2026-12-18T06:09:00+09:00", items_at: "2026-12-18T06:09:00+09:00" };
  const { collect, rowsOf, property, store } = await setup(before, { daily: kept });
  const denied = fakeConsole({ fail: { all: googleError("permission_denied") } });
  assert.deepEqual(await collect(denied, { todayKst: "2026-12-19", nowMs: Date.parse("2026-12-19T06:10:00+09:00") }), { ok: false, newDays: 0, code: "google_permission_denied" });
  assert.equal(denied.calls.length, 1, "전체가 실패하면 AI·목록은 묻지 않는다");
  let saved = await property();
  assert.deepEqual([saved.state, saved.error_code, saved.error_since, saved.final_through, saved.collected_at, saved.google_site],
    ["perm", "google_permission_denied", "2026-12-19", "2026-12-15", before.collected_at, SITE]);
  assert.equal(saved.collect_tried_at, "2026-12-18T21:10:00.000Z");
  assert.deepEqual((await rowsOf()).daily, kept);
  // 다음 날 또 실패해도 처음 실패한 날은 그대로
  await collect(fakeConsole({ fail: { all: googleError("timeout") } }));
  saved = await property();
  assert.deepEqual([saved.state, saved.error_code, saved.error_since], ["error", "google_no_response", "2026-12-19"]);
  const site = buildSite({ property: saved, ...(await rowsOf()) }, { todayKst: TODAY, nowMs: NOW_MS });
  assert.deepEqual([site.state, site.err, site.sum.miss, site.sum.cur.imp], ["error", "구글 응답 없음 · 12월 19일부터", 5, 7]);
  // 다시 성공하면 오류 표시가 지워진다
  await store.updateProperty(P, { items_at: "2026-12-22T06:00:00+09:00" });
  assert.equal((await collect(fakeConsole({ all: { "2026-12-20": { impressions: 3, clicks: 0, position: 5 } } }))).ok, true);
  saved = await property();
  assert.deepEqual([saved.state, saved.error_code, saved.error_since, saved.final_through], ["ok", null, null, "2026-12-20"]);
});

test("구글 오류 부호 → 상태: 응답 없음·설정 전·주소 다름은 '오류', 구글 탓이 아닌 오류는 구글 오류로 적지 않고 internal 로 돌려준다", async () => {
  for (const [code, state, stored] of [
    ["quota", "error", "google_no_response"], ["timeout", "error", "google_no_response"], ["bad_response", "error", "google_no_response"],
    ["network", "error", "google_no_response"], ["not_configured", "error", "google_unconfigured"], ["auth_failed", "error", "google_unconfigured"],
    ["not_found", "error", "google_site_missing"], ["permission_denied", "perm", "google_permission_denied"],
  ]) {
    const { collect, property } = await setup();
    assert.deepEqual(await collect(fakeConsole({ fail: { all: googleError(code) } })), { ok: false, newDays: 0, code: stored }, code);
    const saved = await property();
    assert.deepEqual([saved.state, saved.error_code, saved.error_since], [state, stored, TODAY], code);
    assert.equal(JSON.stringify(saved).includes("SECRET"), false, "구글이 보낸 글은 저장하지 않는다");
    assert.equal(googleErrorCode(googleError(code)), stored);
  }
  // 표를 쥔 뒤에 난 우리 쪽 오류: 밖으로 던지지 않고 internal 로 돌려준다('돌다가 실패' — 시도한 시각은 이미 적혀 있다)
  const { collect, property } = await setup();
  assert.deepEqual(await collect(fakeConsole({ fail: { all: new TypeError("start 와 end 는 YYYY-MM-DD") } })), { ok: false, newDays: 0, code: "internal" });
  assert.deepEqual([(await property()).state, (await property()).error_code, (await property()).collect_tried_at], ["ok", null, new Date(NOW_MS).toISOString()], "우리 실수는 구글 오류로 적지 않는다");
  assert.equal(googleErrorCode(new Error("x")), null);
  assert.equal(googleErrorCode({ code: "23505" }), null);
});

test("AI 만 실패하면 전체 숫자는 저장하고 그날 수집을 실패로 치지 않는다(aiFailed)", async () => {
  const oldAi = [{ property_id: P, day: "2026-12-16", scope: "ai", impressions: 4, clicks: 1, position: null }];
  const { collect, rowsOf, property } = await setup({ final_through: "2026-12-17", data_from: "2026-10-01" }, { daily: oldAi });
  const google = fakeConsole({ all: span("2026-12-14", 7, () => ({ impressions: 6, clicks: 1, position: 4 })), items: ITEMS, fail: { ai: googleError("timeout") } });
  assert.deepEqual(await collect(google), { ok: true, newDays: 3, code: null, aiFailed: true, itemsFailed: false });
  assert.deepEqual(google.calls.map((call) => call.slice(0, 2)), [["daily", "all"], ["daily", "ai"], ["items", "query"], ["items", "page"]], "AI 쪽 목록은 묻지 않는다");
  const rows = await rowsOf();
  assert.equal(rows.daily.filter((row) => row.scope === "all").length, 7);
  assert.deepEqual(rows.daily.filter((row) => row.scope === "ai"), oldAi, "받아 둔 AI 줄은 그대로");
  assert.deepEqual(rows.items.map((row) => row.kind).sort(), ["page", "query", "query"]);
  const saved = await property();
  assert.deepEqual([saved.state, saved.final_through, saved.items_at], ["ok", "2026-12-20", null], "목록을 다 못 받았으니 내일 다시 받는다");
  // 목록 조회가 하나라도 실패: 세 목록 모두 옛것 그대로다(먼저 다 받은 뒤 한 번에 저장한다). 받은 시각(items_at)도 올리지 않는다(다음 날 다시).
  const keep = ["query", "page", "ai_page"].map((kind) => ({ property_id: P, kind, rank: 1, name: `지난 ${kind}`, impressions: 1, clicks: 0, position: null, range_start: "2026-11-01", range_end: "2026-11-28" }));
  for (const [broken, asked] of [["ai_page", ["query", "page", "ai_page"]], ["page", ["query", "page"]], ["query", ["query"]]]) {
    const site = await setup({ final_through: "2026-12-17", data_from: "2026-10-01", ai_final_through: "2026-12-17" }, { items: keep });
    const google = fakeConsole({ all: { "2026-12-20": { impressions: 6, clicks: 1, position: 4 } }, items: ITEMS, fail: { [broken]: googleError("quota") } });
    assert.deepEqual(await site.collect(google), { ok: true, newDays: 3, code: null, aiFailed: false, itemsFailed: true }, broken);
    assert.deepEqual(google.calls.filter((call) => call[0] === "items").map((call) => call[1]), asked, "실패한 뒤로는 더 묻지 않는다");
    assert.deepEqual((await site.rowsOf()).items, keep, broken);
    assert.deepEqual([(await site.property()).state, (await site.property()).final_through, (await site.property()).items_at], ["ok", "2026-12-20", null], broken);
  }
  // 목록 답의 모양이 이상해도 같다
  const odd = await setup({ final_through: "2026-12-17", data_from: "2026-10-01", ai_final_through: "2026-12-17" }, { items: keep });
  const plain = fakeConsole({ all: { "2026-12-20": { impressions: 6, clicks: 1, position: 4 } }, items: ITEMS });
  assert.deepEqual((await odd.collect({ ...plain, queryItems: async (asked) => (asked.kind === "ai_page" ? [{ name: "", impressions: 1, clicks: 0 }] : plain.queryItems(asked)) })).itemsFailed, true);
  assert.deepEqual((await odd.rowsOf()).items, keep);
  // 목록을 저장하다 실패하거나(DB 오류) 저장이 거절돼도(작업 표를 잃음) 같다. 날짜 숫자와 상태는 이미 저장돼 있다.
  for (const answer of [async () => { throw new StoreError("57014"); }, async () => false]) {
    const flaky = await setup({ final_through: "2026-12-17", data_from: "2026-10-01", ai_final_through: "2026-12-17" }, { items: keep });
    const failing = new Proxy(flaky.store, { get: (target, name) => (name === "applyItems" ? answer : target[name]) });
    assert.deepEqual(await collectProperty({ store: failing, searchConsole: fakeConsole({ all: { "2026-12-20": { impressions: 6, clicks: 1, position: 4 } }, items: ITEMS }), property: await flaky.property(), todayKst: TODAY, nowMs: NOW_MS }),
      { ok: true, newDays: 3, code: null, aiFailed: false, itemsFailed: true });
    assert.deepEqual([(await flaky.property()).final_through, (await flaky.property()).state, (await flaky.property()).items_at, (await flaky.rowsOf()).items], ["2026-12-20", "ok", null, keep]);
  }
});

test("AI 는 2026-05-18 부터만 묻고, 구글 보관 기간 밖은 묻지 않는다", async () => {
  const june = await setup();
  const google = fakeConsole({ incomplete: "2026-06-18", googleToday: "2026-06-19", all: { "2026-06-17": { impressions: 1, clicks: 0, position: 1 } }, items: ITEMS });
  await june.collect(google, { todayKst: "2026-06-20", nowMs: Date.parse("2026-06-20T06:10:00+09:00") });
  assert.deepEqual(google.calls.map((call) => call.slice(0, 4)), [
    ["daily", "all", "2026-03-20", "2026-06-20"], ["daily", "ai", "2026-05-18", "2026-06-20"],
    ["items", "query", "2026-05-21", "2026-06-17"], ["items", "page", "2026-05-21", "2026-06-17"], ["items", "ai_page", "2026-05-21", "2026-06-17"],
  ]);
  const longAgo = await setup({ final_through: "2024-01-01", data_from: "2023-01-01", items_at: "2026-12-22T06:00:00+09:00" });
  const old = fakeConsole();
  await longAgo.collect(old);
  assert.equal(old.calls[0][2], addDays(TODAY, -480));
});

test("확정일을 모를 때(구글 답의 앞뒤가 안 맞음): 오류가 아니고, 기록과 상태를 그대로 둔다", async () => {
  // 예: 구글이 '아직 집계 중'이라고 알린 날인데 확정 답에 그날이나 그 뒤의 줄이 있다 → 구글 모듈이 unsure 로 알린다
  const fresh = await setup();
  const none = fakeConsole({ unsure: { all: true } });
  assert.deepEqual(await fresh.collect(none), { ok: true, newDays: 0, code: null, noFinal: true });
  assert.equal(none.calls.length, 1);
  let saved = await fresh.property();
  assert.deepEqual([saved.state, saved.final_through, saved.data_from, saved.collected_at, saved.collect_tried_at],
    ["ok", null, null, null, new Date(NOW_MS).toISOString()]);
  assert.deepEqual((await fresh.rowsOf()).daily, []);
  const site = buildSite({ property: saved, ...(await fresh.rowsOf()) }, { todayKst: TODAY, nowMs: NOW_MS });
  assert.deepEqual([site.state, site.sum.cur, site.sum.why, site.run], ["new", null, "구글 자료 없음", ""]);
  // 오류 상태였다면 오류 그대로(풀렸다고 하지 않는다)
  const stuck = await setup({ state: "error", error_code: "google_no_response", error_since: "2026-12-19", final_through: "2026-12-15" });
  await stuck.collect(fakeConsole({ unsure: { all: true } }));
  saved = await stuck.property();
  assert.deepEqual([saved.state, saved.error_code, saved.error_since, saved.final_through], ["error", "google_no_response", "2026-12-19", "2026-12-15"]);
  // 이미 쌓인 기록이 있어도 그대로
  const kept = [{ property_id: P, day: "2026-12-15", scope: "all", impressions: 7, clicks: 1, position: 11 }];
  const known = await setup({ final_through: "2026-12-19", data_from: "2026-10-01", collected_at: "2026-12-22T06:10:00+09:00" }, { daily: kept });
  assert.deepEqual(await known.collect(fakeConsole({ unsure: { all: true }, all: { "2026-12-20": { impressions: 9, clicks: 0, position: 3 } } })), { ok: true, newDays: 0, code: null, noFinal: true });
  saved = await known.property();
  assert.deepEqual([saved.final_through, saved.collected_at, (await known.rowsOf()).daily], ["2026-12-19", "2026-12-22T06:10:00+09:00", kept]);
});

test("확정일(제품 규칙): 알린 날이 있으면 그 전날, 없으면 마지막 확정 줄과 '구글 오늘 − 3일' 중 늦은 날, 앞뒤가 안 맞으면 모름", () => {
  const day = (reply) => productFinalDay({ googleToday: GOOGLE_TODAY, unsure: false, firstIncomplete: null, finalThrough: null, ...reply });
  assert.equal(day({ finalThrough: "2026-12-14", firstIncomplete: "2026-12-21" }), "2026-12-20", "알림이 있으면 그 전날");
  assert.equal(day({ finalThrough: null, firstIncomplete: "2026-12-20" }), "2026-12-19", "줄이 없어도 알림이 있으면 그 전날");
  assert.equal(day({ finalThrough: "2026-12-14" }), "2026-12-19", "알림이 없고 최근 줄이 없으면 구글 오늘 − 3일");
  assert.equal(day({ finalThrough: "2026-12-20" }), "2026-12-20", "마지막 확정 줄이 더 늦으면 그날");
  assert.equal(day({ finalThrough: "2026-12-19" }), "2026-12-19");
  assert.equal(day({}), "2026-12-19", "줄이 전혀 없는 새 사이트도 구글 오늘 − 3일까지는 확정(노출 0)");
  assert.equal(day({ unsure: true, finalThrough: "2026-12-19", firstIncomplete: "2026-12-21" }), null, "모르면 모른다");
  assert.equal(productFinalDay(null), null);
  assert.equal(productFinalDay({ finalThrough: "2026-12-10" }), "2026-12-10", "구글 오늘을 모르면 마지막 확정 줄까지만");
  assert.equal(productFinalDay({}), null);
  assert.equal(day({ firstIncomplete: "어제" }), "2026-12-19", "날짜가 아닌 알림은 없는 것으로 본다");
});

test("노출이 며칠 없는 작은 사이트: 기간이 과거에 멈추지 않고, 줄이 없는 날은 0으로 보이며, 늦게 생긴 줄은 다시 읽을 때 채워진다", async () => {
  const quietDays = span("2026-11-01", 44, () => ({ impressions: 5, clicks: 1, position: 9 })); // 12-14 까지. 그 뒤(최근 5일 넘게) 노출 없음
  const { collect, rowsOf, property } = await setup();
  // 알림 없음: 마지막 확정 줄은 12-14 지만 확정일은 구글 오늘(12-22) − 3일 = 12-19
  const silent = fakeConsole({ all: quietDays, incomplete: null, items: ITEMS });
  assert.deepEqual(await collect(silent), { ok: true, newDays: 49, code: null, aiFailed: false, itemsFailed: false });
  let saved = await property();
  assert.deepEqual([saved.final_through, saved.data_from, saved.state], ["2026-12-19", "2026-11-01", "ok"]);
  let rows = await rowsOf();
  assert.deepEqual([rows.daily.length, rows.daily.at(-1).day], [44, "2026-12-14"], "줄은 구글이 준 것만 저장한다(0을 지어 넣지 않는다)");
  assert.deepEqual(silent.calls.filter((call) => call[0] === "items").map((call) => call.slice(1, 4)), [
    ["query", "2026-11-22", "2026-12-19"], ["page", "2026-11-22", "2026-12-19"], ["ai_page", "2026-11-22", "2026-12-19"],
  ]);
  let site = buildSite({ property: saved, ...rows }, { todayKst: TODAY, nowMs: NOW_MS });
  assert.deepEqual([site.cur.at(-1).d, site.sum.miss, site.sum.days, site.sum.cur.imp], ["2026-12-19", 0, 28, 115]);
  assert.deepEqual(site.cur.slice(-5), Array.from({ length: 5 }, (_, index) => ({ d: addDays("2026-12-15", index), imp: 0, clk: 0, ai: 0, aic: 0, pos: null, none: true })),
    "12-15 ~ 12-19 는 못 받은 날(miss)이 아니라 구글이 줄을 주지 않은 날(0)이다");

  // 같은 날 두 번 돌려도 같은 결과
  assert.deepEqual(await collect(fakeConsole({ all: quietDays, incomplete: null, items: ITEMS })), { ok: true, newDays: 0, code: null, aiFailed: false, itemsFailed: false });
  assert.deepEqual([(await property()).final_through, (await rowsOf()).daily], ["2026-12-19", rows.daily]);

  // 다음 날: 구글이 12-22 부터 집계 중이라고 알림 → 그 전날(12-21)까지 확정. 빈 날이던 12-16 에 늦게 생긴 줄과 새 줄(12-20)이 들어온다.
  const nextDay = { todayKst: "2026-12-24", nowMs: Date.parse("2026-12-24T06:10:00+09:00") };
  const late = fakeConsole({ all: { ...quietDays, "2026-12-16": { impressions: 3, clicks: 0, position: 12 }, "2026-12-20": { impressions: 4, clicks: 1, position: 7 } }, incomplete: "2026-12-22", googleToday: "2026-12-23" });
  assert.deepEqual(await collect(late, nextDay), { ok: true, newDays: 2, code: null, aiFailed: false, itemsFailed: false });
  assert.deepEqual(late.calls[0].slice(0, 4), ["daily", "all", "2026-12-13", "2026-12-24"], "지난 확정일(12-19)에서 거슬러 7일째부터 다시 읽는다");
  saved = await property();
  rows = await rowsOf();
  assert.deepEqual([saved.final_through, rows.daily.filter((row) => row.scope === "all").length], ["2026-12-21", 46]);
  site = buildSite({ property: saved, ...rows }, nextDay);
  assert.deepEqual(site.cur.slice(-7).map((row) => [row.d.slice(8), row.imp, row.none === true]),
    [["15", 0, true], ["16", 3, false], ["17", 0, true], ["18", 0, true], ["19", 0, true], ["20", 4, false], ["21", 0, true]]);
});

test("줄이 전혀 없는 새 사이트: 확정일은 잡히지만 자료 첫 날은 비워 두고 '구글 자료 없음'으로 보인다", async () => {
  const { collect, rowsOf, property } = await setup();
  assert.deepEqual(await collect(fakeConsole({ incomplete: null })), { ok: true, newDays: 0, code: null, aiFailed: false, itemsFailed: false });
  let saved = await property();
  assert.deepEqual([saved.state, saved.final_through, saved.data_from, saved.ai_seen, saved.collected_at, saved.ai_collected_at],
    ["ok", "2026-12-19", null, false, new Date(NOW_MS).toISOString(), new Date(NOW_MS).toISOString()]);
  assert.deepEqual([(await rowsOf()).daily, (await rowsOf()).items], [[], []]);
  let site = buildSite({ property: saved, ...(await rowsOf()) }, { todayKst: TODAY, nowMs: NOW_MS });
  assert.deepEqual([site.state, site.sum.cur, site.sum.why, site.cur, site.run], ["new", null, "구글 자료 없음", [], "오늘 06:10"]);
  // 알림이 있어도 같다(그 전날까지 확정, 줄은 없음)
  const told = await setup();
  await told.collect(fakeConsole());
  assert.deepEqual([(await told.property()).final_through, (await told.property()).data_from], ["2026-12-20", null]);
  // 다음 날 첫 줄이 생기면 그날이 자료 첫 날이 된다
  const nextDay = { todayKst: "2026-12-24", nowMs: Date.parse("2026-12-24T06:10:00+09:00") };
  assert.equal((await collect(fakeConsole({ all: { "2026-12-20": { impressions: 6, clicks: 1, position: 4 } }, incomplete: null, googleToday: "2026-12-23" }), nextDay)).ok, true);
  saved = await property();
  assert.deepEqual([saved.final_through, saved.data_from], ["2026-12-20", "2026-12-20"]);
  site = buildSite({ property: saved, ...(await rowsOf()) }, nextDay);
  assert.deepEqual([site.state, site.sum.cur.imp, site.sum.cur.days, site.sum.why], ["new", 6, 1, "12월 20일부터 모으는 중 · 비교는 2월 13일 자료부터"]);
});

test("AI 를 받은 적이 있는지 적는다: 줄이 0개여도 조회에 성공하면 '받음', 실패하거나 모르면 그대로", async () => {
  const data = { all: span("2026-10-26", 56, () => ({ impressions: 10, clicks: 1, position: 5 })), items: ITEMS };
  const view = async (site) => buildSite({ property: await site.property(), ...(await site.rowsOf()) }, { todayKst: TODAY, nowMs: NOW_MS }).sum;
  // AI 조회 실패: 받은 적 없음 → 화면은 '아직 받지 못함'
  const failed = await setup();
  assert.equal((await failed.collect(fakeConsole({ ...data, fail: { ai: googleError("timeout") } }))).aiFailed, true);
  assert.equal((await failed.property()).ai_collected_at, null);
  assert.deepEqual([(await view(failed)).aiNone, (await view(failed)).aiWhy], [true, "아직 받지 못함"]);
  // AI 답의 앞뒤가 안 맞음: 전체는 저장하고 AI 만 다음에. 목록은 평소대로 받는다.
  const unsure = await setup();
  const odd = fakeConsole({ ...data, unsure: { ai: true } });
  assert.deepEqual(await unsure.collect(odd), { ok: true, newDays: 56, code: null, aiFailed: false, itemsFailed: false, aiUnsure: true });
  assert.deepEqual([(await unsure.property()).ai_collected_at, (await unsure.property()).ai_final_through, (await view(unsure)).aiWhy], [null, null, "아직 받지 못함"]);
  // AI 날짜 숫자를 모르면 AI 쪽 목록도 이번에는 묻지 않는다. 셋을 다 받지 못했으니 받은 시각은 올리지 않는다.
  assert.deepEqual(odd.calls.filter((call) => call[0] === "items").map((call) => call[1]), ["query", "page"]);
  assert.equal((await unsure.property()).items_at, null);
  // AI 조회 성공, 줄 0개: 받았다 → '구글 자료 없음'
  const none = await setup();
  await none.collect(fakeConsole(data));
  assert.deepEqual([(await none.property()).ai_collected_at, (await none.property()).ai_seen], [new Date(NOW_MS).toISOString(), false]);
  assert.deepEqual([(await view(none)).aiNone, (await view(none)).aiWhy], [true, "구글 자료 없음"]);
  // 한 번 받은 뒤의 실패는 받은 시각을 지우지 않는다
  await none.collect(fakeConsole({ ...data, fail: { ai: googleError("quota") } }), { todayKst: "2026-12-24", nowMs: NOW_MS + 86_400_000 });
  assert.equal((await none.property()).ai_collected_at, new Date(NOW_MS).toISOString());
});

test("목록은 주 1회 통째로 바꾼다(7일째 되는 날부터, 줄어들면 꼬리를 지운다)", async () => {
  const stale = Array.from({ length: 3 }, (_, index) => ({ property_id: P, kind: "query", rank: index + 1, name: `지난 검색어 ${index + 1}`, impressions: 1, clicks: 0, position: 1, range_start: "2026-11-16", range_end: "2026-12-13" }));
  const data = { all: { "2026-12-20": { impressions: 6, clicks: 1, position: 4 } }, items: ITEMS };
  const six = await setup({ final_through: "2026-12-19", data_from: "2026-10-01", items_at: "2026-12-17T06:30:00+09:00" }, { items: stale });
  await six.collect(fakeConsole(data));
  assert.deepEqual((await six.rowsOf()).items, stale, "6일 전에 받았으면 그대로");
  const seven = await setup({ final_through: "2026-12-19", data_from: "2026-10-01", items_at: "2026-12-16T23:59:00+09:00" }, { items: stale });
  await seven.collect(fakeConsole(data));
  assert.deepEqual((await seven.rowsOf()).items.map((row) => [row.kind, row.rank, row.name]),
    [["query", 1, "원목 식탁"], ["page", 1, "https://example-a.co.kr/"], ["ai_page", 1, "https://example-a.co.kr/care"], ["query", 2, "맞춤 식탁"]]);
  assert.equal((await seven.property()).items_at, new Date(NOW_MS).toISOString());
  // 개수 상한: 검색어 100 · 쪽 50
  const many = await setup();
  const big = (n) => Array.from({ length: n }, (_, index) => ({ name: `이름 ${index}`, impressions: 500 - index, clicks: 0, position: 3 }));
  const lenient = { ...fakeConsole({ all: data.all }), queryItems: async ({ kind }) => big(kind === "query" ? 130 : 70) }; // limit 를 무시하는 답
  await many.collect(lenient);
  const counts = (await many.rowsOf()).items.reduce((total, row) => ({ ...total, [row.kind]: (total[row.kind] ?? 0) + 1 }), {});
  assert.deepEqual(counts, { query: 100, page: 50, ai_page: 50 });
});

test("이상한 답은 통째로 버린다. 확정일 뒤의 줄은 저장하지 않고 확정일은 뒤로 가지 않는다", async () => {
  for (const bad of [{ impressions: -1, clicks: 0, position: 3 }, { impressions: 2, clicks: 3, position: 3 }, { impressions: 2.5, clicks: 0, position: 3 }, { impressions: 2, clicks: 0, position: "3" }]) {
    const { collect, rowsOf, property } = await setup();
    const google = { ...fakeConsole(), queryDaily: async () => ({ rows: [{ day: "2026-12-19", impressions: 5, clicks: 1, position: 3 }, { day: "2026-12-20", ...bad }], finalThrough: "2026-12-20", firstIncomplete: "2026-12-21", googleToday: GOOGLE_TODAY, unsure: false }) };
    assert.deepEqual(await collect(google), { ok: false, newDays: 0, code: "google_no_response" });
    assert.deepEqual((await rowsOf()).daily, []);
    assert.equal((await property()).state, "error");
  }
  // 어제는 12-19 까지 확정이라고 했는데 오늘은 12-18 부터 집계 중이라고 한다: 확정일은 12-19 에 두고, 줄은 오늘 답이 확정이라고 한 12-17 까지만 저장한다
  const loose = await setup({ final_through: "2026-12-19", data_from: "2026-10-01", items_at: "2026-12-22T06:00:00+09:00" });
  const row = (day) => ({ day, impressions: 5, clicks: 1, position: 3 });
  const beyond = { ...fakeConsole(), queryDaily: async ({ scope }) => ({ rows: scope === "ai" ? [] : [row("2026-12-16"), row("2026-12-18"), row("2026-12-22")], finalThrough: "2026-12-16", firstIncomplete: "2026-12-18", googleToday: GOOGLE_TODAY, unsure: false }) };
  assert.deepEqual(await loose.collect(beyond), { ok: true, newDays: 0, code: null, aiFailed: false, itemsFailed: false });
  assert.deepEqual((await loose.rowsOf()).daily.map((item) => item.day), ["2026-12-16"]);
  assert.equal((await loose.property()).final_through, "2026-12-19");
  // 구글 오늘을 주지 않는 답(옛 모양)이면 마지막 확정 줄까지만 믿는다
  const plain = await setup({ items_at: "2026-12-22T06:00:00+09:00" });
  await plain.collect({ ...fakeConsole(), queryDaily: async ({ scope }) => ({ rows: scope === "ai" ? [] : [row("2026-12-10")], finalThrough: "2026-12-10" }) });
  assert.equal((await plain.property()).final_through, "2026-12-10");
});

test("멈춘 곳·연결 전인 곳은 구글에 묻지 않는다", async () => {
  for (const [overrides, code] of [[{ paused: true }, "paused"], [{ google_site: null, state: "perm" }, "not_connected"]]) {
    const { collect, property } = await setup(overrides);
    const google = fakeConsole();
    assert.deepEqual(await collect(google), { ok: false, newDays: 0, code });
    assert.equal(google.calls.length, 0);
    assert.equal((await property()).collect_tried_at, null);
  }
});

// ───────── 배포 전 검수에서 더한 규칙(수집)

const dailyOf = (scope, start, n, impressions) => Array.from({ length: n }, (_, index) => ({ property_id: P, day: addDays(start, index), scope, impressions, clicks: 0, position: scope === "ai" ? null : 9 }));
const daysOf = async (site, scope) => (await site.rowsOf()).daily.filter((row) => row.scope === scope).map((row) => row.day).sort();

test("다시 읽는 시작일: 지난 확정일 − 6일(구글 보관 기간 안에서). 처음이면 '오늘 − 3일'에서 거슬러 90일", async () => {
  for (const [previous, start] of [[null, "2026-09-22"], ["2026-12-20", "2026-12-14"], ["2026-12-19", "2026-12-13"], ["2026-12-01", "2026-11-25"], ["2025-01-01", addDays(TODAY, -480)]]) {
    const site = await setup({ final_through: previous, data_from: previous ? "2024-12-01" : null, ai_final_through: previous, items_at: "2026-12-22T06:00:00+09:00" });
    const google = fakeConsole();
    await site.collect(google);
    assert.deepEqual(google.calls[0], ["daily", "all", start, TODAY, SITE], String(previous));
  }
});

test("AI 숫자를 어디까지 받았는지 따로 적는다: 받지 못한 날을 0으로 세지 않고, 다음에 그날부터 다시 묻는다", async () => {
  const all = span("2026-10-26", 60, () => ({ impressions: 10, clicks: 1, position: 5 }));
  const ai = span("2026-10-26", 60, () => ({ impressions: 2, clicks: 1 }));
  const view = async (site, when = {}) => buildSite({ property: await site.property(), ...(await site.rowsOf()) }, { todayKst: TODAY, nowMs: NOW_MS, ...when }).sum;
  const seeded = { final_through: "2026-12-17", ai_final_through: "2026-12-17", data_from: "2026-10-26", collected_at: "2026-12-22T06:10:00+09:00", ai_collected_at: "2026-12-22T06:10:00+09:00", ai_seen: true, items_at: "2026-12-22T06:00:00+09:00" };
  const rows = { daily: [...dailyOf("all", "2026-10-26", 53, 10), ...dailyOf("ai", "2026-10-26", 53, 2)] };

  // 오늘 AI 조회가 실패: 전체는 12-20 까지 나아가고 AI 는 12-17 에 머문다 → 화면은 AI 를 0 이 아니라 '아직 받지 못함'으로
  const site = await setup(seeded, rows);
  assert.deepEqual(await site.collect(fakeConsole({ all, ai, fail: { ai: googleError("quota") } })), { ok: true, newDays: 3, code: null, aiFailed: true, itemsFailed: false });
  assert.deepEqual([(await site.property()).final_through, (await site.property()).ai_final_through], ["2026-12-20", "2026-12-17"]);
  let sum = await view(site);
  assert.deepEqual([sum.cur.imp, sum.cur.ai, sum.cur.aic, sum.aiNone, sum.aiWhy, sum.aiCompare], [280, null, null, true, "아직 받지 못함", false]);
  // 다음 날: AI 는 받은 곳(12-17)에서 거슬러 7일째부터 다시 묻는다(전체 시작일 12-14 보다 이르다). 받으면 전체 확정일까지 올린다.
  const nextDay = { todayKst: "2026-12-24", nowMs: NOW_MS + 86_400_000 };
  const google = fakeConsole({ all, ai, incomplete: "2026-12-22", googleToday: "2026-12-23" });
  assert.deepEqual(await site.collect(google, nextDay), { ok: true, newDays: 1, code: null, aiFailed: false, itemsFailed: false });
  assert.deepEqual(google.calls.slice(0, 2), [["daily", "all", "2026-12-14", "2026-12-24", SITE], ["daily", "ai", "2026-12-11", "2026-12-24", SITE]]);
  assert.deepEqual([(await site.property()).final_through, (await site.property()).ai_final_through, (await daysOf(site, "ai")).at(-1)], ["2026-12-21", "2026-12-21", "2026-12-21"]);
  sum = await view(site, nextDay);
  assert.deepEqual([sum.cur.ai, sum.cur.aic, sum.aiNone, sum.aiWhy === "아직 받지 못함"], [56, 11, false, false]); // 클릭 11 = 다시 읽은 12-11 ~ 12-21 의 새 값

  // AI 답이 '모름'이어도 같다(그대로 둔다)
  const unsure = await setup(seeded, rows);
  assert.deepEqual(await unsure.collect(fakeConsole({ all, ai, unsure: { ai: true } })), { ok: true, newDays: 3, code: null, aiFailed: false, itemsFailed: false, aiUnsure: true });
  assert.deepEqual([(await unsure.property()).ai_final_through, (await daysOf(unsure, "ai")).at(-1), (await view(unsure)).aiWhy], ["2026-12-17", "2026-12-17", "아직 받지 못함"]);

  // AI 답의 확정일이 전체보다 뒤여도 전체 확정일을 넘겨 적지 않고, 그 뒤의 줄은 저장하지 않는다
  const replyOf = (data, firstIncomplete, { start, end }) => ({
    rows: Object.keys(data).filter((day) => day >= start && day <= end && day < firstIncomplete).sort().map((day) => ({ day, ...data[day] })),
    finalThrough: addDays(firstIncomplete, -1), firstIncomplete, googleToday: GOOGLE_TODAY, unsure: false,
  });
  const split = (allFrom, aiFrom) => ({ ...fakeConsole(), queryDaily: async (asked) => replyOf(asked.scope === "all" ? all : ai, asked.scope === "all" ? allFrom : aiFrom, asked) });
  const ahead = await setup(seeded, rows);
  await ahead.collect(split("2026-12-20", "2026-12-22"));
  assert.deepEqual([(await ahead.property()).final_through, (await ahead.property()).ai_final_through, (await daysOf(ahead, "ai")).at(-1)], ["2026-12-19", "2026-12-19", "2026-12-19"]);
  // AI 답의 확정일이 전체보다 앞이면 거기까지만 적는다 → 창 끝까지 덮이지 않아 '아직 받지 못함'
  const behind = await setup(seeded, rows);
  await behind.collect(split("2026-12-21", "2026-12-20"));
  assert.deepEqual([(await behind.property()).final_through, (await behind.property()).ai_final_through], ["2026-12-20", "2026-12-19"]);
  assert.deepEqual([(await view(behind)).aiNone, (await view(behind)).aiWhy, (await view(behind)).cur.ai], [true, "아직 받지 못함", null]);
  // 뒤로 가지 않는다: 오늘 AI 답이 어제보다 이른 날까지만 확정이라고 해도 적어 둔 날은 그대로
  const back = await setup({ ...seeded, final_through: "2026-12-20", ai_final_through: "2026-12-20" }, rows);
  await back.collect(split("2026-12-21", "2026-12-18"));
  assert.deepEqual([(await back.property()).final_through, (await back.property()).ai_final_through], ["2026-12-20", "2026-12-20"]);
  // 받은 적이 없으면(값 없음) 첫 수집과 같은 범위를 AI 시작일(2026-05-18) 뒤로만 묻는다
  const never = await setup({ ...seeded, ai_final_through: null }, rows);
  const first = fakeConsole({ all, ai });
  await never.collect(first);
  assert.deepEqual(first.calls[1], ["daily", "ai", "2026-09-22", TODAY, SITE]);
  assert.equal((await never.property()).ai_final_through, "2026-12-20");
});

test("다시 읽은 확정 구간은 바꿔 끼운다: 이번 답에 없는 날의 옛 줄은 지우고, 구간 밖과 실패·모름인 쪽의 줄은 그대로 둔다", async () => {
  const seeded = { final_through: "2026-12-17", ai_final_through: "2026-12-17", data_from: "2026-12-01", ai_seen: true, items_at: "2026-12-22T06:00:00+09:00" };
  const rows = () => ({ daily: [...dailyOf("all", "2026-12-01", 17, 5), ...dailyOf("ai", "2026-12-01", 17, 1)] });
  const some = (days, numbers) => Object.fromEntries(days.map((day) => [`2026-12-${day}`, numbers]));
  const answer = { all: some(["05", "12", "14", "19", "20"], { impressions: 9, clicks: 1, position: 3 }), ai: some(["05", "20"], { impressions: 4, clicks: 0 }) };
  const before = Array.from({ length: 10 }, (_, index) => addDays("2026-12-01", index)); // 12-01 ~ 12-10: 다시 읽는 구간(12-11 ~) 밖
  const numbers = async (site, scope) => (await site.rowsOf()).daily.filter((row) => row.scope === scope).sort((a, b) => a.day.localeCompare(b.day)).map((row) => row.impressions);

  // 둘 다 성공: 12-11 ~ 12-20 에서 답에 없는 날(11·13·15·16·17·18)의 옛 줄이 사라진다. 구간 밖(12-05 포함)은 옛 값 그대로.
  const site = await setup(seeded, rows());
  assert.deepEqual(await site.collect(fakeConsole(answer)), { ok: true, newDays: 3, code: null, aiFailed: false, itemsFailed: false });
  assert.deepEqual(await daysOf(site, "all"), [...before, "2026-12-12", "2026-12-14", "2026-12-19", "2026-12-20"]);
  assert.deepEqual(await numbers(site, "all"), [...Array(10).fill(5), 9, 9, 9, 9]);
  assert.deepEqual(await daysOf(site, "ai"), [...before, "2026-12-20"]);
  assert.deepEqual(await numbers(site, "ai"), [...Array(10).fill(1), 4]);
  // 화면: 지워진 날은 노출 0 으로 보인다
  const shown = buildSite({ property: await site.property(), ...(await site.rowsOf()) }, { todayKst: TODAY, nowMs: NOW_MS });
  assert.deepEqual(shown.cur.filter((row) => row.d >= "2026-12-15").map((row) => [row.d.slice(8), row.imp, row.ai]), [["15", 0, 0], ["16", 0, 0], ["17", 0, 0], ["18", 0, 0], ["19", 9, 0], ["20", 9, 4]]);

  // AI 조회 실패·모름: AI 의 옛 줄은 한 줄도 건드리지 않는다(전체는 바꿔 끼운다)
  for (const broken of [{ fail: { ai: googleError("timeout") } }, { unsure: { ai: true } }]) {
    const half = await setup(seeded, rows());
    await half.collect(fakeConsole({ ...answer, ...broken }));
    assert.deepEqual([(await daysOf(half, "all")).length, (await daysOf(half, "ai")).length, (await half.property()).ai_final_through], [14, 17, "2026-12-17"]);
  }
  // 전체 답이 '모름'이거나 실패: 아무 줄도 건드리지 않는다
  for (const broken of [{ unsure: { all: true } }, { fail: { all: googleError("network") } }]) {
    const none = await setup(seeded, rows());
    await none.collect(fakeConsole({ ...answer, ...broken }));
    assert.deepEqual([(await daysOf(none, "all")).length, (await daysOf(none, "ai")).length, (await none.property()).final_through], [17, 17, "2026-12-17"]);
  }
  // 확정 구간에 줄이 하나도 없는 답(노출이 없던 주): 그 구간의 옛 줄을 모두 지운다
  const quiet = await setup(seeded, rows());
  await quiet.collect(fakeConsole());
  assert.deepEqual([await daysOf(quiet, "all"), await daysOf(quiet, "ai"), (await quiet.property()).final_through], [before, before, "2026-12-20"]);
});

test("날짜 숫자 저장은 한 묶음이다: 전체 저장이 실패하면 줄·확정일·자료 첫 날이 전부 그대로이고 그 수집은 실패, AI 저장만 실패하면 AI 만 다음에 다시", async () => {
  const seeded = { state: "error", error_code: "google_no_response", error_since: "2026-12-19", final_through: "2026-12-17", ai_final_through: "2026-12-17", data_from: "2026-12-05", collected_at: "2026-12-18T06:10:00+09:00" };
  const rows = () => ({ daily: [...dailyOf("all", "2026-12-05", 13, 5), ...dailyOf("ai", "2026-12-05", 13, 1)] });
  const answer = { all: span("2026-12-01", 20, () => ({ impressions: 9, clicks: 1, position: 3 })), ai: span("2026-12-01", 20, () => ({ impressions: 4, clicks: 0 })), items: ITEMS };
  const failingOn = (store, scope, error) => new Proxy(store, { get: (target, name) => (name !== "applyDaily" ? target[name]
    : async (id, token, site, kind, ...rest) => { if (kind === scope) throw error; return target.applyDaily(id, token, site, kind, ...rest); }) });

  // 전체 저장 실패: 아무것도 바뀌지 않는다(반쯤 저장된 줄·먼저 오른 확정일이 없다). AI·목록은 묻지 않는다.
  const site = await setup(seeded, rows());
  const before = (await site.rowsOf()).daily;
  const google = fakeConsole(answer);
  assert.deepEqual(await collectProperty({ store: failingOn(site.store, "all", new StoreError("57014")), searchConsole: google, property: await site.property(), todayKst: TODAY, nowMs: NOW_MS }),
    { ok: false, newDays: 0, code: "internal" });
  let saved = await site.property();
  assert.deepEqual([saved.final_through, saved.ai_final_through, saved.data_from, saved.state, saved.error_since, saved.collected_at, saved.items_at, saved.collect_tried_at],
    ["2026-12-17", "2026-12-17", "2026-12-05", "error", "2026-12-19", "2026-12-18T06:10:00+09:00", null, new Date(NOW_MS).toISOString()]);
  assert.deepEqual((await site.rowsOf()).daily, before);
  assert.deepEqual(google.calls.map((call) => call.slice(0, 2)), [["daily", "all"]]);
  // 작업 표는 놓였다: 다음 수집이 같은 구간을 다시 읽어 고친다
  assert.deepEqual(await site.collect(fakeConsole(answer)), { ok: true, newDays: 3, code: null, aiFailed: false, itemsFailed: false });
  saved = await site.property();
  assert.deepEqual([saved.final_through, saved.ai_final_through, saved.data_from, saved.state], ["2026-12-20", "2026-12-20", "2026-12-05", "ok"]);

  // AI 저장만 실패: 전체는 이미 한 묶음으로 저장됐다 → 수집은 성공이고 AI 만 '아직 받지 못함'(aiFailed). AI 줄과 AI 를 받은 곳은 그대로다.
  const half = await setup(seeded, rows());
  const asked = fakeConsole(answer);
  assert.deepEqual(await collectProperty({ store: failingOn(half.store, "ai", new StoreError("57014")), searchConsole: asked, property: await half.property(), todayKst: TODAY, nowMs: NOW_MS }),
    { ok: true, newDays: 3, code: null, aiFailed: true, itemsFailed: false });
  saved = await half.property();
  assert.deepEqual([saved.final_through, saved.ai_final_through, saved.state, saved.error_code, saved.collected_at, saved.items_at], ["2026-12-20", "2026-12-17", "ok", null, new Date(NOW_MS).toISOString(), null]);
  assert.deepEqual([(await daysOf(half, "all")).at(-1), (await daysOf(half, "ai")).at(-1)], ["2026-12-20", "2026-12-17"]);
  assert.deepEqual(asked.calls.filter((call) => call[0] === "items").map((call) => call[1]), ["query", "page"], "AI 가 뒤처졌으니 AI 쪽 목록은 받지 않는다");
  assert.equal(buildSite({ property: saved, ...(await half.rowsOf()) }, { todayKst: TODAY, nowMs: NOW_MS }).sum.aiWhy, "아직 받지 못함");

  // 저장소 오류가 아닌 것(우리 코드의 실수)도 표를 쥔 뒤라면 internal 로 돌려준다. 아무것도 바뀌지 않고 작업 표는 놓는다.
  const odd = await setup(seeded, rows());
  assert.deepEqual(await collectProperty({ store: failingOn(odd.store, "all", new TypeError("x")), searchConsole: fakeConsole(answer), property: await odd.property(), todayKst: TODAY, nowMs: NOW_MS }),
    { ok: false, newDays: 0, code: "internal" });
  assert.deepEqual([(await odd.property()).final_through, (await odd.property()).state, (await odd.rowsOf()).daily.length], ["2026-12-17", "error", 26]);
  assert.equal(typeof await odd.store.beginRun(P, 120, NOW_MS), "string");
});

test("겹쳐 돌 때(수집): 한 실행이 작업 표를 쥔 동안 다른 수집·점검은 구글·홈페이지에 묻지 않고 busy, 끝나면 다시 돌 수 있다", async () => {
  const all = span("2026-12-01", 20, () => ({ impressions: 9, clicks: 1, position: 3 }));
  const ai = span("2026-12-01", 20, () => ({ impressions: 4, clicks: 0 }));
  // during: 구글에 처음 물은 순간(전체 날짜 조회)에 끼어드는 일
  const interrupted = (google, during) => {
    let done = false;
    return { ...google, calls: google.calls, queryDaily: async (asked) => {
      if (!done) { done = true; await during(); }
      return google.queryDaily(asked);
    } };
  };
  const site = await setup();
  const second = fakeConsole({ all, ai });
  const pages = [];
  let seenAt = null;
  const first = interrupted(fakeConsole({ all, ai, items: ITEMS }), async () => {
    // 구글에 묻는 동안에는 시도한 시각이 아직 적혀 있지 않다(구글이 답한 직후에 적는다)
    seenAt = (await site.property()).collect_tried_at;
    // 같은 순간의 다른 수집(정기 실행과 손으로 누른 것): 구글에 묻지 않는다. 표가 만료되기 전(180초)에는 계속 그렇다.
    for (const later of [0, 60_000, 180_000]) assert.deepEqual(await site.collect(second, { nowMs: NOW_MS + later }), { ok: false, newDays: 0, code: "busy" }, `${later}ms 뒤`);
    // 점검도 같은 표를 본다: 홈페이지에 접속하지 않는다
    const check = await runHomepageCheck({ store: site.store, checkHomepage: async ({ host }) => { pages.push(host); return { findings: [] }; }, property: await site.property(), todayKst: TODAY, nowMs: NOW_MS });
    assert.deepEqual(check, { ok: false, changed: 0, code: "busy" });
    // 거절된 실행은 시도한 시각도 상태도 적지 않는다
    assert.deepEqual([(await site.property()).collect_tried_at, (await site.property()).check_tried_at, (await site.property()).state], [seenAt, null, "ok"]);
  });
  assert.deepEqual(await site.collect(first), { ok: true, newDays: 20, code: null, aiFailed: false, itemsFailed: false });
  assert.deepEqual([seenAt, second.calls, pages, (await site.property()).collect_tried_at], [null, [], [], new Date(NOW_MS).toISOString()]);
  // 끝나면 표를 놓는다: 바로 다음 실행이 돈다(성공·실패·모름·예외 모두)
  assert.deepEqual(await site.collect(second), { ok: true, newDays: 0, code: null, aiFailed: false, itemsFailed: false });
  const free = async (label) => {
    const token = await site.store.beginRun(P, 120, NOW_MS);
    assert.equal(typeof token, "string", label);
    await site.store.endRun(P, token);
  };
  for (const [label, searchConsole] of [["구글 실패", fakeConsole({ fail: { all: googleError("network") } })], ["확정일 모름", fakeConsole({ unsure: { all: true } })], ["설정 전", { configured: false }]]) {
    await site.collect(searchConsole);
    await free(label);
  }
  assert.deepEqual(await site.collect({ configured: true, queryDaily: async () => { throw new Error("우리 코드의 실수"); } }), { ok: false, newDays: 0, code: "internal" });
  await free("우리 쪽 오류로 끝나도 표를 놓는다");
});

test("겹쳐 돌 때(수집): 만료된 표는 다른 실행이 가져가고, 뒤늦게 끝난 옛 실행의 저장은 거절된다 — 확정일이 뒤로 가지 않고 새 줄도 그대로다", async () => {
  const all = span("2026-12-01", 20, () => ({ impressions: 9, clicks: 1, position: 3 }));
  const ai = span("2026-12-01", 20, () => ({ impressions: 4, clicks: 0 }));
  const race = await setup({ final_through: "2026-12-15", ai_final_through: "2026-12-15", data_from: "2026-12-01", items_at: "2026-12-22T06:00:00+09:00" });
  // 옛 실행은 '12-18 까지 확정'이라는 답을 받았는데 구글 조회가 멈춰 있었다(표 180초 만료). 그 사이 새 실행이 표를 가져가 12-20 까지 저장했다.
  const old = fakeConsole({ all: Object.fromEntries(Object.keys(all).map((day) => [day, { impressions: 1, clicks: 0, position: 50 }])), ai, incomplete: "2026-12-19" });
  let taken = false;
  const stale = { ...old, calls: old.calls, queryDaily: async (asked) => {
    if (!taken) {
      taken = true;
      assert.deepEqual(await race.collect(fakeConsole({ all, ai }), { nowMs: NOW_MS + 180_001 }), { ok: true, newDays: 5, code: null, aiFailed: false, itemsFailed: false });
    }
    return old.queryDaily(asked);
  } };
  assert.deepEqual(await race.collect(stale), { ok: false, newDays: 0, code: "changed" });
  const saved = await race.property();
  assert.deepEqual([saved.final_through, saved.ai_final_through, saved.state, saved.collected_at], ["2026-12-20", "2026-12-20", "ok", new Date(NOW_MS + 180_001).toISOString()]);
  const rows = (await race.rowsOf()).daily.filter((row) => row.scope === "all");
  assert.deepEqual([rows.length, rows[0].day, rows.at(-1).day, rows.every((row) => row.impressions === 9)], [12, "2026-12-09", "2026-12-20", true], "옛 실행의 줄(노출 1)은 한 줄도 들어가지 않았다");
  assert.deepEqual(old.calls.map((call) => call[1]), ["all"], "거절된 뒤로는 구글에 더 묻지 않는다");
  // 옛 실행이 끝나며 '놓기'를 불러도 새 실행의 표를 풀지 못한다(여기서는 새 실행이 이미 끝나 표가 비어 있다 → 다음 실행이 돈다)
  assert.equal(typeof await race.store.beginRun(P, 120, NOW_MS + 180_002), "string");
});

test("도는 사이 홈페이지가 지워지거나 연결한 구글 속성이 바뀌면 결과를 버린다(성공 답이든 실패 답이든)", async () => {
  const all = span("2026-12-01", 20, () => ({ impressions: 9, clicks: 1, position: 3 }));
  const ai = span("2026-12-01", 20, () => ({ impressions: 4, clicks: 0 }));
  const interrupted = (google, during) => {
    let done = false;
    return { ...google, calls: google.calls, queryDaily: async (asked) => {
      if (!done) { done = true; await during(); }
      return google.queryDaily(asked);
    } };
  };
  for (const during of [(site) => site.store.deleteProperty(P), (site) => site.store.updateProperty(P, { google_site: "sc-domain:example-b.co.kr" })]) {
    for (const answer of [{ all, ai, items: ITEMS }, { fail: { all: googleError("permission_denied") } }]) {
      const site = await setup();
      const google = interrupted(fakeConsole(answer), () => during(site));
      assert.deepEqual(await site.collect(google), { ok: false, newDays: 0, code: "changed" });
      assert.deepEqual(google.calls.map((call) => call[1]), ["all"], "더 묻지 않는다");
      const saved = await site.property();
      assert.deepEqual([(await site.rowsOf())?.daily ?? [], (await site.rowsOf())?.items ?? []], [[], []]);
      if (saved) assert.deepEqual([saved.state, saved.error_code, saved.final_through, saved.data_from, saved.collected_at, saved.google_site], ["ok", null, null, null, null, "sc-domain:example-b.co.kr"]);
    }
  }
  // AI 까지 받은 뒤(저장 직전)에 바뀌면: 전체는 이미 저장됐고(그때는 속성이 그대로였다), AI 줄·상태·목록은 적지 않는다
  const late = await setup();
  const plain = fakeConsole({ all, ai, items: ITEMS });
  const google = { ...plain, queryDaily: async (asked) => { const reply = await plain.queryDaily(asked); if (asked.scope === "ai") await late.store.updateProperty(P, { google_site: "sc-domain:example-b.co.kr" }); return reply; } };
  assert.deepEqual(await late.collect(google), { ok: false, newDays: 0, code: "changed" });
  assert.deepEqual([await daysOf(late, "ai"), (await late.property()).ai_final_through, (await late.property()).collected_at, (await late.rowsOf()).items], [[], null, null, []]);
  // 목록을 받는 사이에 다른 속성으로 연결됨: 날짜 숫자·상태는 이미 저장됐고, 옛 속성의 목록은 저장하지 않는다
  const swapped = await setup();
  const base = fakeConsole({ all, ai, items: ITEMS });
  const during = { ...base, queryItems: async (asked) => { if (asked.kind === "ai_page") await swapped.store.updateProperty(P, { google_site: "sc-domain:example-b.co.kr" }); return base.queryItems(asked); } };
  assert.deepEqual(await swapped.collect(during), { ok: true, newDays: 20, code: null, aiFailed: false, itemsFailed: true });
  assert.deepEqual([(await swapped.rowsOf()).items, (await swapped.property()).items_at], [[], null]);
  // 표를 쥔 뒤에 다시 읽은 값으로 돈다: 부른 쪽이 들고 있던 옛 줄(멈추기 전·연결 전)이 아니라 지금 값
  const paused = await setup();
  const snapshot = await paused.property();
  await paused.store.updateProperty(P, { paused: true });
  const none = fakeConsole({ all, ai });
  assert.deepEqual(await collectProperty({ store: paused.store, searchConsole: none, property: snapshot, todayKst: TODAY, nowMs: NOW_MS }), { ok: false, newDays: 0, code: "paused" });
  await paused.store.updateProperty(P, { paused: false, final_through: "2026-12-19", data_from: "2026-12-01" });
  await collectProperty({ store: paused.store, searchConsole: none, property: snapshot, todayKst: TODAY, nowMs: NOW_MS });
  assert.deepEqual(none.calls[0], ["daily", "all", "2026-12-13", TODAY, SITE], "옛 줄에는 확정일이 없었지만(90일치) 지금 값(12-19)에서 7일째부터 읽는다");
});

test("열쇠가 없는 서버(configured 가 true 가 아님): 구글 함수를 부르지 않고 '구글 연결 설정 전'으로 적는다", async () => {
  for (const searchConsole of [{ configured: false }, {}, null, undefined, { configured: "yes", queryDaily: async () => { throw new Error("불렀다"); } }]) {
    const { collect, property, rowsOf } = await setup({ final_through: "2026-12-17", data_from: "2026-12-01" }, { daily: dailyOf("all", "2026-12-01", 17, 5) });
    assert.deepEqual(await collect(searchConsole), { ok: false, newDays: 0, code: "google_unconfigured" });
    const saved = await property();
    assert.deepEqual([saved.state, saved.error_code, saved.error_since, saved.collect_tried_at, saved.final_through, (await rowsOf()).daily.length],
      ["error", "google_unconfigured", TODAY, new Date(NOW_MS).toISOString(), "2026-12-17", 17]);
  }
});

test("시간 한도: 끝 시각을 구글 모듈에 넘기고, 남은 시간이 20초 미만이면 목록을 시작하지 않는다(날짜 숫자와 상태는 이미 저장돼 있다)", async () => {
  const data = { all: span("2026-12-01", 20, () => ({ impressions: 9, clicks: 1, position: 3 })), ai: span("2026-12-01", 20, () => ({ impressions: 4, clicks: 0 })), items: ITEMS };
  // 시계를 돌리는 가짜 구글: 날짜 조회 한 번에 cost 만큼 걸린다. 받은 끝 시각을 적어 둔다.
  const timed = (cost) => {
    const state = { now: 1_000_000, deadlines: [] };
    const plain = fakeConsole(data);
    const google = { ...plain, calls: plain.calls,
      queryDaily: async (asked) => { state.deadlines.push(asked.deadlineMs); state.now += cost; return plain.queryDaily(asked); },
      queryItems: async (asked) => { state.deadlines.push(asked.deadlineMs); return plain.queryItems(asked); } };
    return { state, google, clock: () => state.now };
  };
  // 끝 시각을 주지 않으면 시작 + 90초
  const fast = await setup();
  const quick = timed(1_000);
  assert.deepEqual(await fast.collect(quick.google, { clock: quick.clock }), { ok: true, newDays: 20, code: null, aiFailed: false, itemsFailed: false });
  assert.deepEqual(quick.state.deadlines, Array(5).fill(1_000_000 + 90_000), "전체·AI·목록 셋 모두 같은 끝 시각을 받는다");
  // 날짜 조회 둘에 36초씩: 남은 18초 → 목록은 시작하지 않는다. 날짜 숫자·확정일·상태는 저장돼 있다.
  const slow = await setup();
  const heavy = timed(36_000);
  assert.deepEqual(await slow.collect(heavy.google, { clock: heavy.clock }), { ok: true, newDays: 20, code: null, aiFailed: false, itemsFailed: true });
  assert.deepEqual(heavy.google.calls.map((call) => call[0]), ["daily", "daily"]);
  let saved = await slow.property();
  assert.deepEqual([saved.state, saved.final_through, saved.ai_final_through, saved.collected_at, saved.items_at, (await slow.rowsOf()).daily.length, (await slow.rowsOf()).items.length],
    ["ok", "2026-12-20", "2026-12-20", new Date(NOW_MS).toISOString(), null, 40, 0]);
  // 꼭 20초 남으면 시작한다
  const edge = await setup();
  const exact = timed(35_000);
  assert.deepEqual((await edge.collect(exact.google, { clock: exact.clock })).itemsFailed, false);
  assert.equal((await edge.property()).items_at, new Date(NOW_MS).toISOString());
  // 받은 끝 시각을 그대로 쓴다(정기 실행이 여러 곳에 나눠 준 시간)
  const given = await setup();
  const shared = timed(1_000);
  assert.deepEqual(await given.collect(shared.google, { clock: shared.clock, deadlineMs: 1_000_000 + 21_500 }), { ok: true, newDays: 20, code: null, aiFailed: false, itemsFailed: true });
  assert.deepEqual(shared.state.deadlines, [1_021_500, 1_021_500]);
  // 이미 끝 시각이 지났으면 시작하지 않는다(아무것도 적지 않는다)
  const over = await setup();
  const none = timed(0);
  assert.deepEqual(await over.collect(none.google, { clock: none.clock, deadlineMs: 1_000_000 }), { ok: false, newDays: 0, code: "deadline" });
  assert.deepEqual([none.google.calls, (await over.property()).collect_tried_at], [[], null]);
  // 구글 모듈이 끝 시각에 걸려 timeout 을 던지면 평소의 '구글 응답 없음'이다
  const cut = await setup();
  assert.deepEqual(await cut.collect(fakeConsole({ ...data, fail: { all: googleError("timeout") } })), { ok: false, newDays: 0, code: "google_no_response" });
  saved = await cut.property();
  assert.deepEqual([saved.state, saved.error_code], ["error", "google_no_response"]);
});

test("AI 쪽 목록: AI 날짜 조회가 실패했거나 모름이면 옛 목록을 그대로 두고, 셋을 다 받은 날에만 받은 시각을 올린다", async () => {
  const keep = ["query", "page", "ai_page"].map((kind) => ({ property_id: P, kind, rank: 1, name: `지난 ${kind}`, impressions: 1, clicks: 0, position: null, range_start: "2026-11-01", range_end: "2026-11-28" }));
  const data = { all: { "2026-12-20": { impressions: 6, clicks: 1, position: 4 } }, items: ITEMS };
  const names = async (site) => Object.fromEntries((await site.rowsOf()).items.filter((row) => row.rank === 1).map((row) => [row.kind, row.name]));
  for (const [broken, flags] of [[{ fail: { ai: googleError("quota") } }, { aiFailed: true, itemsFailed: false }], [{ unsure: { ai: true } }, { aiFailed: false, itemsFailed: false, aiUnsure: true }]]) {
    const site = await setup({ final_through: "2026-12-17", ai_final_through: "2026-12-17", data_from: "2026-10-01", items_at: "2026-12-10T06:00:00+09:00" }, { items: keep });
    const google = fakeConsole({ ...data, ...broken });
    assert.deepEqual(await site.collect(google), { ok: true, newDays: 3, code: null, ...flags });
    assert.deepEqual(google.calls.filter((call) => call[0] === "items").map((call) => call[1]), ["query", "page"]);
    assert.deepEqual(await names(site), { query: "원목 식탁", page: "https://example-a.co.kr/", ai_page: "지난 ai_page" });
    assert.equal((await site.property()).items_at, "2026-12-10T06:00:00+09:00", "받은 시각은 그대로 → 다음 날 다시 받는다");
    // 다음 날 AI 가 되면 셋을 다 받고 그때 올린다
    const nextDay = { todayKst: "2026-12-24", nowMs: NOW_MS + 86_400_000 };
    const again = fakeConsole({ ...data, incomplete: "2026-12-22", googleToday: "2026-12-23" });
    assert.deepEqual(await site.collect(again, nextDay), { ok: true, newDays: 1, code: null, aiFailed: false, itemsFailed: false });
    assert.deepEqual(again.calls.filter((call) => call[0] === "items").map((call) => call[1]), ["query", "page", "ai_page"]);
    assert.deepEqual([(await names(site)).ai_page, (await site.property()).items_at], ["https://example-a.co.kr/care", new Date(nextDay.nowMs).toISOString()]);
  }
  // AI 조회는 성공했지만(줄 0개) AI 답의 확정일이 전체보다 하루 앞이다: AI 가 뒤처진 날이다.
  // '조회에 성공했는가'가 아니라 'AI 를 이번 확정일까지 받았는가'로 판단한다 → 검색어·쪽만 바꾸고 AI 쪽 목록·받은 시각은 그대로.
  const behind = await setup({ final_through: "2026-12-17", ai_final_through: "2026-12-17", data_from: "2026-10-01", items_at: "2026-12-10T06:00:00+09:00" }, { items: keep });
  const plain = fakeConsole(data);
  const lagging = { ...plain, calls: plain.calls, queryDaily: async (asked) => (asked.scope === "all" ? plain.queryDaily(asked)
    : { rows: [], finalThrough: "2026-12-19", firstIncomplete: "2026-12-20", googleToday: GOOGLE_TODAY, unsure: false }) };
  assert.deepEqual(await behind.collect(lagging), { ok: true, newDays: 3, code: null, aiFailed: false, itemsFailed: false });
  assert.deepEqual([(await behind.property()).final_through, (await behind.property()).ai_final_through], ["2026-12-20", "2026-12-19"]);
  assert.deepEqual(plain.calls.filter((call) => call[0] === "items").map((call) => call[1]), ["query", "page"]);
  assert.deepEqual(await names(behind), { query: "원목 식탁", page: "https://example-a.co.kr/", ai_page: "지난 ai_page" });
  assert.equal((await behind.property()).items_at, "2026-12-10T06:00:00+09:00");
  // 받은 지 일주일이 안 된 목록은 AI 가 뒤처졌어도 건드리지 않는다(물을 날이 아니다)
  const recent = await setup({ final_through: "2026-12-17", ai_final_through: "2026-12-17", data_from: "2026-10-01", items_at: "2026-12-22T06:00:00+09:00" }, { items: keep });
  const quiet = fakeConsole({ ...data, fail: { ai: googleError("quota") } });
  await recent.collect(quiet);
  assert.deepEqual([quiet.calls.filter((call) => call[0] === "items"), (await recent.rowsOf()).items], [[], keep]);
});

// ───────── 배포 전 검수 3차에서 더한 규칙(수집)

// 저장소의 함수 하나를 바꿔 끼운 것(나머지는 그대로)
const swap = (store, replace) => new Proxy(store, { get: (target, name) => (Object.hasOwn(replace, name) ? replace[name] : target[name]) });

test("표를 잃은 옛 수집은 뒤늦게 상태를 쓰지 못한다: 새 실행이 적은 '정상'을 옛 실행의 '오류'가 덮지 못하고, 그 반대도 못 한다", async () => {
  const all = span("2026-12-01", 20, () => ({ impressions: 9, clicks: 1, position: 3 }));
  const seeded = { final_through: "2026-12-15", ai_final_through: "2026-12-15", data_from: "2026-12-01", items_at: "2026-12-22T06:00:00+09:00" };
  const LATER = NOW_MS + 180_001; // 옛 실행의 표(180초)가 만료된 뒤
  // takeover: 옛 실행이 구글 답을 기다리는 사이 표가 만료되고 새 실행이 돈다
  const slow = (google, takeover) => {
    let done = false;
    return { ...google, calls: google.calls, queryDaily: async (asked) => { if (!done) { done = true; await takeover(); } return google.queryDaily(asked); } };
  };

  // 1) 새 실행은 성공('정상'), 옛 실행은 구글 오류로 끝남 → 옛 실행의 '오류'가 적히지 않는다
  for (const code of ["network", "permission_denied"]) {
    const site = await setup(seeded);
    const old = slow(fakeConsole({ fail: { all: googleError(code) } }), async () => {
      assert.equal((await site.collect(fakeConsole({ all }), { nowMs: LATER })).ok, true);
    });
    assert.deepEqual(await site.collect(old), { ok: false, newDays: 0, code: "changed" }, code);
    const saved = await site.property();
    assert.deepEqual([saved.state, saved.error_code, saved.error_since, saved.final_through, saved.collected_at, saved.collect_tried_at],
      ["ok", null, null, "2026-12-20", new Date(LATER).toISOString(), new Date(LATER).toISOString()], code);
  }
  // 2) 새 실행은 구글 오류('오류'), 옛 실행은 성공한 답을 들고 있음 → 옛 실행의 줄도 '정상'도 적히지 않는다
  const site = await setup(seeded);
  const old = slow(fakeConsole({ all }), async () => {
    assert.deepEqual(await site.collect(fakeConsole({ fail: { all: googleError("network") } }), { nowMs: LATER }), { ok: false, newDays: 0, code: "google_no_response" });
  });
  assert.deepEqual(await site.collect(old), { ok: false, newDays: 0, code: "changed" });
  let saved = await site.property();
  assert.deepEqual([saved.state, saved.error_code, saved.error_since, saved.final_through, saved.collected_at, (await site.rowsOf()).daily.length], ["error", "google_no_response", TODAY, "2026-12-15", null, 0]);
  // 3) 날짜 숫자를 저장한 뒤(표가 그때는 내 것이었다) 표를 잃으면: '정상'·수집 시각·목록을 적지 않는다 → 다음 실행이 이어서 적는다
  const late = await setup({ ...seeded, state: "error", error_code: "google_no_response", error_since: "2026-12-19", items_at: null });
  const base = fakeConsole({ all, items: ITEMS });
  const losing = { ...base, calls: base.calls, queryDaily: async (asked) => {
    const reply = await base.queryDaily(asked);
    if (asked.scope === "ai") assert.equal(typeof await late.store.beginRun(P, 120, LATER), "string"); // AI 답을 받는 사이 표가 넘어갔다
    return reply;
  } };
  assert.deepEqual(await late.collect(losing), { ok: false, newDays: 0, code: "changed" });
  saved = await late.property();
  assert.deepEqual([saved.final_through, saved.ai_final_through, saved.state, saved.error_since, saved.collected_at, saved.items_at], ["2026-12-20", "2026-12-15", "error", "2026-12-19", null, null]);
  assert.deepEqual(base.calls.filter((call) => call[0] === "items"), []);
  // 구글에 묻기 직전에 표가 아직 내 것인지 본다: 이미 잃었으면(표를 쥔 직후 주소·속성이 바뀌어 무효가 됨) 구글에 한 번도 묻지 않고 changed 로 끝난다
  const gone = await setup(seeded);
  const asked = fakeConsole({ all });
  const checks = [];
  const voided = swap(gone.store, { patchRun: async (...args) => { checks.push(args[2]); return false; } });
  assert.deepEqual(await collectProperty({ store: voided, searchConsole: asked, property: await gone.property(), todayKst: TODAY, nowMs: NOW_MS }), { ok: false, newDays: 0, code: "changed" });
  assert.deepEqual([asked.calls, checks, (await gone.property()).collect_tried_at, (await gone.property()).final_through, (await gone.rowsOf()).daily], [[], [{}], null, "2026-12-15", []], "아무 칸도 바꾸지 않는 저장으로 표만 확인한다");
  // 실제로 겹치는 모습: 수집이 표를 쥐고 그 홈페이지를 다시 읽은 직후, [연결 확인]이 구글에 등록된 주소(www)로 바꿨다(주소가 바뀌면 표가 무효가 된다).
  // 구글 속성 값은 그대로라 '속성이 바뀌었나' 검사로는 걸리지 않는다 — 표 확인이 막는다.
  const moved = await setup(seeded);
  let reads = 0;
  const during = swap(moved.store, { getProperty: async (...args) => {
    reads += 1;
    const row = await moved.store.getProperty(...args);
    if (reads === 1) assert.equal(await moved.store.connectSite(P, "example-a.co.kr", SITE, { site_host: "www.example-a.co.kr" }), true);
    return row;
  } });
  const google = fakeConsole({ all });
  assert.deepEqual(await collectProperty({ store: during, searchConsole: google, property: await moved.property(), todayKst: TODAY, nowMs: NOW_MS }), { ok: false, newDays: 0, code: "changed" });
  assert.deepEqual([google.calls, (await moved.property()).site_host, (await moved.property()).collect_tried_at, (await moved.property()).final_through], [[], "www.example-a.co.kr", null, "2026-12-15"]);
  // 상태 저장만 거절되는 경우(날짜 숫자는 표가 내 것일 때 저장됨): '정상'도 시도한 시각도 적히지 않고 changed 로 끝난다
  const lateLoss = await setup(seeded);
  let patched = 0;
  const losing2 = swap(lateLoss.store, { patchRun: async (...args) => { patched += 1; return patched === 1 ? lateLoss.store.patchRun(...args) : false; } });
  const asked2 = fakeConsole({ all });
  assert.deepEqual(await collectProperty({ store: losing2, searchConsole: asked2, property: await lateLoss.property(), todayKst: TODAY, nowMs: NOW_MS }), { ok: false, newDays: 0, code: "changed" });
  assert.deepEqual([asked2.calls.map((call) => call[1]), (await lateLoss.property()).collect_tried_at, (await lateLoss.property()).collected_at, (await lateLoss.property()).final_through], [["all", "ai"], null, null, "2026-12-20"]);
});

test("정기 실행(onlyIfDue): 표를 쥐고 다시 읽어 보니 오늘 이미 시도한 곳이면 구글에 묻지 않고 건너뛴다. 손으로 누른 실행은 그대로 돈다", async () => {
  const data = { all: span("2026-12-01", 20, () => ({ impressions: 9, clicks: 1, position: 3 })), items: ITEMS };
  const site = await setup();
  const snapshot = await site.property(); // 정기 실행이 목록을 읽은 시점(아직 아무도 안 돌림)
  // 그 사이 사람이 [다시 수집]을 눌러 오늘 치를 받았다
  assert.equal((await site.collect(fakeConsole(data))).ok, true);
  const before = JSON.stringify([await site.property(), await site.rowsOf()]);
  const google = fakeConsole(data);
  const cron = (over = {}) => collectProperty({ store: site.store, searchConsole: google, property: snapshot, todayKst: TODAY, nowMs: NOW_MS + 600_000, onlyIfDue: true, ...over });
  assert.deepEqual(await cron(), { ok: true, skipped: true });
  assert.deepEqual([google.calls, JSON.stringify([await site.property(), await site.rowsOf()])], [[], before], "아무것도 묻지 않고 아무것도 적지 않는다");
  // 실패한 시도였어도 오늘 한 번 시도했으면 같다
  const failed = await setup();
  await failed.collect(fakeConsole({ fail: { all: googleError("network") } }));
  assert.deepEqual(await collectProperty({ store: failed.store, searchConsole: google, property: await failed.property(), todayKst: TODAY, nowMs: NOW_MS + 600_000, onlyIfDue: true }), { ok: true, skipped: true });
  // 건너뛴 뒤 표는 놓여 있다. 손으로 누른 실행(onlyIfDue 없음)은 오늘 했어도 돈다.
  assert.deepEqual(await cron({ onlyIfDue: false }), { ok: true, newDays: 0, code: null, aiFailed: false, itemsFailed: false });
  assert.equal(google.calls.length, 2);
  // 날짜는 한국 날짜로 가른다: 어제(12-22 23:59 KST) 시도한 곳은 오늘 돈다, 오늘 00:00 KST 에 시도한 곳은 건너뛴다
  for (const [triedAt, skipped] of [["2026-12-22T23:59:59+09:00", false], ["2026-12-23T00:00:00+09:00", true], ["2026-12-22T15:00:00.000Z", true], [null, false], ["이상한 글", false]]) {
    const one = await setup({ collect_tried_at: triedAt });
    const result = await collectProperty({ store: one.store, searchConsole: fakeConsole(data), property: await one.property(), todayKst: TODAY, nowMs: NOW_MS, onlyIfDue: true });
    assert.equal(result.skipped === true, skipped, String(triedAt));
  }
  // 다른 실행이 돌고 있으면 건너뛰는 것이 아니라 busy 다(정기 실행이 잠시 뒤 다시 부른다)
  const busy = await setup();
  await busy.store.beginRun(P, 120, NOW_MS);
  assert.deepEqual(await collectProperty({ store: busy.store, searchConsole: google, property: await busy.property(), todayKst: TODAY, nowMs: NOW_MS, onlyIfDue: true }), { ok: false, newDays: 0, code: "busy" });
});

test("이번 실행에서 AI 날짜 조회가 실패했으면 AI 쪽 목록을 바꾸지 않는다 — 어제까지 받아 둔 AI 확정일이 이번 확정일을 덮고 있어도", async () => {
  const keep = ["query", "page", "ai_page"].map((kind) => ({ property_id: P, kind, rank: 1, name: `지난 ${kind}`, impressions: 1, clicks: 0, position: null, range_start: "2026-11-01", range_end: "2026-11-28" }));
  const names = async (site) => Object.fromEntries((await site.rowsOf()).items.filter((row) => row.rank === 1).map((row) => [row.kind, row.name]));
  // 어제 12-20 까지 전체·AI 를 모두 받았다. 오늘 구글은 여전히 12-20 까지만 확정이라고 한다(확정일이 나아가지 않는 날).
  const seeded = { final_through: "2026-12-20", ai_final_through: "2026-12-20", data_from: "2026-10-01", ai_seen: true, items_at: "2026-12-10T06:00:00+09:00" };
  const data = { all: { "2026-12-20": { impressions: 6, clicks: 1, position: 4 } }, items: { ...ITEMS, ai_page: [] } };
  for (const [broken, flags] of [[{ fail: { ai: googleError("quota") } }, { aiFailed: true, itemsFailed: false }], [{ unsure: { ai: true } }, { aiFailed: false, itemsFailed: false, aiUnsure: true }]]) {
    const site = await setup(seeded, { items: keep });
    const google = fakeConsole({ ...data, ...broken });
    assert.deepEqual(await site.collect(google), { ok: true, newDays: 0, code: null, ...flags });
    assert.deepEqual(google.calls.filter((call) => call[0] === "items").map((call) => call[1]), ["query", "page"]);
    assert.deepEqual(await names(site), { query: "원목 식탁", page: "https://example-a.co.kr/", ai_page: "지난 ai_page" }, "빈 답으로 지워지지 않았다");
    assert.equal((await site.property()).items_at, "2026-12-10T06:00:00+09:00", "받은 시각은 그대로 → 다음 날 셋을 다시 받는다");
  }
  // AI 저장이 DB 오류로 실패한 날도 같다
  const flaky = await setup(seeded, { items: keep });
  const failing = swap(flaky.store, { applyDaily: async (id, token, site, scope, ...rest) => { if (scope === "ai") throw new StoreError("57014"); return flaky.store.applyDaily(id, token, site, scope, ...rest); } });
  const asked = fakeConsole(data);
  assert.deepEqual(await collectProperty({ store: failing, searchConsole: asked, property: await flaky.property(), todayKst: TODAY, nowMs: NOW_MS }), { ok: true, newDays: 0, code: null, aiFailed: true, itemsFailed: false });
  assert.deepEqual([asked.calls.filter((call) => call[0] === "items").map((call) => call[1]), (await names(flaky)).ai_page, (await flaky.property()).items_at], [["query", "page"], "지난 ai_page", "2026-12-10T06:00:00+09:00"]);
  // 이번 AI 답이 12-17 까지만 확정이라 그날까지만 저장했다(저장은 성공). 예전에 12-20 까지 받아 둔 값(누적)은 그대로 12-20 이지만,
  // 이번 실행이 실제로 덮은 것은 12-17 까지다 → AI 쪽 목록을 받지도 바꾸지도 않는다(빈 답으로 지워지지 않는다). 받은 시각도 그대로.
  const partial = await setup(seeded, { items: keep, daily: dailyOf("ai", "2026-12-10", 11, 2) });
  const plain = fakeConsole(data);
  const aiCalls = [];
  const lagging = { ...plain, calls: plain.calls, queryDaily: async (asked) => {
    if (asked.scope === "all") return plain.queryDaily(asked);
    aiCalls.push([asked.start, asked.end]);
    return { rows: [{ day: "2026-12-17", impressions: 5, clicks: 0 }], finalThrough: "2026-12-17", firstIncomplete: "2026-12-18", googleToday: GOOGLE_TODAY, unsure: false };
  } };
  assert.deepEqual(await partial.collect(lagging), { ok: true, newDays: 0, code: null, aiFailed: false, itemsFailed: false });
  assert.deepEqual([aiCalls, (await partial.property()).final_through, (await partial.property()).ai_final_through], [[["2026-12-14", TODAY]], "2026-12-20", "2026-12-20"]);
  assert.deepEqual((await partial.rowsOf()).daily.filter((row) => row.scope === "ai").map((row) => [row.day.slice(8), row.impressions]),
    [["10", 2], ["11", 2], ["12", 2], ["13", 2], ["17", 5], ["18", 2], ["19", 2], ["20", 2]], "AI 줄은 12-14 ~ 12-17 만 바꿔 끼웠다");
  assert.deepEqual(plain.calls.filter((call) => call[0] === "items").map((call) => call[1]), ["query", "page"]);
  assert.deepEqual([await names(partial), (await partial.property()).items_at], [{ query: "원목 식탁", page: "https://example-a.co.kr/", ai_page: "지난 ai_page" }, "2026-12-10T06:00:00+09:00"]);
  // AI 를 받은 날은 구글이 빈 목록을 주면 빈 목록으로 바꾼다(그것이 지금의 사실이다)
  const fine = await setup(seeded, { items: keep });
  assert.deepEqual(await fine.collect(fakeConsole(data)), { ok: true, newDays: 0, code: null, aiFailed: false, itemsFailed: false });
  assert.deepEqual([await names(fine), (await fine.property()).items_at], [{ query: "원목 식탁", page: "https://example-a.co.kr/" }, new Date(NOW_MS).toISOString()]);
});

test("작업 표: 수집은 180초(더 긴 끝 시각을 받으면 남은 시간 + 60초) 쥐고, 놓기가 실패하면 한 번 더 놓는다", async () => {
  const data = { all: span("2026-12-01", 20, () => ({ impressions: 9, clicks: 1, position: 3 })), items: ITEMS };
  // 쥐는 시간
  for (const [when, seconds] of [[{}, 180], [{ clock: () => 1_000_000, deadlineMs: 1_000_000 + 60_000 }, 180], [{ clock: () => 1_000_000, deadlineMs: 1_000_000 + 120_000 }, 180],
    [{ clock: () => 1_000_000, deadlineMs: 1_000_000 + 120_001 }, 181], [{ clock: () => 1_000_000, deadlineMs: 1_000_000 + 300_000 }, 360]]) {
    const site = await setup();
    const begun = [];
    const watching = swap(site.store, { beginRun: async (...args) => { begun.push(args); return site.store.beginRun(...args); } });
    await collectProperty({ store: watching, searchConsole: fakeConsole(data), property: await site.property(), todayKst: TODAY, nowMs: NOW_MS, ...when });
    assert.deepEqual(begun, [[P, seconds, NOW_MS]], JSON.stringify(when.deadlineMs ?? null));
  }
  // 놓기: 첫 시도가 실패해도 두 번째에 풀린다. 결과는 그대로다.
  for (const failures of [1, 2]) {
    const site = await setup();
    let calls = 0;
    const flaky = swap(site.store, { endRun: async (...args) => { calls += 1; if (calls <= failures) throw new StoreError("57014"); return site.store.endRun(...args); } });
    assert.deepEqual(await collectProperty({ store: flaky, searchConsole: fakeConsole(data), property: await site.property(), todayKst: TODAY, nowMs: NOW_MS }),
      { ok: true, newDays: 20, code: null, aiFailed: false, itemsFailed: false }, `놓기 실패 ${failures}번`);
    assert.equal(calls, 2, "한 번 더 해 보고, 그래도 안 되면 그만둔다");
    // 한 번만 실패했으면 표가 풀려 있다. 두 번 다 실패하면 만료(180초)까지 남는다 — 그 뒤에는 다른 실행이 가져간다.
    assert.equal(typeof await site.store.beginRun(P, 120, NOW_MS), failures === 1 ? "string" : "object");
    if (failures === 2) assert.equal(typeof await site.store.beginRun(P, 120, NOW_MS + 180_001), "string");
  }
  // 수집이 실패로 끝나도 놓기를 다시 해 본다
  const failed = await setup();
  let calls = 0;
  const flaky = swap(failed.store, { endRun: async (...args) => { calls += 1; if (calls === 1) throw new Error("연결 끊김"); return failed.store.endRun(...args); } });
  assert.equal((await collectProperty({ store: flaky, searchConsole: fakeConsole({ fail: { all: googleError("network") } }), property: await failed.property(), todayKst: TODAY, nowMs: NOW_MS })).code, "google_no_response");
  assert.deepEqual([calls, typeof await failed.store.beginRun(P, 120, NOW_MS)], [2, "string"]);
});

test("시작도 못 한 실패와 돌다가 난 실패를 가른다(수집): 구글에 묻기 전의 오류는 밖으로 던지고 시도한 시각을 적지 않으며, 구글에 물은 뒤의 오류는 internal 로 돌려준다", async () => {
  const data = { all: span("2026-12-01", 20, () => ({ impressions: 9, clicks: 1, position: 3 })), ai: span("2026-12-01", 20, () => ({ impressions: 1, clicks: 0 })), items: ITEMS };
  const boom = (error) => async () => { throw error; };
  const before = { collect_tried_at: "2026-12-22T06:10:00+09:00" }; // 어제의 시도
  // 표가 풀려 있는가(다음 실행이 바로 쥘 수 있는가)
  const free = async (site, label) => {
    const token = await site.store.beginRun(P, 120, NOW_MS);
    assert.equal(typeof token, "string", `${label}: 표가 풀려 있다`);
    await site.store.endRun(P, token);
  };
  // n 번째 호출만 실패하는 함수
  const failNth = (real, nth, error) => { let n = 0; return async (...args) => { n += 1; if (n === nth) throw error; return real(...args); }; };

  // ① 구글에 묻기 전: 표를 쥐는 중 / 표를 쥔 직후 다시 읽기 / (열쇠 없는 서버) 상태 저장이 실패
  //    → 예외가 밖으로 나오고, 구글 호출 0회, 시도한 시각은 어제 그대로, 표는 풀려 있다. 부른 쪽(정기 실행)이 잠시 뒤 다시 부른다.
  for (const [label, replace, searchConsole] of [
    ["표를 쥐는 중(DB 오류)", { beginRun: boom(new StoreError("57014")) }, null],
    ["표를 쥐는 중(연결 끊김)", { beginRun: boom(new TypeError("fetch failed")) }, null],
    ["표를 쥔 직후 다시 읽기", (site) => ({ getProperty: failNth((...args) => site.store.getProperty(...args), 1, new StoreError("08006")) }), null],
    ["열쇠 없는 서버의 상태 저장(바깥 요청 전 patchRun)", { patchRun: boom(new StoreError("57014")) }, { configured: false }],
    ["열쇠 없는 서버의 다시 읽기", (site) => ({ getProperty: failNth((...args) => site.store.getProperty(...args), 2, new TypeError("x")) }), { configured: false }],
    ["구글에 묻기 직전의 표 확인(DB 오류)", (site) => ({ patchRun: failNth((...args) => site.store.patchRun(...args), 1, new StoreError("57014")) }), null],
    ["구글에 묻기 직전의 표 확인(연결 끊김)", (site) => ({ patchRun: failNth((...args) => site.store.patchRun(...args), 1, new TypeError("fetch failed")) }), null],
  ]) {
    const site = await setup(before);
    const google = searchConsole ?? fakeConsole(data);
    const store = swap(site.store, typeof replace === "function" ? replace(site) : replace);
    await assert.rejects(collectProperty({ store, searchConsole: google, property: await site.property(), todayKst: TODAY, nowMs: NOW_MS }), (thrown) => thrown instanceof StoreError || thrown instanceof TypeError, label);
    const saved = await site.property();
    assert.deepEqual([google.calls ?? [], saved.collect_tried_at, saved.state, saved.error_code, (await site.rowsOf()).daily], [[], before.collect_tried_at, "ok", null, []], label);
    await free(site, label);
    // 그래서 정기 실행이 다시 부르면(onlyIfDue) 건너뛰지 않고 돈다
    assert.equal((await collectProperty({ store: site.store, searchConsole: fakeConsole(data), property: await site.property(), todayKst: TODAY, nowMs: NOW_MS + 60_000, onlyIfDue: true })).ok, true, label);
  }

  // ③ 구글 답을 받은 직후의 시도 시각 저장이 실패(DB 가 잠깐 안 됨): 받은 답을 버리지 않고 끝까지 간다.
  //    날짜 숫자가 저장되고, 끝의 상태 저장에서 시도한 시각이 함께 적힌다. 결과는 internal 이 아니다.
  for (const error of [new StoreError("57014"), new TypeError("fetch failed")]) {
    const site = await setup(before);
    const patches = [];
    // 첫 저장은 묻기 직전의 표 확인(빈 저장), 둘째가 구글이 답한 직후의 시도 시각 저장이다 — 그 둘째가 실패한다
    const flaky = swap(site.store, { patchRun: failNth(async (...args) => { patches.push(args[2]); return site.store.patchRun(...args); }, 2, error) });
    assert.deepEqual(await collectProperty({ store: flaky, searchConsole: fakeConsole(data), property: await site.property(), todayKst: TODAY, nowMs: NOW_MS }), { ok: true, newDays: 20, code: null, aiFailed: false, itemsFailed: false });
    const saved = await site.property();
    assert.deepEqual([saved.collect_tried_at, saved.collected_at, saved.final_through, saved.state, (await site.rowsOf()).daily.length], [new Date(NOW_MS).toISOString(), new Date(NOW_MS).toISOString(), "2026-12-20", "ok", 40]);
    assert.deepEqual(patches, [{}, { state: "ok", error_code: null, error_since: null, collected_at: new Date(NOW_MS).toISOString(), collect_tried_at: new Date(NOW_MS).toISOString() }], "끝의 상태 저장에 시도한 시각을 함께 싣는다");
  }
  // 구글이 실패한 날도 같다: 직후 저장이 실패해도 '오류' 상태 저장에 시도한 시각이 실린다
  const down = await setup(before);
  const downStore = swap(down.store, { patchRun: failNth((...args) => down.store.patchRun(...args), 2, new StoreError("57014")) });
  assert.deepEqual(await collectProperty({ store: downStore, searchConsole: fakeConsole({ fail: { all: googleError("network") } }), property: await down.property(), todayKst: TODAY, nowMs: NOW_MS }), { ok: false, newDays: 0, code: "google_no_response" });
  assert.deepEqual([(await down.property()).state, (await down.property()).collect_tried_at], ["error", new Date(NOW_MS).toISOString()]);
  // 확정일을 모르는 날(상태를 적지 않는 길)도 직후 저장이 실패했으면 끝에서 한 번 더 적는다
  const unsure = await setup(before);
  const unsureStore = swap(unsure.store, { patchRun: failNth((...args) => unsure.store.patchRun(...args), 2, new StoreError("57014")) });
  assert.deepEqual(await collectProperty({ store: unsureStore, searchConsole: fakeConsole({ unsure: { all: true } }), property: await unsure.property(), todayKst: TODAY, nowMs: NOW_MS }), { ok: true, newDays: 0, code: null, noFinal: true });
  assert.equal((await unsure.property()).collect_tried_at, new Date(NOW_MS).toISOString(), "구글에 묻기는 했다");
  // 평소(저장이 되는 날)에는 묻기 직전에 표만 확인하고(빈 저장), 구글이 답한 직후 한 번, 끝의 상태 저장에 한 번 싣는다
  const usual = await setup(before);
  const seen = [];
  await collectProperty({ store: swap(usual.store, { patchRun: async (...args) => { seen.push(Object.keys(args[2]).join(",")); return usual.store.patchRun(...args); } }), searchConsole: fakeConsole(data), property: await usual.property(), todayKst: TODAY, nowMs: NOW_MS });
  assert.deepEqual(seen, ["", "collect_tried_at", "state,error_code,error_since,collected_at,collect_tried_at"]);

  // ④ 구글에 물은 뒤: 저장소·구글 가짜가 어디서 던지든(우리 코드의 실수·DB 오류) 예외가 밖으로 나오지 않고 internal 이며, 시도한 시각이 적히고 표가 풀려 있다
  const cases = [
    ["구글 전체 조회(우리 코드의 실수)", () => ({}), { ...fakeConsole(data), queryDaily: boom(new TypeError("x is not a function")) }],
    ["구글 AI 조회", () => ({}), (() => { const plain = fakeConsole(data); return { ...plain, queryDaily: async (asked) => { if (asked.scope === "ai") throw new RangeError("x"); return plain.queryDaily(asked); } }; })()],
    ["전체 저장(DB 오류)", () => ({ applyDaily: boom(new StoreError("57014")) }), fakeConsole(data)],
    ["전체 저장(우리 코드의 실수)", () => ({ applyDaily: boom(new TypeError("x")) }), fakeConsole(data)],
    ["상태 저장 전 다시 읽기", (site) => ({ getProperty: failNth((...args) => site.store.getProperty(...args), 2, new StoreError("08006")) }), fakeConsole(data)],
    ["구글 목록 조회", () => ({}), { ...fakeConsole(data), queryItems: boom(new TypeError("x")) }],
    ["목록 저장", () => ({ applyItems: boom(new TypeError("x")) }), fakeConsole(data)],
  ];
  for (const [label, replace, searchConsole] of cases) {
    const site = await setup(before);
    const result = await collectProperty({ store: swap(site.store, replace(site)), searchConsole, property: await site.property(), todayKst: TODAY, nowMs: NOW_MS });
    assert.deepEqual(result, { ok: false, newDays: 0, code: "internal" }, label);
    assert.equal((await site.property()).collect_tried_at, new Date(NOW_MS).toISOString(), `${label}: 오늘 시도함`);
    await free(site, label);
    assert.equal(JSON.stringify(result).includes("x"), false, "오류 글은 싣지 않는다");
  }
  // 상태 저장이 던지면(DB 오류) internal 이다. 날짜 숫자는 이미 한 묶음으로 저장돼 있다.
  const late = await setup(before);
  const lateStore = swap(late.store, { patchRun: failNth((...args) => late.store.patchRun(...args), 3, new StoreError("57014")) });
  assert.deepEqual(await collectProperty({ store: lateStore, searchConsole: fakeConsole(data), property: await late.property(), todayKst: TODAY, nowMs: NOW_MS }), { ok: false, newDays: 0, code: "internal" });
  assert.deepEqual([(await late.property()).final_through, (await late.property()).collected_at ?? null, (await late.property()).collect_tried_at], ["2026-12-20", null, new Date(NOW_MS).toISOString()]);
  // 날짜 숫자와 상태를 다 적은 뒤(목록 단계)에 난 오류여도 결과는 internal 이다. 저장된 숫자는 그대로 남는다.
  const kept = await setup();
  assert.equal((await collectProperty({ store: swap(kept.store, { applyItems: boom(new TypeError("x")) }), searchConsole: fakeConsole(data), property: await kept.property(), todayKst: TODAY, nowMs: NOW_MS })).code, "internal");
  assert.deepEqual([(await kept.property()).final_through, (await kept.property()).state, (await kept.property()).collect_tried_at, (await kept.rowsOf()).daily.length], ["2026-12-20", "ok", new Date(NOW_MS).toISOString(), 40]);
});

test("구글 답의 숫자가 DB 칸에 담을 수 없는 크기면 그 답 전체를 믿지 않는다(노출·클릭 0~2,147,483,647, 순위는 소수 넷째 자리로 반올림해 0 이상 100000 미만)", async () => {
  const day = (over) => ({ day: "2026-12-20", impressions: 5, clicks: 1, position: 3, ...over });
  const replyWith = (row) => ({ ...fakeConsole(), queryDaily: async ({ scope }) => ({ rows: scope === "all" ? [day({ day: "2026-12-19" }), row] : [], finalThrough: "2026-12-20", firstIncomplete: "2026-12-21", googleToday: GOOGLE_TODAY, unsure: false }) });
  // 순위 칸(numeric(9,4))은 DB 가 소수 넷째 자리로 반올림해 담는다: 99999.99995 는 100000.0000 이 되어 넘치고, −0.00005 는 −0.0001 이 된다
  for (const over of [{ impressions: 2_147_483_648 }, { impressions: 2_147_483_648, clicks: 2_147_483_648 }, { position: 100_000 }, { position: 1e9 }, { position: -0.1 }, { position: Infinity },
    { position: 99_999.99995 }, { position: 99_999.99999 }, { position: -0.00005 }, { position: -0.0001 }, { position: NaN }]) {
    const { collect, rowsOf, property } = await setup();
    assert.deepEqual(await collect(replyWith(day(over))), { ok: false, newDays: 0, code: "google_no_response" }, JSON.stringify(over));
    assert.deepEqual([(await rowsOf()).daily, (await property()).state, (await property()).final_through], [[], "error", null]);
  }
  // 끝값은 받는다
  for (const over of [{ impressions: 2_147_483_647, clicks: 2_147_483_647 }, { position: 99_999.9 }, { position: 99_999.99994 }, { position: 99_999.9999 }, { position: 0 }, { position: -0.00004 }, { impressions: 0, clicks: 0, position: null }]) {
    const { collect, rowsOf } = await setup({ items_at: "2026-12-22T06:00:00+09:00" });
    assert.equal((await collect(replyWith(day(over)))).ok, true, JSON.stringify(over));
    assert.deepEqual((await rowsOf()).daily.map((row) => row.day), ["2026-12-19", "2026-12-20"]);
  }
  // AI 답만 벗어나면 AI 만 실패(전체는 저장), 목록 답이 벗어나면 목록은 하나도 바꾸지 않는다
  const plain = fakeConsole({ all: { "2026-12-20": { impressions: 5, clicks: 1, position: 3 } }, items: ITEMS });
  const badAi = await setup();
  assert.deepEqual(await badAi.collect({ ...plain, queryDaily: async (asked) => (asked.scope === "all" ? plain.queryDaily(asked)
    : { rows: [{ day: "2026-12-20", impressions: 3_000_000_000, clicks: 0 }], finalThrough: "2026-12-20", firstIncomplete: "2026-12-21", googleToday: GOOGLE_TODAY, unsure: false }) }),
    { ok: true, newDays: 1, code: null, aiFailed: true, itemsFailed: false });
  assert.deepEqual([(await badAi.property()).final_through, (await badAi.property()).ai_final_through], ["2026-12-20", null]);
  for (const item of [{ name: "큰 숫자", impressions: 2_147_483_648, clicks: 0, position: 3 }, { name: "먼 순위", impressions: 1, clicks: 0, position: 100_000 }, { name: "반올림하면 넘침", impressions: 1, clicks: 0, position: 99_999.99995 },
    { name: "음수 순위", impressions: 1, clicks: 0, position: -1 }]) {
    const site = await setup();
    assert.equal((await site.collect({ ...plain, queryItems: async (asked) => (asked.kind === "page" ? [item] : plain.queryItems(asked)) })).itemsFailed, true, item.name);
    assert.deepEqual([(await site.rowsOf()).items, (await site.property()).items_at], [[], null]);
  }
});

// ───────── 홈페이지 점검

const okFindings = () => CHECK_KEYS.map((key) => ({ key, status: "ok", code: "", where: "", count: null }));
function findingsWith(...changes) {
  return okFindings().map((finding) => changes.find((item) => item.key === finding.key) ?? finding);
}
async function setupCheck(overrides = {}) {
  const store = createMemoryStore({ properties: [seedProperty({ site_host: "www.example-a.co.kr/shop", ...overrides })] });
  const hosts = [];
  const check = async (findings, todayKst = TODAY) => runHomepageCheck({
    store,
    checkHomepage: async ({ host }) => {
      hosts.push(host);
      if (findings instanceof Error) throw findings;
      return { pages: 3, findings };
    },
    property: await store.getProperty(P),
    todayKst,
    nowMs: Date.parse(`${todayKst}T06:20:00+09:00`),
  });
  const checks = async () => (await store.loadSiteRows([P]))[P].checks;
  return { store, check, checks, hosts };
}

test("점검 결과 7줄을 저장한다. 처음 발견일과 제외 표시는 유지하고, 정상으로 돌아오면 정상", async () => {
  const { store, check, checks, hosts } = await setupCheck();
  const first = findingsWith(
    { key: "제목", status: "bad", code: "title_missing", where: "제품 <b>목록</b>\n", count: null },
    { key: "큰 제목", status: "bad", code: "h1_multiple", where: "첫 화면", count: 2 },
    { key: "사이트맵", status: "unknown", code: "sitemap_unknown", reason: "slow", where: "", count: null },
  );
  assert.deepEqual(await check(first, "2026-12-11"), { ok: true, first: true, changed: 7 });
  assert.deepEqual(hosts, ["www.example-a.co.kr"], "점검에는 호스트만 넘긴다");
  let rows = await checks();
  assert.equal(rows.length, 7);
  assert.deepEqual(rows.filter((row) => row.status !== "ok").map((row) => [row.item_key, row.status, row.code, row.where_label, row.count, row.first_seen, row.last_seen]), [
    ["제목", "bad", "title_missing", "제품 b 목록 /b", null, "2026-12-11", "2026-12-11"],
    ["큰 제목", "bad", "h1_multiple", "첫 화면", 2, "2026-12-11", "2026-12-11"],
    ["사이트맵", "unknown", "sitemap_unknown:slow", "", null, "2026-12-11", "2026-12-11"],
  ]);
  assert.equal((await store.getProperty(P)).checked_at, "2026-12-10T21:20:00.000Z");
  await store.setCheckExcluded(P, "제목", { excluded: true, excluded_by: "owner", excluded_at: "2026-12-12T00:00:00.000Z" });

  // 열이틀 뒤: 제목은 그대로, 큰 제목은 고쳐짐, 접속이 새로 막힘, 사이트맵은 이유만 바뀜
  const second = findingsWith(
    { key: "제목", status: "bad", code: "title_missing", where: "제품 목록", count: null },
    { key: "접속", status: "bad", code: "access_blocked", where: "첫 화면", count: null },
    { key: "사이트맵", status: "unknown", code: "sitemap_unknown", reason: "server", where: "", count: null },
  );
  assert.deepEqual(await check(second), { ok: true, first: false, changed: 2 });
  rows = await checks();
  const row = (key) => rows.find((item) => item.item_key === key);
  assert.deepEqual([row("제목").first_seen, row("제목").last_seen, row("제목").excluded, row("제목").excluded_by], ["2026-12-11", TODAY, true, "owner"]);
  assert.deepEqual([row("큰 제목").status, row("큰 제목").where_label, row("큰 제목").count], ["ok", "", null]);
  assert.deepEqual([row("접속").status, row("접속").first_seen], ["bad", TODAY]);
  assert.deepEqual([row("사이트맵").code, row("사이트맵").first_seen], ["sitemap_unknown:server", "2026-12-11"]);
  assert.equal(rows.length, 7, "다시 점검해도 줄이 늘지 않는다");
  // 같은 항목이 다른 문제로 바뀌면 처음 발견일도 새로
  await check(findingsWith({ key: "제목", status: "bad", code: "title_duplicate", where: "주문 안내 외 2곳", count: 3 }), "2026-12-24");
  assert.deepEqual([(await checks()).find((item) => item.item_key === "제목").first_seen, (await checks()).find((item) => item.item_key === "제목").count], ["2026-12-24", 3]);
});

test("'확인 못 함'은 '고칠 것'을 덮어쓰지 않는다: 하루 확인하지 못해도 문제와 처음 발견일은 그대로", async () => {
  const { describeFinding } = await import("./check-catalog.mjs");
  const { store, check, checks } = await setupCheck();
  const row = async (key) => (await checks()).find((item) => item.item_key === key);
  const shown = async () => buildSite({ property: await store.getProperty(P), checks: await checks() }, { todayKst: TODAY, nowMs: NOW_MS, catalog: describeFinding }).checks;
  const bad = { key: "제목", status: "bad", code: "title_missing", where: "제품 목록", count: null };
  const unknown = (key, reason = "slow") => ({ key, status: "unknown", code: `${key === "제목" ? "title" : "sitemap"}_unknown`, reason, where: "", count: null });

  // 12-11: 제목에 문제. 사람이 제외 표시와 예정일을 달아 둔다.
  await check(findingsWith(bad), "2026-12-11");
  await store.setCheckExcluded(P, "제목", { excluded: true, excluded_by: "owner", excluded_at: "2026-12-12T00:00:00.000Z", plan_date: "2026-12-28" });
  const original = await row("제목");

  // 12-22: 홈페이지가 느려 확인 못 함 → 저장된 '고칠 것' 줄을 그대로 둔다(마지막 확인일도 12-11 그대로). 정상이던 사이트맵은 '확인 못 함'이 된다.
  assert.deepEqual(await check(findingsWith(unknown("제목"), unknown("사이트맵")), "2026-12-22"), { ok: true, first: false, changed: 1 });
  assert.deepEqual(await row("제목"), original);
  assert.deepEqual([(await row("사이트맵")).status, (await row("사이트맵")).code, (await row("사이트맵")).first_seen], ["unknown", "sitemap_unknown:slow", "2026-12-22"]);
  let lists = await shown();
  assert.deepEqual(lists.bad, [{ k: "제목", t: "제목이 없음", where: "제품 목록", since: "2026-12-11", fix: "페이지 제목 한 줄 넣기", p: "제품 목록에 제목 넣기", plan: "2026-12-28" }], "화면에는 여전히 '고칠 것'");
  assert.deepEqual([lists.unknown.map((item) => item.k), lists.ok.length], [["사이트맵"], 5]);
  assert.equal((await store.getProperty(P)).checked_at, "2026-12-21T21:20:00.000Z", "점검한 시각은 올린다");

  // 12-23: 다시 같은 문제 → 처음 발견일은 12-11 그대로, 마지막 확인일만 오늘. 사이트맵은 정상으로(ok → 확인 못 함 → ok).
  assert.deepEqual(await check(findingsWith(bad)), { ok: true, first: false, changed: 1 });
  assert.deepEqual([(await row("제목")).first_seen, (await row("제목")).last_seen, (await row("제목")).status], ["2026-12-11", TODAY, "bad"]);
  assert.deepEqual([(await row("사이트맵")).status, (await row("사이트맵")).where_label], ["ok", ""]);
  // 확인 못 함이 이어지면(이유가 달라져도) 처음 발견일을 유지한다
  await check(findingsWith(bad, unknown("사이트맵", "slow")), "2026-12-24");
  await check(findingsWith(bad, unknown("사이트맵", "server")), "2026-12-25");
  assert.deepEqual([(await row("사이트맵")).code, (await row("사이트맵")).first_seen, (await row("사이트맵")).last_seen], ["sitemap_unknown:server", "2026-12-24", "2026-12-25"]);

  // 부호가 바뀐 '고칠 것'(제목 없음 → 같은 제목 여러 쪽)은 오늘부터
  await check(findingsWith({ key: "제목", status: "bad", code: "title_duplicate", where: "주문 안내 외 2곳", count: 3 }), "2026-12-26");
  assert.deepEqual([(await row("제목")).code, (await row("제목")).first_seen, (await row("제목")).count], ["title_duplicate", "2026-12-26", 3]);
  // 그 뒤 확인 못 함 → 여전히 '같은 제목' 문제 그대로
  await check(findingsWith(unknown("제목", "blocked")), "2026-12-27");
  assert.deepEqual([(await row("제목")).status, (await row("제목")).code, (await row("제목")).first_seen, (await row("제목")).last_seen], ["bad", "title_duplicate", "2026-12-26", "2026-12-26"]);
  // 고쳐짐(bad → ok): 정상이 된다
  assert.deepEqual(await check(findingsWith(), "2026-12-28"), { ok: true, first: false, changed: 1 });
  assert.deepEqual([(await row("제목")).status, (await row("제목")).where_label, (await row("제목")).count], ["ok", "", null]);
  lists = await shown();
  assert.deepEqual([lists.bad, lists.unknown, lists.ok.length], [[], [], 7]);
  // 제외 표시와 예정일은 어떤 경우에도 그대로다
  assert.deepEqual([(await row("제목")).excluded, (await row("제목")).excluded_by, (await row("제목")).plan_date], [true, "owner", "2026-12-28"]);
  assert.equal((await checks()).length, 7);
  // 처음부터 확인 못 함(저장된 줄 없음)이면 '확인 못 함'으로 쓴다
  const fresh = await setupCheck();
  await fresh.check(findingsWith(unknown("제목")));
  assert.deepEqual((await fresh.checks()).filter((item) => item.status !== "ok").map((item) => [item.item_key, item.status, item.code]), [["제목", "unknown", "title_unknown:slow"]]);
});

test("점검이 죽거나 일곱 항목이 다 오지 않으면 아무것도 저장하지 않는다(빠진 항목을 정상으로 채우지 않는다)", async () => {
  const { store, check, checks } = await setupCheck();
  assert.deepEqual(await check(new Error("홈페이지에서 온 글 <script>")), { ok: false, changed: 0, code: "check_failed" });
  assert.deepEqual(await check(okFindings().slice(1)), { ok: false, changed: 0, code: "bad_result" });
  assert.deepEqual(await check(findingsWith({ key: "제목", status: "좋음", code: "" })), { ok: false, changed: 0, code: "bad_result" });
  assert.deepEqual(await check(null), { ok: false, changed: 0, code: "bad_result" });
  assert.deepEqual(await checks(), []);
  assert.equal((await store.getProperty(P)).checked_at, null);
  const paused = await setupCheck({ paused: true });
  assert.deepEqual(await paused.check(okFindings()), { ok: false, changed: 0, code: "paused" });
  assert.deepEqual(paused.hosts, [], "멈춘 곳의 홈페이지는 읽지 않는다");
});

test("진짜 점검 모듈이 돌려주는 모양 그대로 저장된다(주소가 비어 요청 없이 끝나는 경우로 확인)", async (t) => {
  const real = await import("./check.mjs").catch(() => null);
  if (!real) return t.skip("check.mjs 가 아직 없다");
  const { store, checks } = await setupCheck({ site_host: "" });
  const result = await runHomepageCheck({ store, checkHomepage: real.checkHomepage, property: await store.getProperty(P), todayKst: TODAY, nowMs: NOW_MS, options: { maxPages: 1, intervalMs: 0 } });
  assert.deepEqual(result, { ok: true, first: true, changed: 7 });
  const rows = await checks();
  assert.deepEqual(rows.map((row) => row.item_key), [...CHECK_KEYS]);
  assert.equal(rows.every((row) => row.status === "unknown" && /^[a-z0-9]+_unknown:not_allowed$/u.test(row.code) && row.first_seen === TODAY), true, "모르는 것은 정상이 아니라 '확인 못 함'");
  const site = buildSite({ property: await store.getProperty(P), checks: rows }, { todayKst: TODAY, nowMs: NOW_MS, catalog: (await import("./check-catalog.mjs")).describeFinding });
  assert.deepEqual([site.checks.ok, site.checks.bad, site.checks.unknown.length], [[], [], 7]);
  assert.deepEqual(site.checks.unknown[0], { k: "접속", t: "접속 확인 못 함", where: "", since: TODAY, fix: "점검할 수 없는 주소 · 등록한 주소 확인", p: "홈페이지 점검 접속" });
});

test("겹쳐 돌 때(점검): 작업 표를 쥐고 돌며, 시도한 시각을 먼저 적고, 점검하는 사이 지워지거나 주소가 바뀐 곳·표를 잃은 실행의 결과는 버린다", async () => {
  const bad = { key: "제목", status: "bad", code: "title_missing", where: "제품 목록", count: null };
  const unknown = { key: "제목", status: "unknown", code: "title_unknown", reason: "slow", where: "", count: null };
  // during: 점검 모듈이 홈페이지를 읽는 사이에 끼어드는 일
  const run = async (site, findings, during, { todayKst = TODAY, options } = {}) => runHomepageCheck({
    store: site.store, property: await site.store.getProperty(P), todayKst, nowMs: Date.parse(`${todayKst}T06:20:00+09:00`), ...(options ? { options } : {}),
    checkHomepage: async () => { await during?.(); return { pages: 1, findings }; },
  });
  const at = Date.parse(`${TODAY}T06:20:00+09:00`);

  // 1) 홈페이지를 읽는 동안에는 시도한 시각이 아직 없고(점검 모듈이 돌아온 직후에 적는다), 도는 동안 다른 점검·수집은 busy 다(홈페이지·구글에 묻지 않는다)
  const first = await setupCheck({ site_host: "example-a.co.kr" });
  let seenAt = "아직";
  const google = fakeConsole();
  assert.deepEqual(await run(first, findingsWith(bad), async () => {
    seenAt = (await first.store.getProperty(P)).check_tried_at;
    assert.deepEqual(await first.check(findingsWith()), { ok: false, changed: 0, code: "busy" });
    assert.deepEqual(await collectProperty({ store: first.store, searchConsole: google, property: await first.store.getProperty(P), todayKst: TODAY, nowMs: at + 119_000 }), { ok: false, newDays: 0, code: "busy" });
  }), { ok: true, first: true, changed: 7 });
  assert.deepEqual([seenAt, first.hosts, google.calls, (await first.store.getProperty(P)).check_tried_at], [null, [], [], "2026-12-22T21:20:00.000Z"]);
  // 끝나면 표를 놓는다: 다음 점검이 돈다(실패로 끝나도, 점검이 죽어도)
  assert.deepEqual(await first.check(findingsWith(bad)), { ok: true, first: false, changed: 0 });
  await first.check(new Error("x"));
  await first.check(okFindings().slice(1));
  assert.deepEqual(await first.check(findingsWith(bad)), { ok: true, first: false, changed: 0 });

  // 2) 점검하는 사이 주소가 바뀜 / 지워짐 → 옛 주소의 판정을 저장하지 않는다(주소는 연결 전인 '권한 필요' 홈페이지만 바꿀 수 있다)
  const unconnected = { site_host: "example-a.co.kr", google_site: null, google_kind: null, state: "perm" };
  const moves = [
    async (site) => assert.equal(await site.store.changeAddress(P, "example-a.co.kr", "example-new.co.kr", true), true),
    async (site) => assert.equal(await site.store.connectSite(P, "example-a.co.kr", null, { connect_tried: true, site_host: "www.example-a.co.kr", google_site: "https://www.example-a.co.kr/", google_kind: "prefix", state: "ok" }), true),
    (site) => site.store.updateProperty(P, { site_host: "example-new.co.kr" }),
    (site) => site.store.deleteProperty(P),
  ];
  for (const during of moves) {
    const site = await setupCheck(unconnected);
    assert.deepEqual(await run(site, findingsWith(bad), () => during(site)), { ok: false, changed: 0, code: "changed" });
    const saved = await site.store.getProperty(P);
    assert.deepEqual([(await site.store.loadSiteRows([P]))[P]?.checks ?? [], saved?.checked_at ?? null], [[], null]);
  }
  // www 만 붙인 것도 '바뀐 것'으로 본다(옛 주소를 본 결과다). 주소를 원래대로 되돌려 놓아도 표가 무효가 됐으니 저장하지 않는다.
  const www = await setupCheck(unconnected);
  assert.equal((await run(www, findingsWith(bad), () => www.store.changeAddress(P, "example-a.co.kr", "www.example-a.co.kr", false))).code, "changed");
  const back = await setupCheck(unconnected);
  assert.equal((await run(back, findingsWith(bad), async () => {
    assert.equal(await back.store.changeAddress(P, "example-a.co.kr", "example-new.co.kr", true), true);
    assert.equal(await back.store.changeAddress(P, "example-new.co.kr", "example-a.co.kr", true), true);
  })).code, "changed");
  assert.deepEqual([await back.checks(), (await back.store.getProperty(P)).check_tried_at], [[], null], "주소가 바뀌며 비운 시도 시각을 옛 점검이 다시 적지 못한다");

  // 3) 표를 쥐는 시간: 시간 예산을 받으면 예산 + 60초, 없으면 180초. 그 시간이 지나면 다른 점검이 가져가고, 옛 점검의 결과는 버려진다.
  for (const [options, seconds] of [[undefined, 180], [{ budgetMs: 75_000 }, 135], [{ budgetMs: 90_000 }, 150], [{ budgetMs: 1_500 }, 62], [{ budgetMs: 0 }, 180]]) {
    const race = await setupCheck({ site_host: "example-a.co.kr" });
    const result = await run(race, findingsWith(unknown), async () => {
      const again = async (nowMs) => runHomepageCheck({ store: race.store, checkHomepage: async () => ({ findings: findingsWith(bad) }), property: await race.store.getProperty(P), todayKst: TODAY, nowMs });
      assert.equal((await again(at + seconds * 1000)).code, "busy", `${seconds}초까지는 쥐고 있다`);
      assert.deepEqual(await again(at + seconds * 1000 + 1), { ok: true, first: true, changed: 7 });
    }, { options });
    assert.deepEqual(result, { ok: false, changed: 0, code: "changed" });
    const row = (await race.checks()).find((item) => item.item_key === "제목");
    assert.deepEqual([row.status, row.code, (await race.store.getProperty(P)).checked_at], ["bad", "title_missing", new Date(at + seconds * 1000 + 1).toISOString()], "새 점검이 적은 그대로");
  }

  // 4) 표를 쥔 뒤에 다시 읽은 주소로 점검한다(부른 쪽이 들고 있던 옛 주소가 아니다)
  const moved = await setupCheck(unconnected);
  const snapshot = await moved.store.getProperty(P);
  assert.equal(await moved.store.changeAddress(P, "example-a.co.kr", "example-new.co.kr", true), true);
  const hosts = [];
  assert.equal((await runHomepageCheck({ store: moved.store, checkHomepage: async ({ host }) => { hosts.push(host); return { findings: findingsWith(bad) }; }, property: snapshot, todayKst: TODAY, nowMs: NOW_MS })).ok, true);
  assert.deepEqual(hosts, ["example-new.co.kr"]);
});

test("점검 모듈이 내부 오류를 알리며 돌려준 결과는 저장하지 않는다: 시도한 시각만 남고 점검한 시각과 지난 판정은 그대로다", async () => {
  const { store, check, checks } = await setupCheck();
  await check(findingsWith({ key: "제목", status: "bad", code: "title_missing", where: "제품 목록", count: null }), "2026-12-22");
  const before = await checks();
  const broken = { pages: [], requests: 0, findings: CHECK_KEYS.map((key) => ({ key, status: "unknown", code: "", reason: "unreadable", where: "", count: null })), error: "internal" };
  const result = await runHomepageCheck({ store, checkHomepage: async () => broken, property: await store.getProperty(P), todayKst: TODAY, nowMs: NOW_MS });
  assert.deepEqual(result, { ok: false, changed: 0, code: "check_failed" });
  assert.deepEqual(await checks(), before, "정상이던 6줄도 '확인 못 함'으로 바뀌지 않는다");
  const saved = await store.getProperty(P);
  assert.deepEqual([saved.checked_at, saved.check_tried_at], ["2026-12-21T21:20:00.000Z", new Date(NOW_MS).toISOString()]);
  // error 칸이 비어 있으면(없음·null·"") 평소대로 저장한다
  for (const error of [undefined, null, ""]) {
    const fine = await setupCheck();
    assert.equal((await runHomepageCheck({ store: fine.store, checkHomepage: async () => ({ ...broken, error }), property: await fine.store.getProperty(P), todayKst: TODAY, nowMs: NOW_MS })).ok, true);
  }
  // 점검이 죽어도 시도한 시각은 남는다. 멈춘 곳은 시도한 시각도 적지 않는다.
  const dead = await setupCheck();
  await dead.check(new Error("x"));
  assert.deepEqual([(await dead.store.getProperty(P)).check_tried_at, (await dead.store.getProperty(P)).checked_at], ["2026-12-22T21:20:00.000Z", null]);
  const paused = await setupCheck({ paused: true });
  await paused.check(okFindings());
  assert.equal((await paused.store.getProperty(P)).check_tried_at, null);
});

test("점검: 정기 실행(onlyIfDue)은 오늘 이미 시도했거나 점검한 곳을 건너뛰고, 접속하기 전의 오류는 밖으로 던지며(시도한 시각 없음), 접속한 뒤의 오류는 internal, 놓기가 실패하면 한 번 더 놓는다", async () => {
  const at = Date.parse(`${TODAY}T06:20:00+09:00`);
  // 1) onlyIfDue: 표를 쥐고 다시 읽어 보니 오늘 시도했거나(실패했어도) 점검한 곳이면 홈페이지에 접속하지 않는다
  for (const [seeded, skipped] of [
    [{ check_tried_at: "2026-12-23T00:10:00+09:00" }, true], [{ checked_at: "2026-12-23T06:00:00+09:00" }, true], [{ check_tried_at: "2026-12-22T23:59:00+09:00", checked_at: "2026-12-22T23:59:30+09:00" }, false],
    [{}, false], [{ check_tried_at: "이상한 글" }, false],
  ]) {
    const site = await setupCheck({ site_host: "example-a.co.kr", ...seeded });
    const before = JSON.stringify([await site.store.getProperty(P), await site.checks()]);
    const result = await runHomepageCheck({ store: site.store, checkHomepage: async ({ host }) => { site.hosts.push(host); return { findings: okFindings() }; }, property: await site.store.getProperty(P), todayKst: TODAY, nowMs: at, onlyIfDue: true });
    assert.deepEqual([result, site.hosts], skipped ? [{ ok: true, skipped: true }, []] : [{ ok: true, first: true, changed: 7 }, ["example-a.co.kr"]], JSON.stringify(seeded));
    if (skipped) assert.equal(JSON.stringify([await site.store.getProperty(P), await site.checks()]), before, "아무것도 적지 않는다");
    assert.equal(typeof await site.store.beginRun(P, 120, at), "string", "표는 놓여 있다");
  }
  // 손으로 누른 실행(onlyIfDue 없음)은 오늘 점검했어도 돈다. 부른 쪽이 들고 있던 옛 줄이 아니라 다시 읽은 줄로 판단한다.
  const manual = await setupCheck({ site_host: "example-a.co.kr" });
  const snapshot = await manual.store.getProperty(P);
  assert.deepEqual(await manual.check(okFindings()), { ok: true, first: true, changed: 7 });
  assert.deepEqual(await manual.check(okFindings()), { ok: true, first: false, changed: 0 });
  assert.deepEqual(await runHomepageCheck({ store: manual.store, checkHomepage: async () => { throw new Error("오늘 했는데 또 접속했다"); }, property: snapshot, todayKst: TODAY, nowMs: at + 600_000, onlyIfDue: true }), { ok: true, skipped: true });

  // 2) 홈페이지에 접속하기 전의 오류(표를 쥐는 중 / 표를 쥔 직후 다시 읽기): 예외가 밖으로 나오고, 접속 0회, 시도한 시각은 어제 그대로, 표는 풀려 있다
  const boom = (thrown) => async () => { throw thrown; };
  const failNth = (real, nth, error) => { let n = 0; return async (...args) => { n += 1; if (n === nth) throw error; return real(...args); }; };
  const yesterday = { site_host: "example-a.co.kr", check_tried_at: "2026-12-22T06:20:00+09:00" };
  for (const [label, replace] of [
    ["표를 쥐는 중", () => ({ beginRun: boom(new StoreError("57014")) })],
    ["표를 쥔 직후 다시 읽기(DB 오류)", (site) => ({ getProperty: failNth((...args) => site.store.getProperty(...args), 1, new StoreError("08006")) })],
    ["표를 쥔 직후 다시 읽기(연결 끊김)", (site) => ({ getProperty: failNth((...args) => site.store.getProperty(...args), 1, new TypeError("fetch failed")) })],
    ["접속하기 직전의 표 확인", (site) => ({ patchRun: failNth((...args) => site.store.patchRun(...args), 1, new StoreError("57014")) })],
  ]) {
    const idle = await setupCheck(yesterday);
    await assert.rejects(runHomepageCheck({ store: swap(idle.store, replace(idle)), checkHomepage: async ({ host }) => { idle.hosts.push(host); return { findings: okFindings() }; },
      property: await idle.store.getProperty(P), todayKst: TODAY, nowMs: at }), (thrown) => thrown instanceof StoreError || thrown instanceof TypeError, label);
    assert.deepEqual([idle.hosts, (await idle.store.getProperty(P)).check_tried_at, await idle.checks(), typeof await idle.store.beginRun(P, 120, at)], [[], yesterday.check_tried_at, [], "string"], label);
  }
  // 3) 점검 모듈이 돌아온 직후의 시도 시각 저장이 실패: 받은 결과를 버리지 않고 저장까지 가고, 끝에서 시도한 시각을 다시 적는다
  for (const error of [new StoreError("57014"), new TypeError("fetch failed")]) {
    const site = await setupCheck(yesterday);
    const flakyStore = swap(site.store, { patchRun: failNth((...args) => site.store.patchRun(...args), 2, error) }); // 첫 저장은 접속 직전의 표 확인이다
    assert.deepEqual(await runHomepageCheck({ store: flakyStore, checkHomepage: async () => ({ findings: okFindings() }), property: await site.store.getProperty(P), todayKst: TODAY, nowMs: at }), { ok: true, first: true, changed: 7 });
    const saved = await site.store.getProperty(P);
    assert.deepEqual([(await site.checks()).length, saved.checked_at, saved.check_tried_at], [7, new Date(at).toISOString(), new Date(at).toISOString()]);
  }
  // 점검이 죽은 날·일곱 항목이 다 오지 않은 날도 접속은 한 것이다: 시도한 시각을 적는다(직후 저장이 실패했으면 끝에서 한 번 더)
  for (const [checkHomepage, code] of [[boom(new Error("x")), "check_failed"], [async () => ({ findings: okFindings(), error: "internal" }), "check_failed"], [async () => ({ findings: okFindings().slice(1) }), "bad_result"]]) {
    for (const nth of [0, 2]) {
      const site = await setupCheck(yesterday);
      const store = nth ? swap(site.store, { patchRun: failNth((...args) => site.store.patchRun(...args), nth, new StoreError("57014")) }) : site.store;
      assert.deepEqual(await runHomepageCheck({ store, checkHomepage, property: await site.store.getProperty(P), todayKst: TODAY, nowMs: at }), { ok: false, changed: 0, code });
      assert.deepEqual([(await site.store.getProperty(P)).check_tried_at, (await site.store.getProperty(P)).checked_at, await site.checks()], [new Date(at).toISOString(), null, []], `${code} · 직후 저장 실패 ${nth}`);
    }
  }
  // 4) 홈페이지에 접속한 뒤의 오류(저장소가 던짐): internal 로 돌려주고 표는 풀려 있다. 시도한 시각은 적혀 있다.
  for (const [label, replace] of [["저장된 줄 읽기", { loadSiteRows: boom(new TypeError("x")) }], ["결과 저장(DB 오류)", { applyChecks: boom(new StoreError("23514")) }], ["결과 저장(우리 코드의 실수)", { applyChecks: boom(new TypeError("x")) }]]) {
    const site = await setupCheck(yesterday);
    const result = await runHomepageCheck({ store: swap(site.store, replace), checkHomepage: async () => ({ findings: okFindings() }), property: await site.store.getProperty(P), todayKst: TODAY, nowMs: at });
    assert.deepEqual(result, { ok: false, changed: 0, code: "internal" }, label);
    assert.deepEqual([await site.checks(), (await site.store.getProperty(P)).checked_at, (await site.store.getProperty(P)).check_tried_at, typeof await site.store.beginRun(P, 120, at)], [[], null, new Date(at).toISOString(), "string"], label);
  }
  // 시도한 시각 저장이 계속 실패해도(거절이든 오류든) 그것만으로 결과가 바뀌지 않는다
  for (const answer of [async () => false, boom(new StoreError("57014"))]) {
    const site = await setupCheck(yesterday);
    let patched = 0;
    const patchRun = async (...args) => { patched += 1; return patched === 1 ? site.store.patchRun(...args) : answer(); }; // 접속 직전의 표 확인만 통과
    assert.deepEqual(await runHomepageCheck({ store: swap(site.store, { patchRun }), checkHomepage: async ({ host }) => { site.hosts.push(host); return { findings: okFindings() }; },
      property: await site.store.getProperty(P), todayKst: TODAY, nowMs: at }), { ok: true, first: true, changed: 7 });
    assert.deepEqual([site.hosts, (await site.store.getProperty(P)).check_tried_at, (await site.store.getProperty(P)).checked_at], [["example-a.co.kr"], yesterday.check_tried_at, new Date(at).toISOString()]);
  }
  // 접속하기 직전에 표가 아직 내 것인지 본다: 표를 쥐고 다시 읽은 직후 주소가 바뀌어 표가 무효가 됐으면 홈페이지에 한 번도 접속하지 않고 changed 로 끝난다
  for (const change of [
    (site) => site.store.changeAddress(P, "example-a.co.kr", "example-new.co.kr", true),
    (site) => site.store.connectSite(P, "example-a.co.kr", null, { connect_tried: true, site_host: "www.example-a.co.kr", google_site: "https://www.example-a.co.kr/", google_kind: "prefix", state: "ok" }),
  ]) {
    const site = await setupCheck({ site_host: "example-a.co.kr", google_site: null, google_kind: null, state: "perm" });
    let reads = 0;
    const during = swap(site.store, { getProperty: async (...args) => {
      reads += 1;
      const row = await site.store.getProperty(...args);
      if (reads === 1) assert.equal(await change(site), true);
      return row;
    } });
    assert.deepEqual(await runHomepageCheck({ store: during, checkHomepage: async ({ host }) => { site.hosts.push(host); return { findings: okFindings() }; }, property: await site.store.getProperty(P), todayKst: TODAY, nowMs: at }),
      { ok: false, changed: 0, code: "changed" });
    assert.deepEqual([site.hosts, await site.checks(), (await site.store.getProperty(P)).check_tried_at], [[], [], null]);
  }
  // 처음 연결(주소는 그대로)은 표를 무효로 하지 않는다: 그 사이 돌던 점검은 접속하고 저장까지 한다
  const linked = await setupCheck({ site_host: "example-a.co.kr", google_site: null, google_kind: null, state: "perm" });
  let linkedReads = 0;
  const linking = swap(linked.store, { getProperty: async (...args) => {
    linkedReads += 1;
    const row = await linked.store.getProperty(...args);
    if (linkedReads === 1) assert.equal(await linked.store.connectSite(P, "example-a.co.kr", null, { connect_tried: true, google_site: SITE, google_kind: "domain", state: "ok" }), true);
    return row;
  } });
  assert.deepEqual(await runHomepageCheck({ store: linking, checkHomepage: async () => ({ findings: okFindings() }), property: await linked.store.getProperty(P), todayKst: TODAY, nowMs: at }), { ok: true, first: true, changed: 7 });
  // 4) 놓기가 실패하면 한 번 더 놓는다
  const flaky = await setupCheck({ site_host: "example-a.co.kr" });
  let calls = 0;
  const store = swap(flaky.store, { endRun: async (...args) => { calls += 1; if (calls === 1) throw new StoreError("57014"); return flaky.store.endRun(...args); } });
  assert.equal((await runHomepageCheck({ store, checkHomepage: async () => ({ findings: okFindings() }), property: await flaky.store.getProperty(P), todayKst: TODAY, nowMs: at })).ok, true);
  assert.deepEqual([calls, typeof await flaky.store.beginRun(P, 120, at)], [2, "string"]);
});

test("손으로 누른 실행의 60초 규칙(minGapMs)은 작업 표를 쥐고 다시 읽은 줄로 본다: 같은 옛 줄을 읽은 두 요청이 차례로 들어와도 두 번째는 묻지 않는다(recent)", async () => {
  const data = { all: span("2026-12-01", 20, () => ({ impressions: 9, clicks: 1, position: 3 })), items: ITEMS };
  const site = await setup();
  const snapshot = await site.property(); // 두 요청이 똑같이 읽은 옛 줄(아직 시도한 적 없음)
  const first = fakeConsole(data);
  const second = fakeConsole(data);
  const press = (google, nowMs, over = {}) => collectProperty({ store: site.store, searchConsole: google, property: snapshot, todayKst: TODAY, nowMs, minGapMs: 60_000, ...over });
  assert.equal((await press(first, NOW_MS)).ok, true);
  const before = JSON.stringify([await site.property(), await site.rowsOf()]);
  // 첫 요청이 끝난 직후 둘째 요청이 표를 쥔다: 다시 읽어 보니 방금 시도한 곳이다 → 구글에 묻지 않고, 아무것도 적지 않는다
  for (const later of [0, 1, 59_999]) assert.deepEqual(await press(second, NOW_MS + later), { ok: false, newDays: 0, code: "recent" }, `${later}ms 뒤`);
  assert.deepEqual([second.calls, JSON.stringify([await site.property(), await site.rowsOf()])], [[], before]);
  // 60초가 지나면 돈다. 표는 놓여 있었다.
  assert.deepEqual(await press(second, NOW_MS + 60_000), { ok: true, newDays: 0, code: null, aiFailed: false, itemsFailed: false });
  // 실패한 시도도 '방금 시도함'이다. 시각을 넘기지 않은 실행(정기 실행·연결 확인의 수집)은 이 규칙을 보지 않는다.
  const failed = await setup();
  await failed.collect(fakeConsole({ fail: { all: googleError("network") } }));
  const again = fakeConsole(data);
  assert.equal((await collectProperty({ store: failed.store, searchConsole: again, property: await failed.property(), todayKst: TODAY, nowMs: NOW_MS + 1_000, minGapMs: 60_000 })).code, "recent");
  for (const minGapMs of [undefined, 0, -1, NaN]) {
    assert.equal((await collectProperty({ store: failed.store, searchConsole: again, property: await failed.property(), todayKst: TODAY, nowMs: NOW_MS + 1_000, minGapMs })).ok, true, String(minGapMs));
  }
  // 먼저 들어온 요청이 늦게 표를 쥐면, 다시 읽은 시도 시각이 그 요청의 '지금'보다 조금 뒤다(나중에 들어온 요청이 먼저 돌았다) → 그래도 '방금'이다.
  // 아주 먼 미래 시각(시계가 틀린 값)이나 이상한 값은 막지 않는다.
  for (const [ahead, code] of [[1_000, "recent"], [59_999, "recent"], [60_000, null], [300_000, null]]) {
    const odd = await setup({ collect_tried_at: new Date(NOW_MS + ahead).toISOString() });
    const google = fakeConsole(data);
    const result = await collectProperty({ store: odd.store, searchConsole: google, property: await odd.property(), todayKst: TODAY, nowMs: NOW_MS, minGapMs: 60_000 });
    assert.deepEqual([result.code, google.calls.length > 0], [code, code === null], `지금 + ${ahead}ms`);
  }
  for (const triedAt of ["이상한 글", null]) {
    const odd = await setup({ collect_tried_at: triedAt });
    assert.equal((await collectProperty({ store: odd.store, searchConsole: fakeConsole(data), property: await odd.property(), todayKst: TODAY, nowMs: NOW_MS, minGapMs: 60_000 })).ok, true, String(triedAt));
  }

  // 점검도 같다(시도한 시각 check_tried_at 으로 본다)
  const checked = await setupCheck({ site_host: "example-a.co.kr" });
  const old = await checked.store.getProperty(P);
  const at = Date.parse(`${TODAY}T06:20:00+09:00`);
  const recheck = (nowMs, over = {}) => runHomepageCheck({ store: checked.store, checkHomepage: async ({ host }) => { checked.hosts.push(host); return { findings: okFindings() }; }, property: old, todayKst: TODAY, nowMs, minGapMs: 60_000, ...over });
  assert.deepEqual(await recheck(at), { ok: true, first: true, changed: 7 });
  for (const later of [0, 59_999]) assert.deepEqual(await recheck(at + later), { ok: false, changed: 0, code: "recent" }, `${later}ms 뒤`);
  assert.deepEqual(checked.hosts, ["example-a.co.kr"], "홈페이지에 다시 접속하지 않았다");
  assert.deepEqual(await recheck(at + 60_000), { ok: true, first: false, changed: 0 });
  assert.equal((await recheck(at + 60_001, { minGapMs: undefined })).ok, true, "시각을 넘기지 않으면 이 규칙을 보지 않는다");
  // 점검이 죽은 시도도 '방금 시도함'이다
  const dead = await setupCheck({ site_host: "example-a.co.kr" });
  await dead.check(new Error("x"));
  assert.equal((await runHomepageCheck({ store: dead.store, checkHomepage: async () => ({ findings: okFindings() }), property: await dead.store.getProperty(P), todayKst: TODAY, nowMs: at + 1_000, minGapMs: 60_000 })).code, "recent");
  // 시도한 시각이 '지금'보다 조금 뒤여도 방금이다(1초 뒤 → 막음, 5분 뒤 → 막지 않음)
  for (const [ahead, code] of [[1_000, "recent"], [300_000, undefined]]) {
    const odd = await setupCheck({ site_host: "example-a.co.kr", check_tried_at: new Date(at + ahead).toISOString() });
    const result = await runHomepageCheck({ store: odd.store, checkHomepage: async ({ host }) => { odd.hosts.push(host); return { findings: okFindings() }; }, property: await odd.store.getProperty(P), todayKst: TODAY, nowMs: at, minGapMs: 60_000 });
    assert.deepEqual([result.code, odd.hosts.length], [code, code ? 0 : 1], `지금 + ${ahead}ms`);
  }
});
