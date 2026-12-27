import assert from "node:assert/strict";
import test from "node:test";
import {
  ASK_PRICE, COLLECTING_DAYS, DAY_CAP, MISS_AFTER_MS, QUEUED_STALE_MS, WINDOW_CAP,
  balanceView, buildAuto, checkSetup, citedIn, excerptOf, namedIn, nextRun, plainAnswer, questionProblem, rejudgeNames, runAiAuto, settle, slotOf, usableName,
} from "./ai-auto.mjs";
import { VendorError } from "./ai-vendor.mjs";
import { StoreError, createMemoryStore, isSetupMissing } from "./store.mjs";
import { addDays } from "./summary.mjs";

// 챗GPT·제미나이 매일 묻기 규칙. 수집 업체는 가짜를 넣는다(실제 요청 없음). 이름·주소는 지어낸 예시만 쓴다.
const P = "10000000-0000-4000-8000-000000000001";
const P2 = "10000000-0000-4000-8000-000000000002";
const TODAY = "2026-12-28";
const AM = Date.parse(`${TODAY}T06:10:00+09:00`);
const PM = Date.parse(`${TODAY}T18:10:00+09:00`);
const MIN = 60_000;
const Q1 = "강남 치과 추천해줘";
const Q2 = "강남 임플란트 잘하는 곳 알려줘";
const NAMES = ["가나다치과"];

const property = (id = P, extra = {}) => ({
  id, client_id: null, label: "예시 홈페이지", site_host: id === P ? "example-a.co.kr" : "example-b.co.kr", state: "ok", paused: false,
  created_at: "2026-12-01T00:00:00.000Z", ...extra,
});
const questionRows = (id, list) => list.map((question, index) => ({ property_id: id, position: index + 1, question }));
const setting = (id = P, extra = {}) => ({ property_id: id, names: NAMES, state: "on", stopped_on: null, started_at: null, ...extra });
const seedOne = (extra = {}) => ({ properties: [property()], questions: questionRows(P, [Q1, Q2]), aiSettings: [setting()], ...extra });

// 가짜 업체: 접수 번호를 주고, answer(ai, 질문)이 정한 답을 돌려준다.
function fakeVendor({ money = 1, configured = true } = {}) {
  const tasks = new Map();
  const calls = { post: [], get: [], balance: 0 };
  let serial = 0;
  const vendor = {
    configured, money, postError: null, balanceError: null,
    reject: () => false,
    answer: () => ({ state: "waiting", cost: 0 }),
    async balance() {
      calls.balance += 1;
      if (vendor.balanceError) throw new VendorError(vendor.balanceError);
      return vendor.money;
    },
    async post(ai, asks) {
      calls.post.push({ ai, questions: asks.map((ask) => ask.question) });
      if (vendor.postError) throw new VendorError(vendor.postError);
      return asks.map((ask) => {
        if (vendor.reject(ai, ask.question)) return { id: ask.id, failed: true };
        serial += 1;
        const vendorId = `task-${String(serial).padStart(6, "0")}`;
        tasks.set(vendorId, { ai, question: ask.question });
        return { id: ask.id, vendorId, cost: ASK_PRICE };
      });
    },
    async get(ai, vendorId) {
      calls.get.push(vendorId);
      // 진짜 업체처럼 일의 번호를 함께 돌려준다(부르는 쪽이 물은 번호와 견준다).
      return { id: vendorId, keyword: null, ...(await vendor.answer(ai, tasks.get(vendorId)?.question, vendorId)) };
    },
  };
  return { vendor, calls };
}
const doneWith = (text, extra = {}) => ({ state: "done", keyword: null, text, sources: [], brands: [], model: "판-1", sourcesOk: true, cost: 0, ...extra });
const SUMMARY = { ready: true, configured: true, busy: false, day: TODAY, slot: "am", sites: 1, asked: 0, received: 0, failed: 0, missed: 0, waiting: 0, unsent: false, blocked: 0, idle: 0, balance: "ok", capped: 0, codes: {} };
const run = (store, vendor, nowMs, extra = {}) => runAiAuto({ store, vendor, nowMs, clock: () => 0, isSetupMissing, ...extra });
const allAsks = (store) => store.listAiAsks([P, P2], "2000-01-01");
const posted = (calls) => calls.post.map((call) => `${call.ai}:${call.questions.length}`).join(" ");

// 요청 줄 하나(끝난 것). buildAuto·settle 시험용.
let serialRow = 0;
function ask(day, slot, ai, question, extra = {}) {
  serialRow += 1;
  return {
    id: `a0000000-0000-4000-8000-${String(serialRow).padStart(12, "0")}`, property_id: P, day, slot, ai, question, attempt: 0, status: "done",
    named: false, cited: false, sources_ok: true, model: "판-1", excerpt: "", sources: [], brands: [], created_at: `${day}T00:00:00.000Z`, ...extra,
  };
}

test("받은 답은 글만 남긴다: 그림·링크 표시·꾸밈 기호를 걷는다", () => {
  const text = plainAnswer("## 추천\r\n\r\n- **가나다치과** 는 [공식 홈페이지](https://example-a.co.kr) 참고\n- ![사진](https://img.example.com/a.png)다음 줄\n\n\n\n> 인용 `코드` [example.com](https://example.com/x)");
  assert.equal(text, "추천\n\n가나다치과 는 공식 홈페이지 참고\n다음 줄\n\n인용 코드");
  assert.equal(plainAnswer(null), "");
});

test("이름 찾기: 띄어쓰기·대소문자를 무시하고, 한 글자 이름과 빈 이름은 찾지 않는다", () => {
  assert.equal(namedIn("서울의 가나다 치과가 유명합니다", NAMES), true);
  assert.equal(namedIn("ABC Dental 이 좋습니다", ["abc dental"]), true);
  assert.equal(namedIn("ＡＢＣ　ｄｅｎｔａｌ", ["abc dental"]), true, "전각 글자도 같은 글자로 본다");
  assert.equal(namedIn("가나 치과", NAMES), false);
  assert.equal(namedIn("가 나 다", ["가", ""]), false);
  assert.equal(namedIn("아무 글", null), false);
});

test("출처 세기: 등록한 홈페이지와 그 하위 주소만. 비슷한 주소는 세지 않는다", () => {
  const cited = (url, site = "example-a.co.kr") => citedIn([{ url }], site);
  assert.equal(cited("https://example-a.co.kr/about"), true);
  assert.equal(cited("https://www.example-a.co.kr/"), true);
  assert.equal(cited("http://blog.example-a.co.kr/1"), true);
  assert.equal(cited("https://example-a.co.kr.evil.example/"), false);
  assert.equal(cited("https://notexample-a.co.kr/"), false);
  assert.equal(cited("https://example-a.co.kr/", "www.example-a.co.kr"), true, "www 로 등록해도 같은 홈페이지다");
  assert.equal(cited("주소 아님"), false);
  assert.equal(cited("https://example-a.co.kr/", ""), false);
  assert.equal(citedIn(null, "example-a.co.kr"), false);
});

test("미리보기 한 줄은 이름이 든 문장, 없으면 첫 문장", () => {
  const text = "강남에는 좋은 곳이 많습니다. 그중 가나다치과는 야간 진료를 합니다. 예약은 미리 하세요.";
  assert.equal(excerptOf(text, NAMES), "그중 가나다치과는 야간 진료를 합니다.");
  assert.equal(excerptOf(text, ["없는이름"]), "강남에는 좋은 곳이 많습니다.");
  assert.equal(Array.from(excerptOf("가".repeat(300), NAMES)).length, 90);
});

