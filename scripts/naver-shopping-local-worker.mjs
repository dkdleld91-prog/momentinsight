import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { signLocalWorkerRequest } from "../src/server/local-worker-auth.mjs";
import {
  LOCAL_WORKER_BODY_MAX_BYTES,
  LOCAL_WORKER_ENDPOINT_PATH,
  LOCAL_WORKER_ORGANIC_LIMIT,
  localWorkerRankRequest,
  sanitizeCollectionErrorDetail,
  validateLocalWorkerJob,
  validateStrictLocalWorkerWindow,
} from "../src/server/naver-shopping/local-worker-contract.mjs";
import { SCHEMA_VERSION } from "../tools/naver-shopping-rank-collector/src/contract.mjs";
import {
  createPlaywrightProvider,
  defaultNaverShoppingProfileDir,
  validateNaverShoppingProfileDir,
} from "../tools/naver-shopping-rank-collector/src/provider.mjs";

const DEFAULT_API_ORIGIN = "https://insight.momentlabs.co.kr";
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_SUBMIT_TIMEOUT_MS = 120_000;
const DEFAULT_LOCK_STALE_MS = 8 * 60 * 60_000;
// 한 묶음은 길어야 15분이다. 이보다 짧게 두면 아직 재고 있는 자기 자신의 자물쇠를 다음 실행이 빼앗을 수 있다.
const MIN_LOCK_STALE_MS = 30 * 60_000;
const LOCK_INITIALIZATION_GRACE_MS = 60_000;
const DEFAULT_ALLOWED_ORIGINS = new Set([
  "https://insight.momentlabs.co.kr",
  "http://127.0.0.1",
  "http://localhost",
]);
const SAFE_FAILURE_CODES = new Set([
  "naver_http_418",
  "naver_http_403",
  "naver_http_429",
  "naver_access_blocked",
  "naver_captcha_detected",
  "naver_auth_required",
  "naver_selector_drift",
  "naver_verification_required",
  "naver_next_data_missing",
  "naver_page_timeout",
  "naver_page_script_timeout",
  "naver_navigation_invalid",
  "naver_home_navigation_failed",
  "naver_normal_search_navigation_failed",
  "naver_price_compare_navigation_failed",
  "naver_page_navigation_failed",
  "naver_navigation_path_mismatch",
  "naver_navigation_url_query_mismatch",
  "naver_navigation_url_page_mismatch",
  "naver_navigation_data_query_mismatch",
  "naver_navigation_data_page_mismatch",
  "naver_page_read_state_unstable",
  "naver_page_script_failed",
  "naver_page_navigation_result_missing",
  "naver_home_search_result_missing",
  "naver_home_search_target_invalid",
  "naver_price_compare_result_missing",
  "naver_price_compare_target_invalid",
  "naver_price_compare_target_missing",
  "naver_pagination_target_missing",
  "naver_network_restricted",
  "provider_deadline_exceeded",
  "provider_partial_window",
  "provider_browser_collection_failed",
  "naver_next_data_invalid_json",
  "naver_next_data_schema_drift",
  "naver_next_data_rank_drift",
  "provider_duplicate_identity",
  "provider_stable_window_unproven",
  "provider_stable_rendered_order_unproven",
  "provider_rendered_order_candidate_invalid",
  "provider_stable_finite_window_unproven",
  "provider_row_invalid",
  "provider_row_title_missing",
  "provider_row_identity_missing",
  "native_host_page_invalid",
  "native_host_limit_invalid",
  "native_host_pages_incomplete",
  "native_host_pages_out_of_order",
  "native_host_rows_invalid",
  "native_host_collection_invalid",
  "local_worker_window_not_300",
  "local_worker_lease_lost",
  "local_worker_collection_conflict",
  "local_worker_submit_body_too_large",
  "local_worker_submit_incomplete",
  "local_worker_submit_partial",
  "local_worker_match_result_incomplete",
  "local_worker_finite_match_invalid",
  "local_worker_commit_invalid",
  "local_worker_commit_unavailable",
  "local_worker_submit_failed",
  "native_host_request_id_mismatch",
  "native_host_response_timeout",
]);
const SAFE_DETAIL_FAILURE_CODES = new Set([
  "naver_next_data_schema_drift",
  "naver_next_data_rank_drift",
  "provider_partial_window",
  "provider_row_invalid",
  "provider_row_title_missing",
  "provider_row_identity_missing",
  "native_host_page_invalid",
  "native_host_pages_out_of_order",
]);
const TRACKER_ISOLATED_FAILURE_CODES = new Set([
  "local_worker_submit_body_too_large",
  "local_worker_window_not_300",
  "local_worker_match_result_incomplete",
  "provider_duplicate_identity",
  "provider_stable_window_unproven",
  "provider_stable_rendered_order_unproven",
  "provider_rendered_order_candidate_invalid",
  "provider_stable_finite_window_unproven",
  "local_worker_finite_match_invalid",
  "naver_next_data_rank_drift",
  "provider_partial_window",
  "provider_row_invalid",
  "provider_row_title_missing",
  "provider_row_identity_missing",
]);
const RUN_HALT_FAILURE_CODES = new Set([
  "naver_http_418",
  "naver_http_403",
  "naver_http_429",
  "naver_access_blocked",
  "naver_captcha_detected",
  "naver_auth_required",
  "naver_verification_required",
  "naver_next_data_missing",
  "naver_page_timeout",
  "naver_page_script_timeout",
  "naver_navigation_invalid",
  "naver_home_navigation_failed",
  "naver_normal_search_navigation_failed",
  "naver_price_compare_navigation_failed",
  "naver_page_navigation_failed",
  "naver_navigation_path_mismatch",
  "naver_navigation_url_query_mismatch",
  "naver_navigation_url_page_mismatch",
  "naver_navigation_data_query_mismatch",
  "naver_navigation_data_page_mismatch",
  "naver_page_read_state_unstable",
  "naver_page_navigation_result_missing",
  "naver_home_search_result_missing",
  "naver_home_search_target_invalid",
  "naver_price_compare_result_missing",
  "naver_price_compare_target_invalid",
  "naver_price_compare_target_missing",
  "naver_pagination_target_missing",
  "naver_network_restricted",
]);
const SECURITY_FAILURE_CODES = new Set([
  "naver_http_418",
  "naver_http_403",
  "naver_http_429",
  "naver_access_blocked",
  "naver_captcha_detected",
  "naver_auth_required",
  "naver_verification_required",
  "naver_network_restricted",
]);
const EXPECTED_RUNTIME_VERSION = "1.1.35";
const WORKER_RUN_TRIGGERS = new Set([
  "manual",
  "rank-catch-up",
  "rank-0900",
  "rank-1500",
  "rank-remote",
  "mac-standby",
  "github-cloud",
]);
const RUNTIME_FINGERPRINT_PATTERN = /^(?!0{64}$)[0-9a-f]{64}$/u;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const WORKER_ID_PATTERN = /^[a-z0-9][a-z0-9:_-]{2,63}$/u;
const INTERNAL_FAILURE_CODE_PATTERN = /^(?:local_worker|native_host|provider|naver)_[a-z0-9_:-]{2,79}$/u;
const SUBMIT_CLAIM_STATUSES = new Set([
  "committed",
  "already_committed",
  "lease_lost",
  "collection_conflict",
  "uncommitted",
]);
const SUBMIT_PARTIAL_CAUSE_CODES = new Set([
  "local_worker_match_result_incomplete",
  "local_worker_commit_invalid",
  "local_worker_commit_unavailable",
  "local_worker_submit_failed",
]);
const STRICT_TRACKER_PARTIAL_WINDOW_PATTERN = /^provider_partial_window:([1-9]|[1-9][0-9]|[12][0-9]{2})_300$/u;
// A finite market that fails its two-capture proof or its exact match says
// nothing about the collector's ability to walk a full 300-window, so these
// tracker-scoped failures never count against the global cadence evidence.
const FINITE_WINDOW_CADENCE_NEUTRAL_FAILURE_CODES = new Set([
  "provider_stable_finite_window_unproven",
  "local_worker_finite_match_invalid",
]);

