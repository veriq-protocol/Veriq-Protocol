// VeriqAgentsV4 (version 4 of the agent launchpad, the one the site launches with: version 3 plus a 1%
// platform fee) on a local anvil chain with the real Uniswap v4 PoolManager: its code, read from Robinhood
// Chain, is installed at its real address (contracts/test/vectors/uniswap-v4-pool-manager.json), and the
// launchpad is deployed through the deployment proxy with the salt the build mines, so it carries its hook
// flags. The platform fee recipient is a test account.
//   node contracts/test/agents-v4.test.mjs          → mock verifier (fast, logic only)
//   node contracts/test/agents-v4.test.mjs --real   → MLDSA44Verifier with real ML-DSA-44 signatures
// Trades are made both through the launchpad (buy, sell) and directly in the pool through a test router,
// in all four swap modes (exact ETH in, exact tokens out, exact tokens in, exact ETH out), and the cut (the
// creator tax plus the platform fee) and its split are checked in each. Collecting the platform fee and
// handing its recipient role on are checked too. The browser bundle's digests, pool constants and ABI code
// (src/lib/core.js, `agents`) are checked against the contract.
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

const coreFile = path.join(here, ".core.agents-v4.test.mjs");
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
        return swapTo(token, zeroForOne, amountSpecified, 0);
    }
    // With a price limit (0 for none), as a router that stops a swap at a price does.
    function swapTo(address token, bool zeroForOne, int256 amountSpecified, uint160 limit) public payable returns (int256 delta) {
        delta = abi.decode(pm.unlock(abi.encode(msg.sender, token, zeroForOne, amountSpecified, limit)), (int256));
        uint256 left = address(this).balance;
        if (left > 0) { (bool ok,) = msg.sender.call{value: left}(""); require(ok, "refund"); }
    }
    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        require(msg.sender == address(pm), "pm");
        (address user, address token, bool z, int256 amt, uint160 lim) = abi.decode(data, (address, address, bool, int256, uint160));
        if (lim == 0) lim = z ? 4295128740 : 1461446703485210103287273052203988822378723970341;
        int256 d = pm.swap(PoolKey(address(0), token, 0, 60, hooks), SwapParams(z, amt, lim), "");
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
    function doCall(bytes calldata data) external {
        (bool ok, bytes memory ret) = address(agents).call(data);
        if (!ok) { assembly { revert(add(ret, 32), mload(ret)) } }
    }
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
// The platform fee recipient, and the wallet it hands the role to: two more test wallets (impersonated).
const [PLATFORM, PLATFORM2] = ["0x00000000000000000000000000000000000fee01", "0x00000000000000000000000000000000000fee02"];
for (const w of [PLATFORM, PLATFORM2]) {
  await c.rpc("anvil_impersonateAccount", [w]);
  await c.rpc("anvil_setBalance", [w, "0x" + (10n ** 21n).toString(16)]);
}
const V4 = artifact("VeriqAgentsV4");
const v4Init = (pm = PM, platform = PLATFORM) => V4.bytecode + word(verifier) + word(VAULT) + word(pm) + word(platform);
const newAgents = async () => {
  const init = v4Init();
  const { salt, address } = hookSalt(init, 0x20cc);
  const r = await c.send({ from: alice, to: FACTORY, data: salt + init.slice(2) });
  const code = await c.rpc("eth_getCode", [address, "latest"]);
  if (r.status !== "0x1" || code === "0x") throw new Error("launchpad deploy failed");
  return address;
};
const AG = await newAgents();
globalThis.window = { Site: { rpc: (method, params) => c.rpc(method, params) } };
V.deployments.contracts.agents = { address: AG };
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
const totalFees = async () => V.agents.totalFees();
const platformFees = async () => (await callDecode(AG, "platformFees()", [], [], ["uint256"]))[0];
// The platform fee: 1% of each buy and sell, on top of the creator tax. A trade's cut is taken at the two
// rates added together and split: the platform's part rounded down, the tax the rest.
const PF = 100n;
const split = (all, t) => {
  const platform = (all * PF) / (BigInt(t) + PF);
  return { platform, tax: all - platform };
};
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
// The same with a price limit (the router's swapTo).
const swapToData = (token, zeroForOne, amountSpecified, limit) =>
  V.calldata("swapTo(address,bool,uint256,uint256)", ["address", "bool", "uint256", "uint256"], [token, zeroForOne, BigInt.asUintN(256, BigInt(amountSpecified)), limit]).replace(
    V.toHex(V.selector("swapTo(address,bool,uint256,uint256)")),
    V.toHex(V.selector("swapTo(address,bool,int256,uint160)")),
  );
const approveRouter = (from, token) => tx(from, token, V.calldata("approve(address,uint256)", ["address", "uint256"], [ROUTER_ADDR, 2n ** 256n - 1n]));

const NONE = new Uint8Array();
const launchSig = (S, creator, name, symbol, profile, at = AG, { taxBps = 0, feeTo = V.ETH, image = NONE } = {}) =>
  S.sign(V.digests.agentLaunch({ chainId, agents: at, creator, identity: S.id, name, symbol, profile, taxBps, feeTo, image }));
const launchCall = (S, creator, { name, symbol, profile = "", minTokens = 0n, signer: K2 = S, at = AG, taxBps = 0, feeTo = V.ETH, image = NONE }) =>
  V.agents.launchData({
    name, symbol, profile, image, taxBps, feeTo, publicKey: S.publicKey, minTokens,
    signature: launchSig(K2, creator, name, symbol, profile, at, { taxBps, feeTo, image }),
  });
const actCall = async (S, id, kind, data, expiresAt, { key = S, nonce, identity, at = AG } = {}) => {
  const a = await V.agents.at(id);
  const digest = V.digests.agentAct({ chainId, agents: at, agentId: id, identity: identity ?? a.identity, kind, data, nonce: nonce ?? a.nonce, expiresAt });
  return V.agents.actData({ id, kind, data, expiresAt, publicKey: key.publicKey, signature: S.sign(digest) });
};
const deadline = async () => (await now()) + 600;
const tradeLog = (r) => {
  const l = r.logs.find((x) => x.topics[0] === V.topic(V.EVENTS.Trade) && x.address.toLowerCase() === AG);
  if (!l) return null;
  const [buy, eth, tokens, taxFee, ethReserve, tokenReserve] = V.decode(["bool", "uint256", "uint256", "uint256", "uint256", "uint256"], l.data);
  // The PlatformFee event just before the Trade: the platform's part of the cut (none on a launch buy).
  const pl = r.logs.find((x) => x.topics[0] === V.topic(V.EVENTS.PlatformFee) && x.address.toLowerCase() === AG);
  const platform = pl ? V.decode(["uint256"], pl.data)[0] : 0n;
  ok(!pl || BigInt(pl.topics[1]) === BigInt(l.topics[1]), "the PlatformFee event names the traded agent");
  return { id: Number(BigInt(l.topics[1])), trader: "0x" + l.topics[2].slice(26), buy, eth, tokens, fee: taxFee, platform, ethReserve, tokenReserve };
};
// Solvency: the launchpad holds no ETH between transactions, its claims on ETH in the pool manager are
// exactly the uncollected tax plus the uncollected platform fee, and the pool manager holds those plus the
// ETH of every agent's position.
async function solvent(label, ids) {
  const list = await Promise.all(ids.map((i) => V.agents.at(i)));
  const tf = await totalFees();
  const pf = await platformFees();
  const sumFees = list.reduce((s, a) => s + a.fees, 0n);
  const sumEth = list.reduce((s, a) => s + a.ethReserve, 0n);
  const pmEth = await ethBal(PM);
  const owed = tf + pf;
  const good = (await ethBal(AG)) === 0n && (await claims()) === owed && sumFees === tf && pmEth + 10n * BigInt(ids.length) >= sumEth + owed && pmEth <= sumEth + owed + 100_000n;
  ok(good, `solvent (${label}): launchpad ETH 0, claims ${owed} = tax ${tf} + platform fee ${pf}, pool manager ${pmEth} ≈ positions ${sumEth} + both`);
}

