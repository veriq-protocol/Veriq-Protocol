// Adversarial tests for VeriqRegistry, VeriqVault and MLDSA44Verifier (internal review; the findings
// are described in audit/internal-review.md).
//
//   node contracts/test/adversarial.test.mjs                 registry/vault logic on the mock verifier, plus a
//                                                            section on the real ML-DSA-44 verifier
//   node contracts/test/adversarial.test.mjs --real          registry/vault logic with real ML-DSA-44 signatures
//   node contracts/test/adversarial.test.mjs --skip-verifier skip the real-verifier section
//   VERIQ_CONTRACTS_SRC=/path/to/src node ...                test another copy of contracts/src (e.g. a candidate fix)
//   VERIQ_CORE=/path/to/core.js node ...                     bundle another copy of src/lib/core.js (it needs its
//                                                            deployments.gen.json next to it)
//   ADV_SEED=<hex>                                           repeat the randomized (fuzz) tests
//   ADV_ONLY=<regex>                                         run only the tests whose label or name matches
//
// The contracts are compiled in memory from the sources; contracts/out is neither read nor written.
// The chain is a local anvil node (Foundry) started by chain.mjs; anvil must be installed.
// Helper contracts (hostile tokens, receivers, verifier doubles) are in Adversarial.sol.txt.
//
// Labels:
//   [M-01], [L-01], [L-02]  assert the correct behaviour for a reported finding. They failed on the reviewed
//                           code and pass since the fixes; they now guard against a regression.
//   [I-xx documents]        pin down behaviour reported as informational.
//   (no label)              properties that must keep holding.
// Registration, replacement and revocation go through small adapters that understand both the reviewed API
// (register to replace, revoke()) and the fixed one (rotate(...) and a signed revoke(address,uint64,bytes)).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import solc from "solc";
import { build } from "esbuild";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { shake256 } from "@noble/hashes/sha3.js";
import { startChain } from "./chain.mjs";
import { SETTINGS, OVERRIDES } from "../compile.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const REAL = process.argv.includes("--real");
const SKIP_VERIFIER = process.argv.includes("--skip-verifier");
const SRC = path.resolve(process.env.VERIQ_CONTRACTS_SRC || path.join(here, "..", "src"));
const SEED = process.env.ADV_SEED || crypto.randomBytes(8).toString("hex");

/* ============================== compile (in memory) ============================== */

function solcCompile(sources, settings, importDir) {
  const input = {
    language: "Solidity",
    sources,
    settings: {
      ...settings,
      metadata: { bytecodeHash: "none", appendCBOR: false },
      outputSelection: { "*": { "*": ["abi", "evm.bytecode.object", "evm.methodIdentifiers"] } },
    },
  };
  const imp = (p) => {
    try {
      return { contents: fs.readFileSync(path.join(importDir, p), "utf8") };
    } catch {
      return { error: `not found: ${p}` };
    }
  };
  const out = JSON.parse(solc.compile(JSON.stringify(input), { import: imp }));
  const errs = (out.errors || []).filter((e) => e.severity === "error");
  if (errs.length) throw new Error(errs.map((e) => e.formattedMessage).join("\n"));
  const result = {};
  for (const contracts of Object.values(out.contracts))
    for (const [name, c] of Object.entries(contracts))
      if (c.evm.bytecode.object) result[name] = { abi: c.abi, bytecode: "0x" + c.evm.bytecode.object, methods: c.evm.methodIdentifiers };
  return result;
}

function compileProtocol() {
  const files = fs.readdirSync(SRC).filter((f) => f.endsWith(".sol"));
  const src = (f) => ({ content: fs.readFileSync(path.join(SRC, f), "utf8") });
  const out = solcCompile(Object.fromEntries(files.filter((f) => !OVERRIDES[f]).map((f) => [f, src(f)])), SETTINGS, SRC);
  for (const f of files.filter((f) => OVERRIDES[f])) Object.assign(out, solcCompile({ [f]: src(f) }, OVERRIDES[f], SRC));
  return out;
}

console.log(`Adversarial tests · sources ${path.relative(process.cwd(), SRC) || "."} · ${REAL ? "real" : "mock"} verifier for registry/vault · seed ${SEED}`);
const P = compileProtocol();
const H = solcCompile(
  {
    "Mock.sol": { content: fs.readFileSync(path.join(here, "MockVerifier.sol.txt"), "utf8") },
    "Adversarial.sol": { content: fs.readFileSync(path.join(here, "Adversarial.sol.txt"), "utf8") },
  },
  SETTINGS,
  here,
);

// The browser core (src/lib/core.js), bundled for Node exactly as protocol.test.mjs does, into the OS temp dir.
const CORE = path.resolve(process.env.VERIQ_CORE || path.join(here, "../../src/lib/core.js"));
const coreFile = path.join(os.tmpdir(), `veriq-core-adversarial-${process.pid}-${Date.now()}.mjs`);
await build({ entryPoints: [CORE], bundle: true, format: "esm", platform: "neutral", outfile: coreFile, logLevel: "error", nodePaths: [path.join(here, "../../node_modules")] });
const V = await import(coreFile);
fs.rmSync(coreFile, { force: true });

/* ============================== chain + helpers ============================== */

const c = await startChain();
const [deployer, alice, bob, carol, relayer, mallory] = c.accounts;
const chainId = 4663;
const ETHER = 10n ** 18n;
const MAX64 = (1n << 64n) - 1n;
const MAX256 = (1n << 256n) - 1n;
const ZERO32 = "0x" + "00".repeat(32);
const ZERO_ADDR = V.ETH;

const hx = (v) => "0x" + BigInt(v).toString(16);
async function sendTx({ from = deployer, to, data = "0x", value = 0n, gas = 30_000_000 }) {
  const hash = await c.rpc("eth_sendTransaction", [{ from, ...(to ? { to } : {}), data, value: hx(value), gas: hx(gas) }]);
  return c.rpc("eth_getTransactionReceipt", [hash]);
}
async function revertData(tx) {
  const { from = deployer, to, data, value = 0n, gas = 30_000_000 } = tx;
  try {
    await c.rpc("eth_call", [{ from, to, data, value: hx(value), gas: hx(gas) }, "latest"]);
    return null;
  } catch (e) {
    return typeof e.data === "string" ? e.data : (e.data?.result ?? "0x");
  }
}
// Sends a transaction; when it fails, replays it with eth_call to recover the revert data.
async function attempt(tx) {
  const r = await sendTx(tx);
  const ok = r.status === "0x1";
  return { ok, r, logs: r.logs || [], err: ok ? null : ((await revertData(tx)) ?? "0x") };
}
const sel = (sig) => "0x" + V.toHex(V.keccak(sig).subarray(0, 4));
const ERRORS = ["InvalidSignature", "NotRegistered", "IdentityInUse", "AlreadyRegistered", "Expired", "BadWindow", "TransferFailed", "WrongKey", "InsufficientBalance", "ZeroAmount", "Reentrancy"];
const ERR = Object.fromEntries(ERRORS.map((n) => [n, sel(n + "()")]));
const errName = (d) => (d == null ? "ok" : !d || d === "0x" ? "empty revert" : (ERRORS.find((n) => ERR[n] === d.slice(0, 10)) ?? d.slice(0, 10)));
const read = async (to, sig, types, values, returns) => V.decode(returns, await c.call(to, V.calldata(sig, types, values)));
const read1 = async (...a) => (await read(...a))[0];
const now = async () => Number.parseInt((await c.rpc("eth_getBlockByNumber", ["latest", false])).timestamp, 16);
const ethBalance = async (a) => BigInt(await c.rpc("eth_getBalance", [a, "latest"]));
async function travel(seconds) {
  await c.rpc("evm_increaseTime", [seconds]);
  await c.rpc("evm_mine", []);
}
async function deploy(art, types = [], values = []) {
  const r = await sendTx({ data: art.bytecode + (types.length ? V.toHex(V.encode(types, values)) : "") });
  if (r.status !== "0x1") throw new Error("deploy failed");
  return r.contractAddress.toLowerCase();
}

// Deterministic randomness for the fuzz tests: SHAKE256(seed || counter).
let rngCtr = 0;
const randInt = (n) => Number(BigInt("0x" + Buffer.from(shake256(new Uint8Array([...Buffer.from(SEED, "hex"), ...Buffer.from(String(rngCtr++))]), { dkLen: 8 })).toString("hex")) % BigInt(n));
const pick = (list) => list[randInt(list.length)];

/* ---------- ML-DSA-44 signers (real, or the mock verifier's keccak(pk ‖ msg) prefix) ---------- */
function makeSigner(seedByte, real = REAL) {
  const { publicKey, secretKey } = ml_dsa44.keygen(new Uint8Array(32).fill(seedByte));
  const sign = (digest) => {
    const d = typeof digest === "string" ? V.fromHex(digest) : digest;
    if (real) return ml_dsa44.sign(d, secretKey);
    const sig = new Uint8Array(2420);
    sig.set(V.keccak(V.concat(publicKey, d)));
    return sig;
  };
  return { publicKey, secretKey, sign, id: "0x" + V.toHex(V.commitment(publicKey)) };
}

/* ---------- test runner ---------- */
const results = [];
let currentSection = "";
const section = (name) => {
  currentSection = name;
  console.log(`\n${name}`);
};
const ONLY = process.env.ADV_ONLY ? new RegExp(process.env.ADV_ONLY, "i") : null;
async function test(tag, name, fn) {
  if (ONLY && !ONLY.test(`${tag} ${name}`)) return;
  const t = { tag, name, section: currentSection, fails: [], notes: [] };
  const check = (cond, msg) => {
    if (!cond) t.fails.push(msg);
    return !!cond;
  };
  const note = (msg) => t.notes.push(msg);
  try {
    await fn(check, note);
  } catch (e) {
    t.fails.push("threw: " + String(e?.message || e).split("\n")[0]);
  }
  results.push(t);
  console.log(`  ${t.fails.length ? "✗ FAIL" : "✓ pass"}  ${tag ? `[${tag}] ` : ""}${name}`);
  for (const f of t.fails) console.log(`          - ${f}`);
  for (const n of t.notes) console.log(`          observed: ${n}`);
}

