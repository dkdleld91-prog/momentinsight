// 구글 서치콘솔 읽기 전용 연결. 확정(final) 자료만 돌려준다.
// 연결 방식은 둘이다: ① 서비스 계정 열쇠 ② 구글 계정 연결(사람 계정 하나를 읽기 전용으로 연결한 값, authorized_user).
// ②는 서치콘솔이 새 서비스 계정을 사용자로 받아 주지 않을 때(구글 쪽 오류, 2026-12-24 실제로 겪음) 쓴다.
// ②로 연결한 계정은 그 계정이 볼 수 있는 사이트를 모두 읽을 수 있다. 어느 사이트를 읽을지는 핸들러가 등록된 홈페이지로만 고른다.
// 원칙: 모르면 지어내지 않는다. 열쇠·토큰·구글이 보낸 글은 오류에 넣지 않고 고정 문구만 쓴다.
// 다른 서버로 보낼 수 없게 주소는 고정이고, 넘기라는 답(redirect)은 따라가지 않는다.
//
// 실제 구글 자료로 아직 확인하지 못한 가정과, 틀렸을 때 고칠 곳:
// 1) AI 날짜별 답도 속성 기준(byProperty)으로 센다 → 아니면 bad_response 가 난다. DAILY_AGGREGATION 과 readDays() 를 고친다.
// 2) 평균 순위는 반올림 안 된 숫자로 온다 → 자릿수가 고정돼 와도 받은 그대로 돌려준다. 다듬으려면 readNumbers() 의 position 한 줄.
// 3) '제한된' 권한으로 숫자를 읽을 수 있다 → 아니면 permission_denied 가 난다. 코드가 아니라 안내서의 권한 단계와 PERMISSIONS 를 쓰는 쪽을 고친다.
import { createPrivateKey, sign } from "node:crypto";

const SCOPE = "https://www.googleapis.com/auth/webmasters.readonly";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const API_URL = "https://www.googleapis.com/webmasters/v3";
const TIME_ZONE = "America/Los_Angeles"; // 구글 날짜의 기준
const DAILY_AGGREGATION = "byProperty";
const ROW_LIMIT = 25000;
const MAX_PAGES = 10;
const RECENT_DAYS = 14;
const HISTORY_DAYS = 480; // 구글 보관 기간(16개월)
const TOKEN_MARGIN_MS = 5 * 60 * 1000;
const RETRY_WAIT_MS = 1000;

// 구글 AI 자료가 시작된 날. 이보다 앞은 구글에도 없다.
export const AI_FIRST_DAY = "2026-05-18";

const PERMISSIONS = {
  siteOwner: "owner",
  siteFullUser: "full",
  siteRestrictedUser: "restricted",
  siteUnverifiedUser: "unverified",
};

const ITEM_KINDS = {
  query: { dimension: "query", scope: "all" },
  page: { dimension: "page", scope: "all" },
  ai_page: { dimension: "page", scope: "ai" }, // AI 는 검색어를 주지 않아 쪽만 묻는다
};

// ───────── 오류: 부호와 고정 문구만. 원래 오류나 구글 답은 달지 않는다.

const MESSAGES = {
  not_configured: "구글 연결 설정이 없거나 모양이 다릅니다.",
  auth_failed: "구글이 연결한 계정의 로그인을 받아 주지 않았습니다.",
  permission_denied: "이 사이트의 숫자를 볼 권한이 없습니다.",
  not_found: "구글에 등록된 사이트 주소와 다릅니다.",
  quota: "구글 사용 한도를 넘었습니다.",
  timeout: "구글이 제한 시간 안에 답하지 않았습니다.",
  bad_response: "구글 답의 모양이 예상과 다릅니다.",
  network: "구글 서버에서 답을 받지 못했습니다.",
};
const API_OFF = "구글 클라우드에서 Search Console API가 꺼져 있습니다.";

export class SearchConsoleError extends Error {
  constructor(code, message = MESSAGES[code]) {
    super(message);
    this.name = "SearchConsoleError";
    this.code = code;
  }
}

const badResponse = () => new SearchConsoleError("bad_response");

// ───────── 날짜(YYYY-MM-DD, 구글 기준 태평양 시간)

const isDay = (value) => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
};

const addDays = (day, count) => new Date(Date.parse(`${day}T00:00:00Z`) + count * 86400000).toISOString().slice(0, 10);

