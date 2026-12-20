/* Verify page: prove possession of a Veriq identity key (ML-DSA-44) on Robinhood Chain, or check a
   public proof. Proofs follow contracts/PROTOCOL.md: the key signs a Veriq.Proof digest, the
   connected wallet sends registry.publishProof, and the registry verifies and records it on-chain. */
(() => {
  "use strict";
  const Site = window.Site;
  const { esc, validAddress, morph, wallet, EVM } = Site;
  const SITE = window.SITE || {};
  const V = window.Veriq;

  const main = document.querySelector("main.verify-page");
  if (!main) return;
  const modeButtons = [...main.querySelectorAll(".verify-modes button")];
  const grid = main.querySelector(".verify-grid");

  if (!V?.pq || !V.digests) {
    grid.innerHTML = `<div class="verify-column"><section class="verify-frame"><header class="verify-panel-head"><h2>Verify</h2></header><div class="verify-card-body"><p class="verify-notice" role="alert">The verification library did not load. Reload the page to try again.</p></div></section></div>`;
    return;
  }

  /* ---------- Protocol constants ---------- */
  const CHAIN = EVM.name;
  const CHAIN_ID = Number(EVM.chainId);
  const CURRENCY = EVM.currency || "ETH";
  const REGISTRY = (V.deployments?.contracts?.registry?.address || "").toLowerCase() || null;
  const WINDOW = 300; // seconds a challenge stays valid
  const MARGIN = 15; // seconds kept in hand for the transaction to be mined
  const MAX_FILE = 16384;
  const PUBLIC_KEY_BYTES = 1312;
  const SIGNATURE_BYTES = 2420;
  const IDENTITY_RE = V.IDENTITY_RE;
  const HASH_RE = /^0x[0-9a-f]{64}$/;
  const DB_NAME = "veriq-identity-v1";
  const STORE = "encrypted-identities";
  const SESSION_MS = 15 * 60 * 1000;
  const LOG_WINDOWS = 3; // event searches cover about 30M recent blocks
  const PROOF_TYPE = V.digests.types.proof;
  const ERRORS = Object.fromEntries(
    ["InvalidSignature()", "NotRegistered()", "IdentityInUse()", "Expired()", "BadWindow()", "TransferFailed()"].map((s) => ["0x" + V.toHex(V.keccak(s).subarray(0, 4)), s.slice(0, -2)]),
  );

  /* ---------- Small helpers ---------- */
  const now = () => Math.floor(Date.now() / 1000);
  const hex = (b) => V.toHex(b);
  const strip = (h) => String(h).replace(/^0x/i, "").toLowerCase();
  const isHexOf = (v, bytes) => typeof v === "string" && v.replace(/^0x/i, "").length === bytes * 2 && /^(0x)?[0-9a-f]+$/i.test(v);
  const isObject = (v) => !!(v && typeof v === "object" && !Array.isArray(v));
  const short = (s, a = 10, b = 6) => (s && s.length > a + b + 1 ? `${s.slice(0, a)}…${s.slice(-b)}` : s || "");
  const shortId = (id) => (id ? `${V.PREFIX}${strip(id.startsWith(V.PREFIX) ? id.slice(V.PREFIX.length) : id).slice(0, 8)}…` : "");
  const dateOf = (sec) => {
    const d = new Date(Number(sec) * 1000);
    return Number.isFinite(d.getTime()) ? d : null;
  };
  const when = (sec) => (dateOf(sec) ? window.Site.when(dateOf(sec), "full") : `Unix time ${sec}`);
  const clock = (sec) => (dateOf(sec) ? window.Site.when(dateOf(sec), "seconds") : `Unix time ${sec}`);
  const timeTag = (sec) => (dateOf(sec) ? `<time datetime="${dateOf(sec).toISOString()}">${esc(when(sec))}</time>` : esc(when(sec)));
  const plural = (n, one, many = one + "s") => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
  const idOf = (address) => V.identityId(address).toLowerCase();
  const proofDigest = (c) => "0x" + hex(V.digests.proof({ chainId: c.chainId, registry: c.registry, wallet: c.wallet, identity: c.identityId ?? idOf(c.identity), nonce: c.nonce, issuedAt: c.issuedAt, expiresAt: c.expiresAt }));
  const sleep = (ms, signal) =>
    new Promise((res, rej) => {
      const t = setTimeout(res, ms);
      signal?.addEventListener("abort", () => (clearTimeout(t), rej(signal.reason)), { once: true });
    });
  function anySignal(signals) {
    if (AbortSignal.any) return AbortSignal.any(signals);
    const c = new AbortController();
    signals.forEach((s) => (s.aborted ? c.abort(s.reason) : s.addEventListener("abort", () => c.abort(s.reason), { once: true })));
    return c.signal;
  }
  const timeoutSignal = (ms) =>
    AbortSignal.timeout
      ? AbortSignal.timeout(ms)
      : (() => {
          const c = new AbortController();
          setTimeout(() => c.abort(new DOMException("Timed out", "TimeoutError")), ms);
          return c.signal;
        })();
  // Resolves with `promise`, or rejects as soon as `signal` aborts (the promise itself keeps running).
  const raced = (promise, signal) =>
    new Promise((resolve, reject) => {
      if (signal.aborted) return reject(signal.reason);
      const stop = () => reject(signal.reason);
      signal.addEventListener("abort", stop, { once: true });
      promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
    });

  class VerifyError extends Error {
    constructor(verdict, message) {
      super(message);
      this.verdict = verdict;
    }
  }
  class NotDeployed extends Error {
    constructor() {
      super(`The ${SITE.short || "Veriq"} contracts are not deployed on ${CHAIN} yet.`);
    }
  }
  // Turns RPC, wallet and contract errors into one plain sentence.
  function plain(err, fallback = "Something went wrong. Try again.") {
    if (err instanceof NotDeployed || err instanceof VerifyError) return err.message;
    const text = String(err?.message || "");
    if (err?.name === "TimeoutError") return `${CHAIN} did not answer in time. Try again.`;
    if (err instanceof TypeError || /Failed to fetch|NetworkError|Load failed/i.test(text)) return `Could not reach ${CHAIN}. Check your connection and try again.`;
    const status = text.match(/RPC \S+ failed \((\d+)\)/);
    if (status) return `The ${CHAIN} RPC is not answering (HTTP ${status[1]}). Try again later.`;
    if (/insufficient funds/i.test(text)) return `Not enough ${CURRENCY} on ${CHAIN} to pay the network fee.`;
    const sel = text.match(/0x[0-9a-f]{8}\b/i);
    if (sel && ERRORS[sel[0].toLowerCase()]) return contractError(ERRORS[sel[0].toLowerCase()]);
    for (const name of Object.values(ERRORS)) if (text.includes(name)) return contractError(name);
    return text && text.length < 220 ? text : fallback;
  }
  function contractError(name) {
    return (
      {
        InvalidSignature: "The registry rejected the signature. Request a fresh challenge and sign again.",
        NotRegistered: "This wallet has no registered identity.",
        Expired: "The challenge expired before the transaction was mined. Request a fresh challenge.",
        BadWindow: "The registry refused the time window. Check that this device's clock is correct, then request a fresh challenge.",
      }[name] || `The registry refused the transaction (${name}).`
    );
  }

  function download(data, name) {
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2) + "\n"], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const proofName = (p) => `${SITE.handle || "veriq"}-proof-${p.wallet.slice(2, 10)}-${p.nonce}.json`;
  // Links to a result keep the network (?network=testnet on the testnet), so a shared link shows the same result.
  const sharePath = (w, nonce) => Site.withNetwork(`/verify/?${new URLSearchParams(nonce == null ? { wallet: w } : { wallet: w, nonce: String(nonce) })}`);
  const identityPath = (identity) => Site.withNetwork(`/verify/?identity=${identity}`);

  /* ---------- Deployment status ---------- */
  const chain = { state: REGISTRY ? "checking" : "missing", error: "", promise: null };
  function checkDeployment(force = false) {
    if (!REGISTRY) return Promise.resolve((chain.state = "missing"));
    if (chain.promise && !force && chain.state !== "error") return chain.promise;
    chain.state = "checking";
    chain.promise = V.status(timeoutSignal(15000)).then(
      (s) => (chain.state = s.registry ? "ready" : "missing"),
      (err) => {
        chain.error = plain(err);
        return (chain.state = "error");
      },
    );
    chain.promise.then(() => changed());
    return chain.promise;
  }
  async function requireRegistry() {
    let s = await checkDeployment();
    if (s === "error") s = await checkDeployment(true);
    if (s === "missing") throw new NotDeployed();
    if (s === "error") throw new Error(chain.error);
  }
  const deployLink = { href: "/deploy", text: "Deploy page ↗" };

  /* ---------- Chain reads beyond core.js ---------- */
  async function waitReceipt(hash, { signal, timeout = 180e3, onPoll } = {}) {
    const until = Date.now() + timeout;
    for (let i = 0; ; i++) {
      signal?.throwIfAborted();
      const r = await Site.rpc("eth_getTransactionReceipt", [hash], signal).catch((e) => {
        if (signal?.aborted) throw e;
        return null;
      });
      if (r) return r;
      if (Date.now() > until) throw new Error("The transaction is still pending. Check it on the explorer; the proof appears once it is mined.");
      onPoll?.(i);
      await sleep(Math.min(600 + i * 200, 2000), signal);
    }
  }
  const blockTime = async (number, signal) => Number.parseInt((await Site.rpc("eth_getBlockByNumber", [number, false], signal))?.timestamp ?? "0x0", 16);

  // ProofPublished events of a wallet, keyed by nonce: { identity, digest, signature, tx }.
  async function proofEvents(w, signal) {
    const list = await V.logs(REGISTRY, V.EVENTS.ProofPublished, [V.topicAddress(w)], { signal, windows: LOG_WINDOWS });
    const out = new Map();
    for (const log of list) {
      if (String(log.address).toLowerCase() !== REGISTRY) continue;
      try {
        const [nonce, digest, signature] = V.decode(["uint256", "bytes32", "bytes"], log.data);
        out.set(nonce.toString(), { identity: String(log.topics[2]).toLowerCase(), digest: digest.toLowerCase(), signature, tx: log.transactionHash });
      } catch {}
    }
    return out;
  }

  // The registry stores each proof under its nonce (proofOf), with the identity it was made for.
  // `match` decides whether the stored record is the one being looked for.
  async function findRecord(w, nonce, count, match, signal) {
    if (!count) return null;
    const r = await V.registry.proofOf(w, BigInt(nonce), signal);
    return r && match(r) ? { ...r, nonce: String(r.nonce), identityId: r.identity.toLowerCase() } : null;
  }
  const digestMatch = (digest) => (r) => r.digest.toLowerCase() === digest;

  // Public key of an identity that is no longer current, from the register() or rotate() call that bound it.
  const BINDING_CALLS = [
    [V.calldata("register(bytes,bytes)").slice(0, 10), ["bytes", "bytes"]],
    [V.calldata("rotate(bytes,bytes,uint64,bytes)").slice(0, 10), ["bytes", "bytes", "uint64", "bytes"]],
  ];
  async function registeredKey(w, identityId, signal) {
    const logs = await V.logs(REGISTRY, V.EVENTS.IdentityRegistered, [V.topicAddress(w), identityId], { signal, windows: LOG_WINDOWS });
    for (const log of logs) {
      const tx = await Site.rpc("eth_getTransactionByHash", [log.transactionHash], signal);
      const input = String(tx?.input || "");
      const call = BINDING_CALLS.find(([selector]) => input.startsWith(selector));
      if (!call) continue;
      try {
        const [pk] = V.decode(call[1], input.slice(10));
        if ("0x" + hex(V.commitment(pk)) === identityId) return pk;
      } catch {}
    }
    return null;
  }

  async function recentProofs(w, count, signal) {
    if (!count) return [];
    const start = Math.max(0, count - 5);
    const list = await V.registry.proofsOf(w, start, count - start, signal);
    return list.map((r, i) => ({ ...r, index: start + i, nonce: String(r.nonce) })).reverse();
  }

  /* ---------- Local identity storage (written by the Identity page) ---------- */
  function parseBackup(raw, owner) {
    let d = raw;
    if (typeof raw === "string") {
      if (raw.length > 20000) throw new Error("The saved identity is larger than a backup.");
      try {
        d = JSON.parse(raw);
      } catch {
        throw new Error("The saved identity is not valid JSON.");
      }
    }
    const e = d?.identity;
    if (
      d?.version !== 1 ||
      !isObject(e) ||
      typeof e.address !== "string" ||
      !IDENTITY_RE.test(e.address) ||
      !isHexOf(e.publicKey, PUBLIC_KEY_BYTES) ||
      typeof e.wallet !== "string" ||
      validAddress(e.wallet) !== e.wallet.toLowerCase() ||
      typeof e.createdAt !== "string" ||
      !isHexOf(d.salt, 16) ||
      !isHexOf(d.iv, 12) ||
      !isHexOf(d.ciphertext, 48)
    )
      throw new Error(`The identity saved for this wallet is not a supported ${SITE.short || "Veriq"} backup.`);
    if (e.wallet.toLowerCase() !== owner) throw new Error("The identity saved under this wallet names a different wallet.");
    // The strings are kept exactly as stored: they are the AES-GCM additional data.
    return { identity: { address: e.address, publicKey: e.publicKey, wallet: e.wallet, createdAt: e.createdAt }, salt: d.salt, iv: d.iv, ciphertext: d.ciphertext };
  }
  // Reads the backup for `owner`. Never creates the database: that is the Identity page's job.
  function readBackup(owner) {
    return new Promise((resolve, reject) => {
      let req;
      try {
        req = indexedDB.open(DB_NAME);
      } catch {
        return reject(new Error("This browser blocks local storage, so no saved identity can be read."));
      }
      let fresh = false;
      req.onupgradeneeded = () => {
        fresh = true;
        req.transaction.abort();
      };
      req.onerror = (e) => {
        e.preventDefault?.();
        if (fresh) resolve(null);
        else reject(new Error("This browser blocks local storage, so no saved identity can be read."));
      };
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) {
          db.close();
          return resolve(null);
        }
        const get = db.transaction(STORE).objectStore(STORE).get(owner);
        get.onsuccess = () => {
          db.close();
          try {
            resolve(get.result == null ? null : parseBackup(get.result, owner));
          } catch (err) {
            reject(err);
          }
        };
        get.onerror = () => {
          db.close();
          reject(new Error("The saved identity could not be read."));
        };
      };
    });
  }
  const aad = (i) => V.utf8(JSON.stringify(["Veriq Identity Vault v1", i.wallet, i.address, i.publicKey, i.createdAt]));
  async function unlockBackup(b, passphrase) {
    const secret = V.utf8(passphrase);
    let seed;
    try {
      const base = await crypto.subtle.importKey("raw", secret, "PBKDF2", false, ["deriveKey"]);
      const key = await crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: V.fromHex(b.salt), iterations: 600000 }, base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
      seed = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: V.fromHex(b.iv), additionalData: aad(b.identity) }, key, V.fromHex(b.ciphertext)));
    } catch {
      throw new Error("Wrong passphrase, or the saved backup was changed.");
    } finally {
      secret.fill(0);
    }
    if (seed.length !== 32) {
      seed.fill(0);
      throw new Error("The saved backup does not hold a 32-byte seed.");
    }
    const keys = V.pq.keygen(seed);
    seed.fill(0);
    if (hex(keys.publicKey) !== strip(b.identity.publicKey) || V.identityAddress(keys.publicKey) !== b.identity.address) {
      keys.secretKey.fill(0);
      throw new Error("The decrypted key does not match the saved public key and identity.");
    }
    return keys;
  }

  /* ---------- Shared markup ---------- */
  const TONE = {
    Valid: "good",
    Published: "good",
    Registered: "good",
    Unlocked: "good",
    Partial: "warn",
    Unavailable: "warn",
    "Not deployed": "warn",
    Invalid: "bad",
    Unsupported: "bad",
    Failed: "bad",
  };
  const frame = (title, note, body, attrs = "") => `<section class="verify-frame"${attrs}><header class="verify-panel-head"><h2>${esc(title)}</h2>${note}</header>${body}</section>`;
  const stateTag = (text, tone = TONE[text]) => `<span class="verify-state"${tone ? ` data-tone="${tone}"` : ""}>${esc(text)}</span>`;
  const linkHTML = (l) => (l ? ` <a class="verify-text" href="${esc(l.href)}"${/^https?:/.test(l.href) ? ' target="_blank" rel="noopener noreferrer"' : ""}>${esc(l.text)}</a>` : "");

  function matrix(fingerprint) {
    const chars = fingerprint ? fingerprint.match(/./g) : null;
    let rects = "";
    for (let d = 0; d < 96; d++) {
      const e = chars ? Number.parseInt(chars[d % chars.length], 16) : (11 * d + 3 * Math.floor(d / 24)) % 16;
      const opacity = chars ? (e + 3) / 19 : (e + 5) / 35;
      rects += `<rect x="${4 + (d % 24) * 21}" y="${4 + 21 * Math.floor(d / 24)}" width="17" height="17" opacity="${opacity}"></rect>`;
    }
    return `<svg class="verify-matrix" viewBox="0 0 512 88" aria-hidden="true">${rects}</svg>`;
  }

  const TRACE_STATE = { pass: "Passed", fail: "Failed", unknown: "Not checked", info: "Context", skip: "Not run" };
  function traceList(rows, fingerprint) {
    return `<ol class="verify-trace-list">${rows
      .map(
        (row, d) =>
          `<li style="animation-delay:${30 * Math.min(d, 12)}ms"><span class="verify-index" aria-hidden="true">${String(d + 1).padStart(2, "0")}</span><div><h3>${esc(row.name)}</h3><p>${esc(row.result)}${linkHTML(
            row.link,
          )}</p>${row.evidence ? `<details data-d="ev-${esc(row.name)}"><summary>Public evidence</summary><pre>${esc(row.evidence)}</pre></details>` : ""}${
            fingerprint && row.matrix ? matrix(fingerprint) : ""
          }</div><span class="verify-trace-state" data-state="${esc(row.state)}">${TRACE_STATE[row.state] ?? ""}</span></li>`,
      )
      .join("")}</ol>`;
  }
  function tracePanel({ rows = [], running = "", verdict = "", fingerprint = "", cancel = false }) {
    const label = running ? "Running" : verdict || (rows.length ? "In progress" : "Idle");
    let body = rows.length ? traceList(rows, fingerprint) : "";
    if (running)
      body += `<div class="verify-inflight" role="status"><i aria-hidden="true"></i><span>${esc(running)}</span>${
        cancel ? `<button class="verify-text" type="button" data-action="cancel">Stop waiting</button>` : ""
      }</div>`;
    if (!running && !rows.length) body += `<div class="verify-trace-idle">${matrix()}<p>Each check appears here as it runs.</p></div>`;
    if (rows.length && !running && verdict) body += `<div class="verify-card-body verify-trace-footer"><button class="verify-button" type="button" data-action="replay">Replay trace</button></div>`;
    return frame("Verification trace", stateTag(label, running ? undefined : TONE[verdict]), body);
  }

  // result: { verdict, title, scope, meta: [[label, html]], proof, share, tx, history, historyWallet, links }
  function resultCard(result, again) {
    let body = `<p>${esc(result.scope)}</p>`;
    if (result.note) body += `<p class="verify-notice">${esc(result.note)}</p>`;
    if (result.meta?.length) body += `<dl class="verify-meta">${result.meta.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${v}</dd></div>`).join("")}</dl>`;
    if (result.history) {
      body += `<div class="verify-history"><h3>Recent proofs</h3>${
        result.history.length
          ? `<ul>${result.history
              .map(
                (h) =>
                  `<li>${
                    h.nonce != null
                      ? `<button class="verify-text" type="button" data-action="lookup-record" data-wallet="${esc(result.historyWallet)}" data-nonce="${esc(h.nonce)}">Nonce ${esc(h.nonce)}</button>`
                      : `<span>Record ${h.index}</span>`
                  }<span>Published ${timeTag(h.publishedAt)}</span></li>`,
              )
              .join("")}</ul>`
          : "<p>No published proofs.</p>"
      }</div>`;
    }
    let actions = "";
    if (result.proof) actions += `<button class="verify-button${result.tone === "good" ? " verify-primary" : ""}" type="button" data-action="download">Download proof</button>`;
    if (result.share) actions += `<button class="verify-button" type="button" data-action="copy-link">Copy share link</button>`;
    if (result.tx) actions += `<a class="verify-button" href="${esc(Site.explorerUrl("tx", result.tx))}" target="_blank" rel="noopener noreferrer">View transaction ↗</a>`;
    for (const l of result.links || []) actions += `<a class="verify-button" href="${esc(l.href)}"${/^https?:/.test(l.href) ? ' target="_blank" rel="noopener noreferrer"' : ""}>${esc(l.text)}</a>`;
    if (again) actions += `<button class="verify-button" type="button" data-action="again">${esc(again)}</button>`;
    body += `<div class="verify-actions">${actions}</div>`;
    if (result.status) body += `<p role="status" class="verify-status">${esc(result.status)}</p>`;
    if (result.share) body += `<p class="verify-share">Share link: <a class="verify-text" href="${esc(result.share)}">${esc(Site.shareUrl(result.share) || result.share)}</a></p>`;
    if (result.proof) body += `<details data-d="proof-json"><summary>Proof file contents</summary><pre>${esc(JSON.stringify(result.proof, null, 2))}</pre></details>`;
    const tone = result.tone || TONE[result.verdict] || "muted";
    return `<section class="verify-frame verify-result" data-tone="${tone}" aria-label="Verification result"><div class="verify-panel-head"><h2>${esc(result.title)}</h2>${stateTag(
      result.verdict,
      tone,
    )}</div><div class="verify-card-body">${body}</div></section>`;
  }

  const proofMeta = (p, extra = {}) => {
    const meta = [
      ["Wallet", `<a class="verify-text" href="${esc(Site.explorerUrl("address", p.wallet))}" target="_blank" rel="noopener noreferrer">${esc(p.wallet)}</a>`],
      ["Identity", `<code>${esc(p.identity)}</code>`],
      ["Nonce", esc(p.nonce)],
      ["Issued", timeTag(p.issuedAt)],
      ["Expires", timeTag(p.expiresAt)],
    ];
    if (extra.publishedAt) meta.push(["Published", `${timeTag(extra.publishedAt)} <small>(block time)</small>`]);
    if (p.transaction) meta.push(["Transaction", `<a class="verify-text" href="${esc(Site.explorerUrl("tx", p.transaction))}" target="_blank" rel="noopener noreferrer">${esc(short(p.transaction, 12, 8))} ↗</a>`]);
    meta.push(["Registry", `<code>${esc(p.registry)}</code>`], ["Chain ID", esc(String(p.chainId))]);
    return meta;
  };

  async function copy(text, target) {
    try {
      await navigator.clipboard.writeText(text);
      target.status = "Copied.";
    } catch {
      target.status = "The clipboard is not available. Copy the link below instead.";
    }
    changed();
  }

  /* ---------- Identity signing session ---------- */
  // The unlocked ML-DSA-44 key lives only in this page's memory and is wiped when locked.
  const session = {
    keys: null,
    wallet: null,
    identity: null,
    timer: 0,
    notice: "",
    lock(notice = "") {
      clearTimeout(this.timer);
      this.keys?.secretKey.fill(0);
      this.keys = this.wallet = this.identity = null;
      this.notice = notice;
    },
    used: false, // a key was unlocked in this visit
    open(keys, w, identity) {
      this.lock();
      this.used = true;
      this.keys = keys;
      this.wallet = w;
      this.identity = identity;
      this.timer = setTimeout(() => {
        this.lock("The key was locked after 15 minutes. Unlock it again to continue.");
        if (prove) resetChallenge(prove);
        changed();
      }, SESSION_MS);
    },
  };
  window.addEventListener("pagehide", () => session.lock());
  // The key is wiped when the page is left. A page brought back from the back/forward cache would still show it unlocked.
  window.addEventListener("pageshow", (e) => {
    if (e.persisted && session.used) location.reload();
  });

  /* ---------- Prove Identity ---------- */
  let prove = null;

  function newProve() {
    const p = {
      address: wallet.address,
      storage: "loading", // loading | ready | unavailable
      storageError: "",
      backup: null,
      record: null,
      recordState: "idle", // idle | loading | ready | missing | error
      recordError: "",
      showPass: false,
      busy: "", // unlock / registry message
      notice: "",
      challenge: null,
      signature: null,
      trace: [],
      running: "",
      cancel: false,
      error: "",
      errorLink: null,
      result: null,
      status: "",
      op: null,
    };
    if (p.address) {
      readBackup(p.address).then(
        (b) => {
          if (prove !== p) return;
          p.backup = b;
          p.storage = "ready";
          if (session.wallet !== p.address || (b && session.identity !== b.identity.address)) session.lock();
          changed();
        },
        (err) => {
          if (prove !== p) return;
          p.storage = "unavailable";
          p.storageError = plain(err);
          changed();
        },
      );
      loadRecord(p);
    }
    return p;
  }
  const unlocked = (p) => !!(p?.backup && session.keys && session.wallet === p.address && session.identity === p.backup.identity.address);
  // "match" | "none" (no identity on-chain) | "other" (a different identity on-chain) | "" (unknown)
  const registryMatch = (p) =>
    p.recordState !== "ready" || !p.backup ? "" : !p.record.registered ? "none" : p.record.address === p.backup.identity.address ? "match" : "other";

  function loadRecord(p) {
    p.recordState = "loading";
    requireRegistry()
      .then(() => V.registry.identityOf(p.address, timeoutSignal(20000)))
      .then(
        (rec) => {
          if (prove !== p) return;
          p.record = rec;
          p.recordState = "ready";
          changed();
        },
        (err) => {
          if (prove !== p) return;
          p.recordState = err instanceof NotDeployed ? "missing" : "error";
          p.recordError = plain(err);
          changed();
        },
      );
  }

  // Runs one step at a time. Errors land next to the workflow and in the trace; spinners always stop.
  function step(p, running, fn, { cancel = false, timeout = 0 } = {}) {
    if (p.op) return;
    const controller = new AbortController();
    p.op = controller;
    p.running = running;
    p.cancel = cancel;
    p.error = "";
    p.errorLink = null;
    changed();
    const signal = timeout ? anySignal([controller.signal, timeoutSignal(timeout)]) : controller.signal;
    const set = (text, canCancel = p.cancel) => {
      if (p.op !== controller) return;
      p.running = text;
      p.cancel = canCancel;
      changed();
    };
    Promise.resolve()
      .then(() => fn(signal, set))
      .catch((err) => {
        if (prove !== p) return;
        if (controller.signal.aborted && controller.signal.reason?.stopped) {
          p.error = controller.signal.reason.message;
          return;
        }
        if (controller.signal.aborted) return;
        p.error = plain(err);
        p.errorLink = err?.link || (err instanceof NotDeployed ? deployLink : null);
        if (err?.row) p.trace.push(err.row);
      })
      .finally(() => {
        if (p.op === controller) {
          p.op = null;
          p.running = "";
          p.cancel = false;
          if (prove === p) changed();
        }
      });
  }
  const linked = (message, link) => Object.assign(new Error(message), { link });

  function unlock(p, passphrase) {
    if (!p.backup || p.op) return;
    step(p, "Deriving the key from your passphrase (PBKDF2, 600,000 rounds)", async (signal, set) => {
      session.notice = "";
      const keys = await unlockBackup(p.backup, passphrase);
      if (signal.aborted || prove !== p) return keys.secretKey.fill(0);
      session.open(keys, p.address, p.backup.identity.address);
      set("Checking the registry");
      resetChallenge(p);
      p.trace = [
        {
          name: "Identity key",
          result: "Unlocked on this device. The key pair re-derived from the seed matches the saved public key and identity.",
          state: "pass",
          matrix: true,
        },
      ];
      if (p.recordState !== "ready") {
        loadRecord(p);
      }
    });
  }

  function lockIdentity(p) {
    if (p.op) p.op.abort();
    p.op = null;
    p.running = "";
    resetChallenge(p);
    p.trace = [];
    p.error = "";
    session.lock();
    changed();
  }

  function resetChallenge(p) {
    p.challenge = null;
    p.signature = null;
    p.result = null;
    p.status = "";
    p.challengeStatus = "";
    p.tx = null;
    p.trace = p.trace.filter((r) => r.name === "Identity key");
  }

  function registryRow(rec) {
    return {
      name: "Registry record",
      result: `identityOf(${short(rec.wallet || prove?.address || "")}) names this identity. Next nonce ${rec.nonce}, ${plural(rec.proofCount, "published proof")}.`,
      state: "pass",
    };
  }

  function requestChallenge(p) {
    if (!unlocked(p)) return;
    step(
      p,
      "Reading your nonce from the registry",
      async (signal) => {
        await requireRegistry();
        const rec = await V.registry.identityOf(p.address, signal);
        if (prove !== p) return;
        p.record = rec;
        p.recordState = "ready";
        const identity = p.backup.identity.address;
        if (!rec.registered) throw linked("This wallet has no registered identity. Register it on the Identity page first.", { href: "/identity", text: "Identity page ↗" });
        if (rec.address !== identity) throw linked(`This wallet's registered identity is ${shortId(rec.address)}, not the one saved on this device.`, { href: "/identity", text: "Identity page ↗" });
        const issuedAt = now();
        const c = { chainId: CHAIN_ID, registry: REGISTRY, wallet: p.address, identity, identityId: rec.identity.toLowerCase(), nonce: rec.nonce.toString(), issuedAt, expiresAt: issuedAt + WINDOW };
        c.digest = proofDigest(c);
        resetChallenge(p);
        p.challenge = c;
        p.trace.push(
          { ...registryRow({ ...rec, wallet: p.address }) },
          {
            name: "Challenge",
            result: `Nonce ${c.nonce}, valid for five minutes, until ${clock(c.expiresAt)}.`,
            state: "info",
            evidence: challengeText(c),
          },
        );
        tick();
      },
      { timeout: 25000 },
    );
  }
  const challengeText = (c) =>
    `${PROOF_TYPE}\n\nchainId   ${c.chainId}\nregistry  ${c.registry}\nwallet    ${c.wallet}\nidentity  ${c.identityId}\nnonce     ${c.nonce}\nissuedAt  ${c.issuedAt}\nexpiresAt ${c.expiresAt}\n\ndigest    ${c.digest}`;
  const expired = (c) => !!c && now() >= c.expiresAt - MARGIN;

  function signChallenge(p) {
    const c = p.challenge;
    if (!unlocked(p) || !c || p.signature) return;
    if (expired(c)) {
      p.error = "This challenge has expired. Request a fresh one.";
      return changed();
    }
    step(p, "Signing with ML-DSA-44 on this device", async () => {
      await sleep(30); // let the status paint before the synchronous signing work
      const sig = V.pq.sign(V.fromHex(c.digest), session.keys.secretKey);
      if (prove !== p || p.challenge !== c) return;
      p.signature = sig;
      p.trace.push({ name: "ML-DSA-44 signature", result: `Signed on this device: ${sig.length.toLocaleString("en-US")} bytes over the challenge digest.`, state: "pass" });
    });
  }

  function publish(p) {
    const c = p.challenge;
    const signature = p.signature;
    if (!unlocked(p) || !c || !signature || p.result) return;
    const rows = p.trace;
    const drop = (name) => {
      const i = rows.findIndex((r) => r.name === name);
      if (i >= 0) rows.splice(i, 1);
    };
    ["Local verification", "Wallet network", "Transaction", "On-chain record"].forEach(drop);
    step(p, "Verifying the signature on this device", async (signal, set) => {
      // 1. Local checks: commitment and ML-DSA-44 signature.
      const pk = session.keys.publicKey;
      const commitOk = V.identityAddress(pk) === c.identity;
      const sigOk = V.pq.verify(signature, V.fromHex(c.digest), pk);
      rows.push({
        name: "Local verification",
        result: commitOk && sigOk ? "The signature verifies against your public key, and the key's SHA-256 commitment equals the identity." : "The signature did not verify on this device. Nothing was sent.",
        state: commitOk && sigOk ? "pass" : "fail",
      });
      changed();
      if (!commitOk || !sigOk) throw new Error("Local verification failed. Nothing was sent.");
      // 2. Freshness: the window is still open and the registry nonce has not moved.
      if (expired(c)) throw new Error("This challenge has expired. Request a fresh one.");
      await requireRegistry();
      const rec = await V.registry.identityOf(c.wallet, anySignal([signal, timeoutSignal(20000)]));
      if (rec.identity?.toLowerCase() !== c.identityId) throw new Error("The wallet's registered identity changed after this challenge was made. Request a fresh challenge.");
      if (rec.nonce.toString() !== c.nonce) throw new Error(`The wallet's nonce is now ${rec.nonce}: another proof or transfer used nonce ${c.nonce}. Request a fresh challenge.`);
      // 3. Wallet on the right chain, with something to pay the fee.
      if (!wallet.address || wallet.address !== c.wallet) throw new Error("Connect the wallet this challenge was made for.");
      if (!wallet.onChain) set(`Asking ${wallet.name || "your wallet"} to switch to ${CHAIN}`, true);
      await raced(wallet.ensureChain(), signal);
      rows.push({ name: "Wallet network", result: `${wallet.name || "Wallet"} is on ${CHAIN} (chain ID ${CHAIN_ID}).`, state: "pass" });
      changed();
      const balance = BigInt(await Site.rpc("eth_getBalance", [c.wallet, "latest"], anySignal([signal, timeoutSignal(20000)])));
      if (balance === 0n) throw new Error(`This wallet has no ${CURRENCY} on ${CHAIN} to pay the network fee.`);
      // 4. Send publishProof from the connected wallet and wait for it to be mined.
      set(`Confirm the transaction in ${wallet.name || "your wallet"}`, true);
      const data = V.registry.publishProofData(c.wallet, c.issuedAt, c.expiresAt, signature);
      let hash;
      try {
        hash = await raced(wallet.sendTransaction({ to: REGISTRY, data }), signal);
      } catch (err) {
        if (!signal.aborted) rows.push({ name: "Transaction", result: `Not sent. ${plain(err)}`, state: "fail" });
        throw err;
      }
      p.tx = hash;
      rows.push({ name: "Transaction", result: `Sent ${short(hash, 12, 8)}. Waiting for it to be mined.`, state: "info", link: { href: Site.explorerUrl("tx", hash), text: "Explorer ↗" } });
      set("Waiting for the transaction to be mined", true);
      const receipt = await waitReceipt(hash, { signal });
      const txRow = rows[rows.length - 1];
      if (receipt.status !== "0x1") {
        txRow.state = "fail";
        txRow.result = `Reverted in block ${Number.parseInt(receipt.blockNumber, 16)}.`;
        throw new Error(await whyReverted(c, receipt));
      }
      txRow.state = "pass";
      txRow.result = `Mined in block ${Number.parseInt(receipt.blockNumber, 16).toLocaleString("en-US")}: publishProof succeeded.`;
      changed();
      // 5. Read the record back from the registry.
      set("Reading the record back from the registry");
      const after = await V.registry.identityOf(c.wallet, signal);
      if (prove === p) {
        p.record = after;
        p.recordState = "ready";
      }
      const record = await findRecord(c.wallet, c.nonce, after.proofCount, digestMatch(c.digest), signal);
      rows.push(
        record
          ? { name: "On-chain record", result: `proofOf holds this digest, published ${when(record.publishedAt)} (block time).`, state: "pass" }
          : { name: "On-chain record", result: "The transaction succeeded, but the record could not be read back yet. Check the share link in a moment.", state: "unknown" },
      );
      const proof = {
        version: 1,
        type: "veriq.proof",
        chainId: c.chainId,
        registry: c.registry,
        wallet: c.wallet,
        identity: c.identity,
        nonce: c.nonce,
        issuedAt: c.issuedAt,
        expiresAt: c.expiresAt,
        publicKey: hex(pk),
        signature: hex(signature),
        transaction: hash,
      };
      p.result = {
        verdict: "Published",
        tone: "good",
        title: "Proof published",
        scope: `The registry verified your ML-DSA-44 signature on-chain and recorded it for ${short(c.wallet)} at nonce ${c.nonce}. Anyone can check it with the share link or the proof file.`,
        meta: proofMeta(proof, { publishedAt: record?.publishedAt }),
        proof,
        share: sharePath(c.wallet, c.nonce),
        tx: hash,
        fingerprint: c.identityId.slice(2),
      };
    }, { cancel: true });
  }

  // Explains a reverted publishProof from the chain state at the time.
  async function whyReverted(c, receipt) {
    try {
      const rec = await V.registry.identityOf(c.wallet);
      if (!rec.registered) return "The registry reverted the transaction: this wallet no longer has a registered identity.";
      if (rec.identity.toLowerCase() !== c.identityId) return "The registry reverted the transaction: the wallet's identity changed. Request a fresh challenge.";
      if (rec.nonce.toString() !== c.nonce) return `The registry reverted the transaction: nonce ${c.nonce} was used by another proof or transfer first. Request a fresh challenge.`;
      const t = await blockTime(receipt.blockNumber);
      if (t > c.expiresAt) return contractError("Expired");
      if (c.issuedAt > t + 600) return contractError("BadWindow");
    } catch {}
    return "The registry reverted the transaction. Request a fresh challenge and try again.";
  }

  function stepItem(index, title, done, children) {
    return `<li data-done="${done}"><span class="verify-step-index">${done ? '<span aria-hidden="true">✓</span><span class="sr-only">Complete</span>' : `<span class="sr-only">Stage </span>0${index}`}</span><div><h3>${esc(title)}</h3>${children}</div></li>`;
  }

  function deployNotice() {
    if (chain.state === "missing")
      return `<div class="verify-banner" role="status"><strong>Contracts not deployed yet</strong><p>The ${esc(SITE.short || "Veriq")} registry is not on ${esc(CHAIN)} yet, so proofs cannot be published. Proof files can still be checked offline in Verify Proof.</p><a class="verify-text" href="/deploy/">Deploy page ↗</a></div>`;
    if (chain.state === "error")
      return `<div class="verify-banner" role="status"><strong>${esc(CHAIN)} unreachable</strong><p>${esc(chain.error)}</p><button class="verify-text" type="button" data-action="recheck">Try again</button></div>`;
    return "";
  }

  function proveHTML(p) {
    const L = unlocked(p);
    const identity = p.backup?.identity;
    const c = p.challenge;
    const busy = !!p.op;
    const match = registryMatch(p);
    const deployed = chain.state === "ready";
    let s = deployNotice();
    if (!p.address) {
      s += `<p>Connect the wallet linked to your ${esc(SITE.short || "Veriq")} identity.</p><button class="verify-button verify-primary" type="button" data-wallet-connect>Connect Wallet <span aria-hidden="true">↗</span></button>`;
    } else if (p.storage === "loading") {
      s += `<p role="status">Looking for a saved identity on this device…</p>`;
    } else if (p.storage === "unavailable") {
      s += `<p class="verify-notice">${esc(p.storageError)}</p><a href="/identity/" class="verify-button">Identity page ↗</a>`;
    } else if (!identity) {
      const onChain = p.recordState === "ready" && p.record.registered;
      s += `<p>No identity for <code>${esc(short(p.address))}</code> is saved on this device.${
        p.recordState === "ready" ? (onChain ? " The wallet has a registered identity: restore its encrypted backup to sign with it." : " This wallet has no registered identity yet.") : ""
      }</p><a href="/identity/" class="verify-button verify-primary">${onChain ? "Restore identity" : "Create identity"} ↗</a>`;
    } else {
      s += `<code class="verify-id">${esc(identity.address)}</code>`;
      const status =
        p.recordState === "loading" || p.recordState === "idle"
          ? "Checking the registry…"
          : p.recordState === "missing"
            ? "Registry not deployed yet"
            : p.recordState === "error"
              ? `Registry unreachable: ${p.recordError}`
              : match === "match"
                ? `Registered to this wallet · nonce ${p.record.nonce} · ${plural(p.record.proofCount, "proof")}`
                : match === "none"
                  ? "Not registered on-chain"
                  : `This wallet has a different registered identity (${shortId(p.record.address)})`;
      s += `<p>ML-DSA-44 · ${esc(status)}</p>`;
      if (match === "none") s += `<p class="verify-notice">This wallet has no registered identity. Register it on the Identity page before proving.</p><a href="/identity/" class="verify-button">Register identity ↗</a>`;
      if (match === "other") s += `<p class="verify-notice">The identity saved here is not the one registered to this wallet. Restore the matching backup, or register this one again.</p><a href="/identity/" class="verify-button">Identity page ↗</a>`;
      if (p.recordState === "error") s += `<button class="verify-text" type="button" data-action="reload-record">Check the registry again</button>`;
      if (L) {
        s += `<button class="verify-text" type="button" data-action="lock">Lock key</button>`;
      } else {
        s += `<form class="verify-form" data-form="unlock"><label for="verify-passphrase">Identity passphrase</label><div class="verify-password"><input id="verify-passphrase" required="" maxlength="1024" name="passphrase" type="${
          p.showPass ? "text" : "password"
        }" autocomplete="current-password"><button type="button" class="verify-button" data-action="toggle-pass" aria-controls="verify-passphrase">${p.showPass ? "Hide" : "Show"}</button></div><button class="verify-button verify-primary" type="submit"${
          busy ? " disabled" : ""
        }>Unlock key</button></form>`;
      }
    }
    if (p.address && !wallet.onChain && wallet.address === p.address)
      s += `<p class="verify-notice">Your wallet is on another network. Publishing needs ${esc(CHAIN)}.</p><button class="verify-button" type="button" data-action="switch">Switch to ${esc(CHAIN)}</button>`;
    const notice = session.notice;
    if (notice) s += `<p class="verify-notice" role="status">${esc(notice)}</p>`;

    const late = expired(c);
    const challengeBlock = c
      ? `<div class="verify-challenge"><dl class="verify-meta">${[
          ["Wallet", c.wallet],
          ["Identity", c.identityId],
          ["Nonce", c.nonce],
          ["Issued at", `${c.issuedAt} (${clock(c.issuedAt)})`],
          ["Expires at", `${c.expiresAt} (${clock(c.expiresAt)})`],
          ["Chain ID", String(c.chainId)],
          ["Registry", c.registry],
          ["Digest", c.digest],
        ]
          .map(([k, v]) => `<div><dt>${k}</dt><dd><code>${esc(v)}</code></dd></div>`)
          .join("")}</dl>${
          p.result ? `<p class="verify-countdown">Published before the window closed.</p>` : `<p class="verify-countdown" data-countdown="${c.expiresAt}">${esc(countdown(c))}</p>`
        }<details data-d="typestring"><summary>What is signed</summary><p>ML-DSA-44 signs the 32-byte digest keccak256(abi.encode(TYPEHASH, chainId, registry, wallet, identity, nonce, issuedAt, expiresAt)), where TYPEHASH is the keccak256 of:</p><pre>${esc(
          PROOF_TYPE,
        )}</pre></details><button class="verify-text" type="button" data-action="copy-challenge">Copy challenge</button>${p.challengeStatus ? `<p role="status">${esc(p.challengeStatus)}</p>` : ""}</div>`
      : "";
    const errorBlock = p.error ? `<p class="verify-notice" role="alert">${esc(p.error)}${linkHTML(p.errorLink)}</p>` : "";
    const ready = L && deployed && match === "match";
    const published = !!p.result;
    const workflow =
      `<ol class="verify-workflow">` +
      stepItem(
        1,
        "Request challenge",
        !!c,
        `<p>Reads your wallet's nonce from the registry and opens a five-minute window.</p>${challengeBlock}<button type="button" class="verify-button${c ? "" : " verify-primary"}" data-action="challenge"${
          !ready || busy ? " disabled" : ""
        }>${c ? "Request fresh challenge" : "Request challenge"}</button>`,
      ) +
      stepItem(
        2,
        "Sign challenge",
        !!p.signature,
        `<p>Signs the challenge digest on this device with your ML-DSA-44 key.</p><button type="button" class="verify-button${c && !p.signature ? " verify-primary" : ""}" data-action="sign"${
          !L || !c || p.signature || late || busy ? " disabled" : ""
        }>Sign challenge</button>`,
      ) +
      stepItem(
        3,
        "Verify and publish",
        published,
        `<p>Checks the signature here, then sends it from your wallet. The registry verifies it again on-chain and records it.</p><button type="button" class="verify-button${
          p.signature && !published ? " verify-primary" : ""
        }" data-action="publish"${!L || !p.signature || published || late || busy ? " disabled" : ""}>Verify and publish</button>`,
      ) +
      `</ol>`;
    const left =
      frame("Prove Identity", stateTag(L ? "Unlocked" : identity ? "Locked" : "No key"), `<div class="verify-session">${s}</div>${workflow}${errorBlock ? `<div class="verify-card-body verify-step-error">${errorBlock}</div>` : ""}`) +
      (p.result ? resultCard({ ...p.result, status: p.status }, "Prove again") : "");
    const right = tracePanel({
      rows: L || p.result ? p.trace : [],
      running: p.running,
      cancel: p.cancel,
      verdict: p.result?.verdict || "",
      fingerprint: identity ? identity.address.slice(V.PREFIX.length) : "",
    });
    return `<div class="verify-column">${left}</div><div class="verify-column">${right}</div>`;
  }
  function countdown(c) {
    const left = c.expiresAt - now();
    if (left <= MARGIN) return "Expired. Request a fresh challenge.";
    return `Expires in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
  }
  // Updates the countdown text in place; re-renders once when the challenge runs out.
  let ticker = 0;
  function tick() {
    clearInterval(ticker);
    ticker = setInterval(() => {
      const c = prove?.challenge;
      if (!c || prove.result) return clearInterval(ticker);
      grid.querySelectorAll("[data-countdown]").forEach((el) => (el.textContent = countdown(c)));
      if (expired(c)) {
        clearInterval(ticker);
        changed();
      }
    }, 1000);
  }

  /* ---------- Verify Proof ---------- */
  const SOURCES = {
    json: "Proof file (JSON)",
    record: "Published proof (wallet and nonce)",
    wallet: "Wallet address",
    identity: "Identity address",
  };
  let verify = null;
  function newVerify(initial) {
    return {
      source: initial?.source ?? "json",
      values: { json: "", wallet: initial?.wallet ?? "", nonce: initial?.nonce ?? "", identity: initial?.identity ?? "" },
      rows: [],
      result: null,
      running: "",
      status: "",
      current: null,
      id: 0,
    };
  }

  function verifyHTML(v) {
    const val = v.values;
    let fields;
    if (v.source === "json")
      fields = `<label for="verify-json">Proof file contents</label><textarea id="verify-json" data-field="json" data-key="json" rows="7" maxlength="${MAX_FILE}" spellcheck="false" placeholder='{ "version": 1, "type": "veriq.proof", … }'></textarea><label class="verify-file">Open a proof file<input type="file" accept=".json,application/json"></label><p class="verify-hint">The file is checked in this browser. Nothing is uploaded.</p>`;
    else if (v.source === "record")
      fields = `<div class="verify-fields"><div><label for="verify-wallet">Wallet address</label><input id="verify-wallet" data-field="wallet" data-key="wallet" value="${esc(
        val.wallet,
      )}" maxlength="64" autocomplete="off" spellcheck="false" placeholder="0x…"></div><div><label for="verify-nonce">Nonce</label><input id="verify-nonce" data-field="nonce" data-key="nonce" value="${esc(
        val.nonce,
      )}" maxlength="20" inputmode="numeric" autocomplete="off" placeholder="0"></div></div>`;
    else if (v.source === "wallet")
      fields = `<label for="verify-wallet">Wallet address</label><input id="verify-wallet" data-field="wallet" data-key="wallet" value="${esc(val.wallet)}" maxlength="64" autocomplete="off" spellcheck="false" placeholder="0x…">`;
    else
      fields = `<label for="verify-identity">Identity address</label><input id="verify-identity" data-field="identity" data-key="identity" value="${esc(
        val.identity,
      )}" maxlength="100" autocomplete="off" spellcheck="false" placeholder="${esc(V.PREFIX)}…">`;
    const form =
      `<form class="verify-card-body verify-form" data-form="verify"><label for="verify-source">Check</label><select id="verify-source">${Object.entries(SOURCES)
        .map(([k, label]) => `<option value="${k}"${k === v.source ? " selected" : ""}>${esc(label)}</option>`)
        .join("")}</select>${fields}<div class="verify-actions"><button class="verify-button verify-primary" type="submit"${v.running ? " disabled" : ""}>${
        v.running ? "Checking…" : v.source === "json" ? "Verify proof" : "Look up"
      }</button>${v.source === "json" ? `<button class="verify-button" type="button" data-action="paste">Paste</button>` : ""}<button class="verify-button" type="button" data-action="clear">Clear</button></div>${
        v.status ? `<p role="status">${esc(v.status)}</p>` : ""
      }</form>`;
    const left =
      frame("Verify Proof", stateTag("No wallet needed", ""), (chain.state === "missing" ? `<div class="verify-session">${deployNotice()}</div>` : "") + form) +
      (v.result ? resultCard({ ...v.result, status: v.resultStatus }, "Verify another") : "");
    const right = tracePanel({ rows: v.rows, running: v.running, cancel: !!v.running, verdict: v.result?.verdict || "", fingerprint: v.result?.fingerprint || "" });
    return `<div class="verify-column">${left}</div><div class="verify-column">${right}</div>`;
  }

  function parseProofFile(text) {
    if (text.length > MAX_FILE) throw new VerifyError("Unsupported", "This is larger than a proof file (16 KiB at most).");
    let d;
    try {
      d = JSON.parse(text);
    } catch {
      throw new VerifyError("Invalid", "This is not valid JSON. Paste the full contents of a proof file.");
    }
    if (!isObject(d)) throw new VerifyError("Invalid", "A proof file is a JSON object.");
    const secret = (o) => isObject(o) && Object.entries(o).some(([k, x]) => /^(ciphertext|seed|secretkey|privatekey|passphrase|salt|iv|mnemonic)$/i.test(k) || secret(x));
    if (secret(d)) throw new VerifyError("Unsupported", "This looks like a private backup, not a proof file. Keep it on your device.");
    if (d.type !== "veriq.proof" || d.version !== 1) throw new VerifyError("Unsupported", 'Only version 1 proof files are supported ("type": "veriq.proof", "version": 1).');
    const bad = (field, what) => {
      throw new VerifyError("Invalid", `The "${field}" field ${what}.`);
    };
    if (!Number.isSafeInteger(d.chainId) || d.chainId <= 0) bad("chainId", "must be a positive integer");
    const registry = validAddress(d.registry) || bad("registry", "must be a 0x address");
    const w = validAddress(d.wallet) || bad("wallet", "must be a 0x address");
    const identity = typeof d.identity === "string" && IDENTITY_RE.test(d.identity.toLowerCase()) ? d.identity.toLowerCase() : bad("identity", `must be ${V.PREFIX} followed by 64 hex digits`);
    const nonce =
      typeof d.nonce === "string" && /^\d{1,78}$/.test(d.nonce) ? BigInt(d.nonce).toString() : Number.isSafeInteger(d.nonce) && d.nonce >= 0 ? String(d.nonce) : bad("nonce", "must be a whole number");
    for (const k of ["issuedAt", "expiresAt"]) if (!Number.isSafeInteger(d[k]) || d[k] < 0) bad(k, "must be a Unix time in seconds");
    if (d.expiresAt <= d.issuedAt) bad("expiresAt", "must be later than issuedAt");
    if (!isHexOf(d.publicKey, PUBLIC_KEY_BYTES)) bad("publicKey", "must be 1,312 bytes of hex");
    if (!isHexOf(d.signature, SIGNATURE_BYTES)) bad("signature", "must be 2,420 bytes of hex");
    let transaction = null;
    if (d.transaction != null && d.transaction !== "") transaction = typeof d.transaction === "string" && HASH_RE.test(d.transaction.toLowerCase()) ? d.transaction.toLowerCase() : bad("transaction", "must be a 0x transaction hash");
    return {
      version: 1,
      type: "veriq.proof",
      chainId: d.chainId,
      registry,
      wallet: w,
      identity,
      nonce,
      issuedAt: d.issuedAt,
      expiresAt: d.expiresAt,
      publicKey: strip(d.publicKey),
      signature: strip(d.signature),
      ...(transaction ? { transaction } : {}),
    };
  }

  // Registry status of a wallet relative to the identity a proof was made with.
  function statusRow(rec, identityId) {
    if (rec.registered && rec.identity.toLowerCase() === identityId) return { name: "Registry status", result: "The identity is still registered to this wallet.", state: "pass" };
    if (!rec.registered)
      return { name: "Registry status", result: "The wallet has revoked its identity since. Revocation does not invalidate a proof published before it.", state: "info" };
    return {
      name: "Registry status",
      result: `The wallet has replaced this identity with ${shortId(rec.address)}. A proof published before the change stays valid.`,
      state: "info",
    };
  }
  const statusSentence = (row) =>
    !row ? "" : row.state === "pass" ? " The identity is still registered to this wallet." : / revoked /.test(row.result) ? " The wallet has since revoked this identity; that does not undo this proof." : " The wallet has since replaced this identity; that does not undo this proof.";

  async function verifyFile(text, ctx) {
    const f = parseProofFile(text);
    const { step } = ctx;
    step({ name: "Proof file", result: `Version 1 proof for ${short(f.wallet)}, nonce ${f.nonce}, chain ID ${f.chainId}.`, state: "info" });
    const pk = V.fromHex(f.publicKey);
    const identityId = idOf(f.identity);
    const commitOk = V.identityAddress(pk) === f.identity;
    step({
      name: "Commitment",
      result: commitOk ? "SHA-256 of the public key equals the identity." : "The public key does not hash to this identity, so the file says nothing about this identity.",
      state: commitOk ? "pass" : "fail",
      evidence: `SHA-256("${V.PREFIX}" ‖ publicKey) = ${hex(V.commitment(pk))}\nidentity                    = ${f.identity.slice(V.PREFIX.length)}`,
      matrix: true,
    });
    const digest = proofDigest({ ...f, identityId });
    const sigOk = V.pq.verify(V.fromHex(f.signature), V.fromHex(digest), pk);
    step({
      name: "ML-DSA-44 signature",
      result: sigOk ? "Verifies over the proof digest, checked in this browser." : "Does not verify for this public key and challenge.",
      state: sigOk ? "pass" : "fail",
      evidence: challengeText({ ...f, identityId, digest }),
    });
    const base = { proof: f, fingerprint: identityId.slice(2), meta: proofMeta(f) };
    let onChain = "unknown";
    let record = null;
    let statusR = null;
    let txNote = "";
    let reason = "";
    // On-chain checks run only against this site's registry on this chain.
    if (f.chainId !== CHAIN_ID) {
      reason = `It names chain ID ${f.chainId}; this site checks ${CHAIN} (${CHAIN_ID}).`;
      step({ name: "On-chain record", result: reason, state: "fail" });
      onChain = "other";
    } else if (REGISTRY && f.registry !== REGISTRY) {
      reason = `It names registry ${short(f.registry)}; the ${SITE.short || "Veriq"} registry is ${short(REGISTRY)}.`;
      step({ name: "On-chain record", result: reason, state: "fail" });
      onChain = "other";
    } else {
      try {
        await requireRegistry();
        ctx.running("Looking up the on-chain record");
        const rec = await V.registry.identityOf(f.wallet, ctx.signal);
        record = await findRecord(f.wallet, f.nonce, rec.proofCount, digestMatch(digest), ctx.signal);
        if (record) {
          onChain = "found";
          step({
            name: "On-chain record",
            result: `proofOf(${short(f.wallet)}, ${f.nonce}) holds this digest, published ${when(record.publishedAt)} (block time), within the window.`,
            state: "pass",
          });
        } else {
          onChain = "none";
          step({
            name: "On-chain record",
            result: BigInt(f.nonce) >= rec.nonce ? `Not published: the wallet has not used nonce ${f.nonce} yet.` : `The registry holds no proof with this digest for this wallet.`,
            state: "fail",
          });
        }
        if (f.transaction) {
          ctx.running("Checking the transaction");
          const r = await Site.rpc("eth_getTransactionReceipt", [f.transaction], ctx.signal);
          const log = r?.logs?.find((l) => String(l.address).toLowerCase() === REGISTRY && l.topics?.[0] === V.topic(V.EVENTS.ProofPublished) && l.topics?.[1] === V.topicAddress(f.wallet));
          let ok = false;
          if (r?.status === "0x1" && log) {
            const [n, d] = V.decode(["uint256", "bytes32", "bytes"], log.data);
            ok = n.toString() === f.nonce && d.toLowerCase() === digest;
          }
          if (!ok) txNote = " The transaction hash in the file does not point to this proof.";
          step({
            name: "Transaction",
            result: ok ? `${short(f.transaction, 12, 8)} published this proof.` : !r ? "The transaction in the file was not found on this chain." : "The transaction in the file did not publish this proof.",
            state: ok ? "pass" : "fail",
            link: r ? { href: Site.explorerUrl("tx", f.transaction), text: "Explorer ↗" } : null,
          });
        }
        statusR = statusRow(rec, identityId);
        step(statusR);
      } catch (err) {
        if (ctx.signal.aborted) throw err;
        if (err instanceof NotDeployed) {
          onChain = "missing";
          step({ name: "On-chain record", result: "Registry not deployed yet. Only the offline checks ran.", state: "unknown", link: deployLink });
          step({ name: "Registry status", result: "Registry not deployed yet.", state: "skip" });
        } else {
          onChain = "error";
          reason = plain(err);
          step({ name: "On-chain record", result: `Not checked. ${reason}`, state: "unknown" });
        }
      }
    }
    if (record) base.meta = proofMeta(f, { publishedAt: record.publishedAt });
    if (!commitOk || !sigOk) {
      return {
        ...base,
        verdict: "Invalid",
        title: "Invalid proof",
        scope: !commitOk
          ? "The public key in this file does not match its identity. The file does not prove anything about this identity."
          : `The ML-DSA-44 signature in this file does not verify. The file does not prove possession of the key.${
              onChain === "found" ? " The registry does hold a published proof for this same challenge, but the signature in this file is not that one." : ""
            }`,
        proof: null,
      };
    }
    const who = `The holder of ${shortId(f.identity)} signed this challenge for ${short(f.wallet)} at nonce ${f.nonce}.`;
    if (onChain === "found")
      return {
        ...base,
        verdict: "Valid",
        title: statusR?.state === "pass" ? "Valid proof" : "Valid historical proof",
        scope: `${who} The registry verified and recorded it on ${when(record.publishedAt)}.${statusSentence(statusR)}`,
        note: txNote.trim() || "",
        share: sharePath(f.wallet, f.nonce),
        tx: f.transaction && !txNote ? f.transaction : null,
      };
    if (onChain === "missing")
      return {
        ...base,
        verdict: "Partial",
        title: "Signature valid, not checked on-chain",
        scope: `${who} The registry is not deployed yet, so nothing shows when it was signed or that it was published.`,
        links: [deployLink],
      };
    if (onChain === "error")
      return { ...base, verdict: "Partial", title: "Signature valid, chain not checked", scope: `${who} The on-chain record could not be checked: ${reason}` };
    if (onChain === "other")
      return { ...base, verdict: "Partial", title: "Signature valid, other registry", scope: `${who} ${reason} So it cannot be checked against the registry here.` };
    const open = now() < f.expiresAt;
    return {
      ...base,
      verdict: "Partial",
      title: "Signature valid, not published",
      scope: `${who} The registry has no record of it, so nothing shows when it was signed.${open ? ` It can still be published until ${when(f.expiresAt)}.` : " Its window has closed, so it can no longer be published."}`,
    };
  }

  async function verifyRecord(w, nonce, ctx) {
    const { step, signal } = ctx;
    await requireRegistry();
    ctx.running("Reading the registry");
    const [rec, events] = await Promise.all([V.registry.identityOf(w, signal), proofEvents(w, signal).catch(() => null)]);
    const ev = events?.get(nonce) || null;
    const record = await findRecord(w, nonce, rec.proofCount, () => true, signal);
    const identityId = record?.identityId || null;
    if (!record) {
      const unused = BigInt(nonce) >= rec.nonce;
      step({
        name: "On-chain record",
        result: unused ? `This wallet has not used nonce ${nonce} yet (next nonce ${rec.nonce}).` : `Nonce ${nonce} was used by another registry action (a registration, key rotation, revocation or attested transfer), not by a proof.`,
        state: "fail",
      });
      return {
        verdict: "Not found",
        title: "No proof at this nonce",
        scope: `${short(w)} has no published proof with nonce ${nonce}.`,
        meta: [["Wallet", esc(w)], ["Published proofs", esc(String(rec.proofCount))], ["Next nonce", esc(rec.nonce.toString())]],
        share: sharePath(w),
      };
    }
    step({ name: "On-chain record", result: `proofOf(${short(w)}, ${nonce}) holds a proof, published ${when(record.publishedAt)} (block time).`, state: "pass" });
    const identity = V.identityFromId(identityId);
    // Public key: the current one when the identity is still registered, else from its register() call.
    ctx.running("Reading the public key");
    let pk = null;
    if (rec.identity && rec.identity.toLowerCase() === identityId) pk = await V.registry.publicKeyOf(w, signal);
    else pk = await registeredKey(w, identityId, signal).catch(() => null);
    const commitOk = !!pk && V.identityAddress(pk) === identity;
    step(
      pk
        ? { name: "Commitment", result: commitOk ? "SHA-256 of the registered public key equals the identity." : "The public key does not hash to the identity.", state: commitOk ? "pass" : "fail", matrix: true }
        : { name: "Commitment", result: "The public key of this past identity was not found in recent history, so it was not re-checked.", state: "unknown" },
    );
    const proof = { chainId: CHAIN_ID, registry: REGISTRY, wallet: w, identity, identityId, nonce, issuedAt: record.issuedAt, expiresAt: record.expiresAt };
    const digest = proofDigest(proof);
    const digestOk = digest === record.digest.toLowerCase();
    step({
      name: "Record digest",
      result: digestOk ? "The stored digest matches this chain, registry, wallet, identity, nonce and time window." : "The stored digest does not match these fields.",
      state: digestOk ? "pass" : "fail",
      evidence: challengeText({ ...proof, digest }),
    });
    let sigOk = null;
    if (ev && pk) sigOk = V.pq.verify(ev.signature, V.fromHex(digest), pk);
    step(
      sigOk == null
        ? { name: "ML-DSA-44 signature", result: "The signature was not found in recent logs, so it was not re-checked here. The registry verified it when it was published.", state: "unknown" }
        : { name: "ML-DSA-44 signature", result: sigOk ? "The published signature verifies in this browser." : "The published signature does not verify.", state: sigOk ? "pass" : "fail" },
    );
    if (ev?.tx) step({ name: "Transaction", result: `Published in ${short(ev.tx, 12, 8)}.`, state: "info", link: { href: Site.explorerUrl("tx", ev.tx), text: "Explorer ↗" } });
    const statusR = statusRow(rec, identityId);
    step(statusR);
    const file = pk && ev ? { version: 1, type: "veriq.proof", ...proof, identityId: undefined, publicKey: hex(pk), signature: hex(ev.signature), transaction: ev.tx } : null;
    if (file) delete file.identityId;
    const shown = { ...proof, transaction: ev?.tx };
    const base = { meta: proofMeta(shown, { publishedAt: record.publishedAt }), fingerprint: identityId.slice(2), share: sharePath(w, nonce), proof: file, tx: ev?.tx || null };
    if (!digestOk || commitOk === false && pk || sigOk === false)
      return { ...base, verdict: "Invalid", title: "Record does not check out", scope: "The on-chain record does not match its own public data. Report this: the registry should never store such a record.", proof: null };
    const who = `The holder of ${shortId(identity)} proved possession of the key for ${short(w)} at nonce ${nonce}, recorded by the registry on ${when(record.publishedAt)}.`;
    if (sigOk && commitOk)
      return { ...base, verdict: "Valid", title: statusR.state === "pass" ? "Valid proof" : "Valid historical proof", scope: `${who}${statusSentence(statusR)}` };
    return {
      ...base,
      verdict: "Partial",
      title: "Recorded proof",
      scope: `${who} Not every part could be re-checked in this browser (see the trace); the registry verified the signature on-chain when it was published.${statusSentence(statusR)}`,
    };
  }

  async function walletReport(w, rec, ctx, prefix = []) {
    const { step, signal } = ctx;
    for (const r of prefix) step(r);
    const meta = [["Wallet", `<a class="verify-text" href="${esc(Site.explorerUrl("address", w))}" target="_blank" rel="noopener noreferrer">${esc(w)}</a>`]];
    let commitOk = null;
    if (rec.registered) {
      step({ name: "Registry record", result: `identityOf(${short(w)}) names ${shortId(rec.address)}, registered ${when(rec.registeredAt)}.`, state: "pass" });
      const pk = await V.registry.publicKeyOf(w, signal);
      commitOk = !!pk && V.identityAddress(pk) === rec.address;
      step({ name: "Commitment", result: commitOk ? "SHA-256 of the registered public key equals the identity." : "The registered public key does not hash to the identity.", state: commitOk ? "pass" : "fail", matrix: true });
      meta.push(["Identity", `<code>${esc(rec.address)}</code>`], ["Registered", `${timeTag(rec.registeredAt)} <small>(block time)</small>`]);
    } else {
      step({ name: "Registry record", result: `identityOf(${short(w)}) returns no identity.`, state: "info" });
      const revoked = await V.logs(REGISTRY, V.EVENTS.IdentityRevoked, [V.topicAddress(w)], { signal, windows: LOG_WINDOWS }).catch(() => []);
      if (revoked.length) step({ name: "History", result: `This wallet revoked ${shortId(V.identityFromId(revoked[0].topics[2]))}.`, state: "info" });
    }
    step({ name: "Proofs", result: `${plural(rec.proofCount, "published proof")}. Next nonce ${rec.nonce}.`, state: "info" });
    meta.push(["Published proofs", esc(String(rec.proofCount))], ["Next nonce", esc(rec.nonce.toString())]);
    const history = await recentProofs(w, rec.proofCount, signal);
    return { meta, history, historyWallet: w, commitOk, fingerprint: rec.identity ? rec.identity.slice(2) : "" };
  }

  async function lookupWallet(w, ctx) {
    await requireRegistry();
    ctx.running("Reading the registry");
    const rec = await V.registry.identityOf(w, ctx.signal);
    const r = await walletReport(w, rec, ctx);
    if (!rec.registered)
      return {
        ...r,
        verdict: "Not registered",
        title: "No registered identity",
        scope: `${short(w)} has no registered identity.${rec.proofCount ? " Its earlier proofs stay on record and remain valid." : ""}`,
        share: sharePath(w),
      };
    return {
      ...r,
      verdict: r.commitOk ? "Registered" : "Invalid",
      title: "Registered identity",
      scope: `${short(w)} is bound to ${shortId(rec.address)}. The binding was signed by both the wallet and the ML-DSA-44 key, and the registry verified it on-chain.`,
      share: sharePath(w),
      links: [{ href: identityPath(rec.address), text: "Identity link" }],
    };
  }

  async function lookupIdentity(identity, ctx) {
    await requireRegistry();
    ctx.running("Resolving the identity");
    const id = idOf(identity);
    const w = await V.registry.walletOf(id, ctx.signal);
    if (w) {
      const rec = await V.registry.identityOf(w, ctx.signal);
      const r = await walletReport(w, rec, ctx, [{ name: "Directory", result: `walletOf(identity) returns ${short(w)}.`, state: "pass" }]);
      return {
        ...r,
        verdict: r.commitOk ? "Registered" : "Invalid",
        title: "Registered identity",
        scope: `${shortId(identity)} is registered to ${short(w)}, with ${plural(rec.proofCount, "published proof")}.`,
        share: identityPath(identity),
        links: [{ href: sharePath(w), text: "Wallet link" }],
      };
    }
    ctx.step({ name: "Directory", result: "walletOf(identity) returns no wallet.", state: "info" });
    const past = await V.logs(REGISTRY, V.EVENTS.IdentityRegistered, [null, id], { signal: ctx.signal, windows: 3 }).catch(() => []);
    const prev = past.length ? "0x" + String(past[0].topics[1]).slice(26) : null;
    if (prev) ctx.step({ name: "History", result: `It was registered to ${short(prev)} and later revoked or replaced.`, state: "info" });
    return {
      verdict: "Not registered",
      title: "Identity not registered",
      scope: prev
        ? `${shortId(identity)} is no longer registered. It was bound to ${short(prev)}; proofs published while it was registered remain valid.`
        : `${shortId(identity)} is not registered to any wallet on ${CHAIN}.`,
      meta: [["Identity", `<code>${esc(identity)}</code>`], ...(prev ? [["Past wallet", `<code>${esc(prev)}</code>`]] : [])],
      share: identityPath(identity),
      links: prev ? [{ href: sharePath(prev), text: "Past wallet" }] : [],
      fingerprint: id.slice(2),
    };
  }

  // Validates the form for the current source and returns a lookup request, or sets a status.
  function request(v) {
    const val = v.values;
    if (v.source === "json") return val.json.trim() ? { source: "json", text: val.json.trim() } : { error: "Paste a proof file or open one." };
    if (v.source === "identity") {
      const id = val.identity.trim().toLowerCase();
      if (!id) return { error: "Enter an identity address." };
      return IDENTITY_RE.test(id) ? { source: "identity", identity: id } : { error: `An identity address is ${V.PREFIX} followed by 64 hex digits.` };
    }
    const w = validAddress(val.wallet);
    if (!val.wallet.trim()) return { error: "Enter a wallet address." };
    if (!w) return { error: Site.addressHint ? `Enter a ${Site.addressHint}.` : "Enter a 0x wallet address." };
    if (v.source === "wallet") return { source: "wallet", wallet: w };
    const n = val.nonce.trim();
    if (!/^\d{1,20}$/.test(n)) return { error: "Enter the proof's nonce, a whole number such as 0." };
    return { source: "record", wallet: w, nonce: BigInt(n).toString() };
  }
  const requestUrl = (r) =>
    r.source === "record" ? sharePath(r.wallet, r.nonce) : r.source === "wallet" ? sharePath(r.wallet) : r.source === "identity" ? identityPath(r.identity) : Site.withNetwork("/verify/?mode=proof");

  function lookup(v, req, { replace = true } = {}) {
    if (req.error) {
      v.status = req.error;
      return changed();
    }
    v.current?.controller.abort();
    const controller = new AbortController();
    const id = ++v.id;
    v.current = { controller };
    v.status = "";
    v.result = null;
    v.resultStatus = "";
    v.rows = [];
    v.running = req.source === "json" ? "Checking the proof file" : "Reading the registry";
    if (replace) window.history.replaceState(null, "", Site.href(requestUrl(req)));
    changed();
    const signal = anySignal([controller.signal, timeoutSignal(45000)]);
    const live = () => verify === v && v.id === id;
    const ctx = {
      signal,
      step(row) {
        if (!live()) return;
        v.rows.push(row);
        changed();
      },
      running(text) {
        if (!live()) return;
        v.running = text;
        changed();
      },
    };
    const job =
      req.source === "json"
        ? verifyFile(req.text, ctx)
        : req.source === "record"
          ? verifyRecord(req.wallet, req.nonce, ctx)
          : req.source === "wallet"
            ? lookupWallet(req.wallet, ctx)
            : lookupIdentity(req.identity, ctx);
    job
      .then((result) => {
        if (live()) v.result = result;
      })
      .catch((err) => {
        if (!live()) return;
        if (controller.signal.aborted) {
          v.rows.push({ name: "Stopped", result: "You stopped this check.", state: "skip" });
          v.result = { verdict: "Unavailable", title: "Check stopped", scope: "The check was stopped before it finished." };
          return;
        }
        if (err instanceof NotDeployed)
          v.result = {
            verdict: "Not deployed",
            title: "Registry not deployed yet",
            scope: `The ${SITE.short || "Veriq"} contracts are not on ${CHAIN} yet, so there are no on-chain records to look up. Proof files can still be checked offline.`,
            links: [deployLink],
          };
        else if (err instanceof VerifyError) {
          v.rows.push({ name: "Proof file", result: err.message, state: "fail" });
          v.result = { verdict: err.verdict, title: err.verdict === "Unsupported" ? "Unsupported file" : "Invalid proof file", scope: err.message };
        } else {
          const message = signal.aborted ? `${CHAIN} did not answer in time. Try again.` : plain(err);
          v.rows.push({ name: "Chain", result: message, state: "unknown" });
          v.result = { verdict: "Unavailable", title: "Could not check", scope: message };
        }
      })
      .finally(() => {
        if (!live()) return;
        v.current = null;
        v.running = "";
        changed();
      });
  }

  function resetVerify(v, source = v.source) {
    v.id++;
    v.current?.controller.abort();
    v.current = null;
    v.source = source;
    if (source === "json") v.values.json = "";
    v.running = "";
    v.status = "";
    v.result = null;
    v.rows = [];
    window.history.replaceState(null, "", Site.href(Site.withNetwork("/verify/?mode=proof")));
    changed();
  }

  async function loadFile(v, file) {
    if (!file) return;
    if (file.size > MAX_FILE) {
      v.status = "That file is larger than a proof file (16 KiB at most).";
      return changed();
    }
    const id = ++v.id;
    try {
      const text = await file.text();
      if (id !== v.id || verify !== v) return;
      v.source = "json";
      v.values.json = text;
      lookup(v, { source: "json", text: text.trim() });
    } catch {
      if (id !== v.id || verify !== v) return;
      v.status = "The file could not be read.";
      changed();
    }
  }

  /* ---------- Rendering ---------- */
  let mode = "prove";
  function syncModes() {
    modeButtons.forEach((b, i) => b.setAttribute("aria-pressed", String((i === 0 ? "prove" : "verify") === mode)));
  }

  function changed() {
    const html = mode === "prove" ? prove && proveHTML(prove) : verify && verifyHTML(verify);
    if (!html) return;
    // morph() resets attributes, so remember which <details> the reader opened.
    const open = new Set([...grid.querySelectorAll("details[data-d][open]")].map((d) => d.dataset.d));
    morph(grid, html);
    grid.querySelectorAll("details[data-d]").forEach((d) => open.has(d.dataset.d) && (d.open = true));
    if (mode === "verify") {
      const select = grid.querySelector("#verify-source");
      if (select && select.value !== verify.source) select.value = verify.source;
      grid.querySelectorAll("[data-field]").forEach((el) => {
        const value = verify.values[el.dataset.field] ?? "";
        if (el.value !== value) el.value = value;
      });
    }
  }

  function setMode(next, initial = null) {
    mode = next;
    syncModes();
    if (next === "prove" && (!prove || prove.address !== wallet.address)) prove = newProve();
    if (next === "verify" && (!verify || initial)) {
      verify?.current?.controller.abort();
      verify = newVerify(initial);
      if (initial) {
        const v = verify;
        setTimeout(() => verify === v && lookup(v, request(v), { replace: false }), 0);
      }
    }
    changed();
  }

  /* ---------- Events (delegated; morph keeps the nodes alive) ---------- */
  modeButtons.forEach((b, i) =>
    b.addEventListener("click", () => {
      const next = i === 0 ? "prove" : "verify";
      if (next === mode) return;
      setMode(next);
      window.history.replaceState(null, "", Site.href(Site.withNetwork(next === "verify" ? "/verify/?mode=proof" : "/verify/")));
    }),
  );

  function replay(btn) {
    const list = btn.closest(".verify-frame")?.querySelector(".verify-trace-list");
    if (!list) return;
    const clone = list.cloneNode(true);
    list.replaceWith(clone);
  }

  grid.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-action]");
    if (!btn || btn.disabled) return;
    const action = btn.dataset.action;
    if (action === "replay") return replay(btn);
    if (action === "recheck") return checkDeployment(true);
    const state = mode === "prove" ? prove : verify;
    if (!state) return;
    if (action === "cancel") {
      if (mode === "prove" && prove.op) {
        const reason = Object.assign(new Error("Stopped waiting. If you still approve the transaction in your wallet, it can publish the proof; check the share link or the explorer."), { stopped: true });
        if (prove.tx) reason.message = "Stopped waiting for the transaction. It may still be mined; check it on the explorer.";
        prove.op.abort(reason);
      } else verify.current?.controller.abort();
      return;
    }
    if (action === "download" && state.result?.proof) return download(state.result.proof, proofName(state.result.proof));
    if (action === "copy-link" && state.result?.share) {
      const target = mode === "prove" ? { set status(t) { prove.status = t; } } : { set status(t) { verify.resultStatus = t; } };
      return copy(Site.shareUrl(state.result.share) || state.result.share, target);
    }
    if (mode === "prove") {
      const p = prove;
      switch (action) {
        case "toggle-pass":
          p.showPass = !p.showPass;
          return changed();
        case "lock":
          return lockIdentity(p);
        case "reload-record":
          checkDeployment(true);
          loadRecord(p);
          return changed();
        case "switch":
          return wallet.ensureChain().catch((err) => {
            p.error = plain(err);
            changed();
          });
        case "challenge":
          return requestChallenge(p);
        case "sign":
          return signChallenge(p);
        case "publish":
          return publish(p);
        case "copy-challenge":
          return p.challenge && copy(challengeText(p.challenge), { set status(t) { p.challengeStatus = t; } });
        case "again":
          resetChallenge(p);
          p.trace = p.trace.filter((r) => r.name === "Identity key");
          return changed();
      }
      return;
    }
    const v = verify;
    switch (action) {
      case "paste": {
        const id = ++v.id;
        return navigator.clipboard
          .readText()
          .then((text) => {
            if (id !== v.id || verify !== v) return;
            v.values.json = text.slice(0, MAX_FILE);
            v.status = "";
            changed();
          })
          .catch(() => {
            if (id !== v.id || verify !== v) return;
            v.status = "The clipboard is not available. Paste into the field instead.";
            changed();
          });
      }
      case "clear":
        if (v.source === "json") v.values.json = "";
        else if (v.source === "identity") v.values.identity = "";
        else Object.assign(v.values, { wallet: "", nonce: "" });
        resetVerify(v);
        return grid.querySelector("[data-field]")?.focus();
      case "again":
        resetVerify(v);
        return grid.querySelector("[data-field]")?.focus();
      case "lookup-record":
        v.source = "record";
        v.values.wallet = btn.dataset.wallet;
        v.values.nonce = btn.dataset.nonce;
        lookup(v, request(v));
        return main.querySelector(".verify-grid")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  });

  grid.addEventListener("submit", (e) => {
    e.preventDefault();
    const form = e.target;
    if (form.dataset.form === "verify" && verify) {
      grid.querySelectorAll("[data-field]").forEach((el) => (verify.values[el.dataset.field] = el.value));
      return lookup(verify, request(verify));
    }
    if (form.dataset.form === "unlock" && prove) {
      const passphrase = String(new FormData(form).get("passphrase") ?? "");
      form.reset();
      prove.showPass = false;
      unlock(prove, passphrase);
    }
  });

  grid.addEventListener("input", (e) => {
    if (mode !== "verify" || !verify || !e.target.dataset.field) return;
    verify.values[e.target.dataset.field] = e.target.value;
  });

  grid.addEventListener("change", (e) => {
    if (mode !== "verify" || !verify) return;
    if (e.target.id === "verify-source") resetVerify(verify, e.target.value);
    else if (e.target.matches('.verify-file input[type="file"]')) {
      loadFile(verify, e.target.files?.[0]);
      e.target.value = "";
    }
  });
  grid.addEventListener("dragover", (e) => {
    if (e.target.closest?.(".verify-file, #verify-json")) e.preventDefault();
  });
  grid.addEventListener("drop", (e) => {
    if (mode !== "verify" || !verify || !e.target.closest?.(".verify-file, #verify-json")) return;
    e.preventDefault();
    loadFile(verify, e.dataTransfer?.files?.[0]);
  });

  // Another account (or a disconnect) ends the signing session; a network change only re-renders.
  wallet.on(() => {
    if (session.wallet && session.wallet !== wallet.address) session.lock();
    if (prove && prove.address !== wallet.address) {
      prove.op?.abort();
      prove = mode === "prove" ? newProve() : null;
    }
    changed();
  });

  /* ---------- Initial state from the URL ---------- */
  const params = new URLSearchParams(Site.search());
  const one = (k) => {
    const list = params.getAll(k);
    return list.length === 1 && list[0].trim() && list[0].length <= 128 ? list[0].trim() : null;
  };
  let initial = null;
  if (one("wallet")) initial = one("nonce") != null ? { source: "record", wallet: one("wallet"), nonce: one("nonce") } : { source: "wallet", wallet: one("wallet") };
  else if (one("identity")) initial = { source: "identity", identity: one("identity") };
  checkDeployment();
  if (initial || params.get("mode") === "proof") setMode("verify", initial);
  else setMode("prove");
})();
