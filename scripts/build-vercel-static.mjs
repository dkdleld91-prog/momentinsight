import fs from "node:fs/promises";
import path from "node:path";
import { SITE_URL, sitemapXml } from "./public-guide-pages.mjs";
import { OPEN_ARTICLE_PATHS, OPEN_PATHS, openPageFiles, serviceIntroHtml } from "./public-open-pages.mjs";

const root = process.cwd();
const sourceDir = path.join(root, "src/pages");
const publicDir = path.join(root, "public");
const outputDir = path.join(root, "dist");
const siteUrl = SITE_URL;

const pages = {
  home: "home.html",
  admin: "admin.html",
  client: "client.html",
  privacy: "privacy.html",
  // 이용약관(2026-11-03 신설)과 개인정보처리방침 이전 버전(v1.0, 개정 공고 때 열람용).
  terms: "terms.html",
  "privacy-v1-0": "privacy-v1-0.html",
  // 없는 주소는 Vercel 기본 문자열 대신 이 안내 페이지(홈·뉴스·가입·로그인 링크)로 답한다(2026-09-07).
  "404": "404.html",
};

async function exists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function findPage(fileName) {
  const direct = path.join(sourceDir, fileName);
  if (await exists(direct)) {
    const stat = await fs.lstat(direct);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new Error(`배포 대상 HTML은 일반 파일이어야 합니다: ${fileName}`);
    }
    return direct;
  }

  const normalized = fileName.normalize("NFD");
  const files = await fs.readdir(sourceDir);
  const match = files.find((item) => item.normalize("NFD") === normalized);
  if (!match) {
    throw new Error(`배포 대상 HTML 파일을 찾지 못했습니다: ${fileName}`);
  }
  const matchedPath = path.join(sourceDir, match);
  const stat = await fs.lstat(matchedPath);
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error(`배포 대상 HTML은 일반 파일이어야 합니다: ${fileName}`);
  }
  return matchedPath;
}

async function copyDirectory(from, to) {
  await fs.mkdir(to, { recursive: true });
  const entries = await fs.readdir(from, { withFileTypes: true });
  for (const entry of entries) {
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    if (entry.isDirectory()) {
      await copyDirectory(source, target);
    } else if (entry.isFile()) {
      await fs.copyFile(source, target);
    } else {
      throw new Error(`public 폴더에는 일반 파일과 폴더만 허용됩니다: ${source}`);
    }
  }
}

await fs.rm(outputDir, { recursive: true, force: true });
await fs.mkdir(outputDir, { recursive: true });

if (await exists(publicDir)) {
  await copyDirectory(publicDir, outputDir);
}

for (const [alias, fileName] of Object.entries(pages)) {
  const source = await findPage(fileName);
  await fs.copyFile(source, path.join(outputDir, `${alias}.html`));
}

// 예전 홈은 /home("서비스 소개")으로 내보내고, 첫 화면(/)과 새 공개 화면은 src/open 에서 만든다(2026-12-24).
await fs.writeFile(path.join(outputDir, "home.html"), serviceIntroHtml(await fs.readFile(await findPage(pages.home), "utf8")), "utf8");

// 공개 화면과 안내 글: dist/guide/<slug>.html → cleanUrls 로 /guide/<slug>
await fs.mkdir(path.join(outputDir, "guide"), { recursive: true });
const openPages = openPageFiles();
for (const [file, html] of openPages) {
  const target = path.join(outputDir, file);
  if (await exists(target)) throw new Error(`공개 화면이 다른 파일을 덮어씁니다: ${file}`);
  await fs.writeFile(target, html, "utf8");
}

await fs.writeFile(
  path.join(outputDir, "robots.txt"),
  ["User-agent: *", "Allow: /", `Sitemap: ${siteUrl}/sitemap.xml`, ""].join("\n"),
  "utf8"
);

await fs.writeFile(path.join(outputDir, "sitemap.xml"), sitemapXml(siteUrl, [...OPEN_PATHS, ...OPEN_ARTICLE_PATHS, "/home"]), "utf8");

console.log(JSON.stringify({
  ok: true,
  outputDir: "dist",
  pages: {
    "/": "index.html",
    "/home.html": "home.html",
    "/admin.html": "admin.html",
    "/client.html": "client.html",
    ...Object.fromEntries([...openPages.keys()].filter((file) => file !== "index.html").map((file) => [`/${file.replace(/\.html$/, "")}`, file])),
  },
}, null, 2));
