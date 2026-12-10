// Registry + vault logic tests on an in-process chain.
//   node contracts/test/protocol.test.mjs          → uses a mock verifier (fast, logic only)
//   node contracts/test/protocol.test.mjs --real   → uses MLDSA44Verifier with real ML-DSA-44 signatures
// The browser bundle's digest/ABI code (src/lib/core.js) is checked against the contracts' own
// *Digest() view functions, so the site and the chain can never disagree on what gets signed.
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

// Bundle the browser core for Node so the exact same encoding code is tested.
const coreFile = path.join(here, ".core.test.mjs");
await build({ entryPoints: [path.join(here, "../../src/lib/core.js")], bundle: true, format: "esm", platform: "neutral", outfile: coreFile, logLevel: "error" });
const V = await import(coreFile + "?" + Date.now());
fs.rmSync(coreFile);

function compileExtra() {
  const input = {
    language: "Solidity",
    sources: { "Mock.sol": { content: fs.readFileSync(path.join(here, "MockVerifier.sol.txt"), "utf8") } },
    settings: { ...SETTINGS, outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } } },
  };
  const out = JSON.parse(solc.compile(JSON.stringify(input)));
  const errs = (out.errors || []).filter((e) => e.severity === "error");
  if (errs.length) throw new Error(errs.map((e) => e.formattedMessage).join("\n"));
  return Object.fromEntries(Object.entries(out.contracts["Mock.sol"]).map(([n, c]) => [n, "0x" + c.evm.bytecode.object]));
}

const c = await startChain();
const [alice, bob, carol, relayer] = c.accounts;
const extra = compileExtra();
const deployCode = async (code, from = alice) => {
  const r = await c.send({ from, data: code });
  if (r.status !== "0x1") throw new Error("deploy failed");
  return r.contractAddress;
};
const verifierAddr = REAL ? await c.deploy("MLDSA44Verifier") : await deployCode(extra.MockVerifier);
const ctor = (name) => artifact(name).bytecode + verifierAddr.slice(2).padStart(64, "0");
const registry = await deployCode(ctor("VeriqRegistry"));
const vaultAddr = await deployCode(ctor("VeriqVault"));
// Point the browser core's read helpers at this chain and these contracts.
globalThis.window = { Site: { rpc: (method, params) => c.rpc(method, params) } };
V.deployments.contracts.registry = { address: registry };
V.deployments.contracts.vault = { address: vaultAddr };
const token = await deployCode(extra.TestToken);
const chainId = 4663;

// Signer: real ML-DSA-44, or the mock's keccak(pk ‖ msg) prefix padded to 2,420 bytes.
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

const tx = async (from, to, data, value) => c.rpc("eth_sendTransaction", [{ from, to, data, gas: "0x1c9c380", ...(value ? { value: "0x" + value.toString(16) } : {}) }]).then((h) => c.rpc("eth_getTransactionReceipt", [h]));
const GAS = {}; // gasUsed of each successful call, by label
const succeeds = async (label, from, to, data, value) => {
  const r = await tx(from, to, data, value);
  ok(r.status === "0x1", label + " succeeds");
  GAS[label] = Number.parseInt(r.gasUsed, 16);
  return r;
};
const reverts = async (label, from, to, data, value) => {
  let r = null;
  try {
    r = await tx(from, to, data, value);
  } catch {
    return ok(true, label);
  }
  ok(r.status !== "0x1", label + " reverts");
};
const callDecode = async (to, sig, types, values, returns) => V.decode(returns, await c.call(to, V.calldata(sig, types, values)));
const now = async () => Number.parseInt((await c.rpc("eth_getBlockByNumber", ["latest", false])).timestamp, 16);
const balance = async (a) => BigInt(await c.rpc("eth_getBalance", [a, "latest"]));

console.log(`Registry + vault tests (${REAL ? "real ML-DSA-44 verifier" : "mock verifier"})`);

/* ----- commitment matches the contract (the vault checks it) ----- */
// identity registration below would fail if Veriq.commitment differed from core.commitment.

