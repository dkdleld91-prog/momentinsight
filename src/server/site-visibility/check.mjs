/**
 * 홈페이지 점검 ('검색·AI 노출').
 *
 * 광고주 홈페이지를 하루 한 번 읽어 7가지(CHECK_KEYS)를 본다. 통과 기준이 '틀린 경고 0'이라
 * 원칙은 하나다: **확실할 때만 '고칠 것'(bad), 실제로 확인했을 때만 '정상'(ok),
 * 나머지는 전부 '확인 못 함'(unknown)**.
 *
 * 읽는 순서 (요청 사이마다 intervalMs(기본 3초)를 쉰다. 요청은 이동까지 모두 합쳐 maxPages + 6 번을 넘지 않는다.
 *            보통은 maxPages + 2 번이다. 첫 화면이 www 같은 다른 호스트로 넘어가면 이동 1번과 그 호스트의
 *            robots.txt 1번이, 사이트맵을 못 찾으면 다른 자리 두 곳을 묻는 2번이 더 든다)
 *   1) /robots.txt — 우리 이름(MomentInsightSiteCheck)의 규칙, 없으면 `*` 규칙을 지킨다.
 *      막힌 쪽은 읽지 않는다. robots.txt 를 읽지 못하면(5xx·시간 초과·429) 그날은 아무것도 읽지 않는다.
 *   2) 첫 화면 — 같은 홈페이지의 다른 호스트(www 유무 등)로 넘어가면 그 호스트의 robots.txt 를
 *      한 번 더 읽고, 그 뒤로는 그 규칙을 따른다. 다른 하위 호스트의 쪽은 읽지 않는다.
 *   3) 사이트맵 — robots.txt 의 Sitemap 줄, 없거나 404 면 /sitemap.xml. 그것도 404 면 흔한 다른 자리
 *      (/sitemap_index.xml, /sitemap-index.xml)를 한 번씩만 더 묻는다. 색인 파일이면 한 단계만.
 *   4) 첫 화면의 링크와 사이트맵에서 고른 쪽 — 첫 화면까지 합쳐 maxPages 쪽.
 *
 * 어느 쪽을 보고 판정하나
 * - 접속·큰 제목·검색용 정보: 첫 화면만. 첫 화면을 읽었으면 판정한다.
 * - 검색 허용: robots.txt 의 구글봇 규칙을 첫 화면 주소에 맞춰 본 것 + 첫 화면의 차단 표시.
 * - 제목·자주 묻는 질문: 읽은 쪽 모두. 읽으려던 쪽(첫 화면 빼고 maxPages - 1 쪽까지) 가운데 하나라도
 *   읽지 못했으면(시간 초과·오류·시간 예산·요청 수 상한) 읽은 쪽에 문제가 없어도 '정상'이라고 하지 않는다.
 *   읽은 쪽에서 문제가 나왔으면 그대로 '고칠 것'이다. 없는 쪽(404·410)·로그인 쪽(401)·그림이나 파일·
 *   다른 홈페이지로 넘어가는 쪽·robots.txt 가 막은 쪽은 볼 화면이 없는 것이라 '읽지 못함'으로 세지 않는다.
 * - 사이트맵: robots.txt 와 사이트맵 자리들.
 *
 * 한계 (이 점검이 보지 못하는 것)
 * - 휴대폰 화면 깨짐·글자 크기·속도: 실제 브라우저가 있어야 해서 보지 않는다.
 * - 자바스크립트로만 그리는 사이트: 서버가 준 HTML 만 읽는다. 본문 글이 거의 없으면
 *   제목·큰 제목·검색용 정보·자주 묻는 질문을 '확인 못 함'으로 둔다. 본문은 있는데
 *   일부만 나중에 그리는 경우(태그 관리자로 넣는 검색용 정보, 나중에 불러오는 질문 목록)는
 *   구분하지 못한다.
 * - 로그인 뒤 화면·장바구니·회원 화면: 읽지 않는다(고르는 단계에서 뺀다).
 * - 꾸밈 파일(CSS)로 숨긴 것: 꾸밈 파일을 읽지 않으므로 화면 크기에 따라 숨는 큰 제목은
 *   알지 못한다. 태그에 직접 적힌 숨김과 널리 쓰는 숨김 이름만 알아본다.
 * - 큰 제목: 머리 영역(`<header>`·`<nav>`·로고 링크·그림만 든 h1)의 h1 이 섞여 2개 이상이면
 *   단정하지 않는다. 본문에 서로 다른 h1 이 2개 이상일 때만 '고칠 것'이다.
 * - 검색용 정보: 태그 관리자(GTM)나 검색용 정보를 만들어 넣는 스크립트가 보이면, 서버가 준 HTML 에
 *   없어도 '없음'이라고 하지 않는다. 바깥 스크립트 파일이 넣는 경우는 알아채지 못한다.
 * - 막힌 화면: 널리 알려진 확인 화면만 '막힘'으로 단정한다. 그 밖에 글이 적고 '차단·점검 중'
 *   같은 말이 있는 화면은 본래 화면이 아닐 수 있어 판정하지 않는다(확인 못 함).
 * - 사이트맵: robots.txt 에 적힌 것과 /sitemap.xml·/sitemap_index.xml·/sitemap-index.xml 만 찾는다.
 *   그 밖의 이름으로 만들어 서치콘솔에만 낸 사이트맵은 찾지 못한다.
 * - 자주 묻는 질문: 검색용 글의 질문이 화면에 하나도 없을 때만 '다름'이라고 한다. 질문 목록을
 *   나중에 불러오는 화면이면 실제로는 맞는데도 '다름'으로 보일 수 있다.
 * - 읽는 쪽 수가 적다(기본 10). '같은 제목'은 읽은 쪽 안에서만 센다. 메뉴나 사이트맵이 바뀌어
 *   어제 읽은 쪽이 오늘 읽을 쪽에서 빠지면, 그 쪽에 있던 문제는 오늘 보이지 않는다.
 * - 한 쪽 1MB, 한 번 8초를 넘으면 읽지 않는다.
 *
 * 바깥 요청 규칙은 전부 safe-fetch.mjs 가 지킨다(https·등록 도메인·사설 주소 차단 등).
 */

import { CHECK_KEYS, okCode, unknownCode } from "./check-catalog.mjs";
import { createSafeFetcher, hostInDomain, normalizeHostName, registeredBase } from "./safe-fetch.mjs";

const HOME_NAME = "첫 화면";
const OUR_AGENT = "momentinsightsitecheck";
const THIN_TEXT = 50; // 본문 글(공백 제외)이 이보다 적으면 '화면 글을 거의 읽지 못함'
const FAQ_BODY_MIN = 200; // 질문이 화면에 없다고 말하려면 본문 글이 이만큼은 있어야 한다
const MAX_CRAWL_DELAY_MS = 30000;

/* ───────────── 글 다듬기 ───────────── */

const LATIN1_NAMES =
  "nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml".split(
    " ",
  );
const ENTITIES = new Map(LATIN1_NAMES.map((name, index) => [name, String.fromCodePoint(160 + index)]));
for (const [name, code] of [
  ["amp", 38], ["lt", 60], ["gt", 62], ["quot", 34], ["apos", 39], ["hellip", 0x2026], ["ndash", 0x2013],
  ["mdash", 0x2014], ["lsquo", 0x2018], ["rsquo", 0x2019], ["ldquo", 0x201c], ["rdquo", 0x201d], ["bull", 0x2022],
  ["trade", 0x2122], ["euro", 0x20ac], ["larr", 0x2190], ["uarr", 0x2191], ["rarr", 0x2192], ["darr", 0x2193],
  ["ensp", 0x2002], ["emsp", 0x2003], ["thinsp", 0x2009], ["zwnj", 0x200c], ["zwj", 0x200d], ["lrm", 0x200e],
  ["rlm", 0x200f], ["prime", 0x2032], ["lsaquo", 0x2039], ["rsaquo", 0x203a], ["minus", 0x2212], ["sdot", 0x22c5],
]) {
  ENTITIES.set(name, String.fromCodePoint(code));
}

export function decodeEntities(text) {
  return String(text ?? "").replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z][a-z0-9]{1,30});/gi, (all, body) => {
    if (body[0] === "#") {
      const hex = body[1] === "x" || body[1] === "X";
      const code = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return " ";
      return String.fromCodePoint(code);
    }
    return ENTITIES.get(body) ?? ENTITIES.get(body.toLowerCase()) ?? all;
  });
}

const collapse = (text) => String(text ?? "").replace(/\s+/g, " ").trim();
const stripTags = (text) => String(text ?? "").replace(/<[^>]*>/g, " ");
// 글자와 숫자만 남긴다(띄어쓰기·문장 부호·따옴표 모양 차이는 '다른 글'로 보지 않는다).
const compact = (text) => String(text ?? "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

function cleanName(value, limit = 20) {
  const text = collapse(String(value ?? "").replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202f\ufeff<>]+/g, " "));
  if (!/[\p{L}\p{N}]/u.test(text)) return "";
  const letters = Array.from(text);
  return letters.length > limit ? `${letters.slice(0, limit - 1).join("")}…` : text;
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/* ───────────── HTML 읽기 (작은 직접 파서) ───────────── */

// 안의 글을 화면 글로 치지 않는 태그. 닫는 태그까지 통째로 건너뛴다.
const RAW_ELEMENTS = new Set([
  "script", "style", "textarea", "title", "xmp", "iframe", "noembed", "noframes", "noscript", "template", "svg",
  "math", "select",
]);
const NESTING_RAW = new Set(["template", "svg", "math"]);
const VOID_ELEMENTS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr",
]);
// 언제나 보이지 않는 것이 분명한 이름
const HIDDEN_SURE = new Set([
  "blind", "sr-only", "visually-hidden", "visuallyhidden", "screen-reader-text", "screen_out", "displaynone",
  "a11y-hidden",
]);
// 어느 크기에서나 숨기는 이름. 자리를 없애는 것(display)과 자리는 두고 가리는 것(visibility)은 서로 다른 값이라
// 따로 읽는다: `md:block` 은 `hidden` 은 풀어도 `invisible` 은 풀지 못한다.
const BARE_DISPLAY_HIDE = /^(?:is-|u-|js-)?(?:hidden|hide|d-none)$/;
const BARE_INVISIBLE = /^(?:is-|u-|js-)?invisible$/;
// 기기 이름이 들어 있지만 숨김과 상관없는 틀 이름(아임웹이 모든 구역에 붙이는 `pc_section` 등. 실제 화면에서 확인).
const FRAME_NAME = /^(?:pc|mobile)_section(?:_first)?$/;
// 태그에 직접 적은 꾸밈(style)에서 읽는 값. overflow:hidden·opacity·transform·animation·backface-visibility 같은
// 연출용 꾸밈은 숨김이 아니다. 확실히 아는 값만 '보임'으로 읽고, 모르는 값(var(…) 등)은 모름으로 둔다.
const STYLE_WORTH_READING = /display|visibility|\\/i;
const STYLE_DISPLAY_SHOWN =
  /^(?:block|inline|inline-block|flex|inline-flex|grid|inline-grid|flow-root|contents|list-item|table|inline-table|table-(?:row|cell|caption|column|row-group|header-group|footer-group|column-group)|ruby|-webkit-(?:box|inline-box|flex|inline-flex)|initial|unset|inherit|(?:block|inline)\s+(?:flow|flow-root|flex|grid|table))$/;
const STYLE_DISPLAY_IGNORED = /^-(?:ms|moz)-[a-z-]+$/; // 구글이 쓰는 브라우저는 이 값을 버린다 → 앞의 선언이 그대로 남는다
// 조건 없이 적은 부트스트랩의 보임. `!important` 라서 태그에 적은 `display:none` 도 이긴다.
const BOOTSTRAP_SHOW = /^d-(?:block|inline|inline-block|flex|inline-flex|grid|inline-grid|table|table-row|table-cell)$/;
// `sr-only` 를 푸는 이름(md:not-sr-only). 어느 크기에서 풀리는지는 읽지 않는다.
const UNDO_SR_ONLY = /(?:^|:)!?not-sr-only!?$/;

