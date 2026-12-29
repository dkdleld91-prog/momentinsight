import crypto from "node:crypto";

import { LOCAL_WORKER_MAX_CLOCK_SKEW_SECONDS } from "../local-worker-auth.mjs";
import {
  NAVER_SHOPPING_ORGANIC_WINDOW_SCHEMA,
  normalizeText,
  trustedCollectorWindow,
} from "../handlers/naver-shopping-rank.mjs";
import {
  STABLE_FINITE_WINDOW_PROOF_VERSION,
  validateLightWindowMark,
} from "../../../tools/naver-shopping-rank-collector/src/contract.mjs";

export const LOCAL_WORKER_ORGANIC_LIMIT = 300;
const LOCAL_WORKER_PAGE_SIZE = 40;
export const LOCAL_WORKER_BODY_MAX_BYTES = 4 * 1024 * 1024;
export const LOCAL_WORKER_ENDPOINT_PATH = "/api/naver-shopping-local-worker";
export const STABLE_FINITE_CANARY_TRACKER_ID = "c0ccded2-9bf7-488e-af8d-00898c0a1ff8";
export const STABLE_FINITE_CANARY_KEYWORD = "아이쉘 차량용 거치대";
export const STABLE_FINITE_CANARY_SELLER_PRODUCT_ID = "13327339525";
export const STABLE_FINITE_CANARY_PARENT_CATALOG_ID = "59776958987";
const DEFAULT_MAX_WINDOW_AGE_MS = 15 * 60_000;
const DEFAULT_FUTURE_TOLERANCE_MS = LOCAL_WORKER_MAX_CLOCK_SKEW_SECONDS * 1000;
// The shared collector contract rejects deadlines more than 15 minutes ahead.
// Keep one minute of validation/transport headroom below that hard boundary.
const LOCAL_WORKER_REQUEST_TIMEOUT_MS = 14 * 60_000;
const COLLECTION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,159}$/u;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

// 1.1.33 (2026-09-27 standby incident): the single sanitizer for the original
// browser error text that rides beside a typed failure code (extension ->
// native host -> local worker -> server failure evidence). Printable ASCII only,
// cut at the first "http" / "://" / " url" / "?" so no address or query rides
// along, whitespace collapsed, at most 120 characters, and an ASCII job keyword
// (3+ characters, not counting spaces) that still appears is replaced by "<kw>"
// where it appears. Idempotent. Never part of a failure code or circuit
// signature, never sent to an RPC. The extension keeps the same rule without
// the keyword step (collectionErrorDetail in service-worker.js, parity-tested).
export const COLLECTION_ERROR_DETAIL_MAX_CHARS = 120;
const COLLECTION_ERROR_DETAIL_CUT_MARKERS = Object.freeze(["http", "://", " url", "?"]);
const COLLECTION_ERROR_DETAIL_KEYWORD_MIN_CHARS = 3;

function collectionErrorDetailKeywordPattern(keyword) {
  if (typeof keyword !== "string") return null;
  const tokens = keyword.replace(/[^\x20-\x7E]+/gu, " ").trim().split(/\s+/u).filter(Boolean);
  // Spaces between tokens do not count: "A B" is two characters and would
  // otherwise cut "ab" out of Chrome's own words ("No t<kw> with id").
  if (tokens.join("").length < COLLECTION_ERROR_DETAIL_KEYWORD_MIN_CHARS) return null;
  const escaped = tokens.map((token) => token.replace(/[.*+?^${}()|[\]\\/]/gu, "\\$&"));
  return new RegExp(escaped.join("\\s*"), "giu");
}

