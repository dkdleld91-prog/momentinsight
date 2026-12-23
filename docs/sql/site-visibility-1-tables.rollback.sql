-- ROLLBACK for supabase/migrations/20261223120000_site_visibility.sql
-- ('검색·AI 노출' 표 7개와 함수 10개 되돌리기. 대표가 Supabase SQL Editor 에서 되돌릴 때만 실행한다.)
-- 표를 지우면 그 안에 쌓인 기록(구글 숫자, 점검 결과, AI 답변 기록, 질문, 작업 기록)이 모두 사라지고 되살릴 수 없다.
-- 다른 표(광고주, 순위, 일정 등)는 건드리지 않는다. 권장 순서는 서버 코드를 먼저 되돌린 뒤 실행하는 것이다.
-- 되돌린 뒤 적용 확인문(docs/sql/site-visibility-1-tables.verify-applied.sql)을 돌리면 tables = 0 이 정상이다.
begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

drop function if exists public.site_visibility_begin(uuid, integer);
drop function if exists public.site_visibility_end(uuid, uuid);
drop function if exists public.site_visibility_apply_daily(uuid, uuid, text, text, date, date, jsonb);
drop function if exists public.site_visibility_apply_items(uuid, uuid, text, jsonb, boolean);
drop function if exists public.site_visibility_apply_checks(uuid, uuid, text, jsonb);
drop function if exists public.site_visibility_save_logs(uuid, date, jsonb, jsonb);
drop function if exists public.site_visibility_replace_questions(uuid, jsonb);
drop function if exists public.site_visibility_change_address(uuid, text, text, boolean);
drop function if exists public.site_visibility_connect(uuid, text, text, jsonb);
drop function if exists public.site_visibility_patch_run(uuid, uuid, jsonb);

drop table if exists public.site_visibility_changes;
drop table if exists public.site_visibility_questions;
drop table if exists public.ai_answer_logs;
drop table if exists public.site_visibility_checks;
drop table if exists public.site_visibility_items;
drop table if exists public.site_visibility_daily;
drop table if exists public.site_visibility_properties;

notify pgrst, 'reload schema';

commit;
