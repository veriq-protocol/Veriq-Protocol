// Export the built site (dist/) as plain HTML files that work without a server.
//
//   node scripts/export.mjs
//
// Writes:
//   export/<slug>-html/       every page as a .html file with relative links, so you can
//                             double-click index.html, or upload the folder to any web host
//   export/<slug>-html.zip    the same folder, zipped
//   export/<slug>.html        EVERY page in ONE self-contained file (CSS, JavaScript,
//                             fonts and logo inlined), for phones and quick sharing
import { readFileSync, writeFileSync, mkdirSync, rmSync, cpSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, dirname, relative, posix, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
const config = JSON.parse(readFileSync(join(root, "site.config.json"), "utf8"));
const slug = config.brand.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const outRoot = join(root, "export");
const site = join(outRoot, `${slug}-html`);

if (!existsSync(join(dist, "index.html"))) {
  console.error("dist/ is missing: run `node build.mjs` first.");
  process.exit(1);
}

/* ---------- Pages: dist/<route>/index.html -> <route>.html ---------- */
function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}
// signer.html is not a page: it is the sandboxed frame that holds keys (scripts/build-signer.mjs). It is copied
// into the folder as it is, below, and is not part of the single file.
const pages = walk(dist)
  .filter((p) => p.endsWith(".html") && relative(dist, p) !== "signer.html")
  .map((p) => {
    const rel = relative(dist, p).split("\\").join("/");
    if (rel === "404.html") return { src: p, route: "/404", file: "404.html" };
    const route = "/" + rel.replace(/(^|\/)index\.html$/, "");
    const clean = route === "/" ? "/" : route.replace(/\/$/, "");
    return { src: p, route: clean, file: clean === "/" ? "index.html" : clean.slice(1) + ".html" };
  });
const routes = new Set(pages.map((p) => p.route));
// Subresource Integrity needs a CORS response, which file:// cannot give, and ?v= names a file on a server:
// the offline copies load each file by its plain name.
const offline = (html) => html.replace(/\s+integrity="sha384-[^"]+"/g, "").replace(/(["'(]\/(?:css|js)\/[^"'?)]+)\?v=[0-9a-f]+/g, "$1");

