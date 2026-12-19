// Known-answer test: the Solidity ML-DSA-44 verifier against NIST's ACVP test vectors (FIPS 204).
//   node contracts/test/acvp.test.mjs
// The vectors are the ML-DSA-44 groups of ACVP-Server's sigVer and sigGen files, pinned to one release
// in contracts/test/vectors/acvp-ml-dsa-44.json (regenerate with contracts/tools/acvp-mldsa44.mjs).
// sigVer cases carry NIST's expected result (valid, or one of: modified message, z, hint, commitment);
// sigGen cases are signatures NIST's reference produced, so each must verify.
//
// MLDSA44Verifier.verify(pk, M, sig) is pure ML-DSA with an empty context: it runs
// ML-DSA.Verify_internal(pk, M', sig) with M' = 0x00 || 0x00 || M. ACVP also covers contexts,
// HashML-DSA (pre-hash) and the internal interface, where M' is built differently. So every case runs
// on two contracts:
//   1. the verifier exactly as deployed, for every case whose M' starts with 0x00 0x00 (pure, empty
//      context): verify(pk, M'[2:], sig);
//   2. a test build of the same source that takes M' whole: the two lines that place M after the
//      0x00 0x00 prefix place M' at that spot instead, and nothing else changes. It runs every case
//      except externalMu ones, where the caller supplies mu; this verifier always computes mu itself.
// Each case asserts contract result === NIST's expected result, and the two contracts must agree
// wherever both run. Exits non-zero on any mismatch, revert or missing group.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import solc from "solc";
import { sha224, sha256, sha384, sha512, sha512_224, sha512_256 } from "@noble/hashes/sha2.js";
import { sha3_224, sha3_256, sha3_384, sha3_512, shake128, shake256 } from "@noble/hashes/sha3.js";
import { compile, OVERRIDES } from "../compile.mjs";
import { startChain } from "./chain.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const vectors = JSON.parse(fs.readFileSync(path.join(here, "vectors", "acvp-ml-dsa-44.json"), "utf8"));
const { source } = vectors;
console.log(`ML-DSA-44 verifier vs NIST ACVP vectors (ACVP-Server ${source.release}, commit ${source.commit.slice(0, 10)}): ${vectors.cases.length} cases`);

const fromHex = (h) => Uint8Array.from(Buffer.from(h, "hex"));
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

// FIPS 204 Algorithm 4 (HashML-DSA): PH(M) and the DER encoding of the hash function's OID.
const nistOid = (n) => Uint8Array.of(0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, n);
const PREHASH = {
  "SHA2-224": [nistOid(0x04), sha224],
  "SHA2-256": [nistOid(0x01), sha256],
  "SHA2-384": [nistOid(0x02), sha384],
  "SHA2-512": [nistOid(0x03), sha512],
  "SHA2-512/224": [nistOid(0x05), sha512_224],
  "SHA2-512/256": [nistOid(0x06), sha512_256],
  "SHA3-224": [nistOid(0x07), sha3_224],
  "SHA3-256": [nistOid(0x08), sha3_256],
  "SHA3-384": [nistOid(0x09), sha3_384],
  "SHA3-512": [nistOid(0x0a), sha3_512],
  "SHAKE-128": [nistOid(0x0b), (m) => shake128(m, { dkLen: 32 })],
  "SHAKE-256": [nistOid(0x0c), (m) => shake256(m, { dkLen: 64 })],
};

// M' for ML-DSA.Verify_internal (FIPS 204 Algorithms 3 and 5), or null for externalMu cases.
function mPrime(c) {
  if (c.externalMu) return null;
  const msg = fromHex(c.message);
  if (c.signatureInterface === "internal") return msg;
  const ctx = fromHex(c.context);
  if (ctx.length > 255) throw new Error(`${c.id}: context longer than 255 bytes`);
  if (c.preHash === "pure") return Uint8Array.from([0x00, ctx.length, ...ctx, ...msg]);
  if (c.preHash === "preHash") {
    const ph = PREHASH[c.hashAlg];
    if (!ph) throw new Error(`${c.id}: unknown hash ${c.hashAlg}`);
    return Uint8Array.from([0x01, ctx.length, ...ctx, ...ph[0], ...ph[1](msg)]);
  }
  throw new Error(`${c.id}: unknown preHash ${c.preHash}`);
}

// ---------- contracts ----------
const arts = compile(); // the verifier as deployed (CI checks it matches contracts/out)
const art = arts.MLDSA44Verifier;
const VERIFY = art.methodIdentifiers["verify(bytes,bytes,bytes)"];

