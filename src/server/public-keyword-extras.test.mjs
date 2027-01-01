import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { countRecentPostdates } from "./handlers/keyword-research.mjs";
import { PUBLIC_CONTENT_LIMIT, PUBLIC_EXTRA_LIMIT, bidsByKeyword, createPublicKeywordExtras } from "./public-keyword-extras.mjs";
import { createPublicKeywordLookupHandler } from "./public-keyword-lookup.mjs";
import { PublicRelatedLimitError } from "./public-related-keywords.mjs";

const env = { NAVER_SEARCHAD_API_KEY: "k", NAVER_SEARCHAD_SECRET_KEY: "s", NAVER_SEARCHAD_CUSTOMER_ID: "1",
  NAVER_API_HUB_MODE: "hub", NAVER_API_HUB_CLIENT_ID: "hub-id", NAVER_API_HUB_CLIENT_SECRET: "hub-secret" };
const AT = Date.parse("2026-12-31T03:00:00Z");
const item = (keyword, pc = 100, mobile = 900) => ({ relKeyword: keyword, monthlyPcQcCnt: pc, monthlyMobileQcCnt: mobile, monthlyAvePcClkCnt: 1, monthlyAveMobileClkCnt: 9, monthlyAvePcCtr: 1, monthlyAveMobileCtr: 1, compIdx: "중간", plAvgDepth: 9 });
const exact = { keyword: "캠핑의자", volume: 48200, volumeLabel: "48,200", clicks: 168.7, ctr: 0.35, competition: "높음", adDepth: 10 };

// 검색광고(입찰가·예상·키워드 도구)와 검색 API 를 흉내 낸다. fail 에 적은 것만 500 을 준다.
function fixture({ fail = [], searchType = "application/json", searchBody, bidType, thrown, kinItems, warn = () => {}, total = 1234, consume = async () => {}, now = AT, bid = 1480 } = {}) {
  const calls = [];
  const state = { calls, now };
  state.fetchImpl = async (raw, options = {}) => {
    const url = new URL(raw);
    const body = options.body ? JSON.parse(options.body) : null;
    const name = /blog/u.test(url.pathname) ? (url.searchParams.get("display") === "1" ? "blog" : "recent") : /cafe/u.test(url.pathname) ? "cafe" : /kin/u.test(url.pathname) ? "kin"
      : url.pathname.includes("average-position-bid") ? "bids" : url.pathname.includes("performance-bulk") ? "bulk" : url.pathname.includes("performance") ? "expected" : "rows";
    calls.push({ name, url, body });
    if (thrown && ["blog", "recent", "cafe", "kin"].includes(name)) throw thrown;
    if (name === "bids" && bidType) return new Response(JSON.stringify({ estimate: [] }), { headers: { "content-type": bidType } });
    if (fail.includes(name)) return Response.json({ secret: "hidden" }, { status: 500 });
    if (name === "bids") return Response.json({ device: "MOBILE", estimate: body.items.map((entry) => ({ keyword: entry.key, position: entry.position, bid: bid && bid - (entry.position - 1) * 100 })) });
    if (name === "expected") return Response.json({ estimate: [{ bid: body.bids[0], clicks: 212, impressions: 9000, cost: 313760 }] });
    if (name === "bulk") return Response.json({ items: [{ keyword: "안물은말", clicks: 1, cost: 1 }, ...body.items.map((entry, index) => ({ ...entry, clicks: 10 + index, cost: 5000 + index }))] });
    if (name === "rows") return Response.json({ keywordList: [item("엉뚱한말"), ...url.searchParams.get("hintKeywords").split(",").filter((word) => word !== "없는말").map((word) => item(word))] });
    const items = name === "recent" ? [{ postdate: "20261230" }, { postdate: "20261202" }, { postdate: "20261001" }]
      : name === "kin" && kinItems ? kinItems : name === "kin" ? [{ title: "<b>캠핑</b> 의자 &quot;추천&quot; &amp; 질문", link: "https://kin.naver.com/qna/detail.naver?docId=1" }, { title: "가짜", link: "https://evil.example/x" }] : [];
    const answer = new Response(searchBody ?? JSON.stringify({ total, items }), { headers: { "content-type": searchType || "x" } });
    if (!searchType) answer.headers.delete("content-type"); // 글 본문이면 Response 가 text/plain 을 스스로 붙인다
    return answer;
  };
  state.load = createPublicKeywordExtras({ env, fetchImpl: state.fetchImpl, now: () => state.now, consume, warn });
  state.count = (name) => calls.filter((call) => call.name === name).length;
  return state;
}

