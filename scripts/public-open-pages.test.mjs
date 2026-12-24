import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { SITE_URL, sitemapXml } from "./public-guide-pages.mjs";
import { OPEN_ARTICLES, OPEN_ARTICLE_PATHS, OPEN_PATHS, newsHeadLines, openPageFiles, serviceIntroHtml } from "./public-open-pages.mjs";

// 로그인 없이 열리는 공개 화면(2026-12-24 개편). 만들어지는 HTML 을 그대로 검사한다.
const read = (relative) => fs.readFileSync(new URL(`../${relative}`, import.meta.url), "utf8");
const exists = (relative) => fs.existsSync(new URL(`../${relative}`, import.meta.url));
const files = openPageFiles();
const urlOf = (file) => (file === "index.html" ? "/" : `/${file.replace(/\.html$/u, "")}`);
const pages = [...files].map(([file, html]) => ({ file, html, path: urlOf(file) }));
const byPath = new Map(pages.map((page) => [page.path, page.html]));
const meta = (html, attr, name) => html.match(new RegExp(`<meta ${attr}="${name}" content="([^"]*)"`, "u"))?.[1] ?? null;
const publicSources = fs.readdirSync(new URL("../public/", import.meta.url)).filter((name) => /^mi-open/u.test(name));
const scripts = publicSources.filter((name) => name.endsWith(".js")).map((name) => ({ name, text: read(`public/${name}`) }));

test("첫 화면·메뉴 여섯 화면·안내 글이 빠짐없이 만들어진다", () => {
  assert.deepEqual([...byPath.keys()].sort(), ["/", ...OPEN_PATHS, ...OPEN_ARTICLE_PATHS].sort());
});

test("쪽마다 제목·설명·대표 주소·큰 제목 하나가 있고 서로 겹치지 않는다", () => {
  const titles = new Set();
  const descriptions = new Set();
  for (const { path, html } of pages) {
    assert.ok(html.startsWith("<!doctype html>\n<html lang=\"ko\">"), path);
    const title = html.match(/<title>([^<]+)<\/title>/u)?.[1] || "";
    assert.ok(title.includes("모먼트 인사이트") && title.length <= 60, `${path}: ${title}`);
    const description = meta(html, "name", "description") || "";
    assert.ok(description.length >= 40 && description.length <= 160, `${path}: 설명 ${description.length}자`);
    titles.add(title);
    descriptions.add(description);
    assert.ok(html.includes(`<link rel="canonical" href="${SITE_URL}${path}"`), `${path}: canonical`);
    assert.equal(meta(html, "property", "og:url"), `${SITE_URL}${path}`, path);
    assert.equal(meta(html, "property", "og:image"), `${SITE_URL}/og-image.jpg`, path);
    assert.equal(meta(html, "name", "robots"), "index, follow", path);
    assert.equal((html.match(/<h1\b/gu) || []).length, 1, `${path}: h1`);
    assert.ok(html.includes('name="viewport"'), path);
  }
  assert.equal(titles.size, pages.length);
  assert.equal(descriptions.size, pages.length);
});

test("보안: 인라인 스크립트는 첫 화면의 구조화 데이터뿐이고 글자까지 홈 원본과 같다(CSP 해시 그대로)", () => {
  const home = read("src/pages/home.html");
  for (const { path, html } of pages) {
    const inline = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/giu)].filter((match) => !/\bsrc=/u.test(match[1]));
    assert.equal(inline.length, path === "/" ? 1 : 0, `${path}: 인라인 스크립트 ${inline.length}`);
    if (path === "/") assert.ok(home.includes(inline[0][0]), "홈 원본의 구조화 데이터와 같은 글자");
    assert.doesNotMatch(html, /\son[a-z]+=/iu, `${path}: 이벤트 속성`);
    assert.doesNotMatch(html, /\sstyle="/iu, `${path}: 인라인 style`);
    for (const [, src] of html.matchAll(/<(?:script|img|iframe)\b[^>]*\bsrc="([^"]+)"/giu)) assert.match(src, /^\/[a-z]/u, `${path}: 외부 자원 ${src}`);
    for (const [tag] of html.matchAll(/<a\b[^>]*target="_blank"[^>]*>/giu)) assert.match(tag, /rel="noopener noreferrer"/u, `${path}: ${tag}`);
  }
  for (const { name, text } of scripts) {
    assert.doesNotMatch(text, /innerHTML|insertAdjacentHTML|outerHTML|document\.write|\beval\(|new Function/u, name);
    assert.doesNotMatch(text, /https?:\/\/(?!www\.w3\.org)/u, `${name}: 바깥 주소로 보내지 않는다`);
  }
});

