// VeriqInbox (post-quantum encrypted messages) tests on a local anvil chain (chain.mjs starts it; anvil must be installed).
//   node contracts/test/inbox.test.mjs          → mock verifier (fast, logic only)
//   node contracts/test/inbox.test.mjs --real   → MLDSA44Verifier with real ML-DSA-44 signatures
// The contract comes from contracts/out (VeriqInbox.json, written by contracts/compile.mjs). The browser bundle's
// digests, key derivation, encryption and call data (src/lib/core.js) are what the tests use, so a message is
// encrypted, sent, read back from the chain's logs and decrypted exactly as the site does it, with real
// ML-KEM-768 and AES-256-GCM in both modes.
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

const coreFile = path.join(here, ".core.inbox.test.mjs");
await build({ entryPoints: [path.join(here, "../../src/lib/core.js")], bundle: true, format: "esm", platform: "neutral", outfile: coreFile, logLevel: "error" });
const V = await import(coreFile + "?" + Date.now());
fs.rmSync(coreFile);

function compileMock() {
  const input = {
    language: "Solidity",
    sources: { "Mock.sol": { content: fs.readFileSync(path.join(here, "MockVerifier.sol.txt"), "utf8") } },
    settings: { ...SETTINGS, outputSelection: { "*": { "*": ["evm.bytecode.object"] } } },
  };
  const out = JSON.parse(solc.compile(JSON.stringify(input)));
  const errs = (out.errors || []).filter((e) => e.severity === "error");
  if (errs.length) throw new Error(errs.map((e) => e.formattedMessage).join("\n"));
  return "0x" + out.contracts["Mock.sol"].MockVerifier.evm.bytecode.object;
}

const c = await startChain();
const [alice, bob, carol, relayer] = c.accounts;
const deployCode = async (code, from = alice) => {
  const r = await c.send({ from, data: code });
  if (r.status !== "0x1") throw new Error("deploy failed");
  return r.contractAddress;
};
const word = (a) => String(a).replace(/^0x/, "").toLowerCase().padStart(64, "0");
const verifier = REAL ? await c.deploy("MLDSA44Verifier") : await deployCode(compileMock());
const ib = await deployCode(artifact("VeriqInbox").bytecode + word(verifier));
const other = await deployCode(artifact("VeriqInbox").bytecode + word(verifier)); // a second inbox, for cross-contract checks
globalThis.window = { Site: { rpc: (method, params) => c.rpc(method, params) } };
V.deployments.contracts.inbox = { address: ib };
const chainId = 4663;
const DAY = 86400;

function identity(seedByte) {
  const seed = new Uint8Array(32).fill(seedByte);
  const { publicKey, secretKey } = ml_dsa44.keygen(seed);
  // What the contract checks: real ML-DSA-44 with --real, else the mock's rule. The signature a sender puts
  // inside a message is checked by the browser, so it is always real.
  const sign = (digest) => {
    if (REAL) return ml_dsa44.sign(digest, secretKey);
    const sig = new Uint8Array(2420);
    sig.set(V.keccak(V.concat(publicKey, digest)));
    return sig;
  };
  return { publicKey, secretKey, sign, realSign: (digest) => ml_dsa44.sign(digest, secretKey), id: "0x" + V.toHex(V.commitment(publicKey)), kem: V.inbox.deriveKeys(secretKey) };
}
// Alice and Bob talk; Mallory tries things; X never publishes a key.
const [A, B, M, X] = [1, 2, 3, 4].map(identity);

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
const hex = (b) => "0x" + V.toHex(b);
const same = (a, b) => V.toHex(a) === V.toHex(b);

