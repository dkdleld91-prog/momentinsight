(() => {
  'use strict';
  const app = document.querySelector('.mo-calc');
  if (!app) return;
  const part = name => app.querySelector('#mo-calc-' + name);
  const choices = [...app.querySelectorAll('[data-calc]')];
  const feeUnits = [...app.querySelectorAll('[data-fee-unit]')];
  const fields = [...app.querySelectorAll('input[data-key]')];
  const byKey = Object.fromEntries(fields.map(field => [field.dataset.key, field]));
  const rows = [...app.querySelectorAll('.mo-calc-row')];
  const bars = app.querySelector('.mo-calc-bars');
  const digits = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 2 });
  const counts = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 10 });
  const format = (number, unit) => {
    if (number === null) return '–';
    if (number > 0 && number < 0.01) return '< 0.01' + unit;
    if (number < 0 && number > -0.01) return '> -0.01' + unit;
    return digits.format(number) + unit;
  };

  const calculators = {
    ROAS: { unit: '%', vary: 'sales', divisor: 'spend', calc: v => v.sales / v.spend * 100 },
    CPC: { unit: '원', vary: 'clicks', divisor: 'clicks', calc: v => v.spend / v.clicks },
    CTR: { unit: '%', vary: 'clicks', divisor: 'impressions', calc: v => v.clicks / v.impressions * 100 },
    CPM: { unit: '원', vary: 'impressions', divisor: 'impressions', calc: v => v.spend / v.impressions * 1000 },
    CPA: { unit: '원', vary: 'conversions', divisor: 'conversions', calc: v => v.spend / v.conversions },
    마진율: {
      unit: '%', vary: 'price', divisor: 'price',
      calc: v => {
        const fee = v.feeBasis && v.feeBasis.price === v.price ? v.feeBasis.원
          : v.feeUnit === '%' ? v.price * v.fee / 100 : v.fee;
        const net = v.price - v.cost - fee - v.shipping;
        return Math.abs(net) < 1e-8 ? 0 : net / v.price * 100;
      }
    }
  };

  let active = choices[0];
  let version = 0;
  let copyTimer;
  let feeBasis;
  const grouped = /^-?\d{1,3}(?:,\d{3})+(?:\.\d*)?$/;

  // Keep the caret next to the same digit even when grouping changes mid-edit.
  function group(field, editingGrouped) {
    // Regroup edits to existing separators, but never silently fix a malformed paste.
    if (!editingGrouped && field.value.includes(',') && !grouped.test(field.value)) return;
    const raw = field.value.replace(/,/g, '');
    if (!/^-?\d*(?:\.\d*)?$/.test(raw)) return;
    const before = field.value.slice(0, field.selectionStart).replace(/,/g, '').length;
    const [whole, decimal] = raw.split('.');
    const next = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') +
      (decimal === undefined ? '' : '.' + decimal);
    if (next === field.value) return;
    let caret = 0;
    for (let n = 0; n < before && caret < next.length; caret++) {
      if (next[caret] !== ',') n++;
    }
    field.value = next;
    field.setSelectionRange(caret, caret);
  }

  // Leave the text intact during IME composition so "1억 2,500만" can be typed in stages.
  function expand(raw) {
    const powers = { 천억: 11, 백억: 10, 십억: 9, 억: 8, 천만: 7, 백만: 6, 십만: 5, 만: 4, 천: 3, 백: 2, 십: 1, '': 0 };
    const term = /(\d+(?:\.\d+)?|\.\d+)([십백천]?[만억]|[십백천]|$)/gy;
    let previous = Infinity;
    let value = 0;
    while (term.lastIndex < raw.length) {
      const part = term.exec(raw);
      if (!part || powers[part[2]] >= previous) return raw;
      previous = powers[part[2]];
      value += Number(part[1] + 'e' + previous);
    }
    return String(value);
  }

  function read(field) {
    const { label, unit } = field.dataset;
    const text = field.value.trim();
    const mark = text.startsWith('₩') && unit !== '원' ? '원' : text.match(/[원%회건]$/)?.[0];
    if (mark && mark !== unit) {
      const switchTo = field === byKey.fee && (mark === '%' || mark === '원') ? mark : null;
      const error = switchTo ? (mark === '%' ? '단위를 %로 바꿔 주세요' : '단위를 원으로 바꿔 주세요')
        : label + ' 단위는 ' + unit + '입니다.';
      return { error, inline: true, switchTo };
    }
    let raw = text.replace(/^₩\s*/, '').replace(/\s*[원%회건]$/, '');
    if (!raw) return { error: label + ' 값을 입력해 주세요.' };
    if (raw.startsWith('-')) return { error: label + ' 값에 음수를 쓸 수 없습니다.' };
    if (/[\d.]\s+[\d.]/.test(raw) || (raw.includes(',') && raw.split(/[십백천만억]/).some(n => n.includes(',') && !grouped.test(n.trim())))) {
      return { error: '숫자를 확인해 주세요', inline: true };
    }
    raw = raw.replace(/,/g, '');
    if (/[십백천만억]/.test(raw)) raw = expand(raw.replace(/\s+/g, ''));
    if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(raw)) return { error: label + ' 값을 숫자로 입력해 주세요.' };
    if (unit === '회' && raw.includes('.')) return { error: label + ' 값은 정수로 입력해 주세요.' };
    const value = field === byKey.fee && feeBasis ? feeBasis[unit] : Number(raw);
    if (unit === '%' && value > 100) return { error: '수수료율을 확인해 주세요', inline: true };
    if (value > Number.MAX_SAFE_INTEGER) return { error: label + ' 값이 너무 큽니다.' };
    if ((unit === '원' || unit === '%') && (raw.split('.')[1] || '').length > 2) {
      return { error: label + ' 값은 소수 둘째 자리까지 입력해 주세요.' };
    }
    return { value };
  }

  function compare(values, metric, breakEven, badInput) {
    const { vary: axis, divisor, unit, calc } = calculators[metric];
    // A zero ad spend would give three identical costs for any divisor.
    const vary = axis === divisor && values.spend === 0 && metric !== '마진율' ? 'spend' : axis;
    const { unit: inputUnit, label } = byKey[vary].dataset;
    part('compare-title').textContent = (vary === 'sales' ? '매출' : label) + '에 따른 ' + metric;
    part('marker').hidden = true;
    bars.hidden = badInput;
    part('empty').hidden = !badInput;
    if (badInput) return;

    // Click and impression counts stay whole. At zero or one, compare upwards if needed.
    const current = values[vary];
    const scale = inputUnit === '원' && !Number.isInteger(current) ? 100 : 1;
    const base = Math.round(current * scale);
    const fromZero = vary === 'sales' ? values.spend : vary === 'clicks'
      ? values.impressions * 0.01 : Number(byKey.spend.defaultValue.replace(/,/g, '')) * 0.2;
    const step = Math.max(1, Math.round(base === 0 ? fromZero : base * 0.2));
    let first = base - step >= (vary === divisor ? 1 : 0) ? base - step : base;
    if (metric === 'CTR' && base + step > values.impressions) first = Math.max(0, base - 2 * step);
    const variants = vary === 'conversions'
      ? [current * 0.8, current, current * 1.2]
      : rows.map((_, i) => (first + i * step) / scale).filter(v => metric !== 'CTR' || v <= values.impressions);
    const results = variants.map(value => calc({ ...values, [vary]: value }));
    const mark = metric === 'ROAS' ? breakEven : null;
    const min = Math.min(0, ...results);
    const max = Math.max(0, mark || 0, ...results);
    const x = n => (n - min) / (max - min || 1) * 100;
    if (mark !== null) {
      part('marker').textContent = '손익분기 ' + format(mark, '%');
      part('marker').hidden = false;
    }
    rows.forEach((row, i) => {
      row.hidden = i >= variants.length;
      if (row.hidden) return;
      const selected = variants[i] === current;
      row.dataset.current = String(selected);
      row.querySelector('.mo-calc-now').hidden = !selected;
      row.querySelector('[data-variable]').textContent = vary === 'conversions'
        ? counts.format(variants[i]) + inputUnit : format(variants[i], inputUnit);
      row.querySelector('[data-output]').textContent = format(results[i], unit);
      const bar = row.querySelector('[data-bar]');
      bar.setAttribute('x', Math.min(x(0), x(results[i])));
      bar.setAttribute('width', Math.abs(x(results[i]) - x(0)));
      const line = row.querySelector('[data-threshold]');
      line.setAttribute('display', mark === null ? 'none' : 'inline');
      line.setAttribute('x1', x(mark || 0));
      line.setAttribute('x2', x(mark || 0));
    });
  }

  function render() {
    version++;
    clearTimeout(copyTimer);
    part('copy').querySelector('span').textContent = '결과 복사';
    part('manual').hidden = true;
    part('status').textContent = '';
    const metric = active.dataset.calc;
    const { divisor, calc, unit } = calculators[metric];
    const keys = active.dataset.fields.split(' ');
    const values = { feeUnit: byKey.fee.dataset.unit, feeBasis };
    part('vat').hidden = !['ROAS', 'CPC', 'CPA'].includes(metric);
    const errors = new Map();
    for (const field of fields) {
      const key = field.dataset.key;
      const visible = keys.includes(key);
      field.closest('.mo-calc-input').hidden = !visible;
      const parsed = read(field);
      values[key] = parsed.value;
      const reason = parsed.error || (key === divisor && parsed.value === 0
        ? field.dataset.label + ' 값이 0이면 나눌 수 없습니다.' : '');
      if (visible && reason) errors.set(key, { reason, inline: parsed.inline });
    }
    if (metric === 'CTR' && values.clicks > values.impressions) {
      errors.set('clicks', { reason: '클릭수가 노출수보다 많습니다. 숫자를 확인해 주세요.' });
    }

    const error = [...errors.values()].find(issue => !issue.inline);
    const invalid = errors.size > 0;
    for (const field of fields) {
      const key = field.dataset.key;
      const detail = part('error-' + key);
      const issue = errors.get(key);
      detail.hidden = !issue?.inline;
      detail.textContent = issue === error ? '' : issue?.reason || '';
      if (issue) {
        field.setAttribute('aria-invalid', 'true');
        field.setAttribute('aria-describedby', issue === error ? 'mo-calc-error' : detail.id);
      } else {
        field.removeAttribute('aria-invalid');
        if (key === 'spend' && !part('vat').hidden) field.setAttribute('aria-describedby', 'mo-calc-vat');
        else field.removeAttribute('aria-describedby');
      }
    }
    const marginAvailable = values.price > 0 && [values.cost, values.fee, values.shipping].every(Number.isFinite);
    const margin = marginAvailable ? calculators.마진율.calc(values) : null;
    // Margin is expressed in percentage points (40 -> 0.40 -> 250%).
    const breakEven = margin > 0 ? 100 / (margin / 100) : null;
    part('title').textContent = active.querySelector('span').textContent;
    part('result').textContent = format(invalid ? null : calc(values), unit);
    part('error').hidden = !error;
    part('error').textContent = error?.reason || '';
    part('copy').disabled = invalid;
    part('link').hidden = metric !== 'ROAS' && metric !== '마진율';
    part('break').textContent = format(breakEven, '%');
    part('break-note').hidden = invalid || breakEven !== null;
    part('break-note').textContent = marginAvailable
      ? '마진율이 0% 이하면 손익분기 ROAS를 구할 수 없습니다.'
      : '마진율 계산기의 입력값을 확인해 주세요.';
    part('go').querySelector('span').textContent = metric === '마진율'
      ? 'ROAS 계산하기' : '마진율 ' + format(margin, '%') + ' 변경';
    compare(values, metric, breakEven, invalid);
  }

  function choose(button) {
    active = button;
    for (const option of choices) option.setAttribute('aria-pressed', String(option === button));
    render();
  }
  function setFeeUnit(unit) {
    const field = byKey.fee;
    field.dataset.unit = unit;
    field.setAttribute('aria-label', unit === '%' ? '수수료 (판매가의 %)' : '수수료 (원)');
    field.nextElementSibling.textContent = unit;
    for (const button of feeUnits) button.setAttribute('aria-pressed', String(button.dataset.feeUnit === unit));
  }
  for (const button of feeUnits) button.addEventListener('click', () => {
    const unit = button.dataset.feeUnit;
    if (byKey.fee.dataset.unit === unit) return;
    const { value: fee, switchTo } = read(byKey.fee);
    const { value: price } = read(byKey.price);
    // Only round the display. Reuse both exact equivalents while the sale price is unchanged.
    if (price > 0 && (fee !== undefined || feeBasis?.price === price)) {
      if (feeBasis?.price !== price) {
        feeBasis = unit === '%' ? { price, 원: fee, '%': fee / price * 100 }
          : { price, 원: fee * price / 100, '%': fee };
      }
      byKey.fee.value = digits.format(feeBasis[unit]);
    } else {
      feeBasis = undefined;
      if (!(price > 0 && switchTo === unit)) byKey.fee.value = '';
    }
    setFeeUnit(unit);
    render();
  });
  for (const button of choices) button.addEventListener('click', () => choose(button));
  for (const field of fields) {
    const normalizeAmount = () => {
      if (!/[십백천만억₩원%회건]/.test(field.value)) return;
      const { value } = read(field);
      if (value !== undefined) field.value = counts.format(value);
    };
    let editingGrouped = false;
    field.addEventListener('beforeinput', event => {
      editingGrouped = grouped.test(field.value) && (event.inputType?.startsWith('delete') ||
        (event.inputType === 'insertText' && /^\d$/.test(event.data)));
      const pos = field.selectionStart;
      if (event.inputType === 'deleteContentForward' && pos === field.selectionEnd && field.value[pos] === ',') {
        field.setSelectionRange(pos, pos + 2);
      }
    });
    field.addEventListener('input', event => {
      if (field === byKey.fee) feeBasis = undefined;
      if (!event.isComposing) {
        if (event.inputType === 'insertFromPaste') normalizeAmount();
        group(field, editingGrouped);
        render();
      }
      editingGrouped = false;
    });
    field.addEventListener('compositionend', () => { group(field); render(); });
    field.addEventListener('blur', normalizeAmount);
  }
  part('go').addEventListener('click', () => {
    const target = active.dataset.calc === 'ROAS' ? '마진율' : 'ROAS';
    choose(choices.find(button => button.dataset.calc === target));
    active.focus();
  });
  part('reset').addEventListener('click', () => {
    feeBasis = undefined;
    setFeeUnit('원');
    for (const field of fields) field.value = field.defaultValue;
    render();
    part('status').textContent = '전체 예시 값을 복원했습니다.';
  });
  part('copy').addEventListener('click', async () => {
    const snapshot = version;
    const result = active.dataset.calc + ' ' + part('result').textContent;
    try {
      await navigator.clipboard.writeText(result);
      if (version !== snapshot) return;
      clearTimeout(copyTimer);
      part('status').textContent = '결과를 복사했습니다.';
      part('copy').querySelector('span').textContent = '복사 완료';
      copyTimer = setTimeout(() => {
        part('copy').querySelector('span').textContent = '결과 복사';
        part('status').textContent = '';
      }, 1800);
    } catch {
      if (version !== snapshot) return;
      part('manual').hidden = false;
      part('value').value = result;
      part('value').focus();
      part('value').select();
    }
  });
  render();
})();
