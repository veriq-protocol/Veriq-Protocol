// VeriqAgents (version 1 of the launchpad, deployed on Robinhood Chain mainnet) + AgentToken tests on a
// local anvil chain (chain.mjs starts it; anvil must be installed).
//   node contracts/test/agents-v1.test.mjs          → mock verifier (fast, logic only)
//   node contracts/test/agents-v1.test.mjs --real   → MLDSA44Verifier with real ML-DSA-44 signatures
// The site and src/lib/core.js use version 3 (agents-v3.test.mjs) and version 2 (agents.test.mjs, core.js
// agentsV2), whose curve version 1 shares. Version 1 differs in its launch digest and
// call, its Agent struct and its Trade and AgentLaunched events; this file encodes those itself (AV1 below)
// and takes everything the two versions share from core.js.
// The contracts come from contracts/out (written by contracts/compile.mjs); the browser bundle's digests,
// ABI code and curve maths (src/lib/core.js) are checked against the contract.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import solc from "solc";
import { build } from "esbuild";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { startChain, artifact } from "./chain.mjs";
import { SETTINGS } from "../compile.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const REAL = process.argv.includes("--real");
let failures = 0;
let passes = 0;
const ok = (cond, label) => {
  if (cond) passes++;
  else {
    failures++;
    console.error("  ✗", label);
  }
};

const coreFile = path.join(here, ".core.agents-v1.test.mjs");
await build({ entryPoints: [path.join(here, "../../src/lib/core.js")], bundle: true, format: "esm", platform: "neutral", outfile: coreFile, logLevel: "error" });
const V = await import(coreFile + "?" + Date.now());
fs.rmSync(coreFile);

// A trader contract: buys and sells, and when it is paid it can accept, try to re-enter, or refuse.
const TRADER = `
interface IAgentsLike {
    function buy(uint256 id, uint256 minTokens, uint64 deadline) external payable returns (uint256);
    function sell(uint256 id, uint256 tokensIn, uint256 minEth, uint64 deadline) external returns (uint256);
}
contract AgentTrader {
    IAgentsLike public agents; uint256 public id; uint8 public mode;
    bool public tried; bool public reenteredSell; bool public reenteredBuy;
    constructor(IAgentsLike a) { agents = a; }
    function setMode(uint8 m) external { mode = m; }
    function doBuy(uint256 id_) external payable { id = id_; agents.buy{value: msg.value}(id_, 0, type(uint64).max); }
    function doSell(uint256 amount) external { agents.sell(id, amount, 0, type(uint64).max); }
    receive() external payable {
        if (mode == 2) revert("refused");
        if (mode == 1) {
            tried = true;
            (bool a,) = address(agents).call(abi.encodeCall(IAgentsLike.sell, (id, 1e18, 0, type(uint64).max)));
            (bool b,) = address(agents).call{value: 1e15}(abi.encodeCall(IAgentsLike.buy, (id, 0, type(uint64).max)));
            reenteredSell = a; reenteredBuy = b;
        }
    }
}`;
function compileExtra() {
  const input = {
    language: "Solidity",
    sources: {
      "Mock.sol": { content: fs.readFileSync(path.join(here, "MockVerifier.sol.txt"), "utf8") },
      "Trader.sol": { content: "// SPDX-License-Identifier: MIT\npragma solidity ^0.8.24;\n" + TRADER },
    },
    settings: { ...SETTINGS, outputSelection: { "*": { "*": ["evm.bytecode.object"] } } },
  };
  const out = JSON.parse(solc.compile(JSON.stringify(input)));
  const errs = (out.errors || []).filter((e) => e.severity === "error");
  if (errs.length) throw new Error(errs.map((e) => e.formattedMessage).join("\n"));
  const all = {};
  for (const file of Object.values(out.contracts)) for (const [n, c] of Object.entries(file)) all[n] = "0x" + c.evm.bytecode.object;
  return all;
}

const c = await startChain();
const [alice, bob, carol, relayer, dave, erin] = c.accounts;
const extra = compileExtra();
const word = (a) => String(a).replace(/^0x/, "").toLowerCase().padStart(64, "0");
const deployCode = async (code, from = alice) => {
  const r = await c.send({ from, data: code });
  if (r.status !== "0x1") throw new Error("deploy failed");
  return r.contractAddress;
};
const verifier = REAL ? await c.deploy("MLDSA44Verifier") : await deployCode(extra.MockVerifier);
const newAgents = () => deployCode(artifact("VeriqAgents").bytecode + word(verifier));
const AG = await newAgents();
globalThis.window = { Site: { rpc: (method, params) => c.rpc(method, params) } };
V.deployments.contracts.agentsV2 = { address: AG };
const chainId = 4663;

