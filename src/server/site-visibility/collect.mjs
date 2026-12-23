// 한 곳의 구글 숫자 수집과 홈페이지 점검 결과 저장. 구글·점검 모듈은 인자로 받는다(시험은 가짜로).
// 원칙: 실패하면 쌓인 기록은 그대로 두고 상태만 적는다. 모르는 것(확정 전·확인 못 함)을 정상으로 적지 않는다.
// 한 홈페이지의 수집·점검은 한 번에 한 실행만 돈다(작업 표). 여러 표를 함께 바꾸는 저장은 DB 함수 하나로 한다(한 묶음).
// 구글이 보낸 글·주소·검색어는 서버 기록(console)에 남기지 않는다.
import { cleanWhere, storedCode } from "./check-catalog.mjs";
import { AI_FIRST_DAY } from "./google.mjs";
import { StoreError } from "./store.mjs";
import { CHECK_KEYS, addDays, daysBetween, isDay, kstDay } from "./summary.mjs";

const FIRST_DAYS = 90; // 처음 연결: '오늘 − 3일'에서 거슬러 90일치부터(비교에 56일이 필요하다)
const RECENT_DAYS = 7; // 그 뒤로는 지난 확정일에서 거슬러 7일째부터 다시 읽어 바꿔 끼운다(최근 7일 + 빠진 날)
const OLDEST_DAYS = 480; // 구글 보관 기간(16개월) 밖은 묻지 않는다
const ITEMS_EVERY_DAYS = 7;
const SETTLE_DAYS = 3; // 구글 숫자는 2~3일 뒤 확정된다
const ITEM_LIMITS = Object.freeze({ query: 100, page: 50, ai_page: 50 });
const PERIOD_DAYS = 28;
export const COLLECT_BUDGET_MS = 90_000; // 끝 시각을 받지 않았을 때 한 곳에 쓰는 시간
export const ITEMS_MIN_MS = 20_000; // 남은 시간이 이보다 적으면 목록은 시작하지 않는다(다음 날 다시)
// 작업 표를 쥐는 시간(초). 끝나면 바로 놓는다. 죽은 실행의 표는 이 시간이 지나면 다른 실행이 가져간다.
export const RUN_SECONDS = 120; // 수집(90초 + 여유 30초), 시간 예산을 받지 않은 점검
export const RUN_EXTRA_SECONDS = 30; // 시간 예산을 받았으면 그 예산 + 이만큼

// 구글 모듈의 오류 부호 → 표에 적는 부호. 문구는 summary.mjs 의 ERROR_REASONS.
const GOOGLE_ERROR_CODES = Object.freeze({
  not_configured: "google_unconfigured",
  auth_failed: "google_unconfigured",
  permission_denied: "google_permission_denied",
  not_found: "google_site_missing",
  quota: "google_no_response",
  timeout: "google_no_response",
  bad_response: "google_no_response",
  network: "google_no_response",
});

// 구글 쪽 실패가 아니면(우리 코드의 실수 등) null — 그런 오류는 삼키지 않고 그대로 던진다.
export function googleErrorCode(error) {
  const code = typeof error?.code === "string" ? error.code : "";
  return Object.hasOwn(GOOGLE_ERROR_CODES, code) ? GOOGLE_ERROR_CODES[code] : null;
}

const earlier = (a, b) => (a < b ? a : b);
const later = (a, b) => (a > b ? a : b);
const isCount = (value) => Number.isSafeInteger(value) && value >= 0;
const badReply = () => Object.assign(new Error("bad_response"), { code: "bad_response" });

// 날짜별 답을 저장할 줄로. 모양이 이상하면 통째로 버린다(일부만 믿지 않는다).
function dailyRows(reply, { scope, start, end }) {
  if (!Array.isArray(reply?.rows)) throw badReply();
  const days = new Set();
  const rows = [];
  for (const row of reply.rows) {
    const position = scope === "ai" ? null : row?.position ?? null; // AI 답에는 순위가 없다
    if (!isDay(row?.day) || days.has(row.day) || !isCount(row.impressions) || !isCount(row.clicks) || row.clicks > row.impressions
      || (position !== null && !(Number.isFinite(position) && position >= 0))) throw badReply();
    days.add(row.day);
    if (row.day < start || row.day > end) continue; // 물은 기간·확정일 밖의 줄은 저장하지 않는다
    rows.push({ day: row.day, impressions: row.impressions, clicks: row.clicks, position });
  }
  return rows.sort((a, b) => a.day.localeCompare(b.day));
}