console.log(`Agent launchpad version 4 tests (${REAL ? "real ML-DSA-44 verifier" : "mock verifier"}, Uniswap v4 pool manager from Robinhood Chain)`);

/* ----- constants, pool maths and digests: browser == contract ----- */
{
  const u = async (sig, t = "uint256") => (await callDecode(AG, sig, [], [], [t]))[0];
  ok((await u("SUPPLY()")) === V.agents.SUPPLY && V.agents.SUPPLY === SUPPLY, "SUPPLY matches core.js");
  ok((await u("MAX_LAUNCH_BUY()")) === V.agents.MAX_LAUNCH_BUY, "MAX_LAUNCH_BUY matches core.js");
  for (const [sig, key] of [["MAX_NAME()", "MAX_NAME"], ["MAX_SYMBOL()", "MAX_SYMBOL"], ["MAX_PROFILE()", "MAX_PROFILE"], ["MAX_POST()", "MAX_POST"], ["MAX_WINDOW()", "MAX_WINDOW"]])
    ok(Number(await u(sig)) === V.agents[key], `${key} matches core.js`);
  for (const [sig, kind] of [["POST()", "POST"], ["PROFILE()", "PROFILE"], ["KEY()", "KEY"], ["FEE_TO()", "FEE_TO"], ["IMAGE()", "IMAGE"]])
    ok(Number(await u(sig)) === V.agents.KIND[kind], `${kind} kind matches core.js`);
  ok(Number(await u("MAX_TAX_BPS()")) === 1000 && Number(await u("MAX_IMAGE()")) === V.agents.MAX_IMAGE && (await u("BPS()")) === 10000n, "MAX_TAX_BPS, MAX_IMAGE and BPS");
  ok((await u("PLATFORM_FEE_BPS()")) === PF && V.agents.PLATFORM_FEE_BPS === 100 && V.PLATFORM_FEE_BPS === 100 && V.agentsV3.PLATFORM_FEE_BPS === 0 && V.agentsV2.PLATFORM_FEE_BPS === 0, "PLATFORM_FEE_BPS is 1% and matches core.js (versions 2 and 3 have none)");
  ok(V.agents.cut(500) === 600 && V.agents.cut(0) === 100 && V.agentsV3.cut(500) === 500, "core.js cut(): the creator tax plus the platform fee");
  const sp = V.agents.split(E18, 500);
  ok(sp.all === (E18 * 6n) / 100n && sp.platform === E18 / 100n && sp.tax === E18 / 20n, "core.js split(): a 1 ETH trade at 5% tax leaves 0.05 ETH tax and 0.01 ETH platform fee");
  const [pft] = await callDecode(AG, "platformFeeTo()", [], [], ["address"]);
  const [pend] = await callDecode(AG, "pendingPlatformFeeTo()", [], [], ["address"]);
  ok(pft === PLATFORM && pend === V.ETH && (await platformFees()) === 0n, "platformFeeTo is the constructor's; no offer and no platform fee at the start");
  const p0 = await V.agents.platform();
  ok(p0.to === PLATFORM && p0.pending === null && p0.owed === 0n, "core.js platform() reads the same");
  const set = await c.rpc("eth_getLogs", [{ address: AG, fromBlock: "0x0", toBlock: "latest", topics: [V.topic(V.EVENTS.PlatformFeeToChanged)] }]);
  ok(set.length === 1 && BigInt(set[0].topics[1]) === 0n && "0x" + set[0].topics[2].slice(26) === PLATFORM, "the constructor logged PlatformFeeToChanged(0, recipient)");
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
  ok((await V.agents.count()) === 0 && (await totalFees()) === 0n, "no agents and no fees at the start");
  await reverts("agentAt of an unknown agent", alice, AG, V.calldata("agentAt(uint256)", ["uint256"], [0]), "UnknownAgent");
}

