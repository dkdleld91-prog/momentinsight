import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import {
  LOCAL_WORKER_MAX_CLOCK_SKEW_SECONDS,
  signLocalWorkerRequest,
} from "../local-worker-auth.mjs";
import { validateLocalWorkerJob } from "../naver-shopping/local-worker-contract.mjs";
import { handleLocalWorkerRequest } from "./naver-shopping-local-worker.mjs";
import {
  STABLE_FINITE_WINDOW_PROOF_VERSION,
  stableFiniteWindowDigest,
  stableCollisionDigest,
  stableWindowDigest,
} from "../../../tools/naver-shopping-rank-collector/src/contract.mjs";

// 이 파일은 예전 300위 방식의 규칙을 지킨다(되돌리기용). 운영에서는 서버가 이 방식으로 일을 내주지 않는다(LOCAL_WORKER_LIGHT_ONLY).
process.env.MI_NAVER_SHOPPING_HEAVY_COLLECTION = "true";

const SECRET = "test-local-worker-secret-that-is-longer-than-32-bytes";
const ENDPOINT = "https://insight.momentlabs.co.kr/api/naver-shopping-local-worker";
const TRACKER_ID = "123e4567-e89b-42d3-a456-426614174000";
const SECOND_TRACKER_ID = "123e4567-e89b-42d3-a456-426614174001";
const WORKER_ID = "test-primary-worker";
const LANE_TOKEN = "223e4567-e89b-42d3-a456-426614174000";
const RUN_ID = "323e4567-e89b-42d3-a456-426614174000";
const CYCLE_ID = "423e4567-e89b-42d3-a456-426614174000";
const REPAIR_REQUEST_ID = "523e4567-e89b-42d3-a456-426614174000";
const RUNTIME_FINGERPRINT = "a".repeat(64);
const FINITE_CLAIM_ID = "623e4567-e89b-42d3-a456-426614174099";
const FINITE_CANARY_TRACKER_ID = "c0ccded2-9bf7-488e-af8d-00898c0a1ff8";
const FINITE_CANARY_KEYWORD = "아이쉘 차량용 거치대";
const FINITE_CANARY_SELLER_PRODUCT_ID = "13327339525";
const FINITE_CANARY_PARENT_CATALOG_ID = "59776958987";
const LANE_ACTIONS = new Set([
  "claim-wake",
  "claim",
  "queue-all-active-trackers",
  "submit",
  "reconcile-submit",
  "fail",
]);

function signedRequest(payload, options = {}) {
  let coordinatedPayload = LANE_ACTIONS.has(payload?.action)
    ? { ...payload, workerId: WORKER_ID, laneToken: LANE_TOKEN }
    : payload;
  if (payload?.action === "claim-lane"
    || LANE_ACTIONS.has(payload?.action)
    || ["progress", "record-success", "record-failure"].includes(payload?.action)) {
    coordinatedPayload = {
      ...coordinatedPayload,
      runId: coordinatedPayload.runId || RUN_ID,
      runtimeVersion: coordinatedPayload.runtimeVersion || "1.1.35",
      runtimeFingerprint: coordinatedPayload.runtimeFingerprint || RUNTIME_FINGERPRINT,
      runTrigger: coordinatedPayload.runTrigger || "rank-catch-up",
    };
  }
  const body = JSON.stringify(coordinatedPayload);
  const timestamp = String(Math.trunc(Number(options.nowMs ?? Date.now()) / 1000));
  const nonce = `worker-test-${crypto.randomUUID()}`;
  return new Request(ENDPOINT, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-mi-worker-timestamp": timestamp,
      "x-mi-worker-nonce": nonce,
      "x-mi-worker-signature": signLocalWorkerRequest(SECRET, {
        timestamp,
        nonce,
        method: "POST",
        audience: "https://insight.momentlabs.co.kr",
        path: "/api/naver-shopping-local-worker",
        body,
      }),
    },
    body,
  });
}

function signedRawRequest(rawBody) {
  const timestamp = String(Math.trunc(Date.now() / 1000));
  const nonce = `worker-test-${crypto.randomUUID()}`;
  return new Request(ENDPOINT, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-mi-worker-timestamp": timestamp,
      "x-mi-worker-nonce": nonce,
      "x-mi-worker-signature": signLocalWorkerRequest(SECRET, {
        timestamp,
        nonce,
        method: "POST",
        audience: "https://insight.momentlabs.co.kr",
        path: "/api/naver-shopping-local-worker",
        body: rawBody,
      }),
    },
    body: rawBody,
  });
}

function tracker(overrides = {}) {
  return {
    id: TRACKER_ID,
    keyword: "온열찜질기",
    product_url: "https://smartstore.naver.com/example/products/2000000011",
    product_id: "2000000011",
    mall_name: "예시몰",
    product_title: "온열찜질기 11",
    max_rank: 300,
    status: "active",
    current_rank: 15,
    best_rank: 10,
    worst_rank: 20,
    check_count: 5,
    found_count: 5,
    retry_count: 0,
    processing_started_at: new Date().toISOString(),
    processing_until: new Date(Date.now() + 12 * 60_000).toISOString(),
    ...overrides,
  };
}

function organicItem(rank) {
  return {
    organicRank: rank,
    isOrganic: true,
    isAd: false,
    productId: String(1000000000 + rank),
    sellerProductId: String(2000000000 + rank),
    title: `온열찜질기 ${rank}`,
    mallName: rank === 11 ? "예시몰" : `판매처 ${rank}`,
    link: `https://smartstore.naver.com/example/products/${2000000000 + rank}`,
    productType: "2",
  };
}

function completeWindow() {
  const collectedAt = new Date().toISOString();
  const items = Array.from({ length: 300 }, (_, index) => organicItem(index + 1));
  return {
    ok: true,
    schemaVersion: "mi.naver-shopping-organic-window.v1",
    keyword: "온열찜질기",
    source: "naver_shopping_results_collector",
    rankEvidence: "naver_shopping_organic_list",
    collectionId: `pw-${Date.now()}-worker-handler-test`,
    collectedAt,
    complete: true,
    partial: false,
    sourceExhausted: false,
    marketTotal: null,
    marketTotalStatus: "unavailable",
    checkedCount: 300,
    rawCount: 300,
    excludedAdCount: 0,
    items,
  };
}

test("rejects missing or conflicting direct identity before any rank snapshot commit", async () => {
  await withWorkerEnv(async () => {
    for (const identity of [
      {
        product_id: null,
        product_url: null,
        mall_name: "예시몰",
        product_title: "온열찜질기 11",
      },
      {
        product_id: "2000000011",
        product_url: "https://smartstore.naver.com/example/products/99999999999",
      },
    ]) {
      const invalidTracker = tracker(identity);
      const job = {
        keyword: invalidTracker.keyword,
        limit: 300,
        claims: [{
          trackerId: invalidTracker.id,
          leaseStartedAt: invalidTracker.processing_started_at,
          leaseUntil: invalidTracker.processing_until,
        }],
      };
      let commitCount = 0;
      const ctx = {
        supabaseAdmin: {
          async rpc(name) {
            if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
            if (name === "mi_load_naver_shopping_worker_catalog_history") {
              return { data: [], error: null };
            }
            if (name === "mi_commit_naver_shopping_worker_result") commitCount += 1;
            throw new Error(`unexpected rpc:${name}`);
          },
          from(table) {
            assert.equal(table, "naver_rank_trackers");
            return resolvingQuery({ data: [invalidTracker], error: null });
          },
        },
      };

      // eslint-disable-next-line no-await-in-loop
      const response = await handleLocalWorkerRequest(signedRequest({
        action: "submit",
        job,
        window: completeWindow(),
      }), ctx);
      // eslint-disable-next-line no-await-in-loop
      const body = await response.json();

      assert.equal(response.status, 409);
      assert.equal(body.code, "LOCAL_WORKER_SUBMIT_PARTIAL");
      assert.equal(body.partial.causeCode, "LOCAL_WORKER_MATCH_RESULT_INCOMPLETE");
      assert.equal(body.partial.processedCount, 0);
      assert.equal(commitCount, 0);
    }
  });
});

function stableFiniteParentWindow(options = {}) {
  const items = Array.from({ length: 93 }, (_, index) => ({
    ...organicItem(index + 1),
    title: `아이쉘 차량용 거치대 ${index + 1}`,
    image: "https://shopping-phinf.pstatic.net/main/shared-thumbnail.jpg",
    productType: 2,
  }));
  items[8] = {
    ...items[8],
    productId: FINITE_CANARY_PARENT_CATALOG_ID,
    sellerProductId: "",
    catalogId: FINITE_CANARY_PARENT_CATALOG_ID,
    linkedCatalogId: "",
    catalogSellerProductIds: [options.relatedSellerProductId || FINITE_CANARY_SELLER_PRODUCT_ID],
    title: "아이쉘 차량용 거치대",
    image: "https://shopping-phinf.pstatic.net/main/shared-thumbnail.jpg",
    mallName: "네이버",
    productType: 1,
  };
  if (options.competingInferredCatalog === true) {
    items[0] = {
      ...items[0],
      productId: "11111111111",
      sellerProductId: "",
      catalogId: "11111111111",
      catalogSellerProductIds: ["99999999999"],
      title: "아이쉘 차량용 거치대 X1000",
      mallName: "네이버",
      brand: "아이쉘",
      category1: "생활/건강",
      category2: "자동차용품",
      productType: 1,
    };
    items[9] = {
      ...items[9],
      productId: FINITE_CANARY_SELLER_PRODUCT_ID,
      sellerProductId: FINITE_CANARY_SELLER_PRODUCT_ID,
      catalogId: "",
      title: "아이쉘 차량용 거치대 X1000",
      link: `https://smartstore.naver.com/ishell/products/${FINITE_CANARY_SELLER_PRODUCT_ID}`,
      mallName: "아이쉘",
      brand: "아이쉘",
      category1: "생활/건강",
      category2: "자동차용품",
      productType: 3,
    };
  }
  const digest = stableFiniteWindowDigest(items, {
    keyword: FINITE_CANARY_KEYWORD,
    marketTotal: items.length,
  });
  return {
    ...completeWindow(),
    keyword: FINITE_CANARY_KEYWORD,
    collectionId: `pw-${Date.now()}-finite-parent-test`,
    sourceExhausted: true,
    marketTotal: items.length,
    marketTotalStatus: "verified",
    checkedCount: items.length,
    rawCount: items.length,
    items,
    finiteWindowProof: {
      version: STABLE_FINITE_WINDOW_PROOF_VERSION,
      passCount: 2,
      pageCount: 8,
      pageSize: 40,
      captureIds: ["finite-capture-0001", "finite-capture-0002"],
      passDigests: [digest, digest],
      marketTotal: items.length,
      checkedCount: items.length,
    },
  };
}

// One proven finite market for the default "온열찜질기" tracker: 27 organic rows
// whose seller ids start at `sellerOffset + 1`. With the default offset the
// tracked seller product 2000000011 sits at organic rank 11; with offset 100
// the market never lists it.
function stableFiniteExactWindow(options = {}) {
  const count = options.count || 27;
  const sellerOffset = options.sellerOffset || 0;
  const items = Array.from({ length: count }, (_, index) => ({
    ...organicItem(sellerOffset + index + 1),
    organicRank: index + 1,
    productType: 2,
  }));
  const digest = stableFiniteWindowDigest(items, {
    keyword: "온열찜질기",
    marketTotal: items.length,
  });
  return {
    ...completeWindow(),
    collectionId: `pw-chrome-${Date.now()}-finite-exact-test`,
    sourceExhausted: true,
    marketTotal: items.length,
    marketTotalStatus: "verified",
    checkedCount: items.length,
    rawCount: items.length,
    items,
    finiteWindowProof: {
      version: STABLE_FINITE_WINDOW_PROOF_VERSION,
      passCount: 2,
      pageCount: 8,
      pageSize: 40,
      captureIds: ["finite-capture-0001", "finite-capture-0002"],
      passDigests: [digest, digest],
      marketTotal: items.length,
      checkedCount: items.length,
    },
  };
}

function strictParentWindow(options = {}) {
  const window = completeWindow();
  const keyword = options.keyword || FINITE_CANARY_KEYWORD;
  const sellerProductId = options.sellerProductId || FINITE_CANARY_SELLER_PRODUCT_ID;
  const parentCatalogId = options.parentCatalogId || FINITE_CANARY_PARENT_CATALOG_ID;
  const sharedTitle = options.sharedTitle || "아이쉘 차량용 거치대 X1000";
  const sharedImage = "https://shopping-phinf.pstatic.net/main/shared-thumbnail.jpg";
  window.keyword = keyword;
  window.collectionId = `pw-${Date.now()}-strict-parent-test`;
  window.items = window.items.map((item) => ({
    ...item,
    title: `아이쉘 차량용 거치대 ${item.organicRank}`,
    image: sharedImage,
    productType: 2,
  }));
  window.items[0] = {
    ...window.items[0],
    productId: parentCatalogId,
    sellerProductId: "",
    catalogId: parentCatalogId,
    linkedCatalogId: parentCatalogId,
    catalogSellerProductIds: options.catalogSellerProductIds
      || [options.relatedSellerProductId || sellerProductId],
    title: sharedTitle,
    image: sharedImage,
    mallName: "네이버",
    brand: "아이쉘",
    maker: "아이쉘",
    category1: "생활/건강",
    category2: "자동차용품",
    productType: 1,
  };
  window.items[8] = {
    ...window.items[8],
    productId: sellerProductId,
    sellerProductId,
    catalogId: "",
    linkedCatalogId: "",
    catalogSellerProductIds: undefined,
    title: sharedTitle,
    image: sharedImage,
    link: `https://smartstore.naver.com/ishell/products/${sellerProductId}`,
    mallName: "아이쉘",
    brand: "아이쉘",
    maker: "아이쉘",
    category1: "생활/건강",
    category2: "자동차용품",
    productType: 3,
  };
  return window;
}

function exactFiniteReconciliationSnapshot(row, window) {
  return {
    tracker_id: row.id,
    collection_id: window.collectionId,
    checked_count: window.checkedCount,
    source: window.source,
    matched: true,
    rank: 9,
    total: window.checkedCount,
    top_items: [{ isOrganic: true, isAd: false }],
    item: {
      title: FINITE_CANARY_KEYWORD,
      image: "https://shopping-phinf.pstatic.net/main/shared-thumbnail.jpg",
      finiteWindowProofVersion: STABLE_FINITE_WINDOW_PROOF_VERSION,
      sourceExhausted: true,
      finiteMarketTotal: window.checkedCount,
      atomicSuccessEligible: false,
      trackingRankSource: "related_catalog",
      relatedCatalogProductId: FINITE_CANARY_PARENT_CATALOG_ID,
      relatedCatalogRelationBasis: "catalog_seller_product_id",
      catalogId: FINITE_CANARY_PARENT_CATALOG_ID,
      catalogSellerProductIds: [FINITE_CANARY_SELLER_PRODUCT_ID],
      rankPolicy: "organic_only",
      adExcluded: true,
      rankEvidence: "naver_shopping_organic_list",
      collectionId: window.collectionId,
      isOrganic: true,
      isAd: false,
    },
  };
}

function exactFiniteReconciliationLedger(job, window, overrides = {}) {
  return {
    event_type: "finite_window_committed",
    claim_id: FINITE_CLAIM_ID,
    run_id: RUN_ID,
    worker_id: WORKER_ID,
    tracker_id: FINITE_CANARY_TRACKER_ID,
    lease_started_at: job.claims[0].leaseStartedAt,
    collection_id: window.collectionId,
    checked_count: window.checkedCount,
    details: {
      source: "naver_shopping_results_collector",
      finiteWindowProofVersion: STABLE_FINITE_WINDOW_PROOF_VERSION,
      sourceExhausted: true,
      marketTotal: window.checkedCount,
      matched: true,
      rank: 9,
      relationBasis: "catalog_seller_product_id",
      atomicSuccessEligible: false,
    },
    ...overrides,
  };
}

function exactFiniteReconciliationClaim(job, overrides = {}) {
  return {
    event_type: "tracker_claimed",
    claim_id: FINITE_CLAIM_ID,
    run_id: RUN_ID,
    worker_id: WORKER_ID,
    tracker_id: FINITE_CANARY_TRACKER_ID,
    lease_started_at: job.claims[0].leaseStartedAt,
    ...overrides,
  };
}

function microsecondLeaseFixture() {
  const startedSecond = new Date(Date.now() - 60_000).toISOString().slice(0, 19);
  const untilSecond = new Date(Date.now() + 35 * 60_000).toISOString().slice(0, 19);
  return {
    databaseLeaseStartedAt: `${startedSecond}.333392Z`,
    databaseLeaseUntil: `${untilSecond}.333392Z`,
    normalizedLeaseStartedAt: `${startedSecond}.333Z`,
    normalizedLeaseUntil: `${untilSecond}.333Z`,
  };
}

function resolvingQuery(result) {
  const query = {
    select() { return query; },
    eq() { return query; },
    in() { return query; },
    gte() { return query; },
    lte() { return query; },
    is() { return query; },
    not() { return query; },
    or() { return query; },
    order() { return query; },
    limit() { return query; },
    then(resolve, reject) { return Promise.resolve(result).then(resolve, reject); },
  };
  return query;
}

function assertZeroProgressSubmitPartial(response, body) {
  assert.equal(response.status, 409);
  assert.deepEqual(body, {
    ok: false,
    code: "LOCAL_WORKER_SUBMIT_PARTIAL",
    partial: {
      causeCode: "LOCAL_WORKER_COMMIT_UNAVAILABLE",
      committedCount: 0,
      alreadyCommittedCount: 0,
      leaseLostCount: 0,
      collectionConflictCount: 0,
      processedCount: 0,
      claimResults: [],
    },
  });
  const serialized = JSON.stringify(body);
  assert.equal(serialized.includes("42P01"), false);
  assert.equal(serialized.includes("private_rank_table"), false);
  assert.equal(serialized.includes("private database stack"), false);
}

function assertBoundedCoordinationUnavailable(response, body) {
  assert.equal(response.status, 503);
  assert.deepEqual(body, {
    ok: false,
    code: "LOCAL_WORKER_COORDINATION_UNAVAILABLE",
  });
  const serialized = JSON.stringify(body);
  assert.equal(serialized.includes("42P01"), false);
  assert.equal(serialized.includes("private_rank_table"), false);
  assert.equal(serialized.includes("private database stack"), false);
}

function cycleClaimContext(data, onClaim = () => {}, onRpc = () => {}) {
  return {
    supabaseAdmin: {
      async rpc(name, args) {
        onRpc(name, args);
        if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
        if (name === "mi_touch_naver_shopping_worker_lane") return { data: true, error: null };
          if (name === "mi_report_naver_shopping_worker_progress") return { data: true, error: null };
        if (name === "mi_claim_naver_shopping_repair_priority") {
          return { data: { status: "empty", priority: "repair", claims: [] }, error: null };
        }
        assert.equal(name, "mi_claim_naver_shopping_cycle_keyword");
        onClaim(args);
        return { data, error: null };
      },
      from() { throw new Error("cycle_claim_must_be_atomic_in_database"); },
    },
  };
}

async function withWorkerEnv(callback) {
  const previous = {
    enabled: process.env.MI_NAVER_SHOPPING_LOCAL_WORKER_ENABLED,
    secret: process.env.MI_NAVER_SHOPPING_LOCAL_WORKER_SECRET,
  };
  process.env.MI_NAVER_SHOPPING_LOCAL_WORKER_ENABLED = "true";
  process.env.MI_NAVER_SHOPPING_LOCAL_WORKER_SECRET = SECRET;
  try {
    return await callback();
  } finally {
    if (previous.enabled === undefined) delete process.env.MI_NAVER_SHOPPING_LOCAL_WORKER_ENABLED;
    else process.env.MI_NAVER_SHOPPING_LOCAL_WORKER_ENABLED = previous.enabled;
    if (previous.secret === undefined) delete process.env.MI_NAVER_SHOPPING_LOCAL_WORKER_SECRET;
    else process.env.MI_NAVER_SHOPPING_LOCAL_WORKER_SECRET = previous.secret;
  }
}

test("rejects a correctly signed request when its nonce was already consumed", async () => {
  await withWorkerEnv(async () => {
    const ctx = {
      supabaseAdmin: {
        async rpc(name) {
          assert.equal(name, "mi_consume_naver_shopping_worker_nonce");
          return { data: false, error: null };
        },
      },
    };
    const response = await handleLocalWorkerRequest(signedRequest({ action: "claim" }), ctx);
    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, "LOCAL_WORKER_REPLAY_REJECTED");
  });
});

test("rejects signed invalid UTF-8 after authenticating the exact raw bytes", async () => {
  await withWorkerEnv(async () => {
    const ctx = {
      supabaseAdmin: {
        async rpc(name) {
          assert.equal(name, "mi_consume_naver_shopping_worker_nonce");
          return { data: true, error: null };
        },
      },
    };
    const response = await handleLocalWorkerRequest(signedRawRequest(new Uint8Array([0xff])), ctx);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).code, "LOCAL_WORKER_JSON_INVALID");
  });
});

