// '검색·AI 노출' 매일 수집(대표 승인 2026-12-23). 연결된 홈페이지마다 하루 한 번 구글 검색 숫자를 받고,
// 등록된 홈페이지마다 하루 한 번 점검한다. 같은 날 다시 불려도 이미 시도한 곳은 건너뛴다(구글·홈페이지에 다시 묻지 않는다).
// 호출: GitHub Actions(.github/workflows/site-visibility-cron.yml) → POST /api/site-visibility-cron (Authorization: Bearer 크론 비밀키).
// 한 번에 약 4분 반까지만 일하고(함수 제한 300초), 못 한 곳 수를 remaining 으로 알려 준다 — 부르는 쪽이 잠시 뒤 다시 부른다.
// 못 한 곳 = 시간이 모자라 시작 못 한 곳 + 다른 실행(손으로 누른 수집·점검)이 돌고 있던 곳 + 시작도 못 한 곳.
// 응답과 기록에는 건수와 고정 코드만 남긴다. 홈페이지 주소·검색어·광고주 이름·구글이 준 글은 남기지 않는다(공개 저장소의 실행 기록).
import { withSupabase } from "@supabase/server";
import { cronAuthorized } from "../cron-auth.mjs";
import { corsHeaders, protectedJson } from "../security.mjs";
import { checkHomepage as defaultCheckHomepage } from "../site-visibility/check.mjs";
import { collectProperty, runHomepageCheck } from "../site-visibility/collect.mjs";
import { createSearchConsole } from "../site-visibility/google.mjs";
import { createSupabaseStore, isSetupMissing } from "../site-visibility/store.mjs";
import { kstDay } from "../site-visibility/summary.mjs";

export const SITE_VISIBILITY_CRON_PATH = "/api/site-visibility-cron";
// 함수 제한(300초)·부르는 쪽 제한(290초)보다 넉넉히 앞에서 새 일을 시작하지 않는다.
// 마지막에 시작한 한 곳이 끝날 시간(수집 90초·점검 75초)을 남긴다: 180 + 90 = 270초.
export const SITE_VISIBILITY_CRON_BUDGET_MS = 180_000;
// 한 곳의 구글 수집에 쓰는 시간 상한. 넘으면 목록(많이 나온 검색어·쪽)은 다음 날로 미룬다 — 날짜 숫자는 먼저 저장된다.
export const SITE_VISIBILITY_COLLECT_BUDGET_MS = 90_000;
// 점검 한 곳에 쓰는 시간 상한. 넘으면 못 읽은 쪽은 '확인 못 함'으로 남고 다음 날 다시 본다.
export const SITE_VISIBILITY_CHECK_BUDGET_MS = 75_000;

function json(request, body, status = 200) {
  return protectedJson(request, body, status, { methods: "GET, POST, OPTIONS", headers: "authorization, content-type" });
}

const triedToday = (value, todayKst) => {
  const ms = Date.parse(String(value || ""));
  return Number.isFinite(ms) && kstDay(ms) === todayKst;
};
const oldestFirst = (key) => (a, b) => String(a[key] || "").localeCompare(String(b[key] || ""));

// 고정 코드만 센다. 모르는 값은 'other' 로 묶는다(바깥 글이 응답에 섞이지 않게).
const KNOWN_CODES = new Set([
  "google_no_response", "google_unconfigured", "google_site_missing", "google_permission_denied",
  "check_failed", "internal",
  // changed: 도는 사이 그 홈페이지가 지워졌거나 주소·구글 속성이 바뀌어 결과를 버림. deadline: 시작할 시간이 없었음.
  "changed", "deadline",
  // busy: 같은 곳을 다른 실행(손으로 누른 수집·점검)이 돌고 있어 이번에는 하지 않음.
  "busy",
]);
function count(codes, code) {
  const key = KNOWN_CODES.has(code) ? code : "other";
  codes[key] = (codes[key] || 0) + 1;
}

