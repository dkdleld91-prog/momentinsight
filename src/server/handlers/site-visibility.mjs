import { withSupabase } from "@supabase/server";
import { PRIMARY_AGENCY_CODE } from "../owner-identity.mjs";
import { protectedJson } from "../security.mjs";
import { WINDOW_DAYS, balanceView, buildAuto, checkSetup, questionProblem, rejudgeNames, usableName } from "../site-visibility/ai-auto.mjs";
import { createAiVendor } from "../site-visibility/ai-vendor.mjs";
import { describeFinding } from "../site-visibility/check-catalog.mjs";
import { collectProperty, googleErrorCode, runHomepageCheck } from "../site-visibility/collect.mjs";
import { createSupabaseStore, isSetupMissing, UNIQUE_VIOLATION } from "../site-visibility/store.mjs";
import { AIS, AI_LABELS, CHECK_KEYS, ERROR_REASONS, addDays, buildSite, isDay, kstDay, siteWindow } from "../site-visibility/summary.mjs";

// '검색·AI 노출'(대표 승인 2026-12-23). 1단계는 총관리자 전용이다: 읽기(GET)도 총관리자만.
// 홈페이지(구글 서치콘솔 속성)를 추가·연결하고, 구글 숫자·홈페이지 점검·작업 기록·AI 에게 물어본 기록을 다룬다.
// 화면에 찍히는 글은 고정 문구만 쓴다. 구글·홈페이지·DB 가 보낸 글과 열쇠는 응답에 싣지 않는다.
export const SITE_VISIBILITY_PATH = "/api/site-visibility";
export const SITE_VISIBILITY_BODY_MAX_BYTES = 64 * 1024;
export const OUR_SITE_LABEL = "우리 홈페이지";
export const LIMITS = Object.freeze({ question: 80, work: 60, address: 300, questions: 5, entries: 20 });

const SESSION_ROLES = new Set(["owner", "team", "client"]);
const ADDRESS_ACTIONS = new Set(["add", "address", "connect", "match"]); // 홈페이지 주소를 정하거나 바꾸는 동작
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const HOST_LABEL = /^[a-z\d](?:[a-z\d-]*[a-z\d])?$/u;
const LOG_DAYS = 365; // 기록 날짜는 오늘까지·1년 전까지
export const RECHECK_BUDGET_MS = 90_000;
export const RETRY_GAP_MS = 60_000; // [다시 수집]·[다시 점검]을 이어서 누를 수 있는 간격
const AI_CODES = Object.freeze(Object.fromEntries(Object.entries(AI_LABELS).map(([code, label]) => [label, code])));

const TEXT = Object.freeze({
  login: "로그인이 필요합니다.",
  owner: "총관리자 전용 기능입니다.",
  failed: "처리하지 못했습니다. 잠시 뒤 다시 시도해 주세요.",
  request: "요청 내용을 확인해 주세요.",
  missing: "홈페이지를 찾을 수 없습니다.",
  address: "홈페이지 주소를 확인해 주세요.",
  internal: "숫자 IP와 localhost 같은 내부 주소는 등록할 수 없습니다.",
  naver: "네이버 계열 주소는 등록할 수 없습니다.",
  duplicate: "이미 등록된 홈페이지입니다.",
  paused: "수집을 멈춘 홈페이지입니다.",
  stage: "2단계에서 엽니다.",
  busy: "지금 수집·점검 중입니다. 잠시 뒤 다시 눌러 주세요.",
  changed: "그 사이 내용이 바뀌었습니다. 다시 눌러 주세요.",
  collectedJust: "방금 수집했습니다. 1분 뒤 다시 눌러 주세요.",
  checkedJust: "방금 점검했습니다. 1분 뒤 다시 눌러 주세요.",
  setup: "DB 표를 만들기 전입니다.",
  aiKey: "수집 업체 값을 넣기 전이라 켤 수 없습니다.",
  aiNames: "찾는 이름을 먼저 적어 주세요.",
  aiQuestions: "먼저 질문을 정해 주세요.",
});

class Reject extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

function reply(request, body, status = 200) {
  return protectedJson(request, body, status, { methods: "GET, POST, OPTIONS", headers: "content-type, x-mi-csrf" });
}

function sessionRole(request) {
  return String(request.headers.get("x-mi-session-role") || "").trim();
}

function ownerRequest(request) {
  return sessionRole(request) === "owner" && request.headers.get("x-mi-owner-agency-code") === PRIMARY_AGENCY_CODE;
}

// ───────── 주소 검사(목업 checkAddress·workHref 와 같은 규칙, 같은 문구)

// www 유무·끝의 점만 다른 주소는 같은 홈페이지로 본다.
const domainOf = (url) => url.hostname.toLowerCase().replace(/\.+$/u, "").replace(/^www\./u, "");

function siteDomain(site) {
  try {
    return domainOf(new URL(`https://${String(site ?? "").replace(/^https?:\/\//iu, "")}`));
  } catch {
    return "";
  }
}

function siteHostname(site) {
  try {
    return new URL(`https://${String(site ?? "")}`).hostname.toLowerCase().replace(/\.+$/u, "");
  } catch {
    return "";
  }
}

/**
 * 적은 홈페이지 주소를 검사한다. others = 이미 등록된 다른 홈페이지 [{ name, site }].
 * @returns {{ site: string } | { error: string }}
 */
