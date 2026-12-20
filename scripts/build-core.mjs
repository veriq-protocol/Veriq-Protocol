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

function create2(initcode, salt = SALT) {
  const hash = keccak_256(Buffer.from(initcode.replace(/^0x/, ""), "hex"));
  const data = Buffer.concat([Buffer.from("ff", "hex"), Buffer.from(FACTORY.slice(2), "hex"), Buffer.from(salt.slice(2), "hex"), Buffer.from(hash)]);
  return "0x" + hex(keccak_256(data)).slice(24);
}

// The Uniswap v4 PoolManager on Robinhood Chain (the same address and code on the testnet). Versions 3
// and 4 of the agent launchpad open each agent's pool in it.
export const POOL_MANAGER = "0x8366a39cc670b4001a1121b8f6a443a643e40951";
// A Uniswap v4 hook's lowest 14 address bits say which hook calls the pool manager makes. The salt of
// versions 3 and 4 is the first one from the project salt upward (SALT + n) that gives an address with
// exactly their flags there; the search is the same on every build, so the address depends only on the
// init code.
export function hookSalt(initcode, flags) {
  const hash = keccak_256(Buffer.from(initcode.replace(/^0x/, ""), "hex"));
  const data = Buffer.concat([Buffer.from("ff", "hex"), Buffer.from(FACTORY.slice(2), "hex"), Buffer.alloc(32), Buffer.from(hash)]);
  const base = BigInt(SALT);
  for (let n = 0n; n < 4_000_000n; n++) {
    const salt = ((base + n) % (1n << 256n)).toString(16).padStart(64, "0");
    data.write(salt, 21, "hex");
    const h = keccak_256(data);
    if ((((h[30] << 8) | h[31]) & 0x3fff) === flags) return { salt: "0x" + salt, address: "0x" + hex(h).slice(24) };
  }
  throw new Error("No salt found for the hook flags.");
}
const HOOK_FLAGS = 0x20cc; // versions 3 and 4

// Version 4's platform fee recipient: site.config.json "platformFeeTo", a public address that goes into
// the launchpad's init code (so into its address). VERIQ_PLATFORM_FEE_TO overrides it for local test
// chains only; a build for the site must use the configured one.
export function platformFeeTo(root) {
  const env = String(process.env.VERIQ_PLATFORM_FEE_TO || "").trim();
  const value = env || String(readJson(join(root, "site.config.json"))?.platformFeeTo || "").trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(value) || /^0x0{40}$/.test(value))
    throw new Error(
      'site.config.json "platformFeeTo" is not set to an address. Version 4 of the agent launchpad needs it: the platform fee recipient is part of its init code and address.',
    );
  return { address: value.toLowerCase(), override: !!env };
}

