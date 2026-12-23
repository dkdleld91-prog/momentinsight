import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import test from "node:test";
import zlib from "node:zlib";

import {
  SAFE_FETCH_REASONS,
  SITE_CHECK_USER_AGENT,
  createPinnedFetch,
  createSafeFetcher,
  hostInDomain,
  isBlockedAddress,
  isNaverHost,
  normalizeHostName,
  registeredBase,
} from "./safe-fetch.mjs";

// 시험은 실제 네트워크를 쓰지 않는다. 가짜 fetch 와 가짜 DNS 만 쓴다.
const PUBLIC_V4 = "93.184.216.34";
const PUBLIC_V6 = "2606:2800:220:1:248:1893:25c8:1946";
const HOST = "example-a.co.kr";

const publicLookup = async () => [{ address: PUBLIC_V4, family: 4 }];
const htmlResponse = (body = "<html><body>안녕하세요</body></html>", init = {}) =>
  new Response(body, { status: 200, ...init, headers: { "content-type": "text/html; charset=utf-8", ...(init.headers || {}) } });
const redirectTo = (location, status = 301) => new Response(null, { status, headers: location == null ? {} : { location } });

function setup(handler, options = {}) {
  const calls = [];
  const lookups = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return handler(url, init, calls.length);
  };
  const lookup = async (hostname, lookupOptions) => {
    lookups.push({ hostname, options: lookupOptions });
    return (options.lookup || publicLookup)(hostname, lookupOptions, lookups.length);
  };
  const fetcher = createSafeFetcher({ allowedHost: HOST, fetchImpl, ...options, lookup });
  return { fetcher, calls, lookups };
}

const assertFixedReason = (result) => {
  assert.equal(result.ok, false);
  assert.ok(SAFE_FETCH_REASONS.includes(result.reason), `고정 코드가 아니다: ${result.reason}`);
};

test("사설·내부·루프백·링크로컬·메타데이터 주소를 막는다 (IPv4)", () => {
  const blocked = [
    "0.0.0.0", "0.1.2.3", "10.0.0.1", "10.255.255.255", "100.64.0.1", "100.127.255.254", "127.0.0.1", "127.9.9.9",
    "169.254.169.254", "169.254.0.1", "172.16.0.1", "172.31.255.255", "192.168.0.1", "192.0.0.8", "192.0.2.1",
    "192.88.99.1", "198.18.0.1", "198.19.255.255", "198.51.100.7", "203.0.113.7", "224.0.0.1", "239.1.1.1",
    "240.0.0.1", "255.255.255.255",
  ];
  for (const address of blocked) assert.equal(isBlockedAddress(address), true, address);
  const open = [PUBLIC_V4, "8.8.8.8", "100.63.255.255", "100.128.0.1", "172.15.0.1", "172.32.0.1", "198.17.0.1", "198.20.0.1", "192.167.1.1", "223.255.255.254"];
  for (const address of open) assert.equal(isBlockedAddress(address), false, address);
});

test("사설·내부 주소를 막는다 (IPv6, IPv4 를 숨긴 주소 포함)", () => {
  const blocked = [
    "::", "::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "::ffff:7f00:1", "::ffff:a00:1", "::ffff:169.254.169.254",
    "::127.0.0.1", "::ffff:0:10.0.0.1", "64:ff9b::7f00:1", "64:ff9b::10.0.0.1", "64:ff9b:1::1", "2002:a00:1::",
    "2002:7f00:1::1", "2001::1", "2001:db8::1", "2001:2::1", "fc00::1", "fd00:ec2::254", "fe80::1", "fe80::1%eth0",
    "febf::1", "fec0::1", "ff02::1", "100::1", "3fff::1", "4000::1", "::ffff:192.168.0.1",
  ];
  for (const address of blocked) assert.equal(isBlockedAddress(address), true, address);
  const open = [PUBLIC_V6, "2001:4860:4860::8888", `::ffff:${PUBLIC_V4}`, "64:ff9b::5db8:d822", "2002:5db8:d822::1"];
  for (const address of open) assert.equal(isBlockedAddress(address), false, address);
});

test("주소로 읽히지 않는 값은 막는다 (모르면 닫는다)", () => {
  for (const value of ["", null, undefined, "example-a.co.kr", "1.2.3", "1.2.3.4.5", "gggg::1", "1:2:3:4:5:6:7:8:9", {}]) {
    assert.equal(isBlockedAddress(value), true, String(value));
  }
});

test("https 가 아니면 요청하지 않는다", async () => {
  const { fetcher, calls, lookups } = setup(() => htmlResponse());
  for (const url of [`http://${HOST}/`, `ftp://${HOST}/`, `file:///etc/passwd`, `javascript:alert(1)`]) {
    const result = await fetcher.get(url);
    assert.equal(result.reason, "not_https", url);
  }
  for (const url of ["", "/about", `//${HOST}/`, `https:/${HOST}/`, `https://${HOST}/a b`, `https://${HOST}/\n`, `https:\\\\${HOST}\\`, `https://${HOST}./`]) {
    const result = await fetcher.get(url);
    assert.equal(result.reason, "bad_url", JSON.stringify(url));
  }
  assert.equal(calls.length, 0);
  assert.equal(lookups.length, 0);
});

