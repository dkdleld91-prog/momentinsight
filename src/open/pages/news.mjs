import { icon } from '../shell.mjs'

// 공용 부품의 loading()과 같은 격자를 첫 HTML에도 둔다.
function loadingChannel(key) {
  const ghost = type => `<div class="mnb-story mnb-${type} mnb-ghost"><i class="mnb-title"></i><i class="mnb-meta"></i></div>`
  return `<div class="mnb-panel mnb-channel mnb-${key} mnb-placeholder">
    <div class="mnb-heading"></div>${ghost('lead')}
    <div class="mnb-stories">${ghost('row').repeat(key === 'marketing' ? 6 : 4)}</div>
  </div>`
}

function loadingBoard() {
  const panel = '<div class="mnb-panel mnb-loading"></div>'
  return `<noscript>기사를 보려면 자바스크립트를 켜 주세요.</noscript>
    <div id="mo-news-list" data-news-list><div class="mnb-root" aria-hidden="true">
      <div class="mnb-period"></div><div class="mnb-jumps"></div>
      <div class="mnb-front">${['naver','coupang','openmarket','marketing'].map(loadingChannel).join('')}</div>
    </div></div>
    <div id="mo-news-stats"><div class="mnb-root" aria-hidden="true"><div class="mnb-stats">${panel.repeat(2)}</div></div></div>
    <div id="mo-news-rest"><div class="mnb-root" aria-hidden="true"><div class="mnb-topics">${panel.repeat(3)}</div></div></div>`
}

function preview(href, name) {
  return `<a href="/${href}" class="mo-card mo-preview">
    <div class="mo-preview-heading"><h2>${name}</h2><span class="mo-chip">예시</span>${icon('arrow')}</div>
    <div class="mo-preview-body" id="mo-preview-${href}"></div>
  </a>`
}

export function newsPage() {
  return `<section class="mo-card mo-quick">
    <h2>키워드 조회</h2>
    <form method="get" action="/keyword" role="search">
      <label>${icon('search')}<input type="search" name="q" aria-label="조회할 키워드" placeholder="키워드를 입력하세요" required maxlength="60" pattern=".*\\S.*"></label>
      <button type="submit">조회</button>
    </form>
    <span class="mo-muted">로그인 없이 하루 3번</span>
  </section>
  <section class="mo-feed" aria-label="마케팅 뉴스">
    ${loadingBoard()}
  </section>
  <div class="mo-previews">
    ${preview('shopping-rank','쇼핑 순위')}
    ${preview('ai-visibility','검색·AI 노출')}
  </div>
  <section class="mo-card mo-pad mo-news-about">
    <h2>모먼트 인사이트에서 할 수 있는 일</h2>
    <dl>
      <div><dt><a href="/keyword">키워드 조회</a></dt><dd>네이버 월 검색수와 연관 키워드를 로그인 없이 하루 3번 봅니다.</dd></div>
      <div><dt><a href="/calculator">광고 계산기</a></dt><dd>ROAS·CPC·CTR·CPM·CPA·마진율을 바로 계산합니다.</dd></div>
      <div><dt><a href="/shopping-rank">쇼핑 순위</a>·<a href="/place-rank">플레이스 순위</a></dt><dd>키워드별 30일 순위 변동을 날짜별로 기록하는 화면을 예시로 둘러봅니다.</dd></div>
      <div><dt><a href="/ai-visibility">검색·AI 노출</a></dt><dd>구글 검색과 AI 개요·AI 모드에 홈페이지가 나온 횟수를 보는 화면을 예시로 둘러봅니다.</dd></div>
    </dl>
  </section>`
}
