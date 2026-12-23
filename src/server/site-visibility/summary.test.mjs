import assert from "node:assert/strict";
import test from "node:test";
import { AIS, CHECK_KEYS, addDays, buildSite, kstDay, round1, roundInt, siteWindow } from "./summary.mjs";
import { SAMPLE_NOW_MS, SAMPLE_TODAY, sampleExpected, sampleSeed, sampleSiteRows } from "./sample.mjs";

// 명세 3장의 글로 만든 작은 표(진짜 표는 점검 담당의 check-catalog.mjs). N 은 개수, <where> 는 위치.
const TEXTS = {
  access_blocked: ["점검 접속이 막힘", "홈페이지 업체에 점검 접속 허용 요청", "홈페이지 업체에 저희 점검 허용 요청"],
  noindex: ["검색에 안 나오게 막혀 있음", "검색 차단 표시 지우기", "구글 검색에 나오게 설정 고치기"],
  title_missing: ["제목이 없음", "페이지 제목 한 줄 넣기", "<where>에 제목 넣기"],
  title_duplicate: ["같은 제목이 N페이지", "페이지마다 다른 제목 붙이기", "페이지마다 다른 제목 붙이기"],
  h1_multiple: ["큰 제목이 N개", "하나만 남기고 본문 글자로 바꾸기", "<where> 제목 정리"],
  h1_missing: ["큰 제목이 없음", "큰 제목 한 줄 넣기", "<where>에 큰 제목 넣기"],
  org_missing: ["검색용 정보 없음", "상호·주소·전화번호 넣기", "구글에 알려 줄 상호·주소·전화번호 넣기"],
  faq_mismatch: ["질문 답이 화면과 다름", "검색용 정보를 화면 글과 똑같이 맞추기", "자주 묻는 질문의 검색용 글 맞추기"],
  sitemap_missing: ["사이트맵 없음", "사이트맵 만들어 올리기", "구글에 주는 페이지 목록 만들기"],
  "sitemap_unknown:slow": ["사이트맵 확인 못 함", "홈페이지 응답이 늦음 · 내일 다시 확인", "구글에 주는 페이지 목록"],
};
function catalog({ code, where, count }) {
  const row = TEXTS[code];
  if (!row) return null;
  const [t, fix, p] = row.map((text) => text.replace("N", String(count)).replace("<where>", where));
  return { t, fix, p };
}

const NOW = { todayKst: SAMPLE_TODAY, nowMs: SAMPLE_NOW_MS, catalog };

// 견준 값의 수(보고용): 배열·객체 안의 낱값을 센다.
function leaves(value) {
  if (value === null || typeof value !== "object") return 1;
  return Object.values(value).reduce((total, item) => total + leaves(item), 0);
}

test("정답 대조: 목업 예시 6곳의 표 줄에 buildSite 를 돌리면 목업 data.json 과 같다", (t) => {
  const expected = sampleExpected();
  const seed = sampleSeed();
  assert.equal(expected.today, SAMPLE_TODAY);
  assert.equal(expected.last, "2026-12-20");
  assert.deepEqual(expected.ais, [...AIS]);
  assert.equal(expected.clients.length, 6);
  let compared = 0;
  const known = [];
  for (const want of expected.clients) {
    const site = buildSite(sampleSiteRows(want.id, seed), NOW);
    const same = (key, actual = site[key], wanted = want[key]) => {
      assert.deepStrictEqual(actual, wanted, `${want.id}.${key}`);
      compared += leaves(wanted);
    };
    for (const key of ["name", "site", "state", "err", "kind", "open", "run", "checkRun", "sum", "queries", "pages", "aipages", "checks", "questions"]) same(key);

    // 날짜별 56줄. 목업과 규칙이 어긋나는 두 곳은 규칙대로 두고 여기서 그 차이만 확인한다.
    // (1) 구글이 줄을 주지 않은 날(none): 목업은 만들 때 쓴 순위가 남아 있다. 실제로는 줄이 없으니 순위도 없다(null).
    const noneDays = want.cur.filter((row) => row.none);
    same("cur", site.cur, want.cur.map((row) => (row.none ? { ...row, pos: null } : row)));
    if (noneDays.length) known.push(`${want.id}.cur none ${noneDays.length}줄의 pos(목업 ${noneDays.map((row) => row.pos).join("·")} → null)`);
    // (2) 자료 첫 날이 최근 28일 안인 곳의 앞 28일: 목업은 빈 목록, 규칙은 28줄 모두 pre.
    if (want.id === "f") {
      assert.deepStrictEqual(want.prev, []);
      assert.deepStrictEqual(site.prev, Array.from({ length: 28 }, (_, index) => ({ d: addDays("2026-10-26", index), pre: true })));
      known.push("f.prev(목업 [] → pre 28줄)");
    } else {
      same("prev");
    }
    assert.equal(site.cur.length + site.prev.length, want.id === "d" ? 0 : 56);

    // 작업·기록: 표의 id 는 uuid 라 목업의 1,2,3… 과 다르다. id 를 빼고 순서와 내용을 견준다. 목업은 빈 url 칸을 생략한다.
    same("works", site.works.map(({ id, ...work }) => work), want.works.map(({ id, ...work }) => ({ ...work, url: work.url ?? "" })));
    assert.equal(new Set(site.works.map((work) => work.id)).size, want.works.length);
    same("logs", site.logs.map(({ id, ...log }) => log), want.logs);
    assert.equal(new Set(site.logs.map((log) => log.id)).size, want.logs.length);

    // 목업에 없는 칸(명세 3장)
    assert.deepStrictEqual(site.excluded, []);
    assert.equal(site.paused, false);
    assert.equal(site.tried, want.state !== "perm");
    assert.equal(typeof site.clientId, "string");
    assert.equal(Object.hasOwn(site, "aiNone"), false, "aiNone 은 sum 안에만 둔다(목업 c 의 바깥 칸은 만들 때 남은 것)");
  }
  t.diagnostic(`견준 값 ${compared}개(6곳) · 알려진 차이: ${known.join(" / ")}`);
  assert.ok(compared > 3000);
  assert.equal(known.length, 2);
});

