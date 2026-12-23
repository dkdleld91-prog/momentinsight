import { corsHeaders, protectedJson } from "./security.mjs";
import { createHandlerResolver, executeRequest } from "./runtime.mjs";
import { authorizeCodeSession, boundedApiRequest } from "./session-gate.mjs";
import {
  LOCAL_WORKER_BODY_MAX_BYTES,
  LOCAL_WORKER_ENDPOINT_PATH,
} from "./naver-shopping/local-worker-contract.mjs";

const handlerLoaders = {
  health: () => import("./handlers/health.mjs"),
  ready: () => import("./handlers/ready.mjs"),
  dashboard: () => import("./handlers/dashboard.mjs"),
  adminClients: () => import("./handlers/admin-clients.mjs"),
  adminApi: () => import("./handlers/admin-api.mjs"),
  clientApi: () => import("./handlers/client-api.mjs"),
  demoApi: () => import("./handlers/demo-api.mjs"),
  integrationStatus: () => import("./handlers/integration-status.mjs"),
  codeSessionApi: () => import("./handlers/code-session-api.mjs"),
  ownerToolApi: () => import("./handlers/owner-tool-api.mjs"),
  siteNotice: () => import("./handlers/site-notice.mjs"),
  googleCalendarApi: () => import("./handlers/google-calendar-api.mjs"),
  agencyCodeApi: () => import("./handlers/agency-code-api.mjs"),
  metaAds: () => import("./handlers/meta-ads.mjs"),
  naverKeyword: () => import("./handlers/naver-keyword.mjs"),
  naverProductSeoAudit: () => import("./handlers/naver-product-seo-audit.mjs"),
  naverPlaceRankCron: () => import("./handlers/naver-place-rank-cron.mjs"),
  accountExpiryCron: () => import("./handlers/account-expiry-cron.mjs"),
  siteEvents: () => import("./handlers/site-events.mjs"),
  naverPlaceRankTrackers: () => import("./handlers/naver-place-rank-trackers.mjs"),
  naverRankCron: () => import("./handlers/naver-rank-cron.mjs"),
  naverRankTrackers: () => import("./handlers/naver-rank-trackers.mjs"),
  rankCollectionHealth: () => import("./handlers/rank-collection-health.mjs"),
  naverShoppingRank: () => import("./handlers/naver-shopping-rank.mjs"),
  naverShoppingRankJobs: () => import("./handlers/naver-shopping-rank-jobs.mjs"),
  naverShoppingLocalWorker: () => import("./handlers/naver-shopping-local-worker.mjs"),
  personalAssistantApi: () => import("./handlers/personal-assistant-api.mjs"),
  reportCenter: () => import("./handlers/report-center.mjs"),
  workItems: () => import("./handlers/work-items.mjs"),
  superAdminApi: () => import("./handlers/super-admin-api.mjs"),
  // C 30일 순위(쿠팡). 독립 모듈 — 대표 승인 2026-10-16(D1), 줄 추가만.
  coupangRankTrackers: () => import("./handlers/coupang-rank-trackers.mjs"),
  coupangRankWorker: () => import("./handlers/coupang-rank-worker.mjs"),
  // 검색·AI 노출(총관리자 전용 화면 API + 매일 수집 크론). 독립 모듈 — 대표 승인 2026-12-23, 줄 추가만.
  siteVisibility: () => import("./handlers/site-visibility.mjs"),
  siteVisibilityCron: () => import("./handlers/site-visibility-cron.mjs"),
};

const handler = createHandlerResolver(handlerLoaders);

async function dispatch(name, request) {
  const app = await handler(name);
  return app.fetch(request);
}

const routes = [
  { method: "GET", path: "/health", handler: "health" },
  { method: "GET", path: "/api/health", handler: "health" },
  { method: "GET", path: "/ready", handler: "ready" },
  { method: "GET", path: "/api/ready", handler: "ready" },
  { method: "GET", path: "/api/client/dashboard", handler: "dashboard" },
  { method: "GET", path: "/api/admin/clients", handler: "adminClients" }
];

