// 1.1.35 가벼운 수집: 한 쪽씩 열고, 찾으면 멈추고, 한 쪽도 두 번 열지 않는다.
import assert from "node:assert/strict";
import test from "node:test";

import {
  buildLightWindowFromPages,
  createChromeNativeProvider,
} from "./naver-shopping-native-host-core.mjs";
import {
  validateLightLocalWorkerWindow,
  validateStrictLocalWorkerWindow,
} from "../src/server/naver-shopping/local-worker-contract.mjs";
import { waitingAfterPause } from "../src/server/naver-shopping/collection-waiting.mjs";
import { lightFailureClass, lightMemberEnd, lightCoveredDepth, lightPageLimit } from "../src/server/naver-shopping/light-plan.mjs";

const NOW = Date.parse("2026-12-30T00:00:00.000Z");
const KEYWORD = "예시컵";
const request = () => ({
  schemaVersion: "mi.naver-shopping-organic-window.v1",
  keyword: KEYWORD,
  limit: 300,
  sort: "relevance",
  rankPolicy: "organic_only",
  deadlineAt: new Date(NOW + 10 * 60_000).toISOString(),
});
const product = (rank, more = {}) => ({
  type: "product",
  item: {
    collection: "product",
    rank,
    id: String(80000000000 + rank),
    parentCatalogId: "",
    mallId: "ncp_fixture_01",
    mallProductId: String(10000000000 + rank),
    stdCatalogMatchType: "0",
    productTitle: `예시 컵 ${rank}`,
    mallPcUrl: `https://smartstore.naver.com/example/products/${10000000000 + rank}`,
    imageUrl: `https://shopping-phinf.pstatic.net/main/${rank}.jpg`,
    mallName: "예시몰",
    brand: "예시",
    maker: "예시",
    category1Name: "생활/건강",
    category2Name: "주방용품",
    category3Name: "컵",
    category4Name: "",
    lowPrice: 10000 + rank,
    ...more,
  },
});
const page = (pageIndex, { total = 5000, ranks, list } = {}) => {
  const start = (pageIndex - 1) * 40 + 1;
  const organic = ranks || Array.from({ length: Math.max(0, Math.min(40, total - start + 1)) }, (_, i) => start + i);
  return {
    pageIndex,
    nextDataText: JSON.stringify({ props: { pageProps: {
      searchParam: { sort: "rel", pagingIndex: pageIndex, pagingSize: 40, viewType: "list", productSet: "total", query: KEYWORD },
      compositeList: { total, list: list || [{ type: "product", item: { collection: "product", adId: `ad-${pageIndex}` } }, ...organic.map((rank) => product(rank))] },
    } } }),
  };
};
function host(pages, { foundAt = null, fail = null, deny = null } = {}) {
  const opened = [];
  const slept = [];
  const asked = [];
  const order = [];
  let sequence = 0;
  const provider = createChromeNativeProvider({
    nowMs: () => NOW,
    random: () => 0.5,
    sleep: async (ms) => { slept.push(ms); order.push("쉼"); },
    async exchange(message) {
      assert.equal(message.pageStart, message.pageEnd, "한 번에 한 쪽만 부른다");
      opened.push(message.pageStart);
      order.push(`열기${message.pageStart}`);
      if (fail && fail.page === message.pageStart) { const error = new Error(fail.code); error.code = fail.code; throw error; }
      return { type: "collection", pages: [pages(message.pageStart)], captureId: `capture-${sequence += 1}` };
    },
  });
  // 서버와 같은 판단: 찾았거나, 정한 데까지 봤거나, 상품이 더 없으면 끝이다.
  const ends = [];
  const run = (depth) => provider.collectLight(request(), {
    depth,
    async openPage(page) { order.push(`허락${page}`); if (deny === page) throw new Error("light_page_denied:halted"); },
    async readPage(window) {
      asked.push(window.checkedCount);
      const end = lightMemberEnd({ matched: foundAt != null && window.items.some((item) => item.organicRank === foundAt), depth, window });
      if (end) ends.push(end);
      return Boolean(end);
    },
  });
  return { opened, slept, asked, order, ends, run };
}

