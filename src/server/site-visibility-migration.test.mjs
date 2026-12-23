import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { PGlite } from "@electric-sql/pglite";

// '검색·AI 노출' 표 7개와 묶음 저장 함수 8개(2026-12-23). 대표가 Supabase SQL Editor 에서 실행하는 원문을 실제 Postgres(PGlite)로
// 돌려 재실행 안전·권한·제약·광고주 삭제 시 함께 삭제·되돌리기·확인문을 확인한다.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const MIGRATION_PATH = path.join(root, "supabase", "migrations", "20261223120000_site_visibility.sql");
const DOCS_COPY = path.join(root, "docs", "sql", "site-visibility-1-tables.sql");
const ROLLBACK = path.join(root, "docs", "sql", "site-visibility-1-tables.rollback.sql");
const VERIFY = path.join(root, "docs", "sql", "site-visibility-1-tables.verify-applied.sql");
const migration = fs.readFileSync(MIGRATION_PATH, "utf8");
const TABLES = [
  "site_visibility_properties", "site_visibility_daily", "site_visibility_items", "site_visibility_checks",
  "ai_answer_logs", "site_visibility_questions", "site_visibility_changes",
];

async function freshDb() {
  const db = new PGlite();
  // 운영 DB 에 이미 있는 것 가운데 이 마이그레이션이 기대는 것만 둔다(광고주 표, 공용 함수, 역할).
  await db.exec(`
    do $$ begin
      if not exists (select from pg_roles where rolname = 'anon') then create role anon; end if;
      if not exists (select from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
      if not exists (select from pg_roles where rolname = 'service_role') then create role service_role; end if;
    end $$;
    create table public.clients (id uuid primary key default gen_random_uuid(), name text not null);
    create or replace function public.set_updated_at() returns trigger language plpgsql as $f$
    begin new.updated_at = now(); return new; end; $f$;
    insert into public.clients (id, name) values
      ('00000000-0000-4000-8000-00000000000a', '예시 광고주 A'),
      ('00000000-0000-4000-8000-00000000000b', '예시 광고주 B');
  `);
  return db;
}

async function fails(db, sql, pattern) {
  try {
    await db.exec(sql);
  } catch (error) {
    if (pattern) assert.match(String(error.message), pattern);
    return true;
  }
  return false;
}

const A = "00000000-0000-4000-8000-00000000000a";
const P = "10000000-0000-4000-8000-000000000001";

test("원문: docs/sql 사본과 같고 한 묶음이며 순위 표 이름이 없다", () => {
  assert.ok(fs.readFileSync(DOCS_COPY).equals(fs.readFileSync(MIGRATION_PATH)), "docs/sql 사본이 마이그레이션과 다르다");
  assert.match(migration, /^begin;$/mu);
  assert.match(migration, /^commit;\s*$/mu);
  assert.doesNotMatch(migration, /naver_|coupang_|drop table|truncate/iu);
  // 지우는 문장은 함수 안에만 있고, 새 표 7개만 지운다(다른 표를 지우는 문장이 없다).
  const deletes = [...migration.matchAll(/delete from\s+([a-z_.]+)/giu)].map((match) => match[1]);
  assert.ok(deletes.length > 0);
  for (const target of deletes) assert.ok(TABLES.map((table) => `public.${table}`).includes(target), target);
  // 함수는 모두 이름 찾는 길을 비워 두고(search_path = '') 표 이름을 public. 까지 적는다.
  assert.equal((migration.match(/create or replace function public\.site_visibility_/gu) || []).length, 8);
  assert.equal((migration.match(/set search_path = ''/gu) || []).length, 8);
  assert.doesNotMatch(migration, /security definer/iu);
  assert.doesNotMatch(fs.readFileSync(ROLLBACK, "utf8"), /naver_|coupang_|public\.clients/iu);
});