export function sanitizeCollectionErrorDetail(value, options = {}) {
  if (typeof value !== "string" || !value) return "";
  const printable = value.slice(0, 1_000).replace(/[^\x20-\x7E]+/gu, " ");
  const cutAt = Math.min(
    printable.length,
    ...COLLECTION_ERROR_DETAIL_CUT_MARKERS
      .map((marker) => printable.indexOf(marker))
      .filter((index) => index >= 0),
  );
  let text = printable.slice(0, cutAt).replace(/\s+/gu, " ").trim();
  // Within this function the keyword is replaced before the length cut, so a
  // keyword straddling the 120th character leaves no fragment here. That is not
  // a chain guarantee: the extension has already cut its copy at 120 characters
  // without a keyword step, so end to end the order is 120 -> keyword and an
  // ASCII keyword cut by the extension at the 120th character can leave a
  // fragment (URLs are cut first and Korean keywords never survive the ASCII
  // filter, so this needs a bare ASCII keyword near character 120).
  const keywordPattern = collectionErrorDetailKeywordPattern(options.keyword);
  if (keywordPattern) text = text.replace(keywordPattern, "<kw>");
  return text.slice(0, COLLECTION_ERROR_DETAIL_MAX_CHARS).trim();
}

function contractError(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

function finiteTime(value, code) {
  const parsed = Date.parse(String(value || ""));
  if (!Number.isFinite(parsed)) throw contractError(code);
  return parsed;
}

function boundedDuration(value, fallback, minimum, maximum) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(minimum, Math.min(maximum, parsed));
}

function assertFreshWindow(trusted, options = {}) {
  const nowMs = Number(options.nowMs ?? Date.now());
  const maxAgeMs = boundedDuration(options.maxAgeMs, DEFAULT_MAX_WINDOW_AGE_MS, 60_000, 60 * 60_000);
  const futureToleranceMs = boundedDuration(
    options.futureToleranceMs,
    DEFAULT_FUTURE_TOLERANCE_MS,
    0,
    5 * 60_000,
  );
  const collectedAtMs = finiteTime(trusted.collectedAt, "local_worker_collected_at_invalid");
  if (collectedAtMs < nowMs - maxAgeMs || collectedAtMs > nowMs + futureToleranceMs) {
    throw contractError("local_worker_window_stale");
  }
}

export function validateLocalWorkerJob(payload = {}, options = {}) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw contractError("local_worker_job_invalid");
  }
  const keyword = normalizeText(payload.keyword);
  const limit = Number(payload.limit);
  const claims = Array.isArray(payload.claims) ? payload.claims : [];
  const kind = payload.kind === "lookup" ? "lookup" : "tracker";
  if (!keyword || limit !== LOCAL_WORKER_ORGANIC_LIMIT || claims.length < 1 || claims.length > 100) {
    throw contractError("local_worker_job_invalid");
  }
  if (kind === "lookup" && claims.length !== 1) throw contractError("local_worker_job_invalid");

  const seen = new Set();
  const normalizedClaims = claims.map((claim) => {
    const claimId = String(kind === "lookup" ? claim?.lookupJobId : claim?.trackerId || "").trim().toLowerCase();
    const leaseStartedAt = new Date(finiteTime(claim?.leaseStartedAt, "local_worker_lease_invalid")).toISOString();
    const leaseUntil = new Date(finiteTime(claim?.leaseUntil, "local_worker_lease_invalid")).toISOString();
    const leaseExpired = options.requireActiveLease === true
      && Date.parse(leaseUntil) <= Number(options.nowMs ?? Date.now());
    if (!UUID_PATTERN.test(claimId)
      || Date.parse(leaseUntil) <= Date.parse(leaseStartedAt)
      || leaseExpired
      || seen.has(claimId)) {
      throw contractError("local_worker_lease_invalid");
    }
    seen.add(claimId);
    return kind === "lookup"
      ? { lookupJobId: claimId, leaseStartedAt, leaseUntil }
      : { trackerId: claimId, leaseStartedAt, leaseUntil };
  });

  return {
    ...(kind === "lookup" ? { kind } : {}),
    keyword,
    limit,
    claims: normalizedClaims,
  };
}

// 1.1.35 가벼운 창: 지금까지 연 쪽을 순서대로 이은 것. 다 봤는지(찾음 · 정한 깊이 · 상품이 더 없음)는 서버가 이 창만 보고 정한다.
export function validateLightLocalWorkerWindow(payload, options = {}) {
  const keyword = normalizeText(options.keyword);
  if (!keyword) throw contractError("local_worker_keyword_missing");
  const trusted = trustedCollectorWindow(payload, {
    keyword,
    maxRank: LOCAL_WORKER_ORGANIC_LIMIT,
    light: true,
  });
  let lightWindow;
  try {
    lightWindow = validateLightWindowMark(trusted.lightWindow, trusted);
  } catch {
    throw contractError("local_worker_light_window_invalid");
  }
  if (lightWindow.depth !== options.depth) throw contractError("local_worker_light_depth_mismatch");
  if (!COLLECTION_ID_PATTERN.test(trusted.collectionId)) {
    throw contractError("local_worker_collection_id_invalid");
  }
  assertFreshWindow(trusted, options);
  return { ...trusted, lightWindow };
}

