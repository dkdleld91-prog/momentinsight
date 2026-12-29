import crypto from "node:crypto";

export const SCHEMA_VERSION = "mi.naver-shopping-organic-window.v1";
export const SOURCE = "naver_shopping_results_collector";
export const RANK_EVIDENCE = "naver_shopping_organic_list";
export const STABLE_FULL_WINDOW_PROOF_VERSION = "stable-full-window-v1";
export const STABLE_FINITE_WINDOW_PROOF_VERSION = "stable-finite-window-v1";
export const STABLE_RENDERED_ORDER_PROOF_VERSION = "stable-rendered-order-v1";
// 1.1.35 가벼운 수집: 정한 깊이까지만 한 쪽씩 읽고, 찾으면 멈춘 창. 한 번만 읽으므로 두 번 읽어 견주는 증명은 없다.
export const LIGHT_WINDOW_VERSION = "light-window-v1";
export const LIGHT_WINDOW_DEPTHS = Object.freeze([80, 200, 300]);
const LIGHT_WINDOW_MODES = Object.freeze(["strict", "rendered"]);
const MAX_RANK_LIMIT = 300;
const NAVER_SHOPPING_PAGE_SIZE = 40;
const NAVER_SHOPPING_PAGE_COUNT = 8;
const STABLE_FULL_WINDOW_PASS_COUNT = 2;
const MAX_KEYWORD_LENGTH = 100;
const MAX_CATALOG_SELLER_PRODUCT_IDS = 300;
const DEADLINE_GRACE_MS = 5_000;
const MAX_DEADLINE_AHEAD_MS = 15 * 60_000;
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const CAPTURE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/u;

const REQUEST_KEYS = new Set([
  "schemaVersion",
  "keyword",
  "limit",
  "sort",
  "rankPolicy",
  "deadlineAt",
  "requestId",
]);

const ITEM_STRING_LIMITS = Object.freeze({
  productId: 80,
  sellerProductId: 80,
  catalogId: 80,
  linkedCatalogId: 80,
  title: 500,
  link: 2048,
  image: 2048,
  mallName: 200,
  brand: 200,
  maker: 200,
  category1: 200,
  category2: 200,
  category3: 200,
  category4: 200,
});

export class ContractError extends Error {
  constructor(code, detail = "") {
    super(code);
    this.name = "ContractError";
    this.code = code;
    this.detail = detail;
  }
}

function isRecord(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function stringValue(value, field, { required = false, max = 200 } = {}) {
  if (value == null && !required) return undefined;
  if (typeof value !== "string") throw new ContractError("invalid_provider_response", field);
  const normalized = value.trim();
  if ((required && !normalized) || normalized.length > max || /[\u0000-\u001f\u007f]/u.test(normalized)) {
    throw new ContractError("invalid_provider_response", field);
  }
  return normalized;
}

function validateDeadline(value, nowMs) {
  if (typeof value !== "string" || value.length > 40) {
    throw new ContractError("invalid_request", "deadlineAt");
  }
  const deadlineMs = Date.parse(value);
  if (
    !Number.isFinite(deadlineMs)
    || deadlineMs < nowMs - DEADLINE_GRACE_MS
    || deadlineMs > nowMs + MAX_DEADLINE_AHEAD_MS
  ) {
    throw new ContractError("invalid_request", "deadlineAt");
  }
  return new Date(deadlineMs).toISOString();
}

export function validateRankRequest(value, { nowMs = Date.now() } = {}) {
  if (!isRecord(value)) throw new ContractError("invalid_request", "body");

  for (const key of Object.keys(value)) {
    if (!REQUEST_KEYS.has(key)) throw new ContractError("invalid_request", `unexpected:${key}`);
  }

  if (value.schemaVersion !== SCHEMA_VERSION) {
    throw new ContractError("invalid_request", "schemaVersion");
  }
  if (value.sort !== "relevance") throw new ContractError("invalid_request", "sort");
  if (value.rankPolicy !== "organic_only") throw new ContractError("invalid_request", "rankPolicy");

  if (typeof value.keyword !== "string") throw new ContractError("invalid_request", "keyword");
  const keyword = value.keyword.trim().normalize("NFC");
  const keywordLength = Array.from(keyword).length;
  if (
    keywordLength < 1
    || keywordLength > MAX_KEYWORD_LENGTH
    || /[\u0000-\u001f\u007f]/u.test(keyword)
  ) {
    throw new ContractError("invalid_request", "keyword");
  }

  if (!Number.isInteger(value.limit) || value.limit < 1 || value.limit > MAX_RANK_LIMIT) {
    throw new ContractError("invalid_request", "limit");
  }
  const deadlineAt = validateDeadline(value.deadlineAt, nowMs);

  let requestId;
  if (value.requestId != null) {
    if (
      typeof value.requestId !== "string"
      || !/^[A-Za-z0-9._:-]{1,128}$/u.test(value.requestId)
    ) {
      throw new ContractError("invalid_request", "requestId");
    }
    requestId = value.requestId;
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    keyword,
    limit: value.limit,
    sort: "relevance",
    rankPolicy: "organic_only",
    deadlineAt,
    ...(requestId ? { requestId } : {}),
  };
}

function validateCollectedAt(value) {
  if (typeof value !== "string" || value.length > 40 || Number.isNaN(Date.parse(value))) {
    throw new ContractError("invalid_provider_response", "collectedAt");
  }
  return new Date(Date.parse(value)).toISOString();
}

function validateUrl(value, field) {
  if (!value) return;
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new ContractError("invalid_provider_response", field);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new ContractError("invalid_provider_response", field);
  }
}

