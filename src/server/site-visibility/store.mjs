// '검색·AI 노출' 표 7개를 읽고 쓰는 얇은 층. 무엇을 언제 쓰는지(규칙)는 collect.mjs 와 핸들러에 있다.
// createSupabaseStore(운영)와 createMemoryStore(시험·화면 시험대)가 같은 함수 집합을 가진다.
// 실패는 던진다. DB 가 준 글은 응답에 싣지 않고, 부르는 쪽이 고정 문구로 바꾼다.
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
});

export const CONFLICT = Object.freeze({
  daily: "property_id,day,scope",
  items: "property_id,kind,rank",
  checks: "property_id,item_key",
  logs: "property_id,asked_on,ai,question",
  questions: "property_id,position",
});

const DAILY_COLUMNS = "property_id, day, scope, impressions, clicks, position";
const ITEM_COLUMNS = "property_id, kind, rank, name, impressions, clicks, position";
const PAGE_SIZE = 1000; // Supabase 가 한 번에 돌려주는 줄 수의 기본 상한. 넘는 표는 나눠 읽는다.
export const UNIQUE_VIOLATION = "23505";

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

const DELETE_CHUNK = 100;
const RAISABLE = new Set(["final_through", "ai_final_through"]);
const DAY = /^\d{4}-\d{2}-\d{2}$/u;

// 조건 글에 끼워 넣는 값이라 모양을 먼저 본다(부르는 쪽 실수).
function checkRaise(column, day) {
  if (!RAISABLE.has(column) || typeof day !== "string" || !DAY.test(day)) throw new TypeError("raiseDay: 칸 이름이나 날짜가 맞지 않습니다.");
}

