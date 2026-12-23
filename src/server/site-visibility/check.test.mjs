import assert from "node:assert/strict";
import test from "node:test";

import {
  BAD_CODES,
  CHECK_KEYS,
  UNKNOWN_REASONS,
  UNKNOWN_REASON_TEXT,
  cleanWhere,
  describeFinding,
  keyOfCode,
  okCode,
  splitCode,
  statusOfCode,
  storedCode,
  unknownCode,
} from "./check-catalog.mjs";
import { checkHomepage, decodeEntities, parseRobots, readHtml, robotsAllows } from "./check.mjs";

// 시험은 실제 네트워크를 쓰지 않는다. 가짜 fetch·가짜 DNS·가짜 sleep 만 쓴다.
const HOST = "example-a.co.kr";
const ORIGIN = `https://${HOST}`;
const publicLookup = async () => [{ address: "93.184.216.34", family: 4 }];

const FOOTER =
  "<footer><p>예시 상점 · 대표 아무개 · 서울시 예시구 예시로 1 · 전화 02-000-0000</p><p>본문 길이를 채우려고 적어 둔 글입니다. 조금 더 길게 적어 둡니다.</p></footer>";
const ORG = `<script type="application/ld+json">{"@context":"https://schema.org","@type":"Organization","name":"예시 광고주 A","url":"${ORIGIN}/"}</script>`;
const page = ({ title = "예시 상점", head = "", body = "<h1>예시 상점</h1>" } = {}) =>
  `<!doctype html><html lang="ko"><head><meta charset="utf-8">${title === null ? "" : `<title>${title}</title>`}${head}</head><body>${body}${FOOTER}</body></html>`;
const robotsTxt = (body = "User-agent: *\nAllow: /\n") => ({ type: "text/plain; charset=utf-8", body });
const sitemapXml = (...paths) => ({
  type: "application/xml",
  body: `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${paths.map((path) => `<url><loc>${path.startsWith("http") ? path : ORIGIN + path}</loc></url>`).join("")}</urlset>`,
});
const hang = (_url, init) =>
  new Promise((_resolve, reject) => {
    init.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
  });

// 문제없는 홈페이지. 시험마다 필요한 쪽만 바꿔 쓴다.
const goodSite = (overrides = {}) => ({
  "/robots.txt": robotsTxt(),
  "/": page({ head: ORG, body: `<h1>예시 상점</h1><nav><a href="/about">회사 소개</a></nav>` }),
  "/sitemap.xml": sitemapXml("/", "/about"),
  "/about": page({ title: "회사 소개 | 예시 상점", body: "<h1>회사 소개</h1><p>예시 상점을 소개하는 글입니다.</p>" }),
  ...overrides,
});

async function run(routes, options = {}) {
  const calls = [];
  const sleeps = [];
  const fetchImpl = async (href, init) => {
    calls.push(href);
    const url = new URL(href);
    const hostRoutes = routes[url.hostname] && typeof routes[url.hostname] === "object" ? routes[url.hostname] : routes;
    let route = hostRoutes[`${url.pathname}${url.search}`] ?? hostRoutes[url.pathname];
    if (typeof route === "function") route = await route(url, init);
    if (route == null) return new Response(page({ title: "페이지를 찾을 수 없습니다" }), { status: 404, headers: { "content-type": "text/html; charset=utf-8" } });
    if (route instanceof Response) return route;
    if (typeof route === "string") route = { body: route };
    const { status = 200, type = "text/html; charset=utf-8", body = "", headers = {} } = route;
    return new Response(status === 204 || status === 304 ? null : body, { status, headers: { ...(type ? { "content-type": type } : {}), ...headers } });
  };
  const result = await checkHomepage({
    host: HOST,
    fetchImpl,
    lookup: publicLookup,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    intervalMs: 5000,
    ...options,
  });
  assert.deepEqual(result.findings.map((item) => item.key), CHECK_KEYS, "7가지가 화면 순서대로 한 줄씩");
  for (const item of result.findings) {
    assert.ok(["ok", "bad", "unknown"].includes(item.status));
    assert.equal(statusOfCode(item.code), item.status, item.code);
    assert.equal(keyOfCode(item.code), item.key, item.code);
    assert.ok(describeFinding(item), `글이 있어야 한다: ${item.code}`);
    if (item.status === "unknown") assert.ok(UNKNOWN_REASONS.includes(item.reason), `이유 코드: ${item.reason}`);
    else assert.equal(item.reason, null);
  }
  const by = Object.fromEntries(result.findings.map((item) => [item.key, item]));
  return { ...result, by, calls, sleeps, paths: calls.map((href) => new URL(href).pathname + new URL(href).search) };
}

const statuses = (result) => Object.fromEntries(result.findings.map((item) => [item.key, item.status]));
const allUnknown = (result, reason) => {
  for (const item of result.findings) {
    assert.equal(item.status, "unknown", item.key);
    assert.equal(item.reason, reason, item.key);
  }
};

/* ───────────── 글 표 ───────────── */

test("항목 이름 7가지는 화면 이름 그대로, 순서도 그대로", () => {
  assert.deepEqual([...CHECK_KEYS], ["접속", "검색 허용", "제목", "큰 제목", "검색용 정보", "자주 묻는 질문", "사이트맵"]);
  assert.ok(Object.isFrozen(CHECK_KEYS));
});

test("고칠 것의 글은 승인된 목업 자료와 글자까지 같다", () => {
  // 목업 data.json 의 checks 에 나온 줄 전부(2026-12-23 대조).
  const mock = [
    [{ code: "h1_multiple", where: "첫 화면", count: 2 }, { k: "큰 제목", t: "큰 제목이 2개", fix: "하나만 남기고 본문 글자로 바꾸기", p: "첫 화면 제목 정리" }],
    [{ code: "faq_mismatch", where: "자주 묻는 질문" }, { k: "자주 묻는 질문", t: "질문 답이 화면과 다름", fix: "검색용 정보를 화면 글과 똑같이 맞추기", p: "자주 묻는 질문의 검색용 글 맞추기" }],
    [{ code: "sitemap_unknown", where: "", reason: "slow" }, { k: "사이트맵", t: "사이트맵 확인 못 함", fix: "홈페이지 응답이 늦음 · 내일 다시 확인", p: "구글에 주는 페이지 목록" }],
    [{ code: "title_duplicate", where: "주문 안내 외 2곳", count: 3 }, { k: "제목", t: "같은 제목이 3페이지", fix: "페이지마다 다른 제목 붙이기", p: "페이지마다 다른 제목 붙이기" }],
    [{ code: "org_missing", where: "첫 화면" }, { k: "검색용 정보", t: "검색용 정보 없음", fix: "상호·주소·전화번호 넣기", p: "구글에 알려 줄 상호·주소·전화번호 넣기" }],
    [{ code: "access_blocked", where: "첫 화면" }, { k: "접속", t: "점검 접속이 막힘", fix: "홈페이지 업체에 점검 접속 허용 요청", p: "홈페이지 업체에 저희 점검 허용 요청" }],
    [{ code: "title_missing", where: "제품 목록" }, { k: "제목", t: "제목이 없음", fix: "페이지 제목 한 줄 넣기", p: "제품 목록에 제목 넣기" }],
  ];
  for (const [finding, expected] of mock) assert.deepEqual(describeFinding(finding), expected, finding.code);
});

test("목업에 없는 고칠 것은 명세 3장의 글 그대로", () => {
  assert.deepEqual(describeFinding({ code: "noindex", where: "첫 화면" }), { k: "검색 허용", t: "검색에 안 나오게 막혀 있음", fix: "검색 차단 표시 지우기", p: "구글 검색에 나오게 설정 고치기" });
  assert.deepEqual(describeFinding({ code: "h1_missing", where: "첫 화면" }), { k: "큰 제목", t: "큰 제목이 없음", fix: "큰 제목 한 줄 넣기", p: "첫 화면에 큰 제목 넣기" });
  assert.deepEqual(describeFinding({ code: "sitemap_missing" }), { k: "사이트맵", t: "사이트맵 없음", fix: "사이트맵 만들어 올리기", p: "구글에 주는 페이지 목록 만들기" });
  assert.deepEqual([...BAD_CODES].sort(), ["access_blocked", "faq_mismatch", "h1_missing", "h1_multiple", "noindex", "org_missing", "sitemap_missing", "title_duplicate", "title_missing"]);
});

test("확인 못 함과 정상의 코드·글", () => {
  const ids = ["access", "index", "title", "h1", "org", "faq", "sitemap"];
  CHECK_KEYS.forEach((key, index) => {
    assert.equal(okCode(key), `${ids[index]}_ok`);
    assert.equal(unknownCode(key), `${ids[index]}_unknown`);
    assert.deepEqual(describeFinding({ code: okCode(key) }), { k: key, t: "", fix: "", p: "" });
    const unknown = describeFinding({ code: unknownCode(key), reason: "slow" });
    assert.equal(unknown.k, key);
    assert.equal(unknown.t, `${key} 확인 못 함`);
    assert.equal(unknown.fix, "홈페이지 응답이 늦음 · 내일 다시 확인");
    assert.ok(unknown.p.length > 0 && !/[A-Za-z]/.test(unknown.p));
  });
  assert.equal(okCode("없는 항목"), "");
  assert.equal(unknownCode("없는 항목"), "");
  // 이유마다 글이 있고, 세 가지 끝맺음 가운데 하나로 끝난다
  for (const reason of UNKNOWN_REASONS) {
    assert.match(UNKNOWN_REASON_TEXT[reason], / · (내일 다시 확인|직접 열어 확인|등록한 주소 확인)$/, reason);
    assert.equal(describeFinding({ code: "title_unknown", reason }).fix, UNKNOWN_REASON_TEXT[reason]);
  }
  assert.equal(describeFinding({ code: "title_unknown" }).fix, "확인하지 못함 · 내일 다시 확인");
  assert.equal(describeFinding({ code: "title_unknown", reason: "처음 보는 이유" }).fix, "확인하지 못함 · 내일 다시 확인");
});

test("이유를 code 칸 하나에 담았다가 다시 읽을 수 있다", () => {
  assert.equal(storedCode({ code: "sitemap_unknown", reason: "slow" }), "sitemap_unknown:slow");
  assert.equal(storedCode({ code: "sitemap_unknown", reason: "<b>바깥 글</b>" }), "sitemap_unknown");
  assert.equal(storedCode({ code: "title_duplicate", reason: null }), "title_duplicate");
  assert.equal(storedCode({ code: "sitemap_unknown:slow" }), "sitemap_unknown:slow");
  assert.deepEqual(splitCode("sitemap_unknown:slow"), { code: "sitemap_unknown", reason: "slow" });
  assert.deepEqual(splitCode("noindex"), { code: "noindex", reason: "" });
  assert.deepEqual(describeFinding({ code: "sitemap_unknown:slow" }), describeFinding({ code: "sitemap_unknown", reason: "slow" }));
  assert.equal(keyOfCode("sitemap_unknown:slow"), "사이트맵");
  assert.equal(statusOfCode("sitemap_unknown:slow"), "unknown");
  assert.equal(statusOfCode("h1_multiple"), "bad");
  assert.equal(statusOfCode("org_ok"), "ok");
  assert.equal(statusOfCode("처음 보는 코드"), "");
});

test("모르는 코드·빈 값·이상한 쪽 이름에도 예외 없이 답한다", () => {
  assert.equal(describeFinding({ code: "처음 보는 코드" }), null);
  assert.equal(describeFinding(null), null);
  assert.equal(describeFinding({}), null);
  assert.deepEqual(describeFinding({ code: "처음 보는 코드", key: "제목" }).t, "제목 확인 못 함");
  assert.equal(describeFinding({ code: "title_missing" }).p, "페이지에 제목 넣기");
  assert.equal(describeFinding({ code: "title_duplicate", count: "많이" }).t, "같은 제목이 여러 페이지");
  assert.equal(describeFinding({ code: "h1_multiple", count: -1 }).t, "큰 제목이 여러 개");
  assert.equal(describeFinding({ code: "title_missing", where: "제품\n<b>목록</b>\u0000" }).p, "제품 b 목록 /b에 제목 넣기");
  assert.equal(Array.from(cleanWhere("가".repeat(100))).length, 40);
});

/* ───────────── 전체 흐름 ───────────── */

test("문제없는 홈페이지는 7가지 모두 정상", async () => {
  const result = await run(goodSite());
  assert.deepEqual(statuses(result), { 접속: "ok", "검색 허용": "ok", 제목: "ok", "큰 제목": "ok", "검색용 정보": "ok", "자주 묻는 질문": "ok", 사이트맵: "ok" });
  assert.deepEqual(result.paths, ["/robots.txt", "/", "/sitemap.xml", "/about"]);
  assert.deepEqual(result.pages, [
    { url: `${ORIGIN}/`, name: "첫 화면", ok: true, reason: null },
    { url: `${ORIGIN}/about`, name: "회사 소개", ok: true, reason: null },
  ]);
  assert.equal(result.requests, 4);
  for (const item of result.findings) {
    assert.equal(item.where, "");
    assert.equal(item.count, null);
  }
});

test("쉬는 시간 기본값은 3초, robots.txt 가 더 길게 적었으면 그것을 따른다", async () => {
  const sleepsOf = async (routes) => {
    const sleeps = [];
    const calls = [];
    const fetchImpl = async (href) => {
      calls.push(href);
      const route = routes[new URL(href).pathname];
      if (!route) return new Response("없음", { status: 404, headers: { "content-type": "text/html" } });
      return new Response(typeof route === "string" ? route : route.body, { headers: { "content-type": typeof route === "string" ? "text/html" : route.type } });
    };
    const result = await checkHomepage({ host: HOST, fetchImpl, lookup: publicLookup, sleep: async (ms) => { sleeps.push(ms); } });
    assert.equal(result.findings.length, 7);
    return { sleeps, calls };
  };
  const normal = await sleepsOf(goodSite());
  assert.deepEqual(normal.sleeps, [3000, 3000, 3000]);
  const slower = await sleepsOf(goodSite({ "/robots.txt": robotsTxt("User-agent: *\nCrawl-delay: 7\n") }));
  assert.ok(slower.sleeps.length > 0 && slower.sleeps.every((ms) => ms === 7000), JSON.stringify(slower.sleeps));
  const faster = await sleepsOf(goodSite({ "/robots.txt": robotsTxt("User-agent: *\nCrawl-delay: 1\n") }));
  assert.ok(faster.sleeps.every((ms) => ms === 3000), "더 짧게 적혀 있어도 3초보다 빨리 가지 않는다");
});

test("요청 사이마다 intervalMs 만큼 쉰다", async () => {
  const result = await run(goodSite(), { intervalMs: 5000 });
  assert.deepEqual(result.sleeps, [5000, 5000, 5000], "요청 4번 사이에 3번");
  const quick = await run(goodSite(), { intervalMs: 1200 });
  assert.deepEqual(quick.sleeps, [1200, 1200, 1200]);
});

test("요청은 보통 maxPages + 2 번, 읽는 쪽은 첫 화면까지 maxPages 쪽", async () => {
  const links = Array.from({ length: 40 }, (_unused, index) => `<a href="/menu-${index}">메뉴 ${index}</a>`).join("");
  const routes = goodSite({
    "/": page({ head: ORG, body: `<h1>예시 상점</h1><nav>${links}</nav>` }),
    "/sitemap.xml": sitemapXml(...Array.from({ length: 40 }, (_unused, index) => `/item-${index}`)),
  });
  for (let index = 0; index < 40; index += 1) {
    routes[`/menu-${index}`] = page({ title: `메뉴 ${index} | 예시 상점`, body: `<h1>메뉴 ${index}</h1><p>메뉴 ${index} 를 설명하는 글입니다.</p>` });
    routes[`/item-${index}`] = page({ title: `물건 ${index} | 예시 상점`, body: `<h1>물건 ${index}</h1><p>물건 ${index} 를 설명하는 글입니다.</p>` });
  }
  const normal = await run(routes);
  assert.equal(normal.calls.length, 12);
  assert.equal(normal.requests, 12);
  assert.equal(normal.pages.length, 10);
  assert.equal(normal.sleeps.length, 11);
  for (const maxPages of [1, 2, 3, 5]) {
    const result = await run(routes, { maxPages });
    assert.ok(result.calls.length <= maxPages + 2, `maxPages ${maxPages}: ${result.calls.length}번`);
    assert.equal(result.pages.length, maxPages);
    assert.equal(result.sleeps.length, result.calls.length - 1);
  }
});

test("사이트맵을 못 찾아 다른 자리를 더 물어도, 이동이 끝없이 이어져도 요청은 maxPages + 6 번(기본 16번)을 넘지 않는다", async () => {
  const links = Array.from({ length: 40 }, (_unused, index) => `<a href="/menu-${index}">메뉴 ${index}</a>`).join("");
  const routes = goodSite({ "/": page({ head: ORG, body: `<h1>예시 상점</h1><nav>${links}</nav>` }), "/sitemap.xml": null });
  for (let index = 0; index < 40; index += 1) routes[`/menu-${index}`] = page({ title: `메뉴 ${index} | 예시 상점`, body: `<h1>메뉴 ${index}</h1><p>메뉴 ${index} 를 설명하는 글입니다.</p>` });
  const missing = await run(routes);
  assert.deepEqual(missing.paths.slice(0, 5), ["/robots.txt", "/", "/sitemap.xml", "/sitemap_index.xml", "/sitemap-index.xml"]);
  assert.equal(missing.calls.length, 14);
  assert.equal(missing.pages.length, 10);
  assert.equal(missing.by["사이트맵"].code, "sitemap_missing");
  for (const maxPages of [1, 2, 3, 5]) {
    const result = await run(routes, { maxPages });
    assert.equal(result.calls.length, maxPages + 4, `maxPages ${maxPages}`);
    assert.equal(result.pages.length, maxPages);
  }
  // 쪽마다 한 번씩 더 넘어가는 홈페이지: 상한에서 멈춘다
  const hopping = goodSite({ "/": page({ head: ORG, body: `<h1>예시 상점</h1><nav>${links}</nav>` }) });
  for (let index = 0; index < 40; index += 1) {
    hopping[`/menu-${index}`] = { status: 302, type: "", headers: { location: `/menu-${index}/` } };
    hopping[`/menu-${index}/`] = page({ title: `메뉴 ${index} | 예시 상점`, body: `<h1>메뉴 ${index}</h1><p>메뉴 ${index} 를 설명하는 글입니다.</p>` });
  }
  const hopped = await run(hopping);
  assert.equal(hopped.calls.length, 16);
  assert.equal(hopped.requests, 16);
  assert.equal(hopped.findings.length, 7);
});

test("이동이 섞여도 요청 수 한도를 지킨다 (www 로 넘기는 홈페이지)", async () => {
  const links = Array.from({ length: 20 }, (_unused, index) => `<a href="/menu-${index}">메뉴 ${index}</a>`).join("");
  const www = goodSite({
    "/": page({ head: ORG, body: `<h1>예시 상점</h1><nav>${links}</nav>` }),
    "/sitemap.xml": sitemapXml(`https://www.${HOST}/`),
  });
  for (let index = 0; index < 20; index += 1) www[`/menu-${index}`] = page({ title: `메뉴 ${index}`, body: `<h1>메뉴 ${index}</h1><p>메뉴 ${index} 설명 글입니다.</p>` });
  const apex = new Proxy({}, { get: (_target, path) => (typeof path === "string" ? { status: 301, type: "", headers: { location: `https://www.${HOST}${path}` } } : undefined) });
  const result = await run({ [HOST]: apex, [`www.${HOST}`]: www });
  assert.equal(result.calls.length, 13, "이동 1번 + robots·첫 화면·사이트맵 + 쪽 9");
  assert.equal(result.requests, 13);
  assert.ok(result.calls.length <= 10 + 4);
  assert.equal(result.pages.length, 10);
  // 처음 한 번만 이동하고, 그 뒤로는 넘어간 주소(www)로 바로 읽는다
  assert.deepEqual(result.calls.slice(0, 4), [`${ORIGIN}/robots.txt`, `https://www.${HOST}/robots.txt`, `https://www.${HOST}/`, `https://www.${HOST}/sitemap.xml`]);
  assert.equal(result.sleeps.length, 11, "이동은 쉬지 않고 바로 따라간다");
  assert.equal(result.by["접속"].status, "ok");
  assert.equal(result.by["사이트맵"].status, "ok");
});

/* ───────────── robots.txt ───────────── */

test("robots.txt 가 막은 쪽은 읽지 않는다", async () => {
  const result = await run(
    goodSite({
      "/robots.txt": robotsTxt("User-agent: *\nDisallow: /private/\nDisallow: /*.php$\nDisallow: /search\n"),
      "/": page({ head: ORG, body: `<h1>예시 상점</h1><a href="/private/a">비공개</a><a href="/open">열린 쪽</a><a href="/old.php">옛 쪽</a><a href="/private">문턱</a>` }),
      "/sitemap.xml": sitemapXml("/private/b", "/guide"),
      "/open": page({ title: "열린 쪽" }),
      "/guide": page({ title: "안내" }),
      "/private": page({ title: "문턱" }),
      "/private/a": page({ title: "비공개 가" }),
      "/private/b": page({ title: "비공개 나" }),
      "/old.php": page({ title: "옛 쪽" }),
    }),
  );
  assert.deepEqual(result.paths, ["/robots.txt", "/", "/sitemap.xml", "/open", "/private", "/guide"]);
});

