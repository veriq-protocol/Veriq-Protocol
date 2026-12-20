// Starts Foundry's anvil as a child process and talks to it over JSON-RPC. Shared by the contract tests
// (contracts/test/chain.mjs) and the local chain (scripts/dev-chain.mjs).
//   const node = await startAnvil({ port: 0, args: ["--chain-id", "4663"] });   // port 0: any free port
//   const accounts = await node.provider.request({ method: "eth_accounts", params: [] });
//   await node.stop();
// The binary is $ANVIL, or `anvil` on the PATH. To install Foundry, which includes anvil:
//   curl -L https://foundry.paradigm.xyz | bash   then   foundryup
// anvil is stopped when this process exits or gets SIGINT, SIGTERM or SIGHUP.
// anvil mines each transaction right away but in the background, so provider.request() waits for
// eth_sendTransaction's receipt before it returns the hash: a receipt can be read right after, as on an
// in-process chain. A JSON-RPC error is thrown as an Error with the node's `code` and `data` (for a
// revert, `data` is the revert data as a hex string).
import { spawn } from "node:child_process";
import { constants } from "node:os";

export const INSTALL_HINT =
  "Install Foundry, which includes anvil: curl -L https://foundry.paradigm.xyz | bash, then foundryup (see https://getfoundry.sh). " +
  "Or set ANVIL to the path of an anvil binary.";

// The local chain the tests and scripts/dev-chain.mjs run: Cancun rules (the contracts are compiled for
// Shanghai, which Cancun runs unchanged; the Uniswap v4 pool manager needs Cancun's transient storage), chain ID 4663, a 120M block gas limit, 6 accounts with 1,000 ETH each (anvil's
// default test accounts, the same on every run), each transaction mined as soon as it is sent, and no
// contract but the ones deployed on it (anvil's built-in CREATE2 deployer is left out).
export const LOCAL_CHAIN = [
  "--chain-id", "4663",
  "--hardfork", "cancun",
  "--gas-limit", "120000000",
  "--accounts", "6",
  "--balance", "1000",
  "--disable-default-create2-deployer",
];

const running = new Set();
let hooked = false;
function track(child) {
  running.add(child);
  child.once("exit", () => running.delete(child));
  if (hooked) return;
  hooked = true;
  const stopAll = () => {
    for (const c of running) c.kill();
  };
  process.on("exit", stopAll);
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"])
    process.on(sig, () => {
      stopAll();
      process.exit(128 + constants.signals[sig]);
    });
}

export async function startAnvil({ host = "127.0.0.1", port = 0, args = [], timeoutMs = 30_000 } = {}) {
  const bin = process.env.ANVIL || "anvil";
  const child = spawn(bin, ["--host", host, "--port", String(port), ...args], { stdio: ["ignore", "pipe", "pipe"] });
  track(child);
  // anvil logs every request. Its output is read and dropped (a full pipe would stall it); the end is
  // kept for error messages.
  let output = "";
  const keep = (chunk) => {
    output = (output + chunk).slice(-4000);
  };
  child.stdout.setEncoding("utf8").on("data", keep);
  child.stderr.setEncoding("utf8").on("data", keep);

  const url = await new Promise((resolve, reject) => {
    const settle = () => {
      clearTimeout(timer);
      child.off("error", onError).off("exit", onExit);
      child.stdout.off("data", onData);
    };
    const fail = (err) => {
      settle();
      child.kill();
      reject(err);
    };
    const onError = (e) => fail(e.code === "ENOENT" ? new Error(`anvil was not found (${bin}). ${INSTALL_HINT}`) : e);
    const onExit = (code, signal) => fail(new Error(`anvil stopped (${signal || `exit code ${code}`}) before it was ready:\n${output.trim()}`));
    // "Listening on 127.0.0.1:8545" means this anvil holds the port (with port 0, it names the one it got).
    const onData = () => {
      const m = /Listening on (\S+):(\d+)/.exec(output);
      if (!m) return;
      settle();
      resolve(`http://${m[1]}:${m[2]}`);
    };
    const timer = setTimeout(() => fail(new Error(`anvil did not start within ${timeoutMs / 1000} s:\n${output.trim()}`)), timeoutMs);
    child.on("error", onError).on("exit", onExit);
    child.stdout.on("data", onData);
  });
  child.on("error", () => {}); // after startup, a failed request reports the problem

  let id = 0;
  async function call(method, params) {
    let res;
    try {
      res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) });
    } catch (e) {
      const gone = child.exitCode !== null || child.signalCode !== null;
      throw new Error(`anvil at ${url} did not answer ${method}: ${e.cause?.message || e.message}${gone ? `\nanvil has stopped:\n${output.trim()}` : ""}`);
    }
    const text = await res.text();
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      throw new Error(`anvil answered ${method} with HTTP ${res.status}: ${text.slice(0, 200)}`);
    }
    if (body.error) throw Object.assign(new Error(body.error.message), { code: body.error.code, data: body.error.data, method });
    return body.result;
  }
  async function mined(hash, timeout = 60_000) {
    const deadline = Date.now() + timeout;
    for (let wait = 1; ; wait = Math.min(wait * 2, 50)) {
      if (await call("eth_getTransactionReceipt", [hash])) return;
      if (Date.now() > deadline) throw new Error(`transaction ${hash} was not mined within ${timeout / 1000} s`);
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  async function request({ method, params = [] }) {
    const result = await call(method, params);
    if (method === "eth_sendTransaction" || method === "eth_sendRawTransaction") await mined(result);
    return result;
  }
  function stop() {
    if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
    return new Promise((resolve) => {
      child.once("exit", () => resolve());
      child.kill();
    });
  }
  return { url, child, provider: { request, disconnect: stop }, stop };
}

// The Uniswap v4 pool manager, installed at its Robinhood Chain address with the code read from there
// (contracts/test/vectors/uniswap-v4-pool-manager.json). Version 3 of the agent launchpad opens its pools in it.
export async function installPoolManager(rpc) {
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const file = fileURLToPath(new URL("../contracts/test/vectors/uniswap-v4-pool-manager.json", import.meta.url));
  const { address, code } = JSON.parse(readFileSync(file, "utf8"));
  await rpc("anvil_setCode", [address, code]);
  return address;
}
