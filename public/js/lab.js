/* Signature Lab: a throwaway ML-DSA-44 key made in this tab, a signature over any text, and two checks of it:
   FIPS 204 verification in the browser, and the verifier contract's verify(publicKey, message, signature) read
   with eth_call. Nothing is saved or sent from a wallet. The seed is zeroed at once and the secret key when another
   key is made or the page is left. */
(() => {
  "use strict";
  const { explorerUrl, EVM } = window.Site;
  const V = window.Veriq;
  const root = document.querySelector("main.lab-page");
  if (!root || !V) return;
  const $ = (k) => root.querySelector(`[data-lab="${k}"]`);
  const MAX_TEXT = 1000;
  const MAX_JSON = 20000;
  const VERIFIER = V.deployments.contracts.verifier?.address;
  const enc = new TextEncoder();
  const n = (x) => Number(x).toLocaleString("en-US");
  const ms = (t) => (t < 1 ? "under 1 ms" : `${t < 10 ? t.toFixed(1) : Math.round(t)} ms`);
  const now = () => performance.now();
  const shortHex = (b, head = 16, tail = 8) => {
    const h = V.toHex(b);
    return `0x${h.slice(0, head * 2)}…${h.slice(-tail * 2)}`;
  };

  if (VERIFIER) {
    $("verifier-link").href = explorerUrl("address", VERIFIER);
    $("sourcify").href = `https://repo.sourcify.dev/${Number(EVM.chainId)}/${VERIFIER}`;
  }

  /* ---------- State ---------- */
  let keys = null; // { publicKey, secretKey }
  let signed = null; // { text, signature }: what was last signed, kept to put things back
  let current = null; // { text, signature, publicKey, other }: what is being checked now
  let chainCheck = null; // AbortController of the running on-chain check

  function wipe() {
    if (keys?.secretKey) keys.secretKey.fill(0);
    keys = null;
  }
  let used = false; // a key was made in this visit
  window.addEventListener("pagehide", wipe);
  // The key is wiped when the page is left. A page brought back from the back/forward cache would still show it, so it reloads.
  window.addEventListener("pageshow", (e) => {
    if (e.persisted && used) location.reload();
  });

  /* ---------- Verdicts ---------- */
  function verdict(name, state, text) {
    const el = $(name);
    el.textContent = text;
    el.closest("li").dataset.state = state;
  }
  const YES = (where) => (where === "chain" ? "Valid · verify() returned true" : "Valid");
  const NO = (where) => (where === "chain" ? "Invalid · verify() returned false" : "Invalid");

  async function onChain(publicKey, message, signature, signal) {
    if (!VERIFIER) throw new Error("No verifier address is configured.");
    if (!(await V.isDeployed(VERIFIER, signal))) throw new Error(`The verifier contract is not deployed on ${EVM.name}.`);
    const [ok] = await V.read(VERIFIER, "verify(bytes,bytes,bytes)", ["bytes", "bytes", "bytes"], [publicKey, message, signature], ["bool"], signal);
    return ok;
  }
  const rpcError = (err) =>
    err instanceof Error && !(err instanceof TypeError) && !/fetch|network/i.test(err.message) ? err.message : `Could not reach ${EVM.name}. Check your connection and try again.`;

  /* ---------- 1 · Key ---------- */
  function makeKeys() {
    const seed = V.randomSeed();
    const t = now();
    try {
      return { keys: V.pq.keygen(seed), time: now() - t };
    } finally {
      seed.fill(0);
    }
  }

  $("keygen").addEventListener("click", () => {
    wipe();
    chainCheck?.abort();
    const made = makeKeys();
    keys = made.keys;
    used = true;
    signed = null;
    current = null;
    $("key-state").textContent = "Key ready · in memory only";
    $("pk-size").textContent = `${n(keys.publicKey.length)} bytes · ${shortHex(keys.publicKey, 8, 4)} · made in ${ms(made.time)}`;
    $("sk-size").textContent = `${n(keys.secretKey.length)} bytes · never shown, never saved`;
    const id = V.identityAddress(keys.publicKey);
    $("pk-id").textContent = `${id.slice(0, V.PREFIX.length + 12)}…${id.slice(-6)}`;
    $("key-facts").hidden = false;
    $("keygen").textContent = "Make a new key";
    $("keygen").classList.remove("deploy-button--primary");
    $("sign").disabled = false;
    $("sign-state").textContent = "Ready to sign";
    $("sig-facts").hidden = true;
    $("download").disabled = true;
    resetChecks("Nothing signed yet");
    setTamper(false);
    $("change").hidden = true;
  });

  /* ---------- 2 · Sign ---------- */
  const messageBox = $("message");
  function sizeNote() {
    const bytes = enc.encode(messageBox.value).length;
    $("message-size").textContent = `${n(messageBox.value.length)} of ${n(MAX_TEXT)} characters · ${n(bytes)} bytes in UTF-8`;
  }
  sizeNote();

  $("sign").addEventListener("click", () => {
    if (!keys) return;
    const text = messageBox.value;
    const t = now();
    const signature = V.pq.sign(enc.encode(text), keys.secretKey);
    const took = now() - t;
    signed = { text, signature };
    current = { text, signature, publicKey: keys.publicKey, other: false };
    $("sig-size").textContent = `${n(signature.length)} bytes · ${Math.round(signature.length / 65)}× an ECDSA signature`;
    $("sig-hex").textContent = shortHex(signature);
    $("sig-time").textContent = ms(took);
    $("sig-facts").hidden = false;
    $("sign-state").textContent = "Signed";
    $("sign").textContent = "Sign again";
    $("download").disabled = false;
    $("change").hidden = true;
    setTamper(true);
    checkAll();
  });

  messageBox.addEventListener("input", () => {
    sizeNote();
    if (!current) return;
    current.text = messageBox.value;
    const notes = [];
    if (current.text !== signed.text) notes.push("The message now differs from the one that was signed.");
    if (current.signature !== signed.signature) notes.push("One bit of the signature is still flipped.");
    if (current.other) notes.push("The signature is still checked against another key.");
    showChange(notes.join(" "));
    checkAll({ chain: false });
  });

  $("download").addEventListener("click", () => {
    if (!signed || !keys) return;
    const body = {
      scheme: V.SCHEME,
      standard: "FIPS 204, pure ML-DSA, empty context",
      note: `A throwaway key made on the ${window.SITE.short} Signature Lab. This signature proves nothing about any person or wallet.`,
      publicKey: "0x" + V.toHex(keys.publicKey),
      message: signed.text,
      signature: "0x" + V.toHex(signed.signature),
      verifier: { chainId: Number(EVM.chainId), address: VERIFIER, function: "verify(bytes,bytes,bytes)" },
    };
    const url = URL.createObjectURL(new Blob([JSON.stringify(body, null, 2) + "\n"], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "ml-dsa-44-signed-message.json";
    a.hidden = true;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  });

  /* ---------- 3 · Checks ---------- */
  // What is being checked, worked out from what changed since signing.
  function describe() {
    const parts = [current.text === signed?.text ? "the message as signed" : "a changed message"];
    if (current.signature !== signed?.signature) parts.push("with one bit of the signature flipped");
    if (current.other) parts.push("against another key");
    return `Checking ${parts.join(", ")}.`;
  }

  function resetChecks(state) {
    chainCheck?.abort();
    chainCheck = null;
    verdict("local", "idle", "Not checked");
    verdict("chain", "idle", "Not checked");
    $("check-state").textContent = state;
    $("checked-what").textContent = "";
    $("recheck").disabled = true;
    $("message-out").textContent = "";
  }

  function checkAll({ chain = true } = {}) {
    if (!current) return;
    const message = enc.encode(current.text);
    const t = now();
    const ok = V.pq.verify(current.signature, message, current.publicKey);
    const took = now() - t;
    verdict("local", ok ? "ok" : "bad", `${ok ? YES("local") : NO("local")} · ${ms(took)}`);
    $("checked-what").textContent = describe();
    $("check-state").textContent = ok ? "Valid" : "Invalid";
    $("recheck").disabled = false;
    if (chain) checkChain();
    else {
      chainCheck?.abort();
      chainCheck = null;
      verdict("chain", "idle", "Not checked yet");
      $("recheck").textContent = "Check on-chain";
    }
  }

  async function checkChain() {
    chainCheck?.abort();
    const controller = new AbortController();
    chainCheck = controller;
    const { publicKey, signature, text } = current;
    verdict("chain", "busy", "Checking…");
    $("message-out").textContent = "";
    $("message-out").dataset.error = "false";
    $("recheck").disabled = true;
    try {
      const ok = await onChain(publicKey, enc.encode(text), signature, controller.signal);
      if (controller.signal.aborted) return;
      verdict("chain", ok ? "ok" : "bad", ok ? YES("chain") : NO("chain"));
    } catch (err) {
      if (controller.signal.aborted) return;
      verdict("chain", "unknown", "Could not check");
      $("message-out").dataset.error = "true";
      $("message-out").textContent = rpcError(err);
    } finally {
      if (chainCheck === controller && !controller.signal.aborted) {
        $("recheck").disabled = false;
        $("recheck").textContent = "Check on-chain again";
      }
    }
  }
  $("recheck").addEventListener("click", () => current && checkChain());

  /* ---------- 4 · Tamper ---------- */
  const TAMPER = ["t-letter", "t-bit", "t-key", "t-reset"];
  function setTamper(on) {
    for (const k of TAMPER) $(k).disabled = !on;
    $("tamper-state").textContent = on ? "Ready" : "Sign something first";
  }
  function showChange(text) {
    $("change").hidden = !text;
    $("change").textContent = text;
  }

  // The first letter or digit, moved one step (a→b, z→a, 9→0); a message with neither gains a character.
  function changeOneLetter(text) {
    const chars = [...text];
    const i = chars.findIndex((c) => /[a-z0-9]/i.test(c));
    if (i < 0) return { text: text + ".", note: "Added one character at the end of the message." };
    const c = chars[i];
    const next = c === "z" ? "a" : c === "Z" ? "A" : c === "9" ? "0" : String.fromCharCode(c.charCodeAt(0) + 1);
    chars[i] = next;
    return { text: chars.join(""), note: `Character ${i + 1} of the message: “${c}” became “${next}”.` };
  }

  $("t-letter").addEventListener("click", () => {
    if (!current) return;
    const changed = changeOneLetter(current.text);
    current.text = changed.text;
    messageBox.value = changed.text;
    sizeNote();
    showChange(changed.note);
    checkAll();
  });

  $("t-bit").addEventListener("click", () => {
    if (!current) return;
    const signature = current.signature.slice();
    const byte = crypto.getRandomValues(new Uint32Array(1))[0] % signature.length;
    const bit = crypto.getRandomValues(new Uint8Array(1))[0] % 8;
    const before = signature[byte];
    signature[byte] ^= 1 << bit;
    current.signature = signature;
    const hex = (v) => "0x" + v.toString(16).padStart(2, "0");
    showChange(`Byte ${n(byte + 1)} of ${n(signature.length)} in the signature: ${hex(before)} became ${hex(signature[byte])}. The other ${n(signature.length - 1)} bytes are unchanged.`);
    checkAll();
  });

  $("t-key").addEventListener("click", () => {
    if (!current) return;
    const other = makeKeys().keys;
    other.secretKey.fill(0); // only its public key is needed
    current.publicKey = other.publicKey;
    current.other = true;
    showChange(`The signature is now checked against a second throwaway public key (${shortHex(other.publicKey, 6, 3)}), not the one that signed it.`);
    checkAll();
  });

  $("t-reset").addEventListener("click", () => {
    if (!signed || !keys) return;
    current = { text: signed.text, signature: signed.signature, publicKey: keys.publicKey, other: false };
    messageBox.value = signed.text;
    sizeNote();
    showChange("");
    checkAll();
  });

  /* ---------- Check any signature ---------- */
  const anyBox = $("any");
  const anyMsg = $("any-message");
  let anyCheck = null;
  const hexBytes = (v, bytes, name) => {
    const s = String(v ?? "").trim().replace(/^0x/i, "");
    if (!/^[0-9a-f]*$/i.test(s) || s.length !== bytes * 2) throw new Error(`${name} must be ${n(bytes)} bytes in hex (${n(bytes * 2)} hex characters, with or without 0x).`);
    return V.fromHex(s);
  };
  function parseSigned(text) {
    if (text.length > MAX_JSON) throw new Error("That is larger than a signed message from this page.");
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error("This is not valid JSON.");
    }
    if (!data || typeof data !== "object") throw new Error("This is not a signed message.");
    const publicKey = hexBytes(data.publicKey, V.PUBLIC_KEY_BYTES, "publicKey");
    const signature = hexBytes(data.signature, V.SIGNATURE_BYTES, "signature");
    let message;
    if (typeof data.message === "string") message = enc.encode(data.message);
    else if (typeof data.messageHex === "string") {
      const s = data.messageHex.trim().replace(/^0x/i, "");
      if (!/^[0-9a-f]*$/i.test(s) || s.length % 2) throw new Error("messageHex must be hex.");
      message = V.fromHex(s);
    } else throw new Error("The signed message needs a message (text) or a messageHex.");
    if (message.length > 8192) throw new Error("The message is longer than 8,192 bytes.");
    return { publicKey, signature, message };
  }
  function anyVerdict(name, state, text) {
    const el = $(name);
    el.textContent = text;
    el.closest("li").dataset.state = state;
  }
  async function checkAny() {
    anyCheck?.abort();
    const controller = new AbortController();
    anyCheck = controller;
    anyMsg.textContent = "";
    anyMsg.dataset.error = "false";
    let parsed;
    try {
      parsed = parseSigned(anyBox.value.trim());
    } catch (err) {
      $("any-out").hidden = true;
      anyMsg.dataset.error = "true";
      anyMsg.textContent = err.message;
      return;
    }
    $("any-out").hidden = false;
    const ok = V.pq.verify(parsed.signature, parsed.message, parsed.publicKey);
    anyVerdict("any-local", ok ? "ok" : "bad", ok ? YES("local") : NO("local"));
    anyVerdict("any-chain", "busy", "Checking…");
    try {
      const yes = await onChain(parsed.publicKey, parsed.message, parsed.signature, controller.signal);
      if (controller.signal.aborted) return;
      anyVerdict("any-chain", yes ? "ok" : "bad", yes ? YES("chain") : NO("chain"));
    } catch (err) {
      if (controller.signal.aborted) return;
      anyVerdict("any-chain", "unknown", "Could not check");
      anyMsg.dataset.error = "true";
      anyMsg.textContent = rpcError(err);
    }
  }
  $("any-check").addEventListener("click", checkAny);
  $("any-file").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (file.size > MAX_JSON) {
      anyMsg.dataset.error = "true";
      anyMsg.textContent = "That file is larger than a signed message from this page.";
      return;
    }
    anyBox.value = await file.text();
    checkAny();
  });
})();