const googleToday = (ms) => {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(ms));
  return ["year", "month", "day"].map((type) => parts.find((part) => part.type === type).value).join("-");
};

const earlier = (a, b) => (a < b ? a : b);
const later = (a, b) => (a > b ? a : b);

// ───────── 열쇠와 서명

// 구글 계정 연결 값의 모양. 연결 도구가 만든 값만 받는다(빈칸·줄바꿈이 섞인 값은 옮기다 깨진 것이다).
// 연결 도구가 받아 저장하는 모양보다 좁으면 안 된다 — 도구가 만든 값을 서버가 '설정 없음'으로 버리게 된다.
// (도구: 클라이언트 ID 와 계정 주소는 아래와 같은 식, 비밀값 8~256자, 연결 값 16~2048자)
const CLIENT_ID = /^\d{4,30}-[A-Za-z0-9]{8,80}\.apps\.googleusercontent\.com$/;
const SECRET_TEXT = /^[\x21-\x7e]{8,2048}$/;
// 계정 주소: 전체 6~254자, 앞부분 1~64자, 라벨 1~63자(개수 제한 없음), 끝 라벨은 영문 2~24자.
const USER_EMAIL = /^(?=.{6,254}$)[A-Za-z0-9._%+-]{1,64}@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,24}$/;

// 구글 계정 연결(authorized_user). account 는 연결한 사람 계정 주소다 — 서치콘솔에 사용자로 더할 주소로 화면에 보인다.
function readUser(key) {
  const { client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, account } = key;
  if (typeof clientId !== "string" || !CLIENT_ID.test(clientId)) return null;
  if (![clientSecret, refreshToken].every((value) => typeof value === "string" && SECRET_TEXT.test(value))) return null;
  if (typeof account !== "string" || !USER_EMAIL.test(account) || /\.gserviceaccount\.com$/i.test(account)) return null;
  return { kind: "user", email: account, clientId, clientSecret, refreshToken };
}

// 연결 설정 JSON 글자 또는 그것을 base64 로 싼 글자. 서비스 계정 열쇠와 구글 계정 연결 값, 두 모양만 받는다.
// 하나라도 이상하면 이유 없이 null 이다.
function readCredentials(input) {
  try {
    const text = String(input ?? "").trim();
    const key = JSON.parse(text.startsWith("{") ? text : Buffer.from(text, "base64").toString("utf8"));
    if (key?.type === "authorized_user") return readUser(key);
    if (key?.type !== "service_account") return null;
    if (typeof key.client_email !== "string" || !/^[^@\s]+@[^@\s]+\.gserviceaccount\.com$/.test(key.client_email)) return null;
    // 환경값에 옮기며 줄바꿈이 글자 "\n" 으로 남은 열쇠도 받는다.
    const privateKey = createPrivateKey(String(key.private_key).replaceAll("\\n", "\n"));
    if (privateKey.asymmetricKeyType !== "rsa" || privateKey.asymmetricKeyDetails.modulusLength < 2048) return null;
    const keyId = typeof key.private_key_id === "string" ? key.private_key_id : "";
    return { kind: "service", email: key.client_email, privateKey, keyId };
  } catch {
    return null;
  }
}

const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");

function signedAssertion({ email, privateKey, keyId }, nowMs) {
  const iat = Math.floor(nowMs / 1000) - 30; // 구글보다 조금 빠른 시계를 견딘다
  const header = { alg: "RS256", typ: "JWT", ...(keyId ? { kid: keyId } : {}) };
  // 받는 곳은 열쇠 파일의 token_uri 를 믿지 않고 항상 구글로 고정한다.
  const claims = { iss: email, scope: SCOPE, aud: TOKEN_URL, iat, exp: iat + 3600 };
  const input = `${encode(header)}.${encode(claims)}`;
  return `${input}.${sign("RSA-SHA256", Buffer.from(input), privateKey).toString("base64url")}`;
}

// ───────── 구글 오류 분류. 구글이 준 글은 여기서 분류에만 쓰고 버린다.

function readGoogleError(text) {
  let error = null;
  try { error = JSON.parse(text)?.error; } catch { /* 본문이 JSON 이 아니면 상태 번호로만 분류한다 */ }
  const list = (value) => (Array.isArray(value) ? value : []);
  return {
    reasons: [...list(error?.errors), ...list(error?.details)].map((item) => item?.reason).concat(error?.status),
    message: typeof error?.message === "string" ? error.message : "",
  };
}