// 저장된 날 가운데 이번 답에 없는 날
function staleDays(stored, rows) {
  const keep = new Set(rows.map((row) => row.day));
  return stored.map((row) => row.day).filter((day) => !keep.has(day));
}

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

    // 다시 읽은 확정 구간 [start, end] 를 바꿔 끼운다: 새 줄을 덮어쓴 뒤, 이번 답에 없는 날의 옛 줄을 지운다
    // (그날은 줄이 없다 = 노출 0). 같은 날은 덮어쓰므로 줄이 늘지 않는다. 구간 밖의 줄은 건드리지 않는다.
    async replaceDailyRange(propertyId, scope, start, end, rows) {
      if (rows.length) await run(from(TABLES.daily).upsert(rows, { onConflict: CONFLICT.daily }));
      const own = () => from(TABLES.daily);
      const stored = await readAll(() => own().select("day").eq("property_id", propertyId).eq("scope", scope).gte("day", start).lte("day", end).order("day"));
      const stale = staleDays(stored, rows);
      for (let index = 0; index < stale.length; index += DELETE_CHUNK) {
        // eslint-disable-next-line no-await-in-loop
        await run(own().delete().eq("property_id", propertyId).eq("scope", scope).in("day", stale.slice(index, index + DELETE_CHUNK)));
      }
      return stale.length;
    },
    // 확정일은 DB 에서도 뒤로 가지 않는다: 값이 없거나 더 이른 날일 때만 올린다(늦게 끝난 옛 실행이 덮지 못한다). 올렸으면 true.
    async raiseDay(id, column, day) {
      checkRaise(column, day);
      const rows = await run(from(TABLES.properties).update({ [column]: day }).eq("id", id).or(`${column}.is.null,${column}.lt.${day}`).select("id"));
      return (rows ?? []).length > 0;
    },
    // 한 종류를 통째로 바꾼다: 먼저 덮어쓰고 남는 꼬리를 지운다(중간에 실패해도 목록이 비지 않는다).
    async replaceItems(propertyId, kind, rows) {
      const ranked = rows.map((row, index) => ({ ...row, property_id: propertyId, kind, rank: index + 1 }));
      if (ranked.length) await run(from(TABLES.items).upsert(ranked, { onConflict: CONFLICT.items }));
      await run(from(TABLES.items).delete().eq("property_id", propertyId).eq("kind", kind).gt("rank", ranked.length));
    },
    // 보낸 칸만 바뀐다: 제외 표시(excluded…)와 예정일(plan_date)은 보내지 않으므로 그대로 남는다.
    async upsertChecks(rows) {
      if (rows.length) await run(from(TABLES.checks).upsert(rows, { onConflict: CONFLICT.checks }));
    },
    async setCheckExcluded(propertyId, key, patch) {
      const rows = await run(from(TABLES.checks).update(patch).eq("property_id", propertyId).eq("item_key", key).select("id"));
      return (rows ?? []).length > 0;
    },
    // 주소가 바뀐 홈페이지: 옛 주소의 점검 결과와 받아 둔 목록을 지운다(작업·기록·질문은 남긴다).
    async clearChecks(propertyId) {
      await run(from(TABLES.checks).delete().eq("property_id", propertyId));
    },
    async clearItems(propertyId) {
      await run(from(TABLES.items).delete().eq("property_id", propertyId));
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

    async saveQuestions(propertyId, questions) {
      const rows = questions.map((question, index) => ({ property_id: propertyId, position: index + 1, question }));
      if (rows.length) await run(from(TABLES.questions).upsert(rows, { onConflict: CONFLICT.questions }));
      await run(from(TABLES.questions).delete().eq("property_id", propertyId).gt("position", rows.length));
    },

    // 같은 날·같은 AI·같은 질문은 한 줄이다(다시 저장하면 덮어쓴다).
    async upsertLogs(rows) {
      if (rows.length) await run(from(TABLES.logs).upsert(rows, { onConflict: CONFLICT.logs }));
    },
    // 지운 줄을 돌려준다. 질문 글은 조건 값으로만 넘긴다(조회 글에 끼워 넣지 않는다).
    async deleteLogs(propertyId, day, pairs) {
      const removed = [];
      for (const { ai, question } of pairs) {
        // eslint-disable-next-line no-await-in-loop
        const rows = await run(from(TABLES.logs).delete()
          .eq("property_id", propertyId).eq("asked_on", day).eq("ai", ai).eq("question", question).select("id, ai, question"));
        removed.push(...(rows ?? []));
      }
      return removed;
    },
    async deleteLog(propertyId, logId) {
      const rows = await run(from(TABLES.logs).delete().eq("property_id", propertyId).eq("id", logId).select("id"));
      return (rows ?? []).length > 0;
    },
  };
}

// ───────── 메모리(시험·화면 시험대). seed 는 sample.mjs 의 sampleSeed() 모양이다.

