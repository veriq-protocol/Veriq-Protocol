// Generates the machine-written parts of contracts/src/MLDSA44Verifier.sol and splices them in
// between the `// <gen:NAME>` and `// </gen:NAME>` marker lines:
//   keccak : two fused Keccak-f[1600] rounds (theta, rho, pi, chi, iota), 4-way SIMD over 64-bit slots
//   rc     : the 24 iota round constants, replicated into all four slots
//   zetas  : the 256 NTT twiddles zeta^BitRev8(k) mod q (FIPS 204 Appendix B), packed 3 bytes each
// Usage: node contracts/tools/gen-mldsa44.mjs        (rewrites the .sol in place)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const SOL = path.join(here, "..", "src", "MLDSA44Verifier.sol");

// ---- memory map constants that the generated code hard-codes (must match the .sol) ----
const ST = 0x80; // Keccak state, 25 words
const ST2 = 0x3a0; // Keccak scratch state, 25 words

const hex = (v, pad = 0) => "0x" + v.toString(16).padStart(pad, "0");
const REP = 1n | (1n << 64n) | (1n << 128n) | (1n << 192n); // one bit at the bottom of each 64-bit slot
const lowMask = (r) => ((1n << BigInt(r)) - 1n) * REP; // low r bits of every slot

// Keccak rho offsets r[x][y] and round constants, derived from the spec definitions.
function rhoOffsets() {
  const r = Array.from({ length: 5 }, () => Array(5).fill(0));
  let x = 1, y = 0;
  for (let t = 0; t < 24; t++) {
    r[x][y] = (((t + 1) * (t + 2)) / 2) % 64;
    [x, y] = [y, (2 * x + 3 * y) % 5];
  }
  return r;
}
function roundConstants() {
  // LFSR x^8 + x^6 + x^5 + x^4 + 1 (Keccak reference "LFSR86540"); bit j of the 7 outputs sets bit 2^j - 1
  const rcs = [];
  let lfsr = 1;
  const step = () => { const b = lfsr & 1; lfsr = (lfsr & 0x80) ? ((lfsr << 1) ^ 0x71) & 0xff : (lfsr << 1) & 0xff; return b; };
  for (let i = 0; i < 24; i++) {
    let rc = 0n;
    for (let j = 0; j < 7; j++) if (step()) rc |= 1n << BigInt((1 << j) - 1);
    rcs.push(rc);
  }
  return rcs;
}
const RHO = rhoOffsets();
const RC = roundConstants();
if (RC[0] !== 1n || RC[1] !== 0x8082n || RC[23] !== 0x8000000080008008n) throw new Error("RC generation broken");
if (RHO[1][0] !== 1 || RHO[0][1] !== 36 || RHO[4][4] !== 14) throw new Error("rho generation broken");

// 64-bit rotate-left by r applied to all four slots of `v` at once:
//   s = v << r   (correct except for the low r bits of each slot, which hold the slot below's top bits)
//   t = v >> (64 - r)   (low r bits of each slot hold exactly this slot's top r bits)
//   rot = s ^ ((s ^ t) & lowMask(r))   = pick t in the low r bits, s elsewhere
function rotStmts(dst, src, r, tmp) {
  return [`${tmp} := shl(${r}, ${src})`, `${dst} := xor(${tmp}, and(xor(${tmp}, shr(${64 - r}, ${src})), ${hex(lowMask(r))}))`];
}

function genRound(S, T, rcExpr, ind) {
  const A = (base, x, y) => hex(base + 32 * (x + 5 * y));
  const o = [];
  o.push(`// theta: column parities C[x], then D[x] = C[x-1] ^ ROT(C[x+1], 1)`);
  for (let x = 0; x < 5; x++)
    o.push(`let c${x} := xor(xor(xor(xor(mload(${A(S, x, 0)}), mload(${A(S, x, 1)})), mload(${A(S, x, 2)})), mload(${A(S, x, 3)})), mload(${A(S, x, 4)}))`);
  for (let x = 0; x < 5; x++) {
    const cn = `c${(x + 1) % 5}`, cp = `c${(x + 4) % 5}`;
    o.push(`let d${x} := shl(1, ${cn})`);
    o.push(`d${x} := xor(${cp}, xor(d${x}, and(xor(d${x}, shr(63, ${cn})), ${hex(lowMask(1))})))`);
  }
  o.push(`// rho + pi: B[Y][X] = ROT(A[x][X] ^ D[x], r[x][X]) with x = (X + 3Y) mod 5; chi + iota per output plane Y`);
  for (let Y = 0; Y < 5; Y++) {
    o.push(`{`);
    const inner = [];
    inner.push(`let t`);
    for (let X = 0; X < 5; X++) {
      const x = (X + 3 * Y) % 5, y = X;
      const r = RHO[x][y];
      inner.push(`let b${X} := xor(mload(${A(S, x, y)}), d${x})`);
      if (r !== 0) inner.push(...rotStmts(`b${X}`, `b${X}`, r, "t"));
    }
    for (let X = 0; X < 5; X++) {
      let e = `xor(b${X}, and(not(b${(X + 1) % 5}), b${(X + 2) % 5}))`;
      if (X === 0 && Y === 0) e = `xor(${e}, ${rcExpr})`;
      inner.push(`mstore(${A(T, X, Y)}, ${e})`);
    }
    o.push(...inner.map((l) => "    " + l));
    o.push(`}`);
  }
  return o.map((l) => ind + l).join("\n");
}