// ───────── 규칙 시험용 줄 만들기

// AI 는 따로 적지 않으면 확정 마지막 날까지 받은 것으로 둔다(ai_final_through = final_through).
function property(overrides = {}) {
  const row = propertyRow(overrides);
  return Object.hasOwn(overrides, "ai_final_through") ? row : { ...row, ai_final_through: row.final_through };
}
function propertyRow(overrides) {
  return {
    id: "00000001-0000-4000-8000-000000000001",
    client_id: null,
    label: "우리 홈페이지",
    site_host: "example-a.co.kr",
    google_site: "sc-domain:example-a.co.kr",
    google_kind: "domain",
    state: "ok",
    error_code: null,
    error_since: null,
    is_public: false,
    paused: false,
    data_from: "2026-01-01",
    final_through: "2026-12-20",
    collected_at: "2026-12-23T06:10:00+09:00",
    checked_at: null,
    ai_seen: true,
    ai_collected_at: "2026-12-23T06:10:00+09:00",
    connect_tried: true,
    ...overrides,
  };
}
const all = (day, impressions, clicks = 0, position = 10) => ({ day, scope: "all", impressions, clicks, position });
const ai = (day, impressions, clicks = 0) => ({ day, scope: "ai", impressions, clicks, position: null });
// start 부터 n일, 날마다 make(day, index) 가 돌려준 줄들
const span = (start, n, make) => Array.from({ length: n }, (_, index) => make(addDays(start, index), index)).flat();
const site = (prop, rows = {}, now = {}) => buildSite({ property: prop, ...rows }, { ...NOW, ...now });

test("반올림은 목업을 만든 파이썬 round 와 같다(정확히 반이면 짝수 쪽)", () => {
  const tenths = [[0.25, 0.2], [0.75, 0.8], [2.25, 2.2], [2.75, 2.8], [-0.25, -0.2], [-0.75, -0.8], [0.35, 0.3], [0.45, 0.5], [0.05, 0.1],
    [0.15, 0.1], [1.005, 1.0], [4.65, 4.7], [2.675, 2.7], [12.449999, 12.4], [99.95, 100.0], [0.0, 0.0], [-0.04, 0], [5.5, 5.5], [5.55, 5.5],
    [13.650000000000002, 13.7], [6.75, 6.8], [33.333333333333336, 33.3], [66.66666666666667, 66.7], [4.563106796116505, 4.6],
    [4.67741935483871, 4.7], [-17.617, -17.6], [-34.915, -34.9], [15.093, 15.1], [-42.756, -42.8], [-46.25, -46.2], [-6.635, -6.6], [-43.014, -43.0]];
  for (const [value, wanted] of tenths) assert.ok(Object.is(round1(value), wanted), `round1(${value}) = ${round1(value)}, 파이썬 ${wanted}`);
  const whole = [[0.5, 0], [1.5, 2], [2.5, 2], [-0.5, 0], [-1.5, -2], [-2.5, -2], [12.5, 12], [13.5, 14], [20.388349514563107, 20],
    [-5.112651646447138, -5], [25.0, 25], [-12.5, -12], [-30.0, -30], [-29.5, -30], [-30.5, -30], [0.49999999999999994, 0]];
  for (const [value, wanted] of whole) assert.ok(Object.is(roundInt(value), wanted), `roundInt(${value}) = ${roundInt(value)}, 파이썬 ${wanted}`);
});

test("28일 경계: 끝 날까지 28일이 cur, 그 앞 28일이 prev, 그 밖은 세지 않는다", () => {
  const built = site(property(), { daily: [
    all("2026-12-21", 500), // 확정 마지막 날 뒤: 창 밖
    all("2026-12-20", 10, 1, 4), all("2026-11-23", 20, 2, 8), // cur 의 끝과 처음
    all("2026-11-22", 30, 3, 6), all("2026-10-26", 40, 4, 12), // prev 의 끝과 처음
    all("2026-10-25", 999, 9, 1), // prev 앞: 창 밖
  ] });
  assert.deepEqual([built.cur[0].d, built.cur.at(-1).d, built.prev[0].d, built.prev.at(-1).d], ["2026-11-23", "2026-12-20", "2026-10-26", "2026-11-22"]);
  assert.deepEqual([built.cur.length, built.prev.length], [28, 28]);
  assert.deepEqual(built.sum.cur, { days: 28, imp: 30, clk: 3, ai: null, aic: null, ctr: 10, aictr: null, pos: 6.7 });
  assert.deepEqual(built.sum.prev, { days: 28, imp: 70, clk: 7, ai: null, aic: null, ctr: 10, aictr: null, pos: 9.4 });
  assert.deepEqual(siteWindow(property(), NOW), { end: "2026-12-20", curStart: "2026-11-23", prevStart: "2026-10-26" });
});

