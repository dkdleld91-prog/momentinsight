// 가벼운 수집 시험이 함께 쓰는 시험용 DB(PGlite). 실제 표 · 방아쇠 · 제약을 앞의 모든 마이그레이션으로 만든다.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

const directory = new URL("../../supabase/migrations/", import.meta.url);
const files = readdirSync(directory).filter((name) => /^\d{14}_.+\.sql$/u.test(name)).sort();
const read = (name) => readFileSync(new URL(name, directory), "utf8");
// 시험용 DB 는 쉴 때마다 10초짜리 알람을 건다. 시험이 시계를 돌리면 그 알람이 끝없이 다시 걸려 프로그램이 닫히지 않으므로, 이 알람만 기다리지 않게 한다.
const setTimer = globalThis.setTimeout;
globalThis.setTimeout = (handler, milliseconds, ...rest) => {
  const timer = setTimer(handler, milliseconds, ...rest);
  if (/__setitimer_js/u.test(new Error().stack)) timer.unref();
  return timer;
};
const LIGHT = "20261230120000_naver_shopping_light_collection.sql";
const RUNTIME = files.filter((name) => /_naver_shopping_runtime_1_1_\d+_/u.test(name)).at(-1);

// 표 · 제약 · 방아쇠는 앞의 모든 파일을 차례로 얹어 만든다. 그날의 운영 상태를 요구하는 파일(런타임 고정 등)은 건너뛰고
// 필요한 함수만 아래에서 마지막 판으로 얹는다.
const BASE = files.filter((name) => name < LIGHT);
function latestFunction(name) {
  let latest = "";
  const pattern = new RegExp(`create or replace function public\\.${name}\\([\\s\\S]*?\\n\\$\\$;`, "giu");
  for (const file of files) for (const match of read(file).matchAll(pattern)) latest = match[0];
  assert.ok(latest, name);
  return latest;
}
const progressSql = latestFunction("mi_report_naver_shopping_worker_progress");
export const runtimeVersion = progressSql.match(/expected_runtime_version constant text := '([^']+)'/iu)[1];
// 총관리자의 [테스트 1건 검증]이 받아 주는 추적(함수에 적힌 검색어 · 상품번호)
const probeSql = latestFunction("mi_request_naver_shopping_worker_probe");
export const probeTarget = {
  keyword: probeSql.match(/'g'\) = '([^']+)'/u)[1],
  productId: probeSql.match(/product_id = '(\d+)'/u)[1],
};
export const runtimeFingerprint = progressSql.match(/expected_runtime_fingerprint constant text :=\s*'([a-f0-9]{64})'/iu)[1];

// 런타임 고정 파일은 앞 판의 값이 적힌 쉬는 줄을 요구한다. 운영에서 차례로 배포된 것과 같게, 그 파일이 바라는 앞 판을 먼저 적어 준다.
async function pinRuntime(db, sql) {
  const version = sql.match(/runtime_version is distinct from '(\d+\.\d+\.\d+)'/u)?.[1];
  const fingerprint = sql.match(/runtime_fingerprint is distinct from\s+'([a-f0-9]{64})'/u)?.[1];
  if (!version || !fingerprint) return;
  await db.query(`update public.naver_shopping_worker_coordination set runtime_version = $1, runtime_fingerprint = $2 where lane_key = 'global'`, [version, fingerprint]);
  if (!(await db.query("select to_regclass('public.naver_shopping_finite_window_targets') as made")).rows[0].made) return;
  await db.exec("alter table public.naver_shopping_finite_window_targets drop constraint if exists naver_shopping_finite_window_targets_runtime_version_check");
  await db.query("update public.naver_shopping_finite_window_targets set runtime_version = $1, runtime_fingerprint = $2", [version, fingerprint]);
}

let shared;
export async function database() {
  if (!shared) {
    const db = new PGlite({ extensions: { pgcrypto } });
    await db.exec(`
      create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
      create schema auth; create table auth.users(id uuid primary key, email text, raw_user_meta_data jsonb, raw_app_meta_data jsonb, created_at timestamptz default now());
      create function auth.uid() returns uuid language sql stable as 'select null::uuid';
      create function auth.jwt() returns jsonb language sql stable as 'select null::jsonb';
      create schema extensions; create extension pgcrypto with schema extensions;
      create schema storage; create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
      create table storage.objects(id uuid, bucket_id text, name text, owner uuid, metadata jsonb);
      create function storage.foldername(name text) returns text[] language sql immutable as $x$ select string_to_array(name, '/') $x$;
      create function public.rls_auto_enable() returns event_trigger language plpgsql as $x$ begin end $x$;
      create function auth.role() returns text language sql stable as 'select null::text';
      grant usage on schema public to anon, authenticated, service_role;`);
    const skipped = [];
    for (const name of BASE) {
      await pinRuntime(db, read(name));
      try { await db.exec(read(name).replace(/create extension[^;]*;/giu, "")); } catch (error) { skipped.push(`${name}: ${error.message}`); await db.exec("rollback").catch(() => {}); }
    }
    for (const name of ["mi_claim_naver_shopping_worker_lane", "mi_stop_naver_shopping_worker", "mi_request_naver_shopping_worker_probe", "mi_load_naver_shopping_worker_catalog_history"]) await db.exec(latestFunction(name));
    await db.exec(progressSql);
    await db.exec(read(LIGHT));
    // 두 번 돌려도 같다
    await db.exec(read(LIGHT));
    if (process.env.MI_TEST_VERBOSE) console.log(skipped.join("\n"));
    shared = { db, skipped };
  }
  await shared.db.exec("truncate public.naver_shopping_light_runs, public.naver_rank_snapshots, public.naver_rank_trackers, public.naver_shopping_scheduler_events, public.naver_shopping_worker_runs, public.naver_shopping_worker_coordination cascade; insert into public.naver_shopping_worker_coordination(lane_key) values ('global')");
  // 런타임 이름표는 시험마다 앞 판에서 시작한다.
  await shared.db.exec("alter table public.naver_shopping_finite_window_targets drop constraint if exists naver_shopping_finite_window_targets_runtime_version_check");
  await shared.db.query("update public.naver_shopping_finite_window_targets set runtime_version = $1, runtime_fingerprint = $2", [priorRuntime.version, priorRuntime.fingerprint]);
  return shared.db;
}
export const migrateAgain = async () => shared.db.exec(read(LIGHT));
// 배포 때처럼 서버를 새 판으로 바꾼 뒤 실행하는 파일. 앞 판이 남긴 상태를 스스로 확인하므로 시험이 그 상태를 먼저 만든다.
const apply = async (sql) => shared.db.exec(sql).catch(async (error) => { await shared.db.exec("rollback"); throw error; });
export const migrateRuntime = () => apply(read(RUNTIME));
export const rollbackRuntime = () => apply(readFileSync(new URL("../../docs/rollback-1.1.35-to-1.1.34.sql", import.meta.url), "utf8"));
export const priorRuntime = (() => { const [, version, fingerprint] = read(RUNTIME).match(/where runtime_version = '([^']+)'\s+and runtime_fingerprint = '([a-f0-9]{64})'/u); return { version, fingerprint }; })();
export const call = async (db, name, args) => {
  const keys = Object.keys(args);
  const { rows } = await db.query(`select public.${name}(${keys.map((key, i) => `${key} => $${i + 1}`).join(", ")}) as r`, keys.map((key) => args[key]));
  return rows[0].r;
};
