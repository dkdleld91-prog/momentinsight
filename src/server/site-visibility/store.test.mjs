import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { CONNECT_COLUMNS, RPC, RUN_COLUMNS, StoreError, TABLES, UNIQUE_VIOLATION, createMemoryStore, createSupabaseStore } from "./store.mjs";
import { sampleSeed, samplePropertyId } from "./sample.mjs";

// site-notice 시험과 같은 방식의 가짜 supabase: 부른 표와 순서를 적어 두고, 정해 준 답을 돌려준다.
// rpc(이름, 인자)는 rpcs 에 적고 rpcAnswer 의 답을 준다.
function fakeSupabase(answer = () => ({ data: [], error: null }), rpcAnswer = () => ({ data: null, error: null })) {
  const calls = [];
  const rpcs = [];
  return {
    calls,
    rpcs,
    client: {
      from(table) {
        const call = { table, steps: [] };
        calls.push(call);
        const builder = new Proxy({}, {
          get(_target, method) {
            if (method === "then") return (resolve, reject) => Promise.resolve().then(() => answer(call)).then(resolve, reject);
            return (...args) => {
              call.steps.push([method, ...args]);
              return builder;
            };
          },
        });
        return builder;
      },
      rpc(name, args) {
        rpcs.push([name, args]);
        return Promise.resolve().then(() => rpcAnswer(name, args));
      },
    },
  };
}
const shape = (calls) => calls.map((call) => [call.table, ...call.steps.map((step) => step.join(" | "))]);
const P = "00000001-0000-4000-8000-000000000001";
const NOW = Date.parse("2026-12-23T06:10:00+09:00");

test("두 저장층은 같은 함수 집합을 가진다", () => {
  const supabase = Object.keys(createSupabaseStore(fakeSupabase().client)).sort();
  const memory = Object.keys(createMemoryStore()).sort();
  assert.deepEqual(memory, supabase);
  assert.deepEqual(supabase, ["applyChecks", "applyDaily", "applyItems", "beginRun", "changeAddress", "clearAiAnswers", "connectSite", "deleteLog", "deleteProperty", "deleteWork", "endRun",
    "getAiAccount", "getAiAnswers", "getProperty", "getWork", "insertAiAsks", "insertProperty", "listAdvertisers", "listAiAnswerRows", "listAiAsks", "listAiSettings", "listOpenAiAsks",
    "listProperties", "loadSiteRows", "lockAiRun", "patchRun", "saveAiAccount", "saveAiSettings", "saveLogs", "saveQuestions", "saveWork", "setCheckExcluded", "unlockAiRun", "updateAiAsk",
    "updateProperty"]);
});

test("표 이름과 DB 함수 이름은 명세와 같다", () => {
  assert.deepEqual(TABLES, {
    properties: "site_visibility_properties", daily: "site_visibility_daily", items: "site_visibility_items", checks: "site_visibility_checks",
    logs: "ai_answer_logs", questions: "site_visibility_questions", changes: "site_visibility_changes", clients: "clients",
    aiSettings: "site_visibility_ai_settings", aiAsks: "site_visibility_ai_asks", aiAccount: "site_visibility_ai_account",
  });
  assert.deepEqual(RPC, {
    begin: "site_visibility_begin", end: "site_visibility_end", applyDaily: "site_visibility_apply_daily", applyItems: "site_visibility_apply_items",
    applyChecks: "site_visibility_apply_checks", saveLogs: "site_visibility_save_logs", replaceQuestions: "site_visibility_replace_questions",
    changeAddress: "site_visibility_change_address", connect: "site_visibility_connect", patchRun: "site_visibility_patch_run",
  });
  // DB 함수가 받는 칸(이 밖의 칸을 보내면 DB 가 오류를 낸다)
  assert.deepEqual(CONNECT_COLUMNS, ["connect_tried", "site_host", "google_site", "google_kind", "state", "error_code", "error_since"]);
  assert.deepEqual(RUN_COLUMNS, ["state", "error_code", "error_since", "collected_at", "collect_tried_at", "check_tried_at"]);
});

test("Supabase: 홈페이지 한 곳 읽기·넣기·고치기·지우기와 광고주 목록", async () => {
  const row = { id: P, site_host: "example-a.co.kr" };
  const fake = fakeSupabase((call) => ({ data: call.steps.some(([method]) => method === "range") ? [row] : row, error: null }));
  const store = createSupabaseStore(fake.client);
  assert.deepEqual(await store.listProperties(), [row]);
  assert.deepEqual(await store.getProperty(P), row);
  assert.deepEqual(await store.insertProperty({ site_host: "example-a.co.kr", state: "perm" }), row);
  assert.deepEqual(await store.updateProperty(P, { paused: true }), row);
  await store.deleteProperty(P);
  assert.deepEqual(await store.listAdvertisers(), [row]);
  assert.deepEqual(shape(fake.calls), [
    ["site_visibility_properties", "select | *", "order | created_at", "order | id", "range | 0 | 999"],
    ["site_visibility_properties", "select | *", `eq | id | ${P}`, "maybeSingle"],
    ["site_visibility_properties", "insert | [object Object]", "select | *", "single"],
    ["site_visibility_properties", "update | [object Object]", `eq | id | ${P}`, "select | *", "maybeSingle"],
    ["site_visibility_properties", "delete", `eq | id | ${P}`],
    ["clients", "select | id, name, status", "order | name", "order | id", "range | 0 | 999"],
  ]);
  assert.deepEqual(fake.calls[2].steps[0][1], { site_host: "example-a.co.kr", state: "perm" });
  assert.deepEqual(fake.calls[3].steps[0][1], { paused: true });
  // 없는 곳은 null
  const none = createSupabaseStore(fakeSupabase(() => ({ data: null, error: null })).client);
  assert.deepEqual([await none.getProperty(P), await none.updateProperty(P, {}), await none.getWork(P, "w")], [null, null, null]);
});

test("Supabase: 여러 곳의 줄을 표마다 한 번에 읽고, 1,000줄 상한에 잘리지 않게 끝까지 읽는다", async () => {
  const other = "00000001-0000-4000-8000-000000000002";
  const fake = fakeSupabase((call) => {
    const [, from] = call.steps.find(([method]) => method === "range");
    if (call.table === "site_visibility_daily") {
      // 첫 쪽은 1,000줄(꽉 참), 둘째 쪽은 2줄
      const size = from === 0 ? 1000 : 2;
      return { data: Array.from({ length: size }, (_, index) => ({ property_id: index % 2 ? P : other, day: "2026-12-01", n: from + index })), error: null };
    }
    if (call.table === "ai_answer_logs") return { data: [{ property_id: P, id: "l1" }, { property_id: "모르는 곳", id: "l2" }], error: null };
    return { data: [], error: null };
  });
  const store = createSupabaseStore(fake.client);
  const rows = await store.loadSiteRows([P, other], { dailyFrom: "2026-10-01", logsFrom: "2025-12-23" });
  assert.deepEqual(Object.keys(rows), [P, other]);
  assert.deepEqual([rows[P].daily.length, rows[other].daily.length], [501, 501]);
  assert.deepEqual(rows[P].logs, [{ property_id: P, id: "l1" }], "묻지 않은 곳의 줄은 버린다");
  assert.deepEqual(Object.keys(rows[other]), ["daily", "items", "checks", "changes", "questions", "logs"]);
  const ids = `in | property_id | ${P},${other}`;
  assert.deepEqual(shape(fake.calls).sort((a, b) => a.join().localeCompare(b.join())), [
    ["ai_answer_logs", "select | *", ids, "gte | asked_on | 2025-12-23", "order | asked_on", "order | id", "range | 0 | 999"],
    ["site_visibility_changes", "select | *", ids, "order | created_at", "order | id", "range | 0 | 999"],
    ["site_visibility_checks", "select | *", ids, "order | property_id", "order | item_key", "range | 0 | 999"],
    ["site_visibility_daily", "select | property_id, day, scope, impressions, clicks, position", ids, "gte | day | 2026-10-01", "order | property_id", "order | day", "order | scope", "range | 0 | 999"],
    ["site_visibility_daily", "select | property_id, day, scope, impressions, clicks, position", ids, "gte | day | 2026-10-01", "order | property_id", "order | day", "order | scope", "range | 1000 | 1999"],
    ["site_visibility_items", "select | property_id, kind, rank, name, impressions, clicks, position", ids, "order | property_id", "order | kind", "order | rank", "range | 0 | 999"],
    ["site_visibility_questions", "select | *", ids, "order | property_id", "order | position", "range | 0 | 999"],
  ]);
  // 물을 곳이 없으면 DB 를 부르지 않는다
  const idle = fakeSupabase();
  assert.deepEqual(await createSupabaseStore(idle.client).loadSiteRows([]), {});
  assert.equal(idle.calls.length, 0);
});