/*
 * 화면 크기별 보임. 화면 너비를 아래 경계로 나눈 칸마다 true(보임) · false(숨김) · null(모름)을 든다.
 * 경계는 널리 쓰는 꾸밈 틀의 기준 너비를 모두 모은 것이다. 값을 하나로 뭉개지 않아야
 * 'PC용 하나·휴대폰용 하나' 같은 짝과 '어느 크기에서도 안 보이는 제목'을 가릴 수 있다.
 */
const BAND_EDGES = [0, 576, 640, 768, 992, 1024, 1200, 1280, 1400, 1536]; // 칸 b = [EDGES[b], EDGES[b+1])
const BAND_COUNT = BAND_EDGES.length;
const ALL_HIDDEN = Object.freeze(new Array(BAND_COUNT).fill(false));
const TAILWIND_FROM = { sm: 640, md: 768, lg: 1024, xl: 1280, "2xl": 1536 }; // md:hidden · max-md:block
const BOOTSTRAP_FROM = { sm: 576, md: 768, lg: 992, xl: 1200, xxl: 1400 }; // d-md-none · d-lg-block
const BOOTSTRAP3_RANGE = { xs: [0, 768], sm: [768, 992], md: [992, 1200], lg: [1200, Infinity] }; // hidden-xs · visible-lg
// 이름으로만 읽는 기기 구분(mobile_hide · pc-only). 그 사이(768~1023)는 어느 쪽인지 모른다.
const DEVICE_RANGE = { mobile: [0, 768], pc: [1024, Infinity] };
const DEVICE_GAP = [768, 1024];
const DEVICE_WORD = { pc: "pc", desktop: "pc", mo: "mobile", mob: "mobile", mobile: "mobile" };
const DISPLAY_SHOW = new Set([
  "block", "flex", "grid", "inline", "inline-block", "inline-flex", "inline-grid", "table", "contents", "list-item",
  "flow-root",
]);
const SIZE_WORD = "(xs|sm|md|lg|xl|xxl|2xl|pc|mo|mob|mobile|tablet|desktop|web)";
const CLAIM_VERB_FIRST = new RegExp(`^(hidden|hide|visible|show|only|display)[-_]${SIZE_WORD}(?:[-_][a-z-]+)?$`); // only_mobile
const CLAIM_SIZE_FIRST = new RegExp(`^${SIZE_WORD}[-_](hidden|hide|only|none|show|view|visible)$`); // pc-only · mobile_hide
// 기기 이름이 든 그 밖의 이름(mobile-header · logo_pc). 기기별로 갈리는 것일 수 있지만 어떻게 갈리는지는 모른다.
const DEVICE_NAME =
  /^(?:pc|mo|mob|mobile|tablet|desktop)(?:[-_][a-z0-9_-]+)?$|^[a-z0-9_-]+[-_](?:pc|mo|mob|mobile|tablet|desktop)$/;
const MAX_SIZE_RULES = 16;

const and3 = (a, b) => (a === false || b === false ? false : a === null || b === null ? null : true);
const inRange = (band, range) => BAND_EDGES[band] >= range[0] && BAND_EDGES[band] < range[1];
// 두 보임을 겹친다(둘 다 보여야 보인다). null 은 '조건 없음(모든 크기에서 보임)'.
const mergeBands = (outer, own) => (!own ? outer : !outer ? own : outer.map((value, band) => and3(value, own[band])));

// 가림(visibility)은 위쪽 태그의 값을 물려받고, 자기 태그에 적은 값이 그 칸을 덮는다.
// 칸 값: true · false · null(모름) · undefined(물려받음) · 아래 둘(못 읽는 조건이 걸려 있다).
const MAYBE_HIDE = "가릴 수 있음";
const MAYBE_SHOW = "풀 수 있음";
const ALL_SHOWN = Object.freeze(new Array(BAND_COUNT).fill(true)); // 조건 없이 적은 `visible`
const ALL_UNSURE = Object.freeze(new Array(BAND_COUNT).fill(null));
// 한 태그까지의 보임: display(겹침) · visibility(물려받음)
const FREE = Object.freeze({ display: null, visibility: null });
const GONE = Object.freeze({ display: ALL_HIDDEN, visibility: null });
const UNSURE = Object.freeze({ display: ALL_UNSURE, visibility: null });
// 태그에 직접 적은 값: { value: true 보임 · false 숨김 · null 모름 (visibility 는 undefined = 물려받음), important }
const UNREAD = Object.freeze({ value: null, important: true }); // 무엇이 이기는지 읽지 못했다 → 모든 칸 모름
const WEAK_HIDE = Object.freeze({ value: false, important: false, weak: true }); // `hidden` 속성

function nest(outer, own) {
  if (!own) return outer;
  let visibility = outer.visibility;
  if (own.visibility === ALL_SHOWN) {
    if (outer.visibility) visibility = ALL_SHOWN; // 위쪽에서 가린 것을 이 태그가 다시 보이게 한다
  } else if (own.visibility) {
    visibility = own.visibility.map((value, band) => {
      const above = outer.visibility ? outer.visibility[band] : true;
      if (value === undefined) return above;
      if (value === MAYBE_HIDE) return and3(above, null);
      if (value === MAYBE_SHOW) return above === true ? true : null;
      return value;
    });
  }
  return { display: mergeBands(outer.display, own.display), visibility };
}

const MAX_DEPTH = 512;

// 태그 관리자(GTM). 여기서 검색용 정보를 나중에 넣는 홈페이지가 있어, 이 표시가 있으면
// 서버가 준 HTML 에 검색용 정보가 없어도 '없음'이라고 단정하지 않는다. (분석 도구 gtag/js 는 해당 없음)
const TAG_MANAGER = /googletagmanager\.com\/(?:gtm\.js|ns\.html)|\bGTM-[A-Z0-9]{4,}\b/;

// 홈페이지 머리 영역(로고·메뉴)으로 보이는 태그. 제작 도구가 로고에 h1 을 주는 경우가 흔하다는 것은
// **추정**이다(아임웹·카페24 의 실제 마크업은 확인하지 못했다). 그래서 이런 자리의 h1 이 섞여
// 2개 이상이면 '고칠 것'이라고 단정하지 않고 사람이 보게 한다.
const CHROME_NAME = /^(?:logo|gnb|header|navbar|topbar)(?:[-_][a-z0-9_-]*)?$|^[a-z0-9_-]*[-_](?:logo|gnb|header)$/;
function isChromeTag(name, attrs) {
  if (name === "header" || name === "nav") return true;
  const role = String(attrs.role || "").trim().toLowerCase();
  if (role === "banner" || role === "navigation") return true;
  const names = `${attrs.id || ""} ${attrs.class || ""}`.trim().toLowerCase();
  return Boolean(names) && names.split(/\s+/).some((token) => CHROME_NAME.test(token));
}