test("찾는 이름·질문 검사: 통과하면 다듬은 값, 거절이면 고칠 칸을 함께 알린다", () => {
  assert.deepEqual(checkSetup({ names: [" 가나다치과 ", "가나다 치과", "GND Dental"], questions: [` ${Q1} `, "", Q2] }),
    { names: ["가나다치과", "GND Dental"], questions: [Q1, Q2] }, "띄어쓰기만 다른 이름은 하나로, 빈 질문은 뺀다");
  const reject = (input) => checkSetup(input);
  assert.deepEqual(reject({ names: [], questions: [Q1] }), { message: "찾는 이름을 1~5개 적어 주세요.", field: "names" });
  assert.deepEqual(reject({ names: ["가"], questions: [Q1] }), { message: "찾는 이름을 1~5개 적어 주세요.", field: "names" });
  assert.deepEqual(reject({ names: [7], questions: [Q1] }), { message: "찾는 이름을 1~5개 적어 주세요.", field: "names" });
  assert.deepEqual(reject({ names: ["가나", "다라", "마바", "사아", "자차", "카타"], questions: [Q1] }), { message: "찾는 이름을 1~5개 적어 주세요.", field: "names" });
  assert.deepEqual(reject({ names: ["가".repeat(31)], questions: [Q1] }), { message: "찾는 이름은 30자까지 적을 수 있습니다.", field: "names" });
  assert.deepEqual(reject({ names: NAMES, questions: [] }), { message: "질문을 1~5개 적어 주세요.", field: 0 });
  assert.deepEqual(reject({ names: NAMES, questions: ["", " "] }), { message: "질문을 1~5개 적어 주세요.", field: 0 });
  assert.deepEqual(reject({ names: NAMES, questions: ["하나", "둘", "셋", "넷", "다섯", "여섯"] }), { message: "질문을 1~5개 적어 주세요.", field: 0 });
  assert.deepEqual(reject({ names: NAMES, questions: [Q1, "가".repeat(81)] }), { message: "질문은 80자까지 입력할 수 있습니다.", field: 1 });
  assert.deepEqual(reject({ names: NAMES, questions: [Q1, Q2, Q1] }), { message: "같은 질문은 한 번만 넣어 주세요.", field: 2 });
  // 질문은 나라 밖 업체로 나간다: 업체 이름·전화번호·이메일은 싣지 않는다.
  assert.deepEqual(reject({ names: NAMES, questions: [Q1, "가나다 치과 어때?"] }), { message: "질문에서 업체 이름을 빼 주세요.", field: 1 });
  assert.deepEqual(reject({ names: NAMES, questions: ["02-1234-5678 여기 어때?"] }), { message: "질문에서 전화번호·이메일을 빼 주세요.", field: 0 });
  assert.deepEqual(reject({ names: NAMES, questions: [Q1, Q2, "someone@example.com 문의"] }), { message: "질문에서 전화번호·이메일을 빼 주세요.", field: 2 });
  assert.equal(questionProblem(Q1, NAMES), "");
  // 대표번호(15xx~19xx)와 띄어 쓴 번호
  for (const text of ["1588-1234 어때?", "문의 15881234", "02 123 4567 여기", "01012345678 후기", "1588 - 1234 상담", "02)1234-5678 여기", "(031) 123-4567", "+82 10-1234-5678", "０１０－１２３４－５６７８",
    "0507-1234-5678 연락처는?", "+82 (10) 1234-5678 연락처는?", "070 1234 5678", "+82 (0)10-1234-5678 연락처는?", "0507–1234–5678 연락처는?", "010—1234—5678", "02−123−4567"]) {
    assert.equal(questionProblem(text, NAMES), "질문에서 전화번호·이메일을 빼 주세요.", text);
  }
  // 번호처럼 보여도 전화번호가 아닌 것: 연도 범위 · 값 · 길이
  for (const text of ["1990-1999년 인기 가구", "2026 1234 5678 번 버스", "100 200 3000 비교"]) assert.equal(questionProblem(text, NAMES), "", text);
  // 홈페이지 주소: 등록한 주소 · 주소 모양(http · www · 도메인)
  const guard = { host: "www.example-a.co.kr", extra: ["주식회사 가나다"] };
  for (const text of ["example-a.co.kr 어때?", "EXAMPLE-A.CO.KR 후기", "https://blog.example.com 글 요약", "www.어디 사이트 추천", "naver.com 말고 추천", "shop.example.io 비교", "예시가게.com 어때?", "예시가게.한국 후기"]) {
    assert.equal(questionProblem(text, NAMES, guard), "질문에서 홈페이지 주소를 빼 주세요.", text);
  }
  // 찾는 이름을 별칭만 적어 둔 곳도 실제 광고주 이름은 나가지 않는다.
  assert.equal(questionProblem("주식회사 가나다 후기 알려줘", NAMES, guard), "질문에서 업체 이름을 빼 주세요.");
  assert.deepEqual(checkSetup({ names: NAMES, questions: [Q1, "주식회사가나다 어때?"], guard }), { message: "질문에서 업체 이름을 빼 주세요.", field: 1 });
  // 숫자·영어가 들어 있어도 번호·주소 모양이 아니면 그대로 받는다.
  for (const text of ["6인용 식탁 1800mm 추천", "2026년 인기 캠핑 의자", "AEO 대행사 추천해줘", "임플란트 100만원대 가능한 곳", "3.5톤 이사 업체 추천"]) assert.equal(questionProblem(text, NAMES, guard), "", text);
  assert.deepEqual([usableName("예시가구"), usableName(" 가 "), usableName("가".repeat(31)), usableName(""), usableName(null)], [true, false, false, false, false]);
});

test("오전·오후 묶음과 다음 실행 시각(한국 시각)", () => {
  const at = (clock) => Date.parse(`${TODAY}T${clock}:00+09:00`);
  assert.deepEqual([slotOf(at("00:00")), slotOf(at("11:59")), slotOf(at("12:00")), slotOf(at("23:59"))], ["am", "am", "pm", "pm"]);
  assert.deepEqual(nextRun(at("06:09")), { day: TODAY, slot: "am" });
  assert.deepEqual(nextRun(at("06:10")), { day: TODAY, slot: "pm" });
  assert.deepEqual(nextRun(at("18:09")), { day: TODAY, slot: "pm" });
  assert.deepEqual(nextRun(at("18:10")), { day: "2026-12-29", slot: "am" });
});

test("요청 하나당 결과 하나: 다시 보낸 것과 묶어 받음·기다림·못 받음을 가린다", () => {
  const row = (attempt, status, extra = {}) => ask(TODAY, "am", "chatgpt", Q1, { attempt, status, created_at: new Date(AM).toISOString(), ...extra });
  const state = (rows, nowMs = AM) => settle(rows, nowMs).map((group) => group.state).join();
  assert.equal(state([row(0, "done")]), "done");
  assert.equal(state([row(0, "queued")]), "waiting");
  assert.equal(state([row(0, "queued")], AM + QUEUED_STALE_MS - 1), "waiting");
  assert.equal(state([row(0, "queued")], AM + QUEUED_STALE_MS), "missed", "만들기만 한 줄은 10분 — 정기 실행의 판정과 같다");
  assert.equal(state([row(0, "sent")]), "waiting");
  assert.equal(state([row(0, "missed")]), "missed");
  assert.equal(state([row(0, "sent")], AM + MISS_AFTER_MS), "missed", "정기 실행이 멈춰 닫지 못한 줄도 48시간 뒤에는 못 받은 것으로 보인다");
  assert.equal(state([row(0, "sent", { sent_at: new Date(AM + MIN).toISOString() })], AM + MISS_AFTER_MS), "waiting", "보낸 시각부터 센다");
  assert.equal(state([row(0, "failed")]), "waiting", "다음 실행이 한 번 다시 보낸다");
  assert.equal(state([row(0, "failed")], AM + MISS_AFTER_MS), "missed", "다시 보낼 수 있는 시간이 지났다");
  assert.equal(state([row(0, "failed"), row(1, "sent")]), "waiting");
  assert.equal(state([row(0, "failed"), row(1, "failed")]), "missed");
  const both = settle([row(0, "failed"), row(1, "done", { named: true })], AM);
  assert.equal(both.length, 1, "원래 요청과 다시 보낸 요청은 하나로 센다");
  assert.equal(both[0].row.named, true);
  assert.equal(settle([row(0, "done"), ask(TODAY, "pm", "chatgpt", Q1), ask(TODAY, "am", "gemini", Q1), ask(TODAY, "am", "chatgpt", Q2)], AM).length, 4);
});

test("켜 둔 곳의 질문을 AI 마다 한 번씩 보내고, 같은 묶음을 다시 불러도 두 번 보내지 않는다", async () => {
  const store = createMemoryStore(seedOne());
  const { vendor, calls } = fakeVendor();
  const first = await run(store, vendor, AM);
  assert.deepEqual(first, { ...SUMMARY, asked: 4, waiting: 4 });
  assert.equal(posted(calls), "chatgpt:2 gemini:2");
  const rows = await allAsks(store);
  assert.deepEqual(rows.map((row) => [row.day, row.slot, row.status, row.attempt, Boolean(row.vendor_id)]), Array(4).fill([TODAY, "am", "sent", 0, true]));
  assert.ok(rows.every((row) => row.cost === ASK_PRICE));

  // 1분 뒤 다시 부름(답은 아직): 새로 보내지 않고 조회만 한다.
  const again = await run(store, vendor, AM + MIN);
  assert.deepEqual([again.asked, again.waiting, calls.post.length, calls.get.length], [0, 4, 2, 4]);

  // 오후 묶음은 따로 보낸다.
  const evening = await run(store, vendor, PM);
  assert.deepEqual([evening.asked, evening.waiting, posted(calls)], [4, 8, "chatgpt:2 gemini:2 chatgpt:2 gemini:2"]);
  assert.deepEqual((await allAsks(store)).map((row) => row.slot).sort(), ["am", "am", "am", "am", "pm", "pm", "pm", "pm"]);
});

test("답을 받으면 이름·출처를 세고, 제미나이 답의 업체 이름은 챗GPT 답에서 모은 이름으로 찾는다", async () => {
  const store = createMemoryStore(seedOne());
  const { vendor } = fakeVendor();
  await run(store, vendor, AM);
  vendor.answer = (ai, question) => (ai === "chatgpt"
    ? doneWith(`**가나다 치과**와 라마바의원을 추천합니다. (${question})`, {
      brands: ["가나다치과", "라마바의원"], sources: [{ url: "https://www.example-a.co.kr/about", domain: "example-a.co.kr" }, { url: "https://blog.example.com/1", domain: "blog.example.com" }],
    })
    : doneWith("라마바 의원이 유명합니다. 사아자병원도 있습니다.", { sourcesOk: false, model: "" }));
  const result = await run(store, vendor, AM + MIN);
  assert.deepEqual([result.received, result.waiting, result.asked], [4, 0, 0]);
  const rows = await allAsks(store);
  const chat = rows.find((row) => row.ai === "chatgpt" && row.question === Q1);
  assert.deepEqual([chat.status, chat.named, chat.cited, chat.sources_ok, chat.model], ["done", true, true, true, "판-1"]);
  assert.equal(chat.excerpt, "가나다 치과와 라마바의원을 추천합니다.", "미리보기는 이름이 든 문장 하나");
  assert.deepEqual(chat.brands, ["가나다치과", "라마바의원"]);
  assert.equal(chat.answer, undefined, "목록에는 원문을 싣지 않는다");
  assert.equal((await store.getAiAnswers([chat.id]))[chat.id], `가나다 치과와 라마바의원을 추천합니다. (${Q1})`);
  const gem = rows.find((row) => row.ai === "gemini" && row.question === Q1);
  assert.deepEqual([gem.named, gem.cited, gem.sources_ok], [false, false, false]);
  assert.deepEqual(gem.brands, ["라마바의원"], "챗GPT 답에서 본 이름만 찾는다(모르는 이름은 지어내지 않는다)");
});

test("접수됐는지 모르는 요청은 다시 보내지 않고 10분 뒤 '못 받음'으로 닫는다", async () => {
  const store = createMemoryStore(seedOne());
  const { vendor, calls } = fakeVendor();
  vendor.postError = "vendor_no_response";
  const first = await run(store, vendor, AM);
  assert.deepEqual([first.asked, first.codes], [0, { vendor_no_response: 2 }]);
  assert.deepEqual((await allAsks(store)).map((row) => row.status), ["queued", "queued", "queued", "queued"]);
  vendor.postError = null;
  const soon = await run(store, vendor, AM + MIN);
  assert.deepEqual([soon.asked, soon.missed, calls.post.length], [0, 0, 2], "10분 안에는 그대로 둔다");
  const later = await run(store, vendor, AM + QUEUED_STALE_MS);
  assert.deepEqual([later.asked, later.missed, calls.post.length], [0, 4, 2], "닫기만 하고 다시 보내지 않는다(돈이 두 번 나가지 않게)");
  assert.deepEqual((await allAsks(store)).map((row) => row.status), ["missed", "missed", "missed", "missed"]);
});

