import assert from "node:assert/strict";
import test from "node:test";
import { CONFLICT, StoreError, TABLES, UNIQUE_VIOLATION, createMemoryStore, createSupabaseStore } from "./store.mjs";
import { sampleSeed, samplePropertyId } from "./sample.mjs";

// site-notice 시험과 같은 방식의 가짜 supabase: 부른 표와 순서를 적어 두고, 정해 준 답을 돌려준다.
function fakeSupabase(answer = () => ({ data: [], error: null })) {
  const calls = [];
  return {
    calls,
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
    },
  };
}
const shape = (calls) => calls.map((call) => [call.table, ...call.steps.map((step) => step.join(" | "))]);
const P = "00000001-0000-4000-8000-000000000001";

test("두 저장층은 같은 함수 집합을 가진다", () => {
  const supabase = Object.keys(createSupabaseStore(fakeSupabase().client)).sort();
  const memory = Object.keys(createMemoryStore()).sort();
  assert.deepEqual(memory, supabase);
  assert.deepEqual(supabase, ["clearChecks", "clearItems", "deleteLog", "deleteLogs", "deleteProperty", "deleteWork", "getProperty", "getWork", "insertProperty", "listAdvertisers",
    "listProperties", "loadSiteRows", "raiseDay", "replaceDailyRange", "replaceItems", "saveQuestions", "saveWork", "setCheckExcluded", "updateProperty", "upsertChecks", "upsertLogs"]);
});