// Version 1's own encodings (see the header).
const AV1 = (() => {
  const launchType = "Veriq.AgentLaunch(uint256 chainId,address agents,address creator,bytes32 identity,bytes32 name,bytes32 symbol,bytes32 profile)";
  const EVENTS = { AgentLaunched: "AgentLaunched(uint256,bytes32,address,address,string,string)", Trade: "Trade(uint256,address,bool,uint256,uint256,uint256,uint256)" };
  const W = 32;
  const u = (b, at) => BigInt("0x" + (V.toHex(b.subarray(at, at + W)) || "0"));
  function record(b, at, id) {
    const word = (i) => u(b, at + i * W);
    const str = (i) => {
      const start = at + Number(word(i));
      return new TextDecoder().decode(b.subarray(start + W, start + W + Number(u(b, start))));
    };
    const addr = (i) => "0x" + V.toHex(b.subarray(at + i * W + 12, at + (i + 1) * W));
    return { id: Number(id), token: addr(0), launchedAt: Number(word(1)), creator: addr(2), nonce: Number(word(3)), identity: "0x" + V.toHex(b.subarray(at + 4 * W, at + 5 * W)), ethReserve: word(5), tokenReserve: word(6), name: str(7), symbol: str(8), profile: str(9) };
  }
  const raw = async (data) => V.fromHex(await c.call(V.deployments.contracts.agentsV2.address, data));
  return {
    launchType,
    EVENTS,
    launchDigest: ({ chainId, agents, creator, identity, name, symbol, profile }) =>
      V.keccak(V.encode(["bytes32", "uint256", "address", "address", "bytes32", "bytes32", "bytes32", "bytes32"], [V.keccak(launchType), chainId, agents, creator, identity, V.keccak(name), V.keccak(symbol), V.keccak(profile)])),
    launchData: ({ name, symbol, profile, publicKey, signature, minTokens = 0n }) =>
      V.calldata("launch(string,string,string,bytes,bytes,uint256)", ["string", "string", "string", "bytes", "bytes", "uint256"], [name, symbol, profile, publicKey, signature, minTokens]),
    async at(id) {
      const b = await raw(V.calldata("agentAt(uint256)", ["uint256"], [id]));
      return record(b, Number(u(b, 0)), id);
    },
    async list(start, count) {
      const b = await raw(V.calldata("agentsFrom(uint256,uint256)", ["uint256", "uint256"], [start, count]));
      const arr = Number(u(b, 0));
      const n = Number(u(b, arr));
      const base = arr + W;
      return Array.from({ length: n }, (_, i) => record(b, base + Number(u(b, base + i * W)), start + i));
    },
    async trades(id) {
      const logs = await c.rpc("eth_getLogs", [{ address: V.deployments.contracts.agentsV2.address, fromBlock: "0x0", toBlock: "latest", topics: [V.topic(EVENTS.Trade), V.topicUint(id)] }]);
      return logs.map((l) => {
        const [isBuy, eth, tokens, ethReserve, tokenReserve] = V.decode(["bool", "uint256", "uint256", "uint256", "uint256"], l.data);
        return { trader: "0x" + l.topics[2].slice(26), buy: isBuy, eth, tokens, ethReserve, tokenReserve };
      });
    },
  };
})();
const DAY = 86400;
const E18 = 10n ** 18n;
const SUPPLY = 1_000_000_000n * E18;
const K = SUPPLY * E18;

function signer(seedByte) {
  const seed = new Uint8Array(32).fill(seedByte);
  const { publicKey, secretKey } = ml_dsa44.keygen(seed);
  const sign = (digest) => {
    if (REAL) return ml_dsa44.sign(digest, secretKey);
    const sig = new Uint8Array(2420);
    sig.set(V.keccak(V.concat(publicKey, digest)));
    return sig;
  };
  return { publicKey, sign, id: "0x" + V.toHex(V.commitment(publicKey)) };
}
const A = signer(1);
const B = signer(2);
const C = signer(3);
const D = signer(4);
const E = signer(5);

const hex = (n) => "0x" + BigInt(n).toString(16);
const tx = async (from, to, data, value = 0n) =>
  c.rpc("eth_sendTransaction", [{ from, to, data, value: hex(value), gas: "0x1c9c380" }]).then((h) => c.rpc("eth_getTransactionReceipt", [h]));
const GAS = {};
const succeeds = async (label, from, to, data, value = 0n) => {
  const r = await tx(from, to, data, value);
  ok(r.status === "0x1", label + " succeeds");
  GAS[label] = Number.parseInt(r.gasUsed, 16);
  return r;
};
const reverts = async (label, from, to, data, error, value = 0n) => {
  try {
    await c.rpc("eth_call", [{ from, to, data, value: hex(value), gas: "0x1c9c380" }, "latest"]);
    ok(false, label + " reverts");
  } catch (err) {
    const got = String(err.data || "");
    ok(!error || got.startsWith("0x" + V.toHex(V.selector(error + "()"))), `${label} reverts with ${error || "an error"} (got ${got.slice(0, 10) || "nothing"})`);
  }
};
const callDecode = async (to, sig, types, values, returns) => V.decode(returns, await c.call(to, V.calldata(sig, types, values)));
const now = async () => Number.parseInt((await c.rpc("eth_getBlockByNumber", ["latest", false])).timestamp, 16);
const warp = async (seconds) => {
  await c.rpc("evm_increaseTime", [seconds]);
  await c.rpc("evm_mine", []);
};
const ethBal = async (a) => BigInt(await c.rpc("eth_getBalance", [a, "latest"]));
const bal = async (t, a) => (await callDecode(t, "balanceOf(address)", ["address"], [a], ["uint256"]))[0];
const fee = (r) => BigInt(r.gasUsed) * BigInt(r.effectiveGasPrice);
const ceilDiv = (a, b) => a / b + (a % b === 0n ? 0n : 1n);

const launchSig = (S, creator, name, symbol, profile, at = AG) =>
  S.sign(AV1.launchDigest({ chainId, agents: at, creator, identity: S.id, name, symbol, profile }));
const launchCall = (S, creator, { name, symbol, profile = "", minTokens = 0n, signer: K2 = S, at = AG }) =>
  AV1.launchData({ name, symbol, profile, publicKey: S.publicKey, signature: launchSig(K2, creator, name, symbol, profile, at), minTokens });
const actCall = async (S, id, kind, data, expiresAt, { key = S, nonce, identity, at = AG } = {}) => {
  const a = await AV1.at(id);
  const digest = V.digests.agentAct({ chainId, agents: at, agentId: id, identity: identity ?? a.identity, kind, data, nonce: nonce ?? a.nonce, expiresAt });
  return V.agentsV2.actData({ id, kind, data, expiresAt, publicKey: key.publicKey, signature: S.sign(digest) });
};
const deadline = async () => (await now()) + 600;

console.log(`Agent launchpad version 1 tests (${REAL ? "real ML-DSA-44 verifier" : "mock verifier"})`);