async function publishCall(S, { kemKey = S.kem.publicKey, expiresAt, version, at = ib, signWith = S, publicKey = S.publicKey } = {}) {
  const v = version ?? (await callDecode(at, "versionOf(bytes32)", ["bytes32"], [S.id], ["uint256"]))[0] + 1n;
  const exp = expiresAt ?? (await now()) + 3600;
  const digest = V.digests.inboxKey({ chainId, inbox: at, identity: S.id, kemKey, version: v, expiresAt: exp });
  return V.inbox.publishKeyData(kemKey, exp, publicKey, signWith.sign(digest));
}
// Encrypts like the site: { data, kemCiphertext, payload } for a send() from `from` to identity `to`.
async function message({ from, to, text, version, kemKey, sender = null, at = ib }) {
  const signature = sender ? sender.realSign(V.digests.inboxMessage({ chainId, inbox: at, identity: sender.id, to, text })) : null;
  const plaintext = V.inbox.pack({ text, publicKey: sender?.publicKey || null, signature });
  const { kemCiphertext, payload } = await V.inbox.encrypt({ chainId, inbox: at, to, version, from, kemKey, plaintext });
  return { data: V.inbox.sendData(to, version, kemCiphertext, payload), kemCiphertext, payload };
}
async function read(S, m, { as = S.kem.secretKey, at = ib } = {}) {
  const plain = await V.inbox.decrypt({ chainId, inbox: at, to: m.to, version: m.version, from: m.from, kemCiphertext: m.kemCiphertext, payload: m.payload, kemSecretKey: as });
  return V.inbox.unpack(plain);
}
const fails = async (label, promise) => {
  try {
    await promise;
    ok(false, label);
  } catch {
    ok(true, label);
  }
};

/* ----- constants and digests match core.js ----- */
{
  const [kt] = await callDecode(ib, "KEY_TYPEHASH()", [], [], ["bytes32"]);
  ok(kt === hex(V.keccak(V.digests.types.inboxKey)), "KEY_TYPEHASH matches core.js");
  const [mt] = await callDecode(ib, "MESSAGE_TYPEHASH()", [], [], ["bytes32"]);
  ok(mt === hex(V.keccak(V.digests.types.inboxMessage)), "MESSAGE_TYPEHASH matches core.js");
  const [kk, kc, mp, mw] = await Promise.all(
    ["KEM_KEY_BYTES()", "KEM_CIPHERTEXT_BYTES()", "MAX_PAYLOAD()", "MAX_WINDOW()"].map((s) => callDecode(ib, s, [], [], ["uint256"]).then((r) => Number(r[0]))),
  );
  ok(kk === V.inbox.KEM_KEY_BYTES && kk === 1184, "KEM_KEY_BYTES = 1,184 (ML-KEM-768)");
  ok(kc === V.inbox.KEM_CIPHERTEXT_BYTES && kc === 1088, "KEM_CIPHERTEXT_BYTES = 1,088 (ML-KEM-768)");
  ok(mp === V.inbox.MAX_PAYLOAD && mw === V.inbox.MAX_WINDOW, "MAX_PAYLOAD and MAX_WINDOW match core.js");
  const [vf] = await callDecode(ib, "verifier()", [], [], ["address"]);
  ok(vf.toLowerCase() === verifier.toLowerCase(), "verifier() is the verifier it was deployed with");
  const MAX = (1n << 256n) - 1n;
  const [d1] = await callDecode(ib, "keyDigest(bytes32,bytes32,uint256,uint64)", ["bytes32", "bytes32", "uint256", "uint64"], [A.id, hex(V.keccak(A.kem.publicKey)), MAX, (1n << 64n) - 1n], ["bytes32"]);
  ok(d1 === hex(V.digests.inboxKey({ chainId, inbox: ib, identity: A.id, kemKey: A.kem.publicKey, version: MAX, expiresAt: (1n << 64n) - 1n })), "keyDigest matches digests.inboxKey");
  const [d0] = await callDecode(ib, "keyDigest(bytes32,bytes32,uint256,uint64)", ["bytes32", "bytes32", "uint256", "uint64"], [A.id, hex(V.keccak(new Uint8Array())), 2, 5], ["bytes32"]);
  ok(d0 === hex(V.digests.inboxKey({ chainId, inbox: ib, identity: A.id, kemKey: "0x", version: 2, expiresAt: 5 })), "keyDigest of an empty key (take down) matches");
  const text = "Hello Bob, ünïcode ✓";
  const [d2] = await callDecode(ib, "messageDigest(bytes32,bytes32,bytes32)", ["bytes32", "bytes32", "bytes32"], [A.id, B.id, hex(V.keccak(V.utf8(text)))], ["bytes32"]);
  ok(d2 === hex(V.digests.inboxMessage({ chainId, inbox: ib, identity: A.id, to: B.id, text })), "messageDigest matches digests.inboxMessage");
}