async function runtimeIdentityInput(options, env) {
  let identity = options.runtimeIdentity || {
    version: env.MI_NAVER_SHOPPING_RUNTIME_VERSION,
    fingerprint: env.MI_NAVER_SHOPPING_RUNTIME_FINGERPRINT,
  };
  if (!identity.version && !identity.fingerprint) {
    const [localWorkerSource, contractSource] = await Promise.all([
      fs.readFile(new URL(import.meta.url)),
      fs.readFile(new URL("../src/server/naver-shopping/local-worker-contract.mjs", import.meta.url)),
    ]);
    identity = {
      version: EXPECTED_RUNTIME_VERSION,
      fingerprint: crypto.createHash("sha256").update([
        EXPECTED_RUNTIME_VERSION,
        crypto.createHash("sha256").update(localWorkerSource).digest("hex"),
        crypto.createHash("sha256").update(contractSource).digest("hex"),
        "direct-standby",
      ].join("\n"), "utf8").digest("hex"),
    };
  }
  const version = String(identity?.version || "").trim();
  const fingerprint = String(identity?.fingerprint || "").trim().toLowerCase();
  if (version !== EXPECTED_RUNTIME_VERSION || !RUNTIME_FINGERPRINT_PATTERN.test(fingerprint)) {
    throw new Error("local_worker_runtime_identity_invalid");
  }
  return { version, fingerprint };
}

function runTriggerInput(options, env) {
  const trigger = String(
    options.runTrigger ?? env.MI_NAVER_SHOPPING_RUN_TRIGGER ?? "",
  ).trim().toLowerCase();
  if (!WORKER_RUN_TRIGGERS.has(trigger)) {
    throw new Error("local_worker_run_trigger_invalid");
  }
  return trigger;
}

// Every tracker job may prove a stable finite market (fewer than 300 organic
// rows) on any trigger and any worker. The proof itself — two independent
// captures with identical ordered direct-ID digests, a verified market total
// equal to the row count and an exhausted source — is what keeps the finite
// path safe; no allowlist of trackers, workers or triggers is consulted. A
// one-off lookup still requires a strict 300-window.
function stableFinitePrecollectionAllowed(job, context) {
  return job?.kind !== "lookup"
    && context.runtimeVersion === EXPECTED_RUNTIME_VERSION
    && RUNTIME_FINGERPRINT_PATTERN.test(context.runtimeFingerprint);
}

function failureScope(job, failureCode) {
  const baseCode = String(failureCode || "").split(":", 1)[0];
  if (SECURITY_FAILURE_CODES.has(baseCode)) return "security";
  // A one-off lookup is not durable N30 cycle evidence. Every non-security
  // failure remains lookup-scoped so it cannot advance or open the global
  // circuit, regardless of whether the submit transport returned a body.
  if (job?.kind === "lookup") return "lookup";
  if (TRACKER_ISOLATED_FAILURE_CODES.has(baseCode)) return "tracker";
  if (job?.kind !== "lookup"
    && /^(?:local_worker_tracker_|local_worker_target_)/u.test(baseCode)) return "tracker";
  return "system";
}

function submitPartialCauseCode(partial, fallbackCode) {
  const code = String(partial?.causeCode || "").trim().toLowerCase();
  return SUBMIT_PARTIAL_CAUSE_CODES.has(code) ? code : fallbackCode;
}

function jobProgressIdentity(job) {
  return {
    jobKind: job?.kind === "lookup" ? "lookup" : "tracker",
    trackerId: job?.kind === "lookup" ? null : job?.claims?.[0]?.trackerId || null,
  };
}

function jobClaimId(job, claim) {
  return String(job?.kind === "lookup" ? claim?.lookupJobId : claim?.trackerId || "")
    .trim()
    .toLowerCase();
}

function submitClaimOutcome(payload, job, options = {}) {
  if (!Array.isArray(payload?.claimResults)) return null;
  const claimsById = new Map(job.claims.map((claim) => [jobClaimId(job, claim), claim]));
  const seen = new Set();
  const results = [];
  for (const rawResult of payload.claimResults) {
    const claimId = String(rawResult?.claimId || "").trim().toLowerCase();
    const status = String(rawResult?.status || "").trim().toLowerCase();
    if (!claimsById.has(claimId)
      || seen.has(claimId)
      || !SUBMIT_CLAIM_STATUSES.has(status)
      || (options.allowUncommitted !== true && status === "uncommitted")) {
      return null;
    }
    seen.add(claimId);
    results.push({ claimId, status });
  }
  if (options.requireComplete === true && seen.size !== job.claims.length) return null;
  const count = (status) => results.filter((result) => result.status === status).length;
  const counts = {
    committedCount: count("committed"),
    alreadyCommittedCount: count("already_committed"),
    leaseLostCount: count("lease_lost"),
    collectionConflictCount: count("collection_conflict"),
    uncommittedCount: count("uncommitted"),
    processedCount: results.length,
  };
  for (const key of [
    "committedCount",
    "alreadyCommittedCount",
    "leaseLostCount",
    "collectionConflictCount",
    "processedCount",
  ]) {
    if (payload[key] != null && Number(payload[key]) !== counts[key]) return null;
  }
  if (payload.uncommittedCount != null && Number(payload.uncommittedCount) !== counts.uncommittedCount) {
    return null;
  }
  return {
    ...counts,
    results,
    uncommittedClaims: results
      .filter((result) => result.status === "uncommitted")
      .map((result) => claimsById.get(result.claimId)),
    unreportedClaims: job.claims.filter((claim) => !seen.has(jobClaimId(job, claim))),
  };
}

function restoreBaselineCadence(summary) {
  if (Object.hasOwn(summary, "cadenceMinutes")) summary.cadenceMinutes = 10;
  delete summary.cadenceEligible;
}

function isStrictTrackerPartialWindowFailure(scope, failureCode) {
  return scope === "tracker"
    && STRICT_TRACKER_PARTIAL_WINDOW_PATTERN.test(String(failureCode || ""));
}

function isCadenceNeutralTrackerFailure(job, scope, failureCode) {
  if (isStrictTrackerPartialWindowFailure(scope, failureCode)) return true;
  const baseCode = String(failureCode || "").split(":", 1)[0];
  return scope === "tracker"
    && job?.kind !== "lookup"
    && FINITE_WINDOW_CADENCE_NEUTRAL_FAILURE_CODES.has(baseCode);
}

// 1.1.33 (2026-09-27 incident): claim-lane grants the single half-open
// automatic-recovery lease to whichever run asks first, and on a returning
// primary that is usually the one-minute rank-remote poll. That poll used to
// drop the grant for want of a wake signal (release keeps the circuit half-open
// with no work), so the probe waited for the next rank-catch-up alarm, up to
// ten more minutes. Only this exact DB grant, and only on the primary, may skip
// the wake gate; the run is still capped at one job and the DB still hands out
// one half-open lease per open circuit. A standby keeps the wake gate so its
// one-shot handoff is not spent more often than before.
function halfOpenAutoRecoveryProbe(lane, workerRole) {
  return workerRole === "primary"
    && lane?.granted === true
    && lane.autoRecovery === true
    && String(lane.circuitState || "").toLowerCase() === "half_open";
}

