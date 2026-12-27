// 챗GPT·제미나이에 대신 물어 주는 수집 업체와의 통신(대기 방식). 우리 PC·계정으로는 묻지 않는다.
// 열쇠는 서버 환경 변수(MI_AI_ASK_KEY)에만 있고, 응답·기록·오류 글에 싣지 않는다. 업체가 준 글도 그대로 던지지 않는다(고정 부호만).
// 질문 글만 나간다. 업체 이름·별칭·홈페이지 주소는 보내지 않는다(받은 답에서 우리 서버가 찾는다).
const BASE = "https://api.dataforseo.com";
const PATH = "/v3/ai_optimization";
const TIMEOUT_MS = 20_000;
const KOREA = 2410; // 지역: 대한민국
export const POST_BATCH = 100; // 한 번에 보낼 수 있는 요청 수(업체 상한)
export const VENDOR_ENGINES = Object.freeze({ chatgpt: "chat_gpt", gemini: "gemini" });

// 업체의 상태 부호(공식 오류 표, 2026-12-27 확인).
const CREATED = 20100;
const OK = 20000;
const PARTIAL = 40106; // 일부만 받음(받은 글이 있으면 답으로 쓴다)
const WAITING = new Set([40601, 40602]); // 접수됨 · 줄 서 있음
// 이 일은 끝내 답이 나오지 않는다고 업체가 확정한 것: 결과 없음 · 실행 실패(다시 내라고 안내) · 지워짐 · AI 응답 시간 초과 · 일 없음 · 결과 기한 지남.
// 여기 없는 부호(내부 오류 5xxxx·요청량 제한 등)는 '모름'이다 — 실패로 읽으면 같은 질문을 다시 보내 돈이 두 번 나갈 수 있어 기다림으로 둔다.
const GAVE_UP = new Set([40102, 40103, 40105, 40107, 40401, 40403]);
// 접수할 때 업체가 '받지 않았다'고 분명히 한 부호: 요청 모양이 틀림 · 인증·계정 문제 · 금액 부족·한도 · 요청량 제한.
// 여기 없는 부호는 접수됐는지 모르는 것이다(다시 보내지 않는다).
const REFUSED = new Set([40000, 40006, 40100, 40104, 40200, 40201, 40202, 40203, 40205, 40206, 40207, 40209, 40210, 40501, 40502, 40503, 40506, 40507]);

export class VendorError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

