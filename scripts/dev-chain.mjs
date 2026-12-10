// Local copy of Robinhood Chain for testing the site end to end.
//   node scripts/dev-chain.mjs [--port 8545] [--fast-verifier] [--no-deploy]
// Starts ganache with chainId 4663, installs the deterministic deployment proxy at its real address,
// and deploys the Veriq contracts through it, so they land at the same addresses the site expects.
// --fast-verifier swaps the ML-DSA verifier's code for one that accepts everything (UI work only).
// --no-deploy installs only the deployment proxy, to try the /deploy page.
// Browser tests route the public RPC URL to this node (see scripts/e2e/harness.cjs).
import ganache from "ganache";
import { fileURLToPath } from "node:url";
import { join, dirname } from "node:path";
import { deployments, FACTORY } from "./build-core.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const PORT = Number(arg("--port", 8545));
const FACTORY_CODE = "0x7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3";
const ACCEPT_ALL = "0x600160005260206000f3"; // returns abi.encode(true)

const server = ganache.server({
  logging: { quiet: true },
  chain: { chainId: 4663, hardfork: "shanghai" },
  miner: { blockGasLimit: 120_000_000, defaultTransactionGasLimit: 30_000_000 },
  wallet: { deterministic: true, totalAccounts: 6, defaultBalance: 1000 },
});
await new Promise((res, rej) => server.listen(PORT, "127.0.0.1", (err) => (err ? rej(err) : res())));
const p = server.provider;
const rpc = (method, params = []) => p.request({ method, params });
const [deployer] = await rpc("eth_accounts");
await rpc("evm_setAccountCode", [FACTORY, FACTORY_CODE]);

const d = deployments(root, 4663);
if (!d.list.length) console.warn("No MLDSA44Verifier artifact yet: run node contracts/compile.mjs once the verifier exists.");
for (const c of process.argv.includes("--no-deploy") ? [] : d.list) {
  const hash = await rpc("eth_sendTransaction", [{ from: deployer, to: FACTORY, data: d.salt + c.initcode.slice(2), gas: "0x5f5e100" }]);
  const r = await rpc("eth_getTransactionReceipt", [hash]);
  const code = await rpc("eth_getCode", [c.address, "latest"]);
  if (r.status !== "0x1" || code === "0x") throw new Error(`Deploying ${c.contract} failed`);
  console.log(`${c.contract.padEnd(18)} ${c.address}  gas ${Number.parseInt(r.gasUsed, 16).toLocaleString()}`);
}
if (process.argv.includes("--fast-verifier") && d.contracts.verifier) {
  await rpc("evm_setAccountCode", [d.contracts.verifier.address, ACCEPT_ALL]);
  console.log("Verifier replaced with an accept-all stub (UI testing only).");
}
console.log(`Local ${d.chainId} chain on http://127.0.0.1:${PORT} · funded test accounts:`);
(await rpc("eth_accounts")).forEach((a, i) => console.log(`  [${i}] ${a}`));
