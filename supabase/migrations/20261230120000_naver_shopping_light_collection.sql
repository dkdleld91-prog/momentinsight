-- 쇼핑 순위 '가벼운 수집' (2026-12-30 대표 승인).
-- 12-28 21:16 KST 부터 순위 기기 세 대가 모두 네이버 보안 확인에 막혔다. 그때까지는 하루 약 1,090쪽(7일 856묶음, 묶음마다
-- 8쪽 이상)을 열었다. 이제 한 키워드를 정한 깊이까지만, 찾으면 멈추며, 하루 한두 번만 연다(하루 약 94쪽).
--   · 지금 순위가 1~200위: 200위까지  · 그 밖: 80위까지, 일주일에 한 번은 300위까지(하루 7분의 1씩)
--   · 새로 넣은 추적 · 사람이 [300위까지 보기]를 누른 것: 300위까지(각각 하루 정한 수까지)
--
-- 규칙은 모두 이 파일의 함수가 지킨다. 순위 기기는 묻고 따르기만 한다.
--   시작(begin) → 쪽마다 열기 전에 허락(open) → 다 봤으면 저장(finish) / 안 되면 실패(fail). 한 번에 한 묶음뿐이다.
--   · 네이버가 보안 확인 · 접속 제한을 한 번이라도 보이면 light_halt_reason 을 적어 잠근다. 시간이 지나도 풀리지 않고,
--     총관리자가 고른 시험 1건(manual_canary)이 성공해야만 지워진다. 잠긴 동안은 시작도 열기도 허락하지 않는다.
--   · 연 쪽 수는 여는 순간 이 DB 가 센다. 기기가 적어 보낸 수로 돌려주지 않는다.
-- 예전 순환(cycle) · 보완(repair) · 조회(lookup) 함수와 300위 저장 함수, 지금까지의 순위와 기록은 건드리지 않는다
-- (되돌리기 = 앞 런타임 재배포).
begin;
set local lock_timeout = '15s';
-- 모든 함수가 이 줄을 먼저 잠근다. 배포도 같은 순서로 잠가 서로 엇갈려 멈추지 않게 한다.
select lane_key from public.naver_shopping_worker_coordination where lane_key = 'global' for update;

alter table public.naver_shopping_worker_coordination
  add column if not exists light_halt_reason text,
  add column if not exists light_halted_at timestamptz,
  add column if not exists light_pause_until timestamptz,
  add column if not exists light_fail_streak integer not null default 0,
  add column if not exists light_unreadable_streak integer not null default 0,
  add column if not exists light_unreadable_key text,
  add column if not exists light_seen jsonb not null default '{}'::jsonb;
comment on column public.naver_shopping_worker_coordination.light_halt_reason is
  '네이버 보안 확인 등으로 잠근 까닭. 비어 있지 않으면 총관리자의 시험 1건이 성공할 때까지 한 쪽도 열지 않는다.';
comment on column public.naver_shopping_worker_coordination.light_seen is
  '순위 기기가 마지막으로 연락한 때와 그때의 버전 · 지문(기기 이름별). 네이버를 열지 않고도 설치가 됐는지 확인한다.';
-- 지금 이미 보안 확인으로 멈춰 있으면 그 상태를 잠금으로 옮긴다. 배포만으로 다시 돌기 시작하지 않는다.
update public.naver_shopping_worker_coordination
set light_halt_reason = 'security_block',
    light_halted_at = coalesce(circuit_opened_at, clock_timestamp())
where lane_key = 'global'
  and light_halt_reason is null
  and circuit_state <> 'closed'
  and circuit_reason in ('probe_security_block', 'security_block');

alter table public.naver_rank_trackers
  add column if not exists light_deep_checked_at timestamptz,
  add column if not exists light_requested_at timestamptz,
  add column if not exists light_recheck_depth integer check (light_recheck_depth in (80, 200, 300)),
  add column if not exists light_halted_at timestamptz;
comment on column public.naver_rank_trackers.light_deep_checked_at is
  '마지막으로 300위까지 확인한 때(가벼운 수집). 찾아서 일찍 멈춘 것도 확인한 것으로 센다.';
comment on column public.naver_rank_trackers.light_requested_at is
  '사람이 [300위까지 보기]를 누른 때. 그 확인이 시작되면 비운다.';
comment on column public.naver_rank_trackers.light_recheck_depth is
  '되풀이가 섞인 화면에서 안 보여 한 번 더 보기로 한 깊이. 다음에 무엇이든 저장될 때까지 남고, 그때까지 이보다 얕게 재지 않는다.';
comment on column public.naver_rank_trackers.light_halted_at is
  '이 추적을 재다가 전체가 멈춘 때. 그 뒤로 다시 잴 때까지 순서를 뒤로 보낸다.';
create index if not exists idx_naver_rank_trackers_light_requested
on public.naver_rank_trackers(light_requested_at)
where light_requested_at is not null;

-- 묶음(키워드 하나를 한 번 재는 일) 하나에 한 줄. 누가 무엇을 얼마나 깊이 재기로 했고 몇 쪽을 열었는지의 유일한 기록이다.
create table if not exists public.naver_shopping_light_runs (
  run_id uuid primary key,
  worker_id text not null,
  lane_token uuid not null,
  kind text not null,
  keyword text not null,
  depth integer not null,
  members jsonb not null,
  weekly boolean not null default false,
  reserved_pages integer not null,
  opened_pages integer not null default 0,
  open_token uuid,
  run_day date not null,
  claimed_at timestamptz not null,
  lease_until timestamptz not null,
  state text not null default 'open',
  settled_at timestamptz,
  error_code text,
  collection_id text,
  checked_count integer,
  committed_count integer,
  reported_at timestamptz,
  constraint naver_shopping_light_runs_kind_check check (kind in ('probe', 'first', 'request', 'due')),
  constraint naver_shopping_light_runs_depth_check check (depth in (80, 200, 300)),
  constraint naver_shopping_light_runs_members_check check (jsonb_typeof(members) = 'array' and jsonb_array_length(members) between 1 and 100),
  constraint naver_shopping_light_runs_pages_check check (reserved_pages between 1 and 8 and opened_pages between 0 and reserved_pages),
  constraint naver_shopping_light_runs_state_check check (state in ('open', 'done', 'failed', 'halted', 'interrupted')),
  constraint naver_shopping_light_runs_settled_check check ((state = 'open') = (settled_at is null)),
  constraint naver_shopping_light_runs_done_check check (state <> 'done' or (collection_id is not null and checked_count is not null and committed_count is not null))
);
-- 열려 있는 묶음은 언제나 하나뿐이다.
-- reported_at: 임대가 지나 거둔 묶음을 그 기기가 뒤늦게 알려 온 때. 비어 있으면 무엇을 보고 끊겼는지 아직 모른다.
create unique index if not exists uq_naver_shopping_light_runs_open
on public.naver_shopping_light_runs((true)) where state = 'open';
create index if not exists idx_naver_shopping_light_runs_day
on public.naver_shopping_light_runs(run_day, claimed_at desc);
alter table public.naver_shopping_light_runs enable row level security;
revoke all on table public.naver_shopping_light_runs from public, anon, authenticated, service_role;
grant select, insert, update on table public.naver_shopping_light_runs to service_role;

