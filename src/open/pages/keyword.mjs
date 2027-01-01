import { escapeHtml, icon, faq } from '../shell.mjs';

const examples = ['캠핑 의자', '차량용 거치대', '필라테스', '단백질 쉐이크'];
const metrics = [
  ['volume', '월 검색수', '48,200', "최근 한 달 동안 네이버에서 이 말을 검색한 횟수입니다. 10 미만은 '< 10'으로 나옵니다. PC·모바일이 둘 다 10 미만이면 합은 '< 20', 한쪽만 10 미만이면 '< 1,240'처럼 나옵니다.", '한 달 동안 검색한 횟수'],
  ['clicks', '광고 평균 클릭', '168.7', '검색광고(파워링크) 1개가 한 달에 받는 평균 클릭수입니다. 모든 광고의 합계가 아니고, 블로그·쇼핑 클릭도 들어 있지 않습니다.', '광고 1개가 받은 한 달 평균 클릭'],
  ['ctr', '광고 클릭률', '0.35%', '광고가 보인 횟수 가운데 클릭된 비율입니다.', '광고를 보고 누른 비율'],
  ['competition', '경쟁 정도', '높음', '광고 경쟁의 세기를 높음·중간·낮음으로 나눈 값입니다. 검색 상위 노출의 난이도가 아닙니다.', '광고 경쟁의 세기'],
  ['adDepth', '광고 노출 깊이', '10', '이 말을 검색했을 때 한 달 평균 함께 보인 광고의 수입니다.', '한 달 평균 함께 보인 광고 수'],
];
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

function sectionHeading(index, id, title, description) {
  return `<div class="mo-kw-section-head">
    <span aria-hidden="true">${index}</span>
    <div><h2 id="mo-kw-${id}-title">${title}</h2><p>${description}</p></div>
  </div>`;
}

function memberTools() {
  const tool = label => `<button type="button" class="mo-btn" data-member-tool aria-describedby="mo-kw-members">${label}<i aria-hidden="true"></i></button>`;
  return `<div class="mo-kw-member-tools">
    <span class="mo-sr" id="mo-kw-members">회원 기능</span>
    <div class="mo-kw-tools mo-kw-notes">
      ${tool('조사 노트에 저장')}
      ${tool('데이터 캡처')}
      <span id="mo-kw-note">무료로 가입하면 저장할 수 있습니다 · 검색량이 함께 기록됩니다</span>
      <span id="mo-kw-join" role="status" aria-live="polite" hidden><span id="mo-kw-join-text">무료로 가입하면 쓸 수 있습니다</span> <a href="/client?signup=1">무료 가입</a></span>
    </div>
    <div class="mo-kw-tools" id="mo-kw-save" hidden>
      ${tool('요약 이미지(PNG)')}
      ${tool('표(CSV) 저장')}
    </div>
  </div>`;
}

function summary() {
  return `<section class="mo-card mo-pad mo-kw-summary" id="mo-kw-summary" hidden>
    <div class="mo-kw-summary-head">
      <h2 id="mo-kw-summary-title" tabindex="-1">핵심 요약</h2>
      <p>아래 블록이 근거입니다 · 줄을 누르면 이동</p>
    </div>
    <a href="#mo-kw-bids"><i>얼마</i><span id="mo-kw-summary-cost"></span></a>
    <a href="#mo-kw-compare" id="mo-kw-alt" hidden><i>대안</i><span id="mo-kw-summary-alt"></span></a>
  </section>`;
}