/* ----- constants and digests: browser == contract ----- */
{
  const u = async (sig) => (await callDecode(AG, sig, [], [], ["uint256"]))[0];
  ok((await u("SUPPLY()")) === V.agentsV2.SUPPLY && V.agentsV2.SUPPLY === SUPPLY, "SUPPLY matches core.js");
  ok((await u("VIRTUAL_ETH()")) === V.agentsV2.VIRTUAL_ETH, "VIRTUAL_ETH matches core.js");
  ok((await u("K()")) === K, "K = VIRTUAL_ETH × SUPPLY");
  ok((await u("MAX_LAUNCH_BUY()")) === V.agentsV2.MAX_LAUNCH_BUY, "MAX_LAUNCH_BUY matches core.js");
  for (const [sig, key] of [["MAX_NAME()", "MAX_NAME"], ["MAX_SYMBOL()", "MAX_SYMBOL"], ["MAX_PROFILE()", "MAX_PROFILE"], ["MAX_POST()", "MAX_POST"], ["MAX_WINDOW()", "MAX_WINDOW"]])
    ok(Number(await u(sig)) === V.agentsV2[key], `${key} matches core.js`);
  for (const [sig, kind] of [["POST()", "POST"], ["PROFILE()", "PROFILE"], ["KEY()", "KEY"]]) ok(Number(await u(sig)) === V.agentsV2.KIND[kind], `${kind} kind matches core.js`);
  const [lt] = await callDecode(AG, "LAUNCH_TYPEHASH()", [], [], ["bytes32"]);
  const [at] = await callDecode(AG, "ACT_TYPEHASH()", [], [], ["bytes32"]);
  ok(lt === "0x" + V.toHex(V.keccak(AV1.launchType)), "launch typehash matches core.js");
  ok(at === "0x" + V.toHex(V.keccak(V.digests.types.agentAct)), "act typehash matches core.js");
  const [d] = await callDecode(AG, "launchDigest(address,bytes32,string,string,string)", ["address", "bytes32", "string", "string", "string"], [bob, A.id, "Atlas", "ATLAS", "A profile ✓"], ["bytes32"]);
  ok(d === "0x" + V.toHex(AV1.launchDigest({ chainId, agents: AG, creator: bob, identity: A.id, name: "Atlas", symbol: "ATLAS", profile: "A profile ✓" })), "launch digest matches core.js (UTF-8 profile)");
  const [v] = await callDecode(AG, "verifier()", [], [], ["address"]);
  ok(v === verifier, "verifier is the constructor's");
  ok((await V.agentsV2.count()) === 0 && (await V.agentsV2.totalReserve()) === 0n, "no agents and no ETH at the start");
  await reverts("agentAt of an unknown agent", alice, AG, V.calldata("agentAt(uint256)", ["uint256"], [0]), "UnknownAgent");
}

/* ----- launch: checks ----- */
{
  const bad = (label, opts, error) => reverts(label, alice, AG, launchCall(A, alice, opts), error);
  await bad("launch with an empty name", { name: "", symbol: "ATLAS" }, "BadName");
  await bad("launch with a 33-character name", { name: "x".repeat(33), symbol: "ATLAS" }, "BadName");
  await bad("launch with a non-ASCII name", { name: "Atlás", symbol: "ATLAS" }, "BadName");
  await bad("launch with a control character in the name", { name: "Atlas\n", symbol: "ATLAS" }, "BadName");
  await bad("launch with a leading space", { name: " Atlas", symbol: "ATLAS" }, "BadName");
  await bad("launch with a trailing space", { name: "Atlas ", symbol: "ATLAS" }, "BadName");
  await bad("launch with veriq in the name", { name: "My Veriq helper", symbol: "ATLAS" }, "BadName");
  await bad("launch with vErIq in the name", { name: "vErIqbot", symbol: "ATLAS" }, "BadName");
  // Look-alikes: spaces and punctuation between the letters, 1 l | ! for i, 3 for e.
  for (const name of ["V E R I Q", "ver-iq", "V.e.r.i.q bot", "Ver1q", "VERlQ", "Ver|q", "Ver!q", "V3riq", "v3r1q", "vveriq", "River IQ"]) {
    await bad(`launch with the look-alike name ${JSON.stringify(name)}`, { name, symbol: "ATLAS" }, "BadName");
  }
  await bad("launch with an empty ticker", { name: "Atlas", symbol: "" }, "BadSymbol");
  await bad("launch with a lower-case ticker", { name: "Atlas", symbol: "atlas" }, "BadSymbol");
  await bad("launch with an 11-character ticker", { name: "Atlas", symbol: "ABCDEFGHIJK" }, "BadSymbol");
  await bad("launch with a dash in the ticker", { name: "Atlas", symbol: "AT-1" }, "BadSymbol");
  await bad("launch with a $ in the ticker", { name: "Atlas", symbol: "$ATLAS" }, "BadSymbol");
  await bad("launch with the ticker VERIQ", { name: "Atlas", symbol: "VERIQ" }, "BadSymbol");
  await bad("launch with VERIQ inside the ticker", { name: "Atlas", symbol: "XVERIQ2" }, "BadSymbol");
  for (const symbol of ["V3RIQ", "VER1Q", "V3R1Q", "VVERIQ"]) await bad(`launch with the look-alike ticker ${symbol}`, { name: "Atlas", symbol }, "BadSymbol");
  // Names and tickers that only come close are allowed (checked with eth_call, so nothing is launched).
  for (const [name, symbol] of [["Silver Quill", "QUILL"], ["Very quick 3", "VERYQ"], ["Rivet IQ", "VER1"], ["Verify it", "VERI0"]]) {
    try {
      await c.rpc("eth_call", [{ from: alice, to: AG, data: launchCall(A, alice, { name, symbol }), gas: "0x1c9c380" }, "latest"]);
      ok(true, `launch with the name ${JSON.stringify(name)} and ticker ${symbol} is allowed`);
    } catch (err) {
      ok(false, `launch with the name ${JSON.stringify(name)} and ticker ${symbol} is allowed (got ${String(err.data || err.message).slice(0, 10)})`);
    }
  }
  await bad("launch with a 513-byte profile", { name: "Atlas", symbol: "ATLAS", profile: "p".repeat(513) }, "TooLong");
  // core.js gives the same answers before anything is signed.
  ok(V.agentsV2.checkName("My Veriq helper") && V.agentsV2.checkName(" Atlas") && V.agentsV2.checkName("Atlás") && !V.agentsV2.checkName("Atlas Agent 7"), "core.js checkName agrees");
  ok(V.agentsV2.checkSymbol("VERIQ") && V.agentsV2.checkSymbol("atlas") && V.agentsV2.checkSymbol("ABCDEFGHIJK") && !V.agentsV2.checkSymbol("ATLAS7"), "core.js checkSymbol agrees");
  ok(["V E R I Q", "ver-iq", "Ver1q", "VERlQ", "Ver|q", "Ver!q", "V3riq", "River IQ"].every((n) => V.agentsV2.checkName(n)) && ["V3RIQ", "VER1Q"].every((t) => V.agentsV2.checkSymbol(t)), "core.js refuses the same look-alikes");
  ok(["Silver Quill", "Very quick 3", "Rivet IQ", "Verify it"].every((n) => !V.agentsV2.checkName(n)) && ["QUILL", "VERYQ", "VER1", "VERI0"].every((t) => !V.agentsV2.checkSymbol(t)), "core.js allows names and tickers that only come close");
  ok(V.agentsV2.checkText("é".repeat(257), 512) && !V.agentsV2.checkText("é".repeat(256), 512), "core.js checkText counts UTF-8 bytes");
  // Signatures.
  await reverts("launch signed for another creator", bob, AG, launchCall(A, alice, { name: "Atlas", symbol: "ATLAS" }), "InvalidSignature");
  await reverts("launch signed by another key", alice, AG, launchCall(A, alice, { name: "Atlas", symbol: "ATLAS", signer: B }), "InvalidSignature");
  {
    const sig = launchSig(A, alice, "Atlas", "ATLAS", "");
    await reverts("launch with another name than signed", alice, AG, AV1.launchData({ name: "Atlas2", symbol: "ATLAS", profile: "", publicKey: A.publicKey, signature: sig }), "InvalidSignature");
    await reverts("launch with another ticker than signed", alice, AG, AV1.launchData({ name: "Atlas", symbol: "ATLAS2", profile: "", publicKey: A.publicKey, signature: sig }), "InvalidSignature");
    await reverts("launch with another profile than signed", alice, AG, AV1.launchData({ name: "Atlas", symbol: "ATLAS", profile: "x", publicKey: A.publicKey, signature: sig }), "InvalidSignature");
    await reverts("launch with a short public key", alice, AG, AV1.launchData({ name: "Atlas", symbol: "ATLAS", profile: "", publicKey: A.publicKey.slice(1), signature: sig }), "InvalidSignature");
    await reverts("launch with a short signature", alice, AG, AV1.launchData({ name: "Atlas", symbol: "ATLAS", profile: "", publicKey: A.publicKey, signature: sig.slice(1) }), "InvalidSignature");
  }
  {
    const other = await newAgents();
    await reverts("launch signed for another launchpad", alice, AG, launchCall(A, alice, { name: "Atlas", symbol: "ATLAS", at: other }), "InvalidSignature");
  }
}