function itemRows(list, { kind, start, end }) {
  if (!Array.isArray(list)) throw badReply();
  return list.slice(0, ITEM_LIMITS[kind]).map((item) => {
    const position = kind === "ai_page" ? null : item?.position ?? null;
    if (typeof item?.name !== "string" || !item.name || !isCount(item.impressions) || !isCount(item.clicks)
      || (position !== null && !Number.isFinite(position))) throw badReply();
    return { name: item.name.slice(0, 2048), impressions: item.impressions, clicks: item.clicks, position, range_start: start, range_end: end };
  });
}

/**
 * 화면 기간의 끝 날짜(제품 규칙). 구글 모듈의 답 { finalThrough, firstIncomplete, googleToday, unsure } 로 정한다.
 * - 구글이 "아직 집계 중"이라고 알린 첫날이 있으면 그 전날까지가 확정이다.
 * - 알림이 없으면 '마지막 확정 줄이 있는 날'과 '구글 오늘 − 3일' 중 늦은 날까지 확정이다(그 안쪽에 줄이 없는 날은 노출 0).
 * - 답의 앞뒤가 안 맞으면(unsure) 모른다 → null.
 * 노출이 며칠 없는 작은 사이트도 기간이 과거에 멈추지 않는다. 늦게 생긴 줄은 매일 최근 7일을 다시 읽을 때 들어온다.
 */
export function productFinalDay(reply) {
  if (!reply || reply.unsure === true) return null;
  if (isDay(reply.firstIncomplete)) return addDays(reply.firstIncomplete, -1);
  const lastRowDay = isDay(reply.finalThrough) ? reply.finalThrough : null;
  if (!isDay(reply.googleToday)) return lastRowDay; // 구글 오늘을 모르면 마지막 확정 줄까지만 믿는다
  const settled = addDays(reply.googleToday, -SETTLE_DAYS);
  return lastRowDay && lastRowDay > settled ? lastRowDay : settled;
}

// 작업 표를 쥐고 일을 한 뒤 놓는다(성공·실패·예외 모두). 못 쥐면 일을 시작하지 않는다 → null.
async function withRun(store, id, seconds, nowMs, work) {
  const token = await store.beginRun(id, seconds, nowMs);
  if (!token) return null;
  try {
    return await work(token);
  } finally {
    // 놓지 못해도 결과는 그대로 돌려준다. 표는 만료 시간이 지나면 풀린다.
    await store.endRun(id, token).catch(() => {});
  }
}

/**
 * 한 곳의 구글 숫자를 읽어 저장한다. 순서: 전체 날짜 숫자 → AI 날짜 숫자 → 상태 → 목록(주 1회).
 * 목록이 느리거나 실패해도 날짜 숫자와 상태는 이미 저장돼 있다.
 * 시작할 때 그 홈페이지의 작업 표를 쥔다(다른 수집·점검이 돌고 있으면 구글에 묻지 않고 busy). 날짜 숫자와 '어디까지 받았는지'
 * (final_through·data_from·ai_final_through·ai_seen·ai_collected_at)는 store.applyDaily 한 번이 함께 쓴다.
 *
 * @param {object} args
 * @param {number} args.nowMs '기록에 적는 지금'(시도한 시각·수집 시각). 시간 재기에는 쓰지 않는다.
 * @param {number} [args.deadlineMs] 끝 시각(clock 기준 절대 시각). 없으면 시작 + 90초. 구글 모듈에도 그대로 넘긴다.
 * @param {() => number} [args.clock] 시간을 재는 시계(기본 Date.now). 구글 모듈과 같은 시계여야 한다.
 * @returns {Promise<{ ok: boolean, newDays: number, code: string|null, aiFailed?: boolean, itemsFailed?: boolean, aiUnsure?: boolean, noFinal?: boolean }>}
 *   ok:false 의 code
 *   - paused · not_connected · deadline(시작할 시간이 없음) · busy(다른 실행이 수집·점검 중): 아무것도 적지 않는다
 *   - google_no_response · google_permission_denied · google_unconfigured · google_site_missing: 상태에 적는다(기록은 그대로)
 *   - internal: 전체 날짜 숫자 저장에 실패. 한 묶음이라 줄·확정일 모두 그대로다
 *   - changed: 도는 사이 홈페이지가 지워졌거나 연결한 구글 속성이 바뀌었거나 작업 표를 잃음. 결과를 버린다
 *   noFinal: 구글 답의 앞뒤가 안 맞아 확정일을 모름(오류 아님, 기록·상태 그대로)
 *   aiFailed: AI 날짜 조회(또는 저장) 실패 · aiUnsure: AI 답만 모름 → AI 는 다음에 빠진 날부터 다시
 *   itemsFailed: 목록 조회·저장이 하나라도 실패(남은 시간 20초 미만 포함) → 목록은 하나도 바꾸지 않고 다음 날 다시
 */
