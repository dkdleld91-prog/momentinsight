import { corsHeaders, isLocalRequest, protectedJson } from "../security.mjs";
import {
  hasShoppingRankConfig,
  hasShoppingRankProviderConfig,
  isMobileTopFallbackMode,
  isShoppingCollectorUnavailable,
  SHOPPING_RANK_SOURCE_NOT_CONFIGURED,
  shoppingCollectorFailureStatus,
  shoppingRankConfig,
  shoppingRankSourceStatus,
} from "../naver-shopping/source-status.mjs";
import { shoppingProviderRequestTimeoutMs } from "../naver-shopping/provider-runtime.mjs";
import {
  collectMobileTopFallbackWindow,
  MOBILE_TOP_FALLBACK_SOURCE,
} from "../naver-shopping/mobile-top-fallback.mjs";
import {
  STABLE_FINITE_WINDOW_PROOF_VERSION,
  STABLE_RENDERED_ORDER_PROOF_VERSION,
  stableFiniteWindowDigest,
  stableCollisionDigest,
  stableRenderedOrderWindowDigest,
  stableWindowDigest,
} from "../../../tools/naver-shopping-rank-collector/src/contract.mjs";

const NAVER_SHOPPING_PAGE_SIZE = 40;
const NAVER_SHOPPING_ORGANIC_WINDOW_SCHEMA = "mi.naver-shopping-organic-window.v1";
const NAVER_SHOPPING_ORGANIC_WINDOW_MAX = 300;
const STABLE_CROSS_PAGE_PROOF_VERSION = "stable-full-window-v1";
const STABLE_CROSS_PAGE_PASS_COUNT = 2;
const STABLE_CROSS_PAGE_PAGE_COUNT = 8;
const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/u;
const STABLE_CAPTURE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/u;
const MAX_CATALOG_SELLER_PRODUCT_IDS = 300;
const RANK_RATE_WINDOW_MS = Number(process.env.MI_RANK_RATE_WINDOW_MS || 60_000);
const RANK_RATE_LIMIT = Number(process.env.MI_RANK_RATE_LIMIT || 20);
const SHOPPING_PROVIDER_CACHE_TTL_MS = Number(process.env.MI_NAVER_SHOPPING_PROVIDER_CACHE_TTL_MS || 12 * 60_000);
const SHOPPING_PROVIDER_CACHE_MAX = Number(process.env.MI_NAVER_SHOPPING_PROVIDER_CACHE_MAX || 256);
const SHOPPING_PROVIDER_TIMEOUT_MS = 90_000;
const rankRateBucket = new Map();
const shoppingProviderPageCache = new Map();
const DEFAULT_KEYWORD_ALIAS_MAP = {
  "콘트로이친": "콘드로이친",
};

function json(request, body, status = 200) {
  return protectedJson(request, body, status);
}