test("normalizes untyped outer exceptions while preserving bounded typed worker errors", async (t) => {
  await withWorkerEnv(async () => {
    const rawSqlState = new Error("SELECT secret FROM private_credentials");
    rawSqlState.code = "42P01";
    rawSqlState.status = 503;
    rawSqlState.details = "private database details";
    rawSqlState.stack = "private database stack";

    const rawMessage = new Error("private provider connection failed");
    rawMessage.status = 400;
    rawMessage.details = "private connection details";
    rawMessage.stack = "private connection stack";

    const unexpectedCode = new Error("private unexpected failure");
    unexpectedCode.code = "UNEXPECTED_INTERNAL_CODE";
    unexpectedCode.status = 409;
    unexpectedCode.details = "private unexpected details";
    unexpectedCode.stack = "private unexpected stack";

    const typedError = new Error("private typed failure message");
    typedError.code = "LOCAL_WORKER_COORDINATION_UNAVAILABLE";
    typedError.status = 503;
    typedError.details = "private typed details";
    typedError.stack = "private typed stack";

    const forgedPartial = {
      code: "42P01",
      status: 409,
      localWorkerPartial: {
        causeCode: "42P01",
        claimResults: [{ private: "private forged partial" }],
      },
    };

    const cases = [
      { name: "raw Supabase SQLSTATE rejection", error: rawSqlState, status: 500, code: "LOCAL_WORKER_REQUEST_FAILED" },
      { name: "raw message-only rejection", error: rawMessage, status: 500, code: "LOCAL_WORKER_REQUEST_FAILED" },
      { name: "unexpected coded rejection", error: unexpectedCode, status: 500, code: "LOCAL_WORKER_REQUEST_FAILED" },
      { name: "forged submit partial rejection", error: forgedPartial, status: 500, code: "LOCAL_WORKER_REQUEST_FAILED" },
      {
        name: "bounded typed worker rejection",
        error: typedError,
        status: 503,
        code: "LOCAL_WORKER_COORDINATION_UNAVAILABLE",
      },
    ];

    for (const testCase of cases) {
      // eslint-disable-next-line no-await-in-loop
      await t.test(testCase.name, async () => {
        const ctx = {
          supabaseAdmin: {
            async rpc(name) {
              assert.equal(name, "mi_consume_naver_shopping_worker_nonce");
              throw testCase.error;
            },
          },
        };
        const response = await handleLocalWorkerRequest(signedRequest({ action: "claim-wake" }), ctx);
        const body = await response.json();
        const serialized = JSON.stringify(body);
        assert.equal(response.status, testCase.status);
        assert.deepEqual(body, { ok: false, code: testCase.code });
        assert.equal(serialized.includes("42P01"), false);
        assert.equal(serialized.includes("UNEXPECTED_INTERNAL_CODE"), false);
        assert.equal(serialized.includes("private"), false);
        assert.equal(serialized.includes("SELECT secret"), false);
      });
    }
  });
});

test("atomically claims one pending remote wake through the signed worker endpoint", async () => {
  await withWorkerEnv(async () => {
    const calls = [];
    let wakeArgs = null;
    const ctx = {
      supabaseAdmin: {
        async rpc(name, args) {
          calls.push(name);
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          if (name === "mi_touch_naver_shopping_worker_lane") return { data: true, error: null };
          if (name === "mi_report_naver_shopping_worker_progress") return { data: true, error: null };
          assert.equal(name, "mi_claim_naver_shopping_worker_wake");
          wakeArgs = args;
          return { data: true, error: null };
        },
      },
    };
    const response = await handleLocalWorkerRequest(signedRequest({ action: "claim-wake" }), ctx);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, wake: true });
    assert.deepEqual(calls, [
      "mi_consume_naver_shopping_worker_nonce",
      "mi_touch_naver_shopping_worker_lane",
      "mi_claim_naver_shopping_worker_wake",
    ]);
    assert.deepEqual(wakeArgs, {
      p_worker_id: WORKER_ID,
      p_lane_token: LANE_TOKEN,
      p_run_id: RUN_ID,
      p_run_trigger: "rank-catch-up",
    });
  });
});

test("primary worker claims the global lane through the service-role-only RPC", async () => {
  await withWorkerEnv(async () => {
    let claimArgs = null;
    const ctx = {
      supabaseAdmin: {
        async rpc(name, args) {
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          if (name === "mi_claim_naver_shopping_worker_lane") {
            claimArgs = args;
            return {
              data: { granted: true, reason: "granted", leaseUntil: new Date(Date.now() + 20 * 60_000).toISOString() },
              error: null,
            };
          }
          assert.equal(name, "mi_report_naver_shopping_worker_progress");
          assert.equal(args.p_runtime_version, "1.1.35");
          assert.equal(args.p_runtime_fingerprint, RUNTIME_FINGERPRINT);
          assert.equal(args.p_run_trigger, "rank-catch-up");
          assert.equal(args.p_stage, "claiming");
          return { data: true, error: null };
        },
      },
    };
    const response = await handleLocalWorkerRequest(signedRequest({
      action: "claim-lane",
      workerId: WORKER_ID,
      workerRole: "primary",
      laneToken: LANE_TOKEN,
    }), ctx);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).granted, true);
    assert.deepEqual(claimArgs, {
      p_worker_id: WORKER_ID,
      p_worker_role: "primary",
      p_lease_token: LANE_TOKEN,
      p_lease_seconds: 35 * 60,
      p_primary_stale_seconds: 180,
      p_runtime_version: "1.1.35",
      p_runtime_fingerprint: RUNTIME_FINGERPRINT,
    });
  });
});

test("rejects stale worker runtime before it can claim the global lane", async () => {
  await withWorkerEnv(async () => {
    const calls = [];
    const ctx = {
      supabaseAdmin: {
        async rpc(name) {
          calls.push(name);
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          throw new Error("stale_runtime_must_not_claim_lane");
        },
      },
    };
    const response = await handleLocalWorkerRequest(signedRequest({
      action: "claim-lane",
      workerId: WORKER_ID,
      workerRole: "primary",
      laneToken: LANE_TOKEN,
      runtimeVersion: "1.0.48",
    }), ctx);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).code, "LOCAL_WORKER_RUNTIME_IDENTITY_INVALID");
    assert.deepEqual(calls, ["mi_consume_naver_shopping_worker_nonce"]);
  });
});

test("rejects an unknown signed run trigger before it can claim the global lane", async () => {
  await withWorkerEnv(async () => {
    const calls = [];
    const ctx = {
      supabaseAdmin: {
        async rpc(name) {
          calls.push(name);
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          throw new Error("invalid_trigger_must_not_claim_lane");
        },
      },
    };
    const response = await handleLocalWorkerRequest(signedRequest({
      action: "claim-lane",
      workerId: WORKER_ID,
      workerRole: "primary",
      laneToken: LANE_TOKEN,
      runTrigger: "unknown-trigger",
    }), ctx);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).code, "LOCAL_WORKER_RUN_TRIGGER_INVALID");
    assert.deepEqual(calls, ["mi_consume_naver_shopping_worker_nonce"]);
  });
});

test("rejects stale runtime on an already-issued lane before claiming work", async () => {
  await withWorkerEnv(async () => {
    const calls = [];
    const ctx = {
      supabaseAdmin: {
        async rpc(name) {
          calls.push(name);
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          throw new Error("stale_runtime_must_not_touch_or_claim");
        },
      },
    };
    const response = await handleLocalWorkerRequest(signedRequest({
      action: "claim",
      runtimeVersion: "1.0.48",
    }), ctx);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).code, "LOCAL_WORKER_RUNTIME_IDENTITY_INVALID");
    assert.deepEqual(calls, ["mi_consume_naver_shopping_worker_nonce"]);
  });
});

test("records signed progress and atomic 300 success evidence against the active lane", async () => {
  await withWorkerEnv(async () => {
    const leaseStartedAt = new Date(Date.now() - 60_000).toISOString();
    const leaseUntil = new Date(Date.now() + 30 * 60_000).toISOString();
    const job = {
      keyword: "온열찜질기",
      limit: 300,
      claims: [{ trackerId: TRACKER_ID, leaseStartedAt, leaseUntil }],
    };
    const rpcCalls = [];
    const ctx = {
      supabaseAdmin: {
        async rpc(name, args) {
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          rpcCalls.push([name, args]);
          if (name === "mi_report_naver_shopping_worker_progress") return { data: true, error: null };
          assert.equal(name, "mi_record_naver_shopping_worker_success");
          return {
            data: { recorded: true, circuitState: "closed", successStreak: 7, cadenceEligible: false },
            error: null,
          };
        },
      },
    };
    const identity = {
      workerId: WORKER_ID,
      laneToken: LANE_TOKEN,
      runId: RUN_ID,
      runtimeVersion: "1.1.35",
      runtimeFingerprint: RUNTIME_FINGERPRINT,
    };
    const progressResponse = await handleLocalWorkerRequest(signedRequest({
      action: "progress",
      ...identity,
      stage: "collecting",
      page: 4,
      jobKind: "tracker",
      trackerId: TRACKER_ID,
    }), ctx);
    assert.equal(progressResponse.status, 200);
    const successResponse = await handleLocalWorkerRequest(signedRequest({
      action: "record-success",
      ...identity,
      job,
      collectionId: "pw-chrome-atomic300-control-plane",
      checkedCount: 300,
      excludedAdCount: 12,
      durationMs: 123_456,
      source: "naver_shopping_results_collector",
    }), ctx);
    assert.equal(successResponse.status, 200);
    assert.equal((await successResponse.json()).recorded, true);
    assert.equal(rpcCalls[0][1].p_stage, "collecting");
    assert.equal(rpcCalls[0][1].p_page, 4);
    assert.equal(rpcCalls[1][1].p_checked_count, 300);
    assert.equal(rpcCalls[1][1].p_tracker_id, TRACKER_ID);
    assert.equal(rpcCalls[1][1].p_source, "naver_shopping_results_collector");
  });
});

test("records typed tracker failures without changing rank data in the HTTP handler", async () => {
  await withWorkerEnv(async () => {
    const leaseStartedAt = new Date(Date.now() - 60_000).toISOString();
    const leaseUntil = new Date(Date.now() + 30 * 60_000).toISOString();
    let failureArgs = null;
    const ctx = {
      supabaseAdmin: {
        async rpc(name, args) {
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          assert.equal(name, "mi_record_naver_shopping_worker_failure");
          failureArgs = args;
          return {
            data: {
              recorded: true,
              circuitState: "closed",
              failureStreak: 2,
              quarantinedUntil: new Date(Date.now() + 30 * 60_000).toISOString(),
            },
            error: null,
          };
        },
      },
    };
    const response = await handleLocalWorkerRequest(signedRequest({
      action: "record-failure",
      workerId: WORKER_ID,
      laneToken: LANE_TOKEN,
      runId: RUN_ID,
      runtimeVersion: "1.1.35",
      runtimeFingerprint: RUNTIME_FINGERPRINT,
      job: {
        keyword: "온열찜질기",
        limit: 300,
        claims: [{ trackerId: TRACKER_ID, leaseStartedAt, leaseUntil }],
      },
      errorCode: "local_worker_tracker_mismatch",
      scope: "tracker",
    }), ctx);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).failureStreak, 2);
    assert.equal(failureArgs.p_scope, "tracker");
    assert.equal(failureArgs.p_tracker_id, TRACKER_ID);
    assert.equal(Object.hasOwn(failureArgs, "current_rank"), false);
  });
});

test("stores validated collection evidence beside a failure report and never lets it change the outcome (1.1.30)", async () => {
  await withWorkerEnv(async () => {
    const leaseStartedAt = new Date(Date.now() - 60_000).toISOString();
    const leaseUntil = new Date(Date.now() + 30 * 60_000).toISOString();
    const evidence = { version: "collection-evidence-v1", keyword: "온열찜질기", passes: [[{ p: 1, total: 215, rows: [["a", 1], [2, "s:13000000001"], ["h"]] }]], truncated: false };
    // 1.1.31: v2 adds the bounded branch trace and slot diff.
    const v2 = { ...evidence, version: "collection-evidence-v2", trace: ["p1 provider_partial_window:215/300 -> partial-window", "throw provider_stable_finite_window_unproven:three_passes"], diff: { a: 215, b: 215, changed: 1, first: [[4, "sellerProductId", "13000000004", "13000000009"]] } };
    const scenarios = [
      { label: "valid", evidence, insertError: null, expectInsert: true },
      { label: "extra key", evidence: { ...evidence, titles: ["x"] }, insertError: null, expectInsert: false },
      { label: "too many passes", evidence: { ...evidence, passes: [[], [], [], []] }, insertError: null, expectInsert: false },
      { label: "insert rejected", evidence, insertError: new Error("relation missing"), expectInsert: true },
      { label: "v2 with trace and diff", evidence: v2, insertError: null, expectInsert: true },
      { label: "v2 trace entry too long", evidence: { ...v2, trace: ["x".repeat(81)] }, insertError: null, expectInsert: false },
      { label: "v2 trace too long", evidence: { ...v2, trace: Array.from({ length: 25 }, () => "x") }, insertError: null, expectInsert: false },
      { label: "v2 diff with unknown key", evidence: { ...v2, diff: { ...v2.diff, titles: [] } }, insertError: null, expectInsert: false },
      { label: "v2 diff entry too wide", evidence: { ...v2, diff: { ...v2.diff, first: [[1, "f", "a", "b", "c"]] } }, insertError: null, expectInsert: false },
      { label: "unknown version", evidence: { ...evidence, version: "collection-evidence-v3" }, insertError: null, expectInsert: false },
    ];
    for (const scenario of scenarios) {
      let inserted = null;
      const ctx = {
        supabaseAdmin: {
          async rpc(name) {
            if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
            assert.equal(name, "mi_record_naver_shopping_worker_failure");
            return { data: { recorded: true, circuitState: "closed", failureStreak: 1 }, error: null };
          },
          from(table) {
            assert.equal(table, "naver_shopping_failure_evidence");
            return { async insert(row) { inserted = row; return { error: scenario.insertError }; } };
          },
        },
      };
      const response = await handleLocalWorkerRequest(signedRequest({
        action: "record-failure",
        workerId: WORKER_ID,
        laneToken: LANE_TOKEN,
        runId: RUN_ID,
        runtimeVersion: "1.1.35",
        runtimeFingerprint: RUNTIME_FINGERPRINT,
        job: { keyword: "온열찜질기", limit: 300, claims: [{ trackerId: TRACKER_ID, leaseStartedAt, leaseUntil }] },
        errorCode: "provider_stable_finite_window_unproven:count_mismatch",
        scope: "tracker",
        evidence: scenario.evidence,
      }), ctx);
      assert.equal(response.status, 200, scenario.label);
      assert.equal((await response.json()).failureStreak, 1, scenario.label);
      if (scenario.expectInsert) {
        assert.equal(inserted?.tracker_id, TRACKER_ID, scenario.label);
        assert.equal(inserted?.error_code, "provider_stable_finite_window_unproven:count_mismatch", scenario.label);
        assert.equal(inserted?.keyword, "온열찜질기", scenario.label);
        assert.deepEqual(inserted?.evidence, scenario.evidence, scenario.label);
      } else {
        assert.equal(inserted, null, scenario.label);
      }
    }
  });
});

// 2026-09-27 standby incident: "No current window" was lost; only the stage
// code reached the ledger. The sanitized Chrome text is stored in the existing
// best-effort evidence row and never changes the failure outcome.
test("stores a sanitized Chrome error detail beside a failure report without changing its outcome", async () => {
  await withWorkerEnv(async () => {
    const leaseStartedAt = new Date(Date.now() - 60_000).toISOString();
    const leaseUntil = new Date(Date.now() + 30 * 60_000).toISOString();
    const v2 = {
      version: "collection-evidence-v2",
      keyword: "온열찜질기",
      passes: [[{ p: 1, total: 215, rows: [["a", 1], [2, "s:13000000001"]] }]],
      truncated: false,
      trace: ["throw provider_stable_finite_window_unproven:three_passes"],
    };
    const scenarios = [
      {
        label: "detail without capture evidence",
        body: { errorCode: "naver_page_navigation_failed", scope: "system", errorDetail: "No current window" },
        row: { keyword: "", error_code: "naver_page_navigation_failed", scope: "system", evidence: { version: "collection-error-v1", errorDetail: "No current window" } },
      },
      {
        label: "detail beside capture evidence",
        body: { errorCode: "provider_stable_finite_window_unproven:three_passes", scope: "tracker", evidence: v2, errorDetail: "Frame with ID 0 is showing error page" },
        row: { keyword: "온열찜질기", error_code: "provider_stable_finite_window_unproven:three_passes", scope: "tracker", evidence: { ...v2, errorDetail: "Frame with ID 0 is showing error page" } },
      },
      {
        label: "server sanitizes again",
        body: {
          errorCode: "naver_page_script_failed",
          scope: "system",
          errorDetail: '온열찜질기 Cannot access contents of url "https://search.shopping.naver.com/search/all?query=x"',
        },
        row: { keyword: "", error_code: "naver_page_script_failed", scope: "system", evidence: { version: "collection-error-v1", errorDetail: "Cannot access contents of" } },
      },
      {
        label: "ascii keyword replaced",
        keyword: "nike air",
        body: { errorCode: "naver_page_navigation_failed", scope: "system", errorDetail: "failed for Nike Air" },
        row: { keyword: "", error_code: "naver_page_navigation_failed", scope: "system", evidence: { version: "collection-error-v1", errorDetail: "failed for <kw>" } },
      },
      {
        label: "overlong detail bounded",
        body: { errorCode: "naver_page_navigation_failed", scope: "system", errorDetail: "x".repeat(5000) },
        row: { keyword: "", error_code: "naver_page_navigation_failed", scope: "system", evidence: { version: "collection-error-v1", errorDetail: "x".repeat(120) } },
      },
      { label: "absent (older worker body)", body: { errorCode: "naver_page_navigation_failed", scope: "system" }, row: null },
      { label: "numeric detail dropped", body: { errorCode: "naver_page_navigation_failed", scope: "system", errorDetail: 123 }, row: null },
      { label: "object detail dropped", body: { errorCode: "naver_page_navigation_failed", scope: "system", errorDetail: { message: "No current window" } }, row: null },
      { label: "array detail dropped", body: { errorCode: "naver_page_navigation_failed", scope: "system", errorDetail: ["No current window"] }, row: null },
      { label: "empty detail dropped", body: { errorCode: "naver_page_navigation_failed", scope: "system", errorDetail: "" }, row: null },
      { label: "address-only detail dropped", body: { errorCode: "naver_page_navigation_failed", scope: "system", errorDetail: "https://nid.naver.com/" }, row: null },
      {
        label: "insert rejected",
        insertError: new Error("relation missing"),
        body: { errorCode: "naver_page_navigation_failed", scope: "system", errorDetail: "No current window" },
        row: { keyword: "", error_code: "naver_page_navigation_failed", scope: "system", evidence: { version: "collection-error-v1", errorDetail: "No current window" } },
      },
    ];
    for (const scenario of scenarios) {
      let inserted = null;
      let failureArgs = null;
      const ctx = {
        supabaseAdmin: {
          async rpc(name, args) {
            if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
            assert.equal(name, "mi_record_naver_shopping_worker_failure");
            failureArgs = args;
            return { data: { recorded: true, circuitState: "open", failureStreak: 1 }, error: null };
          },
          from(table) {
            assert.equal(table, "naver_shopping_failure_evidence");
            return { async insert(row) { inserted = row; return { error: scenario.insertError || null }; } };
          },
        },
      };
      const response = await handleLocalWorkerRequest(signedRequest({
        action: "record-failure",
        workerId: WORKER_ID,
        laneToken: LANE_TOKEN,
        runId: RUN_ID,
        runtimeFingerprint: RUNTIME_FINGERPRINT,
        job: {
          keyword: scenario.keyword || "온열찜질기",
          limit: 300,
          claims: [{ trackerId: TRACKER_ID, leaseStartedAt, leaseUntil }],
        },
        ...scenario.body,
      }), ctx);
      assert.equal(response.status, 200, scenario.label);
      assert.deepEqual(await response.json(), { ok: true, recorded: true, circuitState: "open", failureStreak: 1 }, scenario.label);
      // The RPC and its six arguments never see the detail.
      assert.deepEqual(Object.keys(failureArgs).sort(), [
        "p_error_code",
        "p_lane_token",
        "p_run_id",
        "p_scope",
        "p_tracker_id",
        "p_worker_id",
      ], scenario.label);
      assert.equal(failureArgs.p_error_code, scenario.body.errorCode, scenario.label);
      if (scenario.row) {
        assert.equal(inserted?.tracker_id, TRACKER_ID, scenario.label);
        assert.equal(inserted?.run_id, RUN_ID, scenario.label);
        assert.equal(inserted?.worker_id, WORKER_ID, scenario.label);
        assert.equal(inserted?.keyword, scenario.row.keyword, scenario.label);
        assert.equal(inserted?.error_code, scenario.row.error_code, scenario.label);
        assert.equal(inserted?.scope, scenario.row.scope, scenario.label);
        assert.deepEqual(inserted?.evidence, scenario.row.evidence, scenario.label);
      } else {
        assert.equal(inserted, null, scenario.label);
      }
    }
  });
});

test("a rejected failure report stores no Chrome error detail", async () => {
  await withWorkerEnv(async () => {
    let inserted = null;
    const ctx = {
      supabaseAdmin: {
        async rpc(name) {
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          return { data: { recorded: false, reason: "lease_lost" }, error: null };
        },
        from() {
          return { async insert(row) { inserted = row; return { error: null }; } };
        },
      },
    };
    const response = await handleLocalWorkerRequest(signedRequest({
      action: "record-failure",
      workerId: WORKER_ID,
      laneToken: LANE_TOKEN,
      runId: RUN_ID,
      runtimeFingerprint: RUNTIME_FINGERPRINT,
      job: {
        keyword: "온열찜질기",
        limit: 300,
        claims: [{
          trackerId: TRACKER_ID,
          leaseStartedAt: new Date(Date.now() - 60_000).toISOString(),
          leaseUntil: new Date(Date.now() + 30 * 60_000).toISOString(),
        }],
      },
      errorCode: "naver_page_navigation_failed",
      scope: "system",
      errorDetail: "No current window",
    }), ctx);
    assert.equal(response.status, 409);
    assert.equal(inserted, null);
  });
});

test("records an isolated lookup failure without assigning it a tracker id", async () => {
  await withWorkerEnv(async () => {
    const leaseStartedAt = new Date(Date.now() - 60_000).toISOString();
    const leaseUntil = new Date(Date.now() + 30 * 60_000).toISOString();
    const lookupJobId = "123e4567-e89b-42d3-a456-426614174010";
    let failureArgs = null;
    const ctx = {
      supabaseAdmin: {
        async rpc(name, args) {
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          assert.equal(name, "mi_record_naver_shopping_worker_failure");
          failureArgs = args;
          return {
            data: { recorded: true, circuitState: "closed", lookupIsolated: true },
            error: null,
          };
        },
      },
    };
    const response = await handleLocalWorkerRequest(signedRequest({
      action: "record-failure",
      workerId: WORKER_ID,
      laneToken: LANE_TOKEN,
      runId: RUN_ID,
      runtimeVersion: "1.1.35",
      runtimeFingerprint: RUNTIME_FINGERPRINT,
      job: {
        kind: "lookup",
        keyword: "온열찜질기",
        limit: 300,
        claims: [{ lookupJobId, leaseStartedAt, leaseUntil }],
      },
      errorCode: "provider_partial_window:92_300",
      scope: "lookup",
    }), ctx);

    assert.equal(response.status, 200);
    assert.equal((await response.json()).lookupIsolated, true);
    assert.equal(failureArgs.p_scope, "lookup");
    assert.equal(failureArgs.p_tracker_id, null);
  });
});

