(() => {
  'use strict'
  const byId = id => document.getElementById('mo-' + id)
  const buttons = [...document.querySelectorAll('.mo-filters button')]
  const labels = new Map(buttons.map(b => [b.dataset.group, b.firstChild.textContent]))
  const groups = [...labels.keys()].slice(1)
  const list = byId('news-list')
  const head = list.querySelector('.mo-leads')
  const rows = byId('news-rows')
  const more = byId('news-more')
  const phone = window.matchMedia('(max-width:760px)')
  const status = byId('news-status')
  const updated = byId('updated')
  const reload = byId('reload')
  const clear = byId('word-clear')
  const grid = document.querySelector('.mo-news-grid')
  const media = new Map(Object.entries(JSON.parse(grid.dataset.media || '{}')))
  const tools = document.querySelector('.mo-news-tools')
  const quick = tools.querySelector('.mo-quick')
  const words = [
    '네이버','쿠팡','G마켓','11번가','카카오','구글','메타','인스타그램','유튜브','틱톡','챗GPT','AI',
    '스마트스토어','검색광고','광고','마케팅','브랜드','배송','물류','수수료','정산','멤버십','공정위',
    '개인정보','라이브커머스','숏폼','인플루언서','리뷰','셀러','판매자','입점','할인','해외직구','알리','테무'
  ]
  let selected = 'all'
  let word = ''
  let entries = []
  let shown = 0
  let days = []
  let state = 'loading'
  let lastLoad = 0
  let failed = false
  let articleClock = ''
  let resetLegend = () => {}

  function el(tag, cls, text) {
    const e = document.createElement(tag)
    if (cls) e.className = cls
    if (text != null) e.textContent = text
    return e
  }
  const kst = time => new Date(time + 9 * 3600000).toISOString()
  const short = day => day.slice(5, 10).replace('-', '.')
  const dayKey = time => kst(time).slice(0, 10)

  function titleWords(title) {
    const text = title.toLowerCase()
    return words.filter(term => {
      if (term === 'AI') return /(^|[^a-z])ai([^a-z]|$)/.test(text)
      if (term === '광고' && text.includes('검색광고')) return false
      return text.includes(term.toLowerCase())
    })
  }

  function readNews(data) {
    if (data.ok === false || !Array.isArray(data.articles)) throw new Error('기사 형식 확인')
    const timestamp = Date.parse(data.updatedAt)
    const stamp = Number.isFinite(timestamp) ? timestamp : Date.now()
    const nextDays = Array.from({ length:7 }, (_, i) => dayKey(stamp - (6 - i) * 86400000))
    const nextEntries = []
    for (const item of data.articles) {
      const time = Date.parse(item?.publishedAt)
      if (typeof item?.title !== 'string' || !item.title.trim() || !Number.isFinite(time) || !groups.includes(item.group)) continue
      const day = dayKey(time)
      if (!nextDays.includes(day)) continue
      let url
      try { url = new URL(item.link) } catch { continue }
      if (!['https:', 'http:'].includes(url.protocol)) continue
      nextEntries.push({ ...item, day, time, url, words:titleWords(item.title) })
    }
    if (data.articles.length && !nextEntries.length) throw new Error('유효한 기사 없음')
    const clock = Number.isFinite(timestamp)
      ? new Date(timestamp).toLocaleTimeString('ko-KR', { hour:'numeric', minute:'2-digit', hour12:true, timeZone:'Asia/Seoul' })
      : ''
    days = nextDays
    entries = nextEntries.sort((a,b) => b.time - a.time)
    articleClock = clock
    byId('dates').textContent = short(days[0]) + ' – ' + short(days[6])
    updated.textContent = '1시간마다 갱신' + (clock ? ' · ' + clock + ' 기준' : '')
  }

  function label(key) {
    return el('span', 'mo-section-label mo-color-' + key, labels.get(key))
  }

  function mediaName(item) {
    const source = (typeof item.source === 'string' && item.source.trim()) || item.url.hostname
    // biz.chosun.com처럼 별도 이름이 있는 매체부터 찾고, 앞말을 하나씩 뗀다.
    let host = source.toLowerCase()
    while (host.includes('.')) {
      if (media.has(host)) return media.get(host)
      host = host.slice(host.indexOf('.') + 1)
    }
    return source
  }

  function story(item, lead) {
    const a = el('a', lead ? 'mo-story mo-lead' : 'mo-story')
    a.href = item.url.href
    a.target = '_blank'
    a.rel = 'noopener noreferrer'
    a.title = item.title
    const when = el('time', '', lead ? short(item.day) : kst(item.time).slice(11, 16))
    when.dateTime = item.publishedAt
    const meta = el('span', 'mo-byline')
    const source = el('span','mo-source', mediaName(item))
    source.title = source.textContent
    meta.append(source, when)
    const title = el('span', 'mo-story-title')
    // 말줄임표와 인용문 사이에 공백이 없어도 좁은 화면에서 자연스럽게 줄을 바꾼다.
    if (lead && item.title.includes('…')) {
      item.title.split('…').forEach((part, i) => {
        if (i) title.append('…', el('wbr'))
        title.append(part)
      })
    } else title.textContent = item.title
    a.append(title, meta, label(item.group), el('span', 'mo-sr', '새 창'))
    return a
  }

  // 받은 제목이 이미 '...'로 잘린 기사는 최신 6건 안에서 온전한 제목 뒤로 미룬다.
  const cut = item => /(?:\.{3}|…)$/.test(item.title)
  const wholeFirst = items => items.slice(0, 6).sort((a, b) => cut(a) - cut(b))
  function headlines(items) {
    if (selected !== 'all') return wholeFirst(items).slice(0, 1)
    const picks = wholeFirst(items.filter(item => item.group === 'marketing')).slice(0, 2)
    picks.push(...wholeFirst(items.filter(item => item.group !== 'marketing')).slice(0, 1))
    const rest = items.filter(item => !picks.includes(item))
    return [...picks, ...rest.slice(0, 3 - picks.length)]
  }

  function renderList(append = false) {
    const matches = word ? entries.filter(item => item.words.includes(word)) : entries
    const items = matches.filter(item => selected === 'all' || item.group === selected)
    clear.hidden = !word
    if (word) {
      clear.querySelector('span').textContent = "'" + word + "' " + items.length + '건'
      clear.setAttribute('aria-label', word + ' ' + items.length + '건, 필터 해제')
    }
    for (const b of tools.querySelectorAll('[data-word]')) {
      b.setAttribute('aria-pressed', String(word === b.dataset.word))
    }
    for (const b of buttons) {
      const group = b.dataset.group
      b.setAttribute('aria-pressed', String(group === selected))
      b.querySelector('span').textContent = state === 'ready'
        ? (group === 'all' ? matches : matches.filter(item => item.group === group)).length : '–'
    }
    if (!append) {
      shown = 0
      more.hidden = true
      head.hidden = true
      head.querySelectorAll('a').forEach(link => link.remove())
      rows.replaceChildren()
    }
    if (state === 'loading') return
    if (state === 'error' || !items.length) {
      const notice = byId('news-notice').content.cloneNode(true)
      const text = state === 'error' ? '기사를 불러오지 못했습니다'
        : word ? '이 분류에 ‘' + word + '’ 관련 기사가 없습니다' : '이 분류의 최근 7일 기사가 없습니다'
      notice.querySelector('p').textContent = text
      if (word) notice.querySelector('button').remove()
      else notice.querySelector('button').addEventListener('click', refresh)
      rows.append(notice)
      status.textContent = text
      return
    }
    const leads = headlines(items)
    if (!append) {
      for (const item of leads) head.append(story(item, true))
      head.hidden = false
      shown = leads.length
    }
    // 휴대폰은 머리 기사 아래 10건, 큰 화면은 머리 기사를 포함해 20건. 이후에는 20건씩 이어 붙인다.
    const count = append ? 20 : phone.matches ? 10 : 20 - leads.length
    const offset = shown - leads.length
    const batch = items.filter(item => !leads.includes(item)).slice(offset, offset + count)
    let firstNew
    for (const item of batch) {
      let section = rows.lastElementChild
      if (section?.dataset.day !== item.day) {
        section = el('section', 'mo-news-day')
        section.dataset.day = item.day
        const date = new Date(item.day).toLocaleDateString('ko-KR', { month:'long', day:'numeric', weekday:'short', timeZone:'Asia/Seoul' })
        section.append(el('h2','',date))
        rows.append(section)
      }
      const a = story(item, false)
      if (!firstNew) firstNew = a
      section.append(a)
    }
    shown += batch.length
    more.hidden = shown >= items.length
    more.textContent = more.hidden ? '' : '더 보기 · ' + (items.length - shown) + '건 남음'
    if (append) firstNew?.focus({ preventScroll:true })
    status.textContent = labels.get(selected) + (word ? ' ‘' + word + '’' : '') + ' 기사 ' + items.length + '건 중 ' + shown + '건 표시'
  }

  function arrangeQuickSearch() {
    if (phone.matches) head.after(quick)
    else tools.prepend(quick)
    if (state === 'ready' && shown <= 20) renderList()
  }
  arrangeQuickSearch()
  phone.addEventListener('change', arrangeQuickSearch)
  more.addEventListener('click', () => renderList(true))

  function renderGroup() {
    const articles = selected === 'all' ? entries : entries.filter(item => item.group === selected)
    renderWords(articles)
    renderList()
    renderFlow(articles)
  }

  function renderWords(articles) {
    const top = words.map(term => ({ term, count:articles.filter(item => item.words.includes(term)).length }))
      .filter(row => row.count >= 2)
      .sort((a,b) => b.count - a.count)
      .slice(0, 8)
    tools.querySelector('.mo-words')?.remove()
    if (word && !entries.some(item => item.words.includes(word))) word = ''
    if (!top.length || (selected === 'all' && top.length < 3)) return
    const card = el('section', 'mo-card mo-words')
    card.append(el('h2', '', '많이 나온 말'))
    for (const { term, count } of top) {
      const button = el('button', '')
      button.type = 'button'
      button.dataset.word = term
      button.setAttribute('aria-controls', list.id)
      const bar = el('progress', '')
      bar.setAttribute('aria-hidden','true')
      bar.max = top[0].count
      bar.value = count
      button.append(el('span', '', term), el('b', '', count + '건'), bar)
      button.addEventListener('click', () => {
        word = word === term ? '' : term
        renderList()
        const filter = buttons.find(b => b.dataset.group === selected)
        if (filter.getBoundingClientRect().top < 120) {
          const target = word ? clear : filter
          target.focus({ preventScroll:true })
          filter.scrollIntoView({ block:'start' })
        }
      })
      card.append(button)
    }
    tools.querySelector('.mo-flow').after(card)
  }

  function renderFlow(articles) {
    const chart = byId('days')
    const key = byId('flow-key')
    const total = byId('flow-total')
    chart.replaceChildren()
    key.replaceChildren()
    resetLegend = () => {}
    if (state !== 'ready') {
      total.textContent = '–'
      return
    }
    const activeGroups = selected === 'all' ? groups : [selected]
    const daily = days.map(day => articles.filter(item => item.day === day))
    const max = Math.max(1, ...daily.map(group => group.length))
    function legend(group, day) {
      total.textContent = (day ? short(day) + '  ·  ' : '') + group.length + '건'
      const rows = activeGroups.map(g => {
        const row = label(g)
        row.append(el('b', '', group.filter(item => item.group === g).length))
        return row
      })
      key.replaceChildren(...rows)
    }
    resetLegend = () => legend(articles)
    resetLegend()
    daily.forEach((items, index) => {
      const day = days[index]
      const col = el('div', 'mo-column')
      const slot = el('div', 'mo-bars')
      const graph = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
      graph.setAttribute('aria-hidden','true')
      graph.setAttribute('viewBox','0 0 24 84')
      graph.setAttribute('preserveAspectRatio','none')
      let y = 84
      const description = []
      for (const group of activeGroups) {
        const n = items.filter(item => item.group === group).length
        description.push(labels.get(group) + ' ' + n + '건')
        if (!n) continue
        const h = 84 * n / max
        y -= h
        const rect = document.createElementNS(graph.namespaceURI,'rect')
        for (const [key, val] of Object.entries({ x:0, y, width:24, height:Math.max(0.5,h - 1), class:'mo-color-' + group })) {
          rect.setAttribute(key, val)
        }
        graph.append(rect)
      }
      slot.append(graph)
      col.append(el('b','',items.length), slot, el('span','', short(day)))
      col.setAttribute('role','img')
      col.setAttribute('aria-label', short(day) + ' 기사 ' + items.length + '건, ' + description.join(', '))
      col.tabIndex = 0
      col.addEventListener('pointerenter', () => legend(items, day))
      col.addEventListener('focus', () => legend(items, day))
      col.addEventListener('blur', resetLegend)
      chart.append(col)
    })
  }

  async function requestNews(signal) {
    const response = await fetch('/api/public/open-news', { cache:'no-store', signal })
    if (!response.ok) throw new Error('기사 요청 실패')
    return response.json()
  }
  async function load() {
    if (list.hasAttribute('aria-busy')) return
    lastLoad = Date.now()
    list.setAttribute('aria-busy','true')
    status.textContent = '기사를 불러오는 중입니다'
    if (!entries.length) {
      state = 'loading'
      grid.classList.add('mo-news-loading')
      renderList()
    }
    const timer = window.setTimeout(() => {
      status.textContent = updated.textContent = '기사를 모으는 중입니다'
    }, 5000)
    const controller = new AbortController()
    let deadline
    const timeout = new Promise((_, reject) => {
      deadline = window.setTimeout(() => {
        controller.abort()
        reject(new Error('기사 요청 시간 초과'))
      }, 12000)
    })
    try {
      readNews(await Promise.race([requestNews(controller.signal), timeout]))
      state = 'ready'
      failed = false
    } catch {
      failed = true
      if (entries.length) {
        // 기존 목록과 막대를 다시 그리지 않아야 펼친 범위와 선택도 유지된다.
        status.textContent = updated.textContent = '새로 받지 못했습니다 · ' + (articleClock || '이전') + ' 기사'
        return
      }
      state = 'error'
      byId('dates').textContent = '최근 7일'
      updated.textContent = '1시간마다 갱신'
    } finally {
      window.clearTimeout(timer)
      window.clearTimeout(deadline)
      grid.classList.remove('mo-news-loading')
      list.removeAttribute('aria-busy')
    }
    renderGroup()
  }
  clear.addEventListener('click', () => {
    word = ''
    renderList()
    buttons.find(b => b.dataset.group === selected).focus({ preventScroll:true })
  })
  // 인라인 스타일 없이 같은 출처의 공개 화면 스타일시트에서 높이 규칙 한 개만 갱신한다.
  const sheet = document.querySelector('link[rel="stylesheet"][href^="/mi-open.css"]')?.sheet
  if (sheet && 'ResizeObserver' in window) {
    let ruleIndex
    new ResizeObserver(([entry]) => {
      if (ruleIndex != null) sheet.deleteRule(ruleIndex)
      ruleIndex = sheet.insertRule('.mo-news-tools { --mo-tools-height:' + entry.contentRect.height + 'px }', sheet.cssRules.length)
    }).observe(tools)
  }
  // 고정된 오른쪽 열은 스크롤로 꺼낼 수 없다. Tab으로 간 자리가 가려졌을 때만 고정을 풀어 보이게 한다.
  tools.addEventListener('focusin', ({ target }) => requestAnimationFrame(() => {
    if (document.activeElement !== target || !target.matches(':focus-visible')) return
    const { top, bottom } = target.getBoundingClientRect()
    const bar = document.querySelector('.mo-bar').getBoundingClientRect().bottom
    if (top >= bar && bottom <= window.innerHeight) return
    tools.classList.add('mo-tools-free')
    target.scrollIntoView({ block:'center' })
  }))
  tools.addEventListener('focusout', ({ relatedTarget }) => {
    if (!tools.contains(relatedTarget)) tools.classList.remove('mo-tools-free')
  })
  function refresh({ currentTarget }) {
    if (!window.matchMedia('(prefers-reduced-motion:reduce)').matches) {
      currentTarget.querySelector('svg').animate({ transform:['rotate(0deg)', 'rotate(360deg)'] }, 450)
    }
    if (list.hasAttribute('aria-busy')) return
    if (Date.now() - lastLoad < 10000) {
      const previous = updated.textContent
      const message = failed ? '잠시 뒤 다시 눌러 주세요' : '방금 확인했습니다'
      if (previous === message) return
      status.textContent = updated.textContent = message
      window.setTimeout(() => {
        if (updated.textContent === message) updated.textContent = previous
        if (status.textContent === message) status.textContent = ''
      }, 2000)
      return
    }
    if (currentTarget !== reload) reload.focus({ preventScroll:true })
    load()
  }
  reload.addEventListener('click', refresh)
  byId('days').addEventListener('pointerleave', () => resetLegend())
  function refreshWhenDue() {
    if (Date.now() - lastLoad >= 3600000 && !document.hidden && !grid.contains(document.activeElement)) load()
  }
  window.setInterval(refreshWhenDue, 60000)
  document.addEventListener('visibilitychange', refreshWhenDue)
  for (const b of buttons) b.addEventListener('click', () => {
    if (selected === b.dataset.group) return
    selected = b.dataset.group
    renderGroup()
  })

  function spark(slug, name, value, series, rank) {
    const host = byId('preview-' + slug)
    const label = el('div','')
    label.append(el('span','',name), el('strong','',value))
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('aria-hidden','true')
    svg.setAttribute('viewBox','0 0 130 54')
    svg.setAttribute('preserveAspectRatio','none')
    const max = Math.max(...series)
    const min = Math.min(...series)
    const points = series.map((v,i) => {
      const t = (v - min) / (max - min || 1)
      return (i * 126 / (series.length - 1) + 2) + ',' + (rank ? 6 + t * 42 : 45 - t * 39)
    })
    const line = document.createElementNS(svg.namespaceURI,'polyline')
    line.setAttribute('points', points.join(' '))
    if (!rank) {
      const area = document.createElementNS(svg.namespaceURI,'polygon')
      area.setAttribute('points', '2,53 ' + points.join(' ') + ' 128,53')
      svg.append(area)
    }
    const end = document.createElementNS(svg.namespaceURI,'circle')
    end.setAttribute('cx', '128')
    end.setAttribute('cy', points[points.length - 1].split(',')[1])
    end.setAttribute('r','3.2')
    svg.append(line, end)
    host.append(label,svg)
  }
  async function previews() {
    try {
      const response = await fetch('/mi-open-sample.json')
      if (!response.ok) return
      const { shopping, aiVisibility } = await response.json()
      const top = shopping[0]
      spark('shopping-rank', top.keyword, top.current + '위', top.ranks.slice().reverse(), true)
      spark('ai-visibility', '구글 검색 노출', aiVisibility.sum.cur.imp.toLocaleString('ko-KR') + '번', aiVisibility.cur.map(row => row.imp), false)
    } catch { /* 자료가 없을 때에도 두 화면으로 가는 링크는 유지한다. */ }
  }

  load()
  previews()
})()
