#!/usr/bin/env node
// 시험대 화면과 승인된 목업을 같은 폭으로 나란히 찍고, 본문(.sa-page)과 창(#sa-dialog) 안의
// 글자·자리·크기·모양(계산된 스타일)을 요소 하나씩 견준다. 로컬 전용.
//   PLAYWRIGHT_DIR=<playwright 폴더> node tools/site-visibility-harness/compare.mjs [폭…] [--only=이름]
//   HARNESS_URL(기본 http://127.0.0.1:8791/) · MOCK_HTML(기본 ~/.config/momentinsight/search-ai/design/index.html)
// 목업에만 있고 1단계에 없는 것(명세 1장: 숨김/공개 표시, 내부용, 광고주에게 보이기·숨기기 줄과 체크)은
// 목업 쪽에서 지우고 견준다. 결과는 out/ 에 그림과 compare-report.json 으로 남는다.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, "out");
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_DIR || path.resolve(HERE, "../naver-shopping-rank-collector/node_modules/playwright"));
const HARNESS = process.env.HARNESS_URL || "http://127.0.0.1:8791/";
const MOCK = pathToFileURL(process.env.MOCK_HTML || path.join(os.homedir(), ".config/momentinsight/search-ai/design/index.html")).href;
const args = process.argv.slice(2);
const only = args.find((arg) => arg.startsWith("--only="))?.slice(7).split(",");
const widths = args.filter((arg) => /^\d+$/.test(arg)).map(Number);
const WIDTHS = widths.length ? widths : [1440, 390];
const HEIGHT = { 1440: 936, 1024: 900, 390: 844, 360: 780 };

// ───────── 같은 걸음을 목업과 시험대에서 똑같이 밟는다(둘의 마크업이 같다)

const openClient = (letter) => async (page) => {
  await page.click(`.sa-site-link:has-text("예시 광고주 ${letter.toUpperCase()}")`);
  await page.waitForSelector(".sa-detail-head");
};
const openView = (letter) => async (page) => {
  await openClient(letter)(page);
  await page.click('.sa-actions >> text="광고주 화면 보기"');
  await page.waitForSelector(".sa-public-head");
};
const inDialog = (text) => async (page) => {
  await page.click(`#sa-dialog >> text="${text}"`);
};
const more = (text) => async (page) => {
  await openClient("a")(page);
  await page.click("#sa-more");
  if (text) await inDialog(text)(page);
  await page.waitForSelector("#sa-dialog[open]");
};
const chain = (...steps) => async (page) => {
  for (const step of steps) await step(page);
};
// 직접 확인 기록은 기본으로 접혀 있다. 안의 단추를 누르려면 먼저 펼친다.
const openRecord = (page) => page.click("#sa-logs .sa-record > summary");
const record = (page) => page.click('#sa-logs >> text="기록하기"');

