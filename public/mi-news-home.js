// 로그인 뒤 뉴스 화면(총관리자·운영팀·광고주)에 공용 뉴스 판을 붙인다. 화면 안 동작 코드는 고치지 않는다.
// 로그인하면 붙이고, 로그아웃하면 비운다. '내 키워드 뉴스'에 나온 기사는 뉴스 판에서 뺀다.
(() => {
  'use strict'
  const root = document.getElementById('mi-admin') || document.getElementById('mi-clean')
  const at = name => root && root.querySelector('[data-news-' + name + ']')
  if (!root || !window.MiNewsBoard || !at('top') || !at('rest') || !at('stats')) return
  let board = null
  const mine = () => root.querySelector('[data-home-keyword-news]')
  const links = () => [...(mine()?.querySelectorAll('a[href^="http"]') || [])].map(a => a.href)
  let last = ''
  function sync() {
    const open = root.classList.contains('is-authed') && !root.classList.contains('is-locked')
    if (open && !board) {
      board = window.MiNewsBoard.mount({ top:at('top'), rest:at('rest'), stats:at('stats'), url:'/api/public/open-news' })
      last = ''
    } else if (!open && board) {
      board.destroy()
      board = null
    }
    if (!board) return
    const now = links()
    if (now.join('\n') === last) return
    last = now.join('\n')
    board.exclude(now)
  }
  new MutationObserver(sync).observe(root, { attributes:true, attributeFilter:['class'] })
  // 계정이 바뀌면 이 칸의 요소가 통째로 바뀌므로 바깥(뉴스 화면)을 지켜본다.
  const view = at('top').closest('[data-mi-admin-view],[data-mi-view]')
  let queued = 0
  new MutationObserver(records => {
    if (!records.some(r => r.target.closest?.('[data-home-keyword-news]') || [...r.addedNodes].some(n => n.nodeType === 1 && n.matches('[data-home-keyword-news]')))) return
    window.clearTimeout(queued)
    queued = window.setTimeout(sync, 0)
  }).observe(view, { childList:true, subtree:true })
  sync()
})()
