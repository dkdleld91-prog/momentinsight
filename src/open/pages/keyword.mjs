import { escapeHtml, icon, faq } from '../shell.mjs';

const examples = ['캠핑 의자', '차량용 거치대', '필라테스', '단백질 쉐이크'];
const metrics = [
  ['volume', '월 검색수', '48,200', "최근 한 달 동안 네이버에서 이 말을 검색한 횟수입니다. 10 미만은 '< 10'으로 나옵니다. PC·모바일이 둘 다 10 미만이면 합은 '< 20', 한쪽만 10 미만이면 '< 1,240'처럼 나옵니다.", '한 달 동안 검색한 횟수'],
  ['clicks', '광고 평균 클릭', '168.7', '검색광고(파워링크) 1개가 한 달에 받는 평균 클릭수입니다. 모든 광고의 합계가 아니고, 블로그·쇼핑 클릭도 들어 있지 않습니다.', '광고 1개가 받은 한 달 평균 클릭'],
  ['ctr', '광고 클릭률', '0.35%', '광고가 보인 횟수 가운데 클릭된 비율입니다.', '광고를 보고 누른 비율'],
  ['competition', '경쟁 정도', '높음', '광고 경쟁의 세기를 높음·중간·낮음으로 나눈 값입니다. 검색 상위 노출의 난이도가 아닙니다.', '광고 경쟁의 세기'],
  ['adDepth', '광고 노출 깊이', '10', '이 말을 검색했을 때 한 달 평균 함께 보인 광고의 수입니다.', '한 달 평균 함께 보인 광고 수'],
];
const labels = Object.fromEntries(metrics.map(([key, name]) => [key, name]));
const lessons = [
  metrics[0],
  ['bid1', '1위 예상 입찰가', '1,480원', '모바일 검색광고의 노출 순위별 예상 입찰가입니다. 클릭 한 번 기준이며, 실제 노출 순위와 클릭당 비용은 달라질 수 있습니다.', '모바일 클릭당 예상 금액'],
  ['cost', '한 달 예상 비용', '298,410원', '모바일 1위 입찰가를 넣었을 때 네이버 검색광고가 내놓는 한 달 예상 클릭과 비용을 그대로 보여 드립니다. 예상 클릭당 비용은 그 비용을 클릭수로 나눈 값이라 입찰가와 다를 수 있습니다. 실제 클릭과 비용은 광고 소재와 경쟁 상황에 따라 달라집니다.', '1위 노출 시 예상 광고비'],
  ...metrics.slice(1),
];
const questions = [
  ['로그인 없이 몇 번 조회할 수 있나요?', '하루 3번입니다. 같은 날 같은 검색어를 다시 보는 것은 세지 않습니다. 무료로 가입하면 하루 5번 조회할 수 있습니다.'],
  ['검색수는 어디에서 온 숫자인가요?', '네이버 검색광고의 키워드 도구가 제공하는 숫자입니다. 네이버 안에서 검색한 횟수만 들어 있고 구글 검색은 들어 있지 않습니다.'],
  ['키워드 조회 사이트마다 검색량이 왜 다른가요?', '조회한 날짜, PC와 모바일을 합쳤는지, 10 미만을 어떻게 세는지가 다를 수 있기 때문입니다. 이 화면의 월 검색수는 네이버 키워드 도구가 준 PC와 모바일 검색수를 더한 값입니다.'],
  ['검색수가 많은 키워드가 좋은 키워드인가요?', '꼭 그렇지는 않습니다. 검색수가 많은 말은 광고 경쟁도 센 경우가 많습니다. 검색수가 적어도 사려는 뜻이 분명한 세부 키워드가 나을 수 있어 연관 키워드를 함께 보는 것이 좋습니다.'],
  ['띄어쓰기에 따라 결과가 다른가요?', "키워드 도구는 띄어쓰기를 뺀 말로 조회합니다. '캠핑 의자'와 '캠핑의자'는 같은 결과가 나옵니다."],
];
const columns = [
  ['keyword', '키워드'], ['volume', '검색수'], ['pcVolume', 'PC'], ['mobileVolume', '모바일'],
  ['clicks', labels.clicks], ['ctr', labels.ctr], ['competition', '경쟁'],
];