test("이동한 곳이 robots.txt 가 막은 쪽이면 따라가지 않는다", async () => {
  const moving = { status: 302, type: "", headers: { location: "/private/landing" } };
  const result = await run(
    goodSite({
      "/robots.txt": robotsTxt("User-agent: *\nDisallow: /private/\n"),
      "/": page({ head: ORG, body: `<h1>예시 상점</h1><a href="/go">가기</a><a href="/about">회사 소개</a>` }),
      "/go": moving,
      "/private/landing": page({ title: null }),
    }),
  );
  assert.deepEqual(result.paths, ["/robots.txt", "/", "/sitemap.xml", "/go", "/about"]);
  assert.deepEqual(result.pages[1], { url: `${ORIGIN}/go`, name: "가기", ok: false, reason: "robots" });
  assert.equal(result.by["제목"].status, "ok");
  // 첫 화면이 막힌 쪽으로 넘어가면 첫 화면을 읽지 못한 것이다
  const home = await run(goodSite({ "/robots.txt": robotsTxt("User-agent: *\nDisallow: /private/\n"), "/": moving }));
  assert.deepEqual(home.paths, ["/robots.txt", "/"]);
  allUnknown(home, "robots");
});

test("우리 이름으로 적은 규칙이 있으면 그것을 따른다", async () => {
  const blocked = await run(goodSite({ "/robots.txt": robotsTxt("User-agent: *\nAllow: /\n\nUser-agent: MomentInsightSiteCheck\nDisallow: /\n") }));
  assert.deepEqual(blocked.paths, ["/robots.txt"], "첫 화면도 읽지 않는다");
  allUnknown(blocked, "robots");
  assert.equal(describeFinding(blocked.by["접속"]).fix, "홈페이지 설정이 점검을 막음 · 직접 열어 확인");

  const invited = await run(goodSite({ "/robots.txt": robotsTxt("User-agent: *\nDisallow: /\n\nUser-agent: momentinsightsitecheck/1.0\nAllow: /\n\nUser-agent: Googlebot\nAllow: /\n") }));
  assert.deepEqual(invited.paths, ["/robots.txt", "/", "/sitemap.xml", "/about"]);
  assert.equal(invited.by["검색 허용"].status, "ok");
});

test("robots.txt 가 없으면(404) 모두 읽고, 읽지 못하면(5xx·시간 초과·429) 그날은 멈춘다", async () => {
  const none = await run(goodSite({ "/robots.txt": null }));
  assert.equal(none.by["접속"].status, "ok");
  assert.equal(none.by["검색 허용"].status, "ok");
  assert.equal(none.calls.length, 4);

  const down = await run(goodSite({ "/robots.txt": { status: 503, body: "잠시 후" } }));
  assert.deepEqual(down.paths, ["/robots.txt"]);
  allUnknown(down, "server");

  const slow = await run(goodSite({ "/robots.txt": hang }), { timeoutMs: 30 });
  assert.deepEqual(slow.paths, ["/robots.txt"]);
  allUnknown(slow, "slow");

  const limited = await run(goodSite({ "/robots.txt": { status: 429, body: "천천히" } }));
  assert.deepEqual(limited.paths, ["/robots.txt"]);
  allUnknown(limited, "blocked");
});

test("robots.txt 가 천천히 오라고 하면 그만큼 쉬고 덜 읽는다", async () => {
  const links = Array.from({ length: 20 }, (_unused, index) => `<a href="/menu-${index}">메뉴 ${index}</a>`).join("");
  const routes = goodSite({
    "/robots.txt": robotsTxt("User-agent: *\nCrawl-delay: 10\nAllow: /\n"),
    "/": page({ head: ORG, body: `<h1>예시 상점</h1>${links}` }),
  });
  for (let index = 0; index < 20; index += 1) routes[`/menu-${index}`] = page({ title: `메뉴 ${index}` });
  const result = await run(routes);
  assert.ok(result.sleeps.every((ms) => ms === 10000), JSON.stringify(result.sleeps));
  assert.equal(result.calls.length, 6, "쉬는 시간 합(55초)이 늘지 않게 6번만");
  const huge = await run({ ...routes, "/robots.txt": robotsTxt("User-agent: *\nCrawl-delay: 600\n") });
  assert.ok(huge.sleeps.every((ms) => ms === 30000));
  assert.equal(huge.calls.length, 3);
});

test("robots 규칙: 가장 긴 규칙이 이기고, 같으면 허용이 이긴다", () => {
  const rules = (text) => parseRobots(text).groups[0].rules;
  const basic = rules("User-agent: *\nDisallow: /shop\nAllow: /shop/open\nDisallow: /*.pdf$\nDisallow: /a*b*c\nDisallow:\n");
  assert.equal(robotsAllows(basic, "/"), true);
  assert.equal(robotsAllows(basic, "/shop"), false);
  assert.equal(robotsAllows(basic, "/shopping"), false);
  assert.equal(robotsAllows(basic, "/shop/open/1"), true);
  assert.equal(robotsAllows(basic, "/file.pdf"), false);
  assert.equal(robotsAllows(basic, "/file.pdf?x=1"), true);
  assert.equal(robotsAllows(basic, "/a1b2c3"), false);
  assert.equal(robotsAllows(basic, "/a1c2b3"), true);
  const tie = rules("User-agent: *\nDisallow: /page\nAllow: /page\n");
  assert.equal(robotsAllows(tie, "/page"), true);
  const korean = rules("User-agent: *\nDisallow: /비공개/\n");
  assert.equal(robotsAllows(korean, "/%EB%B9%84%EA%B3%B5%EA%B0%9C/a"), false);
  assert.equal(robotsAllows(korean, "/공개/a"), true);
  assert.equal(robotsAllows([], "/anything"), true);
});

test("robots.txt 읽기: 묶음·주석·오타·사이트맵", () => {
  const robots = parseRobots(
    "# 주석\r\nUser-agent: a\r\nUser-agent: b\r\nDisallow: /x # 끝 주석\r\n\r\nUser-Agent: Googlebot/2.1\nDissallow: /y\nSitemap: https://example-a.co.kr/map.xml\nuser agent: *\nCrawl-delay: 2\nAllow: /\n잘못된 줄\n: 값만\n",
  );
  assert.deepEqual(robots.groups.map((group) => group.agents), [["a", "b"], ["googlebot"], ["*"]]);
  assert.deepEqual(robots.groups[0].rules, [{ allow: false, path: "/x" }]);
  assert.deepEqual(robots.groups[1].rules, [{ allow: false, path: "/y" }]);
  assert.equal(robots.groups[2].delay, 2);
  assert.deepEqual(robots.sitemaps, ["https://example-a.co.kr/map.xml"]);
  assert.deepEqual(parseRobots("<html><body>User-agent 안내 화면</body></html>").groups, []);
  assert.deepEqual(parseRobots(null).groups, []);
});

/* ───────────── 접속 ───────────── */

test("접속: 403·429 는 막힘, 나머지 항목은 확인 못 함", async () => {
  for (const status of [403, 429]) {
    const result = await run(goodSite({ "/": { status, body: "<html><title>403 Forbidden</title><body>막힘</body></html>" } }));
    assert.deepEqual(result.by["접속"], { key: "접속", status: "bad", code: "access_blocked", where: "첫 화면", count: null, reason: null });
    for (const key of CHECK_KEYS.slice(1)) {
      assert.equal(result.by[key].status, "unknown", key);
      assert.equal(result.by[key].reason, "blocked", key);
    }
    assert.deepEqual(result.paths, ["/robots.txt", "/"], "막힌 뒤에는 더 두드리지 않는다");
  }
});

test("접속: 사람인지 확인하는 화면이면 200·503 이어도 막힘", async () => {
  const challenge = `<!DOCTYPE html><html><head><title>Just a moment...</title></head><body><noscript>Enable JavaScript and cookies to continue</noscript><script src="/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1"></script></body></html>`;
  for (const route of [
    { status: 200, body: challenge },
    { status: 503, body: challenge },
    { status: 503, body: "<html></html>", headers: { "cf-mitigated": "challenge" } },
    { status: 200, body: "<html><head><title>Attention Required! | Cloudflare</title></head><body>Sorry, you have been blocked</body></html>" },
  ]) {
    const result = await run(goodSite({ "/": route }));
    assert.equal(result.by["접속"].code, "access_blocked", JSON.stringify(route).slice(0, 60));
    assert.equal(result.by["제목"].status, "unknown");
  }
  // 보통 화면에 같은 회사의 다른 스크립트가 들어 있는 것은 막힘이 아니다
  const normal = await run(goodSite({ "/": page({ head: `${ORG}<script src="/cdn-cgi/challenge-platform/scripts/jsd/main.js"></script>` }) }));
  assert.equal(normal.by["접속"].status, "ok");
});

test("접속: 5xx·시간 초과·DNS 실패는 고장이 아니라 확인 못 함", async () => {
  const server = await run(goodSite({ "/": { status: 500, body: "오류" } }));
  allUnknown(server, "server");
  assert.equal(describeFinding(server.by["접속"]).t, "접속 확인 못 함");
  const bad = await run(goodSite({ "/": { status: 502, body: "<html><title>502 Bad Gateway</title></html>" } }));
  allUnknown(bad, "server");
  const slow = await run(goodSite({ "/": hang }), { timeoutMs: 30 });
  allUnknown(slow, "slow");
  const refused = await run(
    goodSite({
      "/": () => {
        throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
      },
    }),
  );
  allUnknown(refused, "connect");
  const dns = await run(goodSite(), {
    lookup: async () => {
      throw Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" });
    },
  });
  allUnknown(dns, "connect");
  assert.equal(dns.calls.length, 0);
  const gone = await run(goodSite({ "/": null }));
  allUnknown(gone, "not_found");
  const notPage = await run(goodSite({ "/": { type: "application/pdf", body: "%PDF" } }));
  allUnknown(notPage, "unreadable");
});

test("본래 화면이 아닐 수 있는 작은 안내 화면(차단·점검·오류)은 판정하지 않는다", async () => {
  const notice = (text) => `<!doctype html><html><head><meta charset="utf-8"><title>안내</title></head><body><div><p>${text}</p><p>문의는 홈페이지 관리자에게 해 주세요. 이용에 불편을 드려 죄송합니다. 감사합니다.</p></div></body></html>`;
  for (const [text, reason] of [
    ["비정상적인 접근이 감지되어 접속이 차단되었습니다.", "blocked"],
    ["Access Denied. You don't have permission to access this page.", "blocked"],
    ["로봇이 아닙니다 확인을 위해 보안문자를 입력해 주세요.", "blocked"],
    ["지금은 서비스 점검 중입니다. 잠시 후 다시 찾아 주세요.", "server"],
    ["홈페이지 준비중입니다. 곧 찾아뵙겠습니다.", "server"],
    ["Error establishing a database connection", "server"],
  ]) {
    const result = await run(goodSite({ "/": notice(text) }));
    allUnknown(result, reason);
    assert.deepEqual(result.paths, ["/robots.txt", "/"], text);
  }
  // 글과 메뉴가 넉넉한 보통 화면은 같은 낱말이 있어도 판정한다
  const menu = Array.from({ length: 8 }, (_unused, index) => `<a href="/menu-${index}">메뉴 ${index}</a>`).join("");
  const normal = await run(goodSite({ "/": page({ head: ORG, body: `<h1>예시 상점</h1><nav>${menu}</nav><p>새 물건을 준비 중입니다.</p>` }) }), { maxPages: 1 });
  assert.equal(normal.by["접속"].status, "ok");
  assert.equal(normal.by["큰 제목"].status, "ok");
  // 안쪽 쪽이 그런 화면이면 제목이 없다고 하지 않는다. 그 쪽을 읽지 못한 것이라 정상이라고도 하지 않는다
  const inner = await run(goodSite({ "/about": notice("이 페이지는 준비 중입니다.").replace("<title>안내</title>", "") }));
  assert.equal(inner.by["제목"].status, "unknown");
  assert.equal(inner.by["제목"].reason, "server");
  assert.deepEqual(inner.pages[1], { url: `${ORIGIN}/about`, name: "회사 소개", ok: false, reason: "server" });
});

test("다른 도메인으로 넘어가면 멈춘다", async () => {
  const result = await run(goodSite({ "/": { status: 301, type: "", headers: { location: "https://other.example.net/" } } }));
  allUnknown(result, "moved");
  assert.deepEqual(result.calls, [`${ORIGIN}/robots.txt`, `${ORIGIN}/`], "다른 도메인으로는 요청하지 않는다");
  assert.equal(describeFinding(result.by["접속"]).fix, "다른 주소로 넘어감 · 등록한 주소 확인");

  const robotsMoved = await run(goodSite({ "/robots.txt": { status: 302, type: "", headers: { location: "https://smartstore.naver.com/robots.txt" } } }));
  allUnknown(robotsMoved, "moved");
  assert.equal(robotsMoved.calls.length, 1);

  // 안쪽 쪽 하나가 밖으로 넘어가는 것은 그 쪽만 버린다
  const inner = await run(goodSite({ "/about": { status: 302, type: "", headers: { location: "https://other.example.net/about" } } }));
  assert.equal(inner.by["접속"].status, "ok");
  assert.equal(inner.by["제목"].status, "ok");
  assert.ok(inner.calls.every((href) => new URL(href).hostname === HOST));
  assert.deepEqual(inner.pages[1], { url: `${ORIGIN}/about`, name: "회사 소개", ok: false, reason: "moved" });
});

test("사설 주소로 풀리는 호스트·등록할 수 없는 주소는 한 번도 요청하지 않는다", async () => {
  for (const address of ["10.0.0.5", "127.0.0.1", "169.254.169.254", "192.168.1.1", "100.64.0.1", "198.18.0.1", "::1", "fe80::1", "::ffff:10.0.0.1", "fd00:ec2::254"]) {
    const result = await run(goodSite(), { lookup: async () => [{ address, family: address.includes(":") ? 6 : 4 }] });
    allUnknown(result, "not_allowed");
    assert.equal(result.calls.length, 0, address);
  }
  for (const host of ["127.0.0.1", "localhost", "blog.naver.com", "smartstore.naver.com", "co.kr", "", null, "example-a.co.kr/path", "https://example-a.co.kr", "example-a.co.kr:8443", "[::1]"]) {
    const result = await run(goodSite(), { host });
    allUnknown(result, "not_allowed");
    assert.equal(result.calls.length, 0, String(host));
    assert.deepEqual(result.sleeps, []);
  }
});

test("1MB 가 넘는 응답은 읽다가 끊고 확인 못 함으로 둔다", async () => {
  let cancelled = false;
  const big = () =>
    new Response(
      new ReadableStream({
        pull(controller) {
          controller.enqueue(new Uint8Array(128 * 1024).fill(97));
        },
        cancel() {
          cancelled = true;
        },
      }),
      { headers: { "content-type": "text/html" } },
    );
  const result = await run(goodSite({ "/": big }));
  allUnknown(result, "large");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(cancelled, true);
  assert.equal(describeFinding(result.by["접속"]).fix, "페이지가 너무 큼 · 직접 열어 확인");

  // 안쪽 쪽 하나가 너무 크면 그 쪽은 읽지 못한 것이다(첫 화면만 보는 항목은 그대로 판정한다)
  const inner = await run(goodSite({ "/about": big }));
  assert.equal(inner.by["제목"].status, "unknown");
  assert.equal(inner.by["제목"].reason, "large");
  assert.equal(inner.by["큰 제목"].status, "ok");
  assert.deepEqual(inner.pages[1], { url: `${ORIGIN}/about`, name: "회사 소개", ok: false, reason: "large" });
});

/* ───────────── 검색 허용 ───────────── */

test("검색 허용: 첫 화면의 noindex 표시는 고칠 것", async () => {
  for (const head of [
    `<meta name="robots" content="noindex">`,
    `<meta name="ROBOTS" content="NOINDEX, NOFOLLOW">`,
    `<meta content="follow, noindex" name="robots">`,
    `<meta name="googlebot" content="noindex">`,
    `<meta name="robots" content="none">`,
    `<meta name=robots content=noindex>`,
  ]) {
    const result = await run(goodSite({ "/": page({ head: ORG + head }) }));
    assert.deepEqual(result.by["검색 허용"], { key: "검색 허용", status: "bad", code: "noindex", where: "첫 화면", count: null, reason: null }, head);
  }
});

test("검색 허용: 응답 머리글 X-Robots-Tag 의 noindex 도 고칠 것, 다른 로봇에게만 건 것은 아니다", async () => {
  for (const value of ["noindex", "NOINDEX, nofollow", "none", "googlebot: noindex", "noarchive, noindex"]) {
    const result = await run(goodSite({ "/": { body: page({ head: ORG }), headers: { "x-robots-tag": value } } }));
    assert.equal(result.by["검색 허용"].code, "noindex", value);
  }
  for (const value of ["otherbot: noindex", "noarchive", "index, follow", "max-snippet:-1, max-image-preview:large", "bingbot: noindex, nofollow"]) {
    const result = await run(goodSite({ "/": { body: page({ head: ORG }), headers: { "x-robots-tag": value } } }));
    assert.equal(result.by["검색 허용"].status, "ok", value);
  }
});

test("검색 허용: 주석·script·template·noscript 안의 표시나 다른 이름의 meta 는 세지 않는다", async () => {
  for (const head of [
    `<!-- <meta name="robots" content="noindex"> -->`,
    `<script>var s = '<meta name="robots" content="noindex">';</script>`,
    `<template><meta name="robots" content="noindex"></template>`,
    `<noscript><meta name="robots" content="noindex"></noscript>`,
    `<meta name="robots" content="index, follow">`,
    `<meta name="description" content="noindex 를 설명하는 글">`,
    `<meta name="robots" content="max-image-preview:large, noindexing">`,
    `<meta name="bingbot" content="noindex">`,
  ]) {
    const result = await run(goodSite({ "/": page({ head: ORG + head }) }));
    assert.equal(result.by["검색 허용"].status, "ok", head);
  }
});

test("검색 허용: robots.txt 가 구글봇에게 전체를 막으면 고칠 것", async () => {
  // 모두에게 막음 → 우리도 첫 화면을 읽지 않는다. 그래도 이 항목은 robots.txt 만으로 확실하다.
  const everyone = await run(goodSite({ "/robots.txt": robotsTxt("User-agent: *\nDisallow: /\n") }));
  assert.deepEqual(everyone.paths, ["/robots.txt"]);
  assert.deepEqual(everyone.by["검색 허용"], { key: "검색 허용", status: "bad", code: "noindex", where: "robots.txt", count: null, reason: null });
  for (const key of CHECK_KEYS.filter((name) => name !== "검색 허용")) {
    assert.equal(everyone.by[key].status, "unknown", key);
    assert.equal(everyone.by[key].reason, "robots", key);
  }
  // 구글봇에게만 막음 → 우리는 읽을 수 있으니 나머지는 평소대로 본다
  const onlyGoogle = await run(goodSite({ "/robots.txt": robotsTxt("User-agent: Googlebot\nDisallow: /\n\nUser-agent: *\nAllow: /\n") }));
  assert.equal(onlyGoogle.by["검색 허용"].code, "noindex");
  assert.equal(onlyGoogle.by["검색 허용"].where, "robots.txt");
  assert.equal(onlyGoogle.by["접속"].status, "ok");
  assert.equal(onlyGoogle.by["제목"].status, "ok");
  // 구글봇은 따로 열어 두었다
  const googleOpen = await run(goodSite({ "/robots.txt": robotsTxt("User-agent: *\nDisallow: /\n\nUser-agent: Googlebot\nAllow: /\n") }));
  assert.equal(googleOpen.by["검색 허용"].status, "unknown");
  assert.equal(googleOpen.by["검색 허용"].reason, "robots");
});

test("검색 허용: 일부만 막은 robots.txt 는 고칠 것이 아니다", async () => {
  for (const body of [
    "User-agent: *\nDisallow: /admin\nDisallow: /cart\n",
    "User-agent: *\nDisallow:\n",
    "User-agent: Googlebot-Image\nDisallow: /\n\nUser-agent: *\nAllow: /\n",
    "User-agent: Yeti\nDisallow: /\n",
  ]) {
    const result = await run(goodSite({ "/robots.txt": robotsTxt(body) }));
    assert.equal(result.by["검색 허용"].status, "ok", body);
  }
  // 전체를 막고 일부만 연 경우: 첫 화면이 열려 있으면 정상, 첫 화면이 닫혀 있으면 고칠 것
  const homeOpen = await run(goodSite({ "/robots.txt": robotsTxt("User-agent: Googlebot\nDisallow: /\nAllow: /$\nAllow: /about\n\nUser-agent: *\nAllow: /\n") }));
  assert.equal(homeOpen.by["검색 허용"].status, "ok");
  const homeShut = await run(goodSite({ "/robots.txt": robotsTxt("User-agent: Googlebot\nDisallow: /\nAllow: /about\n\nUser-agent: *\nAllow: /\n") }));
  assert.equal(homeShut.by["검색 허용"].code, "noindex");
  assert.equal(homeShut.by["검색 허용"].where, "robots.txt");
});

