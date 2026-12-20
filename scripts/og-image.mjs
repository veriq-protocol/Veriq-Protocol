// Render the link-preview image and the app icons into public/brand/.
//
//   node build.mjs && node scripts/og-image.mjs [scene]
//
// Writes:
//   public/brand/og.png                1200×630 preview for og:image / twitter:image
//   public/brand/og/<page>.png         1200×630 preview for each app page and for the docs
//                                      (build.mjs uses one when it exists for a page's route)
//   public/brand/apple-touch-icon.png  180×180 home-screen icon
//   public/brand/icon-512.png          512×512 icon for site.webmanifest
//
// The icons are drawn from public/brand/app-icon.svg; the preview uses logo-mark.svg.
// The committed PNGs were then reduced to 256 colours (Pillow, Floyd–Steinberg
// dither) to keep them small; that step is optional.
//
// [scene] changes the 3D scene of og.png only (default: lattice).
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
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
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
// Per-page previews: the page's own 3D scene and caption, with the page named in large type.
const PAGES = [
  { slug: "identity", title: "Identity", line: "Create an ML-DSA-44 key in your browser and link it to your wallet.", scene: "lattice", fig: "Module lattice", formula: "t = As + e", right: "FIPS 204", app: "Identity" },
  { slug: "wallet", title: "Wallet", line: "Send ETH and tokens that move only if your ML-DSA-44 key signed the transfer.", scene: "gyro", fig: "Signature gimbal", formula: "ECDSA 65 B · ML-DSA-44 2,420 B", right: "Attested", app: "Wallet" },
  { slug: "vault", title: "Vault", line: "Deposits that only an ML-DSA-44 signature can withdraw.", scene: "shells", fig: "Custody layers", formula: "id = sha256(prefix ‖ pk)", right: "Checked on-chain", app: "Vault" },
  { slug: "scanner", title: "Scanner", line: "Inspect a wallet's public cryptographic exposure.", scene: "radar", fig: "Exposure radar", formula: "Q = d·G", right: "Read-only", app: "Scanner" },
  { slug: "verify", title: "Verify", line: "Prove you hold your key, or check any published proof.", scene: "commitment", fig: "Identity commitment", formula: "Verify(pk, M, σ)", right: "Proof v1", app: "Verify" },
  { slug: "monitor", title: "Quantum Monitor", line: "Published estimates, standards and deadlines for the quantum threat to elliptic-curve signatures.", scene: "bloch", fig: "Bloch sphere", formula: "|ψ⟩ = α|0⟩ + β|1⟩", right: "Sources cited" },
  { slug: "token", title: "Token", line: "Token details, and how to check them on-chain before you buy.", scene: "token", fig: "Token", formula: `${network}`, right: "Verify first" },
  { slug: "deploy", title: "Deploy", line: "Deploy the verifier, registry and vault to their fixed addresses. No owner, no admin key.", scene: "exposure", data: { state: "contract" }, fig: "Contract account", formula: "CREATE2 · fixed salt", right: "No owner key" },
  { slug: "docs", title: "Docs", line: "How the keys, signed digests, contracts, proofs and Scanner work.", scene: "field", fig: "Interference field", formula: "FIPS 204 · EIP-155", right: "32 pages" },
  { slug: "stats", title: "Stats", line: "Registered wallets, proofs, attested transfers and vault activity, counted live from on-chain events.", scene: "lattice", fig: "Module lattice", formula: "eth_getLogs · directorySize()", right: "Live" },
  { slug: "integrity", title: "Verify this site", line: "The commit and the SHA-256 of every file this site serves. Check them in your browser, or rebuild and compare.", scene: "commitment", fig: "Hash commitment", formula: "sha256(file) · sha384 SRI", right: "Reproducible" },
  { slug: "start", title: "First steps", line: "Five steps on the testnet, from a new ML-DSA-44 identity to a vault deposit.", scene: "shells", fig: "Custody layers", formula: "Chain 46630", right: "Testnet ETH, no value" },
  { slug: "lab", title: "Signature Lab", line: "Make a throwaway ML-DSA-44 key, sign any text, and check it in your browser and on-chain.", scene: "commitment", fig: "Identity commitment", formula: "Verify(pk, M, σ) = true", right: "Free eth_call" },
  { slug: "backup", title: "Test your backup", line: "Check that your encrypted backup opens and holds the registered key, before you need it.", scene: "shells", fig: "Custody layers", formula: "PBKDF2 · AES-256-GCM", right: "Nothing saved" },
  { slug: "agents", title: "Agents", line: "Post-quantum agents, each with its own key, a picture, a token on a fixed curve and a signed log.", scene: "lattice", fig: "Module lattice", formula: "(1 ETH + E) × T = K", right: "No protocol fee", app: "Agents" },
  { slug: "agent", title: "Agent", line: "One post-quantum agent: its identity, its token's curve and its signed log.", scene: "commitment", fig: "Identity commitment", formula: "Verify(pk, act, σ) = true", right: "Signed log", app: "Agent" },
  { slug: "protection", title: "Protection report", line: "Which assets an ML-DSA-44 key guards for a wallet, and which only its ECDSA key does.", scene: "radar", fig: "Exposure radar", formula: "ECDSA | ML-DSA-44", right: "Read-only" },
];

