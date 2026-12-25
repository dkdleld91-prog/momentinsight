// 공용 뉴스판. DOM과 시계는 mount 단위로 분리한다.
(() => {
  'use strict'

  const labels = { all:'전체', marketing:'마케팅·광고', naver:'네이버', coupang:'쿠팡', openmarket:'11번가·G마켓' }
  const channels = ['naver', 'coupang', 'openmarket', 'marketing']
  const ai = /(?:^|[^a-z])ai(?:[^a-z]|$)/i
  const rules = [
    ['정책·규제', t => /공정위|과징금|제재|규제|법안|개정|소송|개인정보|약관/.test(t)],
    ['AI·검색', t => ai.test(t) || /챗GPT|검색|제미나이|에이전트/i.test(t)],
    ['배송·물류', (t,p) => p === '물류' || /배송|물류|풀필먼트|택배/.test(t)],
    ['수수료·정산', (t,p) => ['수수료','결제','수수료·결제'].includes(p) || /수수료|정산|결제/.test(t)],
    ['광고 상품·시장', (t,p) => p === '광고' || /광고|마케팅/.test(t)],
    ['판매 전략', (t,p) => ['커머스','시장','커머스·시장'].includes(p) || /셀러|판매자|입점|커머스/.test(t)]
  ]

  function available(articles, excluded) {
    const seen = new Set(excluded)
    return [...articles].sort((a,b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt))
      .filter(item => {
        if (seen.has(item.link)) return false
        seen.add(item.link)
        return true
      })
  }

  // ── 같은 소식 가리기 ──
  // 같은 일을 여러 매체가 쓴 기사와 연재물은 위쪽 카드·묶음에 하나만 싣고, 나머지는 지난 기사에 남긴다(버리지 않는다).
  const brands = /^(?:네이버|쿠팡|11번가|G마켓|지마켓|옥션|구글|카카오|메타|AI)$/i
  const plain = /^(?:광고|마케팅|커머스|이커머스|플랫폼|브랜드|온라인|디지털|서비스|시장|업계|전략|판매자|셀러|기업|소상공인|올해|내년|최대|확대|강화|시대|기반|단독|종합|뉴스|주목|본격|경쟁|변화|전망|도입|공개|발표)$/
  function tokens(title) {
    const found = title.replace(/\[[^\]]{0,3}\]/g,' ').match(/[가-힣]{2,}|[A-Za-z][A-Za-z0-9]+|\d+[가-힣]+/g) || []
    const cut = word => /^[가-힣]{4,}$/.test(word) ? word.replace(/(?:에서|으로|까지|부터|이|가|은|는|을|를|의|와|과|도|에|로)$/,'') : word
    return new Set(found.map(word => cut(word).toLowerCase()).filter(word => word.length > 1 && !brands.test(word) && !plain.test(word)))
  }
  function sameStory(a, b) {
    if (Math.abs(a.time - b.time) > 4 * 86400000) return false
    const [small, large] = a.words.size <= b.words.size ? [a.words,b.words] : [b.words,a.words]
    const shared = [...small].filter(word => large.has(word))
    if (shared.length >= 3) return true
    if (shared.length === 2) return small.size <= 6 || a.source === b.source
    // 같은 매체가 하루 안에 같은 이름(흔하지 않은 말)을 다시 썼으면 한 소식이다.
    return shared.length === 1 && a.source === b.source && Math.abs(a.time - b.time) < 86400000
  }
  function stories(list) {
    const kept = []
    const extra = []
    for (const item of list) {
      const mark = { item, source:item.source, time:Date.parse(item.publishedAt), words:tokens(item.title), size:1 }
      const twin = kept.find(other => sameStory(other,mark))
      if (twin) { twin.size++; twin.others.push(item) } else kept.push({ ...mark, others:[] })
    }
    // 소식을 대표하는 기사는 제목이 온전하고 홍보가 아닌 것. 없으면 가장 새 기사.
    for (const story of kept) {
      const best = [story.item,...story.others].find(item => !clipped(item) && !promo(item))
      if (!best || best === story.item) continue
      story.others = [story.item,...story.others.filter(item => item !== best)]
      story.item = best
      story.time = Date.parse(best.publishedAt)
    }
    return { kept, extra:kept.flatMap(story => story.others) }
  }

  const clipped = item => /(?:\.{3}|…)\s*$/.test(item.title)
  const promo = item => /제휴|협약|출시|선보|론칭|런칭|이벤트|할인|선정|수상/.test(item.title)
  // 머리 기사: 그 분류의 가장 새 기사부터 이틀 안에서, 홍보 기사가 아니고 제목이 온전하며 여러 매체가 다룬 것.
  function pickLead(kept) {
    if (!kept.length) return null
    const newest = Math.max(...kept.map(({ time }) => time))
    const recent = kept.filter(({ time }) => newest - time <= 2 * 86400000)
    const score = story => (promo(story.item) ? 0 : 4) + (clipped(story.item) ? 0 : 2) + (story.size > 1 ? 1 : 0)
    return recent.reduce((best, story) => score(story) > score(best) ? story : best).item
  }

  // 한 기사는 한 곳에만 둔다. 상한을 넘긴 기사는 최신순 그대로 지난 기사에 남긴다.
  function arrange(articles, excluded = []) {
    return partition(available(articles,excluded))
  }
  function partition(ordered) {
    const taken = new Set()
    const groups = {}
    for (const key of channels) {
      // 위 카드에는 최근 7일 기사만 쓴다(week === false 는 8~14일 전 — 지난 기사에만).
      const list = ordered.filter(item => item.group === key && item.week !== false)
      const { kept, extra } = stories(list)
      const lead = pickLead(kept)
      // 서로 다른 소식을 먼저, 자리가 남으면 같은 소식의 다른 기사로 채운다.
      const items = [...kept.map(story => story.item).filter(item => item !== lead), ...extra].slice(0, key === 'marketing' ? 6 : 4)
        .sort((a,b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt))
      groups[key] = { count:list.length, lead, items }
      if (lead) taken.add(lead)
      for (const item of items) taken.add(item)
    }
    const above = stories(ordered.filter(item => taken.has(item))).kept
    const topics = rules.map(([title]) => ({ title, items:[], kept:[] }))
    for (const item of ordered) {
      if (taken.has(item) || item.week === false) continue
      const index = rules.findIndex(([,matches]) => matches(item.title, item.topic))
      // 한 묶음은 네 건. 짝수라야 넓은 카드에서 두 줄로 나눠도 끝이 비지 않는다. 나머지는 지난 기사에 그대로 남는다.
      if (index < 0 || topics[index].items.length >= 4) continue
      const mark = { source:item.source, time:Date.parse(item.publishedAt), words:tokens(item.title) }
      if ([...above,...topics.flatMap(topic => topic.kept)].some(other => sameStory(other,mark))) continue
      topics[index].items.push(item)
      topics[index].kept.push(mark)
    }
    const visible = topics.filter(topic => topic.items.length >= 4).map(({ title,items }) => ({ title,items }))
    for (const topic of visible) for (const item of topic.items) taken.add(item)
    return { groups, topics:visible, past:ordered.filter(item => !taken.has(item)) }
  }

  // src/data/media.json과 동일한 이름표를 포함해 로그인 뒤에도 추가 요청이 필요 없다.
  const media = new Map(Object.entries(
    {
      "donga.com": "동아일보",
      "dailian.co.kr": "데일리안",
      "news1.kr": "뉴스1",
      "newspim.com": "뉴스핌",
      "businesspost.co.kr": "비즈니스포스트",
      "hankyung.com": "한국경제",
      "mk.co.kr": "매일경제",
      "sedaily.com": "서울경제",
      "edaily.co.kr": "이데일리",
      "mt.co.kr": "머니투데이",
      "fnnews.com": "파이낸셜뉴스",
      "etnews.com": "전자신문",
      "zdnet.co.kr": "지디넷코리아",
      "newsis.com": "뉴시스",
      "yna.co.kr": "연합뉴스",
      "chosun.com": "조선일보",
      "joongang.co.kr": "중앙일보",
      "khan.co.kr": "경향신문",
      "hani.co.kr": "한겨레",
      "seoul.co.kr": "서울신문",
      "segye.com": "세계일보",
      "kmib.co.kr": "국민일보",
      "munhwa.com": "문화일보",
      "hankookilbo.com": "한국일보",
      "asiae.co.kr": "아시아경제",
      "heraldcorp.com": "헤럴드경제",
      "ajunews.com": "아주경제",
      "inews24.com": "아이뉴스24",
      "ddaily.co.kr": "디지털데일리",
      "dt.co.kr": "디지털타임스",
      "bloter.net": "블로터",
      "platum.kr": "플래텀",
      "byline.network": "바이라인네트워크",
      "apparelnews.co.kr": "어패럴뉴스",
      "fashionbiz.co.kr": "패션비즈",
      "sisajournal-e.com": "시사저널e",
      "sisajournal.com": "시사저널",
      "newsway.co.kr": "뉴스웨이",
      "etoday.co.kr": "이투데이",
      "thebell.co.kr": "더벨",
      "mediatoday.co.kr": "미디어오늘",
      "nocutnews.co.kr": "노컷뉴스",
      "ytn.co.kr": "YTN",
      "kbs.co.kr": "KBS",
      "sbs.co.kr": "SBS",
      "imbc.com": "MBC",
      "jtbc.co.kr": "JTBC",
      "mbn.co.kr": "MBN",
      "wowtv.co.kr": "한국경제TV",
      "ohmynews.com": "오마이뉴스",
      "pressian.com": "프레시안",
      "ebn.co.kr": "EBN",
      "newstomato.com": "뉴스토마토",
      "viva100.com": "브릿지경제",
      "g-enews.com": "글로벌이코노믹",
      "asiatoday.co.kr": "아시아투데이",
      "metroseoul.co.kr": "메트로신문",
      "kukinews.com": "쿠키뉴스",
      "newdaily.co.kr": "뉴데일리",
      "madtimes.org": "매드타임스",
      "the-pr.co.kr": "더피알",
      "aitimes.com": "AI타임스",
      "venturesquare.net": "벤처스퀘어",
      "cstimes.com": "컨슈머타임스",
      "dnews.co.kr": "대한경제",
      "ekn.kr": "에너지경제",
      "kyeonggi.com": "경기일보",
      "kyeongin.com": "경인일보",
      "busan.com": "부산일보",
      "imaeil.com": "매일신문",
      "consumernews.co.kr": "소비자가 만드는 신문",
      "ceoscoredaily.com": "CEO스코어데일리",
      "biz.chosun.com": "조선비즈",
      "it.chosun.com": "IT조선",
      "news.kbs.co.kr": "KBS",
      "biz.sbs.co.kr": "SBS Biz",
      "economist.co.kr": "이코노미스트",
      "moneys.co.kr": "머니S",
      "bizwatch.co.kr": "비즈워치",
      "businesskorea.co.kr": "비즈니스코리아",
      "koreatimes.co.kr": "코리아타임스",
      "koreaherald.com": "코리아헤럴드",
      "finomy.com": "현대경제신문",
      "newsquest.co.kr": "뉴스퀘스트",
      "greened.kr": "녹색경제신문",
      "thelec.kr": "디일렉",
      "techm.kr": "테크M",
      "digitaltoday.co.kr": "디지털투데이",
      "itworld.co.kr": "ITWorld",
      "ciokorea.com": "CIO코리아",
      "shinailbo.co.kr": "신아일보",
      "kgnews.co.kr": "경기신문",
      "incheonilbo.com": "인천일보",
      "kwnews.co.kr": "강원일보",
      "daejonilbo.com": "대전일보",
      "jemin.com": "제민일보",
      "kado.net": "강원도민일보",
      "fntoday.co.kr": "파이낸스투데이",
      "it.donga.com": "IT동아",
      "swtvnews.com": "SWTV",
      "epnc.co.kr": "테크월드뉴스",
      "medipana.com": "메디파나뉴스",
      "bizwnews.com": "비즈월드뉴스",
      "ibabynews.com": "베이비뉴스",
      "banronbodo.com": "반론보도닷컴",
      "newsworks.co.kr": "뉴스웍스",
      "gukjenews.com": "국제뉴스",
      "ezyeconomy.com": "이지경제",
      "itdaily.kr": "아이티데일리",
      "datanews.co.kr": "데이터뉴스",
      "wikitree.co.kr": "위키트리",
      "dailypop.kr": "데일리팝",
      "job-post.co.kr": "잡포스트",
      "fntimes.com": "한국금융신문",
      "financialpost.co.kr": "파이낸셜포스트",
      "hanyangeconomy.com": "한양경제",
      "newscham.net": "참세상",
      "m-joongang.com": "월간중앙",
      "daily.hankooki.com": "데일리한국",
      "joongangenews.com": "중앙이코노미뉴스",
      "dealsite.co.kr": "딜사이트",
      "seoultimes.news": "서울타임즈뉴스",
      "newsinside.kr": "뉴스인사이드",
      "businessplus.kr": "비즈니스플러스",
      "m-i.kr": "매일일보",
      "newskr.kr": "센트럴경제",
      "thefirstmedia.net": "더퍼스트미디어"
    }
  ))
  function mediaName(item) {
    const source = (typeof item.source === 'string' && item.source.trim()) || item.url.hostname
    let host = source.toLowerCase()
    while (host.includes('.')) {
      if (media.has(host)) return media.get(host)
      host = host.slice(host.indexOf('.') + 1)
    }
    return source
  }

  const words = [
    '네이버','쿠팡','G마켓','11번가','카카오','구글','메타','인스타그램','유튜브','틱톡','챗GPT','AI',
    '스마트스토어','검색광고','광고','마케팅','브랜드','배송','물류','수수료','정산','멤버십','공정위',
    '개인정보','라이브커머스','숏폼','인플루언서','리뷰','셀러','판매자','입점','할인','해외직구','알리','테무'
  ]
  function titleWords(title) {
    const text = title.toLowerCase()
    return words.filter(term => {
      if (term === 'AI') return ai.test(text)
      if (term === '광고') return text.replaceAll('검색광고','').includes(term)
      return text.includes(term.toLowerCase())
    })
  }
  const kst = time => new Date(time + 9 * 3600000).toISOString()
  const dayKey = time => kst(time).slice(0,10)
  const short = day => day.slice(5,10).replace('-', '.')
  const clock = time => {
    const local = kst(time)
    const hour = Number(local.slice(11,13))
    return (hour < 12 ? '오전 ' : '오후 ') + (hour % 12 || 12) + '시 ' + Number(local.slice(14,16)) + '분'
  }

  function readNews(data) {
    if (data.ok === false || !Array.isArray(data.articles)) throw new Error('기사 형식 확인')
    const timestamp = Date.parse(data.updatedAt)
    // 날짜 칸은 답을 만든 때(asOf)로 센다. updatedAt 은 이전 기사가 섞이면 어제일 수 있어, 그것으로 세면 오늘 기사가 빠진다.
    const stamp = [Date.parse(data.asOf),timestamp].find(Number.isFinite) ?? Date.now()
    // 카드·흐름은 오늘까지 7일, 지난 기사는 받은 것(최대 14일) 전부.
    const days = Array.from({ length:7 }, (_, i) => dayKey(stamp - (6 - i) * 86400000))
    let archiveStart = dayKey(stamp - 13 * 86400000)
    const items = []
    let sound = 0 // 형식이 맞는 기사 수. 기간 밖이라 빠진 것은 오류가 아니다.
    for (const item of data.articles) {
      const time = Date.parse(item?.publishedAt)
      if (typeof item?.title !== 'string' || !item.title.trim() || !Number.isFinite(time) || !channels.includes(item.group)) continue
      let url
      try { url = new URL(item.link) } catch { continue }
      if (!['https:', 'http:'].includes(url.protocol)) continue
      sound += 1
      const day = dayKey(time)
      if (day > days[6] || day < archiveStart) continue
      items.push({ ...item, link:url.href, url, day, week:days.includes(day), words:titleWords(item.title) })
    }
    if (data.articles.length && !sound) throw new Error('유효한 기사 없음')
    // 너무 많아 오래된 쪽을 덜 받았으면(truncated) 실제로 받은 첫날부터라고 적는다.
    const cut = Boolean(data.truncated && items.length)
    if (cut) archiveStart = items.reduce((first,item) => item.day < first ? item.day : first,days[6])
    const span = short(archiveStart) + ' – ' + short(days[6])
    return { days, items, archiveStart, cut, span:cut ? span : '최근 14일 · ' + span, updated:Number.isFinite(timestamp) ? clock(timestamp) : '' }
  }

  function archiveRange(data, entries) {
    const oldest = entries.at(-1)
    if (!oldest) return ''
    // 지난주에 기사가 없는 날도 기준일을 포함한 14일에 들어간다.
    if (!oldest.week) return data.span
    const newest = entries[0].day
    return oldest.day === newest ? short(newest) : short(oldest.day) + ' – ' + short(newest)
  }

  function el(tag, cls, text) {
    const node = document.createElement(tag)
    if (cls) node.className = 'mnb-' + cls
    if (text != null) node.textContent = text
    return node
  }
  function svg(tag, attrs) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag)
    for (const [key,value] of Object.entries(attrs)) node.setAttribute(key,value)
    return node
  }
  const icons = {
    refresh:'M20 9a8.5 8.5 0 1 0 0 6M20 4v5h-5',
    close:'M6 6l12 12M18 6 6 18',
    arrow:'M4 12h16m-7-7 7 7-7 7',
    down:'m6 9 6 6 6-6'
  }
  function icon(name) {
    const node = svg('svg',{ class:'mnb-icon', viewBox:'0 0 24 24', 'aria-hidden':true })
    node.append(svg('path',{ d:icons[name] }))
    return node
  }
  function button(cls, label) {
    const node = el('button', cls, label)
    node.type = 'button'
    return node
  }
  function timeLabel(item) {
    const when = el('time','date', short(item.day))
    when.dateTime = item.publishedAt
    return when
  }
  function groupLabel(key) {
    return el('span','label mnb-' + key, labels[key])
  }
  function story(item, type = 'row', showTopic = false) {
    const link = el('a', 'story mnb-' + type)
    link.href = item.url.href
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
    link.title = item.title
    const title = el('span','title')
    if (/(?:…|\.{3})\S/.test(item.title)) {
      // 붙여 쓴 두 구절 사이에서도 한글 낱말을 보존하며 줄을 바꿀 수 있게 한다.
      const parts = item.title.split(/(…|\.{3})/)
      for (let i = 0; i < parts.length; i += 2) {
        if (i) title.append(el('wbr'))
        title.append(el('span','',parts[i] + (parts[i + 1] || '')))
      }
    } else title.textContent = item.title
    const source = el('span','source',mediaName(item))
    if (type === 'line') {
      source.title = source.textContent
      link.append(title, source, groupLabel(item.group))
    } else {
      const meta = el('span','meta')
      meta.append(source)
      if (type === 'lead') meta.append(timeLabel(item))
      else link.append(timeLabel(item))
      if (showTopic && typeof item.topic === 'string' && item.topic.trim()) meta.append(el('span','tag',item.topic))
      link.append(title,meta)
    }
    link.append(el('span','sr','새 창'))
    return link
  }

  function ghost(type) {
    const box = el('div','story mnb-' + type + ' mnb-ghost')
    box.append(el('i','title'),el('i','meta'))
    return box
  }
  function channelCard(key, group, archiveId) {
    const panel = el('section','panel mnb-channel mnb-' + key + (group ? '' : ' mnb-placeholder'))
    const head = el('div','heading')
    panel.append(head)
    if (group) {
      const name = el('h2','heading-text')
      name.tabIndex = -1
      name.append(groupLabel(key))
      const count = button('count','7일 ' + group.count + '건')
      count.dataset.channel = key
      count.setAttribute('aria-controls',archiveId)
      count.setAttribute('aria-label',labels[key] + ' ' + count.textContent + ', 지난 기사에서 이 분류 전체 보기')
      count.append(icon('arrow'))
      head.append(name,count)
    }
    if (group && !group.lead) {
      panel.append(el('p','empty',group.count ? '이 분류 기사는 다른 칸에 있습니다' : '최근 7일 기사가 없습니다'))
      return panel
    }
    const list = el('div','stories')
    if (group) {
      const showTopic = key !== 'marketing'
      panel.append(story(group.lead,'lead',showTopic))
      for (const item of group.items) list.append(story(item,'row',showTopic))
    } else {
      panel.setAttribute('aria-hidden','true')
      panel.append(ghost('lead'))
      for (let i = 0; i < (key === 'marketing' ? 6 : 4); i++) list.append(ghost('row'))
    }
    if (list.childElementCount) panel.append(list)
    else panel.classList.add('mnb-solo')
    return panel
  }
  function topicCard(topic) {
    const panel = el('section','panel mnb-topic')
    const head = el('div','heading')
    // 묶음은 언제나 네 건이라 건수를 적지 않는다(위 카드의 '7일 20건'과 같은 뜻으로 읽힌다).
    head.append(el('h2','heading-text',topic.title))
    const list = el('div','stories')
    for (const item of topic.items) list.append(story(item))
    panel.append(head,list)
    return panel
  }

  function flowCard(days, entries, signal) {
    const panel = el('section','panel mnb-flow')
    const head = el('div','heading')
    const total = el('strong','total')
    total.title = short(days[0]) + ' – ' + short(days[6])
    head.append(el('h2','heading-text','7일 기사 흐름'),total)
    const chart = el('div','chart')
    const legend = el('div','legend')
    panel.append(head,chart,legend)
    // API의 최근 168시간과 달력의 자정 경계가 다를 수 있다. 막대 합계는 표시한 날짜만 센다.
    const daily = days.map(day => entries.filter(item => item.day === day))
    const max = Math.max(1,...daily.map(items => items.length))
    const week = daily.flat()
    function show(items = week, day = '') {
      total.textContent = (day ? short(day) + ' · ' : '') + items.length + '건'
      legend.replaceChildren(...channels.map(key => {
        const label = groupLabel(key)
        label.append(el('b','value',items.filter(item => item.group === key).length))
        return label
      }))
    }
    show()
    daily.forEach((items,i) => {
      const col = el('div','column')
      const bars = el('div','bars')
      const graph = svg('svg',{ viewBox:'0 0 24 100', preserveAspectRatio:'none', 'aria-hidden':true })
      let y = 100
      const description = []
      for (const key of channels) {
        const n = items.filter(item => item.group === key).length
        description.push(labels[key] + ' ' + n + '건')
        if (!n) continue
        const h = 100 * n / max
        y -= h
        graph.append(svg('rect',{ x:0,y,width:24,height:Math.max(0.5,h - 1),class:'mnb-' + key }))
      }
      bars.append(graph)
      col.append(el('b','value',items.length),bars,el('span','date',short(days[i])))
      col.setAttribute('role','img')
      col.setAttribute('aria-label',short(days[i]) + ' 기사 ' + items.length + '건, ' + description.join(', '))
      col.tabIndex = 0
      col.addEventListener('pointerenter',() => show(items,days[i]),{ signal })
      col.addEventListener('focus',() => show(items,days[i]),{ signal })
      col.addEventListener('blur',() => show(),{ signal })
      chart.append(col)
    })
    chart.addEventListener('pointerleave',() => show(),{ signal })
    return panel
  }
  function wordCard(entries, targetId, range) {
    const top = words.map(term => ({ term, count:entries.filter(item => item.words.includes(term)).length }))
      .filter(row => row.count >= 2).sort((a,b) => b.count - a.count).slice(0,8)
    const panel = el('section','panel mnb-words')
    const heading = el('h2','heading-text','많이 나온 말')
    // 누르면 지난 기사(최대 14일)를 고르므로 건수도 같은 기간이다. 옆 7일 흐름과 다를 때만 기간을 적는다.
    if (entries.some(item => !item.week)) heading.append(el('span','word-range',range))
    panel.append(heading)
    if (!top.length) panel.append(el('p','empty','두 번 이상 나온 말이 없습니다'))
    for (const { term, count } of top) {
      const pick = button('word')
      pick.dataset.word = term
      pick.setAttribute('aria-controls',targetId)
      const bar = el('progress','progress')
      bar.setAttribute('aria-hidden','true')
      bar.max = top[0].count
      bar.value = count
      pick.append(el('span','term',term),el('b','value',count + '건'),bar)
      panel.append(pick)
    }
    return panel
  }

  let sequence = 0
  function mount({ top, rest, stats, url = '/api/public/open-news' }) {
    const hosts = [top,stats,rest]
    const lifetime = new AbortController()
    const { signal } = lifetime
    const id = 'mnb-' + ++sequence
    const root = el('div','root')
    const period = el('div','period')
    const dates = el('span','range','최근 7일')
    const update = el('span','update','1시간마다 갱신')
    const refresh = button('refresh')
    refresh.setAttribute('aria-label','기사 새로고침')
    refresh.append(icon('refresh'))
    period.append(dates,update,refresh)
    const status = el('div','sr')
    status.setAttribute('role','status')
    status.setAttribute('aria-atomic','true')
    const jumps = el('div','jumps')
    jumps.setAttribute('role','group')
    jumps.setAttribute('aria-label','뉴스 분류 바로가기')
    const front = el('div','front')
    root.append(period,status,jumps,front)
    const metrics = el('div','root')
    const insights = el('div','stats')
    metrics.append(insights)
    const lower = el('div','root')
    const topics = el('div','topics')
    topics.setAttribute('role','region')
    topics.setAttribute('aria-label','주제별 묶음')
    const archive = el('section','panel mnb-archive')
    archive.id = id + '-archive'
    const head = el('div','archive-head')
    const heading = el('h2','heading-text','지난 기사')
    const span = el('span','span')
    const clear = button('clear')
    const filters = el('div','filters')
    filters.setAttribute('role','group')
    filters.setAttribute('aria-label','기사 분류')
    const rows = el('div','rows')
    rows.id = id + '-rows'
    const more = button('more')
    more.setAttribute('aria-controls',rows.id)
    const options = [['','나머지'], ...Object.entries(labels)].map(([key,name]) => {
      const option = button('filter',name)
      option.dataset.group = key
      option.setAttribute('aria-controls',rows.id)
      option.append(el('span','number'))
      filters.append(option)
      return option
    })
    head.append(heading,span,clear,filters)
    archive.append(head,rows,more)
    lower.append(topics,archive)

    let data, layout, request, delay, deadline, feedback
    let chartEvents
    let excluded = []
    let entries = [] // 받은 기사 전부(건수·흐름·거르기)
    let matches = []
    let selected = ''
    let word = ''
    let shown = 0
    let lastLoad = -Infinity
    let failed = false

    top.replaceChildren(root)
    function loading() {
      const placeholder = () => {
        const panel = el('div','panel mnb-loading')
        panel.setAttribute('aria-hidden','true')
        return panel
      }
      jumps.hidden = false
      stats.replaceChildren(metrics)
      rest.replaceChildren(lower)
      front.replaceChildren(...channels.map(key => channelCard(key)))
      insights.replaceChildren(placeholder(),placeholder())
      topics.replaceChildren(placeholder(),placeholder(),placeholder())
      archive.hidden = true
    }
    function notice() {
      const panel = el('div','panel mnb-notice')
      const retry = button('retry','다시 불러오기')
      retry.prepend(icon('refresh'))
      retry.addEventListener('click',reload,{ signal })
      panel.append(el('p','message','기사를 불러오지 못했습니다'),retry)
      jumps.hidden = true
      front.replaceChildren(panel)
      stats.replaceChildren()
      rest.replaceChildren()
      status.textContent = '기사를 불러오지 못했습니다'
    }

    function showMore(count) {
      const batch = matches.slice(shown,shown + count)
      let first
      for (const item of batch) {
        let day = rows.lastElementChild
        if (day?.dataset.day !== item.day) {
          day = el('section','day')
          day.dataset.day = item.day
          const date = new Date(item.day).toLocaleDateString('ko-KR',{ month:'long',day:'numeric',weekday:'short',timeZone:'Asia/Seoul' })
          day.append(el('h3','day-title',date))
          rows.append(day)
        }
        const line = story(item,'line')
        if (!first) first = line
        day.append(line)
      }
      if (shown) first?.focus({ preventScroll:true })
      shown += batch.length
      more.hidden = shown >= matches.length
      more.replaceChildren()
      if (!more.hidden) more.append(el('span','remaining','더 보기 · ' + (matches.length - shown) + '건 남음'),icon('down'))
      const name = (labels[selected] || '나머지') + (word ? ' ‘' + word + '’' : '')
      const compare = channels.includes(selected) && matches.at(-1)?.week === false
      const recent = compare ? matches.filter(item => item.week).length : null
      span.textContent = compare ? '최근 7일 ' + recent + ' · 전체 ' + matches.length : archiveRange(data,entries)
      const summary = selected ? '' : '최근 7일 기사 ' + entries.filter(item => item.week).length + '건, '
      const scope = compare ? ' 최근 7일 ' + recent + '건, 전체 ' : ' 기사 '
      status.textContent = summary + name + scope + matches.length + '건 중 ' + shown + '건 표시'
    }

    function renderList(limit = 20) {
      const pool = word ? entries.filter(item => item.words.includes(word)) : entries
      matches = !selected ? layout.past : selected === 'all' ? pool : pool.filter(item => item.group === selected)
      clear.hidden = !selected
      const label = word ? '‘' + word + '’ ' + pool.length + '건' : '필터 해제'
      clear.replaceChildren(el('span','selection',label),icon('close'))
      clear.setAttribute('aria-label',word ? label + ', 필터 해제' : label)
      for (const option of options) {
        const key = option.dataset.group
        option.setAttribute('aria-pressed',String(key === selected))
        option.lastElementChild.textContent = !key ? layout.past.length :
          key === 'all' ? pool.length : pool.filter(item => item.group === key).length
      }
      for (const pick of insights.querySelectorAll('[data-word]')) {
        pick.setAttribute('aria-pressed',String(pick.dataset.word === word))
      }
      rows.replaceChildren()
      shown = 0
      if (!matches.length) {
        rows.append(el('p','empty',selected ? '조건에 맞는 기사가 없습니다' : '지난 기사가 없습니다'))
      }
      showMore(limit)
    }

    function renderPicks() {
      const cards = channels.map(key => {
        const card = channelCard(key,layout.groups[key],archive.id)
        card.id = id + '-' + key
        return card
      })
      front.replaceChildren(...cards)
      if (!jumps.childElementCount) {
        channels.forEach((key,i) => {
          const jump = button('jump')
          jump.setAttribute('aria-controls',cards[i].id)
          jump.append(groupLabel(key))
          jump.addEventListener('click',() => {
            const card = front.children[i]
            card.querySelector('h2').focus({ preventScroll:true })
            card.scrollIntoView({ block:'start' })
          },{ signal })
          jumps.append(jump)
        })
      }
      topics.replaceChildren(...layout.topics.map(topicCard))
    }
    function filter(group, term, target = options.find(option => option.dataset.group === group)) {
      selected = group
      word = term
      renderList()
      target.focus({ preventScroll:true })
      archive.scrollIntoView({ block:'start' })
    }
    for (const option of options) {
      option.addEventListener('click',() => {
        const key = option.dataset.group
        if (!key || (selected === key && !word)) filter('','')
        else filter(key,word)
      },{ signal })
    }
    front.addEventListener('click',event => {
      const count = event.target.closest('button[data-channel]')
      if (count) filter(count.dataset.channel,'')
    },{ signal })
    clear.addEventListener('click',() => filter('',''),{ signal })
    more.addEventListener('click',() => showMore(20),{ signal })
    insights.addEventListener('click',event => {
      const pick = event.target.closest('[data-word]')
      if (!pick) return
      if (word === pick.dataset.word) filter('','')
      else filter('all',pick.dataset.word,clear)
    },{ signal })

    function render() {
      entries = available(data.items,[])
      layout = partition(available(data.items,excluded))
      // 다른 칸에 먼저 나와 뺀 기사도 건수에는 든다.
      for (const key of channels) layout.groups[key].count = entries.filter(item => item.group === key && item.week).length
      if (word && !entries.some(item => item.words.includes(word))) {
        word = selected = ''
      }
      dates.textContent = '최근 7일 · ' + short(data.days[0]) + ' – ' + short(data.days[6])
      update.textContent = '1시간마다 갱신' + (data.updated ? ' · ' + data.updated + ' 기준' : '')
      renderPicks()
      chartEvents?.abort()
      chartEvents = new AbortController()
      insights.replaceChildren(flowCard(data.days,entries,chartEvents.signal),wordCard(entries,archive.id,data.cut ? data.span : '최근 14일'))
      archive.hidden = false
      renderList(Math.max(shown,20))
    }

    async function fetchArticles(signal) {
      const response = await fetch(url,{ cache:'no-store',signal })
      if (!response.ok) throw new Error('기사 요청 실패')
      return readNews(await response.json())
    }
    async function load() {
      if (request || signal.aborted) return
      lastLoad = Date.now()
      window.clearTimeout(feedback)
      request = new AbortController()
      if (!data) loading()
      top.setAttribute('aria-busy','true')
      refresh.setAttribute('aria-disabled','true')
      status.textContent = '기사를 불러오는 중입니다'
      delay = window.setTimeout(() => {
        status.textContent = update.textContent = '기사를 모으는 중입니다'
      },5000)
      const timeout = new Promise((_,reject) => {
        deadline = window.setTimeout(() => {
          request.abort()
          reject(new Error('기사 요청 시간 초과'))
        },12000)
      })
      let next
      try {
        next = await Promise.race([fetchArticles(request.signal),timeout])
      } catch {
        if (signal.aborted) return
        failed = true
        if (data) {
          status.textContent = update.textContent = '새로 받지 못했습니다 · ' + (data.updated || '이전') + ' 기사'
        } else {
          update.textContent = '1시간마다 갱신'
          notice()
        }
        return
      } finally {
        window.clearTimeout(delay)
        window.clearTimeout(deadline)
        request = null
        if (!signal.aborted) {
          top.removeAttribute('aria-busy')
          refresh.removeAttribute('aria-disabled')
        }
      }
      if (signal.aborted) return
      data = next
      failed = false
      render()
    }
    function reload() {
      if (request || signal.aborted) return
      if (Date.now() - lastLoad < 10000) {
        const message = failed ? '잠시 뒤 다시 눌러 주세요' : '방금 확인했습니다'
        const previous = update.textContent
        if (previous === message) return
        status.textContent = update.textContent = message
        feedback = window.setTimeout(() => {
          if (update.textContent === message) update.textContent = previous
          if (status.textContent === message) status.textContent = ''
        },2000)
        return
      }
      if (!data) refresh.focus({ preventScroll:true })
      return load()
    }
    function whenDue() {
      const reading = document.activeElement !== refresh && hosts.some(host => host.contains(document.activeElement))
      if (!document.hidden && !reading && Date.now() - lastLoad >= 3600000) load()
    }
    refresh.addEventListener('click',reload,{ signal })
    document.addEventListener('visibilitychange',whenDue,{ signal })
    const interval = window.setInterval(whenDue,60000)
    load()
    return {
      reload,
      exclude(links) {
        if (signal.aborted) return
        excluded = Array.from(links || [],link => {
          try { return new URL(link).href } catch { return link }
        })
        if (data) render()
      },
      destroy() {
        if (signal.aborted) return
        lifetime.abort()
        chartEvents?.abort()
        request?.abort()
        window.clearInterval(interval)
        for (const timer of [delay,deadline,feedback]) window.clearTimeout(timer)
        top.removeAttribute('aria-busy')
        for (const host of hosts) host.replaceChildren()
        for (const node of [front,insights,topics,rows]) node.replaceChildren()
        data = layout = null
        entries = matches = excluded = []
      }
    }
  }

  window.MiNewsBoard = { arrange, mount }
})()