/* ----- digests: browser == contract ----- */
{
  const [onchain] = await callDecode(registry, "bindingDigest(address,bytes32)", ["address", "bytes32"], [alice, A.id], ["bytes32"]);
  ok(onchain === "0x" + V.toHex(V.digests.binding({ chainId, registry, wallet: alice, identity: A.id })), "binding digest matches");
  const [p] = await callDecode(registry, "proofDigest(address,bytes32,uint256,uint64,uint64)", ["address", "bytes32", "uint256", "uint64", "uint64"], [alice, A.id, 7, 100, 200], ["bytes32"]);
  ok(p === "0x" + V.toHex(V.digests.proof({ chainId, registry, wallet: alice, identity: A.id, nonce: 7, issuedAt: 100, expiresAt: 200 })), "proof digest matches");
  const [t] = await callDecode(
    registry,
    "transferDigest(address,bytes32,address,address,uint256,uint256,uint64)",
    ["address", "bytes32", "address", "address", "uint256", "uint256", "uint64"],
    [alice, A.id, token, bob, 5n, 3, 999],
    ["bytes32"],
  );
  ok(t === "0x" + V.toHex(V.digests.transfer({ chainId, registry, wallet: alice, identity: A.id, asset: token, to: bob, amount: 5n, nonce: 3, expiresAt: 999 })), "transfer digest matches");
  const [w] = await callDecode(
    vaultAddr,
    "withdrawDigest(bytes32,address,address,uint256,uint256,uint64)",
    ["bytes32", "address", "address", "uint256", "uint256", "uint64"],
    [A.id, V.ETH, bob, 10n ** 18n, 0, 12345],
    ["bytes32"],
  );
  ok(w === "0x" + V.toHex(V.digests.withdraw({ chainId, vault: vaultAddr, identity: A.id, asset: V.ETH, to: bob, amount: 10n ** 18n, nonce: 0, expiresAt: 12345 })), "withdraw digest matches");
}

/* ----- registration ----- */
const bind = (S, wallet) => S.sign(V.digests.binding({ chainId, registry, wallet, identity: S.id }));
await reverts("register with a signature for another wallet", alice, registry, V.registry.registerData(A.publicKey, bind(A, bob)));
await reverts("register with a short public key", alice, registry, V.registry.registerData(A.publicKey.slice(1), bind(A, alice)));
let gasRegister = 0;
{
  const r = await succeeds("register alice", alice, registry, V.registry.registerData(A.publicKey, bind(A, alice)));
  gasRegister = Number.parseInt(r.gasUsed, 16);
}
await reverts("bob registers alice's key (identity in use)", bob, registry, V.registry.registerData(A.publicKey, bind(A, bob)));
await succeeds("register bob", bob, registry, V.registry.registerData(B.publicKey, bind(B, bob)));
{
  const [id, , nonce, proofs] = await callDecode(registry, "identityOf(address)", ["address"], [alice], ["bytes32", "uint64", "uint256", "uint256"]);
  ok(id === A.id && nonce === 0n && proofs === 0n, "identityOf(alice)");
  const [pk] = await callDecode(registry, "publicKeyOf(address)", ["address"], [alice], ["bytes"]);
  ok(V.toHex(pk) === V.toHex(A.publicKey), "publicKeyOf(alice) returns the key");
  const [w] = await callDecode(registry, "walletOf(bytes32)", ["bytes32"], [B.id], ["address"]);
  ok(w === bob, "walletOf(bob's identity)");
  const [wallets, ids] = await callDecode(registry, "directory(uint256,uint256)", ["uint256", "uint256"], [0, 10], ["address[]", "bytes32[]"]);
  ok(wallets.length === 2 && wallets[0] === alice && ids[1] === B.id, "directory lists both");
}