/* ----- deployment checks ----- */
{
  // Deployed straight from a wallet, the address is not a hook address.
  const r = await tx(alice, null, v4Init());
  ok(r.status === "0x0", "deployed at an address without the hook flags, the constructor reverts (BadHookAddress)");
  const err = await revertData(alice, null, v4Init());
  ok(err && err.startsWith("0x" + sel("BadHookAddress")), "and the error is BadHookAddress");
  const noPm = await revertData(alice, null, v4Init("0x000000000000000000000000000000000000dEaD"));
  ok(noPm && noPm.startsWith("0x" + sel("NoCode")), "a pool manager address without code is refused (NoCode)");
  // A sender whose first contract lands on a hook address (only simulated with eth_call, which needs no
  // key), to read the constructor's own checks of the platform fee recipient.
  let from = null;
  for (let i = 0; !from; i++) {
    const cand = "0x" + V.toHex(V.keccak(V.utf8("hook deployer " + i))).slice(0, 40);
    const h = V.keccak(V.fromHex("0xd694" + cand.slice(2) + "80"));
    if ((((h[30] << 8) | h[31]) & 0x3fff) === 0x20cc) from = cand;
  }
  const created = "0x" + V.toHex(V.keccak(V.fromHex("0xd694" + from.slice(2) + "80"))).slice(24);
  const out = await c.rpc("eth_call", [{ from, data: v4Init(), gas: "0x5f5e100" }, "latest"]);
  ok(out.length > 40_000, "deployed at a hook address with a good recipient, the constructor succeeds");
  for (const [label, who] of [["the zero address", V.ETH], ["the vault", VAULT], ["the pool manager", PM], ["the launchpad itself", created]]) {
    const e2 = await revertData(from, null, v4Init(PM, who));
    ok(e2 && e2.startsWith("0x" + sel("BadFeeTo")), `${label} as platform fee recipient is refused (BadFeeTo)`);
  }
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
  poolA = V.agents.poolId(tokenA);
  ok(opened && BigInt(opened.topics[1]) === 0n && opened.topics[2] === poolA && V.decode(["address"], opened.data)[0] === tokenA, "PoolOpened: agent 0, its pool id (= core.js poolId), its token");
  const init = r.logs.find((l) => l.address.toLowerCase() === PM && l.topics[1] === poolA);
  ok(!!init, "the pool manager logged the pool's Initialize under the same id");
  ok((await callDecode(AG, "poolIdOf(uint256)", ["uint256"], [0], ["bytes32"]))[0] === poolA, "poolIdOf(0)");
  const [k0, k1, kf, ks, kh] = await callDecode(AG, "poolKeyOf(uint256)", ["uint256"], [0], ["address", "address", "uint256", "uint256", "address"]);
  ok(k0 === V.ETH && k1 === tokenA && kf === 0n && ks === 60n && kh === AG, "poolKeyOf(0): ETH, the token, no LP fee, spacing 60, the launchpad as hook");
  const s = await poolState(poolA);
  ok(s.sqrtPriceX96 === P.sqrtPriceStart && s.tick === P.startTick && s.liquidity === 0n, `the pool starts at the start price, tick ${s.tick}, no liquidity in range yet`);
  ok((await bal(tokenA, PM)) === DEPOSIT && (await bal(tokenA, AG)) === SUPPLY - DEPOSIT, "the pool manager holds the position's tokens; 21,584 base units stay in the launchpad");
  const a = await V.agents.at(0);
  ok(a.token === tokenA && a.creator === alice && a.identity === A.id && a.nonce === 0 && a.name === "Atlas Agent" && a.symbol === "ATLAS" && a.profile === PROFILE, "agentAt(0) fields");
  ok(a.ethReserve === 0n && a.tokenReserve === START_RESERVE && a.sqrtPriceX96 === P.sqrtPriceStart && a.poolId === poolA, "agentAt(0) pool: 0 ETH, the whole position, the start price, the pool id");
  ok(a.taxBps === 0 && a.feeTo === V.ETH && a.image === V.ETH && a.fees === 0n, "agentAt(0): no tax, no picture, no fees");
  const p = await V.agents.pool(0);
  ok(p.sqrtPriceX96 === P.sqrtPriceStart && p.ethReserve === 0n && p.tokenReserve === START_RESERVE, "poolOf(0)");
  const meta = await V.erc20.meta(tokenA);
  ok(meta.name === "Atlas Agent" && meta.symbol === "ATLAS" && meta.decimals === 18, "token name, ticker and 18 decimals");
  ok((await callDecode(tokenA, "agents()", [], [], ["address"]))[0] === AG, "token.agents() is the launchpad");
  ok((await V.agents.poolOpened(0))?.poolId === poolA, "core.js poolOpened() reads the PoolOpened log");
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
  const b = await V.agents.at(1);
  const got = await bal(b.token, bob);
  const t = tradeLog(r);
  ok(t && t.id === 1 && t.buy && t.trader === bob && t.eth === ethIn && t.tokens === got && t.fee === 0n, "Trade event: the launch buy, no tax");
  ok(got <= SUPPLY / 10n && near(got, est), `the creator got just under 10% (${got}), as core.js estimates (${est})`);
  ok(b.fees === 0n && (await totalFees()) === 0n && (await platformFees()) === 0n && t.platform === 0n, "the launch buy paid no tax and no platform fee");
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
  const b0 = await V.agents.at(id);
  await reverts("buy with no ETH", carol, AG, V.agents.buyData(id, 0, dl), "ZeroAmount");
  await reverts("buy of an unknown agent", carol, AG, V.agents.buyData(9, 0, dl), "UnknownAgent", E18);
  await reverts("buy after the deadline", carol, AG, V.agents.buyData(id, 0, (await now()) - 1), "Expired", E18);
  const q = await V.agents.quoteBuy(id, E18);
  const est = V.agents.quote.buy(b0.ethReserve, b0.tokenReserve, E18, V.agents.cut(500));
  ok(q > 0n && near(q, est), `quoteBuy (${q}) is the swap; core.js estimates it (${est})`);
  await reverts("buy with a minimum above the quote", carol, AG, V.agents.buyData(id, q + 1n, dl), "Slippage", E18);
  const before = await ethBal(carol);
  const r = await succeeds("carol buys Beacon with 1 ETH (5% tax, 1% platform fee)", carol, AG, V.agents.buyData(id, q, dl), E18);
  GAS["taxed buy"] = Number.parseInt(r.gasUsed, 16);
  ok((await bal(b0.token, carol)) === q, "carol received exactly the quote");
  ok(before - (await ethBal(carol)) - fee(r) === E18, "carol paid 1 ETH");
  const t = tradeLog(r);
  ok(t && t.buy && t.trader === carol && t.eth === E18 && t.tokens === q && t.fee === E18 / 20n && t.platform === E18 / 100n, "Trade event: 1 ETH paid, 0.05 ETH of it tax; PlatformFee: 0.01 ETH");
  const b1 = await V.agents.at(id);
  ok(b1.fees === E18 / 20n && (await totalFees()) === E18 / 20n && (await platformFees()) === E18 / 100n, "the tax is owed to Beacon and the platform fee to its recipient");
  ok((await claims()) === (E18 * 6n) / 100n, "both are held as claims on ETH in the pool manager");
  ok(b1.ethReserve - b0.ethReserve >= (E18 * 94n) / 100n - 10n && b1.ethReserve - b0.ethReserve <= (E18 * 94n) / 100n, "0.94 ETH went into the position");
  ok(t.ethReserve === b1.ethReserve && t.tokenReserve === b1.tokenReserve, "the Trade event carries the position after the trade");
  // Selling.
  const held = await bal(b0.token, carol);
  const half = held / 2n;
  await reverts("sell of zero", carol, AG, V.agents.sellData(id, 0, 0, dl), "ZeroAmount");
  await reverts("sell after the deadline", carol, AG, V.agents.sellData(id, half, 0, (await now()) - 1), "Expired");
  const qs = await V.agents.quoteSell(id, half);
  const ests = V.agents.quote.sell(b1.ethReserve, b1.tokenReserve, half, V.agents.cut(500));
  ok(qs > 0n && near(qs, ests), `quoteSell (${qs}) is the swap after the tax and platform fee; core.js estimates it (${ests})`);
  await reverts("sell with a minimum above the quote", carol, AG, V.agents.sellData(id, half, qs + 1n, dl), "Slippage");
  await reverts("sell more than the pool has sold", carol, AG, V.agents.sellData(id, START_RESERVE, 0, dl), "InsufficientTokens");
  await reverts("quoteSell above what the pool has sold", carol, AG, V.calldata("quoteSell(uint256,uint256)", ["uint256", "uint256"], [id, START_RESERVE]), "InsufficientTokens");
  await reverts("sell by a wallet with no tokens (cannot take carol's)", dave, AG, V.agents.sellData(id, half, 0, dl), "InsufficientBalance");
  const eb = await ethBal(carol);
  const rs = await succeeds("carol sells half her Beacon, no approval", carol, AG, V.agents.sellData(id, half, qs, dl));
  GAS["taxed sell"] = Number.parseInt(rs.gasUsed, 16);
  ok((await ethBal(carol)) - eb + fee(rs) === qs, "carol received exactly the quote");
  const ts = tradeLog(rs);
  {
    const gross = qs + ts.fee + ts.platform;
    const want = split((gross * 600n) / BPS, 500n);
    ok(ts && !ts.buy && ts.eth === qs && ts.tokens === half && ts.fee === want.tax && ts.platform === want.platform, `Trade event: the sell's cut is 6% of what the pool paid: tax ${ts?.fee}, platform fee ${ts?.platform}`);
  }
  ok((await bal(b0.token, carol)) === held - half, "carol's tokens went down by what she sold");
  ok((await claims()) === (await totalFees()) + (await platformFees()) && (await totalFees()) === E18 / 20n + ts.fee && (await platformFees()) === E18 / 100n + ts.platform, "both taxes and both platform fees are owed and held as claims");
  // Round trip: buying and selling straight back never returns more ETH than was paid.
  const e0 = await bal(b0.token, erin);
  await succeeds("erin buys 0.3 ETH of Atlas (no tax, 1% platform fee)", erin, AG, V.agents.buyData(0, 0, dl), (3n * E18) / 10n);
  const got = (await bal(tokenA, erin)) - e0;
  const back = await V.agents.quoteSell(0, got);
  const net = (3n * E18 * 9801n) / 100_000n; // 0.3 ETH less 1% on the way in and 1% on the way out
  ok(back <= net + 1n && back > net - 1000n, `round trip returns the ETH paid less the platform fee twice and rounding (${net - back} wei)`);
  await succeeds("erin sells it all back", erin, AG, V.agents.sellData(0, got, back, dl));
  const a0 = await V.agents.at(0);
  ok(START_RESERVE - a0.tokenReserve < 10n ** 9n && a0.ethReserve < 1000n, `Atlas is back at the start: ${START_RESERVE - a0.tokenReserve} base units of tokens and ${a0.ethReserve} wei from it`);
  await solvent("after trades through the launchpad", [0, 1]);
}

