// 화면 시험대의 임시 가짜 응답(명세 3장 모양). 진짜 핸들러를 못 읽을 때와 `--fake` 로 띄웠을 때만 쓴다.
// 자료는 목업 예시 6곳(src/server/site-visibility/fixtures/sample-sites.json) 그대로다. 숫자는 다시 세지 않는다.
const DAY = 86400000;
const emptySum = () => ({ prev: null, cur: null, miss: 0, compare: false, why: "연결 전", drop: false, days: 0, lastAsk: "", aiCompare: false, aiWhy: "", ask: null, aiNone: false });

function hostOf(raw) {
  const value = String(raw ?? "").trim();
  if (!value || value.length > 300 || /[\s@\\]/u.test(value)) return "";
  try {
    const url = new URL(/^https?:\/\//iu.test(value) ? value : `https://${value}`);
    const host = url.hostname.toLowerCase().replace(/^www\./u, "");
    if (!host.includes(".") || /^\d+(\.\d+)*$/u.test(host) || /(^|\.)naver\.com$/u.test(host)) return "";
    return host;
  } catch {
    return "";
  }
}

export function createFakeApi({ sample, today }) {
  let serial = 0;
  const next = (prefix) => `${prefix}-${++serial}`;
  const ais = sample.ais;
  const advertisers = sample.clients.map((site) => ({ id: `client-${site.id}`, name: site.name }));
  const sites = structuredClone(sample.clients).map((site) => ({
    clientId: `client-${site.id}`, googleSite: "", paused: false, tried: false, excluded: [], ...site,
    logs: site.logs.map((log) => ({ id: next("log"), ...log })),
    auto: { names: [site.name], stopReason: "", stopped: "", state: site.questions.length ? "off" : "noquestion", engines: [], questions: [], rivals: {}, sites: {}, changes: [] },
  }));
  // 충전 금액 상태(모든 홈페이지가 함께 쓴다). 시험대에서는 demo-balance 로 바꿔 본다.
  let aiBalance = { state: "ok", since: "", topup: "https://example.com/billing" };
  const fail = (message, status = 400) => ({ status, payload: { ok: false, message } });
  const done = (site, extra = {}) => ({ status: 200, payload: { ok: true, site, ...extra } });

  function recount(site) {
    const recent = site.logs.filter((log) => Date.parse(today) - Date.parse(log.date) < 28 * DAY);
    site.sum.ask = site.logs.length ? Object.fromEntries(ais.map((ai) => {
      const rows = recent.filter((log) => log.ai === ai);
      return [ai, { total: rows.length, name: rows.reduce((sum, log) => sum + log.name, 0), cite: rows.reduce((sum, log) => sum + log.cite, 0) }];
    })) : null;
    site.sum.lastAsk = site.logs.reduce((latest, log) => (log.date > latest ? log.date : latest), "");
  }

  const actions = {
    add({ clientId, site: raw, consent }) {
      const host = hostOf(raw);
      if (!host) return fail("홈페이지 주소를 확인해 주세요.");
      if (clientId && consent !== true) return fail("광고주 동의를 확인해 주세요.");
      const owner = advertisers.find((item) => item.id === clientId);
      if (clientId && !owner) return fail("광고주를 다시 골라 주세요.");
      if (sites.some((item) => hostOf(item.site) === host)) return fail("이미 등록된 홈페이지입니다.", 409);
      const created = {
        id: next("site"), clientId: clientId ?? null, name: owner ? owner.name : "우리 홈페이지", site: String(raw).trim(), googleSite: "", kind: "",
        open: false, paused: false, tried: false, state: "perm", err: "", run: "", checkRun: "", cur: [], prev: [], sum: emptySum(),
        queries: [], pages: [], aipages: [], checks: { bad: [], unknown: [], ok: [] }, excluded: [], works: [], questions: [], logs: [],
      };
      sites.push(created);
      return done(created);
    },
    // 시험용 흐름: 처음은 권한 없음 → 다음은 주소 다름 → 구글 주소로 바꾼 뒤에는 연결됨(예시 F 의 숫자를 빌린다)
    connect(body, site) {
      if (site.state !== "perm") return done(site, { result: "ok" });
      if (!site.tried) {
        site.tried = true;
        return done(site, { result: "perm" });
      }
      if (!site.googleSite) {
        site.googleSite = `https://www.${hostOf(site.site)}/`;
        return done(site, { result: "mismatch" });
      }
      const donor = sample.clients.find((item) => item.state === "new");
      Object.assign(site, structuredClone({ state: "new", kind: donor.kind, run: donor.run, cur: donor.cur, prev: donor.prev, queries: donor.queries, pages: donor.pages, aipages: donor.aipages }));
      site.sum = { ...structuredClone(donor.sum), ask: site.sum.ask, lastAsk: site.sum.lastAsk };
      return done(site, { result: "ok" });
    },
    match(body, site) {
      if (!site.googleSite) return fail("연결 확인을 먼저 눌러 주세요.", 409);
      site.site = site.googleSite.replace(/^https?:\/\//u, "").replace(/\/$/u, "");
      return done(site);
    },
    address({ site: raw }, site) {
      if (site.state !== "perm") return fail("연결된 뒤에는 주소를 고칠 수 없습니다.", 409);
      if (!hostOf(raw)) return fail("홈페이지 주소를 확인해 주세요.");
      Object.assign(site, { site: String(raw).trim(), tried: false, googleSite: "" });
      return done(site);
    },
    recollect(body, site) {
      const last = site.cur.filter((row) => !row.miss && !row.pre).at(-1)?.d;
      return done(site, { message: site.sum.miss && last ? `수집 못 함 · ${Number(last.slice(5, 7))}월 ${Number(last.slice(8))}일까지의 기록을 유지합니다.` : "새로 확정된 숫자가 없습니다." });
    },
    recheck(body, site) {
      const checked = Object.values(site.checks).some((items) => items.length);
      return done(site, { message: checked ? "다시 점검했습니다. 달라진 항목이 없습니다." : "첫 점검은 내일 아침" });
    },
    pause(body, site) { site.paused = true; return done(site); },
    resume(body, site) { site.paused = false; return done(site); },
    erase({ name }, site) {
      if (name !== site.name) return fail("이름이 다릅니다.");
      sites.splice(sites.indexOf(site), 1);
      return { status: 200, payload: { ok: true, erased: true } };
    },
    publish: () => fail("2단계에서 엽니다.", 409),
    hide: () => fail("2단계에서 엽니다.", 409),
    "work-save"({ work }, site) {
      const title = String(work?.t ?? "").trim();
      if (!title || title.length > 60 || !/^\d{4}-\d{2}-\d{2}$/u.test(work.d ?? "")) return fail("작업 내용과 날짜를 확인해 주세요.");
      const base = hostOf(site.site), target = work.url ? hostOf(work.url) : base;
      if (work.url && !(target === base || target.endsWith(`.${base}`))) return fail("홈페이지 주소를 확인해 주세요.");
      const found = site.works.find((item) => item.id === work.id);
      const values = { d: work.d, t: title, url: String(work.url ?? ""), pub: work.pub !== false, done: work.done === true };
      if (!found) site.works.push({ id: next("work"), ...values });
      else {
        // 예정일보다 먼저 끝내면 원래 예정일을 남기고, 되돌리거나 날짜를 직접 바꾸면 지운다.
        const early = values.done && !found.done && found.d > today && values.d <= today;
        if (early) found.scheduled = found.d;
        else if (!values.done || values.d !== found.d) delete found.scheduled;
        Object.assign(found, values);
      }
      return done(site);
    },
    "work-delete"({ workId }, site) {
      site.works = site.works.filter((item) => item.id !== workId);
      return done(site);
    },
    "questions-save"({ questions }, site) {
      if (!Array.isArray(questions) || questions.length > 5 || questions.some((q) => typeof q !== "string" || !q.trim() || q.length > 80)) return fail("질문을 확인해 주세요.");
      site.questions = questions.map((q) => q.trim());
      return done(site);
    },
    // 챗GPT·제미나이 매일 묻기(시험용): 찾는 이름·질문 저장, 켜기, 끄기. 진짜 핸들러와 같은 이름·같은 모양이다.
    // 받은 답 자료는 여기 없다 — 숫자가 찬 화면은 진짜 핸들러 쪽 시험대(ai-sample.mjs 의 지어낸 자료)에서 본다.
    "auto-setup"({ names, questions }, site) {
      const clean = (list) => (Array.isArray(list) ? list.map((x) => String(x ?? "").trim()).filter(Boolean) : []);
      const ns = clean(names), qs = clean(questions);
      const reject = (message, field) => ({ status: 400, payload: { ok: false, message, field } });
      if (!ns.length || ns.length > 5 || ns.some((n) => n.length > 30)) return reject("찾는 이름을 1~5개 적어 주세요.", "names");
      if (!qs.length || qs.length > 5 || qs.some((q) => q.length > 80)) return reject("질문을 1~5개 적어 주세요.", 0);
      const twin = qs.findIndex((q, i) => qs.indexOf(q) !== i);
      if (twin >= 0) return reject("같은 질문은 한 번만 넣어 주세요.", twin);
      const named = qs.findIndex((q) => ns.some((n) => q.replace(/\s/gu, "").toLowerCase().includes(n.replace(/\s/gu, "").toLowerCase())));
      if (named >= 0) return reject("질문에서 업체 이름을 빼 주세요.", named);
      const personal = qs.findIndex((q) => /\d{2,4}[-.\s]?\d{3,4}[-.\s]?\d{4}|[^\s@]+@[^\s@]+\.[a-z]{2,}/iu.test(q));
      if (personal >= 0) return reject("질문에서 전화번호·이메일을 빼 주세요.", personal);
      site.questions = qs;
      const base = site.auto && site.auto.state !== "noquestion" ? site.auto : { state: "off", engines: [], questions: [], rivals: {}, sites: {}, changes: [] };
      site.auto = { ...base, names: ns, stopReason: base.stopReason || "" };
      return done(site);
    },
    "demo-balance"({ state }) {
      aiBalance = { ...aiBalance, state: ["ok", "low", "out"].includes(state) ? state : "ok", since: state === "out" ? "2026-12-22" : "" };
      return { status: 200, payload: { ok: true, aiBalance } };
    },
    "auto-on"(body, site) {
      if (!site.questions.length) return fail("먼저 질문을 정해 주세요.");
      const had = site.auto?.engines?.length > 0;
      site.auto = had
        ? { ...site.auto, state: "on", stopped: "", stopReason: "" }
        : { names: site.auto?.names || [site.name], state: "on", stopped: "", stopReason: "", from: today, to: today, days: 0,
          next: new Date(Date.parse(today) + DAY).toISOString().slice(0, 10), nextSlot: "am",
          engines: [["chatgpt", "챗GPT"], ["gemini", "제미나이"]].map(([id, label]) => ({ id, label, planned: 0, got: 0, waiting: 0, missed: 0, name: { n: 0, d: 0 }, cite: { n: 0, d: 0 }, weeks: [] })),
          questions: site.questions.map((q) => ({ q, chatgpt: { name: { n: 0, d: 0 }, cite: { n: 0, d: 0 } }, gemini: { name: { n: 0, d: 0 }, cite: { n: 0, d: 0 } }, samples: [] })),
          rivals: { chatgpt: [], gemini: [] }, sites: { chatgpt: [], gemini: [] }, changes: [] };
      return done(site);
    },
    "auto-off"(body, site) {
      if (!site.auto || site.auto.state !== "on") return fail("이미 꺼져 있습니다.", 409);
      site.auto = site.auto.engines.some((e) => e.got > 0)
        ? { ...site.auto, state: "stopped", stopped: today, stopReason: "user" }
        : { ...site.auto, state: "off", engines: [], questions: [], rivals: {}, sites: {}, changes: [] };
      return done(site);
    },
    "logs-save"({ date, entries = [], removed = [] }, site) {
      if (!/^\d{4}-\d{2}-\d{2}$/u.test(date ?? "") || date > today || entries.length > 20) return fail("날짜를 확인해 주세요.");
      for (const gone of removed) site.logs = site.logs.filter((log) => !(log.date === date && log.ai === gone.ai && log.q === gone.q));
      for (const entry of entries) {
        if (!ais.includes(entry.ai)) return fail("기록을 확인해 주세요.");
        const values = { date, ai: entry.ai, q: String(entry.q), name: entry.name ? 1 : 0, cite: entry.cite ? 1 : 0, url: String(entry.url ?? "") };
        const found = site.logs.find((log) => log.date === date && log.ai === entry.ai && log.q === entry.q);
        if (found) Object.assign(found, values);
        else site.logs.push({ id: next("log"), ...values });
      }
      recount(site);
      return done(site);
    },
    "log-delete"({ logId }, site) {
      site.logs = site.logs.filter((log) => log.id !== logId);
      recount(site);
      return done(site);
    },
    "check-exclude"({ key }, site) {
      if (!site.excluded.includes(key)) site.excluded.push(key);
      return done(site);
    },
    "check-restore"({ key }, site) {
      site.excluded = site.excluded.filter((item) => item !== key);
      return done(site);
    },
  };

  return async function handle(method, body) {
    if (method === "GET") {
      return { status: 200, payload: { ok: true, today, ais, google: { configured: true, account: "sample@example.com" }, stage: { publicEnabled: false }, advertisers, sites, aiBalance } };
    }
    const action = Object.hasOwn(actions, body?.action) ? actions[body.action] : null;
    if (!action) return fail("알 수 없는 요청입니다.");
    if (body.action === "add" || body.action === "publish" || body.action === "hide" || body.action === "demo-balance") return action(body);
    const site = sites.find((item) => item.id === body.id);
    return site ? action(body, site) : fail("홈페이지를 찾지 못했습니다.", 404);
  };
}
