import { loadPublicMarketNews } from "../../src/server/handlers/home-feed.mjs";

// 로그인 없이 보이는 공개 데이터만 서빙한다(플랫폼 뉴스). 광고주·세션 데이터는 절대 다루지 않으므로
// 세션 게이트를 거치지 않고 핸들러를 직접 부른다. CDN 1시간 캐시로 원본 호출을 줄인다.
const RESOURCE_PATTERN = /^[a-z0-9-]{1,64}$/;
const NEWS_RESOURCES = new Set(["market-news", "news-page", "open-news"]);

function resourceOf(req) {
  const fromQuery = typeof req.query?.resource === "string" ? req.query.resource : "";
  const pathname = String(req.url || "").split("?")[0];
  const fromUrl = pathname.split("/").filter(Boolean)[2] || "";
  return String(fromQuery || fromUrl).trim().toLowerCase();
}

function send(res, status, body, cacheControl) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("x-content-type-options", "nosniff");
  if (cacheControl) res.setHeader("cache-control", cacheControl);
  res.end(JSON.stringify(body));
}

export default async function handler(req, res) {
  const resource = resourceOf(req);
  if (resource === "related-keywords") {
    const { publicRelatedNodeResponse } = await import("../../src/server/public-related-keyword-adapter.mjs");
    const { writeKeywordLookupResponse } = await import("../../src/server/public-keyword-lookup-adapter.mjs");
    return writeKeywordLookupResponse(res, await publicRelatedNodeResponse(req));
  }
  if (resource === "keyword-lookup") {
    const { publicKeywordLookupNodeResponse, writeKeywordLookupResponse } = await import("../../src/server/public-keyword-lookup-adapter.mjs");
    return writeKeywordLookupResponse(res, await publicKeywordLookupNodeResponse(req));
  }
  if (!RESOURCE_PATTERN.test(resource) || !NEWS_RESOURCES.has(resource)) return send(res, 404, { ok: false, message: "Not found" });
  if ((req.method || "GET") !== "GET") return send(res, 405, { ok: false, message: "Method not allowed" });
  // 공개 첫 화면 뉴스(7일 전체 + 마케팅·광고). 실패해도 200 과 빈 목록으로 답한다.
  if (resource === "open-news") {
    const { loadPublicOpenNews } = await import("../../src/server/public-open-news.mjs");
    const { body, cacheControl } = await loadPublicOpenNews();
    return send(res, 200, body, cacheControl);
  }
  // /news → 서버가 기사 목록을 넣은 HTML을 보낸다(검색 로봇용). 실패해도 빈 목록 페이지를 200으로 돌려준다.
  if (resource === "news-page") {
    const { renderNewsPage } = await import("../../src/server/handlers/news-page.mjs");
    let news = null;
    try {
      news = await loadPublicMarketNews();
    } catch (error) {
      news = { ok: false, reason: "news_unavailable" };
    }
    res.statusCode = 200;
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("cache-control", news && news.ok !== false ? "public, s-maxage=3600, stale-while-revalidate=600" : "public, s-maxage=300");
    res.end(renderNewsPage(news, Date.now()));
    return;
  }
  try {
    const news = await loadPublicMarketNews();
    // 뉴스를 못 모았으면(ok:false) 1시간이 아니라 5분만 캐시한다 — 서버는 10분 뒤 다시 묻는다.
    return send(res, 200, { ok: true, news }, news && news.ok !== false ? "public, s-maxage=3600, stale-while-revalidate=600" : "public, s-maxage=300");
  } catch (error) {
    return send(res, 200, { ok: true, news: { ok: false, reason: "news_unavailable" } }, "public, s-maxage=300");
  }
}