function market() {
  return `<section aria-labelledby="mo-kw-market-title">
    ${sectionHeading(1, 'market', '얼마나 검색하고, 얼마나 드나', '검색광고 키워드도구 · 월 검색수 · 1위 입찰가 · 한 달 예상 비용 · 광고 노출 깊이 · 모바일 비중')}
    <div class="mo-card mo-pad mo-kw-market">
      <div class="mo-kw-overview">
        <div class="mo-kw-eyebrow">
          <span class="mo-kw-badge">KEYWORD MARKET</span>
          <span class="mo-kw-pill" id="mo-kw-chip">조회 전</span>
        </div>
        <h3 id="mo-kw-title">키워드 시장 분석</h3>
        <p id="mo-kw-path">키워드를 입력하면 월 검색수와 클릭 지표를 표시합니다.</p>
        <div class="mo-kw-value">
          <strong id="mo-kw-volume">조회 후 표시</strong>
          <span id="mo-kw-market-status">분석 대기</span>
        </div>
        <div class="mo-kw-market-basis">검색광고 키워드도구 · 최근 30일 · PC·모바일 합산</div>
      </div>
      <div class="mo-kw-tiles" id="mo-kw-kpis" hidden>
        <div><span>1위 노출 입찰가</span><b id="mo-kw-bid1">—</b><em>모바일 · 클릭당 · 검색광고 추정치</em></div>
        <div><span>한 달 예상 비용</span><b id="mo-kw-cost">—</b><em id="mo-kw-cost-note">1위 노출 기준 · 검색광고 추정치</em></div>
        <div><span id="mo-kw-adDepth-label">광고 노출 깊이</span><b id="mo-kw-adDepth">—</b><em>검색 결과 상단에 붙는 광고 수 · 검색광고</em></div>
        <div><span>모바일 검색 비중</span><b id="mo-kw-mobile-share">—</b><em id="mo-kw-mobile-note">최근 30일 · 검색광고 검색수 기준</em></div>
      </div>
    </div>
  </section>`;
}

function searchTrends() {
  return `<div class="mo-kw-trends" role="group" aria-label="언제·누가 검색하나">
    <a id="mo-kw-trends" href="https://trends.google.com/trends/explore?date=today%205-y&amp;geo=KR" target="_blank" rel="noopener noreferrer">계절 흐름 · 구글 트렌드${icon('external')}</a>
    <a href="https://datalab.naver.com/keyword/trendSearch.naver" target="_blank" rel="noopener noreferrer">연령·성별 · 데이터랩에서 직접 조회${icon('external')}</a>
  </div>`;
}

function bidEstimates() {
  return `<section id="mo-kw-bids" tabindex="-1" aria-labelledby="mo-kw-bids-title">
    ${sectionHeading(2, 'bids', '광고를 건다면 얼마인가', '검색광고 입찰가·예상 실적 API · 같은 계정 키로 호출')}
    <div class="mo-card mo-pad mo-kw-ads">
      <div class="mo-kw-panel">
        <h3>노출 순위별 예상 입찰가 <span class="mo-kw-badge" id="mo-kw-research-state">조회 후 표시</span></h3>
        <p class="mo-kw-why">1위에 붙으려면 클릭당 이 정도 · 모바일 기준.</p>
        <div class="mo-kw-ranks" id="mo-kw-ranks" hidden>
          ${[1, 3, 5].map(rank => `<div><span>${rank}위</span><b id="mo-kw-rank${rank}">—</b></div>`).join('')}
        </div>
        <p id="mo-kw-no-bids" class="mo-kw-note">조회 후 표시</p>
        <div class="mo-kw-tiles">
          <div><span>광고 평균 클릭</span><b id="mo-kw-clicks">—</b><em>광고 1개가 한 달에 받는 평균 클릭 · 검색 클릭 아님</em></div>
          <div><span>광고 클릭률</span><b id="mo-kw-ctr">—</b><em>광고 노출 대비 클릭 비율</em></div>
        </div>
      </div>
      <div class="mo-kw-panel">
        <h3>1위 노출 시 한 달 예상</h3>
        <p class="mo-kw-why">행사 예산의 기준 숫자 · 실제 성과는 소재에 따라 다름.</p>
        <div class="mo-kw-tiles">
          <div><span>예상 클릭</span><b id="mo-kw-expected-clicks">—</b></div>
          <div><span>예상 비용</span><b id="mo-kw-expected-cost">—</b></div>
        </div>
        <p id="mo-kw-bid-note" class="mo-kw-note"></p>
      </div>
    </div>
  </section>`;
}

