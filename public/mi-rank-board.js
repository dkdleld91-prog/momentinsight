/*!
 * 모먼트 인사이트 · 쇼핑 순위 목록 화면(N 30일) — 2026-12-30, 시안 13판
 *
 * 그리기만 하는 파일이다. 관리자(admin.html)와 광고주(client.html)가 함께 쓴다.
 * - 목록 읽기 · 저장 · 순서 · 그룹 · 삭제 · 갱신은 하지 않는다. 페이지의 initRankTracking 이 카드 안의
 *   data-rank-* 단추를 받아 처리하므로, 여기서는 그 단추를 어디에 어떻게 놓을지만 정한다.
 * - 여기서만 쓰는 단추는 data-rb-* 로 적는다(두 이름이 섞이지 않게).
 * - 네이버나 서버로 아무것도 보내지 않는다. 받은 30일 기록만으로 셈한다.
 */
(function (global) {
  "use strict";

  const DAY = 86400000;
  const KST = 9 * 3600000;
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
    return { tracker, id: String(tracker.id), keyword: String(tracker.keyword || ""), ...titleOf(tracker, env), mall: env.mall(tracker), group: env.groupName(tracker), failed: Boolean(env.failed(tracker)), paused: tracker.status === "paused" || tracker.status === "completed", wait: waitWord(env, tracker.status === "paused" || tracker.status === "completed"), renamed: renamedOf(tracker, today, now), ...history };
  }
  // 없는 날을 다른 날로 채우지 않는다. '300위 밖'은 301위로 셈하지 않는다.
  // 한쪽이 '80위까지만 본 날'이고 다른 쪽이 250위이면 오르내림을 알 수 없다: 견주지 않는다.
  const periodWord = (period) => PERIODS.find(([n]) => n === period)[1];
  function compare(row, period) {
    const word = periodWord(period);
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
    if (before === NONE) return made(now === OUT ? "attention" : "missing", "기록 없음");
    if (now === OUT && before === OUT) return made("attention", `${word}에도 밖`);
    // 오늘 본 데보다 깊은 순위였으면 떨어졌는지 알 수 없다. 그때 순위만 적고 '순위 밖'으로 센다.
    if (now === OUT) return before > nowDepth ? made("attention", `${word} ${before}위`) : made("down", nowDepth === WHOLE ? "검색에서 빠짐" : `${nowDepth}위 밖으로`, null, moved(nowDepth, row.base, before));
    if (before === OUT) return now > beforeDepth ? made("missing", `${word} ${outWord(beforeDepth)}`) : made("up", beforeDepth === WHOLE ? "검색에 나옴" : `${beforeDepth}위 안으로`, null, moved(beforeDepth, back, now));
    const delta = before - now;
    return delta > 0 ? made("up", `▲ ${delta}`, delta) : delta < 0 ? made("down", `▼ ${-delta}`, delta) : made("flat", "그대로", 0);
  }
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
      if (made.kind === "stale" || made.kind === "unmeasured") continue;
      const first = (value) => Number.isFinite(value) && value <= PAGE;
      if (first(made.now)) out.inside += 1;
      if (first(made.before)) out.previous += 1;
      const back = period === 1 ? row.base + 1 : period;
      out.compared = out.compared !== false && made.before !== NONE && (day === null || day === back);
      day = back;
      if (made.now === NONE || made.before === NONE) continue;
      if (row.base !== newest) continue; // 오늘 못 잰 줄의 움직임은 다른 날의 것이다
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
    trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5m4-5v5", plot: "M4 4v16h16M7 15l4-5 3 3 5-7"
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
    if (!ranked || (!large && ranked < 7)) return `<div class="rb-short">${measuredDays(row) ? `기록 ${measuredDays(row)}일째` : row.wait}</div>`;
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
        ${lines.map((line) => { const path = line.map((point) => point.join(",")).join(" "); return `<polygon points="${line[0][0]},${base} ${path} ${line[line.length - 1][0]},${base}" fill="url(#${id})"/><polyline class="rb-trace${animate ? " is-draw" : ""}" pathLength="1" points="${path}" fill="none" stroke="currentColor" stroke-width="${large ? 2.5 : 2}" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>`; }).join("")}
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
  function rankCell(row, today, env = {}) {
    if (row.base < 0) return `<span class="rb-now is-wait">${row.wait}</span>`;
    const value = row.values[row.base];
    const last = row.readings[row.base][row.readings[row.base].length - 1];
    // 마지막 확인이 실패했어도 앞서 잰 순위와 그 날짜는 그대로 보여 주고, 날짜만 빨갛게 한다(까닭은 상태 단추와 펼친 곳).
    // 모두 멈춰 있어 날짜가 같으면 머리글에 한 번만 적는다(휴대폰은 머리글이 없어 줄에 남긴다).
    const broken = row.failed && !env.idle && row.base > 0;
    const day = row.base ? `<small class="rb-asof${broken ? " is-fail" : ""}${env.idle && row.base === env.newest ? " is-same" : ""}" title="${broken ? `마지막 확인이 실패했어요. ${dayInfo(today - row.base).label} 순위예요` : "마지막으로 잰 날"}">${dayInfo(today - row.base).label}${broken ? " · 오늘 못 잼" : ""}</small>` : "";
    const option = last.option ? '<small class="rb-asof" title="그룹상품 옵션 상품번호로 잡힌 순위" data-rank-export-omit>옵션</small>' : "";
    return value === OUT ? `<span class="rb-now is-out">${outWord(row.depths[row.base])}${day}</span>` : `<span class="rb-now"><span><b>${value}</b><i>위</i></span>${day}${option}</span>`;
  }
  // 1주 전 · 4주 전과 견줄 때만 그때 순위를 아랫줄에 적는다(하루 전 순위는 바로 옆 칸에 있다).
  const hasReference = (made, period) => period !== 1 && ["up", "down", "flat"].includes(made.kind);
  function moveCell(row, period, today) {
    const made = compare(row, period);
    const label = `${headingOf(period, today)} ${made.text}`;
    const reference = hasReference(made, period) ? `<small>${periodWord(period)} ${made.beforeWord}</small>` : "";
    return `<span class="rb-move"><b class="rb-delta is-${made.kind}${made.delta ? "" : " is-words"}" title="${esc(label)}" aria-label="${esc(label)}">${made.text}</b>${reference}</span>`;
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
  function rowHtml(row, view, animate) {
    const { state, env, today } = view;
    const open = state.open.has(row.id);
    const picked = env.selected.has(row.id);
    const url = env.productUrl(row.tracker);
    const name = `<span class="rb-title">${esc(row.title)}</span>${row.mall ? `<span class="rb-seller">${esc(row.mall)}</span>` : ""}`;
    const full = `${row.title}${row.mall ? ` (${row.mall})` : ""}`;
    return `<article class="rb-row mi-rank-tracker-card${row.failed && !env.idle && row.base > 0 ? " is-late" : ""}${open ? " is-open" : ""}${picked ? " is-picked" : ""}${row.paused ? " is-paused" : ""}" data-rank-tracker-id="${esc(row.id)}">
      <div class="rb-line rb-grid" data-rb-line>
        <div class="rb-controls">${state.sort === "manual" ? `<span class="rb-handle" draggable="true" data-rank-drag title="끌어서 순서 변경" aria-label="${esc(row.keyword)} 순서 변경">${grip}</span>` : ""}<label class="rb-check"><input type="checkbox" data-rank-select value="${esc(row.id)}"${picked ? " checked" : ""} aria-label="${esc(row.keyword)} 선택"></label></div>
        <div class="rb-id"><h3><a href="${esc(env.keywordUrl(row.keyword))}" target="_blank" rel="noopener noreferrer" title="${esc(row.keyword)} 네이버 쇼핑에서 열기">${esc(row.keyword)}</a>${env.volumeHtml(row.tracker)}</h3>
          ${url ? `<a class="rb-name" href="${esc(url)}" target="_blank" rel="noopener noreferrer" title="${esc(full)}">${name}${icon("out", 14)}</a>` : `<span class="rb-name" title="${esc(full)}">${name}</span>`}</div>
        ${rankCell(row, today, env)}${moveCell(row, state.period, today)}
        <div class="rb-spark">${row.failed && row.base < 0 && !env.idle ? `<div class="rb-hint is-fail"><span>${esc(env.failText(row.tracker))}</span></div>` : flowCell(row, today, env, animate)}</div>
        <div class="rb-recent">${recentCells(row, today)}</div>
        <button type="button" class="rb-open" data-rb-open aria-expanded="${open}" aria-label="${esc(row.keyword)} 30일 상세">${icon("chev", 20)}</button>
      </div>${open ? details(row, today, env) : ""}</article>`;
  }
  function groupHtml(name, rows, total, view, animate) {
    const { state, env } = view;
    const folded = env.collapsed.has(name);
    const picked = rows.filter((row) => env.selected.has(row.id)).length;
    return `<section class="rb-group${folded ? " is-folded" : ""}" data-rank-group-section data-rank-group-name="${esc(name)}"><header class="rb-group-head">
      <label class="rb-check"><input type="checkbox" data-rank-group-select="${esc(name)}"${picked && picked === rows.length ? " checked" : ""}><span>전체 선택</span></label>
      <h3><span class="rb-dot">${esc(env.groupLabel(name))}</span><small>${rows.length === total ? total : `${total}개 중 ${rows.length}개`}</small></h3>
      <button type="button" class="rb-fold" data-rank-group-toggle="${esc(name)}" aria-expanded="${!folded}" aria-label="${esc(env.groupLabel(name))} 그룹 ${folded ? "펼치기" : "접기"}">${icon("chev", 16)}</button></header>
      ${folded ? "" : rows.map((row) => rowHtml(row, view, animate)).join("")}</section>`;
  }

  // ── 목록 ──
  const states = new WeakMap();
  const views = new WeakMap();
  function stateOf(card) {
    if (!states.has(card)) states.set(card, { period: 1, sort: "manual", open: new Set(), edit: false, drawn: new Set() });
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
  function drawTools(card, view) {
    const { state, rows, shown, matching, mode, today } = view;
    const word = periodWord(state.period);
    const count = (kind) => matching.filter((row) => compare(row, state.period).kind === kind).length;
    // 색 칸 세 개에 들지 않은 것. 휴대폰에서는 자리가 좁아 합쳐서 적는다.
    const rest = [["그대로", count("flat")], [waitWord(view.env), count("unmeasured")], ["그 밖", count("missing") + count("stale")]].filter(([, n]) => n);
    const left = rest.reduce((sum, [, n]) => sum + n, 0);
    const small = {
      all: left ? `<span class="rb-wide">${(rest.length > 2 ? [rest[0], ["그 밖", left - rest[0][1]]] : rest).map(([name, n]) => `${name} ${n}`).join(" · ")}</span><span class="rb-narrow">${rest.length > 1 ? "그 밖" : rest[0][0]} ${left}</span>` : "",
      attention: "떨어진 것 빼고"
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
    put(card, "[data-rb-overview]", lately ? `<strong>${lately} 뒤로 새 순위가 없어요</strong>` : shown.length && shown.every((row) => row.base < 0) ? "<strong>30일 안에 잰 순위가 없어요</strong>" : rows.length ? `<strong>첫 쪽<span class="rb-wide">(40위)</span> 안 ${inside}개</strong>${compared ? ` <small>${word} ${previous}개</small>` : ""}${first ? `<small class="rb-lost"><i>첫 쪽에서 밀려남: </i><b>${esc(first.row.keyword)}</b> <span>${first.before}→${first.nowWord}${dropped.length > 1 ? ` 외 ${dropped.length - 1}개` : ""}${entered ? ` · 들어온 것 ${entered}개` : ""}</span></small>` : ""}` : "");
    card.classList.toggle("is-editing", state.edit);
    card.classList.toggle("is-sorted", state.sort !== "manual");
    card.classList.toggle("is-empty", !rows.length);
    const edit = card.querySelector("[data-rb-edit]");
    if (edit) { edit.setAttribute("aria-pressed", String(state.edit)); edit.innerHTML = state.edit ? `${icon("check", 16)}완료` : `${icon("edit", 16)}편집`; }
    const latest = Math.max(0, ...rows.map((row) => (row.base < 0 ? 0 : row.readings[row.base][row.readings[row.base].length - 1].at)));
    put(card, "[data-rb-latest]", latestWords(latest, today, rows.length, view.env.idle || view.env.resting || rows.every((row) => row.paused)));
    put(card, ".rb-lead", view.env.idle ? "광고 뺀 순위" : "광고 빼고 · 매일 자동으로 재요");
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
    const view = { card, node, env, state, rows, matching, shown, mode: env.mode, today, trackers };
    views.set(card, view);
    drawTools(card, view);
    const animate = shown.some((row) => !state.drawn.has(row.id));
    const flat = state.sort !== "manual";
    const names = flat ? [] : [...new Set(shown.map((row) => row.group))].sort((a, b) => env.isDefaultGroup(a) - env.isDefaultGroup(b));
    node.innerHTML = env.bulkBar + (shown.length ? `<div class="rb-table">${columns(state.period, today, env)}${flat ? shown.map((row) => rowHtml(row, view, animate)).join("") : names.map((name) => groupHtml(name, shown.filter((row) => row.group === name), rows.filter((row) => row.group === name).length, view, animate)).join("")}</div>` : blank(!rows.length));
    // 그룹의 일부만 골랐을 때의 '–' 표시
    node.querySelectorAll("[data-rank-group-select]").forEach((box) => {
      const inside = shown.filter((row) => row.group === box.getAttribute("data-rank-group-select"));
      const on = inside.filter((row) => env.selected.has(row.id)).length;
      box.indeterminate = on > 0 && on < inside.length;
    });
    shown.forEach((row) => state.drawn.add(row.id));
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

  // ── 누르는 것 ── 카드에 한 번만 붙인다. data-rank-* 는 페이지가 받는다.
  function bind(card) {
    if (card.dataset.rbBound) return;
    card.dataset.rbBound = "1";
    card.addEventListener("click", (event) => {
      const at = (selector) => event.target.closest(selector);
      const view = views.get(card);
      const state = stateOf(card);
      if (at("[data-rb-entry-close], [data-rb-add], [data-rb-guide]")) state.opened = false; // 사람이 직접 열고 닫은 등록 칸
      const period = at("[data-rb-period]");
      if (period) { state.period = Number(period.dataset.rbPeriod); redraw(card); return; }
      if (at("[data-rb-edit]")) {
        state.edit = !state.edit;
        if (!state.edit && view) view.env.clearSelection();
        redraw(card);
        return;
      }
      const tools = at("[data-rb-tools]");
      if (tools) { const name = `is-${tools.dataset.rbTools}`; const open = card.classList.toggle(name); tools.setAttribute("aria-expanded", String(open)); if (open && name === "is-find") card.querySelector("[data-rank-filter-search]").focus(); return; }
      if (at("[data-rb-add]")) { state.guided = ""; entry(card, true, true); return; }
      if (at("[data-rb-entry-close]")) { entry(card, false, true); return; }
      if (at("[data-rb-status]")) { const button = at("[data-rb-status]"); const panel = card.querySelector("[data-rb-status-panel]"); panel.hidden = !panel.hidden; button.setAttribute("aria-expanded", String(!panel.hidden)); return; }
      if (at("[data-rb-guide]")) { entry(card, true, true); const row = at("[data-rank-tracker-id]"); const found = row && view && view.rows.find((one) => one.id === row.getAttribute("data-rank-tracker-id")); const key = card.querySelector("[data-rank-keyword]"); const url = card.querySelector("[data-rank-url]"); if (found && key) { if (state.guided !== found.id) url.value = ""; state.guided = found.id; key.value = found.keyword; key.setAttribute("data-synced-keyword", "false"); url.focus(); } card.querySelector("[data-rb-entry]").scrollIntoView({ block: "center" }); return; }
      if (at("[data-rb-save]")) {
        // 고른 것이 있으면 고른 것만, 없으면 화면에 펼쳐진 것만 담는다. 접어 둔 그룹은 담지 않는다.
        if (!view) return;
        const picked = view.rows.filter((row) => state.edit && view.env.selected.has(row.id));
        view.env.save((picked.length ? picked : view.shown.filter((row) => state.sort !== "manual" || !view.env.collapsed.has(row.group))).map((row) => row.tracker));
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
    card.addEventListener("input", (event) => { if (event.target.matches("[data-rank-keyword],[data-rank-url]")) stateOf(card).guided = ""; });
    card.addEventListener("change", (event) => {
      const sort = event.target.closest("[data-rb-sort]");
      if (!sort) return;
      stateOf(card).sort = sort.value;
      redraw(card);
    });
    card.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || event.isComposing) return;
      const panel = card.querySelector("[data-rb-entry]");
      if (panel && !panel.hidden && panel.contains(event.target) && views.get(card) && views.get(card).rows.length) entry(card, false, true);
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

  // ── 보내는 그림 ── 화면의 표를 찍지 않고 같은 기록으로 새로 그린다(폭 1080, 휴대폰에서 읽히는 글자).
  function report(chosen, all, period, today, shop) {
    const word = periodWord(period);
    // 아직 못 잰 것은 빈 줄이 되므로 그림에서 빼고 아래에 이름만 적는다.
    const measured = chosen.filter((row) => row.base >= 0);
    const rows = measured.length ? measured : chosen;
    // 셈은 가장 최근에 잰 줄끼리만 한다. 그날 못 잰 줄은 그림에 날짜와 함께 남기고 셈에서 뺐다고 적는다.
    const newest = newestOf(rows);
    const fresh = rows.filter((row) => row.base === newest && row.base <= STALE);
    const { rise, fall, inside, previous, compared } = summarize(fresh, period);
    // 화면 위의 세 칸과 같은 기준으로 센다: 26위에서 80위 밖으로 나간 것은 '떨어진 것'이다.
    const kinds = fresh.map((row) => compare(row, period).kind);
    const count = (kind) => kinds.filter((one) => one === kind).length;
    const old = rows.length - fresh.length;
    const lately = lastDay(rows, today);
    const tally = lately ? `${lately} 뒤로 새 순위가 없어요 · 그때까지의 순위` : [`첫 쪽(40위) 안 ${inside}개${compared ? `(${word} ${previous}개)` : ""}`, `오른 것 ${count("up")}`, `떨어진 것 ${count("down")}`, count("attention") && `순위 밖 ${count("attention")}${fresh.some((row) => compare(row, period).kind === "down" && row.values[row.base] === OUT) ? "(떨어진 것 빼고)" : ""}`, count("flat") && `그대로 ${count("flat")}`, old && measured.length && `지난 기록 ${old}(셈에서 뺌)`].filter(Boolean).join(" · ");
    const shots = [rise, fall].filter(Boolean);
    // 고르지 않은 키워드 이름은 받는 사람에게 보일 까닭이 없다. 고른 것 가운데 아직 못 잰 것만 이름을 적는다.
    const left = chosen.filter((row) => !rows.includes(row)).map((row) => row.keyword);
    const outside = rows.find((row) => row.base >= 0 && row.values[row.base] === OUT && row.depths[row.base] !== WHOLE);
    const drawn = rows.filter((row) => row.values.slice(0, 30).filter(Number.isFinite).length >= 7); // 흐름 그림을 그리는 줄
    // 기록이 시작된 뒤에 빈 날이 있으면 선이 끊겨 보인다.
    const broken = drawn.some((row) => { const month = row.values.slice(row.base, 30); return month.lastIndexOf(NONE) > 0 && month.slice(month.indexOf(NONE)).some((value) => value !== NONE); });
    const legend = [outside && keyWords(outside.depths[outside.base]), drawn.some((row) => row.values.slice(0, 30).includes(OUT)) && "○ = 순위 밖인 날", broken && "○ 없이 끊긴 곳 = 재지 않은 날"].filter(Boolean).join(" · ");
    const footer = left.length ? `아직 순위가 없어 뺀 키워드: ${left.slice(0, 2).join(", ")}${left.length > 2 ? ` 외 ${left.length - 2}개` : ""}` : "";
    const latest = Math.max(0, ...rows.map((row) => (row.base < 0 ? 0 : row.readings[row.base][row.readings[row.base].length - 1].at)));
    const title = `${shop ? `${shop} ` : ""}쇼핑 순위${latest ? ` · ${dayInfo(dayNo(latest)).label} ${clock(latest)}` : ""}`;
    const [head, tall, width] = [82, 116, 1080];
    const [ink, muted, line, blue] = ["#15223a", "#536178", "#dfe5ef", "#2764e7"];
    const [labelWidth, rankX, diffX, graphX, center] = [488, 664, 750, 932, tall / 2];
    const font = "-apple-system, BlinkMacSystemFont, Apple SD Gothic Neo, Malgun Gothic, 맑은 고딕, Segoe UI, sans-serif";
    const brush = global.document && global.document.createElement("canvas").getContext("2d");
    const widthOf = (value, size, weight) => { if (!brush) return [...value].reduce((sum, c) => sum + size * (c === " " ? 0.32 : /[\x20-\x7e]/.test(c) ? 0.62 : 1), 0); brush.font = `${weight} ${size}px ${font}`; return brush.measureText(value).width; };
    // 셈 줄: 한 줄에 들어가는 가장 큰 글자로, 그래도 길면 두 줄로 나눈다.
    const roomy = (list, sizes) => sizes.find((one) => list.every((part) => widthOf(part, one, 600) <= 1024));
    const words = tally.split(" · ");
    const half = Math.ceil(words.length / 2);
    const tallies = roomy([tally], [36, 31, 26]) ? [tally] : [words.slice(0, half).join(" · "), words.slice(half).join(" · ")];
    const size = roomy(tallies, tallies.length > 1 ? [30, 26] : [36, 31, 26]) || 23;
    const start = 146 + (tallies.length - 1) * 40;
    const top = start + shots.length * 48;
    const bottom = top + head + tall * rows.length;
    const height = bottom + 66 + (legend ? 38 : 0) + (footer ? 41 : 0);
    const text = (value, x, y, size, color = ink, weight = 600, anchor = "middle") => `<text x="${x}" y="${y}" font-size="${size}" fill="${color}" font-weight="${weight}" text-anchor="${anchor}">${esc(value)}</text>`;
    const fit = (value, x, y, size, color, weight, room = labelWidth) => {
      let now = value;
      if (widthOf(now, size, weight) > room) { let part = ""; for (const c of now) { if (widthOf(`${part}${c}…`, size, weight) > room) break; part += c; } now = `${part.trimEnd()}…`; }
      return text(now, x, y, size, color, weight, "start");
    };
    const rect = (x, y, w, h, fill, r = 0, stroke = "none") => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" stroke="${stroke}"/>`;
    const badge = (row) => {
      const made = compare(row, period);
      const color = made.kind === "up" ? "#007357" : made.kind === "down" ? "#b82b30" : muted;
      const reference = hasReference(made, period) ? `${word} ${made.beforeWord}` : "";
      const y = !reference ? center : made.delta ? 37 : 42;
      const wide = Math.abs(made.delta) >= 100 ? 136 : Math.abs(made.delta) >= 10 ? 114 : 96;
      const words = made.text;
      return (made.delta ? rect(diffX - wide / 2, y - 25, wide, 50, made.delta > 0 ? "#eaf6f1" : "#fceeee", 25) + text(words, diffX, y + 12, 34, color, 700) : text(words, diffX, y + 10, words.length > 5 ? 22 : 27, color)) + (reference ? text(reference, diffX, made.delta ? 96 : 84, reference.length > 9 ? 19 : 23, muted, 500) : "");
    };
    const graph = (row) => {
      if (row.values.slice(0, 30).filter(Number.isFinite).length < 7) return text(measuredDays(row) ? `기록 ${measuredDays(row)}일째` : NONE, graphX, center + 9, 23, muted);
      const [w, h] = [204, 54];
      const { lines, points, outs, base, last } = lineOf(row, false, w, h);
      return `<g transform="translate(${graphX - w / 2} ${center - h / 2})">${lines.map((part) => { const path = `M${part.map((point) => point.join(",")).join(" L")}`; return part.length > 1 ? `<path d="${path} V${base} H${part[0][0]} Z" fill="url(#rb-fade)"/><path d="${path}" stroke="${blue}" stroke-width="3" fill="none" stroke-linejoin="round" stroke-linecap="round"/>` : `<circle cx="${part[0][0]}" cy="${part[0][1]}" r="2.5" fill="${blue}"/>`; }).join("")}${outs.map((i) => { const big = i === row.base; return `<circle cx="${xAt(i, w)}" cy="${h - 4}" r="${big ? 3.3 : 1.4}" fill="white" stroke="#a8520a" stroke-width="${big ? 2 : 1.1}"/>`; }).join("")}${row.values[row.base] === OUT ? "" : `<circle cx="${points[last][0]}" cy="${points[last][1]}" r="4.25" fill="${blue}" stroke="white" stroke-width="1.5"/>`}</g>`;
    };
    const now = (row) => {
      if (row.base < 0) return text(row.wait, rankX, center + 10, 30, muted, 700, "end");
      const value = row.values[row.base];
      const day = row.base ? text(`${dayInfo(today - row.base).label} 기준`, rankX, center + 44, 22, muted, 500, "end") : "";
      return (value === OUT ? text(outWord(row.depths[row.base]), rankX, center + 10, 30, "#a8520a", 700, "end") : `<text x="${rankX}" y="${center + (day ? 10 : 17)}" text-anchor="end" font-size="50" font-weight="700" fill="${ink}">${value}<tspan font-size="30">위</tspan></text>`) + day;
    };
    const item = (row, i) => `<g transform="translate(0 ${top + head + i * tall})">${rect(21, 0, 1038, 1, line)}${fit(row.keyword, 38, 48, row.keyword.length > 15 ? 34 : 36, ink, 700)}${row.named ? fit(row.title, 38, 92, 30, muted, 500) : ""}${now(row)}${badge(row)}${graph(row)}</g>`;
    const heading = period === 1 ? text("하루 전보다", diffX, top + 52, 28, muted, 700) : text(word, diffX, top + 34, 28, muted, 700) + text(`(${dayInfo(today - period).label})보다`, diffX, top + 65, 26, muted, 700);
    const alt = [title, tally, ...rows.map((row) => `${row.keyword} ${nowWordOf(row)}`)].join(" · ");
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" role="img" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="${font}" style="font-variant-numeric:tabular-nums"><title>${esc(alt)}</title><defs><linearGradient id="rb-fade" x1="0" x2="0" y1="0" y2="1"><stop stop-color="${blue}" stop-opacity=".15"/><stop offset="1" stop-color="${blue}" stop-opacity=".01"/></linearGradient></defs>
      ${rect(0, 0, width, height, "white")}${fit(title, 28, 55, 40, ink, 700, 1024)}${tallies.map((part, i) => text(part, 28, 109 + i * 40, size, ink, 600, "start")).join("")}
      ${shots.map(({ label, row, range, kind }, i) => text(label, 28, start + 19 + i * 48, 30, muted, 500, "start") + fit(row.keyword, 326, start + 19 + i * 48, 34, ink, 700, 470) + text(range, 1052, start + 19 + i * 48, 34, kind === "up" ? "#007357" : "#b82b30", 700, "end")).join("")}
      ${rect(20.5, top + 0.5, 1039, bottom - top - 1, "white", 13.5, line)}<path transform="translate(0 ${top})" d="M22 7A14 14 0 0 1 34 0H1046A14 14 0 0 1 1058 7Q1053 3 1046 3H34Q27 3 22 7Z" fill="${blue}"/>
      ${text("키워드 / 내 상품", 38, top + 52, 30, muted, 700, "start")}${text("지금 순위", rankX, top + 52, 30, muted, 700, "end")}${heading}${text("30일 흐름", graphX, top + 52, 28, muted, 700)}${rows.map(item).join("")}
      ${text(`${word}과 비교 · ${rows.length < all.length ? `${all.length}개 가운데 ${rows.length}개` : `키워드 ${rows.length}개`}`, 22, bottom + 41, 24, muted, 600, "start")}${text("네이버 쇼핑 · 광고 뺀 순위 · 모먼트 인사이트", 1058, bottom + 41, 24, muted, 600, "end")}${legend ? fit(legend, 22, bottom + 79, 23, muted, 500, 1036) : ""}${footer ? fit(footer, 22, bottom + (legend ? 119 : 81), 23, muted, 600, 1036) : ""}</svg>`;
    return { svg, width, height, title, tally, count: rows.length };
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
    if (workerState === "stopped") return { text: "순위 확인을 멈춤", tone: "error", panel: line(`${last}다시 켜면 아침 8시부터 차례로 재요`) };
    if (workerState === "stalled") return { text: "자동 수집이 멈췄어요", tone: "error", panel: line(`${last}${left.length ? `오늘 못 잰 것 ${left.length}개 · ` : ""}순위를 재는 PC가 켜져 있는지 봐 주세요`) };
    if (workerState === "verification") return { text: "시험으로 1개 재는 중", tone: "warn", panel: line(`다시 켜기 전에 키워드 1개로 시험하는 중이에요`) };
    if (workerState === "cooldown") return { text: "네이버 접속 제한으로 쉬는 중", tone: "warn", panel: line(`${last}잠시 쉬었다가 다시 재요`) };
    const early = left.length === active.length && Math.floor((now + KST) % DAY / 3600000) < 8;
    const done = !active.length ? "재는 키워드 없음" : early ? "아침 8시부터 재요" : left.length ? `오늘 ${active.length}개 중 ${active.length - left.length}개 쟀어요` : `오늘 ${active.length}개 모두 쟀어요`;
    const panel = line([!early && left.length && `아직 안 잰 것: <b>${names(left)}</b>`, broken.length && `수집 오류: <b>${names(broken)}</b>`, "매일 아침 8시부터 차례로 재요"].filter(Boolean).join(" · "));
    if (broken.length) return { text: `수집 오류 ${broken.length}개`, tone: "error", panel };
    if (slow.length) return { text: `${slow.length}개가 늦어지고 있어요`, tone: "warn", panel };
    return { text: done, tone: "ok", panel };
  }
  // 화면에 지금 보이는 비교할 날로 그림을 만든다. 돌려주는 값: { svg, width, height }
  function reportOf(card, trackers, shop) {
    const view = views.get(card);
    if (!view) return null;
    const ids = new Set(trackers.map((tracker) => String(tracker.id)));
    const order = view.shown.concat(view.rows.filter((row) => !view.shown.includes(row)));
    return report(order.filter((row) => ids.has(row.id)), view.rows, view.state.period, view.today, shop);
  }

  global.MiRankBoard = { render, reportOf, statusOf, FILTERS, PERIODS, SORTS, icon, test: { todayOf, historyOf, renamedOf, rowOf, rankCell, flowCell, legendOf, compare, summarize, wants, sortRows, report, latestWords, lastDay, dayInfo, dayNo, deepLook, statistics, outWord, OUT, NONE, STALE, LATE, WHOLE } };
})(typeof window === "undefined" ? globalThis : window);
