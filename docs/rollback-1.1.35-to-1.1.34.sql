-- 되돌리기: 1.1.35 → 1.1.34 (평소에는 실행하지 않는다)
-- 순서: ① 관리자 화면에서 [긴급 안전 정지] → ② 서버를 1.1.34 커밋으로 되돌려 배포 → ③ 이 파일 → ④ 윈도우 PC 를 1.1.34 로 되돌리는 한 줄.
-- 20261230130000 을 아직 실행하지 않았으면 이 파일은 필요 없다(이름표가 아직 1.1.34 라 오류가 난다). 서버만 되돌리면 된다.
-- 재던 중이었으면 '요구 조건' 오류가 난다. 20분 뒤(묶음의 시간이 끝난 뒤) 다시 실행하면 된다.
-- 바꾸는 것은 런타임 이름표(지문)와 멈춤 표시뿐이다. 순위 기록 · 새 칸 · 새 표는 그대로 남고 옛 서버는 읽지 않는다.
-- 언제나 멈춘 채로 되돌린다(probe_security_block). 옛 방식은 하루 약 1,090쪽을 열므로 저절로 다시 돌게 두지 않는다.
-- 총관리자의 [테스트 1건 검증]이 성공해야 풀린다. 다시 1.1.35 로 갈 때는 20261230120000 · 20261230130000 을 순서대로 다시 실행한다.
begin;

set local lock_timeout = '5s';
lock table public.naver_shopping_worker_coordination in access exclusive mode;
lock table public.naver_shopping_finite_window_targets in share row exclusive mode;
lock table public.naver_shopping_account_priority_requests in share row exclusive mode;
lock table public.naver_shopping_account_priority_members in share row exclusive mode;

do $migration_guard$
declare
  current_row public.naver_shopping_worker_coordination%rowtype;
  coordination_found boolean := false;
  processing_count integer := 0;
  active_request_count integer := 0;
  unfinished_member_count integer := 0;
begin
  select * into current_row
  from public.naver_shopping_worker_coordination
  where lane_key = 'global'
  for update;
  coordination_found := found;

  select (
    (select count(*)
     from public.naver_shopping_rank_lookup_jobs
     where status = 'processing'
       and processing_until > clock_timestamp())
    +
    (select count(*)
     from public.naver_rank_trackers
     where status = 'active'
       and processing_until > clock_timestamp())
  )::integer into processing_count;

  select count(*)::integer into active_request_count
  from public.naver_shopping_account_priority_requests as request
  where request.state = 'active';

  select count(*)::integer into unfinished_member_count
  from public.naver_shopping_account_priority_members as member
  where member.state in ('pending', 'claimed');

  if active_request_count <> 0 or unfinished_member_count <> 0 then
    raise exception 'naver_shopping_rollback_1_1_34_requires_completed_account_priority';
  end if;

  if coordination_found is not true
    or (current_row.runtime_version is not null and (
      current_row.runtime_version is distinct from '1.1.35'
      or current_row.runtime_fingerprint is distinct from
        'e7355498a48dd35c579939b0eadc2b510a96ab68b2c4f0788d56cd8ec819123c'
    ))
    or current_row.cadence_mode is distinct from 'baseline'
    or current_row.cadence_minutes is distinct from 10
    or current_row.circuit_state not in ('closed', 'open')
    or processing_count <> 0
    or current_row.lease_until > clock_timestamp()
    or (current_row.lease_until is null and (
      current_row.lease_worker_id is not null
      or current_row.lease_token is not null
      or current_row.run_id is not null
      or current_row.current_stage is not null
      or current_row.current_page is distinct from 0
      or current_row.current_job_kind is not null
      or current_row.current_tracker_id is not null
      or current_row.current_job_started_at is not null
    ))
    or current_row.probe_started_at is not null then
    raise exception 'naver_shopping_rollback_1_1_34_requires_idle_control_plane';
  end if;
end
$migration_guard$;

alter table public.naver_shopping_finite_window_targets
  drop constraint if exists naver_shopping_finite_window_targets_runtime_version_check;

do $target_transition$
declare
  prior_target_count integer := 0;
  target_updated_count integer := 0;
