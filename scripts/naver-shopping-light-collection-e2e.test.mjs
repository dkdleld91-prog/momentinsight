// 1.1.35 가벼운 수집을 처음부터 끝까지: 순위 기기의 실제 코드 → 서버의 실제 코드 → 실제 SQL. 네이버 화면만 가짜고, 시계는 시험이 돌린다.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { handleLocalWorkerRequest } from "../src/server/handlers/naver-shopping-local-worker.mjs";
import { LIGHT_BEGIN_POLICY } from "../src/server/naver-shopping/light-plan.mjs";
import { call, database, migrateAgain, migrateRuntime, priorRuntime, probeTarget, rollbackRuntime, runtimeFingerprint, runtimeVersion } from "./fixtures/rank-database.mjs";
import { lightNote, runLocalShoppingWorker } from "./naver-shopping-local-worker.mjs";
import { createChromeNativeProvider } from "./naver-shopping-native-host-core.mjs";

const SECRET = "light-e2e-secret-light-e2e-secret-0001";
process.env.MI_NAVER_SHOPPING_LOCAL_WORKER_SECRET = SECRET;
process.env.MI_NAVER_SHOPPING_LOCAL_WORKER_ENABLED = "true";
const PRIMARY = "windows-desktop-primary";
const STANDBY = "mac-standby";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const temporary = await fs.mkdtemp(path.join(os.tmpdir(), "mi-light-"));
test.after(() => fs.rm(temporary, { recursive: true, force: true }));
const uuid = (n) => `30000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const productId = (n) => String(70000000000 + n);
const kst = (text) => Date.parse(`${text.replace(" ", "T")}:00+09:00`);
const clockAt = (t, text) => {
  t.mock.timers.enable({ apis: ["Date"], now: kst(text) });
  return {
    set: (next) => t.mock.timers.setTime(typeof next === "number" ? next : kst(next)),
    go: (ms) => t.mock.timers.setTime(Date.now() + ms),
    text: () => new Date(Date.now() + 9 * HOUR).toISOString().slice(0, 16).replace("T", " "),
  };
};

// supabase-js 가운데 서버가 쓰는 만큼만
function admin(db) {
  const value = (raw) => (raw instanceof Date ? raw.toISOString() : raw);
  const clean = (row) => Object.fromEntries(Object.entries(row).map(([key, raw]) => [key, value(raw)]));
  const param = (raw) => (raw && typeof raw === "object" && !(Array.isArray(raw) && raw.every((one) => typeof one === "string") && raw.length) ? JSON.stringify(raw) : raw);
  return {
    async rpc(name, args = {}) {
      const keys = Object.keys(args);
      const isSet = (await db.query("select proretset from pg_proc where proname = $1 limit 1", [name])).rows[0]?.proretset;
      try {
        const list = keys.map((key, i) => `${key} => $${i + 1}`).join(", ");
        const { rows } = await db.query(isSet ? `select * from public.${name}(${list})` : `select public.${name}(${list}) as r`, keys.map((key) => param(args[key])));
        return { data: isSet ? rows.map(clean) : rows[0].r, error: null };
      } catch (error) { return { data: null, error: { message: error.message } }; }
    },
    from(table) {
      let columns = "*"; let one = false; const where = []; const params = [];
      const query = {
        select(list) { columns = list; return query; },
        in(column, list) { params.push(list); where.push(`${column}::text = any($${params.length}::text[])`); return query; },
        eq(column, wanted) { params.push(wanted); where.push(`${column} = $${params.length}`); return query; },
        maybeSingle() { one = true; return query; },
        async insert(row) {
          const keys = Object.keys(row);
          try { await db.query(`insert into public.${table}(${keys.join(",")}) values (${keys.map((_, i) => `$${i + 1}`).join(",")})`, keys.map((key) => param(row[key]))); return { error: null }; } catch (error) { return { error: { message: error.message } }; }
        },
        then(resolve, reject) {
          return db.query(`select ${columns} from public.${table}${where.length ? ` where ${where.join(" and ")}` : ""}`, params)
            .then(({ rows }) => ({ data: one ? (rows[0] ? clean(rows[0]) : null) : rows.map(clean), error: null }), (error) => ({ data: null, error: { message: error.message } })).then(resolve, reject);
        },
      };
      return query;
    },
  };
}

// 가짜 네이버: 키워드마다 우리 상품이 몇 번째에 있는지
function naverPage(world, keyword, pageIndex) {
  const total = world.total?.[keyword] ?? 9000;
  const shown = world.shown?.[keyword] ?? total;
  const base = [...keyword].reduce((sum, c) => sum * 31 + c.codePointAt(0), 7) % 9000 + 1000;
  const item = (rank, slot = rank) => {
    const ours = (world.rank?.[keyword] || []).find(([, at]) => at === slot);
    const seller = ours ? String(ours[0]).length > 6 ? String(ours[0]) : productId(ours[0]) : String(base * 100000 + slot);
    return { type: "product", item: { collection: "product", rank, id: String(80000000000 + base * 1000 + slot), parentCatalogId: "", mallId: "ncp_fixture_01", mallProductId: seller, stdCatalogMatchType: "0", productTitle: `${keyword} ${slot}`, mallPcUrl: `https://smartstore.naver.com/example/products/${seller}`, imageUrl: "https://shopping-phinf.pstatic.net/main/1.jpg", mallName: ours ? "예시몰" : "다른몰", brand: "예시", maker: "예시", category1Name: "생활/건강", category2Name: "주방용품", category3Name: "컵", category4Name: "", lowPrice: 10000 } };
  };
  const list = [];
  for (let rank = (pageIndex - 1) * 40 + 1; rank <= Math.min(shown, pageIndex * 40); rank += 1) {
    // 쪽 경계에서 앞 쪽 마지막 상품이 다음 쪽 첫 자리에 되풀이된 화면
    const repeated = world.seam?.includes(keyword) && pageIndex > 1 && rank === (pageIndex - 1) * 40 + 1;
    list.push(item(rank, repeated ? rank - 1 : rank));
  }
  return { pageIndex, nextDataText: JSON.stringify({ props: { pageProps: { searchParam: { sort: "rel", pagingIndex: pageIndex, pagingSize: 40, viewType: "list", productSet: "total", query: keyword }, compositeList: { total, list } } } }) };
}

let machines = 0;
// 순위 기기 한 대. opened 는 실제로 연 쪽, net 은 통신을 끊거나 답만 잃어버리는 손잡이다.
function machine(db, world, { id = PRIMARY, role = "primary", fingerprint = runtimeFingerprint, opened = [] } = {}) {
  const ctx = { supabaseAdmin: admin(db) };
  const notePath = path.join(temporary, `note-${machines += 1}.json`);
  const env = {
    MI_NAVER_SHOPPING_LOCAL_WORKER_ENABLED: "true",
    MI_NAVER_SHOPPING_LOCAL_WORKER_SECRET: SECRET,
    MI_NAVER_SHOPPING_WORKER_ID: id,
    MI_NAVER_SHOPPING_WORKER_ROLE: role,
    MI_NAVER_SHOPPING_LIGHT_NOTE_PATH: notePath,
  };
  const one = { opened, logs: [], net: () => "ok", actions: [], pause: async () => {}, note: lightNote(notePath) };
  const provider = createChromeNativeProvider({
    sleep: async () => { await one.pause(); },
    async exchange(message) {
      const { keyword } = message.request;
      const page = message.pageStart;
      assert.equal(message.pageEnd, page, "한 번에 한 쪽만 부른다");
      opened.push({ keyword, page, at: Date.now(), by: id });
      const block = await world.block?.(keyword, page);
      if (block) { const error = new Error(block); error.code = block; throw error; }
      return { type: "collection", pages: [naverPage(world, keyword, page)], captureId: crypto.randomUUID() };
    },
  });
  one.run = () => runLocalShoppingWorker({
    env,
    provider,
    collectionMode: "light",
    queueAllTrackers: true,
    requireWakeSignal: true,
    runTrigger: "rank-remote",
    runtimeIdentity: { version: runtimeVersion, fingerprint },
    sleep: async () => {},
    fetchImpl: async (url, init) => {
      const { action } = JSON.parse(init.body);
      one.actions.push(action);
      const net = one.net(action);
      if (net === "down") throw new TypeError("fetch failed");
      const response = await handleLocalWorkerRequest(new Request(url, init), ctx);
      if (net === "lost") { await response.text(); throw new TypeError("fetch failed"); }
      return response;
    },
    skipLock: true,
    log: (line) => one.logs.push(line),
  });
  return one;
}

async function add(db, n, { keyword = `키워드${n}`, rank = null, deep = null, product = productId(n), last = "2026-12-01T00:00:00Z", next = "2027-01-04T23:00:00Z", requested = null } = {}) {
  await db.query(`insert into public.naver_rank_trackers(id, keyword, product_id, product_url, agency_code, sort_order, next_check_at, last_checked_at, current_rank, light_deep_checked_at, light_requested_at, mall_name)
    values ($1,$2,$3,$4,'demo-a' || lpad(($5::int / 40 + 1)::text, 2, '0'),$5,$6,$7,$8,$9,$10,'예시몰')`, [uuid(n), keyword, product, `https://smartstore.naver.com/example/products/${product}`, n, next, last, rank, deep, requested]);
}
const rows = async (db, sql, params) => (await db.query(sql, params)).rows;
const tracker = async (db, n) => (await rows(db, "select * from public.naver_rank_trackers where id = $1", [uuid(n)]))[0];
const lane = async (db) => (await rows(db, "select * from public.naver_shopping_worker_coordination"))[0];
const runs = (db) => rows(db, "select * from public.naver_shopping_light_runs order by claimed_at");
const shots = async (db) => (await rows(db, "select count(*)::int as n from public.naver_rank_snapshots"))[0].n;
// 확장처럼 1분마다 깨운다
async function poll(clock, minutes, ...pcs) {
  const all = [];
  for (let i = 0; i < minutes; i += 1) {
    for (const pc of pcs) all.push(await pc.run());
    clock.go(MINUTE);
  }
  return all;
}

test("하루: 아침 8시부터 9분 넘게 띄워 37개를 한 번씩 잰다. 쪽 수 · 순위 · 깊이 · 문장이 계획대로다", async (t) => {
  const db = await database();
  const clock = clockAt(t, "2027-01-05 07:30");
  const world = { rank: {} };
  for (let n = 1; n <= 37; n += 1) {
    const at = n <= 15 ? n * 2 : n === 16 ? 65 : n <= 19 ? 230 + n : null;
    if (at) world.rank[`키워드${n}`] = [[n, at]];
    await add(db, n, { rank: at });
  }
  const pc = machine(db, world);
  await poll(clock, 30, pc);
  assert.equal(pc.opened.length, 0, "8시 전에는 열지 않는다");
  const answers = await poll(clock, 9 * 60, pc);
  assert.equal(answers.filter((one) => one.submitted === 1).length, 37, pc.logs.join("\n"));
  const deep = await rows(db, "select item -> 'lightWindow' as w from public.naver_rank_snapshots where (item -> 'lightWindow' ->> 'depth') = '300'");
  assert.equal(deep.length, 3, "200위 밖 21개의 7분의 1");
  assert.equal(pc.opened.length, 15 + 2 + 18 * 2 + deep.reduce((sum, row) => sum + row.w.pages, 0));
  assert.equal(new Set(pc.opened.map((one) => `${one.keyword}|${one.page}`)).size, pc.opened.length, "같은 쪽을 두 번 열지 않는다");
  const starts = pc.opened.filter((one) => one.page === 1).map((one) => one.at);
  assert.ok(starts.slice(1).every((at, i) => at - starts[i] >= 9 * MINUTE), "키워드 사이 9분");
  assert.ok(Date.parse((await runs(db)).at(-1).claimed_at) < kst("2027-01-05 14:30"));
  for (let n = 1; n <= 16; n += 1) assert.equal((await tracker(db, n)).current_rank, n <= 15 ? n * 2 : 65);
  const lost = await rows(db, "select t.last_error, s.checked_count, s.message from public.naver_rank_trackers t join public.naver_rank_snapshots s on s.tracker_id = t.id where t.current_rank is null and (s.item -> 'lightWindow' ->> 'depth') = '80'");
  assert.equal(lost.length, 18);
  for (const row of lost) assert.deepEqual([row.message, row.checked_count, row.last_error], ["80위까지 확인했지만 대상 상품을 찾지 못했습니다.", 80, null]);
  const ledger = await runs(db);
  assert.equal(ledger.length, 37);
  assert.equal(ledger.reduce((sum, run) => sum + run.opened_pages, 0), pc.opened.length, "DB 가 센 쪽 수 = 실제로 연 쪽 수");
  const state = await lane(db);
  assert.deepEqual([state.circuit_state, state.lease_until, state.run_id, state.current_stage], ["closed", null, null, null]);
  assert.equal(state.light_seen[PRIMARY].version, runtimeVersion);
});

