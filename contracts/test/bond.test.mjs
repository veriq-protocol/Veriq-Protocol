// VeriqBond tests on a local anvil chain (chain.mjs starts it; anvil must be installed).
//   node contracts/test/bond.test.mjs          → mock verifier (fast, logic only)
//   node contracts/test/bond.test.mjs --real   → MLDSA44Verifier with real ML-DSA-44 signatures
// The bond is compiled from contracts/out (VeriqBond.json, written by contracts/compile.mjs); the token
// and verifier doubles come from MockVerifier.sol.txt and Adversarial.sol.txt. The browser bundle's
// digest and ABI code (src/lib/core.js) is checked against the contract's releaseDigest().
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import solc from "solc";
import { build } from "esbuild";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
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

const coreFile = path.join(here, ".core.bond.test.mjs");
await build({ entryPoints: [path.join(here, "../../src/lib/core.js")], bundle: true, format: "esm", platform: "neutral", outfile: coreFile, logLevel: "error" });
const V = await import(coreFile + "?" + Date.now());
fs.rmSync(coreFile);

// Test doubles, plus a recipient that tries to re-enter the bond while it receives tokens.
const HOOK_RECEIVER = `
interface IBondLike { function release(uint256, address, uint64, bytes calldata, bytes calldata) external; function bond(uint256, uint64) external returns (uint256); }
interface IHookTokenLike { function registerHooks() external; }
contract BondReenterer {
    IBondLike public bond; uint256 public id; address public to; uint64 public expiresAt; bytes public pk; bytes public sig;
    bool public tried; bool public reentered;
    function arm(IBondLike b, address token, uint256 id_, address to_, uint64 e, bytes calldata pk_, bytes calldata sig_) external {
        bond = b; id = id_; to = to_; expiresAt = e; pk = pk_; sig = sig_; IHookTokenLike(token).registerHooks();
    }
    function tokensToSend(address, address, address, uint256) external {}
    function tokensReceived(address, address, address, uint256) external {
        tried = true;
        (bool ok,) = address(bond).call(abi.encodeCall(IBondLike.release, (id, to, expiresAt, pk, sig)));
        reentered = ok;
    }
}`;
function compileExtra() {
  const input = {
    language: "Solidity",
    sources: {
      "Mock.sol": { content: fs.readFileSync(path.join(here, "MockVerifier.sol.txt"), "utf8") },
      "Adversarial.sol": { content: fs.readFileSync(path.join(here, "Adversarial.sol.txt"), "utf8") },
      "Hook.sol": { content: "// SPDX-License-Identifier: MIT\npragma solidity ^0.8.24;\n" + HOOK_RECEIVER },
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
const [alice, bob, carol, relayer, dave] = c.accounts;
const extra = compileExtra();
const deployCode = async (code, from = alice) => {
  const r = await c.send({ from, data: code });
  if (r.status !== "0x1") throw new Error("deploy failed");
  return r.contractAddress;
};
const word = (a) => String(a).replace(/^0x/, "").toLowerCase().padStart(64, "0");
const verifier = REAL ? await c.deploy("MLDSA44Verifier") : await deployCode(extra.MockVerifier);
const registry = await deployCode(artifact("VeriqRegistry").bytecode + word(verifier));
const newBond = (token) => deployCode(artifact("VeriqBond").bytecode + word(verifier) + word(registry) + word(token));
const token = await deployCode(extra.TestToken);
const bondAddr = await newBond(token);
globalThis.window = { Site: { rpc: (method, params) => c.rpc(method, params) } };
V.deployments.contracts.registry = { address: registry };
V.deployments.contracts.bond = { address: bondAddr, token };
const chainId = 4663;
const DAY = 86400;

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

const tx = async (from, to, data) => c.rpc("eth_sendTransaction", [{ from, to, data, gas: "0x1c9c380" }]).then((h) => c.rpc("eth_getTransactionReceipt", [h]));
const GAS = {};
const succeeds = async (label, from, to, data) => {
  const r = await tx(from, to, data);
  ok(r.status === "0x1", label + " succeeds");
  GAS[label] = Number.parseInt(r.gasUsed, 16);
  return r;
};
// Reverts, and with the named custom error when one is given.
const reverts = async (label, from, to, data, error) => {
  try {
    await c.rpc("eth_call", [{ from, to, data, gas: "0x1c9c380" }, "latest"]);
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
const bal = async (t, a) => (await callDecode(t, "balanceOf(address)", ["address"], [a], ["uint256"]))[0];
const nonceOf = async (wallet) => (await callDecode(registry, "nonces(address)", ["address"], [wallet], ["uint256"]))[0];
const bind = async (S, wallet) => S.sign(V.digests.binding({ chainId, registry, wallet, identity: S.id, nonce: await nonceOf(wallet) }));
const unbind = async (S, wallet, next, expiresAt) => S.sign(V.digests.unbind({ chainId, registry, wallet, identity: S.id, next, nonce: await nonceOf(wallet), expiresAt }));
const mint = (t, to, amount) => tx(alice, t, V.calldata("mint(address,uint256)", ["address", "uint256"], [to, amount]));
const approve = (t, from, spender, amount) => tx(from, t, V.erc20.approveData(spender, amount));
const releaseCall = (bondAt, S, { id, to, expiresAt, identity = S.id, key = S }) =>
  V.bond.releaseData({ id, to, expiresAt, publicKey: key.publicKey, signature: S.sign(V.digests.release({ chainId, bond: bondAt, identity, id, to, expiresAt })) });
const E18 = 10n ** 18n;

console.log(`Bond tests (${REAL ? "real ML-DSA-44 verifier" : "mock verifier"})`);

/* ----- digest: browser == contract ----- */
{
  const [d] = await callDecode(bondAddr, "releaseDigest(bytes32,uint256,address,uint64)", ["bytes32", "uint256", "address", "uint64"], [A.id, 7, bob, 12345], ["bytes32"]);
  ok(d === "0x" + V.toHex(V.digests.release({ chainId, bond: bondAddr, identity: A.id, id: 7, to: bob, expiresAt: 12345 })), "release digest matches core.js");
  const [th] = await callDecode(bondAddr, "RELEASE_TYPEHASH()", [], [], ["bytes32"]);
  ok(th === "0x" + V.toHex(V.keccak(V.digests.types.release)), "release typehash matches core.js");
  const [min, max, win] = await Promise.all(["MIN_LOCK()", "MAX_LOCK()", "MAX_WINDOW()"].map((s) => callDecode(bondAddr, s, [], [], ["uint64"]).then((r) => Number(r[0]))));
  ok(min === V.bond.MIN_LOCK && max === V.bond.MAX_LOCK && win === DAY, "lock limits match core.js");
  ok((await callDecode(bondAddr, "MIN_AMOUNT()", [], [], ["uint256"]))[0] === V.bond.MIN_AMOUNT, "minimum amount matches core.js");
  const [t, r, v] = await Promise.all(["token()", "registry()", "verifier()"].map((s) => callDecode(bondAddr, s, [], [], ["address"]).then((x) => x[0])));
  ok(t === token && r === registry && v === verifier, "token, registry and verifier are the constructor's");
}

/* ----- making a bond ----- */
await mint(token, alice, 1000n * E18);
await mint(token, carol, 1000n * E18);
{
  const t0 = await now();
  await reverts("bond from a wallet with no identity", carol, bondAddr, V.bond.bondData(E18, t0 + 30 * DAY), "NotRegistered");
  await succeeds("register alice", alice, registry, V.registry.registerData(A.publicKey, await bind(A, alice)));
  await reverts("bond without an allowance", alice, bondAddr, V.bond.bondData(E18, t0 + 30 * DAY), "TransferFailed");
  await approve(token, alice, bondAddr, 1000n * E18);
  await reverts("bond of zero", alice, bondAddr, V.bond.bondData(0, t0 + 30 * DAY), "TooSmall");
  await reverts("bond under one whole token", alice, bondAddr, V.bond.bondData(E18 - 1n, t0 + 30 * DAY), "TooSmall");
  await reverts("bond that unlocks in under a day", alice, bondAddr, V.bond.bondData(E18, t0 + DAY - 60), "BadUnlock");
  await reverts("bond that unlocks in the past", alice, bondAddr, V.bond.bondData(E18, t0 - 10), "BadUnlock");
  await reverts("bond that unlocks after 730 days", alice, bondAddr, V.bond.bondData(E18, t0 + 730 * DAY + 60), "BadUnlock");
  await reverts("bond above the balance", alice, bondAddr, V.bond.bondData(5000n * E18, t0 + 30 * DAY), "TransferFailed");
  const r = await succeeds("bond 100 for 30 days", alice, bondAddr, V.bond.bondData(100n * E18, t0 + 30 * DAY));
  const log = r.logs.find((l) => l.topics[0] === V.topic(V.EVENTS.Bonded));
  ok(log && log.topics[1] === A.id && BigInt(log.topics[2]) === 0n && "0x" + log.topics[3].slice(26) === alice, "Bonded event: identity, id 0, funder");
  ok(log && BigInt("0x" + log.data.slice(2, 66)) === 100n * E18 && Number(BigInt("0x" + log.data.slice(66, 130))) === t0 + 30 * DAY, "Bonded event: amount and unlock time");
  await succeeds("bond 5 for 730 days (the longest)", alice, bondAddr, V.bond.bondData(5n * E18, (await now()) + 730 * DAY - 60));
  await succeeds("bond 1 for just over a day (the shortest)", alice, bondAddr, V.bond.bondData(E18, (await now()) + DAY + 60));
  ok((await V.bond.bondedOf(A.id)) === 106n * E18, "bondedOf(alice's identity) = 106");
  ok((await V.bond.totalBonded()) === 106n * E18, "totalBonded = 106");
  ok((await bal(token, bondAddr)) === 106n * E18, "the bond holds 106 tokens");
  ok((await V.bond.bondCount()) === 3 && (await V.bond.bondCountOf(A.id)) === 3 && (await V.bond.bondCountOf(B.id)) === 0, "bond counts");
  const list = await V.bond.bondsOf(A.id, 0, 10);
  ok(list.length === 3 && list[0].id === 0 && list[0].identity === A.id && list[0].funder === alice && list[0].amount === 100n * E18 && !list[0].released, "bondsOf lists the first bond");
  ok(list[0].unlockAt === t0 + 30 * DAY && list[2].id === 2, "bondsOf keeps each bond's own unlock time");
  const page = await V.bond.bondsOf(A.id, 1, 1);
  ok(page.length === 1 && page[0].id === 1, "bondsOf pages");
  ok((await V.bond.bondsOf(A.id, 9, 5)).length === 0, "bondsOf past the end is empty");
  ok((await V.bond.bondsOf(A.id, 1, 2n ** 256n - 1n)).length === 2, "bondsOf with the largest count returns the rest (no overflow)");
  const one = await V.bond.bondAt(0);
  ok(one.amount === 100n * E18 && one.funder === alice, "bondAt(0)");
  await reverts("bondAt an unknown number", alice, bondAddr, V.calldata("bondAt(uint256)", ["uint256"], [99]), "UnknownBond");
  const s = await V.bond.summary(A.id, undefined, await now());
  ok(s.locked === 106n * E18 && s.unlocked === 0n && s.nextUnlock === list[2].unlockAt && s.lastUnlock === list[1].unlockAt, "summary: all locked, next and last unlock");
  GAS.bond = Number.parseInt(r.gasUsed, 16);
}

/* ----- releasing ----- */
{
  const t0 = await now();
  await reverts("release before the unlock time", relayer, bondAddr, releaseCall(bondAddr, A, { id: 0, to: bob, expiresAt: t0 + 600 }), "StillLocked");
  await warp(30 * DAY + 10);
  const t1 = await now();
  ok((await V.bond.summary(A.id, undefined, t1)).unlocked === 101n * E18, "summary: unlocked once the time has passed (bonds 0 and 2)");
  await reverts("release with another key", relayer, bondAddr, releaseCall(bondAddr, B, { id: 0, to: bob, expiresAt: t1 + 600, identity: A.id }), "WrongKey");
  await reverts(
    "release with alice's key but a signature from another key",
    relayer,
    bondAddr,
    V.bond.releaseData({ id: 0, to: bob, expiresAt: t1 + 600, publicKey: A.publicKey, signature: B.sign(V.digests.release({ chainId, bond: bondAddr, identity: A.id, id: 0, to: bob, expiresAt: t1 + 600 })) }),
    "InvalidSignature",
  );
  {
    // Signed for bob, submitted for carol.
    const sig = A.sign(V.digests.release({ chainId, bond: bondAddr, identity: A.id, id: 0, to: bob, expiresAt: t1 + 600 }));
    await reverts("release to another recipient than signed", relayer, bondAddr, V.bond.releaseData({ id: 0, to: carol, expiresAt: t1 + 600, publicKey: A.publicKey, signature: sig }), "InvalidSignature");
    await reverts("release of another bond than signed", relayer, bondAddr, V.bond.releaseData({ id: 2, to: bob, expiresAt: t1 + 600, publicKey: A.publicKey, signature: sig }), "InvalidSignature");
    await reverts("release with another expiry than signed", relayer, bondAddr, V.bond.releaseData({ id: 0, to: bob, expiresAt: t1 + 601, publicKey: A.publicKey, signature: sig }), "InvalidSignature");
  }
  await reverts("release with an expired signature", relayer, bondAddr, releaseCall(bondAddr, A, { id: 0, to: bob, expiresAt: t1 - 1 }), "Expired");
  await reverts("release with a 2-day window", relayer, bondAddr, releaseCall(bondAddr, A, { id: 0, to: bob, expiresAt: t1 + 2 * DAY }), "BadWindow");
  await reverts("release to the zero address", relayer, bondAddr, releaseCall(bondAddr, A, { id: 0, to: V.ETH, expiresAt: t1 + 600 }), "BadRecipient");
  await reverts("release to the bond contract itself", relayer, bondAddr, releaseCall(bondAddr, A, { id: 0, to: bondAddr, expiresAt: t1 + 600 }), "BadRecipient");
  await reverts("release to the token contract", relayer, bondAddr, releaseCall(bondAddr, A, { id: 0, to: token, expiresAt: t1 + 600 }), "BadRecipient");
  await reverts("release of an unknown bond", relayer, bondAddr, releaseCall(bondAddr, A, { id: 3, to: bob, expiresAt: t1 + 600 }), "UnknownBond");
  await reverts("release of a bond still locked (730 days)", relayer, bondAddr, releaseCall(bondAddr, A, { id: 1, to: bob, expiresAt: t1 + 600 }), "StillLocked");
  // A release signed for one bond contract does not work on another.
  const other = await newBond(token);
  {
    const sig = A.sign(V.digests.release({ chainId, bond: other, identity: A.id, id: 0, to: bob, expiresAt: t1 + 600 }));
    await reverts("release signed for another bond contract", relayer, bondAddr, V.bond.releaseData({ id: 0, to: bob, expiresAt: t1 + 600, publicKey: A.publicKey, signature: sig }), "InvalidSignature");
  }
  const bobBefore = await bal(token, bob);
  const call = releaseCall(bondAddr, A, { id: 0, to: bob, expiresAt: t1 + 600 });
  const r = await succeeds("a relayer submits alice's signed release to bob", relayer, bondAddr, call);
  GAS.release = Number.parseInt(r.gasUsed, 16);
  ok((await bal(token, bob)) - bobBefore === 100n * E18, "bob received 100");
  const log = r.logs.find((l) => l.topics[0] === V.topic(V.EVENTS.Released));
  ok(log && log.topics[1] === A.id && BigInt(log.topics[2]) === 0n && "0x" + log.topics[3].slice(26) === bob, "Released event: identity, id, recipient");
  ok((await V.bond.bondedOf(A.id)) === 6n * E18 && (await V.bond.totalBonded()) === 6n * E18, "bondedOf and totalBonded drop by 100");
  ok((await V.bond.bondAt(0)).released && (await V.bond.bondAt(0)).amount === 100n * E18, "bond 0 is marked released and keeps its amount");
  await reverts("the same release again", relayer, bondAddr, call, "AlreadyReleased");
  await reverts("a fresh release of bond 0", relayer, bondAddr, releaseCall(bondAddr, A, { id: 0, to: bob, expiresAt: t1 + 600 }), "AlreadyReleased");
  const s = await V.bond.summary(A.id, undefined, await now());
  ok(s.locked === 5n * E18 && s.unlocked === E18, "summary after the release: 5 locked, 1 unlocked");
}

/* ----- the identity, not the wallet, owns the bond ----- */
{
  // Revoking alice's registration does not stop her key from releasing an unlocked bond, and the wallet
  // alone (without the key) cannot release anything.
  const t0 = await now();
  await succeeds("alice revokes her identity", relayer, registry, V.registry.revokeData(alice, t0 + 300, await unbind(A, alice, "0x" + "0".repeat(64), t0 + 300)));
  await reverts("a revoked wallet cannot make a new bond", alice, bondAddr, V.bond.bondData(E18, t0 + 30 * DAY), "NotRegistered");
  await succeeds("alice's key releases bond 2 after the revocation", alice, bondAddr, releaseCall(bondAddr, A, { id: 2, to: alice, expiresAt: t0 + 600 }));
  // Registering the wallet again with another key: new bonds go to the new identity.
  await succeeds("alice registers again with key B", alice, registry, V.registry.registerData(B.publicKey, await bind(B, alice)));
  const r = await succeeds("bond 2 under the new identity", alice, bondAddr, V.bond.bondData(2n * E18, (await now()) + 10 * DAY));
  ok(r.logs.some((l) => l.topics[0] === V.topic(V.EVENTS.Bonded) && l.topics[1] === B.id), "the new bond belongs to identity B");
  ok((await V.bond.bondedOf(A.id)) === 5n * E18 && (await V.bond.bondedOf(B.id)) === 2n * E18, "identity A keeps its 730-day bond, B has 2");
  ok((await bal(token, bondAddr)) === 7n * E18, "the bond holds exactly what is bonded");
}

/* ----- token behaviour ----- */
{
  // Registered wallets for these: dave with key C.
  const C = signer(3);
  await succeeds("register dave", dave, registry, V.registry.registerData(C.publicKey, await bind(C, dave)));
  const setup = async (name) => {
    const t = await deployCode(extra[name]);
    const b = await newBond(t);
    await mint(t, dave, 100n * E18);
    await approve(t, dave, b, 100n * E18);
    return { t, b };
  };
  {
    const { t, b } = await setup("FeeOnTransferToken");
    await succeeds("bond with a fee-on-transfer token", dave, b, V.bond.bondData(10n * E18, (await now()) + 2 * DAY));
    const [held] = await callDecode(b, "bondedOf(bytes32)", ["bytes32"], [C.id], ["uint256"]);
    ok(held === 9n * E18 && (await bal(t, b)) === 9n * E18, "fee-on-transfer: the bond records what arrived (9 of 10)");
    await reverts("fee-on-transfer: a bond that arrives under one token", dave, b, V.bond.bondData(E18 + E18 / 20n, (await now()) + 2 * DAY), "TooSmall");
  }
  {
    const { b } = await setup("FalseToken");
    await reverts("bond with a token that returns false", dave, b, V.bond.bondData(10n * E18, (await now()) + 2 * DAY), "TransferFailed");
  }
  {
    const { t, b } = await setup("NoReturnToken");
    await succeeds("bond with a token that returns nothing", dave, b, V.bond.bondData(10n * E18, (await now()) + 2 * DAY));
    await warp(2 * DAY + 10);
    const t0 = await now();
    await succeeds("release with a token that returns nothing", relayer, b, releaseCall(b, C, { id: 0, to: carol, expiresAt: t0 + 600 }));
    ok((await bal(t, carol)) === 10n * E18, "carol received the no-return token");
  }
  {
    // A token that charges the sender a fee would take the fee out of other bonds: the release reverts.
    const { t, b } = await setup("SenderFeeToken");
    await succeeds("bond 10 with a sender-fee token", dave, b, V.bond.bondData(10n * E18, (await now()) + 2 * DAY));
    await succeeds("bond 10 more with a sender-fee token", dave, b, V.bond.bondData(10n * E18, (await now()) + 2 * DAY));
    await warp(2 * DAY + 10);
    const t0 = await now();
    await reverts("release of a sender-fee token (would take from the other bond)", relayer, b, releaseCall(b, C, { id: 0, to: carol, expiresAt: t0 + 600 }), "TransferFailed");
    ok((await bal(t, b)) === 20n * E18, "both sender-fee bonds are intact");
  }
  {
    // A recipient with a receive hook tries to release another unlocked bond while it is paid.
    const { t, b } = await setup("HookToken");
    await succeeds("hook token: bond 0", dave, b, V.bond.bondData(10n * E18, (await now()) + 2 * DAY));
    await succeeds("hook token: bond 1", dave, b, V.bond.bondData(10n * E18, (await now()) + 2 * DAY));
    await warp(2 * DAY + 10);
    const t0 = await now();
    const reenterer = await deployCode(extra.BondReenterer);
    const inner = { id: 1, to: reenterer, expiresAt: t0 + 600 };
    const innerSig = C.sign(V.digests.release({ chainId, bond: b, identity: C.id, ...inner }));
    await succeeds(
      "arm the re-entering recipient",
      alice,
      reenterer,
      V.calldata("arm(address,address,uint256,address,uint64,bytes,bytes)", ["address", "address", "uint256", "address", "uint64", "bytes", "bytes"], [b, t, 1, reenterer, t0 + 600, C.publicKey, innerSig]),
    );
    await succeeds("release bond 0 to the re-entering recipient", relayer, b, releaseCall(b, C, { id: 0, to: reenterer, expiresAt: t0 + 600 }));
    const [tried] = await callDecode(reenterer, "tried()", [], [], ["bool"]);
    const [reentered] = await callDecode(reenterer, "reentered()", [], [], ["bool"]);
    ok(tried && !reentered, "re-entering release() during a release is refused");
    ok(!(await callDecode(b, "bondAt(uint256)", ["uint256"], [1], "bytes32,address,uint64,bool,uint256".split(",")))[3], "bond 1 is still unreleased");
    await succeeds("bond 1 is released on its own afterwards", relayer, b, V.bond.releaseData({ id: 1, to: reenterer, expiresAt: t0 + 600, publicKey: C.publicKey, signature: innerSig }));
    ok((await bal(t, reenterer)) === 20n * E18, "the recipient holds both bonds' tokens");
  }
  {
    // The project token exists only on mainnet: on another network the same address has no code.
    const b = await newBond(carol);
    await reverts("bond when the token has no code (another network)", dave, b, V.bond.bondData(E18, (await now()) + 2 * DAY), "TransferFailed");
  }
  {
    // Rebasing: a negative rebase leaves fewer tokens than bonded; the last release then fails instead of
    // taking from nothing, and earlier releases are paid in full.
    const t = await deployCode(extra.RebasingToken);
    const b = await newBond(t);
    await mint(t, dave, 100n * E18);
    await approve(t, dave, b, 100n * E18);
    await succeeds("rebasing: bond 10", dave, b, V.bond.bondData(10n * E18, (await now()) + 2 * DAY));
    await succeeds("rebasing: bond 10 more", dave, b, V.bond.bondData(10n * E18, (await now()) + 2 * DAY));
    await tx(alice, t, V.calldata("setIndex(uint256)", ["uint256"], [9n * 10n ** 17n]));
    await warp(2 * DAY + 10);
    const t0 = await now();
    await succeeds("rebasing: the first release is paid in full", relayer, b, releaseCall(b, C, { id: 0, to: carol, expiresAt: t0 + 600 }));
    await reverts("rebasing: the second release cannot be paid in full", relayer, b, releaseCall(b, C, { id: 1, to: carol, expiresAt: t0 + 600 }));
  }
}

/* ----- the deployed bytecode has no owner functions ----- */
{
  const ids = Object.keys(artifact("VeriqBond").methodIdentifiers).sort();
  const expected = [
    "MAX_LOCK()", "MAX_WINDOW()", "MIN_AMOUNT()", "MIN_LOCK()", "RELEASE_TYPEHASH()", "bond(uint256,uint64)", "bondAt(uint256)", "bondCount()", "bondCountOf(bytes32)",
    "bondedOf(bytes32)", "bondsOf(bytes32,uint256,uint256)", "registry()", "release(uint256,address,uint64,bytes,bytes)", "releaseDigest(bytes32,uint256,address,uint64)",
    "token()", "totalBonded()", "verifier()",
  ];
  ok(JSON.stringify(ids) === JSON.stringify(expected), "VeriqBond's functions are exactly the reviewed list (no owner, admin or upgrade function)");
}

console.log(`  gas: bond ${GAS.bond?.toLocaleString("en-US")}, release ${GAS.release?.toLocaleString("en-US")}`);
console.log(failures ? `${failures} failed, ${passes} passed` : `All ${passes} checks passed.`);
process.exit(failures ? 1 : 0);
