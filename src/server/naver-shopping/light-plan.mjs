// 쇼핑 순위 '가벼운 수집'의 때와 양 (2026-12-30 대표 승인).
// 무엇을 얼마나 깊이 볼지는 DB 가 묶음을 내줄 때 정한다(mi_begin_naver_shopping_light_run). 여기서는 다음에 언제 볼지, 하루 상한, 다 봤는지, 실패를 어떻게 볼지를 정한다.
//   · 지금 순위가 1~200위: 아침 · 저녁
//   · 그 밖: 아침
// 다시 켠 뒤 처음 며칠은 모두 아침 한 번만 한다. MI_NAVER_SHOPPING_TWICE_DAILY_FROM(예: 2027-01-05)부터 저녁에도 잰다.
const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
const KST_MS = 9 * HOUR_MS;
export const LIGHT_MORNING_HOUR = 8;
export const LIGHT_EVENING_HOUR = 18;
export const LIGHT_RANKED_LIMIT = 200;
// 정상인 날은 약 94쪽이다. 고장이 나도 이보다 많이 열지 않는다.
export const LIGHT_DAILY_PAGE_CAP = 160;
export const LIGHT_DAILY_REQUEST_CAP = 10;
export const LIGHT_BEGIN_POLICY = Object.freeze({
  p_page_cap: LIGHT_DAILY_PAGE_CAP,
  p_request_cap: LIGHT_DAILY_REQUEST_CAP,
  p_first_cap: 10, // 새로 넣은 추적을 300위까지 보는 수(하루). 넘으면 80위까지만 먼저 본다.
  p_gap_seconds: 9 * 60, // 한 키워드를 재고 다음 키워드까지
  p_open_minute: LIGHT_MORNING_HOUR * 60, // 아침 8시부터
  p_close_minute: 23 * 60 + 40, // 밤 11시 40분까지만 새로 시작한다
  p_standby_after_seconds: 30 * 60, // 주 기기가 이만큼 조용하면 대기 기기가 이어받는다
  p_lease_seconds: 20 * 60,
});
const LIGHT_RETRY_MS = 2 * HOUR_MS;

const slotOf = (dayNo, hour) => dayNo * DAY_MS + hour * HOUR_MS - KST_MS;
const dayNoOf = (ms) => Math.floor((ms + KST_MS) / DAY_MS);

export function lightTwiceDaily(now = new Date(), env = process.env) {
  const from = String(env.MI_NAVER_SHOPPING_TWICE_DAILY_FROM || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(from)) return false;
  const start = Date.parse(`${from}T00:00:00+09:00`);
  return Number.isFinite(start) && now.getTime() >= start;
}

// 이번에 재고 난 뒤 다음에 볼 때. 지금부터 1시간 안의 자리는 건너뛴다(방금 쟀다).
export function nextLightCheckAt(rank, now = new Date(), { twice = lightTwiceDaily(now) } = {}) {
  const ranked = Number.isInteger(rank) && rank >= 1 && rank <= LIGHT_RANKED_LIMIT;
  const today = dayNoOf(now.getTime());
  const slots = [];
  for (let day = today; day <= today + 2; day += 1) {
    slots.push(slotOf(day, LIGHT_MORNING_HOUR));
    if (ranked && twice) slots.push(slotOf(day, LIGHT_EVENING_HOUR));
  }
  return new Date(slots.sort((a, b) => a - b).find((slot) => slot > now.getTime() + HOUR_MS)).toISOString();
}

// 못 잰 것(보안 확인 말고): 2시간 뒤 한 번만 다시 해 보고, 그래도 안 되면 다음 자리로 미룬다. 자정을 넘겨 다시 하지 않는다.
export function lightRetryAt(retryCount, rank, now = new Date(), options) {
  const next = nextLightCheckAt(rank, now, options);
  if (Number(retryCount || 0) >= 1) return next;
  const retry = now.getTime() + LIGHT_RETRY_MS;
  if (dayNoOf(retry) !== dayNoOf(now.getTime()) || retry >= Date.parse(next)) return next;
  return new Date(retry).toISOString();
}

// 순위 기기가 새로 시작하는 시간인가(아침 8시 ~ 밤 11시 40분).
export function lightOpenHours(nowMs = Date.now()) {
  const minute = Math.floor((((nowMs + KST_MS) % DAY_MS) + DAY_MS) % DAY_MS / 60_000);
  return minute >= LIGHT_BEGIN_POLICY.p_open_minute && minute < LIGHT_BEGIN_POLICY.p_close_minute;
}

// 기다린 시간은 여는 시간만 센다: 밤에 차례가 됐거나 밤에 부탁한 것은 아침 8시부터 기다린 것이다. 지금이 밤이면 기다리는 것이 없다(null).
export function lightWaitingFrom(sinceMs, nowMs = Date.now()) {
  if (sinceMs === null || !Number.isFinite(sinceMs) || !Number.isFinite(nowMs) || !lightOpenHours(nowMs)) return null;
  return Math.max(sinceMs, slotOf(dayNoOf(nowMs), LIGHT_MORNING_HOUR));
}

