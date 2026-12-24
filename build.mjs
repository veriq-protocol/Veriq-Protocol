// Static site builder — no dependencies.
// Reads src/ + public/ and writes the finished site to dist/.
// Brand name, links and RPC endpoint come from site.config.json.
import { readFileSync, writeFileSync, mkdirSync, rmSync, cpSync, readdirSync, statSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { buildPrivy } from "./scripts/build-privy.mjs";
import { buildCore, deployments } from "./scripts/build-core.mjs";
import { buildSigner } from "./scripts/build-signer.mjs";
import { buildLogin } from "./scripts/build-login.mjs";
import { getAddress } from "viem";

const root = dirname(fileURLToPath(import.meta.url));
const config = JSON.parse(readFileSync(join(root, "site.config.json"), "utf8"));
const dist = join(root, "dist");

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
// Escaped URL text with line-break opportunities after "/" and before ".", so long URLs wrap at sensible points on phones.
const urlText = (s) => esc(s).replace(/\/+/g, "$&<wbr>").replace(/\./g, "<wbr>.");
const slug = config.brand.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

const NAV = [
  ["/identity", "/Identity"],
  ["/wallet", "/Wallet"],
  ["/vault", "/Vault"],
  ["/scanner", "/Scanner"],
  ["/verify", "/Verify"],
  ["/monitor", "/Monitor"],
  ["/agents", "/Agents"],
  ["/token", "/Token"],
  ["/docs", "/Docs"],
];

const X_ICON =
  '<svg viewBox="0 0 24 24" width="17" height="17" fill="currentColor" aria-hidden="true"><path d="M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.64 7.584H.47l8.6-9.835L0 1.154h7.594l5.243 6.932 6.064-6.933Zm-1.29 19.492h2.039L6.488 3.24H4.3L17.61 20.645Z"></path></svg>';

// "@handle" for twitter:site, from an x.com or twitter.com profile URL.
const X_HANDLE = ((config.x || "").trim().match(/^https:\/\/(?:www\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})\/?$/) || [])[1] || "";

function xLink() {
  const url = (config.x || "").trim();
  return url
    ? `<a class="x-social-link" href="${esc(url)}" target="_blank" rel="noopener noreferrer" aria-label="${esc(config.brand)} on X (opens in a new tab)" title="${esc(config.brand)} on X">${X_ICON}</a>`
    : `<span class="x-social-link" role="link" aria-disabled="true" aria-label="X profile coming soon" title="X profile coming soon">${X_ICON}</span>`;
}

// Telegram's mark (Simple Icons "telegram", CC0). Shown only when config.telegram is set.
const TG_ICON =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0a12 12 0 0 0-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z"></path></svg>';

// The Telegram group (config.telegram): a t.me link, checked by the build.
const TG = String(config.telegram || "").trim();
if (TG && !/^https:\/\/t\.me\/[A-Za-z0-9_]{5,32}\/?$/.test(TG)) throw new Error(`telegram must be a https://t.me/<name> link, not "${TG}"`);

function tgLink() {
  return TG
    ? `<a class="x-social-link tg-social-link" href="${esc(TG)}" target="_blank" rel="noopener noreferrer" aria-label="${esc(config.brand)} on Telegram (opens in a new tab)" title="${esc(config.brand)} on Telegram">${TG_ICON}</a>`
    : "";
}

// GitHub's mark (Octicons "mark-github", MIT). Shown only when config.repo is set.
const GH_ICON =
  '<svg viewBox="0 0 16 16" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z"></path></svg>';

function ghLink() {
  return REPO
    ? `<a class="x-social-link gh-social-link" href="${esc(REPO)}" target="_blank" rel="noopener noreferrer" aria-label="${esc(config.brand)} on GitHub (opens in a new tab)" title="${esc(config.brand)} on GitHub">${GH_ICON}</a>`
    : "";
}

const COPY_ICON =
  '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" aria-hidden="true"><path d="M5.5 5.5h8v8h-8zM2.5 10V2.5H10"></path></svg>';

function caBlock() {
  const ca = (config.ca || "").trim();
  const value = ca
    ? `<details class="hero-contract-details"><summary title="Show full contract address">${esc(ca.slice(0, 6))}…${esc(ca.slice(-4))}<svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="m3 4.5 3 3 3-3" fill="none" stroke="currentColor"></path></svg></summary><code>${esc(ca)}</code></details>`
    : `<span class="hero-contract-placeholder">Coming soon</span>`;
  return `<div class="hero-contract" role="group" aria-label="Token contract address" data-ca="${esc(ca)}"><abbr class="hero-contract-label" title="Contract address">CA</abbr>${value}<button type="button" class="hero-contract-copy" aria-label="Copy contract address" title="${ca ? "Copy contract address" : "Contract address coming soon"}"${ca ? "" : " disabled"}>${COPY_ICON}</button><span role="status" class="hero-contract-feedback" data-feedback="false"></span></div>`;
}

/* ---------- Settlement chain name ---------- */
const CHAIN = (config.chain || "Robinhood").trim();

function chainAttribution() {
  const light = (config.chainLogo || "").trim();
  const dark = (config.chainLogoDark || "").trim() || light;
  const img = (src, cls) =>
    `<img alt="" loading="lazy" width="22" height="22" decoding="async" class="${cls}" style="color: transparent" src="${esc(src)}" />`;
  const logos = light ? img(light, "closing-chain-light") + img(dark, "closing-chain-dark") : "";
  return `<div class="postq-chain-attribution">${logos}<span>Built on ${esc(CHAIN)}</span></div>`;
}

function navLinks(route) {
  return NAV.map(
    ([href, text]) =>
      `<a aria-label="${text}" href="${href}"${route === href ? ' aria-current="page"' : route.startsWith(href + "/") ? ' aria-current="true"' : ""}><span aria-hidden="true">${text}</span></a>`,
  ).join("");
}

// The scanner reads an EVM chain when config.evm names an RPC endpoint.
const EVM_NET = config.evm && config.evm.rpc ? config.evm : null;
const SCAN_NET = EVM_NET ? EVM_NET.name : CHAIN;
/* Optional second network (site.config.json → testnet). Visitors switch between the two in the menu
   or with ?network=testnet; the contract addresses are the same on both (CREATE2 depends only on code). */