test("다시 보내는 것은 업체가 접수를 거절한 요청 한 번뿐이다. 접수된 뒤 답이 안 나온 것은 다시 보내지 않는다(값은 접수할 때 나간다)", async () => {
  const store = createMemoryStore(seedOne({ questions: questionRows(P, [Q1]) }));
  const { vendor, calls } = fakeVendor();
  // 챗GPT 는 접수부터 거절, 제미나이는 접수됐지만 업체가 '답이 끝내 안 나온다'고 알린다.
  vendor.reject = (ai) => ai === "chatgpt";
  vendor.answer = () => ({ state: "failed", cost: 0 });
  const first = await run(store, vendor, AM);
  assert.deepEqual([first.asked, first.failed], [1, 1]);
  vendor.reject = () => false;
  const second = await run(store, vendor, AM + MIN);
  assert.deepEqual([second.missed, second.failed, second.asked, posted(calls)], [1, 0, 1, "chatgpt:1 gemini:1 chatgpt:1"], "제미나이는 닫기만 하고, 거절됐던 챗GPT 만 한 번 다시 보낸다");
  assert.deepEqual((await allAsks(store)).map((row) => `${row.ai}/${row.attempt}/${row.status}`).sort(), ["chatgpt/0/failed", "chatgpt/1/sent", "gemini/0/missed"]);
  // 다시 보낸 것이 또 거절돼도, 답이 안 나와도 더 보내지 않는다.
  const third = await run(store, vendor, AM + 2 * MIN);
  assert.deepEqual([third.missed, third.asked, calls.post.length], [1, 0, 3]);
  const fourth = await run(store, vendor, PM + 24 * 60 * MIN - 12 * 60 * MIN);
  assert.equal(calls.post.slice(3).flatMap((call) => call.questions).length, fourth.asked, "다음 묶음의 새 요청만 나간다");
  const groups = settle((await allAsks(store)).filter((row) => row.slot === "am" && row.day === TODAY), AM + 3 * MIN);
  assert.deepEqual(groups.map((group) => group.state), ["missed", "missed"]);
  // 다시 보낸 것이 거절된 경우
  const again = createMemoryStore(seedOne({ questions: questionRows(P, [Q1]) }));
  const refuse = fakeVendor();
  refuse.vendor.reject = () => true;
  await run(again, refuse.vendor, AM);
  const retry = await run(again, refuse.vendor, AM + MIN);
  const last = await run(again, refuse.vendor, AM + 2 * MIN);
  assert.deepEqual([retry.failed, last.failed, last.asked, refuse.calls.post.length], [2, 0, 0, 4], "원래 2건 + 다시 2건, 그 뒤로는 보내지 않는다");
});

test("접수됐는지 모르는 요청(업체 내부 오류)과 접수 번호를 끝내 적지 못한 요청은 다시 보내지 않는다. 한 줄의 저장 실패가 나머지를 막지 않는다", async () => {
  const store = createMemoryStore(seedOne());
  const { vendor, calls } = fakeVendor();
  const post = vendor.post;
  // 제미나이 묶음의 첫 요청은 업체가 '모름'으로 돌려준다.
  vendor.post = async (ai, asks) => (await post(ai, asks)).map((result, index) => (ai === "gemini" && index === 0 ? { id: result.id, unknown: true } : result));
  // 챗GPT 묶음: 첫 줄은 접수 번호를 적다가 한 번 실패(다시 적어 성공), 둘째 줄은 계속 실패.
  const fails = new Map();
  const flaky = { ...store, updateAiAsk: async (id, expect, patch) => {
    if (patch.status === "sent" && patch.vendor_id === "task-000001" && !fails.has(id)) {
      fails.set(id, 1);
      throw new StoreError("57014");
    }
    if (patch.status === "sent" && patch.vendor_id === "task-000002") throw new StoreError("57014");
    return store.updateAiAsk(id, expect, patch);
  } };
  const first = await run(flaky, vendor, AM);
  assert.deepEqual([first.asked, first.codes, first.waiting], [2, { internal: 1, vendor_no_response: 1 }, 4], "기다리는 것에는 만들기만 한 줄도 든다(부르는 쪽이 다시 불러 10분 뒤 닫게)");
  assert.deepEqual((await allAsks(store)).map((row) => `${row.ai}/${row.status}`).sort(), ["chatgpt/queued", "chatgpt/sent", "gemini/queued", "gemini/sent"]);
  const soon = await run(store, vendor, AM + QUEUED_STALE_MS - 1000);
  assert.deepEqual([soon.asked, soon.missed, soon.waiting], [0, 0, 4], "9분 59초: 그대로 둔다");
  const later = await run(store, vendor, AM + QUEUED_STALE_MS);
  assert.deepEqual([later.asked, later.missed, later.waiting, calls.post.length], [0, 2, 2, 2], "10분: 닫기만 하고 다시 보내지 않는다");
});

test("업체가 받지 않았다고 확정한 요청·끝났는데 빈 답·남의 답: 다시 보내는 것은 확정된 실패뿐이다", async () => {
  const store = createMemoryStore(seedOne({ questions: questionRows(P, [Q1]) }));
  const { vendor, calls } = fakeVendor();
  await run(store, vendor, AM);
  // 챗GPT: 끝났다는데 읽을 답이 없다(값은 이미 나갔을 수 있다) · 제미나이: 업체가 돌려준 질문 글이 다르다(남의 답일 수 있다)
  vendor.answer = (ai) => (ai === "chatgpt" ? { state: "empty", keyword: null, cost: 0 } : doneWith("가나다치과를 추천합니다.", { keyword: "전혀 다른 질문" }));
  const second = await run(store, vendor, AM + MIN);
  assert.deepEqual([second.received, second.missed, second.failed, second.asked, second.codes], [0, 1, 0, 0, { vendor_mismatch: 1 }]);
  assert.deepEqual((await allAsks(store)).map((row) => `${row.ai}/${row.status}`).sort(), ["chatgpt/missed", "gemini/sent"], "빈 답은 닫고, 맞지 않는 답은 적지 않은 채 둔다");
  // 띄어쓰기·대소문자만 다른 질문 글은 같은 질문이다.
  vendor.answer = () => doneWith("가나다치과를 추천합니다.", { keyword: ` ${Q1.replaceAll(" ", "")} ` });
  const third = await run(store, vendor, AM + 2 * MIN);
  assert.deepEqual([third.received, third.asked, calls.post.length], [1, 0, 2]);
});

test("결과 조회가 계속 실패해도 48시간이 지나면 '못 받음'으로 닫는다", async () => {
  const store = createMemoryStore(seedOne({ questions: questionRows(P, [Q1]) }));
  const { vendor } = fakeVendor();
  await run(store, vendor, AM);
  vendor.answer = () => { throw new VendorError("vendor_no_response"); };
  await store.saveAiSettings(P, { state: "stopped", stopped_on: TODAY });
  const day = await run(store, vendor, AM + MISS_AFTER_MS - MIN);
  assert.deepEqual([day.missed, day.waiting, day.codes], [0, 2, { vendor_no_response: 2 }]);
  const late = await run(store, vendor, AM + MISS_AFTER_MS);
  assert.deepEqual([late.missed, late.waiting], [2, 0]);
});

test("한 번에 한 실행만 돈다: 다른 실행이 표를 쥐고 있으면 아무것도 하지 않고 busy 로 답한다", async () => {
  const store = createMemoryStore(seedOne());
  const { vendor, calls } = fakeVendor();
  const nowIso = new Date(AM).toISOString();
  assert.equal(await store.lockAiRun(nowIso, new Date(AM + 3 * MIN).toISOString()), true);
  const blocked = await run(store, vendor, AM + MIN);
  assert.deepEqual([blocked.busy, blocked.asked, calls.post.length, calls.balance], [true, 0, 0, 0]);
  // 쥔 시각이 지나면(죽은 실행) 다음 실행이 쥔다. 끝나면 놓는다.
  const after = await run(store, vendor, AM + 3 * MIN + 1000);
  assert.deepEqual([after.busy, after.asked], [false, 4]);
  assert.equal((await store.getAiAccount()).run_until, null);
  // 도중에 오류가 나도 놓는다.
  const broken = { ...store, listOpenAiAsks: async () => { throw new StoreError("57014"); } };
  await assert.rejects(run(broken, vendor, AM + 5 * MIN));
  assert.equal((await store.getAiAccount()).run_until, null);
});

test("답만 받는 부름(pollOnly)은 새로 보내지 않고 금액도 묻지 않는다 — 정오·자정을 넘긴 뒤따르는 부름이 다음 묶음을 보내지 않는다", async () => {
  const store = createMemoryStore(seedOne());
  const { vendor, calls } = fakeVendor();
  await run(store, vendor, AM);
  vendor.answer = () => doneWith("답입니다. 가나다치과.");
  const noon = Date.parse(`${TODAY}T12:00:30+09:00`);
  const poll = await run(store, vendor, noon, { pollOnly: true });
  assert.deepEqual([poll.asked, poll.received, poll.unsent, calls.post.length, calls.balance], [0, 4, false, 2, 1]);
  assert.deepEqual((await allAsks(store)).map((row) => row.slot), ["am", "am", "am", "am"], "오후 묶음은 만들지 않았다");
});

test("답을 받는 사이 관리자가 끄거나 질문을 바꾸면, 보내기 직전에 다시 읽어 그대로 따른다", async () => {
  const store = createMemoryStore(seedOne({ questions: questionRows(P, [Q1]) }));
  const { vendor, calls } = fakeVendor();
  await run(store, vendor, AM);
  // 오후 실행: 오전 답을 받는 도중 관리자가 끈다.
  vendor.answer = async () => {
    await store.saveAiSettings(P, { state: "stopped", stopped_on: TODAY });
    return doneWith("답입니다.");
  };
  const off = await run(store, vendor, PM);
  assert.deepEqual([off.received, off.asked, off.sites, calls.post.length], [2, 0, 0, 2], "끈 뒤에는 보내지 않는다");
  // 다음 날: 다시 켰고, 답을 받는 사이가 아니라 시작 전에 질문을 바꿨다 → 새 질문만 나간다.
  await store.saveAiSettings(P, { state: "on", stopped_on: null });
  await store.saveQuestions(P, [Q2]);
  const next = await run(store, vendor, AM + 24 * 60 * MIN);
  assert.deepEqual([next.asked, calls.post.slice(2).map((call) => call.questions)], [2, [[Q2], [Q2]]]);
});