function classifyApiError(status, text) {
  const { reasons, message } = readGoogleError(text);
  const has = (...names) => names.some((name) => reasons.includes(name));
  if (has("accessNotConfigured", "SERVICE_DISABLED")) return new SearchConsoleError("auth_failed", API_OFF);
  if (status === 429 || has("rateLimitExceeded", "userRateLimitExceeded", "quotaExceeded", "dailyLimitExceeded", "RATE_LIMIT_EXCEEDED", "RESOURCE_EXHAUSTED")) return new SearchConsoleError("quota");
  if (status >= 500) return new SearchConsoleError("network");
  if (status === 401 || has("ACCESS_TOKEN_SCOPE_INSUFFICIENT") || /insufficient authentication scopes/i.test(message)) return new SearchConsoleError("auth_failed");
  if (status === 403) return new SearchConsoleError("permission_denied");
  if (status === 404 || (status === 400 && /site ?url|valid search console site/i.test(message))) return new SearchConsoleError("not_found");
  return badResponse();
}

function classifyTokenError(status) {
  if (status === 429) return new SearchConsoleError("quota");
  return new SearchConsoleError(status >= 500 ? "network" : "auth_failed");
}

// ───────── 답 읽기. 하나라도 이상하면 통과시키지 않는다.

const isCount = (value) => Number.isSafeInteger(value) && value >= 0;

function readNumbers(row, scope) {
  const { impressions, clicks, position } = row ?? {};
  if (!isCount(impressions) || !isCount(clicks) || clicks > impressions) throw badResponse();
  if (scope === "ai") {
    // AI 답에는 순위가 없다. 순위가 왔으면 AI 숫자가 맞는지 알 수 없다.
    if ((position ?? null) !== null) throw badResponse();
    return { impressions, clicks, position: null };
  }
  if (impressions === 0) return { impressions, clicks, position: null }; // 0위가 아니라 없음이다
  if (!Number.isFinite(position) || position < 0) throw badResponse();
  return { impressions, clicks, position };
}

function readRows(body) {
  if (body.rows !== undefined && !Array.isArray(body.rows)) throw badResponse();
  return body.rows ?? [];
}

// 날짜별 답. 날짜가 아니거나, 물은 기간 밖이거나, 겹치면 거절한다.
function readDays(body, { start, end, scope }) {
  const rows = readRows(body).map((row) => ({ day: row?.keys?.[0], ...readNumbers(row, scope) }));
  if (rows.some(({ day }) => !isDay(day) || day < start || day > end)) throw badResponse();
  if (new Set(rows.map(({ day }) => day)).size !== rows.length) throw badResponse();
  if (rows.length && body.responseAggregationType !== DAILY_AGGREGATION) throw badResponse();
  const firstIncomplete = body.metadata?.first_incomplete_date ?? null;
  if (firstIncomplete !== null && !isDay(firstIncomplete)) throw badResponse();
  rows.sort((a, b) => (a.day < b.day ? -1 : 1));
  return { rows, lastDay: rows.at(-1)?.day ?? null, firstIncomplete };
}

// ───────── 확정일 정하기: 어느 날까지가 확정 자료인지.
// finalThrough: 마지막 확정 줄 기준의 보수적인 날(모르거나 줄이 없으면 null).
// firstIncomplete: 구글이 "아직 집계 중"이라고 알린 첫날(두 답이 다르면 이른 쪽, 알리지 않았으면 null).
// unsure: 답의 앞뒤가 안 맞아 모르는 경우만 true. 줄이 없어서 finalThrough 가 null 인 것은 false 다.
// 화면 기간의 끝(제품 규칙)은 이 값들로 collect.mjs 가 정한다.

const UNSURE = Object.freeze({ finalThrough: null, firstIncomplete: null, unsure: true });

