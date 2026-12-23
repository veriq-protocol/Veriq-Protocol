// Builds Sign in with Veriq for other websites (src/lib/login.js):
//   dist/js/veriq-login.js   a classic script that defines window.VeriqLogin
//   dist/js/veriq-login.mjs  the same as an ES module, for servers (Node 18+, Deno, Bun) and pages
// Both carry the site's address and the networks' RPCs from site.config.json, and the contract addresses from
// src/lib/deployments.gen.json. Neither loads anything else.
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { build } from "esbuild";

export async function buildLogin(root, dist, config) {
  const site = new URL(config.url || "https://veriqprotocol.com").origin;
  const networks = Object.fromEntries(
    [
      ["mainnet", config.evm],
      ["testnet", config.testnet],
    ]
      .filter(([, n]) => n?.chainId && n.rpc)
      .map(([key, n]) => [String(n.chainId), { key, name: n.name, rpc: n.rpc }]),
  );
  const banner = `/* Sign in with ${config.short || config.brand}: ${site}/docs/login. MIT License. */`;
  const common = {
    entryPoints: [join(root, "src", "lib", "login.js")],
    bundle: true,
    minify: true,
    target: ["es2020"],
    write: false,
    define: { __LOGIN__: JSON.stringify({ site, networks }) },
    legalComments: "none",
    logLevel: "warning",
    banner: { js: banner },
  };
  const [iife, esm] = await Promise.all([build({ ...common, format: "iife", globalName: "VeriqLogin" }), build({ ...common, format: "esm", platform: "neutral" })]);
  mkdirSync(join(dist, "js"), { recursive: true });
  writeFileSync(join(dist, "js", "veriq-login.js"), iife.outputFiles[0].text);
  writeFileSync(join(dist, "js", "veriq-login.mjs"), esm.outputFiles[0].text);
}
