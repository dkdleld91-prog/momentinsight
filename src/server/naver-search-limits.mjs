// NAVER API HUB 검색 API 제공 한도 변경 대응 — 네이버 클라우드 공지 2366(2026-12-24 게시, 2027-01-25 적용).
//
// 바뀌는 것: display 최대 20 · start 최대 181 · total 이 200 을 넘으면 200 으로만 옴 · sort=date 없음 ·
// 뉴스 eBool 질의 없음 · Application 하루 5,000건 · 초당 20건. 상한을 넘긴 요청은 오류로 돌아온다.
//
// 적용일 0시(한국 시간) 전에는 지금 요청 그대로 보낸다(뉴스를 미리 줄이지 않는다). 그 전이라도 네이버가 400 으로
// 거절하고, 새 규칙으로 고쳐 보낸 요청이 성공하면 이 서버는 그때부터 새 규칙을 쓴다. 고쳐도 안 되면 아무것도 바꾸지 않는다
// (사용자가 넣은 이상한 키워드 하나 때문에 뉴스 전체가 줄지 않게).
// 뉴스 따옴표 검색(eBool 로 추정)도 같다: 거절되고, 따옴표를 뺀 요청이 성공할 때만 따옴표를 뺀다.
// 요청 횟수는 늘리지 않는다. 거절을 받은 요청만 고쳐서 다시 보낸다.
// 새 규칙이 켜진 뒤에는 이 서버에서 검색 API 를 1초에 10건까지만 보낸다(네이버 상한 초당 20건의 절반 — 서버가 여럿일 수 있다).
import { naverSearchRequest } from "./naver-api-hub.mjs";

export const HUB_SEARCH_LIMITS_FROM_MS = Date.parse("2027-01-25T00:00:00+09:00");
export const HUB_SEARCH_DISPLAY_MAX = 20;
export const HUB_SEARCH_START_MAX = 181;
export const HUB_SEARCH_TOTAL_CAP = 200;

export const HUB_SEARCH_PER_SECOND = 10;

const state = { limits: false, plainNews: false };
const recentStarts = [];

export function searchLimitsActive(nowMs = Date.now()) {
  return state.limits || nowMs >= HUB_SEARCH_LIMITS_FROM_MS;
}

export function plainNewsActive() {
  return state.plainNews;
}

export function plainNewsQuery(query) {
  return String(query || "").replace(/"/g, " ").replace(/\s+/g, " ").trim();
}

// 새 규칙에서 total 이 정확히 200 이면 실제로는 더 많을 수 있다(200 을 넘으면 200 으로 온다). 화면은 "200건 이상"으로 적는다.
// 200 보다 큰 값은 상한에 걸리지 않은 실제 값이므로 그대로 둔다.
export function searchTotalCapped(total, nowMs = Date.now()) {
  return searchLimitsActive(nowMs) && Number(total) === HUB_SEARCH_TOTAL_CAP;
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

// 400 거절 뒤 고쳐 볼 값. 고칠 것이 없으면 null. 다른 요청이 이미 규칙을 익혔어도, 이 요청이 옛 값으로 나갔다면 고쳐 본다.
function rejectionFix(resource, params) {
  const limited = limitedParams(params);
  if (!sameParams(limited, params)) return { params: limited, learn: "limits" };
  const query = params.get("query") || "";
  if (resource === "news" && query.includes('"')) {
    const plain = new URLSearchParams(params);
    plain.set("query", plainNewsQuery(query));
    return { params: plain, learn: "plainNews" };
  }
  return null;
}

function abortError(signal) {
  return signal?.reason instanceof Error ? signal.reason : Object.assign(new Error("aborted"), { name: "AbortError" });
}

// 한 서버 기준 1초에 HUB_SEARCH_PER_SECOND 건까지만 보낸다. 새 규칙이 켜지기 전에는 기다리지 않는다(지금 동작 그대로).
async function paceHubSearch(nowMs, signal) {
  for (;;) {
    if (signal?.aborted) throw abortError(signal);
    const now = Date.now();
    while (recentStarts.length && now - recentStarts[0] >= 1000) recentStarts.shift();
    if (recentStarts.length < HUB_SEARCH_PER_SECOND) {
      recentStarts.push(now);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000 - (now - recentStarts[0]) + 1));
  }
}

// 고친 요청의 성공은 본문이 검색 결과 모양(items 배열, 오류 코드 없음)일 때만 믿는다.
async function readableJson(response) {
  try {
    const payload = await response.clone().json();
    return Boolean(payload && Array.isArray(payload.items) && !payload.errorCode);
  } catch {
    return false;
  }
}

// 검색 API 한 번 묻기. 돌려주는 값: { response, params } — params 는 실제로 성공(또는 마지막으로) 보낸 요청값.
export async function fetchHubSearch(config, resource, params, { fetchImpl = globalThis.fetch, signal, nowMs = Date.now() } = {}) {
  let current = searchParamsFor(resource, params, nowMs);
  let lastFix = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    // 새 규칙 전에는 기다리는 단계를 아예 거치지 않는다(지금과 같은 순간에 보낸다).
    if (searchLimitsActive(nowMs)) {
      await paceHubSearch(nowMs, signal);
      current = searchParamsFor(resource, current, nowMs); // 기다리는 사이 다른 요청이 익힌 규칙도 따른다
    }
    if (signal?.aborted) throw abortError(signal); // 기다리는 사이 끊긴 요청은 보내지 않는다
    const request = naverSearchRequest(config, resource, current);
    const response = await fetchImpl(request.url, { headers: request.headers, signal });
    if (response.ok) {
      // 고친 요청이 성공했을 때, 마지막에 고친 것 하나만 익힌다(앞서 고쳤는데도 거절된 것은 원인이 아닐 수 있다).
      // 둘 다 필요했다면 다음 요청이 한 번 더 거절되고 나머지를 익힌다. 적용일이 지나면 날짜로 켜진다.
      if (lastFix && await readableJson(response)) state[lastFix] = true;
      return { response, params: current };
    }
    const fix = response.status === 400 ? rejectionFix(resource, current) : null;
    if (!fix) return { response, params: current };
    response.body?.cancel?.().catch(() => {});
    lastFix = fix.learn;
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

// 시험 전용: 익힌 규칙과 보낸 시각 기록을 지운다.
export function resetSearchLimitsForTest() {
  state.limits = false;
  state.plainNews = false;
  recentStarts.length = 0;
}