test("포트·사용자 정보·IP 로 적은 주소는 요청하지 않는다", async () => {
  const { fetcher, calls, lookups } = setup(() => htmlResponse());
  for (const url of [`https://${HOST}:8443/`, `https://${HOST}:443/`, `https://${HOST}:/`]) {
    assert.equal((await fetcher.get(url)).reason, "port", url);
  }
  for (const url of [`https://user@${HOST}/`, `https://user:pw@${HOST}/`, `https://@${HOST}/`, `https://${HOST}@other.example.net/`]) {
    assert.equal((await fetcher.get(url)).reason, "userinfo", url);
  }
  for (const url of ["https://127.0.0.1/", "https://[::1]/", "https://0x7f.1/", "https://2130706433/", "https://169.254.169.254/latest/meta-data/", `https://${PUBLIC_V4}/`]) {
    assert.equal((await fetcher.get(url)).reason, "blocked_address", url);
  }
  assert.equal(calls.length, 0);
  assert.equal(lookups.length, 0);
});

test("등록 도메인 안의 주소만 읽는다 (같은 주소 · www · 하위 주소)", async () => {
  const { fetcher, calls } = setup(() => htmlResponse());
  for (const url of [`https://${HOST}/`, `https://www.${HOST}/a?b=1`, `https://shop.${HOST}/`, `https://a.b.${HOST}/`, `https://EXAMPLE-A.co.kr/`]) {
    const result = await fetcher.get(url);
    assert.equal(result.ok, true, url);
  }
  const before = calls.length;
  for (const url of [
    "https://other.example.net/", `https://evil${HOST}/`, `https://${HOST}.evil.example.net/`, "https://co.kr/",
    "https://example-b.co.kr/", `https://${HOST}\u3002evil.example.net/`,
  ]) {
    assert.equal((await fetcher.get(url)).reason, "host_not_allowed", url);
  }
  assert.equal(calls.length, before);
});

test("www 로 등록해도 www 없는 주소와 하위 주소를 읽고, 하위 주소로 등록하면 위쪽은 읽지 않는다", async () => {
  const www = setup(() => htmlResponse(), { allowedHost: `www.${HOST}` });
  assert.equal((await www.fetcher.get(`https://${HOST}/`)).ok, true);
  assert.equal((await www.fetcher.get(`https://m.${HOST}/`)).ok, true);
  assert.equal(www.fetcher.domain, HOST);

  const sub = setup(() => htmlResponse(), { allowedHost: `shop.${HOST}` });
  assert.equal((await sub.fetcher.get(`https://shop.${HOST}/`)).ok, true);
  assert.equal((await sub.fetcher.get(`https://www.shop.${HOST}/`)).ok, true);
  assert.equal((await sub.fetcher.get(`https://${HOST}/`)).reason, "host_not_allowed");
  assert.equal((await sub.fetcher.get(`https://blog.${HOST}/`)).reason, "host_not_allowed");
});

test("등록 주소가 될 수 없는 값이면 아무것도 읽지 않는다", async () => {
  const cases = [
    ["", "host_not_allowed"], ["co.kr", "host_not_allowed"], ["www.co.kr", "host_not_allowed"], ["imweb.me", "host_not_allowed"],
    ["www.cafe24.com", "host_not_allowed"], [`https://${HOST}`, "host_not_allowed"], [`${HOST}/path`, "host_not_allowed"],
    [`${HOST}:443`, "host_not_allowed"], ["kr", "host_not_allowed"], ["127.0.0.1", "blocked_address"], ["2130706433", "blocked_address"], ["0x7f.1", "blocked_address"],
    ["localhost", "host_not_allowed"], ["intra.local", "blocked_address"], ["db.internal", "blocked_address"],
  ];
  for (const [allowedHost, reason] of cases) {
    assert.equal(registeredBase(allowedHost).reason, reason, allowedHost);
    assert.equal(registeredBase(allowedHost).base, "");
    const { fetcher, calls } = setup(() => htmlResponse(), { allowedHost });
    const result = await fetcher.get(`https://${HOST}/`);
    assertFixedReason(result);
    assert.equal(calls.length, 0);
  }
  assert.deepEqual(registeredBase(`shop.imweb.me`), { base: "shop.imweb.me", reason: null });
  assert.deepEqual(registeredBase(`WWW.${HOST}`), { base: HOST, reason: null });
});

test("호스트 이름 다듬기와 도메인 포함 여부", () => {
  assert.equal(normalizeHostName(" Example-A.co.kr "), HOST);
  assert.equal(normalizeHostName("한글.kr"), "xn--bj0bj06e.kr");
  for (const value of ["", "a", "a..kr", "-a.kr", "a_b.kr", "a.kr.", "a.kr/x", "a.kr:80", "user@a.kr", "[::1]", "a b.kr", null]) {
    assert.equal(normalizeHostName(value), "", String(value));
  }
  assert.equal(hostInDomain(HOST, HOST), true);
  assert.equal(hostInDomain(`www.${HOST}`, HOST), true);
  assert.equal(hostInDomain(`x${HOST}`, HOST), false);
  assert.equal(hostInDomain(HOST, ""), false);
});

