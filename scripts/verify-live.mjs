// 배포 직후 프로덕션을 1회 검증한다. 지금까지 배포 후 자동 검증은 0건이었고,
// 릴리스 해시는 사람이 문서에 손으로 옮겨 적어 왔다.
//   ① /health.release == git rev-parse --short=12 origin/main  (잘못된 브랜치·미배포 탐지)
//   ② /ready ok:true                                            (의존성 준비 상태)
//   ③ /admin·/client 200 · 비인증 /api/session 401              (화면 생존 + 인증 경계)
//   ④ /api/rank-collection-health 200 + 8키·장애 불리언·상품 커밋 신선도
// 하나라도 실패하면 exit 1. 비교 기준은 MI_VERIFY_LIVE_RELEASE 로 덮어쓸 수 있다.
// MI_VERIFY_LIVE_SKIP_FETCH 는 CI 전용 예외다. GitHub Actions 의 actions/checkout 은
// fetch-depth: 0 으로 방금 모든 ref 를 받아 놓지만 persist-credentials: false 라
// 자격증명을 남기지 않는다. 비공개 저장소에서는 그래서 이 스크립트 안의 git fetch 가
// 인증 실패로 끝나고, 정상 배포가 fetch_failed 로 오진된다. 체크아웃이 방금 끝나
// 신선하다는 것을 호출자가 보증할 때만 fetch 를 건너뛴다.
import { execFileSync } from "node:child_process";
import { WORKER_COMMIT_DAY_MINUTES } from "../src/server/naver-shopping/worker-runtime-expectation.mjs";

const BASE = String(process.env.MI_VERIFY_LIVE_BASE_URL || "https://insight.momentlabs.co.kr").replace(/\/+$/, "");
// 정렬된 8키 계약. 4키(ok, lastSuccessAt, stalledMinutes, queueStalled)는 워치독
// (mi-rank-watchdog.sh)이 grep 으로 직접 읽는 표면이라 이름·의미를 바꾸지 않는다.
// workerOutdated·heartbeatAgeMinutes 는 2026-09-01 버전 불일치 17시간 정지(서버 1.1.20 /
// 윈도우 워커 1.1.19)를 조기에 드러내려고 추가한 집계값이다 — workerOutdated 는
// 버전 문자열·기기명을 노출하지 않는 boolean 이고, heartbeatAgeMinutes 는 정수 분이다.
// lanes·trackers 는 2026-09-02(C2 결함 C·K4) 추가 — lanes 는 레인별
// {lastSuccessAt, stalledMinutes, queueStalled} 객체, trackers 는 {neverFound, stuck} 정수
// 집계다(식별자·문구 없음). 개수는 정확 대조한다(초과·미달 모두 FAIL).
// 이 배열은 정렬 비교에 쓰이므로 사전순을 유지해야 한다.
const RANK_HEALTH_KEYS = [
  "heartbeatAgeMinutes",
  "lanes",
  "lastSuccessAt",
  "ok",
  "queueStalled",
  "stalledMinutes",
  "trackers",
  "workerOutdated",
];
const results = [];

function record(name, ok, detail) {
  results.push({ name, ok, detail });
}

// git rev-parse 는 원격에 접속하지 않고 로컬 remote-tracking ref 만 읽는다. 마지막
// fetch 이후 origin/main 이 움직였으면 기준이 낡아, GitHub 에서 병합된 정상 배포를
// "잘못된 브랜치"로 오진하거나 반대로 뒤처진 프로덕션을 PASS 로 놓친다. 그래서 비교
// 전에 항상 origin/main 을 먼저 당기고, fetch 가 실패하면 그 사실을 출력에 드러낸다.
function expectedRelease() {
  const override = String(process.env.MI_VERIFY_LIVE_RELEASE || "").trim();
  if (override) return { release: override, source: "override" };
  const skipFetch = /^(1|true)$/i.test(String(process.env.MI_VERIFY_LIVE_SKIP_FETCH || "").trim());
  if (skipFetch) {
    const release = execFileSync("git", ["rev-parse", "--short=12", "origin/main"], { encoding: "utf8" }).trim();
    return { release, source: "checkout" };
  }
  let source = "fetched";
  try {
    execFileSync("git", ["fetch", "--quiet", "origin", "main"], { stdio: "ignore", timeout: 30_000 });
  } catch {
    source = "fetch_failed";
  }
  const release = execFileSync("git", ["rev-parse", "--short=12", "origin/main"], { encoding: "utf8" }).trim();
  return { release, source };
}