test("첫 쪽에서 찾으면 한 쪽만 열고 멈춘다", async () => {
  const one = host((n) => page(n), { foundAt: 12 });
  const window = await one.run(200);
  assert.deepEqual(one.opened, [1]);
  assert.deepEqual(window.lightWindow, { version: "light-window-v1", depth: 200, pages: 1, mode: "strict" });
  assert.deepEqual(one.ends, ["found"]);
  assert.equal(window.checkedCount, 40);
  assert.deepEqual(one.slept, []);
});

test("80위까지 보기: 두 쪽을 열고, 다시 열지 않는다", async () => {
  const one = host((n) => page(n));
  const window = await one.run(80);
  assert.deepEqual(one.opened, [1, 2]);
  assert.deepEqual(one.ends, ["depth"]);
  assert.equal(window.checkedCount, 80);
  assert.deepEqual(one.asked, [40, 80]);
  assert.deepEqual(one.order, ["허락1", "열기1", "쉼", "허락2", "열기2"], "허락은 쉬고 난 뒤, 여는 바로 앞에서 받는다");
  assert.ok(one.slept.length === 1 && one.slept[0] >= 6000 && one.slept[0] < 12_000, "쪽 사이를 6~12초 쉰다");
});

test("200위 · 300위까지 보기: 다섯 쪽 · 여덟 쪽이 끝이다", async () => {
  const deep = host((n) => page(n));
  assert.equal((await deep.run(200)).checkedCount, 200);
  assert.deepEqual(deep.opened, [1, 2, 3, 4, 5]);
  const full = host((n) => page(n));
  const window = await full.run(300);
  assert.equal(window.checkedCount, 300);
  assert.deepEqual(full.opened, [1, 2, 3, 4, 5, 6, 7, 8]);
});

test("밀려난 상품은 찾는 쪽까지만 연다", async () => {
  const one = host((n) => page(n), { foundAt: 150 });
  const window = await one.run(200);
  assert.deepEqual(one.opened, [1, 2, 3, 4]);
  assert.deepEqual(one.ends, ["found"]);
  assert.equal(window.checkedCount, 160);
});

test("상품이 모자란 검색어는 끝까지 본 것으로 적고 더 열지 않는다", async () => {
  const one = host((n) => page(n, { total: 55 }));
  const window = await one.run(200);
  assert.deepEqual(one.opened, [1, 2]);
  assert.deepEqual(one.ends, ["market_end"]);
  assert.equal(window.checkedCount, 55);
});

test("보안 확인이나 오류가 나면 그 자리에서 끝낸다(다시 열지 않는다)", async () => {
  for (const code of ["naver_verification_required", "naver_network_restricted", "naver_page_timeout"]) {
    const one = host((n) => page(n), { fail: { page: 2, code } });
    await assert.rejects(one.run(200), (error) => error.code === code);
    assert.deepEqual(one.opened, [1, 2]);
  }
});

test("허락하지 않으면 열지 않는다", async () => {
  const one = host((n) => page(n), { deny: 3 });
  await assert.rejects(one.run(200), /light_page_denied/u);
  assert.deepEqual(one.opened, [1, 2]);
});

