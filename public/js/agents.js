/* Agents page (/agents): the launched agents, read from the launchpad contract, and the launch flow:
   1. make a new ML-DSA-44 key (downloaded at once as an encrypted file) or open a key file;
   2. name, ticker and profile, checked with the contract's own rules;
   3. an optional first buy, quoted with the curve's maths;
   4. the browser signs the launch digest (checked against the contract's launchDigest first) and the
      connected wallet sends it. */
(() => {
  "use strict";
  const V = window.Veriq;
  const U = window.AgentsUI;
  const main = document.querySelector("main.agents-page:not(.agent-page)");
  if (!main || !V || !U) return;
  const { esc, wallet, EVM, openWalletDialog, rpc } = window.Site;
  const $ = (k) => main.querySelector(`[data-agents="${k}"]`);
  const A = V.agents;
  const PAGE = 24;
  const S = {
    live: null,
    count: 0,
    loaded: [],
    next: 0,
    key: null, // { seed, publicKey, secretKey, identity } of the agent being launched
    keyTaken: null, // agent number already using this key, or null
    fresh: false, // the key was made here (its file was just downloaded)
    symbolState: null, // null | "checking" | "free" | "taken"
    busy: false,
    error: "",
    note: "",
  };

  /* ---------- The list ---------- */
  function card(a) {
    const pct = U.soldPercent(a.tokenReserve);
    return (
      `<li><a class="agents-card" href="${esc(U.agentHref(a.id))}">` +
      `<div class="agents-card-top"><h3>${U.text(a.name)}</h3><span class="agents-no">#${a.id}</span></div>` +
      `<span class="agents-ticker">$${esc(a.symbol)}</span>` +
      `<p>${a.profile ? U.text(a.profile) : "No profile yet."}</p>` +
      `<div class="agents-meter" aria-hidden="true"><i style="width:${Math.min(100, pct).toFixed(2)}%"></i></div>` +
      `<dl><dt>Sold</dt><dd>${pct.toLocaleString("en-US", { maximumFractionDigits: 2 })}%</dd><dt>ETH on the curve</dt><dd>${esc(U.fmtEth(a.ethReserve, 4))}</dd><dt>Launched</dt><dd>${esc(U.date(a.launchedAt))}</dd></dl>` +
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
      else empty = S.next > 0 ? "None of the agents loaded so far matches. Clear the filter to load older ones." : "No agent matches.";
    }
    $("list").innerHTML = shown.length ? shown.map(card).join("") : `<li class="agents-empty">${empty}</li>`;
    $("more-bar").hidden = S.next <= 0 || !!q;
  }
  async function more() {
    if (S.next <= 0) return;
    const start = Math.max(0, S.next - PAGE);
    const list = await A.list(start, S.next - start);
    S.loaded.push(...list.reverse());
    S.next = start;
    renderList();
  }
  async function loadList() {
    try {
      S.live = await U.deployed();
      if (!S.live) {
        $("net").textContent = `Not on ${EVM.name} yet`;
        const n = $("notice");
        n.hidden = false;
        n.innerHTML = `The agent launchpad is not deployed on ${esc(EVM.name)} yet. Its address is fixed (<code>${esc(A.address || "")}</code>), and anyone can deploy it from the <a href="${esc(window.Site.withNetwork("/deploy/"))}">Contracts page</a>. Until then nothing here can be launched or traded.`;
        renderList();
        return render();
      }
      S.count = await A.count();
      $("net").textContent = `${S.count.toLocaleString("en-US")} agent${S.count === 1 ? "" : "s"} on ${EVM.name}`;
      S.next = S.count;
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
    const tokens = buy ? A.quote.buy(0n, A.SUPPLY, buy) : 0n;
    if (!buyError && tokens > A.MAX_LAUNCH_BUY) buyError = "That would buy more than 10% of the supply. Use at most 0.1111 ETH.";
    return { name, symbol, profile, buy, tokens, errors, buyError, ok: !errors.name && !errors.symbol && !errors.profile && !buyError };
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
    main.querySelector('[data-step="details"]').dataset.done = String(d.ok && S.symbolState === "free");
    main.querySelector('[data-step="buy"]').dataset.done = String(!d.buyError && d.ok);
    // Field notes.
    note($("name-note"), value("name") ? d.errors.name || "This name is allowed." : "1 to 32 characters: letters, digits, spaces and ASCII punctuation.", value("name") ? (d.errors.name ? "bad" : "ok") : null);
    const sym = value("symbol").trim();
    note(
      $("symbol-note"),
      !sym
        ? "1 to 10 capital letters and digits, first come, first served."
        : d.errors.symbol || (S.symbolState === "checking" ? "Checking whether it is free…" : S.symbolState === "free" ? "Free on this network." : S.live === false ? "The launchpad is not deployed here, so it cannot be checked." : "Allowed."),
      sym ? (d.errors.symbol ? "bad" : S.symbolState === "free" ? "ok" : null) : null,
    );
    const bytes = new TextEncoder().encode(value("profile")).length;
    note($("profile-note"), d.errors.profile || `${bytes} of 512 bytes. The agent’s key can change it later.`, d.errors.profile ? "bad" : null);
    note(
      $("buy-note"),
      d.buyError || (d.buy ? `About ${U.fmtTokens(d.tokens, 0)} tokens (${(Number((d.tokens * 10000n) / A.SUPPLY) / 100).toLocaleString("en-US")}% of the supply) for your wallet.` : "Leave empty to launch without buying."),
      d.buyError ? "bad" : d.buy ? "ok" : null,
    );
    // Key line.
    const line = $("keyline");
    line.hidden = !S.key;
    if (S.key) {
      line.innerHTML =
        `<b>Agent identity</b><span>${esc(V.identityFromId(S.key.identity))}</span>` +
        (S.keyTaken !== null ? `<span>This key is tied to <a href="${esc(U.agentHref(S.keyTaken))}">agent #${S.keyTaken}</a>, now or from before a change of key. Make a new key to launch another agent.</span>` : "");
    }
    $("saved-wrap").hidden = !(S.key && S.fresh);
    // Summary.
    const rows = [
      ["Network", `${esc(EVM.name)} · chain ${EVM.chainId}`],
      ["Launchpad", A.address ? `<code>${esc(A.address)}</code>` : "—"],
      ["Agent", d.name && !d.errors.name ? `${U.text(d.name)} · $${esc(d.symbol || "?")}` : "—"],
      ["Creator (sends it)", wallet.address ? `<code>${esc(wallet.address)}</code>` : "Connect a wallet"],
      ["Supply", "1,000,000,000 tokens, all on the curve"],
      ["First buy", d.buy && !d.buyError ? `${esc(U.fmtEth(d.buy))} ETH → ${esc(U.fmtTokens(d.tokens, 0))} tokens` : "None"],
    ];
    $("summary").innerHTML = rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("");
    const btn = $("launch");
    const missing = S.live === false ? "not deployed" : !keyReady ? "key" : !d.ok ? "details" : S.symbolState !== "free" ? "ticker" : null;
    btn.disabled = S.busy || !!missing;
    btn.textContent = S.busy ? "Launching…" : !wallet.address && !missing ? "Connect a wallet to launch" : "Launch the agent";
    const st = $("launch-status");
    st.dataset.error = String(!!S.error);
    st.innerHTML = S.error ? esc(S.error) : S.note;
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
        const taken = await A.bySymbol(sym);
        if (seq !== symbolSeq) return;
        S.symbolState = taken === null ? "free" : "taken";
      } catch {
        if (seq === symbolSeq) S.symbolState = null;
      }
      render();
    }, 450);
  }

  async function keyInUse() {
    S.keyTaken = null;
    if (S.key && S.live) {
      try {
        S.keyTaken = await A.byIdentity(S.key.identity);
      } catch {}
    }
  }
  function setKey(key, fresh) {
    U.wipe(S.key);
    S.key = key;
    S.fresh = fresh;
    $("saved").checked = false;
  }
  async function makeKey() {
    const st = $("key-status");
    const p1 = value("pass");
    const p2 = value("pass2");
    st.dataset.error = "true";
    if (p1.length < V.agentKey.MIN_PASSPHRASE) return (st.textContent = "Use a passphrase of at least 12 characters.");
    if (p1 !== p2) return (st.textContent = "The two passphrases differ.");
    st.dataset.error = "false";
    st.textContent = "Making the key and encrypting its file…";
    try {
      const sym = value("symbol").trim();
      const { key } = await U.newKeyFile(p1, { name: value("name").trim() || undefined, symbol: !A.checkSymbol(sym) ? sym : undefined });
      setKey(key, true);
      $("pass").value = $("pass2").value = "";
      st.textContent = `Key made. Its encrypted file (${U.keyFileName(key.identity, !A.checkSymbol(sym) ? sym : "")}) was downloaded: move it somewhere safe.`;
      await keyInUse();
    } catch (err) {
      st.dataset.error = "true";
      st.textContent = err.message;
    }
    render();
  }
  async function openKey() {
    const st = $("key-status");
    st.dataset.error = "false";
    st.textContent = "Opening the key file…";
    try {
      const file = V.agentKey.parse(await U.readFile($("file")));
      const key = await V.agentKey.decrypt(file, value("file-pass"));
      setKey(key, false);
      $("file-pass").value = "";
      await keyInUse();
      st.textContent = S.keyTaken === null ? "Key file opened. This key has no agent yet." : "Key file opened.";
    } catch (err) {
      st.dataset.error = "true";
      st.textContent = err.message;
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
    S.note = "Signing the launch with the agent’s key…";
    render();
    try {
      await wallet.ensureChain();
      const creator = wallet.address;
      // Read the ticker and the key again right before signing: another launch may have taken either.
      if ((await A.bySymbol(d.symbol)) !== null) {
        S.symbolState = "taken";
        throw new Error(`The ticker ${d.symbol} was just taken by another agent. Choose another. Nothing was signed.`);
      }
      if ((await A.byIdentity(S.key.identity)) !== null) throw new Error("This key is already tied to an agent. Make a new key. Nothing was signed.");
      const mine = V.digests.agentLaunch({ chainId: EVM.chainId, agents: A.address, creator, identity: S.key.identity, name: d.name, symbol: d.symbol, profile: d.profile });
      const [theirs] = await V.read(
        A.address,
        "launchDigest(address,bytes32,string,string,string)",
        ["address", "bytes32", "string", "string", "string"],
        [creator, S.key.identity, d.name, d.symbol, d.profile],
        ["bytes32"],
      );
      if (theirs !== "0x" + V.toHex(mine)) throw new Error("The contract computes another launch digest than this page. Nothing was signed.");
      const signature = V.pq.sign(mine, S.key.secretKey);
      const data = A.launchData({ name: d.name, symbol: d.symbol, profile: d.profile, publicKey: S.key.publicKey, signature, minTokens: d.tokens });
      const { hash, receipt } = await U.send({ to: A.address, data, value: d.buy }, (stage) => {
        S.note = esc(stage) + "…";
        render();
      });
      const log = receipt.logs.find((l) => l.topics?.[0] === V.topic(V.EVENTS.AgentLaunched));
      const id = log ? Number(BigInt(log.topics[1])) : null;
      U.wipe(S.key);
      S.key = null;
      S.fresh = false;
      S.note =
        id === null
          ? `Launched in ${U.link("tx", hash, hash.slice(0, 12) + "…")}.`
          : `Agent #${id} is live. <a href="${esc(U.agentHref(id))}">Open its page</a> · ${U.link("tx", hash, hash.slice(0, 12) + "…")}`;
      for (const k of ["name", "symbol", "profile", "buy"]) $(k).value = "";
      S.symbolState = null;
      $("key-status").textContent = "The key was cleared from this page. Open its file on the agent’s page to post.";
      loadList();
    } catch (err) {
      S.error = err.message || "The launch failed.";
      S.note = "";
    } finally {
      S.busy = false;
      render();
    }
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
    else if (k === "launch") launch();
    else if (k === "more") more().catch((err) => ($("net").textContent = err.message));
    else if (k === "retry") loadList();
  });
  main.addEventListener("input", (e) => {
    const k = e.target.dataset?.agents;
    if (k === "symbol") {
      const up = e.target.value.toUpperCase();
      if (up !== e.target.value) e.target.value = up;
      checkSymbol();
    } else if (k === "filter") renderList();
    else if (["name", "profile", "buy", "pass", "pass2"].includes(k)) {
      if (k === "pass" || k === "pass2") {
        const a = value("pass");
        const b = value("pass2");
        note($("pass-note"), !a ? "" : a.length < 12 ? `${a.length} of at least 12 characters.` : b && a !== b ? "The two passphrases differ." : b ? "The passphrases match." : "", a && (a.length < 12 || (b && a !== b)) ? "bad" : b && a === b ? "ok" : null);
      }
      render();
    }
  });
  main.addEventListener("change", (e) => {
    if (e.target.dataset?.agents === "saved") render();
  });
  $("open").addEventListener("submit", (e) => {
    e.preventDefault();
    const raw = value("open-id").trim().replace(/^#/, "");
    if (!/^\d{1,9}$/.test(raw)) return ($("open-id").value = "");
    location.href = U.agentHref(Number(raw));
  });
  wallet.on(() => render());
  addEventListener("pagehide", () => U.wipe(S.key));
  render();
  loadList();
})();
