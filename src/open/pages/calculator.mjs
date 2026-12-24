import { faq, icon } from '../shell.mjs';

// Reuse the same input for shared metrics so switching calculators keeps edits.
const inputs = [
  ['sales', '광고로 생긴 매출', '3,000,000', '원'],
  ['spend', '광고비', '1,000,000', '원'],
  ['clicks', '클릭수', '2,000', '회'],
  ['impressions', '노출수', '100,000', '회'],
  ['conversions', '전환수', '100', '건'],
  ['price', '판매가', '50,000', '원'],
  ['cost', '원가', '20,000', '원'],
  ['fee', '수수료', '5,000', '원'],
  ['shipping', '배송비', '5,000', '원']
];

const metrics = [
  ['ROAS', '광고비 대비 매출', 'sales spend', '매출 ÷ 광고비 × 100', '3,000,000원 ÷ 1,000,000원 × 100', '300%'],
  ['CPC', '클릭 한 번의 비용', 'spend clicks', '광고비 ÷ 클릭수', '1,000,000원 ÷ 2,000회', '500원'],
  ['CTR', '보인 횟수 대비 클릭', 'clicks impressions', '클릭수 ÷ 노출수 × 100', '2,000회 ÷ 100,000회 × 100', '2%'],
  ['CPM', '1,000번 보이는 비용', 'spend impressions', '광고비 ÷ 노출수 × 1,000', '1,000,000원 ÷ 100,000회 × 1,000', '10,000원'],
  ['CPA', '전환 한 건의 비용', 'spend conversions', '광고비 ÷ 전환수', '1,000,000원 ÷ 100건', '10,000원'],
  ['마진율', '팔아서 남는 비율', 'price cost fee shipping', '(판매가 − 원가 − 수수료 − 배송비) ÷ 판매가 × 100', '(50,000원 − 20,000원 − 5,000원 − 5,000원) ÷ 50,000원 × 100', '40%', '(5만 − 2만 − 5천 − 5천) ÷ 5만 × 100']
];

const questions = [
  ['손익분기 ROAS는 어떻게 구하나요?', '100을 마진율로 나눕니다. 마진율이 40%라면 손익분기 ROAS는 250%입니다. 이보다 낮으면 판 돈에서 남은 몫보다 광고비가 더 많이 나간 것입니다.'],
  ['CPM 광고와 CPC 광고는 어떻게 견주나요?', 'CPM을 1,000번 보일 때 나오는 클릭수로 나누면 클릭 한 번의 비용이 됩니다. CPM이 10,000원이고 클릭률이 2%라면 1,000번에 20번 클릭되므로 클릭 한 번에 500원입니다.'],
  ['CPC와 CPA는 무엇이 다른가요?', 'CPC는 클릭 한 번에 든 광고비, CPA는 구매·신청 같은 전환 한 건에 든 광고비입니다. CPA는 CPC를 전환율로 나눈 값과 같습니다.']
];

function scenario(value, answer, width, current) {
  return `<div class="mo-calc-row" data-current="${current}">
    <div class="mo-calc-row-label">
      <span data-variable>${value}원</span><span class="mo-calc-now"${current ? '' : ' hidden'}>현재</span>
      <strong data-output>${answer}%</strong>
    </div>
    <svg aria-hidden="true" viewBox="0 0 100 20" preserveAspectRatio="none" width="100%" height="20">
      <rect y="5" width="100" height="10" fill="var(--soft)"/>
      <rect data-bar y="5" width="${width}" height="10"/>
      <line data-threshold x1="69.444" x2="69.444" y1="0" y2="20" stroke="var(--navy)" stroke-width="2" vector-effect="non-scaling-stroke"/>
    </svg>
  </div>`;
}

