/* Protection report: for one wallet, the assets its ECDSA key alone guards (ETH and the project token at the
   address) beside the ones the vault and the bond hold under its registered identity, which move only with an
   ML-DSA-44 signature. Then the next steps, ticked from the same reads. Everything is read from the public RPC;
   nothing is signed, saved or published. Amounts are never converted into a currency. */
(() => {
  "use strict";
  const { esc, explorerUrl, validAddress, EVM } = window.Site;
  const V = window.Veriq;
  const SITE = window.SITE;
  const root = document.querySelector("main.protection-page");
  if (!root || !V) return;
  const $ = (k) => root.querySelector(`[data-protect="${k}"]`);
  const input = $("wallet");
  const message = $("message");
  const ticker = `$${(SITE.token?.ticker || "VERIQ").replace(/^\$/, "")}`;
  const short = (a) => (a ? `${a.slice(0, 8)}…${a.slice(-6)}` : "");
  const shortId = (id) => `${V.PREFIX}${String(id).replace(/^0x/, "").slice(0, 8)}…`;
  const link = (path) => window.Site.href(window.Site.withNetwork(path));
  const fmt = (v, d, digits = 6) => V.formatUnits(v, d, digits);
  $("net").textContent = EVM.name;

  let current = null;
  let shown = null; // the wallet whose report is on the page
  function hideReport() {
    $("report").hidden = true;
    $("next-box").hidden = true;
    shown = null;
  }

  // One line of the report: a label and an amount (null when nothing can be held there yet).
  function amountRow(label, value, decimals, unit, digits, note = "") {
    const empty = value === null || value === 0n;
    const text = value === null ? "—" : `${fmt(value, decimals, digits)} ${unit}`;
    return `<li class="${empty ? "is-empty" : ""}"><span>${esc(label)}</span><b>${esc(text)}</b>${note ? `<small>${note}</small>` : ""}</li>`;
  }

  // Share of one asset that sits under the ML-DSA-44 key, drawn as two bars (no prices, no totals across assets).
  function shareBlock(label, exposed, guarded, decimals, unit) {
    const total = exposed + guarded;
    if (total === 0n) return "";
    const pct = Number((guarded * 10000n) / total) / 100;
    const w = (v) => `${Math.max(0, Math.min(100, (Number((v * 10000n) / total) / 100))).toFixed(2)}%`;
    return (
      `<div class="pqt-size"><p class="pqt-size-label">${esc(label)} · ${esc(pct.toLocaleString("en-US", { maximumFractionDigits: 2 }))}% under ML-DSA-44</p>` +
      `<div class="pqt-size-row"><span>ECDSA alone</span><i style="--w: ${w(exposed)}"></i><b>${esc(fmt(exposed, decimals, 4))}</b></div>` +
      `<div class="pqt-size-row is-pq"><span>ML-DSA-44</span><i style="--w: ${w(guarded)}"></i><b>${esc(fmt(guarded, decimals, 4))}</b></div>` +
      `<p class="pqt-hint">${esc(unit)}</p></div>`
    );
  }

  const STEP_DEFS = [
    { key: "identity", title: "Create and register an identity", text: "An ML-DSA-44 key made in your browser, bound to this wallet in the registry.", action: ["/identity", "Open Identity"] },
    { key: "backup", title: "Test your backup", text: "Open the encrypted backup with its passphrase and check it holds the registered key. No page can see your backup, so this one stays open for you to tick yourself.", action: ["/backup", "Test your backup"], manual: true },
    { key: "proof", title: "Publish a proof", text: "A signed, on-chain statement that this wallet holds the key of its identity, which anyone can check.", action: ["/verify", "Open Verify"] },
    { key: "vault", title: "Move something into the vault", text: "Deposits there leave only with a withdrawal signed by the ML-DSA-44 key.", action: ["/vault", "Open Vault"] },
    { key: "bond", title: `Bond ${ticker}`, text: `Lock ${ticker} under the identity until a date you choose; only the ML-DSA-44 key releases it afterwards.`, action: ["/vault?mode=bond", "Open the bond"], mainnetOnly: true },
  ];

  function renderSteps(states) {
    let firstOpen = true;
    const shown = STEP_DEFS.map((s, i) => [s, states[i]]).filter(([, st]) => st);
    const done = shown.filter(([, st]) => st.done).length;
    $("next-progress").textContent = `${done} of ${shown.length} done`;
    $("steps").innerHTML = shown
      .map(([step, s], i) => {
        const label = s.done ? "Done" : s.label || "To do";
        let action = "";
        if (!s.done && !s.noAction) {
          action = `<div class="deploy-actions"><a class="deploy-button${firstOpen ? " deploy-button--primary" : ""}" href="${esc(link(step.action[0]))}">${esc(step.action[1])}</a></div>`;
          firstOpen = false;
        }
        return (
          `<li class="deploy-item" data-step="${step.key}" data-done="${!!s.done}" data-state="${s.done ? "done" : s.label === "Your call" ? "info" : "todo"}"><div class="deploy-item-main"><span class="deploy-index">${s.done ? "✓" : i + 1}</span>` +
          `<div><h3>${esc(step.title)}</h3><p>${esc(step.text)}</p>${s.note ? `<small>${s.note}</small>` : ""}</div>` +
          `<span class="deploy-state">${esc(label)}</span></div>${action}</li>`
        );
      })
      .join("");
    $("next-box").hidden = false;
  }

  async function report(wallet) {
    current?.abort();
    const controller = new AbortController();
    current = controller;
    const { signal } = controller;
    message.textContent = "Reading…";
    message.dataset.error = "false";
    $("go").disabled = true;
    if (shown !== wallet) hideReport();
    try {
      const st = await V.status(signal);
      if (!st.registry) throw new Error(`The ${SITE.short} contracts are not deployed on ${EVM.name}.`);
      const token = !EVM.testnet ? V.bond.token : null;
      const tokenLive = token ? await V.isDeployed(token, signal) : false;
      const bondLive = !EVM.testnet && V.bond.address ? await V.isDeployed(V.bond.address, signal) : false;
      const [wei, txCount, code, rec, decRaw, tokenBal] = await Promise.all([
        window.Site.rpc("eth_getBalance", [wallet, "latest"], signal),
        window.Site.rpc("eth_getTransactionCount", [wallet, "latest"], signal),
        window.Site.rpc("eth_getCode", [wallet, "latest"], signal),
        V.registry.identityOf(wallet, signal),
        tokenLive ? V.read(token, "decimals()", [], [], ["uint8"], signal) : Promise.resolve([18n]),
        tokenLive ? V.erc20.balanceOf(token, wallet, signal) : Promise.resolve(null),
      ]);
      const dec = Number(decRaw[0]);
      const eth = BigInt(wei || "0x0");
      const sent = Number.parseInt(txCount || "0x0", 16);
      // EIP-7702: a wallet that delegates to contract code carries 0xef0100 + address as its code. Its ECDSA key still controls it.
      const delegated = /^0xef0100[0-9a-f]{40}$/i.test(code || "");
      const isContract = !!code && code !== "0x" && !delegated;

      let vEth = 0n;
      let vTok = tokenLive ? 0n : null;
      let bondSum = null;
      if (rec.registered) {
        [vEth, vTok, bondSum] = await Promise.all([
          st.vault ? V.vault.balanceOf(rec.identity, V.ETH, signal) : Promise.resolve(0n),
          tokenLive && st.vault ? V.vault.balanceOf(rec.identity, token, signal) : Promise.resolve(tokenLive ? 0n : null),
          bondLive ? V.bond.summary(rec.identity, signal) : Promise.resolve(null),
        ]);
      }
      if (signal.aborted) return;
      const bonded = bondSum ? bondSum.locked + bondSum.unlocked : 0n;
      const openBonds = bondSum ? bondSum.bonds.filter((b) => !b.released).length : 0;

      // ECDSA side
      const keyNote = isContract
        ? "This address is a contract (a smart account): its own code decides who can move what it holds."
        : delegated
          ? "This wallet delegates to contract code under EIP-7702. Setting the delegation took an ECDSA signature, so its public key is visible, and its ECDSA key still controls it."
          : sent > 0
            ? `Public key visible on-chain: this wallet has sent ${sent.toLocaleString("en-US")} transaction${sent === 1 ? "" : "s"}, and each one reveals it.`
            : `Public key not visible yet on ${EVM.name}: the wallet has not sent a transaction here, so only a hash of it is public. Its first transaction reveals it, and so does signing on another chain or signing a message with the same key.`;
      $("exposed").innerHTML =
        amountRow(`${EVM.currency} at the address`, eth, 18, EVM.currency, 6) +
        (tokenLive ? amountRow(`${ticker} at the address`, tokenBal, dec, ticker, 4) : "") +
        `<li><span>Public key</span><b>${isContract ? "Contract" : delegated || sent > 0 ? "Visible" : "Not yet visible"}</b><small>${esc(keyNote)} <a href="${esc(link(`/scanner?address=${wallet}`))}">Full scan&nbsp;→</a></small></li>`;

      // ML-DSA-44 side
      if (rec.registered) {
        $("guarded-lead").innerHTML = `Held by the ${esc(SITE.short)} contracts under identity <code>${esc(shortId(rec.identity))}</code>. They move only with a signature from its ML-DSA-44 key.`;
        $("guarded").innerHTML =
          amountRow(`${EVM.currency} in the vault`, vEth, 18, EVM.currency, 6) +
          (tokenLive ? amountRow(`${ticker} in the vault`, vTok, dec, ticker, 4) : "") +
          (bondLive
            ? amountRow(
                `${ticker} bonded`,
                bonded,
                dec,
                ticker,
                4,
                openBonds
                  ? esc(
                      `${openBonds} open bond${openBonds === 1 ? "" : "s"} · ${fmt(bondSum.locked, dec, 4)} locked · ${fmt(bondSum.unlocked, dec, 4)} ready to release` +
                        (bondSum.nextUnlock ? ` · next unlock ${new Date(bondSum.nextUnlock * 1000).toLocaleDateString("en-US", { dateStyle: "medium" })}` : ""),
                    )
                  : "",
              )
            : "");
      } else {
        $("guarded-lead").textContent = `No identity is registered for this wallet on ${EVM.name}, so nothing is held under an ML-DSA-44 key yet.`;
        $("guarded").innerHTML = amountRow(`${EVM.currency} in the vault`, null) + (tokenLive ? amountRow(`${ticker} in the vault`, null) : "") + (bondLive ? amountRow(`${ticker} bonded`, null) : "");
      }

      // Per-asset shares
      const tokGuarded = (vTok || 0n) + bonded;
      $("shares").innerHTML = shareBlock(EVM.currency, eth, vEth, 18, `${EVM.currency} at the address and in the vault`) + (tokenLive ? shareBlock(ticker, tokenBal, tokGuarded, dec, `${ticker} at the address, in the vault and bonded`) : "");
      $("shares").hidden = !$("shares").innerHTML;

      // Summary
      const anyGuarded = vEth > 0n || tokGuarded > 0n;
      const anyExposed = eth > 0n || (tokenBal || 0n) > 0n;
      const sum = $("summary");
      const alone = isContract ? "its contract code, not by an ML-DSA-44 key" : "its ECDSA key alone";
      sum.hidden = false;
      if (!rec.registered && !anyExposed) {
        sum.dataset.state = "warn";
        sum.innerHTML = `<strong>Nothing is held at this address, and no identity is registered for it on ${esc(EVM.name)}.</strong>`;
      } else if (!rec.registered) {
        sum.dataset.state = "warn";
        sum.innerHTML = `<strong>Everything this wallet holds is guarded by ${alone}.</strong> Register an ML-DSA-44 identity to start moving part of it under a post-quantum key.`;
      } else if (anyGuarded && anyExposed) {
        sum.dataset.state = "ok";
        sum.innerHTML = `<strong>Part of this wallet’s assets is under its ML-DSA-44 key</strong>, and part is still guarded by ${alone}. The bars compare each asset only with itself.`;
      } else if (anyGuarded) {
        sum.dataset.state = "ok";
        sum.innerHTML = `<strong>Everything this report reads for this wallet is under its ML-DSA-44 key.</strong> Network fees are still paid from the wallet, so it needs a little ${esc(EVM.currency)}.`;
      } else {
        sum.dataset.state = "warn";
        sum.innerHTML = `<strong>The identity is registered, but nothing is held under it yet.</strong> A vault deposit${bondLive ? " or a bond" : ""} moves assets under the ML-DSA-44 key.`;
      }
      $("read-at").innerHTML = `<a href="${esc(explorerUrl("address", wallet))}" target="_blank" rel="noreferrer">${esc(short(wallet))}</a> · read ${esc(new Date().toLocaleTimeString("en-US", { timeStyle: "short" }))}`;
      $("report").hidden = false;
      shown = wallet;

      // Next steps
      const states = [
        rec.registered ? { done: true, note: `Identity <code>${esc(shortId(rec.identity))}</code>` } : { done: false },
        { done: false, label: "Your call", note: "Nothing about your backup is on-chain or sent to any server." },
        rec.registered ? (rec.proofCount > 0 ? { done: true, note: `${rec.proofCount.toLocaleString("en-US")} proof${rec.proofCount === 1 ? "" : "s"} published.` } : { done: false }) : { done: false, note: "Comes after step 1." },
        rec.registered ? (vEth > 0n || (vTok || 0n) > 0n ? { done: true, note: "The vault holds assets under this identity." } : { done: false, note: "Nothing in the vault under this identity yet." }) : { done: false, note: "Comes after step 1." },
        EVM.testnet ? null : !bondLive ? null : rec.registered ? (openBonds > 0 ? { done: true, note: `${openBonds} open bond${openBonds === 1 ? "" : "s"}.` } : { done: false }) : { done: false, note: "Comes after step 1." },
      ];
      renderSteps(states);
      message.textContent = "";
    } catch (err) {
      if (signal.aborted) return;
      hideReport();
      message.dataset.error = "true";
      message.textContent = err instanceof Error && !(err instanceof TypeError) ? err.message : `Could not reach ${EVM.name}. Check your connection and try again.`;
    } finally {
      if (current === controller) $("go").disabled = false;
    }
  }

  $("form").addEventListener("submit", (e) => {
    e.preventDefault();
    const wallet = validAddress(input.value);
    if (!wallet) {
      message.dataset.error = "true";
      message.textContent = "Enter a wallet address: 0x followed by 40 hexadecimal characters.";
      input.focus();
      return;
    }
    report(wallet);
  });

  function prefill() {
    if (input.value.trim()) return false;
    const connected = window.Site.wallet?.address;
    if (connected && validAddress(connected)) {
      input.value = validAddress(connected);
      return true;
    }
    return false;
  }
  const asked = new URLSearchParams(window.Site.search()).get("wallet");
  if (asked && validAddress(asked)) {
    input.value = validAddress(asked);
    report(input.value);
  } else if (prefill()) report(input.value);
  window.addEventListener("site:wallet", () => {
    if (prefill()) report(input.value);
  });
})();