/* ---------- deployments ---------- */
const mockVerifier = await deploy(H.MockVerifier);
const realVerifier = REAL || !SKIP_VERIFIER ? await deploy(P.MLDSA44Verifier) : null;
const protocolVerifier = REAL ? realVerifier : mockVerifier;
const newRegistry = (verifier = protocolVerifier) => deploy(P.VeriqRegistry, ["address"], [verifier]);
const newVault = (verifier = protocolVerifier) => deploy(P.VeriqVault, ["address"], [verifier]);
const REG_METHODS = P.VeriqRegistry.methods;
const HAS_ROTATE = "rotate(bytes,bytes,uint64,bytes)" in REG_METHODS;
const HAS_SIGNED_REVOKE = "revoke(address,uint64,bytes)" in REG_METHODS;

/* ---------- registry helpers ---------- */
const reg = {
  identityOf: async (r, w) => {
    const [id, registeredAt, nonce, proofCount] = await read(r, "identityOf(address)", ["address"], [w], ["bytes32", "uint64", "uint256", "uint256"]);
    return { id, registeredAt, nonce, proofCount };
  },
  nonce: (r, w) => read1(r, "nonces(address)", ["address"], [w], ["uint256"]),
  walletOf: (r, id) => read1(r, "walletOf(bytes32)", ["bytes32"], [id], ["address"]),
  publicKeyOf: (r, w) => read1(r, "publicKeyOf(address)", ["address"], [w], ["bytes"]),
  size: (r) => read1(r, "directorySize()", [], [], ["uint256"]),
  directory: (r, s, n) => read(r, "directory(uint256,uint256)", ["uint256", "uint256"], [s, n], ["address[]", "bytes32[]"]),
  bindingDigest: async (r, w, id) => V.fromHex(await read1(r, "bindingDigest(address,bytes32)", ["address", "bytes32"], [w, id], ["bytes32"])),
  unbindDigest: async (r, w, id, next, nonce, exp) =>
    V.fromHex(await read1(r, "unbindDigest(address,bytes32,bytes32,uint256,uint64)", ["address", "bytes32", "bytes32", "uint256", "uint64"], [w, id, next, nonce, exp], ["bytes32"])),
};
// First registration: the new key signs the contract's own binding digest.
async function legitRegister(r, wallet, S) {
  const sig = S.sign(await reg.bindingDigest(r, wallet, S.id));
  const data = V.registry.registerData(S.publicKey, sig);
  return { ...(await attempt({ from: wallet, to: r, data })), data };
}
// Replacement authorized by both keys (current API: register() again; proposed fix: rotate()).
async function legitReplace(r, wallet, oldS, newS) {
  const bind = newS.sign(await reg.bindingDigest(r, wallet, newS.id));
  if (!HAS_ROTATE) return attempt({ from: wallet, to: r, data: V.registry.registerData(newS.publicKey, bind) });
  const exp = (await now()) + 600;
  const unbind = oldS.sign(await reg.unbindDigest(r, wallet, oldS.id, newS.id, await reg.nonce(r, wallet), exp));
  return attempt({ from: wallet, to: r, data: V.calldata("rotate(bytes,bytes,uint64,bytes)", ["bytes", "bytes", "uint64", "bytes"], [newS.publicKey, bind, exp, unbind]) });
}
// Revocation authorized by the wallet AND its current key (current API: revoke(); proposed fix: signed revoke).
async function legitRevoke(r, wallet, S, submitter = wallet) {
  if (!HAS_SIGNED_REVOKE) return attempt({ from: wallet, to: r, data: V.registry.revokeData() });
  const exp = (await now()) + 600;
  const sig = S.sign(await reg.unbindDigest(r, wallet, S.id, ZERO32, await reg.nonce(r, wallet), exp));
  return attempt({ from: submitter, to: r, data: V.calldata("revoke(address,uint64,bytes)", ["address", "uint64", "bytes"], [wallet, exp, sig]) });
}
async function signedProof(r, wallet, S, o = {}) {
  const t = await now();
  const f = { chainId, registry: r, wallet, identity: S.id, nonce: await reg.nonce(r, wallet), issuedAt: t, expiresAt: t + 300, ...o };
  const sig = S.sign(V.digests.proof(f));
  return { ...f, sig, data: V.registry.publishProofData(wallet, f.issuedAt, f.expiresAt, sig) };
}
// Attested transfer (asset = ETH -> transfer(), else transferToken()).
async function signedTransfer(r, wallet, S, o = {}) {
  const f = { chainId, registry: r, wallet, identity: S.id, asset: ZERO_ADDR, to: bob, amount: 1n, nonce: await reg.nonce(r, wallet), expiresAt: (await now()) + 600, ...o };
  const sig = S.sign(V.digests.transfer(f));
  const data = f.asset === ZERO_ADDR ? V.registry.transferData(f.to, f.expiresAt, sig) : V.registry.transferTokenData(f.asset, f.to, f.amount, f.expiresAt, sig);
  return { ...f, sig, data, value: f.asset === ZERO_ADDR ? f.amount : 0n };
}

/* ---------- vault helpers ---------- */
const vault = {
  balanceOf: (v, id, asset = ZERO_ADDR) => read1(v, "balanceOf(bytes32,address)", ["bytes32", "address"], [id, asset], ["uint256"]),
  nonceOf: (v, id) => read1(v, "nonceOf(bytes32)", ["bytes32"], [id], ["uint256"]),
  totalHeld: (v, asset = ZERO_ADDR) => read1(v, "totalHeld(address)", ["address"], [asset], ["uint256"]),
};
async function signedWithdraw(v, S, o = {}) {
  const f = { chainId, vault: v, identity: S.id, asset: ZERO_ADDR, to: bob, amount: 1n, nonce: await vault.nonceOf(v, S.id), expiresAt: (await now()) + 600, ...o };
  const sig = (o.signer || S).sign(V.digests.withdraw(f));
  const data = V.vault.withdrawData({ identity: o.submitIdentity ?? f.identity, asset: f.asset, to: f.to, amount: f.amount, expiresAt: f.expiresAt, publicKey: o.publicKey ?? S.publicKey, signature: sig });
  return { ...f, sig, data };
}
const depositEth = (v, id, amount, from = carol) => attempt({ from, to: v, data: V.vault.depositData(id), value: amount });

/* ---------- tokens and attacker contracts ---------- */
const tok = {
  mint: (t, to, amount) => sendTx({ to: t, data: V.calldata("mint(address,uint256)", ["address", "uint256"], [to, amount]) }),
  approve: (t, from, spender, amount) => sendTx({ from, to: t, data: V.erc20.approveData(spender, amount) }),
  balanceOf: (t, a) => read1(t, "balanceOf(address)", ["address"], [a], ["uint256"]),
};
async function fundedToken(art, holder, spender, amount = 10_000n) {
  const t = await deploy(art);
  await tok.mint(t, holder, amount);
  await tok.approve(t, holder, spender, MAX256);
  return t;
}
const arm = (R, target, payload, value = 0n, max = 1) =>
  sendTx({ to: R, data: V.calldata("arm(address,bytes,uint256,uint256)", ["address", "bytes", "uint256", "uint256"], [target, payload, value, max]) });
const execAs = (R, to, data, value = 0n) => attempt({ to: R, data: V.calldata("exec(address,bytes,uint256)", ["address", "bytes", "uint256"], [to, data, value]), value });
async function reState(R) {
  return {
    attempts: await read1(R, "attempts()", [], [], ["uint256"]),
    lastOk: await read1(R, "lastOk()", [], [], ["bool"]),
    lastReturn: "0x" + V.toHex(await read1(R, "lastReturn()", [], [], ["bytes"])),
  };
}
const logsOf = (res, sig) => res.logs.filter((l) => l.topics[0] === V.topic(sig));
const topicAddr = (t) => "0x" + t.slice(26);

/* ================================================================================================
   Registry: identity replacement and revocation
   ================================================================================================ */
section("Registry: identity replacement and revocation (M-01, L-01)");

await test("M-01", "a wallet key alone (e.g. a broken ECDSA key) cannot replace a registered ML-DSA-44 identity", async (check) => {
  const r = await newRegistry();
  const A = makeSigner(11);
  const E = makeSigner(66); // the attacker's own ML-DSA-44 key
  check((await legitRegister(r, alice, A)).ok, "setup: alice registers A");
  // The attacker holds alice's ECDSA key but not A. It binds its own key E with a transaction from alice.
  const res = await attempt({ from: alice, to: r, data: V.registry.registerData(E.publicKey, E.sign(await reg.bindingDigest(r, alice, E.id))) });
  const { id } = await reg.identityOf(r, alice);
  check(id === A.id, `register() from alice's wallet replaced A with ${id === E.id ? "the attacker's key E" : id} without any signature from A (tx ${res.ok ? "succeeded" : "reverted: " + errName(res.err)})`);
});

await test("M-01", "a wallet key alone cannot revoke the identity", async (check) => {
  const r = await newRegistry();
  const A = makeSigner(12);
  check((await legitRegister(r, alice, A)).ok, "setup: alice registers A");
  const res = await attempt({ from: alice, to: r, data: V.calldata("revoke()") });
  const { id } = await reg.identityOf(r, alice);
  check(id === A.id, `revoke() with no ML-DSA-44 signature removed alice's identity (tx ${res.ok ? "succeeded" : "reverted"})`);
});