function numericValue(value, field) {
  if (value == null || value === "") return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new ContractError("invalid_provider_response", field);
  }
  return parsed;
}

function validateItem(value, expectedRank, limit) {
  if (!isRecord(value)) throw new ContractError("invalid_provider_response", `items.${expectedRank}`);
  if (value.organicRank !== expectedRank || value.organicRank > limit) {
    throw new ContractError("invalid_provider_response", `items.${expectedRank}.organicRank`);
  }

  const adSignals = [
    value.isAd !== false,
    value.isOrganic !== true,
    value.ad === true,
    value.isAdvertisement === true,
    value.sponsored === true,
    value.adProduct === true,
    Boolean(value.adId),
  ];
  if (adSignals.some(Boolean)) {
    throw new ContractError("provider_ad_item_rejected", `items.${expectedRank}`);
  }

  const item = {
    organicRank: expectedRank,
    isAd: false,
    isOrganic: true,
  };
  for (const [field, max] of Object.entries(ITEM_STRING_LIMITS)) {
    const normalized = stringValue(value[field], field, {
      required: field === "title",
      max,
    });
    if (normalized !== undefined) item[field] = normalized;
  }

  for (const field of ["productId", "sellerProductId", "catalogId", "linkedCatalogId"]) {
    if (item[field] && !/^[0-9]{5,}$/u.test(item[field])) {
      throw new ContractError("invalid_provider_response", `items.${expectedRank}.${field}`);
    }
  }

  if (!item.productId && !item.sellerProductId && !item.catalogId && !item.link) {
    throw new ContractError("invalid_provider_response", `items.${expectedRank}.identity`);
  }
  validateUrl(item.link, `items.${expectedRank}.link`);
  validateUrl(item.image, `items.${expectedRank}.image`);

  if (value.productType != null) {
    if (!Number.isInteger(value.productType) || value.productType < 0 || value.productType > 100) {
      throw new ContractError("invalid_provider_response", `items.${expectedRank}.productType`);
    }
    item.productType = value.productType;
  }
  if (value.catalogSellerProductIds != null) {
    const field = `items.${expectedRank}.catalogSellerProductIds`;
    if (!Array.isArray(value.catalogSellerProductIds)
      || value.catalogSellerProductIds.length > MAX_CATALOG_SELLER_PRODUCT_IDS
      || ![1, 4, 7, 10].includes(Number(item.productType))) {
      throw new ContractError("invalid_provider_response", field);
    }
    const ids = [];
    for (const rawId of value.catalogSellerProductIds) {
      if (typeof rawId !== "string" || !/^[0-9]{5,80}$/u.test(rawId)) {
        throw new ContractError("invalid_provider_response", field);
      }
      if (!ids.includes(rawId)) ids.push(rawId);
    }
    if (ids.length) item.catalogSellerProductIds = ids;
  }
  for (const field of ["lprice", "hprice"]) {
    const normalized = numericValue(value[field], `items.${expectedRank}.${field}`);
    if (normalized !== undefined) item[field] = normalized;
  }
  return item;
}

