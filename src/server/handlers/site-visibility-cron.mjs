// '검색·AI 노출' 매일 수집(대표 승인 2026-12-23). 연결된 홈페이지마다 하루 한 번 구글 검색 숫자를 받고,
// 등록된 홈페이지마다 하루 한 번 점검한다. 같은 날 다시 불려도 이미 시도한 곳은 건너뛴다(구글·홈페이지에 다시 묻지 않는다).
// 호출: GitHub Actions(.github/workflows/site-visibility-cron.yml) → POST /api/site-visibility-cron (Authorization: Bearer 크론 비밀키).
// 한 번에 약 4분 반까지만 일하고(함수 제한 300초), 못 한 곳 수를 remaining 으로 알려 준다 — 부르는 쪽이 잠시 뒤 다시 부른다.
// 못 한 곳 = 시간이 모자라 시작 못 한 곳 + 다른 실행(손으로 누른 수집·점검)이 돌고 있던 곳 + 시작도 못 한 곳.
// 응답과 기록에는 건수와 고정 코드만 남긴다. 홈페이지 주소·검색어·광고주 이름·구글이 준 글은 남기지 않는다(공개 저장소의 실행 기록).
import { withSupabase } from "@supabase/server";
import { cronAuthorized } from "../cron-auth.mjs";
import { corsHeaders, protectedJson } from "../security.mjs";
import { runAiAuto } from "../site-visibility/ai-auto.mjs";
import { createAiVendor } from "../site-visibility/ai-vendor.mjs";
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
// 챗GPT·제미나이 매일 묻기(?part=ai, 대표 승인 2026-12-27)에 쓰는 시간. 수집 업체에 한 번 묻는 데 길어야 20초다.
export const SITE_VISIBILITY_AI_BUDGET_MS = 120_000;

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
  // changed: 바깥에 물은 뒤 결과를 저장하지 못함(도는 사이 주소·구글 속성이 바뀌었거나 작업 표를 잃음). deadline: 시작할 시간이 없었음.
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
    // 바깥에 묻기 전에 취소된 곳(도는 사이 주소·구글 속성이 바뀜). 실패가 아니며 '남은 곳'으로 다시 한다.
    // (물은 뒤 저장하지 못한 것은 failed·checkFailed 와 부호 changed 로 센다.)
    changed: 0,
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

  // 다시 불러야 하는 곳 수(시간이 모자라 시작 못 함 + 다른 실행이 도는 중 + 시작도 못 함 + 묻기 전에 취소됨).
  let again = 0;
  const collected = new Set(); // 이번 부름에서 수집을 시도한 곳

  // 'changed'(도는 사이 주소·구글 속성이 바뀌었거나 작업 표를 잃음)는 그 실행이 바깥에 실제로 물었는지로 바로 가른다:
  // 묻기 전이면 취소일 뿐이고(다시 한다), 물은 뒤면 받은 결과를 저장하지 못한 것이다(실패로 알린다).
  // 그래서 구글·홈페이지를 부르는 함수를 감싸 '물었다'를 여기서 직접 적는다(끝의 목록 읽기에 기대지 않는다).
  function watchCalls(target) {
    const seen = { asked: false };
    const source = target ?? {};
    // 원본에 덧씌우지 않고(실제 구글 모듈은 얼려 둔 객체다) 필요한 것만 새 객체에 옮겨 담는다.
    const watched = { configured: source.configured === true, account: typeof source.account === "string" ? source.account : "" };
    for (const name of ["listSites", "queryDaily", "queryItems"]) {
      const method = source[name];
      if (typeof method !== "function") continue;
      watched[name] = (...args) => {
        seen.asked = true;
        return Reflect.apply(method, source, args);
      };
    }
    return { watched, seen };
  }

  async function collectOne(property) {
    collected.add(property.id);
    let google;
    try {
      google = watchCalls(searchConsole);
    } catch {
      // 구글 모듈을 읽는 것부터 실패했다(우리 쪽 오류). 묻지 못했으니 실패로 알린다.
      summary.failed += 1;
      count(summary.codes, "internal");
      return;
    }
    try {
      const result = await collectProperty({
        store, searchConsole: google.watched, property, todayKst, nowMs: currentMs(), onlyIfDue: true,
        deadlineMs: Date.now() + SITE_VISIBILITY_COLLECT_BUDGET_MS,
      });
      if (result?.skipped) summary.skipped += 1;
      else if (result?.code === "busy") {
        // 시도 시각이 적히지 않았으므로 다음 부름에서 다시 고른다.
        summary.busy += 1;
        again += 1;
      } else if (result?.code === "changed") {
        if (google.seen.asked) {
          // 구글에 물었지만 결과를 저장하지 못했다.
          summary.failed += 1;
          count(summary.codes, "changed");
        } else {
          summary.changed += 1;
          again += 1;
        }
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
      // 수집은 바깥에 물은 뒤의 오류를 스스로 'internal' 로 돌려준다. 여기까지 던져졌으면 시작도 못 한 것이다(DB 응답 없음 등).
      // 구글에 묻지 않았으니 '오늘 시도함'을 적지 않고, 잠시 뒤 다시 부르게 한다. 오류 글은 남기지 않는다.
      summary.notStarted += 1;
      again += 1;
    }
  }

  let collectLeft = collectDue.length;
  for (const property of collectDue) {
    if (overBudget()) break;
    collectLeft -= 1;
    // eslint-disable-next-line no-await-in-loop
    await collectOne(property);
  }

  let checkLeft = checkDue.length;
  for (const property of checkDue) {
    if (overBudget()) break;
    checkLeft -= 1;
    let opened = false;
    const watchedCheck = (...args) => {
      opened = true;
      return checkHomepage(...args);
    };
    try {
      // 점검은 홈페이지를 연 직후 스스로 '오늘 시도함'을 적는다(하루 한 번).
      // eslint-disable-next-line no-await-in-loop
      const result = await runHomepageCheck({
        store, checkHomepage: watchedCheck, property, todayKst, nowMs: currentMs(), onlyIfDue: true,
        options: { budgetMs: SITE_VISIBILITY_CHECK_BUDGET_MS },
      });
      if (result?.skipped) summary.skipped += 1;
      else if (result?.code === "busy") {
        summary.busy += 1;
        again += 1;
      } else if (result?.code === "changed") {
        if (opened) {
          // 홈페이지를 열었지만 결과를 저장하지 못했다.
          summary.checkFailed += 1;
          count(summary.codes, "changed");
        } else {
          summary.changed += 1;
          again += 1;
        }
      } else if (result?.ok) summary.checks += 1;
      else {
        summary.checkFailed += 1;
        count(summary.codes, result?.code === "internal" ? result.code : "check_failed");
      }
    } catch {
      // 수집과 같다: 여기까지 던져졌으면 시작도 못 한 것이다. 홈페이지를 열지 않았으니 잠시 뒤 다시 부르게 한다.
      summary.notStarted += 1;
      again += 1;
    }
  }

  // 끝에서 다시 읽는다. 남은 곳 = 오늘 아직 시도하지 않은 수집·점검의 수.
  // 읽기는 한 번 더 시도한다. 그래도 못 읽으면 무엇이 남았는지 모르는 것이므로(그 사이 새로 연결됐거나 멈춤이 풀린 곳이
  // 있을 수 있다) 위에서 센 값을 쓰되 적어도 1 로 알려 한 번 더 부르게 한다 — 다음 부름의 첫 읽기가 판정하고,
  // 이미 시도한 곳은 바깥에 다시 묻지 않는다.
  const reread = async () => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        // eslint-disable-next-line no-await-in-loop
        return await store.listProperties();
      } catch {
        // 한 번 더
      }
    }
    return null;
  };
  let fresh = await reread();
  if (fresh) {
    // 점검이 도는 사이 처음 연결된 곳(첫 수집이 '수집·점검 중'으로 밀린 곳)이나 멈춤이 풀린 곳은 시간이 남아 있으면
    // 이번 부름에서 바로 수집한다 — 마지막 부름이어도 그날 첫 수집이 빠지지 않는다.
    const late = collectDueOf(fresh).filter((property) => !collected.has(property.id)).sort(oldestFirst("collect_tried_at"));
    let ran = false;
    for (const property of late) {
      if (overBudget()) break;
      ran = true;
      // eslint-disable-next-line no-await-in-loop
      await collectOne(property);
    }
    if (ran) fresh = await reread();
  }
  summary.remaining = fresh
    ? collectDueOf(fresh).length + checkDueOf(fresh).length
    : Math.max(collectLeft + checkLeft + again, 1);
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
  // 챗GPT·제미나이 매일 묻기는 같은 경로의 ?part=ai 로 따로 부른다(하루 두 번). 구글 수집·점검과 시간·실패를 나눠 갖지 않는다.
  // &poll=1 이면 보내 둔 요청의 답만 받는다(새로 보내지 않는다) — 한 번의 정기 실행에서 보내기는 첫 부름 한 번뿐이다.
  const query = new URL(request.url).searchParams;
  if (query.get("part") === "ai") {
    try {
      const summary = await runAiAuto({
        store: deps.store ?? createSupabaseStore(ctx.supabaseAdmin),
        vendor: deps.aiVendor ?? createAiVendor({ key: process.env.MI_AI_ASK_KEY }),
        nowMs: Number.isFinite(deps.nowMs) ? deps.nowMs : Date.now(),
        ...(deps.clock ? { clock: deps.clock } : {}),
        budgetMs: Number.isFinite(deps.budgetMs) ? deps.budgetMs : SITE_VISIBILITY_AI_BUDGET_MS,
        isSetupMissing,
        pollOnly: query.get("poll") === "1",
        // 다시 보내 보는 부름은 처음 부름의 날짜·묶음을 알려 준다(&day=YYYY-MM-DD&slot=am|pm): 그 사이 정오·자정을 넘겼으면 보내지 않는다.
        pin: /^\d{4}-\d{2}-\d{2}$/u.test(query.get("day") ?? "") && ["am", "pm"].includes(query.get("slot")) ? { day: query.get("day"), slot: query.get("slot") } : null,
      });
      // 건수와 고정 부호만 싣는다. 질문·답·업체 이름·금액은 싣지 않는다(공개 저장소의 실행 기록).
      return json(request, { ok: true, part: "ai", ...summary });
    } catch {
      return json(request, { ok: false, code: "SITE_VISIBILITY_CRON_FAILED", message: "검색·AI 노출 수집 중 오류가 발생했습니다." }, 500);
    }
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
