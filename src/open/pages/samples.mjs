import { contact, faq, icon } from '../shell.mjs';

const placeQuestions = [
  ['플레이스 순위는 왜 날마다 달라지나요?', '새 가게가 등록되거나 업체 정보와 리뷰가 바뀌면 보이는 순서도 바뀔 수 있습니다. 하루치 숫자보다 2~4주의 흐름을 보는 편이 정확합니다.'],
  ['어떤 키워드를 추적하면 좋나요?', "'지역 + 업종'처럼 손님이 실제로 찾는 말부터 고릅니다. 키워드 조회에서 월 검색수를 확인하고 2~5개로 좁히면 변화를 읽기 쉽습니다.", true],
  ['순위가 떨어지면 무엇부터 보나요?', '하루 떨어졌다고 바로 고치지 말고 며칠 더 지켜봅니다. 계속 내려가면 영업시간·메뉴·사진 같은 업체 정보가 최신인지, 최근 리뷰가 끊기지 않았는지 확인합니다.']
];

function plot() {
  return `<div id="mo-sample-chart" class="mo-sample-chart"><span>자료를 불러오는 중입니다.</span></div>
    <span id="mo-chart-help" class="mo-sr">좌우 화살표로 날짜를 옮기고 Home과 End로 처음과 마지막 날을 확인하세요.</span>`;
}

// 자료가 들어가기 전에도 실제 카드·그래프·표의 반응형 배치를 그대로 쓴다.
function rankPanel(count) {
  const option = `<div class="mo-track-option mo-card"><strong></strong><span class="mo-track-current"></span><span></span><svg aria-hidden="true"></svg></div>`;
  const stats = Array.from({ length: 4 }, (_, i) =>
    `<div><dt></dt><dd>${i === 2 ? '<small></small>' : ''}</dd></div>`).join('');
  return `<div id="mo-track-list" class="mo-track-list" role="group" aria-label="추적 키워드">${option.repeat(count)}</div>
    <section class="mo-card mo-sample-panel" aria-labelledby="mo-track-name">
      <header class="mo-sample-heading">
        <h2 id="mo-track-name"></h2>
        <span class="mo-sample-period" id="mo-track-period"></span>
      </header>
      <dl id="mo-track-stats" class="mo-track-stats">${stats}</dl>
      <div class="mo-sample-legend">
        <span id="mo-track-keyword"></span>
        <span id="mo-track-others">${'<span></span>'.repeat(count - 1)}</span>
        <span id="mo-track-absence" hidden></span>
      </div>
      ${plot()}
    </section>
    <section class="mo-card mo-track-table" aria-labelledby="mo-track-heading">
      <header>
        <h2 id="mo-track-heading">날짜별 순위</h2>
        <button class="mo-link" type="button" id="mo-track-expand" aria-expanded="false" aria-controls="mo-track-older">
          <span>날짜 모두 보기</span> ${icon('chevron')}
        </button>
      </header>
      <ol id="mo-track-older" hidden></ol>
      <ol id="mo-track-days">${'<li><span></span><strong></strong></li>'.repeat(7)}</ol>
    </section>`;
}