export async function runSiteVisibilityCron({
  store,
  searchConsole,
  checkHomepage,
  nowMs = Date.now(),
  clock = () => Date.now(),
  budgetMs = SITE_VISIBILITY_CRON_BUDGET_MS,
}) {
  const startedAt = clock();
  const todayKst = kstDay(nowMs);
  const nowIso = new Date(nowMs).toISOString();
  const overBudget = () => clock() - startedAt >= budgetMs;
  // 곳마다 '지금'은 시작 시각 + 흐른 시간이다(시도 시각이 크론 시작 시각으로 뭉치지 않게). 날짜(오늘)는 시작할 때 정한 그대로 쓴다.
  const currentMs = () => nowMs + Math.max(0, clock() - startedAt);
  const summary = {
    ok: true,
    ready: true,
    checkedAt: nowIso,
    configured: searchConsole?.configured === true,
    sites: 0,
    collected: 0,
    noNew: 0,
    failed: 0,
    // 날짜 숫자는 받았지만 일부가 빠진 곳 수: AI 숫자 / 목록 / 구글 답이 엇갈려 확정일을 못 정함.
    aiFailed: 0,
    itemsFailed: 0,
    unsure: 0,
    checks: 0,
    checkFailed: 0,
    // 다른 실행이 돌고 있어 이번에 못 한 곳 / 시작도 못 한 곳(DB 응답 없음 등). 둘 다 '남은 곳'에 넣어 부르는 쪽이 잠시 뒤 다시 부른다.
    busy: 0,
    notStarted: 0,
    // 고르는 사이 손으로 누른 실행이 먼저 끝낸 곳(오늘 이미 했으므로 다시 묻지 않음).
    skipped: 0,
    remaining: 0,
    codes: {},
  };

  let properties;
  try {
    properties = await store.listProperties();
  } catch (error) {
    // 표가 아직 없다(대표 SQL 실행 전). 실패가 아니라 '준비 전'으로 답한다 — 매일 실패 메일이 가지 않게.
    if (isSetupMissing(error)) return { ...summary, ready: false };
    throw error;
  }
  const active = properties.filter((property) => property.paused !== true);
  summary.sites = active.length;
  // 수집: 구글에 연결된 곳만. 오늘 이미 시도한 곳은 건너뛴다. 오래 못 본 곳부터.
  const collectDueOf = (rows) => rows
    .filter((property) => property.paused !== true && property.google_site && !triedToday(property.collect_tried_at, todayKst));
  // 점검: 구글 연결과 상관없이 등록된 곳 모두. 오늘 이미 시도한 곳은 건너뛴다.
  const checkDueOf = (rows) => rows
    .filter((property) => property.paused !== true && !triedToday(property.check_tried_at, todayKst) && !triedToday(property.checked_at, todayKst));
  const collectDue = collectDueOf(active).sort(oldestFirst("collect_tried_at"));
  const checkDue = checkDueOf(active).sort(oldestFirst("checked_at"));

  // 다시 불러야 하는 곳 수(시간이 모자라 시작 못 함 + 다른 실행이 도는 중 + 시작도 못 함).
  let again = 0;
  let collectLeft = collectDue.length;
  for (const property of collectDue) {
    if (overBudget()) break;
    collectLeft -= 1;
    try {
      const result = await collectProperty({
        store, searchConsole, property, todayKst, nowMs: currentMs(), onlyIfDue: true,
        deadlineMs: Date.now() + SITE_VISIBILITY_COLLECT_BUDGET_MS,
      });
      if (result?.skipped) summary.skipped += 1;
      else if (result?.code === "busy") {
        // 시도 시각이 적히지 않았으므로 다음 부름에서 다시 고른다.
        summary.busy += 1;
        again += 1;
      } else if (result?.ok) {
        if (result.newDays > 0) summary.collected += 1;
        else summary.noNew += 1;
        if (result.aiFailed) summary.aiFailed += 1;
        if (result.itemsFailed) summary.itemsFailed += 1;
        if (result.noFinal || result.aiUnsure) summary.unsure += 1;
      } else {
        summary.failed += 1;
        count(summary.codes, result?.code);
      }
    } catch {
      // 수집은 작업 표를 쥔 뒤의 오류를 스스로 'internal' 로 돌려준다. 여기까지 던져졌으면 시작도 못 한 것이다(DB 응답 없음 등).
      // 구글에 묻지 않았으니 '오늘 시도함'을 적지 않고, 잠시 뒤 다시 부르게 한다. 오류 글은 남기지 않는다.
      summary.notStarted += 1;
      again += 1;
    }
  }

  let checkLeft = checkDue.length;
  for (const property of checkDue) {
    if (overBudget()) break;
    checkLeft -= 1;
    try {
      // 점검은 시작할 때 스스로 '오늘 시도함'을 적는다 — 중간에 끊겨도 같은 날 다시 접속하지 않는다(하루 한 번).
      const result = await runHomepageCheck({
        store, checkHomepage, property, todayKst, nowMs: currentMs(), onlyIfDue: true,
        options: { budgetMs: SITE_VISIBILITY_CHECK_BUDGET_MS },
      });
      if (result?.skipped) summary.skipped += 1;
      else if (result?.code === "busy") {
        summary.busy += 1;
        again += 1;
      } else if (result?.ok) summary.checks += 1;
      else {
        summary.checkFailed += 1;
        count(summary.codes, result?.code === "changed" || result?.code === "internal" ? result.code : "check_failed");
      }
    } catch {
      // 수집과 같다: 여기까지 던져졌으면 시작도 못 한 것이다. 홈페이지를 열지 않았으니 잠시 뒤 다시 부르게 한다.
      summary.notStarted += 1;
      again += 1;
    }
  }

  // 남은 곳은 끝에서 다시 읽어 센다: 오늘 아직 시도하지 않은 수집·점검의 수.
  // 도는 사이 새로 연결된 곳(점검이 돌던 중이라 첫 수집이 밀린 곳)도 여기서 잡혀 잠시 뒤 다시 불린다.
  // 다시 읽지 못하면 위에서 센 값을 쓰되 적어도 1 로 알린다 — 그 사이 새로 연결된 곳이 있었는지 모르므로
  // 한 번 더 부르게 한다(다음 부름의 첫 읽기가 판정한다. 이미 시도한 곳은 바깥에 다시 묻지 않는다).
  summary.remaining = collectLeft + checkLeft + again;
  try {
    const fresh = await store.listProperties();
    summary.remaining = collectDueOf(fresh).length + checkDueOf(fresh).length;
  } catch {
    summary.remaining = Math.max(summary.remaining, 1);
  }
  return summary;
}