test("되풀이된 자리를 빼고도 정한 수만큼 셌을 때만 그 순위까지 다 본 것이다", () => {
  const seen = (pages, checkedCount, more = {}) => ({ lightWindow: { pages }, checkedCount, sourceExhausted: false, marketTotal: 5000, marketTotalStatus: "verified", ...more });
  assert.equal(lightMemberEnd({ depth: 80, window: seen(2, 80) }), "depth");
  assert.equal(lightMemberEnd({ depth: 80, window: seen(2, 79) }), "");
  assert.equal(lightMemberEnd({ depth: 80, window: seen(3, 118) }), "depth");
  assert.deepEqual([80, 200, 300].map(lightPageLimit), [3, 6, 8]);
  assert.deepEqual([[80, 170], [80, 200], [80, 79], [200, 300]].map(([depth, checked]) => lightCoveredDepth(depth, checked)), [80, 200, 80, 300]);
  assert.equal(lightMemberEnd({ depth: 200, window: seen(2, 80) }), "");
  assert.equal(lightMemberEnd({ depth: 300, window: seen(8, 300) }), "depth");
  assert.equal(lightMemberEnd({ matched: true, depth: 80, window: seen(2, 80) }), "found", "마지막 쪽에서 찾아도 찾은 것으로 적는다");
  // 상품이 더 없음은 전체 수와 맞을 때만
  const end = { sourceExhausted: true };
  assert.equal(lightMemberEnd({ depth: 200, window: seen(2, 55, { ...end, marketTotal: 55 }) }), "market_end");
  assert.equal(lightMemberEnd({ depth: 200, window: seen(2, 55, { ...end, marketTotal: 57 }) }), "market_end");
  assert.equal(lightMemberEnd({ depth: 200, window: seen(2, 80, { marketTotal: 80 }) }), "market_end", "딱 떨어지면 빈 쪽을 열어 보지 않는다");
  for (const bad of [{ marketTotal: 5000 }, { marketTotal: 60 }, { marketTotal: null, marketTotalStatus: "unavailable" }]) assert.equal(lightMemberEnd({ depth: 200, window: seen(2, 55, { ...end, ...bad }) }), "");
  assert.equal(lightMemberEnd({ depth: 200, window: seen(1, 0, { ...end, marketTotal: 0 }) }), "", "한 개도 안 나온 화면은 믿지 않는다");
});

test("순위 번호가 어긋난 쪽은 같은 자료를 화면 순서로 읽는다(다시 열지 않는다)", async () => {
  const one = host((n) => (n === 1
    ? page(1, { ranks: [...Array.from({ length: 20 }, (_, i) => i + 1), ...Array.from({ length: 20 }, (_, i) => i + 22)], list: undefined })
    : page(n, { ranks: Array.from({ length: 40 }, (_, i) => (n - 1) * 40 + 2 + i) })));
  const window = await one.run(80);
  assert.deepEqual(one.opened, [1, 2]);
  assert.equal(window.lightWindow.mode, "rendered");
  assert.equal(window.checkedCount, 80);
  assert.equal(window.items[79].organicRank, 80);
});

test("두 쪽에 걸쳐 나온 같은 상품은 보인 자리대로 센다", async () => {
  const one = host((n) => {
    if (n === 1) return page(1);
    const list = Array.from({ length: 40 }, (_, i) => product(41 + i));
    list[20] = product(61, { mallProductId: "10000000005", mallPcUrl: "https://smartstore.naver.com/example/products/10000000005" });
    return page(2, { list });
  });
  const window = await one.run(80);
  assert.equal(window.checkedCount, 80);
  assert.equal(window.items[60].sellerProductId, "10000000005");
  assert.deepEqual(one.opened, [1, 2]);
});