test("보내야 하는데 못 보낸 것은 숨기지 않는다: 금액을 못 읽음 · 받는 데 시간을 다 씀 → unsent", async () => {
  const store = createMemoryStore(seedOne());
  const { vendor, calls } = fakeVendor();
  vendor.balanceError = "vendor_no_response";
  const unknown = await run(store, vendor, AM);
  assert.deepEqual([unknown.unsent, unknown.asked, unknown.balance, unknown.codes, calls.post.length], [true, 0, "ok", { vendor_no_response: 1 }, 0]);
  vendor.balanceError = null;
  // 시간이 모자란 실행: 받기만 하다 끝난다(시계가 예산을 넘겼다).
  let ticks = 0;
  const slow = await runAiAuto({ store, vendor, nowMs: AM + MIN, clock: () => (ticks += 70_000), budgetMs: 60_000, isSetupMissing });
  assert.deepEqual([slow.unsent, slow.asked, calls.post.length], [true, 0, 0]);
  const fine = await run(store, vendor, AM + 2 * MIN);
  assert.deepEqual([fine.unsent, fine.asked], [false, 4]);
  // 켜진 곳이 없으면 못 보낸 것이 아니다.
  await store.saveAiSettings(P, { state: "stopped", stopped_on: TODAY });
  vendor.balanceError = "vendor_no_response";
  assert.equal((await run(store, vendor, PM)).unsent, false);
});

test("가진 금액으로 보낼 수 있는 만큼만 보낸다: 하루 치는 되지만 다시 보내기까지는 모자라면 원래 요청 먼저", async () => {
  const yesterday = addDays(TODAY, -1);
  // 질문 1개: 하루 치 = (1×2×2+2)×0.0012 = 0.0072달러. 어제 4건이 실패로 끝났다.
  const failed = ["am", "pm"].flatMap((slot) => ["chatgpt", "gemini"].map((ai) => ask(yesterday, slot, ai, Q1, { status: "failed", created_at: `${yesterday}T03:00:00.000Z` })));
  const store = createMemoryStore(seedOne({ questions: questionRows(P, [Q1]), aiAsks: failed }));
  const { vendor } = fakeVendor({ money: 0.0072 }); // 6건 치
  const result = await run(store, vendor, AM);
  // 금액이 하루 치 바로 그만큼이라 '3일 치 아래'다. 오늘 오전 2건 + 다시 보내기 4건 = 6건까지 되고, 다 나간다.
  assert.deepEqual([result.balance, result.asked, result.capped], ["low", 6, 0]);
  const tight = createMemoryStore(seedOne({ questions: questionRows(P, [Q1]), aiAsks: failed }));
  const poor = fakeVendor({ money: 0.0072 });
  poor.vendor.balance = async () => 0.0072 + 0.0000001; // 읽은 금액은 하루 치를 넘지만…
  const lists = tight.listAiAsks;
  // …다시 보낼 것이 6건으로 늘어난 경우를 흉내 낸다(어제 것 4 + 그제 것 2).
  const more = [...failed, ...["chatgpt", "gemini"].map((ai) => ask(addDays(TODAY, -2), "pm", ai, Q1, { status: "failed", created_at: new Date(AM - 30 * 60 * MIN).toISOString() }))];
  const wide = { ...tight, listAiAsks: async (ids, from) => (ids.length ? more.filter((row) => row.day >= from) : lists(ids, from)) };
  const trimmed = await run(wide, poor.vendor, AM);
  assert.deepEqual([trimmed.asked + trimmed.failed, trimmed.capped], [6, 2], "8건 가운데 6건만: 원래 요청 2건 + 다시 보내기 4건");
  assert.deepEqual(poor.calls.post.flatMap((call) => call.questions).length, 6);
});

test("다시 보내기는 오늘 원래 요청에 쓰고 남는 자리(질문 5개면 하루 2건)만 쓴다 — 오늘 질문이 밀리지 않는다", async () => {
  const five = ["질문 하나", "질문 둘", "질문 셋", "질문 넷", "질문 다섯"];
  const yesterday = addDays(TODAY, -1);
  // 어제 오전·오후 20건이 모두 실패로 끝났다(다시 보낸 적 없음).
  const failed = ["am", "pm"].flatMap((slot) => ["chatgpt", "gemini"].flatMap((ai) => five.map((question) => ask(yesterday, slot, ai, question, { status: "failed", created_at: `${yesterday}T03:00:00.000Z` }))));
  const store = createMemoryStore(seedOne({ questions: questionRows(P, five), aiAsks: failed }));
  const { vendor } = fakeVendor();
  const morning = await run(store, vendor, AM);
  assert.deepEqual([morning.asked, morning.capped], [12, 18], "오늘 오전 10건 + 어제 것 다시 2건");
  const evening = await run(store, vendor, PM);
  assert.deepEqual([evening.asked, evening.capped], [10, 18], "오후 10건은 그대로 나간다. 다시 보내기는 오늘 몫(2건)을 이미 썼다");
  const rows = await allAsks(store);
  assert.equal(rows.filter((row) => row.created_at >= new Date(AM).toISOString()).length, 22, "오늘 보낸 것은 22건");
  // 질문이 2개면 원래 요청이 하루 8건이라 다시 보낼 자리가 넉넉하다.
  const two = createMemoryStore(seedOne({ aiAsks: failed.filter((row) => five.indexOf(row.question) < 2).map((row) => ({ ...row, question: row.question === "질문 하나" ? Q1 : Q2 })) }));
  const few = await run(two, fakeVendor().vendor, AM);
  assert.deepEqual([few.asked, few.capped], [12, 0], "오전 4건 + 어제 것 다시 8건");
});

test("보낸 뒤 48시간이 지나도 답이 없으면 '못 받음'으로 닫는다", async () => {
  const store = createMemoryStore(seedOne({ questions: questionRows(P, [Q1]), aiSettings: [setting(P, { state: "stopped" })] }));
  const { vendor } = fakeVendor();
  await store.saveAiSettings(P, { state: "on" });
  await run(store, vendor, AM);
  await store.saveAiSettings(P, { state: "stopped", stopped_on: TODAY });
  const almost = await run(store, vendor, AM + MISS_AFTER_MS - MIN);
  assert.deepEqual([almost.sites, almost.missed, almost.waiting], [0, 0, 2], "꺼 둔 곳도 보내 둔 요청의 답은 계속 받는다");
  const late = await run(store, vendor, AM + MISS_AFTER_MS);
  assert.deepEqual([late.missed, late.waiting], [2, 0]);
});

test("하루 22건·28일 616건을 넘겨 보내지 않는다", async () => {
  const five = ["질문 하나", "질문 둘", "질문 셋", "질문 넷", "질문 다섯"];
  const filler = (count, day) => Array.from({ length: count }, (_, index) => ({
    id: `b0000000-0000-4000-8000-${String(index).padStart(12, "0")}`, property_id: P, day, slot: "am", ai: "chatgpt", question: `옛 질문 ${index}`, attempt: 0,
    status: "done", created_at: `${day}T00:00:00.000Z`,
  }));
  // 오늘 이미 15건을 보냈다(질문을 여러 번 바꿈): 남은 자리는 7건뿐이다.
  const day = createMemoryStore(seedOne({ questions: questionRows(P, five), aiAsks: filler(DAY_CAP - 7, TODAY) }));
  const one = fakeVendor();
  const capped = await run(day, one.vendor, AM);
  assert.deepEqual([capped.asked, capped.capped], [7, 3]);
  // 28일 동안 614건(하루 상한이 지켜지면 생길 수 없는 양 — 28일 상한은 그 위의 안전망이다): 남은 자리는 2건.
  const old = Array.from({ length: 28 }, (_, back) => filler(back === 0 ? 0 : back === 1 ? 42 : 22, addDays(TODAY, -back))
    .map((row, index) => ({ ...row, id: `c${String(back).padStart(7, "0")}-0000-4000-8000-${String(index).padStart(12, "0")}` }))).flat();
  assert.equal(old.length, WINDOW_CAP - 2);
  const window = createMemoryStore(seedOne({ questions: questionRows(P, five), aiAsks: old }));
  const two = fakeVendor();
  const held = await run(window, two.vendor, AM);
  assert.deepEqual([held.asked, held.capped], [2, 8]);
});

test("충전 금액: 3일 치 아래면 low, 하루 치 아래면 out 으로 멈추고 금액을 모르면 보내지 않는다", async () => {
  // 질문 2개 = 하루 (2×2×2+2)×0.0012 = 0.012 달러
  const store = createMemoryStore(seedOne());
  const { vendor, calls } = fakeVendor({ money: 0.03 });
  const low = await run(store, vendor, AM);
  assert.deepEqual([low.balance, low.asked], ["low", 4]);
  assert.deepEqual((({ balance, state, out_since: since }) => [balance, state, since])(await store.getAiAccount()), [0.03, "low", null]);

  vendor.money = 0.011;
  const out = await run(store, vendor, PM);
  assert.deepEqual([out.balance, out.asked, posted(calls)], ["out", 0, "chatgpt:2 gemini:2"]);
  assert.equal((await store.getAiAccount()).out_since, TODAY);
  const nextDay = await run(store, vendor, AM + 24 * 60 * MIN);
  assert.equal(nextDay.asked, 0);
  assert.equal((await store.getAiAccount()).out_since, TODAY, "처음 떨어진 날을 그대로 둔다");

  // 충전하면 다음 실행부터 스스로 다시 보낸다.
  vendor.money = 5;
  const back = await run(store, vendor, PM + 24 * 60 * MIN);
  assert.deepEqual([back.balance, back.asked], ["ok", 4]);
  assert.deepEqual((({ state, out_since: since }) => [state, since])(await store.getAiAccount()), ["ok", null]);

  vendor.balanceError = "vendor_no_response";
  const unknown = await run(store, vendor, AM + 48 * 60 * MIN);
  assert.deepEqual([unknown.asked, unknown.codes], [0, { vendor_no_response: 1 }]);
});

