// 쇼핑 순위 목록의 셈, 그림, 페이지 연결 시험. 화면을 띄우지 않는다.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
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

test("견줌: 오름 · 떨어짐 · 같음 · 300위를 넘나듦 · 첫 기록", () => {
  assert.deepEqual(plain(compare(row([shot(0, 9, 5), shot(1, 21, 8)]), 1)), { kind: "up", text: "▲ 3", delta: 3, size: 3, now: 5, before: 8, nowWord: "5위", beforeWord: "8위" });
  assert.equal(compare(row([shot(0, 9, 9), shot(1, 21, 8)]), 1).text, "▼ 1");
  assert.equal(compare(row([shot(0, 9, 8), shot(1, 21, 8)]), 1).kind, "flat");
  assert.equal(compare(row([shot(0, 9, null), shot(1, 21, 8)]), 1).text, "300위 밖으로");
  assert.equal(compare(row([shot(0, 9, 290), shot(1, 21, null)]), 1).text, "300위 안으로");
  assert.equal(compare(row([shot(0, 9, null), shot(1, 21, null)]), 1).kind, "attention");
  const first = compare(row([shot(0, 9, 8)]), 1);
  assert.deepEqual([first.kind, first.text, first.since], ["missing", "첫 기록", undefined]);
  assert.equal(compare(row([]), 1).kind, "unmeasured");
});

test("300위 밖은 301위로 셈하지 않는다", () => {
  for (const shots of [[shot(0, 9, null), shot(1, 21, 8)], [shot(0, 9, 8), shot(1, 21, null)]]) assert.equal(compare(row(shots), 1).delta, null);
});