// 묶음 저장이 부르는 DB 함수의 이름·인자 이름·인자 모양. SQL(마이그레이션 8번)과 글자까지 같아야 한다.
const TOKEN = "00000009-0000-4000-8000-000000000009";
const ITEM = { name: "첫째", impressions: 9, clicks: 1, position: 3, range_start: "2026-11-23", range_end: "2026-12-20" };
const CHECK = { item_key: "제목", status: "bad", code: "title_missing", where_label: "첫 화면", count: null, first_seen: "2026-12-11", last_seen: "2026-12-23" };
const LOG = { ai: "chatgpt", question: "질문", named: true, cited: false, cite_url: "", method: "manual" };
async function callEveryRpc(store) {
  return [
    await store.beginRun(P, 120, NOW),
    await store.endRun(P, TOKEN),
    await store.applyDaily(P, TOKEN, "sc-domain:example-a.co.kr", "all", "2026-12-14", "2026-12-20", [
      { day: "2026-12-19", impressions: 10, clicks: 1, position: 8.25, property_id: "다른 칸", scope: "ai", fetched_at: "x" }, { day: "2026-12-20", impressions: 0, clicks: 0 }]),
    await store.applyItems(P, TOKEN, "sc-domain:example-a.co.kr", { query: [{ ...ITEM, rank: 9, kind: "page" }, { ...ITEM, name: "둘째", position: undefined }], ai_page: [] }, true),
    await store.applyChecks(P, TOKEN, "example-a.co.kr", [{ ...CHECK, property_id: P, excluded: true, plan_date: "2026-12-28" }]),
    await store.saveLogs(P, "2026-12-22", [{ ...LOG, property_id: P, asked_on: "2026-12-01" }], [{ ai: "gemini", question: "질문", id: "x" }]),
    await store.saveQuestions(P, ["질문 가", "질문 나"]),
    await store.changeAddress(P, "example-a.co.kr", "example-new.co.kr", true),
    await store.connectSite(P, "example-a.co.kr", undefined, { connect_tried: true, google_site: "sc-domain:example-a.co.kr", google_kind: "domain", state: "ok" }),
    await store.patchRun(P, TOKEN, { state: "error", error_code: "google_no_response", error_since: "2026-12-23" }),
  ];
}
const EXPECTED_RPCS = [
  ["site_visibility_begin", { p_property: P, p_seconds: 120 }],
  ["site_visibility_end", { p_property: P, p_token: TOKEN }],
  ["site_visibility_apply_daily", { p_property: P, p_token: TOKEN, p_google_site: "sc-domain:example-a.co.kr", p_scope: "all", p_from: "2026-12-14", p_to: "2026-12-20",
    p_rows: [{ day: "2026-12-19", impressions: 10, clicks: 1, position: 8.25 }, { day: "2026-12-20", impressions: 0, clicks: 0, position: null }] }],
  ["site_visibility_apply_items", { p_property: P, p_token: TOKEN, p_google_site: "sc-domain:example-a.co.kr", p_lists: { query: [ITEM, { ...ITEM, name: "둘째", position: null }], ai_page: [] }, p_done: true }],
  ["site_visibility_apply_checks", { p_property: P, p_token: TOKEN, p_site_host: "example-a.co.kr", p_rows: [CHECK] }],
  ["site_visibility_save_logs", { p_property: P, p_day: "2026-12-22", p_rows: [LOG], p_delete: [{ ai: "gemini", question: "질문" }] }],
  ["site_visibility_replace_questions", { p_property: P, p_questions: ["질문 가", "질문 나"] }],
  ["site_visibility_change_address", { p_property: P, p_expected_host: "example-a.co.kr", p_site_host: "example-new.co.kr", p_clear: true }],
  ["site_visibility_connect", { p_property: P, p_expected_host: "example-a.co.kr", p_expected_google_site: null,
    p_patch: { connect_tried: true, google_site: "sc-domain:example-a.co.kr", google_kind: "domain", state: "ok" } }],
  ["site_visibility_patch_run", { p_property: P, p_token: TOKEN, p_patch: { state: "error", error_code: "google_no_response", error_since: "2026-12-23" } }],
];

test("Supabase: 묶음 저장은 DB 함수를 한 번씩 부른다 — 함수 이름·인자 이름이 SQL 과 같고, 정해진 칸만 보낸다", async () => {
  const answers = { site_visibility_begin: TOKEN, site_visibility_end: true, site_visibility_apply_daily: true, site_visibility_apply_items: true, site_visibility_apply_checks: true,
    site_visibility_save_logs: [{ ai: "gemini", question: "질문", extra: "DB 가 더 준 칸" }], site_visibility_replace_questions: null, site_visibility_change_address: true,
    site_visibility_connect: true, site_visibility_patch_run: true };
  const fake = fakeSupabase(undefined, (name) => ({ data: answers[name], error: null }));
  assert.deepEqual(await callEveryRpc(createSupabaseStore(fake.client)), [TOKEN, true, true, true, true, [{ ai: "gemini", question: "질문" }], undefined, true, true, true]);
  assert.deepEqual(fake.rpcs, EXPECTED_RPCS);
  assert.equal(fake.calls.length, 0, "표를 직접 고치는 호출은 없다(한 호출 = 한 묶음)");
  // 점검 결과를 보낼 때 제외 표시와 예정일 칸은 보내지 않는다(= 그대로 남는다). 줄에 딸려 온 다른 칸도 보내지 않는다.
  assert.deepEqual(Object.keys(fake.rpcs[4][1].p_rows[0]), ["item_key", "status", "code", "where_label", "count", "first_seen", "last_seen"]);

  // DB 가 '아니오'라고 답하면: 표를 못 쥠 → null, 표를 잃음·속성이나 주소가 바뀜·없는 곳 → false, 지운 줄 없음 → []
  const refused = fakeSupabase(undefined, (name) => ({ data: name === "site_visibility_save_logs" ? null : name === "site_visibility_begin" ? null : false, error: null }));
  assert.deepEqual(await callEveryRpc(createSupabaseStore(refused.client)), [null, false, false, false, false, [], undefined, false, false, false]);
  // 참이 아닌 답(글자 "true" 등)을 성공으로 읽지 않는다
  const odd = fakeSupabase(undefined, () => ({ data: "true", error: null }));
  const results = await callEveryRpc(createSupabaseStore(odd.client));
  assert.deepEqual([results[1], results[2], results[3], results[4], results[7], results[8], results[9]], Array(7).fill(false));
  // 배열에 빈 자리(null)가 섞여 오면 조용히 빼지 않고 그대로 보낸다 — DB 함수가 그 묶음을 통째로 거절한다
  const holes = fakeSupabase(undefined, () => ({ data: null, error: null }));
  const sender = createSupabaseStore(holes.client);
  await sender.applyDaily(P, TOKEN, "sc-domain:example-a.co.kr", "all", "2026-12-14", "2026-12-20", [null, { day: "2026-12-20", impressions: 1, clicks: 0 }]);
  await sender.applyItems(P, TOKEN, "sc-domain:example-a.co.kr", { query: [ITEM, null] }, false);
  await sender.applyChecks(P, TOKEN, "example-a.co.kr", [undefined, CHECK]);
  await sender.saveLogs(P, "2026-12-22", [LOG, null], [null]);
  await sender.saveQuestions(P, ["질문", null]);
  assert.deepEqual(holes.rpcs.map(([, args]) => args.p_rows ?? args.p_lists ?? args.p_questions), [
    [null, { day: "2026-12-20", impressions: 1, clicks: 0, position: null }], { query: [ITEM, null] }, [null, CHECK], [LOG, null], ["질문", null]]);
  assert.deepEqual(holes.rpcs[3][1].p_delete, [null]);
  // 빈 상태 저장(표 확인)은 빈 객체 그대로 보낸다
  const probe = fakeSupabase(undefined, () => ({ data: true, error: null }));
  assert.equal(await createSupabaseStore(probe.client).patchRun(P, TOKEN, {}), true);
  assert.deepEqual(probe.rpcs, [["site_visibility_patch_run", { p_property: P, p_token: TOKEN, p_patch: {} }]]);
  // 표 하나만 바꾸는 것은 그대로 표를 부른다
  const plain = fakeSupabase((call) => ({ data: call.steps.some(([method]) => method === "delete" || method === "update") ? [{ id: "x" }] : null, error: null }));
  const store = createSupabaseStore(plain.client);
  assert.equal(await store.setCheckExcluded(P, "제목", { excluded: true, excluded_by: "owner", excluded_at: "2026-12-23T00:00:00.000Z" }), true);
  assert.equal(await store.deleteLog(P, "l1"), true);
  assert.deepEqual(shape(plain.calls), [
    ["site_visibility_checks", "update | [object Object]", `eq | property_id | ${P}`, "eq | item_key | 제목", "select | id"],
    ["ai_answer_logs", "delete", `eq | property_id | ${P}`, "eq | id | l1", "select | id"],
  ]);
});

test("Supabase: 보내는 인자 이름이 마이그레이션 SQL 의 함수 선언과 같다(파일이 있을 때)", async (t) => {
  const folder = new URL("../../../supabase/migrations/", import.meta.url);
  let sql = "";
  try {
    const file = readdirSync(folder).find((name) => /site_visibility\.sql$/u.test(name));
    sql = file ? readFileSync(new URL(file, folder), "utf8") : "";
  } catch {
    sql = "";
  }
  if (!sql.includes("site_visibility_begin")) return t.skip("마이그레이션에 DB 함수가 아직 없다");
  const fake = fakeSupabase(undefined, () => ({ data: null, error: null }));
  await callEveryRpc(createSupabaseStore(fake.client));
  for (const [name, args] of fake.rpcs) {
    const declared = new RegExp(`create or replace function public\\.${name}\\(([^)]*)\\)`, "u").exec(sql);
    assert.ok(declared, `${name} 선언이 SQL 에 없다`);
    const names = declared[1].split(",").map((part) => part.trim().split(/\s+/u)[0]).filter(Boolean);
    assert.deepEqual(Object.keys(args), names, name);
  }
});

test("Supabase: 작업은 그 홈페이지의 것만 고치고 지운다", async () => {
  const fake = fakeSupabase((call) => ({ data: call.steps.some(([method]) => method === "delete") ? [] : { id: "w1" }, error: null }));
  const store = createSupabaseStore(fake.client);
  assert.deepEqual(await store.getWork(P, "w1"), { id: "w1" });
  await store.saveWork(P, { work_date: "2026-12-23", title: "새 작업", url: "", is_public: true, done: true, scheduled: null });
  await store.saveWork(P, { id: "w1", work_date: "2026-12-24", title: "고친 작업", url: "", is_public: true, done: false, scheduled: null });
  assert.equal(await store.deleteWork(P, "없는 작업"), false);
  assert.deepEqual(shape(fake.calls), [
    ["site_visibility_changes", "select | *", `eq | property_id | ${P}`, "eq | id | w1", "maybeSingle"],
    ["site_visibility_changes", "insert | [object Object]", "select | *", "single"],
    ["site_visibility_changes", "update | [object Object]", `eq | property_id | ${P}`, "eq | id | w1", "select | *", "maybeSingle"],
    ["site_visibility_changes", "delete", `eq | property_id | ${P}`, "eq | id | 없는 작업", "select | id"],
  ]);
  assert.deepEqual(fake.calls[1].steps[0][1], { work_date: "2026-12-23", title: "새 작업", url: "", is_public: true, done: true, scheduled: null, property_id: P });
  assert.deepEqual(fake.calls[2].steps[0][1], { work_date: "2026-12-24", title: "고친 작업", url: "", is_public: true, done: false, scheduled: null });
});