export async function handleSiteVisibilityCronRequest(request, ctx, deps = {}) {
  if (new URL(request.url).pathname !== SITE_VISIBILITY_CRON_PATH) {
    return json(request, { ok: false, message: "Not found" }, 404);
  }
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: corsHeaders(request, { methods: "GET, POST, OPTIONS", headers: "authorization, content-type" }),
    });
  }
  if (!["GET", "POST"].includes(request.method)) {
    return json(request, { ok: false, message: "Method not allowed" }, 405);
  }
  if (!cronAuthorized(request, deps.env)) {
    return json(request, { ok: false, message: "Unauthorized cron request" }, 401);
  }
  try {
    const summary = await runSiteVisibilityCron({
      store: deps.store ?? createSupabaseStore(ctx.supabaseAdmin),
      searchConsole: deps.searchConsole ?? createSearchConsole({ credentials: process.env.MI_GSC_SERVICE_ACCOUNT }),
      checkHomepage: deps.checkHomepage ?? defaultCheckHomepage,
      nowMs: Number.isFinite(deps.nowMs) ? deps.nowMs : Date.now(),
      ...(deps.clock ? { clock: deps.clock } : {}),
      ...(Number.isFinite(deps.budgetMs) ? { budgetMs: deps.budgetMs } : {}),
    });
    return json(request, summary);
  } catch {
    // 5xx 본문은 서버가 SERVER_ERROR 로 바꾼다. 여기서도 오류 글은 싣지 않는다.
    return json(request, { ok: false, code: "SITE_VISIBILITY_CRON_FAILED", message: "검색·AI 노출 수집 중 오류가 발생했습니다." }, 500);
  }
}

export default {
  fetch: withSupabase({ auth: "none" }, (request, ctx) => handleSiteVisibilityCronRequest(request, ctx)),
};
