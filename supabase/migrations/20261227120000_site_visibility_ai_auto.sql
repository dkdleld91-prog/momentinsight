-- 2026-12-27: '검색·AI 노출' 챗GPT·제미나이 매일 묻기(대표 승인 2026-12-27). 정해 둔 질문을 수집 업체를 거쳐 하루 두 번(오전·오후) 묻고,
-- 받은 답에 업체 이름이 나왔는지를 쌓는다. 표 3개를 새로 만든다. 기존 표·기존 자료는 건드리지 않는다.
-- 모든 표는 service_role 전용이다(RLS 켬, 정책 없음). 화면은 서버 함수(총관리자 세션 검사)를 거쳐서만 읽는다.
-- 홈페이지를 지우면 그 홈페이지의 설정·요청·답도 함께 지워진다(on delete cascade).
-- 다시 실행해도 안전하다(if not exists). 서버 코드보다 먼저 실행해도 아무 일도 일어나지 않는다(아무 곳도 켜져 있지 않다).
begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- 1. 홈페이지마다의 설정: 답에서 찾는 이름(1~5개)과 켜짐 상태. 줄이 없으면 '꺼짐'이다.
create table if not exists public.site_visibility_ai_settings (
  property_id uuid primary key references public.site_visibility_properties(id) on delete cascade,
  names jsonb not null default '[]'::jsonb,
  state text not null default 'off',
  stopped_on date,
  started_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint site_visibility_ai_settings_state check (state in ('off', 'on', 'stopped')),
  constraint site_visibility_ai_settings_names check (jsonb_typeof(names) = 'array' and jsonb_array_length(names) <= 5),
  -- 켜진 곳에는 찾는 이름이 있어야 한다(이름 없이 묻기만 하는 상태를 막는다).
  constraint site_visibility_ai_settings_on_names check (state <> 'on' or (jsonb_typeof(names) = 'array' and jsonb_array_length(names) >= 1))
);

-- 2. 요청 하나 = 한 줄. 보내기 전에 줄을 먼저 만든다: 같은 (홈페이지·날짜·오전/오후·AI·질문·회차)는 한 줄뿐이라
--    정기 실행이 겹쳐도 같은 요청이 두 번 나가지 않는다(돈이 두 번 나가지 않는다). attempt 1 은 업체가 실패라고 확정한 것을 한 번 다시 보낸 것이다.
--    day 는 처음 요청한 한국 날짜다. 늦게 온 답도 요청한 날에 센다. 답 원문(answer)은 30일 뒤 비운다(숫자·요약은 남는다).
create table if not exists public.site_visibility_ai_asks (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.site_visibility_properties(id) on delete cascade,
  day date not null,
  slot text not null,
  ai text not null,
  question text not null,
  attempt smallint not null default 0,
  status text not null default 'queued',
  vendor_id text,
  cost numeric(10, 5) not null default 0,
  sent_at timestamptz,
  done_at timestamptz,
  named boolean,
  cited boolean,
  sources_ok boolean,
  model text,
  excerpt text,
  answer text,
  sources jsonb,
  brands jsonb,
  created_at timestamptz not null default now(),
  constraint site_visibility_ai_asks_once unique (property_id, day, slot, ai, question, attempt),
  constraint site_visibility_ai_asks_slot check (slot in ('am', 'pm')),
  constraint site_visibility_ai_asks_ai check (ai in ('chatgpt', 'gemini')),
  constraint site_visibility_ai_asks_attempt check (attempt in (0, 1)),
  constraint site_visibility_ai_asks_status check (status in ('queued', 'sent', 'done', 'failed', 'missed')),
  constraint site_visibility_ai_asks_text check (
    char_length(question) between 1 and 80 and (vendor_id is null or char_length(vendor_id) <= 80)
    and (model is null or char_length(model) <= 80) and (excerpt is null or char_length(excerpt) <= 200)
    and (answer is null or char_length(answer) <= 60000)),
  constraint site_visibility_ai_asks_cost check (cost >= 0),
  -- '보냄'에는 업체의 접수 번호가 있어야 한다(답을 받으러 갈 수 없는 '보냄'을 막는다).
  constraint site_visibility_ai_asks_sent check (status <> 'sent' or vendor_id is not null)
);
create index if not exists site_visibility_ai_asks_property_day
  on public.site_visibility_ai_asks (property_id, day desc);
create index if not exists site_visibility_ai_asks_open
  on public.site_visibility_ai_asks (created_at) where status in ('queued', 'sent');

-- 3. 충전 금액 상태(모든 홈페이지 공통, 한 줄). ok = 넉넉 / low = 3일 치 아래 / out = 하루 치 아래(그날부터 묻지 않는다).
--    run_until = 정기 실행이 쥐는 표(이 시각까지 다른 실행은 보내지 않는다 — 겹쳐 돈 실행이 상한을 넘겨 보내지 않게). 비어 있으면 아무도 쥐지 않았다.
create table if not exists public.site_visibility_ai_account (
  id smallint primary key default 1,
  balance numeric(12, 5),
  state text not null default 'ok',
  out_since date,
  checked_at timestamptz,
  run_until timestamptz,
  constraint site_visibility_ai_account_one check (id = 1),
  constraint site_visibility_ai_account_state check (state in ('ok', 'low', 'out'))
);
insert into public.site_visibility_ai_account (id) values (1) on conflict (id) do nothing;

-- 이 파일의 예전 판으로 표를 이미 만든 곳에서도 같은 모양이 되게 한다(없을 때만 더한다. 처음 실행하는 곳에서는 아무 일도 없다).
alter table public.site_visibility_ai_account add column if not exists run_until timestamptz;
do $$
begin
  if not exists (select from pg_constraint where conname = 'site_visibility_ai_settings_on_names' and conrelid = 'public.site_visibility_ai_settings'::regclass) then
    alter table public.site_visibility_ai_settings add constraint site_visibility_ai_settings_on_names
      check (state <> 'on' or (jsonb_typeof(names) = 'array' and jsonb_array_length(names) >= 1));
  end if;
  if not exists (select from pg_constraint where conname = 'site_visibility_ai_asks_sent' and conrelid = 'public.site_visibility_ai_asks'::regclass) then
    alter table public.site_visibility_ai_asks add constraint site_visibility_ai_asks_sent check (status <> 'sent' or vendor_id is not null);
  end if;
end;
$$;

-- 고친 시각 자동 기록(이미 있는 공용 함수 사용).
drop trigger if exists site_visibility_ai_settings_set_updated_at on public.site_visibility_ai_settings;
create trigger site_visibility_ai_settings_set_updated_at
  before update on public.site_visibility_ai_settings
  for each row execute function public.set_updated_at();

-- 권한: RLS 켬(정책 없음), 공개 역할 회수, service_role 만.
do $$
declare
  v_table text;
begin
  foreach v_table in array array['site_visibility_ai_settings', 'site_visibility_ai_asks', 'site_visibility_ai_account']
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