export function checkAddress(raw, others = []) {
  try {
    const value = typeof raw === "string" ? raw.trim() : "";
    if (!value || value.length > LIMITS.address || /[\s@\\]/u.test(value) || /^(?!https?:)[a-z]+:\/\//iu.test(value)) throw new Error("address");
    const url = new URL(/^https?:\/\//iu.test(value) ? value : `https://${value}`);
    const host = domainOf(url);
    if (/(^|\.)localhost$/u.test(host) || /^\d+(\.\d+)*$/u.test(host) || host.includes(":")) return { error: TEXT.internal };
    if (/(^|\.)naver\.com$/u.test(host)) return { error: TEXT.naver };
    if (!host.includes(".") || host.split(".").some((part) => !HOST_LABEL.test(part))) throw new Error("address");
    // 같은 도메인, www 만 다른 주소, 하위 주소(양쪽 방향)는 이미 등록된 홈페이지다. 뒤에 경로를 붙여도 같다.
    const match = others.find((other) => {
      const registered = siteDomain(other.site);
      return registered && (host === registered || host.endsWith(`.${registered}`) || registered.endsWith(`.${host}`));
    });
    if (match) return { error: `${match.name}에 이미 등록된 홈페이지입니다.` };
    // 1단계는 홈페이지 첫 주소만 다룬다: 뒤에 붙은 경로·물음표·#·포트는 버리고 호스트만 저장한다
    // (대소문자가 섞인 경로가 저장·구글 연결·점검에 섞이지 않게). www 는 적은 대로 둔다.
    const site = url.hostname.toLowerCase().replace(/\.+$/u, "");
    if (site.length < 4 || site.length > 253) throw new Error("address");
    return { site };
  } catch {
    return { error: TEXT.address };
  }
}

/** 작업의 확인 주소가 그 홈페이지 안쪽(같은 도메인·www·하위 도메인, http(s))이면 열 수 있는 주소를, 아니면 "" 를 돌려준다. */
export function workHref(site, raw) {
  const value = typeof raw === "string" ? raw.trim() : "";
  // eslint-disable-next-line no-control-regex
  if (!value || /[\s\\\x00-\x1f]/u.test(value)) return "";
  const bare = value.replace(/^https?:\/\//iu, "");
  if (!/^[^:/?#@]+(?::\d+)?(?:[/?#]|$)/u.test(bare)) return "";
  try {
    const url = new URL(bare === value ? `https://${value}` : value);
    const own = siteDomain(site);
    const host = domainOf(url);
    if (!own.includes(".") || host.split(".").some((part) => !HOST_LABEL.test(part))) return "";
    return host === own || host.endsWith(`.${own}`) ? url.href : "";
  } catch {
    return "";
  }
}

// 숫자를 볼 수 있는 속성 가운데 1단계가 다루는 것만: 도메인 속성(sc-domain:)과 첫 주소("/")의 주소 접두어 속성.
// 하위 경로 속성(https://host/a/)은 홈페이지 전체의 숫자가 아니라서 고르지 않는다.
function usableEntries(entries) {
  return (Array.isArray(entries) ? entries : []).filter((entry) => {
    if (!entry || entry.permission === "unverified" || typeof entry.site !== "string" || typeof entry.host !== "string") return false;
    if (entry.kind === "domain") return entry.site === `sc-domain:${entry.host}`;
    return entry.kind === "prefix" && (entry.site === `https://${entry.host}/` || entry.site === `http://${entry.host}/`);
  });
}

/**
 * 구글에 등록된 속성 목록에서 적은 주소와 맞는 것을 찾는다.
 * - 도메인 속성이 그 주소를 덮으면 ok, 첫 주소("/")의 접두어 속성의 호스트가 같으면 ok. 순서: 도메인 → https → http.
 * - 호스트가 www 유무만 다른 접두어 속성만 있으면 mismatch, 없으면 perm. 숫자를 볼 수 없는 권한(unverified)은 없는 것으로 본다.
 * - current: 이미 연결해 쓰던 속성. 여전히 맞으면 그것을 계속 쓴다(속성이 바뀌면 숫자가 세는 범위가 달라진다).
 */
export function findGoogleSite(host, entries, current = null) {
  const usable = usableEntries(entries);
  const shortest = (list) => [...list].sort((a, b) => a.host.length - b.host.length)[0];
  const httpsFirst = (list) => list.find((entry) => entry.site.startsWith("https://")) ?? list[0];
  const domains = usable.filter((entry) => entry.kind === "domain" && (host === entry.host || host.endsWith(`.${entry.host}`)));
  const prefixes = usable.filter((entry) => entry.kind === "prefix");
  const same = prefixes.filter((entry) => entry.host === host);
  const kept = current ? [...domains, ...same].find((entry) => entry.site === current) : null;
  if (kept) return { result: "ok", entry: kept };
  if (domains.length) return { result: "ok", entry: shortest(domains) };
  if (same.length) return { result: "ok", entry: httpsFirst(same) };
  const bare = (name) => name.replace(/^www\./u, "");
  const near = prefixes.filter((entry) => bare(entry.host) === bare(host));
  if (near.length) return { result: "mismatch", entry: httpsFirst(near) };
  return { result: "perm", entry: null };
}

// ───────── 입력 다듬기

// 한 줄 글: 줄바꿈·제어문자를 빈칸으로, 빈칸은 하나로.
function line(value) {
  if (typeof value !== "string") return null;
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/gu, " ").replace(/\s+/gu, " ").trim();
}
const lettersOf = (text) => Array.from(text).length;
const flag = (value) => (value === true || value === 1 ? true : value === false || value === 0 ? false : null);

function propertyId(body) {
  if (typeof body.id !== "string" || !UUID.test(body.id)) throw new Reject(404, TEXT.missing);
  return body.id.toLowerCase();
}

async function readBody(request) {
  if (String(request.headers.get("content-type") || "").split(";", 1)[0].trim().toLowerCase() !== "application/json") {
    throw new Reject(415, "JSON 요청만 허용됩니다.");
  }
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > SITE_VISIBILITY_BODY_MAX_BYTES) throw new Reject(413, "요청이 너무 큽니다.");
  // 상한까지만 읽는다. 넘으면 읽기를 멈춘다.
  const chunks = [];
  let total = 0;
  if (request.body) {
    const reader = request.body.getReader();
    for (;;) {
      // eslint-disable-next-line no-await-in-loop
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > SITE_VISIBILITY_BODY_MAX_BYTES) {
        await reader.cancel("request_body_too_large").catch(() => {});
        throw new Reject(413, "요청이 너무 큽니다.");
      }
      chunks.push(value);
    }
  }
  let body = null;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    body = null;
  }
  if (!body || typeof body !== "object" || Array.isArray(body) || typeof body.action !== "string") throw new Reject(400, TEXT.request);
  return body;
}

// ───────── 구글·점검 모듈(다른 담당). 시험은 deps 로 가짜를 넣는다.

const NOT_CONFIGURED = Object.freeze({ configured: false });
let cachedConsole = null; // { key, console } — 토큰을 요청마다 새로 받지 않게 한 번 만든 것을 다시 쓴다

async function defaultSearchConsole() {
  const credentials = process.env.MI_GSC_SERVICE_ACCOUNT;
  if (!credentials) return NOT_CONFIGURED;
  if (cachedConsole?.key === credentials) return cachedConsole.console;
  try {
    const { createSearchConsole } = await import("../site-visibility/google.mjs");
    cachedConsole = { key: credentials, console: createSearchConsole({ credentials }) };
    return cachedConsole.console;
  } catch {
    return NOT_CONFIGURED;
  }
}

async function defaultCheckHomepage() {
  try {
    const { checkHomepage } = await import("../site-visibility/check.mjs");
    return typeof checkHomepage === "function" ? checkHomepage : null;
  } catch {
    return null;
  }
}

// ───────── 화면용 자료 만들기

const siteName = (property, names) => String((property.client_id ? names.get(property.client_id) : property.label) || property.label || "");

// 챗GPT·제미나이 매일 묻기 자료(설정·기간 안의 요청 줄·충전 금액 상태). 표가 아직 없으면(대표 SQL 실행 전) 빈 것으로 본다 —
// 화면의 다른 부분은 그대로 열리고, 매일 묻기는 '시작 전'으로 보인다.
async function loadAi(env, ids) {
  try {
    const [settings, asks, account] = await Promise.all([
      env.store.listAiSettings(ids),
      env.store.listAiAsks(ids, addDays(env.todayKst, -(WINDOW_DAYS - 1))),
      env.store.getAiAccount(),
    ]);
    return { settings, asks, account };
  } catch (error) {
    if (!isSetupMissing(error)) throw error;
    return { settings: [], asks: [], account: null };
  }
}

async function buildSites(env, properties, advertisers) {
  const names = new Map(advertisers.map((row) => [row.id, row.name]));
  const starts = properties.map((property) => siteWindow(property, env)?.prevStart).filter(Boolean).sort();
  const ids = properties.map((property) => property.id);
  const [rows, ai] = await Promise.all([
    env.store.loadSiteRows(ids, { dailyFrom: starts[0] ?? env.todayKst, logsFrom: addDays(env.todayKst, -(LOG_DAYS + 1)) }),
    loadAi(env, ids),
  ]);
  env.aiAccount = ai.account;
  const sites = properties.map((property) => buildSite({ property, clientName: names.get(property.client_id) ?? "", ...rows[property.id] }, env));
  // 찾는 이름을 아직 정하지 않은 곳: 광고주 홈페이지는 광고주 이름으로 찾는다. 우리 홈페이지는 이름표('우리 홈페이지')가 업체 이름이 아니라서 비워 둔다.
  // 광고주 이름이 찾는 이름으로 쓸 수 없는 모양(한 글자·30자 넘음)이어도 비워 둔다 — 화면이 먼저 이름을 적게 한다.
  const inputs = sites.map((site, index) => ({
    name: properties[index].client_id && usableName(site.name) ? site.name : "",
    setting: ai.settings.find((row) => row.property_id === site.id) ?? null,
    questions: site.questions,
    asks: ai.asks.filter((row) => row.property_id === site.id),
    halted: ai.account?.state === "out",
    nowMs: env.nowMs,
  }));
  // 숫자를 먼저 세어 펼쳐 보일 답을 고른 뒤, 그 답의 원문만 읽어 싣는다(요청 줄 목록에는 원문이 없다).
  const drafts = inputs.map((input) => buildAuto(input));
  const sampleIds = drafts.flatMap((draft) => draft.sampleIds);
  const answers = sampleIds.length ? await env.store.getAiAnswers(sampleIds) : null;
  return sites.map((site, index) => ({ ...site, auto: answers ? buildAuto({ ...inputs[index], answers }).auto : drafts[index].auto }));
}

async function siteOf(env, id) {
  const property = await env.store.getProperty(id);
  if (!property) throw new Reject(404, TEXT.missing);
  return (await buildSites(env, [property], await env.store.listAdvertisers()))[0];
}

// 추가 창의 광고주 목록: 이용 중(active)이고 아직 홈페이지가 연결되지 않은 광고주만, 이름 가나다순.
function addable(advertisers, properties) {
  const taken = new Set(properties.map((property) => property.client_id).filter(Boolean));
  return advertisers
    .filter((row) => row.status === "active" && !taken.has(row.id))
    .map((row) => ({ id: row.id, name: String(row.name ?? "") }))
    .sort((a, b) => a.name.localeCompare(b.name, "ko"));
}

// '연결 방법' 창에 보여 줄 구글 설정. account 는 서치콘솔에 사용자로 더할 주소다(총관리자 전용 응답).
// 서비스 계정 주소이거나, 구글 계정 연결이면 연결한 계정 주소다. 주소 모양일 때만 싣고, 설정 전이면 "" 다.
// 열쇠·연결 값의 다른 부분은 구글 모듈이 내주지 않는다.
// 서비스 계정 주소는 처음부터 쓰던 검사 그대로다. 사람 계정 주소는 구글 모듈·연결 도구가 받는 것과 같은 식이다
// (이보다 좁으면 연결은 됐는데 주소가 화면에 안 보인다).
const SERVICE_ACCOUNT = /^[^@\s]{1,64}@[^@\s]{1,180}\.gserviceaccount\.com$/u;
const ACCOUNT_ADDRESS = /^(?=.{6,254}$)[A-Za-z0-9._%+-]{1,64}@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,24}$/;
function googleSetup(searchConsole) {
  const configured = searchConsole?.configured === true;
  const account = configured && typeof searchConsole.account === "string" && (SERVICE_ACCOUNT.test(searchConsole.account) || ACCOUNT_ADDRESS.test(searchConsole.account)) ? searchConsole.account : "";
  return { configured, account };
}