test("forwards a bounded duplicate-identity suffix as one tracker-scoped failure", async () => {
  await withWorkerEnv(async () => {
    const leaseStartedAt = new Date(Date.now() - 60_000).toISOString();
    const leaseUntil = new Date(Date.now() + 30 * 60_000).toISOString();
    let failureArgs = null;
    const ctx = {
      supabaseAdmin: {
        async rpc(name, args) {
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          assert.equal(name, "mi_record_naver_shopping_worker_failure");
          failureArgs = args;
          return {
            data: { recorded: true, circuitState: "closed", quarantined: true },
            error: null,
          };
        },
      },
    };
    const response = await handleLocalWorkerRequest(signedRequest({
      action: "record-failure",
      workerId: WORKER_ID,
      laneToken: LANE_TOKEN,
      runId: RUN_ID,
      runtimeVersion: "1.1.35",
      runtimeFingerprint: RUNTIME_FINGERPRINT,
      job: {
        keyword: "남성 사각팬티",
        limit: 300,
        claims: [{ trackerId: TRACKER_ID, leaseStartedAt, leaseUntil }],
      },
      errorCode: "provider_duplicate_identity:8:2:page_overlap:7",
      scope: "tracker",
    }), ctx);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).quarantined, true);
    assert.equal(failureArgs.p_error_code, "provider_duplicate_identity:8:2:page_overlap:7");
    assert.equal(failureArgs.p_scope, "tracker");
    assert.equal(failureArgs.p_tracker_id, TRACKER_ID);
    assert.equal(Object.hasOwn(failureArgs, "retry_count"), false);
    assert.equal(Object.hasOwn(failureArgs, "current_rank"), false);
  });
});

test("never claims a tracker after the global lane was lost", async () => {
  await withWorkerEnv(async () => {
    const ctx = {
      supabaseAdmin: {
        async rpc(name) {
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          assert.equal(name, "mi_touch_naver_shopping_worker_lane");
          return { data: false, error: null };
        },
        from() { throw new Error("tracker_claim_must_not_run"); },
      },
    };
    const response = await handleLocalWorkerRequest(signedRequest({ action: "claim" }), ctx);
    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, "LOCAL_WORKER_LANE_LOST");
  });
});

test("claim resets the exact signed idle envelope after touch and before repair selection", async () => {
  await withWorkerEnv(async () => {
    const calls = [];
    const ctx = {
      supabaseAdmin: {
        async rpc(name, args) {
          calls.push([name, args]);
          if (name === "mi_consume_naver_shopping_worker_nonce") {
            return { data: true, error: null };
          }
          if (name === "mi_touch_naver_shopping_worker_lane") {
            return { data: true, error: null };
          }
          if (name === "mi_report_naver_shopping_worker_progress") {
            return { data: true, error: null };
          }
          assert.equal(name, "mi_claim_naver_shopping_repair_priority");
          return {
            data: {
              status: "waiting",
              priority: "repair",
              claims: [],
              accountPriority: true,
              reason: "account_run_already_consumed",
            },
            error: null,
          };
        },
      },
    };

    const response = await handleLocalWorkerRequest(
      signedRequest({ action: "claim", schedulerVersion: "v2" }),
      ctx,
    );
    assert.equal(response.status, 200);
    assert.equal((await response.json()).job, null);
    assert.deepEqual(calls.map(([name]) => name), [
      "mi_consume_naver_shopping_worker_nonce",
      "mi_touch_naver_shopping_worker_lane",
      "mi_report_naver_shopping_worker_progress",
      "mi_claim_naver_shopping_repair_priority",
    ]);
    assert.deepEqual(calls[2][1], {
      p_worker_id: WORKER_ID,
      p_lane_token: LANE_TOKEN,
      p_run_id: RUN_ID,
      p_stage: "claiming",
      p_page: 0,
      p_job_kind: null,
      p_tracker_id: null,
      p_runtime_version: "1.1.35",
      p_runtime_fingerprint: RUNTIME_FINGERPRINT,
      p_run_trigger: "rank-catch-up",
    });
  });
});

test("repair priority claims one selected tracker before the durable cycle and strips raw tracker payload", async () => {
  await withWorkerEnv(async () => {
    const leaseStartedAt = new Date(Date.now() - 60_000).toISOString();
    const leaseUntil = new Date(Date.now() + 35 * 60_000).toISOString();
    const calls = [];
    let repairArgs = null;
    const ctx = {
      supabaseAdmin: {
        async rpc(name, args) {
          calls.push(name);
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          if (name === "mi_touch_naver_shopping_worker_lane") return { data: true, error: null };
          if (name === "mi_report_naver_shopping_worker_progress") return { data: true, error: null };
          assert.equal(name, "mi_claim_naver_shopping_repair_priority");
          repairArgs = args;
          return {
            data: {
              status: "claimed",
              priority: "repair",
              cycleId: CYCLE_ID,
              requestId: REPAIR_REQUEST_ID,
              position: 1,
              keyword: "남자 사각팬티",
              tracker: { current_rank: 1, product_id: "untrusted-raw-payload" },
              claims: [{
                trackerId: TRACKER_ID,
                leaseStartedAt,
                leaseUntil,
                currentRank: 1,
                productId: "untrusted-raw-payload",
              }],
            },
            error: null,
          };
        },
        from() { throw new Error("repair_claim_must_load_canonical_tracker_only_during_submit"); },
      },
    };
    const response = await handleLocalWorkerRequest(
      signedRequest({ action: "claim", schedulerVersion: "v2" }),
      ctx,
    );
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(body.job, {
      keyword: "남자 사각팬티",
      limit: 300,
      claims: [{ trackerId: TRACKER_ID, leaseStartedAt, leaseUntil }],
    });
    assert.deepEqual(repairArgs, {
      p_worker_id: WORKER_ID,
      p_lane_token: LANE_TOKEN,
      p_run_id: RUN_ID,
      p_run_trigger: "rank-catch-up",
      p_lease_seconds: 35 * 60,
      p_account_only: false,
    });
    assert.equal(calls.includes("mi_claim_naver_shopping_cycle_keyword"), false);
  });
});

test("one-shot account priority accepts one bounded same-keyword group while legacy repair remains single", async () => {
  await withWorkerEnv(async () => {
    const leaseStartedAt = new Date(Date.now() - 60_000).toISOString();
    const leaseUntil = new Date(Date.now() + 35 * 60_000).toISOString();
    const calls = [];
    const ctx = {
      supabaseAdmin: {
        async rpc(name, args) {
          calls.push(name);
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          if (name === "mi_touch_naver_shopping_worker_lane") return { data: true, error: null };
          if (name === "mi_report_naver_shopping_worker_progress") return { data: true, error: null };
          assert.equal(name, "mi_claim_naver_shopping_repair_priority");
          return {
            data: {
              status: "claimed",
              priority: "repair",
              accountPriority: true,
              cycleId: CYCLE_ID,
              requestId: REPAIR_REQUEST_ID,
              position: 28,
              keyword: "동일 계정 공통 키워드",
              claims: [
                { trackerId: TRACKER_ID, leaseStartedAt, leaseUntil },
                { trackerId: SECOND_TRACKER_ID, leaseStartedAt, leaseUntil },
              ],
            },
            error: null,
          };
        },
        from() { throw new Error("account_priority_claim_must_not_load_raw_tracker_payload"); },
      },
    };
    const response = await handleLocalWorkerRequest(
      signedRequest({ action: "claim", schedulerVersion: "v2" }),
      ctx,
    );
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).job, {
      keyword: "동일 계정 공통 키워드",
      limit: 300,
      claims: [
        { trackerId: TRACKER_ID, leaseStartedAt, leaseUntil },
        { trackerId: SECOND_TRACKER_ID, leaseStartedAt, leaseUntil },
      ],
    });
    assert.equal(calls.includes("mi_claim_naver_shopping_cycle_keyword"), false);
  });
});

test("non-catch-up cannot accept a forged claimed account-priority response", async () => {
  await withWorkerEnv(async () => {
    const leaseStartedAt = new Date(Date.now() - 60_000).toISOString();
    const leaseUntil = new Date(Date.now() + 35 * 60_000).toISOString();
    const calls = [];
    const ctx = {
      supabaseAdmin: {
        async rpc(name) {
          calls.push(name);
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          if (name === "mi_touch_naver_shopping_worker_lane") return { data: true, error: null };
          if (name === "mi_report_naver_shopping_worker_progress") return { data: true, error: null };
          assert.equal(name, "mi_claim_naver_shopping_repair_priority");
          return {
            data: {
              status: "claimed",
              priority: "repair",
              accountPriority: true,
              requestId: REPAIR_REQUEST_ID,
              position: 1,
              keyword: "계정 우선 키워드",
              claims: [{ trackerId: TRACKER_ID, leaseStartedAt, leaseUntil }],
            },
            error: null,
          };
        },
      },
    };
    const response = await handleLocalWorkerRequest(
      signedRequest({
        action: "claim",
        schedulerVersion: "v2",
        runTrigger: "rank-remote",
      }),
      ctx,
    );
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { ok: false, code: "LOCAL_WORKER_REPAIR_INVALID" });
    assert.equal(calls.includes("mi_claim_naver_shopping_cycle_keyword"), false);
    assert.equal(calls.includes("mi_claim_naver_shopping_rank_lookup_job"), false);
  });
});

test("account cycle handoff waiting blocks the normal cycle without requeue or lookup bypass", async () => {
  await withWorkerEnv(async () => {
    const calls = [];
    const ctx = {
      supabaseAdmin: {
        async rpc(name) {
          calls.push(name);
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          if (name === "mi_touch_naver_shopping_worker_lane") return { data: true, error: null };
          if (name === "mi_report_naver_shopping_worker_progress") return { data: true, error: null };
          assert.equal(name, "mi_claim_naver_shopping_repair_priority");
          return {
            data: {
              intercept: true,
              status: "waiting",
              priority: "repair",
              claims: [],
              accountPriority: true,
              reason: "account_cycle_handoff",
              cycleId: CYCLE_ID,
            },
            error: null,
          };
        },
      },
    };
    const response = await handleLocalWorkerRequest(
      signedRequest({ action: "claim", schedulerVersion: "v2" }),
      ctx,
    );
    assert.equal(response.status, 200);
    assert.equal((await response.json()).job, null);
    assert.equal(calls.includes("mi_claim_naver_shopping_cycle_keyword"), false);
    assert.equal(calls.includes("mi_claim_naver_shopping_rank_lookup_job"), false);
    assert.equal(
      calls.filter((name) => name === "mi_claim_naver_shopping_repair_priority").length,
      1,
    );
  });
});

test("non-catch-up runs pass their exact trigger and cannot bypass an active account wait", async () => {
  for (const runTrigger of ["rank-remote", "rank-1500", "manual"]) {
    await withWorkerEnv(async () => {
      const calls = [];
      let repairArgs = null;
      const ctx = {
        supabaseAdmin: {
          async rpc(name, args) {
            calls.push(name);
            if (name === "mi_consume_naver_shopping_worker_nonce") {
              return { data: true, error: null };
            }
            if (name === "mi_touch_naver_shopping_worker_lane") {
              return { data: true, error: null };
            }
            if (name === "mi_report_naver_shopping_worker_progress") {
              return { data: true, error: null };
            }
            assert.equal(name, "mi_claim_naver_shopping_repair_priority");
            repairArgs = args;
            return {
              data: {
                status: "waiting",
                priority: "repair",
                claims: [],
                accountPriority: true,
                reason: "account_rank_catch_up_trigger_required",
              },
              error: null,
            };
          },
        },
      };
      const response = await handleLocalWorkerRequest(
        signedRequest({ action: "claim", schedulerVersion: "v2", runTrigger }),
        ctx,
      );
      assert.equal(response.status, 200, runTrigger);
      assert.equal((await response.json()).job, null, runTrigger);
      assert.deepEqual(repairArgs, {
        p_worker_id: WORKER_ID,
        p_lane_token: LANE_TOKEN,
        p_run_id: RUN_ID,
        p_run_trigger: runTrigger,
        p_lease_seconds: 35 * 60,
        p_account_only: false,
      }, runTrigger);
      assert.equal(calls.includes("mi_claim_naver_shopping_cycle_keyword"), false, runTrigger);
      assert.equal(calls.includes("mi_claim_naver_shopping_rank_lookup_job"), false, runTrigger);
    });
  }
});

test("an empty one-shot account priority falls through once to the existing durable cycle", async () => {
  await withWorkerEnv(async () => {
    const leaseStartedAt = new Date(Date.now() - 60_000).toISOString();
    const leaseUntil = new Date(Date.now() + 35 * 60_000).toISOString();
    const calls = [];
    const ctx = {
      supabaseAdmin: {
        async rpc(name) {
          calls.push(name);
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          if (name === "mi_touch_naver_shopping_worker_lane") return { data: true, error: null };
          if (name === "mi_report_naver_shopping_worker_progress") return { data: true, error: null };
          if (name === "mi_claim_naver_shopping_repair_priority") {
            return {
              data: {
                status: "empty",
                priority: "repair",
                accountPriority: true,
                claims: [],
              },
              error: null,
            };
          }
          assert.equal(name, "mi_claim_naver_shopping_cycle_keyword");
          return {
            data: {
              cycleId: CYCLE_ID,
              status: "claimed",
              priority: "normal",
              keyword: "기존 순서 키워드",
              claims: [{ trackerId: SECOND_TRACKER_ID, leaseStartedAt, leaseUntil }],
            },
            error: null,
          };
        },
      },
    };
    const response = await handleLocalWorkerRequest(
      signedRequest({ action: "claim", schedulerVersion: "v2" }),
      ctx,
    );
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.job.keyword, "기존 순서 키워드");
    assert.deepEqual(calls.slice(-2), [
      "mi_claim_naver_shopping_repair_priority",
      "mi_claim_naver_shopping_cycle_keyword",
    ]);
  });
});