function workerCoordinationIdentity(env) {
  const fallbackDigest = crypto
    .createHash("sha256")
    .update(`${os.platform()}\n${os.hostname()}`, "utf8")
    .digest("hex")
    .slice(0, 12);
  const workerId = String(
    env.MI_NAVER_SHOPPING_WORKER_ID || `local-${os.platform()}-${fallbackDigest}`,
  ).trim().toLowerCase();
  const workerRole = String(env.MI_NAVER_SHOPPING_WORKER_ROLE || "standby").trim().toLowerCase();
  if (!WORKER_ID_PATTERN.test(workerId)) throw new Error("local_worker_id_invalid");
  if (!["primary", "standby"].includes(workerRole)) throw new Error("local_worker_role_invalid");
  return { workerId, workerRole };
}

function enabled(env) {
  return String(env.MI_NAVER_SHOPPING_LOCAL_WORKER_ENABLED || "").trim().toLowerCase() === "true";
}

function boundedInteger(value, fallback, minimum, maximum) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(minimum, Math.min(maximum, Math.trunc(parsed)));
}

function boundedResponseCount(value, maximum) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= maximum ? parsed : 0;
}

function workerEndpoint(env) {
  const explicit = String(env.MI_NAVER_SHOPPING_LOCAL_WORKER_API_URL || "").trim();
  const url = new URL(explicit || LOCAL_WORKER_ENDPOINT_PATH, DEFAULT_API_ORIGIN);
  if (url.pathname !== LOCAL_WORKER_ENDPOINT_PATH || url.search || url.hash) {
    throw new Error("local_worker_api_url_invalid");
  }
  if (url.protocol !== "https:" && !["127.0.0.1", "localhost"].includes(url.hostname)) {
    throw new Error("local_worker_api_https_required");
  }
  const configuredOrigins = String(env.MI_NAVER_SHOPPING_LOCAL_WORKER_ALLOWED_ORIGINS || "")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
  const allowedOrigins = configuredOrigins.length
    ? new Set(configuredOrigins)
    : DEFAULT_ALLOWED_ORIGINS;
  if (!allowedOrigins.has(url.origin.toLowerCase())) {
    throw new Error("local_worker_api_origin_not_allowed");
  }
  return url;
}

// 2026-09-11: a detail outside the known list used to be dropped, which left
// the DB ledger with a bare code (three `provider_stable_rendered_order_unproven`
// entries on the first 1.1.23 evening) and every investigation needing a
// console run. Unknown details are now recorded in the same safe charset
// instead of erased; scope classification only reads the base code.
function sanitizedFailureDetail(baseCode, detail) {
  const normalized = String(detail || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_:-]+/gu, "_")
    .replace(/^_+|_+$/gu, "")
    .slice(0, Math.max(0, 79 - baseCode.length));
  return normalized ? `${baseCode}:${normalized}`.slice(0, 80) : baseCode;
}

// 1.1.30: the native host summarises every capture of a failed collection onto the
// error (identities and raw numbers only). It rides along with the failure report so
// the cause can be read from data; it never changes what is reported as the failure.
const FAILURE_EVIDENCE_MAX_CHARS = 24000;
const FAILURE_EVIDENCE_VERSIONS = new Set(["collection-evidence-v1", "collection-evidence-v2"]);
function boundedFailureEvidence(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if (!FAILURE_EVIDENCE_VERSIONS.has(value.version) || !Array.isArray(value.passes)) return null;
  // 1.1.31: the branch trace and the slot diff of the last digest comparison
  // ride along with the page rows.
  const trace = Array.isArray(value.trace)
    ? value.trace.slice(0, 24).map((entry) => String(entry).slice(0, 80))
    : null;
  const diff = value.diff && typeof value.diff === "object" && !Array.isArray(value.diff) ? value.diff : null;
  const evidence = {
    version: value.version,
    keyword: String(value.keyword ?? "").slice(0, 80),
    passes: value.passes.slice(0, 3),
    truncated: value.truncated === true,
    ...(trace && trace.length ? { trace } : {}),
    ...(diff ? { diff } : {}),
  };
  return JSON.stringify(evidence).length <= FAILURE_EVIDENCE_MAX_CHARS ? evidence : null;
}

function safeFailureCode(error) {
  const code = String(error?.result?.code || error?.code || error?.message || "")
    .trim()
    .toLowerCase();
  const baseCode = code.split(":", 1)[0];
  if (baseCode === "provider_duplicate_identity") {
    const detail = String(error?.detail || "").trim().toLowerCase();
    return /^(?:[1-8]):(?:\d{1,3}):(?:duplicate_row|page_overlap):(?:[1-8])$/u.test(detail)
      ? `${baseCode}:${detail}`
      : baseCode;
  }
  if (baseCode === "provider_partial_window") {
    const detail = String(error?.detail || "").trim().toLowerCase();
    return /^(?:[0-9]|[1-9][0-9]{1,2})\/300$/u.test(detail)
      ? `${baseCode}:${detail.replace("/", "_")}`
      : baseCode;
  }
  if (baseCode === "provider_stable_window_unproven") {
    const detail = String(error?.detail || "").trim().toLowerCase();
    // 1.1.31: the bounded third capture of the stable full-window proof
    // reports `three_passes` when no pair of the three captures agrees.
    return /^(?:capture_ids|digest_mismatch|page_budget|three_passes)$/u.test(detail)
      ? `${baseCode}:${detail}`
      : baseCode;
  }
  if (baseCode === "provider_stable_finite_window_unproven") {
    // 1.1.29: the finite-market arbitration reason was invisible in production
    // (2026-09-11 22:45, 09-13 13:24, 일신한일의료기 탄소매트) — pass the fixed
    // vocabulary through so the failure can be read from the event row.
    // 1.1.31 (production 2026-09-14 19:07 and 09-16 14:30 KST, 탄소매트): the
    // native host's `three_passes` reason was missing from this vocabulary, so
    // both failures were recorded without a reason.
    const detail = String(error?.detail || "").trim().toLowerCase();
    return /^(?:capture_ids|coverage|count_mismatch|digest_mismatch|digest_invalid|page_budget|three_passes)$/u.test(detail)
      ? `${baseCode}:${detail}`
      : baseCode;
  }
  if (baseCode === "provider_stable_rendered_order_unproven") {
    const detail = String(error?.detail || "")
      .trim()
      .toLowerCase()
      .replaceAll(".", "_");
    return /^(?:proof_missing|capture_ids|structure_mismatch|digest_mismatch|page_order|page_budget|market_total|invalid_window|page_boundary:[1-8](?::g(?:m?[0-9]{1,3}):l[0-9]{1,3})?|renderedorderproof_duplicate_identity)$/u.test(detail)
      ? `${baseCode}:${detail}`
      : sanitizedFailureDetail(baseCode, detail);
  }
  if (baseCode === "provider_rendered_order_candidate_invalid") {
    const detail = String(error?.detail || "").trim().toLowerCase();
    return /^(?:[1-8]:(?:organic_count|raw_rank_span)|[1-8]:[0-9]{1,2}:(?:helper|ad_classification|raw_rank|duplicate_slot))$/u.test(detail)
      ? `${baseCode}:${detail}`
      : sanitizedFailureDetail(baseCode, detail);
  }
  if (!SAFE_FAILURE_CODES.has(code) && !INTERNAL_FAILURE_CODE_PATTERN.test(code)) {
    return "local_worker_collection_failed";
  }
  if (!SAFE_DETAIL_FAILURE_CODES.has(code)) return code;
  const detail = String(error?.detail || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_:-]+/gu, "_")
    .replace(/^_+|_+$/gu, "")
    .slice(0, Math.max(0, 79 - code.length));
  return detail ? `${code}:${detail}`.slice(0, 80) : code;
}