test("두 번 실행해도 안전하고 표 7개가 service_role 전용이다", async () => {
  const db = await freshDb();
  await db.exec(migration);
  await db.exec(migration);
  const verify = await db.query(fs.readFileSync(VERIFY, "utf8"));
  assert.deepEqual(
    { ...verify.rows[0] },
    { tables: 7, rls_on: 7, open_to_public: 0, functions: 8, functions_open: 0, properties: 0 },
  );
  const grants = await db.query(`
    select table_name, string_agg(privilege_type, ',' order by privilege_type) as privileges
    from information_schema.role_table_grants
    where table_schema = 'public' and grantee = 'service_role' and table_name = any($1)
    group by table_name order by table_name`, [TABLES]);
  assert.equal(grants.rows.length, 7);
  for (const row of grants.rows) assert.equal(row.privileges, "DELETE,INSERT,SELECT,UPDATE", row.table_name);
  const policies = await db.query("select count(*)::int as n from pg_policies where tablename = any($1)", [TABLES]);
  assert.equal(policies.rows[0].n, 0);
});

test("제약: 상태·종류·주소·범위·AI 이름·질문 수·같은 날 한 줄", async () => {
  const db = await freshDb();
  await db.exec(migration);
  await db.exec(`insert into public.site_visibility_properties (id, client_id, site_host) values ('${P}', '${A}', 'example-a.co.kr')`);
  // 광고주 한 곳에 홈페이지 한 곳, 같은 주소는 한 번만
  assert.ok(await fails(db, `insert into public.site_visibility_properties (client_id, site_host) values ('${A}', 'other.example.com')`, /site_visibility_properties_client_key/u));
  assert.ok(await fails(db, `insert into public.site_visibility_properties (label, site_host) values ('우리 홈페이지', 'example-a.co.kr')`, /site_visibility_properties_host_key/u));
  // 광고주가 없으면 이름이 있어야 한다. 우리 홈페이지는 여러 곳을 둘 수 있다
  assert.ok(await fails(db, `insert into public.site_visibility_properties (site_host) values ('own.example.com')`, /site_visibility_properties_owner/u));
  await db.exec(`insert into public.site_visibility_properties (label, site_host) values ('우리 홈페이지', 'own.example.com'), ('우리 블로그', 'blog.example.com')`);
  assert.ok(await fails(db, `update public.site_visibility_properties set state = 'paused' where id = '${P}'`, /site_visibility_properties_state/u));
  assert.ok(await fails(db, `update public.site_visibility_properties set google_kind = 'page' where id = '${P}'`, /site_visibility_properties_kind/u));
  assert.ok(await fails(db, `update public.site_visibility_properties set site_host = 'Example-A.co.kr' where id = '${P}'`, /site_visibility_properties_host/u));
  // 날짜별 숫자: 범위는 all·ai 만, 같은 날·범위는 한 줄, 음수 거절, AI 는 순위 없이 저장
  await db.exec(`insert into public.site_visibility_daily (property_id, day, scope, impressions, clicks, position) values
    ('${P}', '2026-12-20', 'all', 45, 2, 12.3456), ('${P}', '2026-12-20', 'ai', 7, 0, null)`);
  assert.ok(await fails(db, `insert into public.site_visibility_daily (property_id, day, scope) values ('${P}', '2026-12-20', 'all')`, /site_visibility_daily_pkey/u));
  assert.ok(await fails(db, `insert into public.site_visibility_daily (property_id, day, scope) values ('${P}', '2026-12-21', 'image')`, /site_visibility_daily_scope/u));
  assert.ok(await fails(db, `insert into public.site_visibility_daily (property_id, day, scope, impressions) values ('${P}', '2026-12-21', 'all', -1)`, /site_visibility_daily_counts/u));
  const kept = await db.query(`select position::text as position from public.site_visibility_daily where property_id = '${P}' and scope = 'all'`);
  assert.equal(kept.rows[0].position, "12.3456");
  // 많이 나온 것: 종류 셋, 순서는 1~200
  await db.exec(`insert into public.site_visibility_items (property_id, kind, rank, name, impressions, clicks, range_start, range_end)
    values ('${P}', 'query', 1, '원목 식탁 제작', 212, 11, '2026-11-23', '2026-12-20')`);
  assert.ok(await fails(db, `insert into public.site_visibility_items (property_id, kind, rank, name, range_start, range_end) values ('${P}', 'country', 1, 'kor', '2026-11-23', '2026-12-20')`, /site_visibility_items_kind/u));
  assert.ok(await fails(db, `insert into public.site_visibility_items (property_id, kind, rank, name, range_start, range_end) values ('${P}', 'page', 0, '/', '2026-11-23', '2026-12-20')`, /site_visibility_items_rank/u));
  // 점검: 항목마다 한 줄, 상태 셋
  await db.exec(`insert into public.site_visibility_checks (property_id, item_key, status, code, first_seen, last_seen)
    values ('${P}', '큰 제목', 'bad', 'h1_multiple', '2026-12-14', '2026-12-23')`);
  assert.ok(await fails(db, `insert into public.site_visibility_checks (property_id, item_key, status, first_seen, last_seen) values ('${P}', '큰 제목', 'ok', '2026-12-23', '2026-12-23')`, /site_visibility_checks_item/u));
  assert.ok(await fails(db, `insert into public.site_visibility_checks (property_id, item_key, status, first_seen, last_seen) values ('${P}', '제목', 'warn', '2026-12-23', '2026-12-23')`, /site_visibility_checks_status/u));
  // AI 답변 기록: 같은 날·AI·질문은 한 줄, AI 이름은 넷, 질문 80자
  await db.exec(`insert into public.ai_answer_logs (property_id, asked_on, ai, question, named, cited)
    values ('${P}', '2026-12-22', 'chatgpt', '맞춤 원목 식탁 잘하는 곳', true, false)`);
  assert.ok(await fails(db, `insert into public.ai_answer_logs (property_id, asked_on, ai, question) values ('${P}', '2026-12-22', 'chatgpt', '맞춤 원목 식탁 잘하는 곳')`, /ai_answer_logs_once/u));
  assert.ok(await fails(db, `insert into public.ai_answer_logs (property_id, asked_on, ai, question) values ('${P}', '2026-12-22', 'copilot', '질문')`, /ai_answer_logs_ai/u));
  assert.ok(await fails(db, `insert into public.ai_answer_logs (property_id, asked_on, ai, question) values ('${P}', '2026-12-22', 'gemini', repeat('가', 81))`, /ai_answer_logs_text/u));
  await db.exec(`insert into public.ai_answer_logs (property_id, asked_on, ai, question) values ('${P}', '2026-12-22', 'gemini', repeat('가', 80))`);
  // 질문은 5개까지
  await db.exec(`insert into public.site_visibility_questions (property_id, position, question) values ('${P}', 1, '첫 질문'), ('${P}', 5, '다섯째 질문')`);
  assert.ok(await fails(db, `insert into public.site_visibility_questions (property_id, position, question) values ('${P}', 6, '여섯째')`, /site_visibility_questions_position/u));
  assert.ok(await fails(db, `insert into public.site_visibility_questions (property_id, position, question) values ('${P}', 1, '겹침')`, /site_visibility_questions_pkey/u));
  // 작업 기록: 제목 60자, 고치면 고친 시각이 바뀐다
  assert.ok(await fails(db, `insert into public.site_visibility_changes (property_id, work_date, title) values ('${P}', '2026-12-19', repeat('가', 61))`, /site_visibility_changes_text/u));
  await db.exec(`insert into public.site_visibility_changes (property_id, work_date, title, updated_at) values ('${P}', '2026-12-19', '자주 묻는 질문 5개 추가', '2026-01-01T00:00:00Z')`);
  await db.exec(`update public.site_visibility_changes set done = true where property_id = '${P}'`);
  const touched = await db.query(`select (updated_at > '2026-06-01T00:00:00Z') as moved, is_public, done from public.site_visibility_changes where property_id = '${P}'`);
  assert.deepEqual({ ...touched.rows[0] }, { moved: true, is_public: true, done: true });
});

