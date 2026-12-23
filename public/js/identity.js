/* Identity page: identity console, public-key matrix, encrypted local backups and public proof verification.
   The key itself lives only in the Veriq signer (V.signer): a sandboxed frame with no network access that this
   page cannot read. The signer makes the key, takes the passphrase, unlocks backups and signs; this page keeps
   the encrypted backup, the public key and the signatures it gets back, and checks each one before using it. */
(() => {
  "use strict";
  const { esc, morph, wallet, validAddress, explorerUrl } = window.Site;
  const SITE = window.SITE || {};
  const V = window.Veriq;

  const main = document.querySelector("main.identity-workspace");
  if (!main) return;

  const SCHEME = "ML-DSA-44";
  const PREFIX = V.PREFIX;
  const PUBLIC_KEY_BYTES = 1312;
  const IDENTITY_RE = V.IDENTITY_RE;
  const EMPTY_HISTORY = { records: [], next: null };
  const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
  const errorText = (err, fallback) => (err instanceof Error ? err.message : fallback);

  function download(data, name) {
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1e3);
  }

  // Re-render with Site.morph, keeping <details> the user opened or closed in the state they left them.
  function patch(target, html) {
    const tpl = document.createElement("template");
    tpl.innerHTML = html;
    const open = new Map();
    target.querySelectorAll("details").forEach((d) => open.set(d.querySelector("summary")?.textContent, d.open));
    tpl.content.querySelectorAll("details").forEach((d) => {
      const key = d.querySelector("summary")?.textContent;
      if (open.has(key)) d.open = open.get(key);
    });
    morph(target, tpl.innerHTML);
  }

  /* ---------- Registry (VeriqRegistry on the chain) ----------
     Reads use the public RPC; writes are transactions from the connected wallet. */
  const nowSec = () => Math.floor(Date.now() / 1e3);
  const ZERO_ID = "0x" + "0".repeat(64); // an Unbind naming no successor (revoke)
  const txLink = (hash) => `<a href="${esc(explorerUrl("tx", hash))}" target="_blank" rel="noopener noreferrer">${esc(hash.slice(0, 10))}…${esc(hash.slice(-6))} ↗</a>`;
  async function chainReady(signal) {
    const st = await V.status(signal);
    return st.registry;
  }
  // Registry state of the connected wallet relative to the unlocked identity.
  async function lookupRegistry(identity, signal) {
    S.registry = "checking";
    update();
    if (!(await chainReady(signal))) {
      S.registry = "undeployed";
      S.history = EMPTY_HISTORY;
      S.historyReady = false;
      return update();
    }
    const rec = await V.registry.identityOf(identity.wallet, signal);
    signal.throwIfAborted();
    S.record = rec;
    S.walletReg = rec.registered ? { address: rec.address } : "unregistered";
    if (!rec.registered) S.registry = "unregistered";
    else if (rec.address !== identity.address) S.registry = "other";
    else S.registry = "registered";
    if (S.registry === "registered" && rec.proofCount) {
      const start = Math.max(0, rec.proofCount - 20);
      const list = await V.registry.proofsOf(identity.wallet, start, 20, signal);
      S.history = { records: list.reverse(), next: null };
    } else S.history = EMPTY_HISTORY;
    S.historyReady = S.registry === "registered";
    update();
  }

  // Sends a transaction from the connected wallet and waits for it, reporting each stage.
  async function sendAndWait(data, signal, label) {
    S.stage = "Confirm the transaction in your wallet";
    update();
    const hash = await wallet.sendTransaction({ to: V.registry.address, data });
    S.lastTx = hash;
    S.stage = `${label}: waiting for ${window.Site.EVM.name}`;
    update();
    return V.waitForReceipt(hash, { signal });
  }

  /* ---------- Local storage (IndexedDB, shared with the Verify, Wallet and Vault pages) ---------- */
  function openIdentityDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open("veriq-identity-v1", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("encrypted-identities");
      req.onerror = () => reject(Error("Local identity storage is unavailable."));
      req.onsuccess = () => resolve(req.result);
    });
  }
  // replace: overwrite the identity saved for this wallet (only after the user confirmed it).
  async function saveBackup(backup, replace = false) {
    const db = await openIdentityDb();
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction("encrypted-identities", "readwrite");
        const store = tx.objectStore("encrypted-identities");
        store[replace ? "put" : "add"](JSON.stringify(backup), backup.identity.wallet);
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(Error("An identity is already saved for this wallet or local storage is unavailable."));
      });
    } finally {
      db.close();
    }
    // Ask the browser not to clear this site's storage under pressure. It may say no; the backup file is the real safeguard.
    S.persisted = await navigator.storage?.persist?.().catch(() => false) ?? false;
  }
  // Whether an encrypted backup of this identity left the device (exported, or restored from a file).
  const EXPORT_KEY = (address) => `veriq-identity-exported:${address}`;
  function hasExport(address) {
    try {
      return !!localStorage.getItem(EXPORT_KEY(address));
    } catch {
      return false;
    }
  }
  function markExported(address) {
    try {
      localStorage.setItem(EXPORT_KEY(address), new Date().toISOString());
    } catch {}
  }
  async function loadBackup(walletAddress) {
    const db = await openIdentityDb();
    try {
      const value = await new Promise((resolve, reject) => {
        const req = db.transaction("encrypted-identities").objectStore("encrypted-identities").get(walletAddress);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(Error("The saved identity could not be read."));
      });
      return value === undefined ? null : V.identityBackup.parse(value);
    } finally {
      db.close();
    }
  }
  /* ---------- The Veriq signer ----------
     The passphrase is typed, the key made or unlocked and every signature made in the Veriq signer, a sandboxed
     frame with no network access (V.signer). It shows itself over the page when it needs the person, and the
     person clicks Sign there for each signature. This page gets the encrypted backup, the public key and the
     signatures, and checks each signature against the public key before it sends anything. The signer locks the
     key after 15 minutes without use. */
  const CANCELLED = "Cancelled in the Veriq signer.";
  const LOCKED = "The key locked in the Veriq signer. Unlock it again to continue.";
  // The identity address this page unlocked in the signer, while the signer still holds it.
  let active = null;
  // Why the console locked when the person did not ask for it (shown in the status line).
  let notice = "";
  const signerHolds = (address) => !!address && active === address && V.signer.unlocked && V.signer.address === address;
  const lockedError = () => Object.assign(Error(LOCKED), { code: "locked" });
  // The unlocked key signs one request (kind and fields as V.digests takes them) after a click on Sign in the
  // signer. The signature must verify here, over the digest this page computes, before it is used.
  async function sign(kind, fields, signal) {
    const identity = S.backup.identity;
    if (!signerHolds(identity.address)) throw lockedError();
    const { signature, digest } = await V.signer.sign({ kind, fields }, { signal });
    const expected = V.digests[kind](fields);
    if (V.toHex(digest) !== V.toHex(expected) || !V.pq.verify(signature, expected, V.fromHex(identity.publicKey)))
      throw Error("The signature from the Veriq signer did not verify. Nothing was sent.");
    return signature;
  }
  // Another key approves one request from its backup file: the signer opens the file with its passphrase, signs
  // once and wipes that key. The key unlocked for this page stays as it was.
  async function approveWith(backup, kind, fields, signal) {
    const res = await V.signer.open({ format: "identity", file: backup, keep: false, sign: { kind, fields } }, { signal });
    const expected = V.digests[kind](fields);
    if (res.publicKey !== backup.identity.publicKey || V.toHex(res.digest) !== V.toHex(expected) || !V.pq.verify(res.signature, expected, V.fromHex(backup.identity.publicKey)))
      throw Error("The approval from the Veriq signer did not verify. Nothing was sent.");
    return res.signature;
  }

  /* ---------- Identity session ---------- */
  const consoleRoot = main.querySelector(".identity-console");
  if (!consoleRoot) return;
  let consoleEl = consoleRoot;

  let S;
  let op = null;
  let loadCtl = null;
  let registryCtl = null;
  let registryFor = null;
  // Matrix + layout-effect state (reset on every remount, like the keyed React component).
  let selected = 0;
  let hovered = null;
  let flipRect = null;
  let wasUnlocked = false;
  let lastUnlocked = false;

  function freshState(account) {
    return {
      account,
      walletName: account ? wallet.name : null,
      canSign: !!account,
      record: null,
      lastTx: null,
      lastProof: null,
      backup: null,
      storage: "loading",
      stage: "",
      message: "",
      busy: false,
      registry: "unknown",
      history: EMPTY_HISTORY,
      historyReady: false,
      challenge: null,
      // Registry record of the connected wallet, read before unlock so a returning user is sent to Restore.
      walletReg: "unknown",
      exported: false,
      persisted: null,
    };
  }
  const unlocked = () => !!S.backup && signerHolds(S.backup.identity.address);
  const message = () => notice || S.message;

  function run(task) {
    if (op) return;
    const ctl = new AbortController();
    op = ctl;
    S.busy = true;
    S.message = "";
    notice = "";
    update();
    task(ctl.signal)
      .catch((err) => {
        if (ctl.signal.aborted) return;
        // Cancel in the signer: back to where the person was, quietly.
        if (err?.code === "cancelled") S.message = CANCELLED;
        else if (err?.code === "locked") {
          locked(LOCKED);
          V.signer.lock();
        } else S.message = errorText(err, "The identity operation failed.");
      })
      .finally(() => {
        if (op === ctl) {
          op = null;
          S.busy = false;
          S.stage = "";
        }
        update();
      });
  }

  // Creates a key (nothing saved yet), unlocks the saved backup, or restores a backup file. The signer asks for
  // the passphrase; this page saves the encrypted backup it returns.
  function open(file, replace = false) {
    const account = S.account;
    if (!account) return;
    run(async (signal) => {
      let saved = S.backup;
      let backup = saved;
      let replacing = false;
      try {
        if (file) {
          if (file.size > 1e4) throw Error("Backup exceeds the supported size.");
          backup = V.identityBackup.parse(await file.text());
          signal.throwIfAborted();
          if (backup.identity.wallet !== account) throw Error("This backup belongs to a different wallet.");
          if (saved && saved.identity.address !== backup.identity.address) {
            if (!replace)
              throw Error("This device already has a different identity saved for this wallet. Tick “Replace the identity saved on this device” to use this backup instead.");
            // Replacing deletes the saved key from this browser. If no backup of it ever left the device, that would
            // destroy its only copy, and with it anything only that key can release (vault funds, bonds).
            if (!hasExport(saved.identity.address))
              throw Error("The identity saved on this device has no downloaded backup yet. Use “Download it first” above, keep the file, then restore again.");
            replacing = true;
            saved = null;
          }
        }
        S.stage = backup ? "Type the passphrase in the Veriq signer" : "Choose a passphrase in the Veriq signer";
        update();
        const res = backup
          ? await V.signer.open({ format: "identity", file: backup, keep: true, wallet: account }, { signal })
          : await V.signer.create({ format: "identity", wallet: account }, { signal });
        signal.throwIfAborted();
        if (!backup) backup = V.identityBackup.parse(res.file);
        const identity = backup.identity;
        if (identity.wallet !== account || res.wallet !== account || res.address !== identity.address || res.publicKey !== identity.publicKey || res.identity !== V.identityId(identity.address))
          throw Error("The Veriq signer returned a different identity than this backup.");
        if (!saved) {
          S.stage = "Saving your encrypted backup on this device";
          update();
          await saveBackup(backup, replacing);
        }
        signal.throwIfAborted();
        // A backup restored from a file already exists off this device.
        if (file) markExported(identity.address);
        S.exported = hasExport(identity.address);
        captureFlip();
        S.backup = saved ?? backup;
        active = identity.address;
        S.message = saved
          ? "Identity unlocked in the Veriq signer."
          : file
            ? replacing
              ? "Backup restored. It replaced the identity that was saved on this device."
              : "Backup restored and saved, encrypted, on this device."
            : "Identity created and saved, encrypted, on this device. Export a backup next: it is the only way to recover this key.";
      } catch (err) {
        if (!signal.aborted) {
          active = null;
          V.signer.lock();
        }
        throw err;
      }
    });
  }

  // Back to the locked console. The registry view belongs to the unlocked identity, so it goes too.
  function locked(text = "") {
    active = null;
    notice = text;
    S.challenge = null;
    S.registry = "unknown";
    S.lastProof = null;
    S.history = EMPTY_HISTORY;
    S.historyReady = false;
  }
  // Lock now: stops what is running and wipes the key in the signer.
  function lock(text = "") {
    op?.abort();
    op = null;
    locked(text);
    S.stage = "";
    S.busy = false;
    S.message = "";
    V.signer.lock();
    update();
  }

  function refresh() {
    if (S.backup && unlocked()) run((signal) => lookupRegistry(S.backup.identity, signal));
  }

  // Encrypted identity saved on this device for the connected wallet.
  function loadLocal() {
    loadCtl?.abort();
    if (!S.account) return;
    const ctl = (loadCtl = new AbortController());
    const account = S.account;
    loadBackup(account)
      .then((backup) => {
        if (ctl.signal.aborted) return;
        if (backup && backup.identity.wallet !== account) throw Error("The saved vault belongs to a different wallet.");
        S.backup = backup;
        S.exported = !!backup && hasExport(backup.identity.address);
        S.storage = "ready";
        update();
        if (backup) navigator.storage?.persisted?.().then((p) => !ctl.signal.aborted && ((S.persisted = p), update()), () => {});
      })
      .catch(() => {
        if (ctl.signal.aborted) return;
        S.storage = "unavailable";
        update();
      });
    checkWallet(account, ctl.signal);
  }
  // Is this wallet already registered, and with which key? Decides whether onboarding offers Restore or Generate first.
  async function checkWallet(account, signal) {
    S.walletReg = "checking";
    try {
      if (!(await chainReady(signal))) S.walletReg = "undeployed";
      else {
        const rec = await V.registry.identityOf(account, signal);
        S.walletReg = rec.registered ? { address: rec.address } : "unregistered";
      }
    } catch {
      S.walletReg = "error";
    }
    if (signal.aborted) return;
    update();
  }

  // Effect: once unlocked, look up the identity in the public registry.
  function syncRegistry() {
    const key = unlocked() ? S.backup.identity.address : null;
    if (key === registryFor) return;
    registryFor = key;
    registryCtl?.abort();
    registryCtl = null;
    if (!key) return;
    const ctl = (registryCtl = new AbortController());
    const identity = S.backup.identity;
    Promise.resolve()
      .then(() => !ctl.signal.aborted && lookupRegistry(identity, ctl.signal))
      .catch((err) => {
        if (ctl.signal.aborted) return;
        S.registry = "error";
        S.message = errorText(err, "The registry could not be read.");
        update();
      });
  }

  /* ---------- On-chain actions ---------- */
  const stage = (text) => {
    S.stage = text;
    update();
  };
  async function registerIdentity(signal) {
    const identity = S.backup.identity;
    if (!(await chainReady(signal))) throw Error("The registry contract is not deployed yet.");
    await wallet.ensureChain();
    const rec = await V.registry.identityOf(identity.wallet, signal);
    if (rec.registered) {
      await lookupRegistry(identity, signal);
      throw Error(rec.address === identity.address ? "This key is already registered." : "This wallet is registered with another key. Replace it below.");
    }
    const id = V.identityId(identity.address);
    // The binding covers the wallet's current nonce, which registering consumes, so it can be used once.
    stage("Confirm the link in the Veriq signer");
    const signature = await sign("binding", { chainId: window.Site.EVM.chainId, registry: V.registry.address, wallet: identity.wallet, identity: id, nonce: rec.nonce }, signal);
    await sendAndWait(V.registry.registerData(V.fromHex(identity.publicKey), signature), signal, "Registering");
    await lookupRegistry(identity, signal);
    S.message = "Registered. Your wallet and this key are now linked on-chain.";
  }
  // Replaces the wallet's registered key with this one. The registered key signs an Unbind that names this
  // key, and this key signs the binding: the contract needs both, so the wallet key alone cannot swap keys.
  // Token bonds stay with the identity they were made under. After a rotation or a revocation, say so when
  // that identity still holds unreleased bonds: only its key can release them (mainnet only; 0 if not deployed).
  async function bondedUnder(identity) {
    if (window.Site.EVM.testnet || !V.bond?.address) return 0n;
    return V.bond.bondedOf(identity).catch(() => 0n);
  }
  const BOND_KEEP = " The previous identity still holds unreleased token bonds: keep its backup, because only its key can release them.";
  async function rotateIdentity(signal, file) {
    const identity = S.backup.identity;
    if (!(await chainReady(signal))) throw Error("The registry contract is not deployed yet.");
    if (file.size > 1e4) throw Error("Backup exceeds the supported size.");
    const previous = V.identityBackup.parse(await file.text());
    signal.throwIfAborted();
    await wallet.ensureChain();
    const rec = await V.registry.identityOf(identity.wallet, signal);
    if (!rec.registered || rec.address === identity.address) {
      await lookupRegistry(identity, signal);
      throw Error(rec.registered ? "This key is already registered." : "This wallet has no registration to replace. Register this key instead.");
    }
    if (previous.identity.address !== rec.address) throw Error("This backup is not the identity registered for this wallet.");
    const chainId = window.Site.EVM.chainId;
    const registry = V.registry.address;
    const id = V.identityId(identity.address);
    // Fifteen minutes: the passphrase of the registered key is typed in the signer after this is set.
    const expiresAt = (await V.chainTime(signal)) + 900;
    stage("Approve with the registered key in the Veriq signer");
    const approval = await approveWith(previous, "unbind", { chainId, registry, wallet: identity.wallet, identity: rec.identity, next: id, nonce: rec.nonce, expiresAt }, signal);
    stage("Confirm the new link in the Veriq signer");
    const signature = await sign("binding", { chainId, registry, wallet: identity.wallet, identity: id, nonce: rec.nonce }, signal);
    await sendAndWait(V.registry.rotateData(V.fromHex(identity.publicKey), signature, expiresAt, approval), signal, "Replacing");
    S.lastProof = null;
    await lookupRegistry(identity, signal);
    S.message = (await bondedUnder(rec.identity)) > 0n ? "Replaced. Your wallet is now linked to this key." + BOND_KEEP : "Replaced. Your wallet is now linked to this key, and the previous key is free.";
  }
  // Removing a registration needs this key's signature (an Unbind naming no successor, valid five minutes).
  async function revokeIdentity(signal) {
    const identity = S.backup.identity;
    await wallet.ensureChain();
    const rec = await V.registry.identityOf(identity.wallet, signal);
    if (rec.address !== identity.address) {
      await lookupRegistry(identity, signal);
      throw Error("This key is no longer the registered one.");
    }
    const expiresAt = (await V.chainTime(signal)) + 300;
    stage("Confirm the revocation in the Veriq signer");
    const signature = await sign(
      "unbind",
      { chainId: window.Site.EVM.chainId, registry: V.registry.address, wallet: identity.wallet, identity: rec.identity, next: ZERO_ID, nonce: rec.nonce, expiresAt },
      signal,
    );
    await sendAndWait(V.registry.revokeData(identity.wallet, expiresAt, signature), signal, "Revoking");
    S.lastProof = null;
    await lookupRegistry(identity, signal);
    S.message = (await bondedUnder(rec.identity)) > 0n ? "Registration removed. This identity still holds unreleased token bonds: keep this key's backup, because only it can release them." : "Registration removed.";
  }
  // Signs a fresh challenge (on-chain nonce, five-minute expiry) and publishes it; the contract verifies it.
  async function publishProof(signal) {
    const identity = S.backup.identity;
    await wallet.ensureChain();
    const rec = await V.registry.identityOf(identity.wallet, signal);
    if (rec.address !== identity.address) throw Error("Register this identity before publishing a proof.");
    const issuedAt = await V.chainTime(signal);
    const expiresAt = issuedAt + 300;
    const fields = { chainId: window.Site.EVM.chainId, registry: V.registry.address, wallet: identity.wallet, identity: V.identityId(identity.address), nonce: rec.nonce, issuedAt, expiresAt };
    stage("Confirm the proof in the Veriq signer");
    const signature = await sign("proof", fields, signal);
    const receipt = await sendAndWait(V.registry.publishProofData(identity.wallet, issuedAt, expiresAt, signature), signal, "Publishing");
    S.lastProof = {
      version: 1,
      type: "veriq.proof",
      chainId: fields.chainId,
      registry: fields.registry,
      wallet: identity.wallet,
      identity: identity.address,
      nonce: String(rec.nonce),
      issuedAt,
      expiresAt,
      publicKey: identity.publicKey,
      signature: V.toHex(signature),
      transaction: receipt.transactionHash,
    };
    await lookupRegistry(identity, signal);
    S.message = `Proof #${rec.nonce} published and verified by the contract.`;
  }

  /* ---------- Rendering ---------- */
  const byteLabel = (i) => String(i + 1).padStart(3, "0");
  const statusLabel = () =>
    unlocked() ? "Unlocked in the signer" : S.backup ? "Locked" : S.account ? "Wallet connected" : "Wallet disconnected";
  // Next step for the status line under the console head, so it does not repeat the head's state label.
  const nextStep = () =>
    unlocked()
      ? "Ready to sign"
      : S.backup
        ? "Unlock in the Veriq signer to continue"
        : typeof S.walletReg === "object"
          ? "Restore your backup to begin"
          : S.account
            ? "Generate a key to begin"
            : "Connect a wallet to begin";
  const disabled = (flag) => (flag ? ' disabled=""' : "");
  const SIGNER_NOTE = "the Veriq signer, a separate frame this page cannot read";

  // Create a key in the signer: it asks for the new passphrase twice and returns the encrypted backup.
  function createHtml(primary, label) {
    return (
      `<div class="identity-initialize"><button class="identity-button${primary ? " identity-button--primary" : ""}" type="button"${disabled(S.busy)} data-action="create">${label}${primary ? ' <span aria-hidden="true">→</span>' : ""}</button>` +
      `<p>The key is made in ${SIGNER_NOTE}. You choose its passphrase there, at least 12 characters: save it with your recovery plan.</p></div>`
    );
  }

  function unlockHtml() {
    return (
      `<div class="identity-initialize"><button class="identity-button identity-button--primary" type="button"${disabled(S.busy)} data-action="unlock">Unlock in the signer <span aria-hidden="true">→</span></button>` +
      `<p>You type the passphrase in ${SIGNER_NOTE}. The key stays there and locks after 15 minutes without use.</p></div>`
    );
  }

  function restoreHtml(primary) {
    const { backup, busy } = S;
    // Never ticked in advance: replacing deletes a key, so it is always the user's own choice.
    const replace = backup
      ? `<label class="identity-check"><input name="replace" type="checkbox"> Replace the identity saved on this device</label>` +
        `<p class="identity-support">Replacing deletes the other encrypted key from this browser, and only that key can release what it holds in the vault or in bonds. ${S.exported ? "A backup of it was downloaded on this device." : "It has no downloaded backup yet, so replacing is refused until you"} <button class="identity-link" type="button" data-action="export">${S.exported ? "Download it again" : "download it first"}</button>.</p>`
      : "";
    return (
      // A different summary when Restore is the main action: patch() keeps <details> state by summary text,
      // so the panel opens even if the user had closed the secondary "Restore encrypted backup" panel.
      `<details class="identity-security"${primary ? ' open=""' : ""}><summary>${primary ? "Restore your encrypted backup" : "Restore encrypted backup"}</summary><form class="identity-form"><label>Backup file<input name="backup" type="file" accept=".json,application/json" required=""></label>` +
      replace +
      `<p class="identity-support">The backup's passphrase is typed in ${SIGNER_NOTE}, not on this page.</p>` +
      `<button class="identity-button${primary ? " identity-button--primary" : ""}" type="submit"${disabled(busy)}>Restore in the signer${primary ? ' <span aria-hidden="true">→</span>' : ""}</button></form></details>`
    );
  }

  function onboardingHtml() {
    const { backup, account, storage, canSign, walletReg } = S;
    const net = esc(window.Site.EVM.name);
    // The wallet is registered and this device holds no key, or holds a different one: Restore comes first.
    const registered = typeof walletReg === "object" ? walletReg.address : null;
    const returning = !!registered && !backup;
    const mismatch = !!registered && !!backup && registered !== backup.identity.address;
    let body;
    if (!account) {
      body = `<div class="identity-initialize"><button class="identity-button identity-button--primary" type="button" aria-haspopup="dialog" aria-controls="wallet-selection" data-wallet-connect="">Connect Wallet <span aria-hidden="true">↗</span></button></div>`;
    } else if (storage !== "ready") {
      body = `<p class="identity-support">${storage === "loading" ? "Reading local vault…" : "Local storage is unavailable. Enable IndexedDB and reload this page."}</p>`;
    } else if (returning) {
      body =
        `<p class="identity-notice" role="note">This wallet is already registered on ${net} with <code>${esc(registered.slice(0, 26))}…</code>. Restore that identity's encrypted backup to use it here. A new key would not replace the registration: only the registered key can approve a change.</p>` +
        restoreHtml(true) +
        (canSign
          ? `<details class="identity-security"><summary>Create a new key instead</summary><p class="identity-support">Only if the registered key is lost. A new key cannot take over this wallet's registration; you could register it with another wallet.</p>${createHtml(false, "Generate a new identity")}</details>`
          : "");
    } else {
      body =
        (mismatch
          ? `<p class="identity-notice" role="note">This wallet is registered with a different key (<code>${esc(registered.slice(0, 26))}…</code>) than the one saved on this device. To use the registered key here, download a backup of the saved key first, then restore the registered key's backup below and replace the saved one.</p>`
          : "") +
        (backup ? unlockHtml() : canSign ? createHtml(true, "Generate identity") : "") +
        restoreHtml(mismatch);
    }
    return (
      `<div class="identity-onboarding"><h2>${backup ? "Unlock your identity." : returning ? "Restore your registered identity." : "Create your post-quantum identity."}</h2>` +
      `<p class="identity-support">${backup ? "Unlock the saved key in the Veriq signer to sign proofs." : returning ? "Your key is not saved in this browser. Load the encrypted backup you exported." : `Generate an ML-DSA-44 key on this device, in the Veriq signer. Your wallet then registers it on ${net}.`}</p>` +
      `<div class="identity-account" data-connected="${!!account}"><span><i aria-hidden="true"></i>${esc(S.walletName ?? "Wallet disconnected")}</span>${account ? `<code>${esc(account)}</code>` : ""}</div>` +
      `<details class="identity-security" open=""><summary>Key custody and recovery</summary><p>Keep your passphrase and an encrypted backup. Your passphrase protects the signing key in this browser and in the backup file. You type it only in the Veriq signer, a sandboxed frame with no network access: it makes, unlocks and uses the key, and this page gets only the encrypted backup, the public key and signatures.</p></details>` +
      body +
      `</div>`
    );
  }

  function inventoryHtml(publicKey, building) {
    const byte = (i) => publicKey?.slice(2 * i, 2 * i + 2);
    const shown = hovered ?? selected;
    let cells = "";
    for (let i = 0; i < 256; i++) {
      const b = byte(i);
      cells += b
        ? `<button type="button" tabindex="${selected === i ? 0 : -1}" aria-label="Byte ${byteLabel(i)}: 0x${b}" aria-pressed="${selected === i}" style="--byte-tone:${12 + (Number.parseInt(b, 16) / 255) * 40}%"></button>`
        : `<span${building ? ` style="--slot-delay:${37 * Math.floor(i / 16) + (i % 16) * 10}ms"` : ""}></span>`;
    }
    return (
      `<section class="identity-inventory" aria-labelledby="identity-inventory-title" data-building="${building}" data-filled="${!!publicKey}">` +
      `<div class="identity-pane-head"><h2 id="identity-inventory-title">Public-Key Matrix</h2><span>${publicKey ? "Bytes 1–256" : building ? "Working in the signer" : "Awaiting an unlocked identity"}</span></div>` +
      `<div class="identity-matrix-frame"><div class="identity-axis" aria-hidden="true"><span>00</span><span>04</span><span>08</span><span>0C</span><span>0F</span></div>` +
      `<div class="identity-matrix"${publicKey ? ' role="group" aria-label="First 256 public-key bytes. Use arrow keys to inspect."' : ""} aria-hidden="${!publicKey}">${cells}</div></div>` +
      `<p class="identity-slot"><strong>${publicKey ? "Byte " + byteLabel(shown) : "Public key"}</strong><span>${publicKey ? "0x" + byte(shown) : "Awaiting key material"}</span></p>` +
      `<dl class="identity-spec"><div><dt>Signature scheme</dt><dd>${SCHEME}</dd></div><div><dt>Public-key size</dt><dd>${PUBLIC_KEY_BYTES.toLocaleString("en-US")} bytes</dd></div><div><dt>Signing model</dt><dd>Stateless</dd></div></dl></section>`
    );
  }

  function profileHtml(identity) {
    const reg = S.registry;
    return (
      `<section class="identity-profile identity-card" aria-labelledby="identity-profile-title"><div class="identity-pane-head"><h2 id="identity-profile-title">Identity Profile</h2><span>${reg === "registered" ? `Registered on ${esc(window.Site.EVM.name)}` : reg === "unregistered" || reg === "undeployed" ? "On this device only" : reg === "other" ? "Wallet linked to another key" : "Checking the registry"}</span></div>` +
      `<div class="identity-profile-main"><span>PQ address</span><code>${esc(identity.address)}</code></div><dl>` +
      `<div><dt>Public commitment</dt><dd>${esc(identity.address.slice(PREFIX.length))}</dd></div>` +
      `<div><dt>Associated wallet</dt><dd>${esc(identity.wallet)}</dd></div>` +
      `<div><dt>Signature scheme</dt><dd>${SCHEME} · identity format v1</dd></div>` +
      `<div><dt>Created on this device</dt><dd><time datetime="${esc(identity.createdAt)}">${esc(window.Site.when(new Date(identity.createdAt)))}</time></dd></div>` +
      `<div><dt>Public key</dt><dd>${reg === "registered" ? `<a href="/verify/?identity=${encodeURIComponent(identity.address)}">1,312 bytes · view the registry record →</a>` : "1,312 bytes · on this device only"}</dd></div>` +
      `</dl></section>`
    );
  }

  function commitmentHtml() {
    const { registry, busy, record, lastTx } = S;
    const net = esc(window.Site.EVM.name);
    let body;
    let note = "Checking";
    if (registry === "registered") {
      note = "Registered";
      body =
        `<p>Your wallet and this public key are linked in the registry contract on ${net}. The contract checked the ML-DSA-44 signature before it accepted the link.</p>` +
        `<dl class="identity-chain-facts"><div><dt>Registered</dt><dd>${record?.registeredAt ? esc(window.Site.when(record.registeredAt * 1e3)) : "—"}</dd></div><div><dt>Proofs published</dt><dd>${record?.proofCount ?? 0}</dd></div>${lastTx ? `<div><dt>Last transaction</dt><dd>${txLink(lastTx)}</dd></div>` : ""}</dl>` +
        `<details class="identity-security"><summary>Remove this registration</summary><p>Revoking deletes the link from the registry. This key signs the request, so a wallet key alone cannot remove it. Proofs you already published stay valid as history, and token bonds stay with this identity: this key still releases them. Your local key is not touched.</p><button class="identity-button" type="button"${disabled(busy)} data-action="revoke">Revoke registration</button></details>`;
    } else if (registry === "undeployed") {
      note = "Contracts not deployed";
      body = `<p>The registry contract is not on ${net} yet, so the key stays on this device for now. Anyone can deploy the contracts to their fixed addresses.</p><a class="identity-button" href="/deploy/">Deploy the contracts →</a>`;
    } else if (registry === "other") {
      note = "Wallet linked to another key";
      body =
        `<p>This wallet is registered with a different identity (<code>${esc(record?.address?.slice(0, 30) ?? "")}…</code>). Only that key can approve a change, so a wallet key alone can never swap it.</p>` +
        `<form class="identity-form" data-form="rotate"><label>Backup of the registered identity<input name="backup" type="file" accept=".json,application/json" required=""></label><button class="identity-button identity-button--primary" type="submit"${disabled(busy)}>Replace with this key <span aria-hidden="true">→</span></button></form>` +
        `<p class="identity-support">The Veriq signer opens that backup only to sign the approval, then wipes it: you type its passphrase there. Then this key signs the new link, and your wallet sends one transaction. If the registered key is lost, this wallet's registration cannot change: register this key with another wallet. To use the registered key on this device instead, lock this one and restore the registered key's backup.</p>` +
        `<p class="identity-support">Token bonds made under the registered identity stay with it after a replacement. Keep its backup until they are released: only its key can release them.</p>`;
    } else if (registry === "unregistered") {
      note = "Not registered";
      body =
        `<p>Link this key to your wallet on ${net}. Your new key signs the link in the Veriq signer, then your wallet sends one transaction. The contract verifies the ML-DSA-44 signature on-chain.</p>` +
        (S.exported
          ? `<button class="identity-button identity-button--primary" type="button"${disabled(busy)} data-action="prepare">Register on ${net} <span aria-hidden="true">→</span></button>`
          : `<p class="identity-notice" role="note">Export an encrypted backup first. If this browser's storage is cleared, the backup file is the only way to use this key again, and only this key can later change or remove the registration.</p>` +
            `<div class="identity-actions"><button class="identity-button identity-button--primary" type="button" data-action="export">Export encrypted backup</button><button class="identity-button" type="button" disabled="" data-action="prepare">Register on ${net}</button></div>`);
    } else if (registry === "error") {
      note = "Registry unreachable";
      body = `<button class="identity-button"${disabled(busy)} type="button" data-action="refresh">Check the registry again</button>`;
    } else body = `<p class="identity-support">Reading the registry on ${net}…</p>`;
    return `<section class="identity-commitment identity-card" aria-labelledby="identity-registry-title"><div class="identity-pane-head"><h2 id="identity-registry-title">Registration</h2><span>${note}</span></div><div class="identity-card-body">${body}</div></section>`;
  }

  function sessionHtml() {
    return `<section class="identity-session identity-card" aria-labelledby="identity-session-title"><div class="identity-pane-head"><h2 id="identity-session-title">Session</h2><span>Unlocked in the signer</span></div><div class="identity-card-body"><p>Your key is unlocked in the Veriq signer, a separate frame this page cannot read. It locks after 15 minutes without use. Locking now wipes it from the signer.</p><button class="identity-button" type="button" data-action="lock">Lock now <span aria-hidden="true">↘</span></button></div></section>`;
  }

  function signaturesHtml() {
    const { history, historyReady, busy, registry, lastProof } = S;
    const wallet = S.backup?.identity.wallet;
    const rows = history.records
      .map(
        (r) =>
          `<li><a href="/verify/?wallet=${esc(wallet)}&amp;nonce=${r.nonce}"><span>Proof #${r.nonce}</span><code>${esc(r.digest.slice(0, 14))}…</code><time datetime="${new Date(r.publishedAt * 1e3).toISOString()}">${esc(window.Site.when(r.publishedAt * 1e3))}</time></a></li>`,
      )
      .join("");
    return (
      `<section class="identity-signatures identity-card" aria-labelledby="identity-log-title"><div class="identity-pane-head"><h2 id="identity-log-title">Proof log</h2><span>${history.records.length ? `${history.records.length} on-chain` : ""}</span></div>` +
      (rows
        ? `<ol class="identity-proof-list">${rows}</ol>`
        : `<p class="identity-empty">${historyReady ? "No proofs published yet." : registry === "undeployed" ? "Proofs are recorded on-chain once the registry is deployed." : "Proofs appear here after registration."}</p>`) +
      (lastProof
        ? `<div class="identity-card-body"><p>Proof #${esc(lastProof.nonce)} is on-chain. Anyone can check it with the file or the link.</p><div class="identity-actions"><button class="identity-button" type="button" data-action="download-proof">Download proof file</button><a class="identity-button" href="/verify/?wallet=${esc(lastProof.wallet)}&amp;nonce=${esc(lastProof.nonce)}">Open in Verify →</a></div></div>`
        : "") +
      (registry === "error" ? `<div class="identity-card-body"><button class="identity-button"${disabled(busy)} type="button" data-action="refresh">Reload</button></div>` : "") +
      `</section>`
    );
  }

  function recoveryHtml() {
    const status = S.exported ? "Backup exported" : "No backup exported yet";
    const storage =
      S.persisted === true
        ? "This browser has agreed to keep the saved key unless you clear site data."
        : "This browser may clear the saved key, for example when space runs low or site data is cleared.";
    return `<section class="identity-recovery identity-card" aria-labelledby="identity-recovery-title"><div class="identity-pane-head"><h2 id="identity-recovery-title">Backup &amp; Recovery</h2><span>${status}</span></div><div class="identity-card-body"><p>Export an encrypted copy of your key (AES-256-GCM). To restore on another device, connect the same wallet, choose the file and type its passphrase in the Veriq signer. ${storage}</p><div class="identity-actions"><button class="identity-button${S.exported ? "" : " identity-button--primary"}" type="button" data-action="export">Export encrypted backup</button><a class="identity-button" href="/backup/">Test a backup file →</a></div></div></section>`;
  }

  function utilitiesHtml() {
    return `<div class="identity-actions identity-utilities"><button class="identity-button identity-button--primary" type="button"${disabled(S.busy || S.registry !== "registered")} data-action="prove">Publish a proof of possession <span aria-hidden="true">→</span></button><a class="identity-button" href="/wallet/">Wallet</a><a class="identity-button" href="/vault/">Vault</a><a class="identity-button" href="/verify/">Verify</a></div>`;
  }

  function consoleHtml() {
    const open = unlocked();
    const label = statusLabel();
    const identity = S.backup?.identity;
    return (
      `<div class="identity-console-head"><span><i aria-hidden="true"></i>${esc(SITE.handle)} — identity console</span><span>${label}</span></div>` +
      `<p class="identity-preview-context" tabindex="-1"><strong>${SCHEME}</strong><span role="status">${esc(S.stage || message() || nextStep())}</span></p>` +
      `<div class="identity-console-grid">` +
      (open && identity ? profileHtml(identity) : onboardingHtml()) +
      `<div class="identity-inventory-wrap">${inventoryHtml(open ? identity?.publicKey : undefined, !open && !!S.stage)}</div>` +
      (open ? commitmentHtml() + sessionHtml() + signaturesHtml() + recoveryHtml() + utilitiesHtml() : "") +
      `</div>`
    );
  }

  function captureFlip() {
    flipRect = consoleEl.querySelector(".identity-inventory-wrap")?.getBoundingClientRect() ?? null;
  }

  function update() {
    const open = unlocked();
    consoleEl.dataset.session = open ? "unlocked" : "locked";
    patch(consoleEl, consoleHtml());
    if (open !== lastUnlocked) {
      lastUnlocked = open;
      if (open || wasUnlocked) consoleEl.querySelector(".identity-preview-context")?.focus({ preventScroll: true });
      wasUnlocked ||= open;
      const from = flipRect;
      const wrap = consoleEl.querySelector(".identity-inventory-wrap");
      flipRect = null;
      if (from && wrap && open && !reducedMotion()) {
        const to = wrap.getBoundingClientRect();
        if (to.width && to.height)
          wrap.animate(
            [
              {
                transform: `translate(${from.x - to.x}px,${from.y - to.y}px) scale(${from.width / to.width},${from.height / to.height})`,
              },
              { transform: "none" },
            ],
            { duration: 460, easing: "cubic-bezier(.2,.76,.23,1)" },
          );
      }
    }
    syncRegistry();
  }

  function exportBackup() {
    const address = S.backup.identity.address;
    download(S.backup, `${SITE.handle}-identity-${address.slice(PREFIX.length, PREFIX.length + 8)}-v1.json`);
    // The encrypted file left the device, unlocked or not: that is what makes replacing it safe.
    markExported(address);
    S.exported = true;
    if (!unlocked()) return update();
    S.message = "Encrypted backup downloaded. Keep the file and your passphrase somewhere safe, off this device.";
    update();
  }

  /* ---------- Events (delegated so they survive re-renders and remounts) ---------- */
  function matrixButtons() {
    return [...consoleEl.querySelectorAll(".identity-matrix button")];
  }
  function bindConsole(el) {
    el.addEventListener("click", (e) => {
      const cell = e.target.closest(".identity-matrix button");
      if (cell) {
        selected = matrixButtons().indexOf(cell);
        return update();
      }
      const action = e.target.closest("[data-action]")?.dataset.action;
      if (action === "lock") lock();
      else if ((action === "create" || action === "unlock") && S.account && S.storage === "ready" && !unlocked()) open();
      else if (action === "refresh") refresh();
      else if (action === "export" && S.backup) exportBackup();
      else if (action === "prepare" && S.backup && unlocked()) run(registerIdentity);
      else if (action === "revoke" && S.backup && unlocked()) run(revokeIdentity);
      else if (action === "prove" && S.backup && unlocked()) run(publishProof);
      else if (action === "download-proof" && S.lastProof) download(S.lastProof, `${SITE.handle}-proof-${S.lastProof.nonce}.json`);
    });
    el.addEventListener("focusin", (e) => {
      const cell = e.target.closest(".identity-matrix button");
      if (!cell) return;
      const i = matrixButtons().indexOf(cell);
      if (i !== selected) {
        selected = i;
        update();
      }
    });
    el.addEventListener("keydown", (e) => {
      const cell = e.target.closest(".identity-matrix button");
      if (!cell) return;
      const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -16, ArrowDown: 16 }[e.key];
      if (step === undefined && e.key !== "Home" && e.key !== "End") return;
      e.preventDefault();
      const list = matrixButtons();
      const i = list.indexOf(cell);
      const to = e.key === "Home" ? 0 : e.key === "End" ? list.length - 1 : Math.max(0, Math.min(list.length - 1, i + step));
      hovered = null;
      list[to]?.focus();
      update();
    });
    el.addEventListener("pointerover", (e) => {
      const cell = e.target.closest(".identity-matrix button");
      if (!cell || e.pointerType !== "mouse") return;
      const i = matrixButtons().indexOf(cell);
      if (i !== hovered) {
        hovered = i;
        update();
      }
    });
    el.addEventListener(
      "pointerleave",
      (e) => {
        if (e.target.classList?.contains("identity-matrix") && hovered !== null) {
          hovered = null;
          update();
        }
      },
      true,
    );
    // The two forms take a backup file; its passphrase is typed in the signer.
    el.addEventListener("submit", (e) => {
      const form = e.target;
      e.preventDefault();
      const data = new FormData(form);
      const file = data.get("backup");
      const replace = data.get("replace") === "on";
      form.reset();
      if (!(file instanceof File) || !file.size) return;
      if (form.dataset.form === "rotate") {
        if (S.backup && unlocked()) run((signal) => rotateIdentity(signal, file));
      } else open(file, replace);
    });
  }

  /* ---------- Wallet connection: remount the console per connected account ---------- */
  let accountKey = null;
  function mount(initial) {
    const account = wallet.address || null;
    const key = account ? `${wallet.name}:${account}` : "disconnected";
    if (key === accountKey) return;
    accountKey = key;
    op?.abort();
    op = null;
    loadCtl?.abort();
    registryCtl?.abort();
    registryCtl = null;
    registryFor = null;
    // The key in the signer belongs to the wallet that was connected: lock it.
    if (active || V.signer.unlocked) V.signer.lock();
    active = null;
    notice = "";
    S = freshState(account);
    selected = 0;
    hovered = null;
    flipRect = null;
    wasUnlocked = false;
    lastUnlocked = false;
    if (!initial) {
      // A new key in the original: build a fresh console so entry animations replay.
      const fresh = consoleEl.cloneNode(false);
      fresh.dataset.session = "locked";
      fresh.innerHTML = consoleHtml();
      consoleEl.replaceWith(fresh);
      consoleEl = fresh;
      bindConsole(fresh);
    }
    update();
    loadLocal();
    if (account) V.signer.preload();
  }

  bindConsole(consoleEl);
  mount(true);
  wallet.on(() => mount(false));
  // The signer wipes its key when the page is hidden; show the console locked if the page comes back.
  window.addEventListener("pagehide", () => (active || op) && lock());
  // The signer locked the key by itself after 15 minutes without use.
  V.signer.onLock(() => {
    if (!active) return;
    locked("Your key locked after 15 minutes without use. Unlock it again in the Veriq signer.");
    update();
  });

  /* ---------- Public proof verification ----------
     Checks a v1 proof file: the key matches the identity, the ML-DSA-44 signature is valid for the
     challenge, and (when the registry is deployed) the same digest is recorded on-chain. */
  async function checkProof(p) {
    const isHexN = (v, n) => typeof v === "string" && v.length === 2 * n && /^[a-f0-9]+$/.test(v);
    if (p?.version !== 1 || p?.type !== "veriq.proof") throw Error("This is not a version 1 Veriq proof file.");
    const walletAddr = validAddress(p.wallet);
    if (!walletAddr || !IDENTITY_RE.test(p.identity) || !isHexN(p.publicKey, PUBLIC_KEY_BYTES) || !isHexN(p.signature, 2420) || !/^\d+$/.test(String(p.nonce)))
      throw Error("The proof file is missing fields or has malformed values.");
    const pk = V.fromHex(p.publicKey);
    if (V.identityAddress(pk) !== p.identity) return "Invalid: the public key does not match the identity.";
    const fields = { chainId: p.chainId, registry: p.registry, wallet: walletAddr, identity: V.identityId(p.identity), nonce: BigInt(p.nonce), issuedAt: p.issuedAt, expiresAt: p.expiresAt };
    const digest = V.digests.proof(fields);
    if (!V.pq.verify(V.fromHex(p.signature), digest, pk)) return "Invalid: the ML-DSA-44 signature does not match the challenge.";
    const sigOk = `Signature valid · ${p.identity.slice(0, 27)}…`;
    if (Number(p.chainId) !== Number(window.Site.EVM.chainId) || String(p.registry).toLowerCase() !== V.registry.address)
      return `${sigOk} · issued for a different chain or registry, so it was not checked on-chain.`;
    if (!(await chainReady())) return `${sigOk} · the registry is not deployed, so there is no on-chain record to compare.`;
    const rec = await V.registry.proofOf(walletAddr, BigInt(p.nonce));
    if (!rec) return `${sigOk} · not published on-chain.`;
    if (rec.digest !== "0x" + V.toHex(digest)) return `${sigOk} · but the on-chain record #${p.nonce} is a different proof.`;
    return `${sigOk} · published on-chain ${window.Site.when(rec.publishedAt * 1e3)}.`;
  }

  /* ---------- Public proof verification form ---------- */
  const verifyForm = main.querySelector("#verify-proof form");
  if (verifyForm) {
    const button = verifyForm.querySelector('button[type="submit"]');
    const feedback = verifyForm.querySelector(".identity-feedback");
    let verifying = false;
    const show = (busy, text) => {
      verifying = busy;
      button.disabled = busy;
      button.textContent = busy ? "Verifying…" : "Verify proof";
      feedback.textContent = text;
    };
    verifyForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (verifying) return;
      const text = String(new FormData(verifyForm).get("proof") ?? "");
      let result = "";
      show(true, "");
      try {
        result = await checkProof(JSON.parse(text));
      } catch (err) {
        result = err instanceof SyntaxError ? "Paste the contents of a proof file (JSON)." : errorText(err, "Verification could not be completed.");
      } finally {
        show(false, result);
      }
    });
  }
})();
