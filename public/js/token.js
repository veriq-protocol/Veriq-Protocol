/* Token page: live network status, on-chain contract checks, copy and
   "add network to wallet". Reads only public RPC data. */
(() => {
  "use strict";
  const SITE = window.SITE || {};
  // The token lives on mainnet, whichever network the visitor picked for the rest of the site.
  const EVM = window.Site && ((window.Site.NETWORKS && window.Site.NETWORKS.mainnet) || window.Site.EVM);
  const page = document.querySelector("main.token-page");
  if (!page) return;
  const $ = (name) => page.querySelector(`[data-token="${name}"]`);
  const ca = (SITE.ca || "").trim();

  async function call(method, params = []) {
    const res = await fetch(EVM.rpc, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: AbortSignal.timeout ? AbortSignal.timeout(10000) : undefined,
    });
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
  const copy = $("copy");
  copy?.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(ca);
      copy.textContent = "Copied";
    } catch {
      copy.textContent = "Copy failed";
    }
    setTimeout(() => (copy.textContent = "Copy address"), 1800);
  });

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
      const label = [decodeString(name), decodeString(symbol)].filter(Boolean).join(" · ");
      if (onchainName && label) onchainName.textContent = label;
      const decimalsEl = $("decimals");
      if (decimalsEl && decimalsEl.textContent === "Reading…") decimalsEl.textContent = d === null ? "Unavailable" : String(d);
      const supplyEl = $("supply");
      if (supplyEl && supply && supply !== "0x" && d !== null && d <= 36) {
        supplyEl.textContent = `${formatUnits(BigInt(supply), d)} ${decodeString(symbol)}`.trim();
      } else if (supplyEl) supplyEl.textContent = "Unavailable";
    } catch {
      status.dataset.tone = "warn";
      status.textContent = `Could not reach ${EVM.name} to check the contract. Try again later.`;
      for (const name of ["supply", "decimals"]) {
        const el = $(name);
        if (el && /Reading/.test(el.textContent)) el.textContent = "Unavailable";
      }
    }
  }
  checkContract();

  /* ---------- Add the network to a browser wallet (EIP-3085) ---------- */
  const add = $("add-network");
  const walletStatus = $("wallet-status");
  const say = (text, tone = "") => {
    if (!walletStatus) return;
    walletStatus.textContent = text;
    walletStatus.dataset.tone = tone;
  };
  add?.addEventListener("click", async () => {
    const provider = window.ethereum;
    if (!provider || typeof provider.request !== "function") {
      say(`No browser wallet found. Add ${EVM.name} by hand with the network details below.`, "warn");
      return;
    }
    const chainId = `0x${Number(EVM.chainId).toString(16)}`;
    add.disabled = true;
    say("Waiting for your wallet…");
    try {
      await provider.request({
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
      say(`${EVM.name} is in your wallet.`, "ok");
    } catch (err) {
      say(err && err.code === 4001 ? "Request declined in the wallet." : `The wallet could not add the network${err && err.message ? `: ${err.message}` : "."}`, "warn");
    } finally {
      add.disabled = false;
    }
  });
})();