begin
  select count(*)::integer into prior_target_count
  from public.naver_shopping_finite_window_targets;

  if exists (
    select 1
    from public.naver_shopping_finite_window_targets
    where runtime_version is distinct from '1.1.35'
       or runtime_fingerprint is distinct from
         'e7355498a48dd35c579939b0eadc2b510a96ab68b2c4f0788d56cd8ec819123c'
  ) then
    raise exception 'naver_shopping_rollback_1_1_34_finite_target_identity_mismatch';
  end if;

  update public.naver_shopping_finite_window_targets
  set runtime_version = '1.1.34',
      runtime_fingerprint =
        '5db29dbd1ca354fb50756e073e57c52b2a95f978bea89ba57d7c8c1e41856daf'
  where runtime_version = '1.1.35'
    and runtime_fingerprint = 'e7355498a48dd35c579939b0eadc2b510a96ab68b2c4f0788d56cd8ec819123c';
  get diagnostics target_updated_count = row_count;

  if target_updated_count <> prior_target_count then
    raise exception 'naver_shopping_rollback_1_1_34_target_mismatch';
  end if;
end
$target_transition$;

alter table public.naver_shopping_finite_window_targets
  add constraint naver_shopping_finite_window_targets_runtime_version_check
    check (runtime_version = '1.1.34');

alter table public.naver_shopping_finite_window_targets enable row level security;
alter table public.naver_shopping_finite_window_targets force row level security;
revoke all on table public.naver_shopping_finite_window_targets
from public, anon, authenticated, service_role;
grant select on table public.naver_shopping_finite_window_targets
to service_role;

-- Never inherit a prior runtime's cadence proof or report its identity as
-- current. Last-good atomic collection fields deliberately remain untouched.
do $coordination_transition$
declare
  coordination_updated_count integer := 0;
begin
  update public.naver_shopping_worker_coordination
  set circuit_state = 'open',
      circuit_reason = 'probe_security_block',
      circuit_opened_at = coalesce(circuit_opened_at, clock_timestamp()),
      light_halt_reason = null, -- 다시 1.1.35 로 갈 때 20261230120000 이 위 멈춤을 보고 새로 잠근다
      light_halted_at = null,
      probe_tracker_id = null,
      cadence_mode = 'baseline',
      cadence_minutes = 10,
      stability_started_at = null,
      success_streak = 0,
      runtime_version = null,
      runtime_fingerprint = null,
      lease_worker_id = null,
      lease_token = null,
      lease_until = null,
      run_id = null,
      current_stage = null,
      current_page = 0,
      current_job_kind = null,
      current_tracker_id = null,
      current_job_started_at = null,
      updated_at = clock_timestamp()
  where lane_key = 'global'
    and cadence_mode = 'baseline'
    and cadence_minutes = 10
    and (runtime_version is null or (runtime_version = '1.1.35'
      and runtime_fingerprint = 'e7355498a48dd35c579939b0eadc2b510a96ab68b2c4f0788d56cd8ec819123c'));
  get diagnostics coordination_updated_count = row_count;

  if coordination_updated_count <> 1 then
    raise exception 'naver_shopping_rollback_1_1_34_coordination_mismatch';
  end if;

  -- 옛 서버는 새 묶음을 모른다. 끝맺지 못한 것은 못 잰 것으로 닫고, 한 쪽도 못 연 [300위까지 보기]는 부탁을 되살린다.
  update public.naver_rank_trackers as tracker
  set light_requested_at = coalesce(tracker.light_requested_at, clock_timestamp())
  from public.naver_shopping_light_runs as lost, jsonb_array_elements(lost.members) as member
  where lost.state = 'open' and lost.opened_pages = 0 and coalesce((member ->> 'asked')::boolean, false)
    and tracker.id = (member ->> 'trackerId')::uuid;
  update public.naver_shopping_light_runs
  set state = 'interrupted', settled_at = clock_timestamp(), error_code = 'light_rollback'
  where state = 'open';
