import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { SITE_URL, sitemapXml } from "./public-guide-pages.mjs";
import { OPEN_ARTICLES, openPageFiles } from "./public-open-pages.mjs";

// 대표가 승인한 안내 글 두 편(2026-10-29)의 약속을 새 틀(2026-12-25)에서도 지킨다: 주소·제목·사실·쓰지 않을 말.
const read = (relative) => fs.readFileSync(new URL(`../${relative}`, import.meta.url), "utf8");
const files = openPageFiles();
const page = (slug) => {
  const html = files.get(`guide/${slug}.html`);
  const article = JSON.parse(read(`src/open/data/articles/${slug}.json`));
  const main = html.slice(html.indexOf("<main"), html.indexOf("</main>"));
  return { slug, html, article, text: main.replace(/<[^>]+>/gu, " ").replace(/&quot;/gu, "\"").replace(/&#39;/gu, "'").replace(/\s+/gu, " ") };
};
const rank = page("naver-shopping-rank-tracking");
const keyword = page("naver-keyword-search-volume");
const pages = [rank, keyword];
const count = (text, needle) => text.split(needle).length - 1;

test("검색에 올라 있던 두 주소와 제목이 그대로다", () => {
  assert.ok(files.has("guide/naver-shopping-rank-tracking.html") && files.has("guide/naver-keyword-search-volume.html"));
  assert.equal(rank.article.seoTitle, "네이버 쇼핑 순위 추적 · 스마트스토어 30일 순위 변동 기록 | 모먼트 인사이트");
  assert.equal(keyword.article.seoTitle, "네이버 키워드 검색량 보는 법 · 월 검색수와 입찰가 읽기 | 모먼트 인사이트");
  const home = read("src/pages/home.html");
  for (const { slug } of pages) assert.ok(home.includes(`href="/guide/${slug}"`), `서비스 소개 → ${slug}`);
});

test("sitemap: 첫 화면과 넘긴 주소만, 색인을 막은 쪽과 옮긴 /news 는 넣지 않는다", () => {
  assert.equal((sitemapXml().match(/<url>/gu) || []).length, 1);
  const xml = sitemapXml(SITE_URL, OPEN_ARTICLES.map((slug) => `/guide/${slug}`));
  assert.ok(xml.includes(`<url><loc>${SITE_URL}/</loc></url>`));
  for (const { slug } of pages) assert.ok(xml.includes(`<url><loc>${SITE_URL}/guide/${slug}</loc></url>`), slug);
  assert.equal((xml.match(/<url>/gu) || []).length, 1 + OPEN_ARTICLES.length);
  for (const hidden of ["/privacy", "/terms", "/news"]) assert.ok(!xml.includes(`<loc>${SITE_URL}${hidden}</loc>`), hidden);
  assert.match(read("src/pages/privacy.html"), /<meta name="robots" content="noindex/u);
});

test("cleanUrls 로 열고, 겹치는 .html rewrite 는 두지 않는다", () => {
  const vercel = JSON.parse(read("vercel.json"));
  assert.equal(vercel.cleanUrls, true);
  assert.ok(!(vercel.rewrites || []).some((rule) => rule.source.startsWith("/guide/")));
});

test("llms.txt 가 안내 글을 모두 싣고, 바뀔 수 있는 무료 횟수는 적지 않는다", () => {
  const text = read("public/llms.txt");
  assert.ok(text.startsWith("# 모먼트 인사이트\n"), "제목 줄");
  for (const slug of OPEN_ARTICLES) assert.ok(text.includes(`(${SITE_URL}/guide/${slug})`), slug);
  assert.ok(text.includes(`(${SITE_URL}/)`) && !text.includes(`(${SITE_URL}/news)`));
  assert.doesNotMatch(text, /하루 \d+회|무료로 조회|로그인 없이/u);
  assert.ok(Buffer.byteLength(text) < 4000);
});

test("무료 범위 문구가 서비스 소개와 같다(하루 5회 · 도입 후 30일 순위 추적)", () => {
  const sentence = "구글 계정으로 가입하면 키워드 조회를 하루 5회 무료로 쓸 수 있습니다. 30일 순위 추적과 전체 기능은 도입 후 열립니다.";
  assert.ok(read("src/pages/home.html").includes(sentence), "서비스 소개 원문");
  for (const { slug, text } of pages) assert.ok(text.includes(sentence), slug);
  assert.match(read("src/server/code-session.mjs"), /export const TRIAL_KEYWORD_DAILY_LIMIT = 5;/u);
  assert.ok(keyword.text.includes("로그인 없이 하루 3번, 구글 계정으로 가입하면 하루 5회 무료입니다."));
});

test("순위 글은 '순위 확인'이 아니라 '순위 추적·30일 변동 기록'을 앞세운다", () => {
  const { seoTitle, title, description } = rank.article;
  for (const text of [seoTitle, title, description]) {
    assert.doesNotMatch(text, /순위 확인/u, text);
    assert.ok(/추적/u.test(text) && /30일/u.test(text) && /변동/u.test(text), text);
  }
});

test("순위 글의 사실: 광고 제외 300개 · 하루 2~3회 · 40개 보기 · 원부 · 옵션 50개", () => {
  for (const fact of ["광고를 뺀 상위 300개", "보통 하루 2~3회", "광고를 뺀 40개 보기 기준", "내 상품 카드와 원부 카드 중 더 높은 쪽", "최대 50개까지", "내 상품의 순위를 쌓으려면 도입이 필요합니다"]) {
    assert.ok(rank.text.includes(fact), fact);
  }
  assert.ok(count(rank.text, "하루 2~3회") <= 2 && count(rank.text, "광고를 뺀 상위 300개") <= 2, "같은 말 되풀이");
});

test("'오가닉·원부·회차'는 처음 나올 때 쉬운 말로 풀고, '수집'은 쓰지 않는다", () => {
  for (const [word, explain] of [["오가닉", "광고가 아닌 일반 상품"], ["원부", "여러 판매처를 하나로 묶은 네이버 가격비교 카드"], ["회차", "한 번 확인하는 것을"]]) {
    const at = rank.text.indexOf(word);
    assert.ok(at >= 0 && rank.text.slice(Math.max(0, at - 20), at + word.length + 40).includes(explain), word);
  }
  for (const { slug, text } of pages) assert.doesNotMatch(text, /수집/u, slug);
});

test("키워드 글은 광고주가 받지 못하는 데이터랩 기능을 소개하지 않는다(네이버 답변 2026-11-13)", () => {
  const note = "검색 추이·시기별 검색 비율·연령 같은 네이버 데이터랩 정보는 네이버 이용 정책에 따라 제공하지 않습니다.";
  assert.ok(keyword.text.includes(note));
  assert.doesNotMatch(keyword.text.replace(note, ""), /데이터랩|쇼핑인사이트|12개월 추이|시즌|요일|연령|성별/u);
});

test("요금은 비공개이고, 쿠팡은 언급하지 않는다", () => {
  for (const { slug, text } of pages) {
    assert.doesNotMatch(text, /\d[\d,]*\s*(?:만\s*)?원(?!부)|요금|가격 안내|월\s*구독|₩|VAT/u, slug);
    assert.doesNotMatch(text, /쿠팡|coupang/iu, slug);
  }
});