test("네이버 계열 주소는 읽지 않는다", async () => {
  for (const host of ["naver.com", "blog.naver.com", "smartstore.naver.com", "m.place.naver.com", "ssl.pstatic.net", "x.naver.net", "naver.me"]) {
    assert.equal(isNaverHost(host), true, host);
    const { fetcher, calls } = setup(() => htmlResponse(), { allowedHost: host });
    assert.equal((await fetcher.get(`https://${host}/`)).reason, "naver_blocked", host);
    assert.equal(calls.length, 0);
  }
  for (const host of [HOST, "naver.com.example-a.co.kr", "notnaver.com", "mynaver.net"]) assert.equal(isNaverHost(host), false, host);
});

test("DNS 가 돌려준 주소가 하나라도 안쪽이면 요청하지 않는다", async () => {
  const answers = [
    [{ address: "10.0.0.5", family: 4 }],
    [{ address: PUBLIC_V4, family: 4 }, { address: "127.0.0.1", family: 4 }],
    [{ address: PUBLIC_V6, family: 6 }, { address: "fe80::1", family: 6 }],
    [{ address: "::ffff:192.168.0.10", family: 6 }],
    [{ address: "169.254.169.254", family: 4 }],
    [{ address: "100.64.3.3", family: 4 }],
    [{ address: "198.18.0.9", family: 4 }],
    [{ address: "not-an-address", family: 4 }],
    ["10.1.1.1"],
  ];
  for (const answer of answers) {
    const { fetcher, calls } = setup(() => htmlResponse(), { lookup: async () => answer });
    assert.equal((await fetcher.get(`https://${HOST}/`)).reason, "blocked_address", JSON.stringify(answer));
    assert.equal(calls.length, 0);
  }
});

test("DNS 가 실패하거나 비어 있으면 dns 로 끝난다", async () => {
  const failing = setup(() => htmlResponse(), {
    lookup: async () => {
      throw Object.assign(new Error("getaddrinfo ENOTFOUND secret-host"), { code: "ENOTFOUND" });
    },
  });
  const failed = await failing.fetcher.get(`https://${HOST}/`);
  assert.equal(failed.reason, "dns");
  assert.equal(failing.calls.length, 0);
  const empty = setup(() => htmlResponse(), { lookup: async () => [] });
  assert.equal((await empty.fetcher.get(`https://${HOST}/`)).reason, "dns");
});

test("DNS 는 모든 주소를 달라고 묻는다", async () => {
  const { fetcher, lookups } = setup(() => htmlResponse());
  await fetcher.get(`https://www.${HOST}/`);
  assert.equal(lookups[0].hostname, `www.${HOST}`);
  assert.equal(lookups[0].options.all, true);
});

test("정직한 이름으로, 이동은 따라가지 않게 요청한다", async () => {
  const { fetcher, calls } = setup(() => htmlResponse());
  const result = await fetcher.get(`https://${HOST}/about#top`);
  assert.equal(result.ok, true);
  assert.equal(result.status, 200);
  assert.equal(result.url, `https://${HOST}/about`);
  assert.equal(result.contentType, "text/html");
  assert.equal(result.reason, null);
  assert.equal(calls[0].url, `https://${HOST}/about`);
  assert.equal(calls[0].init.method, "GET");
  assert.equal(calls[0].init.redirect, "manual");
  assert.equal(calls[0].init.headers["user-agent"], SITE_CHECK_USER_AGENT);
  assert.equal(SITE_CHECK_USER_AGENT, "MomentInsightSiteCheck/1.0 (+https://insight.momentlabs.co.kr)");
  assert.ok(calls[0].init.signal instanceof AbortSignal);
});

test("도메인 안의 이동은 따라가고, 갈 때마다 주소와 DNS 를 다시 검사한다", async () => {
  const { fetcher, calls, lookups } = setup((url) => {
    if (url === `https://${HOST}/`) return redirectTo(`https://www.${HOST}/`);
    if (url === `https://www.${HOST}/`) return redirectTo("/home", 302);
    return htmlResponse("<html><body>도착</body></html>");
  });
  const result = await fetcher.get(`https://${HOST}/`);
  assert.equal(result.ok, true);
  assert.equal(result.url, `https://www.${HOST}/home`);
  assert.equal(result.redirected, true);
  assert.match(result.text, /도착/);
  assert.deepEqual(calls.map((call) => call.url), [`https://${HOST}/`, `https://www.${HOST}/`, `https://www.${HOST}/home`]);
  // 주입한 fetch 는 붙는 IP 를 정할 수 없어 요청 앞뒤로 한 번씩 조회한다 → 요청 3번에 6번.
  assert.deepEqual(lookups.map((item) => item.hostname), [HOST, HOST, `www.${HOST}`, `www.${HOST}`, `www.${HOST}`, `www.${HOST}`]);
});

