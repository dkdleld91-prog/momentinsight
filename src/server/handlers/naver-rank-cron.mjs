import { withSupabase } from "@supabase/server";
import { cronAuthorized } from "../cron-auth.mjs";
import { corsHeaders, protectedJson } from "../security.mjs";
import {
  hasShoppingRankConfig,
  hasShoppingRankProviderConfig,
  isHybridLocalWorkerMode,
  isMobileTopFallbackMode,
  shoppingRankConfig,
} from "../naver-shopping/source-status.mjs";
import { latestLocalWorkerSlotAt } from "../naver-shopping/local-worker-schedule.mjs";
import {
  EXPECTED_WORKER_RUNTIME_VERSION,
  WORKER_COMMIT_STALL_MINUTES,
  latestCommitInstant,
  workerCommitStalledFromSignals,
  workerOutdatedFromSignals,
} from "../naver-shopping/worker-runtime-expectation.mjs";
import { prewarmShoppingRankProvider } from "../naver-shopping/provider-runtime.mjs";
import { requestShoppingWorkerWake } from "../naver-shopping/worker-wake.mjs";
import { oldestWaitingProduct, waitingAfterPause } from "../naver-shopping/collection-waiting.mjs";
import { runDueTrackers } from "./naver-rank-trackers.mjs";

const DEFAULT_CRON_BATCH = 1;
const MAX_CRON_BATCH = 5;
const HYBRID_WORKER_GRACE_MINUTES = 60;
export const HYBRID_WORKER_SILENCE_MINUTES = 30;
export const NAVER_RANK_PROVIDER_NOT_CONFIGURED = "NAVER_RANK_PROVIDER_NOT_CONFIGURED";
export const NAVER_RANK_PROVIDER_WARMING = "NAVER_RANK_PROVIDER_WARMING";
export const NAVER_RANK_PROVIDER_UNAVAILABLE = "NAVER_RANK_PROVIDER_UNAVAILABLE";
export const NAVER_RANK_CRON_ITEM_FAILURE = "NAVER_RANK_CRON_ITEM_FAILURE";
export const NAVER_RANK_WORKER_SILENT = "NAVER_RANK_WORKER_SILENT";
export const NAVER_RANK_WORKER_SIGNAL_UNKNOWN = "NAVER_RANK_WORKER_SIGNAL_UNKNOWN";
export const NAVER_RANK_WORKER_OUTDATED = "NAVER_RANK_WORKER_OUTDATED";
// 2026-09-03(F11): SILENT(진척 표식 자체가 낡음)와 구분되는 네 번째 실패 축.
// "레인 확보(primary_seen_at)는 30분 안쪽인데 수집 성공(last_success_at)이 45분 이상
// 없다" — 트래커 격리 코드로 전 키워드가 실패한 게이트 장애(2시간)에서 진척 판정이
// active 로 남아 크론이 영구 202 를 내던 사각지대다. 기존 SILENT 의 의미·문구는 불변이다.
// (2026-09-27: 판정 함수의 기준이 "90분 초과·하트비트 15분 안쪽" → "45분 이상"으로 바뀌었다.)
// (2026-09-29, 1.1.34: "수집 성공"은 last_success_at 과 상품 추적기 MAX(last_checked_at) 중 최신 —
//  유한 창 커밋 포함, 헬스 commitStalled 와 같은 재료다.)
export const NAVER_RANK_WORKER_NO_COMMIT = "NAVER_RANK_WORKER_NO_COMMIT";

export function productRankCronBatchLimit(url) {
  const requested = Number(url.searchParams.get("limit"));
  if (!Number.isFinite(requested)) return DEFAULT_CRON_BATCH;
  return Math.max(1, Math.min(MAX_CRON_BATCH, Math.trunc(requested)));
}

export function productRankCronProviderConfigured(env = shoppingRankConfig()) {
  return hasShoppingRankConfig(env);
}

