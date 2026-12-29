import crypto from "node:crypto";
import fs from "node:fs/promises";

import { runLocalShoppingWorker } from "./naver-shopping-local-worker.mjs";
import {
  COLLECTION_PROTOCOL,
  assertNativeExchangeRequestId,
  createChromeNativeProvider,
  createNativePageStreamCollector,
  resolveNativeExchangeWait,
  validateCollectionProtocolAck,
} from "./naver-shopping-native-host-core.mjs";
import { sanitizeCollectionErrorDetail } from "../src/server/naver-shopping/local-worker-contract.mjs";

const MAX_MESSAGE_BYTES = 24 * 1024 * 1024;
// One exact 300-rank collection can spend up to 45 seconds before page 1,
// then 45-75 seconds between each of the remaining seven pages. Keep the
// native exchange below the 35-minute server lease but above that bounded
// visible-browser schedule.
const RESPONSE_TIMEOUT_MS = 14 * 60_000;
// 1.1.35: every trigger claims at most one due keyword (light collection). The
// catch-up alarm no longer makes the whole site due; the server decides what is
// due today, how deep to look and when the daily page budget is spent.
const WHOLE_SITE_QUEUE_TRIGGERS = new Set(["manual", "rank-catch-up"]);
const CHROME_RUN_TRIGGERS = new Set([
  "manual",
  "rank-catch-up",
  "rank-0900",
  "rank-1500",
  "rank-remote",
]);
let inputBuffer = Buffer.alloc(0);
const messageQueue = [];
const messageWaiters = [];
let inputFailure = null;

const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const VERSION_PATTERN = /^\d+\.\d+\.\d+$/u;

async function sha256File(url) {
  return crypto.createHash("sha256").update(await fs.readFile(url)).digest("hex");
}

async function runtimeIdentity(start) {
  const version = String(start?.runtimeVersion || "").trim();
  const serviceWorkerSha256 = String(start?.serviceWorkerSha256 || "").trim().toLowerCase();
  if (!VERSION_PATTERN.test(version) || !SHA256_PATTERN.test(serviceWorkerSha256)) {
    throw new Error("native_host_runtime_identity_invalid");
  }
  let nativeHostSha256;
  let nativeHostCoreSha256;
  let localWorkerSha256;
  let localWorkerAuthSha256;
  let contractSha256;
  let shoppingRankHandlerSha256;
  let securitySha256;
  let sourceStatusSha256;
  let providerRuntimeSha256;
  let mobileTopFallbackSha256;
  let collectorProviderSha256;
  let collectorContractSha256;
  try {
    nativeHostSha256 = await sha256File(new URL(import.meta.url));
    nativeHostCoreSha256 = await sha256File(new URL("./naver-shopping-native-host-core.mjs", import.meta.url));
    localWorkerSha256 = await sha256File(new URL("./naver-shopping-local-worker.mjs", import.meta.url));
    localWorkerAuthSha256 = await sha256File(new URL("../src/server/local-worker-auth.mjs", import.meta.url));
    contractSha256 = await sha256File(new URL("../src/server/naver-shopping/local-worker-contract.mjs", import.meta.url));
    shoppingRankHandlerSha256 = await sha256File(new URL("../src/server/handlers/naver-shopping-rank.mjs", import.meta.url));
    securitySha256 = await sha256File(new URL("../src/server/security.mjs", import.meta.url));
    sourceStatusSha256 = await sha256File(new URL("../src/server/naver-shopping/source-status.mjs", import.meta.url));
    providerRuntimeSha256 = await sha256File(new URL("../src/server/naver-shopping/provider-runtime.mjs", import.meta.url));
    mobileTopFallbackSha256 = await sha256File(new URL("../src/server/naver-shopping/mobile-top-fallback.mjs", import.meta.url));
    collectorProviderSha256 = await sha256File(new URL("../tools/naver-shopping-rank-collector/src/provider.mjs", import.meta.url));
    collectorContractSha256 = await sha256File(new URL("../tools/naver-shopping-rank-collector/src/contract.mjs", import.meta.url));
  } catch {
    throw new Error("native_host_runtime_identity_unavailable");
  }
  const fingerprint = crypto.createHash("sha256").update([
    version,
    serviceWorkerSha256,
    nativeHostSha256,
    nativeHostCoreSha256,
    localWorkerSha256,
    localWorkerAuthSha256,
    contractSha256,
    shoppingRankHandlerSha256,
    securitySha256,
    sourceStatusSha256,
    providerRuntimeSha256,
    mobileTopFallbackSha256,
    collectorProviderSha256,
    collectorContractSha256,
  ].join("\n"), "utf8").digest("hex");
  return {
    version,
    fingerprint,
    serviceWorkerSha256,
    nativeHostSha256,
    nativeHostCoreSha256,
    localWorkerSha256,
    localWorkerAuthSha256,
    contractSha256,
    shoppingRankHandlerSha256,
    securitySha256,
    sourceStatusSha256,
    providerRuntimeSha256,
    mobileTopFallbackSha256,
    collectorProviderSha256,
    collectorContractSha256,
  };
}

