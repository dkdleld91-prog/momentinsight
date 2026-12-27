#!/usr/bin/env node
// 검색·AI 노출 화면 시험대(로컬 전용). 배포 묶음(dist)에는 들어가지 않는다.
//   node tools/site-visibility-harness/server.mjs            → http://127.0.0.1:8791
//   node tools/site-visibility-harness/server.mjs --fake     → 임시 가짜 응답(목업 예시 자료 그대로)
// '/' 는 실제 src/pages/admin.html 의 머리(<link> 들과 <style>)를 그대로 읽어 넣은 최소 관리자 틀이다.
// '/api/site-visibility' 는 진짜 핸들러를 총관리자 머리글을 붙여 부른다. 저장소는 메모리, 오늘은 2026-12-23 고정.
// 바깥으로 나가는 요청은 없다(구글·홈페이지 점검은 여기서 만든 가짜가 답한다).
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const HOST = "127.0.0.1";
const PORT = Number(process.env.PORT || 8791);
const FAKE = process.argv.includes("--fake");
const load = (file) => import(pathToFileURL(path.join(ROOT, file)).href);

const TYPES = { ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml" };

// 통합 담당이 admin.html 에 넣을 것과 같은 모양: CSS 는 다른 모듈 CSS 와 같은 자리(<style> 앞), 화면 자리는 구역 안 div 하나.
async function pageHtml() {
  const admin = await fs.readFile(path.join(ROOT, "src/pages/admin.html"), "utf8");
  const end = admin.indexOf("</style>");
  if (end < 0) throw new Error("admin.html 에서 <style> 을 찾지 못했습니다.");
  let head = admin.slice(0, end + "</style>".length).replace('class="mi-admin-wrap is-locked"', 'class="mi-admin-wrap is-authed"');
  if (!head.includes("/mi-site-visibility.css")) {
    head = head.replace('<section id="mi-admin"', '<link rel="stylesheet" href="/mi-site-visibility.css" />\n<section id="mi-admin"');
  }
  return `${head}
  <div class="mi-app">
    <aside class="mi-side" data-mi-shell="premium-sidebar" aria-label="시험대 메뉴">
      <a class="mi-brand" href="#mi-admin-site-visibility"><span class="mi-mark">MI</span><span>운영팀 콘솔</span></a>
      <nav class="mi-nav">
        <div class="mi-nav-group">
          <p class="mi-nav-title">시험대</p>
          <a href="#mi-admin-home" data-mi-admin-screen="home">다른 메뉴</a>
          <a class="is-active" aria-current="page" href="#mi-admin-site-visibility" data-mi-admin-screen="site-visibility">검색·AI 노출</a>
        </div>
      </nav>
    </aside>
    <main class="mi-main">
      <div class="mi-wrap">
        <div class="mi-mode-strip" aria-label="현재 관리자 권한">
          <div><strong>총관리자 모드</strong><span>계정·권한과 무제한 순위 추적을 관리합니다.</span></div>
          <b class="mi-mode-pill">Owner</b>
        </div>
        <section class="mi-view" data-mi-admin-view="home" id="mi-admin-home" aria-label="다른 메뉴"><p>다른 메뉴 자리</p></section>
        <section class="mi-view is-active" data-mi-admin-view="site-visibility" id="mi-admin-site-visibility" aria-label="검색·AI 노출 화면">
          <div data-site-visibility-root></div>
        </section>
      </div>
    </main>
  </div>
  <div class="mi-kakao-floating" aria-hidden="true"><i class="mi-kakao-icon"></i><span><b>채널 문의</b>카카오톡 상담</span></div>
</section>
<script src="/mi-site-visibility.js"></script>
<script src="/harness-page.js"></script>
`;
}

// 관리자 화면이 하는 일만 흉내 낸다: 메뉴를 누르면 구역을 바꾸고 주소의 # 을 바꾼다. 이 화면이 뜨면 mount → show.
const PAGE_SCRIPT = `(function () {
  "use strict";
  var root = document.getElementById("mi-admin");
  var calls = [];
  function miFetch(url, options) {
    options = options || {};
    var timeoutMs = Number(options.timeoutMs || 20000);
    var init = Object.assign({}, options);
    delete init.timeoutMs;
    init.credentials = "same-origin";
    var headers = new Headers(init.headers || {});
    if (["GET", "HEAD", "OPTIONS"].indexOf(String(init.method || "GET").toUpperCase()) === -1) headers.set("x-mi-csrf", "harness");
    init.headers = headers;
    var controller = new AbortController();
    init.signal = controller.signal;
    var timer = window.setTimeout(function () { controller.abort(); }, timeoutMs);
    calls.push({ url: url, method: init.method || "GET", timeoutMs: timeoutMs, body: init.body ? JSON.parse(init.body) : null });
    return window.fetch(url, init).catch(function (error) {
      if (error && error.name === "AbortError") throw new Error("API 요청 시간이 초과되었습니다.");
      throw error;
    }).finally(function () { window.clearTimeout(timer); });
  }
  var controller = null;
  function mountSiteVisibility() {
    var host = root.querySelector("[data-site-visibility-root]");
    if (!host || !window.MomentSiteVisibility) return;
    if (!controller) controller = window.MomentSiteVisibility.mount(host, { fetch: miFetch });
    controller.show();
  }
  function setScreen(name, shouldPushHash) {
    var target = name || "site-visibility";
    root.querySelectorAll("[data-mi-admin-view]").forEach(function (view) {
      view.classList.toggle("is-active", view.getAttribute("data-mi-admin-view") === target);
    });
    root.querySelectorAll("[data-mi-admin-screen]").forEach(function (link) {
      var active = link.getAttribute("data-mi-admin-screen") === target;
      link.classList.toggle("is-active", active);
      if (active) link.setAttribute("aria-current", "page"); else link.removeAttribute("aria-current");
    });
    if (target === "site-visibility") mountSiteVisibility();
    if (shouldPushHash) {
      var nextHash = "#mi-admin-" + target;
      if (window.location.hash !== nextHash) window.location.hash = nextHash;
      window.requestAnimationFrame(function () { window.scrollTo({ top: 0, left: 0, behavior: "auto" }); });
    }
  }
  root.addEventListener("click", function (event) {
    var link = event.target.closest("[data-mi-admin-screen]");
    if (!link || !root.contains(link)) return;
    event.preventDefault();
    setScreen(link.getAttribute("data-mi-admin-screen"), true);
  });
  window.addEventListener("hashchange", function () {
    var next = (window.location.hash || "").replace("#mi-admin-", "");
    if (next) setScreen(next, false);
  });
  window.__harness = {
    calls: calls,
    destroy: function () { if (controller) controller.destroy(); controller = null; },
    mount: mountSiteVisibility
  };
  if (!window.location.hash) window.history.replaceState(window.history.state, "", "#mi-admin-site-visibility");
  setScreen((window.location.hash || "").replace("#mi-admin-", ""), false);
})();
`;

// ───────── /api/site-visibility

async function realApi() {
  const [{ handleSiteVisibilityRequest }, { createMemoryStore }, sample, { SearchConsoleError }, { unknownCode }, { CHECK_KEYS }, { PRIMARY_AGENCY_CODE }] = await Promise.all([
    load("src/server/handlers/site-visibility.mjs"),
    load("src/server/site-visibility/store.mjs"),
    load("src/server/site-visibility/sample.mjs"),
    load("src/server/site-visibility/google.mjs"),
    load("src/server/site-visibility/check-catalog.mjs"),
    load("src/server/site-visibility/summary.mjs"),
    load("src/server/owner-identity.mjs"),
  ]);
  const seed = sample.sampleSeed();
  // 챗GPT·제미나이 매일 묻기 예시(지어낸 값). 숫자는 진짜 핸들러가 이 줄들을 세어 만든다.
  const { aiSampleSeed } = await import("./ai-sample.mjs");
  Object.assign(seed, aiSampleSeed({
    today: sample.SAMPLE_TODAY,
    sites: "abcdef".split("").map((letter) => {
      const id = sample.samplePropertyId(letter);
      const row = seed.properties.find((item) => item.id === id);
      return {
        letter, id, host: row.site_host, name: seed.clients.find((item) => item.id === row.client_id)?.name ?? "",
        questions: seed.questions.filter((item) => item.property_id === id).sort((a, b) => a.position - b.position).map((item) => item.question),
      };
    }),
  }));
  const store = createMemoryStore(seed);
  const hostOf = (site) => String(site).replace(/^https?:\/\//u, "").split(/[/?#]/u, 1)[0].toLowerCase();
  const sampleHosts = new Set(seed.properties.map((row) => hostOf(row.site_host)));
  const donor = sample.samplePropertyId("f");
  const entry = (site, kind) => ({ site, kind, host: kind === "domain" ? site.replace(/^sc-domain:/u, "") : new URL(site).hostname, permission: "siteRestrictedUser" });
  const owner = async (site) => (await store.listProperties()).find((row) => row.google_site === site);
  // 구글 흉내(바깥 요청 없음).
  //  · 이미 연결된 곳은 그 속성 그대로.
  //  · 권한 필요인 곳은 처음 누르면 권한 없음, 다음부터: 예시 광고주 D 는 연결됨, 새로 추가한 곳은 www 로 등록된 것(주소 다름)으로 답한다.
  //  · 숫자는 저장된 예시 숫자를 그대로 준다(새로 연결된 곳은 예시 F 의 숫자). 예시 E 처럼 '구글 응답 없음'인 곳은 답하지 않는다.
  const searchConsole = {
    configured: true,
    async listSites() {
      const entries = [];
      for (const row of await store.listProperties()) {
        const host = hostOf(row.site_host);
        if (row.google_site) entries.push(entry(row.google_site, row.google_kind));
        else if (!row.connect_tried) continue;
        else if (sampleHosts.has(host)) entries.push(entry(`sc-domain:${host}`, "domain"));
        else entries.push(entry(`https://www.${host.replace(/^www\./u, "")}/`, "prefix"));
      }
      return entries;
    },
    async queryDaily({ site, start, end, scope }) {
      const property = await owner(site);
      if (property?.error_code === "google_no_response") throw new SearchConsoleError("timeout");
      const own = seed.daily.filter((row) => row.property_id === property?.id);
      const rows = (own.length ? own : seed.daily.filter((row) => row.property_id === donor))
        .filter((row) => row.scope === scope && row.day >= start && row.day <= end)
        .map((row) => ({ day: row.day, impressions: row.impressions, clicks: row.clicks, position: scope === "ai" ? null : row.position }));
      return { rows, finalThrough: "2026-12-20" };
    },
    async queryItems({ site, kind }) {
      const property = await owner(site);
      const own = seed.items.filter((row) => row.property_id === property?.id);
      return (own.length ? own : seed.items.filter((row) => row.property_id === donor))
        .filter((row) => row.kind === kind)
        .sort((a, b) => a.rank - b.rank)
        .map((row) => ({ name: row.name, impressions: row.impressions, clicks: row.clicks, position: kind === "ai_page" ? null : row.position }));
    },
  };
  // 홈페이지 점검 흉내: 지금 저장된 결과와 같은 7줄을 돌려준다(달라진 항목 없음). 점검한 적 없는 곳은 모두 '확인 못 함'.
  const checkHomepage = async ({ host }) => {
    const property = (await store.listProperties()).find((row) => hostOf(row.site_host) === host);
    const stored = property ? (await store.loadSiteRows([property.id]))[property.id]?.checks ?? [] : [];
    const findings = CHECK_KEYS.map((key) => {
      const row = stored.find((item) => item.item_key === key);
      return row ? { key, status: row.status, code: row.code, where: row.where_label, count: row.count } : { key, status: "unknown", code: unknownCode(key), where: "" };
    });
    return { pages: 1, findings };
  };
  // 수집 업체 값이 들어 있는 것으로 본다(바깥 요청은 없다 — 켜고 끄는 것만 저장된다). 충전 주소는 예시다.
  const deps = { store, searchConsole, checkHomepage, nowMs: sample.SAMPLE_NOW_MS, aiReady: () => true, aiTopup: "https://example.com/billing" };
  return async function handle(method, body, url) {
    // 시험대 전용: 충전 금액 상태를 바꿔 본다({ action: "demo-balance", state: "ok" | "low" | "out" }). 실제 서버에는 없는 동작이다.
    if (method === "POST" && body?.action === "demo-balance") {
      const state = ["low", "out"].includes(body.state) ? body.state : "ok";
      await store.saveAiAccount({ state, out_since: state === "out" ? "2026-12-22" : null });
      return { status: 200, text: JSON.stringify({ ok: true }) };
    }
    const request = new Request(url, {
      method,
      headers: {
        "content-type": "application/json",
        origin: `http://${HOST}:${PORT}`,
        "x-mi-session-role": "owner",
        "x-mi-owner-agency-code": PRIMARY_AGENCY_CODE,
      },
      body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
    });
    const response = await handleSiteVisibilityRequest(request, {}, deps);
    return { status: response.status, text: await response.text() };
  };
}

async function fakeApi() {
  const [{ createFakeApi }, sample] = await Promise.all([import("./fake-api.mjs"), load("src/server/site-visibility/sample.mjs")]);
  const handle = createFakeApi({ sample: sample.sampleExpected(), today: sample.SAMPLE_TODAY });
  return async (method, body) => {
    const { status, payload } = await handle(method, body);
    return { status, text: JSON.stringify(payload) };
  };
}

// 예시 자료를 처음 상태로 되돌린다(시험 스크립트가 화면마다 부른다: POST /__reset).
let api, mode;
async function reset() {
  try {
    if (FAKE) throw new Error("--fake");
    api = await realApi();
    mode = "진짜 핸들러(src/server/handlers/site-visibility.mjs) + 메모리 저장소 + 예시 자료";
  } catch (error) {
    api = await fakeApi();
    mode = `임시 가짜 응답(${FAKE ? "--fake" : `진짜 핸들러를 읽지 못함: ${error?.code || error?.message || error}`})`;
  }
}
await reset();

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > 256 * 1024) reject(new Error("too large"));
      else chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

const server = http.createServer(async (req, res) => {
  const send = (status, type, body) => {
    res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
    res.end(body);
  };
  try {
    const url = new URL(req.url, `http://${HOST}:${PORT}`);
    if (url.pathname === "/api/site-visibility") {
      let body = null;
      if (req.method !== "GET") {
        try { body = JSON.parse((await readBody(req)) || "null"); } catch { body = null; }
      }
      const answer = await api(req.method, body, url.href);
      return send(answer.status, "application/json; charset=utf-8", answer.text);
    }
    if (url.pathname === "/__reset" && req.method === "POST") {
      await reset();
      return send(200, "application/json; charset=utf-8", JSON.stringify({ ok: true, mode }));
    }
    if (req.method !== "GET") return send(405, "text/plain; charset=utf-8", "GET only");
    // 실제 admin.html 은 doctype 이 없다(쿼크 모드). ?standards=1 은 표준 모드에서도 같게 보이는지 볼 때만 쓴다.
    if (url.pathname === "/") return send(200, "text/html; charset=utf-8", (url.searchParams.has("standards") ? "<!doctype html>\n" : "") + await pageHtml());
    if (url.pathname === "/harness-page.js") return send(200, TYPES[".js"], PAGE_SCRIPT);
    // public 바로 아래의 CSS·JS·SVG 만 준다(admin.html 이 부르는 것들).
    const name = path.basename(url.pathname);
    const type = TYPES[path.extname(name)];
    if (type && `/${name}` === url.pathname) {
      const file = await fs.readFile(path.join(ROOT, "public", name)).catch(() => null);
      if (file) return send(200, type, file);
    }
    return send(404, "text/plain; charset=utf-8", "not found");
  } catch (error) {
    console.error(error);
    return send(500, "application/json; charset=utf-8", JSON.stringify({ ok: false, error: "SERVER_ERROR" }));
  }
});

server.listen(PORT, HOST, () => {
  console.log(`검색·AI 노출 화면 시험대: http://${HOST}:${PORT}/`);
  console.log(`응답: ${mode}`);
});