// 화면과 저장 문장에 적는 말. 확인한 만큼만 말한다.
export function lightNotFoundMessage(lightWindow, checkedCount) {
  return lightWindow?.end === "market_end"
    ? `이 검색어에 나온 상품 ${checkedCount}개를 모두 확인했지만 대상 상품을 찾지 못했습니다.`
    : `${lightWindow?.depth}위까지 확인했지만 대상 상품을 찾지 못했습니다.`;
}

// ── 다 봤는가 ──
const LIGHT_PAGE_SIZE = 40;
// 한 묶음이 열 수 있는 쪽. 쪽 경계에서 같은 상품이 되풀이되면 센 상품이 정한 수보다 모자라므로 그때만 한 쪽을 더 본다(300위는 여덟 쪽이면 남는다).
export const lightPageLimit = (depth) => Math.min(8, Math.ceil(depth / LIGHT_PAGE_SIZE) + 1);

// 상품이 더 없음은 네이버가 알려 준 전체 수와 실제로 센 수가 맞을 때만 인정한다. 한 개도 안 나온 화면은 믿지 않는다.
export function lightMarketEnded(window) {
  const { checkedCount: checked, marketTotal: total } = window;
  return checked > 0
    && window.marketTotalStatus === "verified"
    && total >= checked
    && total - checked <= Math.max(2, Math.ceil(total * 0.01))
    && (window.sourceExhausted === true || checked >= total);
}

// 추적 하나를 이 창으로 결론지을 수 있으면 그 까닭, 아직이면 "".
export function lightMemberEnd({ matched, depth, window }) {
  if (matched) return "found";
  if (lightMarketEnded(window)) return "market_end"; // 상품이 더 없으면 '80위까지'보다 '모두 확인'이 맞는 말이다
  return window.checkedCount >= depth ? "depth" : "";
}

// 쪽을 넘기는 사이 순위가 바뀌면 한 상품이 두 쪽에 되풀이되고 다른 한 상품은 어느 쪽에도 안 보인다. 어제까지 순위가 있던 상품이 하필 그때 안 보이면
// 곧바로 '순위 밖'이라 적지 않고 2시간 뒤 한 번 더 본다. 이미 그렇게 다시 보는 것(rechecked)이면 그대로 적는다.
export function lightMissDoubtful(tracker, window, rechecked) {
  return window.lightWindow.mode === "rendered"
    && window.checkedCount < window.lightWindow.pages * LIGHT_PAGE_SIZE
    && Number(tracker?.current_rank) >= 1
    && !rechecked;
}

// 함께 잰 다른 상품 때문에 더 깊이 봤으면 실제로 센 만큼 적는다.
export function lightCoveredDepth(depth, checkedCount) {
  return Math.max(depth, ...[80, 200, 300].filter((one) => checkedCount >= one));
}

// ── 실패를 어떻게 볼까 ──
// halt: 네이버가 막았다. 한 번이면 잠근다. unreadable: 네이버 쪽을 열었는데 무엇을 봤는지 모른다(읽지 못했거나 확장이 답하지 않았다). 전체가 3시간 쉬고, 이어서 다른 검색어도 그러면 잠근다.
// ordinary: 우리 쪽 사정이거나 자료가 어긋난 것. release: 허락을 받지 못해 열지 않은 것.
const SECURITY_CODES = new Set([
  "naver_verification_required",
  "naver_verification_cooldown",
  "naver_network_restricted",
  "naver_captcha_detected",
  "naver_access_blocked",
  "naver_auth_required",
  "naver_http_403",
  "naver_http_418",
  "naver_http_429",
]);
// light_page_unseen: 쪽을 연 바로 그때 기기가 꺼져 무엇이 떴는지 아무도 못 봤다(보안 확인이었을 수도 있다).
const UNREADABLE_HALT_CODES = new Set(["naver_next_data_missing", "naver_navigation_invalid", "light_page_unseen"]);
// 까닭을 모르는 실패. 쪽을 열었다면 무엇을 봤는지 모르는 것이다.
const UNKNOWN_CODES = new Set(["light_run_interrupted", "provider_deadline_exceeded", "provider_browser_collection_failed", "provider_collection_failed", "provider_closed", "local_worker_collection_failed", "local_worker_failed"]);
export function lightFailureClass(errorCode) {
  const code = String(errorCode || "").split(":", 1)[0];
  if (SECURITY_CODES.has(code)) return { failureClass: "halt", haltReason: "security_block" };
  if (UNREADABLE_HALT_CODES.has(code)) return { failureClass: "halt", haltReason: "unreadable_page" };
  if (code === "light_page_denied") return { failureClass: "release", haltReason: null };
  // 쪽은 읽었는데 순위 번호가 어긋난 것은 그 검색어의 사정이다.
  if (code === "naver_next_data_rank_drift") return { failureClass: "ordinary", haltReason: null };
  if (/^(?:naver|native_host)_/u.test(code) || UNKNOWN_CODES.has(code)) return { failureClass: "unreadable", haltReason: null };
  return { failureClass: "ordinary", haltReason: null };
}