// 2027-01-01 운영에서 글 수만 늘 비었다. 같은 API 를 종류 표시(content-type)를 따지지 않고 읽는 로그인 화면에서는 나왔다.
test("글 수는 응답의 종류 표시가 무엇이든 본문이 JSON 이면 읽는다", async () => {
  for (const searchType of ["text/json;charset=UTF-8", "text/plain", "application/octet-stream", ""]) {
    const out = await fixture({ searchType }).load(["캠핑의자"], exact);
    assert.deepEqual([out.content?.blog?.total, out.content?.cafe?.total, out.content?.kin?.total, out.missing], [1234, 1234, 1234, []], searchType);
  }
});

test("글 수를 받지 못하면 어디서 왜 막혔는지 고정된 이름만 남긴다(낱말·주소·열쇠·본문은 남기지 않는다)", async () => {
  const lines = [];
  const warn = (...args) => lines.push(args.join(" "));
  const html = await fixture({ searchBody: "<html>secret-body</html>", warn }).load(["비밀낱말"], exact);
  assert.deepEqual([html.content, html.missing], [null, ["content"]]);
  await fixture({ fail: ["cafe"], warn }).load(["비밀낱말"], exact);
  assert.deepEqual(lines, [
    "public_keyword_content_incomplete blog=invalid_response recent=invalid_response cafe=invalid_response kin=invalid_response",
    "public_keyword_content_incomplete cafe=http_500",
  ]);
  await fixture({ warn }).load(["비밀낱말"], exact);
  assert.equal(lines.length, 2, "다 받았으면 남기지 않는다");
  await fixture({ warn, thrown: new Error("http_500 https://example.test/?query=비밀낱말 hub-secret") }).load(["비밀낱말"], exact);
  assert.equal(lines[2], "public_keyword_content_incomplete blog=network recent=network cafe=network kin=network");
  await fixture({ warn, consume: async (scope) => { if (scope === "content-6h") throw new PublicRelatedLimitError("rate_unavailable"); } }).load(["비밀낱말"], exact);
  assert.equal(lines[3], "public_keyword_content_incomplete limit=unavailable");
  const kept = await fixture({ fail: ["cafe"], warn: () => { throw new Error("log"); } }).load(["비밀낱말"], exact);
  assert.equal(kept.content.blog.total, 1234, "기록이 실패해도 받은 글 수는 나간다");
});

test("검색광고 응답은 지금처럼 종류 표시가 application/json 일 때만 믿는다", async () => {
  const out = await fixture({ bidType: "text/html" }).load(["캠핑의자"], exact);
  assert.deepEqual([out.bids, out.missing, out.content.blog.total], [null, ["bids"], 1234]);
});