export function genKeccak(ind) {
  const lines = [];
  lines.push(`${ind}// Rounds 2i and 2i+1: state ST -> ST2 -> ST, so all lane addresses are constants.`);
  lines.push(`${ind}for { let i := 0 } lt(i, 0x300) { i := add(i, 0x40) } {`);
  lines.push(`${ind}    {`);
  lines.push(genRound(ST, ST2, `mload(add(RCT, i))`, ind + "        "));
  lines.push(`${ind}    }`);
  lines.push(`${ind}    {`);
  lines.push(genRound(ST2, ST, `mload(add(RCT, add(i, 0x20)))`, ind + "        "));
  lines.push(`${ind}    }`);
  lines.push(`${ind}}`);
  return lines.join("\n");
}

export function genRC(ind) {
  const lines = [`${ind}// iota round constants RC[0..23], each copied into all four 64-bit slots (x REP)`];
  for (let i = 0; i < 24; i++) lines.push(`${ind}mstore(${hex(0x6c0 + 32 * i)}, mul(${hex(RC[i])}, REP))`);
  return lines.join("\n");
}

// zetas[k] = 1753^BitRev8(k) mod q, k = 0..255 (FIPS 204, Appendix B)
const Q = 8380417n;
function zetas() {
  const out = [];
  for (let k = 0; k < 256; k++) {
    let brv = 0;
    for (let b = 0, x = k; b < 8; b++, x >>= 1) brv = (brv << 1) | (x & 1);
    let z = 1n;
    for (let e = 0; e < brv; e++) z = (z * 1753n) % Q;
    out.push(z);
  }
  return out;
}
export const ZETAS = zetas();
if (ZETAS[1] !== 4808194n || ZETAS[255] !== 7648983n) throw new Error("zeta generation broken");

export function genZetas(ind) {
  // 256 x 3 bytes = 768 bytes = 24 words, stored big-endian so zeta k = mload(TMP + 3k) >> 232
  const bytes = [];
  for (const z of ZETAS) bytes.push(Number((z >> 16n) & 0xffn), Number((z >> 8n) & 0xffn), Number(z & 0xffn));
  const lines = [`${ind}// zetas[k] = 1753^BitRev8(k) mod q, k = 0..255 (FIPS 204 Appendix B), 3 bytes each, big-endian`];
  for (let w = 0; w < 24; w++) {
    const word = bytes.slice(32 * w, 32 * w + 32).map((b) => b.toString(16).padStart(2, "0")).join("");
    lines.push(`${ind}mstore(add(tmp, ${hex(32 * w)}), 0x${word})`);
  }
  return lines.join("\n");
}

// ---------------- NTT (FIPS 204 Algorithms 41 and 42), two layers per pass ----------------
// Coefficients are one per 32-byte word; byte offsets below are 32 x coefficient offsets.
// Forward: lazy, each layer adds < q, so inputs < 2q give outputs < 10q (no reduction but mulmod).
// Inverse: the sum branch doubles per layer and the difference branch adds K = q << 64 (a multiple of
// q above any value reached) before mulmod; the last pass folds in f = 256^-1 mod q.
const F_INV = 8347681n; // 256^-1 mod q
const NEG = (z) => (Q - z) % Q;
const K_BIG = Q << 64n;

