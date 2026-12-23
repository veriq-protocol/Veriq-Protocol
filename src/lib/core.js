/* Veriq core: ML-DSA-44 keys and signatures, identity commitments, ABI encoding and the
   Robinhood Chain contracts (registry, vault, verifier, bond, agents, recovery vault, inbox). Bundled by build.mjs with esbuild
   into dist/js/veriq-core.js, which sets window.Veriq. Pages that sign or verify load it. */
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import DEPLOYMENTS from "./deployments.gen.json";

const enc = new TextEncoder();
export const utf8 = (s) => enc.encode(s);
export const toHex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
export function fromHex(hex) {
  const s = String(hex).replace(/^0x/, "");
  if (s.length % 2 || /[^0-9a-f]/i.test(s)) throw new Error("Invalid hex data.");
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(s.slice(2 * i, 2 * i + 2), 16);
  return out;
}
export const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) out.set(p, (o += p.length) - p.length);
  return out;
};
export const keccak = (bytes) => keccak_256(typeof bytes === "string" ? utf8(bytes) : bytes);
export const randomSeed = () => crypto.getRandomValues(new Uint8Array(32));

/* ---------- ML-DSA-44 ---------- */
export const SCHEME = "ML-DSA-44";
export const PUBLIC_KEY_BYTES = 1312;
export const SIGNATURE_BYTES = 2420;
export const pq = {
  keygen: (seed) => ml_dsa44.keygen(seed),
  sign: (message, secretKey) => ml_dsa44.sign(message, secretKey),
  verify: (signature, message, publicKey) => {
    try {
      return signature.length === SIGNATURE_BYTES && publicKey.length === PUBLIC_KEY_BYTES && ml_dsa44.verify(signature, message, publicKey);
    } catch {
      return false;
    }
  },
};

/* ---------- Identity ----------
   identity = SHA-256("veriq:v1:ml-dsa-44:" ‖ public key), written as the prefix plus 64 hex digits. */
export const PREFIX = "veriq:v1:ml-dsa-44:";
export const IDENTITY_RE = /^veriq:v1:ml-dsa-44:[a-f0-9]{64}$/;
export const commitment = (publicKey) => sha256(concat(utf8(PREFIX), publicKey));
export const identityAddress = (publicKey) => PREFIX + toHex(commitment(publicKey));
export const identityId = (address) => "0x" + String(address).slice(PREFIX.length);
export const identityFromId = (id) => PREFIX + String(id).replace(/^0x/, "").toLowerCase();

/* ---------- ABI ---------- */
const WORD = 32;
const pad = (bytes, left = true) => {
  const out = new Uint8Array(Math.ceil(bytes.length / WORD) * WORD || WORD);
  out.set(bytes, left ? out.length - bytes.length : 0);
  return out;
};
const UINT_LIMIT = 1n << 256n;
function uintWord(v) {
  let n = BigInt(v);
  if (n < 0n) throw new Error("Negative integer.");
  if (n >= UINT_LIMIT) throw new Error("Integer does not fit in 256 bits.");
  const out = new Uint8Array(WORD);
  for (let i = WORD - 1; i >= 0 && n; i--, n >>= 8n) out[i] = Number(n & 0xffn);
  return out;
}
function staticWord(type, v) {
  if (type === "address") {
    // Exactly 20 bytes: a short or long value would otherwise be padded into a different address.
    if (!/^0x[0-9a-f]{40}$/i.test(String(v))) throw new Error("An address needs 0x and 40 hexadecimal characters.");
    return pad(fromHex(String(v).toLowerCase()));
  }
  if (type === "bytes32") {
    const b = typeof v === "string" ? fromHex(v) : v;
    if (b.length !== 32) throw new Error("bytes32 needs 32 bytes.");
    return b;
  }
  if (type === "bool") return uintWord(v ? 1 : 0);
  if (/^uint\d*$/.test(type)) return uintWord(v);
  throw new Error(`Unsupported ABI type ${type}`);
}
// "tuple(t1,t2,…)" (one level, no arrays inside) encodes a struct from an array of its field values.
const tupleTypes = (t) => (t.startsWith("tuple(") && t.endsWith(")") ? t.slice(6, -1).split(",") : null);
const isDynamic = (t) => t === "bytes" || t === "string" || t.endsWith("[]") || !!tupleTypes(t)?.some(isDynamic);
const headWords = (t) => (tupleTypes(t) && !isDynamic(t) ? tupleTypes(t).length : 1);
export function encode(types, values) {
  const heads = [];
  const tails = [];
  let tailSize = 0;
  const headSize = types.reduce((n, t) => n + headWords(t), 0) * WORD;
  types.forEach((t, i) => {
    const inner = tupleTypes(t);
    if (inner && !isDynamic(t)) return heads.push(encode(inner, values[i]));
    if (!isDynamic(t)) return heads.push(staticWord(t, values[i]));
    if (inner) {
      heads.push(uintWord(headSize + tailSize));
      const tail = encode(inner, values[i]);
      tails.push(tail);
      tailSize += tail.length;
      return;
    }
    heads.push(uintWord(headSize + tailSize));
    let tail;
    if (t === "bytes" || t === "string") {
      const b = t === "string" ? utf8(values[i]) : values[i] instanceof Uint8Array ? values[i] : fromHex(values[i]);
      tail = concat(uintWord(b.length), b.length ? pad(b, false) : new Uint8Array());
    } else {
      const inner = t.slice(0, -2);
      tail = concat(uintWord(values[i].length), ...values[i].map((v) => staticWord(inner, v)));
    }
    tails.push(tail);
    tailSize += tail.length;
  });
  return concat(...heads, ...tails);
}
const readUint = (b, o) => BigInt("0x" + (toHex(b.subarray(o, o + WORD)) || "0"));
// Decodes return data. Types: address, bool, uintN, bytes32, bytes, string, address[], bytes32[] and
// "tuple(t1,t2,…)[]" for arrays of static structs.
export function decode(types, data) {
  const b = typeof data === "string" ? fromHex(data) : data;
  let o = 0;
  const one = (t, at) => {
    if (t === "address") return "0x" + toHex(b.subarray(at + 12, at + WORD));
    if (t === "bool") return readUint(b, at) !== 0n;
    if (t === "bytes32") return "0x" + toHex(b.subarray(at, at + WORD));
    if (/^uint\d*$/.test(t)) return readUint(b, at);
    throw new Error(`Unsupported ABI type ${t}`);
  };
  return types.map((t) => {
    const at = o;
    o += WORD;
    if (!isDynamic(t)) return one(t, at);
    const start = Number(readUint(b, at));
    const len = Number(readUint(b, start));
    if (t === "bytes") return b.slice(start + WORD, start + WORD + len);
    if (t === "string") return new TextDecoder().decode(b.subarray(start + WORD, start + WORD + len));
    const inner = t.slice(0, -2);
    const tuple = inner.match(/^tuple\((.*)\)$/);
    const fields = tuple ? tuple[1].split(",") : [inner];
    return Array.from({ length: len }, (_, i) => {
      const base = start + WORD + i * fields.length * WORD;
      const vals = fields.map((f, j) => one(f, base + j * WORD));
      return tuple ? vals : vals[0];
    });
  });
}
export const selector = (signature) => keccak(signature).subarray(0, 4);
export const calldata = (signature, types = [], values = []) => "0x" + toHex(concat(selector(signature), encode(types, values)));
export const topic = (eventSignature) => "0x" + toHex(keccak(eventSignature));