/* ----- trading directly in the pool (any router): the hook charges the tax and the platform fee in all four swap modes ----- */
{
  const id = 1;
  const tok = (await V.agents.at(id)).token;
  await approveRouter(dave, tok);
  const T = 500n;
  const CUT = T + PF; // the whole cut: 6%
  const taken = async (f0, p0) => ({ tax: (await totalFees()) - f0, platform: (await platformFees()) - p0 });
  // 1. Exact ETH in (a buy): the tax is t of the ETH paid; the pool swaps the rest. Same tokens as quoteBuy.
  {
    const X = (7n * E18) / 10n;
    const q = await V.agents.quoteBuy(id, X);
    const f0 = await totalFees();
    const p0 = await platformFees();
    const eb = await ethBal(dave);
    const tb = await bal(tok, dave);
    const r = await routerSwap(dave, tok, true, -X, X);
    ok(r.status === "0x1", "router: exact ETH in (buy) succeeds");
    GAS["router buy, exact in"] = Number.parseInt(r.gasUsed, 16);
    const paid = eb - (await ethBal(dave)) - fee(r);
    const got = (await bal(tok, dave)) - tb;
    const k = await taken(f0, p0);
    const want = split((X * CUT) / BPS, T);
    ok(paid === X && k.tax === want.tax && k.platform === want.platform && got === q, `exact ETH in: paid ${paid}, tax ${k.tax} = 5%, platform fee ${k.platform} = 1%, tokens = quoteBuy`);
    const t = tradeLog(r);
    ok(t && t.buy && t.trader === ROUTER_ADDR && t.eth === X && t.tokens === got && t.fee === k.tax && t.platform === k.platform, "the hook logs the trade (trader: the router) and its platform fee");
  }
  // 2. Exact tokens out (a buy): the pool takes C ETH; the tax is t of everything paid, C + tax.
  {
    const Y = 1_000_000n * E18;
    const f0 = await totalFees();
    const p0 = await platformFees();
    const eb = await ethBal(dave);
    const tb = await bal(tok, dave);
    const pe = await ethBal(PM);
    const r = await routerSwap(dave, tok, true, Y, 2n * E18);
    ok(r.status === "0x1", "router: exact tokens out (buy) succeeds");
    const paid = eb - (await ethBal(dave)) - fee(r);
    const got = (await bal(tok, dave)) - tb;
    const k = await taken(f0, p0);
    const all = k.tax + k.platform;
    const poolIn = (await ethBal(PM)) - pe - all;
    const want = split(ceilDiv(poolIn * CUT, BPS - CUT), T);
    ok(got === Y && paid === poolIn + all && k.tax === want.tax && k.platform === want.platform, `exact tokens out: got ${got}, pool took ${poolIn}, tax ${k.tax} and platform fee ${k.platform} of ${paid}`);
    ok(all * BPS <= paid * CUT + BPS && all * BPS >= paid * CUT - BPS, "the cut is 6% of the total paid, to the wei");
    ok(tradeLog(r).platform === k.platform, "the PlatformFee event carries it");
  }
  // 3. Exact tokens in (a sell): the tax is t of the ETH the pool pays out. Same ETH as quoteSell.
  {
    const G = (await bal(tok, dave)) / 3n;
    const q = await V.agents.quoteSell(id, G);
    const f0 = await totalFees();
    const p0 = await platformFees();
    const eb = await ethBal(dave);
    const tb = await bal(tok, dave);
    const r = await routerSwap(dave, tok, false, -G);
    ok(r.status === "0x1", "router: exact tokens in (sell) succeeds");
    GAS["router sell, exact in"] = Number.parseInt(r.gasUsed, 16);
    const got = (await ethBal(dave)) - eb + fee(r);
    const k = await taken(f0, p0);
    const want = split(((got + k.tax + k.platform) * CUT) / BPS, T);
    ok(tb - (await bal(tok, dave)) === G && got === q && k.tax === want.tax && k.platform === want.platform, `exact tokens in: sold ${G}, got ${got} = quoteSell, tax ${k.tax} and platform fee ${k.platform}: 6% of the pool's payout`);
    const t = tradeLog(r);
    ok(t && !t.buy && t.eth === got && t.tokens === G && t.fee === k.tax && t.platform === k.platform, "the hook logs the sell and its platform fee");
  }
  // 4. Exact ETH out (a sell): the trader gets exactly Y; the pool pays Y + tax, the tax being t of that.
  {
    const Y = E18 / 10n;
    const f0 = await totalFees();
    const p0 = await platformFees();
    const eb = await ethBal(dave);
    const tb = await bal(tok, dave);
    const r = await routerSwap(dave, tok, false, Y);
    ok(r.status === "0x1", "router: exact ETH out (sell) succeeds");
    const got = (await ethBal(dave)) - eb + fee(r);
    const sold = tb - (await bal(tok, dave));
    const k = await taken(f0, p0);
    const all = k.tax + k.platform;
    const want = split(ceilDiv(Y * CUT, BPS - CUT), T);
    ok(got === Y && k.tax === want.tax && k.platform === want.platform && sold > 0n, `exact ETH out: got exactly ${got}, tax ${k.tax}, platform fee ${k.platform}, sold ${sold} tokens`);
    ok(all * BPS <= (Y + all) * CUT + BPS && all * BPS >= (Y + all) * CUT - BPS, "the cut is 6% of what the pool paid, to the wei");
  }
  await solvent("after trades in the pool", [0, 1]);
  // An agent with no creator tax: the hook takes the platform fee alone.
  {
    await approveRouter(dave, tokenA);
    const f0 = await totalFees();
    const p0 = await platformFees();
    const r1 = await routerSwap(dave, tokenA, true, -(E18 / 5n), E18 / 5n);
    const p1 = await platformFees();
    const held = await bal(tokenA, dave);
    const r2 = await routerSwap(dave, tokenA, false, -held);
    const t2 = tradeLog(r2);
    ok(r1.status === "0x1" && r2.status === "0x1" && (await totalFees()) === f0, "no creator tax: a buy and a sell in the pool pay no tax");
    ok(p1 - p0 === E18 / 500n && (await platformFees()) - p1 === ((t2.eth + t2.platform) * PF) / BPS && t2.fee === 0n, "but each pays the 1% platform fee");
  }
  // A sell for exact ETH that the pool cannot pay (nothing sold yet) reverts instead of charging the tax.
  {
    await succeeds("launch Cobalt (10% tax, no buy)", erin, AG, launchCall(C, erin, { name: "Cobalt", symbol: "COB", taxBps: 1000 }));
    const cob = (await V.agents.at(2)).token;
    const err = await revertData(dave, ROUTER_ADDR, V.calldata("swap(address,bool,uint256)", ["address", "bool", "uint256"], [cob, false, E18]).replace(V.toHex(V.selector("swap(address,bool,uint256)")), V.toHex(V.selector("swap(address,bool,int256)"))));
    ok(err !== null && err.includes(sel("InsufficientTokens")), "an exact-ETH-out sell the pool cannot fill reverts (the hook's InsufficientTokens)");
  }
  // A swap that a router's price limit stops before it fills: the cut on a specified ETH amount is taken on
  // the whole amount, so the hook refuses the partial fill instead of charging it (version 4).
  {
    const s = await poolState(poolA);
    const below = s.sqrtPriceX96 - s.sqrtPriceX96 / 10000n; // a buy lowers the price
    const above = s.sqrtPriceX96 + s.sqrtPriceX96 / 10000n; // a sell raises it
    const e1 = await revertData(dave, ROUTER_ADDR, swapToData(tokenA, true, -(5n * E18), below), 5n * E18);
    ok(e1 !== null && e1.includes(sel("TooLarge")), "an exact-ETH-in buy stopped by its price limit reverts (TooLarge) instead of paying the cut on all of it");
    const e2 = await revertData(dave, ROUTER_ADDR, swapToData(tokenA, false, E18 / 2n, above));
    ok(e2 !== null && e2.includes(sel("InsufficientTokens")), "an exact-ETH-out sell stopped by its price limit reverts (InsufficientTokens)");
    const e3 = await revertData(dave, ROUTER_ADDR, swapToData(tokenA, true, -(E18 / 100n), s.sqrtPriceX96 / 2n), E18 / 100n);
    ok(e3 === null, "a buy whose price limit is not reached fills as before");
    const e4 = await revertData(dave, ROUTER_ADDR, swapToData(tokenA, true, (10n ** 18n) * 1000n, below), 5n * E18);
    ok(e4 === null, "an exact-tokens-out buy stopped by its price limit still fills in part (its cut is on the ETH it swapped)");
  }
}

