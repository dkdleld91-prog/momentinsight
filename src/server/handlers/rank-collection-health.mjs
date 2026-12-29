import { withSupabase } from "@supabase/server";
import { corsHeaders, protectedJson } from "../security.mjs";
import {
  RANK_NEVER_FOUND_MIN_CHECKS,
  RANK_OVERDUE_THRESHOLD_MS,
  RANK_PLACE_PARTIAL_MIN_RETRIES,
  RANK_STUCK_TRACKER_MS,
} from "../naver-rank-requeue.mjs";
// 계정 데이터 열을 실제로 읽는 코드는 이 파일에 두지 않는다(아래 trackers 주석 참고).
// 여기서는 집계된 정수와 그 조회 신뢰도만 돌려받는다. 스냅샷 RPC 의 원문 배열도 그 모듈이 센다.
import {
  observeActiveProductKeywordGroups,
  observeSnapshotKeywordGroups,
  rankKeywordGroupSnapshotArgs,
} from "../rank-capacity.mjs";
import {
  WORKER_COMMIT_DAY_MINUTES,
  WORKER_COMMIT_STALL_MINUTES,
  collectionGapMinutes,
  commitAgeMinutes,
  heartbeatAgeMinutes as heartbeatAgeMinutesFromStamps,
  latestCommitInstant,
  workerCommitStalledFromSignals,
  workerOutdatedFromSignals,
} from "../naver-shopping/worker-runtime-expectation.mjs";
import { oldestWaitingProduct, waitingAfterPause } from "../naver-shopping/collection-waiting.mjs";
import { lightWaitingFrom } from "../naver-shopping/light-plan.mjs";

const CACHE_TTL_MS = 60_000;
// 실패 응답도 짧게 캐시한다. 성공만 캐시하면 Supabase 장애 중 무인증 요청 1건마다
// service-role 쿼리 5건이 그대로 나가 장애를 증폭시킨다(ready.mjs 는 성공·실패를
// 가리지 않고 캐시한다). 복구 감지가 늦어지지 않도록 성공 캐시(60초)보다 짧게 잡는다.
const FAILURE_CACHE_TTL_MS = 15_000;
// 실측 주의: 이 헤더는 최종 응답에 남지 않는다. runtime.mjs 의 runtimeResponse 가
// corsHeaders() 의 비-CORS 항목을 전부 다시 set 하므로 실제로는 cache-control: no-store 로
// 나간다(로컬 dev 서버 curl 로 확인). 따라서 CDN 캐시는 걸리지 않으며,
// 폴링 비용은 아래 CACHE_TTL_MS 인프로세스 캐시가 흡수한다.
// 중앙 보안 정책(모든 API 무캐시)을 이 기능 때문에 바꾸지 않는다.
const CACHE_CONTROL = "public, max-age=60, s-maxage=60, stale-while-revalidate=120";
const CORS_OPTIONS = { methods: "GET, OPTIONS", headers: "content-type" };
const RANK_TABLES = ["naver_rank_trackers", "naver_place_rank_trackers"];
const WORKER_COORDINATION_TABLE = "naver_shopping_worker_coordination";
// 낡은 실행본 관측에 쓰는 두 표. runs 는 진척이 stage='navigating' 에 닿아야 행이
// 생기므로 버전이 어긋난 구간에는 새 행이 없고 최신 행의 runtime_version 이 낡은 값에
// 멈춘다. nonces 는 그 구간에도 매분 한 줄씩 계속 쌓인다.
const WORKER_RUNS_TABLE = "naver_shopping_worker_runs";
const WORKER_NONCE_TABLE = "naver_shopping_worker_nonces";
// 사람이 의도적으로 세울 때만 남는 사유. 그 외 circuit_reason 은 전부 수집기 자신의
// 실패로 자동 설정된다(아래 deliberateWorkerStopFromRow 주석의 실측 근거 참고).
const DELIBERATE_CIRCUIT_REASONS = new Set(["manual_stop", "manual_canary"]);
// 자동 복구 종료 후 사람 판단이 필요한 상태다. 정상은 아니므로 ok는 false 지만,
// Chrome 재기동으로 풀 수 없으므로 queue/worker/commit 복구 신호는 억제한다.
// 1.1.35(2026-12-30): 네이버 보안 확인(security_block)이나 읽을 수 없는 쪽(unreadable_page)을 한 번이라도 만나거나,
// 쪽을 열어 둔 기기가 답하지 않으면(device_lost — 그 기기가 돌아와 괜찮았다고 알리면 저절로 풀린다)
// 스스로 다시 켜지 않는다. 대표가 [테스트 1건 검증]을 눌러야 풀린다. Chrome 을 다시 열어도 풀리지 않는다.
const MANUAL_RECOVERY_CIRCUIT_REASONS = new Set(["transient_recovery_manual_required", "security_block", "probe_security_block", "unreadable_page", "device_lost", "light_probe_failed", "release_check"]);
// 2026-10-16(B안, Supabase 로그 저장량 167%): 캐시 미스 1회의 재료 12개를 이 읽기 전용 RPC
// 1건으로 받는다(supabase/migrations/20261017100000_rank_collection_health_snapshot.sql).
// RPC 가 없거나 오류이거나 응답 모양이 틀리면 아래 개별 조회 12건(separateObservations)이
// 지금과 똑같이 돈다. 판정·시각 경계·임계값은 두 경로 모두 이 파일과 상수 모듈이 정한다.
const RANK_HEALTH_SNAPSHOT_RPC = "mi_rank_collection_health_snapshot";
// RPC 가 없다고 확인되면(대표 SQL 실행 전) 이 동안은 RPC 를 건너뛰고 곧장 개별 조회로 간다.
// 그러지 않으면 SQL 전에는 캐시 미스마다 요청이 12건이 아니라 13건이 된다. 함수가 생긴 뒤
// 최대 이만큼 늦게 RPC 로 넘어가지만 응답은 어느 경로든 같다. 다시 물어도 같은 답이 나올 실패
// (권한 없음·인자 불일치 같은 3xx·4xx, 모양이 틀린 응답)도 같은 시간 쉰다(2026-10-16 검토 반영).
const SNAPSHOT_MISSING_RETRY_MS = 10 * 60_000;
// 잠시 뒤 풀릴 수 있는 실패(5xx·시간 초과·네트워크)는 1분부터 쉬고, 연달아 나면 2·4·8분으로 늘려
// 10분(위 상한)에서 멈춘다. 같은 실패가 계속되면 15분째부터 RPC 실패분은 10분에 1건이다.
const SNAPSHOT_TRANSIENT_RETRY_MS = 60_000;
// RPC 1건의 시간 상한. 느리게 실패하는 RPC 를 기다린 뒤에야 개별 조회가 시작되므로, 상한이 없으면
// 그 시간이 응답에 그대로 더해진다(워치독 curl 15초·verify-live 20초). 넘으면 끊고 개별 조회로 간다.
const SNAPSHOT_RPC_TIMEOUT_MS = 2_500;
// 스냅샷 coordination 객체가 반드시 가져야 하는 칸. 개별 조회의 select 와 같은 6칸이다(1.1.35 에 쉬는 때를 더했다).
const COORDINATION_SNAPSHOT_COLUMNS = Object.freeze([
  "circuit_state",
  "circuit_reason",
  "cooldown_until",
  "primary_seen_at",
  "last_success_at",
  "light_pause_until",
]);