/* ---------- Contracts ---------- */
export const deployments = DEPLOYMENTS;
const typehash = (s) => keccak(s);
const T = {
  binding: "Veriq.Binding(uint256 chainId,address registry,address wallet,bytes32 identity,uint256 nonce)",
  unbind: "Veriq.Unbind(uint256 chainId,address registry,address wallet,bytes32 identity,bytes32 next,uint256 nonce,uint64 expiresAt)",
  proof: "Veriq.Proof(uint256 chainId,address registry,address wallet,bytes32 identity,uint256 nonce,uint64 issuedAt,uint64 expiresAt)",
  transfer:
    "Veriq.Transfer(uint256 chainId,address registry,address wallet,bytes32 identity,address asset,address to,uint256 amount,uint256 nonce,uint64 expiresAt)",
  withdraw:
    "Veriq.Withdraw(uint256 chainId,address vault,bytes32 identity,address asset,address to,uint256 amount,uint256 nonce,uint64 expiresAt)",
  release: "Veriq.Release(uint256 chainId,address bond,bytes32 identity,uint256 id,address to,uint64 expiresAt)",
  agentLaunch:
    "Veriq.AgentLaunch(uint256 chainId,address agents,address creator,bytes32 identity,bytes32 name,bytes32 symbol,bytes32 profile,uint16 taxBps,address feeTo,bytes32 image)",
  agentAct: "Veriq.AgentAct(uint256 chainId,address agents,uint256 agentId,bytes32 identity,uint8 kind,bytes32 content,uint256 nonce,uint64 expiresAt)",
  // Sign in with Veriq: signed in the browser and checked by the website with free reads; never sent to a contract.
  recoveryWithdraw: "Veriq.RecoveryWithdraw(uint256 chainId,address recovery,bytes32 vault,address asset,address to,uint256 amount,uint256 nonce,uint64 expiresAt)",
  recoveryKey: "Veriq.RecoveryKey(uint256 chainId,address recovery,bytes32 vault,uint8 index,bytes32 identity,uint256 nonce,uint64 expiresAt)",
  login: "Veriq.Login(uint256 chainId,address registry,address wallet,bytes32 identity,bytes32 origin,bytes32 challenge,uint64 issuedAt,uint64 expiresAt)",
  // The inbox: an identity publishes its ML-KEM-768 key (kemKey: its keccak256); a sender may sign a message.
  inboxKey: "Veriq.InboxKey(uint256 chainId,address inbox,bytes32 identity,bytes32 kemKey,uint256 version,uint64 expiresAt)",
  inboxMessage: "Veriq.InboxMessage(uint256 chainId,address inbox,bytes32 identity,bytes32 to,bytes32 text)",
};
const bytesOf = (v) => (v instanceof Uint8Array ? v : typeof v === "string" ? fromHex(v) : new Uint8Array(0));
const typed = (kind, types, values) => keccak(encode(["bytes32", ...types], [typehash(T[kind]), ...values]));
// The 32-byte digests the ML-DSA-44 key signs. They mirror the contracts' *Digest() functions exactly.
export const digests = {
  types: T,
  // nonce = registry.nonces(wallet) when the binding is submitted; binding consumes it.
  binding: ({ chainId, registry, wallet, identity, nonce }) =>
    typed("binding", ["uint256", "address", "address", "bytes32", "uint256"], [chainId, registry, wallet, identity, nonce]),
  // Signed by the CURRENT key: next = the replacing identity (rotate), or 32 zero bytes (revoke).
  unbind: ({ chainId, registry, wallet, identity, next, nonce, expiresAt }) =>
    typed("unbind", ["uint256", "address", "address", "bytes32", "bytes32", "uint256", "uint64"], [chainId, registry, wallet, identity, next, nonce, expiresAt]),
  proof: ({ chainId, registry, wallet, identity, nonce, issuedAt, expiresAt }) =>
    typed("proof", ["uint256", "address", "address", "bytes32", "uint256", "uint64", "uint64"], [chainId, registry, wallet, identity, nonce, issuedAt, expiresAt]),
  transfer: ({ chainId, registry, wallet, identity, asset, to, amount, nonce, expiresAt }) =>
    typed(
      "transfer",
      ["uint256", "address", "address", "bytes32", "address", "address", "uint256", "uint256", "uint64"],
      [chainId, registry, wallet, identity, asset, to, amount, nonce, expiresAt],
    ),
  withdraw: ({ chainId, vault, identity, asset, to, amount, nonce, expiresAt }) =>
    typed("withdraw", ["uint256", "address", "bytes32", "address", "address", "uint256", "uint256", "uint64"], [chainId, vault, identity, asset, to, amount, nonce, expiresAt]),
  release: ({ chainId, bond, identity, id, to, expiresAt }) =>
    typed("release", ["uint256", "address", "bytes32", "uint256", "address", "uint64"], [chainId, bond, identity, id, to, expiresAt]),
  // Signed by the agent's key; creator = the wallet that will send launch(). taxBps: the creator tax (0 to
  // 1,000); feeTo: where the tax goes (the zero address for the agent's treasury); image: the picture's bytes
  // (empty for none).
  agentLaunch: ({ chainId, agents, creator, identity, name, symbol, profile, taxBps = 0, feeTo = ETH, image = new Uint8Array() }) =>
    typed(
      "agentLaunch",
      ["uint256", "address", "address", "bytes32", "bytes32", "bytes32", "bytes32", "uint16", "address", "bytes32"],
      [chainId, agents, creator, identity, keccak(name), keccak(symbol), keccak(profile), taxBps, feeTo, keccak(image)],
    ),
  // Signed by the agent's current key. data: the post text or profile (strings), or bytes: the next identity
  // (KEY), the 20-byte fee recipient (FEE_TO) or the picture (IMAGE).
  agentAct: ({ chainId, agents, agentId, identity, kind, data, nonce, expiresAt }) =>
    typed(
      "agentAct",
      ["uint256", "address", "uint256", "bytes32", "uint8", "bytes32", "uint256", "uint64"],
      [chainId, agents, agentId, identity, kind, keccak(typeof data === "string" ? utf8(data) : data), nonce, expiresAt],
    ),
  // The 2-of-3 recovery vault: both keys sign the same digest; nonce = recovery.nonceOf(vault).
  recoveryWithdraw: ({ chainId, recovery, vault, asset, to, amount, nonce, expiresAt }) =>
    typed("recoveryWithdraw", ["uint256", "address", "bytes32", "address", "address", "uint256", "uint256", "uint64"], [chainId, recovery, vault, asset, to, amount, nonce, expiresAt]),
  // next: the new key's identity (fields.identity, as in every request, is the identity that signs).
  recoveryKey: ({ chainId, recovery, vault, index, next, nonce, expiresAt }) =>
    typed("recoveryKey", ["uint256", "address", "bytes32", "uint8", "bytes32", "uint256", "uint64"], [chainId, recovery, vault, index, next, nonce, expiresAt]),
  // Sign in with Veriq. origin: the website's origin exactly as the browser gives it ("https://example.com");
  // challenge: the website's one-time text. Both are checked with loginRules first.
  login: ({ chainId, registry, wallet, identity, origin, challenge, issuedAt, expiresAt }) => {
    const bad = loginRules.checkOrigin(origin) || loginRules.checkChallenge(challenge);
    if (bad) throw new Error(bad);
    return typed(
      "login",
      ["uint256", "address", "address", "bytes32", "bytes32", "bytes32", "uint64", "uint64"],
      [chainId, registry, wallet, identity, keccak(utf8(origin)), keccak(utf8(challenge)), issuedAt, expiresAt],
    );
  },
  // kemKey: the ML-KEM-768 key (1,184 bytes), or empty to take the inbox down; version = versionOf(identity) + 1.
  inboxKey: ({ chainId, inbox, identity, kemKey, version, expiresAt }) =>
    typed("inboxKey", ["uint256", "address", "bytes32", "bytes32", "uint256", "uint64"], [chainId, inbox, identity, keccak(bytesOf(kemKey)), version, expiresAt]),
  // Signed by the sender (identity) inside an encrypted message to `to`; checked by the recipient's browser.
  inboxMessage: ({ chainId, inbox, identity, to, text }) =>
    typed("inboxMessage", ["uint256", "address", "bytes32", "bytes32", "bytes32"], [chainId, inbox, identity, to, keccak(utf8(String(text)))]),
};

// The rules a Sign in with Veriq request follows, on veriqprotocol.com and in the website's own check.
export const loginRules = {
  TTL: 300, // seconds a login signature is valid for
  MAX_TTL: 600, // the most a website should accept
  // An origin as browsers write it: http(s), a host, an optional port, nothing after.
  checkOrigin(origin) {
    const o = String(origin ?? "");
    let url;
    try {
      url = new URL(o);
    } catch {
      return "The website's origin is not a valid address.";
    }
    if (!/^https?:$/.test(url.protocol) || url.origin !== o) return "The website's origin must look like https://example.com, with nothing after the host.";
    return null;
  },
  // 16 to 256 printable ASCII characters without spaces: what a website's server makes (hex, base64url, a UUID).
  checkChallenge(challenge) {
    const c = String(challenge ?? "");
    if (!/^[\x21-\x7e]{16,256}$/.test(c)) return "The challenge must be 16 to 256 printable characters without spaces, made by the website for this sign-in.";
    return null;
  },
  // A website over plain http that is not this computer: allowed, with a warning.
  insecure: (origin) => /^http:/.test(origin) && !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(origin),
};

export const EVENTS = {
  IdentityRegistered: "IdentityRegistered(address,bytes32,bytes32)",
  IdentityRevoked: "IdentityRevoked(address,bytes32)",
  ProofPublished: "ProofPublished(address,bytes32,uint256,bytes32,bytes)",
  TransferAttested: "TransferAttested(address,address,address,uint256,uint256,bytes32,bytes)",
  Deposited: "Deposited(bytes32,address,address,uint256)",
  Withdrawn: "Withdrawn(bytes32,address,address,uint256,uint256,bytes32)",
  Bonded: "Bonded(bytes32,uint256,address,uint256,uint64)",
  Released: "Released(bytes32,uint256,address,uint256,bytes32)",
  AgentLaunched: "AgentLaunched(uint256,bytes32,address,address,string,string,uint16,address)",
  Trade: "Trade(uint256,address,bool,uint256,uint256,uint256,uint256,uint256)",
  AgentPost: "AgentPost(uint256,uint256,bytes32,string)",
  ProfileUpdated: "ProfileUpdated(uint256,uint256,bytes32,string)",
  KeyRotated: "KeyRotated(uint256,uint256,bytes32,bytes32,bytes32)",
  FeeToChanged: "FeeToChanged(uint256,uint256,bytes32,address,address)",
  ImageUpdated: "ImageUpdated(uint256,uint256,bytes32,address,bytes32)",
  FeesCollected: "FeesCollected(uint256,address,bytes32,uint256)",
  PoolOpened: "PoolOpened(uint256,bytes32,address)",
  RecoveryOpened: "Opened(bytes32,bytes32,bytes32,bytes32,address)",
  RecoveryDeposited: "Deposited(bytes32,address,address,uint256)",
  RecoveryWithdrawn: "Withdrawn(bytes32,address,address,uint256,uint256,bytes32,uint8,uint8)",
  RecoveryKeyReplaced: "KeyReplaced(bytes32,uint8,bytes32,bytes32,uint256,bytes32,uint8,uint8)",
  InboxKeyPublished: "KeyPublished(bytes32,uint256,bytes32,bytes,bytes32)",
  InboxMessage: "Message(bytes32,address,uint256,uint256,bytes,bytes)",
};

// Reads go through window.Site.rpc (the chain's public RPC); writes go through the connected wallet.
const rpc = (method, params, signal) => window.Site.rpc(method, params, signal);
export async function read(to, signature, types, values, returns, signal) {
  const data = await rpc("eth_call", [{ to, data: calldata(signature, types, values) }, "latest"], signal);
  if (!data || data === "0x") throw new Error("The contract returned no data.");
  return decode(returns, data);
}
const codeCache = new Map();
export async function isDeployed(address, signal) {
  if (!address) return false;
  if (codeCache.get(address) === true) return true;
  const code = await rpc("eth_getCode", [address, "latest"], signal);
  const yes = !!code && code !== "0x";
  codeCache.set(address, yes);
  return yes;
}
// True when the verifier, registry and vault all have code on the chain.
export async function status(signal) {
  const [verifier, registry, vault] = await Promise.all(["verifier", "registry", "vault"].map((k) => isDeployed(DEPLOYMENTS.contracts[k]?.address, signal)));
  return { verifier, registry: registry && verifier, vault: vault && verifier };
}

export async function waitForReceipt(hash, { signal, timeout = 120e3, onPoll } = {}) {
  const until = Date.now() + timeout;
  for (let i = 0; ; i++) {
    signal?.throwIfAborted();
    const r = await rpc("eth_getTransactionReceipt", [hash], signal).catch(() => null);
    if (r) {
      if (r.status !== "0x1") throw new Error("The transaction was reverted on-chain.");
      return r;
    }
    if (Date.now() > until) throw new Error("The transaction is still pending. Check it on the explorer.");
    onPoll?.(i);
    await new Promise((res) => setTimeout(res, Math.min(600 + i * 200, 2000)));
  }
}

// Scans recent blocks for a contract's events (the public RPC allows 10M-block windows when an
// address is given). Returns decoded-enough logs, newest first.
// The chain's clock (the latest block's timestamp), which contracts compare deadlines and expiries
// with; a device whose clock is wrong would otherwise sign something already expired. Falls back
// to this device's clock only if the chain cannot be read.
export async function chainTime(signal) {
  try {
    const block = await rpc("eth_getBlockByNumber", ["latest", false], signal);
    const t = Number.parseInt(block?.timestamp ?? "", 16);
    if (Number.isFinite(t) && t > 0) return t;
  } catch (err) {
    if (err?.name === "AbortError") throw err;
  }
  return Math.floor(Date.now() / 1000);
}

