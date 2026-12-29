-- Runtime 1.1.35 (2026-12-30): light collection. One keyword per run, one result page per
-- exchange, stop as soon as the product is found, never open the same page twice.
-- Why: from 2026-12-26 Naver showed its security check on every collection device. The old
-- runtime opened about 1,090 result pages a day (7-day ledger: 856 group commits x 8 pages,
-- about 80 of them read again). The new plan opens about 77 to 94 pages a day.
-- What changed outside this file:
--  * 20261230120000_naver_shopping_light_collection.sql (runtime-neutral, applied before this
--    one) adds the light begin, open, finish and fail RPCs, the daily page and request caps and
--    the health snapshot with the oldest waiting tracker.
--  * One security check stops everything: light_halt_reason latches the lane until the owner's
--    single verification item is really saved. There is no automatic retry after it.
--  * The commit alarm now means "a tracker is due and nothing was committed for 45 minutes".
-- This migration only moves the runtime identity pins: the finite-window target
-- rows, the coordination row and the progress entry gate (the single
-- allowlisted runtime-literal carrier, scripts/migration-runtime-literal-audit.mjs).
-- Apply right after the 1.1.35 server release is live and the coordination row
-- is idle on 1.1.34 (the release itself stops the 1.1.34 worker at the HTTP gate).
-- A lane that is stopped by the latch counts as idle: nothing can run while it is latched, and
-- this file neither opens nor clears it. Any other open or half-open circuit is still refused.
-- A lease that already ran out (a worker the new server no longer answers) also counts as idle and
-- is cleared here. Null pins are accepted: that is what docs/rollback-1.1.35-to-1.1.34.sql leaves.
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
    raise exception 'naver_shopping_runtime_1_1_35_requires_completed_account_priority';
  end if;

  if coordination_found is not true
    or (current_row.runtime_version is not null and (
      current_row.runtime_version is distinct from '1.1.34'
      or current_row.runtime_fingerprint is distinct from
        '5db29dbd1ca354fb50756e073e57c52b2a95f978bea89ba57d7c8c1e41856daf'
    ))
    or current_row.cadence_mode is distinct from 'baseline'
    or current_row.cadence_minutes is distinct from 10
    or not (
      (current_row.circuit_state = 'closed'
        and current_row.circuit_reason is null
        and current_row.cooldown_until is null
        and current_row.probe_tracker_id is null)
      or (current_row.circuit_state = 'open' and current_row.light_halt_reason is not null)
    )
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
    raise exception 'naver_shopping_runtime_1_1_35_requires_idle_control_plane';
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
    where runtime_version is distinct from '1.1.34'
       or runtime_fingerprint is distinct from
         '5db29dbd1ca354fb50756e073e57c52b2a95f978bea89ba57d7c8c1e41856daf'
  ) then
    raise exception 'naver_shopping_runtime_1_1_35_finite_target_identity_mismatch';
  end if;

  update public.naver_shopping_finite_window_targets
  set runtime_version = '1.1.35',
      runtime_fingerprint =
        '5de9e3296d29a3830ad21f76840a1ccae33ce72f1e4062272a8162ffe3d032bd'
  where runtime_version = '1.1.34'
    and runtime_fingerprint = '5db29dbd1ca354fb50756e073e57c52b2a95f978bea89ba57d7c8c1e41856daf';
  get diagnostics target_updated_count = row_count;

  if target_updated_count <> prior_target_count then
    raise exception 'naver_shopping_runtime_1_1_35_target_mismatch';
  end if;
end
$target_transition$;

alter table public.naver_shopping_finite_window_targets
  add constraint naver_shopping_finite_window_targets_runtime_version_check
    check (runtime_version = '1.1.35');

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
  set cadence_mode = 'baseline',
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
      -- 배포는 언제나 멈춘 채로 시작한다. 이미 멈춰 있으면 그 까닭을 그대로 둔다. 총관리자의 [테스트 1건 검증]이 저장돼야 돈다.
      circuit_state = 'open',
      circuit_reason = coalesce(circuit_reason, 'release_check'),
      circuit_opened_at = coalesce(circuit_opened_at, clock_timestamp()),
      light_halt_reason = coalesce(light_halt_reason, 'release_check'),
      light_halted_at = coalesce(light_halted_at, clock_timestamp()),
      updated_at = clock_timestamp()
  where lane_key = 'global'
    and cadence_mode = 'baseline'
    and cadence_minutes = 10
    and (runtime_version is null or (runtime_version = '1.1.34'
      and runtime_fingerprint = '5db29dbd1ca354fb50756e073e57c52b2a95f978bea89ba57d7c8c1e41856daf'));
  get diagnostics coordination_updated_count = row_count;

  if coordination_updated_count <> 1 then
    raise exception 'naver_shopping_runtime_1_1_35_coordination_mismatch';
  end if;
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
  expected_runtime_version constant text := '1.1.35';
  expected_runtime_fingerprint constant text :=
    '5de9e3296d29a3830ad21f76840a1ccae33ce72f1e4062272a8162ffe3d032bd';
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