async function listAll(env) {
  const [properties, advertisers, searchConsole] = await Promise.all([env.store.listProperties(), env.store.listAdvertisers(), env.searchConsole()]);
  const sites = await buildSites(env, properties, advertisers);
  return {
    ok: true,
    today: env.todayKst,
    ais: [...AIS],
    google: googleSetup(searchConsole),
    stage: { publicEnabled: false },
    advertisers: addable(advertisers, properties),
    sites,
    // 충전 금액은 모든 홈페이지가 함께 쓴다. 충전하러 가는 주소는 서버 설정(MI_AI_TOPUP_URL)에 있을 때만 싣는다.
    aiBalance: balanceView(env.aiAccount, env.aiTopup),
  };
}

// 주소 검사에 쓸 '이미 등록된 다른 홈페이지' 목록
async function otherSites(env, exceptId = null) {
  const [properties, advertisers] = await Promise.all([env.store.listProperties(), env.store.listAdvertisers()]);
  const names = new Map(advertisers.map((row) => [row.id, row.name]));
  return {
    properties,
    advertisers,
    others: properties.filter((property) => property.id !== exceptId).map((property) => ({ name: siteName(property, names), site: property.site_host })),
  };
}

// ───────── 동작

async function add(env, body) {
  // 우리 홈페이지(광고주 없음)는 clientId:null 을 분명히 보냈을 때만. 칸이 빠진 요청을 동의 없는 추가로 받지 않는다.
  if (!Object.hasOwn(body, "clientId")) throw new Reject(400, "광고주를 확인해 주세요.");
  const clientId = body.clientId;
  const { properties, advertisers, others } = await otherSites(env);
  if (clientId !== null) {
    if (typeof clientId !== "string" || !advertisers.some((row) => row.id === clientId && row.status === "active")) throw new Reject(400, "광고주를 확인해 주세요.");
    // 광고주 홈페이지는 광고주에게 알리고 동의를 받은 뒤에만 넣는다. 우리 홈페이지는 묻지 않는다.
    if (body.consent !== true) throw new Reject(400, "광고주 동의를 확인해 주세요.");
    if (properties.some((property) => property.client_id === clientId)) throw new Reject(409, "이미 홈페이지를 등록한 광고주입니다.");
  }
  const checked = checkAddress(body.site, others);
  if (checked.error) throw new Reject(400, checked.error);
  const created = await env.store.insertProperty({
    client_id: clientId,
    label: clientId ? "" : OUR_SITE_LABEL,
    site_host: checked.site,
    state: "perm",
    consent_by: clientId ? "owner" : null,
    consent_at: clientId ? env.now : null,
  });
  return { site: await siteOf(env, created.id), message: "홈페이지를 추가했습니다." };
}