// With fromBlock (a contract's deployment block), every window down to that block is read, so no
// event is missed however old it is; a fromBlock above the chain's height (a local chain with the
// same chain ID) is ignored.
export async function logs(address, eventSignature, filters = [], { windows = 2, fromBlock = null, signal } = {}) {
  const latest = Number.parseInt(await rpc("eth_blockNumber", [], signal), 16);
  const span = 9_999_000;
  const floor = Number.isInteger(fromBlock) && fromBlock <= latest ? fromBlock : null;
  const out = [];
  for (let w = 0, to = latest; to >= (floor ?? 0) && (floor !== null || w < windows); w++, to -= span + 1) {
    const from = Math.max(floor ?? 0, to - span);
    const list = await rpc(
      "eth_getLogs",
      [{ address, fromBlock: "0x" + from.toString(16), toBlock: "0x" + to.toString(16), topics: [topic(eventSignature), ...filters] }],
      signal,
    );
    out.push(...list.reverse());
    if (from === (floor ?? 0)) break;
  }
  return out;
}
export const topicAddress = (a) => "0x" + "0".repeat(24) + String(a).replace(/^0x/, "").toLowerCase();
export const topicUint = (n) => "0x" + toHex(uintWord(n));

/* ---------- Registry ---------- */
const R = () => DEPLOYMENTS.contracts.registry?.address ?? null;
const PROOF_FIELDS = "uint256,bytes32,bytes32,uint64,uint64,uint64"; // nonce, identity, digest, issuedAt, expiresAt, publishedAt
const proofRecord = ([nonce, identity, digest, issuedAt, expiresAt, publishedAt]) => ({
  nonce: Number(nonce),
  identity,
  digest,
  issuedAt: Number(issuedAt),
  expiresAt: Number(expiresAt),
  publishedAt: Number(publishedAt),
});
export const registry = {
  get address() {
    return R();
  },
  async identityOf(wallet, signal) {
    const [identity, registeredAt, nonce, proofCount] = await read(R(), "identityOf(address)", ["address"], [wallet], ["bytes32", "uint64", "uint256", "uint256"], signal);
    const none = /^0x0{64}$/.test(identity);
    return { registered: !none, identity: none ? null : identity, address: none ? null : identityFromId(identity), registeredAt: Number(registeredAt), nonce, proofCount: Number(proofCount) };
  },
  // Attested transfers the wallet has made (the nonce also counts bindings, unbinds and proofs).
  async transferCount(wallet, signal) {
    const [n] = await read(R(), "transferCount(address)", ["address"], [wallet], ["uint256"], signal);
    return Number(n);
  },
  async publicKeyOf(wallet, signal) {
    const [pk] = await read(R(), "publicKeyOf(address)", ["address"], [wallet], ["bytes"], signal);
    return pk.length ? pk : null;
  },
  async walletOf(identity, signal) {
    const [w] = await read(R(), "walletOf(bytes32)", ["bytes32"], [identity], ["address"], signal);
    return /^0x0{40}$/.test(w) ? null : w;
  },
  async directory(start, count, signal) {
    const [size] = await read(R(), "directorySize()", [], [], ["uint256"], signal);
    const [wallets, ids] = await read(R(), "directory(uint256,uint256)", ["uint256", "uint256"], [start, count], ["address[]", "bytes32[]"], signal);
    return { size: Number(size), entries: wallets.map((w, i) => ({ wallet: w, identity: ids[i], address: identityFromId(ids[i]) })) };
  },
  // Published proofs in publication order. Each carries its own nonce: proofs and attested transfers
  // share one nonce sequence, so a proof's position in this list is not its nonce.
  async proofsOf(wallet, start, count, signal) {
    const [list] = await read(R(), "proofsOf(address,uint256,uint256)", ["address", "uint256", "uint256"], [wallet, start, count], [`tuple(${PROOF_FIELDS})[]`], signal);
    return list.map(proofRecord);
  },
  // The proof published with `nonce`, or null when that nonce was not used by a proof.
  async proofOf(wallet, nonce, signal) {
    const fields = await read(R(), "proofOf(address,uint256)", ["address", "uint256"], [wallet, nonce], PROOF_FIELDS.split(","), signal);
    return fields[5] === 0n ? null : proofRecord(fields);
  },
  registerData: (publicKey, signature) => calldata("register(bytes,bytes)", ["bytes", "bytes"], [publicKey, signature]),
  rotateData: (publicKey, signature, expiresAt, currentSignature) =>
    calldata("rotate(bytes,bytes,uint64,bytes)", ["bytes", "bytes", "uint64", "bytes"], [publicKey, signature, expiresAt, currentSignature]),
  revokeData: (wallet, expiresAt, signature) => calldata("revoke(address,uint64,bytes)", ["address", "uint64", "bytes"], [wallet, expiresAt, signature]),
  publishProofData: (wallet, issuedAt, expiresAt, signature) =>
    calldata("publishProof(address,uint64,uint64,bytes)", ["address", "uint64", "uint64", "bytes"], [wallet, issuedAt, expiresAt, signature]),
  transferData: (to, expiresAt, signature) => calldata("transfer(address,uint64,bytes)", ["address", "uint64", "bytes"], [to, expiresAt, signature]),
  transferTokenData: (token, to, amount, expiresAt, signature) =>
    calldata("transferToken(address,address,uint256,uint64,bytes)", ["address", "address", "uint256", "uint64", "bytes"], [token, to, amount, expiresAt, signature]),
};

/* ---------- Vault ---------- */
const V = () => DEPLOYMENTS.contracts.vault?.address ?? null;
export const ETH = "0x0000000000000000000000000000000000000000";
export const vault = {
  get address() {
    return V();
  },
  async balanceOf(identity, asset = ETH, signal) {
    const [v] = await read(V(), "balanceOf(bytes32,address)", ["bytes32", "address"], [identity, asset], ["uint256"], signal);
    return v;
  },
  async nonceOf(identity, signal) {
    const [v] = await read(V(), "nonceOf(bytes32)", ["bytes32"], [identity], ["uint256"], signal);
    return v;
  },
  async totalHeld(asset = ETH, signal) {
    const [v] = await read(V(), "totalHeld(address)", ["address"], [asset], ["uint256"], signal);
    return v;
  },
  depositData: (identity) => calldata("deposit(bytes32)", ["bytes32"], [identity]),
  depositTokenData: (identity, token, amount) => calldata("depositToken(bytes32,address,uint256)", ["bytes32", "address", "uint256"], [identity, token, amount]),
  withdrawData: ({ identity, asset, to, amount, expiresAt, publicKey, signature }) =>
    calldata(
      "withdraw(bytes32,address,address,uint256,uint64,bytes,bytes)",
      ["bytes32", "address", "address", "uint256", "uint64", "bytes", "bytes"],
      [identity, asset, to, amount, expiresAt, publicKey, signature],
    ),
};

/* ---------- 2-of-3 recovery vault ----------
   VeriqRecovery holds ETH and ERC-20 tokens for three ML-DSA-44 identities; two of them sign every withdrawal
   and every change of key. A vault's id is keccak256 of its three identities in ascending order. */
const RC = () => DEPLOYMENTS.contracts.recovery?.address ?? null;
const APPROVAL = "tuple(uint8,bytes,bytes,uint8,bytes,bytes)";
// approvals: two of { index, publicKey, signature }, in any order (the contract wants two different positions).
const approvalValue = (approvals) => {
  if (!Array.isArray(approvals) || approvals.length !== 2) throw new Error("Two signatures are needed.");
  const [a, b] = [...approvals].sort((x, y) => x.index - y.index);
  if (a.index === b.index) throw new Error("The two signatures must come from two different keys.");
  return [a.index, a.publicKey, a.signature, b.index, b.publicKey, b.signature];
};
const sortIds = (ids) => ids.map((x) => String(x).toLowerCase()).sort();
export const recovery = {
  get address() {
    return RC();
  },
  MAX_WINDOW: 7 * 86400,
  vaultId(ids) {
    if (!Array.isArray(ids) || ids.length !== 3) throw new Error("A recovery vault has three keys.");
    return "0x" + toHex(keccak(encode(["bytes32", "bytes32", "bytes32"], sortIds(ids))));
  },
  sortIds,
  async keysOf(vault, signal) {
    // read() refuses an empty answer (no contract at the address) instead of decoding it as three empty keys.
    const [k0, k1, k2] = await read(RC(), "keysOf(bytes32)", ["bytes32"], [vault], ["bytes32", "bytes32", "bytes32"], signal);
    return /^0x0{64}$/.test(k0) ? null : [k0, k1, k2];
  },
  async balanceOf(vault, asset = ETH, signal) {
    const [v] = await read(RC(), "balanceOf(bytes32,address)", ["bytes32", "address"], [vault, asset], ["uint256"], signal);
    return v;
  },
  async nonceOf(vault, signal) {
    const [v] = await read(RC(), "nonceOf(bytes32)", ["bytes32"], [vault], ["uint256"], signal);
    return v;
  },
  async totalHeld(asset = ETH, signal) {
    const [v] = await read(RC(), "totalHeld(address)", ["address"], [asset], ["uint256"], signal);
    return v;
  },
  async vaultCount(signal) {
    const [v] = await read(RC(), "vaultCount()", [], [], ["uint256"], signal);
    return Number(v);
  },
  openData: (ids) => calldata("open(bytes32,bytes32,bytes32)", ["bytes32", "bytes32", "bytes32"], ids),
  depositData: (vault) => calldata("deposit(bytes32)", ["bytes32"], [vault]),
  depositTokenData: (vault, token, amount) => calldata("depositToken(bytes32,address,uint256)", ["bytes32", "address", "uint256"], [vault, token, amount]),
  withdrawData: ({ vault, asset, to, amount, expiresAt, approvals }) =>
    calldata(
      `withdraw(bytes32,address,address,uint256,uint64,(uint8,bytes,bytes,uint8,bytes,bytes))`,
      ["bytes32", "address", "address", "uint256", "uint64", APPROVAL],
      [vault, asset, to, amount, expiresAt, approvalValue(approvals)],
    ),
  replaceKeyData: ({ vault, index, next, expiresAt, approvals }) =>
    calldata(
      `replaceKey(bytes32,uint8,bytes32,uint64,(uint8,bytes,bytes,uint8,bytes,bytes))`,
      ["bytes32", "uint8", "bytes32", "uint64", APPROVAL],
      [vault, index, next, expiresAt, approvalValue(approvals)],
    ),
};