async function routeRequest(request) {
  const url = new URL(request.url);

  if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: corsHeaders(request, {
          methods: "GET, POST, PUT, PATCH, DELETE, OPTIONS",
          headers: "authorization, x-client-info, apikey, content-type, x-retry-count, x-mi-csrf"
        })
      });
    }

    if (url.pathname === "/ready" || url.pathname === "/api/ready") {
      return dispatch("ready", request);
    }

    if (url.pathname === "/api/session") {
      return dispatch("codeSessionApi", request);
    }

    if (url.pathname === "/api/owner/tool") {
      return dispatch("ownerToolApi", request);
    }
    // 운영 공지 팝업(대표 결정 2026-09-18): 모든 세션이 읽고 총관리자만 저장한다(핸들러가 역할을 검사).
    if (url.pathname === "/api/site-notice") {
      return dispatch("siteNotice", request);
    }

    if (
      url.pathname === "/api/owner/google-calendar"
      || url.pathname === "/api/owner/google-login"
      || url.pathname === "/api/my/google-calendar"
      || url.pathname === "/api/my/google-login"
      || url.pathname === "/api/google-oauth/callback"
      || url.pathname === "/api/google-login/start"
    ) {
      return dispatch("googleCalendarApi", request);
    }

    if (url.pathname.startsWith("/api/agency-code/") || url.pathname === "/api/agency-code-validate") {
      return dispatch("agencyCodeApi", request);
    }

    if (url.pathname.startsWith("/api/admin/")) {
      return dispatch("adminApi", request);
    }

    if (url.pathname.startsWith("/api/client/")) {
      return dispatch("clientApi", request);
    }

    if (url.pathname.startsWith("/api/demo/")) {
      if (url.pathname === "/api/demo/public-state" && process.env.MI_DEMO_PUBLIC_STATE_ENABLED !== "true") {
        return protectedJson(request, {
          ok: false,
          message: "데모 공개 저장 API는 비공개 상태입니다."
        }, 403, {
          methods: "POST, OPTIONS",
          headers: "content-type, x-demo-admin-code, x-mi-agency-code, x-mi-rank-access-code"
        });
      }

      return dispatch("demoApi", request);
    }

    if (url.pathname.startsWith("/api/super-admin/") || url.pathname === "/api/super-admin-agency-codes") {
      return dispatch("superAdminApi", request);
    }

    if (url.pathname.startsWith("/api/team/") || url.pathname === "/api/team-agency-codes") {
      return dispatch("superAdminApi", request);
    }

    if (url.pathname === "/api/naver-keyword") {
      return dispatch("naverKeyword", request);
    }

    if (url.pathname === "/api/naver-product-seo-audit") {
      return dispatch("naverProductSeoAudit", request);
    }

    if (url.pathname === "/api/naver-shopping-rank") {
      return dispatch("naverShoppingRank", request);
    }

    if (url.pathname === "/api/naver-shopping-rank-jobs") {
      return dispatch("naverShoppingRankJobs", request);
    }

    if (url.pathname === LOCAL_WORKER_ENDPOINT_PATH) {
      return dispatch("naverShoppingLocalWorker", request);
    }

    if (url.pathname === "/api/naver-rank-trackers") {
      return dispatch("naverRankTrackers", request);
    }

    if (url.pathname === "/api/naver-rank-cron") {
      return dispatch("naverRankCron", request);
    }

    if (url.pathname === "/api/naver-place-rank-trackers") {
      return dispatch("naverPlaceRankTrackers", request);
    }

    if (url.pathname === "/api/naver-place-rank-cron") {
      return dispatch("naverPlaceRankCron", request);
    }

    // 이용 기간 만료 + 유예 5일 지난 광고주 데이터 정리(대표 결정 2026-09-07). 크론 비밀키로만 열린다.
    if (url.pathname === "/api/account-expiry-cron") {
      return dispatch("accountExpiryCron", request);
    }

    // 검색·AI 노출(대표 승인 2026-12-23): 화면 API 는 총관리자만(핸들러가 역할을 검사), 크론은 비밀키로만 열린다.
    if (url.pathname === "/api/site-visibility") {
      return dispatch("siteVisibility", request);
    }

    if (url.pathname === "/api/site-visibility-cron") {
      return dispatch("siteVisibilityCron", request);
    }

    // 오늘 현황 방문 신호(대표 지시 2026-09-07). 세션 없이 POST 만 받고 항상 204 로 끝난다.
    if (url.pathname === "/api/site-event") {
      return dispatch("siteEvents", request);
    }

    if (url.pathname === "/api/meta-ads") {
      return dispatch("metaAds", request);
    }

    if (url.pathname === "/api/report-center") {
      return dispatch("reportCenter", request);
    }

    if (url.pathname === "/api/work-items" || url.pathname === "/api/my/work-items") {
      return dispatch("workItems", request);
    }

    if (url.pathname === "/api/my/assistant-chat") {
      return dispatch("personalAssistantApi", request);
    }

    if (url.pathname === "/api/rank-collection-health") {
      return dispatch("rankCollectionHealth", request);
    }

    if (url.pathname === "/api/integration-status") {
      return dispatch("integrationStatus", request);
    }

    // C 30일 순위(쿠팡). 화면 API 는 세션 게이트를 거치고, 수집기 API 는 연결 코드(Bearer)로만 열린다.
    if (url.pathname === "/api/coupang-rank-trackers") {
      return dispatch("coupangRankTrackers", request);
    }

    if (url.pathname === "/api/coupang-rank-worker") {
      return dispatch("coupangRankWorker", request);
    }

    const route = routes.find((item) => item.method === request.method && item.path === url.pathname);

    if (!route) {
      return Response.json({
        ok: false,
        message: "Not found",
        routes: routes.map((item) => `${item.method} ${item.path}`)
      }, { status: 404 });
    }

    return dispatch(route.handler, request);
}

export default {
  fetch(request) {
    return executeRequest(request, async () => {
      const requestPath = new URL(request.url).pathname;
      const bounded = await boundedApiRequest(request, {
        maxBytes: requestPath === LOCAL_WORKER_ENDPOINT_PATH
          ? LOCAL_WORKER_BODY_MAX_BYTES
          : undefined,
      });
      if (!bounded.ok) return bounded.response;
      // Machine worker authentication is an HMAC + one-time nonce contract,
      // independent of browser code sessions. Its handler still uses the
      // central request bounds and response safety wrapper.
      if (requestPath === LOCAL_WORKER_ENDPOINT_PATH) {
        return dispatch("naverShoppingLocalWorker", bounded.request);
      }
      const authorized = await authorizeCodeSession(bounded.request);
      if (!authorized.ok) return authorized.response;
      return routeRequest(authorized.request);
    });
  },
};