function aiPanel() {
  const metric = '<div class="mo-ai-metric"><span></span><strong></strong><span></span></div>';
  const rows = (count, columns) => `<tr><td colspan="${columns}"></td></tr>`.repeat(count);
  return `<div class="mo-sample-heading">
      <strong id="mo-ai-site"></strong>
      <span class="mo-sample-period" id="mo-ai-period"></span>
    </div>
    <section class="mo-card mo-sample-panel" aria-label="구글 검색과 AI 노출 추이">
      <div class="mo-ai-strip">
        <section>
          <header><h2>구글 검색</h2><span>서치콘솔</span><span id="mo-ai-compare"></span></header>
          <div id="mo-ai-metrics" class="mo-ai-metrics" role="group" aria-label="그래프 지표">${metric.repeat(4)}</div>
        </section>
        <section>
          <header><h2>구글 AI 개요·AI 모드</h2></header>
          <div id="mo-ai-part" class="mo-ai-metrics">${metric.repeat(2)}</div>
        </section>
      </div>
      <div class="mo-sample-legend"><span>구글 검색</span><span class="mo-ai-breakdown">그중 AI 개요·AI 모드</span></div>
      ${plot()}
    </section>
    <div class="mo-ai-lists">
      <section class="mo-card mo-pad">
        <h2 id="mo-queries-heading">사람들이 구글에 검색한 말</h2>
        <table class="mo-sample-table" aria-labelledby="mo-queries-heading">
          <thead><tr><th scope="col">검색어</th><th scope="col">노출</th><th scope="col">클릭</th><th scope="col">평균 순위</th></tr></thead>
          <tbody id="mo-ai-queries">${rows(7, 4)}</tbody>
        </table>
      </section>
      <section class="mo-card mo-pad">
        <h2 id="mo-pages-heading">AI 개요·AI 모드에 많이 나온 페이지</h2>
        <table class="mo-sample-table" aria-labelledby="mo-pages-heading">
          <thead><tr><th scope="col">페이지</th><th scope="col">노출</th><th scope="col">클릭</th></tr></thead>
          <tbody id="mo-ai-pages">${rows(4, 3)}</tbody>
        </table>
      </section>
    </div>`;
}

export function samplePage(slug) {
  const ai = slug === 'ai-visibility';
  const shop = slug === 'shopping-rank';
  const prompt = ai ? '먼저 써 보고 싶다면' : shop ? '내 상품으로 보려면' : '내 매장으로 보려면';
  const reading = ai
    ? `<p>구글 검색 숫자 안에 AI 개요·AI 모드 숫자가 들어 있습니다. 두 숫자를 더하지 않습니다.</p>
       <p>AI에게 한 질문 하나하나는 구글이 제공하지 않습니다. 비슷한 질문을 묶은 자료는 2026년 12월부터 일부 사이트에 열리고 있습니다.</p>
       <a class="mo-link" href="/guide/aeo-geo">AEO·GEO 준비하는 법 ${icon('arrow')}</a>`
    : shop
      ? `<p>키워드마다 상품의 순위를 날짜별로 기록합니다. 광고를 뺀 상위 300개 안에서 찾고, 300위 밖이면 '순위권 밖'으로 남깁니다.</p>
         <p>순위가 오른 날과 상품명·가격을 바꾼 날을 견주면 무엇이 통했는지 알 수 있습니다.</p>
         <a class="mo-link" href="/guide/naver-shopping-rank-tracking">네이버 쇼핑 순위 추적 안내 ${icon('arrow')}</a>`
      : `<p>'강남역 필라테스'처럼 손님이 찾는 말마다 매장의 순위를 날짜별로 기록합니다.</p>
         <p>하루 순위 하나보다 30일의 흐름을 보는 것이 좋습니다. 같은 날에도 순위는 조금씩 움직입니다.</p>`;
  return `<noscript>자료를 보려면 자바스크립트를 켜 주세요.</noscript>
      <div class="mo-sr" id="mo-sample-loading" role="status" hidden>
        <span>자료를 불러오는 중입니다.</span>
        <button class="mo-btn" type="button" id="mo-sample-retry" hidden>${icon('refresh')} 다시 불러오기</button>
      </div>
      <div class="mo-stack mo-sample-data" id="mo-sample-data" aria-busy="true" inert>${ai ? aiPanel() : rankPanel(shop ? 4 : 3)}</div>
      <section class="mo-card mo-pad mo-sample-notes">
        <h2>이 화면에서 보는 것</h2>
        ${reading}
      </section>
      ${slug === 'place-rank' ? faq(placeQuestions) : ''}
      <div class="mo-sample-contact"><div><span>예시 자료입니다 · ${prompt}</span> ${contact()}</div></div>`;
}
