/**
 * 바깥 홈페이지를 안전하게 읽는 층 ('검색·AI 노출' 홈페이지 점검 전용).
 *
 * 광고주가 적은 주소를 우리 서버가 대신 읽으므로, 그 주소가 우리 안쪽 망이나
 * 엉뚱한 곳을 가리키지 못하게 여기서 전부 막는다.
 *
 * 지키는 것
 * - https 만. 포트를 적은 주소·사용자 정보(`@`)가 든 주소·IP 로 적은 주소는 거절.
 * - 등록한 홈페이지(allowedHost)와 같거나, `www.` 유무만 다르거나, 그 하위 주소만.
 * - 네이버 계열(`naver.com`·`naver.net`·`pstatic.net`·`naver.me`)은 거절.
 * - DNS 가 돌려준 주소를 전부 검사해 사설·내부·루프백·링크로컬·메타데이터 주소가
 *   하나라도 있으면 거절(IPv4 매핑 IPv6, NAT64, 6to4 안에 숨긴 주소 포함).
 * - 이동(3xx)은 직접 따라가고 매번 처음부터 다시 검사한다. 등록 도메인 밖이면 `redirect_out`,
 *   robots.txt 가 막은 곳이면(allowUrl) `disallowed`.
 * - 크기(기본 1MB)·시간(기본 8초, 이동 포함 한 번의 get 전체)·이동 횟수(기본 3) 제한.
 * - `text/html`·`text/plain`·`application/xml`·`text/xml` 만 읽는다.
 * - 실패 이유는 SAFE_FETCH_REASONS 의 고정 코드뿐이다. 바깥에서 온 글(오류 설명,
 *   머리글 값, 이동 주소)을 이유나 예외에 담지 않는다.
 *
 * DNS 를 확인한 뒤 다시 조회되는 틈(확인할 때는 바깥 주소, 붙을 때는 안쪽 주소)
 * - fetchImpl 을 넘기지 않으면 기본 전송(createPinnedFetch)을 쓴다. `node:https` 에
 *   우리 lookup 을 꽂아 **확인한 IP 로만** 붙으므로 이 틈이 없다. 운영은 이 기본값을 쓴다.
 * - fetchImpl 을 넘기면(시험, 또는 전역 fetch) 붙는 IP 를 우리가 정할 수 없다.
 *   그때는 응답을 받은 뒤 DNS 를 한 번 더 조회해 같은 검사를 하고, 걸리면 응답을 버린다.
 *   한계: 두 번의 조회 사이에만 안쪽 주소를 주는 DNS 는 이 재검사로 못 잡는다.
 *
 * 그 밖의 한계
 * - 공개 접미사 전체 목록이 없다. `co.kr` 같은 나라 2단계와 여럿이 나눠 쓰는 주소
 *   (`imweb.me`, `cafe24.com` …)는 아는 것만 '등록 도메인이 될 수 없음'으로 거절한다.
 * - 기본 전송은 gzip·deflate·br 만 푼다. 다른 압축은 `network` 로 끝난다.
 */

import { lookup as dnsLookup } from "node:dns/promises";
import https from "node:https";
import { isIP } from "node:net";
import { pipeline } from "node:stream";
import { domainToASCII } from "node:url";
import zlib from "node:zlib";

export const SITE_CHECK_USER_AGENT = "MomentInsightSiteCheck/1.0 (+https://insight.momentlabs.co.kr)";

export const SAFE_FETCH_REASONS = Object.freeze([
  "bad_url",
  "not_https",
  "userinfo",
  "port",
  "host_not_allowed",
  "naver_blocked",
  "blocked_address",
  "dns",
  "redirect_out",
  "disallowed",
  "too_many_redirects",
  "bad_redirect",
  "timeout",
  "too_large",
  "not_html",
  "network",
  "tls",
  "budget",
  "http_401",
  "http_403",
  "http_404",
  "http_410",
  "http_429",
  "http_4xx",
  "http_5xx",
  "http_other",
]);

const READABLE_TYPES = new Set(["text/html", "text/plain", "application/xml", "text/xml"]);
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const NAVER_SUFFIXES = Object.freeze(["naver.com", "naver.net", "pstatic.net", "naver.me"]);
const INTERNAL_NAME =
  /(^|\.)(localhost|local|localdomain|internal|intranet|lan|home|corp|test|invalid|onion|arpa)$/;

