// 끝에서 끝까지: 실제 구글 모듈(createSearchConsole) + 매일 수집 크론 + 화면 API 를 한 줄로 잇는다.
// 실제 구글에 접속하지 않는다(가짜 fetch). 열쇠는 돌릴 때마다 새로 만들고 어디에도 저장하지 않는다.
// 모듈마다의 시험은 가짜 구글 객체를 쓰므로, 실제 모듈의 모양(얼린 객체·서명·요청 형식)과 맞물리는지는 여기서 본다.
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";

import { handleSiteVisibilityRequest } from "../handlers/site-visibility.mjs";
import { runSiteVisibilityCron } from "../handlers/site-visibility-cron.mjs";
import { AI_FIRST_DAY, createSearchConsole } from "./google.mjs";
import { createMemoryStore } from "./store.mjs";
import { CHECK_KEYS } from "./summary.mjs";

const NOW_MS = Date.parse("2026-12-23T06:10:00+09:00"); // 태평양 시간으로는 12월 22일
const FINAL = "2026-12-19"; // 구글이 확정이라고 알리는 마지막 날
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const API = "https://www.googleapis.com/webmasters/v3";
const GOOGLE_SITE = "sc-domain:example-a.co.kr";
const PROPERTY = "10000000-0000-4000-8000-000000000001";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const KEY = JSON.stringify({
  type: "service_account",
  private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
  private_key_id: "0a1b2c3d4e5f60718293a4b5c6d7e8f901234567",
  client_email: "sample-reader@sample-project.iam.gserviceaccount.com",
});

const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const reply = (body) => new Response(JSON.stringify(body), { status: 200 });

// 문서에 적힌 규칙대로 답하는 가짜 구글: 날마다 노출 50·클릭 2·순위 8, 그중 AI 노출 8·클릭 1.
function fakeGoogleFetch() {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const address = String(url);
    calls.push(address);
    if (address === TOKEN_URL) return reply({ access_token: `ya29.sample-${"z".repeat(40)}`, expires_in: 3600 });
    if (address === `${API}/sites`) return reply({ siteEntry: [{ siteUrl: GOOGLE_SITE, permissionLevel: "siteRestrictedUser" }] });
    const query = JSON.parse(init.body);
    const ai = query.scope === "generativeAi";
    if (query.dimensions[0] !== "date") {
      const names = query.dimensions[0] === "query" ? ["원목 식탁 제작", "맞춤 식탁"] : ["https://example-a.co.kr/", "https://example-a.co.kr/faq"];
      const rows = names.slice(query.startRow ?? 0).map((name, index) => ({
        keys: [name], impressions: 100 - index * 10, clicks: 5 - index, ctr: 0.05, ...(ai ? {} : { position: 6 + index }),
      }));
      return reply({ rows, responseAggregationType: "byPage" });
    }
    const rows = [];
    for (let day = query.startDate; day <= query.endDate; day = addDays(day, 1)) {
      if (ai && day < AI_FIRST_DAY) continue;
      if (query.dataState !== "all" && day > FINAL) continue;
      rows.push({ keys: [day], impressions: ai ? 8 : 50, clicks: ai ? 1 : 2, ctr: 0.04, ...(ai ? {} : { position: 8 }) });
    }
    const first = addDays(FINAL, 1);
    return reply({
      ...(rows.length ? { rows } : {}), responseAggregationType: "byProperty",
      ...(query.dataState === "all" && first <= query.endDate ? { metadata: { first_incomplete_date: first } } : {}),
    });
  };
  return { fetchImpl, calls };
}