// Radix-4 forward butterfly group on p, p+H, p+L, p+L+H (L = 2H): layer 1 pairs (p, p+L) and
// (p+H, p+L+H) with zeta z1; layer 2 pairs (p, p+H) with z2 and (p+L, p+L+H) with z3.
function fwdBody(p, H, z1, z2, z3) {
  const L = 2 * H, LH = 3 * H;
  const at = (o) => (o === 0 ? p : `add(${p}, ${hex(o)})`);
  return [
    `let x0 := mload(${at(0)})`,
    `let t2 := mulmod(${z1}, mload(${at(L)}), Q)`,
    `let x1 := mload(${at(H)})`,
    `let t3 := mulmod(${z1}, mload(${at(LH)}), Q)`,
    `let u := mulmod(${z2}, add(x1, t3), Q)`,
    `mstore(${at(0)}, add(add(x0, t2), u))`,
    `mstore(${at(H)}, sub(add(add(x0, t2), Q), u))`,
    `u := mulmod(${z3}, sub(add(x1, Q), t3), Q)`,
    `mstore(${at(L)}, sub(add(add(x0, Q), u), t2))`,
    `mstore(${at(LH)}, sub(add(x0, ${hex(2n * Q)}), add(t2, u)))`,
  ];
}
// Radix-4 inverse group: layer 1 (len = H) pairs (p, p+H) with zA, (p+L, p+L+H) with zB;
// layer 2 (len = L) pairs (p, p+L), (p+H, p+L+H) with zC. All zetas here are already negated.
// With fold = [f, zC * f]: the outputs are multiplied by f (last pass), giving canonical values.
function invBody(p, H, zA, zB, zC, fold) {
  const L = 2 * H, LH = 3 * H;
  const at = (o) => (o === 0 ? p : `add(${p}, ${hex(o)})`);
  const K = hex(K_BIG);
  const out = [
    `let x0 := mload(${at(0)})`,
    `let x1 := mload(${at(H)})`,
    `let x2 := mload(${at(L)})`,
    `let x3 := mload(${at(LH)})`,
    `let y1 := mulmod(sub(add(x0, ${K}), x1), ${zA}, Q)`,
    `let y3 := mulmod(sub(add(x2, ${K}), x3), ${zB}, Q)`,
  ];
  if (!fold) {
    out.push(`mstore(${at(H)}, add(y1, y3))`);
    out.push(`mstore(${at(LH)}, mulmod(sub(add(y1, Q), y3), ${zC}, Q))`);
    out.push(`mstore(${at(0)}, add(add(x0, x1), add(x2, x3)))`);
    out.push(`mstore(${at(L)}, mulmod(sub(add(add(x0, x1), ${K}), add(x2, x3)), ${zC}, Q))`);
  } else {
    const [f, zf] = fold;
    out.push(`mstore(${at(H)}, mulmod(add(y1, y3), ${f}, Q))`);
    out.push(`mstore(${at(LH)}, mulmod(sub(add(y1, Q), y3), ${zf}, Q))`);
    out.push(`mstore(${at(0)}, mulmod(add(add(x0, x1), add(x2, x3)), ${f}, Q))`);
    out.push(`mstore(${at(L)}, mulmod(sub(add(add(x0, x1), ${K}), add(x2, x3)), ${zf}, Q))`);
  }
  return out;
}

export function genNtt(ind) {
  const o = [];
  const blk = (lines, d) => lines.map((l) => " ".repeat(d) + l);
  // pass 1: layers len = 128, 64 (one block; zetas[1], zetas[2], zetas[3] are literals), 4 groups per iteration
  o.push(`// layers len = 128, 64: zetas[1], zetas[2..3]`);
  o.push(`for { let p := a let e := add(a, 0x800) } lt(p, e) { p := add(p, 0x80) } {`);
  for (let u = 0; u < 4; u++) o.push(`    {`, ...blk(fwdBody(u ? `add(p, ${hex(32 * u)})` : "p", 0x800, hex(ZETAS[1]), hex(ZETAS[2]), hex(ZETAS[3])), 8), `    }`);
  o.push(`}`);
  // passes 2..4: layers (32,16), (8,4), (2,1); block b uses zetas[k], zetas[2k], zetas[2k+1], k = k0 + b
  for (const [H, k0] of [[0x200, 4], [0x80, 16], [0x20, 64]]) {
    const block = 4 * H;
    o.push(`// layers len = ${(2 * H) / 32}, ${H / 32}: block b uses zetas[${k0} + b], zetas[2 (${k0} + b)], zetas[2 (${k0} + b) + 1]`);
    o.push(`for { let s := a let zp := add(ZT, ${hex(32 * k0)}) } lt(s, add(a, 0x2000)) { s := add(s, ${hex(block)}) zp := add(zp, 0x20) } {`);
    o.push(`    let z1 := mload(zp)`);
    o.push(`    let z2 := mload(sub(shl(1, zp), ZT))`);
    o.push(`    let z3 := mload(sub(shl(1, zp), sub(ZT, 0x20)))`);
    if (H === 0x200) {
      o.push(`    for { let p := s let e := add(s, ${hex(H)}) } lt(p, e) { p := add(p, 0x80) } {`);
      for (let u = 0; u < 4; u++) o.push(`        {`, ...blk(fwdBody(u ? `add(p, ${hex(32 * u)})` : "p", H, "z1", "z2", "z3"), 12), `        }`);
      o.push(`    }`);
    } else if (H === 0x80) {
      for (let u = 0; u < 4; u++) o.push(`    {`, ...blk(fwdBody(u ? `add(s, ${hex(32 * u)})` : "s", H, "z1", "z2", "z3"), 8), `    }`);
    } else o.push(...blk(fwdBody("s", H, "z1", "z2", "z3"), 4));
    o.push(`}`);
  }
  return o.map((l) => ind + l).join("\n");
}