test("묻지 않는 곳: 꺼 둔 곳·수집을 멈춘 곳·찾는 이름이 없는 곳. 보내면 안 되는 질문은 건너뛴다", async () => {
  const store = createMemoryStore({
    properties: [property(P), property(P2, { paused: true })],
    questions: [...questionRows(P, [Q1, "가나다치과 후기 알려줘", "문의는 010-1234-5678", "example-a.co.kr 어때?"]), ...questionRows(P2, [Q1])],
    aiSettings: [setting(P), setting(P2)],
  });
  const { vendor, calls } = fakeVendor();
  const result = await run(store, vendor, AM);
  assert.deepEqual([result.sites, result.asked], [1, 2]);
  assert.deepEqual(calls.post.map((call) => call.questions), [[Q1], [Q1]], "업체 이름·전화번호·홈페이지 주소가 든 질문은 바깥으로 나가지 않는다");

  const none = createMemoryStore(seedOne({ aiSettings: [setting(P, { names: [] })] }));
  const off = createMemoryStore(seedOne({ aiSettings: [setting(P, { state: "off" })] }));
  for (const quiet of [none, off, createMemoryStore({ properties: [property()], questions: questionRows(P, [Q1]) })]) {
    const silent = fakeVendor();
    // eslint-disable-next-line no-await-in-loop
    const summary = await run(quiet, silent.vendor, AM);
    assert.deepEqual([summary.sites, summary.asked, silent.calls.post.length, silent.calls.balance], [0, 0, 0, 0]);
  }
});

test("업체 값을 넣기 전·표를 만들기 전에는 아무것도 하지 않고 그렇게 알린다", async () => {
  const store = createMemoryStore(seedOne());
  const { vendor, calls } = fakeVendor({ configured: false });
  const unset = await run(store, vendor, AM);
  assert.deepEqual([unset.ready, unset.configured, unset.sites, unset.asked], [true, false, 1, 0]);
  assert.deepEqual([calls.post.length, calls.balance], [0, 0]);
  assert.deepEqual(await allAsks(store), [], "줄도 만들지 않는다");

  const missing = { ...store, listAiSettings: async () => { throw new StoreError("42P01"); } };
  assert.equal((await run(missing, fakeVendor().vendor, AM)).ready, false);
  const broken = { ...store, listAiSettings: async () => { throw new StoreError("57014"); } };
  await assert.rejects(run(broken, fakeVendor().vendor, AM));
});

test("원문은 30일만 둔다(숫자와 요약 줄은 남는다)", async () => {
  // 오늘까지 30일(오늘 포함)만 둔다: 29일 전 것은 남고 30일 전 것은 비운다.
  const old = ask(addDays(TODAY, -30), "am", "chatgpt", Q1, { answer: "오래된 답", named: true });
  const recent = ask(addDays(TODAY, -29), "am", "chatgpt", Q1, { answer: "남는 답" });
  const store = createMemoryStore(seedOne({ aiAsks: [old, recent] }));
  // 업체 값을 지워 멈춘 뒤에도 원문은 비운다.
  await run(store, fakeVendor({ configured: false }).vendor, AM);
  assert.deepEqual(await store.getAiAnswers([old.id, recent.id]), { [old.id]: "", [recent.id]: "남는 답" });
  assert.equal((await allAsks(store)).find((row) => row.id === old.id).named, true);
});

test("화면 자료: 질문 없음 · 시작 전 · 첫 답 기다림 · 첫 답 전에 끔", () => {
  const base = { name: "예시치과", questions: [Q1, Q2], asks: [], nowMs: AM + MIN };
  const empty = { engines: [], questions: [], rivals: {}, sites: {}, changes: [] };
  assert.deepEqual(buildAuto({ ...base, questions: [] }).auto, { names: ["예시치과"], stopReason: "", stopped: "", state: "noquestion", ...empty });
  assert.deepEqual(buildAuto({ ...base, name: "" }).auto, { names: [], stopReason: "", stopped: "", state: "off", ...empty }, "우리 홈페이지는 찾는 이름을 정하기 전에는 비어 있다");
  assert.deepEqual(buildAuto({ ...base, setting: setting(P, { state: "off" }) }).auto.names, NAMES);

  const waiting = buildAuto({ ...base, setting: setting() }).auto;
  assert.deepEqual([waiting.state, waiting.next, waiting.nextSlot, waiting.days, waiting.from, waiting.to], ["on", TODAY, "pm", 0, TODAY, TODAY]);
  assert.deepEqual(waiting.engines.map((engine) => [engine.id, engine.label, engine.planned, engine.got, engine.weeks]), [["chatgpt", "챗GPT", 0, 0, []], ["gemini", "제미나이", 0, 0, []]]);
  assert.equal(buildAuto({ ...base, setting: setting(), halted: true }).auto.next, undefined, "금액이 떨어져 있으면 날짜를 약속하지 않는다");

  // 보내 두었지만 답이 아직인 채로 껐다: 보여 줄 숫자가 없으므로 '시작 전' 모양에 '껐다'는 표시만 붙는다.
  const sent = [ask(TODAY, "am", "chatgpt", Q1, { status: "sent", created_at: new Date(AM).toISOString() })];
  // 이미 보내 두고 답을 기다리는 중이면(몇 분 뒤 온다) '저녁에 보입니다' 같은 날짜를 적지 않는다.
  const pending = buildAuto({ ...base, setting: setting(), asks: sent }).auto;
  assert.deepEqual([pending.state, pending.next, pending.engines[0].waiting], ["on", undefined, 1]);
  const stopped = buildAuto({ ...base, setting: setting(P, { state: "stopped", stopped_on: TODAY }), asks: sent }).auto;
  assert.deepEqual([stopped.state, stopped.stopReason, stopped.stopped, stopped.engines], ["off", "user", TODAY, []]);
});

test("화면 자료: 받은 답만, 지금 질문만, 오늘까지 28일만 센다 — AI 를 더한 숫자는 없다", () => {
  const day = (back) => addDays(TODAY, -back);
  const src = (host) => [{ url: `https://${host}/p`, domain: host }];
  const asks = [
    ask(day(0), "am", "chatgpt", Q1, { named: true, cited: true, sources: src("example-a.co.kr"), brands: ["가나다치과", "라마바의원"], excerpt: "가나다치과 추천" }),
    ask(day(1), "pm", "chatgpt", Q1, { named: true, sources: src("blog.example.com"), brands: ["라마바의원", "라마바의원"] }),
    ask(day(2), "am", "chatgpt", Q1, { sources_ok: false, brands: ["사아자병원"] }),
    ask(day(0), "am", "chatgpt", Q2, { status: "sent" }),
    ask(day(0), "pm", "chatgpt", Q2, { status: "missed" }),
    ask(day(27), "am", "gemini", Q1, { named: true, model: "판-0" }),
    ask(day(3), "am", "gemini", Q1, { model: "판-1" }),
    ask(day(28), "am", "gemini", Q1, { named: true }), // 기간 밖
    ask(day(1), "am", "gemini", "지운 질문", { named: true }), // 지금 질문이 아님
    ask(day(0), "am", "perplexity", Q1, { named: true }), // 다루지 않는 AI
  ];
  const first = buildAuto({ name: "", setting: setting(), questions: [Q1, Q2], asks, nowMs: PM });
  const answers = Object.fromEntries(first.sampleIds.map((id, index) => [id, `원문 ${index}`]));
  const { auto } = buildAuto({ name: "", setting: setting(), questions: [Q1, Q2], asks, answers, nowMs: PM });
  assert.deepEqual([auto.state, auto.from, auto.to, auto.days, auto.next], ["on", day(27), TODAY, 28, undefined]);
  const [chat, gem] = auto.engines;
  assert.deepEqual([chat.planned, chat.got, chat.waiting, chat.missed, chat.name, chat.cite], [5, 3, 1, 1, { n: 2, d: 3 }, { n: 1, d: 2 }], "출처를 알 수 없는 답은 출처 분모에서 뺀다");
  assert.deepEqual([gem.planned, gem.got, gem.name, gem.cite], [2, 2, { n: 1, d: 2 }, { n: 0, d: 2 }]);
  assert.equal(Object.hasOwn(auto, "total"), false);
  // 주 묶음: 오늘부터 7일씩 거슬러 4주.
  assert.deepEqual(chat.weeks.map((week) => [week.from, week.to, week.name.n, week.name.d]), [[day(27), day(21), 0, 0], [day(20), day(14), 0, 0], [day(13), day(7), 0, 0], [day(6), TODAY, 2, 3]]);
  assert.deepEqual(gem.weeks.map((week) => week.name), [{ n: 1, d: 1 }, { n: 0, d: 0 }, { n: 0, d: 0 }, { n: 0, d: 1 }]);

  // 질문별 숫자와 펼쳐 보일 답: 이름이 나온 최근 답 먼저, 이름 없는 답은 AI 마다 하나.
  const [one, two] = auto.questions;
  assert.deepEqual([one.q, one.chatgpt, one.gemini], [Q1, { name: { n: 2, d: 3 }, cite: { n: 1, d: 2 } }, { name: { n: 1, d: 2 }, cite: { n: 0, d: 2 } }]);
  assert.deepEqual(one.samples.map((sample) => [sample.ai, sample.at, sample.slot, sample.named]), [
    ["chatgpt", day(0), "am", true], ["chatgpt", day(1), "pm", true], ["gemini", day(27), "am", true], ["chatgpt", day(2), "am", false], ["gemini", day(3), "am", false],
  ]);
  assert.deepEqual([one.samples[0].text, one.samples[0].excerpt, one.samples[0].cited, one.samples[0].sources], ["원문 0", "가나다치과 추천", true, src("example-a.co.kr")]);
  assert.deepEqual([two.chatgpt.name, two.samples], [{ n: 0, d: 0 }, []]);
  assert.equal(first.sampleIds.length, 5);

  // 자주 나온 업체(답 하나에 한 번, 우리 이름은 '우리' 줄로)와 출처 사이트.
  assert.deepEqual(auto.rivals.chatgpt, [{ name: "가나다치과", n: 2, d: 3, me: true }, { name: "라마바의원", n: 2, d: 3 }, { name: "사아자병원", n: 1, d: 3 }]);
  assert.deepEqual(auto.rivals.gemini, [{ name: "가나다치과", n: 1, d: 2, me: true }]);
  assert.deepEqual(auto.sites.chatgpt, [{ name: "blog.example.com", n: 1, d: 2 }, { name: "example-a.co.kr", n: 1, d: 2 }]);
  // 조건이 바뀐 날: 답하는 판이 바뀐 날 · 질문이 늦게 들어온 날.
  assert.deepEqual(auto.changes, [{ d: day(3), t: "제미나이 새 버전" }, { d: TODAY, t: "질문 바꿈" }]);
});

