// 쇼핑 순위 화면(public/mi-rank-board.js)의 셈 시험. 화면을 띄우지 않고 셈만 본다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("../public/mi-rank-board.js", import.meta.url), "utf8");
const context = vm.createContext({});
vm.runInContext(source, context);
const board = context.MiRankBoard;
const { todayOf, historyOf, renamedOf, rowOf, compare, summarize, wants, sortRows, report, latestWords, dayNo, deepLook, outWord, rankCell, flowCell, legendOf, OUT, NONE, STALE, LATE, WHOLE } = board.test;

const NOW = Date.parse("2026-12-29T06:20:00Z"); // 한국 12-29 15:20
const today = dayNo(NOW);
const plain = (value) => JSON.parse(JSON.stringify(value));
// back 일 전 한국 시각 hour 시의 기록 하나
const shot = (back, hour, rank, item = {}) => ({ checkedAt: new Date(Date.UTC(2026, 11, 29 - back, hour - 9)).toISOString(), rank, checkedCount: 300, item: rank ? { title: "예시 컵", productId: "1", trackingRankSource: "exact", ...item } : null });
const env = (over = {}) => ({ title: (t) => t.title || "예시 컵", mall: () => "예시상점", groupName: () => "기본 그룹", failed: () => false, ...over });
const row = (shots, over = {}, envOver = {}) => rowOf({ id: over.id || "a", keyword: over.keyword || "컵", status: "active", snapshots: shots, ...over }, env(envOver), today);

test("하루의 순위는 그날 마지막 기록이고, 없는 날은 다른 날로 채우지 않는다", () => {
  const made = historyOf({ snapshots: [shot(0, 9, 12), shot(0, 14, 10), shot(1, 21, 15), shot(3, 21, null)] }, today);
  assert.deepEqual(plain(made.values.slice(0, 5)), [10, 15, NONE, OUT, NONE]);
  assert.equal(made.base, 0);
  assert.equal(made.readings[0].length, 2);
});

test("날짜는 한국 시각으로 나눈다(밤 0시 앞뒤)", () => {
  const made = historyOf({ snapshots: [
    { checkedAt: "2026-12-28T14:59:59Z", rank: 7, item: {} }, // 한국 12-28 23:59
    { checkedAt: "2026-12-28T15:00:00Z", rank: 5, item: {} } // 한국 12-29 00:00
  ] }, today);
  assert.deepEqual(plain(made.values.slice(0, 2)), [5, 7]);
});

test("견줌: 오름 · 떨어짐 · 같음 · 300위를 넘나듦 · 기록 없음", () => {
  assert.deepEqual(plain(compare(row([shot(0, 9, 5), shot(1, 21, 8)]), 1)), { kind: "up", text: "▲ 3", delta: 3, size: 3, now: 5, before: 8, nowWord: "5위", beforeWord: "8위" });
  assert.equal(compare(row([shot(0, 9, 9), shot(1, 21, 8)]), 1).text, "▼ 1");
  assert.equal(compare(row([shot(0, 9, 8), shot(1, 21, 8)]), 1).kind, "flat");
  assert.equal(compare(row([shot(0, 9, null), shot(1, 21, 8)]), 1).text, "300위 밖으로");
  assert.equal(compare(row([shot(0, 9, 290), shot(1, 21, null)]), 1).text, "300위 안으로");
  assert.equal(compare(row([shot(0, 9, null), shot(1, 21, null)]), 1).kind, "attention");
  assert.equal(compare(row([shot(0, 9, 8)]), 1).kind, "missing");
  assert.equal(compare(row([]), 1).kind, "unmeasured");
});

test("300위 밖은 301위로 셈하지 않는다", () => {
  for (const shots of [[shot(0, 9, null), shot(1, 21, 8)], [shot(0, 9, 8), shot(1, 21, null)]]) assert.equal(compare(row(shots), 1).delta, null);
});