function deviceShare() {
  return `<div class="mo-kw-share">
    <dt>PC · 모바일 비중</dt>
    <dd><svg width="100%" height="7" aria-hidden="true"><rect width="100%" height="7"/><rect id="mo-kw-pc" width="0" height="7"/></svg>
      <span id="mo-kw-pc-label">PC –</span><span id="mo-kw-mobile-label">모바일 –</span></dd>
  </div>`;
}

// 이름만으로 오해하기 쉬운 셋은 누르면 풀이가 나온다.
const meanings = {
  clicks: '광고 1개가 지난 한 달 PC·모바일에서 받은 평균 클릭입니다. 모든 광고의 합계가 아닙니다.',
  competition: '광고 경쟁의 세기입니다. 검색 상위 노출의 난이도가 아닙니다.',
  adDepth: '검색했을 때 한 달 평균 함께 보인 광고의 수입니다.',
};
function metricLabel(key, name) {
  if (!meanings[key]) return name;
  return `<details class="mo-kw-meaning" name="mo-kw-meaning">
    <summary id="mo-kw-${key}-label">${name}${icon('info')}</summary>
    <span>${meanings[key]}</span>
  </details>`;
}

function bidEstimates() {
  return `<section id="mo-kw-bids" class="mo-card mo-pad mo-kw-bids" aria-label="광고를 건다면 얼마인가" hidden>
    <p id="mo-kw-no-bids" class="mo-muted" hidden>이 키워드는 예상 입찰가가 없습니다</p>
    <div class="mo-kw-ranks" id="mo-kw-ranks">
      <div class="mo-kw-heading">
        <h2 id="mo-kw-bid-title"><span id="mo-kw-bid-word"></span>노출 순위별 예상 입찰가</h2>
        <span class="mo-muted">모바일 파워링크 · 클릭당</span>
      </div>
      <table aria-labelledby="mo-kw-bid-title">
        <tbody>${[1, 3, 5].map(rank => `<tr>
          <th scope="row">${rank}위<span class="mo-sr"> 노출 입찰가</span></th>
          <td aria-hidden="true"><svg width="100%" height="10"><rect id="mo-kw-bar${rank}" width="0" height="10" rx="3"/></svg></td>
          <td id="mo-kw-rank${rank}">–</td>
        </tr>`).join('')}</tbody>
      </table>
    </div>
    <div class="mo-kw-expected" id="mo-kw-expected" hidden>
      <div class="mo-kw-heading">
        <h2>1위 노출 시 한 달 예상</h2>
        <span class="mo-muted">모바일 · 네이버 예상치</span>
      </div>
      <dl>
        <div><dt>예상 클릭</dt><dd id="mo-kw-expected-clicks">–</dd></div>
        <div><dt>한 달 예상 비용</dt><dd id="mo-kw-expected-cost">–</dd></div>
        <div><dt>예상 클릭당 비용</dt><dd id="mo-kw-expected-each">–</dd></div>
      </dl>
    </div>
  </section>`;
}