const SCENES = [
  { name: "list", steps: async () => {} },
  { name: "client_a", steps: openClient("a") },
  { name: "client_b", steps: openClient("b") },
  { name: "client_c", steps: openClient("c") },
  { name: "client_d", steps: openClient("d") },
  { name: "client_e", steps: openClient("e") },
  { name: "client_f", steps: openClient("f") },
  { name: "view_a", steps: openView("a"), anchor: ".sa-summary" },
  { name: "view_b", steps: openView("b"), anchor: ".sa-summary" },
  { name: "view_e", steps: openView("e"), anchor: ".sa-summary" },
  { name: "client_a_record", steps: chain(openClient("a"), openRecord) },
  { name: "client_f_record", steps: chain(openClient("f"), openRecord) },
  { name: "open_log", steps: chain(openClient("a"), openRecord, record), dialog: true },
  { name: "open_work", steps: chain(openClient("a"), (page) => page.click('#sa-works >> text="작업 추가"')), dialog: true },
  { name: "open_work_edit", steps: chain(openClient("a"), (page) => page.click("#sa-works .sa-work-edit >> nth=0")), dialog: true },
  { name: "open_questions", steps: chain(openClient("a"), openRecord, record, inDialog("질문 고치기")), dialog: true },
  { name: "open_edit_log", steps: chain(openClient("a"), openRecord, (page) => page.click("#sa-logs .sa-answer summary >> nth=0"), (page) => page.click("#sa-logs .sa-marks >> nth=0")), dialog: true },
  { name: "open_more", steps: more(""), dialog: true, floating: true },
  { name: "open_stop", steps: more("연결 끊기"), dialog: true },
  { name: "open_erase", steps: more("기록 지우기"), dialog: true },
  { name: "open_help", steps: more("사용 방법"), dialog: true },
  { name: "open_state", steps: more("연결 상태"), dialog: true },
  { name: "open_state_e", steps: chain(openClient("e"), (page) => page.click("#sa-more"), inDialog("연결 상태")), dialog: true },
  { name: "open_connect", steps: chain(openClient("d"), (page) => page.click('.sa-wait >> text="연결 방법"')), dialog: true },
  { name: "open_add", steps: (page) => page.click('.sa-list-head >> text="홈페이지 추가"'), dialog: true },
  {
    name: "client_d_mismatch",
    mock: (page) => page.evaluate(() => { location.hash = "/client/d?state=mismatch"; }),
    steps: chain(openClient("d"), (page) => page.click('.sa-actions >> text="연결 확인"'), (page) => page.waitForSelector("#sa-status:not([hidden])"),
      (page) => page.click('.sa-actions >> text="연결 확인"'), (page) => page.waitForSelector(".sa-compare-address")),
  },
  { name: "client_a_clicks", steps: chain(openClient("a"), (page) => page.click(".sa-figure >> nth=1")) },
  { name: "client_a_ai", steps: chain(openClient("a"), (page) => page.click(".sa-overview .sa-figure >> nth=0")) },
  { name: "client_a_ai_clicks", steps: chain(openClient("a"), (page) => page.click(".sa-overview .sa-figure >> nth=1")) },
  { name: "client_a_ai_day", steps: chain(openClient("a"), (page) => page.click(".sa-overview .sa-figure >> nth=0"), (page) => page.click(".sa-day >> nth=15", { position: { x: 2, y: 50 } })) },
  { name: "client_a_more_rows", steps: chain(openClient("a"), (page) => page.click('.sa-popular >> text="더 보기"')) },
  { name: "client_a_flag", steps: chain(openClient("a"), (page) => page.click(".sa-day.sa-workday >> nth=0", { position: { x: 3, y: 60 } })) },
  { name: "view_a_flag", steps: chain(openView("a"), (page) => page.click(".sa-day.sa-workday >> nth=0", { position: { x: 3, y: 60 } })), anchor: ".sa-summary" },
  { name: "view_a_open", steps: chain(openView("a"), async (page) => { for (const fold of await page.$$(".sa-extras > .sa-fold > summary")) await fold.click(); }), anchor: ".sa-summary" },
  { name: "list_pending", steps: (page) => page.click(".sa-tabs .sa-tab >> nth=1") },
  {
    name: "list_empty",
    mock: (page) => page.evaluate(() => { location.hash = "/list-empty"; }),
    prepare: (page) => page.route("**/api/site-visibility", async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...(await response.json()), sites: [] } });
    }),
    steps: (page) => page.waitForSelector(".sa-empty"),
    ready: ".sa-page",
  },
  { name: "client_a_hover", steps: chain(openClient("a"), (page) => page.hover(".sa-day >> nth=9", { position: { x: 2, y: 50 } })), keepMouse: true },
  { name: "client_a_folds", steps: chain(openClient("a"), openRecord, async (page) => { for (const fold of await page.$$("#sa-checks summary, #sa-logs .sa-answer > summary")) await fold.click(); }, (page) => page.click('#sa-works >> text="더 보기"').catch(() => {})) },
  { name: "toast", steps: chain(openClient("a"), (page) => page.click("#sa-works .sa-work-link >> nth=0"), (page) => page.waitForSelector("#sa-status:not([hidden])")), root: "#sa-status", viewport: true },
  { name: "discard", steps: chain(openClient("a"), openRecord, record, (page) => page.click("#sa-dialog .sa-answer-edit >> nth=0 >> .sa-outcomes label >> nth=2"),
    (page) => page.keyboard.press("Escape"), (page) => page.waitForSelector("#sa-discard[open]")), root: "#sa-discard", viewport: true },
  { name: "log_filled", steps: chain(openClient("a"), openRecord, record, (page) => page.click("#sa-dialog .sa-answer-edit >> nth=0 >> .sa-outcomes label >> nth=2"),
    (page) => page.click("#sa-dialog .sa-answer-edit >> nth=0 >> .sa-check"), (page) => page.click("#sa-dialog .sa-answer-edit >> nth=2 >> .sa-outcomes label >> nth=1")), dialog: true },
  { name: "work_bad_url", steps: chain(openClient("a"), (page) => page.click('#sa-works >> text="작업 추가"'), (page) => page.fill('#sa-dialog [placeholder="작업 내용"]', "주소 시험"),
    (page) => page.fill('#sa-dialog [placeholder="example.co.kr/care"]', "naver.com/other"), (page) => page.click('#sa-dialog .sa-footer >> text="저장"')), dialog: true },
  { name: "add_confirm", steps: chain((page) => page.click('.sa-list-head >> text="홈페이지 추가"'), (page) => page.selectOption("#sa-dialog select.mi-input", { label: "예시 광고주 A" }),
    (page) => page.fill('#sa-dialog [placeholder="example.co.kr"]', "example-new.co.kr"), (page) => page.check("#sa-dialog .sa-consent .sa-check input"),
    (page) => page.click('#sa-dialog .sa-footer >> text="추가"')), dialog: true },
  { name: "add_bad_address", steps: chain((page) => page.click('.sa-list-head >> text="홈페이지 추가"'), (page) => page.selectOption("#sa-dialog select.mi-input", { label: "예시 광고주 A" }),
    (page) => page.fill('#sa-dialog [placeholder="example.co.kr"]', "blog.naver.com/x"), (page) => page.check("#sa-dialog .sa-consent .sa-check input"),
    (page) => page.click('#sa-dialog .sa-footer >> text="추가"')), dialog: true },
  { name: "open_more_d", steps: chain(openClient("d"), (page) => page.click("#sa-more")), dialog: true, floating: true },
  { name: "open_address", steps: chain(openClient("d"), (page) => page.click("#sa-more"), inDialog("주소 고치기")), dialog: true },
].filter((scene) => !only || only.includes(scene.name));

