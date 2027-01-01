(() => {
  'use strict';
  const get = name => document.getElementById('mo-kw-' + name);
  const query = get('query');
  const filter = get('filter');
  const form = get('form');
  const narrow = window.matchMedia('(max-width: 760px)');
  const headers = Array.from(document.querySelectorAll('.mo-kw-table th'));
  const labels = Object.fromEntries(headers.map(th => [th.dataset.column, th.textContent.trim()]));
  const tableKeys = Object.keys(labels);
  const detailKeys = ['pcVolume', 'mobileVolume', 'clicks', 'ctr'];
  const comparisonLabels = Object.fromEntries(Array.from(document.querySelectorAll('.mo-kw-compare [data-detail]'),
    th => [th.dataset.detail, { bid3:'3위 예상 입찰가', bid5:'5위 예상 입찰가' }[th.dataset.detail] || th.textContent.trim()]));
  const number = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 3 });
  const clicks = new Intl.NumberFormat('ko-KR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const ctr = new Intl.NumberFormat('ko-KR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const cleanWord = word => word.replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]/g, ' ');
  const normalize = word => cleanWord(word).normalize('NFKC').toLowerCase().replace(/\s+/g, '');
  const day = (timestamp = Date.now()) => new Date(timestamp + 9 * 3600000).toISOString().slice(0, 10);
  const usageKey = 'mi-open-keyword';
  const cacheKey = 'mi-open-keyword-results';
  const retryKey = 'mi-open-keyword-retry';
  const memory = new Map();
  let retryGroup;

  // 첫 낱말이 상세 조회 대상이다. 같은 낱말은 처음 쓴 표기와 순서를 유지한다.
  function parseQuery(value) {
    const words = new Map();
    for (const part of cleanWord(value).split(/[,，]/)) {
      const word = part.replace(/\s+/g, ' ').trim();
      const key = normalize(word);
      if (!key || words.has(key)) continue;
      if (words.size === 5) return { error: '한 번에 5개까지 조회할 수 있습니다.' };
      if (word.normalize('NFC').replace(/\s+/g, ' ').length > 60) return { error: '키워드마다 60자까지 넣을 수 있습니다.' };
      words.set(key, word);
    }
    return { words: [...words.values()] };
  }

  // cleanWord가 단어에서 제거하는 구분자를 써서 쉼표가 든 구버전 단일 키와도 구별한다.
  const separator = '\u001f';
  const groupKey = words => words.map(normalize).join(separator);

  function inputError(message) {
    const alert = get('length');
    alert.hidden = !message;
    if (alert.textContent !== (message || '')) alert.textContent = message || '';
    if (message) query.setAttribute('aria-invalid', 'true');
    else query.removeAttribute('aria-invalid');
  }

  // 쓰기에 실패한 항목만 현재 화면에 보관한다. 다른 항목은 다른 탭의 변경도 읽는다.
  function read(key) {
    if (memory.has(key)) return memory.get(key);
    try { return JSON.parse(localStorage.getItem(key)); }
    catch { return null; }
  }

  function write(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      memory.delete(key);
    } catch {
      memory.set(key, value);
    }
  }

  function usage() {
    const saved = read(usageKey);
    const words = saved?.day === day() && Array.isArray(saved.words)
      ? Array.from(new Set(saved.words.filter(w => typeof w === 'string')
        .map(w => groupKey(w.split(separator))).filter(Boolean))) : [];
    return { day: day(), words, used: words.length };
  }

  function updateQuota() {
    const current = usage();
    const left = Math.max(0, 3 - current.used);
    // 자정을 넘기거나 다른 탭에서 사용 기록이 사라진 뒤에는 무료 재시도를 안내하지 않는다.
    get('again').hidden = !current.words.includes(retryGroup?.key);
    get('left').textContent = left ? '오늘 ' + left + '번 남음' : '오늘 3번을 모두 봤습니다 ·';
    get('more').hidden = left > 0;
    get('quota').classList.toggle('mo-kw-spent', !left);
    get('quota').querySelectorAll('i').forEach((tick, i) => tick.classList.toggle('mo-kw-used', i >= left));
  }

  const validRow = row => typeof row?.keyword === 'string' && !!normalize(row.keyword);
  function comparisonRows(data, words) {
    const rows = words.length > 1 && Array.isArray(data.compare)
      ? data.compare.filter(validRow).slice(0, words.length) : [];
    // 숫자가 하나도 없는 견줌은 결과가 아니다.
    return rows.some(row => hasMetrics(row) || ['bid1', 'bid3', 'bid5'].some(key => Number.isFinite(row[key]))) ? rows : [];
  }

  // 화면에 실제로 보일 것이 있는가(숨기는 '200건 이상'만 있으면 결과가 아니다).
  const hasContent = content => ['blog', 'cafe', 'kin'].some(key => Number.isFinite(content?.[key]?.total) && content[key].capped !== true) ||
    !!recentPosts(content?.blog) || !!content?.kin?.questions?.length;

  function hasResults(data, words) {
    return hasMetrics(data.exact) || data.related.some(validRow) || !!data.bids || hasContent(data.content) ||
      comparisonRows(data, words).length >= 2;
  }

  // keep 이 false 면 글 수 한도를 다 써서 비어 있는 답이다. 한도가 풀리면 나오므로 하루 동안 붙들지 않는다.
  const complete = data => Array.isArray(data.missing) && data.missing.length === 0 && data.keep !== false;

  function cached() {
    const saved = read(cacheKey);
    if (saved?.version !== 1 || saved.day !== day() || !Array.isArray(saved.results)) return [];
    return saved.results.filter(entry => {
      const data = entry?.data;
      if (data?.ok !== true || !validRow(data)) return false;
      // 예전 저장본에는 missing 자체가 없다.
      if (data.missing !== undefined && !complete(data)) return false;
      const words = data.words ?? [data.keyword];
      if (!Array.isArray(words) || !words.length || words.length > 5 ||
          !words.every(w => typeof w === 'string') || groupKey(words) !== entry.key) return false;
      const first = normalize(words[0]);
      return normalize(data.keyword) === first &&
        (data.exact === null || (validRow(data.exact) && normalize(data.exact.keyword) === first)) &&
        Array.isArray(data.related) && data.related.every(validRow) && hasResults(data, words);
    });
  }

  function save(key, data, requestedDay) {
    // 자정 전에 시작한 응답으로 새 날짜의 횟수와 저장된 결과를 덮어쓰지 않는다.
    if (day() !== requestedDay) return updateQuota();
    const current = usage();
    if (!current.words.includes(key)) {
      current.words.push(key);
      current.used = current.words.length;
      write(usageKey, current);
    }
    const results = cached().filter(entry => entry.key !== key);
    // 일부만 받은 결과는 하루 동안 붙들지 않는다. 횟수는 이미 셌으므로 같은 말을 다시 받아도 줄지 않는다.
    if (complete(data)) results.push({ key, data });
    write(cacheKey, { version: 1, day: requestedDay, results });
    updateQuota();
  }

  function display(row, key) {
    const value = row[key];
    if (['bid1', 'bid3', 'bid5', 'expectedCost'].includes(key)) return won(value);
    if (key === 'expectedClicks') return Number.isFinite(value) ? number.format(value) + '회' : '–';
    if (Number.isFinite(value) && key === 'ctr') return ctr.format(value) + '%';
    if (Number.isFinite(value) && key === 'clicks') return clicks.format(value);
    const label = row[key + 'Label'];
    if (typeof label === 'string' && label.trim()) return label;
    if (key === 'competition') return typeof value === 'string' && value || '–';
    return Number.isFinite(value) ? number.format(value) : '–';
  }

  const won = value => Number.isFinite(value) ? number.format(value) + '원' : '–';

  // 검색수 상한(< 20)과 0도 실제로 받은 정보다. 모든 칸이 비었을 때만 요약을 생략한다.
  function hasMetrics(row) {
    return row && ['volume', 'pcVolume', 'mobileVolume', 'clicks', 'ctr', 'competition', 'adDepth']
      .some(key => display(row, key) !== '–');
  }

  function make(tag, text) {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function svg(tag, attrs, text) {
    const el = document.createElementNS(plot.namespaceURI, tag);
    for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function bar(ratio) {
    const track = svg('svg', { 'aria-hidden': 'true' });
    track.append(svg('rect', { width: Math.min(100, 100 * ratio) + '%', height: '100%', rx: 3 }));
    return track;
  }

  function showMissing(missing, words) {
    const names = { bids:'예상 입찰가', expected:'예상 클릭·비용', compare:'비교 키워드의 검색수', content:'글 수' };
    const keys = Object.keys(names).filter(key => missing.includes(key));
    get('partial').hidden = !keys.length;
    retryGroup = null;
    if (!keys.length) return;
    retryGroup = { key:groupKey(words), query:new URLSearchParams(location.search).get('q') || words.join(', ') };
    updateQuota();
    const last = keys.pop();
    const prefix = keys.length ? keys.map(key => names[key]).join(', ') + (keys.at(-1) === 'expected' ? '과 ' : '와 ') : '';
    get('missing-text').textContent = prefix + names[last] + (last === 'expected' ? '을' : '를') + ' 받지 못했습니다.';
  }

  function showBids(bids, missing, firstWord) {
    // null은 입찰가 없음, 빠진 필드는 구버전 저장본, missing은 수신 실패다.
    const unavailable = missing.includes('bids');
    get('bids').hidden = bids === undefined || unavailable;
    get('no-bids').hidden = bids !== null || unavailable;
    get('ranks').hidden = !bids || unavailable;
    get('bid-word').textContent = firstWord ? firstWord + ' · ' : '';
    const expected = !unavailable && bids?.expected;
    // 여럿을 견줄 때는 순위별 입찰가와 한 달 예상이 모두 비교표에 있다.
    if (firstWord && !get('compare').hidden) get('bids').hidden = true;
    get('expected').hidden = !expected;
    if (get('ranks').hidden) return;
    const ranks = [1, 3, 5];
    const max = Math.max(0, ...ranks.map(rank => bids['rank' + rank]).filter(Number.isFinite));
    for (const rank of ranks) {
      const amount = bids['rank' + rank];
      const ratio = max && Number.isFinite(amount) ? Math.max(0, amount) / max : 0;
      get('bar' + rank).setAttribute('width', (100 * ratio) + '%');
      get('rank' + rank).textContent = won(amount);
    }
    if (expected) {
      get('expected-clicks').textContent = Number.isFinite(expected.clicks) ? number.format(expected.clicks) + '회' : '–';
      get('expected-cost').textContent = won(expected.cost);
      // 천만 원이 넘으면 글자를 줄여 한 줄에 담는다.
      get('expected-cost').classList.toggle('mo-kw-long', get('expected-cost').textContent.length > 10);
      get('expected-each').textContent = expected.clicks > 0 && Number.isFinite(expected.cost)
        ? '약 ' + won(Math.round(expected.cost / expected.clicks)) : '–';
    }
  }

  function recentPosts(blog) {
    if (!blog) return '';
    const { recentSort, recentOf, recent30d } = blog;
    if (!Number.isFinite(recent30d)) return '';
    const count = number.format(recent30d);
    if (recentSort === 'sim') {
      return Number.isFinite(recentOf) && recentOf > 0 ? count + '개' : '';
    }
    // 한 번에 100건까지만 받는다. 받은 100건이 모두 30일 안이면 실제로는 더 많을 수 있다(로그인 화면과 같은 말).
    return '최근 30일 ' + count + (recent30d >= 100 && recent30d === recentOf ? '건 이상' : '건');
  }

  function isKin(link) {
    return typeof link === 'string' && /^https:\/\/kin\.naver\.com\//.test(link);
  }

  function showContent(content, owner) {
    let hasCounts = false;
    for (const key of ['blog', 'cafe', 'kin']) {
      const item = content?.[key];
      const cell = get(key);
      cell.parentElement.hidden = item?.capped === true;
      const known = !cell.parentElement.hidden && Number.isFinite(item?.total);
      cell.textContent = known ? number.format(item.total) + '건' : '–';
      if (known) hasCounts = true;
    }
    const recent = recentPosts(content?.blog);
    get('recent').hidden = !recent;
    const sampled = content?.blog?.recentSort === 'sim';
    const term = get('recent').querySelector('dt');
    term.textContent = sampled ? '블로그 상위 ' + number.format(content.blog.recentOf) + '개 중 최근 30일 글' : '블로그';
    term.classList.toggle('mo-sr', !sampled && !get('blog').parentElement.hidden);
    get('recent').classList.toggle('mo-kw-sampled', sampled);
    get('recent').querySelector('dd').textContent = recent;
    get('counts').hidden = !hasCounts && !recent;
    // 글 수를 받지 못하는 때(2027-01-25 뒤)에는 묻는 말도 바꾼다.
    get('content-title').textContent = hasCounts ? (owner ? owner + ' · ' : '이 키워드로 ') + '콘텐츠가 얼마나 있나'
      : (owner ? owner + ' · ' : '이 키워드의 ') + '최근 콘텐츠';

    const kin = content?.kin;
    const questions = Array.isArray(kin?.questions)
      ? kin.questions.filter(q => typeof q?.title === 'string' && q.title.trim()).slice(0, 2) : [];
    get('questions').hidden = !questions.length;
    get('content').hidden = get('counts').hidden && !questions.length;
    get('questions-title').textContent = (get('kin').parentElement.hidden ? '지식iN ' : '') +
      (kin?.questionsSort === 'sim' ? '관련 질문' : '최근 질문');
    const list = get('questions-list');
    list.replaceChildren();
    for (const { title, link } of questions) {
      const item = make('li');
      if (isKin(link)) {
        const anchor = make('a', title);
        anchor.href = link;
        anchor.target = '_blank';
        anchor.rel = 'noopener noreferrer';
        item.append(anchor);
      } else item.textContent = title;
      list.append(item);
    }
  }

  let related = [];
  let candidates = [];
  let bidsMissing = false;
  let exact;
  let checkedDate;
  let column = 'volume';
  let ascending = false;

  const plot = get('plot');
  const tip = get('tip');
  const tipRow = get('tip-row');
  const jumpButton = get('jump');
  const targets = new Map();
  let points = [];
  let tabPoint;
  let active;
  let touch = false;
  let plotLeft;

  // 점과 축 글자를 피할 수 있는 가장 가까운 자리를 고른다. 빈자리가 없으면 아래 줄을 쓴다.
  function placeTip({ x, y }) {
    if (narrow.matches || touch) return;
    const width = 168, height = 62;
    const right = plot.clientWidth - width, bottom = plot.clientHeight - 24 - height;
    const label = plot.querySelector('.mo-kw-tag')?.getBBox();
    const obstacles = points.map(p => {
      const r = p.row === exact ? 11 : 8;
      return { x:p.x - r, y:p.y - r, width:2 * r, height:2 * r };
    });
    if (label) obstacles.push(label);
    let best, distance = Infinity;
    // 후보는 점 바로 양옆과 위아래, 다른 점 또는 이름표의 가장자리다.
    const xs = [x + 15, x - 15 - width, x - width / 2, plotLeft, right];
    const ys = [y - height / 2, y + 15, y - 15 - height, 0, bottom];
    for (const box of obstacles) {
      xs.push(box.x + box.width + 2, box.x - width - 2);
      ys.push(box.y + box.height + 2, box.y - height - 2);
    }
    for (const tx of xs) {
      if (tx < plotLeft || tx > right) continue;
      for (const ty of ys) {
        if (ty < 0 || ty > bottom) continue;
        const dx = Math.max(0, tx - x, x - tx - width);
        const dy = Math.max(0, ty - y, y - ty - height);
        const gap = Math.hypot(dx, dy);
        const score = gap + .04 * Math.hypot(tx + width / 2 - x, ty + height / 2 - y);
        if (score >= distance || gap < 14) continue;
        if (obstacles.some(b => tx < b.x + b.width && tx + width > b.x && ty < b.y + b.height && ty + height > b.y)) continue;
        best = { x:tx, y:ty, width, height };
        distance = score;
      }
    }
    if (best) {
      const box = svg('foreignObject', best);
      // 점이 몰려 말풍선이 멀어진 경우에도 선택한 점을 따라갈 수 있게 한다.
      const tx = Math.max(best.x + 5, Math.min(x, best.x + width - 5));
      const ty = Math.max(best.y + 5, Math.min(y, best.y + height - 5));
      const layer = svg('g', { class:'mo-kw-callout', 'pointer-events':'none' });
      layer.append(svg('path', { d:'M' + x + ' ' + y + 'L' + tx + ' ' + ty, stroke:'#8896ac' }), box);
      box.append(tip);
      plot.firstElementChild.after(layer);
    }
  }

  // 표 정렬과 무관하게 가로축을 따라 움직인다. Tab은 마지막으로 고른 한 점만 지난다.
  function tabStop(point) {
    if (tabPoint === point) return;
    if (tabPoint) tabPoint.node.setAttribute('tabindex', '-1');
    tabPoint = point;
    if (point) point.node.setAttribute('tabindex', '0');
  }

  function mark(point, keepBelow = false) {
    if (point === active && (!point || jumpButton.hidden === !touch)) return;
    if (active) {
      active.node.classList.remove('mo-kw-marked');
      targets.get(active.row)?.classList.remove('mo-kw-marked');
      if (tip.parentNode !== tipRow) {
        const layer = tip.parentNode.parentNode;
        tipRow.append(tip);
        layer.remove();
      }
    }
    active = point;
    tip.hidden = !point;
    if (!point) return;
    const { node, row, description } = point;
    node.classList.add('mo-kw-marked');
    targets.get(row)?.classList.add('mo-kw-marked');
    get('tip-word').textContent = row.keyword;
    get('tip-word').title = row.keyword;
    get('tip-text').textContent = description;
    jumpButton.hidden = !touch;
    jumpButton.firstChild.textContent = row === exact ? '조회 결과 보기' : '표에서 보기';
    if (!keepBelow) placeTip(point);
  }

  function jump(point) {
    const target = point.row === exact ? get('title') : targets.get(point.row);
    if (!target) return;
    mark(null);
    if (target.hidden) setExpanded(true);
    if (point.row !== exact && narrow.matches) {
      target.nextElementSibling.hidden = false;
      target.querySelector('button').setAttribute('aria-expanded', 'true');
    }
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'center' });
  }

  function addPoint(row, x, y) {
    const size = row === exact ? 6 : 4.5;
    const level = ['낮음', '중간', '높음'].indexOf(row.competition);
    const shape = ['mo-kw-low', 'mo-kw-mid', 'mo-kw-high'][level] || '';
    const description = '검색수 ' + display(row, 'volume') + ' · ' + labels.ctr + ' ' + display(row, 'ctr') + ' · 경쟁 ' + display(row, 'competition');
    const node = svg('g', {
      class: ('mo-kw-point ' + shape).trim(), transform: 'translate(' + x + ' ' + y + ')',
      role: 'button', tabindex: -1, 'aria-label': row.keyword + ', ' + description + (row === exact ? ', 조회 결과로 이동' : ', 표로 이동')
    });
    const point = { x, y, node, row, description };
    node.append(svg('circle', { class: 'mo-kw-halo', r: 12, fill: 'none', stroke: 'none' }));
    if (row === exact) node.append(svg('circle', { class: 'mo-kw-ring', r: 9 }));
    if (level === 1) node.append(svg('path', { d: 'M0 -6L6 5H-6Z', transform: 'scale(' + size / 4.5 + ')' }));
    else if (level === 2) node.append(svg('rect', { x: -size, y: -size, width: size * 2, height: size * 2, rx: 1 }));
    else node.append(svg('circle', { r: size }));
    node.addEventListener('focus', () => {
      tabStop(point);
      mark(point);
    });
    node.addEventListener('blur', () => {
      if (!touch && active === point) mark(null);
    });
    node.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        return jump(point);
      }
      const index = points.indexOf(point);
      let next;
      switch (event.key) {
        case 'ArrowLeft': next = index - 1; break;
        case 'ArrowRight': next = index + 1; break;
        case 'Home': next = 0; break;
        case 'End': next = points.length - 1; break;
        default: return;
      }
      event.preventDefault();
      touch = false;
      points[Math.max(0, Math.min(points.length - 1, next))].node.focus();
    });
    points.push(point);
    plot.append(node);
  }

  // 가까운 점이 겹쳐도 실제 좌표에 가장 가까운 항목을 고른다.
  function nearest(event) {
    const rect = plot.getBoundingClientRect();
    let distance = 20;
    let hit;
    for (const point of points) {
      const d = Math.hypot(event.clientX - rect.left - point.x, event.clientY - rect.top - point.y);
      if (d <= distance) {
        distance = d;
        hit = point;
      }
    }
    return hit;
  }
  // 손가락은 hover가 없으므로, 탭 뒤 pointerleave나 초점 변경이 와도 설명을 유지한다.
  plot.addEventListener('pointermove', event => {
    if (event.pointerType === 'touch') return;
    touch = false;
    mark(nearest(event));
  });
  plot.addEventListener('pointerdown', event => {
    touch = event.pointerType === 'touch';
    if (!touch) mark(nearest(event));
  });
  plot.addEventListener('pointerleave', () => {
    if (!touch) mark(points.find(p => p.node === document.activeElement));
  });
  plot.addEventListener('click', event => {
    const point = event.detail ? nearest(event) : points.find(p => p.node.contains(event.target));
    if (touch && event.detail) mark(point);
    else if (point) jump(point);
  });
  jumpButton.addEventListener('click', () => {
    if (active) jump(active);
  });
  function closeMeanings(target) {
    for (const meaning of document.querySelectorAll('.mo-kw-meaning[open]')) {
      if (!target || !meaning.contains(target)) meaning.open = false;
    }
  }
  document.addEventListener('pointerdown', event => {
    closeMeanings(event.target);
    if (active && !plot.contains(event.target) && !tip.contains(event.target)) mark(null);
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') mark(null);
    if (event.key === 'Escape' || event.key === 'Tab') closeMeanings();
    if (event.key === 'Tab' && touch) {
      touch = false;
      mark(null);
    }
  });

  function nameTag(point, left, right, bottom) {
    const { row, x, y } = point;
    const tag = svg('text', { class: 'mo-kw-tag', 'aria-hidden': 'true' }, row.keyword);
    plot.append(tag);
    // 긴 검색어는 이름표만 줄인다. 점의 접근성 이름과 말풍선에는 원문을 둔다.
    const chars = Array.from(row.keyword).slice(0, 20);
    while (chars.length && tag.getComputedTextLength() > (right - left) / 2) {
      chars.pop();
      tag.textContent = chars.join('') + '…';
    }
    const width = tag.getComputedTextLength();
    const clamp = v => Math.min(Math.max(left, v), right - width);
    const places = [[x - width - 14, y], [x + 14, y], [clamp(x - width / 2), y - 20], [clamp(x - width / 2), y + 20]];
    for (const dy of [14, -14]) places.push([x - width - 14, y + dy], [x + 14, y + dy]);
    const score = ([tx, ty]) => {
      if (tx < left || tx + width > right || ty < 10 || ty > bottom - 1) return Infinity;
      return points.filter(p => p.x > tx - 8 && p.x < tx + width + 8 && Math.abs(p.y - ty) < 13).length;
    };
    const [tx, ty] = places.sort((a, b) => score(a) - score(b))[0];
    tag.setAttribute('x', tx);
    tag.setAttribute('y', ty + 4);
  }

  const plottable = row => Number.isFinite(row.volume) && row.volume > 0 && Number.isFinite(row.ctr) && row.ctr >= 0;
  function drawPlot() {
    if (get('chart').hidden) return;
    const w = plot.clientWidth, h = plot.clientHeight;
    if (!w || !h) return;
    const focused = plot.contains(document.activeElement);
    const previous = tabPoint?.row;
    // 너비가 바뀌어도 아래쪽에 열어 둔 점 설명을 유지한다.
    const below = tip.parentNode === tipRow && active?.row;
    mark(null);
    points = [];
    plot.replaceChildren();
    const all = exact ? [...related, exact] : related;
    const data = all.filter(plottable);
    const missing = all.filter(row => row === exact || targets.has(row)).filter(row => !plottable(row)).length;
    get('missing').textContent = missing ? missing + '개는 자료가 없어 뺐습니다' : '';

    // 표를 걸러도 축 범위는 그대로 둬 같은 숫자가 같은 자리에 보인다.
    const logs = data.map(row => Math.log10(row.volume));
    const lo = Math.floor(Math.min(2, ...logs)), hi = Math.ceil(Math.max(5, ...logs));
    const max = Math.max(0.01, ...data.map(row => row.ctr));
    const steps = h < 200 ? 2 : 4;
    const unit = 10 ** Math.floor(Math.log10(max / steps));
    const step = Math.ceil([1, 2, 2.5, 5, 10].find(n => n * unit * steps >= max) * unit * 100) / 100;
    const left = max >= 10 ? 58 : 48, right = w - 19, top = 25, bottom = h - 24;
    plotLeft = left;
    const x = log => left + (right - left) * (log - lo) / (hi - lo);
    const y = value => bottom - value * (bottom - top) / (steps * step);
    const axes = svg('g', { 'aria-hidden': 'true' });
    axes.append(svg('text', { x: 0, y: 12 }, labels.ctr));
    for (let i = 0; i <= steps; i++) {
      const cy = y(step * i);
      axes.append(svg('line', { x1: left, x2: right, y1: cy, y2: cy }),
        svg('text', { x: left - 7, y: cy + 4, 'text-anchor': 'end' }, ctr.format(step * i) + '%'));
    }
    const ticks = ['1', '10', '100', '1천', '1만', '10만', '100만', '1천만', '1억', '10억', '100억'];
    for (let log = lo; log <= hi; log++) {
      const cx = x(log);
      axes.append(svg('line', { x1: cx, x2: cx, y1: top, y2: bottom }),
        svg('text', { x: cx, y: h - 4, 'text-anchor': 'middle' }, ticks[log] || '10^' + log));
    }
    plot.append(axes);
    for (const row of data) {
      if (row !== exact && !targets.has(row)) continue;
      addPoint(row, x(Math.log10(row.volume)), y(row.ctr));
    }
    points.sort((a, b) => a.row.volume - b.row.volume);
    tabStop(points.find(p => p.row === previous) || points[0]);
    const current = points.find(p => p.row === exact);
    if (current) nameTag(current, left, right, bottom);
    if (below) mark(points.find(p => p.row === below), true);
    if (focused && tabPoint) tabPoint.node.focus({ preventScroll: true });
  }
  if ('ResizeObserver' in window) new ResizeObserver(drawPlot).observe(plot.parentElement);
  else window.addEventListener('resize', drawPlot);

  function compare(a, b) {
    const value = row => {
      if (column === 'competition') return ['낮음', '중간', '높음'].indexOf(row.competition);
      if (row[column] != null) return row[column];
      // 정렬에만 상한을 사용한다. 화면 값과 막대에는 임의의 검색수를 넣지 않는다.
      const bound = /^<\s*([0-9,]+)$/.exec(row[column + 'Label'] || '');
      return bound ? Number(bound[1].replace(/,/g, '')) - 0.5 : null;
    };
    const x = value(a);
    const y = value(b);
    const missing = v => v == null || v === -1;
    if (missing(x) || missing(y)) return Number(missing(x)) - Number(missing(y));
    return (ascending ? 1 : -1) * (column === 'keyword' ? x.localeCompare(y, 'ko') : x - y);
  }

  function metricDetail(row, id, keys, titles = labels) {
    const tr = make('tr');
    tr.id = id;
    tr.hidden = true;
    tr.className = 'mo-kw-detail';
    const td = make('td');
    td.colSpan = 3;
    const list = make('dl');
    for (const key of keys) {
      const group = make('div');
      group.append(make('dt', titles[key]), make('dd', display(row, key)));
      list.append(group);
    }
    td.append(list);
    tr.append(td);
    return tr;
  }

  function detail(row, id, seen) {
    const tr = metricDetail(row, id, detailKeys);
    const button = make('button', seen ? '다시 보기' : '이 말로 조회 · 1번 사용');
    button.type = 'button';
    button.className = 'mo-btn';
    button.addEventListener('click', () => lookup(row.keyword));
    tr.firstElementChild.append(button);
    return tr;
  }

  function attachDetail(tr, action, extra) {
    action.setAttribute('aria-expanded', 'false');
    action.setAttribute('aria-controls', extra.id);
    tr.addEventListener('click', () => {
      extra.hidden = !extra.hidden;
      action.setAttribute('aria-expanded', String(!extra.hidden));
    });
  }

  function comparisonTable() {
    clearTimeout(compareTimer);
    compareLabel.textContent = '표 복사';
    const body = get('compare-rows');
    body.replaceChildren();
    get('compare').hidden = candidates.length < 2;
    if (candidates.length < 2) return;
    const keys = Object.keys(comparisonLabels);
    const maxCost = Math.max(0, ...candidates.map(row => row.expectedCost).filter(Number.isFinite));
    candidates.forEach((row, i) => {
      const tr = make('tr');
      const name = make('th');
      name.scope = 'row';
      tr.append(name, make('td', display(row, 'volume')));
      body.append(tr);
      if (narrow.matches) {
        const action = make('button', row.keyword);
        action.type = 'button';
        name.append(action);
        const extra = metricDetail(row, 'mo-kw-candidate-' + i, keys, comparisonLabels);
        attachDetail(tr, action, extra);
        // 첫 줄은 펴 두어, 누르면 입찰가까지 나온다는 것을 보인다.
        if (!i) { extra.hidden = false; action.setAttribute('aria-expanded', 'true'); }
        body.append(extra);
      } else {
        name.textContent = row.keyword;
        for (const key of keys) tr.append(make('td', display(row, key)));
      }
      const cost = make('td');
      const value = make('span', display(row, 'expectedCost'));
      value.className = 'mo-kw-cost';
      if (Number.isFinite(row.expectedCost) && row.expectedCost > 0) value.prepend(bar(row.expectedCost / maxCost));
      cost.append(value);
      tr.append(cost);
    });
    // 못 받아서 빈 것은 위의 안내가 말한다. 여기서는 네이버가 주지 않은 것만 풀이한다.
    get('compare-note').hidden = bidsMissing || candidates.every(row => ['bid1', 'bid3', 'bid5'].every(key => Number.isFinite(row[key])));
  }

  // 입력칸을 편집했더라도 횟수를 이미 센 묶음만 다시 받는다.
  get('again').addEventListener('click', () => {
    updateQuota();
    if (!get('again').hidden) lookup(retryGroup.query);
  });

  const copy = get('copy');
  const csv = get('csv');
  const copyLabel = copy.querySelector('span');
  const expand = get('expand');
  let copyTimer;
  let visibleRows = [];

  // 접힘은 표의 화면 표시만 바꾼다. 복사와 점 그래프는 필터를 통과한 전체 행을 쓴다.
  function setExpanded(open) {
    const previewSize = narrow.matches ? 8 : 10;
    expand.hidden = !!normalize(filter.value) || visibleRows.length <= previewSize;
    expand.setAttribute('aria-expanded', String(open));
    expand.querySelector('span').textContent = open ? '접기' : visibleRows.length + '개 모두 보기';
    visibleRows.forEach((row, i) => {
      const tr = targets.get(row);
      tr.hidden = !expand.hidden && !open && i >= previewSize;
      if (tr.hidden && narrow.matches) {
        tr.nextElementSibling.hidden = true;
        tr.querySelector('button').setAttribute('aria-expanded', 'false');
      }
    });
  }
  expand.addEventListener('click', () => {
    const open = expand.getAttribute('aria-expanded') !== 'true';
    setExpanded(open);
    if (!open) expand.scrollIntoView({ block:'nearest' });
  });

  function resetCopy() {
    clearTimeout(copyTimer);
    copyLabel.textContent = '표 복사';
    get('manual').hidden = true;
    copy.disabled = csv.disabled = !exact && !visibleRows.length;
  }

  function exportRows(keys) {
    const source = exact || { keyword: get('title').textContent };
    const clean = value => String(value).replace(/[\r\n\t]+/g, ' ').replace(/^(\s*[=+@-])/, "'$1");
    return [source, ...visibleRows].map(row => keys.map(key => {
      const value = key === 'keyword' ? row.keyword : display(row, key);
      return key === 'adDepth' && value === '–' ? '' : clean(value);
    }));
  }

  csv.addEventListener('click', () => {
    // 광고 노출 깊이는 요약에만 있으므로 CSV의 마지막 열에 덧붙인다.
    const keys = [...tableKeys, 'adDepth'];
    const head = ['조회일', ...tableKeys.map(key => labels[key]), get('adDepth-label').textContent];
    const rows = exportRows(keys).map(values => [checkedDate, ...values]);
    const quote = value => '"' + value.replace(/"/g, '""') + '"';
    const content = [head, ...rows].map(values => values.map(quote).join(',')).join('\r\n');
    const link = make('a');
    link.href = URL.createObjectURL(new Blob(['\uFEFF', content], { type: 'text/csv;charset=utf-8' }));
    link.download = '키워드-조회-' + (checkedDate || day()) + '.csv';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  });

  // 비교표 복사. 제안서에 붙이도록 화면에 보이는 칸을 그대로 옮긴다.
  const compareCopy = get('compare-copy');
  const compareLabel = compareCopy.querySelector('span');
  let compareTimer;
  compareCopy.addEventListener('click', async () => {
    const keys = ['volume', ...Object.keys(comparisonLabels), 'expectedCost'];
    // 붙인 표만 보아도 기준을 알 수 있게, 입찰가 칸에는 순위와 모바일을 함께 적는다.
    const head = Array.from(get('compare').querySelectorAll('thead th'), th =>
      (comparisonLabels[th.dataset.detail] || th.textContent.trim()) + (/^bid/.test(th.dataset.detail || '') ? '(모바일)' : ''));
    const clean = value => String(value).replace(/[\r\n\t]+/g, ' ').replace(/^(\s*[=+@-])/, "'$1");
    const tsv = [['조회일', checkedDate || '–'], head, ...candidates.map(row => [clean(row.keyword), ...keys.map(key => clean(display(row, key)))])]
      .map(values => values.join('\t')).join('\r\n');
    const copied = candidates;
    clearTimeout(compareTimer);
    let result = '복사했습니다';
    try { await navigator.clipboard.writeText(tsv); }
    catch { result = '복사하지 못했습니다'; }
    if (copied !== candidates) return;
    compareLabel.textContent = result;
    compareTimer = setTimeout(() => { compareLabel.textContent = '표 복사'; }, 1800);
  });

  copy.addEventListener('click', async () => {
    const rows = visibleRows;
    const tsv = [['조회일', checkedDate || '–'], tableKeys.map(key => labels[key]), ...exportRows(tableKeys)]
      .map(values => values.join('\t')).join('\r\n');
    resetCopy();
    try {
      await navigator.clipboard.writeText(tsv);
      if (rows !== visibleRows) return;
      copyLabel.textContent = '복사했습니다';
      copyTimer = setTimeout(resetCopy, 1800);
    } catch {
      if (rows !== visibleRows) return;
      get('manual').hidden = false;
      get('tsv').value = tsv;
      get('tsv').focus();
      get('tsv').select();
    }
  });

  function table(open = expand.getAttribute('aria-expanded') === 'true') {
    const key = normalize(filter.value);
    const rows = related.filter(row => normalize(row.keyword).includes(key)).sort(compare);
    visibleRows = rows;
    resetCopy();
    targets.clear();
    const max = Math.max(1, ...related.map(row => row.volume || 0));
    const compact = narrow.matches;
    const words = usage().words;
    get('count').textContent = (key ? rows.length + ' / ' : '') + related.length;
    get('no-rows').hidden = rows.length > 0;
    get('no-rows').textContent = related.length ? '조건에 맞는 키워드가 없습니다.' : '연관 키워드가 없습니다.';
    headers.forEach(th => {
      if (th.dataset.column === column) th.setAttribute('aria-sort', ascending ? 'ascending' : 'descending');
      else th.removeAttribute('aria-sort');
    });

    const fragment = document.createDocumentFragment();
    rows.forEach((row, i) => {
      const seen = words.includes(normalize(row.keyword));
      const tr = make('tr');
      tr.tabIndex = -1;
      targets.set(row, tr);
      const name = make('th');
      name.scope = 'row';
      const action = make('button', row.keyword);
      action.type = 'button';
      if (row.volume > 0) action.prepend(bar(row.volume / max));
      name.append(action);
      const volume = make('td', display(row, 'volume'));
      volume.className = 'mo-kw-cell';
      tr.append(name, volume);
      if (!compact) {
        for (const key of detailKeys) tr.append(make('td', display(row, key)));
      }
      tr.append(make('td', display(row, 'competition')));
      fragment.append(tr);
      if (compact) {
        const extra = detail(row, 'mo-kw-row-' + i, seen);
        attachDetail(tr, action, extra);
        fragment.append(extra);
      } else {
        const label = row.keyword + (seen ? ' 다시 보기' : ' 조회 · 1번 사용');
        action.title = label;
        action.setAttribute('aria-label', label);
        action.addEventListener('click', () => lookup(row.keyword));
      }
    });
    get('rows').replaceChildren(fragment);
    setExpanded(open);
    const count = rows.filter(plottable).length + (exact && plottable(exact) ? 1 : 0);
    get('chart').hidden = count < 6;
    get('data').classList.toggle('mo-kw-standalone', get('chart').hidden && get('content').hidden);
    if (get('chart').hidden) {
      mark(null);
      tabStop(null);
      points = [];
      plot.replaceChildren();
    } else drawPlot();
  }

  function focusResult(heading) {
    if (!get('length').hidden) return;
    heading.classList.add('mo-kw-auto-focus');
    heading.addEventListener('blur', () => heading.classList.remove('mo-kw-auto-focus'), { once: true });
    heading.focus();
  }

  function showResults(words, data) {
    state = null;
    const [word] = words;
    const missing = Array.isArray(data.missing) ? data.missing : [];
    closeMeanings();
    exact = hasMetrics(data.exact) ? { ...data.exact, keyword: word } : null;
    const row = exact || {};
    related = data.related.filter(validRow).slice(0, 80);
    filter.value = '';
    column = 'volume';
    ascending = false;
    get('title').textContent = word;
    get('first').hidden = words.length === 1;
    const timestamp = Date.parse(data.checkedAt);
    const date = Number.isFinite(timestamp) ? day(timestamp) : '';
    checkedDate = date.replace(/-/g, '.');
    get('date').hidden = !date;
    get('date').dateTime = date;
    get('date').textContent = date ? checkedDate + ' 조회' : '';
    get('metrics').hidden = !exact;
    get('related-only').hidden = !!exact;
    for (const key of ['volume', 'clicks', 'ctr', 'competition', 'adDepth']) get(key).textContent = display(row, key);
    const pc = row.pcVolume;
    const mobile = row.mobileVolume;
    const known = Number.isFinite(pc) && Number.isFinite(mobile) && pc + mobile > 0;
    const ratio = known ? Math.round(100 * pc / (pc + mobile)) : 0;
    get('pc').setAttribute('width', ratio + '%');
    get('pc').parentElement.classList.toggle('mo-kw-unknown', !known);
    get('pc-label').textContent = 'PC ' + (known ? ratio + '%' : display(row, 'pcVolume'));
    get('mobile-label').textContent = '모바일 ' + (known ? (100 - ratio) + '%' : display(row, 'mobileVolume'));
    showMissing(missing, words);
    candidates = comparisonRows(data, words);
    bidsMissing = missing.includes('bids');
    comparisonTable();
    const owner = words.length > 1 ? word : '';
    get('related-word').textContent = owner ? owner + ' · ' : '';
    showBids(data.bids, missing, owner);
    showContent(data.content, owner);
    // 바깥 주소는 쪽에 적힌 것만 쓰고, 여기서는 낱말만 갈아 끼운다.
    const trends = new URL(get('trends').href);
    trends.searchParams.set('q', word);
    get('trends').href = trends.href;
    get('message').hidden = true;
    get('results').hidden = false;
    table(false);
    const heading = get('compare').hidden ? get('title') : get('compare-title');
    focusResult(get('partial').hidden ? heading : get('partial'));
    // 표 아래쪽에서 세 번째 조회를 시작했을 때도 횟수 안내가 화면에 들어오게 한다.
    if (!get('more').hidden && get('length').hidden) form.scrollIntoView({ block: 'nearest' });
    const summary = exact ? '월 검색수 ' + display(row, 'volume') : get('related-only').textContent;
    get('live').textContent = word + ' ' + summary + ', 연관 키워드 ' + related.length + '개';
  }

  const messages = {
    keyword_required: ['키워드를 입력해 주세요', '', '검색어 입력'],
    confirm: ['이 검색어를 다시 조회할까요?', '', '다시 조회'],
    empty: ['이 검색어의 자료가 없습니다', '더 짧은 말이나 비슷한 말로 넣어 보세요. 이 기기의 횟수는 줄지 않았습니다.', '검색어 수정'],
    device_limit: ['오늘 3번을 모두 봤습니다', '무료로 가입하면 하루 5번 조회할 수 있습니다. 내일 다시 3번 열립니다.'],
    daily_limit: ['이 인터넷에서 오늘 조회할 수 있는 횟수를 모두 썼습니다', '같은 사무실에서 쓴 횟수를 함께 셉니다. 무료로 가입하면 하루 5번 조회할 수 있습니다.'],
    rate_limited: ['조회가 몰려 잠시 쉬고 있습니다', '', '다시 조회'],
    closed: ['지금은 로그인 없이 조회할 수 없습니다', '뉴스와 계산기, 안내 글은 그대로 쓸 수 있습니다.'],
    source_unavailable: ['지금 조회하지 못했습니다', '잠시 뒤 다시 시도해 주세요. 이 기기의 횟수는 줄지 않았습니다.', '다시 조회']
  };
  let state;
  function cooldown() {
    const retry = read(retryKey);
    return ['daily_limit', 'rate_limited'].includes(retry?.reason) &&
      Number.isFinite(retry.until) && retry.until > Date.now() ? retry : null;
  }

  let retryTimer;
  function problem(code, until) {
    state = Object.prototype.hasOwnProperty.call(messages, code) ? code : 'source_unavailable';
    const [title, reason, action] = messages[state];
    get('live').textContent = '';
    get('results').hidden = true;
    get('message').hidden = false;
    get('state').textContent = title;
    let why = reason;
    if (until) {
      const seconds = Math.ceil((until - Date.now()) / 1000);
      why = state === 'daily_limit'
        ? (seconds < 3600 ? '곧 다시 열립니다. ' : '약 ' + Math.ceil(seconds / 3600) + '시간 뒤 다시 열립니다. ') + reason
        : (seconds <= 60 ? '1분' : '약 ' + Math.ceil(seconds / 60) + '분') + ' 뒤에 다시 조회해 주세요.';
      clearTimeout(retryTimer);
      retryTimer = setTimeout(() => {
        if (state === code && !cooldown()) {
          state = 'confirm';
          get('state').textContent = get('live').textContent = '이제 다시 조회할 수 있습니다';
          get('why').textContent = '';
          get('action').hidden = false;
          get('action').textContent = '다시 조회';
          get('signup').hidden = get('contact').hidden = true;
          get('quota').hidden = false;
          updateQuota();
        }
      }, until - Date.now());
    }
    get('why').textContent = why;
    get('action').hidden = !action;
    get('action').textContent = action || '';
    const limit = state === 'daily_limit' || state === 'device_limit';
    get('signup').hidden = !limit;
    get('contact').hidden = !limit && state !== 'closed';
    get('contact').classList.toggle('mo-primary', state === 'closed');
    if (state === 'keyword_required') query.setAttribute('aria-invalid', 'true');
    if (limit || state === 'closed') get('quota').hidden = true;
    focusResult(get('state'));
  }

  function setReadingMode(afterLookup) {
    get('intro').hidden = afterLookup;
    get('read').open = false;
  }

  let pending, nextRequest = 0;
  function busy(on) {
    get('submit').textContent = on ? '조회 중' : '조회';
    form.setAttribute('aria-busy', String(on));
    get('results').setAttribute('aria-busy', String(on));
    get('results').toggleAttribute('inert', on);
    if (on) {
      mark(null);
      get('partial').hidden = true;
      get('message').hidden = true;
      get('metrics').hidden = false;
      get('related-only').hidden = true;
      get('results').hidden = false;
      get('live').textContent = '조회 중';
    }
  }

  async function requestKeyword(words, signal) {
    const params = new URLSearchParams({ keyword: words[0] });
    for (const word of words.slice(1)) params.append('compare', word);
    const response = await fetch('/api/public/keyword-lookup?' + params, {
      signal, cache: 'no-store'
    });
    if (response.status === 429) {
      const raw = response.headers.get('retry-after');
      const seconds = /^\d+$/.test(raw) && +raw > 0 && +raw <= 86400 ? +raw : 60;
      const until = Date.now() + seconds * 1000;
      // 본문을 기다리는 동안에도 서버가 지정한 시각부터 적용한다.
      const retry = { reason:'rate_limited', until };
      write(retryKey, retry);
      const data = await response.json().catch(() => null);
      if (data?.reason === 'daily_limit') {
        retry.reason = 'daily_limit';
        write(retryKey, retry);
      }
      return { ok:false, ...retry };
    }
    const data = await response.json();
    return response.ok ? data : { ok:false, reason:data.reason };
  }

  function cancelLookup() {
    clearTimeout(pending?.timer);
    pending?.controller?.abort();
    pending = null;
    busy(false);
  }

  function lookup(value, mode = 'submit') {
    const input = cleanWord(value).trim();
    const { words, error } = parseQuery(input);
    query.value = input;
    inputError(error);
    if (error) {
      if (mode !== 'submit') {
        cancelLookup();
        state = null;
        get('results').hidden = get('message').hidden = true;
        setReadingMode(false);
        get('quota').hidden = false;
        updateQuota();
      }
      query.focus();
      return;
    }
    const key = groupKey(words);
    if (pending?.key === key && mode === 'submit') return;
    state = null;
    setReadingMode(true);
    get('live').textContent = '';
    get('quota').hidden = false;
    updateQuota();
    if (key && mode === 'submit') {
      const url = new URL(location.href);
      if (url.searchParams.get('q') !== input) {
        url.searchParams.set('q', input);
        history.pushState(null, '', url);
      }
    }
    runLookup(words, key, mode === 'history');
  }

  async function runLookup(words, key, fromHistory = false) {
    cancelLookup();
    if (!key) return problem('keyword_required');
    const hit = cached().find(entry => entry.key === key);
    if (hit) return showResults(words, hit.data);
    const retry = cooldown();
    if (retry) return problem(retry.reason, retry.until);
    const current = usage();
    if (current.used >= 3 && !current.words.includes(key)) return problem('device_limit');
    if (fromHistory) return problem('confirm');

    busy(true);
    const delay = nextRequest - performance.now();
    if (delay > 0) {
      // 마지막 말만 남기고, 전송 직전에 다른 탭의 결과와 남은 횟수도 다시 읽는다.
      pending = { key, timer:setTimeout(() => runLookup(words, key), Math.ceil(delay)) };
      return;
    }
    const controller = new AbortController();
    pending = { key, controller };
    // 응답 본문까지 12초 안에 받고, 중단된 요청이 새 검색의 상태를 바꾸지 않게 한다.
    const deadline = window.setTimeout(() => controller.abort(), 12000);
    const aborted = new Promise((_, reject) => {
      controller.signal.addEventListener('abort', () => reject(new Error('조회 중단')), { once: true });
    });
    try {
      const requestedDay = day();
      const request = requestKeyword(words, controller.signal);
      nextRequest = performance.now() + 1500;
      const data = await Promise.race([request, aborted]);
      if (pending?.controller !== controller) return;
      if (!data.ok || !Array.isArray(data.related)) return problem(data.reason, data.until);
      // 받지 못해서 빈 것을 '자료가 없다'고 하지 않는다.
      if (!hasResults(data, words)) return problem(data.missing?.length ? 'source_unavailable' : 'empty');
      save(key, { ...data, words }, requestedDay);
      busy(false);
      showResults(words, data);
    } catch {
      if (pending?.controller === controller) {
        const pause = cooldown();
        problem(pause?.reason, pause?.until);
      }
    } finally {
      window.clearTimeout(deadline);
      if (pending?.controller === controller) {
        pending = null;
        busy(false);
      }
    }
  }

  function restore(back) {
    const word = new URLSearchParams(location.search).get('q');
    if (word !== null) return lookup(word, back ? 'history' : 'initial');
    cancelLookup();
    state = null;
    const retry = cooldown();
    setReadingMode(!!retry);
    inputError();
    get('message').hidden = get('results').hidden = true;
    get('quota').hidden = false;
    get('live').textContent = query.value = '';
    updateQuota();
    if (retry) problem(retry.reason, retry.until);
  }

  // 입력 전체를 자르지 않는다. 붙여넣은 줄바꿈도 낱말 안의 공백으로 보존한다.
  function guardLength(event) {
    const text = event.clipboardData?.getData('text/plain') ?? event.data;
    if (!text || event.isComposing || !event.cancelable) return;
    if (text !== cleanWord(text)) {
      event.preventDefault();
      query.setRangeText(cleanWord(text), query.selectionStart, query.selectionEnd, 'end');
      query.dispatchEvent(new Event('input', { bubbles:true }));
    }
  }
  query.addEventListener('paste', guardLength);
  query.addEventListener('beforeinput', guardLength);
  query.addEventListener('compositionend', () => inputError(parseQuery(query.value).error));
  query.addEventListener('input', event => {
    if (!event.isComposing) inputError(parseQuery(query.value).error);
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    lookup(query.value);
  });
  form.querySelectorAll('[data-word]').forEach(button => {
    button.addEventListener('click', () => lookup(button.dataset.word));
  });
  get('action').addEventListener('click', () => {
    if (state === 'keyword_required' || state === 'empty') {
      query.focus();
      query.select();
    } else lookup(query.value);
  });
  headers.forEach(th => th.querySelector('button').addEventListener('click', () => {
    const next = th.dataset.column;
    ascending = column === next ? !ascending : next === 'keyword';
    column = next;
    table();
  }));
  filter.addEventListener('input', () => {
    table();
    get('live').textContent = '연관 키워드 ' + related.length + '개 중 ' + visibleRows.length + '개 표시';
  });
  narrow.addEventListener('change', () => {
    if (!get('results').hidden && !pending) {
      comparisonTable();
      table();
    }
  });
  window.addEventListener('popstate', restore);
  window.addEventListener('pageshow', updateQuota);
  window.addEventListener('storage', updateQuota);
  function resetAtMidnight() {
    const next = Date.parse(day() + 'T00:00:00+09:00') + 86400000;
    window.setTimeout(() => {
      if (state === 'device_limit') {
        get('message').hidden = true;
        get('quota').hidden = false;
      }
      updateQuota();
      resetAtMidnight();
    }, next - Date.now() + 20);
  }
  restore(performance.getEntriesByType('navigation')[0]?.type === 'back_forward');
  resetAtMidnight();
})();