// ready.mjs 와 같은 모양의 인프로세스 캐시. 10분 주기 워치독 폴링을 흡수한다(CDN 은 위
// CACHE_CONTROL 주석대로 no-store 라 캐시하지 않는다 — 2026-09-28 라이브 실측
// cache-control: no-store, x-vercel-cache: MISS).
// 엔트리에 status 와 헤더를 함께 담아 캐시 히트 시 원래 응답(200/503)을 그대로 재현한다.
// 200 엔트리의 만료는 고정 60초가 아니라 rankHealthCacheExpiresAt 이 커밋 두 표식(코디네이션
// last_success_at·상품 MAX(last_checked_at)) 중 최신으로 정한다(커밋 정체 경계에서 끊는다).
let cached = null;
// 스냅샷 RPC 를 다시 시도할 시각(위 SNAPSHOT_MISSING_RETRY_MS·SNAPSHOT_TRANSIENT_RETRY_MS). 0 이면 바로 시도한다.
let snapshotMissingUntil = 0;
// 연달아 난 일시 실패 수. RPC 가 쓸 수 있는 스냅샷을 돌려주면 0 으로 돌아간다.
let snapshotTransientFailures = 0;

// lanes 의 두 키. 입력 레인이 비어 있어도 공개 표면에는 이 두 키가 항상 실린다.
const LANE_KEYS = ["product", "place"];
const FAILSAFE_LANE = Object.freeze({ lastSuccessAt: null, stalledMinutes: 0, queueStalled: false });
// 2026-09-03(F11): 상품 레인에만 두 키를 뒤에 붙인다. 최상위 8키와 앞 3키는 불변이다.
//   lastCommitAgeMinutes — 커밋 나이(분). 2026-09-29(1.1.34)부터 코디네이션 last_success_at 과
//                          상품 추적기 MAX(last_checked_at) 중 최신 기준이다(latestCommitInstant) —
//                          유한 창 커밋은 last_success_at 을 갱신하지 않기 때문이다. 그래서 상품
//                          레인에 타임스탬프가 있으면 lastCommitAgeMinutes <= stalledMinutes 다
//                          (예외: 그 값이 now+2분을 넘게 앞서 재료에서 빠진 동안).
//                          판독 불가는 null — 0 으로 접으면 "방금 커밋했다"는 정반대
//                          단정이 되므로 trackers 의 0-fail-safe 규약을 따르지 않는다.
//   commitStalled        — "의도된 정지 아님 AND 커밋 45분 이상 없음 AND 활성 상품
//                          추적기 > 0". 어느 작업기가 살아 있는지(하트비트)와 무관하다
//                          (2026-09-27 에 하트비트 신선 조건을 빼고 90분 초과 → 45분 이상으로
//                          바꿨다 — 아래 커밋 축 주석). queueStalled 와 독립인 불리언이며 이
//                          상태도 최상위 ok 를 false 로 뒤집는다.
// 이 축이 필요한 이유(2026-09-03 게이트 장애 2시간): 트래커 격리 코드로 전 키워드가
// 실패하면 레인 claim(primary_seen_at)은 매분 갱신되는데 커밋은 0 이다. 그 상태에서
// 상품 실패 경로가 next_check_at 을 +5분씩 재갱신해 아래 queueStalled 조건 (1)이 영원히
// 거짓이 되므로, 기존 8키 어디에도 정지가 드러나지 않았다(ok:true·크론 202 지속).
// 2026-12-23(안정화 1차): 그 뒤에 다섯 키를 더 붙인다. 앞 5키의 이름·순서·의미는 불변이고 ok 도 그대로다.
//   commitGapOver45m·3h·12h·24h — 커밋 나이가 그 시간 이상인가(활성 상품 추적기 > 0). commitStalled 와
//                          달리 쉬는 시간(cooldown)·수동 정지에도 누르지 않는 사실값이다. 11-20 처럼 쉬는
//                          시간이 되풀이되는 정지에서 commitStalled 는 켜졌다 꺼지기를 반복해 휴대폰에
//                          가짜 "복구" 알림이 간다. 단계는 누적이라 12h 가 참이면 45m·3h 도 참이다 —
//                          글자가 있는지만 보는 외부 모니터가 단계마다 한 번씩 다시 알릴 수 있다.
//   pauseKind            — 지금 수집이 멈춰 있는 까닭 한 낱말: "none" | "cooldown"(정해진 시간만큼 쉬는 중) |
//                          "manual"(사람이 멈춤·1건 검증) | "recovery"(사람이 풀어야 함) | "unknown"(못 읽음).
//                          무인증 공개 표면이므로 차단 코드·기기 이름·시각은 담지 않는다.
const COMMIT_GAP_TIERS = Object.freeze([
  ["commitGapOver45m", WORKER_COMMIT_STALL_MINUTES],
  ["commitGapOver3h", 180],
  ["commitGapOver12h", 720],
  ["commitGapOver24h", 1440],
]);
const PAUSE_KINDS = new Set(["none", "cooldown", "manual", "recovery", "unknown"]);
const FAILSAFE_PRODUCT_LANE = Object.freeze({
  ...FAILSAFE_LANE,
  lastCommitAgeMinutes: null,
  commitStalled: false,
  ...Object.fromEntries(COMMIT_GAP_TIERS.map(([key]) => [key, false])),
  pauseKind: "unknown",
});

// trackers 집계 정수의 안전 변환. 공개 값은 null·NaN·음수·무한대를 0 으로 접지만,
// 실제 조회 실패 여부는 별도 reliability 로 보존해 최상위 ok 를 false 로 만든다.
function nonNegativeInteger(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : 0;
}

