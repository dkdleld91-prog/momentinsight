(() => {
  'use strict';

  const host = document.getElementById('mo-sample-chart');
  if (!host) return;
  const clamp = (n, min, max) => Math.min(max, Math.max(min, n));
  let plot, index, left, right, cursor, show, active = false;

  function svg(name, attrs = {}, text) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', name);
    for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
    if (text != null) el.textContent = text;
    return el;
  }

  // Keep the last values readable even when several keywords finish one place apart.
  function rankLabels(scene, series, end, y, right, bottom, paint, showNames) {
    const labels = series.map(({ values }, s) => ({ value: values[end], s }))
      .filter(row => row.value > 0).sort((a, b) => a.value - b.value);
    const gap = showNames ? 21 : 18;
    const dotX = right + (showNames ? 29 : 20);
    let next = 10;
    labels.forEach((row, i) => {
      const point = y(row.value);
      const center = clamp(point, next, bottom - (labels.length - 1 - i) * gap);
      next = center + gap;
      const name = showNames ? series[row.s].name + ' ' : '';
      scene.append(
        svg('line', { x1: right + 5, x2: dotX - 6, y1: point, y2: center, stroke: '#CDD4DE', 'stroke-width': 1 }),
        svg('circle', { cx: dotX, cy: center, r: 3.5, fill: paint[row.s] }),
        svg('text', { x: dotX + 8, y: center + 4, 'font-weight': row.s ? 600 : 700,
          fill: row.s ? 'var(--muted)' : 'var(--ink)' }, name + row.value + '위')
      );
    });
  }

  function render() {
    if (!plot || !host.clientWidth) return;
    const { dates, series, unit } = plot;
    const rank = unit === '위';
    const paint = rank ? series.map(item => 'var(--track-' + item.track + ')') : ['var(--blue)', '#0F9488'];
    const hasOutside = rank && series.some(item => item.values.includes(0));
    const end = dates.length - 1;
    const w = host.clientWidth;
    const h = host.clientHeight;
    const showNames = rank && w >= 900;
    left = hasOutside ? 59 : rank ? 44 : 32;
    right = w - (showNames ? 188 : rank ? 60 : 21);
    const top = 14, bottom = h - (hasOutside ? 67 : 35);
    const outside = bottom + 25;
    const max = Math.max(1, ...series.flatMap(item => item.values).filter(Number.isFinite));
    const step = [1, 2, 5, 10, 15, 20, 25, 50, 100].find(s => s * 5 >= max) || Math.ceil(max / 5);
    const ceil = Math.max(step * 3, Math.ceil(max / step) * step);
    const x = i => left + i / end * (right - left);
    const y = v => top + (bottom - top) * (rank ? (v - 1) / (ceil - 1) : 1 - v / ceil);
    const defined = v => Number.isFinite(v) && (!rank || v > 0);
    const label = v => !Number.isFinite(v) ? '자료 없음' : rank && v === 0 ? '300위 밖' : v + unit;
    const scene = svg('svg', { viewBox: '0 0 ' + w + ' ' + h, 'aria-hidden': 'true' });

    const ticks = [rank ? 1 : 0];
    for (let v = step; v <= ceil; v += step) if (v > ticks[0]) ticks.push(v);
    for (const value of ticks) {
      scene.append(
        svg('line', { x1: left, x2: right, y1: y(value), y2: y(value), stroke: 'var(--line)',
          'stroke-dasharray': y(value) === bottom ? 'none' : '3 3' }),
        svg('text', { x: left - 9, y: y(value) + 4, 'text-anchor': 'end' }, value + (rank ? '위' : ''))
      );
    }
    const interval = rank ? end / (w < 400 ? 2 : w < 650 ? 3 : 5) : 7;
    for (let i = end % interval; i <= end; i += interval) {
      scene.append(svg('text', { x: x(i), y: h - 7, 'text-anchor': 'middle' }, dates[i].slice(5).replace('-', '.')));
    }
    if (hasOutside) {
      scene.append(
        svg('rect', { x: left - 6, y: outside - 11, width: right - left + 12, height: 22, rx: 4, fill: 'var(--soft)' }),
        svg('text', { x: left - 9, y: outside + 4, 'text-anchor': 'end', 'letter-spacing': '-.04em' }, '300위 밖')
      );
    }

    // All rank lines share a scale. Paint the selected one last, above any overlap.
    const order = series.map((_, i) => i);
    if (rank) order.reverse();
    order.forEach(s => {
      const { values } = series[s];
      // Draw each run separately. A non-ranking observation has no numeric Y coordinate.
      let run = [];
      const finish = () => {
        if (!run.length) return;
        if (!rank) {
          scene.append(svg('polygon', {
            points: run.join(' ') + ' ' + right + ',' + bottom + ' ' + left + ',' + bottom,
            fill: paint[s], 'fill-opacity': s ? 0.18 : 0.07
          }));
        }
        scene.append(svg('polyline', { points: run.join(' '), fill: 'none', stroke: paint[s],
          'stroke-width': rank ? (s ? 1.5 : 2.75) : 2, 'stroke-opacity': rank && s ? 0.45 : 1,
          'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
        run = [];
      };
      values.forEach((value, i) => {
        if (!defined(value)) return finish();
        run.push(x(i) + ',' + y(value));
      });
      finish();
      values.forEach((value, i) => {
        if (rank && value === 0) {
          scene.append(svg('circle', { cx: x(i), cy: outside, r: Math.min(3.5, (right - left) / end * .35),
            fill: 'white', stroke: paint[s], 'stroke-width': 1.5 }));
        }
        if (!defined(value)) return;
        if (i === end || (rank && (!defined(values[i - 1]) || !defined(values[i + 1])))) {
          scene.append(svg('circle', { cx: x(i), cy: y(value), r: rank && i === end ? 5 : 3.5, fill: paint[s], stroke: 'white' }));
        }
      });
    });
    if (rank) rankLabels(scene, series, end, y, right, bottom, paint, showNames);

    cursor = svg('g');
    scene.append(cursor);
    host.replaceChildren(scene);
    show = (i, visible, pointerY) => {
      index = clamp(i, 0, end);
      active = visible;
      const date = dates[index].replace(/-/g, '.');
      const values = series.map(item => item.values[index]);
      host.setAttribute('aria-valuenow', index + 1);
      host.setAttribute('aria-valuetext', [date, ...series.map((item, n) => item.name + ' ' + label(values[n]))].join(', '));
      cursor.replaceChildren();
      if (!visible) return;
      const cx = x(index);
      let nearest = 0;
      if (rank && Number.isFinite(pointerY)) {
        let distance = Infinity;
        values.forEach((v, n) => {
          if (v === null) return;
          const gap = Math.abs(pointerY - (v === 0 ? outside : y(v)));
          if (gap < distance) {
            nearest = n;
            distance = gap;
          }
        });
      }
      cursor.append(svg('line', { x1: cx, x2: cx, y1: top, y2: hasOutside ? outside : bottom,
        stroke: 'var(--muted)', 'stroke-dasharray': '3 3' }));
      order.forEach(n => {
        const v = values[n];
        if (rank && v === 0) cursor.append(svg('circle', { cx, cy: outside, fill: 'white',
          r: n === nearest ? 5 : 4, stroke: paint[n], 'stroke-width': 2 }));
        if (defined(v)) cursor.append(svg('circle', { cx, cy: y(v), fill: paint[n],
          r: rank && n === nearest ? 5 : 4, stroke: 'white', 'stroke-width': 1.5 }));
      });
      const width = Math.min(208, w - 4);
      const height = rank ? 32 + 23 * series.length : 84;
      const tx = clamp(cx < w / 2 ? cx + 12 : cx - width - 12, 2, w - width - 2);
      const ty = defined(values[nearest]) && y(values[nearest]) < (top + bottom) / 2 ? bottom - height - 6 : top + 6;
      const box = svg('g', { transform: 'translate(' + tx + ' ' + ty + ')' });
      box.append(svg('rect', { width, height, rx: 8, fill: 'white', stroke: '#cdd4de' }),
        svg('text', { x: 12, y: 21 }, date));
      series.forEach((item, n) => {
        const yy = 44 + n * 23;
        if (rank) {
          if (n === nearest) box.append(svg('rect', { x: 5, y: yy - 15, width: width - 10, height: 22, rx: 4, fill: 'var(--wash)' }));
          box.append(svg('circle', { cx: 15, cy: yy - 4, r: 3, fill: paint[n] }));
        }
        box.append(svg('text', { x: rank ? 25 : 12, y: yy, fill: rank && n === nearest ? 'var(--ink)' : 'var(--muted)' }, item.name),
          svg('text', { x: width - 12, y: yy, 'text-anchor': 'end', 'font-weight': 700, fill: 'var(--ink)' }, label(values[n])));
      });
      cursor.append(box);
    };
    show(index, active);
  }

  host.addEventListener('mo:plot', event => {
    plot = event.detail;
    index = plot.dates.length - 1;
    active = false;
    host.tabIndex = 0;
    host.setAttribute('role', 'slider');
    host.setAttribute('aria-label', plot.title);
    host.setAttribute('aria-describedby', 'mo-chart-help');
    host.setAttribute('aria-valuemin', 1);
    host.setAttribute('aria-valuemax', index + 1);
    render();
  });

  function point(event) {
    if (!show) return;
    const bounds = host.getBoundingClientRect();
    const fraction = (event.clientX - bounds.left - left) / (right - left);
    show(Math.round(fraction * (plot.dates.length - 1)), true, event.clientY - bounds.top);
  }
  host.addEventListener('pointerdown', point);
  host.addEventListener('pointermove', point);
  host.addEventListener('pointerleave', event => {
    if (event.pointerType === 'mouse' && show) show(index, false);
  });
  host.addEventListener('focus', () => { if (!active) show(index, true); });
  host.addEventListener('blur', () => show(index, false));
  host.addEventListener('keydown', event => {
    const keys = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: 1, ArrowDown: -1, PageUp: 7, PageDown: -7,
      Home: -index, End: plot.dates.length - 1 - index, Escape: 0 };
    if (!(event.key in keys)) return;
    event.preventDefault();
    show(index + keys[event.key], event.key !== 'Escape');
  });
  if ('ResizeObserver' in window) new ResizeObserver(render).observe(host);
  else window.addEventListener('resize', render);
})();
