(() => {
  "use strict";

  // 피드가 한 칸에 쓴 원문에서 마지막 순위만 분리한다. 키워드 안의 숫자·화살표는 유지한다.
  function splitSwing(label) {
    if (label.childElementCount) return;
    const text = label.textContent;
    const suffix = text.match(/ \S+ → \S+위$/);
    if (!suffix) return;
    const keyword = document.createElement("strong");
    keyword.textContent = text.slice(0, suffix.index);
    const ranks = document.createElement("span");
    ranks.textContent = suffix[0];
    label.replaceChildren(keyword, ranks);
  }

  // 한 건에 한 줄씩 최대 두 줄. 각 줄에서 줄어드는 칸은 CSS가 폭에 맞춰 정한다.
  function watchStrip(strip) {
    const line = strip.querySelector(".sk-strip-line");
    const rest = line.querySelector(".sk-remainder");
    function fit() {
      const list = line.querySelector(".mi-home-ditem");
      const count = strip.querySelector("[data-home-schedule-count], [data-home-swing-count]");
      if (!list || !count) return;
      const swing = list.hasAttribute("data-home-swing-items");
      const populated = list.childElementCount > 0 && !list.querySelector(":scope > .mi-home-who:only-child");
      let rows = populated ? 1 : 0;
      for (const part of list.children) {
        if (part.matches(".mi-home-sep")) rows++;
        part.classList.toggle("sk-omitted", rows > 2);
        if (swing && rows <= 2 && part.matches("span:not([class])")) splitSwing(part);
      }
      list.classList.toggle("sk-clip", populated);
      list.classList.toggle("sk-wide-pair", swing && rows >= 2);
      // 일정 응답은 최대 네 건만 그린다. 나머지 건수는 머리글을 기준으로 센다.
      const reported = count.textContent.match(/([\d,]+)건\s*$/);
      const total = reported ? Number(reported[1].replaceAll(",", "")) : rows;
      const extra = total - Math.min(rows, 2);
      rest.hidden = !populated || extra <= 0;
      const text = rest.hidden ? "" : `외 ${extra}건`;
      if (rest.textContent !== text) rest.textContent = text;
    }
    // 로그아웃 때 개별 슬롯 자체도 교체된다. 외 N건을 쓴 변경은 다시 세지 않는다.
    new MutationObserver((records) => {
      if (records.some(({ target }) => !rest.contains(target))) fit();
    }).observe(strip, { childList: true, characterData: true, subtree: true });
    fit();
  }

  document.querySelectorAll("#mi-admin, #mi-clean").forEach((root) => {
    const side = root.querySelector(".mi-side");
    if (!side) return;

    const nav = side.querySelector(".mi-nav");
    const title = side.querySelector(".sk-title");
    const account = side.querySelector(".sk-account-toggle");
    const panel = side.querySelector(".mi-auth-panel");
    const more = side.querySelector(".sk-more");
    const mobileNav = more.closest("nav");
    const phone = window.matchMedia("(max-width: 760px)");
    const narrow = window.matchMedia("(max-width: 1099px)");
    const rail = side.querySelector(".sk-rail");
    const footer = rail.querySelector(".sk-foot");
    const main = root.querySelector(".mi-main");
    const shopping = mobileNav.querySelector('a[href$="-naver-rank-tracking"]');
    const related = mobileNav.querySelector('a[href$="-related-keywords"]');
    const other = mobileNav.querySelector("#sk-other");
    const rankTitle = other.querySelector(".sk-ranks .mi-nav-title");
    let open = null;

    // 링크와 이벤트는 한 벌로 유지하고, 키보드 순서도 실제 배치와 일치시킨다.
    function placeFooter() {
      if (narrow.matches) main.after(footer);
      else rail.append(footer);
    }
    function placeTabs() {
      if (phone.matches) {
        more.before(shopping);
        other.prepend(related);
      } else {
        more.before(related);
        rankTitle.after(shopping);
      }
    }
    if (narrow.matches) placeFooter();
    if (phone.matches) placeTabs();
    narrow.addEventListener("change", placeFooter);
    phone.addEventListener("change", placeTabs);

    function close(restoreFocus = false) {
      if (!open) return;
      const toggle = open;
      open = null;
      toggle.setAttribute("aria-expanded", "false");
      if (toggle === account) panel.hidden = true;
      else mobileNav.classList.remove("sk-expanded");
      if (restoreFocus) toggle.focus({ preventScroll: true });
    }

    for (const toggle of [account, more]) {
      toggle.addEventListener("click", () => {
        const expand = open !== toggle;
        close();
        if (!expand) return;
        open = toggle;
        toggle.setAttribute("aria-expanded", "true");
        if (toggle === account) panel.hidden = false;
        else {
          mobileNav.classList.add("sk-expanded");
          revealSelection();
        }
      });
    }

    function closeOutside(event) {
      if (!open) return;
      const container = open === account ? account.parentElement : mobileNav;
      if (!container.contains(event.target)) close();
    }

    document.addEventListener("click", closeOutside);
    document.addEventListener("focusin", closeOutside);
    document.addEventListener("keydown", (event) => {
      if (open && event.key === "Escape") {
        event.preventDefault();
        close(true);
      }
    });
    mobileNav.addEventListener("click", (event) => {
      if (open === more && event.target.closest("a")) close(!event.target.closest(".sk-primary"));
    });
    panel.addEventListener("click", (event) => {
      if (event.target.closest("button")) close();
    });

    root.querySelectorAll(".sk-home-strips .mi-home-strip").forEach(watchStrip);
    const rankStrip = root.querySelector("[data-home-rank-strip]");
    if (rankStrip) {
      const empty = rankStrip.querySelector(".sk-rank-empty");
      function syncRank() {
        const count = rankStrip.querySelector("[data-home-rank-count]");
        empty.hidden = !/^추적 키워드\s*0개$/.test(count?.textContent.trim());
      }
      new MutationObserver(syncRank).observe(rankStrip, { childList: true, characterData: true, subtree: true });
      syncRank();
    }

    const keyword = root.querySelector('[data-mi-admin-view="keyword"], [data-mi-view="keyword-tool"]');
    const market = keyword?.querySelector(".mi-market-status");
    if (market) {
      function syncChange() {
        market.classList.toggle("sk-down", market.textContent.trimStart().startsWith("▼"));
      }
      new MutationObserver(syncChange).observe(market, { childList: true, characterData: true, subtree: true });
      syncChange();
    }
    // 요약값은 조회와 입찰가 응답마다 textContent로 교체된다. 원문과 이동 링크는 유지한다.
    keyword?.querySelectorAll(".mi-kw-summary-row span[data-keyword-summary]").forEach((field) => {
      function highlightNumbers() {
        if (field.childElementCount || !/\d/.test(field.textContent)) return;
        const parts = field.textContent.split(/(\d+(?:,\d{3})*(?:\.\d+)?(?:월|대|위|원|회|%)?)/g);
        field.replaceChildren(...parts.map((part, index) => {
          if (index % 2 === 0) return part;
          const number = document.createElement("b");
          number.textContent = part;
          return number;
        }));
      }
      new MutationObserver(highlightNumbers).observe(field, { childList: true });
      highlightNumbers();
    });
    root.querySelectorAll(":is(#mi-admin-keyword, #mi-keyword-tool) :is(.mi-compare-wrap, .mi-related-table), [data-related-query] .mi-rq-scroll").forEach((table) => {
      const phoneOnly = table.matches(".mi-compare-wrap");
      function syncEdge() {
        const more = table.scrollWidth - table.clientWidth - table.scrollLeft > 1;
        table.classList.toggle("sk-scroll-right", more && (!phoneOnly || phone.matches));
      }
      table.addEventListener("scroll", syncEdge, { passive: true });
      new ResizeObserver(syncEdge).observe(table);
      new MutationObserver(syncEdge).observe(table, { childList: true, characterData: true, subtree: true });
    });

    // 체험 안내 원문은 그대로 두고 설명만 접는다.
    function prepareTrialBars() {
      for (const bar of root.querySelectorAll(".mi-view > [data-trial-bar]")) {
        const heading = bar.querySelector(":scope > strong");
        const text = bar.querySelector(":scope > .mi-trial-bar-desc");
        if (!heading || !text) continue;
        const details = document.createElement("details");
        const summary = document.createElement("summary");
        heading.before(details);
        summary.append(heading);
        details.append(summary, text);
      }
    }

    // 원래 계정 안내에서 표시값만 가져온다. 만료일과 체험 한도 판단은 기존 화면이 맡는다.
    const usage = side.querySelector(".sk-usage");
    if (usage) {
      const role = side.querySelector(".sk-role");
      const name = usage.querySelector(".sk-usage-name");
      const permission = panel.querySelector(".sk-permission");
      const value = usage.querySelector(".sk-usage-value");
      const client = root.querySelector('[data-mi-public="client"]');
      const plan = panel.querySelector("[data-mi-plan-line]");
      const quota = panel.querySelector("[data-trial-chip]");

      function syncUsage() {
        const locked = root.classList.contains("is-locked");
        const trial = !locked && root.classList.contains("is-trial");
        const label = locked ? "" : trial ? "체험" : client.textContent.trim();
        let detail = "";
        if (trial) {
          prepareTrialBars();
          detail = quota.textContent.trim().replace(/^체험 계정\s*·?\s*/, "").replace(/(?:키워드 )?조회 /, "");
        } else if (!locked && !plan.hidden) {
          detail = plan.textContent.trim().replace(/^이용 기간\s*·\s*/, "").split(/\s+[·(]/, 1)[0];
        }
        const warn = !trial && !!detail && plan.matches(".is-warn, .is-danger");
        if (warn && detail.startsWith("D-")) detail = "이용 기간 " + detail;
        const identity = trial ? "체험" : "광고주";
        for (const node of [role, permission]) if (node && node.textContent !== identity) node.textContent = identity;
        if (name.textContent !== label) name.textContent = label;
        if (value.textContent !== detail) value.textContent = detail;
        usage.classList.toggle("is-warn", warn);
        usage.hidden = !label && !detail;
      }

      const observer = new MutationObserver(syncUsage);
      observer.observe(root, { attributes: true, attributeFilter: ["class"] });
      for (const source of [client, plan, quota]) {
        observer.observe(source, {
          childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ["class", "hidden"]
        });
      }
      syncUsage();
    }

    // 고정 로고와 흐림을 제외한 영역만 쓴다. 메뉴 안에서만 이동해 본문 위치를 지킨다.
    function revealRailItem(target) {
      const item = target.getBoundingClientRect();
      const box = rail.getBoundingClientRect();
      const style = getComputedStyle(rail);
      const top = box.top + parseFloat(style.scrollPaddingTop);
      const bottom = box.bottom - parseFloat(style.scrollPaddingBottom);
      if (item.top < top) rail.scrollTop += item.top - top;
      else if (item.bottom > bottom) rail.scrollTop += item.bottom - bottom;
    }
    rail.addEventListener("focusin", (event) => {
      if (narrow.matches || event.target.closest(".sk-identity") || !event.target.matches(":focus-visible")) return;
      revealRailItem(event.target);
      syncMenuEdge();
    });

    const selectedLink = "a.is-active:not([hidden])";
    function revealSelection() {
      if (phone.matches && open !== more) return;
      const menu = phone.matches ? mobileNav : nav;
      const viewport = narrow.matches ? menu : rail;
      const active = menu.querySelector(selectedLink);
      if (!active?.getClientRects().length || !viewport.clientHeight) return;
      if (!narrow.matches) return revealRailItem(active);
      const item = active.getBoundingClientRect();
      const box = viewport.getBoundingClientRect();
      if (!phone.matches) {
        if (item.left < box.left) nav.scrollLeft += item.left - box.left - 24;
        else if (item.right > box.right) nav.scrollLeft += item.right - box.right + 24;
      } else {
        const top = more.closest(".sk-primary").getBoundingClientRect().bottom;
        if (active.closest(".sk-primary")) viewport.scrollTop = 0;
        else if (item.top < top + 8) viewport.scrollTop += item.top - top - 8;
        else if (item.bottom > box.bottom - 30) viewport.scrollTop += item.bottom - box.bottom + 30;
      }
    }
    function syncMenuEdge() {
      rail.classList.toggle("sk-more-above", !narrow.matches && rail.scrollTop > 0);
      for (const box of [rail, mobileNav]) {
        const visible = box === rail ? !narrow.matches : phone.matches && open === more;
        box.classList.toggle("sk-more-below", visible && box.scrollHeight - box.clientHeight - box.scrollTop > 1);
      }
    }
    rail.addEventListener("scroll", syncMenuEdge, { passive: true });
    mobileNav.addEventListener("scroll", syncMenuEdge, { passive: true });
    const menuResize = new ResizeObserver((changes) => {
      // 실험실을 펼쳐 메뉴 내용만 길어진 경우에는 사용자가 보고 있는 위치를 지킨다.
      const viewport = phone.matches ? mobileNav : narrow.matches ? nav : rail;
      if (changes.some(({ target }) => target === viewport)) revealSelection();
      syncMenuEdge();
    });
    for (const box of new Set([rail, nav, mobileNav])) menuResize.observe(box);

    // 타이틀은 해시가 아닌 기존 화면 전환 결과를 따른다. 대표실 등은 세션 확인 후 추가된다.
    let lastActive;
    function syncTitle(changes = []) {
      const active = nav.querySelector(selectedLink);
      if (!active) return;
      const label = active.cloneNode(true);
      label.querySelectorAll("svg, small, [aria-hidden=true]").forEach((node) => node.remove());
      const text = label.textContent.trim();
      if (text && title.textContent !== text) {
        title.textContent = text;
        close();
      }
      if (active !== lastActive || changes.some(({ type }) => type === "childList")) {
        lastActive = active;
        revealSelection();
      }
      syncMenuEdge();
    }

    new MutationObserver(syncTitle).observe(nav, {
      subtree: true, childList: true, attributes: true, attributeFilter: ["class", "hidden"]
    });
    new MutationObserver(() => {
      if (root.classList.contains("is-locked")) close();
      else syncTitle();
    }).observe(root, { attributes: true, attributeFilter: ["class"] });
    phone.addEventListener("change", () => { close(); syncTitle(); });
    syncTitle();
  });
})();
