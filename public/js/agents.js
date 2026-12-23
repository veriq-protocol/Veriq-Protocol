/* Agents page (/agents): the launched agents, read from the launchpad contract, and the launch flow:
   1. make a new ML-DSA-44 key in the Veriq signer (its encrypted file downloads at once) or open a key file
      there; the passphrase is typed in the signer's frame, and the key stays there, never in this page;
   2. name, ticker and profile, checked with the contract's own rules;
   3. an optional picture from the gallery, cropped and shrunk in the browser to fit 12,288 bytes;
   4. an optional creator tax (0% to 10% of each buy and sell) and its fee recipient;
   5. an optional first buy, quoted with the pool's maths;
   6. the signer shows the launch and signs it after a click on Sign there (the digest checked against the
      contract's launchDigest first, the signature against the key here), and the connected wallet sends it.
   New agents launch on version 3 (a Uniswap v4 pool each) once it is deployed here, else on version 2.
   The list shows the agents of both, version 3's first. */
(() => {
  "use strict";
  const V = window.Veriq;
  const U = window.AgentsUI;
  const main = document.querySelector("main.agents-page:not(.agent-page)");
  if (!main || !V || !U) return;
  const { esc, wallet, EVM, openWalletDialog, validAddress } = window.Site;
  const $ = (k) => main.querySelector(`[data-agents="${k}"]`);
  let A = V.agents; // the launchpad new agents launch on (set once the network is read)
  const PAGE = 24;
  const S = {
    live: null,
    count: 0,
    loaded: [],
    sources: [], // per deployed launchpad, newest version first: { L, count, next }
    key: null, // { identity, publicKey } of the agent being launched; the key itself is unlocked in the Veriq signer
    keyFile: null, // its key file (encrypted), for copying as text
    keyBusy: false, // the signer is making or opening a key
    keyTaken: null, // { id, version } of the agent already using this key, or null
    fresh: false, // the key was made here (its file was just downloaded)
    symbolState: null, // null | "checking" | "free" | "taken" | "unchecked" (the check failed; the launch checks again)
    loadingMore: false,
    image: null, // { bytes, type, size, url } of the chosen picture, already shrunk to fit
    imageNote: "",
    imageBad: false,
    feeMode: "wallet", // "wallet" | "other" | "treasury"
    busy: false,
    error: "",
    note: "",
  };

  /* ---------- The list ---------- */
  function card(a) {
    const pct = U.soldPercent(a.tokenReserve);
    const v3 = a.version === 3;
    return (
      `<li><a class="agents-card" href="${esc(U.agentHref(a.id, a.version))}">` +
      `<div class="agents-card-top">${U.avatar(a, U.imageUrl(null, a.image))}<h3>${U.text(a.name)}</h3><span class="agents-no">${v3 ? "" : "v2 "}#${a.id}</span></div>` +
      `<span class="agents-ticker">$${esc(a.symbol)}</span>` +
      `<p>${a.profile ? U.text(a.profile) : "No profile yet."}</p>` +
      `<div class="agents-meter" aria-hidden="true"><i style="width:${Math.min(100, pct).toFixed(2)}%"></i></div>` +
      `<dl><dt>Sold</dt><dd>${pct.toLocaleString("en-US", { maximumFractionDigits: 2 })}%</dd><dt>${v3 ? "ETH in its pool" : "ETH on the curve"}</dt><dd>${esc(U.fmtEth(a.ethReserve, 4))}</dd><dt>Creator tax</dt><dd>${a.taxBps ? esc(U.taxText(a.taxBps)) : "None"}</dd><dt>Launched</dt><dd>${esc(U.date(a.launchedAt))}</dd></dl>` +
      `</a></li>`
    );
  }
  function renderList() {
    const q = $("filter").value.trim().toLowerCase();
    const shown = q ? S.loaded.filter((a) => a.name.toLowerCase().includes(q) || a.symbol.toLowerCase().includes(q)) : S.loaded;
    let empty = "";
    if (!shown.length) {
      if (S.live === false) empty = `The launchpad is not on ${esc(EVM.name)} yet, so there are no agents here.`;
      else if (!S.count) empty = `No agent has been launched on ${esc(EVM.name)} yet. <a href="#launch">Launch the first one</a>.`;
      else empty = left() > 0 ? "None of the agents loaded so far matches. Clear the filter to load older ones." : "No agent matches.";
    }
    $("list").innerHTML = shown.length ? shown.map(card).join("") : `<li class="agents-empty">${empty}</li>`;
    $("more-bar").hidden = left() <= 0 || !!q;
  }
  const left = () => S.sources.reduce((n, src) => n + src.next, 0);
  // The next page of agents: the newest launchpad's first, newest agent first, then the older launchpad's.
  async function more() {
    if (S.loadingMore || left() <= 0) return;
    S.loadingMore = true;
    const btn = $("more");
    if (btn) btn.disabled = true;
    const list = [];
    try {
      for (const src of S.sources) {
        while (src.next > 0 && list.length < PAGE) {
          const start = Math.max(0, src.next - (PAGE - list.length));
          const got = await src.L.list(start, src.next - start);
          list.push(...got.reverse());
          src.next = start;
        }
      }
      S.loaded.push(...list);
    } finally {
      S.loadingMore = false;
      if (btn) btn.disabled = false;
    }
    renderList();
    // Pictures load after the cards, a few at a time; each replaces its card's placeholder.
    U.pictures(list, (a, url) => {
      const el = $("list").querySelector(`.agents-avatar[data-image="${a.image}"]`);
      if (el) el.outerHTML = U.avatar(a, url);
    });
  }
  async function loadList() {
    try {
      const [live3, live2] = await Promise.all([U.deployed(undefined, V.agents), U.deployed(undefined, V.agentsV2)]);
      A = live3 || !live2 ? V.agents : V.agentsV2;
      S.live = live3 || live2;
      const n = $("notice");
      const contracts = `<a href="${esc(window.Site.withNetwork("/deploy/"))}">Contracts page</a>`;
      if (!S.live) {
        $("net").textContent = `Not on ${EVM.name} yet`;
        n.hidden = false;
        n.innerHTML = `The agent launchpad (version 3, which gives every agent its own Uniswap v4 pool) is not deployed on ${esc(EVM.name)} yet. Its address is fixed (<code>${esc(V.agents.address || "")}</code>), and anyone can deploy it from the ${contracts}. Until then nothing here can be launched or traded.`;
        S.sources = [];
        renderList();
        return render();
      }
      n.hidden = live3;
      if (!live3)
        n.innerHTML = `New agents launch on version 2 of the launchpad, with its own price curve, until version 3 is deployed on ${esc(EVM.name)}. Version 3 opens a Uniswap v4 pool for every agent; anyone can deploy it from the ${contracts}.`;
      if (value("symbol").trim()) checkSymbol(); // typed before the launchpad was found
      const live = [live3 && V.agents, live2 && V.agentsV2].filter(Boolean);
      const counts = await Promise.all(live.map((L) => L.count()));
      S.sources = live.map((L, i) => ({ L, count: counts[i], next: counts[i] }));
      S.count = counts.reduce((x, y) => x + y, 0);
      $("net").textContent = `${S.count.toLocaleString("en-US")} agent${S.count === 1 ? "" : "s"} on ${EVM.name}`;
      S.loaded = [];
      if (S.count) await more();
      else renderList();
    } catch (err) {
      $("net").textContent = `${EVM.name} could not be reached`;
      $("list").innerHTML = `<li class="agents-empty">The agents could not be read: ${esc(err.message)}. <button type="button" class="deploy-button" data-agents="retry">Try again</button></li>`;
    }
    render();
  }

  /* ---------- The launch ---------- */
  const value = (k) => $(k).value;
  function buyWei() {
    const t = value("buy").trim();
    if (!t) return 0n;
    return V.parseUnits(t, 18);
  }
  function details() {
    const name = value("name");
    const symbol = value("symbol").trim();
    const profile = value("profile");
    const errors = {
      name: name ? A.checkName(name) : "Give the agent a name.",
      symbol: symbol ? A.checkSymbol(symbol) : "Choose a ticker.",
      profile: A.checkText(profile, A.MAX_PROFILE),
    };
    if (!errors.symbol && S.symbolState === "taken") errors.symbol = "Another agent already has this ticker.";
    let buy = 0n;
    let buyError = null;
    try {
      buy = buyWei();
    } catch (err) {
      buyError = err.message;
    }
    const tokens = buy ? A.quote.buy(0n, A.START_RESERVE, buy) : 0n;
    if (!buyError && tokens > A.MAX_LAUNCH_BUY) buyError = "That would buy more than 10% of the supply. Use at most 0.1111 ETH.";
    // Creator tax and its recipient. Without a tax nothing can accrue, so the recipient is the treasury.
    let taxBps = 0;
    let taxError = null;
    try {
      taxBps = U.parseTax(value("tax"));
    } catch (err) {
      taxError = err.message;
    }
    let feeTo = V.ETH;
    let feeError = null;
    if (taxBps && S.feeMode === "wallet") feeTo = wallet.address || null;
    else if (taxBps && S.feeMode === "other") {
      const raw = value("fee-address").trim();
      feeTo = validAddress(raw);
      if (!feeTo) feeError = raw ? "That is not an address: 0x and 40 hexadecimal characters." : "Enter the address that receives the tax.";
      else if (A.address && feeTo.toLowerCase() === A.address.toLowerCase()) feeError = "The launchpad itself cannot be the fee recipient.";
      else if (feeTo.toLowerCase() === String(V.deployments?.contracts?.vault?.address || "").toLowerCase()) feeError = "The vault itself cannot be the fee recipient. Choose the agent’s treasury instead.";
      else if (feeTo === V.ETH) feeError = "That is the zero address. Choose the agent’s treasury instead.";
    }
    const image = S.image?.bytes || new Uint8Array();
    const ok = !errors.name && !errors.symbol && !errors.profile && !buyError && !taxError && !feeError && !S.imageBad;
    return { name, symbol, profile, buy, tokens, errors, buyError, taxBps, taxError, feeTo, feeError, image, ok };
  }
  function note(el, text, state) {
    el.textContent = text;
    if (state) el.dataset.state = state;
    else delete el.dataset.state;
  }
  function render() {
    const d = details();
    const keyReady = !!S.key && S.keyTaken === null && (!S.fresh || $("saved").checked);
    main.querySelector('[data-step="key"]').dataset.done = String(keyReady);
    const symbolOk = S.symbolState === "free" || S.symbolState === "unchecked";
    main.querySelector('[data-step="details"]').dataset.done = String(d.ok && symbolOk);
    main.querySelector('[data-step="image"]').dataset.done = String(!!S.image);
    main.querySelector('[data-step="tax"]').dataset.done = String(!d.taxError && !d.feeError && value("tax").trim() !== "");
    main.querySelector('[data-step="buy"]').dataset.done = String(!d.buyError && d.ok);
    // Field notes.
    note($("name-note"), value("name") ? d.errors.name || "This name is allowed." : "1 to 32 characters: letters, digits, spaces and ASCII punctuation.", value("name") ? (d.errors.name ? "bad" : "ok") : null);
    const sym = value("symbol").trim();
    note(
      $("symbol-note"),
      !sym
        ? "1 to 10 capital letters and digits, first come, first served."
        : d.errors.symbol || (S.symbolState === "checking" ? "Checking whether it is free…" : S.symbolState === "free" ? "Free on this network." : S.symbolState === "unchecked" ? "Could not be checked just now; it is checked again right before the launch." : S.live === false ? "The launchpad is not deployed here, so it cannot be checked." : "Allowed."),
      sym ? (d.errors.symbol ? "bad" : S.symbolState === "free" ? "ok" : null) : null,
    );
    const bytes = new TextEncoder().encode(value("profile")).length;
    note($("profile-note"), d.errors.profile || `${bytes} of 512 bytes. The agent’s key can change it later.`, d.errors.profile ? "bad" : null);
    note(
      $("buy-note"),
      d.buyError || (d.buy ? `About ${U.fmtTokens(d.tokens, 0)} tokens (${(Number((d.tokens * 10000n) / A.SUPPLY) / 100).toLocaleString("en-US")}% of the supply) for your wallet.` : "Leave empty to launch without buying."),
      d.buyError ? "bad" : d.buy ? "ok" : null,
    );
    // Picture.
    const pre = $("image-preview");
    pre.innerHTML = S.image ? `<img src="${esc(S.image.url)}" alt="The chosen picture" />` : "<b>?</b>";
    note($("image-note"), S.imageNote || "Any picture your browser can open. Leave empty for none.", S.imageBad ? "bad" : S.image ? "ok" : null);
    $("image-clear").hidden = !S.image;
    // Tax and fee recipient.
    note(
      $("tax-note"),
      d.taxError || (d.taxBps ? `${U.taxText(d.taxBps)} of every buy and sell after the launch, for good. A 1 ETH buy pays ${U.fmtEth(A.tax(10n ** 18n, d.taxBps), 4)} ETH of tax.` : "0 to 10, up to two decimals. Leave empty for no tax."),
      d.taxError ? "bad" : d.taxBps ? "ok" : null,
    );
    $("fee-wrap").hidden = !d.taxBps;
    for (const m of ["wallet", "other", "treasury"]) $(`fee-${m}`).setAttribute("aria-pressed", String(S.feeMode === m));
    $("fee-address-wrap").hidden = S.feeMode !== "other";
    note(
      $("fee-note"),
      d.feeError ||
        (S.feeMode === "wallet"
          ? wallet.address
            ? `The tax goes to the wallet that sends the launch, ${U.short(wallet.address)}, which collects it from the agent’s page.`
            : "The tax goes to the wallet that sends the launch. Connect it to see which."
          : S.feeMode === "treasury"
          ? "The tax goes into the vault under the agent’s identity, where only the agent’s key can withdraw it."
          : d.feeTo
          ? `The tax goes to ${d.feeTo}, which collects it itself: use a wallet you control. Check it twice.`
          : ""),
      d.feeError ? "bad" : null,
    );
    // Key line.
    const line = $("keyline");
    line.hidden = !S.key;
    if (S.key) {
      line.innerHTML =
        `<b>Agent identity</b><span>${esc(V.identityFromId(S.key.identity))}</span>` +
        (S.keyTaken !== null ? `<span>This key is tied to <a href="${esc(U.agentHref(S.keyTaken.id, S.keyTaken.version))}">${S.keyTaken.version === A.version ? "" : "version 2’s "}agent #${S.keyTaken.id}</a>, now or from before a change of key. Make a new key to launch another agent.</span>` : "");
    }
    $("saved-wrap").hidden = !(S.key && S.fresh);
    $("copy-wrap").hidden = !(S.key && S.keyFile);
    $("make-key").disabled = $("open-key").disabled = S.keyBusy || S.busy;
    // Summary.
    const rows = [
      ["Network", `${esc(EVM.name)} · chain ${EVM.chainId}`],
      ["Launchpad", A.address ? `<code>${esc(A.address)}</code>` : "—"],
      ["Agent", d.name && !d.errors.name ? `${U.text(d.name)} · $${esc(d.symbol || "?")}` : "—"],
      ["Creator (sends it)", wallet.address ? `<code>${esc(wallet.address)}</code>` : "Connect a wallet"],
      ["Supply", A.version === 3 ? "1,000,000,000 tokens, all in the agent’s own Uniswap v4 pool, locked for good" : "1,000,000,000 tokens, all on the curve"],
      ["Picture", S.image ? `${esc(S.image.type.replace("image/", "").toUpperCase())}, ${S.image.size}×${S.image.size}, ${S.image.bytes.length.toLocaleString("en-US")} bytes, stored on-chain` : "None"],
      [
        "Creator tax",
        d.taxError
          ? "—"
          : d.taxBps
          ? `${esc(U.taxText(d.taxBps))} of each buy and sell → ${
              S.feeMode === "treasury" ? "the agent’s treasury" : d.feeTo ? `<code>${esc(d.feeTo)}</code>${S.feeMode === "wallet" ? " (your wallet)" : ""}` : "your wallet"
            }`
          : "None",
      ],
      ["First buy", d.buy && !d.buyError ? `${esc(U.fmtEth(d.buy))} ETH → ${A.version === 3 ? "about " : ""}${esc(U.fmtTokens(d.tokens, 0))} tokens, no tax` : "None"],
    ];
    $("summary").innerHTML = rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("");
    const btn = $("launch");
    const missing = S.live === false ? "not deployed" : !keyReady ? "key" : !d.ok ? "details" : !symbolOk ? "ticker" : null;
    btn.disabled = S.busy || !!missing;
    btn.textContent = S.busy ? "Launching…" : !wallet.address && !missing ? "Connect a wallet to launch" : "Launch the agent";
    const st = $("launch-status");
    st.dataset.error = String(!!S.error);
    st.innerHTML = S.error ? esc(S.error) : S.note;
  }

  // The agent that holds a ticker (bySymbol) or key identity (byIdentity) on the launchpad new agents use,
  // or, when that is version 3, on version 2: the contracts keep separate lists, but this page does not
  // give a second agent a ticker or key that a version 2 agent already has. { id, version } or null.
  async function owner(lookup, value) {
    const id = await A[lookup](value);
    if (id !== null) return { id, version: A.version };
    if (A.version === 3 && S.sources.some((x) => x.L === V.agentsV2)) {
      const old = await V.agentsV2[lookup](value);
      if (old !== null) return { id: old, version: 2 };
    }
    return null;
  }

  // Ticker availability, read from the contract after typing stops.
  let symbolTimer = 0;
  let symbolSeq = 0;
  function checkSymbol() {
    clearTimeout(symbolTimer);
    const sym = value("symbol").trim();
    S.symbolState = null;
    if (!sym || A.checkSymbol(sym) || !S.live) return render();
    S.symbolState = "checking";
    render();
    const seq = ++symbolSeq;
    symbolTimer = setTimeout(async () => {
      try {
        const taken = await owner("bySymbol", sym);
        if (seq !== symbolSeq) return;
        S.symbolState = taken === null ? "free" : "taken";
      } catch {
        if (seq === symbolSeq) S.symbolState = "unchecked";
      }
      render();
    }, 450);
  }

  async function keyInUse() {
    S.keyTaken = null;
    if (S.key && S.live) {
      try {
        S.keyTaken = await owner("byIdentity", S.key.identity);
      } catch {}
    }
  }
  function setKey(key, fresh, file = null) {
    S.key = key;
    S.keyFile = file;
    S.fresh = fresh;
    S.keyTaken = null;
    $("saved").checked = false;
    $("copy-box").hidden = true;
    $("copy-box").value = "";
  }
  // The key locked in the signer (15 minutes without use, or the page left): its file opens it again.
  function keyLocked(message) {
    setKey(null, false);
    const st = $("key-status");
    st.dataset.error = "false";
    st.textContent = message;
  }
  const keyNote = () => {
    const sym = value("symbol").trim();
    return { name: value("name").trim() || undefined, symbol: !A.checkSymbol(sym) ? sym : undefined };
  };
  // A new key, made and encrypted in the Veriq signer with a passphrase typed there. The page gets the public
  // key and the encrypted file, which downloads at once; the signer keeps the key unlocked for the launch.
  async function makeKey() {
    if (S.keyBusy) return;
    const st = $("key-status");
    const note = keyNote();
    S.keyBusy = true;
    st.dataset.error = "false";
    st.textContent = "Choose the key file’s passphrase in the Veriq signer. The key is made and encrypted there.";
    render();
    try {
      const r = await V.signer.create({ format: "agent", note });
      const key = U.signerKey(r);
      setKey(key, true, r.file);
      const name = U.keyFileName(key.identity, note.symbol);
      U.download(r.file, name);
      st.textContent = `Key made in the Veriq signer, which keeps it unlocked for the launch. Its encrypted file (${name}) was downloaded: move it somewhere safe. If this browser saved no file, press “Copy the key file’s text” and keep that text instead.`;
      await keyInUse();
    } catch (err) {
      st.dataset.error = String(!U.cancelled(err));
      st.textContent = U.cancelled(err) ? "" : err.message;
    } finally {
      S.keyBusy = false;
    }
    render();
  }
  // A key file chosen or pasted here (it is encrypted), unlocked in the Veriq signer with its passphrase.
  async function openKey() {
    if (S.keyBusy) return;
    const st = $("key-status");
    S.keyBusy = true;
    st.dataset.error = "false";
    st.textContent = "";
    render();
    try {
      const { file } = await U.keyFile($("file"), $("file-text"));
      st.textContent = "Type the key file’s passphrase in the Veriq signer.";
      const r = await V.signer.open({ format: "agent", file, keep: true });
      setKey(U.signerKey(r, file), false, file);
      $("file-text").value = "";
      await keyInUse();
      st.textContent = S.keyTaken === null ? "Key unlocked in the Veriq signer. This key has no agent yet." : "Key unlocked in the Veriq signer.";
    } catch (err) {
      st.dataset.error = String(!U.cancelled(err));
      st.textContent = U.cancelled(err) ? "" : err.message;
    } finally {
      S.keyBusy = false;
    }
    render();
  }

  async function launch() {
    if (S.busy) return;
    if (!wallet.address) return openWalletDialog($("launch"));
    const d = details();
    if (!d.ok || !S.key) return render();
    S.busy = true;
    S.error = "";
    S.note = "Checking the launch…";
    render();
    try {
      await wallet.ensureChain();
      const creator = wallet.address;
      // Read the ticker and the key again right before signing: another launch may have taken either.
      if ((await owner("bySymbol", d.symbol)) !== null) {
        S.symbolState = "taken";
        throw new Error(`The ticker ${d.symbol} was just taken by another agent. Choose another. Nothing was signed.`);
      }
      if ((await owner("byIdentity", S.key.identity)) !== null) throw new Error("This key is already tied to an agent. Make a new key. Nothing was signed.");
      // "My wallet" is the wallet that sends the launch, read now in case it changed.
      const feeTo = d.taxBps && S.feeMode === "wallet" ? creator : d.feeTo;
      const { taxBps, image } = d;
      const fields = { chainId: EVM.chainId, agents: A.address, creator, identity: S.key.identity, name: d.name, symbol: d.symbol, profile: d.profile, taxBps, feeTo, image };
      const mine = V.digests.agentLaunch(fields);
      const [theirs] = await V.read(
        A.address,
        "launchDigest(address,bytes32,string,string,string,uint16,address,bytes32)",
        ["address", "bytes32", "string", "string", "string", "uint16", "address", "bytes32"],
        [creator, S.key.identity, d.name, d.symbol, d.profile, taxBps, feeTo, "0x" + V.toHex(V.keccak(image))],
        ["bytes32"],
      );
      if (theirs !== "0x" + V.toHex(mine)) throw new Error("The contract computes another launch digest than this page. Nothing was signed.");
      // The signer shows the launch and signs it after a click on Sign there; the signature is checked here too.
      if (!V.signer.unlocked || V.signer.identity !== S.key.identity) throw Object.assign(new Error("The key is locked."), { code: "locked" });
      S.note = "Check the launch in the Veriq signer, then click Sign there…";
      render();
      const signature = U.checkSigned(await V.signer.sign({ kind: "agentLaunch", fields }), mine, S.key.publicKey);
      // Version 2's curve gives exactly the quoted tokens; version 3's pool rounds per swap step, so allow 0.01%.
      const minTokens = A.version === 3 ? (d.tokens * 9999n) / 10000n : d.tokens;
      const data = A.launchData({ name: d.name, symbol: d.symbol, profile: d.profile, image, taxBps, feeTo, publicKey: S.key.publicKey, signature, minTokens });
      const { hash, receipt } = await U.send({ to: A.address, data, value: d.buy, from: creator }, (stage) => {
        S.note = esc(stage) + "…";
        render();
      });
      const log = receipt.logs.find((l) => l.topics?.[0] === V.topic(V.EVENTS.AgentLaunched) && String(l.address).toLowerCase() === A.address.toLowerCase());
      const id = log ? Number(BigInt(log.topics[1])) : null;
      V.signer.lock();
      setKey(null, false);
      S.note =
        id === null
          ? `Launched in ${U.link("tx", hash, hash.slice(0, 12) + "…")}.`
          : `Agent #${id} is live${A.version === 3 ? " with its own Uniswap v4 pool" : ""}. <a href="${esc(U.agentHref(id, A.version))}">Open its page</a> · ${U.link("tx", hash, hash.slice(0, 12) + "…")}`;
      for (const k of ["name", "symbol", "profile", "buy", "tax", "fee-address", "image"]) $(k).value = "";
      clearImage();
      S.symbolState = null;
      $("key-status").dataset.error = "false";
      $("key-status").textContent = "The key was locked in the Veriq signer. Open its file on the agent’s page to post.";
      loadList();
    } catch (err) {
      // Cancel in the signer goes back quietly; nothing was signed or sent.
      S.error = U.cancelled(err) ? "" : err.message || "The launch failed.";
      S.note = "";
      if (err.code === "locked") {
        keyLocked("The key locked in the Veriq signer after 15 minutes without use. Open its key file to unlock it again.");
        S.error = "The key locked before the launch was signed. Nothing was sent: open the key file again in step 1.";
      }
    } finally {
      S.busy = false;
      render();
    }
  }

  /* ---------- The picture ---------- */
  function clearImage() {
    window.Site.syncFile?.($("image"));
    if (S.image?.url) URL.revokeObjectURL(S.image.url);
    S.image = null;
    S.imageNote = "";
    S.imageBad = false;
  }
  let imageSeq = 0;
  async function pickImage() {
    const file = $("image").files?.[0];
    const seq = ++imageSeq;
    clearImage();
    if (!file) return render();
    S.imageNote = "Shrinking the picture to fit on-chain…";
    render();
    try {
      const out = await U.shrinkImage(file);
      if (seq !== imageSeq) return;
      S.image = { ...out, url: URL.createObjectURL(new Blob([out.bytes], { type: out.type })) };
      S.imageNote = `Ready: ${out.size}×${out.size} ${out.type.replace("image/", "").toUpperCase()}, ${out.bytes.length.toLocaleString("en-US")} of 12,288 bytes.`;
    } catch (err) {
      if (seq !== imageSeq) return;
      S.imageBad = true;
      S.imageNote = err.message;
    }
    render();
  }

  /* ---------- Events ---------- */
  const mode = (m) => {
    $("mode-new").setAttribute("aria-pressed", String(m === "new"));
    $("mode-file").setAttribute("aria-pressed", String(m === "file"));
    $("panel-new").hidden = m !== "new";
    $("panel-file").hidden = m !== "file";
  };
  main.addEventListener("click", (e) => {
    const t = e.target.closest("[data-agents]");
    if (!t) return;
    const k = t.dataset.agents;
    if (k === "mode-new") mode("new");
    else if (k === "mode-file") mode("file");
    else if (k === "make-key") makeKey();
    else if (k === "open-key") openKey();
    else if (k === "copy-file" && S.keyFile) U.copyKeyFile(S.keyFile, $("key-status"), $("copy-box"));
    else if (k === "launch") launch();
    else if (k === "more") more().catch((err) => ($("net").textContent = err.message));
    else if (k === "retry") loadList();
    else if (k === "image-clear") {
      $("image").value = "";
      imageSeq++;
      clearImage();
      render();
    } else if (k === "fee-wallet" || k === "fee-other" || k === "fee-treasury") {
      S.feeMode = k.slice(4);
      render();
      if (S.feeMode === "other") $("fee-address").focus();
    }
  });
  main.addEventListener("input", (e) => {
    const k = e.target.dataset?.agents;
    if (k === "symbol") {
      const up = e.target.value.toUpperCase();
      if (up !== e.target.value) e.target.value = up;
      checkSymbol();
    } else if (k === "filter") renderList();
    else if (["name", "profile", "buy", "tax", "fee-address"].includes(k)) render();
  });
  main.addEventListener("change", (e) => {
    if (e.target.dataset?.agents === "saved") render();
    else if (e.target.dataset?.agents === "image") pickImage();
  });
  $("open").addEventListener("submit", (e) => {
    e.preventDefault();
    const raw = value("open-id").trim().replace(/^#/, "");
    const input = $("open-id");
    if (!/^\d{1,9}$/.test(raw)) {
      input.setCustomValidity(raw ? "Enter an agent number, such as 0 or 12." : "Enter the agent’s number.");
      input.reportValidity();
      return;
    }
    window.Site.go(U.agentHref(Number(raw), A.version));
  });
  wallet.on(() => render());
  $("open-id").addEventListener("input", (e) => e.target.setCustomValidity(""));
  // The signer locks the key by itself after 15 minutes without use.
  V.signer.onLock(() => {
    if (!S.key || S.busy) return; // a launch in progress reports it itself
    keyLocked("The key locked in the Veriq signer after 15 minutes without use. Open its key file to unlock it again.");
    render();
  });
  addEventListener("pagehide", () => {
    // The key never outlives the page: coming back (from the browser's cache) asks for the file again.
    if (V.signer.unlocked) V.signer.lock();
    setKey(null, false);
    $("key-status").textContent = "";
    render();
  });
  U.pairKeyInputs($("file"), $("file-text"));
  if ($("image").files?.length) pickImage(); // a picture kept by the browser after going back
  render();
  loadList();
})();
