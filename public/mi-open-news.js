(() => {
  'use strict'
  const byId = id => document.getElementById('mo-' + id)
  function el(tag, cls, text) {
    const e = document.createElement(tag)
    if (cls) e.className = cls
    if (text != null) e.textContent = text
    return e
  }
  function spark(slug, name, value, series, rank) {
    const host = byId('preview-' + slug)
    const label = el('div','')
    label.append(el('span','',name), el('strong','',value))
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('aria-hidden','true')
    svg.setAttribute('viewBox','0 0 130 54')
    svg.setAttribute('preserveAspectRatio','none')
    const max = Math.max(...series)
    const min = Math.min(...series)
    const points = series.map((v,i) => {
      const t = (v - min) / (max - min || 1)
      return (i * 126 / (series.length - 1) + 2) + ',' + (rank ? 6 + t * 42 : 45 - t * 39)
    })
    const line = document.createElementNS(svg.namespaceURI,'polyline')
    line.setAttribute('points', points.join(' '))
    if (!rank) {
      const area = document.createElementNS(svg.namespaceURI,'polygon')
      area.setAttribute('points', '2,53 ' + points.join(' ') + ' 128,53')
      svg.append(area)
    }
    // 너비가 늘어나도 마지막 지점은 원형으로 유지한다.
    const end = document.createElementNS(svg.namespaceURI,'path')
    end.setAttribute('d','M' + points[points.length - 1] + 'h0.01')
    svg.append(line, end)
    host.append(label,svg)
  }
  async function previews() {
    try {
      const response = await fetch('/mi-open-sample.json')
      if (!response.ok) return
      const { shopping, aiVisibility } = await response.json()
      const top = shopping[0]
      spark('shopping-rank', top.keyword, top.current + '위', top.ranks.slice().reverse(), true)
      spark('ai-visibility', '구글 검색 노출', aiVisibility.sum.cur.imp.toLocaleString('ko-KR') + '번', aiVisibility.cur.map(row => row.imp), false)
    } catch { /* 자료가 없을 때에도 두 화면으로 가는 링크는 유지한다. */ }
  }

  window.MiNewsBoard.mount({
    top:byId('news-list'), stats:byId('news-stats'), rest:byId('news-rest'),
    url:'/api/public/open-news'
  })
  previews()
})()