const TESTNET = EVM_NET && config.testnet && config.testnet.rpc ? { currency: "ETH", faucet: "", ...config.testnet } : null;
if (TESTNET) {
  const bad = (msg) => {
    throw new Error(`site.config.json testnet: ${msg}`);
  };
  if (!Number.isSafeInteger(TESTNET.chainId) || TESTNET.chainId <= 0) bad("chainId must be a positive integer");
  if (TESTNET.chainId === Number(EVM_NET.chainId)) bad("chainId must differ from evm.chainId");
  for (const k of ["rpc", "explorer", "faucet"]) if (TESTNET[k] && !/^https:\/\//.test(TESTNET[k])) bad(`${k} must be an https:// URL`);
  if (!TESTNET.name) bad("name is required");
}
// The menu's network switch (and the deploy page's): rendered only when a testnet is configured.
const NETWORK_SWITCH = TESTNET
  ? `<div class="network-switch" role="group" aria-label="Network"><span class="network-switch-label">Network</span><button type="button" data-network="mainnet" aria-pressed="true">Mainnet</button><button type="button" data-network="testnet" aria-pressed="false">Testnet</button></div>`
  : "";

/* ---------- Token page ----------
   Everything shown comes from site.config.json (`ca`, `token`, `evm`). Empty
   fields render as "To be announced" rather than placeholder numbers. */
const TOKEN = config.token || {};
const TICKER = (TOKEN.ticker || "").trim().replace(/^\$/, "");
const TOKEN_ALLOCATION = (Array.isArray(TOKEN.allocation) ? TOKEN.allocation : [])
  .map((a) => ({ label: String(a.label || "").trim(), percent: Number(a.percent), note: String(a.note || "").trim() }))
  .filter((a) => a.label && a.percent > 0);
{
  const sum = TOKEN_ALLOCATION.reduce((n, a) => n + a.percent, 0);
  if (TOKEN_ALLOCATION.length && Math.abs(sum - 100) > 0.01) console.warn(`token.allocation adds up to ${sum}%, not 100%.`);
}
function tokenTokens() {
  const ca = (config.ca || "").trim();
  const ticker = TICKER;
  const name = (TOKEN.name || "").trim() || `${config.short} token`;
  const explorer = EVM_NET ? EVM_NET.explorer.replace(/\/$/, "") : "";
  const caUrl = ca && explorer ? `${explorer}/address/${ca}` : "";
  const tba = '<span class="token-tba">To be announced</span>';
  const tokenUrl = ca && explorer ? `${explorer}/token/${ca}` : "";
  const contract = ca
    ? `<code class="token-ca" data-ca="${esc(ca)}">${esc(ca)}</code><div class="token-ca-actions"><button type="button" class="pq-button" data-token="copy">Copy address</button><a class="pq-button ghost" href="${esc(caUrl)}" target="_blank" rel="noopener noreferrer">View on explorer <span>↗</span></a>${EVM_NET ? `<button type="button" class="pq-button ghost" data-token="add-token">Add ${esc(ticker ? `$${ticker}` : config.short)} to wallet</button>` : ""}</div><p class="token-wallet-status" data-token="add-token-status" role="status"></p><p class="token-ca-status" data-token="code" role="status">Checking the contract on ${esc(SCAN_NET)}…</p>${tokenUrl ? `<p class="token-ca-more"><a href="${esc(tokenUrl)}" target="_blank" rel="noopener noreferrer">Holders and transfers on the explorer&nbsp;↗</a></p>` : ""}`
    : `<p class="token-ca-empty"><strong>Not published yet.</strong> The contract address will appear here, and only here, at launch. Until then, any address shared as the ${esc(config.short)} contract is not ours.</p>`;
  const links = [
    TOKEN.buyUrl ? `<a class="pq-button" href="${esc(TOKEN.buyUrl)}" target="_blank" rel="noopener noreferrer">Buy ${esc(ticker || config.short)} <span>↗</span></a>` : "",
    TOKEN.chartUrl ? `<a class="pq-button ghost" href="${esc(TOKEN.chartUrl)}" target="_blank" rel="noopener noreferrer">Chart <span>↗</span></a>` : "",
    EVM_NET ? `<button type="button" class="pq-button${TOKEN.buyUrl ? " ghost" : ""}" data-token="add-network">Add ${esc(EVM_NET.name)} to wallet</button>` : "",
    `<a class="pq-button ghost" href="/scanner">Scan an address <span>→</span></a>`,
  ].join("");
  const allocation = TOKEN_ALLOCATION.length
    ? `<ol class="token-allocation">${TOKEN_ALLOCATION.map(
        (a, i) =>
          `<li style="--share:${a.percent}%"><span class="token-allocation-index">${String(i + 1).padStart(2, "0")}</span><span class="token-allocation-label">${esc(a.label)}${a.note ? `<small>${esc(a.note)}</small>` : ""}</span><span class="token-allocation-value">${esc(String(a.percent))}%</span><i aria-hidden="true"></i></li>`,
      ).join("")}</ol>`
    : ca
      ? `<div class="token-empty"><strong>No allocation published</strong><p>Supply and decimals above are read from the contract on ${esc(SCAN_NET)}. This page shows an allocation only once one is published and can be checked.</p></div>`
      : `<div class="token-empty"><strong>Allocation to be announced</strong><p>Supply, allocation and vesting are published here together with the contract. This page does not show numbers before they are final.</p></div>`;
  const network = EVM_NET
    ? [
        ["Network", esc(EVM_NET.name)],
        ["Chain ID", `${esc(String(EVM_NET.chainId))} <small>0x${Number(EVM_NET.chainId).toString(16)}</small>`],
        ["Currency", esc(EVM_NET.currency || "ETH")],
        ["RPC URL", `<code>${urlText(EVM_NET.rpc)}</code>`],
        ["Explorer", `<a href="${esc(explorer)}" target="_blank" rel="noopener noreferrer">${urlText(explorer.replace(/^https?:\/\//, ""))}&nbsp;↗</a>`],
        ["Latest block", `<span data-token="block">Reading…</span>`],
      ]
    : [
        ["Network", `${esc(CHAIN)} ${esc(config.network || "")}`],
        ["RPC URL", `<code>${esc(config.rpc || "")}</code>`],
      ];
  // Adding the token by hand, for wallets without EIP-747: the four details a wallet asks for.
  const decimalsText = TOKEN.decimals !== undefined && TOKEN.decimals !== "" ? esc(String(TOKEN.decimals)) : "Reading…";
  const wallet =
    ca && EVM_NET
      ? `<section class="pq-explain" aria-labelledby="token-wallet">
    <div class="pq-explain-head">
      <div>
        <p class="pq-eyebrow"><i></i>In your wallet</p>
        <h2 id="token-wallet">Add ${esc(ticker ? `$${ticker}` : config.short)} by hand</h2>
      </div>
      <p>If the button above does not work with your wallet, these four details are all it needs. Most wallets call this Import token or Custom token.</p>
    </div>
    <dl class="token-manual">
      <div><dt>Network</dt><dd>${esc(EVM_NET.name)} <small>Chain ID ${esc(String(EVM_NET.chainId))}</small></dd></div>
      <div class="token-manual-ca"><dt>Token contract address</dt><dd><code>${esc(ca)}</code><button type="button" class="pq-button ghost" data-token="copy">Copy</button></dd></div>
      <div><dt>Symbol</dt><dd data-token="symbol">${ticker ? esc(ticker) : "Reading…"}</dd></div>
      <div><dt>Decimals</dt><dd data-token="decimals">${decimalsText}</dd></div>
    </dl>
    <ol class="pq-steps" style="--steps: 4">
      <li><span>01</span><h3>Select ${esc(EVM_NET.name)}</h3><p>Switch your wallet to ${esc(EVM_NET.name)}. If it is not listed, add it with the button at the top of this page or with the network details.</p></li>
      <li><span>02</span><h3>Open Import token</h3><p>It is usually at the bottom of the token list, sometimes under Manage tokens or Custom token.</p></li>
      <li><span>03</span><h3>Paste the address</h3><p>Copy it from this page. Do not type it from a message, a screenshot or a reply under a post.</p></li>
      <li><span>04</span><h3>Check what it fills in</h3><p>Your wallet reads the symbol and decimals from the contract. They should match the ones above. If they do not, stop: it is another contract.</p></li>
    </ol>
  </section>`
      : "";
  return {
    TOKEN_WALLET_HTML: wallet,
    TOKEN_NAME: esc(name),
    TOKEN_TICKER: ticker ? esc(`$${ticker}`) : "To be announced",
    // Text for pages that mention the ticker: " ($VERIQ)" and a full sentence, or nothing.
    TOKEN_TICKER_PAREN: ticker ? esc(` ($${ticker})`) : "",
    TOKEN_TICKER_SENTENCE: ticker ? esc(ca ? ` Its ticker is $${ticker}.` : ` Its ticker will be $${ticker}.`) : "",
    // The Token page's title and description: pre-launch until config.ca holds the contract address.
    TOKEN_TITLE_STATE: ca ? "" : " (pre-launch)",
    TOKEN_META_DESC: esc(
      ca
        ? `The contract address of the ${config.short} token${ticker ? ` ($${ticker})` : ""} on ${SCAN_NET}, published only here, with its supply read from the chain and four checks before you buy.`
        : `The ${config.short} token${ticker ? ` ($${ticker})` : ""} has not launched. No contract address or allocation has been published. This page is where they will appear, and how to check them.`,
    ),
    TOKEN_SUPPLY: TOKEN.supply ? esc(String(TOKEN.supply)) : ca ? `<span data-token="supply">Reading…</span>` : tba,
    TOKEN_STATUS: ca ? "Contract published" : "Pre-launch",
    TOKEN_CONTRACT: contract,
    TOKEN_LINKS: links,
    TOKEN_ALLOCATION_HTML: allocation,
    TOKEN_NETWORK: `<dl class="token-network">${network.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${v}</dd></div>`).join("")}</dl>`,
    TOKEN_STANDARD: EVM_NET ? "ERC-20" : "SPL",
    TOKEN_DECIMALS: TOKEN.decimals !== undefined && TOKEN.decimals !== "" ? esc(String(TOKEN.decimals)) : ca ? "Reading…" : '<span class="token-tba">After launch</span>',
  };
}

/* ---------- Colours ----------
   config.theme sets the palette for the light and the dark theme; every page
   loads css/theme.css, which the build writes from it. */
const THEME_KEYS = ["page", "surface", "ink", "muted", "border", "signal"];
const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
function palette(mode) {
  const given = (config.theme && config.theme[mode]) || {};
  const out = {};
  for (const key of THEME_KEYS) {
    const v = String(given[key] || "").trim();
    if (!v) continue;
    if (!HEX.test(v)) throw new Error(`theme.${mode}.${key} must be a hex colour such as #caeae7, not "${v}".`);
    out[key] = v;
  }
  return out;
}
const THEME = { light: palette("light"), dark: palette("dark") };
// Pages without a footer of their own get the legal links and the copyright line.
const SITE_FOOTER = `
<footer class="legal-footer">
  <div class="legal-footer-inner">
    {{FOOTER_CA}}
    <nav class="legal-links" aria-label="Legal"><a href="/privacy">Privacy</a><a href="/terms">Terms</a><a href="/disclaimer">Disclaimer</a><a href="/press">Press kit</a><a href="/stats">Stats</a><a href="/integrity">Verify this site</a><a href="/roadmap">Roadmap</a><a href="/changelog">Changelog</a><a href="/security">Security</a><a href="/check">Is it official?</a>{{CODE_LINKS}}</nav>
    <p>© {{YEAR}} {{BRAND}}.</p>
  </div>
</footer>`;

