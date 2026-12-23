-- 2026-12-23: '검색·AI 노출'(대표 승인 2026-12-23). 홈페이지가 구글 검색과 AI 답변에 나온 기록을
-- 광고주별(또는 우리 홈페이지)로 쌓는다. 표 7개와 그 표만 다루는 함수 8개를 새로 만든다. 기존 표·기존 자료는 건드리지 않는다.
-- 모든 표는 service_role 전용이다(RLS 켬, 정책 없음). 화면은 서버 함수(총관리자 세션 검사)를 거쳐서만 읽는다.
-- 광고주를 지우면 그 광고주의 홈페이지 기록도 함께 지워진다(clients → properties → 나머지, on delete cascade).
-- 다시 실행해도 안전하다(if not exists). 서버 코드보다 먼저 실행해도 아무 일도 일어나지 않는다.
begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- 1. 홈페이지 한 곳(구글 서치콘솔 속성 하나). client_id 가 비면 광고주가 아닌 우리 홈페이지다.
create table if not exists public.site_visibility_properties (
  id uuid primary key default gen_random_uuid(),
  client_id uuid references public.clients(id) on delete cascade,
  label text not null default '',
  site_host text not null,
  google_site text,
  google_kind text,
  state text not null default 'perm',
  error_code text,
  error_since date,
  is_public boolean not null default false,
  paused boolean not null default false,
  consent_by text,
  consent_at timestamptz,
  data_from date,
  final_through date,
  collected_at timestamptz,
  collect_tried_at timestamptz,
  items_at timestamptz,
  checked_at timestamptz,
  check_tried_at timestamptz,
  ai_seen boolean not null default false,
  ai_collected_at timestamptz,
  -- AI 숫자를 빠짐없이 받은 마지막 날. 전체 숫자(final_through)보다 뒤처지면 AI 는 '아직 받지 못함'으로 보인다.
  ai_final_through date,
  -- 작업 표: 수집·점검을 도는 실행 하나만 쥔다(크론과 손으로 누른 실행이 겹쳐도 한쪽만 저장한다). busy_until 이 지나면 다른 실행이 가져간다.
  busy_token uuid,
  busy_until timestamptz,
  connect_tried boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint site_visibility_properties_state check (state in ('perm', 'ok', 'error')),
  constraint site_visibility_properties_kind check (google_kind is null or google_kind in ('domain', 'prefix')),
  constraint site_visibility_properties_host check (site_host = lower(site_host) and char_length(site_host) between 4 and 253),
  constraint site_visibility_properties_label check (char_length(label) <= 60),
  constraint site_visibility_properties_owner check (client_id is not null or char_length(label) >= 1)
);
create unique index if not exists site_visibility_properties_client_key
  on public.site_visibility_properties (client_id) where client_id is not null;
create unique index if not exists site_visibility_properties_host_key
  on public.site_visibility_properties (site_host);

-- 2. 날짜별 숫자. 구글이 줄을 준 날만 저장한다. scope: all = 구글 검색 전체, ai = 그중 AI 답변.
create table if not exists public.site_visibility_daily (
  property_id uuid not null references public.site_visibility_properties(id) on delete cascade,
  day date not null,
  scope text not null,
  impressions integer not null default 0,
  clicks integer not null default 0,
  position numeric(9, 4),
  fetched_at timestamptz not null default now(),
  primary key (property_id, day, scope),
  constraint site_visibility_daily_scope check (scope in ('all', 'ai')),
  constraint site_visibility_daily_counts check (impressions >= 0 and clicks >= 0)
);

