// Test chain (Foundry's anvil, started as a child process) plus tiny JSON-RPC helpers shared by the
// contract tests. Needs anvil: $ANVIL, or `anvil` on the PATH (see scripts/anvil.mjs to install it).
// Each startChain() gets its own anvil on a free port (ANVIL_PORT picks the port), stopped on exit.
// The tests set the gas of every transaction (send() defaults to 30,000,000), so anvil never estimates it.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startAnvil, LOCAL_CHAIN } from "../../scripts/anvil.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
export const artifact = (name) => JSON.parse(fs.readFileSync(path.join(here, "..", "out", `${name}.json`), "utf8"));

export async function startChain() {
  const { provider } = await startAnvil({ port: Number(process.env.ANVIL_PORT || 0), args: LOCAL_CHAIN });
  const rpc = (method, params = []) => provider.request({ method, params });
  const accounts = await rpc("eth_accounts");
  async function send(tx) {
    const hash = await rpc("eth_sendTransaction", [{ from: accounts[0], gas: "0x1c9c380", ...tx }]);
    const receipt = await rpc("eth_getTransactionReceipt", [hash]);
    return receipt;
  }
  async function deploy(name, from = accounts[0]) {
    const r = await send({ from, data: artifact(name).bytecode });
    if (r.status !== "0x1") throw new Error(`deploy ${name} failed`);
    return r.contractAddress;
  }
  const call = (to, data, from = accounts[0]) => rpc("eth_call", [{ from, to, data, gas: "0x5f5e100" }, "latest"]);
  const estimate = (to, data, from = accounts[0]) => rpc("eth_estimateGas", [{ from, to, data, gas: "0x5f5e100" }]);
  return { provider, rpc, accounts, send, deploy, call, estimate };
}