test("첫 화면에 구글·네이버 소유 확인 표식이 남아 있다", () => {
  const news = byPath.get("/");
  for (const line of newsHeadLines()) assert.ok(news.includes(line), line.slice(0, 60));
});

test("방문 통계는 방침이 적은 곳(첫 화면·안내)에만 붙고, 키워드·계산기·예시 화면에는 없다", () => {
  for (const { path, html } of pages) {
    const allowed = path === "/" || path === "/guide" || path.startsWith("/guide/");
    assert.equal(html.includes("/mi-analytics.js"), allowed, path);
  }
});

test("로그인·가입·문의·약관·방침·운영팀 문이 모든 화면에 있다", () => {
  for (const { path, html } of pages) {
    for (const href of ["/client", "/client?signup=1", "https://pf.kakao.com/_ixoLxfX", "/home", "/terms", "/privacy", "/admin"]) {
      assert.ok(html.includes(`href="${href}"`), `${path} → ${href}`);
    }
  }
});

test("화면 안 링크가 모두 있는 주소로 간다", () => {
  const known = new Set(["/", ...OPEN_PATHS, ...OPEN_ARTICLE_PATHS, "/client", "/admin", "/home", "/terms", "/privacy", "/news"]);
  for (const { path, html } of pages) {
    for (const [, href] of html.matchAll(/<a\b[^>]*\bhref="(\/[^"]*)"/giu)) {
      assert.ok(known.has(href.split(/[?#]/u)[0]), `${path} → ${href}`);
    }
    for (const [, src] of html.matchAll(/(?:src|href)="\/((?:mi-|favicon)[^"?]+)/giu)) assert.ok(exists(`public/${src}`), `${path}: ${src}`);
  }
});

test("예시 화면은 예시라고 밝히고, 예시 자료에는 가짜 이름만 있다", () => {
  for (const path of ["/shopping-rank", "/place-rank", "/ai-visibility"]) {
    const html = byPath.get(path);
    assert.match(html, /예시 자료입니다 · (?:내 상품으로 보려면|내 매장으로 보려면|먼저 써 보고 싶다면)/u, path); // 무료 가입으로 열린다는 오해를 막는다
    assert.match(html, /<h1>[^<]+<\/h1><span[^>]*>예시<\/span>/u, path);
  }
  const sample = JSON.parse(read("public/mi-open-sample.json"));
  for (const item of [...sample.shopping, ...sample.place]) {
    assert.ok(item.name.startsWith("[예시]"), item.name);
    assert.equal(item.ranks.length, 31, item.name);
  }
  assert.doesNotMatch(JSON.stringify(sample), /[\w.-]+@[\w-]+\.|\d{2,3}-\d{3,4}-\d{4}/u);
});

test("키워드 화면은 서버와 약속한 이유 이름을 읽고, 네이버 검색수로 보이는 예시 숫자에 낱말을 붙이지 않는다", () => {
  const script = read("public/mi-open-keyword.js");
  assert.match(script, /\.reason\b/u);
  for (const reason of ["daily_limit", "rate_limited", "closed", "source_unavailable"]) assert.ok(script.includes(reason), reason);
  assert.ok(script.includes("/api/public/keyword-lookup?"));
  const html = byPath.get("/keyword");
  assert.ok(html.includes("예시 숫자"));
  assert.doesNotMatch(html, /캠핑 의자 예시/u);
  assert.ok(html.includes("하루 3번"));
});

test("뉴스 화면은 공개 뉴스 주소만 부르고 시험용 인자를 받지 않는다", () => {
  const script = read("public/mi-open-news.js");
  assert.ok(script.includes("/api/public/open-news"));
  assert.doesNotMatch(script, /location\.search/u);
});

test("안내 글: 자료 모양·출처·글자 규칙", () => {
  for (const slug of OPEN_ARTICLES) {
    const article = JSON.parse(read(`src/open/data/articles/${slug}.json`));
    const html = byPath.get(`/guide/${slug}`);
    assert.equal(article.slug, slug);
    assert.ok(html.includes(`<title>${article.seoTitle.replace(/&/gu, "&amp;")}</title>`), slug);
    // 우리 기능을 설명하는 순위 추적 글만 바깥 출처가 없다.
    assert.ok(article.sources.length >= (slug === "naver-shopping-rank-tracking" ? 0 : 2), `${slug}: 출처`);
    for (const source of article.sources) assert.match(source.url, /^https:\/\//u, source.url);
    assert.ok(article.faq.length >= 3 && article.faq.length <= 6, `${slug}: 질문 ${article.faq.length}`);
    assert.equal((html.match(/itemtype="https:\/\/schema\.org\/Question"/gu) || []).length, article.faq.length, slug);
    for (const other of article.seeAlso || []) {
      assert.ok(OPEN_ARTICLES.includes(other) && other !== slug, `${slug} → ${other}`);
    }
    // 네이버 조회수 같은 내부 숫자나 노출 약속을 싣지 않는다.
    assert.doesNotMatch(JSON.stringify(article), /월 ?검색(?:수|량) ?[\d,]{3,}|상위 ?노출 ?보장|무조건|100% 보장/u, slug);
  }
});

test("예전 홈은 /home 이 자기 주소이고 나머지는 원본과 같다", () => {
  const source = read("src/pages/home.html");
  const html = serviceIntroHtml(source);
  assert.ok(html.includes(`<link rel="canonical" href="${SITE_URL}/home" />`));
  assert.equal(meta(html, "property", "og:url"), `${SITE_URL}/home`);
  assert.equal(html.replaceAll(`"${SITE_URL}/home"`, `"${SITE_URL}/"`), source);
});

test("빌드·필수 산출물·사이트맵·옛 주소 이동에 연결되어 있다", () => {
  const build = read("scripts/build-vercel-static.mjs");
  assert.ok(build.includes("openPageFiles()"));
  assert.ok(build.includes('sitemapXml(siteUrl, [...OPEN_PATHS, ...OPEN_ARTICLE_PATHS, "/home"])'));
  assert.ok(read("scripts/check-public-build-security.mjs").includes("...[...OPEN_PATHS, ...OPEN_ARTICLE_PATHS]"));
  const xml = sitemapXml(SITE_URL, [...OPEN_PATHS, ...OPEN_ARTICLE_PATHS, "/home"]);
  const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/gu)].map((match) => match[1]);
  assert.equal(new Set(locs).size, locs.length, "주소가 겹치지 않는다");
  for (const path of ["/", ...OPEN_PATHS, ...OPEN_ARTICLE_PATHS, "/home"]) assert.ok(locs.includes(`${SITE_URL}${path}`), path);
  const vercel = JSON.parse(read("vercel.json"));
  // 되돌릴 수 있게 임시 이동만 쓴다(영구 이동은 브라우저가 기억해 되돌려도 남는다).
  assert.deepEqual(vercel.redirects, [
    { source: "/related-keywords", destination: "/keyword", permanent: false },
    { source: "/news", destination: "/", permanent: false },
  ]);
  // 관리자·광고주 주소의 규칙은 그대로다.
  for (const [source, destination] of [["/admin", "/admin.html"], ["/client", "/client.html"], ["/home", "/home.html"], ["/news", "/api/public/news-page"]]) {
    assert.ok(vercel.rewrites.some((rule) => rule.source === source && rule.destination === destination), source);
  }
  const text = read("public/llms.txt");
  for (const path of [...OPEN_PATHS.filter((entry) => entry !== "/guide"), ...OPEN_ARTICLE_PATHS]) assert.ok(text.includes(`(${SITE_URL}${path})`), path);
});