-- 3. 많이 나온 검색어·쪽. 주 1회 최근 28일 전체 기준으로 통째로 바꾼다.
create table if not exists public.site_visibility_items (
  property_id uuid not null references public.site_visibility_properties(id) on delete cascade,
  kind text not null,
  rank smallint not null,
  name text not null,
  impressions integer not null default 0,
  clicks integer not null default 0,
  position numeric(9, 4),
  range_start date not null,
  range_end date not null,
  primary key (property_id, kind, rank),
  constraint site_visibility_items_kind check (kind in ('query', 'page', 'ai_page')),
  constraint site_visibility_items_rank check (rank between 1 and 200),
  constraint site_visibility_items_name check (char_length(name) between 1 and 2048),
  constraint site_visibility_items_counts check (impressions >= 0 and clicks >= 0)
);

-- 4. 홈페이지 점검 결과. 항목(item_key)마다 한 줄. 제외 표시는 사람이 한다.
create table if not exists public.site_visibility_checks (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.site_visibility_properties(id) on delete cascade,
  item_key text not null,
  status text not null,
  code text not null default '',
  where_label text not null default '',
  count integer,
  first_seen date not null,
  last_seen date not null,
  plan_date date,
  excluded boolean not null default false,
  excluded_by text,
  excluded_at timestamptz,
  constraint site_visibility_checks_item unique (property_id, item_key),
  constraint site_visibility_checks_status check (status in ('bad', 'unknown', 'ok')),
  constraint site_visibility_checks_text check (
    char_length(item_key) between 1 and 40 and char_length(code) <= 60 and char_length(where_label) <= 120)
);

-- 5. AI 에게 직접 물어본 기록. 같은 날·같은 AI·같은 질문은 한 줄(다시 저장하면 덮어쓴다).
create table if not exists public.ai_answer_logs (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.site_visibility_properties(id) on delete cascade,
  asked_on date not null,
  ai text not null,
  question text not null,
  named boolean not null default false,
  cited boolean not null default false,
  cite_url text not null default '',
  method text not null default 'manual',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint ai_answer_logs_once unique (property_id, asked_on, ai, question),
  constraint ai_answer_logs_ai check (ai in ('chatgpt', 'perplexity', 'gemini', 'naver')),
  constraint ai_answer_logs_method check (method in ('manual', 'api')),
  constraint ai_answer_logs_text check (char_length(question) between 1 and 80 and char_length(cite_url) <= 300)
);
create index if not exists ai_answer_logs_property_day
  on public.ai_answer_logs (property_id, asked_on desc);

-- 6. 매주 물어볼 질문(홈페이지마다 5개까지). 질문을 빼도 지난 기록(5번 표)은 남는다.
create table if not exists public.site_visibility_questions (
  property_id uuid not null references public.site_visibility_properties(id) on delete cascade,
  position smallint not null,
  question text not null,
  primary key (property_id, position),
  constraint site_visibility_questions_position check (position between 1 and 5),
  constraint site_visibility_questions_text check (char_length(question) between 1 and 80)
);

-- 7. 작업 기록(한 일·할 일). 그래프에 작업한 날로 표시한다.
create table if not exists public.site_visibility_changes (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.site_visibility_properties(id) on delete cascade,
  work_date date not null,
  title text not null,
  url text not null default '',
  is_public boolean not null default true,
  done boolean not null default false,
  scheduled date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint site_visibility_changes_text check (char_length(title) between 1 and 60 and char_length(url) <= 300)
);
create index if not exists site_visibility_changes_property_day
  on public.site_visibility_changes (property_id, work_date);

-- 고친 시각 자동 기록(이미 있는 공용 함수 사용).
drop trigger if exists site_visibility_properties_set_updated_at on public.site_visibility_properties;
create trigger site_visibility_properties_set_updated_at
  before update on public.site_visibility_properties
  for each row execute function public.set_updated_at();
drop trigger if exists ai_answer_logs_set_updated_at on public.ai_answer_logs;
create trigger ai_answer_logs_set_updated_at
  before update on public.ai_answer_logs
  for each row execute function public.set_updated_at();
drop trigger if exists site_visibility_changes_set_updated_at on public.site_visibility_changes;
create trigger site_visibility_changes_set_updated_at
  before update on public.site_visibility_changes
  for each row execute function public.set_updated_at();