function themeCss() {
  const vars = (p) => Object.entries(p).map(([k, v]) => `--${k}:${v}`).join(";");
  // .scheme-dark keeps a block dark in both themes (the homepage hero, which plays a
  // dark video). The header over it takes the same colours until it floats; its
  // dialogs (wallet, mobile menu) keep the page theme.
  const darkScope = [
    ".scheme-dark",
    ".site-header[data-over=dark][data-floating=false]>:is(.site-brand,.desktop-nav)",
    ".site-header[data-over=dark][data-floating=false] :is(.x-social-link,.theme-switch,.wallet-trigger,.menu-trigger)",
  ].join(",");
  return (
    `/* Written by build.mjs from site.config.json "theme". */\n:root{${vars(THEME.light)}}\n:root[data-theme=dark]{${vars(THEME.dark)}}\n` +
    `${darkScope}{--lightningcss-light: ;--lightningcss-dark:initial;color-scheme:dark;${vars(THEME.dark)}}\n` +
    // Inherited text colour was resolved higher up, with the page theme: set it again.
    `.scheme-dark,.site-header[data-over=dark][data-floating=false]>:is(.site-brand,.desktop-nav),.site-header[data-over=dark][data-floating=false] :is(.theme-switch,.menu-trigger){color:var(--ink)}\n` +
    // "Skip to main content": the first stop for keyboard users, shown only when focused.
    `.skip-link{position:fixed;z-index:300;top:.5rem;left:.5rem;padding:.75rem 1rem;background:var(--ink);color:var(--page);font:500 .8rem/1.2 var(--font-mono);transform:translateY(-200%)}.skip-link:focus{transform:none}\n`
  );
}
const PAGE_LIGHT = THEME.light.page || "#f2f2f0";
const PAGE_DARK = THEME.dark.page || "#080808";

/* ---------- Link previews, icons, robots.txt and sitemap ----------
   config.url (the public address, such as https://veriq.xyz) makes the preview
   image, og:url, canonical links and the sitemap absolute. Without it, image
   URLs stay root-relative and no sitemap is written, because a sitemap needs
   absolute URLs. The PNGs in public/brand/ come from scripts/og-image.mjs. */
