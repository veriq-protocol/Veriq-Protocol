/* Token page: live network status, on-chain contract checks, copy,
   "add network to wallet" and "add the token to wallet". Reads only public RPC data. */
(() => {
  "use strict";
  const SITE = window.SITE || {};
  // The token lives on mainnet, whichever network the visitor picked for the rest of the site.
  const EVM = window.Site && ((window.Site.NETWORKS && window.Site.NETWORKS.mainnet) || window.Site.EVM);
  const page = document.querySelector("main.token-page");
  if (!page) return;
  const $ = (name) => page.querySelector(`[data-token="${name}"]`);
  const $$ = (name) => page.querySelectorAll(`[data-token="${name}"]`);
  const ca = (SITE.ca || "").trim();
  // What the contract itself reports (symbol, decimals), once read: the token is added to a wallet with these.
  let facts = null;

  async function call(method, params = []) {
    const res = await window.Site.rpcFetch(method, params, AbortSignal.timeout ? AbortSignal.timeout(10000) : undefined, EVM.rpc);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.json();
    if (body.error) throw new Error(body.error.message || "RPC error");
    return body.result;
  }

  /* ---------- Live block height ---------- */
  const live = $("live");
  const block = $("block");
  let timer = 0;
  async function refresh() {
    clearTimeout(timer);
    if (!EVM || !block) return;
    if (!document.hidden) {
      try {
        const n = BigInt(await call("eth_blockNumber"));
        block.textContent = `${n.toLocaleString("en-US")}`;
        live.dataset.state = "live";
        live.textContent = "Live";
      } catch {
        live.dataset.state = "offline";
        live.textContent = "RPC unreachable";
        if (block.textContent === "Reading…") block.textContent = "Unavailable";
      }
    }
    timer = setTimeout(refresh, 12000);
  }
  document.addEventListener("visibilitychange", () => !document.hidden && refresh());
  refresh();

  /* ---------- Contract ---------- */
  for (const copy of $$("copy")) {
    const label = copy.textContent;
    copy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(ca);
        copy.textContent = "Copied";
      } catch {
        copy.textContent = "Copy failed";
      }
      setTimeout(() => (copy.textContent = label), 1800);
    });
  }

  // ABI string or bytes32 → text
  function decodeString(hex) {
    const h = String(hex || "").replace(/^0x/, "");
    if (!h) return "";
    const bytes = (s) => new TextDecoder().decode(Uint8Array.from(s.match(/../g) || [], (b) => parseInt(b, 16))).replace(/\0+$/, "");
    if (h.length === 64) return bytes(h);
    const length = parseInt(h.slice(64, 128), 16);
    return Number.isFinite(length) ? bytes(h.slice(128, 128 + length * 2)) : "";
  }
  function formatUnits(value, decimals) {
    const s = value.toString().padStart(decimals + 1, "0");
    const whole = BigInt(s.slice(0, s.length - decimals || undefined)).toLocaleString("en-US");
    const frac = decimals ? s.slice(-decimals).replace(/0+$/, "") : "";
    return frac ? `${whole}.${frac.slice(0, 6)}` : whole;
  }

  async function checkContract() {
    const status = $("code");
    if (!EVM || !ca || !status) return;
    if (!/^0x[0-9a-fA-F]{40}$/.test(ca)) {
      status.dataset.tone = "warn";
      status.textContent = `This is not a valid ${EVM.name} address. Check the site configuration.`;
      return;
    }
    try {
      const code = await call("eth_getCode", [ca, "latest"]);
      const size = Math.max(0, (String(code).length - 2) / 2);
      if (!size) {
        status.dataset.tone = "warn";
        status.textContent = `No contract code found at this address on ${EVM.name}.`;
        return;
      }
      status.dataset.tone = "ok";
      status.textContent = `Verified on ${EVM.name}: ${size.toLocaleString("en-US")} ${size === 1 ? "byte" : "bytes"} of contract code at this address.`;
      const read = (selector) => call("eth_call", [{ to: ca, data: selector }, "latest"]).catch(() => null);
      const [name, symbol, decimals, supply] = await Promise.all([read("0x06fdde03"), read("0x95d89b41"), read("0x313ce567"), read("0x18160ddd")]);
      const d = decimals && decimals !== "0x" ? Number(BigInt(decimals)) : null;
      const onchainName = $("onchain-name");
      const sym = decodeString(symbol);
      if (sym && d !== null && d <= 36) facts = { symbol: sym, decimals: d };
      const label = [decodeString(name), sym].filter(Boolean).join(" · ");
      if (onchainName && label) onchainName.textContent = label;
      for (const el of $$("decimals")) if (el.textContent === "Reading…" || (d !== null && el.textContent === "Unavailable")) el.textContent = d === null ? "Unavailable" : String(d);
      for (const el of $$("symbol")) if (sym) el.textContent = sym;
      const supplyEl = $("supply");
      if (supplyEl && supply && supply !== "0x" && d !== null && d <= 36) {
        supplyEl.textContent = `${formatUnits(BigInt(supply), d)} ${decodeString(symbol)}`.trim();
      } else if (supplyEl) supplyEl.textContent = "Unavailable";
    } catch {
      status.dataset.tone = "warn";
      status.textContent = `Could not reach ${EVM.name} to check the contract. Try again later.`;
      for (const name of ["supply", "decimals"]) {
        for (const el of $$(name)) if (/Reading/.test(el.textContent)) el.textContent = "Unavailable";
      }
    }
  }
  // The add-token button waits for this read, so a quick click does not find the symbol missing.
  // The read at page load; a click on "Add to wallet" reads again if it failed (a passing RPC error).
  let contractRead = checkContract().finally(() => (contractRead = null));

  /* ---------- Token bond status (mainnet) ---------- */
  (async () => {
    const el = $("bond-status");
    const address = el?.dataset.address;
    if (!el || !EVM || !/^0x[0-9a-fA-F]{40}$/.test(address || "")) return;
    try {
      const code = await call("eth_getCode", [address, "latest"]);
      el.textContent = code && code !== "0x" ? `The bond contract is live on ${EVM.name}.` : `The bond contract is not deployed on ${EVM.name} yet: anyone can deploy it from the contracts page.`;
    } catch {}
  })();

  /* ---------- Add the network to a browser wallet (EIP-3085) ---------- */
  const add = $("add-network");
  const sayIn = (el) => (text, tone = "") => {
    if (!el) return;
    el.textContent = text;
    el.dataset.tone = tone;
  };
  const say = sayIn($("wallet-status"));
  const wallet = () => {
    const provider = window.ethereum;
    return provider && typeof provider.request === "function" ? provider : null;
  };
  const chainId = EVM ? `0x${Number(EVM.chainId).toString(16)}` : "";
  const addChain = (provider) =>
    provider.request({
      method: "wallet_addEthereumChain",
      params: [
        {
          chainId,
          chainName: EVM.name,
          nativeCurrency: { name: "Ether", symbol: EVM.currency || "ETH", decimals: 18 },
          rpcUrls: [EVM.rpc],
          blockExplorerUrls: EVM.explorer ? [EVM.explorer] : [],
        },
      ],
    });
  const failure = (err, what) => (err && err.code === 4001 ? "Request declined in the wallet." : `The wallet could not ${what}${err && err.message ? `: ${err.message}` : "."}`);
  add?.addEventListener("click", async () => {
    const provider = wallet();
    if (!provider) {
      say(`No browser wallet found. Add ${EVM.name} by hand with the network details below.`, "warn");
      return;
    }
    add.disabled = true;
    say("Waiting for your wallet…");
    try {
      await addChain(provider);
      say(`${EVM.name} is in your wallet.`, "ok");
    } catch (err) {
      say(failure(err, "add the network"), "warn");
    } finally {
      add.disabled = false;
    }
  });

  /* ---------- Add the token to a browser wallet (EIP-747) ----------
     The wallet is moved to the token's network first: wallets add a token to the network they are on. */
  const addToken = $("add-token");
  const sayToken = sayIn($("add-token-status"));
  addToken?.addEventListener("click", async () => {
    const provider = wallet();
    if (!provider) {
      sayToken(`No browser wallet found. In your wallet, import a token on ${EVM.name} with the contract address above${facts ? `, symbol ${facts.symbol} and ${facts.decimals} decimals` : ""}.`, "warn");
      return;
    }
    addToken.disabled = true;
    try {
      if (!facts) {
        sayToken(`Reading the token from ${EVM.name}…`);
        await (contractRead ||= checkContract().finally(() => (contractRead = null)));
      }
      if (!facts) {
        sayToken(`Could not read the token from ${EVM.name}. Try again later, or add it by hand with the details below.`, "warn");
        return;
      }
      const current = await provider.request({ method: "eth_chainId" }).catch(() => null);
      if (String(current || "").toLowerCase() !== chainId) {
        sayToken(`Asking your wallet to switch to ${EVM.name}…`);
        try {
          await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId }] });
        } catch (err) {
          // 4902: the wallet does not know the network yet
          if (!err || (err.code !== 4902 && !(err.data && err.data.originalError && err.data.originalError.code === 4902))) throw err;
          await addChain(provider);
        }
        // A wallet can add the network and still stay on another one: the token would then be added to the wrong network.
        const after = await provider.request({ method: "eth_chainId" }).catch(() => null);
        if (String(after || "").toLowerCase() !== chainId) {
          sayToken(`Your wallet is not on ${EVM.name}. Switch to ${EVM.name} in your wallet, then press the button again.`, "warn");
          return;
        }
      }
      sayToken("Waiting for your wallet…");
      const added = await provider.request({
        method: "wallet_watchAsset",
        params: { type: "ERC20", options: { address: ca, symbol: facts.symbol, decimals: facts.decimals, image: `${(SITE.url || location.origin).replace(/\/$/, "")}/brand/icon-512.png` } },
      });
      if (added === false) sayToken("The token was not added.", "warn");
      else sayToken(`${facts.symbol} is in your wallet. Check that the address it shows matches the one above, every character.`, "ok");
    } catch (err) {
      sayToken(failure(err, "add the token"), "warn");
    } finally {
      addToken.disabled = false;
    }
  });
})();
