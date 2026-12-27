// '검색·AI 노출' 챗GPT·제미나이 매일 묻기(대표 승인 2026-12-27). 정해 둔 질문(최대 5개)을 수집 업체를 거쳐 하루 두 번(오전·오후) 묻고,
// 받은 답에 업체 이름이 나왔는지·홈페이지가 출처로 쓰였는지를 센다. 여기는 규칙(무엇을 언제 보내고 어떻게 세는가)만 있다 —
// 통신은 ai-vendor.mjs, 저장은 store.mjs.
//
// 숫자 규칙(기획서 4장):
// - 요청 하나 = (홈페이지·날짜·오전/오후·AI·질문). 보내기 전에 줄을 먼저 만들고, 같은 요청은 두 번 보내지 않는다.
//   업체가 '받지 않았다'고 확정한 것(접수 거절)만 한 번 다시 보낸다(attempt 1). 값은 접수할 때 나가므로, 접수된 뒤 답이 안 나온 것은 다시 보내지 않는다.
//   결과는 요청 하나당 하나만 센다.
// - 보냈는지 알 수 없게 된 요청(줄은 만들었는데 접수 번호를 못 받음)은 다시 보내지 않고 '못 받음'으로 닫는다(돈이 두 번 나가지 않게).
// - 기간 = 한국 오늘까지 28일, 처음 요청한 날 기준. 받은 답만 센다. 답 하나는 이름·출처를 각각 최대 1번.
// - 화면의 숫자는 지금 질문 목록의 것만 센다(바꾼 질문은 새 질문으로 처음부터).
// - 챗GPT 와 제미나이를 더한 숫자, 순위, 점수는 만들지 않는다.
import { VendorError, comparable, otherQuestion, questionKey } from "./ai-vendor.mjs";
import { AI_LABELS, addDays, daysBetween, isDay, kstDay } from "./summary.mjs";

export const AI_IDS = Object.freeze(["chatgpt", "gemini"]);
export const SLOTS = Object.freeze(["am", "pm"]);
export const ASK_PRICE = 0.0012; // 대기 방식 1건 값(달러, 2026-12-26 실제 차감 확인)
const PRICE_MICRO = 1200; // 같은 값을 100만분의 1달러로(금액 견주기는 정수로 한다 — 0.1944 와 0.19440000000000002 가 어긋나지 않게)
export const WINDOW_DAYS = 28;
export const COLLECTING_DAYS = 7; // 이 날수가 차기 전에는 화면이 '모으는 중'으로 보인다
export const DAY_CAP = 22; // 홈페이지 한 곳이 하루에 보낼 수 있는 요청(다시 보낸 것 포함)
export const WINDOW_CAP = 616; // 28일 동안
export const MISS_AFTER_MS = 48 * 3_600_000; // 보낸 뒤 이만큼 지나도 답이 없으면 '못 받음'
export const QUEUED_STALE_MS = 10 * 60_000; // 줄만 만들고 이만큼 지나도 접수 번호가 없으면 보냈는지 모르는 것으로 닫는다
export const ANSWER_KEEP_DAYS = 30;
export const LIMITS = Object.freeze({ names: 5, name: 30, questions: 5, question: 80, answer: 8000, excerpt: 90, sources: 20, brands: 20, samples: 3 });
// 정기 실행 시각(한국 시각, 분 단위). 첫 결과 안내('○월 ○일 아침/저녁')에 쓴다 — .github/workflows/site-visibility-cron.yml 과 같아야 한다.
export const RUN_MINUTES = Object.freeze({ am: 6 * 60 + 10, pm: 18 * 60 + 10 });

const KST_OFFSET_MS = 9 * 3_600_000;
const TEXT = Object.freeze({
  names: "찾는 이름을 1~5개 적어 주세요.",
  nameLong: "찾는 이름은 30자까지 적을 수 있습니다.",
  questions: "질문을 1~5개 적어 주세요.",
  questionLong: "질문은 80자까지 입력할 수 있습니다.",
  twin: "같은 질문은 한 번만 넣어 주세요.",
  named: "질문에서 업체 이름을 빼 주세요.",
  personal: "질문에서 전화번호·이메일을 빼 주세요.",
  address: "질문에서 홈페이지 주소를 빼 주세요.",
});
// 전화번호 · 이메일 · 홈페이지 주소 모양. 전화번호는 구분 기호 둘레의 빈칸을 걷고 본다('1588 - 1234', '02) 123-4567').
//  · 0 으로 시작하는 번호(지역 02·031 · 휴대 010 · 인터넷 070 · 안심번호 0507 …), 괄호 친 앞자리 · +82 · 대표번호(15xx~19xx-xxxx, 뒤에 '년'이 오는 연도 범위는 아니다)
const PHONE = /(?<!\d)\(?0\d{1,3}\)?[-.\s]?\d{3,4}[-.\s]?\d{4}(?!\d)|\+82[-.\s]?(?:\(0\))?[-.\s]?\(?\d{1,3}\)?[-.\s]?\d{3,4}[-.\s]?\d{4}|(?<!\d)1[5-9]\d{2}[-.\s]?\d{4}(?!\d|\s*년)/u;
// 줄표·빼기표 등 여러 모양의 가로줄은 '-' 하나로 본다(문서에서 붙여 넣은 번호).
const DASHES = /[\u2010-\u2015\u2212\u30fc\uff0d\ufe58\ufe63]/gu;
const EMAIL = /[^\s@]+@[^\s@]+\.[\p{L}]{2,}/iu;
// 주소: http(s):// · www. · 이름.끝말(한글 이름·'.한국' 포함)
const ADDRESS = /https?:\/\/|www\.|[\p{L}\p{N}-]+\.(?:co\.kr|or\.kr|ne\.kr|go\.kr|kr|com|net|org|io|ai|co|shop|store|biz|info|me|한국)(?![a-z])/iu;

// ───────── 글 다루기

const squeeze = (value) => String(value ?? "").normalize("NFKC").toLowerCase().replace(/[\s\u200b-\u200d\ufeff]+/gu, "");
const lettersOf = (value) => Array.from(String(value ?? "")).length;
const clip = (value, max) => Array.from(String(value ?? "")).slice(0, max).join("");

function line(value) {
  if (typeof value !== "string") return null;
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/gu, " ").replace(/\s+/gu, " ").trim();
}