test("광고주를 지우면 그 홈페이지의 기록이 모두 함께 지워지고 다른 곳은 남는다", async () => {
  const db = await freshDb();
  await db.exec(migration);
  await db.exec(`
    insert into public.site_visibility_properties (id, client_id, site_host) values ('${P}', '${A}', 'example-a.co.kr');
    insert into public.site_visibility_properties (label, site_host) values ('우리 홈페이지', 'own.example.com');
    insert into public.site_visibility_daily (property_id, day, scope, impressions) values ('${P}', '2026-12-20', 'all', 45);
    insert into public.site_visibility_items (property_id, kind, rank, name, range_start, range_end) values ('${P}', 'page', 1, '/', '2026-11-23', '2026-12-20');
    insert into public.site_visibility_checks (property_id, item_key, status, first_seen, last_seen) values ('${P}', '제목', 'ok', '2026-12-23', '2026-12-23');
    insert into public.ai_answer_logs (property_id, asked_on, ai, question) values ('${P}', '2026-12-22', 'naver', '질문');
    insert into public.site_visibility_questions (property_id, position, question) values ('${P}', 1, '질문');
    insert into public.site_visibility_changes (property_id, work_date, title) values ('${P}', '2026-12-19', '작업');
    delete from public.clients where id = '${A}';
  `);
  for (const table of TABLES) {
    const left = await db.query(`select count(*)::int as n from public.${table}`);
    assert.equal(left.rows[0].n, table === "site_visibility_properties" ? 1 : 0, table);
  }
});

