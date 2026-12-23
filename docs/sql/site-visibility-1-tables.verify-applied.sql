-- '검색·AI 노출' 표 7개 적용 확인 (읽기 전용, Supabase SQL Editor 에서 실행).
-- 정상(적용 직후): tables = 7 | rls_on = 7 | open_to_public = 0 | functions = 10 | functions_open = 0 | properties = 0
-- tables 가 7보다 작거나 functions 가 10보다 작으면 마이그레이션 미적용이다. open_to_public·functions_open 이 0 이 아니면 공개 역할 권한이 남아 있다.
select
  (select count(*) from information_schema.tables
    where table_schema = 'public'
      and table_name in ('site_visibility_properties', 'site_visibility_daily', 'site_visibility_items',
        'site_visibility_checks', 'ai_answer_logs', 'site_visibility_questions', 'site_visibility_changes')) as tables,
  (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relrowsecurity and c.relforcerowsecurity
      and c.relname in ('site_visibility_properties', 'site_visibility_daily', 'site_visibility_items',
        'site_visibility_checks', 'ai_answer_logs', 'site_visibility_questions', 'site_visibility_changes')) as rls_on,
  (select count(*) from information_schema.role_table_grants
    where table_schema = 'public' and grantee in ('PUBLIC', 'anon', 'authenticated')
      and table_name in ('site_visibility_properties', 'site_visibility_daily', 'site_visibility_items',
        'site_visibility_checks', 'ai_answer_logs', 'site_visibility_questions', 'site_visibility_changes')) as open_to_public,
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname like 'site\_visibility\_%') as functions,
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname like 'site\_visibility\_%'
      and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))) as functions_open,
  (select count(*) from public.site_visibility_properties) as properties;