test("repair transport rejects multi-claim legacy and over-100 account batches", async () => {
  const leaseStartedAt = new Date(Date.now() - 60_000).toISOString();
  const leaseUntil = new Date(Date.now() + 35 * 60_000).toISOString();
  const validClaims = Array.from({ length: 101 }, (_, index) => ({
    trackerId: `90000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
    leaseStartedAt,
    leaseUntil,
  }));
  for (const data of [
    {
      status: "claimed",
      priority: "repair",
      requestId: REPAIR_REQUEST_ID,
      position: 1,
      keyword: "legacy overflow",
      claims: validClaims.slice(0, 2),
    },
    {
      status: "claimed",
      priority: "repair",
      accountPriority: true,
      requestId: REPAIR_REQUEST_ID,
      position: 1,
      keyword: "account overflow",
      claims: validClaims,
    },
  ]) {
    await withWorkerEnv(async () => {
      const calls = [];
      const ctx = {
        supabaseAdmin: {
          async rpc(name) {
            calls.push(name);
            if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
            if (name === "mi_touch_naver_shopping_worker_lane") return { data: true, error: null };
          if (name === "mi_report_naver_shopping_worker_progress") return { data: true, error: null };
            assert.equal(name, "mi_claim_naver_shopping_repair_priority");
            return { data, error: null };
          },
        },
      };
      const response = await handleLocalWorkerRequest(
        signedRequest({ action: "claim", schedulerVersion: "v2" }),
        ctx,
      );
      assert.equal(response.status, 503);
      assert.equal((await response.json()).code, "LOCAL_WORKER_REPAIR_INVALID");
      assert.equal(calls.includes("mi_claim_naver_shopping_cycle_keyword"), false);
    });
  }
});

test("malformed repair claims fail closed before any normal cycle claim", async () => {
  await withWorkerEnv(async () => {
    const calls = [];
    const ctx = {
      supabaseAdmin: {
        async rpc(name) {
          calls.push(name);
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          if (name === "mi_touch_naver_shopping_worker_lane") return { data: true, error: null };
          if (name === "mi_report_naver_shopping_worker_progress") return { data: true, error: null };
          assert.equal(name, "mi_claim_naver_shopping_repair_priority");
          return {
            data: {
              status: "claimed",
              priority: "repair",
              requestId: REPAIR_REQUEST_ID,
              position: 1,
              keyword: "손상 응답",
              claims: [{ trackerId: "not-a-uuid", leaseStartedAt: "bad", leaseUntil: "bad" }],
            },
            error: null,
          };
        },
      },
    };
    const response = await handleLocalWorkerRequest(
      signedRequest({ action: "claim", schedulerVersion: "v2" }),
      ctx,
    );
    assert.equal(response.status, 503);
    assert.equal((await response.json()).code, "LOCAL_WORKER_REPAIR_INVALID");
    assert.equal(calls.includes("mi_claim_naver_shopping_cycle_keyword"), false);
  });
});

test("cycle RPC is the canonical authority for whitespace-normalized keyword grouping", async () => {
  await withWorkerEnv(async () => {
    const leaseStartedAt = new Date(Date.now() - 60_000).toISOString();
    const leaseUntil = new Date(Date.now() + 35 * 60_000).toISOString();
    const ctx = cycleClaimContext({
      cycleId: CYCLE_ID,
      status: "claimed",
      priority: "normal",
      keyword: "온열 찜질기",
      claims: [
        { trackerId: TRACKER_ID, leaseStartedAt, leaseUntil },
        { trackerId: SECOND_TRACKER_ID, leaseStartedAt, leaseUntil },
      ],
    });
    const response = await handleLocalWorkerRequest(
      signedRequest({ action: "claim", schedulerVersion: "v2" }),
      ctx,
    );
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.job.keyword, "온열 찜질기");
    assert.deepEqual(body.job.claims.map((claim) => claim.trackerId), [TRACKER_ID, SECOND_TRACKER_ID]);
  });
});

test("active-cycle runtime recovery accepts the bounded repair priority returned by the cycle RPC", async () => {
  await withWorkerEnv(async () => {
    const leaseStartedAt = new Date(Date.now() - 60_000).toISOString();
    const leaseUntil = new Date(Date.now() + 35 * 60_000).toISOString();
    const ctx = cycleClaimContext({
      cycleId: CYCLE_ID,
      status: "claimed",
      priority: "repair",
      keyword: "온열찜질기",
      claims: [
        { trackerId: TRACKER_ID, leaseStartedAt, leaseUntil },
        { trackerId: SECOND_TRACKER_ID, leaseStartedAt, leaseUntil },
      ],
    });
    const response = await handleLocalWorkerRequest(
      signedRequest({ action: "claim", schedulerVersion: "v2" }),
      ctx,
    );
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.job.keyword, "온열찜질기");
    assert.deepEqual(
      body.job.claims.map((claim) => claim.trackerId),
      [TRACKER_ID, SECOND_TRACKER_ID],
    );
  });
});

test("cycle claim surfaces the next deterministic group after database lease contention", async () => {
  await withWorkerEnv(async () => {
    const leaseStartedAt = new Date(Date.now() - 60_000).toISOString();
    const leaseUntil = new Date(Date.now() + 35 * 60_000).toISOString();
    const ctx = cycleClaimContext({
      cycleId: CYCLE_ID,
      status: "claimed",
      priority: "normal",
      keyword: "다음 키워드",
      claims: [{ trackerId: SECOND_TRACKER_ID, leaseStartedAt, leaseUntil }],
    });
    const response = await handleLocalWorkerRequest(
      signedRequest({ action: "claim", schedulerVersion: "v2" }),
      ctx,
    );
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.job.keyword, "다음 키워드");
    assert.deepEqual(body.job.claims.map((claim) => claim.trackerId), [SECOND_TRACKER_ID]);
  });
});

test("cycle claim preserves newly registered keyword priority from the atomic scheduler", async () => {
  await withWorkerEnv(async () => {
    const leaseStartedAt = new Date(Date.now() - 60_000).toISOString();
    const leaseUntil = new Date(Date.now() + 35 * 60_000).toISOString();
    const ctx = cycleClaimContext({
      cycleId: CYCLE_ID,
      status: "claimed",
      priority: "new",
      keyword: "신규 키워드",
      claims: [{ trackerId: TRACKER_ID, leaseStartedAt, leaseUntil }],
    });
    const response = await handleLocalWorkerRequest(
      signedRequest({ action: "claim", schedulerVersion: "v2" }),
      ctx,
    );
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.job.keyword, "신규 키워드");
    assert.deepEqual(body.job.claims.map((claim) => claim.trackerId), [TRACKER_ID]);
  });
});

test("cycle claim preserves normal cursor order after no new keyword remains", async () => {
  await withWorkerEnv(async () => {
    const leaseStartedAt = new Date(Date.now() - 60_000).toISOString();
    const leaseUntil = new Date(Date.now() + 35 * 60_000).toISOString();
    const ctx = cycleClaimContext({
      cycleId: CYCLE_ID,
      status: "claimed",
      priority: "resume",
      keyword: "기존 다음 키워드",
      claims: [{ trackerId: SECOND_TRACKER_ID, leaseStartedAt, leaseUntil }],
    });
    const response = await handleLocalWorkerRequest(
      signedRequest({ action: "claim", schedulerVersion: "v2" }),
      ctx,
    );
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.job.keyword, "기존 다음 키워드");
    assert.deepEqual(body.job.claims.map((claim) => claim.trackerId), [SECOND_TRACKER_ID]);
  });
});

test("cycle claim returns the new first keyword and groups its cross-agency trackers", async () => {
  await withWorkerEnv(async () => {
    const leaseStartedAt = new Date(Date.now() - 60_000).toISOString();
    const leaseUntil = new Date(Date.now() + 35 * 60_000).toISOString();
    let cycleArgs = null;
    const ctx = {
      supabaseAdmin: {
        async rpc(name, args) {
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          if (name === "mi_touch_naver_shopping_worker_lane") return { data: true, error: null };
          if (name === "mi_report_naver_shopping_worker_progress") return { data: true, error: null };
          if (name === "mi_claim_naver_shopping_repair_priority") {
            return { data: { status: "empty", priority: "repair", claims: [] }, error: null };
          }
          if (name === "mi_claim_naver_shopping_rank_lookup_job") return { data: [], error: null };
          assert.equal(name, "mi_claim_naver_shopping_cycle_keyword");
          cycleArgs = args;
          return {
            data: {
              cycleId: CYCLE_ID,
              status: "claimed",
              priority: "new",
              keyword: "신규 키워드",
              limit: 50,
              claims: [
                {
                  tracker_id: TRACKER_ID,
                  agency_code: "agency-a",
                  lease_started_at: leaseStartedAt,
                  lease_until: leaseUntil,
                },
                {
                  tracker_id: SECOND_TRACKER_ID,
                  agency_code: "agency-b",
                  lease_started_at: leaseStartedAt,
                  lease_until: leaseUntil,
                },
              ],
            },
            error: null,
          };
        },
        from() { throw new Error("cycle_claim_must_be_atomic_in_database"); },
      },
    };
    const response = await handleLocalWorkerRequest(signedRequest({
      action: "claim",
      schedulerVersion: "v2",
    }), ctx);
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.job.keyword, "신규 키워드");
    assert.equal(body.job.limit, 300);
    assert.deepEqual(body.job.claims.map((claim) => claim.trackerId), [TRACKER_ID, SECOND_TRACKER_ID]);
    assert.deepEqual(cycleArgs, {
      p_worker_id: WORKER_ID,
      p_lane_token: LANE_TOKEN,
      p_run_id: RUN_ID,
      p_run_trigger: "rank-catch-up",
      p_probe_tracker_id: null,
      p_lease_seconds: 35 * 60,
    });
  });
});

test("cycle claim remains single-winner under concurrent signed requests", async () => {
  await withWorkerEnv(async () => {
    const leaseStartedAt = new Date(Date.now() - 60_000).toISOString();
    const leaseUntil = new Date(Date.now() + 35 * 60_000).toISOString();
    let claimed = false;
    let claimCalls = 0;
    const ctx = {
      supabaseAdmin: {
        async rpc(name) {
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          if (name === "mi_touch_naver_shopping_worker_lane") return { data: true, error: null };
          if (name === "mi_report_naver_shopping_worker_progress") return { data: true, error: null };
          if (name === "mi_claim_naver_shopping_repair_priority") {
            return { data: { status: "empty", priority: "repair", claims: [] }, error: null };
          }
          assert.equal(name, "mi_claim_naver_shopping_cycle_keyword");
          claimCalls += 1;
          if (claimed) return { data: { status: "waiting" }, error: null };
          claimed = true;
          return {
            data: {
              cycleId: CYCLE_ID,
              status: "claimed",
              priority: "normal",
              keyword: "순환 키워드",
              claims: [{
                trackerId: TRACKER_ID,
                leaseStartedAt,
                leaseUntil,
              }],
            },
            error: null,
          };
        },
      },
    };
    const responses = await Promise.all([
      handleLocalWorkerRequest(signedRequest({ action: "claim", schedulerVersion: "v2" }), ctx),
      handleLocalWorkerRequest(signedRequest({ action: "claim", schedulerVersion: "v2" }), ctx),
    ]);
    const bodies = await Promise.all(responses.map((response) => response.json()));
    assert.deepEqual(responses.map((response) => response.status), [200, 200]);
    assert.equal(bodies.filter((body) => body.job?.claims?.length === 1).length, 1);
    assert.equal(bodies.filter((body) => body.job === null).length, 1);
    assert.equal(claimCalls, 2);
  });
});

test("cycle claim fails closed on an expired lease instead of weakening the 300 contract", async () => {
  await withWorkerEnv(async () => {
    const ctx = {
      supabaseAdmin: {
        async rpc(name) {
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          if (name === "mi_touch_naver_shopping_worker_lane") return { data: true, error: null };
          if (name === "mi_report_naver_shopping_worker_progress") return { data: true, error: null };
          if (name === "mi_claim_naver_shopping_repair_priority") {
            return { data: { status: "empty", priority: "repair", claims: [] }, error: null };
          }
          assert.equal(name, "mi_claim_naver_shopping_cycle_keyword");
          return {
            data: {
              cycleId: CYCLE_ID,
              status: "claimed",
              priority: "normal",
              keyword: "만료 키워드",
              limit: 300,
              claims: [{
                trackerId: TRACKER_ID,
                leaseStartedAt: new Date(Date.now() - 10 * 60_000).toISOString(),
                leaseUntil: new Date(Date.now() - 60_000).toISOString(),
              }],
            },
            error: null,
          };
        },
      },
    };
    const response = await handleLocalWorkerRequest(
      signedRequest({ action: "claim", schedulerVersion: "v2" }),
      ctx,
    );
    assert.equal(response.status, 503);
    assert.equal((await response.json()).code, "LOCAL_WORKER_CYCLE_INVALID");
  });
});

test("active cycle waiting never lets an interactive lookup bypass tracker order", async () => {
  await withWorkerEnv(async () => {
    const calls = [];
    const ctx = {
      supabaseAdmin: {
        async rpc(name) {
          calls.push(name);
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          if (name === "mi_touch_naver_shopping_worker_lane") return { data: true, error: null };
          if (name === "mi_report_naver_shopping_worker_progress") return { data: true, error: null };
          if (name === "mi_claim_naver_shopping_repair_priority") {
            return { data: { status: "empty", priority: "repair", claims: [] }, error: null };
          }
          if (name === "mi_claim_naver_shopping_cycle_keyword") {
            return { data: { status: "waiting" }, error: null };
          }
          throw new Error("lookup_must_not_bypass_active_cycle");
        },
      },
    };
    const response = await handleLocalWorkerRequest(
      signedRequest({ action: "claim", schedulerVersion: "v2" }),
      ctx,
    );
    assert.equal(response.status, 200);
    assert.equal((await response.json()).job, null);
    assert.equal(calls.includes("mi_claim_naver_shopping_rank_lookup_job"), false);
  });
});

test("a completed cycle permits one bounded lookup claim", async () => {
  await withWorkerEnv(async () => {
    const leaseStartedAt = new Date(Date.now() - 60_000).toISOString();
    const leaseUntil = new Date(Date.now() + 35 * 60_000).toISOString();
    const calls = [];
    let lookupArgs = null;
    const ctx = {
      supabaseAdmin: {
        async rpc(name, args) {
          calls.push(name);
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          if (name === "mi_touch_naver_shopping_worker_lane") return { data: true, error: null };
          if (name === "mi_report_naver_shopping_worker_progress") return { data: true, error: null };
          if (name === "mi_claim_naver_shopping_repair_priority") {
            return { data: { status: "empty", priority: "repair", claims: [] }, error: null };
          }
          if (name === "mi_claim_naver_shopping_cycle_keyword") {
            return { data: { status: "cycle_completed" }, error: null };
          }
          assert.equal(name, "mi_claim_naver_shopping_rank_lookup_job");
          lookupArgs = args;
          return {
            data: [{
              id: TRACKER_ID,
              keyword: "즉시 조회",
              lease_started_at: leaseStartedAt,
              lease_until: leaseUntil,
            }],
            error: null,
          };
        },
      },
    };
    const response = await handleLocalWorkerRequest(
      signedRequest({ action: "claim", schedulerVersion: "v2" }),
      ctx,
    );
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.job.kind, "lookup");
    assert.equal(body.job.claims.length, 1);
    assert.deepEqual(calls.slice(-2), [
      "mi_claim_naver_shopping_cycle_keyword",
      "mi_claim_naver_shopping_rank_lookup_job",
    ]);
    assert.deepEqual(lookupArgs, {
      p_worker_id: WORKER_ID,
      p_lane_token: LANE_TOKEN,
      p_run_id: RUN_ID,
      p_run_trigger: "rank-catch-up",
      p_lease_seconds: 35 * 60,
    });
  });
});

test("probe cycle never falls through to an unrelated lookup", async () => {
  await withWorkerEnv(async () => {
    const calls = [];
    const ctx = {
      supabaseAdmin: {
        async rpc(name) {
          calls.push(name);
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          if (name === "mi_touch_naver_shopping_worker_lane") return { data: true, error: null };
          if (name === "mi_report_naver_shopping_worker_progress") return { data: true, error: null };
          if (name === "mi_claim_naver_shopping_cycle_keyword") {
            return { data: { status: "no_cycle" }, error: null };
          }
          throw new Error("probe_must_not_claim_lookup");
        },
      },
    };
    const response = await handleLocalWorkerRequest(signedRequest({
      action: "claim",
      schedulerVersion: "v2",
      probeTrackerId: TRACKER_ID,
    }), ctx);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).job, null);
    assert.equal(calls.includes("mi_claim_naver_shopping_rank_lookup_job"), false);
  });
});

test("automatic recovery checks account priority first, then falls through once to cycle only when inactive", async () => {
  await withWorkerEnv(async () => {
    const calls = [];
    let repairArgs = null;
    const ctx = {
      supabaseAdmin: {
        async rpc(name, args) {
          calls.push(name);
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          if (name === "mi_touch_naver_shopping_worker_lane") return { data: true, error: null };
          if (name === "mi_report_naver_shopping_worker_progress") return { data: true, error: null };
          if (name === "mi_claim_naver_shopping_repair_priority") {
            repairArgs = args;
            return {
              data: {
                status: "empty", priority: "repair", claims: [], accountPriority: false,
              },
              error: null,
            };
          }
          if (name === "mi_claim_naver_shopping_cycle_keyword") {
            return { data: { status: "no_cycle" }, error: null };
          }
          throw new Error("auto_recovery_must_not_claim_lookup");
        },
      },
    };
    const response = await handleLocalWorkerRequest(signedRequest({
      action: "claim",
      schedulerVersion: "v2",
      autoRecovery: true,
    }), ctx);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).job, null);
    assert.deepEqual(repairArgs, {
      p_worker_id: WORKER_ID,
      p_lane_token: LANE_TOKEN,
      p_run_id: RUN_ID,
      p_run_trigger: "rank-catch-up",
      p_lease_seconds: 35 * 60,
      p_account_only: true,
    });
    assert.deepEqual(calls.slice(-2), [
      "mi_claim_naver_shopping_repair_priority",
      "mi_claim_naver_shopping_cycle_keyword",
    ]);
    assert.equal(calls.includes("mi_claim_naver_shopping_rank_lookup_job"), false);
  });
});

test("automatic recovery uses one active account member as the bounded probe", async () => {
  await withWorkerEnv(async () => {
    const leaseStartedAt = new Date(Date.now() - 60_000).toISOString();
    const leaseUntil = new Date(Date.now() + 35 * 60_000).toISOString();
    const calls = [];
    const ctx = {
      supabaseAdmin: {
        async rpc(name, args) {
          calls.push(name);
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          if (name === "mi_touch_naver_shopping_worker_lane") return { data: true, error: null };
          if (name === "mi_report_naver_shopping_worker_progress") return { data: true, error: null };
          assert.equal(name, "mi_claim_naver_shopping_repair_priority");
          assert.equal(args.p_account_only, true);
          assert.equal(args.p_run_trigger, "rank-catch-up");
          return {
            data: {
              status: "claimed",
              priority: "repair",
              accountPriority: true,
              cycleId: CYCLE_ID,
              requestId: REPAIR_REQUEST_ID,
              position: 1,
              keyword: "mml 계정 키워드",
              claims: [{ trackerId: TRACKER_ID, leaseStartedAt, leaseUntil }],
            },
            error: null,
          };
        },
        from() { throw new Error("auto_recovery_account_probe_must_not_query_tracker"); },
      },
    };
    const response = await handleLocalWorkerRequest(signedRequest({
      action: "claim",
      schedulerVersion: "v2",
      autoRecovery: true,
    }), ctx);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).job.keyword, "mml 계정 키워드");
    assert.equal(calls.includes("mi_claim_naver_shopping_cycle_keyword"), false);
    assert.equal(calls.includes("mi_claim_naver_shopping_rank_lookup_job"), false);
  });
});

test("probe claims its exact tracker without opening or consuming a normal cycle", async () => {
  await withWorkerEnv(async () => {
    const leaseStartedAt = new Date(Date.now() - 60_000).toISOString();
    const leaseUntil = new Date(Date.now() + 35 * 60_000).toISOString();
    let claimArgs = null;
    const calls = [];
    const ctx = cycleClaimContext({
      cycleId: null,
      status: "claimed",
      priority: "probe",
      keyword: "남자팬티",
      claims: [{ trackerId: TRACKER_ID, leaseStartedAt, leaseUntil }],
    }, (args) => { claimArgs = args; }, (name) => { calls.push(name); });
    const response = await handleLocalWorkerRequest(signedRequest({
      action: "claim",
      schedulerVersion: "v2",
      probeTrackerId: TRACKER_ID,
    }), ctx);
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.job.keyword, "남자팬티");
    assert.deepEqual(body.job.claims.map((claim) => claim.trackerId), [TRACKER_ID]);
    assert.equal(claimArgs.p_probe_tracker_id, TRACKER_ID);
    assert.equal(calls.includes("mi_claim_naver_shopping_repair_priority"), false);
  });
});

test("legacy v1 scheduler fails closed without querying or claiming a tracker", async () => {
  await withWorkerEnv(async () => {
    const calls = [];
    const ctx = {
      supabaseAdmin: {
        async rpc(name) {
          calls.push(name);
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          if (name === "mi_touch_naver_shopping_worker_lane") return { data: true, error: null };
          if (name === "mi_report_naver_shopping_worker_progress") return { data: true, error: null };
          throw new Error("legacy_scheduler_must_not_claim");
        },
        from() { throw new Error("legacy_scheduler_must_not_query"); },
      },
    };
    const response = await handleLocalWorkerRequest(
      signedRequest({ action: "claim", schedulerVersion: "v1" }),
      ctx,
    );
    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, "LOCAL_WORKER_SCHEDULER_VERSION_STALE");
    assert.deepEqual(calls, [
      "mi_consume_naver_shopping_worker_nonce",
      "mi_touch_naver_shopping_worker_lane",
    ]);
  });
});

test("central collector delegates deterministic ordering, quarantine and grouping to the cycle RPC", () => {
  const source = fs.readFileSync(new URL("./naver-shopping-local-worker.mjs", import.meta.url), "utf8");
  const repairStart = source.indexOf("async function claimRepairPriority");
  const cycleStart = source.indexOf("async function claimCycleKeyword");
  const cycleEnd = source.indexOf("async function loadClaimTrackers");
  const repairSource = source.slice(repairStart, cycleStart);
  const cycleSource = source.slice(cycleStart, cycleEnd);
  assert.ok(repairStart >= 0 && cycleStart > repairStart && cycleEnd > cycleStart);
  assert.match(repairSource, /mi_claim_naver_shopping_repair_priority/u);
  assert.match(repairSource, /p_run_trigger: control\.runTrigger/u);
  assert.match(repairSource, /priority !== "repair"/u);
  assert.match(repairSource, /raw tracker payload[\s\S]*discarded/u);
  assert.match(repairSource, /validateLocalWorkerJob\(job, \{ requireActiveLease: true/u);
  assert.doesNotMatch(repairSource, /next_check_at|sort_order|scheduler_cycle_cursor/u);
  assert.match(cycleSource, /mi_claim_naver_shopping_cycle_keyword/u);
  assert.match(cycleSource, /p_worker_id: control\.workerId/u);
  assert.match(cycleSource, /p_lane_token: control\.laneToken/u);
  assert.match(cycleSource, /p_run_id: control\.runId/u);
  assert.match(cycleSource, /p_run_trigger: control\.runTrigger/u);
  assert.match(cycleSource, /p_probe_tracker_id/u);
  assert.match(cycleSource, /p_lease_seconds: WORKER_COLLECTION_LEASE_SECONDS/u);
  assert.match(cycleSource, /validateLocalWorkerJob\(job, \{ requireActiveLease: true/u);
  assert.doesNotMatch(cycleSource, /\.from\("naver_rank_trackers"\)/u);
  assert.doesNotMatch(cycleSource, /next_check_at|sort_order|worker_quarantined_until/u);
  assert.match(source, /body\.schedulerVersion === "v2"/u);
  assert.match(source, /LOCAL_WORKER_SCHEDULER_VERSION_STALE/u);
});

test("signed manual queue opens one idempotent cycle without rewriting tracker order or due time", async () => {
  await withWorkerEnv(async () => {
    const rpcCalls = [];
    const cycleId = "423e4567-e89b-42d3-a456-426614174000";
    const cycleStartedAt = new Date().toISOString();
    let queueCount = 0;
    const ctx = {
      supabaseAdmin: {
        async rpc(name, args) {
          rpcCalls.push([name, args]);
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          if (name === "mi_touch_naver_shopping_worker_lane") return { data: true, error: null };
          if (name === "mi_report_naver_shopping_worker_progress") return { data: true, error: null };
          assert.equal(name, "mi_queue_naver_shopping_cycle");
          queueCount += 1;
          return {
            data: {
              status: "active",
              cycle_id: cycleId,
              cycle_started_at: cycleStartedAt,
              started: queueCount === 1,
              total: 3,
              remaining: 2,
              processing: 1,
            },
            error: null,
          };
        },
        from() { throw new Error("queue_cycle_must_not_rewrite_trackers"); },
      },
    };

    const firstResponse = await handleLocalWorkerRequest(
      signedRequest({ action: "queue-all-active-trackers" }),
      ctx,
    );
    const secondResponse = await handleLocalWorkerRequest(
      signedRequest({ action: "queue-all-active-trackers" }),
      ctx,
    );
    const body = await firstResponse.json();
    const repeatedBody = await secondResponse.json();
    assert.equal(firstResponse.status, 200);
    assert.equal(secondResponse.status, 200);
    assert.deepEqual({
      total: body.total,
      queued: body.queued,
      alreadyQueued: body.alreadyQueued,
      alreadyProcessing: body.alreadyProcessing,
    }, { total: 3, queued: 2, alreadyQueued: 0, alreadyProcessing: 1 });
    assert.deepEqual({
      total: repeatedBody.total,
      queued: repeatedBody.queued,
      alreadyQueued: repeatedBody.alreadyQueued,
      alreadyProcessing: repeatedBody.alreadyProcessing,
    }, { total: 3, queued: 0, alreadyQueued: 2, alreadyProcessing: 1 });
    assert.equal(body.cycleId, cycleId);
    assert.equal(repeatedBody.cycleId, cycleId);
    assert.equal(rpcCalls.filter(([name]) => name === "mi_queue_naver_shopping_cycle").length, 2);
    assert.deepEqual(
      rpcCalls.find(([name]) => name === "mi_queue_naver_shopping_cycle")[1],
      {
        p_worker_id: WORKER_ID,
        p_lane_token: LANE_TOKEN,
        p_run_id: RUN_ID,
        p_run_trigger: "rank-catch-up",
      },
    );
    assert.equal(JSON.stringify(rpcCalls).includes("next_check_at"), false);
    assert.equal(JSON.stringify(rpcCalls).includes("sort_order"), false);
    assert.equal(Object.hasOwn(body, "trackerIds"), false);
    assert.equal(Object.hasOwn(repeatedBody, "trackerIds"), false);
  });
});

test("signed queue reports an empty tracker set without inventing a cycle", async () => {
  await withWorkerEnv(async () => {
    const ctx = {
      supabaseAdmin: {
        async rpc(name) {
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          if (name === "mi_touch_naver_shopping_worker_lane") return { data: true, error: null };
          if (name === "mi_report_naver_shopping_worker_progress") return { data: true, error: null };
          assert.equal(name, "mi_queue_naver_shopping_cycle");
          return { data: {
            status: "empty",
            cycleId: null,
            cycleStartedAt: null,
            started: false,
            total: 0,
            remaining: 0,
            processing: 0,
          }, error: null };
        },
      },
    };
    const response = await handleLocalWorkerRequest(
      signedRequest({ action: "queue-all-active-trackers" }),
      ctx,
    );
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      ok: true,
      total: 0,
      queued: 0,
      alreadyQueued: 0,
      alreadyProcessing: 0,
      cycleId: null,
      cycleStartedAt: null,
    });
  });
});

test("signed non-catch-up queue preserves account priority waiting without inventing counts", async () => {
  await withWorkerEnv(async () => {
    let queueArgs = null;
    const ctx = {
      supabaseAdmin: {
        async rpc(name, args) {
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          if (name === "mi_touch_naver_shopping_worker_lane") return { data: true, error: null };
          if (name === "mi_report_naver_shopping_worker_progress") return { data: true, error: null };
          assert.equal(name, "mi_queue_naver_shopping_cycle");
          queueArgs = args;
          return {
            data: {
              status: "waiting",
              reason: "account_priority_active",
              cycleId: null,
              cycleStartedAt: null,
              started: false,
              total: 0,
              remaining: 0,
              processing: 0,
            },
            error: null,
          };
        },
      },
    };
    const response = await handleLocalWorkerRequest(
      signedRequest({ action: "queue-all-active-trackers", runTrigger: "rank-remote" }),
      ctx,
    );
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      ok: true,
      total: 0,
      queued: 0,
      alreadyQueued: 0,
      alreadyProcessing: 0,
      cycleId: null,
      cycleStartedAt: null,
      waiting: true,
      reason: "account_priority_active",
    });
    assert.deepEqual(queueArgs, {
      p_worker_id: WORKER_ID,
      p_lane_token: LANE_TOKEN,
      p_run_id: RUN_ID,
      p_run_trigger: "rank-remote",
    });
  });
});

test("signed queue accepts only the bounded expiry-reconciled waiting reason", async (t) => {
  await withWorkerEnv(async () => {
    for (const scenario of [
      { reason: "account_priority_expiry_reconciled", expectedStatus: 200 },
      { reason: "unexpected_wait_reason", expectedStatus: 503 },
    ]) {
      await t.test(scenario.reason, async () => {
        const ctx = {
          supabaseAdmin: {
            async rpc(name) {
              if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
              if (name === "mi_touch_naver_shopping_worker_lane") return { data: true, error: null };
              assert.equal(name, "mi_queue_naver_shopping_cycle");
              return {
                data: {
                  status: "waiting",
                  reason: scenario.reason,
                  cycleId: null,
                  cycleStartedAt: null,
                  started: false,
                  total: 0,
                  remaining: 0,
                  processing: 0,
                },
                error: null,
              };
            },
          },
        };
        const response = await handleLocalWorkerRequest(
          signedRequest({ action: "queue-all-active-trackers" }),
          ctx,
        );
        assert.equal(response.status, scenario.expectedStatus);
        const body = await response.json();
        if (scenario.expectedStatus === 200) {
          assert.equal(body.waiting, true);
          assert.equal(body.reason, "account_priority_expiry_reconciled");
          assert.equal(body.queued, 0);
        } else {
          assert.equal(body.code, "LOCAL_WORKER_CYCLE_INVALID");
        }
      });
    }
  });
});

test("claims an interactive lookup only after the tracker cycle completes and stores its strict 300 result", async () => {
  await withWorkerEnv(async () => {
    const {
      databaseLeaseStartedAt,
      databaseLeaseUntil,
      normalizedLeaseStartedAt,
      normalizedLeaseUntil,
    } = microsecondLeaseFixture();
    const rawLookupJob = {
      kind: "lookup",
      keyword: "온열찜질기",
      limit: 300,
      claims: [{
        lookupJobId: TRACKER_ID,
        leaseStartedAt: databaseLeaseStartedAt,
        leaseUntil: databaseLeaseUntil,
      }],
    };
    const claimCtx = {
      supabaseAdmin: {
        async rpc(name) {
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          if (name === "mi_touch_naver_shopping_worker_lane") return { data: true, error: null };
          if (name === "mi_report_naver_shopping_worker_progress") return { data: true, error: null };
          if (name === "mi_claim_naver_shopping_repair_priority") {
            return { data: { status: "empty", priority: "repair", claims: [] }, error: null };
          }
          if (name === "mi_claim_naver_shopping_cycle_keyword") {
            return { data: { status: "cycle_completed" }, error: null };
          }
          assert.equal(name, "mi_claim_naver_shopping_rank_lookup_job");
          return {
            data: [{
              id: TRACKER_ID,
              keyword: "온열찜질기",
              lease_started_at: databaseLeaseStartedAt,
              lease_until: databaseLeaseUntil,
            }],
            error: null,
          };
        },
        from() { throw new Error("periodic_tracker_should_not_be_claimed"); },
      },
    };
    const claimResponse = await handleLocalWorkerRequest(
      signedRequest({ action: "claim", schedulerVersion: "v2" }),
      claimCtx,
    );
    assert.equal(claimResponse.status, 200);
    const claimedPayload = await claimResponse.json();
    assert.deepEqual(claimedPayload.job, rawLookupJob);
    const lookupJob = validateLocalWorkerJob(claimedPayload.job);
    assert.equal(lookupJob.claims[0].leaseStartedAt, normalizedLeaseStartedAt);
    assert.equal(lookupJob.claims[0].leaseUntil, normalizedLeaseUntil);

    let completeArgs = null;
    const submitCtx = {
      supabaseAdmin: {
        async rpc(name, args) {
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          assert.equal(name, "mi_complete_naver_shopping_rank_lookup_job");
          completeArgs = args;
          return { data: "committed", error: null };
        },
        from(table) {
          assert.equal(table, "naver_shopping_rank_lookup_jobs");
          const query = {
            select() { return query; },
            eq() { return query; },
            async maybeSingle() {
              return {
                data: {
                  id: TRACKER_ID,
                  keyword: "온열찜질기",
                  product_url: "https://smartstore.naver.com/example/products/2000000011",
                  product_id: "2000000011",
                  target_catalog_id: null,
                  mall_name: "예시몰",
                  product_title: "온열찜질기 11",
                  max_rank: 300,
                  status: "processing",
                  processing_started_at: databaseLeaseStartedAt,
                  processing_until: databaseLeaseUntil,
                },
                error: null,
              };
            },
          };
          return query;
        },
      },
    };
    const submitResponse = await handleLocalWorkerRequest(signedRequest({
      action: "submit",
      job: lookupJob,
      window: completeWindow(),
    }), submitCtx);
    const submitPayload = await submitResponse.json();
    assert.equal(submitResponse.status, 200);
    assert.equal(submitPayload.committedCount, 1);
    assert.equal(completeArgs.p_job_id, TRACKER_ID);
    assert.equal(completeArgs.p_lease_started_at, normalizedLeaseStartedAt);
    assert.equal(completeArgs.p_result.result.rank, 11);
    assert.equal(completeArgs.p_result.result.checkedCount, 300);
  });
});

test("normalizes a microsecond lookup claim before the failure RPC round trip", async () => {
  await withWorkerEnv(async () => {
    const {
      databaseLeaseStartedAt,
      databaseLeaseUntil,
      normalizedLeaseStartedAt,
    } = microsecondLeaseFixture();
    const claimCtx = {
      supabaseAdmin: {
        async rpc(name) {
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          if (name === "mi_touch_naver_shopping_worker_lane") return { data: true, error: null };
          if (name === "mi_report_naver_shopping_worker_progress") return { data: true, error: null };
          if (name === "mi_claim_naver_shopping_repair_priority") {
            return { data: { status: "empty", priority: "repair", claims: [] }, error: null };
          }
          if (name === "mi_claim_naver_shopping_cycle_keyword") {
            return { data: { status: "cycle_completed" }, error: null };
          }
          assert.equal(name, "mi_claim_naver_shopping_rank_lookup_job");
          return {
            data: [{
              id: TRACKER_ID,
              keyword: "온열찜질기",
              lease_started_at: databaseLeaseStartedAt,
              lease_until: databaseLeaseUntil,
            }],
            error: null,
          };
        },
        from() { throw new Error("periodic_tracker_should_not_be_claimed"); },
      },
    };
    const claimResponse = await handleLocalWorkerRequest(
      signedRequest({ action: "claim", schedulerVersion: "v2" }),
      claimCtx,
    );
    assert.equal(claimResponse.status, 200);
    const job = validateLocalWorkerJob((await claimResponse.json()).job);
    assert.equal(job.claims[0].leaseStartedAt, normalizedLeaseStartedAt);

    let failArgs = null;
    const failCtx = {
      supabaseAdmin: {
        async rpc(name, args) {
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          assert.equal(name, "mi_fail_naver_shopping_rank_lookup_job");
          failArgs = args;
          return { data: true, error: null };
        },
      },
    };
    const failResponse = await handleLocalWorkerRequest(signedRequest({
      action: "fail",
      job,
      errorCode: "provider_partial_window:299_300",
    }), failCtx);
    assert.equal(failResponse.status, 200);
    assert.equal((await failResponse.json()).releasedCount, 1);
    assert.equal(failArgs.p_job_id, TRACKER_ID);
    assert.equal(failArgs.p_lease_started_at, normalizedLeaseStartedAt);
  });
});

test("atomic cycle claim fails closed without attempting a legacy compensating release", async () => {
  await withWorkerEnv(async () => {
    const calls = [];
    const ctx = {
      supabaseAdmin: {
        async rpc(name) {
          calls.push(name);
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          if (name === "mi_touch_naver_shopping_worker_lane") return { data: true, error: null };
          if (name === "mi_report_naver_shopping_worker_progress") return { data: true, error: null };
          if (name === "mi_claim_naver_shopping_repair_priority") {
            return { data: { status: "empty", priority: "repair", claims: [] }, error: null };
          }
          assert.equal(name, "mi_claim_naver_shopping_cycle_keyword");
          return { data: null, error: { message: "atomic_claim_failed" } };
        },
        from() { throw new Error("legacy_claim_query_must_not_run"); },
      },
    };
    const response = await handleLocalWorkerRequest(
      signedRequest({ action: "claim", schedulerVersion: "v2" }),
      ctx,
    );
    assert.equal(response.status, 503);
    assert.equal((await response.json()).code, "LOCAL_WORKER_CYCLE_UNAVAILABLE");
    assert.equal(calls.includes("mi_fail_naver_shopping_worker_claim"), false);
  });
});

test("submits one strict 300 window at the shared signed-worker clock skew", async () => {
  await withWorkerEnv(async () => {
    const row = tracker();
    const workerNowMs = Date.now() + (LOCAL_WORKER_MAX_CLOCK_SKEW_SECONDS - 1) * 1000;
    const window = {
      ...completeWindow(),
      collectedAt: new Date(workerNowMs).toISOString(),
    };
    const job = {
      keyword: row.keyword,
      limit: 300,
      claims: [{
        trackerId: row.id,
        leaseStartedAt: row.processing_started_at,
        leaseUntil: row.processing_until,
      }],
    };
    let commitArgs = null;
    const ctx = {
      supabaseAdmin: {
        async rpc(name, args) {
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          if (name === "mi_load_naver_shopping_worker_catalog_history") return { data: [], error: null };
          assert.equal(name, "mi_commit_naver_shopping_worker_result");
          commitArgs = args;
          return { data: { status: "committed", snapshotId: crypto.randomUUID() }, error: null };
        },
        from(table) {
          if (table === "naver_rank_trackers") return resolvingQuery({ data: [row], error: null });
          if (table === "naver_rank_snapshots") return resolvingQuery({ data: [], error: null });
          throw new Error(`unexpected table ${table}`);
        },
      },
    };
    const response = await handleLocalWorkerRequest(
      signedRequest({ action: "submit", job, window }, { nowMs: workerNowMs }),
      ctx,
    );
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.committedCount, 1);
    assert.deepEqual(body.claimResults, [{ claimId: row.id, status: "committed" }]);
    assert.equal(commitArgs.p_collection_id, window.collectionId);
    assert.equal(commitArgs.p_checked_at, window.collectedAt);
    assert.equal(commitArgs.p_snapshot.checked_count, 300);
    assert.equal(commitArgs.p_snapshot.matched, true);
    assert.equal(commitArgs.p_snapshot.rank, 11);
    assert.equal(commitArgs.p_snapshot.item.rankPolicy, "organic_only");
    assert.equal(commitArgs.p_snapshot.item.adExcluded, true);
  });
});

test("commits the isolated stable finite canary only through an exact catalog seller-product relationship", async () => {
  await withWorkerEnv(async () => {
    const row = tracker({
      id: FINITE_CANARY_TRACKER_ID,
      keyword: FINITE_CANARY_KEYWORD,
      product_id: FINITE_CANARY_SELLER_PRODUCT_ID,
      product_url: `https://smartstore.naver.com/ishell/products/${FINITE_CANARY_SELLER_PRODUCT_ID}`,
      product_title: FINITE_CANARY_KEYWORD,
    });
    const window = stableFiniteParentWindow();
    const job = {
      keyword: row.keyword,
      limit: 300,
      claims: [{
        trackerId: row.id,
        leaseStartedAt: row.processing_started_at,
        leaseUntil: row.processing_until,
      }],
    };
    let finiteCommitArgs = null;
    const ctx = {
      supabaseAdmin: {
        async rpc(name, args) {
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          if (name === "mi_load_naver_shopping_worker_catalog_history") return { data: [], error: null };
          assert.equal(name, "mi_commit_naver_shopping_finite_worker_result");
          finiteCommitArgs = args;
          return { data: { status: "committed", snapshotId: crypto.randomUUID() }, error: null };
        },
        from(table) {
          if (table === "naver_rank_trackers") return resolvingQuery({ data: [row], error: null });
          if (table === "naver_rank_snapshots") return resolvingQuery({ data: [], error: null });
          throw new Error(`unexpected table ${table}`);
        },
      },
    };

    const response = await handleLocalWorkerRequest(
      signedRequest({ action: "submit", job, window }),
      ctx,
    );
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.committedCount, 1);
    assert.equal(body.finiteCommittedCount, 1);
    assert.equal(finiteCommitArgs.p_tracker_id, FINITE_CANARY_TRACKER_ID);
    assert.equal(finiteCommitArgs.p_snapshot.checked_count, 93);
    assert.equal(finiteCommitArgs.p_snapshot.rank, 9);
    assert.equal(finiteCommitArgs.p_snapshot.item.finiteWindowProofVersion, STABLE_FINITE_WINDOW_PROOF_VERSION);
    assert.equal(finiteCommitArgs.p_snapshot.item.trackingRankSource, "related_catalog");
    assert.equal(finiteCommitArgs.p_snapshot.item.relatedCatalogProductId, FINITE_CANARY_PARENT_CATALOG_ID);
    assert.equal(finiteCommitArgs.p_snapshot.item.relatedCatalogRelationBasis, "catalog_seller_product_id");
    assert.equal(JSON.stringify(finiteCommitArgs.p_snapshot).includes("finite-capture-0001"), false);
    assert.equal(JSON.stringify(finiteCommitArgs.p_snapshot).includes(window.finiteWindowProof.passDigests[0]), false);
  });
});