function comparison() {
  return `<section class="mo-card mo-pad mo-kw-compare" id="mo-kw-compare" hidden>
    <div class="mo-kw-heading">
      <h2 id="mo-kw-compare-title" tabindex="-1">후보 키워드 비교</h2>
      <span class="mo-muted">입찰가·예상 클릭·비용은 모바일 파워링크의 네이버 예상치(클릭·비용은 1위일 때)</span>
      <button class="mo-btn" id="mo-kw-compare-copy" type="button">${icon('copy')}<span aria-live="polite">표 복사</span></button>
    </div>
    <table aria-labelledby="mo-kw-compare-title">
      <thead><tr>
        <th scope="col">키워드</th><th scope="col">${labels.volume}</th>
        <th scope="col" data-detail="clicks">${labels.clicks}</th><th scope="col" data-detail="competition">경쟁</th>
        <th scope="col" data-detail="bid1">1위 예상 입찰가</th><th scope="col" data-detail="bid3">3위</th><th scope="col" data-detail="bid5">5위</th><th scope="col" data-detail="expectedClicks">한 달 예상 클릭</th>
        <th scope="col">한 달 예상 비용</th>
      </tr></thead>
      <tbody id="mo-kw-compare-rows"></tbody>
    </table>
    <p id="mo-kw-compare-note" class="mo-muted" hidden>입찰가의 '–' 는 네이버가 예상치를 주지 않는 자리입니다.</p>
  </section>`;
}

function contentOverview() {
  return `<section class="mo-card mo-pad mo-kw-content" id="mo-kw-content" hidden>
    <h2 id="mo-kw-content-title">이 키워드로 콘텐츠가 얼마나 있나</h2>
    <dl id="mo-kw-counts">
      <div><dt>블로그</dt><dd id="mo-kw-blog">–</dd></div>
      <div id="mo-kw-recent" hidden><dt>블로그</dt><dd></dd></div>
      <div><dt>카페</dt><dd id="mo-kw-cafe">–</dd></div>
      <div><dt>지식iN</dt><dd id="mo-kw-kin">–</dd></div>
    </dl>
    <div id="mo-kw-questions" hidden>
      <h3 id="mo-kw-questions-title">최근 질문</h3>
      <ul id="mo-kw-questions-list"></ul>
    </div>
  </section>`;
}

function searchTrends() {
  return `<div class="mo-kw-trends" role="group" aria-label="언제·누가 검색하나">
    <a id="mo-kw-trends" href="https://trends.google.com/trends/explore?date=today%205-y&amp;geo=KR" target="_blank" rel="noopener noreferrer">계절 흐름 · 구글 트렌드${icon('external')}</a>
    <a href="https://datalab.naver.com/keyword/trendSearch.naver" target="_blank" rel="noopener noreferrer">연령·성별 · 데이터랩에서 직접 조회${icon('external')}</a>
  </div>`;
}