test("한 낱말: 1·3·5위 입찰가, 1위 기준 한 달 예상, 글 수와 질문", async () => {
  const f = fixture();
  const out = await f.load(["캠핑 의자"], exact);
  assert.deepEqual(out.bids, { device: "MOBILE", rank1: 1480, rank3: 1280, rank5: 1080, expected: { clicks: 212, cost: 313760 } });
  assert.deepEqual(out.compare, []);
  assert.deepEqual(out.missing, []);
  assert.deepEqual(out.content, { blog: { total: 1234, capped: false, recent30d: 2, recentOf: 3, recentSort: "date" }, cafe: { total: 1234, capped: false },
    kin: { total: 1234, capped: false, questionsSort: "date", questions: [{ title: '캠핑 의자 "추천" & 질문', link: "https://kin.naver.com/qna/detail.naver?docId=1" }] } });
  assert.deepEqual(f.calls.find((call) => call.name === "expected").body, { device: "MOBILE", keywordplus: false, key: "캠핑의자", bids: [1480] });
  assert.equal(f.count("rows"), 0, "견줄 낱말이 없으면 키워드 도구를 더 부르지 않는다");
});

test("다섯 낱말: 검색광고는 네 번만 부르고, 원자료에 없는 낱말은 숫자를 비운다", async () => {
  const f = fixture();
  const out = await f.load(["캠핑 의자", "접이식 의자", "없는말", "릴렉스체어", "로우체어"], exact);
  assert.deepEqual(out.compare.map((row) => [row.keyword, row.volume, row.bid1]), [["캠핑 의자", 48200, 1480], ["접이식 의자", 1000, 1480], ["없는말", null, 1480], ["릴렉스체어", 1000, 1480], ["로우체어", 1000, 1480]]);
  assert.deepEqual([f.count("bids"), f.count("expected"), f.count("bulk"), f.count("rows")], [1, 1, 1, 1]);
  assert.deepEqual(out.compare.map((row) => [row.expectedClicks, row.expectedCost]), [[212, 313760], [10, 5000], [11, 5001], [12, 5002], [13, 5003]], "물은 낱말의 줄에만 붙인다");
  assert.deepEqual(f.calls.find((call) => call.name === "bulk").body.items[0], { keyword: "접이식의자", bid: 1480, device: "MOBILE", keywordplus: false });
  assert.equal(f.calls.find((call) => call.name === "bids").body.items.length, 15);
  assert.deepEqual(out.compare.map((row) => [row.bid3, row.bid5]), Array(5).fill([1280, 1080]));
  // 견줌표의 '모바일 비중'에 쓰는 PC·모바일 검색수: 키워드 도구가 준 값 그대로, 원자료에 없는 낱말과 값이 없는 조회어는 비운다
  assert.deepEqual(out.compare.map((row) => [row.pcVolume, row.mobileVolume]), [[null, null], [100, 900], [null, null], [100, 900], [100, 900]]);
});

test("견줌 줄은 10 미만 기기의 상한 글도 함께 준다(①과 ③의 모바일 비중이 같은 셈이 되게)", async () => {
  const f = fixture();
  const fetchImpl = f.fetchImpl;
  // 키워드 도구가 PC 검색수를 '< 10' 으로 준 낱말
  const load = createPublicKeywordExtras({ env, now: () => AT, fetchImpl: async (raw, options) => new URL(raw).pathname.endsWith("/keywordstool")
    ? Response.json({ keywordList: [item("접이식의자", "< 10", 100)] }) : fetchImpl(raw, options) });
  const out = await load(["캠핑 의자", "접이식 의자"], { ...exact, pcVolume: null, mobileVolume: 100, pcVolumeLabel: "< 10", mobileVolumeLabel: "100" });
  assert.deepEqual(out.compare.map((row) => [row.pcVolume, row.pcVolumeLabel, row.mobileVolume, row.mobileVolumeLabel]), [[null, "< 10", 100, "100"], [null, "< 10", 100, "100"]]);
});

