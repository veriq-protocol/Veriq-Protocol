// Checks that the live site answers and that its TLS certificate is not about to expire.
//
//   node scripts/uptime.mjs [--report file.md] [--failures file.txt]
//
// What it checks, against config.url in site.config.json (https://veriqprotocol.com):
//   - every URL in /sitemap.xml returns 200 with an HTML page that names the brand;
//   - robots.txt, favicon.ico, the web manifest, the preview image and the main script return 200;
//   - an unknown path returns 404, http:// redirects to https://, and www. redirects to the bare domain;
//   - the certificate is trusted, covers the domain and has at least MIN_DAYS days left.
// A request that fails is tried again up to twice, so one dropped connection does not raise an alarm.
//
// It prints a Markdown report (also written to --report, and to the job summary on GitHub Actions),
// writes the names of the failing checks to --failures (empty when all pass), and exits 1 on any failure.
// Used by .github/workflows/uptime.yml. Needs Node 18 or later and no packages.
import { readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import tls from "node:tls";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const config = JSON.parse(readFileSync(join(root, "site.config.json"), "utf8"));
const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : "";
};
const SITE = new URL(String(process.env.UPTIME_URL || config.url || "").trim() || "https://example.invalid");
if (SITE.hostname === "example.invalid") {
  console.error("site.config.json has no url, so there is nothing to check.");
  process.exit(2);
}
const BRAND = config.brand;
const MIN_DAYS = Number(process.env.UPTIME_MIN_CERT_DAYS || 14);
const TIMEOUT = 20000;

const results = [];
const record = (name, ok, detail) => results.push({ name, ok, detail });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function request(url, { redirect = "follow" } = {}) {
  let last;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const started = Date.now();
    try {
      const res = await fetch(url, { redirect, signal: AbortSignal.timeout(TIMEOUT), headers: { "user-agent": "uptime-check" } });
      const body = redirect === "follow" ? await res.text() : "";
      return { res, body, ms: Date.now() - started, attempt };
    } catch (e) {
      last = e;
      if (attempt < 3) await sleep(5000 * attempt);
    }
  }
  return { error: last && (last.cause?.code || last.name || String(last)), attempt: 3 };
}

async function page(url) {
  const r = await request(url);
  const path = new URL(url).pathname;
  if (r.error) return record(`GET ${path}`, false, `no answer after 3 tries (${r.error})`);
  const type = r.res.headers.get("content-type") || "";
  const ok = r.res.status === 200 && type.includes("text/html") && /<title>[^<]+<\/title>/.test(r.body) && r.body.includes(BRAND);
  record(`GET ${path}`, ok, ok ? `200 in ${r.ms} ms` : `status ${r.res.status}, ${type || "no content type"}${r.res.status === 200 ? ", page does not look like the site" : ""}`);
}

async function asset(path, typePattern) {
  const r = await request(new URL(path, SITE));
  if (r.error) return record(`GET ${path}`, false, `no answer after 3 tries (${r.error})`);
  const type = r.res.headers.get("content-type") || "";
  const ok = r.res.status === 200 && typePattern.test(type);
  record(`GET ${path}`, ok, ok ? `200 in ${r.ms} ms` : `status ${r.res.status}, ${type || "no content type"}`);
}

async function redirect(name, from, to) {
  const r = await request(from, { redirect: "manual" });
  if (r.error) return record(name, false, `no answer after 3 tries (${r.error})`);
  const location = r.res.headers.get("location") || "";
  const ok = r.res.status >= 300 && r.res.status < 400 && new URL(location, from).href === to;
  record(name, ok, ok ? `${r.res.status} to ${to}` : `status ${r.res.status}, location ${location || "none"}`);
}

function certificate(host) {
  return new Promise((resolve) => {
    const socket = tls.connect({ host, port: 443, servername: host, timeout: TIMEOUT }, () => {
      const cert = socket.getPeerCertificate();
      const authorized = socket.authorized;
      const reason = socket.authorizationError;
      socket.end();
      resolve({ cert, authorized, reason });
    });
    socket.on("timeout", () => {
      socket.destroy();
      resolve({ error: "timeout" });
    });
    socket.on("error", (e) => resolve({ error: e.code || e.message }));
  });
}