-- 8. 한 번에 저장하는 함수 8개. 함수 하나가 한 묶음이라 중간에 끊기면 전부 취소된다(반쯤 저장된 상태가 남지 않는다).
--    수집·점검 저장(apply_*)은 작업 표를 쥔 실행만 할 수 있다. 다룰 수 있는 것은 위의 표 7개뿐이다.

-- 작업 표를 쥔다. 다른 실행이 쥐고 있으면(만료 전) null.
create or replace function public.site_visibility_begin(p_property uuid, p_seconds integer)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_token uuid := gen_random_uuid();
begin
  update public.site_visibility_properties
     set busy_token = v_token,
         busy_until = now() + make_interval(secs => least(greatest(coalesce(p_seconds, 60), 10), 600))
   where id = p_property and (busy_until is null or busy_until < now());
  if not found then
    return null;
  end if;
  return v_token;
end;
$$;

-- 작업 표를 놓는다(내 표일 때만).
create or replace function public.site_visibility_end(p_property uuid, p_token uuid)
returns boolean
language plpgsql
set search_path = ''
as $$
begin
  update public.site_visibility_properties
     set busy_token = null, busy_until = null
   where id = p_property and busy_token = p_token;
  return found;
end;
$$;

-- 날짜별 숫자: 다시 읽은 확정 구간 [p_from, p_to] 를 통째로 바꿔 끼우고, 같은 묶음에서 확정일을 올린다.
-- 확정일은 뒤로 가지 않는다. 표를 잃었거나 구글 속성이 바뀌었으면 아무것도 바꾸지 않고 false.
create or replace function public.site_visibility_apply_daily(
  p_property uuid, p_token uuid, p_google_site text, p_scope text, p_from date, p_to date, p_rows jsonb)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  v_first date;
  v_any boolean;
begin
  if p_scope is null or p_scope not in ('all', 'ai') or p_from is null or p_to is null or p_from > p_to then
    raise exception 'site_visibility_apply_daily: bad scope or range' using errcode = '22023';
  end if;
  perform 1 from public.site_visibility_properties
   where id = p_property and busy_token = p_token and google_site is not distinct from p_google_site
     for update;
  if not found then
    return false;
  end if;

  delete from public.site_visibility_daily
   where property_id = p_property and scope = p_scope and day between p_from and p_to;
  insert into public.site_visibility_daily (property_id, day, scope, impressions, clicks, position)
  select p_property, r.day, p_scope, r.impressions, r.clicks, r.position
    from jsonb_to_recordset(coalesce(p_rows, '[]'::jsonb))
      as r(day date, impressions integer, clicks integer, position numeric)
   where r.day between p_from and p_to;

  select min(day), count(*) > 0 into v_first, v_any
    from public.site_visibility_daily
   where property_id = p_property and scope = p_scope and day between p_from and p_to;

  if p_scope = 'all' then
    update public.site_visibility_properties
       set final_through = greatest(final_through, p_to),
           data_from = least(data_from, v_first)
     where id = p_property;
  else
    update public.site_visibility_properties
       set ai_final_through = least(greatest(ai_final_through, p_to), coalesce(final_through, p_to)),
           ai_seen = ai_seen or v_any,
           ai_collected_at = now()
     where id = p_property;
  end if;
  return true;
end;
$$;

-- 많이 나온 검색어·쪽: 보낸 종류만 통째로 바꾼다(순위 = 배열 순서). p_done 이면 받은 시각을 적는다.
-- 표를 잃었거나 구글 속성이 바뀌었으면 아무것도 바꾸지 않고 false.
create or replace function public.site_visibility_apply_items(
  p_property uuid, p_token uuid, p_google_site text, p_lists jsonb, p_done boolean)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  v_kind text;