export async function collectProperty({ store, searchConsole, property, todayKst, nowMs, deadlineMs, clock = Date.now }) {
  const stopped = (code) => ({ ok: false, newDays: 0, code });
  if (property.paused === true) return stopped("paused");
  if (!property.google_site) return stopped("not_connected");
  const deadline = Number.isFinite(deadlineMs) ? deadlineMs : clock() + COLLECT_BUDGET_MS;
  const left = deadline - clock();
  if (left <= 0) return stopped("deadline");
  // 표는 끝 시각 + 여유까지 쥔다(기본 120초). 더 긴 끝 시각을 받았으면 그만큼 길게.
  const seconds = Math.max(RUN_SECONDS, Math.ceil(left / 1000) + RUN_EXTRA_SECONDS);
  const done = await withRun(store, property.id, seconds, nowMs, (token) => collectHeld({ store, searchConsole, id: property.id, token, todayKst, nowMs, deadline, clock }));
  return done ?? stopped("busy");
}

// 작업 표를 쥔 채로 도는 수집 본체.
async function collectHeld({ store, searchConsole, id, token, todayKst, nowMs, deadline, clock }) {
  const stopped = (code) => ({ ok: false, newDays: 0, code });
  const now = new Date(nowMs).toISOString();
  // 표를 쥔 뒤에 다시 읽는다. 이 실행은 여기서 읽은 값(연결한 구글 속성·어디까지 받았는지)으로 돈다 —
  // 부른 쪽이 목록을 읽은 뒤 다른 실행이 끝냈거나 사람이 바꾼 것이 있을 수 있다.
  const held = await store.getProperty(id);
  if (!held) return stopped("changed");
  if (held.paused === true) return stopped("paused");
  if (!held.google_site) return stopped("not_connected");
  const site = held.google_site;
  // 먼저 '시도함'을 적는다([다시 수집]은 60초 안이면 막는다).
  await store.updateProperty(id, { collect_tried_at: now });

  // 상태를 쓰기 전마다 그 홈페이지를 다시 읽는다. 지워졌거나 연결한 구글 속성이 바뀌었으면 이 실행의 결과를 버린다.
  const current = async () => {
    const row = await store.getProperty(id);
    return row && row.google_site === site ? row : null;
  };

  // 실패: 기록은 그대로, 상태만. 권한이 끊긴 것은 '권한 필요'로 돌린다. 처음 실패한 날은 이어지는 동안 유지한다.
  async function fail(code) {
    const row = await current();
    if (!row) return stopped("changed");
    await store.updateProperty(id, {
      state: code === "google_permission_denied" ? "perm" : "error",
      error_code: code,
      error_since: isDay(row.error_since) ? row.error_since : todayKst,
    });
    return stopped(code);
  }
  const failed = (error) => {
    const code = googleErrorCode(error);
    if (!code) throw error;
    return fail(code);
  };

  // 열쇠가 없는 서버: 구글에 묻지 않고 '구글 연결 설정 전'으로 적는다.
  if (searchConsole?.configured !== true) return fail("google_unconfigured");

  // 다시 읽는 범위: 지난 확정일에서 거슬러 7일째부터(새 확정일이 며칠 뒤여도 최근 7일이 빠지지 않는다). 처음이면 90일치.
  const previous = isDay(held.final_through) ? held.final_through : null;
  const oldest = addDays(todayKst, -OLDEST_DAYS);
  const firstStart = later(addDays(todayKst, -(SETTLE_DAYS + FIRST_DAYS - 1)), oldest);
  const start = previous ? later(addDays(previous, -(RECENT_DAYS - 1)), oldest) : firstStart;
  const end = todayKst; // 구글 모듈이 확정일까지만 묻는다

  // 다시 읽은 확정 구간 [from, to] 를 바꿔 끼우고 '어디까지 받았는지'를 함께 올린다(한 묶음).
  // saved: 저장함 · lost: 작업 표를 잃었거나 구글 속성이 바뀜(아무것도 안 바뀜) · failed: DB 오류(아무것도 안 바뀜)
  async function apply(scope, from, to, rows) {
    try {
      return (await store.applyDaily(id, token, site, scope, from, to, rows)) ? "saved" : "lost";
    } catch (error) {
      if (!(error instanceof StoreError)) throw error;
      return "failed";
    }
  }

  // 1) 전체 숫자. 화면 기간의 끝(final_through)은 전체 답으로 정한 제품 확정일이다.
  //    줄은 구글 모듈이 준 것(마지막 확정 줄까지)을 그대로 저장한다. 그 뒤 확정일까지는 줄이 없다(노출 0).
  let all;
  let through; // 이번 답이 확정이라고 한 날. 여기까지만 저장한다.
  try {
    const reply = await searchConsole.queryDaily({ site, start, end, scope: "all", deadlineMs: deadline });
    through = productFinalDay(reply);
    // 확정일을 모름(오류 아님): 기록과 상태는 그대로 둔다. 수집 성공 시각도 올리지 않는다.
    if (!through) return { ok: true, newDays: 0, code: null, noFinal: true };
    through = earlier(through, end);
    all = dailyRows(reply, { scope: "all", start, end: through });
  } catch (error) {
    return failed(error);
  }
  // 확정일이 다시 읽는 범위보다 앞이면(구글이 물러섬) 바꿔 끼울 구간이 없다.
  if (through >= start) {
    const result = await apply("all", start, through, all);
    if (result === "lost") return stopped("changed");
    if (result === "failed") return stopped("internal");
  }

  // 2) AI 숫자. 따로 부르고 실패도 따로 다룬다(전체는 저장했고 AI 는 다음에 다시).
  //    AI 를 어디까지 받았는지(ai_final_through)는 조회가 성공하고 모름이 아닐 때만 오른다 — 못 받은 날을 0으로 세지 않는다.
  //    시작일: 받은 적이 없으면 첫 수집과 같은 범위, 있으면 그날에서 거슬러 7일째와 전체 시작일 중 이른 날.
  const aiKnown = isDay(held.ai_final_through) ? held.ai_final_through : null;
  const aiStart = later(aiKnown ? earlier(addDays(aiKnown, -(RECENT_DAYS - 1)), start) : firstStart, later(AI_FIRST_DAY, oldest));
  let aiFailed = false;
  let aiUnsure = false;
  if (aiStart <= through) {
    let ai = null;
    let aiThrough = null;
    try {
      const reply = await searchConsole.queryDaily({ site, start: aiStart, end, scope: "ai", deadlineMs: deadline });
      const confirmed = productFinalDay(reply);
      if (!confirmed) {
        aiUnsure = true;
      } else {
        aiThrough = earlier(confirmed, through); // 전체 확정일을 넘지 않는다
        ai = dailyRows(reply, { scope: "ai", start: aiStart, end: aiThrough });
      }
    } catch (error) {
      if (!googleErrorCode(error)) throw error;
      aiFailed = true;
    }
    if (ai && aiThrough >= aiStart) {
      const result = await apply("ai", aiStart, aiThrough, ai);
      if (result === "lost") return stopped("changed");
      if (result === "failed") aiFailed = true; // AI 줄은 그대로다. 다음에 빠진 날부터 다시 받는다.
    }
  }

  // 3) 상태. 확정일·자료 첫 날·AI 를 받은 곳은 위의 묶음 저장이 이미 적었다.
  const latest = await current();
  if (!latest) return stopped("changed");
  await store.updateProperty(id, { state: "ok", error_code: null, error_since: null, collected_at: now });
  const firstDay = all[0]?.day ?? null;
  const final = previous && previous > through ? previous : through;
  const newDays = previous ? daysBetween(previous, final) : firstDay ? daysBetween(firstDay, final) + 1 : 0;

  // 4) 주 1회: 최근 28일 전체의 검색어·쪽·AI 쪽을 통째로 바꾼다. 세 조회를 먼저 다 받은 뒤 한 번에 저장한다 —
  //    하나라도 조회에 실패하면 아무것도 바꾸지 않는다.
  //    AI 쪽 목록은 AI 숫자를 이번 확정일까지 받았을 때만 받는다. AI 가 뒤처진 날은 검색어·쪽만 바꾸고
  //    받은 시각(items_at)을 올리지 않는다(다음 날 셋을 다시 받는다).
  const itemsAt = Date.parse(String(held.items_at ?? ""));
  const itemsDue = !Number.isFinite(itemsAt) || daysBetween(kstDay(itemsAt), todayKst) >= ITEMS_EVERY_DAYS;
  let itemsFailed = false;
  if (itemsDue) {
    if (deadline - clock() < ITEMS_MIN_MS) {
      itemsFailed = true;
    } else {
      const aiCovered = isDay(latest.ai_final_through) && latest.ai_final_through >= final;
      const range = { start: addDays(final, -(PERIOD_DAYS - 1)), end: final };
      const lists = {};
      try {
        for (const kind of aiCovered ? ["query", "page", "ai_page"] : ["query", "page"]) {
          const asked = kind === "ai_page" ? { start: later(range.start, AI_FIRST_DAY), end: final } : range;
          // eslint-disable-next-line no-await-in-loop
          const list = asked.start > asked.end ? [] : await searchConsole.queryItems({ site, ...asked, kind, limit: ITEM_LIMITS[kind], deadlineMs: deadline });
          lists[kind] = itemRows(list, { kind, ...asked });
        }
        // 목록을 받는 사이(길면 수십 초) 다른 속성으로 연결됐으면 옛 속성의 목록을 저장하지 않는다.
        // 저장이 거절되면(작업 표를 잃음) 목록은 그대로다.
        if (!(await current()) || !(await store.applyItems(id, token, site, lists, aiCovered))) itemsFailed = true;
      } catch (error) {
        if (!googleErrorCode(error) && !(error instanceof StoreError)) throw error;
        itemsFailed = true;
      }
    }
  }
  return { ok: true, newDays, code: null, aiFailed, itemsFailed, ...(aiUnsure ? { aiUnsure: true } : {}) };
}

