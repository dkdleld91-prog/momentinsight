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

test("키워드 화면은 서버와 약속한 이유 이름을 읽고, 조회 전에는 회원 화면처럼 빈 틀만 보인다(예시 숫자 없음)", () => {
  const script = read("public/mi-open-keyword.js");
  assert.match(script, /\.reason\b/u);
  for (const reason of ["daily_limit", "rate_limited", "closed", "source_unavailable"]) assert.ok(script.includes(reason), reason);
  assert.ok(script.includes("/api/public/keyword-lookup?"));
  const html = byPath.get("/keyword");
  // 조회 전: 네이버 숫자로 보일 수 있는 예시 숫자를 두지 않고 '조회 후 표시'만 적는다.
  assert.ok(html.includes("조회 후 표시"));
  assert.doesNotMatch(html, /예시 숫자|캠핑 의자 예시/u);
  // 회원 화면과 같은 다섯 묶음이 같은 차례로 있다.
  const order = ["얼마나 검색하고, 얼마나 드나", "광고를 건다면 얼마인가", "후보 키워드 비교", "연관 키워드</h2>", "이 키워드로 콘텐츠가 얼마나 있나"].map((title) => html.indexOf(title));
  assert.ok(order.every((at) => at > 0), "묶음 제목");
  assert.deepEqual(order, [...order].sort((x, y) => x - y));
  // 네이버 데이터랩 값은 비회원에게 어떤 꼴로도 두지 않는다(빈 묶음·잠긴 묶음 포함).
  assert.doesNotMatch(html, /12개월 추이|요일별|연령별|시즌 캘린더/u);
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

test("네이버 기준: 제목에 같은 말을 되풀이하지 않고, 검색용 글을 화면 밖에 숨기지 않는다", () => {
  // 근거: 서치어드바이저 markup-content("2회 이상 반복적인 키워드 … 불이익"), content-abusing("화면 밖 영역에 텍스트를 배치").
  const words = ["키워드", "검색량", "조회", "순위", "계산기", "추적", "사이트", "마케팅", "광고", "가이드"];
  const repeated = (text) => words.filter((word) => text.split(word).length > 2);
  for (const { path, html } of pages) {
    const title = html.match(/<title>([^<]+)<\/title>/u)[1];
    // 순위 추적 글은 이미 검색에 나오고 있는 제목이라 그대로 둔다(아래 seo-guide-pages 시험). 이름 '모먼트 인사이트' 속의 '사이트'는 세지 않는다.
    if (path !== "/guide/naver-shopping-rank-tracking") assert.deepEqual(repeated(title.replace("모먼트 인사이트", "")), [], `${path}: ${title}`);
    const description = meta(html, "name", "description");
    assert.ok(!html.slice(html.indexOf("<body")).includes(`<p class="mo-sr">${description}</p>`), `${path}: 숨긴 설명`);
  }
  for (const path of ["/", "/keyword", "/guide/naver-keyword-search-volume"]) {
    const description = meta(byPath.get(path), "name", "description");
    assert.ok(description.length <= 80 && description.split("키워드").length === 2, `${path}: ${description.length}자 ${description}`);
  }
});

test("키워드 조회 화면은 '키워드 조회 사이트'로 찾는 사람의 질문에 화면 안에서 답한다", () => {
  const html = byPath.get("/keyword");
  assert.ok(html.includes("<title>네이버 키워드 검색량 조회 사이트 | 모먼트 인사이트</title>"));
  // 표식(구조화 자료)만이 아니라 눈에 보이는 질문과 답으로 있어야 한다.
  const visible = html.slice(html.indexOf("<body")).replace(/<[^>]+>/gu, " ").replace(/\s+/gu, " ");
  assert.match(visible, /키워드 조회 사이트마다 검색량이 왜 다른가요\? 조회한 날짜, PC와 모바일을 합쳤는지, 10 미만을 어떻게 세는지가 다를 수 있기 때문입니다\. 이 화면의 월 검색수는 네이버 키워드 도구가 준 PC와 모바일 검색수를 더한 값입니다\./u);
  assert.match(html, /itemtype="https:\/\/schema\.org\/SoftwareApplication">\s*<meta itemprop="name" content="[^"]+"><meta itemprop="applicationCategory" content="[^"]+">/u);
});
