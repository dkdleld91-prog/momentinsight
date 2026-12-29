import { lightWaitingFrom } from "./light-plan.mjs";

// 지금 잴 차례이거나 사람이 [300위까지 보기]를 누른 상품 추적 가운데 가장 오래 기다린 것의 시각. 없으면 "". 실패하면 던진다.
// 쉬게 해 둔 것(worker_quarantined_until 이 아직 앞날)은 기다리는 것이 아니다 — 순위 기기에 내주지 않는다(mi_begin_naver_shopping_light_run).
// 헬스 스냅샷 함수의 product_waiting_since 와 같은 값이다(20261230120000). 밤 시간을 빼는 일은 worker-runtime-expectation 이 한다.
export async function oldestWaitingProduct(ctx, now = Date.now()) {
  const nowIso = new Date(now).toISOString();
  const oldest = async (column, narrow = (query) => query) => {
    const { data, error } = await narrow(ctx.supabaseAdmin
      .from("naver_rank_trackers")
      .select(column)
      .eq("status", "active")
      .lte(column, nowIso))
      .order(column, { ascending: true })
      .limit(1);
    if (error) throw error;
    if (!Array.isArray(data)) throw new Error("rank_collection_waiting_response_invalid");
    if (!data[0]) return null;
    const since = Date.parse(data[0][column] || "");
    if (!Number.isFinite(since)) throw new Error("rank_collection_waiting_timestamp_invalid");
    return since;
  };
  const waiting = await Promise.all([
    oldest("next_check_at", (query) => query.or(`worker_quarantined_until.is.null,worker_quarantined_until.lte.${nowIso}`)),
    oldest("light_requested_at"),
  ]);
  const found = waiting.filter((since) => since !== null);
  return found.length ? new Date(Math.min(...found)).toISOString() : "";
}

// 정해진 만큼 쉬는 동안(코디네이션 light_pause_until)은 기다리는 것이 아니다 — 쉬는 것이 끝난 때부터 센다. 못 읽은 것(null)과 없는 것("")은 그대로 둔다.
// 다만 잴 차례가 된 뒤 여는 시간으로 4시간 넘게 하나도 저장하지 못했으면(쉬었다 깨어나 또 실패하기를 되풀이) 쉬는 것도 기다린 것으로 센다. 한 번 쉬는 것은 길어야 3시간이다.
const PAUSE_PATIENCE_MS = 4 * 60 * 60_000;
export function waitingAfterPause(waitingSince, pauseUntil, commitStamps = [], now = Date.now()) {
  const pause = Date.parse(pauseUntil || "");
  if (!waitingSince || !Number.isFinite(pause) || pause <= Date.parse(waitingSince)) return waitingSince;
  const committed = commitStamps.map((stamp) => Date.parse(stamp || "")).filter((at) => at <= now);
  const quietSince = lightWaitingFrom(Math.max(Date.parse(waitingSince), ...committed), now);
  return quietSince !== null && now - quietSince >= PAUSE_PATIENCE_MS ? waitingSince : new Date(pause).toISOString();
}