const readJson = (p) => (existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : null);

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
    // The bond holds one token, the project token (site.config.json "ca"), which exists only on mainnet:
    // its init code carries that address, so it is the same contract at the same address on every network,
    // and it is offered for deployment on mainnet only.
    const bond = art("VeriqBond");
    const registry = list.find((c) => c.key === "registry");
    const ca = String(readJson(join(root, "site.config.json"))?.ca || "").trim();
    if (bond && registry && /^0x[0-9a-fA-F]{40}$/.test(ca)) {
      const initcode = bond.bytecode + word(v.address) + word(registry.address) + word(ca); // constructor(verifier, registry, token)
      list.push({ key: "bond", name: "Token bond", contract: "VeriqBond", initcode, address: create2(initcode), settings: bond.settings, token: ca, mainnetOnly: true });
    }
    // The agent launchpad, version 4: constructor(verifier, vault, pool manager, platform fee recipient),
    // the same address on every network. Each agent's token trades in its own Uniswap v4 pool, with the
    // launchpad as the pool's hook, so its address must carry the hook flags: it has a salt of its own
    // (hookSalt). The platform fee recipient is in the init code, so whoever deploys it, the fee goes there.
    const vault = list.find((c) => c.key === "vault");
    const agents4 = art("VeriqAgentsV4");
    if (agents4 && vault) {
      const fee = platformFeeTo(root).address;
      const initcode = agents4.bytecode + word(v.address) + word(vault.address) + word(POOL_MANAGER) + word(fee);
      const { salt, address } = hookSalt(initcode, HOOK_FLAGS);
      list.push({ key: "agents", name: "Agent launchpad", contract: "VeriqAgentsV4", initcode, address, salt, settings: agents4.settings, poolManager: POOL_MANAGER, platformFeeTo: fee });
    }
    // Version 3: constructor(verifier, vault, pool manager), the same pools without the platform fee.
    // Deployed on mainnet before version 4 replaced it for new launches; its agents keep their pools and
    // the site still shows and trades them. Never offered for deployment again.
    const agents3 = art("VeriqAgentsV3");
    if (agents3 && vault) {
      const initcode = agents3.bytecode + word(v.address) + word(vault.address) + word(POOL_MANAGER);
      const { salt, address } = hookSalt(initcode, HOOK_FLAGS);
      list.push({ key: "agentsV3", name: "Agent launchpad, version 3", contract: "VeriqAgentsV3", initcode, address, salt, settings: agents3.settings, poolManager: POOL_MANAGER, retired: true });
    }
    // Version 2: constructor(verifier, vault). Deployed on mainnet before version 3 replaced it for new
    // launches; its agents keep their curve and the site still shows and trades them. Never offered for
    // deployment again.
    const agents2 = art("VeriqAgentsV2");
    if (agents2 && vault) {
      const initcode = agents2.bytecode + word(v.address) + word(vault.address);
      list.push({ key: "agentsV2", name: "Agent launchpad, version 2", contract: "VeriqAgentsV2", initcode, address: create2(initcode), settings: agents2.settings, retired: true });
    }
    // Version 1 of the launchpad: constructor(verifier). Deployed on mainnet before version 2 replaced it on
    // the site; listed so its address stays pinned and recognised, and never offered for deployment again.
    const agents1 = art("VeriqAgents");
    if (agents1) {
      const initcode = agents1.bytecode + word(v.address);
      list.push({ key: "agentsV1", name: "Agent launchpad, version 1", contract: "VeriqAgents", initcode, address: create2(initcode), settings: agents1.settings, retired: true });
    }
  }
  const contracts = Object.fromEntries(
    list.map((c) => [
      c.key,
      {
        address: c.address,
        name: c.name,
        contract: c.contract,
        ...(c.token ? { token: c.token, mainnetOnly: true } : {}),
        ...(c.poolManager ? { poolManager: c.poolManager } : {}),
        ...(c.platformFeeTo ? { platformFeeTo: c.platformFeeTo } : {}),
        ...(c.retired ? { retired: true } : {}),
      },
    ]),
  );
  return { chainId, factory: FACTORY, salt: SALT, contracts, list };
}

// The deployed addresses are pinned in contracts/deployments.json. A build whose compiled contracts would
// give other addresses stops here, instead of silently pointing the site at contracts that do not exist.
function checkPinned(root, d) {
  const file = join(root, "contracts", "deployments.json");
  if (!existsSync(file)) return;
  const pinned = JSON.parse(readFileSync(file, "utf8")).networks || {};
  for (const [chain, net] of Object.entries(pinned)) {
    for (const key of ["verifier", "registry", "vault", "bond", "agents", "agentsV3", "agentsV2", "agentsV1"]) {
      const want = String(net[key] || "").toLowerCase();
      const got = String(d.contracts[key]?.address || "").toLowerCase();
      if (want && got !== want)
        throw new Error(
          `The ${key} address derived from contracts/out (${got || "none"}) is not the deployed one on chain ${chain} (${want}), pinned in contracts/deployments.json. ` +
            "Restore the deployed contracts, or redeploy and update that file in the same change.",
        );
    }
  }
}

export async function buildCore(root, dist, chainId) {
  const d = deployments(root, chainId);
  checkPinned(root, d);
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
  const data = {
    ...pub,
    items: d.list.map(({ key, name, contract, initcode, address, salt, settings, token, poolManager, platformFeeTo, mainnetOnly, retired }) => ({
      key,
      name,
      contract,
      initcode,
      address,
      settings,
      ...(salt ? { salt } : {}),
      ...(token ? { token } : {}),
      ...(poolManager ? { poolManager } : {}),
      ...(platformFeeTo ? { platformFeeTo } : {}),
      ...(mainnetOnly ? { mainnetOnly } : {}),
      ...(retired ? { retired } : {}),
    })),
  };
  writeFileSync(join(dist, "js", "deploy-data.js"), `window.VERIQ_DEPLOY=${JSON.stringify(data)};\n`);
  return pub;
}