test("다른 도메인으로 이동하면 멈추고 redirect_out 으로 끝난다", async () => {
  for (const target of ["https://other.example.net/", "https://smartstore.naver.com/example", `https://${HOST}.other.example.net/`, "//other.example.net/x"]) {
    const { fetcher, calls } = setup(() => redirectTo(target));
    const result = await fetcher.get(`https://${HOST}/`);
    assert.equal(result.reason, "redirect_out", target);
    assert.equal(result.url, `https://${HOST}/`, "바깥 주소를 결과에 담지 않는다");
    assert.equal(calls.length, 1, "바깥으로는 요청하지 않는다");
  }
});

test("이동한 곳이 http·포트·IP·안쪽 주소면 멈춘다", async () => {
  const cases = [
    [`http://${HOST}/`, "not_https"],
    [`https://${HOST}:8443/`, "port"],
    ["https://127.0.0.1/admin", "blocked_address"],
    ["https://[fd00:ec2::254]/", "blocked_address"],
    [`https://user@${HOST}/`, "userinfo"],
  ];
  for (const [target, reason] of cases) {
    const { fetcher, calls } = setup(() => redirectTo(target));
    assert.equal((await fetcher.get(`https://${HOST}/`)).reason, reason, target);
    assert.equal(calls.length, 1);
  }
  // 하위 주소로 이동했는데 그 이름이 안쪽 주소로 풀린다
  const inner = setup(() => redirectTo(`https://intra.${HOST}/`), {
    lookup: async (hostname) => [{ address: hostname.startsWith("intra.") ? "10.0.0.8" : PUBLIC_V4, family: 4 }],
  });
  assert.equal((await inner.fetcher.get(`https://${HOST}/`)).reason, "blocked_address");
  assert.equal(inner.calls.length, 1);
});

test("이동한 곳을 읽어도 되는지 물어보고(allowUrl), 안 되면 그 주소로는 요청하지 않는다", async () => {
  const asked = [];
  const { fetcher, calls } = setup((url) => (url.endsWith("/go") ? redirectTo("/private/x?y=1") : url.endsWith("/ok") ? redirectTo("/open") : htmlResponse()), {
    allowUrl: (url) => {
      asked.push(`${url.pathname}${url.search}`);
      return !url.pathname.startsWith("/private/");
    },
  });
  const stopped = await fetcher.get(`https://${HOST}/go`);
  assert.equal(stopped.reason, "disallowed");
  assert.equal(stopped.url, `https://${HOST}/go`);
  assert.equal(calls.length, 1);
  assert.equal((await fetcher.get(`https://${HOST}/ok`)).ok, true);
  assert.equal((await fetcher.get(`https://${HOST}/private/direct`)).ok, true, "처음 주소는 부르는 쪽이 확인한다");
  assert.deepEqual(asked, ["/private/x?y=1", "/open"]);
  const faulty = setup(() => redirectTo("/next"), { allowUrl: () => "yes" });
  assert.equal((await faulty.fetcher.get(`https://${HOST}/`)).reason, "disallowed", "true 가 아니면 가지 않는다");
});

test("이동이 너무 많거나 갈 곳이 없으면 멈춘다", async () => {
  let step = 0;
  const loop = setup(() => redirectTo(`https://${HOST}/step-${(step += 1)}`));
  const looped = await loop.fetcher.get(`https://${HOST}/`);
  assert.equal(looped.reason, "too_many_redirects");
  assert.equal(loop.calls.length, 4, "처음 한 번 + 이동 3번까지만");

  const none = setup(() => redirectTo(null));
  assert.equal((await none.fetcher.get(`https://${HOST}/`)).reason, "bad_redirect");
  const broken = setup(() => redirectTo("https://exa mple/"));
  assert.equal((await broken.fetcher.get(`https://${HOST}/`)).reason, "bad_redirect");
});

test("html · 글 · xml 만 읽는다", async () => {
  for (const type of ["text/html", "TEXT/HTML; charset=UTF-8", "text/plain", "application/xml", "text/xml;charset=utf-8"]) {
    const { fetcher } = setup(() => new Response("본문", { headers: { "content-type": type } }));
    const result = await fetcher.get(`https://${HOST}/`);
    assert.equal(result.ok, true, type);
    assert.equal(result.text, "본문");
  }
  for (const type of ["image/png", "application/pdf", "application/json", "application/octet-stream", "text/css", "application/xhtml+xml", ""]) {
    const { fetcher } = setup(() => {
      const response = new Response("본문", { headers: type ? { "content-type": type } : {} });
      if (!type) response.headers.delete("content-type");
      return response;
    });
    const result = await fetcher.get(`https://${HOST}/`);
    assert.equal(result.reason, "not_html", type || "(없음)");
    assert.equal(result.text, "");
  }
});