export async function productRankCronProviderReadiness(env = shoppingRankConfig(), options = {}) {
  if (!productRankCronProviderConfigured(env)) {
    return {
      ready: false,
      status: "not_configured",
      errorCode: NAVER_RANK_PROVIDER_NOT_CONFIGURED,
      retryable: false,
      retryAfterSeconds: 0,
      httpStatus: 503,
    };
  }
  if (isHybridLocalWorkerMode(env)) {
    return {
      ready: false,
      status: "hybrid_local_worker_ready",
      errorCode: "",
      retryable: false,
      retryAfterSeconds: 0,
      httpStatus: 200,
      fullCoverageReady: false,
      fullCoverageConfigured: true,
    };
  }
  if (isMobileTopFallbackMode(env)) {
    return {
      ready: false,
      status: "mobile_top_fallback_ready",
      errorCode: "",
      retryable: false,
      retryAfterSeconds: 0,
      httpStatus: 200,
      fullCoverageReady: false,
    };
  }
  if (!hasShoppingRankProviderConfig(env)) {
    return {
      ready: false,
      status: "misconfigured",
      errorCode: NAVER_RANK_PROVIDER_NOT_CONFIGURED,
      retryable: false,
      retryAfterSeconds: 0,
      httpStatus: 503,
    };
  }
  const prewarm = options.prewarm || prewarmShoppingRankProvider;
  return prewarm(env, options);
}

export function hybridWorkerGraceActive(date = new Date(), graceMinutes = HYBRID_WORKER_GRACE_MINUTES) {
  const nowMs = date.getTime();
  const slotMs = Date.parse(latestLocalWorkerSlotAt(date));
  const durationMs = Math.max(15, Math.min(180, Number(graceMinutes || HYBRID_WORKER_GRACE_MINUTES))) * 60_000;
  return Number.isFinite(nowMs) && Number.isFinite(slotMs) && nowMs >= slotMs && nowMs < slotMs + durationMs;
}

export function productRankCronExecutionMode(readiness = {}, options = {}) {
  if (readiness.ready === true) {
    return { run: true, mobileTopFallbackOnly: false };
  }
  if (readiness.status === "hybrid_local_worker_ready") {
    // The durable Chrome cycle is the sole rank authority in hybrid mode.
    // A server-side fallback would bypass its cursor and collect the same
    // keyword again before every eligible keyword has completed the cycle.
    return {
      run: false,
      mobileTopFallbackOnly: false,
      deferredToLocalWorker: true,
    };
  }
  if (readiness.status === "mobile_top_fallback_ready") {
    return { run: true, mobileTopFallbackOnly: true };
  }
  return { run: false, mobileTopFallbackOnly: false };
}

// 워커 신호는 3상태다: active / silent / unknown.
// unknown(supabaseAdmin 부재 · PostgREST error · throw)을 silent 로 뭉치면 권한 문제나
// 스키마 드리프트, 일시적 DB 5xx 를 "중앙 Chrome 이 죽었다"고 단정해 진단이 한 단계
// 어긋난다. 두 상태 모두 크론은 실패로 다루되(fail-closed) 코드와 메시지를 분리한다.
//
// 판정 근거는 "서명(nonce)"이 아니라 "진척"이다. nonce 는 서명 검증 직후, 본문
// JSON.parse 와 모든 action 분기보다 먼저 삽입되므로(naver-shopping-local-worker.mjs 의
// consumeNonce) 서명만 반복하고 아무 일도 하지 못하는 워커도 매분 nonce 를 남긴다.
// 실측(2026-09-01T08:30Z 프로덕션 읽기 전용 조회): 최신 nonce 는 54초 전인데
// naver_rank_snapshots 최신 checked_at 은 15.1시간 전, worker_coordination.primary_seen_at
// 은 14.4시간 전, last_success_at 은 15.1시간 전, 깨우기 요청은 2.5시간째 미소비였다.
// nonce 기준으로는 이 15시간 중단이 그대로 202 ok 로 나간다.
// 그래서 코디네이션 행의 두 진척 표식을 본다.
//   primary_seen_at — primary 워커가 전역 레인을 claim 할 때만 갱신된다
//     (mi_claim_naver_shopping_worker_lane). 일이 없어도 워커가 살아 있으면 갱신된다.
//   last_success_at — 실제 수집 성공 시각(원자적 300위 묶음 커밋 뒤에만 찍힌다).
// 둘 중 최신값이 HYBRID_WORKER_SILENCE_MINUTES 안이면 active 다.
// 2026-09-29(1.1.34): 유한 창 커밋은 last_success_at 을 갱신하지 않고 상품 추적기 표의
// last_checked_at 만 찍는다. 코디네이션만으로 실패(SILENT·NO_COMMIT)로 보일 때에 한해 그 표의
// MAX(last_checked_at) 을 한 번 더 읽어 진척·커밋 재료에 넣는다 — 헬스(rank-collection-health.mjs)의
// 커밋 축과 같은 "마지막 커밋"이다. 아래 hybridWorkerFailure 주석 참고.
const WORKER_COORDINATION_TABLE = "naver_shopping_worker_coordination";
const WORKER_RUNS_TABLE = "naver_shopping_worker_runs";
const WORKER_NONCE_TABLE = "naver_shopping_worker_nonces";
const PRODUCT_TRACKER_TABLE = "naver_rank_trackers";