function identitySignals(item) {
  const isCatalogResult = [1, 4, 7, 10].includes(Number(item.productType));
  if (!isCatalogResult && item.sellerProductId) return [`seller:${item.sellerProductId}`];
  if (isCatalogResult) {
    if (item.catalogId) return [`catalog:${item.catalogId}`];
    return item.productId ? [`product:${item.productId}`] : [];
  }
  if (item.link) {
    const parsed = new URL(item.link);
    parsed.hash = "";
    parsed.hostname = parsed.hostname.toLowerCase().replace(/^m\./u, "").replace(/^www\./u, "");
    parsed.pathname = decodeURIComponent(parsed.pathname).replace(/\/+$/u, "").toLowerCase() || "/";
    parsed.searchParams.sort();
    return [`url:${parsed.hostname}${parsed.pathname}${parsed.search}`];
  }
  if (item.productId) return [`product:${item.productId}`];
  if (item.catalogId) return [`catalog:${item.catalogId}`];
  return [];
}

function stableProofKeyword(value) {
  if (typeof value !== "string") throw new ContractError("invalid_provider_response", "crossPageProof.keyword");
  const keyword = value.trim().normalize("NFC").replace(/\s+/gu, " ");
  if (!keyword || Array.from(keyword).length > MAX_KEYWORD_LENGTH) {
    throw new ContractError("invalid_provider_response", "crossPageProof.keyword");
  }
  return keyword;
}

function stableWindowItems(items) {
  if (!Array.isArray(items) || items.length !== MAX_RANK_LIMIT) {
    throw new ContractError("invalid_provider_response", "crossPageProof.items");
  }
  return items.map((item, index) => validateItem(item, index + 1, MAX_RANK_LIMIT));
}

function stableFiniteWindowItems(items) {
  if (!Array.isArray(items) || items.length < 1 || items.length >= MAX_RANK_LIMIT) {
    throw new ContractError("invalid_provider_response", "finiteWindowProof.items");
  }
  return items.map((item, index) => validateItem(item, index + 1, MAX_RANK_LIMIT));
}

function stableRankSlot(item) {
  const signals = identitySignals(item).sort();
  if (!signals.length) throw new ContractError("invalid_provider_response", "crossPageProof.identity");
  return [
    item.organicRank,
    signals.join("|"),
    Number(item.productType || 0),
    item.linkedCatalogId || "",
  ].join("\u001f");
}

function renderedOrderIdentitySignal(item) {
  // 1.1.26 (production 2026-09-12 12:53–13:33 KST, keywords 찜질기·탄소매트:
  // six windows in a row failed with `renderedOrderProof.direct_identity`
  // even after 1.1.25's URL fallback): the card in question carries neither a
  // numeric seller id nor a product link, only Naver's product id. The
  // rendered-order proof now identifies a card exactly like the strict path
  // (seller id → catalog id → canonical URL → product id); the two-capture
  // digest and the window-wide duplicate check still guard the result. Only a
  // card with no identity at all stays unprovable.
  const [signal] = identitySignals(item);
  if (signal) return signal;
  throw new ContractError("invalid_provider_response", "renderedOrderProof.direct_identity");
}

function stableRenderedOrderRankSlot(item) {
  return [
    item.organicRank,
    renderedOrderIdentitySignal(item),
    Number(item.productType || 0),
    item.linkedCatalogId || "",
  ].join("\u001f");
}

function stableCrossPageCollisions(items) {
  const origins = new Map();
  const collisions = [];
  for (const item of items) {
    for (const signal of identitySignals(item).sort()) {
      const originRank = origins.get(signal);
      if (originRank != null
        && Math.ceil(originRank / NAVER_SHOPPING_PAGE_SIZE)
          !== Math.ceil(item.organicRank / NAVER_SHOPPING_PAGE_SIZE)) {
        collisions.push([signal, originRank, item.organicRank].join("\u001f"));
      }
      if (originRank == null) origins.set(signal, item.organicRank);
    }
  }
  return collisions;
}