test("Supabase: DB 오류는 던지되 DB 가 준 글은 싣지 않는다", async () => {
  const store = createSupabaseStore(fakeSupabase(() => ({ data: null, error: { code: "23505", message: "duplicate key value violates unique constraint \"site_visibility_properties_host_key\"", details: "Key (site_host)=(example-a.co.kr)" } })).client);
  const refuse = () => ({ data: null, error: { code: "23505", message: "duplicate key value violates unique constraint \"site_visibility_properties_host_key\"", details: "Key (site_host)=(example-a.co.kr)" } });
  const viaRpc = createSupabaseStore(fakeSupabase(refuse, refuse).client);
  for (const call of [() => store.listProperties(), () => store.insertProperty({}), () => store.loadSiteRows([P]),
    () => viaRpc.beginRun(P, 120), () => viaRpc.endRun(P, TOKEN), () => viaRpc.applyDaily(P, TOKEN, "sc-domain:example-a.co.kr", "all", "2026-12-01", "2026-12-20", []),
    () => viaRpc.applyItems(P, TOKEN, null, {}, false), () => viaRpc.applyChecks(P, TOKEN, "example-a.co.kr", []), () => viaRpc.saveLogs(P, "2026-12-22", [], []),
    () => viaRpc.saveQuestions(P, []), () => viaRpc.changeAddress(P, "example-a.co.kr", "example-b.co.kr", true),
    () => viaRpc.connectSite(P, "example-a.co.kr", null, { connect_tried: true }), () => viaRpc.patchRun(P, TOKEN, { state: "ok" })]) {
    await assert.rejects(call, (error) => {
      assert.ok(error instanceof StoreError);
      assert.equal(error.code, UNIQUE_VIOLATION);
      assert.equal(error.message, "site_visibility_store_failed");
      assert.equal(JSON.stringify({ ...error, message: error.message }).includes("example-a"), false);
      return true;
    });
  }
});

test("메모리: 예시 자료를 곳별로 나눠 돌려주고, 돌려준 줄을 고쳐도 저장된 것은 그대로다", async () => {
  const store = createMemoryStore(sampleSeed());
  const properties = await store.listProperties();
  assert.equal(properties.length, 6);
  assert.deepEqual((await store.listAdvertisers()).map((row) => row.name), ["A", "B", "C", "D", "E", "F"].map((letter) => `예시 광고주 ${letter}`));
  assert.deepEqual(Object.keys((await store.listAdvertisers())[0]), ["id", "name", "status"]);
  // 상태는 거르지 않고 그대로 준다(누구를 추가 창에 보일지는 핸들러가 정한다). 이름순.
  const mixed = createMemoryStore({ clients: [{ id: "c2", name: "나 광고주", status: "paused" }, { id: "c1", name: "가 광고주", status: "active" }, { id: "c3", name: "다 광고주" }] });
  assert.deepEqual(await mixed.listAdvertisers(), [{ id: "c1", name: "가 광고주", status: "active" }, { id: "c2", name: "나 광고주", status: "paused" }, { id: "c3", name: "다 광고주", status: "active" }]);
  const a = samplePropertyId("a");
  const d = samplePropertyId("d");
  const rows = await store.loadSiteRows([a, d], { dailyFrom: "2026-12-01", logsFrom: "2026-12-10" });
  assert.equal(rows[a].daily.every((row) => row.day >= "2026-12-01" && row.property_id === a), true);
  assert.equal(rows[a].daily.filter((row) => row.scope === "all").length, 20);
  assert.equal(rows[a].logs.length, 40, "12-15·12-22 두 주");
  assert.deepEqual([rows[a].items.length, rows[a].checks.length, rows[a].changes.length, rows[a].questions.length], [21, 7, 5, 5]);
  assert.deepEqual([rows[d].daily.length, rows[d].checks.length, rows[d].questions.length], [0, 7, 5]);
  rows[a].questions[0].question = "바꿔 본 글";
  properties[0].site_host = "changed.example";
  assert.equal((await store.loadSiteRows([a]))[a].questions[0].question, "맞춤 원목 식탁 잘하는 곳");
  assert.equal((await store.getProperty(a)).site_host, "example-a.co.kr");
  assert.equal(await store.getProperty("없는 곳"), null);
});

// 표를 쥐고 일한 뒤 놓는 도우미(수집·점검이 하는 방식 그대로)
async function held(store, id, work, nowMs = NOW) {
  const token = await store.beginRun(id, 120, nowMs);
  assert.equal(typeof token, "string");
  try {
    return await work(token);
  } finally {
    await store.endRun(id, token);
  }
}

test("메모리: DB 와 같은 규칙 — 유일 조건, 함께 지우기, 작업·질문·기록", async () => {
  const store = createMemoryStore();
  const first = await store.insertProperty({ client_id: "c1", label: "", site_host: "example-a.co.kr" });
  assert.deepEqual([first.state, first.paused, first.is_public, first.final_through, first.ai_collected_at, typeof first.id], ["perm", false, false, null, null, "string"]);
  await assert.rejects(() => store.insertProperty({ client_id: "c2", site_host: "example-a.co.kr" }), (error) => error instanceof StoreError && error.code === UNIQUE_VIOLATION);
  await assert.rejects(() => store.insertProperty({ client_id: "c1", site_host: "example-b.co.kr" }), (error) => error.code === UNIQUE_VIOLATION);
  const own = await store.insertProperty({ client_id: null, label: "우리 홈페이지", site_host: "example-b.co.kr" });
  await store.insertProperty({ client_id: null, label: "우리 홈페이지", site_host: "example-c.co.kr" }); // 광고주 없는 곳은 여럿이어도 된다
  await assert.rejects(() => store.updateProperty(own.id, { site_host: "example-a.co.kr" }), (error) => error.code === UNIQUE_VIOLATION);
  assert.equal(await store.updateProperty("없는 곳", { paused: true }), null);
  assert.equal((await store.updateProperty(first.id, { paused: true })).paused, true);
  const P1 = first.id;

  // 점검 결과를 다시 써도 제외 표시는 남는다
  await held(store, P1, (token) => store.applyChecks(P1, token, "example-a.co.kr", [CHECK]));
  assert.equal(await store.setCheckExcluded(P1, "제목", { excluded: true, excluded_by: "owner", excluded_at: "2026-12-22T00:00:00.000Z" }), true);
  assert.equal(await store.setCheckExcluded(P1, "사이트맵", { excluded: true }), false);
  await held(store, P1, (token) => store.applyChecks(P1, token, "example-a.co.kr", [{ ...CHECK, status: "ok", code: "", last_seen: "2026-12-24" }]));
  const [saved] = (await store.loadSiteRows([P1]))[P1].checks;
  assert.deepEqual([saved.status, saved.excluded, saved.excluded_by, saved.last_seen, saved.plan_date], ["ok", true, "owner", "2026-12-24", null]);

  // 작업: 다른 홈페이지의 작업은 고치거나 지울 수 없다
  const work = await store.saveWork(P1, { work_date: "2026-12-23", title: "첫 작업", url: "", is_public: true, done: true, scheduled: null });
  assert.equal((await store.saveWork(P1, { id: work.id, title: "고친 작업" })).title, "고친 작업");
  assert.equal(await store.saveWork(own.id, { id: work.id, title: "남의 것" }), null);
  assert.equal(await store.getWork(own.id, work.id), null);
  assert.equal(await store.deleteWork(own.id, work.id), false);
  assert.equal((await store.getWork(P1, work.id)).title, "고친 작업");

  // 질문: 통째로 바뀐다(자리 = 배열 순서). 6개·빈 글·81자는 DB 조건에 걸려 아무것도 바뀌지 않는다.
  const questions = async (id = P1) => (await store.loadSiteRows([id]))[id].questions.map((row) => [row.position, row.question]);
  await store.saveQuestions(P1, ["가", "나", "다"]);
  await store.saveQuestions(own.id, ["남의 질문"]);
  await store.saveQuestions(P1, ["나"]);
  assert.deepEqual([await questions(), await questions(own.id)], [[[1, "나"]], [[1, "남의 질문"]]]);
  for (const broken of [["1", "2", "3", "4", "5", "6"], ["가", ""], ["가", "글".repeat(81)], ["가", 7]]) {
    await assert.rejects(() => store.saveQuestions(P1, broken), StoreError);
    assert.deepEqual(await questions(), [[1, "나"]]);
  }
  await store.saveQuestions(P1, []);
  assert.deepEqual(await questions(), []);
  await store.saveQuestions(P1, ["나"]);

  // 기록: 같은 날·AI·질문은 덮어쓴다. 저장과 지우기는 한 묶음이고 지운 줄을 돌려준다.
  const logs = async () => (await store.loadSiteRows([P1]))[P1].logs.map((row) => [row.asked_on.slice(5), row.ai, row.question, row.named]).sort();
  assert.deepEqual(await store.saveLogs(P1, "2026-12-22", [{ ...LOG, question: "가", named: false }, { ...LOG, ai: "gemini", question: "가", named: false }], []), []);
  assert.deepEqual(await store.saveLogs(P1, "2026-12-22", [{ ai: "chatgpt", question: "가", named: true }], [{ ai: "gemini", question: "가" }, { ai: "naver", question: "가" }]), [{ ai: "gemini", question: "가" }]);
  assert.deepEqual(await logs(), [["12-22", "chatgpt", "가", true]]);
  const [stored] = (await store.loadSiteRows([P1]))[P1].logs;
  assert.deepEqual([stored.cited, stored.cite_url, stored.method, typeof stored.id], [false, "", "manual", "string"], "빠진 칸은 DB 기본값과 같게");
  // 다른 날·다른 곳의 같은 질문은 지워지지 않는다
  await store.saveLogs(P1, "2026-12-15", [{ ...LOG, question: "가" }], []);
  await store.saveLogs(own.id, "2026-12-22", [{ ...LOG, question: "가" }], []);
  assert.deepEqual(await store.saveLogs(P1, "2026-12-22", [], [{ ai: "chatgpt", question: "가" }]), [{ ai: "chatgpt", question: "가" }]);
  assert.deepEqual([await logs(), (await store.loadSiteRows([own.id]))[own.id].logs.length], [[["12-15", "chatgpt", "가", true]], 1]);
  // 묶음: 줄 하나가 틀리면(모르는 AI·빈 질문·같은 줄 두 번) 던지고, 함께 보낸 저장·지우기 모두 일어나지 않는다
  for (const broken of [[{ ...LOG, question: "나" }, { ...LOG, ai: "다른 AI", question: "나" }], [{ ...LOG, question: "나" }, { ...LOG, question: "" }], [{ ...LOG, question: "나" }, { ...LOG, question: "나" }]]) {
    await assert.rejects(() => store.saveLogs(P1, "2026-12-15", broken, [{ ai: "chatgpt", question: "가" }]), StoreError);
    assert.deepEqual(await logs(), [["12-15", "chatgpt", "가", true]]);
  }
  const [last] = (await store.loadSiteRows([P1]))[P1].logs;
  assert.equal(await store.deleteLog(own.id, last.id), false);
  assert.equal(await store.deleteLog(P1, last.id), true);

  // 홈페이지를 지우면 딸린 줄도 모두 사라진다
  await store.deleteProperty(P1);
  assert.equal(await store.getProperty(P1), null);
  assert.deepEqual((await store.loadSiteRows([P1]))[P1], { daily: [], items: [], checks: [], changes: [], questions: [], logs: [] });
  assert.equal((await store.listProperties()).length, 2);
  assert.equal(await store.beginRun(P1, 120, NOW), null, "없는 곳의 표는 쥘 수 없다");
});

