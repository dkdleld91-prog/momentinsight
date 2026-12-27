import assert from "node:assert/strict";
import test from "node:test";
import { POST_BATCH, VendorError, createAiVendor, otherQuestion, readTask } from "./ai-vendor.mjs";

// 수집 업체 통신. 실제 요청은 없다(가짜 fetch). 열쇠·업체가 보낸 글이 오류에 실리지 않는지도 본다.
const KEY = Buffer.from("login@example.com:not-a-real-password").toString("base64");

function fakeFetch(reply) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers, body: init.body ? JSON.parse(init.body) : null });
    const made = await reply(url, init);
    if (made instanceof Error) throw made;
    return new Response(typeof made.body === "string" ? made.body : JSON.stringify(made.body), { status: made.status ?? 200 });
  };
  return { fetchImpl, calls };
}
const failsWith = (code) => (error) => error instanceof VendorError && error.code === code && !String(error.message).includes(KEY);

test("열쇠 모양이 아니면 설정 전이고, 어떤 요청도 나가지 않는다", async () => {
  const { fetchImpl, calls } = fakeFetch(() => ({ body: { tasks: [] } }));
  for (const key of [undefined, "", "아이디:암호", "abc", Buffer.from("콜론없는값콜론없는값").toString("base64")]) {
    const vendor = createAiVendor({ key, fetchImpl });
    assert.equal(vendor.configured, false);
    // eslint-disable-next-line no-await-in-loop
    await assert.rejects(vendor.balance(), failsWith("vendor_unconfigured"));
  }
  assert.equal(calls.length, 0);
  assert.equal(createAiVendor({ key: KEY, fetchImpl }).configured, true);
});

test("남은 금액을 읽고, 거절·무응답·이상한 답은 고정 부호로만 알린다", async () => {
  const good = fakeFetch(() => ({ body: { tasks: [{ status_code: 20000, result: [{ money: { balance: 0.7392 } }] }] } }));
  const vendor = createAiVendor({ key: KEY, fetchImpl: good.fetchImpl });
  assert.equal(await vendor.balance(), 0.7392);
  assert.equal(good.calls[0].url, "https://api.dataforseo.com/v3/appendix/user_data");
  assert.equal(good.calls[0].method, "GET");
  assert.equal(good.calls[0].headers.authorization, `Basic ${KEY}`);

  const cases = [
    [() => ({ status: 401, body: { status_message: `wrong ${KEY}` } }), "vendor_denied"],
    [() => ({ status: 403, body: {} }), "vendor_denied"],
    [() => ({ status: 500, body: { tasks: [] } }), "vendor_no_response"],
    [() => ({ body: "<html>" }), "vendor_no_response"],
    [() => ({ body: { tasks: [{ status_code: 20000, result: [{ money: {} }] }] } }), "vendor_no_response"],
    // 숫자가 아닌 값(true·글자·배열)과 실패 부호의 금액은 금액으로 읽지 않는다(금액을 모르면 보내지 않는다).
    [() => ({ body: { tasks: [{ status_code: 20000, result: [{ money: { balance: true } }] }] } }), "vendor_no_response"],
    [() => ({ body: { tasks: [{ status_code: 20000, result: [{ money: { balance: "12" } }] }] } }), "vendor_no_response"],
    [() => ({ body: { tasks: [{ status_code: 20000, result: [{ money: { balance: [7] } }] }] } }), "vendor_no_response"],
    [() => ({ body: { tasks: [{ status_code: 20000, result: [{ money: { balance: -1 } }] }] } }), "vendor_no_response"],
    [() => ({ body: { tasks: [{ status_code: 50001, result: [{ money: { balance: 3 } }] }] } }), "vendor_no_response"],
    [() => new Error(`connect failed ${KEY}`), "vendor_no_response"],
  ];
  for (const [reply, code] of cases) {
    // eslint-disable-next-line no-await-in-loop
    await assert.rejects(createAiVendor({ key: KEY, fetchImpl: fakeFetch(reply).fetchImpl }).balance(), failsWith(code));
  }
});