// 이 이름 자체는 '등록 도메인'이 될 수 없다(그 아래를 여러 사람이 나눠 쓴다).
const SHARED_SUFFIXES = new Set([
  "co.kr", "ne.kr", "or.kr", "re.kr", "pe.kr", "go.kr", "mil.kr", "ac.kr", "hs.kr", "ms.kr", "es.kr", "sc.kr", "kg.kr",
  "seoul.kr", "busan.kr", "daegu.kr", "incheon.kr", "gwangju.kr", "daejeon.kr", "ulsan.kr", "gyeonggi.kr",
  "gangwon.kr", "chungbuk.kr", "chungnam.kr", "jeonbuk.kr", "jeonnam.kr", "gyeongbuk.kr", "gyeongnam.kr", "jeju.kr",
  "co.jp", "ne.jp", "or.jp", "com.cn", "net.cn", "com.tw", "com.hk", "com.sg", "com.au", "co.uk", "org.uk", "co.nz",
  "com.vn", "co.th", "co.id", "com.my", "co.in",
  "imweb.me", "cafe24.com", "cafe24shop.com", "mycafe24.com", "modoo.at", "sixshop.com", "creatorlink.net",
  "tistory.com", "wixsite.com", "wix.com", "github.io", "gitlab.io", "blogspot.com", "wordpress.com",
  "myshopify.com", "notion.site", "oopy.io", "vercel.app", "netlify.app", "pages.dev", "workers.dev", "web.app",
  "firebaseapp.com", "webflow.io", "framer.website", "carrd.co", "godaddysites.com", "weebly.com",
  "squarespace.com", "herokuapp.com", "onrender.com", "azurewebsites.net", "cloudfront.net", "amazonaws.com",
  "appspot.com", "run.app", "kakao.com", "daum.net", "google.com",
]);

class SafeFetchStop extends Error {
  constructor(reason) {
    super(reason);
    this.name = "SafeFetchStop";
    this.reason = reason;
  }
}

/* ───────────── 주소(IP) 검사 ───────────── */

function ipv4Blocked(parts) {
  const [a, b, c] = parts;
  if (a === 0 || a === 10 || a === 127) return true; // 이 망 · 사설 · 루프백
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 통신사 공유 주소
  if (a === 169 && b === 254) return true; // 링크로컬(클라우드 메타데이터 169.254.169.254 포함)
  if (a === 172 && b >= 16 && b <= 31) return true; // 사설
  if (a === 192 && b === 168) return true; // 사설
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // 192.0.0.0/24 · 문서용
  if (a === 192 && b === 88 && c === 99) return true; // 6to4 중계
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 시험망
  if (a === 198 && b === 51 && c === 100) return true; // 문서용
  if (a === 203 && b === 0 && c === 113) return true; // 문서용
  if (a >= 224) return true; // 멀티캐스트 · 예약 · 브로드캐스트
  return false;
}