export function stableWindowDigest(items, options = {}) {
  const normalizedItems = stableWindowItems(items);
  const keyword = stableProofKeyword(options.keyword);
  return crypto.createHash("sha256").update([
    STABLE_FULL_WINDOW_PROOF_VERSION,
    keyword,
    String(MAX_RANK_LIMIT),
    ...normalizedItems.map(stableRankSlot),
  ].join("\n"), "utf8").digest("hex");
}

export function stableRenderedOrderWindowDigest(items, options = {}) {
  const normalizedItems = stableWindowItems(items);
  const keyword = stableProofKeyword(options.keyword);
  // 1.1.27 (production 2026-09-11 02:19 → 2026-09-12 18:43 KST, keyword
  // 콘트로이친: eight cycles in a row failed with `5:4x:duplicate_row:5`):
  // Naver renders one seller product twice on one SSR page under two product
  // ids. The strict window already keeps both rank slots of such a same-page
  // twin (validateProviderWindow rejects only cross-page repeats), so the
  // rendered-order proof does the same. 1.1.28 removed the per-window bound.
  // 1.1.29 (2026-09-13 13:25 KST, 콘트로이친 `6:7:page_overlap:4` right after
  // 1.1.28 accepted its page-5 twins): the same seller product is also listed
  // on pages 4 and 6, so the proof no longer rejects repeats across pages
  // either. The strict path keeps every slot of such a repeat under the stable
  // full-window proof, and this proof is the same kind of two-capture
  // stability proof: the digest carries every slot (rank, identity, type,
  // catalog), so a repeat is part of what both captures must reproduce, and a
  // moving pagination boundary would not. Only a card without any identity
  // stays unprovable.
  for (const item of normalizedItems) renderedOrderIdentitySignal(item);
  return crypto.createHash("sha256").update([
    STABLE_RENDERED_ORDER_PROOF_VERSION,
    keyword,
    String(MAX_RANK_LIMIT),
    ...normalizedItems.map(stableRenderedOrderRankSlot),
  ].join("\n"), "utf8").digest("hex");
}

export function stableCollisionDigest(items) {
  const normalizedItems = stableWindowItems(items);
  const collisions = stableCrossPageCollisions(normalizedItems);
  return crypto.createHash("sha256").update([
    STABLE_FULL_WINDOW_PROOF_VERSION,
    String(collisions.length),
    ...collisions,
  ].join("\n"), "utf8").digest("hex");
}

function stableFiniteRankSlot(item) {
  const signals = identitySignals(item).sort();
  if (!signals.length) throw new ContractError("invalid_provider_response", "finiteWindowProof.identity");
  return [
    item.organicRank,
    signals.join("|"),
    Number(item.productType || 0),
    item.productId || "",
    item.sellerProductId || "",
    item.catalogId || "",
    item.linkedCatalogId || "",
    ...(Array.isArray(item.catalogSellerProductIds)
      ? item.catalogSellerProductIds.slice().sort()
      : []),
  ].join("\u001f");
}

export function stableFiniteWindowDigest(items, options = {}) {
  const normalizedItems = stableFiniteWindowItems(items);
  const keyword = stableProofKeyword(options.keyword);
  const marketTotal = Number(options.marketTotal);
  if (!Number.isInteger(marketTotal) || marketTotal !== normalizedItems.length) {
    throw new ContractError("invalid_provider_response", "finiteWindowProof.marketTotal");
  }
  return crypto.createHash("sha256").update([
    STABLE_FINITE_WINDOW_PROOF_VERSION,
    keyword,
    String(marketTotal),
    ...normalizedItems.map(stableFiniteRankSlot),
  ].join("\n"), "utf8").digest("hex");
}

export function stableFullWindowEvidence(items, options = {}) {
  const normalizedItems = stableWindowItems(items);
  const collisions = stableCrossPageCollisions(normalizedItems);
  return {
    passDigest: stableWindowDigest(normalizedItems, options),
    collisionDigest: stableCollisionDigest(normalizedItems),
    collisionCount: collisions.length,
  };
}