// 1.1.35 가벼운 수집: 날마다 보는 깊이가 다르다
const miss = (back, hour, checkedCount) => ({ ...shot(back, hour, null), checkedCount });
test("견줄 날을 건너뛰었으면 가장 가까운 앞 기록의 날짜와 깊이로 변화를 구한다", () => {
  for (const [now, earlier, word, kind, text, delta, size] of [
    [shot(0, 9, 11), shot(4, 9, 13), "13위", "up", "▲ 2", 2, 2],
    [shot(0, 9, 21), shot(4, 9, 13), "13위", "down", "▼ 8", -8, 8],
    [shot(0, 9, 13), shot(4, 9, 13), "13위", "flat", "그대로", 0, 0],
    [shot(0, 9, 75), miss(4, 9, 80), "80위 밖", "up", "80위 안으로", null, 6],
    [miss(0, 9, 80), shot(4, 9, 75), "75위", "down", "80위 밖으로", null, 6],
    [shot(0, 9, 40), miss(4, 9, 57), "검색에 없음", "up", "검색에 나옴", null, 18],
    [miss(0, 9, 80), miss(4, 9, 200), "200위 밖", "attention", "12.25에도 밖", null, 0],
    [miss(0, 9, 80), shot(4, 9, 250), "250위", "attention", "12.25 250위", null, 0],
    [shot(0, 9, 250), miss(4, 9, 80), "80위 밖", "missing", "12.25 80위 밖", null, 0]
  ]) {
    const one = row([now, shot(5, 9, 3), earlier]);
    const made = compare(one, 1);
    // 앞 기록과 견준 것은 그 줄에만 보인다: 셈에 쓰는 값은 '견줄 수 없음'이고 오르내림은 since 에 담긴다.
    assert.deepEqual([made.kind, made.text, made.delta, made.size], [now.rank ? "missing" : "attention", text, null, 0], `${text} ${size}`);
    assert.deepEqual(plain(made.since), { back: 4, label: "12.25", word, kind, delta });
    assert.deepEqual([one.values[1], made.before, made.beforeWord], [NONE, NONE, "기록 없음"]);
    const cell = board.test.moveCell(one, 1, today);
    // 글에 그 날짜가 이미 있으면('12.25에도 밖' · '12.25 250위') 아랫줄에 같은 말을 또 적지 않는다.
    assert.equal(cell.includes(`<small>12.25 ${word}</small>`), !text.startsWith("12.25"), text);
    if (delta) {
      assert.ok(cell.includes(`title="12.25보다 ${text}"`));
      assert.ok(cell.includes(`aria-label="12.25보다 ${Math.abs(delta)}칸 ${delta > 0 ? "오름" : "내림"}"`), "읽어 주는 말에는 화살표 대신 낱말");
    }
    assert.ok(cell.includes(" is-aside"), "위 색 칸의 셈에 들지 않는 칸은 따로 표시한다");
    // 그림의 모든 줄이 같은 앞날과 견준 것이면 그날을 머리글에 한 번 적고, 그 기준으로 세어 색을 채운다.
    const alone = report([one], 1, today, "");
    assert.ok(alone.svg.includes(`>${text}</text>`), text);
    assert.ok(alone.svg.includes(">12.25보다</text>"));
    if (delta) { // 그 기준으로 많이 움직인 것도 꼽는다
      const many = report([one, ...Array.from({ length: 5 }, (_, i) => row([shot(0, 9, 50), shot(4, 9, 51)], { id: `m${i}` }))], 1, today, "").svg;
      assert.equal(many.includes(`>${word.replace("위", "")} → ${now.rank}위</text>`), size >= 5, `${text} — 다섯 계단은 움직여야 따로 뽑는다`);
    }
    assert.equal(alone.svg.includes("하루 전보다"), false);
    assert.equal(alone.counts.find((part) => part.key === kind)?.value ?? 0, kind === "missing" ? 0 : 1, text);
    // 전날과 견준 줄이 섞이면 줄마다 그 날짜를 적는다.
    const mixed = report([one, row([shot(0, 9, 7), shot(1, 9, 9)], { id: "b" })], 1, today, "").svg;
    assert.ok(mixed.includes(">하루 전보다</text>"));
    assert.equal(mixed.includes(`>12.25 ${word}</text>`), !text.startsWith("12.25") || text === `12.25 ${word}`, text);
  }
});
test("주간 견줌은 기준일보다 오래된 기록만 찾고 없으면 어느 날이 비었는지 적는다", () => {
  const behind = row([shot(1, 9, 12), shot(6, 9, 3), shot(9, 9, 20), shot(30, 9, 5)]);
  assert.deepEqual(plain(compare(behind, 1).since), { back: 6, label: "12.23", word: "3위", kind: "down", delta: -9 });
  const week = compare(behind, 7);
  assert.deepEqual([week.text, week.before, week.beforeWord], ["▲ 8", NONE, "기록 없음"]);
  assert.deepEqual(plain(week.since), { back: 9, label: "12.20", word: "20위", kind: "up", delta: 8 });
  assert.deepEqual(plain(compare(behind, 28).since), { back: 30, label: "11.29", word: "5위", kind: "down", delta: -7 });
  assert.match(board.test.moveCell(behind, 7, today), /<small>12\.20 20위<\/small>/u);
  const weekly = report([behind], 7, today, "").svg; // 모두 같은 앞날과 견준 그림은 머리글이 그날이다
  assert.match(weekly, />12\.20보다<\/text>/u);
  assert.doesNotMatch(weekly, /기록 없음|1주 전/u);
  assert.match(report([behind, row([shot(0, 9, 7), shot(7, 9, 9)], { id: "b" })], 7, today, "").svg, />12\.20 20위<\/text>/u);
  const recent = row([shot(0, 9, 12), shot(6, 9, 3), shot(31, 9, 4)]);
  for (const [period, text] of [[7, "1주 전엔 안 잼"], [28, "4주 전엔 안 잼"]]) {
    const made = compare(recent, period);
    assert.deepEqual([made.kind, made.text, made.since], ["missing", text, undefined]);
  }
  const outside = compare(row([miss(0, 9, 80)]), 1);
  assert.deepEqual([outside.kind, outside.text], ["attention", "첫 기록"]);
  const stale = compare(row([shot(STALE + 1, 9, 12), shot(STALE + 3, 9, 3)]), 1);
  assert.deepEqual([stale.kind, stale.since], ["stale", undefined]);
});
test("앞 기록과 견준 줄은 그 줄의 칸에만 보이고, 색 칸 · 정렬 · 요약 · 그림의 셈에는 넣지 않는다", () => {
  const direct = row([shot(0, 9, 10), shot(1, 9, 11)], { id: "direct" });
  const up = row([shot(0, 9, 5), shot(4, 9, 60)], { id: "up" });
  const down = row([shot(0, 9, 60), shot(4, 9, 5)], { id: "down" });
  const outside = row([miss(0, 9, 80), miss(4, 9, 80)], { id: "outside" });
  const rows = [direct, up, down, outside];
  const summary = summarize(rows, 1);
  assert.deepEqual([summary.inside, summary.previous, summary.compared, summary.entered, summary.dropped.length], [2, 1, false, 0, 0]);
  assert.deepEqual([summary.rise.row.id, summary.fall], ["direct", null]);
  // '하루 전보다 오른 것'은 어제 기록이 있는 것만이다(나흘 전 60위 → 5위는 세지 않는다)
  assert.deepEqual([wants(direct, "improved", 1), wants(up, "improved", 1), wants(down, "dropped", 1), wants(outside, "attention", 1)], [true, false, false, true]);
  assert.equal(sortRows(rows, { sort: "up", period: 1 })[0].id, "direct");
  assert.equal(report(rows, 1, today, "").tally, "키워드 4개 · 첫 쪽(40위) 안 2개 · 오른 것 1 · 떨어진 것 0 · 순위 밖 1 · 다른 날과 비교 2");
  // 그림에서 색을 채운 칸은 센 것뿐이다. 나머지는 테두리만 있고, 그 뜻을 아래에 적는다.
  const sheet = report(rows, 1, today, "").svg;
  assert.equal(sheet.split('fill="#eaf6f1"').length - 1, 1);
  assert.equal(sheet.split('fill="#fceeee"').length - 1, 0);
  assert.ok(sheet.includes("회색 테두리 = 적힌 날과 비교"));
  assert.equal(report([direct], 1, today, "").svg.includes("회색 칸"), false);
  // 그 줄의 칸에는 날짜와 함께 오르내림이 보인다
  assert.match(board.test.moveCell(up, 1, today), /class="rb-delta is-up is-aside"[^>]*>▲ 55<\/b><small>12\.25 60위<\/small>/u);
  assert.match(board.test.moveCell(down, 1, today), /class="rb-delta is-down is-aside"[^>]*>▼ 55<\/b><small>12\.25 5위<\/small>/u);
  assert.match(board.test.moveCell(direct, 1, today), /class="rb-delta is-up"[^>]*>▲ 1<\/b><\/span>/u);
});
test("못 찾은 날은 그날 본 깊이로만 말한다", () => {
  for (const [checked, word] of [[80, "80위 밖"], [200, "200위 밖"], [300, "300위 밖"], [57, "검색에 없음"]]) assert.equal(compare(row([miss(0, 9, checked), miss(1, 9, checked)]), 1).nowWord, word);
  assert.equal(outWord(WHOLE), "검색에 없음");
  const made = report([row([miss(0, 9, 80), shot(1, 9, 12)])], 1, today, "");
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
test("화면 요약은 오늘 잰 줄의 움직임만 꼽고, 그림의 셈은 보이는 색 칸의 수와 같다", () => {
  const rows = [row([shot(0, 9, 12), shot(1, 9, 10)], { id: "today" }), row([shot(1, 9, 200), shot(2, 9, 5)], { id: "yesterday" })];
  assert.equal(summarize(rows, 1).fall.row.id, "today");
  assert.equal(summarize(rows.slice(1), 1).fall.row.id, "yesterday");
  assert.equal(report(rows, 1, today, "").tally, "키워드 2개 · 첫 쪽(40위) 안 1개 · 오른 것 0 · 떨어진 것 2");
  assert.equal(report(rows, 1, today, "").svg.split('fill="#fceeee"').length - 1, 2);
  assert.ok(report(rows, 1, today, "").svg.includes(">12.28 순위</text>"), "아직 안 잰 줄에는 잰 날짜가 붙는다");
  assert.equal(summarize([row([shot(0, 9, 10), shot(1, 9, 10)]), row([shot(1, 9, 50), shot(2, 9, 5)], { id: "b" })], 1).dropped.length, 0, "어제 밀려난 것을 오늘 밀려났다고 하지 않는다");
  assert.equal(/가장 많이/u.test(report(rows, 1, today, "").svg), false, "80위 밖으로 나간 것은 얼마나 떨어졌는지 다 알 수 없어 '가장'이라 하지 않는다");
});
test("며칠째 새 기록이 없으면 '첫 쪽 안 0개'가 아니라 새 순위가 없다고 적는다", () => {
  const rows = [row([shot(STALE + 1, 9, 5), shot(STALE + 2, 9, 9)])];
  assert.equal(board.test.lastDay(rows, today), "12.25");
  assert.equal(report(rows, 1, today, "").tally, "키워드 1개 · 12.25 뒤로 새 순위가 없어요");
  assert.equal(board.test.lastDay([...rows, row([shot(STALE, 9, 5)])], today), "");
  assert.equal(board.test.lastDay([row([])], today), "", "아직 한 번도 못 잰 것은 따로 적는다");
});
test("가장 높은 순위는 하루에 여러 번 잰 것까지 본다", () => {
  const one = row([shot(0, 9, 2), { ...miss(0, 15, 80) }, shot(1, 9, 10)]);
  assert.match(board.test.statistics(one, today), /가장 높은 순위 <b>2위<\/b> \(12\.29\)/u);
});
test("며칠째 못 잰 것은 그림에 날짜와 함께 남기되 세지 않고, 많이 움직인 것은 줄이 여섯 개부터 따로 뽑는다", () => {
  const rows = [row([shot(0, 9, 5), shot(1, 9, 5)]), row([shot(STALE + 1, 9, 3)], { id: "b" })];
  assert.equal(report(rows, 1, today, "").tally, "키워드 2개 · 첫 쪽(40위) 안 2개 · 오른 것 0 · 떨어진 것 0 · 그대로 1 · 며칠 지남 1");
  assert.ok(report(rows, 1, today, "").svg.includes(">12.25 순위</text>"));
  const all = [...rows, row([shot(0, 9, 3), shot(1, 9, 9)], { id: "c" }), row([shot(0, 9, 9), shot(1, 9, 3)], { id: "d" }), row([miss(0, 9, 80), shot(1, 9, 9)], { id: "e" }), row([miss(0, 9, 80), miss(1, 9, 80)], { id: "f" })];
  // 오른 것이 하나뿐이면 '많이'라 하지 않는다.
  assert.match(report(all, 1, today, "").svg, /많이 떨어진 것/u);
  assert.doesNotMatch(report(all, 1, today, "").svg, /많이 오른 것/u);
  assert.doesNotMatch(report(all.slice(0, 5), 1, today, "").svg, /많이 오른 것|많이 떨어진 것/u);
  assert.deepEqual(plain(report(all, 1, today, "").counts.map((one) => [one.key, one.value, one.note])), [["up", 1, ""], ["down", 2, ""], ["flat", 1, ""], ["attention", 1, ""], ["rest", 1, ""]]);
  assert.match(report(all, 1, today, "").tally, /첫 쪽\(40위\) 안 4개 · 오른/u);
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
  assert.equal(report(only, 1, today, "").tally.startsWith("키워드 1개 · 첫 쪽(40위) 안 1개 · "), true);
  // 서른 날 전 기록 하나만 남아도 셈이 깨지지 않는다.
  assert.equal(/Infinity|NaN/u.test(report([row([miss(30, 9, 80)])], 1, today, "").svg), false);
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
  assert.deepEqual(made("ready"), ["오늘 2개 중 1개 쟀어요 · 나머지 15:30쯤", "ok", "아직 안 잰 것: 접시&lt;b&gt; · 매일 아침 8시부터 약 10분에 하나씩 재요"]);
  assert.deepEqual(made("ready", list.slice(0, 1)).slice(0, 2), ["오늘 1개 모두 쟀어요", "ok"]);
  assert.deepEqual(made("ready", [{ ...list[1], late: true }]).slice(0, 2), ["1개가 늦어지고 있어요", "warn"]);
  assert.deepEqual(made("ready", [{ ...list[0], broken: true }]), ["수집 오류 1개", "error", "수집 오류: 컵 · 매일 아침 8시부터 약 10분에 하나씩 재요"]);
  const start = Date.parse("2026-12-29T08:00:00+09:00");
  assert.deepEqual(made("ready", [list[1]], start - 1).slice(0, 2), ["아침 8시부터 재요", "ok"]);
  assert.deepEqual(made("ready", [list[1]], start).slice(0, 2), ["오늘 1개 중 0개 쟀어요", "ok"]);
  assert.equal(made("stopped")[1], "error");
  assert.match(made("stopped")[2], /다시 켜면 아침 8시부터/u);
  // 재는 키워드가 없으면 '매일 … 재요'라고 하지 않는다
  assert.deepEqual(made("ready", [list[2]]), ["재는 키워드 없음", "ok", "재는 키워드가 없어요"]);
});
test("남은 시간은 지금과 다음 수집 시각 중 늦은 쪽부터 세고 한국 시각으로 10분 단위 올림한다", () => {
  const at = (time) => `2026-12-29T${time}+09:00`;
  const measured = (time) => ({ status: "active", lastCheckedAt: at(time) });
  const pending = { status: "active", lastCheckedAt: null };
  const status = (list, time, state = "ready") => board.statusOf(list, state, (one) => one.broken, (one) => one.late, Date.parse(at(time))).text;
  const list = [measured("11:49:51"), ...Array(22).fill(measured("11:00:00")), ...Array(14).fill(pending), { ...measured("11:50:00"), status: "paused" }, { ...pending, status: "completed" }];
  assert.equal(status(list, "11:50:00"), "오늘 37개 중 23개 쟀어요 · 나머지 14:10쯤");
  assert.equal(status(list, "12:00:01"), "오늘 37개 중 23개 쟀어요 · 나머지 14:20쯤");
  assert.equal(status([measured("23:30:00"), pending], "23:30:00"), "오늘 2개 중 1개 쟀어요 · 나머지 23:40쯤");
  for (const time of ["23:30:01", "23:55:00"]) assert.equal(status([measured(time), pending], time), "오늘 2개 중 1개 쟀어요");
  for (const state of ["stopped", "stalled", "verification", "cooldown"]) assert.doesNotMatch(status(list, "11:50:00", state), /나머지/u);
  assert.equal(status([list[0], { ...pending, broken: true }], "11:50:00"), "수집 오류 1개");
  assert.equal(status([list[0], { ...pending, late: true }], "11:50:00"), "1개가 늦어지고 있어요");
  // 남은 것의 다음 차례를 알면 그보다 이르게 말하지 않는다. 내일로 미뤄진 것이 있으면 말하지 않는다.
  const next = (time, day = "2026-12-29") => ({ ...pending, nextCheckAt: `${day}T${time}+09:00` });
  assert.equal(status([measured("09:50:00"), next("12:00:00")], "10:00:00"), "오늘 2개 중 1개 쟀어요 · 나머지 12:00쯤");
  assert.equal(status([measured("09:50:00"), next("08:00:00"), next("08:00:00")], "10:00:00"), "오늘 3개 중 1개 쟀어요 · 나머지 10:10쯤");
  assert.equal(status([measured("09:50:00"), next("08:00:00", "2026-12-30")], "10:00:00"), "오늘 2개 중 1개 쟀어요");
  // 차례를 아는 것과 모르는 것이 섞여도 아는 차례는 지킨다. 차례순으로 10분씩 이어 센다.
  assert.equal(status([measured("09:50:00"), pending, next("12:00:00")], "10:00:00"), "오늘 3개 중 1개 쟀어요 · 나머지 12:00쯤");
  assert.equal(status([measured("09:50:00"), pending, next("08:00:00", "2026-12-30")], "10:00:00"), "오늘 3개 중 1개 쟀어요");
  assert.equal(status([measured("09:50:00"), next("08:00:00"), next("23:35:00"), next("23:35:00")], "10:00:00"), "오늘 4개 중 1개 쟀어요");
  assert.equal(status([measured("09:50:00"), next("08:00:00"), next("13:05:00"), next("13:05:00")], "10:00:00"), "오늘 4개 중 1개 쟀어요 · 나머지 13:20쯤");
  // 어제부터 밀린 차례는 지금 바로인 것으로 센다
  assert.equal(status([measured("09:50:00"), next("23:59:00", "2026-12-28")], "10:00:00"), "오늘 2개 중 1개 쟀어요 · 나머지 10:00쯤");
  // 닫힌 뒤(23:40) · 여는 시각(아침 8시) 전 · 기록 시각이 지금보다 늦은 경우에는 말하지 않는다
  assert.equal(status([measured("23:20:00"), pending], "23:40:00"), "오늘 2개 중 1개 쟀어요");
  assert.equal(status([measured("07:30:00"), pending], "07:40:00"), "오늘 2개 중 1개 쟀어요");
  assert.equal(status([measured("15:00:00"), pending], "10:00:00"), "오늘 2개 중 1개 쟀어요");
});
test("보내는 그림: 아직 못 잰 것은 빼고 이름만 적으며, 순위 밖 표시의 뜻을 아래에 적는다", () => {
  const rows = [row([shot(0, 9, 5), shot(1, 9, 8)], { id: "a", keyword: "컵" }), row([miss(0, 9, 80), miss(1, 9, 80)], { id: "b", keyword: "접시" }), row([], { id: "c", keyword: "새 것" })];
  const made = report(rows, 1, today, "");
  assert.equal(made.count, 2);
  assert.equal(made.tally, "키워드 2개 · 첫 쪽(40위) 안 1개(하루 전 1개) · 오른 것 1 · 떨어진 것 0 · 순위 밖 1");
  assert.ok(made.svg.includes("아직 순위가 없어 뺀 키워드: 새 것"));
  assert.equal(/○|빈 곳/u.test(made.svg), false, "흐름 그림이 없으면 동그라미의 뜻을 적지 않는다");
  const month = [5, 6, 7, 8, 9, 10, 11].map((back) => shot(back, 9, 20)); // 이레 넘게 보여 흐름 그림을 그리는 줄
  // 고르지 않은 키워드 이름은 받는 사람에게 보이지 않는다.
  const picked = report(rows.slice(1, 2), 1, today, "");
  assert.equal(/컵|새 것/u.test(picked.svg.replace(/예시 컵/gu, "")), false);
  assert.ok(picked.svg.includes(">키워드 1개</text>"));
  assert.doesNotMatch(picked.svg, /가운데/u, "모두 몇 개 가운데 고른 것인지는 받는 사람에게 보이지 않는다");
  const gone = report([row([miss(0, 9, 80), shot(1, 9, 20), shot(3, 9, 21), ...month], { id: "a" }), rows[1]], 1, today, "");
  assert.match(gone.tally, /떨어진 것 1 · 순위 밖 1$/u);
  assert.ok(gone.svg.includes(">80위 밖 = 80위까지 봤는데 없음 · ○ = 순위 밖인 날</text>") && gone.svg.includes(">빈 곳 = 재지 않은 날</text>"));
  const plain = report(rows.slice(0, 1), 1, today, "");
  assert.equal(/○|뺀 키워드/u.test(plain.svg), false);
  // 고른 것이 모두 재는 중이면 빈 그림 대신 그대로 그린다.
  assert.equal(report(rows.slice(2), 1, today, "").count, 1);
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
test("[300위까지 보기]는 관리자 화면에만 있고, 줄마다 떠 있는 갱신 단추는 없다", (t) => {
  assert.ok(source.includes("env.canAsk && !row.paused"));
  assert.equal(/rb-quick/.test(source), false);
  // 페이지가 빠진 작업본은 제공된 뼈대와 권한 전달 경로, 두 권한의 실제 출력까지 확인한다.
  if (!readdirSync(new URL("../", import.meta.url)).includes("src")) {
    t.diagnostic("격리 작업본에서 ref 뼈대와 canAsk 참·거짓의 출력 확인. 두 페이지의 실제 권한 값은 확인 대상에 없음.");
    assert.doesNotMatch(readFileSync(new URL("../ref/card-skeleton.html", import.meta.url), "utf8"), /data-rank-refresh-all/u);
    assert.match(readFileSync(new URL("../ref/page-env.js", import.meta.url), "utf8"), /canAsk: rankDeepCheckAvailable\(\)/u);
    for (const canAsk of [true, false]) {
      const ui = mountBoard([row([miss(0, 9, 80)]).tracker], { canAsk });
      assert.doesNotMatch(ui.node.innerHTML, /data-rank-refresh/u);
      assert.equal(ui.openFirst().includes("300위까지 보기"), canAsk);
    }
    return;
  }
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
  const made = report(rows, 1, today, "예시상사");
  assert.equal(/<img|<b>/.test(made.svg), false);
  assert.ok(made.svg.includes("컵&lt;b&gt;"));
  assert.ok(made.svg.includes("300위 밖"));
  assert.equal(made.width, 1080);
  assert.equal(made.title, "예시상사 쇼핑 순위 · 12.29 09:00");
  assert.equal(/undefined|NaN|null/.test(made.svg), false);
});

test("기록이 하나도 없어도 그림이 깨지지 않는다", () => {
  const rows = [row([])];
  assert.equal(/undefined|NaN|null|Infinity/.test(report(rows, 28, today, "").svg), false);
});

test("그리기만 하는 파일이다: 요청 · 네이버 주소가 없고, 저장하는 것은 보내는 이름 하나뿐이다", () => {
  assert.deepEqual(source.match(/localStorage\.\w+\([^)]*/g), ["localStorage.getItem(SENDER_KEY", "localStorage.setItem(SENDER_KEY, name"]);
  assert.equal(/\bfetch\s*\(|XMLHttpRequest|sendBeacon|WebSocket|sessionStorage|document\.cookie|shopping\.naver|https?:\/\/(?!www\.w3\.org)/.test(source), false);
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
  assert.match(rankCell(made, today), />12\.28 순위 · 오늘 못 잼</u);
  assert.match(flowCell(made, today, {}, false), /rb-plot/u);
  const option = row([{ ...shot(0, 9, 5), item: { title: "예시 컵", productId: "1", matchBasis: "group_option" } }], {}, { failed: () => true });
  assert.match(rankCell(option, today), /옵션/u, "실패해도 옵션 표시는 남는다");
  const older = row([{ ...shot(1, 9, 5), item: { title: "예시 컵", productId: "1", matchBasis: "group_option" } }]);
  assert.match(rankCell(older, today), /12\.28 순위<\/small><small[^>]*>옵션/u, "어제 잰 옵션 순위도 날짜와 함께 옵션이라고 적는다");
  assert.match(rankCell(made, today), /is-fail" title="마지막 확인이 실패했어요\. 12\.28 순위예요"/u);
  assert.doesNotMatch(rankCell(made, today, { idle: true, newest: 1 }), /is-fail/u, "모두 멈춘 동안에는 줄마다 실패라고 하지 않는다");
  assert.match(rankCell(made, today, { idle: true, newest: 1 }), /is-same[^>]*>12\.28 순위</u);
  assert.match(rankCell(row([miss(1, 9, 80)]), today), />12\.28 순위</u);
  assert.doesNotMatch(rankCell(row([shot(0, 9, 12)]), today), /rb-asof/u);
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
  assert.equal(report([made], 1, today, "").svg.includes("123456789"), false);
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
  assert.doesNotMatch(stopped.panel + stalled.panel, /매일 (아침|새벽)/u);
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

// 페이지 역할만 흉내 낸다. 선택을 소유하는 쪽은 페이지이고 목록은 change 신호를 보낸다.
function mountBoard(trackers, overrides = {}, globals = {}) {
  const scope = vm.createContext({ Event, ...globals });
  vm.runInContext(source, scope);
  const api = scope.MiRankBoard;
  const listeners = {};
  const classes = new Set();
  const classList = { toggle(name, on) { if (on) classes.add(name); else classes.delete(name); } };
  const status = { classList };
  const result = {};
  const inserted = [];
  const save = { dataset: {}, lastChild: { nodeType: 3, remove() { save.lastChild = null; } }, insertAdjacentHTML(where, html) { inserted.push([where, html]); }, setAttribute(name, value) { this[name] = value; } };
  const ownerDocument = {
    body: {},
    addEventListener(type, fn) { this[type] = fn; },
    removeEventListener(type, fn) { if (this[type] === fn) delete this[type]; }
  };
  const card = {
    dataset: {}, classList, ownerDocument,
    querySelector: (key) => ({ "[data-rb-save]": save, "[data-rank-status]": status, "[data-rb-pick-result]": result })[key] || null,
    querySelectorAll: () => [], getAttribute: () => null,
    addEventListener(type, fn) { listeners[type] = fn; }
  };
  const node = { closest: () => card, querySelectorAll: () => [] };
  const saved = [];
  const page = env({
    now: () => NOW, mode: "all", selected: new Set(), collapsed: new Set(), bulkBar: "",
    groupName: (t) => t.group || "", groupLabel: (name) => name || "기본 그룹", isDefaultGroup: (name) => !name,
    matches: () => true, productId: () => "1", productUrl: () => "#상품", keywordUrl: () => "#키워드",
    volumeHtml: () => "", facts: () => [], notes: () => "", optionButtons: () => "",
    redraw: () => api.render(node, trackers, page), clearSelection: () => page.selected.clear(),
    save(list) { const made = api.reportOf(card, list, "예시상사"); if (made) saved.push({ ids: Array.from(list, (t) => t.id), made }); }, // 페이지도 null 이면 거기서 멈춘다
    ...overrides
  });
  const click = (attribute, extra = {}) => {
    const target = { closest: (selector) => selector.split(/,\s*/u).includes("[" + attribute + "]") ? target : null, ...extra };
    return listeners.click({ target, preventDefault() {} });
  };
  function openFirst() {
    const article = { getAttribute: () => trackers[0].id, classList, querySelector: () => null };
    let detail = "";
    const line = {
      closest: (selector) => selector === "[data-rb-line]" ? line : selector === "[data-rank-tracker-id]" ? article : null,
      querySelector: () => ({ setAttribute() {} }), insertAdjacentHTML(where, html) { detail = html; }
    };
    click("data-rb-line", line);
    return detail;
  }
  function choose(id) {
    const box = {
      checked: page.selected.has(id),
      dispatchEvent(event) {
        assert.equal(event.type, "change");
        assert.equal(event.bubbles, true);
        if (box.checked) page.selected.add(id); else page.selected.delete(id);
        page.redraw();
      }
    };
    click("data-rb-line", { querySelector: (key) => key === "[data-rank-select]" ? box : null });
  }
  page.redraw();
  return { api, node, card, page, saved, save, status, result, inserted, classes, click, openFirst, choose, listeners };
}

const tracked = (id, group = "", before = 14) => row([shot(0, 9, 11), shot(1, 9, before)], { id, keyword: "단어" + id, group }).tracker;

test("그룹 저장은 접혀 있어도 검색과 색 칸에 맞는 줄만 담고, 표시 이름은 한 번만 쓴다", () => {
  const name = '묶음"<&';
  const ui = mountBoard([tracked("a", name), tracked("b", name, 4), tracked("c", name), tracked("d")], {
    mode: "improved", collapsed: new Set([name]), matches: (t) => t.id !== "c",
    groupLabel: (key) => key ? "가게 " + key : "기본 그룹"
  });
  assert.match(ui.node.innerHTML, /data-rb-group-save="묶음&quot;&lt;&amp;" aria-label="가게 묶음&quot;&lt;&amp; 순위 그림 저장"/u);
  assert.doesNotMatch(ui.node.innerHTML, /data-rank-tracker-id="a"/u);
  const group = (key) => ui.click("data-rb-group-save", { getAttribute: () => key });
  group(name);
  assert.deepEqual(ui.saved[0].ids, ["a"]);
  assert.equal(ui.saved[0].made.title, "가게 " + name + " 쇼핑 순위 · 12.29 09:00");
  assert.match(ui.saved[0].made.svg, /가게 묶음&quot;&lt;&amp; 쇼핑 순위/u);
  group("");
  assert.deepEqual(ui.saved[1].ids, ["d"]);
  assert.match(ui.saved[1].made.title, /^예시상사 쇼핑 순위/u);
  ui.page.save = () => {}; // 페이지가 길이 제한으로 reportOf를 호출하지 않아도 제목이 남지 않는다.
  group(name);
  const next = ui.api.reportOf(ui.card, [tracked("d")], "다음");
  assert.match(next.title, /^다음 쇼핑 순위/u);
});

test("페이지의 저장 단추가 고르기를 열고, 저장은 위 띠 하나에서만 고른 키워드로 한다", () => {
  const ui = mountBoard([tracked("a"), tracked("b"), tracked("c")], { bulkBar: "그룹 옮기기" });
  ui.click("data-rb-save");
  assert.equal(ui.classes.has("is-picking"), true);
  assert.equal(ui.save["aria-pressed"], "true");
  assert.match(ui.node.innerHTML, /보낼 키워드를 <\/span>골라 주세요/u);
  // 아무것도 안 골랐을 때는 펼쳐진 줄 모두를 저장 · 복사한다. 단추 이름이 그것을 말한다.
  assert.match(ui.node.innerHTML, /data-rb-pick-copy>모두 복사</u);
  assert.match(ui.node.innerHTML, /data-rb-pick-save>모두 저장</u);
  assert.doesNotMatch(ui.node.innerHTML, /data-rb-pick-all/u, "아무것도 안 골랐을 때는 '모두 고르기'까지 늘어놓지 않는다");
  assert.match(ui.node.innerHTML, /data-rank-group-select/u);
  assert.doesNotMatch(ui.node.innerHTML, /그룹 옮기기|data-rank-drag|data-rb-open|<a href/u);
  // 고르는 중에는 그룹 줄의 저장 · 복사와 '전체 선택' 글자가 없다(같은 이름의 단추가 둘이면 무엇이 나가는지 모른다).
  assert.doesNotMatch(ui.node.innerHTML, /data-rb-group-save|data-rb-group-copy|전체 선택/u);
  ui.click("data-rb-pick-save");
  assert.deepEqual(ui.saved.pop().ids, ["a", "b", "c"]);
  // 라벨과 체크 칸을 직접 누른 때는 페이지에 같은 change가 두 번 전해져선 안 된다.
  for (const part of [".rb-check", "[data-rank-select]"]) {
    const target = { closest: (s) => s === "[data-rb-line]" || s.split(/,\s*/u).includes(part) ? target : null };
    ui.listeners.click({ target, preventDefault: () => assert.fail("체크 칸의 기본 동작은 그대로 둔다") });
  }
  ui.choose("a");
  ui.choose("b");
  ui.choose("a");
  assert.match(ui.node.innerHTML, /1개<span class="rb-wide"> 골랐어요/u);
  assert.match(ui.node.innerHTML, /data-rb-pick-save>그림 저장</u);
  assert.match(ui.node.innerHTML, /data-rank-select value="b" checked/u);
  ui.page.matches = (t) => t.id !== "b";
  ui.page.redraw();
  ui.click("data-rb-pick-save");
  assert.deepEqual(ui.saved.map((one) => one.ids), [["b"]]);
  ui.click("data-rb-pick-done");
  assert.equal(ui.page.selected.size, 0);
  assert.equal(ui.classes.has("is-picking"), false);
  assert.equal(ui.save["aria-pressed"], "false");
  assert.equal(ui.inserted.length, 1);
  assert.equal(ui.save.lastChild, null, "페이지에 적혀 있던 '이미지 저장' 글자는 바꾼다");
  assert.match(ui.inserted[0][1], /골라서 그림 저장/u);
});

test("한 그룹에서만 고르면 그 그룹 이름이, 섞어 고르면 광고주 이름이 그림 제목이 된다", () => {
  const ui = mountBoard([tracked("a", "가"), tracked("b", "가"), tracked("c", "나"), tracked("d")]);
  const titled = (...ids) => {
    ui.click("data-rb-save");
    ids.forEach(ui.choose);
    ui.click("data-rb-pick-save");
    ui.click("data-rb-pick-done");
    return ui.saved.at(-1).made.title.split(" 쇼핑 순위")[0];
  };
  assert.deepEqual([titled("a", "b"), titled("a", "c"), titled("d"), titled("c")], ["가", "예시상사", "예시상사", "나"]);
});
test("오늘 재기 시작했는데 그룹에 아직 안 잰 줄이 있으면 그룹 줄에 몇 개인지 적는다", () => {
  const waiting = (id, group) => row([shot(1, 9, 5), shot(2, 9, 6)], { id, keyword: id, group }).tracker;
  const paused = { ...waiting("p", "나"), status: "paused" };
  const ui = mountBoard([tracked("a", "가"), waiting("e", "가"), waiting("b", "나"), waiting("c", "나"), paused]);
  // 섞인 그룹은 줄마다 날짜를, 모두 같은 지난날 것인 그룹은 그룹 줄에 한 번만 적는다.
  assert.equal(ui.node.innerHTML.split("오늘 아직 1개").length - 1, 1);
  assert.equal(ui.node.innerHTML.split(">12.28 순위<").length - 1, 1);
  assert.equal(ui.node.innerHTML.split("모두 12.28 순위 · 오늘은 아직").length - 1, 1);
  assert.match(ui.node.innerHTML, /class="rb-asof">멈춤</u);
  assert.ok(ui.api.reportOf(ui.card, [waiting("b", "나"), paused], "").svg.includes(">멈춤</text>"), "멈춘 줄은 그림에도 멈춤이라고 적는다");
  const before = mountBoard([waiting("b", "나"), waiting("c", "나")]);
  assert.doesNotMatch(before.node.innerHTML, /오늘 아직/u, "오늘 하나도 안 쟀으면(새벽) 적지 않는다");
});

test("고르기와 편집은 서로 전환되고 Esc는 선택을 비우며 이미 펼쳤던 상세는 돌아온다", () => {
  const ui = mountBoard([tracked("a"), tracked("b")]);
  ui.openFirst();
  ui.click("data-rb-save");
  assert.doesNotMatch(ui.node.innerHTML, /class="rb-detail"/u);
  ui.choose("b");
  ui.click("data-rb-edit");
  assert.equal(ui.classes.has("is-picking"), false);
  assert.equal(ui.classes.has("is-editing"), true);
  assert.match(ui.node.innerHTML, /data-rank-drag/u);
  assert.match(ui.node.innerHTML, /class="rb-detail"/u);
  assert.equal(ui.page.selected.size, 0);
  // 편집에서 고른 것은 그림 고르기로 그대로 이어진다.
  ui.page.selected.add("a");
  ui.click("data-rb-save");
  assert.equal(ui.classes.has("is-editing"), false);
  assert.match(ui.node.innerHTML, /1개<span class="rb-wide"> 골랐어요/u);
  ui.click("data-rb-pick-save");
  assert.deepEqual(ui.saved[0].ids, ["a"]);
  ui.listeners.keydown({ key: "Escape", isComposing: true });
  assert.equal(ui.page.selected.size, 1);
  ui.listeners.keydown({ key: "Escape" });
  assert.equal(ui.page.selected.size, 0);
  assert.equal(ui.classes.has("is-picking"), false);
  ui.click("data-rb-save");
  ui.choose("b");
  ui.card.ownerDocument.keydown({ key: "Escape", target: ui.card.ownerDocument.body });
  assert.equal(ui.page.selected.size, 0);
  assert.equal(ui.card.ownerDocument.keydown, undefined);
});

// 브라우저·실제 클립보드에 접근하지 않고 클릭과 비동기 변환 순서, 실패 시 위임을 확인한다.
function clipboardStub(fail) {
  const trace = { revoked: [] };
  const globals = {
    Blob, setTimeout, clearTimeout,
    URL: {
      createObjectURL(blob) { trace.svg = blob; return "blob:그림"; },
      revokeObjectURL(url) { trace.revoked.push(url); }
    },
    Image: class {
      set src(url) {
        trace.url = url;
        queueMicrotask(() => fail === "image" ? this.onerror(new Error("decode")) : this.onload());
      }
    },
    document: {
      createElement(tag) {
        assert.equal(tag, "canvas");
        return {
          getContext() {
            if (!this.width) return null; // 글자 폭은 Node 시험용 계산 사용
            return { drawImage(image, x, y, w, h) { trace.drawn = [x, y, w, h]; } };
          },
          toBlob(callback, type) {
            trace.canvas = [this.width, this.height];
            callback(fail === "png" ? null : new Blob(["시험"], { type }));
          }
        };
      }
    },
    ClipboardItem: class { constructor(parts) { this.parts = parts; } },
    navigator: { clipboard: {
      async write([item]) {
        trace.pending = item.parts["image/png"];
        if (fail === "denied") throw new Error("permission");
        trace.result = await trace.pending;
      }
    } }
  };
  return { trace, globals };
}

test("그림 복사는 클릭 직후 PNG Promise를 넘기고 고른 줄만 담아 2배 크기로 그린다", async () => {
  const { trace, globals } = clipboardStub();
  const ui = mountBoard([tracked("a"), tracked("b")], {}, globals);
  ui.click("data-rb-save");
  ui.choose("b");
  const copied = ui.click("data-rb-pick-copy");
  assert.equal(typeof trace.pending.then, "function");
  assert.equal(trace.drawn, undefined, "그리기 전부터 쓰기를 시작해야 한다");
  await copied;
  assert.equal(trace.result.type, "image/png");
  assert.equal(trace.url, "blob:그림");
  assert.deepEqual(trace.revoked, [trace.url]);
  assert.match(trace.svg.type, /^image\/svg\+xml/u);
  const svg = await trace.svg.text();
  assert.match(svg, /단어b/u);
  assert.match(svg, />예시상사 쇼핑 순위</u, "복사한 그림에도 저장한 그림과 같은 광고주 이름이 있다");
  assert.doesNotMatch(svg, /단어a/u);
  const height = Number(svg.match(/<svg [^>]*height="(\d+)"/u)[1]);
  assert.deepEqual(trace.canvas, [2160, height * 2]);
  assert.deepEqual(trace.drawn, [0, 0, ...trace.canvas]);
  assert.equal(ui.status.textContent, "그림을 복사했어요. 카카오톡에 붙여 넣으세요");
  assert.equal(ui.result.textContent, ui.status.textContent);
  assert.equal(ui.saved.length, 0);
});

test("복사를 지원하지 않거나 권한·이미지·PNG 처리 오류가 나면 고른 것만 한 번 파일로 저장한다", async () => {
  for (const cause of ["unsupported", "denied", "image", "png"]) {
    const { trace, globals } = clipboardStub(cause);
    if (cause === "unsupported") delete globals.navigator;
    const ui = mountBoard([tracked("a"), tracked("b")], {}, globals);
    ui.click("data-rb-save");
    ui.choose("a");
    await ui.click("data-rb-pick-copy");
    assert.deepEqual(ui.saved.map((one) => one.ids), [["a"]], cause);
    assert.equal(ui.status.textContent, "복사하지 못해 파일로 저장해요");
    ui.status.textContent = "1개 키워드를 그림으로 저장했습니다.";
    assert.equal(ui.result.textContent, "복사하지 못해 파일로 저장해요");
    if (trace.pending) await Promise.allSettled([trace.pending]);
    assert.deepEqual(trace.revoked, cause === "unsupported" ? [] : ["blob:그림"]);
  }
});

test("이름을 바꿔 이어서 복사한 것이 모두 막히면, 누른 순간의 그림을 하나씩 파일로 남긴다", async () => {
  const { globals } = clipboardStub("denied");
  let name = "첫 이름";
  const ui = mountBoard([tracked("a")], {}, { ...globals, localStorage: { getItem: () => name, setItem() {} } });
  ui.click("data-rb-save");
  ui.choose("a");
  const first = ui.click("data-rb-pick-copy");
  name = "다음 이름";
  await Promise.all([first, ui.click("data-rb-pick-copy")]);
  assert.deepEqual(ui.saved.map((one) => one.made.svg.match(/(첫|다음) 이름/u)[0]), ["첫 이름", "다음 이름"]);
});

test("그림 복사는 60개까지 허용하고 61개부터는 복사와 파일 저장 모두 멈춘다", async () => {
  const trackers = Array.from({ length: 61 }, (_, i) => tracked(String(i)));
  const { trace, globals } = clipboardStub();
  const ui = mountBoard(trackers, {}, globals);
  ui.click("data-rb-save");
  ui.page.selected = new Set(trackers.map((one) => one.id));
  ui.page.redraw();
  await ui.click("data-rb-pick-copy");
  assert.equal(ui.status.textContent, "한 그림에 60개까지 담을 수 있습니다. 골라서 나눠 저장해 주세요.");
  assert.equal(trace.pending, undefined);
  ui.choose("60");
  await ui.click("data-rb-pick-copy");
  assert.equal(trace.result.type, "image/png");
  assert.equal(ui.saved.length, 0);
});

test("복사가 끝나기 전에 또 누르면 한 번만 하고, 기다리는 사이 화면이 바뀌면 다른 그림을 저장하지 않는다", async () => {
  const { trace, globals } = clipboardStub();
  let writes = 0;
  let refuse;
  globals.navigator = { clipboard: { write([item]) { writes += 1; trace.pending = item.parts["image/png"]; return new Promise((_, reject) => { refuse = reject; }); } } };
  const ui = mountBoard([tracked("a"), tracked("b")], {}, globals);
  ui.click("data-rb-save");
  ui.choose("a");
  const first = ui.click("data-rb-pick-copy");
  ui.click("data-rb-pick-copy");
  assert.equal(writes, 1);
  ui.page.redraw(); // 새 순위가 들어와 목록을 다시 그렸다
  refuse(new Error("permission"));
  await first;
  assert.equal(ui.saved.length, 0);
  assert.equal(ui.status.textContent, "화면이 바뀌어 복사하지 못했어요. 다시 눌러 주세요");
  const again = ui.click("data-rb-pick-copy"); // 끝난 뒤에는 다시 된다
  refuse(new Error("permission"));
  await again;
  assert.equal(writes, 2);
  assert.deepEqual(ui.saved.map((one) => one.ids), [["a"]]);
});

test("복사하는 사이 다른 것을 골라 또 누르면, 앞의 것이 끝난 뒤 나중에 고른 그림이 클립보드에 남는다", async () => {
  const { trace, globals } = clipboardStub();
  const wrote = [];
  const gates = [];
  globals.navigator = { clipboard: { async write([item]) { await item.parts["image/png"]; wrote.push(await trace.svg.text()); await new Promise((resolve) => gates.push(resolve)); } } };
  const ui = mountBoard([tracked("a"), tracked("b")], {}, globals);
  const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
  ui.click("data-rb-save");
  ui.choose("a");
  const first = ui.click("data-rb-pick-copy");
  await tick();
  ui.choose("a");
  ui.choose("b");
  const second = ui.click("data-rb-pick-copy");
  await tick();
  ui.click("data-rb-period", { dataset: { rbPeriod: "7" } }); // 기다리는 사이 비교할 날을 바꿔도 누른 때의 그림이 나간다
  assert.equal(wrote.length, 1, "앞의 것이 끝나기 전에는 쓰지 않는다");
  gates.shift()();
  await first;
  assert.equal(ui.status.textContent, "조금 전에 고른 1개를 복사했어요");
  await tick();
  gates.shift()();
  await second;
  assert.equal(ui.status.textContent, "조금 전에 고른 1개를 복사했어요");
  assert.equal(ui.saved.length, 0);
  assert.ok(wrote.every((svg) => svg.includes(">하루 전보다</text>") && svg.includes(">예시상사 쇼핑 순위</text>")));
  assert.deepEqual(wrote.map((svg) => [/단어a/u.test(svg), /단어b/u.test(svg)]), [[true, false], [false, true]]);
});

test("주간 견줌에서 모두 같은 앞날과 견준 그림: 그때 없던 줄은 '그때엔 안 잼'이라 적고 세지 않는다", () => {
  const made = report([row([shot(0, 9, 12), shot(9, 9, 20)]), row([shot(0, 9, 5)], { id: "b" })], 7, today, "");
  assert.ok(made.svg.includes(">12.20보다</text>") && made.svg.includes(">그때엔 안 잼</text>"));
  assert.doesNotMatch(made.svg, /1주 전/u);
  assert.equal(made.counts.find((one) => one.key === "up").value, 1);
});

test("아직 한 번도 못 잰 그룹에는 날짜를 적지 않고, 접힌 그룹은 고를 수 없다", () => {
  const fresh = (id) => row([], { id, keyword: id, group: "새" }).tracker;
  const ui = mountBoard([tracked("a", "가"), fresh("n"), fresh("m")], { collapsed: new Set(["가"]) });
  assert.match(ui.node.innerHTML, /오늘 아직 2개/u);
  assert.doesNotMatch(ui.node.innerHTML, /모두 \d/u);
  ui.click("data-rb-save");
  assert.match(ui.node.innerHTML, /data-rank-group-select="가"[^>]* disabled/u);
  assert.doesNotMatch(ui.node.innerHTML, /data-rank-group-select="새"[^>]* disabled/u);
});

test("숫자 없는 오르내림도 센 것은 색을 채우고, 다른 날과 견준 것은 테두리만 둔다", () => {
  const filled = (svg) => [svg.split('fill="#eaf6f1"').length - 1, svg.split('fill="#fceeee"').length - 1];
  const out = report([row([miss(0, 9, 80), shot(1, 9, 75)]), row([shot(0, 9, 12), miss(1, 9, 80)], { id: "b" })], 1, today, "");
  assert.deepEqual([out.counts.find((one) => one.key === "up").value, out.counts.find((one) => one.key === "down").value, ...filled(out.svg)], [1, 1, 1, 1]);
  const mixed = report([row([miss(0, 9, 80), shot(4, 9, 75)]), row([shot(0, 9, 10), shot(4, 9, 10)], { id: "b" }), row([shot(0, 9, 7), shot(1, 9, 7)], { id: "c" })], 1, today, "");
  assert.deepEqual(filled(mixed.svg), [0, 0]);
  assert.equal(mixed.svg.split('stroke="#c3ccda"').length - 1, 2);
  assert.match(mixed.svg, /회색 테두리 = 적힌 날과 비교/u);
});

test("멈춘 키워드의 오르내림은 줄에만 회색으로 보이고 화면 · 그림 어디서도 세지 않는다", () => {
  const paused = row([shot(0, 9, 5), shot(1, 9, 9)], { id: "p", status: "paused" });
  const rows = [paused, row([shot(0, 9, 12), shot(1, 9, 15)], { id: "a" })];
  const made = compare(paused, 1);
  assert.deepEqual([made.kind, made.text, made.delta, made.since.kind, made.since.delta], ["paused", "▲ 4", null, "up", 4]);
  for (const mode of ["improved", "dropped", "attention"]) assert.equal(wants(paused, mode, 1), false);
  assert.equal(wants(paused, "all", 1), true);
  assert.equal(summarize(rows, 1).inside, 1);
  assert.match(board.test.moveCell(paused, 1, today), /is-up is-aside" title="12\.28보다 ▲ 4" aria-label="12\.28보다 4칸 오름">▲ 4<\/b><small>12\.28 9위<\/small>/u);
  const sheet = report(rows, 1, today, "");
  assert.equal(sheet.tally, "키워드 2개 · 첫 쪽(40위) 안 2개 · 오른 것 1 · 떨어진 것 0 · 멈춤 1");
  assert.equal(sheet.svg.split('fill="#eaf6f1"').length - 1, 1);
  assert.match(sheet.svg, />멈춤</u);
  // 견줄 기록이 없어도 세지 않는다.
  for (const only of [row([shot(0, 9, 5)], { status: "paused" }), row([miss(0, 9, 80)], { status: "completed" })]) {
    assert.equal(compare(only, 1).kind, "paused");
    assert.deepEqual(plain(report([only], 1, today, "").counts.map((one) => one.value)), [0, 0, 1]);
    assert.match(board.test.moveCell(only, 1, today), /is-missing is-words"[^>]*>첫 기록</u);
  }
  // 그림 전체가 12.25 와 견준 것일 때, 멈춘 줄이 다른 날과 견준 것이면 그 날짜를 적는다.
  const mixed = report([row([shot(0, 9, 12), shot(4, 9, 20)], { id: "a" }), row([shot(0, 9, 5), shot(1, 9, 20), shot(4, 9, 2)], { id: "p", status: "paused" })], 1, today, "").svg;
  assert.ok(mixed.includes(">12.25보다</text>") && mixed.includes(">12.28 20위</text>"));
  // 순위 밖에서 들어온 것이 가장 많이 오른 것이다.
  const jump = report([row([shot(0, 9, 3), miss(4, 9, 300)], { id: "in", keyword: "들어온 것" }), ...Array.from({ length: 5 }, (_, i) => row([shot(0, 9, 9), shot(4, 9, 10)], { id: `s${i}`, keyword: "한 칸" }))], 1, today, "").svg;
  assert.ok(jump.includes(">300위 밖 → 3위</text>"));
});

test("여러 그룹을 담은 그림은 그룹마다 이름 줄이 있고, 한 그룹이거나 섞여 있으면 없다", () => {
  const ui = mountBoard([tracked("a", "가"), tracked("b", "가"), tracked("c", "나"), tracked("d")], { groupLabel: (name) => name ? name + " 가게" : "기본 그룹" });
  const heads = (made) => [...made.svg.matchAll(/<circle cx="45"[^>]*\/><text[^>]*>([^<]*)</gu)].map((one) => one[1]);
  const all = ui.api.reportOf(ui.card, [tracked("a"), tracked("b"), tracked("c"), tracked("d")], "예시상사");
  assert.deepEqual(heads(all), ["가 가게", "나 가게", "그 밖의 상품"]);
  const one = ui.api.reportOf(ui.card, [tracked("a"), tracked("b")], "예시상사");
  assert.deepEqual(heads(one), []);
  assert.equal(all.height - one.height, 2 * 116 + 3 * 54);
  // 그룹 전체가 같은 지난날 것이면 날짜는 그룹 이름 줄에 한 번만 적는다.
  const late = (id, group) => row([shot(1, 9, 5), shot(2, 9, 6)], { id, keyword: id, group }).tracker;
  const mixed = mountBoard([tracked("a", "가"), late("b", "나"), late("c", "나")]);
  const sheet = mixed.api.reportOf(mixed.card, [tracked("a"), late("b"), late("c")], "").svg;
  assert.equal(sheet.split(">모두 12.28 순위</text>").length - 1, 1);
  assert.equal(sheet.includes(">12.28 순위</text>"), false);
  // 뒤쪽만 다른 긴 그룹 이름도 날짜가 있든 없든 끝까지 보여 서로 구별된다.
  const long = ["저자극 아기물티슈 프리미엄라인 본품", "저자극 아기물티슈 프리미엄라인 리필"];
  const pair = mountBoard([tracked("a", long[0]), late("b", long[1]), late("c", long[1])]);
  const drawn = pair.api.reportOf(pair.card, [tracked("a"), late("b"), late("c")], "").svg;
  for (const name of long) assert.ok(drawn.includes(`>${name}</text>`), name);
});

test("그룹 줄의 그림 복사는 그 그룹만 그 이름으로 복사하고, 누른 단추에 결과를 잠깐 적는다", async () => {
  const { trace, globals } = clipboardStub();
  const waits = [];
  const ui = mountBoard([tracked("a", "가"), tracked("b", "나")], {}, { ...globals, setTimeout: (fn, ms) => { if (ms === 2400) waits.push(fn); else return setTimeout(fn, ms); } });
  const words = { childNodes: ["그림 ", "복사"], textContent: "그림 복사", replaceChildren(...nodes) { this.textContent = nodes.join(""); } };
  const marks = new Set();
  const button = { getAttribute: () => "나", querySelector: () => words, classList: { add: (name) => marks.add(name), remove: (...names) => names.forEach((name) => marks.delete(name)) } };
  for (let i = 0; i < 2; i += 1) { // 이어서 두 번 눌러도 이름이 결과 글로 굳지 않는다
    ui.click("data-rb-group-copy", { closest: (selector) => selector === "[data-rb-group-copy]" ? button : null });
    await trace.pending;
    await new Promise((resolve) => setTimeout(resolve, 5));
    words.childNodes = [words.textContent];
  }
  const svg = await trace.svg.text();
  assert.match(svg, /나 쇼핑 순위/u);
  assert.match(svg, /단어b/u);
  assert.doesNotMatch(svg, /단어a/u);
  assert.deepEqual([words.textContent, [...marks]], ["복사했어요", ["is-done"]]);
  waits.forEach((fn) => fn());
  assert.deepEqual([words.textContent, marks.size], ["그림 복사", 0]);
  assert.equal(ui.saved.length, 0);
});

test("긴 그룹 이름은 보내는 그림의 제목 칸에서만 말줄임한다", () => {
  const name = "긴 그룹 ".repeat(18);
  const ui = mountBoard([tracked("a", name)]);
  ui.click("data-rb-group-save", { getAttribute: () => name });
  const { title, svg } = ui.saved[0].made;
  assert.ok(title.startsWith(name));
  assert.match(svg, /<text x="28" y="55" [^>]+>긴 그룹 [^<]+… 쇼핑 순위<\/text>/u);
});

test("휴대폰의 요약과 네 단추는 서로 다른 격자 칸에 있고 고르기 막대는 표 바깥에 붙는다", () => {
  const css = readFileSync(new URL("../public/mi-rank-board.css", import.meta.url), "utf8");
  const mobile = css.split("@media (max-width:735px)")[1];
  assert.match(mobile, /\.rb-overview \{ grid-column:1\/-1; grid-row:1/u);
  const cells = [...mobile.matchAll(/\.rb-bar \[data-rb-([^\]]+)\] \{ grid-column:(\d+); grid-row:2/gu)];
  assert.deepEqual(cells.map(([, key, column]) => [key, column]), [
    ["tools=find", "1"], ["save", "2"], ["tools=more", "3"], ["add", "4"]
  ]);
  assert.match(css, /\.rb-pick-bar \{ position:sticky; top:0/u);
  const ui = mountBoard([tracked("a")]);
  ui.click("data-rb-save");
  assert.match(ui.node.innerHTML, /^<div class="rb-pick-bar">[\s\S]+?<\/div><div class="rb-table">/u);
});

test("보내는 그림의 칸을 모두 더하면 적힌 키워드 수와 같다", () => {
  let seed = 7;
  const next = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  for (let round = 0; round < 400; round += 1) {
    const rows = Array.from({ length: 1 + next(12) }, (_, i) => row(Array.from({ length: next(6) }, () => (next(4) ? shot(next(12), 9, 1 + next(90)) : miss(next(12), 9, next(2) ? 80 : 200))), { id: `r${i}`, status: next(6) ? "active" : "paused" }));
    for (const period of [1, 7]) {
      const made = report(rows, period, today, "");
      if (!made.counts.length) continue; // 모두 오래된 기록이면 칸이 없다
      assert.equal(made.counts.reduce((sum, one) => sum + one.value, 0), made.count, made.tally);
      assert.ok(made.tally.startsWith(`키워드 ${made.count}개`));
    }
  }
});

test("그룹을 통째로 보낼 때 멈춘 키워드는 빼고, 직접 고르거나 멈춘 것뿐이면 담는다", () => {
  const off = { ...tracked("b", "가게"), status: "paused" };
  const ui = mountBoard([tracked("a", "가게"), off, { ...tracked("c", "쉼"), status: "paused" }]);
  ui.click("data-rb-group-save", { getAttribute: () => "가게" });
  assert.deepEqual(ui.saved[0].ids, ["a"]);
  ui.click("data-rb-group-save", { getAttribute: () => "쉼" });
  assert.deepEqual(ui.saved[1].ids, ["c"]);
  ui.click("data-rb-save");
  ui.click("data-rb-pick-save");
  assert.deepEqual(ui.saved[2].ids, ["a"]);
  ui.choose("b");
  ui.click("data-rb-pick-save");
  assert.deepEqual(ui.saved[3].ids, ["b"]);
});

test("보내는 이름: 처음에는 모먼트 인사이트, 바꾸면 그림에 그 이름만, 비우면 아무 이름도 없다", () => {
  const kept = new Map();
  const localStorage = { getItem: (key) => (kept.has(key) ? kept.get(key) : null), setItem: (key, value) => kept.set(key, value) };
  const sent = [];
  const ui = mountBoard([tracked("a", "가게")], {}, { localStorage, dispatchEvent: (event) => sent.push(event.type) });
  const save = () => { ui.click("data-rb-group-save", { getAttribute: () => "가게" }); return ui.saved.at(-1).made.svg; };
  assert.match(save(), />모먼트 인사이트<\/text>/u);
  ui.click("data-rb-save");
  assert.match(ui.node.innerHTML, /그림에 넣는 이름 <b>모먼트 인사이트<\/b><u>바꾸기/u);
  const rename = (value) => {
    ui.click("data-rb-sender");
    assert.match(ui.node.innerHTML, /data-rb-sender-name/u);
    const find = ui.card.querySelector;
    ui.card.querySelector = (key) => (key === "[data-rb-sender-name]" ? { value } : find(key));
    ui.click("data-rb-sender-save");
    ui.card.querySelector = find;
  };
  rename("  예시   <대행사> ");
  assert.equal(kept.get("mi-share-name"), "예시 <대행사>");
  assert.ok(sent.includes("mi-share-name"));
  assert.match(save(), />예시 &lt;대행사&gt;<\/text>/u);
  assert.doesNotMatch(save(), /모먼트 인사이트/u);
  // 적다가 키워드를 고르거나 기간을 바꿔 다시 그려도 적던 글이 남고, 보내면 그 이름으로 나간다.
  ui.click("data-rb-sender");
  ui.listeners.input({ target: { matches: (key) => key === "[data-rb-sender-name]", value: "새 대행사" } });
  ui.choose("a");
  assert.match(ui.node.innerHTML, /data-rb-sender-name maxlength="30" value="새 대행사"/u);
  ui.click("data-rb-pick-save");
  assert.match(ui.saved.at(-1).made.svg, />새 대행사<\/text>/u);
  ui.choose("a");
  rename("");
  assert.match(ui.node.innerHTML, /그림에 넣는 이름 <b>없음<\/b>/u);
  assert.doesNotMatch(save(), /모먼트|예시 &lt;/u);
  assert.match(save(), />네이버 쇼핑 PC · 광고 뺀 순위<\/text>/u);
  // 이름 칸을 열어만 두고 보내면 그사이 다른 탭에서 바꾼 이름을 되돌리지 않는다.
  ui.click("data-rb-sender");
  kept.set("mi-share-name", "다른 탭");
  ui.click("data-rb-pick-save");
  assert.equal(kept.get("mi-share-name"), "다른 탭");
  assert.match(ui.saved.at(-1).made.svg, />다른 탭<\/text>/u);
  kept.set("mi-share-name", "A\u001FB");
  assert.match(save(), />A B<\/text>/u, "저장된 값이 이상해도 그림이 깨지지 않는다");
});
test("보내는 이름: 저장이 막힌 크롬에서도 적은 이름으로 보내고, 저장하지 못했다고 알린다", () => {
  const localStorage = { getItem: () => null, setItem() { throw new Error("blocked"); } };
  const ui = mountBoard([tracked("a", "가게")], {}, { localStorage, dispatchEvent() {} });
  ui.click("data-rb-save");
  ui.click("data-rb-sender");
  ui.listeners.input({ target: { matches: (key) => key === "[data-rb-sender-name]", value: "우리 대행사" } });
  ui.click("data-rb-pick-save");
  assert.match(ui.saved.at(-1).made.svg, />우리 대행사<\/text>/u);
  assert.equal(ui.api.senderOf(), "우리 대행사");
  ui.api.forget();
  assert.equal(ui.api.senderOf(), "모먼트 인사이트", "로그아웃하면 앞 사람이 적은 이름을 잊는다");
});
test("첫 쪽 하루 전 수는 멈춘 키워드가 섞이면 적지 않는다(그 줄의 하루 전은 셈에 없다)", () => {
  const now = row([shot(0, 9, 40), shot(1, 9, 41)], { id: "a", keyword: "가" });
  const rest = row([shot(0, 9, 44), shot(1, 9, 32)], { id: "b", keyword: "나", status: "paused" });
  assert.match(board.test.report([now], 1, today, "").svg, /하루 전 0개/u);
  assert.doesNotMatch(board.test.report([now, rest], 1, today, "").svg, /하루 전 \d+개/u);
});

test("상품 SEO 로 넘기는 순위는 이미 그린 목록 그대로: 상품번호마다, 오래된 날부터, 순위 밖과 안 잰 날을 가른다", () => {
  const ui = mountBoard([
    row([shot(0, 9, 5), miss(2, 9, 80)], { id: "a", keyword: "컵", productId: "1234567890" }).tracker,
    row([shot(1, 9, 7)], { id: "b", keyword: "잔", productId: "1234567890", status: "paused" }).tracker,
    row([shot(0, 9, 9)], { id: "c", keyword: "이상한 번호", productId: "abc" }).tracker,
    row([], { id: "d", keyword: "아직", productId: "2234567890" }).tracker,
  ]);
  const made = plain(ui.api.seriesOf());
  assert.equal(made.today, "2026-12-29");
  assert.deepEqual(made.products["2234567890"], [], "첫 순위를 기다리는 상품은 빈 목록으로(추적 중인 줄 알게)");
  assert.deepEqual(Object.keys(made.products), ["1234567890", "2234567890"]);
  const [cup, glass] = made.products["1234567890"];
  assert.deepEqual([cup.keyword, cup.paused, cup.values.length, cup.values.slice(-3)], ["컵", false, 30, ["out", null, 5]]);
  assert.deepEqual([glass.paused, glass.values.slice(-2)], [true, [7, null]]);
  assert.deepEqual(cup.depths.slice(-3), [80, 0, 0], "순위 밖인 날은 어디까지 봤는지도 넘긴다");
  ui.api.forget();
  assert.equal(ui.api.seriesOf(), null, "로그아웃하면 앞 사람의 순위를 넘기지 않는다");
  assert.equal(board.seriesOf(), null, "그린 목록이 없으면 넘길 것도 없다");
});
