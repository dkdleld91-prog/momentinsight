// '검색·AI 노출' 표 7개를 읽고 쓰는 얇은 층. 무엇을 언제 쓰는지(규칙)는 collect.mjs 와 핸들러에 있다.
// createSupabaseStore(운영)와 createMemoryStore(시험·화면 시험대)가 같은 함수 집합을 가진다.
// 실패는 던진다. DB 가 준 글은 응답에 싣지 않고, 부르는 쪽이 고정 문구로 바꾼다.
//
// 여러 표를 함께 바꾸는 저장은 DB 함수 하나로 한다(한 호출 = 한 묶음, 중간에 끊기면 전부 취소).
// 수집·점검 저장(apply*)은 그 홈페이지의 작업 표를 쥔 실행(beginRun 이 준 표 번호)만 할 수 있다.
import { randomUUID } from "node:crypto";

export const TABLES = Object.freeze({
  properties: "site_visibility_properties",
  daily: "site_visibility_daily",
  items: "site_visibility_items",
  checks: "site_visibility_checks",
  logs: "ai_answer_logs",
  questions: "site_visibility_questions",
  changes: "site_visibility_changes",
  clients: "clients",
  aiSettings: "site_visibility_ai_settings",
  aiAsks: "site_visibility_ai_asks",
  aiAccount: "site_visibility_ai_account",
});

// 챗GPT·제미나이 매일 묻기(2026-12-27). 요청 줄에서 답 원문(answer)을 뺀 칸 — 목록을 읽을 때는 원문을 싣지 않는다(한 줄에 수 KB).
export const AI_ASK_COLUMNS = "id, property_id, day, slot, ai, question, attempt, status, vendor_id, cost, sent_at, done_at, named, cited, sources_ok, model, excerpt, sources, brands, created_at";
const AI_ASK_KEY = "property_id,day,slot,ai,question,attempt";
const AI_ASK_PATCH = Object.freeze(["status", "vendor_id", "cost", "sent_at", "done_at", "named", "cited", "sources_ok", "model", "excerpt", "answer", "sources", "brands"]);
const AI_SETTING_PATCH = Object.freeze(["names", "state", "stopped_on", "started_at"]);
const AI_ACCOUNT_PATCH = Object.freeze(["balance", "state", "out_since", "checked_at"]);
const pick = (source, keys) => Object.fromEntries(keys.filter((key) => Object.hasOwn(source ?? {}, key)).map((key) => [key, source[key]]));

// DB 함수(마이그레이션 8번). 인자 이름은 SQL 과 글자까지 같아야 한다.
export const RPC = Object.freeze({
  begin: "site_visibility_begin",
  end: "site_visibility_end",
  applyDaily: "site_visibility_apply_daily",
  applyItems: "site_visibility_apply_items",
  applyChecks: "site_visibility_apply_checks",
  saveLogs: "site_visibility_save_logs",
  replaceQuestions: "site_visibility_replace_questions",
  changeAddress: "site_visibility_change_address",
  connect: "site_visibility_connect",
  patchRun: "site_visibility_patch_run",
});

// DB 함수가 받는 칸. 이 밖의 칸을 보내면 DB 가 오류를 낸다(메모리 저장소도 같게 던진다).
export const CONNECT_COLUMNS = Object.freeze(["connect_tried", "site_host", "google_site", "google_kind", "state", "error_code", "error_since"]);
export const RUN_COLUMNS = Object.freeze(["state", "error_code", "error_since", "collected_at", "collect_tried_at", "check_tried_at"]);

const DAILY_COLUMNS = "property_id, day, scope, impressions, clicks, position";
const ITEM_COLUMNS = "property_id, kind, rank, name, impressions, clicks, position";
const PAGE_SIZE = 1000; // Supabase 가 한 번에 돌려주는 줄 수의 기본 상한. 넘는 표는 나눠 읽는다.
export const UNIQUE_VIOLATION = "23505";
const CHECK_VIOLATION = "23514";
const BAD_ARGUMENT = "22023";
const NO_PROPERTY = "P0002";

export class StoreError extends Error {
  constructor(code = "") {
    super("site_visibility_store_failed"); // DB 가 준 글은 싣지 않는다
    this.name = "StoreError";
    this.code = String(code || "");
  }
}

// 대표가 SQL(표 7개)을 실행하기 전에는 표가 없다. 42P01 표 없음, PGRST205 스키마 캐시에 표 없음.
// 열이 빠진 경우(42703·PGRST204)는 여기 넣지 않는다 — 그건 '준비 전'이 아니라 고쳐야 할 오류다.
const SETUP_MISSING_CODES = new Set(["42P01", "PGRST205"]);
export const isSetupMissing = (error) => error instanceof StoreError && SETUP_MISSING_CODES.has(error.code);

const ITEM_KINDS = ["query", "page", "ai_page"];

// DB 함수에 보내는 줄: 정해진 칸만 싣는다(다른 칸이 섞여 가지 않게).
const dailyRow = ({ day, impressions, clicks, position }) => ({ day, impressions, clicks, position: position ?? null });
const itemRow = ({ name, impressions, clicks, position, range_start, range_end }) => ({ name, impressions, clicks, position: position ?? null, range_start, range_end });
// 제외 표시(excluded…)와 예정일(plan_date)은 보내지 않는다 = 그대로 남는다.
const checkRow = ({ item_key, status, code, where_label, count, first_seen, last_seen }) => ({ item_key, status, code: code ?? "", where_label: where_label ?? "", count: count ?? null, first_seen, last_seen });
const logRow = ({ ai, question, named, cited, cite_url, method }) => ({ ai, question, named: named === true, cited: cited === true, cite_url: cite_url ?? "", method: method ?? "manual" });
const pairRow = ({ ai, question }) => ({ ai, question });
// 배열에 빈 자리(null)가 섞여 오면 그대로 보낸다 — DB 함수가 그 묶음을 통째로 거절한다(22023). 여기서 조용히 빼지 않는다.
const each = (pick) => (row) => (row === null || row === undefined ? null : pick(row));
const isMissing = (value) => value === null || value === undefined;
const itemLists = (lists) => Object.fromEntries(Object.entries(lists ?? {}).map(([kind, rows]) => [kind, rows.map(each(itemRow))]));