test("되돌리기: 표 7개만 지우고 광고주 표는 남는다. 다시 적용할 수 있다", async () => {
  const db = await freshDb();
  await db.exec(migration);
  await db.exec(fs.readFileSync(ROLLBACK, "utf8"));
  await db.exec(fs.readFileSync(ROLLBACK, "utf8"));
  const left = await db.query(`select count(*)::int as n from information_schema.tables where table_schema = 'public' and table_name = any($1)`, [TABLES]);
  assert.equal(left.rows[0].n, 0);
  const functions = await db.query(`select count(*)::int as n from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'site\\_visibility\\_%'`);
  assert.equal(functions.rows[0].n, 0, "함수도 함께 지운다");
  const clients = await db.query("select count(*)::int as n from public.clients");
  assert.equal(clients.rows[0].n, 2);
  await db.exec(migration);
  const again = await db.query(fs.readFileSync(VERIFY, "utf8"));
  assert.equal(again.rows[0].tables, 7);
  assert.equal(again.rows[0].functions, 8);
});

// ───────── 묶음 저장 함수 8개

const one = async (db, sql, params = []) => ({ ...(await db.query(sql, params)).rows[0] });
const prop = (db) => one(db, `select final_through::text, ai_final_through::text, data_from::text, ai_seen, items_at is not null as has_items,
  checked_at is not null as checked, check_tried_at is not null as check_tried, busy_token, site_host from public.site_visibility_properties where id = '${P}'`);
const days = async (db, scope = "all") => (await db.query(
  `select day::text as day, impressions from public.site_visibility_daily where property_id = '${P}' and scope = $1 order by day`, [scope])).rows.map((row) => `${row.day}=${row.impressions}`);
const json = (value) => JSON.stringify(value).replaceAll("'", "''");

async function seeded() {
  const db = await freshDb();
  await db.exec(migration);
  await db.exec(`insert into public.site_visibility_properties (id, client_id, site_host, google_site, google_kind, state)
    values ('${P}', '${A}', 'example-a.co.kr', 'sc-domain:example-a.co.kr', 'domain', 'ok')`);
  return db;
}
const begin = async (db, seconds = 120) => (await one(db, `select public.site_visibility_begin('${P}', ${seconds}) as token`)).token;

test("함수 권한: service_role 만 부를 수 있다", async () => {
  const db = await seeded();
  const open = await db.query(`select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname like 'site\\_visibility\\_%'
      and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute')
        or not has_function_privilege('service_role', p.oid, 'execute'))`);
  assert.deepEqual(open.rows, []);
});

test("작업 표: 한 실행만 쥐고, 놓거나 시간이 지나야 다른 실행이 쥔다", async () => {
  const db = await seeded();
  const first = await begin(db);
  assert.match(first, /^[0-9a-f-]{36}$/u);
  assert.equal(await begin(db), null, "쥐고 있는 동안 다른 실행은 못 쥔다");
  assert.equal((await one(db, `select public.site_visibility_end('${P}', gen_random_uuid()) as done`)).done, false, "남의 표로는 못 놓는다");
  assert.equal(await begin(db), null);
  assert.equal((await one(db, `select public.site_visibility_end('${P}', '${first}') as done`)).done, true);
  const second = await begin(db);
  assert.ok(second && second !== first);
  // 시간이 지난 표는 다른 실행이 가져간다. 그러면 옛 실행의 저장은 거절된다.
  await db.exec(`update public.site_visibility_properties set busy_until = now() - interval '1 second' where id = '${P}'`);
  const third = await begin(db);
  assert.ok(third && third !== second);
  const late = await one(db, `select public.site_visibility_apply_daily('${P}', '${second}', 'sc-domain:example-a.co.kr', 'all', '2026-12-10', '2026-12-12',
    '${json([{ day: "2026-12-10", impressions: 9, clicks: 0, position: 3 }])}'::jsonb) as ok`);
  assert.equal(late.ok, false);
  assert.deepEqual(await days(db), []);
  assert.equal(await one(db, `select public.site_visibility_begin(gen_random_uuid(), 60) as token`).then((row) => row.token), null, "없는 곳");
});