// 구글에 물어 권한과 주소를 확인하고, 맞으면 첫 수집까지 한다. adopt: 구글에 등록된 주소로 바꾸기.
// 저장은 모두 store.connectSite 로 한다: 확인을 시작할 때 본 주소·구글 속성이 그대로일 때만 적용된다.
// 구글 목록을 기다리는 사이 주소가 바뀌었거나 다른 실행이 연결을 끝냈으면 거절되고(409), 아무것도 바뀌지 않는다.
async function connect(env, property, adopt) {
  if (property.paused === true) throw new Reject(409, TEXT.paused);
  const tried = { connect_tried: true };
  const save = async (patch) => {
    if (!(await env.store.connectSite(property.id, property.site_host, property.google_site ?? null, patch))) throw new Reject(409, TEXT.changed);
  };
  const searchConsole = await env.searchConsole();
  // 열쇠가 없는 서버(또는 열쇠가 거절됨): 연결 전인 곳은 확인했다는 표시만, 이미 연결된 곳은 수집과 같은 길로 적는다
  // (시도한 시각·'구글 연결 설정 전'). 구글에는 묻지 않는다.
  const unconfigured = async () => {
    await save(tried);
    if (property.google_site) await collectProperty({ store: env.store, searchConsole: NOT_CONFIGURED, property, todayKst: env.todayKst, nowMs: env.nowMs });
    return { result: "unconfigured", message: "구글 연결 설정 전입니다." };
  };
  if (searchConsole?.configured !== true) return unconfigured();
  let entries;
  try {
    entries = await searchConsole.listSites();
  } catch (error) {
    const code = googleErrorCode(error);
    if (!code) throw error;
    if (code === "google_unconfigured") return unconfigured();
    await save(tried);
    return { result: "error", message: ERROR_REASONS[code] };
  }
  let found = findGoogleSite(siteHostname(property.site_host), entries, property.google_site);
  // 이미 숫자를 받은 곳은 쓰던 속성만 인정한다. 그 속성이 목록에서 사라졌으면 다른 속성으로 바꾸지 않는다
  // (속성이 바뀌면 세는 범위가 달라져 쌓인 숫자와 섞인다). 다시 나타나면 다음 확인·수집에서 회복한다.
  // 여기서 읽은 값이 낡았을 수 있어(확인하는 사이 첫 숫자가 저장됨) DB 함수도 같은 조건으로 한 번 더 막는다.
  if (property.google_site && property.data_from && found.entry?.site !== property.google_site) found = { result: "perm", entry: null };
  // 연결돼 있던 곳을 다시 확인했는데 쓸 속성이 없으면 저장 상태도 '권한 필요'로 돌린다. 구글 속성 값과 쌓인 숫자는 그대로 둔다.
  const lost = property.google_site
    ? { ...tried, state: "perm", error_code: "google_site_missing", error_since: isDay(property.error_since) ? property.error_since : env.todayKst }
    : tried;
  if (found.result === "perm") {
    await save(lost);
    if (adopt) throw new Reject(409, "구글에 등록된 주소를 찾지 못했습니다.");
    return { result: "perm", message: "아직 구글 권한이 없습니다" };
  }
  if (found.result === "mismatch" && !adopt) {
    await save(lost);
    return { result: "mismatch", googleSite: found.entry.host, message: "구글에 등록된 주소와 다릅니다" };
  }
  // 목록에서 찾았다고 오류 표시(error_code·error_since)를 미리 지우지 않는다. 실제 수집이 성공했을 때 수집이 지운다.
  // 상태도 같다: '오류'였던 곳은 수집이 성공해야 '정상'이 된다. '권한 필요'였던 곳은 권한을 확인했으니 '정상'으로 바꾼다.
  // 숫자를 받은 적 없는 곳이 다른 속성으로 바뀌면 DB 함수가 같은 묶음에서 남은 줄과 '어디까지 받았는지'를 비운다(새 속성은 처음부터 읽는다).
  await save({
    ...tried,
    ...(found.result === "mismatch" ? { site_host: found.entry.host } : {}),
    google_site: found.entry.site,
    google_kind: found.entry.kind,
    state: property.state === "error" ? "error" : "ok",
  });
  // 수집에는 방금 저장한 뒤 다시 읽은 줄을 넘긴다.
  const connected = await env.store.getProperty(property.id);
  if (!connected) throw new Reject(404, TEXT.missing); // 그 사이 지워졌다
  const collected = await collectProperty({ store: env.store, searchConsole, property: connected, todayKst: env.todayKst, nowMs: env.nowMs });
  // 정기 실행이나 다른 창이 이 홈페이지를 수집·점검하는 중이다. 연결은 저장됐고, 숫자는 그 실행이 끝난 뒤 다시 누르면 받는다.
  if (collected.code === "busy") throw new Reject(409, TEXT.busy);
  if (collected.code === "google_permission_denied") return { result: "perm", message: "아직 구글 권한이 없습니다" };
  if (!collected.ok) return { result: "ok", message: "연결했습니다. 첫 수집은 하지 못했습니다." };
  return { result: "ok", message: collected.noFinal ? "연결했습니다. 구글에 확정된 숫자가 아직 없습니다." : "연결했습니다." };
}