function results() {
  return `<div id="mo-kw-results" class="mo-stack" hidden aria-busy="true" inert>
    <p id="mo-kw-partial" class="mo-kw-partial" tabindex="-1" hidden>
      <span id="mo-kw-missing-text"></span>
      <button type="button" class="mo-link" id="mo-kw-again">횟수 쓰지 않고 다시 받기${icon('refresh')}</button>
    </p>
    ${comparison()}
    <section class="mo-card mo-pad mo-kw-summary">
      <div class="mo-kw-heading">
        <span class="mo-chip" id="mo-kw-first" hidden>첫 키워드</span>
        <h2 id="mo-kw-title" tabindex="-1"></h2>
        <time class="mo-muted" id="mo-kw-date" hidden></time>
      </div>
      <p id="mo-kw-related-only" class="mo-muted" hidden>이 키워드의 검색광고 요약 지표가 없습니다.</p>
      <dl class="mo-kw-metrics" id="mo-kw-metrics">
        ${metrics.map(([key, name], i) => `<div><dt>${metricLabel(key, name)}</dt><dd id="mo-kw-${key}">–</dd></div>${i === 0 ? deviceShare() : ''}`).join('')}
      </dl>
      ${searchTrends()}
    </section>
    ${bidEstimates()}
    <div class="mo-kw-data" id="mo-kw-data">
      <section class="mo-card mo-pad mo-kw-table">
        <div class="mo-kw-table-top">
          <div>
            <h2><span id="mo-kw-related-word"></span><span class="mo-kw-keep">연관 키워드 <span id="mo-kw-count"></span></span></h2>
            <p class="mo-muted" id="mo-kw-hint">새 키워드를 조회하면 1번 씁니다.</p>
          </div>
          <label class="mo-kw-input">${icon('search')}<input id="mo-kw-filter" type="search" class="mo-field" aria-label="키워드 필터" placeholder="키워드 필터"></label>
          <div class="mo-kw-actions">
            <button class="mo-btn" id="mo-kw-copy" type="button">${icon('copy')}<span aria-live="polite">표 복사</span></button>
            <button class="mo-btn" id="mo-kw-csv" type="button" aria-label="CSV 내려받기" title="CSV 내려받기">CSV</button>
          </div>
        </div>
        <label id="mo-kw-manual" hidden>자동 복사를 사용할 수 없습니다. 아래 내용을 복사해 주세요.
          <textarea class="mo-field" id="mo-kw-tsv" rows="3" readonly></textarea>
        </label>
        <table aria-describedby="mo-kw-hint">
          <caption class="mo-sr">연관 키워드의 한 달 검색광고 지표</caption>
          <thead><tr>${columns.map(([key, label]) =>
            `<th scope="col" data-column="${key}"><button type="button" aria-label="${label} 정렬">${label}${icon('down')}</button></th>`).join('')}
          </tr></thead>
          <tbody id="mo-kw-rows"></tbody>
        </table>
        <p class="mo-muted" id="mo-kw-no-rows" hidden></p>
        <button type="button" class="mo-link" id="mo-kw-expand" aria-controls="mo-kw-rows" aria-expanded="false" hidden><span></span>${icon('chevron')}</button>
      </section>
      <div class="mo-kw-side">
        <section class="mo-card mo-pad mo-kw-chart" id="mo-kw-chart">
          <div class="mo-kw-chart-top">
            <h2>검색수와 ${labels.ctr}</h2>
            <div class="mo-kw-legend">경쟁
              <span class="mo-kw-low">낮음</span><span class="mo-kw-mid">중간</span><span class="mo-kw-high">높음</span>
            </div>
          </div>
          <div class="mo-kw-plot">
            <span class="mo-sr" id="mo-kw-plot-help">좌우 화살표로 검색수 순서대로 이동하고 Enter로 해당 키워드를 확인하세요.</span>
            <svg id="mo-kw-plot" width="100%" height="100%" aria-label="월 검색수와 ${labels.ctr}에 따른 키워드, 가로축 로그 눈금" aria-describedby="mo-kw-plot-help" role="group"></svg>
          </div>
          <div class="mo-kw-axis mo-muted"><span id="mo-kw-missing"></span>월 검색수</div>
          <div id="mo-kw-tip-row">
            <div id="mo-kw-tip" hidden>
              <strong id="mo-kw-tip-word"></strong><span id="mo-kw-tip-text"></span>
              <button id="mo-kw-jump" type="button" hidden>표에서 보기${icon('arrow')}</button>
            </div>
          </div>
        </section>
        ${contentOverview()}
      </div>
    </div>
  </div>`;
}