// 1단계에 없는 것을 목업 쪽에서 지운다(명세 1장). PUBLIC=1 이면 2단계처럼(stage.publicEnabled=true) 그대로 두고 견준다.
// 애널리틱스 연결도 아직 없다(10판 1차). 목업의 'AI 에서 온 방문'(숫자·들어온 글·연결 방법)과 연결 상태 창의 애널리틱스 줄은
// 운영 화면의 '준비 중' 한 줄 꼴로 바꿔 놓고 견준다. 연결을 만들면 이 묶음을 지운다.
const PUBLIC = Boolean(process.env.PUBLIC);
const STAGE_ONE = (keepPublic) => {
  for (const card of document.querySelectorAll(".sa-page .sa-visits")) {
    const line = document.createElement("div");
    line.className = "sa-connect-visits";
    const name = document.createElement("h2");
    name.className = "sa-title";
    name.textContent = "AI 에서 온 방문";
    const soon = document.createElement("span");
    soon.textContent = "준비 중";
    line.append(name, soon);
    card.replaceChildren(line);
  }
  for (const line of document.querySelectorAll("#sa-dialog .sa-dialog-site")) {
    if (line.firstElementChild?.textContent === "애널리틱스") line.remove();
  }
  for (const text of document.querySelectorAll("#sa-dialog .sa-help p")) {
    if (text.textContent === "AI 서비스의 답변에서 링크를 눌러 홈페이지로 들어온 횟수") text.textContent += " · 준비 중";
  }
  // 홈페이지 추가 창: 광고주 고르기 맨 위에 '우리 홈페이지'가 있다.
  const owner = document.querySelector("#sa-dialog select.mi-input");
  if (owner && owner.options[0]?.textContent === "광고주 선택") owner.options[0].after(new Option("우리 홈페이지", "@ours"));
  if (keepPublic) return;
  document.querySelectorAll(".sa-visibility, .sa-internal, #sa-dialog .sa-menu-item:has(.sa-now)").forEach((node) => node.remove());
  for (const label of document.querySelectorAll("#sa-dialog .sa-check")) {
    if (/광고주에게 보이기|광고주 화면도 숨기기/.test(label.textContent)) label.remove();
  }
  for (const text of document.querySelectorAll("#sa-dialog .sa-help p")) {
    text.textContent = text.textContent.replace("광고주에게 보이기를 체크한 작업만 공유합니다. ", "");
  }
};
// 2단계 흉내: 서버 응답의 stage.publicEnabled 만 true 로 바꿔 준다.
const asPublic = (page) => page.route("**/api/site-visibility", async (route) => {
  if (route.request().method() !== "GET") return route.continue();
  const response = await route.fetch();
  return route.fulfill({ response, json: { ...(await response.json()), stage: { publicEnabled: true } } });
});

