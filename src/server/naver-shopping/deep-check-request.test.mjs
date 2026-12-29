import assert from "node:assert/strict";
import test from "node:test";

import { DEEP_CHECK_MESSAGES, requestDeepCheck } from "./deep-check-request.mjs";
import { LIGHT_DAILY_REQUEST_CAP } from "./light-plan.mjs";

// 세고 표시하는 일은 DB 함수가 한다(scripts/naver-shopping-light-collection-e2e.test.mjs). 여기서는 부르는 법과 말만 본다.
const day = new Date("2027-01-04T10:00:00+09:00");
const ctx = (answer, calls = []) => ({ supabaseAdmin: { async rpc(name, args) { calls.push([name, args]); if (answer instanceof Error) throw answer; return answer; } } });
const active = { id: "a", status: "active" };

test("누르면 DB 에 한 번 묻고, 답을 그대로 말해 준다", async () => {
  for (const status of ["queued", "already", "recent", "limit", "stopped", "paused"]) {
    const calls = [];
    const said = await requestDeepCheck(ctx({ data: status, error: null }, calls), active, { allowed: true, now: day });
    assert.deepEqual([said.status, said.queued, said.message], [status, ["queued", "already"].includes(status), DEEP_CHECK_MESSAGES[status]]);
    assert.deepEqual(calls, [["mi_request_naver_shopping_light_check", { p_tracker_id: "a", p_request_cap: LIGHT_DAILY_REQUEST_CAP }]]);
  }
});

test("밤에 누르면 아침부터 잰다고 말한다", async () => {
  for (const at of ["2027-01-04T07:59:00+09:00", "2027-01-04T23:40:00+09:00", "2027-01-05T03:00:00+09:00"]) {
    const said = await requestDeepCheck(ctx({ data: "queued", error: null }), active, { allowed: true, now: new Date(at) });
    assert.equal(said.status, "queued");
    assert.match(said.message, /아침 8시부터/u, at);
  }
});

test("권한이 없거나 멈춘 추적이면 묻지 않고, 남기지 못하면 남겼다고 말하지 않는다", async () => {
  const calls = [];
  assert.equal((await requestDeepCheck(ctx({ data: "queued", error: null }, calls), active, { now: day })).status, "forbidden");
  assert.equal((await requestDeepCheck(ctx({ data: "queued", error: null }, calls), { id: "a", status: "paused" }, { allowed: true, now: day })).status, "paused");
  assert.equal(calls.length, 0);
  for (const answer of [{ data: null, error: { message: "function does not exist" } }, { data: "queued", error: { message: "x" } }, { data: "무엇", error: null }, new Error("down")]) {
    const said = await requestDeepCheck(ctx(answer), active, { allowed: true, now: day });
    assert.deepEqual([said.status, said.queued], ["not_ready", false]);
  }
});