test("질문은 글만 보낸다(대한민국·한국어, 챗GPT 만 웹 검색 강제) — 접수 번호는 꼬리표로 맞춘다", async () => {
  const asks = [{ id: "ask-1", question: "강남 치과 추천해줘" }, { id: "ask-2", question: "임플란트 잘하는 곳 알려줘" }, { id: "ask-3", question: "교정 어디가 좋아?" }];
  // 업체가 순서를 바꿔 돌려줘도 꼬리표(tag)로 제 요청을 찾는다. ask-2 는 접수 실패.
  const reply = () => ({ body: { tasks: [
    { id: "11111111-aaaa", status_code: 20100, cost: 0.0012, data: { tag: "ask-3" } },
    { id: "22222222-bbbb", status_code: 40501, cost: 0, data: { tag: "ask-2" } },
    { id: "33333333-cccc", status_code: 20100, cost: 0.0012, data: { tag: "ask-1" } },
  ] } });
  const chat = fakeFetch(reply);
  const vendor = createAiVendor({ key: KEY, fetchImpl: chat.fetchImpl });
  assert.deepEqual(await vendor.post("chatgpt", asks), [
    { id: "ask-1", vendorId: "33333333-cccc", cost: 0.0012 }, { id: "ask-2", failed: true }, { id: "ask-3", vendorId: "11111111-aaaa", cost: 0.0012 },
  ]);
  // 업체 내부 오류(5xxxx)로 돌아온 요청은 접수됐는지 알 수 없다: 실패로 읽지 않는다(실패로 읽으면 다시 보내 돈이 두 번 나갈 수 있다).
  const shaky = createAiVendor({ key: KEY, fetchImpl: fakeFetch(() => ({ body: { tasks: [
    { id: "77777777-aaaa", status_code: 50000, data: { tag: "ask-1" } }, { id: "88888888-bbbb", status_code: 40210, data: { tag: "ask-2" } }, { status_code: 20100, data: { tag: "ask-3" } },
  ] } })).fetchImpl });
  assert.deepEqual(await shaky.post("chatgpt", asks), [{ id: "ask-1", unknown: true }, { id: "ask-2", failed: true }, { id: "ask-3", unknown: true }]);
  assert.equal(chat.calls[0].url, "https://api.dataforseo.com/v3/ai_optimization/chat_gpt/llm_scraper/task_post");
  assert.deepEqual(chat.calls[0].body[0], { keyword: "강남 치과 추천해줘", location_code: 2410, language_code: "ko", priority: 1, tag: "ask-1", force_web_search: true });

  const gem = fakeFetch(reply);
  await createAiVendor({ key: KEY, fetchImpl: gem.fetchImpl }).post("gemini", asks);
  assert.equal(gem.calls[0].url, "https://api.dataforseo.com/v3/ai_optimization/gemini/llm_scraper/task_post");
  assert.deepEqual(Object.keys(gem.calls[0].body[0]), ["keyword", "location_code", "language_code", "priority", "tag"]);

  // 꼬리표가 하나도 없으면 순서로 맞춘다. 꼬리표가 일부만 있으면 없는 것은 접수 실패로 본다(남의 번호를 붙이지 않는다).
  const plain = createAiVendor({ key: KEY, fetchImpl: fakeFetch(() => ({ body: { tasks: [{ id: "44444444-dddd", status_code: 20100, cost: 0.0012, data: { keyword: "강남 치과 추천해줘" } }] } })).fetchImpl });
  assert.deepEqual(await plain.post("chatgpt", [asks[0]]), [{ id: "ask-1", vendorId: "44444444-dddd", cost: 0.0012 }]);
  // 꼬리표도 질문 글도 없으면 누구 것인지 알 수 없다: 순서만 믿고 잇지 않는다.
  const bare = createAiVendor({ key: KEY, fetchImpl: fakeFetch(() => ({ body: { tasks: [{ id: "44444444-eeee", status_code: 20100 }] } })).fetchImpl });
  assert.deepEqual(await bare.post("chatgpt", [asks[0]]), [{ id: "ask-1", unknown: true }]);
  // 두 개를 보냈는데 답이 하나만 왔다(꼬리표 없음): 그 하나가 거절이어도 누구의 거절인지 모른다 — 둘 다 '모름'(실패로 적어 다시 보내지 않는다).
  const short = createAiVendor({ key: KEY, fetchImpl: fakeFetch(() => ({ body: { tasks: [{ id: "44444444-ffff", status_code: 40501 }] } })).fetchImpl });
  assert.deepEqual(await short.post("chatgpt", asks.slice(0, 2)), [{ id: "ask-1", unknown: true }, { id: "ask-2", unknown: true }]);
  // 접수는 됐고 아직 줄 서 있다는 부호(40601·40602)는 실패가 아니라 보낸 것이다. 거절 목록에 없는 4xxxx 는 '모름'이다.
  const queued = createAiVendor({ key: KEY, fetchImpl: fakeFetch(() => ({ body: { tasks: [
    { id: "aaaaaaaa-0001", status_code: 40601, data: { tag: "ask-1" } }, { id: "aaaaaaaa-0002", status_code: 40602, data: { tag: "ask-2" } }, { id: "aaaaaaaa-0003", status_code: 40400, data: { tag: "ask-3" } },
  ] } })).fetchImpl });
  assert.deepEqual(await queued.post("chatgpt", asks), [{ id: "ask-1", vendorId: "aaaaaaaa-0001", cost: 0 }, { id: "ask-2", vendorId: "aaaaaaaa-0002", cost: 0 }, { id: "ask-3", unknown: true }]);
  // 업체가 돌려준 질문 글이 제 질문과 다르면 그 접수 번호를 쓰지 않는다(순서가 뒤바뀐 답에 남의 번호를 잇지 않는다).
  const swapped = createAiVendor({ key: KEY, fetchImpl: fakeFetch(() => ({ body: { tasks: [
    { id: "99999999-aaaa", status_code: 20100, data: { keyword: asks[1].question } }, { id: "99999999-bbbb", status_code: 20100, data: { keyword: asks[1].question } },
  ] } })).fetchImpl });
  assert.deepEqual(await swapped.post("chatgpt", asks.slice(0, 2)), [{ id: "ask-1", unknown: true }, { id: "ask-2", vendorId: "99999999-bbbb", cost: 0 }]);
  // 같은 질문이 한 묶음에 둘이면(오늘 것 + 어제 것을 다시 보냄) 꼬리표 없이는 어느 답이 누구 것인지 가릴 수 없다: 둘 다 '모름'.
  const twins = [{ id: "today", question: "강남 치과 추천해줘" }, { id: "retry", question: "강남 치과 추천해줘" }, { id: "other", question: "교정 어디가 좋아?" }];
  const twinReply = () => ({ body: { tasks: [
    { id: "bbbbbbbb-0001", status_code: 40200, data: { keyword: "강남 치과 추천해줘" } }, { id: "bbbbbbbb-0002", status_code: 20100, data: { keyword: "강남 치과 추천해줘" } },
    { id: "bbbbbbbb-0003", status_code: 20100, data: { keyword: "교정 어디가 좋아?" } },
  ] } });
  assert.deepEqual(await createAiVendor({ key: KEY, fetchImpl: fakeFetch(twinReply).fetchImpl }).post("chatgpt", twins),
    [{ id: "today", unknown: true }, { id: "retry", unknown: true }, { id: "other", vendorId: "bbbbbbbb-0003", cost: 0 }]);
  // 같은 꼬리표가 두 번 오면 그 꼬리표는 쓰지 않는다.
  const dup = createAiVendor({ key: KEY, fetchImpl: fakeFetch(() => ({ body: { tasks: [
    { id: "cccccccc-0001", status_code: 20100, data: { tag: "ask-1" } }, { id: "cccccccc-0002", status_code: 40200, data: { tag: "ask-1" } }, { id: "cccccccc-0003", status_code: 20100, data: { tag: "ask-2" } },
  ] } })).fetchImpl });
  assert.deepEqual(await dup.post("chatgpt", asks.slice(0, 2)), [{ id: "ask-1", unknown: true }, { id: "ask-2", vendorId: "cccccccc-0003", cost: 0 }]);
  // 꼬리표와 질문 글이 엇갈린 답(꼬리표는 B 인데 질문 글은 A)은 믿지 않는다. 거절이라면서 값이 매겨진 답도 거절로 확정하지 않는다.
  const crossed = createAiVendor({ key: KEY, fetchImpl: fakeFetch(() => ({ body: { tasks: [
    { id: "dddddddd-0001", status_code: 20100, data: { tag: "ask-2", keyword: asks[0].question } }, { id: "dddddddd-0002", status_code: 40200, data: { tag: "ask-1", keyword: asks[1].question } },
    { id: "dddddddd-0003", status_code: 40200, cost: 0.0012, data: { tag: "ask-3", keyword: asks[2].question } },
  ] } })).fetchImpl });
  assert.deepEqual(await crossed.post("chatgpt", asks), [{ id: "ask-1", unknown: true, mismatch: true }, { id: "ask-2", unknown: true, mismatch: true }, { id: "ask-3", unknown: true }]);
  // 글자·숫자만 보면 같은 두 질문('C++ 강의'·'C# 강의')이 한 묶음에 있으면, 꼬리표가 붙은 거절도 거절로 확정하지 않는다(뒤바뀐 꼬리표를 질문 글로 가려낼 수 없다).
  const near = [{ id: "plus", question: "C++ 강의 추천" }, { id: "sharp", question: "C# 강의 추천" }];
  const nearly = createAiVendor({ key: KEY, fetchImpl: fakeFetch(() => ({ body: { tasks: [
    { id: "eeeeeeee-0001", status_code: 40200, data: { tag: "plus", keyword: "C# 강의 추천" } }, { id: "eeeeeeee-0002", status_code: 20100, data: { tag: "sharp", keyword: "C++ 강의 추천" } },
  ] } })).fetchImpl });
  assert.deepEqual(await nearly.post("chatgpt", near), [{ id: "plus", unknown: true }, { id: "sharp", vendorId: "eeeeeeee-0002", cost: 0 }]);
  // 물음표·띄어쓰기만 다르게 돌려준 질문 글은 같은 질문이다.
  const loose = createAiVendor({ key: KEY, fetchImpl: fakeFetch(() => ({ body: { tasks: [{ id: "99999999-cccc", status_code: 20100, data: { keyword: "교정 어디가 좋아" } }] } })).fetchImpl });
  assert.deepEqual(await loose.post("chatgpt", [asks[2]]), [{ id: "ask-3", vendorId: "99999999-cccc", cost: 0 }]);
  const partial = createAiVendor({ key: KEY, fetchImpl: fakeFetch(() => ({ body: { tasks: [{ id: "55555555-eeee", status_code: 20100, data: { tag: "ask-1" } }, { id: "66666666-ffff", status_code: 20100 }] } })).fetchImpl });
  assert.deepEqual(await partial.post("chatgpt", asks.slice(0, 2)), [{ id: "ask-1", vendorId: "55555555-eeee", cost: 0 }, { id: "ask-2", unknown: true }]);

  await assert.rejects(vendor.post("naver", asks), failsWith("vendor_bad_request"));
  await assert.rejects(vendor.post("chatgpt", []), failsWith("vendor_bad_request"));
  await assert.rejects(vendor.post("chatgpt", Array.from({ length: POST_BATCH + 1 }, (_, index) => ({ id: `a${index}`, question: "질문" }))), failsWith("vendor_bad_request"));
});