test("실제 구글 모듈로 매일 수집이 끝까지 돌고, 화면 API 가 그 숫자를 보여 준다", async () => {
  const google = fakeGoogleFetch();
  const searchConsole = createSearchConsole({ credentials: KEY, fetchImpl: google.fetchImpl, now: () => NOW_MS, sleep: async () => {} });
  assert.equal(Object.isFrozen(searchConsole), true, "실제 모듈은 얼린 객체다");
  assert.equal(searchConsole.configured, true);

  const store = createMemoryStore({ properties: [{
    id: PROPERTY, client_id: null, label: "우리 홈페이지", site_host: "example-a.co.kr",
    google_site: GOOGLE_SITE, google_kind: "domain", state: "ok", paused: false, created_at: "2026-12-01T00:00:00.000Z",
  }] });
  const checkHomepage = async () => ({ pages: [], findings: CHECK_KEYS.map((key) => ({ key, status: "ok", code: "", where: "", count: null })) });

  const summary = await runSiteVisibilityCron({ store, searchConsole, checkHomepage, nowMs: NOW_MS });
  assert.deepEqual(
    { configured: summary.configured, sites: summary.sites, collected: summary.collected, failed: summary.failed, notStarted: summary.notStarted,
      aiFailed: summary.aiFailed, itemsFailed: summary.itemsFailed, unsure: summary.unsure, checks: summary.checks, checkFailed: summary.checkFailed,
      remaining: summary.remaining, codes: summary.codes },
    { configured: true, sites: 1, collected: 1, failed: 0, notStarted: 0, aiFailed: 0, itemsFailed: 0, unsure: 0, checks: 1, checkFailed: 0, remaining: 0, codes: {} },
  );
  assert.ok(google.calls.some((url) => url.includes("/searchAnalytics/query")), "구글 조회 주소로 요청이 나갔다");

  const saved = await store.getProperty(PROPERTY);
  assert.deepEqual(
    { state: saved.state, final: saved.final_through, ai: saved.ai_final_through, aiSeen: saved.ai_seen, hasItems: Boolean(saved.items_at), tried: Boolean(saved.collect_tried_at), busy: saved.busy_token ?? null },
    { state: "ok", final: FINAL, ai: FINAL, aiSeen: true, hasItems: true, tried: true, busy: null },
  );
  const rows = (await store.loadSiteRows([PROPERTY]))[PROPERTY];
  const all = rows.daily.filter((row) => row.scope === "all");
  const ai = rows.daily.filter((row) => row.scope === "ai");
  assert.ok(all.length >= 56, "두 기간(28일 × 2)을 비교할 만큼 받았다");
  assert.equal(all.at(-1).day, FINAL, "확정된 날까지만 저장한다");
  assert.equal(all.every((row) => row.day <= FINAL), true);
  assert.equal(ai.at(-1).day, FINAL);
  assert.deepEqual([...new Set(rows.items.map((row) => row.kind))].sort(), ["ai_page", "page", "query"]);
  assert.equal(rows.checks.length, CHECK_KEYS.length);

  // 화면 API(총관리자): 최근 28일 노출 50 × 28, 클릭 2 × 28, 그중 AI 노출 8 × 28
  const response = await handleSiteVisibilityRequest(
    new Request("https://insight.momentlabs.co.kr/api/site-visibility", { headers: { "x-mi-session-role": "owner", "x-mi-owner-agency-code": "mml93-a01" } }),
    { supabaseAdmin: null },
    { store, searchConsole, nowMs: NOW_MS },
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.google, { configured: true, account: "sample-reader@sample-project.iam.gserviceaccount.com" });
  const site = body.sites.find((entry) => entry.id === PROPERTY);
  assert.equal(site.state, "ok");
  assert.deepEqual({ imp: site.sum.cur.imp, clk: site.sum.cur.clk, ai: site.sum.cur.ai, aiNone: site.sum.aiNone }, { imp: 1400, clk: 56, ai: 224, aiNone: false });
  assert.equal(JSON.stringify(body).includes("PRIVATE KEY"), false);

  // 같은 날 다시 불러도 구글에 다시 묻지 않는다
  const before = google.calls.length;
  const again = await runSiteVisibilityCron({ store, searchConsole, checkHomepage, nowMs: NOW_MS + 61_000 });
  assert.deepEqual({ collected: again.collected, checks: again.checks, remaining: again.remaining }, { collected: 0, checks: 0, remaining: 0 });
  assert.equal(google.calls.length, before);
});