test("prefers the exact catalog seller-product parent at rank 9 over an unrelated rank 1 model inference", async () => {
  await withWorkerEnv(async () => {
    const row = tracker({
      id: FINITE_CANARY_TRACKER_ID,
      keyword: FINITE_CANARY_KEYWORD,
      product_id: FINITE_CANARY_SELLER_PRODUCT_ID,
      product_url: `https://smartstore.naver.com/ishell/products/${FINITE_CANARY_SELLER_PRODUCT_ID}`,
      product_title: FINITE_CANARY_KEYWORD,
    });
    const job = {
      keyword: row.keyword,
      limit: 300,
      claims: [{
        trackerId: row.id,
        leaseStartedAt: row.processing_started_at,
        leaseUntil: row.processing_until,
      }],
    };
    let finiteCommitArgs = null;
    const ctx = {
      supabaseAdmin: {
        async rpc(name, args) {
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          if (name === "mi_load_naver_shopping_worker_catalog_history") return { data: [], error: null };
          assert.equal(name, "mi_commit_naver_shopping_finite_worker_result");
          finiteCommitArgs = args;
          return { data: { status: "committed", snapshotId: crypto.randomUUID() }, error: null };
        },
        from(table) {
          if (table === "naver_rank_trackers") return resolvingQuery({ data: [row], error: null });
          if (table === "naver_rank_snapshots") return resolvingQuery({ data: [], error: null });
          throw new Error(`unexpected table ${table}`);
        },
      },
    };

    const response = await handleLocalWorkerRequest(
      signedRequest({
        action: "submit",
        job,
        window: stableFiniteParentWindow({ competingInferredCatalog: true }),
      }),
      ctx,
    );

    assert.equal(response.status, 200);
    assert.equal((await response.json()).finiteCommittedCount, 1);
    assert.equal(finiteCommitArgs.p_snapshot.rank, 9);
    assert.equal(finiteCommitArgs.p_snapshot.item.relatedCatalogProductId, FINITE_CANARY_PARENT_CATALOG_ID);
    assert.equal(finiteCommitArgs.p_snapshot.item.relatedCatalogRelationBasis, "catalog_seller_product_id");
  });
});

test("records a same-title same-thumbnail catalog as not found when the exact seller-product relationship id differs", async () => {
  await withWorkerEnv(async () => {
    const row = tracker({
      id: FINITE_CANARY_TRACKER_ID,
      keyword: FINITE_CANARY_KEYWORD,
      product_id: FINITE_CANARY_SELLER_PRODUCT_ID,
      product_url: `https://smartstore.naver.com/ishell/products/${FINITE_CANARY_SELLER_PRODUCT_ID}`,
      product_title: FINITE_CANARY_KEYWORD,
    });
    const job = {
      keyword: row.keyword,
      limit: 300,
      claims: [{
        trackerId: row.id,
        leaseStartedAt: row.processing_started_at,
        leaseUntil: row.processing_until,
      }],
    };
    let finiteCommitArgs = null;
    const ctx = {
      supabaseAdmin: {
        async rpc(name, args) {
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          if (name === "mi_load_naver_shopping_worker_catalog_history") return { data: [], error: null };
          assert.equal(name, "mi_commit_naver_shopping_finite_worker_result");
          finiteCommitArgs = args;
          return { data: { status: "committed", snapshotId: crypto.randomUUID() }, error: null };
        },
        from(table) {
          if (table === "naver_rank_trackers") return resolvingQuery({ data: [row], error: null });
          if (table === "naver_rank_snapshots") return resolvingQuery({ data: [], error: null });
          throw new Error(`unexpected table ${table}`);
        },
      },
    };

    const response = await handleLocalWorkerRequest(
      signedRequest({
        action: "submit",
        job,
        window: stableFiniteParentWindow({ relatedSellerProductId: "99999999999" }),
      }),
      ctx,
    );

    // The market is fully proven and the tracked seller product is absent from
    // every card, so the truthful finite outcome is "not found" — never an
    // inferred parent rank from shared titles or thumbnails.
    assert.equal(response.status, 200);
    assert.equal((await response.json()).finiteCommittedCount, 1);
    assert.equal(finiteCommitArgs.p_snapshot.matched, false);
    assert.equal(finiteCommitArgs.p_snapshot.rank, null);
    assert.equal(finiteCommitArgs.p_snapshot.item.trackingRankSource, "not_found");
    assert.equal(finiteCommitArgs.p_snapshot.item.relatedCatalogProductId, null);
  });
});

test("strict 300 ignores a same-title same-model same-thumbnail parent without the exact seller relationship", async () => {
  await withWorkerEnv(async () => {
    const row = tracker({
      id: FINITE_CANARY_TRACKER_ID,
      keyword: FINITE_CANARY_KEYWORD,
      product_id: FINITE_CANARY_SELLER_PRODUCT_ID,
      product_url: `https://smartstore.naver.com/ishell/products/${FINITE_CANARY_SELLER_PRODUCT_ID}`,
      product_title: FINITE_CANARY_KEYWORD,
    });
    const job = {
      keyword: row.keyword,
      limit: 300,
      claims: [{
        trackerId: row.id,
        leaseStartedAt: row.processing_started_at,
        leaseUntil: row.processing_until,
      }],
    };
    let commitArgs = null;
    const ctx = {
      supabaseAdmin: {
        async rpc(name, args) {
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          if (name === "mi_load_naver_shopping_worker_catalog_history") return { data: [], error: null };
          assert.equal(name, "mi_commit_naver_shopping_worker_result");
          commitArgs = args;
          return { data: { status: "committed", snapshotId: crypto.randomUUID() }, error: null };
        },
        from(table) {
          if (table === "naver_rank_trackers") return resolvingQuery({ data: [row], error: null });
          if (table === "naver_rank_snapshots") return resolvingQuery({ data: [], error: null });
          throw new Error(`unexpected table ${table}`);
        },
      },
    };

    const response = await handleLocalWorkerRequest(signedRequest({
      action: "submit",
      job,
      window: strictParentWindow({ relatedSellerProductId: "99999999999" }),
    }), ctx);

    assert.equal(response.status, 200);
    assert.equal((await response.json()).committedCount, 1);
    assert.equal(commitArgs.p_snapshot.rank, 9);
    assert.equal(commitArgs.p_snapshot.item.trackingRankSource, "exact_product");
    assert.notEqual(commitArgs.p_snapshot.item.relatedCatalogRelationBasis, "model_brand_category");
    assert.notEqual(commitArgs.p_snapshot.item.relatedCatalogRelationBasis, "keyword_brand_category");
  });
});

test("strict 300 accepts the parent only when catalogSellerProductIds contains the exact seller id", async () => {
  await withWorkerEnv(async () => {
    const row = tracker({
      id: FINITE_CANARY_TRACKER_ID,
      keyword: FINITE_CANARY_KEYWORD,
      product_id: FINITE_CANARY_SELLER_PRODUCT_ID,
      product_url: `https://smartstore.naver.com/ishell/products/${FINITE_CANARY_SELLER_PRODUCT_ID}`,
      product_title: FINITE_CANARY_KEYWORD,
    });
    const job = {
      keyword: row.keyword,
      limit: 300,
      claims: [{
        trackerId: row.id,
        leaseStartedAt: row.processing_started_at,
        leaseUntil: row.processing_until,
      }],
    };
    let commitArgs = null;
    const ctx = {
      supabaseAdmin: {
        async rpc(name, args) {
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          if (name === "mi_load_naver_shopping_worker_catalog_history") return { data: [], error: null };
          assert.equal(name, "mi_commit_naver_shopping_worker_result");
          commitArgs = args;
          return { data: { status: "committed", snapshotId: crypto.randomUUID() }, error: null };
        },
        from(table) {
          if (table === "naver_rank_trackers") return resolvingQuery({ data: [row], error: null });
          if (table === "naver_rank_snapshots") return resolvingQuery({ data: [], error: null });
          throw new Error(`unexpected table ${table}`);
        },
      },
    };

    const response = await handleLocalWorkerRequest(signedRequest({
      action: "submit",
      job,
      window: strictParentWindow(),
    }), ctx);

    assert.equal(response.status, 200);
    assert.equal((await response.json()).committedCount, 1);
    assert.equal(commitArgs.p_snapshot.rank, 1);
    assert.equal(commitArgs.p_snapshot.item.trackingRankSource, "related_catalog");
    assert.equal(commitArgs.p_snapshot.item.relatedCatalogProductId, FINITE_CANARY_PARENT_CATALOG_ID);
    assert.equal(commitArgs.p_snapshot.item.relatedCatalogRelationBasis, "catalog_seller_product_id");
    assert.deepEqual(commitArgs.p_snapshot.item.catalogSellerProductIds, [FINITE_CANARY_SELLER_PRODUCT_ID]);
  });
});

test("strict 300 rejects inferred parent rank for every seller tracker, not only the finite canary", async () => {
  await withWorkerEnv(async () => {
    const sellerProductId = "14444444444";
    const parentCatalogId = "58888888888";
    const row = tracker({
      id: TRACKER_ID,
      keyword: "비캐니 차량용 거치대",
      product_id: sellerProductId,
      product_url: `https://smartstore.naver.com/example/products/${sellerProductId}`,
      product_title: "비캐니 차량용 거치대 X2000",
    });
    const job = {
      keyword: row.keyword,
      limit: 300,
      claims: [{
        trackerId: row.id,
        leaseStartedAt: row.processing_started_at,
        leaseUntil: row.processing_until,
      }],
    };
    let commitArgs = null;
    const ctx = {
      supabaseAdmin: {
        async rpc(name, args) {
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          if (name === "mi_load_naver_shopping_worker_catalog_history") return { data: [], error: null };
          assert.equal(name, "mi_commit_naver_shopping_worker_result");
          commitArgs = args;
          return { data: { status: "committed", snapshotId: crypto.randomUUID() }, error: null };
        },
        from(table) {
          assert.equal(table, "naver_rank_trackers");
          return resolvingQuery({ data: [row], error: null });
        },
      },
    };

    const response = await handleLocalWorkerRequest(signedRequest({
      action: "submit",
      job,
      window: strictParentWindow({
        keyword: row.keyword,
        sellerProductId,
        parentCatalogId,
        relatedSellerProductId: "15555555555",
        sharedTitle: row.product_title,
      }),
    }), ctx);

    assert.equal(response.status, 200);
    assert.equal(commitArgs.p_snapshot.rank, 9);
    assert.equal(commitArgs.p_snapshot.item.trackingRankSource, "exact_product");
    assert.equal(commitArgs.p_snapshot.item.relatedCatalogRank, null);
  });
});