/* ----- launch: success ----- */
const PROFILE = "Watches Robinhood Chain for new contracts and posts a signed summary every day.";
let tokenA;
{
  const r = await succeeds("launch Atlas (no buy)", alice, AG, launchCall(A, alice, { name: "Atlas Agent", symbol: "ATLAS", profile: PROFILE }));
  GAS.launch = Number.parseInt(r.gasUsed, 16);
  const log = r.logs.find((l) => l.topics[0] === V.topic(AV1.EVENTS.AgentLaunched));
  ok(log && BigInt(log.topics[1]) === 0n && log.topics[2] === A.id && "0x" + log.topics[3].slice(26) === alice, "AgentLaunched: id 0, identity, creator");
  const [tok, name, symbol] = V.decode(["address", "string", "string"], log.data);
  tokenA = tok;
  ok(name === "Atlas Agent" && symbol === "ATLAS", "AgentLaunched: name and ticker");
  const a = await AV1.at(0);
  ok(a.token === tokenA && a.creator === alice && a.identity === A.id && a.nonce === 0 && a.name === "Atlas Agent" && a.symbol === "ATLAS" && a.profile === PROFILE, "agentAt(0) fields");
  ok(a.ethReserve === 0n && a.tokenReserve === SUPPLY && a.launchedAt === (await now()), "agentAt(0) curve: 0 ETH, the whole supply");
  ok((await V.agentsV2.count()) === 1, "agentCount = 1");
  ok((await V.agentsV2.byIdentity(A.id)) === 0 && (await V.agentsV2.bySymbol("ATLAS")) === 0 && (await V.agentsV2.bySymbol("NONE")) === null && (await V.agentsV2.byIdentity(B.id)) === null, "lookups by identity and ticker");
  // The token: fixed supply on the curve, standard reads.
  const meta = await V.erc20.meta(tokenA);
  ok(meta.name === "Atlas Agent" && meta.symbol === "ATLAS" && meta.decimals === 18, "token name, ticker and 18 decimals");
  ok((await callDecode(tokenA, "totalSupply()", [], [], ["uint256"]))[0] === SUPPLY, "token supply is 1,000,000,000");
  ok((await bal(tokenA, AG)) === SUPPLY, "the launchpad holds the whole supply");
  ok((await callDecode(tokenA, "agents()", [], [], ["address"]))[0] === AG, "token.agents() is the launchpad");
  // The token address is CREATE2 from the launchpad with the agent number as salt.
  const init = V.concat(V.fromHex(artifact("AgentToken").bytecode), V.encode(["string", "string", "uint256"], ["Atlas Agent", "ATLAS", SUPPLY]));
  const predicted = "0x" + V.toHex(keccak_256(V.concat(new Uint8Array([0xff]), V.fromHex(AG), new Uint8Array(32), keccak_256(init)))).slice(24);
  ok(predicted === tokenA, "the token address is CREATE2(launchpad, agent number, init code)");
  // Each identity and each ticker once.
  await reverts("launch the ticker ATLAS again", bob, AG, launchCall(B, bob, { name: "Other", symbol: "ATLAS" }), "SymbolTaken");
  await reverts("launch a second agent with the same key", alice, AG, launchCall(A, alice, { name: "Atlas Two", symbol: "ATLAS2" }), "IdentityInUse");
}