await test("M-01", "impact: after a wallet-only key swap, the attacker's ML-DSA-44 key cannot publish proofs or attest transfers for alice", async (check) => {
  const r = await newRegistry();
  const A = makeSigner(13);
  const E = makeSigner(67);
  check((await legitRegister(r, alice, A)).ok, "setup: alice registers A");
  await attempt({ from: alice, to: r, data: V.registry.registerData(E.publicKey, E.sign(await reg.bindingDigest(r, alice, E.id))) }); // the swap
  const p = await signedProof(r, alice, E);
  const pr = await attempt({ from: mallory, to: r, data: p.data });
  check(!pr.ok, "a proof of possession for alice signed by the attacker's key E was published (it passes PROTOCOL.md checks 1-4)");
  const t = await signedTransfer(r, alice, E, { to: mallory, amount: ETHER });
  const tr = await attempt({ from: alice, to: r, data: t.data, value: t.value });
  check(!tr.ok, "an attested transfer from alice signed by the attacker's key E succeeded and emitted TransferAttested");
});

await test("M-01", "the ML-DSA-44 key holder can release its key from a wallet whose ECDSA key is compromised", async (check) => {
  const r = await newRegistry();
  const A = makeSigner(14);
  check((await legitRegister(r, alice, A)).ok, "setup: alice registers A");
  // alice's wallet is compromised and its new controller will never call revoke(). A's holder moves to bob.
  if (HAS_SIGNED_REVOKE) check((await legitRevoke(r, alice, A, bob)).ok, "a revoke signed by A and submitted by bob failed");
  else check(false, "no function lets the ML-DSA-44 key release its binding: only revoke() from alice's wallet can");
  const b = await legitRegister(r, bob, A);
  check(b.ok, `bob cannot register A while the compromised wallet holds it (${errName(b.err)})`);
});

await test("L-01", "a binding signature is single-use: replaying a register() call after that binding was revoked fails", async (check) => {
  const r = await newRegistry();
  const A = makeSigner(15);
  const first = await legitRegister(r, alice, A);
  check(first.ok, "setup: alice registers A");
  check((await legitRevoke(r, alice, A)).ok, "setup: the binding is revoked");
  const replay = await attempt({ from: alice, to: r, data: first.data });
  const { id } = await reg.identityOf(r, alice);
  check(!replay.ok && id === ZERO32, "the old binding signature bound A to alice again, without a fresh signature from A");
});

await test("L-01", "a wallet the key has left cannot reclaim it with a stale binding signature and lock out the key's next wallet", async (check) => {
  const r = await newRegistry();
  const A = makeSigner(16);
  const first = await legitRegister(r, alice, A);
  check(first.ok, "setup: A on alice");
  check((await legitRevoke(r, alice, A)).ok, "setup: A leaves alice");
  check((await legitRegister(r, bob, A)).ok, "setup: A on bob");
  check((await legitRevoke(r, bob, A)).ok, "setup: A leaves bob (moving to carol)");
  await attempt({ from: alice, to: r, data: first.data }); // whoever controls alice's wallet replays its old binding
  const toCarol = await legitRegister(r, carol, A);
  check(toCarol.ok, `carol cannot register A: alice's wallet reclaimed it with a stale binding signature (${errName(toCarol.err)})`);
});

await test("", "a binding signature only works for the wallet it names (bob cannot submit alice's)", async (check) => {
  const r = await newRegistry();
  const A = makeSigner(17);
  const sig = A.sign(await reg.bindingDigest(r, alice, A.id));
  const res = await attempt({ from: bob, to: r, data: V.registry.registerData(A.publicKey, sig) });
  check(!res.ok && errName(res.err) === "InvalidSignature", `expected InvalidSignature, got ${errName(res.err)}`);
});

await test("", "revoke and re-register keep the nonce monotonic: a proof published before the revoke cannot be replayed", async (check) => {
  const r = await newRegistry();
  const A = makeSigner(18);
  check((await legitRegister(r, alice, A)).ok, "setup: register");
  const p = await signedProof(r, alice, A);
  check((await attempt({ from: relayer, to: r, data: p.data })).ok, "setup: proof published");
  check((await legitRevoke(r, alice, A)).ok, "setup: revoke");
  check((await legitRegister(r, alice, A)).ok, "setup: register again");
  check(!(await attempt({ from: relayer, to: r, data: p.data })).ok, "the old proof was accepted again");
  check((await reg.nonce(r, alice)) > p.nonce, "the nonce went backwards");
});

await test("", `directory invariants hold under random register / replace / revoke sequences (${REAL ? 12 : 60} operations)`, async (check) => {
  const r = await newRegistry();
  const wallets = [alice, bob, carol, relayer, mallory];
  const keys = [21, 22, 23, 24, 25, 26, 27].map((s) => makeSigner(s));
  const state = new Map(); // wallet -> key index
  for (let step = 0; step < (REAL ? 12 : 60); step++) {
    const w = pick(wallets);
    const cur = state.get(w);
    if (cur !== undefined && randInt(3) === 0) {
      const res = await legitRevoke(r, w, keys[cur]);
      if (check(res.ok, `step ${step}: revoke failed (${errName(res.err)})`)) state.delete(w);
    } else {
      const k = randInt(keys.length);
      const holder = [...state].find(([, ki]) => ki === k)?.[0];
      const res = cur === undefined ? await legitRegister(r, w, keys[k]) : await legitReplace(r, w, keys[cur], keys[k]);
      const expected = holder === undefined || holder === w;
      check(res.ok === expected, `step ${step}: ${cur === undefined ? "register" : "replace"} key ${k} on ${w.slice(0, 8)} ${res.ok ? "succeeded" : "failed: " + errName(res.err)}, expected ${expected ? "success" : "IdentityInUse"}`);
      if (res.ok) state.set(w, k);
    }
    const size = await reg.size(r);
    const [ws, ids] = await reg.directory(r, 0, 100);
    check(Number(size) === state.size && ws.length === state.size, `step ${step}: directory size ${size} / ${ws.length}, expected ${state.size}`);
    check(new Set(ws).size === ws.length, `step ${step}: duplicate wallet in the directory`);
    for (let i = 0; i < ws.length; i++) {
      const ki = state.get(ws[i]);
      check(ki !== undefined && ids[i] === keys[ki].id, `step ${step}: directory entry ${i} (${ws[i].slice(0, 8)}) is wrong`);
      check((await reg.walletOf(r, ids[i])) === ws[i], `step ${step}: walletOf(entry ${i}) does not point back`);
    }
    for (const [ki, K] of keys.entries())
      if (![...state.values()].includes(ki)) check((await reg.walletOf(r, K.id)) === ZERO_ADDR, `step ${step}: unbound key ${ki} still has walletOf set`);
  }
});

await test("", "directory() and proofsOf() cannot overflow or revert for extreme start / count", async (check) => {
  const r = await newRegistry();
  const A = makeSigner(28);
  check((await legitRegister(r, alice, A)).ok, "setup: register");
  check((await attempt({ from: relayer, to: r, data: (await signedProof(r, alice, A)).data })).ok, "setup: one proof");
  for (const [s, n, want] of [[0n, MAX256, 1], [1n, MAX256, 0], [MAX256, MAX256, 0], [MAX256, 0n, 0], [0n, 0n, 0], [0n, 1n, 1]]) {
    try {
      const [ws] = await reg.directory(r, s, n);
      check(ws.length === want, `directory(${s === MAX256 ? "max" : s}, ${n === MAX256 ? "max" : n}) returned ${ws.length} entries, expected ${want}`);
      const raw = await c.call(r, V.calldata("proofsOf(address,uint256,uint256)", ["address", "uint256", "uint256"], [alice, s, n]));
      const [list] = V.decode(["tuple(uint256,bytes32,bytes32,uint64,uint64,uint64)[]"], raw);
      check(list.length === want, `proofsOf(${s === MAX256 ? "max" : s}, ${n === MAX256 ? "max" : n}) returned ${list.length}, expected ${want}`);
    } catch (e) {
      check(false, `directory/proofsOf(${s}, ${n}) reverted: ${e.message}`);
    }
  }
});

await test("", "IdentityRegistered / IdentityRevoked carry the right identities", async (check) => {
  const r = await newRegistry();
  const A = makeSigner(29);
  const B = makeSigner(30);
  const r1 = await legitRegister(r, alice, A);
  const e1 = logsOf(r1, V.EVENTS.IdentityRegistered)[0];
  check(e1 && topicAddr(e1.topics[1]) === alice && e1.topics[2] === A.id && e1.data === ZERO32, "first IdentityRegistered is wrong");
  const r2 = await legitReplace(r, alice, A, B);
  const e2 = logsOf(r2, V.EVENTS.IdentityRegistered)[0];
  check(e2 && e2.topics[2] === B.id && e2.data === A.id, "IdentityRegistered on replacement does not name the previous identity");
  const r3 = await legitRevoke(r, alice, B);
  const e3 = logsOf(r3, V.EVENTS.IdentityRevoked)[0];
  check(e3 && topicAddr(e3.topics[1]) === alice && e3.topics[2] === B.id, "IdentityRevoked is wrong");
});

/* ================================================================================================
   Registry: signatures, nonces and windows
   ================================================================================================ */
section("Registry: replay, nonces and time windows");