const seedOne = (overrides = {}) => ({ properties: [{ id: P, client_id: null, label: "우리 홈페이지", site_host: "example-a.co.kr", google_site: "sc-domain:example-a.co.kr", google_kind: "domain",
  state: "ok", paused: false, data_from: null, final_through: null, ai_final_through: null, ai_seen: false, ai_collected_at: null, items_at: null, checked_at: null, check_tried_at: null,
  created_at: "2026-12-01T00:00:00.000Z", ...overrides }] });
const SITE = "sc-domain:example-a.co.kr";
const day = (date, impressions = 10) => ({ day: date, impressions, clicks: 1, position: 8 });

test("메모리: 작업 표 — 쥔 동안 다른 실행은 못 쥐고, 놓거나 만료되면 가져가며, 표를 잃은 실행의 저장은 아무것도 바꾸지 않는다", async () => {
  const store = createMemoryStore(seedOne());
  const snapshot = async () => JSON.stringify([await store.getProperty(P), (await store.loadSiteRows([P]))[P]]);
  const first = await store.beginRun(P, 120, NOW);
  assert.match(first, /^[0-9a-f-]{36}$/u);
  // 쥐고 있는 동안: 만료 시각(120초 뒤)까지는 못 쥔다. 그 순간을 지나야 가져간다.
  for (const later of [0, 1, 119_999, 120_000]) assert.equal(await store.beginRun(P, 120, NOW + later), null, `${later}ms 뒤`);
  // 남의 표 번호로는 놓지도 저장하지도 못한다
  assert.equal(await store.endRun(P, "00000000-0000-4000-8000-000000000000"), false);
  assert.equal(await store.applyDaily(P, "00000000-0000-4000-8000-000000000000", SITE, "all", "2026-12-14", "2026-12-20", [day("2026-12-20")]), false);
  for (const token of [null, undefined, ""]) assert.equal(await store.applyDaily(P, token, SITE, "all", "2026-12-14", "2026-12-20", [day("2026-12-20")]), false);
  // 내 표로는 저장한다. 놓으면 바로 다시 쥘 수 있다.
  assert.equal(await store.applyDaily(P, first, SITE, "all", "2026-12-14", "2026-12-20", [day("2026-12-20")]), true);
  assert.equal(await store.endRun(P, first), true);
  assert.equal(await store.endRun(P, first), false, "이미 놓은 표");
  const second = await store.beginRun(P, 120, NOW);
  assert.notEqual(second, first);
  // 놓은 표 번호로는 저장하지 못한다
  const before = await snapshot();
  assert.equal(await store.applyDaily(P, first, SITE, "all", "2026-12-14", "2026-12-21", [day("2026-12-21")]), false);
  assert.equal(await snapshot(), before);

  // 만료: 놓지 않고 죽은 실행의 표는 시간이 지나면 다른 실행이 가져간다. 옛 실행이 뒤늦게 저장하려 해도 전부 거절된다.
  const taker = await store.beginRun(P, 120, NOW + 120_001);
  assert.equal(typeof taker, "string");
  for (const refused of [
    () => store.applyDaily(P, second, SITE, "all", "2026-12-14", "2026-12-22", [day("2026-12-22", 99)]),
    () => store.applyDaily(P, second, SITE, "ai", "2026-12-14", "2026-12-20", [day("2026-12-20", 99)]),
    async () => store.applyItems(P, second, (await store.getProperty(P)).google_site, { query: [ITEM] }, true),
    () => store.applyChecks(P, second, "example-a.co.kr", [CHECK]),
  ]) assert.equal(await refused(), false);
  assert.equal(await snapshot(), before, "줄·확정일·받은 시각·점검한 시각 모두 그대로");
  assert.equal(await store.endRun(P, second), false, "옛 실행이 놓으려 해도 새 실행의 표는 그대로");
  assert.equal(await store.beginRun(P, 120, NOW + 120_002), null);
  assert.equal(await store.applyChecks(P, taker, "example-a.co.kr", [CHECK]), true);
  // 쥐는 시간은 DB 와 같게 10~600초로 맞춘다
  await store.endRun(P, taker);
  await store.beginRun(P, 1, NOW);
  assert.deepEqual([await store.beginRun(P, 1, NOW + 10_000), typeof await store.beginRun(P, 5000, NOW + 10_001)], [null, "string"]);
  assert.deepEqual([await store.beginRun(P, 1, NOW + 10_001 + 600_000), typeof await store.beginRun(P, 1, NOW + 10_001 + 600_001)], [null, "string"]);
  // 홈페이지마다 표가 따로다
  const two = createMemoryStore({ properties: [seedOne().properties[0], { ...seedOne().properties[0], id: "00000001-0000-4000-8000-000000000002", site_host: "example-b.co.kr" }] });
  assert.deepEqual([typeof await two.beginRun(P, 120, NOW), typeof await two.beginRun("00000001-0000-4000-8000-000000000002", 120, NOW)], ["string", "string"]);
});