/* ----- key derivation ----- */
{
  ok(A.kem.publicKey.length === 1184 && A.kem.secretKey.length === 2400, "an inbox key is an ML-KEM-768 key pair");
  const again = V.inbox.deriveKeys(ml_dsa44.keygen(new Uint8Array(32).fill(1)).secretKey);
  ok(same(again.publicKey, A.kem.publicKey), "the inbox key is derived again from the same identity (a restored backup reads old messages)");
  ok(!same(A.kem.publicKey, B.kem.publicKey), "different identities have different inbox keys");
}

/* ----- publishing a key ----- */
{
  ok((await V.inbox.kemKeyOf(B.id)).kemKey === null, "no inbox key before publishing");
  await reverts("send to an identity without a key", alice, ib, V.inbox.sendData(B.id, 0, new Uint8Array(1088), new Uint8Array(100)), "NoKey");
  const exp = (await now()) + 3600;
  await reverts("a key of the wrong length", relayer, ib, await publishCall(B, { kemKey: new Uint8Array(1183), expiresAt: exp }), "BadKey");
  await reverts("a key one byte too long", relayer, ib, await publishCall(B, { kemKey: new Uint8Array(1185), expiresAt: exp }), "BadKey");
  await reverts("an expired publication", relayer, ib, await publishCall(B, { expiresAt: (await now()) - 1 }), "Expired");
  await reverts("an expiry more than a day ahead", relayer, ib, await publishCall(B, { expiresAt: (await now()) + DAY + 60 }), "BadWindow");
  await reverts("signed by another key", relayer, ib, await publishCall(B, { expiresAt: exp, signWith: M }), "InvalidSignature");
  // Mallory's public key with Bob's... signature: the identity comes from the public key, so it is Mallory's
  // identity and Bob's signature does not verify for it.
  await reverts("another identity's public key", relayer, ib, await publishCall(B, { expiresAt: exp, publicKey: M.publicKey }), "InvalidSignature");
  await reverts("signed for another inbox contract", relayer, ib, await publishCall(B, { expiresAt: exp, at: other, version: 1n }).then((d) => d), "InvalidSignature");
  await reverts("signed for a later version", relayer, ib, await publishCall(B, { expiresAt: exp, version: 2n }), "InvalidSignature");
  await reverts("a public key of the wrong length", relayer, ib, await publishCall(B, { expiresAt: exp, publicKey: B.publicKey.subarray(1) }), "InvalidSignature");
  // Anyone can submit it: the relayer pays, the identity is Bob's.
  const data = await publishCall(B, { expiresAt: exp });
  const r = await succeeds("publish Bob's inbox key (sent by a relayer)", relayer, ib, data);
  const got = await V.inbox.kemKeyOf(B.id);
  ok(got.kemKey && same(got.kemKey, B.kem.publicKey) && got.version === 1n, "kemKeyOf(Bob) is his key, version 1");
  const log = r.logs.find((l) => l.topics[0] === V.topic(V.EVENTS.InboxKeyPublished));
  const [hash, key, digest] = V.decode(["bytes32", "bytes", "bytes32"], log.data);
  ok(log.topics[1] === B.id && BigInt(log.topics[2]) === 1n && hash === hex(V.keccak(B.kem.publicKey)) && same(key, B.kem.publicKey), "KeyPublished carries the identity, version, hash and key");
  ok(digest === hex(V.digests.inboxKey({ chainId, inbox: ib, identity: B.id, kemKey: B.kem.publicKey, version: 1n, expiresAt: exp })), "KeyPublished carries the signed digest");
  await reverts("the same publication again (replay)", relayer, ib, data, "InvalidSignature");
  await succeeds("publish Alice's inbox key", alice, ib, await publishCall(A));
}