test("빠진 날: 구글이 줄을 주지 않은 날은 0 + none 이고 날 수에는 들어간다", () => {
  const daily = span("2026-10-26", 56, (day, index) => (index % 7 === 3 ? [] : [all(day, 10, 1, 5), ai(day, 2, 1)]));
  daily.push(all("2026-12-19", 0, 0, null)); // 0번인 줄이 저장돼 있어도 '자료 없음'이다
  const built = site(property(), { daily: daily.filter((row) => row.day !== "2026-12-19" || row.impressions === 0) });
  const none = built.cur.filter((row) => row.none);
  assert.equal(none.length, 5); // 7일마다 하루 × 4 + 12-19
  for (const row of none) assert.deepEqual(row, { d: row.d, imp: 0, clk: 0, ai: 0, aic: 0, pos: null, none: true });
  assert.equal(built.sum.cur.days, 28);
  assert.equal(built.sum.cur.imp, 230);
  assert.equal(built.sum.miss, 0);
  assert.equal(built.cur.some((row) => row.miss || row.pre), false);
});

test("노출 0일 때 클릭률·AI 클릭률은 0, 평균 순위는 없음(null) — NaN 이 나오지 않는다", () => {
  const empty = site(property());
  assert.deepEqual(empty.sum.cur, { days: 28, imp: 0, clk: 0, ai: null, aic: null, ctr: 0, aictr: null, pos: null });
  assert.equal(empty.sum.compare, false);
  assert.equal(empty.sum.why, "자료가 적어 비교하기 이릅니다");
  assert.equal(empty.state, "low");
  assert.equal(JSON.stringify(empty).includes("NaN"), false);
  // AI 줄이 앞 28일에만 있으면 최근 28일의 AI 는 0이고 AI 클릭률도 0
  const onlyBefore = site(property(), { daily: [all("2026-11-01", 50, 5, 3), ai("2026-11-01", 5, 1), all("2026-12-01", 40, 0, 9)] });
  assert.deepEqual(onlyBefore.sum.cur, { days: 28, imp: 40, clk: 0, ai: 0, aic: 0, ctr: 0, aictr: 0, pos: 9 });
  assert.deepEqual(onlyBefore.sum.prev, { days: 28, imp: 50, clk: 5, ai: 5, aic: 1, ctr: 10, aictr: 20, pos: 3 });
  assert.equal(onlyBefore.sum.aiNone, false);
});

test("자료 첫 날이 최근 28일 안: pre, '새로 연결', 비교 가능일 = 첫 날 + 55일", () => {
  const daily = span("2026-12-08", 13, (day) => [all(day, 24, 1, 16), ai(day, 2)]);
  const built = site(property({ data_from: "2026-12-08" }), { daily });
  assert.equal(built.state, "new");
  assert.deepEqual(built.cur.filter((row) => row.pre).map((row) => row.d), span("2026-11-23", 15, (day) => day));
  assert.equal(built.prev.every((row) => row.pre), true);
  assert.equal(built.sum.prev, null);
  assert.equal(built.sum.cur.days, 13);
  assert.equal(built.sum.days, 13);
  assert.equal(built.sum.compare, false);
  assert.equal(built.sum.why, "12월 8일부터 모으는 중 · 비교는 2월 1일 자료부터");
  assert.equal(built.sum.aiWhy, "비교는 2월 1일 자료부터");
  assert.equal(Object.hasOwn(built.sum, "diff") || Object.hasOwn(built.sum, "pct"), false);
  // 자료 첫 날이 최근 28일의 첫 날과 같으면 cur 에는 pre 가 없지만 여전히 '새로 연결'이다
  const edge = site(property({ data_from: "2026-11-23" }), { daily: span("2026-11-23", 28, (day) => [all(day, 10)]) });
  assert.equal(edge.state, "new");
  assert.equal(edge.cur.some((row) => row.pre), false);
  assert.equal(edge.sum.prev, null);
  assert.equal(edge.sum.why, "비교는 1월 17일 자료부터");
});

test("자료 첫 날이 앞 28일 안: 앞쪽만 pre, 비교는 숨기고 날짜만 알린다", () => {
  const daily = span("2026-11-01", 50, (day) => [all(day, 10, 1, 7), ai(day, 1)]);
  const built = site(property({ data_from: "2026-11-01" }), { daily });
  assert.deepEqual(built.prev.filter((row) => row.pre).map((row) => row.d), span("2026-10-26", 6, (day) => day));
  assert.equal(built.cur.some((row) => row.pre), false);
  assert.deepEqual([built.sum.prev.days, built.sum.prev.imp, built.sum.cur.days, built.sum.cur.imp], [22, 220, 28, 280]);
  assert.equal(built.sum.compare, false);
  assert.equal(built.sum.why, "비교는 12월 26일 자료부터");
  // AI 비교 가능일이 1월 6일보다 이르면 1월 6일
  assert.equal(built.sum.aiWhy, "비교는 1월 6일 자료부터");
  assert.equal(built.state, "ok");
  // 그날(12-26)이 끝 날이 되면 pre 가 사라지고 비교가 열린다
  const later = site(property({ data_from: "2026-11-01", final_through: "2026-12-26", collected_at: "2026-12-29T06:10:00+09:00" }),
    { daily: span("2026-11-01", 56, (day) => [all(day, 10, 1, 7), ai(day, 1)]) }, { todayKst: "2026-12-29", nowMs: Date.parse("2026-12-29T09:00:00+09:00") });
  assert.equal([...later.prev, ...later.cur].some((row) => row.pre), false);
  assert.equal(later.sum.compare, true);
  assert.equal(later.sum.aiWhy, "비교는 1월 6일 자료부터");
});