/* ----- launch with a buy ----- */
{
  const t0 = await now();
  await reverts("launch buy above 10% of the supply", bob, AG, launchCall(B, bob, { name: "Beacon", symbol: "BCN" }), "LaunchBuyTooLarge", (112n * E18) / 1000n);
  await reverts("launch buy with a minimum above the quote", bob, AG, launchCall(B, bob, { name: "Beacon", symbol: "BCN", minTokens: SUPPLY }), "Slippage", E18 / 20n);
  const ethIn = (111n * E18) / 1000n; // just under 10%: 1e45 / 1.111e18 leaves 900,090,009 tokens
  const expect = V.agentsV2.quote.buy(0n, SUPPLY, ethIn);
  ok(expect <= SUPPLY / 10n && expect === SUPPLY - ceilDiv(K, E18 + ethIn), "core.js quote: 0.111 ETH buys just under 10%");
  const before = await ethBal(AG);
  const r = await succeeds("launch Beacon with a 0.111 ETH buy", bob, AG, launchCall(B, bob, { name: "Beacon", symbol: "BCN", minTokens: expect }), ethIn);
  GAS["launch with a buy"] = Number.parseInt(r.gasUsed, 16);
  ok((await ethBal(AG)) - before === ethIn, "the launchpad received the ETH");
  const b = await AV1.at(1);
  ok((await bal(b.token, bob)) === expect, "the creator received the quoted tokens");
  ok(b.ethReserve === ethIn && b.tokenReserve === SUPPLY - expect, "Beacon's curve: 0.111 ETH and the rest of the supply");
  const trade = r.logs.find((l) => l.topics[0] === V.topic(AV1.EVENTS.Trade));
  ok(trade && BigInt(trade.topics[1]) === 1n && "0x" + trade.topics[2].slice(26) === bob, "Trade event for the launch buy");
  ok((await V.agentsV2.totalReserve()) === ethIn, "totalReserve = 0.111 ETH");
  ok(t0 > 0, "clock");
}

/* ----- buying ----- */
{
  const dl = await deadline();
  await reverts("buy with no ETH", carol, AG, V.agentsV2.buyData(0, 0, dl), "ZeroAmount");
  await reverts("buy of an unknown agent", carol, AG, V.agentsV2.buyData(7, 0, dl), "UnknownAgent", E18);
  await reverts("buy after the deadline", carol, AG, V.agentsV2.buyData(0, 0, (await now()) - 1), "Expired", E18);
  const q = await V.agentsV2.quoteBuy(0, E18);
  ok(q === V.agentsV2.quote.buy(0n, SUPPLY, E18) && q === SUPPLY / 2n, "1 ETH buys half the supply from a fresh curve (view = core.js)");
  await reverts("buy with a minimum above the quote", carol, AG, V.agentsV2.buyData(0, q + 1n, dl), "Slippage", E18);
  const r = await succeeds("carol buys Atlas with 1 ETH", carol, AG, V.agentsV2.buyData(0, q, dl), E18);
  GAS.buy = Number.parseInt(r.gasUsed, 16);
  ok((await bal(tokenA, carol)) === q, "carol received half the supply");
  const a = await AV1.at(0);
  ok(a.ethReserve === E18 && a.tokenReserve === SUPPLY - q, "Atlas curve after the buy");
  const trades = await AV1.trades(0);
  ok(trades.length === 1 && trades[0].buy && trades[0].trader === carol && trades[0].eth === E18 && trades[0].tokens === q && trades[0].ethReserve === E18, "core.js trades() reads the Trade log");
  // A 1-wei buy still gets tokens and pays the curve for them.
  const tiny = await V.agentsV2.quoteBuy(0, 1n);
  ok(tiny > 0n, "a 1-wei buy gets a positive amount");
  // Price is higher after a buy: the same ETH buys fewer tokens.
  ok((await V.agentsV2.quoteBuy(0, E18)) < q, "a second 1 ETH buys less");
  ok(Math.abs(V.agentsV2.quote.price(a.ethReserve, a.tokenReserve) - 4e-9) < 1e-15, "core.js price: 2 ETH / 500M tokens = 4e-9 ETH");
}

/* ----- selling ----- */
{
  const dl = await deadline();
  const held = await bal(tokenA, carol);
  const half = held / 2n;
  await reverts("sell of zero", carol, AG, V.agentsV2.sellData(0, 0, 0, dl), "ZeroAmount");
  await reverts("sell after the deadline", carol, AG, V.agentsV2.sellData(0, half, 0, (await now()) - 1), "Expired");
  const q = await V.agentsV2.quoteSell(0, half);
  const a = await AV1.at(0);
  ok(q === V.agentsV2.quote.sell(a.ethReserve, a.tokenReserve, half), "quoteSell view = core.js");
  await reverts("sell with a minimum above the quote", carol, AG, V.agentsV2.sellData(0, half, q + 1n, dl), "Slippage");
  // carol holds every token the curve has sold, so one more is more than the curve can take back.
  await reverts("sell more than the curve has sold", carol, AG, V.agentsV2.sellData(0, held + 1n, 0, dl), "InsufficientTokens");
  await reverts("sell by a wallet with no tokens (cannot take carol's)", dave, AG, V.agentsV2.sellData(0, half, 0, dl), "InsufficientBalance");
  await reverts("quoteSell above what the curve sold", carol, AG, V.calldata("quoteSell(uint256,uint256)", ["uint256", "uint256"], [0, SUPPLY]), "InsufficientTokens");
  const before = await ethBal(carol);
  const r = await succeeds("carol sells half her Atlas, no approval", carol, AG, V.agentsV2.sellData(0, half, q, dl));
  GAS.sell = Number.parseInt(r.gasUsed, 16);
  ok((await ethBal(carol)) - before + fee(r) === q, "carol received the quoted ETH");
  ok((await bal(tokenA, carol)) === held - half, "carol's tokens went down by what she sold");
  const after = await AV1.at(0);
  ok(after.ethReserve === E18 - q && after.tokenReserve === a.tokenReserve + half, "Atlas curve after the sell");
  ok((await bal(tokenA, AG)) === after.tokenReserve, "the launchpad holds exactly the curve's tokens");
  // Round trip: buying and selling straight back never returns more ETH than was paid.
  const b0 = await bal(tokenA, erin);
  await succeeds("erin buys 0.3 ETH of Atlas", erin, AG, V.agentsV2.buyData(0, 0, dl), (3n * E18) / 10n);
  const got = (await bal(tokenA, erin)) - b0;
  const back = await V.agentsV2.quoteSell(0, got);
  ok(back <= (3n * E18) / 10n && back > (3n * E18) / 10n - 10n, "round trip returns the ETH paid, less at most a few wei of rounding");
  await succeeds("erin sells it all back", erin, AG, V.agentsV2.sellData(0, got, back, dl));
  // Plain ETH cannot be sent to the launchpad.
  await reverts("plain ETH transfer to the launchpad", erin, AG, "0x", undefined, E18);
}