// 1.1.35 가벼운 수집: 날마다 보는 깊이가 다르다
const miss = (back, hour, checkedCount) => ({ ...shot(back, hour, null), checkedCount });
test("못 찾은 날은 그날 본 깊이로만 말한다", () => {
  for (const [checked, word] of [[80, "80위 밖"], [200, "200위 밖"], [300, "300위 밖"], [57, "검색에 없음"]]) assert.equal(compare(row([miss(0, 9, checked), miss(1, 9, checked)]), 1).nowWord, word);
  assert.equal(outWord(WHOLE), "검색에 없음");
  const made = report([row([miss(0, 9, 80), shot(1, 9, 12)])], [row([])], 1, today, "");
  assert.ok(made.svg.includes("80위 밖") && made.svg.includes("80위 밖으로") && made.tally.includes("떨어진 것 1") && !made.tally.includes("순위 밖"), "화면 위 칸과 같은 셈");
  assert.equal(made.svg.includes("300위"), false);
});
test("본 깊이가 달라 오르내림을 알 수 없으면 견주지 않는다", () => {
  const text = (now, before) => { const one = compare(row([now, before]), 1); return `${one.kind} ${one.text}`; };
  assert.equal(text(miss(0, 9, 80), shot(1, 9, 250)), "attention 하루 전 250위"); // 어제 250위 → 오늘 80위까지만 봄: 떨어진 것이 아니다
  assert.equal(text(shot(0, 9, 250), miss(1, 9, 80)), "missing 하루 전 80위 밖");
  assert.equal(text(miss(0, 9, 80), shot(1, 9, 80)), "down 80위 밖으로");
  assert.equal(text(miss(0, 9, 200), shot(1, 9, 47)), "down 200위 밖으로");
  assert.equal(text(shot(0, 9, 80), miss(1, 9, 80)), "up 80위 안으로");
  assert.equal(text(shot(0, 9, 5), miss(1, 9, 57)), "up 검색에 나옴");
  assert.equal(text(miss(0, 9, 57), shot(1, 9, 5)), "down 검색에서 빠짐");
  assert.equal(text(miss(0, 9, 80), miss(1, 9, 300)), "attention 하루 전에도 밖");
  assert.equal(text(shot(0, 9, 5), shot(1, 9, 5)), "flat 그대로");
});
test("서버가 적어 준 깊이를 센 상품 수보다 먼저 믿는다(쪽 경계에서 상품이 되풀이돼 79개만 센 날)", () => {
  const seen = (checkedCount, checkedDepth) => compare(row([{ ...miss(0, 9, checkedCount), checkedDepth }]), 1).nowWord;
  assert.equal(seen(79, 80), "80위 밖");
  assert.equal(seen(80, "all"), "검색에 없음");
  assert.equal(seen(80), "80위 밖");
});
test("본 데를 벗어난 것도 적어도 얼마나 움직였는지로 견준다: 26위 → 80위 밖이 10위 → 12위보다 많이 떨어진 것이다", () => {
  const rows = [row([shot(0, 9, 12), shot(1, 9, 10)], { id: "a" }), row([miss(0, 9, 80), shot(1, 9, 26)], { id: "b" }), row([shot(0, 9, 9), shot(1, 9, 70)], { id: "c" }), row([shot(0, 9, 3), miss(1, 9, 300)], { id: "d" })];
  const made = summarize(rows, 1);
  assert.deepEqual([made.fall.row.id, made.fall.range], ["b", "26 → 80위 밖"]);
  assert.deepEqual([made.rise.row.id, made.rise.range], ["d", "300위 밖 → 3위"]);
  assert.deepEqual(sortRows(rows, { sort: "down", period: 1 }).map((one) => one.id), ["b", "a", "c", "d"]);
  assert.deepEqual(sortRows(rows, { sort: "up", period: 1 }).map((one) => one.id), ["d", "c", "a", "b"]);
});
test("오늘 못 잰 줄의 움직임은 오늘 그림의 '많이 떨어진 것'으로 꼽지 않는다", () => {
  const rows = [row([shot(0, 9, 12), shot(1, 9, 10)], { id: "today" }), row([shot(1, 9, 200), shot(2, 9, 5)], { id: "yesterday" })];
  assert.equal(summarize(rows, 1).fall.row.id, "today");
  assert.equal(summarize(rows.slice(1), 1).fall.row.id, "yesterday");
  assert.equal(report(rows, rows, 1, today, "").tally, "첫 쪽(40위) 안 1개(하루 전 1개) · 오른 것 0 · 떨어진 것 1 · 지난 기록 1(셈에서 뺌)");
  assert.equal(summarize([row([shot(0, 9, 10), shot(1, 9, 10)]), row([shot(1, 9, 50), shot(2, 9, 5)], { id: "b" })], 1).dropped.length, 0, "어제 밀려난 것을 오늘 밀려났다고 하지 않는다");
  assert.equal(/가장 많이/u.test(report(rows, rows, 1, today, "").svg), false, "80위 밖으로 나간 것은 얼마나 떨어졌는지 다 알 수 없어 '가장'이라 하지 않는다");
});
test("며칠째 새 기록이 없으면 '첫 쪽 안 0개'가 아니라 새 순위가 없다고 적는다", () => {
  const rows = [row([shot(STALE + 1, 9, 5), shot(STALE + 2, 9, 9)])];
  assert.equal(board.test.lastDay(rows, today), "12.25");
  assert.equal(report(rows, rows, 1, today, "").tally, "12.25 뒤로 새 순위가 없어요 · 그때까지의 순위");
  assert.equal(board.test.lastDay([...rows, row([shot(STALE, 9, 5)])], today), "");
  assert.equal(board.test.lastDay([row([])], today), "", "아직 한 번도 못 잰 것은 따로 적는다");
});
test("가장 높은 순위는 하루에 여러 번 잰 것까지 본다", () => {
  const one = row([shot(0, 9, 2), { ...miss(0, 15, 80) }, shot(1, 9, 10)]);
  assert.match(board.test.statistics(one, today), /가장 높은 순위 <b>2위<\/b> \(12\.29\)/u);
});
test("며칠째 못 잰 것은 그림에 날짜와 함께 남기되 셈에서 뺐다고 적는다", () => {
  const rows = [row([shot(0, 9, 5), shot(1, 9, 5)]), row([shot(STALE + 1, 9, 3)], { id: "b" })];
  assert.ok(report(rows, rows, 1, today, "").tally.endsWith("지난 기록 1(셈에서 뺌)"));
  // 셈 줄이 길면 두 줄로 나눠 모두 보인다.
  const all = [...rows, row([shot(0, 9, 3), shot(1, 9, 9)], { id: "c" }), row([shot(0, 9, 9), shot(1, 9, 3)], { id: "d" }), row([miss(0, 9, 80), shot(1, 9, 9)], { id: "e" }), row([miss(0, 9, 80), miss(1, 9, 80)], { id: "f" })];
  const made = report(all, all, 1, today, "");
  assert.ok(made.tally.length > 60);
  const lines = [...made.svg.matchAll(/<text x="28" y="(109|149)"[^>]*>([^<]*)</gu)].map((one) => one[2]);
  assert.deepEqual([lines.length, lines.join(" · ")], [2, made.tally]);
});
test("1주 전 · 4주 전은 머리글에 적힌 그 날짜와 견준다. 오늘 아직 안 쟀어도 날짜가 밀리지 않는다", () => {
  const late = row([shot(1, 9, 20), shot(2, 9, 25), shot(7, 9, 10), shot(8, 9, 30)]);
  const week = compare(late, 7);
  assert.deepEqual([week.now, week.before, week.kind, week.delta], [20, 10, "down", -10]);
  assert.deepEqual([compare(late, 1).before, compare(late, 1).delta], [25, 5], "하루 전은 마지막으로 잰 날의 전날");
});
test("검색에서 아예 빠진 것은 301위가 아니라 나온 개수만큼 밀린 것으로 센다", () => {
  const rows = [row([{ ...miss(0, 9, 57), checkedDepth: "all" }, shot(1, 9, 40)], { id: "gone" }), row([shot(0, 9, 290), shot(1, 9, 100)], { id: "far" })];
  assert.equal(compare(rows[0], 1).size, 18);
  assert.equal(summarize(rows, 1).fall.row.id, "far");
  // 250위였는데 57개뿐인 검색에서 안 보이면 얼마나 밀렸는지 모른다. '가장 많이 떨어진 것'으로 꼽지 않는다.
  const unknown = row([{ ...miss(0, 9, 57), checkedDepth: "all" }, shot(1, 9, 250)]);
  assert.deepEqual([compare(unknown, 1).kind, compare(unknown, 1).size, summarize([unknown], 1).fall], ["down", 0, null]);
});
test("한 개도 못 본 기록은 잰 것이 아니고, 기록이 없는 날과는 '0개'라고 견주지 않는다", () => {
  assert.equal(row([{ ...miss(0, 9, 0) }, shot(1, 9, 250)]).base, 1);
  assert.equal(row([{ ...miss(0, 9, 79), partial: true }, shot(1, 9, 250)]).base, 1, "보다 만 기록도 같다");
  assert.equal(row([{ ...miss(0, 9, undefined) }, shot(1, 9, 250)]).base, 1, "어디까지 봤는지 모르는 기록으로 떨어졌다고 하지 않는다");
  const only = [row([shot(0, 9, 2)])];
  assert.equal(summarize(only, 1).compared, false);
  const old = row([shot(0, 9, 45), shot(1, 9, 45)], { id: "b" });
  assert.equal(summarize([...only, old], 1).compared, false, "하나라도 어제 기록이 없으면 두 날의 개수를 견주지 않는다");
  assert.equal(summarize([old], 1).compared, true);
  // 오늘 아직 못 잰 것이 섞이면 '하루 전'이 서로 다른 날이다.
  const behind = row([shot(1, 9, 50), shot(2, 9, 2)], { id: "c" });
  assert.equal(summarize([old, behind], 1).compared, false);
  assert.equal(summarize([old, row([shot(0, 9, 5), shot(1, 9, 5), shot(7, 9, 5)])], 7).compared, false);
  assert.equal(report(only, only, 1, today, "").tally.startsWith("첫 쪽(40위) 안 1개 · "), true);
  // 서른 날 전 기록 하나만 남아도 셈이 깨지지 않는다.
  assert.equal(/Infinity|NaN/u.test(report([row([miss(30, 9, 80)])], only, 1, today, "").svg), false);
  assert.equal(row([shot(30, 9, 3)]).base, -1, "달력(30일)에 없는 기록을 지금 순위라고 하지 않는다");
});
test("수집 오류는 '순위 밖'에 섞어 세지 않는다", () => {
  const failed = row([shot(0, 9, 15), shot(1, 9, 22)], {}, { failed: () => true });
  assert.equal(wants(failed, "attention", 1), false);
  assert.equal(wants(failed, "improved", 1), true);
});
test("수집 상태: 오늘 몇 개를 쟀는지, 펼치면 남은 것의 이름. 주황 점은 정말 늦었을 때만", () => {
  const at = (back) => new Date(NOW - back * 86400000).toISOString();
  const list = [{ keyword: "컵", status: "active", lastCheckedAt: at(0) }, { keyword: "접시<b>", status: "active", lastCheckedAt: at(1) }, { keyword: "쉬는 것", status: "paused", lastCheckedAt: at(9) }];
  const made = (state, trackers = list, now = NOW) => { const { text, tone, panel } = board.statusOf(trackers, state, (one) => Boolean(one.broken), (one) => Boolean(one.late), now); return [text, tone, panel.replace(/<\/?(?:p|b)[^>]*>/gu, "")]; };
  assert.deepEqual(made("ready"), ["오늘 2개 중 1개 쟀어요", "ok", "아직 안 잰 것: 접시&lt;b&gt; · 매일 아침 8시부터 차례로 재요"]);
  assert.deepEqual(made("ready", list.slice(0, 1)).slice(0, 2), ["오늘 1개 모두 쟀어요", "ok"]);
  assert.deepEqual(made("ready", [{ ...list[1], late: true }]).slice(0, 2), ["1개가 늦어지고 있어요", "warn"]);
  assert.deepEqual(made("ready", [{ ...list[0], broken: true }]), ["수집 오류 1개", "error", "수집 오류: 컵 · 매일 아침 8시부터 차례로 재요"]);
  // 아침 8시 전에는 '0개 쟀어요'라고 적지 않는다.
  const dawn = (Math.floor((NOW + 9 * 3600000) / 86400000) * 86400000) - 9 * 3600000 + 3 * 3600000;
  assert.deepEqual(made("ready", [{ ...list[1], lastCheckedAt: new Date(dawn - 86400000).toISOString() }], dawn).slice(0, 2), ["아침 8시부터 재요", "ok"]);
  assert.equal(made("stopped")[1], "error");
  assert.match(made("stopped")[2], /다시 켜면 아침 8시부터/u);
});
test("보내는 그림: 아직 못 잰 것은 빼고 이름만 적으며, 순위 밖 표시의 뜻을 아래에 적는다", () => {
  const rows = [row([shot(0, 9, 5), shot(1, 9, 8)], { id: "a", keyword: "컵" }), row([miss(0, 9, 80), miss(1, 9, 80)], { id: "b", keyword: "접시" }), row([], { id: "c", keyword: "새 것" })];
  const made = report(rows, rows, 1, today, "");
  assert.equal(made.count, 2);
  assert.equal(made.tally, "첫 쪽(40위) 안 1개(하루 전 1개) · 오른 것 1 · 떨어진 것 0 · 순위 밖 1");
  assert.ok(made.svg.includes("아직 순위가 없어 뺀 키워드: 새 것"));
  assert.ok(made.svg.includes("80위 밖 = 80위까지 봤는데 없음</text>"), "흐름 그림이 없으면 동그라미의 뜻을 적지 않는다");
  const month = [5, 6, 7, 8, 9, 10, 11].map((back) => shot(back, 9, 20)); // 이레 넘게 보여 흐름 그림을 그리는 줄
  // 고르지 않은 키워드 이름은 받는 사람에게 보이지 않는다.
  const picked = report(rows.slice(1, 2), rows, 1, today, "");
  assert.equal(/컵|새 것/u.test(picked.svg.replace(/예시 컵/gu, "")), false);
  assert.ok(picked.svg.includes("3개 가운데 1개"));
  const gone = report([row([miss(0, 9, 80), shot(1, 9, 20), shot(3, 9, 21), ...month], { id: "a" }), rows[1]], rows, 1, today, "");
  assert.match(gone.tally, /떨어진 것 1 · 순위 밖 1\(떨어진 것 빼고\)$/u);
  assert.ok(gone.svg.includes("80위까지 봤는데 없음 · ○ = 순위 밖인 날 · ○ 없이 끊긴 곳 = 재지 않은 날"));
  const plain = report(rows.slice(0, 1), rows.slice(0, 1), 1, today, "");
  assert.equal(/○|뺀 키워드/u.test(plain.svg), false);
  // 고른 것이 모두 재는 중이면 빈 그림 대신 그대로 그린다.
  assert.equal(report(rows.slice(2), rows, 1, today, "").count, 1);
});
test("80위 밖일 때는 더 깊이 본 마지막 날을 함께 말한다", () => {
  assert.deepEqual(plain(deepLook(row([miss(0, 9, 80), miss(1, 9, 80), miss(2, 9, 300)]))), { back: 2, label: "300위까지 본 날", word: "300위 밖" });
  assert.deepEqual(plain(deepLook(row([miss(0, 9, 80), shot(3, 9, 250)]))), { back: 3, label: "마지막으로 보인 날", word: "250위" });
  assert.equal(deepLook(row([miss(0, 9, 80), miss(1, 9, 80)])), null);
  // 어제 30위였으면 그제 140위가 아니라 어제가 마지막으로 보인 날이다. 전체를 본 날 · 200위까지 본 날도 본 만큼 말한다.
  assert.deepEqual(plain(deepLook(row([miss(0, 9, 80), shot(1, 9, 30), shot(2, 9, 140)]))), { back: 1, label: "마지막으로 보인 날", word: "30위" });
  assert.deepEqual(plain(deepLook(row([miss(0, 9, 80), miss(1, 9, 57)]))), { back: 1, label: "검색 전체를 본 날", word: "검색에 없음" });
  assert.deepEqual(plain(deepLook(row([miss(0, 9, 80), miss(1, 9, 200)]))), { back: 1, label: "200위까지 본 날", word: "200위 밖" });
});
test("[300위까지 보기]는 관리자 화면에만 있고, 줄마다 떠 있는 갱신 단추는 없다", () => {
  assert.ok(source.includes("env.canAsk && !row.paused"));
  assert.equal(/rb-quick/.test(source), false);
  const page = (name) => readFileSync(new URL(`../src/pages/${name}.html`, import.meta.url), "utf8");
  for (const [name, can] of [["admin", "true"], ["client", "false"]]) {
    const html = page(name);
    assert.ok(html.includes(`function rankDeepCheckAvailable() {\n        return ${can};`), name);
    assert.equal(/<button class="rb-status" type="button" data-rank-refresh-all/.test(html), false, `${name}: 전체 갱신 단추 없음`);
  }
});