test("붙들어 둔 글 수라도 '최근 30일'은 보낼 때마다 그때 기준으로 센다(한국 오전 9시를 넘기면 회원 화면과 함께 바뀐다)", async () => {
  // 글 날짜: 2026-12-30 · 2026-12-02 · 2026-10-01
  const f = fixture({ now: Date.parse("2027-01-01T08:00:00+09:00") });
  const early = await f.load(["캠핑의자"], exact);
  assert.equal(early.content.blog.recent30d, 2);
  assert.equal(countRecentPostdates([{ postdate: "20261230" }, { postdate: "20261202" }, { postdate: "20261001" }], f.now), 2);
  f.now = Date.parse("2027-01-01T09:01:00+09:00");
  const late = await f.load(["캠핑의자"], exact);
  assert.equal(late.content.blog.recent30d, 1, "붙든 값(2)을 그대로 보내지 않는다");
  assert.equal(countRecentPostdates([{ postdate: "20261230" }, { postdate: "20261202" }, { postdate: "20261001" }], f.now), 1);
  assert.equal(f.count("recent"), 1, "네이버는 다시 부르지 않는다");
  assert.deepEqual(Object.keys(late.content.blog).sort(), ["capped", "recent30d", "recentOf", "recentSort", "total"], "글 날짜 목록은 밖으로 나가지 않는다");
});

test("이름 없는 입찰가 줄은 낱말이 하나일 때만 믿는다", () => {
  const payload = { estimate: [{ position: 1, bid: 500 }] };
  assert.equal(bidsByKeyword(payload, ["가"]).get("가")[1], 500);
  assert.throws(() => bidsByKeyword(payload, ["가", "나"]), /invalid_response/u);
  assert.deepEqual(bidsByKeyword({ estimate: [{ keyword: "가", position: 1, bid: 0 }] }, ["가"]).get("가"), {}, "0 은 입찰가 없음");
  assert.deepEqual(bidsByKeyword({ estimate: [] }, ["가"]).get("가"), {});
  for (const broken of [null, {}, { estimate: "x" }, { estimate: [{}] }, { estimate: [{ keyword: "다른말", position: 1, bid: 500 }] }]) assert.throws(() => bidsByKeyword(broken, ["가"]), /invalid_response/u, "모양이 다른 답을 '입찰가 없음'으로 저장하지 않는다");
});

test("저마다 따로 실패한다: 실패한 칸만 비고 나머지는 나간다", async () => {
  const noBids = await fixture({ fail: ["bids"] }).load(["가", "나"], exact);
  assert.equal(noBids.bids, null);
  assert.deepEqual(noBids.compare.map((row) => row.bid1), [null, null]);
  assert.equal(noBids.content.cafe.total, 1234);
  const noExpected = await fixture({ fail: ["expected"] }).load(["가"], exact);
  assert.deepEqual([noExpected.bids.rank1, noExpected.bids.expected], [1480, null]);
  const noRows = await fixture({ fail: ["rows"] }).load(["가", "나"], exact);
  assert.deepEqual([noRows.compare[1].volume, noRows.compare[1].bid1, noRows.missing], [null, 1480, ["compare"]], "검색수만 못 받으면 입찰가는 보인다");
  assert.equal((await fixture({ fail: ["rows", "bids"] }).load(["가", "나"], exact)).compare, null, "넣었지만 못 받은 것과 넣지 않은 것을 가른다");
  for (const [name, told] of [["bids", "bids"], ["expected", "expected"], ["bulk", "expected"], ["rows", "compare"], ["blog", "content"], ["recent", "content"], ["cafe", "content"], ["kin", "content"]]) {
    assert.deepEqual((await fixture({ fail: [name] }).load(["가", "나"], exact)).missing, [told], `${name} 을 못 받은 것을 바르게 알려야 한다`);
  }
  assert.equal((await fixture({ fail: ["blog", "recent", "cafe", "kin"] }).load(["가"], exact)).content, null);
  const noRecent = await fixture({ fail: ["recent"] }).load(["가"], exact);
  assert.deepEqual(noRecent.content.blog, { total: 1234, capped: false, recent30d: null, recentOf: null, recentSort: null });
  const free = await fixture({ bid: 0 }).load(["가"], null);
  assert.deepEqual([free.bids, free.missing], [null, []], "입찰가를 주지 않는 낱말은 0원으로 적지 않고, 다시 받으라고 하지도 않는다");
});

