#!/usr/bin/env node
// 시험대 화면을 실제로 눌러 본다(로컬 전용). 시험마다 예시 자료를 처음 상태로 되돌린다.
//   PLAYWRIGHT_DIR=<playwright 폴더> node tools/site-visibility-harness/actions.mjs [--only=이름조각]
//   HARNESS_URL(기본 http://127.0.0.1:8791/) — 진짜 핸들러로 띄운 시험대를 쓴다.
import fs from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, "out");
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_DIR || path.resolve(HERE, "../naver-shopping-rank-collector/node_modules/playwright"));
const HARNESS = process.env.HARNESS_URL || "http://127.0.0.1:8791/";
const only = process.argv.find((arg) => arg.startsWith("--only="))?.slice(7);
const HASH = "#mi-admin-site-visibility";

const browser = await chromium.launch();
const results = [];
const tests = [];
const test = (name, run, options = {}) => tests.push({ name, run, ...options });

async function open(width = 1440, height = 936) {
  await fetch(new URL("/__reset", HARNESS), { method: "POST" });
  const context = await browser.newContext({ viewport: { width, height }, locale: "ko-KR", timezoneId: "Asia/Seoul" });
  const page = await context.newPage();
  page.errors = [];
  page.on("pageerror", (error) => page.errors.push(error.message));
  await page.goto(HARNESS);
  await page.waitForSelector(".sa-list");
  return page;
}
const client = async (page, letter) => {
  await page.click(`.sa-site-link:has-text("예시 광고주 ${letter.toUpperCase()}")`);
  await page.waitForSelector(".sa-detail-head");
};
// 알림이 그 글로 바뀔 때까지 기다린다(앞 알림이 남아 있을 수 있다).
const said = async (page, expected) => {
  const read = () => page.evaluate(() => { const node = document.querySelector("#sa-status"); return node && !node.hidden ? node.textContent : ""; });
  const matches = (text) => (expected instanceof RegExp ? expected.test(text) : text === expected);
  for (let tries = 0; tries < 60; tries += 1) {
    if (matches(await read())) return;
    await page.waitForTimeout(100);
  }
  assert.fail(`알림이 다름: "${await read()}" (바란 것: ${expected})`);
};
const posts = (page) => page.evaluate(() => window.__harness.calls.filter((call) => call.method === "POST"));
const dialogOpen = (page) => page.evaluate(() => document.querySelector("#sa-dialog").open);
const discardOpen = (page) => page.evaluate(() => document.querySelector("#sa-discard").open);
// 직접 확인 기록은 기본으로 접혀 있다. 접혀 있을 때만 사람처럼 눌러 펼친다.
const openRecord = async (page) => {
  if (!(await page.evaluate(() => document.querySelector("#sa-logs .sa-record").open))) await page.click("#sa-logs .sa-record > summary");
};
const openLog = async (page) => {
  await openRecord(page);
  await page.click('#sa-logs >> text="기록하기"');
  await page.waitForSelector("#sa-dialog.sa-log[open]");
};
// 기록 창에서 n번째 질문의 선택지(0 안 물음 · 1 안 나옴 · 2 이름 나옴)
const pick = (page, row, choice) => page.click(`#sa-dialog .sa-answer-edit >> nth=${row} >> .sa-outcomes label >> nth=${choice}`);
const overflow = (page) => page.evaluate(() => {
  const scroller = document.scrollingElement || document.documentElement;
  return scroller.scrollWidth - scroller.clientWidth;
});

// ───────── 기록 창

test("기록: 1개만 묻고 저장", async () => {
  const page = await open();
  await client(page, "a");
  await openLog(page);
  await pick(page, 0, 2);
  await page.click('#sa-dialog .sa-footer >> text="저장"');
  await said(page, "12.23 챗GPT 1개를 저장했습니다.");
  assert.equal(await dialogOpen(page), false);
  const sent = (await posts(page)).at(-1).body;
  assert.equal(sent.action, "logs-save");
  assert.equal(sent.date, "2026-12-23");
  assert.deepEqual(sent.entries.map((entry) => [entry.ai, entry.name, entry.cite]), [["챗GPT", 1, 0]]);
  assert.deepEqual(sent.removed, []);
  assert.match(await page.textContent("#sa-logs .sa-answer >> nth=0"), /21번 중/);
  return page;
});

test("기록: 두 AI 저장(챗GPT 5개 + 퍼플렉시티 1개)", async () => {
  const page = await open();
  await client(page, "a");
  await openLog(page);
  await page.click('#sa-dialog >> text="5개 모두 물어봄"');
  await page.click('#sa-dialog .sa-log-tabs >> text="퍼플렉시티"');
  assert.match(await page.getAttribute("#sa-dialog .sa-log-tabs .sa-tab >> nth=0", "aria-label"), /작성 중/);
  await pick(page, 1, 2);
  await page.click('#sa-dialog .sa-footer >> text="저장" >> nth=0');
  await said(page, "12.23 챗GPT 5개, 퍼플렉시티 1개를 저장했습니다.");
  assert.equal((await posts(page)).length, 1, "두 AI 를 한 번에 보낸다");
  return page;
});

test("기록: 저장하고 다음 AI", async () => {
  const page = await open();
  await client(page, "a");
  await openLog(page);
  await pick(page, 0, 1);
  await page.click('#sa-dialog .sa-footer >> text="저장하고 다음 AI"');
  await page.waitForFunction(() => document.querySelector("#sa-dialog .sa-log-feedback").textContent.includes("저장했습니다"));
  assert.equal(await page.textContent("#sa-dialog .sa-log-feedback"), "12.23 챗GPT 1개를 저장했습니다.");
  assert.equal(await page.getAttribute('#sa-dialog .sa-log-tabs .sa-tab:has-text("제미나이")', "aria-pressed"), "true");
  assert.equal(await dialogOpen(page), true);
  return page;
});

test("기록: 빈 저장은 막힌다", async () => {
  const page = await open();
  await client(page, "a");
  await openLog(page);
  await page.click('#sa-dialog .sa-footer >> text="저장" >> nth=0');
  assert.equal(await page.textContent("#sa-dialog .sa-log-feedback"), "물어본 질문을 골라 주세요");
  assert.equal(await dialogOpen(page), true);
  assert.equal((await posts(page)).length, 0);
  return page;
});