test("메모리: 날짜 숫자 묶음 저장 — 구간 바꿔 끼우기, 확정일은 큰 쪽·자료 첫 날은 이른 쪽, AI 는 전체 확정일을 넘지 않고, 틀린 줄이 있으면 전부 그대로다", async () => {
  const other = "00000001-0000-4000-8000-000000000002";
  const store = createMemoryStore({ properties: [seedOne().properties[0], { ...seedOne().properties[0], id: other, site_host: "example-b.co.kr", google_site: "sc-domain:example-b.co.kr" }] });
  const dailyOf = async (id = P) => (await store.loadSiteRows([id]))[id].daily.map((row) => [row.day.slice(5), row.scope, row.impressions]).sort((a, b) => `${a[1]}${a[0]}`.localeCompare(`${b[1]}${b[0]}`));
  const marks = async () => { const row = await store.getProperty(P); return [row.final_through, row.data_from, row.ai_final_through, row.ai_seen, row.ai_collected_at]; };
  const at = new Date(NOW).toISOString();

  await held(store, P, async (token) => {
    // 구간 밖의 줄(12-10)은 넣지 않는다. 확정일 = 구간 끝, 자료 첫 날 = 넣은 줄의 첫날.
    assert.equal(await store.applyDaily(P, token, SITE, "all", "2026-12-14", "2026-12-19", [day("2026-12-10"), day("2026-12-14"), day("2026-12-17")]), true);
    assert.deepEqual([await dailyOf(), await marks()], [[["12-14", "all", 10], ["12-17", "all", 10]], ["2026-12-19", "2026-12-14", null, false, null]]);
    // AI: 전체 확정일(12-19)을 넘겨 적지 않는다. 줄이 있으면 '본 적 있음', 받은 시각을 적는다.
    assert.equal(await store.applyDaily(P, token, SITE, "ai", "2026-12-14", "2026-12-21", [{ day: "2026-12-17", impressions: 2, clicks: 0, position: null }]), true);
    assert.deepEqual(await marks(), ["2026-12-19", "2026-12-14", "2026-12-19", true, at]);
  });
  await held(store, other, (token) => store.applyDaily(other, token, "sc-domain:example-b.co.kr", "all", "2026-12-14", "2026-12-20", [day("2026-12-17")]));

  await held(store, P, async (token) => {
    // 다시 읽은 구간에서 이번 답에 없는 날(12-17)의 옛 줄은 사라진다. 구간 밖·다른 범위·다른 곳은 그대로. 같은 날은 덮어써 줄이 늘지 않는다.
    assert.equal(await store.applyDaily(P, token, SITE, "all", "2026-12-15", "2026-12-20", [day("2026-12-20", 12)]), true);
    assert.deepEqual(await dailyOf(), [["12-17", "ai", 2], ["12-14", "all", 10], ["12-20", "all", 12]]);
    assert.deepEqual(await dailyOf(other), [["12-17", "all", 10]]);
    assert.deepEqual((await marks()).slice(0, 2), ["2026-12-20", "2026-12-14"]);
    // 확정일은 뒤로 가지 않는다(늦게 끝난 옛 실행의 답). 자료 첫 날은 더 이른 줄이 들어오면 당겨진다.
    assert.equal(await store.applyDaily(P, token, SITE, "all", "2026-12-08", "2026-12-18", [day("2026-12-09"), day("2026-12-14", 11)]), true);
    assert.deepEqual([(await marks()).slice(0, 2), await dailyOf()], [["2026-12-20", "2026-12-09"], [["12-17", "ai", 2], ["12-09", "all", 10], ["12-14", "all", 11], ["12-20", "all", 12]]]);
    // AI 도 뒤로 가지 않는다. 답이 비어도 '본 적 있음'은 그대로다.
    assert.equal(await store.applyDaily(P, token, SITE, "ai", "2026-12-10", "2026-12-15", []), true);
    assert.deepEqual([(await marks()).slice(2, 4), await dailyOf()], [["2026-12-19", true], [["12-17", "ai", 2], ["12-09", "all", 10], ["12-14", "all", 11], ["12-20", "all", 12]]]);
    assert.equal(await store.applyDaily(P, token, SITE, "ai", "2026-12-16", "2026-12-20", []), true);
    assert.deepEqual([(await marks()).slice(2, 4), (await dailyOf()).length], [["2026-12-20", true], 3], "구간의 옛 AI 줄(12-17)은 사라진다");

    // 묶음: 줄 하나라도 틀리면 던지고 줄·확정일·자료 첫 날이 전부 그대로다
    const before = JSON.stringify([await dailyOf(), await marks()]);
    for (const broken of [
      [day("2026-12-01"), { day: "2026-12-02", impressions: -1, clicks: 0, position: 3 }],
      [day("2026-12-01"), { day: "12월 2일", impressions: 1, clicks: 0, position: 3 }],
      [day("2026-12-01"), { day: "2026-12-02", impressions: 1.5, clicks: 0, position: 3 }],
      [day("2026-12-01"), day("2026-12-01")],
      [day("2026-12-01"), null],
    ]) {
      await assert.rejects(() => store.applyDaily(P, token, SITE, "all", "2026-12-01", "2026-12-25", broken), StoreError);
      assert.equal(JSON.stringify([await dailyOf(), await marks()]), before);
    }
    // 범위·구간이 틀린 호출도 던진다(부르는 쪽 실수)
    for (const [scope, from, to] of [["web", "2026-12-01", "2026-12-02"], ["all", "2026-12-03", "2026-12-02"], ["all", null, "2026-12-02"], ["ai", "2026-12-01", "12-02"]]) {
      await assert.rejects(() => store.applyDaily(P, token, SITE, scope, from, to, []), StoreError);
    }
    // 연결한 구글 속성이 바뀌었으면(도는 사이 다른 속성으로 연결) 아무것도 바꾸지 않고 false
    await store.updateProperty(P, { google_site: "https://example-a.co.kr/" });
    assert.equal(await store.applyDaily(P, token, SITE, "all", "2026-12-01", "2026-12-25", [day("2026-12-25")]), false);
    assert.equal(JSON.stringify([await dailyOf(), await marks()]), before);
    assert.equal(await store.applyDaily(P, token, "https://example-a.co.kr/", "all", "2026-12-21", "2026-12-21", [day("2026-12-21")]), true);
  });
  // 저장하는 칸은 DB 가 돌려주는 칸과 같다
  assert.deepEqual(Object.keys((await store.loadSiteRows([P]))[P].daily[0]).sort(), ["clicks", "day", "impressions", "position", "property_id", "scope"]);
});

test("메모리: 목록·점검 묶음 저장 — 보낸 종류만 통째로, 받은 시각은 done 일 때만, '확인 못 함'은 '고칠 것'을 덮지 않고, 주소가 바뀌면 거절", async () => {
  const store = createMemoryStore(seedOne());
  const order = ["query", "page", "ai_page"];
  const items = async () => (await store.loadSiteRows([P]))[P].items.map((row) => [row.kind, row.rank, row.name]).sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]) || a[1] - b[1]);
  const item = (name) => ({ ...ITEM, name });
  const at = new Date(NOW + 5000).toISOString();
  await held(store, P, async (token) => {
    assert.equal(await store.applyItems(P, token, (await store.getProperty(P)).google_site, { query: [item("가"), item("나"), item("다")], page: [item("/")], ai_page: [item("/ai")] }, false), true);
    assert.equal((await store.getProperty(P)).items_at, null, "done 이 아니면 받은 시각을 올리지 않는다");
    // 보낸 종류(query)만 통째로 바뀐다. 줄어들면 꼬리가 남지 않는다. 안 보낸 종류는 그대로.
    assert.equal(await store.applyItems(P, token, (await store.getProperty(P)).google_site, { query: [item("라")] }, true), true);
    assert.deepEqual([await items(), (await store.getProperty(P)).items_at], [[["query", 1, "라"], ["page", 1, "/"], ["ai_page", 1, "/ai"]], at]);
    assert.equal(await store.applyItems(P, token, (await store.getProperty(P)).google_site, { ai_page: [] }, false), true);
    assert.deepEqual(await items(), [["query", 1, "라"], ["page", 1, "/"]]);
    // 묶음: 한 종류라도 틀리면 다른 종류도 바뀌지 않는다
    for (const broken of [{ query: [item("마")], page: [{ ...item("/x"), impressions: -1 }] }, { query: [item("마")], other: [] }, { query: [item("마"), { ...item(""), name: "" }] }, { query: Array.from({ length: 201 }, (_, index) => item(`이름 ${index}`)) }]) {
      await assert.rejects(async () => store.applyItems(P, token, (await store.getProperty(P)).google_site, broken, true), StoreError);
      assert.deepEqual(await items(), [["query", 1, "라"], ["page", 1, "/"]]);
    }
  }, NOW + 5000);

  const checks = async () => (await store.loadSiteRows([P]))[P].checks.map((row) => [row.item_key, row.status, row.code, row.first_seen, row.last_seen]);
  const check = (key, status, over = {}) => ({ item_key: key, status, code: status === "ok" ? "" : `${status}_code`, where_label: "", count: null, first_seen: "2026-12-23", last_seen: "2026-12-23", ...over });
  await held(store, P, async (token) => {
    assert.equal(await store.applyChecks(P, token, "example-a.co.kr", [check("제목", "bad", { first_seen: "2026-12-11" }), check("사이트맵", "ok"), check("접속", "unknown")]), true);
    assert.equal((await store.getProperty(P)).checked_at, new Date(NOW + 9000).toISOString());
    // '확인 못 함'은 저장된 '고칠 것'을 덮지 않는다(그 줄은 한 칸도 바뀌지 않는다). 다른 줄은 평소대로 바뀐다.
    assert.equal(await store.applyChecks(P, token, "example-a.co.kr", [check("제목", "unknown", { last_seen: "2026-12-24" }), check("사이트맵", "unknown", { last_seen: "2026-12-24" }), check("접속", "bad", { last_seen: "2026-12-24" })]), true);
    assert.deepEqual(await checks(), [["제목", "bad", "bad_code", "2026-12-11", "2026-12-23"], ["사이트맵", "unknown", "unknown_code", "2026-12-23", "2026-12-24"], ["접속", "bad", "bad_code", "2026-12-23", "2026-12-24"]]);
    // 정상은 '고칠 것'을 덮는다(고쳐졌다)
    assert.equal(await store.applyChecks(P, token, "example-a.co.kr", [check("제목", "ok", { last_seen: "2026-12-25" })]), true);
    assert.deepEqual((await checks())[0], ["제목", "ok", "", "2026-12-23", "2026-12-25"]);
    // 묶음: 줄 하나가 틀리면 다른 줄도 점검한 시각도 그대로
    const before = JSON.stringify([await checks(), (await store.getProperty(P)).checked_at]);
    for (const broken of [[check("제목", "bad"), check("접속", "좋음")], [check("제목", "bad"), check("접속", "ok", { first_seen: "어제" })], [check("제목", "bad"), check("제목", "ok")], [check("제목", "bad"), check("접속", "bad", { where_label: "글".repeat(121) })]]) {
      await assert.rejects(() => store.applyChecks(P, token, "example-a.co.kr", broken), StoreError);
      assert.equal(JSON.stringify([await checks(), (await store.getProperty(P)).checked_at]), before);
    }
    // 점검하는 사이 주소가 바뀌었으면(옛 주소를 본 결과다) 아무것도 바꾸지 않고 false
    assert.equal(await store.applyChecks(P, token, "www.example-a.co.kr", [check("제목", "bad")]), false);
    assert.equal(JSON.stringify([await checks(), (await store.getProperty(P)).checked_at]), before);
  }, NOW + 9000);
});