test("견줌은 마지막으로 잰 날을 기준으로 하고, 오래된 기록이면 하지 않는다", () => {
  assert.equal(compare(row([shot(1, 21, 5), shot(2, 21, 8)]), 1).text, "▲ 3");
  assert.notEqual(compare(row([shot(STALE, 21, 5), shot(STALE + 1, 21, 8)]), 1).kind, "stale");
  assert.equal(compare(row([shot(STALE + 1, 21, 5), shot(STALE + 2, 21, 8)]), 1).kind, "stale");
});

test("'순위 밖' 칸에는 지금 순위 밖인 것만 든다(확인 실패는 위 단추에서 따로 알린다)", () => {
  const fine = row([shot(0, 9, 5), shot(1, 21, 5)]);
  const failed = row([shot(0, 9, 5), shot(1, 21, 5)], {}, { failed: () => true });
  const out = row([shot(0, 9, null), shot(1, 21, null)]);
  assert.deepEqual([fine, failed, out].map((one) => wants(one, "attention", 1)), [false, false, true]);
  assert.deepEqual([fine, failed, out].map((one) => wants(one, "all", 1)), [true, true, true]);
});

test("상품명 바뀜은 앞뒤 이름이 두 번 넘게 보이고 같은 상품번호 · 같은 기준일 때만 말한다", () => {
  const old = { title: "옛 이름 컵" };
  const steady = [shot(0, 9, 5), shot(1, 21, 5), shot(2, 21, 6, old), shot(3, 21, 6, old)];
  assert.deepEqual(plain(renamedOf({ snapshots: steady }, today)), { day: 1, before: "옛 이름 컵", after: "예시 컵" });
  assert.equal(renamedOf({ snapshots: [shot(0, 9, 5), shot(1, 21, 6, old), shot(2, 21, 6, old)] }, today), null);
  assert.equal(renamedOf({ snapshots: steady.slice(0, 3) }, today), null);
  const other = { ...old, productId: "2" };
  assert.equal(renamedOf({ snapshots: [shot(0, 9, 5), shot(1, 21, 5), shot(2, 21, 6, other), shot(3, 21, 6, other)] }, today), null);
  const catalog = { ...old, trackingRankSource: "related_catalog" };
  assert.equal(renamedOf({ snapshots: [shot(0, 9, 5), shot(1, 21, 5), shot(2, 21, 6, catalog), shot(3, 21, 6, catalog)] }, today), null);
});

