import { renderPage } from '../shell.mjs'
import { newsPage } from './news.mjs'
import { calculatorPage } from './calculator.mjs'
import { keywordPage } from './keyword.mjs'
import { samplePage } from './samples.mjs'
import { guideList, guideArticle } from './guide.mjs'

// head: 첫 화면 머리에 더 넣을 줄(소유 확인 표식·구조화 데이터). 신뢰하는 문자열만 넘긴다.
export function renderNews(head = []) {
  return renderPage({
    path:'/', slug:'news', h1:'뉴스', h1Prefix:'마케팅 ',
    title:'모먼트 인사이트 | 마케팅 뉴스·키워드 검색량 조회·순위 추적',
    description:'마케팅·커머스 뉴스를 매시간 모으고, 네이버 키워드 검색량과 연관 키워드를 로그인 없이 조회합니다. 쇼핑·플레이스 순위 추적 화면도 바로 둘러보세요.',
    body:newsPage(), scripts:['/mi-news-board.js','news'], analytics:true,
    head:['<link rel="stylesheet" href="/mi-news-board.css">', ...head]
  })
}

export function pages(guides, { newsHead = [] } = {}) {
  const articles = new Map()
  for (const guide of guides) {
    if (!/^[a-z0-9-]+$/.test(guide.slug) || articles.has(guide.slug)) throw new Error('가이드 주소 확인 필요')
    articles.set(guide.slug, guide)
  }
  const entries = [
    {
      slug:'keyword', h1:'키워드 조회',
      title:'네이버 키워드 검색량 조회 도구 · 연관 키워드 | 모먼트 인사이트',
      description:'네이버 키워드의 월 검색수(PC·모바일), 광고 평균 클릭, 광고 클릭률, 경쟁 정도와 연관 키워드 최대 50개를 로그인 없이 하루 3번 조회합니다.',
      body:keywordPage(), scripts:['keyword'], head:['<script src="/mi-open-early.js"></script>']
    },
    {
      slug:'calculator', h1:'광고 계산기',
      title:'ROAS·CPC·CTR·CPM 계산기 · 마진율 계산기 | 모먼트 인사이트',
      description:'ROAS, CPC, CTR, CPM, CPA와 상품 마진율을 숫자만 넣으면 바로 계산합니다. 손익분기 ROAS까지 한 화면에서 봅니다. 가입 없이 씁니다.',
      body:calculatorPage(), scripts:['calc']
    },
    {
      slug:'shopping-rank', h1:'쇼핑 순위', badge:'예시',
      title:'스마트스토어 순위 추적 화면 둘러보기 · 네이버 쇼핑 30일 | 모먼트 인사이트',
      description:'스마트스토어 상품의 네이버 쇼핑 순위가 30일 동안 어떻게 움직였는지 날짜별로 보는 화면입니다. 예시 상품 하나와 키워드 4개로 바로 둘러보세요.'
    },
    {
      slug:'place-rank', h1:'플레이스 순위', badge:'예시',
      title:'네이버 플레이스 순위 추적 화면 둘러보기 · 30일 변동 | 모먼트 인사이트',
      description:'네이버 플레이스에서 우리 매장이 키워드별로 몇 위인지 30일 동안 날짜별로 보는 화면입니다. 예시 매장과 키워드 3개로 바로 둘러보세요.'
    },
    {
      slug:'ai-visibility', h1:'검색·AI 노출', badge:['예시','정식 제공 준비 중'],
      title:'구글 검색·AI 노출 측정 화면 둘러보기 (AEO·GEO) | 모먼트 인사이트',
      description:'홈페이지가 구글 검색과 구글 AI 개요·AI 모드에 몇 번 나왔고 몇 번 눌렸는지 보는 화면입니다. 예시 자료로 둘러보세요.'
    },
    {
      slug:'guide', h1:'마케팅 가이드',
      title:'마케팅 가이드 · 키워드·검색광고·AI 검색 | 모먼트 인사이트',
      description:'네이버 키워드 검색량 보는 법, 쇼핑 순위 추적, AI 검색에 나오는 법까지 마케터가 바로 쓰는 안내 글을 모았습니다.',
      body:guideList(guides), analytics:true
    }
  ]
  const files = new Map([['index.html', renderNews(newsHead)]])
  for (const entry of entries) {
    if (entry.badge) {
      entry.body = samplePage(entry.slug)
      entry.scripts = ['charts', 'samples']
    }
    files.set(entry.slug + '.html', renderPage({ ...entry, path:'/' + entry.slug }))
  }
  for (const guide of guides) {
    const path = '/guide/' + guide.slug
    files.set(path.slice(1) + '.html', renderPage({
      slug:'guide', path, title:guide.seoTitle, h1:guide.title, analytics:true,
      description:guide.description, body:guideArticle(guide, articles)
    }))
  }
  return files
}
