// 대표 주소와 sitemap — 빌드(build-vercel-static.mjs)와 시험이 같이 읽는다(2026-10-29).
// 공개 화면과 안내 글 목록은 public-open-pages.mjs 가 맡는다. 예전 안내 두 편도 같은 틀로 옮겼다(2026-12-25).
export const SITE_URL = "https://insight.momentlabs.co.kr";

// 색인을 막아 둔 쪽(/privacy · /terms 는 noindex)은 넣지 않는다 — 서치콘솔에 제출하면 '제출했지만 noindex' 경고가 된다(2026-12-24).
export function sitemapXml(siteUrl = SITE_URL, paths = []) {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...["/", ...paths].map((path) => `  <url><loc>${siteUrl}${path}</loc></url>`),
    "</urlset>",
    "",
  ].join("\n");
}