test("머리글이 알려 준 크기가 한도를 넘으면 읽지 않는다", async () => {
  let cancelled = false;
  const body = new ReadableStream({
    pull(controller) {
      controller.enqueue(new Uint8Array(1024));
    },
    cancel() {
      cancelled = true;
    },
  });
  const { fetcher } = setup(() => new Response(body, { headers: { "content-type": "text/html", "content-length": String(1048577) } }));
  const result = await fetcher.get(`https://${HOST}/`);
  assert.equal(result.reason, "too_large");
  assert.equal(result.text, "");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(cancelled, true);
});

test("읽다가 1MB 를 넘으면 그 자리에서 끊는다", async () => {
  let cancelled = false;
  let sent = 0;
  const body = new ReadableStream({
    pull(controller) {
      sent += 64 * 1024;
      controller.enqueue(new Uint8Array(64 * 1024).fill(97));
    },
    cancel() {
      cancelled = true;
    },
  });
  const { fetcher } = setup(() => new Response(body, { headers: { "content-type": "text/html" } }));
  const result = await fetcher.get(`https://${HOST}/`);
  assert.equal(result.reason, "too_large");
  assert.equal(result.text, "");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(cancelled, true, "남은 본문을 받지 않는다");
  assert.ok(sent <= 1048576 + 4 * 64 * 1024, `한도 근처에서 멈춘다: ${sent}`);

  const exact = setup(() => htmlResponse("a".repeat(1048576)));
  assert.equal((await exact.fetcher.get(`https://${HOST}/`)).ok, true, "딱 1MB 는 읽는다");
  const small = setup(() => htmlResponse("a".repeat(2000)), { maxBytes: 1000 });
  assert.equal((await small.fetcher.get(`https://${HOST}/`)).reason, "too_large");
});

test("응답이 오지 않으면 시간 제한으로 끊는다", async () => {
  let aborted = false;
  const { fetcher } = setup(
    (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => {
          aborted = true;
          reject(Object.assign(new Error("This operation was aborted"), { name: "AbortError" }));
        });
      }),
    { timeoutMs: 30 },
  );
  const started = Date.now();
  const result = await fetcher.get(`https://${HOST}/`);
  assert.equal(result.reason, "timeout");
  assert.equal(aborted, true);
  assert.ok(Date.now() - started < 2000);
});

test("본문이 끝나지 않거나 DNS 가 답하지 않아도 시간 제한으로 끊는다", async () => {
  let cancelled = false;
  const stalled = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("<html>"));
    },
    pull() {
      return new Promise(() => {});
    },
    cancel() {
      cancelled = true;
    },
  });
  const slowBody = setup(() => new Response(stalled, { headers: { "content-type": "text/html" } }), { timeoutMs: 30 });
  assert.equal((await slowBody.fetcher.get(`https://${HOST}/`)).reason, "timeout");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(cancelled, true);

  let release = null;
  const slowDns = setup(() => htmlResponse(), {
    timeoutMs: 30,
    lookup: () =>
      new Promise((resolve) => {
        release = () => resolve([{ address: PUBLIC_V4, family: 4 }]);
      }),
  });
  assert.equal((await slowDns.fetcher.get(`https://${HOST}/`)).reason, "timeout");
  assert.equal(slowDns.calls.length, 0);
  release();
});

test("부르는 쪽이 이번 한 번만 더 짧게 끊을 수 있다 (늘릴 수는 없다)", async () => {
  const hanging = (waits) => (_url, init) =>
    new Promise((_resolve, reject) => {
      const started = Date.now();
      init.signal.addEventListener("abort", () => {
        waits.push(Date.now() - started);
        reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
      });
    });
  const longWaits = [];
  const long = setup(hanging(longWaits), { timeoutMs: 5000 });
  assert.equal((await long.fetcher.get(`https://${HOST}/`, { timeoutMs: 20 })).reason, "timeout");
  assert.ok(longWaits[0] < 2500, `기본 제한(5초)보다 훨씬 일찍 끊긴다: ${longWaits[0]}`);

  const shortWaits = [];
  const short = setup(hanging(shortWaits), { timeoutMs: 100 });
  for (const value of [60000, 0, -5, Number.NaN, "10", null]) {
    assert.equal((await short.fetcher.get(`https://${HOST}/`, { timeoutMs: value })).reason, "timeout", String(value));
  }
  assert.ok(shortWaits.every((ms) => ms >= 70 && ms < 4000), `늘어나지 않고, 이상한 값이면 기본 제한을 쓴다: ${shortWaits}`);
});

test("시간 제한은 이동까지 합친 한 번의 읽기 전체에 걸린다", async () => {
  let step = 0;
  const { fetcher, calls } = setup(
    async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
      return redirectTo(`https://${HOST}/step-${(step += 1)}`);
    },
    { timeoutMs: 60, maxRedirects: 50 },
  );
  const result = await fetcher.get(`https://${HOST}/`);
  assert.equal(result.reason, "timeout");
  assert.ok(calls.length <= 4, `60ms 안에 끝난다: ${calls.length}`);
});

