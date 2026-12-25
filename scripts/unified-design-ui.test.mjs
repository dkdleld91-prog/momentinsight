// 통일 디자인(대표 승인 2026-12-26): 로그인 전·후가 같은 틀을 쓴다. 틀은 mi-skin, 뉴스 판은 mi-news-board 로
// 바깥 파일에만 두고 화면 안 동작 코드·키워드 조회 구성은 건드리지 않는다.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";

const read = (path) => fs.readFileSync(path, "utf8");
const pages = { admin: read("src/pages/admin.html"), client: read("src/pages/client.html") };
const scripts = ["mi-skin.js", "mi-news-board.js", "mi-news-home.js", "mi-open-news.js", "mi-open-shell.js"];
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
function sectionOf(html, marker) {
  const at = html.indexOf(marker);
  assert.ok(at > 0, `화면 구역 없음: ${marker}`);
  const from = html.lastIndexOf("<section", at);
  let depth = 0;
  for (const tag of html.slice(from).matchAll(/<(\/?)section\b[^>]*>/gu)) {
    depth += tag[1] ? -1 : 1;
    if (!depth) return html.slice(from, from + tag.index + tag[0].length);
  }
  throw new Error(`구역 끝 없음: ${marker}`);
}

test("관리자·광고주 화면이 같은 틀과 뉴스 판 파일을 한 번씩 부른다", () => {
  for (const [name, html] of Object.entries(pages)) {
    for (const file of ["mi-skin.css", "mi-skin.js", "mi-news-board.css", "mi-news-board.js", "mi-news-home.js"]) {
      assert.equal(html.split(`"/${file}?v=unify-v`).length, 2, `${name}: ${file}`);
      assert.ok(fs.existsSync(`public/${file}`), file);
    }
    for (const hook of ["data-news-top", "data-news-stats", "data-news-rest"]) assert.equal(html.split(`<div ${hook}></div>`).length, 2, `${name}: ${hook}`);
    // 뉴스 판이 먼저 준비된 뒤 붙이는 파일이 돈다(둘 다 defer 라 적힌 차례대로 실행된다).
    assert.ok(html.indexOf("/mi-news-board.js") < html.indexOf("/mi-news-home.js"), name);
  }
});

test("대표 지시 2026-12-25: 키워드 조회(연령별·분포·예상 입찰가 등) 구성은 글자 하나 바꾸지 않는다", () => {
  // 디자인을 입히기 전(0584f2c)의 구역과 같은 값이다. 구성을 정말 바꿀 때만 대표 확인을 받고 새 값으로 고친다.
  assert.equal(sha256(sectionOf(pages.admin, 'data-mi-admin-view="keyword"')), "a41b643f80ebc04f28763ce150acc4bd3980676ed0aff2e659a3976042129d17");
  assert.equal(sha256(sectionOf(pages.client, 'data-mi-view="keyword-tool"')), "f384fa568b2dd7463831bdf8ddd66830208ea115cd2e0e67139c097c54079b6c");
});

