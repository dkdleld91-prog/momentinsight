// 관리자 '상품 SEO' 자리(public/mi-product-seo.js): 확장을 부르고, 떴는지 확인하고, 없거나 끊기면 안내한다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const source = fs.readFileSync(new URL("../public/mi-product-seo.js", import.meta.url), "utf8");
const admin = fs.readFileSync(new URL("../src/pages/admin.html", import.meta.url), "utf8");
const client = fs.readFileSync(new URL("../src/pages/client.html", import.meta.url), "utf8");
const ORIGIN = "https://insight.momentlabs.co.kr";

// 이 파일이 쓰는 만큼만 흉내 낸 화면
function stage({ width = 1440, extension = true } = {}) {
  let now = 0;
  let timers = [];
  const listeners = { window: {}, document: {} };
  const on = (bag) => ({
    addEventListener: (type, run) => { (bag[type] ||= new Set()).add(run); },
    removeEventListener: (type, run) => { bag[type]?.delete(run); },
  });
  const fire = (bag, type, event = {}) => { for (const run of [...(bag[type] || [])]) run(event); };
  class Node {
    constructor(tag) { this.tag = tag; this.children = []; this.attributes = {}; this.style = {}; this.handlers = {}; this.textContent = ""; }
    setAttribute(name, value) { this.attributes[name] = value; }
    append(...nodes) { for (const node of nodes) node.parent = this; this.children.push(...nodes); }
    prepend(...nodes) { for (const node of nodes) node.parent = this; this.children.unshift(...nodes); }
    replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
    remove() { this.parent.children = this.parent.children.filter((node) => node !== this); }
    addEventListener(type, run) { this.handlers[type] = run; }
    querySelector(tag) { for (const node of this.children) { if (node.tag === tag) return node; const found = node.querySelector(tag); if (found) return found; } return null; }
    text() { return [this.textContent, ...this.children.map((node) => node.text())].filter(Boolean).join(" | "); }
    focus() { this.focused = true; }
    click() { this.clicked = (this.clicked || 0) + 1; }
  }
  const host = new Node("div");
  host.offsetParent = {};
  host.closest = () => ({ getBoundingClientRect: () => ({ top: 72, left: 232, right: 1440 }) });
  host.getBoundingClientRect = () => ({ top: 94, left: 272, right: 1400, width: 1128 });
  const sent = [];
  const page = {};
  // 끼운 틀: answers 가 참이면 자리를 알릴 때마다 '떠 있다'고 답한다
  const makeFrame = () => {
    const frame = new Node("iframe");
    frame.contentWindow = { postMessage: (data) => { sent.push(data); if (page.answers) window.setTimeout(() => page.say({ type: "mi-product-seo:alive" }), 5); } };
    return frame;
  };
  const document = { hidden: false, activeElement: null, createElement: (tag) => new Node(tag), createElementNS: (space, tag) => new Node(tag), ...on(listeners.document) };
  const calls = [];
  const window = {
    innerWidth: width, scrollY: 0,
    location: { origin: ORIGIN, reloaded: 0, reload() { this.reloaded += 1; } },
    setTimeout: (run, ms) => { const id = timers.length + 1; timers.push({ id, at: now + ms, run }); return id; },
    clearTimeout: (id) => { timers = timers.map((one) => (one.id === id ? { ...one, run: null } : one)); },
    postMessage: (data, origin) => {
      calls.push([data, origin]);
      if (page.extension) host.children[0].append(makeFrame());
    },
    ...on(listeners.window),
  };
  vm.runInNewContext(source, { window, document });
  const plain = (value) => JSON.parse(JSON.stringify(value));
  const screen = window.MomentProductSeo.mount(host);
  return Object.assign(page, {
    answers: true, extension, screen, host, window, document, listeners, frame: () => host.querySelector("iframe"),
    calls: () => plain(calls), sent: () => plain(sent),
    say: (data, from, origin = "chrome-extension://any") => fire(listeners.window, "message", { data, source: from === undefined ? host.querySelector("iframe")?.contentWindow : from, origin }),
    fire: (where, type) => fire(listeners[where], type),
    pass: (ms) => { const end = now + ms; for (;;) { const next = timers.filter((one) => one.run && one.at <= end).sort((a, b) => a.at - b.at)[0]; if (!next) break; now = next.at; const { run } = next; next.run = null; timers = timers.map((one) => (one.id === next.id ? { ...one, run: null } : one)); run(); } now = end; },
    slot: () => host.children.find((node) => node.attributes["data-product-seo-slot"] !== undefined),
    ready() { this.say({ type: "mi-product-seo:alive", version: "0.5.0", fresh: true }); this.pass(10); },
  });
}