test("보름: 밤에는 열지 않고, 200위 밖 추적은 저마다 이레 안에 300위까지 본다. 하루 쪽 수가 늘 160 이하다", async (t) => {
  const db = await database();
  const clock = clockAt(t, "2027-01-05 08:00");
  const world = { rank: {} };
  for (let n = 1; n <= 24; n += 1) { if (n <= 4) world.rank[`키워드${n}`] = [[n, n]]; await add(db, n, { rank: n <= 4 ? n : null }); }
  const pc = machine(db, world);
  while (Date.now() < kst("2027-01-19 08:00")) { await pc.run(); clock.go(10 * MINUTE); }
  const perDay = {};
  for (const one of pc.opened) { const day = new Date(one.at + 9 * HOUR).toISOString().slice(0, 10); perDay[day] = (perDay[day] || 0) + 1; const hour = new Date(one.at + 9 * HOUR).getUTCHours(); assert.ok(hour >= 8 && hour <= 23); }
  assert.equal(Object.keys(perDay).length, 14);
  for (const [day, pages] of Object.entries(perDay)) assert.ok(pages <= 4 + 17 * 2 + 3 * 8 && pages >= 40, `${day} ${pages}`);
  const deep = await rows(db, "select m ->> 'trackerId' as id, array_agg(run_day::text order by claimed_at) as days from public.naver_shopping_light_runs, jsonb_array_elements(members) m where m ->> 'depth' = '300' group by 1");
  assert.equal(deep.length, 20, "스무 개 모두");
  for (const { days } of deep) assert.ok(days.length >= 2 && days.length <= 3, JSON.stringify(days));
});

test("밀려난 상품은 그날 따라가 찾고, 200위 밖으로 나가면 '200위까지 확인'으로 적는다", async (t) => {
  const db = await database();
  const clock = clockAt(t, "2027-01-05 09:00");
  await add(db, 1, { rank: 10 });
  await add(db, 2, { rank: 10 });
  const pc = machine(db, { rank: { 키워드1: [[1, 150]], 키워드2: [[2, 260]] } });
  await poll(clock, 15, pc);
  assert.deepEqual([(await tracker(db, 1)).current_rank, (await tracker(db, 2)).current_rank], [150, null]);
  assert.equal((await tracker(db, 2)).last_message, "200위까지 확인했지만 대상 상품을 찾지 못했습니다.");
  assert.deepEqual([1, 2].map((n) => pc.opened.filter((one) => one.keyword === `키워드${n}`).length), [4, 5]);
});

test("보안 확인이 한 번 뜨면 며칠이 지나도, 어느 기기도, 한 쪽도 더 열지 않는다. 못 잰 것을 순위 밖으로 적지 않는다", async (t) => {
  for (const code of ["naver_verification_required", "naver_network_restricted", "naver_next_data_missing", "naver_navigation_invalid"]) {
    const db = await database();
    const clock = clockAt(t, "2027-01-05 08:00");
    for (let n = 1; n <= 5; n += 1) await add(db, n, { rank: 3 });
    const opened = [];
    const world = { rank: Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`키워드${n}`, [[n, 60]]])), block: (keyword, page) => (keyword === "키워드2" && page === 2 ? code : null) };
    const pc = machine(db, world, { opened });
    const mac = machine(db, world, { id: STANDBY, role: "standby", opened });
    await poll(clock, 15, pc, mac);
    assert.equal(opened.length, 4, code);
    for (let i = 0; i < 40; i += 1) { clock.go(3 * HOUR); await pc.run(); await mac.run(); }
    clock.go(2 * HOUR);
    await poll(clock, 3, mac);
    assert.equal(opened.length, 4, code);
    const state = await lane(db);
    assert.deepEqual([state.circuit_state, state.circuit_reason, state.light_halt_reason], ["open", ...Array(2).fill(code.startsWith("naver_n") && code !== "naver_network_restricted" ? "unreadable_page" : "security_block")], code);
    const missed = await tracker(db, 2);
    assert.deepEqual([missed.current_rank, missed.last_error, missed.processing_started_at], [3, code, null]);
    assert.equal((await rows(db, "select 1 from public.naver_rank_snapshots where tracker_id = $1", [uuid(2)])).length, 0);
    assert.equal(await call(db, "mi_request_naver_shopping_light_check", { p_tracker_id: uuid(3) }), "stopped");
    // 배포를 다시 해도(같은 SQL 을 또 돌려도) 잠금은 그대로다
    await migrateAgain();
    assert.equal((await lane(db)).light_halt_reason, state.light_halt_reason);
    t.mock.timers.reset();
  }
});

test("보안 확인을 보고도 알리지 못한 기기가 있으면: 몇 시간 · 며칠이 지나도 다른 기기가 열지 않고, 돌아오면 그 일부터 알린다", async (t) => {
  const db = await database();
  const clock = clockAt(t, "2027-01-05 08:00");
  for (let n = 1; n <= 5; n += 1) await add(db, n, { rank: 3 });
  const opened = [];
  let down = false;
  const world = { rank: {}, block: () => { down = true; return "naver_verification_required"; } };
  const pc = machine(db, world, { opened });
  pc.net = () => (down ? "down" : "ok");
  const mac = machine(db, { rank: {} }, { id: STANDBY, role: "standby", opened });
  await poll(clock, 6 * 60, pc, mac);
  assert.equal(opened.length, 1, "6시간이 지나도 대기 기기가 이어 열지 않는다");
  assert.equal((await runs(db))[0].state, "interrupted");
  let state = await lane(db);
  assert.deepEqual([state.circuit_state, state.circuit_reason, state.light_halt_reason], ["open", "device_lost", "device_lost"]);
  for (let i = 0; i < 12; i += 1) { clock.go(6 * HOUR); await mac.run(); }
  assert.equal(opened.length, 1);
  assert.equal((await pc.note.read()).errorCode, "naver_verification_required");
  down = false;
  await poll(clock, 1, pc, mac);
  state = await lane(db);
  assert.deepEqual([state.circuit_reason, state.light_halt_reason], ["security_block", "security_block"], "까닭을 알게 되면 바꿔 적는다");
  assert.equal((await runs(db))[0].state, "halted");
  assert.equal(await pc.note.read(), null);
  for (let i = 0; i < 20; i += 1) { clock.go(6 * HOUR); await pc.run(); await mac.run(); }
  assert.equal(opened.length, 1);
});

test("재다가 꺼진 기기가 돌아와 까닭을 모른다고 알리면: 잠금이 저절로 풀리고 모두 3시간 쉰다", async (t) => {
  const db = await database();
  const clock = clockAt(t, "2027-01-05 08:00");
  for (let n = 1; n <= 5; n += 1) await add(db, n, { rank: 3 });
  const opened = [];
  let dead = false;
  const pc = machine(db, { rank: Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`키워드${n}`, [[n, 3]]])), block: () => { if (dead !== false) return null; dead = true; return "naver_page_timeout"; } }, { opened });
  pc.net = () => (dead === true ? "down" : "ok");
  const mac = machine(db, { rank: {} }, { id: STANDBY, role: "standby", opened });
  await poll(clock, 2, pc);
  const left = await pc.note.read();
  await pc.note.write({ ...left, errorCode: "light_run_interrupted" });
  await poll(clock, 45, mac);
  assert.deepEqual([opened.length, (await lane(db)).light_halt_reason], [1, "device_lost"]);
  dead = "back";
  const back = Date.now();
  await poll(clock, 170, pc, mac);
  const state = await lane(db);
  assert.deepEqual([opened.length, state.circuit_state, state.circuit_reason, state.light_halt_reason], [1, "closed", null, null]);
  assert.ok(state.light_pause_until.getTime() >= back + 3 * HOUR);
  await poll(clock, 20, pc, mac);
  assert.ok(opened.length > 1);
  assert.equal((await tracker(db, 2)).current_rank, 3);
});

test("시험 1건으로 푼 뒤: 이미 처리한 보안 확인 보고가 되풀이되면 그대로 두고, 다른 기기가 처음 알려 온 보안 확인이면 다시 잠근다", async (t) => {
  for (const late of [false, true]) {
    const db = await database();
    const clock = clockAt(t, "2027-01-05 08:00");
    await add(db, 1, { ...probeTarget, product: probeTarget.productId, rank: 3 });
    for (let n = 2; n <= 4; n += 1) await add(db, n, { rank: 3 });
    const opened = [];
    let seen = false;
    const pc = machine(db, { rank: {}, block: () => { seen = true; return "naver_verification_required"; } }, { opened });
    // late: 보고가 서버에 닿지 않음 / 아니면 서버는 받았는데 답만 잃어 쪽지가 남음
    pc.net = (action) => (seen && action === "light-fail" ? (late ? "down" : "lost") : "ok");
    await poll(clock, 1, pc);
    const mac = machine(db, { rank: { [probeTarget.keyword]: [[probeTarget.productId, 3]], 키워드2: [[2, 3]], 키워드3: [[3, 3]], 키워드4: [[4, 3]] } }, { id: STANDBY, role: "standby", opened });
    await poll(clock, 40, mac);
    assert.equal((await lane(db)).light_halt_reason, late ? "device_lost" : "security_block");
    assert.equal((await call(db, "mi_request_naver_shopping_worker_probe", { p_tracker_id: uuid(1) })).accepted, true);
    await poll(clock, 1, mac);
    assert.equal((await lane(db)).light_halt_reason, null);
    pc.net = () => "ok";
    await pc.run();
    assert.equal(await pc.note.read(), null);
    const state = await lane(db);
    assert.deepEqual([state.circuit_state, state.light_halt_reason], late ? ["open", "security_block"] : ["closed", null], `${late}`);
    t.mock.timers.reset();
  }
});

