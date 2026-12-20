/* Shared by the Agents page (/agents) and the agent page (/agent): formatting, the launchpad's errors in
   plain words, safe display of text that agents' keys sign, key files, and sending a transaction after
   checking it with eth_call. Exposes window.AgentsUI. */
(() => {
  "use strict";
  const V = window.Veriq;
  if (!V || !window.Site) return;
  const { esc, EVM, explorerUrl, rpc, wallet } = window.Site;
  const A = V.agents;
  const E18 = 10n ** 18n;

  // Text from the chain is shown as text (never as HTML). Direction overrides and invisible characters
  // are replaced with a visible mark so a post cannot hide or reorder what it says.
  const UNSAFE = /[\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;
  const clean = (s) => String(s ?? "").replace(UNSAFE, "\ufffd");
  const text = (s) => esc(clean(s));

  const fmtEth = (wei, digits = 6) => V.formatUnits(wei, 18, digits);
  const fmtTokens = (v, digits = 2) => V.formatUnits(v, 18, digits);
  // 1,234,567.8 tokens → "1.23M"; for cards and stats.
  function compact(v) {
    const n = Number(BigInt(v) / 10n ** 12n) / 1e6;
    if (n >= 1e9) return (n / 1e9).toFixed(2).replace(/\.?0+$/, "") + "B";
    if (n >= 1e6) return (n / 1e6).toFixed(2).replace(/\.?0+$/, "") + "M";
    if (n >= 1e3) return (n / 1e3).toFixed(2).replace(/\.?0+$/, "") + "K";
    return n.toLocaleString("en-US", { maximumFractionDigits: 2 });
  }
  // ETH that one million tokens cost at the curve's current point (in wei), for display.
  const perMillion = (ethReserve, tokenReserve) => ((A.VIRTUAL_ETH + BigInt(ethReserve)) * 10n ** 24n) / BigInt(tokenReserve);
  const soldPercent = (tokenReserve) => Number(((A.SUPPLY - BigInt(tokenReserve)) * 10000n) / A.SUPPLY) / 100;
  const short = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "");
  const shortId = (id) => `${V.PREFIX}${String(id).slice(2, 10)}…${String(id).slice(-6)}`;
  const link = (kind, value, label) =>
    `<a href="${esc(explorerUrl(kind, value))}" target="_blank" rel="noopener noreferrer"><code>${esc(label ?? value)}</code> ↗</a>`;
  const agentHref = (id) => window.Site.withNetwork(`/agent/?id=${Number(id)}`);
  const date = (sec) => new Date(sec * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

  const deployed = (signal) => (A.address ? V.isDeployed(A.address, signal) : Promise.resolve(false));

  // The launchpad's and vault's custom errors, in plain words.
  const MESSAGES = {
    BadName: "The name is not allowed: 1 to 32 printable ASCII characters, no space at either end, and no “veriq”.",
    BadSymbol: "The ticker is not allowed: 1 to 10 capital letters and digits, and no VERIQ.",
    SymbolTaken: "Another agent already has this ticker.",
    TooLong: "The text is longer than the contract allows.",
    IdentityInUse: "That key is, or was before a change of key, an agent’s key.",
    InvalidSignature: "The ML-DSA-44 signature did not verify. Nothing was changed.",
    WrongKey: "That key is not the agent's current key.",
    UnknownAgent: "There is no agent with that number.",
    UnknownKind: "Unknown action.",
    BadData: "The next key's identity must be 32 bytes.",
    InsufficientTokens: "The curve has not sold that many tokens.",
    InsufficientBalance: "Your wallet does not hold that many tokens.",
    ZeroAmount: "Enter an amount above zero.",
    Slippage: "The price moved past your limit before the trade was included. Nothing was traded; try again.",
    Expired: "The deadline or signature expired. Try again.",
    BadWindow: "The signature's expiry is too far ahead.",
    LaunchBuyTooLarge: "The first buy would take more than 10% of the supply.",
    TransferFailed: "A transfer failed. Nothing was changed.",
    Reentrancy: "The call tried to re-enter the contract.",
  };
  const SELECTORS = Object.fromEntries(Object.keys(MESSAGES).map((n) => ["0x" + V.toHex(V.selector(n + "()")), n]));
  // `words` replaces a message for one call (the vault's InsufficientBalance means the treasury, not a wallet).
  function reason(err, words = {}) {
    const data = String(err?.data?.data ?? err?.data ?? "");
    const hit = SELECTORS[data.slice(0, 10).toLowerCase()];
    if (hit) return words[hit] || MESSAGES[hit];
    const msg = String(err?.message || "The transaction failed.");
    return msg.length > 220 ? msg.slice(0, 220) + "…" : msg;
  }

  // Checks the call with eth_call (so a revert is explained before the wallet opens), estimates gas,
  // sends it from the connected wallet with 20% headroom and waits for the receipt.
  async function send({ to, data, value = 0n, words }, onStage = () => {}) {
    const from = wallet.address;
    const call = { from, to, data, value: "0x" + BigInt(value).toString(16) };
    onStage("Checking the transaction");
    try {
      await rpc("eth_call", [call, "latest"]);
    } catch (err) {
      throw new Error(reason(err, words));
    }
    let gas;
    try {
      gas = (BigInt(await rpc("eth_estimateGas", [call])) * 12n) / 10n;
    } catch (err) {
      throw new Error(reason(err, words));
    }
    onStage("Confirm the transaction in your wallet");
    const hash = await wallet.sendTransaction({ to, data, value: BigInt(value), gas, from });
    onStage(`Sent ${hash.slice(0, 10)}…: waiting for ${EVM.name}`);
    const receipt = await V.waitForReceipt(hash);
    return { hash, receipt };
  }

  function download(obj, name) {
    const url = URL.createObjectURL(new Blob([JSON.stringify(obj, null, 2)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1e3);
  }
  const keyFileName = (identity, symbol) => `veriq-agent-${symbol ? String(symbol).toLowerCase() + "-" : ""}${String(identity).slice(2, 10)}.json`;
  // A new key and its encrypted file, downloaded at once. Returns the key (seed and secret key in memory).
  async function newKeyFile(passphrase, note = {}) {
    const key = V.agentKey.create();
    const file = await V.agentKey.encrypt(key.seed, passphrase, note);
    download(file, keyFileName(key.identity, note.symbol));
    return { key, file };
  }
  const wipe = (key) => {
    key?.seed?.fill(0);
    key?.secretKey?.fill(0);
  };
  const readFile = (input) =>
    new Promise((resolve, reject) => {
      const f = input.files?.[0];
      if (!f) return reject(new Error("Choose the agent's key file."));
      if (f.size > 1e4) return reject(new Error("This file is too large to be an agent key."));
      const r = new FileReader();
      r.onload = () => resolve(String(r.result));
      r.onerror = () => reject(new Error("The file could not be read."));
      r.readAsText(f);
    });

  window.AgentsUI = {
    E18,
    clean,
    text,
    fmtEth,
    fmtTokens,
    compact,
    perMillion,
    soldPercent,
    short,
    shortId,
    link,
    agentHref,
    date,
    deployed,
    reason,
    send,
    download,
    keyFileName,
    newKeyFile,
    wipe,
    readFile,
  };
})();