test("확장이 있으면 자리에 끼우고, 자리를 알린 답이 온 뒤에 보인다", () => {
  const page = stage();
  page.screen.show();
  assert.deepEqual(page.calls(), [[{ type: "mi-product-seo:open" }, ORIGIN]]);
  page.say({ type: "mi-product-seo:alive", version: "0.5.0", fresh: true });
  assert.deepEqual(page.sent(), [{ type: "mi-product-seo:layout", left: 40, width: 1128 }]);
  assert.equal(page.slot().attributes["data-ready"], undefined, "자리가 맞기 전에는 보이지 않는다");
  page.pass(10);
  assert.equal(page.slot().attributes["data-ready"], "");
  const frame = page.frame();
  page.pass(120000);
  assert.equal(page.frame(), frame);
  assert.equal(page.slot().hidden, false);
  assert.ok(page.sent().length > 5 && page.sent().length < 20, "보고 있는 동안 10초에 한 번쯤 묻는다");
});

test("확장이 없으면 2초 뒤 안내하고, [다시 확인]은 새로 고침이다", () => {
  const page = stage({ extension: false });
  page.screen.show();
  page.pass(1900);
  assert.doesNotMatch(page.host.text(), /없어요/);
  page.pass(300);
  assert.match(page.host.text(), /없어요/);
  page.host.querySelector("button").handlers.click();
  assert.equal(page.window.location.reloaded, 1);
});

test("확장이 화면보다 늦게 붙으면 안내를 치우고 다시 부른다", () => {
  const page = stage({ extension: false });
  page.screen.show();
  page.pass(3000);
  page.extension = true;
  page.say({ type: "mi-product-seo:here" }, page.window, ORIGIN);
  assert.ok(page.frame());
  assert.doesNotMatch(page.host.text(), /없어요/);
  page.ready();
  assert.equal(page.slot().attributes["data-ready"], "");
  page.say({ type: "mi-product-seo:here" }, page.window, ORIGIN);
  assert.equal(page.host.children.length, 1, "떠 있을 때 온 신호로 다시 만들지 않는다");
});

for (const late of [100, 1751, 1999, 2001]) {
  test(`확장이 ${late}ms 에 붙어도 연결된다`, () => {
    const page = stage({ extension: false });
    page.screen.show();
    page.pass(late);
    page.extension = true;
    page.say({ type: "mi-product-seo:here" }, page.window, ORIGIN);
    page.ready();
    assert.equal(page.slot().attributes["data-ready"], "");
    assert.doesNotMatch(page.host.text(), /없어요/);
  });
}

test("다른 메뉴를 보는 사이 확장이 붙었으면 돌아왔을 때 다시 부른다", () => {
  const page = stage({ extension: false });
  page.screen.show();
  page.pass(3000);
  page.host.offsetParent = null;
  page.extension = true;
  page.say({ type: "mi-product-seo:here" }, page.window, ORIGIN);
  assert.equal(page.frame(), null);
  page.host.offsetParent = {};
  page.screen.show();
  assert.ok(page.frame());
});

test("뜨기 전에 다른 메뉴로 간 사이 틀이 사라져도 빈 화면으로 남지 않는다", () => {
  const page = stage();
  page.screen.show();
  page.host.offsetParent = null;
  page.pass(60000);
  page.frame().remove();
  page.host.offsetParent = {};
  page.screen.show();
  page.ready();
  assert.equal(page.slot().attributes["data-ready"], "");
});

test("답을 기다리는 동안 창 크기를 계속 바꿔도 기한은 늘지 않는다", () => {
  const page = stage();
  page.answers = false;
  page.screen.show();
  for (let turn = 0; turn < 12; turn += 1) { page.pass(1000); page.fire("window", "resize"); }
  assert.match(page.host.text(), /끊겼어요/);
});

test("처음부터 답이 없으면 빈 화면 대신 안내한다", () => {
  const page = stage();
  page.screen.show();
  page.pass(9500);
  assert.doesNotMatch(page.host.text(), /끊겼어요/, "자료가 많으면 뜨는 데 몇 초 걸린다");
  page.pass(1000);
  assert.match(page.host.text(), /끊겼어요/);
});

test("보고 있는 동안 확장이 다시 켜져 답이 끊기면 안내한다", () => {
  const page = stage();
  page.screen.show();
  page.ready();
  page.answers = false;
  page.pass(15000);
  assert.match(page.host.text(), /끊겼어요/);
  assert.equal(page.slot().hidden, true);
});

test("끊겼다고 한 뒤에 답이 오면 하던 화면을 그대로 되살린다", () => {
  const page = stage();
  page.screen.show();
  page.ready();
  const frame = page.frame();
  page.answers = false;
  page.pass(15000);
  assert.match(page.host.text(), /끊겼어요/);
  page.answers = true;
  page.screen.show();
  page.pass(10);
  assert.equal(page.frame(), frame);
  assert.equal(page.slot().hidden, false);
  assert.doesNotMatch(page.host.text(), /끊겼어요/);
});