// The test build: same source, M' passed in whole. Each edit must apply exactly once.
const FILE = "MLDSA44Verifier.sol";
let src = fs.readFileSync(path.join(here, "..", "src", FILE), "utf8");
const EDITS = [
  ["contract MLDSA44Verifier {", "contract MLDSA44VerifierInternal {"],
  [
    "calldatacopy(add(MB, 66), mOff, mLen) // MB[64], MB[65] stay 0 (fresh memory)",
    "calldatacopy(add(MB, 64), mOff, mLen) // test build: the caller passes M' whole",
  ],
  ["let len := add(66, mLen)", "let len := add(64, mLen)"],
];
for (const [from, to] of EDITS) {
  const n = src.split(from).length - 1;
  if (n !== 1) throw new Error(`test build: "${from}" found ${n} times in ${FILE}, expected once`);
  src = src.replace(from, to);
}
const out = JSON.parse(
  solc.compile(
    JSON.stringify({
      language: "Solidity",
      sources: { [FILE]: { content: src } },
      settings: { ...OVERRIDES[FILE], outputSelection: { "*": { "*": ["evm.bytecode.object", "evm.methodIdentifiers"] } } },
    }),
  ),
);
const errs = (out.errors || []).filter((e) => e.severity === "error");
if (errs.length) throw new Error(errs.map((e) => e.formattedMessage).join("\n"));
const internalC = out.contracts[FILE].MLDSA44VerifierInternal;

const chain = await startChain();
const deployed = await chain.deploy("MLDSA44Verifier");
const r = await chain.send({ data: "0x" + internalC.evm.bytecode.object });
if (r.status !== "0x1") throw new Error("deploy of the test build failed");
const internal = r.contractAddress;

async function verifyOn(addr, pk, m, sig) {
  try {
    const ret = await chain.call(addr, abiBytes(VERIFY, [pk, m, sig]));
    if (ret.length !== 66 || BigInt(ret) > 1n) return `bad return data ${ret.slice(0, 20)}`;
    return BigInt(ret) === 1n;
  } catch (e) {
    return `REVERT (${String(e.message).slice(0, 80)})`;
  }
}

// ---------- run ----------
const groups = {};
const tally = { deployed: [0, 0], internal: [0, 0] };
let fail = 0;
let skipped = 0;
const bad = (msg) => {
  fail++;
  console.error("  ✗ " + msg);
};
for (const c of vectors.cases) {
  const g = `${c.file} ${c.signatureInterface}/${c.preHash}${c.externalMu ? " (externalMu)" : ""}`;
  groups[g] = groups[g] || { valid: 0, invalid: 0, pass: 0, fail: 0, skipped: 0 };
  groups[g][c.expected ? "valid" : "invalid"]++;
  const mp = mPrime(c);
  if (!mp) {
    skipped++;
    groups[g].skipped++;
    continue;
  }
  const pk = fromHex(c.pk);
  const sig = fromHex(c.signature);
  let ok = true;
  const got = await verifyOn(internal, pk, mp, sig);
  if (got !== c.expected) {
    ok = false;
    bad(`[test build] ${c.id} (${c.reason}): contract=${got} NIST=${c.expected}`);
  }
  tally.internal[got === c.expected ? 0 : 1]++;
  if (mp.length >= 2 && mp[0] === 0 && mp[1] === 0) {
    const gotD = await verifyOn(deployed, pk, mp.slice(2), sig);
    if (gotD !== c.expected) {
      ok = false;
      bad(`[deployed] ${c.id} (${c.reason}): contract=${gotD} NIST=${c.expected}`);
    }
    if (gotD !== got) bad(`${c.id}: deployed=${gotD} but test build=${got}`);
    tally.deployed[gotD === c.expected ? 0 : 1]++;
  }
  groups[g][ok ? "pass" : "fail"]++;
}

// every non-externalMu group must have run, with both valid and invalid cases where NIST has them
for (const [g, v] of Object.entries(groups)) {
  if (!g.includes("externalMu") && v.pass + v.fail !== v.valid + v.invalid) bad(`${g}: not every case ran`);
}
if (Object.keys(groups).length !== 8) bad(`expected 8 ML-DSA-44 groups, found ${Object.keys(groups).length}`);
if (tally.deployed[0] + tally.deployed[1] === 0) bad("no case ran on the deployed verifier");

for (const [g, v] of Object.entries(groups)) {
  const what = `${v.valid} valid, ${v.invalid} invalid`;
  const res = v.skipped ? `not run (the verifier computes mu itself)` : `${v.pass} passed, ${v.fail} failed`;
  console.log(`  ${g.padEnd(36)} ${what.padEnd(22)} ${res}`);
}
console.log(`deployed verifier (pure, empty context): ${tally.deployed[0]} passed, ${tally.deployed[1]} failed`);
console.log(`test build (M' passed whole):            ${tally.internal[0]} passed, ${tally.internal[1]} failed`);
console.log(
  `${tally.internal[0]} of ${vectors.cases.length - skipped} runnable cases match NIST's expected result; ${skipped} externalMu cases not run; ${fail} failures`,
);
process.exit(fail ? 1 : 0);