test("바깥 파일은 받은 글을 글자로만 넣고 정해 둔 우리 주소만 부른다", () => {
  for (const file of scripts) {
    const source = read(`public/${file}`);
    assert.doesNotMatch(source, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/u, file);
    assert.doesNotMatch(source, /fetch\(\s*["'`]https?:/u, file);
    assert.doesNotMatch(source, /localStorage|sessionStorage|document\.cookie/u, `${file}: 세션·저장소를 읽지 않는다`);
  }
  for (const file of ["mi-skin.css", "mi-news-board.css", "mi-open.css"]) {
    const css = read(`public/${file}`);
    assert.doesNotMatch(css, /@import/u, file);
    for (const [, target] of css.matchAll(/url\(\s*["']?([^"')\s]+)/gu)) assert.match(target, /^(?:data:image\/svg\+xml,|\/)/u, `${file}: 바깥 주소를 부르지 않는다`);
  }
});

test("총관리자 전용 메뉴는 세션을 확인하기 전까지 숨겨 둔다", () => {
  assert.match(pages.admin, /<a [^>]*data-coupang-rank-nav hidden>/u);
  assert.match(pages.admin, /<a [^>]*data-site-visibility-nav hidden>/u);
  assert.match(pages.admin, /<a [^>]*data-mi-admin-screen="site-notice" data-owner-only>/u);
  assert.doesNotMatch(pages.client, /data-coupang-rank-nav|data-site-visibility-nav|data-owner-only|검색·AI 노출/u);
});

test("뉴스 판의 날짜는 답한 때(asOf)로 세고, 14일 밖·위험한 주소는 버린다", () => {
  const board = read("public/mi-news-board.js");
  const from = board.indexOf("  const kst = ");
  const to = board.indexOf("  function archiveRange(");
  assert.ok(from > 0 && to > from);
  const context = { URL, channels: ["naver", "marketing"], titleWords: () => [] };
  vm.createContext(context);
  vm.runInContext(`${board.slice(from, to)}\nglobalThis.readNews = readNews;`, context);
  const row = (title, publishedAt, extra = {}) => ({ title, publishedAt, link: "https://news.example.com/a", group: "naver", ...extra });
  // 한 분류가 어제 모은 것이라 updatedAt 이 어제여도(한국 날짜 12-25) 오늘(12-26) 기사가 남는다.
  const data = context.readNews({
    ok: true, updatedAt: "2026-12-25T12:00:00.000Z", asOf: "2026-12-26T03:00:00.000Z",
    articles: [
      row("오늘", "2026-12-26T01:00:00.000Z"),
      row("14일째 첫날", "2026-12-12T15:30:00.000Z"),
      row("하루 더 옛날", "2026-12-12T14:30:00.000Z"),
      row("위험한 주소", "2026-12-26T01:00:00.000Z", { link: "javascript:alert(1)" }),
      row("모르는 분류", "2026-12-26T01:00:00.000Z", { group: "other" }),
    ],
  });
  assert.deepEqual([...data.items].map(({ title, week }) => [title, week]), [["오늘", true], ["14일째 첫날", false]]);
  assert.equal(data.days.at(-1), "2026-12-26");
  assert.equal(data.archiveStart, "2026-12-13");
  assert.equal(data.updated, "오후 9시 0분", "'기준' 시각은 모은 때를 그대로 말한다");
  // 너무 많아 덜 받았으면 14일이라 하지 않고 실제로 받은 첫날부터라고 적는다.
  const cut = context.readNews({ ok: true, truncated: true, updatedAt: "2026-12-26T03:00:00.000Z", asOf: "2026-12-26T03:00:00.000Z", articles: [row("가", "2026-12-26T01:00:00.000Z"), row("나", "2026-12-17T01:00:00.000Z")] });
  assert.equal(cut.archiveStart, "2026-12-17");
  assert.equal(cut.span, "12.17 – 12.26", "덜 받은 목록에 '최근 14일'이라고 적지 않는다");
  assert.equal(data.span, "최근 14일 · 12.13 – 12.26");
  assert.match(board, /wordCard\(entries,archive\.id,data\.cut \? data\.span : '최근 14일'\)/u);
  // 기간 밖 기사뿐이면 오류가 아니라 빈 목록이고, 형식이 틀린 답만 오류로 본다.
  const day = { ok: true, updatedAt: "2026-12-26T03:00:00.000Z", asOf: "2026-12-26T03:00:00.000Z" };
  assert.equal(context.readNews({ ...day, articles: [row("기간 밖", "2026-12-12T03:30:00.000Z")] }).items.length, 0);
  assert.throws(() => context.readNews({ ...day, articles: [row("위험한 주소", "2026-12-26T01:00:00.000Z", { link: "javascript:alert(1)" })] }), /유효한 기사 없음/u);
});