test("기록: 적다가 Esc · X · 바깥 · 날짜 바꾸기는 버릴지 묻는다", async () => {
  const page = await open();
  await client(page, "a");
  await openLog(page);
  await pick(page, 0, 2);
  const keep = async (how) => {
    await page.waitForSelector("#sa-discard[open]", { timeout: 3000 }).catch(() => assert.fail(`${how}: 묻지 않음`));
    await page.click('#sa-discard >> text="계속 적기"');
    assert.equal(await dialogOpen(page), true, `${how}: 창이 닫힘`);
    assert.equal(await page.isChecked("#sa-dialog .sa-answer-edit >> nth=0 >> .sa-outcomes input >> nth=2"), true, `${how}: 적던 것이 사라짐`);
  };
  await page.keyboard.press("Escape");
  await keep("Esc");
  await page.click('#sa-dialog [aria-label="닫기"]');
  await keep("X");
  await page.mouse.click(8, 8);
  await keep("바깥");
  // 달력으로 고른 것처럼 값만 바꾼다(글자판을 누르지 않는다)
  await page.evaluate(() => {
    const day = document.querySelector('#sa-dialog input[type="date"]');
    day.value = "2026-12-22";
    day.dispatchEvent(new Event("input", { bubbles: true }));
    day.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await keep("날짜 바꾸기");
  assert.equal(await page.inputValue('#sa-dialog input[type="date"]'), "2026-12-23", "계속 적으면 날짜는 그대로");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#sa-discard[open]");
  await page.click('#sa-discard >> text="버리기"');
  assert.equal(await dialogOpen(page), false);
  assert.equal((await posts(page)).length, 0);
  return page;
});

test("기록: 적다가 뒤로 가기는 버릴지 묻는다", async () => {
  const page = await open();
  await client(page, "a");
  await openLog(page);
  await pick(page, 0, 2);
  await page.goBack();
  await page.waitForSelector("#sa-discard[open]");
  assert.equal(await page.isVisible(".sa-detail-head"), true, "상세에 그대로 있다");
  await page.click('#sa-discard >> text="계속 적기"');
  assert.equal(await dialogOpen(page), true);
  assert.equal(await page.evaluate(() => location.hash), HASH);
  await page.goBack();
  await page.waitForSelector("#sa-discard[open]");
  await page.click('#sa-discard >> text="버리기"');
  await page.waitForSelector(".sa-list");
  assert.equal(await dialogOpen(page), false);
  assert.equal(await page.evaluate(() => location.hash), HASH);
  return page;
});

test("기록: 날짜 직접 치기 1222 → 2026-12-22", async () => {
  const page = await open();
  await client(page, "a");
  // 날짜 칸의 칸 순서는 브라우저마다 다르다(월/일/연 또는 연.월.일). 시험용 칸에 쳐 보고 정한다.
  await page.evaluate(() => {
    const probe = Object.assign(document.createElement("input"), { type: "date", id: "probe", value: "2026-05-15" });
    document.body.append(probe);
  });
  await page.focus("#probe");
  await page.keyboard.type("11");
  const monthFirst = (await page.inputValue("#probe")) === "2026-11-15";
  await page.evaluate(() => document.querySelector("#probe").remove());
  await openLog(page);
  const typeDay = async (digits) => {
    await page.focus('#sa-dialog input[type="date"]');
    if (!monthFirst) await page.keyboard.press("ArrowRight");
    await page.keyboard.type(digits, { delay: 40 });
  };
  await typeDay("1222");
  assert.equal(await page.inputValue('#sa-dialog input[type="date"]'), "2026-12-22");
  // 12.22 에 저장된 기록이 그대로 뜬다(예시 A: 첫 질문 챗GPT = 이름 나옴 + 출처)
  assert.equal(await page.isChecked("#sa-dialog .sa-answer-edit >> nth=0 >> .sa-outcomes input >> nth=2"), true);
  // 적던 것이 있을 때는 다 치고 칸을 벗어난 뒤에 묻는다
  await pick(page, 1, 0); // 12.22 에 저장된 기록을 '안 물음'으로 바꿔 적던 것을 만든다
  await page.evaluate(() => document.activeElement.blur());
  await typeDay("1215");
  assert.equal(await discardOpen(page), false, "치는 중에는 묻지 않는다");
  assert.equal(await page.inputValue('#sa-dialog input[type="date"]'), "2026-12-15");
  await page.click("#sa-dialog-title"); // 날짜 칸을 벗어난다
  await page.waitForSelector("#sa-discard[open]");
  await page.click('#sa-discard >> text="버리기"');
  assert.equal(await page.inputValue('#sa-dialog input[type="date"]'), "2026-12-15");
  return page;
});

test("질문 고치기 → 기록 창으로 돌아온다", async () => {
  const page = await open();
  await client(page, "a");
  await openLog(page);
  await page.click('#sa-dialog >> text="질문 고치기"');
  await page.waitForSelector("#sa-dialog.sa-questions");
  await page.fill('#sa-dialog [aria-label="질문 5"]', "원목 식탁 고르는 법");
  await page.click('#sa-dialog .sa-footer >> text="저장"');
  await page.waitForSelector("#sa-dialog.sa-log");
  assert.equal(await page.textContent("#sa-dialog .sa-answer-edit >> nth=4 >> strong"), "원목 식탁 고르는 법");
  assert.equal((await posts(page)).at(-1).body.action, "questions-save");
  return page;
});

test("기록 고치기 · 지우기(표의 칸을 눌러)", async () => {
  const page = await open();
  await client(page, "a");
  await openRecord(page);
  await page.click("#sa-logs .sa-answer summary >> nth=0");
  await page.click("#sa-logs .sa-marks >> nth=0");
  await page.waitForSelector("#sa-dialog.sa-edit-log[open]");
  await page.click("#sa-dialog .sa-outcomes label >> nth=0");
  await page.click('#sa-dialog .sa-footer >> text="저장"');
  await said(page, "기록을 고쳤습니다.");
  await page.click("#sa-logs .sa-marks >> nth=0");
  await page.click('#sa-dialog .sa-footer >> text="지우기"');
  await page.click('#sa-dialog .sa-form:not([hidden]) .sa-footer >> text="지우기"');
  await said(page, "기록을 지웠습니다.");
  assert.equal((await posts(page)).at(-1).body.action, "log-delete");
  return page;
});

// ───────── 작업

test("작업: 추가 · 고치기 · 완료 · 되돌리기 · 지우기", async () => {
  const page = await open();
  await client(page, "a");
  await page.click('#sa-works >> text="작업 추가"');
  await page.fill('#sa-dialog [placeholder="작업 내용"]', "제작 안내 사진 교체");
  assert.equal(await page.isChecked('#sa-dialog .sa-check:has-text("끝낸 일") input'), true);
  assert.equal(await page.locator('#sa-dialog .sa-check:has-text("광고주에게 보이기")').count(), 0, "1단계에는 보이기 체크가 없다");
  await page.click('#sa-dialog .sa-footer >> text="저장"');
  await said(page, "작업을 추가했습니다. 숫자가 나오면 그래프에 표시됩니다");
  assert.equal((await posts(page)).at(-1).body.work.pub, true);
  assert.match(await page.textContent("#sa-works .sa-work-group:last-child .sa-work-row >> nth=0"), /12\.23\s*제작 안내 사진 교체/);

  await page.click('#sa-works .sa-work-edit:has-text("제작 안내 사진 교체")');
  await page.fill('#sa-dialog [placeholder="작업 내용"]', "제작 안내 사진 6장 교체");
  await page.click('#sa-dialog .sa-footer >> text="저장"');
  await said(page, /^작업을 고쳤습니다\./);

  // 12.28 예정 작업을 오늘 끝냄 → 한 일 12.23, 되돌리면 12.28 예정으로
  await page.click('#sa-works .sa-work-row:has-text("첫 화면 큰 제목 고치기") >> text="완료하기"');
  await said(page, "작업을 완료했습니다. 숫자가 나오면 그래프에 표시됩니다");
  assert.match(await page.textContent('#sa-works .sa-work-row:has-text("첫 화면 큰 제목 고치기")'), /^12\.23/);
  await page.click('#sa-works .sa-work-edit:has-text("첫 화면 큰 제목 고치기")');
  await page.uncheck('#sa-dialog .sa-check:has-text("끝낸 일") input');
  await page.click('#sa-dialog .sa-footer >> text="저장"');
  await said(page, "작업을 고쳤습니다.");
  assert.match(await page.textContent('#sa-works .sa-work-row:has-text("첫 화면 큰 제목 고치기")'), /^12\.28/);

  await page.click('#sa-works .sa-work-edit:has-text("제작 안내 사진 6장 교체")');
  await page.click('#sa-dialog .sa-footer >> text="지우기"');
  await page.click('#sa-dialog .sa-footer >> text="지우기"');
  await said(page, "작업을 지웠습니다.");
  assert.equal(await page.locator('#sa-works .sa-work-row:has-text("제작 안내 사진")').count(), 0);
  return page;
});

test("작업: 확인 주소는 그 홈페이지 안쪽만", async () => {
  const page = await open();
  await client(page, "a");
  await page.click('#sa-works >> text="작업 추가"');
  await page.fill('#sa-dialog [placeholder="작업 내용"]', "주소 시험");
  for (const bad of ["naver.com/other", "https://evil.example.org/x", "example-a.co.kr.evil.org/x", "javascript:alert(1)"]) {
    await page.fill('#sa-dialog [placeholder="example.co.kr/care"]', bad);
    await page.click('#sa-dialog .sa-footer >> text="저장"');
    assert.equal(await page.textContent("#sa-dialog .sa-form > .sa-danger:not([hidden])"), "홈페이지 주소를 확인해 주세요.", bad);
  }
  assert.equal((await posts(page)).length, 0, "거절한 주소는 보내지 않는다");
  await page.fill('#sa-dialog [placeholder="example.co.kr/care"]', "shop.example-a.co.kr/x");
  await page.click('#sa-dialog .sa-footer >> text="저장"');
  await said(page, /^작업을 추가했습니다\./);
  return page;
});

test("작업: 적다가 닫으면 묻는다", async () => {
  const page = await open();
  await client(page, "a");
  await page.click('#sa-works >> text="작업 추가"');
  await page.fill('#sa-dialog [placeholder="작업 내용"]', "적는 중");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#sa-discard[open]");
  await page.click('#sa-discard >> text="버리기"');
  assert.equal(await dialogOpen(page), false);
  return page;
});

// ───────── 점검 · 숫자 띠 · 표 · 그래프

test("점검: 제외 · 되돌리기 · 다시 점검", async () => {
  const page = await open();
  await client(page, "a");
  await page.click("#sa-checks .sa-finding summary >> nth=0");
  await page.click('#sa-checks [aria-label="큰 제목 제외"]');
  await said(page, "큰 제목 항목을 제외했습니다.");
  assert.equal(await page.textContent(".sa-name .sa-fix-count"), "고칠 것 1개");
  await page.click('#sa-checks .sa-ignored summary');
  await page.click('#sa-checks [aria-label="큰 제목 되돌리기"]');
  await said(page, "큰 제목 항목을 복원했습니다.");
  assert.equal(await page.textContent(".sa-name .sa-fix-count"), "고칠 것 2개");
  await page.click('#sa-checks [aria-label="다시 점검"]');
  await said(page, "다시 점검했습니다. 달라진 항목이 없습니다.");
  const call = (await page.evaluate(() => window.__harness.calls)).find((item) => item.body?.action === "recheck");
  assert.equal(call.timeoutMs, 120000);
  return page;
});

test("숫자 띠를 고르면 그래프와 표가 바뀐다 · 더 보기 · 그 밖", async () => {
  const page = await open();
  await client(page, "a");
  const names = () => page.$$eval(".sa-popular .sa-ranking tbody tr th", (cells) => cells.map((cell) => cell.textContent));
  const first = await names();
  assert.equal(first.length, 6);
  assert.equal(first.at(-1), "그 밖");
  const rest = () => page.$$eval(".sa-popular .sa-ranking .sa-rest td", (cells) => cells.map((cell) => cell.textContent));
  const restBefore = await rest();
  await page.click('.sa-popular >> text="더 보기"');
  assert.ok((await names()).length > 6);
  assert.notDeepEqual(await rest(), restBefore, "줄이 늘면 그 밖도 다시 센다");
  assert.equal(await page.textContent(".sa-popular .sa-ranking-footer"), "접기");
  await page.click('.sa-popular >> text="접기"');

  await page.click(".sa-figure >> nth=1");
  assert.equal(await page.getAttribute(".sa-figure >> nth=1", "aria-pressed"), "true");
  assert.match(await page.getAttribute(".sa-graph", "aria-label"), /구글 검색 클릭/);
  const clicks = await page.$$eval(".sa-popular .sa-ranking tbody tr:not(.sa-rest) td:nth-child(3)", (cells) => cells.map((cell) => Number(cell.textContent)));
  assert.deepEqual(clicks, [...clicks].sort((a, b) => b - a), "클릭 많은 순서");
  await page.click(".sa-overview .sa-figure >> nth=0");
  assert.equal(await page.textContent(".sa-popular .sa-title"), "구글 AI 개요·AI 모드에 많이 나온 쪽");
  assert.match(await page.getAttribute(".sa-graph", "aria-label"), /구글 AI 개요·AI 모드 노출/);
  assert.deepEqual(await page.$$eval(".sa-legend .sa-series-key", (keys) => keys.map((key) => key.textContent)), ["구글 검색", "그중 AI 개요·AI 모드"]);
  await page.click(".sa-overview .sa-figure >> nth=1");
  assert.match(await page.getAttribute(".sa-graph", "aria-label"), /구글 AI 개요·AI 모드 클릭/);
  await page.click(".sa-figure >> nth=0");
  assert.equal(await page.locator(".sa-popular .sa-tabs .sa-tab").count(), 2);
  return page;
});

for (const width of [1440, 390]) {
  test(`깃발·날짜를 눌러도 그래프가 밀리지 않는다(${width})`, async () => {
    const page = await open(width, width > 900 ? 936 : 844);
    const tops = () => page.$$eval(".sa-plot, .sa-axis, .sa-columns, .sa-extras, .sa-chart", (nodes) => nodes.map((node) => {
      const rect = node.getBoundingClientRect();
      return [Math.round((rect.top + window.scrollY) * 100) / 100, Math.round(rect.height * 100) / 100];
    }));
    await client(page, "a");
    const before = await tops();
    await page.click(".sa-day.sa-workday >> nth=0", { position: { x: 2, y: 50 } });
    assert.deepEqual(await tops(), before, "상세 · 깃발");
    await page.click(".sa-day >> nth=3", { position: { x: 2, y: 50 } });
    assert.deepEqual(await tops(), before, "상세 · 날짜");
    await page.click('.sa-actions >> text="광고주 화면 보기"');
    await page.waitForSelector(".sa-public-head");
    const view = await tops();
    await page.click(".sa-day.sa-workday >> nth=0", { position: { x: 2, y: 50 } });
    assert.equal(await page.isVisible('.sa-tip >> text="작업한 날입니다. 오르내린 이유가 아닐 수 있습니다."'), true);
    assert.deepEqual(await tops(), view, "미리보기 · 깃발");
    return page;
  });
}

// ───────── 연결 · 추가 · 지우기

test("연결 끊기 · 다시 연결", async () => {
  const page = await open();
  await client(page, "a");
  await page.click("#sa-more");
  assert.equal(await page.locator('#sa-dialog >> text="광고주에게 보이기"').count(), 0, "1단계에는 보이기 줄이 없다");
  await page.click('#sa-dialog >> text="연결 끊기"');
  assert.equal(await page.locator('#sa-dialog >> text="광고주 화면도 숨기기"').count(), 0);
  await page.click('#sa-dialog .sa-footer >> text="연결 끊기"');
  await said(page, "수집을 멈췄습니다. 기록은 남아 있습니다.");
  assert.equal(await page.textContent(".sa-name .sa-state"), "수집 중지");
  await page.click('.sa-actions >> text="다시 연결"');
  await page.click('#sa-dialog .sa-footer >> text="다시 연결"');
  await said(page, "다시 연결했습니다. 빠진 날은 다시 채웁니다.");
  assert.equal(await page.textContent(".sa-name .sa-state"), "연결됨");
  return page;
});

test("다시 수집(오류인 곳 · 더보기 안)", async () => {
  const page = await open();
  await client(page, "e");
  assert.equal(await page.textContent(".sa-name .sa-state"), "구글 응답 없음");
  await page.click('.sa-actions >> text="다시 수집"');
  await said(page, "수집 못 함 · 12월 15일까지의 기록을 유지합니다.");
  await page.click('.sa-back');
  await client(page, "a");
  await page.click("#sa-more");
  await page.click('#sa-dialog >> text="다시 수집"');
  await said(page, "새로 확정된 숫자가 없습니다.");
  assert.equal(await dialogOpen(page), false);
  const calls = (await page.evaluate(() => window.__harness.calls)).filter((item) => item.body?.action === "recollect");
  assert.deepEqual(calls.map((item) => item.timeoutMs), [120000, 120000]);
  return page;
});

test("기록 지우기(이름을 그대로 입력)", async () => {
  const page = await open();
  await client(page, "c");
  await page.click("#sa-more");
  await page.click('#sa-dialog >> text="기록 지우기"');
  const submit = '#sa-dialog .sa-footer >> text="기록 지우기"';
  assert.equal(await page.isDisabled(submit), true);
  await page.fill("#sa-dialog .mi-input", "예시 광고주");
  assert.equal(await page.isDisabled(submit), true);
  await page.fill("#sa-dialog .mi-input", "예시 광고주 C");
  await page.click(submit);
  await page.waitForSelector(".sa-list");
  await said(page, "기록을 지웠습니다.");
  assert.equal(await page.locator('.sa-site-link:has-text("예시 광고주 C")').count(), 0);
  assert.equal(await page.textContent(".sa-tabs .sa-tab >> nth=0"), "전체5");
  return page;
});

test("홈페이지 추가: 두 단계 · 주소 거절 · 우리 홈페이지 · 연결 확인 → 주소 다름 → 구글 주소로 바꾸기", async () => {
  const page = await open();
  const owner = "#sa-dialog select.mi-input", address = '#sa-dialog [placeholder="example.co.kr"]', add = '#sa-dialog .sa-form:not([hidden]) .sa-footer >> text="추가"';
  const choices = () => page.$$eval(`${owner} option`, (options) => options.map((option) => option.textContent));
  // 광고주 목록은 아직 홈페이지가 없는 곳만 온다. 예시 6곳은 모두 연결돼 있어 처음에는 '우리 홈페이지'뿐이다.
  await page.click('.sa-list-head >> text="홈페이지 추가"');
  assert.deepEqual(await choices(), ["광고주 선택", "우리 홈페이지"]);
  await page.keyboard.press("Escape");
  // 예시 광고주 C 의 기록을 지우면 추가 창에 C 가 나온다
  await client(page, "c");
  await page.click("#sa-more");
  await page.click('#sa-dialog >> text="기록 지우기"');
  await page.fill("#sa-dialog .mi-input", "예시 광고주 C");
  await page.click('#sa-dialog .sa-footer >> text="기록 지우기"');
  await page.waitForSelector(".sa-list");
  await page.waitForFunction(() => window.__harness.calls.filter((call) => call.method === "GET").length >= 2);
  await page.waitForTimeout(300);
  await page.click('.sa-list-head >> text="홈페이지 추가"');
  assert.deepEqual(await choices(), ["광고주 선택", "우리 홈페이지", "예시 광고주 C"]);
  assert.equal(await page.isDisabled(add), true);
  // 광고주를 고르면 동의를 받아야 한다
  await page.selectOption(owner, { label: "예시 광고주 C" });
  await page.fill(address, "example-new.co.kr");
  assert.equal(await page.isDisabled(add), true, "동의 전에는 잠김");
  await page.check('#sa-dialog .sa-consent .sa-check input');
  assert.equal(await page.isDisabled(add), false);
  // 우리 홈페이지는 동의 체크를 숨기고 요구하지 않는다
  await page.selectOption(owner, { label: "우리 홈페이지" });
  assert.equal(await page.isVisible("#sa-dialog .sa-consent"), false);
  assert.equal(await page.isDisabled(add), false);
  const reasons = [["localhost:3000", "숫자 IP와 localhost 같은 내부 주소는 등록할 수 없습니다."], ["192.168.0.1", "숫자 IP와 localhost 같은 내부 주소는 등록할 수 없습니다."],
    ["blog.naver.com/x", "네이버 계열 주소는 등록할 수 없습니다."], ["www.example-a.co.kr", "예시 광고주 A에 이미 등록된 홈페이지입니다."], ["주소 아님", "홈페이지 주소를 확인해 주세요."]];
  for (const [value, reason] of reasons) {
    await page.fill(address, value);
    await page.click(add);
    assert.equal(await page.textContent("#sa-dialog .sa-form > .sa-danger:not([hidden])"), reason, value);
  }
  await page.fill(address, "example-new.co.kr");
  await page.click(add);
  assert.equal(await page.textContent("#sa-dialog .sa-confirm-site"), "우리 홈페이지example-new.co.kr");
  assert.equal((await posts(page)).filter((call) => call.body.action === "add").length, 0, "둘째 단계 전에는 보내지 않는다");
  await page.click('#sa-dialog .sa-form:not([hidden]) .sa-footer >> text="취소"');
  assert.equal(await page.inputValue(address), "example-new.co.kr", "돌아오면 적은 것이 그대로");
  await page.click(add);
  await page.click('#sa-dialog >> text="이대로 추가"');
  await page.waitForSelector(".sa-detail-head");
  await said(page, "홈페이지를 추가했습니다.");
  const sent = (await posts(page)).at(-1).body;
  assert.deepEqual([sent.action, sent.clientId, sent.site, sent.consent], ["add", null, "example-new.co.kr", false]);
  assert.equal(await page.textContent(".sa-name h1"), "우리 홈페이지");
  assert.equal(await page.textContent(".sa-name .sa-state"), "권한 필요");

  await page.click('.sa-actions >> text="연결 확인"');
  await said(page, "아직 구글 권한이 없습니다");
  await page.click('.sa-actions >> text="연결 확인"');
  await page.waitForSelector(".sa-compare-address");
  assert.equal(await page.textContent(".sa-name .sa-state"), "주소 다름");
  assert.deepEqual(await page.$$eval(".sa-compare-address dd", (cells) => cells.map((cell) => cell.textContent)), ["example-new.co.kr", "www.example-new.co.kr"]);
  await page.click('.sa-wait >> text="구글 주소로 바꾸기"');
  await page.click('#sa-dialog .sa-footer >> text="구글 주소로 바꾸기"');
  await page.waitForSelector(".sa-performance");
  assert.equal(await page.textContent(".sa-meta > span >> nth=0"), "www.example-new.co.kr");
  assert.equal(await page.textContent(".sa-name .sa-state"), "새로 연결");
  const long = (await page.evaluate(() => window.__harness.calls)).filter((item) => ["connect", "match"].includes(item.body?.action));
  assert.deepEqual(long.map((item) => item.timeoutMs), [120000, 120000, 120000]);
  return page;
});

test("권한 필요인 곳(예시 D): 연결 방법 창 → 연결 확인 두 번째에 연결", async () => {
  const page = await open();
  await client(page, "d");
  await page.click('.sa-wait >> text="연결 방법"');
  await page.click('#sa-dialog .sa-footer >> text="연결 확인"');
  await said(page, "아직 구글 권한이 없습니다");
  assert.equal(await dialogOpen(page), false);
  await page.click('.sa-actions >> text="연결 확인"');
  await page.waitForSelector(".sa-performance");
  assert.equal(await page.textContent(".sa-name .sa-state"), "새로 연결");
  return page;
});

// ───────── 이동 · 잠금 · 실패 · 붙였다 떼기

test("목록의 '이번 주 기록 전'을 누르면 기록 창이 열린다 · 뒤로 가면 목록", async () => {
  const page = await open();
  await page.click('.sa-site-row:has-text("예시 광고주 C") .sa-due');
  await page.waitForSelector("#sa-dialog.sa-log[open]");
  assert.equal(await page.textContent(".sa-name h1"), "예시 광고주 C");
  await page.keyboard.press("Escape");
  await page.goBack();
  await page.waitForSelector(".sa-list");
  assert.equal(await page.evaluate(() => location.hash), HASH);
  return page;
});

test("이동: 주소의 # 은 그대로, 뒤로·앞으로·다른 메뉴·같은 메뉴", async () => {
  const page = await open();
  const hash = () => page.evaluate(() => location.hash);
  await client(page, "a");
  assert.equal(await hash(), HASH);
  await page.click('.sa-actions >> text="광고주 화면 보기"');
  await page.waitForSelector(".sa-public-head");
  assert.equal(await page.textContent(".sa-preview-bar"), "예시 광고주 A광고주 화면 미리보기");
  assert.equal(await hash(), HASH);
  await page.goBack();
  await page.waitForSelector(".sa-detail-head");
  await page.goBack();
  await page.waitForSelector(".sa-list");
  await page.goForward();
  await page.waitForSelector(".sa-detail-head");
  // 같은 메뉴를 다시 누르면 목록
  await page.click('.mi-nav >> text="검색·AI 노출"');
  await page.waitForSelector(".sa-list");
  assert.equal(await hash(), HASH);
  // 다른 메뉴로 갔다가 뒤로 오면 보던 화면
  await client(page, "b");
  await page.click('.mi-nav >> text="다른 메뉴"');
  assert.equal(await page.isVisible(".mi-site-visibility"), false);
  await page.goBack();
  await page.waitForSelector(".sa-detail-head");
  assert.equal(await page.textContent(".sa-name h1"), "예시 광고주 B");
  // 새로 고쳐도 보던 화면
  await page.reload();
  await page.waitForSelector(".sa-detail-head");
  assert.equal(await page.textContent(".sa-name h1"), "예시 광고주 B");
  return page;
});

test("다른 메뉴로 넘어가면 열린 창이 닫히고 화면이 막히지 않는다", async () => {
  const page = await open();
  await client(page, "a");
  await page.click("#sa-more");
  await page.click('#sa-dialog >> text="사용 방법"');
  assert.equal(await dialogOpen(page), true);
  // 창이 열린 채 화면이 바뀌는 경우(세션이 바뀌어 관리자 화면이 다른 메뉴로 보낼 때)
  await page.evaluate(() => { location.hash = "#mi-admin-home"; });
  await page.waitForFunction(() => !document.querySelector("#sa-dialog").open);
  assert.equal(await page.evaluate(() => document.body.style.overflow), "");
  await page.click('.mi-nav >> text="검색·AI 노출"', { timeout: 3000 });
  await page.waitForSelector(".sa-list");
  return page;
});

test("적던 기록이 있으면 다른 메뉴까지 뒤로 가도 먼저 묻는다", async () => {
  const page = await open();
  await page.click('.mi-nav >> text="다른 메뉴"');
  await page.click('.mi-nav >> text="검색·AI 노출"');
  await page.waitForSelector(".sa-list");
  await client(page, "a");
  await openLog(page);
  await pick(page, 0, 2);
  await page.evaluate(() => history.go(-2));
  await page.waitForSelector("#sa-discard[open]");
  assert.equal(await page.evaluate(() => location.hash), HASH, "주소가 제자리로 돌아온다");
  assert.equal(await page.isVisible(".sa-detail-head"), true);
  await page.click('#sa-discard >> text="계속 적기"');
  assert.equal(await page.isChecked("#sa-dialog .sa-answer-edit >> nth=0 >> .sa-outcomes input >> nth=2"), true);
  await page.goBack();
  await page.waitForSelector("#sa-discard[open]");
  await page.click('#sa-discard >> text="버리기"');
  await page.waitForFunction(() => location.hash === "#mi-admin-home");
  assert.equal(await page.isVisible(".mi-site-visibility"), false);
  return page;
});

test("저장 중에는 단추가 잠겨 두 번 저장되지 않는다 · 실패하면 창을 닫지 않고 서버 글을 보인다", async () => {
  const page = await open();
  await client(page, "a");
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  await page.route("**/api/site-visibility", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    await held;
    return route.continue();
  });
  await page.click('#sa-works >> text="작업 추가"');
  await page.fill('#sa-dialog [placeholder="작업 내용"]', "두 번 누르기");
  const save = '#sa-dialog .sa-footer >> text="저장"';
  await page.click(save);
  assert.equal(await page.isDisabled(save), true, "누르는 동안 잠김");
  await page.keyboard.press("Enter");
  await page.evaluate(() => document.querySelector("#sa-dialog form").requestSubmit());
  release();
  await said(page, /^작업을 추가했습니다\./);
  assert.equal((await posts(page)).length, 1);
  assert.equal(await page.locator('#sa-works .sa-work-row:has-text("두 번 누르기")').count(), 1);
  await page.unroute("**/api/site-visibility");

  await page.route("**/api/site-visibility", (route) => route.request().method() === "POST"
    ? route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ ok: false, message: "시험용 거절 문구입니다." }) }) : route.continue());
  await page.click('#sa-works >> text="작업 추가"');
  await page.fill('#sa-dialog [placeholder="작업 내용"]', "실패 시험");
  await page.click(save);
  await page.waitForSelector('#sa-dialog .sa-form > [role="alert"]:not([hidden]) >> text="시험용 거절 문구입니다."');
  assert.equal(await dialogOpen(page), true);
  assert.equal(await page.isDisabled(save), false, "다시 누를 수 있다");
  await page.unroute("**/api/site-visibility");
  await page.route("**/api/site-visibility", (route) => route.request().method() === "POST" ? route.fulfill({ status: 500, contentType: "application/json", body: '{"error":"SERVER_ERROR"}' }) : route.continue());
  await page.click(save);
  await page.waitForSelector('#sa-dialog .sa-form > [role="alert"]:not([hidden]) >> text="저장하지 못했습니다. 다시 눌러 주세요."');
  return page;
});

