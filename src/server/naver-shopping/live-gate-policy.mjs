function safeMessage(error) {
  return String(error?.code || error?.message || "mobile_top_fallback_unavailable")
    .replace(/[\u0000-\u001f\u007f]/gu, " ")
    .trim()
    .slice(0, 160) || "mobile_top_fallback_unavailable";
}

const PROOF_MAX_AGE_MS = 24 * 60 * 60_000;

// 가벼운 수집(1.1.35~)의 증거: 서버가 확인하고 순위를 저장한 회차. 최신부터 보고 조건을 모두 채운 첫 건을 쓴다.
export function lightWorkerProof(rows, nowMs) {
  for (const row of Array.isArray(rows) ? rows : []) {
    const proof = lightRowProof(row, nowMs);
    if (proof) return proof;
  }
  return null;
}

function lightRowProof(row, nowMs) {
  const settledAtMs = Date.parse(String(row?.settled_at || ""));
  const ageMs = nowMs - settledAtMs;
  const checkedCount = Number(row?.checked_count);
  if (!Number.isFinite(ageMs) || ageMs < 0 || ageMs > PROOF_MAX_AGE_MS
    || !/^pw-chrome-/u.test(String(row?.collection_id || ""))
    || !Number.isInteger(checkedCount) || checkedCount < 1 || checkedCount > 300
    || !Number.isInteger(row?.committed_count) || row.committed_count < 1) return null;
  return {
    kind: "light",
    checkedAt: new Date(settledAtMs).toISOString(),
    ageMinutes: Math.floor(ageMs / 60_000),
    checkedCount,
    committedCount: row.committed_count,
    source: "naver_shopping_light_runs",
  };
}

export function hybridLiveGateEvidence({
  workerEvidence,
  mobileEvidence = null,
  mobileError = null,
  latencyMs = 0,
} = {}) {
  const light = workerEvidence?.kind === "light";
  if (!workerEvidence || (light ? !(workerEvidence.committedCount >= 1) : Number(workerEvidence.checkedCount) !== 300)) {
    throw new Error("hybrid_worker_recent_300_proof_missing");
  }

  const fallback = mobileEvidence?.fallback || null;
  const ranks = Array.isArray(mobileEvidence?.ranks) ? mobileEvidence.ranks : [];
  const topFallbackReady = Boolean(fallback && ranks.length > 0 && mobileEvidence?.organicOnly === true);

  return {
    ok: true,
    code: topFallbackReady
      ? "SHOPPING_RANK_HYBRID_LIVE_READY"
      : "SHOPPING_RANK_HYBRID_WORKER_READY_TOP_FALLBACK_DEGRADED",
    mode: "hybrid_local_worker",
    source: topFallbackReady
      ? `${fallback.source}+signed_local_worker`
      : "signed_local_worker",
    rankEvidence: topFallbackReady ? fallback.rankEvidence : light ? "light_verified_window" : "atomic_organic_300_window",
    checkedCount: topFallbackReady ? fallback.checkedCount : workerEvidence.checkedCount,
    firstRank: topFallbackReady ? ranks[0] : undefined,
    highestExactRank: topFallbackReady ? mobileEvidence.highestExactRank : undefined,
    verifiedThroughRank: topFallbackReady ? fallback.verifiedThroughRank : undefined,
    organicOnly: topFallbackReady ? true : undefined,
    safeExactMatchReady: topFallbackReady,
    fullCoverageReady: !light,
    deploymentEligible: true,
    workerEvidence,
    topFallbackStatus: topFallbackReady ? "ready" : "temporarily_unavailable",
    topFallbackMessage: topFallbackReady ? undefined : safeMessage(mobileError),
    missPolicy: "preserve_last_verified_rank_and_queue_local_worker",
    latencyMs: Math.max(0, Number(latencyMs) || 0),
    message: light
      ? "A server-verified light collection run saved a rank within the last 24 hours."
      : topFallbackReady
      ? "The exact top window and a recent atomic 300-rank worker result both passed."
      : "The recent atomic 300-rank worker result passed. The optional immediate top window failed closed and does not block queued 300-rank tracking.",
  };
}