async function probe(path) {
  try {
    const response = await fetch(`${BASE}${path}`, { redirect: "manual", signal: AbortSignal.timeout(20_000) });
    const text = await response.text();
    let body = null;
    try { body = JSON.parse(text); } catch { body = null; }
    return { status: response.status, body };
  } catch (error) {
    return { status: 0, body: null, error: String(error?.message || "request_failed") };
  }
}

const { release: expected, source: expectedSource } = expectedRelease();
const health = await probe("/health");
record(
  `1) /health.release == origin/main(${expected})`,
  health.status === 200 && String(health.body?.release || "") === expected && expectedSource !== "fetch_failed",
  `http=${health.status} release=${String(health.body?.release || health.error || "none")} base=${expectedSource}`,
);

const ready = await probe("/ready");
record("2) /ready ok:true", ready.status === 200 && ready.body?.ok === true, `http=${ready.status} ok=${String(ready.body?.ok)}`);

const admin = await probe("/admin");
const client = await probe("/client");
const session = await probe("/api/session");
record("3) /admin 200", admin.status === 200, `http=${admin.status}`);
record("3) /client 200", client.status === 200, `http=${client.status}`);
record("3) 비인증 GET /api/session 401", session.status === 401, `http=${session.status}`);

const rankHealth = await probe("/api/rank-collection-health");
const rankKeys = rankHealth.body && typeof rankHealth.body === "object" ? Object.keys(rankHealth.body).sort() : [];
const productLane = rankHealth.body?.lanes?.product;
const lastCommitAgeMinutes = productLane?.lastCommitAgeMinutes;
const activeProduct = rankHealth.body?.trackers?.activeProduct;
const activeProductValid = Number.isInteger(activeProduct) && activeProduct >= 0;
// 활성 상품이 있을 때만 최근 commit 이 필수다. activeProduct=0인 정상 무작업 환경은
// 마지막 commit 이 없거나 오래된 것이 자연스럽지만, 음수/비정수 관측은 계약 위반이다.
// 1.1.35(2026-12-30)부터 키워드마다 하루 1~2번만 재므로 커밋이 몇 시간 없는 것은 정상이다. 멈춤은 헬스의
// commitStalled("잴 차례인데 45분 이상 커밋 없음")가 말하고, 여기 신선 상한은 하루(25시간) 미만(<)이다. 2026-09-29(1.1.34)부터 헬스의 커밋 나이는 코디네이션 last_success_at 과
// 상품 추적기 MAX(last_checked_at) 중 최신 기준이라 유한 창 커밋도 신선으로 센다(여기 판정은 불변).
const productCommitFresh = activeProductValid
  && productLane?.commitStalled === false
  && (activeProduct === 0
    ? (lastCommitAgeMinutes === null
      || (Number.isInteger(lastCommitAgeMinutes) && lastCommitAgeMinutes >= 0))
    : (Number.isInteger(lastCommitAgeMinutes)
      && lastCommitAgeMinutes >= 0
      && lastCommitAgeMinutes < WORKER_COMMIT_DAY_MINUTES));
const rankContractHealthy = rankHealth.status === 200
  && rankKeys.length === RANK_HEALTH_KEYS.length
  && rankKeys.every((key, index) => key === RANK_HEALTH_KEYS[index])
  && rankHealth.body?.ok === true
  && rankHealth.body?.queueStalled === false
  && rankHealth.body?.workerOutdated === false
  && productCommitFresh;
record(
  `4) /api/rank-collection-health 정상 + 키 [${RANK_HEALTH_KEYS.join(",")}]`,
  rankContractHealthy,
  `http=${rankHealth.status} ok=${String(rankHealth.body?.ok)} queueStalled=${String(rankHealth.body?.queueStalled)}`
    + ` workerOutdated=${String(rankHealth.body?.workerOutdated)}`
    + ` commitStalled=${String(productLane?.commitStalled)}`
    + ` activeProduct=${String(activeProduct)}`
    + ` lastCommitAgeMinutes=${String(lastCommitAgeMinutes)} max=${WORKER_COMMIT_DAY_MINUTES}`
    + ` keys=[${rankKeys.join(",")}]`,
);

console.log(`verify:live target=${BASE}`);
for (const result of results) console.log(`${result.ok ? "PASS" : "FAIL"} ${result.name} — ${result.detail}`);
const failed = results.filter((result) => !result.ok).length;
console.log(`verify:live ${results.length - failed}/${results.length} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