test("상태 코드별 실패 이유", async () => {
  const cases = [
    [401, "http_401"], [403, "http_403"], [404, "http_404"], [410, "http_410"], [429, "http_429"], [400, "http_4xx"],
    [418, "http_4xx"], [500, "http_5xx"], [502, "http_5xx"], [503, "http_5xx"], [304, "http_other"], [300, "http_other"],
  ];
  for (const [status, reason] of cases) {
    const { fetcher } = setup(() => new Response(status === 304 ? null : "<html><title>안내</title></html>", { status, headers: { "content-type": "text/html" } }));
    const result = await fetcher.get(`https://${HOST}/`);
    assert.equal(result.ok, false);
    assert.equal(result.status, status);
    assert.equal(result.reason, reason, String(status));
  }
  // 막힌 화면인지 판단할 수 있게 오류 응답의 본문은 넘겨준다(이유는 그대로 상태 코드)
  const blocked = setup(() => new Response("<html><title>Just a moment...</title></html>", { status: 403, headers: { "content-type": "text/html", "cf-mitigated": "challenge" } }));
  const result = await blocked.fetcher.get(`https://${HOST}/`);
  assert.equal(result.reason, "http_403");
  assert.match(result.text, /Just a moment/);
  assert.equal(result.challenge, true);
});

test("X-Robots-Tag 는 판정에 쓰는 글자만 남겨 넘긴다", async () => {
  const { fetcher } = setup(() => htmlResponse("<html></html>", { headers: { "x-robots-tag": "NoIndex, <b>nofollow</b>" } }));
  const result = await fetcher.get(`https://${HOST}/`);
  assert.equal(result.robotsTag, "noindex, b nofollow b");
  const plain = setup(() => htmlResponse());
  assert.equal((await plain.fetcher.get(`https://${HOST}/`)).robotsTag, "");
});

test("응답 뒤 다시 조회했을 때 안쪽 주소로 바뀌어 있으면 응답을 버린다 (주입한 fetch)", async () => {
  let cancelled = false;
  const body = new ReadableStream({
    pull(controller) {
      controller.enqueue(new TextEncoder().encode("<html>안쪽 화면</html>"));
      controller.close();
    },
    cancel() {
      cancelled = true;
    },
  });
  const { fetcher, calls, lookups } = setup(() => new Response(body, { headers: { "content-type": "text/html" } }), {
    lookup: async (_hostname, _options, count) => [{ address: count === 1 ? PUBLIC_V4 : "127.0.0.1", family: 4 }],
  });
  const result = await fetcher.get(`https://${HOST}/`);
  assert.equal(result.reason, "blocked_address");
  assert.equal(result.text, "");
  assert.equal(calls.length, 1);
  assert.equal(lookups.length, 2);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(cancelled, true);
});

test("실패 이유는 고정 코드뿐이고 바깥에서 온 글을 담지 않는다", async () => {
  const secret = "SECRET-INTERNAL-DETAIL";
  const throwers = [
    () => {
      throw new Error(`connect ECONNREFUSED ${secret}`);
    },
    () => Promise.reject(Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error(secret), { code: "ECONNRESET" }) })),
    () => Promise.reject(Object.assign(new Error(secret), { code: "CERT_HAS_EXPIRED" })),
    () => Promise.reject(secret),
    () => redirectTo(`https://other.example.net/${secret}`),
    () => new Response(secret, { status: 500, headers: { "content-type": "image/png" } }),
    () => undefined,
  ];
  const reasons = [];
  for (const thrower of throwers) {
    const { fetcher } = setup(thrower);
    const result = await fetcher.get(`https://${HOST}/`);
    assertFixedReason(result);
    reasons.push(result.reason);
    const { text: _text, ...rest } = result;
    assert.equal(JSON.stringify(rest).includes(secret), false);
    assert.equal(result.text, "");
  }
  assert.deepEqual(reasons, ["network", "network", "tls", "network", "redirect_out", "http_5xx", "http_other"]);
});

test("get 은 어떤 입력에도 예외를 내지 않는다", async () => {
  const { fetcher } = setup(() => htmlResponse());
  for (const input of [undefined, null, 42, {}, [], "https://", "https://%", "https://[", `https://${HOST}/${"a".repeat(3000)}`]) {
    assertFixedReason(await fetcher.get(input));
  }
});

test("글자 집합을 머리글·본문 표시에서 알아내 읽는다", async () => {
  const eucKr = Buffer.from([0xc7, 0xd1, 0xb1, 0xdb]); // '한글' (EUC-KR)
  const byHeader = setup(() => new Response(eucKr, { headers: { "content-type": "text/html; charset=euc-kr" } }));
  assert.equal((await byHeader.fetcher.get(`https://${HOST}/`)).text, "한글");
  const byMeta = setup(() => new Response(Buffer.concat([Buffer.from('<meta charset="euc-kr"><p>'), eucKr, Buffer.from("</p>")]), { headers: { "content-type": "text/html" } }));
  assert.match((await byMeta.fetcher.get(`https://${HOST}/`)).text, /<p>한글<\/p>/);
  const unknownLabel = setup(() => new Response("한글", { headers: { "content-type": "text/html; charset=no-such-set" } }));
  assert.equal((await unknownLabel.fetcher.get(`https://${HOST}/`)).text, "한글");
  const bom = setup(() => new Response(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("한글")]), { headers: { "content-type": "text/plain" } }));
  assert.equal((await bom.fetcher.get(`https://${HOST}/`)).text, "한글");
});