// 레인별 queueStalled 는 두 조건의 AND 다. 어느 한쪽만으로는 절대 true 가 되지 않는다.
//   (1) 예정 시각을 6시간 넘긴 active 추적기가 그 레인에 1건이라도 있다 ← "일이 밀려 있다"
//   (2) 그 레인의 MAX(last_checked_at) 도 6시간을 넘겼다                 ← "그동안 아무것도 수집되지 않았다"
// (1) 단독은 정상 상태에서도 항상 참이다. 운영 상품 경로(hybrid_local_worker)의
// durable cycle 은 sort_order cursor 순으로 돌기 때문에 next_check_at 은 약속이 아니라
// 정시 슬롯 표식일 뿐이고, 실측 처리량(5.457202 group/hour, wall 38261.363749초에
// group58 = cycle 1회전 약 10.6시간)에서는 정시 enqueue 직후 다수의 추적기가
// 건강한 상태로도 6시간 넘게 대기한다. (2)를 AND 로 걸면 대기열 깊이와 무관해진다:
// 정상 수집 중에는 약 11분마다 last_checked_at 이 갱신되므로 (2)가 거짓이다.
// (2) 단독도 쓸 수 없다 — 대기열을 모두 비운 뒤 다음 09:00 슬롯까지의 정상 유휴
// 구간에서 참이 되기 때문이다. 그 구간에는 (1)이 거짓이다.
// 부수효과로 "지금 수집 중인(lease 중인) 추적기가 지연으로 집계된다"는 문제도
// 사라진다 — 수집이 진행 중이면 (2)가 거짓이다.
//
// 레인(테이블)을 반드시 분리해서 판정한 뒤 OR 로 합친다. 상품(naver_rank_trackers)은
// 대표님 맥의 Chrome 하이브리드 로컬 워커가, 플레이스(naver_place_rank_trackers)는
// 서버 크론(GitHub Actions)이 HTTP 로 수집하는 완전히 독립된 두 계통이라 한쪽의
// 성공이 다른 쪽의 건강을 전혀 보증하지 않는다. 실측: 두 테이블의 MAX(last_checked_at)
// 를 Math.max 로 합치면 상품 수집기가 48시간 죽어 있어도 플레이스가 정상 슬롯을
// 도는 동안 queueStalled=false 가 되어 하루 24시간 중 13시간의 정체가 은폐되고,
// 워치독의 "60분 연속" 조건도 하루 두 번 리셋되어 영원히 채워지지 않았다.
// lastSuccessAt/stalledMinutes 는 가장 나쁜 레인(타임스탬프가 있는 레인 중
// last_checked_at 이 가장 오래된 쪽)에서 낸다.
//
// ── 응답 표면은 정확히 8키다 (ok, lastSuccessAt, stalledMinutes, queueStalled,
//    workerOutdated, heartbeatAgeMinutes, lanes, trackers). 이 순서는 200/503 양쪽에서
//    동일하다.
// 앞 4키는 워치독 계약 그대로 이름·순서·의미를 한 글자도 바꾸지 않는다. 5·6번째 키가
// "상태 필드는 늘리지 않는다"는 원칙의 첫 예외인 이유는 앞 4키로는 원리적으로
// 볼 수 없는 사각지대가 실제로 17시간 열려 있었기 때문이다.
// 2026-09-02(C2 결함 C·K4): 7·8번째 키를 붙인다.
//   lanes    — { product:{lastSuccessAt, stalledMinutes, queueStalled,
//              lastCommitAgeMinutes, commitStalled}, place:{lastSuccessAt,
//              stalledMinutes, queueStalled} }. 상품 레인 뒤 2키는 2026-09-03(F11)
//              커밋 축 — 위 FAILSAFE_PRODUCT_LANE 주석 참조.
//              앞 4키는 "가장 나쁜 레인"만 말하므로 어느 레인이 죽었는지 이 응답만으로는
//              알 수 없었다. 레인별 값은 위 최악-레인 계산과 같은 재료에서 나오며,
//              불변식 최상위 queueStalled === (lanes.product.queueStalled || lanes.place.queueStalled)
//              을 반드시 지킨다 — 워치독은 본문 전체를 grep 으로 읽으므로 중첩된
//              "queueStalled": true 가 최상위 false 와 공존하면 오탐이 난다. 그래서
//              의도된 정지(deliberateStop)도 레인까지 함께 누른다.
//   trackers — 관측 전용 정수 5개. 순서는 아래 그대로 고정이다.
//              neverFound   = 상품 표 active AND check_count >= RANK_NEVER_FOUND_MIN_CHECKS
//                             AND found_count = 0
//              stuck        = 상품 표 active AND last_error IS NOT NULL
//                             AND coalesce(last_checked_at, created_at) < now - RANK_STUCK_TRACKER_MS
//              레인 전체는 돌고 있는데(queueStalled=false) 개별 추적기가 며칠째 멈춘 상태는
//              앞 6키로는 원리적으로 보이지 않는다.
// 2026-09-03(F18·F7): 같은 이유로 세 정수를 뒤에 붙인다. 앞 두 키는 이름·의미 불변이다.
//              placePartial = 플레이스 표 active AND last_error IS NULL
//                             AND retry_count >= RANK_PLACE_PARTIAL_MIN_RETRIES.
//                             플레이스 partial 결과는 last_error 를 null 로 둔 채 retry_count 만
//                             올리기 때문에 잔존 감사(last_error IS NOT NULL)에도 stuck 에도
//                             만성 격리에도 잡히지 않았다. 상품 표가 아니라 플레이스 표를 본다.
//              activeProduct = 상품 표 active 행 수. 아래 용량 값과 짝을 이루는 분모다.
//              activeProductKeywordGroups = 상품 표 active 행의 정규화 검색어 distinct 수.
//                             PostgREST 에 count(distinct) 가 없어 별도 모듈
//                             (src/server/rank-capacity.mjs)이 해당 열만 페이지로 읽어 센다.
//                             이 파일은 계정 데이터 열 이름을 한 글자도 담지 않는다는 가드
//                             (테스트 F2)를 받으므로 읽는 코드를 그쪽에 두고 정수만 받는다.
//                             수집 1회전이 도는 묶음 수, 즉 용량 감각의 재료다 —
//                             상한 판단도 경보도 하지 않는다. 수치만 낸다.
//              다섯 집계 모두 조회 실패 시 공개 값은 0, HTTP 는 200 을 유지하되 내부
//              reliability 로 ok:false 를 만든다. 식별자·문구 없이 정수만 낸다.
// 2026-09-01: 윈도우 수집 작업기가 서버 기대 실행본보다 낮은 버전이라 서버가 요청을
// 전부 400 으로 거부했다. 거부는 claim RPC 앞에서 일어나므로 진척 표식은 얼어붙는데,
// 작업기 자신은 1분마다 서명을 계속 보내 살아 있었다. 실측(2026-09-01T08:30Z):
// 최신 nonce 54초 전 / primary_seen_at 14.4시간 전. 앞 4키만으로는 이 상태가
// "정상 유휴"와 구분되지 않는다 — queueStalled 는 대기 중인 일이 없으면 거짓이고,
// stalledMinutes 는 레인 표에서 나오므로 작업기의 거부 사실을 담지 못한다.
//   workerOutdated      — 의도된 정지가 아닐 때 위 두 신호의 AND 로 참인 집계 불리언.
//   heartbeatAgeMinutes — 코디네이션 진척이 몇 분째 멈춰 있는지의 정수.
// 두 키 모두 버전 문자열도, 작업기/기기 식별자도 절대 담지 않는다. 이 엔드포인트는
// 무인증 공개 표면이므로 노출은 집계 값까지만 허용된다.
export function rankCollectionHealthBody(input = {}) {
  const now = Number(input.now || Date.now());
  const lanes = (Array.isArray(input.lanes) ? input.lanes : []).map((lane) => {
    const parsed = new Date(lane?.lastCheckedAt || 0).getTime();
    const lastCheckedAt = Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    const laneNoRecentSuccess = lastCheckedAt > 0 && now - lastCheckedAt > RANK_OVERDUE_THRESHOLD_MS;
    return {
      key: lane?.key,
      lastCheckedAt,
      laneStalled: Boolean(lane?.overdue) && laneNoRecentSuccess,
    };
  });

  // 타임스탬프가 없는 레인은 "가장 나쁜 레인" 후보에서 제외한다. 수집 이력이 아직
  // 없는 레인은 0 으로 접히므로 그대로 두면 언제나 최악으로 뽑혀 버린다.
  const timestamped = lanes.filter((lane) => lane.lastCheckedAt > 0);
  const worst = timestamped.length
    ? timestamped.reduce((oldest, lane) => (lane.lastCheckedAt < oldest.lastCheckedAt ? lane : oldest))
    : null;

  const deliberateStop = Boolean(input.deliberateStop);
  const recoverySuppressed = input.recoverySuppressed === undefined
    ? deliberateStop
    : Boolean(input.recoverySuppressed);
  const trackersInput = input.trackers && typeof input.trackers === "object" ? input.trackers : {};
  const activeProduct = nonNegativeInteger(trackersInput.activeProduct);
  // F11 커밋 축. 판정은 전부 순수 모듈(workerCommitStalledFromSignals)이 하고 여기서는
  // 조회 결과를 넘기기만 한다. 세 번째 조건(활성 상품 추적기 > 0)만 이 자리의 몫이다 —
  // 추적기가 하나도 없으면 커밋이 없는 것이 정상이라 단정하지 않는다. 조회 실패 때도
  // 공개 activeProduct 는 0 이지만 monitoringReliable=false 로 거짓 정상을 막는다.
  // 커밋 나이는 팩트로 유지하되 deliberateStop 중에는 복구 불리언을 누른다. Naver 제한
  // cooldown·수동 정지 중 watchdog 이 Chrome 을 다시 깨우면 안 되기 때문이다.
  // 2026-09-27: 하트비트 신선 조건을 뺐다. 주작업기가 꺼지고 대기기가 실패만 하던 70분
  // (19:24:28~20:34:48 KST) 동안 primary_seen_at 이 낡아 이 축이 거짓이었고, 이 응답의 ok 에는
  // 침묵 축이 없어 끝까지 ok:true 였다. 이제 어느 작업기가 살아 있든 커밋이 45분 이상 없으면
  // ok:false 다. heartbeatAgeMinutes 키는 그대로 사실값으로만 싣는다(워치독 재기동 가드용).
  // 2026-09-29(1.1.34): 커밋 재료는 두 표식 중 최신이다 — 코디네이션 last_success_at(300위 묶음
  // 커밋만 찍는다)과 상품 추적기 표 MAX(last_checked_at)(300위·유한 창 커밋 둘 다 찍는다).
  // 훈련 3 에서 16:45:49 유한 창 커밋 뒤에도 ok:false 가 16:56 까지 남았던 것을 막는다.
  // productLastCheckedAt 은 핸들러가 위 lanes 의 상품 레인과 같은 조회 결과를 넘긴다(왕복 추가 없음).
  // 넘기지 않으면(옛 호출 모양) 예전처럼 last_success_at 만 본다.
  // 2026-12-30(1.1.35): 멈춤 두 축(commitStalled·commitGapOver*)은 '잴 차례가 됐는데 커밋이 없는 시간'으로 잰다.
  // lastCommitAgeMinutes 는 사실값 그대로다(밤에는 몇 시간이 정상).
  const commitSignals = { lastSuccessAt: input.lastSuccessAt, lastCheckedAt: input.productLastCheckedAt, waitingSince: input.productWaitingSince, now };
  const collectionGap = collectionGapMinutes(commitSignals);
  const lastCommitAgeMinutes = commitAgeMinutes(commitSignals);
  const commitStalled = !recoverySuppressed && activeProduct > 0 && workerCommitStalledFromSignals(commitSignals);
  // 멈춤 단계는 recoverySuppressed 로 누르지 않는다(위 COMMIT_GAP_TIERS 주석). 활성 추적기 수를 못 읽어
  // 0 으로 접힌 동안에는 "추적기가 없다"로 보지 않는다 — 그러면 정지 중에 단계가 잠깐 거짓이 되어
  // 가짜 복구 알림이 나간다. 다른 보조 집계의 실패는 상관없다(추적기가 정말 0 이면 0 이다).
  const commitGapCounts = activeProduct > 0 || input.activeProductKnown === false;
  const commitGaps = Object.fromEntries(COMMIT_GAP_TIERS.map(([key, minutes]) => [
    key,
    commitGapCounts && collectionGap !== null && collectionGap >= minutes,
  ]));
  const pauseKind = PAUSE_KINDS.has(input.pauseKind) ? input.pauseKind : "unknown";
  // 레인별 표면. 이력이 없는 레인(lastCheckedAt=0)은 최악-레인 후보에서 빠지는 것과 같은
  // 이유로 안전값이다. queueStalled 는 최상위와 같은 deliberateStop 억제를 받는다(OR 불변식).
  // 상품 레인의 커밋 축 두 키는 레인 3키와 별도 재료(코디네이션 last_success_at + 상품
  // MAX(last_checked_at) 입력)에서 나오므로, 레인 이력 유무와 무관하게 항상 실린다.
  const laneBody = (key) => {
    const found = lanes.find((lane) => lane.key === key);
    const base = !found || !(found.lastCheckedAt > 0) ? { ...FAILSAFE_LANE } : {
      lastSuccessAt: new Date(found.lastCheckedAt).toISOString(),
      stalledMinutes: Math.max(0, Math.floor((now - found.lastCheckedAt) / 60000)),
      queueStalled: found.laneStalled && !recoverySuppressed,
    };
    if (key !== "product") return base;
    return { ...base, lastCommitAgeMinutes, commitStalled, ...commitGaps, pauseKind };
  };
  const queueStalled = lanes.some((lane) => lane.laneStalled) && !recoverySuppressed;
  // workerOutdated 도 실행 자체가 의도적으로 멈춘 동안에는 복구 신호로 내지 않는다.
  // pause 종료 다음 요청에서 같은 원자료로 즉시 다시 판정한다. 이는 Naver 제한 중
  // 재기동하지 않는 queue/commit 정책과 일관된다.
  const workerOutdated = !recoverySuppressed && workerOutdatedFromSignals({
    lastRunRuntimeVersion: input.lastRunRuntimeVersion,
    lastSignatureAt: input.lastSignatureAt,
    now,
  });
  const monitoringReliable = input.monitoringReliable !== false;
  // 복구 억제는 "Chrome 을 지금 다시 열지 말라"는 뜻이지 정상이라는 뜻이 아니다.
  // provider cooldown·수동 정지·manual-required 모두 수집이 실제로 차단된 상태이므로
  // 별도 입력이 없을 때도 ok:false 로 닫는다. 관측 신호는 위에서 억제된 채 유지된다.
  const controlHealthy = input.controlHealthy === undefined
    ? !recoverySuppressed
    : Boolean(input.controlHealthy);

  return {
    // HTTP 200 은 핵심 집계 조회가 완료됐다는 뜻이고, ok 는 수집이 실제 정상인지다.
    // 핵심 레인 조회 실패는 아래 catch 의 503, 보조 필수 관측 실패는 200/ok:false 다.
    ok: monitoringReliable && controlHealthy && !(queueStalled || workerOutdated || commitStalled),
    lastSuccessAt: worst ? new Date(worst.lastCheckedAt).toISOString() : null,
    stalledMinutes: worst ? Math.max(0, Math.floor((now - worst.lastCheckedAt) / 60000)) : 0,
    // 타임스탬프가 있는 레인이 하나도 없으면 laneStalled 도 전부 거짓이므로 자연히 false 다.
    queueStalled,
    // 판정은 전부 순수 모듈이 한다. 여기서는 조회 결과를 그대로 넘기기만 한다.
    workerOutdated,
    // 주의: input.lastSuccessAt 은 코디네이션 행의 last_success_at 이고, 위 출력 키
    // lastSuccessAt(레인 표의 worst.lastCheckedAt 에서 나온다)과는 완전히 다른 값이다.
    // 이름이 겹칠 뿐 서로 섞이지 않으며, 새 입력이 기존 출력 키를 바꾸지 않는다.
    heartbeatAgeMinutes: heartbeatAgeMinutesFromStamps({
      primarySeenAt: input.primarySeenAt,
      lastSuccessAt: input.lastSuccessAt,
      now,
    }),
    lanes: Object.fromEntries(LANE_KEYS.map((key) => [key, laneBody(key)])),
    trackers: {
      neverFound: nonNegativeInteger(trackersInput.neverFound),
      stuck: nonNegativeInteger(trackersInput.stuck),
      placePartial: nonNegativeInteger(trackersInput.placePartial),
      activeProduct,
      activeProductKeywordGroups: nonNegativeInteger(trackersInput.activeProductKeywordGroups),
    },
  };
}