test("다 받은 것만 하루 저장한다", async () => {
  const f = fixture();
  await f.load(["가"], exact); await f.load(["가"], exact);
  assert.equal(f.calls.length, 6);
  f.now += 24 * 60 * 60_000 + 1;
  await f.load(["가"], exact);
  assert.equal(f.calls.length, 12);
  const part = fixture({ fail: ["kin"] });
  await part.load(["가"], exact); await part.load(["가"], exact);
  assert.equal(part.count("bids"), 1); assert.equal(part.count("blog"), 2, "일부만 받은 글 수는 다음에 다시 받는다");
});

test("글 수 한도: 6시간 100번을 넘으면 글 수만 비우고 검색 API 를 부르지 않는다", async () => {
  const seen = [];
  const f = fixture({ consume: async (...args) => { seen.push(args); if (args[0] === "content-6h") throw new PublicRelatedLimitError("rate_limited", 60); } });
  const out = await f.load(["가"], exact);
  assert.deepEqual(seen, [["extra-minute", "", PUBLIC_EXTRA_LIMIT.windowSeconds, PUBLIC_EXTRA_LIMIT.count], ["content-6h", "", PUBLIC_CONTENT_LIMIT.windowSeconds, PUBLIC_CONTENT_LIMIT.count]]);
  assert.equal(out.keep, false, "한도가 풀리면 나오게 화면이 하루 붙들지 않는다");
  assert.equal(out.content, null); assert.equal(out.bids.rank1, 1480); assert.deepEqual(out.missing, [], "한도를 다 쓴 것은 다시 받아도 나오지 않는다");
  assert.equal(f.calls.some((call) => ["blog", "recent", "cafe", "kin"].includes(call.name)), false);
  assert.ok(PUBLIC_CONTENT_LIMIT.count * 4 * (86_400 / PUBLIC_CONTENT_LIMIT.windowSeconds) <= 1_600, "하루 5,000건 가운데 1,600건까지");
});

test("2027-01-25 뒤: 20개까지만 묻고, 200건은 '이상'으로 알린다", async () => {
  const out = await fixture({ now: Date.parse("2027-01-26T03:00:00Z"), total: 200 }).load(["가"], exact);
  assert.equal(out.content.blog.capped, true);
  assert.equal(out.content.blog.recentSort, "sim");
  assert.equal(out.content.kin.questionsSort, "sim");
});

test("네이버가 막으면(429) 1분 쉬고, 답이 없으면 6초에 끊고 0.25초 안에 답한다", async (t) => {
  let hits = 0;
  const busy = createPublicKeywordExtras({ env: { ...env, NAVER_API_HUB_CLIENT_ID: "" }, now: () => AT, fetchImpl: async () => { hits += 1; return Response.json({}, { status: 429 }); } });
  assert.equal((await busy(["가"], exact)).bids, null);
  const first = hits;
  await busy(["나"], exact);
  assert.equal(hits, first, "쉬는 동안 검색광고를 부르지 않는다");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const stuck = createPublicKeywordExtras({ env, now: () => AT, fetchImpl: () => new Promise(() => {}) })(["가", "나"], exact);
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(6_000);
  t.mock.timers.tick(250);
  assert.deepEqual(await stuck, { bids: null, compare: null, content: null, missing: ["bids", "compare", "content"], keep: true });
});

