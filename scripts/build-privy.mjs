// Bundles src/privy/bridge.jsx (Privy, React, viem) into dist/js/privy/. Code splitting keeps the first
// download small: Privy loads the parts for WalletConnect, Coinbase and the rest only when they are used.
// The site loads this bundle only when someone connects (see "Privy" in public/js/site.js).
//
// The minified files carry no license comments. Instead, every bundled package's license text (and NOTICE
// file, where one exists) is collected into dist/js/privy/THIRD-PARTY-NOTICES.txt, and each file points to it.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { build } from "esbuild";

const NOTICES = "THIRD-PARTY-NOTICES.txt";

export async function buildPrivy(root, dist) {
  const outdir = join(dist, "js", "privy");
  const result = await build({
    entryPoints: {
      privy: join(root, "src/privy/bridge.jsx"),
      "vault-funding": join(root, "src/privy/vault-funding.jsx"),
    },
    outdir,
    bundle: true,
    splitting: true,
    format: "esm",
    jsx: "automatic",
    minify: true,
    target: "es2020",
    chunkNames: "chunk-[hash]",
    define: { "process.env.NODE_ENV": '"production"', global: "globalThis" },
    legalComments: "none",
    banner: { js: `/*! Third-party licenses: /js/privy/${NOTICES} */` },
    metafile: true,
    logLevel: "warning",
  });
  writeFileSync(join(outdir, NOTICES), notices(root, Object.keys(result.metafile.inputs)));
}

// The package folder of every bundled file, read from the build's list of inputs.
function notices(root, inputs) {
  const dirs = new Set();
  for (const input of inputs) {
    const m = input.replace(/\\/g, "/").match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//);
    if (m) dirs.add(m[1]);
  }
  const pkgs = new Map();
  for (const dir of dirs) {
    const pj = join(root, dir, "package.json");
    if (!existsSync(pj)) continue;
    const p = JSON.parse(readFileSync(pj, "utf8"));
    const key = `${p.name}@${p.version}`;
    if (pkgs.has(key)) continue;
    const license = typeof p.license === "string" ? p.license : p.license?.type || (p.licenses || []).map((l) => l.type || l).join(" OR ") || "not stated in its package.json";
    const files = readdirSync(join(root, dir))
      .filter((f) => /^(licen[cs]e|copying|notice)(\.|-|$)/i.test(f))
      .sort()
      .map((f) => ({ f, text: readFileSync(join(root, dir, f), "utf8").trim() }));
    pkgs.set(key, { name: p.name, version: p.version, license, files });
  }
  const list = [...pkgs.values()].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
  const rule = "-".repeat(78);
  const head = [
    "Third-party software in /js/privy/",
    "",
    "The sign-in bundle in this folder is built from the third-party packages below. Each is listed with its",
    "version and license, followed by the license and notice files it ships with, as its license requires.",
    "",
    ...list.map((p) => `  ${p.name} ${p.version} (${p.license})`),
  ];
  const body = list.map((p) =>
    [rule, `${p.name} ${p.version}`, `License: ${p.license}`, ...(p.files.length ? p.files.map(({ f, text }) => `\n[${f}]\n\n${text}`) : ["(The package ships no license file.)"])].join("\n"),
  );
  return [...head, "", ...body, ""].join("\n");
}