await test("", "a proof signature does not replay across registry, chain id, wallet, identity, nonce or window", async (check) => {
  const r1 = await newRegistry();
  const r2 = await newRegistry();
  const A = makeSigner(31);
  const B = makeSigner(32);
  for (const r of [r1, r2]) check((await legitRegister(r, alice, A)).ok, "setup: alice registers A");
  check((await legitRegister(r1, bob, B)).ok, "setup: bob registers B");
  const p = await signedProof(r1, alice, A);
  const sub = (r, wallet, issuedAt, expiresAt, sig) => attempt({ from: relayer, to: r, data: V.registry.publishProofData(wallet, issuedAt, expiresAt, sig) });
  const variant = async (o) => (await signedProof(r1, alice, A, { issuedAt: p.issuedAt, expiresAt: p.expiresAt, ...o })).sig;
  check(!(await sub(r2, alice, p.issuedAt, p.expiresAt, p.sig)).ok, "accepted on another registry");
  check(!(await sub(r1, alice, p.issuedAt, p.expiresAt, await variant({ chainId: 1 }))).ok, "accepted with chainId 1");
  check(!(await sub(r1, bob, p.issuedAt, p.expiresAt, p.sig)).ok, "accepted for another wallet");
  check(!(await sub(r1, alice, p.issuedAt, p.expiresAt, await variant({ identity: B.id }))).ok, "accepted with another identity in the digest");
  check(!(await sub(r1, alice, p.issuedAt, p.expiresAt, await variant({ nonce: p.nonce + 1n }))).ok, "accepted with a future nonce");
  check(!(await sub(r1, alice, p.issuedAt, p.expiresAt + 1, p.sig)).ok, "accepted with a changed expiresAt");
  check(!(await sub(r1, alice, p.issuedAt - 1, p.expiresAt, p.sig)).ok, "accepted with a changed issuedAt");
  check((await sub(r1, alice, p.issuedAt, p.expiresAt, p.sig)).ok, "the genuine proof was rejected");
  check(!(await sub(r1, alice, p.issuedAt, p.expiresAt, p.sig)).ok, "the genuine proof was accepted twice");
});

await test("", "signatures do not cross functions or contracts (binding / proof / transfer / token transfer / withdraw)", async (check) => {
  const r = await newRegistry();
  const v = await newVault();
  const A = makeSigner(33);
  check((await legitRegister(r, alice, A)).ok, "setup: register");
  check((await depositEth(v, A.id, ETHER)).ok, "setup: vault deposit");
  const token = await fundedToken(H.TestToken, alice, r);
  const n = await reg.nonce(r, alice);
  const exp = (await now()) + 600;
  const t = await signedTransfer(r, alice, A, { to: carol, amount: 5n, expiresAt: exp });
  const p = await signedProof(r, alice, A, { expiresAt: exp });
  const w = await signedWithdraw(v, A, { to: carol, amount: 5n, expiresAt: exp });
  const bind = A.sign(await reg.bindingDigest(r, alice, A.id));
  check(!(await attempt({ from: relayer, to: r, data: V.registry.publishProofData(alice, p.issuedAt, exp, t.sig) })).ok, "transfer signature accepted as a proof");
  check(!(await attempt({ from: relayer, to: r, data: V.registry.publishProofData(alice, p.issuedAt, exp, bind) })).ok, "binding signature accepted as a proof");
  check(!(await attempt({ from: relayer, to: r, data: V.registry.publishProofData(alice, p.issuedAt, exp, w.sig) })).ok, "withdraw signature accepted as a proof");
  check(!(await attempt({ from: alice, to: r, data: V.registry.transferData(carol, exp, p.sig), value: 5n })).ok, "proof signature accepted as a transfer");
  check(!(await attempt({ from: alice, to: r, data: V.registry.transferData(carol, exp, w.sig), value: 5n })).ok, "withdraw signature accepted as a transfer");
  check(!(await attempt({ from: alice, to: r, data: V.registry.transferTokenData(token, carol, 5n, exp, t.sig) })).ok, "ETH transfer signature accepted for a token");
  check(!(await attempt({ from: relayer, to: v, data: V.vault.withdrawData({ identity: A.id, asset: ZERO_ADDR, to: carol, amount: 5n, expiresAt: exp, publicKey: A.publicKey, signature: t.sig }) })).ok, "transfer signature accepted as a withdrawal");
  check((await reg.nonce(r, alice)) === n, "a failed attempt consumed the nonce");
  check((await attempt({ from: alice, to: r, data: t.data, value: t.value })).ok, "the genuine transfer was rejected");
  check((await attempt({ from: relayer, to: v, data: w.data })).ok, "the genuine withdrawal was rejected");
});

await test("", "time windows: issuedAt skew, 1-day window, expiry and uint64 extremes", async (check) => {
  const r = await newRegistry();
  const A = makeSigner(34);
  check((await legitRegister(r, alice, A)).ok, "setup: register");
  // Offsets are relative to the latest block, read just before each call; margins are >= 60 s.
  const pr = async (di, de) => {
    const t = await now();
    return attempt({ from: relayer, to: r, data: (await signedProof(r, alice, A, { issuedAt: di === null ? 0 : t + di, expiresAt: de === null ? MAX64 : t + de })).data });
  };
  const tf = async (de) => {
    const t = await now();
    const x = await signedTransfer(r, alice, A, { expiresAt: de === null ? MAX64 : BigInt(t + de), to: carol, amount: 1n });
    return attempt({ from: alice, to: r, data: x.data, value: x.value });
  };
  const expect = (res, name, label) => check(res.ok ? name === "ok" : errName(res.err) === name, `${label}: got ${res.ok ? "ok" : errName(res.err)}, expected ${name}`);
  expect(await pr(700, 900), "BadWindow", "proof issued 700 s in the future (skew is 600 s)");
  expect(await pr(-100, -100 + 86_401), "BadWindow", "proof window of 1 day + 1 s");
  expect(await pr(120, 120), "BadWindow", "proof with expiresAt == issuedAt");
  expect(await pr(-900, -600), "Expired", "proof that expired");
  expect(await pr(null, null), "BadWindow", "proof with issuedAt 0, expiresAt 2^64 - 1");
  expect(await tf(null), "BadWindow", "transfer with expiresAt 2^64 - 1");
  expect(await tf(-60), "Expired", "transfer that expired");
  expect(await tf(86_400 + 120), "BadWindow", "transfer expiring in 1 day + 2 min");
  expect(await pr(500, 800), "ok", "proof issued 500 s in the future (inside the skew)");
  expect(await pr(-100, -100 + 86_400), "ok", "proof window of exactly 1 day");
  expect(await tf(86_400 - 120), "ok", "transfer expiring in 1 day - 2 min");
});

await test("I-02 documents", "MAX_WINDOW bounds the time left at submission, not the validity period: a far-future expiry becomes valid later", async (check) => {
  const r = await newRegistry();
  const A = makeSigner(35);
  check((await legitRegister(r, alice, A)).ok, "setup: register");
  const x = await signedTransfer(r, alice, A, { to: carol, amount: 7n, expiresAt: (await now()) + 2 * 86_400 });
  const early = await attempt({ from: alice, to: r, data: x.data, value: x.value });
  check(!early.ok && errName(early.err) === "BadWindow", `submitted at once: expected BadWindow, got ${errName(early.err)}`);
  await travel(86_400 + 3_600);
  const later = await attempt({ from: alice, to: r, data: x.data, value: x.value });
  check(later.ok, "the same signature should be accepted ~25 h later (that is the documented behaviour)");
});

await test("I-01 documents", "an unpublished proof can be published by anyone and consumes the nonce shared with a pending transfer", async (check) => {
  const r = await newRegistry();
  const A = makeSigner(36);
  check((await legitRegister(r, alice, A)).ok, "setup: register");
  const proof = await signedProof(r, alice, A); // e.g. exported as a proof file, not yet published
  const transfer = await signedTransfer(r, alice, A, { to: carol, amount: 9n }); // same nonce
  check((await attempt({ from: mallory, to: r, data: proof.data })).ok, "mallory publishes alice's proof");
  const res = await attempt({ from: alice, to: r, data: transfer.data, value: transfer.value });
  check(!res.ok && errName(res.err) === "InvalidSignature", `alice's pending transfer should now fail with InvalidSignature, got ${res.ok ? "ok" : errName(res.err)}`);
});

await test("", "an under-funded verification (verifier out of gas) reverts and never consumes a nonce", async (check) => {
  const burner = await deploy(H.GasBurnerVerifier);
  const r = await newRegistry(burner);
  const A = makeSigner(37);
  check((await legitRegister(r, alice, A)).ok, "setup: register");
  const n = await reg.nonce(r, alice);
  const p = await signedProof(r, alice, A);
  let sawFailure = false;
  for (const gas of [250_000, 400_000, 600_000, 900_000, 1_200_000, 3_000_000]) {
    const res = await attempt({ from: relayer, to: r, data: p.data, gas });
    const after = await reg.nonce(r, alice);
    if (!res.ok) {
      sawFailure = true;
      check(after === n, `gas ${gas}: failed but the nonce moved`);
    } else {
      check(after === n + 1n, `gas ${gas}: succeeded but nonce is ${after}`);
      break;
    }
  }
  check(sawFailure, "no gas limit made the verification fail (test setup)");
  check((await reg.nonce(r, alice)) === n + 1n, "the proof never went through with enough gas");
});

await test("", "an attested transfer is bound to msg.sender: other wallets cannot submit alice's signature", async (check) => {
  const r = await newRegistry();
  const A = makeSigner(38);
  const B = makeSigner(39);
  check((await legitRegister(r, alice, A)).ok, "setup: alice");
  check((await legitRegister(r, bob, B)).ok, "setup: bob");
  const x = await signedTransfer(r, alice, A, { to: carol, amount: 3n });
  const byBob = await attempt({ from: bob, to: r, data: x.data, value: x.value });
  const byCarol = await attempt({ from: carol, to: r, data: x.data, value: x.value });
  check(!byBob.ok && !byCarol.ok, "another wallet executed alice's attested transfer");
});

/* ================================================================================================
   Registry: hostile receivers and tokens
   ================================================================================================ */