// 1.1.35: 주 기기가 꺼져 있어도 대기 기기가 연락하고 있으면 침묵이 아니다(light_seen = 기기마다 마지막 연락).
export function hybridWorkerProgressAt(row) {
  const seen = row?.light_seen && typeof row.light_seen === "object" ? Object.values(row.light_seen).map((one) => one?.at) : [];
  const stamps = [row?.primary_seen_at, row?.last_success_at, ...seen]
    .map((value) => Date.parse(String(value || "")))
    .filter((value) => Number.isFinite(value));
  return stamps.length ? Math.max(...stamps) : 0;
}

// 코디네이션 행 한 줄 읽기. 어떤 실패(supabaseAdmin 부재 · PostgREST error · 체인
// throw · 행 없음)도 전부 null 로 접는다 — 조회 실패를 "수집기 사망"으로 번역하면
// 스키마 드리프트나 권한 문제 한 번이 곧바로 503 거짓 경보가 된다.
// 2026-09-03(F11): 판정이 둘(침묵 축·커밋 축)로 늘면서 같은 행을 두 번 읽지 않도록
// 조회를 이 함수 하나로 모았다. 아래 두 판정기는 모두 이 행 하나에서 나온다.
async function hybridWorkerCoordinationRow(ctx) {
  if (!ctx?.supabaseAdmin) return null;
  try {
    const read = (columns) => ctx.supabaseAdmin
      .from(WORKER_COORDINATION_TABLE)
      .select(columns)
      .eq("lane_key", "global")
      .limit(1);
    let { data, error } = await read("primary_seen_at, last_success_at, light_seen, light_pause_until");
    if (error && /light_|schema cache/iu.test(error.message || "")) ({ data, error } = await read("primary_seen_at, last_success_at"));
    if (error) return null;
    const row = Array.isArray(data) ? data[0] : data;
    return row || null;
  } catch {
    // A missing coordination row or transient DB read must never be reported as
    // a dead collector. This is the fail-safe path during staged rollout.
    return null;
  }
}

// 행 → "active" | "silent" | "unknown". 순수 판정이라 조회 실패를 볼 일이 없다.
// 세 번째 인자(1.1.34)는 상품 추적기 표 MAX(last_checked_at) 이다 — 유한 창 커밋도 진척이다.
// 헬스와 같은 latestCommitInstant 로 걸러 now+2분을 넘게 앞선 작업기 시각은 쓰지 않는다.
// "unknown" 은 코디네이션 표식만으로 정한다(행을 못 읽으면 상품 표로 메우지 않는다).
function hybridWorkerSignalFromRow(row, date = new Date(), productLastCheckedAt = "") {
  const nowMs = date.getTime();
  if (!row || !Number.isFinite(nowMs)) return "unknown";
  const coordinationProgressMs = hybridWorkerProgressAt(row);
  // 두 표식이 모두 비어 있으면(최초 배치 직후 등) 침묵이라 단정하지 않는다.
  if (coordinationProgressMs <= 0) return "unknown";
  const productCommitMs = latestCommitInstant({ lastCheckedAt: productLastCheckedAt, now: nowMs }) ?? 0;
  const progressMs = Math.max(coordinationProgressMs, productCommitMs);
  return progressMs >= nowMs - HYBRID_WORKER_SILENCE_MINUTES * 60_000 ? "active" : "silent";
}