test("날짜 숫자: 구간을 바꿔 끼우고 확정일은 뒤로 가지 않으며, 실패하면 전부 그대로다", async () => {
  const db = await seeded();
  const token = await begin(db);
  const apply = (scope, from, to, rows, site = "sc-domain:example-a.co.kr", using = token) => one(db,
    `select public.site_visibility_apply_daily('${P}', '${using}', ${site === null ? "null" : `'${site}'`}, '${scope}', '${from}', '${to}', '${json(rows)}'::jsonb) as ok`);
  const row = (day, impressions) => ({ day, impressions, clicks: 1, position: 7.5 });
  assert.equal((await apply("all", "2026-12-10", "2026-12-14", [row("2026-12-11", 100), row("2026-12-12", 20), row("2026-12-14", 5)])).ok, true);
  assert.deepEqual(await days(db), ["2026-12-11=100", "2026-12-12=20", "2026-12-14=5"]);
  assert.deepEqual(await prop(db).then(({ final_through, data_from }) => ({ final_through, data_from })), { final_through: "2026-12-14", data_from: "2026-12-11" });
  // 다시 읽기: 답에서 사라진 날(11일)은 지워지고, 구간 밖(없음)·구간 밖으로 온 줄(20일)은 무시된다
  assert.equal((await apply("all", "2026-12-11", "2026-12-16", [row("2026-12-12", 30), row("2026-12-16", 8), row("2026-12-20", 999)])).ok, true);
  assert.deepEqual(await days(db), ["2026-12-12=30", "2026-12-16=8"]);
  assert.equal((await prop(db)).final_through, "2026-12-16");
  assert.equal((await prop(db)).data_from, "2026-12-11", "처음 자료가 있던 날은 뒤로 밀리지 않는다");
  // 늦게 끝난 옛 범위(14일까지)가 와도 확정일은 뒤로 가지 않는다
  assert.equal((await apply("all", "2026-12-13", "2026-12-14", [])).ok, true);
  assert.equal((await prop(db)).final_through, "2026-12-16");
  // AI: 전체 확정일을 넘지 못하고, 줄이 있었으면 ai_seen
  assert.equal((await apply("ai", "2026-12-10", "2026-12-18", [row("2026-12-12", 4)])).ok, true);
  assert.deepEqual(await days(db, "ai"), ["2026-12-12=4"]);
  const ai = await prop(db);
  assert.deepEqual({ a: ai.ai_final_through, seen: ai.ai_seen, all: ai.final_through }, { a: "2026-12-16", seen: true, all: "2026-12-16" });
  // 구글 속성이 바뀌었으면 거절
  assert.equal((await apply("all", "2026-12-10", "2026-12-17", [row("2026-12-17", 1)], "https://example-a.co.kr/")).ok, false);
  assert.equal((await prop(db)).final_through, "2026-12-16");
  // 같은 날이 두 번 오면 오류 → 지우기까지 취소되어 옛 줄이 그대로다
  assert.ok(await fails(db, `select public.site_visibility_apply_daily('${P}', '${token}', 'sc-domain:example-a.co.kr', 'all', '2026-12-12', '2026-12-16',
    '${json([row("2026-12-13", 1), row("2026-12-13", 2)])}'::jsonb)`, /site_visibility_daily_pkey/u));
  assert.deepEqual(await days(db), ["2026-12-12=30", "2026-12-16=8"]);
  assert.ok(await fails(db, `select public.site_visibility_apply_daily('${P}', '${token}', 'sc-domain:example-a.co.kr', 'image', '2026-12-12', '2026-12-16', '[]'::jsonb)`, /bad scope or range/u));
  assert.ok(await fails(db, `select public.site_visibility_apply_daily('${P}', '${token}', 'sc-domain:example-a.co.kr', 'all', '2026-12-16', '2026-12-12', '[]'::jsonb)`, /bad scope or range/u));
});