// 503 본문과 조회 실패 시 쓰는 안전값. 200 과 같은 모양이다(상품 레인은 10키).
function failSafeLanes() {
  return Object.fromEntries(LANE_KEYS.map((key) => [
    key,
    key === "product" ? { ...FAILSAFE_PRODUCT_LANE } : { ...FAILSAFE_LANE },
  ]));
}

// "대표가 의도한 정지"는 아래 둘뿐이다.
//   (1) cooldown_until > now — 네이버 접속 제한 쿨다운. 자동으로 걸리지만 이 구간에
//       Chrome 을 재기동하면 해롭고, 수집기 자체는 살아 있다.
//   (2) circuit_reason 이 manual_stop 또는 manual_canary — 사람이 세운 경우.
//       manual_stop 은 대표실 '긴급 안전 정지' 버튼(mi_stop_naver_shopping_worker 의
//       p_reason default, supabase/migrations/20260811095137_naver_shopping_worker_control_plane.sql:829),
//       manual_canary 는 1건 검증 프로브(같은 파일 908행)에서만 기록된다.
// circuit_state 만 보고 open/half_open 을 전부 "의도된 정지"로 눌러서는 안 된다.
// 실측(마이그레이션 확인): circuit_reason 6종 중 auto_navigation_probe,
// auto_transient_system_probe, navigating:naver_page_navigation_failed,
// probe_incomplete, probe_interrupted 5종은 수집기 자신의 실패로 자동 설정된다.
// 게다가 Chrome 이 죽으면 open → half_open 으로 나가는 유일한 경로가 "10분 뒤
// primary worker 요청 도착"이라 회로가 영구히 open 에 머문다(sticky). 즉 자동 사유의
// open 을 의도된 정지로 취급하면 워치독은 정확히 사고 상황에서 영원히 침묵한다.
// 따라서 자동 사유의 open/half_open 과 사유 없음은 정체 판정을 그대로 살린다.
export function deliberateWorkerStopFromRow(row, now) {
  if (!row) return false;
  const cooldownAt = Date.parse(row.cooldown_until || "");
  if (Number.isFinite(cooldownAt) && cooldownAt > Number(now)) return true;
  return DELIBERATE_CIRCUIT_REASONS.has(String(row.circuit_reason || "").trim().toLowerCase());
}