const emptyRows = () => ({ daily: [], items: [], checks: [], changes: [], questions: [], logs: [] });

function groupRows(propertyIds, lists) {
  const out = Object.fromEntries(propertyIds.map((id) => [id, emptyRows()]));
  for (const [name, rows] of Object.entries(lists)) {
    for (const row of rows) out[row.property_id]?.[name].push(row);
  }
  return out;
}

// ───────── Supabase

export function createSupabaseStore(supabaseAdmin) {
  const from = (table) => supabaseAdmin.from(table);

  async function run(query) {
    const { data, error } = await query;
    if (error) throw new StoreError(error.code);
    return data;
  }
  const call = (name, args) => run(supabaseAdmin.rpc(name, args));

  // 줄 수 상한에 잘리지 않게 끝까지 읽는다. build() 는 순서가 정해진 조회를 새로 만들어 돌려준다.
  async function readAll(build) {
    const rows = [];
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const page = (await run(build().range(offset, offset + PAGE_SIZE - 1))) ?? [];
      rows.push(...page);
      if (page.length < PAGE_SIZE) return rows;
    }
  }

  return {
    listProperties() {
      return readAll(() => from(TABLES.properties).select("*").order("created_at").order("id"));
    },
    async getProperty(id) {
      return (await run(from(TABLES.properties).select("*").eq("id", id).maybeSingle())) ?? null;
    },
    insertProperty(row) {
      return run(from(TABLES.properties).insert(row).select("*").single());
    },
    async updateProperty(id, patch) {
      return (await run(from(TABLES.properties).update(patch).eq("id", id).select("*").maybeSingle())) ?? null;
    },
    // 날짜별 숫자·목록·점검·기록·질문·작업은 DB 가 함께 지운다(on delete cascade).
    async deleteProperty(id) {
      await run(from(TABLES.properties).delete().eq("id", id));
    },
    // 광고주 전체(id·이름·상태). 추가 창에 누구를 보일지(이용 중 + 아직 홈페이지 없음)는 핸들러가 거른다.
    // 이미 연결된 홈페이지의 이름을 찾는 데도 쓰므로 여기서는 거르지 않는다.
    listAdvertisers() {
      return readAll(() => from(TABLES.clients).select("id, name, status").order("name").order("id"));
    },

    // 여러 곳의 줄을 표마다 한 번에 읽어 곳별로 나눈다. { [propertyId]: { daily, items, checks, changes, questions, logs } }
    async loadSiteRows(propertyIds, { dailyFrom = "0001-01-01", logsFrom = "0001-01-01" } = {}) {
      if (!propertyIds.length) return {};
      const own = (table, columns = "*") => from(table).select(columns).in("property_id", propertyIds);
      const [daily, items, checks, changes, questions, logs] = await Promise.all([
        readAll(() => own(TABLES.daily, DAILY_COLUMNS).gte("day", dailyFrom).order("property_id").order("day").order("scope")),
        readAll(() => own(TABLES.items, ITEM_COLUMNS).order("property_id").order("kind").order("rank")),
        readAll(() => own(TABLES.checks).order("property_id").order("item_key")),
        readAll(() => own(TABLES.changes).order("created_at").order("id")),
        readAll(() => own(TABLES.questions).order("property_id").order("position")),
        readAll(() => own(TABLES.logs).gte("asked_on", logsFrom).order("asked_on").order("id")),
      ]);
      return groupRows(propertyIds, { daily, items, checks, changes, questions, logs });
    },

    // ── 작업 표: 한 홈페이지의 수집·점검은 한 번에 한 실행만. 쥐었으면 표 번호(uuid), 다른 실행이 쥐고 있으면(만료 전) null.
    //    만료(seconds)는 DB 시계로 잰다. nowMs 는 메모리 저장소(시험)만 쓴다.
    async beginRun(id, seconds) {
      return (await call(RPC.begin, { p_property: id, p_seconds: seconds })) ?? null;
    },
    // 내 표일 때만 놓는다.
    async endRun(id, token) {
      return (await call(RPC.end, { p_property: id, p_token: token })) === true;
    },
    // 날짜별 숫자: 다시 읽은 확정 구간 [from, to] 의 그 scope 줄을 통째로 바꿔 끼우고(답에 없는 날 = 줄 없음 = 노출 0),
    // 같은 묶음에서 어디까지 받았는지를 올린다 — all: final_through(뒤로 가지 않음)·data_from, ai: ai_final_through·ai_seen·ai_collected_at.
    // 표를 잃었거나 연결한 구글 속성(googleSite)이 바뀌었으면 아무것도 바꾸지 않고 false.
    async applyDaily(id, token, googleSite, scope, from_, to, rows) {
      return (await call(RPC.applyDaily, {
        p_property: id, p_token: token, p_google_site: googleSite, p_scope: scope, p_from: from_, p_to: to, p_rows: rows.map(each(dailyRow)),
      })) === true;
    },
    // 많이 나온 검색어·쪽: lists 에 보낸 종류만 통째로 바꾼다(순위 = 배열 순서). done 이면 받은 시각(items_at)을 적는다.
    // 표를 잃었거나 연결한 구글 속성(googleSite)이 바뀌었으면 아무것도 바꾸지 않고 false.
    async applyItems(id, token, googleSite, lists, done) {
      return (await call(RPC.applyItems, {
        p_property: id, p_token: token, p_google_site: googleSite, p_lists: itemLists(lists), p_done: done === true,
      })) === true;
    },
    // 점검 결과: 보낸 칸만 바꾸고 점검한 시각을 적는다. '확인 못 함'은 저장된 '고칠 것'을 덮지 않는다(DB 도 지킨다).
    // 표를 잃었거나 주소(siteHost)가 바뀌었으면 아무것도 바꾸지 않고 false.
    async applyChecks(id, token, siteHost, rows) {
      return (await call(RPC.applyChecks, { p_property: id, p_token: token, p_site_host: siteHost, p_rows: rows.map(each(checkRow)) })) === true;
    },
    async setCheckExcluded(propertyId, key, patch) {
      const rows = await run(from(TABLES.checks).update(patch).eq("property_id", propertyId).eq("item_key", key).select("id"));
      return (rows ?? []).length > 0;
    },
    // 주소 바꾸기. 그 홈페이지의 주소가 아직 expectedHost 이고 구글에 연결한 적이 없는 '권한 필요' 상태일 때만 바꾼다
    // (사전 검사와 저장 사이에 연결이 끝났거나 주소가 이미 바뀌었으면 false — 아무것도 안 바뀐다).
    // clear 면 같은 묶음에서 옛 주소의 점검 결과·목록을 지우고 점검·목록 시각을 비운다(작업·기록·질문은 남긴다).
    // 같은 묶음에서 연결 확인 표시(connect_tried)를 처음으로 돌리고, 돌고 있던 실행의 작업 표를 무효로 한다. 같은 주소가 이미 있으면 23505.
    async changeAddress(id, expectedHost, siteHost, clear) {
      return (await call(RPC.changeAddress, { p_property: id, p_expected_host: expectedHost, p_site_host: siteHost, p_clear: clear === true })) === true;
    },
    // 연결 확인이 쓰는 저장 전부(확인했다는 표시만 / 권한 잃음 / 연결됨). patch 에 쓸 수 있는 칸은 CONNECT_COLUMNS 뿐이다.
    // 그 홈페이지의 주소가 expectedHost, 연결한 구글 속성이 expectedGoogleSite(없으면 null) 그대로이고 멈춘 곳이 아닐 때만 적용한다.
    // 쓰던 구글 속성이 다른 값으로 바뀌는 경우(속성 교체): 숫자를 받은 곳(data_from 이 있거나 날짜 줄이 한 줄이라도 있음)이면 거절(false),
    // 아니면 같은 묶음에서 받아 둔 목록을 지우고 어디까지 받았는지를 비운다(새 속성은 처음부터 읽는다).
    // 주소가 바뀌거나 속성이 교체되면 돌고 있던 실행의 작업 표도 무효가 된다. 처음 연결(비어 있다가 생김)은 표를 건드리지 않는다.
    async connectSite(id, expectedHost, expectedGoogleSite, patch) {
      return (await call(RPC.connect, { p_property: id, p_expected_host: expectedHost, p_expected_google_site: expectedGoogleSite ?? null, p_patch: { ...patch } })) === true;
    },
    // 작업 표를 쥔 실행만 쓸 수 있는 상태 저장(RUN_COLUMNS 의 칸만). 표가 내 것이 아니면 false —
    // 늦게 끝난 옛 실행이 새 실행의 상태를 덮지 못한다. patch 가 빈 객체면 아무 칸도 바꾸지 않고 표가 내 것인지만 답한다.
    async patchRun(id, token, patch) {
      return (await call(RPC.patchRun, { p_property: id, p_token: token, p_patch: { ...patch } })) === true;
    },

    async getWork(propertyId, workId) {
      return (await run(from(TABLES.changes).select("*").eq("property_id", propertyId).eq("id", workId).maybeSingle())) ?? null;
    },
    async saveWork(propertyId, { id, ...values }) {
      if (!id) return run(from(TABLES.changes).insert({ ...values, property_id: propertyId }).select("*").single());
      return (await run(from(TABLES.changes).update(values).eq("property_id", propertyId).eq("id", id).select("*").maybeSingle())) ?? null;
    },
    async deleteWork(propertyId, workId) {
      const rows = await run(from(TABLES.changes).delete().eq("property_id", propertyId).eq("id", workId).select("id"));
      return (rows ?? []).length > 0;
    },

    // 질문 목록을 통째로 바꾼다(자리 = 배열 순서). 한 묶음이라 반쯤 바뀐 목록이 남지 않는다.
    async saveQuestions(propertyId, questions) {
      await call(RPC.replaceQuestions, { p_property: propertyId, p_questions: [...questions].map((question) => question ?? null) });
    },

    // 그날의 기록 저장(같은 날·같은 AI·같은 질문은 한 줄 — 덮어쓴다)과 지우기(pairs)를 한 묶음으로. 지운 줄 [{ ai, question }] 을 돌려준다.
    async saveLogs(propertyId, day, rows, pairs) {
      const removed = await call(RPC.saveLogs, { p_property: propertyId, p_day: day, p_rows: rows.map(each(logRow)), p_delete: pairs.map(each(pairRow)) });
      return Array.isArray(removed) ? removed.map(pairRow) : [];
    },
    async deleteLog(propertyId, logId) {
      const rows = await run(from(TABLES.logs).delete().eq("property_id", propertyId).eq("id", logId).select("id"));
      return (rows ?? []).length > 0;
    },

    // ── 챗GPT·제미나이 매일 묻기. 표가 아직 없으면(대표 SQL 실행 전) isSetupMissing 인 오류를 던진다 — 부르는 쪽이 '준비 전'으로 다룬다.
    // 설정 줄(찾는 이름·켜짐 상태). 줄이 없는 홈페이지는 '꺼짐'이다.
    async listAiSettings(propertyIds) {
      if (Array.isArray(propertyIds) && !propertyIds.length) return [];
      return readAll(() => {
        const query = from(TABLES.aiSettings).select("*");
        return (Array.isArray(propertyIds) ? query.in("property_id", propertyIds) : query).order("property_id");
      });
    },
    async saveAiSettings(propertyId, patch) {
      return run(from(TABLES.aiSettings).upsert({ property_id: propertyId, ...pick(patch, AI_SETTING_PATCH) }, { onConflict: "property_id" }).select("*").single());
    },
    // 요청 줄을 먼저 만든다. 이미 있는 (홈페이지·날짜·오전/오후·AI·질문·회차)는 건너뛰고, **새로 만든 줄만** 돌려준다 —
    // 겹쳐 돈 다른 실행이 먼저 만든 요청은 여기서 빠지므로 두 번 보내지 않는다.
    async insertAiAsks(rows) {
      if (!rows.length) return [];
      return (await run(from(TABLES.aiAsks).upsert(rows, { onConflict: AI_ASK_KEY, ignoreDuplicates: true }).select(AI_ASK_COLUMNS))) ?? [];
    },
    // 상태가 expect 일 때만 고친다(늦게 끝난 다른 실행이 덮지 못한다). 고쳤으면 true.
    async updateAiAsk(id, expect, patch) {
      const rows = await run(from(TABLES.aiAsks).update(pick(patch, AI_ASK_PATCH)).eq("id", id).eq("status", expect).select("id"));
      return (rows ?? []).length > 0;
    },
    // 기간 안의 요청 줄(원문 없이). 화면 숫자와 하루·28일 상한 계산에 쓴다.
    async listAiAsks(propertyIds, fromDay) {
      if (!propertyIds.length) return [];
      return readAll(() => from(TABLES.aiAsks).select(AI_ASK_COLUMNS).in("property_id", propertyIds).gte("day", fromDay)
        .order("property_id").order("day").order("id"));
    },
    // 아직 끝나지 않은 요청(만들기만 함·보냄). 오래된 것부터.
    async listOpenAiAsks() {
      return readAll(() => from(TABLES.aiAsks).select(AI_ASK_COLUMNS).in("status", ["queued", "sent"]).order("created_at").order("id"));
    },
    // 화면에 펼쳐 보일 답의 원문만 따로 읽는다. { [id]: answer }
    async getAiAnswers(ids) {
      const found = {};
      // 주소에 실리는 번호 목록이 길어지지 않게 100개씩 읽는다.
      for (let offset = 0; offset < ids.length; offset += 100) {
        const part = ids.slice(offset, offset + 100);
        // eslint-disable-next-line no-await-in-loop
        for (const row of await readAll(() => from(TABLES.aiAsks).select("id, answer").in("id", part).order("id"))) found[row.id] = row.answer ?? "";
      }
      return found;
    },
    // 30일이 지난 답 원문을 비운다(숫자·요약 줄은 남는다). 비운 줄 수.
    async clearAiAnswers(beforeDay) {
      const rows = await run(from(TABLES.aiAsks).update({ answer: null }).lt("day", beforeDay).not("answer", "is", null).select("id"));
      return (rows ?? []).length;
    },
    // 찾는 이름을 바꿨을 때 다시 판정할 줄: 받은 답 가운데 원문이 남아 있는 것(원문은 30일 보관 — 화면이 세는 28일을 덮는다).
    async listAiAnswerRows(propertyId, fromDay) {
      return readAll(() => from(TABLES.aiAsks).select("id, answer, named, excerpt").eq("property_id", propertyId).eq("status", "done")
        .gte("day", fromDay).not("answer", "is", null).order("id"));
    },
    async getAiAccount() {
      return (await run(from(TABLES.aiAccount).select("*").eq("id", 1).maybeSingle())) ?? null;
    },
    // 정기 실행의 표: 아무도 쥐지 않았거나 쥔 시각이 지났을 때만 until 까지 쥔다(한 문장으로 견주고 바꾼다). 쥐었으면 true.
    async lockAiRun(nowIso, untilIso) {
      const rows = await run(from(TABLES.aiAccount).update({ run_until: untilIso }).eq("id", 1)
        .or(`run_until.is.null,run_until.lt."${nowIso}"`).select("id"));
      return (rows ?? []).length > 0;
    },
    // 제가 쥔 표만 놓는다(시간이 지나 다른 실행이 쥔 표는 건드리지 않는다).
    async unlockAiRun(untilIso) {
      await run(from(TABLES.aiAccount).update({ run_until: null }).eq("id", 1).eq("run_until", untilIso).select("id"));
    },
    async saveAiAccount(patch) {
      return run(from(TABLES.aiAccount).upsert({ id: 1, ...pick(patch, AI_ACCOUNT_PATCH) }, { onConflict: "id" }).select("*").single());
    },
  };
}

