// 승인된 목업의 예시 6곳을 표의 줄로 바꾼 것. 시험과 화면 시험대(로컬)에서만 쓴다.
// 예시 이름과 example 주소뿐이다. 실제 고객 자료를 넣지 않는다.
// 숫자·검색어·작업·기록은 fixtures/sample-sites.json(10판 목업 data.json 사본. 기록은 서버가 내보내는 서비스 순서로 두고,
// 아직 만들지 않은 애널리틱스 예시 — AI 에서 온 방문·들어온 글 — 는 넣지 않았다)에서 읽고,
// 표에만 있는 사실(수집·점검 시각, 오류 부호, 점검 부호)은 아래에 손으로 적었다.
import fs from "node:fs";
import { okCode } from "./check-catalog.mjs";
import { AI_LABELS, CHECK_KEYS } from "./summary.mjs";

const FIXTURE = new URL("./fixtures/sample-sites.json", import.meta.url);

export const SAMPLE_TODAY = "2026-12-23";
export const SAMPLE_NOW_MS = Date.parse("2026-12-23T09:00:00+09:00");

// 표에만 있는 사실. final: 확정 자료 마지막 날, from: 구글 자료 첫 날.
const FACTS = {
  a: { collected: "2026-12-23T06:10:00+09:00", checked: "2026-12-23T06:20:00+09:00", final: "2026-12-20", from: "2026-10-26", kind: "domain" },
  b: { collected: "2026-12-23T06:11:00+09:00", checked: "2026-12-23T06:21:00+09:00", final: "2026-12-20", from: "2026-10-26", kind: "domain" },
  c: { collected: "2026-12-23T06:12:00+09:00", checked: "2026-12-23T06:22:00+09:00", final: "2026-12-20", from: "2026-10-26", kind: "prefix" },
  d: { collected: null, checked: "2026-12-23T06:23:00+09:00", final: null, from: null, kind: null },
  e: {
    collected: "2026-12-18T06:09:00+09:00", checked: "2026-12-23T06:24:00+09:00", final: "2026-12-15", from: "2026-10-26", kind: "domain",
    error: { code: "google_no_response", since: "2026-12-19" },
  },
  f: { collected: "2026-12-23T06:13:00+09:00", checked: "2026-12-23T06:25:00+09:00", final: "2026-12-20", from: "2026-12-08", kind: "domain" },
};

// 점검에서 걸린 항목(부호). 적지 않은 항목은 정상이다. '확인 못 함'은 부호 뒤에 이유를 붙여 저장한다(check-catalog.mjs storedCode).
const FINDINGS = {
  a: [
    { key: "큰 제목", status: "bad", code: "h1_multiple", where: "첫 화면", count: 2, since: "2026-12-14", plan: "2026-12-28" },
    { key: "자주 묻는 질문", status: "bad", code: "faq_mismatch", where: "자주 묻는 질문", since: "2026-12-20" },
    { key: "사이트맵", status: "unknown", code: "sitemap_unknown:slow", where: "", since: "2026-12-22" },
  ],
  c: [{ key: "제목", status: "bad", code: "title_duplicate", where: "주문 안내 외 2곳", count: 3, since: "2026-12-15" }],
  d: [{ key: "검색용 정보", status: "bad", code: "org_missing", where: "첫 화면", since: "2026-12-22" }],
  e: [
    { key: "접속", status: "bad", code: "access_blocked", where: "첫 화면", since: "2026-12-19" },
    { key: "제목", status: "bad", code: "title_missing", where: "제품 목록", since: "2026-12-11" },
    { key: "자주 묻는 질문", status: "bad", code: "faq_mismatch", where: "자주 묻는 질문", since: "2026-12-11" },
  ],
};

const AI_CODES = Object.fromEntries(Object.entries(AI_LABELS).map(([code, label]) => [label, code]));
const ITEM_KINDS = { queries: "query", pages: "page", aipages: "ai_page" };

// 보기 쉬운 고정 uuid: 종류 숫자 + 일련번호
const uid = (kind, number) => `0000000${kind}-0000-4000-8000-${String(number).padStart(12, "0")}`;
export const samplePropertyId = (letter) => uid(1, "abcdef".indexOf(letter) + 1);
export const sampleClientId = (letter) => uid(2, "abcdef".indexOf(letter) + 1);

const stamp = (minutes) => new Date(Date.parse("2026-12-01T00:00:00+09:00") + minutes * 60_000).toISOString();

// 목업 예시 자료(정답). 시험이 buildSite 결과와 견준다.
export function sampleExpected() {
  return JSON.parse(fs.readFileSync(FIXTURE, "utf8"));
}