test("AI 줄이 하나도 없으면 aiNone: AI 숫자는 null, 이유는 창 끝까지 받았으면 '구글 자료 없음', 덜 받았으면 '아직 받지 못함'", () => {
  const daily = span("2026-10-26", 56, (day) => [all(day, 10, 1, 5)]);
  const built = site(property(), { daily });
  assert.equal(built.sum.aiNone, true);
  assert.deepEqual([built.sum.cur.ai, built.sum.cur.aic, built.sum.cur.aictr, built.sum.prev.ai], [null, null, null, null]);
  assert.equal(built.sum.aiWhy, "구글 자료 없음");
  // AI 를 한 번도 못 받았거나 확정 마지막 날(12-20)보다 앞까지만 받은 곳: 구글에 없다고 단정하지 않는다
  for (const through of [null, undefined, "", "2026-12-19", "2026-11-01"]) {
    const waiting = site(property({ ai_final_through: through }), { daily });
    assert.deepEqual([waiting.sum.aiNone, waiting.sum.aiWhy, waiting.sum.cur.ai, waiting.sum.aiCompare], [true, "아직 받지 못함", null, false], String(through));
  }
  // 받은 시각(ai_collected_at)만으로는 판단하지 않는다: 어디까지 받았는지를 본다
  assert.equal(site(property({ ai_final_through: null, ai_collected_at: "2026-12-23T06:10:00+09:00" }), { daily }).sum.aiWhy, "아직 받지 못함");
  assert.equal(site(property({ ai_collected_at: null }), { daily }).sum.aiWhy, "구글 자료 없음");
  assert.equal(site(property({ ai_collected_at: null }), { daily: [...daily, ai("2026-12-01", 3)] }).sum.aiNone, false);
  assert.equal(built.sum.aiCompare, false);
  assert.equal(built.cur.every((row) => row.ai === 0 && row.aic === 0), true, "날짜별 줄의 AI 는 0 그대로");
  assert.equal(built.sum.compare, true, "전체 비교는 그대로 한다");
  // 창 밖의 AI 줄은 세지 않는다. 창 안에 하나라도 있으면 aiNone 이 아니다.
  assert.equal(site(property(), { daily: [...daily, ai("2026-10-25", 3)] }).sum.aiNone, true);
  assert.equal(site(property(), { daily: [...daily, ai("2026-10-26", 3)] }).sum.aiNone, false);
  // 연결 전(창이 없음)은 aiNone 이 아니다
  assert.equal(site(property({ state: "perm", final_through: null, collected_at: null, data_from: null })).sum.aiNone, false);
});

test("AI 숫자의 빠진 날을 0으로 세지 않는다: 창 끝까지 받지 못했으면 AI 숫자를 통째로 비운다", () => {
  const daily = span("2026-10-26", 56, (day) => [all(day, 20, 2, 8), ai(day, 6, 1)]);
  const full = site(property(), { daily });
  assert.deepEqual([full.sum.aiNone, full.sum.cur.ai, full.sum.cur.aic, full.sum.cur.aictr, full.sum.aiWhy], [false, 168, 28, 16.7, "비교는 1월 6일 자료부터"]);
  // AI 는 12-17 까지만 받았다(12-18~20 은 실패·모름으로 못 받음). 받은 줄이 있어도 합계를 내지 않는다.
  const partial = daily.filter((row) => row.scope === "all" || row.day <= "2026-12-17");
  const behind = site(property({ ai_final_through: "2026-12-17" }), { daily: partial });
  assert.deepEqual([behind.sum.aiNone, behind.sum.aiWhy, behind.sum.aiCompare], [true, "아직 받지 못함", false]);
  assert.deepEqual([behind.sum.cur.ai, behind.sum.cur.aic, behind.sum.cur.aictr, behind.sum.prev.ai, behind.sum.prev.aictr], [null, null, null, null, null]);
  assert.deepEqual([behind.sum.cur.imp, behind.sum.compare, behind.state], [560, true, "ok"], "전체 숫자와 비교는 그대로");
  // 2027-01-06 뒤에도 같다: AI 비교를 열지 않는다
  const late = site(property({ final_through: "2027-01-10", ai_final_through: "2027-01-09", collected_at: "2027-01-13T06:10:00+09:00" }),
    { daily: span("2026-11-16", 56, (day) => [all(day, 20, 2, 8), ai(day, 6, 1)]) }, { todayKst: "2027-01-13", nowMs: Date.parse("2027-01-13T09:00:00+09:00") });
  assert.deepEqual([late.sum.compare, late.sum.aiNone, late.sum.aiCompare, late.sum.aiWhy, Object.hasOwn(late.sum, "aiDiff")], [true, true, false, "아직 받지 못함", false]);
  // 수집이 멈춰 창 끝이 확정 마지막 날보다 뒤여도, 확정 마지막 날까지 받았으면 받은 것이다(그 뒤는 전체도 못 받은 날)
  const stopped = site(property({ final_through: "2026-12-15", ai_final_through: "2026-12-15", collected_at: "2026-12-18T06:00:00+09:00" }), { daily });
  assert.deepEqual([stopped.sum.miss, stopped.sum.aiNone, stopped.sum.cur.ai], [5, false, 138]);
  // 연결 전·구글 줄이 아직 없는 곳은 창이 없으니 따지지 않는다
  assert.equal(site(property({ data_from: null, ai_final_through: null })).sum.aiNone, false);
});