test("처음 받기: 받는 동안 · 실패 · 다시 불러오기", async () => {
  await fetch(new URL("/__reset", HARNESS), { method: "POST" });
  const context = await browser.newContext({ viewport: { width: 1440, height: 936 }, locale: "ko-KR" });
  const page = await context.newPage();
  page.errors = [];
  let fail = true, release;
  const held = new Promise((resolve) => { release = resolve; });
  await page.route("**/api/site-visibility", async (route) => {
    if (!fail) return route.continue();
    await held;
    return route.abort();
  });
  await page.goto(HARNESS);
  await page.waitForSelector('.sa-wait[role="status"]');
  assert.equal(await page.textContent(".sa-wait"), "가져오는 중");
  release();
  await page.waitForSelector('.sa-wait[role="alert"]');
  assert.equal(await page.textContent(".sa-wait"), "불러오지 못했습니다다시 불러오기");
  fail = false;
  await page.click('.sa-wait >> text="다시 불러오기"');
  await page.waitForSelector(".sa-list");
  return page;
});

test("destroy 는 붙인 것을 모두 걷고, 다시 mount 해도 깨끗하다", async () => {
  const page = await open();
  await client(page, "a");
  await openLog(page);
  await pick(page, 0, 2);
  assert.equal(await page.evaluate(() => document.body.style.overflow), "hidden");
  await page.evaluate(() => window.__harness.destroy());
  assert.deepEqual(await page.evaluate(() => ({
    left: document.querySelector("[data-site-visibility-root]").childElementCount,
    dialogs: document.querySelectorAll("dialog").length,
    overflow: document.body.style.overflow,
  })), { left: 0, dialogs: 0, overflow: "" });
  // 걷은 뒤에는 뒤로 가기·창 크기 바꾸기에 반응하지 않는다(오류도 없다)
  await page.goBack();
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goForward();
  await page.evaluate(() => window.__harness.mount());
  await page.waitForSelector(".sa-detail-head");
  assert.equal(await page.locator(".mi-site-visibility").count(), 1);
  assert.equal(await page.locator("#sa-dialog").count(), 1);
  assert.equal(await dialogOpen(page), false);
  return page;
});