test("메모리: 주소 바꾸기 묶음 — 주소가 그대로이고 연결한 적 없는 '권한 필요'일 때만, clear 면 점검 결과·목록·시각을 함께 비우고, 돌던 실행의 표를 무효로 하며, 실패하면 전부 그대로다", async () => {
  const other = "00000001-0000-4000-8000-000000000002";
  const store = createMemoryStore({ properties: [seedOne({ google_site: null, state: "perm", connect_tried: true, check_tried_at: "2026-12-23T06:20:00+09:00" }).properties[0], { ...seedOne().properties[0], id: other, site_host: "example-b.co.kr" }] });
  const fill = async (id, host, site) => held(store, id, async (token) => {
    await store.applyChecks(id, token, host, [CHECK]);
    await store.applyItems(id, token, site, { query: [ITEM] }, true);
  });
  await fill(P, "example-a.co.kr", null);
  await fill(other, "example-b.co.kr", SITE);
  await store.saveQuestions(P, ["질문"]);
  await store.saveLogs(P, "2026-12-22", [LOG], []);
  await store.saveWork(P, { work_date: "2026-12-23", title: "작업", url: "", is_public: true, done: true, scheduled: null });
  const counts = async (id = P) => Object.fromEntries(Object.entries((await store.loadSiteRows([id]))[id]).map(([name, rows]) => [name, rows.length]));
  const marks = async () => { const row = await store.getProperty(P); return [row.site_host, row.connect_tried, Boolean(row.checked_at), Boolean(row.check_tried_at), Boolean(row.items_at)]; };
  const full = { daily: 0, items: 1, checks: 1, changes: 1, questions: 1, logs: 1 };

  // clear 가 아니면(www 만 붙임) 주소만 바뀐다. 연결 확인 표시는 같은 묶음에서 처음으로 돌아간다.
  assert.equal(await store.changeAddress(P, "example-a.co.kr", "www.example-a.co.kr", false), true);
  assert.deepEqual([await marks(), await counts()], [["www.example-a.co.kr", false, true, true, true], full]);
  // 실패: 같은 주소가 이미 있으면 23505, 주소 모양이 DB 조건에 안 맞으면 던진다 — 점검 결과·목록·시각 모두 그대로
  await assert.rejects(() => store.changeAddress(P, "www.example-a.co.kr", "example-b.co.kr", true), (error) => error instanceof StoreError && error.code === UNIQUE_VIOLATION);
  for (const host of ["Example-New.co.kr", "a.b", "", null]) await assert.rejects(() => store.changeAddress(P, "www.example-a.co.kr", host, true), StoreError);
  assert.deepEqual([await marks(), await counts()], [["www.example-a.co.kr", false, true, true, true], full]);
  // 거절(false): 없는 곳, 그 사이 주소가 이미 바뀜(기대한 주소가 아님), 구글에 연결됨, 확정일이 있음, '권한 필요'가 아님 — 아무것도 안 바뀐다
  assert.equal(await store.changeAddress("없는 곳", "example-a.co.kr", "example-new.co.kr", true), false);
  assert.equal(await store.changeAddress(P, "example-a.co.kr", "example-new.co.kr", true), false, "이미 www 로 바뀌었다");
  for (const [patch, back] of [[{ google_site: SITE }, { google_site: null }], [{ final_through: "2026-12-20" }, { final_through: null }], [{ state: "ok" }, { state: "perm" }], [{ state: "error" }, { state: "perm" }]]) {
    await store.updateProperty(P, patch);
    assert.equal(await store.changeAddress(P, "www.example-a.co.kr", "example-new.co.kr", true), false, JSON.stringify(patch));
    assert.deepEqual([(await marks())[0], await counts()], ["www.example-a.co.kr", full]);
    await store.updateProperty(P, back);
  }
  assert.equal(await store.changeAddress(other, "example-b.co.kr", "example-c.co.kr", true), false, "연결된 곳");

  // 돌고 있던 점검: 주소가 바뀌는 순간 표가 무효가 돼 저장이 거절된다(주소를 원래대로 되돌려도)
  const running = await store.beginRun(P, 120, NOW);
  assert.equal(await store.changeAddress(P, "www.example-a.co.kr", "example-new.co.kr", true), true);
  assert.deepEqual([await marks(), await counts(), await counts(other)], [["example-new.co.kr", false, false, false, false], { ...full, items: 0, checks: 0 }, { ...full, changes: 0, questions: 0, logs: 0 }]);
  assert.equal(await store.applyChecks(P, running, "example-new.co.kr", [CHECK]), false);
  assert.equal(await store.patchRun(P, running, { check_tried_at: "2026-12-23T00:00:00.000Z" }), false);
  assert.equal(await store.changeAddress(P, "example-new.co.kr", "www.example-a.co.kr", false), true);
  assert.equal(await store.applyChecks(P, running, "www.example-a.co.kr", [CHECK]), false);
  assert.deepEqual([(await counts()).checks, (await store.getProperty(P)).check_tried_at], [0, null]);
  // 표가 풀렸으니 새 점검은 바로 돌 수 있다
  assert.equal(typeof await store.beginRun(P, 120, NOW), "string");
});

test("메모리: 연결 저장(connectSite) — 확인을 시작할 때 본 주소·구글 속성이 그대로일 때만, 숫자를 받은 곳은 다른 속성으로 바꾸지 않고, 받은 적 없는 곳은 남은 줄을 지우고 처음부터", async () => {
  const fresh = (overrides = {}) => createMemoryStore(seedOne({ google_site: null, google_kind: null, state: "perm", connect_tried: false, ...overrides }));
  const row = (store) => store.getProperty(P);
  const connected = { connect_tried: true, google_site: SITE, google_kind: "domain", state: "ok" };

  // 처음 연결: 주소가 그대로이고 아직 연결 전일 때만 적용된다
  let store = fresh();
  assert.equal(await store.connectSite(P, "example-a.co.kr", null, { connect_tried: true }), true, "확인했다는 표시만");
  assert.deepEqual([(await row(store)).connect_tried, (await row(store)).state, (await row(store)).google_site], [true, "perm", null]);
  assert.equal(await store.connectSite(P, "example-a.co.kr", undefined, connected), true);
  assert.deepEqual([(await row(store)).google_site, (await row(store)).google_kind, (await row(store)).state], [SITE, "domain", "ok"]);
  // 거절(false): 그 사이 주소가 바뀜 / 다른 실행이 이미 연결함(본 것은 '연결 전') / 다른 속성으로 연결돼 있음 / 멈춘 곳 / 없는 곳 — 아무것도 안 바뀐다
  const before = JSON.stringify(await row(store));
  assert.equal(await store.connectSite(P, "www.example-a.co.kr", SITE, { connect_tried: false }), false);
  assert.equal(await store.connectSite(P, "example-a.co.kr", null, { ...connected, google_site: "https://example-a.co.kr/", google_kind: "prefix" }), false);
  assert.equal(await store.connectSite(P, "example-a.co.kr", "https://example-a.co.kr/", { state: "perm" }), false);
  await store.updateProperty(P, { paused: true });
  assert.equal(await store.connectSite(P, "example-a.co.kr", SITE, { state: "perm" }), false, "멈춘 곳");
  await store.updateProperty(P, { paused: false });
  assert.equal(await store.connectSite("없는 곳", "example-a.co.kr", SITE, { state: "perm" }), false);
  assert.equal(JSON.stringify({ ...(await row(store)), updated_at: 0 }), JSON.stringify({ ...JSON.parse(before), updated_at: 0 }));
  // 받을 수 없는 칸이 섞이면 던진다(부르는 쪽 실수). 값이 DB 조건에 안 맞아도 던진다. 어느 쪽이든 아무것도 안 바뀐다.
  for (const patch of [{ final_through: null }, { connect_tried: true, paused: true }, { data_from: "2026-12-01" }, { busy_token: null }, null]) {
    await assert.rejects(() => store.connectSite(P, "example-a.co.kr", SITE, patch), StoreError);
  }
  for (const patch of [{ state: "좋음" }, { google_kind: "other" }, { site_host: "Example-A.co.kr" }, { error_since: "어제" }]) {
    await assert.rejects(() => store.connectSite(P, "example-a.co.kr", SITE, patch), StoreError);
  }
  assert.equal(JSON.stringify({ ...(await row(store)), updated_at: 0 }), JSON.stringify({ ...JSON.parse(before), updated_at: 0 }));

  // 권한 잃음: 구글 속성 값은 그대로 두고 상태·오류 표시만
  assert.equal(await store.connectSite(P, "example-a.co.kr", SITE, { connect_tried: true, state: "perm", error_code: "google_site_missing", error_since: "2026-12-23" }), true);
  assert.deepEqual([(await row(store)).state, (await row(store)).error_code, (await row(store)).error_since, (await row(store)).google_site], ["perm", "google_site_missing", "2026-12-23", SITE]);

  // 자료 첫 날은 없지만 날짜 줄이 한 줄이라도 있는 곳(AI 줄만 있는 경우)은 숫자를 받은 곳이다: 다른 속성으로 바꾸지 않고 줄도 그대로다
  await held(store, P, async (token) => {
    await store.applyDaily(P, token, SITE, "all", "2026-12-14", "2026-12-20", []); // 줄 없이 확정일만
    await store.applyDaily(P, token, SITE, "ai", "2026-12-14", "2026-12-20", [{ day: "2026-12-20", impressions: 1, clicks: 0, position: null }]);
    await store.applyItems(P, token, SITE, { query: [ITEM] }, true);
    await store.applyChecks(P, token, "example-a.co.kr", [CHECK]);
    await store.patchRun(P, token, { collected_at: "2026-12-23T00:00:00.000Z" });
  });
  await store.saveQuestions(P, ["질문"]);
  assert.deepEqual([(await row(store)).final_through, (await row(store)).data_from, (await row(store)).ai_seen], ["2026-12-20", null, true]);
  const other = { ...connected, google_site: "https://example-a.co.kr/", google_kind: "prefix" };
  const withAi = JSON.stringify([await row(store), (await store.loadSiteRows([P]))[P]]);
  assert.equal(await store.connectSite(P, "example-a.co.kr", SITE, other), false);
  assert.equal(JSON.stringify([await row(store), (await store.loadSiteRows([P]))[P]]), withAi, "AI 줄 1줄·목록·확정일 모두 그대로");

  // 날짜 줄이 한 줄도 없는 곳(확정일만 잡힘)이 다른 속성으로: 같은 묶음에서 받아 둔 목록을 지우고 '어디까지 받았는지'를 비운다. 돌던 실행의 표도 무효.
  await held(store, P, (token) => store.applyDaily(P, token, SITE, "ai", "2026-12-14", "2026-12-20", [])); // AI 줄이 사라짐(구글이 다시 답함)
  assert.deepEqual([(await store.loadSiteRows([P]))[P].daily, (await row(store)).final_through, (await row(store)).ai_seen], [[], "2026-12-20", true]);
  const running = await store.beginRun(P, 120, NOW);
  assert.equal(await store.connectSite(P, "example-a.co.kr", SITE, other), true);
  const switched = await row(store);
  assert.deepEqual([switched.google_site, switched.google_kind, switched.final_through, switched.ai_final_through, switched.collected_at, switched.ai_collected_at, switched.ai_seen, switched.items_at],
    ["https://example-a.co.kr/", "prefix", null, null, null, null, false, null]);
  const left = (await store.loadSiteRows([P]))[P];
  assert.deepEqual([left.daily, left.items, left.checks.length, left.questions.length, Boolean(switched.checked_at)], [[], [], 1, 1, true], "점검 결과·질문은 주소의 것이라 남는다");
  assert.equal(await store.applyDaily(P, running, "https://example-a.co.kr/", "all", "2026-12-14", "2026-12-20", [day("2026-12-20")]), false, "돌던 실행의 표는 무효");
  assert.equal(await store.patchRun(P, running, { state: "error" }), false);

  // 숫자를 받은 곳(자료 첫 날 있음)은 다른 속성으로 바꾸지 않는다 — 읽은 값이 낡아 '받은 적 없음'으로 알고 온 저장도 거절된다
  await held(store, P, (token) => store.applyDaily(P, token, "https://example-a.co.kr/", "all", "2026-12-14", "2026-12-20", [day("2026-12-19")]));
  const kept = JSON.stringify([await row(store), (await store.loadSiteRows([P]))[P].daily]);
  assert.equal(await store.connectSite(P, "example-a.co.kr", "https://example-a.co.kr/", connected), false);
  assert.equal(JSON.stringify([await row(store), (await store.loadSiteRows([P]))[P].daily]), kept);
  // 같은 속성을 다시 확인하는 것은 바뀌는 것이 아니다: 숫자도 표도 그대로
  const again = await store.beginRun(P, 120, NOW);
  assert.equal(await store.connectSite(P, "example-a.co.kr", "https://example-a.co.kr/", { connect_tried: true, google_site: "https://example-a.co.kr/", google_kind: "prefix", state: "ok" }), true);
  assert.deepEqual([(await row(store)).final_through, (await row(store)).data_from, (await store.loadSiteRows([P]))[P].daily.length], ["2026-12-20", "2026-12-19", 1]);
  assert.equal(await store.patchRun(P, again, { state: "ok" }), true, "표는 살아 있다");

  // 처음 연결(구글 속성이 비어 있다가 생김)은 돌고 있던 실행의 표를 무효로 하지 않는다: 그때 돌던 홈페이지 점검의 저장이 그대로 된다
  const first = fresh();
  const checkRun = await first.beginRun(P, 120, NOW);
  assert.equal(await first.connectSite(P, "example-a.co.kr", null, { connect_tried: true }), true);
  assert.equal(await first.connectSite(P, "example-a.co.kr", null, connected), true);
  assert.deepEqual([await first.applyChecks(P, checkRun, "example-a.co.kr", [CHECK]), await first.patchRun(P, checkRun, { check_tried_at: "2026-12-23T00:00:00.000Z" }), (await first.loadSiteRows([P]))[P].checks.length], [true, true, 1]);
  assert.equal(await first.beginRun(P, 120, NOW), null, "표는 여전히 그 점검의 것이다");

  // 처음 연결하는 것(구글 속성이 비어 있다가 생김)은 '교체'가 아니다: 거절하지도 줄을 지우지도 않는다(DB 함수와 같은 조건)
  const odd = createMemoryStore({ ...seedOne({ google_site: null, state: "perm", data_from: "2026-12-19", final_through: "2026-12-20" }),
    daily: [{ property_id: P, day: "2026-12-19", scope: "all", impressions: 3, clicks: 0, position: 2 }] });
  assert.equal(await odd.connectSite(P, "example-a.co.kr", null, connected), true);
  assert.deepEqual([(await odd.getProperty(P)).google_site, (await odd.getProperty(P)).final_through, (await odd.loadSiteRows([P]))[P].daily.length], [SITE, "2026-12-20", 1]);

  // 구글에 등록된 주소로 바꾸기(주소 + 속성): 같은 주소가 이미 있으면 23505, 아니면 바꾸고 돌던 실행의 표를 무효로 한다
  const two = createMemoryStore({ properties: [seedOne({ google_site: null, state: "perm" }).properties[0], { ...seedOne().properties[0], id: "00000001-0000-4000-8000-000000000002", site_host: "www.example-a.co.kr", google_site: null }] });
  const adopt = { connect_tried: true, site_host: "www.example-a.co.kr", google_site: "https://www.example-a.co.kr/", google_kind: "prefix", state: "ok" };
  await assert.rejects(() => two.connectSite(P, "example-a.co.kr", null, adopt), (error) => error instanceof StoreError && error.code === UNIQUE_VIOLATION);
  assert.deepEqual([(await two.getProperty(P)).site_host, (await two.getProperty(P)).google_site], ["example-a.co.kr", null]);
  store = fresh();
  const checking = await store.beginRun(P, 120, NOW);
  assert.equal(await store.connectSite(P, "example-a.co.kr", null, adopt), true);
  assert.deepEqual([(await row(store)).site_host, (await row(store)).google_site, await store.applyChecks(P, checking, "www.example-a.co.kr", [CHECK])], ["www.example-a.co.kr", "https://www.example-a.co.kr/", false]);
});

