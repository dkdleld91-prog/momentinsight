(() => {
  'use strict';

  const get = id => document.getElementById(id);
  const root = get('mo-sample-data');
  if (!root) return;
  const loading = get('mo-sample-loading');
  const retry = get('mo-sample-retry');
  const chart = get('mo-sample-chart');
  const contact = document.querySelector('.mo-sample-contact');
  const phone = matchMedia('(max-width:760px)');
  function placeContact() {
    root.parentElement.insertBefore(contact, phone.matches ? loading : null);
  }
  if (phone.matches) placeContact();
  phone.addEventListener('change', placeContact);

  const number = value => Number.isFinite(value) ? value.toLocaleString('ko-KR') : '–';
  const rank = value => value === null ? '자료 없음' : value === 0 ? '300위 밖' : number(value) + '위';
  const shortDate = date => date.slice(5).replace('-', '.');
  const period = (from, to) => shortDate(from) + ' – ' + shortDate(to);

  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function plot(detail) {
    chart.dispatchEvent(new CustomEvent('mo:plot', { detail }));
  }

  function change(now, old, compact = false) {
    if (old === 0 && now > 0) return element('span', '진입', 'mo-sample-up');
    if (old > 0 && now === 0) return element('span', '300위 밖', 'mo-sample-down');
    if (!old || !now) return element('span', '–');
    if (old === now) return element('span', compact ? '–' : '변동 없음', 'mo-muted');
    const up = old > now;
    const steps = Math.abs(now - old);
    const text = steps + (up ? '계단 상승' : '계단 하락');
    const outcome = element('span', compact ? null : text, up ? 'mo-sample-up' : 'mo-sample-down');
    if (compact) {
      const badge = element('span', (up ? '▲' : '▼') + steps);
      badge.setAttribute('aria-hidden', 'true');
      outcome.append(badge, element('span', text, 'mo-sr'));
    }
    return outcome;
  }

  function sparkline(values) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 106 28');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('aria-hidden', 'true');
    const ranked = values.filter(v => v > 0);
    const best = Math.min(...ranked);
    const range = Math.max(...ranked) - best;
    const line = document.createElementNS(svg.namespaceURI, 'path');
    const path = values.map((v, i) => {
      if (!(v > 0)) return '';
      const x = 2 + 102 * i / (values.length - 1);
      const y = range ? 3 + 22 * (v - best) / range : 14;
      // A zero-length segment with a round cap preserves an isolated observation.
      return (values[i - 1] > 0 ? 'L' : 'M') + x + ' ' + y + (values[i + 1] > 0 ? '' : 'h0');
    });
    line.setAttribute('d', path.join(' '));
    line.setAttribute('vector-effect', 'non-scaling-stroke');
    svg.append(line);
    return svg;
  }

  function rankDay(date, value, previous) {
    const cell = element('li');
    const time = element('time', shortDate(date));
    time.dateTime = date;
    const grade = value > 0 ? [3, 5, 7, 10, 15, 20, 30, 50, Infinity].findIndex(limit => value <= limit) : -1;
    const place = element('strong', rank(value));
    if (grade >= 0) place.dataset.grade = grade;
    const delta = previous == null ? '' : '전날 대비 ' + change(value, previous).textContent;
    cell.title = [date, rank(value), delta].filter(Boolean).join(' · ');
    cell.append(time, place, element('span', delta, 'mo-sr'));
    return cell;
  }

  function trackers(items) {
    const koreaToday = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
    const day = Date.parse(koreaToday + 'T00:00:00Z');
    const dates = Array.from({ length: 31 }, (_, i) => new Date(day - (30 - i) * 86400000).toISOString().slice(0, 10));
    get('mo-track-period').textContent = period(dates[0], dates[30]);
    get('mo-track-name').textContent = items[0].name.replace(/^\[예시\]\s*/, '');

    const older = get('mo-track-older');
    const expand = get('mo-track-expand');
    expand.addEventListener('click', () => {
      older.hidden = !older.hidden;
      expand.setAttribute('aria-expanded', String(!older.hidden));
      expand.querySelector('span').textContent = older.hidden ? '날짜 모두 보기' : '최근 7일만 보기';
    });

    // 선택한 항목이 그래프 맨 앞으로 이동해도 색은 원래 카드 순서를 따른다.
    const series = items.map((item, track) => ({
      name: item.keyword,
      track,
      values: dates.map((_, i) => item.ranks[30 - i] ?? null)
    }));
    const list = get('mo-track-list');
    const options = items.map((item, i) => {
      const button = element('button', null, 'mo-track-option mo-card');
      button.type = 'button';
      button.dataset.track = i;
      button.setAttribute('aria-controls', 'mo-track-stats mo-sample-chart mo-track-days mo-track-older');
      const values = series[i].values;
      const delta = change(values[30], values[0], true);
      delta.prepend(element('span', '30일 전보다 ', 'mo-sr'));
      button.append(element('strong', item.keyword),
        element('span', rank(values[30]), 'mo-track-current'), delta, sparkline(values));
      button.addEventListener('click', () => select(i));
      return button;
    });
    list.replaceChildren(...options);

    function select(index) {
      options.forEach((option, i) => option.setAttribute('aria-pressed', String(i === index)));
      const item = items[index];
      const values = series[index].values;
      const others = series.filter((_, i) => i !== index);
      const ranked = values.filter(value => value > 0);
      const checks = values.filter(value => value !== null).length;
      const outside = values.filter(value => value === 0).length;
      const keyword = get('mo-track-keyword');
      keyword.dataset.track = index;
      keyword.textContent = item.keyword;
      get('mo-track-others').replaceChildren(...others.map(other => {
        const label = element('span', other.name);
        label.dataset.track = other.track;
        return label;
      }));
      const absence = get('mo-track-absence');
      const gaps = [];
      if (outside) gaps.push('300위 밖 ' + outside + '일');
      if (checks < dates.length) gaps.push('자료 없음 ' + (dates.length - checks) + '일');
      absence.hidden = !gaps.length;
      absence.textContent = gaps.join(' · ');

      const stats = [
        ['지금 순위', rank(values[30])],
        ['최고 순위', ranked.length ? rank(Math.min(...ranked)) : rank(outside ? 0 : null)],
        ['30일 전보다', change(values[30], values[0]), rank(values[0]) + ' → ' + rank(values[30])],
        ['기록한 날', checks + '일']
      ];
      get('mo-track-stats').replaceChildren(...stats.map(([key, content, detail]) => {
        const cell = element('div');
        const dd = element('dd');
        dd.append(content);
        if (detail) dd.append(element('small', detail, 'mo-muted'));
        cell.append(element('dt', key), dd);
        return cell;
      }));
      const days = dates.map((date, day) => rankDay(date, values[day], values[day - 1]));
      days[30].setAttribute('aria-current', 'date');
      older.parentElement.dataset.track = index;
      older.replaceChildren(...days.slice(0, -7));
      get('mo-track-days').replaceChildren(...days.slice(-7));
      plot({
        title: item.keyword + ' 날짜별 순위',
        dates, unit: '위',
        series: [series[index], ...others]
      });
    }
    select(0);
  }

  function metric(label, value, diff, selectable = false) {
    const cell = element(selectable ? 'button' : 'div', null, 'mo-ai-metric');
    if (selectable) {
      cell.type = 'button';
      cell.setAttribute('aria-controls', chart.id);
    }
    cell.append(element('span', label), element('strong', value));
    if (diff) {
      const color = diff.startsWith('+') ? 'mo-sample-up' : diff.startsWith('-') ? 'mo-sample-down' : 'mo-muted';
      cell.append(element('span', diff, color));
    }
    return cell;
  }

  function barTable(id, rows, total, includePosition) {
    const max = Math.max(1, ...rows.map(entry => entry.imp));
    const lines = rows.map(entry => {
      const row = element('tr');
      const nameCell = element('th');
      nameCell.scope = 'row';
      const bar = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      bar.setAttribute('aria-hidden', 'true');
      const fill = document.createElementNS(bar.namespaceURI, 'rect');
      fill.setAttribute('width', 100 * entry.imp / max + '%');
      fill.setAttribute('height', '100%');
      fill.setAttribute('rx', '4');
      bar.append(fill);
      nameCell.append(bar, element('span', entry.n));
      row.append(nameCell, element('td', number(entry.imp)), element('td', number(entry.clk)));
      if (includePosition) row.append(element('td', entry.pos == null ? '–' : number(entry.pos) + '위'));
      return row;
    });

    const otherImp = total.imp - rows.reduce((sum, r) => sum + r.imp, 0);
    const otherClk = total.clk - rows.reduce((sum, r) => sum + r.clk, 0);
    if (otherImp > 0 && otherClk >= 0) {
      const row = element('tr', null, 'mo-sample-other');
      const label = element('th', '그 밖');
      label.scope = 'row';
      row.append(label, element('td', number(otherImp)), element('td', number(otherClk)));
      if (includePosition) row.append(element('td', '–'));
      lines.push(row);
    }
    get(id).replaceChildren(...lines);
  }

  function visibility(data) {
    const { cur, prev, pct, diff } = data.sum;
    const signed = value => (value > 0 ? '+' : '') + number(value);
    get('mo-ai-site').textContent = data.site;
    get('mo-ai-period').textContent = period(data.from, data.to);
    get('mo-ai-compare').textContent = '그 전 ' + prev.days + '일 대비';
    const impressions = metric('노출', number(cur.imp) + '번', signed(pct.imp) + '%', true);
    const clicks = metric('클릭', number(cur.clk) + '번', signed(pct.clk) + '%', true);
    get('mo-ai-metrics').replaceChildren(impressions, clicks,
      metric('클릭률', number(cur.ctr) + '%', signed(diff.ctr) + '%p'),
      metric('평균 순위', number(cur.pos) + '위', '그전 ' + number(prev.pos) + '위'));
    const share = (label, part, total) => total > 0 ? '전체 ' + label + '의 ' + (part / total * 100).toFixed(1) + '%' : '';
    get('mo-ai-part').replaceChildren(
      metric('노출 ' + number(cur.imp) + '번 중', number(cur.ai) + '번', share('노출', cur.ai, cur.imp)),
      metric('클릭 ' + number(cur.clk) + '번 중', number(cur.aic) + '번', share('클릭', cur.aic, cur.clk)));
    barTable('mo-ai-queries', data.queries, cur, true);
    barTable('mo-ai-pages', data.aipages, { imp: cur.ai, clk: cur.aic }, false);

    function show(isClicks) {
      impressions.setAttribute('aria-pressed', String(!isClicks));
      clicks.setAttribute('aria-pressed', String(isClicks));
      plot({
        title: '구글 검색과 그중 AI 개요·AI 모드 ' + (isClicks ? '클릭' : '노출'),
        dates: data.cur.map(row => row.d), unit: '번',
        series: [
          { name: '구글 검색', values: data.cur.map(row => isClicks ? row.clk : row.imp) },
          { name: '그중 AI 개요·AI 모드', values: data.cur.map(row => isClicks ? row.aic : row.ai) }
        ]
      });
    }
    impressions.addEventListener('click', () => show(false));
    clicks.addEventListener('click', () => show(true));
    show(false);
  }

  async function load() {
    const message = loading.querySelector('span');
    root.hidden = false;
    loading.className = 'mo-sr';
    loading.hidden = false;
    retry.hidden = true;
    message.textContent = '자료를 불러오는 중입니다.';
    try {
      const response = await fetch('/mi-open-sample.json');
      if (!response.ok) throw new Error('sample');
      const data = await response.json();
      const page = document.body.dataset.page;
      if (page === 'ai-visibility') visibility(data.aiVisibility);
      else trackers(page === 'shopping-rank' ? data.shopping : data.place);
      root.removeAttribute('inert');
      root.removeAttribute('aria-busy');
      loading.hidden = true;
    } catch {
      root.hidden = true;
      loading.className = 'mo-card mo-pad mo-sample-loading';
      message.textContent = '자료를 불러오지 못했습니다.';
      retry.hidden = false;
    }
  }
  retry.addEventListener('click', load);
  load();
})();