export async function hybridWorkerSignal(ctx, date = new Date()) {
  if (!ctx?.supabaseAdmin || !Number.isFinite(date.getTime())) return "unknown";
  return hybridWorkerSignalFromRow(await hybridWorkerCoordinationRow(ctx), date);
}

// 2026-09-03(F11): "레인은 잡히는데 커밋이 없다" 판정. 순수 함수이고 판정 자체는
// workerCommitStalledFromSignals(단일 구현)에 맡긴다 — 헬스 API 의
// lanes.product.commitStalled 와 축이 갈라지면 한쪽은 정지, 다른 쪽은 정상이라고
// 동시에 보고하는 구간이 생기기 때문이다.
// 이 축이 필요한 이유(2026-09-03 게이트 장애 2시간): 트래커 격리 코드로 전 키워드가
// 실패해도 primary_seen_at 은 레인 claim 시 매분 갱신돼 위 진척 판정이 active 로 남고,
// 크론은 영구 202 ok 를 냈다. 침묵(SILENT)은 "레인 확보조차 없음"이고 여기는 "확보만
// 있고 성과가 없음"이라, 두 코드는 절대 섞이지 않는다.
// 행이 없거나 표식이 파싱되지 않으면 null(단정하지 않음)이다.
// 2026-09-29(1.1.34): 세 번째 인자는 상품 추적기 표 MAX(last_checked_at) 이다(없으면 1.1.33 과 같다).
// 유한 창 커밋은 last_success_at 을 갱신하지 않으므로 헬스와 같은 두 재료로 판정한다.
// 2026-12-30(1.1.35): 하루 1~2번만 재므로 네 번째 인자(잴 차례인데 가장 오래 기다린 것의 예정 시각)까지 봐야 멈춤이다.
// "" = 기다리는 것이 없음, null = 읽지 못함(25시간 넘게 커밋이 없는 것만 본다), undefined = 넘기지 않음(예전처럼 커밋 나이만 본다).
export function hybridWorkerNoCommitFailure(row, date = new Date(), productLastCheckedAt = "", waitingSince = undefined) {
  if (!row) return null;
  const nowMs = date instanceof Date ? date.getTime() : Number(date);
  if (!Number.isFinite(nowMs)) return null;
  const stalled = workerCommitStalledFromSignals({
    primarySeenAt: row.primary_seen_at,
    lastSuccessAt: row.last_success_at,
    lastCheckedAt: productLastCheckedAt,
    waitingSince,
    now: nowMs,
  });
  if (!stalled) return null;
  return {
    code: NAVER_RANK_WORKER_NO_COMMIT,
    status: "worker_no_commit",
    message: `순위를 잴 차례인데 중앙 작업기가 ${WORKER_COMMIT_STALL_MINUTES}분 이상 수집 성공을 한 건도 기록하지 못했습니다. 수집 게이트 상태를 확인해주세요.`,
  };
}

// 상품 추적기 표 MAX(last_checked_at) 한 줄. 헬스(rank-collection-health.mjs latestCheckedAt)와 같은
// 조회다. 어떤 실패(supabaseAdmin 부재 · PostgREST error · 체인 throw)도 null 로 접는다 — 호출자는
// null 이면 코디네이션만의 판정(1.1.33 과 같다)을 낸다. 행이 없으면 빈 문자열(표식 없음)이다.
export async function hybridWorkerProductLastCheckedAt(ctx) {
  if (!ctx?.supabaseAdmin) return null;
  try {
    const { data, error } = await ctx.supabaseAdmin
      .from(PRODUCT_TRACKER_TABLE)
      .select("last_checked_at")
      .not("last_checked_at", "is", null)
      .order("last_checked_at", { ascending: false })
      .limit(1);
    if (error || !Array.isArray(data)) return null;
    return String(data[0]?.last_checked_at || "");
  } catch {
    return null;
  }
}

