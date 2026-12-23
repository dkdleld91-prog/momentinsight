-- 2026-12-23: '검색·AI 노출'(대표 승인 2026-12-23). 홈페이지가 구글 검색과 AI 답변에 나온 기록을
-- 광고주별(또는 우리 홈페이지)로 쌓는다. 표 7개를 새로 만든다. 기존 표·기존 자료는 건드리지 않는다.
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

notify pgrst, 'reload schema';

commit;