test("목록: 보낸 종류만 통째로 바꾸고, 하나라도 틀리면 전부 그대로다", async () => {
  const db = await seeded();
  const token = await begin(db);
  const item = (name, impressions) => ({ name, impressions, clicks: 1, position: 4.2, range_start: "2026-11-23", range_end: "2026-12-20" });
  const apply = (lists, done, using = token) => one(db, `select public.site_visibility_apply_items('${P}', '${using}', 'sc-domain:example-a.co.kr', '${json(lists)}'::jsonb, ${done}) as ok`);
  const names = async () => (await db.query(`select kind, rank, name from public.site_visibility_items where property_id = '${P}' order by kind, rank`)).rows.map((row) => `${row.kind}${row.rank}:${row.name}`);
  assert.equal((await apply({ query: [item("가", 9), item("나", 8), item("다", 7)], page: [item("/", 5)], ai_page: [item("/faq", 2)] }, true)).ok, true);
  assert.deepEqual(await names(), ["ai_page1:/faq", "page1:/", "query1:가", "query2:나", "query3:다"]);
  assert.equal((await prop(db)).has_items, true);
  // AI 가 뒤처진 날: query·page 만 바뀌고 ai_page 는 그대로
  await db.exec(`update public.site_visibility_properties set items_at = null where id = '${P}'`);
  assert.equal((await apply({ query: [item("라", 3)], page: [] }, false)).ok, true);
  assert.deepEqual(await names(), ["ai_page1:/faq", "query1:라"]);
  assert.equal((await prop(db)).has_items, false, "p_done 이 아니면 받은 시각을 적지 않는다");
  // 모르는 종류·잘못된 줄 → 앞에서 지운 것까지 취소
  assert.ok(await fails(db, `select public.site_visibility_apply_items('${P}', '${token}', 'sc-domain:example-a.co.kr', '${json({ query: [item("마", 1)], country: [] })}'::jsonb, true)`, /bad kind/u));
  assert.ok(await fails(db, `select public.site_visibility_apply_items('${P}', '${token}', 'sc-domain:example-a.co.kr', '${json({ query: [{ ...item("바", 1), impressions: -1 }] })}'::jsonb, true)`, /site_visibility_items_counts/u));
  assert.deepEqual(await names(), ["ai_page1:/faq", "query1:라"]);
  assert.equal((await one(db, `select public.site_visibility_apply_items('${P}', gen_random_uuid(), 'sc-domain:example-a.co.kr', '${json({ query: [] })}'::jsonb, true) as ok`)).ok, false);
  // 구글 속성이 바뀌었으면 거절(옛 속성의 목록이 새 속성에 남지 않는다)
  assert.equal((await one(db, `select public.site_visibility_apply_items('${P}', '${token}', 'https://example-a.co.kr/', '${json({ query: [] })}'::jsonb, true) as ok`)).ok, false);
  assert.deepEqual(await names(), ["ai_page1:/faq", "query1:라"]);
});