test("조회 주소: 견줄 낱말은 넷까지, 같은 말은 한 번, 잘못된 낱말은 한도도 쓰지 않는다", async () => {
  const asked = []; let consumed = 0;
  const handler = createPublicKeywordLookupHandler({ env: {}, consume: async () => { consumed += 1; }, loadRows: async () => ({ exact: null, related: [] }),
    loadExtras: async (words) => { asked.push(words); return { bids: null, compare: [], content: null, missing: [], keep: true }; } });
  const call = (words) => handler(new Request("https://x/api/public/keyword-lookup?" + new URLSearchParams([["keyword", words[0]], ...words.slice(1).map((word) => ["compare", word])])), { clientIp: "203.0.113.7" });
  assert.deepEqual((await (await call(["가 나", "가나", "다", " 다 ", "라", "마", "바"])).json()).words, ["가 나", "다", "라", "마", "바"]);
  assert.deepEqual(asked, [["가 나", "다", "라", "마", "바"]]);
  const used = consumed;
  assert.equal((await (await call(["가", "나", "다", "라", "마", "바"])).json()).reason, "too_many");
  for (const bad of ["", "x".repeat(61), "나,다", "나，다", "\u0000"]) assert.equal((await (await call(["가", bad])).json()).reason, "keyword_required");
  assert.equal((await (await call(["가,나"])).json()).reason, "keyword_required", "한 칸에 여러 낱말을 넣지 못한다");
  assert.equal(consumed, used);
  const broken = createPublicKeywordLookupHandler({ env: {}, consume: async () => {}, loadRows: async () => ({ exact: null, related: [] }), loadExtras: async () => { throw new Error("private"); } });
  const body = await (await broken(new Request("https://x/?keyword=a&compare=b"), { clientIp: "203.0.113.7" })).json();
  assert.deepEqual([body.ok, body.bids, body.compare, body.content, body.missing], [true, null, null, null, ["bids", "compare", "content"]]);
});

