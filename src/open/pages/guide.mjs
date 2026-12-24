import { escapeHtml as esc, faq, icon } from '../shell.mjs'

const topics = [
  ['키워드','search'], ['순위','shopping'], ['검색광고','calculator'], ['광고 지표','chart'], ['AI 검색','ai']
]

export function guideList(guides) {
  return `<div class="mo-card mo-guides">${topics.map(([category, glyph]) => {
    const group = guides.filter(g => g.category === category)
    if (!group.length) return ''
    return `<section class="mo-guide-group">
      <h2 class="mo-guide-topic">${icon(glyph)}${esc(category)}</h2>
      <div>${group.map(g => `<a class="mo-guide-row" href="/guide/${esc(g.slug)}">
        <div><h3>${esc(g.title)}</h3><p>${esc(g.summary || g.description)}</p></div>${icon('arrow')}
      </a>`).join('')}</div>
    </section>`
  }).join('')}</div>`
}

function block({ type, text, items, head, rows }) {
  switch (type) {
    case 'p': return `<p>${esc(text)}</p>`
    case 'note': return `<aside class="mo-guide-note">${icon('info')}<p>${esc(text)}</p></aside>`
    case 'ul':
    case 'ol': return `<${type}>${items.map(t => `<li>${esc(t)}</li>`).join('')}</${type}>`
    case 'table': return `<table${head.length > 2 ? ' class="mo-guide-wide"' : ''}>
      <thead><tr>${head.map(t => `<th scope="col">${esc(t)}</th>`).join('')}</tr></thead>
      <tbody>${rows.map(([key, ...cells]) => `<tr><th scope="row">${esc(key)}</th>${cells.map((t, i) =>
        `<td data-label="${esc(head[i + 1])}">${esc(t)}</td>`).join('')}</tr>`).join('')}</tbody>
    </table>`
    default: throw new Error('알 수 없는 가이드 본문 형식 ' + type)
  }
}

function links(title, rows, sources = false) {
  if (!rows.length) return ''
  const items = rows.map(({ href, url, label }) => {
    const address = sources ? url : href
    if (!(sources ? /^https?:\/\//i : /^\/[a-z0-9-]/i).test(address)) throw new Error('가이드 링크 확인 필요')
    const attrs = sources ? ' target="_blank" rel="noopener noreferrer"' : ''
    return `<a href="${esc(address)}"${attrs}>
      ${esc(label)}${icon(sources ? 'external' : 'arrow')}</a>`
  }).join('')
  if (sources) return `<details class="mo-card mo-guide-links mo-sources">
    <summary>${title} ${rows.length}개${icon('chevron')}</summary>${items}
  </details>`
  return `<section class="mo-card mo-guide-links"><h2>${title}</h2>${items}</section>`
}

export function guideArticle(guide, articles = new Map()) {
  const { category, date, lead, sections, faq: questions, related, sources } = guide
  const toc = `<ol>${sections.map(({ h2 }, i) =>
    `<li><a href="#mo-section-${i + 1}">${esc(h2)}</a></li>`).join('')}</ol>`
  const slugs = guide.seeAlso || [...articles.keys()].filter(slug => slug !== guide.slug).slice(0, 2)
  const seeAlso = slugs.map(slug => articles.get(slug))
    .filter(g => g && g.slug !== guide.slug)
    .map(g => ({ href:'/guide/' + g.slug, label:g.title }))

  return `<article class="mo-article">
    <div class="mo-article-meta">
      <a class="mo-link" href="/guide">${icon('arrow')}마케팅 가이드</a>
      <span>${esc(category)}</span>
      ${date ? `<time datetime="${esc(date)}">${esc(date.replaceAll('-', '.'))}</time>` : ''}
    </div>
    <div class="mo-card mo-prose">
      <p class="mo-answer">${esc(lead)}</p>
      <details class="mo-toc mo-toc-mobile">
        <summary>이 글의 차례 ${icon('chevron')}</summary>${toc}
      </details>
      ${sections.map(({ h2, blocks }, i) =>
        `<section><h2 id="mo-section-${i + 1}">${esc(h2)}</h2>${blocks.map(block).join('\n')}</section>`).join('\n')}
    </div>
    <nav class="mo-toc mo-toc-side mo-card" aria-label="이 글의 차례">
      <h2>이 글의 차례</h2>${toc}
    </nav>
    ${faq(questions.map(({ q, a }) => [q, a]))}
    ${links('바로 써 보기', related)}
    ${links('함께 볼 글', seeAlso)}
    ${links('출처', sources, true)}
  </article>`
}