function comparison() {
  return `<section id="mo-kw-compare" tabindex="-1" aria-labelledby="mo-kw-compare-title">
    ${sectionHeading(3, 'compare', '후보 키워드 비교', '쉼표로 나눠 입력한 키워드를 같은 기준으로 · 최대 5개')}
    <div class="mo-card mo-pad">
      <div class="mo-scroll" tabindex="0" role="region" aria-label="후보 키워드 비교표">
        <table class="mo-kw-compare" aria-labelledby="mo-kw-compare-title" aria-describedby="mo-kw-compare-note">
          <thead><tr>${['키워드', '월 검색수', '모바일 비중', '광고 평균 클릭', '광고 클릭률', '경쟁 정도', '1위 입찰가'].map(label =>
            `<th scope="col">${label}</th>`).join('')}</tr></thead>
          <tbody id="mo-kw-compare-rows"></tbody>
          <tfoot id="mo-kw-single" hidden><tr><td colspan="7">쉼표로 키워드를 더 입력하면 여기서 나란히 비교됩니다 · 최대 5개</td></tr></tfoot>
        </table>
        <p class="mo-kw-compare-note" id="mo-kw-compare-empty">조회하면 입력한 키워드를 나란히 비교합니다 · 쉼표로 최대 5개</p>
      </div>
      <p class="mo-kw-compare-note" id="mo-kw-compare-note">모두 네이버 검색광고 기준 · 광고 평균 클릭·광고 클릭률은 광고 클릭(검색 클릭 아님) · 모바일 비중은 최근 30일 검색수 기준</p>
    </div>
  </section>`;
}

function relatedKeywords() {
  const columns = [
    ['keyword', '키워드'], ['volume', '월 검색수'], ['pcVolume', 'PC'],
    ['mobileVolume', '모바일'], ['clicks', '광고 평균 클릭'], ['ctr', '광고 클릭률'],
  ];
  return `<section aria-labelledby="mo-kw-related-title">
    ${sectionHeading(4, 'related', '연관 키워드', '검색광고 키워드도구 · 정렬 · CSV')}
    <div class="mo-card mo-pad mo-kw-related">
      <div class="mo-kw-related-head">
        <h3>연관 키워드 미리보기</h3>
        <button class="mo-btn" type="button" id="mo-kw-expand" aria-controls="mo-kw-rows" aria-expanded="false" hidden>전체 보기 ↓</button>
      </div>
      <div class="mo-kw-tools" id="mo-kw-sorts" hidden>
        <button type="button" class="mo-btn" data-sort="volume" aria-pressed="true">검색수순</button>
        <button type="button" class="mo-btn" data-sort="keyword" aria-pressed="false">가나다순</button>
        <button type="button" class="mo-btn" data-sort="clicks" aria-pressed="false">클릭순</button>
        <button type="button" class="mo-btn" id="mo-kw-csv">CSV 내보내기</button>
        <button type="button" class="mo-btn" data-member-tool="연관 키워드 조회" aria-describedby="mo-kw-members">경쟁도 · 필터로 보기<i aria-hidden="true"></i></button>
      </div>
      <div class="mo-scroll" tabindex="0" role="region" aria-label="연관 키워드 표">
        <table class="mo-kw-table" aria-labelledby="mo-kw-related-title">
          <thead><tr>${columns.map(([key, label]) =>
            `<th scope="col" data-column="${key}">${key === 'pcVolume' || key === 'mobileVolume' ? label :
              `<button type="button" data-sort="${key}" aria-label="${label} 정렬">${label}</button>`}</th>`).join('')}
          </tr></thead>
          <tbody id="mo-kw-rows"></tbody>
        </table>
      </div>
      <p class="mo-muted" id="mo-kw-no-rows" hidden>연관 키워드가 없습니다.</p>
    </div>
  </section>`;
}

function contentOverview() {
  return `<section id="mo-kw-content" aria-labelledby="mo-kw-content-title">
    ${sectionHeading(5, 'content', '이 키워드로 콘텐츠가 얼마나 있나', '네이버 검색 API 블로그·카페·지식iN · 글 총량과 최근 30일')}
    <div class="mo-card mo-pad mo-kw-content">
      <div class="mo-kw-panel">
        <h3>블로그</h3><p class="mo-kw-why">글이 많을수록 체험단 포화.</p>
        <b id="mo-kw-blog">—</b><p class="mo-kw-note" id="mo-kw-recent">글 총량 · 최근 30일 발행</p>
      </div>
      <div class="mo-kw-panel">
        <h3>카페</h3><p class="mo-kw-why">동호회·커뮤니티 언급.</p>
        <b id="mo-kw-cafe">—</b><p class="mo-kw-note">언급 글 총량</p>
      </div>
      <div class="mo-kw-panel">
        <h3>지식iN</h3><p class="mo-kw-why">소비자가 실제로 묻는 말.</p>
        <b id="mo-kw-kin">—</b><ul id="mo-kw-questions-list" aria-label="최근 질문"></ul>
      </div>
    </div>
  </section>`;
}