// ───────── 크기: 가로 넘침 0 · 누르는 곳 · 글자

for (const [width, height] of [[1440, 936], [1024, 900], [390, 844], [360, 780]]) {
  test(`가로 넘침 0 · 글자 12px 이상(${width})`, async () => {
    const page = await open(width, height);
    const small = () => page.evaluate(() => [...document.querySelectorAll(".mi-site-visibility *")].filter((node) => {
      const own = [...node.childNodes].some((child) => child.nodeType === 3 && child.textContent.trim());
      return own && node.getClientRects().length && parseFloat(getComputedStyle(node).fontSize) < 12;
    }).map((node) => node.className + ":" + node.textContent.slice(0, 12)));
    const seen = [];
    const look = async (name) => {
      seen.push(name);
      assert.equal(await overflow(page), 0, `${name}: 가로 넘침`);
      assert.deepEqual(await small(), [], `${name}: 12px 보다 작은 글자`);
    };
    await look("목록");
    await page.click('.sa-list-head >> text="홈페이지 추가"');
    await look("추가 창");
    await page.keyboard.press("Escape");
    for (const letter of ["a", "c", "d", "e", "f"]) {
      await client(page, letter);
      await look(`상세 ${letter}`);
      if (letter === "a") {
        for (const [name, steps] of [
          ["기록 창", () => openLog(page)],
          ["작업 창", () => page.click('#sa-works >> text="작업 추가"')],
          ["더보기", () => page.click("#sa-more")],
        ]) {
          await steps();
          await look(name);
          await page.keyboard.press("Escape");
        }
        await page.click("#sa-more");
        await page.click('#sa-dialog >> text="사용 방법"');
        await look("사용 방법");
        await page.keyboard.press("Escape");
        await page.click('.sa-actions >> text="광고주 화면 보기"');
        await page.waitForSelector(".sa-public-head");
        for (const fold of await page.$$(".sa-extras > .sa-fold > summary")) await fold.click();
        await look("미리보기 a");
        await page.click(".sa-preview-bar .sa-back");
        await page.waitForSelector(".sa-detail-head");
      }
      await page.click(".sa-back");
      await page.waitForSelector(".sa-list");
    }
    return page;
  });
}

