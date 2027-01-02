/*!
 * 모먼트 인사이트 · 쇼핑 순위 목록 화면(N 30일) — 2026-12-30, 시안 13판
 *
 * 관리자(admin.html)와 광고주(client.html)가 함께 쓰는 목록과 공유 그림을 그린다.
 * - 목록 읽기 · 저장 · 순서 · 그룹 · 삭제 · 갱신은 하지 않는다. 페이지의 initRankTracking 이 카드 안의
 *   data-rank-* 단추를 받아 처리하므로, 여기서는 그 단추를 어디에 어떻게 놓을지만 정한다.
 * - 여기서만 쓰는 단추는 data-rb-* 로 적는다. 그림 복사는 여기서 하고 파일 저장은 페이지에 맡긴다.
 * - 네이버나 서버로 아무것도 보내지 않는다. 받은 30일 기록만으로 셈한다.
 */
(function (global) {
  "use strict";

  const DAY = 86400000;
  const KST = 9 * 3600000;
  // 수집이 시작하는 시각(서버 light-plan.mjs 의 LIGHT_MORNING_HOUR 와 같아야 한다)과 한 키워드에 걸리는 시간.
  const START_HOUR = 8;
  const GAP_MIN = 10;
  const LIMIT = 300;
  // 1.1.35 수집기가 보는 깊이. 이 가운데 하나까지 보고 못 찾았으면 그 깊이, 그보다 적게 나왔으면 검색 결과를 모두 본 것이다.
  const DEPTHS = [80, 200, LIMIT];
  const WHOLE = 100000;
  const PAGE = 40;
  const SPAN = 31;
  // 마지막 기록이 이보다 오래됐으면 '하루 전보다' 같은 견줌을 하지 않는다.
  const STALE = 3;
  // 전체에서 가장 늦은 기록이 이만큼 지났으면 위에 '○월 ○일까지의 기록'이라고 적는다.
  const LATE = 2;
  const OUT = "밖";
  const NONE = "–";
  const PERIODS = [[1, "하루 전"], [7, "1주 전"], [28, "4주 전"]];
  const WEEK = "일월화수목금토";
  const FILTERS = [["all", "전체", "blue"], ["improved", "오른 것", "green"], ["dropped", "떨어진 것", "red"], ["attention", "순위 밖", "orange"]];
  const SORTS = [["manual", "내가 정한 순서"], ["down", "많이 떨어진 순"], ["up", "많이 오른 순"], ["rank", "순위 높은 순"]];
  const KIND_OF = { improved: "up", dropped: "down", attention: "attention" };

  const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const rankWord = (n) => (n > 0 ? `${n}위` : NONE);
  // 못 찾은 날은 '어디까지 봤는지'만 말한다. 80위까지만 본 날을 300위 밖이라고 적지 않는다.
  // depth: 80 · 200 · 300 = 그 순위까지 봤다, WHOLE = 검색에 나온 상품을 모두 봤다(상품이 적은 검색어).
  const outWord = (depth) => (depth === WHOLE ? "검색에 없음" : `${depth || LIMIT}위 밖`);
  const outShort = (depth) => (depth === WHOLE ? "없음" : `${depth || LIMIT}밖`);
  const valueWord = (value, depth) => (value === OUT ? outWord(depth) : value === NONE ? "기록 없음" : `${value}위`);
  const dayNo = (ms) => Math.floor((ms + KST) / DAY);
  const clock = (ms) => { const at = new Date(ms + KST); return `${String(at.getUTCHours()).padStart(2, "0")}:${String(at.getUTCMinutes()).padStart(2, "0")}`; };
  function dayInfo(no) {
    const at = new Date(no * DAY);
    const dow = at.getUTCDay();
    const label = `${at.getUTCMonth() + 1}.${String(at.getUTCDate()).padStart(2, "0")}`;
    return { label, weekday: WEEK[dow], full: `${label} (${WEEK[dow]})`, tone: dow === 0 ? "sun" : dow === 6 ? "sat" : "" };
  }

  // ── 자료 ──
  // 오늘: 기기 시계가 조금 늦어 받은 기록이 '내일'이 되는 일이 없게, 가장 늦은 기록의 날과 견주어 늦은 쪽으로 잡는다. 6시간 넘게 앞선 기록은 잘못된 것이라 보지 않는다.
  const AHEAD = 6 * 3600000;
  function todayOf(trackers, now) {
    let today = dayNo(now);
    for (const tracker of trackers) for (const shot of tracker.snapshots || []) { const at = Date.parse(shot && shot.checkedAt); if (at <= now + AHEAD) today = Math.max(today, dayNo(at)); }
    return today;
  }
  // 한 추적의 30일 기록. values[i] = i일 전 그날 마지막 순위(수 · '밖' · '–'). base = 마지막으로 잰 날.
  function historyOf(tracker, today, now = Infinity) {
    const readings = Array.from({ length: SPAN }, () => []);
    for (const shot of tracker.snapshots || []) {
      const at = Date.parse(shot && shot.checkedAt);
      const back = Number.isFinite(at) && at <= now + AHEAD ? today - dayNo(at) : -1;
      if (back < 0 || back >= SPAN) continue;
      const rank = Number(shot.rank);
      // 어디까지 봤는지는 서버가 적어 준 것(checkedDepth)을 그대로 쓴다. 예전 기록에는 없어서 센 상품 수로 안다.
      const seen = shot.checkedCount == null ? null : Number(shot.checkedCount);
      if (!(rank > 0) && (shot.partial || (!shot.checkedDepth && !(seen > 0)))) continue; // 한 개도 못 봤거나 어디까지 봤는지 모르는 것은 잰 것으로 치지 않는다
      const checked = Number(shot.checkedDepth) || (shot.checkedDepth === "all" ? WHOLE : seen || LIMIT);
      readings[back].push({ at, rank: rank > 0 ? rank : OUT, depth: rank > 0 ? 0 : DEPTHS.includes(checked) ? checked : WHOLE, seen: seen || 0, option: Boolean(shot.item && shot.item.matchBasis === "group_option"), source: (shot.item && shot.item.trackingRankSource) || "" });
    }
    for (const list of readings) list.sort((a, b) => a.at - b.at);
    const values = readings.map((list) => (list.length ? list[list.length - 1].rank : NONE));
    const depths = readings.map((list) => (list.length ? list[list.length - 1].depth : 0));
    const seens = readings.map((list) => (list.length ? list[list.length - 1].seen : 0));
    return { readings, values, depths, seens, base: values.findIndex((value, i) => i < 30 && value !== NONE) };
  }
  // 상품명이 바뀐 것을 확인한 날. 같은 상품번호 · 같은 기준(상품/원부)으로 읽은 이름끼리만 견주고, 앞뒤 이름이 두 번 넘게 보였을 때만 말한다.
  function renamedOf(tracker, today, now = Infinity) {
    const shots = (tracker.snapshots || []).map((shot) => ({ at: Date.parse(shot && shot.checkedAt), item: (shot && shot.item) || {} }))
      .filter(({ at, item }) => Number.isFinite(at) && at <= now + AHEAD && item.title && item.productId).sort((a, b) => b.at - a.at);
    if (!shots.length) return null;
    const key = ({ item }) => `${item.productId}|${item.trackingRankSource || ""}`;
    const name = ({ item }) => String(item.title).replace(/\s+/g, " ").trim();
    const same = shots.filter((shot) => key(shot) === key(shots[0]));
    const turn = same.findIndex((shot) => name(shot) !== name(same[0]));
    if (turn < 2 || same.length < turn + 2 || name(same[turn]) !== name(same[turn + 1])) return null;
    const day = today - dayNo(same[turn - 1].at);
    return day >= 0 && day < SPAN - 1 ? { day, before: name(same[turn]), after: name(same[0]) } : null;
  }
  // 아직 한 번도 못 잰 줄에 적는 말. 수집을 멈춘 동안에는 '재는 중'이라고 하지 않는다.
  const waitWord = (env, paused) => (env.idle || env.resting || paused ? "아직 없음" : "재는 중");
  // 한 번도 못 찾은 상품은 이름을 모른다. 키워드를 한 번 더 적는 대신 상품번호를 적는다.
  function titleOf(tracker, env) {
    const title = env.title(tracker);
    const id = env.productId ? String(env.productId(tracker) || "") : "";
    const seen = tracker.productTitle || ((tracker.snapshots || []).find((shot) => shot && shot.item && shot.item.title) || { item: {} }).item.title;
    if (title !== tracker.keyword || seen) return { named: true, title: title !== tracker.keyword ? title : seen };
    return { named: false, title: /^\d+$/.test(id) ? `상품번호 ${id}` : title };
  }
  function rowOf(tracker, env, today, now) {
    const history = historyOf(tracker, today, now);
    return { tracker, today, id: String(tracker.id), keyword: String(tracker.keyword || ""), ...titleOf(tracker, env), mall: env.mall(tracker), group: env.groupName(tracker), failed: Boolean(env.failed(tracker)), paused: tracker.status === "paused" || tracker.status === "completed", wait: waitWord(env, tracker.status === "paused" || tracker.status === "completed"), renamed: renamedOf(tracker, today, now), ...history };
  }
  // 견줄 날에 기록이 없으면 더 오래된 가장 가까운 기록과 견준 것을 since 에 담는다: 그 줄의 칸에만 날짜와 함께 보인다.
  // 색 칸 · 정렬 · 요약 · 그림의 셈은 같은 날끼리만 센다(kind · delta · size · before 는 예전 그대로 '견줄 수 없음').
  // 한쪽이 '80위까지만 본 날'이고 다른 쪽이 250위이면 오르내림을 알 수 없다: 견주지 않는다.
  const periodWord = (period) => PERIODS.find(([n]) => n === period)[1];
  function compare(row, period) {
    // '하루 전'은 마지막으로 잰 날의 전날, '1주 전 · 4주 전'은 머리글에 날짜를 적으므로 오늘부터 센 그 날이다.
    const back = period === 1 ? row.base + 1 : period;
    const now = row.base < 0 ? NONE : row.values[row.base];
    const before = row.base < 0 || back <= row.base || back >= SPAN ? NONE : row.values[back];
    const [nowDepth, beforeDepth] = [row.base < 0 ? 0 : row.depths[row.base], before === NONE ? 0 : row.depths[back]];
    // size: 얼마나 움직였나. 본 데까지를 벗어났으면 적어도 그만큼은 움직인 것이다(26위 → 80위 밖 = 55칸 넘게).
    const made = (kind, text = NONE, delta = null, size = Math.abs(delta || 0)) => ({ kind, text, delta, size, now, before, nowWord: valueWord(now, nowDepth), beforeWord: valueWord(before, beforeDepth) });
    // 검색에 나온 것을 모두 봤는데 없었으면 적어도 그 개수만큼은 밀린 것이다. 그 개수보다 깊던 순위면 얼마나 움직였는지 모른다(0).
    const moved = (depth, i, rank) => Math.max(0, (depth === WHOLE ? row.seens[i] || 0 : depth) + 1 - rank);
    if (row.base < 0) return made("unmeasured");
    if (row.base > STALE) return made("stale");
    let j = back;
    let since = null;
    if (before === NONE) {
      j += 1;
      while (j < SPAN && row.values[j] === NONE) j += 1;
      if (j >= SPAN) return made(row.paused ? "paused" : now === OUT ? "attention" : "missing", period === 1 ? "첫 기록" : `${periodWord(period)}엔 안 잼`);
      since = { back: j, label: dayInfo(row.today - j).label, word: valueWord(row.values[j], row.depths[j]) };
    }
    const word = since ? since.label : periodWord(period);
    const prior = row.values[j];
    const depth = row.depths[j];
    const found = (() => {
      if (now === OUT && prior === OUT) return made("attention", `${word}에도 밖`);
      // 오늘 본 데보다 깊은 순위였으면 떨어졌는지 알 수 없다. 그때 순위만 적고 '순위 밖'으로 센다.
      if (now === OUT) return prior > nowDepth ? made("attention", `${word} ${prior}위`) : made("down", nowDepth === WHOLE ? "검색에서 빠짐" : `${nowDepth}위 밖으로`, null, moved(nowDepth, row.base, prior));
      if (prior === OUT) return now > depth ? made("missing", `${word} ${outWord(depth)}`) : made("up", depth === WHOLE ? "검색에 나옴" : `${depth}위 안으로`, null, moved(depth, j, now));
      const delta = prior - now;
      return delta > 0 ? made("up", `▲ ${delta}`, delta) : delta < 0 ? made("down", `▼ ${-delta}`, delta) : made("flat", "그대로", 0);
    })();
    // 멈춘 키워드의 오르내림은 줄에만 보이고 세지 않는다.
    if (row.paused && !since) since = { back: j, label: dayInfo(row.today - j).label, word: valueWord(prior, depth) };
    if (!since) return found;
    // 다른 날과 견준 것: 글과 since(그 날 · 그때 순위 · 오르내림)만 남기고, 셈에 쓰는 값은 '견줄 수 없음'으로 둔다.
    // step: 그 앞날보다 얼마나 움직였나(순위 밖을 넘나든 것까지).
    return { ...found, kind: row.paused ? "paused" : now === OUT ? "attention" : "missing", delta: null, size: 0, step: found.size, since: { ...since, kind: found.kind, delta: found.delta } };
  }
  // 오른 것 · 떨어진 것 · 그대로 · 순위 밖에 들지 않은 줄의 까닭. 든 줄이면 "".
  const whyApart = (row, made, told = false) => (["up", "down", "flat", "attention"].includes(made.kind) ? ""
    : made.kind === "paused" ? "멈춤" : made.kind === "stale" ? "며칠 지남" : made.kind === "unmeasured" ? "첫 순위 전" : row.base > 0 && !told ? "오늘 아직" : made.since ? "다른 날과 비교" : made.text === "첫 기록" ? "첫 기록" : "견줄 기록 없음");
  const talliedBy = (words) => { const sums = new Map(); words.filter(Boolean).forEach((word) => sums.set(word, (sums.get(word) || 0) + 1)); return [...sums].sort((a, b) => b[1] - a[1]); };
  // 줄의 칸에 보이는 오르내림(앞 기록과 견준 줄은 since 의 것).
  const shownMove = (made) => (made.since ? made.since : made);
  const wants = (row, mode, period) => mode === "all" || compare(row, period).kind === KIND_OF[mode];
  // newest: 가장 최근에 잰 날. 목록을 거른 뒤에 셀 때는 거르기 전의 날을 넘긴다.
  const newestOf = (rows) => Math.min(...rows.map((row) => (row.base < 0 ? SPAN : row.base)));
  // 잰 적은 있는데 모두 며칠째 새 기록이 없으면 마지막으로 잰 날, 아니면 "".
  const lastDay = (rows, today) => { const base = newestOf(rows); return base > STALE && base < SPAN ? dayInfo(today - base).label : ""; };
  function summarize(rows, period, newest = newestOf(rows)) {
    // compared: 센 것 모두 같은 날의 기록과 견주나. 하나라도 없거나 날이 다르면(오늘 아직 못 잰 것이 섞임) 두 날의 개수를 견줄 수 없어 '하루 전 N개'를 적지 않는다.
    let day = null;
    const out = { inside: 0, previous: 0, compared: null, entered: 0, dropped: [], rise: null, fall: null };
    for (const row of rows) {
      const made = compare(row, period);
      if (["stale", "unmeasured", "paused"].includes(made.kind)) continue;
      const first = (value) => Number.isFinite(value) && value <= PAGE;
      if (first(made.now)) out.inside += 1;
      if (first(made.before)) out.previous += 1;
      const back = period === 1 ? row.base + 1 : period;
      out.compared = out.compared !== false && made.before !== NONE && (day === null || day === back);
      day = back;
      if (made.now === NONE || made.before === NONE) continue;
      if (newest !== null && row.base !== newest) continue; // 오늘 못 잰 줄의 움직임은 다른 날의 것이다(그림은 null: 줄에 날짜가 있어 보이는 대로 센다)
      if (first(made.now) && !first(made.before)) out.entered += 1;
      if (first(made.before) && !first(made.now)) out.dropped.push({ row, before: made.before, now: made.now, nowWord: made.nowWord });
      const range = `${made.before === OUT ? made.beforeWord : made.before} → ${made.nowWord}`;
      const beats = (best) => made.size > (best ? best.size : 0);
      if (made.kind === "up" && beats(out.rise)) out.rise = { row, range, size: made.size, kind: "up", label: "많이 오른 것" };
      if (made.kind === "down" && beats(out.fall)) out.fall = { row, range, size: made.size, kind: "down", label: "많이 떨어진 것" };
    }
    return out;
  }

  // ── 그림 ──
  const PATHS = {
    chev: "m6 9 6 6 6-6", out: "M6 18 18 6M7 6h11v11", check: "M4 12l5 5 11-11", refresh: "M20 9a8.5 8.5 0 1 0 0 6M20 4v5h-5",
    search: "M17.5 10.5a7 7 0 1 1-14 0 7 7 0 0 1 14 0ZM16 16l5 5", download: "M12 4v11m-4.5-4L12 15.500l4.500-4.500M4 16v4h16v-4", edit: "M4 20l1-5L16 4l4 4L9 19zM13.500 6.500l4 4",
    trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5m4-5v5", copy: "M9 9h11v11H9zM15 9V4H4v11h5", plot: "M4 4v16h16M7 15l4-5 3 3 5-7"
  };
  const icon = (key, size = 18) => `<svg class="rb-icon rb-i-${key}" aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${PATHS[key]}"/></svg>`;
  const grip = `<svg class="rb-icon" aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="currentColor"><circle cx="6" cy="4" r="1.400"/><circle cx="12" cy="4" r="1.400"/><circle cx="6" cy="9" r="1.400"/><circle cx="12" cy="9" r="1.400"/><circle cx="6" cy="14" r="1.400"/><circle cx="12" cy="14" r="1.400"/></svg>`;
  const xAt = (i, w) => +(w - 5 - (w - 10) * i / 29).toFixed(2);
  // 왼쪽이 과거, 오른쪽이 오늘. 기록이 없는 날을 가로질러 잇지 않는다.
  function lineOf(row, large, w, h) {
    const recent = row.values.slice(0, 30);
    const ranks = recent.filter(Number.isFinite);
    const min = Math.min(...ranks, LIMIT);
    const max = Math.max(...ranks, 1);
    // 작은 그래프는 한두 칸 움직임이 커 보이지 않게 위아래로 여유를 둔다.
    const lo = large ? 1 : Math.max(1, Math.min(min, 270, Math.floor((min + max - 30) / 2)));
    const hi = Math.max(max, lo + (large ? 2 : 30));
    const lines = [];
    const points = [];
    // 순위 밖인 날은 선 아래 따로 둔 줄에 빈 점으로 놓는다. 안 잰 날만 비운다.
    const outs = recent.map((value, i) => (value === OUT ? i : -1)).filter((i) => i >= 0);
    const base = outs.length ? h - (large ? 26 : h * 0.24) : h;
    let part = null;
    for (let i = 29; i >= 0; i -= 1) {
      if (!Number.isFinite(recent[i])) { part = null; continue; }
      if (!part) { part = []; lines.push(part); }
      points[i] = [xAt(i, w), +(5 + (base - 10) * (recent[i] - lo) / (hi - lo)).toFixed(2)];
      part.push(points[i]);
    }
    return { lo, hi, lines, points, outs, base, last: recent.findIndex(Number.isFinite) };
  }
  const nowWordOf = (row) => (row.base < 0 ? valueWord(NONE) : valueWord(row.values[row.base], row.depths[row.base]));
  // 흐름을 그리기 전: 첫날은 옆 칸에 '첫 기록'이 있으므로 언제부터 보이는지를 적는다.
  const daysWord = (row) => (measuredDays(row) === 1 ? "흐름은 7일부터" : `기록 ${measuredDays(row)}일째`);
  const measuredDays = (row) => row.values.slice(0, 30).filter((value) => value !== NONE).length;
  // 지금 순위 밖인 줄: 언제부터 내내 못 찾았는지 한 줄로.
  function outsideWords(row) {
    // 저녁에 밖이었어도 아침에 보인 날은 '모두 밖'에 넣지 않는다.
    const measured = row.values.slice(0, 30).map((value, i) => [row.readings[i].some((one) => one.rank !== OUT) ? 1 : value, row.depths[i]]).filter(([value]) => value !== NONE);
    const since = measured.findIndex(([value]) => value !== OUT);
    const run = since < 0 ? measured : measured.slice(0, since);
    // 날마다 본 깊이가 다르면 가장 얕은 깊이로 말한다(그 날들 모두에 맞는 말).
    // 하루는 '검색에 나온 것 모두', 다른 하루는 '80위까지'처럼 본 방식이 섞였으면 깊이를 말하지 않는다.
    const mixed = run.some(([, depth]) => depth === WHOLE) && run.some(([, depth]) => depth !== WHOLE);
    return !measured.length ? "한 달 기록 없음" : run.length <= 1 ? `기록 ${measured.length}일째` : `최근 잰 ${run.length}일 모두 ${mixed ? "못 찾음" : outWord(Math.min(...run.map(([, depth]) => depth)))}`;
  }
  function plot(row, today, large, animate) {
    const ranked = row.values.slice(0, 30).filter(Number.isFinite).length;
    if (!ranked && row.base >= 0) return `<div class="rb-short is-wait">${outsideWords(row)}</div>`;
    if (!ranked || (!large && ranked < 7)) return `<div class="rb-short">${measuredDays(row) ? daysWord(row) : row.wait}</div>`;
    const w = large ? 320 : 140;
    const h = large ? 130 : 38;
    const id = `rb-${large ? "big" : "mini"}-${row.id.replace(/[^\w-]/g, "")}`;
    const { lo, hi, lines, points, outs, base, last } = lineOf(row, large, w, h);
    const y = (n) => 5 + (base - 10) * (n - lo) / (hi - lo);
    const low = h - 5;
    const guides = large ? [lo, Math.round((hi + lo) / 2), hi] : [];
    const event = row.renamed && points[row.renamed.day] ? row.renamed : null;
    const ticks = [29, 19, 9, 0];
    if (event) ticks[event.day >= 14 ? 1 : 2] = event.day;
    const outside = row.values[row.base] === OUT;
    const latest = last < 0 || outside ? null : points[last];
    return `<div class="rb-plot${large ? " is-large" : ""}" data-rb-plot role="img" aria-label="30일 순위 흐름, 마지막 ${nowWordOf(row)}${event ? `, 상품명 바뀜 확인 ${dayInfo(today - event.day).label}` : ""}">
      ${guides.map((n) => `<span class="rb-tick" style="top:${y(n) / h * 100}%">${n}위</span>`).join("")}${large && outs.length ? `<span class="rb-tick is-outside" style="top:${low / h * 100}%">순위 밖</span>` : ""}
      <svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id="${id}" x1="0" x2="0" y1="0" y2="1"><stop stop-color="currentColor" stop-opacity=".15"/><stop offset="1" stop-color="currentColor" stop-opacity=".01"/></linearGradient></defs>
        ${guides.map((n) => `<path class="rb-guide" d="M0 ${y(n)}h${w}"/>`).join("")}
        ${lines.map((line) => { const path = line.map((point) => point.join(",")).join(" "); return `${line.length < 4 ? "" : `<polygon points="${line[0][0]},${base} ${path} ${line[line.length - 1][0]},${base}" fill="url(#${id})"/>`}<polyline class="rb-trace${animate ? " is-draw" : ""}" pathLength="1" points="${path}" fill="none" stroke="currentColor" stroke-width="${large ? 2.5 : 2}" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>`; }).join("")}
      </svg>
      ${lines.map((line) => line.map((point) => (point === latest || large || line.length < 4 ? `<i class="rb-point${point === latest ? " is-latest" : ""}" style="left:${100 * point[0] / w}%;top:${100 * point[1] / h}%"></i>` : "")).join("")).join("")}
      ${outs.map((i) => `<i class="rb-point is-outside${outside && i === row.base ? " is-latest" : ""}" style="left:${100 * xAt(i, w) / w}%;top:${100 * low / h}%"></i>`).join("")}
      ${event && large ? `<span class="rb-event-line" style="left:${100 * points[event.day][0] / w}%"></span>` : ""}
      ${event && large ? `<span class="rb-event-dot" style="left:${100 * points[event.day][0] / w}%;top:${100 * points[event.day][1] / h}%"></span>` : ""}
      ${large ? `<div class="rb-xlabels">${ticks.map((i) => `<span style="left:${100 * xAt(i, w) / w}%">${dayInfo(today - i).label}</span>`).join("")}</div>` : ""}
      <span class="rb-tip" hidden></span></div>`;
  }

  // ── 표의 칸 ──
  const headingOf = (period, today) => (period === 1 ? "하루 전보다" : `${PERIODS.find(([n]) => n === period)[1]}(${dayInfo(today - period).label})보다`);
  // told: 이 그룹의 줄이 모두 같은 날 것이라 그룹 줄에 날짜를 한 번 적었다.
  function rankCell(row, today, env = {}, told = false) {
    if (row.base < 0) return `<span class="rb-now is-wait">${row.wait}</span>`;
    const value = row.values[row.base];
    const last = row.readings[row.base][row.readings[row.base].length - 1];
    // 마지막 확인이 실패했어도 앞서 잰 순위와 그 날짜는 그대로 보여 주고, 날짜만 빨갛게 한다(까닭은 상태 단추와 펼친 곳).
    // 모두 멈춰 있어 날짜가 같으면 머리글에 한 번만 적는다(휴대폰은 머리글이 없어 줄에 남긴다).
    const broken = row.failed && !env.idle && row.base > 0;
    const day = told && !broken ? (row.paused ? '<small class="rb-asof">멈춤</small>' : "") : row.base ? `<small class="rb-asof${broken ? " is-fail" : ""}${env.idle && row.base === env.newest && !row.paused ? " is-same" : ""}" title="${broken ? `마지막 확인이 실패했어요. ${dayInfo(today - row.base).label} 순위예요` : "마지막으로 잰 날"}">${dayInfo(today - row.base).label} 순위${broken ? " · 오늘 못 잼" : ""}${row.paused ? " · 멈춤" : ""}</small>` : row.paused ? '<small class="rb-asof">멈춤</small>' : "";
    const option = last.option ? '<small class="rb-asof" title="그룹상품 옵션 상품번호로 잡힌 순위" data-rank-export-omit>옵션</small>' : "";
    return value === OUT ? `<span class="rb-now is-out">${outWord(row.depths[row.base])}${day}</span>` : `<span class="rb-now"><span><b>${value}</b><i>위</i></span>${day}${option}</span>`;
  }
  // 화면과 그림에 같은 날짜와 순위를 적는다. 하루 전 순위는 바로 옆 칸에 있다.
  function referenceOf(made, period) {
    // 글에 이미 그 날짜가 들어 있으면('12.25에도 밖' · '12.25 34위') 같은 말을 한 번 더 적지 않는다.
    if (made.since) return made.text.startsWith(made.since.label) ? "" : `${made.since.label} ${made.since.word}`;
    return period !== 1 && ["up", "down", "flat"].includes(shownMove(made).kind) ? `${made.beforeWord}에서` : ""; // 날짜는 머리글에 있다
  }
  function moveCell(row, period, today) {
    const made = compare(row, period);
    const shown = shownMove(made);
    const heading = made.since ? `${made.since.label}보다` : headingOf(period, today);
    const dated = made.since && made.text.startsWith(made.since.label);
    const label = dated ? made.text : `${heading} ${made.text}`;
    // 읽어 주는 말에는 화살표 대신 오름 · 내림을 적는다.
    const spoken = dated ? made.text : `${heading} ${shown.delta ? `${Math.abs(shown.delta)}칸 ${shown.delta > 0 ? "오름" : "내림"}` : made.text}`;
    const reference = referenceOf(made, period);
    // is-aside: 전날 기록이 없어 더 앞날과 견준 것. 위 색 칸의 셈에 들지 않으므로 색을 채우지 않는다.
    return `<span class="rb-move"><b class="rb-delta is-${shown.kind === "paused" ? "missing" : shown.kind}${shown.delta ? "" : " is-words"}${made.since ? " is-aside" : ""}" title="${esc(label)}" aria-label="${esc(spoken)}">${esc(made.text)}</b>${reference ? `<small>${esc(reference)}</small>` : ""}</span>`;
  }
  function flowCell(row, today, env, animate) {
    if (row.base < 0) return `<div class="rb-short is-wait">${env.stopped || row.paused ? "다시 켜면 재요" : env.idle || env.resting ? "아직 못 쟀어요" : "첫 순위는 하루 안에 나와요"}</div>`;
    const ranked = row.values.slice(0, 30).filter(Number.isFinite).length;
    // 지금은 순위 밖이어도 한 달 가운데 이레 넘게 보였으면 흐름을 그대로 보여 준다(오늘은 맨 아래 빈 점).
    if (row.values[row.base] !== OUT || ranked >= 7) return plot(row, today, false, animate);
    // 가격비교 주소로 등록하는 방법은 펼친 곳에 한 번만 적는다(줄마다 같은 말이 되풀이되지 않게).
    return `<div class="rb-short is-wait">${outsideWords(row)}</div>`;
  }
  const dayCell = (row, i) => `<b class="${row.values[i] === NONE ? "is-none" : row.values[i] === OUT ? "is-outside" : ""}">${row.values[i] === OUT ? outShort(row.depths[i]) : row.values[i]}</b>`;
  function recentCells(row, today) {
    return [5, 4, 3, 2, 1].map((i) => {
      const info = dayInfo(today - i);
      if (!row) return `<div class="rb-day"><span>${info.label} <em class="${info.tone}">${info.weekday}</em></span></div>`;
      return `<div class="rb-day" title="${info.full} · ${valueWord(row.values[i], row.depths[i])}">${dayCell(row, i)}</div>`;
    }).join("");
  }
  const columns = (period, today, env) => `<div class="rb-columns rb-grid"><span class="rb-first">키워드 / 내 상품</span><span class="rb-rank-head">${env.idle && env.newest ? `마지막 순위<small>${dayInfo(today - env.newest).label}</small>` : "지금 순위"}</span><span>${headingOf(period, today)}</span><span>30일 흐름</span><div class="rb-recent" aria-label="최근 5일, 왼쪽부터 날짜 순">${recentCells(null, today)}</div><span class="rb-open-head">펼치기</span></div>`;

  // ── 펼친 곳 ──
  // 지금 순위 밖일 때: 한 달 안에 순위가 보인 마지막 날. 한 번도 없었으면 지금보다 깊이 본 마지막 날과 그날 결과.
  function deepLook(row) {
    const last = (test) => { for (let back = 0; back < 30; back += 1) { const one = row.readings[back].findLast(test); if (one) return { back, label: one.rank === OUT ? (one.depth === WHOLE ? "검색 전체를 본 날" : `${one.depth}위까지 본 날`) : "마지막으로 보인 날", word: valueWord(one.rank, one.depth) }; } return null; };
    return last((one) => one.rank !== OUT) || last((one) => one.depth > row.depths[row.base]);
  }
  function deepWords(row, today) {
    const deep = row.base >= 0 && row.values[row.base] === OUT ? deepLook(row) : null;
    return deep ? `<span>${deep.label} <b>${dayInfo(today - deep.back).label}</b> · ${deep.word}</span>` : "";
  }
  function statistics(row, today) {
    // 가장 높은 순위와 폭은 하루에 여러 번 잰 것까지 모두 본다. '순위 밖 며칠'은 그날 마지막 순위로 센다.
    const all = row.readings.slice(0, 30).flatMap((list, back) => list.filter((one) => one.rank !== OUT).map((one) => ({ rank: one.rank, back })));
    const ranks = all.map((one) => one.rank);
    const out = row.values.slice(0, 30).filter((value) => value === OUT).length;
    const parts = [];
    if (ranks.length) {
      const best = Math.min(...ranks);
      parts.push(`<span>가장 높은 순위 <b>${best}위</b> (${dayInfo(today - all.find((one) => one.rank === best).back).label})</span>`);
    }
    if (ranks.length + out > 1) parts.push(`<span>30일 사이 ${ranks.length ? `<b>${Math.min(...ranks)}~${Math.max(...ranks)}위</b>` : ""}${out ? `${ranks.length ? " · " : ""}순위 밖 ${out}일` : ""}</span>`);
    parts.push(deepWords(row, today));
    return parts.some(Boolean) ? `<div class="rb-stats">${parts.join("")}</div>` : "";
  }
  const dayWords = (row, today, i) => `${dayInfo(today - i).label} ${dayInfo(today - i).weekday} · ${row.readings[i].map((one) => `${clock(one.at)} ${valueWord(one.rank, one.depth)}${one.option ? "(옵션)" : ""}`).join(" · ") || "기록 없음"}`;
  function calendar(row, today) {
    return Array.from({ length: 30 }, (_, j) => 29 - j).map((i) => {
      const info = dayInfo(today - i);
      return `<button type="button" class="rb-cell${i === 0 ? " is-today" : ""}" data-rb-day="${i}" aria-label="${info.full} · ${valueWord(row.values[i], row.depths[i])}, 시간별 기록"><span>${info.label} <em class="${info.tone}">${info.weekday}</em></span>${dayCell(row, i)}</button>`;
    }).join("");
  }
  function renamedLine(row, today) {
    if (!row.renamed) return "";
    const { day, before, after } = row.renamed;
    const mark = (text, other) => { const known = other.split(" "); return text.split(" ").map((word) => (known.includes(word) ? esc(word) : `<b>${esc(word)}</b>`)).join(" "); };
    const at = (i) => (i < SPAN ? valueWord(row.values[i], row.depths[i]) : valueWord(NONE));
    return `<section class="rb-changes"><h4>바뀐 것</h4><span class="rb-event-day" title="바뀐 것을 확인한 날이에요. 순위가 달라진 까닭은 알 수 없어요.">${dayInfo(today - day).label} · 상품명</span><span class="rb-diff"><span>${mark(before, after)}</span> → <span>${mark(after, before)}</span></span><span class="rb-event-ranks">${dayInfo(today - day - 1).label} <b>${at(day + 1)}</b> → ${dayInfo(today - day).label} <b>${at(day)}</b> → ${row.base > 0 ? dayInfo(today - row.base).label : "지금"} <b>${row.base < 0 ? NONE : nowWordOf(row)}</b></span></section>`;
  }
  // 날짜 칸의 'N밖' 풀이. 그 줄에 나온 깊이 가운데 가장 최근 것으로 적고, 순위 밖인 날이 없으면 적지 않는다.
  function legendOf(row) {
    const depth = row.depths.slice(0, 30).find((one, i) => row.values[i] === OUT && one !== WHOLE);
    return [depth && `${outShort(depth)} = ${depth}위까지 봤는데 없음`, row.values.slice(0, 30).includes(NONE) && `${NONE} = 재지 않은 날`].filter(Boolean).join(" · ");
  }
  function details(row, today, env) {
    const { tracker } = row;
    const value = row.base < 0 ? NONE : row.values[row.base];
    const facts = row.named ? [`<span>상품번호 <b>${esc(env.productId(tracker))}</b></span>`] : [];
    if (Number.isFinite(value)) facts.push(`<span title="광고를 빼고 40개씩 볼 때"><b>${Math.ceil(value / PAGE)}쪽 ${(value - 1) % PAGE + 1}번째</b></span>`);
    const week = row.values.slice(0, 7);
    const ranks = week.filter(Number.isFinite);
    if (ranks.length >= 3 && !week.includes(OUT)) facts.push(`<span>${ranks.length === 7 ? "7일" : `최근 7일에 잰 ${ranks.length}일`} 평균 ${Math.round(ranks.reduce((sum, n) => sum + n, 0) / ranks.length)}위</span>`);
    env.facts(tracker).forEach((text) => facts.push(`<span>${esc(text)}</span>`));
    // 한 달 내내 못 찾았으면 그릴 흐름이 없다. 빈 상자를 두지 않고 날짜 칸만 넓게 보여 준다.
    const seen = row.readings.slice(0, 30).some((list) => list.some((one) => one.rank !== OUT));
    const history = row.base < 0 ? '<p class="rb-day-line">아직 잰 기록이 없어요</p>' : `<div class="rb-history${seen ? "" : " is-single"}">${seen ? `<div><div class="rb-sub"><h4>30일 흐름</h4>${row.renamed && Number.isFinite(row.values[row.renamed.day]) ? '<span class="rb-event-key">상품명 바뀐 날</span>' : ""}${statistics(row, today)}</div>${plot(row, today, true)}</div>` : ""}
        <div><div class="rb-sub"><h4>날짜별 순위</h4><span>그날 마지막 순위 · 누르면 시각별</span>${!seen && deepWords(row, today) ? `<div class="rb-stats">${deepWords(row, today)}</div>` : ""}</div><div class="rb-calendar">${calendar(row, today)}</div><p class="rb-day-line" data-rb-day-line role="status">${esc(dayWords(row, today, Math.max(row.base, 0)))}</p>${legendOf(row) ? `<p class="rb-legend">${legendOf(row)}</p>` : ""}</div></div>`;
    return `<div class="rb-detail">
      ${history}
      ${renamedLine(row, today)}
      ${env.notes(tracker)}
      <div class="rb-actions"><div class="rb-facts">${facts.join("")}</div><div class="rb-buttons">
        ${env.canAsk && !row.paused && !env.stopped ? `<button type="button" class="rb-btn" data-rank-refresh="${esc(row.id)}"${String(env.asking || "").split(" ").includes(row.id) ? " disabled" : ""} title="하루 10번까지 쓸 수 있어요(모든 광고주 합쳐서)">${icon("refresh", 16)}${row.base < 0 || (value === OUT && row.depths[row.base] < LIMIT) ? "300위까지 보기" : "다시 재기"}</button>` : ""}
        <button type="button" class="rb-btn" data-rank-group-edit="${esc(row.id)}">내 그룹 옮기기</button>
        ${env.optionButtons(tracker)}
        <button type="button" class="rb-btn is-plain is-danger" data-rank-delete="${esc(row.id)}">삭제</button>
      </div></div></div>`;
  }
  function rowHtml(row, view, animate, told) {
    const { state, env, today } = view;
    const open = !state.pick && state.open.has(row.id);
    const picked = env.selected.has(row.id);
    const url = env.productUrl(row.tracker);
    const name = `<span class="rb-title">${esc(row.title)}</span>${row.mall ? `<span class="rb-seller">${esc(row.mall)}</span>` : ""}`;
    const full = `${row.title}${row.mall ? ` (${row.mall})` : ""}`;
    const keyword = state.pick ? esc(row.keyword) : `<a href="${esc(env.keywordUrl(row.keyword))}" target="_blank" rel="noopener noreferrer" title="${esc(row.keyword)} 네이버 쇼핑에서 열기">${esc(row.keyword)}</a>`;
    return `<article class="rb-row mi-rank-tracker-card${row.failed && !env.idle && row.base > 0 ? " is-late" : ""}${open ? " is-open" : ""}${picked ? " is-picked" : ""}${row.paused ? " is-paused" : ""}${view.started && !env.idle && row.base > 0 ? " is-past" : ""}" data-rank-tracker-id="${esc(row.id)}">
      <div class="rb-line rb-grid" data-rb-line>
        <div class="rb-controls">${!state.pick && state.sort === "manual" ? `<span class="rb-handle" draggable="true" data-rank-drag title="끌어서 순서 변경" aria-label="${esc(row.keyword)} 순서 변경">${grip}</span>` : ""}<label class="rb-check"><input type="checkbox" data-rank-select value="${esc(row.id)}"${picked ? " checked" : ""} aria-label="${esc(row.keyword)} 선택"></label></div>
        <div class="rb-id"><h3>${keyword}${env.volumeHtml(row.tracker)}</h3>
          ${url && !state.pick ? `<a class="rb-name" href="${esc(url)}" target="_blank" rel="noopener noreferrer" title="${esc(full)}">${name}${icon("out", 14)}</a>` : `<span class="rb-name" title="${esc(full)}">${name}</span>`}</div>
        ${rankCell(row, today, env, told)}${moveCell(row, state.period, today)}
        <div class="rb-spark">${row.failed && row.base < 0 && !env.idle ? `<div class="rb-hint is-fail"><span>${esc(env.failText(row.tracker))}</span></div>` : flowCell(row, today, env, animate)}</div>
        <div class="rb-recent">${recentCells(row, today)}</div>
        ${state.pick ? "" : `<button type="button" class="rb-open" data-rb-open aria-expanded="${open}" aria-label="${esc(row.keyword)} 30일 상세">${icon("chev", 20)}</button>`}
      </div>${open ? details(row, today, env) : ""}</article>`;
  }
  function groupHtml(name, rows, total, view, animate) {
    const { env, state } = view;
    const label = esc(env.groupLabel(name));
    const folded = env.collapsed.has(name);
    const picked = rows.filter((row) => env.selected.has(row.id)).length;
    // 오늘 재기 시작했는데 이 그룹에 아직 안 잰 줄이 있으면 몇 개인지 적는다(그 줄의 순위는 전날 것이다).
    const late = view.started && !env.idle ? rows.filter((row) => row.base !== 0 && !row.paused).length : 0;
    // 두 줄 이상이 모두 같은 지난날 것이면 그 날짜를 여기 한 번만 적고 줄에서는 뺀다.
    const told = late > 1 && rows[0].base > 0 && rows.every((row) => row.base === rows[0].base);
    // 고르는 중에는 저장 단추가 위 띠에 하나만 있게 한다.
    const send = state.pick ? "" : `<span class="rb-group-send"><button type="button" class="rb-group-save is-copy" data-rb-group-copy="${esc(name)}" aria-label="${label} 순위 그림 복사">${icon("copy", 16)}<span><i class="rb-wide">그림 </i>복사</span></button><button type="button" class="rb-group-save" data-rb-group-save="${esc(name)}" aria-label="${label} 순위 그림 저장">${icon("download", 16)}<span><i class="rb-wide">그림 </i>저장</span></button></span>`;
    return `<section class="rb-group${folded ? " is-folded" : ""}" data-rank-group-section data-rank-group-name="${esc(name)}"><header class="rb-group-head">
      <label class="rb-check"><input type="checkbox" data-rank-group-select="${esc(name)}" aria-label="${label} ${state.pick ? "모두 고르기" : "전체 선택"}"${picked && picked === rows.length ? " checked" : ""}${folded ? ' disabled title="그룹을 펼치면 고를 수 있어요"' : ""}>${state.pick ? "" : "<span>전체 선택</span>"}</label>
      <h3><span class="rb-dot"><span title="${label}">${label}</span></span><small>${rows.length === total ? total : `${total}개 중 ${rows.length}개`}</small>${late ? `<small class="rb-group-late">${told ? `모두 ${dayInfo(view.today - rows[0].base).label} 순위 · 오늘은 아직` : `오늘 아직 ${late}개`}</small>` : ""}</h3>
      ${send}
      <button type="button" class="rb-fold" data-rank-group-toggle="${esc(name)}" aria-expanded="${!folded}" aria-label="${label} 그룹 ${folded ? "펼치기" : "접기"}">${icon("chev", 16)}</button></header>
      ${folded ? "" : rows.map((row) => rowHtml(row, view, animate, told)).join("")}</section>`;
  }

  // ── 목록 ──
  const states = new WeakMap();
  const views = new WeakMap();
  let latest = null; // 마지막으로 그린 목록
  const copying = new WeakMap(); // 카드마다 아직 끝나지 않은 그림 복사
  function stateOf(card) {
    if (!states.has(card)) states.set(card, { period: 1, sort: "manual", open: new Set(), edit: false, pick: false, drawn: new Set() });
    return states.get(card);
  }
  function sortRows(rows, state) {
    if (state.sort === "manual") return rows;
    const score = (row) => {
      if (state.sort === "rank") return row.base >= 0 && Number.isFinite(row.values[row.base]) ? row.values[row.base] : Infinity;
      const made = compare(row, state.period);
      if (made.kind === "up" || made.kind === "down") return made.kind === state.sort ? -made.size : made.size;
      return made.kind === "flat" ? 0 : Infinity;
    };
    return rows.map((row, i) => [score(row), i, row]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(([, , row]) => row);
  }
  const keyWords = (depth) => `${depth}위 밖 = ${depth}위까지 봤는데 없음`;
  function latestWords(latest, today, count, stopped) {
    if (!latest) return count && !stopped ? "첫 순위를 재는 중" : "";
    if (today - dayNo(latest) < LATE) return `${dayInfo(dayNo(latest)).label} ${clock(latest)} 갱신`;
    const at = new Date(dayNo(latest) * DAY);
    return `${at.getUTCMonth() + 1}월 ${at.getUTCDate()}일까지의 기록이에요`;
  }
  const put = (root, selector, html) => { const node = root.querySelector(selector); if (node) node.innerHTML = html; return node; };
  // 단추와 칸은 페이지에 있던 것을 그대로 두고 값만 바꾼다(누르는 동안 자리가 사라지지 않게).
  function drawTools(card, view, picked) {
    const { state, rows, shown, matching, mode, today } = view;
    const word = periodWord(state.period);
    const count = (kind) => matching.filter((row) => compare(row, state.period).kind === kind).length;
    // 색 칸 세 개에 들지 않은 것: 칸에는 몇 개인지만, 무엇인지는 아래 요약 줄에 적는다.
    const rest = [["그대로", count("flat")], ...talliedBy(matching.map((row) => whyApart(row, compare(row, state.period), !view.started)))].filter(([, n]) => n);
    const left = rest.reduce((sum, [, n]) => sum + n, 0);
    const restWords = rest.map(([name, n]) => `${name} ${n}`).join(" · ");
    // 순위 안에 있다가 밖으로 나간 것은 '떨어진 것'에 센다.
    const fell = matching.filter((row) => { const made = compare(row, state.period); return made.kind === "down" && made.now === OUT; }).length;
    const seen = [...new Set(matching.filter((row) => row.base >= 0 && row.values[row.base] === OUT).map((row) => row.depths[row.base]))];
    const small = {
      all: !left ? "" : rest.length === 1 ? restWords : `<span title="${restWords}">나머지 ${left}</span>`,
      attention: fell ? `떨어진 것에 ${fell}개 더` : `${seen.length === 1 && seen[0] !== WHOLE ? `${seen[0]}위 안에` : "찾은 데까지"} 없음`
    };
    for (const [key] of FILTERS) {
      const button = card.querySelector(`[data-rb-card="${key}"]`);
      if (!button) continue;
      button.setAttribute("aria-pressed", String(mode === key));
      button.querySelector("strong").textContent = String(matching.filter((row) => wants(row, key, state.period)).length);
      button.querySelector("small").innerHTML = key in small ? small[key] : `${word}보다`;
    }
    card.querySelectorAll("[data-rb-period]").forEach((button) => button.setAttribute("aria-pressed", String(Number(button.dataset.rbPeriod) === state.period)));
    const sort = card.querySelector("[data-rb-sort]");
    if (sort) sort.value = state.sort;
    const { inside, previous, compared, entered, dropped } = summarize(shown, state.period, newestOf(rows));
    const first = dropped[0];
    // 며칠째 새 기록이 없으면 '0개'가 아니라 없다고 적는다.
    const lately = lastDay(shown, today);
    put(card, "[data-rb-overview]", lately ? `<strong>${lately} 뒤로 새 순위가 없어요</strong>` : shown.length && shown.every((row) => row.base < 0) ? "<strong>30일 안에 잰 순위가 없어요</strong>" : rows.length ? `<strong>첫 쪽<span class="rb-wide">(40위)</span> 안 ${inside}개</strong>${compared ? ` <small>${word} ${previous}개</small>` : ""}${mode === "all" && left && rest.length > 1 ? `<small class="rb-rest">나머지 ${left}개 : ${restWords}</small>` : ""}${first ? `<small class="rb-lost"><i>첫 쪽에서 밀려남: </i><b>${esc(first.row.keyword)}</b> <span>${first.before}→${first.nowWord}${dropped.length > 1 ? ` 외 ${dropped.length - 1}개` : ""}${entered ? ` · 들어온 것 ${entered}개` : ""}</span></small>` : ""}` : "");
    card.classList.toggle("is-editing", state.edit);
    card.classList.toggle("is-picking", state.pick);
    card.classList.toggle("is-sorted", state.sort !== "manual");
    card.classList.toggle("is-empty", !rows.length);
    const edit = card.querySelector("[data-rb-edit]");
    if (edit) { edit.setAttribute("aria-pressed", String(state.edit)); edit.innerHTML = state.edit ? `${icon("check", 16)}완료` : `${icon("edit", 16)}편집`; }
    // 페이지에 있던 저장 단추 하나가 고르기를 열고 닫는다(이름은 bind 에서 바꿨다).
    const save = card.querySelector("[data-rb-save]");
    if (save) {
      save.setAttribute("aria-pressed", String(state.pick));
      save.title = state.pick ? "고르기 끝내기" : "보낼 키워드를 골라 그림으로 저장 · 복사";
    }
    const latest = Math.max(0, ...rows.map((row) => (row.base < 0 ? 0 : row.readings[row.base][row.readings[row.base].length - 1].at)));
    put(card, "[data-rb-latest]", latestWords(latest, today, rows.length, view.env.idle || view.env.resting || rows.every((row) => row.paused)));
    put(card, ".rb-lead", "광고 뺀 순위"); // 언제 재는지는 상태 단추를 펼친 곳에 있다
    // 풀이는 화면에 실제로 나온 깊이로만 적는다. 그래프에 주황 점이 있으면 그 뜻도 적는다.
    const depths = [...new Set(shown.flatMap((row) => row.values.slice(0, 6).map((value, i) => (value === OUT && row.depths[i] !== WHOLE ? row.depths[i] : 0))).filter(Boolean))].sort((a, b) => a - b);
    const dots = shown.some((row) => row.values.slice(0, 30).filter(Number.isFinite).length >= 7 && row.values.slice(0, 30).includes(OUT));
    put(card, "[data-rb-key]", [depths.length > 1 ? `${depths.join(", ")}위 밖 = 거기까지 봤는데 없음` : depths.length ? keyWords(depths[0]) : "", dots ? '그래프의 <i class="rb-key-dot"></i> = 순위 밖' : ""].filter(Boolean).join(" · "));
    // 어제도 오늘도 새 기록이 없으면 '자동 추적 중'이라고 적지 않는다.
    if (latest && today - dayNo(latest) >= LATE) {
      const status = card.querySelector("[data-rb-status]");
      const words = card.querySelector("[data-rb-status-text]");
      // 멈춤 · 시험 중 · 쉬는 중처럼 까닭이 적혀 있으면 그대로 둔다.
      if (words && !status.classList.contains("is-error") && !status.classList.contains("is-warn")) words.textContent = "새 순위 없음";
      if (status) status.classList.add("is-warn");
    }
    // 키워드가 없으면 등록 칸을 열어 둔다. 목록을 읽기 전에 저절로 열린 것은 목록이 오면 닫는다(쓰던 중이면 그대로 둔다).
    const box = card.querySelector("[data-rb-entry]");
    if (!rows.length) { if (box && box.hidden) state.opened = true; entry(card, true); }
    else if (state.opened) { state.opened = false; if (box && !box.contains(document.activeElement) && ![...box.querySelectorAll("input")].some((input) => input.value.trim())) entry(card, false); }
    return today;
  }
  const blank = (first) => `<div class="rb-blank">${icon(first ? "plot" : "search", 38)}<h3>${first ? "첫 상품의 순위를 추적해 보세요." : "조건에 맞는 상품이 없어요."}</h3><p>${first ? "위 칸에 키워드와 상품 주소를 넣으면 날짜별 순위와 30일 흐름을 볼 수 있어요." : "검색어나 그룹, 순위 조건을 바꿔 보세요."}</p></div>`;
  const selectedTrackers = (view) => view.rows.filter((row) => view.env.selected.has(row.id)).map((row) => row.tracker);
  // 화면에 펼쳐져 있는 줄(접힌 그룹의 줄은 그려지지 않아 고를 수 없다).
  const allPicked = (view) => { const open = openRows(view); return open.length > 0 && open.every((row) => view.env.selected.has(row.id)); };
  const openRows = (view) => view.shown.filter((row) => view.state.sort !== "manual" || !view.env.collapsed.has(row.group));
  // 아무것도 안 골랐을 때의 저장 · 복사는 펼쳐진 줄 모두다(단추 이름이 '모두 …'로 바뀐다).
  const senderRow = (naming) => (naming !== false && naming !== undefined
    ? `<div class="rb-sender"><label><span>그림에 넣는 이름</span><input type="text" data-rb-sender-name maxlength="30" value="${esc(typeof naming === "string" ? naming : senderOf())}" placeholder="비우면 이름 없이 보내요" autocomplete="off"></label><button type="button" class="rb-btn" data-rb-sender-save>이 이름으로</button></div>`
    : `<div class="rb-sender"><button type="button" data-rb-sender title="보내는 그림과 상품 SEO A4 에 함께 쓰여요">그림에 넣는 이름 <b>${esc(senderOf()) || "없음"}</b><u>바꾸기</u></button></div>`);
  function pickBar(count, whole, open, naming = false) {
    const word = count ? "그림" : "모두";
    const none = count || open ? "" : " disabled";
    return `<div class="rb-pick-bar">
      <strong aria-live="polite">${count ? `${count}개<span class="rb-wide"> 골랐어요</span>` : '<span class="rb-wide">보낼 키워드를 </span>골라 주세요'}</strong>
      ${count ? `<button type="button" class="rb-btn is-plain" data-rb-pick-all${open ? "" : " disabled"}>${whole ? "모두 풀기" : "모두 고르기"}</button>` : ""}
      <button type="button" class="rb-btn" data-rb-pick-copy${none}>${word} 복사</button>
      <button type="button" class="rb-btn${count ? " is-primary" : ""}" data-rb-pick-save${none}>${word} 저장</button>
      <button type="button" class="rb-btn is-plain" data-rb-pick-done>끝내기</button>
      <small data-rb-pick-result></small>
      ${senderRow(naming)}
    </div>`;
  }
  // 고른 것이 모두 한 그룹이면 그 그룹 이름을 그림 제목으로 쓴다.
  function titleFor(view, trackers) {
    const ids = new Set(trackers.map((tracker) => String(tracker.id)));
    const names = [...new Set(view.rows.filter((row) => ids.has(row.id)).map((row) => row.group))];
    return names.length === 1 && !view.env.isDefaultGroup(names[0]) ? view.env.groupLabel(names[0]) : "";
  }
  function render(node, trackers, env) {
    const card = node.closest("[data-rank-card]");
    if (!card) return;
    bind(card);
    const state = stateOf(card);
    const now = env.now ? env.now() : Date.now();
    const today = todayOf(trackers, now);
    env.idle = Boolean(env.stopped || env.stalled);
    let rows = trackers.map((tracker) => rowOf(tracker, env, today, now));
    // 마지막으로 잰 날(30일 안 기록이 하나도 없으면 서버가 적은 마지막 확인 시각). 한 번도 잰 적이 없으면 멈춘 것인지 알 수 없다.
    const measured = rows.filter((row) => row.base >= 0).map((row) => today - row.base);
    const days = measured.length ? measured : trackers.map((tracker) => Date.parse(tracker.lastCheckedAt || "")).filter((at) => at <= now + AHEAD).map(dayNo);
    if (!env.idle && days.length && today - Math.max(...days) >= LATE) {
      env.idle = true; // 며칠째 새 기록이 없으면 '재는 중' · '매일 자동으로 재요'라고 적지 않는다
      rows = trackers.map((tracker) => rowOf(tracker, env, today, now));
    }
    env.newest = newestOf(rows) < SPAN ? newestOf(rows) : 0;
    const alive = new Set(rows.map((row) => row.id));
    state.open.forEach((id) => { if (!alive.has(id)) state.open.delete(id); });
    const matching = rows.filter((row) => (!env.group || env.group === row.group) && env.matches(row.tracker));
    const shown = sortRows(matching.filter((row) => wants(row, env.mode, state.period)), state);
    // started: 오늘 잰 것이 하나라도 있다(그룹 줄의 '오늘 아직 N개').
    const view = { card, node, env, state, rows, matching, shown, mode: env.mode, today, trackers, started: rows.some((row) => row.base === 0) };
    views.set(card, view);
    latest = view;
    global.dispatchEvent?.(new Event("mi-rank-drawn"));
    const picked = state.pick ? selectedTrackers(view).length : 0;
    drawTools(card, view, picked);
    const animate = shown.some((row) => !state.drawn.has(row.id));
    const flat = state.sort !== "manual";
    const names = flat ? [] : [...new Set(shown.map((row) => row.group))].sort((a, b) => env.isDefaultGroup(a) - env.isDefaultGroup(b));
    const bar = state.pick ? pickBar(picked, allPicked(view), openRows(view).length, state.naming) : env.bulkBar;
    // 체크할 때마다 목록을 새로 그리므로, 키보드로 고르던 자리를 다시 잡아 준다.
    const active = global.document && global.document.activeElement;
    const typing = active && active.matches && active.matches("[data-rb-sender-name]") && node.contains(active) ? [active.selectionStart, active.selectionEnd] : null;
    const focused = active && active.matches && active.matches("[data-rank-select], [data-rank-group-select]") && node.contains(active) ? (active.hasAttribute("data-rank-select") ? ["data-rank-select", active.value] : ["data-rank-group-select", active.getAttribute("data-rank-group-select")]) : null;
    node.innerHTML = bar + (shown.length ? `<div class="rb-table">${columns(state.period, today, env)}${flat ? shown.map((row) => rowHtml(row, view, animate)).join("") : names.map((name) => groupHtml(name, shown.filter((row) => row.group === name), rows.filter((row) => row.group === name).length, view, animate)).join("")}</div>` : blank(!rows.length));
    // 그룹의 일부만 골랐을 때의 '–' 표시
    node.querySelectorAll("[data-rank-group-select]").forEach((box) => {
      const inside = shown.filter((row) => row.group === box.getAttribute("data-rank-group-select"));
      const on = inside.filter((row) => env.selected.has(row.id)).length;
      box.indeterminate = on > 0 && on < inside.length;
    });
    shown.forEach((row) => state.drawn.add(row.id));
    if (typing) { const box = node.querySelector("[data-rb-sender-name]"); if (box) { box.focus({ preventScroll: true }); box.setSelectionRange(...typing); } }
    if (focused) { const box = [...node.querySelectorAll(`[${focused[0]}]`)].find((one) => (focused[0] === "data-rank-select" ? one.value : one.getAttribute(focused[0])) === focused[1]); if (box) box.focus({ preventScroll: true }); }
  }
  // 등록 칸 열고 닫기
  function entry(card, open, focus) {
    const panel = card.querySelector("[data-rb-entry]");
    const button = card.querySelector("[data-rb-add]");
    if (!panel || !button) return;
    panel.hidden = !open;
    button.setAttribute("aria-expanded", String(open));
    if (focus) (open ? panel.querySelector("[data-rank-keyword]") : button).focus();
  }
  function redraw(card) {
    const view = views.get(card);
    if (view) view.env.redraw();
  }

  // 상품 SEO 화면에 넘기는 순위: 화면이 이미 불러 둔 목록 그대로. 상품번호 → 키워드마다 30일(오래된 날부터 순위 · "out" 순위 밖 · null 안 잼).
  function seriesOf() {
    const view = latest && latest.card.isConnected !== false ? latest : null;
    if (!view || !view.rows.length) return null;
    const products = {};
    for (const row of view.rows) {
      const id = String(row.tracker.productId || "");
      if (!/^\d{5,20}$/.test(id)) continue;
      products[id] = products[id] || []; // 첫 순위를 기다리는 상품도 추적 중인 것으로 알린다
      if (row.base < 0) continue;
      const values = row.values.slice(0, 30).map((value) => (value === OUT ? "out" : Number.isFinite(value) ? value : null)).reverse();
      // 순위 밖인 날은 어디까지 봤는지도 넘긴다('all' = 검색에 나온 것 모두)
      const depths = row.values.slice(0, 30).map((value, i) => (value === OUT ? (row.depths[i] === WHOLE ? "all" : row.depths[i]) : 0)).reverse();
      products[id].push({ keyword: row.keyword, paused: row.paused, depths, values });
    }
    const day = new Date(view.today * DAY);
    return { today: day.toISOString().slice(0, 10), products };
  }

  const forget = () => { latest = null; heldName = null; }; // 로그아웃: 앞 사람의 순위가 다음 화면으로 넘어가지 않게(public/mi-product-seo.js destroy)

  // 페이지는 save 안에서 바로 reportOf를 부른다. 60개 제한 등으로 건너뛴 때도 다음 그림에 이름이 남지 않게 한다.
  function saveTitled(view, list, title) {
    view.groupTitle = title;
    try { view.env.save(list); } finally { delete view.groupTitle; }
  }
  // 광고주 이름은 페이지가 save 안에서 reportOf 에 넘길 때만 알 수 있다. 저장하지 않고 이름만 받아 온다(probe 면 reportOf 가 null 을 주고, 페이지는 거기서 멈춘다).
  function shopOf(view, list) {
    view.probe = true;
    try { view.env.save(list); } finally { delete view.probe; }
    return view.shop || "";
  }
  // 통째로 보낼 때 멈춘 키워드는 뺀다(받는 사람이 까닭을 되묻는다). 직접 고르거나 멈춘 것뿐이면 그대로 담는다.
  const sendable = (rows) => (rows.some((row) => !row.paused) ? rows.filter((row) => !row.paused) : rows).map((row) => row.tracker);
  const groupList = (view, name) => sendable(view.shown.filter((row) => row.group === name));
  const groupTitle = (view, name) => (view.env.isDefaultGroup(name) ? "" : view.env.groupLabel(name));
  function saveGroup(view, name) {
    const list = groupList(view, name);
    if (list.length) saveTitled(view, list, groupTitle(view, name));
  }

  // ── 누르는 것 ── 카드에 한 번만 붙인다. data-rank-* 는 페이지가 받는다.
  function bind(card) {
    if (card.dataset.rbBound) return;
    card.dataset.rbBound = "1";
    // 페이지의 저장 단추 하나를 '골라서 그림 저장'으로 쓴다: 누르면 고르기가 열리고, 띠에서 저장 · 복사한다.
    const save = card.querySelector("[data-rb-save]");
    if (save && !save.dataset?.rbNamed) {
      if (save.dataset) save.dataset.rbNamed = "1";
      if (save.lastChild && save.lastChild.nodeType === 3) save.lastChild.remove();
      save.insertAdjacentHTML("beforeend", '<span>골라서 그림 저장</span>');
      save.setAttribute("aria-label", "골라서 그림 저장");
      save.setAttribute("aria-pressed", "false");
    }
    // 페이지가 체크 후 목록을 다시 그리면 키보드 초점이 body로 돌아갈 수 있다.
    function escapeAfterRedraw(event) {
      if (event.target === card.ownerDocument.body && event.key === "Escape" && !event.isComposing) setMode("");
    }
    function nameSender() {
      const box = card.querySelector("[data-rb-sender-name]");
      if (!box) return;
      const kept = keepSender(box.value);
      stateOf(card).naming = false;
      redraw(card);
      const result = card.querySelector("[data-rb-pick-result]");
      if (result && !kept) result.textContent = "이 크롬에는 저장하지 못했어요. 이 화면을 닫을 때까지만 이 이름을 써요.";
      const open = card.querySelector("[data-rb-sender]");
      if (open) open.focus();
    }
    function setMode(mode) {
      const state = stateOf(card);
      state.naming = false;
      const view = views.get(card);
      if (state.pick) card.ownerDocument?.removeEventListener("keydown", escapeAfterRedraw);
      // 편집에서 고른 것은 그림 고르기로 그대로 이어지고, 그 밖에는 비운다.
      if ((state.pick || (state.edit && mode !== "pick")) && view) view.env.clearSelection();
      state.pick = mode === "pick";
      state.edit = mode === "edit";
      if (state.pick) card.ownerDocument?.addEventListener("keydown", escapeAfterRedraw);
      redraw(card);
    }
    card.addEventListener("click", (event) => {
      const at = (selector) => event.target.closest(selector);
      const view = views.get(card);
      const state = stateOf(card);
      if (at("[data-rb-entry-close], [data-rb-add], [data-rb-guide]")) state.opened = false; // 사람이 직접 열고 닫은 등록 칸
      const period = at("[data-rb-period]");
      if (period) { state.period = Number(period.dataset.rbPeriod); redraw(card); return; }
      if (at("[data-rb-edit]")) { setMode(state.edit ? "" : "edit"); return; }
      if (at("[data-rb-save]")) { setMode(state.pick ? "" : "pick"); return; }
      if (at("[data-rb-pick-done]")) { setMode(""); return; }
      if (at("[data-rb-sender]")) { state.naming = true; redraw(card); const box = card.querySelector("[data-rb-sender-name]"); if (box) { box.focus(); box.select(); } return; }
      if (at("[data-rb-sender-save]")) { nameSender(); return; }
      const group = at("[data-rb-group-save]");
      if (group && view) { saveGroup(view, group.getAttribute("data-rb-group-save")); return; }
      const copy = at("[data-rb-group-copy]");
      if (copy && view) { const name = copy.getAttribute("data-rb-group-copy"); const list = groupList(view, name); if (list.length) copyPicture(view, list, { title: groupTitle(view, name), from: copy }); return; }
      if (state.pick && view && at("[data-rb-pick-all]")) {
        if (!openRows(view).length) return;
        if (allPicked(view)) { view.env.clearSelection(); redraw(card); return; }
        // 선택은 페이지가 가진다: 체크 칸에 change 를 보내 페이지가 고르고 다시 그리게 한다(그릴 때마다 칸이 새로 생기므로 번호로 다시 찾는다).
        const boxes = () => [...view.node.querySelectorAll(state.sort === "manual" ? ".rb-group:not(.is-folded) [data-rank-group-select]" : "[data-rank-select]")];
        for (let i = 0; i < boxes().length; i += 1) {
          const box = boxes()[i];
          if (box.checked) continue;
          box.checked = true;
          box.dispatchEvent(new Event("change", { bubbles: true }));
        }
        return;
      }
      if (state.pick && view && at("[data-rb-line]")) {
        // 체크 칸과 그 라벨은 브라우저가 한 번만 바꾼다. 나머지 영역도 같은 change로 페이지에 맡긴다.
        if (at("[data-rank-select], .rb-check")) return;
        event.preventDefault();
        const box = at("[data-rb-line]").querySelector("[data-rank-select]");
        box.checked = !box.checked;
        box.dispatchEvent(new Event("change", { bubbles: true }));
        return;
      }
      const tools = at("[data-rb-tools]");
      if (tools) { const name = `is-${tools.dataset.rbTools}`; const open = card.classList.toggle(name); tools.setAttribute("aria-expanded", String(open)); if (open && name === "is-find") card.querySelector("[data-rank-filter-search]").focus(); return; }
      if (at("[data-rb-add]")) { state.guided = ""; entry(card, true, true); return; }
      if (at("[data-rb-entry-close]")) { entry(card, false, true); return; }
      if (at("[data-rb-status]")) { const button = at("[data-rb-status]"); const panel = card.querySelector("[data-rb-status-panel]"); panel.hidden = !panel.hidden; button.setAttribute("aria-expanded", String(!panel.hidden)); return; }
      if (at("[data-rb-guide]")) { entry(card, true, true); const row = at("[data-rank-tracker-id]"); const found = row && view && view.rows.find((one) => one.id === row.getAttribute("data-rank-tracker-id")); const key = card.querySelector("[data-rank-keyword]"); const url = card.querySelector("[data-rank-url]"); if (found && key) { if (state.guided !== found.id) url.value = ""; state.guided = found.id; key.value = found.keyword; key.setAttribute("data-synced-keyword", "false"); url.focus(); } card.querySelector("[data-rb-entry]").scrollIntoView({ block: "center" }); return; }
      if (at("[data-rb-pick-save], [data-rb-pick-copy]")) {
        if (!view || !state.pick) return;
        if (typeof state.naming === "string") keepSender(state.naming); // 적던 이름 그대로 보낸다
        const chosen = selectedTrackers(view);
        const picked = chosen.length ? chosen : sendable(openRows(view));
        if (!picked.length) return;
        if (at("[data-rb-pick-copy]")) return copyPicture(view, picked, { title: titleFor(view, picked) });
        saveTitled(view, picked, titleFor(view, picked));
        return;
      }
      const day = at("[data-rb-day]");
      if (day && view) {
        const row = view.rows.find((one) => one.id === day.closest("[data-rank-tracker-id]").getAttribute("data-rank-tracker-id"));
        const box = day.closest(".rb-calendar");
        box.querySelectorAll("[aria-pressed]").forEach((one) => one.removeAttribute("aria-pressed"));
        day.setAttribute("aria-pressed", "true");
        box.parentNode.querySelector("[data-rb-day-line]").textContent = dayWords(row, view.today, Number(day.dataset.rbDay));
        return;
      }
      const line = at("[data-rb-line]");
      if (!line || !view || (at("a,label,.rb-controls,button") && !at("[data-rb-open]")) || (!at("[data-rb-open]") && String(global.getSelection ? global.getSelection() : ""))) return;
      const article = line.closest("[data-rank-tracker-id]");
      const id = article.getAttribute("data-rank-tracker-id");
      const open = !state.open.has(id);
      if (open) state.open.add(id); else state.open.delete(id);
      article.classList.toggle("is-open", open);
      line.querySelector("[data-rb-open]").setAttribute("aria-expanded", String(open));
      const old = article.querySelector(".rb-detail");
      if (old) old.remove();
      view.env.asking = card.getAttribute("data-rank-asking") || ""; // 그린 뒤에 누른 것도 다시 열었을 때 막혀 있게
      if (open) line.insertAdjacentHTML("afterend", details(view.rows.find((row) => row.id === id), view.today, view.env));
    });
    // 손으로 고친 칸은 어느 상품의 것인지 모르므로, 다음에 [방법]을 누르면 주소 칸을 비우고 새로 시작한다.
    card.addEventListener("input", (event) => {
      if (event.target.matches("[data-rb-sender-name]")) { stateOf(card).naming = event.target.value; return; } // 다시 그려도 적던 이름이 남게
      if (event.target.matches("[data-rank-keyword],[data-rank-url]")) stateOf(card).guided = "";
    });
    card.addEventListener("change", (event) => {
      const sort = event.target.closest("[data-rb-sort]");
      if (!sort) return;
      stateOf(card).sort = sort.value;
      redraw(card);
    });
    card.addEventListener("keydown", (event) => {
      if (event.isComposing) return;
      if (event.target?.matches?.("[data-rb-sender-name]") && ["Enter", "Escape"].includes(event.key)) {
        event.preventDefault();
        if (event.key === "Enter") nameSender(); else { stateOf(card).naming = false; redraw(card); card.querySelector("[data-rb-sender]")?.focus(); }
        return;
      }
      if (event.key !== "Escape") return;
      // 등록 칸에서 누른 Esc 는 등록 칸만 닫는다(고르던 것은 그대로).
      const panel = card.querySelector("[data-rb-entry]");
      if (panel && !panel.hidden && panel.contains(event.target)) { if (views.get(card) && views.get(card).rows.length) entry(card, false, true); return; }
      if (stateOf(card).pick) setMode("");
    });
    card.addEventListener("pointermove", (event) => {
      const graph = event.pointerType === "touch" ? null : event.target.closest("[data-rb-plot]");
      const view = views.get(card);
      if (!graph || !view) return;
      const row = view.rows.find((one) => one.id === graph.closest("[data-rank-tracker-id]").getAttribute("data-rank-tracker-id"));
      const box = graph.getBoundingClientRect();
      const pad = 5 / (graph.classList.contains("is-large") ? 320 : 140);
      const x = (event.clientX - box.left) / box.width;
      const day = Math.max(0, Math.min(29, Math.round(29 * (1 - x - pad) / (1 - 2 * pad))));
      const tip = graph.querySelector(".rb-tip");
      tip.textContent = `${dayInfo(view.today - day).full} · ${valueWord(row.values[day], row.depths[day])}`;
      tip.style.left = `${Math.max(0.28, Math.min(0.72, x)) * 100}%`;
      tip.hidden = false;
    });
    card.addEventListener("pointerout", (event) => {
      const graph = event.target.closest("[data-rb-plot]");
      if (graph && !graph.contains(event.relatedTarget)) graph.querySelector(".rb-tip").hidden = true;
    });
  }

  // ── 보내는 이름 ── 그림과 상품 SEO A4 에 적는 이름. 이 크롬에만 두고, 비우면 아무 이름도 적지 않는다.
  const SENDER_KEY = "mi-share-name";
  const SENDER_FIRST = "모먼트 인사이트";
  const cleanName = (value) => [...String(value || "").replace(/[\p{C}\s]+/gu, " ").trim()].slice(0, 30).join("").trim();
  let heldName = null; // 저장이 막힌 크롬에서 적은 이름: 이 화면을 닫을 때까지만 쓴다
  function senderOf() {
    if (heldName !== null) return heldName;
    try { const saved = global.localStorage.getItem(SENDER_KEY); return saved === null ? SENDER_FIRST : cleanName(saved); } catch { return SENDER_FIRST; }
  }
  // 다른 탭에서 바꾼 이름도 바로 따른다: 상품 SEO 와 고르기 막대에 보이는 이름(적는 중인 글은 그대로 둔다).
  global.addEventListener?.("storage", (event) => { if (event.key === SENDER_KEY || event.key === null) global.dispatchEvent(new Event("mi-share-name")); });
  global.addEventListener?.("mi-share-name", () => {
    if (!latest || !latest.card.querySelector) return;
    const shown = latest.card.querySelector("[data-rb-sender] b");
    if (shown) shown.textContent = senderOf() || "없음";
    const box = latest.card.querySelector("[data-rb-sender-name]");
    if (box && latest.state.naming === true) box.value = senderOf();
  });
  function keepSender(value) {
    const name = cleanName(value);
    let kept = true;
    try { global.localStorage.setItem(SENDER_KEY, name); } catch { kept = false; }
    heldName = kept ? null : name;
    global.dispatchEvent?.(new Event("mi-share-name"));
    return kept;
  }

  // ── 보내는 그림 ── 화면의 표를 찍지 않고 같은 기록으로 새로 그린다(폭 1080, 휴대폰에서 읽히는 글자).
  function report(chosen, period, today, shop, groupWord = null, sender = "") {
    const word = periodWord(period);
    // 아직 못 잰 것은 빈 줄이 되므로 그림에서 빼고 아래에 이름만 적는다.
    const measured = chosen.filter((row) => row.base >= 0);
    const rows = measured.length ? measured : chosen;
    // 그림의 셈은 화면의 색 칸과 같은 규칙이다: 보이는 줄의 색 칸을 세면 그 수가 나온다(며칠째 못 잰 줄은 뺀다).
    const { rise, fall, previous, compared, ...sums } = summarize(rows, period, null);
    const inside = rows.filter((row) => row.base >= 0 && Number.isFinite(row.values[row.base]) && row.values[row.base] <= PAGE).length;
    let moves = rows.map((row) => compare(row, period));
    // 전날과 견준 줄이 하나도 없고 모두 같은 앞날과 견줬으면, 그날을 머리글에 적고 그 기준으로 센다('오른 것 0' 아래 화살표가 있지 않게).
    const live = moves.filter((made) => !["paused", "stale", "unmeasured"].includes(made.kind));
    const backs = new Set(live.filter((made) => made.since).map((made) => made.since.back));
    const anchor = backs.size === 1 && live.every((made) => made.before === NONE) ? live.find((made) => made.since).since.label : "";
    const most = {};
    if (anchor) moves = moves.map((made, i) => {
      if (!made.since || made.kind === "paused") return /안 잼$/u.test(made.text) ? { ...made, text: "그때엔 안 잼" } : made;
      const { kind, delta, word: was } = made.since;
      if (["up", "down"].includes(kind) && made.step > (most[kind] ? most[kind].size : 0)) most[kind] = { row: rows[i], size: made.step, range: `${was.replace(/위$/u, "")} → ${made.nowWord}`, kind, label: kind === "up" ? "많이 오른 것" : "많이 떨어진 것" };
      return { ...made, kind, delta, since: null };
    });
    // 모두 같은 지난날 것이면 제목의 날짜로 충분하다.
    const told = rows.every((row) => row.base === rows[0].base);
    const count = (kind) => moves.filter((made) => made.kind === kind).length;
    const lately = lastDay(rows, today);
    // 칸을 다 더하면 키워드 수가 된다. 견줄 수 없어 오르내림에 넣지 않은 줄은 까닭을 이름으로 적는다.
    const apart = talliedBy(moves.map((made, i) => whyApart(rows[i], made, told)));
    const rest = apart.reduce((sum, [, n]) => sum + n, 0);
    const counts = lately ? [] : [
      { key: "up", label: "오른 것", value: count("up"), note: "" },
      { key: "down", label: "떨어진 것", value: count("down"), note: "" },
      { key: "flat", label: "그대로", value: count("flat"), note: "" },
      { key: "attention", label: "순위 밖", value: count("attention"), note: "" },
      { key: "rest", label: apart.length === 1 ? apart[0][0] : "비교 안 함", value: rest, note: apart.length > 1 ? apart.slice(0, 2).map(([why, n]) => `${why} ${n}`).join(" · ") + (apart.length > 2 ? " 등" : "") : "" }
    ].filter((one) => one.value || ["up", "down"].includes(one.key));
    // 첫 쪽 안은 오르내림과 겹쳐 세는 수라 칸에 섞지 않고 키워드 수 옆에 적는다.
    const page = lately ? "" : `첫 쪽(40위) 안 ${inside}개`;
    const was = page && compared && inside === sums.inside && live.length === moves.length ? `(${word} ${previous}개)` : "";
    const tally = lately ? `키워드 ${rows.length}개 · ${lately} 뒤로 새 순위가 없어요` : [`키워드 ${rows.length}개`, page + was, ...counts.map((one) => `${one.label} ${one.value}${one.note ? `(${one.note})` : ""}`)].join(" · ");
    // 줄이 적으면 표에서 바로 보이므로 따로 뽑지 않는다.
    const shots = (rows.length > 5 ? [rise || most.up, fall || most.down].filter((one) => one && one.size >= 5) : [])
      .map((one) => (count(one.kind) > 1 ? one : { ...one, label: one.label.replace("많이 ", "") })); // 하나뿐이면 '많이'라 하지 않는다
    // 고르지 않은 키워드 이름은 받는 사람에게 보일 까닭이 없다. 고른 것 가운데 아직 못 잰 것만 이름을 적는다.
    const left = chosen.filter((row) => !rows.includes(row)).map((row) => row.keyword);
    const drawn = rows.filter((row) => row.values.slice(0, 30).filter(Number.isFinite).length >= 7); // 흐름 그림을 그리는 줄
    // 기록이 시작된 뒤에 빈 날이 있으면 선이 끊겨 보인다.
    const broken = drawn.some((row) => { const month = row.values.slice(row.base, 30); return month.lastIndexOf(NONE) > 0 && month.slice(month.indexOf(NONE)).some((value) => value !== NONE); });
    // 풀이는 이 그림에 실제로 있는 표시만 적는다.
    const aside = moves.some((made) => made.kind !== "paused" && made.since && ["up", "down", "flat"].includes(made.since.kind));
    const ringed = drawn.some((row) => row.values.slice(0, 30).includes(OUT));
    const beyond = [...new Set(rows.filter((row) => row.base >= 0 && row.values[row.base] === OUT && row.depths[row.base] !== WHOLE).map((row) => row.depths[row.base]))].sort((a, b) => a - b);
    const signs = [aside && "회색 테두리 = 적힌 날과 비교", beyond.length > 1 ? `${beyond.join(", ")}위 밖 = 거기까지 봤는데 없음` : beyond.length && keyWords(beyond[0]), ringed && "○ = 순위 밖인 날", broken && "빈 곳 = 재지 않은 날"].filter(Boolean);
    const legend = [signs.slice(0, 2).join(" · "), signs.slice(2).join(" · ")].filter(Boolean);
    const latest = Math.max(0, ...rows.map((row) => (row.base < 0 ? 0 : row.readings[row.base][row.readings[row.base].length - 1].at)));
    const subject = `${shop ? `${shop} ` : ""}쇼핑 순위`;
    const time = latest ? `${dayInfo(dayNo(latest)).label} ${clock(latest)}` : "";
    const title = time ? `${subject} · ${time}` : subject;
    const [head, tall, width] = [82, 116, 1080];
    const [ink, muted, line, blue] = ["#15223a", "#536178", "#dfe5ef", "#2764e7"];
    const colors = { up: "#007357", down: "#b82b30", flat: muted, attention: "#a8520a", rest: muted };
    const [rankX, diffX, graphX, center, dateY] = [632, 746, 946, tall / 2, 96];
    const font = "-apple-system, BlinkMacSystemFont, Apple SD Gothic Neo, Malgun Gothic, 맑은 고딕, Segoe UI, sans-serif";
    const brush = global.document && global.document.createElement("canvas").getContext("2d");
    const widthOf = (value, size, weight) => { if (!brush) return [...value].reduce((sum, c) => sum + size * (c === " " ? 0.32 : /[\x20-\x7e]/.test(c) ? 0.62 : 1), 0); brush.font = `${weight} ${size}px ${font}`; return brush.measureText(value).width; };
    // 수치와 풀이는 폭에 맞춰 글자 크기만 조절하고 이름만 말줄임한다.
    const text = (value, x, y, size, color = ink, weight = 600, anchor = "middle", room) => {
      if (room) size = Math.min(size, Math.floor(size * room / widthOf(value, size, weight)));
      return `<text x="${x}" y="${y}" font-size="${size}" fill="${color}" font-weight="${weight}" text-anchor="${anchor}">${esc(value)}</text>`;
    };
    const clip = (value, size, weight, room) => {
      if (widthOf(value, size, weight) <= room) return value;
      let part = "";
      for (const c of value) { if (widthOf(`${part}${c}…`, size, weight) > room) break; part += c; }
      return `${part.trimEnd()}…`;
    };
    const fit = (value, x, y, size, color, weight, room = 440) => text(clip(value, size, weight, room), x, y, size, color, weight, "start");
    const rect = (x, y, w, h, fill, r = 0, stroke = "none") => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" stroke="${stroke}"/>`;

    const titleRoom = time ? 750 : 1024;
    const tail = " 쇼핑 순위";
    const headline = text(shop ? clip(String(shop), 40, 700, titleRoom - widthOf(tail, 40, 700)) + tail : subject, 28, 55, 40, ink, 700, "start");
    // 숫자와 이름의 높이는 모든 칸이 같다. 메모가 있을 때만 한 줄 더 쓴다.
    const band = counts.some((one) => one.note) ? 158 : 124;
    const boxY = 126;
    const total = `키워드 ${rows.length}개`;
    const pageX = 28 + widthOf(total, 28, 600) + 26;
    const overview = text(total, 28, 104, 28, muted, 600, "start") + text(page, pageX, 104, 28, blue, 700, "start") + (was ? text(was, pageX + widthOf(page, 28, 700) + 12, 104, 28, muted, 600, "start") : "");
    const summary = lately ? text(tally, 28, 108, 30, muted, 600, "start") : overview + rect(20.5, boxY + 0.5, 1039, band - 1, "white", 16, line) + counts.map(({ key, label, value, note }, i) => {
      const w = 1040 / counts.length;
      const x = 20 + (i + 0.5) * w;
      return (i ? rect(Math.round(x - w / 2), boxY + 20, 1, band - 40, line) : "")
        + text(String(value), x, boxY + 62, 54, value ? colors[key] : muted, 700, "middle", w - 20)
        + text(label, x, boxY + 106, 27, ink, 600, "middle", w - 20)
        + (note ? text(note, x, boxY + 139, 23, muted, 500, "middle", w - 20) : "");
    }).join("");
    const start = lately ? 118 : boxY + band;
    const pair = shots.length === 2;
    const highlights = shots.map(({ label, row, range, kind }, i) => {
      const x = 28 + i * 538;
      const end = pair ? x + 486 : 1052;
      const nameX = pair ? x : 52 + widthOf(label, 25, 600);
      const y = start + (pair ? 86 : 52);
      const room = Math.min(288, widthOf(range, 32, 700));
      return (i ? rect(540, start + 22, 1, 74, line) : "")
        + text(label, x, pair ? start + 42 : y, 25, muted, 600, "start")
        + fit(row.keyword, nameX, y, 32, ink, 700, end - nameX - room - 20)
        + text(range, end, y, 32, colors[kind], 700, "end", 288);
    }).join("");
    const top = start + (pair ? 118 : shots.length ? 82 : 24);
    // 여러 그룹을 담았고 그룹끼리 모여 있으면, 그룹이 바뀌는 자리에 이름 줄을 넣는다.
    const starts = rows.map((row, i) => !i || row.group !== rows[i - 1].group);
    const grouped = groupWord && starts.filter(Boolean).length > 1 && starts.filter(Boolean).length === new Set(rows.map((row) => row.group)).size;
    const band2 = 54;
    let y0 = top + head;
    const places = rows.map((row, i) => { if (grouped && starts[i]) y0 += band2; const at = y0; y0 += tall; return at; });
    const bottom = y0;
    if (left.length) {
      // 이름은 두 개까지, 더 많거나 길면 몇 개인지만 적는다.
      const names = left.join(", ");
      legend.push(`아직 순위가 없어 뺀 키워드${left.length > 2 || widthOf(names, 23, 600) > 680 ? ` ${left.length}개` : `: ${names}`}`);
    }
    const height = bottom + 66 + legend.length * 38;
    const footer = legend.map((part, i) => text(part, 22, bottom + 79 + i * 38, 23, muted, left.length && i === legend.length - 1 ? 600 : 500, "start", 1036)).join("");
    const badge = (made) => {
      const { kind, delta } = shownMove(made);
      const aside = Boolean(made.since);
      const color = !aside && (kind === "up" || kind === "down") ? colors[kind] : muted;
      const reference = anchor && !(made.since && made.since.label !== anchor) ? "" : referenceOf(made, period); // 멈춘 줄이 다른 날과 견준 것이면 그 날짜를 적는다
      const y = reference ? 39 : center;
      const wide = Math.abs(delta) >= 100 ? 136 : Math.abs(delta) >= 10 ? 114 : 96;
      const mark = delta ? rect(diffX - wide / 2, y - 25, wide, 50, aside ? "white" : delta > 0 ? "#eaf6f1" : "#fceeee", 25, aside ? "#c3ccda" : "none") + text(made.text, diffX, y + 12, 34, color, 700)
        : (kind === "up" || kind === "down" || (aside && kind === "flat") ? rect(diffX - 88 + (kind === "flat" ? 31 : 0), y - 25, kind === "flat" ? 114 : 176, 50, aside ? "white" : kind === "up" ? "#eaf6f1" : "#fceeee", 25, aside ? "#c3ccda" : "none") : "") + text(made.text, diffX, y + 10, made.text.length > 5 ? 23 : 27, color, 600, "middle", kind === "up" || kind === "down" ? 156 : 180);
      return mark + (reference ? text(reference, diffX, dateY, 23, muted, 500, "middle", 180) : "");
    };
    const spanWord = (row) => {
      const ranks = row.values.slice(0, 30).filter(Number.isFinite);
      const [high, low] = [Math.min(...ranks), Math.max(...ranks)];
      return row.values.slice(0, 30).includes(OUT) ? `${high}위~순위 밖` : high === low ? `${high}위` : `${high}~${low}위`;
    };
    const graph = (row) => {
      if (row.values.slice(0, 30).filter(Number.isFinite).length < 7) return text(measuredDays(row) ? daysWord(row) : NONE, graphX, center + 9, 23, muted);
      const [w, h] = [196, 54];
      const { lines, points, outs, base, last } = lineOf(row, false, w, h);
      return `<g transform="translate(${graphX - w / 2} ${41 - h / 2})">${lines.map((part) => { const path = `M${part.map((point) => point.join(",")).join(" L")}`; return part.length > 1 ? `${part.length < 4 ? "" : `<path d="${path} V${base} H${part[0][0]} Z" fill="url(#rb-fade)"/>`}<path d="${path}" stroke="${blue}" stroke-width="3" fill="none" stroke-linejoin="round" stroke-linecap="round"/>` : `<circle cx="${part[0][0]}" cy="${part[0][1]}" r="2.5" fill="${blue}"/>`; }).join("")}${outs.map((i) => { const big = i === row.base; return `<circle cx="${xAt(i, w)}" cy="${h - 4}" r="${big ? 3.3 : 1.4}" fill="white" stroke="#a8520a" stroke-width="${big ? 2 : 1.1}"/>`; }).join("")}${row.values[row.base] === OUT ? "" : `<circle cx="${points[last][0]}" cy="${points[last][1]}" r="4.25" fill="${blue}" stroke="white" stroke-width="1.5"/>`}</g>` + text(spanWord(row), graphX, dateY, 23, muted, 500, "middle", 196);
    };
    const same = new Map(); // 그룹 → 그 그룹의 줄이 모두 같은 날 것이면 그날, 아니면 -1
    if (grouped && !told) for (const row of rows) same.set(row.group, !same.has(row.group) || same.get(row.group) === row.base ? row.base : -1);
    const dateOf = (row) => [row.base > 0 && !told && !(same.get(row.group) > 0) && `${dayInfo(today - row.base).label} 순위`, row.paused && "멈춤"].filter(Boolean).join(" · ");
    const nameRoom = (row) => Math.min(440, rankX - 8 - widthOf(dateOf(row), 22, 600) - 12 - 38);
    const now = (row) => {
      if (row.base < 0) return text(row.wait, rankX, center + 10, 30, muted, 700, "end");
      const date = dateOf(row);
      const value = row.values[row.base];
      const rank = value === OUT ? text(outWord(row.depths[row.base]), rankX, date ? 51 : center + 10, 30, colors.attention, 700, "end", 138)
        : `<text x="${rankX}" y="${date ? 58 : center + 17}" text-anchor="end" font-size="50" font-weight="700" fill="${ink}">${value}<tspan font-size="30">위</tspan></text>`;
      if (!date) return rank;
      const w = widthOf(date, 22, 600) + 16;
      return rank + rect(rankX + 8 - w, dateY - 24, w, 32, "#f3f5f8", 6) + text(date, rankX, dateY, 22, muted, 600, "end");
    };
    const item = (row, i) => `${grouped && starts[i] ? `<g transform="translate(0 ${places[i] - band2})">${rect(21, 0, 1038, band2, "#f8fafc")}${rect(21, 0, 1038, 1, line)}<circle cx="45" cy="28" r="6" fill="#8894a8"/>${fit(groupWord(row.group), 62, 37, 27, ink, 700, 760)}${same.get(row.group) > 0 ? text(`모두 ${dayInfo(today - row.base).label} 순위`, 1042, 36, 24, muted, 600, "end") : ""}</g>` : ""}<g transform="translate(0 ${places[i]})">${rect(21, 0, 1038, 1, line)}${fit(row.keyword, 38, row.named ? 48 : 70, row.keyword.length > 15 ? 34 : 36, ink, 700)}${row.named ? fit(row.title, 38, 92, 30, muted, 500, nameRoom(row)) : ""}${now(row)}${badge(moves[i])}${graph(row)}</g>`;
    const heading = period === 1 || anchor ? text(anchor ? `${anchor}보다` : "하루 전보다", diffX, top + 52, 28, muted, 700) : text(word, diffX, top + 34, 28, muted, 700) + text(`(${dayInfo(today - period).label})보다`, diffX, top + 65, 25, muted, 600, "middle", 180);
    const alt = [title, tally, ...rows.map((row) => `${row.keyword} ${nowWordOf(row)}`)].join(" · ");
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" role="img" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="${font}" style="font-variant-numeric:tabular-nums"><title>${esc(alt)}</title><defs><linearGradient id="rb-fade" x1="0" x2="0" y1="0" y2="1"><stop stop-color="${blue}" stop-opacity=".15"/><stop offset="1" stop-color="${blue}" stop-opacity=".01"/></linearGradient></defs>
      ${rect(0, 0, width, height, "white")}${headline}${time ? text(`${time} 기준`, 1052, 53, 29, muted, 600, "end", 250) : ""}
      ${summary}${highlights}
      ${rect(20.5, top + 0.5, 1039, bottom - top - 1, "white", 13.5, line)}<path transform="translate(0 ${top})" d="M22 7A14 14 0 0 1 34 0H1046A14 14 0 0 1 1058 7Q1053 3 1046 3H34Q27 3 22 7Z" fill="${blue}"/>
      ${text("키워드 / 내 상품", 38, top + 52, 30, muted, 700, "start")}${text(told && rows[0].base > 0 ? `${dayInfo(today - rows[0].base).label} 순위` : "지금 순위", rankX, top + 52, 30, muted, 700, "end")}${heading}${text("30일 흐름", graphX, top + 52, 28, muted, 700)}${rows.map(item).join("")}
      ${text("네이버 쇼핑 PC · 광고 뺀 순위", 22, bottom + 41, 24, muted, 600, "start")}${sender ? text(sender, 1058, bottom + 41, 24, muted, 600, "end", 680) : ""}${footer}</svg>`;
    return { svg, width, height, title, tally, counts, count: rows.length };
  }
  // 수집 상태. 단추에는 오늘 몇 개를 쟀는지, 펼치면 남은 것의 이름을 적는다. 주황 점은 정말 늦었을 때만 켠다.
  function statusOf(trackers, workerState, failed, late, now = Date.now()) {
    const active = trackers.filter((tracker) => tracker.status !== "paused" && tracker.status !== "completed");
    const left = active.filter((tracker) => { const at = Date.parse(tracker.lastCheckedAt || ""); return !(at <= now + AHEAD && dayNo(at) >= dayNo(now)); });
    const [broken, slow] = [active.filter((tracker) => failed(tracker)), active.filter((tracker) => late(tracker))];
    const names = (list) => `${list.slice(0, 3).map((tracker) => esc(tracker.keyword)).join(", ")}${list.length > 3 ? ` 외 ${list.length - 3}개` : ""}`;
    const line = (words) => `<p class="rb-status-line">${words}</p>`;
    const at = Math.max(0, ...active.map((tracker) => Date.parse(tracker.lastCheckedAt || "")).filter((one) => one <= now + AHEAD));
    const last = at ? `마지막으로 잰 때 <b>${dayInfo(dayNo(at)).label} ${clock(at)}</b> · ` : "";
    const start = `${START_HOUR < 5 ? "새벽" : "아침"} ${START_HOUR}시`;
    if (workerState === "stopped") return { text: "순위 확인을 멈춤", tone: "error", panel: line(`${last}다시 켜면 ${start}부터 차례로 재요`) };
    if (workerState === "stalled") return { text: "자동 수집이 멈췄어요", tone: "error", panel: line(`${last}${left.length ? `오늘 못 잰 것 ${left.length}개 · ` : ""}순위를 재는 PC가 켜져 있는지 봐 주세요`) };
    if (workerState === "verification") return { text: "시험으로 1개 재는 중", tone: "warn", panel: line(`다시 켜기 전에 키워드 1개로 시험하는 중이에요`) };
    if (workerState === "cooldown") return { text: "네이버 접속 제한으로 쉬는 중", tone: "warn", panel: line(`${last}잠시 쉬었다가 다시 재요`) };
    const early = left.length === active.length && Math.floor((now + KST) % DAY / 3600000) < START_HOUR;
    const panel = line([!early && left.length && `아직 안 잰 것: <b>${names(left)}</b>`, broken.length && `수집 오류: <b>${names(broken)}</b>`, active.length ? `매일 ${start}부터 약 ${GAP_MIN}분에 하나씩 재요` : "재는 키워드가 없어요"].filter(Boolean).join(" · "));
    if (broken.length) return { text: `수집 오류 ${broken.length}개`, tone: "error", panel };
    if (slow.length) return { text: `${slow.length}개가 늦어지고 있어요`, tone: "warn", panel };
    const count = active.length - left.length;
    let done = !active.length ? "재는 키워드 없음" : early ? `${start}부터 재요` : left.length ? `오늘 ${active.length}개 중 ${count}개 쟀어요` : `오늘 ${active.length}개 모두 쟀어요`;
    // 끝나는 때는 어림이다: 여는 시간 안이고, 오늘 잰 것이 있고, 남은 것의 차례가 모두 오늘일 때만 말한다.
    // 남은 것의 다음 차례(nextCheckAt)를 알면 그보다 이르게 말하지 않는다. 내일로 미뤄진 것이 있거나 시각이 이상하면(미래 기록) 말하지 않는다.
    if (count && left.length && dayNo(at) === dayNo(now) && at <= now) {
      const gap = GAP_MIN * 60000;
      const midnight = dayNo(now) * DAY - KST;
      const [open, cutoff] = [midnight + START_HOUR * 3600000, midnight + (23 * 60 + 40) * 60000];
      // 차례를 아는 것은 그 시각순으로, 모르는 것(0)은 지금 바로인 것으로 놓고 하나씩 이어 센다: 앞의 것 10분 뒤와 제 차례 가운데 늦은 쪽.
      const nexts = left.map((tracker) => Date.parse(tracker.nextCheckAt || "")).map((next) => (Number.isFinite(next) ? next : 0)).sort((a, b) => a - b);
      if (now >= open && now < cutoff && nexts.every((next) => next < cutoff)) {
        let turn = Math.max(now, at + gap);
        let last = turn;
        for (const next of nexts) { last = Math.max(turn, next); turn = last + gap; }
        const rounded = Math.ceil(last / gap) * gap;
        if (rounded <= cutoff) done += ` · 나머지 ${clock(rounded)}쯤`;
      }
    }
    return { text: done, tone: "ok", panel };
  }
  // 화면에 지금 보이는 비교할 날로 그림을 만든다. 돌려주는 값: { svg, width, height }
  function reportOf(card, trackers, shop) {
    const view = views.get(card);
    if (!view) return null;
    if (view.probe) { view.shop = shop; return null; }
    if (view.pinned) return view.pinned; // 복사하지 못해 파일로 남길 때: 누른 순간의 그림 그대로
    const title = view.groupTitle || shop;
    delete view.groupTitle;
    const ids = new Set(trackers.map((tracker) => String(tracker.id)));
    const order = view.shown.concat(view.rows.filter((row) => !view.shown.includes(row)));
    return report(order.filter((row) => ids.has(row.id)), view.state.period, view.today, title, (name) => (view.env.isDefaultGroup(name) ? "그 밖의 상품" : view.env.groupLabel(name)), senderOf());
  }

  async function pngOf({ svg, width, height }) {
    const image = new Image();
    const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }));
    let timeout;
    try {
      await new Promise((resolve, reject) => {
        timeout = global.setTimeout(() => reject(new Error("image load timeout")), 8000);
        image.onload = resolve;
        image.onerror = reject;
        image.src = url;
      });
      const canvas = global.document.createElement("canvas");
      // 긴 그림은 2배로 그리면 메모리를 많이 쓴다: 넓이가 크면 1배로 그린다.
      const scale = width * height * 4 > 24_000_000 ? 1 : 2;
      canvas.width = width * scale;
      canvas.height = height * scale;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("canvas context missing");
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      return new Promise((resolve, reject) => {
        canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("image export failed")), "image/png");
      });
    } finally {
      global.clearTimeout(timeout);
      image.onload = image.onerror = null;
      URL.revokeObjectURL(url);
    }
  }
  // title: 그림 제목에 쓸 그룹 이름. from: 그룹 줄에서 누른 단추(결과를 그 자리에 잠깐 적는다).
  // 그림은 누른 순간의 것으로 바로 확정하고, 클립보드에 쓰는 것만 차례로 한다: 기다리는 사이 비교할 날 · 순위 · 고른 것이 바뀌어도 누른 그림이 나간다.
  // 끝나기 전에 같은 것을 또 누르면 하나로 치고, 다른 것을 누르면 앞의 것이 끝난 뒤 쓴다(마지막에 누른 그림이 클립보드에 남는다).
  function copyPicture(view, trackers, { title = "", from = null } = {}) {
    const key = [senderOf(), ...trackers.map((tracker) => tracker.id)].join(); // 이름을 바꿔 다시 누른 것은 다른 그림이다
    const before = copying.get(view.card);
    if (before && before.view === view && before.key === key) return before.done;
    const made = trackers.length > 60 ? null : reportOf(view.card, trackers, title || shopOf(view, trackers));
    const run = () => copyNow(view, trackers, made, title, from);
    const mine = { view, key, done: before ? before.done.then(run) : run() };
    copying.set(view.card, mine);
    return mine.done.finally(() => { if (copying.get(view.card) === mine) copying.delete(view.card); });
  }
  async function copyNow(view, trackers, made, title, from) {
    const { card } = view;
    const notify = (message, warn, short) => {
      // 파일 저장이 끝나면 페이지가 상단 문구를 바꾼다. 스크롤 중에도 복사 결과를 확인할 수 있게 한다.
      const result = card.querySelector("[data-rb-pick-result]");
      if (result) result.textContent = message;
      const words = from && from.querySelector("span");
      if (words && short) {
        // 이어서 또 눌러도 처음 이름으로 돌아오게, 이름은 처음 한 번만 적어 둔다.
        from.rbWords = from.rbWords || [...words.childNodes];
        words.textContent = short;
        from.classList.remove("is-warn", "is-done");
        from.classList.add(warn ? "is-warn" : "is-done");
        global.clearTimeout(from.rbTimer);
        from.rbTimer = global.setTimeout(() => { words.replaceChildren(...from.rbWords); from.classList.remove("is-warn", "is-done"); }, 2400);
      }
      const status = card.querySelector("[data-rank-status]");
      if (!status) return;
      status.classList.toggle("is-warn", warn);
      status.classList.toggle("is-ok", !warn);
      status.textContent = message;
    };
    if (!made) {
      notify("한 그림에 60개까지 담을 수 있습니다. 골라서 나눠 저장해 주세요.", true, "60개까지");
      return;
    }
    try {
      if (!global.navigator?.clipboard?.write || !global.ClipboardItem) throw new Error("clipboard unavailable");
      // PNG를 기다리기 전에 클릭 안에서 바로 쓰기를 시작한다.
      const png = pngOf(made);
      png.catch(() => {}); // 권한이 먼저 거절되면 클립보드가 이 Promise를 읽지 않을 수 있다.
      await global.navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
      // 그사이 고른 것이 바뀌었으면 무엇이 복사됐는지 헷갈리지 않게 적는다.
      notify(views.get(card) === view ? "그림을 복사했어요. 카카오톡에 붙여 넣으세요" : `조금 전에 고른 ${trackers.length}개를 복사했어요`, false, "복사했어요");
    } catch {
      // 기다리는 사이 화면을 다시 그렸으면(순위가 바뀌었거나 비교할 날 · 고른 줄을 바꿨으면) 누를 때와 다른 그림을 저장하지 않는다.
      if (views.get(card) !== view) { notify("화면이 바뀌어 복사하지 못했어요. 다시 눌러 주세요", true, "다시 눌러요"); return; }
      view.pinned = made;
      try { saveTitled(view, trackers, title); } finally { delete view.pinned; }
      notify("복사하지 못해 파일로 저장해요", true, "파일로 저장");
    }
  }

  global.MiRankBoard = { render, reportOf, statusOf, senderOf, seriesOf, forget, FILTERS, PERIODS, SORTS, icon, test: { todayOf, historyOf, renamedOf, rowOf, rankCell, moveCell, flowCell, legendOf, compare, summarize, wants, sortRows, report, latestWords, lastDay, dayInfo, dayNo, deepLook, statistics, outWord, OUT, NONE, STALE, LATE, WHOLE } };
})(typeof window === "undefined" ? globalThis : window);