export function calculatorPage() {
  return `<noscript>이 화면은 자바스크립트가 켜져 있어야 움직입니다.</noscript>
  <section class="mo-card mo-calc" aria-label="광고 지표 계산">
    <div class="mo-calc-switch" role="group" aria-label="계산기 선택">
      ${metrics.map(([name, text, fields], i) => `<button type="button" aria-pressed="${i === 0}" aria-controls="mo-calc-panel"
        data-calc="${name}" data-fields="${fields}"><strong>${name}</strong><span>${text}</span></button>`).join('')}
    </div>
    <div id="mo-calc-panel" class="mo-calc-panel">
      <div class="mo-calc-work">
        <div class="mo-calc-line">
          <h2 id="mo-calc-title">광고비 대비 매출</h2>
          <button type="button" class="mo-btn" id="mo-calc-copy">${icon('copy')}<span>결과 복사</span></button>
        </div>
        <div role="status" aria-atomic="true">
          <div id="mo-calc-result" aria-labelledby="mo-calc-title">300%</div>
          <p id="mo-calc-error" class="mo-muted" hidden></p>
        </div>
        <div id="mo-calc-manual" hidden>
          <label for="mo-calc-value">선택된 결과를 복사해 주세요.</label>
          <input id="mo-calc-value" class="mo-field" type="text" readonly>
        </div>
        <div class="mo-calc-inputs">
          ${inputs.map(([key, label, value, unit], i) => `<div class="mo-calc-input"${i > 1 ? ' hidden' : ''}>
            <div class="mo-calc-name">
              <label for="mo-calc-${key}">${label}</label>
              ${key === 'fee' ? `<div class="mo-calc-units" role="group" aria-label="수수료 단위">
                <button type="button" data-fee-unit="원" aria-pressed="true">원</button>
                <button type="button" data-fee-unit="%" aria-pressed="false" aria-label="판매가의 %">%</button>
              </div>` : ''}
            </div>
            <span class="mo-calc-field">
              <input type="text" id="mo-calc-${key}" inputmode="${unit === '회' ? 'numeric' : 'decimal'}" autocomplete="off" spellcheck="false"
                aria-label="${label} (${unit})" data-key="${key}" data-label="${label}" data-unit="${unit}" value="${value}">
              <span aria-hidden="true">${unit}</span>
            </span>
            <small id="mo-calc-error-${key}" role="status" hidden></small>
          </div>`).join('')}
          <small class="mo-muted" id="mo-calc-vat">부가세 포함 여부를 매출과 맞춰 주세요</small>
        </div>
        <div class="mo-calc-link" id="mo-calc-link">
          <span>손익분기 ROAS <strong id="mo-calc-break">250%</strong></span>
          <button type="button" class="mo-link" id="mo-calc-go"><span>마진율 40% 변경</span>${icon('arrow')}</button>
          <span id="mo-calc-break-note" class="mo-muted" hidden></span>
        </div>
      </div>
      <section class="mo-calc-compare" aria-labelledby="mo-calc-compare-title">
        <div class="mo-calc-line">
          <h2 id="mo-calc-compare-title">매출에 따른 ROAS</h2>
          <span id="mo-calc-marker">손익분기 250%</span>
        </div>
        <div class="mo-calc-bars">
          ${scenario('2,400,000', 240, '66.667', false)}
          ${scenario('3,000,000', 300, '83.333', true)}
          ${scenario('3,600,000', 360, '100', false)}
        </div>
        <p class="mo-muted" id="mo-calc-empty" hidden>입력값을 확인하면 비교 결과가 표시됩니다.</p>
      </section>
    </div>
    <div class="mo-calc-foot">
      <span>${icon('info')}넣은 숫자는 이 화면에서만 계산하고 보내지 않습니다</span>
      <button type="button" id="mo-calc-reset">${icon('refresh')}전체 예시 값 복원</button>
      <span class="mo-sr" role="status" id="mo-calc-status"></span>
    </div>
  </section>
  <section class="mo-card mo-pad mo-calc-formulas">
    <h2 id="mo-calc-formula-title">계산 공식</h2>
    <table aria-labelledby="mo-calc-formula-title">
      <thead><tr><th scope="col">지표</th><th scope="col">공식</th><th scope="col">예시</th></tr></thead>
      <tbody>${metrics.map(([name, , , formula, example, result, compact]) => `<tr>
        <th scope="row">${name}</th><td>${formula}</td>
        <td>${compact ? `<span class="mo-calc-full">${example}</span><span class="mo-calc-short">${compact}</span>` : example} <strong>= ${result}</strong></td>
      </tr>`).join('')}</tbody>
    </table>
    <a class="mo-link" href="/guide/roas-cpc-ctr-cpm">${icon('book')}ROAS·CPC·CTR·CPM 뜻과 계산법${icon('arrow')}</a>
  </section>
  ${faq(questions)}`;
}
