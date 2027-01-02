/*!
 * 모먼트 인사이트 · 상품 SEO 화면 자리
 *
 * 상품 페이지를 읽고 점수를 내는 일은 모두 이 크롬에 깔린 확장('모먼트 상품 SEO 확인')이 한다.
 * 이 파일은 그 확장의 화면을 끼울 자리를 내주고, 확장이 없거나 끊겼을 때만 안내를 보인다.
 * 상품 정보·점수·광고 자료는 이 페이지로 넘어오지 않는다. 주고받는 것은 아래 신호뿐이다.
 * 순위는 쇼핑 순위 화면이 이미 불러 둔 것(MiRankBoard.seriesOf)을 그대로 넘긴다. 새로 부르거나 재지 않는다.
 *
 *   이 페이지 → 확장     open     화면을 끼워 달라(자리: [data-product-seo-slot])
 *   확장 → 이 페이지     here     확장이 이 페이지에 붙었다(화면보다 늦게 붙었을 때 다시 부르라는 뜻)
 *   이 페이지 → 끼운 틀  layout   글이 놓일 왼쪽 자리와 폭 · 떠 있으면 답해 달라
 *   이 페이지 → 끼운 틀  ranks    상품번호마다의 30일 순위 · A4 에 적을 이름(바뀌었을 때만)
 *   끼운 틀 → 이 페이지  alive    화면이 떠 있다(version · fresh 막 다 그렸다)
 *   끼운 틀 → 이 페이지  updating 확장이 새 판으로 다시 켜진다(이 틀은 곧 닫힌다)
 */
