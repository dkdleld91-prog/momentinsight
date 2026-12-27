/*!
 * 모먼트 인사이트 · 검색·AI 노출 화면(총관리자 전용, 1단계)
 *
 * - 전역은 window.MomentSiteVisibility 하나다. 관리자 화면이 mount(host, { fetch }) 로 붙인다.
 * - 자료는 GET /api/site-visibility 로 받고, 고치는 일은 모두 POST /api/site-visibility 로 보낸다.
 *   서버가 돌려준 site 로 그 홈페이지 자료를 통째로 바꾸고 다시 그린다. 숫자는 화면에서 다시 세지 않는다.
 * - 화면 글은 createElement + textContent 로만 넣는다.
 * - 목록, 상세 탭, 광고주 화면 미리보기는 history.state 에만 둔다. 주소의 # 부분은 바꾸지 않는다.
 * - stage.publicEnabled 가 false 면 '광고주에게 보이기/숨기기'에 딸린 줄·표시·체크를 감춘다(2단계에 켠다).
 * - 화면 모양과 글은 승인된 10판 목업을 옮긴 것이다. 숫자마다 '어느 지면 → 어떤 서비스 → 무슨 값'이 읽히게
 *   묶음 이름(구글 검색 / 구글 AI 개요·AI 모드)과 출처 꼬리표(서치콘솔)를 단다.
 */