// 방금(60초 안) 시도했는가. 겹쳐 누르거나 정기 실행 직후에 누른 것은 구글·홈페이지에 다시 묻지 않는다.
// 시도한 시각이 '지금'보다 조금 뒤여도(먼저 들어온 요청이 늦게 처리된 경우) 그 차이가 60초 안이면 방금이다. 아주 먼 미래 시각은 막지 않는다.
function justTried(value, nowMs) {
  return Math.abs(nowMs - Date.parse(String(value ?? ""))) < RETRY_GAP_MS;
}

async function recollect(env, property) {
  if (property.paused === true) throw new Reject(409, TEXT.paused);
  if (!property.google_site) throw new Reject(409, "먼저 구글 연결을 확인해 주세요.");
  if (justTried(property.collect_tried_at, env.nowMs)) throw new Reject(409, TEXT.collectedJust);
  // 같은 옛 줄을 읽은 두 요청이 차례로 들어올 수 있다. 수집이 작업 표를 쥐고 다시 읽은 줄로 60초 규칙을 한 번 더 본다(recent).
  const collected = await collectProperty({ store: env.store, searchConsole: await env.searchConsole(), property, todayKst: env.todayKst, nowMs: env.nowMs, minGapMs: RETRY_GAP_MS });
  if (collected.code === "busy") throw new Reject(409, TEXT.busy);
  if (collected.code === "recent") throw new Reject(409, TEXT.collectedJust);
  const site = await siteOf(env, property.id);
  if (!collected.ok) {
    const last = site.cur.filter((row) => !row.miss && !row.pre).at(-1)?.d;
    const kept = last ? `${Number(last.slice(5, 7))}월 ${Number(last.slice(8))}일까지의 기록을 유지합니다.` : "기록을 유지합니다.";
    return { site, collected: false, message: `수집 못 함 · ${kept}` };
  }
  return { site, collected: true, message: collected.newDays > 0 ? `새로 확정된 숫자 ${collected.newDays}일치를 가져왔습니다.` : "새로 확정된 숫자가 없습니다." };
}

async function recheck(env, property) {
  if (property.paused === true) throw new Reject(409, TEXT.paused);
  if (justTried(property.check_tried_at, env.nowMs)) throw new Reject(409, TEXT.checkedJust);
  const checkHomepage = await env.checkHomepage();
  // 점검 한 곳이 기본값으로 1~2분 걸린다. 예산을 넘으면 점검 모듈이 못 읽은 쪽을 '확인 못 함'으로 남긴다(화면은 130초까지 기다린다).
  // 전송 방법(fetchImpl)은 넘기지 않는다: 점검 모듈의 기본 전송이 확인한 IP 로만 붙는다.
  const done = checkHomepage
    ? await runHomepageCheck({ store: env.store, checkHomepage, property, todayKst: env.todayKst, nowMs: env.nowMs, options: { budgetMs: RECHECK_BUDGET_MS }, minGapMs: RETRY_GAP_MS })
    : { ok: false };
  if (done.code === "busy") throw new Reject(409, TEXT.busy);
  if (done.code === "recent") throw new Reject(409, TEXT.checkedJust);
  // 점검하지 못한 것은 예상되는 실패다(5xx 가 아니다). 지난 점검 결과는 그대로다.
  if (!done.ok) return { ok: false, message: "점검하지 못했습니다. 잠시 뒤 다시 시도해 주세요." };
  const message = done.first ? "점검했습니다." : done.changed ? `다시 점검했습니다. 달라진 항목 ${done.changed}개.` : "다시 점검했습니다. 달라진 항목이 없습니다.";
  return { message };
}

// 작업 저장 규칙(목업 workForm·completeWork 와 같다).
async function saveWork(env, property, input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Reject(400, TEXT.request);
  const today = env.todayKst;
  const typed = input.d;
  const title = line(input.t);
  const url = typeof input.url === "string" ? input.url.trim() : input.url === undefined || input.url === null ? "" : null;
  if (!isDay(typed)) throw new Reject(400, "날짜를 확인해 주세요.");
  if (!title) throw new Reject(400, "작업 내용을 입력해 주세요.");
  if (lettersOf(title) > LIMITS.work) throw new Reject(400, `작업 내용은 ${LIMITS.work}자까지 입력할 수 있습니다.`);
  // 확인 주소는 그 홈페이지 안쪽만(다른 도메인·비슷한 도메인·javascript:·@ 든 주소는 저장하지 않는다)
  if (url === null || url.length > LIMITS.address || (url && !workHref(property.site_host, url))) throw new Reject(400, TEXT.address);
  // 끝낸 일은 오늘까지의 날짜만. 날짜가 지났다고 저절로 끝낸 일이 되지 않는다.
  const done = typed <= today && input.done === true;
  const values = { work_date: typed, title, url, is_public: input.pub !== false, done, scheduled: null };
  if (input.id === undefined || input.id === null) {
    await env.store.saveWork(property.id, values);
    return { message: "작업을 추가했습니다." };
  }
  const before = typeof input.id === "string" && UUID.test(input.id) ? await env.store.getWork(property.id, input.id) : null;
  if (!before) throw new Reject(404, "작업을 찾을 수 없습니다.");
  // 예정일 전에 완료했던 작업을 되돌리면 원래 일정을 살린다. 직접 바꾼 날짜가 우선이다.
  if (!done && before.scheduled && before.work_date === typed) values.work_date = before.scheduled;
  if (before.work_date === typed && done) values.scheduled = before.scheduled ?? null;
  // 예정일(내일 이후) 전에 끝냈으면 원래 예정일을 기억해 둔다.
  if (done && before.done !== true && before.work_date > today) values.scheduled = before.work_date;
  await env.store.saveWork(property.id, { id: before.id, ...values });
  return { message: "작업을 고쳤습니다." };
}

