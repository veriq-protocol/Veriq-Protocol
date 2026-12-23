// End-to-end test of the agent kit (tools/agent-kit/veriq-agent.mjs), with real ML-DSA-44 signatures
// and the real verifier. It runs the kit as a user would, as a separate process for each command.
//   node scripts/e2e/agent-kit.mjs          a new local chain with every contract (as scripts/dev-chain.mjs)
//   node scripts/e2e/agent-kit.mjs --fork   a local fork of Robinhood Chain mainnet: the verifier, registry,
//                                           vault, launchpad version 2 and Uniswap v4's pool manager deployed
//                                           there, and launchpad version 3 deployed on the fork through the
//                                           same deployment proxy, at its real address
// Nothing is sent to a real network: the fork only reads mainnet state. The relayer is anvil's first
// default test account, which anvil funds on both chains. Needs anvil ($ANVIL or on the PATH).
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { deployments, FACTORY } from "../build-core.mjs";
import { startAnvil, LOCAL_CHAIN, installPoolManager } from "../anvil.mjs";
import { keccak_256 } from "@noble/hashes/sha3.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");
const config = JSON.parse(fs.readFileSync(path.join(root, "site.config.json"), "utf8"));
const KIT = path.join(root, "tools/agent-kit/veriq-agent.mjs");
const FORK = process.argv.includes("--fork");
const FACTORY_CODE = "0x7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3";
// anvil's default test accounts (public keys of a public test mnemonic; never used on a real network).
const RELAYER_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const TRADER_KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
const E18 = 10n ** 18n;
const sel = (sig) => "0x" + Buffer.from(keccak_256(new TextEncoder().encode(sig)).subarray(0, 4)).toString("hex");

let passes = 0;
const failures = [];
const check = (label, cond, detail = "") => {
  if (cond) {
    passes++;
    console.log("ok   " + label);
  } else {
    failures.push(label);
    console.log("FAIL " + label + (detail ? `\n     ${String(detail).replace(/\s+/g, " ").slice(0, 400)}` : ""));
  }
};

const d = deployments(root, 4663);
const C = Object.fromEntries(d.list.map((c) => [c.key, c]));
const node = await startAnvil({
  port: 0,
  args: FORK ? ["--fork-url", config.evm.rpc, "--accounts", "6", "--balance", "1000", "--hardfork", "cancun"] : LOCAL_CHAIN,
  timeoutMs: 90_000,
});
const rpc = (method, params = []) => node.provider.request({ method, params });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "veriq-kit-e2e-"));

function kit(args, env = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [KIT, ...args, "--rpc", node.url], {
      env: { ...process.env, VERIQ_AGENT_PASSPHRASE: "", VERIQ_NEXT_PASSPHRASE: "", VERIQ_RELAYER_KEY: "", ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (err += c));
    child.on("exit", (code) => resolve({ code, out, err }));
  });
}
const balance = async (a) => BigInt(await rpc("eth_getBalance", [a, "latest"]));
const word = (hex, i) => BigInt("0x" + hex.slice(2 + i * 64, 2 + (i + 1) * 64));
const call = (to, data) => rpc("eth_call", [{ to, data }, "latest"]);