test("지문이 맞지 않는 주 기기는 아무리 자주 연락해도 대기 기기의 인계를 막지 못한다", async (t) => {
  const db = await database();
  const clock = clockAt(t, "2027-01-05 08:00");
  for (let n = 1; n <= 3; n += 1) await add(db, n, { rank: 3 });
  const opened = [];
  const world = { rank: { 키워드1: [[1, 3]], 키워드2: [[2, 3]], 키워드3: [[3, 3]] } };
  const broken = machine(db, world, { opened, fingerprint: "f".repeat(64) });
  const mac = machine(db, world, { id: STANDBY, role: "standby", opened });
  await poll(clock, 60, broken, mac);
  assert.deepEqual([...new Set(opened.map((one) => one.by))], [STANDBY]);
  assert.equal((await lane(db)).light_seen[PRIMARY].refused, true);
  // 제대로 다시 설치하면 곧바로 주 기기로 돌아온다.
  for (let n = 1; n <= 3; n += 1) await db.query("update public.naver_rank_trackers set next_check_at = now() where id = $1", [uuid(n)]);
  const before = opened.length;
  const fixed = machine(db, world, { opened });
  await poll(clock, 30, fixed, mac);
  assert.ok(opened.length > before);
  assert.ok(opened.slice(before).every((one) => one.by === PRIMARY));
  assert.equal((await lane(db)).light_seen[PRIMARY].refused, undefined);
  // 확인된 판이 있는데 그것과 다른 판이 번갈아 연락해도 '살아 있는 주 기기'로 치지 않는다.
  const good = (await lane(db)).primary_seen_at.getTime();
  const others = ["a", "b"].map((one) => machine(db, world, { opened, fingerprint: one.repeat(64) }));
  await poll(clock, 10, ...others);
  assert.equal((await lane(db)).primary_seen_at.getTime(), good);
});

test("쪽을 여는 바로 그때 기기가 꺼지면 사람이 볼 때까지 멈추고, 읽은 뒤에 꺼지면 모두 3시간 쉰다", async (t) => {
  for (const [left, halted] of [["light_page_unseen", "unreadable_page"], ["light_run_interrupted", null]]) {
    const db = await database();
    const clock = clockAt(t, "2027-01-05 08:00");
    for (let n = 1; n <= 5; n += 1) await add(db, n, { rank: 3 });
    const notes = [];
    const pc = machine(db, { rank: Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`키워드${n}`, [[n, 60]]])), block: async () => { notes.push((await pc.note.read()).errorCode); return null; } });
    pc.pause = async () => { notes.push((await pc.note.read())?.errorCode); };
    // 갑자기 꺼짐: 그 뒤로 기기는 아무것도 적거나 알리지 못하고, 마지막으로 적어 둔 쪽지만 남는다.
    pc.net = (action) => (["light-read", "light-fail"].includes(action) ? "down" : "ok");
    await pc.run();
    pc.net = () => "ok";
    // 쪽을 여는 동안에는 '열었는데 못 봤다', 읽은 뒤에는 '읽었다'가 적혀 있다.
    assert.equal(notes[0], "light_page_unseen");
    await pc.note.write({ ...(await pc.note.read()), errorCode: left });
    clock.go(MINUTE);
    await poll(clock, 170, pc);
    assert.equal(pc.opened.length, 1);
    assert.equal((await lane(db)).light_halt_reason, halted, left);
    await poll(clock, 24 * 60, pc);
    if (halted) assert.equal(pc.opened.length, 1); else assert.ok(pc.opened.length > 5);
    t.mock.timers.reset();
  }
  // 서버가 한 쪽도 허락하지 않은 묶음이면 연 것이 없으므로 멈추지 않는다.
  const db = await database();
  clockAt(t, "2027-01-05 08:00");
  await add(db, 1, { rank: 3 });
  const pc = machine(db, { rank: { 키워드1: [[1, 3]] } });
  pc.net = (action) => (action === "light-begin" ? "ok" : "down");
  await pc.run();
  await pc.note.write({ ...(await pc.note.read()), errorCode: "light_page_unseen" });
  pc.net = () => "ok";
  await pc.run();
  assert.equal((await lane(db)).light_halt_reason, null);
  assert.equal(await pc.note.read(), null);
});

test("쪽을 읽고 나서 답을 기다리는 동안의 쪽지는 '읽었다'로 바뀌어 있다", async (t) => {
  const db = await database();
  clockAt(t, "2027-01-05 08:00");
  await add(db, 1, { rank: 150 });
  const pc = machine(db, { rank: { 키워드1: [[1, 150]] } });
  const seen = [];
  pc.pause = async () => { seen.push((await pc.note.read())?.errorCode); };
  await pc.run();
  assert.equal(pc.opened.length, 4);
  assert.ok(seen.filter(Boolean).length >= 3 && seen.filter(Boolean).every((code) => code === "light_run_interrupted"), JSON.stringify(seen));
});

test("하나 남은 검색어가 되풀이해 안 읽혀도 전체를 잠그지 않고, 잠근 검색어는 푼 뒤 맨 앞에 다시 오지 않는다", async (t) => {
  const db = await database();
  const clock = clockAt(t, "2027-01-05 14:00");
  await add(db, 1, { rank: 3 });
  await add(db, 2, { rank: 3, next: "2027-01-05T23:00:00Z" });
  const world = { rank: { 키워드2: [[2, 3]] }, block: (keyword) => (keyword === "키워드1" ? "naver_page_timeout" : null) };
  const pc = machine(db, world);
  await poll(clock, 9 * 60, pc);
  assert.equal(pc.opened.length, 2, "2시간 뒤 한 번 더 하고 그날은 끝");
  assert.equal((await lane(db)).light_halt_reason, null);
  clock.set("2027-01-06 08:00");
  await poll(clock, 4 * 60, pc);
  assert.equal((await tracker(db, 2)).last_error, null);
  assert.ok((await tracker(db, 2)).last_checked_at.getTime() >= kst("2027-01-06 08:00"));
  assert.equal((await lane(db)).light_halt_reason, null);
  // 잠그는 오류가 그 검색어에서만 나는 경우: 다음 날 아침으로 미뤄진다.
  await db.exec("update public.naver_shopping_worker_coordination set light_pause_until = null");
  await db.query("update public.naver_rank_trackers set next_check_at = now() where id = $1", [uuid(1)]);
  world.block = (keyword) => (keyword === "키워드1" ? "naver_next_data_missing" : null);
  await poll(clock, 12, pc);
  assert.equal((await lane(db)).light_halt_reason, "unreadable_page");
  assert.equal((await tracker(db, 1)).next_check_at.getTime(), kst("2027-01-07 08:00"));
  // 다음 날 아침에는 잘 재던 것을 모두 잰 뒤에야 그 검색어 차례가 온다.
  for (let n = 3; n <= 6; n += 1) { world.rank[`키워드${n}`] = [[n, 3]]; await add(db, n, { rank: 3 }); }
  clock.set("2027-01-07 07:59");
  await db.exec("update public.naver_shopping_worker_coordination set light_halt_reason = null, light_halted_at = null, circuit_state = 'closed', circuit_reason = null");
  const before = pc.opened.length;
  await poll(clock, 90, pc);
  assert.deepEqual(pc.opened.slice(before).map((one) => one.keyword).sort(), ["키워드1", "키워드2", "키워드3", "키워드4", "키워드5", "키워드6"]);
  assert.equal(pc.opened.at(-1).keyword, "키워드1");
  assert.equal((await lane(db)).light_halt_reason, "unreadable_page");
  // 같은 검색어의 다른 상품이 있어도 그 검색어는 맨 뒤다(한 번 열어 함께 재므로).
  await add(db, 9, { keyword: "키워드1", rank: 3 });
  clock.set("2027-01-08 07:59");
  await db.exec("update public.naver_shopping_worker_coordination set light_halt_reason = null, light_halted_at = null, circuit_state = 'closed', circuit_reason = null");
  const again = pc.opened.length;
  await poll(clock, 90, pc);
  assert.equal(pc.opened.length - again, 6);
  assert.equal(pc.opened.at(-1).keyword, "키워드1");
  // 멈추게 한 추적을 멈춰 두고 같은 검색어를 새로 등록해도 앞으로 오지 않는다.
  await db.exec("update public.naver_rank_trackers set status = 'paused' where sort_order in (1, 9)");
  await add(db, 12, { keyword: "키워드1", rank: null, last: null, next: "2027-01-08T00:00:00Z" });
  await db.exec("update public.naver_shopping_worker_coordination set light_halt_reason = null, light_halted_at = null, circuit_state = 'closed', circuit_reason = null");
  await db.exec("update public.naver_rank_trackers set next_check_at = '2027-01-08T00:00:00Z' where sort_order = 2");
  clock.go(15 * MINUTE);
  const fresh = await call(db, "mi_begin_naver_shopping_light_run", { ...LIGHT_BEGIN_POLICY, p_worker_id: PRIMARY, p_worker_role: "primary", p_lane_token: crypto.randomUUID(), p_run_id: crypto.randomUUID(), p_run_trigger: "rank-remote", p_runtime_version: runtimeVersion, p_runtime_fingerprint: runtimeFingerprint });
  assert.equal(fresh.keyword, "키워드2");
  await db.exec("update public.naver_rank_trackers set next_check_at = '2027-01-08T23:00:00Z' where sort_order = 2");
  await db.exec("update public.naver_rank_trackers set status = 'active' where sort_order in (1, 9)");
  await db.exec("update public.naver_rank_trackers set status = 'paused' where sort_order = 12");
  // 그 뒤에 한 번이라도 잘 쟀으면, 다른 까닭으로 실패해도 원래 순서로 돌아온다.
  await db.query("update public.naver_rank_trackers set last_checked_at = now() + interval '1 minute', last_error = 'provider_row_invalid', next_check_at = '2027-01-08T22:00:00Z' where keyword = '키워드1' and $1::uuid is not null", [uuid(1)]);
  clock.set("2027-01-09 08:00");
  await db.exec("update public.naver_shopping_worker_coordination set light_halt_reason = null, light_halted_at = null, circuit_state = 'closed', circuit_reason = null");
  const next = pc.opened.length;
  await poll(clock, 1, pc);
  assert.equal(pc.opened[next].keyword, "키워드1");
});

test("사람이 누른 [정지]와 하다 만 시험 1건은, 그 사이 기기가 끊겼다 돌아와도 저절로 풀리지 않는다", async (t) => {
  for (const probing of [false, true]) {
    const db = await database();
    const clock = clockAt(t, "2027-01-05 08:00");
    await add(db, 1, { ...probeTarget, product: probeTarget.productId, rank: 3 });
    for (let n = 2; n <= 4; n += 1) await add(db, n, { rank: 3 });
    const opened = [];
    const pc = machine(db, { rank: {}, block: () => "naver_page_timeout" }, { opened });
    const mac = machine(db, { rank: {} }, { id: STANDBY, role: "standby", opened });
    if (probing) {
      await call(db, "mi_stop_naver_shopping_worker", { p_reason: "manual_stop" });
      assert.equal((await call(db, "mi_request_naver_shopping_worker_probe", { p_tracker_id: uuid(1) })).accepted, true);
    }
    pc.net = (action) => (action === "light-fail" ? "down" : "ok");
    await pc.run();
    assert.equal(opened.length, 1);
    await pc.note.write({ ...(await pc.note.read()), errorCode: "light_run_interrupted" });
    if (!probing) await call(db, "mi_stop_naver_shopping_worker", { p_reason: "manual_stop" });
    await poll(clock, 45, mac);
    assert.equal((await lane(db)).light_halt_reason, "device_lost");
    pc.net = () => "ok";
    await poll(clock, 5 * 60, pc, mac);
    const state = await lane(db);
    assert.deepEqual([state.circuit_state, state.circuit_reason, state.light_halt_reason], ["open", probing ? "light_probe_failed" : "manual_stop", null], `${probing}`);
    assert.equal(opened.length, 1);
    t.mock.timers.reset();
  }
});