// 질문 글 견주기: 글자와 숫자만 본다(띄어쓰기·문장 부호·대소문자·전각 차이는 같은 글이다 — 업체가 물음표를 떼거나 빈칸을 바꿔 돌려줘도 같다).
const letters = (value) => String(value ?? "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
/** 질문 글을 견줄 때 쓰는 모양(글자·숫자만). 한 번에 접수시키는 묶음 안에서는 이 모양이 겹치지 않게 나눠 보낸다. */
export const questionKey = (question) => letters(question);
/** 견줄 수 있는 질문 글인가(글자나 숫자가 하나라도 있다). 기호뿐인 글·빈 글은 견줄 수 없다. */
export const comparable = (returned) => typeof returned === "string" && letters(returned) !== "";
/** 업체가 돌려준 질문 글이 우리 질문과 다른가. 견줄 수 없는 글이면 '모름'이라 다르다고 하지 않는다. */
export const otherQuestion = (returned, question) => comparable(returned) && letters(returned) !== letters(question);

// 열쇠는 '아이디:암호'를 Base64 로 적은 한 줄이다. 모양이 아니면 설정 전으로 본다.
function authOf(key) {
  const value = typeof key === "string" ? key.trim() : "";
  if (!/^[A-Za-z0-9+/]{16,400}={0,2}$/u.test(value)) return "";
  try {
    return Buffer.from(value, "base64").toString("utf8").includes(":") ? `Basic ${value}` : "";
  } catch {
    return "";
  }
}

const SOURCE_URL_MAX = 500;
// 출처 주소는 http(s) 만, 아이디·암호가 든 주소는 버린다(화면이 그대로 링크로 건다).
function sourceUrl(raw) {
  if (typeof raw !== "string" || raw.length > SOURCE_URL_MAX || !/^https?:\/\//iu.test(raw)) return "";
  try {
    const url = new URL(raw);
    return url.username || url.password ? "" : url.href;
  } catch {
    return "";
  }
}

/**
 * 업체가 돌려준 일 하나 → { state, keyword, cost } (+ 받았으면 text, sources, brands, model, sourcesOk).
 * state: done 받음 · waiting 기다림(모르는 부호 포함) · failed 업체가 '답이 끝내 안 나온다'고 확정(한 번 다시 보낼 수 있다)
 *        · empty 끝났다는데 읽을 답이 없음(값은 이미 나갔을 수 있어 다시 보내지 않는다).
 * keyword = 업체가 돌려준 질문 글, id = 돌려준 일의 번호(있을 때만). 부르는 쪽이 제 것과 같은지 본다 — 남의 답을 제 줄에 적지 않게.
 */
export function readTask(task) {
  return { ...readState(task), id: typeof task?.id === "string" ? task.id : null };
}

function readState(task) {
  const code = Number(task?.status_code);
  const cost = Number.isFinite(Number(task?.cost)) ? Number(task.cost) : 0;
  const keyword = typeof task?.data?.keyword === "string" ? task.data.keyword : null;
  if (GAVE_UP.has(code)) return { state: "failed", keyword, cost };
  if (code !== OK && code !== PARTIAL) return { state: "waiting", keyword, cost }; // 접수됨·줄 서 있음, 그리고 모르는 부호
  const result = Array.isArray(task?.result) ? task.result[0] : null;
  if (!result) return { state: "empty", keyword, cost };
  const items = Array.isArray(result.items) ? result.items.filter((item) => item && typeof item === "object") : [];
  const text = String(result.markdown || items.map((item) => item.markdown || item.original_text || "").join("\n") || "");
  const lists = [result.sources, ...items.map((item) => item.sources)];
  const given = lists.flatMap((list) => (Array.isArray(list) ? list : []));
  const seen = new Set();
  const sources = [];
  for (const source of given) {
    const url = sourceUrl(source?.url);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    sources.push({ url, domain: typeof source.domain === "string" ? source.domain.slice(0, 253) : "" });
  }
  // 출처를 알 수 있는 답 = 출처 칸이 왔고(빈 목록 = 출처 없음도 포함), 온 줄 가운데 읽을 수 있는 것이 있다. 줄은 왔는데 하나도 못 읽으면 '모름'이다.
  const sourcesOk = lists.some((list) => Array.isArray(list)) && !(given.length > 0 && sources.length === 0);
  const brands = [...new Set([result.brand_entities, ...items.map((item) => item.brand_entities)]
    .flatMap((list) => (Array.isArray(list) ? list : []))
    .map((brand) => (typeof brand?.title === "string" ? brand.title.trim() : ""))
    .filter(Boolean))];
  if (!text.trim()) return { state: "empty", keyword, cost };
  return { state: "done", keyword, text, sources, brands, model: typeof result.model === "string" ? result.model : "", sourcesOk, cost };
}

export function createAiVendor({ key, fetchImpl = fetch, base = BASE } = {}) {
  const authorization = authOf(key);
  const configured = Boolean(authorization);

  async function call(path, body) {
    if (!configured) throw new VendorError("vendor_unconfigured");
    let response;
    try {
      response = await fetchImpl(base + path, {
        method: body ? "POST" : "GET",
        headers: { authorization, "content-type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new VendorError("vendor_no_response");
    }
    if (response.status === 401 || response.status === 403) throw new VendorError("vendor_denied");
    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    if (!response.ok || !payload || !Array.isArray(payload.tasks)) throw new VendorError("vendor_no_response");
    return payload.tasks;
  }

  return Object.freeze({
    configured,
    /** 남은 충전 금액(달러). */
    async balance() {
      const tasks = await call("/v3/appendix/user_data");
      // 숫자로 온 값만 금액으로 읽는다(true·글자·배열을 숫자로 바꿔 읽지 않는다).
      const balance = Number(tasks[0]?.status_code) === OK ? tasks[0]?.result?.[0]?.money?.balance : null;
      if (typeof balance !== "number" || !Number.isFinite(balance) || balance < 0) throw new VendorError("vendor_no_response");
      return balance;
    },
    /**
     * 질문들을 접수시킨다. asks: [{ id, question }] → 같은 순서로 [{ id, vendorId, cost } | { id, failed: true } | { id, unknown: true }].
     * failed = 업체가 받지 않았다고 확정(4xxxx: 잘못된 칸·금액 부족·요청량 제한 등). unknown = 접수됐는지 알 수 없음(내부 오류·답에 그 요청이 없음).
     */
    async post(ai, asks) {
      const engine = VENDOR_ENGINES[ai];
      if (!engine || !asks.length || asks.length > POST_BATCH) throw new VendorError("vendor_bad_request");
      const body = asks.map((ask) => ({
        keyword: ask.question, location_code: KOREA, language_code: "ko", priority: 1, tag: ask.id,
        ...(ai === "chatgpt" ? { force_web_search: true } : {}),
      }));
      const tasks = await call(`${PATH}/${engine}/llm_scraper/task_post`, body);
      // 꼬리표로 찾는다. 같은 꼬리표가 두 번 오면 어느 것이 맞는지 알 수 없으니 쓰지 않는다.
      const tagged = tasks.filter((task) => typeof task?.data?.tag === "string");
      const byTag = new Map(tagged.filter((task) => tagged.filter((other) => other.data.tag === task.data.tag).length === 1).map((task) => [task.data.tag, task]));
      // 꼬리표가 하나도 없을 때만 순서로 잇는다 — 그것도 개수가 같고, 업체가 돌려준 질문 글이 제 질문과 같고, 그 질문이 이 묶음에 하나뿐일 때만
      // (같은 질문이 둘이면 — 오늘 것과 어제 것을 다시 보내는 것 — 어느 답이 누구 것인지 가릴 수 없다).
      // 답이 일부만 왔거나 무엇이 누구 것인지 알 수 없으면 '모름'이다(남의 거절을 제 실패로 적어 다시 보내지 않게).
      const inOrder = tagged.length === 0 && tasks.length === asks.length;
      const keys = asks.map((ask) => letters(ask.question));
      return asks.map((ask, index) => {
        let task = byTag.get(ask.id) ?? null;
        if (!task && inOrder && keys.filter((key) => key === keys[index]).length === 1) {
          const candidate = tasks[index];
          if (comparable(candidate?.data?.keyword) && !otherQuestion(candidate.data.keyword, ask.question)) task = candidate;
        }
        if (!task) return { id: ask.id, unknown: true };
        // 꼬리표로 찾았어도, 함께 돌아온 질문 글이 제 질문과 다르면 믿지 않는다(꼬리표와 질문이 엇갈린 답). mismatch = 업체 답이 앞뒤가 안 맞음.
        if (otherQuestion(task.data?.keyword, ask.question)) return { id: ask.id, unknown: true, mismatch: true };
        const code = Number(task.status_code);
        const vendorId = typeof task.id === "string" ? task.id.slice(0, 80) : "";
        // 접수됨(만들어짐·넘겨받음·줄 서 있음)이고 번호가 있으면 보낸 것이다.
        if ((code === CREATED || WAITING.has(code)) && vendorId) return { id: ask.id, vendorId, cost: Number.isFinite(Number(task.cost)) ? Number(task.cost) : 0 };
        // 거절로 확정하지 않는 경우: 거절이라면서 값이 매겨져 있다(받은 것일 수 있다) · 글자·숫자만 보면 같은 질문이 이 묶음에 또 있다
        // ('C++ 강의'와 'C# 강의' — 꼬리표가 뒤바뀌어도 질문 글로 가려낼 수 없다).
        const twin = keys.filter((key) => key === keys[index]).length > 1;
        return REFUSED.has(code) && !(Number(task.cost) > 0) && !twin ? { id: ask.id, failed: true } : { id: ask.id, unknown: true };
      });
    },
    /** 접수해 둔 일의 결과를 본다(조회는 값이 들지 않는다). */
    async get(ai, vendorId) {
      const engine = VENDOR_ENGINES[ai];
      if (!engine || !/^[\w-]{8,80}$/u.test(String(vendorId))) throw new VendorError("vendor_bad_request");
      const tasks = await call(`${PATH}/${engine}/llm_scraper/task_get/advanced/${vendorId}`);
      return readTask(tasks[0]);
    },
  });
}