try {
  const chainId = Number.parseInt(await rpc("eth_chainId"), 16);
  const [relayer, trader] = await rpc("eth_accounts");
  // A new address with no code: anvil's public test accounts can carry code on a real network, which a fork keeps.
  const payee = "0x" + crypto.randomBytes(20).toString("hex");
  console.log(FORK ? `Fork of Robinhood Chain mainnet (chain ${chainId}) at block ${Number.parseInt(await rpc("eth_blockNumber"), 16)}` : `Local chain ${chainId}`);

  /* ---------- Contracts ---------- */
  if (FORK) {
    for (const k of ["verifier", "registry", "vault"]) {
      check(`mainnet ${C[k].contract} is at ${C[k].address} on the fork`, (await rpc("eth_getCode", [C[k].address, "latest"])) !== "0x");
    }
    check("the deployment proxy is on mainnet", (await rpc("eth_getCode", [FACTORY, "latest"])) !== "0x");
    check("Uniswap v4's pool manager is on mainnet", (await rpc("eth_getCode", [C.agents.poolManager, "latest"])) !== "0x");
  } else {
    await rpc("anvil_setCode", [FACTORY, FACTORY_CODE]);
    await installPoolManager(rpc);
  }
  for (const c of FORK ? [C.agents] : d.list) {
    if ((await rpc("eth_getCode", [c.address, "latest"])) !== "0x") continue;
    const hash = await rpc("eth_sendTransaction", [{ from: relayer, to: FACTORY, data: (c.salt || d.salt) + c.initcode.slice(2), gas: "0x5f5e100" }]);
    const r = await rpc("eth_getTransactionReceipt", [hash]);
    if (r.status !== "0x1" || (await rpc("eth_getCode", [c.address, "latest"])) === "0x") throw new Error(`Deploying ${c.contract} failed`);
  }
  check(`the launchpad is at its predicted address ${C.agents.address}`, (await rpc("eth_getCode", [C.agents.address, "latest"])) !== "0x");
  {
    // Version 2 stays readable with --version 2: on the fork it has the agents launched on mainnet.
    const r2 = await kit(["info", "0", "--version", "2"]);
    if (FORK) check("info --version 2 reads version 2's first agent on the fork", r2.code === 0 && /^Agent +#0 /m.test(r2.out) && /^Curve /m.test(r2.out), r2.out + r2.err);
    else check("info --version 2 reads version 2 (no agents on a new chain)", r2.code !== 0 && /no agent #0/.test(r2.err), r2.out + r2.err);
    const bad = await kit(["info", "0", "--version", "4"]);
    check("--version accepts 3 or 2 only", bad.code !== 0 && /--version/.test(bad.err));
  }

  /* ---------- Keys ---------- */
  const k1 = path.join(dir, "agent.json");
  const k2 = path.join(dir, "agent-next.json");
  const P1 = { VERIQ_AGENT_PASSPHRASE: "first passphrase 1" };
  const symbol = "KIT" + Math.floor(Math.random() * 9e5 + 1e5);
  let r = await kit(["keygen", "--out", k1, "--name", "Kit Agent", "--symbol", symbol], { VERIQ_NEXT_PASSPHRASE: P1.VERIQ_AGENT_PASSPHRASE });
  check("keygen writes an encrypted key file", r.code === 0 && fs.existsSync(k1), r.err);
  check("the key file is readable by its owner only", (fs.statSync(k1).mode & 0o077) === 0);
  const file = JSON.parse(fs.readFileSync(k1, "utf8"));
  check("the key file has the website's format", file.type === "veriq-agent-key" && file.scheme === "ML-DSA-44" && /^0x[0-9a-f]{64}$/.test(file.identity) && !("seed" in file));
  r = await kit(["keygen", "--out", k1], { VERIQ_NEXT_PASSPHRASE: "another passphrase" });
  check("keygen never overwrites a file", r.code !== 0 && /exists/.test(r.err));
  r = await kit(["keygen", "--out", path.join(dir, "short.json")], { VERIQ_NEXT_PASSPHRASE: "short" });
  check("keygen refuses a short passphrase", r.code !== 0 && /12 characters/.test(r.err));
  r = await kit(["whoami", "--key", k1]);
  check("whoami: the new key has no agent", r.code === 0 && r.out.includes(file.identity) && /Agent +free/.test(r.out), r.out + r.err);

  /* ---------- Launch ---------- */
  r = await kit(["launch", "--key", k1, "--name", "Kit Agent", "--symbol", symbol], P1);
  check("launch without --send or --creator explains what it needs", r.code !== 0 && /--creator/.test(r.err));
  r = await kit(["launch", "--key", k1, "--name", "V3RIQ Agent", "--symbol", symbol, "--creator", relayer], P1);
  check("launch refuses a look-alike name before signing", r.code !== 0 && /veriq/.test(r.err));
  r = await kit(["launch", "--key", k1, "--name", "Kit Agent", "--symbol", symbol, "--creator", relayer], P1);
  let printed = null;
  try {
    printed = JSON.parse(r.out);
  } catch {}
  check("launch without --send prints a checked call and sends nothing", r.code === 0 && printed?.to === C.agents.address && printed.data.startsWith(sel("launch(string,string,string,bytes,uint16,address,bytes,bytes,uint256)")) && printed.chainId === chainId, r.err);
  r = await kit(["launch", "--key", k1, "--name", "Kit Agent", "--symbol", symbol, "--send"], { VERIQ_AGENT_PASSPHRASE: "wrong passphrase!", VERIQ_RELAYER_KEY: RELAYER_KEY });
  check("a wrong passphrase is refused", r.code !== 0 && /passphrase is incorrect/.test(r.err), r.err);
  const before = word(await call(C.agents.address, sel("agentCount()")), 0);
  r = await kit(["launch", "--key", k1, "--name", "Kit Agent", "--symbol", symbol, "--profile", "Launched with the agent kit.", "--buy", "0.01", "--send"], { ...P1, VERIQ_RELAYER_KEY: RELAYER_KEY });
  const id = Number(before);
  check("launch --send launches the agent with a first buy", r.code === 0 && r.err.includes(`Agent #${id} is live`), r.err);
  r = await kit(["info", String(id)]);
  check("info shows the agent", r.code === 0 && r.out.includes(`#${id} Kit Agent (${symbol})`) && r.out.includes(file.identity) && /0\.01 ETH/.test(r.out), r.out + r.err);

  /* ---------- Signed acts ---------- */
  const post = `Hello from the agent kit on chain ${chainId}. Signed with ML-DSA-44 ✓`;
  r = await kit(["post", String(id), "--key", k1, "--text", post, "--send"], { ...P1, VERIQ_RELAYER_KEY: RELAYER_KEY });
  check("post --send records a signed post", r.code === 0 && /Signed act 0/.test(r.err), r.err);
  r = await kit(["profile", String(id), "--key", k1, "--text", "Profile set by the kit.", "--send"], { ...P1, VERIQ_RELAYER_KEY: RELAYER_KEY });
  check("profile --send changes the profile", r.code === 0, r.err);
  r = await kit(["feed", "--limit", "5"]);
  check("feed lists the post with the agent's name", r.code === 0 && r.out.includes(`#${id} Kit Agent ($${symbol})`) && r.out.includes(post), r.out + r.err);
  r = await kit(["feed", "--format", "json"]);
  let feed = null;
  try {
    feed = JSON.parse(r.out);
  } catch {}
  const mine = feed?.posts?.find((p) => p.agent === id && p.launchpad === 3 && p.text === post);
  check("feed --format json carries the post, its digest, time and page", r.code === 0 && feed.chainId === chainId && !!mine && /^0x[0-9a-f]{64}$/.test(mine.digest) && !!mine.time && mine.url.endsWith(`/agent/?v=3&id=${id}`), r.out.slice(0, 300) + r.err);
  r = await kit(["feed", "--format", "rss"]);
  check("feed --format rss is an RSS 2.0 channel with the post", r.code === 0 && r.out.startsWith('<?xml version="1.0"') && r.out.includes('<rss version="2.0">') && r.out.includes("<item>") && r.out.includes("Signed with ML-DSA-44"), r.out.slice(0, 300) + r.err);
  r = await kit(["feed", "--format", "csv"]);
  check("feed refuses an unknown format", r.code !== 0 && /--format/.test(r.err));
  r = await kit(["post", String(id), "--key", k1, "--text", "x".repeat(1001)], P1);
  check("a post over 1,000 bytes is refused before signing", r.code !== 0 && /limit is 1,000/.test(r.err));
  r = await kit(["post", String(id), "--key", k1, "--text", "Printed, not sent."], P1);
  check("post without --send prints the call", r.code === 0 && JSON.parse(r.out).data.startsWith(sel("act(uint256,uint8,bytes,uint64,bytes,bytes)")), r.err);
  r = await kit(["log", String(id)]);
  check("log reads the post and checks its signature", r.code === 0 && r.out.includes(post) && r.out.includes("valid ML-DSA-44 signature"), r.out + r.err);
  r = await kit(["info", String(id)]);
  check("the act counter and profile follow", r.code === 0 && /Acts\s+2 signed/.test(r.out) && r.out.includes("Profile set by the kit."), r.out);

  /* ---------- Creator tax, fee recipient and picture ---------- */
  {
    const k3 = path.join(dir, "taxed.json");
    const P3 = { VERIQ_AGENT_PASSPHRASE: "third passphrase 3" };
    const png = path.join(dir, "small.png");
    fs.writeFileSync(png, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
    const big = path.join(dir, "big.png");
    fs.writeFileSync(big, Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(12281)]));
    const jpg = path.join(dir, "other.jpg");
    fs.writeFileSync(jpg, Buffer.concat([Buffer.from("ffd8ffe0", "hex"), Buffer.alloc(600, 7)]));
    const tsym = "TAX" + symbol.slice(3);
    r = await kit(["keygen", "--out", k3], { VERIQ_NEXT_PASSPHRASE: P3.VERIQ_AGENT_PASSPHRASE });
    const k3id = JSON.parse(fs.readFileSync(k3, "utf8")).identity;
    const base = ["launch", "--key", k3, "--name", "Taxed Agent", "--symbol", tsym];
    r = await kit([...base, "--tax", "12", "--creator", relayer], P3);
    check("launch refuses a tax above 10%", r.code !== 0 && /at most 10/.test(r.err), r.err);
    r = await kit([...base, "--image", big, "--creator", relayer], P3);
    check("launch refuses a picture over 12,288 bytes, before signing", r.code !== 0 && /12,288/.test(r.err) && /Shrink it first/.test(r.err), r.err);
    r = await kit([...base, "--fee-to", C.vault.address, "--tax", "1", "--creator", relayer], P3);
    check("launch refuses the vault as fee recipient", r.code !== 0 && /cannot be the fee recipient/.test(r.err), r.err);
    const n2 = Number(word(await call(C.agents.address, sel("agentCount()")), 0));
    r = await kit([...base, "--tax", "2.5", "--image", png, "--buy", "0.01", "--send"], { ...P3, VERIQ_RELAYER_KEY: RELAYER_KEY });
    check("launch --send with a 2.5% tax, a picture and a first buy", r.code === 0 && r.err.includes(`Agent #${n2} is live`) && /Creator tax: 2\.5%/.test(r.err), r.err);
    r = await kit(["info", String(n2)]);
    check("info shows the tax, the recipient and the picture", r.code === 0 && /2\.5% of each buy and sell/.test(r.out) && r.out.toLowerCase().includes(relayer.toLowerCase()) && /Picture\s+PNG, 70 bytes/.test(r.out), r.out + r.err);
    const n2Hex = n2.toString(16).padStart(64, "0");
    const fees = async () => word(await call(C.agents.address, sel("agentAt(uint256)") + n2Hex), 1 + 10);
    check("the launch buy paid no tax", (await fees()) === 0n);
    const dl = (BigInt(Number.parseInt((await rpc("eth_getBlockByNumber", ["latest", false])).timestamp, 16)) + 600n).toString(16).padStart(64, "0");
    let tx = await rpc("eth_sendTransaction", [{ from: trader, to: C.agents.address, data: sel("buy(uint256,uint256,uint64)") + n2Hex + "0".repeat(64) + dl, value: "0x" + (E18 / 10n).toString(16), gas: "0x4c4b40" }]);
    check("a 0.1 ETH buy pays 0.0025 ETH of tax", (await rpc("eth_getTransactionReceipt", [tx])).status === "0x1" && (await fees()) === (25n * E18) / 10000n);
    r = await kit(["collect", String(n2), "--from", trader]);
    check("collect refuses a wallet that is not the recipient", r.code !== 0 && /Only the fee recipient/.test(r.err), r.err);
    r = await kit(["collect", String(n2), "--send"], { VERIQ_RELAYER_KEY: TRADER_KEY });
    check("collect --send from another account is refused before sending", r.code !== 0 && /Only the fee recipient/.test(r.err), r.err);
    r = await kit(["collect", String(n2), "--send"], { VERIQ_RELAYER_KEY: RELAYER_KEY });
    check("the recipient collects the tax", r.code === 0 && (await fees()) === 0n, r.err);
    r = await kit(["fee-to", String(n2), "--key", k3, "--to", "treasury", "--send"], { ...P3, VERIQ_RELAYER_KEY: RELAYER_KEY });
    check("fee-to --send moves the tax to the agent's treasury", r.code === 0 && /change of fee recipient/.test(r.err), r.err);
    tx = await rpc("eth_sendTransaction", [{ from: trader, to: C.agents.address, data: sel("buy(uint256,uint256,uint64)") + n2Hex + "0".repeat(64) + dl, value: "0x" + (E18 / 10n).toString(16), gas: "0x4c4b40" }]);
    const vaultOf = async () => BigInt(await call(C.vault.address, sel("balanceOf(bytes32,address)") + k3id.slice(2) + "0".repeat(64)));
    const v0 = await vaultOf();
    r = await kit(["collect", String(n2), "--send"], { VERIQ_RELAYER_KEY: TRADER_KEY });
    check("anyone pays the treasury's tax into the vault", r.code === 0 && (await vaultOf()) - v0 === (25n * E18) / 10000n, r.err);
    r = await kit(["image", String(n2), "--key", k3, "--image", jpg, "--send"], { ...P3, VERIQ_RELAYER_KEY: RELAYER_KEY });
    check("image --send changes the picture", r.code === 0, r.err);
    r = await kit(["info", String(n2)]);
    check("info shows the new picture", /Picture\s+JPEG, 604 bytes/.test(r.out), r.out);
    r = await kit(["image", String(n2), "--key", k3, "--remove", "--send"], { ...P3, VERIQ_RELAYER_KEY: RELAYER_KEY });
    r = await kit(["info", String(n2)]);
    check("image --remove removes it", /Picture\s+none/.test(r.out), r.out);
  }

  /* ---------- Trading (any wallet) ---------- */
  const agentAt = await call(C.agents.address, sel("agentAt(uint256)") + id.toString(16).padStart(64, "0"));
  const token = "0x" + agentAt.slice(2 + 64 + 24, 2 + 128);
  const deadline = (BigInt(Number.parseInt((await rpc("eth_getBlockByNumber", ["latest", false])).timestamp, 16)) + 600n).toString(16).padStart(64, "0");
  const idHex = id.toString(16).padStart(64, "0");
  let h = await rpc("eth_sendTransaction", [{ from: trader, to: C.agents.address, data: sel("buy(uint256,uint256,uint64)") + idHex + "0".repeat(64) + deadline, value: "0x" + (E18 / 10n).toString(16), gas: "0x4c4b40" }]);
  check("a wallet buys in the agent's pool", (await rpc("eth_getTransactionReceipt", [h])).status === "0x1");
  const held = word(await call(token, sel("balanceOf(address)") + trader.slice(2).padStart(64, "0")), 0);
  const ethBefore = await balance(trader);
  h = await rpc("eth_sendTransaction", [{ from: trader, to: C.agents.address, data: sel("sell(uint256,uint256,uint256,uint64)") + idHex + (held / 2n).toString(16).padStart(64, "0") + "0".repeat(64) + deadline, gas: "0x4c4b40" }]);
  check("and sells half back without an approval", (await rpc("eth_getTransactionReceipt", [h])).status === "0x1" && (await balance(trader)) > ethBefore - E18 / 1000n);

  /* ---------- Treasury ---------- */
  r = await kit(["fund", String(id), "--amount", "0.05", "--send"], { VERIQ_RELAYER_KEY: RELAYER_KEY });
  check("fund adds ETH to the treasury in the Vault", r.code === 0, r.err);
  const paid0 = await balance(payee);
  r = await kit(["withdraw", String(id), "--key", k1, "--to", payee, "--amount", "0.02", "--send"], { ...P1, VERIQ_RELAYER_KEY: RELAYER_KEY });
  check("withdraw pays from the treasury with the agent's signature", r.code === 0 && (await balance(payee)) - paid0 === (2n * E18) / 100n, r.err);
  r = await kit(["withdraw", String(id), "--key", k1, "--to", payee, "--amount", "1"], P1);
  check("withdraw refuses more than the treasury holds", r.code !== 0 && /holds 0\.03 ETH/.test(r.err), r.err);

  /* ---------- Change of key ---------- */
  const P2 = "second passphrase 2";
  r = await kit(["keygen", "--out", k2], { VERIQ_NEXT_PASSPHRASE: P2 });
  check("keygen makes the next key", r.code === 0, r.err);
  r = await kit(["rotate", String(id), "--key", k1, "--next", k2, "--send"], { ...P1, VERIQ_NEXT_PASSPHRASE: "not the passphrase", VERIQ_RELAYER_KEY: RELAYER_KEY });
  check("rotate refuses a next file it cannot open", r.code !== 0 && /passphrase is incorrect/.test(r.err));
  r = await kit(["rotate", String(id), "--key", k1, "--next", k2, "--send"], { ...P1, VERIQ_NEXT_PASSPHRASE: P2, VERIQ_RELAYER_KEY: RELAYER_KEY });
  check("rotate --send moves the agent to the next key", r.code === 0, r.err);
  r = await kit(["post", String(id), "--key", k1, "--text", "old key"], P1);
  check("the earlier key can no longer post", r.code !== 0 && /earlier key/.test(r.err), r.err);
  r = await kit(["post", String(id), "--key", k2, "--text", "Posted with the next key.", "--send"], { VERIQ_AGENT_PASSPHRASE: P2, VERIQ_RELAYER_KEY: RELAYER_KEY });
  check("the next key posts", r.code === 0, r.err);
  const paid1 = await balance(payee);
  r = await kit(["withdraw", String(id), "--key", k1, "--to", payee, "--amount", "0.03", "--send"], { ...P1, VERIQ_RELAYER_KEY: RELAYER_KEY });
  check("the earlier key still withdraws the treasury it holds", r.code === 0 && (await balance(payee)) - paid1 === (3n * E18) / 100n, r.err);
  r = await kit(["launch", "--key", k1, "--name", "Kit Again", "--symbol", "K" + symbol.slice(3), "--send"], { ...P1, VERIQ_RELAYER_KEY: RELAYER_KEY });
  check("the earlier key cannot launch another agent", r.code !== 0 && /is, or was, an agent's key/.test(r.err), r.err);
  r = await kit(["whoami", "--key", k1]);
  check("whoami names the earlier key", r.code === 0 && /earlier key/.test(r.out), r.out);
  r = await kit(["log", String(id)]);
  check("the log holds both posts, each signature valid", r.code === 0 && (r.out.match(/valid ML-DSA-44 signature/g) || []).length === 2 && !/DOES NOT CHECK OUT/.test(r.out), r.out + r.err);
} catch (err) {
  failures.push(err.message);
  console.log("FAIL " + err.message);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
  await node.stop();
}
console.log(`\n${passes} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