// 첫 화면으로 가는 링크인가(`/`, `./`, `https://…/`, `/index.html`). `#` 만 있는 것은 아니다.
function isHomeHref(href) {
  const path = String(href ?? "").trim().replace(/[?#].*$/, "");
  return path !== "" && /^(?:(?:https?:)?\/\/[^/]+)?\.?\/?(?:index\.(?:html?|php))?$/i.test(path);
}

const isSpace = (code) => code === 32 || code === 9 || code === 10 || code === 12 || code === 13;
const isLetter = (code) => (code >= 65 && code <= 90) || (code >= 97 && code <= 122);

function readTag(html, start) {
  const length = html.length;
  let at = start + 1;
  while (at < length) {
    const code = html.charCodeAt(at);
    if (isSpace(code) || code === 47 || code === 62) break;
    at += 1;
  }
  const name = html.slice(start + 1, at).toLowerCase();
  const attrs = Object.create(null);
  let selfClosing = false;
  for (;;) {
    selfClosing = false;
    while (at < length) {
      const code = html.charCodeAt(at);
      if (code === 47) selfClosing = true;
      else if (!isSpace(code)) break;
      at += 1;
    }
    if (at >= length) return { name, attrs, selfClosing: false, end: length };
    if (html.charCodeAt(at) === 62) {
      at += 1;
      break;
    }
    let stop = at + 1;
    while (stop < length) {
      const code = html.charCodeAt(stop);
      if (isSpace(code) || code === 47 || code === 62 || code === 61) break;
      stop += 1;
    }
    const attrName = html.slice(at, stop).toLowerCase();
    at = stop;
    while (at < length && isSpace(html.charCodeAt(at))) at += 1;
    let value = "";
    if (at < length && html.charCodeAt(at) === 61) {
      at += 1;
      while (at < length && isSpace(html.charCodeAt(at))) at += 1;
      const quote = html.charCodeAt(at);
      if (quote === 34 || quote === 39) {
        const close = html.indexOf(html[at], at + 1);
        if (close < 0) {
          value = html.slice(at + 1);
          at = length;
        } else {
          value = html.slice(at + 1, close);
          at = close + 1;
        }
      } else {
        let end = at;
        while (end < length) {
          const code = html.charCodeAt(end);
          if (isSpace(code) || code === 62) break;
          end += 1;
        }
        value = html.slice(at, end);
        at = end;
      }
    }
    if (!(attrName in attrs)) attrs[attrName] = value;
  }
  return { name, attrs, selfClosing, end: at };
}

// `</name` 의 자리. 겹칠 수 있는 태그(template·svg·math)는 짝을 맞춘다. 없으면 -1.
function findRawClose(html, name, from) {
  if (!NESTING_RAW.has(name)) {
    const pattern = new RegExp(`</${name}(?=[\\s/>]|$)`, "gi");
    pattern.lastIndex = from;
    const found = pattern.exec(html);
    return found ? found.index : -1;
  }
  const pattern = new RegExp(`<(/?)${name}(?=[\\s/>]|$)`, "gi");
  pattern.lastIndex = from;
  let depth = 1;
  for (let found = pattern.exec(html); found; found = pattern.exec(html)) {
    if (found[1]) {
      depth -= 1;
      if (depth === 0) return found.index;
    } else {
      depth += 1;
    }
  }
  return -1;
}

// 접두어들이 가리키는 화면 너비 [부터, 미만]. 확실히 읽는 것은 `md:` · `max-lg:` 와 그 둘의 짝(`md:max-lg:`)뿐이다.
// 그 밖(dark: · hover: · min-[900px]: · 같은 쪽 접두어 둘)은 null → 어디에 걸리는지 모른다.
function screenRange(variants) {
  let min = 0;
  let max = Infinity;
  let mins = 0;
  let maxes = 0;
  for (const variant of variants) {
    if (Object.hasOwn(TAILWIND_FROM, variant)) {
      min = TAILWIND_FROM[variant];
      mins += 1;
    } else if (variant.startsWith("max-") && Object.hasOwn(TAILWIND_FROM, variant.slice(4))) {
      max = TAILWIND_FROM[variant.slice(4)];
      maxes += 1;
    } else {
      return null;
    }
  }
  return mins <= 1 && maxes <= 1 ? [min, max] : null;
}

// 한 묶음의 규칙이 이 칸에 주는 값. 걸리는 규칙이 없으면 base(그것도 없으면 undefined).
function layerAt(layer, band) {
  const start = BAND_EDGES[band];
  let fromMin = -1;
  let belowMax = Infinity;
  for (const rule of layer.rules) {
    if (start < rule.min || start >= rule.max) continue;
    if (rule.max === Infinity) fromMin = Math.max(fromMin, rule.min);
    else if (rule.min === 0) belowMax = Math.min(belowMax, rule.max);
  }
  let shown = false;
  let hidden = false;
  for (const rule of layer.rules) {
    if (start < rule.min || start >= rule.max) continue;
    // '부터' 끼리는 넓은 기준이, '미만' 끼리는 좁은 기준이 이긴다
    if (rule.max === Infinity ? rule.min !== fromMin : rule.min === 0 && rule.max !== belowMax) continue;
    if (rule.shown) shown = true;
    else hidden = true;
  }
  if (shown && hidden) return null; // 걸리는 규칙끼리 엇갈린다 → 어느 쪽이 이기는지 단정하지 않는다
  if (shown || hidden) return shown;
  return layer.base;
}

const newTrack = (inline) => ({
  normal: { base: undefined, rules: [] },
  strong: { base: undefined, rules: [] }, // `!` 가 붙은 것. 안 붙은 것을 언제나 이긴다
  inline, // 태그에 직접 적은 값(없으면 undefined)
  mayHide: false, // 못 읽는 조건으로 숨길 수 있다
  mayShow: false, // 못 읽는 조건으로 되살릴 수 있다
  bareShow: false, // 조건 없이 적은 보임(flex · block)이 있다
  touched: false,
});
// 이 칸의 값. 센 순서: 태그에 적은 `!important` → 이름의 `!` → (태그에 적은 값 · 이름으로 준 값).
// 마지막 둘은 꾸밈 틀마다 다르다(부트스트랩의 이름은 `!important` 라 태그에 적은 값을 이긴다) → 서로 다르면 모름.
const trackAt = (track, band) => {
  const inline = track.inline;
  if (inline && inline.important) return inline.value;
  const strong = layerAt(track.strong, band);
  if (strong !== undefined) return strong;
  const normal = layerAt(track.normal, band);
  if (!inline || normal === inline.value) return normal;
  return normal === undefined ? inline.value : null;
};

// 이름들과 태그에 직접 적은 값에서 화면 크기별 보임을 읽는다 → { display, visibility }. 보임과 상관있는 것이 없으면 null.
// 숨김이 '확실'한 것은 가리는 규칙과 되살리는 규칙을 모두 읽었을 때뿐이다. 숨겨 놓고 우리가 못 읽는 조건으로
// 되살릴 수 있는 이름이 붙어 있으면 그 칸은 숨김이 아니라 모름이다.
function sizeBands(tokens, inlineDisplay, inlineVisibility) {
  const display = newTrack(inlineDisplay);
  const visibility = newTrack(inlineVisibility);
  const onlyIn = []; // 이 범위들에서만 보인다
  const patches = []; // { range, value, outside }: 이름으로 읽은 것. outside 면 범위 밖에 건다
  const lifts = []; // 이 범위에서는 숨김이 기본이어도 되살릴 수 있다
  let count = 0;
  const full = () => count >= MAX_SIZE_RULES;
  const unsure = (track, hide, show) => {
    if (hide) track.mayHide = true;
    if (show) track.mayShow = true;
    track.touched = true;
  };
  for (const token of tokens) {
    if (FRAME_NAME.test(token)) continue;
    // 값을 직접 적은 이름(`[display:none]` · `md:[display:block]`): 어느 쪽인지 읽지 않는다
    if (token.includes("[display:")) {
      unsure(display, true, true);
      continue;
    }
    if (token.includes("[visibility:")) {
      unsure(visibility, true, true);
      continue;
    }
    let found = /^((?:[^\s:]+:)*)(!?)([a-z0-9-]+)(!?)$/.exec(token); // md:hidden · max-lg:block · md:!block · hidden!
    if (found && found[1]) {
      const name = found[3];
      const track = name === "hidden" || DISPLAY_SHOW.has(name) ? display : name === "invisible" || name === "visible" ? visibility : null;
      if (!track) continue;
      const shown = name !== "hidden" && name !== "invisible";
      const variants = found[1].slice(0, -1).split(":");
      if (variants.includes("print")) continue; // 화면과 상관없다
      const range = screenRange(variants);
      if (!range || full()) {
        unsure(track, !shown, shown);
      } else {
        track.touched = true;
        if (range[0] < range[1]) {
          (found[2] || found[4] ? track.strong : track.normal).rules.push({ min: range[0], max: range[1], shown });
          count += 1;
        }
      }
      continue;
    }
    if (found) {
      const name = found[3];
      const layer = found[2] || found[4] ? "strong" : "normal";
      if (BARE_DISPLAY_HIDE.test(name)) {
        display[layer].base = false;
        display.touched = true;
        continue;
      }
      if (BARE_INVISIBLE.test(name)) {
        visibility[layer].base = false;
        visibility.touched = true;
        continue;
      }
      // 조건 없이 적은 보임은 크기 조건이 아니다. 같은 태그의 숨김보다 약하다(`!` 가 붙었을 때만 이긴다).
      if (name === "visible") {
        if (visibility[layer].base === undefined) visibility[layer].base = true;
        continue;
      }
      if (DISPLAY_SHOW.has(name)) {
        if (layer !== "strong") display.bareShow = true;
        else if (display.strong.base === undefined) display.strong.base = true;
        continue;
      }
      if (BOOTSTRAP_SHOW.test(name)) {
        display.bareShow = true;
        if (display.normal.base === undefined) display.normal.base = true;
        continue;
      }
    }
    if (token === "visible-print" || token.startsWith("visible-print-")) {
      display.normal.base = false; // 인쇄할 때만 보인다 → 화면에서는 언제나 숨김
      display.touched = true;
      continue;
    }
    found = /^d-(sm|md|lg|xl|xxl)-([a-z-]+)$/.exec(token); // d-md-none · d-lg-block
    if (found) {
      const shown = found[2] !== "none";
      if (full()) {
        unsure(display, !shown, shown);
      } else {
        display.touched = true;
        display.normal.rules.push({ min: BOOTSTRAP_FROM[found[1]], max: Infinity, shown });
        count += 1;
      }
      continue;
    }
    found = /^(hidden|visible)-(xs|sm|md|lg)(?:-(?:block|inline|inline-block))?$/.exec(token); // hidden-xs · visible-lg-block
    if (found) {
      const range = BOOTSTRAP3_RANGE[found[2]];
      if (full()) {
        unsure(display, true, found[1] === "visible");
      } else if (found[1] === "hidden") {
        patches.push({ range, value: false, outside: false });
      } else {
        onlyIn.push(range);
        lifts.push(range);
      }
      display.touched = true;
      count += 1;
      continue;
    }
    let verb = "";
    let size = "";
    if ((found = CLAIM_VERB_FIRST.exec(token))) [, verb, size] = found;
    else if ((found = CLAIM_SIZE_FIRST.exec(token))) [, size, verb] = found;
    if (found) {
      const hides = verb === "hidden" || verb === "hide" || verb === "none";
      const device = DEVICE_WORD[size];
      if (!device || full()) {
        unsure(display, true, !hides); // hide-md · tablet-only · web_view: 어느 틀의 어느 너비인지 모른다
        continue;
      }
      display.touched = true;
      count += 1;
      patches.push({ range: DEVICE_GAP, value: null, outside: false });
      if (hides) {
        patches.push({ range: DEVICE_RANGE[device], value: false, outside: false });
        continue;
      }
      lifts.push(DEVICE_RANGE[device], DEVICE_GAP);
      if (verb === "only") {
        patches.push({ range: DEVICE_RANGE[device === "pc" ? "mobile" : "pc"], value: false, outside: false });
      } else {
        patches.push({ range: DEVICE_RANGE[device], value: null, outside: true }); // 그 기기에서 보인다는 것만 안다
      }
      continue;
    }
    // 기기 이름이 든 그 밖의 이름(mobile-header · logo_pc): 기기별로 숨길 수 있다. '보인다'는 말이 없으므로
    // 같은 태그의 숨김을 되살린다고는 보지 않는다(눌러야 열리는 `mobile-menu hidden` 같은 상자를 숨김으로 둔다).
    if (DEVICE_NAME.test(token)) unsure(display, true, false);
  }
  // `hidden` 속성은 `flex` 같은 이름에 질 수도 있다(꾸밈 틀과 판에 따라 다르다)
  if (display.inline && display.inline.weak && display.bareShow) display.inline = UNREAD;
  let shownBands = null;
  if (display.inline && display.inline.important) {
    shownBands = display.inline.value === false ? ALL_HIDDEN : display.inline.value === null ? ALL_UNSURE : null;
  } else {
    if (display.inline) {
      if (display.inline.value !== true) display.touched = true; // 숨김이거나 모름
      else if (display.touched) display.mayShow = true; // 이름으로 숨긴 것을 태그에 적은 보임이 되살릴 수 있다
    }
    if (display.touched) {
      shownBands = new Array(BAND_COUNT);
      for (let band = 0; band < BAND_COUNT; band += 1) {
        let value = trackAt(display, band);
        if (value === undefined) value = true;
        if (value === false && lifts.some((range) => inRange(band, range))) value = null;
        if (onlyIn.length && !onlyIn.some((range) => inRange(band, range))) value = false;
        for (const patch of patches) {
          if (inRange(band, patch.range) !== patch.outside) value = and3(value, patch.value);
        }
        if (display.mayHide && value === true) value = null;
        if (display.mayShow && value === false) value = null;
        shownBands[band] = value;
      }
    }
  }
  let visibleBands = null;
  if (visibility.inline && visibility.inline.important) {
    const value = visibility.inline.value;
    visibleBands = value === false ? ALL_HIDDEN : value === true ? ALL_SHOWN : value === null ? ALL_UNSURE : null;
  } else {
    if (visibility.inline && (visibility.inline.value === false || visibility.inline.value === null)) visibility.touched = true;
    if (visibility.touched) {
      visibleBands = new Array(BAND_COUNT);
      for (let band = 0; band < BAND_COUNT; band += 1) {
        let value = trackAt(visibility, band);
        if (visibility.mayHide && visibility.mayShow) {
          value = null;
        } else if (visibility.mayHide) {
          if (value === true) value = null;
          else if (value === undefined) value = MAYBE_HIDE;
        } else if (visibility.mayShow) {
          if (value === false) value = null;
          else if (value === undefined) value = MAYBE_SHOW;
        }
        visibleBands[band] = value;
      }
    } else {
      const value = trackAt(visibility, 0); // 크기 조건이 없으면 모든 칸이 같다
      visibleBands = value === true ? ALL_SHOWN : value === null ? ALL_UNSURE : null;
    }
  }
  if (!shownBands && !visibleBands) return null;
  return { display: shownBands, visibility: visibleBands };
}

// 태그에 직접 적은 꾸밈을 선언 하나씩으로 나눈다. 괄호·따옴표 안의 `;` 은 나누는 자리가 아니고, 주석은 뺀다.
// 따옴표나 괄호가 닫히지 않았으면 broken(어디까지가 선언인지 브라우저와 다르게 읽을 수 있다).
function styleDeclarations(style) {
  const parts = [];
  let text = "";
  let depth = 0;
  let quote = "";
  let broken = false;
  for (let at = 0; at < style.length; at += 1) {
    const char = style[at];
    if (quote) {
      text += char;
      if (char === "\\" && at + 1 < style.length) text += style[(at += 1)];
      else if (char === quote) quote = "";
      else if (char === "\n") broken = true;
      continue;
    }
    if (char === "/" && style[at + 1] === "*") {
      const close = style.indexOf("*/", at + 2);
      at = close < 0 ? style.length : close + 1;
      text += " ";
      continue;
    }
    if (char === ";" && depth === 0) {
      parts.push(text);
      text = "";
      continue;
    }
    if (char === '"' || char === "'") quote = char;
    else if (char === "(" || char === "[" || char === "{") depth += 1;
    else if ((char === ")" || char === "]" || char === "}") && depth > 0) depth -= 1;
    text += char;
    if (char === "\\" && at + 1 < style.length) text += style[(at += 1)];
  }
  parts.push(text);
  return { parts, broken: broken || Boolean(quote) || depth > 0 };
}

const NO_STYLE = Object.freeze({});
const GARBLED_STYLE = Object.freeze({ display: UNREAD, visibility: UNREAD });

// 꾸밈에서 보임과 상관있는 속성(display · visibility · content-visibility)의 값을 읽는다.
// 같은 속성을 여러 번 적었으면 `!important` 가 붙은 것이 이기고, 같은 것끼리는 마지막 것이 이긴다.
function readStyle(style) {
  if (!STYLE_WORTH_READING.test(style)) return NO_STYLE; // 대부분의 꾸밈은 여기서 끝난다
  const { parts, broken } = styleDeclarations(style);
  if (broken) return GARBLED_STYLE;
  const read = {};
  for (const part of parts) {
    const colon = part.indexOf(":");
    if (colon < 0) continue;
    const name = part.slice(0, colon).trim().toLowerCase();
    if (name.includes("\\")) return GARBLED_STYLE; // 풀어 읽어야 하는 이름: 어떤 속성인지 읽지 않는다
    if (name !== "display" && name !== "visibility" && name !== "content-visibility") continue;
    let text = part.slice(colon + 1).trim().toLowerCase();
    const important = /!\s*important$/.test(text);
    if (important) text = text.replace(/!\s*important$/, "").trim();
    let value = null; // 못 읽는 값(var(…) · 모르는 말)
    if (name === "display") {
      if (STYLE_DISPLAY_IGNORED.test(text)) continue;
      if (text === "none") value = false;
      else if (STYLE_DISPLAY_SHOWN.test(text)) value = true;
    } else if (name === "visibility") {
      if (text === "hidden" || text === "collapse") value = false;
      else if (text === "visible" || text === "initial") value = true;
      else if (text === "inherit" || text === "unset") value = undefined;
    } else if (text === "hidden") {
      value = false;
    } else if (/^(?:visible|auto|initial|unset|inherit)$/.test(text)) {
      value = true;
    }
    if (read[name] && read[name].important && !important) continue;
    read[name] = { value, important };
  }
  return read;
}

// 이 태그가 안쪽을 숨기는가 → { display, visibility }(칸마다 true·false·null). 조건이 없으면 null.
function hiddenBy(attrs) {
  const marked = "hidden" in attrs;
  if (!marked && !attrs.class && !attrs.style) return null;
  const tokens = attrs.class ? attrs.class.toLowerCase().split(/\s+/).filter(Boolean) : [];
  if (tokens.some((token) => HIDDEN_SURE.has(token))) {
    return tokens.some((token) => UNDO_SR_ONLY.test(token)) ? UNSURE : GONE;
  }
  const style = attrs.style ? readStyle(attrs.style) : NO_STYLE;
  const content = style["content-visibility"];
  if (content && content.value === false) return GONE; // 안쪽을 그리지 않는다. 이름이나 display 로는 못 푼다
  if (content && content.value === null) return UNSURE;
  let display = style.display;
  if (marked) {
    // `hidden` 속성은 가장 약한 숨김이다: 태그에 적은 보임이나 이름으로 준 보임이 이길 수 있다
    if (!display) display = WEAK_HIDE;
    else if (display.value === true && !display.important) display = UNREAD;
  }
  if (!tokens.length) {
    if (!display && !style.visibility) return null;
    if (display && display.value === false && !style.visibility) return GONE;
  }
  return sizeBands(tokens, display, style.visibility);
}

/**
 * HTML 한 쪽에서 판정에 쓰는 것만 뽑는다. 깨진 HTML 이어도 예외를 내지 않는다
 * (모든 반복이 글 길이 안에서 끝난다).
 */
export function readHtml(source) {
  const html = String(source ?? "");
  const length = html.length;
  const page = {
    isDocument: false, // <html>·<head>·<body> 가운데 하나라도 있는가(조각이 아닌가)
    title: null, // 글이 든 첫 <title>. 빈 것뿐이면 "", 태그가 없으면 null
    metaRobots: [],
    metaRefresh: false,
    canonical: "",
    baseHref: "",
    h1Raw: 0, // 주석·script·template 밖에 있는 <h1> 수
    h1: [], // { hide: 0 | 2 어느 크기에서도 안 보임, bands: 화면 크기별 보임(null 이면 조건 없음), key: 내용, logo: 로고 자리인가 }
    jsonLd: [],
    tagManager: false, // 태그 관리자(GTM)를 쓴다 → 검색용 정보를 나중에 넣을 수 있다
    ldInjected: false, // 스크립트가 검색용 정보(ld+json)를 만들어 넣는 흔적이 있다
    itemTypes: [],
    links: [], // { href, text, nofollow }
    text: "",
    textLength: 0,
  };
  const textParts = [];
  const stack = []; // { name, shown, chrome } — 위쪽 태그의 숨김·머리 영역 여부까지 더한 값
  let heading = null;
  let anchor = null;

  const currentShown = () => (stack.length ? stack[stack.length - 1].shown : FREE);
  const currentChrome = () => (stack.length ? stack[stack.length - 1].chrome : false);
  const addText = (text) => {
    if (!text) return;
    textParts.push(text);
    if (heading) heading.parts.push(text);
    if (anchor) anchor.parts.push(text);
  };
  const breakText = () => {
    textParts.push(" ");
    if (heading) heading.parts.push(" ");
    if (anchor) anchor.parts.push(" ");
  };
  const finishHeading = () => {
    if (!heading) return;
    const text = collapse(decodeEntities(heading.parts.join("")));
    const key = text ? `글:${text}` : heading.images.length ? `그림:${heading.images[0]}` : "";
    // 글 없이 그림만 든 h1 은 로고로 본다.
    const logo = heading.logo || (!text && heading.images.length > 0);
    const never = !key || Boolean(heading.bands && heading.bands.every((value) => value === false));
    if (page.h1.length < 50) page.h1.push({ hide: never ? 2 : 0, bands: heading.bands, key, logo });
    heading = null;
  };
  const finishAnchor = () => {
    if (!anchor) return;
    if (page.links.length < 400) {
      page.links.push({
        href: decodeEntities(anchor.href).trim(),
        text: collapse(decodeEntities(anchor.parts.join(""))) || collapse(decodeEntities(anchor.alt)),
        nofollow: anchor.nofollow,
      });
    }
    anchor = null;
  };
  const closeElement = (name) => {
    const isHeading = /^h[1-6]$/.test(name);
    if (isHeading) finishHeading();
    if (name === "a") finishAnchor();
    for (let index = stack.length - 1; index >= 0; index -= 1) {
      if (stack[index].name === name || (isHeading && /^h[1-6]$/.test(stack[index].name))) {
        stack.length = index;
        break;
      }
    }
    breakText();
  };
  const openElement = (tag) => {
    const { name, attrs } = tag;
    // <html>·<body> 에 붙은 기기 이름(`<body class="pc">`)은 숨김 표시가 아니다.
    const outer = name === "html" || name === "body";
    const shown = nest(currentShown(), outer ? null : hiddenBy(attrs));
    const chrome = currentChrome() || (!outer && isChromeTag(name, attrs));
    if (name === "html" || name === "head" || name === "body") page.isDocument = true;
    if (name === "meta") {
      const metaName = String(attrs.name || "").trim().toLowerCase();
      if ((metaName === "robots" || metaName === "googlebot") && page.metaRobots.length < 10) {
        page.metaRobots.push(String(attrs.content || "").toLowerCase());
      }
      if (String(attrs["http-equiv"] || "").trim().toLowerCase() === "refresh") {
        const refresh = /^\s*(\d+)\s*[;,]\s*url\s*=/i.exec(String(attrs.content || ""));
        if (refresh && Number(refresh[1]) <= 5) page.metaRefresh = true;
      }
    } else if (name === "link") {
      const rel = String(attrs.rel || "").toLowerCase().split(/\s+/);
      if (rel.includes("canonical") && attrs.href && !page.canonical) page.canonical = decodeEntities(attrs.href).trim();
    } else if (name === "base") {
      if (attrs.href && !page.baseHref) page.baseHref = decodeEntities(attrs.href).trim();
    } else if (name === "img") {
      const label = String(attrs.alt || attrs.src || "그림").trim();
      if (heading) heading.images.push(label);
      if (anchor && !anchor.alt) anchor.alt = String(attrs.alt || "");
    } else if (name === "h1") {
      finishHeading();
      page.h1Raw += 1;
      // 머리 영역 안이거나 첫 화면으로 가는 링크 안이면 로고 자리로 본다.
      const bands = mergeBands(shown.display, shown.visibility); // 자리도 있고 가려지지도 않아야 보인다
      heading = { bands, parts: [], images: [], logo: chrome || Boolean(anchor && isHomeHref(anchor.href)) };
    } else if (name === "a") {
      finishAnchor();
      if (heading && isHomeHref(attrs.href)) heading.logo = true; // h1 안에 첫 화면으로 가는 링크
      if (typeof attrs.href === "string" && attrs.href.trim()) {
        anchor = {
          href: attrs.href,
          parts: [],
          alt: "",
          nofollow: /(^|\s)nofollow(\s|$)/i.test(String(attrs.rel || "")),
        };
      }
    }
    for (const typed of [attrs.itemtype, attrs.typeof]) {
      if (typed && page.itemTypes.length < 50) page.itemTypes.push(String(typed));
    }
    breakText();
    // 너무 깊은 겹침은 더 쌓지 않는다(브라우저도 깊이를 제한한다. 닫는 태그마다 끝까지 뒤지는 일을 막는다).
    if (!VOID_ELEMENTS.has(name) && !(tag.selfClosing && NESTING_RAW.has(name)) && stack.length < MAX_DEPTH) {
      stack.push({ name, shown, chrome });
    }
  };
  const rawElement = (tag, content) => {
    if (tag.name === "title") {
      // 빈 <title> 뒤에 글이 든 <title> 이 또 있으면 그것을 제목으로 본다(없다고 단정하지 않는다).
      const text = collapse(decodeEntities(content));
      if (page.title === null || (!page.title && text)) page.title = text;
    } else if (tag.name === "script") {
      const type = String(tag.attrs.type || "").split(";")[0].trim().toLowerCase();
      if (type === "application/ld+json") {
        if (page.jsonLd.length < 30) page.jsonLd.push(content);
      } else {
        if (TAG_MANAGER.test(String(tag.attrs.src || "")) || TAG_MANAGER.test(content)) page.tagManager = true;
        if (/ld\+json/i.test(content)) page.ldInjected = true;
      }
    } else if (tag.name === "noscript" || tag.name === "iframe") {
      if (TAG_MANAGER.test(String(tag.attrs.src || "")) || TAG_MANAGER.test(content)) page.tagManager = true;
    } else if (tag.name === "svg" && heading) {
      heading.images.push("그림");
    }
    breakText();
  };

  let at = 0;
  while (at < length) {
    const lt = html.indexOf("<", at);
    if (lt < 0) {
      addText(html.slice(at));
      break;
    }
    if (lt > at) addText(html.slice(at, lt));
    const next = html.charCodeAt(lt + 1);
    if (html.startsWith("<!--", lt)) {
      const close = html.indexOf("-->", lt + 4);
      at = close < 0 ? length : close + 3;
      continue;
    }
    if (next === 33 || next === 63) {
      // <!doctype …>, <![CDATA[ …, <?xml … — 화면 글이 아니다
      const close = html.indexOf(">", lt + 2);
      at = close < 0 ? length : close + 1;
      continue;
    }
    if (next === 47) {
      const close = html.indexOf(">", lt + 2);
      const end = close < 0 ? length : close;
      if (isLetter(html.charCodeAt(lt + 2))) closeElement(html.slice(lt + 2, end).split(/[\s/]/, 1)[0].toLowerCase());
      at = close < 0 ? length : close + 1;
      continue;
    }
    if (!isLetter(next)) {
      addText("<");
      at = lt + 1;
      continue;
    }
    const tag = readTag(html, lt);
    at = tag.end;
    if (RAW_ELEMENTS.has(tag.name) && !(tag.selfClosing && NESTING_RAW.has(tag.name))) {
      const closeAt = findRawClose(html, tag.name, at);
      const content = closeAt < 0 ? html.slice(at) : html.slice(at, closeAt);
      if (closeAt < 0) {
        at = length;
      } else {
        const gt = html.indexOf(">", closeAt);
        at = gt < 0 ? length : gt + 1;
      }
      rawElement(tag, content);
      continue;
    }
    openElement(tag);
  }
  finishHeading();
  finishAnchor();
  page.text = collapse(decodeEntities(textParts.join("")));
  page.textLength = page.text.replace(/\s/g, "").length;
  return page;
}

function safeReadHtml(source) {
  try {
    return readHtml(source);
  } catch {
    return null;
  }
}

/* ───────────── 검색용 정보(JSON-LD) ───────────── */

const ORG_TYPES = new Set(
  `organization airline consortium cooperative corporation educationalorganization collegeoruniversity
  elementaryschool highschool middleschool preschool school fundingscheme governmentorganization librarysystem
  localbusiness medicalorganization dentist diagnosticlab hospital medicalclinic pharmacy physician
  physiciansoffice individualphysician veterinarycare ngo newsmediaorganization onlinebusiness onlinestore
  performinggroup dancegroup musicgroup theatergroup politicalparty project fundingagency researchproject
  researchorganization searchrescueorganization sportsorganization sportsteam workersunion
  animalshelter archiveorganization automotivebusiness autobodyshop autodealer autopartsstore autorental
  autorepair autowash gasstation motorcycledealer motorcyclerepair childcare drycleaningorlaundry
  emergencyservice firestation policestation employmentagency entertainmentbusiness adultentertainment
  amusementpark artgallery casino comedyclub movietheater nightclub financialservice accountingservice
  automatedteller bankorcreditunion insuranceagency foodestablishment bakery barorpub brewery cafeorcoffeeshop
  distillery fastfoodrestaurant icecreamshop restaurant winery governmentoffice postoffice
  healthandbeautybusiness beautysalon dayspa hairsalon healthclub nailsalon tattooparlor
  homeandconstructionbusiness electrician generalcontractor hvacbusiness housepainter locksmith movingcompany
  plumber roofingcontractor internetcafe legalservice attorney notary library lodgingbusiness bedandbreakfast
  campground hostel hotel motel resort skiresort vacationrental medicalbusiness communityhealth dermatology
  dietnutrition emergency geriatric gynecologic midwifery nursing obstetric oncologic optician optometric
  otolaryngologic pediatric physiotherapy plasticsurgery podiatric primarycare psychiatric publichealth
  covidtestingfacility professionalservice radiostation realestateagent recyclingcenter selfstorage
  shoppingcenter sportsactivitylocation bowlingalley exercisegym golfcourse publicswimmingpool sportsclub
  stadiumorarena tenniscomplex store bikestore bookstore clothingstore computerstore conveniencestore
  departmentstore electronicsstore florist furniturestore gardenstore grocerystore hardwarestore hobbyshop
  homegoodsstore jewelrystore liquorstore mensclothingstore mobilephonestore movierentalstore musicstore
  officeequipmentstore outletstore pawnshop petstore shoestore sportinggoodsstore tireshop toystore
  wholesalestore televisionstation touristinformationcenter travelagency`.split(/\s+/),
);

// 상호 정보가 아닌 것이 분명한 종류. 여기에도 ORG_TYPES 에도 없는 종류가 보이면
// '검색용 정보 없음'이라고 단정하지 않는다(우리가 모르는 상호 종류일 수 있다).
const OTHER_TYPES = new Set(
  `website webpage aboutpage contactpage collectionpage itempage faqpage qapage profilepage searchresultspage
  checkoutpage medicalwebpage breadcrumblist listitem itemlist sitenavigationelement wpheader wpfooter wpsidebar
  wpadblock webpageelement product productgroup productmodel offer aggregateoffer aggregaterating review rating
  brand article newsarticle blogposting blog techarticle report socialmediaposting imageobject videoobject
  audioobject mediaobject person question answer searchaction readaction viewaction orderaction reserveaction
  communicateaction entrypoint postaladdress geocoordinates geoshape openinghoursspecification contactpoint
  event service place thing creativework recipe howto howtostep howtosection howtodirection course
  courseinstance book softwareapplication webapplication mobileapplication propertyvalue quantitativevalue
  monetaryamount pricespecification unitpricespecification country city administrativearea state language
  offershippingdetails shippingdeliverytime definedregion merchantreturnpolicy menu menusection menuitem
  jobposting speakablespecification imagegallery videogallery clip interactioncounter occupation audience
  peopleaudience offercatalog datafeed dataset nutritioninformation comment movie musicrecording musicalbum
  podcastseries podcastepisode tvseries schedule sizespecification`.split(/\s+/),
);

function typeNames(raw) {
  return (Array.isArray(raw) ? raw : [raw])
    .filter((value) => typeof value === "string" && value.trim())
    .slice(0, 10)
    .map((value) => value.trim().replace(/^.*[/#:]/, "").toLowerCase())
    .filter(Boolean);
}

function readJsonLd(blocks) {
  const nodes = [];
  let broken = 0;
  let brokenFaq = false;
  for (const block of blocks) {
    const text = String(block ?? "")
      .replace(/^\uFEFF/, "")
      .trim()
      .replace(/^<!--/, "")
      .replace(/-->$/, "")
      .replace(/^\/\/\s*<!\[CDATA\[/, "")
      .replace(/\/\/\s*\]\]>$/, "")
      .replace(/^<!\[CDATA\[/, "")
      .replace(/\]\]>$/, "")
      .trim();
    if (!text) continue;
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      broken += 1;
      if (/faqpage/i.test(text)) brokenFaq = true;
      continue;
    }
    // 겹겹이 든 것을 끝까지 따라간다(깊이·개수 제한).
    const queue = [{ value: data, depth: 0 }];
    let visited = 0;
    while (queue.length && visited < 5000) {
      const { value, depth } = queue.pop();
      visited += 1;
      if (!value || typeof value !== "object") continue;
      if (!Array.isArray(value)) {
        const types = typeNames(value["@type"]);
        if (types.length) nodes.push({ types, value });
      }
      if (depth >= 14) continue;
      for (const child of Array.isArray(value) ? value : Object.values(value)) {
        if (child && typeof child === "object") queue.push({ value: child, depth: depth + 1 });
      }
    }
  }
  return { nodes, broken, brokenFaq };
}

function hasText(value) {
  if (typeof value === "string") return collapse(value).length > 0;
  if (Array.isArray(value)) return value.some(hasText);
  if (value && typeof value === "object") return hasText(value["@value"]);
  return false;
}

function questionsOf(node) {
  const found = [];
  const walk = (value, depth) => {
    if (!value || depth > 4) return;
    if (Array.isArray(value)) {
      for (const item of value.slice(0, 200)) walk(item, depth + 1);
      return;
    }
    if (typeof value !== "object") return;
    if (value["@list"]) walk(value["@list"], depth + 1);
    const label = typeof value.name === "string" ? value.name : typeof value.text === "string" ? value.text : "";
    if (label && (typeNames(value["@type"]).includes("question") || value.acceptedAnswer)) found.push(label);
  };
  walk(node.value.mainEntity, 0);
  return found;
}

/* ───────────── robots.txt ───────────── */

const AGENT_FIELDS = new Set(["user-agent", "useragent"]);
const DISALLOW_FIELDS = new Set(["disallow", "dissallow", "dissalow", "disalow", "diasllow", "disallaw"]);

function agentToken(value) {
  const text = String(value ?? "").trim().toLowerCase();
  if (text.startsWith("*")) return "*";
  if (text.includes("momentinsight")) return OUR_AGENT;
  return /^[a-z_-]+/.exec(text)?.[0] || "";
}

export function parseRobots(text) {
  const groups = [];
  const sitemaps = [];
  let current = null;
  let agentsOpen = false;
  const lines = String(text ?? "").split(/\r\n|\r|\n/);
  for (const rawLine of lines.slice(0, 5000)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    const colon = line.indexOf(":");
    if (colon < 1) continue;
    const field = line.slice(0, colon).trim().toLowerCase().replace(/[\s_]+/g, "-");
    const value = line.slice(colon + 1).trim();
    if (AGENT_FIELDS.has(field)) {
      if (!current || !agentsOpen) {
        current = { agents: [], rules: [], delay: 0 };
        groups.push(current);
      }
      current.agents.push(agentToken(value));
      agentsOpen = true;
    } else if (field === "allow" || DISALLOW_FIELDS.has(field)) {
      agentsOpen = false;
      if (current && current.rules.length < 2000 && value.length <= 500) {
        current.rules.push({ allow: field === "allow", path: normalizeRobotsPath(value) });
      }
    } else if (field === "crawl-delay") {
      const seconds = Number.parseFloat(value);
      if (current && Number.isFinite(seconds) && seconds > 0) current.delay = Math.max(current.delay, seconds);
    } else if (field === "sitemap") {
      if (value && sitemaps.length < 20) sitemaps.push(value);
    }
  }
  return { groups, sitemaps };
}

function normalizeRobotsPath(value) {
  try {
    return encodeURI(decodeURI(value));
  } catch {
    return value;
  }
}

// 이름이 꼭 맞는 묶음이 있으면 그것만, 없으면 `*` 묶음.
function rulesFor(robots, token) {
  const own = robots.groups.filter((group) => group.agents.includes(token));
  const chosen = own.length ? own : robots.groups.filter((group) => group.agents.includes("*"));
  return {
    rules: chosen.flatMap((group) => group.rules),
    delay: chosen.reduce((most, group) => Math.max(most, group.delay), 0),
  };
}

function matchLength(pattern, path) {
  let body = pattern;
  let anchored = false;
  if (body.endsWith("$")) {
    anchored = true;
    body = body.slice(0, -1);
  }
  const parts = body.split("*");
  if (!path.startsWith(parts[0])) return -1;
  let at = parts[0].length;
  if (parts.length === 1) return !anchored || path.length === at ? pattern.length : -1;
  for (let index = 1; index < parts.length; index += 1) {
    const part = parts[index];
    if (anchored && index === parts.length - 1) {
      if (path.length - part.length < at || !path.endsWith(part)) return -1;
    } else {
      const found = path.indexOf(part, at);
      if (found < 0) return -1;
      at = found + part.length;
    }
  }
  return pattern.length;
}

/** 가장 긴 규칙이 이기고, 길이가 같으면 허용이 이긴다(RFC 9309). */
export function robotsAllows(rules, pathWithQuery) {
  const path = normalizeRobotsPath(String(pathWithQuery || "/")).slice(0, 2048);
  let bestLength = -1;
  let allowed = true;
  for (const rule of rules) {
    if (!rule.path) continue;
    const matched = matchLength(rule.path, path);
    if (matched > bestLength || (matched === bestLength && matched >= 0 && rule.allow)) {
      bestLength = matched;
      allowed = rule.allow;
    }
  }
  return bestLength < 0 ? true : allowed;
}

/* ───────────── 판정에 쓰는 작은 것들 ───────────── */

const finding = (key, status, code, where = "", count = null, reason = null) => ({ key, status, code, where, count, reason });
const good = (key) => finding(key, "ok", okCode(key));
const bad = (key, code, where = "", count = null) => finding(key, "bad", code, where, count);
const unknown = (key, reason) => finding(key, "unknown", unknownCode(key), "", null, reason);

// safe-fetch 의 실패 이유 → '확인 못 함'의 이유
function unknownReasonOf(fetchReason) {
  switch (fetchReason) {
    case "timeout":
      return "slow";
    case "http_5xx":
      return "server";
    case "dns":
    case "network":
    case "tls":
      return "connect";
    case "http_403":
    case "http_429":
      return "blocked";
    case "redirect_out":
    case "too_many_redirects":
    case "bad_redirect":
    case "not_https":
      return "moved";
    case "http_404":
    case "http_410":
      return "not_found";
    case "too_large":
      return "large";
    case "blocked_address":
    case "host_not_allowed":
    case "naver_blocked":
    case "bad_url":
    case "userinfo":
    case "port":
      return "not_allowed";
    case "disallowed":
      return "robots";
    case "budget":
      return "skipped";
    default:
      return "unreadable";
  }
}

function headerNoindex(value) {
  let bot = "";
  for (const rawToken of String(value || "").split(",")) {
    let token = rawToken.trim();
    const named = /^([a-z0-9_-]+)\s*:\s*(.*)$/.exec(token);
    if (named && !/^(unavailable_after|max-snippet|max-image-preview|max-video-preview)$/.test(named[1])) {
      bot = named[1];
      token = named[2].trim();
    }
    if ((token === "noindex" || token === "none") && (bot === "" || bot === "googlebot")) return true;
  }
  return false;
}

const metaNoindex = (contents) =>
  contents.some((content) => content.split(",").some((token) => token.trim() === "noindex" || token.trim() === "none"));

// 사람이 아니라는 이유로 막은 화면인가. 틀리면 안 되므로 널리 알려진 표시만 본다.
function looksBlocked(got, doc) {
  if (got.challenge) return true;
  const text = String(got.text || "");
  if (!text) return false;
  const title = String(doc?.title || "").toLowerCase();
  const thin = !doc || doc.textLength < 600;
  if (title.startsWith("just a moment") && /cdn-cgi\/challenge-platform|challenges\.cloudflare\.com/i.test(text)) return true;
  if (title.includes("attention required! | cloudflare")) return true;
  if (title.includes("sucuri website firewall")) return true;
  if (thin && /_Incapsula_Resource|Incapsula incident ID/i.test(text)) return true;
  return false;
}

// 막았다고 단정할 표시는 없지만 홈페이지의 본래 화면이 아닐 수 있는 작은 쪽(차단 안내·점검 안내·오류 화면).
// 이런 쪽을 보고 '큰 제목이 없음' 같은 말을 하면 틀린 경고가 된다. 판정하지 않고 이유만 돌려준다.
const BLOCK_WORDS =
  /비정상적인 (접근|접속)|(접근|접속)이 (차단|제한|거부)|차단되었습니다|자동화된 (접근|요청)|로봇이 아닙니다|보안 ?문자|access denied|forbidden|too many requests|request blocked|unusual traffic|verify you are (a )?human|are you (a )?human|captcha|security check/i;
const DOWN_WORDS =
  /점검 ?중|준비 ?중|공사 ?중|일시적인 (오류|장애)|오류가 발생|잠시 후 다시|under construction|coming soon|maintenance|temporarily unavailable|service unavailable|bad gateway|internal server error|database error|error establishing a database connection/i;

function oddScreen(doc) {
  if (!doc || doc.textLength >= 400 || doc.links.length > 5) return "";
  const text = `${doc.title || ""} ${doc.text}`;
  if (BLOCK_WORDS.test(text)) return "blocked";
  if (DOWN_WORDS.test(text)) return "server";
  return "";
}

// 읽지 못했지만 '볼 화면이 없다'는 것이 분명한 실패. 이런 쪽은 '읽지 못한 쪽'으로 세지 않는다.
const NO_SCREEN = new Set(["http_404", "http_410", "http_401", "redirect_out", "disallowed"]);

const SKIP_EXTENSION =
  /\.(jpe?g|png|gif|webp|svg|ico|bmp|avif|pdf|zip|rar|7z|gz|tgz|hwpx?|docx?|xlsx?|pptx?|csv|mp4|mov|avi|wmv|mp3|wav|css|js|mjs|json|xml|txt|rss|atom|woff2?|ttf|otf|eot|apk|exe|dmg)$/i;
// 로그인 뒤 화면·회원 화면·약관. 검색에 내보낼 쪽이 아니라서 고르지 않는다.
const SKIP_FIRST_SEGMENT = new Set([
  "login", "logout", "signin", "sign-in", "signup", "sign-up", "join", "register", "member", "members", "myshop",
  "mypage", "my-page", "account", "cart", "basket", "checkout", "admin", "wp-admin", "wp-login.php", "search", "api",
  "cdn-cgi", "auth", "oauth", "user", "users", "terms", "privacy", "policy", "agreement",
]);
const SKIP_ANCHOR = /로그인|로그아웃|회원가입|장바구니|마이페이지|주문조회|이용약관|개인정보|관심상품|login|log in|sign ?in|sign ?up|logout|cart/i;
const FAQ_HINT = /faq|qna|q&a|자주|질문|문의/i;

const pageKeyOf = (url) => `${url.hostname.replace(/^www\./, "")}${url.pathname.replace(/\/+$/, "") || "/"}${url.search}`;
const pathKeyOf = (url) => url.pathname.replace(/\/+$/, "") || "/";
const isHomePath = (url) => !url.search && /^\/(index\.(html?|php))?$/i.test(url.pathname);

function pathLabel(url) {
  if (url.search) return "";
  const segment = url.pathname.split("/").filter(Boolean).pop() || "";
  const label = collapse(
    safeDecode(segment)
      .replace(/\.(html?|php|aspx?|jsp|do)$/i, "")
      .replace(/[-_+]+/g, " "),
  );
  if (!/\p{L}/u.test(label) || /^[0-9a-f]{12,}$/i.test(label)) return "";
  return cleanName(label);
}

// 쪽 이름: 첫 화면 메뉴에 적힌 말 → 그 쪽의 큰 제목 → 주소 마지막 조각 → 제목 앞부분 → 주소 그대로.
function nameOfPage(url, anchorText, doc, homeTitle) {
  const fromAnchor = cleanName(anchorText);
  if (fromAnchor) return fromAnchor;
  const heading = doc ? doc.h1.find((item) => item.hide === 0 && !item.logo && item.key.startsWith("글:")) : null;
  const fromHeading = heading ? cleanName(heading.key.slice(2)) : "";
  if (fromHeading && Array.from(fromHeading).length <= 20 && !fromHeading.endsWith("…")) return fromHeading;
  const fromPath = pathLabel(url);
  if (fromPath) return fromPath;
  const title = doc ? String(doc.title || "") : "";
  const fromTitle = cleanName(title.split(/\s[|\-–—:·>]\s/)[0]);
  if (fromTitle && title !== homeTitle) return fromTitle;
  return cleanName(safeDecode(`${url.pathname}${url.search}`), 30) || "페이지";
}

const whereOf = (list) => (list.length > 1 ? `${list[0].name} 외 ${list.length - 1}곳` : list[0].name);

function readSitemap(text) {
  const source = String(text ?? "");
  const isIndex = /<(?:[\w-]+:)?sitemapindex[\s>]/i.test(source);
  const isUrlset = /<(?:[\w-]+:)?urlset[\s>]/i.test(source);
  const locs = [];
  const pattern = /<(?:[\w-]+:)?loc>\s*(?:<!\[CDATA\[)?\s*([^<\]\s]+)\s*(?:\]\]>)?\s*<\/(?:[\w-]+:)?loc>/gi;
  for (let found = pattern.exec(source); found && locs.length < 2000; found = pattern.exec(source)) {
    locs.push(decodeEntities(found[1]));
  }
  return { kind: isIndex ? "index" : isUrlset ? "urlset" : "", locs };
}

/* ───────────── 판정 ───────────── */

function titleVerdict(pages, home, unread) {
  const key = "제목";
  // 첫 화면을 제대로 읽지 못했으면 다른 쪽만 보고 '정상'이라고 하지 않는다.
  if (home.thin) return unknown(key, "script");
  if (!home.doc.isDocument) return unknown(key, "unreadable");
  const judged = pages.filter((page) => page.doc && page.doc.isDocument && !page.thin && !page.noindex);
  const missing = judged.filter((page) => !page.doc.title);
  if (missing.length) return bad(key, "title_missing", whereOf(missing), missing.length);
  // 글자까지 같은 제목. 같은 쪽을 두 번 세지 않으려고 경로와 본문이 다른 것만 센다.
  const groups = new Map();
  for (const page of judged) {
    if (page.canonicalElsewhere) continue;
    const list = groups.get(page.doc.title) || [];
    list.push(page);
    groups.set(page.doc.title, list);
  }
  let most = null;
  for (const list of groups.values()) {
    const paths = new Set();
    const bodies = new Set();
    const distinct = [];
    for (const page of list) {
      if (paths.has(page.pathKey) || bodies.has(page.doc.text)) continue;
      paths.add(page.pathKey);
      bodies.add(page.doc.text);
      distinct.push(page);
    }
    if (distinct.length >= 3 && (!most || distinct.length > most.length)) most = distinct;
  }
  if (most) return bad(key, "title_duplicate", whereOf(most), most.length);
  // 읽으려던 쪽을 다 읽지 못했다. 읽은 쪽이 멀쩡해도 '정상'이라고 하지 않는다.
  if (unread) return unknown(key, unread);
  // 본문이 거의 없는 쪽에 제목이 없다: 나중에 넣는 것일 수 있어 없다고도 있다고도 하지 않는다.
  if (pages.some((page) => page.doc && page.doc.isDocument && page.thin && !page.noindex && !page.doc.title)) {
    return unknown(key, "script");
  }
  return good(key);
}

function h1Verdict(home) {
  const key = "큰 제목";
  if (home.thin) return unknown(key, "script");
  if (!home.doc.isDocument) return unknown(key, "unreadable");
  if (home.doc.h1Raw === 0) return bad(key, "h1_missing", HOME_NAME);
  // 글이나 그림이 들었고, 어느 크기에서든 보일 수 있는 h1
  const live = home.doc.h1.filter((item) => item.key && item.hide !== 2);
  if (!live.length) return unknown(key, "hidden"); // 빈 h1 이거나 어느 크기에서도 안 보인다
  const at = (item, band) => (item.bands ? item.bands[band] : true);
  if (live.length === 1) {
    // 하나뿐이면 조건이 아예 없거나(보통 h1), 확실히 보이는 크기가 하나라도 있을 때만 정상이다.
    // 조건은 붙어 있는데 보이는 크기가 하나도 확실하지 않으면(숨김이거나 모름뿐) 정상이라고 하지 않는다.
    const { bands } = live[0];
    return bands && !bands.includes(true) ? unknown(key, "hidden") : good(key);
  }
  // 둘 이상인데 크기 조건이 붙은 것과 안 붙은 것이 섞여 있다. 한쪽에만 크기별 이름이 있다는 것은
  // PC용·휴대폰용 제목을 따로 두었다는 신호이고, 표시가 없는 쪽은 우리가 읽지 못하는 방식(꾸밈 파일의
  // 화면 크기 조건, 모르는 이름)으로 숨겨질 수 있다. '표시가 없으면 보인다'고 보고 2개라고 단정하지 않는다.
  if (live.some((item) => item.bands) && live.some((item) => !item.bands)) return unknown(key, "hidden");
  // 조건이 하나도 없거나(모두 언제나 보임) 모두에 있다. 화면 크기 칸마다 '그 크기에서 확실히 보이는 h1'을 센다.
  let most = 0; // 한 크기에서 함께 보이는 것이 확실한, 본문의 서로 다른 h1 수
  let mixed = false; // 로고 자리의 h1 까지 치면 서로 다른 것이 함께 보이는 크기가 있다
  let repeated = false; // 같은 내용의 h1 이 함께 보이는 크기가 있다
  let oneEach = true; // 어느 크기에서나 정확히 하나만 확실히 보인다(PC용 하나·휴대폰용 하나 같은 짝)
  for (let band = 0; band < BAND_COUNT; band += 1) {
    const sure = live.filter((item) => at(item, band) === true);
    const maybe = live.filter((item) => at(item, band) === null);
    most = Math.max(most, new Set(sure.filter((item) => !item.logo).map((item) => item.key)).size);
    if (new Set(sure.map((item) => item.key)).size >= 2) mixed = true;
    if (sure.length >= 2) repeated = true;
    if (sure.length !== 1 || maybe.length) oneEach = false;
  }
  // 본문에 있는(로고 자리가 아닌) 서로 다른 h1 둘이 함께 보이는 크기가 확실히 있을 때만 '고칠 것'.
  if (most >= 2) return bad(key, "h1_multiple", HOME_NAME, most);
  // 로고 자리의 h1 이 섞여 2개 이상: 제작 도구가 준 것일 수 있어 사람이 판단한다.
  if (mixed) return unknown(key, "manual");
  if (repeated) return unknown(key, "repeat");
  if (oneEach) return good(key);
  return unknown(key, "hidden"); // 함께 보이는 크기가 있는지 확실히 말할 수 없다
}

function orgVerdict(home) {
  const key = "검색용 정보";
  const data = home.jsonLd;
  const orgNodes = data.nodes.filter((node) => node.types.some((type) => ORG_TYPES.has(type)));
  if (orgNodes.some((node) => hasText(node.value.name) || hasText(node.value.legalName))) return good(key);
  if (orgNodes.length) return unknown(key, "manual"); // 종류는 있는데 이름이 없다
  if (data.broken) return unknown(key, "broken");
  if (home.thin) return unknown(key, "script");
  if (home.doc.itemTypes.some((value) => typeNames(value.split(/\s+/)).some((type) => ORG_TYPES.has(type)))) {
    return unknown(key, "manual"); // JSON-LD 가 아닌 방식으로 적혀 있다
  }
  if (data.nodes.some((node) => node.types.some((type) => !OTHER_TYPES.has(type)))) return unknown(key, "manual");
  // 태그 관리자나 스크립트가 나중에 넣을 수 있다. 서버가 준 HTML 에 없다고 '없음'이라 하지 않는다.
  if (home.doc.tagManager || home.doc.ldInjected) return unknown(key, "manual");
  return bad(key, "org_missing", HOME_NAME);
}

function faqVerdict(pages, home, unread) {
  const key = "자주 묻는 질문";
  let doubt = "";
  let differs = null; // 질문이 화면에 하나도 없는 쪽
  for (const page of pages) {
    if (!page.doc) continue;
    const faqNodes = page.jsonLd.nodes.filter((node) => node.types.includes("faqpage"));
    if (!faqNodes.length) {
      if (page.jsonLd.brokenFaq) doubt ||= "broken";
      continue;
    }
    if (page.thin) {
      doubt ||= "script";
      continue;
    }
    const screen = compact(page.doc.text);
    let judged = 0;
    let absent = 0;
    for (const question of faqNodes.flatMap(questionsOf)) {
      // 'Q1.' 같은 앞머리는 빼고 본다.
      const core = compact(stripTags(decodeEntities(decodeEntities(question)))).replace(/^(?:q|질문|문)?\d{0,3}/, "");
      if (core.length < 4) continue;
      judged += 1;
      if (!screen.includes(core)) absent += 1;
    }
    if (!judged) doubt ||= "manual";
    else if (absent === 0) continue; // 모두 화면에 있다
    else if (absent < judged) doubt ||= "manual"; // 일부만 없다: 글을 조금 고친 것일 수 있어 사람이 본다
    else if (page.doc.textLength < FAQ_BODY_MIN) doubt ||= "script"; // 본문이 적다: 나중에 그리는 화면일 수 있다
    else differs ||= page;
  }
  if (differs) return bad(key, "faq_mismatch", differs.name);
  if (doubt) return unknown(key, doubt);
  if (home.thin) return unknown(key, "script");
  // 읽지 못한 쪽에 검색용 글이 있을 수 있다. 읽은 쪽에 없다고 '문제없음'이라 하지 않는다.
  if (unread) return unknown(key, unread);
  return good(key);
}

/* ───────────── 점검 ───────────── */

const clampInt = (value, fallback, low, high) => {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(high, Math.max(low, Math.trunc(number))) : fallback;
};

/**
 * @param {object} options
 * @param {string} options.host 등록한 홈페이지 주소(호스트 이름만, 예: `example-a.co.kr`)
 * @param {Function} [options.fetchImpl] 시험용. 운영에서는 넘기지 않는다(기본 전송이 확인한 IP 로만 붙는다)
 * @param {Function} [options.lookup] 시험용 DNS
 * @param {Function} [options.now]
 * @param {Function} [options.sleep] `(ms) => Promise`
 * @param {number} [options.maxPages] 첫 화면까지 합쳐 읽을 쪽 수(기본 10)
 * @param {number} [options.intervalMs] 요청 사이에 쉬는 시간(기본 3000). robots.txt 의 Crawl-delay 가 더 길면 그것을 따른다
 * @param {number} [options.budgetMs] 전체에 쓸 시간(기본 제한 없음). 다음 요청을 시작할 시간이 없으면 더 읽지 않고,
 *   기다리던 응답도 이 시간에서 끊는다. 그래서 못 본 항목은 이유 `skipped`(이번에는 읽지 않음)로 남는다.
 * @param {number} [options.timeoutMs] 요청 한 번(이동 포함)에 쓸 시간(기본 8000)
 * @returns {Promise<{ pages: Array<{url:string,name:string,ok:boolean,reason:string|null}>, requests: number,
 *   findings: Array<{key:string,status:'ok'|'bad'|'unknown',code:string,where:string,count:number|null,reason:string|null}> }>}
 *   findings 는 CHECK_KEYS 순서로 항상 7줄이다. 예외를 밖으로 내지 않는다.
 */
export async function checkHomepage(options = {}) {
  try {
    return await runCheck(options || {});
  } catch {
    // 여기로 오면 우리 코드의 잘못이다. 틀린 경고를 내지 않도록 전부 '확인 못 함'으로 돌려준다.
    return { pages: [], requests: 0, findings: CHECK_KEYS.map((key) => unknown(key, "unreadable")), error: "internal" };
  }
}

async function runCheck(options) {
  const maxPages = clampInt(options.maxPages, 10, 1, 30);
  const intervalMs = clampInt(options.intervalMs, 3000, 0, 60000);
  const budgetMs = Number(options.budgetMs) > 0 ? Number(options.budgetMs) : 0;
  const now = typeof options.now === "function" ? options.now : Date.now;
  const sleep =
    typeof options.sleep === "function" ? options.sleep : (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const timeoutMs = clampInt(options.timeoutMs, 8000, 1, 60000);
  const startedAt = now();
  // 보통은 robots.txt + 사이트맵 + 쪽(maxPages) = maxPages + 2 번. 여기에 사이트맵을 못 찾았을 때
  // 다른 자리 두 곳을 묻는 2번, 첫 화면이 다른 호스트(www 등)로 넘어갈 때의 이동 1번과
  // 그 호스트의 robots.txt 1번을 더 둔다(이동까지 모두 합친 상한).
  const requestCap = maxPages + 6;

  const verdicts = new Map();
  const pages = [];
  let fetcher = null;
  const finish = (fallbackReason) => ({
    pages: pages.map((page) => ({ url: page.url, name: page.name, ok: page.ok, reason: page.reason })),
    requests: fetcher ? fetcher.requests : 0,
    findings: CHECK_KEYS.map((key) => verdicts.get(key) || unknown(key, fallbackReason)),
  });

  const host = normalizeHostName(options.host);
  const domain = registeredBase(host);
  if (!host || domain.reason) return finish("not_allowed");

  // robots.txt 를 읽은 뒤에 채운다. 이동한 곳이 막힌 쪽이면 따라가지 않는다.
  let allowHop = () => true;
  fetcher = createSafeFetcher({
    allowedHost: host,
    allowUrl: (url) => allowHop(url),
    fetchImpl: options.fetchImpl,
    lookup: options.lookup,
    now,
    timeoutMs,
    maxBytes: options.maxBytes,
    maxRequests: requestCap,
  });

  let gets = 0;
  let getCap = requestCap;
  let interval = intervalMs;
  const elapsed = () => now() - startedAt;
  const canRequest = () =>
    gets < getCap && fetcher.requests < requestCap && (!budgetMs || elapsed() + (gets > 0 ? interval : 0) < budgetMs);
  const outOfBudget = { ok: false, status: 0, url: "", contentType: "", text: "", reason: "budget", robotsTag: "", challenge: false };
  const politeGet = async (url) => {
    if (!canRequest()) return outOfBudget;
    if (gets > 0) await sleep(interval);
    gets += 1;
    if (!budgetMs) return fetcher.get(url);
    // 남은 시간 안에서만 기다린다. 시간이 모자라 끊긴 것은 '늦음'이 아니라 '이번에는 읽지 않음'이다.
    const left = budgetMs - elapsed();
    if (left <= 0) return outOfBudget;
    const got = await fetcher.get(url, { timeoutMs: left });
    return got.reason === "timeout" && left < timeoutMs ? { ...got, reason: "budget" } : got;
  };
  const originOf = (href, fallback) => {
    try {
      return new URL(href).origin;
    } catch {
      return fallback;
    }
  };
  // 지금 읽는 호스트. 첫 화면이 다른 호스트(www 등)로 넘어가면 그 호스트로 바뀐다.
  let siteHost = host;
  const bare = (name) => name.replace(/^www\./, "");
  // 우리 홈페이지 안의 주소만 URL 로 돌려준다(http 는 https 로 바꿔 본다). www 유무만 다른 주소는
  // 지금 읽는 호스트로 맞추고, 다른 하위 호스트는 그쪽 robots.txt 를 읽지 않았으므로 돌려주지 않는다.
  const siteUrl = (raw, base) => {
    let url;
    try {
      url = new URL(String(raw ?? "").trim(), base);
    } catch {
      return null;
    }
    if (url.protocol === "http:" && !url.port) url.protocol = "https:";
    if (url.protocol !== "https:" || url.port || url.username || url.password) return null;
    if (!hostInDomain(url.hostname, domain.base)) return null;
    if (url.hostname !== siteHost) {
      if (bare(url.hostname) !== bare(siteHost)) return null;
      url.hostname = siteHost;
    }
    url.hash = "";
    return url;
  };

  /* 1) robots.txt */
  // 한 장을 읽는다. 404·410 은 '없다'가 분명하다(모두 허용). 401·403 같은 거절은 있는지 없는지
  // 모르는 것이고, 그 밖(5xx·시간 초과·429·시간 예산)은 읽지 못한 것이다.
  const readRobots = async (base) => {
    const got = await politeGet(`${base}/robots.txt`);
    if (got.ok) return { state: "read", got, parsed: parseRobots(got.text) };
    if (got.reason === "http_404" || got.reason === "http_410") return { state: "none", got, parsed: null };
    if (["http_401", "http_403", "http_4xx"].includes(got.reason)) return { state: "refused", got, parsed: null };
    return { state: "unreadable", got, parsed: null };
  };
  // 지금 따르는 규칙 한 벌. 첫 화면이 다른 호스트로 넘어가면 그 호스트의 것으로 바꾼다.
  let sheet = null;
  const useRobots = (read, sheetHost) => {
    const nothing = { rules: [], delay: 0 };
    sheet = {
      host: sheetHost,
      ours: read.parsed ? rulesFor(read.parsed, OUR_AGENT) : nothing,
      google: read.parsed ? rulesFor(read.parsed, "googlebot") : nothing, // 구글봇 묶음, 없으면 `*` 묶음
      sitemaps: read.parsed ? read.parsed.sitemaps : [],
      refused: read.state === "refused" ? unknownReasonOf(read.got.reason) : "", // 거절당했으면 그 까닭
    };
    siteHost = sheetHost;
    interval = intervalMs;
    getCap = requestCap;
    if (sheet.ours.delay * 1000 > interval) {
      // 홈페이지가 더 천천히 오라고 적어 두었다. 그만큼 쉬고, 쉬는 시간 합이 늘지 않게 읽는 수를 줄인다.
      const slower = Math.min(sheet.ours.delay * 1000, MAX_CRAWL_DELAY_MS);
      getCap = Math.max(3, Math.min(requestCap, Math.floor(((maxPages + 1) * intervalMs) / slower) + 1));
      interval = slower;
    }
  };
  const allowedForUs = (url) => robotsAllows(sheet.ours.rules, `${url.pathname}${url.search}`);
  // 구글봇 규칙을 주소에 실제로 맞춰 본다(가장 긴 규칙, 같으면 허용, `*`·`$`).
  const googleAllows = (path) => robotsAllows(sheet.google.rules, path);
  const hostOf = (href, fallback) => {
    try {
      return new URL(href).hostname;
    } catch {
      return fallback;
    }
  };

  let origin = `https://${host}`;
  const firstRobots = await readRobots(origin);
  // 읽지 못한 robots.txt 는 '전부 막음'으로 본다(RFC 9309). 오늘은 여기서 멈춘다.
  if (firstRobots.state === "unreadable") return finish(unknownReasonOf(firstRobots.got.reason));
  origin = originOf(firstRobots.got.url, origin);
  useRobots(firstRobots, hostOf(origin, host));
  // 등록한(출발) 호스트의 robots.txt 를 거절당했으면 그 까닭. 첫 화면이 다른 호스트로 넘어가도 잊지 않는다.
  const departRefused = sheet.refused;
  allowHop = allowedForUs;
  // 등록한 주소의 첫 화면("/")이 구글봇에게 막혀 있다. 첫 화면을 읽지 못하고 끝나도 이 판정은 남는다.
  const rootShut = !googleAllows("/");
  if (rootShut) verdicts.set("검색 허용", bad("검색 허용", "noindex", "robots.txt"));

  /* 2) 첫 화면 */
  const homeUrl = new URL(`${origin}/`);
  if (!allowedForUs(homeUrl)) return finish("robots");
  const homeGot = await politeGet(homeUrl.href);
  const homeDoc = homeGot.text && homeGot.contentType === "text/html" ? safeReadHtml(homeGot.text) : null;
  if (homeGot.reason === "http_403" || homeGot.reason === "http_429" || looksBlocked(homeGot, homeDoc)) {
    verdicts.set("접속", bad("접속", "access_blocked", HOME_NAME));
    return finish("blocked");
  }
  if (!homeGot.ok) return finish(unknownReasonOf(homeGot.reason)); // 잠깐 아픈 것을 고장이라고 하지 않는다
  const homeOdd = oddScreen(homeDoc);
  if (homeOdd) return finish(homeOdd); // 본래 화면이 아닐 수 있다. 막혔다고도 정상이라고도 하지 않는다
  verdicts.set("접속", good("접속"));
  origin = originOf(homeGot.url, origin);
  const homeFinal = new URL(homeGot.url);
  const finalPath = `${homeFinal.pathname}${homeFinal.search}`;

  /* 2-1) 첫 화면이 같은 홈페이지의 다른 호스트(www 유무 등)로 넘어갔다 → 도착한 호스트의 robots.txt */
  if (homeFinal.hostname !== sheet.host) {
    const arrival = await readRobots(homeFinal.origin);
    // 등록한 호스트의 규칙으로 내린 판정은 접는다. 도착한 호스트의 규칙으로 다시 본다.
    verdicts.delete("검색 허용");
    // 도착한 호스트의 robots.txt 를 읽지 못했다. 그 호스트의 화면으로는 아무것도 단정하지 않는다.
    if (arrival.state === "unreadable") return finish(unknownReasonOf(arrival.got.reason));
    useRobots(arrival, homeFinal.hostname);
    if (!allowedForUs(homeFinal)) {
      // 도착한 호스트가 우리에게 첫 화면을 막았다. 이미 받은 글은 쓰지 않는다.
      if (!googleAllows(finalPath)) verdicts.set("검색 허용", bad("검색 허용", "noindex", "robots.txt"));
      return finish("robots");
    }
  }
  siteHost = homeFinal.hostname;
  // 이제부터는 도착한 호스트 안에서만 움직인다(다른 호스트의 robots.txt 는 읽지 않았다).
  allowHop = (url) => url.hostname === sheet.host && allowedForUs(url);
  if (!homeDoc) return finish("unreadable");

  const makePage = (url, doc, anchorText, homeTitle) => {
    const isHome = pages.length === 0;
    let canonicalElsewhere = false;
    if (doc.canonical) {
      const canonical = siteUrl(doc.canonical, url);
      canonicalElsewhere = !canonical || pageKeyOf(canonical) !== pageKeyOf(url);
    }
    return {
      url: url.href,
      name: isHome ? HOME_NAME : nameOfPage(url, anchorText, doc, homeTitle),
      ok: true,
      reason: null,
      doc,
      jsonLd: readJsonLd(doc.jsonLd),
      thin: doc.textLength < THIN_TEXT || doc.metaRefresh,
      noindex: metaNoindex(doc.metaRobots),
      canonicalElsewhere,
      pathKey: pathKeyOf(url),
    };
  };
  const home = makePage(homeFinal, homeDoc, "", "");
  pages.push(home);

  /* 검색 허용 */
  {
    const key = "검색 허용";
    if (!googleAllows(finalPath)) {
      verdicts.set(key, bad(key, "noindex", "robots.txt")); // 구글봇이 도착하는 첫 화면 주소가 막혀 있다
    } else if (headerNoindex(homeGot.robotsTag) || home.noindex) {
      verdicts.set(key, bad(key, "noindex", HOME_NAME));
    } else if (rootShut) {
      verdicts.set(key, unknown(key, "manual")); // 등록한 주소의 "/" 는 막혔는데 도착한 주소는 열려 있다: 사람이 본다
    } else if (sheet.refused || departRefused) {
      // robots.txt 를 거절당했다(401·403 등). 구글봇에게 무엇을 주는지 모른다. 도착한 호스트의 규칙이
      // 허용이어도, 출발 주소의 규칙을 확인하지 못했으면 정상이라고 하지 않는다.
      verdicts.set(key, unknown(key, sheet.refused || departRefused));
    } else {
      verdicts.set(key, good(key));
    }
  }

  /* 3) 사이트맵 */
  const sitemapUrls = [];
  {
    const key = "사이트맵";
    // '없음'은 robots.txt 에 Sitemap 줄이 하나도 없고(robots.txt 가 없거나, 읽었는데 그 줄이 없음)
    // 아래 자리들이 모두 404 일 때만 말한다. 단정할 수 없는 까닭이 있으면 unsure 에 채운다.
    let unsure = sheet.refused ? "manual" : "";
    const standard = new URL(`${origin}/sitemap.xml`);
    const candidates = [];
    // 사이트맵 파일의 주소(robots.txt 의 Sitemap 줄, 색인 파일 안의 주소)는 적힌 그대로만 다룬다.
    // robots.txt 를 읽은 바로 그 호스트의 https 주소일 때만 읽는다. www 유무만 다른 호스트라도
    // 주소를 바꿔 읽지 않는다(다른 파일일 수 있다) — 읽지 않은 채 '자동으로 판단하지 못함'으로 둔다.
    const declared = (raw, base) => {
      let url;
      try {
        url = new URL(String(raw ?? "").trim(), base);
      } catch {
        return null;
      }
      if (url.protocol !== "https:" || url.port || url.username || url.password) return null;
      if (url.hostname !== sheet.host) return null;
      url.hash = "";
      return url;
    };
    for (const line of sheet.sitemaps) {
      unsure = "manual"; // 사이트맵을 따로 적어 둔 홈페이지다. 그 주소가 안 열려도 '없음'이라고 하지 않는다
      const url = declared(line, origin);
      if (url && !candidates.length) candidates.push(url); // 읽을 수 있는 첫 줄만 읽는다
    }
    if (!candidates.some((item) => item.href === standard.href)) candidates.push(standard);
    // 흔한 다른 자리. 앞의 자리가 모두 404 일 때만 한 번씩 물어본다.
    const others = ["/sitemap_index.xml", "/sitemap-index.xml"]
      .map((path) => new URL(`${origin}${path}`))
      .filter((url) => !candidates.some((item) => item.href === url.href));
    // 한 곳을 읽어 본다 → { state: 'ok' | 'missing' | 'doubt', reason, urls }
    const readAt = async (candidate) => {
      const got = await politeGet(candidate.href);
      if (got.reason === "http_404" || got.reason === "http_410") return { state: "missing" };
      if (!got.ok) return { state: "doubt", reason: unknownReasonOf(got.reason) };
      let map = readSitemap(got.text);
      if (map.kind === "index") {
        // 색인 파일: 지금 읽는 호스트에 있는 첫 파일 하나만 더 읽는다(주소는 적힌 그대로).
        const child = map.locs.map((loc) => declared(loc, candidate)).find((url) => url && allowedForUs(url));
        if (!child) return { state: "doubt", reason: "manual" };
        const childGot = await politeGet(child.href);
        if (!childGot.ok) return { state: "doubt", reason: unknownReasonOf(childGot.reason) };
        map = readSitemap(childGot.text);
      }
      // 200 이지만 사이트맵 꼴이 아니다(없는 쪽 안내 화면일 수 있다)
      if (map.kind !== "urlset") return { state: "doubt", reason: "unreadable" };
      const inside = map.locs.map((loc) => siteUrl(loc, candidate)).filter(Boolean);
      // 주소가 없거나 전부 다른 홈페이지 주소다
      if (!inside.length) return { state: "doubt", reason: "manual" };
      return { state: "ok", urls: inside.slice(0, 500) };
    };
    let found = false;
    let missing = false;
    let doubt = "";
    for (const candidate of [...candidates, ...others]) {
      if (doubt && others.includes(candidate)) break; // 앞에서 이미 '모름'이면 더 묻지 않는다
      if (!allowedForUs(candidate)) {
        unsure ||= "robots";
        continue;
      }
      const outcome = await readAt(candidate);
      if (outcome.state === "ok") {
        sitemapUrls.push(...outcome.urls);
        found = true;
        break;
      }
      if (outcome.state === "missing") {
        missing = true;
        continue;
      }
      doubt ||= outcome.reason;
      // 홈페이지가 아프거나 막기 시작했으면 다른 주소를 더 두드리지 않는다.
      if (["slow", "server", "connect", "blocked", "skipped"].includes(outcome.reason)) break;
    }
    if (found) verdicts.set(key, good(key));
    else if (doubt) verdicts.set(key, unknown(key, doubt));
    else if (missing && !unsure) verdicts.set(key, bad(key, "sitemap_missing"));
    else verdicts.set(key, unknown(key, unsure || "skipped"));
  }

  /* 4) 읽을 쪽 고르기 */
  const homeKey = pageKeyOf(homeFinal);
  const seen = new Set([homeKey]);
  const tiers = [[], [], [], []]; // 질문 쪽 → 첫 화면 메뉴 → 사이트맵 → 물음표가 붙은 주소
  const consider = (url, anchorText, fromHome) => {
    if (!url || isHomePath(url) || SKIP_EXTENSION.test(url.pathname)) return;
    const first = (url.pathname.split("/").filter(Boolean)[0] || "").toLowerCase();
    if (SKIP_FIRST_SEGMENT.has(first) || (first === "order" && url.pathname.split("/").filter(Boolean).length > 1)) return;
    if (anchorText && SKIP_ANCHOR.test(anchorText)) return;
    if (!allowedForUs(url)) return; // robots.txt 가 막은 쪽은 읽지 않는다
    const key = pageKeyOf(url);
    if (seen.has(key)) return;
    seen.add(key);
    const candidate = { url, key, anchorText };
    if (FAQ_HINT.test(safeDecode(url.pathname)) || FAQ_HINT.test(anchorText || "")) tiers[0].push(candidate);
    else if (url.search) tiers[3].push(candidate);
    else tiers[fromHome ? 1 : 2].push(candidate);
  };
  const linkBase = siteUrl(homeDoc.baseHref || homeFinal.href, homeFinal) || homeFinal;
  for (const link of homeDoc.links) {
    if (link.nofollow || /^(#|javascript:|mailto:|tel:|sms:|data:)/i.test(link.href)) continue;
    consider(siteUrl(link.href, linkBase), link.text, true);
  }
  for (const url of sitemapUrls) consider(url, "", false);

  /* 5) 쪽 읽기 */
  const queue = tiers.flat();
  const planned = Math.min(Math.max(0, maxPages - 1), queue.length); // 읽으려던 쪽 수(첫 화면 빼고)
  let unread = ""; // 읽으려던 쪽 가운데 읽지 못한 것이 있으면 그 까닭(첫 번째 것)
  let fetchedPages = 1;
  let failuresInRow = 0;
  for (const candidate of queue) {
    if (fetchedPages >= maxPages || !canRequest()) break;
    const got = await politeGet(candidate.url.href);
    if (got.reason === "budget") break;
    fetchedPages += 1;
    const screen = got.text && got.contentType === "text/html" ? safeReadHtml(got.text) : null;
    const doc = got.ok ? screen : null;
    // sure = 볼 화면이 없다는 것이 분명하다(없는 쪽·로그인 쪽·그림이나 파일·밖으로 넘어감·robots 가 막음).
    const failed = (reason, sure = false) => {
      if (!sure) unread ||= reason;
      pages.push({ url: candidate.url.href, name: nameOfPage(candidate.url, candidate.anchorText, null, ""), ok: false, reason, doc: null });
    };
    if (got.reason === "http_403" || got.reason === "http_429" || looksBlocked(got, screen)) {
      failed("blocked");
      break; // 막기 시작했다. 더 두드리지 않는다.
    }
    if (!got.ok) {
      failed(unknownReasonOf(got.reason), NO_SCREEN.has(got.reason) || (got.reason === "not_html" && !got.maybePage));
      failuresInRow += ["timeout", "http_5xx", "network", "dns", "tls"].includes(got.reason) ? 1 : 0;
      if (failuresInRow >= 2) break; // 홈페이지가 힘들어한다. 그만 읽는다.
      continue;
    }
    failuresInRow = 0;
    if (!doc) {
      // 글(text/plain)·xml 로 답했으면 화면이 아니다. html 인데 읽다 실패했으면 읽지 못한 것이다.
      failed("unreadable", got.contentType !== "text/html");
      continue;
    }
    const odd = oddScreen(doc);
    if (odd) {
      failed(odd);
      if (odd === "blocked") break;
      continue;
    }
    const finalUrl = new URL(got.url);
    const finalKey = pageKeyOf(finalUrl);
    if (finalKey !== candidate.key) {
      // 다른 주소로 넘어갔다. 이미 읽은 쪽(첫 화면 포함)이면 한 번만 센다.
      if (seen.has(finalKey)) continue;
      seen.add(finalKey);
    }
    pages.push(makePage(finalUrl, doc, candidate.anchorText, homeDoc.title));
  }
  // 시간 예산·요청 수 상한·중간에 멈춤으로 열어 보지도 못한 쪽이 남았다.
  if (fetchedPages - 1 < planned) unread ||= "skipped";

  /* 6) 판정 */
  verdicts.set("제목", titleVerdict(pages, home, unread));
  verdicts.set("큰 제목", h1Verdict(home));
  verdicts.set("검색용 정보", orgVerdict(home));
  verdicts.set("자주 묻는 질문", faqVerdict(pages, home, unread));
  return finish("unreadable");
}