-- 한 키워드로 지금 함께 잴 추적과 저마다의 깊이. 쪽이 모자란 날(p_lean)에는 깊게 보는 까닭을 빼고 센다.
create or replace function public.mi_naver_shopping_light_members(
  p_now timestamptz,
  p_keyword_key text,
  p_requests_open boolean,
  p_firsts_open boolean,
  p_weekly_open boolean,
  p_lean boolean
) returns table (tracker_id uuid, depth integer, asked boolean, weekly boolean, recheck boolean)
language sql
stable
security invoker
set search_path = ''
as $$
  select plan.id,
    case
      when coalesce(plan.asked, false) then 300
      when plan.light_recheck_depth is not null then plan.light_recheck_depth
      when plan.fresh then case when p_firsts_open and not p_lean then 300 else 80 end
      when plan.current_rank between 1 and 200 then 200
      when plan.weekly then 300
      else 80
    end,
    coalesce(plan.asked, false),
    plan.weekly and not coalesce(plan.asked, false) and plan.light_recheck_depth is null,
    plan.light_recheck_depth is not null
  from (
    select tracker.id,
      tracker.sort_order,
      tracker.current_rank,
      tracker.light_recheck_depth,
      tracker.last_checked_at is null as fresh,
      p_requests_open and not p_lean and tracker.light_requested_at <= p_now as asked,
      p_weekly_open and not p_lean
        and tracker.last_checked_at is not null
        and (tracker.current_rank is null or tracker.current_rank > 200)
        and (tracker.light_deep_checked_at is null
          or tracker.light_deep_checked_at <= p_now - interval '6 days 12 hours') as weekly,
      tracker.next_check_at <= p_now
        and (tracker.worker_quarantined_until is null or tracker.worker_quarantined_until <= p_now) as due
    from public.naver_rank_trackers as tracker
    where tracker.status = 'active'
      and regexp_replace(lower(trim(tracker.keyword)), '\s+', '', 'g') = p_keyword_key
      and (tracker.processing_until is null or tracker.processing_until <= p_now)
  ) as plan
  where plan.due or coalesce(plan.asked, false)
  order by plan.sort_order, plan.id
  limit 100;
$$;

-- 열려 있는 묶음을 끝내지 못한 것으로 닫는다. 못 잰 것이지 순위 밖이 아니므로 순위와 기록은 그대로 둔다.
-- p_penalty 가 참이면 다시 해 볼 때를 미룬다(기기가 정해 보낸 때, 없으면 2시간 뒤).
-- 잠근 것이면 그 키워드를 다음 날 아침으로 미룬다. 사람이 푼 뒤 같은 키워드가 맨 앞에서 또 잠그는 일이 되풀이되지 않게 한다.
create or replace function public.mi_settle_naver_shopping_light_run(
  p_run_id uuid,
  p_state text,
  p_error_code text,
  p_penalty boolean,
  p_retry jsonb,
  p_now timestamptz
) returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  run public.naver_shopping_light_runs%rowtype;
begin
  update public.naver_shopping_light_runs
  set state = p_state, settled_at = p_now, error_code = left(p_error_code, 80)
  where run_id = p_run_id and state = 'open'
  returning * into run;
  if not found then return false; end if;

  update public.naver_rank_trackers as tracker
  set processing_started_at = null,
      processing_until = null,
      last_error = case when p_penalty or p_state = 'halted' then left(p_error_code, 80) else tracker.last_error end,
      retry_count = coalesce(tracker.retry_count, 0) + case when p_penalty then 1 else 0 end,
      next_check_at = case
        when p_penalty then greatest(p_now + interval '30 minutes',
          coalesce((p_retry ->> tracker.id::text)::timestamptz, p_now + interval '2 hours'))
        when p_state = 'halted' then greatest(tracker.next_check_at,
          ((p_now at time zone 'Asia/Seoul')::date + 1 + interval '8 hours') at time zone 'Asia/Seoul')
        else tracker.next_check_at
      end,
      -- 한 쪽도 열지 못하고 끝난 [300위까지 보기]는 부탁을 되살린다.
      light_requested_at = case when run.opened_pages = 0 and coalesce((member ->> 'asked')::boolean, false)
        then coalesce(tracker.light_requested_at, p_now) else tracker.light_requested_at end
  from jsonb_array_elements(run.members) as member
  where tracker.id = (member ->> 'trackerId')::uuid
    and tracker.processing_started_at = run.claimed_at;

  update public.naver_shopping_worker_coordination
  set lease_worker_id = null, lease_token = null, lease_until = null, run_id = null,
      current_stage = null, current_page = 0, current_job_kind = null, current_tracker_id = null, current_job_started_at = null,
      last_failure_code = left(p_error_code, 80), last_failure_at = p_now,
      updated_at = p_now
  where lane_key = 'global' and run_id is not distinct from p_run_id;
  return true;
end;
$$;

-- 잠근다. 이미 잠겨 있으면 처음 까닭과 때를 남겨 둔다('기기가 답하지 않음'은 까닭을 모르는 것이라, 알게 되면 바꿔 적는다).
-- '기기가 답하지 않음'은 나중에 저절로 풀릴 수 있으므로, 사람이 세워 둔 것(circuit_reason)이나 시험 1건을 하던 중이었다는 사실은 덮지 않는다.
create or replace function public.mi_latch_naver_shopping_light(p_reason text, p_code text, p_now timestamptz)
returns void
language sql
security invoker
set search_path = ''
as $$
  update public.naver_shopping_worker_coordination
  set light_halt_reason = coalesce(nullif(light_halt_reason, 'device_lost'), p_reason),
      light_halted_at = coalesce(light_halted_at, p_now),
      circuit_state = 'open',
      circuit_reason = case
        when p_reason = 'device_lost' and circuit_state = 'open' and circuit_reason is not null then circuit_reason
        when p_reason = 'device_lost' and circuit_state = 'half_open' then coalesce(nullif(light_halt_reason, 'device_lost'), 'light_probe_failed')
        else coalesce(nullif(light_halt_reason, 'device_lost'), p_reason)
      end,
      circuit_opened_at = p_now,
      last_block_code = left(p_code, 80),
      failure_signature = null,
      failure_streak = 0,
      probe_tracker_id = null,
      probe_started_at = null,
      updated_at = p_now
  where lane_key = 'global';
$$;