begin
  perform 1 from public.site_visibility_properties
   where id = p_property and busy_token = p_token and google_site is not distinct from p_google_site
     for update;
  if not found then
    return false;
  end if;

  for v_kind in select jsonb_object_keys(coalesce(p_lists, '{}'::jsonb)) loop
    if v_kind not in ('query', 'page', 'ai_page') then
      raise exception 'site_visibility_apply_items: bad kind' using errcode = '22023';
    end if;
    delete from public.site_visibility_items where property_id = p_property and kind = v_kind;
    insert into public.site_visibility_items
      (property_id, kind, rank, name, impressions, clicks, position, range_start, range_end)
    select p_property, v_kind, t.ord::smallint, r.name, r.impressions, r.clicks, r.position, r.range_start, r.range_end
      from jsonb_array_elements(p_lists -> v_kind) with ordinality as t(item, ord)
     cross join lateral jsonb_to_record(t.item)
        as r(name text, impressions integer, clicks integer, position numeric, range_start date, range_end date);
  end loop;

  if coalesce(p_done, false) then
    update public.site_visibility_properties set items_at = now() where id = p_property;
  end if;
  return true;
end;
$$;

-- 홈페이지 점검 결과: 보낸 칸만 바꾼다(제외 표시·예정일은 그대로). '확인 못 함'은 저장된 '고칠 것'을 덮지 않는다.
-- 표를 잃었거나 주소가 바뀌었으면 아무것도 바꾸지 않고 false.
create or replace function public.site_visibility_apply_checks(p_property uuid, p_token uuid, p_site_host text, p_rows jsonb)
returns boolean
language plpgsql
set search_path = ''
as $$
begin
  perform 1 from public.site_visibility_properties
   where id = p_property and busy_token = p_token and site_host = p_site_host
     for update;
  if not found then
    return false;
  end if;

  insert into public.site_visibility_checks as c
    (property_id, item_key, status, code, where_label, count, first_seen, last_seen)
  select p_property, r.item_key, r.status, coalesce(r.code, ''), coalesce(r.where_label, ''), r.count, r.first_seen, r.last_seen
    from jsonb_to_recordset(coalesce(p_rows, '[]'::jsonb))
      as r(item_key text, status text, code text, where_label text, count integer, first_seen date, last_seen date)
  on conflict (property_id, item_key) do update
    set status = excluded.status, code = excluded.code, where_label = excluded.where_label,
        count = excluded.count, first_seen = excluded.first_seen, last_seen = excluded.last_seen
    where not (excluded.status = 'unknown' and c.status = 'bad');

  update public.site_visibility_properties set checked_at = now() where id = p_property;
  return true;
end;
$$;

-- AI 에게 물어본 기록: 그날 기록 저장과 지우기를 한 묶음으로. 지운 줄을 돌려준다.
create or replace function public.site_visibility_save_logs(p_property uuid, p_day date, p_rows jsonb, p_delete jsonb)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_removed jsonb;
begin
  insert into public.ai_answer_logs as l (property_id, asked_on, ai, question, named, cited, cite_url, method)
  select p_property, p_day, r.ai, r.question, coalesce(r.named, false), coalesce(r.cited, false),
         coalesce(r.cite_url, ''), coalesce(r.method, 'manual')
    from jsonb_to_recordset(coalesce(p_rows, '[]'::jsonb))
      as r(ai text, question text, named boolean, cited boolean, cite_url text, method text)
  on conflict (property_id, asked_on, ai, question) do update
    set named = excluded.named, cited = excluded.cited, cite_url = excluded.cite_url, method = excluded.method;

  with gone as (
    delete from public.ai_answer_logs as l
     using jsonb_to_recordset(coalesce(p_delete, '[]'::jsonb)) as d(ai text, question text)
     where l.property_id = p_property and l.asked_on = p_day and l.ai = d.ai and l.question = d.question
    returning l.ai, l.question)
  select coalesce(jsonb_agg(jsonb_build_object('ai', gone.ai, 'question', gone.question)), '[]'::jsonb)
    into v_removed from gone;
  return v_removed;