/* ----- collecting the tax ----- */
{
  // Beacon: no recipient wallet → anyone pays its tax into its treasury in the vault.
  const owed = (await V.agents.at(1)).fees;
  const vb = await ethBal(VAULT);
  const cl = await claims();
  const r = await succeeds("anyone collects Beacon's tax into its treasury", relayer, AG, V.agents.collectData(1));
  GAS["collect to the treasury"] = Number.parseInt(r.gasUsed, 16);
  ok((await ethBal(VAULT)) - vb === owed && cl - (await claims()) === owed && (await V.agents.at(1)).fees === 0n, "the vault received it and the claim was burned");
  const [bal1] = await callDecode(VAULT, "balanceOf(bytes32,address)", ["bytes32", "address"], [B.id, V.ETH], ["uint256"]);
  ok(bal1 === owed, "the treasury is Beacon's identity");
  await reverts("collect with nothing owed", relayer, AG, V.agents.collectData(1), "ZeroAmount");
  // An agent with a recipient wallet: only that wallet collects, and it gets the ETH.
  await succeeds("launch Drift (2.5% tax, fees to carol)", erin, AG, launchCall(D, erin, { name: "Drift", symbol: "DRIFT", taxBps: 250, feeTo: carol }));
  await succeeds("bob buys Drift", bob, AG, V.agents.buyData(3, 0, await deadline()), E18);
  const due = (await V.agents.at(3)).fees;
  ok(due === (E18 * 250n) / BPS, "Drift owes 2.5% of 1 ETH");
  await reverts("someone else collects Drift's tax", bob, AG, V.agents.collectData(3), "NotFeeRecipient");
  const cb = await ethBal(carol);
  const rc = await succeeds("carol collects Drift's tax", carol, AG, V.agents.collectData(3));
  GAS["collect to a wallet"] = Number.parseInt(rc.gasUsed, 16);
  ok((await ethBal(carol)) - cb + fee(rc) === due, "carol received it");
  const payouts = await V.agents.feePayouts(3);
  ok(payouts.length === 1 && payouts[0].to === carol && payouts[0].amount === due, "core.js feePayouts() reads it");
  await solvent("after collecting", [0, 1, 2, 3]);
}

