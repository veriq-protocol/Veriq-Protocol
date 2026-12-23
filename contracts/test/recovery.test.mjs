// VeriqRecovery (the 2-of-3 recovery vault) tests on a local anvil chain (chain.mjs starts it; anvil must be installed).
//   node contracts/test/recovery.test.mjs          → mock verifier (fast, logic only)
//   node contracts/test/recovery.test.mjs --real   → MLDSA44Verifier with real ML-DSA-44 signatures
// The contract comes from contracts/out (VeriqRecovery.json, written by contracts/compile.mjs); the token and
// verifier doubles from MockVerifier.sol.txt and Adversarial.sol.txt. The browser bundle's digests, vault id and
// call data (src/lib/core.js) are what the tests use, so they are checked against the contract too.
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

const coreFile = path.join(here, ".core.recovery.test.mjs");
await build({ entryPoints: [path.join(here, "../../src/lib/core.js")], bundle: true, format: "esm", platform: "neutral", outfile: coreFile, logLevel: "error" });
const V = await import(coreFile + "?" + Date.now());
fs.rmSync(coreFile);

// A recipient that tries to take the same withdrawal again while it receives the ETH.
const REENTER = `
contract RecoveryReenterer {
    address public target; bytes public again; bool public tried; bool public reentered;
    function arm(address t, bytes calldata data) external { target = t; again = data; }
    receive() external payable {
        if (tried) return;
        tried = true;
        (bool ok,) = target.call(again);
        reentered = ok;
    }
}
contract Refuser { receive() external payable { revert("no"); } }`;
function compileExtra() {
  const input = {
    language: "Solidity",
    sources: {
      "Mock.sol": { content: fs.readFileSync(path.join(here, "MockVerifier.sol.txt"), "utf8") },
      "Adversarial.sol": { content: fs.readFileSync(path.join(here, "Adversarial.sol.txt"), "utf8") },
      "Reenter.sol": { content: "// SPDX-License-Identifier: MIT\npragma solidity ^0.8.24;\n" + REENTER },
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
const [alice, bob, carol, relayer] = c.accounts;
const extra = compileExtra();
const deployCode = async (code, from = alice) => {
  const r = await c.send({ from, data: code });
  if (r.status !== "0x1") throw new Error("deploy failed");
  return r.contractAddress;
};
const word = (a) => String(a).replace(/^0x/, "").toLowerCase().padStart(64, "0");
const verifier = REAL ? await c.deploy("MLDSA44Verifier") : await deployCode(extra.MockVerifier);
const rec = await deployCode(artifact("VeriqRecovery").bytecode + word(verifier));
globalThis.window = { Site: { rpc: (method, params) => c.rpc(method, params) } };
V.deployments.contracts.recovery = { address: rec };
const chainId = 4663;
const DAY = 86400;
const E18 = 10n ** 18n;
const ETH = V.ETH;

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
// Device, paper and trusted person; X and Y are keys that belong to no vault (Y joins one later).
const [A, B, C, X, Y] = [1, 2, 3, 4, 5].map(signer);

const tx = async (from, to, data, value = 0n) =>
  c.rpc("eth_sendTransaction", [{ from, to, data, gas: "0x1c9c380", value: "0x" + BigInt(value).toString(16) }]).then((h) => c.rpc("eth_getTransactionReceipt", [h]));
const GAS = {};
const succeeds = async (label, from, to, data, value) => {
  const r = await tx(from, to, data, value);
  ok(r.status === "0x1", label + " succeeds");
  GAS[label] = Number.parseInt(r.gasUsed, 16);
  return r;
};
const reverts = async (label, from, to, data, error, value = 0n) => {
  try {
    await c.rpc("eth_call", [{ from, to, data, gas: "0x1c9c380", value: "0x" + BigInt(value).toString(16) }, "latest"]);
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
const mint = (t, to, amount) => tx(alice, t, V.calldata("mint(address,uint256)", ["address", "uint256"], [to, amount]));
const approve = (t, from, spender, amount) => tx(from, t, V.erc20.approveData(spender, amount));
// Signatures of two keys at their positions in the vault (keys = the vault's identities in stored order).
const positions = async (vault) => (await V.recovery.keysOf(vault)).map((k) => k.toLowerCase());
async function approvals(vault, digest, pairs) {
  const keys = await positions(vault);
  return pairs.map(([S, index = keys.indexOf(S.id), key = S]) => ({ index, publicKey: key.publicKey, signature: S.sign(digest) }));
}
async function withdrawCall(vault, { asset = ETH, to, amount, expiresAt, by = [A, B], nonce, sign }) {
  const n = nonce ?? (await V.recovery.nonceOf(vault));
  const digest = V.digests.recoveryWithdraw({ chainId, recovery: rec, vault, asset, to, amount, nonce: n, expiresAt });
  const list = await approvals(vault, sign ? sign(digest) : digest, by.map((s) => (Array.isArray(s) ? s : [s])));
  return V.recovery.withdrawData({ vault, asset, to, amount, expiresAt, approvals: list });
}
async function keyCall(vault, { index, identity, expiresAt, by = [A, B] }) {
  const digest = V.digests.recoveryKey({ chainId, recovery: rec, vault, index, next: identity, nonce: await V.recovery.nonceOf(vault), expiresAt });
  const list = await approvals(vault, digest, by.map((s) => (Array.isArray(s) ? s : [s])));
  return V.recovery.replaceKeyData({ vault, index, next: identity, expiresAt, approvals: list });
}
// The raw encoding, for approvals the core.js helper would refuse to build (same position twice).
const rawWithdraw = (vault, asset, to, amount, expiresAt, a, b) =>
  V.calldata(
    "withdraw(bytes32,address,address,uint256,uint64,(uint8,bytes,bytes,uint8,bytes,bytes))",
    ["bytes32", "address", "address", "uint256", "uint64", "tuple(uint8,bytes,bytes,uint8,bytes,bytes)"],
    [vault, asset, to, amount, expiresAt, [a.index, a.publicKey, a.signature, b.index, b.publicKey, b.signature]],
  );

console.log(`Recovery vault tests (${REAL ? "real ML-DSA-44 verifier" : "mock verifier"})`);

/* ----- digests, constants and ids: browser == contract ----- */
const vault = V.recovery.vaultId([A.id, B.id, C.id]);
{
  const [d] = await callDecode(rec, "withdrawDigest(bytes32,address,address,uint256,uint256,uint64)", ["bytes32", "address", "address", "uint256", "uint256", "uint64"], [vault, ETH, bob, 5n, 3n, 12345], ["bytes32"]);
  ok(d === "0x" + V.toHex(V.digests.recoveryWithdraw({ chainId, recovery: rec, vault, asset: ETH, to: bob, amount: 5n, nonce: 3n, expiresAt: 12345 })), "withdraw digest matches core.js");
  const [k] = await callDecode(rec, "keyDigest(bytes32,uint8,bytes32,uint256,uint64)", ["bytes32", "uint8", "bytes32", "uint256", "uint64"], [vault, 2, X.id, 4n, 999], ["bytes32"]);
  ok(k === "0x" + V.toHex(V.digests.recoveryKey({ chainId, recovery: rec, vault, index: 2, next: X.id, nonce: 4n, expiresAt: 999 })), "key digest matches core.js");
  const [wt] = await callDecode(rec, "WITHDRAW_TYPEHASH()", [], [], ["bytes32"]);
  const [kt] = await callDecode(rec, "KEY_TYPEHASH()", [], [], ["bytes32"]);
  ok(wt === "0x" + V.toHex(V.keccak(V.digests.types.recoveryWithdraw)) && kt === "0x" + V.toHex(V.keccak(V.digests.types.recoveryKey)), "type hashes match core.js");
  const [w] = await callDecode(rec, "MAX_WINDOW()", [], [], ["uint64"]);
  ok(Number(w) === V.recovery.MAX_WINDOW, "the signing window matches core.js (7 days)");
  for (const order of [[A, B, C], [C, A, B], [B, C, A]]) {
    const [id] = await callDecode(rec, "vaultId(bytes32,bytes32,bytes32)", ["bytes32", "bytes32", "bytes32"], order.map((s) => s.id), ["bytes32"]);
    ok(id === vault, "vaultId is the same in any order, and matches core.js");
  }
  const [vf] = await callDecode(rec, "verifier()", [], [], ["address"]);
  ok(vf === verifier, "the verifier is the constructor's");
}

/* ----- opening ----- */
{
  const Z = "0x" + "00".repeat(32);
  await reverts("open with a zero identity", relayer, rec, V.recovery.openData([A.id, B.id, Z]), "BadKeys");
  await reverts("open with the same identity twice", relayer, rec, V.recovery.openData([A.id, B.id, A.id]), "BadKeys");
  await reverts("open with one identity three times", relayer, rec, V.recovery.openData([C.id, C.id, C.id]), "BadKeys");
  ok((await V.recovery.keysOf(vault)) === null, "keysOf an unopened vault is empty");
  await reverts("deposit into a vault that is not open", alice, rec, V.recovery.depositData(vault), "UnknownVault", E18);
  const r = await succeeds("open a vault (anyone can)", relayer, rec, V.recovery.openData([C.id, A.id, B.id]));
  const log = r.logs.find((l) => l.topics[0] === V.topic(V.EVENTS.RecoveryOpened));
  ok(log && log.topics[1] === vault && "0x" + log.topics[2].slice(26) === relayer, "Opened event: vault and opener");
  const sorted = V.recovery.sortIds([A.id, B.id, C.id]);
  ok(JSON.stringify(await positions(vault)) === JSON.stringify(sorted), "keysOf lists the three identities in ascending order");
  await reverts("open the same three again, in another order", bob, rec, V.recovery.openData([B.id, C.id, A.id]), "AlreadyOpen");
  ok((await V.recovery.vaultCount()) === 1, "vaultCount = 1");
  GAS.open = Number.parseInt(r.gasUsed, 16);
}

/* ----- deposits ----- */
const token = await deployCode(extra.TestToken);
{
  await reverts("deposit of zero ETH", alice, rec, V.recovery.depositData(vault), "ZeroAmount", 0n);
  const r = await succeeds("deposit 10 ETH", alice, rec, V.recovery.depositData(vault), 10n * E18);
  const log = r.logs.find((l) => l.topics[0] === V.topic(V.EVENTS.RecoveryDeposited));
  ok(log && log.topics[1] === vault && BigInt(log.data) === 10n * E18, "Deposited event: vault and amount");
  ok((await V.recovery.balanceOf(vault, ETH)) === 10n * E18 && (await V.recovery.totalHeld(ETH)) === 10n * E18, "the vault holds 10 ETH");
  await mint(token, alice, 1000n * E18);
  await reverts("token deposit without an allowance", alice, rec, V.recovery.depositTokenData(vault, token, 5n * E18));
  await approve(token, alice, rec, 1000n * E18);
  await reverts("token deposit of zero", alice, rec, V.recovery.depositTokenData(vault, token, 0), "ZeroAmount");
  await reverts("token deposit to an address with no code", alice, rec, V.recovery.depositTokenData(vault, bob, E18), "TransferFailed");
  await succeeds("deposit 500 tokens", alice, rec, V.recovery.depositTokenData(vault, token, 500n * E18));
  ok((await V.recovery.balanceOf(vault, token)) === 500n * E18 && (await bal(token, rec)) === 500n * E18, "the vault holds 500 tokens");
  const fee = await deployCode(extra.FeeOnTransferToken);
  await mint(fee, alice, 100n * E18);
  await approve(fee, alice, rec, 100n * E18);
  await succeeds("deposit a fee-on-transfer token", alice, rec, V.recovery.depositTokenData(vault, fee, 100n * E18));
  ok((await V.recovery.balanceOf(vault, fee)) === 90n * E18, "a fee-on-transfer deposit credits what arrived (90 of 100)");
}

/* ----- withdrawals: two of three ----- */
{
  const t = await now();
  const exp = t + 3600;
  const name = (s) => (s === A ? "A" : s === B ? "B" : "C");
  for (const pair of [[A, B], [A, C], [B, C], [C, A]]) {
    const before = await ethBal(carol);
    const r = await succeeds(`withdraw 1 ETH with keys ${pair.map(name).join("+")}`, relayer, rec, await withdrawCall(vault, { to: carol, amount: E18, expiresAt: exp, by: pair }));
    ok((await ethBal(carol)) - before === E18, "the recipient got exactly 1 ETH");
    const log = r.logs.find((l) => l.topics[0] === V.topic(V.EVENTS.RecoveryWithdrawn));
    ok(log && log.topics[1] === vault && "0x" + log.topics[3].slice(26) === carol, "Withdrawn event: vault and recipient");
  }
  ok((await V.recovery.nonceOf(vault)) === 4n && (await V.recovery.balanceOf(vault, ETH)) === 6n * E18, "four withdrawals: nonce 4, 6 ETH left");
  const keys = await positions(vault);
  const at = (S) => keys.indexOf(S.id);
  const one = async (S, n) => ({ index: at(S), publicKey: S.publicKey, signature: S.sign(V.digests.recoveryWithdraw({ chainId, recovery: rec, vault, asset: ETH, to: bob, amount: E18, nonce: n, expiresAt: exp })) });
  const n = await V.recovery.nonceOf(vault);
  const sa = await one(A, n);
  await reverts("one key signing twice at the same position", relayer, rec, rawWithdraw(vault, ETH, bob, E18, exp, sa, sa), "BadSigners");
  await reverts("one key at its own position and another's", relayer, rec, rawWithdraw(vault, ETH, bob, E18, exp, sa, { ...sa, index: at(B) }), "WrongKey");
  await reverts("a position past 2", relayer, rec, rawWithdraw(vault, ETH, bob, E18, exp, sa, { ...(await one(B, n)), index: 3 }), "BadSigners");
  await reverts("a key that is not in the vault", relayer, rec, await withdrawCall(vault, { to: bob, amount: E18, expiresAt: exp, by: [A, [X, at(C)]] }), "WrongKey");
  await reverts("the right key for a position, with another key's signature", relayer, rec, await withdrawCall(vault, { to: bob, amount: E18, expiresAt: exp, by: [A, [X, at(B), B]] }), "InvalidSignature");
  const other = { ...(await one(B, n)), signature: B.sign(V.digests.recoveryWithdraw({ chainId, recovery: rec, vault, asset: ETH, to: bob, amount: 2n * E18, nonce: n, expiresAt: exp })) };
  await reverts("one signature over another amount", relayer, rec, rawWithdraw(vault, ETH, bob, E18, exp, sa, other), "InvalidSignature");
  await reverts("a signature over another recipient", relayer, rec, rawWithdraw(vault, ETH, carol, E18, exp, sa, await one(B, n)), "InvalidSignature");
  await reverts("signatures for an old nonce (a replay)", relayer, rec, await withdrawCall(vault, { to: bob, amount: E18, expiresAt: exp, nonce: n - 1n }), "InvalidSignature");
  await reverts("signatures with a broken byte", relayer, rec, await withdrawCall(vault, { to: bob, amount: E18, expiresAt: exp, sign: (d) => V.concat(d.slice(0, 31), new Uint8Array([d[31] ^ 1])) }), "InvalidSignature");
  await reverts("more than the vault holds", relayer, rec, await withdrawCall(vault, { to: bob, amount: 7n * E18, expiresAt: exp }), "InsufficientBalance");
  await reverts("an amount of zero", relayer, rec, await withdrawCall(vault, { to: bob, amount: 0n, expiresAt: exp }), "ZeroAmount");
  await reverts("ETH to the zero address", relayer, rec, await withdrawCall(vault, { to: ETH, amount: E18, expiresAt: exp }), "BadRecipient");
  await reverts("ETH to the recovery contract itself", relayer, rec, await withdrawCall(vault, { to: rec, amount: E18, expiresAt: exp }), "BadRecipient");
  await reverts("tokens to the recovery contract itself", relayer, rec, await withdrawCall(vault, { asset: token, to: rec, amount: E18, expiresAt: exp }), "BadRecipient");
  await reverts("tokens to the token contract", relayer, rec, await withdrawCall(vault, { asset: token, to: token, amount: E18, expiresAt: exp }), "BadRecipient");
  await reverts("an expiry in the past", relayer, rec, await withdrawCall(vault, { to: bob, amount: E18, expiresAt: t - 1 }), "Expired");
  await reverts("an expiry more than 7 days ahead", relayer, rec, await withdrawCall(vault, { to: bob, amount: E18, expiresAt: t + 8 * DAY }), "BadWindow");
  await reverts("a token the vault does not hold", relayer, rec, await withdrawCall(vault, { asset: bob, to: carol, amount: E18, expiresAt: exp }), "InsufficientBalance");
  // Signed in time, submitted after the expiry.
  const late = await withdrawCall(vault, { to: bob, amount: E18, expiresAt: (await now()) + 120 });
  await warp(300);
  await reverts("signatures submitted after their expiry", relayer, rec, late, "Expired");
  // A full 7-day window is accepted, and the second key can sign days after the first.
  const t2 = await now();
  const slow = await withdrawCall(vault, { to: bob, amount: E18, expiresAt: t2 + 7 * DAY - 60 });
  await warp(6 * DAY);
  const before = await ethBal(bob);
  await succeeds("withdraw signed six days before it is sent", relayer, rec, slow);
  ok((await ethBal(bob)) - before === E18, "bob got 1 ETH");
}

/* ----- tokens ----- */
{
  const exp = (await now()) + 3600;
  await succeeds("withdraw 200 tokens with keys B+C", relayer, rec, await withdrawCall(vault, { asset: token, to: bob, amount: 200n * E18, expiresAt: exp, by: [B, C] }));
  ok((await bal(token, bob)) === 200n * E18 && (await V.recovery.balanceOf(vault, token)) === 300n * E18 && (await V.recovery.totalHeld(token)) === 300n * E18, "token balances after the withdrawal");
  const sf = await deployCode(extra.SenderFeeToken);
  await mint(sf, alice, 200n * E18); // the sender pays 10% on top
  await approve(sf, alice, rec, 100n * E18);
  await succeeds("deposit a sender-fee token", alice, rec, V.recovery.depositTokenData(vault, sf, 100n * E18));
  await succeeds("withdraw 50 of the sender-fee token", relayer, rec, await withdrawCall(vault, { asset: sf, to: bob, amount: 50n * E18, expiresAt: exp }));
  ok((await V.recovery.balanceOf(vault, sf)) === 45n * E18 && (await bal(sf, rec)) === 45n * E18, "the sender-side fee is charged to this vault (100 − 50 − 5)");
}

/* ----- recipients ----- */
{
  const exp = (await now()) + 3600;
  const refuser = await deployCode(extra.Refuser);
  const before = await V.recovery.balanceOf(vault, ETH);
  await reverts("ETH to a recipient that refuses it", relayer, rec, await withdrawCall(vault, { to: refuser, amount: E18, expiresAt: exp }), "TransferFailed");
  ok((await V.recovery.balanceOf(vault, ETH)) === before, "a failed withdrawal keeps the balance");
  const re = await deployCode(extra.RecoveryReenterer);
  const data = await withdrawCall(vault, { to: re, amount: E18, expiresAt: exp });
  await tx(alice, re, V.calldata("arm(address,bytes)", ["address", "bytes"], [rec, data]));
  await succeeds("withdraw to a recipient that tries to take it again", relayer, rec, data);
  const [tried] = await callDecode(re, "tried()", [], [], ["bool"]);
  const [reentered] = await callDecode(re, "reentered()", [], [], ["bool"]);
  ok(tried && !reentered, "the second take fails (reentrancy guard, and the nonce has moved)");
  ok((await ethBal(re)) === E18, "the recipient got 1 ETH once");
}

/* ----- replacing a key ----- */
{
  const exp = (await now()) + 3600;
  const keys = await positions(vault);
  const iC = keys.indexOf(C.id);
  await reverts("replace a key with one already in the vault", relayer, rec, await keyCall(vault, { index: iC, identity: A.id, expiresAt: exp }), "BadKeys");
  await reverts("replace a key with zero", relayer, rec, await keyCall(vault, { index: iC, identity: "0x" + "00".repeat(32), expiresAt: exp }), "BadKeys");
  await reverts("replace position 3", relayer, rec, await keyCall(vault, { index: 3, identity: Y.id, expiresAt: exp }), "BadKeys");
  await reverts("replace a key with one signature twice", relayer, rec, await keyCall(vault, { index: iC, identity: Y.id, expiresAt: exp, by: [A, [X, keys.indexOf(B.id), A]] }), "WrongKey");
  // A withdrawal signature cannot be used to replace a key: the digests differ.
  const n = await V.recovery.nonceOf(vault);
  const wd = V.digests.recoveryWithdraw({ chainId, recovery: rec, vault, asset: ETH, to: bob, amount: E18, nonce: n, expiresAt: exp });
  const cross = await approvals(vault, wd, [[A], [B]]);
  await reverts("withdrawal signatures used to replace a key", relayer, rec, V.recovery.replaceKeyData({ vault, index: iC, next: Y.id, expiresAt: exp, approvals: cross }), "InvalidSignature");
  const r = await succeeds("replace the trusted person's key (C → Y) with keys A+B", relayer, rec, await keyCall(vault, { index: iC, identity: Y.id, expiresAt: exp }));
  const log = r.logs.find((l) => l.topics[0] === V.topic(V.EVENTS.RecoveryKeyReplaced));
  ok(log && log.topics[1] === vault && Number(BigInt(log.topics[2])) === iC, "KeyReplaced event: vault and position");
  const now3 = await positions(vault);
  ok(now3[iC] === Y.id && now3.includes(A.id) && now3.includes(B.id) && !now3.includes(C.id), "keysOf shows the new key at the same position");
  await reverts("the replaced key can no longer sign", relayer, rec, await withdrawCall(vault, { to: bob, amount: E18, expiresAt: exp, by: [A, [C, iC]] }), "WrongKey");
  const before = await ethBal(bob);
  await succeeds("withdraw with the new key and the paper key (Y+B)", relayer, rec, await withdrawCall(vault, { to: bob, amount: E18, expiresAt: exp, by: [Y, B] }));
  ok((await ethBal(bob)) - before === E18, "the new key works");
  // A lost device key: the paper key and the new trusted key replace it.
  const iA = now3.indexOf(A.id);
  await succeeds("replace the device key (A → X) with keys B+Y", relayer, rec, await keyCall(vault, { index: iA, identity: X.id, expiresAt: exp, by: [B, Y] }));
  ok((await positions(vault))[iA] === X.id, "the device key is replaced");
  await reverts("open a vault again with the original three keys", relayer, rec, V.recovery.openData([A.id, B.id, C.id]), "AlreadyOpen");
}

/* ----- vaults are separate ----- */
{
  const exp = (await now()) + 3600;
  const v2 = V.recovery.vaultId([A.id, C.id, Y.id]);
  await succeeds("open a second vault (A, C, Y)", relayer, rec, V.recovery.openData([A.id, C.id, Y.id]));
  await succeeds("deposit 1 ETH into it", bob, rec, V.recovery.depositData(v2), E18);
  // Keys of vault 1 (X, B) cannot sign for vault 2, and vault 2's signatures cannot move vault 1.
  await reverts("keys of another vault", relayer, rec, await withdrawCall(v2, { to: bob, amount: E18, expiresAt: exp, by: [[X, 0], [B, 1]] }), "WrongKey");
  const n1 = await V.recovery.nonceOf(vault);
  const d2 = V.digests.recoveryWithdraw({ chainId, recovery: rec, vault: v2, asset: ETH, to: bob, amount: E18, nonce: n1, expiresAt: exp });
  const s = await approvals(vault, d2, [[Y], [B]]);
  await reverts("signatures made for another vault", relayer, rec, V.recovery.withdrawData({ vault, asset: ETH, to: bob, amount: E18, expiresAt: exp, approvals: s }), "InvalidSignature");
  await succeeds("vault 2 withdraws with A+C", relayer, rec, await withdrawCall(v2, { to: bob, amount: E18, expiresAt: exp, by: [A, C] }));
  ok((await V.recovery.balanceOf(v2, ETH)) === 0n, "vault 2 is empty");
  ok((await V.recovery.vaultCount()) === 2, "vaultCount = 2");
}

/* ----- solvency ----- */
{
  const held = await V.recovery.totalHeld(ETH);
  ok(held === (await V.recovery.balanceOf(vault, ETH)) + (await V.recovery.balanceOf(V.recovery.vaultId([A.id, C.id, Y.id]), ETH)), "totalHeld(ETH) is the sum of the vaults");
  ok((await ethBal(rec)) === held, "the contract holds exactly totalHeld(ETH)");
  ok((await bal(token, rec)) === (await V.recovery.totalHeld(token)), "the contract holds exactly totalHeld(token)");
}

/* ----- the reviewed surface: no owner, admin or upgrade function ----- */
{
  const ids = Object.keys(artifact("VeriqRecovery").methodIdentifiers).map((s) => s.split("(")[0]).sort();
  const expected = ["ETH", "KEY_TYPEHASH", "MAX_WINDOW", "WITHDRAW_TYPEHASH", "balanceOf", "deposit", "depositToken", "keyDigest", "keysOf", "nonceOf", "open", "replaceKey", "totalHeld", "vaultCount", "vaultId", "verifier", "withdraw", "withdrawDigest"];
  ok(JSON.stringify(ids) === JSON.stringify(expected), "VeriqRecovery's functions are exactly the reviewed list (no owner, admin or upgrade function)");
}

const g = (k) => GAS[Object.keys(GAS).find((x) => x.startsWith(k))]?.toLocaleString("en-US");
console.log(`  gas: open ${g("open")}, deposit ${g("deposit 10 ETH")}, withdraw (2 signatures) ${g("withdraw 1 ETH")}, replace key ${g("replace the trusted")}`);
console.log(failures ? `${failures} failed, ${passes} passed` : `All ${passes} checks passed.`);
process.exit(failures ? 1 : 0);
