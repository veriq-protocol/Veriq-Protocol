// Local copy of Robinhood Chain for testing the site end to end.
//   node scripts/dev-chain.mjs [--port 8545] [--fast-verifier] [--no-deploy]
// Starts anvil (Foundry; $ANVIL or `anvil` on the PATH, see scripts/anvil.mjs) on 127.0.0.1 with
// chainId 4663, installs the deterministic deployment proxy and the Uniswap v4 pool manager at their real
// addresses, and deploys the Veriq contracts through the proxy, so they land at the same addresses the site expects.
// --fast-verifier swaps the ML-DSA verifier's code for one that accepts everything (UI work only).
// --no-deploy installs only the deployment proxy, to try the /deploy page.
// The funded accounts are anvil's default test accounts, the same on every run. Ctrl-C stops the chain.
// Browser tests route the public RPC URL to this node (see scripts/e2e/harness.cjs).
import { fileURLToPath } from "node:url";
import { join, dirname } from "node:path";
import { deployments, FACTORY } from "./build-core.mjs";
import { startAnvil, LOCAL_CHAIN, installPoolManager } from "./anvil.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const PORT = Number(arg("--port", 8545));
const FACTORY_CODE = "0x7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3";
const ACCEPT_ALL = "0x600160005260206000f3"; // returns abi.encode(true)

// The same chain as the contract tests (LOCAL_CHAIN in scripts/anvil.mjs). It has no built-in CREATE2
// deployer: the deployment proxy is installed here, at its real address.
const node = await startAnvil({ host: "127.0.0.1", port: PORT, args: LOCAL_CHAIN });
const rpc = (method, params = []) => node.provider.request({ method, params });
const [deployer] = await rpc("eth_accounts");
await rpc("anvil_setCode", [FACTORY, FACTORY_CODE]);
await installPoolManager(rpc); // the Uniswap v4 pool manager, which the agent launchpad (version 3) uses

const d = deployments(root, 4663);
if (!d.list.length) console.warn("No MLDSA44Verifier artifact yet: run node contracts/compile.mjs once the verifier exists.");
for (const c of process.argv.includes("--no-deploy") ? [] : d.list) {
  const hash = await rpc("eth_sendTransaction", [{ from: deployer, to: FACTORY, data: (c.salt || d.salt) + c.initcode.slice(2), gas: "0x5f5e100" }]);
  const r = await rpc("eth_getTransactionReceipt", [hash]);
  const code = await rpc("eth_getCode", [c.address, "latest"]);
  if (r.status !== "0x1" || code === "0x") throw new Error(`Deploying ${c.contract} failed`);
  console.log(`${c.contract.padEnd(18)} ${c.address}  gas ${Number.parseInt(r.gasUsed, 16).toLocaleString()}`);
}
if (process.argv.includes("--fast-verifier") && d.contracts.verifier) {
  await rpc("anvil_setCode", [d.contracts.verifier.address, ACCEPT_ALL]);
  console.log("Verifier replaced with an accept-all stub (UI testing only).");
}
console.log(`Local ${d.chainId} chain on ${node.url} · funded test accounts:`);
(await rpc("eth_accounts")).forEach((a, i) => console.log(`  [${i}] ${a}`));
node.child.on("exit", (code, signal) => {
  console.error(`anvil stopped (${signal || `exit code ${code}`}).`);
  process.exit(code || 1);
});
