// Render the link-preview image and the app icons into public/brand/.
//
//   node build.mjs && node scripts/og-image.mjs [scene]
//
// Writes:
//   public/brand/og.png                1200×630 preview for og:image / twitter:image
//   public/brand/apple-touch-icon.png  180×180 home-screen icon
//   public/brand/icon-512.png          512×512 icon for site.webmanifest
//
// The icons are drawn from public/brand/app-icon.svg; the preview uses logo-mark.svg.
// The committed PNGs were then reduced to 256 colours (Pillow, Floyd–Steinberg
// dither) to keep them small; that step is optional.
//
// The page is drawn with the site's own built CSS, fonts and 3D renderer from
// dist/ (dist/js/scene3d.js), so the image follows site.config.json: brand,
// tagline, network and the light theme colours. Run it again after changing
// those, then rebuild. The PNGs are committed, so `node build.mjs` itself does
// not need Playwright.
//
// Playwright is not a project dependency: install it globally (or set
// NODE_PATH). Nothing is fetched from the network: every request is answered
// from dist/ and anything else is aborted.
import { readFileSync, existsSync } from "node:fs";
import { join, dirname, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
const brandDir = join(root, "public", "brand");
const config = JSON.parse(readFileSync(join(root, "site.config.json"), "utf8"));
if (!existsSync(join(dist, "js", "scene3d.js"))) {
  console.error("dist/ is missing: run `node build.mjs` first.");
  process.exit(1);
}

const SCENE = process.argv[2] || "lattice";
const ORIGIN = "http://og.local";
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const light = (config.theme && config.theme.light) || {};
const colors = {
  page: light.page || "#f2f2f0",
  surface: light.surface || "#fff",
  ink: light.ink || "#111",
  muted: light.muted || "#666",
  border: light.border || "#d0d0d0",
};
const brand = config.brand;
const tagline = (config.tagline || "").trim() || "Post-Quantum Security Infrastructure";
const network = config.evm && config.evm.rpc ? config.evm.name : (config.chain || "Robinhood Chain").trim();
const host = (config.url || "").trim().replace(/^https?:\/\//, "").replace(/\/$/, "");
const apps = ["Identity", "Wallet", "Vault", "Scanner", "Verify"];
const logo = readFileSync(join(brandDir, "logo-mark.svg"), "utf8");
const logoUri = `data:image/svg+xml;base64,${Buffer.from(logo).toString("base64")}`;

const head = (extra) => `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8" />
<link rel="stylesheet" href="/css/fonts.css" />
<link rel="stylesheet" href="/css/base.css" />
<link rel="stylesheet" href="/css/theme.css" />
<style>
  :root { --page:${colors.page}; --surface:${colors.surface}; --ink:${colors.ink}; --muted:${colors.muted}; --border:${colors.border}; }
  html, body { margin: 0; padding: 0; background: var(--page); color: var(--ink); overflow: hidden; }
  ${extra}
</style></head>`;

// 1200×630 preview card. Layout and type follow the scanner's share card.
const W = 1200;
const H = 630;
const M = 36;
const FIG = { x: 640, y: M + 44 + 26, w: W - M - 30 - 640, h: H - M - 60 - (M + 44 + 26) };
const ogHtml = `${head(`
  .card { position: relative; width: ${W}px; height: ${H}px; background: var(--page); }
  .grid { position: absolute; inset: ${M}px; border: 1.5px solid var(--ink);
    background-image: linear-gradient(to right, color-mix(in srgb, var(--ink) 6%, transparent) 1px, transparent 1px),
      linear-gradient(to bottom, color-mix(in srgb, var(--ink) 6%, transparent) 1px, transparent 1px);
    background-size: 24px 24px; background-position: -1px -1px; }
  .cross { position: absolute; width: 24px; height: 24px; }
  .cross::before, .cross::after { content: ""; position: absolute; background: var(--ink); }
  .cross::before { left: 0; right: 0; top: 11.5px; height: 1px; }
  .cross::after { top: 0; bottom: 0; left: 11.5px; width: 1px; }
  .strip { position: absolute; left: ${M}px; right: ${M}px; top: ${M}px; height: 44px; background: var(--ink); color: var(--page);
    display: flex; align-items: center; justify-content: space-between; padding: 0 20px; box-sizing: border-box;
    font: 600 15px/1 var(--font-mono); letter-spacing: 0.04em; text-transform: uppercase; }
  .strip span + span { font-weight: 500; font-size: 14px; }
  .copy { position: absolute; left: ${M + 34}px; top: ${M + 44 + 58}px; width: ${FIG.x - M - 34 - 36}px; }
  .eyebrow { display: flex; align-items: center; gap: 10px; margin: 0 0 34px; color: var(--muted); font: 500 14px/1 var(--font-mono); letter-spacing: 0.06em; text-transform: uppercase; }
  .eyebrow i { width: 9px; height: 9px; background: var(--ink); }
  .brand { display: flex; align-items: center; gap: 20px; }
  .brand img { width: 84px; height: 84px; flex: none; }
  h1 { margin: 0; font: 600 64px/0.98 var(--font-mono); letter-spacing: -0.065em; }
  .tagline { margin: 30px 0 0; font: 400 27px/1.32 var(--font-body); color: var(--muted); max-width: 30ch; }
  .apps { display: flex; flex-wrap: wrap; gap: 6px 18px; margin: 34px 0 0; padding: 18px 0 0; border-top: 1px solid var(--ink);
    font: 500 17px/1.2 var(--font-mono); }
  .fig { position: absolute; left: ${FIG.x}px; top: ${FIG.y}px; width: ${FIG.w}px; height: ${FIG.h}px; box-sizing: border-box;
    background: var(--surface); border: 1px solid var(--ink); display: grid; grid-template-rows: 35px 1fr 33px; }
  .fig-bar, .fig-foot { display: flex; align-items: center; justify-content: space-between; padding: 0 14px;
    color: var(--muted); font: 500 12px/1 var(--font-mono); letter-spacing: 0.05em; text-transform: uppercase; }
  .fig-bar { border-bottom: 1px solid color-mix(in srgb, var(--ink) 30%, transparent); color: var(--ink); }
  .fig-bar span:first-child { display: flex; align-items: center; gap: 9px; }
  .fig-bar i { width: 7px; height: 7px; background: var(--ink); }
  .fig-foot .formula { text-transform: none; letter-spacing: 0; font-size: 13px; }
  .fig-foot { border-top: 1px solid color-mix(in srgb, var(--ink) 30%, transparent); }
  canvas { display: block; width: 100%; height: 100%; }
  .foot { position: absolute; left: ${M + 34}px; right: ${M + 30}px; bottom: ${M + 18}px; display: flex; justify-content: space-between;
    color: var(--muted); font: 400 13px/1 var(--font-mono); letter-spacing: 0.02em; }
  .foot::before { content: ""; position: absolute; left: -34px; right: -30px; top: -19px; height: 1px; background: var(--ink); opacity: 0.25; }
`)}
<body><div class="card">
  <div class="grid"></div>
  ${[
    [M, M],
    [W - M, M],
    [M, H - M],
    [W - M, H - M],
  ]
    .map(([x, y]) => `<i class="cross" style="left:${x - 12}px;top:${y - 12}px"></i>`)
    .join("")}
  <div class="strip"><span>${esc(brand)}</span><span>Post-quantum security</span></div>
  <div class="copy">
    <p class="eyebrow"><i></i>${esc(network)} · ML-DSA-44</p>
    <div class="brand"><img src="${logoUri}" alt="" /><h1>${esc(brand)}</h1></div>
    <p class="tagline">${esc(tagline)}</p>
    <p class="apps">${apps.map((a) => `<span>/${a}</span>`).join("")}</p>
  </div>
  <figure class="fig" style="margin:0">
    <figcaption class="fig-bar"><span><i></i>Fig. 01 · Module lattice</span><span>3D</span></figcaption>
    <canvas width="${FIG.w - 2}" height="${FIG.h - 2 - 35 - 33}"></canvas>
    <div class="fig-foot"><span class="formula">t = As + e</span><span>FIPS 204</span></div>
  </figure>
  <div class="foot"><span>${esc(host || "No accounts · No tracking · Keys stay on your device")}</span><span>Docs · Scanner · Token</span></div>
</div>
<script>window.SITE = ${JSON.stringify({ brand, short: config.short, route: "/og" })};</script>
<script src="/js/site.js"></script>
<script src="/js/scene3d.js"></script>
</body></html>`;

// Icons: public/brand/app-icon.svg drawn edge to edge. It is the logo's tile
// without the rounded corners (iOS and Android round them themselves), and the
// mark stays inside the central 80% circle, so the 512 icon also works as a
// maskable icon. Without app-icon.svg the logo mark is centred on the page colour.
const appIconFile = join(brandDir, "app-icon.svg");
const appIconUri = existsSync(appIconFile)
  ? `data:image/svg+xml;base64,${Buffer.from(readFileSync(appIconFile, "utf8")).toString("base64")}`
  : "";
const iconHtml = (size) => `${head(`
  body { width: ${size}px; height: ${size}px; display: grid; place-items: center; }
  img { width: ${appIconUri ? size : Math.round(size * 0.66)}px; height: ${appIconUri ? size : Math.round(size * 0.66)}px; display: block; }
`)}<body><img src="${appIconUri || logoUri}" alt="" /></body></html>`;

const pages = { "/og.html": ogHtml, "/icon-180.html": iconHtml(180), "/icon-512.html": iconHtml(512) };
const types = { ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".woff2": "font/woff2", ".svg": "image/svg+xml" };

const browser = await chromium.launch();
try {
  const context = await browser.newContext({ deviceScaleFactor: 1, viewport: { width: W, height: H } });
  // Serve everything from dist/; block anything else, so nothing leaves the machine.
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== ORIGIN) return route.abort();
    if (pages[url.pathname]) return route.fulfill({ contentType: "text/html; charset=utf-8", body: pages[url.pathname] });
    const file = normalize(join(dist, decodeURIComponent(url.pathname)));
    if (!file.startsWith(dist) || !existsSync(file)) return route.fulfill({ status: 404, body: "" });
    const ext = file.slice(file.lastIndexOf("."));
    return route.fulfill({ path: file, contentType: types[ext] });
  });
  const page = await context.newPage();
  const problems = [];
  page.on("pageerror", (e) => problems.push(e.message));
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));

  await page.goto(`${ORIGIN}/og.html`, { waitUntil: "load" });
  await page.evaluate(
    async ({ scene, colors }) => {
      await document.fonts.ready;
      await Promise.all([
        document.fonts.load('600 64px "IBM Plex Mono"'),
        document.fonts.load('500 12px "IBM Plex Mono"'),
        document.fonts.load('400 27px "Archivo Variable"'),
      ]);
      const canvas = document.querySelector("canvas");
      const ctx = canvas.getContext("2d");
      if (!window.Scene3D) throw new Error("Scene3D did not load");
      window.Scene3D.drawStill(ctx, scene, {}, {
        x: 0,
        y: 0,
        w: canvas.width,
        h: canvas.height,
        t: 3.2,
        colors: { ink: colors.ink, page: colors.surface, muted: colors.muted, font: '"IBM Plex Mono", monospace' },
      });
    },
    { scene: SCENE, colors },
  );
  await page.screenshot({ path: join(brandDir, "og.png"), clip: { x: 0, y: 0, width: W, height: H } });

  for (const size of [180, 512]) {
    await page.setViewportSize({ width: size, height: size });
    await page.goto(`${ORIGIN}/icon-${size}.html`, { waitUntil: "load" });
    await page.evaluate(() => document.fonts.ready);
    const name = size === 180 ? "apple-touch-icon.png" : "icon-512.png";
    await page.screenshot({ path: join(brandDir, name), clip: { x: 0, y: 0, width: size, height: size } });
  }
  if (problems.length) console.warn(`Page reported:\n  ${problems.join("\n  ")}`);
} finally {
  await browser.close();
}

// Check the PNG headers: width and height are big-endian at bytes 16 and 20.
for (const [name, w, h] of [
  ["og.png", W, H],
  ["apple-touch-icon.png", 180, 180],
  ["icon-512.png", 512, 512],
]) {
  const buf = readFileSync(join(brandDir, name));
  const size = [buf.readUInt32BE(16), buf.readUInt32BE(20)];
  if (size[0] !== w || size[1] !== h) throw new Error(`${name} is ${size.join("×")}, expected ${w}×${h}`);
  console.log(`public/brand/${name}  ${w}×${h}  ${Math.round(buf.length / 1024)} KB`);
}