test("AI 비교는 끝 날이 2027-01-06 이후이고 두 기간 AI 노출이 각각 100 이상일 때만", () => {
  const rows = (end, prevAi, curAi) => span(addDays(end, -55), 56, (day, index) => [all(day, 20, 2, 8), ai(day, index < 28 ? prevAi : curAi, 1)]);
  const at = (end, prevAi, curAi, extra = {}) => {
    const today = addDays(end, 3);
    return site(property({ final_through: end, collected_at: `${today}T06:10:00+09:00`, ...extra }), { daily: rows(end, prevAi, curAi) },
      { todayKst: today, nowMs: Date.parse(`${today}T09:00:00+09:00`) });
  };
  const before = at("2027-01-05", 5, 6);
  assert.equal(before.sum.compare, true);
  assert.equal(before.sum.aiCompare, false);
  assert.equal(before.sum.aiWhy, "비교는 1월 6일 자료부터");
  assert.equal(Object.hasOwn(before.sum, "aiDiff") || Object.hasOwn(before.sum, "aiPct"), false);
  const from = at("2027-01-06", 5, 6);
  assert.deepEqual([from.sum.aiCompare, from.sum.aiWhy, from.sum.aiDiff, from.sum.aiPct], [true, "", 28, 20]);
  assert.deepEqual([from.sum.prev.ai, from.sum.cur.ai], [140, 168]);
  const thin = at("2027-01-06", 3, 6); // 앞 28일 AI 84번
  assert.deepEqual([thin.sum.compare, thin.sum.aiCompare, thin.sum.aiWhy], [true, false, "자료가 적어 비교하기 이릅니다"]);
  const exact = at("2027-02-10", 4, 4, {}); // 112번씩: 100 이상이면 비교한다
  assert.deepEqual([exact.sum.aiCompare, exact.sum.aiDiff, exact.sum.aiPct], [true, 0, 0]);
  // 전체 비교를 못 하면 AI 비교도 못 하고, 이유는 같다
  const stopped = at("2027-01-10", 5, 6, { collected_at: "2027-01-05T06:10:00+09:00", final_through: "2027-01-08" });
  assert.deepEqual([stopped.sum.compare, stopped.sum.aiCompare, stopped.sum.why, stopped.sum.aiWhy], [false, false, "수집 못 한 날 2일", "수집 못 한 날 2일"]);
});

test("수집이 멈춘 곳: 36시간이 지나면 끝 날이 '오늘 − 3일'로 가고 못 받은 날은 miss", () => {
  const daily = span("2026-10-01", 68, (day) => [all(day, 10, 1, 5), ai(day, 1)]); // 12-07 까지
  const stopped = site(property({ final_through: "2026-12-07", collected_at: "2026-12-10T06:00:00+09:00" }), { daily });
  assert.deepEqual([stopped.cur[0].d, stopped.cur.at(-1).d], ["2026-11-23", "2026-12-20"]);
  assert.deepEqual(stopped.cur.filter((row) => row.miss).map((row) => row.d), span("2026-12-08", 13, (day) => day));
  assert.deepEqual([stopped.sum.miss, stopped.sum.days, stopped.sum.cur.imp, stopped.sum.compare, stopped.sum.why], [13, 15, 150, false, "수집 못 한 날 13일"]);
  assert.equal(stopped.run, "12.10 06:00");
  // 28일 넘게 멈추면 최근 28일이 모두 miss 다. 숫자를 지어내지 않는다.
  const long = site(property({ final_through: "2026-11-01", collected_at: "2026-11-04T06:00:00+09:00" }), { daily });
  assert.deepEqual([long.sum.cur, long.sum.miss, long.sum.days, long.sum.why], [null, 28, 0, "수집 못 한 날 28일"]);
  assert.equal(long.cur.every((row) => row.miss), true);
  assert.deepEqual([long.sum.prev.days, long.prev.filter((row) => row.miss).length], [7, 21]);
  // 경계: 꼭 36시간 전이면 건강(끝 날 = 확정 마지막 날), 1밀리초 더 지나면 아니다
  const collected = "2026-12-21T21:00:00+09:00";
  const edge = (nowMs) => siteWindow(property({ final_through: "2026-12-18", collected_at: collected }), { todayKst: SAMPLE_TODAY, nowMs }).end;
  assert.equal(edge(Date.parse(collected) + 36 * 3_600_000), "2026-12-18");
  assert.equal(edge(Date.parse(collected) + 36 * 3_600_000 + 1), "2026-12-20");
  // 멈췄어도 확정 마지막 날이 '오늘 − 3일'보다 늦으면 그날이 끝이다
  assert.equal(siteWindow(property({ final_through: "2026-12-21", collected_at: null }), NOW).end, "2026-12-21");
  // 수집을 멈춘(paused) 곳도 같은 규칙이다
  assert.equal(site(property({ paused: true, final_through: "2026-12-07", collected_at: "2026-12-10T06:00:00+09:00" }), { daily }).sum.miss, 13);
});