test("표 이름과 겹침 기준은 명세 2장과 같다", () => {
  assert.deepEqual(TABLES, {
    properties: "site_visibility_properties", daily: "site_visibility_daily", items: "site_visibility_items", checks: "site_visibility_checks",
    logs: "ai_answer_logs", questions: "site_visibility_questions", changes: "site_visibility_changes", clients: "clients",
  });
  assert.deepEqual(CONFLICT, {
    daily: "property_id,day,scope", items: "property_id,kind,rank", checks: "property_id,item_key",
    logs: "property_id,asked_on,ai,question", questions: "property_id,position",
  });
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

test("Supabase: 쓰기는 명세의 겹침 기준으로 덮어쓰고, 통째로 바꿀 때는 덮어쓴 뒤 남는 꼬리만 지운다", async () => {
  const fake = fakeSupabase((call) => ({ data: call.steps.some(([method]) => method === "delete" || method === "update") ? [{ id: "x", ai: "chatgpt", question: "질문" }] : null, error: null }));
  const store = createSupabaseStore(fake.client);
  await store.replaceItems(P, "query", [{ name: "첫째", impressions: 9, clicks: 1, position: 3, range_start: "2026-11-23", range_end: "2026-12-20" }, { name: "둘째", impressions: 5, clicks: 0, position: 7, range_start: "2026-11-23", range_end: "2026-12-20" }]);
  await store.replaceItems(P, "ai_page", []);
  const check = { property_id: P, item_key: "제목", status: "bad", code: "title_missing", where_label: "첫 화면", count: null, first_seen: "2026-12-11", last_seen: "2026-12-23" };
  await store.upsertChecks([check]);
  assert.equal(await store.setCheckExcluded(P, "제목", { excluded: true, excluded_by: "owner", excluded_at: "2026-12-23T00:00:00.000Z" }), true);
  await store.saveQuestions(P, ["질문 가", "질문 나"]);
  await store.saveQuestions(P, []);
  const log = { property_id: P, asked_on: "2026-12-22", ai: "chatgpt", question: "질문", named: true, cited: false, cite_url: "", method: "manual" };
  await store.upsertLogs([log]);
  assert.deepEqual(await store.deleteLogs(P, "2026-12-22", [{ ai: "chatgpt", question: "질문" }]), [{ id: "x", ai: "chatgpt", question: "질문" }]);
  assert.equal(await store.deleteLog(P, "l1"), true);
  assert.deepEqual(shape(fake.calls), [
    ["site_visibility_items", "upsert | [object Object],[object Object] | [object Object]"],
    ["site_visibility_items", "delete", `eq | property_id | ${P}`, "eq | kind | query", "gt | rank | 2"],
    ["site_visibility_items", "delete", `eq | property_id | ${P}`, "eq | kind | ai_page", "gt | rank | 0"],
    ["site_visibility_checks", "upsert | [object Object] | [object Object]"],
    ["site_visibility_checks", "update | [object Object]", `eq | property_id | ${P}`, "eq | item_key | 제목", "select | id"],
    ["site_visibility_questions", "upsert | [object Object],[object Object] | [object Object]"],
    ["site_visibility_questions", "delete", `eq | property_id | ${P}`, "gt | position | 2"],
    ["site_visibility_questions", "delete", `eq | property_id | ${P}`, "gt | position | 0"],
    ["ai_answer_logs", "upsert | [object Object] | [object Object]"],
    ["ai_answer_logs", "delete", `eq | property_id | ${P}`, "eq | asked_on | 2026-12-22", "eq | ai | chatgpt", "eq | question | 질문", "select | id, ai, question"],
    ["ai_answer_logs", "delete", `eq | property_id | ${P}`, "eq | id | l1", "select | id"],
  ]);
  const upserts = fake.calls.filter((call) => call.steps[0][0] === "upsert").map((call) => [call.table, call.steps[0][1], call.steps[0][2]]);
  assert.deepEqual(upserts, [
    ["site_visibility_items", [
      { name: "첫째", impressions: 9, clicks: 1, position: 3, range_start: "2026-11-23", range_end: "2026-12-20", property_id: P, kind: "query", rank: 1 },
      { name: "둘째", impressions: 5, clicks: 0, position: 7, range_start: "2026-11-23", range_end: "2026-12-20", property_id: P, kind: "query", rank: 2 },
    ], { onConflict: "property_id,kind,rank" }],
    ["site_visibility_checks", [check], { onConflict: "property_id,item_key" }],
    ["site_visibility_questions", [{ property_id: P, position: 1, question: "질문 가" }, { property_id: P, position: 2, question: "질문 나" }], { onConflict: "property_id,position" }],
    ["ai_answer_logs", [log], { onConflict: "property_id,asked_on,ai,question" }],
  ]);
  // 점검 결과를 덮어쓸 때 제외 표시와 예정일 칸은 보내지 않는다(= 그대로 남는다)
  assert.equal(["excluded", "excluded_by", "excluded_at", "plan_date"].some((column) => Object.hasOwn(check, column)), false);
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
  for (const call of [() => store.listProperties(), () => store.insertProperty({}), () => store.replaceDailyRange(P, "all", "2026-12-01", "2026-12-20", [{}]), () => store.raiseDay(P, "final_through", "2026-12-20"), () => store.clearChecks(P), () => store.loadSiteRows([P]), () => store.deleteLogs(P, "2026-12-22", [{ ai: "chatgpt", question: "q" }])]) {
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

test("메모리: DB 와 같은 규칙 — 겹치면 덮어쓰기, 유일 조건, 함께 지우기", async () => {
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

  // 같은 날 두 번 넣어도 줄이 늘지 않는다. 다시 읽은 구간에서 이번 답에 없는 날의 옛 줄은 지워진다(구간 밖·다른 범위·다른 곳은 그대로).
  const day = { property_id: P1, day: "2026-12-20", scope: "all", impressions: 10, clicks: 1, position: 8 };
  const dailyOf = async (id = P1) => (await store.loadSiteRows([id]))[id].daily.map((row) => [row.day.slice(5), row.scope, row.impressions]).sort((a, b) => `${a[1]}${a[0]}`.localeCompare(`${b[1]}${b[0]}`));
  assert.equal(await store.replaceDailyRange(P1, "all", "2026-12-14", "2026-12-20", [{ ...day, day: "2026-12-10" }, { ...day, day: "2026-12-14" }, { ...day, day: "2026-12-17" }, day]), 0);
  await store.replaceDailyRange(P1, "ai", "2026-12-14", "2026-12-20", [{ ...day, day: "2026-12-17", scope: "ai", impressions: 2, clicks: 0, position: null }]);
  await store.replaceDailyRange(own.id, "all", "2026-12-14", "2026-12-20", [{ ...day, property_id: own.id, day: "2026-12-17" }]);
  assert.equal(await store.replaceDailyRange(P1, "all", "2026-12-14", "2026-12-20", [{ ...day, impressions: 12 }, { ...day, day: "2026-12-14" }]), 1, "12-17 한 줄이 지워진다");
  assert.deepEqual(await dailyOf(), [["12-17", "ai", 2], ["12-10", "all", 10], ["12-14", "all", 10], ["12-20", "all", 12]]);
  assert.deepEqual(await dailyOf(own.id), [["12-17", "all", 10]]);
  assert.equal(await store.replaceDailyRange(P1, "all", "2026-12-15", "2026-12-20", []), 1, "답이 비면 그 구간의 옛 줄을 지운다");
  assert.deepEqual(await dailyOf(), [["12-17", "ai", 2], ["12-10", "all", 10], ["12-14", "all", 10]]);

  // 확정일은 뒤로 가지 않는다: 없거나 더 이른 날일 때만 올린다(늦게 끝난 옛 실행이 덮지 못한다)
  assert.equal(await store.raiseDay(P1, "final_through", "2026-12-19"), true);
  assert.equal(await store.raiseDay(P1, "final_through", "2026-12-20"), true);
  assert.equal(await store.raiseDay(P1, "final_through", "2026-12-19"), false, "늦게 끝난 옛 실행");
  assert.equal(await store.raiseDay(P1, "final_through", "2026-12-20"), false, "같은 날은 올린 것이 아니다");
  assert.equal(await store.raiseDay(P1, "ai_final_through", "2026-12-18"), true);
  assert.deepEqual([(await store.getProperty(P1)).final_through, (await store.getProperty(P1)).ai_final_through], ["2026-12-20", "2026-12-18"]);
  assert.equal(await store.raiseDay("없는 곳", "final_through", "2026-12-20"), false);
  for (const [column, value] of [["data_from", "2026-12-20"], ["final_through", "2026-12-20,id.neq.x"], ["final_through", null]]) {
    await assert.rejects(() => store.raiseDay(P1, column, value), TypeError);
  }

  // 목록은 통째로 바뀐다(줄어들면 꼬리가 지워진다). 다른 종류는 그대로다.
  const item = (name) => ({ name, impressions: 1, clicks: 0, position: 1, range_start: "2026-11-23", range_end: "2026-12-20" });
  await store.replaceItems(P1, "query", [item("가"), item("나"), item("다")]);
  await store.replaceItems(P1, "page", [item("/")]);
  await store.replaceItems(P1, "query", [item("라")]);
  assert.deepEqual((await store.loadSiteRows([P1]))[P1].items.map((row) => [row.kind, row.rank, row.name]), [["query", 1, "라"], ["page", 1, "/"]]);

  // 점검 결과를 다시 써도 제외 표시는 남는다
  const check = { property_id: P1, item_key: "제목", status: "bad", code: "title_missing", where_label: "첫 화면", count: null, first_seen: "2026-12-11", last_seen: "2026-12-22" };
  await store.upsertChecks([check]);
  assert.equal(await store.setCheckExcluded(P1, "제목", { excluded: true, excluded_by: "owner", excluded_at: "2026-12-22T00:00:00.000Z" }), true);
  assert.equal(await store.setCheckExcluded(P1, "사이트맵", { excluded: true }), false);
  await store.upsertChecks([{ ...check, status: "ok", code: "title_ok", last_seen: "2026-12-23" }]);
  const [saved] = (await store.loadSiteRows([P1]))[P1].checks;
  assert.deepEqual([saved.status, saved.excluded, saved.excluded_by, saved.last_seen, saved.plan_date], ["ok", true, "owner", "2026-12-23", null]);

  // 작업: 다른 홈페이지의 작업은 고치거나 지울 수 없다
  const work = await store.saveWork(P1, { work_date: "2026-12-23", title: "첫 작업", url: "", is_public: true, done: true, scheduled: null });
  assert.equal((await store.saveWork(P1, { id: work.id, title: "고친 작업" })).title, "고친 작업");
  assert.equal(await store.saveWork(own.id, { id: work.id, title: "남의 것" }), null);
  assert.equal(await store.getWork(own.id, work.id), null);
  assert.equal(await store.deleteWork(own.id, work.id), false);
  assert.equal((await store.getWork(P1, work.id)).title, "고친 작업");

  // 질문: 줄이면 남는 자리가 지워진다
  await store.saveQuestions(P1, ["가", "나", "다"]);
  await store.saveQuestions(P1, ["나"]);
  assert.deepEqual((await store.loadSiteRows([P1]))[P1].questions.map((row) => [row.position, row.question]), [[1, "나"]]);

  // 기록: 같은 날·AI·질문은 덮어쓴다
  const log = { property_id: P1, asked_on: "2026-12-22", ai: "chatgpt", question: "가", named: false, cited: false, cite_url: "" };
  await store.upsertLogs([log, { ...log, ai: "gemini" }]);
  await store.upsertLogs([{ ...log, named: true }]);
  const logs = (await store.loadSiteRows([P1]))[P1].logs;
  assert.deepEqual(logs.map((row) => [row.ai, row.named]), [["chatgpt", true], ["gemini", false]]);
  assert.deepEqual((await store.deleteLogs(P1, "2026-12-22", [{ ai: "gemini", question: "가" }, { ai: "naver", question: "가" }])).map((row) => row.ai), ["gemini"]);
  assert.equal(await store.deleteLog(own.id, logs[0].id), false);
  assert.equal(await store.deleteLog(P1, logs[0].id), true);

  // 주소가 바뀐 곳: 점검 결과와 받아 둔 목록만 지운다(그 홈페이지 것만)
  await store.upsertChecks([{ ...check, property_id: own.id }]);
  await store.replaceItems(own.id, "query", [item("남의 것")]);
  await store.clearChecks(P1);
  await store.clearItems(P1);
  const cleared = (await store.loadSiteRows([P1, own.id]));
  assert.deepEqual([cleared[P1].checks, cleared[P1].items, cleared[own.id].checks.length, cleared[own.id].items.length], [[], [], 1, 1]);
  assert.deepEqual([cleared[P1].questions.length, cleared[P1].changes.length], [1, 1], "질문·작업은 남는다");

  // 홈페이지를 지우면 딸린 줄도 모두 사라진다
  await store.deleteProperty(P1);
  assert.equal(await store.getProperty(P1), null);
  assert.deepEqual((await store.loadSiteRows([P1]))[P1], { daily: [], items: [], checks: [], changes: [], questions: [], logs: [] });
  assert.equal((await store.listProperties()).length, 2);
});

test("Supabase: 날짜 구간 바꿔 끼우기는 저장 → 저장된 날 읽기 → 답에 없는 날 삭제 순서다", async () => {
  const row = (day) => ({ property_id: P, day, scope: "all", impressions: 1, clicks: 0, position: 3, fetched_at: "2026-12-23T00:00:00.000Z" });
  const stored = (days) => fakeSupabase((call) => ({ data: call.steps.some(([method]) => method === "range") ? days.map((day) => ({ day })) : null, error: null }));
  const fake = stored(["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-18"]);
  const rows = [row("2026-12-14"), row("2026-12-18")];
  assert.equal(await createSupabaseStore(fake.client).replaceDailyRange(P, "all", "2026-12-14", "2026-12-20", rows), 2);
  assert.deepEqual(shape(fake.calls), [
    ["site_visibility_daily", "upsert | [object Object],[object Object] | [object Object]"],
    ["site_visibility_daily", "select | day", `eq | property_id | ${P}`, "eq | scope | all", "gte | day | 2026-12-14", "lte | day | 2026-12-20", "order | day", "range | 0 | 999"],
    ["site_visibility_daily", "delete", `eq | property_id | ${P}`, "eq | scope | all", "in | day | 2026-12-15,2026-12-16"],
  ]);
  assert.deepEqual([fake.calls[0].steps[0][1], fake.calls[0].steps[0][2]], [rows, { onConflict: "property_id,day,scope" }]);
  assert.deepEqual(fake.calls[2].steps.at(-1)[2], ["2026-12-15", "2026-12-16"]);
  // 답과 저장된 날이 같으면 지우지 않는다. 답이 비면 저장 없이 그 구간의 옛 줄을 지운다.
  const same = stored(["2026-12-14", "2026-12-18"]);
  assert.equal(await createSupabaseStore(same.client).replaceDailyRange(P, "all", "2026-12-14", "2026-12-20", rows), 0);
  assert.deepEqual(same.calls.map((call) => call.steps[0][0]), ["upsert", "select"]);
  const empty = stored(["2026-12-15"]);
  assert.equal(await createSupabaseStore(empty.client).replaceDailyRange(P, "ai", "2026-12-14", "2026-12-20", []), 1);
  assert.deepEqual(empty.calls.map((call) => call.steps[0][0]), ["select", "delete"]);
  // 많이 지울 때는 100일씩 나눈다
  const many = Array.from({ length: 230 }, (_, index) => new Date(Date.UTC(2026, 0, 1 + index)).toISOString().slice(0, 10));
  const big = stored(many);
  assert.equal(await createSupabaseStore(big.client).replaceDailyRange(P, "all", "2026-01-01", "2026-12-20", []), 230);
  assert.deepEqual(big.calls.filter((call) => call.steps[0][0] === "delete").map((call) => call.steps.at(-1)[2].length), [100, 100, 30]);
  // 삭제가 실패하면 던진다(수집이 실패로 끝나고 확정일을 올리지 않는다)
  const broken = fakeSupabase((call) => (call.steps[0][0] === "delete" ? { data: null, error: { code: "57014", message: "canceling statement due to statement timeout" } }
    : { data: call.steps.some(([method]) => method === "range") ? [{ day: "2026-12-15" }] : null, error: null }));
  await assert.rejects(() => createSupabaseStore(broken.client).replaceDailyRange(P, "all", "2026-12-14", "2026-12-20", rows), (error) => error instanceof StoreError && error.code === "57014");
});

test("Supabase: 확정일은 값이 없거나 더 이른 날일 때만 올리고, 주소가 바뀐 곳의 점검 결과·목록을 지운다", async () => {
  const fake = fakeSupabase((call) => ({ data: call.steps.some(([method]) => method === "update") ? [{ id: P }] : null, error: null }));
  const store = createSupabaseStore(fake.client);
  assert.equal(await store.raiseDay(P, "final_through", "2026-12-20"), true);
  assert.equal(await store.raiseDay(P, "ai_final_through", "2026-12-19"), true);
  await store.clearChecks(P);
  await store.clearItems(P);
  assert.deepEqual(shape(fake.calls), [
    ["site_visibility_properties", "update | [object Object]", `eq | id | ${P}`, "or | final_through.is.null,final_through.lt.2026-12-20", "select | id"],
    ["site_visibility_properties", "update | [object Object]", `eq | id | ${P}`, "or | ai_final_through.is.null,ai_final_through.lt.2026-12-19", "select | id"],
    ["site_visibility_checks", "delete", `eq | property_id | ${P}`],
    ["site_visibility_items", "delete", `eq | property_id | ${P}`],
  ]);
  assert.deepEqual([fake.calls[0].steps[0][1], fake.calls[1].steps[0][1]], [{ final_through: "2026-12-20" }, { ai_final_through: "2026-12-19" }]);
  // 조건에 걸려 한 줄도 바뀌지 않으면(이미 같거나 더 뒤) false
  const late = createSupabaseStore(fakeSupabase(() => ({ data: [], error: null })).client);
  assert.equal(await late.raiseDay(P, "final_through", "2026-12-19"), false);
  // 조건 글에 끼워 넣는 값이라 칸 이름과 날짜 모양을 먼저 본다(DB 를 부르지 않는다)
  const idle = fakeSupabase();
  for (const [column, value] of [["state", "2026-12-20"], ["final_through", "2026-12-20,id.not.is.null"], ["final_through", 20261220], ["final_through", ""]]) {
    await assert.rejects(() => createSupabaseStore(idle.client).raiseDay(P, column, value), TypeError);
  }
  assert.equal(idle.calls.length, 0);
});