test("메모리: 표를 쥔 실행의 상태 저장(patchRun) — 내 표일 때만, 정해진 칸만", async () => {
  const store = createMemoryStore(seedOne({ state: "error", error_code: "google_no_response", error_since: "2026-12-19" }));
  const row = async () => { const found = await store.getProperty(P); return [found.state, found.error_code, found.error_since, found.collected_at ?? null, found.collect_tried_at ?? null, found.check_tried_at ?? null]; };
  const token = await store.beginRun(P, 120, NOW);
  assert.equal(await store.patchRun(P, token, { collect_tried_at: "2026-12-23T00:00:00.000Z" }), true);
  assert.equal(await store.patchRun(P, token, { state: "ok", error_code: null, error_since: null, collected_at: "2026-12-23T00:00:01.000Z" }), true);
  assert.deepEqual(await row(), ["ok", null, null, "2026-12-23T00:00:01.000Z", "2026-12-23T00:00:00.000Z", null]);
  assert.equal(await store.patchRun(P, token, { check_tried_at: "2026-12-23T00:00:02.000Z" }), true);
  // 받을 수 없는 칸(확정일·구글 속성·주소·멈춤 등)이 섞이면 던지고 아무것도 바꾸지 않는다
  const before = await row();
  for (const patch of [{ final_through: "2026-12-25" }, { state: "error", google_site: null }, { site_host: "example-b.co.kr" }, { paused: true }, { items_at: null }, { checked_at: null }, null]) {
    await assert.rejects(() => store.patchRun(P, token, patch), StoreError);
  }
  await assert.rejects(() => store.patchRun(P, token, { state: "좋음" }), StoreError);
  assert.deepEqual(await row(), before);
  // 빈 저장: 아무 칸도 바꾸지 않고 표가 내 것인지만 답한다(바깥에 묻기 직전의 확인)
  const untouched = JSON.stringify(await store.getProperty(P));
  assert.equal(await store.patchRun(P, token, {}), true);
  assert.equal(JSON.stringify(await store.getProperty(P)), untouched, "updated_at 도 그대로");
  assert.equal(await store.patchRun(P, "00000000-0000-4000-8000-000000000000", {}), false);
  // 표를 놓았거나 잃은 실행(늦게 끝난 옛 실행)은 쓰지 못한다
  await store.endRun(P, token);
  assert.equal(await store.patchRun(P, token, {}), false);
  assert.equal(await store.patchRun(P, token, { state: "error", error_code: "google_no_response", error_since: "2026-12-23" }), false);
  const taker = await store.beginRun(P, 120, NOW);
  assert.equal(await store.patchRun(P, token, { state: "error" }), false);
  for (const lost of [null, undefined, "", "00000000-0000-4000-8000-000000000000"]) assert.equal(await store.patchRun(P, lost, { state: "error" }), false);
  assert.equal(await store.patchRun("없는 곳", taker, { state: "error" }), false);
  assert.deepEqual(await row(), before);
  assert.equal(await store.patchRun(P, taker, { state: "error", error_code: "google_no_response", error_since: "2026-12-23" }), true);
});

test("메모리: 묶음에 빈 자리(null)가 섞여 오면 통째로 거절하고, 없는 홈페이지의 기록·질문 저장은 오류다", async () => {
  const store = createMemoryStore(seedOne());
  const snapshot = async () => JSON.stringify([await store.getProperty(P), (await store.loadSiteRows([P]))[P]]);
  await store.saveQuestions(P, ["질문"]);
  await store.saveLogs(P, "2026-12-22", [LOG], []);
  await held(store, P, async (token) => {
    await store.applyDaily(P, token, SITE, "all", "2026-12-14", "2026-12-20", [day("2026-12-20")]);
    const before = await snapshot();
    for (const attempt of [
      () => store.applyDaily(P, token, SITE, "all", "2026-12-14", "2026-12-21", [day("2026-12-21"), null]),
      () => store.applyItems(P, token, SITE, { query: [ITEM, null] }, true),
      () => store.applyChecks(P, token, "example-a.co.kr", [CHECK, null]),
      () => store.saveLogs(P, "2026-12-22", [{ ...LOG, question: "다른 질문" }, null], [{ ai: "chatgpt", question: "질문" }]),
      () => store.saveLogs(P, "2026-12-22", [{ ...LOG, question: "다른 질문" }], [{ ai: "chatgpt", question: "질문" }, null]),
      () => store.saveQuestions(P, ["새 질문", null]),
    ]) {
      await assert.rejects(attempt, (error) => error instanceof StoreError && error.code === "22023");
      assert.equal(await snapshot(), before);
    }
  });
  for (const attempt of [() => store.saveLogs("없는 곳", "2026-12-22", [LOG], []), () => store.saveLogs("없는 곳", "2026-12-22", [], []), () => store.saveQuestions("없는 곳", ["질문"]), () => store.saveQuestions("없는 곳", [])]) {
    await assert.rejects(attempt, (error) => error instanceof StoreError && error.code === "P0002");
  }
});

