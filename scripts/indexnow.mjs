// Tells search engines that take IndexNow (Bing, Yandex, Seznam, Naver and others) about the site's pages.
//
//   node scripts/indexnow.mjs            submit every URL in the live /sitemap.xml
//   node scripts/indexnow.mjs URL...     submit only these URLs (each must be on config.url)
//   node scripts/indexnow.mjs --dry-run  print what would be sent, send nothing
//
// The key is the file public/<key>.txt, whose content is the key itself. The build copies it to the site root,
// so https://<site>/<key>.txt proves that whoever submits owns the site. The key is public by design: it only
// lets someone ask for pages of this site to be crawled again. Run it after a deploy that changed pages; there
// is no need to run it for every commit. Needs Node 18 or later and no packages.
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const config = JSON.parse(readFileSync(join(root, "site.config.json"), "utf8"));
const SITE = String(config.url || "").trim().replace(/\/$/, "");
if (!SITE) {
  console.error("site.config.json has no url, so there is nothing to submit.");
  process.exit(2);
}
const host = new URL(SITE).host;

const keys = readdirSync(join(root, "public"))
  .filter((f) => /^[0-9a-f]{8,128}\.txt$/.test(f))
  .filter((f) => readFileSync(join(root, "public", f), "utf8").trim() === f.slice(0, -4));
if (keys.length !== 1) {
  console.error(`Expected one IndexNow key file in public/ (<key>.txt holding the key), found ${keys.length}.`);
  process.exit(2);
}
const key = keys[0].slice(0, -4);
const keyLocation = `${SITE}/${key}.txt`;

const dryRun = process.argv.includes("--dry-run");
const given = process.argv.slice(2).filter((a) => !a.startsWith("--"));

async function get(url) {
  const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return res.text();
}

let urlList = given;
if (!urlList.length) {
  const xml = await get(`${SITE}/sitemap.xml`);
  urlList = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].trim());
}
const foreign = urlList.filter((u) => new URL(u).host !== host);
if (foreign.length) {
  console.error(`Not on ${host}: ${foreign.join(", ")}`);
  process.exit(2);
}
if (!urlList.length) {
  console.error("No URLs to submit.");
  process.exit(2);
}

// The search engines fetch the key file before they accept the list, so check that it is live first.
if (!dryRun) {
  const live = (await get(keyLocation)).trim();
  if (live !== key) {
    console.error(`${keyLocation} does not hold the key yet. Deploy the site first.`);
    process.exit(1);
  }
}

const body = { host, key, keyLocation, urlList };
console.log(`${urlList.length} URL(s) for ${host}, key file ${keyLocation}`);
if (dryRun) {
  console.log(JSON.stringify(body, null, 2));
  process.exit(0);
}

const res = await fetch("https://api.indexnow.org/indexnow", {
  method: "POST",
  headers: { "content-type": "application/json; charset=utf-8" },
  body: JSON.stringify(body),
  signal: AbortSignal.timeout(30000),
});
// 200: accepted. 202: accepted, the key is still being checked. Anything else is a refusal.
const meaning = {
  200: "accepted",
  202: "accepted; the key will be checked shortly",
  400: "bad request",
  403: "key not valid (key file missing or different)",
  422: "URLs do not belong to the host, or the key does not match",
  429: "too many requests; try again later",
}[res.status] || "unexpected answer";
console.log(`IndexNow answered ${res.status}: ${meaning}`);
const text = (await res.text()).trim();
if (text) console.log(text.slice(0, 500));
process.exit(res.status === 200 || res.status === 202 ? 0 : 1);