async function signedWorkerAction(endpoint, secret, payload, options = {}) {
  const rawBody = JSON.stringify(payload);
  if (["submit", "light-read"].includes(payload?.action)
    && Buffer.byteLength(rawBody, "utf8") > LOCAL_WORKER_BODY_MAX_BYTES) {
    const error = new Error("local_worker_submit_body_too_large");
    error.code = "local_worker_submit_body_too_large";
    throw error;
  }
  const timestamp = String(Math.trunc((options.nowMs?.() ?? Date.now()) / 1000));
  const nonce = options.randomUUID?.() || crypto.randomUUID();
  const signature = signLocalWorkerRequest(secret, {
    timestamp,
    nonce,
    method: "POST",
    audience: endpoint.origin,
    path: endpoint.pathname,
    body: rawBody,
  });
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs || DEFAULT_REQUEST_TIMEOUT_MS);
  let response;
  let responseText = "";
  try {
    response = await (options.fetchImpl || globalThis.fetch)(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-mi-worker-timestamp": timestamp,
        "x-mi-worker-nonce": nonce,
        "x-mi-worker-signature": signature,
      },
      body: rawBody,
      signal: controller.signal,
    });
    responseText = await response.text();
  } finally {
    clearTimeout(timeout);
  }
  let result = {};
  try {
    result = responseText ? JSON.parse(responseText) : {};
  } catch {
    throw new Error("local_worker_api_invalid_json");
  }
  if (!response.ok || result?.ok !== true) {
    const responseCode = response.status === 413 && payload?.action === "submit"
      ? "local_worker_submit_body_too_large"
      : String(result?.code || "local_worker_api_failed");
    const error = new Error(responseCode);
    error.code = responseCode;
    error.status = response.status;
    error.result = result;
    throw error;
  }
  return result;
}