test("누르는 곳 높이 40px 이상(390)", async () => {
  const page = await open(390, 844);
  // 그래프의 날짜 띠(.sa-day)는 폭이 날짜 한 칸이고 높이는 그래프 전체다. 깃발은 ::before 로 40px 을 채운다(목업과 같다).
  const short = () => page.evaluate(() => [...document.querySelectorAll(".mi-site-visibility :is(button, a, summary, select, input:not([type=checkbox]):not([type=radio]), label.sa-check, .sa-outcomes label)")]
    .filter((node) => node.getClientRects().length && !node.closest("[hidden]"))
    .map((node) => [Math.round(node.getBoundingClientRect().height * 10) / 10, node.className, node.textContent.trim().slice(0, 14)])
    .filter(([height]) => height < 40));
  const report = {};
  report["목록"] = await short();
  await client(page, "a");
  report["상세"] = await short();
  await openLog(page);
  report["기록 창"] = await short();
  await page.keyboard.press("Escape");
  await page.click('.sa-actions >> text="광고주 화면 보기"');
  await page.waitForSelector(".sa-public-head");
  report["미리보기"] = await short();
  assert.deepEqual(report, { 목록: [], 상세: [], "기록 창": [], 미리보기: [] });
  return page;
});

// ───────── 10판: 이름·꼬리표·접힌 기록