test("기기가 끊긴 사이 다른 기기로 한 시험 1건이 실패했으면, 끊긴 기기가 돌아와도 저절로 풀리지 않는다", async (t) => {
  const db = await database();
  const clock = clockAt(t, "2027-01-05 08:00");
  await add(db, 1, { ...probeTarget, product: probeTarget.productId, rank: 3 });
  for (let n = 2; n <= 4; n += 1) await add(db, n, { rank: 3 });
  const opened = [];
  const pc = machine(db, { rank: {}, block: () => "provider_row_invalid" }, { opened });
  pc.net = (action) => (action === "light-fail" ? "down" : "ok");
  await pc.run();
  const mac = machine(db, { rank: {}, block: () => "naver_next_data_rank_drift" }, { id: STANDBY, role: "standby", opened });
  await poll(clock, 40, mac);
  assert.equal((await lane(db)).light_halt_reason, "device_lost");
  assert.equal((await call(db, "mi_request_naver_shopping_worker_probe", { p_tracker_id: uuid(1) })).accepted, true);
  await poll(clock, 1, mac);
  assert.equal(opened.length, 2);
  assert.equal((await lane(db)).circuit_reason, "light_probe_failed");
  pc.net = () => "ok";
  await poll(clock, 5 * 60, pc, mac);
  assert.deepEqual([(await lane(db)).circuit_state, (await lane(db)).circuit_reason, opened.length], ["open", "light_probe_failed", 2]);
});

test("끊겼다 돌아온 기기가 다른 기기보다 먼저 연락해도 3시간 쉰다", async (t) => {
  const db = await database();
  const clock = clockAt(t, "2027-01-05 08:00");
  for (let n = 1; n <= 3; n += 1) await add(db, n, { rank: 3 });
  const pc = machine(db, { rank: {}, block: () => "provider_row_invalid" });
  pc.net = (action) => (action === "light-fail" ? "down" : "ok");
  await pc.run();
  clock.go(21 * MINUTE);
  pc.net = () => "ok";
  const back = Date.now();
  await poll(clock, 175, pc);
  assert.equal(pc.opened.length, 1);
  assert.ok((await lane(db)).light_pause_until.getTime() >= back + 3 * HOUR);
});

test("다른 까닭으로 닫은 묶음에서 뒤늦게 보안 확인이 알려지면 그때라도 잠근다. 되풀이된 보고는 한 번만", async (t) => {
  const db = await database();
  const clock = clockAt(t, "2027-01-05 08:00");
  for (let n = 1; n <= 3; n += 1) await add(db, n, { rank: 3 });
  const pc = machine(db, { rank: {}, block: () => "naver_page_timeout" });
  await pc.run();
  const [run] = await runs(db);
  assert.equal(run.state, "failed");
  const late = { p_worker_id: PRIMARY, p_lane_token: run.lane_token, p_run_id: run.run_id, p_error_code: "naver_verification_required", p_class: "halt", p_halt_reason: "security_block" };
  clock.go(5 * MINUTE);
  // 그 사이 기기 이름이 바뀌었어도 그 묶음의 허락표가 맞으면 받는다.
  assert.equal((await call(db, "mi_fail_naver_shopping_light_run", { ...late, p_worker_id: "renamed-desktop" })).halted, true);
  assert.equal((await lane(db)).light_halt_reason, "security_block");
  await db.exec("update public.naver_shopping_worker_coordination set light_halt_reason = null, light_halted_at = null, circuit_state = 'closed', circuit_reason = null");
  assert.equal((await call(db, "mi_fail_naver_shopping_light_run", late)).halted, false);
});

test("쪽 사이에 쉬는 동안 멈춤을 누르면 다음 쪽을 열지 않는다. 그 추적을 탓하지도 않는다", async (t) => {
  const db = await database();
  clockAt(t, "2027-01-05 08:00");
  await add(db, 1, { rank: 150 });
  const pc = machine(db, { rank: { 키워드1: [[1, 150]] } });
  let rested = 0;
  pc.pause = async () => { if ((rested += 1) === 2) await call(db, "mi_stop_naver_shopping_worker", { p_reason: "manual_stop" }); };
  await pc.run();
  assert.deepEqual(pc.opened.map((one) => one.page), [1, 2]);
  const row = await tracker(db, 1);
  assert.deepEqual([row.current_rank, row.last_error, row.retry_count, row.processing_started_at], [150, null, 0, null]);
  assert.deepEqual((await runs(db)).map((run) => [run.state, run.opened_pages, run.error_code]), [["failed", 2, "light_page_denied:halted"]]);
  assert.equal((await lane(db)).light_halt_reason, null);
});

test("네이버 쪽을 읽지 못하면 처음엔 모두 3시간 쉬고, 이어서 또 그러면 잠근다", async (t) => {
  for (const code of ["naver_page_timeout", "naver_page_script_failed", "naver_page_script_timeout", "naver_next_data_invalid_json", "naver_next_data_schema_drift:compositelist", "naver_page_navigation_failed", "naver_page_read_state_unstable", "native_host_response_timeout", "provider_deadline_exceeded"]) {
    const db = await database();
    const clock = clockAt(t, "2027-01-05 08:00");
    for (let n = 1; n <= 5; n += 1) await add(db, n, { rank: 3 });
    const pc = machine(db, { rank: {}, block: () => code });
    await poll(clock, 175, pc);
    assert.equal(pc.opened.length, 1, code);
    await poll(clock, 10, pc);
    assert.equal(pc.opened.length, 2, code);
    clock.go(30 * HOUR);
    await poll(clock, 12, pc);
    assert.equal(pc.opened.length, 2, code);
    assert.equal((await lane(db)).light_halt_reason, "unreadable_page", code);
    assert.deepEqual([(await tracker(db, 1)).light_halted_at, (await tracker(db, 2)).light_halted_at].map(Boolean), [false, true], "두 번째가 전체를 멈추게 한 것이다");
    t.mock.timers.reset();
  }
});

test("다른 검색어는 잘 읽히는데 한 검색어만 늘 안 읽히면, 처음 한 번만 모두 쉬고 그 뒤로는 그것만 미룬다", async (t) => {
  const db = await database();
  const clock = clockAt(t, "2027-01-05 08:00");
  for (let n = 1; n <= 8; n += 1) await add(db, n, { rank: 3 });
  const world = { rank: Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8].map((n) => [`키워드${n}`, [[n, 3]]])), block: (keyword) => (keyword === "키워드1" ? "naver_next_data_schema_drift" : null) };
  const pc = machine(db, world);
  for (let i = 0; i < 3 * 24 * 6; i += 1) { await pc.run(); clock.go(10 * MINUTE); }
  assert.equal((await lane(db)).light_halt_reason, null);
  assert.equal((await tracker(db, 1)).current_rank, 3);
  for (let n = 2; n <= 8; n += 1) assert.equal((await rows(db, "select count(*)::int as n from public.naver_rank_snapshots where tracker_id = $1", [uuid(n)]))[0].n, 3, `키워드${n}`);
  assert.ok(pc.opened.filter((one) => one.keyword === "키워드1").length <= 6, "하루 두 번까지만");
});

test("자료가 어긋나 실패하면 2시간 뒤 한 번만 다시 하고, 이어서 세 번이면 모두 2시간 쉰다", async (t) => {
  const db = await database();
  const clock = clockAt(t, "2027-01-05 08:00");
  for (let n = 1; n <= 6; n += 1) await add(db, n, { rank: 3 });
  const pc = machine(db, { rank: {}, block: () => "naver_next_data_rank_drift" });
  await poll(clock, 60, pc);
  assert.equal(pc.opened.length, 3);
  const row = await tracker(db, 1);
  assert.deepEqual([row.current_rank, row.retry_count, row.last_error], [3, 1, "naver_next_data_rank_drift"]);
  assert.ok(Math.abs(row.next_check_at.getTime() - kst("2027-01-05 10:00")) < 2 * MINUTE);
  await poll(clock, 75, pc);
  assert.equal(pc.opened.length, 3);
  assert.equal((await lane(db)).light_halt_reason, null);
});

test("답이 오다 끊겨도 두 번 열거나 두 번 저장하지 않는다", async (t) => {
  const db = await database();
  const clock = clockAt(t, "2027-01-05 08:00");
  await add(db, 1, { rank: 60 });
  const pc = machine(db, { rank: { 키워드1: [[1, 60]] } });
  const lost = new Set();
  pc.net = (action) => { const key = `${action}:${pc.opened.length}`; if (lost.has(key)) return "ok"; lost.add(key); return "lost"; };
  const answer = await pc.run();
  assert.equal(answer.submitted, 1, pc.logs.join("\n"));
  assert.deepEqual(pc.opened.map((one) => one.page), [1, 2]);
  assert.equal(await shots(db), 1);
  const [run] = await runs(db);
  assert.deepEqual([run.state, run.opened_pages, run.committed_count], ["done", 2, 1]);
  assert.equal((await tracker(db, 1)).check_count, 1);
  assert.equal(await pc.note.read(), null);
  await poll(clock, 15, pc);
  assert.equal(pc.opened.length, 2);
});

test("서버가 답하지 않으면 열지 않는다", async (t) => {
  const db = await database();
  clockAt(t, "2027-01-05 08:00");
  await add(db, 1, { rank: 60 });
  const pc = machine(db, { rank: { 키워드1: [[1, 60]] } });
  pc.net = (action) => (action === "light-open" ? "down" : "ok");
  await pc.run();
  assert.equal(pc.opened.length, 0);
  assert.equal((await runs(db))[0].opened_pages, 0);
  // 네이버를 못 읽은 것이 아니므로 모두 쉬게 하지 않는다.
  assert.deepEqual([(await runs(db))[0].error_code, (await lane(db)).light_unreadable_streak, (await lane(db)).light_pause_until], ["local_worker_server_unreachable", 0, null]);
});

test("같은 검색어의 여러 상품은 한 번 열어 함께 재고, 저마다 볼 만큼 본다", async (t) => {
  const db = await database();
  const clock = clockAt(t, "2027-01-05 08:00");
  const recent = "2027-01-04T00:00:00Z";
  // 순위 밖 상품이 먼저여도 4위였던 상품을 위해 200위까지 이어서 본다. 같은 쪽을 다시 열지 않는다.
  await add(db, 1, { keyword: "캠핑 의자", rank: null, deep: recent, last: "2026-11-01T00:00:00Z" });
  await add(db, 2, { keyword: "캠핑의자", rank: 4 });
  await add(db, 3, { keyword: "물병", rank: 5 });
  await add(db, 4, { keyword: "물병", rank: 5 });
  await add(db, 5, { keyword: "수건", rank: null, deep: recent });
  await add(db, 6, { keyword: "수건", rank: 3 });
  const pc = machine(db, { rank: { "캠핑 의자": [[2, 170]], 물병: [[3, 5], [4, 70]], 수건: [[6, 3]] } });
  await poll(clock, 40, pc);
  assert.deepEqual(["캠핑 의자", "물병", "수건"].map((keyword) => pc.opened.filter((one) => one.keyword === keyword).map((one) => one.page)), [[1, 2, 3, 4, 5], [1, 2], [1, 2]]);
  assert.deepEqual([(await tracker(db, 1)).current_rank, (await tracker(db, 2)).current_rank, (await tracker(db, 3)).current_rank, (await tracker(db, 4)).current_rank], [null, 170, 5, 70]);
  assert.equal((await tracker(db, 1)).last_message, "200위까지 확인했지만 대상 상품을 찾지 못했습니다.", "함께 더 봤으면 본 만큼 적는다");
  assert.equal((await tracker(db, 5)).last_message, "80위까지 확인했지만 대상 상품을 찾지 못했습니다.");
  assert.equal((await runs(db)).length, 3);
});