export function workerRecoverySuppressedFromRow(row, now) {
  return deliberateWorkerStopFromRow(row, now)
    || MANUAL_RECOVERY_CIRCUIT_REASONS.has(String(row?.circuit_reason || "").trim().toLowerCase());
}

// 멈춘 까닭을 한 낱말로만 낸다(2026-12-23). 판정 재료는 위 두 함수와 같은 두 칸(cooldown_until·
// circuit_reason)이라 recoverySuppressed 가 참이면 반드시 "none" 이 아니다(시험이 대조한다).
// 사람이 할 일이 있는 쪽을 먼저 말한다: 풀어야 함 > 사람이 멈춤 > 쉬는 중.
export function workerPauseKindFromRow(row, now) {
  if (!row) return "unknown";
  const reason = String(row.circuit_reason || "").trim().toLowerCase();
  if (MANUAL_RECOVERY_CIRCUIT_REASONS.has(reason)) return "recovery";
  if (DELIBERATE_CIRCUIT_REASONS.has(reason)) return "manual";
  return deliberateWorkerStopFromRow(row, now) ? "cooldown" : "none";
}

export function workerControlHealthyFromRow(row, now) {
  return !workerRecoverySuppressedFromRow(row, now);
}

// 200 본문의 캐시 만료 시각. 기본은 CACHE_TTL_MS(60초)지만, 커밋 정체 경계
// (두 커밋 표식 중 최신 + WORKER_COMMIT_STALL_MINUTES 분)가 그 안에 있으면 경계에서 끝낸다.
// 2026-09-27 기준 "커밋 19:24:28.823 → 20:09:28.823 에 ok:false" 를 캐시가 최대 60초
// 늦추지 않게 하려는 것이다. 경계가 이미 지났거나 커밋 기록을 읽지 못하면 기본값 그대로다.
// 세 번째 인자(상품 MAX(last_checked_at), 1.1.34)를 넘기지 않으면 1.1.33 과 같다. 본문의 커밋 축과
// 같은 latestCommitInstant 를 쓰므로 now+2분을 넘게 앞선 값은 경계를 밀지 못한다.
// 1.1.35: 멈춤이 되는 경계는 둘이다 — 기다린 지 45분, 커밋이 없는 지 25시간. 먼저 오는 쪽에서 캐시를 끝낸다.
export function rankHealthCacheExpiresAt(now, lastSuccessAt, productLastCheckedAt = "", productWaitingSince = undefined) {
  const ttlExpiry = now + CACHE_TTL_MS;
  const committedAt = latestCommitInstant({ lastSuccessAt, lastCheckedAt: productLastCheckedAt, now });
  const stall = WORKER_COMMIT_STALL_MINUTES * 60_000;
  const edges = [];
  if (productWaitingSince === undefined) {
    if (committedAt !== null) edges.push(committedAt + stall);
  } else {
    const waiting = lightWaitingFrom(Date.parse(productWaitingSince || ""), now);
    if (waiting !== null) edges.push(Math.max(committedAt ?? 0, waiting) + stall);
    if (committedAt !== null) edges.push(committedAt + WORKER_COMMIT_DAY_MINUTES * 60_000);
  }
  return Math.min(ttlExpiry, ...edges.filter((edge) => edge > now));
}

// 코디네이션 관측의 안전값. 읽지 못했을 때는 여기에 reliable=false 만 덮어 낸다.
const EMPTY_COORDINATION_OBSERVATION = Object.freeze({
  deliberateStop: false,
  recoverySuppressed: false,
  controlHealthy: true,
  pauseKind: "unknown",
  primarySeenAt: "",
  lastSuccessAt: "",
  lightPauseUntil: "",
  reliable: true,
});

// 읽어 온 global 행 → 관측 객체. 개별 조회(deliberateWorkerStop)와 스냅샷 RPC 가 같은 판정을
// 쓰도록 한 곳에 둔다(2026-10-16 B안). fullObservation 은 5칸을 모두 읽었는지다.
function coordinationObservationFromRow(data, now, fullObservation) {
  const empty = EMPTY_COORDINATION_OBSERVATION;
  // global 행은 worker control-plane migration이 필수로 만든다. full 조회가
  // 성공해도 행이 없으면 정상 유휴가 아니라 제어면 소실이므로 fail closed 한다.
  // 구형 축약 fallback 또한 heartbeat/commit 재료를 못 읽으므로 신뢰 불가다.
  if (!data) return { ...empty, reliable: false };
  if (typeof data !== "object" || Array.isArray(data)) return { ...empty, reliable: false };
  const deliberateStop = deliberateWorkerStopFromRow(data, now);
  return {
    deliberateStop,
    recoverySuppressed: workerRecoverySuppressedFromRow(data, now),
    controlHealthy: workerControlHealthyFromRow(data, now),
    pauseKind: workerPauseKindFromRow(data, now),
    primarySeenAt: String(data.primary_seen_at || ""),
    lastSuccessAt: String(data.last_success_at || ""),
    lightPauseUntil: String(data.light_pause_until || ""),
    reliable: fullObservation,
  };
}

