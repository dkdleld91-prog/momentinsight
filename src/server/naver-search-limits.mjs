// NAVER API HUB 검색 API 제공 한도 변경 대응 — 네이버 클라우드 공지 2366(2026-12-24 게시, 2027-01-25 적용).
//
// 바뀌는 것: display 최대 20 · start 최대 181 · total 이 200 을 넘으면 200 으로만 옴 · sort=date 없음 ·
// 뉴스 eBool 질의 없음 · Application 하루 5,000건 · 초당 20건. 상한을 넘긴 요청은 오류로 돌아온다.
//
// 적용일 0시(한국 시간) 전에는 지금 요청 그대로 보낸다(뉴스를 미리 줄이지 않는다). 그 전이라도 네이버가 400 으로
// 거절하고, 새 규칙으로 고쳐 보낸 요청이 성공하면 이 서버는 그때부터 새 규칙을 쓴다. 고쳐도 안 되면 아무것도 바꾸지 않는다
// (사용자가 넣은 이상한 키워드 하나 때문에 뉴스 전체가 줄지 않게).
// 뉴스 따옴표 검색(eBool 로 추정)도 같다: 거절되고, 따옴표를 뺀 요청이 성공할 때만 따옴표를 뺀다.
// 요청 횟수는 늘리지 않는다. 거절을 처음 받은 한 번만 고쳐서 다시 보낸다.
import { naverSearchRequest } from "./naver-api-hub.mjs";

export const HUB_SEARCH_LIMITS_FROM_MS = Date.parse("2027-01-25T00:00:00+09:00");
export const HUB_SEARCH_DISPLAY_MAX = 20;
export const HUB_SEARCH_START_MAX = 181;
export const HUB_SEARCH_TOTAL_CAP = 200;

const state = { limits: false, plainNews: false };

export function searchLimitsActive(nowMs = Date.now()) {
  return state.limits || nowMs >= HUB_SEARCH_LIMITS_FROM_MS;
}

export function plainNewsActive() {
  return state.plainNews;
}

export function plainNewsQuery(query) {
  return String(query || "").replace(/"/g, " ").replace(/\s+/g, " ").trim();
}

// total 이 상한(200)에 닿았으면 실제로는 더 많을 수 있다. 화면은 "200건 이상"으로 적는다.
export function searchTotalCapped(total, nowMs = Date.now()) {
  return searchLimitsActive(nowMs) && Number.isFinite(Number(total)) && Number(total) >= HUB_SEARCH_TOTAL_CAP;
}

function limitedParams(params) {
  const next = new URLSearchParams(params);
  const display = Number(next.get("display"));
  if (Number.isFinite(display) && display > HUB_SEARCH_DISPLAY_MAX) next.set("display", String(HUB_SEARCH_DISPLAY_MAX));
  const start = Number(next.get("start"));
  if (Number.isFinite(start) && start > HUB_SEARCH_START_MAX) next.set("start", String(HUB_SEARCH_START_MAX));
  if (next.get("sort") === "date") next.delete("sort");
  return next;
}

function sameParams(left, right) {
  return left.toString() === right.toString();
}

// 지금 보낼 요청값. 적용일이 지났거나 거절로 새 규칙을 익혔으면 새 규칙을 따른다.
export function searchParamsFor(resource, params, nowMs = Date.now()) {
  let next = new URLSearchParams(params);
  if (searchLimitsActive(nowMs)) next = limitedParams(next);
  if (resource === "news" && state.plainNews && next.has("query")) next.set("query", plainNewsQuery(next.get("query")));
  return next;
}

// 400 거절 뒤 고쳐 볼 값. 고칠 것이 없으면 null.
function rejectionFix(resource, params) {
  const limited = limitedParams(params);
  if (!state.limits && !sameParams(limited, params)) return { params: limited, learn: "limits" };
  const query = params.get("query") || "";
  if (resource === "news" && !state.plainNews && query.includes('"')) {
    const plain = new URLSearchParams(params);
    plain.set("query", plainNewsQuery(query));
    return { params: plain, learn: "plainNews" };
  }
  return null;
}

// 검색 API 한 번 묻기. 돌려주는 값: { response, params } — params 는 실제로 성공(또는 마지막으로) 보낸 요청값.
export async function fetchHubSearch(config, resource, params, { fetchImpl = globalThis.fetch, signal, nowMs = Date.now() } = {}) {
  let current = searchParamsFor(resource, params, nowMs);
  const pending = [];
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const request = naverSearchRequest(config, resource, current);
    const response = await fetchImpl(request.url, { headers: request.headers, signal });
    if (response.ok) {
      for (const learn of pending) state[learn] = true; // 고친 요청이 성공했을 때만 익힌다
      return { response, params: current };
    }
    const fix = response.status === 400 ? rejectionFix(resource, current) : null;
    if (!fix) return { response, params: current };
    response.body?.cancel?.().catch(() => {});
    pending.push(fix.learn);
    current = fix.params;
  }
  // 세 번째 거절 뒤에는 더 고칠 것이 없다(rejectionFix 가 null). 여기는 닿지 않지만 빈손으로 끝나지 않게 둔다.
  return { response: new Response(null, { status: 400 }), params: current };
}

// 순서를 지키며 동시에 limit 개까지만 돌린다(초당 20건 상한 아래로).
export async function mapWithLimit(items, limit, run) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await run(items[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  return results;
}

// 시험 전용: 익힌 규칙을 지운다.
export function resetSearchLimitsForTest() {
  state.limits = false;
  state.plainNews = false;
}
