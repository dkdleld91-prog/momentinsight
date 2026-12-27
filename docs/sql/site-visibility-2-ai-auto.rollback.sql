-- ROLLBACK for supabase/migrations/20261227120000_site_visibility_ai_auto.sql
-- ('검색·AI 노출' 챗GPT·제미나이 매일 묻기의 표 3개 되돌리기. 대표가 Supabase SQL Editor 에서 되돌릴 때만 실행한다.)
-- 표를 지우면 그 안에 쌓인 설정·요청·받은 답이 모두 사라지고 되살릴 수 없다. 구글 숫자·점검·작업 기록 등 다른 표는 건드리지 않는다.
-- 권장 순서는 서버 코드를 먼저 되돌린 뒤 실행하는 것이다.
-- 되돌린 뒤 적용 확인문(docs/sql/site-visibility-2-ai-auto.verify-applied.sql)을 돌리면 tables = 0 이 정상이다.
begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

drop table if exists public.site_visibility_ai_asks;
drop table if exists public.site_visibility_ai_settings;
drop table if exists public.site_visibility_ai_account;

notify pgrst, 'reload schema';

commit;
