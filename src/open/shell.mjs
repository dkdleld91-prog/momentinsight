const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => entities[ch])
}

const paths = {
  news: 'M5 5V3h16v15a3 3 0 0 1-3 3H5a3 3 0 0 1-3-3V8h3v10a3 3 0 0 0 3 3M5 5v4m4-2h8m-8 4h3v5H9zm6 0h2m-2 4h2',
  search: 'M17.5 10.5a7 7 0 1 1-14 0 7 7 0 0 1 14 0ZM16 16l5 5',
  calculator: 'M6 2.5h12A1.5 1.5 0 0 1 19.5 4v16a1.5 1.5 0 0 1-1.5 1.5H6A1.5 1.5 0 0 1 4.5 20V4A1.5 1.5 0 0 1 6 2.5ZM8 7h8m-8 5h.1m3.9 0h.1m3.9 0h.1M8 16.5h.1m3.9 0h.1m3.9 0h.1',
  shopping: 'M5 7h14l1.4 12a2 2 0 0 1-2 2.2H5.6a2 2 0 0 1-2-2.2L5 7Zm3.5 2V6a3.5 3.5 0 0 1 7 0v3M8 16l3-3 2 2 3-3',
  place: 'M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 0 1 16 0Zm-5.25 0a2.75 2.75 0 1 1-5.5 0 2.75 2.75 0 0 1 5.5 0Z',
  ai: 'M10 5.5c.8 5.6 2.9 7.7 8.5 8.5-5.6.8-7.7 2.9-8.5 8.5C9.2 16.9 7.1 14.8 1.5 14 7.1 13.2 9.2 11.1 10 5.5ZM18 1.5v7M14.5 5h7',
  book: 'M12 6c-3-2-6-2.5-10-1.4v14C6 17.5 9 18 12 20c3-2 6-2.5 10-1.4v-14C18 3.5 15 4 12 6Zm0 0v14',
  arrow: 'M4 12h16m-7-7 7 7-7 7',
  up: 'M12 20V4m-7 7 7-7 7 7',
  down: 'M12 4v16m-7-7 7 7 7-7',
  chevron: 'm6 9 6 6 6-6',
  external: 'M6 18 18 6M7 6h11v11',
  refresh: 'M20 9a8.5 8.5 0 1 0 0 6M20 4v5h-5',
  close: 'm6 6 12 12M6 18 18 6',
  plus: 'M12 4v16M4 12h16',
  check: 'm4 12 5 5L20 6',
  info: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0Zm-10-1v5m0-9v.35',
  copy: 'M10 8h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2Zm5-4V3H5a2 2 0 0 0-2 2v10h1',
  chat: 'M21.5 11c0 4.6-4.2 8-9.5 8-1 0-2-.1-3-.4L4 21l1.2-4.4A7.6 7.6 0 0 1 2.5 11c0-4.6 4.2-8 9.5-8s9.5 3.4 9.5 8Z',
  chart: 'M3 3v18h18M7 14l4-4 3 3 6-7',
}
export function icon(name) {
  return `<svg class="mo-icon" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name]}"/></svg>`
}

const kakao = 'href="https://pf.kakao.com/_ixoLxfX" target="_blank" rel="noopener noreferrer"'
export function contact() {
  return `<a class="mo-btn mo-primary" ${kakao}>도입 문의 ${icon('external')}</a>`
}
export function faq(questions) {
  const answer = (text, keywordLink) => {
    const escaped = escapeHtml(text)
    return keywordLink === true
      ? escaped.replace('키워드 조회', '<a href="/keyword">키워드 조회</a>')
      : escaped
  }
  return `<section class="mo-card mo-faq" itemscope itemtype="https://schema.org/FAQPage">
    <h2>자주 묻는 질문</h2>
    ${questions.map(([q, a, keywordLink]) => `<details itemprop="mainEntity" itemscope itemtype="https://schema.org/Question">
      <summary><span itemprop="name">${escapeHtml(q)}</span>${icon('chevron')}</summary>
      <div itemprop="acceptedAnswer" itemscope itemtype="https://schema.org/Answer"><p itemprop="text">${answer(a, keywordLink)}</p></div>
    </details>`).join('')}
  </section>`
}