// 보이는 요소를 차례대로: 꼬리표·클래스·바로 든 글자·자리(기준점에서)·모양.
const SNAPSHOT = ({ rootSelector, anchorSelector }) => {
  const PROPS = ["display", "position", "fontFamily", "fontSize", "fontWeight", "lineHeight", "letterSpacing", "fontVariantNumeric", "color", "backgroundColor",
    "backgroundImage", "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth", "borderTopStyle", "borderTopColor", "borderBottomColor",
    "borderLeftColor", "borderTopLeftRadius", "borderBottomRightRadius", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "marginTop",
    "marginRight", "marginBottom", "marginLeft", "textAlign", "textDecorationLine", "textDecorationStyle", "whiteSpace", "wordBreak", "overflowWrap",
    "opacity", "boxShadow", "cursor", "visibility", "transform", "fill", "stroke", "strokeWidth", "verticalAlign", "listStyleType"];
  const PSEUDO = ["content", "display", "width", "height", "backgroundColor", "backgroundImage", "borderTopWidth", "borderLeftWidth", "borderTopColor", "borderRadius", "position", "transform"];
  const root = document.querySelector(rootSelector);
  if (!root) return null;
  const origin = (anchorSelector && root.querySelector(anchorSelector) || root).getBoundingClientRect();
  const round = (value) => Math.round(value * 100) / 100;
  const rows = [];
  const visit = (node, depth) => {
    // 그려지지 않는 것(defs)과 1단계에만 있는 미리보기 윗줄은 견주지 않는다.
    if (node.tagName === "defs" || node.classList.contains("sa-preview-bar")) return;
    const style = getComputedStyle(node);
    if (style.display === "none") return;
    const rect = node.getBoundingClientRect();
    const own = [...node.childNodes].filter((child) => child.nodeType === 3).map((child) => child.textContent.replace(/\s+/g, " ").trim()).filter(Boolean).join(" ");
    const look = {};
    for (const prop of PROPS) look[prop] = style[prop];
    for (const which of ["::before", "::after"]) {
      const pseudo = getComputedStyle(node, which);
      if (pseudo.content === "none" || pseudo.content === "normal") continue;
      for (const prop of PSEUDO) look[which + prop] = pseudo[prop];
    }
    const extra = node.tagName === "INPUT" ? `${node.type}:${node.value}:${node.checked}:${node.disabled}` : node.tagName === "BUTTON" ? `disabled:${node.disabled}` :
      node.tagName === "path" ? node.getAttribute("d") : "";
    rows.push({
      depth,
      tag: node.tagName.toLowerCase(),
      cls: depth ? [...node.classList].sort().join(".") : "",
      text: own,
      aria: [node.getAttribute("aria-label") || "", node.getAttribute("aria-pressed") || "", node.getAttribute("aria-expanded") || "", node.title || "", extra].join("|"),
      // display:contents · 접힌 option · 줄바꿈 자리(wbr)는 상자가 없다(자리는 화면 왼쪽 위 0,0 으로 나온다).
      box: style.display === "contents" || node.tagName === "OPTION" || node.tagName === "WBR" ? [0, 0, 0, 0] : [round(rect.left - origin.left), round(rect.top - origin.top), round(rect.width), round(rect.height)],
      look,
    });
    for (const child of node.children) visit(child, depth + 1);
  };
  visit(root, 0);
  // 쿼크 모드에서는 body 가 굴러가는 요소다.
  const scroller = document.scrollingElement || document.documentElement;
  const page = { scrollWidth: scroller.scrollWidth, clientWidth: scroller.clientWidth, mode: document.compatMode };
  return { rows, page, rect: (({ left, top, width, height }) => [round(left), round(top), round(width), round(height)])(root.getBoundingClientRect()) };
};