// 10판에서 없앤 말(뭉뚱그린 이름 · 옛 꼬리표). 화면 뿌리 안의 글자(접힌 안쪽 포함)와 aria-label · title 을 훑는다.
const GONE = [/그중 AI(?! 개요·AI 모드)/, /구글 AI(?! 개요)/, /AI 답변에 나온 기록/, /AI에게 직접 물어본 기록/, /AI 답변 (기록하기|고치기)/, /자동으로 재지 않음/,
  /앞 \d+일 대비/, /검색·AI 성과/, /홈페이지별 노출/, /많이 나온 검색어/, /애널리틱스/, /구글 노출|구글 클릭/];
const wording = (page) => page.evaluate(() => {
  const root = document.querySelector(".mi-site-visibility");
  const attrs = [...root.querySelectorAll("[aria-label],[title]")].map((node) => `${node.getAttribute("aria-label") || ""} ${node.getAttribute("title") || ""}`).join(" ");
  const preview = root.querySelector(".sa-page.sa-public");
  const body = preview ? [...preview.children].filter((node) => !node.classList.contains("sa-preview-bar")).map((node) => node.textContent).join(" ") : "";
  return { text: `${root.textContent} ${attrs}`, tags: [...root.querySelectorAll(".sa-source")].map((node) => node.textContent), body };
});
for (const [width, height] of [[1440, 936], [390, 844]]) {
  test(`10판: 없앤 말 0 · 꼬리표는 출처 이름 · 광고주 화면은 쉬운 말(${width})`, async () => {
    const page = await open(width, height);
    const seen = [];
    const look = async (name) => {
      seen.push(name);
      const { text, tags, body } = await wording(page);
      for (const gone of GONE) assert.equal(gone.test(text), false, `${name}: ${gone} → "${(text.match(gone) || [""])[0]}"`);
      assert.deepEqual(tags.filter((tag) => tag !== "서치콘솔"), [], `${name}: 꼬리표`);
      if (body) assert.equal(/노출|클릭률|수집|서치콘솔/.test(body), false, `${name}: 광고주 화면 낱말 "${(body.match(/노출|클릭률|수집|서치콘솔/) || [""])[0]}"`);
    };
    await look("목록");
    await page.click('.sa-list-head >> text="홈페이지 추가"');
    await look("추가 창");
    await page.keyboard.press("Escape");
    for (const letter of ["a", "b", "c", "d", "e", "f"]) {
      await client(page, letter);
      await look(`상세 ${letter}`);
      for (const item of ["연결 상태", "사용 방법"]) {
        await page.click("#sa-more");
        await look(`더보기 ${letter}`);
        await page.click(`#sa-dialog >> text="${item}"`);
        await look(`${item} ${letter}`);
        await page.keyboard.press("Escape");
        if (await dialogOpen(page)) await page.keyboard.press("Escape");
      }
      await openRecord(page);
      await page.click('#sa-logs >> text="기록하기"');
      await page.waitForSelector("#sa-dialog[open]");
      await look(`기록 창 ${letter}`);
      await page.keyboard.press("Escape");
      if (await page.locator('.sa-actions >> text="광고주 화면 보기"').count()) {
        // 숫자 칸을 AI 쪽으로 바꿔 둔 채로 넘어가도 광고주 화면은 보인 횟수부터다.
        if (await page.locator(".sa-overview .sa-figure").count()) await page.click(".sa-overview .sa-figure >> nth=0");
        await look(`상세 ${letter} · AI 칸`);
        await page.click('.sa-actions >> text="광고주 화면 보기"');
        await page.waitForSelector(".sa-public-head");
        for (const fold of await page.$$(".sa-extras > .sa-fold > summary")) await fold.click();
        await look(`미리보기 ${letter}`);
        await page.click(".sa-segment .sa-tab >> nth=1");
        await page.click(".sa-day >> nth=15", { position: { x: 2, y: 50 } });
        await look(`미리보기 ${letter} · 들어온 횟수`);
        await page.click(".sa-preview-bar .sa-back");
        await page.waitForSelector(".sa-detail-head");
      }
      await page.click(".sa-back");
      await page.waitForSelector(".sa-list");
    }
    page.note = `훑은 화면·창 ${seen.length}개`;
    return page;
  });
}