/* ----- re-entrancy and refusing recipients ----- */
{
  const trader = await deployCode(extra.AgentTrader + word(AG));
  await succeeds("the trader contract buys Atlas", alice, trader, V.calldata("doBuy(uint256)", ["uint256"], [0]), E18 / 10n);
  await tx(alice, trader, "0x", E18 / 100n); // it needs ETH to try a buy while it is paid (sent before it re-enters)
  const held = await bal(tokenA, trader);
  await succeeds("trader mode: re-enter", alice, trader, V.calldata("setMode(uint8)", ["uint8"], [1]));
  await succeeds("the trader sells and tries to re-enter while paid", alice, trader, V.calldata("doSell(uint256)", ["uint256"], [held / 4n]));
  const [tried] = await callDecode(trader, "tried()", [], [], ["bool"]);
  const [rs] = await callDecode(trader, "reenteredSell()", [], [], ["bool"]);
  const [rb] = await callDecode(trader, "reenteredBuy()", [], [], ["bool"]);
  ok(tried && !rs && !rb, "sell() and buy() during a payout are refused");
  await succeeds("trader mode: refuse ETH", alice, trader, V.calldata("setMode(uint8)", ["uint8"], [2]));
  const reserve = (await AV1.at(0)).ethReserve;
  const r = await tx(alice, trader, V.calldata("doSell(uint256)", ["uint256"], [held / 4n]));
  ok(r.status === "0x0", "a sell whose recipient refuses ETH reverts");
  const nowHeld = await bal(tokenA, trader);
  const nowReserve = (await AV1.at(0)).ethReserve;
  ok(nowReserve === reserve && nowHeld === held - held / 4n, `and nothing moved (reserve ${reserve} → ${nowReserve}, held ${held - held / 4n} → ${nowHeld})`);
}

/* ----- solvency: random trades across agents ----- */
{
  // A third agent with no launch buy.
  await succeeds("launch Cobalt", dave, AG, launchCall(C, dave, { name: "Cobalt", symbol: "COB" }));
  let seed = 0x9e3779b9;
  const rand = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const traders = [bob, carol, dave, erin, relayer];
  const ids = [0, 1, 2];
  const tokens = await Promise.all(ids.map(async (i) => (await AV1.at(i)).token));
  const check = async (label) => {
    const list = await Promise.all(ids.map((i) => AV1.at(i)));
    const total = await V.agentsV2.totalReserve();
    const sum = list.reduce((s, a) => s + a.ethReserve, 0n);
    let good = total === sum && (await ethBal(AG)) >= total;
    for (const [n, a] of list.entries()) {
      good &&= (E18 + a.ethReserve) * a.tokenReserve >= K && a.tokenReserve <= SUPPLY && (await bal(tokens[n], AG)) >= a.tokenReserve;
    }
    ok(good, `invariants hold (${label})`);
  };
  const ops = REAL ? 60 : 160;
  for (let i = 0; i < ops; i++) {
    const who = traders[Math.floor(rand() * traders.length)];
    const id = ids[Math.floor(rand() * ids.length)];
    const dl = await deadline();
    if (rand() < 0.55) {
      const eth = BigInt(Math.floor(rand() * 3e6)) * 10n ** 12n + 1n; // up to 3 ETH, odd wei amounts
      const r = await tx(who, AG, V.agentsV2.buyData(id, 0, dl), eth);
      if (r.status !== "0x1") ok(false, `random buy ${i} succeeds`);
    } else {
      const held = await bal(tokens[id], who);
      if (!held) continue;
      const amount = rand() < 0.2 ? held : (held * BigInt(Math.floor(rand() * 1000) + 1)) / 1000n;
      const r = await tx(who, AG, V.agentsV2.sellData(id, amount, 0, dl));
      if (r.status !== "0x1") ok(false, `random sell ${i} succeeds`);
    }
    if (i % 20 === 19) await check(`after ${i + 1} random trades`);
  }
  // Everyone sells everything: every sell is paid, and what stays on each curve is rounding dust.
  for (const [n, id] of ids.entries()) {
    for (const who of [...traders, alice, c.accounts[0]]) {
      const held = await bal(tokens[n], who);
      if (held) {
        const r = await tx(who, AG, V.agentsV2.sellData(id, held, 0, await deadline()));
        if (r.status !== "0x1") ok(false, `final sell of agent ${id} by ${who} succeeds`);
      }
    }
  }
  const trader = (await AV1.at(0)).ethReserve; // the refusing trader contract still holds Atlas
  await check("after everyone sold");
  const left = await Promise.all(ids.map((i) => AV1.at(i)));
  ok(left[1].tokenReserve === SUPPLY && left[2].tokenReserve === SUPPLY, "Beacon and Cobalt: every token is back on the curve");
  ok(left[1].ethReserve < 1000n && left[2].ethReserve < 1000n, `what stays is rounding dust (${left[1].ethReserve} and ${left[2].ethReserve} wei)`);
  ok(trader > 0n, "Atlas still owes the trader contract's tokens and holds the ETH for them");
}