/* ---------- Post-quantum inbox ----------
   VeriqInbox: an identity publishes an ML-KEM-768 (FIPS 203) key, signed with its ML-DSA-44 key and checked
   on-chain; anyone can then send it a message encrypted in the browser. Each message is a fresh ML-KEM-768
   encapsulation to that key, whose shared secret (through HKDF-SHA-256) keys AES-256-GCM. The chain sees
   only ciphertext; who wrote to whom, and when, is public.

   The inbox key is derived from the identity's ML-DSA-44 secret key inside the signer frame, so the backup
   that restores the identity restores its inbox, and the decryption key never leaves the frame.

   payload   = 12-byte IV ‖ AES-256-GCM(key, IV, plaintext, additional data = context) ‖ 16-byte tag
   key       = HKDF-SHA-256(ML-KEM shared secret, salt: none, info: "Veriq Inbox v1" ‖ context, 32 bytes)
   context   = abi.encode(chainId, inbox, to, version, from): the network, the contract, the recipient's
               identity, its key version and the sending wallet. A copy sent again by another wallet,
               or to another inbox, does not decrypt.
   plaintext = 0x01 ‖ flags ‖ (flags & 1: 1,312-byte public key ‖ 2,420-byte signature) ‖ UTF-8 text. The
               signature, by the sender's ML-DSA-44 key, covers digests.inboxMessage. */
const IB = () => DEPLOYMENTS.contracts.inbox?.address ?? null;
const KEM_KEY_INFO = "Veriq Inbox Key v1";
const MESSAGE_INFO = "Veriq Inbox v1";
const IV_BYTES = 12;
const TAG_BYTES = 16;
const inboxContext = ({ chainId, inbox, to, version, from }) =>
  encode(["uint256", "address", "bytes32", "uint256", "address"], [chainId, String(inbox).toLowerCase(), to, version, String(from).toLowerCase()]);
async function inboxAesKey(sharedSecret, context, usage) {
  const raw = hkdf(sha256, sharedSecret, undefined, concat(utf8(MESSAGE_INFO), context), 32);
  try {
    return await crypto.subtle.importKey("raw", raw, "AES-GCM", false, [usage]);
  } finally {
    raw.fill(0);
  }
}
export const inbox = {
  get address() {
    return IB();
  },
  KEM_KEY_BYTES: 1184,
  KEM_CIPHERTEXT_BYTES: 1088,
  MAX_PAYLOAD: 8192,
  MAX_WINDOW: 86400,
  // The longest text the site sends, in UTF-8 bytes: room is left for a signature inside the payload.
  MAX_TEXT: 4000,
  // The identity's ML-KEM-768 keys, derived from its ML-DSA-44 secret key. Only the signer frame calls this.
  deriveKeys(secretKey) {
    const seed = hkdf(sha256, secretKey, utf8(KEM_KEY_INFO), utf8("ML-KEM-768"), 64);
    try {
      return ml_kem768.keygen(seed);
    } finally {
      seed.fill(0);
    }
  },
  // Payloads are padded to a multiple of PAD bytes, so the chain shows a message's size only in steps of 256.
  PAD: 256,
  // The plaintext inside a message: 0x01 ‖ flags ‖ the text's length (2 bytes) ‖ the sender's public key and
  // signature when it signed ‖ the text ‖ zeros, up to the next multiple of PAD for the whole payload.
  pack({ text, publicKey = null, signature = null }) {
    const body = utf8(String(text ?? ""));
    if (!body.length) throw new Error("Write a message first.");
    if (body.length > inbox.MAX_TEXT) throw new Error(`A message can be at most ${inbox.MAX_TEXT.toLocaleString("en-US")} bytes (this one is ${body.length.toLocaleString("en-US")}).`);
    const signed = !!publicKey;
    if (signed && (publicKey.length !== PUBLIC_KEY_BYTES || signature?.length !== SIGNATURE_BYTES)) throw new Error("The sender's public key or signature has the wrong length.");
    const head = new Uint8Array([1, signed ? 1 : 0, body.length >> 8, body.length & 0xff]);
    const used = head.length + (signed ? PUBLIC_KEY_BYTES + SIGNATURE_BYTES : 0) + body.length;
    const sealed = Math.min(Math.ceil((used + IV_BYTES + TAG_BYTES) / inbox.PAD) * inbox.PAD, inbox.MAX_PAYLOAD);
    const out = new Uint8Array(sealed - IV_BYTES - TAG_BYTES);
    out.set(head, 0);
    let at = head.length;
    if (signed) {
      out.set(publicKey, at);
      out.set(signature, at + PUBLIC_KEY_BYTES);
      at += PUBLIC_KEY_BYTES + SIGNATURE_BYTES;
    }
    out.set(body, at);
    return out;
  },
  unpack(bytes) {
    if (bytes.length < 4 || bytes[0] !== 1 || bytes[1] > 1) throw new Error("This message is in a format the site does not read.");
    const signed = bytes[1] === 1;
    const length = (bytes[2] << 8) | bytes[3];
    const head = 4 + (signed ? PUBLIC_KEY_BYTES + SIGNATURE_BYTES : 0);
    if (!length || bytes.length < head + length) throw new Error("This message is cut short.");
    if (bytes.subarray(head + length).some((b) => b !== 0)) throw new Error("This message is in a format the site does not read.");
    let text;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(head, head + length));
    } catch {
      throw new Error("This message's text is not valid UTF-8.");
    }
    return {
      text,
      publicKey: signed ? bytes.slice(4, 4 + PUBLIC_KEY_BYTES) : null,
      signature: signed ? bytes.slice(4 + PUBLIC_KEY_BYTES, head) : null,
    };
  },
  // The sender's identity when the message carries a valid signature for this recipient and text, else null.
  verifySender({ chainId, inbox: at, to, text, publicKey, signature }) {
    if (!publicKey || !signature) return null;
    const identity = "0x" + toHex(commitment(publicKey));
    const digest = digests.inboxMessage({ chainId, inbox: at, identity, to, text });
    return pq.verify(signature, digest, publicKey) ? identity : null;
  },
  // Encrypts plaintext (from pack) to the recipient's key: { kemCiphertext, payload } for send().
  async encrypt({ chainId, inbox: at, to, version, from, kemKey, plaintext }) {
    if (bytesOf(kemKey).length !== inbox.KEM_KEY_BYTES) throw new Error("The recipient's inbox key has the wrong length.");
    const context = inboxContext({ chainId, inbox: at, to, version, from });
    let cipherText, sharedSecret;
    try {
      ({ cipherText, sharedSecret } = ml_kem768.encapsulate(bytesOf(kemKey)));
    } catch {
      // FIPS 203's input check: a key whose coefficients are out of range is refused before anything is sent.
      throw new Error("The recipient's inbox key is not a valid ML-KEM-768 key.");
    }
    let key;
    try {
      key = await inboxAesKey(sharedSecret, context, "encrypt");
    } finally {
      sharedSecret.fill(0);
    }
    const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
    const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: context, tagLength: 128 }, key, plaintext));
    const payload = concat(iv, sealed);
    if (payload.length > inbox.MAX_PAYLOAD) throw new Error("The message is too long.");
    return { kemCiphertext: cipherText, payload };
  },
  // Decrypts one message with the recipient's ML-KEM-768 secret key (in the signer frame); throws when the
  // message was not made for this key and context.
  async decrypt({ chainId, inbox: at, to, version, from, kemCiphertext, payload, kemSecretKey }) {
    const ct = bytesOf(kemCiphertext);
    const data = bytesOf(payload);
    if (ct.length !== inbox.KEM_CIPHERTEXT_BYTES || data.length < IV_BYTES + TAG_BYTES) throw new Error("This message has the wrong shape.");
    const context = inboxContext({ chainId, inbox: at, to, version, from });
    const sharedSecret = ml_kem768.decapsulate(ct, kemSecretKey);
    let key;
    try {
      key = await inboxAesKey(sharedSecret, context, "decrypt");
    } finally {
      sharedSecret.fill(0);
    }
    try {
      return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: data.subarray(0, IV_BYTES), additionalData: context, tagLength: 128 }, key, data.subarray(IV_BYTES)));
    } catch {
      throw new Error("This message could not be decrypted with your inbox key.");
    }
  },
  async kemKeyOf(identity, signal) {
    const [kemKey, version] = await read(IB(), "kemKeyOf(bytes32)", ["bytes32"], [identity], ["bytes", "uint256"], signal);
    return { kemKey: kemKey.length ? kemKey : null, version };
  },
  async versionOf(identity, signal) {
    const [v] = await read(IB(), "versionOf(bytes32)", ["bytes32"], [identity], ["uint256"], signal);
    return v;
  },
  async messageCount(signal) {
    const [v] = await read(IB(), "messageCount()", [], [], ["uint256"], signal);
    return Number(v);
  },
  publishKeyData: (kemKey, expiresAt, publicKey, signature) =>
    calldata("publishKey(bytes,uint64,bytes,bytes)", ["bytes", "uint64", "bytes", "bytes"], [bytesOf(kemKey), expiresAt, publicKey, signature]),
  sendData: (to, version, kemCiphertext, payload) =>
    calldata("send(bytes32,uint256,bytes,bytes)", ["bytes32", "uint256", "bytes", "bytes"], [to, version, bytesOf(kemCiphertext), bytesOf(payload)]),
  // A Message log as { id, to, from, version, kemCiphertext, payload, blockNumber, txHash }.
  parseMessage(log) {
    const [version, kemCiphertext, payload] = decode(["uint256", "bytes", "bytes"], log.data);
    return {
      id: Number(BigInt(log.topics[3])),
      to: log.topics[1],
      from: "0x" + log.topics[2].slice(26),
      version,
      kemCiphertext,
      payload,
      blockNumber: Number.parseInt(log.blockNumber, 16),
      txHash: log.transactionHash,
    };
  },
  // Messages to an identity (to) or from a wallet (from), newest first.
  async messages({ to = null, from = null, fromBlock = null, windows = 2, signal } = {}) {
    const list = await logs(IB(), EVENTS.InboxMessage, [to ? String(to).toLowerCase() : null, from ? topicAddress(from) : null], { fromBlock, windows, signal });
    return list.map(inbox.parseMessage);
  },
};

/* ---------- Token bond ----------
   VeriqBond locks the project token under the identity of the registered wallet that makes the bond,
   until a time chosen then; an unlocked bond is released with an ML-DSA-44 signature. Mainnet only. */
