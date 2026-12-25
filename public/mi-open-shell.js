(() => {
  'use strict'
  const nav = document.querySelector('.mo-nav')
  const active = nav.querySelector('a[aria-current="page"]')
  const more = nav.querySelector('.mo-nav-more')
  const samples = document.getElementById('mo-nav-samples')
  const calculator = nav.querySelector('a[href="/calculator"]')
  const guide = nav.querySelector('a[href="/guide"]')
  const phone = window.matchMedia('(max-width:760px)')
  function dismiss(event) {
    if (more.open && !more.contains(event.target) && !samples.contains(event.target)) more.open = false
  }
  document.addEventListener('click', dismiss)
  document.addEventListener('focusin', dismiss)
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !more.open) return
    more.open = false
    more.querySelector('summary').focus()
  })
  function revealCurrent() {
    // reading-flow를 지원하지 않는 브라우저에서도 탭 이동 순서를 화면과 맞춘다.
    const next = phone.matches ? more : guide
    if (calculator.nextElementSibling !== next) next.before(calculator)
    if (phone.matches) return
    more.open = false
    if (active && nav.scrollWidth > nav.clientWidth) {
      nav.scrollLeft = active.offsetLeft - (nav.clientWidth - active.offsetWidth) / 2
    }
  }
  revealCurrent()
  window.addEventListener('pageshow', () => {
    more.open = false
    revealCurrent()
  })
  window.addEventListener('resize', revealCurrent)
})()
