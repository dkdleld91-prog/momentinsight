// '검색·AI 노출' 표의 줄 → 화면이 그대로 읽는 Site. 순수 함수다(시계·DB·네트워크를 쓰지 않는다).
// 합계와 비교 규칙은 승인된 목업의 summarize() 와 같다. 화면에서 다시 정하지 않는다.
// 원칙: 모르면 정상이라고 하지 않는다 — 못 받은 날(miss)·자료 시작 전(pre)·구글이 줄을 주지 않은 날(none)을 섞지 않는다.

const DAY_MS = 86_400_000;
const KST_OFFSET_MS = 9 * 3_600_000;
const HEALTHY_MS = 36 * 3_600_000; // 마지막 수집 성공이 이 안이면 '건강'
const PERIOD_DAYS = 28;
const LOW_IMPRESSIONS = 100;
const ASK_WINDOW_DAYS = 28; // 직접 물어본 기록의 '최근 4주'

// 구글이 2026-11-09~11 AI 노출을 적게 셌다. 그 앞 28일이 그 날들을 벗어나는 첫 끝 날.
export const AI_COMPARE_FROM = "2027-01-06";

// 화면에 나오는 순서 그대로다(기록 창의 탭 · 직접 확인 기록의 줄 · 저장 알림).
export const AI_LABELS = Object.freeze({
  chatgpt: "챗GPT",
  gemini: "제미나이",
  perplexity: "퍼플렉시티",
  naver: "네이버 AI 브리핑",
});
export const AIS = Object.freeze(Object.values(AI_LABELS));

export const CHECK_KEYS = Object.freeze(["접속", "검색 허용", "제목", "큰 제목", "검색용 정보", "자주 묻는 질문", "사이트맵"]);

// 수집 오류 부호 → 화면에 찍는 고정 문구. 구글이 보낸 글은 쓰지 않는다.
export const ERROR_REASONS = Object.freeze({
  google_no_response: "구글 응답 없음",
  google_permission_denied: "구글 권한 없음",
  google_unconfigured: "구글 연결 설정 전",
  google_site_missing: "주소 다름",
});

const KINDS = { domain: "도메인 전체", prefix: "주소 하나" };

// ───────── 날짜

export function isDay(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

export function addDays(day, count) {
  return new Date(Date.parse(`${day}T00:00:00Z`) + count * DAY_MS).toISOString().slice(0, 10);
}

export function daysBetween(from, to) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
}

export function kstDay(ms) {
  return new Date(ms + KST_OFFSET_MS).toISOString().slice(0, 10);
}

const dayOrNull = (value) => (isDay(value) ? value : null);
const monthDay = (day) => `${Number(day.slice(5, 7))}월 ${Number(day.slice(8))}일`;

// "오늘 06:10" 또는 "12.18 06:09"(한국 시각). 시각이 없으면 "".
function kstStamp(value, todayKst) {
  const ms = Date.parse(String(value ?? ""));
  if (!Number.isFinite(ms)) return "";
  const text = new Date(ms + KST_OFFSET_MS).toISOString();
  const day = text.slice(0, 10);
  return `${day === todayKst ? "오늘" : `${day.slice(5, 7)}.${day.slice(8)}`} ${text.slice(11, 16)}`;
}

// ───────── 반올림(목업 숫자를 만든 파이썬 round 와 같게: 정확히 반이면 짝수 쪽)

export function round1(value) {
  const quarter = value * 4; // 소수 첫째 자리에서 정확히 반이 되는 값은 .25 와 .75 뿐이다
  if (Number.isInteger(quarter) && Math.abs(quarter % 2) === 1) {
    const lower = Math.floor(value * 10);
    return (lower % 2 === 0 ? lower : lower + 1) / 10 || 0;
  }
  return Number(value.toFixed(1)) || 0;
}

export function roundInt(value) {
  const lower = Math.floor(value);
  const rest = value - lower;
  if (rest === 0.5) return (lower % 2 === 0 ? lower : lower + 1) || 0;
  return (rest < 0.5 ? lower : lower + 1) || 0;
}

const count = (value) => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.trunc(number) : 0;
};

// ───────── 28일 창