// 코디네이션 행(과 선택 인자 상품 MAX(last_checked_at))에서 나오는 실패 한 가지 또는 null. 순수 함수다.
// 진척(SILENT 축)과 커밋(NO_COMMIT 축)이 같은 상품 표식을 함께 쓴다.
function hybridWorkerProgressFailure(row, date, productLastCheckedAt = "", waitingSince = undefined) {
  const signal = hybridWorkerSignalFromRow(row, date, productLastCheckedAt);
  // 진척이 active 여도 끝이 아니다 — 커밋 축(F11)이 남아 있다. 커밋이 45분 안이면 null 이다.
  if (signal === "active") return hybridWorkerNoCommitFailure(row, date, productLastCheckedAt, waitingSince);
  if (signal === "unknown") {
    return {
      code: NAVER_RANK_WORKER_SIGNAL_UNKNOWN,
      status: "worker_signal_unknown",
      message: "중앙 Chrome 자동 순환 작업기의 진척 기록을 읽지 못했습니다. 수집기 상태를 단정할 수 없습니다.",
    };
  }
  return {
    code: NAVER_RANK_WORKER_SILENT,
    status: "worker_silent",
    message: `중앙 Chrome 자동 순환 작업기가 ${HYBRID_WORKER_SILENCE_MINUTES}분 넘게 레인 확보도 수집 성공도 기록하지 않아 순위 수집이 멈췄습니다.`,
  };
}

export async function hybridWorkerRecentlyActive(ctx, date = new Date()) {
  return (await hybridWorkerSignal(ctx, date)) === "active";
}

// 낡은 실행본 판정. 순수 함수이므로 유예 창(hybridWorkerGraceActive)도, 날짜 계산도
// 전혀 참조하지 않는다 — 그 독립성 자체가 계약이다. 버전 불일치는 예열 상태가 아니다.
// 메시지에는 버전 문자열도 기기 이름도 담지 않는다. 크론 응답은 대표님 화면까지
// 흘러갈 수 있는 표면이라, 조치 문장만 남기고 식별 정보는 서버 안에 둔다.
export function hybridWorkerOutdatedFailure(input = {}) {
  const outdated = workerOutdatedFromSignals({
    lastRunRuntimeVersion: input.lastRunRuntimeVersion,
    lastSignatureAt: input.lastSignatureAt,
    now: input.now,
  });
  if (!outdated) return null;
  return {
    code: NAVER_RANK_WORKER_OUTDATED,
    status: "worker_outdated",
    message: "윈도우 수집 작업기가 서버가 요구하는 최신 실행본보다 낮은 버전이라 서버가 요청을 거부하고 있습니다. 수집기를 업데이트해주세요.",
  };
}

// 판정 재료 두 가지를 읽어 온다. 어떤 실패도 판정으로 번지지 않게 전부 null 로 접는다
// (supabaseAdmin 부재 · PostgREST error · 체인 throw). 여기서 "모르겠음"을 낡음으로
// 오해하면 크론이 매 슬롯 503 을 쏘는 거짓 경보가 되므로, 이 경로는 절대 fail-open
// 하지 않는다.
// 서명 표는 버전이 실제로 어긋났을 때만 읽는다. 버전이 같거나 실행 이력이 없으면
// 판정은 이미 "낡지 않음"으로 끝났고, 서명은 그 결론을 뒤집지 못한다(AND 조건이다).
// 정상 구간에서 왕복 1회로 끝난다는 뜻이기도 하다.
export async function hybridWorkerRuntimeSignals(ctx) {
  if (!ctx?.supabaseAdmin) return null;
  try {
    const runs = await ctx.supabaseAdmin
      .from(WORKER_RUNS_TABLE)
      .select("runtime_version")
      .order("started_at", { ascending: false })
      .limit(1);
    if (runs?.error) return null;
    const runRow = Array.isArray(runs?.data) ? runs.data[0] : runs?.data;
    const lastRunRuntimeVersion = String(runRow?.runtime_version || "");
    if (!lastRunRuntimeVersion || lastRunRuntimeVersion === EXPECTED_WORKER_RUNTIME_VERSION) {
      return { lastRunRuntimeVersion, lastSignatureAt: "" };
    }
    const nonces = await ctx.supabaseAdmin
      .from(WORKER_NONCE_TABLE)
      .select("created_at")
      .order("created_at", { ascending: false })
      .limit(1);
    if (nonces?.error) return null;
    const nonceRow = Array.isArray(nonces?.data) ? nonces.data[0] : nonces?.data;
    return { lastRunRuntimeVersion, lastSignatureAt: String(nonceRow?.created_at || "") };
  } catch {
    return null;
  }
}