function hostOf(site) {
  try {
    return new URL(`https://${String(site ?? "")}`).hostname;
  } catch {
    return "";
  }
}

const baseCode = (code) => String(code ?? "").split(":", 1)[0];

/**
 * 홈페이지 점검을 돌려 결과 7줄을 저장한다. 처음 발견일·제외 표시·예정일은 유지한다.
 * 같은 부호의 '고칠 것'이 이어지면 처음 발견일을 두고, 부호가 바뀌면 오늘부터. '확인 못 함'은 '고칠 것'을 덮어쓰지 않는다.
 * options 는 점검 모듈에 그대로 넘긴다(예: 시간 예산 budgetMs). 주소(host)는 등록된 것만 쓴다.
 * 시작할 때 그 홈페이지의 작업 표를 쥔다(예산 + 30초, 예산이 없으면 120초). 결과 줄과 점검한 시각은 store.applyChecks 한 번이 함께 쓴다.
 * @returns {Promise<{ ok: boolean, first?: boolean, changed: number, code?: string }>}
 *   ok:false 의 code: paused · busy(다른 수집·점검이 도는 중 — 홈페이지에 접속하지 않는다): 아무것도 적지 않는다
 *     · check_failed(점검이 죽었거나 내부 오류를 알림) · bad_result(7항목이 다 오지 않음)
 *     · changed(도는 사이 홈페이지가 지워졌거나 주소가 바뀌었거나 작업 표를 잃음). 이때는 시도한 시각(check_tried_at)만 남고 점검한 시각과 지난 판정은 그대로다.
 */