async function saveQuestions(env, property, input) {
  if (!Array.isArray(input) || input.length > LIMITS.questions) throw new Reject(400, `질문은 ${LIMITS.questions}개까지 넣을 수 있습니다.`);
  const questions = [];
  for (const item of input) {
    const question = line(item);
    if (question === null) throw new Reject(400, TEXT.request);
    if (!question) continue;
    if (lettersOf(question) > LIMITS.question) throw new Reject(400, `질문은 ${LIMITS.question}자까지 입력할 수 있습니다.`);
    if (questions.includes(question)) throw new Reject(400, "같은 질문은 한 번만 넣어 주세요.");
    questions.push(question);
  }
  // 매일 묻기가 켜져 있으면 이 질문들이 바깥(수집 업체)으로 나간다: 업체 이름·전화번호·이메일·홈페이지 주소가 든 질문은 받지 않는다.
  const setting = await aiSetting(env, property.id);
  if (setting?.state === "on") {
    const guard = await aiGuard(env, property);
    const problem = questions.map((question) => questionProblem(question, setting.names, guard)).find(Boolean);
    if (problem) throw new Reject(400, problem);
  }
  if (!questions.length) {
    const had = (await env.store.loadSiteRows([property.id]))[property.id]?.questions.length;
    if (!had) throw new Reject(400, "먼저 질문을 넣어 주세요.");
  }
  await env.store.saveQuestions(property.id, questions);
  return { message: questions.length ? "질문을 저장했습니다." : "질문을 뺐습니다. 지난 기록은 남아 있습니다." };
}

// ───────── 챗GPT·제미나이 매일 묻기: 찾는 이름·질문 저장, 켜기, 끄기

// 설정 줄. 표가 아직 없으면(대표 SQL 실행 전) 없는 것으로 본다.
async function aiSetting(env, id) {
  try {
    return (await env.store.listAiSettings([id]))[0] ?? null;
  } catch (error) {
    if (!isSetupMissing(error)) throw error;
    return null;
  }
}

// 질문에 실리면 안 되는 것: 등록한 홈페이지 주소와 광고주 이름(찾는 이름을 별칭만 적어 둔 곳도 실제 이름이 바깥으로 나가지 않게).
async function aiGuard(env, property) {
  const advertiser = property.client_id ? (await env.store.listAdvertisers()).find((row) => row.id === property.client_id) : null;
  return { host: property.site_host, extra: [String(advertiser?.name ?? "")].filter(Boolean) };
}

async function setupAuto(env, property, body) {
  const guard = await aiGuard(env, property);
  const checked = checkSetup({ names: body.names, questions: body.questions, guard });
  // field = 고칠 칸('names' 또는 보낸 질문의 번호). 화면이 그 칸에 문구를 붙인다.
  if (checked.message) throw new Reject(400, checked.message, { field: checked.field });
  const before = (await env.store.listAiSettings([property.id]))[0] ?? null;
  await env.store.saveAiSettings(property.id, { names: checked.names });
  try {
    await env.store.saveQuestions(property.id, checked.questions);
  } catch (error) {
    // 질문을 저장하지 못했다: 이름도 되돌린다(이름만 바뀐 설정이 남지 않게). 처음 정하던 곳은 이름을 비운다.
    await env.store.saveAiSettings(property.id, { names: Array.isArray(before?.names) ? before.names : [] }).catch(() => {});
    throw error;
  }
  // 받아 둔 답을 지금 찾는 이름으로 다시 판정한다(화면의 숫자가 '지금 찾는 이름'의 숫자이게). 달라진 줄만 고친다.
  // 이름이 그대로여도 한다: 지난번 판정이 도중에 끊겼으면 같은 이름으로 다시 저장하는 것만으로 마저 맞춰진다.
  if (before) await rejudgeNames({ store: env.store, propertyId: property.id, names: checked.names, nowMs: env.nowMs });
  return { message: "저장했습니다." };
}

async function switchAuto(env, property, enable) {
  const setting = (await env.store.listAiSettings([property.id]))[0] ?? null;
  if (!enable) {
    if (setting?.state !== "on") throw new Reject(409, "이미 꺼져 있습니다.");
    await env.store.saveAiSettings(property.id, { state: "stopped", stopped_on: env.todayKst });
    return { message: "껐습니다. 지난 숫자는 남아 있습니다." };
  }
  if (property.paused === true) throw new Reject(409, TEXT.paused);
  if (setting?.state === "on") return { message: "켜져 있습니다." };
  const questions = [...((await env.store.loadSiteRows([property.id]))[property.id]?.questions ?? [])]
    .sort((a, b) => a.position - b.position).map((row) => String(row.question ?? ""));
  if (!questions.length) throw new Reject(400, TEXT.aiQuestions);
  // 찾는 이름: 정해 둔 것, 없으면 광고주 이름. 우리 홈페이지는 이름표가 업체 이름이 아니라서 먼저 적어야 한다.
  const guard = await aiGuard(env, property);
  let names = Array.isArray(setting?.names) ? setting.names : [];
  if (!names.length) names = guard.extra.filter(usableName);
  if (!names.length) throw new Reject(400, TEXT.aiNames);
  // 켜는 순간 질문이 바깥으로 나가기 시작한다: 저장할 때와 같은 검사를 한 번 더 한다(손으로 넣어 둔 질문에 업체 이름이 들어 있을 수 있다).
  const checked = checkSetup({ names, questions, guard });
  if (checked.message) throw new Reject(400, checked.field === "names" ? TEXT.aiNames : checked.message);
  if (!env.aiReady()) throw new Reject(409, TEXT.aiKey);
  await env.store.saveAiSettings(property.id, { names: checked.names, state: "on", stopped_on: null, ...(setting?.started_at ? {} : { started_at: env.now }) });
  return { message: "켰습니다." };
}