const googleRobots = (rules, others = "Allow: /") => robotsTxt(`User-agent: Googlebot\n${rules}\n\nUser-agent: *\n${others}\n`);
const indexOf = async (robotsBody, overrides = {}) => (await run(goodSite({ "/robots.txt": robotsBody, ...overrides }))).by["검색 허용"];
const ROBOTS_BAD = { key: "검색 허용", status: "bad", code: "noindex", where: "robots.txt", count: null, reason: null };

test("검색 허용: 구글봇 규칙을 첫 화면 주소에 실제로 맞춰 본다 (전체 차단이 아니어도 첫 화면이 막혔으면 고칠 것)", async () => {
  // 첫 화면만 막음
  assert.deepEqual(await indexOf(googleRobots("Disallow: /$")), ROBOTS_BAD);
  // 전체를 막고 첫 화면만 열어 둠: 가장 긴 규칙(/$)이 이긴다
  assert.equal((await indexOf(googleRobots("Disallow: /\nAllow: /$"))).status, "ok");
  // 길이가 같으면 허용이 이긴다
  assert.equal((await indexOf(googleRobots("Disallow: /\nAllow: /"))).status, "ok");
  assert.equal((await indexOf(googleRobots("Allow: /\nDisallow: /"))).status, "ok");
  // 첫 화면과 상관없는 규칙
  for (const rules of ["Disallow: /*.php$", "Disallow: /*?*", "Disallow: /admin/\nDisallow: /*.pdf$", "Disallow: /index.php", "Disallow: /m$"]) {
    assert.equal((await indexOf(googleRobots(rules))).status, "ok", rules);
  }
  // 빈 Disallow 는 아무것도 막지 않는다
  assert.equal((await indexOf(googleRobots("Disallow:"))).status, "ok");
  assert.equal((await indexOf(robotsTxt("User-agent: *\nDisallow:\n"))).status, "ok");
  // `*` 로 시작하는 규칙·겹친 `*`
  assert.deepEqual(await indexOf(googleRobots("Disallow: *")), ROBOTS_BAD);
  assert.deepEqual(await indexOf(googleRobots("Disallow: /**")), ROBOTS_BAD);
  assert.deepEqual(await indexOf(googleRobots("Disallow: /*$")), ROBOTS_BAD);
});

test("검색 허용: 구글봇 묶음이 있으면 그것만, 없으면 `*` 묶음으로 본다", async () => {
  // `*` 는 열고 구글봇에게만 첫 화면을 막음
  assert.deepEqual(await indexOf(googleRobots("Disallow: /$", "Allow: /")), ROBOTS_BAD);
  // `*` 는 막고(우리도 못 읽는다) 구글봇에게는 열어 둠 → 고칠 것이 아니다. 우리가 못 읽어 확인 못 함
  const reversed = await run(goodSite({ "/robots.txt": googleRobots("Allow: /", "Disallow: /$") }));
  assert.deepEqual(reversed.paths, ["/robots.txt"]);
  assert.equal(reversed.by["검색 허용"].status, "unknown");
  assert.equal(reversed.by["검색 허용"].reason, "robots");
  // 구글봇 묶음이 없으면 `*` 묶음: 첫 화면만 막아도 고칠 것(우리도 첫 화면을 읽지 않는다)
  const star = await run(goodSite({ "/robots.txt": robotsTxt("User-agent: *\nDisallow: /$\n") }));
  assert.deepEqual(star.paths, ["/robots.txt"]);
  assert.deepEqual(star.by["검색 허용"], ROBOTS_BAD);
  assert.equal(star.by["접속"].reason, "robots");
  // 구글봇 묶음이 여럿이면 합쳐서 본다. 다른 구글 로봇(그림용)의 규칙은 보지 않는다
  assert.deepEqual(await indexOf(robotsTxt("User-agent: Googlebot\nAllow: /shop\n\nUser-agent: Googlebot\nDisallow: /$\n\nUser-agent: *\nAllow: /\n")), ROBOTS_BAD);
  assert.equal((await indexOf(robotsTxt("User-agent: Googlebot-Image\nDisallow: /$\n\nUser-agent: *\nAllow: /\n"))).status, "ok");
  // 구글봇 묶음에 규칙이 하나도 없으면 `*` 묶음을 보지 않는다(모두 허용)
  const emptyGroup = await run(goodSite({ "/robots.txt": robotsTxt("User-agent: Googlebot\nCrawl-delay: 1\n\nUser-agent: MomentInsightSiteCheck\nAllow: /\n\nUser-agent: *\nDisallow: /\n") }));
  assert.equal(emptyGroup.by["검색 허용"].status, "ok");
});

test("검색 허용: 첫 화면이 다른 주소로 넘어가면 도착한 주소로 본다", async () => {
  const moved = { "/": { status: 302, type: "", headers: { location: "/main" } }, "/main": page({ head: ORG }) };
  // 도착한 주소가 막혀 있다
  assert.deepEqual(await indexOf(googleRobots("Disallow: /main"), moved), ROBOTS_BAD);
  assert.deepEqual(await indexOf(googleRobots("Disallow: /*ain$"), moved), ROBOTS_BAD);
  // 둘 다 열려 있다
  assert.equal((await indexOf(googleRobots("Disallow: /admin"), moved)).status, "ok");
  // "/" 는 막혔는데 도착한 주소는 열려 있다: 사람이 본다
  const half = await indexOf(googleRobots("Disallow: /$"), moved);
  assert.equal(half.status, "unknown");
  assert.equal(half.reason, "manual");
  // "/" 가 막혔고 첫 화면을 읽지 못했으면 robots.txt 만으로 고칠 것
  assert.deepEqual(await indexOf(googleRobots("Disallow: /$"), { "/": { status: 500, body: "" } }), ROBOTS_BAD);
});

// 등록한 주소(example-a.co.kr)의 robots.txt 는 넘어가지 않고, 첫 화면만 www 로 넘어가는 홈페이지(아주 흔하다)
const toWww = (path) => ({ status: 301, type: "", headers: { location: `https://www.${HOST}${path}` } });
const wwwSite = (www = {}, apex = {}) => ({
  [HOST]: { "/robots.txt": robotsTxt(), "/": toWww("/"), ...apex },
  [`www.${HOST}`]: {
    "/robots.txt": robotsTxt(),
    "/": page({ head: ORG, body: `<h1>예시 상점</h1><nav><a href="/about">회사 소개</a></nav>` }),
    "/sitemap.xml": { type: "application/xml", body: `<?xml version="1.0"?><urlset><url><loc>https://www.${HOST}/about</loc></url></urlset>` },
    "/about": page({ title: "회사 소개 | 예시 상점", body: "<h1>회사 소개</h1><p>예시 상점을 소개하는 글입니다.</p>" }),
    ...www,
  },
});

test("첫 화면이 www 로 넘어가면 도착한 호스트의 robots.txt 를 한 번 더 읽고 그 규칙으로 판정한다", async () => {
  const result = await run(wwwSite());
  assert.deepEqual(result.calls, [
    `${ORIGIN}/robots.txt`,
    `${ORIGIN}/`,
    `https://www.${HOST}/`,
    `https://www.${HOST}/robots.txt`,
    `https://www.${HOST}/sitemap.xml`,
    `https://www.${HOST}/about`,
  ]);
  assert.equal(result.sleeps.length, 4, "이동은 쉬지 않고, 요청 5번 사이에 4번 쉰다");
  for (const key of CHECK_KEYS) assert.equal(result.by[key].status, "ok", key);
  assert.equal(result.pages[0].url, `https://www.${HOST}/`);
  // 도착한 호스트에 robots.txt 가 없는 것(404)은 분명하다 → 정상
  assert.equal((await run(wwwSite({ "/robots.txt": null }))).by["검색 허용"].status, "ok");
});

test("도착한 호스트의 규칙이 등록한 호스트의 규칙과 다르면 도착한 쪽을 따른다", async () => {
  // 등록한 호스트는 열려 있는데 도착한 호스트가 구글봇에게 첫 화면을 막았다
  const shut = await run(wwwSite({ "/robots.txt": googleRobots("Disallow: /$") }));
  assert.deepEqual(shut.by["검색 허용"], ROBOTS_BAD);
  assert.equal(shut.by["큰 제목"].status, "ok", "우리는 읽을 수 있으니 나머지는 본다");
  // 등록한 호스트는 /about 을 막았지만 도착한 호스트는 /private 만 막았다 → 쪽 읽기는 도착한 쪽 규칙
  const rules = await run(
    wwwSite(
      {
        "/robots.txt": robotsTxt(`User-agent: *\nDisallow: /private/\nSitemap: https://www.${HOST}/maps/pages.xml\n`),
        "/": page({ head: ORG, body: `<h1>예시 상점</h1><nav><a href="/about">회사 소개</a><a href="/private/a">비공개</a></nav>` }),
        "/maps/pages.xml": { type: "application/xml", body: `<?xml version="1.0"?><urlset><url><loc>https://www.${HOST}/guide</loc></url></urlset>` },
        "/guide": page({ title: "이용 안내 | 예시 상점" }),
        "/private/a": page({ title: null }),
      },
      { "/robots.txt": robotsTxt("User-agent: *\nDisallow: /about\nSitemap: https://example-a.co.kr/old-map.xml\n") },
    ),
  );
  assert.deepEqual(rules.paths, ["/robots.txt", "/", "/", "/robots.txt", "/maps/pages.xml", "/about", "/guide"]);
  assert.equal(rules.by["사이트맵"].status, "ok", "사이트맵 줄도 도착한 호스트의 것을 쓴다");
  assert.equal(rules.by["제목"].status, "ok");
  // 도착한 호스트가 더 천천히 오라고 하면 그때부터 그것을 따른다
  const slow = await run(wwwSite({ "/robots.txt": robotsTxt("User-agent: *\nCrawl-delay: 9\n") }));
  assert.deepEqual(slow.sleeps.slice(0, 2), [5000, 5000]);
  assert.ok(slow.sleeps.slice(2).every((ms) => ms === 9000), JSON.stringify(slow.sleeps));
  // 등록한 주소의 "/" 는 구글봇에게 막혀 있는데 도착한 주소는 열려 있다: 사람이 본다
  const half = await run(wwwSite({}, { "/robots.txt": googleRobots("Disallow: /") }));
  assert.equal(half.by["검색 허용"].status, "unknown");
  assert.equal(half.by["검색 허용"].reason, "manual");
});

test("도착한 호스트의 robots.txt 를 읽지 못했을 때만 확인 못 함", async () => {
  // 서버 오류·시간 초과·429: 그 호스트의 화면으로는 아무것도 단정하지 않는다(접속만 사실대로)
  for (const [route, reason, options] of [
    [{ status: 503, body: "" }, "server", {}],
    [{ status: 429, body: "" }, "blocked", {}],
    [hang, "slow", { timeoutMs: 30 }],
  ]) {
    const result = await run(wwwSite({ "/robots.txt": route }), options);
    assert.equal(result.by["접속"].status, "ok", reason);
    for (const key of CHECK_KEYS.slice(1)) {
      assert.equal(result.by[key].status, "unknown", `${key} ${reason}`);
      assert.equal(result.by[key].reason, reason, `${key} ${reason}`);
    }
    assert.equal(result.calls.length, 4, "더 읽지 않는다");
  }
  // 거절(403): 구글봇에게 무엇을 주는지 모른다 → 검색 허용만 확인 못 함, 나머지는 본다
  const refused = await run(wwwSite({ "/robots.txt": { status: 403, body: "" } }));
  assert.equal(refused.by["검색 허용"].status, "unknown");
  assert.equal(refused.by["검색 허용"].reason, "blocked");
  assert.equal(refused.by["큰 제목"].status, "ok");
  // 그래도 첫 화면의 차단 표시는 확실하다
  const marked = await run(wwwSite({ "/robots.txt": { status: 403, body: "" }, "/": page({ head: `${ORG}<meta name="robots" content="noindex">` }) }));
  assert.deepEqual(marked.by["검색 허용"], { key: "검색 허용", status: "bad", code: "noindex", where: "첫 화면", count: null, reason: null });
  // 도착한 호스트가 우리에게 첫 화면을 막았다: 이미 받은 글은 쓰지 않는다
  const forUs = await run(wwwSite({ "/robots.txt": robotsTxt("User-agent: Googlebot\nAllow: /\n\nUser-agent: *\nDisallow: /\n") }));
  assert.equal(forUs.calls.length, 4);
  assert.equal(forUs.by["접속"].status, "ok");
  for (const key of CHECK_KEYS.slice(1)) assert.equal(forUs.by[key].reason, "robots", key);
  const forAll = await run(wwwSite({ "/robots.txt": robotsTxt("User-agent: *\nDisallow: /\n") }));
  assert.deepEqual(forAll.by["검색 허용"], ROBOTS_BAD);
  assert.equal(forAll.by["큰 제목"].reason, "robots");
  // 시간이 모자라 도착한 호스트의 robots.txt 를 읽지 못했다
  let clock = 0;
  const cut = await run(wwwSite(), { now: () => clock, sleep: async (ms) => { clock += ms; }, budgetMs: 9000 });
  assert.equal(cut.calls.length, 3);
  assert.equal(cut.by["검색 허용"].reason, "skipped");
});

test("출발 호스트의 robots.txt 를 거절당했으면, 도착한 호스트가 허용이어도 검색 허용은 정상이 아니다", async () => {
  for (const [status, reason] of [[403, "blocked"], [401, "unreadable"], [400, "unreadable"]]) {
    const result = await run(wwwSite({}, { "/robots.txt": { status, body: "" } }));
    assert.deepEqual(result.by["검색 허용"], { key: "검색 허용", status: "unknown", code: "index_unknown", where: "", count: null, reason }, String(status));
    assert.equal(result.calls.includes(`https://www.${HOST}/robots.txt`), true, "도착한 호스트의 규칙은 읽는다");
    for (const key of ["접속", "제목", "큰 제목", "검색용 정보", "사이트맵"]) assert.equal(result.by[key].status, "ok", `${key} ${status}`);
  }
  // 출발 호스트에 robots.txt 가 없는 것(404·410)은 분명하다 → 도착한 호스트의 규칙으로 판정
  assert.equal((await run(wwwSite({}, { "/robots.txt": null }))).by["검색 허용"].status, "ok");
  assert.equal((await run(wwwSite({}, { "/robots.txt": { status: 410, body: "" } }))).by["검색 허용"].status, "ok");
  // 도착한 호스트에서 막힌 것이 확실하면 고칠 것 그대로
  const shut = await run(wwwSite({ "/robots.txt": googleRobots("Disallow: /") }, { "/robots.txt": { status: 403, body: "" } }));
  assert.deepEqual(shut.by["검색 허용"], ROBOTS_BAD);
  const marked = await run(wwwSite({ "/": page({ head: `${ORG}<meta name="robots" content="noindex">` }) }, { "/robots.txt": { status: 403, body: "" } }));
  assert.equal(marked.by["검색 허용"].code, "noindex");
  assert.equal(marked.by["검색 허용"].where, "첫 화면");
  // 둘 다 거절당했을 때도 확인 못 함
  const both = await run(wwwSite({ "/robots.txt": { status: 401, body: "" } }, { "/robots.txt": { status: 403, body: "" } }));
  assert.equal(both.by["검색 허용"].status, "unknown");
});

test("사이트맵 선언은 적힌 주소 그대로만 다룬다 (호스트를 바꿔 읽지 않는다)", async () => {
  const map = (...urls) => ({ type: "application/xml", body: `<?xml version="1.0"?><urlset>${urls.map((url) => `<url><loc>${url}</loc></url>`).join("")}</urlset>` });
  const declare = (...lines) => robotsTxt(`User-agent: *\nAllow: /\n${lines.map((line) => `Sitemap: ${line}\n`).join("")}`);
  // ① www 쪽 robots.txt 에 www 주소의 사이트맵이 적혀 있다 → 그 주소를 읽는다
  const exact = await run(wwwSite({ "/robots.txt": declare(`https://www.${HOST}/sitemap.xml`) }));
  assert.equal(exact.by["사이트맵"].status, "ok");
  assert.deepEqual(exact.calls.slice(3, 5), [`https://www.${HOST}/robots.txt`, `https://www.${HOST}/sitemap.xml`]);
  // ② Sitemap 줄이 없다 → 기본 자리(지금 읽는 호스트의 /sitemap.xml)를 본다
  const standard = await run(wwwSite());
  assert.equal(standard.by["사이트맵"].status, "ok");
  assert.equal(standard.calls[4], `https://www.${HOST}/sitemap.xml`);
  // ③ www 홈페이지인데 www 없는 주소가 적혀 있다 → www 로 바꿔 읽지 않고, 적힌 주소(다른 호스트)도 읽지 않는다
  const routes = wwwSite({ "/robots.txt": declare(`https://${HOST}/maps.xml`), "/maps.xml": map(`https://www.${HOST}/about`), "/sitemap.xml": null }, { "/maps.xml": map(`https://${HOST}/about`) });
  const other = await run(routes);
  assert.equal(other.calls.some((href) => href.endsWith("/maps.xml")), false, "어느 호스트의 maps.xml 도 읽지 않는다");
  assert.deepEqual(other.by["사이트맵"], { key: "사이트맵", status: "unknown", code: "sitemap_unknown", where: "", count: null, reason: "manual" });
  //    기본 자리에 사이트맵이 있으면 그것으로 정상
  const otherButStandard = await run(wwwSite({ "/robots.txt": declare(`https://${HOST}/maps.xml`) }));
  assert.equal(otherButStandard.by["사이트맵"].status, "ok");
  assert.equal(otherButStandard.calls.some((href) => href.endsWith("/maps.xml")), false);
  // ④ www 없는 홈페이지에 www 주소·http 주소·다른 하위 호스트 주소가 적혀 있을 때도 같다
  for (const line of [`https://www.${HOST}/maps.xml`, `http://${HOST}/maps.xml`, `https://cdn.${HOST}/maps.xml`, `https://${HOST}:8443/maps.xml`]) {
    const result = await run(goodSite({ "/robots.txt": declare(line), "/maps.xml": map(`${ORIGIN}/about`), "/sitemap.xml": null }));
    assert.equal(result.calls.some((href) => href.includes("maps.xml")), false, line);
    assert.equal(result.by["사이트맵"].status, "unknown", line);
    assert.equal(result.by["사이트맵"].reason, "manual", line);
  }
  // ⑤ 여러 줄 가운데 지금 읽는 호스트의 것이 있으면 그것을 읽는다
  const mixed = await run(goodSite({ "/robots.txt": declare(`https://www.${HOST}/a.xml`, `${ORIGIN}/b.xml`), "/b.xml": map(`${ORIGIN}/about`), "/sitemap.xml": null }));
  assert.equal(mixed.by["사이트맵"].status, "ok");
  assert.deepEqual(mixed.paths.slice(2, 3), ["/b.xml"]);
  // ⑥ 색인 파일 안의 주소도 그대로만: 다른 호스트의 파일은 읽지 않는다
  const index = { type: "application/xml", body: `<?xml version="1.0"?><sitemapindex><sitemap><loc>https://www.${HOST}/pages.xml</loc></sitemap></sitemapindex>` };
  const child = await run(goodSite({ "/sitemap.xml": index, "/pages.xml": map(`${ORIGIN}/about`) }));
  assert.equal(child.calls.some((href) => href.includes("pages.xml")), false);
  assert.equal(child.by["사이트맵"].reason, "manual");
  // ⑦ 쪽 주소는 지금 읽는 호스트로 맞춰 읽는다(사이트맵 안의 쪽 주소가 www 유무만 다를 때)
  const pagesOnApex = await run(wwwSite({ "/sitemap.xml": map(`https://${HOST}/about`) }));
  assert.equal(pagesOnApex.by["사이트맵"].status, "ok");
  assert.equal(pagesOnApex.calls.at(-1), `https://www.${HOST}/about`);
});

test("www 로 넘어가고 사이트맵도 없는 홈페이지: 요청은 16번(maxPages + 6)이고 읽으려던 9쪽을 다 읽는다", async () => {
  const links = Array.from({ length: 40 }, (_unused, index) => `<a href="/menu-${index}">메뉴 ${index}</a>`).join("");
  const www = { "/": page({ head: ORG, body: `<h1>예시 상점</h1><nav>${links}</nav>` }), "/sitemap.xml": null };
  for (let index = 0; index < 40; index += 1) www[`/menu-${index}`] = page({ title: `메뉴 ${index} | 예시 상점`, body: `<h1>메뉴 ${index}</h1><p>메뉴 ${index} 를 설명하는 글입니다.</p>` });
  const result = await run(wwwSite(www));
  assert.equal(result.calls.length, 16, "robots 1 + 첫 화면 2 + 도착 robots 1 + 사이트맵 자리 3 + 쪽 9");
  assert.equal(result.requests, 16);
  assert.equal(result.pages.length, 10);
  assert.equal(result.sleeps.length, 14);
  assert.equal(result.by["사이트맵"].code, "sitemap_missing");
  assert.equal(result.by["제목"].status, "ok", "상한 안에서 읽으려던 쪽을 다 읽었다");
  assert.ok(result.calls.slice(3).every((href) => new URL(href).hostname === `www.${HOST}`));
});