export function validateStrictLocalWorkerWindow(payload, options = {}) {
  const keyword = normalizeText(options.keyword);
  if (!keyword) throw contractError("local_worker_keyword_missing");
  const trusted = trustedCollectorWindow(payload, {
    keyword,
    maxRank: LOCAL_WORKER_ORGANIC_LIMIT,
  });
  const exactWindow = trusted.checkedCount === LOCAL_WORKER_ORGANIC_LIMIT
    && trusted.items.length === LOCAL_WORKER_ORGANIC_LIMIT;
  const stableFiniteWindow = options.allowStableFinite === true
    && trusted.finiteWindowProof?.version === STABLE_FINITE_WINDOW_PROOF_VERSION
    && trusted.checkedCount > 0
    && trusted.checkedCount < LOCAL_WORKER_ORGANIC_LIMIT
    && trusted.items.length === trusted.checkedCount
    && trusted.sourceExhausted === true
    && trusted.marketTotalStatus === "verified"
    && trusted.marketTotal === trusted.checkedCount;
  if (
    trusted.schemaVersion !== NAVER_SHOPPING_ORGANIC_WINDOW_SCHEMA
    || (!exactWindow && !stableFiniteWindow)
    || trusted.complete !== true
    || trusted.partial !== false
  ) {
    throw contractError("local_worker_window_not_300");
  }
  if (!COLLECTION_ID_PATTERN.test(trusted.collectionId)) {
    throw contractError("local_worker_collection_id_invalid");
  }

  assertFreshWindow(trusted, options);
  return trusted;
}

// Audit-only identity of the original stable-finite canary. Since runtime
// 1.1.21 no collector, handler or database gate consults it: every tracker job
// may commit a proven finite market. It remains exported so archived audits
// and tests can keep naming the canary that produced the historical evidence.
export function isStableFiniteCanaryJob(job = {}) {
  return job?.kind !== "lookup"
    && normalizeText(job?.keyword) === STABLE_FINITE_CANARY_KEYWORD
    && Array.isArray(job?.claims)
    && job.claims.length === 1
    && String(job.claims[0]?.trackerId || "").trim().toLowerCase()
      === STABLE_FINITE_CANARY_TRACKER_ID;
}

export function localWorkerCollectionKey(trackerId, collectionId) {
  const normalizedTrackerId = String(trackerId || "").trim().toLowerCase();
  const normalizedCollectionId = String(collectionId || "").trim();
  if (!UUID_PATTERN.test(normalizedTrackerId) || !COLLECTION_ID_PATTERN.test(normalizedCollectionId)) {
    throw contractError("local_worker_collection_key_invalid");
  }
  return crypto
    .createHash("sha256")
    .update(`${normalizedTrackerId}\n${normalizedCollectionId}`, "utf8")
    .digest("hex");
}

export function localWorkerRankRequest(job, nowMs = Date.now(), timeoutMs = LOCAL_WORKER_REQUEST_TIMEOUT_MS) {
  const normalized = validateLocalWorkerJob(job, { requireActiveLease: true, nowMs });
  const boundedTimeout = Math.max(
    30_000,
    Math.min(LOCAL_WORKER_REQUEST_TIMEOUT_MS, Number(timeoutMs || LOCAL_WORKER_REQUEST_TIMEOUT_MS)),
  );
  return {
    schemaVersion: NAVER_SHOPPING_ORGANIC_WINDOW_SCHEMA,
    keyword: normalized.keyword,
    limit: LOCAL_WORKER_ORGANIC_LIMIT,
    sort: "relevance",
    rankPolicy: "organic_only",
    deadlineAt: new Date(Number(nowMs) + boundedTimeout).toISOString(),
  };
}