/* ----- sending and reading ----- */
let first;
{
  const { kemKey, version } = await V.inbox.kemKeyOf(B.id);
  const text = "Hi Bob. This is Alice, signed with my ML-DSA-44 key.";
  const m = await message({ from: alice, to: B.id, text, version, kemKey, sender: A });
  const r = await succeeds("Alice sends Bob a signed message", alice, ib, m.data);
  ok((await V.inbox.messageCount()) === 1, "messageCount = 1");
  const list = await V.inbox.messages({ to: B.id });
  ok(list.length === 1, "Bob's inbox has one message");
  first = list[0];
  ok(first.id === 0 && first.from.toLowerCase() === alice.toLowerCase() && first.to === B.id && first.version === 1n && first.txHash === r.transactionHash, "the message log names id 0, the sender wallet, Bob and version 1");
  ok(same(first.kemCiphertext, m.kemCiphertext) && same(first.payload, m.payload), "the chain carries exactly the ciphertext that was sent");
  ok(!new TextDecoder().decode(first.payload).includes("Alice") && !V.toHex(first.payload).includes(V.toHex(V.utf8("Hi Bob"))), "the text is not readable in the payload");
  const got = await read(B, first);
  ok(got.text === text, "Bob decrypts the text");
  ok(V.inbox.verifySender({ chainId, inbox: ib, to: B.id, text: got.text, publicKey: got.publicKey, signature: got.signature }) === A.id, "the signature inside names Alice's identity");
  ok(V.inbox.verifySender({ chainId, inbox: ib, to: M.id, text: got.text, publicKey: got.publicKey, signature: got.signature }) === null, "the same signature does not hold for another recipient");
  ok(V.inbox.verifySender({ chainId, inbox: ib, to: B.id, text: got.text + "!", publicKey: got.publicKey, signature: got.signature }) === null, "nor for another text");
  await fails("Mallory's inbox key cannot decrypt it", read(B, first, { as: M.kem.secretKey }));
  await fails("Alice's own inbox key cannot decrypt it", read(B, first, { as: A.kem.secretKey }));
  await fails("a context for another recipient does not decrypt", read(B, { ...first, to: M.id }));
  await fails("a context for another version does not decrypt", read(B, { ...first, version: 2n }));
  await fails("a context for another inbox does not decrypt", read(B, first, { at: other }));
  const flipped = first.payload.slice();
  flipped[40] ^= 1;
  await fails("a changed payload does not decrypt", read(B, { ...first, payload: flipped }));
  const ct = first.kemCiphertext.slice();
  ct[5] ^= 1;
  await fails("a changed KEM ciphertext does not decrypt", read(B, { ...first, kemCiphertext: ct }));
  // Mallory copies Alice's ciphertext into a message of her own: it names Mallory's wallet as sender, so the
  // context differs and Bob's browser cannot read it as Alice's.
  await succeeds("Mallory sends a copy of Alice's ciphertext", carol, ib, V.inbox.sendData(B.id, 1n, first.kemCiphertext, first.payload));
  const copy = (await V.inbox.messages({ to: B.id }))[0];
  ok(copy.id === 1 && copy.from.toLowerCase() === carol.toLowerCase(), "the copy is message 1, from Mallory's wallet");
  await fails("the copy does not decrypt", read(B, copy));
  // An unsigned message: only the wallet is known.
  const plain = await message({ from: bob, to: A.id, text: "Unsigned reply.", version: 1n, kemKey: A.kem.publicKey });
  await succeeds("Bob sends Alice an unsigned message", bob, ib, plain.data);
  const back = (await V.inbox.messages({ to: A.id }))[0];
  const g2 = await read(A, back);
  ok(g2.text === "Unsigned reply." && g2.publicKey === null && g2.signature === null, "an unsigned message decrypts with no sender key");
  const sent = await V.inbox.messages({ from: alice });
  ok(sent.length === 1 && sent[0].id === 0, "messages({ from }) lists what a wallet sent");
}