// 1.1.34 (2026-09-29, Mac standby Profile 5): runtimeVersion is
// chrome.runtime.getManifest().version and serviceWorkerSha256 hashes the
// service-worker.js read from disk, so both describe files. Chrome ran a
// registered 1.1.32 worker under 1.1.33 files for ten days and this host
// accepted it. serviceWorkerBuild is the literal compiled into the running
// worker. Missing (1.1.33 and older) or different from this run's runtime
// version is refused fail-closed before "ready", so before any lane claim or
// server call: no lease, no job event, no failure streak. The host's own copy
// must still match that version (the local worker checks it before its claim).
// Not a fingerprint input: the worker file hash already covers the literal.
function staleServiceWorkerBuild(start, version) {
  const reported = typeof start?.serviceWorkerBuild === "string" ? start.serviceWorkerBuild.trim() : "";
  if (VERSION_PATTERN.test(reported) && reported === version) return null;
  return VERSION_PATTERN.test(reported) ? reported : "none";
}

function safeCode(error) {
  const value = typeof error === "string" ? error : error?.code || error?.message;
  return String(value || "native_host_failed")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_:-]+/gu, "_")
    .slice(0, 80) || "native_host_failed";
}

function runTrigger(start) {
  const trigger = String(start?.trigger || "").trim().toLowerCase();
  if (!CHROME_RUN_TRIGGERS.has(trigger)) {
    throw new Error("native_host_trigger_invalid");
  }
  return trigger;
}

function encodeMessage(payload) {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  if (body.length > 1024 * 1024) throw new Error("native_host_output_too_large");
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length, 0);
  return Buffer.concat([header, body]);
}

function writeMessage(payload) {
  process.stdout.write(encodeMessage(payload));
}