const SITE_URL = (config.url || "").trim().replace(/\/+$/, "");
const absolute = (path) => (SITE_URL ? SITE_URL + path : path);
const TAGLINE = (config.tagline || "").trim();
const OG_IMAGE = absolute("/brand/og.png");
const OG_ALT = `${config.brand}${TAGLINE ? `: ${TAGLINE}` : ""}. The logo and name beside a line drawing of a 3D lattice.`;
// Per-page previews from scripts/og-image.mjs: public/brand/og/<first path segment>.png, with its
// alt text in alt.json. Pages without one (home, legal, 404) use og.png.
const OG_PAGES = (() => {
  try {
    return JSON.parse(readFileSync(join(root, "public/brand/og/alt.json"), "utf8"));
  } catch {
    return {};
  }
})();
function ogImage(route) {
  const slug = route.split("/")[1] || "";
  if (slug && OG_PAGES[slug] && existsSync(join(root, "public/brand/og", `${slug}.png`))) {
    return { url: absolute(`/brand/og/${slug}.png`), alt: OG_PAGES[slug] };
  }
  return { url: OG_IMAGE, alt: OG_ALT };
}
// Sitemap <lastmod>: the date of the last commit that changed a page's source file. Left out when git
// history is not available (an export, or a shallow CI checkout), rather than stamping the build date.
const GIT_DATES = (() => {
  try {
    if (execFileSync("git", ["rev-parse", "--is-shallow-repository"], { cwd: root, encoding: "utf8" }).trim() !== "false") return null;
    return (file) => {
      try {
        return execFileSync("git", ["log", "-1", "--format=%cs", "--", relative(root, file)], { cwd: root, encoding: "utf8" }).trim() || "";
      } catch {
        return "";
      }
    };
  } catch {
    return null;
  }
})();
const LASTMOD = new Map();
function webManifest() {
  return JSON.stringify(
    {
      name: config.brand,
      short_name: config.short,
      ...(TAGLINE ? { description: TAGLINE } : {}),
      start_url: "/",
      scope: "/",
      display: "standalone",
      background_color: PAGE_LIGHT,
      theme_color: PAGE_LIGHT,
      icons: [
        { src: "/brand/icon-512.png", sizes: "512x512", type: "image/png" },
        { src: "/brand/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        { src: "/brand/apple-touch-icon.png", sizes: "180x180", type: "image/png" },
        { src: "/brand/logo-mark.svg", sizes: "any", type: "image/svg+xml" },
      ],
    },
    null,
    2,
  );
}
// The address GitHub Pages serves a route at: every page is <route>/index.html, so the address ends
// with a slash (without it, Pages answers with a redirect).
const pageUrl = (route) => SITE_URL + (route === "/" ? "/" : route + "/");
function sitemap(routes) {
  const urls = routes
    .filter((r) => r !== "/404")
    .sort((a, b) => (a === "/" ? -1 : b === "/" ? 1 : a.localeCompare(b)))
    .map((r) => `  <url><loc>${esc(pageUrl(r))}</loc>${LASTMOD.get(r) ? `<lastmod>${LASTMOD.get(r)}</lastmod>` : ""}</url>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join("\n")}\n</urlset>\n`;
}

/* ---------- Legal pages ----------
   config.legal = { entity, email, jurisdiction } names who runs the site. Each
   field may stay empty. Without an entity the pages say "the maintainers of the
   open-source <brand> project" when config.repo is set, else "the operators of
   <brand>". The contacts are the email, the X account (config.x), the Telegram group (config.telegram) and, with
   config.repo, the GitHub issue tracker and the private vulnerability form; with
   none of these they say contact details will be published. Without a
   jurisdiction the governing-law clause is left out. */
/* ---------- Privy ----------
   With privy.appId set, "Connect Wallet" signs in through Privy (privy.loginMethods: ["wallet"] limits it to
   external wallets) and the build bundles Privy into dist/js/privy/. Without it, the site lists browser wallets itself.
   `node build.mjs --no-privy` builds without it even when it is set: the offline export uses that,
   because Privy cannot run from file://. */
const PRIVY_CFG = config.privy || {};
const PRIVY_APP_ID = String(PRIVY_CFG.appId || "").trim();
if (PRIVY_APP_ID && !/^[a-z0-9]{25}$/.test(PRIVY_APP_ID)) throw new Error(`privy.appId must be the 25-character App ID from the Privy dashboard, not "${PRIVY_APP_ID}"`);
const PRIVY_CLIENT = PRIVY_APP_ID && !process.argv.includes("--no-privy")
  ? {
      appId: PRIVY_APP_ID,
      clientId: String(PRIVY_CFG.clientId || "").trim(),
      loginMethods: Array.isArray(PRIVY_CFG.loginMethods) ? PRIVY_CFG.loginMethods : [],
      src: "/js/privy/privy.js",
      // Privy's modal follows the site theme: background and accent for light and dark.
      light: { theme: THEME.light.surface || "light", accent: THEME.light.ink || "#000000" },
      dark: { theme: THEME.dark.page || "dark", accent: THEME.dark.signal || "#ffffff" },
    }
  : null;
// Optional blocks in pages: <!--if:privy-->shown with Privy<!--else:privy-->shown without<!--endif:privy-->
// The public source repository (config.repo): footer links to the code, the license and the vulnerability form.
const REPO = String(config.repo || "").trim().replace(/\/+$/, "");
const ext = (href, text) => `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${text}&nbsp;↗</a>`;
// The token contract address in every footer, in full, with a copy button and the page that publishes it.
const FOOTER_CA = (() => {
  const ca = (config.ca || "").trim();
  if (!ca) return "";
  const what = `${TICKER ? `$${TICKER}` : `${config.short} token`} contract on ${SCAN_NET}`;
  return `<p class="footer-ca"><span class="footer-ca-label">${esc(what)}</span><code translate="no">${esc(ca)}</code><button type="button" data-copy-text="${esc(ca)}" aria-label="Copy the ${esc(what)}">Copy</button><a href="/token">Token page&nbsp;→</a></p>`;
})();
const CODE_LINKS = REPO ? [ext(REPO, "GitHub"), ext(`${REPO}/blob/main/LICENSE`, "MIT License"), ext(`${REPO}/security/advisories/new`, "Report a vulnerability")].join("") : "";
const ADDR = Object.fromEntries(
  Object.entries(deployments(root, Number((config.evm && config.evm.chainId) || 4663)).contracts).map(([k, c]) => [k, getAddress(c.address)]),
);
const FLAGS = { privy: !!PRIVY_CLIENT, testnet: !!TESTNET, repo: !!REPO, token: !!(config.ca || "").trim(), telegram: !!TG };
function conditionals(html) {
  return html.replace(/<!--if:([a-z]+)-->([\s\S]*?)<!--endif:\1-->/g, (m, flag, inner) => {
    if (!(flag in FLAGS)) throw new Error(`Unknown condition "${flag}"`);
    const [yes, no = ""] = inner.split(`<!--else:${flag}-->`);
    return FLAGS[flag] ? yes : no;
  });
}

/* ---------- Changelog page ----------
   /changelog shows CHANGELOG.md, rendered at build time. Only the Markdown the file uses is supported:
   ## and ### and #### headings, paragraphs, "- " lists, tables, `code`, **bold** and [links](…). A version
   heading "## [1.0.0] - 2026-12-11" becomes a dated section; the link definitions at the end are left out,
   as the tags they point to are not published. Links to files in the repository open them on GitHub. */
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const longDate = (iso) => {
  const [y, m, d] = iso.split("-").map(Number);
  return `${MONTHS[m - 1]} ${d}, ${y}`;
};
function mdInline(text) {
  const codes = [];
  let s = esc(text).replace(/`([^`]+)`/g, (m, c) => `\u0000${codes.push(c) - 1}\u0000`);
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, label, href) => {
    const raw = href.replace(/&amp;/g, "&");
    let url = raw;
    let ext = /^https?:\/\//.test(raw);
    if (SITE_URL && (raw === SITE_URL || raw.startsWith(SITE_URL + "/"))) {
      url = raw.slice(SITE_URL.length) || "/";
      ext = false;
    } else if (!ext && !raw.startsWith("/") && !raw.startsWith("#")) {
      if (!REPO) return label;
      url = `${REPO}/blob/main/${raw}`;
      ext = true;
    }
    return ext ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${label}</a>` : `<a href="${esc(url)}">${label}</a>`;
  });
  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  return s.replace(/\u0000(\d+)\u0000/g, (m, i) => `<code>${codes[Number(i)]}</code>`);
}
function changelog() {
  const lines = readFileSync(join(root, "CHANGELOG.md"), "utf8").split("\n");
  const out = [];
  const toc = [];
  let para = [];
  let list = null;
  let table = null;
  let open = false;
  const flush = () => {
    if (para.length) out.push(`<p>${mdInline(para.join(" "))}</p>`);
    para = [];
    if (list) out.push(`<ul>${list.map((li) => `<li>${mdInline(li)}</li>`).join("")}</ul>`);
    list = null;
    if (table) {
      const cells = (row) => row.replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
      const [head, , ...body] = table;
      out.push(
        `<div class="changelog-table" tabindex="0"><table><thead><tr>${cells(head).map((c) => `<th scope="col">${mdInline(c)}</th>`).join("")}</tr></thead><tbody>${body
          .map((r) => `<tr>${cells(r).map((c) => `<td>${mdInline(c)}</td>`).join("")}</tr>`)
          .join("")}</tbody></table></div>`,
      );
    }
    table = null;
  };
  for (const line of lines.slice(1)) {
    if (/^\[[^\]]+\]:\s+\S/.test(line)) continue;
    const h2 = line.match(/^## \[([^\]]+)\](?:\s+-\s+(\d{4}-\d{2}-\d{2}))?\s*$/);
    const h = line.match(/^(###|####) (.+)$/);
    if (h2) {
      flush();
      if (open) out.push("</section>");
      const version = h2[1];
      const id = version.toLowerCase() === "unreleased" ? "unreleased" : `v${version.replace(/[^0-9a-z]+/gi, "-")}`;
      const title = version.toLowerCase() === "unreleased" ? "Since the last release" : `Version ${version}`;
      const when = h2[2] ? `<time datetime="${h2[2]}">${longDate(h2[2])}</time>` : "Live on this site, not yet in a numbered release";
      toc.push(`<li><a href="#${id}">${esc(title)}</a></li>`);
      out.push(`<section class="changelog-version" aria-labelledby="${id}"><h2 id="${id}">${esc(title)}</h2><p class="changelog-when">${when}</p>`);
      open = true;
    } else if (!open) {
      continue;
    } else if (h) {
      flush();
      out.push(h[1] === "###" ? `<h3>${mdInline(h[2])}</h3>` : `<h4>${mdInline(h[2])}</h4>`);
    } else if (/^\|/.test(line)) {
      if (para.length || list) flush();
      (table ||= []).push(line.trim());
    } else if (/^- /.test(line)) {
      if (para.length || table) flush();
      (list ||= []).push(line.slice(2).trim());
    } else if (!line.trim()) {
      flush();
    } else if (list) {
      list[list.length - 1] += " " + line.trim();
    } else {
      if (table) flush();
      para.push(line.trim());
    }
  }
  flush();
  if (open) out.push("</section>");
  return { html: out.join("\n"), toc: toc.join("") };
}
const CHANGELOG = changelog();

const LEGAL = config.legal || {};
function legalTokens() {
  const entity = String(LEGAL.entity || "").trim();
  const email = String(LEGAL.email || "").trim();
  const law = String(LEGAL.jurisdiction || "").trim();
  const x = (config.x || "").trim();
  const contact = [
    email ? `Email <a href="mailto:${esc(email)}">${esc(email)}</a>.` : "",
    x || TG
      ? `${email ? "You can also reach" : "Reach"} us through ${[
          x ? `<a href="${esc(x)}" target="_blank" rel="noopener noreferrer">${esc(config.brand)} on X</a>` : "",
          TG ? `the <a href="${esc(TG)}" target="_blank" rel="noopener noreferrer">${esc(config.brand)} group on Telegram</a>` : "",
        ].filter(Boolean).join(" or ")}. Never send a private key or seed phrase to anyone, on any channel.`
      : "",
    // The public repository is a real way to reach the maintainers: its issue tracker (public) and
    // GitHub's private vulnerability reporting form.
    REPO
      ? `Questions about the site or these pages can go to the project’s <a href="${esc(REPO)}/issues" target="_blank" rel="noopener noreferrer">issue tracker on GitHub</a>. Issues are public, so never post personal details, private keys or seed phrases there.`
      : "",
    REPO
      ? `Report a security problem privately, through <a href="${esc(REPO)}/security/advisories/new" target="_blank" rel="noopener noreferrer">GitHub’s vulnerability reporting form</a>.`
      : "",
  ].filter(Boolean);
  const owner = (config.chainOwner || "").trim();
  // How to ask for a Privy sign-in account to be deleted (Privacy page), without posting personal data in public.
  const deleteRequest = email
    ? `email <a href="mailto:${esc(email)}">${esc(email)}</a> and we will delete it in Privy.`
    : REPO
      ? `open an issue in the project’s <a href="${esc(REPO)}/issues/new" target="_blank" rel="noopener noreferrer">issue tracker on GitHub</a> that asks for a private way to reach us, without your email address or wallet address in it. We will answer there, then delete the account in Privy.`
      : x
        ? `contact us through <a href="${esc(x)}" target="_blank" rel="noopener noreferrer">${esc(config.brand)} on X</a> and we will delete it in Privy.`
        : "contact us and we will delete it in Privy.";
  return {
    LEGAL_DELETE: deleteRequest,
    // With no legal entity in site.config.json, name who actually runs the site rather than invent one.
    LEGAL_OPERATOR: esc(entity || (REPO ? `the maintainers of the open-source ${config.brand} project` : `the operators of ${config.brand}`)),
    LEGAL_CONTACT: contact.length ? contact.join(" ") : "Contact details will be published here.",
    LEGAL_LAW: law ? `<p>These terms are governed by the laws of ${esc(law)}.</p>` : "",
    // A whole sentence, so an owner name that ends in a full stop ("Inc.") does not get a second one.
    LEGAL_AFFILIATION: esc(`${config.brand} is not affiliated with, endorsed by or sponsored by ${owner || `the owner of the ${CHAIN} marks`}`).replace(/([^.!?])$/, "$1."),
    EVM_CHAIN_ID: EVM_NET ? esc(String(EVM_NET.chainId)) : "",
    EVM_RPC: esc(EVM_NET ? EVM_NET.rpc : config.rpc || ""),
    EVM_EXPLORER: esc(EVM_NET ? EVM_NET.explorer.replace(/\/$/, "") : ""),
    EVM_RPC_TEXT: urlText(EVM_NET ? EVM_NET.rpc : config.rpc || ""),
    EVM_EXPLORER_TEXT: urlText(EVM_NET ? EVM_NET.explorer.replace(/\/$/, "") : ""),
    TESTNET_NAME: esc(TESTNET ? TESTNET.name : ""),
    TESTNET_CHAIN_ID: TESTNET ? esc(String(TESTNET.chainId)) : "",
    TESTNET_RPC_TEXT: urlText(TESTNET ? TESTNET.rpc : ""),
    TESTNET_EXPLORER: esc(TESTNET ? TESTNET.explorer.replace(/\/$/, "") : ""),
    TESTNET_EXPLORER_TEXT: urlText(TESTNET ? TESTNET.explorer.replace(/\/$/, "") : ""),
    TESTNET_FAUCET: esc(TESTNET ? TESTNET.faucet || "" : ""),
    TESTNET_FAUCET_TEXT: urlText(TESTNET ? TESTNET.faucet || "" : ""),
  };
}

function tokens(html, extra = {}) {
  const map = {
    BRAND: esc(config.brand),
    SHORT: esc(config.short),
    HANDLE: esc(config.handle),
    SLUG: slug,
    YEAR: String(config.year ?? new Date().getFullYear()),
    X_LINK: xLink(),
    GH_LINK: ghLink(),
    TG_LINK: tgLink(),
    TG_URL: esc(TG),
    X_CAPTION: (config.x || "").trim() ? `Follow ${esc(config.brand)} on X` : "X profile coming soon",
    CA_BLOCK: caBlock(),
    CHAIN: esc(CHAIN),
    CHAIN_URL: esc((config.chainUrl || "").trim()),
    CHAIN_ATTRIBUTION: chainAttribution(),
    SCAN_NET: esc(SCAN_NET),
    NETWORK_SWITCH,
    REPO_URL: esc(REPO),
    CODE_LINKS,
    FOOTER_CA,
    CHANGELOG_HTML: CHANGELOG.html,
    CHANGELOG_TOC: CHANGELOG.toc,
    CA_ADDRESS: esc((config.ca || "").trim()),
    X_URL: esc((config.x || "").trim()),
    // The same links as shown in text: without the scheme, so they fit a phone's width.
    X_URL_TEXT: esc((config.x || "").trim().replace(/^https?:\/\//, "")),
    TG_URL_TEXT: esc(String(TG || "").replace(/^https?:\/\//, "")),
    REPO_URL_TEXT: esc(String(REPO || "").replace(/^https?:\/\//, "")),
    SITE_URL_TEXT: esc(SITE_URL.replace(/^https?:\/\//, "")),
    SITE_URL: esc(SITE_URL),
    REPO_DIR: esc(REPO.split("/").pop() || slug),
    // Contract addresses (CREATE2: the same on every network), checksummed for code samples.
    ...Object.fromEntries(Object.entries(ADDR).map(([k, v]) => [`${k.toUpperCase()}_ADDRESS`, v])),
    ...tokenTokens(),
    ...legalTokens(),
    SCAN_PLACEHOLDER: esc(EVM_NET ? `Enter ${EVM_NET.name} address (0x…)` : `Enter ${CHAIN} wallet address`),
    SCAN_PLACEHOLDER_SHORT: esc(EVM_NET ? "Wallet address (0x…)" : "Wallet address"),
    SCAN_NOTE: esc(EVM_NET ? `Read-only\u00a0· Public ${EVM_NET.name} RPC data\u00a0· No wallet connection` : `Read-only · Public ${CHAIN} data and ${config.short} registry evidence`),
    ...extra,
  };
  return conditionals(html).replace(/\{\{([A-Z0-9_]+)\}\}/g, (m, key) => (key in map ? map[key] : m));
}

const header = readFileSync(join(root, "src/partials/header.html"), "utf8");

/* ---------- Every page's front matter, read up front ----------
   Page links get a trailing slash ("/docs" → "/docs/"): GitHub Pages serves each page at <route>/ and answers
   "/docs" with a redirect. Docs breadcrumbs (structured data) need the other pages' titles. */
const SOURCES = [...walk(join(root, "src/pages")), ...walk(join(root, "src/docs"))];
const FRONT = new Map(
  SOURCES.map((f) => {
    const m = readFileSync(f, "utf8").match(/^<!--(\{.*?\})-->/);
    if (!m) throw new Error(`Missing front matter in ${f}`);
    const meta = JSON.parse(m[1]);
    return [meta.route, meta];
  }),
);
function slashPath(path) {
  const m = String(path).match(/^(\/[^?#]*)(.*)$/);
  return m && m[1] !== "/" && FRONT.has(m[1]) ? `${m[1]}/${m[2]}` : path;
}
const slashLinks = (html) => html.replace(/(\shref=")(\/[^"]*)"/g, (m, pre, path) => `${pre}${slashPath(path)}"`);

/* ---------- Content-Security-Policy ----------
   Sent as a <meta> tag (GitHub Pages cannot set response headers). Scripts run only from this site, plus the
   page's own inline bootstrap by its hash, and Cloudflare's bot check that Privy may show. The other lists name
   the services the pages talk to: the networks' RPC and explorer, Privy, WalletConnect and Coinbase's wallet
   connection. frame-ancestors is ignored in a meta tag, so the bootstrap hides a page that is framed. */
const ORIGIN = (u) => {
  try {
    return u ? new URL(u).origin : "";
  } catch {
    return "";
  }
};
const CHAIN_HOSTS = [...new Set([EVM_NET?.rpc, EVM_NET?.explorer, config.rpc, TESTNET?.rpc, TESTNET?.explorer].map(ORIGIN).filter(Boolean))];
const PRIVY_HOSTS = {
  connect: ["https://auth.privy.io", "https://*.privy.io", "https://*.rpc.privy.systems", "https://*.walletconnect.com", "https://*.walletconnect.org", "wss://*.walletconnect.com", "wss://*.walletconnect.org", "https://*.web3modal.org", "https://*.web3modal.com", "https://*.reown.com", "https://www.walletlink.org", "wss://www.walletlink.org", "https://*.coinbase.com", "wss://*.coinbase.com"],
  frame: ["https://auth.privy.io", "https://*.privy.io", "https://*.walletconnect.com", "https://*.walletconnect.org", "https://*.coinbase.com", "https://challenges.cloudflare.com"],
};
// The optional funding bundle is only available on the online vault page.
const VAULT_FUNDING = {
  apiUrl: "https://tx-submission-api.spicenet.io",
  rpcOverrides: {
    1: "https://ethereum-rpc.publicnode.com",
    56: "https://bsc-dataseed.bnbchain.org",
    137: "https://polygon.drpc.org",
    143: "https://rpc.monad.xyz",
    4114: "https://rpc.mainnet.citrea.xyz",
    4663: EVM_NET?.rpc,
    8453: "https://mainnet.base.org",
    42161: "https://arb1.arbitrum.io/rpc",
    99901: "https://rpc.elysium.kinetiq.xyz",
  },
};
function csp(inlineScript, funding) {
  const fundingHosts = funding ? [funding.apiUrl, ...Object.values(funding.rpcOverrides).map(ORIGIN)] : [];
  const hash = createHash("sha256").update(inlineScript).digest("base64");
  const privy = !!PRIVY_CLIENT;
  // 'self': the signer frame (dist/signer.html), which holds unlocked keys apart from the page.
  const frames = ["'self'", ...(privy ? PRIVY_HOSTS.frame : [])].join(" ");
  return [
    "default-src 'self'",
    `script-src 'self' 'sha256-${hash}'${privy ? " https://challenges.cloudflare.com" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    `font-src 'self' data:${privy ? " https://fonts.reown.com" : ""}`,
    "media-src 'self'",
    `connect-src 'self' ${[...new Set([...CHAIN_HOSTS, ...(privy ? PRIVY_HOSTS.connect : []), ...fundingHosts])].join(" ")}`.trim(),
    `frame-src ${frames}`,
    `child-src ${frames}`,
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; ");
}

/* ---------- Structured data (JSON-LD) ----------
   Only facts from site.config.json: the site, its name, logo and source repository; docs pages add breadcrumbs. */
const shortTitle = (t) => tokens(String(t)).split(" | ")[0].split(" · ")[0];
function structuredData(route) {
  if (!SITE_URL) return "";
  let data = null;
  if (route === "/") {
    const org = { "@type": "Organization", "@id": `${SITE_URL}/#organization`, name: config.brand, url: `${SITE_URL}/`, logo: `${SITE_URL}/brand/icon-512.png`, ...(REPO || config.x || TG ? { sameAs: [REPO, (config.x || "").trim(), TG].filter(Boolean) } : {}) };
    const site = { "@type": "WebSite", "@id": `${SITE_URL}/#website`, name: config.brand, ...(config.short && config.short !== config.brand ? { alternateName: config.short } : {}), url: `${SITE_URL}/`, publisher: { "@id": `${SITE_URL}/#organization` } };
    data = { "@context": "https://schema.org", "@graph": [site, org] };
  } else if (route.startsWith("/docs")) {
    const parts = route.split("/").filter(Boolean);
    const items = parts
      .map((_, i) => "/" + parts.slice(0, i + 1).join("/"))
      .filter((r) => FRONT.has(r))
      .map((r, i) => ({ "@type": "ListItem", position: i + 1, name: r === "/docs" ? "Docs" : shortTitle(FRONT.get(r).title), item: pageUrl(r) }));
    if (items.length > 1) data = { "@context": "https://schema.org", "@type": "BreadcrumbList", itemListElement: items };
  }
  return data ? `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, "\\u003c")}</script>` : "";
}

/* ---------- Subresource Integrity ----------
   Every stylesheet and script tag carries the sha384 of the file it loads, so the browser refuses a file that does not
   match the page. ?v= names the same content: a page fetched after a deploy never meets an older cached copy of a file. */
const ASSET_TAGS = new Map();
function assetTag(kind, name) {
  const key = `${kind}/${name}`;
  if (!ASSET_TAGS.has(key)) {
    const bytes = readFileSync(join(dist, kind, name));
    const sri = "sha384-" + createHash("sha384").update(bytes).digest("base64");
    const v = createHash("sha256").update(bytes).digest("hex").slice(0, 12);
    ASSET_TAGS.set(
      key,
      kind === "css" ? `<link rel="stylesheet" href="/css/${name}?v=${v}" integrity="${sri}" />` : `<script src="/js/${name}?v=${v}" integrity="${sri}" defer></script>`,
    );
  }
  return ASSET_TAGS.get(key);
}

function page(file) {
  const raw = readFileSync(file, "utf8");
  const match = raw.match(/^<!--(\{.*?\})-->\n?/);
  if (!match) throw new Error(`Missing front matter in ${file}`);
  const meta = JSON.parse(match[1]);
  const body = raw.slice(match[0].length);
  // "Skip to …" comes first in the page, before the header, so it is the first stop for keyboard users.
  // Docs pages carry their own (to #docs-content); other pages get one to <main id="main">.
  const docsSkip = body.match(/[ \t]*<a class="docs-skip" href="#[\w-]+">[^<]*<\/a>\n?/);
  const pageBody = docsSkip ? body.replace(docsSkip[0], "") : body;
  const skipLink = docsSkip
    ? docsSkip[0].trim() + "\n"
    : /<main\b[^>]*\bid="main"/.test(body)
      ? '<a class="skip-link" href="#main">Skip to main content</a>\n'
      : "";
  const route = meta.route;
  // The page's public address: only with config.url, and never for the 404 page.
  const canonical = SITE_URL && route !== "/404" ? pageUrl(route) : "";
  const title = tokens(meta.title);
  const description = tokens(meta.description);
  const og = ogImage(route);
  const css = ["fonts.css", "social.css", ...(TESTNET ? ["network.css"] : []), "base.css", "theme.css", ...meta.css];
  const js = ["site.js", ...meta.js];
  const client = {
    brand: config.brand,
    short: config.short,
    handle: config.handle,
    ca: config.ca || "",
    chain: CHAIN,
    evm: config.evm && config.evm.rpc ? config.evm : null,
    testnet: TESTNET,
    token: config.token || null,
    x: config.x || "",
    url: config.url || "",
    privy: PRIVY_CLIENT,
    ...(route === "/vault" && PRIVY_CLIENT && EVM_NET?.chainId === 4663 ? { vaultFunding: VAULT_FUNDING } : {}),
    route,
  };
  // The inline bootstrap: hide the page when another site frames it (clickjacking), apply the saved theme
  // (and the matching browser toolbar colour) before the first paint, and hand the page its settings.
  // When a script or stylesheet with a ?v= version fails to load (a page kept in the browser's cache for a
  // few minutes after an update asks for files the server has since replaced, and SRI refuses them), reload
  // the page once, which fetches the current page; at most once a minute, so it can never loop.
  const bootstrap =
    'try{if(window.top!==window.self)document.documentElement.style.display="none"}catch(e){document.documentElement.style.display="none"}' +
    'try{if(localStorage.getItem("site-theme")==="dark"){document.documentElement.dataset.theme="dark";var t=document.querySelector(\'meta[name="theme-color"]\');if(t)t.content=t.dataset.dark}}catch{}' +
    'addEventListener("error",function(e){var t=e.target,u=t&&(t.src||t.href)||"";if(!/[?]v=[0-9a-f]{12}$/.test(u))return;try{var k="site-asset-reload",n=Date.now();if(n-(+sessionStorage.getItem(k)||0)<6e4)return;sessionStorage.setItem(k,n)}catch(x){return}location.reload()},!0);' +
    `window.SITE=${JSON.stringify(client)};`;
  const ld = structuredData(route);
  if (GIT_DATES) LASTMOD.set(route, GIT_DATES(file));
  const head = [
    '<meta charset="utf-8" />',
    `<meta http-equiv="Content-Security-Policy" content="${esc(csp(bootstrap, client.vaultFunding))}" />`,
    '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />',
    `<title>${title}</title>`,
    `<meta name="description" content="${description}" />`,
    `<meta name="application-name" content="${esc(config.brand)}" />`,
    // One toolbar colour, set to the theme the page shows (the bootstrap and site.js switch it to dark).
    `<meta name="theme-color" content="${PAGE_LIGHT}" data-light="${PAGE_LIGHT}" data-dark="${PAGE_DARK}" />`,
    ...(route === "/404" ? ['<meta name="robots" content="noindex" />'] : []),
    `<meta property="og:title" content="${title}" />`,
    `<meta property="og:description" content="${description}" />`,
    `<meta property="og:site_name" content="${esc(config.brand)}" />`,
    '<meta property="og:type" content="website" />',
    ...(canonical ? [`<meta property="og:url" content="${esc(canonical)}" />`] : []),
    `<meta property="og:image" content="${esc(og.url)}" />`,
    '<meta property="og:image:type" content="image/png" />',
    '<meta property="og:image:width" content="1200" />',
    '<meta property="og:image:height" content="630" />',
    `<meta property="og:image:alt" content="${esc(og.alt)}" />`,
    '<meta name="twitter:card" content="summary_large_image" />',
    ...(X_HANDLE ? [`<meta name="twitter:site" content="@${esc(X_HANDLE)}" />`] : []),
    `<meta name="twitter:image" content="${esc(og.url)}" />`,
    `<meta name="twitter:image:alt" content="${esc(og.alt)}" />`,
    ...(canonical ? [`<link rel="canonical" href="${esc(canonical)}" />`] : []),
    '<link rel="icon" href="/favicon.ico" sizes="32x32" />',
    '<link rel="icon" href="/brand/logo-mark.svg" type="image/svg+xml" />',
    '<link rel="apple-touch-icon" href="/brand/apple-touch-icon.png" />',
    '<link rel="manifest" href="/site.webmanifest" />',
    '<link rel="preload" href="/fonts/archivo-latin-wght-normal.woff2" as="font" type="font/woff2" crossorigin />',
    '<link rel="preload" href="/fonts/ibm-plex-mono-latin-500-normal.woff2" as="font" type="font/woff2" crossorigin />',
    '<link rel="preload" href="/fonts/ibm-plex-mono-latin-600-normal.woff2" as="font" type="font/woff2" crossorigin />',
    ...css.map((c) => assetTag("css", c)),
    `<script>${bootstrap}</script>`,
    ...js.map((s) => assetTag("js", s)),
    ...(ld ? [ld] : []),
  ].join("\n    ");
  // "headerOver": "dark" in a page's front matter: the page opens on a dark hero, so the
  // header uses the dark colours until it floats (see themeCss).
  const HEADER_ATTRS = meta.headerOver === "dark" ? ' data-over="dark"' : "";
  const headerHtml = tokens(header, { FLOATING: String(!!meta.floating), HEADER_ATTRS, NAV_LINKS: navLinks(route) });
  const html = slashLinks(`<!DOCTYPE html>
<html lang="en">
  <head>
    ${head}
  </head>
  <body>
${skipLink}${headerHtml}
${tokens(/<footer\b/.test(pageBody) ? pageBody : pageBody + SITE_FOOTER)}
  </body>
</html>
`);
  const out = route === "/" ? join(dist, "index.html") : route === "/404" ? join(dist, "404.html") : join(dist, route.slice(1), "index.html");
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, html);
  return route;
}

/* ---------- Docs search index ----------
   src/docs-index.json lists every docs page and section: {href, page, title, text}.
   Brand and contract address tokens inside it are filled with the raw values; <!--if:flag--> blocks work as in pages.
   It is written by hand: when a docs section changes, change its entry too. */
function docsIndex() {
  const raw = {
    BRAND: config.brand,
    SHORT: config.short,
    HANDLE: config.handle,
    SLUG: slug,
    TOKEN_TICKER_SENTENCE: TICKER ? (FLAGS.token ? ` Its ticker is $${TICKER}.` : ` Its ticker will be $${TICKER}.`) : "",
    TOKEN_TICKER_PAREN: TICKER ? ` ($${TICKER})` : "",
    SCAN_NET,
    SITE_URL,
    SITE_URL_TEXT: SITE_URL.replace(/^https?:\/\//, ""),
    EVM_CHAIN_ID: EVM_NET ? String(EVM_NET.chainId) : "",
    TESTNET_NAME: TESTNET ? TESTNET.name : "",
    TESTNET_CHAIN_ID: TESTNET ? String(TESTNET.chainId) : "",
    ...Object.fromEntries(Object.entries(ADDR).map(([k, v]) => [`${k.toUpperCase()}_ADDRESS`, v])),
  };
  const fill = (s) => conditionals(s).replace(/\{\{([A-Z0-9_]+)\}\}/g, (m, k) => (k in raw ? raw[k] : m));
  const entries = JSON.parse(readFileSync(join(root, "src/docs-index.json"), "utf8"));
  return entries.map((e) => Object.fromEntries(Object.entries(e).map(([k, v]) => [k, k === "href" ? slashPath(fill(v)) : fill(v)])));
}

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith(".html") ? [p] : [];
  });
}

/* ---------- integrity.json ----------
   The commit this build came from and the SHA-256 of every file in dist/ (written last, so it lists every other file).
   The Verify this site page (/integrity) reads it, and anyone can rebuild from the same commit and compare:
   the build writes the same bytes, so the same hashes. */
function buildCommit() {
  const env = String(process.env.GITHUB_SHA || "").trim();
  if (/^[0-9a-f]{40}$/.test(env)) return env;
  try {
    const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return /^[0-9a-f]{40}$/.test(head) ? head : "";
  } catch {
    return "";
  }
}
function integrityList() {
  const all = (dir) => readdirSync(dir).flatMap((name) => (statSync(join(dir, name)).isDirectory() ? all(join(dir, name)) : [join(dir, name)]));
  const files = all(dist)
    .map((f) => relative(dist, f).split("\\").join("/"))
    .filter((f) => f !== "integrity.json")
    .sort()
    .map((path) => {
      const bytes = readFileSync(join(dist, path));
      return { path, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
    });
  return JSON.stringify({ site: SITE_URL || null, commit: buildCommit() || null, algorithm: "sha256", files }, null, 1) + "\n";
}

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });
cpSync(join(root, "public"), dist, { recursive: true });
writeFileSync(join(dist, "css", "theme.css"), themeCss());
// Post-quantum crypto + contract bundle (window.Veriq) and the contract deploy data.
const CORE = await buildCore(root, dist, Number((config.evm && config.evm.chainId) || 4663));
// The sandboxed signer frame: the only place a passphrase is typed and an ML-DSA-44 key is unlocked.
await buildSigner(root, dist, config);
// Sign in with Veriq for other websites: /js/veriq-login.js and /js/veriq-login.mjs.
await buildLogin(root, dist, config);
const routes = SOURCES.map(page);
if (PRIVY_CLIENT) await buildPrivy(root, dist);
writeFileSync(join(dist, "docs-index.json"), JSON.stringify(docsIndex()));
writeFileSync(join(dist, "site.webmanifest"), webManifest());
writeFileSync(join(dist, "robots.txt"), `User-agent: *\nAllow: /\n${SITE_URL ? `\nSitemap: ${SITE_URL}/sitemap.xml\n` : ""}`);
if (SITE_URL) writeFileSync(join(dist, "sitemap.xml"), sitemap(routes));
// GitHub Pages: the custom domain (CNAME) and no Jekyll processing. Other static hosts ignore both files.
if (SITE_URL) writeFileSync(join(dist, "CNAME"), new URL(SITE_URL).host + "\n");
writeFileSync(join(dist, ".nojekyll"), "");
writeFileSync(join(dist, "integrity.json"), integrityList());
console.log(`Built ${routes.length} pages into ${relative(root, dist)}/ as "${config.brand}"${PRIVY_CLIENT ? ", with Privy sign-in" : ""}`);
