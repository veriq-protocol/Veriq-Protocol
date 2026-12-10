// In-process test chain (ganache) plus tiny JSON-RPC helpers shared by the contract tests.
import ganache from "ganache";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const artifact = (name) => JSON.parse(fs.readFileSync(path.join(here, "..", "out", `${name}.json`), "utf8"));

export async function startChain() {
  const provider = ganache.provider({
    logging: { quiet: true },
    chain: { hardfork: "shanghai", chainId: 4663, allowUnlimitedContractSize: false },
    miner: { blockGasLimit: 120_000_000, defaultTransactionGasLimit: 30_000_000 },
    wallet: { totalAccounts: 6, defaultBalance: 1000 },
  });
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