test("구글 계정 연결(두 번째 방식)로도 매일 수집이 끝까지 돌고, 화면에는 연결한 계정 주소만 나온다", async () => {
  const secret = "GOCSPX-sample_client-secret_0123456789";
  const refresh = `1//0g-sample_refresh-token_${"r".repeat(60)}`;
  const linked = Buffer.from(JSON.stringify({
    type: "authorized_user", client_id: "123456789012-abcdefghijklmnopqrstuvwxyz012345.apps.googleusercontent.com",
    client_secret: secret, refresh_token: refresh, account: "agency.sample@example.com",
  })).toString("base64");
  const google = fakeGoogleFetch();
  const forms = [];
  const fetchImpl = async (url, init) => {
    if (String(url) === TOKEN_URL) forms.push(Object.fromEntries(new URLSearchParams(init.body)));
    else assert.equal(JSON.stringify(init).includes(refresh) || JSON.stringify(init).includes(secret), false, "연결 값은 토큰 주소로만 간다");
    return google.fetchImpl(url, init);
  };
  const searchConsole = createSearchConsole({ credentials: linked, fetchImpl, now: () => NOW_MS, sleep: async () => {} });
  assert.deepEqual([Object.isFrozen(searchConsole), searchConsole.configured, searchConsole.account], [true, true, "agency.sample@example.com"]);

  const store = createMemoryStore({ properties: [{
    id: PROPERTY, client_id: null, label: "우리 홈페이지", site_host: "example-a.co.kr",
    google_site: GOOGLE_SITE, google_kind: "domain", state: "ok", paused: false, created_at: "2026-12-01T00:00:00.000Z",
  }] });
  const checkHomepage = async () => ({ pages: [], findings: CHECK_KEYS.map((key) => ({ key, status: "ok", code: "", where: "", count: null })) });
  const summary = await runSiteVisibilityCron({ store, searchConsole, checkHomepage, nowMs: NOW_MS });
  assert.deepEqual(
    { configured: summary.configured, sites: summary.sites, collected: summary.collected, failed: summary.failed, notStarted: summary.notStarted, remaining: summary.remaining, codes: summary.codes },
    { configured: true, sites: 1, collected: 1, failed: 0, notStarted: 0, remaining: 0, codes: {} },
  );
  assert.ok(forms.length >= 1);
  assert.equal(forms.every((form) => form.grant_type === "refresh_token" && form.refresh_token === refresh && form.client_secret === secret && !("assertion" in form)), true);

  const saved = await store.getProperty(PROPERTY);
  assert.deepEqual({ state: saved.state, final: saved.final_through, ai: saved.ai_final_through }, { state: "ok", final: FINAL, ai: FINAL });

  const response = await handleSiteVisibilityRequest(
    new Request("https://insight.momentlabs.co.kr/api/site-visibility", { headers: { "x-mi-session-role": "owner", "x-mi-owner-agency-code": "mml93-a01" } }),
    { supabaseAdmin: null },
    { store, searchConsole, nowMs: NOW_MS },
  );
  assert.equal(response.status, 200);
  const text = await response.text();
  const body = JSON.parse(text);
  assert.deepEqual(body.google, { configured: true, account: "agency.sample@example.com" });
  const site = body.sites.find((entry) => entry.id === PROPERTY);
  assert.deepEqual({ imp: site.sum.cur.imp, clk: site.sum.cur.clk, ai: site.sum.cur.ai }, { imp: 1400, clk: 56, ai: 224 });
  for (const hidden of [secret, refresh, "refresh_token", "client_secret", "apps.googleusercontent.com"]) assert.equal(text.includes(hidden), false, hidden.slice(0, 12));
});