// 조회만 담당하는 얇은 래퍼. 판정은 전부 위 순수 함수가 한다(테스트가 실행 검증한다).
// 필수 global 행이 없거나 읽기 실패면 공개 값은 안전값으로 두되 reliable=false 로
// 전달해 제어면 소실을 정상 유휴로 단정하지 않는다.
// 같은 행에 primary_seen_at 과 last_success_at 이 있으므로 왕복을 늘리지 않고 select 만
// 넓혀 함께 읽는다. 반환은 불리언이 아니라 객체다. 두 표식의 쓰임:
//   last_success_at — 커밋 축(lastCommitAgeMinutes·commitStalled, 2026-09-27 부터 하트비트와
//                     무관하게 ok 를 뒤집는다), heartbeatAgeMinutes 의 재료, 그리고 200 캐시
//                     만료(rankHealthCacheExpiresAt)까지 셋 모두를 움직인다. 커밋 축과 캐시 만료는
//                     2026-09-29(1.1.34)부터 상품 MAX(last_checked_at) 과의 최신값을 쓴다.
//   primary_seen_at — heartbeatAgeMinutes 의 재료로만 쓴다(사실값, 워치독 재기동 가드용).
// 열이 아직 없는 환경으로 내려오면 cooldown_until 만 다시 읽는 축약 경로가 그대로
// 살아 있다. 그 경로(와 코디네이션 행을 못 읽은 경우)에서는 두 표식이 비어 있어
// heartbeatAgeMinutes 는 0 이고, 커밋 축은 1.1.34 부터 상품 MAX(last_checked_at) 하나로만 잰다
// (그것도 없으면 lastCommitAgeMinutes=null·commitStalled=false). 어느 경우든 reliable=false
// 이므로 최상위 ok 는 false 로 닫힌다.
async function deliberateWorkerStop(ctx, now) {
  const empty = EMPTY_COORDINATION_OBSERVATION;
  try {
    let fullObservation = true;
    let { data, error } = await ctx.supabaseAdmin
      .from(WORKER_COORDINATION_TABLE)
      .select("circuit_state, circuit_reason, cooldown_until, primary_seen_at, last_success_at, light_pause_until")
      .eq("lane_key", "global")
      .maybeSingle();
    if (error && /circuit_state|circuit_reason|schema cache|does not exist/i.test(error.message || "")) {
      fullObservation = false;
      ({ data, error } = await ctx.supabaseAdmin
        .from(WORKER_COORDINATION_TABLE)
        .select("cooldown_until")
        .eq("lane_key", "global")
        .maybeSingle());
    }
    if (error) return { ...empty, reliable: false };
    return coordinationObservationFromRow(data, now, fullObservation);
  } catch {
    return { ...empty, reliable: false };
  }
}

// 아래 두 조회는 관측 전용이라 실패해도 HTTP 200 표면은 유지한다. 대신 빈 안전값과
// reliable=false 를 함께 반환해 workerOutdated=false 가 곧 ok:true 로 오인되지 않게 한다.
// latestCheckedAt/hasOverdueActive 의 핵심 조회 실패는 기존대로 503 이다.
async function latestWorkerRunVersion(ctx) {
  try {
    const { data, error } = await ctx.supabaseAdmin
      .from(WORKER_RUNS_TABLE)
      .select("runtime_version")
      .order("started_at", { ascending: false })
      .limit(1);
    if (error || !Array.isArray(data)) return { value: "", reliable: false };
    const row = data[0];
    return { value: String(row?.runtime_version || ""), reliable: true };
  } catch {
    return { value: "", reliable: false };
  }
}

// 서명(nonce)은 진척이 아니다 — 서명 검증 직후, 본문 파싱과 모든 분기보다 먼저
// 삽입되므로 서버에 400 으로 거부당하는 작업기도 매분 한 줄을 남긴다. 바로 그래서
// "작업기가 아직 켜져 있다"는 사실만큼은 이 표가 유일하게 정직하게 말해 준다.
async function latestWorkerSignatureAt(ctx) {
  try {
    const { data, error } = await ctx.supabaseAdmin
      .from(WORKER_NONCE_TABLE)
      .select("created_at")
      .order("created_at", { ascending: false })
      .limit(1);
    if (error || !Array.isArray(data)) return { value: "", reliable: false };
    const row = data[0];
    return { value: String(row?.created_at || ""), reliable: true };
  } catch {
    return { value: "", reliable: false };
  }
}

// trackers 집계 넷이 쓰는 관측 전용 카운트(표는 상품·플레이스 둘 다 온다).
// select head + count=exact 로 행 본문을 받지 않는다. 실패해도 공개 값 0/HTTP 200 은
// 유지하지만 reliable=false 로 최상위 ok 를 실패시킨다.
async function countActiveTrackers(ctx, table, applyFilters) {
  try {
    const base = ctx.supabaseAdmin
      .from(table)
      .select("id", { count: "exact", head: true })
      .eq("status", "active");
    const { count, error } = await applyFilters(base);
    if (error || count === null || count === undefined || !Number.isFinite(Number(count)) || Number(count) < 0) {
      return { value: 0, reliable: false };
    }
    return { value: nonNegativeInteger(count), reliable: true };
  } catch {
    return { value: 0, reliable: false };
  }
}

async function latestCheckedAt(ctx, table) {
  const { data, error } = await ctx.supabaseAdmin
    .from(table)
    .select("last_checked_at")
    .not("last_checked_at", "is", null)
    .order("last_checked_at", { ascending: false })
    .limit(1);
  if (error) throw error;
  if (!Array.isArray(data)) throw new Error("rank_collection_health_latest_response_invalid");
  if (!data[0]) return "";
  const observedAt = String(data[0].last_checked_at || "");
  if (!Number.isFinite(Date.parse(observedAt))) throw new Error("rank_collection_health_latest_timestamp_invalid");
  return observedAt;
}

async function hasOverdueActive(ctx, table, cutoffIso) {
  // status='active' 부분 인덱스 (status, next_check_at) 를 그대로 탄다.
  const { data, error } = await ctx.supabaseAdmin
    .from(table)
    .select("next_check_at")
    .eq("status", "active")
    .lt("next_check_at", cutoffIso)
    .order("next_check_at", { ascending: true })
    .limit(1);
  if (error) throw error;
  if (!Array.isArray(data)) throw new Error("rank_collection_health_overdue_response_invalid");
  return data.length > 0;
}

// 개별 조회 경로(B안 전까지의 유일한 경로). 스냅샷 RPC 가 없거나 실패하면 이 12건이 그대로
// 나간다. 앞 네 조회의 실패는 throw 로 503, 나머지는 각자 reliable=false 로 200/ok:false 다.
async function separateObservations(ctx, now, cutoffIso, stuckCutoffIso) {
  const [
    productLatest,
    placeLatest,
    productWaitingSince,
    productOverdue,
    placeOverdue,
    coordination,
    lastRunObservation,
    lastSignatureObservation,
    neverFoundObservation,
    stuckObservation,
    placePartialObservation,
    activeProductObservation,
    activeProductKeywordGroupsObservation,
  ] = await Promise.all([
    latestCheckedAt(ctx, RANK_TABLES[0]),
    latestCheckedAt(ctx, RANK_TABLES[1]),
    oldestWaitingProduct(ctx, now),
    hasOverdueActive(ctx, RANK_TABLES[0], cutoffIso),
    hasOverdueActive(ctx, RANK_TABLES[1], cutoffIso),
    deliberateWorkerStop(ctx, now),
    latestWorkerRunVersion(ctx),
    latestWorkerSignatureAt(ctx),
    // 앞 두 집계는 상품 표(RANK_TABLES[0])만 본다. 임계값은 서버 상수 그대로다.
    countActiveTrackers(ctx, RANK_TABLES[0], (query) => query
      .gte("check_count", RANK_NEVER_FOUND_MIN_CHECKS)
      .eq("found_count", 0)),
    // OR 의 두 갈래는 만성 격리(chronicIsolationCandidate)의 앵커 규칙과 같다:
    // 성공 이력이 있으면 last_checked_at, 없으면(null) created_at 이 앵커다.
    // retry_count 는 보지 않는다 — 소진 전에 멈춘 행을 잡는 것이 이 집계의 존재 이유다.
    countActiveTrackers(ctx, RANK_TABLES[0], (query) => query
      .not("last_error", "is", null)
      .or(`last_checked_at.lt.${stuckCutoffIso},and(last_checked_at.is.null,created_at.lt.${stuckCutoffIso})`)),
    // partial 반복은 플레이스 표(RANK_TABLES[1])의 결함이다 — 오류 없이 재시도만 쌓인다.
    countActiveTrackers(ctx, RANK_TABLES[1], (query) => query
      .is("last_error", null)
      .gte("retry_count", RANK_PLACE_PARTIAL_MIN_RETRIES)),
    // 용량의 분모. 필터는 status 하나뿐이다.
    countActiveTrackers(ctx, RANK_TABLES[0], (query) => query),
    // 용량의 분자. 공개 값은 정수지만 조회 신뢰도도 내부 observation 으로 받는다.
    observeActiveProductKeywordGroups(ctx.supabaseAdmin, RANK_TABLES[0]),
  ]);
  return {
    productLatest,
    placeLatest,
    productWaitingSince,
    productOverdue,
    placeOverdue,
    coordination,
    lastRunObservation,
    lastSignatureObservation,
    neverFoundObservation,
    stuckObservation,
    placePartialObservation,
    activeProductObservation,
    activeProductKeywordGroupsObservation,
  };
}

