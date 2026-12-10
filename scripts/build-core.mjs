// Builds the browser crypto/contract bundle (dist/js/veriq-core.js) and the deploy data.
//
// Contract addresses are fixed before anything is deployed: every contract is created through the
// deterministic deployment proxy (CREATE2 factory 0x4e59…956c, present on Robinhood Chain) with a fixed
// salt, so its address depends only on the compiled bytecode. The site checks eth_getCode at those
// addresses and switches the on-chain features on as soon as the contracts exist.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { build } from "esbuild";

export const FACTORY = "0x4e59b44847b379578588920ca78fbf26c0b4956c";
const hex = (b) => Buffer.from(b).toString("hex");
const SALT = "0x" + hex(keccak_256(new TextEncoder().encode("veriq-protocol/v1")));
const word = (addr) => addr.replace(/^0x/, "").toLowerCase().padStart(64, "0");

function create2(initcode) {
  const hash = keccak_256(Buffer.from(initcode.replace(/^0x/, ""), "hex"));
  const data = Buffer.concat([Buffer.from("ff", "hex"), Buffer.from(FACTORY.slice(2), "hex"), Buffer.from(SALT.slice(2), "hex"), Buffer.from(hash)]);
  return "0x" + hex(keccak_256(data)).slice(24);
}

export function deployments(root, chainId) {
  const art = (name) => {
    const p = join(root, "contracts", "out", `${name}.json`);
    return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : null;
  };
  const list = [];
  const verifier = art("MLDSA44Verifier");
  if (verifier) {
    const v = { key: "verifier", name: "ML-DSA-44 verifier", contract: "MLDSA44Verifier", initcode: verifier.bytecode, settings: verifier.settings };
    v.address = create2(v.initcode);
    list.push(v);
    for (const [key, name, contract] of [
      ["registry", "Identity registry", "VeriqRegistry"],
      ["vault", "Vault", "VeriqVault"],
    ]) {
      const a = art(contract);
      if (!a) continue;
      const initcode = a.bytecode + word(v.address); // constructor(IMLDSA44Verifier verifier)
      list.push({ key, name, contract, initcode, address: create2(initcode), settings: a.settings });
    }
  }
  const contracts = Object.fromEntries(list.map((c) => [c.key, { address: c.address, name: c.name, contract: c.contract }]));
  return { chainId, factory: FACTORY, salt: SALT, contracts, list };
}

export async function buildCore(root, dist, chainId) {
  const d = deployments(root, chainId);
  const pub = { chainId: d.chainId, factory: d.factory, salt: d.salt, contracts: d.contracts };
  mkdirSync(join(root, "src", "lib"), { recursive: true });
  writeFileSync(join(root, "src", "lib", "deployments.gen.json"), JSON.stringify(pub, null, 2) + "\n");
  await build({
    entryPoints: [join(root, "src", "lib", "core.js")],
    bundle: true,
    minify: true,
    format: "iife",
    globalName: "Veriq",
    target: ["es2020"],
    outfile: join(dist, "js", "veriq-core.js"),
    legalComments: "eof",
    logLevel: "warning",
  });
  // Init code for the /deploy page (only that page loads it).
  const data = { ...pub, items: d.list.map(({ key, name, contract, initcode, address, settings }) => ({ key, name, contract, initcode, address, settings })) };
  writeFileSync(join(dist, "js", "deploy-data.js"), `window.VERIQ_DEPLOY=${JSON.stringify(data)};\n`);
  return pub;
}