test("요청 수 한도를 넘기면 보내지 않는다 (이동도 한 번으로 센다)", async () => {
  const { fetcher, calls } = setup((url) => (url.endsWith("/go") ? redirectTo(`https://${HOST}/landed`) : htmlResponse()), { maxRequests: 3 });
  assert.equal((await fetcher.get(`https://${HOST}/1`)).ok, true);
  assert.equal((await fetcher.get(`https://${HOST}/go`)).ok, true);
  assert.equal(fetcher.requests, 3);
  assert.equal((await fetcher.get(`https://${HOST}/4`)).reason, "budget");
  assert.equal(calls.length, 3);

  const half = setup((url) => (url.endsWith("/go") ? redirectTo(`https://${HOST}/landed`) : htmlResponse()), { maxRequests: 1 });
  assert.equal((await half.fetcher.get(`https://${HOST}/go`)).reason, "budget");
  assert.equal(half.calls.length, 1);
});

test("본문이 없는 응답과 단순한 가짜 응답도 읽는다", async () => {
  const empty = setup(() => new Response(null, { status: 200, headers: { "content-type": "text/plain" } }));
  const emptyResult = await empty.fetcher.get(`https://${HOST}/robots.txt`);
  assert.equal(emptyResult.ok, true);
  assert.equal(emptyResult.text, "");
  const plain = setup(() => ({ status: 200, headers: new Headers({ "content-type": "text/html" }), text: async () => "<html>가짜</html>" }));
  assert.equal((await plain.fetcher.get(`https://${HOST}/`)).text, "<html>가짜</html>");
});

/* ───────────── 기본 전송: 확인한 IP 로만 붙는다 ───────────── */

function fakeRequestImpl(respond) {
  const seen = [];
  const impl = (options) => {
    seen.push(options);
    const request = new EventEmitter();
    request.destroyed = false;
    request.destroy = () => {
      request.destroyed = true;
    };
    request.end = () => {
      queueMicrotask(() => {
        const answer = respond(options, request);
        if (!answer) return;
        const incoming = Readable.from(answer.chunks || []);
        incoming.statusCode = answer.status ?? 200;
        incoming.headers = answer.headers || {};
        request.emit("response", incoming);
      });
    };
    return request;
  };
  return { impl, seen };
}

const askLookup = (lookup, options) =>
  new Promise((resolve, reject) => {
    lookup("anything.example.net", options, (error, address, family) => (error ? reject(error) : resolve({ address, family })));
  });

test("기본 전송은 확인한 주소로만 붙는다 (이름을 다시 풀지 않는다)", async () => {
  const { impl, seen } = fakeRequestImpl(() => ({ headers: { "content-type": "text/html; charset=utf-8" }, chunks: [Buffer.from("<html>고정</html>")] }));
  const lookups = [];
  const fetcher = createSafeFetcher({
    allowedHost: HOST,
    fetchImpl: createPinnedFetch({ requestImpl: impl }),
    lookup: async (hostname) => {
      lookups.push(hostname);
      return [{ address: PUBLIC_V6, family: 6 }, { address: PUBLIC_V4, family: 4 }];
    },
  });
  const result = await fetcher.get(`https://www.${HOST}/a?b=1`);
  assert.equal(result.ok, true);
  assert.equal(result.text, "<html>고정</html>");
  assert.deepEqual(lookups, [`www.${HOST}`], "확인한 IP 로 붙으므로 응답 뒤 다시 조회하지 않는다");

  const options = seen[0];
  assert.equal(options.hostname, `www.${HOST}`);
  assert.equal(options.servername, `www.${HOST}`);
  assert.equal(options.port, 443);
  assert.equal(options.path, "/a?b=1");
  assert.equal(options.agent, false);
  assert.equal(options.headers["user-agent"], SITE_CHECK_USER_AGENT);
  assert.equal(options.headers.host, `www.${HOST}`);
  // net 이 무엇을 묻든 검사한 주소만 돌려준다. IPv4 를 먼저.
  assert.deepEqual(await askLookup(options.lookup, { all: true }), {
    address: [{ address: PUBLIC_V4, family: 4 }, { address: PUBLIC_V6, family: 6 }],
    family: undefined,
  });
  assert.deepEqual(await askLookup(options.lookup, { family: 0 }), { address: PUBLIC_V4, family: 4 });
  assert.deepEqual(await askLookup(options.lookup, {}), { address: PUBLIC_V4, family: 4 });
});