test("깊이가 다른 상품을 함께 재다 상품이 더 없어도, 찾은 것은 저장하고 못 찾은 것은 센 만큼만 말한다", async (t) => {
  const db = await database();
  const clock = clockAt(t, "2027-01-05 08:00");
  await add(db, 1, { keyword: "우산", rank: null, deep: "2027-01-04T00:00:00Z" });
  await add(db, 2, { keyword: "우산", rank: 20 });
  const pc = machine(db, { rank: { 우산: [[2, 170]] }, total: { 우산: 170 } });
  await poll(clock, 2, pc);
  assert.deepEqual([(await tracker(db, 1)).current_rank, (await tracker(db, 2)).current_rank], [null, 170]);
  assert.equal((await tracker(db, 1)).last_message, "이 검색어에 나온 상품 170개를 모두 확인했지만 대상 상품을 찾지 못했습니다.");
  assert.equal((await runs(db))[0].state, "done");
});

test("상품이 더 없다고 적는 것은 네이버가 알려 준 전체 수와 맞을 때뿐이다", async (t) => {
  const db = await database();
  const clock = clockAt(t, "2027-01-05 08:00");
  for (let n = 1; n <= 5; n += 1) await add(db, n, { rank: 4 });
  const pc = machine(db, { rank: {}, total: { 키워드1: 23, 키워드2: 5000, 키워드3: 0, 키워드4: 80, 키워드5: 56 }, shown: { 키워드2: 55, 키워드5: 55 } });
  await poll(clock, 55, pc);
  assert.equal((await tracker(db, 1)).last_message, "이 검색어에 나온 상품 23개를 모두 확인했지만 대상 상품을 찾지 못했습니다.");
  assert.equal((await tracker(db, 1)).current_rank, null);
  for (const n of [2, 3, 5]) { const row = await tracker(db, n); assert.equal(row.current_rank, 4, `${n}`); assert.ok(row.last_error, `${n}`); }
  assert.equal(pc.opened.filter((one) => one.keyword === "키워드4").length, 2, "80개뿐이면 세 번째 쪽을 열지 않는다");
  assert.equal((await tracker(db, 4)).last_message, "이 검색어에 나온 상품 80개를 모두 확인했지만 대상 상품을 찾지 못했습니다.");
});

test("쪽 경계에서 상품이 되풀이돼 정한 수를 못 채우면 한 쪽을 더 보고 나서 순위 밖이라고 적는다", async (t) => {
  const db = await database();
  const clock = clockAt(t, "2027-01-05 08:00");
  await add(db, 1, { rank: null, deep: "2027-01-04T00:00:00Z" });
  await add(db, 2, { rank: 90 });
  await add(db, 3, { rank: 40 });
  await db.exec("update public.naver_rank_trackers set last_error = 'naver_next_data_rank_drift', retry_count = 1 where sort_order = 3");
  const pc = machine(db, { rank: { 키워드2: [[2, 90]] }, seam: ["키워드1", "키워드2", "키워드3"] });
  await poll(clock, 25, pc);
  const [shot] = await rows(db, "select * from public.naver_rank_snapshots where tracker_id = $1", [uuid(1)]);
  assert.deepEqual([shot.checked_count, shot.message, (await tracker(db, 1)).last_error], [118, "80위까지 확인했지만 대상 상품을 찾지 못했습니다.", null]);
  assert.deepEqual(pc.opened.filter((one) => one.keyword === "키워드1").map((one) => one.page), [1, 2, 3], "두 쪽에서 79개뿐이었으므로 한 쪽을 더 본다");
  assert.equal((await tracker(db, 2)).current_rank, 88, "되풀이된 자리는 빼고 센다");
  // 어제 40위였던 상품이 되풀이 때문에 안 보였을 수 있다: 바로 순위 밖이라 하지 않고 2시간 뒤 한 번 더 본다. 그 전에 다른 까닭으로 실패한 적이 있어도 같다.
  let doubt = await tracker(db, 3);
  assert.deepEqual([doubt.current_rank, doubt.retry_count, doubt.last_error], [40, 2, "provider_light_miss_doubtful"]);
  assert.ok(doubt.next_check_at.getTime() < kst("2027-01-05 12:00"), "앞서 다른 까닭으로 한 번 실패했어도 그날 다시 본다");
  await poll(clock, 130, pc);
  doubt = await tracker(db, 3);
  assert.deepEqual([doubt.current_rank, doubt.retry_count, doubt.last_message], [null, 0, "200위까지 확인했지만 대상 상품을 찾지 못했습니다."]);
});

test("같은 검색어의 한 상품만 의심스러우면 나머지는 바로 저장하고, 그 상품만 다시 본다. 의심은 상품마다 따로 센다", async (t) => {
  const db = await database();
  const clock = clockAt(t, "2027-01-05 08:00");
  await add(db, 1, { keyword: "우산", rank: 40 });
  await add(db, 2, { keyword: "우산", rank: 12 });
  const world = { rank: { 우산: [[2, 15]] }, seam: ["우산"] };
  const pc = machine(db, world);
  await poll(clock, 1, pc);
  assert.deepEqual([(await tracker(db, 1)).current_rank, (await tracker(db, 1)).last_error, (await tracker(db, 2)).current_rank, (await tracker(db, 2)).last_error], [40, "provider_light_miss_doubtful", 15, null]);
  assert.equal((await runs(db))[0].committed_count, 1);
  assert.equal(await shots(db), 1, "의심스러운 것은 아무것도 적지 않는다");
  // 2시간 뒤 첫 상품만 다시 본다. 이번에도 없으면 그대로 적는다.
  await poll(clock, 130, pc);
  assert.deepEqual([(await tracker(db, 1)).current_rank, (await tracker(db, 1)).last_message], [null, "200위까지 확인했지만 대상 상품을 찾지 못했습니다."]);
  // 다음 날 둘째 상품이 처음으로 안 보이면, 첫째가 이미 다시 본 적이 있어도 둘째는 한 번 더 본다.
  world.rank = {};
  clock.set("2027-01-06 08:00");
  await poll(clock, 2, pc);
  assert.deepEqual([(await tracker(db, 2)).current_rank, (await tracker(db, 2)).last_error], [15, "provider_light_miss_doubtful"]);
});

test("하루 160쪽: 저절로는 152쪽까지만 열고, 남은 것은 다음 날 먼저 잰다. 시험 1건도 160쪽과 날짜를 넘기지 않는다", async (t) => {
  const db = await database();
  const clock = clockAt(t, "2027-01-05 08:00");
  for (let n = 1; n <= 60; n += 1) await add(db, n, { rank: 3 });
  const pc = machine(db, { rank: {} });
  while (Date.now() < kst("2027-01-05 23:59")) { await pc.run(); clock.go(5 * MINUTE); }
  assert.equal(pc.opened.length, 150);
  const waiting = await rows(db, "select id, next_check_at from public.naver_rank_trackers where last_checked_at < '2027-01-01'");
  assert.equal(waiting.length, 30);
  for (const row of waiting) assert.equal(row.next_check_at.getTime(), kst("2027-01-06 08:00"), "기다리는 것으로 남겨 두지 않는다");
  const first = pc.opened.length;
  while (Date.now() < kst("2027-01-06 13:00")) { await pc.run(); clock.go(5 * MINUTE); }
  assert.equal((await rows(db, "select 1 from public.naver_rank_trackers where last_checked_at < '2027-01-01'")).length, 0);
  assert.ok(pc.opened.length > first);
  // 160쪽을 다 쓴 날에는 시험도 시작하지 않는다. 잠금은 그대로다.
  await db.exec(`update public.naver_shopping_light_runs set opened_pages = reserved_pages where run_day = '2027-01-06'`);
  const [{ used }] = await rows(db, "select coalesce(sum(opened_pages), 0)::int as used from public.naver_shopping_light_runs where run_day = '2027-01-06'");
  assert.ok(used > 154, `${used}`);
  const [{ id }] = await rows(db, "select id from public.naver_rank_trackers order by sort_order limit 1");
  await db.query("update public.naver_shopping_worker_coordination set light_halt_reason = 'security_block', circuit_state = 'half_open', circuit_reason = 'manual_canary', probe_tracker_id = $1", [id]);
  const before = pc.opened.length;
  await poll(clock, 3, pc);
  assert.equal(pc.opened.length, before);
  let state = await lane(db);
  assert.deepEqual([state.circuit_state, state.light_halt_reason], ["open", "security_block"]);
  // 밤 11시 40분 뒤에 누른 시험은 자정이 지나야 시작한다. 그래도 자정을 넘긴 묶음은 더 열지 못한다.
  clock.set("2027-01-07 23:59");
  await db.query("update public.naver_shopping_worker_coordination set circuit_state = 'half_open', circuit_reason = 'manual_canary', probe_tracker_id = $1", [id]);
  const lane2 = { p_worker_id: PRIMARY, p_lane_token: crypto.randomUUID(), p_run_id: crypto.randomUUID() };
  const begin = () => call(db, "mi_begin_naver_shopping_light_run", { ...LIGHT_BEGIN_POLICY, ...lane2, p_worker_role: "primary", p_run_trigger: "rank-remote", p_runtime_version: runtimeVersion, p_runtime_fingerprint: runtimeFingerprint });
  let job = await begin();
  assert.deepEqual([job.status, job.reason, (await lane(db)).circuit_state], ["idle", "off_hours", "half_open"]);
  clock.go(2 * MINUTE);
  job = await begin();
  assert.deepEqual([job.status, job.kind, (await runs(db)).at(-1).run_day.toISOString().slice(0, 10)], ["claimed", "probe", "2027-01-08"]);
  await db.query("update public.naver_shopping_light_runs set run_day = '2027-01-07' where run_id = $1", [lane2.p_run_id]);
  assert.deepEqual(await call(db, "mi_open_naver_shopping_light_page", { ...lane2, p_page: 1, p_open_token: crypto.randomUUID() }), { allowed: false, reason: "day_changed" });
  await call(db, "mi_fail_naver_shopping_light_run", { ...lane2, p_error_code: "light_page_denied:day_changed", p_class: "release" });
  state = await lane(db);
  assert.deepEqual([state.circuit_state, state.light_halt_reason], ["open", "security_block"]);
});

test("남은 쪽에 안 들어가는 깊은 것은 얕게라도 보고, 그것도 안 되면 들어가는 다음 것을 준다", async (t) => {
  const db = await database();
  clockAt(t, "2027-01-05 08:00");
  await add(db, 1, { rank: 3, requested: "2027-01-04T22:00:00Z", next: "2027-02-01T00:00:00Z" });
  await add(db, 2, { rank: 3 });
  await add(db, 3, { rank: null, next: "2027-01-04T23:30:00Z", last: "2026-12-20T00:00:00Z" });
  await db.exec("update public.naver_rank_trackers set next_check_at = '2027-01-04T22:59:00Z' where sort_order = 3");
  const begin = (cap) => call(db, "mi_begin_naver_shopping_light_run", { ...LIGHT_BEGIN_POLICY, p_page_cap: cap, p_worker_id: PRIMARY, p_worker_role: "primary", p_lane_token: crypto.randomUUID(), p_run_id: crypto.randomUUID(), p_run_trigger: "rank-remote", p_runtime_version: runtimeVersion, p_runtime_fingerprint: runtimeFingerprint });
  const small = await begin(12); // 저절로 여는 몫 4쪽(8쪽은 시험 몫)
  assert.deepEqual([small.status, small.kind, small.keyword, small.depth], ["claimed", "due", "키워드3", 80]);
});