(function () {
  'use strict';

  const API = '/api/site-visibility';
  const LONG_WAIT_MS = 120000;
  const STATE_KEY = 'miSiteVisibility';
  const OURS = '@ours';
  const NS = 'http://www.w3.org/2000/svg';
  const DAY_MS = 86400000;
  const LOAD_FAILED = '불러오지 못했습니다';
  const SAVE_FAILED = '저장하지 못했습니다. 다시 눌러 주세요.';
  const aiName = '챗GPT·제미나이';
  const aiChoices = [['chatgpt', '챗GPT'], ['gemini', '제미나이']];
  const aiCount = value => count(value, '개');
  // 찾는 이름을 정하기 전: 광고주 홈페이지는 광고주 이름으로 찾는다. 우리 홈페이지는 이름표가 업체 이름이 아니라서 비워 둔다.
  const aiNames = c => c.auto?.names?.length ? c.auto.names : c.clientId ? [c.name] : [];
  const awaitingFirst = auto => auto?.state === 'on' && auto.engines?.every(item => item.got === 0);
  // 첫 답을 받기 전에 끄면 off로 돌아가고 첫 결과 예정일이 남는다.
  const switchedOff = auto => ['off', 'stopped'].includes(auto?.state) &&
    (auto.stopReason === 'user' || (auto.state === 'off' && isDay(auto.next)));
  const hasAiResults = auto => auto?.engines?.length && !awaitingFirst(auto) && ['on', 'stopped'].includes(auto.state);
  // 7일이 차기 전에는 '모으는 중'이다(서버의 COLLECTING_DAYS 와 같다).
  const collecting = auto => auto.state === 'on' && auto.days < 7;
  // 숫자의 지면과 이름. 구글 AI 개요·AI 모드 숫자는 구글 검색 숫자 안에 들어 있다(ai ⊂ imp, aic ⊂ clk).
  const searchName = '구글 검색', overviewName = '구글 AI 개요·AI 모드', recordsName = '직접 확인 기록';
  const partName = '그중 AI 개요·AI 모드', queriesName = '사람들이 구글에 검색한 말', visitsName = 'AI 에서 온 방문';
  const metricNames = { imp: '노출', clk: '클릭', ai: '노출', aic: '클릭', ctr: '클릭률', pos: '평균 순위' };
  const searchKeys = { ai: 'imp', aic: 'clk' };
  const surfaceName = key => searchKeys[key] ? overviewName : searchName;
  const metricLabel = key => surfaceName(key) + ' ' + metricNames[key];
  const STATES = { ok: '연결됨', low: '자료 적음', perm: '권한 필요', mismatch: '주소 다름', error: '오류', pause: '수집 중지', new: '새로 연결' };
  // 작은 도형은 같은 굵기의 선으로 맞춘다.
  const PATHS = {
    plus: 'M5 12h14M12 5v14', back: 'M20 12H4m7-7-7 7 7 7', right: 'm9 6 6 6-6 6',
    down: 'm6 9 6 6 6-6', close: 'm6 6 12 12M6 18 18 6',
    error: 'M12 3 2 20h20ZM12 9v4m0 3v.2',
    perm: 'M7 10V7a5 5 0 0 1 10 0v3M6 10h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2ZM12 14v3',
    pause: 'M8 5v14M16 5v14', eye: 'M2 12q10-16 20 0-10 16-20 0ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
    refresh: 'M20 10a8 8 0 1 0-1 6M20 4v6h-6',
    flag: 'M5 21V4q4-2 7 0t7 0v10q-3 2-7 0t-7 0',
    calendar: 'M4 5h16v15H4zM4 10h16M8 3v4m8-4v4',
    trash: 'M3 6h18m-15 0 1 15h10l1-15M9 6V3h6v3m-5 4v7m4-7v7',
    help: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM9 9a3 3 0 1 1 5 2l-2 2v1m0 3v.1',
    link: 'M10 14l4-4m-3-3 2-2a4.3 4.3 0 1 1 6 6l-3 3M8 10l-3 3a4.3 4.3 0 1 0 6 6l2-2',
    unlink: 'M12 6l2-2a4.3 4.3 0 1 1 6 6l-2 2M6 12l-2 2a4.3 4.3 0 1 0 6 6l2-2M8 3v4M3 8h4m10 8h4m-5 1v4',
    site: 'M2 4h20v16H2zM2 9h20M6 6.5h.1m3 0h.1M9 14h6m-3-3v6',
    clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 7v5l3 2',
    check: 'M4 12l5 5L20 6',
    info: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 11v5m0-9v.25'
  };

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function group(tag, cls, ...items) {
    const node = el(tag, cls);
    node.append(...items.filter(Boolean));
    return node;
  }
  function attr(node, params) {
    for (const [key, value] of Object.entries(params)) node.setAttribute(key, String(value));
    return node;
  }
  const box = (cls, ...items) => group('div', cls, ...items);
  const span = (text, cls) => el('span', cls, text);
  const title = text => el('h2', 'sa-title', text);
  const sourceTag = name => span(name, 'sa-source');
  const note = text => el('p', 'sa-note', text);
  const panel = (...children) => group('section', 'mi-card mi-card-pad sa-panel', ...children);
  const row = (...nodes) => box('sa-row', ...nodes);
  const head = (...nodes) => box('mi-card-head sa-row', ...nodes);
  const svg = (tag, params) => attr(document.createElementNS(NS, tag), params);
  function icon(key) {
    const node = svg('svg', { class: 'sa-icon', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
      'stroke-width': 1.85, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': true });
    node.append(svg('path', { d: PATHS[key] }));
    return node;
  }
  function button(label, action, cls = 'mi-link-button', symbol) {
    const b = el('button', cls + ' sa-button');
    b.type = 'button';
    if (symbol) b.append(icon(symbol));
    if (label) b.append(span(label));
    if (action) b.addEventListener('click', action);
    return b;
  }
  function disclosure(label, content, cls = '') {
    return group('details', 'sa-fold ' + cls, group('summary', '', span(label), icon('down')), content);
  }
  function field(label, input) { return group('label', 'sa-field', span(label), input); }
  function input(type, placeholder = '', value = '') {
    const node = el('input', 'mi-input');
    Object.assign(node, { type, placeholder, value, required: true, autocomplete: 'off' });
    return node;
  }
  function select(options) {
    const node = el('select', 'mi-input');
    for (const [value, label] of options) {
      const option = el('option', '', label);
      option.value = value;
      node.append(option);
    }
    node.required = true;
    return node;
  }
  function check(label, on = false) {
    const node = el('input');
    node.type = 'checkbox';
    node.checked = on;
    return { node, label: group('label', 'sa-check', node, span(label)) };
  }

  const number = n => n.toLocaleString('ko-KR');
  const date = d => Number(d.slice(5, 7)) + '월 ' + Number(d.slice(8)) + '일';
  const short = d => d.slice(5, 7) + '.' + d.slice(-2);
  const count = (n, unit = '번') => number(n) + unit;
  const collected = day => !day.miss && !day.pre;
  const firstOf = c => c.cur.find(collected)?.d;
  const lastOf = c => c.cur.filter(collected).at(-1)?.d;
  const byDate = (a, b) => a.d.localeCompare(b.d);
  const dayBefore = (d, n) => new Date(Date.parse(d) - n * DAY_MS).toISOString().slice(0, 10);
  const isDay = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
  const logKey = log => log.date + '\n' + log.ai + '\n' + log.q;
  const primary = 'mi-button', secondary = 'mi-link-button';
  const plainClick = event => !event.button && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
  // A www prefix, a port or a page path must not bypass the site check.
  const domain = url => url.hostname.toLowerCase().replace(/\.+$/, '').replace(/^www\./, '');
  const validHost = host => host.includes('.') && host.split('.').every(part => /^[a-z\d](?:[a-z\d-]*[a-z\d])?$/.test(part));

  function mount(host, options) {
    if (!host) throw new Error('MomentSiteVisibility.mount: host 가 없습니다.');
    const request = options && options.fetch;
    if (typeof request !== 'function') throw new Error('MomentSiteVisibility.mount: fetch 가 없습니다.');

    const root = el('div', 'mi-site-visibility');
    const page = el('div', 'sa-page');
    const dialog = attr(el('dialog'), { id: 'sa-dialog', 'aria-labelledby': 'sa-dialog-title' });
    const discard = attr(el('dialog'), { id: 'sa-discard', role: 'alertdialog', 'aria-labelledby': 'sa-discard-title' });
    const status = attr(el('div'), { id: 'sa-status', role: 'status', 'aria-live': 'polite', 'aria-atomic': true });
    const keepButton = el('button', 'mi-button sa-button', '계속 적기');
    const dropButton = el('button', 'mi-link-button sa-button sa-danger', '버리기');
    keepButton.type = dropButton.type = 'button';
    keepButton.autofocus = true;
    discard.append(attr(title('저장하지 않은 기록이 있습니다'), { id: 'sa-discard-title' }), box('sa-footer', keepButton, dropButton));
    status.hidden = true;
    root.append(page, dialog, discard, status);

    // 이 화면이 놓인 구역의 주소(#mi-admin-…). 화면 안 링크의 href 와 '같은 메뉴를 다시 눌렀는지' 판단에만 쓴다.
    const section = host.closest('section[id]');
    const selfHash = section ? '#' + section.id : '';

    let info = { google: {}, stage: {}, advertisers: [] };
    let sites = [], today = '', ais = [];
    let phase = 'idle', failText = LOAD_FAILED;
    let view = { mode: 'list', id: '' }, client = null, drawn = false;
    let filter = false, metric = 'imp', ranking = 'queries';
    let timer = 0, lastFocus = null, arrival = '';
    let hasUnsaved = null, afterDiscard = null;
    let saving = false, opened = null, destroyed = false;
    let shownUrl = '', scrollLock = null;
    const mismatched = new Map();
    const timers = new Set();
    const answerButtons = new Map();

    const publicOn = () => info.stage.publicEnabled === true;
    const visible = () => root.getClientRects().length > 0;
    const byId = id => root.querySelector('#' + id);
    function later(action, ms) {
      const id = setTimeout(() => { timers.delete(id); action(); }, ms);
      timers.add(id);
      return id;
    }
    function cancel(id) {
      clearTimeout(id);
      timers.delete(id);
    }
    function toast(message) {
      cancel(timer);
      status.textContent = message;
      status.hidden = false;
      timer = later(() => { status.hidden = true; }, 3400);
    }
    function link(text, action, cls, symbol) {
      const a = el('a', cls);
      a.href = selfHash || '#';
      if (symbol) a.append(icon(symbol));
      a.append(span(text));
      a.addEventListener('click', event => {
        if (!plainClick(event)) return;
        event.preventDefault();
        action();
      });
      return a;
    }

    // ───────── 서버

    async function call(method, body, timeoutMs) {
      const fallback = method === 'GET' ? LOAD_FAILED : SAVE_FAILED;
      try {
        const init = method === 'GET' ? { method, headers: { accept: 'application/json' } } :
          { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
        if (timeoutMs) init.timeoutMs = timeoutMs;
        const response = await request(API, init);
        const payload = await response.json().catch(() => null);
        if (payload && typeof payload === 'object' && payload.ok === true) return payload;
        // 5xx 는 서버가 본문을 지운다. 그 밖의 실패만 서버가 정한 문구를 그대로 보인다.
        const said = payload && response.status < 500 && typeof payload.message === 'string' ? payload.message.trim() : '';
        const site = payload && response.status < 500 && payload.site && payload.site.id ? payload.site : null;
        const field = response.status < 500 ? payload?.field : undefined;
        return { ok: false, message: said && said.length <= 160 ? said : fallback, site, field };
      } catch {
        return { ok: false, message: fallback };
      }
    }
    // 누른 단추를 잠가 두 번 저장을 막는다. 저장 중에 온 다른 저장은 받지 않는다.
    async function post(action, payload, buttons, long) {
      if (saving || destroyed) return null;
      saving = true;
      const held = [].concat(buttons || []).filter(Boolean).map(b => [b, b.disabled]);
      for (const [b] of held) {
        b.disabled = true;
        b.setAttribute('aria-busy', 'true');
      }
      const result = await call('POST', Object.assign({ action }, payload), long ? LONG_WAIT_MS : 0);
      saving = false;
      for (const [b, was] of held) {
        b.disabled = was;
        b.removeAttribute('aria-busy');
      }
      if (destroyed) return null;
      if (result.aiBalance) info.aiBalance = result.aiBalance;
      if (result.site && result.site.id) putSite(result.site);
      return result;
    }
    // 열려 있는 창이 같은 자료를 계속 읽을 수 있게, 그 홈페이지의 자료만 제자리에서 통째로 바꾼다.
    function putSite(next) {
      const target = sites.find(c => c.id === next.id);
      if (!target) return sites.push(next);
      for (const key of Object.keys(target)) delete target[key];
      Object.assign(target, next);
    }
    async function load() {
      if (phase === 'loading' || destroyed) return;
      phase = 'loading';
      paint();
      const result = await call('GET');
      if (destroyed) return;
      if (!result.ok || !Array.isArray(result.sites) || !isDay(result.today)) {
        phase = 'failed';
        failText = result.ok ? LOAD_FAILED : result.message;
        paint();
        return;
      }
      info = { google: result.google || {}, stage: result.stage || {}, aiBalance: result.aiBalance,
        advertisers: Array.isArray(result.advertisers) ? result.advertisers : [] };
      sites = result.sites;
      today = result.today;
      ais = Array.isArray(result.ais) ? result.ais : [];
      phase = 'ready';
      render(true);
    }

    // 추가 창의 광고주 목록(아직 홈페이지가 없는 곳)은 추가·지우기 뒤에 달라진다. 조용히 다시 받아 둔다.
    async function refreshAdvertisers() {
      const result = await call('GET');
      if (!destroyed && result.ok && Array.isArray(result.advertisers)) info.advertisers = result.advertisers;
    }

    // ───────── 상태와 순서

    // 수집하다가 구글에서 그 주소가 사라진 곳. 다시 수집이 아니라 연결 확인부터 다시 한다.
    const lostAddress = c => c.state === 'error' && String(c.err || '').startsWith('주소 다름');
    const unlinked = c => c.state === 'perm' || lostAddress(c);
    // 주소 다름은 방금 한 연결 확인의 결과다. 서버에 남는 상태가 아니라 이 화면에서만 기억한다.
    const connectionState = c => unlinked(c) && mismatched.has(c.id) ? 'mismatch' : c.state;
    // 받은 날이 하루라도 있어야 숫자를 그린다.
    const numbers = c => c.cur.some(collected) && c.sum.cur || null;
    function badge(c, explain = false) {
      const state = c.paused ? 'pause' : connectionState(c);
      const reason = explain && state === 'error' && c.err?.split(' · ')[0];
      return span(reason || STATES[state], 'sa-state sa-' + state);
    }
    const visibility = c => c.open ? '공개 중' : '숨김';
    const checkedSite = c => Object.values(c.checks).some(items => items.length);
    const isExcluded = (c, key) => c.excluded?.includes(key);
    const activeIssues = c => c.checks.bad.filter(item => !isExcluded(c, item.k));
    const askDue = c => !c.sum.lastAsk || Date.parse(today) - Date.parse(c.sum.lastAsk) > 8 * DAY_MS;
    const need = c => ['perm', 'error'].includes(c.state) || c.sum.drop || activeIssues(c).length > 0;
    const priority = c => c.state === 'error' ? 4 : c.state === 'perm' ? 3 : c.sum.drop ? 2 : need(c) ? 1 : 0;
    // 28일 창의 처음과 끝. 숫자가 아직 없는 곳은 오늘에서 3일 뒤진 날까지로 본다.
    const windowEnd = c => c.cur.at(-1)?.d || dayBefore(today, 3);
    const windowStart = c => c.cur[0]?.d || dayBefore(today, 30);

    // ───────── 목록

    function waiting() {
      const intro = box('sa-heading', el('h1', '', '검색·AI 노출'));
      page.append(group('header', 'mi-head sa-list-head', intro));
      if (phase === 'failed') {
        page.append(panel(attr(box('sa-wait', icon('error'), title(failText), button('다시 불러오기', load, secondary, 'refresh')), { role: 'alert' })));
      } else {
        page.append(panel(attr(box('sa-wait', icon('clock'), title('가져오는 중')), { role: 'status' })));
      }
    }
    // 좁은 열에서는 가운데점 앞에서만 줄을 바꾼다.
    function overviewColumn() {
      const [first, second] = partName.split('·');
      return group('span', 'sa-overview-name', span(first), el('wbr'), span('·' + second));
    }
    function showBalance(area, onList = false) {
      const { state, since, topup } = info.aiBalance || {};
      if (state !== 'out' && !(onList && state === 'low')) return;
      const low = state === 'low';
      const message = low ? '남은 금액이 3일 치입니다' :
        '금액이 떨어져 ' + (isDay(since) ? date(since) + '부터 ' : '') + '모든 업체 멈춤 · 충전하면 다음 날 다시 시작';
      const banner = box('sa-ai-balance' + (low ? ' sa-ai-low' : ' sa-ai-out'), span(message));
      const url = httpUrl(topup);
      if (url) banner.append(attr(el('a', secondary + ' sa-button', '충전하기'),
        { href: url.href, target: '_blank', rel: 'noopener noreferrer' }));
      area.append(banner);
    }
    function aiColumns({ auto, questions }) {
      const results = aiChoices.map(([key]) => auto?.engines?.find(item => item.id === key));
      let status;
      if (!questions.length || auto?.state === 'noquestion') status = span('질문 없음', 'sa-muted sa-ai-empty');
      else if (switchedOff(auto)) status = span('꺼짐', 'sa-due sa-ai-paused');
      else if (!auto || auto.state === 'off') status = span('시작 전', 'sa-muted sa-ai-empty');
      else if (awaitingFirst(auto) || collecting(auto) || results.some(item => !item?.name?.d)) {
        status = info.aiBalance?.state === 'out' ? span('멈춤', 'sa-due sa-ai-paused') : span('모으는 중', 'sa-due');
      }
      if (status) return [attr(group('td', 'sa-ai-column', span(aiName, 'sa-mobile'), status), { colspan: 2 })];
      return aiChoices.map(([, label], i) => {
        const value = aiCount(results[i].name.n);
        const cell = group('td', 'sa-ai-column', span(label, 'sa-mobile'), el('strong', '', value));
        const description = label + ' ' + value;
        return attr(cell, { title: description, 'aria-label': description });
      });
    }
    // 수집에 문제가 있거나 이번 주 기록이 필요하면 시각 대신 해당 신호만 보인다.
    function siteRow(c) {
      const tr = el('tr', 'sa-site-row');
      const open = () => go('client', c.id);
      const name = link(c.name, open, 'sa-site-link');
      name.append(span(c.site, 'sa-address'));
      const cur = numbers(c), bad = activeIssues(c).length;
      const fixes = group('td', 'sa-fixes', span('고칠 것', 'sa-mobile'), span(checkedSite(c) ? count(bad, '개') : '점검 전', bad ? 'sa-fix-count' : 'sa-muted'));
      tr.append(group('th', 'sa-identity', name), group('td', 'sa-connection', badge(c)));
      if (cur) {
        const stopped = c.sum.miss || c.paused;
        const signal = stopped ? span(short(lastOf(c)) + ' 멈춤', c.paused ? 'sa-muted' : 'sa-danger') :
          askDue(c) ? link('이번 주 기록 전', () => { open(); openDialog('log'); }, 'sa-due') : span(c.run, 'sa-collected');
        const run = group('td', 'sa-run', signal);
        run.title = '마지막 수집 ' + c.run;
        const pct = c.sum.compare ? c.sum.pct.imp : null;
        const delta = pct !== null && span((pct > 0 ? '+' : '') + pct + '%', pct < 0 ? 'sa-fall' : pct > 0 ? 'sa-rise' : 'sa-muted');
        if (c.sum.drop) {
          tr.classList.add('sa-drop');
          name.append(group('span', 'sa-danger', icon('error'), span('노출 급감')));
        }
        tr.append(
          group('td', 'sa-volume', span(metricLabel('imp'), 'sa-mobile'), box('sa-volume-line', el('strong', '', number(cur.imp)), delta)),
          group('td', 'sa-part', group('span', 'sa-mobile', overviewColumn()), c.sum.aiNone ? span('자료 없음', 'sa-muted') : el('strong', '', number(cur.ai))),
          ...aiColumns(c), fixes, run);
      } else {
        // 연결은 됐는데 받은 숫자가 없는 곳은 서버가 준 이유(구글 자료 없음 등)를 그대로 보인다.
        const linked = c.state !== 'perm';
        const how = button(linked ? '연결 상태' : '연결 방법', () => openDialog('connect', c), secondary);
        const merged = group('td', 'sa-merged', linked && c.sum.why && span(c.sum.why), how);
        merged.colSpan = 2;
        tr.append(merged, ...aiColumns(c), fixes, el('td', 'sa-run'));
      }
      tr.append(attr(group('td', 'sa-chevron', icon('right')), { 'aria-hidden': true }));
      tr.addEventListener('click', e => {
        if (!e.target.closest('button,a') && !window.getSelection?.()?.toString()) open();
      });
      return tr;
    }
    function list() {
      const rows = [...sites].sort((a, b) => priority(b) - priority(a) || activeIssues(b).length - activeIssues(a).length);
      const add = button('홈페이지 추가', () => openDialog('add'), primary, 'plus');
      const intro = box('sa-heading', el('h1', '', '검색·AI 노출'));
      page.append(group('header', 'mi-head sa-list-head', intro, rows.length && add));
      showBalance(page, true);
      if (!rows.length) {
        page.append(panel(box('sa-empty', icon('site'), title('등록한 홈페이지가 없습니다'), add)));
        return;
      }
      const pending = rows.filter(need);
      const table = attr(el('table', 'mi-table sa-sites'), { 'aria-label': '홈페이지별 검색·AI 노출' });
      const cols = ['광고주', '상태', metricLabel('imp'), overviewColumn(), ...aiChoices.map(([, label]) => label), '고칠 것', '수집', ''];
      const body = el('tbody');
      table.append(group('thead', '', group('tr', '', ...cols.map(label => attr(group('th', '', label), { scope: 'col' })))), body);
      const tabs = box('sa-tabs');
      function show(which) {
        filter = which;
        [...tabs.children].forEach((b, i) => b.setAttribute('aria-pressed', which === (i === 1)));
        body.replaceChildren(...(which ? pending : rows).map(siteRow));
        if (!body.children.length) body.append(group('tr', '', attr(el('td', 'sa-no-results', '확인할 곳이 없습니다'), { colspan: cols.length })));
      }
      for (const [i, label] of ['전체', '확인할 곳'].entries()) {
        const b = button(label, () => show(i === 1), 'sa-tab');
        b.append(span((i ? pending : rows).length, 'sa-total'));
        tabs.append(b);
      }
      show(filter);
      const sample = rows.find(c => c.cur.length) || rows[0];
      const period = short(windowStart(sample)) + ' – ' + short(windowEnd(sample));
      const periodDays = Math.round((Date.parse(windowEnd(sample)) - Date.parse(windowStart(sample))) / DAY_MS) + 1;
      const range = group('span', 'sa-range', icon('calendar'), span(periodDays + '일'));
      attr(range, { title: period, 'aria-label': '최근 ' + periodDays + '일 ' + period });
      page.append(group('section', 'mi-card sa-list', box('sa-list-tools', tabs, range), table));
    }

    function switcher(entries, selected, action, cls = 'sa-segment') {
      const buttons = box(cls);
      for (const [key, text] of entries) {
        const b = button(text, () => {
          for (const elem of buttons.children) elem.setAttribute('aria-pressed', elem === b);
          action(key);
        }, 'sa-tab');
        b.setAttribute('aria-pressed', key === selected);
        buttons.append(b);
      }
      return buttons;
    }

    // ───────── 그래프

    // 범례가 정한 자리를 그대로 쓴다. 긴 작업명도 그래프의 높이에 관여하지 않는다.
    function fitChartTasks(frame) {
      const task = frame?.querySelector('.sa-tip:not([hidden]) .sa-tip-task');
      if (task) frame.querySelector('.sa-tip-names').hidden = task.scrollWidth <= task.clientWidth;
    }
    function chart(c, publicView) {
      const frame = box('sa-chart'), mode = box('sa-chart-body');
      const legend = box('sa-legend'), tip = attr(box('sa-tip'), { role: 'tooltip' });
      const workDays = c.works.filter(w => w.done && (!publicView || w.pub));
      const tasks = c.cur.map(r => workDays.filter(w => w.d === r.d).map(w => w.t));
      const hasFlags = tasks.some(list => list.length);
      const seriesLabel = key => searchKeys[key] ? partName : searchName;
      const publicMetrics = { imp: '보인 횟수', clk: '들어온 횟수' };
      const chartLabel = key => publicView ? searchName + ' ' + publicMetrics[key] : metricLabel(key);
      const toggle = publicView && switcher(Object.entries(publicMetrics), metric, key => { metric = key; draw(); });
      if (toggle) {
        for (const [i, key] of Object.keys(publicMetrics).entries()) attr(toggle.children[i], { title: chartLabel(key), 'aria-label': chartLabel(key) });
      }
      frame.append(box('sa-chart-bar', toggle, box('sa-readout', legend, tip)), mode);
      function draw() {
        const rows = c.cur, len = rows.length;
        // 두 지면의 같은 지표를 같은 축에 놓고, 고른 지면의 선과 날짜 점을 강조한다.
        const totalKey = searchKeys[metric] || metric;
        const series = [totalKey];
        if (!c.sum.aiNone && (!publicView || metric === 'imp')) series.push(totalKey === 'imp' ? 'ai' : 'aic');
        const label = chartLabel(metric);
        const dayLabel = r => date(r.d) + ' · ' + (publicView ? publicMetrics : metricNames)[metric];
        const seriesKey = key => 'sa-series-key ' + (key === totalKey ? 'sa-total-key' : 'sa-area-key') + (key === metric ? ' sa-focus-key' : '');
        const max = Math.max(...rows.map(item => item[totalKey] || 0));
        const interval = Math.max(1, max / (max > 20 ? 3 : 4));
        const unit = 10 ** Math.floor(Math.log10(interval));
        const step = unit * [1, 2, 4, 5, 10].find(n => n * unit >= interval);
        const top = step * Math.max(3, Math.ceil(max / step));
        const x = i => (i + .5) * 100 / len, y = v => 100 - (v / top * 100);
        const plot = box('sa-plot'), axis = box('sa-axis');
        tip.hidden = true;
        legend.replaceChildren(...series.map(key => span(seriesLabel(key), seriesKey(key))));
        if (hasFlags) legend.append(group('span', 'sa-flag-key', icon('flag'), span(publicView ? '작업한 날' : '작업일')));
        if (searchKeys[metric] && c.sum.aiWhy && !(c.sum.why || '').includes(c.sum.aiWhy)) legend.append(span(c.sum.aiWhy, 'sa-ai-why'));
        for (let i = 0; i <= top; i += step) {
          const line = box('sa-gridline', span(number(i)));
          line.style.top = y(i) + '%';
          plot.append(line);
        }
        const art = svg('svg', { class: 'sa-art', viewBox: '0 0 1000 300', preserveAspectRatio: 'none', 'aria-hidden': true });
        const defs = svg('defs', {}), wash = svg('linearGradient', { id: 'sa-wash', x1: '0%', x2: '0%', y1: '0%', y2: '100%' });
        for (const [offset, opacity] of [[0, .105], [1, .008]]) wash.append(svg('stop', { offset, 'stop-color': 'var(--sa-blue)', 'stop-opacity': opacity }));
        defs.append(wash);
        art.append(defs);
        let i = 0;
        while (i < len) {
          const start = i, segment = rows[i].pre ? 'pre' : rows[i].miss ? 'miss' : 'data';
          while (i < len && (rows[i].pre ? 'pre' : rows[i].miss ? 'miss' : 'data') === segment) i++;
          if (segment === 'pre') {
            const before = box('sa-before', span(date(firstOf(c)) + '부터'));
            before.style.width = (i - start) * 100 / len + '%';
            plot.append(before);
            continue;
          }
          if (segment === 'miss') {
            const gap = box('sa-gap');
            gap.style.left = start * 100 / len + '%';
            gap.style.width = (i - start) * 100 / len + '%';
            plot.append(gap);
            continue;
          }
          for (const key of series) {
            let d = '';
            for (let k = start; k < i; k++) d += (k === start ? 'M' : ' L') + (x(k) * 10) + ' ' + (y(rows[k][key] || 0) * 3);
            const area = d + ' L' + (x(i - 1) * 10) + ' 300 L' + (x(start) * 10) + ' 300Z';
            const total = key === totalKey, active = key === metric;
            art.append(svg('path', { d: area, fill: total ? 'url(#sa-wash)' : 'var(--sa-blue)', 'fill-opacity': total ? 1 : .16 }),
              svg('path', { d, stroke: 'var(--sa-blue)', 'stroke-width': active ? 2 : 1, 'stroke-opacity': active ? 1 : .48,
                'vector-effect': 'non-scaling-stroke', 'stroke-linejoin': 'round', fill: 'none' }));
          }
        }
        plot.append(art);
        const days = [];
        let pinned = null;
        const missingLabel = publicView ? '아직 받지 못한 날' : '수집 못 함';
        const readings = rows.map(r => {
          if (r.pre || r.miss) return [span(r.pre ? '등록 전' : missingLabel)];
          return series.map(key => group('span', seriesKey(key), span(seriesLabel(key) + ' '), el('b', '', count(r[key] || 0))));
        });
        const caution = attr(note('작업한 날입니다. 오르내린 이유가 아닐 수 있습니다.'), { role: 'status' });
        const names = box('sa-tip-names');
        const detail = attr(box('sa-chart-detail', names), { role: 'status' });
        names.hidden = caution.hidden = true;
        function hide() {
          names.hidden = caution.hidden = true;
          tip.hidden = true;
          for (const b of days) b.classList.remove('sa-current');
        }
        function reveal(index) {
          const r = rows[index], titles = tasks[index];
          tip.replaceChildren(el('strong', '', dayLabel(r)), ...readings[index]);
          if (r.none || titles.length) tip.append(box('sa-tip-extra',
            r.none && span('구글 자료 없음'), titles.length && span('작업 · ' + titles.join(' / '), 'sa-tip-task')));
          caution.hidden = !(publicView && pinned === index && titles.length);
          if (!caution.hidden) tip.append(caution);
          names.hidden = true;
          names.replaceChildren(...titles.map(t => span(t)));
          tip.hidden = false;
          if (titles.length) fitChartTasks(frame);
          days.forEach((b, k) => b.classList.toggle('sa-current', index === k));
        }
        for (const [idx, r] of rows.entries()) {
          const titles = tasks[idx];
          const lines = [dayLabel(r), ...readings[idx].map(value => value.textContent)];
          if (r.none) lines[1] += ' · 구글 자료 없음';
          titles.forEach(t => lines.push('작업 · ' + t));
          const day = attr(button('', () => {
            pinned = pinned === idx ? null : idx;
            if (pinned === null) hide(); else reveal(idx);
          }, 'sa-day'), { 'aria-label': lines.join('\n') });
          day.tabIndex = idx === 0 || titles.length ? 0 : -1;
          day.style.left = (idx * 100 / len) + '%';
          day.style.width = (100 / len) + '%';
          if (collected(r)) {
            const dot = span('', 'sa-dot');
            dot.style.top = y(r[metric] || 0) + '%';
            day.append(dot);
          }
          if (titles.length) {
            day.classList.add('sa-workday');
            if (tasks[idx - 1]?.length || tasks[idx + 1]?.length) day.classList.add('sa-crowded');
            day.append(group('span', 'sa-pin', icon('flag')));
          }
          day.addEventListener('pointerenter', () => { if (pinned === null) reveal(idx); });
          day.addEventListener('focus', () => reveal(idx));
          day.addEventListener('keydown', e => {
            const jump = { ArrowLeft: idx - 1, ArrowRight: idx + 1, Home: 0, End: len - 1 };
            if (e.key === 'Escape') { pinned = null; hide(); }
            if (e.key in jump) {
              pinned = null;
              e.preventDefault();
              days[Math.max(0, Math.min(len - 1, jump[e.key]))].focus();
            }
          });
          days.push(day);
          plot.append(day);
        }
        const ticks = publicView ? [0, Math.floor(len / 2), len - 1] : [0, 1, 2, 3].map(i => Math.floor(i * len / 4)).concat(len - 1);
        for (const tick of new Set(ticks)) {
          if (!rows[tick]) continue;
          const mark = span(short(rows[tick].d));
          mark.style.left = x(tick) + '%';
          axis.append(mark);
        }
        plot.addEventListener('pointerleave', () => pinned === null ? hide() : reveal(pinned));
        plot.addEventListener('focusout', e => {
          if (!plot.contains(e.relatedTarget)) { pinned = null; hide(); }
        });
        const region = attr(box('sa-graph', plot, axis), { role: 'group', 'aria-label': '날짜별 ' + label + ' · 좌우 방향키로 날짜 이동' });
        mode.replaceChildren(region);
        if (c.sum.miss) legend.append(span(missingLabel, 'sa-gap-key'));
        if (hasFlags) mode.append(detail);
      }
      draw();
      return frame;
    }

    // ───────── 상세: 숫자 띠와 표

    // AI 클릭은 서버가 그 전 기간과 견준 값을 주지 않는다.
    function change(sum, key) {
      if (key === 'aic' || (key === 'ai' ? !sum.aiCompare : !sum.compare)) return null;
      if (key === 'pos') return sum.prev.pos == null ? null : span('그 전 ' + sum.prev.pos + '위', 'sa-prev');
      const delta = key === 'ai' ? sum.aiDiff : sum.diff[key];
      const pct = key === 'ai' ? sum.aiPct : key === 'ctr' ? 0 : sum.pct[key];
      if (!delta) return span('변화 없음', 'sa-prev');
      if (pct == null) return null;
      const direction = delta > 0 ? '+' : '−';
      const amount = key === 'ctr' ? Math.abs(delta) + '%p' : Math.abs(pct) + '%';
      const label = span(direction + amount, delta > 0 ? 'sa-rise' : 'sa-fall');
      label.title = direction + number(Math.abs(delta)) + (key === 'ctr' ? '%p' : '번');
      return label;
    }
    function performance(c, table) {
      const s = c.sum, n = numbers(c);
      const searchHead = reason => box('sa-group-head', title(searchName), sourceTag('서치콘솔'), reason && span(reason, 'sa-reason'));
      if (!n) {
        // 연결은 됐는데 받은 숫자가 없는 곳: 칸은 – 로 두고 서버가 준 이유 한 줄만 보인다.
        const blank = key => box('sa-figure', group('span', 'sa-figure-label', span(metricNames[key], 'sa-label')),
          group('span', 'sa-number', el('strong', 'sa-value', '–')));
        const empty = panel(box('sa-figures',
          group('section', 'sa-search', searchHead(s.why), box('sa-metrics', ...['imp', 'clk', 'ctr', 'pos'].map(blank))),
          group('section', 'sa-overview', box('sa-group-head', title(overviewName), span(' · 자료 없음', 'sa-missing')))));
        empty.classList.add('sa-performance');
        return empty;
      }
      const comparison = s.compare ? '그 전 ' + s.days + '일 대비' : s.miss || !s.why ? '' : s.why.split(' · ').at(-1);
      const figures = box('sa-figures'), graph = box('sa-trend');
      const buttons = new Map();
      function selectMetric(key) {
        metric = key;
        for (const [k, b] of buttons) b.setAttribute('aria-pressed', k === key);
        graph.replaceChildren(chart(c, false));
        table.showMetric(key);
      }
      // 클릭률·평균 순위는 기간 요약이다. 원자료에 일별 횟수가 있는 항목만 그래프로 바꿔 본다.
      function figure(key) {
        const value = key === 'ctr' ? (n.ctr == null ? '–' : n.ctr + '%') : key === 'pos' ? (n.pos == null ? '–' : n.pos + '위') : count(n[key] || 0);
        const of = searchKeys[key] && count(n[searchKeys[key]] || 0) + ' 중';
        const selectable = key !== 'ctr' && key !== 'pos';
        const cell = selectable ? button('', () => selectMetric(key), 'sa-figure') : box('sa-figure');
        const delta = change(s, key);
        cell.append(group('span', 'sa-figure-label', span(metricNames[key], 'sa-label'), of && span(of, 'sa-of')),
          group('span', 'sa-number', el('strong', 'sa-value', value), delta));
        if (selectable) {
          attr(cell, { 'aria-controls': 'sa-trend', 'aria-label': [metricLabel(key), of, value, delta?.textContent].filter(Boolean).join(' '),
            title: metricLabel(key) + ' 그래프' });
          buttons.set(key, cell);
        }
        return cell;
      }
      const search = group('section', 'sa-search', searchHead(comparison), box('sa-metrics', ...['imp', 'clk', 'ctr', 'pos'].map(figure)));
      const overview = group('section', 'sa-overview', box('sa-group-head', title(overviewName),
        s.aiNone && span(' · 자료 없음', 'sa-missing')), !s.aiNone && box('sa-metrics', figure('ai'), figure('aic')));
      figures.append(search, overview);
      graph.id = 'sa-trend';
      selectMetric(buttons.has(metric) ? metric : 'imp');
      const card = panel(figures, graph);
      card.classList.add('sa-performance');
      return card;
    }
    function rankings(items, label, total, { key = 'imp', publicView = false, withPos = !publicView, expanded = false } = {}) {
      const columns = publicView ? [label, '보인 횟수', '들어온 횟수'] : [label, '노출', '클릭', ...(withPos ? ['평균 순위'] : [])];
      const body = el('tbody');
      const sorted = key === 'clk' ? [...items].sort((a, b) => b.clk - a.clk) : items;
      const peak = Math.max(1, ...sorted.map(item => item[key]));
      const rows = sorted.map(item => {
        const path = pagePath(item.n);
        const name = span(path || item.n, 'sa-bar-name');
        if (path) {
          name.classList.add('sa-path');
          name.title = item.n;
        }
        name.style.setProperty('--sa-share', (100 * item[key] / peak) + '%');
        return group('tr', '', attr(group('th', '', name), { scope: 'row' }), el('td', '', number(item.imp)),
          el('td', '', number(item.clk)), withPos && el('td', '', item.pos == null ? '–' : item.pos + '위'));
      });
      function display(all) {
        const visibleRows = all ? sorted : sorted.slice(0, 5);
        const rest = k => Math.max(0, (total[k] || 0) - visibleRows.reduce((sum, item) => sum + item[k], 0));
        const imp = rest('imp'), clk = rest('clk');
        body.replaceChildren(...rows.slice(0, visibleRows.length));
        if (imp || clk) body.append(group('tr', 'sa-rest', attr(el('th', '', '그 밖'), { scope: 'row' }),
          el('td', '', number(imp)), el('td', '', number(clk)), withPos && el('td', '', '–')));
      }
      display(expanded);
      const table = group('table', 'mi-table sa-ranking' + (withPos ? ' sa-position' : ''),
        group('thead', '', group('tr', '', ...columns.map(t => attr(el('th', '', t), { scope: 'col' })))), body);
      const wrap = box('sa-ranking-wrap', table);
      if (rows.length > 5) {
        const more = attr(button(expanded ? '접기' : '더 보기', () => {
          expanded = !expanded;
          display(expanded);
          more.setAttribute('aria-expanded', expanded);
          more.querySelector('span').textContent = expanded ? '접기' : '더 보기';
          if (!expanded) table.scrollIntoView({ block: 'nearest' });
        }, 'sa-text-action', 'down'), { 'aria-expanded': expanded });
        wrap.append(box('sa-ranking-footer', more));
      }
      return wrap;
    }
    // 구글이 준 쪽 주소(https://…)에서 호스트를 뺀다. 첫 화면은 '첫 화면', 한글 경로는 풀어서. 주소 꼴이 아니면 그대로 둔다.
    function pagePath(name) {
      if (!/^https?:\/\//i.test(name)) return '';
      try {
        const url = new URL(name);
        const raw = url.pathname + url.search + url.hash;
        if (raw === '/') return '첫 화면';
        try { return decodeURIComponent(raw); } catch { return raw; }
      } catch {
        return '';
      }
    }
    function popular(c) {
      const area = box(''), total = c.sum.cur;
      function fill(key) {
        const expanded = key === ranking && !!area.querySelector('[aria-expanded=true]');
        ranking = key;
        area.replaceChildren(rankings(c[key], key === 'queries' ? '검색어' : '쪽', total, { key: metric, expanded }));
      }
      const tabs = switcher([['queries', queriesName], ['pages', '많이 나온 쪽']], ranking, fill, 'sa-tabs');
      const card = panel(tabs, area);
      card.classList.add('sa-popular');
      function showMetric(key) {
        if (searchKeys[key]) {
          const aiTotal = { imp: total.ai, clk: total.aic };
          const pages = rankings(c.aipages, '쪽', aiTotal, { key: searchKeys[key], withPos: false });
          pages.append(note('질문 내용은 구글이 제공하지 않습니다'));
          card.replaceChildren(head(title(overviewName + '에 많이 나온 쪽')), pages);
        } else {
          if (tabs.parentElement !== card) card.replaceChildren(tabs, area);
          fill(ranking);
        }
      }
      return { card, showMetric };
    }

    // ───────── 상세: 홈페이지 점검

    const planLabel = item => !item.plan ? '일정 잡는 중' : item.plan < today ? '일정 다시 잡는 중' : short(item.plan) + ' 예정';
    function audit(c, publicView = false) {
      const bad = activeIssues(c);
      const unknown = c.checks.unknown.filter(item => !isExcluded(c, item.k));
      const ok = c.checks.ok.filter(key => !isExcluded(c, key));
      const items = box('sa-findings');
      if (publicView) {
        if (!checkedSite(c)) return note('첫 점검은 내일 아침');
        items.append(span('저희가 고칠 것 ' + bad.length + '개', 'sa-audit-label'));
        for (const item of bad) items.append(row(el('strong', '', item.p), span(planLabel(item), 'sa-muted')));
        for (const item of unknown) items.append(row(span(item.p), span('확인 중', 'sa-muted')));
        items.append(el('strong', 'sa-normal-total', '정상 ' + ok.length + '개'));
        return items;
      }

      function exclude(key, restore = false) {
        const label = restore ? '되돌리기' : '제외';
        return attr(button(label, async e => {
          const origin = opened;
          const result = await post(restore ? 'check-restore' : 'check-exclude', { id: c.id, key }, e.currentTarget);
          if (!result) return;
          if (!result.ok) return toast(result.message);
          settle(origin, key + (restore ? ' 항목을 복원했습니다.' : ' 항목을 제외했습니다.'), 'sa-checks');
        }, 'sa-text-action'), { 'aria-label': key + ' ' + label });
      }
      const repeat = button('', async e => {
        const b = e.currentTarget, origin = opened;
        b.setAttribute('aria-label', '점검 중');
        const result = await post('recheck', { id: c.id }, b, true);
        b.setAttribute('aria-label', '다시 점검');
        if (!result) return;
        if (!result.ok && !result.site) return toast(result.message);
        settle(origin, result.message || '', 'sa-checks');
      }, 'sa-icon-button', 'refresh');
      attr(repeat, { 'aria-label': '다시 점검', title: '다시 점검' });
      const card = panel(head(box('sa-heading', title('홈페이지 점검'), c.checkRun && span(c.checkRun, 'sa-muted')),
        checkedSite(c) && box('sa-audit-tools', repeat)), items);
      card.classList.add('sa-audit');
      card.id = 'sa-checks';
      card.tabIndex = -1;
      if (!checkedSite(c)) {
        items.append(note('첫 점검은 내일 아침'));
        return card;
      }
      for (const item of [...bad, ...unknown]) {
        const pending = unknown.includes(item);
        const summary = group('summary', '', pending && icon('clock'), el('strong', '', item.t), span(item.fix, 'sa-fix'), icon('down'));
        const facts = [item.where, short(item.since) + ' 처음 발견'].filter(Boolean).join(' · ');
        items.append(group('details', 'sa-fold ' + (pending ? 'sa-unknown' : 'sa-finding'), summary,
          row(span(facts, 'sa-muted'), exclude(item.k))));
      }
      if (ok.length) items.append(disclosure('정상 ' + ok.length + '개', box('sa-check-list',
        ...ok.map(key => row(group('span', '', icon('check'), span(key)), exclude(key)))), 'sa-normal'));
      if (c.excluded?.length) {
        const labels = [...c.checks.bad, ...c.checks.unknown];
        items.append(disclosure('제외 ' + c.excluded.length + '개', box('sa-check-list',
          ...c.excluded.map(key => row(span(labels.find(item => item.k === key)?.t || key), exclude(key, true)))), 'sa-ignored'));
      }
      return card;
    }

    // ───────── 상세: 직접 확인 기록(사람이 AI 에 물어보고 적은 것)

    function answerMark(c, log) {
      const label = [log.name ? '이름 나옴' : '이름 없음', log.cite ? '출처로 쓰임' : '출처 아님'].join(' · ');
      const marks = button('', () => openDialog('edit-log', c, log), 'sa-marks');
      answerButtons.set(logKey(log), marks);
      if (log.name) marks.append(span('이름', 'sa-mentioned'));
      if (log.cite) marks.append(span('출처', 'sa-cited'));
      if (!log.name && !log.cite) marks.append(span('–'));
      return attr(marks, { 'aria-label': [log.ai, date(log.date), log.q, label, '기록 고치기'].join(' · '), title: label + ' · 기록 고치기' });
    }
    function questionHistory(c, ai) {
      const logs = c.logs.filter(l => l.ai === ai).sort((a, b) => b.date.localeCompare(a.date));
      if (!logs.length) return note('아직 확인한 질문이 없습니다.');
      const history_ = box('sa-history');
      const dates = [...new Set(logs.map(l => l.date))];
      // Keep each table at four dates or fewer, including after new or repeated checks.
      for (let i = 0; i < dates.length; i += 4) {
        const days = dates.slice(i, i + 4);
        const questions = new Map();
        for (const log of logs) {
          if (!days.includes(log.date)) continue;
          if (!questions.has(log.q)) questions.set(log.q, new Map());
          questions.get(log.q).set(log.date, log);
        }
        const header = group('tr', '', attr(el('th', '', '질문'), { scope: 'col' }));
        for (const d of days) header.append(attr(group('th', '', attr(el('time', '', short(d)), { datetime: d })), { scope: 'col' }));
        const body = el('tbody');
        for (const [q, results] of questions) {
          const tr = group('tr', '', attr(el('th', '', q), { scope: 'row' }));
          for (const d of days) {
            const log = results.get(d);
            tr.append(log ? group('td', '', answerMark(c, log)) : el('td', 'sa-unchecked', '미확인'));
          }
          body.append(tr);
        }
        history_.append(attr(group('table', 'mi-table sa-matrix', group('thead', '', header), body),
          { 'aria-label': ai + ' 질문별 이름·출처 확인 기록' }));
      }
      history_.append(note('– 이름과 출처 모두 없음'));
      return history_;
    }
    // Only administrators get the individual questions. Both views use the supplied totals.
    function answers(c, publicView = false) {
      if (publicView && !c.logs.length) return note('아직 직접 물어본 기록이 없습니다.');
      const area = box('sa-answers');
      function score(text, value, total) {
        const bar = span('', 'sa-mini-bar');
        bar.style.setProperty('--sa-share', (100 * value / total) + '%');
        return group('span', 'sa-score', span(text + ' ' + value), bar);
      }
      for (const ai of ais) {
        const result = c.sum.ask?.[ai];
        if (publicView) {
          if (result?.total) area.append(box('sa-answer-line', el('strong', '', ai),
            box('sa-public-result', span(count(result.total) + ' 중 ' + count(result.name) + ' 이름 나옴 ·'),
              span(count(result.cite) + ' 홈페이지를 근거로 씀'))));
          continue;
        }
        const line = box('sa-answer-item');
        if (c.logs.some(l => l.ai === ai)) {
          const tally = result?.total ? box('sa-answer-counts', span(count(result.total) + ' 중'),
            score('이름', result.name, result.total), score('출처', result.cite, result.total)) : span('기록 없음', 'sa-muted');
          const summary = group('summary', 'sa-answer-line', el('strong', '', ai), tally, icon('down'));
          line.append(group('details', 'sa-fold sa-answer', summary, questionHistory(c, ai)));
        } else {
          line.append(box('sa-unasked', el('strong', '', ai), span('아직 안 물어봄', 'sa-muted')));
        }
        area.append(line);
      }
      return area.children.length ? area : note(c.logs.length ? '최근 4주 기록이 없습니다.' : '아직 직접 물어본 기록이 없습니다.');
    }
    function recordPanel(c) {
      const record = button('기록하기', () => openDialog(c.questions.length ? 'log' : 'questions', c), secondary, 'plus');
      // 기본은 접어 둔다. 접힌 줄에는 이름과 마지막으로 기록한 날만 보인다.
      const latest = isDay(c.sum.lastAsk) ? c.sum.lastAsk : '';
      const stamp = latest ? attr(el('time', 'sa-muted', '마지막 ' + date(latest)), { datetime: latest }) : span('기록 없음', 'sa-muted');
      const summary = group('summary', '', title(recordsName), stamp, icon('down'));
      const tools = head(box('sa-heading', span('최근 4주', 'sa-muted'), askDue(c) && span('이번 주 기록 전', 'sa-due')), record);
      const card = panel(group('details', 'sa-fold sa-record', summary, tools, answers(c)));
      card.id = 'sa-logs';
      return card;
    }

    // ───────── 상세: 챗GPT·제미나이

    function aiNote(label, trigger, ...lines) {
      const summary = attr(group('summary', '', trigger), { 'aria-label': label });
      const fold = group('details', 'sa-ai-note', summary, box('sa-ai-bubble', ...lines));
      fold.addEventListener('keydown', event => {
        if (event.key === 'Escape' && fold.open) {
          fold.open = false;
          summary.focus();
        }
      });
      fold.addEventListener('focusout', event => {
        if (!fold.contains(event.relatedTarget)) fold.open = false;
      });
      return fold;
    }
    function aiBasis(c) {
      const auto = c.auto;
      const lines = [span('찾는 이름: ' + aiNames(c).join(' · ')), span('실제 이용자에게 보인 횟수가 아닙니다')];
      for (const item of auto.engines) {
        const gaps = [];
        if (item.missed) gaps.push('받지 못한 답 ' + aiCount(item.missed));
        if (item.waiting) gaps.push('기다리는 답 ' + aiCount(item.waiting));
        if (gaps.length) lines.push(group('span', '', el('strong', '', item.label + ' '), gaps.join(' · ')));
      }
      return box('sa-ai-basis', span('하루 2번씩 물어본 결과'), aiNote('확인 기준과 받지 못한 답', icon('info'), ...lines));
    }

    // 두 그림의 눈금만 맞춘다. 점의 값과 날짜는 서버가 준 각 주의 기록이다.
    function aiFlow(item, auto, peak) {
      const weeks = item.weeks;
      const flow = attr(box('sa-ai-flow'), { role: 'group', 'aria-label': item.label + ' 주별 이름이 나온 답' });
      const plot = box('sa-ai-plot');
      const art = svg('svg', { viewBox: '0 0 100 100', preserveAspectRatio: 'none', 'aria-hidden': true });
      const points = weeks.map((week, i) => [(i + .5) * 100 / weeks.length, 100 - week.name.n * 100 / peak]);
      const path = 'M' + points.map(p => p.join(' ')).join(' L');
      art.append(svg('path', { d: path + ' V100 H' + points[0][0] + 'Z', fill: 'var(--sa-wash)' }),
        svg('path', { d: path, stroke: 'var(--sa-blue)', 'stroke-width': 2, 'stroke-linejoin': 'round',
          'vector-effect': 'non-scaling-stroke', fill: 'none' }));
      plot.append(art);
      flow.append(plot);
      weeks.forEach((week, i) => {
        const [x, y] = points[i];
        const changes = (auto.changes || []).filter(change => week.from <= change.d && change.d <= week.to &&
          !aiChoices.some(([key, label]) => key !== item.id && change.t.startsWith(label)));
        const range = date(week.from) + ' – ' + date(week.to) + ' · 이름이 나온 답 ' + aiCount(week.name.n);
        const n = el('div', 'sa-ai-point', number(week.name.n));
        if (changes.length) {
          const events = changes.map(change => date(change.d) + ' ' + change.t);
          const flag = aiNote(events.join(', '), icon('flag'), ...events.map(text => span(text)));
          flag.style.setProperty('--sa-flag-x', x + 'cqi');
          flag.style.setProperty('--sa-flag-y', y + 'cqb');
          // 키보드로 초점이 오면 연다. 포인터로 누를 때는 summary 자체의 열기·닫기에 맡긴다
          // (초점에서 먼저 열면 이어지는 누름이 도로 닫는다).
          const trigger = flag.firstElementChild;
          let pressed = false;
          trigger.addEventListener('pointerdown', () => { pressed = true; });
          trigger.addEventListener('focus', () => { if (!pressed) flag.open = true; });
          for (const name of ['click', 'blur']) trigger.addEventListener(name, () => { pressed = false; });
          n.append(flag);
        }
        const dot = box('sa-ai-dot', n);
        if (!changes.length) dot.title = range;
        dot.style.left = x + '%';
        dot.style.top = y + '%';
        plot.append(dot);
        flow.append(attr(span(i + 1 + '주차', 'sa-ai-week'), { title: range, 'aria-label': range }));
      });
      return flow;
    }
    function aiTotalText({ n, d }, zero) {
      const total = aiCount(d) + ' 중';
      if (zero || d < 20) return total;
      const pct = n * 100 / d;
      return total + ' ' + (pct > 0 && pct < 1 ? '1% 미만' : Math.round(pct) + '%');
    }
    function aiResults(auto, zero) {
      const early = collecting(auto);
      const peak = Math.max(1, ...auto.engines.flatMap(item => item.weeks.map(week => week.name.n)));
      const cards = auto.engines.map(item => {
        const label = box('sa-heading', title(item.label), span('이름이 나온 답', 'sa-muted'));
        const total = early ? '모으는 중 · ' + aiCount(item.got) + ' 받음' : aiTotalText(item.name, zero);
        const value = box('sa-number sa-ai-count', el('strong', 'sa-value', aiCount(item.name.n)), span(' ' + total, 'sa-ai-total'));
        const cite = box('sa-ai-cite', span('홈페이지를 출처로 쓴 답 '),
          group('span', 'sa-ai-ratio', el('strong', '', number(item.cite.n)), span('/' + number(item.cite.d), 'sa-muted')));
        if (early || zero) {
          if (early) value.classList.add('sa-ai-collecting');
          return panel(box('sa-ai-result sa-ai-compact', label, value, cite));
        }
        const trend = item.weeks.length === 4 && aiFlow(item, auto, peak);
        return panel(box('sa-ai-result', box('sa-ai-stat', label, value, cite), trend));
      });
      return box('sa-ai-pair sa-ai-results', ...cards);
    }

    function plainAnswer(text) {
      return text.split(/\r?\n/).map(raw => {
        let line = raw.trim().replace(/\\([.()~_!*\[\]#$:-])/g, '$1');
        if (/^!\[.*\]\(.*\)$/.test(line)) return '';
        if (/^(?:[-*_]{3,}|[|: -]+|`{3}.*)$/.test(line)) return '';
        if (line.startsWith('|')) line = line.split('|').map(part => part.trim()).filter(Boolean).join(' · ');
        return line.replace(/^(?:#{1,6}\s*|>\s*|[-+*]\s+(?:\[[ xX]\]\s*)?)/, '')
          .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\*+|__|~~|`+/g, '')
          .trim();
      }).join('\n').replace(/\n{3,}/g, '\n\n').trim();
    }
    function httpUrl(value) {
      if (typeof value !== 'string' || !/^https?:\/\//i.test(value)) return null;
      try {
        const url = new URL(value);
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
        return url;
      } catch { return null; }
    }
    function sourceAddress(source, c) {
      const url = httpUrl(source.url);
      if (!url) return null;
      const address = url.href.split('#:~:text=')[0];
      const own = workHref(c, url.href) ? 'sa-ai-own' : '';
      return attr(el('a', own, address), { href: url.href, target: '_blank', rel: 'noopener noreferrer', title: url.href });
    }
    function aiText(text, names) {
      const words = names.filter(Boolean).sort((a, b) => b.length - a.length)
        .map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      if (!words.length) return span(text, 'sa-ai-text');
      const line = el('span', 'sa-ai-text');
      const parts = text.split(new RegExp('(' + words.join('|') + ')', 'giu'));
      parts.forEach((part, i) => line.append(i % 2 ? el('strong', '', part) : part));
      return line;
    }
    function aiMore(label, toggle) {
      const more = attr(button(label, () => {
        const expanded = more.getAttribute('aria-expanded') !== 'true';
        more.setAttribute('aria-expanded', expanded);
        more.querySelector('span').textContent = expanded ? '접기' : label;
        toggle(expanded);
      }, 'sa-text-action', 'down'), { 'aria-expanded': false });
      return more;
    }
    function aiSample(sample, c, id) {
      const names = aiNames(c);
      const label = aiChoices.find(([key]) => key === sample.ai)?.[1];
      const slot = sample.slot === 'am' ? ' 오전' : sample.slot === 'pm' ? ' 오후' : '';
      const sources = sample.sources || [];
      const tag = sourceTag(sample.named ? '이름 나옴' : '이름 없음');
      if (sample.named) tag.classList.add('sa-mentioned');
      const meta = group('span', 'sa-ai-meta sa-muted', el('strong', '', label), '·',
        attr(el('time', '', date(sample.at) + slot), { datetime: sample.at }), '·', tag);
      if (sources.length) meta.append('·', span('출처 ' + number(sources.length)));
      const preview = aiText(!sample.named && sample.brands?.length ?
        sample.brands.join(' · ') : sample.excerpt || plainAnswer(sample.text), names);
      const full = attr(box('sa-ai-full'), { id });
      full.hidden = true;
      const toggle = attr(button('', () => {
        const expanded = full.hidden;
        if (expanded && !full.hasChildNodes()) {
          if (sample.brands?.length) {
            const brands = box('sa-ai-brands');
            for (const brand of sample.brands) {
              if (brands.hasChildNodes()) brands.append(' · ');
              brands.append(names.includes(brand) ? span(brand, 'sa-mentioned') : brand);
            }
            full.append(brands);
          }
          const paragraphs = plainAnswer(sample.text).split(/\n{2,}/);
          const answer = attr(box('sa-ai-body', ...paragraphs.map(text => aiText(text, names))), { tabindex: 0 });
          const links = sources.map(source => sourceAddress(source, c)).filter(Boolean);
          full.append(answer);
          if (links.length) full.append(box('sa-ai-links', ...links));
        }
        toggle.setAttribute('aria-expanded', expanded);
        full.hidden = !expanded;
        if (!expanded) toggle.scrollIntoView({ block: 'nearest' });
      }, 'sa-ai-tools'), { 'aria-expanded': false, 'aria-controls': id });
      toggle.append(group('span', 'sa-ai-summary', meta, preview), icon('down'));
      return group('article', 'sa-ai-sample', toggle, full);
    }
    function aiSamples(detail, samples, c) {
      const cell = detail.firstElementChild;
      if (!samples.length) return cell.append(note('아직 받은 답이 없습니다.'));
      const renderSample = (sample, i) => aiSample(sample, c, detail.id + '-' + i);
      cell.append(...samples.slice(0, 4).map(renderSample));
      if (samples.length <= 4) return;
      const older = box('sa-ai-older');
      older.hidden = true;
      const more = aiMore('지난 답 더 보기', expanded => {
        if (expanded && !older.hasChildNodes()) older.append(...samples.slice(4).map((sample, i) => renderSample(sample, i + 4)));
        older.hidden = !expanded;
        // 단추 앞에 추가된 답을 키보드로도 바로 읽을 수 있게 한다.
        if (expanded) older.querySelector('button').focus();
        else more.scrollIntoView({ block: 'nearest' });
      });
      cell.append(older, box('sa-ranking-footer', more));
    }
    function aiControls(c) {
      const open = () => openDialog('setup', c);
      const started = ['on', 'stopped'].includes(c.auto?.state);
      const style = secondary + (started ? ' sa-ai-edit' : '');
      const edit = c.questions.length || started ?
        button('고치기', open, style) : button('질문 정하기', open, primary, 'plus');
      const controls = [attr(edit, { id: 'sa-ai-edit', 'aria-haspopup': 'dialog' })];
      if (c.auto?.state === 'on') controls.push(button('끄기', e => toggleAuto(c, false, e.currentTarget), style + ' sa-ai-off'));
      return controls;
    }
    function aiQuestions(c) {
      const auto = c.auto;
      const early = collecting(auto);
      const counts = early ? '이름이 나온 답' : '이름이 나온 답 / 받은 답';
      const heading = box('sa-ai-question-head', title('질문'), ...aiControls(c));
      const basis = attr(span(counts, 'sa-muted'), { 'aria-hidden': true });
      const cols = [heading, ...aiChoices.map(([, label], i) => i === 0 ?
        box('sa-ai-column-heading', basis, span(label)) : label)];
      const body = el('tbody');
      const table = attr(group('table', 'mi-table sa-ai-questions',
        group('thead', '', group('tr', '', ...cols.map(value => attr(group('th', '', value), { scope: 'col' })))), body),
        { 'aria-label': '질문별 ' + counts });
      // 행은 두 서비스의 합으로 정렬하고, 막대는 두 열에서 가장 큰 한 칸을 기준으로 그린다.
      const mentions = (item, key) => item[key]?.name?.n ?? 0;
      const total = item => mentions(item, 'chatgpt') + mentions(item, 'gemini');
      const questions = [...auto.questions].sort((a, b) => total(b) - total(a));
      const peak = Math.max(1, ...questions.flatMap(item => aiChoices.map(([key]) => mentions(item, key))));
      // 진한 막대는 열마다 가장 많이 나온 칸에만 준다(같은 수면 모두). 길이의 눈금은 두 열이 함께 쓴다.
      const tops = Object.fromEntries(aiChoices.map(([key]) => [key, Math.max(...questions.map(item => mentions(item, key)))]));
      questions.forEach((item, i) => {
        const detail = group('tr', 'sa-ai-detail', attr(el('td'), { colspan: cols.length }));
        detail.id = 'sa-ai-answers-' + i;
        detail.hidden = true;
        const toggle = attr(button(item.q, () => {
          detail.hidden = !detail.hidden;
          toggle.setAttribute('aria-expanded', !detail.hidden);
          if (!detail.hidden && !detail.firstElementChild.hasChildNodes()) {
            aiSamples(detail, item.samples, c);
          }
        }, 'sa-ai-question', 'right'), { 'aria-controls': detail.id, 'aria-expanded': false });
        const cells = aiChoices.map(([key, label]) => {
          const value = item[key]?.name;
          if (!value?.d) return el('td', '', '–');
          const ratio = group('span', 'sa-ai-ratio', el('strong', '', number(value.n)), !early && span('/' + number(value.d), 'sa-muted'));
          const hits = group('span', 'sa-ai-hits', ratio);
          if (!value.n) hits.classList.add('sa-ai-zero');
          if (!early && value.n > 0) {
            const bar = attr(span('', 'sa-ai-bar'), { 'aria-hidden': true });
            bar.style.setProperty('--sa-share', 100 * value.n / peak + '%');
            if (value.n === tops[key]) bar.classList.add('sa-ai-bar-top');
            hits.prepend(bar);
          }
          const cell = group('td', '', hits);
          return attr(cell, { title: label + ' · ' + aiCount(value.d) + ' 중 ' + aiCount(value.n) });
        });
        const tr = group('tr', 'sa-ai-row', attr(group('th', '', toggle), { scope: 'row' }), ...cells);
        tr.addEventListener('click', e => {
          if (!toggle.contains(e.target) && !window.getSelection?.()?.toString()) toggle.click();
        });
        body.append(tr, detail);
      });
      return panel(table);
    }

    function aiRanking(name, byAi, sitesView = false) {
      const wrap = box('sa-ranking-wrap');
      const card = panel(head(title(name)), wrap);
      card.classList.add('sa-ai-ranking');
      function display(key) {
        const items = byAi?.[key] || [];
        if (!items.length) return wrap.replaceChildren(note('자료 없음'));
        const peak = Math.max(1, ...items.map(item => item.n));
        const rows = items.map(item => {
          const bar = span(item.name, 'sa-bar-name' + (!sitesView && item.me ? ' sa-ai-me' : ''));
          bar.style.setProperty('--sa-share', 100 * item.n / peak + '%');
          return group('tr', '', attr(group('th', '', bar), { scope: 'row' }), el('td', '', aiCount(item.n)));
        });
        const first = rows.slice(0, 5);
        const ours = sitesView ? -1 : items.findIndex(item => item.me);
        if (ours >= 5) first[4] = rows[ours];
        const body = group('tbody', '', ...first);
        const table = attr(group('table', 'mi-table sa-ranking', body), { 'aria-label': name + ' · 나온 답 수' });
        wrap.replaceChildren(table);
        if (items.length <= 5) return;
        const more = aiMore('더 보기', expand => {
          body.replaceChildren(...(expand ? rows : first));
          if (!expand) table.scrollIntoView({ block: 'nearest' });
        });
        wrap.append(box('sa-ranking-footer', more));
      }
      return { card, display };
    }
    function aiRankings(auto) {
      const rivals = aiRanking('자주 나온 업체', auto.rivals);
      const sites = aiRanking('출처로 많이 나온 사이트', auto.sites, true);
      function display(key) {
        rivals.display(key);
        sites.display(key);
      }
      const scope = attr(switcher(aiChoices, 'chatgpt', display), {
        role: 'group', 'aria-label': '자주 나온 업체와 출처로 많이 나온 사이트'
      });
      display('chatgpt');
      return box('sa-ai-pair sa-ai-lists', scope, rivals.card, sites.card);
    }

    async function toggleAuto(c, enable, trigger) {
      const origin = opened;
      const result = await post(enable ? 'auto-on' : 'auto-off', { id: c.id }, trigger);
      if (!result) return;
      if (!result.ok) {
        if (origin && origin === opened) closeDialog();
        else if (trigger.isConnected) trigger.focus();
        return toast(result.message);
      }
      const anchor = awaitingFirst(c.auto) ? 'sa-ai-start' : 'sa-tab-ai';
      settle(origin, enable ? '' : '껐습니다 · 지난 숫자는 남아 있습니다', anchor);
    }
    function aiStart(c) {
      const waiting = awaitingFirst(c.auto);
      const ready = c.questions.length > 0 && !waiting && !switchedOff(c.auto);
      const total = c.questions.length || 5;
      const cost = Math.round(total * 2 * 2 * 30 * 0.0012 * 1400 / 100) * 100;
      const slot = c.auto?.nextSlot === 'pm' ? '저녁' : '아침';
      const intro = waiting ?
        box('sa-ai-next', icon('clock'), title(isDay(c.auto.next) ? '첫 결과는 ' + date(c.auto.next) + ' ' + slot + '에 보입니다' : '모으는 중')) :
        box('sa-ai-intro', box('sa-heading', title(aiName + '에 매일 물어보기'), ready && sourceTag('시작 전')),
          note((c.questions.length ? '' : '질문 최대 5개 · ') + '하루 2번 · 충전 금액에서 이 업체 한 달 약 ' + number(cost) + '원'));
      const found = aiNames(c);
      const names = c.questions.length && found.length && box('sa-ai-names', span('찾는 이름', 'sa-muted'), span(found.join(' · ')));
      const list = c.questions.length && group('ul', 'sa-ai-presets', ...c.questions.map(q => el('li', '', q)));
      // 찾는 이름이 없으면 먼저 정하게 한다.
      const start = ready && attr(button('시작하기', e => found.length ? toggleAuto(c, true, e.currentTarget) : openDialog('setup', c), primary),
        found.length ? {} : { 'aria-haspopup': 'dialog' });
      const actions = box('sa-heading', start, ...aiControls(c));
      return panel(attr(box('sa-ai-start', intro, names, list, actions), { id: 'sa-ai-start' }));
    }
    function aiDetail(c, area) {
      const auto = c.auto;
      showBalance(area);
      if (switchedOff(auto)) {
        const since = isDay(auto.stopped) ? date(auto.stopped) + '부터 ' : '';
        area.append(box('sa-ai-stop', span(since + '꺼짐'),
          button('다시 켜기', e => toggleAuto(c, true, e.currentTarget), secondary)));
      }
      if (!hasAiResults(auto)) {
        area.append(aiStart(c));
        if (awaitingFirst(auto)) return;
      } else {
        const zero = !collecting(auto) && auto.engines.length === aiChoices.length &&
          auto.engines.every(item => item.name.d > 0 && item.name.n === 0);
        const lists = aiRankings(auto);
        const questions = aiQuestions(c);
        area.append(aiResults(auto, zero), ...(zero ? [lists, questions] : [questions, lists]));
      }
      area.append(recordPanel(c));
    }

    // ───────── 상세: 작업 기록

    const graphNotice = (w, c) => w.done && w.d > windowEnd(c) ? ' 숫자가 나오면 그래프에 표시됩니다' : '';
    // 예정일보다 먼저 끝낸 일은 오늘 한 일로 옮긴다. 원래 예정일은 서버가 따로 남긴다.
    async function completeWork(c, w, b) {
      const origin = opened, d = w.d > today ? today : w.d;
      const work = { id: w.id, d, t: w.t, url: w.url || '', pub: w.pub !== false, done: true };
      const result = await post('work-save', { id: c.id, work }, b);
      if (!result) return;
      if (!result.ok) return toast(result.message);
      settle(origin, '작업을 완료했습니다.' + graphNotice(work, c), 'sa-works');
    }
    function workHref(c, raw) {
      const value = typeof raw === 'string' ? raw.trim() : '';
      if (!value || /[\s\\\x00-\x1f]/.test(value)) return '';
      const bare = value.replace(/^https?:\/\//i, '');
      if (!/^[^:/?#@]+(?::\d+)?(?:[/?#]|$)/.test(bare)) return '';
      try {
        const url = new URL(bare === value ? 'https://' + value : value);
        const site = domain(new URL('https://' + c.site.replace(/^https?:\/\//i, '')));
        const name = domain(url);
        if (!site.includes('.') || !validHost(name)) return '';
        return name === site || name.endsWith('.' + site) ? url.href : '';
      } catch {
        return '';
      }
    }
    function pageLink(c, label, url) {
      const href = workHref(c, url);
      return href ? attr(el('a', 'sa-work-text', label), { href, target: '_blank', rel: 'noopener noreferrer' }) :
        span(label, 'sa-work-text');
    }
    function workList(c, items, publicView) {
      const list_ = el('ul', 'sa-work-list');
      for (const w of items) {
        const time = attr(el('time', '', short(w.d)), { datetime: w.d });
        if (publicView) {
          list_.append(group('li', w.done ? '' : 'sa-future', time, pageLink(c, w.t, w.url)));
          continue;
        }
        const address = w.url && attr(button('', () => toast(w.url), 'sa-icon-button sa-work-link', 'link'),
          { 'aria-label': w.t + ' 확인 주소', title: w.url });
        const edit = attr(button('', () => openDialog('work', c, w), 'sa-work-edit'), { 'aria-label': short(w.d) + ' ' + w.t + ' 고치기', title: '작업 고치기' });
        edit.append(time, span(w.t));
        if (publicOn() && !w.pub) edit.append(span('내부용', 'sa-internal'));
        const complete = !w.done && attr(button('완료하기', e => completeWork(c, w, e.currentTarget), 'sa-text-action sa-complete'),
          { 'aria-label': w.t + ' 완료하기' });
        list_.append(group('li', 'sa-work-row', edit, address, complete));
      }
      return list_;
    }
    function works(c) {
      const pending = c.works.filter(w => !w.done).sort(byDate);
      const groups = [
        ['날짜 지남', 'sa-danger', pending.filter(w => w.d < today)],
        ['예정', 'sa-planned', pending.filter(w => w.d >= today)],
        ['한 일', '', c.works.filter(w => w.done).sort(byDate).reverse()]
      ];
      const card = panel(head(title('작업 기록'), button('작업 추가', () => openDialog('work', c), secondary, 'plus')));
      for (const [label, cls, items] of groups) {
        if (!items.length) continue;
        const list_ = workList(c, items);
        const part = box('sa-work-group', el('h3', cls, label), list_);
        if (items[0].done && items.length > 3) {
          const older = [...list_.children].slice(3);
          const more = button('더 보기', () => display(more.getAttribute('aria-expanded') !== 'true'), 'sa-text-action', 'down');
          function display(all) {
            for (const li of older) li.hidden = !all;
            more.setAttribute('aria-expanded', all);
            more.querySelector('span').textContent = all ? '접기' : '더 보기';
          }
          display(false);
          part.append(more);
        }
        card.append(part);
      }
      if (!c.works.length) card.append(note('아직 등록한 작업이 없습니다.'));
      card.id = 'sa-works';
      return card;
    }
    function publicWorks(c) {
      const shared = c.works.filter(w => w.pub);
      // 그래프는 오늘보다 며칠 늦게 끝난다. 오늘이 지나가면 28일 창의 처음도 같이 민다.
      const start = Math.max(Date.parse(windowStart(c)), Date.parse(today) - 30 * DAY_MS);
      const completed = shared.filter(w => w.done && w.d <= today).sort(byDate).reverse();
      const done = completed.filter(w => Date.parse(w.d) >= start);
      const recent = done.length ? done : completed.slice(0, 1);
      const next = shared.filter(w => !w.done && w.d >= today).sort(byDate);
      const issue = activeIssues(c)[0];
      const upcoming = next.length ? workList(c, next, true) : issue ?
        group('ul', 'sa-work-list', group('li', 'sa-future',
          group('span', 'sa-work-text', issue.p + ' · ', span(planLabel(issue), 'sa-muted')))) :
        note('새 일정이 정해지면 여기에 표시됩니다.');
      return box('sa-public-work',
        box('sa-recent', title(!done.length && recent.length ? '마지막 작업' : '최근 한 일'),
          recent.length ? workList(c, recent, true) : note('첫 작업을 준비하고 있습니다')),
        box('sa-next', title('다음 할 일'), upcoming));
    }

    // ───────── 상세: 연결

    // 구글 속성 값(sc-domain:… 또는 https://…/)을 사람이 읽는 주소로.
    const googleAddress = c => mismatched.get(c.id) || String(c.googleSite || '').replace(/^sc-domain:/i, '').replace(/^https?:\/\//i, '').replace(/\/$/, '');
    function comparedAddresses(c) {
      return group('dl', 'sa-compare-address',
        el('dt', '', '우리가 적은 주소'), el('dd', '', c.site),
        el('dt', '', '구글에 등록된 주소'), el('dd', '', googleAddress(c)));
    }
    function mismatch(c) {
      return box('sa-wait', icon('error'), title('구글에 등록된 주소와 다릅니다'),
        comparedAddresses(c), button('구글 주소로 바꾸기', () => openDialog('match', c), primary));
    }
    function noAccess(c) {
      if (c.paused) return panel(box('sa-wait', icon('pause'), title('수집을 멈췄습니다')));
      if (connectionState(c) === 'mismatch') return panel(mismatch(c));
      return panel(box('sa-wait', icon('perm'), title('구글 권한을 기다리고 있습니다'),
        button('연결 방법', () => openDialog('connect', c), secondary, 'link')));
    }
    // 단추 글을 잠깐 바꿔 두고 서버에 묻는다. 끝나면 글을 되돌리고, 단추가 창 안에 있었으면 그 창을 닫는다.
    async function ask(action, c, b, busy) {
      const label = b.querySelector('span'), original = label.textContent;
      label.textContent = busy;
      const result = await post(action, { id: c.id }, b, true);
      label.textContent = original;
      if (result && dialog.contains(b)) closeDialog();
      return result;
    }
    async function refresh(c, b) {
      if (c.paused) return openDialog('connect', c);
      if (unlinked(c)) {
        const result = await ask('connect', c, b, '확인 중');
        if (!result) return;
        const outcome = result.ok ? result.result || 'ok' : 'error';
        if (outcome === 'mismatch') mismatched.set(c.id, typeof result.googleSite === 'string' ? result.googleSite : '');
        else if (outcome === 'ok') mismatched.delete(c.id);
        const said = outcome === 'perm' ? '아직 구글 권한이 없습니다' : outcome === 'unconfigured' ? result.message || '구글 연결 설정 전' :
          outcome === 'error' ? result.message || '구글 응답 없음' : outcome === 'mismatch' ? '' : result.message || '';
        // 목록에서 확인했고 연결됐거나 주소가 다르면 그 홈페이지 상세로 간다.
        if (!client && !dialog.open && (outcome === 'ok' || outcome === 'mismatch')) return go('client', c.id, said);
        if (dialog.open) behind(); else finish('');
        if (said) toast(said);
        return;
      }
      const result = await ask('recollect', c, b, '수집 중');
      if (!result) return;
      if (dialog.open) behind(); else finish('');
      if (result.message) toast(result.message);
    }
    // 관리자 화면의 위쪽 메뉴가 화면에 붙어 있으면(좁은 창) 그 아래로 보이게 그만큼 더 내린다.
    function showAtTop(node) {
      node.scrollIntoView({ block: 'start' });
      const rect = node.getBoundingClientRect();
      let cover = document.elementFromPoint(rect.left + Math.min(24, rect.width / 2), rect.top + 1);
      while (cover && !root.contains(cover) && !['sticky', 'fixed'].includes(getComputedStyle(cover).position)) cover = cover.parentElement;
      if (cover && !root.contains(cover)) window.scrollBy(0, rect.top - cover.getBoundingClientRect().bottom - 16);
    }
    function googleDetail(c, area, checks) {
      const state = connectionState(c);
      const table = numbers(c) && popular(c);
      const work = works(c);
      if (table) {
        if (state === 'mismatch') area.append(panel(mismatch(c)));
        area.append(performance(c, table), box('sa-columns', box('sa-stack', table.card), box('sa-stack', checks, work)));
      } else {
        area.append(c.paused || state === 'perm' || state === 'mismatch' ? noAccess(c) : performance(c), checks, work);
      }
    }
    function detail(c) {
      const state = connectionState(c);
      const pending = state === 'perm' || state === 'mismatch' || lostAddress(c), needsAction = pending || c.state === 'error' || c.paused;
      const preview = numbers(c) && link('광고주 화면 보기', () => go('view', c.id), (needsAction ? secondary : primary) + ' sa-button', 'eye');
      const action = c.paused ? '다시 연결' : pending ? '연결 확인' : '다시 수집';
      const retry = (c.paused || state === 'perm' || state === 'error') && button(action, e => refresh(c, e.currentTarget), primary, pending || c.paused ? 'link' : 'refresh');
      const more = attr(button('더보기', () => openDialog('more', c), secondary), { 'aria-haspopup': 'dialog' });
      more.id = 'sa-more';
      more.append(icon('down'));
      const range = numbers(c) && short(firstOf(c)) + ' – ' + short(lastOf(c));
      const googleRange = range && group('span', 'sa-range', icon('calendar'),
        group('span', '', range, c.sum.miss && span(' · ' + c.sum.miss + '일 못 모음', 'sa-danger')));
      const auto = c.auto;
      const aiRange = hasAiResults(auto) && auto.from && auto.to && group('span', 'sa-range', icon('calendar'), span(short(auto.from) + ' – ' + short(auto.to)));
      const meta = box('sa-meta', span(c.site), googleRange, aiRange);
      const checks = audit(c), issues = activeIssues(c).length;
      const connectionBadge = badge(c, true);
      const identity = row(el('h1', '', c.name), connectionBadge, publicOn() && span(visibility(c), 'sa-visibility'));
      if (issues) identity.append(attr(button('고칠 것 ' + count(issues, '개'), () => {
        selectTab('google');
        checks.focus({ preventScroll: true });
        showAtTop(checks);
      }, 'sa-fix-count'), { 'aria-controls': checks.id }));
      const intro = box('sa-name', link('목록', () => go('list'), 'sa-back', 'back'), identity, meta);
      const actions = box('mi-card-actions sa-actions', preview, retry, more);
      const header = group('header', 'mi-head sa-detail-head', intro, actions);

      const tabs = attr(box('sa-tabs'), { role: 'tablist', 'aria-label': '검색·AI 노출' });
      const basis = hasAiResults(auto) && aiBasis(c);
      page.append(box('sa-detail-top', header, box('sa-detail-tabs', tabs, basis)));
      const panels = new Map();
      for (const [key, label] of [['ai', aiName], ['google', '구글']]) {
        const tab = attr(button(label, () => selectTab(key), 'sa-tab'), {
          role: 'tab', id: 'sa-tab-' + key, 'aria-controls': 'sa-panel-' + key
        });
        const area = attr(box('sa-tab-panel'), {
          role: 'tabpanel', id: 'sa-panel-' + key, 'aria-labelledby': tab.id, tabindex: 0
        });
        tabs.append(tab);
        page.append(area);
        panels.set(key, { tab, area });
      }
      function selectTab(key) {
        for (const [id, { tab, area }] of panels) {
          const active = key === id;
          tab.tabIndex = active ? 0 : -1;
          tab.setAttribute('aria-selected', active);
          area.hidden = !active;
        }
        const google = key === 'google';
        if (preview && !needsAction) {
          preview.classList.toggle(primary, google);
          preview.classList.toggle(secondary, !google);
        }
        for (const node of [connectionBadge, googleRange, retry]) if (node) node.hidden = !google;
        for (const node of [aiRange, basis]) if (node) node.hidden = google;
        const { area } = panels.get(key);
        if (!area.children.length) {
          if (google) googleDetail(c, area, checks);
          else aiDetail(c, area);
        }
        if (view.tab !== key) {
          view = { ...view, tab: key };
          history.pushState(stamp(view), '');
        }
      }
      tabs.addEventListener('keydown', event => {
        const key = event.key;
        if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(key)) return;
        event.preventDefault();
        const next = key === 'Home' ? 'ai' : key === 'End' ? 'google' : view.tab === 'ai' ? 'google' : 'ai';
        selectTab(next);
        panels.get(next).tab.focus();
      });
      selectTab(view.tab);
    }

    // ───────── 광고주 화면 미리보기

    function publicHeader(c) {
      const { cur, compare, why, diff, miss, days, pct } = c.sum;
      const start = firstOf(c), end = lastOf(c), opening = windowStart(c);
      const range = miss ? date(start) + '~' + date(end) + ',' : '최근 ' + days + '일';
      const h = group('h1', '', span(range + ' 구글 검색에서 '),
        group('span', 'sa-phrase', el('strong', '', count(cur.imp)), ' 보였고 '),
        group('span', 'sa-phrase', el('strong', '', count(cur.clk)), ' 눌렸습니다.'));
      let summary = why;
      if (miss) summary = date(c.cur.find(r => r.miss).d) + '부터는 구글 숫자를 아직 받지 못했습니다.';
      else if (start !== opening) summary = why.split(' · ').at(-1) + ' 보여드립니다.';
      else if (compare) {
        summary = diff.imp === 0 ? '그 전 ' + days + '일과 같은 횟수로 보였습니다.' :
          (diff.imp > 0 ? '▲' : '▼') + ' 그 전 ' + days + '일보다 ' + count(Math.abs(diff.imp)) + (pct.imp == null ? ' ' : '(약 ' + Math.abs(pct.imp) + '%) ') +
          (diff.imp > 0 ? '더' : '덜') + ' 보였습니다';
      }
      const comparison = span(summary, 'sa-sentence' + (compare && diff.imp ? (diff.imp > 0 ? ' sa-rise' : ' sa-fall') : ''));
      const brand = attr(el('strong', '', c.site), { title: c.name, 'aria-label': c.name + ' ' + c.site });
      const meta = box('sa-brand-line', brand, !miss && span(date(end) + '까지', 'sa-range'));
      if (c.paused) meta.append(span('연결 일시 중지', 'sa-muted'));
      const intro = group('header', 'sa-public-head', meta, h, comparison);
      if (!c.sum.aiNone) {
        const track = attr(box('sa-meter', span('')), { 'aria-hidden': true });
        track.firstElementChild.style.width = (cur.imp ? 100 * cur.ai / cur.imp : 0) + '%';
        intro.append(box('sa-included', group('span', '', count(cur.imp) + ' 중 AI 개요·AI 모드에 ', el('strong', '', count(cur.ai))), track));
      }
      return intro;
    }
    // 광고주가 볼 내용을 관리자 화면 안에 그대로 그린다. 위 한 줄만 관리자용이다.
    function publicPage(c) {
      page.append(box('sa-preview-bar', link(c.name, () => go('client', c.id), 'sa-back', 'back'), span('광고주 화면 미리보기', 'sa-muted')));
      if (!numbers(c)) {
        page.append(panel(box('sa-wait', icon('perm'), title('연결된 뒤에 볼 수 있습니다'))));
        return;
      }
      const report = panel(chart(c, true));
      report.classList.add('sa-report');
      page.append(group('section', 'mi-card sa-summary', publicHeader(c), publicWorks(c)), report);
      const queries = disclosure(queriesName, rankings(c.queries, '검색어', c.sum.cur, { publicView: true }));
      const ai = disclosure('저희가 AI에 직접 물어본 결과', box('sa-public-ai', answers(c, true)));
      ai.firstElementChild.firstElementChild.append(c.logs.length ? span('최근 4주', 'sa-range') : span('기록 없음', 'sa-range sa-empty-stamp'));
      page.append(group('section', 'mi-card sa-extras', queries, ai, disclosure('홈페이지 점검', audit(c, true))));
    }

    // ───────── 창

    async function copy(value) {
      try {
        await navigator.clipboard.writeText(value);
        return true;
      } catch {
        const area = el('textarea');
        area.value = value;
        area.style.position = 'fixed';
        area.style.opacity = '0';
        (dialog.open ? dialog : root).append(area);
        area.select();
        let ok = false;
        try { ok = document.execCommand('copy'); } catch { ok = false; }
        area.remove();
        return ok;
      }
    }
    function copyButton(text, value) {
      let reset = 0;
      return attr(button(text, async e => {
        const label = e.currentTarget.querySelector('span');
        if (!await copy(value)) return;
        label.textContent = '복사했습니다';
        cancel(reset);
        reset = later(() => { label.textContent = text; }, 2200);
      }, secondary), { 'aria-live': 'polite' });
    }
    // 대행사 구글 계정 주소는 서버가 주는 값(google.account)이나 mount 옵션(account)에서 받는다.
    // 이 파일에는 적지 않는다. 둘 다 없으면 주소 · 복사 단추 · 광고주 안내 글을 두지 않는다.
    const agencyAccount = () => [info.google.account, options.account].find(value => typeof value === 'string' && value.trim())?.trim() || '';
    function permissions() {
      const mail = agencyAccount();
      const account = box('sa-account', span('대행사 구글 계정을 사용자로 추가'),
        mail && span(mail, 'sa-address'), mail && copyButton('계정 주소 복사', mail));
      const steps = group('ol', 'sa-steps',
        group('li', '', span('구글 서치콘솔에서 홈페이지 선택'), note('홈페이지의 구글 등록 주인만 추가할 수 있습니다')),
        el('li', '', '설정에서 사용자 및 권한 열기'),
        group('li', '', account, note("권한은 '제한됨'이면 됩니다")));
      return box('sa-permissions', steps, disclosure('구글에 등록하지 않은 홈페이지라면',
        note('서치콘솔에 먼저 등록해야 합니다. 등록한 날부터 숫자가 쌓입니다.')));
    }
    // 저장이 실패하면 창을 닫지 않고 창 안 알림 자리(problem)에 서버 글을 보인다.
    function form(label, items, submit, danger = false, cancelAction = requestClose) {
      const save = button(label, null, primary + (danger ? ' sa-destructive' : ''));
      save.type = 'submit';
      const problem = attr(span('', 'sa-danger'), { role: 'alert' });
      problem.hidden = true;
      const footer = box('sa-footer', button('취소', cancelAction, secondary), save);
      const node = group('form', 'sa-form', ...items, problem, footer);
      const fail = message => {
        if (!problem.isConnected) return toast(message);
        problem.textContent = message;
        problem.hidden = false;
        problem.scrollIntoView({ block: 'nearest' });
      };
      node.addEventListener('submit', event => {
        event.preventDefault();
        if (save.disabled || saving) return;
        problem.hidden = true;
        submit(fail);
      });
      dialog.append(node);
      return save;
    }
    async function submitTo(action, payload, save, fail, long) {
      const result = await post(action, payload, save, long);
      if (!result) return null;
      if (!result.ok) {
        fail(result.message);
        return null;
      }
      return result;
    }
    function checkAddress(raw, feedback, current) {
      let site, error;
      try {
        const value = raw.value.trim();
        if (/[\s@\\]/.test(value) || /^(?!https?:)[a-z]+:\/\//i.test(value)) throw Error();
        const url = new URL(/^https?:\/\//i.test(value) ? value : 'https://' + value);
        const name = domain(url);
        if (/(^|\.)localhost$/.test(name) || /^\d+(\.\d+)*$/.test(name) || name.includes(':')) {
          error = '숫자 IP와 localhost 같은 내부 주소는 등록할 수 없습니다.';
        } else if (/(^|\.)naver\.com$/.test(name)) {
          error = '네이버 계열 주소는 등록할 수 없습니다.';
        } else if (!validHost(name)) {
          throw Error();
        } else {
          const match = sites.find(c => {
            if (c === current) return false;
            const registered = domain(new URL('https://' + c.site));
            return name === registered || name.endsWith('.' + registered) || registered.endsWith('.' + name);
          });
          if (match) error = match.name + '에 이미 등록된 홈페이지입니다.';
          else site = url.host + (url.pathname === '/' ? '' : url.pathname);
        }
      } catch {
        error = '홈페이지 주소를 확인해 주세요.';
      }
      feedback.hidden = !error;
      if (error) {
        feedback.textContent = error;
        raw.focus();
      }
      return site;
    }
    function identify(name, site) {
      return box('sa-confirm-site', el('strong', '', name), span(site));
    }
    function addForm() {
      const owner = select([['', '광고주 선택'], [OURS, '우리 홈페이지'], ...info.advertisers.map(a => [a.id, a.name])]);
      const address = input('text', 'example.co.kr');
      address.inputMode = 'url';
      const consent = check('광고주에게 알리고 동의를 받았습니다');
      const terms = box('sa-consent', consent.label, disclosure('수집·이용·보관 안내', box('sa-consent-info', note('모으는 것 · 구글 검색 숫자, 공개된 페이지 점검'),
        note('쓰는 곳 · 성과 확인과 보고'), note('보관 · 계약이 끝날 때까지'))));
      const feedback = attr(span('', 'sa-danger'), { role: 'alert' });
      feedback.hidden = true;
      // 우리 홈페이지는 광고주가 없으므로 동의를 묻지 않는다.
      const ours = () => owner.value === OURS;
      const save = form('추가', [field('광고주', owner), field('홈페이지 주소', address), feedback,
        terms, box('', el('strong', '', '구글 권한 주는 방법'), permissions())], () => {
        if (!owner.value || (!ours() && !consent.node.checked)) return;
        const site = checkAddress(address, feedback);
        if (!site) return;
        const entry = save.closest('form');
        const clientId = ours() ? null : owner.value;
        entry.hidden = true;
        const confirm = form('이대로 추가', [identify(owner.selectedOptions[0].textContent, site)], async fail => {
          const result = await submitTo('add', { clientId, site, consent: clientId !== null }, confirm, fail);
          if (!result) return;
          closeDialog();
          if (!result.site || !result.site.id) return load();
          go('client', result.site.id, '홈페이지를 추가했습니다.');
          refreshAdvertisers();
        }, false, () => {
          confirm.closest('form').remove();
          entry.hidden = false;
          address.focus();
        });
        confirm.focus();
      });
      const validate = () => {
        feedback.hidden = true;
        terms.hidden = ours();
        save.disabled = !owner.value || !address.value.trim() || (!ours() && !consent.node.checked);
      };
      owner.addEventListener('change', validate);
      address.addEventListener('input', validate);
      consent.node.addEventListener('change', validate);
      validate();
    }
    function addressForm(c) {
      const address = input('text', 'example.co.kr', c.site);
      address.inputMode = 'url';
      const feedback = attr(span('', 'sa-danger'), { role: 'alert' });
      feedback.hidden = true;
      address.addEventListener('input', () => { feedback.hidden = true; });
      const save = form('저장', [el('strong', '', c.name), field('홈페이지 주소', address), feedback], async fail => {
        const site = checkAddress(address, feedback, c);
        if (!site) return;
        const result = await submitTo('address', { id: c.id, site }, save, fail);
        if (!result) return;
        mismatched.delete(c.id);
        finish('주소를 고쳤습니다.');
      });
    }
    function findAnswer(c, day, ai, q) {
      return c.logs.find(l => l.date === day && l.ai === ai && l.q === q);
    }
    const sameAnswer = (a, b) => !a || !b ? !a && !b : a.name === b.name && a.cite === b.cite && a.url === b.url;
    function answerFields(q, log, index, changed = () => {}) {
      // null is unasked. Zero is an observation and must never be inferred from an untouched row.
      let name = log?.name ?? null;
      const cite = check('출처로 쓰임', !!log?.cite);
      cite.node.setAttribute('aria-label', '출처로 쓰임');
      const url = input('text', '', log?.url || '');
      Object.assign(url, { required: false, inputMode: 'url' });
      const address = field('출처 주소', url);
      address.hidden = !cite.node.checked;
      const choices = attr(box('sa-outcomes'), { role: 'radiogroup', 'aria-label': q });
      const radios = new Map();
      const read = () => name === null ? null : { q, name, cite: Number(cite.node.checked), url: cite.node.checked ? url.value.trim() : '' };
      function choose(value) {
        name = value;
        radios.get(name).checked = true;
        if (name === null) {
          cite.node.checked = false;
          address.hidden = true;
        }
        changed(read());
      }
      for (const [value, text] of [[null, '안 물음'], [0, '안 나옴'], [1, '이름 나옴']]) {
        if (index === undefined && value === null) continue; // Single-record deletion has its own confirmation.
        const radio = el('input');
        Object.assign(radio, { type: 'radio', name: 'sa-result-' + (index ?? 'edit'), value: String(value), checked: value === name });
        radio.setAttribute('aria-label', text);
        radio.addEventListener('change', () => { if (radio.checked) choose(value); });
        radios.set(value, radio);
        choices.append(group('label', '', radio, span(text)));
      }
      cite.node.addEventListener('change', () => {
        address.hidden = !cite.node.checked;
        if (name === null && cite.node.checked) choose(0);
        else changed(read());
      });
      url.addEventListener('input', () => changed(read()));
      const content = attr(box('sa-answer-edit', el('strong', '', q), choices, cite.label, address), { role: 'group', 'aria-label': q });
      return { content, read, ask: () => { if (name === null) choose(0); } };
    }
    function logForm(c, draft = { day: today, ai: ais[0], changes: new Map() }) {
      if (!c.questions.length) return openDialog('questions', c);
      const day = input('date', '', draft.day);
      day.max = today;
      day.min = dayBefore(today, 365);
      const rows = box('sa-batch');
      const labels = attr(box('sa-batch-head', span('질문'), span('안 물음'), span('안 나옴'), span('이름 나옴'), span('출처')),
        { 'aria-hidden': true });
      const feedback = attr(span('', 'sa-log-feedback'), { role: 'status', 'aria-live': 'polite', 'aria-atomic': true });
      const tabs = switcher(ais.map(ai => [ai, ai]), draft.ai, show, 'sa-segment sa-log-tabs');
      const edit = button('질문 고치기', () => openDialog('questions', c, { draft }));
      const all = button(c.questions.length + '개 모두 물어봄', () => fields.forEach(f => f.ask()), secondary, 'check');
      const next = button('저장하고 다음 AI', () => storeBatch(true), primary);
      const save = form('저장', [box('sa-log-controls', field('날짜', day), edit), tabs,
        box('sa-batch-tools', box('sa-batch-note', feedback), all), box('sa-log-grid', labels, rows)], () => storeBatch(false));
      save.parentElement.append(next);
      hasUnsaved = () => draft.changes.size > 0;
      let fields = [];
      function report(text, error = false) {
        feedback.textContent = text;
        feedback.classList.toggle('sa-danger', error);
        if (error) feedback.scrollIntoView({ block: 'nearest' });
      }
      function markTabs() {
        [...tabs.children].forEach((b, i) => {
          const dirty = draft.changes.has(ais[i]);
          b.classList.toggle('sa-dirty', dirty);
          b.setAttribute('aria-label', ais[i] + (dirty ? ' · 작성 중' : ''));
          b.setAttribute('aria-pressed', draft.ai === ais[i]);
        });
        all.disabled = fields.every(f => f.read() !== null);
      }
      // Only differences go into the draft. An explicit null removes an existing observation.
      function remember(ai, q, value) {
        const pending = draft.changes.get(ai) || new Map();
        if (sameAnswer(value, findAnswer(c, draft.day, ai, q))) pending.delete(q);
        else pending.set(q, value);
        if (pending.size) draft.changes.set(ai, pending);
        else draft.changes.delete(ai);
        report('');
        markTabs();
      }
      function show(ai) {
        draft.ai = ai;
        const pending = draft.changes.get(ai);
        fields = c.questions.map((q, i) => {
          const value = pending?.has(q) ? pending.get(q) : findAnswer(c, draft.day, ai, q);
          return answerFields(q, value, i, answer => remember(ai, q, answer));
        });
        rows.replaceChildren(...fields.map(f => f.content));
        next.hidden = ai === ais.at(-1);
        save.className = (next.hidden ? primary : secondary) + ' sa-button';
        report('');
        markTabs();
      }
      async function storeBatch(advance) {
        if (discard.open || saving) return;
        if (!validDay()) return day.reportValidity();
        if (day.value !== draft.day) return settleDate();
        const entries = [], removed = [], saved = [], erased = [], sent = [];
        for (const ai of advance ? [draft.ai] : ais) {
          const pending = draft.changes.get(ai);
          if (!pending) continue;
          const kept = [...pending].filter(([, value]) => value), cut = pending.size - kept.length;
          for (const [q, value] of pending) {
            if (value) entries.push({ ai, q, name: value.name, cite: value.cite, url: value.url });
            else removed.push({ ai, q });
          }
          if (kept.length) saved.push(ai + ' ' + kept.length + '개');
          if (cut) erased.push(ai + ' ' + cut + '개');
          sent.push(ai);
        }
        const messages = [];
        if (saved.length) messages.push(short(draft.day) + ' ' + saved.join(', ') + '를 저장했습니다.');
        if (erased.length) messages.push(short(draft.day) + ' ' + erased.join(', ') + '를 지웠습니다.');
        if (!messages.length) {
          if (!fields.some(f => f.read())) return report('물어본 질문을 골라 주세요', true);
          messages.push('이미 저장된 기록입니다.');
        } else {
          const origin = opened;
          const result = await post('logs-save', { id: c.id, date: draft.day, entries, removed }, [save, next, all]);
          if (!result) return;
          if (origin !== opened) {
            if (result.ok) behind();
            return toast(result.ok ? messages.join(' ') : result.message);
          }
          if (!result.ok) return report(result.message, true);
          for (const ai of sent) draft.changes.delete(ai);
        }
        const message = messages.join(' ');
        const following = ais[ais.indexOf(draft.ai) + 1];
        if (!advance || !following) return finish(message, 'sa-logs');
        behind();
        show(following);
        report(message);
        dialog.scrollTop = 0;
        tabs.querySelector('[aria-pressed=true]')?.focus({ preventScroll: true });
      }
      // 숫자로 치는 중에는 날짜 칸을 다시 쓰지 않는다(다시 쓰면 1222 가 다른 날이 된다).
      // 적던 것이 있으면 다 치고 칸을 벗어난 뒤에 묻고, 달력으로 고르면 바로 묻는다.
      // 치는 도중의 날짜(12월 3 → 30)로 멈추지 않게, 잘못된 날짜면 치기 전 날짜(settled)로 돌린다.
      let typing = false, settled = draft.day;
      const validDay = () => day.validity.valid;
      function loadDate() {
        const value = day.value;
        if (draft.day === value || !validDay()) return;
        if (!draft.changes.size) {
          draft.day = value;
          if (!typing) settled = value;
          show(draft.ai);
          return;
        }
        if (typing) return;
        day.value = draft.day;
        confirmDiscard(() => {
          draft.changes.clear();
          day.value = draft.day = settled = value;
          show(draft.ai);
        });
      }
      function settleDate() {
        typing = false;
        if (validDay()) {
          loadDate();
          if (draft.day === day.value) settled = draft.day;
          return;
        }
        day.value = settled;
        if (draft.day !== settled) { draft.day = settled; show(draft.ai); }
        // 저장 버튼을 누르며 날짜 칸을 벗어나도 복원된 날짜로 바로 저장하지 않는다.
        const message = settled + '로 되돌렸습니다. ' + day.min + '부터 오늘까지의 날짜를 확인해 주세요.';
        day.setCustomValidity(message);
        report(message, true);
      }
      day.addEventListener('keydown', e => { if (/^\d$|^Arrow|^Backspace$|^Delete$/.test(e.key)) typing = true; });
      day.addEventListener('pointerdown', () => { typing = false; });
      day.addEventListener('focus', () => day.setCustomValidity(''));
      day.addEventListener('input', () => { day.setCustomValidity(''); loadDate(); });
      day.addEventListener('change', loadDate);
      day.addEventListener('blur', settleDate);
      show(draft.ai);
    }
    function trackEdits(inputs) {
      const read = node => node.type === 'checkbox' ? node.checked : node.value;
      const initial = inputs.map(read);
      return () => inputs.some((node, i) => read(node) !== initial[i]);
    }
    function questionInputs(c) {
      return Array.from({ length: 5 }, (_, i) => {
        const text = input('text', '질문 ' + (i + 1), c.questions[i] || '');
        text.required = false;
        text.maxLength = 80;
        text.setAttribute('aria-label', '질문 ' + (i + 1));
        return text;
      });
    }
    function questionField(text, i, changed, inline = false) {
      const remove = () => { text.value = ''; changed(text); text.focus(); };
      const clear = inline ? button('', remove, 'sa-icon-button', 'close') : button('빼기', remove);
      clear.setAttribute('aria-label', '질문 ' + (i + 1) + ' 빼기');
      text.addEventListener('input', () => changed(text));
      return box('sa-question-field', text, clear);
    }
    function setupForm(c) {
      const messages = new Map();
      function withMessage(control, row) {
        const notice = attr(span('', 'sa-setup-message'), {
          id: 'sa-setup-message-' + messages.size, role: 'status', 'aria-atomic': true
        });
        messages.set(control, notice);
        return box('sa-setup-entry', row, notice);
      }
      const names = input('text', '', aiNames(c).join(', '));
      const hint = attr(note('다른 이름은 쉼표로'), { id: 'sa-names-hint' });
      names.setAttribute('aria-describedby', hint.id);
      const nameField = box('sa-field', withMessage(names, field('찾는 이름', names)), hint);
      const industry = attr(input('text', '업종 (예: 강남 치과)'), { 'aria-label': '업종' });
      names.required = industry.required = false;
      const fillButton = button('예시 채우기', fill);
      const examples = box('sa-ai-examples', withMessage(industry, industry), fillButton);
      const inputs = questionInputs(c);
      industry.autofocus = !inputs.some(text => text.value.trim());
      const endings = ['추천해줘', '잘하는 곳 알려줘', '어디가 좋아?', '비교해서 골라줘', '믿을 만한 곳 알려줘'];
      industry.maxLength = inputs[0].maxLength - 1 - Math.max(...endings.map(text => text.length));
      const fields = inputs.map((text, i) => questionField(text, i, update, true));
      const help = span('업체 이름 없이, 추천받는 질문으로', 'sa-setup-help');
      let problem = null;
      const saved = [...c.questions];
      hasUnsaved = trackEdits([names, industry, ...inputs]);

      function update(changed) {
        const values = inputs.map(text => text.value.trim());
        const ready = values.some(Boolean);
        fillButton.className = (ready ? secondary : primary) + ' sa-button';
        examples.hidden = values.every(Boolean);
        if (problem && (changed === problem.target || (problem.target === industry && inputs.includes(changed)))) problem = null;
        save.disabled = !ready || !!problem || save.hasAttribute('aria-busy');
        let firstChanged;
        fields.forEach((field, i) => {
          field.lastElementChild.hidden = !values[i];
          // 빈칸에 추가하거나 기존 질문을 빼기만 한 경우에는 다시 세지 않는다.
          const reset = c.auto?.state === 'on' && saved[i] && values[i] && values[i] !== saved[i];
          inputs[i].classList.toggle('sa-changed', !!reset);
          if (reset && !firstChanged) firstChanged = inputs[i];
        });
        for (const [control, notice] of messages) {
          const invalid = problem?.target === control;
          const message = invalid ? problem.message : control === firstChanged ? '바꾼 질문은 처음부터 다시 셉니다.' : '';
          if (notice.textContent === message) continue;
          if (invalid) control.setAttribute('aria-invalid', 'true');
          else control.removeAttribute('aria-invalid');
          if (message) control.setAttribute('aria-describedby', notice.id);
          else if (control === names) control.setAttribute('aria-describedby', hint.id);
          else control.removeAttribute('aria-describedby');
          notice.classList.toggle('sa-danger', invalid);
          notice.textContent = message;
        }
      }
      function reject(message, target) {
        problem = { message, target };
        update();
        target.focus();
      }
      function fill() {
        const topic = industry.value.trim();
        if (!topic) return reject('업종을 적어 주세요', industry);
        const first = inputs.find(text => !text.value.trim());
        inputs.forEach((text, i) => {
          if (!text.value.trim()) text.value = topic + ' ' + endings[i];
        });
        update(first);
        first?.focus();
      }
      names.addEventListener('input', () => update(names));
      industry.addEventListener('input', () => update(industry));
      industry.addEventListener('keydown', event => {
        if (event.key !== 'Enter' || event.isComposing) return;
        event.preventDefault();
        fill();
      });
      const questions = box('sa-field', box('sa-setup-heading', el('strong', '', '질문 1~5개'), help), examples,
        ...fields.map((field, i) => withMessage(inputs[i], field)));
      const save = form('저장', [nameField, questions], async fail => {
        const origin = opened;
        // 서버가 돌려주는 번호는 빈칸을 뺀 배열의 위치다.
        const sent = inputs.filter(text => text.value.trim());
        const payload = {
          id: c.id,
          names: names.value.split(',').map(name => name.trim()).filter(Boolean),
          questions: sent.map(text => text.value.trim())
        };
        if (payload.names.length > 5) return reject('최대 5개', names);
        const result = await post('auto-setup', payload, save);
        if (!result) return;
        if (result.ok) return settle(origin, '', saved.length ? 'sa-ai-edit' : 'sa-ai-start');
        if (origin !== opened) return toast(result.message);
        const target = result.field === 'names' ? names :
          Number.isInteger(result.field) ? (sent.length ? sent : inputs)[result.field] : null;
        if (target) reject(result.message, target);
        else {
          update();
          fail(result.message);
        }
      });
      update();
    }
    function questionsForm(c, { draft } = {}) {
      const inputs = questionInputs(c);
      const edited = trackEdits(inputs);
      hasUnsaved = () => edited() || !!draft?.changes.size;
      function cancelQuestions() {
        if (!draft) return requestClose();
        const back = () => openDialog('log', c, draft);
        if (edited()) confirmDiscard(back);
        else back();
      }
      const reset = () => { for (const item of inputs) item.setCustomValidity(''); };
      const fields = inputs.map((text, i) => questionField(text, i, reset));
      const save = form('저장', [note('최대 5개 · 질문을 빼도 지난 기록은 남습니다.'), ...fields], fail => {
        const questions = new Set();
        for (const text of inputs) {
          const q = text.value.trim();
          if (!q) continue;
          if (questions.has(q)) {
            text.setCustomValidity('같은 질문은 한 번만 넣어 주세요.');
            return text.reportValidity();
          }
          questions.add(q);
        }
        if (!questions.size && !c.questions.length) {
          inputs[0].setCustomValidity('먼저 질문을 넣어 주세요.');
          return inputs[0].reportValidity();
        }
        async function applyQuestions() {
          const result = await submitTo('questions-save', { id: c.id, questions: [...questions] }, save, fail);
          if (!result) return;
          if (!questions.size) return finish('질문을 뺐습니다. 지난 기록은 남아 있습니다.', 'sa-logs');
          if (draft) {
            for (const [ai, pending] of draft.changes) {
              for (const q of pending.keys()) if (!questions.has(q)) pending.delete(q);
              if (!pending.size) draft.changes.delete(ai);
            }
          }
          behind();
          openDialog('log', c, draft);
        }
        const losesDraft = draft && [...draft.changes.values()].some(pending => [...pending.keys()].some(q => !questions.has(q)));
        if (losesDraft) confirmDiscard(applyQuestions);
        else applyQuestions();
      }, false, cancelQuestions);
    }
    function editLogForm(c, log) {
      const fields = answerFields(log.q, log);
      const at = { date: log.date, ai: log.ai, q: log.q }, logId = log.id;
      hasUnsaved = () => !sameAnswer(fields.read(), log);
      const facts = note(date(log.date) + ' · ' + log.ai);
      const save = form('저장', [facts, fields.content], async fail => {
        const value = fields.read();
        const entry = { ai: at.ai, q: at.q, name: value.name, cite: value.cite, url: value.url };
        const result = await submitTo('logs-save', { id: c.id, date: at.date, entries: [entry], removed: [] }, save, fail);
        if (!result) return;
        finish('기록을 고쳤습니다.', 'sa-logs', at);
      });
      const erase = button('지우기', () => {
        const original = save.closest('form');
        original.hidden = true;
        const confirm = form('지우기', [note(facts.textContent), el('strong', '', log.q), note('이 질문의 이날 기록만 지울까요?')], async fail => {
          const result = await (logId ? submitTo('log-delete', { id: c.id, logId }, confirm, fail) :
            submitTo('logs-save', { id: c.id, date: at.date, entries: [], removed: [{ ai: at.ai, q: at.q }] }, confirm, fail));
          if (!result) return;
          const remaining = c.logs.filter(l => l.ai === at.ai);
          finish('기록을 지웠습니다.', 'sa-logs', remaining.find(l => l.q === at.q) || remaining[0]);
        }, true, () => {
          confirm.closest('form').remove();
          original.hidden = false;
          erase.focus();
        });
        confirm.parentElement.firstElementChild.focus();
      }, 'sa-danger', 'trash');
      save.parentElement.prepend(erase);
    }
    function workForm(c, w) {
      const day = input('date', '', w?.d || today);
      const task = input('text', '작업 내용', w?.t || '');
      task.maxLength = 60;
      const url = input('text', 'example.co.kr/care', w?.url || '');
      Object.assign(url, { required: false, inputMode: 'url' });
      const feedback = attr(span('', 'sa-danger'), { role: 'alert' });
      feedback.hidden = true;
      url.addEventListener('input', () => { feedback.hidden = true; });
      const done = check('끝낸 일');
      // 고칠 때는 지금 상태 그대로, 추가할 때만 켜 둔다. 사람이 바꾼 값은 날짜를 바꿔도 지킨다.
      let finished = w ? w.done : true;
      const syncDone = () => {
        done.node.disabled = !day.value || day.value > today;
        done.node.checked = !done.node.disabled && finished;
      };
      done.node.addEventListener('change', () => { finished = done.node.checked; });
      day.addEventListener('input', syncDone);
      day.addEventListener('change', syncDone);
      syncDone();
      // 1단계에는 '광고주에게 보이기' 체크가 없다. 값은 저장하되 새 작업은 보이는 쪽(true)이 기본이다.
      const pub = check('광고주에게 보이기', publicOn() ? w?.pub : w ? w.pub !== false : true);
      hasUnsaved = trackEdits([day, task, url, done.node, pub.node]);
      task.addEventListener('input', () => task.setCustomValidity(''));
      const save = form('저장', [field('날짜', day), field('작업 내용', task), field('확인 주소(선택)', url), feedback,
        box('sa-work-options', done.label, publicOn() && pub.label)], async fail => {
        if (!task.value.trim()) {
          task.setCustomValidity('작업 내용을 입력해 주세요.');
          task.reportValidity();
          return;
        }
        const values = { d: day.value, t: task.value.trim(), url: url.value.trim(), pub: pub.node.checked, done: day.value <= today && done.node.checked };
        if (values.url && !workHref(c, values.url)) {
          feedback.textContent = '홈페이지 주소를 확인해 주세요.';
          feedback.hidden = false;
          url.focus();
          return;
        }
        // 예정일 전에 완료했던 작업을 되돌리면 원래 일정을 살린다. 직접 바꾼 날짜가 우선이다.
        if (w && !values.done && w.scheduled && w.d === day.value) values.d = w.scheduled;
        const result = await submitTo('work-save', { id: c.id, work: w ? Object.assign({ id: w.id }, values) : values }, save, fail);
        if (!result) return;
        finish((w ? '작업을 고쳤습니다.' : '작업을 추가했습니다.') + graphNotice(values, c), 'sa-works');
      });
      if (w) save.parentElement.prepend(button('지우기', () => openDialog('delete-work', c, w), 'sa-danger', 'trash'));
    }
    function moreMenu(c) {
      const option = (text, action, key) => button(text, action, 'sa-menu-item', key);
      const state = connectionState(c);
      dialog.append(option('연결 상태', () => openDialog('connect', c), 'link'));
      // 주소는 한 번도 연결한 적 없는 곳만 고친다(연결했던 곳은 쌓인 숫자가 옛 주소의 것이다).
      if (state === 'perm' && !c.googleSite && !numbers(c)) dialog.append(option('주소 고치기', () => openDialog('address', c), 'site'));
      if (!unlinked(c) && !c.paused && state !== 'error') dialog.append(option('다시 수집', e => refresh(c, e.currentTarget), 'refresh'));
      if (publicOn() && numbers(c)) {
        const share = option(c.open ? '광고주에게 숨기기' : '광고주에게 보이기', async e => {
          if (!c.open) return openDialog('publish', c);
          const result = await post('hide', { id: c.id }, e.currentTarget);
          if (!result) return;
          if (!result.ok) return toast(result.message);
          finish('광고주에게 숨겼습니다.');
        }, 'eye');
        share.append(span(visibility(c), 'sa-now'));
        dialog.append(share);
      }
      const erase = option('기록 지우기', () => openDialog('erase', c), 'trash');
      erase.classList.add('sa-danger');
      dialog.append(option('사용 방법', () => openDialog('help', c), 'help'),
        option(c.paused ? '다시 연결' : '연결 끊기', () => openDialog(c.paused ? 'connect' : 'stop', c), c.paused ? 'refresh' : 'unlink'), erase);
    }
    function publishForm(c) {
      const save = form('광고주에게 보이기', [identify(c.name, c.site), note('이 광고주에게 검색·AI 노출 화면을 공개할까요?')], async fail => {
        if (!numbers(c)) return;
        const result = await submitTo('publish', { id: c.id }, save, fail);
        if (!result) return;
        finish('광고주에게 공개했습니다.');
      });
    }
    function stopForm(c) {
      const hide = check('광고주 화면도 숨기기', true);
      const save = form('연결 끊기', [el('strong', '', c.name), note('수집만 멈추고 기록은 남습니다'), publicOn() && hide.label,
        note('계약이 끝나 자료를 지우려면 [기록 지우기]를 쓰세요')], async fail => {
        const result = await submitTo('pause', { id: c.id }, save, fail);
        if (!result) return;
        if (publicOn() && hide.node.checked && c.open) await post('hide', { id: c.id }, save);
        finish('수집을 멈췄습니다. 기록은 남아 있습니다.');
      }, true);
    }
    function instructions(c) {
      const why = c.sum.aiWhy || '';
      const aiInfo = c.sum.aiNone ? why + '.' : why ? (c.cur.some(d => d.pre) ? '' : '11월 9~11일 과소 집계로 ') + why + ' 보여줍니다.' : '';
      const manualOnly = c.auto ? [] : ['챗GPT·퍼플렉시티 · 자동으로 묻는 것은 유료라 하지 않음',
        '제미나이 · 구글 약관의 분석 제한', '네이버 AI 브리핑 · 공식 연결 못 찾음'];
      const steps = [
        [searchName, '구글 숫자는 2~3일 늦게 확정됩니다. 평균 순위는 작을수록 좋습니다. 노출이 30% 이상 줄면 ‘확인할 곳’에 올라옵니다.'],
        [overviewName, ('두 서비스의 합계는 구글 검색에 포함됩니다. 질문 내용은 구글이 제공하지 않습니다. ' + aiInfo).trim()],
        ['그래프 읽기', '노출과 클릭을 골라 볼 수 있습니다. 날짜를 누르면 값이 고정됩니다. 좌우 방향키로 날짜를 옮깁니다. 깃발은 작업한 날, 빗금은 수집하지 못한 날입니다. 구글 날짜는 미국 시간이라 작업한 날과 하루 다를 수 있습니다.'],
        [visitsName, 'AI 서비스의 답변에서 링크를 눌러 홈페이지로 들어온 횟수 · 준비 중'],
        [recordsName, '새 대화에서 문장 그대로 묻습니다. 공개된 정보로만 질문하세요. 이름과 출처는 따로 기록하며 안 물은 질문은 횟수에서 뺍니다.', ...manualOnly],
        ['작업 기록', (publicOn() ? '광고주에게 보이기를 체크한 작업만 공유합니다. ' : '') + '끝낸 일로 저장하거나 완료하기를 누르면 한 일에 표시됩니다.']
      ];
      if (c.auto) steps.unshift([aiName, '정해 둔 질문에 받은 답에서 업체 이름과 홈페이지 출처를 따로 셉니다. 질문을 누르면 최근 답과 출처 주소가 열립니다.']);
      dialog.append(box('sa-help', ...steps.map(([t, ...lines]) => box('', el('strong', '', t), ...lines.map(note)))),
        box('sa-footer', button('닫기', closeDialog, primary)));
    }
    function connection(c) {
      const state = connectionState(c);
      // 서치콘솔 줄 바로 아래에 어디까지 받았는지와 오류를 둔다.
      const search = box('sa-dialog-site', span('서치콘솔'), badge(c));
      // 주소가 사라져 멈춘 곳(받은 숫자 없음)도 오류 내용은 보인다. 권한 대기·주소 다름은 아래 안내가 대신 말한다.
      if (!c.paused && (numbers(c) || !unlinked(c) || state === 'error')) {
        const until = numbers(c) && date(lastOf(c)) + '까지 수집';
        const line = [c.kind, until || c.sum.why].filter(Boolean).join(' · ');
        if (line) search.append(note(line));
        if (c.err) search.append(note(c.err));
      }
      dialog.append(box('sa-dialog-site', el('strong', '', c.name), span(c.site, 'sa-address')), search);
      if (c.paused) {
        const save = form('다시 연결', [note('남아 있는 기록에서 수집을 다시 시작합니다.')], async fail => {
          const result = await submitTo('resume', { id: c.id }, save, fail);
          if (!result) return;
          finish('다시 연결했습니다. 빠진 날은 다시 채웁니다.' + (publicOn() && !c.open ? ' 광고주 화면은 숨김입니다.' : ''));
        });
        return;
      }
      const actions = box('sa-footer', button('닫기', closeDialog, secondary));
      if (state === 'perm') {
        const mail = agencyAccount();
        const message = c.site + '의 검색 성과를 확인하려고 합니다. 구글 서치콘솔에서 설정 → 사용자 및 권한을 열고 ' + mail + '을 ‘제한됨’ 권한으로 추가해 주세요.';
        dialog.append(el('strong', '', '연결 방법'), permissions());
        if (mail) dialog.append(box('sa-invitation', row(el('strong', '', '광고주 안내'), copyButton('안내 글 복사', message)), note(message)));
        actions.append(button('연결 확인', e => refresh(c, e.currentTarget), primary));
      } else if (state === 'mismatch') dialog.append(mismatch(c));
      if (!client && !unlinked(c)) actions.append(link('상세 보기', () => { closeDialog(); go('client', c.id); }, primary + ' sa-button'));
      dialog.append(actions);
    }
    function eraseForm(c) {
      const name = input('text', c.name);
      const save = form('기록 지우기', [el('strong', 'sa-danger', '되돌릴 수 없습니다'), note('연결 정보와 쌓인 기록을 지웁니다. 실제 홈페이지는 그대로입니다.'),
        field('광고주 이름을 그대로 입력하세요', name)], async fail => {
        if (name.value !== c.name) return;
        const id = c.id;
        const result = await submitTo('erase', { id, name: name.value }, save, fail);
        if (!result) return;
        sites = sites.filter(item => item.id !== id);
        mismatched.delete(id);
        closeDialog();
        go('list', '', '기록을 지웠습니다.');
        refreshAdvertisers();
      }, true);
      save.disabled = true;
      name.addEventListener('input', () => { save.disabled = name.value !== c.name; });
    }
    function matchForm(c) {
      const save = form('구글 주소로 바꾸기', [comparedAddresses(c)], async fail => {
        const result = await submitTo('match', { id: c.id }, save, fail, true);
        if (!result) return;
        mismatched.delete(c.id);
        finish(result.message || '');
      });
    }
    function deleteWorkForm(c, w) {
      const save = form('지우기', [el('strong', '', w.t), note('작업 기록에서 지울까요?')], async fail => {
        const result = await submitTo('work-delete', { id: c.id, workId: w.id }, save, fail);
        if (!result) return;
        finish('작업을 지웠습니다.', 'sa-works');
      }, true);
    }
    function positionMore() {
      const anchor = byId('sa-more');
      if (!dialog.open || !dialog.classList.contains('sa-menu') || !anchor) return;
      const a = anchor.getBoundingClientRect();
      dialog.style.left = Math.max(12, Math.min(a.right - dialog.offsetWidth, window.innerWidth - dialog.offsetWidth - 12)) + 'px';
      dialog.style.top = Math.max(12, Math.min(a.bottom + 6, window.innerHeight - dialog.offsetHeight - 12)) + 'px';
    }
    // 창이 열려 있는 동안 뒤 화면이 굴러가지 않게 한다. 닫히면 원래대로 돌린다.
    function syncLock() {
      const on = dialog.open || discard.open;
      if (on && scrollLock === null) {
        scrollLock = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
      } else if (!on && scrollLock !== null) {
        document.body.style.overflow = scrollLock;
        scrollLock = null;
      }
    }
    function openDialog(kind, c = client, context) {
      const names = { more: '더보기', log: recordsName, questions: '질문 고치기', 'edit-log': '직접 확인 기록 고치기',
        setup: c?.questions.length ? '질문 고치기' : '질문 정하기',
        work: context ? '작업 고치기' : '작업 추가', add: '홈페이지 추가', help: '사용 방법', publish: '광고주에게 보이기',
        connect: '연결 상태', match: '구글 주소로 바꾸기', address: '주소 고치기', stop: '연결 끊기', erase: '기록 지우기', 'delete-work': '작업 지우기' };
      if (phase !== 'ready' || !Object.hasOwn(names, kind) || (!c && kind !== 'add')) return;
      if (['delete-work', 'edit-log'].includes(kind) && !context) return;
      if (kind === 'publish' && (!publicOn() || !numbers(c) || c.open)) return;
      if (kind === 'address' && (connectionState(c) !== 'perm' || c.googleSite || numbers(c))) return;
      if (kind === 'match' && (connectionState(c) !== 'mismatch' || c.paused)) return;
      if (kind === 'log' && !c.questions.length) kind = 'questions';
      if (!dialog.open) lastFocus = document.activeElement;
      hasUnsaved = null;
      opened = {};
      shownUrl = location.href;
      dialog.className = kind === 'more' ? 'sa-menu' : 'sa-modal';
      if (['log', 'questions', 'edit-log', 'setup'].includes(kind)) dialog.classList.add('sa-' + kind);
      dialog.style.removeProperty('top');
      dialog.style.removeProperty('left');
      const name = title(names[kind]);
      name.id = 'sa-dialog-title';
      const close = attr(button('', requestClose, 'sa-icon-button', 'close'), { 'aria-label': '닫기' });
      dialog.replaceChildren(kind === 'more' ? name : head(name, close));
      const actions = { more: moreMenu, log: logForm, questions: questionsForm, setup: setupForm, 'edit-log': editLogForm, work: workForm,
        add: addForm, address: addressForm, help: instructions, connect: connection, erase: eraseForm, publish: publishForm, stop: stopForm,
        match: matchForm, 'delete-work': deleteWorkForm };
      actions[kind](c, context);
      if (!dialog.open) dialog.showModal();
      syncLock();
      dialog.scrollTop = 0;
      positionMore();
      (dialog.querySelector('[autofocus],.sa-log-tabs [aria-pressed=true]') || dialog.querySelector('input,select') || dialog.querySelector('button'))?.focus({ preventScroll: true });
    }
    // Use a second native dialog so that continuing leaves the form, scroll and focus intact.
    function confirmDiscard(proceed) {
      if (!hasUnsaved?.()) return proceed();
      if (discard.open) return;
      afterDiscard = proceed;
      discard.showModal();
      syncLock();
    }
    function keepEditing() {
      afterDiscard = null;
      discard.close();
      syncLock();
    }
    function requestClose() { confirmDiscard(closeDialog); }
    function shut() {
      hasUnsaved = null;
      opened = null;
      if (dialog.open) dialog.close();
      dialog.replaceChildren();
      syncLock();
    }
    function closeDialog() {
      shut();
      if (lastFocus?.isConnected) lastFocus.focus({ preventScroll: true });
    }
    // 창을 그대로 둔 채 뒤 화면만 새 자료로 다시 그린다.
    function behind() {
      const top = window.scrollY;
      // 펼쳐 둔 기록은 그대로 둔다. 기록·질문 창 뒤에서는 방금 적은 것이 보이게 펼친다.
      const unfolded = page.querySelector('.sa-record')?.open || ['sa-log', 'sa-questions'].some(name => dialog.classList.contains(name));
      paint();
      const record = unfolded && page.querySelector('.sa-record');
      if (record) record.open = true;
      window.scrollTo(0, top);
      if (!lastFocus?.isConnected) lastFocus = byId('sa-logs')?.querySelector('button') || page.querySelector('button,a');
    }
    function finish(message, anchor, log) {
      closeDialog();
      const top = window.scrollY;
      // 같은 홈페이지를 다시 그릴 때는 펼쳐 둔 기록을 접지 않는다(작업 완료·점검 제외 뒤에도 그대로).
      const shown = client && client.id, unfolded = Boolean(page.querySelector('.sa-record')?.open);
      render(true);
      window.scrollTo(0, top);
      const part = anchor && byId(anchor);
      const record = (anchor === 'sa-logs' || unfolded && client && client.id === shown) && page.querySelector('.sa-record');
      if (record) record.open = true;
      const mark = log && answerButtons.get(logKey(log));
      if (mark) {
        mark.closest('details').open = true;
        mark.focus({ preventScroll: true });
        mark.scrollIntoView({ block: 'nearest' });
      } else if (part) {
        (part.matches('button') ? part : part.querySelector('button'))?.focus({ preventScroll: true });
        part.scrollIntoView({ block: 'nearest' });
      }
      if (message) toast(message);
    }
    // 저장을 누른 창(또는 화면)이 그대로면 닫고 다시 그린다. 그사이 다른 창을 열었으면 그 창은 두고 뒤만 바꾼다.
    function settle(origin, message, anchor, log) {
      if (origin === opened) return finish(message, anchor, log);
      behind();
      if (message) toast(message);
    }

    // ───────── 화면 이동(주소는 그대로, history.state 만 쓴다)

    function stateView() {
      const kept = history.state && history.state[STATE_KEY];
      return kept && (kept.mode === 'client' || kept.mode === 'view') && typeof kept.id === 'string' ?
        { mode: kept.mode, id: kept.id, tab: kept.tab === 'google' ? 'google' : 'ai' } : { mode: 'list', id: '' };
    }
    function stamp(next) {
      const now = history.state;
      return Object.assign({}, now && typeof now === 'object' && !Array.isArray(now) ? now : null, { [STATE_KEY]: next });
    }
    function go(mode, id, message) {
      // 같은 광고주의 미리보기와 상세를 오갈 때만 탭을 이어 간다.
      const tab = id && id === view.id ? view.tab : 'ai';
      history.pushState(stamp({ mode, id: id || '', tab }), '');
      if (message) arrival = message;
      render();
    }
    function paint() {
      answerButtons.clear();
      page.replaceChildren();
      page.classList.toggle('sa-public', phase === 'ready' && view.mode === 'view');
      if (phase !== 'ready') waiting();
      else if (!client) list();
      else if (view.mode === 'view') publicPage(client);
      else detail(client);
      drawn = true;
    }
    function render(keep = false) {
      if (discard.open) keepEditing();
      shut();
      status.hidden = true;
      const target = stateView();
      client = phase === 'ready' && target.mode !== 'list' && sites.find(c => c.id === target.id) || null;
      view = client ? target : { mode: 'list', id: '' };
      if (!keep) { metric = 'imp'; ranking = 'queries'; filter = false; }
      paint();
      if (!keep && visible()) window.scrollTo(0, 0);
      if (arrival) {
        toast(arrival);
        arrival = '';
      }
    }
    function show() {
      if (destroyed) return;
      if (!root.isConnected) host.append(root);
      if (phase === 'idle' || phase === 'failed') return void load();
      if (phase === 'loading') return;
      const target = stateView();
      if (!drawn || target.mode !== view.mode || target.id !== view.id || target.tab !== view.tab) render();
    }
    // 적던 기록이 있으면 '뒤로'를 눌러도 닫기와 똑같이 먼저 묻는다.
    function onPop() {
      if (destroyed || phase !== 'ready') return;
      if (dialog.open && hasUnsaved?.()) {
        // 방금 떠난 화면을 한 칸 다시 쌓아 제자리로 돌아온 뒤 묻는다. 버리면 그때 한 칸 뒤로 간다.
        history.pushState(stamp(view), '', shownUrl);
        confirmDiscard(() => { closeDialog(); history.back(); });
        return;
      }
      if (selfHash && location.hash !== selfHash) return;
      render();
    }
    // 이 화면에 있으면서 옆 메뉴의 같은 항목을 다시 누르면 목록으로 간다.
    function onMenuClick(event) {
      for (const fold of page.querySelectorAll('.sa-ai-note[open]')) if (!fold.contains(event.target)) fold.open = false;
      if (destroyed || !selfHash || phase !== 'ready' || !plainClick(event)) return;
      const a = event.target.closest?.('a[href]');
      // 이 화면 안의 링크는 누르는 순간 다시 그려져 떨어져 나가기도 한다. 붙어 있는 바깥 링크만 본다.
      if (!a || !a.isConnected || root.contains(a) || a.hash !== selfHash || a.pathname !== location.pathname || !visible() || dialog.open) return;
      if (view.mode !== 'list') go('list');
    }
    function onResize() {
      positionMore();
      fitChartTasks(root.querySelector('.sa-chart'));
    }
    function onUnload(event) {
      if (!hasUnsaved?.()) return;
      event.preventDefault();
      event.returnValue = true;
    }
    // 다른 메뉴로 넘어가 이 화면이 가려지면 열린 창을 닫는다(가려진 창이 화면을 막지 않게).
    const watcher = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
      if (visible() || (!dialog.open && !discard.open)) return;
      if (discard.open) keepEditing();
      shut();
    }) : null;

    keepButton.addEventListener('click', keepEditing);
    dropButton.addEventListener('click', () => {
      const proceed = afterDiscard;
      keepEditing();
      proceed?.();
    });
    discard.addEventListener('cancel', e => { e.preventDefault(); keepEditing(); });
    dialog.addEventListener('cancel', e => { e.preventDefault(); requestClose(); });
    dialog.addEventListener('click', e => {
      if (e.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) requestClose();
    });
    window.addEventListener('popstate', onPop);
    window.addEventListener('resize', onResize);
    window.addEventListener('beforeunload', onUnload);
    document.addEventListener('click', onMenuClick);
    host.append(root);
    watcher?.observe(root);

    function destroy() {
      if (destroyed) return;
      destroyed = true;
      window.removeEventListener('popstate', onPop);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('beforeunload', onUnload);
      document.removeEventListener('click', onMenuClick);
      watcher?.disconnect();
      for (const id of timers) clearTimeout(id);
      timers.clear();
      if (discard.open) discard.close();
      if (dialog.open) dialog.close();
      syncLock();
      hasUnsaved = afterDiscard = lastFocus = client = null;
      sites = [];
      root.remove();
    }

    return { show, destroy };
  }

  window.MomentSiteVisibility = { mount: mount };
})();