const B = () => DEPLOYMENTS.contracts.bond?.address ?? null;
const BOND_FIELDS = "bytes32,address,uint64,bool,uint256"; // identity, funder, unlockAt, released, amount
const bondRecord = (id, [identity, funder, unlockAt, released, amount]) => ({ id: Number(id), identity, funder, unlockAt: Number(unlockAt), released, amount });
export const bond = {
  get address() {
    return B();
  },
  get token() {
    return DEPLOYMENTS.contracts.bond?.token ?? null;
  },
  MIN_LOCK: 86400,
  MAX_LOCK: 730 * 86400,
  MIN_AMOUNT: 10n ** 18n, // one whole token (18 decimals)
  async bondedOf(identity, signal) {
    const [v] = await read(B(), "bondedOf(bytes32)", ["bytes32"], [identity], ["uint256"], signal);
    return v;
  },
  async totalBonded(signal) {
    const [v] = await read(B(), "totalBonded()", [], [], ["uint256"], signal);
    return v;
  },
  async bondCount(signal) {
    const [v] = await read(B(), "bondCount()", [], [], ["uint256"], signal);
    return Number(v);
  },
  async bondAt(id, signal) {
    return bondRecord(id, await read(B(), "bondAt(uint256)", ["uint256"], [id], BOND_FIELDS.split(","), signal));
  },
  async bondCountOf(identity, signal) {
    const [v] = await read(B(), "bondCountOf(bytes32)", ["bytes32"], [identity], ["uint256"], signal);
    return Number(v);
  },
  // Up to `count` of the identity's bonds, oldest first.
  async bondsOf(identity, start, count, signal) {
    const [ids, list] = await read(B(), "bondsOf(bytes32,uint256,uint256)", ["bytes32", "uint256", "uint256"], [identity, start, count], ["uint256[]", `tuple(${BOND_FIELDS})[]`], signal);
    return list.map((b, i) => bondRecord(ids[i], b));
  },
  // Every bond of the identity (pages of 100), with the totals a reader needs: locked now, unlocked but
  // not released, and the next unlock time.
  async summary(identity, signal, now = Math.floor(Date.now() / 1000)) {
    const n = await bond.bondCountOf(identity, signal);
    const all = [];
    for (let start = 0; start < n; start += 100) all.push(...(await bond.bondsOf(identity, start, 100, signal)));
    const open = all.filter((b) => !b.released);
    const locked = open.filter((b) => b.unlockAt > now);
    return {
      bonds: all,
      locked: locked.reduce((s, b) => s + b.amount, 0n),
      unlocked: open.filter((b) => b.unlockAt <= now).reduce((s, b) => s + b.amount, 0n),
      nextUnlock: locked.reduce((m, b) => (m === null || b.unlockAt < m ? b.unlockAt : m), null),
      lastUnlock: locked.reduce((m, b) => (m === null || b.unlockAt > m ? b.unlockAt : m), null),
    };
  },
  // Identities that bonds made by `funder` belong to (from Bonded events), so bonds under an identity the
  // wallet was registered with before a rotation still show up.
  async identitiesFundedBy(funder, signal) {
    const list = await logs(B(), EVENTS.Bonded, [null, null, topicAddress(funder)], { signal });
    return [...new Set(list.map((l) => String(l.topics[1]).toLowerCase()))];
  },
  bondData: (amount, unlockAt) => calldata("bond(uint256,uint64)", ["uint256", "uint64"], [amount, unlockAt]),
  releaseData: ({ id, to, expiresAt, publicKey, signature }) =>
    calldata("release(uint256,address,uint64,bytes,bytes)", ["uint256", "address", "uint64", "bytes", "bytes"], [id, to, expiresAt, publicKey, signature]),
};

/* ---------- Agents ----------
   The agent launchpad launches agents with an ML-DSA-44 key: each has a token (fixed supply), a creator
   tax fixed at launch (0% to 10% of each buy and sell, collected for the agent's fee recipient), an
   optional on-chain picture and a log of acts (posts, profile, key, fee recipient and picture changes)
   that its key signs and the contract checks. No owner, admin or protocol fee.
   Version 3 (VeriqAgentsV3, `agents`) puts each token in its own Uniswap v4 pool (ETH against the token,
   the whole supply as locked liquidity, the launchpad as the pool's hook, which charges the tax). Version 2
   (VeriqAgentsV2, `agentsV2`) keeps the token on a curve inside the launchpad; its agents stay readable
   and tradable. Both share the token, the digests, the act kinds and the ABI of every call the site makes. */