/* ----- send checks ----- */
{
  await reverts("send for a wrong version", alice, ib, V.inbox.sendData(B.id, 2n, new Uint8Array(1088), new Uint8Array(100)), "StaleVersion");
  await reverts("send for version 0", alice, ib, V.inbox.sendData(B.id, 0n, new Uint8Array(1088), new Uint8Array(100)), "StaleVersion");
  await reverts("a KEM ciphertext one byte short", alice, ib, V.inbox.sendData(B.id, 1n, new Uint8Array(1087), new Uint8Array(100)), "BadCiphertext");
  await reverts("a payload shorter than IV and tag", alice, ib, V.inbox.sendData(B.id, 1n, new Uint8Array(1088), new Uint8Array(27)), "BadPayload");
  await reverts("a payload over 8,192 bytes", alice, ib, V.inbox.sendData(B.id, 1n, new Uint8Array(1088), new Uint8Array(8193)), "BadPayload");
  await succeeds("a payload of exactly 28 bytes", alice, ib, V.inbox.sendData(B.id, 1n, new Uint8Array(1088), new Uint8Array(28)));
  await succeeds("a payload of exactly 8,192 bytes", alice, ib, V.inbox.sendData(B.id, 1n, new Uint8Array(1088), new Uint8Array(8192)));
  await reverts("send with ETH attached", alice, ib, V.inbox.sendData(B.id, 1n, new Uint8Array(1088), new Uint8Array(100)), null, 1n);
  await reverts("plain ETH to the contract", alice, ib, "0x", null, 1n);
  // The longest message the site sends, signed, fits.
  const long = "x".repeat(V.inbox.MAX_TEXT);
  const m = await message({ from: alice, to: B.id, text: long, version: 1n, kemKey: B.kem.publicKey, sender: A });
  ok(m.payload.length <= 8192, `the longest signed message the site sends fits (${m.payload.length.toLocaleString("en-US")} bytes)`);
  await succeeds("send the longest signed message", alice, ib, m.data);
  const back = (await V.inbox.messages({ to: B.id }))[0];
  ok((await read(B, back)).text === long, "it decrypts in full");
  let threw = false;
  try {
    V.inbox.pack({ text: "x".repeat(V.inbox.MAX_TEXT + 1) });
  } catch {
    threw = true;
  }
  ok(threw, "pack refuses a text over MAX_TEXT");
  threw = false;
  try {
    V.inbox.pack({ text: "" });
  } catch {
    threw = true;
  }
  ok(threw, "pack refuses an empty text");
  const small = await message({ from: alice, to: B.id, text: "ok", version: 1n, kemKey: B.kem.publicKey });
  await succeeds("send a short unsigned message", alice, ib, small.data);

  // Padding: the chain sees a message's size only in steps of 256 bytes.
  ok(small.payload.length === 256, `a short message is padded to 256 bytes (${small.payload.length})`);
  const sizes = [];
  for (const n of [1, 100, 224, 225, 1000, 3999]) sizes.push((await message({ from: alice, to: B.id, text: "y".repeat(n), version: 1n, kemKey: B.kem.publicKey })).payload.length);
  ok(sizes.every((x) => x % 256 === 0), `every payload is a multiple of 256 bytes (${sizes.join(", ")})`);
  ok(sizes[0] === sizes[1] && sizes[1] === sizes[2], "texts of 1, 100 and 224 bytes give the same size");
  ok(sizes[3] === 512, "a text one byte past the first step takes the next one");
  const signedShort = await message({ from: alice, to: B.id, text: "hi", version: 1n, kemKey: B.kem.publicKey, sender: A });
  ok(signedShort.payload.length === 3840 && m.payload.length % 256 === 0, `a signed message is padded too (${signedShort.payload.length} and ${m.payload.length} bytes)`);
  const packed = V.inbox.pack({ text: "pad" });
  ok(packed.length === 256 - 28 && packed.subarray(7).every((b) => b === 0), "pack writes the length, the text and zeros");
  const un = V.inbox.unpack(packed);
  ok(un.text === "pad" && un.publicKey === null, "unpack reads the text back without the padding");
  for (const [label, bad] of [
    ["a non-zero byte in the padding", (() => { const x = packed.slice(); x[x.length - 1] = 1; return x; })()],
    ["a length past the end", (() => { const x = packed.slice(); x[2] = 0xff; return x; })()],
    ["a length of zero", (() => { const x = packed.slice(); x[3] = 0; return x; })()],
    ["another version byte", (() => { const x = packed.slice(); x[0] = 2; return x; })()],
  ]) {
    let refused = false;
    try {
      V.inbox.unpack(bad);
    } catch {
      refused = true;
    }
    ok(refused, `unpack refuses ${label}`);
  }
}