test("점검 결과: 보낸 칸만 바뀌고, 확인 못 함은 고칠 것을 덮지 않으며, 주소가 바뀌었으면 거절한다", async () => {
  const db = await seeded();
  await db.exec(`insert into public.site_visibility_checks (property_id, item_key, status, code, where_label, count, first_seen, last_seen, plan_date, excluded, excluded_by)
    values ('${P}', '큰 제목', 'bad', 'h1_multiple', '/', 2, '2026-12-14', '2026-12-22', '2026-12-28', true, '총관리자'),
           ('${P}', '제목', 'ok', 'title_ok', '', null, '2026-12-01', '2026-12-22', null, false, null)`);
  const token = await begin(db);
  const check = (item_key, status, code, extra = {}) => ({ item_key, status, code, where_label: "", count: null, first_seen: "2026-12-23", last_seen: "2026-12-23", ...extra });
  const apply = (rows, host = "example-a.co.kr", using = token) => one(db, `select public.site_visibility_apply_checks('${P}', '${using}', '${host}', '${json(rows)}'::jsonb) as ok`);
  const rows = async () => (await db.query(`select item_key, status, code, first_seen::text, last_seen::text, plan_date::text, excluded, excluded_by from public.site_visibility_checks where property_id = '${P}' order by item_key`)).rows.map((row) => ({ ...row }));
  assert.equal((await apply([check("큰 제목", "unknown", "h1_unknown"), check("제목", "bad", "title_missing", { where_label: "/faq", count: 1 }), check("접속", "ok", "access_ok")])).ok, true);
  assert.deepEqual(await rows(), [
    { item_key: "접속", status: "ok", code: "access_ok", first_seen: "2026-12-23", last_seen: "2026-12-23", plan_date: null, excluded: false, excluded_by: null },
    { item_key: "제목", status: "bad", code: "title_missing", first_seen: "2026-12-23", last_seen: "2026-12-23", plan_date: null, excluded: false, excluded_by: null },
    // 고칠 것은 '확인 못 함'에 덮이지 않는다(마지막 확인일까지 그대로). 제외 표시·예정일도 그대로다.
    { item_key: "큰 제목", status: "bad", code: "h1_multiple", first_seen: "2026-12-14", last_seen: "2026-12-22", plan_date: "2026-12-28", excluded: true, excluded_by: "총관리자" },
  ]);
  assert.equal((await prop(db)).checked, true);
  // 고쳐졌으면 정상으로 바뀌되 제외 표시·예정일 칸은 그대로
  assert.equal((await apply([check("큰 제목", "ok", "h1_ok")])).ok, true);
  assert.deepEqual((await rows())[2], { item_key: "큰 제목", status: "ok", code: "h1_ok", first_seen: "2026-12-23", last_seen: "2026-12-23", plan_date: "2026-12-28", excluded: true, excluded_by: "총관리자" });
  // 주소가 바뀌었거나 표가 남의 것이면 거절
  assert.equal((await apply([check("접속", "bad", "access_down")], "other.example.com")).ok, false);
  assert.equal((await one(db, `select public.site_visibility_apply_checks('${P}', gen_random_uuid(), 'example-a.co.kr', '${json([check("접속", "bad", "access_down")])}'::jsonb) as ok`)).ok, false);
  assert.equal((await rows())[0].status, "ok");
  assert.ok(await fails(db, `select public.site_visibility_apply_checks('${P}', '${token}', 'example-a.co.kr', '${json([check("접속", "warn", "x")])}'::jsonb)`, /site_visibility_checks_status/u));
});

test("AI 기록·질문: 저장과 지우기가 한 묶음이라 실패하면 지우려던 것도 남는다", async () => {
  const db = await seeded();
  await db.exec(`insert into public.ai_answer_logs (property_id, asked_on, ai, question, named, cited) values
    ('${P}', '2026-12-22', 'chatgpt', '질문 하나', true, false), ('${P}', '2026-12-22', 'gemini', '질문 하나', false, false),
    ('${P}', '2026-12-21', 'chatgpt', '질문 하나', true, true)`);
  const save = (rows, pairs) => one(db, `select public.site_visibility_save_logs('${P}', '2026-12-22', '${json(rows)}'::jsonb, '${json(pairs)}'::jsonb) as removed`);
  const logs = async () => (await db.query(`select asked_on::text as day, ai, question, named, cited, cite_url from public.ai_answer_logs where property_id = '${P}' order by asked_on, ai, question`)).rows.map((row) => `${row.day} ${row.ai} ${row.question} ${row.named ? "이름" : "-"} ${row.cited ? "출처" : "-"} ${row.cite_url}`);
  const out = await save(
    [{ ai: "chatgpt", question: "질문 하나", named: false, cited: true, cite_url: "https://example-a.co.kr/faq", method: "manual" }, { ai: "naver", question: "질문 둘", named: true, cited: false }],
    [{ ai: "gemini", question: "질문 하나" }, { ai: "perplexity", question: "없는 줄" }]);
  assert.deepEqual(out.removed, [{ ai: "gemini", question: "질문 하나" }]);
  assert.deepEqual(await logs(), [
    "2026-12-21 chatgpt 질문 하나 이름 출처 ",
    "2026-12-22 chatgpt 질문 하나 - 출처 https://example-a.co.kr/faq",
    "2026-12-22 naver 질문 둘 이름 - ",
  ]);
  // 새 기록 하나가 틀리면(모르는 AI) 지우기까지 취소된다
  assert.ok(await fails(db, `select public.site_visibility_save_logs('${P}', '2026-12-22', '${json([{ ai: "copilot", question: "질문" }])}'::jsonb, '${json([{ ai: "naver", question: "질문 둘" }])}'::jsonb)`, /ai_answer_logs_ai/u));
  assert.equal((await logs()).length, 3);

  const replace = (questions) => db.exec(`select public.site_visibility_replace_questions('${P}', '${json(questions)}'::jsonb)`);
  const questions = async () => (await db.query(`select position, question from public.site_visibility_questions where property_id = '${P}' order by position`)).rows.map((row) => `${row.position}:${row.question}`);
  await replace(["가", "나", "다"]);
  await replace(["나", "가"]);
  assert.deepEqual(await questions(), ["1:나", "2:가"], "자리를 바꿔도 겹치지 않는다");
  await replace(["나"]);
  assert.deepEqual(await questions(), ["1:나"], "같은 질문이 두 번 남지 않는다");
  assert.ok(await fails(db, `select public.site_visibility_replace_questions('${P}', '${json(["1", "2", "3", "4", "5", "6"])}'::jsonb)`, /site_visibility_questions_position/u));
  assert.deepEqual(await questions(), ["1:나"], "여섯 개는 거절되고 옛 목록이 그대로다");
  await replace([]);
  assert.deepEqual(await questions(), []);
});