/** 받은 답(마크다운)을 화면에 그대로 찍을 글로 바꾼다: 그림·링크 표시를 걷고 문단만 남긴다. */
export function plainAnswer(markdown) {
  return String(markdown ?? "")
    .replace(/\r\n?/gu, "\n")
    .replace(/!\[[^\]]*\]\([^)]*\)/gu, "")
    .replace(/\[(?:https?:\/\/)?(?:www\.)?[a-z0-9.-]+\.[a-z]{2,}[^\]]*\]\([^)]*\)/giu, "") // 꼬리의 [사이트](주소) 출처 표시
    .replace(/\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .split("\n")
    .map((row) => row.replace(/^\s*(?:#{1,6}\s*|>\s*|[-+*]\s+(?:\[[ xX]\]\s*)?)/u, "").replace(/\*+|__|~~|`+/gu, "").replace(/[ \t]+/gu, " ").trim())
    .join("\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

/** 답 글에 찾는 이름이 하나라도 있는가(띄어쓰기·대소문자 무시). 이름이 여러 번 나와도 답 하나는 1번이다. */
export function namedIn(text, names) {
  const body = squeeze(text);
  return (Array.isArray(names) ? names : []).some((name) => {
    const key = squeeze(name);
    return key.length >= 2 && body.includes(key);
  });
}

const hostOf = (raw) => {
  try {
    return new URL(String(raw)).hostname.toLowerCase().replace(/\.+$/u, "").replace(/^www\./u, "");
  } catch {
    return "";
  }
};
const siteDomain = (site) => hostOf(`https://${String(site ?? "").replace(/^https?:\/\//iu, "")}`);

/** 출처 주소 가운데 등록한 홈페이지(와 그 하위 주소)가 있는가. 비슷한 주소는 세지 않는다. */
export function citedIn(sources, siteHost) {
  const own = siteDomain(siteHost);
  if (!own.includes(".")) return false;
  return (Array.isArray(sources) ? sources : []).some((source) => {
    const host = hostOf(source?.url);
    return host === own || host.endsWith(`.${own}`);
  });
}

/** 미리보기 한 줄: 이름이 나온 답은 이름이 든 문장, 아니면 첫 문장. */
export function excerptOf(text, names) {
  const rows = String(text ?? "").split(/\n+/u).flatMap((row) => row.split(/(?<=[.!?。])\s+/u)).map((row) => row.trim()).filter((row) => lettersOf(row) > 8);
  const hit = rows.find((row) => namedIn(row, names));
  return clip(hit ?? rows[0] ?? String(text ?? "").trim(), LIMITS.excerpt);
}

/**
 * 질문 하나를 바깥(수집 업체)으로 보내도 되는가. 되면 "", 안 되면 고칠 말.
 * 질문은 나라 밖의 업체로 나간다: 업체 이름·전화번호·이메일·홈페이지 주소는 싣지 않는다(이름은 받은 답에서 우리 서버가 찾는다).
 * guard = { host: 등록한 홈페이지 주소, extra: 찾는 이름 말고도 막을 이름(광고주 이름) } — 찾는 이름을 별칭만 적어 둔 곳도 실제 이름이 나가지 않게.
 */
export function questionProblem(question, names, guard = {}) {
  const text = String(question ?? "").normalize("NFKC");
  if (namedIn(text, [...listOf(names), ...listOf(guard?.extra)])) return TEXT.named;
  if (PHONE.test(text.replace(DASHES, "-").replace(/\s*([-.()+])\s*/gu, "$1")) || EMAIL.test(text)) return TEXT.personal;
  const own = siteDomain(guard?.host);
  if (ADDRESS.test(text) || (own.includes(".") && squeeze(text).includes(own))) return TEXT.address;
  return "";
}

/** 찾는 이름으로 쓸 수 있는 글인가(2자 이상 30자 이하). 광고주 이름을 기본값으로 쓸 수 있는지 볼 때 쓴다. */
export function usableName(value) {
  const name = line(value);
  return Boolean(name) && squeeze(name).length >= 2 && lettersOf(name) <= LIMITS.name;
}

/** 찾는 이름과 질문을 다듬고 검사한다. 통과 { names, questions } · 거절 { message, field }(field = 'names' 또는 질문 번호). input.guard 는 questionProblem 의 것. */
export function checkSetup(input) {
  const rawNames = Array.isArray(input?.names) ? input.names : [];
  const rawQuestions = Array.isArray(input?.questions) ? input.questions : [];
  const names = [];
  for (const item of rawNames) {
    const name = line(item);
    if (name === null) return { message: TEXT.names, field: "names" };
    if (!name || names.some((other) => squeeze(other) === squeeze(name))) continue;
    if (lettersOf(name) > LIMITS.name) return { message: TEXT.nameLong, field: "names" };
    names.push(name);
  }
  if (!names.length || names.length > LIMITS.names || names.some((name) => squeeze(name).length < 2)) return { message: TEXT.names, field: "names" };
  const questions = [];
  for (const [index, item] of rawQuestions.entries()) {
    const question = line(item);
    if (question === null) return { message: TEXT.questions, field: 0 };
    if (!question) continue;
    if (lettersOf(question) > LIMITS.question) return { message: TEXT.questionLong, field: index };
    if (questions.includes(question)) return { message: TEXT.twin, field: index };
    const problem = questionProblem(question, names, input?.guard);
    if (problem) return { message: problem, field: index };
    questions.push(question);
  }
  if (!questions.length || questions.length > LIMITS.questions) return { message: TEXT.questions, field: 0 };
  return { names, questions };
}

// ───────── 시각

/** 지금이 오전 묶음인가 오후 묶음인가(한국 시각 정오 기준). */
export function slotOf(nowMs) {
  return new Date(nowMs + KST_OFFSET_MS).getUTCHours() < 12 ? "am" : "pm";
}

/** 다음 정기 실행의 날짜와 묶음: 첫 결과 안내에 쓴다. */
export function nextRun(nowMs) {
  const kst = new Date(nowMs + KST_OFFSET_MS);
  const minutes = kst.getUTCHours() * 60 + kst.getUTCMinutes();
  const today = kstDay(nowMs);
  if (minutes < RUN_MINUTES.am) return { day: today, slot: "am" };
  if (minutes < RUN_MINUTES.pm) return { day: today, slot: "pm" };
  return { day: addDays(today, 1), slot: "am" };
}

// ───────── 요청 묶기: 같은 (날짜·오전/오후·AI·질문)의 원래 요청과 다시 보낸 요청을 하나로 본다

const groupKey = (row) => `${row.day}\n${row.slot}\n${row.ai}\n${row.question}`;
const OPEN = new Set(["queued", "sent"]);

/** 요청 줄들 → 요청 하나당 하나의 결과. { key, day, slot, ai, question, state: 'done'|'waiting'|'missed', row } */
export function settle(rows, nowMs = Number.NaN) {
  const groups = new Map();
  for (const row of rows) {
    const key = groupKey(row);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return [...groups.entries()].map(([key, list]) => {
    const sorted = [...list].sort((a, b) => a.attempt - b.attempt);
    const done = sorted.find((row) => row.status === "done");
    // 열려 있는 요청도 기한이 지났으면 못 받은 것으로 보인다(정기 실행이 멈춰 닫지 못한 줄이 끝없이 '기다리는 답'으로 남지 않게).
    // 기한은 정기 실행과 같다: 만들기만 한 줄 10분, 보낸 줄 48시간.
    const stale = (row) => nowMs - Date.parse(String(row.sent_at ?? row.created_at ?? "")) >= (row.status === "queued" ? QUEUED_STALE_MS : MISS_AFTER_MS);
    const state = done ? "done" : sorted.some((row) => OPEN.has(row.status) && !stale(row)) ? "waiting"
      // 원래 요청이 실패했고 아직 다시 보내지 않았으면(다음 실행이 다시 보낸다) 기다리는 중이다. 다시 보낼 수 있는 시간(48시간)이 지났으면 못 받은 것이다.
      : sorted.length === 1 && sorted[0].attempt === 0 && sorted[0].status === "failed"
        && !(nowMs - Date.parse(String(sorted[0].created_at ?? "")) >= MISS_AFTER_MS) ? "waiting" : "missed";
    const first = sorted[0];
    return { key, day: first.day, slot: first.slot, ai: first.ai, question: first.question, state, row: done ?? null };
  });
}

// ───────── 화면용 자료(site.auto)

const zero = () => ({ n: 0, d: 0 });
const byNewest = (a, b) => b.day.localeCompare(a.day) || (a.slot === b.slot ? 0 : a.slot === "pm" ? -1 : 1);
const listOf = (value) => (Array.isArray(value) ? value : []);

function topCounts(counts, total, limit = 10) {
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "ko")).slice(0, limit).map(([name, n]) => ({ name, n, d: total }));
}

/**
 * 한 홈페이지의 site.auto. asks 는 기간 안의 요청 줄(원문 없음). 펼쳐 보일 답의 원문은 answers({ [id]: 글 })로 받는다 —
 * 먼저 answers 없이 불러 sampleIds 를 얻고, 원문을 읽은 뒤 다시 부른다.
 * name = 찾는 이름을 아직 정하지 않았을 때 쓸 이름(광고주 이름). halted = 충전 금액이 떨어져 묻지 못하는 중.
 * state: noquestion(질문 없음) · off(시작 전, stopReason 'user' 면 첫 답 전에 끔) · on · stopped(끔, 지난 숫자는 남음).
 */
export function buildAuto({ name = "", setting = null, questions = [], asks = [], answers = null, halted = false, nowMs }) {
  const today = kstDay(nowMs);
  const from = addDays(today, -(WINDOW_DAYS - 1));
  const names = listOf(setting?.names).filter((item) => typeof item === "string" && item.trim());
  const shown = names.length ? names : [name].filter(Boolean);
  const base = { names: shown, stopReason: "", stopped: "", changes: [] };
  if (!questions.length) return { auto: { ...base, state: "noquestion", engines: [], questions: [], rivals: {}, sites: {} }, sampleIds: [] };
  const state = setting?.state === "on" ? "on" : setting?.state === "stopped" ? "stopped" : "off";
  const inWindow = asks.filter((row) => isDay(row.day) && row.day >= from && row.day <= today && AI_IDS.includes(row.ai) && questions.includes(row.question));
  const groups = settle(inWindow, nowMs);
  const done = groups.filter((group) => group.state === "done");
  const stoppedOn = isDay(setting?.stopped_on) ? setting.stopped_on : today;
  if (state === "off" || (state === "stopped" && !done.length)) {
    // 켠 적이 없거나, 첫 답을 받기 전에 껐다: 보여 줄 숫자가 없다.
    const off = state === "stopped" ? { stopReason: "user", stopped: stoppedOn } : {};
    return { auto: { ...base, ...off, state: "off", engines: [], questions: [], rivals: {}, sites: {} }, sampleIds: [] };
  }
  const firstDay = groups.reduce((first, group) => (group.day < first ? group.day : first), today);
  const days = groups.length ? daysBetween(firstDay, today) + 1 : 0;
  const auto = {
    ...base, state, from: groups.length ? firstDay : today, to: today, days,
    ...(state === "stopped" ? { stopReason: "user", stopped: stoppedOn } : {}),
  };
  // 첫 결과 안내: 다음 정기 실행 때. 이미 보내 두고 답을 기다리는 중이거나(몇 분 뒤 온다) 금액이 떨어져 묻지 못하는 동안에는 날짜를 적지 않는다.
  if (state === "on" && !done.length && !halted && !groups.some((group) => group.state === "waiting")) {
    Object.assign(auto, (({ day, slot }) => ({ next: day, nextSlot: slot }))(nextRun(nowMs)));
  }

  // 주 묶음: 기간 끝에서 7일씩 거슬러, 7일이 온전히 든 주만(처음 며칠뿐인 주를 한 주처럼 그리지 않는다 — 28일이 차야 4주가 된다).
  const weekRanges = [];
  for (let end = today; addDays(end, -6) >= from && addDays(end, -6) >= firstDay; end = addDays(end, -7)) weekRanges.unshift({ from: addDays(end, -6), to: end });
  auto.engines = AI_IDS.map((ai) => {
    const own = groups.filter((group) => group.ai === ai);
    const got = own.filter((group) => group.state === "done");
    const cited = got.filter((group) => group.row.sources_ok === true);
    const count = (list, key) => list.filter((group) => group.row[key] === true).length;
    return {
      id: ai, label: AI_LABELS[ai], planned: own.length, got: got.length,
      waiting: own.filter((group) => group.state === "waiting").length, missed: own.filter((group) => group.state === "missed").length,
      name: { n: count(got, "named"), d: got.length }, cite: { n: count(cited, "cited"), d: cited.length },
      weeks: days >= COLLECTING_DAYS ? weekRanges.map((range) => {
        const inside = got.filter((group) => group.day >= range.from && group.day <= range.to);
        const insideCited = inside.filter((group) => group.row.sources_ok === true);
        return { from: range.from, to: range.to, name: { n: count(inside, "named"), d: inside.length }, cite: { n: count(insideCited, "cited"), d: insideCited.length } };
      }) : [],
    };
  });

  // 질문별 숫자와 펼쳐 보일 답: AI 마다 이름이 나온 최근 답 먼저(LIMITS.samples 개까지), 그다음 이름 없는 최근 답 하나.
  const sampleIds = [];
  auto.questions = questions.map((question) => {
    const item = { q: question, samples: [] };
    for (const ai of AI_IDS) {
      const got = done.filter((group) => group.ai === ai && group.question === question).sort(byNewest);
      const cited = got.filter((group) => group.row.sources_ok === true);
      item[ai] = {
        name: { n: got.filter((group) => group.row.named === true).length, d: got.length },
        cite: { n: cited.filter((group) => group.row.cited === true).length, d: cited.length },
      };
      const picked = [...got.filter((group) => group.row.named === true).slice(0, LIMITS.samples), ...got.filter((group) => group.row.named !== true).slice(0, 1)];
      for (const group of picked) {
        sampleIds.push(group.row.id);
        item.samples.push({
          ai, at: group.day, slot: group.slot, text: clip(answers?.[group.row.id] ?? "", LIMITS.answer), excerpt: String(group.row.excerpt ?? ""),
          sources: listOf(group.row.sources).filter((source) => typeof source?.url === "string").slice(0, LIMITS.sources)
            .map((source) => ({ url: source.url, domain: String(source.domain ?? "") })),
          named: group.row.named === true, cited: group.row.cited === true,
          brands: listOf(group.row.brands).filter((brand) => typeof brand === "string").slice(0, LIMITS.brands),
        });
      }
    }
    item.samples.sort((a, b) => Number(b.named) - Number(a.named) || byNewest({ day: a.at, slot: a.slot }, { day: b.at, slot: b.slot }));
    return item;
  });

  // 자주 나온 업체(답 하나에 한 번)와 출처로 많이 나온 사이트. 우리 업체 줄(me)을 함께 싣는다.
  auto.rivals = {};
  auto.sites = {};
  for (const engine of auto.engines) {
    const got = done.filter((group) => group.ai === engine.id);
    const brands = new Map();
    const sites = new Map();
    for (const group of got) {
      for (const brand of new Set(listOf(group.row.brands).filter((item) => typeof item === "string" && !namedIn(item, shown)))) brands.set(brand, (brands.get(brand) ?? 0) + 1);
      for (const host of new Set(listOf(group.row.sources).map((source) => hostOf(source?.url)).filter(Boolean))) sites.set(host, (sites.get(host) ?? 0) + 1);
    }
    const me = { name: shown[0] ?? "", n: engine.name.n, d: engine.got, me: true };
    auto.rivals[engine.id] = got.length ? [...topCounts(brands, engine.got), me].sort((a, b) => b.n - a.n || Number(Boolean(b.me)) - Number(Boolean(a.me))) : [];
    auto.sites[engine.id] = topCounts(sites, engine.cite.d);
  }

  // 조건이 바뀐 날: AI 가 답하는 판이 바뀐 날과, 질문이 늦게 들어온 날.
  for (const ai of AI_IDS) {
    let before = "";
    for (const group of done.filter((item) => item.ai === ai && item.row.model).sort((a, b) => -byNewest(a, b))) {
      if (before && group.row.model !== before) auto.changes.push({ d: group.day, t: `${AI_LABELS[ai]} 새 버전` });
      before = group.row.model;
    }
  }
  for (const question of questions) {
    const first = groups.filter((group) => group.question === question).reduce((day, group) => (group.day < day ? group.day : day), "9999-12-31");
    if (first !== "9999-12-31" && first > firstDay) auto.changes.push({ d: first, t: "질문 바꿈" });
  }
  auto.changes = [...new Map(auto.changes.map((change) => [`${change.d}\n${change.t}`, change])).values()].sort((a, b) => a.d.localeCompare(b.d));
  return { auto, sampleIds };
}

/** 충전 금액 상태 → 화면용. topup 은 https 주소일 때만 싣는다. */
export function balanceView(account, topup = "") {
  const state = ["low", "out"].includes(account?.state) ? account.state : "ok";
  let url = "";
  try {
    const parsed = new URL(String(topup));
    if (parsed.protocol === "https:" && !parsed.username && !parsed.password) url = parsed.href;
  } catch {
    url = "";
  }
  return { state, since: state === "out" && isDay(account?.out_since) ? account.out_since : "", topup: url };
}

// ───────── 찾는 이름을 바꿨을 때: 받아 둔 답을 새 이름으로 다시 판정한다

/**
 * 원문이 남아 있는 답(30일 보관 — 화면이 세는 28일을 덮는다)을 새 이름으로 다시 보고, 달라진 줄만 고친다. 고친 줄 수.
 * 이름을 바꾸거나 별칭을 더한 뒤에도 화면의 숫자가 '지금 찾는 이름'의 숫자이게 한다.
 */
export async function rejudgeNames({ store, propertyId, names, nowMs }) {
  const rows = await store.listAiAnswerRows(propertyId, addDays(kstDay(nowMs), -(WINDOW_DAYS - 1)));
  let changed = 0;
  await inPool(rows, 6, async (row) => {
    const text = String(row.answer ?? "");
    const named = namedIn(text, names);
    const excerpt = excerptOf(text, names);
    if (named === (row.named === true) && excerpt === String(row.excerpt ?? "")) return;
    if (await store.updateAiAsk(row.id, "done", { named, excerpt })) changed += 1;
  });
  return changed;
}

// ───────── 정기 실행

const LOCK_MARGIN_MS = 90_000; // 실행이 죽어 표를 놓지 못해도 이만큼 뒤에는 다른 실행이 쥘 수 있다

async function inPool(items, size, work) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next];
      next += 1;
      // eslint-disable-next-line no-await-in-loop
      await work(item);
    }
  }));
}