/* ----- signed acts (the same as version 2) ----- */
{
  const t0 = await now();
  const Pk = V.agents.KIND.POST;
  const text = "Daily summary from the pool. Signed with ML-DSA-44.";
  await reverts("post by Atlas with Beacon's key", relayer, AG, await actCall(B, 0, Pk, text, t0 + 600), "WrongKey");
  await reverts("post with an expired signature", relayer, AG, await actCall(A, 0, Pk, text, t0 - 1), "Expired");
  await reverts("post with a 2-day window", relayer, AG, await actCall(A, 0, Pk, text, t0 + 2 * DAY), "BadWindow");
  await reverts("act of an unknown kind", relayer, AG, await actCall(A, 0, 5, "x", t0 + 600), "UnknownKind");
  const call = await actCall(A, 0, Pk, text, t0 + 600);
  const r = await succeeds("a relayer submits Atlas's signed post", relayer, AG, call);
  GAS.post = Number.parseInt(r.gasUsed, 16);
  const posts = await V.agents.posts(0);
  ok(posts.length === 1 && posts[0].text === text && posts[0].nonce === 0, "core.js posts() reads the post");
  await reverts("the same post again", relayer, AG, call, "InvalidSignature");
  await succeeds("Atlas changes its profile", relayer, AG, await actCall(A, 0, V.agents.KIND.PROFILE, "New profile.", t0 + 600));
  ok((await V.agents.at(0)).profile === "New profile.", "the profile changed");
  await reverts("key change to an identity another agent uses", relayer, AG, await actCall(A, 0, V.agents.KIND.KEY, V.fromHex(B.id), t0 + 600), "IdentityInUse");
  await succeeds("Atlas moves to key E", relayer, AG, await actCall(A, 0, V.agents.KIND.KEY, V.fromHex(E.id), t0 + 600));
  ok((await V.agents.at(0)).identity === E.id && (await V.agents.byIdentity(A.id)) === 0, "the new and the earlier identity both point to Atlas");
  await reverts("the old key cannot post any more", relayer, AG, await actCall(A, 0, Pk, "old key", t0 + 600, { identity: A.id }), "WrongKey");
  // Fee recipient: Drift's key moves its tax from carol to its treasury; tax not yet collected follows.
  await succeeds("bob buys Drift again", bob, AG, V.agents.buyData(3, 0, await deadline()), E18);
  await reverts("fee recipient change to the pool manager", relayer, AG, await actCall(D, 3, V.agents.KIND.FEE_TO, V.fromHex(PM), t0 + 600), "BadFeeTo");
  await succeeds("Drift moves its tax to its treasury", relayer, AG, await actCall(D, 3, V.agents.KIND.FEE_TO, V.agents.feeToData(null), t0 + 600));
  ok((await V.agents.feeToChanges(3)).length === 1 && (await V.agents.at(3)).feeTo === V.ETH, "core.js feeToChanges() and the new recipient");
  {
    const owed = (await V.agents.at(3)).fees;
    const cb = await ethBal(carol);
    const vb = await ethBal(VAULT);
    const r = await succeeds("carol calls collect for Drift: it pays Drift's treasury, not her", carol, AG, V.agents.collectData(3));
    ok(owed > 0n && (await ethBal(VAULT)) - vb === owed && cb - (await ethBal(carol)) === fee(r), "the tax went to the vault; carol only paid gas");
  }
  // Picture.
  const png = V.concat(V.fromHex("89504e470d0a1a0a"), new Uint8Array(300).fill(9));
  const ri = await succeeds("Atlas sets a picture", relayer, AG, await actCall(E, 0, V.agents.KIND.IMAGE, png, t0 + 600));
  GAS["picture change"] = Number.parseInt(ri.gasUsed, 16);
  ok(V.toHex((await V.agents.image(0)) || new Uint8Array()) === V.toHex(png), "imageOf returns the picture");
  await succeeds("Atlas removes its picture", relayer, AG, await actCall(E, 0, V.agents.KIND.IMAGE, NONE, t0 + 600));
  ok((await V.agents.image(0)) === null, "the picture is gone");
  await warp(10);
}

/* ----- re-entrancy, refusing recipients, and the hook during a payout ----- */
{
  const trader = await deployCode(extra.AgentTrader + word(AG) + word(ROUTER_ADDR));
  const tok = (await V.agents.at(1)).token;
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
  const before = await V.agents.at(1);
  const h2 = await bal(tok, trader);
  const r = await tx(alice, trader, V.calldata("doSell(uint256)", ["uint256"], [h2 / 4n]));
  ok(r.status === "0x0", "a sell whose recipient refuses ETH reverts");
  const after = await V.agents.at(1);
  ok(after.ethReserve === before.ethReserve && (await bal(tok, trader)) === h2 && after.fees === before.fees, "and nothing moved");
  await solvent("after the trader contract", [0, 1, 2, 3]);
}