for (const [name, leave, back] of [
  ["다른 메뉴로 가면", (page) => { page.host.offsetParent = null; }, (page) => { page.host.offsetParent = {}; page.screen.show(); }],
  ["다른 탭으로 가면", (page) => { page.document.hidden = true; }, (page) => { page.document.hidden = false; page.fire("document", "visibilitychange"); }],
]) {
  test(`답을 기다리다 ${name} 끊겼다고 정하지 않고, 돌아와서 다시 묻는다`, () => {
    const page = stage();
    page.screen.show();
    page.ready();
    const frame = page.frame();
    page.answers = false;
    page.screen.show();
    leave(page);
    page.pass(60000);
    assert.doesNotMatch(page.host.text(), /끊겼어요/);
    page.answers = true;
    back(page);
    page.pass(20000);
    assert.equal(page.frame(), frame);
    assert.equal(page.slot().hidden, false);
  });
}

test("새 판으로 바뀌는 동안 그 틀을 감추고 안내하며, 그 뒤의 답은 듣지 않는다", () => {
  const page = stage();
  page.screen.show();
  page.say({ type: "mi-product-seo:updating", version: "0.5.1" });
  assert.doesNotMatch(page.host.text(), /새 판으로 바뀌었어요/, "아직 바뀌기 전이다");
  page.pass(1000);
  assert.match(page.host.text(), /새 판으로 바뀌었어요/);
  assert.equal(page.slot().hidden, true);
  page.ready();
  page.pass(60000);
  assert.match(page.host.text(), /새 판으로 바뀌었어요/);
});

test("끼운 틀이 아닌 곳에서 온 신호는 듣지 않는다", () => {
  const page = stage();
  page.screen.show();
  page.ready();
  page.say({ type: "mi-product-seo:updating" }, page.window, ORIGIN);
  page.say({ type: "mi-product-seo:updating" }, undefined, ORIGIN);
  page.say(null);
  assert.equal(page.slot().hidden, false);
  assert.doesNotMatch(page.host.text(), /새 판/);
});

test("휴대폰 폭에서는 확장을 부르지 않고 PC 로 안내한다", () => {
  const page = stage({ width: 390 });
  page.screen.show();
  assert.equal(page.calls().length, 0);
  assert.match(page.host.text(), /PC 크롬/);
  page.window.innerWidth = 1440;
  page.fire("window", "resize");
  assert.equal(page.calls().length, 1, "창을 넓히면 다시 부른다");
});

test("떼면 듣던 것을 모두 놓고 자리를 비우며, 늦게 온 신호로 되살아나지 않는다", () => {
  const page = stage();
  page.screen.show();
  page.ready();
  page.screen.destroy();
  assert.equal(page.host.children.length, 0);
  for (const bag of Object.values(page.listeners)) for (const runs of Object.values(bag)) assert.equal(runs.size, 0);
  page.pass(30000);
  assert.equal(page.host.children.length, 0);
});

test("자리는 관리자 화면에만 있고, 이 파일은 상품 자료를 받거나 보내지 않는다", () => {
  assert.match(admin, /<div data-product-seo-root><\/div>/);
  assert.doesNotMatch(client, /product-seo/);
  assert.doesNotMatch(source, /fetch\(|XMLHttpRequest|localStorage|sessionStorage|innerHTML|naver\.com|https?:\/\/(?!www\.w3\.org\/2000\/svg|pf\.kakao\.com\/)/);
});

test("순위는 떠 있다고 알려 온 확장에만, 바뀌었을 때만 넘긴다", () => {
  const page = stage();
  const posts = [];
  let ranks = { today: "2027-01-02", products: { 1234567890: [{ keyword: "컵", values: [1] }] } };
  page.window.MiRankBoard = { seriesOf: () => ranks, senderOf: () => "예시 대행사" };
  page.screen.show();
  const frame = page.frame().contentWindow;
  const before = frame.postMessage;
  frame.postMessage = (data, origin) => { posts.push([data.type, origin, data]); before(data); };
  page.fire("window", "mi-rank-drawn");
  assert.equal(posts.length, 0, "뜨기 전에는 넘기지 않는다");
  page.ready();
  const told = () => posts.filter(([type]) => type === "mi-product-seo:ranks");
  assert.equal(told().length, 1);
  assert.equal(told()[0][1], "chrome-extension://any", "받는 곳을 그 확장으로 정한다");
  assert.deepEqual(JSON.parse(JSON.stringify(told()[0][2])), { type: "mi-product-seo:ranks", ...ranks, sender: "예시 대행사" });
  page.fire("window", "mi-rank-drawn");
  assert.equal(told().length, 1, "같은 것을 되풀이해 넘기지 않는다");
  ranks = null;
  page.fire("window", "mi-rank-drawn");
  assert.deepEqual(JSON.parse(JSON.stringify(told()[1][2].products)), {});
  page.ready();
  assert.equal(told().length, 3, "틀이 새로 뜨면 다시 넘긴다");
  page.screen.destroy();
  ranks = { today: "2027-01-02", products: {} };
  page.fire("window", "mi-rank-drawn");
  assert.equal(told().length, 3);
});