export function createMemoryStore(seed = {}) {
  const db = Object.fromEntries(["clients", "properties", "daily", "items", "checks", "changes", "questions", "logs"]
    .map((name) => [name, structuredClone(seed[name] ?? [])]));
  const copy = (value) => structuredClone(value);
  const now = () => new Date().toISOString();
  const text = (value) => String(value ?? "");
  const byCreated = (a, b) => text(a.created_at).localeCompare(text(b.created_at));
  const children = ["daily", "items", "checks", "changes", "questions", "logs"];

  // DB 의 유일 조건과 같게: 같은 줄이 있으면 보낸 칸만 덮어쓰고, 없으면 넣는다.
  function upsert(name, rows, keys, defaults = () => ({})) {
    for (const row of rows) {
      const found = db[name].find((item) => keys.every((key) => item[key] === row[key]));
      if (found) Object.assign(found, copy(row));
      else db[name].push({ ...defaults(), ...copy(row) });
    }
  }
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
      return copy(db.properties.find((row) => row.id === id) ?? null);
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
      const found = db.properties.find((row) => row.id === id);
      if (!found) return null;
      if (patch.site_host && db.properties.some((row) => row !== found && row.site_host === patch.site_host)) throw new StoreError(UNIQUE_VIOLATION);
      Object.assign(found, copy(patch), { updated_at: now() });
      return copy(found);
    },
    async deleteProperty(id) {
      db.properties = db.properties.filter((row) => row.id !== id);
      for (const name of children) db[name] = db[name].filter((row) => row.property_id !== id);
    },
    async listAdvertisers() {
      return copy(db.clients.map(({ id, name, status }) => ({ id, name, status: status ?? "active" }))
        .sort((a, b) => text(a.name).localeCompare(text(b.name), "ko")));
    },

    async loadSiteRows(propertyIds, { dailyFrom = "0001-01-01", logsFrom = "0001-01-01" } = {}) {
      return copy(groupRows(propertyIds, {
        daily: db.daily.filter((row) => row.day >= dailyFrom),
        items: [...db.items].sort((a, b) => a.rank - b.rank),
        checks: db.checks,
        changes: [...db.changes].sort(byCreated),
        questions: [...db.questions].sort((a, b) => a.position - b.position),
        logs: db.logs.filter((row) => row.asked_on >= logsFrom),
      }));
    },

    async replaceDailyRange(propertyId, scope, start, end, rows) {
      upsert("daily", rows, ["property_id", "day", "scope"]);
      const inRange = (row) => row.property_id === propertyId && row.scope === scope && row.day >= start && row.day <= end;
      const stale = new Set(staleDays(db.daily.filter(inRange), rows));
      return remove("daily", (row) => !(inRange(row) && stale.has(row.day))).length;
    },
    async raiseDay(id, column, day) {
      checkRaise(column, day);
      const found = db.properties.find((row) => row.id === id);
      if (!found || (found[column] && found[column] >= day)) return false;
      Object.assign(found, { [column]: day, updated_at: now() });
      return true;
    },
    async replaceItems(propertyId, kind, rows) {
      const ranked = rows.map((row, index) => ({ ...row, property_id: propertyId, kind, rank: index + 1 }));
      upsert("items", ranked, ["property_id", "kind", "rank"]);
      remove("items", (row) => !(row.property_id === propertyId && row.kind === kind && row.rank > ranked.length));
    },
    async upsertChecks(rows) {
      upsert("checks", rows, ["property_id", "item_key"], () => ({
        id: randomUUID(), plan_date: null, excluded: false, excluded_by: null, excluded_at: null,
      }));
    },
    async setCheckExcluded(propertyId, key, patch) {
      const found = db.checks.find((row) => row.property_id === propertyId && row.item_key === key);
      if (found) Object.assign(found, copy(patch));
      return Boolean(found);
    },
    async clearChecks(propertyId) {
      remove("checks", (row) => row.property_id !== propertyId);
    },
    async clearItems(propertyId) {
      remove("items", (row) => row.property_id !== propertyId);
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
      const rows = questions.map((question, index) => ({ property_id: propertyId, position: index + 1, question }));
      upsert("questions", rows, ["property_id", "position"]);
      remove("questions", (row) => !(row.property_id === propertyId && row.position > rows.length));
    },

    async upsertLogs(rows) {
      upsert("logs", rows, ["property_id", "asked_on", "ai", "question"], () => ({
        id: randomUUID(), named: false, cited: false, cite_url: "", method: "manual", created_at: now(), updated_at: now(),
      }));
    },
    async deleteLogs(propertyId, day, pairs) {
      const hit = (row) => row.property_id === propertyId && row.asked_on === day
        && pairs.some((pair) => pair.ai === row.ai && pair.question === row.question);
      return copy(remove("logs", (row) => !hit(row)).map(({ id, ai, question }) => ({ id, ai, question })));
    },
    async deleteLog(propertyId, logId) {
      return remove("logs", (row) => !(row.property_id === propertyId && row.id === logId)).length > 0;
    },
  };
}