function normalizeText(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function stripTags(value) {
  return normalizeText(String(value || "").replace(/<[^>]*>/g, ""));
}

function normalizeUrl(value) {
  return String(value || "")
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/^m\./i, "")
    .replace(/^www\./i, "")
    .replace(/[?#].*$/, "")
    .replace(/\/$/, "")
    .toLowerCase();
}

function parseUrl(value) {
  const raw = String(value || "").trim();
  if (!raw) return null;
  const withProtocol = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  try {
    return new URL(withProtocol);
  } catch {
    return null;
  }
}

function uniqueValues(values) {
  return [...new Set(values.map((value) => String(value || "").trim()).filter(Boolean))];
}

function numericId(value) {
  const text = String(value || "").trim();
  return /^[0-9]{5,}$/.test(text) ? text : "";
}

function catalogSellerProductIds(item) {
  if (!Array.isArray(item?.catalogSellerProductIds)
    || item.catalogSellerProductIds.length > MAX_CATALOG_SELLER_PRODUCT_IDS) return [];
  return uniqueValues(item.catalogSellerProductIds.map(numericId).filter(Boolean));
}

function isTrustedNaverShoppingProductHost(value) {
  const host = String(value || "").trim().toLowerCase();
  return host === "smartstore.naver.com"
    || host === "m.smartstore.naver.com"
    || host === "brand.naver.com"
    || host === "shopping.naver.com"
    || host.endsWith(".shopping.naver.com");
}

function catalogIdCandidates(value) {
  const text = String(value || "");
  const candidates = [];
  const parsed = parseUrl(text);

  if (parsed) {
    const host = parsed.hostname.toLowerCase();
    const path = decodeURIComponent(parsed.pathname || "");
    const params = parsed.searchParams;
    const trustedCatalogPage = isTrustedNaverShoppingProductHost(host)
      && /\/catalog(?:\/|$)/i.test(path);
    if (trustedCatalogPage) {
      ["catalogId", "catalogNo", "catId"].forEach((key) => {
        const found = numericId(params.get(key));
        if (found) candidates.push(found);
      });
    }
    const catalogMatch = trustedCatalogPage
      ? path.match(/\/catalog\/([0-9]{5,})(?:[/?#]|$)/i)
      : null;
    if (catalogMatch?.[1]) candidates.push(catalogMatch[1]);

    const nvMid = numericId(params.get("nvMid"));
    if (nvMid && trustedCatalogPage) {
      candidates.push(nvMid);
    }

    return uniqueValues(candidates);
  }

  return [];
}

function productIdCandidates(value) {
  const text = String(value || "");
  if (/^[0-9]{5,}$/.test(text.trim())) return [text.trim()];
  const candidates = [];
  const parsed = parseUrl(text);

  if (parsed) {
    const path = decodeURIComponent(parsed.pathname || "");
    const host = parsed.hostname.toLowerCase();
    const trustedShoppingPage = isTrustedNaverShoppingProductHost(host);
    if (trustedShoppingPage) {
      const pathCandidates = [];
      [
        /\/(?:products|product|catalog)\/([0-9]{5,})(?:[/?#]|$)/i,
        /\/([0-9]{8,})(?:[/?#]|$)/,
      ].forEach((pattern) => {
        const match = path.match(pattern);
        if (match?.[1]) pathCandidates.push(match[1]);
      });
      // A canonical Naver product/catalog path is the identity authority.
      // Query parameters are navigation metadata and must never add another
      // product candidate that could match an unrelated, higher-ranked item.
      if (pathCandidates.length) return uniqueValues(pathCandidates);
      const params = parsed.searchParams;
      ["nvMid", "productId", "productNo"].forEach((key) => {
        const found = numericId(params.get(key));
        if (found) candidates.push(found);
      });
    }

    return uniqueValues(candidates);
  }

  return [];
}

function sellerProductIdCandidates(value) {
  const parsed = parseUrl(value);
  if (!parsed || !isTrustedNaverShoppingProductHost(parsed.hostname)) return [];

  const path = decodeURIComponent(parsed.pathname || "");
  const match = path.match(/\/(?:products|product)\/([0-9]{5,})(?:[/?#]|$)/i);
  return match?.[1] ? [match[1]] : [];
}

function parseKeywordAliasMap(value) {
  const source = String(value || "").trim();
  if (!source) return {};

  try {
    const parsed = JSON.parse(source);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed)
        .map(([from, to]) => [normalizeText(from), normalizeText(to)])
        .filter(([from, to]) => from && to)
    );
  } catch {
    return Object.fromEntries(
      source
        .split(/[,\n]/)
        .map((pair) => pair.trim())
        .filter(Boolean)
        .map((pair) => pair.split(/[:=]/).map((part) => normalizeText(part)))
        .filter(([from, to]) => from && to)
    );
  }
}

function keywordAliasMap() {
  return {
    ...DEFAULT_KEYWORD_ALIAS_MAP,
    ...parseKeywordAliasMap(process.env.MI_NAVER_KEYWORD_ALIAS_MAP),
  };
}

function rankQueryKeyword(keyword) {
  const normalized = normalizeText(keyword);
  return keywordAliasMap()[normalized] || normalized;
}

function extractCatalogIdsFromHtml(html) {
  const source = String(html || "");
  if (!source) return [];

  const decoded = source
    .replace(/\\u002F/gi, "/")
    .replace(/\\\//g, "/")
    .replace(/&quot;/g, "\"")
    .replace(/&#34;/g, "\"")
    .replace(/&amp;/g, "&");
  const candidates = [];
  const patterns = [
    /(?:https?:)?\/\/search\.shopping\.naver\.com\/catalog\/([0-9]{5,})(?:[/?#"'\\]|$)/gi,
    /["'](?:catalogId|catalogNo|stdCatalogId|parentCatalogId|comparisonCatalogId|priceCompareCatalogId)["']\s*:\s*["']?([0-9]{5,})["']?/gi,
    /(?:catalogId|catalogNo|stdCatalogId|parentCatalogId|comparisonCatalogId|priceCompareCatalogId)=([0-9]{5,})/gi,
  ];

  for (const pattern of patterns) {
    for (const match of decoded.matchAll(pattern)) {
      const id = numericId(match?.[1]);
      if (id) candidates.push(id);
    }
  }

  return uniqueValues(candidates);
}

function canonicalUrlKey(value, options = {}) {
  const parsed = parseUrl(value);
  if (!parsed) return "";
  const host = parsed.hostname.toLowerCase().replace(/^m\./, "").replace(/^www\./, "");
  const pathName = decodeURIComponent(parsed.pathname || "")
    .replace(/\/+/g, "/")
    .replace(/\/$/, "")
    .toLowerCase();
  if (!host || !pathName || pathName === "/") return "";
  if (options.includeSearch === true) {
    parsed.searchParams.sort();
    return `${host}${pathName}${parsed.search}`;
  }
  return `${host}${pathName}`;
}

function safeProductUrl(value) {
  let raw = String(value || "").trim();
  if (!raw) return "";
  if (!/^https?:\/\//i.test(raw) && /(^|\.)naver\.com/i.test(raw)) {
    raw = `https://${raw}`;
  }
  try {
    const parsed = new URL(raw);
    const host = parsed.hostname.toLowerCase();
    const isNaverHost = host === "naver.com" || host.endsWith(".naver.com");
    return isNaverHost ? parsed.toString() : "";
  } catch {
    return "";
  }
}

function smartStoreSlug(value) {
  const parsed = parseUrl(value);
  if (!parsed) return "";
  const host = parsed.hostname.toLowerCase();
  if (host !== "smartstore.naver.com" && host !== "m.smartstore.naver.com" && host !== "brand.naver.com") return "";
  return decodeURIComponent(parsed.pathname.split("/").filter(Boolean)[0] || "");
}

function decodeHtml(value) {
  return String(value || "")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .trim();
}

function metaContent(html, names) {
  for (const name of names) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const patterns = [
      new RegExp(`<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']*)["'][^>]*>`, "i"),
      new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${escaped}["'][^>]*>`, "i"),
    ];
    for (const pattern of patterns) {
      const match = html.match(pattern);
      if (match?.[1]) return decodeHtml(match[1]);
    }
  }
  return "";
}

function titleContent(html) {
  const match = String(html || "").match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return decodeHtml(match?.[1] || "");
}

function cleanSmartStoreName(value) {
  return stripTags(value)
    .replace(/^판매자정보\s*:\s*/i, "")
    .replace(/\s*:\s*네이버\s*스마트스토어\s*$/i, "")
    .replace(/\s*네이버\s*스마트스토어\s*$/i, "")
    .trim();
}

function parseNaverNumber(value) {
  const number = Number(String(value || "").replace(/[^\d]/g, ""));
  return Number.isFinite(number) ? number : 0;
}

function extractProductId(value) {
  return productIdCandidates(value)[0] || "";
}

function clientRateKey(request) {
  const forwarded = request.headers.get("x-forwarded-for") || "";
  return forwarded.split(",")[0].trim() || request.headers.get("x-real-ip") || "anonymous";
}

function checkRateLimit(request) {
  if (isLocalRequest(request)) return { allowed: true };
  const now = Date.now();
  const key = clientRateKey(request);
  const fresh = (rankRateBucket.get(key) || []).filter((time) => now - time < RANK_RATE_WINDOW_MS);

  if (fresh.length >= RANK_RATE_LIMIT) {
    rankRateBucket.set(key, fresh);
    const retryAfter = Math.max(1, Math.ceil((RANK_RATE_WINDOW_MS - (now - fresh[0])) / 1000));
    return { allowed: false, retryAfter };
  }

  fresh.push(now);
  rankRateBucket.set(key, fresh);

  if (rankRateBucket.size > 1000) {
    for (const [bucketKey, times] of rankRateBucket.entries()) {
      const activeTimes = times.filter((time) => now - time < RANK_RATE_WINDOW_MS);
      if (activeTimes.length) rankRateBucket.set(bucketKey, activeTimes);
      else rankRateBucket.delete(bucketKey);
    }
  }

  return { allowed: true };
}

async function fetchJson(url, options = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Number(options.timeoutMs || 15000));
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    const text = await response.text();
    let payload = null;
    try {
      payload = text ? JSON.parse(text) : null;
    } catch {
      payload = { raw: text };
    }

    if (!response.ok) {
      const message = [payload?.message, payload?.detail]
        .map((value) => normalizeText(value))
        .filter(Boolean)
        .join(":");
      const error = new Error(message || payload?.errorMessage || `HTTP ${response.status}`);
      error.code = normalizeText(payload?.message || payload?.code || "");
      error.detail = normalizeText(payload?.detail || "");
      error.status = response.status;
      throw error;
    }
    return payload;
  } catch (error) {
    if (controller.signal.aborted) {
      const timeoutError = new Error("shopping_rank_provider_timeout");
      timeoutError.code = "shopping_rank_provider_timeout";
      timeoutError.status = 504;
      timeoutError.retryable = true;
      throw timeoutError;
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchText(url, options = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Number(options.timeoutMs || 12000));
  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal,
      headers: {
        "accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "user-agent": "Mozilla/5.0 MomentInsightBot/1.0",
        ...(options.headers || {}),
      },
    });
    if (!response.ok) return "";
    return await response.text();
  } finally {
    clearTimeout(timeout);
  }
}

function productUrlItem(targetUrl, productId, overrides = {}) {
  const safeUrl = safeProductUrl(targetUrl);
  const id = productId || extractProductId(targetUrl);
  const catalogIds = uniqueValues([...(overrides.catalogIds || []), ...catalogIdCandidates(targetUrl)]);
  if (!safeUrl && !id) return null;
  return {
    rank: null,
    productId: id,
    title: "",
    link: safeUrl,
    image: "",
    mallName: "",
    lprice: 0,
    hprice: 0,
    brand: "",
    maker: "",
    category1: "",
    category2: "",
    category3: "",
    category4: "",
    productType: "",
    catalogId: catalogIds[0] || "",
    catalogIds,
    source: "product_url",
    ...overrides,
  };
}

async function fetchProductMetadata(targetUrl, productId, options = {}) {
  const safeUrl = safeProductUrl(targetUrl);
  if (!safeUrl) return productUrlItem(targetUrl, productId);

  const html = await fetchText(safeUrl, { timeoutMs: Number(options.timeoutMs || 4500) });
  if (!html) return productUrlItem(targetUrl, productId);

  const parsed = new URL(safeUrl);
  const ogTitle = metaContent(html, ["og:title", "twitter:title"]);
  const rawTitle = ogTitle || titleContent(html);
  const title = stripTags(rawTitle)
    .replace(/\s*[:|-]\s*네이버\s*(쇼핑|스마트스토어)?\s*$/i, "")
    .replace(/\s*네이버\s*(쇼핑|스마트스토어)\s*$/i, "")
    .trim();
  const image = metaContent(html, ["og:image", "twitter:image"]);
  const description = metaContent(html, ["og:description", "description"]);
  const price = parseNaverNumber(
    metaContent(html, ["product:price:amount", "og:price:amount"]) ||
    html.match(/"(?:salePrice|lowPrice|price|lprice)"\s*:\s*"?([0-9,]+)"?/i)?.[1] ||
    description.match(/([0-9,]+)\s*원/)?.[1]
  );
  const storePath = parsed.hostname === "smartstore.naver.com" || parsed.hostname === "brand.naver.com"
    ? decodeURIComponent(parsed.pathname.split("/").filter(Boolean)[0] || "")
    : "";
  const catalogIds = extractCatalogIdsFromHtml(html);

  const blockedTitle = title === "네이버쇼핑" && !image && !price;
  const blockedBody = /쇼핑 서비스 접속이 일시적으로 제한|content_error/i.test(html);

  return productUrlItem(targetUrl, productId, {
    title: blockedTitle || blockedBody ? "" : title,
    image,
    mallName: storePath || "",
    lprice: price,
    catalogId: catalogIds[0] || "",
    catalogIds,
  });
}

async function fetchStoreMetadata(targetUrl, productId, options = {}) {
  const safeUrl = safeProductUrl(targetUrl);
  const slug = smartStoreSlug(safeUrl);
  if (!safeUrl || !slug) return null;

  const parsed = new URL(safeUrl);
  const profileUrl = `https://${parsed.hostname.replace(/^m\./i, "")}/${encodeURIComponent(slug)}/profile`;
  const html = await fetchText(profileUrl, { timeoutMs: Number(options.timeoutMs || 4500) });
  if (!html) return null;

  const channelNameMatch = html.match(/"channelName"\s*:\s*"([^"]+)"/i);
  const channelName = channelNameMatch?.[1]
    ? decodeHtml(channelNameMatch[1].replace(/\\u002F/gi, "/"))
    : "";
  const ogTitle = metaContent(html, ["og:title", "twitter:title"]);
  const rawTitle = ogTitle || titleContent(html);
  const mallName = cleanSmartStoreName(channelName || rawTitle);
  if (!mallName) return null;

  return productUrlItem(targetUrl, productId, {
    mallName,
    source: "store_profile",
  });
}

function trustedStableCrossPageProof(proof, items, keyword) {
  if (!proof || typeof proof !== "object" || Array.isArray(proof)) return null;
  const allowedKeys = new Set([
    "version",
    "passCount",
    "pageCount",
    "pageSize",
    "captureIds",
    "passDigests",
    "collisionDigest",
  ]);
  if (Object.keys(proof).some((key) => !allowedKeys.has(key))) return null;
  const captureIds = Array.isArray(proof.captureIds) ? proof.captureIds : [];
  const passDigests = Array.isArray(proof.passDigests) ? proof.passDigests : [];
  if (proof.version !== STABLE_CROSS_PAGE_PROOF_VERSION
    || proof.passCount !== STABLE_CROSS_PAGE_PASS_COUNT
    || proof.pageCount !== STABLE_CROSS_PAGE_PAGE_COUNT
    || proof.pageSize !== NAVER_SHOPPING_PAGE_SIZE
    || captureIds.length !== STABLE_CROSS_PAGE_PASS_COUNT
    || !captureIds.every((captureId) => (
      typeof captureId === "string" && STABLE_CAPTURE_ID_PATTERN.test(captureId)
    ))
    || captureIds[0] === captureIds[1]
    || passDigests.length !== STABLE_CROSS_PAGE_PASS_COUNT
    || !passDigests.every((digest) => (
      typeof digest === "string" && SHA256_HEX_PATTERN.test(digest)
    ))
    || typeof proof.collisionDigest !== "string"
    || !SHA256_HEX_PATTERN.test(proof.collisionDigest)) {
    return null;
  }
  try {
    const recalculatedWindowDigest = stableWindowDigest(items, { keyword });
    const recalculatedCollisionDigest = stableCollisionDigest(items);
    if (passDigests[0] !== passDigests[1]
      || passDigests[0] !== recalculatedWindowDigest
      || proof.collisionDigest !== recalculatedCollisionDigest) {
      return null;
    }
  } catch {
    return null;
  }
  return {
    version: STABLE_CROSS_PAGE_PROOF_VERSION,
    passCount: STABLE_CROSS_PAGE_PASS_COUNT,
    pageCount: STABLE_CROSS_PAGE_PAGE_COUNT,
    pageSize: NAVER_SHOPPING_PAGE_SIZE,
    captureIds: captureIds.slice(),
    passDigests: passDigests.slice(),
    collisionDigest: proof.collisionDigest,
  };
}

function trustedStableFiniteWindowProof(proof, items, keyword, marketTotal) {
  if (!proof || typeof proof !== "object" || Array.isArray(proof)) return null;
  const allowedKeys = new Set([
    "version",
    "passCount",
    "pageCount",
    "pageSize",
    "captureIds",
    "passDigests",
    "marketTotal",
    "checkedCount",
  ]);
  if (Object.keys(proof).some((key) => !allowedKeys.has(key))) return null;
  const captureIds = Array.isArray(proof.captureIds) ? proof.captureIds : [];
  const passDigests = Array.isArray(proof.passDigests) ? proof.passDigests : [];
  if (proof.version !== STABLE_FINITE_WINDOW_PROOF_VERSION
    || proof.passCount !== STABLE_CROSS_PAGE_PASS_COUNT
    || proof.pageCount !== STABLE_CROSS_PAGE_PAGE_COUNT
    || proof.pageSize !== NAVER_SHOPPING_PAGE_SIZE
    || captureIds.length !== STABLE_CROSS_PAGE_PASS_COUNT
    || !captureIds.every((captureId) => (
      typeof captureId === "string" && STABLE_CAPTURE_ID_PATTERN.test(captureId)
    ))
    || captureIds[0] === captureIds[1]
    || passDigests.length !== STABLE_CROSS_PAGE_PASS_COUNT
    || !passDigests.every((digest) => (
      typeof digest === "string" && SHA256_HEX_PATTERN.test(digest)
    ))
    || proof.marketTotal !== marketTotal
    || proof.checkedCount !== items.length) return null;
  try {
    const digest = stableFiniteWindowDigest(items, { keyword, marketTotal });
    if (passDigests[0] !== passDigests[1] || passDigests[0] !== digest) return null;
  } catch {
    return null;
  }
  return {
    version: STABLE_FINITE_WINDOW_PROOF_VERSION,
    passCount: STABLE_CROSS_PAGE_PASS_COUNT,
    pageCount: STABLE_CROSS_PAGE_PAGE_COUNT,
    pageSize: NAVER_SHOPPING_PAGE_SIZE,
    captureIds: captureIds.slice(),
    passDigests: passDigests.slice(),
    marketTotal,
    checkedCount: items.length,
  };
}

function trustedStableRenderedOrderProof(proof, items, keyword) {
  if (!proof || typeof proof !== "object" || Array.isArray(proof)) return null;
  const allowedKeys = new Set([
    "version",
    "passCount",
    "pageCount",
    "pageSize",
    "captureIds",
    "passDigests",
    "structureDigests",
  ]);
  if (Object.keys(proof).some((key) => !allowedKeys.has(key))) return null;
  const captureIds = Array.isArray(proof.captureIds) ? proof.captureIds : [];
  const passDigests = Array.isArray(proof.passDigests) ? proof.passDigests : [];
  const structureDigests = Array.isArray(proof.structureDigests)
    ? proof.structureDigests
    : [];
  if (proof.version !== STABLE_RENDERED_ORDER_PROOF_VERSION
    || proof.passCount !== STABLE_CROSS_PAGE_PASS_COUNT
    || proof.pageCount !== STABLE_CROSS_PAGE_PAGE_COUNT
    || proof.pageSize !== NAVER_SHOPPING_PAGE_SIZE
    || captureIds.length !== STABLE_CROSS_PAGE_PASS_COUNT
    || !captureIds.every((captureId) => (
      typeof captureId === "string" && STABLE_CAPTURE_ID_PATTERN.test(captureId)
    ))
    || captureIds[0] === captureIds[1]
    || passDigests.length !== STABLE_CROSS_PAGE_PASS_COUNT
    || !passDigests.every((digest) => (
      typeof digest === "string" && SHA256_HEX_PATTERN.test(digest)
    ))
    || structureDigests.length !== STABLE_CROSS_PAGE_PASS_COUNT
    || !structureDigests.every((digest) => (
      typeof digest === "string" && SHA256_HEX_PATTERN.test(digest)
    ))) return null;
  try {
    const digest = stableRenderedOrderWindowDigest(items, { keyword });
    if (passDigests[0] !== passDigests[1]
      || passDigests[0] !== digest) return null;
  } catch {
    return null;
  }
  return {
    version: STABLE_RENDERED_ORDER_PROOF_VERSION,
    passCount: STABLE_CROSS_PAGE_PASS_COUNT,
    pageCount: STABLE_CROSS_PAGE_PAGE_COUNT,
    pageSize: NAVER_SHOPPING_PAGE_SIZE,
    captureIds: captureIds.slice(),
    passDigests: passDigests.slice(),
    structureDigests: structureDigests.slice(),
  };
}

function trustedCollectorWindow(payload, options = {}) {
  const expectedKeyword = normalizeText(options.keyword);
  const expectedLimit = Math.max(1, Math.min(
    NAVER_SHOPPING_ORGANIC_WINDOW_MAX,
    Number(options.maxRank || NAVER_SHOPPING_ORGANIC_WINDOW_MAX),
  ));
  const source = normalizeText(payload?.source);
  const rankEvidence = normalizeText(payload?.rankEvidence);
  const schemaVersion = normalizeText(payload?.schemaVersion);
  const keyword = normalizeText(payload?.keyword);
  const collectionId = normalizeText(payload?.collectionId || payload?.snapshotId);
  const collectedAt = normalizeText(payload?.collectedAt);
  const items = Array.isArray(payload?.items) ? payload.items : null;
  const marketTotalStatus = normalizeText(payload?.marketTotalStatus);
  const marketTotal = marketTotalStatus === "verified" ? Number(payload?.marketTotal) : null;
  const checkedCount = Number(payload?.checkedCount);
  const rawCount = Number(payload?.rawCount ?? checkedCount);
  const excludedAdCount = Number(payload?.excludedAdCount || 0);
  const complete = payload?.complete === true;
  const sourceExhausted = payload?.sourceExhausted === true;
  const collectedAtTime = Date.parse(collectedAt);
  const sequentialRanks = items?.every((item, index) => (
    item
    && typeof item === "object"
    && !Array.isArray(item)
    && item.isAd === false
    && item.isOrganic === true
    && !isAdItem(item)
    && Number(item.organicRank) === index + 1
    && Boolean(
      numericId(item.productId)
      || numericId(item.sellerProductId)
      || numericId(item.catalogId)
      || safeProductUrl(item.link)
    )
    && Boolean(normalizeText(item.title))
    && (item.catalogSellerProductIds === undefined || (
      classifyNaverProductType(item.productType).isPriceCompareCatalog
      && Array.isArray(item.catalogSellerProductIds)
      && item.catalogSellerProductIds.length <= MAX_CATALOG_SELLER_PRODUCT_IDS
      && item.catalogSellerProductIds.length === new Set(item.catalogSellerProductIds).size
      && item.catalogSellerProductIds.every((id) => typeof id === "string" && /^[0-9]{5,80}$/u.test(id))
    ))
  ));
  const identityOrigins = new Map();
  let crossPageDuplicate = false;
  const identityKeys = (items || []).map((item, index) => {
    const isCatalogResult = classifyNaverProductType(item?.productType).isPriceCompareCatalog;
    const sellerProductId = numericId(item?.sellerProductId);
    const catalogId = numericId(item?.catalogId);
    const productId = numericId(item?.productId);
    const urlKey = canonicalUrlKey(item?.link, { includeSearch: true });
    const signals = !isCatalogResult && sellerProductId
      ? [`seller:${sellerProductId}`]
      : isCatalogResult
        ? [catalogId ? `catalog:${catalogId}` : productId ? `product:${productId}` : ""].filter(Boolean)
        : urlKey
          ? [`url:${urlKey}`]
          : productId
            ? [`product:${productId}`]
            : catalogId
              ? [`catalog:${catalogId}`]
              : [];
    for (const signal of signals) {
      const originRank = identityOrigins.get(signal);
      const currentRank = index + 1;
      if (originRank != null
        && Math.ceil(originRank / NAVER_SHOPPING_PAGE_SIZE)
          !== Math.ceil(currentRank / NAVER_SHOPPING_PAGE_SIZE)) crossPageDuplicate = true;
      if (originRank == null) identityOrigins.set(signal, currentRank);
    }
    return signals.join("|");
  }).filter(Boolean);
  // 1.1.29: a rendered-order proof (two independent captures reproducing the
  // whole ordered window) also proves cross-page repeats, exactly as the
  // stable full-window proof does for the strict pass. A window carrying it
  // must not also carry a stable full-window proof.
  const stableRenderedOrderProof = expectedLimit === NAVER_SHOPPING_ORGANIC_WINDOW_MAX
    && checkedCount === NAVER_SHOPPING_ORGANIC_WINDOW_MAX
    && items?.length === NAVER_SHOPPING_ORGANIC_WINDOW_MAX
    && marketTotalStatus === "verified"
    && Number.isInteger(marketTotal)
    && marketTotal >= NAVER_SHOPPING_ORGANIC_WINDOW_MAX
    ? trustedStableRenderedOrderProof(payload?.renderedOrderProof, items, keyword)
    : null;
  const renderedOrderEvidenceValid = payload?.renderedOrderProof === undefined
    || Boolean(stableRenderedOrderProof);
  const stableCrossPageProof = crossPageDuplicate
    && payload?.renderedOrderProof === undefined
    && expectedLimit === NAVER_SHOPPING_ORGANIC_WINDOW_MAX
    && checkedCount === NAVER_SHOPPING_ORGANIC_WINDOW_MAX
    && items?.length === NAVER_SHOPPING_ORGANIC_WINDOW_MAX
    ? trustedStableCrossPageProof(payload?.crossPageProof, items, keyword)
    : null;
  // 1.1.32: a finite market repeats products across pages too (탄소매트: 289 rows, the same
  // seller product on pages 3·4, 5·6, 6·7). The two-capture finite digest carries every slot,
  // so it proves those repeats; such a window must carry no other proof.
  const stableFiniteWindowProof = expectedLimit === NAVER_SHOPPING_ORGANIC_WINDOW_MAX
    && checkedCount > 0
    && checkedCount < NAVER_SHOPPING_ORGANIC_WINDOW_MAX
    && sourceExhausted
    && marketTotalStatus === "verified"
    && marketTotal === checkedCount
    && items?.length === checkedCount
    ? trustedStableFiniteWindowProof(payload?.finiteWindowProof, items, keyword, marketTotal)
    : null;
  const duplicateEvidenceValid = crossPageDuplicate
    ? (payload?.finiteWindowProof !== undefined
      ? payload?.crossPageProof === undefined
        && payload?.renderedOrderProof === undefined
        && Boolean(stableFiniteWindowProof)
      : (payload?.renderedOrderProof === undefined
        ? Boolean(stableCrossPageProof)
        : payload?.crossPageProof === undefined && Boolean(stableRenderedOrderProof)))
    : payload?.crossPageProof === undefined;
  const finiteEvidenceValid = payload?.finiteWindowProof === undefined
    || Boolean(stableFiniteWindowProof);
  // 1.1.35 가벼운 수집: 정한 깊이까지 한 번만 읽은 창(표식 검사는 local-worker-contract 의
  // validateLightLocalWorkerWindow). 증명을 함께 싣지 않고, 두 쪽에 걸친 같은 상품은 보인 자리대로 둔다.
  const light = options.light === true;
  const lightEvidenceValid = light
    ? payload?.lightWindow !== undefined
      && payload?.crossPageProof === undefined
      && payload?.finiteWindowProof === undefined
      && payload?.renderedOrderProof === undefined
    : payload?.lightWindow === undefined;
  const coverageComplete = light || checkedCount >= expectedLimit || sourceExhausted;
  if (
    !lightEvidenceValid
    || !payload
    || typeof payload !== "object"
    || Array.isArray(payload)
    || payload.ok !== true
    || schemaVersion !== NAVER_SHOPPING_ORGANIC_WINDOW_SCHEMA
    || source !== "naver_shopping_results_collector"
    || rankEvidence !== "naver_shopping_organic_list"
    || !collectionId
    || !Number.isFinite(collectedAtTime)
    || !keyword
    || (expectedKeyword && keyword !== expectedKeyword)
    || !items
    || (marketTotalStatus !== "verified" && marketTotalStatus !== "unavailable")
    || (marketTotalStatus === "verified" && (!Number.isInteger(marketTotal) || marketTotal < 0 || marketTotal < checkedCount))
    || (marketTotalStatus === "unavailable" && payload?.marketTotal !== null)
    || !Number.isInteger(checkedCount)
    || checkedCount < 0
    || checkedCount !== items.length
    || checkedCount > expectedLimit
    || !Number.isInteger(rawCount)
    || rawCount < checkedCount
    || !Number.isInteger(excludedAdCount)
    || excludedAdCount < 0
    || rawCount < checkedCount + excludedAdCount
    || !sequentialRanks
    || identityKeys.length !== items.length
    || (!light && !duplicateEvidenceValid)
    || !finiteEvidenceValid
    || !renderedOrderEvidenceValid
    || !complete
    || payload?.partial !== false
    || complete !== coverageComplete
  ) {
    throw new Error("shopping_rank_provider_untrusted_evidence");
  }
  const {
    crossPageProof: _untrustedCrossPageProof,
    finiteWindowProof: _untrustedFiniteWindowProof,
    renderedOrderProof: _untrustedRenderedOrderProof,
    ...trustedPayload
  } = payload;
  return {
    ...trustedPayload,
    schemaVersion,
    keyword,
    collectionId,
    collectedAt: new Date(collectedAtTime).toISOString(),
    items,
    marketTotal,
    marketTotalStatus,
    checkedCount,
    rawCount,
    excludedAdCount,
    complete,
    partial: false,
    sourceExhausted,
    source,
    rankEvidence,
    ...(stableCrossPageProof ? { crossPageProof: stableCrossPageProof } : {}),
    ...(stableFiniteWindowProof ? { finiteWindowProof: stableFiniteWindowProof } : {}),
    ...(stableRenderedOrderProof ? { renderedOrderProof: stableRenderedOrderProof } : {}),
  };
}

function pruneShoppingProviderPageCache(now = Date.now()) {
  for (const [key, entry] of shoppingProviderPageCache.entries()) {
    if (!entry || entry.expiresAt <= now) shoppingProviderPageCache.delete(key);
  }
  while (shoppingProviderPageCache.size > SHOPPING_PROVIDER_CACHE_MAX) {
    const oldestKey = shoppingProviderPageCache.keys().next().value;
    if (oldestKey === undefined) break;
    shoppingProviderPageCache.delete(oldestKey);
  }
}

async function requestExternalShoppingWindow(env, keyword, maxRank) {
  const normalizedLimit = Math.max(1, Math.min(
    NAVER_SHOPPING_ORGANIC_WINDOW_MAX,
    Number(maxRank || NAVER_SHOPPING_ORGANIC_WINDOW_MAX),
  ));
  const providerTimeoutMs = shoppingProviderRequestTimeoutMs(
    process.env.MI_NAVER_SHOPPING_PROVIDER_TIMEOUT_MS || SHOPPING_PROVIDER_TIMEOUT_MS,
  );
  const payload = await fetchJson(env.providerUrl, {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.providerKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      schemaVersion: NAVER_SHOPPING_ORGANIC_WINDOW_SCHEMA,
      keyword,
      limit: normalizedLimit,
      sort: "relevance",
      rankPolicy: "organic_only",
      deadlineAt: new Date(Date.now() + providerTimeoutMs).toISOString(),
    }),
    timeoutMs: providerTimeoutMs,
  });
  return trustedCollectorWindow(payload, { keyword, maxRank: normalizedLimit });
}

async function fetchExternalShoppingWindow(env, keyword, maxRank) {
  const now = Date.now();
  pruneShoppingProviderPageCache(now);
  const normalizedLimit = Math.max(1, Math.min(
    NAVER_SHOPPING_ORGANIC_WINDOW_MAX,
    Number(maxRank || NAVER_SHOPPING_ORGANIC_WINDOW_MAX),
  ));
  const cacheKey = `${normalizeUrl(env.providerUrl)}\n${normalizeText(keyword).toLowerCase()}\n${normalizedLimit}`;
  const cached = shoppingProviderPageCache.get(cacheKey);
  if (cached && cached.expiresAt > now) return cached.promise;

  const promise = requestExternalShoppingWindow(env, keyword, normalizedLimit)
    .catch((error) => {
      const current = shoppingProviderPageCache.get(cacheKey);
      if (current?.promise === promise) shoppingProviderPageCache.delete(cacheKey);
      throw error;
    });
  shoppingProviderPageCache.set(cacheKey, {
    expiresAt: now + Math.max(1_000, SHOPPING_PROVIDER_CACHE_TTL_MS),
    promise,
  });
  pruneShoppingProviderPageCache(now);
  return promise;
}

async function fetchShoppingWindow(env, keyword, maxRank = NAVER_SHOPPING_ORGANIC_WINDOW_MAX) {
  if (isMobileTopFallbackMode(env)) {
    return collectMobileTopFallbackWindow(keyword, {
      timeoutMs: Math.min(8_000, shoppingProviderRequestTimeoutMs()),
    });
  }
  if (hasShoppingRankProviderConfig(env)) return fetchExternalShoppingWindow(env, keyword, maxRank);
  const error = new Error("shopping_rank_source_not_configured");
  error.code = SHOPPING_RANK_SOURCE_NOT_CONFIGURED;
  error.status = 503;
  error.retryable = false;
  throw error;
}

function itemProductId(item) {
  return String(item?.productId || extractProductId(item?.link) || "");
}

function itemSellerProductIds(item) {
  return uniqueValues([
    numericId(item?.sellerProductId),
    numericId(item?.channelProductId),
    numericId(item?.originalMallProductId),
    ...(Array.isArray(item?.sellerProductIds) ? item.sellerProductIds.map(numericId) : []),
    ...sellerProductIdCandidates(item?.link),
  ]);
}

function itemCatalogIds(item) {
  const productType = classifyNaverProductType(item?.productType);
  return uniqueValues([
    numericId(item?.catalogId),
    numericId(item?.linkedCatalogId),
    ...catalogIdCandidates(item?.link),
    ...(productType.isPriceCompareCatalog ? [item?.productId] : []),
  ]);
}

function isTruthyAdValue(value) {
  if (value === true) return true;
  if (typeof value === "number") return value > 0;
  const text = normalizeText(value).toLowerCase();
  if (!text) return false;
  return ["true", "1", "y", "yes", "ad", "ads", "sponsored", "paid", "광고"].includes(text);
}

function normalizedAdKey(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9가-힣]+/g, "");
}

function isAdTypeValue(value) {
  const text = normalizeText(value).toLowerCase().replace(/[^a-z0-9가-힣]+/g, "");
  return [
    "ad",
    "ads",
    "advertising",
    "advertisement",
    "sponsored",
    "paid",
    "promoted",
    "supersaving",
    "brandad",
    "광고",
    "광고상품",
  ].includes(text);
}

function isAdItem(item) {
  if (!item || typeof item !== "object") return false;
  const flagKeys = new Set([
    "ad",
    "ads",
    "isad",
    "isadproduct",
    "sponsored",
    "issponsored",
    "advertising",
    "isadvertising",
    "promoted",
    "ispromoted",
    "paid",
    "ispaid",
  ]);
  const evidenceKeys = new Set([
    "adid",
    "advertisingid",
    "sponsorid",
    "sponsoredid",
  ]);
  const typeKeys = new Set([
    "adtype",
    "advertisingtype",
    "itemtype",
    "contenttype",
    "resulttype",
    "listingtype",
    "exposuretype",
    "sourcetype",
  ]);

  return Object.entries(item).some(([key, value]) => {
    const normalizedKey = normalizedAdKey(key);
    if (flagKeys.has(normalizedKey)) return isTruthyAdValue(value);
    if (evidenceKeys.has(normalizedKey)) return Boolean(normalizeText(value));
    if (typeKeys.has(normalizedKey)) return isAdTypeValue(value);
    return false;
  });
}

function matchTargetItem(item, target) {
  const targetIds = Array.isArray(target.productIds) ? target.productIds : uniqueValues([target.productId]);
  const targetMode = target.targetMode || (target.catalogIds?.length ? "catalog" : "product");
  const itemType = classifyNaverProductType(item?.productType);
  if (targetMode === "catalog" && !itemType.isPriceCompareCatalog) {
    return { matched: false };
  }
  // The OpenAPI productId is not the seller page product number. Seller products
  // must match the numeric ID embedded in the result link; catalogs use catalog IDs.
  const itemIds = targetMode === "catalog" ? itemCatalogIds(item) : itemSellerProductIds(item);
  const matchedProductId = itemIds.find((id) => targetIds.includes(id));
  if (matchedProductId) {
    return {
      matched: true,
      matchType: "product_id",
      matchedProductId,
      matchEvidence: targetMode === "catalog" ? "catalog_id" : "seller_link_product_id",
    };
  }

  return { matched: false, matchType: "" };
}

function classifyNaverProductType(value) {
  const type = Number(value || 0);
  const groupByType = {
    1: "일반상품",
    2: "일반상품",
    3: "일반상품",
    4: "중고상품",
    5: "중고상품",
    6: "중고상품",
    7: "단종상품",
    8: "단종상품",
    9: "단종상품",
    10: "판매예정상품",
    11: "판매예정상품",
    12: "판매예정상품",
  };
  const priceCompareCatalog = [1, 4, 7, 10].includes(type);
  const priceCompareMatched = [3, 6, 9, 12].includes(type);
  const priceCompareUnmatched = [2, 5, 8, 11].includes(type);

  if (!type) {
    return {
      productType: "",
      group: "",
      kind: "unknown",
      label: "상품 형태 확인 필요",
      note: "검증된 네이버 쇼핑 오가닉 결과에서 상품 형태를 확인하지 못했습니다.",
      isPriceCompareCatalog: false,
      isMatchedSingle: false,
      isSingleProduct: false,
    };
  }

  if (priceCompareCatalog) {
    return {
      productType: String(type),
      group: groupByType[type] || "",
      kind: "catalog",
      label: "원부형",
      note: "여러 판매처가 묶이는 가격비교 원부 상품입니다.",
      isPriceCompareCatalog: true,
      isMatchedSingle: false,
      isSingleProduct: false,
    };
  }

  if (priceCompareMatched) {
    return {
      productType: String(type),
      group: groupByType[type] || "",
      kind: "matched_single",
      label: "단일형",
      note: "가격비교 원부에 묶인 판매처 단일 상품입니다.",
      isPriceCompareCatalog: false,
      isMatchedSingle: true,
      isSingleProduct: true,
    };
  }

  if (priceCompareUnmatched) {
    return {
      productType: String(type),
      group: groupByType[type] || "",
      kind: "single",
      label: "단일형",
      note: "가격비교 원부에 묶이지 않은 일반 단일 상품입니다.",
      isPriceCompareCatalog: false,
      isMatchedSingle: false,
      isSingleProduct: true,
    };
  }

  return {
    productType: String(type),
    group: groupByType[type] || "",
    kind: "unknown",
    label: "상품 형태 확인 필요",
    note: "네이버 쇼핑 API의 상품 타입을 해석하지 못했습니다.",
    isPriceCompareCatalog: false,
    isMatchedSingle: false,
    isSingleProduct: false,
  };
}

function buildRankTarget({ targetProductId = "", targetUrl = "", targetMallName = "", targetProductTitle = "", targetCatalogId = "", targetMode = "" } = {}) {
  const explicitCatalogId = numericId(targetCatalogId);
  const explicitProductId = numericId(targetProductId);
  const urlCatalogIds = catalogIdCandidates(targetUrl);
  const urlProductIds = productIdCandidates(targetUrl);
  const identityConflict = Boolean(
    (explicitCatalogId && urlCatalogIds.length && !urlCatalogIds.includes(explicitCatalogId))
    || (explicitProductId && urlProductIds.length && !urlProductIds.includes(explicitProductId)),
  );
  const targetCatalogIds = uniqueValues([
    explicitCatalogId,
    ...urlCatalogIds,
  ]);
  const resolvedProductIds = targetCatalogIds.length
    ? targetCatalogIds
    : (urlProductIds.length ? urlProductIds : uniqueValues([explicitProductId]));
  const targetProductIds = identityConflict ? [] : resolvedProductIds;
  const hasDirectTarget = targetProductIds.length > 0;
  return {
    productId: targetProductIds[0] || "",
    productIds: targetProductIds,
    catalogId: targetCatalogIds[0] || "",
    catalogIds: targetCatalogIds,
    sourceUrl: safeProductUrl(targetUrl),
    normalizedUrl: normalizeUrl(targetUrl),
    urlKeys: hasDirectTarget ? uniqueValues([canonicalUrlKey(targetUrl)]) : [],
    hasDirectTarget,
    identityConflict,
    mallName: normalizeText(targetMallName),
    productTitle: normalizeText(targetProductTitle),
    targetMode: targetMode || (targetCatalogIds.length ? "catalog" : "product"),
    targetModeLabel: targetCatalogIds.length ? "원부 기준" : "상품 기준",
  };
}

async function resolveRankTarget({ targetProductId = "", targetUrl = "", targetMallName = "", targetProductTitle = "", targetCatalogId = "" } = {}) {
  let target = buildRankTarget({ targetProductId, targetUrl, targetMallName, targetProductTitle, targetCatalogId });
  let metadataItem = null;

  if (target.catalogIds.length || !targetUrl) {
    return { target, metadataItem };
  }

  metadataItem = await fetchProductMetadata(targetUrl, target.productId, { timeoutMs: 4500 }).catch(() => null);
  if (!metadataItem?.mallName) {
    const storeMetadata = await fetchStoreMetadata(targetUrl, target.productId, { timeoutMs: 4500 }).catch(() => null);
    if (storeMetadata?.mallName) {
      metadataItem = {
        ...(metadataItem || productUrlItem(targetUrl, target.productId)),
        mallName: storeMetadata.mallName,
        source: metadataItem?.source === "product_url" ? "product_url_store_profile" : metadataItem?.source || "store_profile",
      };
    }
  }
  target.mallName = target.mallName || normalizeText(metadataItem?.mallName);
  target.productTitle = target.productTitle || normalizeText(metadataItem?.title);

  return { target, metadataItem };
}

function serializeItem(item, rank) {
  const productTypeInfo = classifyNaverProductType(item?.productType);
  const normalizedRank = Number(rank || 0);
  const isAd = isAdItem(item);
  const page = normalizedRank > 0 ? Math.ceil(normalizedRank / NAVER_SHOPPING_PAGE_SIZE) : null;
  const position = normalizedRank > 0
    ? ((normalizedRank - 1) % NAVER_SHOPPING_PAGE_SIZE) + 1
    : null;
  return {
    rank: normalizedRank || null,
    page,
    position,
    pageSize: NAVER_SHOPPING_PAGE_SIZE,
    rankBasis: "naver_shopping_organic_rank",
    productId: itemProductId(item),
    sellerProductId: numericId(item?.sellerProductId) || extractProductId(item?.link),
    catalogId: numericId(item?.catalogId) || itemCatalogIds(item)[0] || "",
    linkedCatalogId: numericId(item?.linkedCatalogId) || "",
    catalogSellerProductIds: catalogSellerProductIds(item),
    title: stripTags(item?.title),
    link: item?.link || "",
    image: item?.image || "",
    mallName: item?.mallName || "",
    lprice: parseNaverNumber(item?.lprice),
    hprice: parseNaverNumber(item?.hprice),
    brand: item?.brand || "",
    maker: item?.maker || "",
    category1: item?.category1 || "",
    category2: item?.category2 || "",
    category3: item?.category3 || "",
    category4: item?.category4 || "",
    productType: item?.productType || "",
    productTypeInfo,
    productKind: productTypeInfo.kind,
    productKindLabel: productTypeInfo.label,
    productKindNote: productTypeInfo.note,
    isPriceCompareCatalog: productTypeInfo.isPriceCompareCatalog,
    isMatchedSingle: productTypeInfo.isMatchedSingle,
    isSingleProduct: productTypeInfo.isSingleProduct,
    isAd,
    isOrganic: !isAd,
    organicRank: normalizedRank || null,
  };
}

function selectRepresentativeExposure(productExposureItems = []) {
  const rankedItems = (Array.isArray(productExposureItems) ? productExposureItems : [])
    .filter((item) => item?.isAd !== true && item?.isOrganic !== false)
    .filter((item) => Number.isInteger(Number(item?.rank)) && Number(item.rank) > 0)
    .sort((a, b) => Number(a.rank) - Number(b.rank));
  const exactItem = rankedItems.find((item) => item?.isExactTarget) || null;
  const relatedCatalog = rankedItems.find((item) => item?.isRelatedCatalog) || null;
  const representativeItem = relatedCatalog && (!exactItem || Number(relatedCatalog.rank) < Number(exactItem.rank))
    ? relatedCatalog
    : (exactItem || relatedCatalog || null);
  const trackingRankSource = representativeItem?.isRelatedCatalog
    ? "related_catalog"
    : (representativeItem?.isExactTarget ? "exact_product" : "not_found");

  return {
    representativeItem,
    exactItem,
    relatedCatalog,
    trackingRankSource,
    trackingRankSourceLabel: trackingRankSource === "related_catalog"
      ? "원부 기준"
      : (trackingRankSource === "exact_product" ? "정확 상품 기준" : "미발견"),
    rankSelectionBasis: "best_of_exact_product_and_related_catalog",
  };
}

function mallNameKey(value) {
  return normalizeText(value)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

function directlyRelatedCatalogItemsFromOrganic(organicItems, target) {
  if (target?.targetMode === "catalog") return [];
  const targetProductIds = new Set((target?.productIds || []).map(numericId).filter(Boolean));
  if (!targetProductIds.size) return [];
  return (organicItems || [])
    .filter((entry) => entry?.isOrganic !== false && !isAdItem(entry?.item))
    .filter((entry) => classifyNaverProductType(entry?.item?.productType).isPriceCompareCatalog)
    .filter((entry) => catalogSellerProductIds(entry.item).some((id) => targetProductIds.has(id)))
    .sort((left, right) => Number(left?.rank || 0) - Number(right?.rank || 0))
    .slice(0, 1)
    .map((entry) => ({
      ...serializeItem(entry.item, entry.rank),
      isExactTarget: false,
      isRelatedCatalog: true,
      exposureType: "related_catalog",
      exposureLabel: "관련 원부",
      relationBasis: "catalog_seller_product_id",
    }));
}

function productExposureItemsFromOrganic(organicItems, _matchedItem, target) {
  const directCatalogItems = directlyRelatedCatalogItemsFromOrganic(organicItems, target);
  // Seller -> parent-catalog ranking is trusted only when the collector returns
  // the exact seller product id in catalogSellerProductIds. Similar metadata is
  // display-only evidence and must never create a related_catalog rank.
  const relatedCatalogItems = directCatalogItems
    .filter((item, index, items) => items.findIndex((candidate) => (
      candidate.catalogId === item.catalogId && candidate.rank === item.rank
    )) === index)
    .sort((left, right) => Number(left?.rank || 0) - Number(right?.rank || 0))
    .slice(0, 1);
  const exactEntry = (organicItems || []).find((entry) => (
    entry?.isOrganic !== false
    && !isAdItem(entry?.item)
    && matchTargetItem(entry?.item, target).matched
  ));
  if (!exactEntry) return relatedCatalogItems;

  const exactMatch = matchTargetItem(exactEntry.item, target);
  const serializedExactItem = serializeItem(exactEntry.item, exactEntry.rank);
  const exactItem = {
    ...serializedExactItem,
    link: target?.targetMode === "product" && target?.sourceUrl ? target.sourceUrl : serializedExactItem.link,
    sourceLink: serializedExactItem.link,
    isExactTarget: true,
    isRelatedCatalog: false,
    exposureType: target?.targetMode === "catalog" ? "exact_catalog" : "exact_product",
    exposureLabel: target?.targetMode === "catalog" ? "조회 원부" : "상품 ID 일치",
    relationBasis: exactMatch.matchEvidence || "exact_target",
  };

  return [...relatedCatalogItems, exactItem]
    .sort((a, b) => Number(a.rank || 0) - Number(b.rank || 0));
}

function verifiedRelatedCatalogItemFromOrganic(
  organicItems,
  verifiedRelatedCatalogId,
  targetProductId = "",
) {
  const catalogId = numericId(verifiedRelatedCatalogId);
  const sellerProductId = numericId(targetProductId);
  if (!catalogId || !sellerProductId || catalogId === sellerProductId) return null;
  const catalogTarget = buildRankTarget({ targetCatalogId: catalogId });
  const matchedEntry = (organicItems || []).find((entry) => (
    entry?.isOrganic !== false
    && !isAdItem(entry?.item)
    && classifyNaverProductType(entry?.item?.productType).isPriceCompareCatalog
    && matchTargetItem(entry.item, catalogTarget).matched
  ));
  if (!matchedEntry) return null;
  const currentSellerIds = catalogSellerProductIds(matchedEntry.item);
  // A prior direct snapshot may select which catalog id to inspect, but it may
  // not manufacture current relationship evidence. The current collector row
  // must still carry the exact seller product id.
  if (!currentSellerIds.includes(sellerProductId)) return null;

  return {
    ...serializeItem(matchedEntry.item, matchedEntry.rank),
    isExactTarget: false,
    isRelatedCatalog: true,
    exposureType: "related_catalog",
    exposureLabel: "관련 원부",
    relationBasis: "catalog_seller_product_id",
    relationEvidenceSource: "prior_direct_catalog_seller_product_id",
  };
}

function sellerItemsFromOrganic(organicItems, matchedItem, target) {
  const matchedMallKey = mallNameKey(matchedItem?.mallName);
  if (!matchedMallKey) return [];

  return (organicItems || [])
    .filter((entry) => entry?.isOrganic !== false && !isAdItem(entry?.item))
    .filter((entry) => mallNameKey(entry?.item?.mallName) === matchedMallKey)
    .map((entry) => {
      const exactMatch = matchTargetItem(entry.item, target);
      return {
        ...serializeItem(entry.item, entry.rank),
        isExactTarget: exactMatch.matched,
        exactMatchType: exactMatch.matchType || "",
      };
    });
}

function findOrganicMatchInItems(items, target, options = {}) {
  const topItems = Array.isArray(options.topItems) ? options.topItems : [];
  const organicItems = Array.isArray(options.organicItems) ? options.organicItems : [];
  const limit = Number.isFinite(Number(options.limit)) ? Number(options.limit) : Infinity;
  let organicCheckedCount = Number(options.organicOffset || 0);
  let rawCheckedCount = Number(options.rawOffset || 0);
  let excludedAdCount = Number(options.excludedAdCount || 0);
  let stoppedAtLimit = false;
  let firstMatch = null;
  let verifiedThroughRank = Number(options.verifiedThroughRank || 0);
  const useProvidedRank = options.useProvidedRank === true;
  let previousProvidedRank = Number(options.previousProvidedRank || 0);

  for (const item of items || []) {
    // Keep the official API slot order. Deduplicating similar rows changes the
    // observed rank and no longer reflects the positions returned by Naver.
    rawCheckedCount += 1;
    if (isAdItem(item)) {
      excludedAdCount += 1;
      continue;
    }

    const providedRank = Number(item?.organicRank || 0);
    if (useProvidedRank && (!Number.isInteger(providedRank) || providedRank <= previousProvidedRank)) {
      throw new Error("shopping_rank_provider_rank_mismatch");
    }
    const resolvedRank = useProvidedRank ? providedRank : organicCheckedCount + 1;
    if (resolvedRank > limit || (!useProvidedRank && organicCheckedCount >= limit)) {
      stoppedAtLimit = true;
      break;
    }

    organicCheckedCount += 1;
    if (useProvidedRank) previousProvidedRank = resolvedRank;
    verifiedThroughRank = Math.max(verifiedThroughRank, resolvedRank);
    organicItems.push({ rank: resolvedRank, item, isOrganic: true });
    if (topItems.length < 5) topItems.push(serializeItem(item, resolvedRank));

    const match = matchTargetItem(item, target);
    if (match.matched && !firstMatch) {
      firstMatch = {
        rank: resolvedRank,
        matchType: match.matchType,
        matchEvidence: match.matchEvidence || "",
        matchedProductId: match.matchedProductId || "",
        item,
      };
    }
  }

  return {
    matched: Boolean(firstMatch),
    ...(firstMatch || {}),
    topItems,
    organicItems,
    organicCheckedCount,
    rawCheckedCount,
    excludedAdCount,
    stoppedAtLimit,
    verifiedThroughRank,
  };
}

async function findRankFromWindow(window, {
  keyword,
  targetProductId,
  targetUrl,
  targetMallName,
  targetProductTitle,
  targetCatalogId,
  verifiedRelatedCatalogId,
  maxRank,
  skipTargetMetadata = false,
}) {
  const directTarget = buildRankTarget({
    targetProductId,
    targetUrl,
    targetMallName,
    targetProductTitle,
    targetCatalogId,
  });
  if (directTarget.hasDirectTarget !== true || directTarget.identityConflict === true) {
    const error = new Error("shopping_rank_target_identity_invalid");
    error.code = "SHOPPING_RANK_TARGET_IDENTITY_INVALID";
    error.status = 400;
    error.retryable = false;
    throw error;
  }
  const { target, metadataItem } = skipTargetMetadata
    ? {
      target: directTarget,
      metadataItem: null,
    }
    : await resolveRankTarget({ targetProductId, targetUrl, targetMallName, targetProductTitle, targetCatalogId });
  const continuityCatalogId = numericId(verifiedRelatedCatalogId);
  const queryKeyword = rankQueryKeyword(keyword);
  const limit = Math.max(1, Math.min(NAVER_SHOPPING_ORGANIC_WINDOW_MAX, Number(maxRank || 300)));
  const total = window.marketTotalStatus === "verified" ? window.marketTotal : null;
  const totalStatus = window.marketTotalStatus;
  const providerSource = normalizeText(window.source);
  const rankEvidence = normalizeText(window.rankEvidence);
  const collectionId = normalizeText(window.collectionId);
  const collectedAt = normalizeText(window.collectedAt);
  const sourceExhausted = window.sourceExhausted === true;
  const complete = window.complete === true;
  const crossPageProofVersion = window?.crossPageProof?.version === STABLE_CROSS_PAGE_PROOF_VERSION
    ? STABLE_CROSS_PAGE_PROOF_VERSION
    : "";
  const finiteWindowProofVersion = window?.finiteWindowProof?.version === STABLE_FINITE_WINDOW_PROOF_VERSION
    ? STABLE_FINITE_WINDOW_PROOF_VERSION
    : "";
  const renderedOrderProofVersion = window?.renderedOrderProof?.version === STABLE_RENDERED_ORDER_PROOF_VERSION
    ? STABLE_RENDERED_ORDER_PROOF_VERSION
    : "";
  let organicCheckedCount = 0;
  let rawCheckedCount = Number(window.rawCount || 0);
  let excludedAdCount = Number(window.excludedAdCount || 0);
  let matchedResult = null;
  const topItems = [];
  const organicItems = [];

  const ranked = findOrganicMatchInItems(window.items, target, {
    organicOffset: 0,
    rawOffset: 0,
    excludedAdCount: 0,
    limit,
    topItems,
    organicItems,
    useProvidedRank: providerSource === MOBILE_TOP_FALLBACK_SOURCE,
    verifiedThroughRank: Number(window.verifiedThroughRank || 0),
  });
  organicCheckedCount = ranked.organicCheckedCount;
  if (organicCheckedCount !== window.checkedCount
    && !(providerSource === MOBILE_TOP_FALLBACK_SOURCE && ranked.stoppedAtLimit)) {
    throw new Error("shopping_rank_provider_count_mismatch");
  }
  if (ranked.matched) {
    matchedResult = {
      rank: ranked.rank,
      matchType: ranked.matchType,
      matchEvidence: ranked.matchEvidence || "",
      matchedProductId: ranked.matchedProductId || "",
      item: ranked.item,
    };
  }

  const matchedProductType = classifyNaverProductType(matchedResult?.item?.productType);
  const currentLinkedCatalogId = numericId(matchedResult?.item?.linkedCatalogId);
  const currentExposureItems = productExposureItemsFromOrganic(
    organicItems,
    matchedResult?.item || null,
    target,
  );
  const currentRelatedCatalogItem = currentExposureItems.find((item) => item?.isRelatedCatalog) || null;
  // Current collector evidence is authoritative. A seller item with an explicit
  // parent catalog must never inherit a different catalog from an older snapshot.
  // The current parent is evaluated only from the exact seller-id list on the
  // catalog item. Similar metadata can never create or replace that relation.
  const relatedCatalogEligible = !currentRelatedCatalogItem && (
    !matchedResult || (matchedProductType.isMatchedSingle && !currentLinkedCatalogId)
  );
  const effectiveContinuityCatalogId = relatedCatalogEligible ? continuityCatalogId : "";
  const continuityCatalogItem = verifiedRelatedCatalogItemFromOrganic(
    organicItems,
    effectiveContinuityCatalogId,
    target.productIds[0],
  );
  if (matchedResult || currentRelatedCatalogItem || continuityCatalogItem) {
    const sellerItems = matchedResult ? sellerItemsFromOrganic(organicItems, matchedResult.item, target) : [];
    const discoveredExposureItems = currentExposureItems;
    const productExposureItems = effectiveContinuityCatalogId
      ? [
        ...discoveredExposureItems.filter((item) => item?.isExactTarget),
        ...(continuityCatalogItem ? [continuityCatalogItem] : []),
      ].sort((a, b) => Number(a.rank || 0) - Number(b.rank || 0))
      : discoveredExposureItems;
    const representative = selectRepresentativeExposure(productExposureItems);
    const exactItem = representative.exactItem
      || (matchedResult ? serializeItem(matchedResult.item, matchedResult.rank) : null);
    const representativeItem = representative.representativeItem || exactItem || continuityCatalogItem;
    const matchedReferenceItem = matchedResult?.item || currentRelatedCatalogItem || continuityCatalogItem;
    const relatedCatalogIds = productExposureItems
      .filter((item) => item.isRelatedCatalog)
      .map((item) => item.catalogId || item.productId);
    return {
      matched: true,
      rank: representativeItem.rank,
      page: representativeItem.page,
      position: representativeItem.position,
      pageSize: representativeItem.pageSize,
      rankBasis: "naver_shopping_organic_rank",
      rankBasisLabel: "네이버쇼핑 오가닉 순위",
      webPageVerified: false,
      webPagePosition: {
        page: representativeItem.page,
        position: representativeItem.position,
        pageSize: representativeItem.pageSize,
      },
      webPagePositionReason: "광고를 제외한 오가닉 순서를 40개 보기 기준 페이지와 페이지 내 순위로 표시합니다.",
      matchType: matchedResult?.matchType || "product_id",
      matchEvidence: matchedResult?.matchEvidence
        || currentRelatedCatalogItem?.relationBasis
        || continuityCatalogItem?.relationBasis
        || "prior_verified_catalog_id",
      matchedProductId: matchedResult?.matchedProductId || target.productId || effectiveContinuityCatalogId,
      exactProductRank: exactItem?.rank || null,
      relatedCatalogRank: representative.relatedCatalog?.rank || null,
      representativeProductId: representativeItem.productId || null,
      representativeExposureType: representativeItem.exposureType || "exact_product",
      representativeProductKind: representativeItem.productKind || "unknown",
      trackingRankSource: representative.trackingRankSource,
      trackingRankSourceLabel: representative.trackingRankSourceLabel,
      rankSelectionBasis: representative.rankSelectionBasis,
      rankPolicy: "organic_only",
      adExcluded: true,
      source: providerSource,
      rankEvidence,
      ...(crossPageProofVersion ? { crossPageProofVersion } : {}),
      ...(finiteWindowProofVersion ? { finiteWindowProofVersion } : {}),
      ...(renderedOrderProofVersion ? { renderedOrderProofVersion } : {}),
      collectionId,
      collectedAt,
      complete,
      sourceExhausted,
      partial: !complete && organicCheckedCount > 0,
      stopReason: complete ? "target_found" : "collector_window_incomplete",
      total,
      totalStatus,
      checkedCount: organicCheckedCount,
      organicCheckedCount,
      verifiedThroughRank: ranked.verifiedThroughRank,
      rawCheckedCount,
      excludedAdCount,
      targetProductId: target.productId,
      targetProductIds: target.productIds,
      targetCatalogId: target.catalogId
        || currentRelatedCatalogItem?.catalogId
        || currentLinkedCatalogId
        || effectiveContinuityCatalogId,
      targetCatalogIds: uniqueValues([
        ...target.catalogIds,
        currentRelatedCatalogItem?.catalogId,
        currentLinkedCatalogId,
        effectiveContinuityCatalogId,
      ]),
      verifiedRelatedCatalogId: effectiveContinuityCatalogId || null,
      relatedCatalogContinuityUsed: Boolean(continuityCatalogItem),
      targetMode: target.targetMode,
      targetModeLabel: target.targetModeLabel,
      targetUrlKeys: target.urlKeys,
      item: representativeItem,
      representativeItem,
      exactItem,
      sellerItems,
      productExposureItems,
      relatedCatalogIds,
      productExposureSummary: {
        keyword: normalizeText(keyword),
        sellerName: normalizeText(matchedReferenceItem?.mallName || matchedReferenceItem?.brand),
        totalCount: productExposureItems.length,
        organicCount: productExposureItems.length,
        adCount: excludedAdCount,
        checkedCount: organicCheckedCount,
        updatedAt: new Date().toISOString(),
        adCoverage: "explicit_ad_markers_excluded",
      },
      sellerResultSummary: {
        mallName: normalizeText(matchedReferenceItem?.mallName),
        organicCount: sellerItems.length,
        checkedCount: organicCheckedCount,
        adCoverage: "explicit_ad_markers_excluded",
        adMessage: "광고 표식이 있는 항목은 순위 계산 전에 제외하고 오가닉 상품만 집계합니다.",
      },
      topItems,
    };
  }

  const fallbackMetadataItem = metadataItem
    || (skipTargetMetadata ? null : await fetchProductMetadata(targetUrl, target.productId).catch(() => null));
  return {
    matched: false,
    rank: null,
    page: null,
    position: null,
    pageSize: null,
    rankBasis: "naver_shopping_organic_rank",
    rankBasisLabel: "네이버쇼핑 오가닉 순위",
    webPageVerified: false,
    webPagePosition: null,
    webPagePositionReason: "대상 상품이 없어 페이지·페이지 내 순위를 계산하지 않았습니다.",
    total,
    totalStatus,
    checkedCount: Math.min(limit, organicCheckedCount),
    organicCheckedCount,
    verifiedThroughRank: ranked.verifiedThroughRank,
    rawCheckedCount,
    excludedAdCount,
    rankPolicy: "organic_only",
    adExcluded: true,
    source: providerSource,
    rankEvidence,
    ...(crossPageProofVersion ? { crossPageProofVersion } : {}),
    ...(finiteWindowProofVersion ? { finiteWindowProofVersion } : {}),
    ...(renderedOrderProofVersion ? { renderedOrderProofVersion } : {}),
    collectionId,
    collectedAt,
    complete,
    sourceExhausted,
    partial: !complete && organicCheckedCount > 0,
    stopReason: complete ? (sourceExhausted ? "source_exhausted" : "rank_limit_reached") : "collector_window_incomplete",
    targetProductId: target.productId,
    targetProductIds: target.productIds,
    targetCatalogId: target.catalogId || continuityCatalogId,
    targetCatalogIds: uniqueValues([...target.catalogIds, continuityCatalogId]),
    verifiedRelatedCatalogId: continuityCatalogId || null,
    relatedCatalogContinuityUsed: false,
    targetMode: target.targetMode,
    targetModeLabel: target.targetModeLabel,
    targetUrlKeys: target.urlKeys,
    item: fallbackMetadataItem,
    topItems,
  };
}

async function findRank(env, options = {}) {
  const queryKeyword = rankQueryKeyword(options.keyword);
  const limit = Math.max(1, Math.min(
    NAVER_SHOPPING_ORGANIC_WINDOW_MAX,
    Number(options.maxRank || NAVER_SHOPPING_ORGANIC_WINDOW_MAX),
  ));
  let window;
  const explicitMobileFallback = isMobileTopFallbackMode(env)
    || env?.mobileTopFallbackOnly === true;
  try {
    if (explicitMobileFallback) {
      const unavailable = new Error("shopping_rank_full_collector_unavailable");
      unavailable.code = "SHOPPING_RANK_FULL_COLLECTOR_UNAVAILABLE";
      unavailable.status = 503;
      unavailable.retryable = false;
      throw unavailable;
    }
    window = await fetchShoppingWindow(env, queryKeyword, limit);
  } catch (fullCollectorError) {
    const fallbackAllowed = explicitMobileFallback;
    if (!fallbackAllowed) throw fullCollectorError;
    const target = buildRankTarget({
      targetProductId: options.targetProductId,
      targetUrl: options.targetUrl,
      targetMallName: options.targetMallName,
      targetProductTitle: options.targetProductTitle,
      targetCatalogId: options.targetCatalogId,
    });
    if (!target.productIds.length && !target.catalogIds.length) {
      throw fullCollectorError;
    }

    let fallbackWindow;
    try {
      fallbackWindow = await collectMobileTopFallbackWindow(queryKeyword, options.mobileTopFallbackOptions || {});
    } catch (fallbackError) {
      fallbackError.fullCollectorUnavailable = true;
      throw fallbackError;
    }
    const fallbackResult = await findRankFromWindow(fallbackWindow, {
      ...options,
      skipTargetMetadata: true,
    });
    if (!fallbackResult.matched) {
      const inconclusive = new Error("shopping_rank_top_fallback_inconclusive");
      inconclusive.code = "SHOPPING_RANK_TOP_FALLBACK_INCONCLUSIVE";
      inconclusive.status = 503;
      inconclusive.retryable = true;
      inconclusive.fullCollectorUnavailable = true;
      throw inconclusive;
    }

    return {
      ...fallbackResult,
      source: MOBILE_TOP_FALLBACK_SOURCE,
      complete: true,
      partial: false,
      stopReason: "target_found",
      fallbackAccepted: true,
      fallbackCoverageComplete: false,
      fallbackVerifiedThroughRank: Number(fallbackWindow.verifiedThroughRank || fallbackWindow.checkedCount || 0),
      fullCollectorUnavailable: true,
    };
  }
  return findRankFromWindow(window, options);
}

function rankMessage(result) {
  if (result.matched && result.trackingRankSource === "related_catalog") {
    if (result.exactProductRank) {
      return `관련 원부 ${result.rank}위가 입력 상품 ${result.exactProductRank}위보다 높아 대표 순위로 선택됐습니다.`;
    }
    return `과거 검증된 관련 원부가 ${result.rank}위로 확인되어 대표 순위로 선택됐습니다.`;
  }
  if (result.matched) return `입력 상품의 네이버쇼핑 오가닉 순위는 ${result.rank}위입니다.`;
  if (result.total) return `네이버쇼핑 오가닉 상위 ${result.checkedCount}개 결과에서 대상 상품을 찾지 못했습니다.`;
  return "검색 결과에서 대상 상품을 찾지 못했습니다.";
}

export {
  extractProductId,
  catalogIdCandidates,
  extractCatalogIdsFromHtml,
  productIdCandidates,
  sellerProductIdCandidates,
  canonicalUrlKey,
  buildRankTarget,
  resolveRankTarget,
  findOrganicMatchInItems,
  isAdItem,
  matchTargetItem,
  directlyRelatedCatalogItemsFromOrganic,
  productExposureItemsFromOrganic,
  verifiedRelatedCatalogItemFromOrganic,
  selectRepresentativeExposure,
  sellerItemsFromOrganic,
  classifyNaverProductType,
  findRank as findShoppingRank,
  findRankFromWindow as findShoppingRankFromWindow,
  NAVER_SHOPPING_ORGANIC_WINDOW_SCHEMA,
  trustedCollectorWindow,
  fetchShoppingWindow as fetchShoppingResultsWindow,
  shoppingProviderPageCache,
  normalizeText,
  rankMessage as shoppingRankMessage,
  rankQueryKeyword,
};

export default {
  async fetch(request) {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(request) });
    if (request.method !== "GET") return json(request, { ok: false, message: "Method not allowed" }, 405);

    const rate = checkRateLimit(request);
    if (!rate.allowed) {
      return json(request, {
        ok: false,
        code: "RANK_RATE_LIMITED",
        message: "순위 조회 요청이 많습니다. 잠시 후 다시 시도해주세요.",
        retryAfter: rate.retryAfter,
      }, 429);
    }

    const env = shoppingRankConfig();
    const sourceStatus = shoppingRankSourceStatus(env);
    if (!sourceStatus.configured) {
      return json(request, {
        ok: false,
        code: SHOPPING_RANK_SOURCE_NOT_CONFIGURED,
        ...sourceStatus,
        message: "네이버 쇼핑 순위 수집원이 아직 연결되지 않았습니다.",
        sourceStatus: {
          shoppingRank: { status: "not_configured", label: "네이버 쇼핑 순위 수집원 연결 필요" },
        },
      }, 503);
    }

    const url = new URL(request.url);
    const keyword = normalizeText(url.searchParams.get("keyword"));
    const targetUrl = normalizeText(url.searchParams.get("targetUrl"));
    const requestedProductId = normalizeText(url.searchParams.get("productId"));
    const targetCatalogId = numericId(url.searchParams.get("targetCatalogId"));
    const targetMallName = normalizeText(url.searchParams.get("mallName"));
    const targetProductTitle = normalizeText(url.searchParams.get("productTitle"));
    const maxRank = Number(url.searchParams.get("maxRank") || 300);

    if (!keyword) return json(request, { ok: false, message: "키워드를 입력해주세요." }, 400);
    const directTarget = buildRankTarget({
      targetProductId: requestedProductId,
      targetUrl,
      targetCatalogId,
    });
    if (directTarget.hasDirectTarget !== true || directTarget.identityConflict === true) {
      return json(request, { ok: false, message: "네이버 상품 URL 또는 숫자 상품ID를 입력해주세요." }, 400);
    }
    const productId = directTarget.targetMode === "product" ? directTarget.productId : "";

    try {
      const result = await findRank(env, {
        keyword,
        targetProductId: productId,
        targetUrl,
        targetMallName,
        targetProductTitle,
        targetCatalogId,
        maxRank,
      });

      return json(request, {
        ok: true,
        ...sourceStatus,
        source: result.source || "naver_shopping_results_collector",
        rankEvidence: result.rankEvidence || "",
        sourceStatus: {
          shoppingRank: { status: result.matched ? "ok" : "not_found", label: result.matched ? "네이버쇼핑 상품 일치" : "네이버쇼핑 상품 미발견" },
        },
        checkedAt: new Date().toISOString(),
        query: {
          keyword,
          targetUrl,
          productId,
          targetMallName,
          targetProductTitle,
          maxRank: Math.max(1, Math.min(NAVER_SHOPPING_ORGANIC_WINDOW_MAX, maxRank || NAVER_SHOPPING_ORGANIC_WINDOW_MAX)),
        },
        result,
        message: rankMessage(result),
      });
    } catch (error) {
      const failure = shoppingCollectorFailureStatus(error);
      const sourceUnavailable = isShoppingCollectorUnavailable(error);
      const sourceWarming = failure.status === "warming";
      const sourceBusy = failure.status === "busy";
      const coverageLimited = failure.status === "coverage_limited";
      const sourceTerminal = sourceUnavailable
        || failure.status === "unauthorized"
        || failure.status === "misconfigured";
      const responseStatus = sourceBusy
        ? 429
        : (coverageLimited
          ? 409
          : (sourceTerminal ? Number(failure.httpStatus || 503) : (sourceWarming ? 503 : 502)));
      return json(request, {
        ok: false,
        code: failure.errorCode,
        errorCode: failure.errorCode,
        retryable: failure.retryable,
        retryAfter: failure.retryAfterSeconds,
        ...sourceStatus,
        ...((sourceTerminal || sourceWarming) ? { rankSourceReady: false } : {}),
        providerStatus: {
          status: failure.status,
          retryable: failure.retryable,
          retryAfter: failure.retryAfterSeconds,
        },
        sourceStatus: {
          shoppingRank: {
            status: failure.status,
            label: coverageLimited
              ? "현재 검증 범위 밖 · 기존 순위 유지"
              : sourceUnavailable
              ? "네이버 쇼핑 순위 수집원 확인 필요"
              : (failure.status === "unauthorized" || failure.status === "misconfigured")
                ? "네이버 쇼핑 순위 수집원 설정 확인 필요"
              : (sourceWarming ? "네이버 쇼핑 순위 수집원 준비 중" : "네이버 쇼핑 순위 조회 지연"),
          },
        },
        message: coverageLimited
          ? "현재 검증 가능한 상위 순위 범위에서 상품을 찾지 못했습니다. 순위 없음으로 기록하지 않고 마지막 정상 순위를 유지합니다."
          : sourceUnavailable
          ? "네이버 쇼핑 순위 수집원의 실데이터 검증이 완료되지 않았습니다. 마지막 정상 순위는 유지됩니다."
          : (failure.status === "unauthorized" || failure.status === "misconfigured")
            ? "네이버 쇼핑 순위 수집원 설정을 확인해야 합니다. 마지막 정상 순위는 유지됩니다."
          : (sourceWarming
            ? "네이버 쇼핑 순위 수집원을 준비하고 있습니다. 잠시 후 자동으로 다시 시도할 수 있습니다."
            : "네이버 순위 조회 중 일시적인 오류가 발생했습니다."),
      }, responseStatus);
    }
  },
};
