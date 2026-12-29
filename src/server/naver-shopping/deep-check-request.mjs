// 사람이 누른 [300위까지 보기] (1.1.35, 2026-12-30). 추적 줄에 '먼저 볼 것' 표시만 남기고, 실제로 여는 일은 순위 기기가 다음 차례에 한다.
// 하루 열 번을 세는 일과 표시를 남기는 일은 DB 함수 하나가 한꺼번에 한다(동시에 눌러도 열 번을 넘지 않는다).
import { LIGHT_DAILY_REQUEST_CAP, LIGHT_MORNING_HOUR, lightOpenHours } from "./light-plan.mjs";

export const DEEP_CHECK_MESSAGES = Object.freeze({
  forbidden: "순위는 매일 정해진 시간에 자동으로 잽니다.",
  paused: "일시중지된 추적입니다. 다시 시작한 뒤 눌러 주세요.",
  stopped: "지금은 순위 확인을 멈춰 두었습니다. 다시 켠 뒤 눌러 주세요. 지금까지의 순위와 기록은 그대로입니다.",
  recent: "방금 잰 순위입니다. 1시간 뒤부터 다시 볼 수 있습니다.",
  already: "이미 요청해 두었습니다. 순위 기기가 켜져 있으면 차례대로 잽니다.",
  limit: `오늘 요청 ${LIGHT_DAILY_REQUEST_CAP}번을 모두 썼습니다. 내일 아침에 자동으로 잽니다.`,
  not_ready: "지금은 요청을 남기지 못했습니다. 순위는 정해진 시간에 자동으로 잽니다.",
  queued: "300위까지 보기를 요청했습니다. 순위 기기가 켜져 있으면 10~20분쯤 걸립니다.",
  queued_night: `300위까지 보기를 요청했습니다. 밤에는 열지 않아 아침 ${LIGHT_MORNING_HOUR}시부터 잽니다.`,
});
const ANSWERS = new Set(["paused", "stopped", "recent", "already", "limit", "not_ready", "queued"]);

export async function requestDeepCheck(ctx, tracker, { allowed = false, now = new Date() } = {}) {
  const say = (status, message = status) => ({ status, queued: status === "queued" || status === "already", message: DEEP_CHECK_MESSAGES[message] });
  if (!allowed) return say("forbidden");
  if (tracker?.status !== "active") return say("paused");
  try {
    const { data, error } = await ctx.supabaseAdmin.rpc("mi_request_naver_shopping_light_check", {
      p_tracker_id: tracker.id,
      p_request_cap: LIGHT_DAILY_REQUEST_CAP,
    });
    const status = !error && ANSWERS.has(data) ? data : "not_ready";
    return status === "queued" && !lightOpenHours(now.getTime()) ? say("queued", "queued_night") : say(status);
  } catch {
    return say("not_ready");
  }
}
