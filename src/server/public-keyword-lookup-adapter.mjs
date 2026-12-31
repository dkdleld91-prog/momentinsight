import { handlePublicKeywordLookup, keywordLookupFailure } from "./public-keyword-lookup.mjs";
import { trustedPublicClientIp } from "./public-related-keyword-adapter.mjs";

const LOOKUP_URL = "https://insight.momentlabs.co.kr/api/public/keyword-lookup";

export async function publicKeywordLookupNodeResponse(req, { handler = handlePublicKeywordLookup, env = process.env } = {}) {
  if ((req.method || "GET") !== "GET") return keywordLookupFailure("method_not_allowed");
  if (String(req.url || "").length > 4096) return keywordLookupFailure("keyword_required");
  try {
    // 쿠키·인증·x-mi-* 머리글과 요청이 적어 온 호스트는 넘기지 않는다. 낱말(keyword · compare)과 플랫폼이 알려 준 접속 주소만 넘긴다.
    const input = new URL(String(req.url || ""), LOOKUP_URL);
    const url = new URL(LOOKUP_URL);
    for (const name of ["keyword", "compare"]) for (const value of input.searchParams.getAll(name)) url.searchParams.append(name, value);
    return await handler(new Request(url, { method: "GET" }), { clientIp: trustedPublicClientIp(req, env) });
  } catch {
    return keywordLookupFailure("source_unavailable", 60);
  }
}

// 공용 writeWebResponse 는 5xx 본문을 모두 SERVER_ERROR(500)로 바꿔 closed 와 source_unavailable 을 가를 수 없다.
// 로그인 없는 두 조회 주소(keyword-lookup · related-keywords)의 실패 본문은 고정 문구와 방문자가 넣은 낱말뿐이라 그대로 쓴다.
export async function writeKeywordLookupResponse(res, response) {
  res.statusCode = response.status;
  response.headers.forEach((value, key) => res.setHeader(key, value));
  res.end(await response.text());
}
