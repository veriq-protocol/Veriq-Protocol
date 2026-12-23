// Checks the built site in dist/ without a browser. Run after `npm run build`:
//   node scripts/check-site.mjs
// - every internal link, script, stylesheet, image and video points at a file that exists
//   (clean URLs resolve the way GitHub Pages and scripts/serve.mjs resolve them);
// - every #fragment on an internal link names an id on the target page;
// - no template token ({{NAME}}, or {NAME} written by mistake) or build marker (<!--if:...-->) is left in pages, scripts or the docs index;
// - every page has a title, a description, a canonical link (and og:url) naming the page's own address and a
//   preview image that exists;
// - links to pages end with a slash ("/docs/"): GitHub Pages answers "/docs" with a redirect;
// - the Content-Security-Policy allows the page's inline script by its exact hash;
// - the docs search index points at pages and sections that exist;
// - sitemap.xml lists only pages that exist, and lists every page except 404.
// Meta descriptions outside 70-160 characters are reported as notes, not problems.
// Exits non-zero with a list of problems.
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname, relative, extname, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
const config = JSON.parse(readFileSync(join(root, "site.config.json"), "utf8"));
const SITE_URL = String(config.url || "").replace(/\/+$/, "");
if (!existsSync(join(dist, "index.html"))) {
  console.error("dist/ has no index.html. Run `npm run build` first.");
  process.exit(1);
}

const walk = (dir) => readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]));
const files = walk(dist);
// signer.html is the sandboxed signing frame (scripts/build-signer.mjs): not a page, so no metadata and no sitemap entry.
const pages = files.filter((f) => f.endsWith(".html") && relative(dist, f) !== "signer.html");
const problems = [];
const problem = (file, msg) => problems.push(`${relative(dist, file) || "dist"}: ${msg}`);

// The same lookup as GitHub Pages: the path itself, then <path>/index.html, then <path>.html.
function resolve(pathname) {
  let p;
  try {
    p = normalize(decodeURIComponent(pathname));
  } catch {
    return null;
  }
  const base = join(dist, p);
  if (!base.startsWith(dist)) return null;
  for (const c of [base, join(base, "index.html"), base + ".html"]) if (existsSync(c) && statSync(c).isFile()) return c;
  return null;
}

const idCache = new Map();
function idsOf(file) {
  if (!idCache.has(file)) {
    const html = readFileSync(file, "utf8");
    idCache.set(file, new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])));
  }
  return idCache.get(file);
}

// The page's own URL path, for resolving relative links.
const urlPathOf = (file) => {
  const rel = "/" + relative(dist, file).split("\\").join("/");
  return rel.endsWith("/index.html") ? rel.slice(0, -"index.html".length) : rel;
};

// {{NAME}} tokens, a token written with single braces by mistake ({NAME}), and build markers.
const LEFTOVER = /\{\{[A-Z0-9_]+\}\}|(?<![{$\w])\{[A-Z][A-Z0-9_]{2,}\}(?!\})|<!--(?:if|else|endif):[a-z]+-->/;
let links = 0;
const notes = [];
const unescape = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

for (const file of pages) {
  const html = readFileSync(file, "utf8");
  const here = urlPathOf(file);
  const m = html.match(LEFTOVER);
  if (m) problem(file, `template text left in the page: ${m[0]}`);

  // Head: title, description, canonical and preview image.
  if (!/<title>[^<]+<\/title>/.test(html)) problem(file, "no <title>");
  if (!/<meta name="description" content="[^"]+"/.test(html)) problem(file, "no meta description");
  const is404 = relative(dist, file) === "404.html";
  if (SITE_URL && !is404 && !/<link rel="canonical" href="https:\/\/[^"]+\/"/.test(html)) problem(file, "no canonical link ending in / (Pages redirects addresses without it)");
  if (SITE_URL && !is404) {
    const own = SITE_URL + here;
    const canonical = html.match(/<link rel="canonical" href="([^"]+)"/)?.[1];
    const ogUrl = html.match(/<meta property="og:url" content="([^"]+)"/)?.[1];
    if (canonical && canonical !== own) problem(file, `canonical link ${canonical} is not the page's own address ${own}`);
    if (ogUrl !== own) problem(file, `og:url ${ogUrl || "(missing)"} is not the page's own address ${own}`);
  }
  const description = html.match(/<meta name="description" content="([^"]*)"/)?.[1];
  if (description && !is404) {
    const n = [...unescape(description)].length;
    if (n < 70 || n > 160) notes.push(`${relative(dist, file)}: meta description is ${n} characters (aim for 70-160)`);
  }
  // The CSP allows exactly one inline script, by hash; a changed bootstrap without a new hash would stop the page.
  const csp = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/)?.[1];
  if (!csp) problem(file, "no Content-Security-Policy");
  else {
    const policy = unescape(csp);
    for (const [, inline] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
      const hash = createHash("sha256").update(inline).digest("base64");
      if (!policy.includes(`'sha256-${hash}'`)) problem(file, "an inline script is not allowed by the Content-Security-Policy hash");
    }
    if (html.indexOf("Content-Security-Policy") > html.indexOf("<script")) problem(file, "the Content-Security-Policy comes after a script");
  }
  const og = html.match(/<meta property="og:image" content="([^"]+)"/);
  if (!og) problem(file, "no og:image");
  else {
    const u = new URL(og[1], SITE_URL || "https://example.invalid");
    if (SITE_URL && u.origin !== new URL(SITE_URL).origin) problem(file, `og:image is on another site: ${og[1]}`);
    else if (!resolve(u.pathname)) problem(file, `og:image file is missing: ${u.pathname}`);
  }

  // Links and assets. Inline scripts are skipped: their strings are not links.
  const body = html.replace(/<script(?![^>]*\ssrc=)[^>]*>[\s\S]*?<\/script>/g, "");
  for (const [, attr, value] of body.matchAll(/\s(href|src|poster)="([^"]*)"/g)) {
    if (!value || /^(https?:|mailto:|tel:|data:|blob:|javascript:)/i.test(value) || value.startsWith("//")) continue;
    links++;
    let url;
    try {
      url = new URL(value, "http://site.invalid" + here);
    } catch {
      problem(file, `unparsable ${attr}="${value}"`);
      continue;
    }
    const target = url.pathname === here || value.startsWith("#") ? file : resolve(url.pathname);
    if (!target) {
      problem(file, `${attr}="${value}" points at nothing`);
      continue;
    }
    if (attr === "href" && value.startsWith("/") && target.endsWith("index.html") && !url.pathname.endsWith("/"))
      problem(file, `href="${value}" needs a trailing slash (${url.pathname}/): Pages redirects the address without it`);
    const frag = decodeURIComponent(url.hash.slice(1));
    if (frag && target.endsWith(".html") && !idsOf(target).has(frag)) problem(file, `${attr}="${value}": no id="${frag}" on ${relative(dist, target)}`);
  }
}