// 하이브리드 모드의 실패 신호. 유예(HYBRID_WORKER_GRACE_MINUTES) 안에서는 워커가 아직
// 첫 레인을 잡지 않았을 수 있으므로 판정하지 않는다 — 크론 슬롯(:05/:10/:15)이
// 깨우기 직후라서 매 슬롯마다 거짓 실패가 난다. 유예가 끝났는데도 최근 진척이 없으면
// 그 상태를 202 ok 로 감추지 않고 실패로 보고하되, 판독 불가는 침묵과 구분해 보고한다.
//
// 낡은 실행본 검사만은 유예보다 먼저, 유예와 무관하게 돌린다. 버전 불일치는 "아직
// 첫 레인을 잡는 중"이 아니라 서버가 매 요청을 400 으로 거부하는 확정 상태라서,
// 시간이 지나도 저절로 낫지 않는다. 실제로 2026-09-01 의 17시간 중단을 감춘 것이
// 바로 이 60분 유예였다 — 09:00 슬롯 직후 유예가 열리고, 유예가 끝나면 침묵 판정이
// 나가야 하는데 그 사이 매 슬롯이 유예에 걸려 계속 202 ok 로 빠져나갔다.
export async function hybridWorkerFailure(ctx, date = new Date()) {
  const runtimeSignals = await hybridWorkerRuntimeSignals(ctx);
  if (runtimeSignals) {
    const outdated = hybridWorkerOutdatedFailure({ ...runtimeSignals, now: date });
    if (outdated) return outdated;
  }
  if (hybridWorkerGraceActive(date)) return null;
  const row = await hybridWorkerCoordinationRow(ctx);
  // 유예 안에서는 커밋 축도 판정하지 않는다(슬롯 직후 첫 커밋까지 몇 분은 정상 무커밋 구간이다).
  // 코디네이션만으로 진척·커밋이 신선하면 여기서 null 로 빠져 기존 202 경로 그대로다 — 추가
  // 조회가 없다(정상 경로 왕복 불변). 코디네이션을 못 읽으면(unknown) 상품 표로 메우지 않는다.
  const coordinationOnly = hybridWorkerProgressFailure(row, date);
  if (coordinationOnly?.code === NAVER_RANK_WORKER_SIGNAL_UNKNOWN) return coordinationOnly;
  if (!coordinationOnly && latestCommitInstant({ lastSuccessAt: row.last_success_at }) !== null) return null;
  // 2026-09-29(1.1.34): 유한 창 커밋은 last_success_at 을 갱신하지 않는다. SILENT·NO_COMMIT 으로
  // 보일 때만 상품 추적기 표를 한 번 더 읽어 헬스와 같은 "마지막 커밋"(두 표식 중 최신)으로 다시
  // 판정한다. 두 표식 중 최신은 코디네이션 표식보다 오래될 수 없으므로 이 재판정은 실패를 풀기만
  // 하고 새로 만들지 않는다(SILENT → null/SILENT, NO_COMMIT → null/NO_COMMIT).
  // 예외 하나: last_success_at 이 비어 있으면(신규 배치 등) 코디네이션만으로는 커밋 축을 단정하지
  // 않으므로, 헬스와 같게 상품 표 하나로 판정한다(그때만 null → NO_COMMIT 이 될 수 있다).
  // 1.1.35: 가벼운 수집은 저장할 때마다 last_success_at 을 찍으므로 상품 표를 읽지 못해도 기다리는 것과 함께 판정한다.
  const productLastCheckedAt = (await hybridWorkerProductLastCheckedAt(ctx)) ?? "";
  const waitingSince = await oldestWaitingProduct(ctx, date.getTime()).catch(() => null);
  return hybridWorkerProgressFailure(row, date, productLastCheckedAt, waitingAfterPause(waitingSince, row?.light_pause_until, [row?.last_success_at, productLastCheckedAt], date.getTime()));
}

