import assert from "node:assert/strict";
import test from "node:test";
import { collectProperty, googleErrorCode, productFinalDay, runHomepageCheck } from "./collect.mjs";
import { createMemoryStore } from "./store.mjs";
import { CHECK_KEYS, addDays, buildSite } from "./summary.mjs";

const TODAY = "2026-12-23";
const NOW_MS = Date.parse("2026-12-23T06:10:00+09:00");
const P = "00000001-0000-4000-8000-000000000001";
const SITE = "sc-domain:example-a.co.kr";

function seedProperty(overrides = {}) {
  return {
    id: P, client_id: null, label: "우리 홈페이지", site_host: "example-a.co.kr", google_site: SITE, google_kind: "domain", state: "ok",
    error_code: null, error_since: null, is_public: false, paused: false, data_from: null, final_through: null, collected_at: null,
    collect_tried_at: null, items_at: null, checked_at: null, ai_seen: false, ai_collected_at: null, connect_tried: true, created_at: "2026-12-01T00:00:00.000Z", ...overrides,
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
    { property_id: P, day: "2026-12-20", scope: "all", impressions: 59, clicks: 1, position: 12.345678, fetched_at: new Date(NOW_MS).toISOString() });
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

test("빠진 날 다시 채우기: 멈췄던 날부터 읽고, 최근 7일은 새 값으로 덮어쓴다", async () => {
  const old = span("2026-11-01", 40, () => ({ impressions: 5, clicks: 0, position: 20 })); // 12-10 까지
  const { collect, rowsOf, property } = await setup(
    { final_through: "2026-12-10", data_from: "2026-11-01", collected_at: "2026-12-13T06:00:00+09:00", items_at: "2026-12-22T06:00:00+09:00" },
    { daily: Object.entries(old).map(([day, numbers]) => ({ property_id: P, day, scope: "all", ...numbers })) },
  );
  const google = fakeConsole({ all: { ...old, ...span("2026-12-05", 16, () => ({ impressions: 8, clicks: 1, position: 15 })) } });
  assert.deepEqual(await collect(google), { ok: true, newDays: 10, code: null, aiFailed: false, itemsFailed: false });
  assert.deepEqual(google.calls[0], ["daily", "all", "2026-12-11", TODAY, SITE], "최근 7일의 첫날(12-14)보다 빠진 날(12-11)이 앞이면 거기부터");
  const daily = (await rowsOf()).daily.filter((row) => row.scope === "all").sort((a, b) => a.day.localeCompare(b.day));
  assert.deepEqual([daily.length, daily[0].day, daily.at(-1).day], [50, "2026-11-01", "2026-12-20"]);
  assert.deepEqual(daily.filter((row) => row.day >= "2026-12-09").map((row) => row.impressions), [5, 5, ...Array(10).fill(8)]);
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

test("구글 오류 부호 → 상태: 응답 없음·설정 전·주소 다름은 '오류', 구글 탓이 아닌 오류는 그대로 던진다", async () => {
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
  const { collect, property } = await setup();
  await assert.rejects(() => collect(fakeConsole({ fail: { all: new TypeError("start 와 end 는 YYYY-MM-DD") } })), TypeError);
  assert.equal((await property()).state, "ok", "우리 실수는 구글 오류로 적지 않는다");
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
  // AI 쪽 목록만 실패해도 같다
  const next = await setup({ final_through: "2026-12-17", data_from: "2026-10-01" });
  assert.deepEqual(await next.collect(fakeConsole({ all: { "2026-12-20": { impressions: 6, clicks: 1, position: 4 } }, items: ITEMS, fail: { ai_page: googleError("quota") } })),
    { ok: true, newDays: 3, code: null, aiFailed: true, itemsFailed: false });
  assert.equal((await next.property()).items_at, null);
  // 검색어·쪽 목록이 실패하면 목록은 손대지 않고 날짜별 숫자만 저장한다
  const keep = [{ property_id: P, kind: "query", rank: 1, name: "지난 검색어", impressions: 1, clicks: 0, position: 1, range_start: "2026-11-01", range_end: "2026-11-28" }];
  const third = await setup({ final_through: "2026-12-17", data_from: "2026-10-01" }, { items: keep });
  assert.deepEqual(await third.collect(fakeConsole({ all: { "2026-12-20": { impressions: 6, clicks: 1, position: 4 } }, items: ITEMS, fail: { page: googleError("network") } })),
    { ok: true, newDays: 3, code: null, aiFailed: false, itemsFailed: true });
  assert.deepEqual((await third.rowsOf()).items, keep);
  assert.deepEqual([(await third.property()).state, (await third.property()).items_at], ["ok", null]);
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
  assert.deepEqual(late.calls[0].slice(0, 4), ["daily", "all", "2026-12-15", "2026-12-24"], "최근 7일(12-15 ~ 12-21)을 다시 읽는다");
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
  assert.deepEqual([(await unsure.property()).ai_collected_at, (await unsure.property()).items_at, (await view(unsure)).aiWhy], [null, new Date(NOW_MS).toISOString(), "아직 받지 못함"]);
  assert.deepEqual(odd.calls.filter((call) => call[0] === "items").map((call) => call[1]), ["query", "page", "ai_page"]);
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