function logKey(item) {
  // 화면은 한글 이름('챗GPT')을 보낸다. 표의 부호('chatgpt')도 받는다. 그 밖의 값은 받지 않는다.
  const name = typeof item?.ai === "string" ? item.ai : "";
  const ai = Object.hasOwn(AI_CODES, name) ? AI_CODES[name] : Object.hasOwn(AI_LABELS, name) ? name : null;
  const question = line(item?.q);
  if (!ai || !question || lettersOf(question) > LIMITS.question) throw new Reject(400, TEXT.request);
  return { ai, question };
}

// 같은 날·같은 AI·같은 질문은 덮어쓴다. 묻지 않은 질문(name 이 비어 있음)은 줄을 만들지 않는다.
async function saveLogs(env, property, body) {
  const today = env.todayKst;
  const oldest = addDays(today, -LOG_DAYS);
  if (!isDay(body.date) || body.date > today || body.date < oldest) throw new Reject(400, `${oldest}부터 오늘까지의 날짜를 확인해 주세요.`);
  const entries = body.entries ?? [];
  const removed = body.removed ?? [];
  if (!Array.isArray(entries) || !Array.isArray(removed)) throw new Reject(400, TEXT.request);
  if (entries.length > LIMITS.entries || removed.length > LIMITS.entries) throw new Reject(400, `한 번에 ${LIMITS.entries}개까지 저장할 수 있습니다.`);
  const rows = new Map();
  for (const entry of entries) {
    const { ai, question } = logKey(entry);
    if (entry.name === null || entry.name === undefined) continue; // 안 물음: 0(안 나옴)으로 바꿔 적지 않는다
    const named = flag(entry.name);
    const cited = entry.cite === undefined || entry.cite === null ? false : flag(entry.cite);
    const citeUrl = cited ? line(entry.url ?? "") : "";
    if (named === null || cited === null || citeUrl === null || citeUrl.length > LIMITS.address) throw new Reject(400, TEXT.request);
    rows.set(`${ai}\n${question}`, { ai, question, named, cited, cite_url: citeUrl, method: "manual" });
  }
  const pairs = new Map();
  for (const item of removed) {
    const pair = logKey(item);
    if (!rows.has(`${pair.ai}\n${pair.question}`)) pairs.set(`${pair.ai}\n${pair.question}`, pair);
  }
  if (!rows.size && !pairs.size) throw new Reject(400, "물어본 질문을 골라 주세요");
  // 저장과 지우기를 한 묶음으로 한다: 실패하면 둘 다 일어나지 않고 오류로 답한다(반쯤 저장된 날이 남지 않는다).
  const gone = await env.store.saveLogs(property.id, body.date, [...rows.values()], [...pairs.values()]);
  const day = `${body.date.slice(5, 7)}.${body.date.slice(8)}`;
  const tally = (list) => Object.keys(AI_LABELS)
    .map((code) => [AI_LABELS[code], list.filter((row) => row.ai === code).length])
    .filter(([, count]) => count)
    .map(([label, count]) => `${label} ${count}개`)
    .join(", ");
  const messages = [];
  if (rows.size) messages.push(`${day} ${tally([...rows.values()])}를 저장했습니다.`);
  if (gone.length) messages.push(`${day} ${tally(gone)}를 지웠습니다.`);
  return { saved: rows.size, removed: gone.length, message: messages.join(" ") || "지울 기록이 없습니다." };
}

async function excludeCheck(env, property, key, excluded) {
  if (!CHECK_KEYS.includes(key)) throw new Reject(400, TEXT.request);
  const patch = excluded ? { excluded: true, excluded_by: "owner", excluded_at: env.now } : { excluded: false, excluded_by: null, excluded_at: null };
  if (!(await env.store.setCheckExcluded(property.id, key, patch))) throw new Reject(404, "점검한 뒤에 제외할 수 있습니다.");
  return { message: `${key} 항목을 ${excluded ? "제외" : "복원"}했습니다.` };
}