function safeCount(value) {
  const count = Number(value);
  return Number.isInteger(count) && count >= 0 ? count : 0;
}

export function safeProductRankCronSummary(summary = {}) {
  const now = String(summary?.now || "");
  return {
    now: Number.isFinite(Date.parse(now)) ? now : "",
    checked: safeCount(summary?.checked),
    succeeded: safeCount(summary?.succeeded),
    preserved: safeCount(summary?.preserved),
    failed: safeCount(summary?.failed),
    remaining: safeCount(summary?.remaining),
    drained: summary?.drained === true,
    configured: summary?.configured === true,
    rankSourceReady: summary?.rankSourceReady === true,
  };
}

function json(request, body, status = 200) {
  return protectedJson(request, body, status, {
    methods: "GET, POST, OPTIONS",
    headers: "authorization, content-type",
  });
}

export default {
  fetch: withSupabase({ auth: "none" }, async (request, ctx) => {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(request, {
      methods: "GET, POST, OPTIONS",
      headers: "authorization, content-type",
    }) });
    if (!["GET", "POST"].includes(request.method)) {
      return json(request, { ok: false, message: "Method not allowed" }, 405);
    }
    if (!cronAuthorized(request)) {
      return json(request, { ok: false, message: "Unauthorized cron request" }, 401);
    }

    try {
      const url = new URL(request.url);
      const drainMode = url.searchParams.get("mode") === "drain";
      const rankProvider = shoppingRankConfig();
      const providerReadiness = await productRankCronProviderReadiness(rankProvider);
      const executionMode = productRankCronExecutionMode(providerReadiness);
      if (executionMode.deferredToLocalWorker) {
        const remoteWakeRequested = await requestShoppingWorkerWake(ctx, "rank-cron-cycle");
        if (!remoteWakeRequested) {
          return json(request, {
            ok: false,
            code: "NAVER_RANK_WORKER_WAKE_FAILED",
            message: "중앙 자동 순환 작업기를 깨우지 못해 순서를 보존한 채 대기합니다.",
            claimed: 0,
          }, 503);
        }
        const workerFailure = await hybridWorkerFailure(ctx, new Date());
        if (workerFailure) {
          return json(request, {
            ok: false,
            code: workerFailure.code,
            message: workerFailure.message,
            claimed: 0,
            sourceStatus: {
              shoppingRank: { status: workerFailure.status },
            },
          }, 503);
        }
        return json(request, {
          ok: true,
          deferred: true,
          remoteWakeRequested: true,
          // 깨우기 "요청을 기록했다"까지가 확인된 사실이다. 요청이 실제로 소비됐는지는
          // 이 응답 시점에 확인되지 않는다(실측: 미소비 깨우기가 2.5시간 남아 있던 사례).
          // 단정은 바로 위에서 확인한 진척 기록까지만 한다.
          message: `중앙 Chrome 300위 자동 순환에 깨우기를 요청했고 작업기는 최근 ${HYBRID_WORKER_SILENCE_MINUTES}분 이내 진척을 기록했습니다. 기존 순서를 유지합니다.`,
          summary: safeProductRankCronSummary({
            now: new Date().toISOString(),
            checked: 0,
            succeeded: 0,
            preserved: 0,
            failed: 0,
            remaining: 0,
            drained: true,
            configured: true,
            rankSourceReady: true,
          }),
          sourceStatus: {
            shoppingRank: { status: "worker_priority" },
          },
        }, 202);
      }
      if (!executionMode.run) {
        const providerNotConfigured = providerReadiness.status === "not_configured";
        const code = providerNotConfigured
          ? NAVER_RANK_PROVIDER_NOT_CONFIGURED
          : NAVER_RANK_PROVIDER_WARMING;
        return json(request, {
          ok: false,
          code,
          retryable: providerReadiness.retryable === true,
          retryAfter: Number(providerReadiness.retryAfterSeconds || 0),
          message: providerNotConfigured
            ? "네이버 상품 순위 수집원이 연결되지 않아 대기열을 시작하지 않았습니다."
            : "네이버 상품 순위 수집원을 준비하고 있어 대기열을 아직 시작하지 않았습니다.",
          claimed: 0,
          sourceStatus: {
            shoppingRank: { status: providerReadiness.status },
          },
        }, 503);
      }
      const summary = await runDueTrackers(ctx, {
        agencyCode: url.searchParams.get("agencyCode") || "",
        limit: productRankCronBatchLimit(url),
        env: executionMode.mobileTopFallbackOnly
          ? { ...rankProvider, mobileTopFallbackOnly: true }
          : rankProvider,
      });
      const safeSummary = safeProductRankCronSummary(summary);
      if (!summary.configured) {
        return json(request, {
          ok: false,
          code: NAVER_RANK_PROVIDER_NOT_CONFIGURED,
          message: "네이버 상품 순위 수집원이 연결되지 않아 대기열을 시작하지 않았습니다.",
          claimed: 0,
          sourceStatus: {
            shoppingRank: { status: "not_configured" },
          },
        }, 503);
      }
      if (summary.rankSourceReady === false) {
        const sourceErrorCode = String(summary.errorCode || NAVER_RANK_PROVIDER_UNAVAILABLE);
        const sourceStatus = sourceErrorCode === "SHOPPING_RANK_PROVIDER_UNAUTHORIZED"
          ? "unauthorized"
          : (sourceErrorCode === "SHOPPING_RANK_PROVIDER_MISCONFIGURED"
            || sourceErrorCode === "SHOPPING_RANK_SOURCE_NOT_CONFIGURED")
            ? "misconfigured"
            : "unavailable";
        const sourceMessage = sourceStatus === "unauthorized"
          ? "네이버 상품 순위 수집원 인증이 올바르지 않아 남은 대기열을 보존했습니다."
          : sourceStatus === "misconfigured"
            ? "네이버 상품 순위 수집원 설정이 올바르지 않아 남은 대기열을 보존했습니다."
            : "네이버 상품 순위 수집원이 갱신 중 준비 상태를 잃어 남은 대기열을 보존했습니다.";
        return json(request, {
          ok: false,
          code: sourceErrorCode,
          retryable: summary.retryable === true,
          message: sourceMessage,
          summary: safeSummary,
          sourceStatus: {
            shoppingRank: { status: sourceStatus },
          },
        }, 503);
      }
      if (summary.checked > 0 && summary.failed > 0) {
        return json(request, {
          ok: false,
          code: NAVER_RANK_CRON_ITEM_FAILURE,
          message: "일부 네이버 상품 순위 자동 갱신이 실패했습니다.",
          summary: safeSummary,
        }, 502);
      }
      if (!summary.drained && !drainMode) {
        return json(request, {
          ok: false,
          message: "네이버 상품 순위 갱신 대기열이 남아 있습니다.",
          summary: safeSummary,
        }, 503);
      }
      return json(request, {
        ok: true,
        summary: safeSummary,
        sourceStatus: {
          shoppingRank: { status: "ready" },
        },
      });
    } catch (error) {
      return json(request, {
        ok: false,
        message: "네이버 상품 순위 자동 갱신 중 오류가 발생했습니다.",
        detail: process.env.NODE_ENV === "development" ? error?.message : undefined,
      }, 500);
    }
  }),
};