test("결과 조회: 접수 번호 모양만 받고, 답·출처·업체 이름을 읽는다", async () => {
  const done = { status_code: 20000, cost: 0, data: { keyword: "강남 치과 추천해줘" }, result: [{
    model: "gpt-5", markdown: "**예시치과**를 추천합니다.",
    sources: [{ url: "https://example-a.co.kr/about", domain: "example-a.co.kr" }, { url: "https://example-a.co.kr/about", domain: "example-a.co.kr" }, { url: 7 },
      { url: "javascript:alert(1)" }, { url: "https://user:pw@example.com/" }, { url: `https://example.com/${"a".repeat(600)}` }],
    brand_entities: [{ title: "예시치과" }, { title: " 보기의원 " }, { title: "예시치과" }, { title: 3 }],
    items: [{ sources: [{ url: "https://blog.example.com/1" }], brand_entities: [{ title: "다른의원" }] }],
  }] };
  const { fetchImpl, calls } = fakeFetch(() => ({ body: { tasks: [done] } }));
  const vendor = createAiVendor({ key: KEY, fetchImpl });
  assert.deepEqual(await vendor.get("gemini", "12345678-abcd-ef"), {
    id: null, state: "done", keyword: "강남 치과 추천해줘", text: "**예시치과**를 추천합니다.",
    sources: [{ url: "https://example-a.co.kr/about", domain: "example-a.co.kr" }, { url: "https://blog.example.com/1", domain: "" }],
    brands: ["예시치과", "보기의원", "다른의원"], model: "gpt-5", sourcesOk: true, cost: 0,
  });
  assert.equal(readTask({ id: "12345678-abcd-ef", status_code: 40602 }).id, "12345678-abcd-ef", "돌려준 일의 번호를 함께 준다(부르는 쪽이 물은 번호와 견준다)");
  // 질문 글 견주기: 글자·숫자만 본다. 돌려준 글이 없거나 비어 있으면 다르다고 하지 않는다.
  assert.deepEqual([otherQuestion("강남 치과 추천해줘", "강남 치과 추천해줘?"), otherQuestion(" 강남치과 추천해줘 ", "강남 치과 추천해줘"), otherQuestion("", "질문"), otherQuestion(null, "질문"), otherQuestion("?", "질문"),
    otherQuestion("다른 질문", "질문")], [false, false, false, false, false, true]);
  assert.equal(calls[0].url, "https://api.dataforseo.com/v3/ai_optimization/gemini/llm_scraper/task_get/advanced/12345678-abcd-ef");
  for (const id of ["", "짧음", "../../v3/appendix/user_data", "a".repeat(81), "abc def ghi"]) {
    // eslint-disable-next-line no-await-in-loop
    await assert.rejects(vendor.get("chatgpt", id), failsWith("vendor_bad_request"));
  }
  assert.equal(calls.length, 1, "모양이 아닌 번호로는 요청이 나가지 않는다");
});