const primary = [
  ['news', '뉴스', 'news'],
  ['keyword', '키워드 조회', 'search', '하루 3번', '', '키워드'],
]
const samples = [
  ['shopping-rank', '쇼핑 순위', 'shopping', '예시', '순위 추적'],
  ['place-rank', '플레이스 순위', 'place', '예시'],
  ['ai-visibility', '검색·AI 노출', 'ai', '예시', '검색·AI'],
]
const tools = [
  ['calculator', '광고 계산기', 'calculator', '', '도구', '계산기'],
  ['guide', '마케팅 가이드', 'book', '', '', '가이드'],
]
function navigation(slug) {
  const link = ([name, label, svg, tag, group, short]) => {
    const text = short ? `<span class="mo-nav-full">${label}</span><span class="mo-nav-short">${short}</span>` : label
    return `${group ? `<span class="mo-group">${group}</span>` : ''}
    <a href="/${name === 'news' ? '' : name}"${slug === name ? ' aria-current="page"' : ''}>${icon(svg)}${text}${tag ? ` <span class="mo-chip">${tag}</span>` : ''}</a>`
  }
  // 한 벌의 링크를 넓은 화면에선 펼쳐 두고 휴대폰에선 details의 열림 상태로 제어한다.
  const current = samples.some(([name]) => name === slug)
  return `<nav class="mo-nav" aria-label="서비스 메뉴">
    ${primary.map(link).join('')}
    <details class="mo-nav-more"${current ? ' data-current' : ''}>
      <summary aria-controls="mo-nav-samples"${current ? ' aria-current="true"' : ''}>${icon('chart')}<span>순위·AI${icon('chevron')}</span></summary>
    </details>
    <div id="mo-nav-samples">${samples.map(link).join('')}</div>
    ${tools.map(link).join('')}
  </nav>`
}
const logo = '<a class="mo-brand" href="/"><span>MI</span>모먼트 인사이트</a>'
const intro = '<p class="mo-intro">마케팅 대행사 모먼트랩스가 만드는 데이터 도구</p>'
const footer = `<footer class="mo-foot">
  <a class="mo-ask" ${kakao}>${icon('chat')}카카오톡 문의${icon('external')}</a>
  <a href="/home">서비스 소개</a><a href="/terms">이용약관</a>
  <a href="/privacy">개인정보처리방침</a><a href="/admin">운영팀</a>
</footer>`

// body와 head는 신뢰하는 서버 템플릿 조각이다. 다른 텍스트 인자는 여기서 이스케이프한다.
export function renderPage({ slug, path, title, description, h1, h1Prefix, badge, body, scripts = [], index = true, head = [], analytics = false }) {
  const canonical = 'https://insight.momentlabs.co.kr' + path
  const article = path.startsWith('/guide/')
  const og = {
    title, description, url: canonical, type: article ? 'article' : 'website',
    image: 'https://insight.momentlabs.co.kr/og-image.jpg', 'image:width': 1200, 'image:height': 630,
    site_name: '모먼트 인사이트'
  }
  const tags = Array.isArray(badge) ? badge : [badge]
  const includes = new Set(['shell', ...scripts])
  const prefix = h1Prefix ? `<span class="mo-sr">${escapeHtml(h1Prefix)}</span>` : ''
  const heading = `<div class="mo-heading"><h1>${prefix}${escapeHtml(h1)}</h1>${tags.filter(Boolean).map(t =>
    `<span class="${t === '예시' ? 'mo-chip' : 'mo-note'}">${escapeHtml(t)}</span>`).join('')}</div>`
  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(description)}">
<link rel="canonical" href="${escapeHtml(canonical)}">
${Object.entries(og).map(([key, val]) => `<meta property="og:${key}" content="${escapeHtml(val)}">`).join('\n')}
<meta name="twitter:card" content="summary_large_image">
<meta name="robots" content="${index ? 'index, follow' : 'noindex'}">
<meta name="theme-color" content="#061a3a">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/mi-open.css">
${Array.from(includes, s => {
    const src = s.startsWith('/') ? s : '/mi-open-' + s + '.js'
    if (src !== '/mi-news-board.js' && !/^\/mi-open-[a-z-]+\.js$/.test(src)) throw new Error('스크립트 경로 확인 필요')
    return `<script src="${src}" defer></script>`
  }).concat(head, analytics ? ['<script src="/mi-analytics.js?v=site-v2-20260907" defer></script>'] : []).join('\n')}
</head>
<body data-page="${escapeHtml(slug)}">
<a class="mo-skip" href="#mo-main">본문으로 이동</a>
<div class="mo-bar" role="banner">
  <div class="mo-bar-inner">
    <div class="mo-mobile-brand">${logo}${intro}</div>
    <div class="mo-auth"><a href="/client">로그인</a><a class="mo-btn mo-primary" href="/client?signup=1">무료 가입</a></div>
  </div>
  <div class="mo-rail"><div class="mo-desktop-brand">${logo}${intro}</div>${navigation(slug)}<div class="mo-desktop-foot">${footer}</div></div>
  ${heading}
  ${path === '/' ? intro : ''}
</div>
<main id="mo-main" class="mo-main" tabindex="-1">
  <p class="mo-sr">${escapeHtml(description)}</p>
  ${body}
</main>
<div class="mo-mobile-foot">${footer}</div>
</body>
</html>\n`
}