function diff(mock, real, scene) {
  const out = [];
  const size = Math.max(mock.rows.length, real.rows.length);
  if (mock.rows.length !== real.rows.length) out.push(`요소 수가 다름: 목업 ${mock.rows.length} · 시험대 ${real.rows.length}`);
  for (let index = 0; index < size && out.length < 40; index += 1) {
    const a = mock.rows[index], b = real.rows[index];
    const where = `#${index} ${a ? `${a.tag}.${a.cls}` : "-"} "${(a?.text || b?.text || "").slice(0, 24)}"`;
    if (!a || !b) { out.push(`${where} 한쪽에만 있음`); break; }
    if (a.tag !== b.tag && index) { out.push(`${where} 꼬리표 ${a.tag} ≠ ${b.tag}`); break; }
    if (a.cls !== b.cls) { out.push(`${where} 클래스 ${a.cls} ≠ ${b.cls}`); break; }
    if (a.text !== b.text) out.push(`${where} 글자 "${a.text}" ≠ "${b.text}"`);
    if (a.aria !== b.aria && index) out.push(`${where} 속성 ${a.aria} ≠ ${b.aria}`);
    const moved = a.box.map((value, k) => Math.abs(value - b.box[k]));
    // 떠 있는 차림(더보기)은 단추 옆에 놓여 목업의 위쪽 띠만큼 자리가 다르다. 크기와 안쪽만 본다.
    if (Math.max(...moved) > 0.3 && !((scene.floating || scene.anchor) && index === 0)) out.push(`${where} 자리·크기 [${a.box}] ≠ [${b.box}]`);
    for (const [prop, value] of Object.entries(a.look)) {
      if (index === 0 && prop === "display") continue;
      if (b.look[prop] !== value) out.push(`${where} ${prop}: ${value} ≠ ${b.look[prop]}`);
    }
  }
  return out;
}