section("Registry: hostile receivers and tokens");

await test("", "ETH transfer to a reentrant receiver: reentering with a proof for the in-flight nonce fails (nonce consumed first)", async (check) => {
  const r = await newRegistry();
  const A = makeSigner(40);
  check((await legitRegister(r, alice, A)).ok, "setup: register");
  const R = await deploy(H.Reenterer);
  const n = await reg.nonce(r, alice);
  const p = await signedProof(r, alice, A); // signed for nonce n
  await arm(R, r, p.data);
  const x = await signedTransfer(r, alice, A, { to: R, amount: ETHER });
  const res = await attempt({ from: alice, to: r, data: x.data, value: x.value });
  check(res.ok, `attested transfer to the receiver failed (${errName(res.err)})`);
  const s = await reState(R);
  check(s.attempts === 1n && !s.lastOk && errName(s.lastReturn) === "InvalidSignature", `reentrant publishProof: ok=${s.lastOk}, ${errName(s.lastReturn)}`);
  check((await ethBalance(R)) === ETHER && (await reg.nonce(r, alice)) === n + 1n && (await ethBalance(r)) === 0n, "balances or nonce wrong after the transfer");
});

await test("", "ETH transfer to a receiver that reverts: the call reverts and the nonce is kept", async (check) => {
  const r = await newRegistry();
  const A = makeSigner(41);
  check((await legitRegister(r, alice, A)).ok, "setup: register");
  const R = await deploy(H.Reenterer);
  await sendTx({ to: R, data: V.calldata("setRejectEth(bool)", ["bool"], [true]) });
  const n = await reg.nonce(r, alice);
  const x = await signedTransfer(r, alice, A, { to: R, amount: 5n });
  const res = await attempt({ from: alice, to: r, data: x.data, value: x.value });
  check(!res.ok && errName(res.err) === "TransferFailed", `expected TransferFailed, got ${res.ok ? "ok" : errName(res.err)}`);
  check((await reg.nonce(r, alice)) === n, "nonce consumed");
});

await test("", "transferToken: no-return token works; false-returning, code-less and revert-on-zero tokens revert and keep the nonce", async (check) => {
  const r = await newRegistry();
  const A = makeSigner(42);
  check((await legitRegister(r, alice, A)).ok, "setup: register");
  const noRet = await fundedToken(H.NoReturnToken, alice, r);
  const falseTok = await fundedToken(H.FalseToken, alice, r);
  const zeroTok = await fundedToken(H.RevertOnZeroToken, alice, r);
  const run = async (asset, amount) => {
    const x = await signedTransfer(r, alice, A, { asset, to: carol, amount });
    return attempt({ from: alice, to: r, data: x.data });
  };
  const ok1 = await run(noRet, 100n);
  check(ok1.ok && (await tok.balanceOf(noRet, carol)) === 100n, `no-return token: ${errName(ok1.err)}`);
  const n = await reg.nonce(r, alice);
  for (const [label, asset, amount] of [["false-returning token", falseTok, 100n], ["code-less token address", bob, 100n], ["revert-on-zero token, amount 0", zeroTok, 0n]]) {
    const res = await run(asset, amount);
    check(!res.ok && errName(res.err) === "TransferFailed", `${label}: expected TransferFailed, got ${res.ok ? "ok" : errName(res.err)}`);
  }
  check((await reg.nonce(r, alice)) === n, "a failed token transfer consumed the nonce");
});

await test("I-08 documents", "fee-on-transfer token: TransferAttested reports the signed amount, the recipient receives less", async (check) => {
  const r = await newRegistry();
  const A = makeSigner(43);
  check((await legitRegister(r, alice, A)).ok, "setup: register");
  const fot = await fundedToken(H.FeeOnTransferToken, alice, r);
  const x = await signedTransfer(r, alice, A, { asset: fot, to: carol, amount: 100n });
  const res = await attempt({ from: alice, to: r, data: x.data });
  const ev = logsOf(res, V.EVENTS.TransferAttested)[0];
  const [amount] = ev ? V.decode(["uint256"], ev.data) : [null];
  check(res.ok && amount === 100n && (await tok.balanceOf(fot, carol)) === 90n, "expected event amount 100 and 90 received");
});

/* ================================================================================================
   Vault
   ================================================================================================ */
section("Vault: reentrancy, hostile tokens, accounting");

await test("", "ETH withdraw to a reentrant receiver: reentering withdraw with a valid next-nonce signature fails with Reentrancy()", async (check) => {
  const v = await newVault();
  const A = makeSigner(50);
  check((await depositEth(v, A.id, 3n * ETHER)).ok, "setup: deposit");
  const R = await deploy(H.Reenterer);
  const n = await vault.nonceOf(v, A.id);
  const second = await signedWithdraw(v, A, { to: mallory, amount: ETHER, nonce: n + 1n });
  await arm(R, v, second.data);
  const first = await signedWithdraw(v, A, { to: R, amount: ETHER });
  const res = await attempt({ from: relayer, to: v, data: first.data });
  check(res.ok, `outer withdraw failed (${errName(res.err)})`);
  const s = await reState(R);
  check(s.attempts === 1n && !s.lastOk && errName(s.lastReturn) === "Reentrancy", `reentrant withdraw: ok=${s.lastOk}, ${errName(s.lastReturn)}`);
  check((await vault.balanceOf(v, A.id)) === 2n * ETHER && (await vault.nonceOf(v, A.id)) === n + 1n, "vault state wrong after the outer withdraw");
  check((await attempt({ from: relayer, to: v, data: second.data })).ok, "the next-nonce withdrawal should still work normally afterwards");
});

await test("", "reentering deposit() during an ETH withdraw keeps totalHeld == sum of balances == ETH held", async (check) => {
  const v = await newVault();
  const A = makeSigner(51);
  const B = makeSigner(52);
  check((await depositEth(v, A.id, 2n * ETHER)).ok, "setup: deposit");
  const R = await deploy(H.Reenterer);
  await arm(R, v, V.vault.depositData(B.id), ETHER / 2n);
  const res = await attempt({ from: relayer, to: v, data: (await signedWithdraw(v, A, { to: R, amount: ETHER })).data });
  check(res.ok, "withdraw failed");
  check((await reState(R)).lastOk, "the reentrant deposit should be allowed");
  const a = await vault.balanceOf(v, A.id);
  const b = await vault.balanceOf(v, B.id);
  const total = await vault.totalHeld(v);
  check(a === ETHER && b === ETHER / 2n && total === a + b && (await ethBalance(v)) === total, `accounting: A ${a}, B ${b}, totalHeld ${total}`);
});

await test("", "ERC-777-style sender hook cannot reenter depositToken; only the received amount is credited", async (check) => {
  const v = await newVault();
  const A = makeSigner(53);
  const T = await deploy(H.HookToken);
  const R = await deploy(H.Reenterer);
  await tok.mint(T, R, 1_000n);
  await execAs(R, T, V.erc20.approveData(v, MAX256));
  await execAs(R, T, V.calldata("registerHooks()"));
  await arm(R, v, V.vault.depositTokenData(A.id, T, 100n));
  const res = await execAs(R, v, V.vault.depositTokenData(A.id, T, 100n));
  check(res.ok, `deposit failed (${errName(res.err)})`);
  const s = await reState(R);
  check(s.attempts === 1n && !s.lastOk && errName(s.lastReturn) === "Reentrancy", `reentrant depositToken: ok=${s.lastOk}, ${errName(s.lastReturn)}`);
  check((await vault.balanceOf(v, A.id, T)) === 100n && (await vault.totalHeld(v, T)) === 100n && (await tok.balanceOf(T, v)) === 100n, "double credit or wrong credit");
});

await test("", "ERC-777-style receiver hook on a token withdrawal cannot reenter withdraw", async (check) => {
  const v = await newVault();
  const A = makeSigner(54);
  const T = await fundedToken(H.HookToken, carol, v);
  check((await attempt({ from: carol, to: v, data: V.vault.depositTokenData(A.id, T, 200n) })).ok, "setup: deposit");
  const R = await deploy(H.Reenterer);
  await execAs(R, T, V.calldata("registerHooks()"));
  const n = await vault.nonceOf(v, A.id);
  await arm(R, v, (await signedWithdraw(v, A, { asset: T, to: mallory, amount: 50n, nonce: n + 1n })).data);
  const res = await attempt({ from: relayer, to: v, data: (await signedWithdraw(v, A, { asset: T, to: R, amount: 50n })).data });
  check(res.ok, "withdraw failed");
  const s = await reState(R);
  check(!s.lastOk && errName(s.lastReturn) === "Reentrancy", `reentrant withdraw: ok=${s.lastOk}, ${errName(s.lastReturn)}`);
  check((await vault.balanceOf(v, A.id, T)) === 150n && (await tok.balanceOf(T, v)) === 150n, "accounting wrong");
});

await test("", "fee-on-transfer token: the received amount is credited and the whole credit can be withdrawn", async (check) => {
  const v = await newVault();
  const A = makeSigner(55);
  const T = await fundedToken(H.FeeOnTransferToken, carol, v);
  const dep = await attempt({ from: carol, to: v, data: V.vault.depositTokenData(A.id, T, 1_000n) });
  const ev = logsOf(dep, V.EVENTS.Deposited)[0];
  check(dep.ok && ev && V.decode(["uint256"], ev.data)[0] === 900n, "Deposited should report the 900 received");
  check((await vault.balanceOf(v, A.id, T)) === 900n, "credit should be 900");
  const w = await attempt({ from: relayer, to: v, data: (await signedWithdraw(v, A, { asset: T, to: bob, amount: 900n })).data });
  check(w.ok && (await tok.balanceOf(T, bob)) === 810n && (await vault.totalHeld(v, T)) === 0n && (await tok.balanceOf(T, v)) === 0n, "withdrawal of the full credit failed or left the vault inconsistent");
});