test("데이터랩 자료(추이·요일·연령·성별·시즌)는 부르지도 내보내지도 않는다", async () => {
  const source = fs.readFileSync(new URL("./public-keyword-extras.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(source.replace(/^\/\/.*$/gmu, ""), /datalab|shopping/iu);
  const f = fixture();
  assert.doesNotMatch(JSON.stringify(await f.load(["가"], exact)), /age|gender|trend|month|season|week/iu);
  assert.ok(f.calls.every((call) => !/datalab|shopping/iu.test(call.url.href)));
});

test("견줄 낱말만 바꿔 가며 부르는 길: 분당 6번을 넘으면 검색광고를 부르지 않고 못 받았다고 알린다", async () => {
  let left = PUBLIC_EXTRA_LIMIT.count;
  const f = fixture({ consume: async (scope) => { if (scope === "extra-minute" && left-- <= 0) throw new PublicRelatedLimitError("rate_limited", 30); } });
  for (let n = 0; n < 6; n++) assert.deepEqual((await f.load(["가", `낱말${n}`], exact)).missing, []);
  const before = f.count("bids") + f.count("rows") + f.count("expected") + f.count("bulk");
  const blocked = await f.load(["가", "일곱째"], exact);
  assert.deepEqual([blocked.bids, blocked.compare, blocked.missing], [null, null, ["bids", "compare"]]);
  assert.equal(f.count("bids") + f.count("rows") + f.count("expected") + f.count("bulk"), before);
  assert.deepEqual((await f.load(["가", "낱말0"], exact)).missing, [], "저장된 답은 한도를 쓰지 않는다");
});

test("다른 금액·다른 낱말의 예상은 붙이지 않고, 띄어쓰기가 다른 말의 글 수를 섞지 않는다", async () => {
  const wrong = fixture();
  const send = wrong.fetchImpl;
  const load = createPublicKeywordExtras({ env, now: () => AT, fetchImpl: async (raw, options) => {
    if (String(raw).includes("/performance/keyword")) return Response.json({ keyword: "가", estimate: [{ bid: 70, clicks: 1, cost: 70 }] });
    if (String(raw).includes("/performance-bulk")) return Response.json({ items: [{ keyword: "나", bid: 70, clicks: 1, cost: 70 }] });
    return send(raw, options);
  } });
  const out = await load(["가", "나"], exact);
  assert.deepEqual([out.bids.expected, out.compare[1].expectedCost, out.missing], [null, null, ["expected"]]);
  const f = fixture();
  await f.load(["아버지가 방에"], exact); await f.load(["아버지 가방에"], exact);
  assert.deepEqual(f.calls.filter((call) => call.name === "blog").map((call) => call.url.searchParams.get("query")), ["아버지가 방에", "아버지 가방에"]);
});

test("답이 여러 개 달린 같은 질문은 한 번만 보여 준다(부르는 횟수는 그대로)", async () => {
  const link = (id) => `https://kin.naver.com/qna/detail.naver?docId=${id}`;
  const f = fixture({ kinItems: [{ title: "같은 <b>질문</b>", link: "https://evil.example/x" }, { title: "같은 <b>질문</b>", link: link("1&answerNo=6") }, { title: "같은 질문", link: link("1&answerNo=5") }, { title: "다른 질문", link: link(2) }, { title: "셋째", link: link(3) }] });
  const out = await f.load(["캠핑의자"], exact);
  assert.deepEqual(out.content.kin.questions, [{ title: "같은 질문", link: link("1&answerNo=6") }, { title: "다른 질문", link: link(2) }]);
  assert.equal(f.count("kin"), 1);
  assert.equal(f.calls.find((call) => call.name === "kin").url.searchParams.get("display"), "10");
});

test("최근 30일은 회원 화면과 같은 셈이다(어느 시각에 조회해도 두 화면의 숫자가 같다)", async () => {
  const items = [{ postdate: "20261231" }, { postdate: "20261202" }, { postdate: "20261201" }, { postdate: "20261130" }, { postdate: "엉뚱한값" }];
  const load = (now) => createPublicKeywordExtras({ env, now: () => now, fetchImpl: async (raw) => Response.json({ total: 5, estimate: [], items: String(raw).includes("blog") ? items : [] }) })(["가"], exact);
  for (const [at, count] of [["2026-12-31T00:30:00+09:00", 3], ["2026-12-31T08:00:00+09:00", 3], ["2026-12-31T09:00:00+09:00", 3], ["2026-12-31T09:01:00+09:00", 2], ["2026-12-31T23:59:00+09:00", 2]]) {
    const now = Date.parse(at);
    assert.equal((await load(now)).content.blog.recent30d, count, at);
    assert.equal(countRecentPostdates(items, now), count, `회원 화면의 셈 ${at}`);
  }
});

test("남은 시간이 없으면 한도도 쓰지 않고 바로 답한다", async () => {
  const never = () => assert.fail("부르면 안 된다");
  const out = await createPublicKeywordExtras({ env, now: () => AT, fetchImpl: never, consume: never })(["가"], exact, 200);
  assert.deepEqual([out.bids, out.content, out.missing], [null, null, ["bids", "content"]]);
});

test("예상만 늦으면 먼저 받은 입찰가와 다른 낱말의 예상은 살린다", async () => {
  const base = fixture();
  const load = createPublicKeywordExtras({ env, now: () => AT, fetchImpl: (raw, options = {}) => String(raw).includes("/performance/keyword")
    ? new Promise((resolve, reject) => { options.signal.addEventListener("abort", () => reject(new Error("aborted"))); }) : base.fetchImpl(raw, options) });
  const out = await load(["가", "나"], exact, 700);
  assert.deepEqual([out.bids.rank1, out.bids.expected, out.compare[1].expectedCost, out.missing], [1480, null, 5000, ["expected"]]);
  assert.equal(out.content.cafe.total, 1234);
});

test("글 수는 한국 자정이 지나면 다시 받고, 입찰가는 하루 저장한 것을 쓴다", async () => {
  const f = fixture({ now: Date.parse("2026-12-31T23:50:00+09:00") });
  await f.load(["가"], exact);
  f.now += 20 * 60_000;
  await f.load(["가"], exact);
  assert.deepEqual([f.count("blog"), f.count("bids")], [2, 1]);
});
