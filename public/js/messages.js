/* Messages page: post-quantum encrypted messages between identities (contracts/src/VeriqInbox.sol).
   An identity publishes its ML-KEM-768 inbox key, signed with its ML-DSA-44 key and checked on-chain; anyone can
   then send it a message encrypted in this browser (window.Veriq.inbox, src/lib/core.js). Chain reads go through
   Site.rpc; transactions go through the connected wallet (Site.wallet), which only pays the gas.
   The key never enters this page: the identity backup is unlocked, the inbox key derived, every signature made and
   every message decrypted in the Veriq signer (V.signer), a sandboxed frame with no network access that this page
   cannot read. The page checks each signature it gets back against the public key before it sends anything.
   Message text from the chain is shown with textContent only, never as HTML. */
(() => {
  "use strict";
  const Site = window.Site;
  const V = window.Veriq;
  const main = document.querySelector("main.messages-page");
  if (!main || !Site) return;
  const { esc, morph, wallet, explorerUrl } = Site;
  const EVM = Site.EVM;
  const SITE = window.SITE || {};
  const CURRENCY = EVM.currency || "ETH";
  const CHAIN_ID = Number(EVM.chainId);

  const CONTRACTS = V?.deployments?.contracts || {};
  const INBOX = CONTRACTS.inbox?.address || null;
  const VERIFIER = CONTRACTS.verifier?.address || null;
  const FROM_BLOCK = CONTRACTS.inbox?.block ?? null; // the inbox's deployment block, once it is deployed
  const WINDOWS = 6; // without a deployment block: the last 6 log windows of the RPC
  const KEY_WINDOW_S = 3600; // a signed key publication expires an hour after signing (contract limit: 1 day)
  const READ_MAX = 200; // the newest messages read and decrypted at once
  const SENT_ROWS = 50;
  const DB_NAME = "veriq-identity-v1";
  const STORE = "encrypted-identities";
  const MAX_TEXT = V?.inbox?.MAX_TEXT || 4000;
  const KEM_CT = V?.inbox?.KEM_CIPHERTEXT_BYTES || 1088;
  const NOT_DEPLOYED = "The inbox contract is not deployed on this network yet.";

  /* ---------- Small helpers ---------- */
  const short = (v, head = 6) => (v && v.length > head + 6 ? `${v.slice(0, head + 2)}…${v.slice(-4)}` : v || "");
  const num = (v) => BigInt(v).toLocaleString("en-US");
  const ext = (url, text, title = "") => `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer"${title ? ` title="${esc(title)}"` : ""}>${text}</a>`;
  const addrLink = (a, full = true) => ext(explorerUrl("address", a), esc(full ? a : short(a)), a);
  const txLink = (h, text) => ext(explorerUrl("tx", h), esc(text || `${short(h, 8)} ↗`), h);
  const fmtEth = (v) => `${V.formatUnits(v, 18, 6)} ${CURRENCY}`;
  const fmtTime = (sec) => Site.when(sec * 1000, "datetime");
  const facts = (rows, cls = "") => `<dl class="vault-facts${cls ? " " + cls : ""}">${rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${v}</dd></div>`).join("")}</dl>`;
  const hidden = (yes) => (yes ? " hidden" : "");
  const disabled = (yes) => (yes ? " disabled" : "");
  const idCode = (id, head = 24) => {
    const address = V.identityFromId(id);
    return `<code title="${esc(address)}">${esc(head ? short(address, head) : address)}</code>`;
  };
  // Text from the chain is shown as text, never as HTML. Direction overrides and invisible characters are
  // replaced with a visible mark, so a message cannot hide or reorder what it says (as in the agent feed).
  const UNSAFE = /[\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;
  const clean = (s) => String(s ?? "").replace(UNSAFE, "\ufffd");
  const byteLength = (text) => (V ? V.utf8(String(text)).length : new TextEncoder().encode(String(text)).length);
  const plural = (n, one, many) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

  function rpcMessage(err) {
    const text = String(err?.message || err || "");
    if (/failed to fetch|networkerror|load failed|network request failed/i.test(text)) return `The ${EVM.name} RPC did not answer. Check your connection and try again.`;
    return text && text.length < 200 ? text : `The ${EVM.name} RPC returned an error.`;
  }
  // JSON-RPC call that keeps the error data, so contract reverts can be explained.
  async function rpcRaw(method, params) {
    const res = await Site.rpcFetch(method, params);
    if (!res.ok) throw new Error(`${EVM.name} RPC ${method} failed (${res.status})`);
    const json = await res.json();
    if (json.error) {
      const e = new Error(json.error.message || `${EVM.name} RPC error`);
      e.data = json.error.data;
      throw e;
    }
    return json.result;
  }
  const selectorOf = (sig) => "0x" + V.toHex(V.keccak(sig).subarray(0, 4));
  // The inbox contract's errors (contracts/src/VeriqInbox.sol).
  const REVERTS = V
    ? {
        [selectorOf("BadKey()")]: "The inbox key has the wrong length.",
        [selectorOf("InvalidSignature()")]: "The inbox contract rejected the ML-DSA-44 signature.",
        [selectorOf("Expired()")]: "The signed key publication expired. Try again.",
        [selectorOf("BadWindow()")]: "The signed key publication expires more than one day ahead. The inbox contract refuses it.",
        [selectorOf("NoKey()")]: "This identity has no inbox key now. The inbox contract refuses new messages to it.",
        [selectorOf("StaleVersion()")]: "The recipient published a new inbox key since it was read. Send again to encrypt to the new key.",
        [selectorOf("BadCiphertext()")]: "The encrypted message has the wrong size.",
        [selectorOf("BadPayload()")]: "The encrypted message has the wrong size.",
      }
    : {};
  function findRevertData(d, depth = 0) {
    if (depth > 3 || d == null) return null;
    if (typeof d === "string") return /^0x[0-9a-f]{8}/i.test(d) ? d.toLowerCase() : null;
    if (typeof d === "object") {
      for (const k of ["data", "result", "originalError"]) {
        const v = findRevertData(d[k], depth + 1);
        if (v) return v;
      }
    }
    return null;
  }
  function revertError(err) {
    const data = findRevertData(err?.data);
    if (data && REVERTS[data.slice(0, 10)]) return new Error(REVERTS[data.slice(0, 10)]);
    const text = String(err?.message || "");
    if (/insufficient funds/i.test(text)) return new Error(`The connected wallet does not hold enough ${CURRENCY} for gas.`);
    if (/revert/i.test(text)) return new Error("The inbox contract would reject this transaction.");
    return new Error(rpcMessage(err));
  }

  /* ---------- State ---------- */
  const flow = () => ({ busy: false, steps: [], at: -1, failed: false, error: "", note: "", result: null, hash: "" });
  const S = {
    chain: { state: V ? (INBOX ? "checking" : "missing") : "error", error: V ? "" : "The signing library did not load. Reload the page.", count: null },
    account: null,
    storage: "idle",
    storageError: "",
    backup: null, // the identity saved on this device for the connected wallet
    key: null, // { publicKey, address, id, source: "device" | "file", wallet } while the Veriq signer holds the unlocked key
    own: null, // the frame's own inbox key for S.key (hex), to compare with the published one
    unlock: { busy: false, stage: "", error: "", source: "" },
    notice: "",
    ik: { loading: false, error: "", id: null, kemKey: null, version: null }, // the identity's published inbox key
    pub: { down: false, ...flow() }, // publish or take down the inbox key
    inbox: { loading: false, error: "", items: null, unreadable: 0, total: 0, read: 0 },
    w: { to: "", text: "", sign: true, look: { state: "idle" }, ...flow() },
    sent: { loading: false, error: "", items: null },
    op: null,
  };
  const live = () => S.chain.state === "live";
  // The identity the panels are about: the unlocked key, else the one saved on this device.
  const identity = () => S.key?.id || (S.backup ? V.identityId(S.backup.identity.address) : null);

  /* ---------- Contract status ---------- */
  let chainSeq = 0;
  async function checkChain() {
    const seq = ++chainSeq;
    if (!V) return update();
    if (!INBOX) {
      S.chain.state = "missing";
      return update();
    }
    S.chain.state = "checking";
    S.chain.error = "";
    update();
    try {
      const yes = await V.isDeployed(INBOX);
      const count = yes ? await V.inbox.messageCount() : null;
      if (seq !== chainSeq) return;
      Object.assign(S.chain, { state: yes ? "live" : "missing", count });
    } catch (err) {
      if (seq !== chainSeq) return;
      S.chain.state = "error";
      S.chain.error = rpcMessage(err);
    }
    update();
    refreshKey();
    refreshInbox();
    refreshSent();
    if (S.w.to.trim()) lookup();
  }
  function refreshCount() {
    if (!live()) return;
    V.inbox
      .messageCount()
      .then((n) => {
        S.chain.count = n;
        update();
      })
      .catch(() => {});
  }

  /* ---------- Local identity (IndexedDB veriq-identity-v1, see contracts/PROTOCOL.md) ---------- */
  // Reads without creating the database: a first-time visitor leaves no empty database behind.
  function readStored(account) {
    return new Promise((resolve, reject) => {
      let req;
      try {
        req = indexedDB.open(DB_NAME);
      } catch {
        return reject(new Error("This browser blocks local storage."));
      }
      req.onupgradeneeded = (e) => {
        if (e.oldVersion === 0) req.transaction.abort();
      };
      req.onerror = (e) => {
        e.preventDefault();
        if (req.error?.name === "AbortError") resolve(undefined);
        else reject(new Error("This browser's identity storage is unavailable."));
      };
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) {
          db.close();
          return resolve(undefined);
        }
        const get = db.transaction(STORE, "readonly").objectStore(STORE).get(account);
        get.onsuccess = () => {
          db.close();
          resolve(get.result);
        };
        get.onerror = () => {
          db.close();
          reject(new Error("The saved identity could not be read."));
        };
      };
    });
  }
  // The frame checks the backup again when it opens it; reading it here first lets the page show the saved
  // identity, and explain a damaged or foreign backup, before the person is asked for anything.
  function parseBackup(value, account) {
    if (typeof value === "string" && value.length > 2e4) throw new Error("The saved identity is too large.");
    let backup;
    try {
      backup = V.identityBackup.parse(value);
    } catch {
      throw new Error(`The saved identity is not in the ${SITE.short || "Veriq"} v1 format.`);
    }
    if (backup.identity.wallet !== account) throw new Error("The saved identity belongs to a different wallet.");
    return backup;
  }
  let loadSeq = 0;
  async function loadBackup() {
    const seq = ++loadSeq;
    const account = S.account;
    if (!account || !V) return;
    S.storage = "loading";
    update();
    try {
      const value = await readStored(account);
      if (seq !== loadSeq) return;
      S.backup = value === undefined ? null : parseBackup(value, account);
      S.storage = S.backup ? "ready" : "none";
      if (S.backup) V.signer.preload(); // load the signer now, so it opens at once on Unlock
    } catch (err) {
      if (seq !== loadSeq) return;
      S.storage = "error";
      S.storageError = err.message;
    }
    update();
    refreshKey();
  }

  /* ---------- Session: the key is unlocked and used in the Veriq signer, never in this page ---------- */
  // Aborted when the session locks or the wallet changes, so a passphrase or Sign prompt still open in the
  // signer closes with it.
  let signerCtl = new AbortController();
  function abortSigner() {
    signerCtl.abort();
    signerCtl = new AbortController();
  }
  const cancelled = (err) => err?.code === "cancelled" || err?.name === "AbortError";
  const lockedError = () => Object.assign(new Error("The key locked. Nothing was sent."), { code: "locked" });
  function lock(notice = "") {
    abortSigner();
    V?.signer?.lock();
    S.key = null;
    S.own = null;
    S.notice = notice;
    // Decrypted messages leave the page with the key.
    S.inbox = { loading: false, error: "", items: null, unreadable: 0, total: 0, read: 0 };
    inboxSeq++;
    update();
    refreshKey();
  }
  // source "device": the backup saved for the connected wallet; "file": a backup file chosen here.
  async function unlock(backup, source) {
    if (S.unlock.busy || !backup || !V) return;
    const account = S.account;
    const { signal } = signerCtl;
    Object.assign(S.unlock, { busy: true, error: "", source, stage: "Enter your passphrase in the Veriq signer." });
    S.notice = "";
    update();
    try {
      const r = await V.signer.open({ format: "identity", file: backup, keep: true, ...(source === "device" ? { wallet: account } : {}) }, { signal });
      // The wallet changed (or the page locked) while the signer was decrypting: do not keep that key.
      if ((source === "device" && S.account !== account) || signal.aborted) return void V.signer.lock();
      if (r.publicKey !== backup.identity.publicKey || r.address !== backup.identity.address || r.identity !== V.identityId(backup.identity.address)) {
        V.signer.lock();
        throw new Error("The signer unlocked a different key than the backup.");
      }
      S.key = { publicKey: V.fromHex(r.publicKey), address: r.address, id: r.identity, source, wallet: backup.identity.wallet };
      S.own = null;
      S.w.sign = true;
      // A publication that failed because the last session locked starts clean.
      if (!S.pub.busy && S.pub.failed) Object.assign(S.pub, flow());
      // The frame's own inbox key (public), derived from the unlocked key inside the frame.
      try {
        const k = await V.signer.inboxKey({ signal });
        if (S.key?.id === r.identity && k?.identity === r.identity) S.own = String(k.kemKey).toLowerCase();
      } catch {}
      refreshKey();
      refreshInbox();
    } catch (err) {
      if (!cancelled(err)) S.unlock.error = err?.message || "Unlocking failed.";
    } finally {
      Object.assign(S.unlock, { busy: false, stage: "" });
      update();
    }
  }
  // The signer locks the key by itself after 15 minutes without use.
  V?.signer?.onLock(() => {
    if (S.key) lock("The key locked after 15 minutes without use. Unlock it again to continue.");
  });
  // Asks the signer to sign one request with the unlocked key, after a click on Sign in the frame. The
  // signature is checked here against the public key and the digest this page computed before it is used.
  async function signInFrame(kind, fields, digest) {
    const key = S.key;
    if (!key) throw new Error("The key is locked. Unlock it and try again.");
    const r = await V.signer.sign({ kind, fields }, { signal: signerCtl.signal });
    if (S.key?.id !== key.id) throw lockedError();
    if (V.toHex(r.digest) !== V.toHex(digest)) throw new Error("The signer signed a different digest. Nothing was sent.");
    if (!V.pq.verify(r.signature, digest, key.publicKey)) throw new Error("The signature did not verify against your public key. Nothing was sent.");
    return { signature: r.signature, publicKey: key.publicKey };
  }
  // A backup file chosen here: checked here, then opened in the signer like the saved one.
  const fileInput = main.querySelector("[data-backup-file]");
  fileInput?.addEventListener("change", async () => {
    const file = fileInput.files?.[0];
    fileInput.value = ""; // the same file can be chosen again
    if (!file || !V) return;
    try {
      if (file.size > 1e4) throw new Error("This file is larger than an identity backup.");
      const backup = V.identityBackup.parse(await file.text());
      if (S.key) lock("");
      unlock(backup, "file");
    } catch (err) {
      S.unlock.error = err?.message || "This file could not be read.";
      update();
    }
  });

  /* ---------- Operations (shared runner: one wallet operation at a time) ---------- */
  async function runFlow(f, steps, task) {
    if (S.op) return false;
    S.op = f;
    Object.assign(f, { busy: true, steps, at: 0, failed: false, error: "", note: "", result: null, hash: "" });
    update();
    try {
      await task((i, note = "") => {
        f.at = i;
        f.note = note;
        update();
      });
      f.at = steps.length;
      f.note = "";
      return true;
    } catch (err) {
      // Cancel (or Escape) in the signer goes back quietly: nothing was signed or sent.
      if (cancelled(err)) {
        Object.assign(f, { steps: [], at: -1, failed: false, error: "", note: "", result: null, hash: "" });
        return false;
      }
      f.failed = true;
      f.note = "";
      f.error = err?.message || "Something went wrong.";
      if (err?.code === "locked" && S.key) lock("The key locked. Unlock it again to continue.");
      return false;
    } finally {
      f.busy = false;
      S.op = null;
      update();
    }
  }
  function fail(f, message) {
    Object.assign(f, { steps: [], at: -1, failed: false, note: "", result: null, hash: "", error: message });
    update();
  }
  // Estimates gas (surfacing contract reverts) and checks that the sender can pay it.
  async function preflight(tx) {
    let gas;
    try {
      gas = BigInt(await rpcRaw("eth_estimateGas", [{ from: tx.from, to: tx.to, data: tx.data }]));
    } catch (err) {
      throw revertError(err);
    }
    const [price, balance] = await Promise.all([Site.rpc("eth_gasPrice").then(BigInt).catch(() => 0n), Site.rpc("eth_getBalance", [tx.from, "latest"]).then(BigInt)]);
    const fee = gas * price;
    if (balance < fee) throw new Error(`The connected wallet needs about ${fmtEth(fee)} for gas and holds ${fmtEth(balance)}.`);
    return gas;
  }

  /* ---------- Your inbox key ---------- */
  let keySeq = 0;
  async function refreshKey() {
    const seq = ++keySeq;
    const id = identity();
    if (!id || !live()) {
      S.ik = { loading: false, error: "", id, kemKey: null, version: null };
      return update();
    }
    if (S.ik.id !== id) S.ik = { loading: true, error: "", id, kemKey: null, version: null };
    else Object.assign(S.ik, { loading: true, error: "" });
    update();
    try {
      const { kemKey, version } = await V.inbox.kemKeyOf(id);
      if (seq !== keySeq) return;
      S.ik = { loading: false, error: "", id, kemKey, version };
    } catch (err) {
      if (seq !== keySeq) return;
      S.ik = { ...S.ik, loading: false, error: rpcMessage(err) };
    }
    update();
  }
  // true / false when both the published key and the frame's own key are known, else null.
  const ownKey = () => (S.key && S.ik.id === S.key.id && S.ik.kemKey && S.own ? V.toHex(S.ik.kemKey) === S.own : null);

  async function publishKey(down) {
    const f = S.pub;
    if (!live()) return fail(f, NOT_DEPLOYED);
    if (!S.key) return fail(f, "Unlock your identity first. The inbox key is signed with its key.");
    if (!wallet.address) return fail(f, "Connect a wallet to send the transaction. It only pays the gas.");
    const from = wallet.address;
    const key = S.key;
    f.down = down;
    const done = await runFlow(f, ["Read the key version", "Sign in the Veriq signer", "Verify the signature", "Send (wallet pays gas)", "Confirmed"], async (step) => {
      await wallet.ensureChain();
      // An empty key takes the inbox down; otherwise the frame gives its own key, which it alone will sign.
      let kemKey = "0x";
      if (!down) {
        const k = await V.signer.inboxKey({ signal: signerCtl.signal });
        if (S.key?.id !== key.id) throw lockedError();
        if (k?.identity !== key.id || !/^[0-9a-f]+$/i.test(String(k.kemKey))) throw new Error("The signer gave an inbox key for another identity. Nothing was signed.");
        S.own = String(k.kemKey).toLowerCase();
        kemKey = "0x" + S.own;
      }
      const version = (await V.inbox.versionOf(key.id)) + 1n;
      const expiresAt = (await V.chainTime()) + KEY_WINDOW_S;
      const fields = { chainId: CHAIN_ID, inbox: INBOX, identity: key.id, kemKey, version, expiresAt };
      const digest = V.digests.inboxKey(fields);
      const [onchain] = await V.read(
        INBOX,
        "keyDigest(bytes32,bytes32,uint256,uint64)",
        ["bytes32", "bytes32", "uint256", "uint64"],
        [key.id, "0x" + V.toHex(V.keccak(V.fromHex(kemKey))), version, expiresAt],
        ["bytes32"],
      );
      if (onchain !== "0x" + V.toHex(digest)) throw new Error("The contract computes a different digest. Nothing was signed.");
      if (S.key?.id !== key.id) throw lockedError();
      step(1, down ? "Check the take-down in the Veriq signer, then click Sign there." : "Check the inbox key in the Veriq signer, then click Sign there.");
      const signed = await signInFrame("inboxKey", fields, digest);
      step(2);
      const data = V.inbox.publishKeyData(V.fromHex(kemKey), expiresAt, signed.publicKey, signed.signature);
      step(3, "Estimating gas…");
      await preflight({ from, to: INBOX, data });
      step(3, "Confirm in your wallet. It only pays the gas.");
      const hash = (f.hash = await wallet.sendTransaction({ from, to: INBOX, data }));
      step(4, "Waiting for the transaction to be included…");
      const receipt = await V.waitForReceipt(hash);
      const after = await V.inbox.kemKeyOf(key.id);
      f.result = {
        title: down ? `Took your inbox key down (version ${after.version}).` : `Published your inbox key, version ${after.version}.`,
        hash,
        rows: [
          ["Identity", idCode(key.id)],
          ["Inbox key", after.kemKey ? `${num(after.kemKey.length)} bytes, ML-KEM-768` : "None: new messages are refused"],
          ["Gas used", `${num(receipt.gasUsed)}, paid by ${esc(short(from))}`],
        ],
      };
    });
    if (done) S.ik = { loading: false, error: "", id: key.id, kemKey: null, version: null };
    refreshKey();
  }

  /* ---------- Inbox: read the logs, decrypt in the signer (one call), check signatures here ---------- */
  let inboxSeq = 0;
  const blockTimes = new Map();
  async function timesOf(blocks) {
    const todo = [...new Set(blocks)].filter((b) => !blockTimes.has(b));
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(4, todo.length) }, async () => {
        while (next < todo.length) {
          const b = todo[next++];
          try {
            const block = await Site.rpc("eth_getBlockByNumber", ["0x" + b.toString(16), false]);
            blockTimes.set(b, Number.parseInt(block.timestamp, 16));
          } catch {}
        }
      }),
    );
  }
  async function refreshInbox() {
    if (!S.key || !live()) return update();
    const seq = ++inboxSeq;
    const id = S.key.id;
    const stale = () => seq !== inboxSeq || S.key?.id !== id;
    S.inbox.loading = true;
    S.inbox.error = "";
    update();
    try {
      const all = await V.inbox.messages({ to: id, fromBlock: FROM_BLOCK, windows: WINDOWS });
      if (stale()) return;
      const list = all.slice(0, READ_MAX);
      const out = list.length
        ? await V.signer.decrypt(
            list.map((m) => ({ chainId: CHAIN_ID, inbox: INBOX, version: m.version, from: m.from, kemCiphertext: m.kemCiphertext, payload: m.payload })),
            { signal: signerCtl.signal },
          )
        : [];
      if (stale()) return;
      if (!Array.isArray(out) || out.length !== list.length) throw new Error("The signer gave an unexpected answer. Refresh to try again.");
      const items = [];
      let unreadable = 0;
      list.forEach((m, i) => {
        const r = out[i];
        if (!r || r.error || typeof r.text !== "string") return void unreadable++;
        // The sender's identity, only when the signature inside holds for this recipient and this text.
        let sender = null;
        if (r.publicKey && r.signature) {
          try {
            sender = V.inbox.verifySender({ chainId: CHAIN_ID, inbox: INBOX, to: id, text: r.text, publicKey: V.fromHex(r.publicKey), signature: V.fromHex(r.signature) });
          } catch {
            sender = null;
          }
        }
        items.push({ id: m.id, from: m.from, block: m.blockNumber, hash: m.txHash, text: r.text, sender, badSignature: !!(r.publicKey && !sender) });
      });
      await timesOf(items.map((x) => x.block));
      if (stale()) return;
      S.inbox = { loading: false, error: "", items, unreadable, total: all.length, read: list.length };
    } catch (err) {
      if (stale()) return;
      if (err?.code === "locked") return lock("The key locked. Unlock it again to read your messages.");
      S.inbox.error = cancelled(err) ? "" : rpcMessage(err);
    } finally {
      if (seq === inboxSeq) S.inbox.loading = false;
      update();
    }
  }

  /* ---------- Write: recipient, text, optional signature, encryption here, sent by the wallet ---------- */
  const noKeyText = (version) =>
    version > 0n
      ? "This identity took its inbox key down. The inbox contract refuses new messages to it until it publishes one again."
      : "This identity has not published an inbox key yet.";
  function parseRecipient(text) {
    const s = String(text || "").trim().toLowerCase();
    if (!s) return { empty: true };
    if (V.IDENTITY_RE.test(s)) return { id: V.identityId(s) };
    if (/^0x[0-9a-f]{64}$/.test(s)) return { id: s };
    if (/^0x[0-9a-f]{40}$/.test(s)) return { wallet: s };
    return { error: "Enter an identity (veriq:v1:ml-dsa-44: or 0x, then 64 hexadecimal characters) or a wallet address (0x and 40 hexadecimal characters)." };
  }
  // { id, via (the wallet it was registered for), kemKey, version } or { error } / { empty }.
  async function resolveRecipient(text) {
    const p = parseRecipient(text);
    if (p.empty || p.error) return p;
    let id = p.id;
    if (p.wallet) {
      let reg;
      try {
        reg = await V.registry.identityOf(p.wallet);
      } catch (err) {
        return { error: /no data/i.test(String(err?.message)) ? `The identity registry could not be read on ${EVM.name}.` : rpcMessage(err) };
      }
      if (!reg.registered) return { error: "This wallet has no registered identity, so it has no inbox. Ask for its identity address instead.", wallet: p.wallet };
      id = reg.identity;
    }
    if (/^0x0{64}$/.test(id)) return { error: "That identity is all zeros. No key belongs to it." };
    const { kemKey, version } = await V.inbox.kemKeyOf(id);
    return { id, via: p.wallet || null, kemKey, version };
  }
  let lookSeq = 0;
  let lookTimer = 0;
  async function lookup() {
    const seq = ++lookSeq;
    const w = S.w;
    const p = V ? parseRecipient(w.to) : { empty: true };
    if (p.empty) {
      w.look = { state: "idle" };
      return update();
    }
    if (p.error) {
      w.look = { state: "error", error: p.error };
      return update();
    }
    if (!live()) {
      w.look = { state: "idle" };
      return update();
    }
    w.look = { state: "loading" };
    update();
    try {
      const r = await resolveRecipient(w.to);
      if (seq !== lookSeq) return;
      w.look = r.error ? { state: "error", error: r.error } : { state: "ready", ...r };
    } catch (err) {
      if (seq !== lookSeq) return;
      w.look = { state: "error", error: rpcMessage(err) };
    }
    update();
  }
  function lookupSoon() {
    clearTimeout(lookTimer);
    lookSeq++;
    lookTimer = setTimeout(lookup, 350);
  }
  const signing = () => !!(S.key && S.w.sign);
  // Bytes on the chain for this text: the ML-KEM ciphertext, then the payload (IV, format byte and flags, the
  // sender's public key and signature when signed, the text and the AES-GCM tag).
  const sizeOf = (bytes, signed) => KEM_CT + 12 + 2 + (signed ? V.PUBLIC_KEY_BYTES + V.SIGNATURE_BYTES : 0) + bytes + 16;

  async function sendMessage() {
    const w = S.w;
    if (!live()) return fail(w, NOT_DEPLOYED);
    if (!wallet.address) return fail(w, "Connect a wallet first. It sends the message and pays the gas.");
    const text = w.text;
    const bytes = byteLength(text);
    if (!text.trim()) return fail(w, "Write a message first.");
    if (bytes > MAX_TEXT) return fail(w, `A message can be at most ${num(MAX_TEXT)} bytes (this one is ${num(bytes)}).`);
    const p = parseRecipient(w.to);
    if (p.empty) return fail(w, "Enter the recipient: an identity or a wallet address.");
    if (p.error) return fail(w, p.error);
    const sign = signing();
    const from = wallet.address; // the ciphertext is bound to this wallet: it must be the one that sends it
    const key = S.key;
    const steps = sign
      ? ["Read the recipient's key", "Sign in the Veriq signer", "Encrypt in this browser", "Send (wallet pays gas)", "Confirmed"]
      : ["Read the recipient's key", "Encrypt in this browser", "Send (wallet pays gas)", "Confirmed"];
    const done = await runFlow(w, steps, async (step) => {
      await wallet.ensureChain();
      const r = await resolveRecipient(w.to);
      if (r.error) throw new Error(r.error);
      if (!r.kemKey) {
        w.look = { state: "ready", ...r };
        throw new Error(noKeyText(r.version));
      }
      let at = 1;
      let publicKey = null;
      let signature = null;
      if (sign) {
        if (S.key?.id !== key.id) throw lockedError();
        step(at, "Check the message in the Veriq signer, then click Sign there.");
        const fields = { chainId: CHAIN_ID, inbox: INBOX, identity: key.id, to: r.id, text };
        ({ publicKey, signature } = await signInFrame("inboxMessage", fields, V.digests.inboxMessage(fields)));
        at++;
      }
      step(at, "Encrypting in this browser…");
      const plaintext = V.inbox.pack({ text, publicKey, signature });
      const { kemCiphertext, payload } = await V.inbox.encrypt({ chainId: CHAIN_ID, inbox: INBOX, to: r.id, version: r.version, from, kemKey: r.kemKey, plaintext });
      plaintext.fill(0);
      const data = V.inbox.sendData(r.id, r.version, kemCiphertext, payload);
      at++;
      step(at, "Estimating gas…");
      await preflight({ from, to: INBOX, data });
      step(at, "Confirm in your wallet.");
      const hash = (w.hash = await wallet.sendTransaction({ from, to: INBOX, data }));
      step(at + 1, "Waiting for the transaction to be included…");
      const receipt = await V.waitForReceipt(hash);
      const topic = V.topic(V.EVENTS.InboxMessage);
      const log = (receipt.logs || []).find((l) => String(l.address).toLowerCase() === INBOX.toLowerCase() && l.topics?.[0] === topic);
      const number = log ? Number(BigInt(log.topics[3])) : null;
      w.result = {
        title: `Sent${number != null ? ` message #${number}` : ""} to ${short(V.identityFromId(r.id), 24)}.`,
        hash,
        rows: [
          ["To", idCode(r.id, 0)],
          ["Signed", sign ? "Yes, with your ML-DSA-44 key, inside the encryption" : "No: the recipient sees only your wallet"],
          ["Size on-chain", `${num(kemCiphertext.length + payload.length)} bytes`],
          ["Readable by", "The recipient's key only"],
        ],
      };
      w.text = "";
    });
    if (done) {
      refreshSent();
      refreshCount();
      if (S.key && S.w.look.id === S.key.id) refreshInbox();
    }
  }

  /* ---------- Sent: the messages the connected wallet sent ---------- */
  let sentSeq = 0;
  async function refreshSent() {
    const seq = ++sentSeq;
    const account = S.account;
    if (!account || !live()) {
      S.sent = { loading: false, error: "", items: null };
      return update();
    }
    const stale = () => seq !== sentSeq || S.account !== account;
    S.sent.loading = true;
    S.sent.error = "";
    update();
    try {
      const list = await V.inbox.messages({ from: account, fromBlock: FROM_BLOCK, windows: WINDOWS });
      if (stale()) return;
      const items = list.map((m) => ({ id: m.id, to: m.to, block: m.blockNumber, hash: m.txHash, size: m.kemCiphertext.length + m.payload.length }));
      await timesOf(items.slice(0, SENT_ROWS).map((x) => x.block));
      if (stale()) return;
      S.sent = { loading: false, error: "", items };
    } catch (err) {
      if (stale()) return;
      S.sent.error = rpcMessage(err);
    } finally {
      if (seq === sentSeq) S.sent.loading = false;
      update();
    }
  }

  /* ---------- Rendering ---------- */
  const ICONS = {
    wait: `<svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true"><rect x="3" y="3" width="6" height="6" transform="rotate(45 6 6)"/></svg>`,
    done: `<svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 6.5l2.6 2.6L10 3.5" stroke-width="1.6"/></svg>`,
    fail: `<svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 3l6 6M9 3l-6 6" stroke-width="1.6"/></svg>`,
  };
  function flowHtml(f) {
    const steps = f.steps.length
      ? `<ol class="vault-pipeline">${f.steps
          .map((s, i) => {
            const complete = i < f.at;
            const failedHere = f.failed && i === f.at;
            const active = !complete && !failedHere && i === f.at && f.busy;
            return `<li data-active="${active}" data-complete="${complete}" data-failed="${failedHere}">${complete ? ICONS.done : failedHere ? ICONS.fail : ICONS.wait}${esc(s)}</li>`;
          })
          .join("")}</ol>`
      : "";
    const note = f.busy && f.note ? `<p class="vault-progress" role="status">${esc(f.note)}</p>` : "";
    const error = f.error ? `<p class="vault-error" role="alert">${esc(f.error)}${f.hash ? ` ${txLink(f.hash, "View transaction ↗")}` : ""}</p>` : "";
    const result = f.result
      ? `<div class="vault-result" role="status"><p><strong>${esc(f.result.title)}</strong>${f.result.hash ? ` ${txLink(f.result.hash, "View transaction ↗")}` : ""}</p>${facts(f.result.rows)}</div>`
      : "";
    return `<div class="vault-flow">${steps}${note}${error}${result}</div>`;
  }
  const chip = (text, state) => `<span class="vault-status" data-state="${state}">${esc(text)}</span>`;
  const STATUS_TEXT = { checking: "Checking…", live: "Live", missing: "Not deployed", error: "Unknown" };
  const notLive = () =>
    S.chain.state === "checking"
      ? `<p class="vault-muted">Reading the inbox contract on ${esc(EVM.name)}…</p>`
      : S.chain.state === "error"
        ? `<p class="vault-muted">The inbox contract could not be read. Try again above.</p>`
        : `<p class="vault-missing" data-missing>${esc(NOT_DEPLOYED)}</p>`;

  function contractHtml() {
    const st = S.chain.state;
    const codeNote = (a) => (a ? addrLink(a, false) + (st === "missing" ? `<span class="vault-muted vault-code-note">Not deployed yet</span>` : "") : "Not published yet");
    const rows = [
      ["Network", esc(`${EVM.name} · chain ${EVM.chainId}`)],
      ["Inbox contract", codeNote(INBOX)],
      ["Verifier", VERIFIER ? addrLink(VERIFIER, false) : "Not published yet"],
      ["Messages sent", st === "live" && S.chain.count != null ? esc(num(S.chain.count)) : st === "live" || st === "checking" ? "Loading…" : st === "error" ? "Unavailable" : "None"],
      ["Control", "No owner, no admin, holds no funds"],
    ];
    let lead = "";
    if (st === "checking") lead = `<p class="vault-muted">Reading the inbox contract on ${esc(EVM.name)}…</p>`;
    else if (st === "missing")
      lead =
        `<p class="vault-missing" data-missing><strong>${esc(NOT_DEPLOYED)}</strong> Publishing keys and sending messages are off until it is. Anyone can deploy it, at its fixed address.</p>` +
        `<div class="vault-actions"><a class="vault-button-link" href="/deploy/">Deploy the contracts →</a><button type="button" data-action="recheck">Check again</button></div>`;
    else if (st === "error")
      lead = `<p class="vault-error" role="alert">${esc(S.chain.error || "The contract state could not be read.")}</p><div class="vault-actions"><button type="button" data-action="recheck">Try again</button></div>`;
    return (
      `<div class="vault-panel-head"><h2 id="msg-contract-title">Inbox contract</h2>${chip(STATUS_TEXT[st], st)}</div>` +
      `<div class="vault-panel-body"><p class="vault-warning" role="note"><strong>Experimental.</strong> The inbox contract was reviewed internally; the next step is an external audit. Messages stay on the chain for good, encrypted.</p>${lead}${facts(rows, "vault-facts-grid")}</div>`
    );
  }

  function sessionHtml() {
    const account = S.account;
    const u = S.unlock;
    const wrongNet = account && !wallet.onChain;
    const netLine = wrongNet
      ? `<p class="vault-session-feedback" role="status">Your wallet is on another network. <button type="button" data-action="switch">Switch to ${esc(EVM.name)}</button></p>`
      : "";
    const walletLine = account ? `<p>Wallet ${addrLink(account, false)}${wallet.name ? ` · ${esc(wallet.name)}` : ""}</p>` : "";
    const fileButton = (primary = false) => `<button type="button"${primary ? ' class="vault-primary"' : ""} data-action="file"${disabled(u.busy)}>Open a backup file</button>`;
    let title = "Inbox locked";
    let body = "";
    let action = "";
    if (S.key) {
      title = "Identity unlocked";
      const from = S.key.source === "file" ? `<p>Opened from a backup file of wallet ${addrLink(S.key.wallet, false)}.</p>` : "";
      body = `<code title="${esc(S.key.address)}">${esc(S.key.address)}</code>${walletLine}${from}<p>The key and its inbox key stay in the Veriq signer, a separate frame this page cannot read, and are wiped after 15 minutes without use. Messages are decrypted there.</p>`;
      action = `<div class="vault-actions"><button type="button" data-action="lock">Lock now</button></div>`;
    } else if (!account) {
      body = `<p>Connect your wallet to unlock the identity saved on this device, or open an identity backup file. Your passphrase is typed only in the Veriq signer.</p>`;
      action = `<div class="vault-actions vault-unlock"><button class="vault-primary" type="button" data-wallet-connect="">Connect Wallet <span aria-hidden="true">↗</span></button>${fileButton()}</div>`;
    } else if (S.storage === "loading" || S.storage === "idle") {
      body = `${walletLine}<p>Looking for a saved identity…</p>`;
    } else if (S.storage === "none") {
      title = "No identity on this device";
      body = `${walletLine}<p>This browser has no saved identity for this wallet. Open your identity backup file, or create an identity on the Identity page.</p>`;
      action = `<div class="vault-actions vault-unlock">${fileButton(true)}<a class="vault-button-link" href="/identity/">Open Identity →</a></div>`;
    } else if (S.storage === "error") {
      title = "Identity unavailable";
      body = `${walletLine}<p>${esc(S.storageError)}</p>`;
      action = `<div class="vault-actions vault-unlock">${fileButton(true)}<a class="vault-button-link" href="/identity/">Open Identity →</a></div>`;
    } else {
      body =
        `<code title="${esc(S.backup.identity.address)}">${esc(S.backup.identity.address)}</code>${walletLine}` +
        `<p>Your passphrase is typed in the Veriq signer, a separate frame this page cannot read. The key is unlocked there, and your messages are decrypted there.</p>`;
      action = `<div class="vault-actions vault-unlock"><button type="button" class="vault-primary" data-action="unlock"${disabled(u.busy)}>${u.busy ? "Waiting for the signer…" : "Unlock in the signer"}</button>${fileButton()}</div>`;
    }
    const feedback = u.stage || u.error || S.notice;
    return (
      `<div><h2 id="msg-session-title">${esc(title)}</h2>${body}</div>${action}` +
      netLine +
      (feedback ? `<p class="vault-session-feedback${u.error ? " vault-error" : ""}" role="status">${esc(feedback)}</p>` : "")
    );
  }

  function keyHtml() {
    const id = identity();
    const k = S.ik;
    const f = S.pub;
    let chipHtml = chip("Locked", "locked");
    let body;
    if (!id) body = `<p class="vault-muted">Open your identity to see its inbox key.</p>`;
    else if (!live()) {
      chipHtml = chip(STATUS_TEXT[S.chain.state], S.chain.state);
      body = facts([["Identity", idCode(id)]]) + notLive();
    } else if (k.error) body = facts([["Identity", idCode(id)]]) + `<p class="vault-error" role="alert">${esc(k.error)}</p><div class="vault-actions"><button type="button" data-action="key-refresh">Try again</button></div>`;
    else if (k.version == null || k.id !== id) body = facts([["Identity", idCode(id)]]) + `<p class="vault-muted">Reading the inbox contract…</p>`;
    else {
      const published = !!k.kemKey;
      const own = ownKey();
      const state = published ? "Published" : k.version > 0n ? "Taken down" : "Not published";
      chipHtml = chip(state, published ? "live" : "missing");
      const rows = [
        ["Identity", idCode(id)],
        ["Inbox key", published ? `Published, ${num(k.kemKey.length)} bytes, ML-KEM-768` : k.version > 0n ? "Taken down" : "Not published"],
        ["Version", String(k.version)],
      ];
      if (published) rows.push(["This identity's own key", !S.key ? "Unlock to check" : own === null ? "Unknown" : own ? "Yes, made in the Veriq signer" : "No"]);
      let lead;
      if (published && own === false)
        lead = `<p class="vault-warning" role="note"><strong>Not your key.</strong> The published key is not the one the Veriq signer makes for this identity, so messages sent to it cannot be read here. Publish your own key to replace it.</p>`;
      else if (published) lead = `<p class="vault-muted">Anyone can write to you. Messages are encrypted to this key, and only your identity can read them.</p>`;
      else if (k.version > 0n) lead = `<p class="vault-muted">Your inbox key is taken down: the inbox contract refuses new messages to you until you publish it again. Messages sent before stay readable.</p>`;
      else lead = `<p class="vault-muted">Nobody can write to you until you publish your inbox key. It is made from your identity in the Veriq signer, and you sign its publication there.</p>`;
      let actions = "";
      if (!S.key) actions = `<p class="vault-muted">Unlock your identity above to ${published ? "manage" : "publish"} its inbox key.</p>`;
      else {
        const busy = f.busy || !!S.op;
        const publish = !published || own === false;
        const sendHint = wallet.address ? "" : `<p class="vault-muted">Connect a wallet to send the publication. Any wallet can: it only pays the gas.</p>`;
        actions =
          (publish
            ? `<div class="vault-actions"><button type="button" class="vault-primary" data-action="publish"${disabled(busy || !wallet.address)}>${f.busy && !f.down ? "Publishing…" : "Publish your inbox key"}</button></div>`
            : "") +
          (published
            ? `<p class="vault-warning" role="note"><strong>Taking it down</strong> makes the inbox contract refuse every new message to you until you publish your key again. Messages already sent stay on the chain and stay readable.</p>` +
              `<div class="vault-actions"><button type="button" data-action="take-down"${disabled(busy || !wallet.address)}>${f.busy && f.down ? "Taking it down…" : "Take it down"}</button></div>`
            : "") +
          sendHint;
      }
      body = facts(rows) + lead + actions;
    }
    return `<div class="vault-panel-head"><h2 id="msg-key-title">Your inbox key</h2>${chipHtml}</div><div class="vault-panel-body">${body}${flowHtml(f)}</div>`;
  }

  function inboxHeadHtml() {
    const l = S.inbox;
    const button = S.key && live() ? `<button type="button" data-action="inbox-refresh"${disabled(l.loading)}>${l.loading ? "Reading…" : "Refresh"}</button>` : "";
    return `<h2 id="msg-inbox-title">Inbox</h2>${button}`;
  }
  function inboxBodyHtml() {
    const l = S.inbox;
    if (!live()) return notLive();
    if (!S.key) return `<p class="vault-muted">Unlock your identity to read its messages. They are decrypted in the Veriq signer, which gives this page only the text.</p>`;
    if (l.error) return `<p class="vault-error" role="alert">${esc(l.error)}</p>`;
    if (!l.items) return `<p class="vault-muted">Reading and decrypting your messages…</p>`;
    const lines = [];
    if (!l.total) lines.push(`<p class="vault-muted" data-inbox-count>No messages yet.</p>`);
    else
      lines.push(
        `<p class="vault-muted" data-inbox-count>${esc(plural(l.items.length, "message", "messages"))} to your identity, newest first.${l.total > l.read ? esc(` Showing the newest ${num(l.read)} of ${num(l.total)}.`) : ""}</p>`,
      );
    if (l.unreadable)
      lines.push(
        `<p class="vault-note" data-unreadable>${esc(`${plural(l.unreadable, "message", "messages")} could not be read with your key`)}: a copy of someone else’s message sent again from another wallet, or junk. ${l.unreadable === 1 ? "Its" : "Their"} contents are not shown.</p>`,
      );
    return lines.join("");
  }
  // The messages themselves are built with DOM nodes and textContent: their text never passes through HTML.
  const listEl = main.querySelector("[data-inbox-list]");
  let renderedItems = null;
  const node = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  const link = (url, text, title) => {
    const a = node("a", "", text);
    a.href = url;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    if (title) a.title = title;
    return a;
  };
  function messageItem(m) {
    const li = node("li", "msg-item");
    li.dataset.id = String(m.id);
    li.dataset.signed = String(!!m.sender);
    const meta = node("div", "msg-meta");
    const from = node("span", "msg-from", "From ");
    from.append(link(explorerUrl("address", m.from), m.from, "The wallet that sent this message"));
    const t = blockTimes.get(m.block);
    const when = node(t ? "time" : "span", "", t ? fmtTime(t) : `Block ${m.block.toLocaleString("en-US")}`);
    if (t) when.dateTime = new Date(t * 1000).toISOString();
    when.title = `Block ${m.block.toLocaleString("en-US")}`;
    meta.append(node("span", "vault-event-kind", `#${m.id}`), from, when, link(explorerUrl("tx", m.hash), "Tx ↗", m.hash));
    const who = node("p", "msg-sender");
    if (m.sender) {
      who.dataset.state = "signed";
      who.append(node("strong", "", "Signed with ML-DSA-44 by "), node("code", "", V.identityFromId(m.sender)), node("span", "vault-muted", " · checked in this browser"));
    } else {
      who.dataset.state = m.badSignature ? "bad" : "unsigned";
      who.textContent = m.badSignature ? "Its signature does not verify: only the sending wallet is known" : "Not signed: only the sending wallet is known";
    }
    const text = node("p", "msg-text", clean(m.text));
    text.dir = "auto";
    li.append(meta, who, text);
    return li;
  }
  function renderList() {
    const items = S.key && live() ? S.inbox.items : null;
    if (!listEl || items === renderedItems) return;
    renderedItems = items;
    listEl.replaceChildren(...(items || []).map(messageItem));
    listEl.hidden = !items?.length;
  }

  function writeHtml() {
    const w = S.w;
    if (!live()) return notLive();
    const look = w.look;
    let lookLine = "";
    if (look.state === "loading") lookLine = `<p class="vault-muted vault-hint" data-recipient>Looking up the recipient…</p>`;
    else if (look.state === "error") lookLine = `<p class="vault-error" data-recipient role="alert">${esc(look.error)}</p>`;
    else if (look.state === "ready") {
      const via = look.via ? `<p class="vault-muted vault-hint" data-resolved>Wallet ${esc(short(look.via))} is registered with identity ${idCode(look.id, 0)}.</p>` : "";
      const keyLine = look.kemKey
        ? `<p class="vault-muted vault-hint" data-recipient>Inbox key published, version ${esc(String(look.version))}. Only this identity can read what you send.</p>`
        : `<p class="vault-error" data-recipient role="alert">${esc(noKeyText(look.version))}</p>`;
      lookLine = via + keyLine;
    }
    const bytes = byteLength(w.text);
    const over = bytes > MAX_TEXT;
    const sign = signing();
    const busy = w.busy || !!S.op;
    const blocked = look.state === "ready" && !look.kemKey;
    const size = sizeOf(bytes, sign);
    const sender = wallet.address ? `your wallet ${addrLink(wallet.address, false)}` : "the wallet that sends it";
    const publicNote =
      `<p class="vault-note" data-public><strong>Public once sent:</strong> ${sender}, the recipient’s identity, the time, and the size (about ${esc(num(size))} bytes, which shows roughly how long the text is). ` +
      `<strong>Encrypted:</strong> the text${sign ? " and your identity, which signs it" : ""}. Only the recipient’s key can read it.</p>`;
    const button = wallet.address
      ? `<button type="submit" class="vault-primary"${disabled(busy || over || blocked || !w.text.trim() || !w.to.trim())}>${w.busy ? "Sending…" : sign ? "Sign, encrypt and send" : "Encrypt and send"}</button>`
      : `<button type="button" class="vault-primary" data-wallet-connect="">Connect Wallet <span aria-hidden="true">↗</span></button>`;
    return (
      `<form class="vault-operation-form" data-form="write" novalidate>` +
      `<label>Recipient<input name="to" value="${esc(w.to)}" placeholder="veriq:v1:ml-dsa-44:… or a wallet 0x…" autocomplete="off" spellcheck="false"></label>` +
      lookLine +
      `<label>Message<textarea name="text" rows="6" spellcheck="true" autocomplete="off" placeholder="Write your message">${esc(w.text)}</textarea></label>` +
      `<p class="msg-counter" data-counter data-over="${over}" aria-live="polite">${esc(`${num(bytes)} / ${num(MAX_TEXT)} bytes (UTF-8)`)}${over ? " · too long" : ""}</p>` +
      `<label class="msg-check"><input type="checkbox" name="sign"${sign ? " checked" : ""}${disabled(!S.key)}> Sign it with my identity (the frame shows the text first)</label>` +
      (S.key ? "" : `<p class="vault-muted vault-hint">Unlock your identity above to sign. Without a signature the recipient sees only your wallet address.</p>`) +
      publicNote +
      `<div class="vault-actions">${button}</div>` +
      flowHtml(w) +
      `</form>`
    );
  }

  function sentHtml() {
    const s = S.sent;
    let body;
    if (!live()) body = notLive();
    else if (!S.account) body = `<p class="vault-muted">Connect a wallet to see the messages it sent.</p>`;
    else if (s.error) body = `<p class="vault-error" role="alert">${esc(s.error)}</p>`;
    else if (!s.items) body = `<p class="vault-muted">Reading the inbox contract’s log…</p>`;
    else if (!s.items.length) body = `<p class="vault-muted" data-sent-count>This wallet has sent no messages.</p>`;
    else {
      const shown = s.items.slice(0, SENT_ROWS);
      body =
        `<p class="vault-muted" data-sent-count>${esc(plural(s.items.length, "message", "messages"))} sent from ${addrLink(S.account, false)}. Each is readable only by its recipient: not by this page, and not by your wallet.</p>` +
        `<ol class="vault-events msg-sent-list">` +
        shown
          .map((m) => {
            const t = blockTimes.get(m.block);
            return (
              `<li data-id="${m.id}"><span class="vault-event-kind">#${m.id}</span>` +
              `<span>To ${idCode(m.to)}</span>` +
              `<span>${esc(num(m.size))} bytes</span>` +
              `<time title="Block ${m.block}"${t ? ` datetime="${new Date(t * 1000).toISOString()}"` : ""}>${t ? esc(fmtTime(t)) : `Block ${m.block}`}</time>` +
              `${txLink(m.hash, "Tx ↗")}</li>`
            );
          })
          .join("") +
        `</ol>` +
        (s.items.length > shown.length ? `<p class="vault-muted">Showing the latest ${shown.length} of ${s.items.length}.</p>` : "");
    }
    const head = `<div class="vault-panel-head"><h2 id="msg-sent-title">Sent</h2>${S.account && live() ? `<button type="button" data-action="sent-refresh"${disabled(s.loading)}>${s.loading ? "Reading…" : "Refresh"}</button>` : ""}</div>`;
    return `${head}<div class="vault-panel-body">${body}</div>`;
  }

  const el = {
    fact: main.querySelector('[data-fact="status"]'),
    contract: main.querySelector(".msg-contract"),
    session: main.querySelector(".msg-session"),
    key: main.querySelector(".msg-key"),
    inboxHead: main.querySelector(".msg-inbox-head"),
    inboxBody: main.querySelector(".msg-inbox-body"),
    write: main.querySelector(".msg-write .vault-panel-body"),
    sent: main.querySelector(".msg-sent"),
  };
  function update() {
    if (el.fact) el.fact.textContent = STATUS_TEXT[S.chain.state];
    if (el.contract) morph(el.contract, contractHtml());
    if (el.session) morph(el.session, sessionHtml());
    if (el.key) morph(el.key, keyHtml());
    if (el.inboxHead) morph(el.inboxHead, inboxHeadHtml());
    if (el.inboxBody) morph(el.inboxBody, inboxBodyHtml());
    renderList();
    if (el.write) morph(el.write, writeHtml());
    if (el.sent) morph(el.sent, sentHtml());
    syncFields();
  }
  // morph() patches attributes, which no longer move a field the user has edited. Fields mirror the state on
  // every input event, so pushing the state back only changes what the code reset.
  function syncFields() {
    const form = main.querySelector('form[data-form="write"]');
    if (!form) return;
    const to = form.querySelector('[name="to"]');
    const text = form.querySelector('[name="text"]');
    const sign = form.querySelector('[name="sign"]');
    if (to && to.value !== S.w.to) to.value = S.w.to;
    if (text && text.value !== S.w.text) text.value = S.w.text;
    if (sign) sign.checked = signing();
  }

  /* ---------- Events ---------- */
  main.addEventListener("click", (e) => {
    const button = e.target.closest("[data-action]");
    const action = button?.dataset.action;
    if (!action) return;
    if (action === "recheck") checkChain();
    else if (action === "lock") lock("");
    else if (action === "unlock") unlock(S.backup, "device");
    else if (action === "file") fileInput?.click();
    else if (action === "switch") wallet.ensureChain().catch((err) => ((S.notice = err.message), update()));
    else if (action === "key-refresh") refreshKey();
    else if (action === "publish") publishKey(false);
    else if (action === "take-down") publishKey(true);
    else if (action === "inbox-refresh") {
      refreshInbox();
      refreshKey();
    } else if (action === "sent-refresh") refreshSent();
  });
  main.addEventListener("submit", (e) => {
    const form = e.target.closest("form[data-form]");
    if (!form) return;
    e.preventDefault();
    if (form.dataset.form === "write") sendMessage();
  });
  main.addEventListener("input", (e) => {
    const t = e.target;
    if (t.closest("form[data-form]")?.dataset.form !== "write") return;
    const w = S.w;
    if (t.name === "to") {
      w.to = t.value;
      w.look = { state: "idle" };
      lookupSoon();
    } else if (t.name === "text") w.text = t.value;
    else if (t.name === "sign") w.sign = t.checked;
    // The next edit starts a new message: the last send's steps, error or result go.
    if (!w.busy) Object.assign(w, { steps: [], at: -1, failed: false, error: "", note: "", hash: "", result: null });
    update();
  });

  /* ---------- Wallet connection ---------- */
  function onWallet() {
    const account = wallet.address || null;
    if (account !== S.account) {
      // The identity saved for the previous wallet locks with it; one opened from a file stays open.
      if (S.key?.source === "device" || (S.unlock.busy && S.unlock.source === "device")) lock("");
      S.account = account;
      S.backup = null;
      S.storage = account ? "loading" : "idle";
      S.storageError = "";
      S.unlock.error = "";
      for (const f of [S.pub, S.w]) if (!f.busy) Object.assign(f, { steps: [], at: -1, failed: false, error: "", note: "", result: null });
      S.sent = { loading: false, error: "", items: null };
      if (account) loadBackup();
      refreshKey();
      refreshSent();
    }
    update();
  }
  wallet.on(onWallet);
  window.addEventListener("pagehide", () => lock(""));

  onWallet();
  checkChain();
})();
