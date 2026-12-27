import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { PGlite } from "@electric-sql/pglite";

// '검색·AI 노출' 챗GPT·제미나이 매일 묻기의 표 3개(2026-12-27). 대표가 Supabase SQL Editor 에서 실행하는 원문을 실제 Postgres(PGlite)로
// 돌려 재실행 안전·권한·제약·한 요청 한 줄·홈페이지 삭제 시 함께 삭제·되돌리기·확인문을 확인한다. 이름·질문은 지어낸 예시만 쓴다.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), "utf8");
const BASE = read("supabase", "migrations", "20261223120000_site_visibility.sql");
const MIGRATION_PATH = path.join(root, "supabase", "migrations", "20261227120000_site_visibility_ai_auto.sql");
const migration = fs.readFileSync(MIGRATION_PATH, "utf8");
const ROLLBACK = read("docs", "sql", "site-visibility-2-ai-auto.rollback.sql");
const VERIFY = read("docs", "sql", "site-visibility-2-ai-auto.verify-applied.sql");
const TABLES = ["site_visibility_ai_settings", "site_visibility_ai_asks", "site_visibility_ai_account"];
const P = "10000000-0000-4000-8000-000000000001";
const P2 = "10000000-0000-4000-8000-000000000002";

async function freshDb() {
  const db = new PGlite();
  // 운영 DB 에 이미 있는 것 가운데 두 마이그레이션이 기대는 것만 둔다(광고주 표, 공용 함수, 역할).
  await db.exec(`
    do $$ begin
      if not exists (select from pg_roles where rolname = 'anon') then create role anon; end if;
      if not exists (select from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
      if not exists (select from pg_roles where rolname = 'service_role') then create role service_role; end if;
    end $$;
    create table public.clients (id uuid primary key default gen_random_uuid(), name text not null);
    create or replace function public.set_updated_at() returns trigger language plpgsql as $f$
    begin new.updated_at = now(); return new; end; $f$;
  `);
  await db.exec(BASE);
  await db.exec(`insert into public.site_visibility_properties (id, label, site_host, state) values
    ('${P}', '우리 홈페이지', 'example-a.co.kr', 'perm'), ('${P2}', '예시 홈페이지', 'example-b.co.kr', 'perm')`);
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
const count = async (db, table, where = "true") => (await db.query(`select count(*)::int as n from public.${table} where ${where}`)).rows[0].n;
const ask = (values = "") => `insert into public.site_visibility_ai_asks (property_id, day, slot, ai, question${values ? ", " : ""}${values.split("=")[0]}) values ('${P}', '2026-12-28', 'am', 'chatgpt', '강남 치과 추천해줘'${values ? `, ${values.split("=")[1]}` : ""})`;

test("원문: docs/sql 사본과 같고 한 묶음이며, 새 표 3개만 만들고 다른 표는 건드리지 않는다", () => {
  assert.ok(fs.readFileSync(path.join(root, "docs", "sql", "site-visibility-2-ai-auto.sql")).equals(fs.readFileSync(MIGRATION_PATH)), "docs/sql 사본이 마이그레이션과 다르다");
  assert.match(migration, /^begin;$/mu);
  assert.match(migration, /^commit;\s*$/mu);
  assert.doesNotMatch(migration, /naver_|coupang_|drop table|truncate|delete from/iu);
  // 권한을 바꾸는 문장은 새 표 3개를 도는 묶음 하나뿐이다(다른 표의 권한·RLS 를 건드리지 않는다).
  assert.deepEqual([...migration.matchAll(/alter table public\.(\S+)/gu)].map((match) => match[1]),
    ["site_visibility_ai_account", "site_visibility_ai_settings", "site_visibility_ai_asks", "%I", "%I"], "새 표 3개에만 손댄다");
  assert.match(migration, /foreach v_table in array array\['site_visibility_ai_settings', 'site_visibility_ai_asks', 'site_visibility_ai_account'\]/u);
  assert.deepEqual([...migration.matchAll(/create table if not exists public\.(\w+)/gu)].map((match) => match[1]), TABLES);
  // 되돌리기는 이 표 3개만 지운다.
  assert.deepEqual([...ROLLBACK.matchAll(/drop table if exists public\.(\w+)/gu)].map((match) => match[1]).sort(), [...TABLES].sort());
  // 업체 이름·열쇠 같은 값은 SQL 에 없다.
  assert.doesNotMatch(migration + ROLLBACK + VERIFY, /dataforseo|password|secret|api[_-]?key/iu);
});

test("두 번 실행해도 안전하고 표 3개가 service_role 전용이다. 서버 코드보다 먼저 실행해도 켜진 곳이 없다", async () => {
  const db = await freshDb();
  await db.exec(migration);
  await db.exec(`update public.site_visibility_ai_account set state = 'low', balance = 0.5`);
  await db.exec(migration);
  assert.deepEqual({ ...(await db.query(VERIFY)).rows[0] }, { tables: 3, rls_on: 3, open_grants: 0, account_table: 1 });
  const grants = await db.query(`
    select table_name, string_agg(privilege_type, ',' order by privilege_type) as privileges
    from information_schema.role_table_grants
    where table_schema = 'public' and grantee = 'service_role' and table_name = any($1)
    group by table_name order by table_name`, [TABLES]);
  assert.equal(grants.rows.length, 3);
  for (const row of grants.rows) assert.equal(row.privileges, "DELETE,INSERT,SELECT,UPDATE", row.table_name);
  assert.equal((await db.query("select count(*)::int as n from pg_policies where tablename = any($1)", [TABLES])).rows[0].n, 0);
  assert.equal(await count(db, "site_visibility_ai_settings"), 0);
  assert.equal(await count(db, "site_visibility_ai_asks"), 0);
  // 다시 실행해도 충전 금액 상태 줄은 한 줄이고 값이 남는다.
  assert.deepEqual({ ...(await db.query("select id, state, balance::float8 as balance from public.site_visibility_ai_account")).rows[0] }, { id: 1, state: "low", balance: 0.5 });
});

test("제약: 상태·찾는 이름 5개·오전/오후·AI·회차·질문 길이·충전 금액 한 줄", async () => {
  const db = await freshDb();
  await db.exec(migration);
  await db.exec(`insert into public.site_visibility_ai_settings (property_id, names, state) values ('${P}', '["예시치과","Example Dental"]', 'on')`);
  assert.ok(await fails(db, `insert into public.site_visibility_ai_settings (property_id) values ('${P}')`, /duplicate key/u), "홈페이지마다 한 줄");
  assert.ok(await fails(db, `update public.site_visibility_ai_settings set state = 'paused'`, /site_visibility_ai_settings_state/u));
  assert.ok(await fails(db, `update public.site_visibility_ai_settings set names = '["1","2","3","4","5","6"]'`, /site_visibility_ai_settings_names/u));
  assert.ok(await fails(db, `update public.site_visibility_ai_settings set names = '{"a":1}'`, /site_visibility_ai_settings_/u));
  // 켜진 곳에는 찾는 이름이 있어야 한다. 꺼진 곳은 비어 있어도 된다.
  assert.ok(await fails(db, `update public.site_visibility_ai_settings set names = '[]'`, /site_visibility_ai_settings_on_names/u));
  assert.ok(await fails(db, `insert into public.site_visibility_ai_settings (property_id, state) values ('${P2}', 'on')`, /site_visibility_ai_settings_on_names/u));
  await db.exec(`insert into public.site_visibility_ai_settings (property_id) values ('${P2}')`);
  assert.ok(await fails(db, `insert into public.site_visibility_ai_settings (property_id) values ('20000000-0000-4000-8000-000000000009')`, /foreign key/u), "없는 홈페이지");
  // 고친 시각은 스스로 바뀐다.
  await db.exec(`update public.site_visibility_ai_settings set updated_at = '2026-01-01T00:00:00Z'`);
  await db.exec(`update public.site_visibility_ai_settings set state = 'stopped', stopped_on = '2026-12-28'`);
  assert.equal(await count(db, "site_visibility_ai_settings", `updated_at > '2026-06-01' and property_id = '${P}'`), 1);

  await db.exec(ask());
  assert.deepEqual({ ...(await db.query("select status, attempt, cost::float8 as cost, named, answer from public.site_visibility_ai_asks")).rows[0] },
    { status: "queued", attempt: 0, cost: 0, named: null, answer: null }, "새 줄은 '만들기만 함'이고 결과 칸은 비어 있다");
  for (const [sql, name] of [
    [`update public.site_visibility_ai_asks set slot = 'noon'`, "slot"],
    [`update public.site_visibility_ai_asks set ai = 'perplexity'`, "ai"],
    [`update public.site_visibility_ai_asks set attempt = 2`, "attempt"],
    [`update public.site_visibility_ai_asks set status = 'retry'`, "status"],
    [`update public.site_visibility_ai_asks set question = ''`, "text"],
    [`update public.site_visibility_ai_asks set question = repeat('가', 81)`, "text"],
    [`update public.site_visibility_ai_asks set excerpt = repeat('가', 201)`, "text"],
    [`update public.site_visibility_ai_asks set answer = repeat('가', 60001)`, "text"],
    [`update public.site_visibility_ai_asks set vendor_id = repeat('a', 81)`, "text"],
    [`update public.site_visibility_ai_asks set cost = -0.1`, "cost"],
  ]) {
    // eslint-disable-next-line no-await-in-loop
    assert.ok(await fails(db, sql, new RegExp(`site_visibility_ai_asks_${name}`, "u")), sql);
  }
  await db.exec(`update public.site_visibility_ai_asks set question = repeat('가', 80), answer = repeat('가', 60000), excerpt = repeat('가', 200)`);
  // '보냄'에는 업체의 접수 번호가 있어야 한다.
  assert.ok(await fails(db, `update public.site_visibility_ai_asks set status = 'sent'`, /site_visibility_ai_asks_sent/u));
  await db.exec(`update public.site_visibility_ai_asks set status = 'sent', vendor_id = 'task-1'`);
  // 실행 표: 비었거나 시각이 지났을 때만 한 문장으로 쥔다(서버의 lockAiRun 과 같은 조건).
  const lock = (now, until) => db.query(`update public.site_visibility_ai_account set run_until = $2 where id = 1 and (run_until is null or run_until < $1) returning id`, [now, until]);
  assert.equal((await lock("2026-12-28T00:00:00Z", "2026-12-28T00:03:30Z")).rows.length, 1);
  assert.equal((await lock("2026-12-28T00:01:00Z", "2026-12-28T00:04:30Z")).rows.length, 0, "다른 실행이 쥐고 있다");
  assert.equal((await lock("2026-12-28T00:03:31Z", "2026-12-28T00:07:00Z")).rows.length, 1, "시각이 지난 표는 쥘 수 있다");
  assert.ok(await fails(db, `insert into public.site_visibility_ai_account (id) values (2)`, /site_visibility_ai_account_one/u));
  assert.ok(await fails(db, `update public.site_visibility_ai_account set state = 'empty'`, /site_visibility_ai_account_state/u));
});

test("한 요청 한 줄: 같은 (홈페이지·날짜·오전/오후·AI·질문·회차)는 두 번 들어가지 않는다", async () => {
  const db = await freshDb();
  await db.exec(migration);
  await db.exec(ask());
  assert.ok(await fails(db, ask(), /site_visibility_ai_asks_once/u));
  // 겹쳐 돈 실행이 같은 요청을 넣으면 조용히 건너뛰고(서버가 쓰는 방식), 새로 만든 줄만 돌아온다.
  const again = await db.query(`${ask()} on conflict (property_id, day, slot, ai, question, attempt) do nothing returning id`);
  assert.equal(again.rows.length, 0);
  // 달라지면 다른 요청이다: 오후 · 제미나이 · 다른 질문 · 다시 보낸 것(회차 1) · 다른 홈페이지 · 다음 날
  await db.exec(ask().replace("'am'", "'pm'"));
  await db.exec(ask().replace("'chatgpt'", "'gemini'"));
  await db.exec(ask().replace("강남 치과 추천해줘", "임플란트 잘하는 곳 알려줘"));
  await db.exec(ask("attempt=1"));
  await db.exec(ask().replace(P, P2));
  await db.exec(ask().replace("2026-12-28", "2026-12-29"));
  assert.equal(await count(db, "site_visibility_ai_asks"), 7);
  // 상태가 기대한 값일 때만 고친다(서버의 updateAiAsk): 이미 끝난 줄은 늦게 온 실행이 덮지 못한다.
  await db.exec(`update public.site_visibility_ai_asks set status = 'done', named = true where attempt = 1`);
  const late = await db.query(`update public.site_visibility_ai_asks set status = 'missed' where attempt = 1 and status = 'sent' returning id`);
  assert.equal(late.rows.length, 0);
});

test("홈페이지를 지우면 그 홈페이지의 설정·요청·답이 함께 지워지고 다른 곳과 충전 금액 상태는 남는다", async () => {
  const db = await freshDb();
  await db.exec(migration);
  for (const id of [P, P2]) {
    // eslint-disable-next-line no-await-in-loop
    await db.exec(`insert into public.site_visibility_ai_settings (property_id, names, state) values ('${id}', '["예시치과"]', 'on')`);
    // eslint-disable-next-line no-await-in-loop
    await db.exec(ask().replace(P, id));
  }
  await db.exec(`delete from public.site_visibility_properties where id = '${P}'`);
  assert.deepEqual([await count(db, "site_visibility_ai_settings"), await count(db, "site_visibility_ai_asks"), await count(db, "site_visibility_ai_account")], [1, 1, 1]);
  assert.equal(await count(db, "site_visibility_ai_asks", `property_id = '${P2}'`), 1);
});

test("되돌리기: 새 표 3개만 지우고 검색·AI 노출의 다른 표와 자료는 남는다. 다시 적용할 수 있다", async () => {
  const db = await freshDb();
  await db.exec(migration);
  await db.exec(ask());
  await db.exec(ROLLBACK);
  await db.exec(ROLLBACK);
  assert.deepEqual({ ...(await db.query(VERIFY)).rows[0] }, { tables: 0, rls_on: 0, open_grants: 0, account_table: 0 });
  assert.equal(await count(db, "site_visibility_properties"), 2, "홈페이지 표는 그대로다");
  await db.exec(migration);
  assert.deepEqual({ ...(await db.query(VERIFY)).rows[0] }, { tables: 3, rls_on: 3, open_grants: 0, account_table: 1 });
  assert.equal(await count(db, "site_visibility_ai_asks"), 0);
});

test("이 파일의 예전 판으로 표를 만든 곳에서 다시 실행하면 빠진 칸·제약만 더해진다(자료는 그대로)", async () => {
  const db = await freshDb();
  // 예전 판: 실행 표 칸(run_until)과 두 제약이 없던 모양.
  const old = migration
    .replace("  run_until timestamptz,\n", "")
    .replace(/,\n  -- 켜진 곳에는[^\n]*\n  constraint site_visibility_ai_settings_on_names[^\n]*\n/u, "\n")
    .replace(/,\n  -- '보냄'에는[^\n]*\n  constraint site_visibility_ai_asks_sent[^\n]*\n/u, "\n")
    .replace(/-- 이 파일의 예전 판으로[\s\S]*?\$\$;\n/u, "");
  assert.notEqual(old, migration);
  await db.exec(old);
  const has = async () => ({
    column: (await db.query(`select count(*)::int as n from information_schema.columns where table_name = 'site_visibility_ai_account' and column_name = 'run_until'`)).rows[0].n,
    constraints: (await db.query(`select count(*)::int as n from pg_constraint where conname in ('site_visibility_ai_settings_on_names', 'site_visibility_ai_asks_sent')`)).rows[0].n,
  });
  assert.deepEqual(await has(), { column: 0, constraints: 0 });
  await db.exec(`insert into public.site_visibility_ai_settings (property_id, names, state) values ('${P}', '["예시치과"]', 'on')`);
  await db.exec(ask());
  await db.exec(migration);
  await db.exec(migration);
  assert.deepEqual(await has(), { column: 1, constraints: 2 });
  assert.deepEqual([await count(db, "site_visibility_ai_settings"), await count(db, "site_visibility_ai_asks")], [1, 1]);
  assert.ok(await fails(db, `update public.site_visibility_ai_settings set names = '[]'`, /site_visibility_ai_settings_on_names/u));
});