// ── 스냅샷 경로(2026-10-16 B안) ──
// 스냅샷의 각 칸을 개별 조회 경로가 내는 것과 같은 값으로 옮긴다. 모양이 틀린 칸은 undefined 로
// 표시하고, 하나라도 있으면 스냅샷 전체를 버린다(일부만 쓰면 두 경로의 결과가 갈라진다).

// 선택 시각 칸. SQL null 은 개별 조회의 "행 없음"이고 그 경로도 빈 문자열을 낸다. 문자열이
// 아니거나 시각으로 읽히지 않으면 undefined — 개별 조회의 latestCheckedAt 은 그런 값을
// throw(503)로 다루므로, 스냅샷을 버리고 그 경로가 같은 판단을 하게 한다.
function snapshotTimestamp(value) {
  if (value === null) return "";
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) return undefined;
  return value;
}

// 선택 문자열 칸(실행 기록 버전). null 은 개별 조회의 String(row?.… || "") 과 같은 "" 다.
function snapshotText(value) {
  if (value === null) return "";
  return typeof value === "string" ? value : undefined;
}

// count(*) 칸. 개별 조회의 count=exact 처럼 비음수 정수만 받는다.
function snapshotCount(value) {
  if (!Number.isSafeInteger(value) || value < 0) return undefined;
  return { value: nonNegativeInteger(value), reliable: true };
}

// coordination 칸. null 은 global 행 없음이라 개별 조회와 같은 reliable=false 다. 객체는 개별
// 조회의 select 6칸을 모두 가져야 하고, 판정은 같은 coordinationObservationFromRow 가 한다.
function snapshotCoordination(value, now) {
  if (value === null) return coordinationObservationFromRow(null, now, true);
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  if (!COORDINATION_SNAPSHOT_COLUMNS.every((column) => Object.hasOwn(value, column))) return undefined;
  return coordinationObservationFromRow(value, now, true);
}

// PostgREST 가 함수를 찾지 못한 응답이다(대표 SQL 실행 전, 또는 스키마 캐시가 아직 모름).
function snapshotRpcMissing(result) {
  const code = String(result?.error?.code || "");
  const message = String(result?.error?.message || "");
  return code === "PGRST202" || Number(result?.status) === 404 || /could not find the function/i.test(message);
}

// 다시 물어도 같은 답이 나올 실패인가. 상태 코드로만 가른다: 권한 없음(42501 을 PostgREST 는
// 401·403 으로 낸다)과 인자·서명 불일치 같은 3xx·4xx 가 그렇다. 408·429 와 5xx·0(시간 초과·
// 네트워크)은 잠시 뒤 풀릴 수 있다. PGRST000~003(DB 연결 실패)은 503·504 라 일시 실패에 든다.
function snapshotRpcFailureLasting(result) {
  const status = Number(result?.status);
  return status >= 300 && status < 500 && status !== 408 && status !== 429;
}

// RPC 를 버리고 개별 조회로 갈 때 다음 시도 시각을 정하고 한 줄 남긴다. 줄은 쉬는 동안 다시 나지
// 않으므로 인스턴스마다 최대 1분에 1줄, 같은 실패가 이어지면 10분에 1줄이다. 이 줄은 Vercel 함수
// 로그에만 남고 Supabase 로그 저장량과는 상관없다. 응답에는 아무것도 싣지 않는다(바이트 같음).
// 코드·상태만 남긴다(오류 문장은 남기지 않는다).
function deferSnapshotRpc(now, reason, result) {
  // 같은 인스턴스에서 동시에 난 캐시 미스가 함께 실패하면 먼저 끝난 쪽이 이미 쉬는 시간을 정했다.
  // 그 실패는 한 번으로 친다(쉬는 시간을 여러 단계 올리거나 줄을 여러 번 남기지 않는다).
  if (snapshotMissingUntil > now) return;
  let retryMs = SNAPSHOT_MISSING_RETRY_MS;
  if (reason === "transient") {
    snapshotTransientFailures += 1;
    retryMs = Math.min(SNAPSHOT_MISSING_RETRY_MS, SNAPSHOT_TRANSIENT_RETRY_MS * 2 ** (snapshotTransientFailures - 1));
  }
  snapshotMissingUntil = now + retryMs;
  console.warn(JSON.stringify({
    event: "rank_collection_health_snapshot_fallback",
    reason,
    status: Number(result?.status) || 0,
    errorCode: String(result?.error?.code || ""),
    retryInMs: retryMs,
  }));
}

// 스냅샷 RPC 1건으로 12개 재료를 받는다. separateObservations 와 같은 이름·모양의 객체를
// 돌려주거나, 쓸 수 없으면 null 이다(호출부가 개별 조회로 간다). throw 하지 않는다.
// 인자: 시각 경계는 핸들러가 지금 쓰는 cutoffIso·stuckCutoffIso 그대로, 임계값은 서버 상수
// 그대로, 용량 원문 상한은 용량 모듈이 정한다(페이지 경로가 최대로 읽는 행 수와 같다).
// RPC 는 POST 라 postgrest-js 가 네트워크 throw 를 재시도하지 않는다(GET·HEAD·OPTIONS 만
// 재시도한다 — node_modules/@supabase/postgrest-js 2.108.2 실측). Supabase 장애 중에도 이 실패
// 1건은 바로 끝나고 개별 조회가 예전과 같은 503 을 낸다.
//
// 실패하면 이유에 따라 RPC 를 쉰다(deferSnapshotRpc): 없음·다시 물어도 같은 실패·모양 틀림은 10분,
// 일시 실패는 1분부터 늘려 10분까지. 쉬는 동안은 RPC 없이 개별 조회 12건만 나간다(B안 전과 같다).
// RPC 에는 SNAPSHOT_RPC_TIMEOUT_MS 상한을 건다. 끊기면 postgrest-js 가 status 0 오류로 돌려준다.
async function snapshotObservations(ctx, now, cutoffIso, stuckCutoffIso) {
  if (snapshotMissingUntil > now) return null;
  let data;
  try {
    const result = await ctx.supabaseAdmin.rpc(RANK_HEALTH_SNAPSHOT_RPC, {
      p_overdue_cutoff: cutoffIso,
      p_stuck_cutoff: stuckCutoffIso,
      p_never_found_min_checks: RANK_NEVER_FOUND_MIN_CHECKS,
      p_place_partial_min_retries: RANK_PLACE_PARTIAL_MIN_RETRIES,
      ...rankKeywordGroupSnapshotArgs(),
      p_now: new Date(now).toISOString(),
    }).abortSignal(AbortSignal.timeout(SNAPSHOT_RPC_TIMEOUT_MS));
    if (result?.error) {
      if (snapshotRpcMissing(result)) deferSnapshotRpc(now, "missing", result);
      else deferSnapshotRpc(now, snapshotRpcFailureLasting(result) ? "lasting" : "transient", result);
      return null;
    }
    data = result?.data;
  } catch {
    deferSnapshotRpc(now, "transient", null);
    return null;
  }
  const observed = snapshotObservationsFromData(data, now);
  if (!observed) {
    deferSnapshotRpc(now, "malformed", null);
    return null;
  }
  snapshotTransientFailures = 0;
  return observed;
}