function processAlive(pid, killImpl = process.kill) {
  if (!Number.isSafeInteger(pid) || pid <= 1) return false;
  try {
    killImpl(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

async function lockState(lockPath, options = {}) {
  const stat = await fs.stat(lockPath);
  let owner = null;
  try {
    owner = JSON.parse(await fs.readFile(`${lockPath}/owner.json`, "utf8"));
  } catch {
    try {
      owner = { pid: Number(String(await fs.readFile(`${lockPath}/pid`, "utf8")).trim()) };
    } catch {
      owner = null;
    }
  }
  const ageMs = Math.max(0, Number(options.nowMs ?? Date.now()) - Number(stat.mtimeMs || 0));
  const pid = Number(owner?.pid);
  const hasValidOwnerPid = Number.isSafeInteger(pid) && pid > 1;
  const alive = processAlive(pid, options.killImpl);
  const staleMs = boundedInteger(options.staleMs, DEFAULT_LOCK_STALE_MS, MIN_LOCK_STALE_MS, 24 * 60 * 60_000);
  return {
    owner,
    ageMs,
    stale: (hasValidOwnerPid && !alive)
      || (!hasValidOwnerPid && ageMs >= LOCK_INITIALIZATION_GRACE_MS)
      || ageMs >= staleMs,
  };
}

export async function acquireWorkerLock(lockPath, options = {}) {
  const owner = {
    pid: Number(options.pid || process.pid),
    token: options.token || crypto.randomUUID(),
    createdAt: new Date(Number(options.nowMs ?? Date.now())).toISOString(),
  };
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      await fs.mkdir(lockPath, { mode: 0o700 });
      await fs.writeFile(`${lockPath}/owner.json`, `${JSON.stringify(owner)}\n`, {
        mode: 0o600,
        flag: "wx",
      });
      break;
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      let state;
      try {
        state = await lockState(lockPath, options);
      } catch (stateError) {
        if (stateError?.code === "ENOENT") continue;
        throw stateError;
      }
      if (!state.stale) return null;
      const stalePath = `${lockPath}.stale-${owner.token}-${attempt}`;
      try {
        await fs.rename(lockPath, stalePath);
      } catch (renameError) {
        if (["ENOENT", "EEXIST", "ENOTEMPTY"].includes(renameError?.code)) continue;
        throw renameError;
      }
      await fs.rm(stalePath, { recursive: true, force: true });
      continue;
    }
  }

  let installedOwner;
  try {
    installedOwner = JSON.parse(await fs.readFile(`${lockPath}/owner.json`, "utf8"));
  } catch {
    throw new Error("local_worker_lock_acquire_failed");
  }
  if (installedOwner?.token !== owner.token) return null;
  return async () => {
    try {
      const current = JSON.parse(await fs.readFile(`${lockPath}/owner.json`, "utf8"));
      if (current?.token !== owner.token) return;
      const releasedPath = `${lockPath}.released-${owner.token}`;
      await fs.rename(lockPath, releasedPath);
      await fs.rm(releasedPath, { recursive: true, force: true });
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  };
}

// ── 1.1.35 가벼운 수집 ──
// 한 번 깨어나면 키워드 하나만 잰다. 이 코드는 묻고 따르기만 한다: 시작해도 되는지 · 이 쪽을 열어도 되는지 · 다 봤는지를 서버가 답하고,
// 답이 없으면 열지 않는다. 어떤 오류든 거기서 끝내고 다시 열지 않는다.
const LIGHT_RETRY_WAITS_MS = [0, 2_000, 10_000, 30_000];
const LIGHT_REQUEST_TIMEOUT_MS = 14 * 60_000;
const LIGHT_FAILURE_CODE_PATTERN = /^light_[a-z0-9_:-]{2,70}$/u;

// 아직 서버에 알리지 못한 일을 적어 두는 쪽지. 쪽을 열기 전에 '열었는데 못 봤다'(light_page_unseen)고 먼저 적고, 읽고 나서야 '읽었다'로 바꾼다.
// 그래서 여는 그 순간 꺼지거나 디스크가 차서 고쳐 적지 못해도, 다음에 켜졌을 때 '보안 확인이었을 수 있다'고 알려 사람이 볼 때까지 멈춘다.
// 알리기 전에는 한 쪽도 열지 않는다.
export function lightNote(filePath) {
  return {
    async read() {
      let text;
      try {
        text = await fs.readFile(filePath, "utf8");
      } catch (error) {
        if (error?.code === "ENOENT") return null;
        throw new Error("local_worker_light_note_unreadable");
      }
      try {
        const value = JSON.parse(text);
        if (UUID_PATTERN.test(value?.runId) && UUID_PATTERN.test(value?.laneToken) && typeof value?.errorCode === "string") return value;
      } catch {
        // 아래에서 깨진 쪽지로 다룬다.
      }
      return { runId: crypto.randomUUID(), laneToken: crypto.randomUUID(), errorCode: "light_run_interrupted" };
    },
    async write(value) {
      try {
        await fs.mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
        const temporary = `${filePath}.${process.pid}.tmp`;
        await fs.writeFile(temporary, `${JSON.stringify(value)}\n`, { mode: 0o600 });
        await fs.rename(temporary, filePath);
      } catch {
        throw new Error("local_worker_light_note_unwritable");
      }
    },
    async clear() {
      await fs.rm(filePath, { force: true }).catch(() => {});
    },
  };
}

function lightFailureCode(error) {
  const code = String(error?.code || error?.message || "").trim().toLowerCase();
  return LIGHT_FAILURE_CODE_PATTERN.test(code) ? code : safeFailureCode(error);
}

async function runLightCollection({ env, log, action, lanePayload, workerRole, provider, ...options }) {
  const now = () => options.nowMs?.() ?? Date.now();
  const sleep = options.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const summary = { status: "completed", claimed: 0, submitted: 0, failed: 0, releaseFailed: 0, atomicSuccesses: 0 };
  if (typeof provider?.collectLight !== "function") throw new Error("local_worker_light_provider_missing");
  const note = lightNote(String(env.MI_NAVER_SHOPPING_LIGHT_NOTE_PATH || path.join(os.homedir(), ".moment-insight", "naver-shopping-light-note.json")));
  // 네 요청 모두 같은 것을 다시 보내도 한 번만 처리된다(묶음 번호 · 허락 번호 · 자료 번호로 가른다). 그래서 답이 끊기면 다시 묻는다.
  const ask = async (payload) => {
    let failure;
    for (const wait of LIGHT_RETRY_WAITS_MS) {
      if (wait) await sleep(wait);
      try {
        return await action({ ...lanePayload, ...payload });
      } catch (error) {
        failure = error;
        if (Number(error?.status) >= 400 && Number(error?.status) < 500) break;
      }
    }
    // 우리 서버까지 닿지 못한 것은 네이버 화면을 못 읽은 것과 다르다.
    if (!failure?.status && !/^local_worker_/u.test(String(failure?.code || failure?.message || ""))) throw new Error("local_worker_server_unreachable");
    throw failure;
  };
  const halted = (errorCode) => {
    if (SECURITY_FAILURE_CODES.has(errorCode.split(":", 1)[0])) summary.haltedCode = errorCode.split(":", 1)[0];
  };

  const left = await note.read();
  if (left) {
    const { runId, laneToken, errorCode } = left;
    try {
      await ask({ action: "light-fail", runId, laneToken, errorCode });
      await note.clear();
      log(`local_worker_light_note_reported:${errorCode}`);
    } catch (error) {
      summary.status = "control_plane_failed";
      log(`local_worker_light_note_unreported:${safeFailureCode(error)}`);
    }
    summary.failed = 1;
    halted(errorCode);
    return summary;
  }

  const job = await ask({ action: "light-begin", workerRole });
  if (job.status !== "claimed") {
    summary.status = "idle";
    summary.lightReason = String(job.reason || "unknown");
    return summary;
  }
  summary.claimed = 1;
  const { runId, laneToken } = lanePayload;
  try {
    const request = {
      schemaVersion: SCHEMA_VERSION,
      keyword: String(job.keyword || ""),
      limit: LOCAL_WORKER_ORGANIC_LIMIT,
      sort: "relevance",
      rankPolicy: "organic_only",
      deadlineAt: new Date(Math.min(now() + LIGHT_REQUEST_TIMEOUT_MS, Date.parse(job.leaseUntil) - 60_000)).toISOString(),
    };
    let saved = 0;
    const window = await provider.collectLight(request, {
      depth: job.depth,
      async openPage(page) {
        await note.write({ runId, laneToken, errorCode: "light_page_unseen", page });
        const answer = await ask({ action: "light-open", page, openToken: crypto.randomUUID() });
        if (answer.allowed !== true) throw new Error(`light_page_denied:${String(answer.reason || "unknown")}`);
      },
      async readPage(soFar) {
        await note.write({ runId, laneToken, errorCode: "light_run_interrupted", page: soFar.lightWindow.pages });
        const answer = await ask({ action: "light-read", window: soFar });
        if (answer.done === true) {
          saved = answer.already === true ? 1 : Number(answer.committed || 0);
          return true;
        }
        if (answer.done === false && answer.next === true) return false;
        throw new Error(String(answer.code || "local_worker_light_answer_invalid"));
      },
    });
    await note.clear();
    summary.submitted = 1;
    summary.atomicSuccesses = saved > 0 ? 1 : 0; // 모두 '한 번 더 보기'로 끝났으면 저장한 것이 없다
    summary.lightPages = window.lightWindow.pages;
  } catch (error) {
    const errorCode = lightFailureCode(error);
    summary.failed = 1;
    halted(errorCode);
    log(`local_worker_light_failed:${errorCode}`);
    const errorDetail = sanitizeCollectionErrorDetail(error?.errorDetail, { keyword: job.keyword });
    if (errorDetail) log(`local_worker_collection_error_detail:${errorDetail}`);
    const evidence = boundedFailureEvidence(error?.evidence);
    try {
      // 먼저 적고 알린다. 알리지 못하면 쪽지가 남아 다음에 켜졌을 때 이것부터 알린다.
      await note.write({ runId, laneToken, errorCode }).catch((noteError) => log(safeFailureCode(noteError)));
      await ask({
        action: "light-fail",
        errorCode,
        keyword: job.keyword,
        ...(evidence ? { evidence } : {}),
        ...(errorDetail ? { errorDetail } : {}),
      });
      await note.clear();
    } catch (reportError) {
      summary.status = "control_plane_failed";
      log(`local_worker_light_unreported:${safeFailureCode(reportError)}`);
    }
  }
  return summary;
}

export async function runLocalShoppingWorker(options = {}) {
  const env = options.env || process.env;
  const log = options.log || (() => {});
  if (!enabled(env)) {
    log("N shopping local worker disabled");
    return {
      status: "disabled",
      claimed: 0,
      submitted: 0,
      failed: 0,
      releaseFailed: 0,
      atomicSuccesses: 0,
    };
  }
  const runTrigger = runTriggerInput(options, env);
  const runtimeIdentity = await runtimeIdentityInput(options, env);
  const runId = String(options.runId || crypto.randomUUID()).trim().toLowerCase();
  if (!UUID_PATTERN.test(runId)) throw new Error("local_worker_run_id_invalid");
  const secret = String(env.MI_NAVER_SHOPPING_LOCAL_WORKER_SECRET || "").trim();
  if (secret.length < 32) throw new Error("local_worker_secret_missing_or_weak");
  const userDataDir = String(
    env.NAVER_SHOPPING_PROVIDER_USER_DATA_DIR || defaultNaverShoppingProfileDir(),
  ).trim();
  if (!options.provider) {
    // Validate the dedicated authenticated profile before the first signed
    // claim so a missing/expired local setup never strands a live DB lease.
    validateNaverShoppingProfileDir(userDataDir);
  }
  const endpoint = workerEndpoint(env);
  const workerIdentity = workerCoordinationIdentity(env);
  const laneToken = String(options.laneToken || crypto.randomUUID()).trim().toLowerCase();
  const lanePayload = {
    workerId: workerIdentity.workerId,
    laneToken,
    runId,
    runTrigger,
    runtimeVersion: runtimeIdentity.version,
    runtimeFingerprint: runtimeIdentity.fingerprint,
  };
  const maxJobs = options.requireWakeSignal === true
    ? 1
    : boundedInteger(env.MI_NAVER_SHOPPING_LOCAL_WORKER_MAX_JOBS, 100, 1, 500);
  const lockPath = String(env.MI_NAVER_SHOPPING_LOCAL_WORKER_LOCK_PATH || `${os.tmpdir()}/moment-insight-n-shopping-worker.lock`);
  const releaseLock = options.skipLock ? async () => {} : await acquireWorkerLock(lockPath, {
    staleMs: boundedInteger(
      env.MI_NAVER_SHOPPING_LOCAL_WORKER_LOCK_STALE_MS,
      DEFAULT_LOCK_STALE_MS,
      MIN_LOCK_STALE_MS,
      24 * 60 * 60_000,
    ),
  });
  if (!releaseLock) {
    return {
      status: "already_running",
      claimed: 0,
      submitted: 0,
      failed: 0,
      releaseFailed: 0,
      atomicSuccesses: 0,
    };
  }

  const action = (payload) => signedWorkerAction(endpoint, secret, payload, {
    fetchImpl: options.fetchImpl,
    nowMs: options.nowMs,
    randomUUID: options.randomUUID,
    timeoutMs: ["submit", "light-read"].includes(payload?.action)
      ? boundedInteger(
        env.MI_NAVER_SHOPPING_LOCAL_WORKER_SUBMIT_TIMEOUT_MS,
        DEFAULT_SUBMIT_TIMEOUT_MS,
        30_000,
        240_000,
      )
      : boundedInteger(
        env.MI_NAVER_SHOPPING_LOCAL_WORKER_API_TIMEOUT_MS,
        DEFAULT_REQUEST_TIMEOUT_MS,
        5_000,
        120_000,
      ),
  });
  // 1.1.35: 순위 기기(native host)는 늘 가벼운 수집으로 부른다. 아래 예전 300위 방식은 서버가 일을 내주지 않고, 시험과 되돌리기를 위해서만 남아 있다.
  if (options.collectionMode === "light") {
    try {
      return await runLightCollection({ ...options, env, log, action, lanePayload, workerRole: workerIdentity.workerRole });
    } finally {
      await options.provider?.close?.().catch(() => {});
      await releaseLock();
    }
  }
  let progressJob = null;
  const reportProgress = (stage, page, job = progressJob) => action({
    action: "progress",
    ...lanePayload,
    stage,
    page,
    ...jobProgressIdentity(job),
  });
  options.registerProgressSink?.(async (input = {}) => {
    if (!progressJob) throw new Error("local_worker_progress_job_missing");
    const page = Number(input.page || 0);
    if (input.stage !== "collect" || !Number.isSafeInteger(page) || page < 1 || page > 8) {
      throw new Error("local_worker_progress_invalid");
    }
    await reportProgress("collecting", page);
  });
  const provider = options.provider || createPlaywrightProvider({
    env: {
      ...env,
      NAVER_SHOPPING_PROVIDER_MODE: "playwright",
      NAVER_SHOPPING_PROVIDER_CHANNEL: "chromium",
      // The new msearch frontend is a local-worker-only, visible browser path.
      // A remote/headless collector must stay fail-closed instead of attempting
      // to imitate a user session or bypass Naver's access controls.
      NAVER_SHOPPING_PROVIDER_SEARCH_HOST: env.NAVER_SHOPPING_PROVIDER_SEARCH_HOST
        || "msearch.shopping.naver.com",
      NAVER_SHOPPING_PROVIDER_HEADLESS: env.NAVER_SHOPPING_PROVIDER_HEADLESS || "false",
      NAVER_SHOPPING_PROVIDER_TIMEOUT_MS: env.NAVER_SHOPPING_PROVIDER_TIMEOUT_MS || "225000",
      NAVER_SHOPPING_PROVIDER_USER_DATA_DIR: userDataDir,
    },
    autoVerify: false,
  });
  const summary = {
    status: "completed",
    claimed: 0,
    submitted: 0,
    failed: 0,
    releaseFailed: 0,
    atomicSuccesses: 0,
  };
  let laneClaimed = false;
  let effectiveMaxJobs = maxJobs;
  let probeTrackerId = null;
  let autoRecovery = false;

  try {
    const lane = await action({
      action: "claim-lane",
      ...lanePayload,
      workerRole: workerIdentity.workerRole,
    });
    if (lane.granted !== true) {
      summary.status = workerIdentity.workerRole === "standby" ? "standby" : "idle";
      summary.collectorLaneReason = String(lane.reason || "unavailable");
      if (options.requireWakeSignal === true) summary.remoteWake = false;
      return summary;
    }
    laneClaimed = true;
    autoRecovery = lane.autoRecovery === true;
    const halfOpenProbe = halfOpenAutoRecoveryProbe(lane, workerIdentity.workerRole);
    probeTrackerId = String(lane.probeTrackerId || "").trim().toLowerCase() || null;
    if (probeTrackerId && !UUID_PATTERN.test(probeTrackerId)) {
      throw new Error("local_worker_probe_tracker_invalid");
    }
    if (probeTrackerId || autoRecovery) effectiveMaxJobs = 1;
    if ([6, 10].includes(Number(lane.cadenceMinutes))) {
      summary.cadenceMinutes = Number(lane.cadenceMinutes);
    }
    if (options.requireWakeSignal === true) {
      // A pending wake is still consumed exactly as before, so a probe never
      // leaves a wake behind for the next poll.
      const wake = await action({ action: "claim-wake", ...lanePayload });
      summary.remoteWake = wake.wake === true;
      if (wake.wake !== true && !halfOpenProbe) {
        summary.status = "idle";
        return summary;
      }
      if (wake.wake !== true) {
        summary.autoRecoveryProbe = true;
        log("local_worker_auto_recovery_probe");
      }
    }
    if (options.queueAllTrackers === true || summary.remoteWake === true || autoRecovery) {
      const queued = await action({ action: "queue-all-active-trackers", ...lanePayload });
      summary.queuedTotal = boundedResponseCount(queued.total, 100_000);
      summary.queued = boundedResponseCount(queued.queued, 100_000);
      summary.alreadyQueued = boundedResponseCount(queued.alreadyQueued, 100_000);
      summary.alreadyProcessing = boundedResponseCount(queued.alreadyProcessing, 100_000);
    }
    for (let index = 0; index < effectiveMaxJobs; index += 1) {
      // The v2 DB scheduler is the sole ordering and fairness authority. The
      // preference hint remains telemetry only; active cycles always go first.
      const trackerReserved = effectiveMaxJobs > 1
        && (index === effectiveMaxJobs - 1 || index % 3 === 2);
      const claim = await action({
        action: "claim",
        schedulerVersion: "v2",
        preferLookup: !trackerReserved,
        probeTrackerId,
        autoRecovery,
        ...lanePayload,
      });
      if (!claim.job) break;
      const job = validateLocalWorkerJob(claim.job, {
        requireActiveLease: true,
        nowMs: options.nowMs?.() ?? Date.now(),
      });
      summary.claimed += job.claims.length;
      progressJob = job;
      const collectionStartedAt = options.nowMs?.() ?? Date.now();
      let resultAccounted = false;
      let controlFailureAttempted = false;
      let submitCollectionId = "";
      let finiteWindow = false;
      try {
        await reportProgress("navigating", 0, job);
        // claim-lane synchronously registers this exact runtime identity before
        // the first job claim. The server releases the lane and rejects the
        // action when the finalized fingerprint is not the expected runtime,
        // so reaching collection preserves that registration-before-claim gate.
        const allowStableFinite = stableFinitePrecollectionAllowed(job, {
          runTrigger,
          workerId: workerIdentity.workerId,
          runtimeVersion: runtimeIdentity.version,
          runtimeFingerprint: runtimeIdentity.fingerprint,
        });
        const request = localWorkerRankRequest(
          job,
          options.nowMs?.() ?? Date.now(),
          boundedInteger(
            env.NAVER_SHOPPING_PROVIDER_TIMEOUT_MS,
            14 * 60_000,
            30_000,
            14 * 60_000,
          ),
        );
        const rawWindow = await provider.collect(request, {
          allowStableFinite,
        });
        const strictWindow = validateStrictLocalWorkerWindow(rawWindow, {
          keyword: job.keyword,
          nowMs: options.nowMs?.() ?? Date.now(),
          allowStableFinite,
        });
        finiteWindow = strictWindow.finiteWindowProof?.version === "stable-finite-window-v1";
        await reportProgress("submitting", 8, job);
        submitCollectionId = strictWindow.collectionId;
        const submitted = await action({
          action: "submit",
          ...lanePayload,
          job,
          window: strictWindow,
        });
        const explicitOutcome = submitClaimOutcome(submitted, job, { requireComplete: true });
        if (Array.isArray(submitted.claimResults) && !explicitOutcome) {
          throw new Error("local_worker_submit_incomplete");
        }
        const committedCount = explicitOutcome?.committedCount ?? Number(submitted.committedCount || 0);
        const alreadyCommittedCount = explicitOutcome?.alreadyCommittedCount
          ?? Number(submitted.alreadyCommittedCount || 0);
        const leaseLostCount = explicitOutcome?.leaseLostCount ?? Number(submitted.leaseLostCount || 0);
        const collectionConflictCount = explicitOutcome?.collectionConflictCount
          ?? Number(submitted.collectionConflictCount || 0);
        const processedCount = explicitOutcome?.processedCount ?? Number(submitted.processedCount || 0);
        const finiteCommittedCount = Number(submitted.finiteCommittedCount || 0);
        if (
          !Number.isSafeInteger(committedCount)
          || !Number.isSafeInteger(alreadyCommittedCount)
          || !Number.isSafeInteger(leaseLostCount)
          || !Number.isSafeInteger(collectionConflictCount)
          || !Number.isSafeInteger(processedCount)
          || committedCount < 0
          || alreadyCommittedCount < 0
          || leaseLostCount < 0
          || collectionConflictCount < 0
          || processedCount < 0
          || !Number.isSafeInteger(finiteCommittedCount)
          || finiteCommittedCount < 0
          || processedCount !== job.claims.length
          || committedCount + alreadyCommittedCount + leaseLostCount + collectionConflictCount !== job.claims.length
          || (finiteWindow
            ? finiteCommittedCount !== committedCount + alreadyCommittedCount
            : finiteCommittedCount !== 0)
        ) {
          throw new Error("local_worker_submit_incomplete");
        }
        summary.submitted += committedCount + alreadyCommittedCount;
        summary.failed += leaseLostCount + collectionConflictCount;
        resultAccounted = true;
        if (leaseLostCount + collectionConflictCount > 0) {
          restoreBaselineCadence(summary);
          const failureCode = leaseLostCount > 0
            ? "local_worker_lease_lost"
            : "local_worker_collection_conflict";
          controlFailureAttempted = true;
          const scope = failureScope(job, failureCode);
          const failure = await action({
            action: "record-failure",
            ...lanePayload,
            job,
            errorCode: failureCode,
            scope,
          });
          if (failure.laneReleased === true) laneClaimed = false;
          if (String(failure.circuitState || "").toLowerCase() === "open") {
            log(`local_worker_run_halted:${failureCode}`);
          } else if (scope === "lookup") {
            log(`local_worker_lookup_failure_stopped:${failureCode}`);
          } else {
            log(`local_worker_system_failure_stopped:${failureCode}`);
          }
          break;
        } else if (finiteWindow) {
          summary.finiteWindowCommits = Number(summary.finiteWindowCommits || 0)
            + finiteCommittedCount;
        } else if (job.kind !== "lookup") {
          const success = await action({
            action: "record-success",
            ...lanePayload,
            job,
            collectionId: strictWindow.collectionId,
            checkedCount: strictWindow.checkedCount,
            excludedAdCount: strictWindow.excludedAdCount,
            durationMs: Math.max(0, Math.trunc((options.nowMs?.() ?? Date.now()) - collectionStartedAt)),
            source: strictWindow.source,
          });
          summary.atomicSuccesses += 1;
          if (success.candidateEligible === true || success.cadenceEligible === true) {
            summary.cadenceEligible = true;
          }
        }
      } catch (error) {
        const failureCode = safeFailureCode(error);
        const failureEvidence = boundedFailureEvidence(error?.evidence);
        const evidencePayload = failureEvidence ? { evidence: failureEvidence } : {};
        // 1.1.33: the sanitized original Chrome text. It rides with the
        // collection failure report only, never with fail (the tracker's
        // last_error) and never inside the failure code.
        const collectionErrorDetail = sanitizeCollectionErrorDetail(error?.errorDetail, {
          keyword: job.keyword,
        });
        const errorDetailPayload = collectionErrorDetail ? { errorDetail: collectionErrorDetail } : {};
        if (collectionErrorDetail) log(`local_worker_collection_error_detail:${collectionErrorDetail}`);
        if (resultAccounted) {
          restoreBaselineCadence(summary);
          summary.status = "control_plane_failed";
          summary.controlPlaneFailed = Number(summary.controlPlaneFailed || 0) + 1;
          log(`local_worker_post_commit_control_failed:${failureCode}`);
          if (!controlFailureAttempted && laneClaimed) {
            try {
              const failureReport = await action({
                action: "record-failure",
            ...evidencePayload,
                ...lanePayload,
                job,
                errorCode: "local_worker_post_commit_control_failed",
                scope: failureScope(job, "local_worker_post_commit_control_failed"),
              });
              if (failureReport.laneReleased === true) laneClaimed = false;
            } catch (coordinationError) {
              log(`local_worker_failure_record_failed:${safeFailureCode(coordinationError)}`);
            }
          }
          break;
        }
        let partial = error?.result?.partial;
        let partialPresent = Boolean(partial)
          && typeof partial === "object"
          && !Array.isArray(partial);
        let explicitOutcome = partialPresent
          ? submitClaimOutcome(partial, job, { allowUncommitted: false })
          : null;
        const partialProcessedCount = Number(partial?.processedCount || 0);
        const transportAmbiguous = Boolean(submitCollectionId)
          && failureCode !== "local_worker_submit_body_too_large"
          && !partialPresent
          && (
            !error?.result
            || String(error?.code || error?.message || "") === "local_worker_api_invalid_json"
            || Number(error?.status || 0) >= 500
          );
        const partialIdentityAmbiguous = partialPresent
          && Number.isSafeInteger(partialProcessedCount)
          && partialProcessedCount > 0
          && partialProcessedCount < job.claims.length
          && !explicitOutcome;
        if (transportAmbiguous || partialIdentityAmbiguous) {
          try {
            partial = await action({
              action: "reconcile-submit",
              ...lanePayload,
              job,
              collectionId: submitCollectionId,
            });
            partialPresent = true;
            explicitOutcome = submitClaimOutcome(partial, job, {
              allowUncommitted: true,
              requireComplete: true,
            });
            if (!explicitOutcome) throw new Error("local_worker_submit_reconcile_invalid");
          } catch (reconcileError) {
            restoreBaselineCadence(summary);
            summary.status = "control_plane_failed";
            summary.controlPlaneFailed = Number(summary.controlPlaneFailed || 0) + 1;
            log(`local_worker_submit_outcome_unknown:${safeFailureCode(reconcileError)}`);
            try {
              const failureReport = await action({
                action: "record-failure",
            ...evidencePayload,
                ...lanePayload,
                job,
                errorCode: "local_worker_submit_outcome_unknown",
                scope: failureScope(job, "local_worker_submit_outcome_unknown"),
              });
              if (failureReport.laneReleased === true) laneClaimed = false;
            } catch (coordinationError) {
              log(`local_worker_failure_record_failed:${safeFailureCode(coordinationError)}`);
            }
            break;
          }
        }
        const effectiveFailureCode = submitPartialCauseCode(partial, failureCode);
        const partialCounts = partialPresent
          ? [
            Number(partial.committedCount),
            Number(partial.alreadyCommittedCount),
            Number(partial.leaseLostCount),
            Number(partial.collectionConflictCount),
            Number(partial.processedCount),
          ]
          : [0, 0, 0, 0, 0];
        const legacyPartialTrusted = !explicitOutcome && partialCounts.every((value) => (
          Number.isSafeInteger(value) && value >= 0 && value <= job.claims.length
        )) && partialCounts.slice(0, 4).reduce((sum, value) => sum + value, 0) === partialCounts[4]
          && (partialCounts[4] === 0 || partialCounts[4] === job.claims.length);
        const committedCount = explicitOutcome?.committedCount
          ?? (legacyPartialTrusted ? partialCounts[0] : 0);
        const alreadyCommittedCount = explicitOutcome?.alreadyCommittedCount
          ?? (legacyPartialTrusted ? partialCounts[1] : 0);
        const processedCount = explicitOutcome?.processedCount
          ?? (legacyPartialTrusted ? partialCounts[4] : 0);
        const partialSubmitted = committedCount + alreadyCommittedCount;
        const remainingClaims = explicitOutcome
          ? [...explicitOutcome.uncommittedClaims, ...explicitOutcome.unreportedClaims]
          : (processedCount === 0 ? job.claims : []);
        if (partialPresent && !explicitOutcome && !legacyPartialTrusted) {
          log("local_worker_submit_partial_invalid");
        }
        summary.submitted += partialSubmitted;
        summary.failed += job.claims.length - partialSubmitted;
        const reconciledFiniteCommittedCount = Number(partial?.finiteCommittedCount || 0);
        if (partialSubmitted === job.claims.length
          && finiteWindow
          && explicitOutcome
          && Number.isSafeInteger(reconciledFiniteCommittedCount)
          && reconciledFiniteCommittedCount === partialSubmitted
          && explicitOutcome.uncommittedClaims.length === 0
          && explicitOutcome.unreportedClaims.length === 0) {
          summary.finiteWindowCommits = Number(summary.finiteWindowCommits || 0)
            + partialSubmitted;
          continue;
        }
        if (partialSubmitted === job.claims.length) {
          restoreBaselineCadence(summary);
          summary.status = "control_plane_failed";
          summary.controlPlaneFailed = Number(summary.controlPlaneFailed || 0) + 1;
          log(`local_worker_post_commit_control_failed:${effectiveFailureCode}`);
          try {
            const failureReport = await action({
              action: "record-failure",
            ...evidencePayload,
              ...lanePayload,
              job,
              errorCode: "local_worker_post_commit_control_failed",
              scope: failureScope(job, "local_worker_post_commit_control_failed"),
            });
            if (failureReport.laneReleased === true) laneClaimed = false;
          } catch (coordinationError) {
            log(`local_worker_failure_record_failed:${safeFailureCode(coordinationError)}`);
          }
          break;
        }
        const scope = failureScope(job, effectiveFailureCode);
        const cadenceNeutralTrackerFailure = isCadenceNeutralTrackerFailure(
          job,
          scope,
          effectiveFailureCode,
        ) && partialSubmitted === 0
          && remainingClaims.length === job.claims.length;
        const releaseFailedBefore = summary.releaseFailed;
        if (remainingClaims.length > 0) {
          try {
            const released = await action({
              action: "fail",
              ...lanePayload,
              job: { ...job, claims: remainingClaims },
              errorCode: effectiveFailureCode,
            });
            const releasedCount = Number(released.releasedCount || 0);
            if (!Number.isSafeInteger(releasedCount) || releasedCount !== remainingClaims.length) {
              summary.releaseFailed += remainingClaims.length;
              log("local_worker_failure_release_invalid");
            }
          } catch (releaseError) {
            summary.releaseFailed += remainingClaims.length;
            log(`local_worker_failure_release_failed:${safeFailureCode(releaseError)}`);
          }
        }
        let failureReport = null;
        let cadenceProofPreservedClaims = 0;
        try {
          const failureJobs = scope === "tracker"
            ? remainingClaims.map((claim) => ({ ...job, claims: [claim] }))
            : [job];
          for (const failureJob of failureJobs) {
            // eslint-disable-next-line no-await-in-loop
            failureReport = await action({
              action: "record-failure",
            ...evidencePayload,
            ...errorDetailPayload,
              ...lanePayload,
              job: failureJob,
              errorCode: effectiveFailureCode,
              scope,
            });
            if (cadenceNeutralTrackerFailure
              && failureReport.cadenceProofPreserved === true) {
              cadenceProofPreservedClaims += failureJob.claims.length;
            }
            if (failureReport.laneReleased === true) laneClaimed = false;
          }
        } catch (coordinationError) {
          log(`local_worker_failure_record_failed:${safeFailureCode(coordinationError)}`);
        }
        const trackerCadencePreserved = cadenceNeutralTrackerFailure
          && summary.releaseFailed === releaseFailedBefore
          && cadenceProofPreservedClaims === job.claims.length;
        if (trackerCadencePreserved) {
          if (isStrictTrackerPartialWindowFailure(scope, effectiveFailureCode)) {
            summary.trackerPartialWindowFailures = Number(
              summary.trackerPartialWindowFailures || 0,
            ) + job.claims.length;
          } else {
            summary.trackerFiniteWindowFailures = Number(
              summary.trackerFiniteWindowFailures || 0,
            ) + job.claims.length;
          }
        } else {
          restoreBaselineCadence(summary);
        }
        if (scope === "security") {
          try {
            const blocked = await action({
              action: "block-lane",
              ...lanePayload,
              errorCode: effectiveFailureCode,
            });
            if (blocked.blocked === true) laneClaimed = false;
          } catch (coordinationError) {
            log(`local_worker_global_cooldown_failed:${safeFailureCode(coordinationError)}`);
          }
        }
        if (scope !== "tracker"
          || RUN_HALT_FAILURE_CODES.has(effectiveFailureCode)
          || String(failureReport?.circuitState || "").toLowerCase() === "open") {
          if (RUN_HALT_FAILURE_CODES.has(effectiveFailureCode)
            || String(failureReport?.circuitState || "").toLowerCase() === "open") {
            summary.haltedCode = effectiveFailureCode;
            log(`local_worker_run_halted:${effectiveFailureCode}`);
          } else if (scope === "lookup") {
            log(`local_worker_lookup_failure_stopped:${effectiveFailureCode}`);
          } else {
            log(`local_worker_system_failure_stopped:${effectiveFailureCode}`);
          }
          break;
        }
      } finally {
        progressJob = null;
      }
    }
    return summary;
  } finally {
    if (laneClaimed) {
      try {
        const released = await action({ action: "release-lane", ...lanePayload });
        if (released.released !== true) {
          summary.releaseFailed += 1;
          log("local_worker_lane_release_invalid");
        }
      } catch (error) {
        summary.releaseFailed += 1;
        log(`local_worker_lane_release_failed:${safeFailureCode(error)}`);
      }
    }
    await provider.close?.().catch(() => {});
    await releaseLock();
  }
}

const directlyExecuted = process.argv[1]
  && import.meta.url === pathToFileURL(process.argv[1]).href;
if (directlyExecuted) {
  runLocalShoppingWorker({ log: console.log })
    .then((summary) => {
      console.log(JSON.stringify(summary));
      if (summary.failed > 0) process.exitCode = 1;
    })
    .catch((error) => {
      console.error(error?.message || "local_worker_failed");
      process.exitCode = 1;
    });
}