test("기본 전송은 검사를 통과하지 않은 주소로는 붙지 않는다", async () => {
  const { impl, seen } = fakeRequestImpl(() => ({ headers: { "content-type": "text/html" }, chunks: [] }));
  const pinned = createPinnedFetch({ requestImpl: impl });
  assert.equal(pinned.pinsAddress, true);
  await assert.rejects(pinned(`https://${HOST}/`, { addresses: [{ address: "127.0.0.1", family: 4 }] }), { reason: "blocked_address" });
  await assert.rejects(pinned(`https://${HOST}/`, { addresses: [] }), { reason: "blocked_address" });
  await assert.rejects(pinned(`https://${HOST}/`, {}), { reason: "blocked_address" });
  await assert.rejects(pinned(`http://${HOST}/`, { addresses: [{ address: PUBLIC_V4, family: 4 }] }), { reason: "not_https" });
  assert.equal(seen.length, 0);
  // 섞여 있으면 안쪽 주소는 버리고 통과한 주소로만 붙는다
  await pinned(`https://${HOST}/`, { addresses: [{ address: "10.0.0.1", family: 4 }, { address: PUBLIC_V4, family: 4 }] });
  assert.deepEqual(await askLookup(seen[0].lookup, { all: true }), { address: [{ address: PUBLIC_V4, family: 4 }], family: undefined });
  assert.equal(createPinnedFetch().pinsAddress, true);
});

test("기본 전송은 압축을 풀고, 풀린 크기에도 한도를 건다", async () => {
  const page = "<html><body>압축된 화면</body></html>";
  for (const [encoding, packed] of [["gzip", zlib.gzipSync(page)], ["br", zlib.brotliCompressSync(page)], ["deflate", zlib.deflateSync(page)]]) {
    const { impl } = fakeRequestImpl(() => ({ headers: { "content-type": "text/html", "content-encoding": encoding }, chunks: [packed] }));
    const fetcher = createSafeFetcher({ allowedHost: HOST, fetchImpl: createPinnedFetch({ requestImpl: impl }), lookup: publicLookup });
    assert.equal((await fetcher.get(`https://${HOST}/`)).text, page, encoding);
  }
  const bomb = zlib.gzipSync(Buffer.alloc(3 * 1024 * 1024, 97));
  assert.ok(bomb.length < 100000);
  const { impl, seen } = fakeRequestImpl(() => ({ headers: { "content-type": "text/html", "content-encoding": "gzip", "content-length": String(bomb.length) }, chunks: [bomb] }));
  const fetcher = createSafeFetcher({ allowedHost: HOST, fetchImpl: createPinnedFetch({ requestImpl: impl }), lookup: publicLookup });
  assert.equal((await fetcher.get(`https://${HOST}/`)).reason, "too_large");
  assert.equal(seen.length, 1);

  const odd = fakeRequestImpl(() => ({ headers: { "content-type": "text/html", "content-encoding": "zstd" }, chunks: [Buffer.from("x")] }));
  const oddFetcher = createSafeFetcher({ allowedHost: HOST, fetchImpl: createPinnedFetch({ requestImpl: odd.impl }), lookup: publicLookup });
  assert.equal((await oddFetcher.get(`https://${HOST}/`)).reason, "network");
});

test("기본 전송도 이동·오류·시간 제한을 같은 코드로 돌려준다", async () => {
  const moved = fakeRequestImpl((options) =>
    options.path === "/" ? { status: 301, headers: { location: "https://other.example.net/" }, chunks: [] } : { headers: { "content-type": "text/html" }, chunks: [] },
  );
  const movedFetcher = createSafeFetcher({ allowedHost: HOST, fetchImpl: createPinnedFetch({ requestImpl: moved.impl }), lookup: publicLookup });
  assert.equal((await movedFetcher.get(`https://${HOST}/`)).reason, "redirect_out");
  assert.equal(moved.seen.length, 1);

  const failing = fakeRequestImpl((_options, request) => {
    request.emit("error", Object.assign(new Error("socket hang up SECRET"), { code: "ECONNRESET" }));
    request.emit("error", new Error("둘째 오류도 프로세스를 죽이지 않는다"));
    return null;
  });
  const failingFetcher = createSafeFetcher({ allowedHost: HOST, fetchImpl: createPinnedFetch({ requestImpl: failing.impl }), lookup: publicLookup });
  assert.equal((await failingFetcher.get(`https://${HOST}/`)).reason, "network");

  const expired = fakeRequestImpl((_options, request) => {
    request.emit("error", Object.assign(new Error("certificate has expired"), { code: "CERT_HAS_EXPIRED" }));
    return null;
  });
  const expiredFetcher = createSafeFetcher({ allowedHost: HOST, fetchImpl: createPinnedFetch({ requestImpl: expired.impl }), lookup: publicLookup });
  assert.equal((await expiredFetcher.get(`https://${HOST}/`)).reason, "tls");

  const silent = fakeRequestImpl(() => null);
  const silentFetcher = createSafeFetcher({ allowedHost: HOST, fetchImpl: createPinnedFetch({ requestImpl: silent.impl }), lookup: publicLookup, timeoutMs: 30 });
  assert.equal((await silentFetcher.get(`https://${HOST}/`)).reason, "timeout");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(silent.seen.length, 1);
});