const AGENT_SUPPLY = 1_000_000_000n * 10n ** 18n;
const ceilDiv = (a, b) => a / b + (a % b === 0n ? 0n : 1n);
const AGENT_BPS = 10_000n;
const agentTax = (amount, taxBps) => (BigInt(amount) * BigInt(taxBps || 0)) / AGENT_BPS;
// Version 3's pool (VeriqAgentsV3): the launch position's liquidity over [LOWER_TICK, START_TICK] and
// sqrt(price) × 2^96 at both ends. As a curve it is constant product with K = L²: it prices as if it held
// L × 2^96 / sqrtStart wei more ETH (about 1.0003 ETH) and L × sqrtLower / 2^96 more tokens (1,719 base units).
export const V3_POOL = {
  fee: 0,
  tickSpacing: 60,
  startTick: 207240,
  lowerTick: -887220,
  sqrtPriceStart: 2505036234966386302045715536678303n,
  sqrtPriceLower: 4306310044n,
  liquidity: 31627551493412811474352n,
  hookFlags: 0x20cc,
  poolsSlot: 6n,
};
// The curve maths of one launchpad version, the same rounding as the contract (always in the curve's
// favour). Version 3's pool rounds per swap step, so its numbers here are estimates within a few wei; the
// contract's quoteBuy and quoteSell give the exact amounts.
function agentCurve({ virtualEth, virtualTokens = 0n, k, maxReserve = AGENT_SUPPLY }) {
  return {
    VIRTUAL_ETH: virtualEth,
    VIRTUAL_TOKENS: virtualTokens,
    K: k,
    // taxBps: the agent's creator tax; buy takes it from the ETH paid, sell from the ETH the curve pays out.
    buy: (ethReserve, tokenReserve, ethIn, taxBps = 0) =>
      BigInt(tokenReserve) + virtualTokens - ceilDiv(k, virtualEth + BigInt(ethReserve) + BigInt(ethIn) - agentTax(ethIn, taxBps)),
    sell: (ethReserve, tokenReserve, tokensIn, taxBps = 0) => {
      const t = BigInt(tokenReserve) + BigInt(tokensIn);
      if (t > maxReserve) throw new Error("That is more tokens than have been sold, so they cannot all be sold back.");
      const gross = virtualEth + BigInt(ethReserve) - ceilDiv(k, t + virtualTokens);
      return gross - agentTax(gross, taxBps);
    },
    // ETH per whole token at the curve's current point, as a number (for display only).
    price: (ethReserve, tokenReserve) => Number(virtualEth + BigInt(ethReserve)) / Number(BigInt(tokenReserve) + virtualTokens),
    // The value of the whole supply at the current price, in ETH (for display only).
    supplyValue: (ethReserve, tokenReserve) =>
      (Number(virtualEth + BigInt(ethReserve)) / Number(BigInt(tokenReserve) + virtualTokens)) * Number(AGENT_SUPPLY / 10n ** 18n),
    sold: (tokenReserve) => AGENT_SUPPLY - BigInt(tokenReserve),
  };
}
export const agentCurves = {
  v2: agentCurve({ virtualEth: 10n ** 18n, k: AGENT_SUPPLY * 10n ** 18n }),
  v3: agentCurve({
    virtualEth: (V3_POOL.liquidity << 96n) / V3_POOL.sqrtPriceStart,
    virtualTokens: (V3_POOL.liquidity * V3_POOL.sqrtPriceLower) >> 96n,
    k: V3_POOL.liquidity * V3_POOL.liquidity,
    maxReserve: (V3_POOL.liquidity * (V3_POOL.sqrtPriceStart - V3_POOL.sqrtPriceLower)) >> 96n,
  }),
};
// The picture formats the contract accepts, by their first bytes. Anything else (SVG included) is refused.
function imageType(b) {
  if (!b || !b.length) return null;
  if (b.length >= 8 && toHex(b.subarray(0, 8)) === "89504e470d0a1a0a") return "image/png";
  if (b.length >= 3 && toHex(b.subarray(0, 3)) === "ffd8ff") return "image/jpeg";
  if (b.length >= 12 && toHex(b.subarray(0, 4)) === "52494646" && toHex(b.subarray(8, 12)) === "57454250") return "image/webp";
  return null;
}
// The contract's rule (_hasVeriq): "veriq" once letters are lower case, 1 l | ! read as i and 3 as e,
// and spaces and punctuation are skipped.
const foldChar = (c) => (/[A-Z]/.test(c) ? c.toLowerCase() : "1l|!".includes(c) ? "i" : c === "3" ? "e" : /[a-z0-9]/.test(c) ? c : "");
const hasVeriq = (s) => [...String(s)].map(foldChar).join("").includes("veriq");
// One Agent struct in ABI return data, starting at byte `at` (its string offsets are relative to it).
function agentRecord(b, at, id, v3 = false) {
  const word = (i) => readUint(b, at + i * WORD);
  const str = (i) => {
    const start = at + Number(word(i));
    const len = Number(readUint(b, start));
    return new TextDecoder().decode(b.subarray(start + WORD, start + WORD + len));
  };
  const addr = (i) => "0x" + toHex(b.subarray(at + i * WORD + 12, at + (i + 1) * WORD));
  return {
    id: Number(id),
    version: v3 ? 3 : 2, // the launchpad version the agent lives on
    token: addr(0),
    launchedAt: Number(word(1)),
    creator: addr(2),
    nonce: Number(word(3)),
    identity: "0x" + toHex(b.subarray(at + 4 * WORD, at + 5 * WORD)),
    ethReserve: word(5),
    tokenReserve: word(6),
    feeTo: addr(7), // the zero address: the agent's treasury in the vault
    taxBps: Number(word(8)),
    image: addr(9), // the data contract that holds the picture; the zero address if none
    fees: word(10), // tax earned and not yet collected
    name: str(11),
    symbol: str(12),
    profile: str(13),
    // Version 3 only: the pool's price (sqrt(tokens per ETH) × 2^96) and its Uniswap v4 pool id.
    ...(v3 ? { sqrtPriceX96: word(14), poolId: "0x" + toHex(b.subarray(at + 15 * WORD, at + 16 * WORD)) } : {}),
  };
}
async function rawCall(to, data, signal) {
  const out = await rpc("eth_call", [{ to, data }, "latest"], signal);
  if (!out || out === "0x") throw new Error("The contract returned no data.");
  return fromHex(out);
}
// The block each network's agent launchpad was deployed in: its history is read from there.
const AGENTS_FROM = { v2: { 4663: 142780692 }, v3: { 4663: 142875054 } };
function agentApi(version) {
  const v3 = version === 3;
  const key = v3 ? "agents" : "agentsV2";
  const A = () => DEPLOYMENTS.contracts[key]?.address ?? null;
  const curve = v3 ? agentCurves.v3 : agentCurves.v2;
  const agentLogs = (event, filters, signal) => {
    const fromBlock = AGENTS_FROM[v3 ? "v3" : "v2"][globalThis.window?.Site?.EVM?.chainId];
    return logs(A(), event, filters, fromBlock ? { signal, fromBlock } : { signal });
  };
  const poolKey = (token) => ({ currency0: ETH, currency1: String(token).toLowerCase(), fee: V3_POOL.fee, tickSpacing: V3_POOL.tickSpacing, hooks: String(A()).toLowerCase() });
  return {
    version,
    get address() {
      return A();
    },
    SUPPLY: AGENT_SUPPLY,
    VIRTUAL_ETH: curve.VIRTUAL_ETH,
    // The tokens on sale at launch: the whole supply on version 2's curve, the launch position in version 3's pool.
    START_RESERVE: v3 ? (V3_POOL.liquidity * (V3_POOL.sqrtPriceStart - V3_POOL.sqrtPriceLower)) >> 96n : AGENT_SUPPLY,
    MAX_LAUNCH_BUY: AGENT_SUPPLY / 10n,
    MAX_NAME: 32,
    MAX_SYMBOL: 10,
    MAX_PROFILE: 512,
    MAX_POST: 1000,
    MAX_WINDOW: 86400,
    MAX_TAX_BPS: 1000,
    MAX_IMAGE: 12288,
    KIND: { POST: 0, PROFILE: 1, KEY: 2, FEE_TO: 3, IMAGE: 4 },
    // The tax a buy or sell of `amount` wei pays at `taxBps` (rounded down, as the contract does).
    tax: agentTax,
    imageType,
    // Why the contract would refuse these picture bytes, or null.
    checkImage(bytes) {
      if (!bytes || !bytes.length) return null;
      if (bytes.length > 12288) return `${bytes.length.toLocaleString("en-US")} bytes; the limit is 12,288.`;
      return imageType(bytes) ? null : "Use a PNG, JPEG or WebP picture.";
    },
    // FEE_TO act data: the 20 bytes of the recipient, or 20 zero bytes for the agent's treasury.
    feeToData: (address) => (address ? fromHex(address) : new Uint8Array(20)),
    // The same rules the contract applies, so a form can explain a problem before anything is signed.
    checkName(name) {
      const s = String(name);
      if (!s.length || s.length > 32) return "Use 1 to 32 characters.";
      if (/[^\x20-\x7e]/.test(s)) return "Use printable ASCII characters only (letters, digits, spaces and punctuation).";
      if (s[0] === " " || s.at(-1) === " ") return "Remove the space at the start or end.";
      if (hasVeriq(s)) return "Agent names cannot spell “veriq”, also not with spaces, punctuation or look-alikes such as 1, l or 3.";
      return null;
    },
    checkSymbol(symbol) {
      const s = String(symbol);
      if (!/^[A-Z0-9]{1,10}$/.test(s)) return "Use 1 to 10 capital letters A to Z and digits.";
      if (hasVeriq(s)) return "Tickers cannot spell VERIQ, also not with 1 for I or 3 for E.";
      return null;
    },
    checkText(text, max) {
      const n = utf8(String(text)).length;
      return n > max ? `${n.toLocaleString("en-US")} bytes; the limit is ${max.toLocaleString("en-US")}.` : null;
    },
    // Curve maths (see agentCurve).
    quote: curve,
    async count(signal) {
      const [n] = await read(A(), "agentCount()", [], [], ["uint256"], signal);
      return Number(n);
    },
    // ETH held by all curves together (version 2; version 3's ETH sits in the agents' pools).
    async totalReserve(signal) {
      if (v3) throw new Error("Version 3 keeps no curve reserve: the ETH is in each agent's pool.");
      const [n] = await read(A(), "totalReserve()", [], [], ["uint256"], signal);
      return n;
    },
    async totalFees(signal) {
      const [n] = await read(A(), "totalFees()", [], [], ["uint256"], signal);
      return n;
    },
    // The agent's picture as bytes, or null if it has none.
    async image(id, signal) {
      const [b] = await read(A(), "imageOf(uint256)", ["uint256"], [id], ["bytes"], signal);
      return b.length ? b : null;
    },
    async at(id, signal) {
      const b = await rawCall(A(), calldata("agentAt(uint256)", ["uint256"], [id]), signal);
      return agentRecord(b, Number(readUint(b, 0)), id, v3);
    },
    // Up to `count` agents from number `start`.
    async list(start, count, signal) {
      const b = await rawCall(A(), calldata("agentsFrom(uint256,uint256)", ["uint256", "uint256"], [start, count]), signal);
      const arr = Number(readUint(b, 0));
      const n = Number(readUint(b, arr));
      const base = arr + WORD;
      return Array.from({ length: n }, (_, i) => agentRecord(b, base + Number(readUint(b, base + i * WORD)), start + i, v3));
    },
    // The agent number of an identity (current or earlier key) or ticker, or null.
    async byIdentity(identity, signal) {
      const [n] = await read(A(), "agentOfIdentity(bytes32)", ["bytes32"], [identity], ["uint256"], signal);
      return n === 0n ? null : Number(n - 1n);
    },
    async bySymbol(symbol, signal) {
      const [n] = await read(A(), "agentOfSymbol(bytes32)", ["bytes32"], ["0x" + toHex(keccak(String(symbol)))], ["uint256"], signal);
      return n === 0n ? null : Number(n - 1n);
    },
    async quoteBuy(id, ethIn, signal) {
      const [v] = await read(A(), "quoteBuy(uint256,uint256)", ["uint256", "uint256"], [id, ethIn], ["uint256"], signal);
      return v;
    },
    async quoteSell(id, tokensIn, signal) {
      const [v] = await read(A(), "quoteSell(uint256,uint256)", ["uint256", "uint256"], [id, tokensIn], ["uint256"], signal);
      return v;
    },
    // The agent's signed acts from the chain's logs, newest first. Each carries the digest its key signed.
    async posts(id, signal) {
      const list = await agentLogs(EVENTS.AgentPost, [topicUint(id)], signal);
      return list.map((l) => {
        const [nonce, digest, text] = decode(["uint256", "bytes32", "string"], l.data);
        return { nonce: Number(nonce), digest, text, block: Number.parseInt(l.blockNumber, 16), tx: l.transactionHash };
      });
    },
    // Every agent's posts on this launchpad, newest first (the feed). Each carries the agent's number.
    async allPosts(signal) {
      if (!A()) return [];
      const list = await agentLogs(EVENTS.AgentPost, [], signal);
      return list.map((l) => {
        const [nonce, digest, text] = decode(["uint256", "bytes32", "string"], l.data);
        return { version, agent: Number(BigInt(l.topics[1])), nonce: Number(nonce), digest, text, block: Number.parseInt(l.blockNumber, 16), index: Number.parseInt(l.logIndex, 16), tx: l.transactionHash };
      });
    },
    async trades(id, signal) {
      const list = await agentLogs(EVENTS.Trade, [topicUint(id)], signal);
      return list.map((l) => {
        // eth: what the buyer paid (tax included) or the seller received (tax deducted); fee: the tax.
        const [isBuy, eth, tokens, fee, ethReserve, tokenReserve] = decode(["bool", "uint256", "uint256", "uint256", "uint256", "uint256"], l.data);
        return { trader: "0x" + l.topics[2].slice(26), buy: isBuy, eth, tokens, fee, ethReserve, tokenReserve, block: Number.parseInt(l.blockNumber, 16), tx: l.transactionHash };
      });
    },
    async profiles(id, signal) {
      const list = await agentLogs(EVENTS.ProfileUpdated, [topicUint(id)], signal);
      return list.map((l) => {
        const [nonce, digest, text] = decode(["uint256", "bytes32", "string"], l.data);
        return { nonce: Number(nonce), digest, text, block: Number.parseInt(l.blockNumber, 16), tx: l.transactionHash };
      });
    },
    async keyChanges(id, signal) {
      const list = await agentLogs(EVENTS.KeyRotated, [topicUint(id)], signal);
      return list.map((l) => {
        const [nonce, digest, previous, next] = decode(["uint256", "bytes32", "bytes32", "bytes32"], l.data);
        return { nonce: Number(nonce), digest, previous, next, block: Number.parseInt(l.blockNumber, 16), tx: l.transactionHash };
      });
    },
    async feeToChanges(id, signal) {
      const list = await agentLogs(EVENTS.FeeToChanged, [topicUint(id)], signal);
      return list.map((l) => {
        const [nonce, digest, previous, next] = decode(["uint256", "bytes32", "address", "address"], l.data);
        return { nonce: Number(nonce), digest, previous, next, block: Number.parseInt(l.blockNumber, 16), tx: l.transactionHash };
      });
    },
    // Picture changes; nonce is null for the picture set at launch.
    async imageChanges(id, signal) {
      const list = await agentLogs(EVENTS.ImageUpdated, [topicUint(id)], signal);
      return list.map((l) => {
        const [nonce, digest, image, imageHash] = decode(["uint256", "bytes32", "address", "bytes32"], l.data);
        return { nonce: nonce === 2n ** 256n - 1n ? null : Number(nonce), digest, image, imageHash, block: Number.parseInt(l.blockNumber, 16), tx: l.transactionHash };
      });
    },
    // Tax payouts; to is the zero address when the tax went to the agent's treasury under `identity`.
    async feePayouts(id, signal) {
      const list = await agentLogs(EVENTS.FeesCollected, [topicUint(id)], signal);
      return list.map((l) => {
        const [identity, amount] = decode(["bytes32", "uint256"], l.data);
        return { to: "0x" + l.topics[2].slice(26), identity, amount, block: Number.parseInt(l.blockNumber, 16), tx: l.transactionHash };
      });
    },
    launchData: ({ name, symbol, profile, image = new Uint8Array(), taxBps = 0, feeTo = ETH, publicKey, signature, minTokens = 0n }) =>
      calldata(
        "launch(string,string,string,bytes,uint16,address,bytes,bytes,uint256)",
        ["string", "string", "string", "bytes", "uint16", "address", "bytes", "bytes", "uint256"],
        [name, symbol, profile, image, taxBps, feeTo, publicKey, signature, minTokens],
      ),
    collectData: (id) => calldata("collectFees(uint256)", ["uint256"], [id]),
    buyData: (id, minTokens, deadline) => calldata("buy(uint256,uint256,uint64)", ["uint256", "uint256", "uint64"], [id, minTokens, deadline]),
    sellData: (id, tokensIn, minEth, deadline) =>
      calldata("sell(uint256,uint256,uint256,uint64)", ["uint256", "uint256", "uint256", "uint64"], [id, tokensIn, minEth, deadline]),
    actData: ({ id, kind, data, expiresAt, publicKey, signature }) =>
      calldata(
        "act(uint256,uint8,bytes,uint64,bytes,bytes)",
        ["uint256", "uint8", "bytes", "uint64", "bytes", "bytes"],
        [id, kind, typeof data === "string" ? utf8(data) : data, expiresAt, publicKey, signature],
      ),
    // Version 3: the agent's Uniswap v4 pool key (ETH, the token, no LP fee, tick spacing 60, the
    // launchpad as hook), its pool id, and the pool's price with the launch position's ETH and tokens.
    poolKey,
    // keccak256 of the key's five words (PoolIdLibrary.toId); the tick spacing is positive, so it encodes
    // as an unsigned word.
    poolId(token) {
      if (!v3) return null;
      const k = poolKey(token);
      return "0x" + toHex(keccak(encode(["address", "address", "uint24", "uint24", "address"], [k.currency0, k.currency1, k.fee, k.tickSpacing, k.hooks])));
    },
    async pool(id, signal) {
      const [sqrtPriceX96, ethReserve, tokenReserve] = await read(A(), "poolOf(uint256)", ["uint256"], [id], ["uint160", "uint256", "uint256"], signal);
      return { sqrtPriceX96, ethReserve, tokenReserve };
    },
    async poolOpened(id, signal) {
      const [l] = await agentLogs(EVENTS.PoolOpened, [topicUint(id)], signal);
      return l ? { poolId: l.topics[2], block: Number.parseInt(l.blockNumber, 16), tx: l.transactionHash } : null;
    },
  };
}
export const agents = agentApi(3);
export const agentsV2 = agentApi(2);