function validateStableFullWindowProof(value, items, keyword) {
  if (!isRecord(value)) {
    throw new ContractError("invalid_provider_response", "crossPageProof");
  }
  const allowedKeys = new Set([
    "version",
    "passCount",
    "pageCount",
    "pageSize",
    "captureIds",
    "passDigests",
    "collisionDigest",
  ]);
  if (Object.keys(value).some((key) => !allowedKeys.has(key))) {
    throw new ContractError("invalid_provider_response", "crossPageProof.unexpected");
  }
  const captureIds = Array.isArray(value.captureIds) ? value.captureIds : [];
  const passDigests = Array.isArray(value.passDigests) ? value.passDigests : [];
  if (value.version !== STABLE_FULL_WINDOW_PROOF_VERSION
    || value.passCount !== STABLE_FULL_WINDOW_PASS_COUNT
    || value.pageCount !== NAVER_SHOPPING_PAGE_COUNT
    || value.pageSize !== NAVER_SHOPPING_PAGE_SIZE
    || captureIds.length !== STABLE_FULL_WINDOW_PASS_COUNT
    || !captureIds.every((captureId) => typeof captureId === "string" && CAPTURE_ID_PATTERN.test(captureId))
    || captureIds[0] === captureIds[1]
    || passDigests.length !== STABLE_FULL_WINDOW_PASS_COUNT
    || !passDigests.every((digest) => typeof digest === "string" && SHA256_PATTERN.test(digest))
    || typeof value.collisionDigest !== "string"
    || !SHA256_PATTERN.test(value.collisionDigest)) {
    throw new ContractError("invalid_provider_response", "crossPageProof");
  }
  const evidence = stableFullWindowEvidence(items, { keyword });
  if (evidence.collisionCount < 1
    || passDigests[0] !== passDigests[1]
    || passDigests[0] !== evidence.passDigest
    || value.collisionDigest !== evidence.collisionDigest) {
    throw new ContractError("invalid_provider_response", "crossPageProof.mismatch");
  }
  return {
    version: STABLE_FULL_WINDOW_PROOF_VERSION,
    passCount: STABLE_FULL_WINDOW_PASS_COUNT,
    pageCount: NAVER_SHOPPING_PAGE_COUNT,
    pageSize: NAVER_SHOPPING_PAGE_SIZE,
    captureIds: captureIds.slice(),
    passDigests: passDigests.slice(),
    collisionDigest: value.collisionDigest,
  };
}

function validateStableFiniteWindowProof(value, items, keyword, marketTotal) {
  if (!isRecord(value)) {
    throw new ContractError("invalid_provider_response", "finiteWindowProof");
  }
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
  if (Object.keys(value).some((key) => !allowedKeys.has(key))) {
    throw new ContractError("invalid_provider_response", "finiteWindowProof.unexpected");
  }
  const captureIds = Array.isArray(value.captureIds) ? value.captureIds : [];
  const passDigests = Array.isArray(value.passDigests) ? value.passDigests : [];
  if (value.version !== STABLE_FINITE_WINDOW_PROOF_VERSION
    || value.passCount !== STABLE_FULL_WINDOW_PASS_COUNT
    || value.pageCount !== NAVER_SHOPPING_PAGE_COUNT
    || value.pageSize !== NAVER_SHOPPING_PAGE_SIZE
    || captureIds.length !== STABLE_FULL_WINDOW_PASS_COUNT
    || !captureIds.every((captureId) => typeof captureId === "string" && CAPTURE_ID_PATTERN.test(captureId))
    || captureIds[0] === captureIds[1]
    || passDigests.length !== STABLE_FULL_WINDOW_PASS_COUNT
    || !passDigests.every((digest) => typeof digest === "string" && SHA256_PATTERN.test(digest))
    || value.marketTotal !== marketTotal
    || value.checkedCount !== items.length) {
    throw new ContractError("invalid_provider_response", "finiteWindowProof");
  }
  const digest = stableFiniteWindowDigest(items, { keyword, marketTotal });
  if (passDigests[0] !== passDigests[1] || passDigests[0] !== digest) {
    throw new ContractError("invalid_provider_response", "finiteWindowProof.mismatch");
  }
  return {
    version: STABLE_FINITE_WINDOW_PROOF_VERSION,
    passCount: STABLE_FULL_WINDOW_PASS_COUNT,
    pageCount: NAVER_SHOPPING_PAGE_COUNT,
    pageSize: NAVER_SHOPPING_PAGE_SIZE,
    captureIds: captureIds.slice(),
    passDigests: passDigests.slice(),
    marketTotal,
    checkedCount: items.length,
  };
}