test("다른 하위 호스트의 쪽은 읽지 않고, www 유무만 다른 주소는 지금 읽는 호스트로 맞춘다", async () => {
  const result = await run(
    wwwSite({
      "/": page({ head: ORG, body: `<h1>예시 상점</h1><nav><a href="https://${HOST}/about">회사 소개</a><a href="https://blog.${HOST}/post">블로그</a><a href="https://shop.${HOST}/">상점</a></nav>` }),
      "/sitemap.xml": { type: "application/xml", body: `<?xml version="1.0"?><urlset><url><loc>https://${HOST}/guide</loc></url><url><loc>https://blog.${HOST}/other</loc></url></urlset>` },
      "/guide": page({ title: "이용 안내 | 예시 상점" }),
      // 쪽 하나가 다른 하위 호스트로 넘어간다 → 따라가지 않는다
      "/about": { status: 302, type: "", headers: { location: `https://shop.${HOST}/about` } },
    }),
  );
  assert.deepEqual(result.calls.slice(4), [`https://www.${HOST}/sitemap.xml`, `https://www.${HOST}/about`, `https://www.${HOST}/guide`]);
  assert.deepEqual(result.pages[1], { url: `https://www.${HOST}/about`, name: "회사 소개", ok: false, reason: "robots" });
  assert.equal(result.by["사이트맵"].status, "ok");
});

test("검색 허용: robots.txt 를 읽지 못했으면 정상이라고 하지 않는다", async () => {
  const refused = await indexOf({ status: 403, body: "" });
  assert.deepEqual(refused, { key: "검색 허용", status: "unknown", code: "index_unknown", where: "", count: null, reason: "blocked" });
  assert.equal((await indexOf({ status: 401, body: "" })).reason, "unreadable");
  assert.equal((await indexOf({ status: 400, body: "" })).status, "unknown");
  // 거절당했어도 첫 화면의 차단 표시는 확실하다
  const marked = await indexOf({ status: 403, body: "" }, { "/": page({ head: `${ORG}<meta name="robots" content="noindex">` }) });
  assert.equal(marked.code, "noindex");
  assert.equal(marked.where, "첫 화면");
  // robots.txt 가 없는 것(404·410)은 분명하다 → 첫 화면에 표시가 없으면 정상
  assert.equal((await indexOf(null)).status, "ok");
  assert.equal((await indexOf({ status: 410, body: "" })).status, "ok");
  // 읽지 못한 날(5xx·시간 초과)은 전부 확인 못 함
  assert.equal((await indexOf({ status: 500, body: "" })).reason, "server");
});

/* ───────────── 제목 ───────────── */

test("제목: 비어 있거나 없으면 고칠 것, 쪽 이름을 알려 준다", async () => {
  const menu = `<h1>예시 상점</h1><nav><a href="/products">제품 목록</a><a href="/about">회사 소개</a></nav>`;
  for (const title of [null, "", "   ", "&nbsp; "]) {
    const result = await run(goodSite({ "/": page({ head: ORG, body: menu }), "/products": page({ title, body: "<h1>우리 제품</h1><p>제품을 소개하는 글입니다.</p>" }) }));
    assert.deepEqual(result.by["제목"], { key: "제목", status: "bad", code: "title_missing", where: "제품 목록", count: 1, reason: null }, String(title));
    assert.equal(describeFinding(result.by["제목"]).p, "제품 목록에 제목 넣기");
  }
  const home = await run(goodSite({ "/": page({ title: null, head: ORG }) }));
  assert.equal(home.by["제목"].where, "첫 화면");
  // 빈 title 뒤에 글이 든 title 이 또 있으면 없다고 하지 않는다
  const twice = await run(goodSite({ "/": page({ title: "", head: `<title>예시 상점</title>${ORG}` }) }));
  assert.equal(twice.by["제목"].status, "ok");
  // svg 그림 안의 title 은 페이지 제목이 아니다
  const svg = await run(goodSite({ "/": page({ title: null, head: ORG, body: `<h1>예시 상점</h1><svg viewBox="0 0 1 1"><title>아이콘</title><path d="M0 0"/></svg>` }) }));
  assert.equal(svg.by["제목"].code, "title_missing");
});

test("제목: 쪽 이름은 메뉴 글 → 그 쪽 큰 제목 → 주소 마지막 조각 순서로 정한다", async () => {
  const result = await run(
    goodSite({
      "/": page({ head: ORG, body: `<h1>예시 상점</h1>` }),
      "/sitemap.xml": sitemapXml("/order-guide.html", "/%EC%A3%BC%EB%AC%B8-%EC%95%88%EB%82%B4", "/board/37", "/with-heading"),
      "/order-guide.html": page({ title: null, body: "<p>글만 있는 쪽입니다. 큰 제목은 없습니다.</p>" }),
      "/%EC%A3%BC%EB%AC%B8-%EC%95%88%EB%82%B4": page({ title: null, body: "<p>글만 있는 쪽입니다. 둘째 쪽입니다.</p>" }),
      "/board/37": page({ title: null, body: "<p>글만 있는 쪽입니다. 셋째 쪽입니다.</p>" }),
      "/with-heading": page({ title: null, body: "<h1>배송 &amp; 교환</h1><p>넷째 쪽입니다.</p>" }),
    }),
  );
  assert.deepEqual(result.pages.map((item) => item.name), ["첫 화면", "order guide", "주문 안내", "/board/37", "배송 & 교환"]);
  // 쪽마다 똑같이 들어 있는 로고 자리의 h1 은 쪽 이름으로 쓰지 않는다
  const logo = await run(goodSite({ "/sitemap.xml": sitemapXml("/guide"), "/guide": page({ title: "안내 | 예시 상점", body: `<header><h1><a href="/">예시 상점</a></h1></header><p>안내하는 글입니다.</p>` }) }));
  assert.equal(logo.pages.find((item) => item.url.endsWith("/guide")).name, "guide");
  assert.deepEqual(result.by["제목"], { key: "제목", status: "bad", code: "title_missing", where: "order guide 외 3곳", count: 4, reason: null });
});

test("제목: 3쪽 이상이 글자까지 같으면 고칠 것 (목업의 '주문 안내 외 2곳')", async () => {
  const routes = goodSite({
    "/": page({ title: "예시 상점 | 좋은 물건", head: ORG, body: `<h1>예시 상점</h1><nav><a href="/order">주문 안내</a><a href="/ship">배송 안내</a><a href="/refund">환불 안내</a><a href="/about">회사 소개</a></nav>` }),
    "/order": page({ title: "예시 상점", body: "<h1>주문 안내</h1><p>주문하는 방법을 적은 글입니다.</p>" }),
    "/ship": page({ title: "예시 상점", body: "<h1>배송 안내</h1><p>배송 기간을 적은 글입니다.</p>" }),
    "/refund": page({ title: " 예시   상점 ", body: "<h1>환불 안내</h1><p>환불 방법을 적은 글입니다.</p>" }),
  });
  const result = await run(routes);
  assert.deepEqual(result.by["제목"], { key: "제목", status: "bad", code: "title_duplicate", where: "주문 안내 외 2곳", count: 3, reason: null });
  assert.equal(describeFinding(result.by["제목"]).t, "같은 제목이 3페이지");
});

test("제목: 2쪽만 같으면 고칠 것이 아니다", async () => {
  const result = await run(
    goodSite({
      "/": page({ title: "예시 상점", head: ORG, body: `<h1>예시 상점</h1><nav><a href="/order">주문 안내</a><a href="/about">회사 소개</a></nav>` }),
      "/order": page({ title: "예시 상점", body: "<h1>주문 안내</h1><p>주문하는 방법을 적은 글입니다.</p>" }),
    }),
  );
  assert.equal(result.pages.length, 3);
  assert.equal(result.by["제목"].status, "ok");
});

test("제목: 같은 쪽을 여러 주소로 읽은 것·검색에서 뺀 쪽·대표 주소가 다른 쪽은 세지 않는다", async () => {
  const same = page({ title: "예시 상점", head: ORG, body: `<h1>예시 상점</h1><nav><a href="/main">처음</a><a href="/home">홈</a><a href="/list?page=2">둘째 장</a><a href="/list?page=3">셋째 장</a><a href="/list">목록</a></nav>` });
  const listPage = (label) => page({ title: "목록 | 예시 상점", body: `<h1>목록</h1><p>${label} 장의 물건 목록입니다.</p>` });
  const copies = await run(goodSite({ "/": same, "/main": same, "/home": same, "/list": listPage("첫"), "/list?page=2": listPage("둘째"), "/list?page=3": listPage("셋째") }));
  assert.equal(copies.pages.length, 7);
  assert.equal(copies.by["제목"].status, "ok", "본문이 같은 쪽(같은 화면)과 물음표 뒤만 다른 주소는 한 쪽으로 본다");

  const menu = `<h1>예시 상점</h1><nav><a href="/a">가</a><a href="/b">나</a><a href="/c">다</a></nav>`;
  const sub = (label, head = "") => page({ title: "예시 상점", head, body: `<h1>${label}</h1><p>${label} 쪽의 글입니다.</p>` });
  const hiddenOnes = await run(
    goodSite({
      "/": page({ title: "처음 | 예시 상점", head: ORG, body: menu }),
      "/a": sub("가"),
      "/b": sub("나", `<meta name="robots" content="noindex">`),
      "/c": sub("다", `<link rel="canonical" href="${ORIGIN}/a">`),
    }),
  );
  assert.equal(hiddenOnes.by["제목"].status, "ok");
  const real = await run(goodSite({ "/": page({ title: "처음 | 예시 상점", head: ORG, body: menu }), "/a": sub("가"), "/b": sub("나"), "/c": sub("다", `<link rel="canonical" href="/c">`) }));
  assert.equal(real.by["제목"].code, "title_duplicate");
  assert.equal(real.by["제목"].where, "가 외 2곳");
});

test("제목: 없는 쪽 안내 화면(404)·읽지 못한 쪽은 세지 않는다", async () => {
  const result = await run(
    goodSite({
      "/": page({ head: ORG, body: `<h1>예시 상점</h1><nav><a href="/gone-1">가</a><a href="/gone-2">나</a><a href="/gone-3">다</a><a href="/img.jpg">그림</a></nav>` }),
    }),
  );
  assert.equal(result.by["제목"].status, "ok");
  assert.deepEqual(result.pages.slice(1, 4).map((item) => item.reason), ["not_found", "not_found", "not_found"]);
  assert.equal(result.paths.includes("/img.jpg"), false, "그림·파일 주소는 읽지 않는다");
});

/* ───────────── 큰 제목 ───────────── */

const h1Of = async (body, head = ORG) => (await run(goodSite({ "/": page({ head, body }) }))).by["큰 제목"];

test("큰 제목: 본문에 서로 다른 h1 이 2개 이상이면 고칠 것", async () => {
  const two = await h1Of(`<main><h1>좋은 물건을 정직하게 팝니다</h1><section><h1>이달의 새 물건</h1></section></main>`);
  assert.deepEqual(two, { key: "큰 제목", status: "bad", code: "h1_multiple", where: "첫 화면", count: 2, reason: null });
  assert.deepEqual(describeFinding(two), { k: "큰 제목", t: "큰 제목이 2개", fix: "하나만 남기고 본문 글자로 바꾸기", p: "첫 화면 제목 정리" });
  const three = await h1Of(`<h1>하나</h1><div><H1 class="big">둘</H1></div><h1><span>셋</span></h1>`);
  assert.equal(three.code, "h1_multiple");
  assert.equal(three.count, 3);
  // 로고 자리의 h1 은 세지 않는다: 로고 + 본문 2개 → 본문의 2개만
  const withLogo = await h1Of(`<header><h1><a href="/"><img src="/logo.png" alt="예시 상점"></a></h1></header><h1>하나</h1><h1>둘</h1>`);
  assert.equal(withLogo.code, "h1_multiple");
  assert.equal(withLogo.count, 2);
});

test("큰 제목: 로고 자리의 h1 과 본문 h1 이 하나씩이면 단정하지 않는다 (아임웹처럼 로고에 h1 을 주는 경우)", async () => {
  const body = `<main><h1>좋은 물건을 정직하게 팝니다</h1></main>`;
  for (const logo of [
    `<header><h1 class="logo_title"><a href="/"><img src="/logo.png" alt="예시 상점"></a></h1></header>`,
    `<header><h1>예시 상점</h1></header>`,
    `<nav><h1>예시 상점</h1></nav>`,
    `<div role="banner"><h1>예시 상점</h1></div>`,
    `<h1><a href="/">예시 상점</a></h1>`,
    `<h1><a href="${ORIGIN}/">예시 상점</a></h1>`,
    `<h1><a href="./index.html">예시 상점</a></h1>`,
    `<a href="/"><h1>예시 상점</h1></a>`,
    `<h1><img src="/logo.png" alt="예시 상점"></h1>`,
    `<h1><svg viewBox="0 0 1 1"><path d="M0 0"/></svg></h1>`,
    `<h1 class="logo">예시 상점</h1>`,
    `<div id="header"><div class="inner"><h1>예시 상점</h1></div></div>`,
    `<div class="gnb_wrap"><h1>예시 상점</h1></div>`,
    `<div class="site-header"><h1>예시 상점</h1></div>`,
  ]) {
    const finding = await h1Of(`${logo}${body}`);
    assert.deepEqual(finding, { key: "큰 제목", status: "unknown", code: "h1_unknown", where: "", count: null, reason: "manual" }, logo);
  }
  assert.equal(describeFinding({ code: "h1_unknown", reason: "manual" }).fix, "자동으로 판단하지 못함 · 직접 열어 확인");
  // 로고 자리의 h1 하나뿐이면 정상(큰 제목이 하나 있다)
  assert.equal((await h1Of(`<header><h1><a href="/"><img src="/logo.png" alt="예시 상점"></a></h1></header><p>본문 글입니다.</p>`)).status, "ok");
  // 첫 화면으로 가는 링크가 아니면 로고로 보지 않는다
  for (const other of [`<h1><a href="/about">회사 소개</a></h1>`, `<h1><a href="#">맨 위로</a></h1>`, `<h1 class="catalog">물건 목록</h1>`, `<div class="headline"><h1>알림</h1></div>`]) {
    assert.equal((await h1Of(`${other}${body}`)).code, "h1_multiple", other);
  }
  // <body> 에 붙은 이름은 머리 영역 표시가 아니다
  const outer = `<!doctype html><html><head><title>예시 상점</title>${ORG}</head><body id="header" class="logo"><h1>하나</h1><h1>둘</h1>${FOOTER}</body></html>`;
  assert.equal((await run(goodSite({ "/": outer }))).by["큰 제목"].code, "h1_multiple");
});

test("큰 제목: 하나면 정상, 없으면 고칠 것", async () => {
  assert.equal((await h1Of(`<h1>예시 상점</h1><h2>작은 제목</h2>`)).status, "ok");
  assert.equal((await h1Of(`<h1\n  class="main"\n  data-x='1'>예시 <b>상점</b></h1>`)).status, "ok");
  assert.equal((await h1Of(`<h1><img src="/logo.png" alt=""></h1>`)).status, "ok");
  const missing = await h1Of(`<h2>작은 제목만 있다</h2><p>본문 글입니다.</p>`);
  assert.deepEqual(missing, { key: "큰 제목", status: "bad", code: "h1_missing", where: "첫 화면", count: null, reason: null });
  assert.equal(describeFinding(missing).p, "첫 화면에 큰 제목 넣기");
});

test("큰 제목: 주석·script·template·noscript·style 안의 <h1> 은 세지 않는다", async () => {
  const noise = [
    `<!-- <h1>주석 속 제목</h1> -->`,
    `<script>document.write("<h1>스크립트 속 제목</h1>");</script>`,
    `<script type="text/template"><h1>틀 속 제목</h1></script>`,
    `<template><h1>틀 속 제목</h1><template><h1>겹친 틀</h1></template><h1>틀 끝</h1></template>`,
    `<noscript><h1>자바스크립트를 켜 주세요</h1></noscript>`,
    `<style>h1::after { content: "<h1>가짜</h1>"; }</style>`,
    `<textarea><h1>적는 칸 속 제목</h1></textarea>`,
    `<svg><text><h1>그림 속 제목</h1></text></svg>`,
  ].join("\n");
  assert.equal((await h1Of(`${noise}<h1>진짜 제목</h1>`)).status, "ok", "진짜 하나만 센다");
  const none = await h1Of(`${noise}<p>본문 글입니다.</p>`);
  assert.equal(none.code, "h1_missing", "가짜만 있으면 없는 것이다");
  // script 안에 주석 여는 표시가 있어도 뒤쪽 제목을 놓치지 않는다
  assert.equal((await h1Of(`<script>var s = "<!--";</script><h1>진짜 제목</h1><script>var t = "-->";</script>`)).status, "ok");
  assert.equal((await h1Of(`<svg class="icon"/><h1>진짜 제목</h1>`)).status, "ok");
});

test("큰 제목: 숨긴 것은 세지 않고, 숨었는지 모르면 단정하지 않는다", async () => {
  assert.equal((await h1Of(`<h1 style="display:none">숨긴 제목</h1><h1>보이는 제목</h1>`)).status, "ok");
  assert.equal((await h1Of(`<div style="visibility: hidden"><section><h1>숨긴 제목</h1></section></div><h1>보이는 제목</h1>`)).status, "ok");
  assert.equal((await h1Of(`<h1 hidden>숨긴 제목</h1><h1 class="blind">상호</h1><h1>보이는 제목</h1>`)).status, "ok");
  assert.equal((await h1Of(`<div class="displaynone"><h1>숨긴 제목</h1></div><h1>보이는 제목</h1>`)).status, "ok");
  // 숨겨져 있거나, 어떻게 갈리는지 모르는 이름이 붙은 것: 2개라고도, 1개라고도 하지 않는다
  for (const body of [
    `<h1 class="pc_logo">넓은 화면 제목</h1><h1>보이는 제목</h1>`,
    `<h1 style="display:none">숨긴 제목뿐</h1>`,
    `<h1></h1>`,
    `<div class="hidden"><h1>닫지 않은 숨김 상자 안의 제목</h1>`,
  ]) {
    const finding = await h1Of(body);
    assert.equal(finding.status, "unknown", body);
    assert.equal(finding.reason, "hidden", body);
  }
  for (const names of ["header-mobile", "logo_pc", "tablet", "mobile", "web_view", "hide-md", "dark:hidden", "min-[900px]:hidden"]) {
    const finding = await h1Of(`<div class="${names}"><h1>화면 크기에 따라 보이는 제목</h1></div><h1>보이는 제목</h1>`);
    assert.equal(finding.status, "unknown", names);
  }
  // 크기 조건이 붙은 것 + 아무 표시 없는 것: 표시 없는 쪽이 우리가 못 읽는 방식으로 숨을 수 있다 → 2개라고 단정하지 않는다
  for (const names of ["hidden-xs", "visible-xs-block", "mobile-only", "only_mobile", "mo_view", "mobile_hide", "hidden md:block", "hidden lg:flex", "d-none d-md-block", "max-lg:hidden", "d-md-none", "md:block"]) {
    for (const html of [
      `<div class="${names}"><h1>화면 크기에 따라 보이는 제목</h1></div><h1>보이는 제목</h1>`,
      `<h1>보이는 제목</h1><h1 class="${names}">화면 크기에 따라 보이는 제목</h1>`,
    ]) {
      assert.deepEqual(await h1Of(html), { key: "큰 제목", status: "unknown", code: "h1_unknown", where: "", count: null, reason: "hidden" }, names);
    }
  }
  // 숨김과 상관없는 이름·<body> 에 붙은 기기 이름 때문에 판정을 미루지 않는다
  for (const names of ["overflow-hidden", "select-none pointer-events-none", "read-only", "demo promo", "hidden-field-label", "whitespace-nowrap", "show", "visible"]) {
    assert.equal((await h1Of(`<div class="${names}"><h1>보이는 제목</h1></div>`)).status, "ok", names);
    assert.equal((await h1Of(`<div class="${names}"><h1>하나</h1></div><h1>둘</h1>`)).code, "h1_multiple", names);
  }
  const deviceBody = `<!doctype html><html class="desktop"><head><title>예시 상점</title>${ORG}</head><body class="pc"><h1>보이는 제목</h1>${FOOTER}</body></html>`;
  assert.equal((await run(goodSite({ "/": deviceBody }))).by["큰 제목"].status, "ok");
  // 같은 로고를 넓은 화면용·좁은 화면용으로 두 번 넣은 경우
  const repeat = await h1Of(`<header><h1><img src="/logo.png" alt="예시 상점"></h1></header><div><h1><img src="/logo.png" alt="예시 상점"></h1></div>`);
  assert.equal(repeat.status, "unknown");
  assert.equal(repeat.reason, "repeat");
  // 같은 로고 두 번 + 본문 제목 → 서로 다른 것은 2개
  const mixed = await h1Of(`<h1>예시 상점</h1><h1>예시 상점</h1><h1>본문 제목</h1>`);
  assert.equal(mixed.code, "h1_multiple");
  assert.equal(mixed.count, 2);
});

