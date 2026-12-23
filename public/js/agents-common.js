/* Shared by the Agents page (/agents) and the agent page (/agent): the launchpad versions, formatting, the
   launchpad's errors in plain words, safe display of text that agents' keys sign, key files (encrypted; their
   keys are made, unlocked and used only in the Veriq signer frame, see V.signer), and sending a transaction
   after checking it with eth_call. Exposes window.AgentsUI.
   Version 3 (V.agents) gives each agent a Uniswap v4 pool; version 2 (V.agentsV2) keeps its own curve. Both
   stay readable and tradable here; new launches use version 3 once it is deployed on the network. */
(() => {
  "use strict";
  const V = window.Veriq;
  if (!V || !window.Site) return;
  const { esc, EVM, explorerUrl, rpc, wallet } = window.Site;
  const A = V.agents;
  const API = { 2: V.agentsV2, 3: V.agents };
  // The helpers of launchpad `version` (3 by default).
  const api = (version) => API[version] || V.agents;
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
  // ETH that one million tokens cost at the current price (in wei), for display; `L` is the agent's launchpad.
  const perMillion = (ethReserve, tokenReserve, L = A) =>
    ((L.quote.VIRTUAL_ETH + BigInt(ethReserve)) * 10n ** 24n) / (BigInt(tokenReserve) + L.quote.VIRTUAL_TOKENS);
  const soldPercent = (tokenReserve) => Number(((A.SUPPLY - BigInt(tokenReserve)) * 10000n) / A.SUPPLY) / 100;
  const short = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "");
  const shortId = (id) => `${V.PREFIX}${String(id).slice(2, 10)}…${String(id).slice(-6)}`;
  const link = (kind, value, label) =>
    `<a href="${esc(explorerUrl(kind, value))}" target="_blank" rel="noopener noreferrer"><code>${esc(label ?? value)}</code> ↗</a>`;
  // Version 2's agents keep their first links (/agent/?id=N); version 3's carry v=3.
  const agentHref = (id, version = 3) => window.Site.withNetwork(version === 3 ? `/agent/?v=3&id=${Number(id)}` : `/agent/?id=${Number(id)}`);
  // The agent's pool on DexScreener (Robinhood Chain mainnet only); the pair address is the v4 pool id.
  const dexUrl = (poolId) => (EVM.chainId === 4663 && /^0x[0-9a-f]{64}$/i.test(poolId || "") ? `https://dexscreener.com/robinhood/${String(poolId).toLowerCase()}` : null);
  const date = (sec) => window.Site.when(sec * 1000, "date");

  const deployed = (signal, L = A) => (L.address ? V.isDeployed(L.address, signal) : Promise.resolve(false));
  // The launchpad new agents launch on: version 3 once it is deployed here, else version 2, else null.
  async function launchpad(signal) {
    if (await deployed(signal, V.agents)) return V.agents;
    if (await deployed(signal, V.agentsV2)) return V.agentsV2;
    return null;
  }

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
    BadData: "The action's data has the wrong length.",
    BadTax: "The creator tax must be between 0% and 10%.",
    BadFeeTo: "The fee recipient cannot be the launchpad or the vault itself. For the vault, choose the agent’s treasury.",
    BadImage: "The picture is not allowed: a PNG, JPEG or WebP of at most 12,288 bytes.",
    InsufficientTokens: "Fewer tokens than that have been sold, so they cannot all be sold back.",
    TooLarge: "That amount is larger than the pool can take.",
    InsufficientBalance: "Your wallet does not hold that many tokens.",
    ZeroAmount: "Enter an amount above zero.",
    Slippage: "The price moved past your limit before the trade was included. Nothing was traded; try again.",
    Expired: "The deadline or signature expired. Try again.",
    BadWindow: "The signature's expiry is too far ahead.",
    LaunchBuyTooLarge: "The first buy would take more than 10% of the supply.",
    TransferFailed: "A transfer failed. Nothing was changed.",
    Reentrancy: "The call tried to re-enter the contract.",
    NotFeeRecipient: "Only the fee recipient’s wallet can collect this agent’s tax. Connect that wallet.",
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
  // `from`, when given, is the account the call was prepared for (a launch signs its creator).
  async function send({ to, data, value = 0n, words, from: expected }, onStage = () => {}) {
    const from = wallet.address;
    if (!from || (expected && from.toLowerCase() !== String(expected).toLowerCase())) throw new Error("The wallet account changed. Start again; nothing was sent.");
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

  /* ---------- The Veriq signer ----------
     The page never holds an agent's seed, secret key or passphrase: V.signer makes, unlocks and uses the key in
     a sandboxed frame, where the person types the passphrase and clicks Sign. The page gets public keys,
     encrypted key files and signatures. */
  // Cancel or Escape in the signer (or a request the page gave up): nothing was signed, so the page goes back quietly.
  const cancelled = (err) => err?.code === "cancelled" || err?.name === "AbortError";
  // The public half of a key the signer made or unlocked, { identity, publicKey }, checked against itself and,
  // when the key came from a file, against the identity that file names.
  function signerKey(r, file) {
    const publicKey = V.fromHex(String(r?.publicKey || ""));
    const identity = "0x" + V.toHex(V.commitment(publicKey));
    if (identity !== r.identity) throw new Error("The Veriq signer answered with a public key that does not match its identity. Nothing was used.");
    if (file && file.identity !== identity) throw new Error("The Veriq signer answered with another key than this file's. Nothing was used.");
    return { identity, publicKey };
  }
  // Checks a signature from the signer against the digest this page computed itself and the key's public key.
  function checkSigned(r, digest, publicKey) {
    if (V.toHex(r.digest) !== V.toHex(digest) || !V.pq.verify(r.signature, digest, publicKey)) throw new Error("The signature from the Veriq signer did not verify here. Nothing was sent.");
    return r.signature;
  }
  const readFile = (input) =>
    new Promise((resolve, reject) => {
      const f = input.files?.[0];
      if (!f) return reject(new Error("Choose the agent's key file, or paste its text."));
      if (f.size > 1e4) return reject(new Error("This file is too large to be an agent key."));
      const r = new FileReader();
      r.onload = () => resolve(String(r.result));
      r.onerror = () => reject(new Error("The file could not be read."));
      r.readAsText(f);
    });

  /* Some wallet apps' browsers cannot open files at all, so a key file can also come in as pasted text,
     copied from a browser that can open it. Returns the parsed file (still encrypted) and where it came from. */
  async function keyFile(input, area) {
    const text = (area?.value || "").trim();
    if (!text) return { file: V.agentKey.parse(await readFile(input)), pasted: false };
    try {
      return { file: V.agentKey.parse(text), pasted: true };
    } catch {
      throw new Error("The pasted text is not a whole Veriq agent key file. Copy all of it again and paste it here.");
    }
  }
  // A chosen file and pasted text never both wait: choosing one clears the other.
  function pairKeyInputs(input, area) {
    input?.addEventListener("change", () => {
      if (input.files?.length && area) area.value = "";
    });
    area?.addEventListener("input", () => {
      if (area.value.trim() && input?.files?.length) {
        input.value = "";
        window.Site.syncFile?.(input);
      }
    });
  }
  // The key file as one line of text: encrypted like the file, for pasting where a file cannot be opened.
  const keyFileText = (file) => JSON.stringify(file);
  // Copies text; resolves to true when the browser took it.
  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {}
    const t = document.createElement("textarea");
    t.value = text;
    t.setAttribute("readonly", "");
    t.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;opacity:0";
    document.body.append(t);
    t.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {}
    t.remove();
    return ok;
  }
  /* Copies a key file's text and says so in `status`; when the browser will not copy, the text is shown in
     `box` (a read-only textarea), selected, to copy by hand. */
  async function copyKeyFile(file, status, box) {
    const text = keyFileText(file);
    const ok = await copyText(text);
    status.dataset.error = "false";
    if (box) {
      box.hidden = ok;
      box.value = ok ? "" : text;
    }
    if (ok) {
      status.textContent = "Copied. Paste it where this page asks for the key file’s text, or keep it with your notes as a second copy. It is encrypted with the passphrase, like the file.";
    } else {
      status.textContent = "This browser would not copy it. Select all the text below and copy it by hand.";
      box?.focus();
      box?.select();
    }
  }

  /* ---------- Creator tax and pictures ---------- */
  // 500 → "5%", 125 → "1.25%", 0 → "0%".
  const taxText = (bps) => `${(Number(bps) / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;
  // "2.5" (percent, up to two decimals) → 250 basis points; throws with a plain reason.
  function parseTax(text) {
    const t = String(text ?? "").trim().replace(/%$/, "").trim().replace(/^(\d{1,2}),(\d{0,2})$/, "$1.$2"); // "2,5" from a comma keypad
    if (!t) return 0;
    if (!/^\d{1,2}(\.\d{0,2})?$/.test(t)) throw new Error("Enter a percentage from 0 to 10, with at most two decimals.");
    const [whole, frac = ""] = t.split(".");
    const bps = Number(whole) * 100 + Number((frac + "00").slice(0, 2));
    if (bps > A.MAX_TAX_BPS) throw new Error("The tax can be at most 10%.");
    return bps;
  }

  // A picture's bytes as an object URL, typed by its first bytes (PNG, JPEG or WebP only; never SVG or
  // HTML), so it can only ever be drawn as an image. Cached by the data contract that holds it.
  const urls = new Map();
  function imageUrl(bytes, key) {
    if (key && urls.has(key)) return urls.get(key);
    const type = bytes && A.imageType(bytes);
    const url = type ? URL.createObjectURL(new Blob([bytes], { type })) : null;
    if (key && url) urls.set(key, url);
    return url;
  }
  // The pictures of several agents, read a few at a time (each is one call), cached by data contract.
  async function pictures(agents, onEach, signal) {
    const todo = agents.filter((a) => a.image && a.image !== V.ETH);
    let next = 0;
    const worker = async () => {
      while (next < todo.length && !signal?.aborted) {
        const a = todo[next++];
        try {
          const url = urls.get(a.image) || imageUrl(await api(a.version).image(a.id, signal), a.image);
          if (url) onEach(a, url);
        } catch {}
      }
    };
    await Promise.all([worker(), worker(), worker()]);
  }
  // A square picture or, without one, the ticker's first character, for cards and headings.
  const avatar = (a, url, cls = "") =>
    url
      ? `<span class="agents-avatar ${cls}"><img src="${esc(url)}" alt="" decoding="async" /></span>`
      : `<span class="agents-avatar ${cls}" data-image="${esc(a.image || "")}"><b>${esc(String(a.symbol || "?").slice(0, 1))}</b></span>`;

  // A picture from the gallery or files, cropped to a square and shrunk until it fits the contract's
  // 12,288 bytes: WebP first, then JPEG, at smaller sizes and lower quality until it fits. The bytes
  // are checked with the contract's own rule before they are used.
  async function shrinkImage(file) {
    if (!file) throw new Error("Choose a picture.");
    if (file.size > 40e6) throw new Error("This file is too large to open here (over 40 MB).");
    let bitmap;
    try {
      bitmap = await createImageBitmap(file);
    } catch {
      bitmap = await new Promise((resolve, reject) => {
        const img = new Image();
        const url = URL.createObjectURL(file);
        img.onload = () => (URL.revokeObjectURL(url), resolve(img));
        img.onerror = () => (URL.revokeObjectURL(url), reject(new Error("This browser cannot open that picture. Try a PNG, JPEG or WebP.")));
        img.src = url;
      });
    }
    const w = bitmap.width;
    const h = bitmap.height;
    if (!w || !h) throw new Error("The picture is empty.");
    const side = Math.min(w, h);
    const sx = (w - side) / 2;
    const sy = (h - side) / 2;
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    const encode = (type, q) => new Promise((resolve) => canvas.toBlob(resolve, type, q));
    for (const size of [256, 224, 192, 160, 128, 112, 96, 80, 64]) {
      const px = Math.min(size, side);
      canvas.width = canvas.height = px;
      ctx.fillStyle = "#ffffff"; // JPEG has no transparency: transparent parts become white
      ctx.fillRect(0, 0, px, px);
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(bitmap, sx, sy, side, side, 0, 0, px, px);
      for (const type of ["image/webp", "image/jpeg"]) {
        for (const q of [0.86, 0.78, 0.7, 0.6, 0.5, 0.42]) {
          const blob = await encode(type, q);
          if (!blob || blob.size > A.MAX_IMAGE) continue;
          const bytes = new Uint8Array(await blob.arrayBuffer());
          if (A.checkImage(bytes) === null) {
            bitmap.close?.();
            return { bytes, type: A.imageType(bytes), size: px };
          }
        }
      }
    }
    bitmap.close?.();
    throw new Error("This picture could not be made small enough. Try a simpler one.");
  }

  window.AgentsUI = {
    E18,
    clean,
    text,
    fmtEth,
    fmtTokens,
    compact,
    api,
    launchpad,
    dexUrl,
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
    cancelled,
    signerKey,
    checkSigned,
    readFile,
    keyFile,
    pairKeyInputs,
    keyFileText,
    copyKeyFile,
    taxText,
    parseTax,
    imageUrl,
    pictures,
    avatar,
    shrinkImage,
  };
})();