function validateStableRenderedOrderProof(value, items, keyword) {
  if (!isRecord(value)) {
    throw new ContractError("invalid_provider_response", "renderedOrderProof");
  }
  const allowedKeys = new Set([
    "version",
    "passCount",
    "pageCount",
    "pageSize",
    "captureIds",
    "passDigests",
    "structureDigests",
  ]);
  if (Object.keys(value).some((key) => !allowedKeys.has(key))) {
    throw new ContractError("invalid_provider_response", "renderedOrderProof.unexpected");
  }
  const captureIds = Array.isArray(value.captureIds) ? value.captureIds : [];
  const passDigests = Array.isArray(value.passDigests) ? value.passDigests : [];
  const structureDigests = Array.isArray(value.structureDigests) ? value.structureDigests : [];
  if (value.version !== STABLE_RENDERED_ORDER_PROOF_VERSION
    || value.passCount !== STABLE_FULL_WINDOW_PASS_COUNT
    || value.pageCount !== NAVER_SHOPPING_PAGE_COUNT
    || value.pageSize !== NAVER_SHOPPING_PAGE_SIZE
    || captureIds.length !== STABLE_FULL_WINDOW_PASS_COUNT
    || !captureIds.every((captureId) => typeof captureId === "string" && CAPTURE_ID_PATTERN.test(captureId))
    || captureIds[0] === captureIds[1]
    || passDigests.length !== STABLE_FULL_WINDOW_PASS_COUNT
    || !passDigests.every((digest) => typeof digest === "string" && SHA256_PATTERN.test(digest))
    || structureDigests.length !== STABLE_FULL_WINDOW_PASS_COUNT
    || !structureDigests.every((digest) => typeof digest === "string" && SHA256_PATTERN.test(digest))) {
    throw new ContractError("invalid_provider_response", "renderedOrderProof");
  }
  const digest = stableRenderedOrderWindowDigest(items, { keyword });
  if (passDigests[0] !== passDigests[1]
    || passDigests[0] !== digest) {
    throw new ContractError("invalid_provider_response", "renderedOrderProof.mismatch");
  }
  return {
    version: STABLE_RENDERED_ORDER_PROOF_VERSION,
    passCount: STABLE_FULL_WINDOW_PASS_COUNT,
    pageCount: NAVER_SHOPPING_PAGE_COUNT,
    pageSize: NAVER_SHOPPING_PAGE_SIZE,
    captureIds: captureIds.slice(),
    passDigests: passDigests.slice(),
    structureDigests: structureDigests.slice(),
  };
}

// 가벼운 창의 표식: 어디까지 보기로 했고(depth), 몇 쪽을 열었고(pages), 어떻게 읽었는지(mode). 다 봤는지는 적지 않는다 — 서버가 정한다.
export function validateLightWindowMark(value, { checkedCount } = {}) {
  const fail = (detail) => { throw new ContractError("invalid_provider_response", `lightWindow.${detail}`); };
  if (!isRecord(value)) fail("missing");
  if (value.version !== LIGHT_WINDOW_VERSION) fail("version");
  if (!LIGHT_WINDOW_DEPTHS.includes(value.depth)) fail("depth");
  if (!Number.isInteger(value.pages) || value.pages < 1 || value.pages > NAVER_SHOPPING_PAGE_COUNT) fail("pages");
  if (!LIGHT_WINDOW_MODES.includes(value.mode)) fail("mode");
  // 쪽 경계에서 상품이 되풀이되면 한 쪽을 더 본다.
  if (value.pages > Math.ceil(value.depth / NAVER_SHOPPING_PAGE_SIZE) + 1) fail("pages_over_depth");
  if (checkedCount > value.pages * NAVER_SHOPPING_PAGE_SIZE) fail("count_over_pages");
  return { version: LIGHT_WINDOW_VERSION, depth: value.depth, pages: value.pages, mode: value.mode };
}