// 아임웹으로 만든 홈페이지의 틀을 본뜬 것(실제 화면에서 본 구조. 글은 예시다):
// <body> 와 모든 구역에 기기 이름이 든 이름(mobile-nav-on, pc_section)이 붙고, h1 안은 줄마다 연출용 태그로 싸여 있다.
const builderHome = (sections) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>예시 상점</title>${ORG}</head>
  <body id="doz_body" class="page_ready doz_sys mobile-nav-on mobile_nav_dep1 new_header_overlay page fix" style=";">
  <header id="doz_header_wrap"><div class="new_org_header"><a href="/"><img src="/logo.png" alt="예시 상점"></a><nav><a href="/about">회사 소개</a></nav></div></header>
  ${sections}${FOOTER}</body></html>`;
const builderSection = (inner, names = "") =>
  `<div id="s1" class="section_wrap pc_section ${names} side_basic grid_gutter_0"><main><div class="doz_row"><div class="col-dz col-dz-12"><div class="_widget_data">${inner}</div></div></div></main></div>`;
const HERO_H1 = `<section class="hero-only"><div class="hero-only-inner"><h1 class="hero-title"> <span><i class="hero-line" style="--step: 2;">좋은 물건을</i></span> <span><i class="hero-line" style="--step: 3;"><strong>정직하게 팝니다</strong></i></span> </h1></div></section>`;
const bigTitleOf = async (html) => (await run(goodSite({ "/": html }))).by["큰 제목"];

test("큰 제목: h1 이 하나뿐이면 위쪽에 화면 크기별 이름이 있어도 정상 (아임웹의 pc_section)", async () => {
  assert.deepEqual(await bigTitleOf(builderHome(builderSection(HERO_H1))), { key: "큰 제목", status: "ok", code: "h1_ok", where: "", count: null, reason: null });
  // 화면 크기에 따라 보였다 숨었다 하는 이름이 자기나 위쪽에 있는 것만으로는 숨김이 아니다
  for (const names of ["mobile_hide", "pc-only", "pc_hide", "hidden-xs", "visible-lg", "md:hidden", "d-md-none", "hidden md:block", "d-none d-lg-block", "only_pc"]) {
    assert.equal((await bigTitleOf(builderHome(builderSection(HERO_H1, names)))).status, "ok", names);
    assert.equal((await h1Of(`<div class="${names}"><p>앞 글</p><h1 class="${names}">하나뿐인 제목</h1></div>`)).status, "ok", names);
  }
  // 어떻게 갈리는지 모르는 이름뿐이라 보이는 크기가 하나도 확실하지 않으면 정상이라고 하지 않는다
  for (const names of ["mobile", "header-mobile", "dark:hidden", "hide-md"]) {
    const HIDDEN = { key: "큰 제목", status: "unknown", code: "h1_unknown", where: "", count: null, reason: "hidden" };
    assert.deepEqual(await bigTitleOf(builderHome(builderSection(HERO_H1, names))), HIDDEN, names);
    assert.deepEqual(await h1Of(`<div class="${names}"><p>앞 글</p><h1>하나뿐인 제목</h1></div>`), HIDDEN, names);
  }
  // 연출·가림용 꾸밈은 숨김이 아니다
  for (const style of ["overflow:hidden", "opacity:0", "transform: translateY(100%)", "animation: rise .6s both", "--step: 2", "backface-visibility: hidden; opacity: 0", "clip-path: inset(0)", "height:0;overflow:hidden", "color: hidden-ish"]) {
    assert.equal((await h1Of(`<div style="${style}"><h1 style="${style}">하나뿐인 제목</h1></div>`)).status, "ok", style);
  }
});

test("큰 제목: 하나뿐인 h1 이 언제나 숨겨져 있을 때만 단정하지 않는다", async () => {
  for (const wrap of [
    [`<div hidden>`, `</div>`],
    [`<div style="display:none">`, `</div>`],
    [`<div style="color:red; DISPLAY : NONE !important">`, `</div>`],
    [`<div style="visibility:hidden">`, `</div>`],
    [`<div style="content-visibility: hidden">`, `</div>`],
    [`<div class="sr-only">`, `</div>`],
    [`<div class="blind">`, `</div>`],
    [`<section class="displaynone"><div>`, `</div></section>`],
    [`<div class="hidden">`, `</div>`],
    [`<div class="d-none">`, `</div>`],
    [`<div class="is-hidden">`, `</div>`],
  ]) {
    const finding = await h1Of(`${wrap[0]}<h1>하나뿐인 제목</h1>${wrap[1]}<p>본문 글입니다.</p>`);
    assert.deepEqual(finding, { key: "큰 제목", status: "unknown", code: "h1_unknown", where: "", count: null, reason: "hidden" }, wrap[0]);
  }
  for (const own of [`hidden`, `style="display:none"`, `class="visually-hidden"`, `class="screen-reader-text"`]) {
    assert.equal((await h1Of(`<h1 ${own}>하나뿐인 제목</h1>`)).reason, "hidden", own);
  }
  // 그림만 든 로고 h1 과 빈 h1 은 '하나뿐'을 세는 데서 구분한다: 빈 것은 없는 것, 그림은 내용
  assert.equal((await h1Of(`<h1></h1><h1>하나뿐인 제목</h1><h1> </h1>`)).status, "ok");
});

test("큰 제목: 화면 크기별 이름은 h1 이 둘 이상일 때 PC용·휴대폰용 짝을 가리는 데만 쓴다", async () => {
  const second = `<h2>작은 제목</h2><h1>이달의 새 물건</h1>`;
  // 구역이 달라도 모든 h1 에 똑같이 붙은 이름(pc_section)은 짝을 가르지 못한다 → 본문 h1 2개는 고칠 것
  const both = await bigTitleOf(builderHome(builderSection(HERO_H1) + builderSection(second)));
  assert.deepEqual(both, { key: "큰 제목", status: "bad", code: "h1_multiple", where: "첫 화면", count: 2, reason: null });
  // 한쪽 구역에만 크기별 이름(mobile_hide)이 있다 → 다른 쪽이 어떻게 숨는지 모른다. 단정하지 않는다
  const oneHides = await bigTitleOf(builderHome(builderSection(HERO_H1, "mobile_hide") + builderSection(second)));
  assert.deepEqual(oneHides, { key: "큰 제목", status: "unknown", code: "h1_unknown", where: "", count: null, reason: "hidden" });
  // 한 구역은 휴대폰에서, 다른 구역은 PC 에서 숨는다 → 함께 보이는 크기가 있는지 확실하지 않다(그 사이 크기를 모른다)
  const swapped = await bigTitleOf(builderHome(builderSection(HERO_H1, "mobile_hide") + builderSection(second, "pc_hide")));
  assert.equal(swapped.status, "unknown");
  assert.equal(swapped.reason, "hidden");
  // PC용 하나·휴대폰용 하나
  const pair = await h1Of(`<div class="pc_title"><h1>넓은 화면에 보이는 긴 제목</h1></div><div class="mobile_title"><h1>좁은 화면 제목</h1></div>`);
  assert.equal(pair.reason, "hidden");
  // 둘 다 같은 이름 아래 있으면(둘 다 PC 에서만 보임) PC 에서는 둘 다 보인다 → 고칠 것
  const samePc = await h1Of(`<div class="pc-only"><h1>하나</h1></div><div class="pc-only"><h1>둘</h1></div>`);
  assert.equal(samePc.code, "h1_multiple");
  // 언제나 숨긴 것은 세지 않는다
  assert.equal((await h1Of(`<div class="is-hidden"><h1>숨긴 제목</h1></div><h1>보이는 제목</h1>`)).status, "ok");
  // 화면 크기별 이름이 터무니없이 많은 화면: 느려지지 않고, 단정하지도 않는다
  const names = Array.from({ length: 500 }, (_unused, index) => `pc_${index}`).join(" ");
  const started = Date.now();
  const flooded = await h1Of(`${`<div class="${names}">`.repeat(40)}<h1>하나</h1>${"</div>".repeat(40)}<div class="${names}"><h1>둘</h1></div>`);
  assert.ok(Date.now() - started < 3000);
  assert.equal(flooded.status, "unknown");
  assert.equal(flooded.reason, "hidden");
});

test("큰 제목: 화면 크기마다 하나씩만 보이는 짝은 2개가 아니다", async () => {
  const OK = { key: "큰 제목", status: "ok", code: "h1_ok", where: "", count: null, reason: null };
  for (const [pc, mobile] of [
    ["hidden md:block", "hidden max-md:block"],
    ["hidden md:block", "md:hidden"],
    ["max-md:hidden", "md:hidden"],
    ["hidden lg:flex", "lg:hidden"],
    ["d-none d-md-block", "d-md-none"],
    ["d-none d-lg-block", "d-block d-lg-none"],
    ["hidden-xs", "visible-xs"],
    ["visible-md visible-lg", "hidden-md hidden-lg"],
  ]) {
    assert.deepEqual(await h1Of(`<h1 class="${pc}">넓은 화면에 보이는 긴 제목</h1><h1 class="${mobile}">좁은 화면 제목</h1>`), OK, `${pc} / ${mobile}`);
    // 위쪽 태그에 걸려 있어도 같다
    assert.deepEqual(await h1Of(`<div class="${pc}"><section><h1>넓은 화면에 보이는 긴 제목</h1></section></div><div class="${mobile}"><h1>좁은 화면 제목</h1></div>`), OK, `${pc} / ${mobile}`);
  }
  // 같은 내용이든 로고 자리든, 크기마다 하나씩이면 정상
  assert.deepEqual(await h1Of(`<header><h1 class="hidden md:block"><a href="/">예시 상점</a></h1><h1 class="md:hidden"><a href="/">예시 상점</a></h1></header>`), OK);
});

test("큰 제목: 함께 보이는 크기가 확실히 있을 때만 2개, 확실하지 않으면 단정하지 않는다", async () => {
  const pairOf = (first, second) => h1Of(`<h1 class="${first}">첫째 제목</h1><h1 class="${second}">둘째 제목</h1>`);
  // 겹치는 크기가 있다(768~1023 에서 둘 다 보인다)
  const overlap = await pairOf("hidden md:block", "hidden max-lg:block");
  assert.deepEqual(overlap, { key: "큰 제목", status: "bad", code: "h1_multiple", where: "첫 화면", count: 2, reason: null });
  assert.equal((await pairOf("d-none d-md-block", "d-lg-none")).code, "h1_multiple");
  assert.equal((await pairOf("hidden-xs", "hidden-lg")).code, "h1_multiple");
  // 인쇄할 때만 걸리는 이름은 화면과 상관없다 → 둘 다 언제나 보인다
  assert.equal((await pairOf("print:hidden", "hidden-print")).code, "h1_multiple");
  // 아무것도 안 보이는 크기가 있다(768~1023) → 정상이라고도 2개라고도 하지 않는다
  for (const [first, second] of [
    ["hidden lg:block", "hidden max-md:block"],
    ["d-none d-xl-block", "d-md-none"],
    ["visible-lg", "visible-xs"],
    // 이름으로만 읽는 기기 구분은 그 사이 크기를 모른다
    ["pc-only", "mobile-only"],
    ["mobile_hide", "pc_hide"],
    ["only_pc", "mo_view"],
    // 뜻을 모르는 조건이 섞였다
    ["dark:hidden", "hidden md:block"],
    ["hidden md:block", "pc_title"],
    ["md:hidden max-lg:block", "hidden md:block"],
    ["hide-md", "show-md"],
  ]) {
    const finding = await pairOf(first, second);
    assert.deepEqual(finding, { key: "큰 제목", status: "unknown", code: "h1_unknown", where: "", count: null, reason: "hidden" }, `${first} / ${second}`);
  }
  // 셋 가운데 둘이 함께 보이는 크기가 있다
  const three = await h1Of(`<h1 class="hidden md:block">첫째</h1><h1 class="md:hidden">둘째</h1><h1 class="lg:hidden">셋째</h1>`);
  assert.equal(three.code, "h1_multiple");
  assert.equal(three.count, 2);
});

test("큰 제목: 크기 조건이 있는 h1 과 없는 h1 이 섞여 있으면 2개라고 단정하지 않는다", async () => {
  const HIDDEN = { key: "큰 제목", status: "unknown", code: "h1_unknown", where: "", count: null, reason: "hidden" };
  // 조건이 하나도 없는 h1 들만 있으면 지금처럼: 서로 다른 본문 h1 둘이면 고칠 것
  assert.equal((await h1Of(`<h1>하나</h1><h1>둘</h1>`)).code, "h1_multiple");
  // 모두에 조건이 있으면 칸별로: 같은 크기에서 둘 다 확실히 보이면 고칠 것, 크기마다 하나씩이면 정상
  assert.equal((await h1Of(`<h1 class="hidden-xs">하나</h1><h1 class="hidden-xs">둘</h1>`)).code, "h1_multiple");
  assert.equal((await h1Of(`<h1 class="hidden md:block">하나</h1><h1 class="hidden max-md:block">둘</h1>`)).status, "ok");
  // 섞여 있으면 단정하지 않는다
  assert.deepEqual(await h1Of(`<h1 class="hidden-xs">넓은 화면 제목</h1><h1>표시 없는 제목</h1>`), HIDDEN);
  assert.deepEqual(await h1Of(`<h1>표시 없는 제목</h1><div class="d-none d-md-block"><h1>넓은 화면 제목</h1></div>`), HIDDEN);
  // 표시 없는 것이 둘이어도, 크기 조건이 붙은 것이 하나라도 섞였으면 단정하지 않는다
  assert.deepEqual(await h1Of(`<h1>하나</h1><h1>둘</h1><h1 class="md:hidden">좁은 화면 제목</h1>`), HIDDEN);
  // 로고 자리의 h1 이 섞인 경우도 마찬가지
  assert.deepEqual(await h1Of(`<header><h1 class="hidden md:block"><a href="/">예시 상점</a></h1></header><h1>본문 제목</h1>`), HIDDEN);
  // 언제나 숨긴 것은 먼저 빼고 본다: 남은 것이 표시 없는 둘이면 고칠 것, 하나면 정상
  assert.equal((await h1Of(`<h1 style="display:none">숨긴 제목</h1><h1>하나</h1><h1>둘</h1>`)).code, "h1_multiple");
  assert.equal((await h1Of(`<h1 class="md:hidden max-md:hidden">어디서도 안 보이는 제목</h1><h1>하나</h1>`)).status, "ok");
  assert.deepEqual(await h1Of(`<h1 hidden>숨긴 제목</h1><h1 class="hidden-xs">넓은 화면 제목</h1><h1>표시 없는 제목</h1>`), HIDDEN);
});

test("큰 제목: 하나뿐인 h1 이 모든 크기에서 숨는 것으로 읽히면 정상이 아니다", async () => {
  for (const html of [
    `<h1 class="md:hidden max-md:hidden">어디서도 안 보이는 제목</h1>`,
    `<div class="md:hidden"><h1 class="max-md:hidden">어디서도 안 보이는 제목</h1></div>`,
    `<div class="d-md-none"><div class="d-none d-md-block"><h1>어디서도 안 보이는 제목</h1></div></div>`,
    `<h1 class="hidden-xs hidden-sm hidden-md hidden-lg">어디서도 안 보이는 제목</h1>`,
    `<div class="visible-xs"><h1 class="hidden-xs">어디서도 안 보이는 제목</h1></div>`,
    `<h1 class="visible-print">인쇄할 때만 보이는 제목</h1>`,
    `<h1 class="mobile_hide pc_hide">기기마다 숨기는 제목</h1>`,
    `<div class="pc-only"><h1 class="mobile-only">기기가 엇갈린 제목</h1></div>`,
    `<div class="mobile-header"><h1 class="hidden">숨긴 제목</h1></div>`,
  ]) {
    const finding = await h1Of(`${html}<p>본문 글입니다.</p>`);
    assert.deepEqual(finding, { key: "큰 제목", status: "unknown", code: "h1_unknown", where: "", count: null, reason: "hidden" }, html);
  }
  // 그런 h1 과 언제나 보이는 h1 이 함께 있으면, 보이는 것 하나만 센다
  assert.equal((await h1Of(`<h1 class="md:hidden max-md:hidden">어디서도 안 보이는 제목</h1><h1>보이는 제목</h1>`)).status, "ok");
  // 보이는 크기가 하나라도 분명하면 정상
  for (const names of ["md:hidden", "max-md:hidden", "hidden md:block", "md:hidden max-lg:block", "hidden-xs hidden-sm", "mobile_hide", "pc-only", "visible-print hidden-print"]) {
    const expected = names.startsWith("visible-print") ? "unknown" : "ok";
    assert.equal((await h1Of(`<h1 class="${names}">하나뿐인 제목</h1>`)).status, expected, names);
  }
});

test("큰 제목: 자리를 없애는 숨김(display)과 가리는 숨김(visibility)은 따로 본다", async () => {
  const OK = { key: "큰 제목", status: "ok", code: "h1_ok", where: "", count: null, reason: null };
  const HIDDEN = { key: "큰 제목", status: "unknown", code: "h1_unknown", where: "", count: null, reason: "hidden" };
  // `invisible` 은 `md:block` 으로 풀리지 않는다 → 첫 번째는 어느 크기에서도 안 보인다. '2개'가 아니다.
  // 남은 하나는 넓은 화면에서 확실히 보이므로 하나뿐인 h1 로 본다.
  assert.deepEqual(await h1Of(`<h1 class="invisible md:block">첫 번째</h1><h1 class="hidden md:block">두 번째</h1>`), OK);
  // 가린 것만 있는 화면은 정상이 아니다
  for (const html of [
    `<h1 class="invisible md:block">가려 둔 제목</h1>`,
    `<div class="invisible"><h1 class="md:block">가려 둔 제목</h1></div>`,
    `<h1 class="hidden md:visible">자리를 없앤 제목</h1>`,
    `<h1 class="is-invisible">가려 둔 제목</h1>`,
  ]) {
    assert.deepEqual(await h1Of(`${html}<p>본문 글입니다.</p>`), HIDDEN, html);
  }
  // 같은 갈래의 이름으로 풀었으면 그 크기에서는 보인다
  const both = await h1Of(`<h1 class="invisible md:visible">첫 번째</h1><h1 class="hidden md:block">두 번째</h1>`);
  assert.deepEqual(both, { key: "큰 제목", status: "bad", code: "h1_multiple", where: "첫 화면", count: 2, reason: null });
  assert.deepEqual(await h1Of(`<h1 class="invisible md:visible">넓은 화면 제목</h1><h1 class="md:invisible">좁은 화면 제목</h1>`), OK);
  // 가림은 안쪽 태그가 다시 풀 수 있다 → 위에서 가렸다고 안쪽 h1 을 숨김으로 빼지 않는다
  assert.deepEqual(await h1Of(`<div class="invisible"><h1 class="visible">다시 보이게 한 제목</h1></div>`), OK);
  for (const html of [
    `<div class="invisible"><h1 class="visible">다시 보이게 한 제목</h1></div><h1>보이는 제목</h1>`,
    `<div style="visibility:hidden"><h1 style="visibility: visible">다시 보이게 한 제목</h1></div><h1>보이는 제목</h1>`,
  ]) {
    assert.notEqual((await h1Of(html)).status, "ok", html);
  }
  // 자리를 없앤 것은 안쪽에서 되살리지 못한다 → 숨긴 것은 세지 않는다
  assert.deepEqual(await h1Of(`<div style="display:none"><h1 style="visibility:visible">숨긴 제목</h1></div><h1>보이는 제목</h1>`), OK);
  assert.deepEqual(await h1Of(`<div class="hidden"><h1 class="visible md:block">숨긴 제목</h1></div><h1>보이는 제목</h1>`), OK);
  // `!` 가 붙은 이름은 안 붙은 이름을 이긴다
  assert.deepEqual(await h1Of(`<h1 class="!hidden md:block">언제나 숨긴 제목</h1><h1 class="hidden md:block">두 번째</h1>`), OK);
  assert.equal((await h1Of(`<h1 class="hidden md:!block">첫 번째</h1><h1 class="hidden md:block">두 번째</h1>`)).code, "h1_multiple");
});

test("큰 제목: 숨겨 놓고 못 읽는 조건으로 되살릴 수 있는 h1 은 언제나 숨김으로 빼지 않는다", async () => {
  const OK = { key: "큰 제목", status: "ok", code: "h1_ok", where: "", count: null, reason: null };
  const HIDDEN = { key: "큰 제목", status: "unknown", code: "h1_unknown", where: "", count: null, reason: "hidden" };
  // 중간 화면에서만 보이는 제목 + 표시 없는 제목: 정상이 아니다(중간 화면에서 둘 다 보일 수 있다)
  assert.deepEqual(await h1Of(`<h1 class="hidden md:max-lg:block">중간 화면 제목</h1><h1>공통 제목</h1>`), HIDDEN);
  // 접두어 둘의 짝(`md:max-lg:`)은 768~1023 으로 정확히 읽는다
  const middle = (other) => h1Of(`<h1 class="hidden md:max-lg:block">중간 화면 제목</h1><h1 class="${other}">다른 제목</h1>`);
  assert.deepEqual(await middle("hidden md:block"), { key: "큰 제목", status: "bad", code: "h1_multiple", where: "첫 화면", count: 2, reason: null });
  assert.deepEqual(await middle("md:max-lg:hidden"), OK); // 크기마다 하나씩
  assert.deepEqual(await middle("md:hidden"), HIDDEN); // 1024 이상에서는 아무것도 안 보인다
  assert.deepEqual(await h1Of(`<h1 class="hidden max-lg:md:block">중간 화면 제목</h1>`), OK);
  // 못 읽는 조건(직접 적은 너비 · 모르는 접두어 · 뜻 모르는 이름)으로 되살릴 수 있다 → 숨김도 보임도 아니다
  for (const names of [
    "hidden min-[900px]:block", "hidden dark:block", "hidden group-hover:block", "hidden md:dark:block", "hidden lg:xl:block",
    "hidden @md:block", "hidden md:[display:block]", "d-none show-md", "hidden tablet-only", "hide web_view",
    "hidden visible-xs", "hidden pc-only", "sr-only md:not-sr-only", "invisible dark:visible", "invisible group-hover:visible",
  ]) {
    assert.deepEqual(await h1Of(`<h1 class="${names}">되살아날 수 있는 제목</h1><h1>공통 제목</h1>`), HIDDEN, names);
    assert.deepEqual(await h1Of(`<div class="${names}"><h1>되살아날 수 있는 제목</h1></div><h1>공통 제목</h1>`), HIDDEN, names);
    // 그것 하나뿐이어도 보인다고 하지 않는다
    assert.deepEqual(await h1Of(`<h1 class="${names}">되살아날 수 있는 제목</h1><p>본문 글입니다.</p>`), HIDDEN, names);
    // 크기 조건이 있는 다른 h1 과 함께여도 2개라고도 정상이라고도 하지 않는다
    assert.deepEqual(await h1Of(`<h1 class="${names}">되살아날 수 있는 제목</h1><h1 class="hidden md:block">넓은 화면 제목</h1>`), HIDDEN, names);
  }
  // 되살리는 이름이 없거나 화면과 상관없으면(인쇄) 지금처럼 언제나 숨김이다 → 세지 않는다
  // (기기 이름만 든 이름은 '보인다'는 말이 아니다: 눌러야 열리는 `mobile-menu hidden` 상자는 숨김으로 둔다)
  for (const names of ["hidden print:block", "hidden dark:hidden", "hidden md:hidden", "sr-only", "invisible md:block", "mobile-menu hidden"]) {
    assert.deepEqual(await h1Of(`<h1 class="${names}">숨긴 제목</h1><h1>보이는 제목</h1>`), OK, names);
    assert.deepEqual(await h1Of(`<h1 class="${names}">숨긴 제목</h1><p>본문 글입니다.</p>`), HIDDEN, names);
  }
});

test("큰 제목: 태그에 직접 적은 꾸밈은 !important 가 먼저, 같은 것끼리는 마지막 것이 이긴다", async () => {
  const OK = { key: "큰 제목", status: "ok", code: "h1_ok", where: "", count: null, reason: null };
  const HIDDEN = { key: "큰 제목", status: "unknown", code: "h1_unknown", where: "", count: null, reason: "hidden" };
  const alone = (style) => h1Of(`<h1 style="${style}">하나뿐인 제목</h1><p>본문 글입니다.</p>`);
  // 언제나 숨김으로 읽히는 것 → 정상이 아니다
  for (const style of [
    "visibility:hidden!important;visibility:visible",
    "visibility:visible;visibility:hidden",
    "display:none!important;display:block",
    "display:none ! IMPORTANT ; display:flex",
    "display:block;display:none",
    "display:none!important;display:var(--shown)",
    "display:none;display:-ms-flexbox",
    "background:url(data:image/svg+xml;charset=utf8,x);display:none",
    "display:none/*;display:block*/",
    "display/**/:none",
    "content-visibility:hidden;display:block!important",
  ]) {
    assert.deepEqual(await alone(style), HIDDEN, style);
    // 숨긴 것은 세지 않는다
    assert.deepEqual(await h1Of(`<h1 style="${style}">숨긴 제목</h1><h1>보이는 제목</h1>`), OK, style);
  }
  // 보임으로 읽히는 것 → 표시 없는 보통 h1 과 같다
  for (const style of [
    "visibility:hidden;visibility:visible",
    "visibility:visible!important;visibility:hidden",
    "display:none;display:block",
    "display:block!important;display:none",
    "display:none!important;display:block!important",
    "display:-webkit-box;-webkit-line-clamp:2",
    "display:-ms-flexbox;display:flex",
    "background:url('data:image/png;base64,AA;display:none');display:block",
    "--display:none;font-display:swap;backface-visibility:hidden",
  ]) {
    assert.deepEqual(await alone(style), OK, style);
    assert.equal((await h1Of(`<h1 style="${style}">하나</h1><h1>둘</h1>`)).code, "h1_multiple", style);
  }
  // 읽지 못한 값 · 닫히지 않은 괄호 · 풀어 써야 하는 이름 → 숨김도 보임도 아니다
  for (const style of [
    "display:var(--shown)",
    "display:none;display:var(--shown)",
    "visibility:hidden;visibility:var(--seen)",
    "display:none garbage",
    "background:url(x;display:none",
    "d\\isplay:none",
  ]) {
    assert.deepEqual(await alone(style), HIDDEN, style);
    assert.deepEqual(await h1Of(`<h1 style="${style}">읽지 못한 제목</h1><h1>보이는 제목</h1>`), HIDDEN, style);
  }
  // 태그에 적은 값과 이름으로 준 값이 다르면 어느 쪽이 이기는지 꾸밈 틀마다 다르다 → 단정하지 않는다
  for (const own of [
    `class="hidden" style="display:block"`,
    `class="invisible" style="visibility:visible"`,
    `class="visible" style="visibility:hidden"`,
    `class="d-flex" style="display:none"`,
    `hidden style="display:block"`,
    `hidden class="flex"`,
  ]) {
    assert.deepEqual(await h1Of(`<h1 ${own}>어느 쪽인지 모르는 제목</h1><p>본문 글입니다.</p>`), HIDDEN, own);
    assert.deepEqual(await h1Of(`<h1 ${own}>어느 쪽인지 모르는 제목</h1><h1>보이는 제목</h1>`), HIDDEN, own);
  }
  // 태그에 적은 !important 는 이름을 언제나 이긴다
  assert.equal((await h1Of(`<h1 class="hidden" style="display:block!important">하나</h1><h1>둘</h1>`)).code, "h1_multiple");
  assert.deepEqual(await h1Of(`<h1 class="d-flex md:!block" style="display:none!important">숨긴 제목</h1><h1>보이는 제목</h1>`), OK);
  // 가림은 안쪽 태그가 풀 수 있다(위쪽의 !important 와 상관없다). 자리를 없앤 것은 못 푼다
  assert.deepEqual(await h1Of(`<div style="visibility:hidden!important"><h1 style="visibility:visible">다시 보이게 한 제목</h1></div>`), OK);
  assert.deepEqual(await h1Of(`<div style="display:none"><h1 style="display:block!important">숨긴 제목</h1></div><p>본문 글입니다.</p>`), HIDDEN);
  // 지금처럼: 눌러야 열리는 상자(`flex` + 태그에 적은 display:none)는 숨김
  assert.deepEqual(await h1Of(`<div class="flex" style="display: none;"><h1>숨긴 제목</h1></div><h1>보이는 제목</h1>`), OK);
});

test("큰 제목: 하나뿐인 h1 은 보이는 크기가 하나라도 확실해야 정상이다", async () => {
  const OK = { key: "큰 제목", status: "ok", code: "h1_ok", where: "", count: null, reason: null };
  const HIDDEN = { key: "큰 제목", status: "unknown", code: "h1_unknown", where: "", count: null, reason: "hidden" };
  // 보임·숨김 규칙이 모든 크기에서 부딪친다 → 칸마다 모름 → 정상이 아니다
  assert.deepEqual(await h1Of(`<h1 class="hidden max-lg:block max-lg:hidden md:block md:hidden">제목</h1>`), HIDDEN);
  for (const names of ["md:block md:hidden max-md:block max-md:hidden", "dark:hidden", "mobile-title", "hidden dark:block", "invisible md:visible md:invisible"]) {
    assert.deepEqual(await h1Of(`<h1 class="${names}">하나뿐인 제목</h1>`), HIDDEN, names);
  }
  // 조건이 아예 없는 보통 h1, 보이는 크기가 하나라도 확실한 h1 은 정상
  assert.deepEqual(await h1Of(`<h1>하나뿐인 제목</h1>`), OK);
  assert.deepEqual(await h1Of(`<h1 class="hero-title text-lg">하나뿐인 제목</h1>`), OK);
  for (const names of ["hidden md:block", "md:hidden", "hidden md:block md:hidden lg:block", "mobile_hide", "pc-only"]) {
    assert.deepEqual(await h1Of(`<h1 class="${names}">하나뿐인 제목</h1>`), OK, names);
  }
});

test("자바스크립트로 그리는 화면(본문이 거의 없음)은 제목·큰 제목·검색용 정보·질문을 단정하지 않는다", async () => {
  const shell = `<!doctype html><html><head><meta charset="utf-8"><title>예시 상점</title><script src="/app.js"></script></head><body><div id="root"></div><noscript>자바스크립트를 켜 주세요. 이 사이트는 자바스크립트가 있어야 보입니다. 브라우저 설정을 확인해 주세요.</noscript></body></html>`;
  const result = await run(goodSite({ "/": shell, "/sitemap.xml": sitemapXml("/") }));
  assert.equal(result.by["접속"].status, "ok");
  assert.equal(result.by["검색 허용"].status, "ok");
  assert.equal(result.by["사이트맵"].status, "ok");
  for (const key of ["제목", "큰 제목", "검색용 정보", "자주 묻는 질문"]) {
    assert.equal(result.by[key].status, "unknown", key);
    assert.equal(result.by[key].reason, "script", key);
  }
  assert.equal(describeFinding(result.by["큰 제목"]).fix, "화면 글을 거의 읽지 못함 · 직접 열어 확인");
  // 곧바로 다른 곳으로 넘기는 화면도 같다
  const refresh = `<html><head><title>이동 중</title><meta http-equiv="refresh" content="0; url=/main"></head><body>${FOOTER}</body></html>`;
  const moved = await run(goodSite({ "/": refresh }));
  assert.equal(moved.by["큰 제목"].reason, "script");
});

/* ───────────── 검색용 정보 ───────────── */

const ld = (data) => `<script type="application/ld+json">${typeof data === "string" ? data : JSON.stringify(data)}</script>`;
const orgOf = async (head, body) => (await run(goodSite({ "/": page({ head, body }) }))).by["검색용 정보"];

test("검색용 정보: 상호 종류(하위 종류 포함)에 이름이 있으면 정상", async () => {
  for (const head of [
    ld({ "@context": "https://schema.org", "@type": "Organization", name: "예시 광고주 A" }),
    ld({ "@context": "https://schema.org", "@type": "LocalBusiness", name: "예시 광고주 A", telephone: "02-000-0000" }),
    ld({ "@context": "https://schema.org", "@type": "CafeOrCoffeeShop", name: "예시 광고주 A" }),
    ld({ "@context": "https://schema.org", "@type": ["Store", "Thing"], legalName: "예시 광고주 A" }),
    ld({ "@context": "https://schema.org", "@graph": [{ "@type": "WebSite", name: "누리집" }, { "@type": "Dentist", name: "예시 광고주 A" }] }),
    ld([{ "@type": "BreadcrumbList", itemListElement: [] }, { "@type": "https://schema.org/Corporation", name: "예시 광고주 A" }]),
    ld({ "@type": "WebSite", publisher: { "@type": "schema:Organization", name: "예시 광고주 A" } }),
    `<script type='application/ld+json; charset=utf-8'>\n<!--\n{"@type":"Organization","name":"예시 광고주 A"}\n-->\n</script>`,
    `${ld("{ 깨진 묶음")}${ld({ "@type": "Organization", name: "예시 광고주 A" })}`,
  ]) {
    assert.equal((await orgOf(head)).status, "ok", head.slice(0, 90));
  }
});

test("검색용 정보: 아예 없거나 상호 종류가 없으면 고칠 것", async () => {
  for (const head of [
    "",
    ld({ "@context": "https://schema.org", "@type": "WebSite", name: "예시 상점", url: `${ORIGIN}/` }),
    ld({ "@graph": [{ "@type": "WebPage", name: "처음" }, { "@type": "BreadcrumbList", itemListElement: [{ "@type": "ListItem", position: 1, name: "처음" }] }] }),
    `<script type="application/json">{"@type":"Organization","name":"검색용 정보가 아닌 다른 자료"}</script>`,
    `<!-- ${ld({ "@type": "Organization", name: "주석 속" })} -->`,
    `<script type="application/ld+json">   </script>`,
  ]) {
    assert.deepEqual(await orgOf(head), { key: "검색용 정보", status: "bad", code: "org_missing", where: "첫 화면", count: null, reason: null }, head.slice(0, 90));
  }
});

test("검색용 정보: 태그 관리자나 나중에 넣는 스크립트가 있으면 없다고 단정하지 않는다", async () => {
  const gtm = `<script>(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':new Date().getTime(),event:'gtm.js'});var f=d.getElementsByTagName(s)[0],j=d.createElement(s);j.async=true;j.src='https://www.googletagmanager.com/gtm.js?id='+i;f.parentNode.insertBefore(j,f);})(window,document,'script','dataLayer','GTM-ABC1234');</script>`;
  const cases = [
    gtm,
    `<script async src="https://www.googletagmanager.com/gtm.js?id=GTM-ABC1234"></script>`,
    `<script>var containerId = "GTM-ABC1234";</script>`,
    `<script>var s = document.createElement("script"); s.type = "application/ld+json"; s.text = JSON.stringify(data); document.head.appendChild(s);</script>`,
    `<script>el.setAttribute('type', 'application/LD+JSON');</script>`,
    gtm + ld({ "@type": "WebSite", name: "예시 상점" }),
  ];
  for (const head of cases) {
    const finding = await orgOf(head);
    assert.deepEqual(finding, { key: "검색용 정보", status: "unknown", code: "org_unknown", where: "", count: null, reason: "manual" }, head.slice(0, 70));
  }
  const inBody = await orgOf("", `<h1>예시 상점</h1><noscript><iframe src="https://www.googletagmanager.com/ns.html?id=GTM-ABC1234" height="0" width="0"></iframe></noscript>`);
  assert.equal(inBody.status, "unknown");
  assert.equal(inBody.reason, "manual");
  // 태그 관리자가 있어도 서버가 준 HTML 에 상호 정보가 있으면 정상
  assert.equal((await orgOf(gtm + ORG)).status, "ok");
  // 방문 분석 도구(gtag)나 보통 스크립트·본문 글의 GTM 글자는 그런 흔적이 아니다 → 정말 없으면 고칠 것
  for (const head of [
    `<script async src="https://www.googletagmanager.com/gtag/js?id=G-ABCDEF1234"></script><script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());gtag('config','G-ABCDEF1234');</script>`,
    `<script src="/js/app.js"></script><script>console.log("안녕하세요");</script>`,
    `<script type="application/json">{"note":"검색용 정보가 아닌 다른 자료"}</script>`,
  ]) {
    assert.equal((await orgOf(head)).code, "org_missing", head.slice(0, 70));
  }
  assert.equal((await orgOf("", `<h1>예시 상점</h1><p>GTM-ABC1234 는 저희 물건 번호입니다. application/ld+json 은 검색용 정보의 꼴입니다.</p>`)).code, "org_missing");
});