test("[300위까지 보기]: 먼저, 300위까지, 하루 열 번까지. 새로 넣은 추적은 그 열 번을 쓰지 않는다", async (t) => {
  const db = await database();
  const clock = clockAt(t, "2027-01-05 10:00");
  for (let n = 1; n <= 12; n += 1) await add(db, n, { rank: 90, last: "2027-01-04T23:00:00Z", next: "2027-01-05T23:00:00Z" });
  await add(db, 20, { rank: null, last: null, next: "2027-01-05T00:00:00Z" });
  const ask = (n) => call(db, "mi_request_naver_shopping_light_check", { p_tracker_id: uuid(n) });
  assert.deepEqual(await Promise.all([1, 2, 3, 4, 5, 6, 7, 8, 9].map(ask)), Array(9).fill("queued"));
  assert.deepEqual((await Promise.all([ask(10), ask(11)])).sort(), ["limit", "queued"], "동시에 눌러도 열 번까지");
  assert.equal(await ask(1), "already");
  let during = null;
  const pc = machine(db, { rank: Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`키워드${i + 1}`, [[i + 1, 210]]])) });
  pc.pause = async () => { during ??= await ask(1); };
  await poll(clock, 1, pc);
  assert.equal(during, "already", "재는 중에 다시 눌러도 같은 부탁이다");
  assert.equal(pc.opened[0].keyword, "키워드1");
  assert.equal((await tracker(db, 1)).current_rank, 210);
  assert.equal(await ask(1), "recent");
  await poll(clock, 110, pc);
  const ledger = await runs(db);
  assert.equal(ledger.filter((run) => run.kind === "request").length, 10);
  assert.deepEqual(ledger.filter((run) => run.kind === "first").map((run) => [run.keyword, run.depth]), [["키워드20", 300]]);
  clock.go(2 * HOUR);
  assert.equal(await ask(12), "limit");
  await db.query("update public.naver_rank_trackers set status = 'paused' where id = $1", [uuid(12)]);
  assert.equal(await ask(12), "paused");
});

test("[300위까지 보기]: 재는 사이에 누른 것도 그 결과로 답하고, 되풀이가 섞여 다시 볼 때도 300위까지 본다", async (t) => {
  const db = await database();
  const clock = clockAt(t, "2027-01-05 10:00");
  // 같은 검색어의 두 상품: 하나는 200위까지, 하나는 300위까지. 재는 사이에 앞의 것도 300위까지 보기를 누른다.
  await add(db, 1, { keyword: "우산", rank: 30 });
  await add(db, 2, { keyword: "우산", rank: null, last: null });
  const ask = (n) => call(db, "mi_request_naver_shopping_light_check", { p_tracker_id: uuid(n) });
  const pc = machine(db, { rank: {} });
  let during = null;
  pc.pause = async () => { during ??= await ask(1); };
  await poll(clock, 1, pc);
  assert.equal(during, "queued");
  assert.equal(pc.opened.length, 8);
  assert.equal((await tracker(db, 1)).light_requested_at, null, "300위까지 함께 봤으므로 또 재지 않는다");
  await poll(clock, 30, pc);
  assert.equal(pc.opened.length, 8);
  // 241위였던 것을 300위까지 보라고 했는데 쪽 경계의 되풀이 때문에 안 보였다: 2시간 뒤에도 300위까지 본다.
  await add(db, 3, { rank: 241, last: "2027-01-04T23:00:00Z", next: "2027-01-05T23:00:00Z" });
  const other = machine(db, { rank: {}, seam: ["키워드3"], total: { 키워드3: 290 } });
  assert.equal(await ask(3), "queued");
  await poll(clock, 1, other);
  let doubt = await tracker(db, 3);
  assert.deepEqual([doubt.current_rank, doubt.last_error, doubt.light_recheck_depth, doubt.light_requested_at], [241, "provider_light_miss_doubtful", 300, null]);
  // 다시 볼 차례에: 같은 검색어의 새 부탁이 끼어들고 쪽이 모자라도 80위까지로 얕아지지 않는다. 오늘 안 들어가면 내일 본다.
  await add(db, 4, { keyword: "키워드3", rank: 100, last: "2027-01-04T23:00:00Z", next: "2027-01-05T23:00:00Z" });
  await db.query("update public.naver_rank_trackers set light_requested_at = now() where id = $1", [uuid(4)]);
  clock.go(125 * MINUTE);
  const [{ used }] = await rows(db, "select sum(opened_pages)::int as used from public.naver_shopping_light_runs");
  const begin = (more = {}) => call(db, "mi_begin_naver_shopping_light_run", { ...LIGHT_BEGIN_POLICY, p_worker_id: PRIMARY, p_worker_role: "primary", p_lane_token: crypto.randomUUID(), p_run_id: crypto.randomUUID(), p_run_trigger: "rank-remote", p_runtime_version: runtimeVersion, p_runtime_fingerprint: runtimeFingerprint, ...more });
  const tight = await begin({ p_page_cap: used + 8 + 5 });
  assert.deepEqual([tight.status, tight.reason], ["idle", "budget"]);
  doubt = await tracker(db, 3);
  assert.deepEqual([doubt.next_check_at.getTime(), doubt.light_recheck_depth], [kst("2027-01-06 08:00"), 300]);
  // 처음 누른 부탁도 시작하자는 답이 끊겨 한 쪽도 못 열었으면 되살아난다. 멈춰 둔 사이 남은 부탁은 몫을 다 쓴 날이면 다음 날로 미룬다.
  await add(db, 6, { rank: 150, last: "2027-01-04T23:00:00Z", next: "2027-02-01T00:00:00Z", requested: new Date().toISOString() });
  await add(db, 7, { keyword: "키워드6", rank: null, last: null, next: "2027-01-01T00:00:00Z" }); // 함께 잡힌 새 추적은 부탁한 것이 아니다
  assert.deepEqual([(await begin()).kind, (await tracker(db, 6)).light_requested_at], ["request", null]);
  clock.go(21 * MINUTE);
  assert.equal((await begin({ p_page_cap: used + 8 })).status, "idle");
  assert.ok((await tracker(db, 6)).light_requested_at);
  assert.equal((await tracker(db, 7)).light_requested_at, null);
  await db.query("update public.naver_rank_trackers set status = 'paused' where id = $1", [uuid(7)]);
  await db.query("update public.naver_rank_trackers set light_requested_at = now() where id = $1", [uuid(6)]);
  await begin({ p_request_cap: 0 });
  assert.equal((await tracker(db, 6)).light_requested_at.getTime(), kst("2027-01-06 08:00"));
  await db.query("update public.naver_rank_trackers set status = 'paused' where id = $1", [uuid(6)]);
  // 시작하자는 답이 끊겨 한 쪽도 못 열고 거둬도, 부탁 열 번을 다 쓴 날이어도 깊이는 그대로다.
  clock.set("2027-01-06 08:00");
  const lost = await begin({ p_request_cap: 0 });
  assert.deepEqual([lost.status, lost.kind, lost.depth], ["claimed", "due", 300]);
  clock.go(21 * MINUTE);
  await poll(clock, 1, other);
  const last = (await runs(db)).filter((run) => run.keyword === "키워드3").at(-1);
  assert.deepEqual([last.depth, last.state, last.members.find((one) => one.trackerId === uuid(3)).recheck], [300, "done", true]);
  doubt = await tracker(db, 3);
  assert.deepEqual([doubt.current_rank, doubt.light_recheck_depth, doubt.last_error], [null, null, null], "두 번째에는 결론을 낸다");
});

test("재는 사이에 지워지거나 멈춘 추적은 빼고 나머지만 저장한다", async (t) => {
  const db = await database();
  clockAt(t, "2027-01-05 08:00");
  for (let n = 1; n <= 3; n += 1) await add(db, n, { keyword: "물병", rank: 50 });
  const pc = machine(db, { rank: { 물병: [[1, 50], [2, 51], [3, 52]] } });
  pc.pause = async () => { await db.query("delete from public.naver_rank_trackers where id = $1", [uuid(1)]); await db.query("update public.naver_rank_trackers set status = 'paused' where id = $1", [uuid(2)]); };
  assert.equal((await pc.run()).submitted, 1, pc.logs.join("\n"));
  assert.equal(await shots(db), 1);
  assert.equal((await tracker(db, 3)).current_rank, 52);
  assert.equal((await runs(db))[0].committed_count, 1);
});

test("[테스트 1건 검증]: 실패하면 하루가 지나도 그대로 멈춰 있고, 성공해야만 풀린다", async (t) => {
  const db = await database();
  const clock = clockAt(t, "2027-01-05 02:00");
  await add(db, 1, { ...probeTarget, product: probeTarget.productId, rank: 3 });
  for (let n = 2; n <= 4; n += 1) await add(db, n, { rank: 3 });
  await db.exec("update public.naver_shopping_worker_coordination set circuit_state = 'open', circuit_reason = 'probe_security_block', circuit_opened_at = now()");
  await migrateAgain();
  assert.equal((await lane(db)).light_halt_reason, "security_block", "지금 멈춰 있는 상태가 배포하면서 잠금으로 넘어온다");
  let code = "naver_page_timeout";
  const pc = machine(db, { rank: { [probeTarget.keyword]: [[probeTarget.productId, 3]], 키워드2: [[2, 3]], 키워드3: [[3, 3]], 키워드4: [[4, 3]] }, block: () => code });
  await poll(clock, 3, pc);
  assert.equal(pc.opened.length, 0);
  assert.equal((await call(db, "mi_request_naver_shopping_worker_probe", { p_tracker_id: uuid(1) })).accepted, true);
  await poll(clock, 3, pc);
  assert.equal(pc.opened.length, 1, "밤이어도 총관리자가 누른 한 건은 바로 잰다");
  let state = await lane(db);
  assert.deepEqual([state.circuit_state, state.circuit_reason, state.light_halt_reason], ["open", "security_block", "security_block"]);
  code = null;
  for (let i = 0; i < 24 * 6; i += 1) { clock.go(10 * MINUTE); await pc.run(); }
  assert.equal(pc.opened.length, 1, "하루가 지나도 스스로 다시 열지 않는다");
  assert.equal((await call(db, "mi_request_naver_shopping_worker_probe", { p_tracker_id: uuid(1) })).accepted, true);
  await poll(clock, 1, pc);
  assert.deepEqual(pc.opened.map((one) => one.keyword), [probeTarget.keyword, probeTarget.keyword]);
  state = await lane(db);
  assert.deepEqual([state.circuit_state, state.circuit_reason, state.light_halt_reason, state.light_pause_until, state.probe_tracker_id], ["closed", null, null, null, null]);
  clock.set("2027-01-06 08:00");
  await poll(clock, 40, pc);
  assert.equal(pc.opened.length, 6, "아침이 되면 넷을 다시 잰다");
});

