/* Test your backup: opens an encrypted identity backup in memory with its passphrase, exactly as the Identity page
   restores one (PBKDF2-SHA-256, 600,000 rounds → AES-256-GCM, the identity as additional data), rebuilds the
   ML-DSA-44 key from the seed, checks it against the file and signs a test message with it. Then it reads the
   registry (and, on mainnet, the vault and the bond) for that identity. Nothing is imported, saved or sent from a
   wallet; the seed and the secret key are overwritten with zeros when the test ends. */
(() => {
  "use strict";
  const { esc, explorerUrl, validAddress, EVM } = window.Site;
  const V = window.Veriq;
  const SITE = window.SITE;
  const root = document.querySelector("main.backup-page");
  if (!root || !V) return;
  const $ = (k) => root.querySelector(`[data-backup="${k}"]`);
  const fileInput = $("file");
  const form = $("form");
  const pass = $("passphrase");
  const testBtn = $("test");
  const list = $("steps");
  const summary = $("summary");
  const message = $("message");
  const progress = $("progress");
  const utf8 = (s) => new TextEncoder().encode(s);
  const isHex = (v, bytes) => typeof v === "string" && v.length === 2 * bytes && /^[a-f0-9]+$/.test(v);
  const short = (a) => (a ? `${a.slice(0, 8)}…${a.slice(-6)}` : "");
  const shortId = (id) => `${V.PREFIX}${String(id).replace(/^0x/, "").replace(V.PREFIX, "").slice(0, 8)}…`;
  const ticker = `$${(SITE.token?.ticker || "VERIQ").replace(/^\$/, "")}`;
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const when = (iso) => {
    const d = new Date(iso);
    return Number.isFinite(d.getTime()) ? d.toLocaleString("en-US", { dateStyle: "long", timeStyle: "short" }) : "";
  };

  /* ---------- The backup format (the same rules as the Identity page) ---------- */
  const vaultData = (id) => utf8(JSON.stringify(["Veriq Identity Vault v1", id.wallet, id.address, id.publicKey, id.createdAt]));
  async function passphraseKey(passphrase, salt) {
    const raw = utf8(passphrase);
    try {
      const base = await crypto.subtle.importKey("raw", raw, "PBKDF2", false, ["deriveKey"]);
      return await crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 6e5 }, base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
    } finally {
      raw.fill(0);
    }
  }
  function parseBackup(text) {
    if (text.length > 1e4) throw Error("This file is larger than an identity backup.");
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw Error("This file is not valid backup JSON.");
    }
    const id = data?.identity;
    if (
      data?.version !== 1 ||
      !id ||
      typeof id.address !== "string" ||
      !V.IDENTITY_RE.test(id.address) ||
      !isHex(id.publicKey, V.PUBLIC_KEY_BYTES) ||
      typeof id.wallet !== "string" ||
      validAddress(id.wallet) !== id.wallet ||
      typeof id.createdAt !== "string" ||
      !Number.isFinite(Date.parse(id.createdAt)) ||
      new Date(id.createdAt).toISOString() !== id.createdAt ||
      !isHex(data.salt, 16) ||
      !isHex(data.iv, 12) ||
      !isHex(data.ciphertext, 48)
    )
      throw Error(`This file is not a supported ${SITE.short} encrypted backup. It may be a proof or another file.`);
    return {
      identity: { address: id.address, publicKey: id.publicKey, wallet: id.wallet, createdAt: id.createdAt },
      salt: data.salt,
      iv: data.iv,
      ciphertext: data.ciphertext,
    };
  }
  async function decryptSeed(backup, passphrase) {
    let key;
    try {
      key = await passphraseKey(passphrase, V.fromHex(backup.salt));
    } catch {
      throw Error("This browser could not derive a key from the passphrase.");
    }
    try {
      const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: V.fromHex(backup.iv), additionalData: vaultData(backup.identity) }, key, V.fromHex(backup.ciphertext));
      return new Uint8Array(plain);
    } catch {
      return null; // a wrong passphrase, or a file changed after it was written
    }
  }

  /* ---------- Steps ---------- */
  const STEPS = [
    { key: "format", title: "The file is an identity backup", text: "Version 1, with the identity, a salt, an IV and the encrypted 32-byte seed." },
    { key: "open", title: "The passphrase opens it", text: "AES-256-GCM decrypts the seed only with the right passphrase and only if no byte of the file was changed." },
    { key: "key", title: "The key matches its identity", text: "The seed rebuilds the ML-DSA-44 key pair; its public key and identity must equal the ones in the file." },
    { key: "sign", title: "The key signs", text: "The rebuilt key signs a test message, and the signature is checked against the public key in the file." },
    { key: "registry", title: `Registered on ${EVM.name}`, text: "The registry is asked which identity the backup’s wallet is registered with." },
    { key: "held", title: `What this key controls on ${EVM.name}`, text: "Assets that only an ML-DSA-44 signature from this key can move." },
  ];
  const LABEL = { done: "Passed", fail: "Failed", warn: "Check", info: "Read", skip: "Not run", busy: "Checking", todo: "To do" };
  let states = STEPS.map(() => ({ state: "todo" }));
  function render() {
    const done = states.slice(0, 4).filter((s) => s.state === "done").length;
    list.innerHTML = STEPS.map((step, i) => {
      const s = states[i];
      return (
        `<li class="deploy-item" data-step="${step.key}" data-done="${s.state === "done"}" data-state="${s.state}"><div class="deploy-item-main"><span class="deploy-index">${s.state === "done" ? "✓" : s.state === "fail" ? "✕" : i + 1}</span>` +
        `<div><h3>${esc(step.title)}</h3><p>${esc(step.text)}</p>${s.note ? `<small>${s.note}</small>` : ""}</div>` +
        `<span class="deploy-state">${esc(LABEL[s.state] || s.state)}</span></div></li>`
      );
    }).join("");
    if (states.some((s) => s.state !== "todo")) progress.textContent = `${done} of 4 backup checks passed`;
  }
  function set(i, state, note = "") {
    states[i] = { state, note };
    render();
  }
  function conclude(kind, html) {
    summary.hidden = false;
    summary.dataset.state = kind;
    summary.innerHTML = html;
  }

  /* ---------- File ---------- */
  let backup = null;
  let running = null;
  let loadSeq = 0;
  function reset({ keepFile = false } = {}) {
    loadSeq++;
    running?.abort();
    running = null;
    pass.value = "";
    if (!keepFile) {
      backup = null;
      fileInput.value = "";
      $("file-facts").hidden = true;
      $("file-state").textContent = "No file yet";
      pass.disabled = true;
      testBtn.disabled = true;
      $("pass-state").textContent = "Choose a file first";
    }
    states = STEPS.map(() => ({ state: "todo" }));
    list.innerHTML = '<li class="deploy-empty">Choose a backup file and enter its passphrase.</li>';
    progress.textContent = "Not tested yet";
    summary.hidden = true;
    summary.textContent = "";
    message.textContent = "";
    message.dataset.error = "false";
  }

  fileInput.addEventListener("change", async () => {
    const file = fileInput.files?.[0];
    if (!file) return reset(); // the picker was cancelled
    reset({ keepFile: true });
    backup = null;
    const seq = loadSeq;
    try {
      if (file.size > 1e4) throw Error("This file is larger than an identity backup.");
      const text = await file.text();
      if (seq !== loadSeq) return;
      backup = parseBackup(text);
    } catch (err) {
      if (seq !== loadSeq) return;
      $("file-facts").hidden = true;
      $("file-state").textContent = "Not a backup";
      pass.disabled = true;
      testBtn.disabled = true;
      states[0] = { state: "fail", note: esc(err.message) };
      render();
      progress.textContent = "Stopped at step 1";
      conclude("bad", "This file cannot be tested. Choose the file the Identity page saved when you exported the backup.");
      return;
    }
    const id = backup.identity;
    $("f-wallet").innerHTML = `<code>${esc(id.wallet)}</code>`;
    $("f-identity").innerHTML = `<code>${esc(shortId(id.address))}</code>`;
    $("f-created").textContent = when(id.createdAt);
    $("file-facts").hidden = false;
    $("file-state").textContent = file.name.length > 42 ? `${file.name.slice(0, 40)}…` : file.name;
    pass.disabled = false;
    testBtn.disabled = false;
    $("pass-state").textContent = "Ready";
    states[0] = { state: "done", note: `Wallet <code>${esc(short(id.wallet))}</code> · identity <code>${esc(shortId(id.address))}</code>` };
    render();
    pass.focus();
  });

  /* ---------- The test ---------- */
  async function onChain(idHex, wallet, signal) {
    const st = await V.status(signal);
    if (!st.registry) throw Error(`The ${SITE.short} contracts are not deployed on ${EVM.name}.`);
    const rec = await V.registry.identityOf(wallet, signal);
    if (rec.registered && rec.identity.toLowerCase() === idHex) {
      const since = rec.registeredAt ? ` since ${new Date(rec.registeredAt * 1000).toLocaleDateString("en-US", { dateStyle: "long" })}` : "";
      set(4, "done", `Wallet <a href="${esc(explorerUrl("address", wallet))}" target="_blank" rel="noreferrer"><code>${esc(short(wallet))}</code></a> is registered with this identity${esc(since)}.`);
    } else if (rec.registered) {
      set(4, "warn", `Wallet <code>${esc(short(wallet))}</code> is now registered with another identity, <code>${esc(shortId(rec.identity))}</code>. This backup holds a different key (an earlier one, or one never registered): keep it while anything below is still held under its identity.`);
    } else {
      const other = window.Site.NETWORKS?.testnet ? ` If you registered on ${EVM.testnet ? "mainnet" : "the testnet"}, switch networks in the menu and test again.` : "";
      set(4, "warn", `No identity is registered for wallet <code>${esc(short(wallet))}</code> on ${esc(EVM.name)}.${esc(other)}`);
    }

    // What only this key can move: vault balances, and on mainnet the bonds.
    const rows = [];
    if (st.vault) {
      const eth = await V.vault.balanceOf(idHex, V.ETH, signal);
      rows.push(`Vault: ${V.formatUnits(eth, 18, 6)} ${EVM.currency}`);
      const token = V.bond.token;
      if (token && !EVM.testnet && (await V.isDeployed(token, signal))) {
        const [dec] = await V.read(token, "decimals()", [], [], ["uint8"], signal);
        const d = Number(dec);
        const held = await V.vault.balanceOf(idHex, token, signal);
        rows.push(`Vault: ${V.formatUnits(held, d, 4)} ${ticker}`);
        if (await V.isDeployed(V.bond.address, signal)) {
          const sum = await V.bond.summary(idHex, signal);
          const open = sum.bonds.filter((b) => !b.released).length;
          rows.push(
            open
              ? `Bonds: ${open} open · ${V.formatUnits(sum.locked, d, 4)} ${ticker} locked, ${V.formatUnits(sum.unlocked, d, 4)} ${ticker} ready to release`
              : `Bonds: none open`,
          );
        }
      }
    }
    if (!rows.length) set(5, "skip", `The vault is not deployed on ${esc(EVM.name)}.`);
    else set(5, "info", rows.map(esc).join(" · "));
    return rec;
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!backup) return;
    const passphrase = pass.value;
    if (!passphrase) {
      message.dataset.error = "true";
      message.textContent = "Enter the passphrase of this backup.";
      return;
    }
    running?.abort();
    const controller = new AbortController();
    running = controller;
    const { signal } = controller;
    message.textContent = "";
    message.dataset.error = "false";
    summary.hidden = true;
    for (let i = 1; i < STEPS.length; i++) states[i] = { state: "todo" };
    testBtn.disabled = true;
    pass.disabled = true;
    const id = backup.identity;
    let seed = null;
    let keys = null;
    try {
      set(1, "busy", "Deriving the key from your passphrase (600,000 rounds of PBKDF2)…");
      await tick();
      if (signal.aborted) return;
      seed = await decryptSeed(backup, passphrase);
      if (signal.aborted) return;
      if (!seed) {
        set(1, "fail", "The passphrase is wrong, or the file was changed after it was written. Try again, checking capital letters and spaces.");
        for (let i = 2; i < STEPS.length; i++) states[i] = { state: "skip", note: "Needs step 2." };
        render();
        conclude("bad", "This backup did not open. If no passphrase you know opens it, it cannot restore the key: while the identity is still in a browser, export a new backup from the Identity page.");
        return;
      }
      set(1, "done", "Decrypted 32 bytes.");

      set(2, "busy", "Rebuilding the ML-DSA-44 key pair…");
      set(3, "busy", "Signing a test message…");
      await tick();
      if (signal.aborted) return;
      if (seed.length !== 32) throw Error("The decrypted seed is not 32 bytes.");
      // Key, comparison and test signature run with no await in between, so the secret key lives only for this block.
      keys = V.pq.keygen(seed);
      seed.fill(0);
      const pkHex = V.toHex(keys.publicKey);
      const same = pkHex === id.publicKey && V.identityAddress(keys.publicKey) === id.address;
      const probe = utf8(`${SITE.short} backup test ${new Date().toISOString()}`);
      const signature = same ? V.pq.sign(probe, keys.secretKey) : null;
      keys.secretKey.fill(0);
      if (!same) {
        set(2, "fail", "The rebuilt public key differs from the one in the file. The file may have been altered.");
        for (let i = 3; i < STEPS.length; i++) states[i] = { state: "skip", note: "Needs step 3." };
        render();
        conclude("bad", "This backup does not match its identity. Do not rely on it.");
        return;
      }
      set(2, "done", `Public key ${V.PUBLIC_KEY_BYTES.toLocaleString("en-US")} bytes, identical · identity <code>${esc(shortId(id.address))}</code>`);
      if (!V.pq.verify(signature, probe, V.fromHex(id.publicKey))) {
        set(3, "fail", "The test signature did not verify.");
        for (let i = 4; i < STEPS.length; i++) states[i] = { state: "skip", note: "Needs step 4." };
        render();
        conclude("bad", "The key in this backup did not produce a valid signature. Do not rely on it.");
        return;
      }
      set(3, "done", `A ${V.SIGNATURE_BYTES.toLocaleString("en-US")}-byte signature, valid under the public key in the file.`);

      set(4, "busy", `Reading the registry on ${esc(EVM.name)}…`);
      states[5] = { state: "busy", note: "" };
      render();
      let rec = null;
      try {
        rec = await onChain(V.identityId(id.address).toLowerCase(), id.wallet, signal);
      } catch (err) {
        if (signal.aborted) return;
        for (const i of [4, 5]) if (states[i].state === "busy" || states[i].state === "todo") states[i] = { state: "warn", note: "Could not be read." };
        render();
        message.dataset.error = "true";
        message.textContent = err instanceof Error && !(err instanceof TypeError) ? err.message : `Could not reach ${EVM.name}. The backup itself passed; check your connection to read the registry.`;
      }
      if (signal.aborted) return;
      const matches = rec?.registered && rec.identity.toLowerCase() === V.identityId(id.address).toLowerCase();
      if (rec?.registered && !matches) {
        conclude(
          "warn",
          `<strong>This backup opens, but it is not the key registered to your wallet now.</strong> It holds the ML-DSA-44 key of identity <code>${esc(shortId(id.address))}</code>; ` +
            `on ${esc(EVM.name)} the wallet is registered with <code>${esc(shortId(rec.identity))}</code>. Keep this file while anything is held under its identity, and test the backup of the current key too.`,
        );
        return;
      }
      conclude(
        "ok",
        `<strong>This backup works.</strong> It opens with your passphrase and holds the ML-DSA-44 key of identity <code>${esc(shortId(id.address))}</code>` +
          (matches ? `, the identity registered to your wallet on ${esc(EVM.name)}.` : ".") +
          " Keep it where it is, with a second copy somewhere else.",
      );
    } catch (err) {
      if (signal.aborted) return;
      for (let i = 0; i < STEPS.length; i++) if (states[i].state === "busy") states[i] = { state: "fail", note: "Stopped by the error below." };
      render();
      message.dataset.error = "true";
      message.textContent = err instanceof Error ? err.message : "The test stopped.";
    } finally {
      seed?.fill(0);
      keys?.secretKey?.fill(0);
      pass.value = "";
      if (running === controller) {
        running = null;
        pass.disabled = !backup;
        testBtn.disabled = !backup;
      }
    }
  });

  $("clear").addEventListener("click", () => reset());
  window.addEventListener("pagehide", () => {
    pass.value = "";
  });
})();