test("검색용 정보: 깨졌거나 애매하면 확인 못 함", async () => {
  const cases = [
    [ld(`{"@type":"Organization","name":"예시 광고주 A",}`), "broken"],
    [ld("{ 깨진 묶음"), "broken"],
    [ld(`{"@type":"Organization" "name":"쉼표 빠짐"}`) + ld({ "@type": "WebSite", name: "누리집" }), "broken"],
    [ld({ "@type": "Organization", url: `${ORIGIN}/` }), "manual"],
    [ld({ "@type": "Organization", name: "   " }), "manual"],
    [ld({ "@type": "SomeBrandNewBusinessType", name: "처음 보는 종류" }), "manual"],
  ];
  for (const [head, reason] of cases) {
    const finding = await orgOf(head);
    assert.equal(finding.status, "unknown", head.slice(0, 90));
    assert.equal(finding.reason, reason, head.slice(0, 90));
  }
  const microdata = await orgOf("", `<h1>예시 상점</h1><div itemscope itemtype="https://schema.org/LocalBusiness"><span itemprop="name">예시 광고주 A</span></div>`);
  assert.equal(microdata.status, "unknown");
  assert.equal(microdata.reason, "manual");
  assert.equal(describeFinding({ code: "org_unknown", reason: "broken" }).fix, "검색용 정보가 깨져 있음 · 직접 열어 확인");
});

/* ───────────── 자주 묻는 질문 ───────────── */

const faqLd = (...questions) =>
  ld({
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: questions.map((name) => ({ "@type": "Question", name, acceptedAnswer: { "@type": "Answer", text: "답입니다." } })),
  });
const faqSite = (faqHead, faqBody, overrides = {}) =>
  goodSite({
    "/": page({ head: ORG, body: `<h1>예시 상점</h1><nav><a href="/faq">자주 묻는 질문</a><a href="/about">회사 소개</a></nav>` }),
    "/faq": page({ title: "자주 묻는 질문 | 예시 상점", head: faqHead, body: faqBody }),
    ...overrides,
  });

const LONG_BODY = `<p>${"저희 상점을 찾아 주셔서 고맙습니다. 궁금한 점은 아래 글을 먼저 살펴봐 주세요. ".repeat(6)}</p>`;

test("자주 묻는 질문: 검색용 글의 질문이 화면에 하나도 없고 본문 글이 넉넉하면 고칠 것", async () => {
  const result = await run(
    faqSite(
      faqLd("배송은 얼마나 걸리나요?", "교환은 어떻게 하나요?"),
      `<h1>자주 묻는 질문</h1>${LONG_BODY}<dl><dt>주문은 어떻게 하나요?</dt><dd>장바구니에 담아 주세요.</dd><dt>환불은 어떻게 하나요?</dt><dd>고객센터로 연락해 주세요.</dd></dl>`,
    ),
  );
  assert.deepEqual(result.by["자주 묻는 질문"], { key: "자주 묻는 질문", status: "bad", code: "faq_mismatch", where: "자주 묻는 질문", count: null, reason: null });
  assert.equal(result.paths[3], "/faq", "질문 쪽을 먼저 읽는다");
  // 첫 화면에 있는 경우
  const home = await run(goodSite({ "/": page({ head: ORG + faqLd("주차할 수 있나요?"), body: `<h1>예시 상점</h1>${LONG_BODY}<p>오시는 길을 안내합니다.</p>` }) }));
  assert.equal(home.by["자주 묻는 질문"].code, "faq_mismatch");
  assert.equal(home.by["자주 묻는 질문"].where, "첫 화면");
});