function results() {
  return `<div id="mo-kw-results" aria-busy="false">
    <p id="mo-kw-partial" class="mo-kw-partial" tabindex="-1" aria-live="polite" hidden>
      <span id="mo-kw-missing-text"></span>
      <button type="button" class="mo-link" id="mo-kw-again">횟수 쓰지 않고 다시 받기${icon('refresh')}</button>
    </p>
    ${summary()}
    ${market()}
    ${searchTrends()}
    ${bidEstimates()}
    ${comparison()}
    ${relatedKeywords()}
    ${contentOverview()}
    <p class="mo-card mo-kw-cta" id="mo-kw-cta" hidden><span>무료로 가입하면 <span>결과 저장 ·</span> <span>내려받기 ·</span> <span>경쟁도 필터 ·</span> <span>하루 5번 조회</span></span> <a class="mo-btn mo-primary" href="/client?signup=1">무료 가입</a></p>
  </div>`;
}

export function keywordPage() {
  // 도구라는 것을 검색 로봇에 알리는 표식(네이버 가이드 structured-data-software 의 필수 두 칸 + 주소). 화면에는 보이지 않고 노출을 보장하지도 않는다.
  return `<noscript>이 화면은 자바스크립트가 켜져 있어야 움직입니다.</noscript>
  <div class="mo-kw-page">
  <header class="mo-kw-head">
    <p>얼마나 검색하고 광고비는 얼마인지, 그리고 옆 키워드까지 한 번에.</p>
    <span class="mo-card">개별 조회 · 비교 최대 5개</span>
  </header>
  <form id="mo-kw-form" role="search" class="mo-card mo-pad" action="/keyword" method="get" itemscope itemtype="https://schema.org/SoftwareApplication">
    <meta itemprop="name" content="모먼트 인사이트 키워드 조회"><meta itemprop="applicationCategory" content="BusinessApplication"><link itemprop="url" href="https://insight.momentlabs.co.kr/keyword">
    <div class="mo-kw-form-head">
      <h2>키워드 조회</h2>
      <span class="mo-kw-pill" id="mo-kw-help">쉼표로 최대 5개 · 1번으로 셈</span>
      <div id="mo-kw-quota" aria-live="polite">
        <span aria-hidden="true"><i></i><i></i><i></i></span>
        <strong id="mo-kw-left">오늘 3번 남음</strong>
        <a id="mo-kw-more" href="/client?signup=1" hidden>무료 가입하면 하루 5번</a>
      </div>
      <p>네이버 검색광고 기준의 월 검색수·광고 지표와 연관 키워드를 확인합니다.</p>
    </div>
    <div class="mo-kw-search">
      <input class="mo-field" id="mo-kw-query" type="search" name="q" autocomplete="off" aria-label="키워드 입력" aria-describedby="mo-kw-help mo-kw-length" placeholder="키워드 입력 · 쉼표로 최대 5개 비교">
      <button class="mo-btn mo-primary" id="mo-kw-submit" type="submit">조회</button>
    </div>
    <p id="mo-kw-length" role="alert" hidden></p>
    <div class="mo-kw-examples">
      <span class="mo-muted">예시 · 누르면 1번 씁니다</span>
      ${examples.map(word => `<button type="button" data-word="${word}" aria-label="${word} 조회">${word}</button>`).join('')}
    </div>
    ${memberTools()}
    <p id="mo-kw-status" aria-live="polite">키워드를 입력하면(쉼표로 최대 5개) 검색광고 기준 월 검색수와 광고 지표를 확인합니다.</p>
  </form>
  <div class="mo-sr" role="status" aria-live="polite" aria-atomic="true" id="mo-kw-live"></div>
  ${results()}
  <section class="mo-card mo-pad" id="mo-kw-message" aria-live="polite" hidden>
    <div><h2 id="mo-kw-state" tabindex="-1"></h2><p class="mo-muted" id="mo-kw-why"></p></div>
    <div class="mo-kw-actions">
      <button type="button" class="mo-btn" id="mo-kw-action"></button>
      <a class="mo-btn mo-primary" id="mo-kw-signup" href="/client?signup=1">무료 가입</a>
      <a class="mo-btn" id="mo-kw-contact" href="https://pf.kakao.com/_ixoLxfX" target="_blank" rel="noopener noreferrer">도입 문의${icon('external')}</a>
    </div>
  </section>
  </div>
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