// ───────── 메모리(시험·화면 시험대). seed 는 sample.mjs 의 sampleSeed() 모양이다.
// DB 함수와 같은 규칙을 흉내 낸다: 작업 표 검사, 구간 바꿔 끼우기, 큰 쪽·이른 쪽, '고칠 것' 보호,
// 그리고 묶음 — 줄이 하나라도 틀리면 던지고 아무것도 바꾸지 않는다(먼저 다 검사한 뒤에 쓴다).

const DAY = /^\d{4}-\d{2}-\d{2}$/u;
const isDay = (value) => typeof value === "string" && DAY.test(value);
const isCount = (value) => Number.isSafeInteger(value) && value >= 0;
const isPosition = (value) => value === null || value === undefined || Number.isFinite(value);
const lengthOf = (value) => Array.from(String(value)).length;
const LOG_AIS = ["chatgpt", "perplexity", "gemini", "naver"];
const isHost = (value) => typeof value === "string" && value === value.toLowerCase() && value.length >= 4 && value.length <= 253; // DB 의 site_host 조건
const bad = (code = CHECK_VIOLATION) => new StoreError(code);
// DB 의 greatest·least 처럼 빈 값은 건너뛴다.
const greatest = (a, b) => (!a ? b ?? null : !b ? a : a > b ? a : b);
const least = (a, b) => (!a ? b ?? null : !b ? a : a < b ? a : b);

