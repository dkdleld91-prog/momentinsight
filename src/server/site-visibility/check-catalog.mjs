/**
 * 홈페이지 점검 항목과 화면 글의 표 ('검색·AI 노출').
 *
 * - 항목 이름 7가지(CHECK_KEYS)는 화면에 그대로 찍히는 말이다. 순서도 화면 순서다.
 * - 코드 → 글(관리자 t / fix, 광고주 p)은 이 파일 한 곳에만 둔다.
 *   '고칠 것' 글은 승인된 목업 자료의 글자 그대로다(시험이 글자까지 붙잡는다).
 * - '확인 못 함'은 `<항목>_unknown` 코드에 이유(reason)를 붙인다.
 *   DB 에 이유 칸이 따로 없으면 `storedCode()` 가 만든 `sitemap_unknown:slow` 꼴을
 *   code 칸에 넣으면 되고, `describeFinding()` 은 그 꼴도 읽는다.
 * - 쪽 이름(where)은 홈페이지에서 온 글이라 여기서 한 번 더 다듬는다(줄바꿈·꺾쇠 제거, 길이 제한).
 */

export const CHECK_KEYS = Object.freeze([
  "접속",
  "검색 허용",
  "제목",
  "큰 제목",
  "검색용 정보",
  "자주 묻는 질문",
  "사이트맵",
]);

// 항목마다: 화면 이름(key), 코드 앞머리(id), 광고주 화면에서 '확인 중' 옆에 찍는 말(p).
const ITEMS = Object.freeze([
  { id: "access", key: "접속", p: "홈페이지 점검 접속" },
  { id: "index", key: "검색 허용", p: "구글 검색에 나오는 설정" },
  { id: "title", key: "제목", p: "페이지 제목" },
  { id: "h1", key: "큰 제목", p: "페이지 큰 제목" },
  { id: "org", key: "검색용 정보", p: "구글에 알려 줄 상호·주소·전화번호" },
  { id: "faq", key: "자주 묻는 질문", p: "자주 묻는 질문의 검색용 글" },
  { id: "sitemap", key: "사이트맵", p: "구글에 주는 페이지 목록" },
]);

const ITEM_BY_ID = new Map(ITEMS.map((item) => [item.id, item]));
const ITEM_BY_KEY = new Map(ITEMS.map((item) => [item.key, item]));

const countOrMany = (count) => {
  const value = Number(count);
  return Number.isInteger(value) && value > 0 && value < 100000 ? String(value) : "";
};

// '고칠 것' — 명세 3장의 글자 그대로.
const BAD = Object.freeze({
  access_blocked: {
    item: "access",
    t: () => "점검 접속이 막힘",
    fix: "홈페이지 업체에 점검 접속 허용 요청",
    p: () => "홈페이지 업체에 저희 점검 허용 요청",
  },
  noindex: {
    item: "index",
    t: () => "검색에 안 나오게 막혀 있음",
    fix: "검색 차단 표시 지우기",
    p: () => "구글 검색에 나오게 설정 고치기",
  },
  title_missing: {
    item: "title",
    t: () => "제목이 없음",
    fix: "페이지 제목 한 줄 넣기",
    p: (where) => `${where || "페이지"}에 제목 넣기`,
  },
  title_duplicate: {
    item: "title",
    t: (_where, count) => (countOrMany(count) ? `같은 제목이 ${countOrMany(count)}페이지` : "같은 제목이 여러 페이지"),
    fix: "페이지마다 다른 제목 붙이기",
    p: () => "페이지마다 다른 제목 붙이기",
  },
  h1_multiple: {
    item: "h1",
    t: (_where, count) => (countOrMany(count) ? `큰 제목이 ${countOrMany(count)}개` : "큰 제목이 여러 개"),
    fix: "하나만 남기고 본문 글자로 바꾸기",
    p: (where) => `${where || "페이지"} 제목 정리`,
  },
  h1_missing: {
    item: "h1",
    t: () => "큰 제목이 없음",
    fix: "큰 제목 한 줄 넣기",
    p: (where) => `${where || "페이지"}에 큰 제목 넣기`,
  },
  org_missing: {
    item: "org",
    t: () => "검색용 정보 없음",
    fix: "상호·주소·전화번호 넣기",
    p: () => "구글에 알려 줄 상호·주소·전화번호 넣기",
  },
  faq_mismatch: {
    item: "faq",
    t: () => "질문 답이 화면과 다름",
    fix: "검색용 정보를 화면 글과 똑같이 맞추기",
    p: () => "자주 묻는 질문의 검색용 글 맞추기",
  },
  sitemap_missing: {
    item: "sitemap",
    t: () => "사이트맵 없음",
    fix: "사이트맵 만들어 올리기",
    p: () => "구글에 주는 페이지 목록 만들기",
  },
});