// createMemoryStore(sampleSeed()) 로 쓰는 표 줄.
export function sampleSeed() {
  const seed = { clients: [], properties: [], daily: [], items: [], checks: [], changes: [], questions: [], logs: [] };
  let serial = 0;
  for (const [index, site] of sampleExpected().clients.entries()) {
    const fact = FACTS[site.id];
    const propertyId = samplePropertyId(site.id);
    const clientId = sampleClientId(site.id);
    seed.clients.push({ id: clientId, name: site.name, status: "active" });
    seed.properties.push({
      id: propertyId,
      client_id: clientId,
      label: null,
      site_host: site.site,
      google_site: fact.kind === "domain" ? `sc-domain:${site.site}` : fact.kind === "prefix" ? `https://${site.site}/` : null,
      google_kind: fact.kind,
      state: fact.error ? "error" : fact.kind ? "ok" : "perm",
      error_code: fact.error?.code ?? null,
      error_since: fact.error?.since ?? null,
      is_public: site.open,
      paused: false,
      consent_by: "owner",
      consent_at: stamp(index),
      data_from: fact.from,
      final_through: fact.final,
      collected_at: fact.collected,
      collect_tried_at: fact.collected,
      items_at: fact.collected,
      checked_at: fact.checked,
      check_tried_at: fact.checked,
      ai_seen: [...site.prev, ...site.cur].some((row) => row.ai > 0),
      ai_collected_at: fact.collected, // 연결된 곳은 AI 조회도 받은 적이 있다(c 는 받았지만 줄이 없는 곳)
      ai_final_through: fact.final, // AI 도 확정 마지막 날까지 받았다
      connect_tried: Boolean(fact.kind),
      created_at: stamp(index),
      updated_at: stamp(index),
    });
    // 구글이 줄을 준 날만 저장한다: 노출 0인 날과 AI 노출 0인 날은 줄이 없다.
    for (const row of [...site.prev, ...site.cur]) {
      if (row.miss || row.pre || !row.imp) continue;
      const base = { property_id: propertyId, day: row.d, fetched_at: fact.collected };
      seed.daily.push({ ...base, scope: "all", impressions: row.imp, clicks: row.clk, position: row.pos });
      if (row.ai) seed.daily.push({ ...base, scope: "ai", impressions: row.ai, clicks: row.aic, position: null });
    }
    for (const [list, kind] of Object.entries(ITEM_KINDS)) {
      for (const [rank, item] of site[list].entries()) {
        seed.items.push({
          property_id: propertyId, kind, rank: rank + 1, name: item.n, impressions: item.imp, clicks: item.clk,
          position: item.pos, range_start: "2026-11-23", range_end: "2026-12-20",
        });
      }
    }
    if (fact.checked) {
      const found = FINDINGS[site.id] ?? [];
      for (const key of CHECK_KEYS) {
        const finding = found.find((item) => item.key === key);
        seed.checks.push({
          id: uid(3, serial += 1),
          property_id: propertyId,
          item_key: key,
          status: finding?.status ?? "ok",
          code: finding?.code ?? okCode(key),
          where_label: finding?.where ?? "",
          count: finding?.count ?? null,
          first_seen: finding?.since ?? "2026-12-01",
          last_seen: SAMPLE_TODAY,
          plan_date: finding?.plan ?? null,
          excluded: false,
          excluded_by: null,
          excluded_at: null,
        });
      }
    }
    for (const work of site.works) {
      seed.changes.push({
        id: uid(4, serial += 1),
        property_id: propertyId,
        work_date: work.d,
        title: work.t,
        url: work.url ?? "",
        is_public: work.pub,
        done: work.done,
        scheduled: null,
        created_at: stamp(100 + serial),
        updated_at: stamp(100 + serial),
      });
    }
    for (const [position, question] of site.questions.entries()) {
      seed.questions.push({ property_id: propertyId, position: position + 1, question });
    }
    for (const log of site.logs) {
      seed.logs.push({
        id: uid(5, serial += 1),
        property_id: propertyId,
        asked_on: log.date,
        ai: AI_CODES[log.ai],
        question: log.q,
        named: log.name === 1,
        cited: log.cite === 1,
        cite_url: log.url,
        method: "manual",
        created_at: stamp(1000 + serial),
        updated_at: stamp(1000 + serial),
      });
    }
  }
  return seed;
}

// 한 곳의 줄만 골라 buildSite 에 바로 넣을 수 있는 모양으로 돌려준다.
export function sampleSiteRows(letter, seed = sampleSeed()) {
  const id = samplePropertyId(letter);
  const property = seed.properties.find((row) => row.id === id);
  const own = (rows) => rows.filter((row) => row.property_id === id);
  return {
    property,
    clientName: seed.clients.find((row) => row.id === property.client_id)?.name ?? "",
    daily: own(seed.daily),
    items: own(seed.items),
    checks: own(seed.checks),
    changes: own(seed.changes),
    questions: own(seed.questions),
    logs: own(seed.logs),
  };
}