// Pages from the sitemap.
const sitemap = await request(new URL("/sitemap.xml", SITE));
let urls = [];
if (sitemap.error || sitemap.res.status !== 200) {
  record("GET /sitemap.xml", false, sitemap.error ? `no answer after 3 tries (${sitemap.error})` : `status ${sitemap.res.status}`);
  urls = [new URL("/", SITE).href];
} else {
  urls = [...sitemap.body.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].trim()).filter((u) => new URL(u).host === SITE.host);
  record("GET /sitemap.xml", urls.length > 0, `${urls.length} pages listed`);
}
for (let i = 0; i < urls.length; i += 6) await Promise.all(urls.slice(i, i + 6).map(page));

// Files every page needs, and the 404 page.
await asset("/robots.txt", /^text\/plain/);
await asset("/favicon.ico", /^image\//);
await asset("/site.webmanifest", /json/);
await asset("/brand/og.png", /^image\/png/);
await asset("/js/site.js", /javascript/);
{
  const path = `/uptime-check-${Date.now()}`;
  const r = await request(new URL(path, SITE));
  if (r.error) record("GET an unknown path", false, `no answer after 3 tries (${r.error})`);
  else record("GET an unknown path", r.res.status === 404, `status ${r.res.status}`);
}

// Redirects.
await redirect("http:// redirects to https://", `http://${SITE.host}/`, `https://${SITE.host}/`);
if (!SITE.hostname.startsWith("www.")) await redirect("www redirects to the bare domain", `https://www.${SITE.host}/`, `https://${SITE.host}/`);

// Certificate.
{
  const c = await certificate(SITE.hostname);
  if (c.error) record("TLS certificate", false, `could not connect (${c.error})`);
  else {
    const expires = new Date(c.cert.valid_to);
    const days = Math.floor((expires - Date.now()) / 86400000);
    const names = String(c.cert.subjectaltname || "");
    const covers = names.split(/,\s*/).some((n) => n === `DNS:${SITE.hostname}` || (n.startsWith("DNS:*.") && SITE.hostname.endsWith(n.slice(5)) && SITE.hostname.split(".").length === n.slice(4).split(".").length));
    const ok = c.authorized && covers && days >= MIN_DAYS;
    const issuer = c.cert.issuer ? c.cert.issuer.O || c.cert.issuer.CN || "" : "";
    record(
      "TLS certificate",
      ok,
      !c.authorized
        ? `not trusted (${c.reason})`
        : !covers
          ? `does not cover ${SITE.hostname} (${names})`
          : `${days} days left, expires ${expires.toISOString().slice(0, 10)}${issuer ? `, issued by ${issuer}` : ""}${days < MIN_DAYS ? ` (less than ${MIN_DAYS})` : ""}`,
    );
  }
}

// Report.
const failed = results.filter((r) => !r.ok);
const lines = [
  failed.length ? `### ${SITE.host}: ${failed.length} of ${results.length} checks failed` : `### ${SITE.host}: all ${results.length} checks passed`,
  "",
  `Checked at ${new Date().toISOString().replace(/\.\d+Z$/, "Z")}.`,
  "",
  "| Check | Result | Detail |",
  "| --- | --- | --- |",
  ...[...failed, ...results.filter((r) => r.ok)].map((r) => `| ${r.name} | ${r.ok ? "OK" : "**FAILED**"} | ${r.detail.replace(/\|/g, "\\|")} |`),
  "",
];
const report = lines.join("\n");
console.log(report);
if (arg("--report")) writeFileSync(arg("--report"), report);
if (arg("--failures")) writeFileSync(arg("--failures"), failed.map((r) => r.name).join("\n") + (failed.length ? "\n" : ""));
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${report}\n`);
process.exit(failed.length ? 1 : 0);