// '확인 못 함'의 이유 → 관리자에게 보이는 한 줄.
// 내일이면 달라질 수 있는 것은 '내일 다시 확인', 사람이 봐야 하는 것은 '직접 열어 확인',
// 등록한 주소가 문제일 수 있는 것은 '등록한 주소 확인'으로 끝낸다.
export const UNKNOWN_REASON_TEXT = Object.freeze({
  slow: "홈페이지 응답이 늦음 · 내일 다시 확인",
  server: "홈페이지가 잠깐 안 열림 · 내일 다시 확인",
  connect: "홈페이지에 연결이 안 됨 · 내일 다시 확인",
  blocked: "점검 접속이 막힘 · 내일 다시 확인",
  skipped: "이번에는 읽지 않음 · 내일 다시 확인",
  robots: "홈페이지 설정이 점검을 막음 · 직접 열어 확인",
  large: "페이지가 너무 큼 · 직접 열어 확인",
  unreadable: "내용을 읽지 못함 · 직접 열어 확인",
  script: "화면 글을 거의 읽지 못함 · 직접 열어 확인",
  broken: "검색용 정보가 깨져 있음 · 직접 열어 확인",
  hidden: "큰 제목이 숨겨져 있을 수 있음 · 직접 열어 확인",
  repeat: "같은 큰 제목이 여러 번 들어 있음 · 직접 열어 확인",
  manual: "자동으로 판단하지 못함 · 직접 열어 확인",
  moved: "다른 주소로 넘어감 · 등록한 주소 확인",
  not_found: "페이지가 없다고 나옴 · 등록한 주소 확인",
  not_allowed: "점검할 수 없는 주소 · 등록한 주소 확인",
});

export const UNKNOWN_REASONS = Object.freeze(Object.keys(UNKNOWN_REASON_TEXT));

const UNKNOWN_FIX_DEFAULT = "확인하지 못함 · 내일 다시 확인";

export const BAD_CODES = Object.freeze(Object.keys(BAD));

/** 화면 이름 → '정상' 코드 (`접속` → `access_ok`). 모르는 이름이면 "". */
export function okCode(key) {
  const item = ITEM_BY_KEY.get(key);
  return item ? `${item.id}_ok` : "";
}

/** 화면 이름 → '확인 못 함' 코드 (`사이트맵` → `sitemap_unknown`). 모르는 이름이면 "". */
export function unknownCode(key) {
  const item = ITEM_BY_KEY.get(key);
  return item ? `${item.id}_unknown` : "";
}

/** `sitemap_unknown:slow` → { code:'sitemap_unknown', reason:'slow' }. 이유가 없으면 reason 은 "". */
export function splitCode(stored) {
  const text = String(stored ?? "").trim();
  const at = text.indexOf(":");
  if (at < 0) return { code: text, reason: "" };
  return { code: text.slice(0, at), reason: text.slice(at + 1) };
}

/** 점검 결과 한 줄 → code 칸 하나에 넣을 값. '확인 못 함'일 때만 이유를 붙인다. */
export function storedCode(finding) {
  const { code, reason: packed } = splitCode(finding?.code);
  const reason = String(finding?.reason || packed || "");
  if (code.endsWith("_unknown") && UNKNOWN_REASONS.includes(reason)) return `${code}:${reason}`;
  return code;
}

/** 코드 → 화면 이름. 모르는 코드면 "". */
export function keyOfCode(stored) {
  const { code } = splitCode(stored);
  if (BAD[code]) return ITEM_BY_ID.get(BAD[code].item).key;
  const match = /^([a-z0-9]+)_(ok|unknown)$/.exec(code);
  return (match && ITEM_BY_ID.get(match[1])?.key) || "";
}

/** 코드 → 'bad' | 'unknown' | 'ok'. 모르는 코드면 "". */
export function statusOfCode(stored) {
  const { code } = splitCode(stored);
  if (BAD[code]) return "bad";
  const match = /^([a-z0-9]+)_(ok|unknown)$/.exec(code);
  return match && ITEM_BY_ID.has(match[1]) ? match[2] : "";
}

/** 쪽 이름을 화면에 찍기 좋게 다듬는다(홈페이지에서 온 글이다). */
export function cleanWhere(value) {
  const text = String(value ?? "")
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202f\ufeff<>]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const letters = Array.from(text);
  return letters.length > 40 ? `${letters.slice(0, 39).join("")}…` : text;
}

/**
 * 점검 결과 한 줄 → 화면 글.
 * @param {{ code: string, where?: string, count?: number|null, reason?: string, key?: string }} finding
 * @returns {{ k: string, t: string, fix: string, p: string } | null}
 *   - 고칠 것: 명세의 글.
 *   - 확인 못 함: t = `<항목> 확인 못 함`, fix = 이유 한 줄, p = 광고주 화면의 항목 말.
 *   - 정상: t·fix·p 는 빈 글.
 *   - 모르는 코드: key 가 아는 항목이면 그 항목의 '확인 못 함' 글, 아니면 null.
 */
export function describeFinding(finding) {
  const { code, reason: packed } = splitCode(finding?.code);
  const where = cleanWhere(finding?.where);
  const bad = BAD[code];
  if (bad) {
    return {
      k: ITEM_BY_ID.get(bad.item).key,
      t: bad.t(where, finding?.count),
      fix: bad.fix,
      p: bad.p(where, finding?.count),
    };
  }
  const match = /^([a-z0-9]+)_(ok|unknown)$/.exec(code);
  const item = (match && ITEM_BY_ID.get(match[1])) || null;
  if (item && match[2] === "ok") return { k: item.key, t: "", fix: "", p: "" };
  const fallback = item || ITEM_BY_KEY.get(finding?.key) || null;
  if (!fallback) return null;
  const reason = String(finding?.reason || packed || "");
  return {
    k: fallback.key,
    t: `${fallback.key} 확인 못 함`,
    fix: UNKNOWN_REASON_TEXT[reason] || UNKNOWN_FIX_DEFAULT,
    p: fallback.p,
  };
}