await test("", "no-return token works; a false-returning token fails deposit and withdrawal without consuming the nonce", async (check) => {
  const v = await newVault();
  const A = makeSigner(56);
  const noRet = await fundedToken(H.NoReturnToken, carol, v);
  check((await attempt({ from: carol, to: v, data: V.vault.depositTokenData(A.id, noRet, 100n) })).ok, "no-return deposit failed");
  check((await attempt({ from: relayer, to: v, data: (await signedWithdraw(v, A, { asset: noRet, to: bob, amount: 40n })).data })).ok, "no-return withdrawal failed");
  check((await tok.balanceOf(noRet, bob)) === 40n && (await vault.balanceOf(v, A.id, noRet)) === 60n, "no-return balances wrong");
  const F = await fundedToken(H.FalseToken, carol, v);
  const d1 = await attempt({ from: carol, to: v, data: V.vault.depositTokenData(A.id, F, 100n) });
  check(!d1.ok && errName(d1.err) === "TransferFailed", `false token deposit: ${errName(d1.err)}`);
  await sendTx({ to: F, data: V.calldata("setFailing(bool)", ["bool"], [false]) });
  check((await attempt({ from: carol, to: v, data: V.vault.depositTokenData(A.id, F, 100n) })).ok, "setup: deposit while the token works");
  await sendTx({ to: F, data: V.calldata("setFailing(bool)", ["bool"], [true]) });
  const n = await vault.nonceOf(v, A.id);
  const w = await attempt({ from: relayer, to: v, data: (await signedWithdraw(v, A, { asset: F, to: bob, amount: 10n })).data });
  check(!w.ok && errName(w.err) === "TransferFailed", `false token withdrawal: ${w.ok ? "ok" : errName(w.err)}`);
  check((await vault.nonceOf(v, A.id)) === n && (await vault.balanceOf(v, A.id, F)) === 100n, "a failed withdrawal changed state");
});

await test("L-02", "a token that takes more than `amount` from the vault (sender-side fee) must not make other vaults insolvent", async (check) => {
  const v = await newVault();
  const A = makeSigner(57);
  const B = makeSigner(58);
  const T = await fundedToken(H.SenderFeeToken, carol, v);
  for (const S of [A, B]) check((await attempt({ from: carol, to: v, data: V.vault.depositTokenData(S.id, T, 100n) })).ok, "setup: deposit 100");
  const solvent = async (label) => {
    const held = await tok.balanceOf(T, v);
    const total = await vault.totalHeld(v, T);
    check(held >= total, `${label}: the vault holds ${held} but owes ${total}`);
  };
  await solvent("after deposits");
  await attempt({ from: relayer, to: v, data: (await signedWithdraw(v, A, { asset: T, to: bob, amount: 100n })).data }); // A asks for its whole credit
  await solvent("after A withdraws 100");
  if ((await vault.balanceOf(v, A.id, T)) >= 99n) await attempt({ from: relayer, to: v, data: (await signedWithdraw(v, A, { asset: T, to: bob, amount: 90n })).data });
  await solvent("after A's withdrawals");
  const b = await attempt({ from: relayer, to: v, data: (await signedWithdraw(v, B, { asset: T, to: carol, amount: 90n })).data });
  check(b.ok, `B cannot withdraw 90 of its 100: A's fee was taken from B's deposit (${errName(b.err)})`);
});

await test("L-02 documents", "negative rebase: the vault cannot honour every balance; the last withdrawer is short", async (check) => {
  const v = await newVault();
  const A = makeSigner(59);
  const B = makeSigner(60);
  const T = await fundedToken(H.RebasingToken, carol, v);
  for (const S of [A, B]) check((await attempt({ from: carol, to: v, data: V.vault.depositTokenData(S.id, T, 100n) })).ok, "setup: deposit");
  await sendTx({ to: T, data: V.calldata("setIndex(uint256)", ["uint256"], [ETHER / 2n]) }); // -50% rebase
  const a = await attempt({ from: relayer, to: v, data: (await signedWithdraw(v, A, { asset: T, to: bob, amount: 100n })).data });
  const b = await attempt({ from: relayer, to: v, data: (await signedWithdraw(v, B, { asset: T, to: bob, amount: 100n })).data });
  check(a.ok && !b.ok, `expected the first withdrawal to take everything and the second to fail (A ${a.ok}, B ${b.ok})`);
});

await test("I-07 documents", "a token whose code is gone: a withdrawal never touches other assets or vaults", async (check, note) => {
  const v = await newVault();
  const A = makeSigner(61);
  const B = makeSigner(62);
  const T = await fundedToken(H.KillableToken, carol, v);
  for (const S of [A, B]) check((await attempt({ from: carol, to: v, data: V.vault.depositTokenData(S.id, T, 100n) })).ok, "setup: deposit");
  check((await depositEth(v, A.id, ETHER)).ok, "setup: ETH deposit");
  // Since Cancun (EIP-6780), SELFDESTRUCT removes code only in the transaction that created the contract, and the
  // local chain runs Cancun like Robinhood Chain: the code is taken away directly instead, to model a token that has none.
  await c.rpc("anvil_setCode", [T, "0x"]);
  check((await c.rpc("eth_getCode", [T, "latest"])) === "0x", "setup: token code should be gone");
  const res = await attempt({ from: relayer, to: v, data: (await signedWithdraw(v, A, { asset: T, to: bob, amount: 50n })).data });
  note(`withdrawing the dead token ${res.ok ? "SUCCEEDED and moved nothing (A's token balance debited)" : "reverted: " + errName(res.err)}`);
  check((await vault.balanceOf(v, A.id)) === ETHER && (await vault.totalHeld(v)) === ETHER && (await vault.balanceOf(v, B.id, T)) === 100n, "other balances changed");
});

await test("", "a relayer cannot burn a vault nonce by under-funding gas (verifier) or starving the recipient", async (check, note) => {
  const burner = await deploy(H.GasBurnerVerifier);
  const v = await newVault(burner);
  const A = makeSigner(63);
  check((await depositEth(v, A.id, 5n * ETHER)).ok, "setup: deposit");
  const hungry = await deploy(H.GasHungryReceiver);
  const w = await signedWithdraw(v, A, { to: hungry, amount: ETHER });
  const n = await vault.nonceOf(v, A.id);
  let fails = 0;
  let last = "";
  for (let gas = 150_000; gas <= 6_000_000; gas += 150_000) {
    const before = await ethBalance(hungry);
    const res = await attempt({ from: relayer, to: v, data: w.data, gas });
    const nonce = await vault.nonceOf(v, A.id);
    const got = (await ethBalance(hungry)) - before;
    if (res.ok) {
      check(nonce === n + 1n && got === ETHER, `gas ${gas}: succeeded with nonce ${nonce} and ${got} paid`);
      note(`${fails} gas limits failed (last: ${last.replace(/^gas \d+: /, "")}); first success at ${gas} gas`);
      break;
    }
    fails++;
    last = `gas ${gas}: ${errName(res.err)}`;
    check(nonce === n && got === 0n, `gas ${gas}: failed but the nonce moved or ETH left`);
  }
  check(fails > 0 && (await vault.nonceOf(v, A.id)) === n + 1n, `expected some gas limits to fail and a large one to succeed (${fails} failed; last ${last})`);
});

await test("", "a withdraw signature does not replay across vaults, identities, assets, recipients, amounts, expiry or chain id", async (check) => {
  const v1 = await newVault();
  const v2 = await newVault();
  const A = makeSigner(64);
  const B = makeSigner(65);
  const T = await fundedToken(H.TestToken, carol, v1);
  for (const v of [v1, v2]) check((await depositEth(v, A.id, 2n * ETHER)).ok, "setup: deposit A");
  check((await depositEth(v1, B.id, 2n * ETHER)).ok, "setup: deposit B");
  check((await attempt({ from: carol, to: v1, data: V.vault.depositTokenData(A.id, T, 1_000n) })).ok, "setup: token deposit");
  const w = await signedWithdraw(v1, A, { to: bob, amount: ETHER });
  const sub = (v, o) => attempt({ from: relayer, to: v, data: V.vault.withdrawData({ identity: A.id, asset: ZERO_ADDR, to: bob, amount: ETHER, expiresAt: w.expiresAt, publicKey: A.publicKey, signature: w.sig, ...o }) });
  check(!(await sub(v2, {})).ok, "accepted by another vault");
  check(!(await sub(v1, { to: mallory })).ok, "recipient changed");
  check(!(await sub(v1, { amount: ETHER + 1n })).ok, "amount changed");
  check(!(await sub(v1, { asset: T, amount: ETHER })).ok, "asset changed");
  check(!(await sub(v1, { expiresAt: w.expiresAt + 1 })).ok, "expiry changed");
  const wrongKey = await sub(v1, { identity: B.id });
  check(!wrongKey.ok && errName(wrongKey.err) === "WrongKey", `A's key for B's vault: ${errName(wrongKey.err)}`);
  check(!(await sub(v1, { identity: B.id, publicKey: B.publicKey })).ok, "A's signature with B's key and vault");
  check(!(await sub(v1, { signature: (await signedWithdraw(v1, A, { to: bob, amount: ETHER, expiresAt: w.expiresAt, chainId: 1 })).sig })).ok, "chainId 1 signature accepted");
  check((await sub(v1, {})).ok, "the genuine withdrawal was rejected");
  check(!(await sub(v1, {})).ok, "the genuine withdrawal was accepted twice");
});