test("비교: 차이·증감률·급감, 그 전이 0이면 %는 null", () => {
  const rows = (prevImp, curImp, prevClk, curClk) => span("2026-10-26", 56, (day, index) => (
    index < 28 ? [all(day, prevImp, index < prevClk ? 1 : 0, 10), ai(day, 1)] : [all(day, curImp, index - 28 < curClk ? 1 : 0, 8), ai(day, 1)]));
  const drop = site(property(), { daily: rows(10, 7, 0, 3) }); // 280 → 196 = −30%
  assert.deepEqual(drop.sum.diff, { imp: -84, clk: 3, ctr: 1.5, pos: -2 });
  assert.deepEqual(drop.sum.pct, { imp: -30, clk: null });
  assert.equal(drop.sum.drop, true);
  // 급락은 반올림 전 비율로 본다: 1,000 → 704 는 −29.6%(화면에는 −30%)라 급락이 아니고, 700 부터 급락이다
  const spread = (start, total) => span(start, 28, (day, index) => [all(day, Math.floor(total / 28) + (index < total % 28 ? 1 : 0), 0, 9), ai(day, 1)]);
  for (const [cur, pct, drop] of [[706, -29, false], [705, -30, false], [704, -30, false], [701, -30, false], [700, -30, true], [696, -30, true], [695, -31, true]]) {
    const edge = site(property(), { daily: [...spread("2026-10-26", 1000), ...spread("2026-11-23", cur)] });
    assert.deepEqual([edge.sum.prev.imp, edge.sum.cur.imp, edge.sum.pct.imp, edge.sum.drop], [1000, cur, pct, drop], `1,000 → ${cur}`);
  }
  const small = site(property(), { daily: rows(10, 8, 4, 0) }); // −20%
  assert.deepEqual([small.sum.pct.imp, small.sum.pct.clk, small.sum.drop], [-20, -100, false]);
  const same = site(property(), { daily: rows(10, 10, 0, 0) });
  assert.deepEqual([same.sum.diff.imp, same.sum.pct.imp, same.sum.pct.clk, same.sum.drop], [0, 0, 0, false]);
  // 한쪽이 100 미만이면 비교하지 않는다(99 는 안 되고 100 은 된다)
  const short = site(property(), { daily: [...rows(10, 10, 0, 0).filter((row) => row.day < "2026-11-23"), all("2026-12-01", 99)] });
  assert.deepEqual([short.sum.compare, short.sum.why, short.state], [false, "자료가 적어 비교하기 이릅니다", "low"]);
  const enough = site(property(), { daily: [...rows(10, 10, 0, 0).filter((row) => row.day < "2026-11-23"), all("2026-12-01", 100)] });
  assert.deepEqual([enough.sum.compare, enough.state, enough.sum.pct.imp], [true, "ok", -64]);
});

test("평균 순위는 저장된 순위를 노출로 가중하고, 날짜별 줄에는 소수 한 자리로 보인다", () => {
  const built = site(property(), { daily: [all("2026-12-01", 3, 0, 12.384615), all("2026-12-02", 1, 0, 4.05)] });
  assert.deepEqual(built.cur.filter((row) => !row.none).map((row) => row.pos), [12.4, 4.0]);
  assert.equal(built.sum.cur.pos, 10.3); // (12.384615×3 + 4.05×1) ÷ 4 = 10.30096…
});

