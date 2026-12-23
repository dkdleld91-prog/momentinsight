import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { PGlite } from "@electric-sql/pglite";

// '검색·AI 노출' 표 7개(2026-12-23). 대표가 Supabase SQL Editor 에서 실행하는 원문을 실제 Postgres(PGlite)로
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
  assert.doesNotMatch(migration, /naver_|coupang_|drop table|truncate|delete from/iu);
  assert.doesNotMatch(fs.readFileSync(ROLLBACK, "utf8"), /naver_|coupang_|public\.clients/iu);
});

test("두 번 실행해도 안전하고 표 7개가 service_role 전용이다", async () => {
  const db = await freshDb();
  await db.exec(migration);
  await db.exec(migration);
  const verify = await db.query(fs.readFileSync(VERIFY, "utf8"));
  assert.deepEqual(
    { ...verify.rows[0] },
    { tables: 7, rls_on: 7, open_to_public: 0, properties: 0 },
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
  const clients = await db.query("select count(*)::int as n from public.clients");
  assert.equal(clients.rows[0].n, 2);
  await db.exec(migration);
  const again = await db.query(fs.readFileSync(VERIFY, "utf8"));
  assert.equal(again.rows[0].tables, 7);
});