await test("", `vault accounting invariant under random deposits and withdrawals (${REAL ? 10 : 50} operations)`, async (check) => {
  const v = await newVault();
  const ids = [70, 71, 72].map((s) => makeSigner(s));
  const assets = [ZERO_ADDR, await fundedToken(H.TestToken, carol, v, 10n ** 30n), await fundedToken(H.FeeOnTransferToken, carol, v, 10n ** 30n), await fundedToken(H.NoReturnToken, carol, v, 10n ** 30n)];
  for (let step = 0; step < (REAL ? 10 : 50); step++) {
    const S = pick(ids);
    const asset = pick(assets);
    const bal = await vault.balanceOf(v, S.id, asset);
    if (bal > 0n && randInt(2) === 0) {
      const amount = 1n + BigInt(randInt(Number(bal > 1_000_000n ? 1_000_000n : bal)));
      const res = await attempt({ from: relayer, to: v, data: (await signedWithdraw(v, S, { asset, to: pick([bob, mallory]), amount })).data });
      check(res.ok, `step ${step}: withdraw ${amount} failed (${errName(res.err)})`);
    } else {
      const amount = 10n + BigInt(randInt(1_000_000));
      const res = asset === ZERO_ADDR ? await depositEth(v, S.id, amount) : await attempt({ from: carol, to: v, data: V.vault.depositTokenData(S.id, asset, amount) });
      check(res.ok, `step ${step}: deposit failed (${errName(res.err)})`);
    }
    for (const a of assets) {
      let sum = 0n;
      for (const K of ids) sum += await vault.balanceOf(v, K.id, a);
      const total = await vault.totalHeld(v, a);
      const held = a === ZERO_ADDR ? await ethBalance(v) : await tok.balanceOf(a, v);
      check(sum === total && held >= total, `step ${step}: asset ${a.slice(0, 8)} sum ${sum}, totalHeld ${total}, held ${held}`);
    }
  }
});

await test("", "Withdrawn carries the consumed nonce and the signed digest", async (check) => {
  const v = await newVault();
  const A = makeSigner(73);
  check((await depositEth(v, A.id, ETHER)).ok, "setup: deposit");
  const w = await signedWithdraw(v, A, { to: carol, amount: 123n });
  const res = await attempt({ from: relayer, to: v, data: w.data });
  const ev = logsOf(res, V.EVENTS.Withdrawn)[0];
  const [amount, nonce, digest] = ev ? V.decode(["uint256", "uint256", "bytes32"], ev.data) : [];
  check(ev && ev.topics[1] === A.id && topicAddr(ev.topics[2]) === ZERO_ADDR && topicAddr(ev.topics[3]) === carol, "Withdrawn topics wrong");
  check(amount === 123n && nonce === w.nonce && digest === "0x" + V.toHex(V.digests.withdraw(w)), "Withdrawn data wrong");
});

await test("I-05 documents", "a verifier that returns malformed data fails closed (the call reverts)", async (check, note) => {
  const weird = await deploy(H.WeirdVerifier);
  const r = await newRegistry(weird);
  const A = makeSigner(74);
  const seen = [];
  for (const mode of [0, 1, 2, 3]) {
    await sendTx({ to: weird, data: V.calldata("setMode(uint256)", ["uint256"], [mode]) });
    const res = await legitRegister(r, alice, A);
    seen.push(`mode ${mode}: ${res.ok ? "ok" : errName(res.err)}`);
    check(!res.ok, `mode ${mode}: registration succeeded with a malformed verifier`);
  }
  note(`${seen.join(", ")} (mode 0 returns the word 2, mode 1 returns 64 bytes, mode 2 reverts, mode 3 returns nothing)`);
});

/* ================================================================================================
   Browser core (src/lib/core.js) vs the compiled contracts
   ================================================================================================ */
section("Browser core vs contracts");

await test("", "core.js digests equal the contracts' at type boundaries (uint64 / uint256 maxima)", async (check) => {
  const r = await newRegistry();
  const v = await newVault();
  const id = "0x" + "ab".repeat(32);
  const onchainB = await reg.bindingDigest(r, alice, id);
  const bindingNonce = await reg.nonce(r, alice); // ignored by a core.js whose binding has no nonce
  check(V.toHex(onchainB) === V.toHex(V.digests.binding({ chainId, registry: r, wallet: alice, identity: id, nonce: bindingNonce })), "binding digest differs from core.js (core.js must change together with the contract)");
  if (HAS_SIGNED_REVOKE || HAS_ROTATE) {
    const exp = 1_800_000_000n;
    const onchainU = await reg.unbindDigest(r, alice, id, ZERO32, 5n, exp);
    check(!!V.digests.unbind && V.toHex(onchainU) === V.toHex(V.digests.unbind({ chainId, registry: r, wallet: alice, identity: id, next: ZERO32, nonce: 5n, expiresAt: exp })), "unbind digest missing from or different in core.js");
  }
  const [p] = await read(r, "proofDigest(address,bytes32,uint256,uint64,uint64)", ["address", "bytes32", "uint256", "uint64", "uint64"], [alice, id, MAX256, MAX64, 0n], ["bytes32"]);
  check(p === "0x" + V.toHex(V.digests.proof({ chainId, registry: r, wallet: alice, identity: id, nonce: MAX256, issuedAt: MAX64, expiresAt: 0n })), "proof digest differs");
  const [t] = await read(r, "transferDigest(address,bytes32,address,address,uint256,uint256,uint64)", ["address", "bytes32", "address", "address", "uint256", "uint256", "uint64"], [alice, id, mallory, bob, MAX256, MAX256, MAX64], ["bytes32"]);
  check(t === "0x" + V.toHex(V.digests.transfer({ chainId, registry: r, wallet: alice, identity: id, asset: mallory, to: bob, amount: MAX256, nonce: MAX256, expiresAt: MAX64 })), "transfer digest differs");
  const [w] = await read(v, "withdrawDigest(bytes32,address,address,uint256,uint256,uint64)", ["bytes32", "address", "address", "uint256", "uint256", "uint64"], [id, mallory, bob, MAX256, MAX256, MAX64], ["bytes32"]);
  check(w === "0x" + V.toHex(V.digests.withdraw({ chainId, vault: v, identity: id, asset: mallory, to: bob, amount: MAX256, nonce: MAX256, expiresAt: MAX64 })), "withdraw digest differs");
});

await test("", "core.js EVENTS and calldata builders match the compiled ABIs", async (check) => {
  const events = new Set(
    [...P.VeriqRegistry.abi, ...P.VeriqVault.abi, ...(P.VeriqBond?.abi || []), ...(P.VeriqAgentsV2?.abi || []), ...(P.VeriqAgentsV3?.abi || []), ...(P.VeriqRecovery?.abi || []), ...(P.VeriqInbox?.abi || [])]
      .filter((e) => e.type === "event")
      .map((e) => `${e.name}(${e.inputs.map((i) => i.type).join(",")})`),
  );
  for (const [name, sig] of Object.entries(V.EVENTS)) check(events.has(sig), `core.js event ${name} = ${sig} is not in the ABI`);
  const builders = [
    ["registry", V.registry.registerData(new Uint8Array(1312), new Uint8Array(2420)), P.VeriqRegistry.methods],
    ["registry", V.registry.revokeData.length ? V.registry.revokeData(alice, 1, new Uint8Array(2420)) : V.registry.revokeData(), P.VeriqRegistry.methods],
    ...(V.registry.rotateData ? [["registry", V.registry.rotateData(new Uint8Array(1312), new Uint8Array(2420), 1, new Uint8Array(2420)), P.VeriqRegistry.methods]] : []),
    ["registry", V.registry.publishProofData(alice, 1, 2, new Uint8Array(2420)), P.VeriqRegistry.methods],
    ["registry", V.registry.transferData(alice, 1, new Uint8Array(2420)), P.VeriqRegistry.methods],
    ["registry", V.registry.transferTokenData(alice, alice, 1n, 1, new Uint8Array(2420)), P.VeriqRegistry.methods],
    ["vault", V.vault.depositData(ZERO32), P.VeriqVault.methods],
    ["vault", V.vault.depositTokenData(ZERO32, alice, 1n), P.VeriqVault.methods],
    ["vault", V.vault.withdrawData({ identity: ZERO32, asset: ZERO_ADDR, to: alice, amount: 1n, expiresAt: 1, publicKey: new Uint8Array(1312), signature: new Uint8Array(2420) }), P.VeriqVault.methods],
    ...(V.bond && P.VeriqBond
      ? [
          ["bond", V.bond.bondData(1n, 1), P.VeriqBond.methods],
          ["bond", V.bond.releaseData({ id: 0, to: alice, expiresAt: 1, publicKey: new Uint8Array(1312), signature: new Uint8Array(2420) }), P.VeriqBond.methods],
        ]
      : []),
    ...(V.recovery && P.VeriqRecovery
      ? [
          ["recovery", V.recovery.openData([ZERO32, ZERO32, ZERO32]), P.VeriqRecovery.methods],
          ["recovery", V.recovery.depositData(ZERO32), P.VeriqRecovery.methods],
          ["recovery", V.recovery.depositTokenData(ZERO32, alice, 1n), P.VeriqRecovery.methods],
          ...["withdrawData", "replaceKeyData"].map((f) => [
            "recovery",
            V.recovery[f]({ vault: ZERO32, asset: ZERO_ADDR, to: alice, amount: 1n, index: 0, next: ZERO32, expiresAt: 1, approvals: [0, 1].map((index) => ({ index, publicKey: new Uint8Array(1312), signature: new Uint8Array(2420) })) }),
            P.VeriqRecovery.methods,
          ]),
        ]
      : []),
    ...(V.inbox && P.VeriqInbox
      ? [
          ["inbox", V.inbox.publishKeyData(new Uint8Array(1184), 1, new Uint8Array(1312), new Uint8Array(2420)), P.VeriqInbox.methods],
          ["inbox", V.inbox.sendData(ZERO32, 1n, new Uint8Array(1088), new Uint8Array(28)), P.VeriqInbox.methods],
        ]
      : []),
    // core.js speaks to the launchpad's versions 3 (V.agents) and 2 (V.agentsV2) with the same builders; version 1
    // keeps its own tests (agents-v1.test.mjs).
    ...[
      ["agents (version 3)", V.agents, P.VeriqAgentsV3],
      ["agents (version 2)", V.agentsV2, P.VeriqAgentsV2],
    ].flatMap(([where, A, C]) =>
      A && C
        ? [
            [where, A.launchData({ name: "A", symbol: "A", profile: "", image: new Uint8Array(1), taxBps: 100, feeTo: alice, publicKey: new Uint8Array(1312), signature: new Uint8Array(2420) }), C.methods],
            [where, A.collectData(0), C.methods],
            [where, A.buyData(0, 0n, 1), C.methods],
            [where, A.sellData(0, 1n, 0n, 1), C.methods],
            [where, A.actData({ id: 0, kind: 0, data: "x", expiresAt: 1, publicKey: new Uint8Array(1312), signature: new Uint8Array(2420) }), C.methods],
          ]
        : [],
    ),
  ];
  for (const [where, data, methods] of builders) {
    const s = data.slice(2, 10);
    check(Object.values(methods).includes(s), `core.js builds a ${where} call with selector 0x${s}, which the contract does not have`);
  }
});

