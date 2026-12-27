-- 적용 확인문: supabase/migrations/20261227120000_site_visibility_ai_auto.sql 이 제대로 들어갔는지 본다(읽기만 한다).
-- 정상: tables = 3, rls_on = 3, open_grants = 0, account_table = 1. 되돌린 뒤에는 tables = 0.
select
  (select count(*) from pg_tables
    where schemaname = 'public'
      and tablename in ('site_visibility_ai_settings', 'site_visibility_ai_asks', 'site_visibility_ai_account')) as tables,
  (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relrowsecurity and c.relforcerowsecurity
      and c.relname in ('site_visibility_ai_settings', 'site_visibility_ai_asks', 'site_visibility_ai_account')) as rls_on,
  (select count(*) from information_schema.role_table_grants
    where table_schema = 'public' and grantee in ('anon', 'authenticated', 'PUBLIC')
      and table_name in ('site_visibility_ai_settings', 'site_visibility_ai_asks', 'site_visibility_ai_account')) as open_grants,
  (select count(*) from pg_tables
    where schemaname = 'public' and tablename = 'site_visibility_ai_account') as account_table;