// 끝 날: 수집이 건강하면 확정 마지막 날, 아니면 '한국 오늘 − 3일'과 확정 마지막 날 중 늦은 날.
// 확정일이 없거나, 구글이 준 줄이 아직 하나도 없으면(자료 첫 날 없음) 창이 없다(null) — 0을 지어 그리지 않는다.
export function siteWindow(property, { todayKst, nowMs }) {
  const final = dayOrNull(property?.final_through);
  if (!final || !dayOrNull(property.data_from)) return null;
  const collected = Date.parse(String(property.collected_at ?? ""));
  const healthy = Number.isFinite(collected) && nowMs - collected <= HEALTHY_MS;
  const expected = addDays(todayKst, -3);
  const end = healthy || final > expected ? final : expected;
  return { end, curStart: addDays(end, -(PERIOD_DAYS - 1)), prevStart: addDays(end, -(2 * PERIOD_DAYS - 1)) };
}

function periodRows(start, { final, dataFrom, all, ai }) {
  return Array.from({ length: PERIOD_DAYS }, (_, index) => {
    const d = addDays(start, index);
    if (d > final) return { d, miss: true };
    if (dataFrom && d < dataFrom) return { d, pre: true };
    const total = all.get(d);
    const imp = count(total?.impressions);
    if (!imp) return { d, imp: 0, clk: 0, ai: 0, aic: 0, pos: null, none: true };
    const part = ai.get(d);
    const position = Number(total.position);
    return {
      d,
      imp,
      clk: count(total.clicks),
      ai: count(part?.impressions),
      aic: count(part?.clicks),
      pos: total.position !== null && Number.isFinite(position) ? round1(position) : null,
    };
  });
}

function periodSum(rows, all, aiNone) {
  const got = rows.filter((row) => !row.miss && !row.pre);
  if (!got.length) return null;
  let imp = 0;
  let clk = 0;
  let ai = 0;
  let aic = 0;
  let weighted = 0;
  for (const row of got) {
    imp += row.imp;
    clk += row.clk;
    ai += row.ai;
    aic += row.aic;
    // 평균 순위는 저장된 순위(반올림 전)를 노출로 가중한다
    if (row.imp && row.pos !== null) weighted += Number(all.get(row.d).position) * row.imp;
  }
  return {
    days: got.length,
    imp,
    clk,
    ai: aiNone ? null : ai,
    aic: aiNone ? null : aic,
    ctr: imp ? round1((100 * clk) / imp) : 0,
    aictr: aiNone ? null : ai ? round1((100 * aic) / ai) : 0,
    pos: imp ? round1(weighted / imp) : null,
  };
}

function askTotals(logs, todayKst) {
  if (!logs.length) return null;
  const totals = Object.fromEntries(AIS.map((name) => [name, { total: 0, name: 0, cite: 0 }]));
  for (const log of logs) {
    if (daysBetween(log.date, todayKst) >= ASK_WINDOW_DAYS) continue;
    const entry = totals[log.ai];
    entry.total += 1;
    entry.name += log.name;
    entry.cite += log.cite;
  }
  return totals;
}

function summarize({ property, window, cur, prev, all, aiNone, aiBehind, logs, todayKst }) {
  const dataFrom = dayOrNull(property.data_from);
  const sum = { prev: periodSum(prev, all, aiNone), cur: periodSum(cur, all, aiNone) };
  const miss = cur.filter((row) => row.miss).length;
  const comparableFrom = dataFrom ? addDays(dataFrom, 2 * PERIOD_DAYS - 1) : null;
  const pre = [...cur, ...prev].some((row) => row.pre);
  sum.miss = miss;
  sum.compare = false;
  if (!sum.cur) {
    sum.why = miss ? `수집 못 한 날 ${miss}일` : property.state === "perm" ? "연결 전" : "구글 자료 없음";
  } else if (cur.some((row) => row.pre)) {
    sum.why = `${monthDay(dataFrom)}부터 모으는 중 · 비교는 ${monthDay(comparableFrom)} 자료부터`;
  } else if (pre) {
    sum.why = `비교는 ${monthDay(comparableFrom)} 자료부터`;
  } else if (miss) {
    sum.why = `수집 못 한 날 ${miss}일`;
  } else if (sum.cur.imp < LOW_IMPRESSIONS || !sum.prev || sum.prev.imp < LOW_IMPRESSIONS) {
    sum.why = "자료가 적어 비교하기 이릅니다";
  } else {
    sum.compare = true;
    sum.why = "";
    sum.diff = Object.fromEntries(["imp", "clk", "ctr", "pos"].map((key) => [key, round1(sum.cur[key] - sum.prev[key])]));
    // 그 전 28일이 0이면 몇 %인지 말할 수 없다(null)
    sum.pct = Object.fromEntries(["imp", "clk"].map((key) => [
      key,
      sum.prev[key] ? roundInt(100 * (sum.cur[key] / sum.prev[key] - 1)) : sum.cur[key] ? null : 0,
    ]));
  }
  // 크게 줄어든 곳: 비교할 수 있고 노출이 30% 이상 줄었을 때만. 반올림 전 비율로 본다
  // (1,000 → 704 는 −29.6% 라 급락이 아니다. 화면에 싣는 pct 는 반올림한 −30 그대로).
  sum.drop = Boolean(sum.compare && sum.cur.imp * 10 <= sum.prev.imp * 7);
  sum.days = sum.cur ? sum.cur.days : 0;
  sum.lastAsk = logs.reduce((latest, log) => (log.date > latest ? log.date : latest), "");

  const end = window ? window.end : addDays(todayKst, -3);
  sum.aiCompare = Boolean(sum.compare && !aiNone && end >= AI_COMPARE_FROM
    && sum.cur.ai >= LOW_IMPRESSIONS && sum.prev.ai >= LOW_IMPRESSIONS);
  if (aiNone) {
    // 창 끝까지 AI 를 받았는데 줄이 없어야 '구글에 자료가 없다'고 말한다. 덜 받았으면 모르는 것이다.
    sum.aiWhy = aiBehind ? "아직 받지 못함" : "구글 자료 없음";
  } else if (sum.aiCompare) {
    sum.aiWhy = "";
    sum.aiDiff = sum.cur.ai - sum.prev.ai;
    sum.aiPct = roundInt(100 * (sum.cur.ai / sum.prev.ai - 1));
  } else if (pre) {
    sum.aiWhy = `비교는 ${monthDay(comparableFrom > AI_COMPARE_FROM ? comparableFrom : AI_COMPARE_FROM)} 자료부터`;
  } else if (end < AI_COMPARE_FROM) {
    sum.aiWhy = `비교는 ${monthDay(AI_COMPARE_FROM)} 자료부터`;
  } else {
    sum.aiWhy = sum.compare ? "자료가 적어 비교하기 이릅니다" : sum.why;
  }
  sum.ask = askTotals(logs, todayKst);
  sum.aiNone = aiNone;
  return sum;
}