/* ---------- Key files ----------
   An ML-DSA-44 seed, encrypted with a passphrase (PBKDF2-SHA-256, 600,000 rounds, then AES-256-GCM,
   WebCrypto). The public key and identity are stored in the clear and bound to the ciphertext as associated
   data, so a changed file does not decrypt. Two kinds share the format and differ in their type and label:
   an agent's key (veriq-agent-key) and a recovery vault key (veriq-recovery-key), so neither file can be
   taken for the other. */
async function agentFileKey(passphrase, salt) {
  const raw = utf8(passphrase);
  try {
    const base = await crypto.subtle.importKey("raw", raw, "PBKDF2", false, ["deriveKey"]);
    return await crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 6e5 }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  } finally {
    raw.fill(0);
  }
}
function keyFile(type, label, noun) {
  const fileData = (m) => utf8(JSON.stringify([label, m.identity, m.publicKey, m.createdAt]));
  const api = {
    MIN_PASSPHRASE: 12,
    TYPE: type,
    // A new key from 32 random bytes; returns { seed, publicKey, secretKey, identity }.
    create(seed = randomSeed()) {
      const { publicKey, secretKey } = ml_dsa44.keygen(seed);
      return { seed, publicKey, secretKey, identity: "0x" + toHex(commitment(publicKey)) };
    },
    async encrypt(seed, passphrase, note = {}) {
      if (String(passphrase).length < 12) throw new Error("Use a passphrase of at least 12 characters.");
      const { publicKey } = ml_dsa44.keygen(seed);
      const meta = { identity: "0x" + toHex(commitment(publicKey)), publicKey: toHex(publicKey), createdAt: new Date().toISOString() };
      const salt = crypto.getRandomValues(new Uint8Array(16));
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const key = await agentFileKey(passphrase, salt);
      const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: fileData(meta) }, key, seed));
      const extra = {};
      if (note.name) extra.name = String(note.name).slice(0, 32);
      if (note.symbol) extra.symbol = String(note.symbol).slice(0, 10);
      return { type, version: 1, scheme: SCHEME, ...meta, ...extra, salt: toHex(salt), iv: toHex(iv), ciphertext: toHex(ct) };
    },
    parse(text) {
      if (String(text).length > 1e4) throw new Error(`This file is too large to be ${noun}.`);
      let d;
      try {
        d = JSON.parse(text);
      } catch {
        throw new Error("This file is not valid JSON.");
      }
      const hex = (v, n) => typeof v === "string" && v.length === 2 * n && /^[a-f0-9]+$/.test(v);
      if (
        d?.type !== type ||
        d.version !== 1 ||
        d.scheme !== SCHEME ||
        !/^0x[a-f0-9]{64}$/.test(d.identity) ||
        !hex(d.publicKey, PUBLIC_KEY_BYTES) ||
        typeof d.createdAt !== "string" ||
        !hex(d.salt, 16) ||
        !hex(d.iv, 12) ||
        !hex(d.ciphertext, 48) ||
        "0x" + toHex(commitment(fromHex(d.publicKey))) !== d.identity
      )
        throw new Error(`This file is not a Veriq ${noun.replace(/^an? /, "")} file.`);
      return d;
    },
    // Returns { seed, publicKey, secretKey, identity }; the caller wipes seed and secretKey after use.
    async decrypt(file, passphrase) {
      let seed;
      try {
        const key = await agentFileKey(passphrase, fromHex(file.salt));
        seed = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromHex(file.iv), additionalData: fileData(file) }, key, fromHex(file.ciphertext)));
      } catch {
        throw new Error("The passphrase is incorrect or the file has been changed.");
      }
      const k = api.create(seed);
      if (k.identity !== file.identity) throw new Error("The key in this file does not match its identity.");
      return k;
    },
  };
  return api;
}
export const agentKey = keyFile("veriq-agent-key", "Veriq Agent Key v1", "an agent key");
export const recoveryKey = keyFile("veriq-recovery-key", "Veriq Recovery Key v1", "a recovery key");

/* ---------- Paper keys ----------
   A recovery vault key written on paper: its 32-byte seed in Crockford base32 (52 characters, no I, L, O or U),
   then 4 check characters (the first 20 bits of SHA-256 over a label and the seed), in 14 groups of 4. It is
   not encrypted: it is one of three keys, and alone it moves nothing. Reading accepts lower case, spaces and
   dashes, and O for 0 and I or L for 1; a mistyped character fails the check. */
const B32 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const paperCheck = (seed) => {
  const h = sha256(concat(utf8("veriq:paper-key:v1:"), seed));
  return (h[0] << 12) | (h[1] << 4) | (h[2] >> 4);
};
export const paperKey = {
  GROUPS: 14,
  encode(seed) {
    if (!(seed instanceof Uint8Array) || seed.length !== 32) throw new Error("A paper key holds 32 bytes.");
    let n = 0n;
    for (const b of seed) n = (n << 8n) | BigInt(b);
    n <<= 4n; // 256 bits → 52 characters of 5 bits
    let out = "";
    for (let i = 51; i >= 0; i--) out += B32[Number((n >> BigInt(5 * i)) & 31n)];
    const c = paperCheck(seed);
    for (let i = 3; i >= 0; i--) out += B32[(c >> (5 * i)) & 31];
    return out.match(/.{4}/g).join("-");
  },
  // Returns the 32-byte seed; the caller wipes it after use.
  decode(text) {
    const s = String(text).toUpperCase().replace(/[\s-]+/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
    if (s.length !== 56) throw new Error(`A paper key has ${56} characters (14 groups of 4); this has ${s.length}.`);
    let n = 0n;
    for (let i = 0; i < 52; i++) {
      const v = B32.indexOf(s[i]);
      if (v < 0) throw new Error(`"${s[i]}" is not a paper key character.`);
      n = (n << 5n) | BigInt(v);
    }
    if (n & 15n) throw new Error("This paper key has a mistake: check every group.");
    n >>= 4n;
    const seed = new Uint8Array(32);
    for (let i = 31; i >= 0; i--, n >>= 8n) seed[i] = Number(n & 0xffn);
    let c = 0;
    for (let i = 52; i < 56; i++) {
      const v = B32.indexOf(s[i]);
      if (v < 0) throw new Error(`"${s[i]}" is not a paper key character.`);
      c = (c << 5) | v;
    }
    if (c !== paperCheck(seed)) {
      seed.fill(0);
      throw new Error("This paper key has a mistake: check every group.");
    }
    return seed;
  },
};

/* ---------- Identity backups ----------
   The encrypted identity backup the Identity page writes and the Wallet, Vault, Verify and backup pages read: the
   32-byte ML-DSA-44 seed, encrypted with a passphrase (PBKDF2-SHA-256, 600,000 rounds, then AES-256-GCM). The
   identity record is stored in the clear and bound to the ciphertext as associated data. Only the signer frame
   (signer.js) encrypts and decrypts it. */
const BACKUP_AAD = "Veriq Identity Vault v1";
const backupData = (id) => utf8(JSON.stringify([BACKUP_AAD, id.wallet, id.address, id.publicKey, id.createdAt]));
export const identityBackup = {
  MIN_PASSPHRASE: 12,
  // A backup object (or its JSON text), checked field by field; returns a clean copy or throws.
  parse(input) {
    let data = input;
    if (typeof input === "string") {
      if (input.length > 1e4) throw new Error("This backup is larger than any backup the site writes.");
      try {
        data = JSON.parse(input);
      } catch {
        throw new Error("This file is not valid backup JSON.");
      }
    }
    const id = data?.identity;
    const hex = (v, n) => typeof v === "string" && v.length === 2 * n && /^[a-f0-9]+$/.test(v);
    if (
      data?.version !== 1 ||
      !id ||
      typeof id.address !== "string" ||
      !IDENTITY_RE.test(id.address) ||
      !hex(id.publicKey, PUBLIC_KEY_BYTES) ||
      identityAddress(fromHex(id.publicKey)) !== id.address ||
      typeof id.wallet !== "string" ||
      !/^0x[0-9a-f]{40}$/.test(id.wallet) ||
      typeof id.createdAt !== "string" ||
      !Number.isFinite(Date.parse(id.createdAt)) ||
      new Date(id.createdAt).toISOString() !== id.createdAt ||
      !hex(data.salt, 16) ||
      !hex(data.iv, 12) ||
      !hex(data.ciphertext, 48)
    )
      throw new Error("This file is not a supported Veriq encrypted backup.");
    return {
      version: 1,
      identity: { address: id.address, publicKey: id.publicKey, wallet: id.wallet, createdAt: id.createdAt },
      salt: data.salt,
      iv: data.iv,
      ciphertext: data.ciphertext,
    };
  },
  async encrypt(identity, seed, passphrase) {
    if (String(passphrase).length < 12) throw new Error("Use a passphrase of at least 12 characters.");
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await agentFileKey(passphrase, salt);
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: backupData(identity) }, key, seed));
    return { version: 1, identity, salt: toHex(salt), iv: toHex(iv), ciphertext: toHex(ct) };
  },
  // Returns the 32-byte seed; the caller wipes it after use.
  async decrypt(backup, passphrase) {
    let seed;
    try {
      const key = await agentFileKey(passphrase, fromHex(backup.salt));
      seed = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromHex(backup.iv), additionalData: backupData(backup.identity) }, key, fromHex(backup.ciphertext)));
    } catch {
      throw new Error("The passphrase is incorrect or the backup has been changed.");
    }
    if (seed.length !== 32) throw new Error("The backup is damaged.");
    return seed;
  },
};