/* ================================================================================================
   MLDSA44Verifier (real ML-DSA-44)
   ================================================================================================ */
if (realVerifier && !SKIP_VERIFIER) {
  section("MLDSA44Verifier (real ML-DSA-44): inputs the differential test does not cover");
  const VERIFY = "verify(bytes,bytes,bytes)";
  const raw = (pk, msg, sig) => V.calldata(VERIFY, ["bytes", "bytes", "bytes"], [pk, msg, sig]);
  async function vcallData(data) {
    try {
      const ret = await c.call(realVerifier, data);
      if (ret.length !== 66 || BigInt(ret) > 1n) return `bad return ${ret.slice(0, 20)}`;
      return BigInt(ret) === 1n;
    } catch (e) {
      return "REVERT";
    }
  }
  const vcall = (pk, msg, sig) => vcallData(raw(pk, msg, sig));
  const noble = (pk, msg, sig) => {
    try {
      return ml_dsa44.verify(sig, msg, pk);
    } catch {
      return false;
    }
  };
  const rnd = (n) => new Uint8Array(crypto.createHash("sha512").update(SEED + ":" + n).digest()).slice(0, 32);
  const randomBytes = (len, tag) => {
    const out = new Uint8Array(len);
    for (let o = 0, i = 0; o < len; o += 32, i++) out.set(rnd(`${tag}:${i}`).slice(0, Math.min(32, len - o)), o);
    return out;
  };
  // Writes the 18-bit field x of z coefficient idx (z = 2^17 - x), little-endian bit order (FIPS 204 BitPack).
  const setField = (buf, bitOffset, bits, x) => {
    for (let b = 0; b < bits; b++) {
      const pos = bitOffset + b;
      if ((x >> b) & 1) buf[pos >> 3] |= 1 << (pos & 7);
      else buf[pos >> 3] &= ~(1 << (pos & 7));
    }
  };
  const K = ml_dsa44.keygen(rnd("key"));
  const digest = rnd("digest");

  await test("", "a valid signature over a 32-byte digest verifies", async (check) => {
    check((await vcall(K.publicKey, digest, ml_dsa44.sign(digest, K.secretKey))) === true, "valid signature rejected");
  });

  await test("", "long messages (5,373 bytes: 0x1f and 0x80 padding share the last byte of block 40) verify; one flipped byte does not", async (check) => {
    const msg = randomBytes(5373, "long");
    const sig = ml_dsa44.sign(msg, K.secretKey);
    check((await vcall(K.publicKey, msg, sig)) === true, "valid long-message signature rejected");
    const bad = msg.slice();
    bad[5372] ^= 1;
    check((await vcall(K.publicKey, bad, sig)) === false, "flipped last message byte accepted");
  });

  await test("", "random, all-zero and all-0xff keys and signatures return false without reverting", async (check) => {
    const cases = [
      ["random pk / random sig", randomBytes(1312, "pk"), randomBytes(2420, "sig")],
      ["valid pk / random sig", K.publicKey, randomBytes(2420, "sig2")],
      ["valid pk / all-zero sig", K.publicKey, new Uint8Array(2420)],
      ["valid pk / all-0xff sig", K.publicKey, new Uint8Array(2420).fill(255)],
      ["all-0xff pk / all-zero sig", new Uint8Array(1312).fill(255), new Uint8Array(2420)],
    ];
    for (const [label, pk, sig] of cases) {
      const got = await vcall(pk, digest, sig);
      check(got === false, `${label}: ${got}`);
    }
  });

  await test("", "extreme in-bound z (every |z| = 130993) with all-1023 or all-0 t1 and no hints: no revert, agrees with noble", async (check) => {
    for (const [label, t1Fill, pattern] of [["t1 = 1023, z alternating +/-", 255, (i) => (i & 1 ? 262065 : 79)], ["t1 = 1023, z all +130993", 255, () => 79], ["t1 = 0, z all -130993", 0, () => 262065]]) {
      const pk = new Uint8Array(1312).fill(t1Fill);
      pk.set(rnd("rho"), 0);
      const sig = new Uint8Array(2420);
      sig.set(rnd("ctilde"), 0);
      for (let i = 0; i < 1024; i++) setField(sig, 256 + 18 * i, 18, pattern(i));
      const got = await vcall(pk, digest, sig);
      const want = noble(pk, digest, sig);
      check(got === want, `${label}: contract ${got}, noble ${want}`);
    }
  });

  await test("", "non-canonical ABI encoding (tails in reverse order, dirty padding) still verifies the decoded values", async (check) => {
    const sig = ml_dsa44.sign(digest, K.secretKey);
    const word = (n) => BigInt(n).toString(16).padStart(64, "0");
    const tail = (b) => word(b.length) + V.toHex(b) + "ff".repeat((32 - (b.length % 32)) % 32); // dirty padding
    const tPk = tail(K.publicKey);
    const tMsg = tail(digest);
    const tSig = tail(sig);
    // layout: head (3 words) | sig | msg | pk
    const oSig = 96;
    const oMsg = oSig + tSig.length / 2;
    const oPk = oMsg + tMsg.length / 2;
    const data = "0x" + sel(VERIFY).slice(2) + word(oPk) + word(oMsg) + word(oSig) + tSig + tMsg + tPk;
    check((await vcallData(data)) === true, "valid signature rejected under a non-canonical encoding");
  });

  await test("I-06 documents", "a malformed ABI envelope (truncated calldata) reverts in the ABI decoder instead of returning false", async (check) => {
    const sig = ml_dsa44.sign(digest, K.secretKey);
    const data = raw(K.publicKey, digest, sig);
    check((await vcallData(data.slice(0, data.length - 64 * 2))) === "REVERT", "expected a revert for truncated calldata");
  });

  await test("I-04 documents", "degenerate public key (t1 = 0): anyone can forge signatures (noble agrees), so a vault named by it can be emptied by anyone", async (check) => {
    const pk0 = new Uint8Array(1312);
    pk0.set(rnd("rho0"), 0);
    // w = A z - c t1 2^d = 0 for z = 0 and t1 = 0, so w1 = 0 whatever c is: c~ = H(mu || w1Encode(0)).
    const forge = (msg) => {
      const tr = shake256(pk0, { dkLen: 64 });
      const mu = shake256(V.concat(tr, new Uint8Array([0, 0]), msg), { dkLen: 64 });
      const sig = new Uint8Array(2420);
      sig.set(shake256(V.concat(mu, new Uint8Array(768)), { dkLen: 32 }), 0);
      for (let i = 0; i < 1024; i++) setField(sig, 256 + 18 * i, 18, 1 << 17); // z = 0; the 84 hint bytes stay 0
      return sig;
    };
    const f = forge(digest);
    check(noble(pk0, digest, f) === true && (await vcall(pk0, digest, f)) === true, "forgery for the degenerate key not accepted (unexpected)");
    const v = await deploy(P.VeriqVault, ["address"], [realVerifier]);
    const id0 = "0x" + V.toHex(V.commitment(pk0));
    check((await depositEth(v, id0, ETHER)).ok, "setup: deposit into the degenerate key's vault");
    const fields = { chainId, vault: v, identity: id0, asset: ZERO_ADDR, to: mallory, amount: ETHER, nonce: 0n, expiresAt: (await now()) + 600 };
    const r = await sendTx({ from: mallory, to: v, data: V.vault.withdrawData({ ...fields, publicKey: pk0, signature: forge(V.digests.withdraw(fields)) }) });
    check(r.status === "0x1" && (await vault.balanceOf(v, id0)) === 0n, "mallory could not drain the degenerate vault (unexpected)");
  });

  await test("", "gas of one verification (32-byte message)", async (check, note) => {
    const gas = Number.parseInt(await c.estimate(realVerifier, raw(K.publicKey, digest, ml_dsa44.sign(digest, K.secretKey))), 16);
    note(`eth_estimateGas of verify(): ${gas.toLocaleString("en-US")}`);
    check(gas > 0 && gas < 10_000_000, `unexpected gas ${gas}`);
  });
}

/* ================================================================================================ */
const failed = results.filter((t) => t.fails.length);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed (${results.length} tests)`);
if (failed.length) {
  console.log("Failing tests:");
  for (const t of failed) console.log(`  ✗ ${t.tag ? `[${t.tag}] ` : ""}${t.name}`);
}
await c.provider.disconnect?.();
process.exit(failed.length ? 1 : 0);