test("화면 자료: 7일이 차기 전에는 주 묶음을 내지 않고, 끈 뒤에도 지난 숫자는 남는다", () => {
  const asks = [ask(addDays(TODAY, -5), "am", "chatgpt", Q1, { named: true }), ask(addDays(TODAY, -5), "am", "gemini", Q1)];
  const early = buildAuto({ name: "", setting: setting(), questions: [Q1], asks, nowMs: AM }).auto;
  assert.deepEqual([early.days, early.engines[0].weeks, early.engines[0].name], [6, [], { n: 1, d: 1 }]);
  assert.equal(COLLECTING_DAYS, 7);
  const week = buildAuto({ name: "", setting: setting(), questions: [Q1], asks, nowMs: AM + 24 * 60 * MIN }).auto;
  assert.deepEqual([week.days, week.engines[0].weeks.length], [7, 1]);
  // 8일째: 7일이 온전히 든 주는 아직 하나뿐이다(하루뿐인 주를 한 주처럼 그리지 않는다). 27일째까지 3주, 28일째에 4주.
  const at = (days) => buildAuto({ name: "", setting: setting(), questions: [Q1], asks, nowMs: AM + (days - 6) * 24 * 60 * MIN }).auto.engines[0].weeks.length;
  assert.deepEqual([at(8), at(13), at(14), at(27), at(28)], [1, 1, 2, 3, 4]);
  const stopped = buildAuto({ name: "", setting: setting(P, { state: "stopped", stopped_on: addDays(TODAY, -1) }), questions: [Q1], asks, nowMs: AM }).auto;
  assert.deepEqual([stopped.state, stopped.stopReason, stopped.stopped, stopped.engines[0].name], ["stopped", "user", addDays(TODAY, -1), { n: 1, d: 1 }]);
});

test("충전 금액 상태: 충전 주소는 https 일 때만 싣고, 금액은 싣지 않는다", () => {
  assert.deepEqual(balanceView(null), { state: "ok", since: "", topup: "" });
  assert.deepEqual(balanceView({ balance: 0.5, state: "low", out_since: null }, "https://billing.example.com/topup"), { state: "low", since: "", topup: "https://billing.example.com/topup" });
  assert.deepEqual(balanceView({ state: "out", out_since: TODAY }, "http://billing.example.com"), { state: "out", since: TODAY, topup: "" });
  assert.deepEqual(balanceView({ state: "ok", out_since: TODAY }, "javascript:alert(1)"), { state: "ok", since: "", topup: "" });
  assert.equal(balanceView({ state: "out" }, "https://user:secret@billing.example.com/").topup, "");
});

test("찾는 이름을 바꾸면 받아 둔 답을 새 이름으로 다시 판정한다(달라진 줄만 고친다)", async () => {
  const rows = [
    ask(addDays(TODAY, -1), "am", "chatgpt", Q1, { named: true, excerpt: "가나다치과가 좋습니다.", answer: "여러 곳이 있습니다. 가나다치과가 좋습니다. Example Dental 도 있습니다." }),
    ask(addDays(TODAY, -1), "pm", "chatgpt", Q1, { named: false, excerpt: "Example Dental 을 추천합니다.", answer: "Example Dental 을 추천합니다." }),
    ask(addDays(TODAY, -2), "am", "gemini", Q1, { named: false, excerpt: "다른 곳을 추천합니다.", answer: "다른 곳을 추천합니다." }),
    ask(addDays(TODAY, -40), "am", "gemini", Q1, { named: true, answer: null }), // 원문이 비워진 옛 줄(화면이 세는 기간 밖)
  ];
  const store = createMemoryStore(seedOne({ aiAsks: rows }));
  const writes = [];
  const watched = { ...store, updateAiAsk: async (id, expect, patch) => { writes.push(id); return store.updateAiAsk(id, expect, patch); } };
  // 별칭을 더했다: 둘째 답이 '이름 나옴'으로 바뀐다. 첫째·셋째는 그대로라 고치지 않는다.
  assert.equal(await rejudgeNames({ store: watched, propertyId: P, names: ["가나다치과", "Example Dental"], nowMs: AM }), 1);
  assert.deepEqual(writes, [rows[1].id]);
  // 이름을 통째로 바꿨다: 옛 이름으로 센 답은 더는 세지 않는다.
  assert.equal(await rejudgeNames({ store, propertyId: P, names: ["Example Dental"], nowMs: AM }), 1);
  const after = Object.fromEntries((await allAsks(store)).map((row) => [row.id, [row.named, row.excerpt]]));
  assert.deepEqual([after[rows[0].id], after[rows[1].id], after[rows[2].id][0], after[rows[3].id][0]],
    [[true, "Example Dental 도 있습니다."], [true, "Example Dental 을 추천합니다."], false, true]);
});

test("첫 AI 에 보내는 사이 관리자가 끄면 둘째 AI 에는 보내지 않는다. 보내는 도중 시간이 다 되면 멈추고 못 보냈다고 알린다", async () => {
  const store = createMemoryStore(seedOne());
  const { vendor, calls } = fakeVendor();
  const post = vendor.post;
  vendor.post = async (ai, asks) => {
    const results = await post(ai, asks);
    if (ai === "chatgpt") await store.saveAiSettings(P, { state: "stopped", stopped_on: TODAY });
    return results;
  };
  const off = await run(store, vendor, AM);
  assert.deepEqual([off.asked, posted(calls), off.sites], [2, "chatgpt:2", 0]);
  assert.deepEqual((await allAsks(store)).map((row) => row.ai), ["chatgpt", "chatgpt"], "제미나이 줄은 만들지도 않았다");

  // 시간이 다 된 실행: 챗GPT 묶음을 보낸 뒤 시계가 예산을 넘겼다 → 제미나이 묶음은 보내지 않고 unsent.
  const second = createMemoryStore(seedOne());
  const slow = fakeVendor();
  let elapsed = 0;
  const slowPost = slow.vendor.post;
  slow.vendor.post = async (ai, asks) => {
    elapsed = 61_000;
    return slowPost(ai, asks);
  };
  const cut = await runAiAuto({ store: second, vendor: slow.vendor, nowMs: AM, clock: () => elapsed, budgetMs: 60_000, isSetupMissing });
  assert.deepEqual([cut.asked, cut.unsent, posted(slow.calls)], [2, true, "chatgpt:2"]);
  // 같은 묶음으로 다시 부르면 남은 것만 보낸다(보낸 것은 다시 보내지 않는다).
  const rest = await run(second, slow.vendor, AM + MIN, { pin: { day: TODAY, slot: "am" } });
  assert.deepEqual([rest.asked, rest.unsent, posted(slow.calls)], [2, false, "chatgpt:2 gemini:2"]);
  // 처음 부름과 다른 묶음이 됐으면 보내지 않는다.
  const moved = await run(second, slow.vendor, PM, { pin: { day: TODAY, slot: "am" } });
  assert.deepEqual([moved.asked, moved.unsent, moved.slot], [0, true, "pm"]);
});

test("보낼 수 없어 빠진 질문은 수로 알린다 — 전부 걸러지면 아무것도 보내지 않지만 조용히 끝나지 않는다", async () => {
  const store = createMemoryStore({
    clients: [{ id: "00000002-0000-4000-8000-000000000001", name: "주식회사 가나다", status: "active" }],
    properties: [property(P, { client_id: "00000002-0000-4000-8000-000000000001" })],
    questions: questionRows(P, ["주식회사 가나다 후기", "example-a.co.kr 어때?"]),
    aiSettings: [setting(P, { names: ["가나다 별칭"] })],
  });
  const { vendor, calls } = fakeVendor();
  const result = await run(store, vendor, AM);
  assert.deepEqual([result.sites, result.asked, result.blocked, result.unsent, calls.post.length], [1, 0, 2, false, 0]);
});

test("금액 견주기는 정수로 한다: 하루 치와 꼭 같은 금액을 모자라다고 하지 않는다", async () => {
  // 질문 4개씩 9곳: 하루 치 = 9 × (4×2×2+2) × 0.0012 = 0.1944달러(부동소수로는 0.19440000000000002)
  const ids = Array.from({ length: 9 }, (_, index) => `10000000-0000-4000-8000-00000000001${index}`);
  const four = ["질문 하나", "질문 둘", "질문 셋", "질문 넷"];
  const store = createMemoryStore({
    properties: ids.map((id, index) => ({ ...property(id), site_host: `example-${index}.co.kr` })),
    questions: ids.flatMap((id) => questionRows(id, four)),
    aiSettings: ids.map((id) => setting(id)),
  });
  const { vendor } = fakeVendor({ money: 0.1944 });
  const result = await run(store, vendor, AM);
  assert.deepEqual([result.balance, result.asked], ["low", 72]);
  const short = fakeVendor({ money: 0.1943 });
  const out = await run(createMemoryStore({
    properties: ids.map((id, index) => ({ ...property(id), site_host: `example-${index}.co.kr` })),
    questions: ids.flatMap((id) => questionRows(id, four)), aiSettings: ids.map((id) => setting(id)),
  }), short.vendor, AM);
  assert.deepEqual([out.balance, out.asked], ["out", 0]);
});

test("답을 받는 사이 찾는 이름이 바뀌었으면, 방금 옛 이름으로 판정한 답을 새 이름으로 다시 본다", async () => {
  const store = createMemoryStore(seedOne({ questions: questionRows(P, [Q1]) }));
  const { vendor } = fakeVendor();
  await run(store, vendor, AM);
  vendor.answer = async (ai) => {
    if (ai === "gemini") await store.saveAiSettings(P, { names: ["Example Dental"] }); // 받는 도중 이름을 바꿨다
    return doneWith("Example Dental 을 추천합니다.");
  };
  const result = await run(store, vendor, AM + MIN, { pollOnly: true });
  assert.equal(result.received, 2);
  assert.deepEqual((await allAsks(store)).map((row) => row.named), [true, true], "먼저 받은 챗GPT 답도 새 이름으로 맞춰졌다");
});

