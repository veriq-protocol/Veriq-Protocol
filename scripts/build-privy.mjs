// Bundles src/privy/bridge.jsx (Privy, React, viem) into dist/js/privy/. Code splitting keeps the first
// download small: Privy loads the parts for WalletConnect, Coinbase and the rest only when they are used.
// The site loads this bundle only when someone connects (see "Privy" in public/js/site.js).
import { join } from "node:path";
import { build } from "esbuild";

export async function buildPrivy(root, dist) {
  await build({
    entryPoints: { privy: join(root, "src/privy/bridge.jsx") },
    outdir: join(dist, "js", "privy"),
    bundle: true,
    splitting: true,
    format: "esm",
    jsx: "automatic",
    minify: true,
    target: "es2020",
    chunkNames: "chunk-[hash]",
    define: { "process.env.NODE_ENV": '"production"', global: "globalThis" },
    legalComments: "none",
    logLevel: "warning",
  });
}