test("strict 300 accepts a directly linked parent for a non-canary seller tracker", async () => {
  await withWorkerEnv(async () => {
    const sellerProductId = "14444444444";
    const parentCatalogId = "58888888888";
    const row = tracker({
      id: TRACKER_ID,
      keyword: "비캐니 차량용 거치대",
      product_id: sellerProductId,
      product_url: `https://smartstore.naver.com/example/products/${sellerProductId}`,
      product_title: "비캐니 차량용 거치대 X2000",
    });
    const job = {
      keyword: row.keyword,
      limit: 300,
      claims: [{
        trackerId: row.id,
        leaseStartedAt: row.processing_started_at,
        leaseUntil: row.processing_until,
      }],
    };
    let commitArgs = null;
    const ctx = {
      supabaseAdmin: {
        async rpc(name, args) {
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          if (name === "mi_load_naver_shopping_worker_catalog_history") return { data: [], error: null };
          assert.equal(name, "mi_commit_naver_shopping_worker_result");
          commitArgs = args;
          return { data: { status: "committed", snapshotId: crypto.randomUUID() }, error: null };
        },
        from(table) {
          assert.equal(table, "naver_rank_trackers");
          return resolvingQuery({ data: [row], error: null });
        },
      },
    };

    const response = await handleLocalWorkerRequest(signedRequest({
      action: "submit",
      job,
      window: strictParentWindow({
        keyword: row.keyword,
        sellerProductId,
        parentCatalogId,
        sharedTitle: row.product_title,
      }),
    }), ctx);

    assert.equal(response.status, 200);
    assert.equal(commitArgs.p_snapshot.rank, 1);
    assert.equal(commitArgs.p_snapshot.item.trackingRankSource, "related_catalog");
    assert.equal(commitArgs.p_snapshot.item.relatedCatalogProductId, parentCatalogId);
    assert.equal(commitArgs.p_snapshot.item.relatedCatalogRelationBasis, "catalog_seller_product_id");
    assert.deepEqual(commitArgs.p_snapshot.item.catalogSellerProductIds, [sellerProductId]);
  });
});

test("strict 300 accepts a directly linked parent listing 300 sellers and rejects 301", async (t) => {
  // 301 seller ids fail the trusted-window contract itself, which the handler
  // reports as one generic request failure without reaching any commit.
  for (const [sellerCount, expectedStatus] of [[300, 200], [301, 500]]) {
    await t.test(`${sellerCount} sellers`, async () => {
      await withWorkerEnv(async () => {
        const sellerProductId = "14444444444";
        const parentCatalogId = "58888888888";
        const row = tracker({
          id: TRACKER_ID,
          keyword: "비캐니 차량용 거치대",
          product_id: sellerProductId,
          product_url: `https://smartstore.naver.com/example/products/${sellerProductId}`,
          product_title: "비캐니 차량용 거치대 X2000",
        });
        const job = {
          keyword: row.keyword,
          limit: 300,
          claims: [{
            trackerId: row.id,
            leaseStartedAt: row.processing_started_at,
            leaseUntil: row.processing_until,
          }],
        };
        let commitArgs = null;
        const ctx = {
          supabaseAdmin: {
            async rpc(name, args) {
              if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
              if (name === "mi_load_naver_shopping_worker_catalog_history") return { data: [], error: null };
              assert.equal(name, "mi_commit_naver_shopping_worker_result");
              commitArgs = args;
              return { data: { status: "committed", snapshotId: crypto.randomUUID() }, error: null };
            },
            from(table) {
              assert.equal(table, "naver_rank_trackers");
              return resolvingQuery({ data: [row], error: null });
            },
          },
        };
        const catalogSellerProductIds = [
          ...Array.from({ length: sellerCount - 1 }, (_, index) => String(20000000000 + index)),
          sellerProductId,
        ];

        const response = await handleLocalWorkerRequest(signedRequest({
          action: "submit",
          job,
          window: strictParentWindow({
            keyword: row.keyword,
            sellerProductId,
            parentCatalogId,
            catalogSellerProductIds,
            sharedTitle: row.product_title,
          }),
        }), ctx);

        assert.equal(response.status, expectedStatus);
        if (expectedStatus === 200) {
          assert.equal(commitArgs.p_snapshot.rank, 1);
          assert.equal(commitArgs.p_snapshot.item.trackingRankSource, "related_catalog");
          assert.equal(commitArgs.p_snapshot.item.catalogSellerProductIds.length, 300);
        } else {
          assert.equal((await response.json()).code, "LOCAL_WORKER_REQUEST_FAILED");
          assert.equal(commitArgs, null);
        }
      });
    });
  }
});

test("commits an ordinary tracker's stable finite window through its exact seller product", async () => {
  await withWorkerEnv(async () => {
    const row = tracker();
    const window = stableFiniteExactWindow();
    const job = {
      keyword: row.keyword,
      limit: 300,
      claims: [{
        trackerId: row.id,
        leaseStartedAt: row.processing_started_at,
        leaseUntil: row.processing_until,
      }],
    };
    let finiteCommitArgs = null;
    const ctx = {
      supabaseAdmin: {
        async rpc(name, args) {
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          if (name === "mi_load_naver_shopping_worker_catalog_history") return { data: [], error: null };
          assert.equal(name, "mi_commit_naver_shopping_finite_worker_result");
          finiteCommitArgs = args;
          return { data: { status: "committed", snapshotId: crypto.randomUUID() }, error: null };
        },
        from(table) {
          if (table === "naver_rank_trackers") return resolvingQuery({ data: [row], error: null });
          if (table === "naver_rank_snapshots") return resolvingQuery({ data: [], error: null });
          throw new Error(`unexpected table ${table}`);
        },
      },
    };

    const response = await handleLocalWorkerRequest(
      signedRequest({ action: "submit", job, window }),
      ctx,
    );
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.committedCount, 1);
    assert.equal(body.finiteCommittedCount, 1);
    assert.equal(finiteCommitArgs.p_tracker_id, TRACKER_ID);
    assert.equal(finiteCommitArgs.p_snapshot.checked_count, 27);
    assert.equal(finiteCommitArgs.p_snapshot.total, 27);
    assert.equal(finiteCommitArgs.p_snapshot.matched, true);
    assert.equal(finiteCommitArgs.p_snapshot.rank, 11);
    assert.equal(finiteCommitArgs.p_snapshot.item.trackingRankSource, "exact_product");
    assert.equal(finiteCommitArgs.p_snapshot.item.finiteWindowProofVersion, STABLE_FINITE_WINDOW_PROOF_VERSION);
    assert.equal(finiteCommitArgs.p_snapshot.item.sourceExhausted, true);
    assert.equal(finiteCommitArgs.p_snapshot.item.finiteMarketTotal, 27);
    assert.equal(finiteCommitArgs.p_snapshot.item.atomicSuccessEligible, false);
    assert.equal(finiteCommitArgs.p_snapshot.item.relatedCatalogProductId, null);
    assert.equal(JSON.stringify(finiteCommitArgs.p_snapshot).includes("finite-capture-0001"), false);
  });
});

test("commits a not-found stable finite window with a null rank instead of failing the match", async () => {
  await withWorkerEnv(async () => {
    const row = tracker();
    const window = stableFiniteExactWindow({ sellerOffset: 100 });
    const job = {
      keyword: row.keyword,
      limit: 300,
      claims: [{
        trackerId: row.id,
        leaseStartedAt: row.processing_started_at,
        leaseUntil: row.processing_until,
      }],
    };
    let finiteCommitArgs = null;
    const ctx = {
      supabaseAdmin: {
        async rpc(name, args) {
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          if (name === "mi_load_naver_shopping_worker_catalog_history") return { data: [], error: null };
          assert.equal(name, "mi_commit_naver_shopping_finite_worker_result");
          finiteCommitArgs = args;
          return { data: { status: "committed", snapshotId: crypto.randomUUID() }, error: null };
        },
        from(table) {
          if (table === "naver_rank_trackers") return resolvingQuery({ data: [row], error: null });
          if (table === "naver_rank_snapshots") return resolvingQuery({ data: [], error: null });
          throw new Error(`unexpected table ${table}`);
        },
      },
    };

    const response = await handleLocalWorkerRequest(
      signedRequest({ action: "submit", job, window }),
      ctx,
    );
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.committedCount, 1);
    assert.equal(body.finiteCommittedCount, 1);
    assert.equal(finiteCommitArgs.p_snapshot.checked_count, 27);
    assert.equal(finiteCommitArgs.p_snapshot.total, 27);
    assert.equal(finiteCommitArgs.p_snapshot.matched, false);
    assert.equal(finiteCommitArgs.p_snapshot.rank, null);
    assert.equal(finiteCommitArgs.p_snapshot.page, null);
    assert.equal(finiteCommitArgs.p_snapshot.position, null);
    assert.equal(finiteCommitArgs.p_snapshot.item.trackingRankSource, "not_found");
    assert.equal(finiteCommitArgs.p_snapshot.item.finiteWindowProofVersion, STABLE_FINITE_WINDOW_PROOF_VERSION);
    assert.equal(finiteCommitArgs.p_snapshot.item.sourceExhausted, true);
    assert.equal(finiteCommitArgs.p_snapshot.item.finiteMarketTotal, 27);
    assert.equal(finiteCommitArgs.p_snapshot.item.atomicSuccessEligible, false);
    assert.equal(finiteCommitArgs.p_snapshot.top_items.every((item) => item.isOrganic && !item.isAd), true);
  });
});

test("never commits a stable finite window for a lookup job", async () => {
  await withWorkerEnv(async () => {
    const lookupJobId = "623e4567-e89b-42d3-a456-426614174000";
    const leaseStartedAt = new Date(Date.now() - 60_000).toISOString();
    const job = {
      kind: "lookup",
      keyword: "온열찜질기",
      limit: 300,
      claims: [{
        lookupJobId,
        leaseStartedAt,
        leaseUntil: new Date(Date.now() + 30 * 60_000).toISOString(),
      }],
    };
    let commitCalled = false;
    const ctx = {
      supabaseAdmin: {
        async rpc(name) {
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          commitCalled = true;
          return { data: null, error: null };
        },
        from() {
          commitCalled = true;
          return resolvingQuery({ data: [], error: null });
        },
      },
    };

    const response = await handleLocalWorkerRequest(
      signedRequest({ action: "submit", job, window: stableFiniteExactWindow() }),
      ctx,
    );

    // The strict-window contract rejects the finite window for a lookup before
    // any database read; the handler reports it as a generic request failure.
    assert.equal(response.status, 500);
    assert.equal((await response.json()).code, "LOCAL_WORKER_REQUEST_FAILED");
    assert.equal(commitCalled, false);
  });
});

test("reconciles an ordinary tracker's finite commit from its exact snapshot and ledger shape", async (t) => {
  await withWorkerEnv(async () => {
    const row = tracker({ processing_started_at: null, processing_until: null });
    const job = {
      keyword: row.keyword,
      limit: 300,
      claims: [{
        trackerId: row.id,
        leaseStartedAt: new Date(Date.now() - 60_000).toISOString(),
        leaseUntil: new Date(Date.now() + 30 * 60_000).toISOString(),
      }],
    };
    const collectionId = `pw-chrome-${Date.now()}-finite-general-reconcile`;
    const baseItem = {
      finiteWindowProofVersion: STABLE_FINITE_WINDOW_PROOF_VERSION,
      sourceExhausted: true,
      finiteMarketTotal: 27,
      atomicSuccessEligible: false,
      rankPolicy: "organic_only",
      adExcluded: true,
      rankEvidence: "naver_shopping_organic_list",
      collectionId,
    };
    const exactSnapshot = {
      tracker_id: row.id,
      collection_id: collectionId,
      checked_count: 27,
      total: 27,
      source: "naver_shopping_results_collector",
      matched: true,
      rank: 11,
      top_items: [{ isOrganic: true, isAd: false }],
      item: { ...baseItem, trackingRankSource: "exact_product", isOrganic: true, isAd: false },
    };
    const notFoundSnapshot = {
      ...exactSnapshot,
      matched: false,
      rank: null,
      item: { ...baseItem, trackingRankSource: "not_found" },
    };
    const claim = {
      event_type: "tracker_claimed",
      claim_id: FINITE_CLAIM_ID,
      run_id: RUN_ID,
      worker_id: WORKER_ID,
      tracker_id: row.id,
      lease_started_at: job.claims[0].leaseStartedAt,
    };
    const ledger = (details) => ({
      event_type: "finite_window_committed",
      claim_id: FINITE_CLAIM_ID,
      run_id: RUN_ID,
      worker_id: WORKER_ID,
      tracker_id: row.id,
      lease_started_at: job.claims[0].leaseStartedAt,
      collection_id: collectionId,
      checked_count: 27,
      details: {
        source: "naver_shopping_results_collector",
        finiteWindowProofVersion: STABLE_FINITE_WINDOW_PROOF_VERSION,
        sourceExhausted: true,
        marketTotal: 27,
        atomicSuccessEligible: false,
        ...details,
      },
    });
    for (const scenario of [
      {
        name: "exact product snapshot with its exact ledger",
        snapshot: exactSnapshot,
        ledger: [claim, ledger({ matched: true, rank: 11 })],
        expectedFiniteCount: 1,
      },
      {
        name: "not-found snapshot with a rankless ledger",
        snapshot: notFoundSnapshot,
        ledger: [claim, ledger({ matched: false })],
        expectedFiniteCount: 1,
      },
      {
        name: "not-found snapshot with a ledger that claims a rank",
        snapshot: notFoundSnapshot,
        ledger: [claim, ledger({ matched: false, rank: 11 })],
        expectedFiniteCount: 0,
      },
      {
        name: "exact product ledger that carries a catalog relation basis",
        snapshot: exactSnapshot,
        ledger: [claim, ledger({ matched: true, rank: 11, relationBasis: "catalog_seller_product_id" })],
        expectedFiniteCount: 0,
      },
      {
        name: "matched snapshot without organic evidence",
        snapshot: { ...exactSnapshot, item: { ...exactSnapshot.item, isOrganic: undefined } },
        ledger: [claim, ledger({ matched: true, rank: 11 })],
        expectedFiniteCount: 0,
      },
    ]) {
      await t.test(scenario.name, async () => {
        const ctx = {
          supabaseAdmin: {
            async rpc(name) {
              assert.equal(name, "mi_consume_naver_shopping_worker_nonce");
              return { data: true, error: null };
            },
            from(table) {
              if (table === "naver_rank_snapshots") {
                return resolvingQuery({ data: [scenario.snapshot], error: null });
              }
              if (table === "naver_shopping_scheduler_events") {
                return resolvingQuery({ data: scenario.ledger, error: null });
              }
              if (table === "naver_rank_trackers") {
                return resolvingQuery({ data: [row], error: null });
              }
              throw new Error(`unexpected table ${table}`);
            },
          },
        };

        const response = await handleLocalWorkerRequest(signedRequest({
          action: "reconcile-submit",
          job,
          collectionId,
        }), ctx);
        const body = await response.json();

        assert.equal(response.status, 200);
        assert.equal(body.alreadyCommittedCount, 1);
        assert.equal(body.finiteCommittedCount, scenario.expectedFiniteCount);
      });
    }
  });
});

test("persists only the verified stable proof version in the snapshot evidence", async () => {
  await withWorkerEnv(async () => {
    const row = tracker();
    const window = completeWindow();
    window.items = window.items.map((item) => ({ ...item, productType: 2 }));
    window.items[40] = {
      ...window.items[40],
      sellerProductId: window.items[0].sellerProductId,
      link: window.items[0].link,
    };
    const passDigest = stableWindowDigest(window.items, { keyword: window.keyword });
    window.crossPageProof = {
      version: "stable-full-window-v1",
      passCount: 2,
      pageCount: 8,
      pageSize: 40,
      captureIds: ["capture-pass-0001", "capture-pass-0002"],
      passDigests: [passDigest, passDigest],
      collisionDigest: stableCollisionDigest(window.items),
    };
    const job = {
      keyword: row.keyword,
      limit: 300,
      claims: [{
        trackerId: row.id,
        leaseStartedAt: row.processing_started_at,
        leaseUntil: row.processing_until,
      }],
    };
    let snapshot = null;
    const ctx = {
      supabaseAdmin: {
        async rpc(name, args) {
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          if (name === "mi_load_naver_shopping_worker_catalog_history") return { data: [], error: null };
          assert.equal(name, "mi_commit_naver_shopping_worker_result");
          snapshot = args.p_snapshot;
          return { data: { status: "committed", snapshotId: crypto.randomUUID() }, error: null };
        },
        from(table) {
          if (table === "naver_rank_trackers") return resolvingQuery({ data: [row], error: null });
          if (table === "naver_rank_snapshots") return resolvingQuery({ data: [], error: null });
          throw new Error(`unexpected table ${table}`);
        },
      },
    };
    const response = await handleLocalWorkerRequest(
      signedRequest({ action: "submit", job, window }),
      ctx,
    );
    assert.equal(response.status, 200);
    assert.equal(snapshot.item.crossPageProofVersion, "stable-full-window-v1");
    assert.equal("crossPageProof" in snapshot.item, false);
    assert.equal(JSON.stringify(snapshot).includes("capture-pass-0001"), false);
    assert.equal(JSON.stringify(snapshot).includes(passDigest), false);
  });
});

test("submits nine same-keyword agency claims while loading catalog history in 8 plus 1 chunks", async () => {
  await withWorkerEnv(async () => {
    const rows = Array.from({ length: 9 }, (_, index) => tracker({
      id: `923e4567-e89b-42d3-a456-42661417400${index + 1}`,
      agency_code: `agency-${index + 1}`,
      keyword: index % 2 === 0 ? "온열찜질기" : " 온열 찜질기 ",
    }));
    const job = {
      keyword: rows[0].keyword,
      limit: 300,
      claims: rows.map((row) => ({
        trackerId: row.id,
        leaseStartedAt: row.processing_started_at,
        leaseUntil: row.processing_until,
      })),
    };
    const historyBatchSizes = [];
    let commitCount = 0;
    const ctx = {
      supabaseAdmin: {
        async rpc(name, args) {
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          if (name === "mi_load_naver_shopping_worker_catalog_history") {
            historyBatchSizes.push(args.p_tracker_ids.length);
            return { data: [], error: null };
          }
          assert.equal(name, "mi_commit_naver_shopping_worker_result");
          commitCount += 1;
          return { data: { status: "committed", snapshotId: crypto.randomUUID() }, error: null };
        },
        from(table) {
          assert.equal(table, "naver_rank_trackers");
          return resolvingQuery({ data: rows, error: null });
        },
      },
    };
    const response = await handleLocalWorkerRequest(signedRequest({
      action: "submit",
      job,
      window: completeWindow(),
    }), ctx);
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.committedCount, 9);
    assert.equal(commitCount, 9);
    assert.deepEqual(historyBatchSizes, [8, 1]);
  });
});

test("maps a tracker-load pre-loop Supabase error to a zero-progress submit partial", async () => {
  await withWorkerEnv(async () => {
    const row = tracker();
    const job = {
      keyword: row.keyword,
      limit: 300,
      claims: [{
        trackerId: row.id,
        leaseStartedAt: row.processing_started_at,
        leaseUntil: row.processing_until,
      }],
    };
    const rawError = {
      code: "42P01",
      message: "relation private_rank_table does not exist",
      details: "SELECT secret FROM private_rank_table",
      stack: "private database stack",
    };
    const ctx = {
      supabaseAdmin: {
        async rpc(name) {
          assert.equal(name, "mi_consume_naver_shopping_worker_nonce");
          return { data: true, error: null };
        },
        from(table) {
          assert.equal(table, "naver_rank_trackers");
          return resolvingQuery({ data: null, error: rawError });
        },
      },
    };

    const response = await handleLocalWorkerRequest(signedRequest({
      action: "submit",
      job,
      window: completeWindow(),
    }), ctx);
    assertZeroProgressSubmitPartial(response, await response.json());
  });
});

test("maps a catalog-load pre-loop Supabase error to a zero-progress submit partial", async () => {
  await withWorkerEnv(async () => {
    const row = tracker();
    const job = {
      keyword: row.keyword,
      limit: 300,
      claims: [{
        trackerId: row.id,
        leaseStartedAt: row.processing_started_at,
        leaseUntil: row.processing_until,
      }],
    };
    const rawError = {
      code: "42P01",
      message: "relation private_rank_table does not exist",
      details: "SELECT secret FROM private_rank_table",
      stack: "private database stack",
    };
    const ctx = {
      supabaseAdmin: {
        async rpc(name) {
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          assert.equal(name, "mi_load_naver_shopping_worker_catalog_history");
          return { data: null, error: rawError };
        },
        from(table) {
          assert.equal(table, "naver_rank_trackers");
          return resolvingQuery({ data: [row], error: null });
        },
      },
    };

    const response = await handleLocalWorkerRequest(signedRequest({
      action: "submit",
      job,
      window: completeWindow(),
    }), ctx);
    assertZeroProgressSubmitPartial(response, await response.json());
  });
});

test("maps a lookup-load pre-loop Supabase error to a zero-progress submit partial", async () => {
  await withWorkerEnv(async () => {
    const row = tracker();
    const lookupJobId = "123e4567-e89b-42d3-a456-426614174010";
    const job = {
      kind: "lookup",
      keyword: row.keyword,
      limit: 300,
      claims: [{
        lookupJobId,
        leaseStartedAt: row.processing_started_at,
        leaseUntil: row.processing_until,
      }],
    };
    const rawError = {
      code: "42P01",
      message: "relation private_rank_table does not exist",
      details: "SELECT secret FROM private_rank_table",
      stack: "private database stack",
    };
    const ctx = {
      supabaseAdmin: {
        async rpc(name) {
          assert.equal(name, "mi_consume_naver_shopping_worker_nonce");
          return { data: true, error: null };
        },
        from(table) {
          assert.equal(table, "naver_shopping_rank_lookup_jobs");
          const query = {
            select() { return query; },
            eq() { return query; },
            async maybeSingle() { return { data: null, error: rawError }; },
          };
          return query;
        },
      },
    };

    const response = await handleLocalWorkerRequest(signedRequest({
      action: "submit",
      job,
      window: completeWindow(),
    }), ctx);
    assertZeroProgressSubmitPartial(response, await response.json());
  });
});

