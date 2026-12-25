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
      ? Array.from(new Set(saved.words.filter(w => typeof w === 'string').map(normalize).filter(Boolean))) : [];
    return { day: day(), words, used: words.length };
  }

  function updateQuota() {
    const left = Math.max(0, 3 - usage().used);
    get('left').textContent = left ? '오늘 ' + left + '번 남음' : '오늘 3번을 모두 봤습니다 ·';
    get('more').hidden = left > 0;
    get('quota').classList.toggle('mo-kw-spent', !left);
    get('quota').querySelectorAll('i').forEach((tick, i) => tick.classList.toggle('mo-kw-used', i >= left));
  }

  const validRow = row => typeof row?.keyword === 'string' && !!normalize(row.keyword);
  function cached() {
    const saved = read(cacheKey);
    if (saved?.version !== 1 || saved.day !== day() || !Array.isArray(saved.results)) return [];
    return saved.results.filter(entry => {
      const data = entry?.data;
      return data?.ok === true && validRow(data) && normalize(data.keyword) === entry.key &&
        (data.exact === null || (validRow(data.exact) && normalize(data.exact.keyword) === entry.key)) &&
        Array.isArray(data.related) && data.related.every(validRow) && (hasMetrics(data.exact) || data.related.length);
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
    results.push({ key, data });
    write(cacheKey, { version: 1, day: requestedDay, results });
    updateQuota();
  }

  function display(row, key) {
    const value = row[key];
    if (Number.isFinite(value) && key === 'ctr') return ctr.format(value) + '%';
    if (Number.isFinite(value) && key === 'clicks') return clicks.format(value);
    const label = row[key + 'Label'];
    if (typeof label === 'string' && label.trim()) return label;
    if (key === 'competition') return typeof value === 'string' && value || '–';
    return Number.isFinite(value) ? number.format(value) : '–';
  }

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
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function bar(ratio) {
    const track = svg('svg', { 'aria-hidden': 'true' });
    track.append(svg('rect', { width: Math.min(100, 100 * ratio) + '%', height: '100%', rx: 3 }));
    return track;
  }

  let related = [];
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

  function mark(point) {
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
    placeTip(point);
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
  document.addEventListener('pointerdown', event => {
    if (active && !plot.contains(event.target) && !tip.contains(event.target)) mark(null);
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') mark(null);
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
    const w = plot.clientWidth, h = plot.clientHeight;
    if (!w || !h) return;
    const focused = plot.contains(document.activeElement);
    const previous = tabPoint?.row;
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

  function detail(row, id, seen) {
    const tr = make('tr');
    tr.id = id;
    tr.hidden = true;
    tr.className = 'mo-kw-detail';
    const td = make('td');
    td.colSpan = 3;
    const list = make('dl');
    for (const key of detailKeys) {
      const group = make('div');
      group.append(make('dt', labels[key]), make('dd', display(row, key)));
      list.append(group);
    }
    const button = make('button', seen ? '다시 보기' : '이 말로 조회 · 1번 사용');
    button.type = 'button';
    button.className = 'mo-btn';
    button.addEventListener('click', () => lookup(row.keyword));
    td.append(list, button);
    tr.append(td);
    return tr;
  }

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
    const head = ['조회일', ...tableKeys.map(key => labels[key]), get('adDepth').previousElementSibling.textContent];
    const rows = exportRows(keys).map(values => [checkedDate, ...values]);
    const quote = value => '"' + value.replace(/"/g, '""') + '"';
    const content = [head, ...rows].map(values => values.map(quote).join(',')).join('\r\n');
    const link = make('a');
    link.href = URL.createObjectURL(new Blob(['\uFEFF', content], { type: 'text/csv;charset=utf-8' }));
    link.download = '키워드-조회-' + (checkedDate || day()) + '.csv';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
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
        action.setAttribute('aria-expanded', 'false');
        action.setAttribute('aria-controls', extra.id);
        tr.addEventListener('click', () => {
          extra.hidden = !extra.hidden;
          action.setAttribute('aria-expanded', String(!extra.hidden));
        });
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
    get('chart').hidden = !related.length && !exact;
    get('data').classList.toggle('mo-kw-standalone', get('chart').hidden);
    drawPlot();
  }

  function focusResult(heading) {
    if (!get('length').hidden) return;
    heading.classList.add('mo-kw-auto-focus');
    heading.addEventListener('blur', () => heading.classList.remove('mo-kw-auto-focus'), { once: true });
    heading.focus();
  }

  function showResults(word, data) {
    state = null;
    exact = hasMetrics(data.exact) ? { ...data.exact, keyword: word } : null;
    const row = exact || {};
    related = data.related.filter(validRow).slice(0, 80);
    filter.value = '';
    column = 'volume';
    ascending = false;
    get('title').textContent = word;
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
    get('message').hidden = true;
    get('results').hidden = false;
    table(false);
    focusResult(get('title'));
    // 표 아래쪽에서 세 번째 조회를 시작했을 때도 횟수 안내가 화면에 들어오게 한다.
    if (!get('more').hidden && get('length').hidden) form.scrollIntoView({ block: 'nearest' });
    const summary = exact ? '월 검색수 ' + display(row, 'volume') : get('related-only').textContent;
    get('live').textContent = word + ' ' + summary + ', 연관 키워드 ' + related.length + '개';
  }

  const messages = {
    keyword_required: ['검색어 하나를 넣어 보세요', '', '검색어 입력'],
    confirm: ['이 검색어를 다시 조회할까요?', '', '다시 조회'],
    empty: ['이 검색어의 자료가 없습니다', '더 짧은 말이나 비슷한 말로 넣어 보세요.', '검색어 수정'],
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
      get('message').hidden = true;
      get('metrics').hidden = false;
      get('related-only').hidden = true;
      get('results').hidden = false;
      get('live').textContent = '조회 중';
    }
  }

  async function requestKeyword(word, signal) {
    const response = await fetch('/api/public/keyword-lookup?' + new URLSearchParams({ keyword: word }), {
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
    get('length').hidden = value.length <= query.maxLength;
    if (!get('length').hidden) return;
    const word = cleanWord(value).trim();
    const key = normalize(word);
    if (pending?.key === key && mode === 'submit') return;
    state = null;
    setReadingMode(true);
    query.value = word;
    query.removeAttribute('aria-invalid');
    get('live').textContent = '';
    get('quota').hidden = false;
    updateQuota();
    if (key && mode === 'submit') {
      const url = new URL(location.href);
      if (url.searchParams.get('q') !== word) {
        url.searchParams.set('q', word);
        history.pushState(null, '', url);
      }
    }
    runLookup(word, key, mode === 'history');
  }

  async function runLookup(word, key, fromHistory = false) {
    cancelLookup();
    if (!key) return problem('keyword_required');
    const hit = cached().find(entry => entry.key === key);
    if (hit) return showResults(word, hit.data);
    const retry = cooldown();
    if (retry) return problem(retry.reason, retry.until);
    const current = usage();
    if (current.used >= 3 && !current.words.includes(key)) return problem('device_limit');
    if (fromHistory) return problem('confirm');

    busy(true);
    const delay = nextRequest - performance.now();
    if (delay > 0) {
      // 마지막 말만 남기고, 전송 직전에 다른 탭의 결과와 남은 횟수도 다시 읽는다.
      pending = { key, timer:setTimeout(() => runLookup(word, key), Math.ceil(delay)) };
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
      const request = requestKeyword(word, controller.signal);
      nextRequest = performance.now() + 1500;
      const data = await Promise.race([request, aborted]);
      if (pending?.controller !== controller) return;
      if (!data.ok || !Array.isArray(data.related)) return problem(data.reason, data.until);
      if (!hasMetrics(data.exact) && !data.related.length) return problem('empty');
      save(key, data, requestedDay);
      busy(false);
      showResults(word, data);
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
    if (word !== null && word.length <= query.maxLength) return lookup(word, back ? 'history' : 'initial');
    cancelLookup();
    state = null;
    const retry = cooldown();
    setReadingMode(!!retry);
    get('length').hidden = word === null;
    get('message').hidden = get('results').hidden = true;
    get('quota').hidden = false;
    get('live').textContent = query.value = '';
    query.removeAttribute('aria-invalid');
    updateQuota();
    if (retry) problem(retry.reason, retry.until);
  }

  // maxlength가 붙여넣은 말을 60자에서 조용히 잘라 다른 키워드로 보내지 않게 한다.
  function guardLength(event) {
    const text = event.clipboardData?.getData('text/plain') ?? event.data;
    if (!text || event.isComposing || !event.cancelable) return;
    if (query.value.length - (query.selectionEnd - query.selectionStart) + text.length > query.maxLength) {
      event.preventDefault();
      get('length').hidden = false;
    } else if (text !== cleanWord(text)) {
      event.preventDefault();
      query.setRangeText(cleanWord(text), query.selectionStart, query.selectionEnd, 'end');
      query.dispatchEvent(new Event('input', { bubbles:true }));
    }
  }
  query.addEventListener('paste', guardLength);
  query.addEventListener('beforeinput', guardLength);
  // 한글 조합은 막을 수 없어 브라우저가 60자에서 자른다. 자른 뒤에 알린다.
  query.addEventListener('compositionend', () => {
    get('length').hidden = query.value.length < query.maxLength;
  });
  query.addEventListener('input', () => {
    get('length').hidden = true;
    query.removeAttribute('aria-invalid');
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
    if (!get('results').hidden && !pending) table();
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