/**
 * 한 번의 실행: ① 30일 지난 원문을 비운다 ② 보내 둔 요청의 답을 받는다(조회는 값이 들지 않는다) ③ 충전 금액을 본다
 * ④ 켜진 곳의 이번 묶음(오전·오후)을 보내고, 실패가 확정된 요청을 한 번 다시 보낸다. 응답에는 건수와 고정 부호만 싣는다.
 * pollOnly = 답만 받는다(③④ 를 하지 않는다 — 한 번의 정기 실행에서 보내기는 한 번뿐이게, 뒤따르는 부름에 쓴다).
 * 한 번에 한 실행만 돈다(충전 금액 표의 run_until 을 쥔다): 겹쳐 돈 실행이 상한을 넘겨 보내지 않게. 쥐지 못하면 busy 로 답한다.
 * unsent = 보내야 하는데 이번에 보내지 못함(금액을 못 읽음 · 시간이 모자람) — 부르는 쪽이 다시 부른다.
 * pin = { day, slot }: 다시 보내 보는 부름이 처음 부름의 날짜·묶음을 알려 준다. 그 사이 정오·자정을 넘겼으면 보내지 않는다(다른 묶음을 대신 보내지 않게).
 * blocked = 켜진 곳의 질문 가운데 바깥으로 보낼 수 없어 뺀 것(업체 이름·주소·전화번호가 든 질문) — 조용히 빠지지 않게 수를 알린다.
 * idle = 켜져 있는데 보낼 질문이 하나도 없는 곳 · failed = 업체가 접수를 거절한 요청(다음 보내기 때 한 번 다시 보낸다).
 */
