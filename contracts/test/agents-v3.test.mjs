// VeriqAgentsV3 (version 3 of the agent launchpad; the site still shows and trades its agents) on a local anvil chain
// with the real Uniswap v4 PoolManager: its code, read from Robinhood Chain, is installed at its real
// address (contracts/test/vectors/uniswap-v4-pool-manager.json), and the launchpad is deployed through the
// deployment proxy with the salt the build mines, so it carries its hook flags.
//   node contracts/test/agents-v3.test.mjs          → mock verifier (fast, logic only)
//   node contracts/test/agents-v3.test.mjs --real   → MLDSA44Verifier with real ML-DSA-44 signatures
// Trades are made both through the launchpad (buy, sell) and directly in the pool through a test router,
// in all four swap modes (exact ETH in, exact tokens out, exact tokens in, exact ETH out), and the creator
// tax is checked in each. The browser bundle's digests, pool constants and ABI code (src/lib/core.js,
// `agentsV3`) are checked against the contract.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import solc from "solc";
import { build } from "esbuild";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { startChain, artifact } from "./chain.mjs";
import { SETTINGS } from "../compile.mjs";
import { installPoolManager } from "../../scripts/anvil.mjs";
import { FACTORY, POOL_MANAGER, hookSalt } from "../../scripts/build-core.mjs";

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

const coreFile = path.join(here, ".core.agents-v3.test.mjs");
await build({ entryPoints: [path.join(here, "../../src/lib/core.js")], bundle: true, format: "esm", platform: "neutral", outfile: coreFile, logLevel: "error" });
const V = await import(coreFile + "?" + Date.now());
fs.rmSync(coreFile);

