import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

// '검색·AI 노출' 화면 파일(public/mi-site-visibility.js · .css)을 글자로 읽어 지켜야 할 것을 검사한다.
// 브라우저는 쓰지 않는다. 목업과 똑같이 보이는지·눌렀을 때의 동작은 tools/site-visibility-harness/ 로 본다.
const read = (file) => fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
const script = read("public/mi-site-visibility.js");
const css = read("public/mi-site-visibility.css");
const admin = read("src/pages/admin.html");

const withoutComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, "");
// 문자열 안 글자만: '…' · "…" · `…`
const literals = [...script.matchAll(/'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"/g)].map((match) => match[1] ?? match[2] ?? "");
// 화면에 찍히는 글(개발자에게 던지는 mount 오류 글은 뺀다)
const screenTexts = literals.filter((text) => /[가-힣]/.test(text) && !text.startsWith("MomentSiteVisibility.mount"));

// 최상위 블록을 (머리, 본문)으로 나눈다. @media · @container 안도 따라 들어간다.
function rules(text, out = []) {
  let index = 0;
  let start = 0;
  while (index < text.length) {
    const char = text[index];
    if (char === '"' || char === "'") {
      index = text.indexOf(char, index + 1) + 1;
      continue;
    }
    if (char === "{") {
      let depth = 1;
      let end = index + 1;
      while (end < text.length && depth) {
        depth += (text[end] === "{") - (text[end] === "}");
        end += 1;
      }
      const head = text.slice(start, index).trim();
      const body = text.slice(index + 1, end - 1);
      if (/^@(media|container|supports)\b/.test(head)) rules(body, out);
      else if (!head.startsWith("@")) out.push({ head, body });
      index = end;
      start = end;
      continue;
    }
    index += 1;
  }
  return out;
}
function selectorsOf(head) {
  const out = [];
  let depth = 0;
  let current = "";
  for (const char of head) {
    depth += (char === "(" || char === "[") - (char === ")" || char === "]");
    if (char === "," && depth === 0) {
      out.push(current.trim());
      current = "";
    } else current += char;
  }
  out.push(current.trim());
  return out.filter(Boolean);
}
const cssRules = rules(withoutComments(css));

test("화면 글자는 textContent 로만 넣는다", () => {
  for (const banned of ["innerHTML", "outerHTML", "insertAdjacentHTML", "document.write", "DOMParser", "createContextualFragment", "eval(", "new Function"]) {
    assert.equal(script.includes(banned), false, `${banned} 를 쓰지 않는다`);
  }
  assert.ok(script.includes("node.textContent = text"));
});

test("색 숫자는 --sa-* 정의 줄에만 있고 12개 이하다", () => {
  const hex = /#[0-9a-fA-F]{3,8}\b/;
  const definitions = css.split("\n").filter((line) => /^\s*--sa-[\w-]+\s*:\s*#[0-9a-fA-F]{3,8}\s*;/.test(line));
  assert.ok(definitions.length >= 1 && definitions.length <= 12, `색 변수 ${definitions.length}개`);
  const others = css.split("\n").filter((line) => !/^\s*--sa-[\w-]+\s*:/.test(line) && (hex.test(line) || /\b(rgba?|hsla?)\(/.test(line)));
  assert.deepEqual(others, [], "정의 줄 밖에는 색 숫자가 없다");
  assert.equal(hex.test(script.replace(/#(sa|mi)-[\w-]+/g, "")), false, "스크립트에도 색 숫자가 없다");
  // 색 변수는 뿌리에서만 정한다
  for (const { head, body } of cssRules) {
    if (/--sa-[\w-]+\s*:\s*#/.test(body)) assert.equal(head, ".mi-site-visibility", `색 변수는 뿌리에서만 정의: ${head}`);
  }
});

test("CSS 선택자는 모두 화면 뿌리(.mi-site-visibility) 아래다", () => {
  assert.ok(cssRules.length > 300, `규칙 ${cssRules.length}개`);
  const prefixes = [".mi-site-visibility", "div:where(.mi-site-visibility)", "#mi-admin div:where(.mi-site-visibility)"];
  for (const { head } of cssRules) {
    for (const selector of selectorsOf(head)) {
      const prefix = prefixes.find((item) => selector === item || selector.startsWith(`${item} `));
      assert.ok(prefix, `뿌리 밖 선택자: ${selector}`);
      // 뿌리 자체를 고치는 규칙은 변수·아래 여백뿐이다. 다른 화면의 클래스에는 뿌리 없이 닿지 않는다.
      assert.equal(/(^|,)\s*(html|body|:root|\*)\s*($|[,{])/.test(selector), false, selector);
    }
  }
  // 목업의 틀(옆 메뉴 · 권한 띠 · 상담 단추 · 위쪽 띠 · 새 틀)을 고치는 규칙은 옮기지 않았다
  for (const shell of [".mi-side", ".mi-nav", ".mi-mode-strip", ".mi-kakao", ".mi-auth-panel", ".mi-brand", ".mi-app", ".mi-main", ".mi-wrap", ".mi-view", "sa-new-shell", "sa-prototype", "#sa-stage", "#mi-clean"]) {
    assert.equal(withoutComments(css).includes(shell), false, `${shell} 규칙이 없어야 한다`);
  }
  assert.equal(/@import|@font-face|url\(/.test(css), false, "바깥 파일을 부르지 않는다(시스템 글꼴)");
});

test("전역은 MomentSiteVisibility 하나뿐이다", () => {
  const window = {};
  vm.runInContext(script, vm.createContext({ window }));
  assert.deepEqual(Object.keys(window), ["MomentSiteVisibility"]);
  assert.deepEqual(Object.keys(window.MomentSiteVisibility), ["mount"]);
  assert.equal(typeof window.MomentSiteVisibility.mount, "function");
  assert.deepEqual([...script.matchAll(/\bwindow\.([A-Za-z_$][\w$]*)\s*=(?!=)/g)].map((match) => match[1]), ["MomentSiteVisibility"]);
  assert.equal(/\b(globalThis|self|top|parent)\.[\w$]+\s*=(?!=)/.test(script), false);
  assert.throws(() => window.MomentSiteVisibility.mount(null, { fetch() {} }), /host/);
  assert.throws(() => window.MomentSiteVisibility.mount({}, {}), /fetch/);
});

test("서버 주소는 /api/site-visibility 하나이고, mount 로 받은 fetch 만 쓴다", () => {
  assert.deepEqual([...script.matchAll(/["'`](\/api\/[^"'`]*)["'`]/g)].map((match) => match[1]), ["/api/site-visibility"]);
  assert.deepEqual(script.match(/https?:\/\/[A-Za-z0-9][^'"\s]*/g), ["http://www.w3.org/2000/svg"], "바깥 주소가 없다(SVG 이름공간만)");
  assert.equal(/(?<![.\w$])fetch\s*\(/.test(script), false, "fetch 를 직접 부르지 않는다");
  for (const banned of ["window.fetch", "globalThis.fetch", "XMLHttpRequest", "sendBeacon", "WebSocket", "EventSource", "import("]) {
    assert.equal(script.includes(banned), false, banned);
  }
  assert.equal([...script.matchAll(/options\.fetch/g)].length, 1);
  assert.ok(script.includes("const response = await request(API, init);"));
  assert.equal([...script.matchAll(/\brequest\(/g)].length, 1, "서버에 묻는 곳은 한 군데(call)뿐이다");
});

test("보내는 동작은 명세 3장의 것과 같고, 오래 걸리는 것은 120초를 기다린다", () => {
  const sent = new Set([...script.matchAll(/(?:post|submitTo|ask)\(\s*(?:restore \? )?'([a-z-]+)'(?: : '([a-z-]+)')?/g)].flatMap((match) => [match[1], match[2]]).filter(Boolean));
  assert.deepEqual([...sent].sort(), ["add", "address", "auto-setup", "check-exclude", "check-restore", "connect", "erase", "hide", "log-delete", "logs-save", "match", "pause", "publish",
    "questions-save", "recheck", "recollect", "resume", "work-delete", "work-save"]);
  // 챗GPT·제미나이 매일 묻기(2026-12-27): 찾는 이름·질문 저장(auto-setup), 켜기·끄기(auto-on · auto-off)
  assert.ok(script.includes("await post(enable ? 'auto-on' : 'auto-off', { id: c.id }, trigger)"));
  assert.ok(script.includes("await post('auto-setup', payload, save)"));
  assert.ok(script.includes("const LONG_WAIT_MS = 120000;"));
  assert.ok(script.includes("long ? LONG_WAIT_MS : 0"));
  assert.ok(script.includes("await post('recheck', { id: c.id }, b, true)"));
  assert.ok(script.includes("await post(action, { id: c.id }, b, true)"), "연결 확인 · 다시 수집");
  assert.ok(script.includes("await ask('connect', c, b, '확인 중')") && script.includes("await ask('recollect', c, b, '수집 중')"));
  // 두 번 저장 막기: 저장 중에는 다른 저장을 받지 않고 누른 단추를 잠근다
  assert.ok(script.includes("if (saving || destroyed) return null;"));
  assert.ok(script.includes("b.disabled = true;"));
});

test("주소의 # 은 바꾸지 않고 history.state 로만 이동한다", () => {
  assert.equal(/location\.(hash|href|search|pathname)\s*=(?!=)/.test(script), false);
  for (const banned of ["location.assign", "location.replace", "replaceState", "'#/", '"#/', "hashchange", "document.title"]) {
    assert.equal(script.includes(banned), false, banned);
  }
  const pushes = [...script.matchAll(/history\.pushState\(([^;]*)\);/g)].map((match) => match[1]);
  // 탭(구글 검색 · 챗GPT·제미나이)을 바꾼 것도 한 칸으로 쌓는다. 모두 stamp() 를 거친다(남의 history.state 를 지우지 않는다).
  assert.deepEqual(pushes, ["stamp(view), ''", "stamp({ mode, id: id || '', tab }), ''", "stamp(view), '', shownUrl"]);
  assert.ok(script.includes("window.addEventListener('popstate', onPop);"));
});

test("destroy 는 붙인 것을 걷는다", () => {
  const start = script.indexOf("function destroy()");
  const body = script.slice(start, script.indexOf("return { show, destroy };", start));
  for (const [added, removed] of [
    ["window.addEventListener('popstate', onPop)", "window.removeEventListener('popstate', onPop)"],
    ["window.addEventListener('resize', onResize)", "window.removeEventListener('resize', onResize)"],
    ["window.addEventListener('beforeunload', onUnload)", "window.removeEventListener('beforeunload', onUnload)"],
    ["document.addEventListener('click', onMenuClick)", "document.removeEventListener('click', onMenuClick)"],
  ]) {
    assert.ok(script.includes(added), added);
    assert.ok(body.includes(removed), removed);
  }
  for (const cleanup of ["watcher?.disconnect()", "clearTimeout(id)", "dialog.close()", "discard.close()", "syncLock()", "root.remove()"]) assert.ok(body.includes(cleanup), cleanup);
  // 타이머는 모두 later() 로 걸어 destroy 가 지울 수 있다. 창과 알림은 뿌리 안에 둔다.
  assert.equal([...script.matchAll(/\bsetTimeout\(/g)].length, 1);
  assert.equal(/\bsetInterval\(/.test(script), false);
  assert.ok(script.includes("root.append(page, dialog, discard, status);"));
});

test("1단계: 광고주에게 보이기·숨기기에 딸린 것은 stage.publicEnabled 가 켜질 때만 나온다", () => {
  assert.ok(script.includes("const publicOn = () => info.stage.publicEnabled === true;"));
  for (const gated of [
    "publicOn() && span(visibility(c), 'sa-visibility')",
    "if (publicOn() && numbers(c)) {",
    "publicOn() && pub.label",
    "publicOn() && hide.label",
    "if (publicOn() && !w.pub) edit.append(span('내부용', 'sa-internal'));",
    "if (kind === 'publish' && (!publicOn() || !numbers(c) || c.open)) return;",
  ]) assert.ok(script.includes(gated), gated);
  assert.ok(script.includes("[OURS, '우리 홈페이지']"), "추가 창 맨 위 선택지");
  assert.ok(script.includes("terms.hidden = ours();"), "우리 홈페이지는 동의 체크를 숨긴다");
  assert.ok(script.includes("span('광고주 화면 미리보기', 'sa-muted')"));
});

test("쓰지 않기로 한 말이 없다", () => {
  for (const word of ["추적", "보장", "국내 최초", "AI 순위", "종합 점수"]) {
    assert.equal(script.includes(word), false, `스크립트: ${word}`);
    assert.equal(css.includes(word), false, `CSS: ${word}`);
  }
});

test("10판: 뭉뚱그린 이름과 옛 꼬리표가 남아 있지 않다", () => {
  // 숫자마다 '지면 → 서비스 이름'이 읽혀야 한다. 대표가 헷갈린 말(자동 · 많이 나온 검색어 · 구글 AI)을 되돌리지 않는다.
  for (const text of screenTexts) {
    assert.equal(/그중 AI(?! 개요·AI 모드)/.test(text), false, `뭉뚱그린 말: ${text}`);
    assert.equal(/구글 AI(?! 개요)/.test(text), false, `뭉뚱그린 말: ${text}`);
    assert.equal(/앞 \d+일 대비|검색·AI 성과|홈페이지별 노출/.test(text), false, text);
    for (const gone of ["구글 AI 답변", "AI 답변에 나온 기록", "AI에게 직접 물어본 기록", "AI 답변 기록하기", "AI 답변 고치기", "자동으로 재지 않음", "많이 나온 검색어", "구글에서", "애널리틱스 연결 전"]) {
      assert.equal(text.includes(gone), false, `없앤 말: ${gone}`);
    }
  }
  // 꼬리표는 숫자가 나온 곳의 이름이다. '자동'·'직접' 꼬리표는 없다.
  assert.equal(literals.includes("자동") || literals.includes("직접"), false);
  assert.ok(script.includes("sourceTag('서치콘솔')"));
  // 애널리틱스 연결이 생기기 전까지 'AI 에서 온 방문'은 화면에 칸을 두지 않는다(빈칸·끝이 없는 단추를 두지 않는다). 사용 방법에만 한 줄 있다.
  assert.equal(script.includes("sa-connect-visits"), false);
  assert.ok(script.includes("[visitsName, 'AI 서비스의 답변에서 링크를 눌러 홈페이지로 들어온 횟수 · 준비 중']"));
  assert.equal(/openDialog\('analytics'/.test(script), false);
  assert.equal(screenTexts.some((text) => text.includes("애널리틱스")), false);
  // 기능 이름(메뉴 · 목록 제목 · 공개 확인 창)은 그대로 '검색·AI 노출'이다.
  assert.ok(literals.includes("검색·AI 노출"));
  // 직접 확인 기록은 기본으로 접혀 있다(details 에 open 을 주지 않는다).
  assert.ok(script.includes("panel(group('details', 'sa-fold sa-record', summary, tools, answers(c)))"));
});

test("화면 글은 목업의 글 그대로다(표본) · 영어 낱말과 어려운 말을 늘리지 않는다", () => {
  const mock = [
    "검색·AI 노출", "홈페이지 추가", "등록한 홈페이지가 없습니다", "확인할 곳", "확인할 곳이 없습니다",
    "이번 주 기록 전", "노출 급감", "점검 전", "연결 방법", "연결 상태", "구글 검색", "구글 AI 개요·AI 모드", "그중 AI 개요·AI 모드", "서치콘솔", "자료 없음", "작업일", "작업한 날", "수집 못 함", "아직 받지 못한 날", "등록 전",
    "작업한 날입니다. 오르내린 이유가 아닐 수 있습니다.", "구글 자료 없음", "변화 없음", "사람들이 구글에 검색한 말", "많이 나온 쪽", "질문 내용은 구글이 제공하지 않습니다", "AI 에서 온 방문", "그 밖", "더 보기", "접기",
    "홈페이지 점검", "첫 점검은 내일 아침", "다시 점검", "직접 확인 기록", "직접 확인 기록 고치기", "기록 없음", "최근 4주", "기록하기", "아직 직접 물어본 기록이 없습니다.", "아직 안 물어봄",
    "– 이름과 출처 모두 없음", "작업 기록", "작업 추가", "날짜 지남", "예정", "한 일", "완료하기", "아직 등록한 작업이 없습니다.", "구글 권한을 기다리고 있습니다",
    "구글에 등록된 주소와 다릅니다", "우리가 적은 주소", "구글에 등록된 주소", "구글 주소로 바꾸기", "수집을 멈췄습니다", "광고주 화면 보기", "연결 확인", "다시 수집", "다시 연결",
    "더보기", "목록", "저장하지 않은 기록이 있습니다", "계속 적기", "버리기", "저장하고 다음 AI", "질문 고치기", "물어본 질문을 골라 주세요", "이미 저장된 기록입니다.",
    "안 물음", "안 나옴", "이름 나옴", "출처로 쓰임", "출처 주소", "최대 5개 · 질문을 빼도 지난 기록은 남습니다.", "같은 질문은 한 번만 넣어 주세요.", "기록을 고쳤습니다.", "기록을 지웠습니다.",
    "이 질문의 이날 기록만 지울까요?", "끝낸 일", "확인 주소(선택)", "홈페이지 주소를 확인해 주세요.", "작업 기록에서 지울까요?", "주소 고치기", "기록 지우기", "사용 방법", "연결 끊기",
    "수집만 멈추고 기록은 남습니다", "계약이 끝나 자료를 지우려면 [기록 지우기]를 쓰세요", "되돌릴 수 없습니다", "연결 정보와 쌓인 기록을 지웁니다. 실제 홈페이지는 그대로입니다.",
    "광고주 이름을 그대로 입력하세요", "남아 있는 기록에서 수집을 다시 시작합니다.", "대행사 구글 계정을 사용자로 추가", "구글 서치콘솔에서 홈페이지 선택", "설정에서 사용자 및 권한 열기",
    "권한은 '제한됨'이면 됩니다", "광고주에게 알리고 동의를 받았습니다", "수집·이용·보관 안내", "이대로 추가", "숫자 IP와 localhost 같은 내부 주소는 등록할 수 없습니다.",
    "네이버 계열 주소는 등록할 수 없습니다.", "아직 구글 권한이 없습니다", "연결된 뒤에 볼 수 있습니다", "저희가 AI에 직접 물어본 결과", "최근 한 일", "다음 할 일", "새 일정이 정해지면 여기에 표시됩니다.",
    "일정 잡는 중", "일정 다시 잡는 중",
    "챗GPT·퍼플렉시티 · 자동으로 묻는 것은 유료라 하지 않음", "제미나이 · 구글 약관의 분석 제한", "네이버 AI 브리핑 · 공식 연결 못 찾음",
  ];
  for (const text of mock) assert.ok(literals.includes(text), `목업의 글이 그대로 있어야 한다: ${text}`);
  // 목업의 알림 글(조립하는 것)
  for (const piece of ["'를 저장했습니다.'", "'를 지웠습니다.'", "' 항목을 복원했습니다.' : ' 항목을 제외했습니다.'", "'작업을 고쳤습니다.' : '작업을 추가했습니다.'", "'작업을 완료했습니다.'",
    "'수집을 멈췄습니다. 기록은 남아 있습니다.'", "'다시 연결했습니다. 빠진 날은 다시 채웁니다.'", "'홈페이지를 추가했습니다.'", "'주소를 고쳤습니다.'", "' 숫자가 나오면 그래프에 표시됩니다'"]) {
    assert.ok(script.includes(piece), piece);
  }
  // 화면 글의 영어 낱말은 목업에 있던 것뿐이다
  const allowed = new Set(["AI", "IP", "localhost", "GPT", "p"]);
  const english = new Set(screenTexts.flatMap((text) => text.match(/[A-Za-z]{2,}|(?<=%)p/g) ?? []));
  assert.deepEqual([...english].filter((word) => !allowed.has(word)), []);
  // 목업이 쉬운 말로 바꿔 둔 낱말을 되돌리지 않는다(검색어 · 쪽 · 노출 · 클릭률 …)
  for (const word of ["키워드", "대시보드", "모니터링", "인덱싱", "크롤링", "트래픽", "임프레션", "퍼포먼스", "리포트", "인사이트", "최적화", "가시성", "색인", "제고", "극대화", "익일", "금일", "차주", "당사", "귀사"]) {
    assert.equal(screenTexts.some((text) => text.includes(word)), false, `어려운 말: ${word}`);
  }
  // 받는 동안·실패했을 때는 한 줄씩만
  assert.ok(literals.includes("가져오는 중") && literals.includes("불러오지 못했습니다") && literals.includes("다시 불러오기"));
});

test("매일 묻기(2026-12-27): 화면 글과 규칙이 서버와 맞는다", () => {
  for (const text of ["챗GPT·제미나이", "시작하기", "찾는 이름", "고치기", "끄기", "다시 켜기", "모으는 중", "시작 전", "꺼짐", "질문 없음", "충전하기", "자주 나온 업체", "출처로 많이 나온 사이트",
    "남은 금액이 3일 치입니다", "아직 받은 답이 없습니다.", "업체 이름 없이, 추천받는 질문으로", "바꾼 질문은 처음부터 다시 셉니다."]) {
    assert.ok(literals.includes(text), text);
  }
  // 7일이 차기 전에는 '모으는 중'(서버 COLLECTING_DAYS = 7)
  assert.ok(script.includes("const collecting = auto => auto.state === 'on' && auto.days < 7;"));
  // 찾는 이름을 정하기 전: 광고주 홈페이지는 광고주 이름, 우리 홈페이지는 비워 두고 먼저 적게 한다.
  assert.ok(script.includes("const aiNames = c => c.auto?.names?.length ? c.auto.names : c.clientId ? [c.name] : [];"));
  assert.ok(script.includes("found.length ? toggleAuto(c, true, e.currentTarget) : openDialog('setup', c)"));
  // 거절된 저장은 서버가 알려 준 칸(field)에 문구를 붙인다.
  assert.ok(script.includes("const target = result.field === 'names' ? names :"));
  // 챗GPT 와 제미나이를 더한 숫자·순위·점수는 만들지 않는다. 충전 금액 숫자도 싣지 않는다.
  for (const word of ["잔액", "종합", "등수"]) assert.equal(screenTexts.some((text) => text.includes(word)), false, word);
});

test("관리자 화면에 붙였다면: CSS 는 <style> 앞, 화면 자리 하나, mount 에는 miFetch 를 넘긴다", (t) => {
  if (!admin.includes("mi-site-visibility")) return t.skip("아직 admin.html 에 붙이지 않았다(통합 담당 몫)");
  const link = admin.indexOf('href="/mi-site-visibility.css');
  assert.ok(link > 0 && link < admin.indexOf("<style>"), "CSS 링크는 다른 모듈 CSS 와 같은 자리(<style> 앞)");
  assert.ok(admin.includes('<script src="/mi-site-visibility.js'));
  assert.equal([...admin.matchAll(/data-site-visibility-root><\/div>/g)].length, 1);
  assert.ok(/window\.MomentSiteVisibility\.mount\(host,\s*\{\s*fetch:\s*miFetch\b/.test(admin));
  // 화면 안 링크와 '같은 메뉴 다시 누르기'는 화면 자리를 감싼 구역의 id 를 쓴다(section#mi-admin-site-visibility).
  assert.ok(/<section class="mi-view" data-mi-admin-view="site-visibility" id="mi-admin-site-visibility"[^>]*>\s*<div data-site-visibility-root><\/div>/.test(admin));
  assert.ok(admin.includes('href="#mi-admin-site-visibility" data-mi-admin-screen="site-visibility"'));
  return undefined;
});
