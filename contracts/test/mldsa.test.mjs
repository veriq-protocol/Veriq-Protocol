// Differential test: MLDSA44Verifier.verify() against noble's ml_dsa44.verify() (FIPS 204 reference).
//   node contracts/test/mldsa.test.mjs              (random run; the seed is printed)
//   MLDSA_SEED=<hex> node contracts/test/mldsa.test.mjs   (replay a run)
// Every case asserts contract result === noble result. noble throws on wrong-length inputs; that
// counts as `false` (the contract must return false and must not revert). Exits non-zero on any
// mismatch or revert.
import crypto from "node:crypto";
import solc from "solc";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { shake256 } from "@noble/hashes/sha3.js";
import { compile, SETTINGS } from "../compile.mjs";
import { startChain } from "./chain.mjs";

const SEED = process.env.MLDSA_SEED || crypto.randomBytes(16).toString("hex");
console.log(`ML-DSA-44 verifier vs noble (seed ${SEED})`);

// Deterministic randomness from the seed: SHAKE256(seed || counter).
let ctr = 0;
const rand = (n) => shake256(new Uint8Array([...Buffer.from(SEED, "hex"), ...Buffer.from(String(ctr++))]), { dkLen: n });
const randInt = (n) => Number(Buffer.from(rand(6)).readUIntBE(0, 6) % n);

const hex = (u) => Buffer.from(u).toString("hex");
const word = (n) => BigInt(n).toString(16).padStart(64, "0");
const padded = (b) => hex(b) + "00".repeat((32 - (b.length % 32)) % 32);
function abiBytes(selector, bufs) {
  let head = "";
  let tail = "";
  let off = 32 * bufs.length;
  for (const b of bufs) {
    head += word(off);
    const t = word(b.length) + padded(b);
    tail += t;
    off += t.length / 2;
  }
  return "0x" + selector + head + tail;
}

const nobleVerify = (sig, msg, pk) => {
  try {
    return ml_dsa44.verify(sig, msg, pk);
  } catch {
    return false; // wrong-length inputs throw in noble; for an on-chain verifier that is just "invalid"
  }
};

// ---------- chain + contracts ----------
const arts = compile();
const art = arts.MLDSA44Verifier;
const runtimeSize = (art.deployedBytecode.length - 2) / 2;
const chain = await startChain();
const verifier = await chain.deploy("MLDSA44Verifier");
const VERIFY = art.methodIdentifiers["verify(bytes,bytes,bytes)"];