const ASSET = /^\/(css|js|fonts|brand)\/|\.(json|svg|png|jpg|mp4|webm|ico|woff2?|js|css)$/;
// Map an absolute site path ("/docs/api#x", "/css/base.css") to a path relative to `fromFile`.
function relativeUrl(url, fromFile) {
  if (!url.startsWith("/") || url.startsWith("//") || url.startsWith("/api/")) return url;
  const [, path, rest] = url.match(/^([^?#]*)(.*)$/);
  const clean = path.replace(/\/+$/, "") || "/";
  let target;
  if (ASSET.test(clean)) target = clean.slice(1);
  else if (routes.has(clean)) target = clean === "/" ? "index.html" : clean.slice(1) + ".html";
  else return url;
  const from = posix.dirname(fromFile);
  let r = posix.relative(from, target);
  if (!r) r = posix.basename(target);
  return r + rest;
}

// Replace only this script's own outputs; other files in export/ (screenshots, notes) stay.
for (const old of [site, join(outRoot, `${slug}-html.zip`), join(outRoot, `${slug}.html`)]) rmSync(old, { recursive: true, force: true });
mkdirSync(site, { recursive: true });

for (const dir of ["js", "fonts", "brand"]) if (existsSync(join(dist, dir))) cpSync(join(dist, dir), join(site, dir), { recursive: true });
const mime = { ".woff2": "font/woff2", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".mp4": "video/mp4", ".webm": "video/webm" };
const dataUri = (file) => {
  const ext = file.slice(file.lastIndexOf("."));
  return `data:${mime[ext] || "application/octet-stream"};base64,${readFileSync(file).toString("base64")}`;
};
// Browsers refuse to load font files over file:// (fonts need CORS), so the
// fonts are embedded in the CSS as data URIs. The .woff2 files stay alongside.
mkdirSync(join(site, "css"), { recursive: true });
for (const f of readdirSync(join(dist, "css")))
  writeFileSync(
    join(site, "css", f),
    readFileSync(join(dist, "css", f), "utf8").replace(/url\(\/fonts\/([^)]+)\)/g, (u, font) => `url(${dataUri(join(dist, "fonts", font))})`),
  );
for (const f of readdirSync(dist)) if (/\.(svg|png|ico|txt)$/.test(f) || f === "signer.html") cpSync(join(dist, f), join(site, f));

// Docs search index: file:// pages cannot fetch JSON, so it also ships as a script.
const index = readFileSync(join(dist, "docs-index.json"), "utf8");
writeFileSync(join(site, "docs-index.json"), index);
writeFileSync(join(site, "docs-index.js"), `window.DOCS_INDEX=${index};\n`);

for (const page of pages) {
  const depth = page.file.split("/").length - 1;
  const rootPrefix = "../".repeat(depth);
  let html = offline(readFileSync(page.src, "utf8"));
  html = html.replace(/\b(href|src|poster|data-src-[a-z0-9-]+)="(\/[^"]*)"/g, (m, attr, url) => `${attr}="${relativeUrl(url, page.file)}"`);
  html = html.replace(/\s*<link rel="preload"[^>]*as="font"[^>]*>/g, "");
  // The page's Content-Security-Policy allows its inline script by hash, and the script changes below.
  html = html.replace(/\s*<meta http-equiv="Content-Security-Policy"[^>]*>/g, "");
  // A web app manifest cannot load from file://, and its icon paths are site-root paths.
  html = html.replace(/\s*<link rel="manifest"[^>]*>/g, "");
  html = html.replace(/window\.SITE=\{/, `window.SITE={"root":${JSON.stringify(rootPrefix)},`);
  mkdirSync(dirname(join(site, page.file)), { recursive: true });
  writeFileSync(join(site, page.file), html);
}

/* ---------- Zip ---------- */
const zipFile = join(outRoot, `${slug}-html.zip`);
try {
  execFileSync("zip", ["-qr", zipFile, `${slug}-html`], { cwd: outRoot });
} catch {
  console.warn("`zip` is not installed: skipped the .zip (the folder is complete).");
}

/* ---------- One HTML file with every page ----------
   Phones open a downloaded .html file on its own (Android hands the browser a
   content:// link), so links to neighbouring files cannot work there. This file
   carries every page, stylesheet, script, font and logo, and a small router
   (scripts/app-shell.js) shows the pages one at a time. */
const decode = (s) => s.replace(/&(amp|lt|gt|quot|#39);/g, (m, e) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" })[e]);
const bundle = { pages: {}, css: {}, js: {}, assets: {}, docsIndex: JSON.parse(index), frame: readFileSync(join(root, "scripts/app-frame.js"), "utf8") };
for (const f of readdirSync(join(dist, "css")))
  bundle.css[f] = readFileSync(join(dist, "css", f), "utf8").replace(/url\(\/fonts\/([^)]+)\)/g, (u, font) => `url(${dataUri(join(dist, "fonts", font))})`);
for (const f of readdirSync(join(dist, "js"))) bundle.js[f] = readFileSync(join(dist, "js", f), "utf8").replace(/<\/script/gi, "<\\/script");
for (const page of pages) {
  const html = offline(readFileSync(page.src, "utf8"));
  const site = JSON.parse(html.match(/window\.SITE=(\{.*?\});<\/script>/)[1]);
  const body = html.slice(html.indexOf("<body>") + 6, html.lastIndexOf("</body>")).trim();
  bundle.pages[site.route] = {
    title: decode(html.match(/<title>([\s\S]*?)<\/title>/)[1]),
    css: [...html.matchAll(/<link rel="stylesheet" href="\/css\/([^"]+)"/g)].map((m) => m[1]),
    js: [...html.matchAll(/<script src="\/js\/([^"]+)" defer><\/script>/g)].map((m) => m[1]),
    site,
    body,
  };
}
// The hero video comes in three sizes; this file carries only the 720p one, so
// the page bodies here name only that one (home.js plays whichever is named).
for (const p of Object.values(bundle.pages)) p.body = p.body.replace(/\s+data-src-(?:webm|mp4)="[^"]*"/g, "");
// Brand images become data URIs (app-shell.js swaps them into the page bodies).
// Only images a page body shows are embedded, plus the logo for the tab icon:
// the preview image and app icons are only named in <head>, which this file does not use.
const bodies = Object.values(bundle.pages).map((p) => p.body).join("\n");
// Files in subfolders (the per-page preview images in brand/og/, shown on /press) are keyed by their path.
for (const f of readdirSync(join(dist, "brand"), { recursive: true }).map((name) => String(name).split(sep).join("/")))
  if (statSync(join(dist, "brand", f)).isFile() && (f === "logo-mark.svg" || bodies.includes(`/brand/${f}`))) bundle.assets[f] = dataUri(join(dist, "brand", f));
if (!bundle.pages["/"] || !bundle.pages["/404"]) throw new Error("The home page and the 404 page are both needed for the single file.");
const home = bundle.pages["/"];
const shellLight = (config.theme && config.theme.light && config.theme.light.page) || "#f2f2f0";
const shellDark = (config.theme && config.theme.dark && config.theme.dark.page) || "#080808";
const icon = bundle.assets["logo-mark.svg"] || "";
const singleFile = join(outRoot, `${slug}.html`);
writeFileSync(
  singleFile,
  `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <title>${home.title.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</title>
    <meta name="description" content="${(readFileSync(join(dist, "index.html"), "utf8").match(/<meta name="description" content="([^"]*)"/) || [])[1] || ""}" />
    <meta name="theme-color" content="${shellLight}" media="(prefers-color-scheme: light)" />
    <meta name="theme-color" content="${shellDark}" media="(prefers-color-scheme: dark)" />
    ${icon ? `<link rel="icon" href="${icon}" type="image/svg+xml" />` : ""}
    <style>
      html, body { height: 100%; margin: 0; overflow: hidden; background: ${shellLight}; }
      html.dark, html.dark body { background: ${shellDark}; }
      iframe.page { position: fixed; inset: 0; width: 100%; height: 100%; border: 0; display: block; opacity: 0; background: transparent; }
      iframe.page.ready { opacity: 1; }
      @media (prefers-reduced-motion: no-preference) { iframe.page { transition: opacity .3s cubic-bezier(.16, 1, .3, 1); } }
      noscript { display: block; padding: 2rem; font: 16px/1.5 system-ui, sans-serif; }
    </style>
  </head>
  <body>
    <noscript>This file needs JavaScript. Open it in Chrome, Safari, Firefox or Edge.</noscript>
    <script id="site-data" type="application/json">${JSON.stringify(bundle).replace(/</g, "\\u003c")}</script>
    <script>
${readFileSync(join(root, "scripts/app-shell.js"), "utf8")}
    </script>
  </body>
</html>
`,
);

const kb = (f) => `${Math.round(statSync(f).size / 1024)} KB`;
console.log(`Exported ${pages.length} pages to ${relative(root, site)}/`);
if (existsSync(zipFile)) console.log(`Zipped: ${relative(root, zipFile)} (${kb(zipFile)})`);
console.log(`Single file: ${relative(root, join(outRoot, `${slug}.html`))} (${kb(join(outRoot, `${slug}.html`))})`);