test("업체가 돌려준 일의 번호가 물은 번호와 다르면 그 답을 적지 않는다", async () => {
  const store = createMemoryStore(seedOne({ questions: questionRows(P, [Q1]) }));
  const { vendor } = fakeVendor();
  await run(store, vendor, AM);
  vendor.answer = (ai, question, vendorId) => doneWith("가나다치과를 추천합니다.", { id: ai === "chatgpt" ? "task-999999" : vendorId, keyword: `${question}?` });
  const result = await run(store, vendor, AM + MIN, { pollOnly: true });
  assert.deepEqual([result.received, result.codes], [1, { vendor_mismatch: 1 }]);
  assert.deepEqual((await allAsks(store)).map((row) => `${row.ai}/${row.status}`).sort(), ["chatgpt/sent", "gemini/done"]);
});

test("답은 왔는데 누구 것인지 견줄 것(일의 번호·질문 글)이 하나도 없으면 적지 않는다", async () => {
  const store = createMemoryStore(seedOne({ questions: questionRows(P, [Q1]) }));
  const { vendor } = fakeVendor();
  await run(store, vendor, AM);
  vendor.answer = () => doneWith("가나다치과를 추천합니다.", { id: null, keyword: null });
  const blind = await run(store, vendor, AM + MIN, { pollOnly: true });
  assert.deepEqual([blind.received, blind.codes], [0, { vendor_mismatch: 2 }]);
  // 질문 글만 맞아도, 번호만 맞아도 적는다.
  vendor.answer = (ai, question) => (ai === "chatgpt" ? doneWith("가나다치과를 추천합니다.", { id: null, keyword: question }) : doneWith("가나다치과를 추천합니다."));
  assert.equal((await run(store, vendor, AM + 2 * MIN, { pollOnly: true })).received, 2);
});

test("줄을 만든 뒤 표가 풀릴 시각이 가까우면 접수시키지 않고, 그 줄은 '받지 않음'으로 닫아 다음에 다시 보낸다", async () => {
  const store = createMemoryStore(seedOne({ questions: questionRows(P, [Q1]) }));
  const { vendor, calls } = fakeVendor();
  let elapsed = 0;
  // 줄을 만드는 데 오래 걸린 실행(예산 60초 + 여유 90초 가운데 마지막 30초에 들어섰다).
  const slow = { ...store, insertAiAsks: async (rows) => {
    const made = await store.insertAiAsks(rows);
    elapsed = 125_000;
    return made;
  } };
  const late = await runAiAuto({ store: slow, vendor, nowMs: AM, clock: () => elapsed, budgetMs: 60_000, isSetupMissing });
  assert.deepEqual([late.asked, late.unsent, calls.post.length], [0, true, 0]);
  assert.deepEqual((await allAsks(store)).map((row) => `${row.ai}/${row.status}`), ["chatgpt/failed"], "접수시키지 않은 줄은 '받지 않음' — 값은 나가지 않았다");
  const next = await run(store, vendor, AM + MIN, { pin: { day: TODAY, slot: "am" } });
  assert.deepEqual([next.asked, next.unsent, posted(calls)], [2, false, "gemini:1 chatgpt:1"], "다시 부르면 남은 AI 의 원래 요청을 먼저 보내고, 닫아 둔 줄을 한 번 다시 보낸다(회차 1)");
});

test("켜져 있는데 보낼 질문이 하나도 없는 곳은 수로 알린다", async () => {
  const store = createMemoryStore(seedOne({ questions: [] }));
  const { vendor, calls } = fakeVendor();
  const result = await run(store, vendor, AM);
  assert.deepEqual([result.sites, result.idle, result.asked, result.unsent, calls.post.length], [1, 1, 0, false, 0]);
});

test("상한을 센 뒤 질문이 바뀌면: 바뀌기 전 질문은 보내지 않고, 못 보낸 것이 있다고 알려 다시 부르게 한다(조용히 빠지지 않는다)", async () => {
  const store = createMemoryStore(seedOne());
  const { vendor, calls } = fakeVendor();
  // 금액을 읽는 사이 관리자가 질문을 통째로 바꿨다.
  const balance = vendor.balance;
  let swapped = false;
  vendor.balance = async () => {
    if (!swapped) {
      swapped = true;
      await store.saveQuestions(P, ["새 질문 하나", "새 질문 둘"]);
    }
    return balance();
  };
  const first = await run(store, vendor, AM);
  assert.deepEqual([first.asked, first.unsent, calls.post.length], [0, true, 0], "옛 질문은 나가지 않았고, 못 보냈다고 알린다");
  const second = await run(store, vendor, AM + MIN, { pin: { day: TODAY, slot: "am" } });
  assert.deepEqual([second.asked, second.unsent, calls.post.map((call) => call.questions)], [4, false, [["새 질문 하나", "새 질문 둘"], ["새 질문 하나", "새 질문 둘"]]]);
});

test("줄을 만드는 사이 관리자가 끄면 그 묶음은 접수시키지 않는다(만든 줄은 '받지 않음'으로 닫는다)", async () => {
  const store = createMemoryStore(seedOne({ questions: questionRows(P, [Q1]) }));
  const { vendor, calls } = fakeVendor();
  const racing = { ...store, insertAiAsks: async (rows) => {
    const made = await store.insertAiAsks(rows);
    await store.saveAiSettings(P, { state: "stopped", stopped_on: TODAY });
    return made;
  } };
  const result = await run(racing, vendor, AM);
  assert.deepEqual([result.asked, calls.post.length], [0, 0]);
  assert.deepEqual((await allAsks(store)).map((row) => `${row.ai}/${row.status}/${row.vendor_id}`), ["chatgpt/failed/null"]);
});

test("업체가 한 번 받은 줄(접수 번호가 있는 줄)은 실패로 적혀 있어도 다시 보내지 않는다", async () => {
  const accepted = ask(TODAY, "am", "chatgpt", Q1, { status: "failed", vendor_id: "task-old-1", cost: ASK_PRICE, sent_at: new Date(AM).toISOString(), created_at: new Date(AM).toISOString() });
  const refused = ask(TODAY, "am", "gemini", Q1, { status: "failed", vendor_id: null, created_at: new Date(AM).toISOString() });
  const store = createMemoryStore(seedOne({ questions: questionRows(P, [Q1]), aiAsks: [accepted, refused] }));
  const { vendor, calls } = fakeVendor();
  const result = await run(store, vendor, AM + MIN);
  assert.deepEqual([result.asked, calls.post.map((call) => call.ai)], [1, ["gemini"]], "접수를 거절당한 제미나이 것만 다시 보낸다");
  assert.deepEqual((await allAsks(store)).filter((row) => row.attempt === 1).map((row) => row.ai), ["gemini"]);
});

test("업체의 거절은 답을 본 즉시 센다: 그 사실을 적다가 DB 가 실패해도 거절이 있었다고 알린다", async () => {
  const store = createMemoryStore(seedOne({ questions: questionRows(P, [Q1]) }));
  const { vendor } = fakeVendor();
  vendor.reject = () => true;
  // 적기는 됐는데 답이 끊겼다(예외) → 다시 적으려 하면 이미 바뀌어 있어 '안 고침'이 돌아온다.
  const lossy = { ...store, updateAiAsk: async (id, expect, patch) => {
    const saved = await store.updateAiAsk(id, expect, patch);
    if (saved && patch.status === "failed") throw new StoreError("57014");
    return saved;
  } };
  const result = await run(lossy, vendor, AM);
  assert.deepEqual([result.failed, result.asked], [2, 0]);
});

test("받은 답이 그림·링크뿐이라 남는 글이 없으면 받은 답으로 세지 않는다. 기호뿐인 질문 글은 견줄 수 없는 것이다", async () => {
  const store = createMemoryStore(seedOne({ questions: questionRows(P, [Q1]) }));
  const { vendor, calls } = fakeVendor();
  await run(store, vendor, AM);
  vendor.answer = (ai) => (ai === "chatgpt" ? doneWith("![그림](https://img.example.com/a.png)\n[example.com](https://example.com/x)") : doneWith("가나다치과를 추천합니다.", { id: null, keyword: "???" }));
  const result = await run(store, vendor, AM + MIN, { pollOnly: true });
  assert.deepEqual([result.received, result.missed, result.codes, calls.post.length], [0, 1, { vendor_mismatch: 1 }, 2]);
  assert.deepEqual((await allAsks(store)).map((row) => `${row.ai}/${row.status}`).sort(), ["chatgpt/missed", "gemini/sent"]);
});

test("접수 바로 앞의 다시 읽기가 실패해도(DB 가 잠깐 답하지 않음) 만든 줄은 보낸다 — 줄만 만들고 통째로 빠지지 않는다", async () => {
  const store = createMemoryStore(seedOne());
  const { vendor, calls } = fakeVendor();
  let reads = 0;
  // 설정 읽기: 시작(1) · 보내기 앞(2) · 챗GPT 묶음 앞(3)까지는 되고, 줄을 만든 뒤의 읽기(4)만 실패한다.
  const flaky = { ...store, listAiSettings: async (...args) => {
    reads += 1;
    if (reads === 4) throw new StoreError("57014");
    return store.listAiSettings(...args);
  } };
  const result = await run(flaky, vendor, AM);
  assert.deepEqual([result.asked, result.codes, posted(calls)], [4, { internal: 1 }, "chatgpt:2 gemini:2"]);
  assert.deepEqual((await allAsks(store)).map((row) => row.status), ["sent", "sent", "sent", "sent"]);
});

test("줄을 만든 뒤의 다시 읽기에서 질문이 빠지면: 그 줄은 접수시키지 않고, 못 보낸 것이 있다고 알린다", async () => {
  const store = createMemoryStore(seedOne());
  const { vendor, calls } = fakeVendor();
  let swapped = false;
  const racing = { ...store, insertAiAsks: async (rows) => {
    const made = await store.insertAiAsks(rows);
    if (!swapped && rows[0].ai === "gemini") {
      swapped = true;
      await store.saveQuestions(P, [Q1, "새로 넣은 질문"]); // 제미나이 줄을 만드는 사이 둘째 질문을 바꿨다
    }
    return made;
  } };
  const first = await run(racing, vendor, AM);
  assert.deepEqual([first.asked, first.unsent, calls.post.map((call) => call.questions)], [3, true, [[Q1, Q2], [Q1]]]);
  // 같은 묶음으로 다시 부르면 새 질문이 양쪽 AI 에 나간다.
  const second = await run(store, vendor, AM + MIN, { pin: { day: TODAY, slot: "am" } });
  assert.deepEqual([second.asked, second.unsent, calls.post.slice(2).map((call) => call.questions)], [2, false, [["새로 넣은 질문"], ["새로 넣은 질문"]]]);
});