test("구글 계정 연결: 그 계정이 볼 수 있는 사이트가 여럿이어도 등록한 홈페이지의 속성만 읽고 저장한다. 다른 사이트는 응답·저장 어디에도 없다", async () => {
  const linked = JSON.stringify({
    type: "authorized_user", client_id: "123456789012-abcdefghijklmnopqrstuvwxyz012345.apps.googleusercontent.com",
    client_secret: "GOCSPX-sample_client-secret_0123456789", refresh_token: `1//0g-sample_refresh-token_${"r".repeat(60)}`, account: "agency.sample@example.com",
  });
  const OTHERS = ["other-client.example", "private-blog.example.net", "shop.unrelated-example.co.kr"];
  const google = fakeGoogleFetch();
  const asked = [];
  const fetchImpl = async (url, init) => {
    const address = String(url);
    if (address === `${API}/sites`) {
      asked.push(address);
      return reply({ siteEntry: [
        { siteUrl: `sc-domain:${OTHERS[0]}`, permissionLevel: "siteOwner" },
        { siteUrl: GOOGLE_SITE, permissionLevel: "siteOwner" },
        { siteUrl: `https://${OTHERS[1]}/`, permissionLevel: "siteFullUser" },
        { siteUrl: `https://${OTHERS[2]}/`, permissionLevel: "siteRestrictedUser" },
      ] });
    }
    if (address !== TOKEN_URL) asked.push(address);
    return google.fetchImpl(url, init);
  };
  const searchConsole = createSearchConsole({ credentials: linked, fetchImpl, now: () => NOW_MS, sleep: async () => {} });
  // 아직 연결 전인 홈페이지 한 곳
  const store = createMemoryStore({ properties: [{
    id: PROPERTY, client_id: null, label: "우리 홈페이지", site_host: "example-a.co.kr",
    google_site: null, google_kind: null, state: "perm", paused: false, created_at: "2026-12-01T00:00:00.000Z",
  }] });
  const checkHomepage = async () => ({ pages: [], findings: CHECK_KEYS.map((key) => ({ key, status: "ok", code: "", where: "", count: null })) });
  const headers = { "x-mi-session-role": "owner", "x-mi-owner-agency-code": "mml93-a01" };
  const deps = { store, searchConsole, checkHomepage, nowMs: NOW_MS };

  const connect = await handleSiteVisibilityRequest(
    new Request("https://insight.momentlabs.co.kr/api/site-visibility", { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ action: "connect", id: PROPERTY }) }),
    { supabaseAdmin: null }, deps,
  );
  const connectText = await connect.text();
  assert.equal(connect.status, 200, connectText);
  const saved = await store.getProperty(PROPERTY);
  assert.deepEqual({ site: saved.google_site, kind: saved.google_kind, state: saved.state, final: saved.final_through }, { site: GOOGLE_SITE, kind: "domain", state: "ok", final: FINAL });

  // 숫자를 물은 곳은 등록한 홈페이지의 속성 하나뿐이다
  const queried = asked.filter((address) => address !== `${API}/sites`);
  assert.ok(queried.length > 0);
  assert.equal(queried.every((address) => address === `${API}/sites/${encodeURIComponent(GOOGLE_SITE)}/searchAnalytics/query`), true);

  const summary = await runSiteVisibilityCron({ ...deps, nowMs: NOW_MS + 86_400_000 });
  assert.deepEqual({ sites: summary.sites, failed: summary.failed, codes: summary.codes }, { sites: 1, failed: 0, codes: {} });
  const list = await handleSiteVisibilityRequest(new Request("https://insight.momentlabs.co.kr/api/site-visibility", { headers }), { supabaseAdmin: null }, { ...deps, nowMs: NOW_MS + 86_400_000 });
  const listText = await list.text();
  const stored = JSON.stringify([await store.getProperty(PROPERTY), (await store.loadSiteRows([PROPERTY]))[PROPERTY], summary]);
  for (const other of OTHERS) {
    for (const [where, text] of [["연결 응답", connectText], ["목록 응답", listText], ["저장·실행 요약", stored]]) assert.equal(text.includes(other), false, `${where}: ${other}`);
    assert.equal(asked.some((address) => address.includes(encodeURIComponent(other)) || address.includes(other)), false, `요청 주소: ${other}`);
  }
});
