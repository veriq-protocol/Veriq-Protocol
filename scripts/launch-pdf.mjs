// Render the launch documents in launch/ to PDF with the site's own fonts.
//
//   node scripts/launch-pdf.mjs            # every document
//   node scripts/launch-pdf.mjs whitepaper # one document
//
// Writes launch/<name>.pdf for each launch/<name>.html listed in DOCS. Pages are served from
// launch/ and public/ (for /css/fonts.css and /fonts/), so no build is needed. Nothing is
// fetched from the network.
//
// Playwright is not a project dependency: install it globally (or set NODE_PATH).
import { readFileSync, existsSync, statSync } from "node:fs";
import { join, dirname, normalize, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const launch = join(root, "launch");
const pub = join(root, "public");
const ORIGIN = "http://launch.local";

// Page size, margins and footers come from each document's CSS (@page and its margin boxes).
const DOCS = ["whitepaper", "one-pager"];
const only = process.argv[2];
const names = DOCS.filter((n) => !only || n === only);
if (!names.length) {
  console.error(`Unknown document "${only}". Choose one of: ${DOCS.join(", ")}`);
  process.exit(1);
}

const types = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
  ".jpg": "image/jpeg",
  ".png": "image/png",
};

const browser = await chromium.launch();
try {
  const context = await browser.newContext();
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== ORIGIN) return route.abort();
    const path = decodeURIComponent(url.pathname);
    for (const base of [launch, pub]) {
      const file = normalize(join(base, path));
      if (file.startsWith(base) && existsSync(file) && statSync(file).isFile()) {
        return route.fulfill({ path: file, contentType: types[extname(file)] || "application/octet-stream" });
      }
    }
    return route.fulfill({ status: 404, body: "" });
  });
  for (const name of names) {
    const page = await context.newPage();
    const problems = [];
    page.on("pageerror", (e) => problems.push(e.message));
    page.on("requestfailed", (r) => problems.push(`failed: ${r.url()}`));
    page.on("response", (r) => r.status() >= 400 && problems.push(`${r.status()}: ${r.url()}`));
    await page.goto(`${ORIGIN}/${name}.html`, { waitUntil: "load" });
    const fontsOk = await page.evaluate(async () => {
      await document.fonts.ready;
      const want = ['600 20px "IBM Plex Mono"', '500 12px "IBM Plex Mono"', '400 12px "Archivo Variable"'];
      await Promise.all(want.map((f) => document.fonts.load(f)));
      return want.every((f) => document.fonts.check(f));
    });
    if (!fontsOk) throw new Error(`${name}: the fonts did not load`);
    if (problems.length) throw new Error(`${name}:\n  ${problems.join("\n  ")}`);
    const out = join(launch, `${name}.pdf`);
    // Tagged, with an outline from the headings, so screen readers and PDF navigation can follow the structure.
    await page.pdf({ path: out, printBackground: true, preferCSSPageSize: true, tagged: true, outline: true });
    await page.close();
    const pdf = readFileSync(out);
    const pages = (pdf.toString("latin1").match(/\/Type\s*\/Page[^s]/g) || []).length;
    console.log(`launch/${name}.pdf  ${pages} pages  ${Math.round(pdf.length / 1024)} KB`);
  }
} finally {
  await browser.close();
}
