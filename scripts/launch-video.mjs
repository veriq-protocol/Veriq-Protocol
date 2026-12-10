// Render the promo video launch/promo.html to MP4.
//
//   node build.mjs && node scripts/launch-video.mjs [out.mp4]
//
// Writes launch/promo.mp4 (or the path given): 1920×1080, 30 fps, H.264, no audio.
//
// 1. Screenshots the built site in dist/ (Identity, Wallet, Vault in the dark theme, a Scanner
//    result and Verify) at 1440×900, device scale 2, into a temporary folder.
// 2. Opens launch/promo.html with those screenshots, the site's fonts and its 3D renderer, calls
//    window.renderFrame(t) for every frame and pipes the frames to ffmpeg.
//
// Requests are answered from dist/, launch/ and the screenshot folder. The only network request
// allowed is the Scanner's read of the public RPC in site.config.json; without it the Scanner
// shot shows its error state. Everything else is aborted.
//
// Needs Playwright (install it globally, or set NODE_PATH) and ffmpeg with libx264 on PATH.
import { readFileSync, existsSync, statSync, mkdtempSync, rmSync } from "node:fs";
import { join, dirname, normalize, extname } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
const launch = join(root, "launch");
const out = process.argv[2] || join(launch, "promo.mp4");
const config = JSON.parse(readFileSync(join(root, "site.config.json"), "utf8"));
const rpcOrigin = config.evm && config.evm.rpc ? new URL(config.evm.rpc).origin : null;
if (!existsSync(join(dist, "js", "scene3d.js"))) {
  console.error("dist/ is missing: run `node build.mjs` first.");
  process.exit(1);
}

const FPS = 30;
const DURATION = 43; // seconds; matches DURATION in launch/promo.html
const SITE = "http://site.local";
const PROMO = "http://promo.local";
// Any deployed contract address works for the Scanner shot; this is the CREATE2 deployer.
const SCAN = "0x4e59b44847b379578588920ca78fbf26c0b4956c";
const SHOTS = [
  ["identity", "/identity", "light", 2600],
  ["wallet", "/wallet", "light", 2600],
  ["vault-dark", "/vault", "dark", 2600],
  ["scanner", `/scanner?address=${SCAN}`, "light", 9000],
  ["verify", "/verify", "light", 2600],
];
const types = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webmanifest": "application/manifest+json",
};
const logo = readFileSync(join(root, "public", "brand", "logo-mark.svg"), "utf8").replace(/<title>.*?<\/title>/s, "");
const shotDir = mkdtempSync(join(tmpdir(), "veriq-promo-"));

// A file inside `base` for a URL path, trying the clean-URL forms the site uses.
function fileIn(base, pathname) {
  const p = normalize(join(base, decodeURIComponent(pathname)));
  if (!p.startsWith(base)) return null;
  for (const c of [p, join(p, "index.html"), `${p}.html`]) if (existsSync(c) && statSync(c).isFile()) return c;
  return null;
}
const serve = (route, file) => route.fulfill({ path: file, contentType: types[extname(file)] || "application/octet-stream" });

const browser = await chromium.launch();
try {
  // 1. Screenshots of the built site.
  for (const [name, path, theme, wait] of SHOTS) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
    await context.addInitScript((t) => localStorage.setItem("site-theme", t), theme);
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (rpcOrigin && url.origin === rpcOrigin) return route.continue();
      if (url.origin !== SITE) return route.abort();
      const file = fileIn(dist, url.pathname);
      return file ? serve(route, file) : route.fulfill({ status: 404, body: "" });
    });
    const page = await context.newPage();
    await page.goto(`${SITE}${path}`, { waitUntil: "load" });
    await page.waitForTimeout(wait);
    await page.screenshot({ path: join(shotDir, `${name}.png`) });
    await context.close();
    console.log(`shot ${name}`);
  }

  // 2. The video.
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== PROMO) return route.abort();
    if (url.pathname === "/") return serve(route, join(launch, "promo.html"));
    if (url.pathname.startsWith("/assets/")) {
      const file = fileIn(launch, url.pathname);
      return file ? serve(route, file) : route.fulfill({ status: 404, body: "" });
    }
    if (url.pathname.startsWith("/shots/")) {
      const file = fileIn(shotDir, url.pathname.slice("/shots".length));
      return file ? serve(route, file) : route.fulfill({ status: 404, body: "" });
    }
    const file = fileIn(dist, url.pathname);
    return file ? serve(route, file) : route.fulfill({ status: 404, body: "" });
  });
  const page = await context.newPage();
  const problems = [];
  page.on("pageerror", (e) => problems.push(e.message));
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  await page.goto(`${PROMO}/`, { waitUntil: "load" });
  await page.evaluate(async (svg) => {
    await document.fonts.ready;
    await Promise.all(['600 64px "IBM Plex Mono"', '500 16px "IBM Plex Mono"', '400 30px "Archivo Variable"'].map((f) => document.fonts.load(f)));
    await Promise.all([...document.images].map((i) => i.decode()));
    if (!window.Scene3D) throw new Error("Scene3D did not load");
    window.setLogo(svg);
  }, logo);

  const ff = spawn(
    "ffmpeg",
    ["-y", "-loglevel", "error", "-f", "image2pipe", "-framerate", String(FPS), "-c:v", "png", "-i", "-",
      "-c:v", "libx264", "-preset", "slow", "-crf", "17", "-pix_fmt", "yuv420p", "-r", String(FPS), "-movflags", "+faststart", out],
    { stdio: ["pipe", "inherit", "inherit"] },
  );
  const closed = new Promise((resolve, reject) => {
    ff.on("error", reject);
    ff.on("close", (code) => (code ? reject(new Error(`ffmpeg exited with ${code}`)) : resolve()));
  });
  const total = Math.round(DURATION * FPS);
  for (let i = 0; i < total; i++) {
    await page.evaluate((t) => window.renderFrame(t), i / FPS);
    const frame = await page.screenshot({ type: "png" });
    if (!ff.stdin.write(frame)) await new Promise((r) => ff.stdin.once("drain", r));
    if (i % (FPS * 5) === 0) console.log(`frame ${i} / ${total}`);
  }
  ff.stdin.end();
  await closed;
  if (problems.length) {
    console.error(`The promo page reported errors:\n${problems.join("\n")}`);
    process.exitCode = 1;
  }
  console.log(`${out}  ${total} frames, ${DURATION} s`);
} finally {
  await browser.close();
  rmSync(shotDir, { recursive: true, force: true });
}
