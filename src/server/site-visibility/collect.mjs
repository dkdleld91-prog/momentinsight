// 한 곳의 구글 숫자 수집과 홈페이지 점검 결과 저장. 구글·점검 모듈은 인자로 받는다(시험은 가짜로).
// 원칙: 실패하면 쌓인 기록은 그대로 두고 상태만 적는다. 모르는 것(확정 전·확인 못 함)을 정상으로 적지 않는다.
// 구글이 보낸 글·주소·검색어는 서버 기록(console)에 남기지 않는다.
import { cleanWhere, storedCode } from "./check-catalog.mjs";
import { AI_FIRST_DAY } from "./google.mjs";
import { CHECK_KEYS, addDays, daysBetween, isDay, kstDay } from "./summary.mjs";

const FIRST_DAYS = 90; // 처음 연결: '오늘 − 3일'까지 90일치(비교에 56일이 필요하다)
const RECENT_DAYS = 7; // 그 뒤로는 최근 7일 + 빠진 날을 다시 읽어 덮어쓴다
const OLDEST_DAYS = 480; // 구글 보관 기간(16개월) 밖은 묻지 않는다
const ITEMS_EVERY_DAYS = 7;
const SETTLE_DAYS = 3; // 구글 숫자는 2~3일 뒤 확정된다
const ITEM_LIMITS = Object.freeze({ query: 100, page: 50, ai_page: 50 });
const PERIOD_DAYS = 28;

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
function dailyRows(reply, { propertyId, scope, start, end, fetchedAt }) {
  if (!Array.isArray(reply?.rows)) throw badReply();
  const days = new Set();
  const rows = [];
  for (const row of reply.rows) {
    const position = scope === "ai" ? null : row?.position ?? null; // AI 답에는 순위가 없다
    if (!isDay(row?.day) || days.has(row.day) || !isCount(row.impressions) || !isCount(row.clicks) || row.clicks > row.impressions
      || (position !== null && !(Number.isFinite(position) && position >= 0))) throw badReply();
    days.add(row.day);
    if (row.day < start || row.day > end) continue; // 물은 기간·확정일 밖의 줄은 저장하지 않는다
    rows.push({ property_id: propertyId, day: row.day, scope, impressions: row.impressions, clicks: row.clicks, position, fetched_at: fetchedAt });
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

/**
 * 한 곳의 구글 숫자를 읽어 저장한다.
 * @returns {{ ok: boolean, newDays: number, code: string|null, aiFailed?: boolean, itemsFailed?: boolean, aiUnsure?: boolean, noFinal?: boolean }}
 *   ok:false 의 code: paused · not_connected · google_no_response · google_permission_denied · google_unconfigured · google_site_missing
 *   noFinal: 구글 답의 앞뒤가 안 맞아 확정일을 모름(오류 아님, 기록·상태 그대로) · aiUnsure: AI 답만 그런 경우(AI 는 다음에 다시)
 */
export async function collectProperty({ store, searchConsole, property, todayKst, nowMs }) {
  if (property.paused === true) return { ok: false, newDays: 0, code: "paused" };
  if (!property.google_site) return { ok: false, newDays: 0, code: "not_connected" };
  const site = property.google_site;
  const now = new Date(nowMs).toISOString();
  const previous = isDay(property.final_through) ? property.final_through : null;
  const expected = addDays(todayKst, -3);
  const start = later(
    previous ? earlier(addDays(expected, -(RECENT_DAYS - 1)), addDays(previous, 1)) : addDays(expected, -(FIRST_DAYS - 1)),
    addDays(todayKst, -OLDEST_DAYS),
  );
  const end = todayKst; // 구글 모듈이 확정일까지만 묻는다

  // 실패: 기록은 그대로, 상태만. 권한이 끊긴 것은 '권한 필요'로 돌린다. 처음 실패한 날은 이어지는 동안 유지한다.
  async function fail(error) {
    const code = googleErrorCode(error);
    if (!code) throw error;
    await store.updateProperty(property.id, {
      state: code === "google_permission_denied" ? "perm" : "error",
      error_code: code,
      error_since: isDay(property.error_since) ? property.error_since : todayKst,
      collect_tried_at: now,
    });
    return { ok: false, newDays: 0, code };
  }

  // 1) 전체 숫자. 화면 기간의 끝(final_through)은 전체 답으로 정한 제품 확정일이다.
  //    줄은 구글 모듈이 준 것(마지막 확정 줄까지)을 그대로 저장한다. 그 뒤 확정일까지는 줄이 없다(노출 0).
  let all;
  let final; // 저장할 확정일(뒤로 가지 않는다)
  let through; // 이번 답이 확정이라고 한 날. 줄은 여기까지만 저장한다.
  try {
    const reply = await searchConsole.queryDaily({ site, start, end, scope: "all" });
    through = productFinalDay(reply);
    if (!through) {
      // 확정일을 모름(오류 아님): 기록과 상태는 그대로 둔다. 수집 성공 시각도 올리지 않는다.
      await store.updateProperty(property.id, { collect_tried_at: now });
      return { ok: true, newDays: 0, code: null, noFinal: true };
    }
    through = earlier(through, end);
    final = previous && through < previous ? previous : through;
    all = dailyRows(reply, { propertyId: property.id, scope: "all", start, end: through, fetchedAt: now });
  } catch (error) {
    return fail(error);
  }

  // 2) AI 숫자. 따로 부르고 실패도 따로 다룬다(전체는 저장하고 AI 는 다음에 다시).
  //    AI 조회가 성공하면 줄이 0개여도 받은 것이다(ai_collected_at) — '구글에 자료가 없음'과 '아직 받지 못함'을 가른다.
  let ai = [];
  let aiFailed = false;
  let aiUnsure = false;
  let aiCollected = false;
  const aiStart = later(start, AI_FIRST_DAY);
  if (aiStart <= through) {
    try {
      const reply = await searchConsole.queryDaily({ site, start: aiStart, end, scope: "ai" });
      if (reply?.unsure === true) {
        aiUnsure = true;
      } else {
        ai = dailyRows(reply, { propertyId: property.id, scope: "ai", start: aiStart, end: through, fetchedAt: now });
        aiCollected = true;
      }
    } catch (error) {
      if (!googleErrorCode(error)) throw error;
      aiFailed = true;
    }
  }

  // 3) 주 1회: 최근 28일 전체의 검색어·쪽·AI 쪽을 통째로 바꾼다.
  const itemsAt = Date.parse(String(property.items_at ?? ""));
  const itemsDue = !Number.isFinite(itemsAt) || daysBetween(kstDay(itemsAt), todayKst) >= ITEMS_EVERY_DAYS;
  const items = {};
  let itemsFailed = false;
  if (itemsDue) {
    const range = { start: addDays(final, -(PERIOD_DAYS - 1)), end: final };
    try {
      for (const kind of ["query", "page"]) {
        // eslint-disable-next-line no-await-in-loop
        items[kind] = itemRows(await searchConsole.queryItems({ site, ...range, kind, limit: ITEM_LIMITS[kind] }), { kind, ...range });
      }
    } catch (error) {
      if (!googleErrorCode(error)) throw error;
      itemsFailed = true;
    }
    if (!aiFailed) {
      const aiRange = { start: later(range.start, AI_FIRST_DAY), end: final };
      try {
        items.ai_page = aiRange.start > final ? []
          : itemRows(await searchConsole.queryItems({ site, ...aiRange, kind: "ai_page", limit: ITEM_LIMITS.ai_page }), { kind: "ai_page", ...aiRange });
      } catch (error) {
        if (!googleErrorCode(error)) throw error;
        aiFailed = true;
      }
    }
  }

  // 4) 저장. 같은 날은 덮어쓴다(줄이 늘지 않는다).
  await store.upsertDaily([...all, ...ai]);
  if (!itemsFailed) {
    for (const [kind, rows] of Object.entries(items)) {
      // eslint-disable-next-line no-await-in-loop
      await store.replaceItems(property.id, kind, rows);
    }
  }
  const firstDay = all[0]?.day ?? null;
  const knownFrom = isDay(property.data_from) ? property.data_from : null;
  await store.updateProperty(property.id, {
    state: "ok",
    error_code: null,
    error_since: null,
    final_through: final,
    data_from: knownFrom && firstDay ? earlier(knownFrom, firstDay) : knownFrom ?? firstDay,
    collected_at: now,
    collect_tried_at: now,
    ai_seen: property.ai_seen === true || ai.length > 0,
    ...(aiCollected ? { ai_collected_at: now } : {}),
    ...(itemsDue && !itemsFailed && !aiFailed ? { items_at: now } : {}), // 하나라도 못 받았으면 내일 다시 받는다
  });
  const newDays = previous ? daysBetween(previous, final) : firstDay ? daysBetween(firstDay, final) + 1 : 0;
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
 * options 는 점검 모듈에 그대로 넘긴다(예: 정기 실행의 시간 예산 budgetMs). 주소(host)는 등록된 것만 쓴다.
 * @returns {{ ok: boolean, first?: boolean, changed: number, code?: string }}
 *   ok:false 의 code: paused · check_failed(점검이 죽음) · bad_result(7항목이 다 오지 않음). 이때는 아무것도 저장하지 않는다.
 */
export async function runHomepageCheck({ store, checkHomepage, property, todayKst, nowMs, options = {} }) {
  if (property.paused === true) return { ok: false, changed: 0, code: "paused" };
  let result;
  try {
    result = await checkHomepage({ ...options, host: hostOf(property.site_host) });
  } catch {
    return { ok: false, changed: 0, code: "check_failed" };
  }
  const findings = new Map();
  for (const finding of Array.isArray(result?.findings) ? result.findings : []) {
    if (CHECK_KEYS.includes(finding?.key) && ["bad", "unknown", "ok"].includes(finding.status)) findings.set(finding.key, finding);
  }
  // 일곱 항목이 모두 와야 믿는다. 빠진 항목을 정상으로 채우지 않는다.
  if (findings.size !== CHECK_KEYS.length) return { ok: false, changed: 0, code: "bad_result" };

  const before = new Map(((await store.loadSiteRows([property.id]))[property.id]?.checks ?? []).map((row) => [row.item_key, row]));
  let changed = 0;
  const rows = [];
  for (const key of CHECK_KEYS) {
    const finding = findings.get(key);
    const old = before.get(key);
    // '확인 못 함'은 '고칠 것'을 덮어쓰지 않는다: 오늘은 확인하지 못했을 뿐, 어제의 문제가 사라진 것이 아니다.
    // 그 줄은 손대지 않는다(상태·부호·위치·개수·처음 발견일·마지막 확인일 모두 그대로).
    if (finding.status === "unknown" && old?.status === "bad") continue;
    const code = String(storedCode(finding) || "").slice(0, 60);
    // 같은 문제가 이어지는가: 상태와 부호(이유 앞까지)가 같다. 정상은 부호와 상관없이 정상이다.
    const same = Boolean(old) && old.status === finding.status && (finding.status === "ok" || baseCode(old.code) === baseCode(code));
    if (!same) changed += 1;
    // 제외 표시와 예정일(plan_date) 칸은 보내지 않는다 = 어떤 경우에도 그대로 남는다.
    rows.push({
      property_id: property.id,
      item_key: key,
      status: finding.status,
      code,
      where_label: finding.status === "ok" ? "" : cleanWhere(finding.where),
      count: isCount(finding.count) ? finding.count : null,
      first_seen: same && isDay(old.first_seen) ? old.first_seen : todayKst,
      last_seen: todayKst,
    });
  }
  await store.upsertChecks(rows);
  await store.updateProperty(property.id, { checked_at: new Date(nowMs).toISOString() });
  return { ok: true, first: before.size === 0, changed };
}
