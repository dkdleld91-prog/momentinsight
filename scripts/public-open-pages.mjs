// 로그인 없이 열리는 공개 화면(2026-12-24 개편) — 화면 틀·글은 src/open/, 스타일·동작은 public/mi-open*.
// 빌드(build-vercel-static.mjs)·공개 빌드 검사·사이트맵·시험이 이 파일을 함께 읽는다.
// 첫 화면(/)은 뉴스, 예전 홈(src/pages/home.html)은 /home 에서 "서비스 소개"로 그대로 열린다.
import fs from "node:fs";
import { pages as renderCatalog } from "../src/open/pages/catalog.mjs";
import { SITE_URL } from "./public-guide-pages.mjs";

const readText = (relative) => fs.readFileSync(new URL(`../${relative}`, import.meta.url), "utf8");
const readJson = (relative) => JSON.parse(readText(relative));

// 안내 글(본문은 src/open/data/articles/<slug>.json). 여기에 한 줄 더하면 빌드·sitemap·시험이 함께 따라온다.
export const OPEN_ARTICLES = Object.freeze(["naver-keyword-search-volume", "naver-shopping-rank-tracking", "naver-powerlink", "roas-cpc-ctr-cpm", "aeo-geo", "naver-ai-briefing"]);
// 검색에 올릴 새 화면 주소. 첫 화면(/)은 sitemapXml 이 넣는다.
export const OPEN_PATHS = Object.freeze(["/keyword", "/calculator", "/shopping-rank", "/place-rank", "/ai-visibility", "/guide"]);
export const OPEN_ARTICLE_PATHS = Object.freeze(OPEN_ARTICLES.map((slug) => `/guide/${slug}`));

// 첫 화면 머리에 옛 홈의 소유 확인 표식과 구조화 데이터를 글자 그대로 옮긴다.
// 구조화 데이터는 vercel.json CSP 가 해시로 허용하므로 한 글자도 달라지면 안 된다 → 홈 원본에서 바로 읽는다.
export function newsHeadLines(home = readText("src/pages/home.html")) {
  const jsonLd = home.match(/<script type="application\/ld\+json">[\s\S]*?<\/script>/u);
  const verifications = ["google-site-verification", "naver-site-verification"].map((name) => home.match(new RegExp(`<meta name="${name}" content="[^"]+" />`, "u")));
  if (!jsonLd || verifications.some((match) => !match)) throw new Error("홈 원본에서 소유 확인 표식이나 구조화 데이터를 찾지 못했습니다.");
  return [...verifications.map((match) => match[0]), jsonLd[0]];
}

// { "index.html": html, "keyword.html": html, "guide/aeo-geo.html": html, … }
export function openPageFiles() {
  return renderCatalog(OPEN_ARTICLES.map((slug) => readJson(`src/open/data/articles/${slug}.json`)), { newsHead: newsHeadLines() });
}

// 예전 홈은 이제 /home 이 자기 주소다. 원본(잠금·기준선 검사 대상)은 두고, 내보낼 때만 대표 주소를 바꾼다.
export function serviceIntroHtml(home = readText("src/pages/home.html")) {
  const swaps = [
    [`<link rel="canonical" href="${SITE_URL}/" />`, `<link rel="canonical" href="${SITE_URL}/home" />`],
    [`<meta property="og:url" content="${SITE_URL}/" />`, `<meta property="og:url" content="${SITE_URL}/home" />`],
  ];
  return swaps.reduce((html, [from, to]) => {
    if (html.split(from).length !== 2) throw new Error(`홈 원본에서 바꿀 줄을 찾지 못했습니다: ${from}`);
    return html.replace(from, to);
  }, home);
}