export function genIntt(ind) {
  const o = [];
  const blk = (lines, d) => lines.map((l) => " ".repeat(d) + l);
  // passes 1..3: layers (1,2), (4,8), (16,32). Block B (size 4H) uses kC = kC0 - B:
  // zA = -zetas[2 kC + 1], zB = -zetas[2 kC], zC = -zetas[kC].
  for (const [H, kC0] of [[0x20, 127], [0x80, 31], [0x200, 7]]) {
    const block = 4 * H;
    o.push(`// layers len = ${H / 32}, ${(2 * H) / 32}: block B uses -zetas[2k + 1], -zetas[2k], -zetas[k], k = ${kC0} - B`);
    o.push(`for { let s := a let zp := add(ZT, ${hex(32 * kC0)}) } lt(s, add(a, 0x2000)) { s := add(s, ${hex(block)}) zp := sub(zp, 0x20) } {`);
    o.push(`    let zC := sub(Q, mload(zp))`);
    o.push(`    let zB := sub(Q, mload(sub(shl(1, zp), ZT)))`);
    o.push(`    let zA := sub(Q, mload(sub(shl(1, zp), sub(ZT, 0x20))))`);
    if (H === 0x200) {
      o.push(`    for { let p := s let e := add(s, ${hex(H)}) } lt(p, e) { p := add(p, 0x80) } {`);
      for (let u = 0; u < 4; u++) o.push(`        {`, ...blk(invBody(u ? `add(p, ${hex(32 * u)})` : "p", H, "zA", "zB", "zC"), 12), `        }`);
      o.push(`    }`);
    } else if (H === 0x80) {
      for (let u = 0; u < 4; u++) o.push(`    {`, ...blk(invBody(u ? `add(s, ${hex(32 * u)})` : "s", H, "zA", "zB", "zC"), 8), `    }`);
    } else o.push(...blk(invBody("s", H, "zA", "zB", "zC"), 4));
    o.push(`}`);
  }
  // pass 4: layers 64, 128 with f = 256^-1 folded in: zA = -zetas[3], zB = -zetas[2], zC = -zetas[1]
  o.push(`// layers len = 64, 128 and the final multiplication by f = 256^-1 mod q (folded into the twiddles)`);
  o.push(`for { let p := a let e := add(a, 0x800) } lt(p, e) { p := add(p, 0x80) } {`);
  const fold = [hex(F_INV), hex((NEG(ZETAS[1]) * F_INV) % Q)];
  for (let u = 0; u < 4; u++) o.push(`    {`, ...blk(invBody(u ? `add(p, ${hex(32 * u)})` : "p", 0x800, hex(NEG(ZETAS[3])), hex(NEG(ZETAS[2])), null, fold), 8), `    }`);
  o.push(`}`);
  return o.map((l) => ind + l).join("\n");
}

function splice(src, name, body) {
  const re = new RegExp(`([ \\t]*)// <gen:${name}>[^\\n]*\\n[\\s\\S]*?// </gen:${name}>`);
  const m = src.match(re);
  if (!m) throw new Error(`marker gen:${name} not found`);
  const ind = m[1];
  return src.replace(re, `${ind}// <gen:${name}> generated by contracts/tools/gen-mldsa44.mjs, do not edit by hand\n${body(ind)}\n${ind}// </gen:${name}>`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let src = fs.readFileSync(SOL, "utf8");
  src = splice(src, "keccak", genKeccak);
  src = splice(src, "rc", genRC);
  src = splice(src, "zetas", genZetas);
  src = splice(src, "ntt", genNtt);
  src = splice(src, "intt", genIntt);
  fs.writeFileSync(SOL, src);
  console.log("updated", path.relative(process.cwd(), SOL));
}