/* ---------- ERC-20 ---------- */
export const erc20 = {
  async meta(token, signal) {
    const get = (sig, type) => read(token, sig, [], [], [type], signal).then((r) => r[0]).catch(() => null);
    const str = async (sig) => {
      const raw = await rpc("eth_call", [{ to: token, data: calldata(sig) }, "latest"], signal).catch(() => null);
      if (!raw || raw === "0x") return null;
      try {
        const b = fromHex(raw);
        if (b.length === 32) return new TextDecoder().decode(b).replace(/\0+$/, "") || null; // bytes32-style names
        return new TextDecoder().decode(decode(["bytes"], b)[0]);
      } catch {
        return null;
      }
    };
    const [name, symbol, decimals] = await Promise.all([str("name()"), str("symbol()"), get("decimals()", "uint8")]);
    return { name, symbol, decimals: decimals == null ? null : Number(decimals) };
  },
  async balanceOf(token, owner, signal) {
    const [v] = await read(token, "balanceOf(address)", ["address"], [owner], ["uint256"], signal);
    return v;
  },
  async allowance(token, owner, spender, signal) {
    const [v] = await read(token, "allowance(address,address)", ["address", "address"], [owner, spender], ["uint256"], signal);
    return v;
  },
  approveData: (spender, amount) => calldata("approve(address,uint256)", ["address", "uint256"], [spender, amount]),
};

// Accepts "1.25", thousands groups ("1,234.5") and, for phone keypads whose decimal key is a comma,
// "1,25" or "0,500". A single comma before exactly three digits ("1,000") could mean either, so it is refused.
export function normalizeDecimal(text) {
  let s = String(text ?? "").trim().replace(/[\s\u00a0_]/g, "");
  if (/^[1-9]\d{0,2},\d{3}$/.test(s)) throw new Error("Use a dot for decimals, such as 1.5, and no comma for thousands, such as 1000.");
  if (/^[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/.test(s)) s = s.replace(/,/g, "");
  else if (/^\d+,\d+$/.test(s)) s = s.replace(",", ".");
  return s;
}
// Parses a decimal string ("1.25") into base units, refusing more decimals than the asset has.
export function parseUnits(text, decimals = 18) {
  const s = normalizeDecimal(text);
  if (!/^\d+(\.\d+)?$/.test(s)) throw new Error("Enter an amount such as 0.5.");
  const [whole, frac = ""] = s.split(".");
  if (frac.length > decimals) throw new Error(`Use at most ${decimals} decimal places.`);
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt((frac + "0".repeat(decimals)).slice(0, decimals) || "0");
}
export function formatUnits(value, decimals = 18, digits = 6) {
  const v = BigInt(value);
  const base = 10n ** BigInt(decimals);
  const frac = (v % base).toString().padStart(decimals, "0").slice(0, digits).replace(/0+$/, "");
  if (v > 0n && v < base && !frac && digits > 0) return `< 0.${"0".repeat(digits - 1)}1`; // dust, not zero
  return `${(v / base).toLocaleString("en-US")}${frac ? "." + frac : ""}`;
}

/* ---------- The signer frame (page side) ----------
   Pages never hold an unlocked key. They open dist/signer.html in a sandboxed frame (opaque origin, no network)
   and ask it, by postMessage, to unlock a backup, make a key or sign a request; see src/lib/signer.js. The frame
   shows itself in a dialog over the page whenever it needs the person: to type a passphrase or to click Sign.
     await signer.open({ format: "identity", file: backup, keep: true })   → { identity, address, publicKey, wallet }
     await signer.sign({ kind: "transfer", fields, hint })                 → { signature, digest }
   Every call takes { signal } and rejects with err.code "cancelled" when the person cancels in the frame. */
export const signer = (() => {
  let frame = null;
  let shell = null;
  let ready = null;
  let seq = 0;
  let state = { unlocked: false, identity: null, address: null };
  const waiting = new Map();
  const listeners = new Set();
  // The frame's origin is opaque (sandbox without allow-same-origin), so messages to it can only be addressed with
  // "*". Nothing secret goes that way: encrypted files, public fields and requests. The frame checks our origin.
  const target = () => "*";
  const SRC = () => {
    const root = typeof window.SITE?.root === "string" ? window.SITE.root : "/";
    const dark = document.documentElement.dataset.theme === "dark";
    return `${root}signer.html#theme=${dark ? "dark" : "light"}`;
  };
  const STYLE = `
.vq-signer{position:fixed;inset:0;z-index:2147483000;display:grid;place-items:center;padding:max(12px,env(safe-area-inset-top)) 12px max(12px,env(safe-area-inset-bottom));background:#0000007a}
.vq-signer[hidden]{display:none}
.vq-signer__panel{width:min(460px,100%);max-height:100%;overflow:auto;background:var(--surface,#fff);border:1px solid var(--ink,#111);border-radius:4px;box-shadow:0 18px 50px #00000040}
.vq-signer iframe{display:block;width:100%;height:340px;border:0;background:var(--surface,#fff);color-scheme:normal}
.vq-signer-dock{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}`;
  function mount() {
    if (frame) return ready;
    const style = document.createElement("style");
    style.textContent = STYLE;
    document.head.append(style);
    shell = document.createElement("div");
    shell.className = "vq-signer";
    shell.hidden = true;
    shell.setAttribute("role", "dialog");
    shell.setAttribute("aria-modal", "true");
    shell.setAttribute("aria-label", "Veriq signer");
    const panel = document.createElement("div");
    panel.className = "vq-signer__panel";
    frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-scripts");
    frame.setAttribute("referrerpolicy", "no-referrer");
    frame.setAttribute("allow", "focus-without-user-activation");
    frame.setAttribute("title", "Veriq signer: passphrases and signatures, kept apart from this page");
    frame.setAttribute("src", SRC());
    panel.append(frame);
    shell.append(panel);
    document.body.append(shell);
    shell.addEventListener("keydown", (e) => {
      if (e.key === "Escape") for (const id of waiting.keys()) cancel(id);
    });
    addEventListener("message", onMessage);
    addEventListener(window.Site?.THEME_EVENT || "site:themechange", () => send("theme", { theme: document.documentElement.dataset.theme }).catch(() => {}));
    ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Object.assign(new Error("The signer did not open. Reload the page and try again."), { code: "frame" })), 15000);
      frame.addEventListener("load", () => {
        const id = ++seq;
        waiting.set(id, {
          resolve: () => (clearTimeout(timer), resolve()),
          reject: (e) => (clearTimeout(timer), reject(e)),
          view: false,
        });
        frame.contentWindow.postMessage({ v: 1, id, op: "hello" }, "*");
      });
    });
    ready.catch(() => {
      ready = null;
      frame?.remove();
      shell?.remove();
      frame = shell = null;
    });
    return ready;
  }
  function onMessage(e) {
    if (!frame || e.source !== frame.contentWindow) return;
    const m = e.data;
    if (!m || m.v !== 1) return;
    if (m.ev === "size") frame.style.height = Math.min(Math.max(Number(m.h) || 0, 120), 2000) + "px";
    else if (m.ev === "show") {
      shell.hidden = false;
      frame.focus();
      frame.contentWindow.postMessage({ v: 1, op: "focus" }, target()); // now that it can, the frame focuses its first field
    } else if (m.ev === "locked") {
      state = { unlocked: false, identity: null, address: null };
      listeners.forEach((fn) => fn(m.reason || "locked"));
    } else if (m.id && waiting.has(m.id)) {
      const w = waiting.get(m.id);
      waiting.delete(m.id);
      if (![...waiting.values()].some((x) => x.view)) shell.hidden = true;
      if (m.ok) w.resolve(m.result);
      else w.reject(Object.assign(new Error(m.error || "The signer refused."), { code: m.code || "error" }));
    }
  }
  function cancel(id) {
    frame?.contentWindow?.postMessage({ v: 1, op: "cancel", target: id }, target());
  }
  async function send(op, body = {}, { signal, view = false } = {}) {
    await mount();
    signal?.throwIfAborted();
    const id = ++seq;
    return new Promise((resolve, reject) => {
      const abort = () => cancel(id);
      signal?.addEventListener("abort", abort, { once: true });
      waiting.set(id, {
        view,
        resolve: (r) => (signal?.removeEventListener("abort", abort), resolve(r)),
        reject: (e) => (signal?.removeEventListener("abort", abort), reject(signal?.aborted ? signal.reason : e)),
      });
      frame.contentWindow.postMessage({ v: 1, id, op, ...body }, target());
    });
  }
  const remember = (r) => {
    if (r?.address) state = { unlocked: true, identity: r.identity, address: r.address };
    return r;
  };
  return {
    // Opens a backup ({ format: "identity" }), an agent or recovery key file ({ format: "agent" | "recovery" }) or a
    // paper key typed in the frame ({ format: "paper", identity: the key it must be }). keep: true unlocks it for
    // later sign() calls; keep: false with sign: request signs once; keep: false with probe: true tests the key.
    open: (opts, o = {}) =>
      send("open", { format: opts.format, file: opts.file, identity: opts.identity, keep: !!opts.keep, sign: opts.sign, probe: !!opts.probe, wallet: opts.wallet }, { ...o, view: true }).then((r) =>
        opts.keep ? remember(r) : r,
      ),
    // Makes a new key: identity ({ wallet }) and agent ({ note: { name, symbol } }) keys stay unlocked; a recovery
    // key file stays unlocked only with keep: true; a paper key is shown in the frame and never kept.
    create: (opts, o = {}) =>
      send("create", { format: opts.format, wallet: opts.wallet, note: opts.note, keep: !!opts.keep }, { ...o, view: true }).then((r) =>
        opts.format === "paper" || (opts.format === "recovery" && !opts.keep) ? r : remember(r),
      ),
    sign: (request, o = {}) => send("sign", { request }, { ...o, view: true }),
    // The unlocked identity's ML-KEM-768 inbox key ({ identity, kemKey: hex }); the decryption key stays in the frame.
    inboxKey: (o = {}) => send("inboxKey", {}, o),
    // Decrypts messages sent to the unlocked identity: each { chainId, inbox, version, from, kemCiphertext, payload }
    // comes back as { text, publicKey, signature } (hex, or null when the sender did not sign) or { error }.
    // At most 200 messages a call: the frame reads no more, so a longer list is refused here rather than cut.
    decrypt: (messages, o = {}) =>
      Array.isArray(messages) && messages.length > 200 ? Promise.reject(new Error("Decrypt at most 200 messages at a time.")) : send("decrypt", { messages }, o),
    lock: () => {
      state = { unlocked: false, identity: null, address: null };
      return frame ? send("lock").catch(() => {}) : Promise.resolve();
    },
    status: () => send("status"),
    get unlocked() {
      return state.unlocked;
    },
    get address() {
      return state.address;
    },
    get identity() {
      return state.identity;
    },
    // fn(reason) runs when the frame locks the key by itself (15 minutes without use).
    onLock(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    preload: () => mount().catch(() => {}),
  };
})();