async function writeTerminalMessage(payload) {
  await new Promise((resolve, reject) => {
    process.stdout.write(encodeMessage(payload), (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
  // Chrome has the terminal frame. Close this process's inherited input handle
  // so the Windows parent cannot remain in WaitForExit with the mutex held.
  process.stdin.removeAllListeners();
  process.stdin.destroy();
  process.stdin.unref?.();
}

function deliverMessage(message) {
  const waiter = messageWaiters.shift();
  if (waiter) waiter.resolve(message);
  else messageQueue.push(message);
}

function consumeInput() {
  while (inputBuffer.length >= 4) {
    const length = inputBuffer.readUInt32LE(0);
    if (length < 2 || length > MAX_MESSAGE_BYTES) throw new Error("native_host_input_too_large");
    if (inputBuffer.length < length + 4) return;
    const body = inputBuffer.subarray(4, length + 4);
    inputBuffer = inputBuffer.subarray(length + 4);
    let message;
    try {
      message = JSON.parse(body.toString("utf8"));
    } catch {
      throw new Error("native_host_input_invalid_json");
    }
    deliverMessage(message);
  }
}

process.stdin.on("data", (chunk) => {
  if (inputFailure) return;
  try {
    inputBuffer = Buffer.concat([inputBuffer, chunk]);
    consumeInput();
  } catch (error) {
    failInput(error);
  }
});

function failInput(error) {
  if (inputFailure) return;
  inputFailure = error;
  while (messageWaiters.length) messageWaiters.shift().reject(error);
}

process.stdin.on("end", () => failInput(new Error("native_host_input_closed")));
process.stdin.on("error", () => failInput(new Error("native_host_input_failed")));

function nextMessage(
  timeoutMs = RESPONSE_TIMEOUT_MS,
  timeoutCode = "native_host_response_timeout",
) {
  if (messageQueue.length) return Promise.resolve(messageQueue.shift());
  if (inputFailure) return Promise.reject(inputFailure);
  return new Promise((resolve, reject) => {
    const waiter = { resolve, reject };
    const timeout = setTimeout(() => {
      const index = messageWaiters.indexOf(waiter);
      if (index >= 0) messageWaiters.splice(index, 1);
      reject(new Error(timeoutCode));
    }, timeoutMs);
    waiter.resolve = (value) => {
      clearTimeout(timeout);
      resolve(value);
    };
    waiter.reject = (error) => {
      clearTimeout(timeout);
      reject(error);
    };
    messageWaiters.push(waiter);
  });
}

async function main() {
  const start = await nextMessage(60_000);
  if (start?.action !== "run") throw new Error("native_host_start_invalid");
  const trigger = runTrigger(start);
  const identity = await runtimeIdentity(start);
  const staleBuild = staleServiceWorkerBuild(start, identity.version);
  if (staleBuild) {
    process.stderr.write(`native_host_service_worker_stale build=${staleBuild} expected=${identity.version}\n`);
    await writeTerminalMessage({ type: "service_worker_stale" });
    process.exitCode = 1;
    return;
  }
  writeMessage({ type: "ready", collectionProtocol: COLLECTION_PROTOCOL });
  const readyAck = await nextMessage(30_000);
  validateCollectionProtocolAck(readyAck);
  let progressSink = null;
  const provider = createChromeNativeProvider({
    async exchange(message) {
      const requestId = crypto.randomUUID();
      const pageCollector = createNativePageStreamCollector({
        pageStart: message.pageStart,
        pageEnd: message.pageEnd,
        allowFullCompatibility: message.allowFullCompatibility === true,
      });
      writeMessage({ ...message, requestId });
      for (;;) {
        const wait = resolveNativeExchangeWait(message.request?.deadlineAt, {
          maximumMs: RESPONSE_TIMEOUT_MS,
        });
        const response = await nextMessage(wait.timeoutMs, wait.timeoutCode);
        assertNativeExchangeRequestId(response, requestId);
        if (response?.type === "collection_error") {
          const code = safeCode(response?.code || "native_host_collection_failed");
          const error = new Error(code);
          error.code = code;
          // 1.1.33: the extension's sanitized Chrome text rides beside the code
          // (never inside it), sanitized again here with this request's keyword.
          const errorDetail = sanitizeCollectionErrorDetail(response?.errorDetail, {
            keyword: message.request?.keyword,
          });
          if (errorDetail) error.errorDetail = errorDetail;
          throw error;
        }
        if (response?.type === "collection_page") {
          const page = pageCollector.append(response.page);
          await progressSink?.({ stage: "collect", page: page.pageIndex });
          continue;
        }
        if (response?.type === "collection_complete") {
          return {
            type: "collection",
            pages: pageCollector.complete(),
            captureId: requestId,
          };
        }
        return response;
      }
    },
  });
  const summary = await runLocalShoppingWorker({
    provider,
    collectionMode: "light",
    runtimeIdentity: identity,
    registerProgressSink(sink) {
      progressSink = typeof sink === "function" ? sink : null;
    },
    runTrigger: trigger,
    queueAllTrackers: WHOLE_SITE_QUEUE_TRIGGERS.has(trigger),
    requireWakeSignal: trigger === "rank-remote",
    log(event) {
      process.stderr.write(`${safeCode(event)}\n`);
    },
  });
  await writeTerminalMessage({ type: "summary", summary });
}

main().catch(async (error) => {
  try {
    await writeTerminalMessage({ type: "error", code: safeCode(error) });
  } catch {
    // Chrome may already have closed the pipe; keep the typed non-zero exit.
  }
  process.exitCode = 1;
});