// Tiny caller that measures the gas of one verify() through STATICCALL (what the vault does).
const probeSrc = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
interface IV { function verify(bytes calldata, bytes calldata, bytes calldata) external view returns (bool); }
contract GasProbe {
    function measure(address v, bytes calldata pk, bytes calldata m, bytes calldata s) external view returns (bool ok, uint256 used) {
        bytes memory data = abi.encodeCall(IV.verify, (pk, m, s));
        uint256 g = gasleft();
        (bool success, bytes memory ret) = v.staticcall(data);
        used = g - gasleft();
        ok = success && ret.length == 32 && abi.decode(ret, (bool));
    }
}`;
const probeOut = JSON.parse(
  solc.compile(JSON.stringify({ language: "Solidity", sources: { "p.sol": { content: probeSrc } }, settings: { ...SETTINGS, outputSelection: { "*": { "*": ["evm.bytecode.object", "evm.methodIdentifiers"] } } } })),
);
const probeC = probeOut.contracts["p.sol"].GasProbe;
const probe = (await chain.send({ data: "0x" + probeC.evm.bytecode.object })).contractAddress;
const MEASURE = probeC.evm.methodIdentifiers["measure(address,bytes,bytes,bytes)"];

async function contractVerify(pk, msg, sig) {
  const ret = await chain.call(verifier, abiBytes(VERIFY, [pk, msg, sig])); // throws if it reverts
  if (ret.length !== 66) throw new Error("bad return data " + ret);
  const v = BigInt(ret);
  if (v > 1n) throw new Error("non-boolean return " + ret);
  return v === 1n;
}

// ---------- bookkeeping ----------
const counts = {};
let pass = 0;
let fail = 0;
async function check(group, label, pk, msg, sig, expectNoble) {
  const want = nobleVerify(sig, msg, pk);
  let got;
  try {
    got = await contractVerify(pk, msg, sig);
  } catch (e) {
    got = `REVERT (${e.message.slice(0, 80)})`;
  }
  const good = got === want && (expectNoble === undefined || want === expectNoble);
  counts[group] = counts[group] || { pass: 0, fail: 0 };
  if (good) {
    pass++;
    counts[group].pass++;
  } else {
    fail++;
    counts[group].fail++;
    console.error(`  ✗ [${group}] ${label}: contract=${got} noble=${want}${expectNoble === undefined ? "" : ` expected=${expectNoble}`}`);
  }
  return want;
}

// ---------- 1. valid signatures: 25 random keypairs, varied message lengths ----------
// 32-byte digests (what the vault and registry sign), plus edges of the SHAKE256 block
// structure of mu = H(tr || 0x00 || 0x00 || M): 66 + len crosses 136 at len = 70, and len = 69 / 205
// put the 0x1f padding byte in the last byte of a block (merged with the final 0x80).
const LENGTHS = [32, 32, 32, 32, 32, 32, 32, 32, 0, 1, 300, 68, 69, 70, 71, 205, 206, 2, 33, 64, 135, 136, 137, 500, 1000];
const samples = [];
for (let k = 0; k < LENGTHS.length; k++) {
  const { publicKey, secretKey } = ml_dsa44.keygen(rand(32));
  const msg = rand(LENGTHS[k]);
  const sig = ml_dsa44.sign(msg, secretKey);
  samples.push({ pk: publicKey, sk: secretKey, msg, sig });
  await check("valid", `keypair ${k}, |M| = ${msg.length}`, publicKey, msg, sig, true);
}

// ---------- 2. single-byte corruptions ----------
const flip = (buf, lo, hi) => {
  const out = buf.slice();
  const i = lo + randInt(hi - lo);
  out[i] ^= 1 + randInt(255);
  return [out, i];
};
for (let k = 0; k < 8; k++) {
  const { pk, msg, sig } = samples[k];
  for (const [part, lo, hi] of [["c~", 0, 32], ["z", 32, 2336], ["hint", 2336, 2420]]) {
    const [bad, i] = flip(sig, lo, hi);
    await check("byte flip", `sample ${k}, sig ${part} byte ${i}`, pk, msg, bad);
  }
  if (msg.length) {
    const [badMsg, i] = flip(msg, 0, msg.length);
    await check("byte flip", `sample ${k}, message byte ${i}`, pk, badMsg, sig);
  }
  const [badPk, i] = flip(pk, 0, pk.length);
  await check("byte flip", `sample ${k}, pk byte ${i}`, badPk, msg, sig);
}
// a valid signature checked against another message / key
await check("byte flip", "sig of sample 0 with message of sample 1", samples[0].pk, samples[1].msg, samples[0].sig, false);
await check("byte flip", "sig of sample 0 with pk of sample 1", samples[1].pk, samples[0].msg, samples[0].sig, false);
await check("byte flip", "message with an extra trailing zero byte", samples[0].pk, new Uint8Array([...samples[0].msg, 0]), samples[0].sig, false);

// ---------- 3. wrong lengths: false, no revert ----------
{
  const { pk, msg, sig } = samples[0];
  const cases = [
    ["pk 1311", pk.slice(0, 1311), sig],
    ["pk 1313", new Uint8Array([...pk, 0]), sig],
    ["pk 0", new Uint8Array(0), sig],
    ["sig 2419", pk, sig.slice(0, 2419)],
    ["sig 2421", pk, new Uint8Array([...sig, 0])],
    ["sig 0", pk, new Uint8Array(0)],
    ["pk 2420 / sig 1312 swapped", sig, pk],
    ["both empty", new Uint8Array(0), new Uint8Array(0)],
  ];
  for (const [label, p, s] of cases) await check("wrong length", label, p, msg, s, false);
}

// ---------- 4. crafted hint encodings (HintBitUnpack, FIPS 204 Algorithm 21) ----------
const H = 2336; // hint section: y[0..79] = positions, y[80..83] = cumulative counts per row
function hintRows(sig) {
  const rows = [];
  let prev = 0;
  for (let i = 0; i < 4; i++) {
    const end = sig[H + 80 + i];
    rows.push({ start: prev, end });
    prev = end;
  }
  return rows;
}
for (let k = 0; k < 8; k++) {
  const { pk, msg, sig } = samples[k];
  const rows = hintRows(sig);
  const total = rows[3].end;
  const multi = rows.find((r) => r.end - r.start >= 2);
  const t = (label, s) => check("malformed hint", `sample ${k}: ${label}`, pk, msg, s, false);
  if (multi) {
    const s = sig.slice();
    [s[H + multi.start], s[H + multi.start + 1]] = [s[H + multi.start + 1], s[H + multi.start]];
    await t("two indices of a row out of order", s);
    const d = sig.slice();
    d[H + multi.start + 1] = d[H + multi.start];
    await t("repeated index within a row", d);
  }
  {
    const s = sig.slice();
    s[H + 83] = 81;
    await t("last row count 81 > omega", s);
    const s2 = sig.slice();
    s2[H + 80] = 255;
    await t("first row count 255", s2);
  }
  const nonEmpty = rows.findIndex((r, i) => i > 0 && r.end > rows[i - 1].end);
  if (nonEmpty > 0) {
    const s = sig.slice();
    s[H + 80 + nonEmpty - 1] = s[H + 80 + nonEmpty] + 1 > 80 ? 80 : s[H + 80 + nonEmpty] + 1; // counts decrease
    if (s[H + 80 + nonEmpty - 1] > s[H + 80 + nonEmpty]) await t("row counts decrease", s);
  }
  if (total < 80) {
    const s = sig.slice();
    s[H + total] = 1 + randInt(255);
    await t(`nonzero padding right after the last index (y[${total}])`, s);
    const s2 = sig.slice();
    s2[H + 79] = 7;
    await t("nonzero padding in y[79]", s2);
  }
  {
    // all 80 hint positions used with a strictly increasing list: well-formed but wrong hints
    const s = sig.slice();
    for (let j = 0; j < 80; j++) s[H + j] = j * 3;
    s.set([20, 40, 60, 80], H + 80);
    await check("malformed hint", `sample ${k}: well-formed 80-hint encoding (wrong hints)`, pk, msg, s, false);
  }
}
// The hint rows restart at each row: an index lower than the previous row's last one is legal.
// Valid signatures exercise that; here a crafted sig makes row 1 start below row 0's last index.
{
  const { pk, msg, sig } = samples[0];
  const s = sig.slice();
  s.fill(0, H, H + 84);
  s.set([200, 201, 5, 6], H);
  s.set([2, 4, 4, 4], H + 80);
  await check("malformed hint", "cross-row decrease is well-formed (wrong hints)", pk, msg, s, false);
}

// ---------- 5. z at the norm bound: ||z||inf < gamma1 - beta = 130994 ----------
function setZ(sig, idx, x) {
  // coefficient idx of z[0] is the 18-bit field x (z = 2^17 - x), little-endian bit order
  const s = sig.slice();
  const bit = 32 * 8 + idx * 18;
  for (let b = 0; b < 18; b++) {
    const pos = bit + b;
    const byte = pos >> 3;
    const m = 1 << (pos & 7);
    if ((x >> b) & 1) s[byte] |= m;
    else s[byte] &= ~m;
  }
  return s;
}
for (const [x, label] of [[78, "z = +130994 (= gamma1 - beta)"], [262066, "z = -130994"], [79, "z = +130993"], [262065, "z = -130993"], [0, "z = +2^17"], [262143, "z = -(2^17 - 1)"]]) {
  const { pk, msg, sig } = samples[1];
  await check("z bound", label, pk, msg, setZ(sig, 5, x), false);
}

// ---------- gas ----------
const g = samples.find((s) => s.msg.length === 32);
// measure(address, bytes, bytes, bytes): head = address + 3 offsets
function measureData(pk, m, s) {
  const inner = abiBytes("", [pk, m, s]).slice(2);
  // shift the three offsets by one head word (the address)
  const words = inner.match(/.{64}/g);
  for (let i = 0; i < 3; i++) words[i] = word(BigInt("0x" + words[i]) + 32n);
  return "0x" + MEASURE + word(BigInt(verifier)) + words.join("");
}
const ret = await chain.call(probe, measureData(g.pk, g.msg, g.sig));
const probeOk = BigInt("0x" + ret.slice(2, 66)) === 1n;
const verifyGas = Number(BigInt("0x" + ret.slice(66, 130)));
const txGas = Number.parseInt(await chain.estimate(verifier, abiBytes(VERIFY, [g.pk, g.msg, g.sig])), 16);
if (!probeOk) {
  fail++;
  console.error("  ✗ gas probe: verify through STATICCALL returned false");
}

for (const [k, v] of Object.entries(counts)) console.log(`  ${k.padEnd(16)} ${v.pass} passed, ${v.fail} failed`);
console.log(`${pass} passed, ${fail} failed`);
console.log(`gas: verify (32-byte message) ${verifyGas.toLocaleString()} inside STATICCALL; eth_estimateGas of a direct call ${txGas.toLocaleString()}`);
console.log(`runtime bytecode ${runtimeSize.toLocaleString()} bytes (limit 24,576)`);
process.exit(fail ? 1 : 0);