export function keywordPage() {
  // 도구라는 것을 검색 로봇에 알리는 표식(네이버 가이드 structured-data-software 의 필수 두 칸 + 주소). 화면에는 보이지 않고 노출을 보장하지도 않는다.
  return `<noscript>이 화면은 자바스크립트가 켜져 있어야 움직입니다.</noscript>
  <form id="mo-kw-form" role="search" class="mo-card mo-pad" action="/keyword" method="get" itemscope itemtype="https://schema.org/SoftwareApplication">
    <meta itemprop="name" content="모먼트 인사이트 키워드 조회"><meta itemprop="applicationCategory" content="BusinessApplication"><link itemprop="url" href="https://insight.momentlabs.co.kr/keyword">
    <div class="mo-kw-source">
      <span class="mo-muted">네이버 검색광고 키워드 도구 · 최근 한 달 기준</span>
      <div id="mo-kw-quota" aria-live="polite">
        <span aria-hidden="true"><i></i><i></i><i></i></span>
        <strong id="mo-kw-left">오늘 3번 남음</strong>
        <a id="mo-kw-more" href="/client?signup=1" hidden>무료 가입하면 하루 5번</a>
      </div>
    </div>
    <div class="mo-kw-search">
      <label class="mo-kw-input">${icon('search')}<input class="mo-field" id="mo-kw-query" type="search" name="q" autocomplete="off" aria-label="네이버 키워드" aria-describedby="mo-kw-help mo-kw-length" placeholder="캠핑 의자, 접이식 의자"></label>
      <button class="mo-btn" id="mo-kw-submit" type="submit">조회</button>
    </div>
    <p id="mo-kw-length" role="alert" hidden></p>
    <div class="mo-kw-examples">
      <span class="mo-muted">예시 · 누르면 1번 씁니다</span>
      ${examples.map(word => `<button type="button" data-word="${word}" aria-label="${word} 조회">${word}</button>`).join('')}
      <p id="mo-kw-help">쉼표로 구분 · 5개를 넣어도 <strong>조회 1번</strong></p>
    </div>
  </form>
  <div class="mo-sr" role="status" aria-live="polite" aria-atomic="true" id="mo-kw-live"></div>
  ${results()}
  <section class="mo-card mo-pad" id="mo-kw-message" hidden>
    <div><h2 id="mo-kw-state" tabindex="-1"></h2><p class="mo-muted" id="mo-kw-why"></p></div>
    <div class="mo-kw-actions">
      <button type="button" class="mo-btn" id="mo-kw-action"></button>
      <a class="mo-btn mo-primary" id="mo-kw-signup" href="/client?signup=1">무료 가입</a>
      <a class="mo-btn" id="mo-kw-contact" href="https://pf.kakao.com/_ixoLxfX" target="_blank" rel="noopener noreferrer">도입 문의${icon('external')}</a>
    </div>
  </section>
  <section class="mo-card mo-pad" id="mo-kw-intro">
    <h2>이런 숫자를 봅니다 <span class="mo-muted">예시 숫자</span></h2>
    <p class="mo-kw-features">키워드 5개 비교 · 연관 키워드 50개 · 콘텐츠 현황</p>
    <div class="mo-kw-lessons">
      ${lessons.map(([, title, value, , short]) =>
        `<div class="mo-kw-lesson"><h3>${title}</h3><strong>${value}</strong><p>${short}</p></div>`).join('')}
    </div>
  </section>
  <details class="mo-card mo-kw-read" id="mo-kw-read">
    <summary id="mo-kw-explain">숫자 읽는 법${icon('chevron')}</summary>
    <div id="mo-kw-guide">
      <p class="mo-kw-basis">광고 평균 클릭은 광고 1개가 PC·모바일을 합해 받는 평균이고, 예상 클릭은 모바일에서 1위에 노출될 때의 네이버 예상치입니다.</p>
      <div class="mo-kw-lessons">
        ${lessons.map(([, title, , description]) =>
          `<div class="mo-kw-lesson">
            <h3>${title}</h3>
            <p>${escapeHtml(description).replace(/&lt; (10|20|1,240)/g, '<span class="mo-kw-bound">&lt;&nbsp;$1</span>')}</p>
          </div>`).join('')}
      </div>
      <div class="mo-kw-links">
        <a class="mo-link" href="/guide/naver-keyword-search-volume">${icon('book')}네이버 키워드 검색량 보는 법${icon('arrow')}</a>
        <a class="mo-link" href="/guide/naver-powerlink">${icon('book')}네이버 파워링크 순위와 비용${icon('arrow')}</a>
      </div>
    </div>
  </details>
  ${faq(questions)}`;
}