/* ----- taking the key down and publishing again ----- */
{
  await reverts("take down signed by another key", relayer, ib, await publishCall(B, { kemKey: new Uint8Array(0), signWith: M }), "InvalidSignature");
  await succeeds("Bob takes his inbox key down", bob, ib, await publishCall(B, { kemKey: new Uint8Array(0) }));
  const got = await V.inbox.kemKeyOf(B.id);
  ok(got.kemKey === null && got.version === 2n, "no key after the take-down; version 2");
  await reverts("send after the take-down", alice, ib, V.inbox.sendData(B.id, 2n, new Uint8Array(1088), new Uint8Array(100)), "NoKey");
  await succeeds("Bob publishes his key again", bob, ib, await publishCall(B));
  const again = await V.inbox.kemKeyOf(B.id);
  ok(again.kemKey && same(again.kemKey, B.kem.publicKey) && again.version === 3n, "the same key is back, version 3");
  await reverts("a message encrypted for version 1", alice, ib, V.inbox.sendData(B.id, 1n, new Uint8Array(1088), new Uint8Array(100)), "StaleVersion");
  ok((await read(B, first)).text.startsWith("Hi Bob"), "Bob still reads the version 1 message");
  const m = await message({ from: alice, to: B.id, text: "After the new version.", version: 3n, kemKey: again.kemKey });
  await succeeds("a message for version 3", alice, ib, m.data);
  const latest = (await V.inbox.messages({ to: B.id }))[0];
  ok(latest.version === 3n && (await read(B, latest)).text === "After the new version.", "it decrypts");
  // The contract checks only the length of a key; a sender's browser refuses one that is not a valid
  // ML-KEM-768 key (FIPS 203 input check), so nothing is sent to it.
  await succeeds("X publishes 1,184 bytes that are not an ML-KEM-768 key", relayer, ib, await publishCall(X, { kemKey: new Uint8Array(1184).fill(255) }));
  let refused = "";
  try {
    await message({ from: alice, to: X.id, text: "hello", version: 1n, kemKey: (await V.inbox.kemKeyOf(X.id)).kemKey });
  } catch (err) {
    refused = err.message;
  }
  ok(/not a valid ML-KEM-768 key/.test(refused), "the browser refuses to encrypt to an invalid ML-KEM-768 key");
  // Mallory publishing her own key changes nothing for Bob.
  await succeeds("Mallory publishes her key", carol, ib, await publishCall(M));
  ok(same((await V.inbox.kemKeyOf(B.id)).kemKey, B.kem.publicKey), "Bob's key is unchanged");
}

/* ----- the reviewed surface: no owner, admin, upgrade or payable function ----- */
{
  const a = artifact("VeriqInbox");
  const ids = Object.keys(a.methodIdentifiers).map((s) => s.split("(")[0]).sort();
  const expected = ["KEM_CIPHERTEXT_BYTES", "KEM_KEY_BYTES", "KEY_TYPEHASH", "MAX_PAYLOAD", "MAX_WINDOW", "MESSAGE_TYPEHASH", "kemKeyOf", "keyDigest", "messageCount", "messageDigest", "publishKey", "send", "verifier", "versionOf"];
  ok(JSON.stringify(ids) === JSON.stringify(expected), "VeriqInbox's functions are exactly the reviewed list (no owner, admin or upgrade function)");
  ok(!a.abi.some((e) => e.stateMutability === "payable" || e.type === "receive" || e.type === "fallback"), "nothing in VeriqInbox accepts ETH");
  const events = a.abi.filter((e) => e.type === "event").map((e) => `${e.name}(${e.inputs.map((i) => i.type).join(",")})`);
  ok(events.includes(V.EVENTS.InboxKeyPublished) && events.includes(V.EVENTS.InboxMessage), "core.js EVENTS match the ABI");
  ok((await c.rpc("eth_getBalance", [ib, "latest"])) === "0x0", "the inbox holds no ETH");
}

const g = (k) => GAS[Object.keys(GAS).find((x) => x.startsWith(k))]?.toLocaleString("en-US");
console.log(`  gas: publish key ${g("publish Bob's")}, signed message ${g("Alice sends Bob")}, short message ${g("send a short unsigned")}, longest message ${g("send the longest")}`);
await c.stop?.();
console.log(failures ? `${failures} failed, ${passes} passed` : `All ${passes} checks passed.`);
process.exit(failures ? 1 : 0);