// ───────── 챗GPT·제미나이 매일 묻기(2026-12-27)

test("매일 묻기(Supabase): 요청 줄은 유일 조건으로 건너뛰며 만들고, 상태가 기대한 값일 때만 고치고, 목록에는 원문을 싣지 않는다", async () => {
  const fake = fakeSupabase((call) => {
    const first = call.steps[0][0];
    if (first === "upsert" && call.table === "site_visibility_ai_asks") return { data: [{ id: "new-1" }], error: null };
    if (first === "update") return { data: [{ id: "x" }], error: null };
    if (call.steps.some((step) => step[0] === "maybeSingle")) return { data: { id: 1, state: "ok" }, error: null };
    if (call.steps.some((step) => step[0] === "single")) return { data: { property_id: P }, error: null };
    return { data: [], error: null };
  });
  const store = createSupabaseStore(fake.client);
  const row = { property_id: P, day: "2026-12-28", slot: "am", ai: "chatgpt", question: "예시 질문", attempt: 0 };
  assert.deepEqual(await store.insertAiAsks([row]), [{ id: "new-1" }], "새로 만든 줄만 돌아온다");
  assert.deepEqual(await store.insertAiAsks([]), []);
  assert.equal(await store.updateAiAsk("ask-1", "sent", { status: "done", named: true, answer: "답", 모르는칸: 1 }), true);
  await store.listAiAsks([P], "2026-12-01");
  await store.listOpenAiAsks();
  await store.getAiAnswers(["ask-1"]);
  await store.listAiAnswerRows(P, "2026-12-01");
  await store.clearAiAnswers("2026-11-29");
  await store.saveAiSettings(P, { names: ["예시가구"], state: "on", 모르는칸: 1 });
  await store.saveAiAccount({ balance: 0.5, state: "low", run_until: "덮지 못한다" });
  await store.getAiAccount();
  const columns = "id, property_id, day, slot, ai, question, attempt, status, vendor_id, cost, sent_at, done_at, named, cited, sources_ok, model, excerpt, sources, brands, created_at";
  assert.equal(columns.includes("answer"), false);
  assert.deepEqual(shape(fake.calls).map((call) => call.map((step) => (typeof step === "string" ? step.replaceAll("[object Object]", "{}") : step))), [
    ["site_visibility_ai_asks", "upsert | {} | {}", `select | ${columns}`],
    ["site_visibility_ai_asks", "update | {}", "eq | id | ask-1", "eq | status | sent", "select | id"],
    ["site_visibility_ai_asks", `select | ${columns}`, `in | property_id | ${P}`, "gte | day | 2026-12-01", "order | property_id", "order | day", "order | id", "range | 0 | 999"],
    ["site_visibility_ai_asks", `select | ${columns}`, "in | status | queued,sent", "order | created_at", "order | id", "range | 0 | 999"],
    ["site_visibility_ai_asks", "select | id, answer", "in | id | ask-1", "order | id", "range | 0 | 999"],
    ["site_visibility_ai_asks", "select | id, answer, named, excerpt", `eq | property_id | ${P}`, "eq | status | done", "gte | day | 2026-12-01", "not | answer | is | ", "order | id", "range | 0 | 999"],
    ["site_visibility_ai_asks", "update | {}", "lt | day | 2026-11-29", "not | answer | is | ", "select | id"],
    ["site_visibility_ai_settings", "upsert | {} | {}", "select | *", "single"],
    ["site_visibility_ai_account", "upsert | {} | {}", "select | *", "single"],
    ["site_visibility_ai_account", "select | *", "eq | id | 1", "maybeSingle"],
  ]);
  // 보내는 값: 유일 조건으로 겹치는 줄은 건너뛴다 · 정해진 칸만 고친다(모르는 칸·실행 표 칸은 싣지 않는다).
  assert.deepEqual(fake.calls[0].steps[0], ["upsert", [row], { onConflict: "property_id,day,slot,ai,question,attempt", ignoreDuplicates: true }]);
  assert.deepEqual(fake.calls[1].steps[0], ["update", { status: "done", named: true, answer: "답" }]);
  assert.deepEqual(fake.calls[6].steps[0], ["update", { answer: null }]);
  assert.deepEqual(fake.calls[7].steps[0], ["upsert", { property_id: P, names: ["예시가구"], state: "on" }, { onConflict: "property_id" }]);
  assert.deepEqual(fake.calls[8].steps[0], ["upsert", { id: 1, balance: 0.5, state: "low" }, { onConflict: "id" }]);
});

test("매일 묻기(Supabase): 실행 표는 비었거나 시각이 지났을 때만 한 문장으로 쥐고, 제가 쥔 것만 놓는다", async () => {
  let held = [{ id: 1 }];
  const fake = fakeSupabase(() => ({ data: held, error: null }));
  const store = createSupabaseStore(fake.client);
  assert.equal(await store.lockAiRun("2026-12-28T00:00:00.000Z", "2026-12-28T00:03:30.000Z"), true);
  held = [];
  assert.equal(await store.lockAiRun("2026-12-28T00:01:00.000Z", "2026-12-28T00:04:30.000Z"), false, "다른 실행이 쥐고 있으면 바뀐 줄이 없다");
  await store.unlockAiRun("2026-12-28T00:03:30.000Z");
  assert.deepEqual(fake.calls.map((call) => call.steps), [
    [["update", { run_until: "2026-12-28T00:03:30.000Z" }], ["eq", "id", 1], ["or", 'run_until.is.null,run_until.lt."2026-12-28T00:00:00.000Z"'], ["select", "id"]],
    [["update", { run_until: "2026-12-28T00:04:30.000Z" }], ["eq", "id", 1], ["or", 'run_until.is.null,run_until.lt."2026-12-28T00:01:00.000Z"'], ["select", "id"]],
    [["update", { run_until: null }], ["eq", "id", 1], ["eq", "run_until", "2026-12-28T00:03:30.000Z"], ["select", "id"]],
  ]);
  // 표가 아직 없으면(대표 SQL 실행 전) '준비 전' 오류로 던진다.
  const missing = createSupabaseStore(fakeSupabase(() => ({ data: null, error: { code: "PGRST205", message: "비밀 글" } })).client);
  await assert.rejects(missing.listAiSettings(), (error) => error instanceof StoreError && error.code === "PGRST205" && !String(error.message).includes("비밀"));
});

test("매일 묻기(메모리): DB 의 제약을 흉내 낸다 — 한 요청 한 줄 · 켜진 곳에는 이름 · '보냄'에는 접수 번호 · 실행 표", async () => {
  const store = createMemoryStore({ properties: [{ id: P, site_host: "example-a.co.kr" }] });
  const row = { property_id: P, day: "2026-12-28", slot: "am", ai: "chatgpt", question: "예시 질문", attempt: 0 };
  const [made] = await store.insertAiAsks([row]);
  assert.deepEqual(await store.insertAiAsks([row, { ...row, slot: "pm" }]).then((rows) => rows.map((item) => item.slot)), ["pm"], "이미 있는 요청은 건너뛰고 새 줄만 돌아온다");
  await assert.rejects(store.insertAiAsks([{ ...row, ai: "naver" }]));
  await assert.rejects(store.insertAiAsks([{ ...row, question: "" }]));
  await assert.rejects(store.updateAiAsk(made.id, "queued", { status: "sent" }), "접수 번호 없는 '보냄'");
  assert.equal(await store.updateAiAsk(made.id, "queued", { status: "sent", vendor_id: "task-1" }), true);
  assert.equal(await store.updateAiAsk(made.id, "queued", { status: "missed" }), false, "상태가 기대한 값이 아니면 고치지 않는다");
  await store.updateAiAsk(made.id, "sent", { status: "done", named: true, excerpt: "미리보기", answer: "원문" });
  assert.deepEqual(await store.listAiAnswerRows(P, "2026-12-01"), [{ id: made.id, answer: "원문", named: true, excerpt: "미리보기" }]);
  assert.equal(Object.hasOwn((await store.listAiAsks([P], "2026-12-01"))[0], "answer"), false);
  await assert.rejects(store.saveAiSettings(P, { state: "on" }), "이름 없이 켤 수 없다");
  await store.saveAiSettings(P, { names: ["예시가구"], state: "on" });
  await assert.rejects(store.saveAiSettings("00000009-0000-4000-8000-000000000009", { names: ["예시가구"] }), "없는 홈페이지");
  assert.equal(await store.lockAiRun("2026-12-28T00:00:00.000Z", "2026-12-28T00:03:30.000Z"), true);
  assert.equal(await store.lockAiRun("2026-12-28T00:03:29.000Z", "2026-12-28T00:06:00.000Z"), false);
  assert.equal(await store.lockAiRun("2026-12-28T00:03:31.000Z", "2026-12-28T00:07:00.000Z"), true, "시각이 지난 표는 다른 실행이 쥔다");
  await store.unlockAiRun("2026-12-28T00:03:30.000Z");
  assert.equal(await store.lockAiRun("2026-12-28T00:04:00.000Z", "2026-12-28T00:08:00.000Z"), false, "남이 쥔 표는 놓지 못한다");
  await store.unlockAiRun("2026-12-28T00:07:00.000Z");
  assert.equal(await store.lockAiRun("2026-12-28T00:04:00.000Z", "2026-12-28T00:08:00.000Z"), true);
  await store.deleteProperty(P);
  assert.deepEqual([await store.listAiSettings([P]), await store.listOpenAiAsks()], [[], []], "홈페이지를 지우면 설정·요청도 함께 지워진다");
});
