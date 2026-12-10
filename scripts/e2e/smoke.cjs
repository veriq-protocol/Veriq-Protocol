// Browser smoke test: opens every page of the built site on a desktop and on a phone.
//   npm run build && node scripts/e2e/smoke.cjs
// Fails on: an uncaught error or unhandled rejection in a page, a same-site file that does not load,
// or a page wider than the screen. Requests to other sites (the public RPC, the explorer) are
// blocked, so every page must also cope with the network being unavailable.
// Needs Playwright with Chromium: npm i --no-save playwright && npx playwright install chromium
const { chromium } = require("playwright");
const { spawn } = require("node:child_process");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const root = join(__dirname, "..", "..");
const PORT = Number(process.env.SMOKE_PORT || 4391);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const VIEWS = [
  { name: "desktop", viewport: { width: 1280, height: 800 }, colorScheme: "light" },
  { name: "phone", viewport: { width: 390, height: 844 }, colorScheme: "dark", isMobile: true, hasTouch: true, deviceScaleFactor: 1 },
];

function routes() {
  const sitemap = readFileSync(join(root, "dist", "sitemap.xml"), "utf8");
  const paths = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => new URL(m[1]).pathname);
  return [...new Set([...paths, "/this-page-does-not-exist"])];
}

async function waitForServer() {
  for (let i = 0; i < 50; i++) {
    try {
      if ((await fetch(ORIGIN + "/")).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("the local server did not start");
}

(async () => {
  const server = spawn(process.execPath, [join(root, "scripts", "serve.mjs"), String(PORT)], { stdio: "ignore" });
  const failures = [];
  let browser;
  try {
    await waitForServer();
    browser = await chromium.launch();
    const paths = routes();
    for (const view of VIEWS) {
      const { name, ...options } = view;
      const context = await browser.newContext(options);
      await context.route("**/*", (route) => (route.request().url().startsWith(ORIGIN) ? route.continue() : route.abort()));
      for (const path of paths) {
        const page = await context.newPage();
        const errors = [];
        page.on("pageerror", (e) => errors.push(`uncaught: ${e.message}`));
        page.on("response", (res) => {
          const missingPage = path === "/this-page-does-not-exist" && res.url() === ORIGIN + path;
          if (res.url().startsWith(ORIGIN) && res.status() >= 400 && !missingPage) errors.push(`${res.status()} ${res.url().slice(ORIGIN.length)}`);
        });
        page.on("requestfailed", (req) => {
          if (req.url().startsWith(ORIGIN) && req.failure()?.errorText !== "net::ERR_ABORTED") errors.push(`failed ${req.url().slice(ORIGIN.length)}: ${req.failure()?.errorText}`);
        });
        try {
          await page.goto(ORIGIN + path, { waitUntil: "load", timeout: 30000 });
          await page.waitForTimeout(700);
          const width = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, win: window.innerWidth }));
          if (width.doc > width.win + 1) errors.push(`page is ${width.doc}px wide on a ${width.win}px screen`);
        } catch (e) {
          errors.push(`did not load: ${e.message.split("\n")[0]}`);
        }
        await page.close();
        const line = `${errors.length ? "FAIL" : "ok  "} ${name.padEnd(7)} ${path}`;
        console.log(errors.length ? `${line}\n       ${errors.join("\n       ")}` : line);
        if (errors.length) failures.push(`${name} ${path}`);
      }
      await context.close();
    }
    const total = paths.length * VIEWS.length;
    if (failures.length) {
      console.error(`\n${failures.length} of ${total} page loads failed.`);
      process.exitCode = 1;
    } else console.log(`\nAll ${total} page loads passed.`);
  } finally {
    if (browser) await browser.close();
    server.kill();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