test("업체가 돌려준 일 읽기: 기다림·실패·출처 칸 없음", () => {
  const state = (task) => (({ state: name, cost }) => ({ state: name, cost }))(readTask(task));
  assert.deepEqual(Object.keys(readTask(undefined)).sort(), ["cost", "id", "keyword", "state"]);
  assert.deepEqual(state({ status_code: 40601 }), { state: "waiting", cost: 0 });
  assert.deepEqual(state({ status_code: 40602, cost: 0.0012 }), { state: "waiting", cost: 0.0012 });
  assert.deepEqual(state({ status_code: 20100 }), { state: "waiting", cost: 0 });
  // 답이 끝내 나오지 않는다고 업체가 확정한 부호만 실패다(한 번 다시 보낸다).
  for (const code of [40102, 40103, 40105, 40107, 40401, 40403]) assert.deepEqual(state({ status_code: code }), { state: "failed", cost: 0 }, String(code));
  // 내부 오류·요청량 제한·모르는 부호는 '모름' = 기다림이다(실패로 읽어 다시 보내지 않는다). 48시간 뒤에도 그대로면 '못 받음'으로 닫힌다.
  for (const code of [50000, 50301, 50401, 40202, 40400, 99999, Number.NaN]) assert.deepEqual(state({ status_code: code }), { state: "waiting", cost: 0 }, String(code));
  assert.equal(readTask({ status_code: 40106, result: [{ markdown: "일부만 받은 답" }] }).state, "done");
  // 끝났다는데 읽을 답이 없다: 값은 이미 나갔을 수 있다 — 실패(다시 보내기)가 아니라 '빈 답'이다.
  assert.deepEqual(state({ status_code: 20000, result: null }), { state: "empty", cost: 0 });
  assert.deepEqual(state({ status_code: 20000, result: [{ markdown: "   " }] }), { state: "empty", cost: 0 }, "빈 답은 받은 것으로 세지 않는다");
  assert.deepEqual(state(undefined), { state: "waiting", cost: 0 }, "읽을 수 없는 답은 모름이다");
  assert.equal(readTask({ status_code: 40602, data: { keyword: "질문 글" } }).keyword, "질문 글");
  // 출처 줄은 왔는데 읽을 수 있는 주소가 하나도 없으면 출처를 '모름'으로 둔다(출처 분모에서 빠진다).
  assert.equal(readTask({ status_code: 20000, result: [{ markdown: "답", sources: [{ url: "javascript:void(0)" }, { title: "주소 없음" }] }] }).sourcesOk, false);
  // 출처 칸이 아예 없으면 '출처를 알 수 없음'(sourcesOk false) — 출처 0건과 구분한다.
  assert.equal(readTask({ status_code: 20000, result: [{ markdown: "답" }] }).sourcesOk, false);
  assert.equal(readTask({ status_code: 20000, result: [{ markdown: "답", sources: [] }] }).sourcesOk, true);
  // 본문 칸이 비면 조각의 글을 잇는다.
  assert.equal(readTask({ status_code: 20000, result: [{ items: [{ markdown: "첫째" }, { original_text: "둘째" }] }] }).text, "첫째\n둘째");
});