// ───────── 표 줄 → 화면 목록

function itemList(items, kind) {
  return items
    .filter((item) => item.kind === kind)
    .sort((a, b) => a.rank - b.rank)
    .map((item) => {
      const position = Number(item.position);
      const pos = kind !== "ai_page" && item.position !== null && item.position !== undefined && Number.isFinite(position)
        ? round1(position) : null;
      return { n: String(item.name ?? ""), imp: count(item.impressions), clk: count(item.clicks), pos };
    });
}

// catalog(줄) → { t, fix, p }. 글 표는 점검 담당의 것이라 여기에는 두지 않는다.
function checkLists(rows, catalog) {
  const byKey = new Map(rows.map((row) => [row.item_key, row]));
  const checks = { bad: [], unknown: [], ok: [] };
  for (const k of CHECK_KEYS) {
    const row = byKey.get(k);
    if (!row) continue; // 점검한 적 없는 항목은 정상에도 넣지 않는다
    if (row.status === "ok") {
      checks.ok.push(k);
      continue;
    }
    const bad = row.status === "bad";
    const where = String(row.where_label ?? "");
    const text = (typeof catalog === "function"
      ? catalog({ key: k, status: bad ? "bad" : "unknown", code: String(row.code ?? ""), where, count: row.count ?? null })
      : null) || {};
    const item = {
      k,
      t: String(text.t || (bad ? k : `${k} 확인 못 함`)),
      where,
      since: dayOrNull(row.first_seen) ?? "",
      fix: String(text.fix || ""),
      p: String(text.p || k),
    };
    if (bad) checks.bad.push({ ...item, plan: dayOrNull(row.plan_date) ?? "" });
    else checks.unknown.push(item); // bad·ok 가 아닌 값은 모두 '확인 못 함'
  }
  const excluded = rows
    .filter((row) => row.excluded === true && CHECK_KEYS.includes(row.item_key))
    .sort((a, b) => String(a.excluded_at ?? "").localeCompare(String(b.excluded_at ?? ""))
      || CHECK_KEYS.indexOf(a.item_key) - CHECK_KEYS.indexOf(b.item_key))
    .map((row) => row.item_key);
  return { checks, excluded };
}

function workList(changes) {
  return [...changes]
    .sort((a, b) => String(a.created_at ?? "").localeCompare(String(b.created_at ?? "")))
    .map((row) => ({
      id: row.id,
      d: row.work_date,
      t: String(row.title ?? ""),
      pub: row.is_public !== false,
      done: row.done === true,
      url: String(row.url ?? ""),
      ...(dayOrNull(row.scheduled) ? { scheduled: row.scheduled } : {}),
    }));
}