-- 시작: 지금 열어도 되는지 보고, 되면 키워드 하나를 준다. 안 되면 까닭(reason)만 준다.
create or replace function public.mi_begin_naver_shopping_light_run(
  p_worker_id text,
  p_worker_role text,
  p_lane_token uuid,
  p_run_id uuid,
  p_run_trigger text,
  p_runtime_version text,
  p_runtime_fingerprint text,
  p_page_cap integer default 160,
  p_request_cap integer default 10,
  p_first_cap integer default 10,
  p_gap_seconds integer default 540,
  p_open_minute integer default 480,
  p_close_minute integer default 1420,
  p_standby_after_seconds integer default 1800,
  p_lease_seconds integer default 1200
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_now timestamptz;
  v_local timestamp;
  v_today date;
  v_minute integer;
  v_tomorrow timestamptz;
  v_worker text := lower(trim(coalesce(p_worker_id, '')));
  lane public.naver_shopping_worker_coordination%rowtype;
  run public.naver_shopping_light_runs%rowtype;
  candidate record;
  v_canary boolean;
  v_pages integer;
  v_requests integer;
  v_firsts integer;
  v_weeklies integer;
  v_weekly_quota integer;
  v_left integer;
  v_seen_keys text[] := '{}';
  v_blamed text[];
  v_any boolean := false;
  v_lean boolean;
  v_kind text;
  v_keyword text;
  v_members jsonb;
  v_depth integer;
  v_weekly boolean;
  v_claimed integer;
  v_refused boolean;
begin
  if v_worker !~ '^[a-z0-9][a-z0-9:_-]{2,63}$'
    or p_worker_role is null or p_worker_role not in ('primary', 'standby')
    or p_lane_token is null or p_run_id is null
    or p_page_cap is null or p_page_cap not between 1 and 400
    or p_request_cap is null or p_request_cap not between 0 and 100
    or p_first_cap is null or p_first_cap not between 0 and 100
    or p_gap_seconds is null or p_gap_seconds not between 60 and 86400
    or p_open_minute is null or p_close_minute is null
    or p_open_minute < 0 or p_close_minute > 1440 or p_open_minute >= p_close_minute
    or p_standby_after_seconds is null or p_standby_after_seconds < 180
    or p_lease_seconds is null or p_lease_seconds not between 300 and 2100
    -- 묶음은 자정을 넘기지 않는다: 문 닫기 직전에 시작해도 임대가 그날 안에 끝나야 쪽 수가 그날 것으로 맞는다.
    or p_close_minute * 60 + p_lease_seconds > 86400 then
    raise exception 'naver_shopping_light_begin_invalid';
  end if;

  select * into lane from public.naver_shopping_worker_coordination where lane_key = 'global' for update;
  if not found then raise exception 'naver_shopping_light_lane_missing'; end if;
  v_now := date_trunc('milliseconds', clock_timestamp()); -- 기다린 뒤의 때
  v_local := v_now at time zone 'Asia/Seoul';
  v_today := v_local::date;
  v_minute := extract(hour from v_local)::integer * 60 + extract(minute from v_local)::integer;
  v_tomorrow := (v_today + 1 + make_interval(mins => p_open_minute)) at time zone 'Asia/Seoul';

  -- 같은 요청이 되풀이된 것(답이 오다 끊김)이면 아직 한 쪽도 열지 않은 그 묶음을 그대로 돌려준다.
  select * into run from public.naver_shopping_light_runs where run_id = p_run_id;
  if found then
    if run.state = 'open' and run.worker_id = v_worker and run.lane_token = p_lane_token
      and run.opened_pages = 0 and run.lease_until > v_now then
      return jsonb_build_object('status', 'claimed', 'runId', run.run_id, 'kind', run.kind, 'keyword', run.keyword,
        'depth', run.depth, 'reservedPages', run.reserved_pages, 'leaseUntil', run.lease_until);
    end if;
    return jsonb_build_object('status', 'idle', 'reason', 'run_used');
  end if;

  -- 지난번에 지문이 맞지 않아 거절된 그대로면 '살아 있는 주 기기'로 치지 않는다. 일을 못 하면서 대기 기기의 인계까지 막지 않게 한다.
  -- 이미 맞다고 확인된 판(runtime_*)이 있으면 그것과 다른 연락은 처음부터 거절된 것과 같다.
  v_refused := coalesce((lane.light_seen -> v_worker ->> 'refused')::boolean
      and lane.light_seen -> v_worker ->> 'fingerprint' = p_runtime_fingerprint
      and lane.light_seen -> v_worker ->> 'version' = p_runtime_version, false)
    or (lane.runtime_fingerprint is not null
      and (lane.runtime_fingerprint, lane.runtime_version) is distinct from (p_runtime_fingerprint, p_runtime_version));
  -- 누가 언제 어떤 버전으로 연락했는지. 일주일 넘게 조용한 기기는 지운다.
  update public.naver_shopping_worker_coordination
  set light_seen = coalesce((
        select jsonb_object_agg(seen.key, seen.value) from jsonb_each(light_seen) as seen
        where (seen.value ->> 'at')::timestamptz > v_now - interval '7 days'
      ), '{}'::jsonb) || jsonb_build_object(v_worker, jsonb_build_object(
        'role', p_worker_role, 'version', p_runtime_version, 'fingerprint', p_runtime_fingerprint, 'at', v_now) || case when v_refused then '{"refused": true}'::jsonb else '{}'::jsonb end),
      primary_worker_id = case when p_worker_role = 'primary' then v_worker else primary_worker_id end,
      primary_seen_at = case when p_worker_role = 'primary' and not v_refused then v_now else primary_seen_at end,
      updated_at = v_now
  where lane_key = 'global'
  returning * into lane;

  -- 끝났다는 말 없이 임대가 지난 묶음. 한 쪽이라도 열었다면 그 기기가 보안 확인을 보고도 알리지 못한 것일 수 있다.
  -- 기기는 쪽을 열기 전에 쪽지를 적고 다시 연락하는 첫 말로 그 일을 알리므로, 그 말을 듣거나 사람이 확인하기 전에는 누구도 열지 않는다.
  select * into run from public.naver_shopping_light_runs where state = 'open';
  if found then
    if run.lease_until > v_now then
      return jsonb_build_object('status', 'idle', 'reason', 'busy', 'until', run.lease_until);
    end if;
    perform public.mi_settle_naver_shopping_light_run(run.run_id, 'interrupted', 'light_run_interrupted', run.opened_pages > 0, '{}'::jsonb, v_now);
    if run.opened_pages > 0 then
      perform public.mi_latch_naver_shopping_light('device_lost', 'light_run_interrupted', v_now);
    else
      perform public.mi_note_naver_shopping_light_failure(run.kind, 'release', 'light_run_interrupted', v_now);
    end if;
    select * into lane from public.naver_shopping_worker_coordination where lane_key = 'global';
  end if;
  if lane.lease_until is not null and lane.lease_until > v_now then
    return jsonb_build_object('status', 'idle', 'reason', 'busy', 'until', lane.lease_until);
  end if;

  v_canary := lane.circuit_state = 'half_open' and lane.circuit_reason = 'manual_canary' and lane.probe_tracker_id is not null;
  if lane.light_halt_reason is not null and not v_canary then
    return jsonb_build_object('status', 'idle', 'reason', 'halted', 'haltReason', lane.light_halt_reason, 'haltedAt', lane.light_halted_at);
  end if;
  if lane.circuit_state <> 'closed' and not v_canary then
    return jsonb_build_object('status', 'idle', 'reason', 'stopped', 'haltReason', lane.circuit_reason);
  end if;
  -- 대기 기기는 주 기기가 오래 조용할 때만 이어받는다.
  if p_worker_role = 'standby' and lane.primary_seen_at is not null
    and lane.primary_seen_at > v_now - make_interval(secs => p_standby_after_seconds) then
    return jsonb_build_object('status', 'idle', 'reason', 'primary_online');
  end if;
  -- 시험 1건도 문 닫는 때(밤 11시 40분) 뒤에는 시작하지 않는다. 묶음이 자정을 넘기지 않아야 하루 상한이 맞는다(자정이 지나면 시작한다).
  if v_canary and v_minute >= p_close_minute then
    return jsonb_build_object('status', 'idle', 'reason', 'off_hours');
  end if;
  if not v_canary then
    if lane.cooldown_until is not null and lane.cooldown_until > v_now then
      return jsonb_build_object('status', 'idle', 'reason', 'paused', 'until', lane.cooldown_until);
    end if;
    if lane.light_pause_until is not null and lane.light_pause_until > v_now then
      return jsonb_build_object('status', 'idle', 'reason', 'paused', 'until', lane.light_pause_until);
    end if;
    if v_minute < p_open_minute or v_minute >= p_close_minute then
      return jsonb_build_object('status', 'idle', 'reason', 'off_hours');
    end if;
    if exists (
      select 1 from public.naver_shopping_light_runs as recent
      where recent.opened_pages > 0 and recent.claimed_at > v_now - make_interval(secs => p_gap_seconds)
    ) then
      return jsonb_build_object('status', 'idle', 'reason', 'pace');
    end if;
  end if;

  -- 오늘 연 쪽. 끝나지 않은 묶음은 잡아 둔 만큼, 끝난 묶음은 실제로 연 만큼 센다.
  select coalesce(sum(case when today.state = 'open' then today.reserved_pages else today.opened_pages end), 0)::integer,
    count(*) filter (where today.kind = 'request' and today.opened_pages > 0)::integer,
    count(*) filter (where today.kind = 'first' and today.depth = 300 and today.opened_pages > 0)::integer,
    count(*) filter (where today.weekly and today.opened_pages > 0)::integer
  into v_pages, v_requests, v_firsts, v_weeklies
  from public.naver_shopping_light_runs as today
  where today.run_day = v_today;
  -- 마지막 8쪽은 총관리자의 시험 1건 몫으로 남긴다. 시험도 하루 상한을 넘기지 않는다.
  v_left := p_page_cap - v_pages - case when v_canary then 0 else 8 end;

  if v_canary then
    select 'probe', tracker.keyword,
      jsonb_build_array(jsonb_build_object('trackerId', tracker.id, 'recheck', tracker.light_recheck_depth is not null,
        'depth', coalesce(tracker.light_recheck_depth, case when tracker.current_rank between 1 and 200 then 200 else 80 end))),
      coalesce(tracker.light_recheck_depth, case when tracker.current_rank between 1 and 200 then 200 else 80 end), false
    into v_kind, v_keyword, v_members, v_depth, v_weekly
    from public.naver_rank_trackers as tracker
    where tracker.id = lane.probe_tracker_id and tracker.status = 'active';
    if v_kind is null then
      perform public.mi_note_naver_shopping_light_failure('probe', 'release', 'light_probe_tracker_missing', v_now);
      return jsonb_build_object('status', 'idle', 'reason', 'probe_tracker_missing');
    end if;
    if least(8, ceil(v_depth / 40.0)::integer + 1) > v_left then
      perform public.mi_note_naver_shopping_light_failure('probe', 'release', 'light_probe_budget', v_now);
      return jsonb_build_object('status', 'idle', 'reason', 'budget', 'pagesToday', v_pages);
    end if;
  else
    -- 오늘 몫을 다 쓴 뒤에 남은 [300위까지 보기]는 내일 여는 때로 미룬다(기다리는 것으로 남겨 두면 헛경보가 난다).
    if v_requests >= p_request_cap then
      update public.naver_rank_trackers set light_requested_at = v_tomorrow where status = 'active' and light_requested_at <= v_now;
    end if;
    -- 전체를 멈추게 하고 아직 다시 못 잰 검색어. 같은 검색어의 다른 상품도 함께 뒤로 보낸다(한 번 열어 함께 재므로).
    -- 멈추게 한 추적을 멈춰 두거나 새로 등록해도 검색어의 이력은 남는다.
    select coalesce(array_agg(blamed.keyword_key), '{}') into v_blamed from (
      select regexp_replace(lower(trim(tracker.keyword)), '\s+', '', 'g') as keyword_key
      from public.naver_rank_trackers as tracker
      group by 1
      having max(tracker.light_halted_at) > coalesce(max(tracker.last_checked_at), '-infinity')
    ) as blamed;
    select ceil(count(*) / 7.0)::integer into v_weekly_quota
    from public.naver_rank_trackers as tracker
    where tracker.status = 'active' and (tracker.current_rank is null or tracker.current_rank > 200);

    for candidate in
      select tracker.keyword,
        regexp_replace(lower(trim(tracker.keyword)), '\s+', '', 'g') as keyword_key,
        v_requests < p_request_cap and coalesce(tracker.light_requested_at <= v_now, false) as asked,
        tracker.last_checked_at is null as fresh
      from public.naver_rank_trackers as tracker
      where tracker.status = 'active'
        and (tracker.processing_until is null or tracker.processing_until <= v_now)
        and (
          (v_requests < p_request_cap and tracker.light_requested_at <= v_now)
          or (tracker.next_check_at <= v_now
            and (tracker.worker_quarantined_until is null or tracker.worker_quarantined_until <= v_now))
        )
      order by (v_requests < p_request_cap and coalesce(tracker.light_requested_at <= v_now, false)) desc,
        case when v_requests < p_request_cap and tracker.light_requested_at <= v_now then tracker.light_requested_at end asc nulls last,
        -- 멈추게 한 뒤로 아직 못 잰 것은 뒤로 보낸다. 늘 멈추게 하는 검색어 하나가 아침마다 맨 앞에서 모두를 세우지 않게.
        (regexp_replace(lower(trim(tracker.keyword)), '\s+', '', 'g') = any (v_blamed)) asc,
        (tracker.last_checked_at is null) desc,
        tracker.next_check_at asc,
        tracker.last_checked_at asc nulls first,
        tracker.sort_order asc,
        tracker.id asc
      limit 1000
    loop
      v_any := true;
      exit when v_left < 3;
      continue when candidate.keyword_key = any (v_seen_keys);
      v_seen_keys := v_seen_keys || candidate.keyword_key;
      -- 남은 쪽에 깊은 것이 안 들어가면 얕게라도, 그것도 안 되면 이 키워드는 건너뛰고 들어가는 다음 것을 찾는다.
      foreach v_lean in array array[false, true] loop
        select jsonb_agg(jsonb_build_object('trackerId', member.tracker_id, 'depth', member.depth, 'recheck', member.recheck, 'asked', member.asked)), max(member.depth), bool_or(member.weekly)
        into v_members, v_depth, v_weekly
        from public.mi_naver_shopping_light_members(v_now, candidate.keyword_key,
          v_requests < p_request_cap, v_firsts < p_first_cap, v_weeklies < v_weekly_quota, v_lean) as member;
        -- 한 쪽을 더 잡아 둔다: 쪽 경계에서 상품이 되풀이돼 정한 수를 못 채우면 그 쪽까지 본다.
        if v_members is not null and least(8, ceil(v_depth / 40.0) + 1) <= v_left then
          v_kind := case when candidate.asked and not v_lean then 'request' when candidate.fresh then 'first' else 'due' end;
          v_keyword := candidate.keyword;
          exit;
        end if;
      end loop;
      exit when v_kind is not null;
    end loop;
    if v_kind is null and v_any then
      -- 오늘 열 수 있는 쪽을 다 썼다. 남은 것은 내일 여는 시각으로 미룬다(오래 못 잰 것부터 먼저 잰다). 기다리는 것으로 남겨 두면 헛경보가 난다.
      update public.naver_rank_trackers as tracker
      set next_check_at = case when tracker.next_check_at <= v_now then v_tomorrow else tracker.next_check_at end,
          light_requested_at = case when tracker.light_requested_at <= v_now then v_tomorrow else tracker.light_requested_at end
      where tracker.status = 'active'
        and (tracker.next_check_at <= v_now or tracker.light_requested_at <= v_now)
        and (tracker.processing_until is null or tracker.processing_until <= v_now);
      return jsonb_build_object('status', 'idle', 'reason', 'budget', 'pagesToday', v_pages);
    end if;
    if v_kind is null then
      return jsonb_build_object('status', 'idle', 'reason', 'nothing_due', 'pagesToday', v_pages);
    end if;
  end if;

  -- 여기서부터 이 묶음의 것이다. 버전 · 지문이 등록된 것과 다르면 한 쪽도 주지 않는다.
  update public.naver_shopping_worker_coordination
  set lease_worker_id = v_worker, lease_token = p_lane_token, lease_until = v_now + make_interval(secs => p_lease_seconds),
      run_id = null, current_job_started_at = v_now,
      probe_started_at = case when v_canary then v_now else probe_started_at end,
      updated_at = v_now
  where lane_key = 'global';
  if public.mi_report_naver_shopping_worker_progress(v_worker, p_lane_token, p_run_id, 'navigating', 0, 'tracker',
    (v_members -> 0 ->> 'trackerId')::uuid, p_runtime_version, p_runtime_fingerprint, p_run_trigger) is not true then
    update public.naver_shopping_worker_coordination
    set lease_worker_id = null, lease_token = null, lease_until = null, run_id = null, current_job_started_at = null,
        probe_started_at = case when v_canary then null else probe_started_at end,
        light_seen = jsonb_set(light_seen, array[v_worker, 'refused'], 'true'::jsonb)
    where lane_key = 'global';
    return jsonb_build_object('status', 'idle', 'reason', 'runtime_identity_invalid');
  end if;
  if v_refused then
    update public.naver_shopping_worker_coordination
    set light_seen = light_seen #- array[v_worker, 'refused'],
        primary_seen_at = case when p_worker_role = 'primary' then v_now else primary_seen_at end
    where lane_key = 'global';
  end if;

  update public.naver_rank_trackers as tracker
  set processing_started_at = v_now,
      processing_until = v_now + make_interval(secs => p_lease_seconds),
      worker_last_cycle_claimed_at = v_now,
      light_requested_at = case when (member ->> 'depth')::integer = 300 and tracker.light_requested_at <= v_now then null else tracker.light_requested_at end
  from jsonb_array_elements(v_members) as member
  where tracker.id = (member ->> 'trackerId')::uuid and tracker.status = 'active';
  get diagnostics v_claimed = row_count;
  -- 고르는 사이에 추적이 지워지거나 멈췄다. 통째로 되돌리고 다음 차례에 다시 고른다.
  if v_claimed <> jsonb_array_length(v_members) then raise exception 'naver_shopping_light_claim_changed'; end if;

  insert into public.naver_shopping_light_runs(run_id, worker_id, lane_token, kind, keyword, depth, members, weekly, reserved_pages, run_day, claimed_at, lease_until)
  values (p_run_id, v_worker, p_lane_token, v_kind, v_keyword, v_depth, v_members, coalesce(v_weekly, false), least(8, ceil(v_depth / 40.0)::integer + 1), v_today, v_now, v_now + make_interval(secs => p_lease_seconds))
  returning * into run;

  return jsonb_build_object('status', 'claimed', 'runId', run.run_id, 'kind', run.kind, 'keyword', run.keyword,
    'depth', run.depth, 'reservedPages', run.reserved_pages, 'leaseUntil', run.lease_until, 'pagesToday', v_pages + run.reserved_pages);
end;
$$;

-- 실패를 전체에 반영한다. halt: 잠근다 · unreadable: 3시간 쉬고, 이어서 다른 키워드도 그러면 잠근다 · ordinary: 이어서 세 번이면 2시간 쉰다 · release: 탓하지 않는다.
-- 같은 키워드 하나만 되풀이해 안 읽히는 것은 그 키워드의 사정일 수 있어 쉬기만 하고 잠그지 않는다.
-- 시험 1건이 성공하지 못했으면 어떤 까닭이든 다시 멈춘 상태로 돌려놓는다.
create or replace function public.mi_note_naver_shopping_light_failure(p_kind text, p_class text, p_code text, p_now timestamptz, p_keyword text default null)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  lane public.naver_shopping_worker_coordination%rowtype;
  v_key text := regexp_replace(lower(trim(coalesce(p_keyword, ''))), '\s+', '', 'g');
begin
  if p_class is null or p_class not in ('halt', 'unreadable', 'ordinary', 'release') then
    raise exception 'naver_shopping_light_failure_class_invalid';
  end if;
  update public.naver_shopping_worker_coordination
  set light_fail_streak = light_fail_streak + case when p_class in ('unreadable', 'ordinary') then 1 else 0 end,
      light_unreadable_streak = light_unreadable_streak + case when p_class = 'unreadable' and (light_unreadable_streak = 0 or light_unreadable_key is distinct from v_key) then 1 else 0 end,
      light_unreadable_key = case when p_class = 'unreadable' then v_key else light_unreadable_key end,
      light_pause_until = case
        when p_class = 'unreadable' then greatest(coalesce(light_pause_until, p_now), p_now + interval '3 hours')
        when p_class = 'ordinary' and light_fail_streak + 1 >= 3 then greatest(coalesce(light_pause_until, p_now), p_now + interval '2 hours')
        else light_pause_until
      end,
      updated_at = p_now
  where lane_key = 'global'
  returning * into lane;
  if p_class = 'unreadable' and lane.light_unreadable_streak >= 2 then
    perform public.mi_latch_naver_shopping_light('unreadable_page', p_code, p_now);
  elsif p_kind = 'probe' and lane.circuit_state = 'half_open' then
    update public.naver_shopping_worker_coordination
    set circuit_state = 'open',
        circuit_reason = coalesce(nullif(light_halt_reason, 'device_lost'), 'light_probe_failed'),
        circuit_opened_at = p_now,
        probe_tracker_id = null,
        probe_started_at = null,
        updated_at = p_now
    where lane_key = 'global';
  end if;
end;
$$;

-- 쪽 하나를 열기 바로 전에 묻는다. 허락하는 순간 연 것으로 센다. 답이 없으면 기기는 열지 않는다.
create or replace function public.mi_open_naver_shopping_light_page(
  p_worker_id text,
  p_lane_token uuid,
  p_run_id uuid,
  p_page integer,
  p_open_token uuid
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_now timestamptz;
  lane public.naver_shopping_worker_coordination%rowtype;
  run public.naver_shopping_light_runs%rowtype;
  v_reason text;
begin
  select * into lane from public.naver_shopping_worker_coordination where lane_key = 'global' for update;
  v_now := clock_timestamp(); -- 기다린 뒤의 때
  select * into run from public.naver_shopping_light_runs where run_id = p_run_id for update;
  v_reason := case
    when run.run_id is null or run.worker_id is distinct from lower(trim(coalesce(p_worker_id, ''))) or run.lane_token is distinct from p_lane_token then 'run_lost'
    when run.state <> 'open' then 'run_closed'
    when run.lease_until <= v_now then 'lease_expired'
    when run.kind = 'probe' and not (lane.circuit_state = 'half_open' and lane.circuit_reason = 'manual_canary'
      and lane.probe_tracker_id::text is not distinct from run.members -> 0 ->> 'trackerId') then 'halted'
    when run.kind <> 'probe' and (lane.light_halt_reason is not null or lane.circuit_state <> 'closed') then 'halted'
    when (v_now at time zone 'Asia/Seoul')::date <> run.run_day then 'day_changed'
    when p_open_token is null or p_page is null then 'page_order'
    when p_page > run.reserved_pages then 'over_reserved'
    when p_page = run.opened_pages and p_open_token = run.open_token then null
    when p_page <> run.opened_pages + 1 then 'page_order'
  end;
  if v_reason is not null then return jsonb_build_object('allowed', false, 'reason', v_reason); end if;

  update public.naver_shopping_light_runs set opened_pages = p_page, open_token = p_open_token where run_id = p_run_id;
  update public.naver_shopping_worker_coordination set current_stage = 'collecting', current_page = p_page, updated_at = v_now where lane_key = 'global';
  return jsonb_build_object('allowed', true, 'page', p_page);
end;
$$;

-- 저장: 묶음 하나의 결과를 한 번에 적는다(모두 적히거나 하나도 안 적힌다). 같은 결과를 다시 보내면 다시 적지 않는다.
-- '순위 밖'으로 적을 수 있는 것은 정한 데까지 다 봤거나(depth), 상품이 더 없음을 확인한 것(market_end)뿐이다.
create or replace function public.mi_finish_naver_shopping_light_run(
  p_worker_id text,
  p_lane_token uuid,
  p_run_id uuid,
  p_collection_id text,
  p_checked_at timestamptz,
  p_pages integer,
  p_checked_count integer,
  p_market_total integer,
  p_results jsonb
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_now timestamptz := clock_timestamp();
  lane public.naver_shopping_worker_coordination%rowtype;
  run public.naver_shopping_light_runs%rowtype;
  tracker public.naver_rank_trackers%rowtype;
  member jsonb;
  result jsonb;
  snapshot jsonb;
  mark jsonb;
  v_rank integer;
  v_depth integer;
  v_end text;
  v_committed integer := 0;
  v_skipped integer := 0;
  v_doubted integer := 0;
  v_canary boolean;
begin
  if coalesce(p_collection_id, '') !~ '^pw-chrome-' or char_length(p_collection_id) > 160
    or p_checked_at is null or p_checked_at > v_now + interval '5 minutes' or p_checked_at < v_now - interval '1 hour'
    or p_checked_count is null or p_checked_count not between 1 and 300
    or p_results is null or jsonb_typeof(p_results) <> 'array' then
    raise exception 'naver_shopping_light_finish_invalid';
  end if;
  select * into lane from public.naver_shopping_worker_coordination where lane_key = 'global' for update;
  select * into run from public.naver_shopping_light_runs where run_id = p_run_id for update;
  if not found or run.worker_id is distinct from lower(trim(coalesce(p_worker_id, ''))) or run.lane_token is distinct from p_lane_token then
    return jsonb_build_object('status', 'run_lost');
  end if;
  if run.state = 'done' and run.collection_id = p_collection_id then
    return jsonb_build_object('status', 'done', 'already', true, 'committed', run.committed_count, 'members', jsonb_array_length(run.members));
  end if;
  if run.state <> 'open' then return jsonb_build_object('status', 'run_closed'); end if;
  if p_pages is distinct from run.opened_pages
    or p_checked_count > p_pages * 40
    or jsonb_array_length(p_results) > jsonb_array_length(run.members) then
    raise exception 'naver_shopping_light_finish_mismatch';
  end if;

  for member in select value from jsonb_array_elements(run.members) loop
    -- 재는 사이에 지워지거나 멈추거나 상품이 바뀐 추적은 적지 않고 넘어간다.
    select * into tracker from public.naver_rank_trackers where id = (member ->> 'trackerId')::uuid for update;
    if not found or tracker.status <> 'active' or tracker.processing_started_at is distinct from run.claimed_at then
      v_skipped := v_skipped + 1;
      continue;
    end if;
    select value into result from jsonb_array_elements(p_results) where value ->> 'trackerId' = member ->> 'trackerId';
    if not found then raise exception 'naver_shopping_light_finish_mismatch'; end if;
    if result ->> 'end' = 'doubtful' then
      -- 되풀이가 섞인 화면이라 안 보인 것인지 모르는 추적. 아무것도 적지 않고 이 추적만 조금 뒤 한 번 더 본다.
      if (result ->> 'nextCheckAt')::timestamptz is null then raise exception 'naver_shopping_light_finish_unproven'; end if;
      update public.naver_rank_trackers as target
      set processing_started_at = null, processing_until = null,
          last_error = 'provider_light_miss_doubtful',
          retry_count = coalesce(target.retry_count, 0) + 1,
          next_check_at = greatest(v_now + interval '30 minutes', (result ->> 'nextCheckAt')::timestamptz),
          light_recheck_depth = (member ->> 'depth')::integer
      where target.id = tracker.id;
      v_doubted := v_doubted + 1;
      continue;
    end if;
    snapshot := result -> 'snapshot';
    mark := snapshot -> 'item' -> 'lightWindow';
    v_end := result ->> 'end';
    v_depth := (mark ->> 'depth')::integer;
    v_rank := nullif((snapshot ->> 'rank')::integer, 0);
    if jsonb_typeof(snapshot) is distinct from 'object'
      or (result ->> 'nextCheckAt')::timestamptz is null
      or (snapshot ->> 'checked_count')::integer is distinct from p_checked_count
      or mark ->> 'version' is distinct from 'light-window-v1'
      or mark ->> 'end' is distinct from v_end
      or (mark ->> 'pages')::integer is distinct from p_pages
      or v_depth is null or v_depth not in (80, 200, 300) or v_depth < (member ->> 'depth')::integer
      or coalesce((snapshot ->> 'matched')::boolean, false) is distinct from (v_rank is not null)
      or (v_end = 'found') is distinct from (v_rank is not null) then
      raise exception 'naver_shopping_light_finish_unproven';
    end if;
    if not coalesce(case v_end
      when 'found' then v_rank between 1 and p_checked_count
      -- 되풀이된 자리를 빼고도 정한 수만큼 봤을 때만 '그 순위까지 없음'이다.
      when 'depth' then p_checked_count >= v_depth
      when 'market_end' then p_market_total >= p_checked_count and p_market_total - p_checked_count <= greatest(2, ceil(p_market_total * 0.01))
    end, false) then
      raise exception 'naver_shopping_light_finish_unproven';
    end if;

    insert into public.naver_rank_snapshots(
      tracker_id, checked_at, collection_id, rank, page, position, matched, checked_count, total, item, top_items, message, source
    ) values (
      tracker.id, p_checked_at, p_collection_id, v_rank,
      case when v_rank is not null then nullif((snapshot ->> 'page')::integer, 0) end,
      case when v_rank is not null then nullif((snapshot ->> 'position')::integer, 0) end,
      v_rank is not null, p_checked_count, nullif((snapshot ->> 'total')::integer, 0),
      snapshot -> 'item', coalesce(snapshot -> 'top_items', '[]'::jsonb), nullif(snapshot ->> 'message', ''),
      'naver_shopping_results_collector'
    );
    update public.naver_rank_trackers as target
    set last_checked_at = p_checked_at,
        next_check_at = (result ->> 'nextCheckAt')::timestamptz,
        current_rank = v_rank,
        best_rank = case when v_rank is null then target.best_rank else least(coalesce(target.best_rank, v_rank), v_rank) end,
        worst_rank = case when v_rank is null then target.worst_rank else greatest(coalesce(target.worst_rank, v_rank), v_rank) end,
        check_count = coalesce(target.check_count, 0) + 1,
        found_count = coalesce(target.found_count, 0) + case when v_rank is null then 0 else 1 end,
        light_deep_checked_at = case when (member ->> 'depth')::integer = 300 or v_depth = 300 then p_checked_at else target.light_deep_checked_at end,
        -- 찾았거나 다 봤거나 300위까지 봤으면, 재는 사이에 눌린 [300위까지 보기]도 이것으로 답한 것이다.
        light_requested_at = case when v_end in ('found', 'market_end') or v_depth = 300 then null else target.light_requested_at end,
        last_message = nullif(snapshot ->> 'message', ''),
        last_error = null,
        light_recheck_depth = null,
        retry_count = 0,
        worker_quarantined_until = null,
        product_id = coalesce(nullif(target.product_id, ''), nullif(result ->> 'productId', '')),
        mall_name = coalesce(nullif(target.mall_name, ''), nullif(result ->> 'mallName', '')),
        product_title = coalesce(nullif(target.product_title, ''), nullif(result ->> 'productTitle', '')),
        processing_started_at = null,
        processing_until = null
    where target.id = tracker.id;
    v_committed := v_committed + 1;
  end loop;

  update public.naver_shopping_light_runs
  set state = 'done', settled_at = v_now, collection_id = p_collection_id, checked_count = p_checked_count, committed_count = v_committed,
      error_code = case when v_doubted > 0 then 'provider_light_miss_doubtful' end
  where run_id = p_run_id;

  v_canary := run.kind = 'probe' and lane.circuit_state = 'half_open' and lane.circuit_reason = 'manual_canary'
    and lane.probe_tracker_id::text is not distinct from run.members -> 0 ->> 'trackerId';
  -- 잠금을 푸는 곳은 여기 하나뿐이다: 총관리자가 고른 시험 1건이 실제로 저장됐을 때.
  update public.naver_shopping_worker_coordination
  set circuit_state = case when v_canary then case when v_committed = 1 then 'closed' else 'open' end else circuit_state end,
      circuit_reason = case when v_canary then case when v_committed = 1 then null else coalesce(nullif(light_halt_reason, 'device_lost'), 'light_probe_failed') end else circuit_reason end,
      circuit_opened_at = case when v_canary then case when v_committed = 1 then null else v_now end else circuit_opened_at end,
      light_halt_reason = case when v_canary and v_committed = 1 then null else light_halt_reason end,
      light_halted_at = case when v_canary and v_committed = 1 then null else light_halted_at end,
      light_pause_until = case when v_canary and v_committed = 1 then null else light_pause_until end,
      probe_tracker_id = case when v_canary then null else probe_tracker_id end,
      probe_started_at = case when v_canary then null else probe_started_at end,
      cooldown_until = case when v_canary and v_committed = 1 then null else cooldown_until end,
      light_fail_streak = 0,
      light_unreadable_streak = 0,
      light_unreadable_key = null,
      failure_signature = null,
      failure_streak = 0,
      last_success_at = case when v_committed > 0 then v_now else last_success_at end,
      last_collection_id = case when v_committed > 0 then p_collection_id else last_collection_id end,
      last_checked_count = case when v_committed > 0 then p_checked_count else last_checked_count end,
      last_duration_ms = case when v_committed > 0 then (extract(epoch from v_now - run.claimed_at) * 1000)::integer else last_duration_ms end,
      last_source = case when v_committed > 0 then 'naver_shopping_results_collector' else last_source end,
      updated_at = v_now
  where lane_key = 'global';
  update public.naver_shopping_worker_coordination
  set lease_worker_id = null, lease_token = null, lease_until = null, run_id = null,
      current_stage = null, current_page = 0, current_job_kind = null, current_tracker_id = null, current_job_started_at = null
  where lane_key = 'global' and run_id is not distinct from p_run_id;

  return jsonb_build_object('status', 'done', 'already', false, 'committed', v_committed, 'skipped', v_skipped, 'members', jsonb_array_length(run.members));
end;
$$;

-- 실패: 묶음을 닫고, 추적을 놓아주고, 필요하면 잠그는 일을 한 번에 한다.
-- 늦게 온 보고: 이미 닫힌 묶음의 첫 보고만 받는다. 보안 확인이었으면 잠그고(그 뒤에 사람의 시험 1건이 이미 성공했으면 지난 일이라 적기만 한다),
-- 아니었으면 '기기가 답하지 않음' 잠금을 풀고 정한 만큼 쉰다. 이미 처리한 보고가 다시 와도 두 번 잠그지 않는다.
create or replace function public.mi_fail_naver_shopping_light_run(
  p_worker_id text,
  p_lane_token uuid,
  p_run_id uuid,
  p_error_code text,
  p_class text,
  p_halt_reason text default null,
  p_retry jsonb default '{}'::jsonb
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_code text := lower(trim(coalesce(p_error_code, '')));
  run public.naver_shopping_light_runs%rowtype;
  v_mine boolean;
  v_known boolean;
  v_class text := p_class;
  v_settled boolean := false;
begin
  if v_code !~ '^[a-z0-9][a-z0-9_:-]{2,79}$'
    or p_class is null or p_class not in ('halt', 'unreadable', 'ordinary', 'release')
    or (p_class = 'halt' and (p_halt_reason is null or p_halt_reason not in ('security_block', 'unreadable_page')))
    or p_run_id is null then
    raise exception 'naver_shopping_light_fail_invalid';
  end if;
  perform 1 from public.naver_shopping_worker_coordination where lane_key = 'global' for update;
  select * into run from public.naver_shopping_light_runs where run_id = p_run_id for update;
  v_known := found;
  -- 허락표(lane_token)는 그 묶음을 받은 기기만 안다. 그 사이 기기 이름을 바꿨어도 보안 확인 보고를 흘려보내지 않게 이름은 보지 않는다.
  v_mine := v_known and run.lane_token is not distinct from p_lane_token;
  -- '열고 나서 무엇을 봤는지 모른다'인데 서버가 한 쪽도 허락하지 않았으면 연 것이 없다.
  if v_mine and v_code = 'light_page_unseen' and run.opened_pages = 0 then v_class := 'release'; end if;
  if v_mine and run.state = 'open' then
    v_class := case
      when v_class = 'release' then 'release'
      -- 한 쪽도 열기 전에 끊긴 것은 네이버와 상관없다.
      when p_class = 'unreadable' and run.opened_pages = 0 then 'release'
      -- 다른 검색어는 잘 읽혔는데 이 검색어만 지난번에도 같은 까닭으로 안 됐으면 이 검색어의 사정이다. 전체를 쉬게 하지 않는다.
      when p_class = 'unreadable' and exists (
        select 1
        from public.naver_shopping_worker_coordination as lane, jsonb_array_elements(run.members) as member
        join public.naver_rank_trackers as tracker on tracker.id = (member ->> 'trackerId')::uuid
        where lane.lane_key = 'global' and lane.light_unreadable_streak = 0
          and coalesce(tracker.retry_count, 0) > 0
          and split_part(tracker.last_error, ':', 1) = split_part(v_code, ':', 1)
      ) then 'ordinary'
      else p_class
    end;
    v_settled := public.mi_settle_naver_shopping_light_run(p_run_id, case when v_class = 'halt' then 'halted' else 'failed' end,
      v_code, v_class in ('unreadable', 'ordinary'), coalesce(p_retry, '{}'::jsonb), v_now);
    perform public.mi_note_naver_shopping_light_failure(run.kind, v_class, v_code, v_now, run.keyword);
    if v_class = 'halt' then perform public.mi_latch_naver_shopping_light(p_halt_reason, v_code, v_now); end if;
    -- 묶음의 시간이 다 지난 뒤에야 온 보고: 끊겼다 돌아온 것이므로 까닭이 무엇이었든 3시간 쉰다.
    if run.lease_until <= v_now and run.opened_pages > 0 then
      update public.naver_shopping_worker_coordination
      set light_pause_until = greatest(coalesce(light_pause_until, v_now), v_now + interval '3 hours')
      where lane_key = 'global';
    end if;
  elsif v_mine and v_class = 'halt' and run.state <> 'halted' then
    -- 거뒀거나 다른 까닭으로 닫은 묶음에서 뒤늦게 온 첫 멈춤 보고. 한 번만 잠근다.
    update public.naver_shopping_light_runs set reported_at = v_now, error_code = v_code, state = 'halted' where run_id = p_run_id;
    v_settled := true;
    if not exists (
      select 1 from public.naver_shopping_light_runs as probe
      where probe.kind = 'probe' and probe.state = 'done' and probe.committed_count = 1 and probe.claimed_at > run.settled_at
        and probe.worker_id = run.worker_id -- 다른 기기로 한 시험은 이 기기가 본 보안 확인을 모르고 한 것이다
    ) then
      perform public.mi_latch_naver_shopping_light(p_halt_reason, v_code, v_now);
    end if;
  elsif v_mine and run.state = 'interrupted' and run.reported_at is null then
    update public.naver_shopping_light_runs set reported_at = v_now, error_code = v_code where run_id = p_run_id;
    v_settled := true;
    if not exists (
      select 1 from public.naver_shopping_light_runs as lost
      where lost.state = 'interrupted' and lost.opened_pages > 0 and lost.reported_at is null
        and lost.settled_at >= (select lane.light_halted_at from public.naver_shopping_worker_coordination as lane where lane.lane_key = 'global')
    ) then
      -- '답하지 않음'만 푼다. 그 사이 사람이 [정지]를 눌렀거나 시험 1건을 하던 중이었으면 멈춘 채로 둔다.
      update public.naver_shopping_worker_coordination
      set light_halt_reason = null, light_halted_at = null,
          circuit_state = case when circuit_reason = 'device_lost' then 'closed' else circuit_state end,
          circuit_opened_at = case when circuit_reason = 'device_lost' then null else circuit_opened_at end,
          circuit_reason = nullif(circuit_reason, 'device_lost'),
          updated_at = v_now
      where lane_key = 'global' and light_halt_reason = 'device_lost' and circuit_state = 'open';
      if found then
        perform public.mi_note_naver_shopping_light_failure(run.kind, case when v_class = 'release' then 'unreadable' else v_class end, v_code, v_now, run.keyword);
        -- 까닭이 무엇이었든 끊겼다 돌아온 뒤에는 3시간 쉰다.
        update public.naver_shopping_worker_coordination
        set light_pause_until = greatest(coalesce(light_pause_until, v_now), v_now + interval '3 hours')
        where lane_key = 'global';
      end if;
    end if;
  elsif not v_known and p_class = 'halt' then
    -- 묶음 줄을 찾을 수 없는 보안 확인 보고. 있을 수 없는 일이지만 안전한 쪽으로 잠근다.
    perform public.mi_latch_naver_shopping_light(p_halt_reason, v_code, v_now);
  end if;
  -- 방금 이 보고로 잠갔으면, 재던 추적에 그때를 적어 푼 뒤에도 다시 잴 때까지 뒤로 보낸다.
  update public.naver_rank_trackers as tracker
  set light_halted_at = v_now
  from public.naver_shopping_worker_coordination as lane, jsonb_array_elements(run.members) as member
  where v_mine and v_settled and lane.lane_key = 'global'
    and lane.light_halt_reason in ('security_block', 'unreadable_page') and lane.circuit_opened_at = v_now
    and tracker.id = (member ->> 'trackerId')::uuid;
  return (
    select jsonb_build_object('recorded', true, 'settled', v_settled, 'halted', lane.light_halt_reason is not null,
      'haltReason', lane.light_halt_reason, 'pauseUntil', lane.light_pause_until)
    from public.naver_shopping_worker_coordination as lane where lane.lane_key = 'global'
  );
end;
$$;

-- 사람이 누른 [300위까지 보기]. 하루 정한 수(이미 연 것 + 기다리는 것)를 세는 일과 표시를 남기는 일을 한 번에 한다.
create or replace function public.mi_request_naver_shopping_light_check(p_tracker_id uuid, p_request_cap integer default 10)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_now timestamptz := clock_timestamp();
  lane public.naver_shopping_worker_coordination%rowtype;
  tracker public.naver_rank_trackers%rowtype;
  v_used integer;
begin
  select * into lane from public.naver_shopping_worker_coordination where lane_key = 'global' for update;
  if not found then return 'not_ready'; end if;
  select * into tracker from public.naver_rank_trackers where id = p_tracker_id for update;
  if not found or tracker.status <> 'active' then return 'paused'; end if;
  if lane.light_halt_reason is not null or lane.circuit_state <> 'closed' then return 'stopped'; end if;
  if tracker.light_requested_at is not null then return 'already'; end if;
  -- 지금 300위까지 재는 중이면 같은 부탁이다.
  if exists (
    select 1 from public.naver_shopping_light_runs as run, jsonb_array_elements(run.members) as member
    where run.state = 'open' and run.lease_until > v_now
      and (member ->> 'trackerId')::uuid = p_tracker_id and (member ->> 'depth')::integer = 300
  ) then return 'already'; end if;
  if tracker.last_checked_at > v_now - interval '1 hour' then return 'recent'; end if;
  select (select count(*) from public.naver_shopping_light_runs as today
      where today.run_day = (v_now at time zone 'Asia/Seoul')::date and today.kind = 'request'
        and (today.state = 'open' or today.opened_pages > 0))
    + (select count(*) from public.naver_rank_trackers as waiting
      where waiting.status = 'active' and waiting.light_requested_at is not null)
  into v_used;
  if v_used >= p_request_cap then return 'limit'; end if;
  update public.naver_rank_trackers set light_requested_at = v_now where id = p_tracker_id;
  return 'queued';
end;
$$;

do $$
declare signature regprocedure;
begin
  foreach signature in array array[
    'public.mi_naver_shopping_light_members(timestamptz, text, boolean, boolean, boolean, boolean)'::regprocedure,
    'public.mi_settle_naver_shopping_light_run(uuid, text, text, boolean, jsonb, timestamptz)'::regprocedure,
    'public.mi_latch_naver_shopping_light(text, text, timestamptz)'::regprocedure,
    'public.mi_note_naver_shopping_light_failure(text, text, text, timestamptz, text)'::regprocedure,
    'public.mi_begin_naver_shopping_light_run(text, text, uuid, uuid, text, text, text, integer, integer, integer, integer, integer, integer, integer, integer)'::regprocedure,
    'public.mi_open_naver_shopping_light_page(text, uuid, uuid, integer, uuid)'::regprocedure,
    'public.mi_finish_naver_shopping_light_run(text, uuid, uuid, text, timestamptz, integer, integer, integer, jsonb)'::regprocedure,
    'public.mi_fail_naver_shopping_light_run(text, uuid, uuid, text, text, text, jsonb)'::regprocedure,
    'public.mi_request_naver_shopping_light_check(uuid, integer)'::regprocedure
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', signature);
    execute format('grant execute on function %s to service_role', signature);
  end loop;
end;
$$;

-- 상태 확인 스냅샷에 '잴 차례인데 기다리는 것' 한 칸을 더한 것. 예전 함수(인자 5개)는 그대로 두고 인자가 6개인 것을 새로 만든다.
-- 하루 1~2번만 재므로 '커밋이 45분 없음'만으로는 멈춤인지 알 수 없다. coordination 에는 쉬는 때(light_pause_until)도 싣는다. 나머지 칸은 20261017100000 과 글자까지 같다.
create or replace function public.mi_rank_collection_health_snapshot(
  p_overdue_cutoff timestamptz,
  p_stuck_cutoff timestamptz,
  p_never_found_min_checks integer,
  p_place_partial_min_retries integer,
  p_keyword_row_limit integer,
  p_now timestamptz
) returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  -- 용량 원문. 개별 조회 경로의 페이지 상한(10페이지 × 1000행)과 같은 행 수까지만 읽는다.
  -- 순서는 정하지 않는다(개별 조회 경로도 정하지 않는다). 배열과 상한 표시는 같은 행 묶음에서 낸다.
  with product_keyword_sample as materialized (
    select tracker.keyword
    from public.naver_rank_trackers as tracker
    where tracker.status = 'active'
    limit p_keyword_row_limit
  )
  select pg_catalog.jsonb_build_object(
    -- 레인 최신 확인 시각. status 와 무관하게 null 이 아닌 값 중 최신 1건이다.
    'product_latest_checked_at', (
      select tracker.last_checked_at
      from public.naver_rank_trackers as tracker
      where tracker.last_checked_at is not null
      order by tracker.last_checked_at desc
      limit 1
    ),
    'place_latest_checked_at', (
      select tracker.last_checked_at
      from public.naver_place_rank_trackers as tracker
      where tracker.last_checked_at is not null
      order by tracker.last_checked_at desc
      limit 1
    ),
    -- 예정 시각이 경계보다 앞선(같으면 아님) active 추적기가 1건이라도 있는가.
    'product_overdue', exists (
      select 1
      from public.naver_rank_trackers as tracker
      where tracker.status = 'active'
        and tracker.next_check_at < p_overdue_cutoff
    ),
    'place_overdue', exists (
      select 1
      from public.naver_place_rank_trackers as tracker
      where tracker.status = 'active'
        and tracker.next_check_at < p_overdue_cutoff
    ),
    -- 지금 잴 차례이거나(쉬게 해 둔 것은 뺀다) 사람이 먼저 봐 달라고 한 상품 추적 가운데 가장 오래 기다린 것. 없으면 null.
    'product_waiting_since', (
      select pg_catalog.min(least(
        case when tracker.next_check_at <= p_now
          and (tracker.worker_quarantined_until is null or tracker.worker_quarantined_until <= p_now)
        then tracker.next_check_at end,
        case when tracker.light_requested_at <= p_now then tracker.light_requested_at end
      ))
      from public.naver_rank_trackers as tracker
      where tracker.status = 'active'
    ),
    -- global 행이 없으면 null(서버가 제어면 소실로 본다).
    'coordination', (
      select pg_catalog.jsonb_build_object(
        'circuit_state', lane.circuit_state,
        'circuit_reason', lane.circuit_reason,
        'cooldown_until', lane.cooldown_until,
        'primary_seen_at', lane.primary_seen_at,
        'last_success_at', lane.last_success_at,
        'light_pause_until', lane.light_pause_until
      )
      from public.naver_shopping_worker_coordination as lane
      where lane.lane_key = 'global'
    ),
    'latest_run_runtime_version', (
      select run.runtime_version
      from public.naver_shopping_worker_runs as run
      order by run.started_at desc
      limit 1
    ),
    'latest_signature_at', (
      select nonce.created_at
      from public.naver_shopping_worker_nonces as nonce
      order by nonce.created_at desc
      limit 1
    ),
    'never_found', (
      select pg_catalog.count(*)
      from public.naver_rank_trackers as tracker
      where tracker.status = 'active'
        and tracker.check_count >= p_never_found_min_checks
        and tracker.found_count = 0
    ),
    -- 성공 이력이 있으면 last_checked_at, 없으면 created_at 이 앵커다. 경계와 같으면 아니다.
    'stuck', (
      select pg_catalog.count(*)
      from public.naver_rank_trackers as tracker
      where tracker.status = 'active'
        and tracker.last_error is not null
        and (
          tracker.last_checked_at < p_stuck_cutoff
          or (tracker.last_checked_at is null and tracker.created_at < p_stuck_cutoff)
        )
    ),
    'place_partial', (
      select pg_catalog.count(*)
      from public.naver_place_rank_trackers as tracker
      where tracker.status = 'active'
        and tracker.last_error is null
        and tracker.retry_count >= p_place_partial_min_retries
    ),
    'active_product', (
      select pg_catalog.count(*)
      from public.naver_rank_trackers as tracker
      where tracker.status = 'active'
    ),
    'active_product_keywords', coalesce(
      (select pg_catalog.jsonb_agg(sample.keyword) from product_keyword_sample as sample),
      '[]'::jsonb
    ),
    -- 상한까지 꽉 찼으면 뒤에 행이 더 있는지 모른다(개별 조회 경로의 "마지막 허용 페이지도 꽉 찼다").
    'active_product_keywords_truncated', (
      select pg_catalog.count(*) from product_keyword_sample
    ) >= p_keyword_row_limit
  );
$$;

revoke all on function public.mi_rank_collection_health_snapshot(
  timestamptz, timestamptz, integer, integer, integer, timestamptz
) from public, anon, authenticated, service_role;
grant execute on function public.mi_rank_collection_health_snapshot(
  timestamptz, timestamptz, integer, integer, integer, timestamptz
) to service_role;

commit;
