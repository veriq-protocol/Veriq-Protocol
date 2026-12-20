/* Deploy page: deploys the verifier, registry, vault, (mainnet only) token bond and agent launchpad through the CREATE2 deployment proxy.
   Data (init code, salt, addresses) comes from dist/js/deploy-data.js, written by the build. The agent
   launchpad (versions 3 and 4) has a salt of its own: as a Uniswap v4 hook its address must carry its hook
   flags. Version 4's init code also carries its platform fee recipient, shown with it. */
(() => {
  "use strict";
  const { esc, wallet, rpc, explorerUrl, formatEth, EVM } = window.Site;
  const V = window.Veriq;
  const D = window.VERIQ_DEPLOY;
  const main = document.querySelector("main.deploy-page");
  if (!main || !V) return;
  const $ = (k) => main.querySelector(`[data-deploy="${k}"]`);
  // The token bond is fixed to the project token, which exists on mainnet only: the testnet lists the others.
  const items = (D?.items || []).filter((i) => !(i.mainnetOnly && EVM.testnet));
  const state = { code: {}, gas: {}, gasPrice: null, busy: null, error: "", note: "", failed: false };

  const hashOf = (hex) => "0x" + V.toHex(V.keccak(V.fromHex(hex)));
  const kb = (hex) => ((hex.length - 2) / 2 / 1024).toFixed(1) + " KB";
  // Every contract needs the verifier first; the token bond also needs the registry, whose identities it uses,
  // and the agent launchpad the vault, which holds agents' treasuries.
  const needs = (item) =>
    item.key === "verifier"
      ? null
      : !state.code.verifier
      ? "verifier"
      : item.key === "bond" && !state.code.registry
      ? "registry"
      : item.key === "agents" && !state.code.vault
      ? "vault"
      : item.poolManager && !state.code.poolManager
      ? "pool manager"
      : null;
  const ready = (item) => !needs(item);
  const saltOf = (item) => item.salt || D.salt;
  // The Uniswap v4 pool manager the agent launchpad (versions 3 and 4) opens its pools in: not deployed from here.
  const poolManager = items.find((i) => i.poolManager)?.poolManager || null;
  // Per-contract settings from contracts/compile.mjs: the verifier uses the legacy pipeline, the others via-IR.
  const settingsText = (s) =>
    s ? `${s.viaIR ? "via-IR" : "legacy pipeline"} · optimizer ${Number(s.optimizer?.runs || 0).toLocaleString("en-US")} runs · EVM ${s.evmVersion}` : "See contracts/compile.mjs";

  async function refresh() {
    state.failed = false;
    try {
      const [gasPrice, pm, ...codes] = await Promise.all([
        rpc("eth_gasPrice"),
        poolManager ? rpc("eth_getCode", [poolManager, "latest"]) : null,
        ...items.map((i) => rpc("eth_getCode", [i.address, "latest"])),
      ]);
      state.gasPrice = BigInt(gasPrice);
      state.code.poolManager = !!pm && pm !== "0x";
      items.forEach((i, n) => (state.code[i.key] = !!codes[n] && codes[n] !== "0x"));
      $("net").textContent = `${EVM.name} · chain ${EVM.chainId}`;
      if (state.unreachable) state.error = ""; // the chain answers again: drop the earlier "could not be reached"
      state.unreachable = false;
      await Promise.all(
        items.map(async (i) => {
          if (i.retired || state.code[i.key] || !ready(i) || state.gas[i.key]) return;
          try {
            const from = wallet.address || "0x000000000000000000000000000000000000dEaD";
            state.gas[i.key] = BigInt(await rpc("eth_estimateGas", [{ from, to: D.factory, data: saltOf(i) + i.initcode.slice(2) }]));
          } catch {}
        }),
      );
    } catch (err) {
      // Without an answer from the chain the state of each contract is unknown: say so, offer a retry,
      // and show no Deploy button.
      state.failed = state.unreachable = true;
      state.error = `${EVM.name} could not be reached: ${err.message}`;
      $("net").textContent = `${EVM.name} unreachable`;
    }
    render();
  }

  // A retired contract (an earlier version) is listed only where it was deployed, and never offered again.
  const shown = () => items.filter((i) => !i.retired || state.code[i.key]);

  function render() {
    if (!items.length) {
      $("items").innerHTML = `<li class="deploy-empty">This build has no compiled contracts.</li>`;
      return;
    }
    $("items").innerHTML = shown()
      .map((i, n) => {
        const done = state.code[i.key];
        const unknown = done === undefined;
        const waiting = !done && !ready(i);
        const gas = state.gas[i.key];
        const cost = gas && state.gasPrice ? `≈ ${formatEth(gas * state.gasPrice, 6)} ${EVM.currency} (${gas.toLocaleString("en-US")} gas)` : "—";
        const button = unknown
          ? state.failed
            ? `<button class="deploy-button" type="button" data-retry>Try again</button>`
            : ""
          : done || i.retired
          ? `<a class="deploy-button" href="${esc(explorerUrl("address", i.address))}" target="_blank" rel="noopener noreferrer">View on explorer ↗</a>`
          : `<button class="deploy-button deploy-button--primary" type="button" data-key="${esc(i.key)}"${waiting || state.busy ? " disabled" : ""}>${state.busy === i.key ? "Deploying…" : waiting ? `Deploy the ${needs(i)} first` : "Deploy"}</button>`;
        return (
          `<li class="deploy-item" data-done="${!!done}"><div class="deploy-item-main"><span class="deploy-index">${n + 1}</span><div><h3>${esc(i.name)}</h3><code>${esc(i.address)}</code></div>` +
          `<span class="deploy-state">${unknown ? (state.failed ? "Unknown" : "Checking") : done ? (i.retired ? "Deployed · replaced" : "Deployed") : "Not deployed"}</span></div>` +
          `<dl><div><dt>Contract</dt><dd>${esc(i.contract)}</dd></div><div><dt>Compiler</dt><dd>${esc(settingsText(i.settings))}</dd></div><div><dt>Init code</dt><dd>${kb(i.initcode)} · hash <code>${esc(hashOf(i.initcode).slice(0, 18))}…</code></dd></div>${i.salt ? `<div><dt>Salt</dt><dd><code>${esc(i.salt.slice(0, 18))}…</code> · its own, so the address ends in the Uniswap v4 hook flags</dd></div>` : ""}${i.poolManager ? `<div><dt>Pool manager</dt><dd><a href="${esc(explorerUrl("address", i.poolManager))}" target="_blank" rel="noopener noreferrer"><code>${esc(i.poolManager)}</code></a> · Uniswap v4, fixed in the constructor${state.code.poolManager === false ? " · not found on this network" : ""}</dd></div>` : ""}${i.platformFeeTo ? `<div><dt>Platform fee recipient</dt><dd><a href="${esc(explorerUrl("address", i.platformFeeTo))}" target="_blank" rel="noopener noreferrer"><code>${esc(i.platformFeeTo)}</code></a> · fixed in the constructor; collects the 1% platform fee and can hand the role to another wallet, nothing more</dd></div>` : ""}${i.token ? `<div><dt>Token</dt><dd><a href="${esc(explorerUrl("address", i.token))}" target="_blank" rel="noopener noreferrer"><code>${esc(i.token)}</code></a> · fixed in the constructor, ${esc(EVM.name)} only</dd></div>` : ""}${i.retired ? `<div><dt>Status</dt><dd>Replaced for new launches by the version above; it stays on-chain and keeps working as deployed</dd></div>` : ""}${done || unknown ? "" : `<div><dt>Estimated fee</dt><dd>${esc(cost)}</dd></div>`}</dl>` +
          `<div class="deploy-actions">${button}</div></li>`
        );
      })
      .join("");
    $("message").textContent = state.error || state.note;
    $("message").dataset.error = String(!!state.error);
    $("facts").innerHTML = [
      ["Deployment proxy", `<a href="${esc(explorerUrl("address", D.factory))}" target="_blank" rel="noopener noreferrer"><code>${esc(D.factory)}</code></a>`],
      ["Salt", `<code>${esc(D.salt)}</code> = keccak256("veriq-protocol/v1"), for every contract but the agent launchpad (its own salt is above)`],
      ["Compiler", "solc 0.8.39 · no metadata hash · settings per contract above"],
      ["Verification input", `<a href="https://github.com/veriq-protocol/veriq-protocol/tree/main/contracts/out" target="_blank" rel="noopener noreferrer">contracts/out/&lt;Contract&gt;.input.json</a> (solc standard JSON)`],
    ]
      .map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`)
      .join("");
  }

  async function deploy(key) {
    const item = items.find((i) => i.key === key && !i.retired);
    if (!item || state.busy) return;
    state.error = state.note = "";
    if (!wallet.address) {
      window.Site.openWalletDialog(main.querySelector(`[data-key="${key}"]`));
      return;
    }
    state.busy = key;
    render();
    try {
      await wallet.ensureChain();
      if ((await rpc("eth_getCode", [D.factory, "latest"])) === "0x") throw new Error(`The deployment proxy is missing on this network.`);
      state.note = "Confirm the transaction in your wallet.";
      render();
      const gas = state.gas[key] ? (state.gas[key] * 12n) / 10n : undefined;
      const hash = await wallet.sendTransaction({ to: D.factory, data: saltOf(item) + item.initcode.slice(2), ...(gas ? { gas } : {}) });
      state.note = `Sent ${hash.slice(0, 12)}… Waiting for ${EVM.name}.`;
      render();
      await V.waitForReceipt(hash);
      const code = await rpc("eth_getCode", [item.address, "latest"]);
      if (code === "0x") throw new Error("The transaction succeeded but no code is at the expected address.");
      state.code[key] = true;
      state.note = `${item.name} deployed.`;
    } catch (err) {
      state.error = err.message || "Deployment failed.";
      state.note = "";
    } finally {
      state.busy = null;
      state.gas = {};
      refresh();
    }
  }

  main.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-key]");
    if (b) deploy(b.dataset.key);
    if (e.target.closest("button[data-retry]")) {
      state.error = "";
      $("net").textContent = `Reading ${EVM.name}…`;
      render();
      refresh();
    }
  });
  wallet.on(() => refresh());
  render();
  refresh();
})();