function logList(rows, questions) {
  const order = (question) => {
    const index = questions.indexOf(question);
    return index < 0 ? questions.length : index;
  };
  const codes = Object.keys(AI_LABELS);
  return rows
    .filter((row) => Object.hasOwn(AI_LABELS, row.ai) && isDay(row.asked_on))
    .sort((a, b) => codes.indexOf(a.ai) - codes.indexOf(b.ai)
      || order(a.question) - order(b.question)
      || String(a.question).localeCompare(String(b.question))
      || a.asked_on.localeCompare(b.asked_on))
    .map((row) => ({
      id: row.id,
      date: row.asked_on,
      ai: AI_LABELS[row.ai],
      q: String(row.question ?? ""),
      name: row.named === true ? 1 : 0,
      cite: row.cited === true ? 1 : 0,
      url: String(row.cite_url ?? ""),
    }));
}

function siteState(property, window, sum) {
  if (property.state === "perm") return "perm";
  if (property.state === "error") return "error";
  const dataFrom = dayOrNull(property.data_from);
  if (!window || !dataFrom || dataFrom >= window.curStart) return "new";
  if ((sum.cur?.imp ?? 0) < LOW_IMPRESSIONS || (sum.prev?.imp ?? 0) < LOW_IMPRESSIONS) return "low";
  return "ok";
}

// 오류일 때, 그리고 연결했던 곳이 '권한 필요'로 돌아간 곳(권한이 끊김·구글 목록에서 사라짐)만 이유와 시작일을 적는다.
function errorText(property) {
  const lost = property.state === "perm" && ["google_permission_denied", "google_site_missing"].includes(property.error_code);
  if (property.state !== "error" && !lost) return "";
  const reason = Object.hasOwn(ERROR_REASONS, String(property.error_code)) ? ERROR_REASONS[property.error_code] : ERROR_REASONS.google_no_response;
  const since = dayOrNull(property.error_since);
  return since ? `${reason} · ${monthDay(since)}부터` : reason;
}

export function buildSite(
  { property, clientName = "", daily = [], items = [], checks = [], changes = [], questions = [], logs = [] },
  { todayKst, nowMs, catalog } = {},
) {
  const window = siteWindow(property, { todayKst, nowMs });
  const dataFrom = dayOrNull(property.data_from);
  const all = new Map();
  const ai = new Map();
  for (const row of daily) {
    if (row.scope === "all") all.set(row.day, row);
    else if (row.scope === "ai") ai.set(row.day, row);
  }

  let cur = [];
  let prev = [];
  let aiNone = false;
  let aiBehind = false;
  if (window) {
    const source = { final: property.final_through, dataFrom, all, ai };
    prev = periodRows(window.prevStart, source);
    cur = periodRows(window.curStart, source);
    const got = [...prev, ...cur].filter((row) => !row.miss && !row.pre);
    // AI 숫자를 창 끝(확정 마지막 날)까지 받지 못했으면 빠진 날이 있다. 그 날을 0으로 세지 않고 AI 숫자를 통째로 비운다.
    aiBehind = got.length > 0 && !(dayOrNull(property.ai_final_through) >= property.final_through);
    // 56일 안에 받은 날은 있는데 AI 줄이 하나도 없다 = 구글에 AI 자료가 없는 곳
    aiNone = aiBehind || (got.length > 0 && !got.some((row) => ai.has(row.d)));
  }

  const questionList = [...questions].sort((a, b) => a.position - b.position).map((row) => String(row.question ?? ""));
  const logRows = logList(logs, questionList);
  const sum = summarize({ property, window, cur, prev, all, aiNone, aiBehind, logs: logRows, todayKst });
  const checked = checkLists(checks, catalog);

  return {
    id: property.id,
    clientId: property.client_id ?? null,
    name: String((property.client_id ? clientName : property.label) || property.label || clientName || ""),
    site: String(property.site_host ?? ""),
    googleSite: String(property.google_site ?? ""),
    kind: Object.hasOwn(KINDS, String(property.google_kind)) ? KINDS[property.google_kind] : "",
    open: property.is_public === true,
    paused: property.paused === true,
    tried: property.connect_tried === true,
    state: siteState(property, window, sum),
    err: errorText(property),
    run: kstStamp(property.collected_at, todayKst),
    checkRun: kstStamp(property.checked_at, todayKst),
    cur,
    prev,
    sum,
    queries: itemList(items, "query"),
    pages: itemList(items, "page"),
    aipages: itemList(items, "ai_page"),
    checks: checked.checks,
    excluded: checked.excluded,
    works: workList(changes),
    questions: questionList,
    logs: logRows,
  };
}