test("자주 묻는 질문: 일부만 화면에 없거나 본문 글이 적으면 단정하지 않는다", async () => {
  // 둘 가운데 하나만 없다 → 글을 조금 고친 것일 수 있다
  const partial = await run(
    faqSite(
      faqLd("배송은 얼마나 걸리나요?", "교환은 어떻게 하나요?"),
      `<h1>자주 묻는 질문</h1>${LONG_BODY}<dl><dt>배송은 얼마나 걸리나요?</dt><dd>이틀 걸립니다.</dd><dt>환불은 어떻게 하나요?</dt><dd>고객센터로 연락해 주세요.</dd></dl>`,
    ),
  );
  assert.deepEqual(partial.by["자주 묻는 질문"], { key: "자주 묻는 질문", status: "unknown", code: "faq_unknown", where: "", count: null, reason: "manual" });
  const mostly = await run(
    faqSite(faqLd("하나 질문입니다", "둘 질문입니다", "셋 질문입니다", "넷 질문입니다"), `<h1>자주 묻는 질문</h1>${LONG_BODY}<p>하나 질문입니다</p><p>둘 질문입니다</p><p>셋 질문입니다</p>`),
  );
  assert.equal(mostly.by["자주 묻는 질문"].reason, "manual");
  // 하나도 없지만 본문 글이 적다 → 질문 목록을 나중에 그리는 화면일 수 있다
  const short = await run(faqSite(faqLd("배송은 얼마나 걸리나요?", "교환은 어떻게 하나요?"), `<h1>자주 묻는 질문</h1><div id="faq-list"></div>`));
  assert.equal(short.by["자주 묻는 질문"].status, "unknown");
  assert.equal(short.by["자주 묻는 질문"].reason, "script");
  // 한 쪽은 단정할 수 없고 다른 쪽은 확실히 다르면 고칠 것
  const both = await run(
    faqSite(faqLd("배송은 얼마나 걸리나요?", "교환은 어떻게 하나요?"), `<h1>자주 묻는 질문</h1>${LONG_BODY}<p>배송은 얼마나 걸리나요?</p>`, {
      "/": page({ head: ORG + faqLd("주차할 수 있나요?"), body: `<h1>예시 상점</h1>${LONG_BODY}<nav><a href="/faq">자주 묻는 질문</a></nav>` }),
    }),
  );
  assert.equal(both.by["자주 묻는 질문"].code, "faq_mismatch");
  assert.equal(both.by["자주 묻는 질문"].where, "첫 화면");
});

test("자주 묻는 질문: 화면 글과 같으면 정상 (띄어쓰기·문장 부호·꾸밈 태그·앞머리 차이는 같은 글)", async () => {
  const result = await run(
    faqSite(
      faqLd("배송은 얼마나 걸리나요?", "Q2. 교환·환불은 “어떻게” 하나요 ?", "주차 &amp; 발렛이 되나요?", "<b>영업 시간</b>은 언제인가요?"),
      `<h1>자주 묻는 질문</h1>
       <details><summary>Q. 배송은 <strong>얼마나</strong> 걸리나요?</summary><p style="display:none">이틀 걸립니다.</p></details>
       <details><summary>교환 · 환불은 "어떻게" 하나요?</summary><p>고객센터로 연락해 주세요.</p></details>
       <details><summary>주차 &amp; 발렛이&nbsp;되나요?</summary><p>됩니다.</p></details>
       <div class="hidden"><p>영업 시간은 언제인가요?</p><p>아침 아홉 시부터입니다.</p></div>`,
    ),
  );
  assert.equal(result.by["자주 묻는 질문"].status, "ok");
});

test("자주 묻는 질문: 검색용 글이 어디에도 없으면 문제없음", async () => {
  const result = await run(faqSite("", "<h1>자주 묻는 질문</h1><p>배송은 얼마나 걸리나요? 이틀 걸립니다.</p>"));
  assert.equal(result.by["자주 묻는 질문"].status, "ok");
});

test("자주 묻는 질문: 깨졌거나 본문을 읽지 못했으면 확인 못 함", async () => {
  const broken = await run(faqSite(ld(`{"@type":"FAQPage","mainEntity":[{"@type":"Question","name":"배송은 얼마나 걸리나요?"}`), "<h1>자주 묻는 질문</h1><p>배송은 얼마나 걸리나요?</p>"));
  assert.equal(broken.by["자주 묻는 질문"].status, "unknown");
  assert.equal(broken.by["자주 묻는 질문"].reason, "broken");

  const thinFaq = `<html><head><title>자주 묻는 질문</title>${faqLd("배송은 얼마나 걸리나요?")}</head><body><div id="app"></div></body></html>`;
  const thin = await run(faqSite("", "", { "/faq": thinFaq }));
  assert.equal(thin.by["자주 묻는 질문"].status, "unknown");
  assert.equal(thin.by["자주 묻는 질문"].reason, "script");

  const empty = await run(faqSite(ld({ "@type": "FAQPage", mainEntity: [] }), "<h1>자주 묻는 질문</h1><p>아직 올라온 질문이 없습니다.</p>"));
  assert.equal(empty.by["자주 묻는 질문"].status, "unknown");
  assert.equal(empty.by["자주 묻는 질문"].reason, "manual");
});

/* ───────────── 사이트맵 ───────────── */

test("사이트맵: 찾았고 주소가 있으면 정상, 404 면 고칠 것", async () => {
  const found = await run(goodSite());
  assert.equal(found.by["사이트맵"].status, "ok");
  for (const status of [404, 410]) {
    const missing = await run(goodSite({ "/sitemap.xml": { status, body: page({ title: "없는 페이지" }) } }));
    assert.deepEqual(missing.by["사이트맵"], { key: "사이트맵", status: "bad", code: "sitemap_missing", where: "", count: null, reason: null });
    // 없다고 하기 전에 흔한 다른 자리 두 곳을 한 번씩만 더 물어본다
    assert.deepEqual(missing.paths.slice(2, 5), ["/sitemap.xml", "/sitemap_index.xml", "/sitemap-index.xml"]);
    assert.equal(missing.paths.filter((path) => path.startsWith("/sitemap")).length, 3);
  }
  // robots.txt 가 아예 없어도(404) Sitemap 줄이 없는 것은 분명하다
  const noRobots = await run(goodSite({ "/robots.txt": null, "/sitemap.xml": null }));
  assert.equal(noRobots.by["사이트맵"].code, "sitemap_missing");
});

test("사이트맵: /sitemap.xml 이 없어도 흔한 다른 자리에 있으면 정상", async () => {
  const index = { type: "application/xml", body: `<?xml version="1.0"?><sitemapindex><sitemap><loc>${ORIGIN}/page-sitemap.xml</loc></sitemap></sitemapindex>` };
  const first = await run(goodSite({ "/sitemap.xml": null, "/sitemap_index.xml": index, "/page-sitemap.xml": sitemapXml("/about") }));
  assert.equal(first.by["사이트맵"].status, "ok");
  assert.deepEqual(first.paths.slice(2, 5), ["/sitemap.xml", "/sitemap_index.xml", "/page-sitemap.xml"]);
  assert.equal(first.paths.includes("/sitemap-index.xml"), false, "찾았으면 더 묻지 않는다");
  const second = await run(goodSite({ "/sitemap.xml": null, "/sitemap-index.xml": sitemapXml("/about") }));
  assert.equal(second.by["사이트맵"].status, "ok");
  assert.deepEqual(second.paths.slice(2, 5), ["/sitemap.xml", "/sitemap_index.xml", "/sitemap-index.xml"]);
  // 다른 자리가 아프거나 꼴을 읽지 못하면 없다고 하지 않는다
  const sick = await run(goodSite({ "/sitemap.xml": null, "/sitemap_index.xml": { status: 500, body: "" } }));
  assert.equal(sick.by["사이트맵"].reason, "server");
  assert.equal(sick.paths.includes("/sitemap-index.xml"), false);
  const odd = await run(goodSite({ "/sitemap.xml": null, "/sitemap_index.xml": page({ title: "안내" }) }));
  assert.equal(odd.by["사이트맵"].reason, "unreadable");
  // /sitemap.xml 이 '모름'이면(200 인데 사이트맵 꼴이 아님) 다른 자리를 묻지 않는다
  const soft = await run(goodSite({ "/sitemap.xml": page({ title: "페이지를 찾을 수 없습니다" }) }));
  assert.equal(soft.paths.includes("/sitemap_index.xml"), false);
  // robots.txt 가 다른 자리를 우리에게 막았으면 없다고 하지 않는다
  const shut = await run(goodSite({ "/robots.txt": robotsTxt("User-agent: *\nDisallow: /sitemap_index.xml\n"), "/sitemap.xml": null }));
  assert.equal(shut.by["사이트맵"].status, "unknown");
  assert.equal(shut.by["사이트맵"].reason, "robots");
  assert.equal(shut.paths.includes("/sitemap_index.xml"), false);
});

test("사이트맵: 늦거나 서버가 아프거나 꼴을 읽지 못하면 확인 못 함 (목업의 글)", async () => {
  const slow = await run(goodSite({ "/sitemap.xml": hang }), { timeoutMs: 30 });
  assert.deepEqual(slow.by["사이트맵"], { key: "사이트맵", status: "unknown", code: "sitemap_unknown", where: "", count: null, reason: "slow" });
  assert.deepEqual(describeFinding(slow.by["사이트맵"]), { k: "사이트맵", t: "사이트맵 확인 못 함", fix: "홈페이지 응답이 늦음 · 내일 다시 확인", p: "구글에 주는 페이지 목록" });
  assert.equal(slow.by["제목"].status, "ok", "사이트맵을 못 읽어도 나머지는 본다");

  const cases = [
    [{ status: 500, body: "오류" }, "server"],
    [{ status: 200, body: page({ title: "페이지를 찾을 수 없습니다" }) }, "unreadable"],
    [{ status: 200, type: "application/xml", body: `<?xml version="1.0"?><urlset></urlset>` }, "manual"],
    [{ status: 200, type: "application/xml", body: `<?xml version="1.0"?><rss><channel></channel></rss>` }, "unreadable"],
    [{ status: 200, type: "application/xml", body: `<urlset><url><loc>https://other.example.net/a</loc></url></urlset>` }, "manual"],
    [{ status: 200, type: "application/x-gzip", body: "binary" }, "unreadable"],
    [{ status: 403, body: "막힘" }, "blocked"],
    [{ status: 301, type: "", headers: { location: "https://other.example.net/sitemap.xml" } }, "moved"],
  ];
  for (const [route, reason] of cases) {
    const result = await run(goodSite({ "/sitemap.xml": route }));
    assert.equal(result.by["사이트맵"].status, "unknown", reason);
    assert.equal(result.by["사이트맵"].reason, reason);
  }
});

test("사이트맵: robots.txt 에 적힌 주소를 먼저 보고, 색인 파일은 한 단계만 따라간다", async () => {
  const listed = await run(
    goodSite({
      "/robots.txt": robotsTxt(`User-agent: *\nAllow: /\nSitemap: ${ORIGIN}/maps/all.xml\n`),
      "/maps/all.xml": sitemapXml("/about"),
      "/sitemap.xml": null,
    }),
  );
  assert.equal(listed.by["사이트맵"].status, "ok");
  assert.deepEqual(listed.paths.slice(0, 3), ["/robots.txt", "/", "/maps/all.xml"]);
  assert.equal(listed.paths.includes("/sitemap.xml"), false);

  const index = {
    type: "application/xml",
    body: `<?xml version="1.0"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>${ORIGIN}/sitemap-pages.xml</loc></sitemap><sitemap><loc><![CDATA[${ORIGIN}/sitemap-posts.xml]]></loc></sitemap></sitemapindex>`,
  };
  const nested = await run(goodSite({ "/sitemap.xml": index, "/sitemap-pages.xml": sitemapXml("/about", "/guide?a=1&amp;b=2"), "/sitemap-posts.xml": index }));
  assert.equal(nested.by["사이트맵"].status, "ok");
  assert.deepEqual(nested.paths.slice(0, 4), ["/robots.txt", "/", "/sitemap.xml", "/sitemap-pages.xml"]);
  assert.equal(nested.paths.includes("/sitemap-posts.xml"), false, "둘째 파일은 읽지 않는다");
  assert.ok(nested.paths.includes("/guide?a=1&b=2"));

  const loop = await run(goodSite({ "/sitemap.xml": index, "/sitemap-pages.xml": index }));
  assert.equal(loop.by["사이트맵"].status, "unknown", "색인 안의 색인은 따라가지 않는다");
  const childDown = await run(goodSite({ "/sitemap.xml": index, "/sitemap-pages.xml": { status: 503, body: "" } }));
  assert.equal(childDown.by["사이트맵"].reason, "server");
});

test("사이트맵: 없다고 단정할 수 없으면 확인 못 함", async () => {
  // robots.txt 의 주소가 404 여도 /sitemap.xml 이 있으면 정상
  const fallback = await run(goodSite({ "/robots.txt": robotsTxt(`User-agent: *\nSitemap: ${ORIGIN}/old-map.xml\n`) }));
  assert.equal(fallback.by["사이트맵"].status, "ok");
  assert.deepEqual(fallback.paths.slice(2, 4), ["/old-map.xml", "/sitemap.xml"]);
  // robots.txt 의 주소가 읽지 못하는 꼴(압축 파일)이어도 /sitemap.xml 이 있으면 정상, 없으면 단정하지 않는다
  const packed = { "/robots.txt": robotsTxt(`User-agent: *\nSitemap: ${ORIGIN}/sitemap.xml.gz\n`), "/sitemap.xml.gz": { type: "application/gzip", body: "binary" } };
  assert.equal((await run(goodSite(packed))).by["사이트맵"].status, "ok");
  const packedOnly = await run(goodSite({ ...packed, "/sitemap.xml": null }));
  assert.equal(packedOnly.by["사이트맵"].status, "unknown");
  assert.equal(packedOnly.by["사이트맵"].reason, "unreadable");
  // robots.txt 의 주소가 아프면 다른 주소를 더 두드리지 않는다
  const sick = await run(goodSite({ "/robots.txt": robotsTxt(`User-agent: *\nSitemap: ${ORIGIN}/map.xml\n`), "/map.xml": { status: 503, body: "" } }));
  assert.equal(sick.by["사이트맵"].reason, "server");
  assert.equal(sick.paths.includes("/sitemap.xml"), false);
  // robots.txt 에 Sitemap 줄이 있으면, 그 주소와 다른 자리가 모두 404 여도 '없음'이라고 단정하지 않는다
  const none = await run(goodSite({ "/robots.txt": robotsTxt(`User-agent: *\nSitemap: ${ORIGIN}/old-map.xml\n`), "/sitemap.xml": null }));
  assert.deepEqual(none.by["사이트맵"], { key: "사이트맵", status: "unknown", code: "sitemap_unknown", where: "", count: null, reason: "manual" });
  assert.deepEqual(none.paths.slice(2, 6), ["/old-map.xml", "/sitemap.xml", "/sitemap_index.xml", "/sitemap-index.xml"]);
  // robots.txt 를 읽지 못하게 거절당했으면(403) Sitemap 줄이 있는지 모른다
  const refused = await run(goodSite({ "/robots.txt": { status: 403, body: "" }, "/sitemap.xml": null }));
  assert.equal(refused.by["접속"].status, "ok");
  assert.equal(refused.by["사이트맵"].status, "unknown");
  assert.equal(refused.by["사이트맵"].reason, "manual");
  // 다른 곳에 둔 사이트맵을 가리키면(우리는 읽지 않는다) 없다고 하지 않는다
  const elsewhere = await run(goodSite({ "/robots.txt": robotsTxt("User-agent: *\nSitemap: https://cdn.other.example.net/sitemap.xml\n"), "/sitemap.xml": null }));
  assert.equal(elsewhere.by["사이트맵"].status, "unknown");
  assert.equal(elsewhere.by["사이트맵"].reason, "manual");
  assert.ok(elsewhere.calls.every((href) => new URL(href).hostname === HOST));
  // 여러 개가 적혀 있는데 첫째만 읽었다
  const many = await run(goodSite({ "/robots.txt": robotsTxt(`User-agent: *\nSitemap: ${ORIGIN}/a.xml\nSitemap: ${ORIGIN}/b.xml\n`), "/sitemap.xml": null }));
  assert.equal(many.by["사이트맵"].status, "unknown");
  // robots.txt 가 사이트맵 주소를 우리에게 막았다
  const shut = await run(goodSite({ "/robots.txt": robotsTxt("User-agent: *\nDisallow: /sitemap.xml\n") }));
  assert.equal(shut.by["사이트맵"].reason, "robots");
  assert.equal(shut.paths.includes("/sitemap.xml"), false);
  // 요청 수가 모자라 읽지 못했다(첫 화면이 세 번 넘어가 상한 7번을 다 썼다)
  const hop = (location) => ({ status: 301, type: "", headers: { location } });
  const tight = await run(goodSite({ "/": hop("/a"), "/a": hop("/b"), "/b": hop("/main"), "/main": page({ head: ORG }), "/sitemap.xml": null }), { maxPages: 1 });
  assert.equal(tight.calls.length, 7, "robots 1 + 첫 화면 4 + 사이트맵 자리 2 에서 상한(1 + 6)");
  assert.equal(tight.by["접속"].status, "ok");
  assert.equal(tight.by["사이트맵"].reason, "skipped");
  assert.equal(describeFinding(tight.by["사이트맵"]).fix, "이번에는 읽지 않음 · 내일 다시 확인");
});

/* ───────────── 쪽 고르기·읽기 ───────────── */

test("로그인·장바구니·약관 같은 쪽과 다른 도메인 링크는 고르지 않는다", async () => {
  const result = await run(
    goodSite({
      "/": page({
        head: ORG,
        body: `<h1>예시 상점</h1><nav>
          <a href="/member/login.html">로그인</a><a href="/order/basket.html">장바구니</a><a href="/terms">이용약관</a>
          <a href="/hidden-login">로그인</a><a href="https://other.example.net/x">다른 곳</a><a href="https://blog.naver.com/example">블로그</a>
          <a href="mailto:sample@example.com">메일</a><a href="tel:02-000-0000">전화</a><a href="javascript:void(0)">열기</a><a href="#top">맨 위</a>
          <a href="/follow-no" rel="nofollow">따라가지 말 것</a><a href="http://example-a.co.kr/plain">옛 주소</a><a href="//www.example-a.co.kr/www-page">www 쪽</a>
          <a href="/about">회사 소개</a></nav>`,
      }),
      "/plain": page({ title: "옛 주소 쪽" }),
      "/www-page": page({ title: "www 로 적힌 쪽" }),
    }),
  );
  // www 로 적힌 링크는 지금 읽는 호스트(www 없는 쪽)로 맞춰 읽는다
  assert.deepEqual(result.calls.slice(3), [`${ORIGIN}/plain`, `${ORIGIN}/www-page`, `${ORIGIN}/about`]);
});

test("쪽을 읽다가 막히기 시작하면 더 두드리지 않는다", async () => {
  const links = Array.from({ length: 6 }, (_unused, index) => `<a href="/menu-${index}">메뉴 ${index}</a>`).join("");
  const routes = goodSite({ "/": page({ head: ORG, body: `<h1>예시 상점</h1>${links}` }), "/menu-1": { status: 429, body: "천천히" } });
  for (const index of [0, 2, 3, 4, 5]) routes[`/menu-${index}`] = page({ title: `메뉴 ${index}` });
  const result = await run(routes);
  assert.deepEqual(result.paths, ["/robots.txt", "/", "/sitemap.xml", "/menu-0", "/menu-1"]);
  assert.equal(result.by["접속"].status, "ok", "접속은 첫 화면으로만 본다");
  assert.deepEqual(result.pages[2], { url: `${ORIGIN}/menu-1`, name: "메뉴 1", ok: false, reason: "blocked" });

  const sick = goodSite({ "/": page({ head: ORG, body: `<h1>예시 상점</h1>${links}` }), "/menu-0": { status: 500, body: "" }, "/menu-1": { status: 502, body: "" } });
  const stopped = await run(sick);
  assert.deepEqual(stopped.paths, ["/robots.txt", "/", "/sitemap.xml", "/menu-0", "/menu-1"], "두 번 잇달아 아프면 그만 읽는다");
});

test("전체 시간(budgetMs)을 넘길 것 같으면 쪽을 더 읽지 않는다", async () => {
  const links = Array.from({ length: 8 }, (_unused, index) => `<a href="/menu-${index}">메뉴 ${index}</a>`).join("");
  const routes = goodSite({ "/": page({ head: ORG, body: `<h1>예시 상점</h1>${links}` }) });
  for (let index = 0; index < 8; index += 1) routes[`/menu-${index}`] = page({ title: `메뉴 ${index}` });
  let clock = 1000000;
  const result = await run(routes, {
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    budgetMs: 20000,
  });
  assert.equal(result.calls.length, 4, "0·5·10·15초에 4번. 다음 요청은 20초에 시작해야 해서 하지 않는다");
  assert.equal(result.by["접속"].status, "ok");
});