test("서버: 가벼운 창은 가벼운 검사로만, 예전 창은 예전 검사로만 받는다", async () => {
  const window = await host((n) => page(n)).run(80);
  const wire = JSON.parse(JSON.stringify(window));
  const read = validateLightLocalWorkerWindow(wire, { keyword: KEYWORD, depth: 80, nowMs: NOW });
  assert.equal(read.checkedCount, 80);
  assert.throws(() => validateLightLocalWorkerWindow(wire, { keyword: KEYWORD, depth: 200, nowMs: NOW }), /light_depth_mismatch/u);
  assert.throws(() => validateStrictLocalWorkerWindow(wire, { keyword: KEYWORD, nowMs: NOW }));
  assert.throws(() => validateLightLocalWorkerWindow({ ...wire, lightWindow: undefined }, { keyword: KEYWORD, depth: 80, nowMs: NOW }));
  assert.throws(() => validateLightLocalWorkerWindow(wire, { keyword: KEYWORD, depth: 80, nowMs: NOW + 60 * 60_000 }), /stale/u);
  // 연 쪽보다 많이 셌다고 하거나, 정한 깊이보다 많은 쪽을 열었다고 하면 받지 않는다
  for (const mark of [{ pages: 1 }, { pages: 4 }, { mode: "guess" }, { version: "x" }]) {
    assert.throws(() => validateLightLocalWorkerWindow({ ...wire, lightWindow: { ...wire.lightWindow, ...mark } }, { keyword: KEYWORD, depth: 80, nowMs: NOW }), /light_window_invalid|invalid/u, JSON.stringify(mark));
  }
});

test("한 쪽도 못 읽은 창은 만들지 않는다", () => {
  assert.throws(() => buildLightWindowFromPages(request(), [], { depth: 80, nowMs: NOW }), /pages_incomplete/u);
  assert.equal(buildLightWindowFromPages(request(), [page(1)], { depth: 80, nowMs: NOW }).lightWindow.pages, 1);
});

test("무엇을 봤는지 모르는 실패는 자료가 어긋난 실패보다 무겁게 본다", () => {
  const kind = (code) => { const { failureClass, haltReason } = lightFailureClass(code); return haltReason || failureClass; };
  for (const code of ["naver_verification_required", "naver_http_429", "naver_network_restricted"]) assert.equal(kind(code), "security_block", code);
  for (const code of ["light_page_unseen", "naver_next_data_missing", "naver_navigation_invalid"]) assert.equal(kind(code), "unreadable_page", code);
  for (const code of ["light_run_interrupted", "provider_deadline_exceeded", "native_host_exited", "naver_page_timeout", "provider_browser_collection_failed", "local_worker_collection_failed"]) assert.equal(kind(code), "unreadable", code);
  for (const code of ["provider_row_invalid", "naver_next_data_rank_drift", "provider_light_miss_doubtful", "local_worker_server_unreachable"]) assert.equal(kind(code), "ordinary", code);
  assert.equal(kind("light_page_denied:halted"), "release");
});

test("쉬는 동안은 기다린 것으로 세지 않지만, 쉬었다 실패하기를 되풀이해 4시간 넘게 저장이 없으면 센다", () => {
  const at = (text) => new Date(`2027-01-05T${text}:00+09:00`).toISOString();
  const wait = (now, committed, pause) => waitingAfterPause(at("08:00"), pause && at(pause), [committed], Date.parse(at(now)));
  assert.equal(wait("09:00", at("08:09"), "11:18"), at("11:18"), "정한 3시간을 쉬는 중");
  assert.equal(wait("12:05", at("08:09"), "11:18"), at("11:18"), "쉬고 나서 47분은 새 문턱(45분)이 본다");
  assert.equal(wait("12:30", at("08:20"), "14:20"), at("08:00"), "또 쉬는 중이지만 4시간 넘게 저장이 없다");
  assert.equal(wait("11:00", "2027-01-04T10:00:00Z", "11:09"), at("11:09"), "밤은 세지 않는다: 아침 8시부터 3시간");
  assert.equal(wait("12:01", "2027-01-04T10:00:00Z", "14:00"), at("08:00"));
  assert.equal(wait("09:00", at("08:09"), null), at("08:00"));
  // 낮 1시 30분에 다 잰 날, 저녁 6시 차례의 첫 실패로 쉬는 것은 멈춤이 아니다.
  assert.equal(waitingAfterPause(at("18:00"), at("21:00"), [at("13:30")], Date.parse(at("20:30"))), at("21:00"));
  for (const empty of ["", null]) assert.equal(waitingAfterPause(empty, at("11:00"), []), empty);
});