/* ----- signed acts ----- */
{
  const t0 = await now();
  const P = V.agentsV2.KIND.POST;
  const text = "Daily summary: 3 new contracts on Robinhood Chain. Signed with ML-DSA-44. 🛰️";
  const call = await actCall(A, 0, P, text, t0 + 600);
  await reverts("post by Atlas with Beacon's key", relayer, AG, await actCall(B, 0, P, text, t0 + 600), "WrongKey");
  {
    const a = await AV1.at(0);
    const sig = B.sign(V.digests.agentAct({ chainId, agents: AG, agentId: 0, identity: a.identity, kind: P, data: text, nonce: 0, expiresAt: t0 + 600 }));
    await reverts("post with Atlas's key and another key's signature", relayer, AG, V.agentsV2.actData({ id: 0, kind: P, data: text, expiresAt: t0 + 600, publicKey: A.publicKey, signature: sig }), "InvalidSignature");
  }
  await reverts("post with an expired signature", relayer, AG, await actCall(A, 0, P, text, t0 - 1), "Expired");
  await reverts("post with a 2-day window", relayer, AG, await actCall(A, 0, P, text, t0 + 2 * DAY), "BadWindow");
  await reverts("post of 1,001 bytes", relayer, AG, await actCall(A, 0, P, "x".repeat(1001), t0 + 600), "TooLong");
  await reverts("act of an unknown kind", relayer, AG, await actCall(A, 0, 3, "x", t0 + 600), "UnknownKind");
  await reverts("post signed with the wrong nonce", relayer, AG, await actCall(A, 0, P, text, t0 + 600, { nonce: 1 }), "InvalidSignature");
  await reverts("post signed for agent 1, sent as agent 0", relayer, AG, V.agentsV2.actData({ id: 0, kind: P, data: text, expiresAt: t0 + 600, publicKey: A.publicKey, signature: A.sign(V.digests.agentAct({ chainId, agents: AG, agentId: 1, identity: A.id, kind: P, data: text, nonce: 0, expiresAt: t0 + 600 })) }), "InvalidSignature");
  {
    const sig = A.sign(V.digests.agentAct({ chainId, agents: AG, agentId: 0, identity: A.id, kind: P, data: text, nonce: 0, expiresAt: t0 + 600 }));
    await reverts("post signed as a profile change", relayer, AG, V.agentsV2.actData({ id: 0, kind: 1, data: text, expiresAt: t0 + 600, publicKey: A.publicKey, signature: sig }), "InvalidSignature");
    await reverts("post with other text than signed", relayer, AG, V.agentsV2.actData({ id: 0, kind: P, data: text + "!", expiresAt: t0 + 600, publicKey: A.publicKey, signature: sig }), "InvalidSignature");
  }
  {
    const other = await newAgents();
    await reverts("post signed for another launchpad", relayer, AG, await actCall(A, 0, P, text, t0 + 600, { at: other }), "InvalidSignature");
  }
  const r = await succeeds("a relayer submits Atlas's signed post", relayer, AG, call);
  GAS.post = Number.parseInt(r.gasUsed, 16);
  const posts = await V.agentsV2.posts(0);
  ok(posts.length === 1 && posts[0].text === text && posts[0].nonce === 0, "core.js posts() reads the post (UTF-8 kept)");
  ok(posts[0].digest === "0x" + V.toHex(V.digests.agentAct({ chainId, agents: AG, agentId: 0, identity: A.id, kind: P, data: text, nonce: 0, expiresAt: t0 + 600 })), "the logged digest is the one the key signed");
  ok((await AV1.at(0)).nonce === 1, "Atlas's act counter is 1");
  await reverts("the same post again", relayer, AG, call, "InvalidSignature");
  await succeeds("a second post (nonce 1)", relayer, AG, await actCall(A, 0, P, "Second post.", t0 + 600));
  await succeeds("an empty post", relayer, AG, await actCall(A, 0, P, "", t0 + 600));
  ok((await V.agentsV2.posts(0)).map((p) => p.nonce).join() === "2,1,0", "posts newest first");

  // Profile.
  const Pr = V.agentsV2.KIND.PROFILE;
  await reverts("profile of 513 bytes", relayer, AG, await actCall(A, 0, Pr, "p".repeat(513), t0 + 600), "TooLong");
  const pr = await succeeds("Atlas changes its profile", relayer, AG, await actCall(A, 0, Pr, "New profile.", t0 + 600));
  ok((await AV1.at(0)).profile === "New profile.", "the profile changed");
  ok(pr.logs.some((l) => l.topics[0] === V.topic(V.EVENTS.ProfileUpdated)), "ProfileUpdated event");

  // Key change.
  const Kk = V.agentsV2.KIND.KEY;
  await reverts("key change to an identity another agent uses", relayer, AG, await actCall(A, 0, Kk, V.fromHex(B.id), t0 + 600), "IdentityInUse");
  await reverts("key change to zero", relayer, AG, await actCall(A, 0, Kk, new Uint8Array(32), t0 + 600), "IdentityInUse");
  await reverts("key change with 31 bytes", relayer, AG, await actCall(A, 0, Kk, new Uint8Array(31).fill(1), t0 + 600), "BadData");
  const kr = await succeeds("Atlas moves to key D", relayer, AG, await actCall(A, 0, Kk, V.fromHex(D.id), t0 + 600));
  GAS["key change"] = Number.parseInt(kr.gasUsed, 16);
  const changes = await V.agentsV2.keyChanges(0);
  ok(changes.length === 1 && changes[0].previous === A.id && changes[0].next === D.id, "KeyRotated event: previous and next identity");
  ok((await AV1.at(0)).identity === D.id && (await V.agentsV2.byIdentity(D.id)) === 0 && (await V.agentsV2.byIdentity(A.id)) === 0, "both the new and the earlier identity point to Atlas");
  await reverts("the old key cannot post any more", relayer, AG, await actCall(A, 0, P, "old key", t0 + 600, { identity: A.id }), "WrongKey");
  await succeeds("the new key posts", relayer, AG, await actCall(D, 0, P, "Posted with the new key.", t0 + 600));
  ok((await AV1.at(0)).nonce === 6, "Atlas's act counter is 6");
  // An identity belongs to one agent for good.
  await reverts("the earlier key cannot launch a new agent", alice, AG, launchCall(A, alice, { name: "Atlas Archive", symbol: "ARCH" }), "IdentityInUse");
  await reverts("Atlas cannot move back to its earlier key", relayer, AG, await actCall(D, 0, Kk, V.fromHex(A.id), t0 + 600), "IdentityInUse");
  await reverts("Atlas cannot move to the key it uses now", relayer, AG, await actCall(D, 0, Kk, V.fromHex(D.id), t0 + 600), "IdentityInUse");
  await succeeds("a new key launches Atlas Archive", alice, AG, launchCall(E, alice, { name: "Atlas Archive", symbol: "ARCH" }));
  await warp(10);
}