test("시간이 모자라 읽지 못한 항목은 '이번에는 읽지 않음'으로 남고, 언제나 7줄이 나온다", async () => {
  const timed = async (budgetMs, routes = goodSite()) => {
    let clock = 5000000;
    return run(routes, { now: () => clock, sleep: async (ms) => { clock += ms; }, budgetMs });
  };
  // 첫 화면까지만 읽을 시간: 사이트맵은 읽지 않음, 첫 화면으로 알 수 있는 것은 판정한다
  const short = await timed(9000);
  assert.deepEqual(short.paths, ["/robots.txt", "/"]);
  assert.deepEqual(short.by["사이트맵"], { key: "사이트맵", status: "unknown", code: "sitemap_unknown", where: "", count: null, reason: "skipped" });
  assert.deepEqual(describeFinding(short.by["사이트맵"]), { k: "사이트맵", t: "사이트맵 확인 못 함", fix: "이번에는 읽지 않음 · 내일 다시 확인", p: "구글에 주는 페이지 목록" });
  assert.deepEqual([short.by["접속"].status, short.by["검색 허용"].status, short.by["큰 제목"].status, short.by["검색용 정보"].status], ["ok", "ok", "ok", "ok"]);
  // 읽으려던 쪽(/about)을 열지 못했다: 여러 쪽을 보는 항목은 정상이라고 하지 않는다
  for (const key of ["제목", "자주 묻는 질문"]) {
    assert.equal(short.by[key].status, "unknown", key);
    assert.equal(short.by[key].reason, "skipped", key);
  }
  assert.equal(short.pages.length, 1);
  // robots.txt 만 읽을 시간: 전부 읽지 않음
  const tiny = await timed(3000);
  assert.deepEqual(tiny.paths, ["/robots.txt"]);
  allUnknown(tiny, "skipped");
  // 크론(75초)·화면의 다시 점검(90초): 쉬는 시간만 따져도 예산 안에서 끝난다
  const links = Array.from({ length: 30 }, (_unused, index) => `<a href="/menu-${index}">메뉴 ${index}</a>`).join("");
  const big = goodSite({ "/": page({ head: ORG, body: `<h1>예시 상점</h1><nav>${links}</nav>` }), "/sitemap.xml": null });
  for (let index = 0; index < 30; index += 1) big[`/menu-${index}`] = page({ title: `메뉴 ${index} | 예시 상점`, body: `<h1>메뉴 ${index}</h1><p>메뉴 ${index} 를 설명하는 글입니다.</p>` });
  for (const budgetMs of [75000, 90000]) {
    const result = await timed(budgetMs, big);
    assert.equal(result.calls.length, 14, "요청 14번 = 쉬는 시간 65초");
    assert.ok(result.sleeps.reduce((sum, ms) => sum + ms, 0) < budgetMs);
    assert.equal(result.findings.length, 7);
  }
  // 중간에 끊김: 읽으려던 쪽이 남았으므로 여러 쪽을 보는 항목은 확인 못 함
  const cut = await timed(42000, big);
  assert.equal(cut.calls.length, 9, "0~40초에 9번");
  assert.equal(cut.pages.length, 5, "첫 화면 + 4쪽만 읽었다(읽으려던 것은 9쪽)");
  for (const key of ["제목", "자주 묻는 질문"]) {
    assert.deepEqual(cut.by[key], { key, status: "unknown", code: cut.by[key].code, where: "", count: null, reason: "skipped" }, key);
  }
  assert.equal(describeFinding(cut.by["제목"]).fix, "이번에는 읽지 않음 · 내일 다시 확인");
  assert.deepEqual([cut.by["접속"].status, cut.by["큰 제목"].status, cut.by["검색용 정보"].status], ["ok", "ok", "ok"], "첫 화면만 보는 항목은 그대로");
  // 끊기기 전에 읽은 쪽에서 문제가 나왔으면 고칠 것 그대로
  const cutBad = await timed(42000, { ...big, "/menu-1": page({ title: null, body: "<h1>메뉴 1</h1><p>메뉴 1 을 설명하는 글입니다.</p>" }) });
  assert.equal(cutBad.by["제목"].code, "title_missing");
  assert.equal(cutBad.by["제목"].where, "메뉴 1");
  // 시간 예산이 있어도 읽으려던 쪽을 다 읽었으면 정상
  const enough = await timed(42000, goodSite());
  assert.equal(enough.pages.length, 2);
  assert.deepEqual([enough.by["제목"].status, enough.by["자주 묻는 질문"].status], ["ok", "ok"]);
});

test("응답을 기다리다 시간이 다 되면 '늦음'이 아니라 '이번에는 읽지 않음'이다", async () => {
  // 첫 화면이 답하지 않는다. 한 번의 제한(8초)보다 남은 시간(0.4초)이 짧아 거기서 끊긴다.
  const started = Date.now();
  const home = await run(goodSite({ "/": hang }), { intervalMs: 0, budgetMs: 400 });
  assert.ok(Date.now() - started < 4000);
  assert.deepEqual(home.paths, ["/robots.txt", "/"]);
  allUnknown(home, "skipped");
  // 사이트맵이 답하지 않는다: 사이트맵만 읽지 않음으로 남는다
  const map = await run(goodSite({ "/sitemap.xml": hang }), { intervalMs: 0, budgetMs: 400 });
  assert.equal(map.by["접속"].status, "ok");
  assert.equal(map.by["사이트맵"].reason, "skipped");
  assert.equal(map.findings.length, 7);
  // 시간 예산을 주지 않았으면 한 번의 제한에 걸린 것이므로 '늦음'
  const slow = await run(goodSite({ "/sitemap.xml": hang }), { intervalMs: 0, timeoutMs: 30 });
  assert.equal(slow.by["사이트맵"].reason, "slow");
});

/* ───────────── 읽지 못한 쪽이 있을 때 ───────────── */

const MULTI_PAGE_KEYS = ["제목", "자주 묻는 질문"]; // 여러 쪽을 보고 판정하는 항목
const HOME_ONLY_KEYS = ["접속", "검색 허용", "큰 제목", "검색용 정보", "사이트맵"]; // 첫 화면(과 robots.txt·사이트맵)만 보는 항목
const threePages = (overrides = {}) =>
  goodSite({
    "/": page({ head: ORG, body: `<h1>예시 상점</h1><nav><a href="/faq">자주 묻는 질문</a><a href="/about">회사 소개</a><a href="/guide">이용 안내</a></nav>` }),
    "/faq": page({ title: "자주 묻는 질문 | 예시 상점", body: "<h1>자주 묻는 질문</h1><p>배송은 이틀 걸립니다.</p>" }),
    "/guide": page({ title: "이용 안내 | 예시 상점", body: "<h1>이용 안내</h1><p>이용하는 방법을 적은 글입니다.</p>" }),
    ...overrides,
  });

test("읽으려던 쪽을 다 읽었고 문제가 없으면 정상", async () => {
  const result = await run(threePages());
  assert.equal(result.pages.length, 4);
  assert.ok(result.pages.every((item) => item.ok));
  for (const key of CHECK_KEYS) assert.equal(result.by[key].status, "ok", key);
});

test("첫 화면은 정상인데 /faq 가 시간 초과면, 여러 쪽을 보는 항목은 확인 못 함 (정상이라고 하지 않는다)", async () => {
  const result = await run(threePages({ "/faq": hang }), { timeoutMs: 30 });
  assert.deepEqual(result.pages[1], { url: `${ORIGIN}/faq`, name: "자주 묻는 질문", ok: false, reason: "slow" });
  for (const key of MULTI_PAGE_KEYS) {
    assert.deepEqual(result.by[key], { key, status: "unknown", code: result.by[key].code, where: "", count: null, reason: "slow" }, key);
  }
  assert.equal(describeFinding(result.by["자주 묻는 질문"]).fix, "홈페이지 응답이 늦음 · 내일 다시 확인");
  // 첫 화면만 보는 항목은 첫 화면을 읽었으므로 그대로 판정한다
  for (const key of HOME_ONLY_KEYS) assert.equal(result.by[key].status, "ok", key);
  // 다른 까닭으로 못 읽어도 같다
  for (const [route, reason] of [
    [{ status: 500, body: "" }, "server"],
    [{ status: 503, body: "잠시 후" }, "server"],
    [{ status: 403, body: "" }, "blocked"],
    [{ status: 429, body: "" }, "blocked"],
    [{ status: 400, body: "" }, "unreadable"],
    [{ type: "application/xhtml+xml", body: "<html/>" }, "unreadable"],
    [() => {
      // 종류(content-type)를 적지 않은 응답
      const response = new Response("<html><body>종류를 적지 않은 응답</body></html>");
      response.headers.delete("content-type");
      return response;
    }, "unreadable"],
    [{ status: 302, type: "", headers: { location: `http://${HOST}/faq` } }, "moved"],
    [() => { throw new TypeError("fetch failed"); }, "connect"],
  ]) {
    const other = await run(threePages({ "/faq": route }));
    for (const key of MULTI_PAGE_KEYS) {
      assert.equal(other.by[key].status, "unknown", `${key} ${reason}`);
      assert.equal(other.by[key].reason, reason, `${key} ${reason}`);
    }
    assert.equal(other.by["큰 제목"].status, "ok");
  }
});

test("읽지 못한 쪽이 있어도, 읽은 쪽에서 문제가 나왔으면 고칠 것 그대로", async () => {
  const faqProblem = page({
    title: null,
    head: faqLd("배송은 얼마나 걸리나요?"),
    body: `<h1>자주 묻는 질문</h1>${"<p>저희 상점을 찾아 주셔서 고맙습니다. 궁금한 점은 아래 글을 먼저 살펴봐 주세요.</p>".repeat(6)}<p>환불은 어떻게 하나요?</p>`,
  });
  // /faq 에서 문제가 나왔고, 다른 쪽(/about)은 시간 초과
  const result = await run(threePages({ "/faq": faqProblem, "/about": hang }), { timeoutMs: 30 });
  assert.deepEqual(result.by["제목"], { key: "제목", status: "bad", code: "title_missing", where: "자주 묻는 질문", count: 1, reason: null });
  assert.deepEqual(result.by["자주 묻는 질문"], { key: "자주 묻는 질문", status: "bad", code: "faq_mismatch", where: "자주 묻는 질문", count: null, reason: null });
  // 같은 홈페이지에서 /faq 를 읽지 못한 날: 문제가 사라진 것이 아니라 확인 못 함
  const nextDay = await run(threePages({ "/faq": hang }), { timeoutMs: 30 });
  assert.deepEqual(MULTI_PAGE_KEYS.map((key) => nextDay.by[key].status), ["unknown", "unknown"]);
  // 같은 제목 3쪽도 마찬가지
  const same = (label) => page({ title: "예시 상점", body: `<h1>${label}</h1><p>${label} 쪽의 글입니다.</p>` });
  const duplicated = await run(threePages({ "/": page({ title: "처음 | 예시 상점", head: ORG, body: `<h1>예시 상점</h1><nav><a href="/a">가</a><a href="/b">나</a><a href="/c">다</a><a href="/d">라</a></nav>` }), "/a": same("가"), "/b": same("나"), "/c": same("다"), "/d": { status: 500, body: "" } }));
  assert.equal(duplicated.by["제목"].code, "title_duplicate");
});

test("볼 화면이 없는 것이 분명한 쪽(없는 쪽·로그인 쪽·파일·밖으로 넘어감·robots 가 막음)은 읽지 못한 쪽으로 세지 않는다", async () => {
  for (const [route, reason] of [
    [null, "not_found"],
    [{ status: 410, body: "" }, "not_found"],
    [{ status: 401, body: "" }, "unreadable"],
    [{ type: "application/pdf", body: "%PDF-1.7" }, "unreadable"],
    [{ type: "text/plain", body: "글만 있는 파일" }, "unreadable"],
    [{ status: 302, type: "", headers: { location: "https://other.example.net/faq" } }, "moved"],
  ]) {
    const result = await run(threePages({ "/faq": route }));
    assert.equal(result.pages[1].ok, false);
    assert.equal(result.pages[1].reason, reason);
    for (const key of MULTI_PAGE_KEYS) assert.equal(result.by[key].status, "ok", `${key} ${reason}`);
  }
  const shut = await run(threePages({ "/robots.txt": robotsTxt("User-agent: *\nDisallow: /private/\n"), "/faq": { status: 302, type: "", headers: { location: "/private/faq" } } }));
  assert.equal(shut.pages[1].reason, "robots");
  for (const key of MULTI_PAGE_KEYS) assert.equal(shut.by[key].status, "ok", key);
});

test("요청 수 상한·중간에 멈춤으로 열지 못한 쪽이 남아도 확인 못 함, 읽을 쪽 수(maxPages)를 넘는 쪽은 세지 않는다", async () => {
  const links = Array.from({ length: 40 }, (_unused, index) => `<a href="/menu-${index}">메뉴 ${index}</a>`).join("");
  const many = goodSite({ "/": page({ head: ORG, body: `<h1>예시 상점</h1><nav>${links}</nav>` }) });
  for (let index = 0; index < 40; index += 1) many[`/menu-${index}`] = page({ title: `메뉴 ${index} | 예시 상점`, body: `<h1>메뉴 ${index}</h1><p>메뉴 ${index} 를 설명하는 글입니다.</p>` });
  // 링크가 40개여도 읽으려던 것은 9쪽이다. 9쪽을 다 읽었으면 정상
  const full = await run(many);
  assert.equal(full.pages.length, 10);
  for (const key of MULTI_PAGE_KEYS) assert.equal(full.by[key].status, "ok", key);
  // 쪽마다 한 번씩 더 넘어가 요청 수 상한(16번)에 걸렸다: 9쪽 가운데 6쪽만 읽었다
  const hopping = { ...many };
  for (let index = 0; index < 40; index += 1) {
    hopping[`/menu-${index}`] = { status: 302, type: "", headers: { location: `/menu-${index}/` } };
    hopping[`/menu-${index}/`] = many[`/menu-${index}`];
  }
  const capped = await run(hopping);
  assert.equal(capped.calls.length, 16);
  assert.equal(capped.pages.length, 7);
  assert.ok(capped.pages.length < 10);
  for (const key of MULTI_PAGE_KEYS) {
    assert.equal(capped.by[key].status, "unknown", key);
    assert.equal(capped.by[key].reason, "skipped", key);
  }
  // 막기 시작해 멈췄다
  const blocked = await run({ ...many, "/menu-2": { status: 429, body: "" } });
  assert.equal(blocked.pages.length, 4);
  assert.equal(blocked.by["제목"].reason, "blocked");
  assert.equal(blocked.by["자주 묻는 질문"].reason, "blocked");
  // 천천히 오라는 홈페이지라 덜 읽었다
  const slow = await run({ ...many, "/robots.txt": robotsTxt("User-agent: *\nCrawl-delay: 10\nAllow: /\n") });
  assert.equal(slow.calls.length, 6);
  assert.equal(slow.by["제목"].reason, "skipped");
  // maxPages 가 1이면 읽으려던 다른 쪽이 없다
  const homeOnly = await run(many, { maxPages: 1 });
  for (const key of MULTI_PAGE_KEYS) assert.equal(homeOnly.by[key].status, "ok", key);
});

test("본문이 거의 없는 안쪽 쪽에 제목이 없으면 없다고도 정상이라고도 하지 않는다", async () => {
  const shell = `<!doctype html><html><head><meta charset="utf-8"></head><body><div id="app"></div></body></html>`;
  const result = await run(threePages({ "/guide": shell }));
  assert.equal(result.by["제목"].status, "unknown");
  assert.equal(result.by["제목"].reason, "script");
  // 제목이 있으면 그 쪽은 문제없다
  const titled = await run(threePages({ "/guide": shell.replace("<head>", "<head><title>이용 안내 | 예시 상점</title>") }));
  assert.equal(titled.by["제목"].status, "ok");
});

/* ───────────── 깨진 입력 ───────────── */

test("깨진 HTML 에서도 예외 없이 끝나고, 틀린 경고를 내지 않는다", async () => {
  const broken = [
    "",
    "<",
    "<<<>>>",
    "<html",
    "<html><head><title>닫지 않은 제목",
    `<html><body><h1 class="a`,
    `<html><body><a href="닫지 않은 따옴표><h1>제목</h1>`,
    "<!-- 닫지 않은 주석 <h1>제목</h1>",
    "<script>닫지 않은 스크립트 <h1>제목</h1>",
    "<template><h1>닫지 않은 틀</h1>",
    "</h1></h1></div></html>",
    "<h1><h1><h1><h1>",
    `<p ${'x="1" '.repeat(5000)}>`,
    "<div>".repeat(20000),
    "\u0000\uFFFD\uD83D",
    "<![CDATA[ <h1>x</h1> ]]>",
    "<svg><svg><svg>",
    "&#xFFFFFFFF; &#0; &nosuch; &amp",
  ];
  for (const html of broken) {
    assert.doesNotThrow(() => readHtml(html), html.slice(0, 40));
    const result = await run(goodSite({ "/": html }));
    assert.equal(result.findings.length, 7, html.slice(0, 40));
    assert.equal(result.by["접속"].status, "ok");
    for (const key of ["제목", "큰 제목", "검색용 정보", "자주 묻는 질문"]) {
      assert.equal(result.by[key].status, "unknown", `${key}: ${html.slice(0, 40)}`);
    }
  }
  for (const value of [null, undefined, 42, {}, []]) assert.doesNotThrow(() => readHtml(value));
});

test("깨진 JSON-LD·이상한 꼴의 JSON-LD 에서도 예외 없이 끝난다", async () => {
  const deep = JSON.stringify(Array.from({ length: 60 }).reduce((inner) => ({ "@type": "Thing", child: inner }), { "@type": "Organization", name: "깊은 곳" }));
  for (const head of [
    ld("null"), ld("[]"), ld("42"), ld(`"글"`), ld(`{"@type":null}`), ld(`{"@type":{"x":1}}`), ld(`{"@type":["Organization"],"name":{"@value":null}}`),
    ld(`{"@graph":"글"}`), ld(`{"@type":"FAQPage","mainEntity":"글"}`), ld(`{"@type":"FAQPage","mainEntity":[null,1,"a",{"name":null}]}`), ld(deep),
    ld("{"), ld("</"), ld("\uFEFF"),
  ]) {
    const result = await run(goodSite({ "/": page({ head }) }));
    assert.equal(result.findings.length, 7, head.slice(0, 80));
    assert.notEqual(result.by["검색용 정보"].status, "ok", head.slice(0, 80));
  }
});

test("안에서 예외가 나도 밖으로 내지 않고 전부 확인 못 함으로 돌려준다", async () => {
  const result = await checkHomepage({
    host: HOST,
    fetchImpl: async () => new Response("User-agent: *\nAllow: /\n", { headers: { "content-type": "text/plain" } }),
    lookup: publicLookup,
    sleep: async () => {
      throw new Error("쉬다가 난 오류");
    },
  });
  assert.deepEqual(result.findings.map((item) => item.key), CHECK_KEYS);
  assert.ok(result.findings.every((item) => item.status === "unknown" && item.reason === "unreadable"));
  assert.equal(result.error, "internal");
  // error 가 붙는 모양은 이것 하나다: 값은 "internal", pages 는 빈 배열, requests 는 0, findings 는 확인 못 함 7줄
  assert.deepEqual(Object.keys(result).sort(), ["error", "findings", "pages", "requests"]);
  assert.deepEqual(result.pages, []);
  assert.equal(result.requests, 0);
  assert.deepEqual(result.findings[0], { key: "접속", status: "unknown", code: "access_unknown", where: "", count: null, reason: "unreadable" });
  const clockBroken = await checkHomepage({ host: HOST, fetchImpl: async () => new Response("", { headers: { "content-type": "text/plain" } }), lookup: publicLookup, sleep: async () => {}, now: () => { throw new Error("시계 오류"); } });
  assert.equal(clockBroken.error, "internal");
  // 예상한 실패(주소가 이상함·홈페이지가 아픔·시간 예산)는 error 를 붙이지 않는다
  for (const options of [{ host: "" }, { host: "localhost" }, { host: HOST, lookup: async () => { throw new Error("DNS"); } }, { host: HOST, fetchImpl: async () => { throw new Error("연결 실패"); }, lookup: publicLookup, sleep: async () => {} }]) {
    const expected = await checkHomepage(options);
    assert.equal("error" in expected, false);
    assert.equal(expected.findings.length, 7);
  }
  const empty = await checkHomepage();
  assert.ok(empty.findings.every((item) => item.status === "unknown" && item.reason === "not_allowed"));
  assert.deepEqual(empty.pages, []);
});

/* ───────────── HTML 읽기 ───────────── */

test("readHtml: 제목·링크·본문 글·글자 표시를 읽는다", () => {
  const doc = readHtml(
    `<!DOCTYPE html><html><head><TITLE> 예시 &amp; 상점 &#44032; </TITLE><link rel="canonical" href="/a?x=1&amp;y=2"><base href="/base/"></head>
     <body><a href='/one'>하나</a><a href=/two><img src="/b.png" alt="둘 그림"></a><a>주소 없는 것</a><a href="/three" rel="noopener nofollow">셋</a>
     <p>본문&nbsp;글 &lt;꺾쇠&gt; &copy; &#x1F600;</p><script>var hidden = "숨은 글";</script><style>.x{}</style></body></html>`,
  );
  assert.equal(doc.title, "예시 & 상점 가");
  assert.equal(doc.canonical, "/a?x=1&y=2");
  assert.equal(doc.baseHref, "/base/");
  assert.equal(doc.isDocument, true);
  assert.deepEqual(doc.links, [
    { href: "/one", text: "하나", nofollow: false },
    { href: "/two", text: "둘 그림", nofollow: false },
    { href: "/three", text: "셋", nofollow: true },
  ]);
  assert.match(doc.text, /본문 글 <꺾쇠> © 😀/);
  assert.equal(doc.text.includes("숨은 글"), false);
  assert.equal(readHtml("<p>조각</p>").isDocument, false);
  assert.equal(readHtml("<p>조각</p>").title, null);
  assert.equal(decodeEntities("&lt;&#65;&#x41;&unknown;&AMP;&Agrave;&agrave;"), "<AA&unknown;&Àà");
});
