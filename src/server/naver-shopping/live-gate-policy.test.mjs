import assert from "node:assert/strict";
import test from "node:test";

import { hybridLiveGateEvidence, lightWorkerProof } from "./live-gate-policy.mjs";

const workerEvidence = {
  checkedAt: "2026-08-03T00:00:00.000Z",
  ageMinutes: 10,
  checkedCount: 300,
  source: "naver_shopping_normal_chrome",
};

test("hybrid gate accepts recent atomic 300 proof when the optional top window fails closed", () => {
  const evidence = hybridLiveGateEvidence({
    workerEvidence,
    mobileError: Object.assign(new Error("shopping_mobile_top_schema_drift"), {
      code: "shopping_mobile_top_schema_drift",
    }),
    latencyMs: 123,
  });

  assert.equal(evidence.ok, true);
  assert.equal(evidence.deploymentEligible, true);
  assert.equal(evidence.fullCoverageReady, true);
  assert.equal(evidence.safeExactMatchReady, false);
  assert.equal(evidence.topFallbackStatus, "temporarily_unavailable");
  assert.equal(evidence.code, "SHOPPING_RANK_HYBRID_WORKER_READY_TOP_FALLBACK_DEGRADED");
  assert.equal(evidence.missPolicy, "preserve_last_verified_rank_and_queue_local_worker");
});

test("hybrid gate reports both verified paths when the exact top window is healthy", () => {
  const evidence = hybridLiveGateEvidence({
    workerEvidence,
    mobileEvidence: {
      fallback: {
        source: "naver_integrated_search_mobile_top_fallback",
        rankEvidence: "naver_integrated_search_mobile_sas_rank",
        checkedCount: 44,
        verifiedThroughRank: 9,
      },
      ranks: [1, 2, 3, 5, 6],
      organicOnly: true,
      highestExactRank: 6,
    },
  });

  assert.equal(evidence.code, "SHOPPING_RANK_HYBRID_LIVE_READY");
  assert.equal(evidence.safeExactMatchReady, true);
  assert.equal(evidence.topFallbackStatus, "ready");
  assert.equal(evidence.fullCoverageReady, true);
});

test("hybrid gate rejects missing or incomplete worker proof", () => {
  assert.throws(
    () => hybridLiveGateEvidence({ workerEvidence: { checkedCount: 299 } }),
    /hybrid_worker_recent_300_proof_missing/u,
  );
});

const NOW = Date.parse("2026-12-30T03:00:00.000Z");
const lightRow = {
  settled_at: "2026-12-30T02:00:00.000Z",
  collection_id: "pw-chrome-light-1",
  checked_count: 80,
  committed_count: 2,
};

test("가벼운 수집: 24시간 안에 저장까지 끝난 회차는 300위를 다 세지 않았어도 증거다", () => {
  const proof = lightWorkerProof([lightRow], NOW);
  assert.equal(proof.kind, "light");
  assert.equal(proof.checkedCount, 80);
  assert.equal(proof.ageMinutes, 60);
  const evidence = hybridLiveGateEvidence({ workerEvidence: proof, mobileError: new Error("x") });
  assert.equal(evidence.deploymentEligible, true);
  assert.equal(evidence.fullCoverageReady, false);
  assert.equal(evidence.checkedCount, 80);
  assert.equal(evidence.rankEvidence, "light_verified_window");
});

test("가벼운 수집: 저장이 없거나 오래됐거나 모양이 다르면 증거가 아니다", () => {
  for (const bad of [
    null, [], [null], [{}],
    [{ ...lightRow, committed_count: 0 }],
    [{ ...lightRow, committed_count: null }],
    [{ ...lightRow, checked_count: 0 }],
    [{ ...lightRow, checked_count: 301 }],
    [{ ...lightRow, checked_count: null }],
    [{ ...lightRow, collection_id: "manual-1" }],
    [{ ...lightRow, settled_at: null }],
    [{ ...lightRow, settled_at: "2026-12-29T02:59:59.000Z" }],
    [{ ...lightRow, settled_at: "2026-12-30T03:00:01.000Z" }],
  ]) assert.equal(lightWorkerProof(bad, NOW), null, JSON.stringify(bad));
  for (const checkedCount of [80, 300]) assert.throws(
    () => hybridLiveGateEvidence({ workerEvidence: { kind: "light", checkedCount, committedCount: 0 } }),
    /hybrid_worker_recent_300_proof_missing/u,
  );
  // 맨 앞 기록이 어긋나도 그다음 정상 기록이 증거가 된다.
  assert.equal(lightWorkerProof([{ ...lightRow, settled_at: "2026-12-30T03:00:01.000Z" }, lightRow], NOW).checkedCount, 80);
});
