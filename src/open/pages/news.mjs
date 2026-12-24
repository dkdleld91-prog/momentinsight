import { escapeHtml, icon } from '../shell.mjs'
import { readFileSync } from 'node:fs'

// 매체 도메인 → 이름. 모르는 곳은 도메인 그대로 보인다.
const media = JSON.parse(readFileSync(new URL('../data/media.json', import.meta.url), 'utf8'))

function preview(href, name) {
  return `<a href="/${href}" class="mo-card mo-preview">
    <div class="mo-preview-heading"><h2>${name}</h2><span class="mo-chip">예시</span>${icon('arrow')}</div>
    <div class="mo-preview-body" id="mo-preview-${href}"></div>
  </a>`
}

export function newsPage() {
  const groups = [['all','전체'], ['marketing','마케팅·광고'], ['naver','네이버'], ['coupang','쿠팡'], ['openmarket','11번가·G마켓']]
  const lead = '<div class="mo-ghost mo-ghost-lead"><i></i><i></i></div>'
  const row = '<div class="mo-ghost"><i></i><i></i></div>'
  return `<section class="mo-feed" aria-label="최근 7일 뉴스">
    <div class="mo-period">
      <span id="mo-dates">최근 7일</span>
      <span><span id="mo-updated">1시간마다 갱신</span><button type="button" aria-label="기사 새로고침" id="mo-reload">${icon('refresh')}</button></span>
    </div>
    <div class="mo-news-grid mo-news-loading" data-media="${escapeHtml(JSON.stringify(media))}">
      <div class="mo-card mo-stream">
        <div class="mo-filters" role="group" aria-label="기사 분류">
          ${groups.map(([key,label]) => `<button type="button" aria-pressed="${key === 'all'}" data-group="${key}">${label}<span>–</span></button>`).join('')}
        </div>
        <div class="mo-sr" role="status" id="mo-news-status"></div>
        <button type="button" id="mo-word-clear" hidden><span></span>${icon('close')}</button>
        <div id="mo-news-list" data-news-list>
          <div class="mo-placeholder mo-ghost-leads" aria-hidden="true">${lead.repeat(3)}</div>
          <section class="mo-leads" hidden><h2 class="mo-sr">머리 기사</h2></section>
          <div class="mo-placeholder mo-ghost-rows" aria-hidden="true">
            <div class="mo-day-ghost"></div>${row.repeat(5)}
            <div class="mo-day-ghost"></div>${row.repeat(4)}
          </div>
          <div id="mo-news-rows"><noscript>기사를 보려면 자바스크립트를 켜 주세요.</noscript></div>
          <button class="mo-link" type="button" id="mo-news-more" aria-controls="mo-news-rows" hidden></button>
        </div>
        <template id="mo-news-notice"><div class="mo-news-notice"><p></p><button class="mo-btn" type="button">${icon('refresh')}다시 불러오기</button></div></template>
      </div>
      <aside class="mo-news-tools" aria-label="기사 통계와 도구">
        <section class="mo-card mo-quick">
          <div><h2>키워드 조회</h2><span class="mo-muted">로그인 없이 하루 3번</span></div>
          <form method="get" action="/keyword" role="search">
            <input type="search" name="q" aria-label="조회할 키워드" placeholder="검색어 하나를 넣어 보세요" required maxlength="60" pattern=".*\\S.*">
            <button type="submit">조회</button>
          </form>
        </section>
        <section class="mo-card mo-flow">
          <div class="mo-flow-header"><h2>7일 기사 흐름</h2><strong id="mo-flow-total">–</strong></div>
          <div class="mo-placeholder mo-flow-ghost" aria-hidden="true">${'<i></i>'.repeat(7)}</div>
          <div id="mo-days"></div>
          <div id="mo-flow-key"></div>
        </section>
        <div class="mo-card mo-placeholder mo-words-ghost" aria-hidden="true">${'<i></i>'.repeat(8)}</div>
        ${preview('shopping-rank','쇼핑 순위')}
        ${preview('ai-visibility','검색·AI 노출')}
      </aside>
    </div>
  </section>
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