/* ----- proofs of possession ----- */
{
  const t0 = await now();
  const sign = (nonce, issuedAt, expiresAt, S = A) => S.sign(V.digests.proof({ chainId, registry, wallet: alice, identity: A.id, nonce, issuedAt, expiresAt }));
  await reverts("proof signed by another key", relayer, registry, V.registry.publishProofData(alice, t0, t0 + 300, sign(0, t0, t0 + 300, B)));
  await reverts("expired proof", relayer, registry, V.registry.publishProofData(alice, t0 - 900, t0 - 600, sign(0, t0 - 900, t0 - 600)));
  await reverts("proof with a 2-day window", relayer, registry, V.registry.publishProofData(alice, t0, t0 + 172800, sign(0, t0, t0 + 172800)));
  await reverts("proof for an unregistered wallet", relayer, registry, V.registry.publishProofData(carol, t0, t0 + 300, sign(0, t0, t0 + 300)));
  const sig0 = sign(0, t0, t0 + 300);
  const r = await succeeds("relayer publishes alice's proof", relayer, registry, V.registry.publishProofData(alice, t0, t0 + 300, sig0));
  ok(r.logs.some((l) => l.topics[0] === V.topic(V.EVENTS.ProofPublished)), "ProofPublished emitted");
  await reverts("replaying the same proof (nonce consumed)", relayer, registry, V.registry.publishProofData(alice, t0, t0 + 300, sig0));
  await succeeds("second proof with nonce 1", alice, registry, V.registry.publishProofData(alice, t0, t0 + 600, sign(1, t0, t0 + 600)));
  const list = await V.registry.proofsOf(alice, 0, 10);
  ok(list.length === 2 && list[1].nonce === 1 && list[1].expiresAt === t0 + 600 && list[1].identity === A.id, "proofsOf lists both proofs with their nonces");
  const p1 = await V.registry.proofOf(alice, 1n);
  ok(p1 && p1.digest === "0x" + V.toHex(V.digests.proof({ chainId, registry, wallet: alice, identity: A.id, nonce: 1, issuedAt: t0, expiresAt: t0 + 600 })), "proofOf(1) returns the second proof");
  ok((await V.registry.proofOf(alice, 7n)) === null, "proofOf(unused nonce) is empty");
}

/* ----- attested transfers ----- */
{
  const t0 = await now();
  const [, , nonceBefore] = await callDecode(registry, "identityOf(address)", ["address"], [alice], ["bytes32", "uint64", "uint256", "uint256"]);
  const amount = 3n * 10n ** 17n;
  const sig = A.sign(V.digests.transfer({ chainId, registry, wallet: alice, identity: A.id, asset: V.ETH, to: carol, amount, nonce: nonceBefore, expiresAt: t0 + 600 }));
  await reverts("transfer with a different amount than signed", alice, registry, V.registry.transferData(carol, t0 + 600, sig), amount + 1n);
  await reverts("transfer to a different recipient than signed", alice, registry, V.registry.transferData(bob, t0 + 600, sig), amount);
  const before = await balance(carol);
  await succeeds("attested ETH transfer", alice, registry, V.registry.transferData(carol, t0 + 600, sig), amount);
  ok((await balance(carol)) - before === amount, "recipient received the ETH");
  await reverts("replaying the transfer", alice, registry, V.registry.transferData(carol, t0 + 600, sig), amount);
  // ERC-20
  await succeeds("mint test tokens", alice, token, V.calldata("mint(address,uint256)", ["address", "uint256"], [alice, 1000n]));
  await succeeds("approve registry", alice, token, V.erc20.approveData(registry, 400n));
  const n = nonceBefore + 1n;
  const tsig = A.sign(V.digests.transfer({ chainId, registry, wallet: alice, identity: A.id, asset: token, to: bob, amount: 250n, nonce: n, expiresAt: t0 + 600 }));
  await succeeds("attested token transfer", alice, registry, V.registry.transferTokenData(token, bob, 250n, t0 + 600, tsig));
  const [bal] = await callDecode(token, "balanceOf(address)", ["address"], [bob], ["uint256"]);
  ok(bal === 250n, "token recipient balance");
  // A proof after transfers: its nonce is ahead of its position in proofsOf, and proofOf still finds it.
  const pn = nonceBefore + 2n;
  const t1 = await now();
  await succeeds("proof after two transfers", alice, registry, V.registry.publishProofData(alice, t1, t1 + 300, A.sign(V.digests.proof({ chainId, registry, wallet: alice, identity: A.id, nonce: pn, issuedAt: t1, expiresAt: t1 + 300 }))));
  const late = await V.registry.proofOf(alice, pn);
  ok(late && late.nonce === Number(pn) && late.issuedAt === t1, "proofOf finds a proof by nonce after transfers");
  const all = await V.registry.proofsOf(alice, 0, 10);
  ok(all.length === 3 && all[2].nonce === Number(pn), "proofsOf position 2 carries nonce " + pn);
}