async function findFinalThrough(readRange, today, firstDay) {
  const from = later(addDays(today, -RECENT_DAYS), firstDay);
  const final = await readRange(from, today, "final");
  const recent = await readRange(from, today, "all"); // 확정 전까지 포함
  if (contradicts(final, from, today, true) || contradicts(recent, from, today, false)) return UNSURE;
  // 구글이 "아직 집계 중"이라고 알린 첫날. 두 답이 다르면 이른 쪽.
  const told = [final, recent].map((reply) => reply.firstIncomplete).filter(Boolean).sort()[0];
  // 확정 답은 비었는데 최근 답에는 줄이 있는 경우. 그 줄이 모두 구글이 알린 '집계 중' 날부터라면 앞뒤가 맞는다
  // (노출이 오래 없다가 다시 생긴 작은 사이트 — 알린 날의 전날까지가 확정이다). 알림이 없거나 알린 날보다 앞선 줄이
  // 있으면, 그 줄이 확정 전인지 확정 답에서 빠진 것인지 알 수 없다.
  if (!final.lastDay && recent.lastDay && (!told || recent.rows[0].day < told)) return UNSURE;
  // 두 답이 어긋난다: 한쪽이 '집계 중'이라고 알린 날(이른 쪽)이나 그 뒤에 확정 줄이 있다. 어느 쪽이 맞는지 알 수 없다.
  if (told && final.lastDay && final.lastDay >= told) return UNSURE;
  const beforeIncomplete = told ? addDays(told, -1) : null;
  let lastDay = final.lastDay;
  if (!lastDay && !beforeIncomplete) {
    // 최근 노출이 없는 작은 사이트. 지난 자료에서 마지막 확정 줄을 찾으면 그날까지는 확정이다.
    const oldest = later(addDays(today, -HISTORY_DAYS), firstDay);
    const history = await readRange(oldest, today, "final");
    if (contradicts(history, oldest, today, true)) return UNSURE;
    lastDay = history.lastDay;
  }
  // 여기까지 오면 확정 줄은 알린 날보다 앞이다. 그래도 둘 중 이른 쪽을 쓴다(확정 전 숫자가 섞이지 않게).
  const finalThrough = !lastDay || !beforeIncomplete ? lastDay ?? beforeIncomplete : earlier(lastDay, beforeIncomplete);
  return { finalThrough, firstIncomplete: told ?? null, unsure: false };
}

// 답의 앞뒤가 안 맞는가: 미확정 시작일이 물은 기간 밖이거나, 확정 답인데 오늘이나 미확정이라고 알린 날의 줄이 있다.
function contradicts({ lastDay, firstIncomplete }, start, today, isFinal) {
  if (firstIncomplete && (firstIncomplete < start || firstIncomplete > today)) return true;
  return isFinal && lastDay !== null && (lastDay >= today || (firstIncomplete !== null && lastDay >= firstIncomplete));
}

// ───────── 사이트 주소

const HOST = "(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z0-9-]{2,63}";
const SITE_PATTERN = new RegExp(`^(?:sc-domain:(${HOST})|https?://(${HOST})/[\\w.~%/-]{0,250})$`);

// 다루는 주소는 sc-domain:도메인 과 https://호스트/경로 · http://호스트/경로 뿐이다. 그 밖(유튜브·틱톡 등)은 null.
// 어느 속성을 고를지(첫 주소만, 도메인 → https → http)는 핸들러의 findGoogleSite 가 정한다.
function parseSite(site) {
  const match = typeof site === "string" ? SITE_PATTERN.exec(site) : null;
  if (!match) return null;
  return { site, kind: match[1] ? "domain" : "prefix", host: match[1] ?? match[2] };
}

// ───────── 연결