(function () {
  "use strict";

  var OPEN = "mi-product-seo:open";
  var HERE = "mi-product-seo:here";
  var LAYOUT = "mi-product-seo:layout";
  var ALIVE = "mi-product-seo:alive";
  var UPDATING = "mi-product-seo:updating";
  var RANKS = "mi-product-seo:ranks";
  // 확장이 이 페이지에 붙는 때가 화면보다 늦을 수 있어, 이만큼 되풀이해 부른 뒤에야 '없다'고 말한다.
  var CALL_EVERY_MS = 250;
  var CALLS = 8;
  // 처음 뜰 때(잰 기록과 광고 자료를 읽는다)와, 떠 있는 화면에 물었을 때 답을 기다리는 시간
  var START_MS = 10000;
  var ANSWER_MS = 4000;
  // 보고 있는 동안 떠 있는지 묻는 간격. 다른 창에서 확장이 다시 켜지면 이 틀만 조용히 죽어 있기 때문이다.
  var PULSE_MS = 10000;
  // 새 판으로 바뀐다는 신호가 온 뒤 실제로 바뀔 때까지. 그 전에는 '바뀌었다'고 말하지 않는다.
  var UPDATE_MS = 800;
  var NARROW = 900;
  // 화면 아래 '카카오톡 문의'와 같은 곳
  var CONTACT = "https://pf.kakao.com/_ixoLxfX";

  var NOTICES = {
    missing: {
      title: "상품 SEO 확장을 찾을 수 없어요",
      icon: "M3 5h5v-1a2.5 2.5 0 0 1 5 0v1h5v5h1.5a2.5 2.5 0 0 1 0 5H18v6h-5v-1.5a2.5 2.5 0 0 0-5 0V21H3v-6h1a2.5 2.5 0 0 0 0-5H3Z",
      installed: "이미 설치했다면",
      text: "크롬 오른쪽 위 퍼즐 단추 → 모먼트 상품 SEO 확인",
      action: "다시 확인",
      first: "설치 전이라면",
      request: "카카오톡으로 설치 파일을 요청해 주세요.",
      ask: "설치 파일 요청",
      example: "스마트스토어 상품 주소로 점수와 고칠 곳을 확인해요."
    },
    updated: {
      title: "상품 SEO가 새 판으로 바뀌었어요",
      icon: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM7.5 12l3 3 6-6",
      text: "이전 측정 기록은 그대로 있어요.",
      action: "새로 고침"
    },
    lost: {
      title: "상품 SEO 연결이 끊겼어요",
      icon: "M12 5l1.5-1.5a5 5 0 0 1 7 7L19 12M5 12l-1.5 1.5a5 5 0 0 0 7 7L12 19M3 3l18 18",
      text: "이전 측정 기록은 그대로 있어요.",
      action: "새로 고침"
    },
    narrow: {
      title: "PC 크롬에서 열어 주세요",
      icon: "M4 4h16a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM12 17v4m-4 0h8",
      text: "PC를 사용 중이라면 창을 넓혀 보세요.",
      action: ""
    }
  };

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function mount(host) {
    var state = "";
    var slot = null;
    var timer = 0;
    var waiting = false; // 답을 기다리는 중(이미 기다리고 있으면 기한을 다시 늘리지 않는다)
    var here = false; // 다른 화면을 보는 사이 확장이 붙었다
    var gone = false;
    var home = ""; // 떠 있는 틀의 주소(떠 있다고 알린 뒤에야 안다)
    var told = ""; // 마지막으로 넘긴 순위와 이름

    function frame() {
      return slot ? slot.querySelector("iframe") : null;
    }

    function stop() {
      window.clearTimeout(timer);
      timer = 0;
      waiting = false;
    }

    function notice(kind) {
      var words = NOTICES[kind];
      var svgNS = "http://www.w3.org/2000/svg";

      function icon(path) {
        var svg = document.createElementNS(svgNS, "svg");
        var line = document.createElementNS(svgNS, "path");
        svg.setAttribute("viewBox", "0 0 24 24");
        svg.setAttribute("aria-hidden", "true");
        line.setAttribute("d", path);
        svg.append(line);
        return svg;
      }

      // 결과 화면의 거치대와 점수를 쓴 고정 예시다. 실제 상품이나 측정 기록을 읽지 않는다.
      function example() {
        var figure = el("figure", "mi-product-seo-notice-example");
        var caption = el("figcaption", "", words.example);
        caption.prepend(el("span", "", "예시"));

        var stand = document.createElementNS(svgNS, "svg");
        stand.setAttribute("viewBox", "0 0 104 104");
        stand.setAttribute("aria-hidden", "true");
        function part(path, fill) {
          var shape = document.createElementNS(svgNS, "path");
          shape.setAttribute("d", path);
          shape.setAttribute("fill", fill);
          stand.append(shape);
        }
        part("M14 89a43 8 0 1 0 86 0 43 8 0 1 0-86 0", "var(--mi-gold)");
        part("M21 80v5a36 8 0 0 0 72 0v-5Z", "var(--mi-ink)");
        part("M21 80a36 8 0 1 0 72 0 36 8 0 1 0-72 0", "var(--sk-muted)");
        part("M35 80a22 5 0 1 1 44 0 22 5 0 1 1-44 0M58 47h15v33H58Z", "var(--mi-ink)");
        part("M58 48h4v32h-4Z", "var(--mi-muted)");
        part("M36 6h8a30 32 0 0 1 0 64h-8Z", "var(--mi-ink)");
        part("M8 38a28 32 0 1 0 56 0 28 32 0 1 0-56 0", "var(--sk-muted)");
        part("M10 38a26 30 0 1 0 52 0 26 30 0 1 0-52 0", "var(--mi-ink)");
        part("M17 36a19 22 0 1 0 38 0 19 22 0 1 0-38 0M19 36a17 20 0 1 1 34 0 17 20 0 1 1-34 0M35 60h2v4h-2Z", "var(--mi-line)");

        var info = el("div", "mi-product-seo-notice-product");
        var name = el("strong", "", "루미온 맥세이프 휴대폰거치대 ");
        name.append(el("s", "", "루미온 무료배송"));
        var score = el("div", "mi-product-seo-notice-score");
        var current = el("span", "", "상품 점수 ");
        var edited = el("span", "", "두 단어를 빼면 ");
        current.append(el("b", "", "81점"));
        edited.append(el("b", "", "89점"));
        score.append(current, edited);
        var bar = el("div", "mi-product-seo-notice-bar");
        bar.setAttribute("aria-hidden", "true");
        for (var i = 0; i < 10; i++) bar.append(el("span"));
        info.append(name, score, bar);
        figure.append(caption, stand, info);
        return figure;
      }

      var inside = Boolean(frame()) && document.activeElement === frame();
      stop();
      state = kind;
      var card = el("section", "mi-product-seo-notice");
      card.setAttribute("data-kind", kind);
      var copy = el("div", "mi-product-seo-notice-copy");
      copy.setAttribute("role", "status");
      var title = el("h2", "", words.title);
      title.prepend(icon(words.icon));
      // 두 사람(이미 설치한 사람·설치 전인 사람)의 할 일을 같은 칸으로 나란히 둔다: 누구 · 할 일 · 누를 것
      function step(who, text, control) {
        var row = el("div", "mi-product-seo-notice-step");
        var line = el("p", "", text);
        line.prepend(el("strong", "", who));
        row.append(line, control);
        return row;
      }
      copy.append(title);
      card.append(copy);
      var button = null;
      if (words.action) {
        button = el("button", "mi-product-seo-action", words.action);
        button.type = "button";
        button.prepend(icon("M20.5 10a8.5 8.5 0 1 0-.7 6M21 4v6h-6"));
        // 확장은 새로 고친 페이지에만 붙는다. 그래서 [다시 확인]도 새로 고침이다(주소에 화면 이름이 있어 이 화면으로 돌아온다).
        button.addEventListener("click", function () {
          window.location.reload();
        });
      }
      if (kind === "missing") {
        var contact = el("a", "mi-product-seo-action is-quiet", words.ask);
        contact.href = CONTACT;
        contact.target = "_blank";
        contact.rel = "noopener noreferrer";
        copy.append(step(words.installed, words.text, button), step(words.first, words.request, contact));
        card.append(example());
      } else {
        copy.append(el("p", "", words.text));
        if (button) card.append(button);
      }
      clear();
      if (slot) slot.hidden = true;
      card.setAttribute("data-product-seo-notice", "");
      host.prepend(card);
      // 끼운 화면 안에서 글을 적던 중이었으면 다음에 누를 것으로 옮긴다.
      if (inside && button) button.focus();
    }

    // 끼운 틀은 감추기만 하고 치우지 않는다. 늦게라도 답이 오면(뒤에 있던 탭은 느리다) 고치던 글까지 그대로 되살린다.
    function clear() {
      Array.prototype.slice.call(host.children).forEach(function (node) {
        if (node !== slot) node.remove();
      });
    }

    // 끼운 틀은 본문 칸을 꽉 채우고(굴림 막대가 창 끝에 오게), 글이 놓일 자리만 다른 화면의 본문과 맞춘다.
    function place() {
      var target = frame();
      var main = host.closest(".mi-main");
      if (!target || !target.contentWindow || !main || !host.offsetParent) return;
      var box = host.getBoundingClientRect();
      var edge = main.getBoundingClientRect();
      slot.style.margin = [edge.top - box.top, box.right - edge.right, 0, edge.left - box.left].map(function (size) {
        return Math.round(size) + "px";
      }).join(" ");
      slot.style.height = "calc(100dvh - " + Math.round(edge.top + window.scrollY) + "px)";
      // 확장의 주소를 이 페이지가 미리 알 수 없어 받는 곳을 정하지 않는다. 자리 숫자 두 개뿐이다.
      target.contentWindow.postMessage({ type: LAYOUT, left: Math.round(box.left - edge.left), width: Math.round(box.width) }, "*");
    }

    // 순위는 떠 있다고 알려 온 그 확장에만, 앞에 넘긴 것과 달라졌을 때만 넘긴다.
    function tellRanks() {
      var target = frame();
      var board = window.MiRankBoard;
      if (gone || state !== "open" || !home || !target || !board || !board.seriesOf) return;
      var ranks = board.seriesOf();
      var message = { type: RANKS, today: ranks ? ranks.today : "", products: ranks ? ranks.products : {}, sender: board.senderOf() };
      var text = JSON.stringify(message);
      if (text === told) return;
      told = text;
      target.contentWindow.postMessage(message, home);
    }

    function watched() {
      return !document.hidden && Boolean(host.offsetParent);
    }

    // 답을 기다린다. 보고 있지 않을 때는 시간이 고르지 않으므로 끊겼다고 정하지 않는다(다시 볼 때 새로 묻는다).
    function waitAnswer(ms) {
      if (waiting) return;
      stop();
      waiting = true;
      timer = window.setTimeout(function () {
        stop();
        if (watched()) notice("lost");
      }, ms);
    }

    function ask() {
      if (gone || state !== "open" || !watched()) return;
      place();
      waitAnswer(ANSWER_MS);
    }

    function call(left) {
      if (gone || state !== "opening") return;
      if (frame()) {
        waitAnswer(START_MS);
        return;
      }
      if (!left) {
        slot = null;
        notice("missing");
        return;
      }
      window.postMessage({ type: OPEN }, window.location.origin);
      timer = window.setTimeout(function () { call(left - 1); }, CALL_EVERY_MS);
    }

    function open() {
      stop();
      if (window.innerWidth < NARROW) {
        slot = null;
        notice("narrow");
        return;
      }
      state = "opening";
      here = false;
      slot = el("div", "mi-product-seo-slot");
      slot.setAttribute("data-product-seo-slot", "");
      host.replaceChildren(slot);
      call(CALLS);
    }

    function listen(event) {
      if (!event.data) return;
      if (event.source === window && event.data.type === HERE) {
        here = true;
        check();
        return;
      }
      var target = frame();
      if (!target || event.source !== target.contentWindow || String(event.origin).indexOf("chrome-extension://") !== 0) return;
      if (state === "updating" || state === "updated") return;
      if (event.data.type === ALIVE) {
        stop();
        state = "open";
        home = event.origin;
        if (event.data.fresh) {
          told = "";
          // 막 뜬 틀은 아직 자리를 모른다. 자리를 알리고, 그 답이 오면 보인다.
          ask();
          return;
        }
        clear();
        slot.hidden = false;
        slot.setAttribute("data-ready", "");
        tellRanks();
        timer = window.setTimeout(ask, PULSE_MS);
      } else if (event.data.type === UPDATING) {
        stop();
        state = "updating";
        timer = window.setTimeout(function () { notice("updated"); }, UPDATE_MS);
      }
    }

    // 이 화면으로 돌아왔을 때와 창 크기가 바뀌었을 때. 끊겼다고 했던 틀에도 한 번 더 물어, 답하면 되살린다.
    function check() {
      if (gone || !watched()) return;
      if (state === "open") ask();
      else if (state === "opening" && frame()) waitAnswer(START_MS);
      else if (state === "opening" && (here || !timer)) {
        here = false;
        stop();
        call(CALLS);
      } else if (state === "missing" && here) open();
      else if (state === "lost") place();
      else if (state === "narrow" && window.innerWidth >= NARROW) open();
    }

    function visible() {
      if (!document.hidden) check();
    }

    // 끼운 틀 안을 누른 것은 이 페이지에 전해지지 않는다. 열려 있던 계정 메뉴가 닫히도록 자리를 누른 것으로 친다.
    function entered() {
      window.setTimeout(function () {
        if (frame() && document.activeElement === frame()) host.click();
      }, 0);
    }

    window.addEventListener("message", listen);
    window.addEventListener("resize", check);
    window.addEventListener("blur", entered);
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("mi-rank-drawn", tellRanks);
    window.addEventListener("mi-share-name", tellRanks);

    return {
      show: function () {
        if (!state) open();
        else check();
      },
      destroy: function () {
        gone = true;
        stop();
        window.removeEventListener("message", listen);
        window.removeEventListener("resize", check);
        window.removeEventListener("blur", entered);
        document.removeEventListener("visibilitychange", visible);
        if (window.MiRankBoard && window.MiRankBoard.forget) window.MiRankBoard.forget();
        window.removeEventListener("mi-rank-drawn", tellRanks);
        window.removeEventListener("mi-share-name", tellRanks);
        host.replaceChildren();
      }
    };
  }

  window.MomentProductSeo = { mount: mount };
})();