// A router that swaps directly in a pool (as any Uniswap v4 router does): it pays what the pool manager
// says the caller owes, tax included, and sends the caller what it is owed.
const ROUTER = `
struct PoolKey { address currency0; address currency1; uint24 fee; int24 tickSpacing; address hooks; }
struct SwapParams { bool zeroForOne; int256 amountSpecified; uint160 sqrtPriceLimitX96; }
interface IPM {
    function unlock(bytes calldata data) external returns (bytes memory);
    function swap(PoolKey memory key, SwapParams memory params, bytes calldata hookData) external returns (int256);
    function sync(address currency) external;
    function settle() external payable returns (uint256);
    function take(address currency, address to, uint256 amount) external;
}
interface IERC20Like { function transferFrom(address from, address to, uint256 value) external returns (bool); }
contract Router {
    IPM public pm; address public hooks;
    constructor(IPM p, address h) { pm = p; hooks = h; }
    function swap(address token, bool zeroForOne, int256 amountSpecified) external payable returns (int256 delta) {
        delta = abi.decode(pm.unlock(abi.encode(msg.sender, token, zeroForOne, amountSpecified)), (int256));
        uint256 left = address(this).balance;
        if (left > 0) { (bool ok,) = msg.sender.call{value: left}(""); require(ok, "refund"); }
    }
    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        require(msg.sender == address(pm), "pm");
        (address user, address token, bool z, int256 amt) = abi.decode(data, (address, address, bool, int256));
        int256 d = pm.swap(PoolKey(address(0), token, 0, 60, hooks), SwapParams(z, amt, z ? 4295128740 : 1461446703485210103287273052203988822378723970341), "");
        int256 a0 = d >> 128; int256 a1 = int256(int128(d));
        if (a0 < 0) pm.settle{value: uint256(-a0)}();
        if (a1 < 0) { pm.sync(token); IERC20Like(token).transferFrom(user, address(pm), uint256(-a1)); pm.settle(); }
        if (a0 > 0) pm.take(address(0), user, uint256(a0));
        if (a1 > 0) pm.take(token, user, uint256(a1));
        return abi.encode(d);
    }
    receive() external payable {}
}
interface IAgentsLike {
    function buy(uint256 id, uint256 minTokens, uint64 deadline) external payable returns (uint256);
    function sell(uint256 id, uint256 tokensIn, uint256 minEth, uint64 deadline) external returns (uint256);
    function collectFees(uint256 id) external returns (uint256);
}
// Buys and sells through the launchpad; when it is paid it accepts, tries to re-enter, refuses, or trades
// in the pool through the router (the hook runs while the launchpad pays out).
contract AgentTrader {
    IAgentsLike public agents; Router public router; address public token; uint256 public id; uint8 public mode;
    bool public tried; bool public reenteredSell; bool public reenteredBuy; bool public routed;
    constructor(IAgentsLike a, Router r) { agents = a; router = r; }
    function setMode(uint8 m) external { mode = m; }
    function setAgent(uint256 id_, address token_) external { id = id_; token = token_; }
    function doBuy() external payable { agents.buy{value: msg.value}(id, 0, type(uint64).max); }
    function doSell(uint256 amount) external { agents.sell(id, amount, 0, type(uint64).max); }
    function doCollect(uint256 id_) external { agents.collectFees(id_); }
    receive() external payable {
        if (msg.sender == address(router)) return;
        if (mode == 2) revert("refused");
        if (mode == 1) {
            tried = true;
            (bool a,) = address(agents).call(abi.encodeCall(IAgentsLike.sell, (id, 1e18, 0, type(uint64).max)));
            (bool b,) = address(agents).call{value: 1e15}(abi.encodeCall(IAgentsLike.buy, (id, 0, type(uint64).max)));
            reenteredSell = a; reenteredBuy = b;
        }
        if (mode == 3) {
            (bool c,) = address(router).call{value: 1e15}(abi.encodeCall(Router.swap, (token, true, -1e15)));
            routed = c;
        }
    }
}`;
function compileExtra() {
  const input = {
    language: "Solidity",
    sources: {
      "Mock.sol": { content: fs.readFileSync(path.join(here, "MockVerifier.sol.txt"), "utf8") },
      "Router.sol": { content: "// SPDX-License-Identifier: MIT\npragma solidity ^0.8.24;\n" + ROUTER },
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

// Uniswap's TickMath.getSqrtPriceAtTick, to check the contract's pool constants.
const TM = [
  0xfffcb933bd6fad37aa2d162d1a594001n, 0xfff97272373d413259a46990580e213an, 0xfff2e50f5f656932ef12357cf3c7fdccn,
  0xffe5caca7e10e4e61c3624eaa0941cd0n, 0xffcb9843d60f6159c9db58835c926644n, 0xff973b41fa98c081472e6896dfb254c0n,
  0xff2ea16466c96a3843ec78b326b52861n, 0xfe5dee046a99a2a811c461f1969c3053n, 0xfcbe86c7900a88aedcffc83b479aa3a4n,
  0xf987a7253ac413176f2b074cf7815e54n, 0xf3392b0822b70005940c7a398e4b70f3n, 0xe7159475a2c29b7443b29c7fa6e889d9n,
  0xd097f3bdfd2022b8845ad8f792aa5825n, 0xa9f746462d870fdf8a65dc1f90e061e5n, 0x70d869a156d2a1b890bb3df62baf32f7n,
  0x31be135f97d08fd981231505542fcfa6n, 0x9aa508b5b7a84e1c677de54f3e99bc9n, 0x5d6af8dedb81196699c329225ee604n,
  0x2216e584f5fa1ea926041bedfe98n, 0x48a170391f7dc42444e8fa2n,
];
function sqrtAtTick(tick) {
  const abs = BigInt(Math.abs(tick));
  let ratio = abs & 1n ? TM[0] : 1n << 128n;
  for (let i = 1; i < 20; i++) if (abs & (1n << BigInt(i))) ratio = (ratio * TM[i]) >> 128n;
  if (tick > 0) ratio = ((1n << 256n) - 1n) / ratio;
  return (ratio >> 32n) + (ratio % (1n << 32n) === 0n ? 0n : 1n);
}

const FACTORY_CODE = "0x7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3";
const c = await startChain();
const [alice, bob, carol, relayer, dave, erin] = c.accounts;
const extra = compileExtra();
const word = (a) => String(a).replace(/^0x/, "").toLowerCase().padStart(64, "0");
const deployCode = async (code, from = alice) => {
  const r = await c.send({ from, data: code });
  if (r.status !== "0x1") throw new Error("deploy failed");
  return r.contractAddress;
};
await c.rpc("anvil_setCode", [FACTORY, FACTORY_CODE]);
const PM = await installPoolManager(c.rpc);
const verifier = REAL ? await c.deploy("MLDSA44Verifier") : await deployCode(extra.MockVerifier);
const VAULT = await deployCode(artifact("VeriqVault").bytecode + word(verifier));
const V3 = artifact("VeriqAgentsV3");
const v3Init = (pm = PM) => V3.bytecode + word(verifier) + word(VAULT) + word(pm);
const newAgents = async () => {
  const init = v3Init();
  const { salt, address } = hookSalt(init, 0x20cc);
  const r = await c.send({ from: alice, to: FACTORY, data: salt + init.slice(2) });
  const code = await c.rpc("eth_getCode", [address, "latest"]);
  if (r.status !== "0x1" || code === "0x") throw new Error("launchpad deploy failed");
  return address;
};
const AG = await newAgents();
globalThis.window = { Site: { rpc: (method, params) => c.rpc(method, params) } };
V.deployments.contracts.agentsV3 = { address: AG };
const ROUTER_ADDR = await deployCode(extra.Router + word(PM) + word(AG));
const chainId = 4663;
const DAY = 86400;
const E18 = 10n ** 18n;
const SUPPLY = 1_000_000_000n * E18;
const Q96 = 1n << 96n;
const P = V.V3_POOL;
const START_RESERVE = (P.liquidity * (P.sqrtPriceStart - P.sqrtPriceLower)) >> 96n; // tokens in the position at the start price, rounded down
const DEPOSIT = ceilDiv(P.liquidity * (P.sqrtPriceStart - P.sqrtPriceLower), Q96); // tokens the pool manager took at launch
const BPS = 10_000n;
// core.js estimates the pool as one constant-product step; the pool rounds per step, so the two agree
// to within a millionth of a millionth.
const near = (a, b) => (a > b ? a - b : b - a) * 10n ** 12n <= b;
function ceilDiv(a, b) {
  return a / b + (a % b === 0n ? 0n : 1n);
}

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
const [A, B, C, D, E, F, G] = [1, 2, 3, 4, 5, 6, 7].map(signer);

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
const revertData = async (from, to, data, value = 0n) => {
  try {
    await c.rpc("eth_call", [{ from, to, data, value: hex(value), gas: "0x1c9c380" }, "latest"]);
    return null;
  } catch (err) {
    return String(err.data || "0x");
  }
};
const sel = (error) => V.toHex(V.selector(error + "()"));
const reverts = async (label, from, to, data, error, value = 0n) => {
  const got = await revertData(from, to, data, value);
  if (got === null) return ok(false, label + " reverts");
  ok(!error || got.startsWith("0x" + sel(error)), `${label} reverts with ${error || "an error"} (got ${got.slice(0, 10) || "nothing"})`);
};
// A hook's revert reaches the caller inside the pool manager's WrappedError(target, selector, reason, details).
const WRAPPED = V.toHex(V.selector("WrappedError(address,bytes4,bytes,bytes)"));
const revertsWrapped = async (label, from, to, data, error, value = 0n) => {
  const got = await revertData(from, to, data, value);
  ok(got !== null && got.startsWith("0x" + WRAPPED) && got.includes(sel(error)), `${label} reverts with the hook's ${error} (got ${String(got).slice(0, 10)})`);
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
const claims = async () => (await callDecode(PM, "balanceOf(address,uint256)", ["address", "uint256"], [AG, 0], ["uint256"]))[0];
const totalFees = async () => V.agentsV3.totalFees();
// The pool's slot0 and liquidity, read from the pool manager's storage (StateLibrary).
async function poolState(poolId) {
  const slot = V.keccak(V.concat(V.fromHex(poolId), V.fromHex(word(6))));
  const read = async (s) => BigInt((await callDecode(PM, "extsload(bytes32)", ["bytes32"], [s], ["bytes32"]))[0]);
  const s0 = await read("0x" + V.toHex(slot));
  const liq = await read("0x" + (BigInt("0x" + V.toHex(slot)) + 3n).toString(16).padStart(64, "0"));
  let tick = Number((s0 >> 160n) & 0xffffffn);
  if (tick >= 0x800000) tick -= 0x1000000;
  return { sqrtPriceX96: s0 & ((1n << 160n) - 1n), tick, liquidity: liq & ((1n << 128n) - 1n) };
}
// Swaps through the router; amountSpecified < 0: exact in, > 0: exact out.
const routerSwap = (from, token, zeroForOne, amountSpecified, value = 0n) =>
  tx(from, ROUTER_ADDR, V.calldata("swap(address,bool,uint256)", ["address", "bool", "uint256"], [token, zeroForOne, BigInt.asUintN(256, BigInt(amountSpecified))]).replace(
    V.toHex(V.selector("swap(address,bool,uint256)")),
    V.toHex(V.selector("swap(address,bool,int256)")),
  ), value);
const approveRouter = (from, token) => tx(from, token, V.calldata("approve(address,uint256)", ["address", "uint256"], [ROUTER_ADDR, 2n ** 256n - 1n]));

const NONE = new Uint8Array();
const launchSig = (S, creator, name, symbol, profile, at = AG, { taxBps = 0, feeTo = V.ETH, image = NONE } = {}) =>
  S.sign(V.digests.agentLaunch({ chainId, agents: at, creator, identity: S.id, name, symbol, profile, taxBps, feeTo, image }));
const launchCall = (S, creator, { name, symbol, profile = "", minTokens = 0n, signer: K2 = S, at = AG, taxBps = 0, feeTo = V.ETH, image = NONE }) =>
  V.agentsV3.launchData({
    name, symbol, profile, image, taxBps, feeTo, publicKey: S.publicKey, minTokens,
    signature: launchSig(K2, creator, name, symbol, profile, at, { taxBps, feeTo, image }),
  });
const actCall = async (S, id, kind, data, expiresAt, { key = S, nonce, identity, at = AG } = {}) => {
  const a = await V.agentsV3.at(id);
  const digest = V.digests.agentAct({ chainId, agents: at, agentId: id, identity: identity ?? a.identity, kind, data, nonce: nonce ?? a.nonce, expiresAt });
  return V.agentsV3.actData({ id, kind, data, expiresAt, publicKey: key.publicKey, signature: S.sign(digest) });
};
const deadline = async () => (await now()) + 600;
const tradeLog = (r) => {
  const l = r.logs.find((x) => x.topics[0] === V.topic(V.EVENTS.Trade) && x.address.toLowerCase() === AG);
  if (!l) return null;
  const [buy, eth, tokens, taxFee, ethReserve, tokenReserve] = V.decode(["bool", "uint256", "uint256", "uint256", "uint256", "uint256"], l.data);
  return { id: Number(BigInt(l.topics[1])), trader: "0x" + l.topics[2].slice(26), buy, eth, tokens, fee: taxFee, ethReserve, tokenReserve };
};
// Solvency: the launchpad holds no ETH between transactions, its claims on ETH in the pool manager are
// exactly the uncollected tax, and the pool manager holds that plus the ETH of every agent's position.
async function solvent(label, ids) {
  const list = await Promise.all(ids.map((i) => V.agentsV3.at(i)));
  const tf = await totalFees();
  const sumFees = list.reduce((s, a) => s + a.fees, 0n);
  const sumEth = list.reduce((s, a) => s + a.ethReserve, 0n);
  const pmEth = await ethBal(PM);
  const good = (await ethBal(AG)) === 0n && (await claims()) === tf && sumFees === tf && pmEth + 10n * BigInt(ids.length) >= sumEth + tf && pmEth <= sumEth + tf + 100_000n;
  ok(good, `solvent (${label}): launchpad ETH 0, claims ${tf} = tax owed, pool manager ${pmEth} ≈ positions ${sumEth} + tax`);
}

console.log(`Agent launchpad version 3 tests (${REAL ? "real ML-DSA-44 verifier" : "mock verifier"}, Uniswap v4 pool manager from Robinhood Chain)`);

/* ----- constants, pool maths and digests: browser == contract ----- */
{
  const u = async (sig, t = "uint256") => (await callDecode(AG, sig, [], [], [t]))[0];
  ok((await u("SUPPLY()")) === V.agentsV3.SUPPLY && V.agentsV3.SUPPLY === SUPPLY, "SUPPLY matches core.js");
  ok((await u("MAX_LAUNCH_BUY()")) === V.agentsV3.MAX_LAUNCH_BUY, "MAX_LAUNCH_BUY matches core.js");
  for (const [sig, key] of [["MAX_NAME()", "MAX_NAME"], ["MAX_SYMBOL()", "MAX_SYMBOL"], ["MAX_PROFILE()", "MAX_PROFILE"], ["MAX_POST()", "MAX_POST"], ["MAX_WINDOW()", "MAX_WINDOW"]])
    ok(Number(await u(sig)) === V.agents[key], `${key} matches core.js`);
  for (const [sig, kind] of [["POST()", "POST"], ["PROFILE()", "PROFILE"], ["KEY()", "KEY"], ["FEE_TO()", "FEE_TO"], ["IMAGE()", "IMAGE"]])
    ok(Number(await u(sig)) === V.agentsV3.KIND[kind], `${kind} kind matches core.js`);
  ok(Number(await u("MAX_TAX_BPS()")) === 1000 && Number(await u("MAX_IMAGE()")) === V.agentsV3.MAX_IMAGE && (await u("BPS()")) === 10000n, "MAX_TAX_BPS, MAX_IMAGE and BPS");
  // The pool constants.
  const int = (v) => (v >= 1n << 255n ? v - (1n << 256n) : v);
  ok(Number(await u("HOOK_FLAGS()")) === P.hookFlags && P.hookFlags === (1 << 13) + (1 << 7) + (1 << 6) + (1 << 3) + (1 << 2), "HOOK_FLAGS: beforeInitialize, beforeSwap, afterSwap and both swap deltas");
  ok((BigInt(AG) & 0x3fffn) === BigInt(P.hookFlags), "the launchpad's address carries exactly those flags");
  ok(Number(await u("POOL_FEE()")) === 0 && Number(int(await u("TICK_SPACING()"))) === P.tickSpacing && Number(int(await u("START_TICK()"))) === P.startTick && Number(int(await u("LOWER_TICK()"))) === P.lowerTick, "pool fee, tick spacing and ticks match core.js");
  ok(P.startTick === Math.floor(Math.log(1e9) / Math.log(1.0001) / 60) * 60 && P.lowerTick === Math.trunc(-887272 / 60) * 60, "start tick: about 1e9 tokens per ETH, on the tick spacing; lower tick: the lowest usable");
  ok(sqrtAtTick(-887272) === 4295128739n && sqrtAtTick(887272) === 1461446703485210103287273052203988822378723970342n, "the TickMath port gives Uniswap's MIN and MAX sqrt prices");
  ok((await u("SQRT_PRICE_START()")) === sqrtAtTick(P.startTick) && P.sqrtPriceStart === sqrtAtTick(P.startTick), "SQRT_PRICE_START = TickMath at START_TICK");
  ok((await u("SQRT_PRICE_LOWER()")) === sqrtAtTick(P.lowerTick) && P.sqrtPriceLower === sqrtAtTick(P.lowerTick), "SQRT_PRICE_LOWER = TickMath at LOWER_TICK");
  const L = (SUPPLY * Q96) / (P.sqrtPriceStart - P.sqrtPriceLower);
  ok((await u("LIQUIDITY()")) === L && P.liquidity === L, "LIQUIDITY: the most whose tokens over the range fit in the supply");
  ok(DEPOSIT <= SUPPLY && SUPPLY - DEPOSIT === 21584n, "the position takes all but 21,584 base units of the supply");
  ok(V.agentCurves.v3.VIRTUAL_ETH === 1000302013468478961n && V.agentCurves.v3.VIRTUAL_TOKENS === 1719n, "as a curve: about 1.0003 ETH and 1,719 base units virtual");
  const [vt] = await callDecode(AG, "vault()", [], [], ["address"]);
  const [pm] = await callDecode(AG, "poolManager()", [], [], ["address"]);
  const [v] = await callDecode(AG, "verifier()", [], [], ["address"]);
  ok(vt === VAULT && pm === PM && PM === POOL_MANAGER && v === verifier, "vault, pool manager and verifier are the constructor's");
  const [lt] = await callDecode(AG, "LAUNCH_TYPEHASH()", [], [], ["bytes32"]);
  const [at] = await callDecode(AG, "ACT_TYPEHASH()", [], [], ["bytes32"]);
  ok(lt === "0x" + V.toHex(V.keccak(V.digests.types.agentLaunch)) && at === "0x" + V.toHex(V.keccak(V.digests.types.agentAct)), "typehashes match core.js");
  const LD = "launchDigest(address,bytes32,string,string,string,uint16,address,bytes32)";
  const LT = ["address", "bytes32", "string", "string", "string", "uint16", "address", "bytes32"];
  const pic = V.concat(V.fromHex("89504e470d0a1a0a"), new Uint8Array(40).fill(7));
  const [d] = await callDecode(AG, LD, LT, [bob, A.id, "Atlas", "ATLAS", "", 250, carol, V.keccak(pic)], ["bytes32"]);
  ok(d === "0x" + V.toHex(V.digests.agentLaunch({ chainId, agents: AG, creator: bob, identity: A.id, name: "Atlas", symbol: "ATLAS", profile: "", taxBps: 250, feeTo: carol, image: pic })), "launch digest matches core.js");
  ok((await V.agentsV3.count()) === 0 && (await totalFees()) === 0n, "no agents and no fees at the start");
  await reverts("agentAt of an unknown agent", alice, AG, V.calldata("agentAt(uint256)", ["uint256"], [0]), "UnknownAgent");
}

/* ----- deployment checks ----- */
{
  // Deployed straight from a wallet, the address is not a hook address.
  const r = await tx(alice, null, v3Init());
  ok(r.status === "0x0", "deployed at an address without the hook flags, the constructor reverts (BadHookAddress)");
  const err = await revertData(alice, null, v3Init());
  ok(err && err.startsWith("0x" + sel("BadHookAddress")), "and the error is BadHookAddress");
  const noPm = await revertData(alice, null, v3Init("0x000000000000000000000000000000000000dEaD"));
  ok(noPm && noPm.startsWith("0x" + sel("NoCode")), "a pool manager address without code is refused (NoCode)");
}

/* ----- launch: checks ----- */
{
  const bad = (label, opts, error) => reverts(label, alice, AG, launchCall(A, alice, opts), error);
  await bad("launch with an empty name", { name: "", symbol: "ATLAS" }, "BadName");
  await bad("launch with veriq in the name", { name: "My Veriq helper", symbol: "ATLAS" }, "BadName");
  await bad("launch with a look-alike name", { name: "V3r1q", symbol: "ATLAS" }, "BadName");
  await bad("launch with a lower-case ticker", { name: "Atlas", symbol: "atlas" }, "BadSymbol");
  await bad("launch with the ticker VERIQ", { name: "Atlas", symbol: "VERIQ" }, "BadSymbol");
  await bad("launch with a 513-byte profile", { name: "Atlas", symbol: "ATLAS", profile: "p".repeat(513) }, "TooLong");
  await bad("launch with a 10.01% tax", { name: "Atlas", symbol: "ATLAS", taxBps: 1001 }, "BadTax");
  await bad("launch with the launchpad as fee recipient", { name: "Atlas", symbol: "ATLAS", feeTo: AG }, "BadFeeTo");
  await bad("launch with the vault as fee recipient", { name: "Atlas", symbol: "ATLAS", feeTo: VAULT }, "BadFeeTo");
  await bad("launch with the pool manager as fee recipient", { name: "Atlas", symbol: "ATLAS", feeTo: PM }, "BadFeeTo");
  await bad("launch with an SVG picture", { name: "Atlas", symbol: "ATLAS", image: V.utf8("<svg xmlns='http://www.w3.org/2000/svg'/>") }, "BadImage");
  await bad("launch with a 12,289-byte picture", { name: "Atlas", symbol: "ATLAS", image: V.concat(V.fromHex("ffd8ff"), new Uint8Array(12286)) }, "BadImage");
  await reverts("launch signed for another creator", bob, AG, launchCall(A, alice, { name: "Atlas", symbol: "ATLAS" }), "InvalidSignature");
  await reverts("launch signed by another key", alice, AG, launchCall(A, alice, { name: "Atlas", symbol: "ATLAS", signer: B }), "InvalidSignature");
  await reverts("launch signed for another launchpad", alice, AG, launchCall(A, alice, { name: "Atlas", symbol: "ATLAS", at: VAULT }), "InvalidSignature");
}

/* ----- launch: the pool ----- */
const PROFILE = "Watches Robinhood Chain for new contracts and posts a signed summary every day.";
let tokenA;
let poolA;
{
  const r = await succeeds("launch Atlas (no buy, no tax)", alice, AG, launchCall(A, alice, { name: "Atlas Agent", symbol: "ATLAS", profile: PROFILE }));
  GAS.launch = Number.parseInt(r.gasUsed, 16);
  const log = r.logs.find((l) => l.topics[0] === V.topic(V.EVENTS.AgentLaunched));
  ok(log && BigInt(log.topics[1]) === 0n && log.topics[2] === A.id && "0x" + log.topics[3].slice(26) === alice, "AgentLaunched: id 0, identity, creator");
  [tokenA] = V.decode(["address"], log.data);
  const opened = r.logs.find((l) => l.topics[0] === V.topic(V.EVENTS.PoolOpened));
  poolA = V.agentsV3.poolId(tokenA);
  ok(opened && BigInt(opened.topics[1]) === 0n && opened.topics[2] === poolA && V.decode(["address"], opened.data)[0] === tokenA, "PoolOpened: agent 0, its pool id (= core.js poolId), its token");
  const init = r.logs.find((l) => l.address.toLowerCase() === PM && l.topics[1] === poolA);
  ok(!!init, "the pool manager logged the pool's Initialize under the same id");
  ok((await callDecode(AG, "poolIdOf(uint256)", ["uint256"], [0], ["bytes32"]))[0] === poolA, "poolIdOf(0)");
  const [k0, k1, kf, ks, kh] = await callDecode(AG, "poolKeyOf(uint256)", ["uint256"], [0], ["address", "address", "uint256", "uint256", "address"]);
  ok(k0 === V.ETH && k1 === tokenA && kf === 0n && ks === 60n && kh === AG, "poolKeyOf(0): ETH, the token, no LP fee, spacing 60, the launchpad as hook");
  const s = await poolState(poolA);
  ok(s.sqrtPriceX96 === P.sqrtPriceStart && s.tick === P.startTick && s.liquidity === 0n, `the pool starts at the start price, tick ${s.tick}, no liquidity in range yet`);
  ok((await bal(tokenA, PM)) === DEPOSIT && (await bal(tokenA, AG)) === SUPPLY - DEPOSIT, "the pool manager holds the position's tokens; 21,584 base units stay in the launchpad");
  const a = await V.agentsV3.at(0);
  ok(a.token === tokenA && a.creator === alice && a.identity === A.id && a.nonce === 0 && a.name === "Atlas Agent" && a.symbol === "ATLAS" && a.profile === PROFILE, "agentAt(0) fields");
  ok(a.ethReserve === 0n && a.tokenReserve === START_RESERVE && a.sqrtPriceX96 === P.sqrtPriceStart && a.poolId === poolA, "agentAt(0) pool: 0 ETH, the whole position, the start price, the pool id");
  ok(a.taxBps === 0 && a.feeTo === V.ETH && a.image === V.ETH && a.fees === 0n, "agentAt(0): no tax, no picture, no fees");
  const p = await V.agentsV3.pool(0);
  ok(p.sqrtPriceX96 === P.sqrtPriceStart && p.ethReserve === 0n && p.tokenReserve === START_RESERVE, "poolOf(0)");
  const meta = await V.erc20.meta(tokenA);
  ok(meta.name === "Atlas Agent" && meta.symbol === "ATLAS" && meta.decimals === 18, "token name, ticker and 18 decimals");
  ok((await callDecode(tokenA, "agents()", [], [], ["address"]))[0] === AG, "token.agents() is the launchpad");
  ok((await V.agentsV3.poolOpened(0))?.poolId === poolA, "core.js poolOpened() reads the PoolOpened log");
  await reverts("launch the ticker ATLAS again", bob, AG, launchCall(B, bob, { name: "Other", symbol: "ATLAS" }), "SymbolTaken");
  await reverts("launch a second agent with the same key", alice, AG, launchCall(A, alice, { name: "Atlas Two", symbol: "ATLAS2" }), "IdentityInUse");
}

/* ----- nobody else can open a pool with this hook ----- */
{
  const initData = (token, spacing, sqrtPrice = P.sqrtPriceStart) =>
    "0x" + V.toHex(V.selector("initialize((address,address,uint24,int24,address),uint160)")) + V.toHex(V.encode(["address", "address", "uint24", "uint24", "address", "uint160"], [V.ETH, token, 0, spacing, AG, sqrtPrice]));
  await revertsWrapped("someone else opens a pool for Atlas with the hook and another tick spacing", bob, PM, initData(tokenA, 10), "NotLaunchpad");
  // The next agent's token address is known in advance (CREATE2 from the launchpad): its pool cannot be opened early either.
  const nextToken = "0x" + V.toHex(keccak_256(V.concat(new Uint8Array([0xff]), V.fromHex(AG), V.fromHex(word(1)), keccak_256(V.concat(V.fromHex(artifact("AgentToken").bytecode), V.encode(["string", "string", "uint256"], ["Beacon", "BCN", SUPPLY])))))).slice(24);
  await revertsWrapped("someone else opens the next agent's pool before its launch", bob, PM, initData(nextToken, 60), "NotLaunchpad");
  // The hook's own entry points answer the pool manager only.
  const key = [V.ETH, tokenA, 0, 60, AG];
  const keyT = ["address", "address", "uint24", "uint24", "address"];
  const raw = (sig, types, vals) => "0x" + V.toHex(V.selector(sig)) + V.toHex(V.encode(types, vals));
  await reverts("beforeInitialize called by a wallet", bob, AG, raw("beforeInitialize(address,(address,address,uint24,int24,address),uint160)", ["address", ...keyT, "uint160"], [bob, ...key, P.sqrtPriceStart]), "NotPoolManager");
  await reverts("beforeSwap called by a wallet", bob, AG, raw("beforeSwap(address,(address,address,uint24,int24,address),(bool,int256,uint160),bytes)", ["address", ...keyT, "bool", "uint256", "uint160", "uint256", "uint256"], [bob, ...key, true, 1n, 1n, 0x140n, 0n]), "NotPoolManager");
  await reverts("afterSwap called by a wallet", bob, AG, raw("afterSwap(address,(address,address,uint24,int24,address),(bool,int256,uint160),int256,bytes)", ["address", ...keyT, "bool", "uint256", "uint160", "uint256", "uint256", "uint256"], [bob, ...key, true, 1n, 1n, 0n, 0x160n, 0n]), "NotPoolManager");
  await reverts("unlockCallback called by a wallet", bob, AG, V.calldata("unlockCallback(bytes)", ["bytes"], [V.encode(["uint8", "address", "address", "uint256", "uint256"], [3, V.ETH, V.ETH, 1, 0])]), "NotPoolManager");
  await reverts("plain ETH sent to the launchpad", bob, AG, "0x", "NotPoolManager", E18);
}

/* ----- launch with a buy (no tax on it) ----- */
{
  await reverts("launch buy above 10% of the supply", bob, AG, launchCall(B, bob, { name: "Beacon", symbol: "BCN", taxBps: 500 }), "LaunchBuyTooLarge", (112n * E18) / 1000n);
  await reverts("launch buy with a minimum above what it gets", bob, AG, launchCall(B, bob, { name: "Beacon", symbol: "BCN", taxBps: 500, minTokens: SUPPLY }), "Slippage", E18 / 20n);
  const ethIn = (111n * E18) / 1000n;
  const est = V.agentCurves.v3.buy(0n, START_RESERVE, ethIn);
  const r = await succeeds("launch Beacon (5% tax, fees to the treasury) with a 0.111 ETH buy", bob, AG, launchCall(B, bob, { name: "Beacon", symbol: "BCN", taxBps: 500, minTokens: (est * 999n) / 1000n }), ethIn);
  GAS["launch with a buy"] = Number.parseInt(r.gasUsed, 16);
  const b = await V.agentsV3.at(1);
  const got = await bal(b.token, bob);
  const t = tradeLog(r);
  ok(t && t.id === 1 && t.buy && t.trader === bob && t.eth === ethIn && t.tokens === got && t.fee === 0n, "Trade event: the launch buy, no tax");
  ok(got <= SUPPLY / 10n && near(got, est), `the creator got just under 10% (${got}), as core.js estimates (${est})`);
  ok(b.fees === 0n && (await totalFees()) === 0n, "the launch buy paid no tax");
  ok(b.ethReserve <= ethIn && b.ethReserve >= ethIn - 10n && b.tokenReserve === t.tokenReserve, `the position holds the ETH (${b.ethReserve})`);
  const s = await poolState(b.poolId);
  ok(s.liquidity === P.liquidity && s.tick < P.startTick, "after the first buy the position is in range: the pool's liquidity is LIQUIDITY");
  ok((await ethBal(PM)) >= ethIn - 10n && (await ethBal(AG)) === 0n, "the ETH sits in the pool manager; the launchpad keeps none");
  await solvent("after the launch buy", [0, 1]);
}

/* ----- buying and selling through the launchpad, with the tax ----- */
{
  const dl = await deadline();
  const id = 1;
  const b0 = await V.agentsV3.at(id);
  await reverts("buy with no ETH", carol, AG, V.agentsV3.buyData(id, 0, dl), "ZeroAmount");
  await reverts("buy of an unknown agent", carol, AG, V.agentsV3.buyData(9, 0, dl), "UnknownAgent", E18);
  await reverts("buy after the deadline", carol, AG, V.agentsV3.buyData(id, 0, (await now()) - 1), "Expired", E18);
  const q = await V.agentsV3.quoteBuy(id, E18);
  const est = V.agentsV3.quote.buy(b0.ethReserve, b0.tokenReserve, E18, 500);
  ok(q > 0n && near(q, est), `quoteBuy (${q}) is the swap; core.js estimates it (${est})`);
  await reverts("buy with a minimum above the quote", carol, AG, V.agentsV3.buyData(id, q + 1n, dl), "Slippage", E18);
  const before = await ethBal(carol);
  const r = await succeeds("carol buys Beacon with 1 ETH (5% tax)", carol, AG, V.agentsV3.buyData(id, q, dl), E18);
  GAS["taxed buy"] = Number.parseInt(r.gasUsed, 16);
  ok((await bal(b0.token, carol)) === q, "carol received exactly the quote");
  ok(before - (await ethBal(carol)) - fee(r) === E18, "carol paid 1 ETH");
  const t = tradeLog(r);
  ok(t && t.buy && t.trader === carol && t.eth === E18 && t.tokens === q && t.fee === E18 / 20n, "Trade event: 1 ETH paid, 0.05 ETH of it tax");
  const b1 = await V.agentsV3.at(id);
  ok(b1.fees === E18 / 20n && (await totalFees()) === E18 / 20n && (await claims()) === E18 / 20n, "the tax is owed to Beacon and held as a claim on ETH in the pool manager");
  ok(b1.ethReserve - b0.ethReserve >= (E18 * 95n) / 100n - 10n && b1.ethReserve - b0.ethReserve <= (E18 * 95n) / 100n, "0.95 ETH went into the position");
  ok(t.ethReserve === b1.ethReserve && t.tokenReserve === b1.tokenReserve, "the Trade event carries the position after the trade");
  // Selling.
  const held = await bal(b0.token, carol);
  const half = held / 2n;
  await reverts("sell of zero", carol, AG, V.agentsV3.sellData(id, 0, 0, dl), "ZeroAmount");
  await reverts("sell after the deadline", carol, AG, V.agentsV3.sellData(id, half, 0, (await now()) - 1), "Expired");
  const qs = await V.agentsV3.quoteSell(id, half);
  const ests = V.agentsV3.quote.sell(b1.ethReserve, b1.tokenReserve, half, 500);
  ok(qs > 0n && near(qs, ests), `quoteSell (${qs}) is the swap after tax; core.js estimates it (${ests})`);
  await reverts("sell with a minimum above the quote", carol, AG, V.agentsV3.sellData(id, half, qs + 1n, dl), "Slippage");
  await reverts("sell more than the pool has sold", carol, AG, V.agentsV3.sellData(id, START_RESERVE, 0, dl), "InsufficientTokens");
  await reverts("quoteSell above what the pool has sold", carol, AG, V.calldata("quoteSell(uint256,uint256)", ["uint256", "uint256"], [id, START_RESERVE]), "InsufficientTokens");
  await reverts("sell by a wallet with no tokens (cannot take carol's)", dave, AG, V.agentsV3.sellData(id, half, 0, dl), "InsufficientBalance");
  const eb = await ethBal(carol);
  const rs = await succeeds("carol sells half her Beacon, no approval", carol, AG, V.agentsV3.sellData(id, half, qs, dl));
  GAS["taxed sell"] = Number.parseInt(rs.gasUsed, 16);
  ok((await ethBal(carol)) - eb + fee(rs) === qs, "carol received exactly the quote");
  const ts = tradeLog(rs);
  ok(ts && !ts.buy && ts.eth === qs && ts.tokens === half && ts.fee === ((qs + ts.fee) * 500n) / BPS, `Trade event: the sell's tax is 5% of what the pool paid (${ts?.fee})`);
  ok((await bal(b0.token, carol)) === held - half, "carol's tokens went down by what she sold");
  ok((await claims()) === (await totalFees()) && (await totalFees()) === E18 / 20n + ts.fee, "both taxes are owed and held as claims");
  // Round trip: buying and selling straight back never returns more ETH than was paid.
  const e0 = await bal(b0.token, erin);
  await succeeds("erin buys 0.3 ETH of Atlas (no tax)", erin, AG, V.agentsV3.buyData(0, 0, dl), (3n * E18) / 10n);
  const got = (await bal(tokenA, erin)) - e0;
  const back = await V.agentsV3.quoteSell(0, got);
  ok(back <= (3n * E18) / 10n && back > (3n * E18) / 10n - 1000n, `round trip returns the ETH paid less rounding (${(3n * E18) / 10n - back} wei)`);
  await succeeds("erin sells it all back", erin, AG, V.agentsV3.sellData(0, got, back, dl));
  const a0 = await V.agentsV3.at(0);
  ok(START_RESERVE - a0.tokenReserve < 10n ** 9n && a0.ethReserve < 1000n, `Atlas is back at the start: ${START_RESERVE - a0.tokenReserve} base units of tokens and ${a0.ethReserve} wei from it`);
  await solvent("after trades through the launchpad", [0, 1]);
}

/* ----- trading directly in the pool (any router): the hook charges the tax in all four swap modes ----- */
{
  const id = 1;
  const tok = (await V.agentsV3.at(id)).token;
  await approveRouter(dave, tok);
  const T = 500n;
  // 1. Exact ETH in (a buy): the tax is t of the ETH paid; the pool swaps the rest. Same tokens as quoteBuy.
  {
    const X = (7n * E18) / 10n;
    const q = await V.agentsV3.quoteBuy(id, X);
    const f0 = await totalFees();
    const eb = await ethBal(dave);
    const tb = await bal(tok, dave);
    const r = await routerSwap(dave, tok, true, -X, X);
    ok(r.status === "0x1", "router: exact ETH in (buy) succeeds");
    GAS["router buy, exact in"] = Number.parseInt(r.gasUsed, 16);
    const paid = eb - (await ethBal(dave)) - fee(r);
    const got = (await bal(tok, dave)) - tb;
    const taxPaid = (await totalFees()) - f0;
    ok(paid === X && taxPaid === (X * T) / BPS && got === q, `exact ETH in: paid ${paid}, tax ${taxPaid} = 5%, tokens = quoteBuy`);
    const t = tradeLog(r);
    ok(t && t.buy && t.trader === ROUTER_ADDR && t.eth === X && t.tokens === got && t.fee === taxPaid, "the hook logs the trade (trader: the router)");
  }
  // 2. Exact tokens out (a buy): the pool takes C ETH; the tax is t of everything paid, C + tax.
  {
    const Y = 1_000_000n * E18;
    const f0 = await totalFees();
    const eb = await ethBal(dave);
    const tb = await bal(tok, dave);
    const pe = await ethBal(PM);
    const r = await routerSwap(dave, tok, true, Y, 2n * E18);
    ok(r.status === "0x1", "router: exact tokens out (buy) succeeds");
    const paid = eb - (await ethBal(dave)) - fee(r);
    const got = (await bal(tok, dave)) - tb;
    const taxPaid = (await totalFees()) - f0;
    const poolIn = (await ethBal(PM)) - pe - taxPaid;
    ok(got === Y && paid === poolIn + taxPaid && taxPaid === ceilDiv(poolIn * T, BPS - T), `exact tokens out: got ${got}, pool took ${poolIn}, tax ${taxPaid} = 5% of ${paid}`);
    ok(taxPaid * BPS <= paid * T + BPS && taxPaid * BPS >= paid * T - BPS, "the tax is 5% of the total paid, to the wei");
  }
  // 3. Exact tokens in (a sell): the tax is t of the ETH the pool pays out. Same ETH as quoteSell.
  {
    const G = (await bal(tok, dave)) / 3n;
    const q = await V.agentsV3.quoteSell(id, G);
    const f0 = await totalFees();
    const eb = await ethBal(dave);
    const tb = await bal(tok, dave);
    const r = await routerSwap(dave, tok, false, -G);
    ok(r.status === "0x1", "router: exact tokens in (sell) succeeds");
    GAS["router sell, exact in"] = Number.parseInt(r.gasUsed, 16);
    const got = (await ethBal(dave)) - eb + fee(r);
    const taxPaid = (await totalFees()) - f0;
    ok(tb - (await bal(tok, dave)) === G && got === q && taxPaid === ((got + taxPaid) * T) / BPS, `exact tokens in: sold ${G}, got ${got} = quoteSell, tax ${taxPaid} = 5% of the pool's payout`);
    const t = tradeLog(r);
    ok(t && !t.buy && t.eth === got && t.tokens === G && t.fee === taxPaid, "the hook logs the sell");
  }
  // 4. Exact ETH out (a sell): the trader gets exactly Y; the pool pays Y + tax, the tax being t of that.
  {
    const Y = E18 / 10n;
    const f0 = await totalFees();
    const eb = await ethBal(dave);
    const tb = await bal(tok, dave);
    const r = await routerSwap(dave, tok, false, Y);
    ok(r.status === "0x1", "router: exact ETH out (sell) succeeds");
    const got = (await ethBal(dave)) - eb + fee(r);
    const sold = tb - (await bal(tok, dave));
    const taxPaid = (await totalFees()) - f0;
    ok(got === Y && taxPaid === ceilDiv(Y * T, BPS - T) && sold > 0n, `exact ETH out: got exactly ${got}, tax ${taxPaid}, sold ${sold} tokens`);
    ok(taxPaid * BPS <= (Y + taxPaid) * T + BPS && taxPaid * BPS >= (Y + taxPaid) * T - BPS, "the tax is 5% of what the pool paid, to the wei");
  }
  await solvent("after trades in the pool", [0, 1]);
  // An agent with no tax: the hook takes nothing.
  {
    await approveRouter(dave, tokenA);
    const f0 = await totalFees();
    const r1 = await routerSwap(dave, tokenA, true, -(E18 / 5n), E18 / 5n);
    const held = await bal(tokenA, dave);
    const r2 = await routerSwap(dave, tokenA, false, -held);
    ok(r1.status === "0x1" && r2.status === "0x1" && (await totalFees()) === f0, "no tax: a buy and a sell in the pool pay none");
  }
  // A sell for exact ETH that the pool cannot pay (nothing sold yet) reverts instead of charging the tax.
  {
    await succeeds("launch Cobalt (10% tax, no buy)", erin, AG, launchCall(C, erin, { name: "Cobalt", symbol: "COB", taxBps: 1000 }));
    const cob = (await V.agentsV3.at(2)).token;
    const err = await revertData(dave, ROUTER_ADDR, V.calldata("swap(address,bool,uint256)", ["address", "bool", "uint256"], [cob, false, E18]).replace(V.toHex(V.selector("swap(address,bool,uint256)")), V.toHex(V.selector("swap(address,bool,int256)"))));
    ok(err !== null && err.includes(sel("InsufficientTokens")), "an exact-ETH-out sell the pool cannot fill reverts (the hook's InsufficientTokens)");
  }
}

/* ----- collecting the tax ----- */
{
  // Beacon: no recipient wallet → anyone pays its tax into its treasury in the vault.
  const owed = (await V.agentsV3.at(1)).fees;
  const vb = await ethBal(VAULT);
  const cl = await claims();
  const r = await succeeds("anyone collects Beacon's tax into its treasury", relayer, AG, V.agentsV3.collectData(1));
  GAS["collect to the treasury"] = Number.parseInt(r.gasUsed, 16);
  ok((await ethBal(VAULT)) - vb === owed && cl - (await claims()) === owed && (await V.agentsV3.at(1)).fees === 0n, "the vault received it and the claim was burned");
  const [bal1] = await callDecode(VAULT, "balanceOf(bytes32,address)", ["bytes32", "address"], [B.id, V.ETH], ["uint256"]);
  ok(bal1 === owed, "the treasury is Beacon's identity");
  await reverts("collect with nothing owed", relayer, AG, V.agentsV3.collectData(1), "ZeroAmount");
  // An agent with a recipient wallet: only that wallet collects, and it gets the ETH.
  await succeeds("launch Drift (2.5% tax, fees to carol)", erin, AG, launchCall(D, erin, { name: "Drift", symbol: "DRIFT", taxBps: 250, feeTo: carol }));
  await succeeds("bob buys Drift", bob, AG, V.agentsV3.buyData(3, 0, await deadline()), E18);
  const due = (await V.agentsV3.at(3)).fees;
  ok(due === (E18 * 250n) / BPS, "Drift owes 2.5% of 1 ETH");
  await reverts("someone else collects Drift's tax", bob, AG, V.agentsV3.collectData(3), "NotFeeRecipient");
  const cb = await ethBal(carol);
  const rc = await succeeds("carol collects Drift's tax", carol, AG, V.agentsV3.collectData(3));
  GAS["collect to a wallet"] = Number.parseInt(rc.gasUsed, 16);
  ok((await ethBal(carol)) - cb + fee(rc) === due, "carol received it");
  const payouts = await V.agentsV3.feePayouts(3);
  ok(payouts.length === 1 && payouts[0].to === carol && payouts[0].amount === due, "core.js feePayouts() reads it");
  await solvent("after collecting", [0, 1, 2, 3]);
}

/* ----- signed acts (the same as version 2) ----- */
{
  const t0 = await now();
  const Pk = V.agentsV3.KIND.POST;
  const text = "Daily summary from the pool. Signed with ML-DSA-44.";
  await reverts("post by Atlas with Beacon's key", relayer, AG, await actCall(B, 0, Pk, text, t0 + 600), "WrongKey");
  await reverts("post with an expired signature", relayer, AG, await actCall(A, 0, Pk, text, t0 - 1), "Expired");
  await reverts("post with a 2-day window", relayer, AG, await actCall(A, 0, Pk, text, t0 + 2 * DAY), "BadWindow");
  await reverts("act of an unknown kind", relayer, AG, await actCall(A, 0, 5, "x", t0 + 600), "UnknownKind");
  const call = await actCall(A, 0, Pk, text, t0 + 600);
  const r = await succeeds("a relayer submits Atlas's signed post", relayer, AG, call);
  GAS.post = Number.parseInt(r.gasUsed, 16);
  const posts = await V.agentsV3.posts(0);
  ok(posts.length === 1 && posts[0].text === text && posts[0].nonce === 0, "core.js posts() reads the post");
  await reverts("the same post again", relayer, AG, call, "InvalidSignature");
  await succeeds("Atlas changes its profile", relayer, AG, await actCall(A, 0, V.agentsV3.KIND.PROFILE, "New profile.", t0 + 600));
  ok((await V.agentsV3.at(0)).profile === "New profile.", "the profile changed");
  await reverts("key change to an identity another agent uses", relayer, AG, await actCall(A, 0, V.agentsV3.KIND.KEY, V.fromHex(B.id), t0 + 600), "IdentityInUse");
  await succeeds("Atlas moves to key E", relayer, AG, await actCall(A, 0, V.agentsV3.KIND.KEY, V.fromHex(E.id), t0 + 600));
  ok((await V.agentsV3.at(0)).identity === E.id && (await V.agentsV3.byIdentity(A.id)) === 0, "the new and the earlier identity both point to Atlas");
  await reverts("the old key cannot post any more", relayer, AG, await actCall(A, 0, Pk, "old key", t0 + 600, { identity: A.id }), "WrongKey");
  // Fee recipient: Drift's key moves its tax from carol to its treasury; tax not yet collected follows.
  await succeeds("bob buys Drift again", bob, AG, V.agentsV3.buyData(3, 0, await deadline()), E18);
  await reverts("fee recipient change to the pool manager", relayer, AG, await actCall(D, 3, V.agentsV3.KIND.FEE_TO, V.fromHex(PM), t0 + 600), "BadFeeTo");
  await succeeds("Drift moves its tax to its treasury", relayer, AG, await actCall(D, 3, V.agentsV3.KIND.FEE_TO, V.agentsV3.feeToData(null), t0 + 600));
  ok((await V.agentsV3.feeToChanges(3)).length === 1 && (await V.agentsV3.at(3)).feeTo === V.ETH, "core.js feeToChanges() and the new recipient");
  {
    const owed = (await V.agentsV3.at(3)).fees;
    const cb = await ethBal(carol);
    const vb = await ethBal(VAULT);
    const r = await succeeds("carol calls collect for Drift: it pays Drift's treasury, not her", carol, AG, V.agentsV3.collectData(3));
    ok(owed > 0n && (await ethBal(VAULT)) - vb === owed && cb - (await ethBal(carol)) === fee(r), "the tax went to the vault; carol only paid gas");
  }
  // Picture.
  const png = V.concat(V.fromHex("89504e470d0a1a0a"), new Uint8Array(300).fill(9));
  const ri = await succeeds("Atlas sets a picture", relayer, AG, await actCall(E, 0, V.agentsV3.KIND.IMAGE, png, t0 + 600));
  GAS["picture change"] = Number.parseInt(ri.gasUsed, 16);
  ok(V.toHex((await V.agentsV3.image(0)) || new Uint8Array()) === V.toHex(png), "imageOf returns the picture");
  await succeeds("Atlas removes its picture", relayer, AG, await actCall(E, 0, V.agentsV3.KIND.IMAGE, NONE, t0 + 600));
  ok((await V.agentsV3.image(0)) === null, "the picture is gone");
  await warp(10);
}

/* ----- re-entrancy, refusing recipients, and the hook during a payout ----- */
{
  const trader = await deployCode(extra.AgentTrader + word(AG) + word(ROUTER_ADDR));
  const tok = (await V.agentsV3.at(1)).token;
  await succeeds("the trader contract is set on Beacon", alice, trader, V.calldata("setAgent(uint256,address)", ["uint256", "address"], [1, tok]));
  await succeeds("the trader contract buys Beacon", alice, trader, V.calldata("doBuy()"), E18 / 10n);
  await tx(alice, trader, "0x", E18 / 50n); // ETH for the buys it tries while it is paid
  const held = await bal(tok, trader);
  await succeeds("trader mode: re-enter", alice, trader, V.calldata("setMode(uint8)", ["uint8"], [1]));
  await succeeds("the trader sells and tries to re-enter while paid", alice, trader, V.calldata("doSell(uint256)", ["uint256"], [held / 4n]));
  const [tried] = await callDecode(trader, "tried()", [], [], ["bool"]);
  const [rs] = await callDecode(trader, "reenteredSell()", [], [], ["bool"]);
  const [rb] = await callDecode(trader, "reenteredBuy()", [], [], ["bool"]);
  ok(tried && !rs && !rb, "sell() and buy() during a payout are refused");
  await succeeds("trader mode: trade in the pool while paid", alice, trader, V.calldata("setMode(uint8)", ["uint8"], [3]));
  const rr = await succeeds("the trader sells and, while paid, buys in the pool through the router", alice, trader, V.calldata("doSell(uint256)", ["uint256"], [held / 4n]));
  const [routed] = await callDecode(trader, "routed()", [], [], ["bool"]);
  const hooked = rr.logs.filter((l) => l.topics[0] === V.topic(V.EVENTS.Trade) && "0x" + l.topics[2].slice(26) === ROUTER_ADDR.toLowerCase());
  ok(routed && hooked.length === 1 && V.decode(["bool", "uint256", "uint256", "uint256"], hooked[0].data)[3] === (10n ** 15n * 500n) / BPS, "the router buy went through during the payout and the hook charged its tax");
  await succeeds("trader mode: refuse ETH", alice, trader, V.calldata("setMode(uint8)", ["uint8"], [2]));
  const before = await V.agentsV3.at(1);
  const h2 = await bal(tok, trader);
  const r = await tx(alice, trader, V.calldata("doSell(uint256)", ["uint256"], [h2 / 4n]));
  ok(r.status === "0x0", "a sell whose recipient refuses ETH reverts");
  const after = await V.agentsV3.at(1);
  ok(after.ethReserve === before.ethReserve && (await bal(tok, trader)) === h2 && after.fees === before.fees, "and nothing moved");
  await solvent("after the trader contract", [0, 1, 2, 3]);
}

/* ----- solvency: random trades across agents, through the launchpad and in the pools ----- */
{
  let seed = 0x9e3779b9;
  const rand = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const traders = [bob, carol, dave, erin, relayer];
  const ids = [0, 1, 2, 3];
  const tokens = await Promise.all(ids.map(async (i) => (await V.agentsV3.at(i)).token));
  for (const who of traders) for (const t of tokens) await approveRouter(who, t);
  const ops = REAL ? 60 : 160;
  let failed = 0;
  for (let i = 0; i < ops; i++) {
    const who = traders[Math.floor(rand() * traders.length)];
    const n = Math.floor(rand() * ids.length);
    const id = ids[n];
    const viaPool = rand() < 0.5;
    const dl = await deadline();
    let r = null;
    if (rand() < 0.55) {
      const eth = BigInt(Math.floor(rand() * 3e6)) * 10n ** 12n + 1n; // up to 3 ETH, odd wei amounts
      if (!viaPool) r = await tx(who, AG, V.agentsV3.buyData(id, 0, dl), eth);
      else if (rand() < 0.5) r = await routerSwap(who, tokens[n], true, -eth, eth);
      else {
        const want = await V.agentsV3.quoteBuy(id, eth);
        if (want > 1n) r = await routerSwap(who, tokens[n], true, want / 2n, eth);
      }
    } else {
      const held = await bal(tokens[n], who);
      if (!held) continue;
      const amount = rand() < 0.2 ? held : (held * BigInt(Math.floor(rand() * 1000) + 1)) / 1000n;
      if (!viaPool) r = await tx(who, AG, V.agentsV3.sellData(id, amount, 0, dl));
      else if (rand() < 0.5) r = await routerSwap(who, tokens[n], false, -amount);
      else {
        const can = await V.agentsV3.quoteSell(id, amount);
        if (can > 1n) r = await routerSwap(who, tokens[n], false, can / 2n);
      }
    }
    if (r && r.status !== "0x1") failed++;
    if (i % 40 === 39) await solvent(`after ${i + 1} random trades`, ids);
  }
  ok(failed === 0, `every random trade succeeded (${failed} failed)`);
  // Everyone sells everything back: every sell is paid, and each pool returns to its start price.
  const count = (await V.agentsV3.list(0, 10)).length;
  for (const [n, id] of ids.entries()) {
    for (const who of [...traders, alice]) {
      const held = await bal(tokens[n], who);
      if (held) {
        const r = await tx(who, AG, V.agentsV3.sellData(id, held, 0, await deadline()));
        if (r.status !== "0x1") ok(false, `final sell of agent ${id} by ${who} succeeds`);
      }
    }
  }
  await solvent("after everyone sold", ids);
  const left = await Promise.all([0, 2, 3].map((i) => V.agentsV3.at(i)));
  ok(left.every((a) => START_RESERVE - a.tokenReserve < 10n ** 9n && a.ethReserve < 10_000n), `Atlas, Cobalt and Drift: back at the start (${left.map((a) => `${START_RESERVE - a.tokenReserve} base units, ${a.ethReserve} wei`).join("; ")})`);
  ok(count === 4, "four agents");
}

/* ----- listing ----- */
{
  const all = await V.agentsV3.list(0, 10);
  ok(all.length === 4 && all.map((a) => a.symbol).join() === "ATLAS,BCN,COB,DRIFT" && all.map((a) => a.id).join() === "0,1,2,3", "agentsFrom lists every agent in order");
  ok(all.every((a, i) => a.poolId === V.agentsV3.poolId(a.token) && a.sqrtPriceX96 > 0n) && all[0].identity === E.id, "agentsFrom carries each pool id, price and current identity");
  ok((await V.agentsV3.list(2, 2n ** 256n - 1n)).length === 2 && (await V.agentsV3.list(9, 5)).length === 0, "agentsFrom pages without overflow");
  ok((await V.agentsV3.bySymbol("COB")) === 2 && (await V.agentsV3.bySymbol("NONE")) === null, "lookup by ticker");
}

/* ----- Uniswap's protocol fee switched on: trades, tax and solvency still hold ----- */
{
  // The pool manager's owner can name a protocol fee controller (storage slot 2), which may set a fee of up
  // to 0.1% per direction on any pool. The launchpad cannot stop it, so its pools must keep working with it.
  await c.rpc("anvil_setStorageAt", [PM, "0x2", "0x" + word(relayer)]);
  const a = await V.agentsV3.at(1); // Beacon, 5% tax
  const tok = a.token;
  const T = BigInt(a.taxBps);
  const keyWords = word(0) + word(tok) + word(0) + word((60).toString(16)) + word(AG);
  const setFee = (f) => "0x" + V.toHex(V.selector("setProtocolFee((address,address,uint24,int24,address),uint24)")) + keyWords + word(f.toString(16));
  await succeeds("the protocol fee controller sets 0.1% each way on Beacon's pool", relayer, PM, setFee(1000 + (1000 << 12)));
  const accrued = async () => (await callDecode(PM, "protocolFeesAccrued(address)", ["address"], [V.ETH], ["uint256"]))[0];
  const accruedTok = async () => (await callDecode(PM, "protocolFeesAccrued(address)", ["address"], [tok], ["uint256"]))[0];
  const check = async (label) => {
    const list = await Promise.all([0, 1, 2, 3].map((i) => V.agentsV3.at(i)));
    const tf = await totalFees();
    const sumEth = list.reduce((s, x) => s + x.ethReserve, 0n);
    const pmEth = await ethBal(PM);
    const pf = await accrued();
    ok((await ethBal(AG)) === 0n && (await claims()) === tf && pmEth + 40n >= sumEth + tf + pf && pmEth <= sumEth + tf + pf + 100_000n, `solvent with the protocol fee (${label}): claims = tax owed, pool manager ETH covers positions, tax and ${pf} wei of protocol fee`);
  };
  // Through the launchpad: the quotes include the protocol fee, and the tax is still exactly 5%.
  const X = E18 / 2n;
  const q = await V.agentsV3.quoteBuy(1, X);
  const rb = await succeeds("a taxed buy with the protocol fee on", bob, AG, V.agentsV3.buyData(1, q, await deadline()), X);
  const tb = tradeLog(rb);
  ok(tb.tokens === q && tb.fee === (X * T) / BPS, `the buy gets quoteBuy's ${q} tokens and pays the 5% tax`);
  ok((await accrued()) > 0n, "the pool manager took its protocol fee in ETH");
  const half = (await bal(tok, bob)) / 2n;
  const qs = await V.agentsV3.quoteSell(1, half);
  const rs = await succeeds("a taxed sell with the protocol fee on", bob, AG, V.agentsV3.sellData(1, half, qs, await deadline()));
  const ts = tradeLog(rs);
  ok(ts.eth === qs && ts.fee === ((ts.eth + ts.fee) * T) / BPS, "the sell pays quoteSell's ETH and the 5% tax of the pool's payout");
  ok((await accruedTok()) > 0n, "and its protocol fee in tokens");
  await check("launchpad trades");
  // Directly in the pool, all four modes.
  for (const who of [dave, erin]) await approveRouter(who, tok);
  const Y = E18 / 5n;
  const r1 = await routerSwap(dave, tok, true, -Y, Y);
  const want = (await V.agentsV3.quoteBuy(1, Y)) / 3n;
  const r2 = await routerSwap(erin, tok, true, want, Y);
  const g = (await bal(tok, dave)) / 2n;
  const r3 = await routerSwap(dave, tok, false, -g);
  const can = (await V.agentsV3.quoteSell(1, (await bal(tok, erin)) / 2n)) / 2n;
  const r4 = await routerSwap(erin, tok, false, can);
  ok([r1, r2, r3, r4].every((r) => r.status === "0x1"), "router swaps in all four modes succeed with the protocol fee on");
  const hooked = [r1, r2, r3, r4].map(tradeLog);
  ok(hooked.every((t) => t && t.fee > 0n), "the hook charged its tax on each of them");
  await check("router trades");
  // Everyone sells everything back.
  for (const who of [bob, dave, erin, alice, carol, relayer]) {
    const held = await bal(tok, who);
    if (held) {
      const r = await tx(who, AG, V.agentsV3.sellData(1, held, 0, await deadline()));
      if (r.status !== "0x1") ok(false, `final sell of Beacon by ${who} succeeds`);
    }
  }
  await check("after everyone sold Beacon");
  await succeeds("the protocol fee is switched off again", relayer, PM, setFee(0));
}

console.log(
  "  gas: " +
    Object.entries(GAS)
      .filter(([k]) => /^(launch|launch with a buy|taxed buy|taxed sell|router buy, exact in|router sell, exact in|collect to a wallet|collect to the treasury|post|picture change)$/.test(k))
      .map(([k, v]) => `${k} ${v.toLocaleString("en-US")}`)
      .join(", "),
);
if (failures) {
  console.error(`${failures} of ${failures + passes} checks failed.`);
  process.exit(1);
}
console.log(`All ${passes} checks passed.`);
process.exit(0);