test("주소 바꾸기: 옛 주소의 점검 결과·목록을 같은 묶음에서 지우고, 실패하면 아무것도 지우지 않는다", async () => {
  const db = await seeded();
  await db.exec(`
    insert into public.site_visibility_properties (label, site_host) values ('우리 홈페이지', 'taken.example.com');
    insert into public.site_visibility_checks (property_id, item_key, status, first_seen, last_seen, excluded) values ('${P}', '제목', 'bad', '2026-12-20', '2026-12-23', true);
    insert into public.site_visibility_items (property_id, kind, rank, name, range_start, range_end) values ('${P}', 'page', 1, '/', '2026-11-23', '2026-12-20');
    insert into public.site_visibility_changes (property_id, work_date, title) values ('${P}', '2026-12-19', '작업');
    insert into public.site_visibility_questions (property_id, position, question) values ('${P}', 1, '질문');
    update public.site_visibility_properties set checked_at = now(), check_tried_at = now(), items_at = now() where id = '${P}';`);
  const count = async (table) => (await one(db, `select count(*)::int as n from public.${table} where property_id = '${P}'`)).n;
  // 이미 있는 주소로는 못 바꾼다 → 점검 결과가 그대로 남는다
  assert.ok(await fails(db, `select public.site_visibility_change_address('${P}', 'taken.example.com', true)`, /site_visibility_properties_host_key/u));
  assert.deepEqual([await count("site_visibility_checks"), await count("site_visibility_items"), (await prop(db)).site_host], [1, 1, "example-a.co.kr"]);
  // www 만 다른 같은 홈페이지: 지우지 않는다
  const token = await begin(db);
  assert.equal((await one(db, `select public.site_visibility_change_address('${P}', 'www.example-a.co.kr', false) as ok`)).ok, true);
  assert.deepEqual([await count("site_visibility_checks"), (await prop(db)).checked, (await prop(db)).busy_token], [1, true, null]);
  // 돌고 있던 점검의 저장은 거절된다(작업 표가 무효)
  assert.equal((await one(db, `select public.site_visibility_apply_checks('${P}', '${token}', 'www.example-a.co.kr', '[]'::jsonb) as ok`)).ok, false);
  // 다른 홈페이지로: 점검 결과·목록·점검 시각을 지우고 작업·질문은 남긴다
  assert.equal((await one(db, `select public.site_visibility_change_address('${P}', 'new.example.com', true) as ok`)).ok, true);
  const after = await prop(db);
  assert.deepEqual(
    [await count("site_visibility_checks"), await count("site_visibility_items"), await count("site_visibility_changes"), await count("site_visibility_questions"), after.site_host, after.checked, after.check_tried, after.has_items],
    [0, 0, 1, 1, "new.example.com", false, false, false]);
  assert.equal((await one(db, `select public.site_visibility_change_address(gen_random_uuid(), 'x.example.com', true) as ok`)).ok, false);
});
