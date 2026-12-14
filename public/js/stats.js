/* Stats page: counts what happened on the registry and vault contracts, read in the browser from the
   network's public RPC (Site.rpc). Nothing is cached or sent anywhere else. */
(() => {
  "use strict";
  const { esc, explorerUrl, formatEth, EVM } = window.Site;
  const V = window.Veriq;
  const root = document.querySelector("main.tool-page");
  if (!root) return;
  const $ = (k) => root.querySelector(`[data-stats="${k}"]`);
  const grid = $("grid");
  const list = $("events");
  const message = $("message");
  const net = $("net");
  const blockNote = $("block");
  const refresh = $("refresh");
  const tokenGrid = $("token-grid");
  const tokenNet = $("token-net");
  const SITE = window.SITE || {};
  const TICKER = `$${SITE.token?.ticker || "VERIQ"}`;
  // The project token exists on mainnet only; the token bond is fixed to it.
  const CA = !EVM.testnet ? window.Site.validAddress(SITE.ca) : null;
  const BOND = V?.deployments?.contracts?.bond;
  const BOND_ADDRESS = BOND && CA && window.Site.validAddress(BOND.token) === CA ? BOND.address : null;

  // First block worth reading on each network: the block of the first deployment transaction
  // (contracts/DEPLOYMENTS.md). Logs before it cannot exist.
  const DEPLOYED_AT = { 4663: 134805431, 46630: 163407912 };
  // The public RPC answers eth_getLogs for one contract over windows of up to 10M blocks.
  const SPAN = 9_999_000;

  const T = Object.fromEntries(Object.entries(V?.EVENTS || {}).map(([name, sig]) => [V.topic(sig), name]));
  const ZERO32 = /^0x0{64}$/;
  const word = (data, i) => "0x" + String(data || "0x").slice(2 + i * 64, 2 + (i + 1) * 64);
  const addr = (topic) => "0x" + String(topic || "").slice(-40);
  const short = (a) => (a ? `${a.slice(0, 8)}…${a.slice(-6)}` : "");
  const fmtInt = (n) => Number(n).toLocaleString("en-US");

  async function getLogs(address, from, to, signal) {
    const out = [];
    for (let start = from; start <= to; start += SPAN + 1) {
      const end = Math.min(to, start + SPAN);
      // The last window ends at "latest": the RPC balances requests over several nodes, and one a few blocks
      // behind the node that answered eth_blockNumber rejects a block number it has not seen yet.
      const toBlock = end === to ? "latest" : "0x" + end.toString(16);
      const part = await window.Site.rpc("eth_getLogs", [{ address, fromBlock: "0x" + start.toString(16), toBlock }], signal);
      if (!Array.isArray(part)) throw new Error("The RPC returned an unexpected answer.");
      out.push(...part);
    }
    return out;
  }

  function setValue(k, html) {
    const el = root.querySelector(`[data-k="${k}"]`);
    if (el) el.innerHTML = html;
  }

  const LABEL = {
    IdentityRegistered: "Identity registered",
    Rotation: "Key rotated",
    IdentityRevoked: "Identity revoked",
    ProofPublished: "Proof published",
    TransferAttested: "Attested transfer",
    Deposited: "Vault deposit",
    Withdrawn: "Vault withdrawal",
    Bonded: `${TICKER} bonded`,
    Released: "Bond released",
  };
  let tokenDecimals = 18;
  const fmtToken = (v) => `${V.formatUnits(BigInt(v), tokenDecimals, 2)} ${TICKER}`;
  function describe(log) {
    const name = T[log.topics?.[0]];
    if (!name) return null;
    const ev = { name, label: LABEL[name], block: Number.parseInt(log.blockNumber, 16), index: Number.parseInt(log.logIndex, 16), tx: log.transactionHash, who: "", detail: "" };
    if (name === "IdentityRegistered") {
      ev.who = addr(log.topics[1]);
      if (!ZERO32.test(word(log.data, 0))) (ev.name = "Rotation"), (ev.label = LABEL.Rotation);
      ev.detail = `identity ${short(V.identityFromId(log.topics[2]).slice(V.PREFIX.length))}`;
    } else if (name === "IdentityRevoked" || name === "ProofPublished") {
      ev.who = addr(log.topics[1]);
      ev.detail = `identity ${short(V.identityFromId(log.topics[2]).slice(V.PREFIX.length))}`;
    } else if (name === "TransferAttested") {
      ev.who = addr(log.topics[1]);
      const asset = addr(log.topics[3]);
      ev.detail = asset === V.ETH ? `${formatEth(BigInt(word(log.data, 0)))} ${EVM.currency} to ${short(addr(log.topics[2]))}` : `token ${short(asset)} to ${short(addr(log.topics[2]))}`;
    } else if (name === "Bonded") {
      ev.who = addr(log.topics[3]);
      const until = Number(BigInt(word(log.data, 1)));
      ev.detail = `${fmtToken(word(log.data, 0))} · bond #${BigInt(log.topics[2])} · until ${new Date(until * 1000).toLocaleDateString("en-US", { day: "numeric", month: "short", year: "numeric" })}`;
    } else if (name === "Released") {
      ev.who = addr(log.topics[3]);
      ev.detail = `${fmtToken(word(log.data, 0))} · bond #${BigInt(log.topics[2])}`;
    } else {
      ev.who = addr(log.topics[3]);
      const asset = addr(log.topics[2]);
      ev.detail = `${asset === V.ETH ? `${formatEth(BigInt(word(log.data, 0)))} ${EVM.currency}` : `token ${short(asset)}`} · identity ${short(String(log.topics[1]).slice(2))}`;
    }
    return ev;
  }

  let current = null;
  async function load() {
    current?.abort();
    const controller = new AbortController();
    current = controller;
    const { signal } = controller;
    refresh.disabled = true;
    grid.setAttribute("aria-busy", "true");
    message.textContent = "";
    message.removeAttribute("data-error");
    net.textContent = `Reading ${EVM.name}…`;
    try {
      if (!V) throw new Error("The contract library did not load. Reload the page.");
      const registry = V.deployments.contracts.registry?.address;
      const vault = V.deployments.contracts.vault?.address;
      const st = await V.status(signal);
      if (!st.registry || !st.vault) {
        net.textContent = `${EVM.name} · chain ${EVM.chainId}`;
        throw new Error(`The ${window.SITE.short} contracts are not deployed on ${EVM.name}, so there is nothing to count.`);
      }
      const latest = Number.parseInt(await window.Site.rpc("eth_blockNumber", [], signal), 16);
      const from = DEPLOYED_AT[EVM.chainId] ?? Math.max(0, latest - SPAN);
      const [size, vaultWei, regLogs, vaultLogs] = await Promise.all([
        V.read(registry, "directorySize()", [], [], ["uint256"], signal).then(([n]) => n),
        window.Site.rpc("eth_getBalance", [vault, "latest"], signal),
        getLogs(registry, from, latest, signal),
        getLogs(vault, from, latest, signal),
      ]);
      const bondLogs = await loadToken(vault, from, latest, signal);
      const events = [...regLogs, ...vaultLogs, ...bondLogs].map(describe).filter(Boolean);
      const count = (n) => events.filter((e) => e.name === n).length;
      setValue("wallets", fmtInt(size));
      setValue("rotations", fmtInt(count("Rotation")));
      setValue("revocations", fmtInt(count("IdentityRevoked")));
      setValue("proofs", fmtInt(count("ProofPublished")));
      setValue("transfers", fmtInt(count("TransferAttested")));
      setValue("deposits", fmtInt(count("Deposited")));
      setValue("withdrawals", fmtInt(count("Withdrawn")));
      setValue("vaultEth", `${esc(formatEth(BigInt(vaultWei || "0x0")))} <small>${esc(EVM.currency)}</small>`);
      net.textContent = `${EVM.name} · chain ${EVM.chainId}`;
      blockNote.textContent = `Read at block ${fmtInt(latest)}, ${new Date().toLocaleString("en-US")}`;
      await renderEvents(events, signal);
    } catch (err) {
      if (signal.aborted) return;
      net.textContent = `${EVM.name} · chain ${EVM.chainId}`;
      for (const el of grid.querySelectorAll("dd")) if (el.textContent === "…") el.textContent = "–";
      list.innerHTML = `<li class="deploy-empty">No events could be read.</li>`;
      message.dataset.error = "true";
      message.textContent =
        err instanceof Error && !(err instanceof TypeError)
          ? /not deployed|did not load/.test(err.message)
            ? err.message
            : `${EVM.name} RPC could not answer (${err.message}). Press Read again.`
          : `Could not reach ${EVM.name}. Check your connection and read again.`;
    } finally {
      if (current === controller) {
        refresh.disabled = false;
        grid.setAttribute("aria-busy", "false");
      }
    }
  }

  // The token figures: $VERIQ held by the vault, bonded, and open bonds. Returns the bond contract's logs
  // for the event list (none when it is not deployed).
  async function loadToken(vault, from, latest, signal) {
    if (!tokenGrid) return [];
    const done = (v) => {
      for (const k of ["veriqVault", "veriqBonded", "bondsOpen"]) setValue(k, v);
      tokenGrid.setAttribute("aria-busy", "false");
    };
    if (!CA) {
      done(`<small>Mainnet only</small>`);
      if (tokenNet) tokenNet.textContent = `${EVM.name}: no ${TICKER}`;
      return [];
    }
    tokenGrid.setAttribute("aria-busy", "true");
    try {
      const [decimals] = await V.read(CA, "decimals()", [], [], ["uint8"], signal);
      tokenDecimals = Number(decimals) <= 36 ? Number(decimals) : 18;
      const held = await V.vault.totalHeld(CA, signal);
      setValue("veriqVault", esc(V.formatUnits(held, tokenDecimals, 2)) + ` <small>${esc(TICKER)}</small>`);
      const live = BOND_ADDRESS ? await V.isDeployed(BOND_ADDRESS, signal) : false;
      if (!live) {
        setValue("veriqBonded", `<small>Bond contract not deployed yet</small>`);
        setValue("bondsOpen", `<small>–</small>`);
        return [];
      }
      const [total, logs] = await Promise.all([V.bond.totalBonded(signal), getLogs(BOND_ADDRESS, from, latest, signal)]);
      const made = logs.filter((l) => T[l.topics?.[0]] === "Bonded").length;
      const released = logs.filter((l) => T[l.topics?.[0]] === "Released").length;
      setValue("veriqBonded", esc(V.formatUnits(total, tokenDecimals, 2)) + ` <small>${esc(TICKER)}</small>`);
      setValue("bondsOpen", fmtInt(made - released));
      setValue("bondsNote", esc(`Bonds made and not yet released. ${fmtInt(made)} made in total, ${fmtInt(released)} released.`));
      return logs;
    } catch (err) {
      if (signal.aborted) throw err;
      for (const k of ["veriqVault", "veriqBonded", "bondsOpen"]) {
        const el = root.querySelector(`[data-k="${k}"]`);
        if (el && el.textContent === "…") el.textContent = "–";
      }
      return [];
    } finally {
      if (!signal.aborted) {
        tokenGrid.setAttribute("aria-busy", "false");
        if (tokenNet) tokenNet.textContent = `${EVM.name} · ${TICKER} ${window.Site.validAddress(CA) ? CA.slice(0, 8) + "…" + CA.slice(-6) : ""}`;
      }
    }
  }

  async function renderEvents(events, signal) {
    const latest = events.sort((a, b) => b.block - a.block || b.index - a.index).slice(0, 12);
    if (!latest.length) {
      list.innerHTML = `<li class="deploy-empty">No events yet on ${esc(EVM.name)}. The first registration will appear here.</li>`;
      return;
    }
    // Block times for the rows shown (one request per distinct block).
    const blocks = [...new Set(latest.map((e) => e.block))];
    const times = new Map(
      await Promise.all(
        blocks.map((b) =>
          window.Site.rpc("eth_getBlockByNumber", ["0x" + b.toString(16), false], signal)
            .then((blk) => [b, Number.parseInt(blk?.timestamp, 16) * 1000])
            .catch(() => [b, NaN]),
        ),
      ),
    );
    list.innerHTML = latest
      .map((e) => {
        const t = times.get(e.block);
        const when = Number.isFinite(t) ? new Date(t).toLocaleString("en-US") : `block ${fmtInt(e.block)}`;
        return (
          `<li class="tool-event"><span class="tool-event-name">${esc(e.label)}</span>` +
          `<span class="tool-event-who"><a href="${esc(explorerUrl("address", e.who))}" target="_blank" rel="noreferrer" title="${esc(e.who)}"><code>${esc(short(e.who))}</code></a> <small>${esc(e.detail)}</small></span>` +
          `<span class="tool-event-when"><a href="${esc(explorerUrl("tx", e.tx))}" target="_blank" rel="noreferrer">${esc(when)} ↗</a></span></li>`
        );
      })
      .join("");
  }

  refresh.addEventListener("click", load);
  load();
})();