test("bulk-loads continuity once, avoids external metadata fetches and reports partial commits", async () => {
  await withWorkerEnv(async () => {
    const first = tracker();
    const second = tracker({
      id: SECOND_TRACKER_ID,
      product_id: "2000000012",
      product_url: "https://smartstore.naver.com/example/products/2000000012",
      product_title: "온열찜질기 12",
    });
    const window = completeWindow();
    const job = {
      keyword: first.keyword,
      limit: 300,
      claims: [first, second].map((row) => ({
        trackerId: row.id,
        leaseStartedAt: row.processing_started_at,
        leaseUntil: row.processing_until,
      })),
    };
    let snapshotQueryCount = 0;
    let commitCount = 0;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => {
      throw new Error("unexpected_external_metadata_fetch");
    };
    try {
      const ctx = {
        supabaseAdmin: {
          async rpc(name) {
            if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
            if (name === "mi_load_naver_shopping_worker_catalog_history") {
              snapshotQueryCount += 1;
              return { data: [], error: null };
            }
            assert.equal(name, "mi_commit_naver_shopping_worker_result");
            commitCount += 1;
            if (commitCount === 1) {
              return { data: { status: "committed", snapshotId: crypto.randomUUID() }, error: null };
            }
            return {
              data: null,
              error: {
                code: "42P01",
                message: "relation private_rank_table does not exist",
                details: "SELECT secret FROM private_rank_table",
                stack: "private database stack",
              },
            };
          },
          from(table) {
            if (table === "naver_rank_trackers") return resolvingQuery({ data: [first, second], error: null });
            throw new Error(`unexpected table ${table}`);
          },
        },
      };
      const response = await handleLocalWorkerRequest(signedRequest({ action: "submit", job, window }), ctx);
      const body = await response.json();
      assert.equal(response.status, 409);
      assert.equal(body.ok, false);
      assert.equal(body.code, "LOCAL_WORKER_SUBMIT_PARTIAL");
      assert.equal(body.partial.causeCode, "LOCAL_WORKER_COMMIT_UNAVAILABLE");
      assert.equal(body.partial.committedCount, 1);
      assert.equal(body.partial.processedCount, 1);
      assert.deepEqual(body.partial.claimResults, [{ claimId: first.id, status: "committed" }]);
      assert.equal(JSON.stringify(body).includes("42P01"), false);
      assert.equal(JSON.stringify(body).includes("private_rank_table"), false);
      assert.equal(JSON.stringify(body).includes("private database stack"), false);
      assert.equal(snapshotQueryCount, 1);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

test("reports an allowlisted invalid-commit cause without changing partial claim accounting", async () => {
  await withWorkerEnv(async () => {
    const first = tracker();
    const second = tracker({
      id: SECOND_TRACKER_ID,
      product_id: "2000000012",
      product_url: "https://smartstore.naver.com/example/products/2000000012",
      product_title: "온열찜질기 12",
    });
    const job = {
      keyword: first.keyword,
      limit: 300,
      claims: [first, second].map((row) => ({
        trackerId: row.id,
        leaseStartedAt: row.processing_started_at,
        leaseUntil: row.processing_until,
      })),
    };
    let commitCount = 0;
    const ctx = {
      supabaseAdmin: {
        async rpc(name) {
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          if (name === "mi_load_naver_shopping_worker_catalog_history") {
            return { data: [], error: null };
          }
          assert.equal(name, "mi_commit_naver_shopping_worker_result");
          commitCount += 1;
          return commitCount === 1
            ? { data: { status: "committed", snapshotId: crypto.randomUUID() }, error: null }
            : { data: { status: "unexpected_internal_status" }, error: null };
        },
        from(table) {
          assert.equal(table, "naver_rank_trackers");
          return resolvingQuery({ data: [first, second], error: null });
        },
      },
    };

    const response = await handleLocalWorkerRequest(signedRequest({
      action: "submit",
      job,
      window: completeWindow(),
    }), ctx);
    const body = await response.json();

    assert.equal(response.status, 409);
    assert.equal(body.code, "LOCAL_WORKER_SUBMIT_PARTIAL");
    assert.equal(body.partial.causeCode, "LOCAL_WORKER_COMMIT_INVALID");
    assert.equal(body.partial.committedCount, 1);
    assert.equal(body.partial.alreadyCommittedCount, 0);
    assert.equal(body.partial.leaseLostCount, 0);
    assert.equal(body.partial.collectionConflictCount, 0);
    assert.equal(body.partial.processedCount, 1);
    assert.deepEqual(body.partial.claimResults, [{ claimId: first.id, status: "committed" }]);
  });
});

test("maps allowlisted and unexpected submit exceptions without leaking internals", async () => {
  await withWorkerEnv(async () => {
    const cases = [
      {
        rawCode: "LOCAL_WORKER_MATCH_RESULT_INCOMPLETE",
        expectedCauseCode: "LOCAL_WORKER_MATCH_RESULT_INCOMPLETE",
      },
      {
        rawCode: "UNBOUNDED_INTERNAL_CODE",
        expectedCauseCode: "LOCAL_WORKER_SUBMIT_FAILED",
      },
    ];

    for (const { rawCode, expectedCauseCode } of cases) {
      const first = tracker();
      const second = tracker({
        id: SECOND_TRACKER_ID,
        product_id: "2000000012",
        product_url: "https://smartstore.naver.com/example/products/2000000012",
      });
      const job = {
        keyword: first.keyword,
        limit: 300,
        claims: [first, second].map((row) => ({
          trackerId: row.id,
          leaseStartedAt: row.processing_started_at,
          leaseUntil: row.processing_until,
        })),
      };
      let commitCount = 0;
      const ctx = {
        supabaseAdmin: {
          async rpc(name) {
            if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
            if (name === "mi_load_naver_shopping_worker_catalog_history") return { data: [], error: null };
            assert.equal(name, "mi_commit_naver_shopping_worker_result");
            commitCount += 1;
            if (commitCount === 1) {
              return { data: { status: "committed", snapshotId: crypto.randomUUID() }, error: null };
            }
            const internal = new Error("SELECT api_key FROM private_credentials");
            internal.code = rawCode;
            internal.stack = "secret internal stack";
            throw internal;
          },
          from(table) {
            assert.equal(table, "naver_rank_trackers");
            return resolvingQuery({ data: [first, second], error: null });
          },
        },
      };

      // eslint-disable-next-line no-await-in-loop
      const response = await handleLocalWorkerRequest(signedRequest({
        action: "submit",
        job,
        window: completeWindow(),
      }), ctx);
      // eslint-disable-next-line no-await-in-loop
      const body = await response.json();
      const serialized = JSON.stringify(body);

      assert.equal(response.status, 409);
      assert.equal(body.code, "LOCAL_WORKER_SUBMIT_PARTIAL");
      assert.equal(body.partial.causeCode, expectedCauseCode);
      assert.equal(body.partial.committedCount, 1);
      assert.equal(body.partial.processedCount, 1);
      assert.deepEqual(body.partial.claimResults, [{ claimId: first.id, status: "committed" }]);
      if (expectedCauseCode !== rawCode) assert.equal(serialized.includes(rawCode), false);
      assert.equal(serialized.includes("private_credentials"), false);
      assert.equal(serialized.includes("secret internal stack"), false);
    }
  });
});

test("maps claim, reconciliation and failure Supabase errors to one bounded coordination error", async (t) => {
  await withWorkerEnv(async () => {
    const row = tracker();
    const lookupJobId = "123e4567-e89b-42d3-a456-426614174010";
    const trackerJob = {
      keyword: row.keyword,
      limit: 300,
      claims: [{
        trackerId: row.id,
        leaseStartedAt: row.processing_started_at,
        leaseUntil: row.processing_until,
      }],
    };
    const lookupJob = {
      kind: "lookup",
      keyword: row.keyword,
      limit: 300,
      claims: [{
        lookupJobId,
        leaseStartedAt: row.processing_started_at,
        leaseUntil: row.processing_until,
      }],
    };
    const rawError = {
      code: "42P01",
      message: "database connection failed for private_rank_table",
      details: "SELECT secret FROM private_rank_table",
      stack: "private database stack",
    };
    const collectionId = completeWindow().collectionId;
    const cases = [
      {
        name: "lookup claim",
        payload: { action: "claim", schedulerVersion: "v2" },
        ctx: {
          supabaseAdmin: {
            async rpc(name) {
              if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
              if (name === "mi_touch_naver_shopping_worker_lane") return { data: true, error: null };
          if (name === "mi_report_naver_shopping_worker_progress") return { data: true, error: null };
              if (name === "mi_claim_naver_shopping_repair_priority") {
                return { data: { status: "empty", priority: "repair", claims: [] }, error: null };
              }
              if (name === "mi_claim_naver_shopping_cycle_keyword") {
                return { data: { status: "cycle_completed" }, error: null };
              }
              assert.equal(name, "mi_claim_naver_shopping_rank_lookup_job");
              return { data: null, error: rawError };
            },
          },
        },
      },
      {
        name: "tracker snapshot reconciliation",
        payload: { action: "reconcile-submit", job: trackerJob, collectionId },
        ctx: {
          supabaseAdmin: {
            async rpc(name) {
              assert.equal(name, "mi_consume_naver_shopping_worker_nonce");
              return { data: true, error: null };
            },
            from(table) {
              assert.equal(table, "naver_rank_snapshots");
              return resolvingQuery({ data: null, error: rawError });
            },
          },
        },
      },
      {
        name: "tracker lease reconciliation",
        payload: { action: "reconcile-submit", job: trackerJob, collectionId },
        ctx: {
          supabaseAdmin: {
            async rpc(name) {
              assert.equal(name, "mi_consume_naver_shopping_worker_nonce");
              return { data: true, error: null };
            },
            from(table) {
              if (table === "naver_rank_snapshots") {
                return resolvingQuery({ data: [], error: null });
              }
              assert.equal(table, "naver_rank_trackers");
              return resolvingQuery({ data: null, error: rawError });
            },
          },
        },
      },
      {
        name: "lookup reconciliation",
        payload: { action: "reconcile-submit", job: lookupJob, collectionId },
        ctx: {
          supabaseAdmin: {
            async rpc(name) {
              assert.equal(name, "mi_consume_naver_shopping_worker_nonce");
              return { data: true, error: null };
            },
            from(table) {
              assert.equal(table, "naver_shopping_rank_lookup_jobs");
              return resolvingQuery({ data: null, error: rawError });
            },
          },
        },
      },
      {
        name: "tracker failure release",
        payload: { action: "fail", job: trackerJob, errorCode: "provider_partial_window:92_300" },
        ctx: {
          supabaseAdmin: {
            async rpc(name) {
              if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
              assert.equal(name, "mi_fail_naver_shopping_worker_claim");
              return { data: null, error: rawError };
            },
          },
        },
      },
      {
        name: "lookup failure release",
        payload: { action: "fail", job: lookupJob, errorCode: "provider_partial_window:92_300" },
        ctx: {
          supabaseAdmin: {
            async rpc(name) {
              if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
              assert.equal(name, "mi_fail_naver_shopping_rank_lookup_job");
              return { data: null, error: rawError };
            },
          },
        },
      },
    ];

    for (const testCase of cases) {
      // eslint-disable-next-line no-await-in-loop
      await t.test(testCase.name, async () => {
        const response = await handleLocalWorkerRequest(signedRequest(testCase.payload), testCase.ctx);
        assertBoundedCoordinationUnavailable(response, await response.json());
      });
    }
  });
});

test("reconciles a lost grouped-submit response by exact claim id without rewriting ranks", async () => {
  await withWorkerEnv(async () => {
    const first = tracker();
    const second = tracker({
      id: SECOND_TRACKER_ID,
      processing_started_at: new Date(Date.now() - 45_000).toISOString(),
      processing_until: new Date(Date.now() + 30 * 60_000).toISOString(),
    });
    const third = tracker({
      id: "123e4567-e89b-42d3-a456-426614174002",
      processing_started_at: null,
      processing_until: null,
    });
    const job = {
      keyword: first.keyword,
      limit: 300,
      claims: [first, second, third].map((row) => ({
        trackerId: row.id,
        leaseStartedAt: row.processing_started_at || first.processing_started_at,
        leaseUntil: row.processing_until || first.processing_until,
      })),
    };
    const collectionId = completeWindow().collectionId;
    const rpcCalls = [];
    const ctx = {
      supabaseAdmin: {
        async rpc(name) {
          rpcCalls.push(name);
          assert.equal(name, "mi_consume_naver_shopping_worker_nonce");
          return { data: true, error: null };
        },
        from(table) {
          if (table === "naver_rank_snapshots") {
            return resolvingQuery({
              data: [
                { tracker_id: first.id, collection_id: collectionId },
                { tracker_id: third.id, collection_id: collectionId },
              ],
              error: null,
            });
          }
          if (table === "naver_rank_trackers") {
            return resolvingQuery({ data: [first, second, third], error: null });
          }
          throw new Error(`unexpected table ${table}`);
        },
      },
    };

    const response = await handleLocalWorkerRequest(signedRequest({
      action: "reconcile-submit",
      job,
      collectionId,
    }), ctx);
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.deepEqual(body.claimResults, [
      { claimId: first.id, status: "already_committed" },
      { claimId: second.id, status: "uncommitted" },
      { claimId: third.id, status: "already_committed" },
    ]);
    assert.equal(body.alreadyCommittedCount, 2);
    assert.equal(body.uncommittedCount, 1);
    assert.equal(body.leaseLostCount, 0);
    assert.deepEqual(rpcCalls, ["mi_consume_naver_shopping_worker_nonce"]);
  });
});

test("reconciles finite count only from an exact snapshot plus its exact scheduler ledger", async (t) => {
  await withWorkerEnv(async () => {
    const row = tracker({
      id: FINITE_CANARY_TRACKER_ID,
      keyword: FINITE_CANARY_KEYWORD,
      product_id: FINITE_CANARY_SELLER_PRODUCT_ID,
      processing_started_at: null,
      processing_until: null,
    });
    const job = {
      keyword: FINITE_CANARY_KEYWORD,
      limit: 300,
      claims: [{
        trackerId: row.id,
        leaseStartedAt: new Date(Date.now() - 60_000).toISOString(),
        leaseUntil: new Date(Date.now() + 30 * 60_000).toISOString(),
      }],
    };
    const window = {
      ...stableFiniteParentWindow(),
      collectionId: `pw-chrome-${Date.now()}-finite-reconcile-test`,
    };
    const exactLedger = exactFiniteReconciliationLedger(job, window);
    const exactClaim = exactFiniteReconciliationClaim(job);
    const exactSnapshot = exactFiniteReconciliationSnapshot(row, window);
    for (const scenario of [
      { name: "snapshot only", ledger: [], expectedFiniteCount: 0 },
      {
        name: "legacy finite-looking snapshot is not the full shape",
        snapshot: {
          ...exactSnapshot,
          item: { ...exactSnapshot.item, rankPolicy: undefined },
        },
        ledger: [exactClaim, exactLedger],
        expectedFiniteCount: 0,
      },
      {
        name: "atomic ledger is not finite",
        ledger: [exactClaim, { ...exactLedger, event_type: "tracker_committed", checked_count: 300 }],
        expectedFiniteCount: 0,
      },
      {
        name: "different run is not the same claim",
        ledger: [exactClaim, { ...exactLedger, run_id: "723e4567-e89b-42d3-a456-426614174099" }],
        expectedFiniteCount: 0,
      },
      {
        name: "different claim id is not the same claim",
        ledger: [
          exactClaim,
          { ...exactLedger, claim_id: "823e4567-e89b-42d3-a456-426614174099" },
        ],
        expectedFiniteCount: 0,
      },
      { name: "exact finite ledger", ledger: [exactClaim, exactLedger], expectedFiniteCount: 1 },
    ]) {
      await t.test(scenario.name, async () => {
        let schedulerLedgerReads = 0;
        const ctx = {
          supabaseAdmin: {
            async rpc(name) {
              assert.equal(name, "mi_consume_naver_shopping_worker_nonce");
              return { data: true, error: null };
            },
            from(table) {
              if (table === "naver_rank_snapshots") {
                return resolvingQuery({
                  data: [scenario.snapshot || exactSnapshot],
                  error: null,
                });
              }
              if (table === "naver_shopping_scheduler_events") {
                schedulerLedgerReads += 1;
                return resolvingQuery({ data: scenario.ledger, error: null });
              }
              if (table === "naver_rank_trackers") {
                return resolvingQuery({ data: [row], error: null });
              }
              throw new Error(`unexpected table ${table}`);
            },
          },
        };

        const response = await handleLocalWorkerRequest(signedRequest({
          action: "reconcile-submit",
          job,
          collectionId: window.collectionId,
        }), ctx);
        const body = await response.json();

        assert.equal(response.status, 200);
        assert.equal(body.alreadyCommittedCount, 1);
        assert.equal(body.finiteCommittedCount, scenario.expectedFiniteCount);
        assert.equal(schedulerLedgerReads, 1);
        assert.deepEqual(body.claimResults, [{
          claimId: FINITE_CANARY_TRACKER_ID,
          status: "already_committed",
        }]);
      });
    }
  });
});

test("rejects an invalid reconciliation collection id before any database read", async () => {
  await withWorkerEnv(async () => {
    const row = tracker();
    const job = {
      keyword: row.keyword,
      limit: 300,
      claims: [{
        trackerId: row.id,
        leaseStartedAt: row.processing_started_at,
        leaseUntil: row.processing_until,
      }],
    };
    let databaseRead = false;
    const ctx = {
      supabaseAdmin: {
        async rpc(name) {
          assert.equal(name, "mi_consume_naver_shopping_worker_nonce");
          return { data: true, error: null };
        },
        from() {
          databaseRead = true;
          throw new Error("invalid_collection_must_not_query");
        },
      },
    };

    const response = await handleLocalWorkerRequest(signedRequest({
      action: "reconcile-submit",
      job,
      collectionId: "invalid",
    }), ctx);

    assert.equal(response.status, 400);
    assert.equal((await response.json()).code, "LOCAL_WORKER_COLLECTION_ID_INVALID");
    assert.equal(databaseRead, false);
  });
});

test("reconciles an already-completed lookup without re-running its atomic commit", async () => {
  await withWorkerEnv(async () => {
    const lookupJobId = "623e4567-e89b-42d3-a456-426614174000";
    const collectionId = completeWindow().collectionId;
    const leaseStartedAt = new Date(Date.now() - 60_000).toISOString();
    const job = {
      kind: "lookup",
      keyword: "온열찜질기",
      limit: 300,
      claims: [{
        lookupJobId,
        leaseStartedAt,
        leaseUntil: new Date(Date.now() + 30 * 60_000).toISOString(),
      }],
    };
    const rpcCalls = [];
    const ctx = {
      supabaseAdmin: {
        async rpc(name) {
          rpcCalls.push(name);
          assert.equal(name, "mi_consume_naver_shopping_worker_nonce");
          return { data: true, error: null };
        },
        from(table) {
          assert.equal(table, "naver_shopping_rank_lookup_jobs");
          return resolvingQuery({
            data: [{
              id: lookupJobId,
              status: "completed",
              collection_id: collectionId,
              processing_started_at: null,
            }],
            error: null,
          });
        },
      },
    };

    const response = await handleLocalWorkerRequest(signedRequest({
      action: "reconcile-submit",
      job,
      collectionId,
    }), ctx);
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.deepEqual(body.claimResults, [{ claimId: lookupJobId, status: "already_committed" }]);
    assert.equal(body.alreadyCommittedCount, 1);
    assert.deepEqual(rpcCalls, ["mi_consume_naver_shopping_worker_nonce"]);
  });
});

test("failure uses the lease-only RPC and never sends a rank value", async () => {
  await withWorkerEnv(async () => {
    const row = tracker();
    const job = {
      keyword: row.keyword,
      limit: 300,
      claims: [{ trackerId: row.id, leaseStartedAt: row.processing_started_at, leaseUntil: row.processing_until }],
    };
    let failArgs = null;
    const ctx = {
      supabaseAdmin: {
        async rpc(name, args) {
          if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
          assert.equal(name, "mi_fail_naver_shopping_worker_claim");
          failArgs = args;
          return { data: true, error: null };
        },
      },
    };
    const response = await handleLocalWorkerRequest(signedRequest({
      action: "fail",
      job,
      errorCode: "naver_http_418",
    }), ctx);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).releasedCount, 1);
    assert.equal(Object.hasOwn(failArgs, "current_rank"), false);
  });
});

test("submit reports lost leases and conflicts without treating them as committed", async () => {
  await withWorkerEnv(async () => {
    for (const [status, expectedCode] of [
      ["lease_lost", "LOCAL_WORKER_LEASE_LOST"],
      ["collection_conflict", "LOCAL_WORKER_COLLECTION_CONFLICT"],
    ]) {
      const row = tracker();
      const window = completeWindow();
      const job = {
        keyword: row.keyword,
        limit: 300,
        claims: [{
          trackerId: row.id,
          leaseStartedAt: row.processing_started_at,
          leaseUntil: row.processing_until,
        }],
      };
      const ctx = {
        supabaseAdmin: {
          async rpc(name) {
            if (name === "mi_consume_naver_shopping_worker_nonce") return { data: true, error: null };
            if (name === "mi_load_naver_shopping_worker_catalog_history") return { data: [], error: null };
            assert.equal(name, "mi_commit_naver_shopping_worker_result");
            return { data: { status }, error: null };
          },
          from(table) {
            if (table === "naver_rank_trackers") return resolvingQuery({ data: [row], error: null });
            if (table === "naver_rank_snapshots") return resolvingQuery({ data: [], error: null });
            throw new Error(`unexpected table ${table}`);
          },
        },
      };
      const response = await handleLocalWorkerRequest(signedRequest({ action: "submit", job, window }), ctx);
      const body = await response.json();
      assert.equal(response.status, 200);
      assert.equal(body.ok, true);
      assert.equal(body.processedCount, 1);
      assert.equal(body.committedCount, 0);
      assert.equal(body.leaseLostCount, status === "lease_lost" ? 1 : 0);
      assert.equal(body.collectionConflictCount, status === "collection_conflict" ? 1 : 0);
      assert.ok(expectedCode);
    }
  });
});

test("migration makes nonce consumption and snapshot plus tracker commit service-role only", () => {
  const sql = fs.readFileSync(new URL("../../../supabase/migrations/20260801125959_naver_shopping_local_worker.sql", import.meta.url), "utf8");
  assert.match(sql, /unique index[^;]+tracker_id, collection_id/is);
  assert.match(sql, /index[^;]+naver_shopping_worker_nonces\(created_at\)/is);
  assert.match(sql, /mi_consume_naver_shopping_worker_nonce/);
  assert.match(sql, /mi_load_naver_shopping_worker_catalog_history/);
  assert.match(sql, /cardinality[^;]+between 1 and 8/is);
  assert.match(sql, /cross join lateral[\s\S]+limit least/is);
  assert.match(sql, /mi_commit_naver_shopping_worker_result/);
  assert.match(sql, /grant execute[^;]+to service_role/is);
  const commitBody = sql.slice(
    sql.indexOf("create or replace function public.mi_commit_naver_shopping_worker_result"),
    sql.indexOf("create or replace function public.mi_fail_naver_shopping_worker_claim"),
  );
  assert.ok(commitBody.indexOf("for update") < commitBody.indexOf("where tracker_id = p_tracker_id and collection_id = p_collection_id"));
  assert.match(commitBody, /processing_started_at is null[\s\S]+already_committed/i);
  assert.match(commitBody, /processing_until\s*>\s*clock_timestamp\(\)/i);
  assert.match(commitBody, /collection_conflict/i);
  assert.match(commitBody, /collection_conflict[\s\S]+processing_started_at = null/i);
  const failureBody = sql.slice(sql.indexOf("create or replace function public.mi_fail_naver_shopping_worker_claim"));
  assert.doesNotMatch(failureBody, /current_rank\s*=/i);
});

test("lookup queue migration is isolated, deduplicated and claimed without blocking", () => {
  const sql = fs.readFileSync(new URL("../../../supabase/migrations/20260802161731_naver_shopping_rank_lookup_jobs.sql", import.meta.url), "utf8");
  assert.match(sql, /enable row level security/iu);
  assert.match(sql, /force row level security/iu);
  assert.match(sql, /revoke all on table public\.naver_shopping_rank_lookup_jobs from public, anon, authenticated/iu);
  assert.match(sql, /grant select, insert, update, delete[^;]+service_role/isu);
  assert.match(sql, /unique index[^;]+scope_hash, request_hash[^;]+pending[^;]+processing/isu);
  assert.match(sql, /pg_advisory_xact_lock/iu);
  assert.match(sql, /for update skip locked/iu);
  assert.match(sql, /mi_complete_naver_shopping_rank_lookup_job/iu);
  assert.match(sql, /mi_fail_naver_shopping_rank_lookup_job/iu);
  assert.doesNotMatch(sql, /grant[^;]+to authenticated/iu);
});

test("remote wake migration is atomic and service-role only", () => {
  const sql = fs.readFileSync(new URL(
    "../../../supabase/migrations/20260809113105_naver_shopping_worker_remote_wake.sql",
    import.meta.url,
  ), "utf8");
  assert.match(sql, /enable row level security/iu);
  assert.match(sql, /force row level security/iu);
  assert.match(sql, /revoke all on table public\.naver_shopping_worker_wakes from public, anon, authenticated, service_role/iu);
  assert.match(sql, /grant select, insert, update on table public\.naver_shopping_worker_wakes to service_role/iu);
  assert.match(sql, /security invoker/iu);
  assert.doesNotMatch(sql, /security definer/iu);
  assert.match(sql, /consumed_at is null or consumed_at < requested_at/iu);
  assert.match(sql, /get diagnostics claimed_count = row_count/iu);
  assert.match(sql, /grant execute on function public\.mi_request_naver_shopping_worker_wake\(text\)[\s\S]+to service_role/iu);
  assert.match(sql, /grant execute on function public\.mi_claim_naver_shopping_worker_wake\(\)[\s\S]+to service_role/iu);
  assert.doesNotMatch(sql, /grant[^;]+to (?:anon|authenticated)/iu);
});

test("global worker lane makes Windows primary, Mac standby and access cooldown atomic", () => {
  const sql = fs.readFileSync(new URL(
    "../../../supabase/migrations/20260809203826_naver_shopping_global_worker_lane.sql",
    import.meta.url,
  ), "utf8");
  assert.match(sql, /create table if not exists public\.naver_shopping_worker_coordination/iu);
  assert.match(sql, /enable row level security/iu);
  assert.match(sql, /force row level security/iu);
  assert.match(sql, /revoke all on table public\.naver_shopping_worker_coordination[\s\S]+service_role/iu);
  assert.match(sql, /security invoker/iu);
  assert.doesNotMatch(sql, /security definer/iu);
  assert.match(sql, /normalized_worker_role = 'standby'[\s\S]+primary_seen_at/iu);
  assert.match(sql, /lease_worker_id is distinct from normalized_worker_id/iu);
  assert.match(sql, /mi_touch_naver_shopping_worker_lane/iu);
  assert.match(sql, /mi_release_naver_shopping_worker_lane/iu);
  assert.match(sql, /mi_block_naver_shopping_worker_lane/iu);
  assert.match(sql, /naver_network_restricted'\) then 1800/iu);
  assert.match(sql, /'naver_verification_required'[\s\S]+then 3600/iu);
  assert.match(sql, /grant execute on function public\.mi_claim_naver_shopping_worker_lane[\s\S]+to service_role/iu);
  assert.doesNotMatch(sql, /grant[^;]+to (?:anon|authenticated)/iu);
});

test("global worker lane timestamp repair avoids the PostgreSQL current_time keyword", () => {
  const sql = fs.readFileSync(new URL(
    "../../../supabase/migrations/20260810011000_fix_naver_shopping_worker_lane_timestamp.sql",
    import.meta.url,
  ), "utf8");
  assert.match(sql, /v_now timestamptz := clock_timestamp\(\)/iu);
  assert.doesNotMatch(sql, /\bcurrent_time\b/iu);
  assert.match(sql, /mi_claim_naver_shopping_worker_lane/iu);
  assert.match(sql, /mi_touch_naver_shopping_worker_lane/iu);
  assert.match(sql, /mi_block_naver_shopping_worker_lane/iu);
  assert.match(sql, /security invoker/iu);
  assert.doesNotMatch(sql, /security definer/iu);
});

test("collection lease migration keeps safe pacing below the atomic submit boundary", () => {
  const sql = fs.readFileSync(new URL(
    "../../../supabase/migrations/20260810093810_extend_naver_shopping_worker_collection_lease.sql",
    import.meta.url,
  ), "utf8");
  const laneSql = sql.slice(0, sql.indexOf("create or replace function public.mi_claim_naver_shopping_rank_lookup_job"));
  assert.match(laneSql, /p_lease_seconds integer default 2100/iu);
  assert.match(laneSql, /least\(2100, coalesce\(p_lease_seconds, 2100\)\)/iu);
  assert.match(laneSql, /security invoker/iu);
  assert.doesNotMatch(laneSql, /security definer/iu);
  assert.match(sql, /p_lease_seconds < 60 or p_lease_seconds > 2100/iu);
  assert.match(sql, /for update skip locked/iu);
  assert.match(sql, /grant execute on function public\.mi_claim_naver_shopping_rank_lookup_job\(integer\)[\s\S]+to service_role/iu);
  assert.doesNotMatch(sql, /grant[^;]+to (?:anon|authenticated)/iu);
});

test("lookup claim lease precision survives the JavaScript millisecond round trip", () => {
  const sql = fs.readFileSync(new URL(
    "../../../supabase/migrations/20260811142000_fix_naver_shopping_lookup_lease_precision.sql",
    import.meta.url,
  ), "utf8");
  assert.match(sql, /v_lease_started_at timestamptz := date_trunc\('milliseconds', clock_timestamp\(\)\)/iu);
  assert.match(sql, /processing_started_at = v_lease_started_at/iu);
  assert.match(sql, /processing_until = v_lease_started_at \+ make_interval\(secs => p_lease_seconds\)/iu);
  assert.match(sql, /updated_at = v_lease_started_at/iu);
  assert.match(sql, /for update skip locked/iu);
  assert.match(sql, /v_job\.processing_started_at is distinct from p_lease_started_at[\s\S]+date_trunc\('milliseconds', v_job\.processing_started_at\)[\s\S]+date_trunc\('milliseconds', p_lease_started_at\)/iu);
  assert.match(sql, /processing_started_at = p_lease_started_at[\s\S]+or date_trunc\('milliseconds', processing_started_at\)[\s\S]+= date_trunc\('milliseconds', p_lease_started_at\)/iu);
  assert.match(sql, /select \* into v_job[\s\S]+for update/iu);
  assert.match(sql, /grant execute on function public\.mi_claim_naver_shopping_rank_lookup_job\(integer\)[\s\S]+to service_role/iu);
  assert.match(sql, /grant execute on function public\.mi_complete_naver_shopping_rank_lookup_job[\s\S]+to service_role/iu);
  assert.match(sql, /grant execute on function public\.mi_fail_naver_shopping_rank_lookup_job[\s\S]+to service_role/iu);
  assert.doesNotMatch(sql, /grant[^;]+to (?:anon|authenticated)/iu);
});

test("worker control plane is service-role-only, atomic-300 gated and circuit bounded", () => {
  const sql = fs.readFileSync(new URL(
    "../../../supabase/migrations/20260811095137_naver_shopping_worker_control_plane.sql",
    import.meta.url,
  ), "utf8");
  assert.match(sql, /circuit_state in \('closed', 'open', 'half_open'\)/iu);
  assert.match(sql, /mi_report_naver_shopping_worker_progress/iu);
  assert.match(sql, /trim\(coalesce\(p_runtime_version, ''\)\) <> '1\.1\.0'/iu);
  assert.match(sql, /mi_record_naver_shopping_worker_success/iu);
  assert.match(sql, /p_collection_id[\s\S]+\^pw-chrome-/iu);
  assert.match(sql, /p_checked_count is distinct from 300/iu);
  assert.match(sql, /mi_record_naver_shopping_worker_failure/iu);
  assert.match(sql, /next_streak >= 2/iu);
  assert.match(sql, /worker_quarantined_until/iu);
  assert.match(sql, /normalized_scope = 'tracker'[\s\S]+cadence_mode = 'baseline'[\s\S]+cadence_minutes = 10/iu);
  assert.match(sql, /scheduler_urgent_streak >= 2/iu);
  assert.match(sql, /p_oldest_due_at[\s\S]+interval '30 minutes'/iu);
  assert.match(sql, /probe_incomplete/iu);
  assert.match(sql, /security invoker/iu);
  assert.doesNotMatch(sql, /security definer/iu);
  assert.match(sql, /grant execute on function public\.mi_record_naver_shopping_worker_success[\s\S]+to service_role/iu);
  assert.doesNotMatch(sql, /grant[^;]+to (?:anon|authenticated)/iu);
});

test("queue continuity gives new trackers the first slot and pins runtime 1.1.1", () => {
  const sql = fs.readFileSync(new URL(
    "../../../supabase/migrations/20260811113622_naver_shopping_queue_continuity.sql",
    import.meta.url,
  ), "utf8");
  assert.match(sql, /trim\(coalesce\(p_runtime_version, ''\)\) <> '1\.1\.1'/iu);
  assert.match(sql, /if coalesce\(p_has_new, false\) then\s*work_class := 'new'/iu);
  assert.match(sql, /scheduler_urgent_streak >= 2/iu);
  assert.match(sql, /p_oldest_due_at[\s\S]+interval '30 minutes'/iu);
  assert.match(sql, /scheduler_last_agency_code/iu);
  assert.match(sql, /current_row\.runtime_version = '1\.1\.1'/iu);
  assert.match(sql, /last_checked_count = 300/iu);
  assert.match(sql, /last_source = 'naver_shopping_results_collector'/iu);
  assert.match(sql, /security invoker/iu);
  assert.doesNotMatch(sql, /security definer/iu);
  assert.match(sql, /revoke all on function public\.mi_report_naver_shopping_worker_progress[\s\S]+from public, anon, authenticated, service_role/iu);
  assert.match(sql, /grant execute on function public\.mi_choose_naver_shopping_worker_turn[\s\S]+to service_role/iu);
  assert.doesNotMatch(sql, /grant[^;]+to (?:anon|authenticated)/iu);
});

test("runtime 1.1.2 is fail-closed and keeps the atomic 300 cadence gate", () => {
  const sql = fs.readFileSync(new URL(
    "../../../supabase/migrations/20260813070000_naver_shopping_runtime_1_1_2.sql",
    import.meta.url,
  ), "utf8");
  assert.match(sql, /trim\(coalesce\(p_runtime_version, ''\)\) <> '1\.1\.2'/iu);
  assert.match(sql, /current_row\.runtime_version = '1\.1\.2'/iu);
  assert.match(sql, /current_row\.last_checked_count = 300/iu);
  assert.match(sql, /current_row\.last_source = 'naver_shopping_results_collector'/iu);
  assert.match(sql, /security invoker/iu);
  assert.doesNotMatch(sql, /security definer/iu);
  assert.match(sql, /revoke all on function public\.mi_report_naver_shopping_worker_progress[\s\S]+from public, anon, authenticated, service_role/iu);
  assert.match(sql, /grant execute on function public\.mi_set_naver_shopping_worker_cadence[\s\S]+to service_role/iu);
  assert.doesNotMatch(sql, /grant[^;]+to (?:anon|authenticated)/iu);
});

test("runtime 1.1.4 independently gates bounded coherent boundary recovery", () => {
  const sql = fs.readFileSync(new URL(
    "../../../supabase/migrations/20260813084000_naver_shopping_runtime_1_1_4.sql",
    import.meta.url,
  ), "utf8");
  assert.match(sql, /trim\(coalesce\(p_runtime_version, ''\)\) <> '1\.1\.4'/iu);
  assert.match(sql, /current_row\.runtime_version = '1\.1\.4'/iu);
  assert.match(sql, /current_row\.last_checked_count = 300/iu);
  assert.match(sql, /current_row\.last_source = 'naver_shopping_results_collector'/iu);
  assert.match(sql, /security invoker/iu);
  assert.doesNotMatch(sql, /security definer/iu);
  assert.match(sql, /revoke all on function public\.mi_report_naver_shopping_worker_progress[\s\S]+from public, anon, authenticated, service_role/iu);
  assert.match(sql, /grant execute on function public\.mi_set_naver_shopping_worker_cadence[\s\S]+to service_role/iu);
  assert.doesNotMatch(sql, /grant[^;]+to (?:anon|authenticated)/iu);
});

test("runtime 1.1.8 independently gates stable full-window proof and tracker-isolated failures", () => {
  const sql = fs.readFileSync(new URL(
    "../../../supabase/migrations/20260815014135_naver_shopping_runtime_1_1_8.sql",
    import.meta.url,
  ), "utf8");
  assert.match(sql, /trim\(coalesce\(p_runtime_version, ''\)\) <> '1\.1\.8'/iu);
  assert.match(sql, /current_row\.runtime_version = '1\.1\.8'/iu);
  assert.match(sql, /current_row\.last_checked_count = 300/iu);
  assert.match(sql, /current_row\.last_source = 'naver_shopping_results_collector'/iu);
  assert.match(sql, /security invoker/iu);
  assert.doesNotMatch(sql, /security definer/iu);
  assert.match(sql, /revoke all on function public\.mi_report_naver_shopping_worker_progress[\s\S]+from public, anon, authenticated, service_role/iu);
  assert.match(sql, /grant execute on function public\.mi_set_naver_shopping_worker_cadence[\s\S]+to service_role/iu);
  assert.doesNotMatch(sql, /grant[^;]+to (?:anon|authenticated)/iu);
});

test("runtime 1.1.9 independently preserves the prior worker gate", () => {
  const sql = fs.readFileSync(new URL(
    "../../../supabase/migrations/20260821160000_naver_shopping_runtime_1_1_9.sql",
    import.meta.url,
  ), "utf8");
  assert.match(sql, /trim\(coalesce\(p_runtime_version, ''\)\) <> '1\.1\.9'/iu);
  assert.match(sql, /current_row\.runtime_version = '1\.1\.9'/iu);
  assert.match(sql, /current_row\.last_checked_count = 300/iu);
  assert.match(sql, /current_row\.last_source = 'naver_shopping_results_collector'/iu);
  assert.match(sql, /'transient_system_probe_attempts', current_row\.transient_system_probe_attempts/iu);
  assert.match(sql, /update public\.naver_shopping_worker_coordination[\s\S]+cadence_mode = 'baseline'[\s\S]+cadence_minutes = 10[\s\S]+stability_started_at = null[\s\S]+success_streak = 0[\s\S]+where lane_key = 'global'/iu);
  assert.match(sql, /cadence_mode = case[\s\S]+runtime_version is distinct from trim\(p_runtime_version\)[\s\S]+runtime_fingerprint is distinct from lower\(trim\(p_runtime_fingerprint\)\)[\s\S]+then 'baseline'[\s\S]+stability_started_at = case[\s\S]+then null[\s\S]+success_streak = case[\s\S]+then 0/iu);
  assert.match(sql, /security invoker/iu);
  assert.doesNotMatch(sql, /security definer/iu);
  assert.match(sql, /revoke all on function public\.mi_report_naver_shopping_worker_progress[\s\S]+from public, anon, authenticated, service_role/iu);
  assert.match(sql, /grant execute on function public\.mi_set_naver_shopping_worker_cadence[\s\S]+to service_role/iu);
  assert.doesNotMatch(sql, /grant[^;]+to (?:anon|authenticated)/iu);
});

test("runtime 1.1.10 independently gates the partial-retry worker bytes", () => {
  const migrationUrl = new URL(
    "../../../supabase/migrations/20260821180000_naver_shopping_runtime_1_1_10.sql",
    import.meta.url,
  );
  assert.equal(fs.existsSync(migrationUrl), true, "runtime 1.1.10 needs an additive identity migration");
  const sql = fs.readFileSync(migrationUrl, "utf8");
  assert.match(sql, /trim\(coalesce\(p_runtime_version, ''\)\) <> '1\.1\.10'/iu);
  assert.match(sql, /current_row\.runtime_version = '1\.1\.10'/iu);
  assert.match(sql, /current_row\.last_checked_count = 300/iu);
  assert.match(sql, /current_row\.last_source = 'naver_shopping_results_collector'/iu);
  assert.match(sql, /update public\.naver_shopping_worker_coordination[\s\S]+cadence_mode = 'baseline'[\s\S]+cadence_minutes = 10[\s\S]+stability_started_at = null[\s\S]+success_streak = 0[\s\S]+where lane_key = 'global'/iu);
  assert.match(sql, /cadence_mode = case[\s\S]+runtime_version is distinct from trim\(p_runtime_version\)[\s\S]+runtime_fingerprint is distinct from lower\(trim\(p_runtime_fingerprint\)\)[\s\S]+then 'baseline'[\s\S]+stability_started_at = case[\s\S]+then null[\s\S]+success_streak = case[\s\S]+then 0/iu);
  assert.match(sql, /'candidate_eligible',[\s\S]+current_row\.circuit_state = 'closed'[\s\S]+and processing_count = 0[\s\S]+current_row\.runtime_version = '1\.1\.10'/iu);
  assert.match(sql, /security invoker/iu);
  assert.doesNotMatch(sql, /security definer/iu);
  assert.match(sql, /revoke all on function public\.mi_report_naver_shopping_worker_progress[\s\S]+from public, anon, authenticated, service_role/iu);
  assert.match(sql, /grant execute on function public\.mi_set_naver_shopping_worker_cadence[\s\S]+to service_role/iu);
  assert.doesNotMatch(sql, /grant[^;]+to (?:anon|authenticated)/iu);
});

test("stable proof ledger records only the verified protocol version", () => {
  const sql = fs.readFileSync(new URL(
    "../../../supabase/migrations/20260815015239_naver_shopping_stable_proof_ledger.sql",
    import.meta.url,
  ), "utf8");
  assert.match(sql, /mi_internal\.mi_audit_naver_shopping_snapshot_commit/iu);
  assert.match(sql, /snapshot\.item ->> 'crossPageProofVersion' = 'stable-full-window-v1'/iu);
  assert.match(sql, /snapshot\.checked_count = 300/iu);
  assert.match(sql, /security definer/iu);
  assert.match(sql, /set search_path = ''/iu);
  assert.match(sql, /revoke all on function mi_internal\.mi_audit_naver_shopping_snapshot_commit\(\)[\s\S]+from public, anon, authenticated, service_role/iu);
  assert.doesNotMatch(sql, /captureIds|passDigests|collisionDigest/u);
});

test("stable proof mismatch remains tracker-scoped with an exact 30-minute retry", () => {
  const sql = fs.readFileSync(new URL(
    "../../../supabase/migrations/20260815015618_naver_shopping_stable_proof_quarantine.sql",
    import.meta.url,
  ), "utf8");
  assert.match(sql, /'provider_duplicate_identity',[\s\S]+?'provider_stable_window_unproven'/iu);
  assert.match(sql, /then v_now \+ interval '30 minutes'/iu);
  assert.match(sql, /normalized_scope = 'tracker'/iu);
  assert.match(sql, /security invoker/iu);
  assert.doesNotMatch(sql, /security definer/iu);
  assert.match(sql, /revoke all on function public\.mi_record_naver_shopping_worker_failure[\s\S]+from public, anon, authenticated, service_role/iu);
  assert.match(sql, /grant execute on function public\.mi_record_naver_shopping_worker_failure[\s\S]+to service_role/iu);
  assert.match(sql, /mi_release_naver_shopping_worker_lane[\s\S]+auto_navigation_recovered[\s\S]+provider_stable_window_unproven/iu);
  assert.match(sql, /grant execute on function public\.mi_release_naver_shopping_worker_lane[\s\S]+to service_role/iu);
});