test("배포 순서 그대로: 보안 확인으로 멈춘 지금 상태에서 두 파일을 차례로 실행해도 멈춤은 그대로다", async (t) => {
  const db = await database();
  clockAt(t, "2027-01-05 02:00");
  await add(db, 1, { rank: 3 });
  const live = (extra) => db.query(`update public.naver_shopping_worker_coordination set circuit_state = 'open', circuit_reason = 'probe_security_block', circuit_opened_at = now(),
    cooldown_until = now() - interval '3 hours', last_block_code = 'naver_verification_required', probe_tracker_id = $1, light_halt_reason = null, light_halted_at = null,
    runtime_version = $2, runtime_fingerprint = $3, cadence_mode = 'baseline', cadence_minutes = 10${extra || ""}`, [uuid(1), priorRuntime.version, priorRuntime.fingerprint]);
  await live();
  // 잠금이 없는 열린 회로는 '쉬는 중'으로 보지 않는다.
  await assert.rejects(migrateRuntime(), /requires_idle_control_plane/u);
  await migrateAgain();
  const before = await lane(db);
  assert.equal(before.light_halt_reason, "security_block");
  await migrateRuntime();
  const after = await lane(db);
  assert.deepEqual([after.circuit_state, after.circuit_reason, after.light_halt_reason, after.probe_tracker_id, after.runtime_version], ["open", before.circuit_reason, "security_block", before.probe_tracker_id, null]);
  assert.equal((await tracker(db, 1)).current_rank, 3);
  // 되돌리면 앞 판의 이름표로 돌아가고, 돌고 있었더라도 언제나 멈춘 채로 되돌린다.
  await db.exec("update public.naver_shopping_worker_coordination set circuit_state = 'closed', circuit_reason = null, circuit_opened_at = null, light_halt_reason = null, probe_tracker_id = null, cooldown_until = null");
  await rollbackRuntime();
  const back = await lane(db);
  assert.deepEqual([back.circuit_state, back.circuit_reason, back.runtime_version], ["open", "probe_security_block", null]);
  assert.equal((await tracker(db, 1)).current_rank, 3);
  const [{ body }] = await rows(db, "select pg_get_functiondef('public.mi_report_naver_shopping_worker_progress'::regproc) as body");
  assert.ok(body.includes(priorRuntime.fingerprint));
  // 되돌린 뒤 옛 기기가 한 번도 붙지 않았어도(값이 비어 있어도) 다시 배포할 수 있다. 멈춤은 그대로다.
  await migrateAgain();
  await migrateRuntime();
  assert.deepEqual([(await lane(db)).light_halt_reason, (await lane(db)).circuit_state], ["security_block", "open"]);
  // 도는 중이면 거절하고, 시간이 끝난 자리는 치우고 넘어간다.
  await rollbackRuntime();
  await live(", run_id = gen_random_uuid(), lease_worker_id = 'windows-primary', lease_token = gen_random_uuid(), lease_until = now() + interval '5 minutes', current_stage = 'collecting', current_page = 2");
  await migrateAgain();
  await assert.rejects(migrateRuntime(), /requires_idle_control_plane/u);
  await db.exec("update public.naver_shopping_worker_coordination set lease_until = now() - interval '1 minute'");
  await migrateRuntime();
  const clean = await lane(db);
  assert.deepEqual([clean.lease_until, clean.run_id, clean.current_page], [null, null, 0]);
});

test("배포한 뒤: 멈춘 채로 있다가 총관리자의 [테스트 1건 검증]이 저장돼야 돌기 시작한다", async (t) => {
  const db = await database();
  const clock = clockAt(t, "2027-01-05 09:00");
  await migrateRuntime();
  await add(db, 1, { ...probeTarget, product: probeTarget.productId, rank: 3 });
  await add(db, 2, { rank: 3 });
  const pc = machine(db, { rank: { [probeTarget.keyword]: [[probeTarget.productId, 3]], 키워드2: [[2, 3]] } });
  await poll(clock, 60, pc);
  assert.deepEqual([pc.opened.length, (await lane(db)).light_halt_reason], [0, "release_check"]);
  assert.equal((await call(db, "mi_request_naver_shopping_worker_probe", { p_tracker_id: uuid(1) })).accepted, true);
  const [answer] = await poll(clock, 1, pc);
  assert.equal(answer.atomicSuccesses, 1);
  assert.deepEqual([pc.opened.map((one) => one.keyword), (await lane(db)).circuit_state, (await lane(db)).light_halt_reason], [[probeTarget.keyword], "closed", null]);
  await poll(clock, 12, pc);
  assert.equal(pc.opened.at(-1).keyword, "키워드2");
});

test("재는 도중에 서버를 되돌려도, [정지]를 누르고 되돌려도 되돌리기 SQL 이 실행되고 그대로 다시 배포할 수 있다", async (t) => {
  for (const manual of [false, true]) {
    const db = await database();
    const clock = clockAt(t, "2027-01-05 08:00");
    await migrateRuntime();
    // 배포는 언제나 멈춘 채로 시작한다(그 전에 돌고 있었더라도).
    const first = await lane(db);
    assert.deepEqual([first.circuit_state, first.circuit_reason, first.light_halt_reason], ["open", "release_check", "release_check"]);
    await db.exec("update public.naver_shopping_worker_coordination set circuit_state = 'closed', circuit_reason = null, circuit_opened_at = null, light_halt_reason = null, light_halted_at = null");
    await add(db, 1, { rank: 3 });
    const pc = machine(db, { rank: { 키워드1: [[1, 60]] } });
    // 두 번째 쪽을 묻는 순간부터 서버가 새 부름을 모른다.
    pc.net = (action) => (action === "light-begin" || pc.opened.length === 0 ? "ok" : "down");
    await pc.run();
    assert.equal(pc.opened.length, 1);
    if (manual) await call(db, "mi_stop_naver_shopping_worker", { p_reason: "manual_stop" });
    await assert.rejects(rollbackRuntime(), /requires_idle_control_plane/u);
    clock.go(21 * MINUTE);
    if (!manual) {
      await machine(db, { rank: {} }, { id: STANDBY, role: "standby" }).run();
      assert.equal((await lane(db)).light_halt_reason, "device_lost");
    }
    await rollbackRuntime();
    let state = await lane(db);
    assert.deepEqual([state.circuit_state, state.circuit_reason, state.lease_until, state.run_id], ["open", "probe_security_block", null, null], `${manual}`);
    assert.equal((await runs(db))[0].state, "interrupted");
    assert.equal((await tracker(db, 1)).current_rank, 3);
    await migrateAgain();
    await migrateRuntime();
    state = await lane(db);
    assert.deepEqual([state.circuit_state, state.light_halt_reason], ["open", "security_block"]);
    // 시험 1건이 실패한 뒤에도, 기기에 남은 지난 쪽지가 잠금을 풀지 못한다.
    await db.query("update public.naver_shopping_worker_coordination set circuit_state = 'half_open', circuit_reason = 'manual_canary', probe_tracker_id = $1", [uuid(1)]);
    await call(db, "mi_note_naver_shopping_light_failure", { p_kind: "probe", p_class: "ordinary", p_code: "provider_row_invalid", p_now: new Date().toISOString() });
    pc.net = () => "ok";
    await pc.run();
    assert.equal((await lane(db)).light_halt_reason, "security_block");
    await poll(clock, 5, pc);
    assert.equal(pc.opened.length, 1);
    t.mock.timers.reset();
  }
});

test("대기 기기는 주 기기가 30분 넘게 조용할 때만 이어받고, 둘이 함께 열지 않는다", async (t) => {
  const db = await database();
  const clock = clockAt(t, "2027-01-05 08:00");
  for (let n = 1; n <= 12; n += 1) await add(db, n, { rank: 3 });
  const opened = [];
  const world = { rank: Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`키워드${i + 1}`, [[i + 1, 3]]])) };
  const pc = machine(db, world, { opened });
  const mac = machine(db, world, { id: STANDBY, role: "standby", opened });
  await poll(clock, 20, pc, mac);
  assert.deepEqual([...new Set(opened.map((one) => one.by))], [PRIMARY]);
  const before = opened.length;
  await poll(clock, 28, mac);
  assert.equal(opened.length, before);
  await poll(clock, 15, mac);
  assert.equal(opened.at(-1).by, STANDBY);
  const taken = opened.length;
  await poll(clock, 12, pc, mac);
  assert.ok(opened.slice(taken).every((one) => one.by === PRIMARY));
  const starts = opened.map((one) => one.at);
  assert.ok(starts.slice(1).every((at, i) => at - starts[i] >= 9 * MINUTE));
});

test("밤 11시 40분 뒤에는 새로 시작하지 않고, 쪽 수는 연 날의 것으로 센다", async (t) => {
  const db = await database();
  const clock = clockAt(t, "2027-01-05 23:39");
  await add(db, 1, { rank: 3 });
  await add(db, 2, { rank: 3 });
  const world = { rank: { 키워드1: [[1, 3]], 키워드2: [[2, 3]] } };
  const pc = machine(db, world);
  await poll(clock, 60, pc);
  assert.equal(pc.opened.length, 1);
  world.rank = {};
  // 자정이 지나도록 이어진 묶음은 더 열지 못한다
  clock.set("2027-01-06 23:39");
  await db.exec("update public.naver_rank_trackers set next_check_at = now() - interval '1 hour', current_rank = 150");
  pc.pause = async () => clock.set("2027-01-07 00:00");
  await pc.run();
  assert.equal((await runs(db)).at(-1).error_code, "provider_deadline_exceeded");
  assert.equal(pc.opened.length, 2);
});

test("등록된 것과 다른 지문의 기기에는 한 쪽도 주지 않고, 예전 300위 방식에는 일을 내주지 않는다", async (t) => {
  const db = await database();
  clockAt(t, "2027-01-05 08:00");
  await add(db, 1, { rank: 3 });
  const pc = machine(db, { rank: {} }, { fingerprint: "a".repeat(64) });
  const answer = await pc.run();
  assert.deepEqual([answer.status, answer.lightReason, pc.opened.length], ["idle", "runtime_identity_invalid", 0]);
  const state = await lane(db);
  assert.deepEqual([state.lease_until, state.light_seen[PRIMARY].fingerprint], [null, "a".repeat(64)]);
  await assert.rejects(runLocalShoppingWorker({
    env: { MI_NAVER_SHOPPING_LOCAL_WORKER_ENABLED: "true", MI_NAVER_SHOPPING_LOCAL_WORKER_SECRET: SECRET, MI_NAVER_SHOPPING_WORKER_ID: PRIMARY, MI_NAVER_SHOPPING_WORKER_ROLE: "primary" },
    provider: { collect: async () => assert.fail("열면 안 된다") },
    runTrigger: "rank-catch-up",
    runtimeIdentity: { version: runtimeVersion, fingerprint: runtimeFingerprint },
    fetchImpl: (url, init) => handleLocalWorkerRequest(new Request(url, init), { supabaseAdmin: admin(db) }),
    skipLock: true,
  }), /LOCAL_WORKER_LIGHT_ONLY/u);
});

test("SQL: 다 보지 않은 것을 순위 밖으로 저장하지 못하고, 하나라도 어긋나면 아무것도 저장하지 않는다", async (t) => {
  const db = await database();
  clockAt(t, "2027-01-05 08:00");
  await add(db, 1, { keyword: "물병", rank: 4 });
  await add(db, 2, { keyword: "물병", rank: 4 });
  const run = { p_worker_id: PRIMARY, p_lane_token: crypto.randomUUID(), p_run_id: crypto.randomUUID() };
  const begun = await call(db, "mi_begin_naver_shopping_light_run", { ...LIGHT_BEGIN_POLICY, ...run, p_worker_role: "primary", p_run_trigger: "rank-remote", p_runtime_version: runtimeVersion, p_runtime_fingerprint: runtimeFingerprint });
  assert.equal(begun.depth, 200);
  const open = (page, more = {}) => call(db, "mi_open_naver_shopping_light_page", { ...run, p_page: page, p_open_token: crypto.randomUUID(), ...more });
  assert.equal((await open(2)).reason, "page_order");
  assert.equal((await open(1, { p_lane_token: crypto.randomUUID() })).reason, "run_lost");
  assert.equal((await open(1)).allowed, true);
  assert.equal((await open(1)).reason, "page_order", "다른 허락 번호로 같은 쪽을 또 열 수 없다");
  const one = (n, { rank = null, end, depth = 200, pages = 1, checked = 40, mark = {} }) => ({ trackerId: uuid(n), end, nextCheckAt: "2027-01-05T23:00:00Z", snapshot: { matched: rank != null, rank, page: rank ? 1 : null, position: rank, checked_count: checked, total: 5000, message: "시험", top_items: [], item: { lightWindow: { version: "light-window-v1", depth, pages, end, mode: "strict", ...mark } } } });
  const finish = (results, { pages = 1, checked = 40, total = 5000, collection = "pw-chrome-test" } = {}) => call(db, "mi_finish_naver_shopping_light_run", { ...run, p_collection_id: collection, p_checked_at: new Date().toISOString(), p_pages: pages, p_checked_count: checked, p_market_total: total, p_results: JSON.stringify(results) });
  const good = one(1, { rank: 5, end: "found" });
  const bad = [
    [[good, one(2, { end: "depth" })]], [[good, one(2, { end: "found" })]], [[good, one(2, { rank: 55, end: "found" })]], [[good, one(2, { end: "market_end" })]],
    [[good, one(2, { rank: 5, end: "found", depth: 80 })]], [[good, one(2, { rank: 5, end: "found", mark: { version: "x" } })]], [[good, one(2, { rank: 5, end: "found", mark: { end: "depth" } })]],
    [[good]], [[good, good]], [[good, one(2, { rank: 5, end: "found", pages: 5 })], { pages: 5 }], [[good, one(2, { rank: 5, end: "found", checked: 41 })], { checked: 41 }],
  ];
  for (const args of bad) await assert.rejects(finish(...args), /light_finish/u, JSON.stringify(args));
  assert.equal(await shots(db), 0);
  assert.equal((await tracker(db, 1)).current_rank, 4);
  assert.equal((await finish([good, one(2, { rank: 6, end: "found" })])).committed, 2);
  assert.equal((await finish([good, one(2, { rank: 6, end: "found" })])).already, true);
  assert.equal((await finish([good, one(2, { rank: 6, end: "found" })], { collection: "pw-chrome-else" })).status, "run_closed");
  assert.equal(await shots(db), 2);
});