/* ----- vault ----- */
let gasWithdraw = 0;
{
  await reverts("zero deposit", carol, vaultAddr, V.vault.depositData(A.id), 0n);
  await succeeds("carol deposits 2 ETH into A's vault", carol, vaultAddr, V.vault.depositData(A.id), 2n * 10n ** 18n);
  const [held] = await callDecode(vaultAddr, "balanceOf(bytes32,address)", ["bytes32", "address"], [A.id, V.ETH], ["uint256"]);
  ok(held === 2n * 10n ** 18n, "vault balance after deposit");
  const t0 = await now();
  const amount = 5n * 10n ** 17n;
  const wsig = (S, to, amt, nonce, exp, asset = V.ETH) => S.sign(V.digests.withdraw({ chainId, vault: vaultAddr, identity: A.id, asset, to, amount: amt, nonce, expiresAt: exp }));
  const req = (to, amt, exp, publicKey, signature, asset = V.ETH) => V.vault.withdrawData({ identity: A.id, asset, to, amount: amt, expiresAt: exp, publicKey, signature });
  await reverts("withdraw with B's key for A's vault", relayer, vaultAddr, req(bob, amount, t0 + 600, B.publicKey, wsig(B, bob, amount, 0, t0 + 600)));
  await reverts("withdraw signed by B with A's key", relayer, vaultAddr, req(bob, amount, t0 + 600, A.publicKey, wsig(B, bob, amount, 0, t0 + 600)));
  await reverts("withdraw more than the balance", relayer, vaultAddr, req(bob, 3n * 10n ** 18n, t0 + 600, A.publicKey, wsig(A, bob, 3n * 10n ** 18n, 0, t0 + 600)));
  await reverts("expired withdrawal", relayer, vaultAddr, req(bob, amount, t0 - 1, A.publicKey, wsig(A, bob, amount, 0, t0 - 1)));
  const good = wsig(A, bob, amount, 0, t0 + 600);
  await reverts("relayer changes the recipient", relayer, vaultAddr, req(relayer, amount, t0 + 600, A.publicKey, good));
  const before = await balance(bob);
  const r = await succeeds("relayer submits A's withdrawal to bob", relayer, vaultAddr, req(bob, amount, t0 + 600, A.publicKey, good));
  gasWithdraw = Number.parseInt(r.gasUsed, 16);
  ok((await balance(bob)) - before === amount, "bob received the withdrawal");
  await reverts("replaying the withdrawal", relayer, vaultAddr, req(bob, amount, t0 + 600, A.publicKey, good));
  const [nonce] = await callDecode(vaultAddr, "nonceOf(bytes32)", ["bytes32"], [A.id], ["uint256"]);
  ok(nonce === 1n, "vault nonce advanced");
  // token
  await succeeds("approve vault", alice, token, V.erc20.approveData(vaultAddr, 100n));
  await succeeds("token deposit", alice, vaultAddr, V.vault.depositTokenData(A.id, token, 100n));
  const tw = wsig(A, carol, 60n, 1, t0 + 600, token);
  await succeeds("token withdrawal", relayer, vaultAddr, req(carol, 60n, t0 + 600, A.publicKey, tw, token));
  const [cbal] = await callDecode(token, "balanceOf(address)", ["address"], [carol], ["uint256"]);
  const [left] = await callDecode(vaultAddr, "balanceOf(bytes32,address)", ["bytes32", "address"], [A.id, token], ["uint256"]);
  ok(cbal === 60n && left === 40n, "token balances after withdrawal");
}

/* ----- revoke keeps the directory consistent ----- */
{
  await succeeds("alice revokes", alice, registry, V.registry.revokeData());
  const [wallets] = await callDecode(registry, "directory(uint256,uint256)", ["uint256", "uint256"], [0, 10], ["address[]", "bytes32[]"]);
  ok(wallets.length === 1 && wallets[0] === bob, "directory after revoke");
  const [id] = await callDecode(registry, "identityOf(address)", ["address"], [alice], ["bytes32", "uint64", "uint256", "uint256"]);
  ok(/^0x0{64}$/.test(id), "alice has no identity");
  await reverts("revoke twice", alice, registry, V.registry.revokeData());
  await succeeds("alice registers again", alice, registry, V.registry.registerData(A.publicKey, bind(A, alice)));
}

console.log(`${passes} passed, ${failures} failed · gas: register ${gasRegister.toLocaleString()} · vault withdraw ${gasWithdraw.toLocaleString()}`);
const show = { publishProof: "relayer publishes alice's proof", "transfer (ETH)": "attested ETH transfer", "transferToken": "attested token transfer", "withdraw (token)": "token withdrawal", "deposit (ETH)": "carol deposits 2 ETH into A's vault" };
console.log("gas: " + Object.entries(show).map(([k, l]) => `${k} ${GAS[l]?.toLocaleString() ?? "?"}`).join(" · "));
process.exit(failures ? 1 : 0);