await fs.mkdir(OUT, { recursive: true });
const report = [];
let failed = 0;
for (const width of WIDTHS) {
  let browser = null;
  let context = null;
  // 브라우저가 죽으면(메모리가 모자랄 때) 다시 띄워 그 화면을 한 번 더 잰다.
  const fresh = async () => {
    await browser?.close().catch(() => {});
    browser = await chromium.launch();
    context = await browser.newContext({ viewport: { width, height: HEIGHT[width] || 900 }, deviceScaleFactor: 1, locale: "ko-KR", timezoneId: "Asia/Seoul" });
  };
  await fresh();
  for (const scene of SCENES) {
    let entry;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      entry = await measure(context, scene, width).catch((error) => ({ scene: scene.name, width, diffs: [`걸음 실패: ${String(error?.message || error).split("\n")[0]}`] }));
      if (!entry.diffs.some((line) => /has been closed|Target closed|crashed/.test(line))) break;
      await fresh();
    }
    if (entry.diffs.length) failed += 1;
    report.push(entry);
    console.log(`${entry.diffs.length ? "다름" : "같음"}  ${scene.name}-${width}  요소 ${entry.elements ?? "-"}${entry.diffs.length ? `\n    ${entry.diffs.slice(0, 12).join("\n    ")}` : ""}`);
  }
  await browser.close().catch(() => {});
}
await fs.writeFile(path.join(OUT, "compare-report.json"), JSON.stringify(report, null, 1));
console.log(`\n견준 화면 ${report.length}개 · 다른 화면 ${failed}개 · 견준 요소 ${report.reduce((sum, entry) => sum + (entry.elements || 0), 0)}개`);
process.exitCode = failed ? 1 : 0;

async function measure(context, scene, width) {
  const mockPage = await context.newPage();
  const realPage = await context.newPage();
  const entry = { scene: scene.name, width, diffs: [] };
  realPage.on("pageerror", (error) => entry.diffs.push(`시험대 오류: ${error.message}`));
  try {
    await fetch(new URL("/__reset", HARNESS), { method: "POST" });
    await mockPage.goto(`${MOCK}#/list`);
    await mockPage.waitForSelector(".sa-list");
    if (scene.prepare) await scene.prepare(realPage);
    else if (PUBLIC) await asPublic(realPage);
    await realPage.goto(HARNESS);
    await realPage.waitForSelector(scene.ready || ".sa-list");
    // 실제 관리자 화면(admin.html)은 body 여백 8px 가 있어 본문이 목업보다 16px 좁다(1176px 보다 좁은 창에서).
    // 이 화면의 것이 아니라 관리자 틀의 것이므로, 같은 본문 폭에서 견주려고 시험대 쪽 여백을 0 으로 두고 잰다.
    if (!process.env.KEEP_BODY_MARGIN) await realPage.addStyleTag({ content: "body{margin:0}" });
    await (scene.mock || scene.steps)(mockPage);
    await scene.steps(realPage);
    if (scene.dialog) await Promise.all([mockPage.waitForSelector("#sa-dialog[open]"), realPage.waitForSelector("#sa-dialog[open]")]);
    await mockPage.evaluate(STAGE_ONE, PUBLIC);
    for (const page of [mockPage, realPage]) {
      if (!scene.keepMouse) await page.mouse.move(0, 0);
      // 초점 테두리 같은 짧은 전환이 끝난 뒤에 잰다.
      await page.waitForTimeout(350);
    }
    const params = { rootSelector: scene.root || (scene.dialog ? "#sa-dialog" : ".sa-page"), anchorSelector: scene.anchor || "" };
    const [mock, real] = [await mockPage.evaluate(SNAPSHOT, params), await realPage.evaluate(SNAPSHOT, params)];
    entry.elements = real.rows.length;
    entry.diffs.push(...diff(mock, real, scene));
    if (real.page.scrollWidth > real.page.clientWidth) entry.diffs.push(`가로 넘침 ${real.page.scrollWidth - real.page.clientWidth}px`);
    const fullPage = !scene.dialog && !scene.viewport;
    await mockPage.screenshot({ path: path.join(OUT, `${scene.name}-${width}-mock.png`), fullPage });
    await realPage.screenshot({ path: path.join(OUT, `${scene.name}-${width}-real.png`), fullPage });
  } finally {
    await mockPage.close().catch(() => {});
    await realPage.close().catch(() => {});
  }
  return entry;
}