test("SQL: 상태 확인의 '기다리는 것'은 잴 차례인 것과 사람이 부탁한 것만 센다. 브라우저 역할은 아무것도 부르거나 읽지 못한다", async (t) => {
  const db = await database();
  clockAt(t, "2027-01-05 12:00");
  const waiting = async () => (await call(db, "mi_rank_collection_health_snapshot", { p_overdue_cutoff: new Date().toISOString(), p_stuck_cutoff: new Date().toISOString(), p_never_found_min_checks: 3, p_place_partial_min_retries: 3, p_keyword_row_limit: 1000, p_now: new Date().toISOString() })).product_waiting_since;
  await add(db, 1, { rank: 3, next: "2027-01-05T23:00:00Z" });
  assert.equal(await waiting(), null);
  await db.query("update public.naver_rank_trackers set light_requested_at = $2 where id = $1", [uuid(1), "2027-01-05T02:50:00Z"]);
  assert.equal(Date.parse(await waiting()), Date.parse("2027-01-05T02:50:00Z"));
  await add(db, 2, { rank: 3, next: "2027-01-05T02:00:00Z" });
  assert.equal(Date.parse(await waiting()), Date.parse("2027-01-05T02:00:00Z"));
  const functions = await rows(db, "select p.proname, has_function_privilege('anon', p.oid, 'execute') as anon, has_function_privilege('authenticated', p.oid, 'execute') as auth, has_function_privilege('service_role', p.oid, 'execute') as service from pg_proc p where p.proname ~ '^mi_.*naver_shopping_light'");
  assert.equal(functions.length, 9);
  for (const row of functions) assert.deepEqual([row.anon, row.auth, row.service], [false, false, true], row.proname);
  for (const role of ["anon", "authenticated"]) for (const right of ["select", "insert", "update", "delete"]) {
    assert.equal((await rows(db, "select has_table_privilege($1, 'public.naver_shopping_light_runs', $2) as ok", [role, right]))[0].ok, false);
  }
  assert.equal((await rows(db, "select relrowsecurity as on from pg_class where relname = 'naver_shopping_light_runs'"))[0].on, true);
});

// ── 무작위 고장 ── 보안 확인 · 정전 · 통신 끊김 · [정지] · 시험 1건을 아무렇게나 섞어 며칠을 돌리고, 어떤 순서에서도 지켜야 할 것만 본다.
const dice = (seed) => { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
async function chaos(t, seed, days) {
  const random = dice(seed);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const db = await database();
  const clock = clockAt(t, "2027-01-05 07:50");
  const world = { rank: {}, total: {} };
  const count = 6 + Math.floor(random() * 22);
  await add(db, 1, { ...probeTarget, product: probeTarget.productId, rank: 3 });
  world.rank[probeTarget.keyword] = [[probeTarget.productId, 3]];
  const truth = new Map([[uuid(1), { keyword: probeTarget.keyword, at: 3 }]]);
  for (let n = 2; n <= count; n += 1) {
    const at = random() < 0.35 ? null : 1 + Math.floor(random() * 290);
    const keyword = random() < 0.2 ? `키워드${2 + Math.floor(random() * (n - 1))}` : `키워드${n}`;
    if (at && !(world.rank[keyword] || []).some(([, slot]) => slot === at)) (world.rank[keyword] ||= []).push([n, at]);
    const real = (world.rank[keyword] || []).find(([id]) => id === n)?.[1] ?? null;
    truth.set(uuid(n), { keyword, at: real });
    await add(db, n, { keyword, rank: random() < 0.5 ? real : null, last: random() < 0.1 ? null : "2026-12-20T00:00:00Z" });
  }
  if (random() < 0.4) world.total[`키워드${2 + Math.floor(random() * count)}`] = 45 + Math.floor(random() * 120);
  const opened = [];
  let seen = null; // 보안 확인 화면이 뜬 때(사람의 시험 1건이 성공하면 지운다)
  const wrong = [];
  let trouble = 0.01 + random() * 0.06;
  const pcs = [machine(db, world, { opened }), machine(db, world, { id: STANDBY, role: "standby", opened })];
  const power = pcs.map(() => ({ off: 0, dead: null }));
  let current = 0;
  world.block = async () => {
    const kind = (await rows(db, "select kind from public.naver_shopping_light_runs where state = 'open'"))[0]?.kind;
    // 사람의 시험 1건이 그 뒤에 성공했으면 지난 일이다.
    if (seen !== null && (await rows(db, "select 1 from public.naver_shopping_light_runs where kind = 'probe' and state = 'done' and committed_count = 1 and settled_at > $1", [new Date(seen).toISOString()])).length) { seen = null; probes += 1; }
    if (seen !== null && kind !== "probe") wrong.push(`보안 확인 뒤에 열었다 ${clock.text()} ${kind}`);
    const roll = random();
    if (roll < trouble * 0.25) { captcha += 1; seen ??= Date.now(); if (random() < 0.5) power[current].dead = await pcs[current].note.read(); return "naver_verification_required"; }
    if (roll < trouble * 0.5) { power[current].dead = await pcs[current].note.read(); return "naver_page_timeout"; }
    if (roll < trouble) return pick(["naver_page_timeout", "naver_next_data_rank_drift", "provider_row_invalid", "native_host_exited", "naver_next_data_missing"]);
    return null;
  };
  let captcha = 0; let probes = 0; let bad = 0; // 통신이 나쁜 정도
  pcs.forEach((pc, i) => { pc.net = () => (power[i].dead ? "down" : random() < bad ? pick(["down", "lost"]) : "ok"); });
  const end = Date.now() + days * 24 * HOUR;
  let step = 0;
  while (Date.now() < end) {
    step += 1;
    if (step % 60 === 0) bad = random() < 0.15 ? random() * 0.8 : 0;
    for (current = 0; current < pcs.length; current += 1) {
      const state = power[current];
      if (state.off > Date.now()) continue;
      if (current === 1 && random() < 0.3) continue;
      await pcs[current].run().catch(() => {});
      // 꺼진 기기는 그 순간의 쪽지만 남기고 한동안 조용하다.
      if (state.dead) { await pcs[current].note.write(state.dead); state.dead = null; state.off = Date.now() + random() * 8 * HOUR; }
    }
    const hour = Number(clock.text().slice(11, 13));
    if (random() < 0.0008) await call(db, "mi_stop_naver_shopping_worker", { p_reason: "manual_stop" });
    // 멈춰 있으면 사람이 이따금 [테스트 1건 검증]을 누른다.
    const before = await lane(db);
    if (hour >= 9 && hour < 22 && before.circuit_state === "open" && random() < 0.01) {
      const calm = trouble; trouble = random() < 0.7 ? 0 : 0.5;
      const asked = await call(db, "mi_request_naver_shopping_worker_probe", { p_tracker_id: uuid(1) });
      if (asked.accepted) {
        for (let i = 0; i < 3; i += 1) for (current = 0; current < 2; current += 1) if (!(power[current].off > Date.now())) { await pcs[current].run().catch(() => {}); if (power[current].dead) { await pcs[current].note.write(power[current].dead); power[current] = { dead: null, off: Date.now() + HOUR }; } }
      }
      trouble = calm;
    }
    if (random() < 0.002) await call(db, "mi_request_naver_shopping_light_check", { p_tracker_id: uuid(1 + Math.floor(random() * count)) });
    clock.go((hour >= 8 ? 2 : 15) * MINUTE);
  }
  assert.deepEqual(wrong, [], `씨앗 ${seed}`);
  const perDay = {};
  for (const one of opened) { const day = new Date(one.at + 9 * HOUR).toISOString().slice(0, 10); perDay[day] = (perDay[day] || 0) + 1; }
  for (const [day, pages] of Object.entries(perDay)) assert.ok(pages <= 160, `씨앗 ${seed} ${day} ${pages}쪽`);
  const ledger = await rows(db, "select coalesce(sum(opened_pages), 0)::int as pages, count(*) filter (where kind = 'request' and opened_pages > 0 and error_code is null)::int as asked from public.naver_shopping_light_runs");
  assert.ok(ledger[0].pages >= opened.length, `씨앗 ${seed}: 연 쪽은 모두 세었다 ${ledger[0].pages} ${opened.length}`);
  const saved = await rows(db, "select tracker_id, rank, checked_count, message, item -> 'lightWindow' as w from public.naver_rank_snapshots");
  for (const shot of saved) {
    const { keyword, at } = truth.get(shot.tracker_id);
    const total = world.total[keyword] ?? 9000;
    const real = at && at <= total ? at : null;
    if (shot.rank !== null) assert.equal(shot.rank, real, `씨앗 ${seed} ${keyword}`);
    else assert.ok(real === null || (shot.w.end === "depth" && real > shot.w.depth), `씨앗 ${seed} ${keyword}: ${real}위인데 ${shot.message}`);
  }
  const state = await lane(db);
  // 도는 중이면 한 시간 안에 풀리는 까닭으로만 서 있고, 멈췄으면 까닭이 적혀 있다.
  if (state.circuit_state !== "closed") assert.ok(state.circuit_reason, `씨앗 ${seed}`);
  else { assert.equal(state.light_halt_reason, null, `씨앗 ${seed}`); if (seen === null) assert.ok(!state.light_pause_until || state.light_pause_until.getTime() - Date.now() <= 3 * HOUR, `씨앗 ${seed}`); }
  t.mock.timers.reset();
  return { seed, captcha, probes, count, pages: opened.length, saved: saved.length, halted: state.light_halt_reason || state.circuit_reason, days: Object.values(perDay).join(",") };
}

// 더 많이 돌리기: MI_LIGHT_CHAOS=100-159x4 (씨앗 100~159, 나흘씩). 2026-12-30 배포 전에 60가지 · 나흘씩(보안 확인 109번) 돌려 어긴 것이 없었다.
test("무작위 고장: 어떤 순서에서도 보안 확인 뒤에는 사람의 시험 없이 열지 않고, 하루 160쪽을 넘지 않고, 틀린 순위를 적지 않는다", async (t) => {
  const [from, to, days] = (process.env.MI_LIGHT_CHAOS || "1-4x2").split(/[-x]/u).map(Number);
  for (let seed = from; seed <= to; seed += 1) { const made = await chaos(t, seed, days); if (process.env.MI_LIGHT_CHAOS) console.log(JSON.stringify(made)); }
});