export function createMemoryStore(seed = {}) {
  const db = Object.fromEntries(["clients", "properties", "daily", "items", "checks", "changes", "questions", "logs", "aiSettings", "aiAsks"]
    .map((name) => [name, structuredClone(seed[name] ?? [])]));
  let aiAccount = { id: 1, balance: null, state: "ok", out_since: null, checked_at: null, run_until: null, ...structuredClone(seed.aiAccount ?? {}) };
  // 작업 표. DB 에서는 홈페이지 줄의 busy_token·busy_until 칸이다. 여기서는 줄에 싣지 않고 따로 둔다.
  // at: 표를 쥔 실행의 '지금'(주입된 시각). DB 함수가 now() 로 적는 시각을 여기서는 이 값으로 적는다.
  const runs = new Map();
  const copy = (value) => structuredClone(value);
  const now = () => new Date().toISOString();
  const text = (value) => String(value ?? "");
  const byCreated = (a, b) => text(a.created_at).localeCompare(text(b.created_at));
  const children = ["daily", "items", "checks", "changes", "questions", "logs", "aiSettings", "aiAsks"];
  const propertyOf = (id) => db.properties.find((row) => row.id === id) ?? null;
  const runOf = (id, token) => {
    const run = runs.get(id);
    return token && run?.token === token ? run : null;
  };
  const stamp = (run) => new Date(run.at).toISOString();

  function remove(name, keep) {
    const gone = db[name].filter((row) => !keep(row));
    db[name] = db[name].filter(keep);
    return gone;
  }

  return {
    async listProperties() {
      return copy([...db.properties].sort(byCreated));
    },
    async getProperty(id) {
      return copy(propertyOf(id));
    },
    async insertProperty(row) {
      const clash = db.properties.some((item) => item.site_host === row.site_host
        || (row.client_id && item.client_id === row.client_id));
      if (clash) throw new StoreError(UNIQUE_VIOLATION);
      const created = {
        id: randomUUID(), client_id: null, label: "", google_site: null, google_kind: null, state: "perm", error_code: null,
        error_since: null, is_public: false, paused: false, consent_by: null, consent_at: null, data_from: null, final_through: null,
        collected_at: null, collect_tried_at: null, items_at: null, checked_at: null, check_tried_at: null, ai_seen: false, ai_collected_at: null,
        ai_final_through: null, connect_tried: false,
        created_at: now(), updated_at: now(), ...copy(row),
      };
      db.properties.push(created);
      return copy(created);
    },
    async updateProperty(id, patch) {
      const found = propertyOf(id);
      if (!found) return null;
      if (patch.site_host && db.properties.some((row) => row !== found && row.site_host === patch.site_host)) throw new StoreError(UNIQUE_VIOLATION);
      Object.assign(found, copy(patch), { updated_at: now() });
      return copy(found);
    },
    async deleteProperty(id) {
      db.properties = db.properties.filter((row) => row.id !== id);
      for (const name of children) db[name] = db[name].filter((row) => row.property_id !== id);
      runs.delete(id);
    },
    async listAdvertisers() {
      return copy(db.clients.map(({ id, name, status }) => ({ id, name, status: status ?? "active" }))
        .sort((a, b) => text(a.name).localeCompare(text(b.name), "ko")));
    },

    async loadSiteRows(propertyIds, { dailyFrom = "0001-01-01", logsFrom = "0001-01-01" } = {}) {
      return copy(groupRows(propertyIds, {
        daily: db.daily.filter((row) => row.day >= dailyFrom).sort((a, b) => text(a.day).localeCompare(text(b.day)) || text(a.scope).localeCompare(text(b.scope))), // DB 와 같은 순서
        items: [...db.items].sort((a, b) => a.rank - b.rank),
        checks: db.checks,
        changes: [...db.changes].sort(byCreated),
        questions: [...db.questions].sort((a, b) => a.position - b.position),
        logs: db.logs.filter((row) => row.asked_on >= logsFrom),
      }));
    },

    // 만료는 주입된 시각(nowMs)으로 본다. DB 와 같게 10~600초로 맞춘다. 만료 시각이 '지금'보다 앞일 때만 다른 실행이 가져간다.
    async beginRun(id, seconds, nowMs = Date.now()) {
      if (!propertyOf(id)) return null;
      const held = runs.get(id);
      if (held && !(held.until < nowMs)) return null;
      const token = randomUUID();
      runs.set(id, { token, at: nowMs, until: nowMs + Math.min(Math.max(Number.isFinite(seconds) ? seconds : 60, 10), 600) * 1000 });
      return token;
    },
    async endRun(id, token) {
      if (!runOf(id, token)) return false;
      runs.delete(id);
      return true;
    },
    async applyDaily(id, token, googleSite, scope, from_, to, rows) {
      if (!["all", "ai"].includes(scope) || !isDay(from_) || !isDay(to) || from_ > to) throw bad(BAD_ARGUMENT);
      const found = propertyOf(id);
      const run = runOf(id, token);
      if (!found || !run || (found.google_site ?? null) !== (googleSite ?? null)) return false;
      // 먼저 다 검사한다(하나라도 틀리면 아무것도 바꾸지 않는다)
      const list = Array.isArray(rows) ? rows : [];
      if (list.some(isMissing)) throw bad(BAD_ARGUMENT); // 빈 자리(null)가 섞인 묶음은 통째로 거절
      for (const row of list) {
        if (!isDay(row?.day) || !Number.isSafeInteger(row.impressions) || !Number.isSafeInteger(row.clicks) || !isPosition(row.position)) throw bad(BAD_ARGUMENT);
      }
      const kept = list.filter((row) => row.day >= from_ && row.day <= to); // 구간 밖의 줄은 넣지 않는다
      if (kept.some((row) => !isCount(row.impressions) || !isCount(row.clicks))) throw bad();
      if (new Set(kept.map((row) => row.day)).size !== kept.length) throw bad(UNIQUE_VIOLATION);
      db.daily = db.daily.filter((row) => !(row.property_id === id && row.scope === scope && row.day >= from_ && row.day <= to));
      db.daily.push(...kept.map((row) => ({ property_id: id, scope, ...dailyRow(row) })));
      const first = kept.map((row) => row.day).sort()[0] ?? null;
      if (scope === "all") {
        Object.assign(found, { final_through: greatest(found.final_through, to), data_from: least(found.data_from, first), updated_at: now() });
      } else {
        Object.assign(found, {
          ai_final_through: least(greatest(found.ai_final_through, to), found.final_through ?? to), // 전체 확정일을 넘지 않는다
          ai_seen: found.ai_seen === true || kept.length > 0,
          ai_collected_at: stamp(run),
          updated_at: now(),
        });
      }
      return true;
    },
    async applyItems(id, token, googleSite, lists, done) {
      const found = propertyOf(id);
      const run = runOf(id, token);
      if (!found || !run || (found.google_site ?? null) !== (googleSite ?? null)) return false;
      const entries = Object.entries(lists ?? {});
      for (const [kind, rows] of entries) {
        if (!ITEM_KINDS.includes(kind) || !Array.isArray(rows) || rows.some(isMissing)) throw bad(BAD_ARGUMENT);
        if (rows.length > 200) throw bad();
        for (const row of rows) {
          if (typeof row?.name !== "string" || lengthOf(row.name) < 1 || lengthOf(row.name) > 2048 || !isCount(row.impressions) || !isCount(row.clicks)
            || !isPosition(row.position) || !isDay(row.range_start) || !isDay(row.range_end)) throw bad();
        }
      }
      for (const [kind, rows] of entries) {
        db.items = db.items.filter((row) => !(row.property_id === id && row.kind === kind));
        db.items.push(...rows.map((row, index) => ({ property_id: id, kind, rank: index + 1, ...itemRow(row) })));
      }
      if (done === true) Object.assign(found, { items_at: stamp(run), updated_at: now() });
      return true;
    },
    async applyChecks(id, token, siteHost, rows) {
      const found = propertyOf(id);
      const run = runOf(id, token);
      if (!found || !run || found.site_host !== siteHost) return false;
      if ((Array.isArray(rows) ? rows : []).some(isMissing)) throw bad(BAD_ARGUMENT);
      const list = (Array.isArray(rows) ? rows : []).map(checkRow);
      for (const row of list) {
        if (typeof row.item_key !== "string" || lengthOf(row.item_key) < 1 || lengthOf(row.item_key) > 40 || !["bad", "unknown", "ok"].includes(row.status)
          || lengthOf(row.code) > 60 || lengthOf(row.where_label) > 120 || !(row.count === null || Number.isSafeInteger(row.count))
          || !isDay(row.first_seen) || !isDay(row.last_seen)) throw bad();
      }
      if (new Set(list.map((row) => row.item_key)).size !== list.length) throw bad("21000"); // 한 번에 같은 항목을 두 줄 보냄
      for (const row of list) {
        const old = db.checks.find((item) => item.property_id === id && item.item_key === row.item_key);
        if (!old) db.checks.push({ id: randomUUID(), property_id: id, plan_date: null, excluded: false, excluded_by: null, excluded_at: null, ...row });
        else if (!(row.status === "unknown" && old.status === "bad")) Object.assign(old, row); // '확인 못 함'은 '고칠 것'을 덮지 않는다
      }
      Object.assign(found, { checked_at: stamp(run), updated_at: now() });
      return true;
    },
    async setCheckExcluded(propertyId, key, patch) {
      const found = db.checks.find((row) => row.property_id === propertyId && row.item_key === key);
      if (found) Object.assign(found, copy(patch));
      return Boolean(found);
    },
    async changeAddress(id, expectedHost, siteHost, clear) {
      const found = propertyOf(id);
      // 주소가 그대로이고, 구글에 연결한 적이 없는 '권한 필요' 상태일 때만
      if (!found || found.site_host !== expectedHost || found.google_site || found.final_through || found.state !== "perm") return false;
      if (!isHost(siteHost)) throw bad();
      if (db.properties.some((row) => row !== found && row.site_host === siteHost)) throw new StoreError(UNIQUE_VIOLATION);
      if (clear === true) {
        remove("checks", (row) => row.property_id !== id);
        remove("items", (row) => row.property_id !== id);
        Object.assign(found, { checked_at: null, check_tried_at: null, items_at: null });
      }
      Object.assign(found, { site_host: siteHost, connect_tried: false, updated_at: now() });
      runs.delete(id); // 돌고 있던 실행의 저장은 거절된다
      return true;
    },
    async connectSite(id, expectedHost, expectedGoogleSite, patch) {
      const keys = Object.keys(patch ?? {});
      if (!patch || keys.some((key) => !CONNECT_COLUMNS.includes(key))) throw bad(BAD_ARGUMENT);
      const found = propertyOf(id);
      if (!found || found.site_host !== expectedHost || (found.google_site ?? null) !== (expectedGoogleSite ?? null) || found.paused === true) return false;
      const next = { ...found, ...copy(patch) };
      const siteChanged = (next.google_site ?? null) !== (found.google_site ?? null);
      const hostChanged = next.site_host !== found.site_host;
      // 쓰던 속성이 다른 것으로 바뀌는가(처음 연결하는 것은 바뀌는 것이 아니다)
      const switched = Boolean(found.google_site) && siteChanged;
      // 숫자를 받은 곳은 다른 속성으로 바꾸지 않는다(속성이 바뀌면 세는 범위가 달라져 쌓인 숫자와 섞인다).
      // 자료 첫 날이 없어도 날짜 줄이 한 줄이라도 있으면(AI 줄만 있는 경우 등) 받은 곳이다.
      if (switched && (found.data_from || db.daily.some((row) => row.property_id === id))) return false;
      // DB 조건과 같게 먼저 다 본다(하나라도 틀리면 아무것도 바꾸지 않는다)
      if (!isHost(next.site_host) || !["perm", "ok", "error"].includes(next.state) || !(isMissing(next.google_kind) || ["domain", "prefix"].includes(next.google_kind))
        || !(isMissing(next.connect_tried) || typeof next.connect_tried === "boolean") || !(isMissing(next.error_since) || isDay(next.error_since))) throw bad();
      if (hostChanged && db.properties.some((row) => row !== found && row.site_host === next.site_host)) throw new StoreError(UNIQUE_VIOLATION);
      if (switched) {
        // 새 속성은 처음부터 읽는다: 옛 속성으로 받아 둔 목록과 '어디까지 받았는지'를 함께 비운다(날짜 줄은 없다 — 있으면 위에서 거절했다)
        remove("items", (row) => row.property_id !== id);
        Object.assign(found, { final_through: null, ai_final_through: null, collected_at: null, ai_collected_at: null, ai_seen: false, items_at: null });
      }
      Object.assign(found, copy(patch), { updated_at: now() });
      // 주소가 바뀌거나 속성이 교체될 때만 돌고 있던 실행의 표를 무효로 한다. 처음 연결(구글 속성이 비어 있다가 생김)은 무효로 하지 않는다 —
      // 돌고 있던 홈페이지 점검(주소만 본다)의 저장이 거절되지 않게.
      if (switched || hostChanged) runs.delete(id);
      return true;
    },
    async patchRun(id, token, patch) {
      const keys = Object.keys(patch ?? {});
      if (!patch || keys.some((key) => !RUN_COLUMNS.includes(key))) throw bad(BAD_ARGUMENT);
      const found = propertyOf(id);
      if (!found || !runOf(id, token)) return false;
      if (!keys.length) return true; // 빈 저장: 아무 칸도 바꾸지 않고 표가 내 것인지만 본다
      const next = { ...found, ...copy(patch) };
      if (!["perm", "ok", "error"].includes(next.state) || !(isMissing(next.error_since) || isDay(next.error_since))) throw bad();
      Object.assign(found, copy(patch), { updated_at: now() });
      return true;
    },

    async getWork(propertyId, workId) {
      return copy(db.changes.find((row) => row.property_id === propertyId && row.id === workId) ?? null);
    },
    async saveWork(propertyId, { id, ...values }) {
      if (!id) {
        const created = { id: randomUUID(), url: "", is_public: true, done: false, scheduled: null, created_at: now(), updated_at: now(), ...copy(values), property_id: propertyId };
        db.changes.push(created);
        return copy(created);
      }
      const found = db.changes.find((row) => row.property_id === propertyId && row.id === id);
      if (!found) return null;
      Object.assign(found, copy(values), { updated_at: now() });
      return copy(found);
    },
    async deleteWork(propertyId, workId) {
      return remove("changes", (row) => !(row.property_id === propertyId && row.id === workId)).length > 0;
    },

    async saveQuestions(propertyId, questions) {
      const list = [...questions];
      if (list.some(isMissing)) throw bad(BAD_ARGUMENT);
      if (!propertyOf(propertyId)) throw bad(NO_PROPERTY); // 없는 홈페이지(DB 함수가 그 행을 먼저 잠근다)
      if (list.length > 5 || list.some((question) => typeof question !== "string" || lengthOf(question) < 1 || lengthOf(question) > 80)) throw bad();
      remove("questions", (row) => row.property_id !== propertyId);
      db.questions.push(...list.map((question, index) => ({ property_id: propertyId, position: index + 1, question })));
    },

    async saveLogs(propertyId, day, rows, pairs) {
      if (!isDay(day) || rows.some(isMissing) || pairs.some(isMissing)) throw bad(BAD_ARGUMENT);
      const list = rows.map(logRow);
      if (!propertyOf(propertyId)) throw bad(NO_PROPERTY); // 없는 홈페이지(DB 함수가 그 행을 먼저 잠근다)
      for (const row of list) {
        if (!LOG_AIS.includes(row.ai) || typeof row.question !== "string" || lengthOf(row.question) < 1 || lengthOf(row.question) > 80
          || lengthOf(row.cite_url) > 300 || !["manual", "api"].includes(row.method)) throw bad();
      }
      if (new Set(list.map((row) => `${row.ai}\n${row.question}`)).size !== list.length) throw bad("21000");
      for (const row of list) {
        const old = db.logs.find((item) => item.property_id === propertyId && item.asked_on === day && item.ai === row.ai && item.question === row.question);
        if (old) Object.assign(old, row, { updated_at: now() });
        else db.logs.push({ id: randomUUID(), property_id: propertyId, asked_on: day, ...row, created_at: now(), updated_at: now() });
      }
      const hit = (row) => row.property_id === propertyId && row.asked_on === day
        && pairs.some((pair) => pair.ai === row.ai && pair.question === row.question);
      return copy(remove("logs", (row) => !hit(row)).map(pairRow));
    },
    async deleteLog(propertyId, logId) {
      return remove("logs", (row) => !(row.property_id === propertyId && row.id === logId)).length > 0;
    },

    // ── 챗GPT·제미나이 매일 묻기(DB 의 제약을 흉내 낸다: 한 요청 한 줄, 정해진 값만).
    async listAiSettings(propertyIds) {
      return copy(db.aiSettings.filter((row) => !Array.isArray(propertyIds) || propertyIds.includes(row.property_id)));
    },
    async saveAiSettings(propertyId, patch) {
      if (!propertyOf(propertyId)) throw bad("23503"); // 없는 홈페이지
      const values = pick(patch, AI_SETTING_PATCH);
      let found = db.aiSettings.find((row) => row.property_id === propertyId);
      const next = { names: [], state: "off", stopped_on: null, started_at: null, ...found, ...copy(values) };
      if (!["off", "on", "stopped"].includes(next.state) || !Array.isArray(next.names) || next.names.length > 5
        || (next.state === "on" && !next.names.length) || !(isMissing(next.stopped_on) || isDay(next.stopped_on))) throw bad();
      if (!found) {
        found = { property_id: propertyId, created_at: now() };
        db.aiSettings.push(found);
      }
      Object.assign(found, next, { updated_at: now() });
      return copy(found);
    },
    async insertAiAsks(rows) {
      const made = [];
      for (const row of rows) {
        if (!propertyOf(row.property_id)) throw bad("23503");
        if (!isDay(row.day) || !["am", "pm"].includes(row.slot) || !["chatgpt", "gemini"].includes(row.ai) || ![0, 1].includes(row.attempt ?? 0)
          || typeof row.question !== "string" || lengthOf(row.question) < 1 || lengthOf(row.question) > 80) throw bad();
      }
      for (const row of rows) {
        const attempt = row.attempt ?? 0;
        const same = (item) => item.property_id === row.property_id && item.day === row.day && item.slot === row.slot
          && item.ai === row.ai && item.question === row.question && item.attempt === attempt;
        if (db.aiAsks.some(same)) continue; // 이미 있는 요청은 건너뛴다
        const created = {
          id: randomUUID(), status: "queued", vendor_id: null, cost: 0, sent_at: null, done_at: null, named: null, cited: null, sources_ok: null,
          model: null, excerpt: null, answer: null, sources: null, brands: null, created_at: now(), ...copy(row), attempt,
        };
        db.aiAsks.push(created);
        made.push(created);
      }
      return copy(made.map(({ answer, ...row }) => row));
    },
    async updateAiAsk(id, expect, patch) {
      const found = db.aiAsks.find((row) => row.id === id && row.status === expect);
      if (!found) return false;
      const values = pick(patch, AI_ASK_PATCH);
      if (Object.hasOwn(values, "status") && !["queued", "sent", "done", "failed", "missed"].includes(values.status)) throw bad();
      if (lengthOf(values.answer ?? "") > 60000 || lengthOf(values.excerpt ?? "") > 200) throw bad();
      if ((values.status ?? found.status) === "sent" && isMissing(values.vendor_id ?? found.vendor_id)) throw bad(); // '보냄'에는 접수 번호가 있어야 한다
      Object.assign(found, copy(values));
      return true;
    },
    async listAiAsks(propertyIds, fromDay) {
      return copy(db.aiAsks.filter((row) => propertyIds.includes(row.property_id) && row.day >= fromDay)
        .sort((a, b) => text(a.day).localeCompare(text(b.day))).map(({ answer, ...row }) => row));
    },
    async listOpenAiAsks() {
      return copy(db.aiAsks.filter((row) => ["queued", "sent"].includes(row.status)).sort(byCreated).map(({ answer, ...row }) => row));
    },
    async getAiAnswers(ids) {
      return Object.fromEntries(db.aiAsks.filter((row) => ids.includes(row.id)).map((row) => [row.id, row.answer ?? ""]));
    },
    async clearAiAnswers(beforeDay) {
      const old = db.aiAsks.filter((row) => row.day < beforeDay && row.answer !== null && row.answer !== undefined);
      for (const row of old) row.answer = null;
      return old.length;
    },
    async listAiAnswerRows(propertyId, fromDay) {
      return copy(db.aiAsks.filter((row) => row.property_id === propertyId && row.status === "done" && row.day >= fromDay && !isMissing(row.answer))
        .map(({ id, answer, named, excerpt }) => ({ id, answer, named, excerpt })));
    },
    async getAiAccount() {
      return copy(aiAccount);
    },
    async lockAiRun(nowIso, untilIso) {
      if (aiAccount.run_until && !(aiAccount.run_until < nowIso)) return false;
      aiAccount.run_until = untilIso;
      return true;
    },
    async unlockAiRun(untilIso) {
      if (aiAccount.run_until === untilIso) aiAccount.run_until = null;
    },
    async saveAiAccount(patch) {
      const next = { ...aiAccount, ...copy(pick(patch, AI_ACCOUNT_PATCH)) };
      if (!["ok", "low", "out"].includes(next.state)) throw bad();
      aiAccount = next;
      return copy(aiAccount);
    },
  };
}
