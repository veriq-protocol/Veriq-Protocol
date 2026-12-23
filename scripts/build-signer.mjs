// Builds dist/signer.html: the sandboxed frame that holds unlocked ML-DSA-44 keys (src/lib/signer.js).
//
// One self-contained file: its script and stylesheet are inline and allowed by their SHA-256 in the file's own
// Content-Security-Policy, and its one font is a data: URL. default-src 'none' leaves it no way to load or send
// anything: no fetch, no WebSocket, no image, no form, no frame. Pages open it with sandbox="allow-scripts",
// so it runs with an opaque origin, apart from the page and from the wallet sign-in code the page loads.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { build } from "esbuild";

const sha = (s) => "sha256-" + createHash("sha256").update(s).digest("base64");
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export async function buildSigner(root, dist, config) {
  const origin = (u) => {
    try {
      return u ? new URL(u).origin : "";
    } catch {
      return "";
    }
  };
  const ticker = String(config.token?.ticker || "").trim();
  // The project token's decimals, when the configuration states them; otherwise the frame shows the page's
  // figure with a note.
  const dec = String(config.token?.decimals ?? "").trim();
  const cfg = {
    origins: [...new Set([origin(config.url)].filter(Boolean))],
    chains: Object.fromEntries([config.evm, config.testnet].filter((n) => n?.chainId).map((n) => [String(n.chainId), n.name])),
    token: { address: String(config.ca || "").trim().toLowerCase(), symbol: ticker ? `$${ticker}` : "tokens", ...(/^\d{1,2}$/.test(dec) ? { decimals: Number(dec) } : {}) },
    short: config.short || config.brand,
  };
  const out = await build({
    entryPoints: [join(root, "src", "lib", "signer.js")],
    bundle: true,
    minify: true,
    format: "iife",
    target: ["es2020"],
    write: false,
    define: { __SIGNER__: JSON.stringify(cfg) },
    legalComments: "none",
    logLevel: "warning",
  });
  const script = out.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
  const t = config.theme || {};
  const L = { page: "#f2f2f0", surface: "#fff", ink: "#111", muted: "#666", border: "#d0d0d0", ...t.light };
  const D = { page: "#080808", surface: "#161616", ink: "#f0f0f0", muted: "#999", border: "#363636", ...t.dark };
  const font = readFileSync(join(root, "public", "fonts", "ibm-plex-mono-latin-500-normal.woff2")).toString("base64");
  const vars = (c) => `--page:${c.page};--surface:${c.surface};--ink:${c.ink};--muted:${c.muted};--border:${c.border}`;
  const style = `@font-face{font-family:"Signer Mono";src:url(data:font/woff2;base64,${font}) format("woff2");font-weight:500;font-display:block}
:root{${vars(L)};--warn:#a5341f;color-scheme:light}
:root[data-theme=dark]{${vars(D)};--warn:#ff8a73;color-scheme:dark}
*{box-sizing:border-box;margin:0;padding:0}
html,body{background:var(--surface);color:var(--ink)}
body{font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;-webkit-font-smoothing:antialiased}
header{display:flex;align-items:center;gap:.5rem;padding:.7rem 1rem;border-bottom:1px solid var(--border);font:500 .74rem/1.2 "Signer Mono",ui-monospace,monospace;letter-spacing:.02em}
header svg{flex:none}
header b{font-weight:500}
header span{margin-left:auto;color:var(--muted);text-align:right}
#view{padding:1rem 1rem 1.1rem}
h1{font:500 1.12rem/1.25 "Signer Mono",ui-monospace,monospace;letter-spacing:-.02em;margin-bottom:.35rem}
.muted,.lead{color:var(--muted);font-size:.86rem}
.lead{color:var(--ink);font-size:.95rem;margin-bottom:.2rem}
.rows{margin:.85rem 0 .7rem;border-top:1px solid var(--border)}
.row{display:grid;grid-template-columns:7.6rem minmax(0,1fr);gap:.6rem;padding:.48rem 0;border-bottom:1px solid var(--border);font-size:.86rem}
.row--block{grid-template-columns:1fr;gap:.2rem}
.row dt{color:var(--muted)}
.row dd{min-width:0;overflow-wrap:anywhere}
.row dd span{display:block;white-space:pre-wrap}
.row--block dd span{max-height:9.5rem;overflow:auto;padding:.45rem .55rem;border:1px solid var(--border);background:var(--page);border-radius:3px}
.row small{display:block;color:var(--muted);font-size:.76rem}
.row strong{display:block;color:var(--warn);font-weight:600;font-size:.78rem}
.mono{font:500 .8rem/1.45 "Signer Mono",ui-monospace,monospace}
.digest{font:500 .7rem/1.45 "Signer Mono",ui-monospace,monospace;color:var(--muted);overflow-wrap:anywhere;margin-bottom:.8rem}
.field{display:grid;gap:.3rem;margin:.75rem 0 .2rem;font-size:.84rem}
.field input{width:100%;min-height:44px;padding:.55rem .65rem;border:1px solid var(--ink);border-radius:3px;background:var(--page);color:var(--ink);font:500 1rem/1.2 "Signer Mono",ui-monospace,monospace}
.field input:focus-visible{outline:2px solid var(--ink);outline-offset:2px}
.error{min-height:1.2em;color:var(--warn);font-size:.82rem;margin:.35rem 0 .1rem}
.error:empty{min-height:0;margin:0}
.actions{display:flex;flex-wrap:wrap;align-items:center;gap:.5rem;margin-top:.8rem}
button{min-height:44px;padding:0 1.1rem;border:1px solid var(--ink);border-radius:3px;font:500 .8rem/1 "Signer Mono",ui-monospace,monospace;letter-spacing:.03em;cursor:pointer}
button.primary{background:var(--ink);color:var(--surface)}
button.ghost{background:transparent;color:var(--ink)}
button:focus-visible{outline:2px solid var(--ink);outline-offset:3px}
button:disabled,input:disabled{opacity:.55;cursor:wait}
.stage{color:var(--muted);font-size:.8rem}
.paper{display:grid;grid-template-columns:repeat(auto-fill,minmax(6.6rem,1fr));gap:.4rem .5rem;margin:.85rem 0 .7rem;padding:.7rem .75rem;border:1px solid var(--ink);border-radius:3px;background:var(--page);list-style:none;counter-reset:g}
.paper li{counter-increment:g;font:500 1.02rem/1.4 "Signer Mono",ui-monospace,monospace;letter-spacing:.06em;white-space:nowrap}
.paper li::before{content:counter(g) ".";display:inline-block;min-width:1.7rem;color:var(--muted);font-size:.72rem;letter-spacing:0}
.idle{padding:.2rem 0}`;
  const lock =
    '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><rect x="2.5" y="7" width="11" height="7.5" rx="1"/><path d="M5 7V5a3 3 0 0 1 6 0v2"/></svg>';
  const csp = [
    "default-src 'none'",
    `script-src '${sha(script)}'`,
    `style-src '${sha(style)}'`,
    "font-src data:",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${esc(csp)}">
<meta name="robots" content="noindex">
<meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(cfg.short)} signer</title>
<style>${style}</style></head>
<body><header>${lock}<b>${esc(cfg.short)} signer</b><span>Isolated frame · no network</span></header>
<main id="view" aria-live="polite"></main>
<script>${script}</script></body></html>
`;
  writeFileSync(join(dist, "signer.html"), html);
  return { bytes: html.length };
}