test("첫 쪽(40위) 셈: 들어온 것과 밀려난 것을 따로 센다", () => {
  const rows = [row([shot(0, 9, 40), shot(1, 21, 41)], { id: "a" }), row([shot(0, 9, 41), shot(1, 21, 40)], { id: "b" }), row([shot(0, 9, null), shot(1, 21, 3)], { id: "c" }), row([shot(0, 9, 3)], { id: "d" })];
  const made = summarize(rows, 1);
  assert.deepEqual([made.inside, made.previous, made.entered, made.dropped.length], [2, 2, 1, 2]);
  assert.equal(made.rise.row.id, "a");
  assert.equal(made.fall.row.id, "c"); // 3위 → 300위 밖은 적어도 298칸이라 40 → 41위보다 크게 떨어진 것이다
});

test("줄 세우기: 순위 높은 순 · 많이 떨어진 순 · 견줄 수 없는 것은 뒤로", () => {
  const rows = [row([], { id: "none" }), row([shot(0, 9, 30), shot(1, 21, 10)], { id: "down20" }), row([shot(0, 9, 5), shot(1, 21, 9)], { id: "up4" }), row([shot(0, 9, null), shot(1, 21, 9)], { id: "out" })];
  const ids = (sort) => sortRows(rows, { sort, period: 1 }).map((one) => one.id).join(",");
  assert.equal(ids("manual"), "none,down20,up4,out");
  assert.equal(ids("rank"), "up4,down20,none,out");
  assert.equal(ids("down"), "out,down20,up4,none");
  assert.equal(ids("up"), "up4,down20,out,none");
});