/* ----- the platform fee: collecting it, and handing the recipient role on ----- */
{
  const owed = await platformFees();
  ok(owed > 0n, `platform fee owed after the trades so far: ${owed} wei`);
  await reverts("someone else collects the platform fee", bob, AG, V.agents.collectPlatformData(), "NotPlatform");
  await reverts("an agent's fee recipient collects the platform fee", carol, AG, V.agents.collectPlatformData(), "NotPlatform");
  const cl = await claims();
  const tf = await totalFees();
  const pb = await ethBal(PLATFORM);
  const r = await succeeds("the platform fee recipient collects", PLATFORM, AG, V.agents.collectPlatformData());
  GAS["collect the platform fee"] = Number.parseInt(r.gasUsed, 16);
  ok((await ethBal(PLATFORM)) - pb + fee(r) === owed, "it received the platform fee");
  ok(cl - (await claims()) === owed && (await totalFees()) === tf && (await platformFees()) === 0n, "the claim was burned; the agents' tax is untouched");
  const logged = r.logs.find((l) => l.topics[0] === V.topic(V.EVENTS.PlatformFeesCollected));
  ok(logged && "0x" + logged.topics[1].slice(26) === PLATFORM && V.decode(["uint256"], logged.data)[0] === owed, "PlatformFeesCollected(recipient, amount)");
  const payouts = await V.agents.platformPayouts();
  ok(payouts.length === 1 && payouts[0].to === PLATFORM && payouts[0].amount === owed, "core.js platformPayouts() reads it");
  await reverts("collect the platform fee with nothing owed", PLATFORM, AG, V.agents.collectPlatformData(), "ZeroAmount");
  // Handing the role on: an offer, then the new wallet accepts.
  await reverts("someone else offers the role", bob, AG, V.agents.offerPlatformData(bob), "NotPlatform");
  for (const [label, who] of [["the launchpad", AG], ["the vault", VAULT], ["the pool manager", PM]])
    await reverts(`an offer to ${label}`, PLATFORM, AG, V.agents.offerPlatformData(who), "BadFeeTo");
  await reverts("accept with no offer", PLATFORM2, AG, V.agents.acceptPlatformData(), "NotPlatform");
  const ro = await succeeds("the recipient offers the role to a new wallet", PLATFORM, AG, V.agents.offerPlatformData(PLATFORM2));
  const offered = ro.logs.find((l) => l.topics[0] === V.topic(V.EVENTS.PlatformFeeToOffered));
  ok(offered && "0x" + offered.topics[1].slice(26) === PLATFORM && "0x" + offered.topics[2].slice(26) === PLATFORM2, "PlatformFeeToOffered(current, next)");
  let p = await V.agents.platform();
  ok(p.to === PLATFORM && p.pending === PLATFORM2, "until it accepts, nothing changes: the recipient is the same, the offer is pending");
  await reverts("a third wallet accepts", bob, AG, V.agents.acceptPlatformData(), "NotPlatform");
  await reverts("the offered wallet cannot collect before it accepts", PLATFORM2, AG, V.agents.collectPlatformData(), "NotPlatform");
  await succeeds("bob buys Drift (2.5% tax) while the offer is pending", bob, AG, V.agents.buyData(3, 0, await deadline()), E18);
  const pending = await platformFees();
  ok(pending === E18 / 100n, "the platform fee of that buy: 0.01 ETH");
  const ra = await succeeds("the new wallet accepts", PLATFORM2, AG, V.agents.acceptPlatformData());
  const changed = ra.logs.find((l) => l.topics[0] === V.topic(V.EVENTS.PlatformFeeToChanged));
  ok(changed && "0x" + changed.topics[1].slice(26) === PLATFORM && "0x" + changed.topics[2].slice(26) === PLATFORM2, "PlatformFeeToChanged(previous, next)");
  p = await V.agents.platform();
  ok(p.to === PLATFORM2 && p.pending === null && p.owed === pending, "the new wallet is the recipient; the uncollected fee is now its");
  await reverts("the old recipient can no longer collect", PLATFORM, AG, V.agents.collectPlatformData(), "NotPlatform");
  await reverts("the old recipient can no longer offer", PLATFORM, AG, V.agents.offerPlatformData(PLATFORM), "NotPlatform");
  await reverts("the new wallet accepts a second time", PLATFORM2, AG, V.agents.acceptPlatformData(), "NotPlatform");
  const nb = await ethBal(PLATFORM2);
  const rn = await succeeds("the new recipient collects", PLATFORM2, AG, V.agents.collectPlatformData());
  ok((await ethBal(PLATFORM2)) - nb + fee(rn) === pending, "and receives it");
  // Withdrawing an offer.
  await succeeds("the recipient offers the role to bob", PLATFORM2, AG, V.agents.offerPlatformData(bob));
  await succeeds("and withdraws the offer", PLATFORM2, AG, V.agents.offerPlatformData(V.ETH));
  ok((await V.agents.platform()).pending === null, "no offer is pending");
  await reverts("bob accepts the withdrawn offer", bob, AG, V.agents.acceptPlatformData(), "NotPlatform");
  // A contract as recipient that refuses ETH: collecting reverts and nothing changes; it can still hand the role back.
  const holder = await deployCode(extra.AgentTrader + word(AG) + word(ROUTER_ADDR));
  const doCall = (data) => V.calldata("doCall(bytes)", ["bytes"], [V.fromHex(data)]);
  await succeeds("the recipient offers the role to a contract", PLATFORM2, AG, V.agents.offerPlatformData(holder));
  await succeeds("the contract accepts", alice, holder, doCall(V.agents.acceptPlatformData()));
  await succeeds("bob buys Drift again", bob, AG, V.agents.buyData(3, 0, await deadline()), E18);
  await succeeds("the contract refuses ETH", alice, holder, V.calldata("setMode(uint8)", ["uint8"], [2]));
  const before = await platformFees();
  const cb = await claims();
  const rf = await tx(alice, holder, doCall(V.agents.collectPlatformData()));
  ok(rf.status === "0x0" && (await platformFees()) === before && (await claims()) === cb, "a recipient that refuses ETH cannot collect, and nothing moves");
  const ef = await revertData(alice, holder, doCall(V.agents.collectPlatformData()));
  ok(ef && ef.startsWith("0x" + sel("TransferFailed")), "the error is TransferFailed");
  await succeeds("the contract hands the role back", alice, holder, doCall(V.agents.offerPlatformData(PLATFORM)));
  await succeeds("the first recipient accepts it", PLATFORM, AG, V.agents.acceptPlatformData());
  const fb = await ethBal(PLATFORM);
  const rb = await succeeds("and collects what the contract could not", PLATFORM, AG, V.agents.collectPlatformData());
  ok((await ethBal(PLATFORM)) - fb + fee(rb) === before, "it receives it");
  // A recipient that re-enters while it is paid cannot trade or collect again in the same call.
  await succeeds("the recipient offers the role to the contract again", PLATFORM, AG, V.agents.offerPlatformData(holder));
  await succeeds("the contract accepts again", alice, holder, doCall(V.agents.acceptPlatformData()));
  await succeeds("the contract is set on Beacon and tries to re-enter when paid", alice, holder, V.calldata("setAgent(uint256,address)", ["uint256", "address"], [1, (await V.agents.at(1)).token]));
  await succeeds("re-enter mode", alice, holder, V.calldata("setMode(uint8)", ["uint8"], [1]));
  await tx(alice, holder, "0x", E18 / 50n);
  await succeeds("bob buys Beacon", bob, AG, V.agents.buyData(1, 0, await deadline()), E18 / 10n);
  await succeeds("the contract collects", alice, holder, doCall(V.agents.collectPlatformData()));
  const [tried] = await callDecode(holder, "tried()", [], [], ["bool"]);
  const [rs] = await callDecode(holder, "reenteredSell()", [], [], ["bool"]);
  const [rb2] = await callDecode(holder, "reenteredBuy()", [], [], ["bool"]);
  ok(tried && !rs && !rb2 && (await platformFees()) === 0n, "its re-entering sell and buy were refused; the fee was paid once");
  await succeeds("the contract hands the role back once more", alice, holder, doCall(V.agents.offerPlatformData(PLATFORM)));
  await succeeds("the first recipient accepts", PLATFORM, AG, V.agents.acceptPlatformData());
  ok((await V.agents.platform()).to === PLATFORM, "the first recipient holds the role again");
  await solvent("after the platform fee was collected and the role handed on", [0, 1, 2, 3]);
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
  const tokens = await Promise.all(ids.map(async (i) => (await V.agents.at(i)).token));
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
      if (!viaPool) r = await tx(who, AG, V.agents.buyData(id, 0, dl), eth);
      else if (rand() < 0.5) r = await routerSwap(who, tokens[n], true, -eth, eth);
      else {
        const want = await V.agents.quoteBuy(id, eth);
        if (want > 1n) r = await routerSwap(who, tokens[n], true, want / 2n, eth);
      }
    } else {
      const held = await bal(tokens[n], who);
      if (!held) continue;
      const amount = rand() < 0.2 ? held : (held * BigInt(Math.floor(rand() * 1000) + 1)) / 1000n;
      if (!viaPool) r = await tx(who, AG, V.agents.sellData(id, amount, 0, dl));
      else if (rand() < 0.5) r = await routerSwap(who, tokens[n], false, -amount);
      else {
        const can = await V.agents.quoteSell(id, amount);
        if (can > 1n) r = await routerSwap(who, tokens[n], false, can / 2n);
      }
    }
    if (r && r.status !== "0x1") failed++;
    if (i % 40 === 39) await solvent(`after ${i + 1} random trades`, ids);
  }
  ok(failed === 0, `every random trade succeeded (${failed} failed)`);
  // Everyone sells everything back: every sell is paid, and each pool returns to its start price.
  const count = (await V.agents.list(0, 10)).length;
  for (const [n, id] of ids.entries()) {
    for (const who of [...traders, alice]) {
      const held = await bal(tokens[n], who);
      if (held) {
        const r = await tx(who, AG, V.agents.sellData(id, held, 0, await deadline()));
        if (r.status !== "0x1") ok(false, `final sell of agent ${id} by ${who} succeeds`);
      }
    }
  }
  await solvent("after everyone sold", ids);
  const left = await Promise.all([0, 2, 3].map((i) => V.agents.at(i)));
  ok(left.every((a) => START_RESERVE - a.tokenReserve < 10n ** 9n && a.ethReserve < 10_000n), `Atlas, Cobalt and Drift: back at the start (${left.map((a) => `${START_RESERVE - a.tokenReserve} base units, ${a.ethReserve} wei`).join("; ")})`);
  ok(count === 4, "four agents");
}