end;
$$;

-- 매주 물어볼 질문: 통째로 바꾼다(자리 = 배열 순서).
create or replace function public.site_visibility_replace_questions(p_property uuid, p_questions jsonb)
returns void
language plpgsql
set search_path = ''
as $$
begin
  delete from public.site_visibility_questions where property_id = p_property;
  insert into public.site_visibility_questions (property_id, position, question)
  select p_property, t.ord::smallint, t.question
    from jsonb_array_elements_text(coalesce(p_questions, '[]'::jsonb)) with ordinality as t(question, ord);
end;
$$;

-- 주소 바꾸기: p_clear 면 옛 주소의 점검 결과·목록을 같은 묶음에서 지운다. 돌고 있던 실행의 작업 표도 무효로 한다.
create or replace function public.site_visibility_change_address(p_property uuid, p_site_host text, p_clear boolean)
returns boolean
language plpgsql
set search_path = ''
as $$
begin
  perform 1 from public.site_visibility_properties where id = p_property for update;
  if not found then
    return false;
  end if;
  if coalesce(p_clear, false) then
    delete from public.site_visibility_checks where property_id = p_property;
    delete from public.site_visibility_items where property_id = p_property;
    update public.site_visibility_properties
       set site_host = p_site_host, checked_at = null, check_tried_at = null, items_at = null,
           busy_token = null, busy_until = null
     where id = p_property;
  else
    update public.site_visibility_properties
       set site_host = p_site_host, busy_token = null, busy_until = null
     where id = p_property;
  end if;
  return true;
end;
$$;


-- 권한: RLS 켬(정책 없음), 공개 역할 회수, service_role 만.
do $$
declare
  v_table text;
begin
  foreach v_table in array array[
    'site_visibility_properties', 'site_visibility_daily', 'site_visibility_items', 'site_visibility_checks',
    'ai_answer_logs', 'site_visibility_questions', 'site_visibility_changes']
  loop
    execute format('alter table public.%I enable row level security', v_table);
    execute format('alter table public.%I force row level security', v_table);
    execute format('revoke all on table public.%I from public, anon, authenticated', v_table);
    execute format('grant select, insert, update, delete on table public.%I to service_role', v_table);
  end loop;
end;
$$;

-- 함수도 service_role 만 부를 수 있다(새 함수는 기본이 '누구나 실행'이라 명시해서 회수한다).
revoke all on function public.site_visibility_begin(uuid, integer) from public, anon, authenticated;
revoke all on function public.site_visibility_end(uuid, uuid) from public, anon, authenticated;
revoke all on function public.site_visibility_apply_daily(uuid, uuid, text, text, date, date, jsonb) from public, anon, authenticated;
revoke all on function public.site_visibility_apply_items(uuid, uuid, text, jsonb, boolean) from public, anon, authenticated;
revoke all on function public.site_visibility_apply_checks(uuid, uuid, text, jsonb) from public, anon, authenticated;
revoke all on function public.site_visibility_save_logs(uuid, date, jsonb, jsonb) from public, anon, authenticated;
revoke all on function public.site_visibility_replace_questions(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.site_visibility_change_address(uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.site_visibility_begin(uuid, integer) to service_role;
grant execute on function public.site_visibility_end(uuid, uuid) to service_role;
grant execute on function public.site_visibility_apply_daily(uuid, uuid, text, text, date, date, jsonb) to service_role;
grant execute on function public.site_visibility_apply_items(uuid, uuid, text, jsonb, boolean) to service_role;
grant execute on function public.site_visibility_apply_checks(uuid, uuid, text, jsonb) to service_role;
grant execute on function public.site_visibility_save_logs(uuid, date, jsonb, jsonb) to service_role;
grant execute on function public.site_visibility_replace_questions(uuid, jsonb) to service_role;
grant execute on function public.site_visibility_change_address(uuid, text, boolean) to service_role;

notify pgrst, 'reload schema';

commit;