test("기기 시계가 늦어도 받은 기록이 내일로 밀리지 않는다", () => {
  const list = [{ snapshots: [shot(0, 0, 5)] }]; // 12-29 0시
  assert.equal(todayOf(list, Date.parse("2026-12-28T14:00:00Z")), today, "기기는 아직 12-28 밤 11시");
  assert.equal(todayOf(list, NOW), today);
  // 한참 앞선 잘못된 기록 하나 때문에 오늘이 밀리지 않는다
  for (const checkedAt of ["2027-03-01T00:00:00Z", "2026-12-30T06:00:00Z"]) assert.equal(todayOf([{ snapshots: [{ checkedAt, rank: 1 }] }], NOW), today);
  assert.deepEqual(plain(historyOf({ snapshots: [shot(0, 9, 5), shot(0, 23, 1)] }, today, NOW).values.slice(0, 1)), [5], "오늘 밤 11시의 기록이 낮 3시에 있을 수 없다");
});

test("새 기록이 끊기면 '갱신' 대신 언제까지의 기록인지 적는다", () => {
  assert.equal(latestWords(Date.parse(shot(1, 21, 5).checkedAt), today, 1), "12.28 21:00 갱신");
  assert.equal(latestWords(Date.parse(shot(LATE, 21, 5).checkedAt), today, 1), "12월 27일까지의 기록이에요");
  assert.equal(latestWords(0, today, 3), "첫 순위를 재는 중");
  assert.equal(latestWords(0, today, 0), "");
});