// Subresource Integrity: every script and stylesheet tag names the sha384 of the file it loads, and its ?v= the same content.
for (const file of pages) {
  const html = readFileSync(file, "utf8");
  for (const [tag] of html.matchAll(/<(?:script\s[^>]*\bsrc|link\s[^>]*\brel="stylesheet")[^>]*>/g)) {
    const ref = tag.match(/\s(?:src|href)="([^"]+)"/)?.[1] || "";
    if (/^(https?:)?\/\//.test(ref)) continue;
    const sri = tag.match(/\sintegrity="sha384-([^"]+)"/)?.[1];
    const url = new URL(ref, "http://site.invalid/");
    const target = resolve(url.pathname);
    if (!sri) problem(file, `${ref} has no integrity attribute`);
    else if (target && createHash("sha384").update(readFileSync(target)).digest("base64") !== sri) problem(file, `${ref}: integrity does not match the file`);
    const v = url.searchParams.get("v");
    if (target && v !== createHash("sha256").update(readFileSync(target)).digest("hex").slice(0, 12)) problem(file, `${ref}: ?v= does not match the file`);
  }
}

// integrity.json lists every other file in dist/ with its SHA-256.
{
  const listFile = join(dist, "integrity.json");
  if (!existsSync(listFile)) problem(listFile, "missing");
  else {
    const list = JSON.parse(readFileSync(listFile, "utf8"));
    const listed = new Map(list.files.map((f) => [f.path, f]));
    for (const f of files) {
      const rel = relative(dist, f).split("\\").join("/");
      if (rel === "integrity.json") continue;
      const entry = listed.get(rel);
      if (!entry) problem(listFile, `does not list ${rel}`);
      else if (entry.sha256 !== createHash("sha256").update(readFileSync(f)).digest("hex")) problem(listFile, `wrong SHA-256 for ${rel}`);
      listed.delete(rel);
    }
    for (const rel of listed.keys()) problem(listFile, `lists a file that does not exist: ${rel}`);
  }
}

// Scripts and the docs index are text the visitor sees too.
for (const file of files.filter((f) => [".js", ".json", ".css", ".webmanifest", ".txt", ".xml"].includes(extname(f)))) {
  if (file.includes(`${join("js", "privy")}`)) continue; // third-party bundle
  const m = readFileSync(file, "utf8").match(LEFTOVER);
  if (m) problem(file, `template text left: ${m[0]}`);
}

// Docs search index: every entry opens a page (with a trailing slash) and, with a #fragment, a section on it.
{
  const indexFile = join(dist, "docs-index.json");
  if (existsSync(indexFile)) {
    for (const e of JSON.parse(readFileSync(indexFile, "utf8"))) {
      const url = new URL(e.href, "http://site.invalid/");
      const target = resolve(url.pathname);
      if (!target) problem(indexFile, `${e.href} points at nothing`);
      else {
        if (!url.pathname.endsWith("/")) problem(indexFile, `${e.href} needs a trailing slash`);
        const frag = decodeURIComponent(url.hash.slice(1));
        if (frag && !idsOf(target).has(frag)) problem(indexFile, `${e.href}: no id="${frag}" on ${relative(dist, target)}`);
      }
    }
  }
}

// Sitemap: every listed URL exists; every page except 404 is listed.
if (SITE_URL) {
  const sm = join(dist, "sitemap.xml");
  if (!existsSync(sm)) problem(sm, "missing");
  else {
    const listed = [...readFileSync(sm, "utf8").matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => new URL(m[1]));
    const listedFiles = new Set();
    for (const u of listed) {
      if (u.origin !== new URL(SITE_URL).origin) problem(sm, `URL on another site: ${u.href}`);
      const f = resolve(u.pathname);
      if (!f) problem(sm, `lists a page that does not exist: ${u.href}`);
      else listedFiles.add(f);
    }
    for (const f of pages) if (relative(dist, f) !== "404.html" && !listedFiles.has(f)) problem(f, "not in sitemap.xml");
  }
}

if (notes.length) console.log(`Notes (not problems):\n` + notes.map((n) => "  - " + n).join("\n"));
if (problems.length) {
  console.error(`${problems.length} problem${problems.length === 1 ? "" : "s"} in dist/:\n` + problems.map((p) => "  - " + p).join("\n"));
  process.exit(1);
}
console.log(`dist/ is consistent: ${pages.length} pages, ${links} internal links and assets, all resolved.`);