test("상태·시각·오류 문구", () => {
  const perm = site(property({ state: "perm", google_site: null, google_kind: null, final_through: null, data_from: null, collected_at: null, connect_tried: false }));
  assert.deepEqual([perm.state, perm.kind, perm.run, perm.err, perm.tried, perm.googleSite], ["perm", "", "", "", false, ""]);
  assert.deepEqual([perm.cur, perm.prev], [[], []]);
  assert.deepEqual(perm.sum, { prev: null, cur: null, miss: 0, compare: false, why: "연결 전", drop: false, days: 0, lastAsk: "", aiCompare: false,
    aiWhy: "비교는 1월 6일 자료부터", ask: null, aiNone: false });
  // 연결은 됐는데 구글에 확정 자료가 아직 없는 곳: '연결 전'이라고 하지 않는다
  const fresh = site(property({ final_through: null, data_from: null, collected_at: null }));
  assert.deepEqual([fresh.state, fresh.sum.cur, fresh.sum.why, fresh.cur.length], ["new", null, "구글 자료 없음", 0]);
  // 확정일은 있는데 구글이 준 줄이 아직 하나도 없는 새 사이트도 같다(0을 28일치 지어 그리지 않는다)
  const empty = site(property({ data_from: null }));
  assert.deepEqual([empty.state, empty.sum.cur, empty.sum.why, empty.cur, empty.prev, empty.run, empty.sum.aiNone], ["new", null, "구글 자료 없음", [], [], "오늘 06:10", false]);
  assert.equal(siteWindow(property({ data_from: null }), NOW), null);
  for (const [code, text] of [["google_no_response", "구글 응답 없음"], ["google_unconfigured", "구글 연결 설정 전"], ["google_site_missing", "주소 다름"],
    ["google_permission_denied", "구글 권한 없음"], ["처음 보는 부호", "구글 응답 없음"]]) {
    const failed = site(property({ state: "error", error_code: code, error_since: "2026-12-19" }));
    assert.deepEqual([failed.state, failed.err], ["error", `${text} · 12월 19일부터`], code);
  }
  assert.equal(site(property({ state: "error", error_code: "google_no_response", error_since: null })).err, "구글 응답 없음");
  // 권한이 끊겨 '권한 필요'로 돌아간 곳은 기록을 그대로 보이고 이유와 날짜를 적는다
  const lost = site(property({ state: "perm", error_code: "google_permission_denied", error_since: "2026-12-22" }), { daily: [all("2026-12-01", 5)] });
  assert.deepEqual([lost.state, lost.err, lost.sum.cur.imp], ["perm", "구글 권한 없음 · 12월 22일부터", 5]);
  // 연결했던 구글 속성이 목록에서 사라져 '권한 필요'로 돌아간 곳도 숫자는 그대로 보이고 이유와 날짜를 적는다
  const gone = site(property({ state: "perm", error_code: "google_site_missing", error_since: "2026-12-23" }), { daily: [all("2026-12-01", 5)] });
  assert.deepEqual([gone.state, gone.err, gone.sum.cur.imp, gone.googleSite], ["perm", "주소 다름 · 12월 23일부터", 5, "sc-domain:example-a.co.kr"]);
  assert.equal(site(property({ state: "perm", error_code: "google_no_response", error_since: "2026-12-19" })).err, "", "연결 전(권한 필요)에는 다른 오류 글을 붙이지 않는다");
  assert.equal(site(property({ error_code: "google_no_response", error_since: "2026-12-19" })).err, "", "정상 상태에는 오류 글이 없다");
  const stamped = site(property({ collected_at: "2026-12-22T21:10:00.000Z", checked_at: "2026-12-22T14:59:00.000Z" }));
  assert.deepEqual([stamped.run, stamped.checkRun], ["오늘 06:10", "12.22 23:59"]);
  assert.deepEqual([site(property({ google_kind: "prefix" })).kind, site(property({ google_kind: "domain" })).kind], ["주소 하나", "도메인 전체"]);
  const named = buildSite({ property: property({ client_id: "c1", label: null }), clientName: "예시 광고주 A" }, NOW);
  assert.deepEqual([named.name, named.clientId, site(property()).name, site(property()).clientId], ["예시 광고주 A", "c1", "우리 홈페이지", null]);
  assert.equal(kstDay(Date.parse("2026-12-22T15:00:00.000Z")), "2026-12-23");
});

test("홈페이지 점검: 부호 → 글은 넘겨받은 표로, 모르는 것은 정상에 넣지 않는다", () => {
  const row = (item_key, status, code, extra = {}) => ({ item_key, status, code, where_label: "", count: null, first_seen: "2026-12-10", plan_date: null, excluded: false, ...extra });
  assert.deepEqual(site(property()).checks, { bad: [], unknown: [], ok: [] }, "점검 전은 0개가 아니라 빈 목록");
  const built = site(property(), { checks: [
    row("사이트맵", "ok", "ok", { excluded: true, excluded_at: "2026-12-21T00:00:00Z" }),
    row("제목", "bad", "title_missing", { where_label: "제품 목록", plan_date: "2026-12-30" }),
    row("큰 제목", "bad", "h1_multiple", { where_label: "첫 화면", count: 2, excluded: true, excluded_at: "2026-12-20T00:00:00Z" }),
    row("접속", "unknown", "표에 없는 부호"),
    row("검색 허용", "이상한 값", "noindex"),
    row("검색용 정보", "bad", "표에 없는 부호"),
    row("없는 항목", "ok", "ok"),
  ] });
  assert.deepEqual(built.checks.bad, [
    { k: "제목", t: "제목이 없음", where: "제품 목록", since: "2026-12-10", fix: "페이지 제목 한 줄 넣기", p: "제품 목록에 제목 넣기", plan: "2026-12-30" },
    { k: "큰 제목", t: "큰 제목이 2개", where: "첫 화면", since: "2026-12-10", fix: "하나만 남기고 본문 글자로 바꾸기", p: "첫 화면 제목 정리", plan: "" },
    { k: "검색용 정보", t: "검색용 정보", where: "", since: "2026-12-10", fix: "", p: "검색용 정보", plan: "" },
  ]);
  assert.deepEqual(built.checks.unknown, [
    { k: "접속", t: "접속 확인 못 함", where: "", since: "2026-12-10", fix: "", p: "접속" },
    { k: "검색 허용", t: "검색에 안 나오게 막혀 있음", where: "", since: "2026-12-10", fix: "검색 차단 표시 지우기", p: "구글 검색에 나오게 설정 고치기" },
  ]);
  assert.deepEqual(built.checks.ok, ["사이트맵"], "점검하지 않은 '자주 묻는 질문'은 정상이 아니다");
  assert.deepEqual(built.excluded, ["큰 제목", "사이트맵"], "제외한 순서대로. 목록에서는 빼지 않는다(화면이 거른다)");
  assert.equal(CHECK_KEYS.length, 7);
  // 글 표를 넘기지 않아도 죽지 않는다
  const bare = buildSite({ property: property(), checks: [row("제목", "bad", "title_missing")] }, { todayKst: SAMPLE_TODAY, nowMs: SAMPLE_NOW_MS });
  assert.equal(bare.checks.bad[0].t, "제목");
});