test("보내는 그림: 이름을 그대로 넣어도 태그가 되지 않고, 상품번호는 넣지 않는다", () => {
  const rows = [row([shot(0, 9, 5), shot(1, 21, 8)], { title: `<img src=x onerror="1">&컵`, keyword: "컵<b>" }), row([shot(0, 9, null)], { id: "b", keyword: "접시" })];
  const made = report(rows, rows, 1, today, "예시상사");
  assert.equal(/<img|<b>/.test(made.svg), false);
  assert.ok(made.svg.includes("컵&lt;b&gt;"));
  assert.ok(made.svg.includes("300위 밖"));
  assert.equal(made.width, 1080);
  assert.equal(made.title, "예시상사 쇼핑 순위 · 12.29 09:00");
  assert.equal(/undefined|NaN|null/.test(made.svg), false);
});

test("기록이 하나도 없어도 그림이 깨지지 않는다", () => {
  const rows = [row([])];
  assert.equal(/undefined|NaN|null|Infinity/.test(report(rows, rows, 28, today, "").svg), false);
});

test("그리기만 하는 파일이다: 요청 · 저장소 · 네이버 주소가 없다", () => {
  assert.equal(/\bfetch\s*\(|XMLHttpRequest|sendBeacon|WebSocket|localStorage|sessionStorage|document\.cookie|shopping\.naver|https?:\/\/(?!www\.w3\.org)/.test(source), false);
});

// 2026-12-30: 이어진 선택자의 마지막 줄을 지워 휴대폰 화면이 무너진 적이 있다. 규칙마다 { } 짝과 선택자를 본다.
test("CSS: 쉼표로 이어진 선택자가 규칙 없이 끝나지 않고, 휴대폰에서는 표 머리와 날짜 칸을 숨긴다", () => {
  const css = readFileSync(new URL("../public/mi-rank-board.css", import.meta.url), "utf8");
  assert.equal(css.split("{").length, css.split("}").length);
  const lines = css.split("\n");
  lines.forEach((line, i) => { if (/,\s*$/.test(line) && line.includes(".mi-rb")) assert.ok(lines[i + 1].trim().startsWith(":is(") && !/^ {2}:is\(/.test(lines[i + 1]), `${i + 1}째 줄 뒤`); });
  assert.match(css, /\.rb-columns,\n[^{]*\.rb-line \.rb-recent \{ display:none \}/u);
});

// 2026-12-30 실제 자료로 열어 보고 고친 것
test("마지막 확인이 실패해도 앞서 잰 순위 · 그 날짜 · 흐름은 그대로 보인다", () => {
  const made = row(Array.from({ length: 12 }, (_, i) => shot(i + 1, 21, 20 + i)), {}, { failed: () => true });
  assert.match(rankCell(made, today), />12\.28 · 오늘 못 잼</u);
  assert.match(flowCell(made, today, {}, false), /rb-plot/u);
  const option = row([{ ...shot(0, 9, 5), item: { title: "예시 컵", productId: "1", matchBasis: "group_option" } }], {}, { failed: () => true });
  assert.match(rankCell(option, today), /옵션/u, "실패해도 옵션 표시는 남는다");
  const older = row([{ ...shot(1, 9, 5), item: { title: "예시 컵", productId: "1", matchBasis: "group_option" } }]);
  assert.match(rankCell(older, today), /12\.28<\/small><small[^>]*>옵션/u, "어제 잰 옵션 순위도 날짜와 함께 옵션이라고 적는다");
  assert.match(rankCell(made, today), /is-fail" title="마지막 확인이 실패했어요\. 12\.28 순위예요"/u);
  assert.doesNotMatch(rankCell(made, today, { idle: true, newest: 1 }), /is-fail/u, "모두 멈춘 동안에는 줄마다 실패라고 하지 않는다");
});

test("한 번도 못 찾은 줄은 사실만 적고 같은 안내를 되풀이하지 않는다", () => {
  const cell = flowCell(row(Array.from({ length: 9 }, (_, i) => shot(i + 1, 21, null))), today, {}, false);
  assert.match(cell, /최근 잰 9일 모두 300위 밖/u);
  assert.doesNotMatch(cell, /button|등록/u);
  // 아침에는 보였다가 저녁에 밖이었던 날은 '모두 밖'이 아니다
  const mixed = flowCell(row([shot(0, 9, null), shot(1, 9, null), shot(2, 9, 5), shot(2, 21, null), shot(3, 9, null)]), today, {}, false);
  assert.match(mixed, /최근 잰 2일 모두/u);
  const evening = flowCell(row([shot(0, 9, 5), shot(0, 15, null)]), today, {}, false);
  assert.match(evening, /기록 1일째/u, "아침에 보였다가 저녁에 밖이면 '기록 없음'도 '모두 밖'도 아니다");
});

test("이름을 모르는 상품은 키워드를 두 번 적지 않고, 보내는 그림에는 상품번호를 넣지 않는다", () => {
  const over = { title: (t) => t.productTitle || t.keyword, productId: () => "123456789" };
  const made = row([shot(0, 9, null), shot(1, 9, null)], {}, over);
  assert.equal(made.title, "상품번호 123456789");
  assert.equal(report([made], [made], 1, today, "").svg.includes("123456789"), false);
  assert.equal(row([shot(0, 9, 3)]).title, "예시 컵");
  assert.equal(row([shot(0, 9, null)], {}, { ...over, productId: () => "-" }).title, "컵", "상품번호도 없으면 예전처럼");
  const same = row([shot(0, 9, null)], { productTitle: "컵" }, over);
  assert.equal(same.title, "컵", "진짜 이름이 키워드와 같으면 그 이름을 쓴다");
  assert.equal(same.named, true);
  assert.equal(row([shot(0, 9, null), shot(1, 9, 7)], {}, over).title, "예시 컵", "예전에 찾았을 때의 이름이 있으면 그 이름을 쓴다");
});

test("상태 단추: 멈춤 · 저절로 멈춤은 까닭과 마지막으로 잰 때를 적고 '매일 재요'라고 하지 않는다", () => {
  const list = [{ keyword: "컵", status: "active", lastCheckedAt: "2026-12-27T11:06:00Z" }, { keyword: "<b>접시</b>", status: "active", lastCheckedAt: null }];
  const never = () => false;
  const stopped = board.statusOf(list, "stopped", never, never, NOW);
  assert.equal(stopped.text, "순위 확인을 멈춤");
  assert.match(stopped.panel, /마지막으로 잰 때 <b>12\.27 20:06<\/b> · 다시 켜면/u);
  const stalled = board.statusOf(list, "stalled", never, never, NOW);
  assert.equal(stalled.tone, "error");
  assert.match(stalled.panel, /오늘 못 잰 것 2개/u);
  assert.doesNotMatch(stopped.panel + stalled.panel, /매일 아침/u);
  assert.match(board.statusOf([{ keyword: "컵", status: "active" }], "stopped", never, never, NOW).panel, />다시 켜면/u);
});

test("쉬는 중 · 시험 중 · 멈춘 동안에는 아직 못 잰 것을 '재는 중'이라고 하지 않는다", () => {
  assert.equal(row([]).wait, "재는 중");
  assert.match(flowCell(row([]), today, {}, false), /첫 순위는 하루 안에/u);
  for (const over of [{ resting: true }, { idle: true }]) {
    assert.equal(row([], {}, over).wait, "아직 없음");
    assert.match(flowCell(row([], {}, over), today, over, false), /아직 못 쟀어요/u);
  }
  assert.match(flowCell(row([]), today, { stopped: true, idle: true }, false), /다시 켜면 재요/u);
});

test("날짜 칸 풀이는 그 줄에 실제로 나온 깊이로 적는다", () => {
  assert.equal(legendOf(row([shot(0, 9, null), shot(1, 9, 5)])), "300밖 = 300위까지 봤는데 없음 · – = 재지 않은 날");
  assert.equal(legendOf(row([miss(0, 9, 80), miss(1, 9, 300)])), "80밖 = 80위까지 봤는데 없음 · – = 재지 않은 날");
  assert.equal(legendOf(row([shot(0, 9, 5)])), "– = 재지 않은 날");
  assert.equal(legendOf(row(Array.from({ length: 30 }, (_, i) => shot(i, 9, 5)))), "");
});