export function createSearchConsole({
  credentials,
  fetchImpl = fetch,
  now = () => Date.now(),
  timeoutMs = 15_000, // 요청 하나의 제한
  sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
} = {}) {
  const account = readCredentials(credentials);
  let token = null; // { value, expiresAt } — 이 인스턴스 안에만 둔다
  let tokenRequest = null;

  // 부르는 쪽이 준 끝 시각(deadlineMs, 이 모듈의 now() 기준 절대 시각). 없으면 끝이 없다.
  const untilOf = (deadlineMs) => (Number.isFinite(deadlineMs) ? deadlineMs : Infinity);

  // 요청 한 번. 시간 제한은 본문을 다 읽을 때까지다. 원래 오류에는 요청 내용이 딸려 올 수 있어 버린다.
  // 끝 시각이 가까우면 남은 시간만 기다리고, 이미 지났으면 보내지 않는다.
  async function fetchOnce(url, init, until) {
    const wait = Math.min(timeoutMs, until - now());
    if (!(wait > 0)) throw new SearchConsoleError("timeout");
    const controller = new AbortController();
    let timer;
    const limit = new Promise((_, reject) => {
      timer = setTimeout(() => { reject(new SearchConsoleError("timeout")); controller.abort(); }, wait);
    });
    const work = async () => {
      const response = await fetchImpl(url, { ...init, redirect: "error", signal: controller.signal });
      return { status: response.status, text: await response.text() };
    };
    try {
      return await Promise.race([work(), limit]);
    } catch (error) {
      const timedOut = error instanceof SearchConsoleError || error?.name === "TimeoutError";
      throw new SearchConsoleError(timedOut ? "timeout" : "network");
    } finally {
      clearTimeout(timer);
    }
  }

  // 429 와 5xx 만 한 번 더 묻는다. 다시 물을 시간이 끝 시각 안에 남아 있을 때만.
  async function send(url, makeInit, classify, until) {
    for (let attempt = 1; ; attempt += 1) {
      const { status, text } = await fetchOnce(url, await makeInit(), until);
      if (status >= 200 && status < 300) {
        let body = null;
        try { body = JSON.parse(text); } catch { /* 아래에서 모양 오류로 알린다 */ }
        if (!body || typeof body !== "object" || Array.isArray(body)) throw badResponse();
        return body;
      }
      if (attempt > 1 || (status !== 429 && status < 500) || now() + RETRY_WAIT_MS >= until) throw classify(status, text);
      await sleep(RETRY_WAIT_MS);
    }
  }

  async function requestToken(until) {
    const body = await send(TOKEN_URL, () => ({
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      // 구글 계정 연결은 저장해 둔 연결 값으로, 서비스 계정은 열쇠로 서명한 글로 토큰을 받는다. 받는 곳은 둘 다 같은 고정 주소다.
      body: new URLSearchParams(account.kind === "user"
        ? { grant_type: "refresh_token", client_id: account.clientId, client_secret: account.clientSecret, refresh_token: account.refreshToken }
        : { grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: signedAssertion(account, now()) }).toString(),
    }), classifyTokenError, until);
    if (typeof body.access_token !== "string" || !body.access_token) throw badResponse();
    const seconds = Number.isFinite(body.expires_in) ? body.expires_in : 3600;
    token = { value: body.access_token, expiresAt: now() + seconds * 1000 };
    return token.value;
  }

  // 만료 5분 전까지 다시 쓴다. 동시에 불러도 한 번만 받는다.
  async function accessToken(until) {
    if (token && now() < token.expiresAt - TOKEN_MARGIN_MS) return token.value;
    tokenRequest ??= requestToken(until).finally(() => { tokenRequest = null; });
    return tokenRequest;
  }

  async function api(path, query, deadlineMs) {
    if (!account) throw new SearchConsoleError("not_configured");
    const until = untilOf(deadlineMs);
    return send(`${API_URL}${path}`, async () => ({
      method: query ? "POST" : "GET",
      headers: {
        authorization: `Bearer ${await accessToken(until)}`,
        accept: "application/json",
        ...(query ? { "content-type": "application/json" } : {}),
      },
      ...(query ? { body: JSON.stringify(query) } : {}),
    }), (status, text) => {
      if (status === 401) token = null; // 다음 호출이 새 토큰을 받게 한다
      return classifyApiError(status, text);
    }, until);
  }

  // 숫자를 묻는 모든 조회가 지나는 곳.
  function search(site, { start, end, scope, dimension, dataState = "final", startRow = 0, deadlineMs }) {
    return api(`/sites/${encodeURIComponent(site)}/searchAnalytics/query`, {
      startDate: start,
      endDate: end,
      dimensions: [dimension],
      type: "web",
      scope: scope === "ai" ? "generativeAi" : "overall",
      dataState,
      rowLimit: ROW_LIMIT,
      startRow,
    }, deadlineMs);
  }

  function checkRequest({ site, start, end }) {
    if (!account) throw new SearchConsoleError("not_configured");
    if (!parseSite(site)) throw new SearchConsoleError("not_found");
    if (!isDay(start) || !isDay(end) || start > end) throw new TypeError("start 와 end 는 YYYY-MM-DD 이고 start 가 앞이어야 합니다.");
  }

  // 세 함수 모두 선택 인자 deadlineMs(끝 시각)를 받는다. 넘기면 그 시각을 넘겨 기다리거나 다시 묻지 않는다(timeout).
  async function listSites({ deadlineMs } = {}) {
    const body = await api("/sites", undefined, deadlineMs);
    if (body.siteEntry !== undefined && !Array.isArray(body.siteEntry)) throw badResponse();
    return (body.siteEntry ?? []).flatMap((entry) => {
      const parsed = parseSite(entry?.siteUrl);
      if (!parsed) return [];
      const permission = Object.hasOwn(PERMISSIONS, entry.permissionLevel) ? PERMISSIONS[entry.permissionLevel] : "unknown";
      return [{ ...parsed, permission }];
    });
  }

  // 확정일까지만 묻는다. finalThrough 가 null 이면(모르거나 줄이 없음) 줄도 돌려주지 않는다.
  // 돌려주는 것: { rows, finalThrough, firstIncomplete, googleToday, unsure } — 뜻은 findFinalThrough 위의 설명과 같다.
  async function queryDaily({ site, start, end, scope, deadlineMs }) {
    checkRequest({ site, start, end });
    if (scope !== "all" && scope !== "ai") throw new TypeError("scope 는 all 또는 ai 여야 합니다.");
    const readRange = async (from, to, dataState) => readDays(
      await search(site, { start: from, end: to, scope, dimension: "date", dataState, deadlineMs }),
      { start: from, end: to, scope },
    );
    const firstDay = scope === "ai" ? AI_FIRST_DAY : "0000-00-00";
    const today = googleToday(now());
    const found = await findFinalThrough(readRange, today, firstDay);
    const { finalThrough } = found;
    if (!finalThrough) return { rows: [], ...found, googleToday: today };
    const [from, to] = [later(start, firstDay), earlier(end, finalThrough)];
    if (from > to) return { rows: [], ...found, googleToday: today };
    const { rows, firstIncomplete } = await readRange(from, to, "final");
    // 확정된 기간만 물었는데 그 안에 미확정 날이 있다는 답은 앞뒤가 안 맞는다.
    if (firstIncomplete && firstIncomplete <= to) return { rows: [], ...UNSURE, googleToday: today };
    return { rows, ...found, googleToday: today };
  }

  // 구글은 클릭 많은 순으로 주므로, 노출 큰 순으로 고르려면 끝까지 받아야 한다. 빈 쪽이 올 때까지 넘긴다(공식 안내).
  async function queryItems({ site, start, end, kind, limit = 100, deadlineMs }) {
    checkRequest({ site, start, end });
    if (!Object.hasOwn(ITEM_KINDS, kind)) throw new TypeError("kind 는 query, page, ai_page 중 하나여야 합니다.");
    if (!Number.isInteger(limit) || limit < 1) throw new TypeError("limit 는 1 이상의 정수여야 합니다.");
    const { dimension, scope } = ITEM_KINDS[kind];
    const from = scope === "ai" ? later(start, AI_FIRST_DAY) : start;
    if (from > end) return [];
    const items = new Map();
    for (let page = 0, startRow = 0; ; page += 1) {
      const rows = readRows(await search(site, { start: from, end, scope, dimension, startRow, deadlineMs }));
      if (!rows.length) break;
      if (page === MAX_PAGES) throw badResponse(); // 25만 줄이 넘으면 다 받았다고 할 수 없다
      for (const row of rows) {
        const name = row?.keys?.[0];
        if (typeof name !== "string" || !name) throw badResponse();
        const numbers = readNumbers(row, scope);
        // 쪽을 넘기는 사이 순서가 바뀌면 같은 줄이 다시 올 수 있다. 한 번만 센다.
        if (!items.has(name)) items.set(name, { name, ...numbers });
      }
      startRow += rows.length;
    }
    return [...items.values()]
      .sort((a, b) => b.impressions - a.impressions || b.clicks - a.clicks || (a.name < b.name ? -1 : 1))
      .slice(0, limit);
  }

  // account: 서치콘솔에 사용자로 더할 주소. 서비스 계정이면 열쇠의 client_email, 구글 계정 연결이면 연결한 계정 주소다.
  // 설정이 없거나 못 읽으면 "". 다른 값(비밀 열쇠·열쇠 번호·연결 값)은 밖으로 내지 않는다.
  return Object.freeze({ configured: account !== null, account: account ? account.email : "", listSites, queryDaily, queryItems });
}