test("작업·질문·직접 물어본 기록", () => {
  const log = (asked_on, aiCode, question, named, cited = false, cite_url = "") => ({ id: `${asked_on}-${aiCode}-${question}`, asked_on, ai: aiCode, question, named, cited, cite_url });
  const built = site(property(), {
    changes: [
      { id: "w2", work_date: "2026-12-23", title: "둘째", url: "", is_public: false, done: true, scheduled: "2026-12-28", created_at: "2026-12-02T00:00:00Z" },
      { id: "w1", work_date: "2026-12-30", title: "첫째", url: "example-a.co.kr/care", is_public: true, done: false, scheduled: null, created_at: "2026-12-01T00:00:00Z" },
    ],
    questions: [{ position: 2, question: "질문 나" }, { position: 1, question: "질문 가" }],
    logs: [
      log("2026-12-22", "gemini", "질문 가", true, true, "/care"),
      log("2026-12-22", "chatgpt", "질문 나", false),
      log("2026-12-15", "chatgpt", "질문 가", true),
      log("2026-12-22", "chatgpt", "질문 가", false),
      log("2026-12-22", "chatgpt", "뺀 질문", true),
      log("2026-11-25", "chatgpt", "질문 가", true, true), // 28일 전: 최근 4주 밖
      log("2026-11-26", "chatgpt", "질문 가", true), // 27일 전: 안
      log("2026-12-22", "모르는 AI", "질문 가", true),
    ],
  });
  assert.deepEqual(built.works, [
    { id: "w1", d: "2026-12-30", t: "첫째", pub: true, done: false, url: "example-a.co.kr/care" },
    { id: "w2", d: "2026-12-23", t: "둘째", pub: false, done: true, url: "", scheduled: "2026-12-28" },
  ]);
  assert.deepEqual(built.questions, ["질문 가", "질문 나"]);
  assert.deepEqual(built.logs.map((item) => [item.ai, item.q, item.date]), [
    ["챗GPT", "질문 가", "2026-11-25"], ["챗GPT", "질문 가", "2026-11-26"], ["챗GPT", "질문 가", "2026-12-15"], ["챗GPT", "질문 가", "2026-12-22"],
    ["챗GPT", "질문 나", "2026-12-22"], ["챗GPT", "뺀 질문", "2026-12-22"], ["제미나이", "질문 가", "2026-12-22"],
  ]);
  assert.deepEqual(built.logs.at(-1), { id: "2026-12-22-gemini-질문 가", date: "2026-12-22", ai: "제미나이", q: "질문 가", name: 1, cite: 1, url: "/care" });
  assert.deepEqual(built.sum.ask, {
    "챗GPT": { total: 5, name: 3, cite: 0 }, "퍼플렉시티": { total: 0, name: 0, cite: 0 },
    "제미나이": { total: 1, name: 1, cite: 1 }, "네이버 AI 브리핑": { total: 0, name: 0, cite: 0 },
  });
  assert.equal(built.sum.lastAsk, "2026-12-22");
  // 기록이 모두 4주 밖이면 횟수는 0이고(없음과 다르다) 마지막 기록일은 남는다
  const old = site(property(), { logs: [log("2026-10-01", "naver", "질문 가", true)] });
  assert.deepEqual([old.sum.ask["네이버 AI 브리핑"], old.sum.lastAsk], [{ total: 0, name: 0, cite: 0 }, "2026-10-01"]);
  assert.deepEqual([site(property()).sum.ask, site(property()).sum.lastAsk], [null, ""]);
});

test("검색어·쪽 목록은 순서(rank)대로, AI 쪽은 순위가 없다", () => {
  const item = (kind, rank, name, impressions, clicks, position) => ({ kind, rank, name, impressions, clicks, position });
  const built = site(property(), { items: [
    item("query", 2, "둘째 검색어", 5, 1, 10.26), item("query", 1, "첫째 검색어", 9, 2, 3.14),
    item("page", 1, "https://example-a.co.kr/care", 7, 1, 8), item("ai_page", 1, "https://example-a.co.kr/faq", 4, 0, null),
  ] });
  assert.deepEqual(built.queries, [{ n: "첫째 검색어", imp: 9, clk: 2, pos: 3.1 }, { n: "둘째 검색어", imp: 5, clk: 1, pos: 10.3 }]);
  assert.deepEqual(built.pages, [{ n: "https://example-a.co.kr/care", imp: 7, clk: 1, pos: 8 }]);
  assert.deepEqual(built.aipages, [{ n: "https://example-a.co.kr/faq", imp: 4, clk: 0, pos: null }]);
});