export function validateProviderWindow(value, request, options = {}) {
  if (!isRecord(value)) throw new ContractError("invalid_provider_response", "body");
  if (value.ok !== true) throw new ContractError("invalid_provider_response", "ok");
  if (value.schemaVersion !== SCHEMA_VERSION) {
    throw new ContractError("invalid_provider_response", "schemaVersion");
  }
  if (value.keyword !== request.keyword) throw new ContractError("invalid_provider_response", "keyword");
  if (value.source !== SOURCE) throw new ContractError("untrusted_provider_source", "source");
  if (value.rankEvidence !== RANK_EVIDENCE) {
    throw new ContractError("untrusted_provider_source", "rankEvidence");
  }

  const collectionId = stringValue(value.collectionId, "collectionId", {
    required: true,
    max: 128,
  });
  if (!/^[A-Za-z0-9._:-]+$/u.test(collectionId)) {
    throw new ContractError("invalid_provider_response", "collectionId");
  }
  const collectedAt = validateCollectedAt(value.collectedAt);

  const complete = value.complete === true;
  if (typeof value.complete !== "boolean") {
    throw new ContractError("invalid_provider_response", "complete");
  }
  if (typeof value.partial !== "boolean" || value.partial !== !complete) {
    throw new ContractError("invalid_provider_response", "partial");
  }
  if (typeof value.sourceExhausted !== "boolean") {
    throw new ContractError("invalid_provider_response", "sourceExhausted");
  }

  const marketTotalStatus = value.marketTotalStatus;
  if (marketTotalStatus !== "verified" && marketTotalStatus !== "unavailable") {
    throw new ContractError("invalid_provider_response", "marketTotalStatus");
  }
  const marketTotal = marketTotalStatus === "verified" ? value.marketTotal : null;
  if (
    (marketTotalStatus === "verified" && (!Number.isInteger(marketTotal) || marketTotal < 0))
    || (marketTotalStatus === "unavailable" && value.marketTotal !== null)
  ) {
    throw new ContractError("invalid_provider_response", "marketTotal");
  }

  for (const field of ["checkedCount", "rawCount", "excludedAdCount"]) {
    if (!Number.isInteger(value[field]) || value[field] < 0) {
      throw new ContractError("invalid_provider_response", field);
    }
  }
  if (
    value.checkedCount > request.limit
    || (marketTotalStatus === "verified" && marketTotal < value.checkedCount)
    || value.rawCount < value.checkedCount + value.excludedAdCount
  ) {
    throw new ContractError("invalid_provider_response", "counts");
  }
  if (!Array.isArray(value.items) || value.items.length !== value.checkedCount) {
    throw new ContractError("invalid_provider_response", "items");
  }

  const light = options.light === true;
  const lightWindow = light ? validateLightWindowMark(value.lightWindow, value) : undefined;
  if (light && (value.crossPageProof !== undefined
    || value.finiteWindowProof !== undefined
    || value.renderedOrderProof !== undefined)) {
    throw new ContractError("invalid_provider_response", "lightWindow.unexpected_proof");
  }
  if (!light && value.lightWindow !== undefined) {
    throw new ContractError("invalid_provider_response", "lightWindow.unexpected");
  }
  // 가벼운 창은 도중의 창이다. 정한 깊이까지 다 봤는지는 여기서 묻지 않는다.
  const coverageComplete = light || value.checkedCount >= request.limit || value.sourceExhausted;
  if (!complete || complete !== coverageComplete || value.partial !== false) {
    throw new ContractError("invalid_provider_response", "completion");
  }

  const items = value.items.map((item, index) => validateItem(item, index + 1, request.limit));
  const identityOrigins = new Map();
  let crossPageDuplicate = false;
  for (const item of items) {
    const signals = identitySignals(item);
    for (const signal of signals) {
      const originRank = identityOrigins.get(signal);
      if (originRank != null
        && Math.ceil(originRank / NAVER_SHOPPING_PAGE_SIZE)
          !== Math.ceil(item.organicRank / NAVER_SHOPPING_PAGE_SIZE)) {
        crossPageDuplicate = true;
      }
      if (originRank == null) identityOrigins.set(signal, item.organicRank);
    }
  }
  let crossPageProof;
  // 1.1.32 (production 2026-09-14 → 09-19, 일신한일의료기 탄소매트: 289 organic rows,
  // raw ranks 1..289 without a gap, the same seller product listed on pages 3 and 4, 5 and
  // 6, 6 and 7): a finite market repeats products across pages too. Its two-capture finite
  // digest carries every slot (rank, identities, type, catalog), so it proves those repeats
  // exactly as the rendered-order proof does for a full window (1.1.29). Such a window must
  // not also carry a stable full-window or rendered-order proof.
  const finiteProofOffered = value.checkedCount < request.limit && value.finiteWindowProof !== undefined;
  if (light) {
    // 한 번 읽은 화면 순서 그대로다. 네이버가 같은 상품을 두 쪽에 걸쳐 보여 준 자리도 자리로 센다.
  } else if (crossPageDuplicate && finiteProofOffered) {
    if (value.crossPageProof !== undefined) {
      throw new ContractError("invalid_provider_response", "crossPageProof.unexpected");
    }
  } else if (crossPageDuplicate) {
    if (request.limit !== MAX_RANK_LIMIT || items.length !== MAX_RANK_LIMIT) {
      throw new ContractError("invalid_provider_response", "duplicate_identity");
    }
    // 1.1.29: a window that carries a rendered-order proof proves its
    // cross-page repeats through that proof (validated below); it must not
    // also carry a stable full-window proof.
    if (value.renderedOrderProof === undefined) {
      crossPageProof = validateStableFullWindowProof(value.crossPageProof, items, request.keyword);
    } else if (value.crossPageProof !== undefined) {
      throw new ContractError("invalid_provider_response", "crossPageProof.unexpected");
    }
  } else if (value.crossPageProof !== undefined) {
    throw new ContractError("invalid_provider_response", "crossPageProof.unexpected");
  }
  let finiteWindowProof;
  if (value.checkedCount < request.limit && value.finiteWindowProof !== undefined) {
    if (value.sourceExhausted !== true
      || marketTotalStatus !== "verified"
      || marketTotal !== value.checkedCount) {
      throw new ContractError("invalid_provider_response", "finiteWindowProof.coverage");
    }
    finiteWindowProof = validateStableFiniteWindowProof(
      value.finiteWindowProof,
      items,
      request.keyword,
      marketTotal,
    );
  } else if (value.finiteWindowProof !== undefined) {
    throw new ContractError("invalid_provider_response", "finiteWindowProof.unexpected");
  }
  let renderedOrderProof;
  if (value.renderedOrderProof !== undefined) {
    if (request.limit !== MAX_RANK_LIMIT
      || items.length !== MAX_RANK_LIMIT
      || marketTotalStatus !== "verified"
      || !Number.isInteger(marketTotal)
      || marketTotal < MAX_RANK_LIMIT
      || crossPageProof
      || finiteWindowProof) {
      throw new ContractError("invalid_provider_response", "renderedOrderProof.coverage");
    }
    renderedOrderProof = validateStableRenderedOrderProof(
      value.renderedOrderProof,
      items,
      request.keyword,
    );
  }

  return {
    ok: true,
    schemaVersion: SCHEMA_VERSION,
    keyword: request.keyword,
    source: SOURCE,
    rankEvidence: RANK_EVIDENCE,
    collectionId,
    collectedAt,
    complete,
    partial: false,
    sourceExhausted: value.sourceExhausted,
    marketTotal,
    marketTotalStatus,
    checkedCount: value.checkedCount,
    rawCount: value.rawCount,
    excludedAdCount: value.excludedAdCount,
    items,
    ...(crossPageProof ? { crossPageProof } : {}),
    ...(finiteWindowProof ? { finiteWindowProof } : {}),
    ...(renderedOrderProof ? { renderedOrderProof } : {}),
    ...(lightWindow ? { lightWindow } : {}),
  };
}