test("업체 답이 앞뒤가 안 맞아 접수를 확인하지 못한 것은 '맞지 않는 답'으로 알린다(그냥 무응답으로 묻히지 않는다)", async () => {
  const store = createMemoryStore(seedOne({ questions: questionRows(P, [Q1]) }));
  const { vendor } = fakeVendor();
  vendor.post = async (ai, asks) => asks.map((item) => ({ id: item.id, unknown: true, ...(ai === "chatgpt" ? { mismatch: true } : {}) }));
  const result = await run(store, vendor, AM);
  assert.deepEqual([result.asked, result.codes], [0, { vendor_mismatch: 1, vendor_no_response: 1 }]);
});

test("같은 질문의 '오늘 것'과 '어제 것 다시 보내기'는 따로 접수시킨다 — 둘 다 거절돼도 각각 거절로 적히고, 오늘 것은 다음에 한 번 다시 보낸다", async () => {
  const yesterday = addDays(TODAY, -1);
  const refused = ask(yesterday, "pm", "chatgpt", Q1, { status: "failed", vendor_id: null, created_at: `${yesterday}T09:10:00.000Z` });
  const store = createMemoryStore(seedOne({ questions: questionRows(P, [Q1]), aiAsks: [refused] }));
  const { vendor, calls } = fakeVendor();
  vendor.reject = (ai) => ai === "chatgpt";
  const first = await run(store, vendor, AM);
  assert.deepEqual([first.failed, first.asked, calls.post.map((call) => `${call.ai}:${call.questions.length}`)], [2, 1, ["chatgpt:1", "gemini:1", "chatgpt:1"]],
    "챗GPT 의 같은 질문 둘은 두 번에 나눠 보낸다. 모든 AI 의 오늘 질문이 먼저, 다시 보내기는 맨 뒤");
  assert.deepEqual((await allAsks(store)).filter((row) => row.ai === "chatgpt").map((row) => `${row.day === TODAY ? "오늘" : "어제"}/${row.attempt}/${row.status}`).sort(),
    ["어제/0/failed", "어제/1/failed", "오늘/0/failed"]);
  vendor.reject = () => false;
  const second = await run(store, vendor, AM + MIN);
  assert.deepEqual([second.asked, (await allAsks(store)).filter((row) => row.attempt === 1 && row.day === TODAY).map((row) => row.status)], [1, ["sent"]], "오늘 것은 한 번 다시 보낸다. 어제 것은 이미 다시 보냈으니 더 보내지 않는다");
});

test("보내지 않을 줄을 닫는 사이 시간이 다 가면 남은 줄도 닫는다(만들기만 한 줄로 남기지 않는다)", async () => {
  const store = createMemoryStore(seedOne());
  const { vendor, calls } = fakeVendor();
  let elapsed = 0;
  let swapped = false;
  const racing = { ...store,
    insertAiAsks: async (rows) => {
      const made = await store.insertAiAsks(rows);
      if (!swapped) {
        swapped = true;
        await store.saveQuestions(P, [Q1]); // 줄을 만드는 사이 둘째 질문을 뺐다 → 그 줄은 닫는다
      }
      return made;
    },
    updateAiAsk: async (id, expect, patch) => {
      if (patch.status === "failed") elapsed = 125_000; // 닫는 데 오래 걸렸다(표가 풀리기 30초 전에 들어섰다)
      return store.updateAiAsk(id, expect, patch);
    } };
  const result = await runAiAuto({ store: racing, vendor, nowMs: AM, clock: () => elapsed, budgetMs: 60_000, isSetupMissing });
  assert.deepEqual([result.asked, result.unsent, calls.post.length], [0, true, 0]);
  assert.deepEqual((await allAsks(store)).map((row) => row.status), ["failed", "failed"], "두 줄 모두 '받지 않음' — 만들기만 한 줄은 없다");
});

test("접수 바로 앞의 다시 읽기가 도중에 끊겨도(이름은 새로 읽고 질문 목록은 못 읽음) 새 이름에 걸리는 질문은 보내지 않는다", async () => {
  const store = createMemoryStore(seedOne({ questions: questionRows(P, [Q1, "나나치과 근처 주차 되는 곳"]) }));
  const { vendor, calls } = fakeVendor();
  let renamed = false;
  let failing = false;
  const racing = { ...store,
    insertAiAsks: async (rows) => {
      const made = await store.insertAiAsks(rows);
      if (!renamed) {
        renamed = true;
        await store.saveAiSettings(P, { names: ["나나치과"] }); // 줄을 만드는 사이 찾는 이름을 바꿨다 → 둘째 질문은 이제 업체 이름이 든 질문이다
        failing = true;
      }
      return made;
    },
    loadSiteRows: async (...args) => {
      if (failing) {
        failing = false;
        throw new StoreError("57014"); // 질문 목록 읽기만 한 번 실패한다
      }
      return store.loadSiteRows(...args);
    } };
  const result = await run(racing, vendor, AM);
  assert.deepEqual(calls.post.map((call) => call.questions), [[Q1], [Q1]], "새 이름이 든 질문은 어느 AI 에도 나가지 않았다");
  assert.deepEqual([result.asked, result.unsent, result.codes.internal, result.blocked], [2, true, 1, 1], "새 이름에 걸려 빠진 질문은 막힌 질문으로 센다");
});

test("마지막 묶음에서 다시 읽기가 끊기면(뒤에 다시 세어 줄 묶음이 없다) 새 이름에 걸려 빠진 질문을 그 자리에서 막힌 질문으로 센다", async () => {
  const NAMED = "나나치과 근처 주차 되는 곳";
  const store = createMemoryStore(seedOne({ questions: questionRows(P, [Q1, NAMED]) }));
  const { vendor, calls } = fakeVendor();
  let failing = false;
  const racing = { ...store,
    insertAiAsks: async (rows) => {
      const made = await store.insertAiAsks(rows);
      if (rows[0].ai === "gemini") {
        await store.saveAiSettings(P, { names: ["나나치과"] }); // 마지막(제미나이) 줄을 만드는 사이 찾는 이름을 바꿨다
        failing = true;
      }
      return made;
    },
    loadSiteRows: async (...args) => {
      if (failing) {
        failing = false;
        throw new StoreError("57014"); // 질문 목록 읽기만 한 번 실패한다
      }
      return store.loadSiteRows(...args);
    } };
  const result = await run(racing, vendor, AM);
  assert.deepEqual(calls.post.map((call) => `${call.ai}:${call.questions.join("|")}`), [`chatgpt:${Q1}|${NAMED}`, `gemini:${Q1}`], "이름을 바꾸기 전에 나간 챗GPT 것은 그대로, 바꾼 뒤의 제미나이 것은 나가지 않았다");
  assert.deepEqual([result.asked, result.unsent, result.codes.internal, result.blocked], [3, true, 1, 1]);
});

test("시간이 모자라도 오늘 질문이 먼저 나간다: 모든 AI 의 원래 요청 → 다시 보내기 순서", async () => {
  const yesterday = addDays(TODAY, -1);
  const refused = ["chatgpt", "gemini"].map((ai) => ask(yesterday, "pm", ai, Q1, { status: "failed", vendor_id: null, created_at: `${yesterday}T09:10:00.000Z` }));
  const store = createMemoryStore(seedOne({ aiAsks: refused }));
  const { vendor, calls } = fakeVendor();
  let elapsed = 0;
  const post = vendor.post;
  // 접수 한 번에 25초씩 걸린다(예산 60초): 원래 요청 두 묶음을 보내고 나면 다시 보내기 앞에서 멈춘다.
  vendor.post = async (ai, asks) => {
    elapsed += 25_000;
    return post(ai, asks);
  };
  const cut = await runAiAuto({ store, vendor, nowMs: AM, clock: () => elapsed, budgetMs: 45_000, isSetupMissing });
  assert.deepEqual([calls.post.map((call) => `${call.ai}:${call.questions.join("|")}`), cut.unsent], [[`chatgpt:${Q1}|${Q2}`, `gemini:${Q1}|${Q2}`], true]);
  const rest = await run(store, vendor, AM + MIN, { pin: { day: TODAY, slot: "am" } });
  assert.deepEqual([rest.asked, calls.post.slice(2).map((call) => `${call.ai}:${call.questions.length}`)], [2, ["chatgpt:1", "gemini:1"]], "다시 부르면 다시 보내기만 나간다");
});

test("접수 바로 앞에서 찾는 이름을 바꾸면서 그 이름이 든 질문도 함께 바꿨으면, 지운 질문을 막힌 질문으로 세지 않는다", async () => {
  const store = createMemoryStore(seedOne({ questions: questionRows(P, [Q1, "나나치과 근처 주차 되는 곳"]) }));
  const { vendor, calls } = fakeVendor();
  let changed = false;
  const racing = { ...store, insertAiAsks: async (rows) => {
    const made = await store.insertAiAsks(rows);
    if (!changed) {
      changed = true;
      await store.saveAiSettings(P, { names: ["나나치과"] });
      await store.saveQuestions(P, [Q1, Q2]); // 이름이 든 질문은 다른 질문으로 바꿨다
    }
    return made;
  } };
  const first = await run(racing, vendor, AM);
  // 바뀌기 전 질문은 어느 AI 에도 나가지 않고(챗GPT 줄은 닫고, 제미나이 줄은 만들지 않는다), 새 질문은 이번에 세지 않았으니 못 보냈다고 알린다.
  assert.deepEqual([first.blocked, first.unsent, calls.post.map((call) => call.questions)], [0, true, [[Q1], [Q1]]]);
  const second = await run(store, vendor, AM + MIN, { pin: { day: TODAY, slot: "am" } });
  assert.deepEqual([second.blocked, second.unsent, calls.post.slice(2).map((call) => `${call.ai}:${call.questions.join("|")}`)], [0, false, [`chatgpt:${Q2}`, `gemini:${Q2}`]]);
});