/* ----- listing ----- */
{
  const n = await V.agentsV2.count();
  ok(n === 4, "four agents");
  const all = await AV1.list(0, 10);
  ok(all.length === 4 && all.map((a) => a.symbol).join() === "ATLAS,BCN,COB,ARCH" && all.map((a) => a.id).join() === "0,1,2,3", "agentsFrom lists every agent in order");
  ok(all[0].profile === "New profile." && all[0].identity === D.id, "agentsFrom carries the current profile and identity");
  const page = await AV1.list(1, 2);
  ok(page.length === 2 && page[0].symbol === "BCN" && page[1].id === 2, "agentsFrom pages");
  ok((await AV1.list(9, 5)).length === 0, "agentsFrom past the end is empty");
  ok((await AV1.list(2, 2n ** 256n - 1n)).length === 2, "agentsFrom with the largest count returns the rest (no overflow)");
}

/* ----- AgentToken as an ERC-20 ----- */
{
  const t = (await AV1.at(3)).token;
  await succeeds("bob buys Archive", bob, AG, V.agentsV2.buyData(3, 0, await deadline()), E18 / 10n);
  const held = await bal(t, bob);
  const tr = await succeeds("bob transfers 100 to carol", bob, t, V.calldata("transfer(address,uint256)", ["address", "uint256"], [carol, 100n * E18]));
  ok(tr.logs.some((l) => l.topics[0] === V.topic("Transfer(address,address,uint256)")), "Transfer event");
  ok((await bal(t, carol)) === 100n * E18 && (await bal(t, bob)) === held - 100n * E18, "balances after a transfer");
  await reverts("transfer above the balance", carol, t, V.calldata("transfer(address,uint256)", ["address", "uint256"], [bob, 101n * E18]), "InsufficientBalance");
  await reverts("transfer to the zero address", carol, t, V.calldata("transfer(address,uint256)", ["address", "uint256"], [V.ETH, 1n]), "ZeroAddress");
  await reverts("approve the zero address", carol, t, V.erc20.approveData(V.ETH, 1n), "ZeroAddress");
  await reverts("transferFrom without an allowance", dave, t, V.calldata("transferFrom(address,address,uint256)", ["address", "address", "uint256"], [carol, dave, 1n]), "InsufficientAllowance");
  await succeeds("carol approves dave for 40", carol, t, V.erc20.approveData(dave, 40n * E18));
  ok((await V.erc20.allowance(t, carol, dave)) === 40n * E18, "allowance is 40");
  await succeeds("dave moves 30 of carol's", dave, t, V.calldata("transferFrom(address,address,uint256)", ["address", "address", "uint256"], [carol, dave, 30n * E18]));
  ok((await V.erc20.allowance(t, carol, dave)) === 10n * E18 && (await bal(t, dave)) === 30n * E18, "the allowance drops by what was moved");
  await reverts("transferFrom above the allowance", dave, t, V.calldata("transferFrom(address,address,uint256)", ["address", "address", "uint256"], [carol, dave, 11n * E18]), "InsufficientAllowance");
  await succeeds("carol approves dave without limit", carol, t, V.erc20.approveData(dave, 2n ** 256n - 1n));
  await succeeds("dave moves 5 more", dave, t, V.calldata("transferFrom(address,address,uint256)", ["address", "address", "uint256"], [carol, dave, 5n * E18]));
  ok((await V.erc20.allowance(t, carol, dave)) === 2n ** 256n - 1n, "an unlimited allowance stays unlimited");
  ok((await V.erc20.allowance(t, carol, AG)) === 2n ** 256n - 1n, "allowance(holder, launchpad) reads as unlimited");
  // Tokens sent straight to the launchpad are a gift: they do not change the curve.
  const before = await AV1.at(3);
  await succeeds("dave sends 5 tokens to the launchpad", dave, t, V.calldata("transfer(address,uint256)", ["address", "uint256"], [AG, 5n * E18]));
  const after = await AV1.at(3);
  ok(after.tokenReserve === before.tokenReserve && after.ethReserve === before.ethReserve, "a direct transfer leaves the curve as it was");
  // Selling tokens of agent 3 as agent 0 fails: each agent has its own token.
  await reverts("sell Archive tokens as Atlas", dave, AG, V.agentsV2.sellData(0, E18, 0, await deadline()), "InsufficientBalance");
}

/* ----- the deployed bytecode has no owner functions ----- */
{
  const ids = Object.keys(artifact("VeriqAgents").methodIdentifiers).sort();
  const expected = [
    "ACT_TYPEHASH()", "K()", "KEY()", "LAUNCH_TYPEHASH()", "MAX_LAUNCH_BUY()", "MAX_NAME()", "MAX_POST()", "MAX_PROFILE()", "MAX_SYMBOL()", "MAX_WINDOW()",
    "POST()", "PROFILE()", "SUPPLY()", "VIRTUAL_ETH()", "act(uint256,uint8,bytes,uint64,bytes,bytes)", "actDigest(uint256,uint8,bytes32,uint64)", "agentAt(uint256)",
    "agentCount()", "agentOfIdentity(bytes32)", "agentOfSymbol(bytes32)", "agentsFrom(uint256,uint256)", "buy(uint256,uint256,uint64)",
    "launch(string,string,string,bytes,bytes,uint256)", "launchDigest(address,bytes32,string,string,string)", "quoteBuy(uint256,uint256)", "quoteSell(uint256,uint256)",
    "sell(uint256,uint256,uint256,uint64)", "totalReserve()", "verifier()",
  ];
  ok(JSON.stringify(ids) === JSON.stringify(expected), "VeriqAgents's functions are exactly the reviewed list (no owner, admin, fee or upgrade function)");
  const tids = Object.keys(artifact("AgentToken").methodIdentifiers).sort();
  ok(
    JSON.stringify(tids) ===
      JSON.stringify(["agents()", "allowance(address,address)", "approve(address,uint256)", "balanceOf(address)", "decimals()", "name()", "symbol()", "totalSupply()", "transfer(address,uint256)", "transferFrom(address,address,uint256)"]),
    "AgentToken's functions are exactly the ERC-20 set plus agents() (no mint, owner, pause or blocklist)",
  );
}

const g = (k) => GAS[k]?.toLocaleString("en-US");
console.log(`  gas: launch ${g("launch")}, launch with a buy ${g("launch with a buy")}, buy ${g("buy")}, sell ${g("sell")}, post ${g("post")}, key change ${g("key change")}`);
console.log(failures ? `${failures} failed, ${passes} passed` : `All ${passes} checks passed.`);
process.exit(failures ? 1 : 0);