test("10판: 숫자 띠 두 묶음 · 범례 · 값 상자 · 순서 · 접힌 기록 · 준비 중 줄", async () => {
  const page = await open();
  assert.deepEqual(await page.$$eval(".sa-sites thead th", (cells) => cells.map((cell) => cell.textContent)), ["광고주", "상태", "구글 검색 노출", "그중 AI 개요·AI 모드", "고칠 것", "수집", ""]);
  assert.equal(await page.locator(".sa-list-head p").count(), 0, "목록 제목 아래 설명 줄이 없다");
  assert.equal(await page.textContent('.sa-site-row:has-text("예시 광고주 C") .sa-part'), "그중 AI 개요·AI 모드자료 없음");
  await client(page, "a");
  // 숫자 띠: 구글 검색(서치콘솔, 그 전 28일 대비) 안에 구글 AI 개요·AI 모드(1,240번 중 · 58번 중)
  assert.deepEqual(await page.$$eval(".sa-figures .sa-group-head", (heads) => heads.map((head) => [...head.children].map((node) => node.textContent))),
    [["구글 검색", "서치콘솔", "그 전 28일 대비"], ["구글 AI 개요·AI 모드"]]);
  assert.deepEqual(await page.$$eval(".sa-overview .sa-figure-label", (labels) => labels.map((label) => [...label.children].map((node) => node.textContent))), [["노출", "1,240번 중"], ["클릭", "58번 중"]]);
  assert.deepEqual(await page.$$eval(".sa-overview .sa-value", (values) => values.map((value) => value.textContent)), ["148번", "5번"]);
  assert.deepEqual(await page.$$eval(".sa-legend .sa-series-key", (keys) => keys.map((key) => key.textContent)), ["구글 검색", "그중 AI 개요·AI 모드"]);
  await page.click(".sa-day >> nth=15", { position: { x: 2, y: 50 } });
  assert.match(await page.textContent(".sa-tip"), /^12월 8일 · 노출구글 검색 \d+번그중 AI 개요·AI 모드 \d+번/);
  // 순서: 그래프 → 왼쪽 열(검색어 표 → AI 에서 온 방문 → 직접 확인 기록) / 오른쪽 열(점검 → 작업)
  assert.deepEqual(await page.$$eval(".sa-columns > .sa-stack", (stacks) => stacks.map((stack) => [...stack.children].map((card) => card.id || [...card.classList].find((name) => /^sa-(popular|visits)$/.test(name))))),
    [["sa-popular", "sa-visits", "sa-logs"], ["sa-checks", "sa-works"]]);
  assert.equal(await page.textContent(".sa-popular .sa-tabs .sa-tab >> nth=0"), "사람들이 구글에 검색한 말");
  // AI 에서 온 방문: 연결이 생기기 전까지 '준비 중' 한 줄. 누르는 것이 없다.
  assert.deepEqual(await page.$$eval(".sa-visits .sa-connect-visits > *", (nodes) => nodes.map((node) => node.textContent)), ["AI 에서 온 방문", "준비 중"]);
  assert.equal(await page.locator(".sa-visits :is(button, a, summary)").count(), 0);
  // 직접 확인 기록: 기본은 접힘, 접힌 줄에 마지막 기록 날
  assert.equal(await page.evaluate(() => document.querySelector("#sa-logs .sa-record").open), false);
  assert.deepEqual(await page.$$eval("#sa-logs .sa-record > summary > :not(svg)", (nodes) => nodes.map((node) => node.textContent)), ["직접 확인 기록", "마지막 12월 22일"]);
  assert.equal(await page.isVisible('#sa-logs >> text="기록하기"'), false);
  await openRecord(page);
  assert.deepEqual(await page.$$eval("#sa-logs .sa-answer-item strong", (names) => names.map((name) => name.textContent)), ["챗GPT", "제미나이", "퍼플렉시티", "네이버 AI 브리핑"]);
  // 다른 저장(작업 완료)으로 다시 그려도 기록 창 뒤에서는 펼친 채로 둔다
  await openLog(page);
  assert.equal(await page.textContent("#sa-dialog-title"), "직접 확인 기록");
  assert.deepEqual(await page.$$eval("#sa-dialog .sa-log-tabs .sa-tab", (tabs) => tabs.map((tab) => tab.textContent)), ["챗GPT", "제미나이", "퍼플렉시티", "네이버 AI 브리핑"]);
  await pick(page, 0, 2);
  await page.click('#sa-dialog .sa-footer >> text="저장" >> nth=0');
  await said(page, "12.23 챗GPT 1개를 저장했습니다.");
  assert.equal(await page.evaluate(() => document.querySelector("#sa-logs .sa-record").open), true, "저장한 뒤에는 방금 적은 기록이 보이게 펼친다");
  assert.equal(await page.textContent("#sa-logs .sa-record > summary time"), "마지막 12월 23일");
  // 기록이 없는 곳: 접힌 줄은 '기록 없음', 펼치면 네 서비스가 '아직 안 물어봄'
  await page.click(".sa-back");
  await client(page, "f");
  assert.deepEqual(await page.$$eval("#sa-logs .sa-record > summary > :not(svg)", (nodes) => nodes.map((node) => node.textContent)), ["직접 확인 기록", "기록 없음"]);
  await openRecord(page);
  assert.deepEqual(await page.$$eval("#sa-logs .sa-unasked", (rows) => rows.map((row) => row.textContent)), ["챗GPT아직 안 물어봄", "제미나이아직 안 물어봄", "퍼플렉시티아직 안 물어봄", "네이버 AI 브리핑아직 안 물어봄"]);
  // 연결 상태 창: 서치콘솔 줄 바로 아래에 어디까지 받았는지. 애널리틱스 줄은 아직 없다.
  await page.click("#sa-more");
  await page.click('#sa-dialog >> text="연결 상태"');
  assert.deepEqual(await page.$$eval("#sa-dialog .sa-dialog-site", (lines) => lines.map((line) => line.firstElementChild.textContent)), ["예시 광고주 F", "서치콘솔"]);
  assert.match(await page.textContent("#sa-dialog .sa-dialog-site >> nth=1"), /12월 20일까지 수집/);
  await page.keyboard.press("Escape");
  // 사용 방법 창: 이유는 줄마다가 아니라 여기에 모은다
  await page.click("#sa-more");
  await page.click('#sa-dialog >> text="사용 방법"');
  assert.deepEqual(await page.$$eval("#sa-dialog .sa-help strong", (names) => names.map((name) => name.textContent)), ["구글 검색", "구글 AI 개요·AI 모드", "그래프 읽기", "AI 에서 온 방문", "직접 확인 기록", "작업 기록"]);
  const help = await page.textContent("#sa-dialog .sa-help");
  for (const line of ["AI 서비스의 답변에서 링크를 눌러 홈페이지로 들어온 횟수 · 준비 중", "챗GPT·퍼플렉시티 · 자동으로 묻는 것은 유료라 하지 않음", "제미나이 · 구글 약관의 분석 제한", "네이버 AI 브리핑 · 공식 연결 못 찾음"]) {
    assert.ok(help.includes(line), line);
  }
  return page;
});