export async function runAiAuto({ store, vendor, nowMs = Date.now(), clock = () => Date.now(), budgetMs = 60_000, isSetupMissing = () => false, pollOnly = false, pin = null }) {
  const startedAt = clock();
  const over = () => clock() - startedAt >= budgetMs;
  const now = () => new Date(nowMs + Math.max(0, clock() - startedAt)).toISOString();
  const today = kstDay(nowMs);
  const slot = slotOf(nowMs);
  const from = addDays(today, -(WINDOW_DAYS - 1));
  const summary = {
    ready: true, configured: vendor?.configured === true, busy: false, day: today, slot, sites: 0, asked: 0, received: 0, failed: 0, missed: 0, waiting: 0, unsent: false,
    blocked: 0, idle: 0, balance: "ok", capped: 0, codes: {},
  };
  // 처음 부름과 다른 날짜·묶음이면 보내지 않는다.
  const moved = Boolean(pin) && (pin.day !== today || pin.slot !== slot);
  // 고정 부호만 센다(바깥 글이 응답에 섞이지 않게).
  const bump = (code) => { summary.codes[code] = (summary.codes[code] || 0) + 1; };
  const note = (error) => bump(error instanceof VendorError ? error.code : "vendor_no_response");

  // 설정 읽기: 묻는 곳 = 켜져 있고(수집을 멈춘 곳 제외) 찾는 이름이 있는 곳.
  const load = async () => {
    const [settings, properties, advertisers] = await Promise.all([store.listAiSettings(), store.listProperties(), store.listAdvertisers()]);
    const settingOf = new Map(settings.map((row) => [row.property_id, row]));
    const propertyOf = new Map(properties.map((row) => [row.id, row]));
    const advertiserOf = new Map(advertisers.map((row) => [row.id, String(row.name ?? "")]));
    const namesOf = (id) => listOf(settingOf.get(id)?.names).filter((item) => typeof item === "string" && item.trim());
    const guardOf = (id) => ({ host: propertyOf.get(id)?.site_host, extra: [advertiserOf.get(propertyOf.get(id)?.client_id)].filter(Boolean) });
    return { propertyOf, namesOf, guardOf, active: properties.filter((row) => row.paused !== true && settingOf.get(row.id)?.state === "on" && namesOf(row.id).length) };
  };
  let state;
  try {
    state = await load();
  } catch (error) {
    if (isSetupMissing(error)) return { ...summary, ready: false };
    throw error;
  }
  summary.sites = state.active.length;

  // ① 원문은 오늘까지 30일만 둔다. 업체 값이 없어도 한다(값을 지워 멈춘 뒤에도 원문은 비워진다).
  try {
    await store.clearAiAnswers(addDays(today, -(ANSWER_KEEP_DAYS - 1)));
  } catch {
    bump("internal");
  }
  if (!summary.configured) return summary;

  const lockUntil = new Date(nowMs + budgetMs + LOCK_MARGIN_MS).toISOString();
  if (!(await store.lockAiRun(new Date(nowMs).toISOString(), lockUntil))) return { ...summary, busy: true };
  try {
    // ② 열린 요청 정리. 제미나이는 업체 이름 칸을 주지 않는다: 그 홈페이지의 챗GPT 답에서 모은 업체 이름을 제미나이 답 글에서 찾아 적는다.
    //    그래서 챗GPT 답을 먼저 받고(이름 모음에 더한 뒤) 제미나이 답을 받는다.
    const open = await store.listOpenAiAsks();
    const openIds = [...new Set(open.map((ask) => ask.property_id))];
    const known = new Map(openIds.map((id) => [id, new Set()]));
    if (openIds.length) {
      for (const row of await store.listAiAsks(openIds, from)) {
        for (const brand of listOf(row.brands)) if (typeof brand === "string" && brand) known.get(row.property_id)?.add(brand);
      }
    }
    const judged = new Map(); // 이번에 답을 판정한 홈페이지 → 그때 쓴 찾는 이름
    const close = async (ask, expect, status) => {
      if (await store.updateAiAsk(ask.id, expect, { status, done_at: now() })) summary.missed += 1;
    };
    const handle = async (ask) => {
      const age = nowMs - Date.parse(String(ask.sent_at ?? ask.created_at ?? ""));
      if (ask.status === "queued") {
        // 줄만 있고 접수 번호가 없다: 보냈는지 알 수 없으므로 다시 보내지 않고, 10분이 지나면 닫는다.
        if (!(age < QUEUED_STALE_MS)) await close(ask, "queued", "missed");
        return;
      }
      // 보낸 뒤 48시간이 지나도 답을 받지 못했으면 닫는다 — 업체가 답하지 않거나 이번에 물을 시간이 없어도 이 판정은 한다.
      const expire = async () => {
        if (!(age < MISS_AFTER_MS)) await close(ask, "sent", "missed");
      };
      if (over()) return expire();
      let result;
      try {
        result = await vendor.get(ask.ai, ask.vendor_id);
      } catch (error) {
        note(error);
        return expire(); // 다음 실행에서 다시 본다
      }
      const sameId = typeof result.id === "string" ? result.id === ask.vendor_id : null;
      const sameText = comparable(result.keyword) ? !otherQuestion(result.keyword, ask.question) : null;
      if (sameId === false || sameText === false || (result.state === "done" && sameId === null && sameText === null)) {
        // 업체가 돌려준 일의 번호나 질문 글이 제 것과 다르다(또는 답은 왔는데 누구 것인지 견줄 것이 하나도 없다): 남의 답일 수 있어 적지 않는다.
        // 줄은 그대로 두고 부호로 알린다 — 업체 답의 모양이 바뀐 것이라면 코드를 고친 뒤 다시 받을 수 있다.
        bump("vendor_mismatch");
        return expire();
      }
      if (result.state === "waiting") return expire();
      // 접수된 뒤 답이 끝내 안 나온 것(업체가 확정한 실패 · 끝났다는데 읽을 답이 없음): 값은 접수할 때 이미 나갔다 — 다시 보내지 않고 닫는다.
      if (result.state !== "done") return close(ask, "sent", "missed");
      const property = state.propertyOf.get(ask.property_id);
      const names = state.namesOf(ask.property_id);
      judged.set(ask.property_id, JSON.stringify(names));
      // 판정과 보관은 같은 글로 한다(이름을 바꿨을 때 보관한 글로 다시 판정해도 같은 답이 나오게).
      const text = clip(plainAnswer(result.text), LIMITS.answer);
      const body = squeeze(text); // 답 글은 한 번만 다듬는다
      if (!body) return close(ask, "sent", "missed"); // 그림·링크뿐이라 다듬고 나니 남는 글이 없다: 받은 답으로 세지 않는다(다시 보내지도 않는다)
      const has = (name) => {
        const key = squeeze(name);
        return key.length >= 2 && body.includes(key);
      };
      const dictionary = known.get(ask.property_id) ?? new Set();
      const given = result.brands.map((brand) => clip(brand, 60)).filter(Boolean);
      const found = [...dictionary].filter((brand) => !given.includes(brand) && has(brand));
      for (const brand of given) dictionary.add(brand);
      // 출처 목록은 20개까지 둔다. 우리 홈페이지 주소를 앞에 둔다('출처로 쓰임'인데 목록에서 잘려 안 보이지 않게).
      const own = siteDomain(property?.site_host);
      const ours = (source) => {
        const host = hostOf(source?.url);
        return own.includes(".") && (host === own || host.endsWith(`.${own}`));
      };
      const sources = [...result.sources.filter(ours), ...result.sources.filter((source) => !ours(source))].slice(0, LIMITS.sources);
      try {
        const saved = await store.updateAiAsk(ask.id, "sent", {
          status: "done", done_at: now(), named: names.some(has), cited: sources.some(ours), sources_ok: result.sourcesOk === true,
          model: clip(result.model, 80), excerpt: excerptOf(text, names), answer: text, sources, brands: [...given, ...found].slice(0, LIMITS.brands),
        });
        if (saved) summary.received += 1;
      } catch {
        bump("internal"); // 줄은 '보냄'으로 남는다: 다음 부름이 다시 받는다(조회는 값이 들지 않는다)
      }
    };
    await inPool(open.filter((ask) => ask.status === "queued" || ask.ai === "chatgpt"), 6, handle);
    await inPool(open.filter((ask) => ask.status !== "queued" && ask.ai !== "chatgpt"), 6, handle);

    // 답을 받는 사이 관리자가 찾는 이름을 바꿨으면, 방금 옛 이름으로 판정한 답을 새 이름으로 다시 본다.
    if (judged.size) {
      state = await load();
      summary.sites = state.active.length;
      for (const [id, used] of judged) {
        // eslint-disable-next-line no-await-in-loop
        if (JSON.stringify(state.namesOf(id)) !== used) await rejudgeNames({ store, propertyId: id, names: state.namesOf(id), nowMs });
      }
    }

    // ③ 충전 금액 + ④ 보내기
    let account = await store.getAiAccount();
    // 지금 보내도 되는 것: 켜진 곳마다, 지금 질문 목록 가운데 바깥으로 보내도 되는 질문만(업체 이름·전화번호·이메일·홈페이지 주소가 든 질문은 보내지 않는다 —
    // 저장할 때도 막지만 여기서 한 번 더 본다). 보내는 묶음마다 바로 앞에서 다시 읽는다: 그 사이 관리자가 껐거나 질문·이름을 바꿨을 수 있다.
    const plan = async () => {
      state = await load();
      summary.sites = state.active.length;
      const rowsOf = state.active.length ? await store.loadSiteRows(state.active.map((row) => row.id)) : {};
      let blocked = 0;
      const lists = new Map(state.active.map((row) => {
        const all = [...(rowsOf[row.id]?.questions ?? [])].sort((a, b) => a.position - b.position).map((item) => String(item.question ?? ""))
          .filter((question) => question && lettersOf(question) <= LIMITS.question).slice(0, LIMITS.questions);
        const fine = all.filter((question) => !questionProblem(question, state.namesOf(row.id), state.guardOf(row.id)));
        blocked += all.length - fine.length;
        return [row.id, fine];
      }));
      // idle = 켜져 있는데 보낼 질문이 하나도 없는 곳(질문을 모두 지웠거나 모두 걸러짐).
      return { lists, blocked, idle: [...lists.values()].filter((list) => !list.length).length };
    };
    if (pollOnly) {
      // 답만 받는 부름: 보내지 않는다.
    } else if (moved || over()) {
      summary.unsent = state.active.length > 0; // 묶음이 지나 버렸거나, 받는 데 시간을 다 썼다
    } else {
      let { lists, blocked, idle } = await plan();
      summary.blocked = blocked;
      summary.idle = idle;
      const { active } = state;
      const questionList = (id) => lists.get(id) ?? [];
      const needCount = active.reduce((sum, row) => sum + (questionList(row.id).length ? questionList(row.id).length * AI_IDS.length * SLOTS.length + 2 : 0), 0); // 하루 치(다시 보내는 여유 2건 포함)
      let micro = null; // 가진 금액(100만분의 1달러)
      if (needCount > 0) {
        try {
          micro = Math.round((await vendor.balance()) * 1e6);
        } catch (error) {
          note(error);
          summary.unsent = true; // 금액을 모르면 보내지 않는다
        }
      }
      if (micro !== null) {
        const level = micro < needCount * PRICE_MICRO ? "out" : micro < needCount * 3 * PRICE_MICRO ? "low" : "ok";
        account = await store.saveAiAccount({
          balance: micro / 1e6, state: level, checked_at: now(),
          out_since: level === "out" ? (account?.state === "out" && isDay(account?.out_since) ? account.out_since : today) : null,
        });
        if (level !== "out") {
          const rows = await store.listAiAsks(active.map((row) => row.id), from);
          const originals = [];
          const retries = [];
          for (const property of active) {
            const own = rows.filter((row) => row.property_id === property.id);
            // 하루 상한은 '보낸 날'로 센다: 어제 요청을 오늘 다시 보낸 것(날짜 칸은 어제)도 오늘 보낸 것이다.
            const madeOn = (row) => {
              const ms = Date.parse(String(row.created_at ?? ""));
              return Number.isFinite(ms) ? kstDay(ms) : row.day;
            };
            let roomDay = DAY_CAP - own.filter((row) => madeOn(row) === today).length;
            let roomWindow = WINDOW_CAP - own.length;
            // 다시 보내기는 오늘 원래 요청(질문 × AI × 오전·오후)에 쓰고 남는 자리만 쓴다 — 지난 실패를 다시 보내느라 오늘 오후 질문이 밀리지 않게.
            let roomRetry = Math.max(0, DAY_CAP - questionList(property.id).length * AI_IDS.length * SLOTS.length)
              - own.filter((row) => row.attempt === 1 && madeOn(row) === today).length;
            const add = (list, row) => {
              if (roomDay <= 0 || roomWindow <= 0) {
                summary.capped += 1;
                return;
              }
              roomDay -= 1;
              roomWindow -= 1;
              list.push({ property_id: property.id, ...row });
            };
            const has = new Set(own.map((row) => `${groupKey(row)}\n${row.attempt}`));
            for (const question of questionList(property.id)) {
              for (const ai of AI_IDS) {
                if (!has.has(`${today}\n${slot}\n${ai}\n${question}\n0`)) add(originals, { day: today, slot, ai, question, attempt: 0 });
              }
            }
            // 실패가 확정된 원래 요청(48시간 안, 지금 질문 목록의 것)만 한 번 다시 보낸다.
            for (const row of own) {
              // 접수 번호가 있는 줄은 업체가 한 번 받은 것이다(값이 나갔다): 다시 보내지 않는다.
              if (row.status !== "failed" || row.attempt !== 0 || row.vendor_id || has.has(`${groupKey(row)}\n1`)) continue;
              if (!questionList(property.id).includes(row.question) || !(nowMs - Date.parse(String(row.created_at ?? "")) < MISS_AFTER_MS)) continue;
              if (roomRetry <= 0) {
                summary.capped += 1;
                continue;
              }
              roomRetry -= 1;
              add(retries, { day: row.day, slot: row.slot, ai: row.ai, question: row.question, attempt: 1 });
            }
          }
          // 가진 금액으로 보낼 수 있는 만큼만(원래 요청 먼저). 하루 치가 있는지는 위에서 봤다 — 여기서 잘리는 것은 다시 보내기다.
          const affordable = Math.floor(micro / PRICE_MICRO);
          const wanted = [...originals, ...retries];
          summary.capped += Math.max(0, wanted.length - affordable);
          wanted.length = Math.min(wanted.length, affordable);

          const record = (result) => store.updateAiAsk(result.id, "queued", result.failed
            ? { status: "failed", done_at: now() }
            : { status: "sent", vendor_id: result.vendorId, cost: result.cost, sent_at: now() });
          // 이 실행이 쥔 표가 풀리기 30초 전부터는 접수시키지 않는다(표가 풀린 뒤에 다른 실행과 겹쳐 보내지 않게).
          const tooLate = () => clock() - startedAt >= budgetMs + LOCK_MARGIN_MS - 30_000;
          // 한 번에 접수시키는 묶음: AI 별로, 100개까지, 그리고 글자·숫자가 같은 질문은 한 묶음에 하나만
          // (오늘 것과 어제 것을 다시 보내는 것이 같은 질문이면 따로 보낸다 — 업체 답에서 어느 것이 누구 것인지 헷갈리지 않게).
          // 순서: 모든 AI 의 원래 요청을 먼저, 다시 보내기는 맨 뒤(시간이 모자라도 오늘 질문이 먼저 나가게).
          const batches = [0, 1].flatMap((attempt) => AI_IDS.map((ai) => ({ ai, attempt }))).flatMap(({ ai, attempt }) => {
            const groups = [];
            for (const row of wanted.filter((item) => item.ai === ai && item.attempt === attempt)) {
              const key = questionKey(row.question);
              let group = groups.find((item) => item.rows.length < 100 && !item.keys.has(key));
              if (!group) {
                group = { ai, rows: [], keys: new Set() };
                groups.push(group);
              }
              group.rows.push(row);
              group.keys.add(key);
            }
            return groups;
          });
          for (const { ai, rows: batch } of batches) {
            {
              // 묶음마다 바로 앞에서 다시 본다: 시간이 남았는가(이 실행이 쥔 표가 살아 있는 동안만 보낸다) · 그 사이 꺼지거나 질문이 바뀌지 않았는가.
              // (금액을 읽고 상한을 세는 사이에도 바뀔 수 있으므로 첫 묶음부터 다시 읽는다.)
              // eslint-disable-next-line no-await-in-loop
              ({ lists, blocked, idle } = await plan());
              summary.blocked = Math.max(summary.blocked, blocked);
              summary.idle = Math.max(summary.idle, idle);
              if (over()) {
                summary.unsent = true;
                break;
              }
              const part = batch.filter((row) => (lists.get(row.property_id) ?? []).includes(row.question));
              // 상한을 센 뒤에 질문·켜짐이 바뀌었다: 바뀌기 전 것은 보내지 않고, 바뀐 뒤 것은 이번에 세지 않았다 → 못 보낸 것이 있다고 알려 다시 부르게 한다.
              if (part.length < batch.length) summary.unsent = true;
              if (!part.length) continue;
              // 보낼 묶음만 줄로 만든다(만들어만 두고 못 보낸 줄이 남지 않게). 만든 시각은 이 실행의 시계로 적는다.
              // 다른 실행이 먼저 만든 요청은 돌아오지 않는다(= 여기서 보내지 않는다).
              // eslint-disable-next-line no-await-in-loop
              const made = await store.insertAiAsks(part.map((row) => ({ ...row, created_at: now() })));
              if (!made.length) continue;
              // 줄을 만드는 사이에도 꺼지거나 질문이 바뀌었을 수 있다: 접수시키기 바로 앞에서 한 번 더 읽고, 빠진 것은 접수시키지 않는다.
              // 이 읽기가 실패하면(DB 가 잠깐 답하지 않음) 방금 읽은 것대로 보낸다 — 줄만 만들고 보내지 않으면 그 질문들이 이번 묶음에서 통째로 빠진다.
              let reread = true;
              try {
                // eslint-disable-next-line no-await-in-loop
                ({ lists, blocked, idle } = await plan());
                summary.blocked = Math.max(summary.blocked, blocked);
                summary.idle = Math.max(summary.idle, idle);
              } catch {
                reread = false;
                bump("internal");
              }
              const cancel = async (rows) => {
                // 접수시키지 않았으니 '받지 않음'으로 닫는다(값은 나가지 않았다. 여전히 보낼 질문이면 다음 보내기 때 한 번 다시 보낸다).
                for (const row of rows) {
                  // eslint-disable-next-line no-await-in-loop
                  await store.updateAiAsk(row.id, "queued", { status: "failed", done_at: now() }).catch(() => {});
                }
              };
              // 읽기가 도중에 끊겼어도(설정은 새로 읽었는데 질문 목록은 못 읽음) 새로 읽은 켜짐·이름·주소로 한 번 더 거른다.
              const live = new Set(state.active.map((row) => row.id));
              const fine = (row) => live.has(row.property_id) && (lists.get(row.property_id) ?? []).includes(row.question)
                && !questionProblem(row.question, state.namesOf(row.property_id), state.guardOf(row.property_id));
              let go = made.filter(fine);
              // 다시 읽기가 끊겼을 때만: 새로 읽힌 이름·주소에 걸려 빠진 줄을 '막힌 질문'으로 센다(질문 목록을 못 읽어 위에서 세지 못했다).
              // 다시 읽기가 됐으면 위에서 센 것이 맞다 — 그 사이 지운 질문까지 막힌 것으로 세지 않는다.
              if (!reread) {
                summary.blocked = Math.max(summary.blocked, made.filter((row) => live.has(row.property_id)
                  && questionProblem(row.question, state.namesOf(row.property_id), state.guardOf(row.property_id))).length);
              }
              if (tooLate()) go = []; // 줄을 만들고 다시 읽는 데 시간이 다 갔다: 이 실행이 쥔 표가 풀리기 전에 멈춘다
              // eslint-disable-next-line no-await-in-loop
              await cancel(made.filter((item) => !go.includes(item)));
              if (go.length && tooLate()) {
                // 닫는 사이 시간이 다 갔다: 남은 줄도 접수시키지 않고 닫는다(만들기만 한 줄로 남아 '못 받음'이 되지 않게).
                // eslint-disable-next-line no-await-in-loop
                await cancel(go);
                go = [];
              }
              if (go.length < made.length) summary.unsent = true; // 만들고도 보내지 않은 줄이 있다: 다시 부르게 한다
              if (tooLate()) break;
              if (!go.length) continue;
              let results;
              try {
                // eslint-disable-next-line no-await-in-loop
                results = await vendor.post(ai, go.map((row) => ({ id: row.id, question: row.question })));
              } catch (error) {
                note(error);
                continue; // 접수됐는지 알 수 없다: 줄은 그대로 두고, 10분 뒤 '못 받음'으로 닫힌다(다시 보내지 않는다)
              }
              const unsaved = [];
              for (const result of results) {
                if (result.unknown) {
                  // 접수됐는지 알 수 없다: 위와 같다. 업체 답이 앞뒤가 안 맞은 것이면 그렇게 알린다.
                  if (result.mismatch) bump("vendor_mismatch");
                  else note(null);
                  continue;
                }
                // 업체의 거절은 답을 본 즉시 센다(적다가 실패해도 거절이 있었다는 사실은 알린다).
                if (result.failed) summary.failed += 1;
                try {
                  // eslint-disable-next-line no-await-in-loop
                  if ((await record(result)) && !result.failed) summary.asked += 1;
                } catch {
                  unsaved.push(result); // 한 줄의 저장 실패가 나머지 접수 번호를 막지 않는다
                }
              }
              // 접수 번호를 적지 못한 줄은 한 번 더 적어 본다. 그래도 안 되면 10분 뒤 '못 받음'으로 닫힌다(다시 보내지는 않는다).
              for (const result of unsaved) {
                try {
                  // eslint-disable-next-line no-await-in-loop
                  if ((await record(result)) && !result.failed) summary.asked += 1;
                } catch {
                  bump("internal");
                }
              }
            }
          }
        }
      }
    }
    summary.balance = ["low", "out"].includes(account?.state) ? account.state : "ok";
    // 아직 끝나지 않은 요청(만들기만 한 줄 + 답을 기다리는 줄). 남아 있으면 부르는 쪽이 잠시 뒤 다시 부른다.
    summary.waiting = (await store.listOpenAiAsks()).length;
  } finally {
    try {
      await store.unlockAiRun(lockUntil);
    } catch {
      // 놓지 못해도 run_until 이 지나면 풀린다
    }
  }
  return summary;
}