end
$coordination_transition$;
create or replace function public.mi_report_naver_shopping_worker_progress(
  p_worker_id text,
  p_lane_token uuid,
  p_run_id uuid,
  p_stage text,
  p_page integer,
  p_job_kind text,
  p_tracker_id uuid,
  p_runtime_version text,
  p_runtime_fingerprint text,
  p_run_trigger text
) returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  expected_runtime_version constant text := '1.1.34';
  expected_runtime_fingerprint constant text :=
    '5db29dbd1ca354fb50756e073e57c52b2a95f978bea89ba57d7c8c1e41856daf';
  updated_count integer := 0;
  normalized_stage text := pg_catalog.lower(pg_catalog.btrim(coalesce(p_stage, '')));
  normalized_kind text := nullif(
    pg_catalog.lower(pg_catalog.btrim(coalesce(p_job_kind, ''))), ''
  );
  normalized_trigger text := pg_catalog.lower(pg_catalog.btrim(coalesce(p_run_trigger, '')));
  v_now timestamptz := clock_timestamp();
begin
  if p_run_id is null
    or normalized_stage not in (
      'claiming', 'navigating', 'collecting', 'submitting', 'completed', 'failed'
    )
    or coalesce(p_page, -1) not between 0 and 8
    or (normalized_kind is not null and normalized_kind not in ('lookup', 'tracker'))
    or normalized_trigger not in (
      'manual',
      'rank-catch-up',
      'rank-0900',
      'rank-1500',
      'rank-remote',
      'mac-standby',
      'github-cloud'
    )
    or pg_catalog.btrim(coalesce(p_runtime_version, ''))
      is distinct from expected_runtime_version
    or pg_catalog.lower(pg_catalog.btrim(coalesce(p_runtime_fingerprint, '')))
      is distinct from expected_runtime_fingerprint then
    return false;
  end if;

  update public.naver_shopping_worker_coordination
  set cadence_mode = case
        when runtime_version is distinct from expected_runtime_version
          or runtime_fingerprint is distinct from expected_runtime_fingerprint
        then 'baseline'
        else cadence_mode
      end,
      cadence_minutes = case
        when runtime_version is distinct from expected_runtime_version
          or runtime_fingerprint is distinct from expected_runtime_fingerprint
        then 10
        else cadence_minutes
      end,
      stability_started_at = case
        when runtime_version is distinct from expected_runtime_version
          or runtime_fingerprint is distinct from expected_runtime_fingerprint
        then null
        else stability_started_at
      end,
      success_streak = case
        when runtime_version is distinct from expected_runtime_version
          or runtime_fingerprint is distinct from expected_runtime_fingerprint
        then 0
        else success_streak
      end,
      run_id = p_run_id,
      runtime_version = expected_runtime_version,
      runtime_fingerprint = expected_runtime_fingerprint,
      current_stage = normalized_stage,
      current_page = p_page,
      current_job_kind = normalized_kind,
      current_tracker_id = p_tracker_id,
      current_job_started_at = coalesce(current_job_started_at, v_now),
      updated_at = v_now
  where lane_key = 'global'
    and lease_worker_id = pg_catalog.lower(pg_catalog.btrim(coalesce(p_worker_id, '')))
    and lease_token = p_lane_token
    and lease_until > v_now
    and circuit_state <> 'open'
    and (run_id is null or run_id = p_run_id);
  get diagnostics updated_count = row_count;
  if updated_count <> 1 then
    return false;
  end if;

  if normalized_stage = 'navigating' then
    insert into public.naver_shopping_worker_runs(
      run_id,
      worker_id,
      run_trigger,
      runtime_version,
      runtime_fingerprint,
      started_at
    ) values (
      p_run_id,
      pg_catalog.lower(pg_catalog.btrim(p_worker_id)),
      normalized_trigger,
      expected_runtime_version,
      expected_runtime_fingerprint,
      v_now
    )
    on conflict (run_id) do nothing;

    if not exists (
      select 1
      from public.naver_shopping_worker_runs as recorded_run
      where recorded_run.run_id = p_run_id
        and recorded_run.worker_id = pg_catalog.lower(pg_catalog.btrim(p_worker_id))
        and recorded_run.run_trigger = normalized_trigger
        and recorded_run.runtime_version = expected_runtime_version
        and recorded_run.runtime_fingerprint = expected_runtime_fingerprint
    ) then
      raise exception 'naver_shopping_worker_run_provenance_mismatch';
    end if;
  end if;

  return true;
end;
$$;
revoke all on function public.mi_report_naver_shopping_worker_progress(
  text, uuid, uuid, text, integer, text, uuid, text, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.mi_report_naver_shopping_worker_progress(
  text, uuid, uuid, text, integer, text, uuid, text, text, text
) to service_role;
commit;