// 스냅샷 본문 → separateObservations 와 같은 이름·모양의 객체. 한 칸이라도 틀리면 null 이다.
function snapshotObservationsFromData(data, now) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const runtimeVersion = snapshotText(data.latest_run_runtime_version);
  const signatureAt = snapshotTimestamp(data.latest_signature_at);
  const observed = {
    productLatest: snapshotTimestamp(data.product_latest_checked_at),
    placeLatest: snapshotTimestamp(data.place_latest_checked_at),
    // 1.1.35 에 더한 칸. 옛 함수(칸 없음)면 undefined 라 스냅샷을 버리고 개별 조회로 답한다.
    productWaitingSince: snapshotTimestamp(data.product_waiting_since),
    productOverdue: typeof data.product_overdue === "boolean" ? data.product_overdue : undefined,
    placeOverdue: typeof data.place_overdue === "boolean" ? data.place_overdue : undefined,
    coordination: snapshotCoordination(data.coordination, now),
    lastRunObservation: runtimeVersion === undefined ? undefined : { value: runtimeVersion, reliable: true },
    lastSignatureObservation: signatureAt === undefined ? undefined : { value: signatureAt, reliable: true },
    neverFoundObservation: snapshotCount(data.never_found),
    stuckObservation: snapshotCount(data.stuck),
    placePartialObservation: snapshotCount(data.place_partial),
    activeProductObservation: snapshotCount(data.active_product),
    activeProductKeywordGroupsObservation: observeSnapshotKeywordGroups(data) ?? undefined,
  };
  if (Object.values(observed).some((value) => value === undefined)) return null;
  return observed;
}

export default {
  fetch: withSupabase({ auth: "none" }, async (request, ctx) => {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(request, CORS_OPTIONS) });
    }
    if (request.method !== "GET") {
      return protectedJson(request, { ok: false, message: "Method not allowed" }, 405, CORS_OPTIONS);
    }

    const now = Date.now();
    if (cached && cached.expiresAt > now) {
      return protectedJson(request, cached.body, cached.status, {
        ...CORS_OPTIONS,
        extraHeaders: cached.extraHeaders,
      });
    }

    try {
      const cutoffIso = new Date(now - RANK_OVERDUE_THRESHOLD_MS).toISOString();
      const stuckCutoffIso = new Date(now - RANK_STUCK_TRACKER_MS).toISOString();
      // 2026-10-16(B안): 스냅샷 RPC 1건이 먼저다. null(없음·오류·모양 틀림)이면 개별 조회 12건으로
      // 지금과 똑같이 답한다. 두 경로는 같은 이름·같은 모양의 재료를 돌려주므로 아래는 그대로다.
      const {
        productLatest,
        placeLatest,
        productWaitingSince: dueSince,
        productOverdue,
        placeOverdue,
        coordination,
        lastRunObservation,
        lastSignatureObservation,
        neverFoundObservation,
        stuckObservation,
        placePartialObservation,
        activeProductObservation,
        activeProductKeywordGroupsObservation,
      } = await snapshotObservations(ctx, now, cutoffIso, stuckCutoffIso)
        || await separateObservations(ctx, now, cutoffIso, stuckCutoffIso);
      const productWaitingSince = waitingAfterPause(dueSince, coordination.lightPauseUntil, [coordination.lastSuccessAt, productLatest], now);
      const monitoringReliable = [
        coordination,
        lastRunObservation,
        lastSignatureObservation,
        neverFoundObservation,
        stuckObservation,
        placePartialObservation,
        activeProductObservation,
        activeProductKeywordGroupsObservation,
      ].every((observation) => observation.reliable === true);
      const body = rankCollectionHealthBody({
        now,
        lanes: [
          { key: "product", lastCheckedAt: productLatest, overdue: productOverdue },
          { key: "place", lastCheckedAt: placeLatest, overdue: placeOverdue },
        ],
        deliberateStop: coordination.deliberateStop,
        recoverySuppressed: coordination.recoverySuppressed,
        controlHealthy: coordination.controlHealthy,
        pauseKind: coordination.pauseKind,
        primarySeenAt: coordination.primarySeenAt,
        // 코디네이션 행의 last_success_at 이다. 위 lanes 에서 나오는 출력 키
        // lastSuccessAt 과 이름만 같을 뿐 서로 섞이지 않는다. 이 값은 커밋 축
        // (lanes.product.lastCommitAgeMinutes·commitStalled → 최상위 ok)과
        // heartbeatAgeMinutes 에 쓰이고, 아래 캐시 만료(rankHealthCacheExpiresAt)도 정한다.
        // 커밋 축과 캐시 만료는 아래 productLastCheckedAt 과의 최신값을 쓴다(1.1.34).
        lastSuccessAt: coordination.lastSuccessAt,
        // 상품 레인과 같은 조회값(MAX(last_checked_at))을 커밋 축의 두 번째 재료로도 넘긴다.
        productLastCheckedAt: productLatest,
        productWaitingSince,
        lastRunRuntimeVersion: lastRunObservation.value,
        lastSignatureAt: lastSignatureObservation.value,
        monitoringReliable,
        activeProductKnown: activeProductObservation.reliable === true,
        trackers: {
          neverFound: neverFoundObservation.value,
          stuck: stuckObservation.value,
          placePartial: placePartialObservation.value,
          activeProduct: activeProductObservation.value,
          activeProductKeywordGroups: activeProductKeywordGroupsObservation.value,
        },
      });
      cached = {
        body,
        status: 200,
        extraHeaders: { "cache-control": CACHE_CONTROL },
        expiresAt: rankHealthCacheExpiresAt(now, coordination.lastSuccessAt, productLatest, productWaitingSince),
      };
      return protectedJson(request, body, 200, {
        ...CORS_OPTIONS,
        extraHeaders: cached.extraHeaders,
      });
    } catch {
      // 조회 실패는 "정체"가 아니다. 워치독이 아무 동작도 하지 않도록 non-2xx 로 알린다.
      // 200 과 키 순서까지 동일하게 유지한다. 워치독·verify:live 는 키 집합을 계약으로
      // 읽으므로 상태코드에 따라 표면이 달라지면 안 된다. 관측 키·레인·집계는 안전값으로 낸다.
      const body = {
        ok: false,
        lastSuccessAt: null,
        stalledMinutes: 0,
        queueStalled: false,
        workerOutdated: false,
        heartbeatAgeMinutes: 0,
        lanes: failSafeLanes(),
        trackers: {
          neverFound: 0,
          stuck: 0,
          placePartial: 0,
          activeProduct: 0,
          activeProductKeywordGroups: 0,
        },
      };
      cached = {
        body,
        status: 503,
        extraHeaders: { "cache-control": "no-store", "retry-after": "60" },
        expiresAt: now + FAILURE_CACHE_TTL_MS,
      };
      return protectedJson(request, body, 503, {
        ...CORS_OPTIONS,
        extraHeaders: cached.extraHeaders,
      });
    }
  }),
};