/* ----- listing ----- */
{
  const all = await V.agents.list(0, 10);
  ok(all.length === 4 && all.map((a) => a.symbol).join() === "ATLAS,BCN,COB,DRIFT" && all.map((a) => a.id).join() === "0,1,2,3", "agentsFrom lists every agent in order");
  ok(all.every((a, i) => a.poolId === V.agents.poolId(a.token) && a.sqrtPriceX96 > 0n) && all[0].identity === E.id, "agentsFrom carries each pool id, price and current identity");
  ok((await V.agents.list(2, 2n ** 256n - 1n)).length === 2 && (await V.agents.list(9, 5)).length === 0, "agentsFrom pages without overflow");
  ok((await V.agents.bySymbol("COB")) === 2 && (await V.agents.bySymbol("NONE")) === null, "lookup by ticker");
}

/* ----- Uniswap's protocol fee switched on: trades, tax and solvency still hold ----- */
{
  // The pool manager's owner can name a protocol fee controller (storage slot 2), which may set a fee of up
  // to 0.1% per direction on any pool. The launchpad cannot stop it, so its pools must keep working with it.
  await c.rpc("anvil_setStorageAt", [PM, "0x2", "0x" + word(relayer)]);
  const a = await V.agents.at(1); // Beacon, 5% tax
  const tok = a.token;
  const T = BigInt(a.taxBps);
  const keyWords = word(0) + word(tok) + word(0) + word((60).toString(16)) + word(AG);
  const setFee = (f) => "0x" + V.toHex(V.selector("setProtocolFee((address,address,uint24,int24,address),uint24)")) + keyWords + word(f.toString(16));
  await succeeds("the protocol fee controller sets 0.1% each way on Beacon's pool", relayer, PM, setFee(1000 + (1000 << 12)));
  const accrued = async () => (await callDecode(PM, "protocolFeesAccrued(address)", ["address"], [V.ETH], ["uint256"]))[0];
  const accruedTok = async () => (await callDecode(PM, "protocolFeesAccrued(address)", ["address"], [tok], ["uint256"]))[0];
  const check = async (label) => {
    const list = await Promise.all([0, 1, 2, 3].map((i) => V.agents.at(i)));
    const tf = (await totalFees()) + (await platformFees());
    const sumEth = list.reduce((s, x) => s + x.ethReserve, 0n);
    const pmEth = await ethBal(PM);
    const pf = await accrued();
    ok((await ethBal(AG)) === 0n && (await claims()) === tf && pmEth + 40n >= sumEth + tf + pf && pmEth <= sumEth + tf + pf + 100_000n, `solvent with the protocol fee (${label}): claims = tax and platform fee owed, pool manager ETH covers positions, both and ${pf} wei of protocol fee`);
  };
  // Through the launchpad: the quotes include the protocol fee, and the tax is still exactly 5%.
  const X = E18 / 2n;
  const q = await V.agents.quoteBuy(1, X);
  const rb = await succeeds("a taxed buy with the protocol fee on", bob, AG, V.agents.buyData(1, q, await deadline()), X);
  const tb = tradeLog(rb);
  ok(tb.tokens === q && tb.fee === (X * T) / BPS && tb.platform === X / 100n, `the buy gets quoteBuy's ${q} tokens and pays the 5% tax and the 1% platform fee`);
  ok((await accrued()) > 0n, "the pool manager took its protocol fee in ETH");
  const half = (await bal(tok, bob)) / 2n;
  const qs = await V.agents.quoteSell(1, half);
  const rs = await succeeds("a taxed sell with the protocol fee on", bob, AG, V.agents.sellData(1, half, qs, await deadline()));
  const ts = tradeLog(rs);
  {
    const want = split(((ts.eth + ts.fee + ts.platform) * (T + PF)) / BPS, T);
    ok(ts.eth === qs && ts.fee === want.tax && ts.platform === want.platform, "the sell pays quoteSell's ETH, and the tax and platform fee of the pool's payout");
  }
  ok((await accruedTok()) > 0n, "and its protocol fee in tokens");
  await check("launchpad trades");
  // Directly in the pool, all four modes.
  for (const who of [dave, erin]) await approveRouter(who, tok);
  const Y = E18 / 5n;
  const r1 = await routerSwap(dave, tok, true, -Y, Y);
  const want = (await V.agents.quoteBuy(1, Y)) / 3n;
  const r2 = await routerSwap(erin, tok, true, want, Y);
  const g = (await bal(tok, dave)) / 2n;
  const r3 = await routerSwap(dave, tok, false, -g);
  const can = (await V.agents.quoteSell(1, (await bal(tok, erin)) / 2n)) / 2n;
  const r4 = await routerSwap(erin, tok, false, can);
  ok([r1, r2, r3, r4].every((r) => r.status === "0x1"), "router swaps in all four modes succeed with the protocol fee on");
  const hooked = [r1, r2, r3, r4].map(tradeLog);
  ok(hooked.every((t) => t && t.fee > 0n && t.platform > 0n), "the hook charged its tax and the platform fee on each of them");
  await check("router trades");
  // Everyone sells everything back.
  for (const who of [bob, dave, erin, alice, carol, relayer]) {
    const held = await bal(tok, who);
    if (held) {
      const r = await tx(who, AG, V.agents.sellData(1, held, 0, await deadline()));
      if (r.status !== "0x1") ok(false, `final sell of Beacon by ${who} succeeds`);
    }
  }
  await check("after everyone sold Beacon");
  await succeeds("the protocol fee is switched off again", relayer, PM, setFee(0));
}

console.log(
  "  gas: " +
    Object.entries(GAS)
      .filter(([k]) => /^(launch|launch with a buy|taxed buy|taxed sell|router buy, exact in|router sell, exact in|collect to a wallet|collect to the treasury|collect the platform fee|post|picture change)$/.test(k))
      .map(([k, v]) => `${k} ${v.toLocaleString("en-US")}`)
      .join(", "),
);
if (failures) {
  console.error(`${failures} of ${failures + passes} checks failed.`);
  process.exit(1);
}
console.log(`All ${passes} checks passed.`);
process.exit(0);