export async function runHomepageCheck({ store, checkHomepage, property, todayKst, nowMs, options = {} }) {
  const stopped = (code) => ({ ok: false, changed: 0, code });
  if (property.paused === true) return stopped("paused");
  const budgetMs = Number(options?.budgetMs);
  const seconds = budgetMs > 0 ? Math.ceil(budgetMs / 1000) + RUN_EXTRA_SECONDS : RUN_SECONDS;
  const done = await withRun(store, property.id, seconds, nowMs, (token) => checkHeld({ store, checkHomepage, id: property.id, token, todayKst, nowMs, options }));
  return done ?? stopped("busy");
}

// 작업 표를 쥔 채로 도는 점검 본체.
async function checkHeld({ store, checkHomepage, id, token, todayKst, nowMs, options }) {
  const stopped = (code) => ({ ok: false, changed: 0, code });
  // 표를 쥔 뒤에 다시 읽는다. 이 실행은 여기서 읽은 주소로 점검한다.
  const held = await store.getProperty(id);
  if (!held) return stopped("changed");
  if (held.paused === true) return stopped("paused");
  const siteHost = held.site_host;
  // 먼저 '시도함'을 적는다: 점검이 중간에 끊겨도 바로 다시 접속하지 않는다([다시 점검]은 60초 안이면 막는다).
  await store.updateProperty(id, { check_tried_at: new Date(nowMs).toISOString() });
  let result;
  try {
    result = await checkHomepage({ ...options, host: hostOf(siteHost) });
  } catch {
    return stopped("check_failed");
  }
  // 점검 모듈이 내부 오류를 알리며 돌려준 결과는 저장하지 않는다(어제의 판정을 전부 '확인 못 함'으로 덮지 않는다).
  if (result?.error) return stopped("check_failed");
  const findings = new Map();
  for (const finding of Array.isArray(result?.findings) ? result.findings : []) {
    if (CHECK_KEYS.includes(finding?.key) && ["bad", "unknown", "ok"].includes(finding.status)) findings.set(finding.key, finding);
  }
  // 일곱 항목이 모두 와야 믿는다. 빠진 항목을 정상으로 채우지 않는다.
  if (findings.size !== CHECK_KEYS.length) return stopped("bad_result");

  // 지금 저장돼 있는 줄로 판단한다(점검을 시작하기 전에 읽은 값이 아니다). 표를 쥐고 있어 그 사이 다른 점검이 바꾸지 못한다.
  const before = new Map(((await store.loadSiteRows([id]))[id]?.checks ?? []).map((row) => [row.item_key, row]));
  let changed = 0;
  const rows = [];
  for (const key of CHECK_KEYS) {
    const finding = findings.get(key);
    const old = before.get(key);
    // '확인 못 함'은 '고칠 것'을 덮어쓰지 않는다: 오늘은 확인하지 못했을 뿐, 어제의 문제가 사라진 것이 아니다.
    // 그 줄은 보내지 않는다(상태·부호·위치·개수·처음 발견일·마지막 확인일 모두 그대로). DB 함수도 같은 규칙으로 막는다.
    if (finding.status === "unknown" && old?.status === "bad") continue;
    const code = String(storedCode(finding) || "").slice(0, 60);
    // 같은 문제가 이어지는가: 상태와 부호(이유 앞까지)가 같다. 정상은 부호와 상관없이 정상이다.
    const same = Boolean(old) && old.status === finding.status && (finding.status === "ok" || baseCode(old.code) === baseCode(code));
    if (!same) changed += 1;
    // 제외 표시와 예정일(plan_date) 칸은 보내지 않는다 = 어떤 경우에도 그대로 남는다.
    rows.push({
      item_key: key,
      status: finding.status,
      code,
      where_label: finding.status === "ok" ? "" : cleanWhere(finding.where),
      count: isCount(finding.count) ? finding.count : null,
      first_seen: same && isDay(old.first_seen) ? old.first_seen : todayKst,
      last_seen: todayKst,
    });
  }
  // 줄 저장과 점검한 시각을 한 묶음으로. 도는 사이 주소가 바뀌었거나(옛 주소의 판정이 새 주소에 남지 않게) 표를 잃었으면 버린다.
  if (!(await store.applyChecks(id, token, siteHost, rows))) return stopped("changed");
  return { ok: true, first: before.size === 0, changed };
}
