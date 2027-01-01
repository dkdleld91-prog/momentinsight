(() => {
  'use strict';
  const get = name => document.getElementById('mo-kw-' + name);
  const query = get('query');
  const form = get('form');
  const initialStatus = get('status').textContent;
  const trendsUrl = get('trends').href;
  // 표에서 뺀 경쟁 정도와 소수점 자릿수도 기존 내려받기 양식에는 유지한다.
  const labels = { keyword:'키워드', volume:'검색수', pcVolume:'PC', mobileVolume:'모바일',
    clicks:'광고 평균 클릭', ctr:'광고 클릭률', competition:'경쟁' };
  const tableKeys = Object.keys(labels);
  const number = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 3 });
  const clicks = new Intl.NumberFormat('ko-KR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const ctr = new Intl.NumberFormat('ko-KR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const cleanWord = word => word.replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]/g, ' ');
  const normalize = word => cleanWord(word).normalize('NFKC').toLowerCase().replace(/\s+/g, '');
  const day = (timestamp = Date.now()) => new Date(timestamp + 9 * 3600000).toISOString().slice(0, 10);
  // '최근 30일 글 수'는 서버가 UTC 0시(한국 오전 9시)를 지나면 다시 센다. 그 전에 받아 둔 결과는 다시 받는다(횟수는 그대로).
  const epoch = (timestamp = Date.now()) => Math.floor(timestamp / 86400000);
  const cacheVersion = 2; // 2 = 견줌 줄에 기기별 검색수가 든 응답(2027-01). 앞 판 저장본은 버리고 다시 받는다
  // 서버가 답을 만들기 시작한 시각. 서버가 적는 꼴(ISO, 예: 2027-01-02T00:30:00.000Z) 그대로일 때만 믿는다.
  // 없거나 다른 꼴이면 null — 언제 센 것인지 알 수 없는 답은 하루 보관에 넣지 않는다.
  const serverTime = data => {
    const text = data?.checkedAt;
    const time = typeof text === 'string' ? Date.parse(text) : NaN;
    return Number.isFinite(time) && new Date(time).toISOString() === text ? time : null;
  };
  // 그 결과를 서버가 센 날(UTC). 브라우저가 받은 때가 아니라 서버 시각으로 본다:
  // 오전 9시 직전에 센 답을 9시 뒤에 받아도 '오늘 것'으로 붙들지 않는다(다음에 볼 때 횟수 없이 다시 받는다).
  // 기기 시계가 하루쯤 틀린 기기에서는 붙들지 못해 볼 때마다 다시 받는다(횟수는 줄지 않는다). 시계 차이를 어림해 맞추지는 않는다.
  const stamp = data => serverTime(data) === null ? null : epoch(serverTime(data));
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
    return rows.some(row => hasMetrics(row) || Number.isFinite(row.bid1)) ? rows : [];
  }

  // 화면에 실제로 보일 것이 있는가(숨기는 '200건 이상'만 있으면 결과가 아니다).
  const hasContent = content => ['blog', 'cafe', 'kin'].some(key => Number.isFinite(content?.[key]?.total) && content[key].capped !== true) ||
    !!recentPosts(content?.blog) || !!content?.kin?.questions?.length;

  const hasEstimate = expected => Number.isFinite(expected?.clicks) || Number.isFinite(expected?.cost);

  function hasResults(data, words) {
    return hasMetrics(data.exact) || data.related.some(validRow) || !!data.bids || hasContent(data.content) ||
      comparisonRows(data, words).length >= 2;
  }

  // keep 이 false 면 글 수 한도를 다 써서 비어 있는 답이다. 한도가 풀리면 나오므로 하루 동안 붙들지 않는다.
  const complete = data => Array.isArray(data.missing) && data.missing.length === 0 && data.keep !== false;

  function cached() {
    const saved = read(cacheKey);
    if (saved?.version !== cacheVersion || saved.day !== day() || !Array.isArray(saved.results)) return [];
    return saved.results.filter(entry => {
      const data = entry?.data;
      if (data?.ok !== true || !validRow(data)) return false;
      if (!complete(data) || stamp(data) !== epoch()) return false;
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
    if (complete(data) && stamp(data) !== null) results.push({ key, data });
    write(cacheKey, { version: cacheVersion, day: requestedDay, results });
    updateQuota();
  }

  function exportValue(row, key) {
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
      .some(key => exportValue(row, key) !== '–');
  }

  function make(tag, text) {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function showMissing(missing, words) {
    const names = { bids:'예상 입찰가', expected:'예상 클릭·비용', compare:'비교 키워드의 검색수', content:'글 수' };
    const keys = Object.keys(names).filter(key => missing.includes(key));
    get('partial').hidden = !keys.length;
    retryGroup = keys.length ? { key:groupKey(words), query:words.join(', ') } : null;
    updateQuota();
    if (!keys.length) return;
    const last = keys.pop();
    const prefix = keys.length ? keys.map(key => names[key]).join(', ') + (keys.at(-1) === 'expected' ? '과 ' : '와 ') : '';
    get('missing-text').textContent = prefix + names[last] + (last === 'expected' ? '을' : '를') + ' 받지 못했습니다.';
  }

  const count = (value, unit = '') => Number.isFinite(value) ? number.format(Math.round(value)) + unit : '—';
  const won = value => count(value, '원');
  const percent = value => Number.isFinite(value) ? number.format(Math.round(value * 10) / 10) + '%' : '—';

  function searchVolume(row, withUnit = false) {
    const label = typeof row.volumeLabel === 'string' && row.volumeLabel.trim();
    const value = label || count(row.volume);
    if (!withUnit) return value;
    if (value.endsWith('미만')) return value.replace(/\s*미만$/, '회 미만');
    if (row.volume > 0) return value + '회';
    return value === '—' ? '확인 필요' : value;
  }

  // 기기별 검색수: 네이버가 상한(< 10)으로 준 칸은 그 말 그대로 적는다(CSV 와 같은 값).
  function deviceVolume(row, key) {
    const label = typeof row[key + 'Label'] === 'string' && row[key + 'Label'].trim();
    return label || count(row[key]);
  }

  // 기기별 검색수가 없으면 0으로 간주하지 않는다. 상한이 따로 온 경우에만 범위를 구한다.
  function deviceRange(row, key) {
    if (Number.isFinite(row[key])) return { min:row[key], max:row[key] };
    const bound = /^<\s*([\d,]+)$/.exec(row[key + 'Label'] || '');
    return bound ? { min:0, max:Number(bound[1].replace(/,/g, '')) - 1 } : null;
  }

  function mobileShare(row) {
    const pc = deviceRange(row, 'pcVolume');
    const mobile = deviceRange(row, 'mobileVolume');
    const unknown = { text:'—', note:'최근 30일 · 검색광고 검색수 기준' };
    if (!pc || !mobile || pc.max + mobile.max <= 0) return unknown;
    const low = mobile.min + pc.max > 0 ? mobile.min / (mobile.min + pc.max) * 100 : 0;
    const high = mobile.max + pc.min > 0 ? mobile.max / (mobile.max + pc.min) * 100 : 100;
    if (Math.round(low) === Math.round(high)) {
      return { text:Math.round(low) + '%', note:'PC ' + Math.round(100 - low) + '% · 최근 30일 · 검색광고 기준' };
    }
    if (high - low > 10) return unknown;
    return { text:Math.round(low) + '~' + Math.round(high) + '%', note:'10 미만 기기가 있어 범위로 표시 · 검색광고 기준' };
  }

  function competition(value) {
    if (!value || value === '확인 필요') return '—';
    if (/높/.test(value)) return '높음';
    if (/중|보통/.test(value)) return '보통';
    if (/낮/.test(value)) return '낮음';
    return value;
  }

  function showMarket(word, row) {
    get('title').textContent = word || '키워드 시장 분석';
    get('chip').textContent = word || '조회 전';
    get('path').textContent = word ? '한 달에 이만큼 검색됩니다 · PC·모바일 합산 · 검색광고 키워드도구 최근 30일'
      : '키워드를 입력하면 월 검색수와 클릭 지표를 표시합니다.';
    get('volume').textContent = word ? searchVolume(row, true) : '조회 후 표시';
    get('market-status').textContent = word ? 'PC·모바일 합산 · 최근 30일' : '분석 대기';
    get('kpis').hidden = !word;
    const share = mobileShare(row);
    get('mobile-share').textContent = share.text === '—' ? '확인 필요' : share.text;
    get('mobile-note').textContent = share.note;
    get('adDepth').textContent = Number.isFinite(row.adDepth) ? count(row.adDepth, '개') : '확인 필요';
    // 바깥 주소는 쪽에 적힌 것만 쓰고, 여기서는 낱말만 갈아 끼운다.
    const trends = new URL(trendsUrl);
    if (word) trends.searchParams.set('q', word);
    get('trends').href = trends.href;
  }

  function showBids(row, bids, missing, ready) {
    const ranks = [1, 3, 5];
    const hasBid = ranks.some(rank => Number.isFinite(bids?.['rank' + rank]));
    const expected = bids?.expected;
    const hasExpected = hasEstimate(expected);
    get('research-state').textContent = !ready ? '조회 후 표시' : hasBid && hasExpected ? '확인됨'
      : hasBid || hasExpected ? '일부 확인' : '확인 필요';
    get('no-bids').hidden = !!bids;
    get('ranks').hidden = !bids;
    get('no-bids').textContent = !ready ? '조회 후 표시' : missing.includes('bids') ? '예상 입찰가를 받지 못했습니다.'
      : '이 키워드는 입찰가 추정치가 없습니다.';
    for (const rank of ranks) get('rank' + rank).textContent = won(bids?.['rank' + rank]);
    const hasClicks = row.clicks > 0 || row.ctr > 0;
    get('clicks').textContent = hasClicks ? count(row.clicks, '회') : ready ? '확인 필요' : '—';
    get('ctr').textContent = hasClicks ? percent(row.ctr) : ready ? '확인 필요' : '—';

    const clicksText = count(expected?.clicks, '회');
    const cost = won(expected?.cost);
    const bid = won(bids?.rank1);
    get('bid1').textContent = bid;
    get('cost').textContent = get('expected-cost').textContent = cost;
    get('expected-clicks').textContent = clicksText;
    get('cost-note').textContent = Number.isFinite(expected?.clicks)
      ? '1위 노출 · 월 ' + clicksText + ' 클릭 기준' : '1위 노출 기준 · 검색광고 추정치';
    get('bid-note').textContent = !bids ? '' : hasExpected ? '검색광고 예상 실적 API · 모바일 · 1위 입찰가 기준 한 달 추정치'
      : missing.includes('expected') ? '예상 클릭·비용을 받지 못했습니다.' : '예상 클릭·비용은 이 키워드에 제공되지 않았습니다.';

    const summary = get('summary-cost');
    if (!bids) {
      summary.textContent = missing.includes('bids') ? '예상 입찰가를 받지 못했습니다.' : '이 키워드는 입찰가 추정치가 없습니다';
      return;
    }
    summary.replaceChildren(make('b', '1위'), make('span', ' 노출 입찰가 '), make('b', bid));
    if (hasExpected) {
      summary.append(make('span', ' · 한 달 예상 '), make('b', clicksText), make('span', ' 클릭 / '), make('b', cost));
    } else {
      summary.append(make('span', missing.includes('expected') ? ' · 예상 클릭·비용을 받지 못했습니다.' : ' · 예상 실적 없음'));
    }
  }

  function recentPosts(blog) {
    if (!Number.isFinite(blog?.recent30d)) return '';
    const { recent30d, recentOf, recentSort } = blog;
    if (recentSort === 'sim') {
      return Number.isFinite(recentOf) && recentOf > 0
        ? '검색 상위 ' + number.format(recentOf) + '개 중 최근 30일 ' + count(recent30d, '개') : '';
    }
    const amount = recent30d >= 100 ? '100건 이상' : count(recent30d, '건');
    const label = recent30d >= 100 ? '체험단·리뷰 포화' : recent30d >= 30 ? '활발' : '여유';
    return '최근 30일 ' + amount + ' 발행 · ' + label;
  }

  function isKin(link) {
    return typeof link === 'string' && /^https:\/\/kin\.naver\.com\//.test(link);
  }

  function showContent(content, ready) {
    const recent = recentPosts(content?.blog);
    const kin = content?.kin;
    const questions = Array.isArray(kin?.questions)
      ? kin.questions.filter(q => typeof q?.title === 'string' && q.title.trim()).slice(0, 2) : [];
    // 상한에 걸린 총 글 수는 숨긴다. 최근 글이나 질문이 남은 카드만 유지한다.
    const extras = { blog:recent, kin:questions.length };
    let visible = 0;
    for (const key of ['blog', 'cafe', 'kin']) {
      const item = content?.[key];
      const cell = get(key);
      cell.hidden = item?.capped === true;
      cell.textContent = cell.hidden ? '' : count(item?.total, '건');
      cell.parentElement.hidden = cell.hidden && !extras[key];
      if (!cell.parentElement.hidden) visible++;
    }
    get('content').hidden = !visible;
    get('recent').textContent = ready ? recent || '글 총량' : '글 총량 · 최근 30일 발행';
    const list = get('questions-list');
    list.setAttribute('aria-label', kin?.questionsSort === 'sim' ? '관련 질문' : '최근 질문');
    list.replaceChildren();
    if (ready && !questions.length) {
      const note = make('li', !kin ? '질문 확인 못 함' : kin.questionsSort === 'sim' ? '관련 질문 없음' : '최근 질문 없음');
      note.className = 'mo-kw-note';
      list.append(note);
    }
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
  let exact;
  let checkedDate;
  let column = 'volume';
  const headers = document.querySelectorAll('.mo-kw-table thead th');
  const sortButtons = get('sorts').querySelectorAll('[data-sort]');

  function addRow(body, values) {
    const tr = make('tr');
    const name = make('th', values[0]);
    name.scope = 'row';
    tr.append(name);
    for (const text of values.slice(1)) tr.append(make('td', text));
    body.append(tr);
  }

  function comparisonTable() {
    const body = get('compare-rows');
    body.replaceChildren();
    body.parentElement.hidden = !candidates.length;
    get('compare-empty').hidden = !!candidates.length;
    get('single').hidden = candidates.length !== 1;
    for (const row of candidates) {
      addRow(body, [
        row.keyword, searchVolume(row), mobileShare(row).text, row.clicks ? count(row.clicks) : '—',
        row.ctr ? percent(row.ctr) : '—', competition(row.competition), won(row.bid1)
      ]);
    }
    // 회원 화면과 같은 규칙: 숫자로 받은 검색수만 적고, 상한(< 20)이나 없음은 '—'.
    const alt = get('summary-alt');
    alt.replaceChildren();
    get('alt').hidden = candidates.length < 2;
    candidates.slice(1).forEach((row, i) => {
      alt.append(make('span', (i ? ' · ' : '') + row.keyword + '(월 '), make('b', row.volume ? count(row.volume) : '—'), make('span', ')'));
    });
    if (candidates.length > 1) alt.append(make('span', ' → 검색수·입찰가를 비교해 대안 후보로'));
  }

  // 입력칸을 편집했더라도 횟수를 이미 센 묶음만 다시 받는다.
  get('again').addEventListener('click', () => {
    updateQuota();
    if (!get('again').hidden) lookup(retryGroup.query);
  });

  const csv = get('csv');
  const expand = get('expand');
  const previewLimit = 4;
  let visibleRows = [];

  // 펼침은 화면에만 적용한다. CSV는 정렬된 전체 목록을 쓴다.
  function setExpanded(open) {
    expand.hidden = visibleRows.length <= previewLimit;
    expand.setAttribute('aria-expanded', String(open));
    expand.textContent = open ? '접기 ↑' : '전체 보기 ↓';
    expand.setAttribute('aria-label', open ? '연관 키워드 접기' : '전체 보기 · 연관 키워드 ' + visibleRows.length + '개');
    Array.from(get('rows').children).forEach((tr, i) => { tr.hidden = !open && i >= previewLimit; });
    markScroll();
  }
  expand.addEventListener('click', () => {
    const open = expand.getAttribute('aria-expanded') !== 'true';
    setExpanded(open);
    if (!open) expand.scrollIntoView({ block:'nearest' });
  });

  const clean = value => String(value).replace(/[\r\n\t]+/g, ' ').replace(/^(\s*[=+@-])/, "'$1");
  function exportRows(keys) {
    const source = exact || { keyword: get('title').textContent };
    return [source, ...visibleRows].map(row => keys.map(key => {
      const value = key === 'keyword' ? row.keyword : exportValue(row, key);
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

  // 정렬에만 상한(< 1,240 → 1,239.5)을 쓴다. 화면 값에는 임의의 검색수를 넣지 않는다. 받지 못한 칸만 맨 뒤로 간다.
  function sortValue(row) {
    if (Number.isFinite(row[column])) return row[column];
    const bound = /^<\s*([\d,]+)$/.exec(row[column + 'Label'] || '');
    return bound ? Number(bound[1].replace(/,/g, '')) - 0.5 : null;
  }

  function compare(a, b) {
    if (column === 'keyword') return a.keyword.localeCompare(b.keyword, 'ko');
    const x = sortValue(a);
    const y = sortValue(b);
    if (x === null || y === null) return Number(x === null) - Number(y === null);
    return y - x;
  }

  function table(open = expand.getAttribute('aria-expanded') === 'true') {
    visibleRows = related.slice().sort(compare);
    csv.disabled = !exact && !visibleRows.length;
    const ready = !!candidates.length;
    get('sorts').hidden = !ready || (!exact && !related.length);
    get('no-rows').hidden = !ready || !!related.length;
    sortButtons.forEach(button => {
      button.setAttribute('aria-pressed', String(button.dataset.sort === column));
      button.disabled = !related.length;
    });
    headers.forEach(th => {
      const button = th.querySelector('button');
      if (button) button.disabled = !related.length;
      if (related.length && th.dataset.column === column) th.setAttribute('aria-sort', column === 'keyword' ? 'ascending' : 'descending');
      else th.removeAttribute('aria-sort');
    });
    const fragment = document.createDocumentFragment();
    if (!ready) addRow(fragment, ['조회 후 표시', '-', '-', '-', '-', '-']);
    for (const row of visibleRows) {
      addRow(fragment, [
        row.keyword, searchVolume(row), deviceVolume(row, 'pcVolume'), deviceVolume(row, 'mobileVolume'),
        count(row.clicks, '회'), Number.isFinite(row.ctr) ? row.ctr + '%' : '—'
      ]);
    }
    get('rows').replaceChildren(fragment);
    setExpanded(open);
  }

  document.querySelectorAll('.mo-kw-related [data-sort]').forEach(button => {
    button.addEventListener('click', () => {
      column = button.dataset.sort;
      table();
    });
  });

  // 회원 도구는 조회·결제 요청 없이 누른 줄에 같은 가입 안내 한 개만 옮긴다.
  document.querySelectorAll('[data-member-tool]').forEach(button => {
    button.addEventListener('click', () => {
      get('note').hidden = !!button.closest('.mo-kw-member-tools');
      const place = button.dataset.memberTool;
      get('join-text').textContent = place ? "무료로 가입하면 '" + place + "' 메뉴에서 쓸 수 있습니다" : '무료로 가입하면 쓸 수 있습니다';
      button.parentElement.append(get('join'));
      get('join').hidden = false;
    });
  });

  // 표가 옆으로 더 있으면(좁은 폭) 오른쪽 끝을 흐리게 해 밀어 볼 수 있음을 알린다. 끝까지 밀면 사라진다.
  const scrollBoxes = Array.from(document.querySelectorAll('.mo-kw-page .mo-scroll'));
  function markScroll() {
    for (const box of scrollBoxes) box.classList.toggle('mo-kw-cut', box.scrollWidth - box.clientWidth - box.scrollLeft > 4);
  }
  for (const box of scrollBoxes) {
    box.addEventListener('scroll', markScroll, { passive:true });
    if ('ResizeObserver' in window) {
      const watch = new ResizeObserver(markScroll);
      watch.observe(box);
      if (box.firstElementChild) watch.observe(box.firstElementChild);
    }
  }
  window.addEventListener('resize', markScroll);

  // 해시 이동으로 뒤로 가기 처리가 실행되어 조회 결과가 사라지지 않도록 한다.
  get('summary').querySelectorAll('a').forEach(link => {
    link.addEventListener('click', event => {
      event.preventDefault();
      const section = document.getElementById(link.hash.slice(1));
      section.focus({ preventScroll:true });
      section.scrollIntoView({ block:'start', behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
    });
  });

  function focusResult(heading) {
    if (!get('length').hidden) return;
    heading.classList.add('mo-kw-auto-focus');
    heading.addEventListener('blur', () => heading.classList.remove('mo-kw-auto-focus'), { once: true });
    heading.focus();
  }

  function setStatus(text, tone = '') {
    const status = get('status');
    status.textContent = text;
    status.className = tone;
    status.hidden = !text;
  }

  function setTools(ready) {
    get('join').hidden = true;
    get('save').hidden = !ready;
    get('note').hidden = false;
    get('cta').hidden = !ready;
  }

  function showResults(words = [], data = { related:[] }) {
    state = null;
    const [word] = words;
    const ready = !!word;
    const missing = Array.isArray(data.missing) ? data.missing : [];
    const { bids, content } = data;
    exact = hasMetrics(data.exact) ? { ...data.exact, keyword: word } : null;
    const row = exact || {};
    related = data.related.filter(validRow).slice(0, 50);
    column = 'volume';
    const timestamp = serverTime(data);
    checkedDate = timestamp === null ? '' : day(timestamp).replace(/-/g, '.');
    // 단일 조회에는 비교 배열이 없다. 비교를 못 받은 때도 첫 키워드는 남긴다.
    const comparison = comparisonRows(data, words);
    candidates = words.map((keyword, index) => {
      const match = comparison.find(item => normalize(item.keyword) === normalize(keyword));
      if (!match) return index === 0 ? { ...row, keyword, bid1:bids?.rank1 } : null;
      if (index) return { ...match, keyword };
      // 첫 줄은 ①과 같은 낱말이다. 견줌 줄에 없는 칸(기기별 상한 등)은 조회어 자신의 줄로 채워 ①과 ③이 어긋나지 않게 한다.
      const filled = Object.fromEntries(Object.entries(match).filter(([, value]) => value !== null && value !== undefined));
      return { ...row, ...filled, keyword };
    }).filter(Boolean);
    showMissing(missing, words);
    setTools(ready);
    get('summary').hidden = !ready;
    showMarket(word, row);
    showBids(row, bids, missing, ready);
    comparisonTable();
    table(false);
    showContent(content, ready);
    get('message').hidden = true;
    get('results').hidden = false;
    markScroll();
    if (!ready) return setStatus(initialStatus);

    const others = candidates.length - 1;
    if (!get('partial').hidden) {
      setStatus('일부만 받았습니다. 받지 못한 항목은 아래에 적었습니다.', 'mo-kw-warn');
    } else if (candidates.length < words.length || missing.includes('compare')) {
      setStatus('해당 키워드는 검색량 확인이 필요합니다. 확인된 수치만 표시합니다.', 'mo-kw-warn');
    } else if (!(row.volume > 0) || candidates.some(item => !(item.volume > 0))) {
      setStatus('조회 완료: 해당 키워드는 정확한 월 검색량이 확인되지 않았습니다.', 'mo-kw-warn');
    } else {
      setStatus(others ? '조회 완료: 첫 키워드는 전체 지표, 나머지 ' + others + '개는 비교 표에 표시합니다.'
        : '조회 완료: 월 검색수와 광고 지표를 표시합니다.', 'mo-kw-ok');
    }
    focusResult(get('partial').hidden ? get('summary-title') : get('partial'));
    if (!get('more').hidden && get('length').hidden) form.scrollIntoView({ block:'nearest' });
    const volume = searchVolume(row);
    get('live').textContent = word + (volume !== '—' ? ' 월 검색수 ' + volume : ' 검색량 확인 필요') + ', 연관 키워드 ' + related.length + '개';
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
    setTools(false);
    setStatus('');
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

  let pending, nextRequest = 0;
  function busy(on, size) {
    get('submit').textContent = on ? '조회 중' : '조회';
    form.setAttribute('aria-busy', String(on));
    get('results').setAttribute('aria-busy', String(on));
    get('results').toggleAttribute('inert', on);
    if (on) {
      setTools(false);
      setStatus(size + '개 키워드 조회 중 · 첫 키워드는 전체 지표, 나머지는 비교용 · 보통 5~10초');
      get('partial').hidden = true;
      get('message').hidden = true;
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
        get('read').open = false;
        showResults();
        get('quota').hidden = false;
        updateQuota();
      }
      query.focus();
      return;
    }
    const key = groupKey(words);
    if (pending?.key === key && mode === 'submit') return;
    state = null;
    get('read').open = false;
    get('live').textContent = '';
    get('quota').hidden = false;
    updateQuota();
    if (key && mode === 'submit') {
      const url = new URL(location.href);
      if (url.searchParams.get('q') !== input || url.searchParams.has('keyword') || url.searchParams.has('compare')) {
        url.searchParams.set('q', input);
        url.searchParams.delete('keyword');
        url.searchParams.delete('compare');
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

    busy(true, words.length);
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
      // 비교 키워드의 예상 실적은 표시하지 않는다. 안내와 하루 보관에 같은 누락 목록을 쓴다.
      // 화면에 쓰는 예상 실적은 첫 키워드 것뿐이다: 그것을 받았거나, 1위 입찰가가 없어 애초에 묻지 않은 때에는 못 받은 것이 아니다.
      if (Array.isArray(data.missing) && (hasEstimate(data.bids?.expected) || !Number.isFinite(data.bids?.rank1))) {
        data.missing = data.missing.filter(key => key !== 'expected');
      }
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
    const params = new URLSearchParams(location.search);
    // q 가 먼저다. keyword·compare 는 q 가 없는 주소에서만 읽는다(둘이 함께 있으면 보이던 말과 다른 말이 조회되지 않게).
    const word = params.has('q') ? params.get('q')
      : params.has('keyword') ? [params.get('keyword'), ...params.getAll('compare')].join(', ') : null;
    if (word !== null) return lookup(word, back ? 'history' : 'initial');
    cancelLookup();
    state = null;
    const retry = cooldown();
    get('read').open = false;
    inputError();
    if (!retry) showResults();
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
  window.addEventListener('popstate', restore);
  // 되살아난 화면(뒤로 가기 보관)은 스스로 다시 조회하지 않는다. 남은 횟수만 다시 읽는다.
  window.addEventListener('pageshow', updateQuota);
  window.addEventListener('storage', updateQuota);
  function resetAtMidnight() {
    const next = Date.parse(day() + 'T00:00:00+09:00') + 86400000;
    window.setTimeout(() => {
      if (state === 'device_limit') {
        showResults();
        get('quota').hidden = false;
      }
      updateQuota();
      resetAtMidnight();
    }, next - Date.now() + 20);
  }
  restore(performance.getEntriesByType('navigation')[0]?.type === 'back_forward');
  resetAtMidnight();
})();