test("10판: 광고주 화면 — 주소 · 큰 문장 · 접힌 줄 이름", async () => {
  const page = await open();
  await client(page, "a");
  await page.click('.sa-actions >> text="광고주 화면 보기"');
  await page.waitForSelector(".sa-public-head");
  assert.equal(await page.textContent(".sa-brand-line strong"), "example-a.co.kr");
  assert.match(await page.textContent(".sa-public-head h1"), /^최근 28일 구글 검색에서 1,240번 보였고 58번 눌렸습니다\.$/);
  assert.equal(await page.textContent(".sa-included > span"), "1,240번 중 AI 개요·AI 모드에 148번");
  assert.deepEqual(await page.$$eval(".sa-legend .sa-series-key", (keys) => keys.map((key) => key.textContent)), ["구글 검색", "그중 AI 개요·AI 모드"]);
  assert.deepEqual(await page.$$eval(".sa-extras > .sa-fold > summary > span", (names) => names.map((name) => name.textContent)), ["사람들이 구글에 검색한 말", "저희가 AI에 직접 물어본 결과최근 4주", "홈페이지 점검"]);
  await page.click(".sa-day >> nth=15", { position: { x: 2, y: 50 } });
  assert.match(await page.textContent(".sa-tip"), /^12월 8일 · 보인 횟수구글 검색 \d+번그중 AI 개요·AI 모드 \d+번/);
  await page.click(".sa-segment .sa-tab >> nth=1");
  await page.click(".sa-day >> nth=15", { position: { x: 2, y: 50 } });
  assert.match(await page.textContent(".sa-tip"), /^12월 8일 · 들어온 횟수구글 검색 \d+번/);
  await page.click(".sa-preview-bar .sa-back");
  await page.click(".sa-back");
  await client(page, "f");
  await page.click('.sa-actions >> text="광고주 화면 보기"');
  await page.waitForSelector(".sa-public-head");
  assert.match(await page.textContent(".sa-public-head h1"), /^최근 13일 구글 검색에서 /);
  assert.equal(await page.textContent(".sa-extras > .sa-fold >> nth=1 >> summary > span"), "저희가 AI에 직접 물어본 결과기록 없음");
  return page;
});

// ───────── 돌리기

await fs.mkdir(OUT, { recursive: true });
for (const item of tests) {
  if (only && !item.name.includes(only)) continue;
  let page = null;
  const entry = { name: item.name, ok: true };
  try {
    page = await item.run();
    if (page?.errors?.length) throw new Error(`화면 오류: ${page.errors.join(" / ")}`);
    if (page?.note) entry.note = page.note;
  } catch (error) {
    entry.ok = false;
    entry.error = String(error?.message || error).split("\n").slice(0, 6).join(" | ");
  }
  results.push(entry);
  console.log(`${entry.ok ? "통과" : "실패"}  ${entry.name}${entry.ok ? "" : `\n    ${entry.error}`}${entry.note ? `\n    ${entry.note}` : ""}`);
  for (const context of browser.contexts()) await context.close();
}
await browser.close();
await fs.writeFile(path.join(OUT, "actions-report.json"), JSON.stringify(results, null, 1));
const failed = results.filter((entry) => !entry.ok).length;
console.log(`\n눌러 본 시험 ${results.length}개 · 실패 ${failed}개`);
process.exitCode = failed ? 1 : 0;