async function act(env, body) {
  if (body.action === "add") return add(env, body);
  const property = await env.store.getProperty(propertyId(body));
  if (!property) throw new Reject(404, TEXT.missing);
  const withSite = async (result) => ({ site: await siteOf(env, property.id), ...result });
  switch (body.action) {
    case "connect":
      return withSite(await connect(env, property, false));
    case "match": {
      // 주소가 다르다고 나온 곳만: 권한 필요 상태이거나, 수집 중 구글에서 그 주소가 사라진 곳
      if (property.state !== "perm" && property.error_code !== "google_site_missing") throw new Reject(409, "주소가 다른 홈페이지만 바꿀 수 있습니다.");
      return withSite(await connect(env, property, true));
    }
    case "address": {
      if (property.state !== "perm") throw new Reject(409, "권한 필요 상태에서만 주소를 고칠 수 있습니다.");
      // 연결했던 곳(권한이 끊긴 곳)은 쌓인 숫자가 옛 주소의 것이다. 주소를 바꾸면 다른 홈페이지의 숫자와 섞인다.
      if (property.google_site || property.final_through) throw new Reject(409, "연결했던 홈페이지는 주소를 고칠 수 없습니다. 기록을 지우고 다시 추가해 주세요.");
      const checked = checkAddress(body.site, (await otherSites(env, property.id)).others);
      if (checked.error) throw new Reject(400, checked.error);
      if (checked.site !== property.site_host) {
        // 호스트가 실제로 바뀌면(www 만 다른 것은 같은 홈페이지다) 옛 주소의 점검 결과와 받아 둔 목록을 지운다 —
        // 옛 주소의 판정이 새 주소에 남지 않게. 작업 기록·AI 기록·질문은 광고주의 것이라 남긴다.
        // 주소 바꾸기·지우기·점검 시각 비우기·연결 확인 표시 되돌리기를 한 묶음으로 한다(실패하면 주소도 판정도 그대로다).
        // 돌고 있던 점검의 작업 표도 함께 무효가 돼, 옛 주소를 본 결과가 새 주소에 저장되지 않는다.
        // 위의 검사(권한 필요·연결한 적 없음)는 DB 함수가 행을 잠근 뒤 다시 본다: 그 사이 연결이 끝났거나 주소가 이미 바뀌었으면 거절된다.
        const moved = siteDomain(checked.site) !== siteDomain(property.site_host);
        if (!(await env.store.changeAddress(property.id, property.site_host, checked.site, moved))) throw new Reject(409, TEXT.changed);
      }
      return withSite({ message: "주소를 고쳤습니다." });
    }
    case "recollect":
      return recollect(env, property);
    case "recheck":
      return withSite(await recheck(env, property));
    case "pause":
      await env.store.updateProperty(property.id, { paused: true });
      return withSite({ message: "수집을 멈췄습니다. 기록은 남아 있습니다." });
    case "resume":
      await env.store.updateProperty(property.id, { paused: false });
      return withSite({ message: "다시 연결했습니다. 빠진 날은 다시 채웁니다." });
    case "erase": {
      // 이름을 그대로 적었을 때만 지운다. 되돌릴 수 없다.
      const names = new Map((await env.store.listAdvertisers()).map((row) => [row.id, row.name]));
      const name = siteName(property, names);
      if (typeof body.name !== "string" || !name || body.name !== name) throw new Reject(400, "이름을 그대로 입력해 주세요.");
      await env.store.deleteProperty(property.id);
      return { erased: true, message: "기록을 지웠습니다." };
    }
    case "publish":
      // 연결 전에는 공개할 수 없다. 1단계에는 광고주 화면이 없어 연결된 곳도 열지 않는다.
      throw new Reject(409, property.final_through ? TEXT.stage : "연결된 뒤에 공개할 수 있습니다.");
    case "hide":
      throw new Reject(409, TEXT.stage);
    case "work-save":
      return withSite(await saveWork(env, property, body.work));
    case "work-delete": {
      const removed = typeof body.workId === "string" && UUID.test(body.workId) && await env.store.deleteWork(property.id, body.workId);
      if (!removed) throw new Reject(404, "작업을 찾을 수 없습니다.");
      return withSite({ message: "작업을 지웠습니다." });
    }
    case "questions-save":
      return withSite(await saveQuestions(env, property, body.questions));
    case "logs-save":
      return withSite(await saveLogs(env, property, body));
    case "log-delete": {
      const removed = typeof body.logId === "string" && UUID.test(body.logId) && await env.store.deleteLog(property.id, body.logId);
      if (!removed) throw new Reject(404, "기록을 찾을 수 없습니다.");
      return withSite({ message: "기록을 지웠습니다." });
    }
    case "auto-setup":
      return withSite(await setupAuto(env, property, body));
    case "auto-on":
      return withSite(await switchAuto(env, property, true));
    case "auto-off":
      return withSite(await switchAuto(env, property, false));
    case "check-exclude":
      return withSite(await excludeCheck(env, property, body.key, true));
    case "check-restore":
      return withSite(await excludeCheck(env, property, body.key, false));
    default:
      throw new Reject(400, TEXT.request);
  }
}

/**
 * @param {Request} request
 * @param {{ supabaseAdmin?: object }} ctx
 * @param {{ store?: object, searchConsole?: object, checkHomepage?: Function, catalog?: Function, nowMs?: number, aiReady?: Function, aiTopup?: string }} deps 시험·화면 시험대용
 */
export async function handleSiteVisibilityRequest(request, ctx, deps = {}) {
  if (new URL(request.url).pathname !== SITE_VISIBILITY_PATH) return reply(request, { ok: false, message: "Not found" }, 404);
  if (request.method === "OPTIONS") return new Response(null, { status: 204 });
  if (!SESSION_ROLES.has(sessionRole(request))) return reply(request, { ok: false, message: TEXT.login }, 401);
  if (!ownerRequest(request)) return reply(request, { ok: false, message: TEXT.owner }, 403);
  if (request.method !== "GET" && request.method !== "POST") return reply(request, { ok: false, message: "Method not allowed" }, 405);

  const nowMs = Number.isFinite(deps.nowMs) ? deps.nowMs : Date.now();
  let searchConsole = deps.searchConsole;
  let checkHomepage = deps.checkHomepage;
  const env = {
    store: deps.store ?? createSupabaseStore(ctx.supabaseAdmin),
    nowMs,
    now: new Date(nowMs).toISOString(),
    todayKst: kstDay(nowMs),
    catalog: deps.catalog ?? describeFinding,
    searchConsole: async () => (searchConsole ??= await defaultSearchConsole()),
    checkHomepage: async () => (checkHomepage ??= await defaultCheckHomepage()),
    // 매일 묻기: 수집 업체 값(MI_AI_ASK_KEY)이 서버에 있는가 · 충전하러 가는 주소(MI_AI_TOPUP_URL). 값 자체는 응답에 싣지 않는다.
    aiReady: deps.aiReady ?? (() => createAiVendor({ key: process.env.MI_AI_ASK_KEY }).configured),
    aiTopup: deps.aiTopup ?? process.env.MI_AI_TOPUP_URL ?? "",
    aiAccount: null,
  };
  let action = "";
  try {
    if (request.method === "GET") return reply(request, await listAll(env));
    const body = await readBody(request);
    action = body.action;
    const result = await act(env, body);
    return reply(request, { ok: true, ...result });
  } catch (error) {
    if (error instanceof Reject) return reply(request, { ok: false, message: error.message, ...error.extra }, error.status);
    // 유일 조건에 걸린 것이 '같은 주소가 이미 있음'을 뜻하는 것은 주소를 정하는 동작뿐이다. 다른 동작에서는 그냥 실패다.
    if (error?.code === UNIQUE_VIOLATION && ADDRESS_ACTIONS.has(action)) return reply(request, { ok: false, message: TEXT.duplicate }, 409);
    // 표가 아직 없다(대표 SQL 실행 전). 오류가 아니라 '준비 전'으로 알린다.
    if (isSetupMissing(error)) return reply(request, { ok: false, code: "SITE_VISIBILITY_NOT_READY", message: TEXT.setup }, 409);
    // DB·구글 모듈이 던진 글은 싣지 않는다.
    return reply(request, { ok: false, message: TEXT.failed }, 500);
  }
}

export default {
  fetch: withSupabase({ auth: "none" }, (request, ctx) => handleSiteVisibilityRequest(request, ctx)),
};