const cardHtml = (card) => `${head(`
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
  .apps b { font-weight: 500; background: var(--ink); color: var(--page); padding: 0 6px; margin: 0 -6px; }
  .page .copy { top: ${M + 44 + 50}px; }
  .page .eyebrow { margin-bottom: 26px; }
  .page .brand { gap: 12px; margin: 0 0 16px; font: 600 20px/1 var(--font-mono); letter-spacing: -0.02em; }
  .page .brand img { width: 40px; height: 40px; }
  .page h1 { font-size: 68px; }
  .page h1.long { font-size: 60px; }
  .page .tagline { margin-top: 24px; font-size: 25px; }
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
<body><div class="card${card ? " page" : ""}">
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
    ${
      card
        ? `<div class="brand"><img src="${logoUri}" alt="" /><span>${esc(brand)}</span></div>
    <h1${card.title.length > 12 ? ' class="long"' : ""}>${esc(card.title)}</h1>
    <p class="tagline">${esc(card.line)}</p>`
        : `<div class="brand"><img src="${logoUri}" alt="" /><h1>${esc(brand)}</h1></div>
    <p class="tagline">${esc(tagline)}</p>`
    }
    <p class="apps">${apps.map((a) => (card && card.app === a ? `<b>/${a}</b>` : `<span>/${a}</span>`)).join("")}</p>
  </div>
  <figure class="fig" style="margin:0">
    <figcaption class="fig-bar"><span><i></i>Fig. 01 · ${esc(card ? card.fig : "Module lattice")}</span><span>3D</span></figcaption>
    <canvas width="${FIG.w - 2}" height="${FIG.h - 2 - 35 - 33}"></canvas>
    <div class="fig-foot"><span class="formula">${esc(card ? card.formula : "t = As + e")}</span><span>${esc(card ? card.right : "FIPS 204")}</span></div>
  </figure>
  <div class="foot"><span>${esc(host || "No tracking · Keys stay on your device")}</span><span>Docs · Scanner · Token</span></div>
</div>
<script>window.SITE = ${JSON.stringify({ brand, short: config.short, ca: config.ca || "", route: "/og" })};</script>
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

const pages = { "/og.html": cardHtml(null), "/icon-180.html": iconHtml(180), "/icon-512.html": iconHtml(512) };
for (const card of PAGES) pages[`/og-${card.slug}.html`] = cardHtml(card);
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

  const drawCard = async (path, scene, data, file) => {
  await page.goto(`${ORIGIN}${path}`, { waitUntil: "load" });
  await page.evaluate(
    async ({ scene, data, colors }) => {
      await document.fonts.ready;
      await Promise.all([
        document.fonts.load('600 64px "IBM Plex Mono"'),
        document.fonts.load('500 12px "IBM Plex Mono"'),
        document.fonts.load('400 27px "Archivo Variable"'),
      ]);
      const canvas = document.querySelector("canvas");
      const ctx = canvas.getContext("2d");
      if (!window.Scene3D) throw new Error("Scene3D did not load");
      window.Scene3D.drawStill(ctx, scene, data, {
        x: 0,
        y: 0,
        w: canvas.width,
        h: canvas.height,
        t: 3.2,
        colors: { ink: colors.ink, page: colors.surface, muted: colors.muted, font: '"IBM Plex Mono", monospace' },
      });
    },
    { scene, data, colors },
  );
  await page.screenshot({ path: file, clip: { x: 0, y: 0, width: W, height: H } });
  };
  await drawCard("/og.html", SCENE, {}, join(brandDir, "og.png"));
  mkdirSync(join(brandDir, "og"), { recursive: true });
  for (const card of PAGES) await drawCard(`/og-${card.slug}.html`, card.scene, card.data || {}, join(brandDir, "og", `${card.slug}.png`));
  // Alt text for each preview, read by build.mjs.
  const alt = Object.fromEntries(PAGES.map((card) => [card.slug, `${brand} ${card.title}: ${card.line} Beside it, a line drawing titled ${card.fig}.`]));
  writeFileSync(join(brandDir, "og", "alt.json"), `${JSON.stringify(alt, null, 2)}\n`);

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
  ...PAGES.map((card) => [`og/${card.slug}.png`, W, H]),
  ["apple-touch-icon.png", 180, 180],
  ["icon-512.png", 512, 512],
]) {
  const buf = readFileSync(join(brandDir, name));
  const size = [buf.readUInt32BE(16), buf.readUInt32BE(20)];
  if (size[0] !== w || size[1] !== h) throw new Error(`${name} is ${size.join("×")}, expected ${w}×${h}`);
  console.log(`public/brand/${name}  ${w}×${h}  ${Math.round(buf.length / 1024)} KB`);
}