function parseIpv6(text) {
  if (text.includes("%")) return null; // 영역 표시(fe80::1%eth0)는 안쪽 주소뿐이다
  let body = text;
  const lastColon = body.lastIndexOf(":");
  const tail = body.slice(lastColon + 1);
  if (tail.includes(".")) {
    if (isIP(tail) !== 4) return null;
    const [a, b, c, d] = tail.split(".").map(Number);
    body = `${body.slice(0, lastColon + 1)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = body.split("::");
  if (halves.length > 2) return null;
  const groups = (part) => (part === "" ? [] : part.split(":"));
  const head = groups(halves[0]);
  const rest = halves.length === 2 ? groups(halves[1]) : [];
  const all = [...head, ...rest];
  if (all.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return null;
  if (halves.length === 1 ? all.length !== 8 : all.length > 7) return null;
  const zeros = new Array(8 - all.length).fill("0");
  return [...head, ...zeros, ...rest].map((group) => Number.parseInt(group, 16));
}

function ipv6Blocked(h) {
  const zeroUntil = (count) => h.slice(0, count).every((part) => part === 0);
  const embedded = (hi, lo) => ipv4Blocked([hi >>> 8, hi & 0xff, lo >>> 8, lo & 0xff]);
  if (zeroUntil(5) && h[5] === 0xffff) return embedded(h[6], h[7]); // ::ffff:a.b.c.d (IPv4 매핑)
  if (zeroUntil(6)) return true; // :: · ::1 · ::a.b.c.d(옛 IPv4 호환)
  if (zeroUntil(4) && h[4] === 0xffff && h[5] === 0) return true; // ::ffff:0:a.b.c.d (변환 주소)
  if (h[0] === 0x64 && h[1] === 0xff9b) {
    // NAT64. 표준 앞머리(64:ff9b::/96)면 안에 든 IPv4 로 판단하고, 그 밖(64:ff9b:1::/48 등)은 막는다.
    if (h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) return embedded(h[6], h[7]);
    return true;
  }
  if (h[0] === 0x2002) return embedded(h[1], h[2]); // 6to4: 안에 든 IPv4 로 판단
  if (h[0] === 0x2001 && h[1] < 0x200) return true; // 2001::/23 (Teredo·시험용 등 특수 목적)
  if (h[0] === 0x2001 && h[1] === 0xdb8) return true; // 문서용
  if (h[0] === 0x3fff && h[1] < 0x1000) return true; // 문서용(3fff::/20)
  if ((h[0] & 0xe000) !== 0x2000) return true; // 공인 대역(2000::/3) 밖: fc00::/7 · fe80::/10 · ff00::/8 · 100::/64 …
  return false;
}

/** 붙으면 안 되는 주소인가. IP 로 읽히지 않는 값은 막는다(모르면 닫는다). */
export function isBlockedAddress(address) {
  const text = String(address ?? "").trim().toLowerCase();
  const family = isIP(text);
  if (family === 4) return ipv4Blocked(text.split(".").map(Number));
  if (family === 6) {
    const parts = parseIpv6(text);
    return !parts || ipv6Blocked(parts);
  }
  return true;
}

/* ───────────── 호스트 이름 검사 ───────────── */

/** `Example-A.co.kr` → `example-a.co.kr`. 주소·경로·포트가 섞였거나 이름 꼴이 아니면 "". */
export function normalizeHostName(value) {
  const raw = String(value ?? "").trim().toLowerCase();
  if (!raw || raw.length > 253 || /[\s/\\@:?#[\]%]/.test(raw)) return "";
  const ascii = domainToASCII(raw);
  if (!ascii || ascii.length > 253 || ascii.endsWith(".") || !ascii.includes(".")) return "";
  const labels = ascii.split(".");
  if (labels.some((label) => !/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return "";
  return ascii;
}

export function isNaverHost(host) {
  const name = String(host ?? "").toLowerCase();
  return NAVER_SUFFIXES.some((suffix) => name === suffix || name.endsWith(`.${suffix}`));
}

/** host 가 base 와 같거나 그 하위 주소인가. base 는 `www.` 를 뗀 등록 주소. */
export function hostInDomain(host, base) {
  const name = String(host ?? "").toLowerCase();
  const root = String(base ?? "").toLowerCase();
  return Boolean(root) && (name === root || name.endsWith(`.${root}`));
}

/**
 * 등록한 홈페이지 주소 → 읽어도 되는 범위의 뿌리.
 * @returns {{ base: string, reason: string | null }} reason 이 있으면 어떤 주소도 읽지 않는다.
 */
export function registeredBase(allowedHost) {
  const host = normalizeHostName(allowedHost);
  if (!host) return { base: "", reason: "host_not_allowed" };
  if (isIP(host) || INTERNAL_NAME.test(host)) return { base: "", reason: "blocked_address" };
  if (isNaverHost(host)) return { base: "", reason: "naver_blocked" };
  const base = host.replace(/^www\./, "");
  if (!base.includes(".") || SHARED_SUFFIXES.has(base)) return { base: "", reason: "host_not_allowed" };
  return { base, reason: null };
}

function inspectUrl(raw, domain) {
  const text = String(raw ?? "");
  if (!text || text.length > 2048 || /[\s\u0000-\u001f\u007f\\]/.test(text)) return { reason: "bad_url" };
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(text);
  if (!scheme) return { reason: "bad_url" };
  if (scheme[1].toLowerCase() !== "https") return { reason: "not_https" };
  const authority = /^https:\/\/([^/?#]*)/i.exec(text);
  if (!authority || !authority[1]) return { reason: "bad_url" };
  if (authority[1].includes("@")) return { reason: "userinfo" };
  if (/:\d*$/.test(authority[1])) return { reason: "port" };
  let url;
  try {
    url = new URL(text);
  } catch {
    return { reason: "bad_url" };
  }
  if (url.protocol !== "https:") return { reason: "not_https" };
  if (url.username || url.password) return { reason: "userinfo" };
  if (url.port) return { reason: "port" };
  const host = url.hostname;
  if (!host || host.endsWith(".")) return { reason: "bad_url" };
  if (host.startsWith("[") || isIP(host)) return { reason: "blocked_address" };
  if (domain.reason) return { reason: domain.reason };
  if (!hostInDomain(host, domain.base)) return { reason: "host_not_allowed" };
  if (isNaverHost(host)) return { reason: "naver_blocked" };
  if (INTERNAL_NAME.test(host)) return { reason: "blocked_address" };
  url.hash = "";
  return { url };
}

/* ───────────── 응답 읽기 ───────────── */

function reasonOfError(error, aborted) {
  if (error instanceof SafeFetchStop) return error.reason;
  if (aborted || error?.name === "AbortError" || error?.name === "TimeoutError") return "timeout";
  const code = String(error?.code || error?.cause?.code || "");
  if (/^(CERT_|ERR_TLS|ERR_SSL|UNABLE_TO_|DEPTH_ZERO|SELF_SIGNED)/.test(code)) return "tls";
  return "network";
}

function httpReason(status) {
  if (status === 401 || status === 403 || status === 404 || status === 410 || status === 429) return `http_${status}`;
  if (status >= 400 && status <= 499) return "http_4xx";
  if (status >= 500 && status <= 599) return "http_5xx";
  return "http_other";
}

function createGuard(now, deadline) {
  const controller = new AbortController();
  let timer = null;
  const expired = new Promise((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new SafeFetchStop("timeout"));
    }, Math.max(0, deadline - now()));
  });
  expired.catch(() => {});
  return {
    signal: controller.signal,
    race: (promise) => Promise.race([promise, expired]),
    stop: () => clearTimeout(timer),
  };
}

function headerOf(response, name) {
  try {
    const value = response?.headers?.get?.(name);
    return value == null ? "" : String(value);
  } catch {
    return "";
  }
}

async function discardBody(response) {
  try {
    await response?.body?.cancel?.();
  } catch {
    // 이미 닫혔거나 잠긴 흐름이다. 버리는 중이라 상관없다.
  }
}

async function readLimited(response, maxBytes, guard) {
  const declared = Number(headerOf(response, "content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) throw new SafeFetchStop("too_large");
  const body = response.body;
  if (body && typeof body.getReader === "function") {
    const reader = body.getReader();
    const chunks = [];
    let total = 0;
    let finished = false;
    try {
      for (;;) {
        const { done, value } = await guard.race(reader.read());
        if (done) {
          finished = true;
          break;
        }
        if (value == null) continue;
        const chunk =
          typeof value === "string" ? Buffer.from(value) : Buffer.from(value.buffer, value.byteOffset, value.byteLength);
        total += chunk.length;
        if (total > maxBytes) throw new SafeFetchStop("too_large");
        chunks.push(chunk);
      }
    } finally {
      if (!finished) Promise.resolve().then(() => reader.cancel()).catch(() => {});
    }
    return Buffer.concat(chunks, total);
  }
  // 흐름이 없는 응답(빈 본문, 시험용 단순 객체)
  let buffer = Buffer.alloc(0);
  if (typeof response.arrayBuffer === "function") buffer = Buffer.from(await guard.race(response.arrayBuffer()));
  else if (typeof response.text === "function") buffer = Buffer.from(String(await guard.race(response.text())));
  if (buffer.length > maxBytes) throw new SafeFetchStop("too_large");
  return buffer;
}

function decodeText(buffer, contentTypeHeader) {
  let label = /charset\s*=\s*["']?\s*([\w.:-]+)/i.exec(contentTypeHeader)?.[1] || "";
  if (!label) {
    if (buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) label = "utf-8";
    else if (buffer[0] === 0xff && buffer[1] === 0xfe) label = "utf-16le";
    else if (buffer[0] === 0xfe && buffer[1] === 0xff) label = "utf-16be";
  }
  if (!label) {
    const head = buffer.subarray(0, 2048).toString("latin1");
    label =
      /<meta[^>]+charset\s*=\s*["']?\s*([\w.:-]+)/i.exec(head)?.[1] ||
      /<\?xml[^>]+encoding\s*=\s*["']\s*([\w.:-]+)/i.exec(head)?.[1] ||
      "";
  }
  try {
    return new TextDecoder(label || "utf-8").decode(buffer);
  } catch {
    return new TextDecoder("utf-8").decode(buffer);
  }
}

// 머리글 값은 바깥에서 온 글이다. 판정에 쓰는 글자만 남긴다.
function cleanRobotsTag(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9 ,:;=_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
}

/* ───────────── 기본 전송: 확인한 IP 로만 붙는다 ───────────── */

function orderAddresses(addresses) {
  const list = (Array.isArray(addresses) ? addresses : [])
    .map((entry) => ({ address: String(entry?.address ?? ""), family: Number(entry?.family) || isIP(String(entry?.address ?? "")) }))
    .filter((entry) => (entry.family === 4 || entry.family === 6) && !isBlockedAddress(entry.address));
  return [...list.filter((entry) => entry.family === 4), ...list.filter((entry) => entry.family === 6)];
}

function nodeBody(stream, destroy) {
  return {
    getReader() {
      const iterator = stream[Symbol.asyncIterator]();
      return {
        async read() {
          const step = await iterator.next();
          return step.done ? { done: true, value: undefined } : { done: false, value: step.value };
        },
        async cancel() {
          destroy();
          try {
            await iterator.return?.();
          } catch {
            // 끊는 중이다.
          }
        },
      };
    },
    async cancel() {
      destroy();
    },
  };
}

/**
 * `node:https` 로 직접 붙는 전송. init.addresses(이미 검사한 주소)로만 붙는다.
 * 돌려주는 값은 fetch 응답의 일부(status, headers.get, body.getReader)만 흉내 낸다.
 */
export function createPinnedFetch({ requestImpl = https.request } = {}) {
  function pinnedFetch(href, init = {}) {
    return new Promise((resolve, reject) => {
      const addresses = orderAddresses(init.addresses);
      if (!addresses.length) {
        reject(new SafeFetchStop("blocked_address"));
        return;
      }
      let url;
      try {
        url = new URL(href);
      } catch {
        reject(new SafeFetchStop("bad_url"));
        return;
      }
      const signal = init.signal;
      if (url.protocol !== "https:" || signal?.aborted) {
        reject(new SafeFetchStop(signal?.aborted ? "timeout" : "not_https"));
        return;
      }
      // net 이 이름을 풀려고 부르는 자리. 무엇을 묻든 검사한 주소만 돌려준다.
      const lookup = (_hostname, options, callback) => {
        const done = typeof options === "function" ? options : callback;
        const wantsAll = typeof options === "object" && options !== null && options.all === true;
        process.nextTick(() => {
          if (wantsAll) done(null, addresses.map((entry) => ({ address: entry.address, family: entry.family })));
          else done(null, addresses[0].address, addresses[0].family);
        });
      };
      let request;
      try {
        request = requestImpl({
          protocol: "https:",
          hostname: url.hostname,
          servername: url.hostname,
          port: 443,
          method: "GET",
          path: `${url.pathname}${url.search}`,
          headers: { ...(init.headers || {}), host: url.hostname, "accept-encoding": "gzip, deflate, br", connection: "close" },
          agent: false,
          lookup,
        });
      } catch {
        reject(new SafeFetchStop("network"));
        return;
      }
      const destroy = () => {
        try {
          request.destroy();
        } catch {
          // 이미 끊겼다.
        }
      };
      signal?.addEventListener("abort", destroy, { once: true });
      // 응답 뒤에 끊겨도 'error' 가 또 올 수 있다. 듣는 귀를 남겨 둔다(없으면 프로세스가 죽는다).
      request.on("error", (error) => reject(new SafeFetchStop(reasonOfError(error, signal?.aborted))));
      request.once("response", (incoming) => {
        incoming.on("error", () => {});
        const encoding = String(incoming.headers?.["content-encoding"] || "").trim().toLowerCase();
        let decoder = null;
        if (encoding === "gzip" || encoding === "x-gzip") decoder = zlib.createGunzip();
        else if (encoding === "deflate") decoder = zlib.createInflate();
        else if (encoding === "br") decoder = zlib.createBrotliDecompress();
        else if (encoding && encoding !== "identity") {
          destroy();
          reject(new SafeFetchStop("network"));
          return;
        }
        let stream = incoming;
        if (decoder) {
          pipeline(incoming, decoder, () => {});
          stream = decoder;
        }
        resolve({
          status: Number(incoming.statusCode) || 0,
          headers: {
            get(name) {
              const value = incoming.headers?.[String(name).toLowerCase()];
              if (value == null) return null;
              return Array.isArray(value) ? value.join(", ") : String(value);
            },
          },
          body: nodeBody(stream, destroy),
        });
      });
      request.end();
    });
  }
  pinnedFetch.pinsAddress = true;
  return pinnedFetch;
}

/* ───────────── 안전한 읽기 ───────────── */

/**
 * @param {object} options
 * @param {string} options.allowedHost 등록한 홈페이지 주소(호스트 이름만)
 * @param {Function} [options.fetchImpl] 넘기지 않으면 확인한 IP 로만 붙는 기본 전송
 * @param {Function} [options.lookup] `(host, {all:true}) → [{address, family}]`
 * @param {Function} [options.now]
 * @param {number} [options.timeoutMs] get 한 번(이동 포함)에 쓰는 시간
 * @param {number} [options.maxBytes] 본문 최대 크기
 * @param {number} [options.maxRedirects] 따라갈 이동 횟수
 * @param {number} [options.maxRequests] 이 읽개가 평생 보낼 수 있는 요청 수(이동도 한 번으로 센다)
 * @param {(url: URL) => boolean} [options.allowUrl] 이동한 곳을 읽어도 되는지 묻는 자리(robots.txt 규칙).
 *   false 면 그 주소로는 요청하지 않고 `disallowed` 로 끝난다. 처음 주소는 부르는 쪽이 이미 확인한 것으로 본다.
 * @param {string} [options.userAgent]
 * @returns {{ get(url: string, once?: { timeoutMs?: number }): Promise<object>, readonly requests: number, readonly domain: string }}
 *   get → { ok, status, url(마지막으로 요청한 주소), contentType, text, reason,
 *           robotsTag(X-Robots-Tag, 다듬은 값), challenge(봇 확인 화면 머리글), redirected,
 *           maybePage(not_html 인데 화면일 수는 있는 종류) }
 */
export function createSafeFetcher(options = {}) {
  const {
    allowedHost,
    fetchImpl,
    lookup = dnsLookup,
    now = Date.now,
    timeoutMs = 8000,
    maxBytes = 1048576,
    maxRedirects = 3,
    maxRequests = Number.POSITIVE_INFINITY,
    allowUrl,
    userAgent = SITE_CHECK_USER_AGENT,
  } = options;
  const transport = typeof fetchImpl === "function" ? fetchImpl : createPinnedFetch();
  const pinned = transport.pinsAddress === true;
  const domain = registeredBase(allowedHost);
  let requests = 0;

  async function resolveAddresses(hostname) {
    let found;
    try {
      found = await lookup(hostname, { all: true, verbatim: true });
    } catch {
      throw new SafeFetchStop("dns");
    }
    const entries = (Array.isArray(found) ? found : [found])
      .filter((entry) => entry != null)
      .map((entry) => {
        const address = String(typeof entry === "string" ? entry : entry.address ?? "");
        return { address, family: isIP(address) };
      });
    if (!entries.length) throw new SafeFetchStop("dns");
    if (entries.some((entry) => isBlockedAddress(entry.address))) throw new SafeFetchStop("blocked_address");
    return entries;
  }

  function result(fields) {
    return {
      ok: false,
      status: 0,
      url: "",
      contentType: "",
      text: "",
      reason: null,
      robotsTag: "",
      challenge: false,
      redirected: false,
      maybePage: false,
      ...fields,
    };
  }

  async function get(rawUrl, { timeoutMs: shorter } = {}) {
    // 부르는 쪽이 이번 한 번만 더 짧게 끊을 수 있다(전체 시간 예산이 얼마 안 남았을 때). 늘릴 수는 없다.
    const limit = Number.isFinite(shorter) && shorter > 0 ? Math.min(timeoutMs, shorter) : timeoutMs;
    const guard = createGuard(now, now() + limit);
    let current = String(rawUrl ?? "");
    let lastUrl = "";
    let hops = 0;
    try {
      for (;;) {
        const checked = inspectUrl(current, domain);
        if (!checked.url) {
          const reason = hops > 0 && checked.reason === "host_not_allowed" ? "redirect_out" : checked.reason;
          return result({ reason, url: lastUrl, redirected: hops > 0 });
        }
        const url = checked.url;
        if (hops > 0 && typeof allowUrl === "function" && allowUrl(url) !== true) {
          return result({ reason: "disallowed", url: lastUrl, redirected: true });
        }
        const addresses = await guard.race(resolveAddresses(url.hostname));
        if (requests >= maxRequests) throw new SafeFetchStop("budget");
        requests += 1;
        lastUrl = url.href;
        const init = {
          method: "GET",
          redirect: "manual",
          signal: guard.signal,
          headers: {
            "user-agent": userAgent,
            accept: "text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,*/*;q=0.5",
            "accept-language": "ko-KR,ko;q=0.9,en;q=0.5",
          },
        };
        if (pinned) init.addresses = addresses;
        const response = await guard.race(Promise.resolve().then(() => transport(url.href, init)));
        if (!pinned) {
          // 붙는 IP 를 정할 수 없는 전송이다. 응답 뒤에 한 번 더 조회해 같은 검사를 한다(한계는 파일 머리).
          try {
            await guard.race(resolveAddresses(url.hostname));
          } catch (error) {
            await discardBody(response);
            throw error;
          }
        }
        const status = Number(response?.status) || 0;
        if (REDIRECT_STATUSES.has(status)) {
          const location = headerOf(response, "location");
          await discardBody(response);
          if (!location) return result({ reason: "bad_redirect", status, url: lastUrl, redirected: hops > 0 });
          if (hops >= maxRedirects) return result({ reason: "too_many_redirects", status, url: lastUrl, redirected: true });
          try {
            current = new URL(location, url).href;
          } catch {
            return result({ reason: "bad_redirect", status, url: lastUrl, redirected: hops > 0 });
          }
          hops += 1;
          continue;
        }
        const typeHeader = headerOf(response, "content-type");
        const contentType = typeHeader.split(";")[0].trim().toLowerCase();
        const okStatus = status >= 200 && status <= 299;
        const base = {
          status,
          url: lastUrl,
          contentType: READABLE_TYPES.has(contentType) ? contentType : "",
          // 읽지 않는 종류지만 화면일 수는 있는 것(종류를 안 적었거나 xhtml). 그림·파일과 구분하려고 둔다.
          maybePage: contentType === "" || contentType === "application/xhtml+xml",
          robotsTag: cleanRobotsTag(headerOf(response, "x-robots-tag")),
          challenge: headerOf(response, "cf-mitigated").trim().toLowerCase() === "challenge",
          redirected: hops > 0,
        };
        if (!READABLE_TYPES.has(contentType)) {
          await discardBody(response);
          return result({ ...base, reason: okStatus ? "not_html" : httpReason(status) });
        }
        let text = "";
        try {
          text = decodeText(await readLimited(response, maxBytes, guard), typeHeader);
        } catch (error) {
          await discardBody(response);
          if (okStatus) throw error;
          // 오류 응답의 본문은 있으면 참고만 한다. 못 읽어도 이유는 상태 코드다.
        }
        if (!okStatus) return result({ ...base, text, reason: httpReason(status) });
        return result({ ...base, ok: true, text });
      }
    } catch (error) {
      return result({ reason: reasonOfError(error, guard.signal.aborted), url: lastUrl, redirected: hops > 0 });
    } finally {
      guard.stop();
    }
  }

  return {
    get,
    get requests() {
      return requests;
    },
    get domain() {
      return domain.base;
    },
  };
}
