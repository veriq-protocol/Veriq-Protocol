/* Wallet page on the EVM chain (Robinhood Chain): portfolio, identity status, attested transfers,
   receive address and attested activity.
   A transfer goes through VeriqRegistry.transfer / transferToken, which move ETH or an ERC-20 only
   when the wallet's registered ML-DSA-44 key signed that exact transfer (contracts/PROTOCOL.md).
   The ML-DSA-44 key is decrypted from the local backup (IndexedDB veriq-identity-v1) and signs here. */
(() => {
  "use strict";
  const Site = window.Site;
  const { esc, morph, wallet, validAddress, explorerUrl, EVM } = Site;
  const V = window.Veriq || null;
  const SITE = window.SITE || {};

  const main = document.querySelector("main.pq-wallet-workspace");
  if (!main) return;

  const NET = EVM.name;
  const CUR = EVM.currency || "ETH";
  const CHAIN_ID = Number(EVM.chainId);
  const CONTRACTS = V?.deployments?.contracts || {};
  const REGISTRY = CONTRACTS.registry?.address?.toLowerCase() || null;
  const ZERO = "0x0000000000000000000000000000000000000000";
  const EXPIRY = 600; // seconds a transfer signature stays valid
  const ACTIVITY_SHOWN = 25;
  const BACKUP_DB = "veriq-identity-v1";
  const BACKUP_STORE = "encrypted-identities";
  const BACKUP_AAD = "Veriq Identity Vault v1";
  const PBKDF2_ITERATIONS = 600_000;

  const view = (name) => main.querySelector(`[data-view="${name}"]`);
  const session = main.querySelector(".pq-session");
  const sessionContent = session?.querySelector(".pq-session-content");
  const form = main.querySelector(".pq-send-form");
  if (!session || !sessionContent || !form) return;
  const fieldset = form.querySelector("fieldset");
  const select = form.querySelector('select[name="asset"]');
  const submit = form.querySelector('button[type="submit"]');

  /* ---------- Formatting ---------- */
  const short = (a) => (a && a.length > 14 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a || "");
  const shortId = (id) => (id ? `${id.slice(0, 19 + 8)}…${id.slice(-6)}` : "");
  const plural = (n, one, many = one + "s") => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
  const ext = (href, text, cls = "pq-link") => `<a class="${cls}" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${text}</a>`;
  const txLink = (hash) => ext(explorerUrl("tx", hash), `${esc(short(hash))} ↗`);
  const addrLink = (a) => ext(explorerUrl("address", a), `<code>${esc(short(a))}</code>`);
  const units = (value, decimals) => (decimals == null ? `${BigInt(value).toLocaleString("en-US")} units` : V ? V.formatUnits(value, decimals, 6) : Site.formatEth(value));
  const usd = (n) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: n !== 0 && Math.abs(n) < 1 ? 4 : 2 }).format(n);
  const cleanText = (s, max = 32) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, max);
  function ago(ts) {
    const s = Math.max(0, Date.now() / 1000 - ts);
    if (s < 60) return "Just now";
    if (s < 3600) return `${Math.floor(s / 60)} min ago`;
    if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
    return new Date(ts * 1000).toLocaleDateString("en-US", { day: "numeric", month: "short", year: "numeric" });
  }
  const dateText = (ts) => new Date(ts * 1000).toLocaleString("en-US", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
  // A message fit to show, or "" for an aborted request.
  function problem(err, fallback = "Something went wrong. Try again.") {
    if (err?.name === "AbortError") return "";
    const text = String(err?.message || "");
    if (err?.name === "TimeoutError" || /failed to fetch|networkerror|load failed|network request failed/i.test(text)) return `Could not reach ${NET}. Check your connection and try again.`;
    return text && text.length < 220 ? text : fallback;
  }
  const aborted = (err) => err?.name === "AbortError";
  function withTimeout(signal, ms) {
    const c = new AbortController();
    const timer = setTimeout(() => c.abort(new DOMException("The request timed out.", "TimeoutError")), ms);
    if (signal?.aborted) c.abort(signal.reason);
    signal?.addEventListener("abort", () => c.abort(signal.reason), { once: true });
    c.signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
    return c.signal;
  }
  const nextFrame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));

  /* ---------- State ----------
     One state object per connected account; switching accounts aborts everything and starts again. */
  const fresh = (account) => ({
    account,
    deploy: V ? (REGISTRY ? "checking" : "missing") : "nolib", // checking | live | missing | error | nolib
    deployError: "",
    id: null, // registry.identityOf(account)
    sent: null, // registry.transferCount(account): attested transfers this wallet has sent
    idLoading: false,
    idError: "",
    local: undefined, // encrypted backup on this device: undefined while loading, null when none
    localError: "",
    key: null, // unlocked { publicKey, secretKey, address }
    unlocking: false,
    unlockError: "",
    showPass: false,
    eth: null,
    tokens: null,
    tokenSource: "",
    portfolioLoading: false,
    portfolioError: "",
    activity: null,
    activityLoading: false,
    activityError: "",
    checks: new Map(), // activity key -> re-check result
    asset: "eth",
    formError: null, // { field, text }
    flow: null, // the transfer in progress or the last one
    copied: "",
  });
  let S = fresh(null);
  // ?asset=veriq preselects the project token (mainnet only) once the wallet's token list holds it.
  let preferAsset = null;
  let gen = 0;
  let ctl = new AbortController();
  const live = (g) => g === gen;
  const metaCache = new Map(); // token -> { symbol, name, decimals }
  const blockTimes = new Map();

  // The unlocked key is wiped after 15 minutes without use, as on the Identity, Vault and Verify pages.
  const SESSION_MS = 15 * 60e3;
  let sessionTimer = 0;
  let keyUsed = false; // a key was unlocked in this visit
  function touchKey() {
    keyUsed = true;
    clearTimeout(sessionTimer);
    sessionTimer = setTimeout(() => {
      if (!S.key) return;
      if (S.flow?.busy) return touchKey(); // never in the middle of a transfer
      wipeKey();
      S.unlockError = "The key was locked after 15 minutes without use. Unlock it again to continue.";
      render();
    }, SESSION_MS);
  }
  function wipeKey() {
    clearTimeout(sessionTimer);
    S.key?.secretKey?.fill(0);
    S.key = null;
  }
  function reset(account) {
    ctl.abort();
    ctl = new AbortController();
    gen++;
    wipeKey();
    S = fresh(account);
    render();
    if (account) loadPortfolio();
    // The contracts card shows whether the registry is deployed even before a wallet connects.
    loadChain();
  }

  /* ---------- Chain state: contracts, identity, local backup ---------- */
  async function loadChain() {
    const g = gen;
    const { signal } = ctl;
    if (!V) return;
    if (!REGISTRY) {
      S.deploy = "missing";
      render();
      return;
    }
    S.deploy = "checking";
    S.deployError = "";
    render();
    try {
      const st = await V.status(signal);
      if (!live(g)) return;
      S.deploy = st.registry ? "live" : "missing";
    } catch (err) {
      if (!live(g) || aborted(err)) return;
      S.deploy = "error";
      S.deployError = problem(err, `Could not read ${NET}.`);
    }
    render();
    if (S.deploy !== "live" || !S.account) return;
    loadIdentity();
    loadActivity();
  }

  async function loadIdentity() {
    const g = gen;
    const { signal } = ctl;
    const account = S.account;
    S.idLoading = true;
    S.idError = "";
    render();
    try {
      const [id, local] = await Promise.all([
        V.registry.identityOf(account, signal),
        readBackup(account).catch((err) => {
          if (live(g)) S.localError = problem(err, "Local storage is unavailable in this browser.");
          return null;
        }),
      ]);
      // The wallet nonce also counts proofs, bindings and revocations, so attested transfers have their own counter.
      const sent = id.nonce ? await V.registry.transferCount(account, signal) : 0;
      if (!live(g)) return;
      S.id = id;
      S.sent = sent;
      S.local = local;
      // A key unlocked earlier stays usable only while it is still the registered one.
      if (S.key && S.key.address !== id.address) wipeKey();
    } catch (err) {
      if (!live(g) || aborted(err)) return;
      S.idError = problem(err, "Could not read your identity from the registry.");
    } finally {
      if (live(g)) {
        S.idLoading = false;
        render();
      }
    }
  }

  /* ---------- Local encrypted identity (format in contracts/PROTOCOL.md) ---------- */
  const isHex = (v, bytes) => typeof v === "string" && v.length === 2 * bytes && /^[0-9a-f]+$/.test(v);
  function parseBackup(value, account) {
    let data = value;
    if (typeof value === "string") {
      if (value.length > 2e4) throw new Error("The saved identity is too large.");
      data = JSON.parse(value);
    }
    const id = data?.identity;
    const ok =
      data?.version === 1 &&
      id &&
      typeof id.address === "string" &&
      V.IDENTITY_RE.test(id.address) &&
      isHex(id.publicKey, V.PUBLIC_KEY_BYTES) &&
      id.wallet === account &&
      typeof id.createdAt === "string" &&
      isHex(data.salt, 16) &&
      isHex(data.iv, 12) &&
      isHex(data.ciphertext, 48);
    if (!ok) throw new Error("The identity saved in this browser is not in a supported format.");
    return { identity: { address: id.address, publicKey: id.publicKey, wallet: id.wallet, createdAt: id.createdAt }, salt: data.salt, iv: data.iv, ciphertext: data.ciphertext };
  }
  function readBackup(account) {
    if (!window.indexedDB) return Promise.reject(new Error("This browser has no local storage for keys."));
    return new Promise((resolve, reject) => {
      // No version: open whatever version the Identity page created. A new database gets the store.
      const req = indexedDB.open(BACKUP_DB);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(BACKUP_STORE)) req.result.createObjectStore(BACKUP_STORE);
      };
      req.onerror = () => reject(new Error("Local key storage is unavailable in this browser."));
      req.onblocked = () => reject(new Error("Local key storage is busy. Close other tabs of this site and try again."));
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(BACKUP_STORE)) {
          db.close();
          return resolve(null);
        }
        const get = db.transaction(BACKUP_STORE).objectStore(BACKUP_STORE).get(account);
        get.onsuccess = () => {
          db.close();
          try {
            resolve(get.result === undefined ? null : parseBackup(get.result, account));
          } catch (err) {
            reject(err instanceof SyntaxError ? new Error("The identity saved in this browser is damaged.") : err);
          }
        };
        get.onerror = () => {
          db.close();
          reject(new Error("The saved identity could not be read."));
        };
      };
    });
  }
  async function decryptSeed(backup, passphrase) {
    if (!crypto?.subtle) throw new Error("This browser cannot decrypt keys on this page. Open the site over HTTPS.");
    const enc = new TextEncoder();
    const raw = enc.encode(passphrase);
    let key;
    try {
      const base = await crypto.subtle.importKey("raw", raw, "PBKDF2", false, ["deriveKey"]);
      key = await crypto.subtle.deriveKey(
        { name: "PBKDF2", hash: "SHA-256", salt: V.fromHex(backup.salt), iterations: PBKDF2_ITERATIONS },
        base,
        { name: "AES-GCM", length: 256 },
        false,
        ["decrypt"],
      );
    } finally {
      raw.fill(0);
    }
    const id = backup.identity;
    const additionalData = enc.encode(JSON.stringify([BACKUP_AAD, id.wallet, id.address, id.publicKey, id.createdAt]));
    let seed;
    try {
      seed = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: V.fromHex(backup.iv), additionalData }, key, V.fromHex(backup.ciphertext)));
    } catch {
      throw new Error("Wrong passphrase, or the saved identity was changed.");
    }
    if (seed.length !== 32) throw new Error("The saved identity is damaged.");
    return seed;
  }
  async function unlock(passphrase) {
    const g = gen;
    const backup = S.local;
    if (!backup || S.unlocking) return;
    S.unlocking = true;
    S.unlockError = "";
    render();
    try {
      if (!passphrase) throw new Error("Enter your passphrase.");
      const seed = await decryptSeed(backup, passphrase);
      let pair;
      try {
        pair = V.pq.keygen(seed);
      } finally {
        seed.fill(0);
      }
      const match = V.toHex(pair.publicKey) === backup.identity.publicKey && V.identityAddress(pair.publicKey) === backup.identity.address;
      if (!match || !live(g) || S.id?.address !== backup.identity.address) {
        pair.secretKey.fill(0);
        if (!live(g)) return;
        throw new Error(match ? "This key is not the identity registered for this wallet." : "The decrypted key does not match the saved identity.");
      }
      S.key = { publicKey: pair.publicKey, secretKey: pair.secretKey, address: backup.identity.address };
      S.showPass = false;
      touchKey();
    } catch (err) {
      if (live(g)) S.unlockError = problem(err, "Unlock failed. Try again.");
    } finally {
      if (live(g)) {
        S.unlocking = false;
        render();
        const target = S.key ? session.querySelector("#pq-session-title") : session.querySelector('input[name="passphrase"]');
        target?.focus({ preventScroll: true });
      }
    }
  }

  /* ---------- Portfolio: ETH plus ERC-20 balances (Blockscout, falling back to the RPC) ---------- */
  async function blockscoutTokens(account, signal) {
    const url = `${String(EVM.explorer).replace(/\/$/, "")}/api/v2/addresses/${account}/token-balances`;
    const res = await fetch(url, { headers: { accept: "application/json" }, signal: withTimeout(signal, 8000), cache: "no-store" });
    if (!res.ok) throw new Error(`Blockscout answered ${res.status}.`);
    const list = await res.json();
    if (!Array.isArray(list)) throw new Error("Blockscout answered in an unexpected format.");
    const out = [];
    for (const row of list) {
      const t = row?.token;
      const address = validAddress(t?.address_hash ?? t?.address);
      if (!address || (t.type && t.type !== "ERC-20")) continue;
      let value;
      try {
        value = BigInt(row.value ?? 0);
      } catch {
        continue;
      }
      if (value <= 0n) continue;
      const d = t.decimals == null || t.decimals === "" ? null : Number(t.decimals);
      const decimals = Number.isInteger(d) && d >= 0 && d <= 36 ? d : null;
      const meta = { symbol: cleanText(t.symbol, 16) || null, name: cleanText(t.name, 40) || null, decimals };
      if (!metaCache.has(address)) metaCache.set(address, meta);
      const rate = t.exchange_rate == null || t.exchange_rate === "" ? NaN : Number(t.exchange_rate);
      const usdValue = decimals != null && Number.isFinite(rate) ? (Number(value) / 10 ** decimals) * rate : null;
      out.push({ address, ...meta, value, usd: usdValue });
    }
    return out.sort((a, b) => (b.usd ?? -1) - (a.usd ?? -1) || String(a.symbol).localeCompare(String(b.symbol)));
  }
  async function tokenMeta(address, signal) {
    if (metaCache.has(address)) return metaCache.get(address);
    const m = await V.erc20.meta(address, signal);
    const meta = { symbol: cleanText(m.symbol, 16) || null, name: cleanText(m.name, 40) || null, decimals: m.decimals };
    metaCache.set(address, meta);
    return meta;
  }
  // RPC fallback: the project token (SITE.ca) and the tokens seen in this wallet's attested activity.
  async function rpcTokens(account, signal) {
    if (!V) return [];
    const ca = validAddress(SITE.ca);
    const candidates = new Set(ca ? [ca] : []);
    (S.activity || []).forEach((a) => a.asset !== ZERO && candidates.add(a.asset));
    const rows = await Promise.all(
      [...candidates].map(async (address) => {
        try {
          const [meta, value] = await Promise.all([tokenMeta(address, signal), V.erc20.balanceOf(address, account, signal)]);
          return value > 0n || address === ca ? { address, ...meta, value, usd: null } : null;
        } catch (err) {
          if (aborted(err)) throw err;
          return null;
        }
      }),
    );
    return rows.filter(Boolean);
  }
  async function loadPortfolio() {
    const g = gen;
    const { signal } = ctl;
    const account = S.account;
    S.portfolioLoading = true;
    S.portfolioError = "";
    render();
    const [eth, tokens] = await Promise.allSettled([
      Site.rpc("eth_getBalance", [account, "latest"], signal).then((v) => BigInt(v)),
      blockscoutTokens(account, signal)
        .then((list) => ({ list, source: "blockscout" }))
        .catch((err) => {
          if (aborted(err) && signal.aborted) throw err;
          return rpcTokens(account, signal).then((list) => ({ list, source: "rpc" }));
        }),
    ]);
    if (!live(g)) return;
    if (eth.status === "fulfilled") S.eth = eth.value;
    else S.portfolioError = problem(eth.reason, `Could not read the ${CUR} balance.`);
    if (tokens.status === "fulfilled") {
      S.tokens = tokens.value.list;
      S.tokenSource = tokens.value.source;
    } else {
      S.tokens = S.tokens || [];
      S.tokenSource = "none";
      if (!S.portfolioError) S.portfolioError = problem(tokens.reason, "Could not read token balances.");
    }
    S.portfolioLoading = false;
    render();
  }

  /* ---------- Activity: TransferAttested events where this wallet sent or received ---------- */
  function decodeLog(l) {
    const topicAddr = (t) => "0x" + String(t).slice(26).toLowerCase();
    const [amount, nonce, digest, signature] = V.decode(["uint256", "uint256", "bytes32", "bytes"], l.data);
    return {
      key: `${l.transactionHash}:${Number.parseInt(l.logIndex, 16)}`,
      hash: l.transactionHash,
      block: Number.parseInt(l.blockNumber, 16),
      index: Number.parseInt(l.logIndex, 16),
      from: topicAddr(l.topics[1]),
      to: topicAddr(l.topics[2]),
      asset: topicAddr(l.topics[3]),
      amount,
      nonce,
      digest,
      signature,
    };
  }
  async function blockTime(n, signal) {
    if (blockTimes.has(n)) return blockTimes.get(n);
    const b = await Site.rpc("eth_getBlockByNumber", ["0x" + n.toString(16), false], signal);
    const t = b ? Number.parseInt(b.timestamp, 16) : null;
    if (t) blockTimes.set(n, t);
    return t;
  }
  async function loadActivity() {
    const g = gen;
    const { signal } = ctl;
    const account = S.account;
    S.activityLoading = true;
    S.activityError = "";
    render();
    try {
      const me = V.topicAddress(account);
      const [sent, received] = await Promise.all([
        V.logs(REGISTRY, V.EVENTS.TransferAttested, [me], { signal }),
        V.logs(REGISTRY, V.EVENTS.TransferAttested, [null, me], { signal }),
      ]);
      const seen = new Map();
      for (const l of [...sent, ...received]) {
        const item = decodeLog(l);
        seen.set(item.key, item);
      }
      const items = [...seen.values()].sort((a, b) => b.block - a.block || b.index - a.index);
      const shown = items.slice(0, ACTIVITY_SHOWN);
      await Promise.all([
        ...[...new Set(shown.map((i) => i.block))].map((n) => blockTime(n, signal).catch(() => null)),
        ...[...new Set(shown.map((i) => i.asset).filter((a) => a !== ZERO))].map((a) => tokenMeta(a, signal).catch(() => null)),
      ]);
      if (!live(g)) return;
      const before = new Set((S.activity || []).map((a) => a.asset));
      S.activity = items;
      // Without Blockscout, tokens met in the activity join the portfolio.
      if (S.tokenSource === "rpc" && items.some((i) => i.asset !== ZERO && !before.has(i.asset) && !S.tokens?.some((t) => t.address === i.asset))) refreshRpcTokens();
    } catch (err) {
      if (!live(g) || aborted(err)) return;
      S.activityError = problem(err, "Could not read the registry events.");
    } finally {
      if (live(g)) {
        S.activityLoading = false;
        render();
      }
    }
  }
  async function refreshRpcTokens() {
    const g = gen;
    try {
      const list = await rpcTokens(S.account, ctl.signal);
      if (!live(g)) return;
      S.tokens = list;
      render();
    } catch {}
  }
  // Anyone can re-check: the event carries the digest and the signature, the registry the public key.
  async function recheck(key) {
    const item = S.activity?.find((a) => a.key === key);
    if (!item || S.checks.get(key) === "checking") return;
    const g = gen;
    S.checks.set(key, "checking");
    render();
    let result;
    try {
      const publicKey = await V.registry.publicKeyOf(item.from, ctl.signal);
      if (!publicKey) result = "nokey";
      else {
        await nextFrame();
        result = V.pq.verify(item.signature, V.fromHex(item.digest), publicKey) ? "valid" : "invalid";
      }
    } catch (err) {
      result = aborted(err) ? null : "error";
    }
    if (!live(g)) return;
    if (result) S.checks.set(key, result);
    else S.checks.delete(key);
    render();
  }

  /* ---------- Attested transfer ---------- */
  const REVERTS = {
    "InvalidSignature()": "The registry rejected the ML-DSA-44 signature. Your nonce may have changed: try again.",
    "NotRegistered()": "This wallet has no registered identity.",
    "Expired()": "The signature expired before the transfer ran. Try again.",
    "BadWindow()": "The expiry is outside the window the registry allows. Check your device clock.",
    "TransferFailed()": "The asset transfer failed. Check the balance, the allowance and that the recipient accepts it.",
  };
  const REVERT_BY_SELECTOR = V ? Object.fromEntries(Object.entries(REVERTS).map(([sig, text]) => ["0x" + V.toHex(V.selector(sig)), text])) : {};
  // Runs the call on the public RPC first, so a transfer the registry would reject never reaches the wallet.
  async function simulate(tx, signal) {
    const call = { from: tx.from, to: tx.to, data: tx.data };
    if (tx.value) call.value = "0x" + tx.value.toString(16);
    let json;
    try {
      const res = await Site.rpcFetch("eth_call", [call, "latest"], withTimeout(signal, 20000));
      json = await res.json();
    } catch (err) {
      if (signal?.aborted) throw err;
      return null; // could not simulate; the wallet estimates the transaction itself
    }
    if (!json?.error) return null;
    const detail = JSON.stringify(json.error).toLowerCase();
    const selector = Object.keys(REVERT_BY_SELECTOR).find((s) => detail.includes(s));
    if (selector) return REVERT_BY_SELECTOR[selector];
    if (/insufficient funds|insufficient balance/.test(detail)) return `Not enough ${CUR} for this amount and the network fee.`;
    return `The registry would reject this transfer (${cleanText(json.error.message, 120) || "reverted"}).`;
  }

  const STEP_LABELS = {
    nonce: "Read the nonce",
    sign: "Sign with ML-DSA-44",
    approve: "Approve the registry",
    send: "Send through your wallet",
    confirm: "Confirm on-chain",
  };
  function selectedAsset() {
    if (S.asset === "eth") return { key: "eth", address: ZERO, symbol: CUR, decimals: 18, value: S.eth };
    const t = S.tokens?.find((x) => x.address === S.asset && x.decimals != null);
    return t ? { key: t.address, address: t.address, symbol: t.symbol || short(t.address), decimals: t.decimals, value: t.value } : null;
  }
  // Why sending is not possible right now, or "" when it is.
  function blocker() {
    if (!V) return "The signing library did not load. Reload the page.";
    if (!S.account) return "Connect a wallet to send.";
    if (S.deploy === "checking") return `Checking the ${SITE.short || "Veriq"} contracts on ${NET}…`;
    if (S.deploy === "error") return `${NET} is not reachable right now.`;
    if (S.deploy !== "live") return `Attested transfers turn on once the ${SITE.short || "Veriq"} contracts are deployed on ${NET}.`;
    if (S.idLoading && !S.id) return "Checking your identity…";
    if (S.idError) return "Your identity could not be read. Try again above.";
    if (!S.id?.registered) return "Register an ML-DSA-44 identity first.";
    if (!S.key) return "Unlock your identity above to sign.";
    if (!wallet.onChain) return `Switch your wallet to ${NET} to send.`;
    return "";
  }
  function setFormError(field, text) {
    S.formError = { field, text };
    render();
    form.querySelector(`[name="${field}"]`)?.focus();
  }
  function validate() {
    const data = new FormData(form);
    const asset = selectedAsset();
    if (!asset) return setFormError("asset", "Choose an asset.");
    const to = validAddress(data.get("to"));
    if (!to) return setFormError("to", `Enter the recipient's ${NET} address: 0x followed by 40 hexadecimal characters.`);
    if (to === ZERO) return setFormError("to", "The zero address cannot receive funds.");
    if (to === REGISTRY) return setFormError("to", "Send to a person or contract, not to the registry itself.");
    let amount;
    try {
      amount = V.parseUnits(String(data.get("amount") ?? "").replace(/,/g, ""), asset.decimals);
    } catch (err) {
      return setFormError("amount", err.message);
    }
    if (amount <= 0n) return setFormError("amount", "Enter an amount above zero.");
    if (asset.value != null) {
      if (asset.address === ZERO && amount >= asset.value)
        return setFormError("amount", `You have ${Site.formatEth(asset.value)} ${CUR}. Leave some for the network fee.`);
      if (asset.address !== ZERO && amount > asset.value) return setFormError("amount", `You have ${units(asset.value, asset.decimals)} ${asset.symbol}.`);
    }
    if (asset.address !== ZERO && S.eth === 0n) return setFormError("amount", `You need some ${CUR} on ${NET} for the network fee.`);
    S.formError = null;
    return { asset, to, amount };
  }

  async function send() {
    if (S.flow?.busy) return;
    const reason = blocker();
    if (reason && !(reason.startsWith("Switch") && S.key)) return render();
    const input = validate();
    if (!input) return;
    const g = gen;
    const { signal } = ctl;
    const account = S.account;
    const key = S.key;
    const { asset, to, amount } = input;
    const isToken = asset.address !== ZERO;
    const display = `${units(amount, asset.decimals)} ${asset.symbol}`;
    const flow = {
      busy: true,
      title: `${display} to ${short(to)}`,
      to,
      steps: (isToken ? ["nonce", "sign", "approve", "send", "confirm"] : ["nonce", "sign", "send", "confirm"]).map((k) => ({ key: k, state: "wait", text: "" })),
      error: "",
      done: false,
    };
    S.flow = flow;
    const step = (k, state, text) => {
      if (!live(g)) return;
      const s = flow.steps.find((x) => x.key === k);
      s.state = state;
      if (text !== undefined) s.text = text;
      render();
    };
    render();
    view("flow")?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    try {
      if (!wallet.onChain) {
        step("nonce", "active", `Switch your wallet to ${NET}.`);
        await wallet.ensureChain();
      }
      if (wallet.address !== account) throw new Error("The wallet account changed. Start again.");

      // 1. Nonce and identity, fresh from the registry.
      step("nonce", "active", "Reading your identity from the registry…");
      const [id, latest] = await Promise.all([V.registry.identityOf(account, signal), Site.rpc("eth_getBlockByNumber", ["latest", false], signal)]);
      if (!id.registered) throw new Error("This wallet has no registered identity.");
      if (id.address !== key.address) throw new Error("The unlocked key is not the identity registered for this wallet. Lock and unlock again.");
      const now = Math.max(Math.floor(Date.now() / 1000), Number.parseInt(latest?.timestamp ?? "0x0", 16));
      const expiresAt = now + EXPIRY;
      step("nonce", "done", `Nonce ${id.nonce.toString()} for <code title="${esc(id.address)}">${esc(shortId(id.address))}</code>`);

      // 2. Digest of this exact transfer, signed and verified on this device.
      step("sign", "active", `Signing a transfer of ${esc(display)} to <code>${esc(to)}</code> on this device…`);
      await nextFrame();
      const fields = { chainId: CHAIN_ID, registry: REGISTRY, wallet: account, identity: id.identity, asset: asset.address, to, amount, nonce: id.nonce, expiresAt };
      const digest = V.digests.transfer(fields);
      const signature = V.pq.sign(digest, key.secretKey);
      touchKey();
      if (!V.pq.verify(signature, digest, key.publicKey)) throw new Error("The signature did not verify on this device. Nothing was sent.");
      const until = new Date(expiresAt * 1000).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" });
      step(
        "sign",
        "done",
        `Digest <code class="pq-hash">0x${V.toHex(digest)}</code><br>Signature ${signature.length.toLocaleString("en-US")} B, verified on this device. Valid until ${esc(until)}.`,
      );
      if (!live(g)) return;

      // 3. A token needs an allowance for the registry, as its own transaction.
      if (isToken) {
        step("approve", "active", "Checking the allowance…");
        const allowance = await V.erc20.allowance(asset.address, account, REGISTRY, signal);
        if (allowance >= amount) step("approve", "skip", `The registry may already move ${esc(display)}.`);
        else {
          step("approve", "active", `Confirm the approval of ${esc(display)} in your wallet. This lets the registry move that amount for you.`);
          const approval = await wallet.sendTransaction({ from: account, to: asset.address, data: V.erc20.approveData(REGISTRY, amount) });
          step("approve", "active", `Approval sent ${txLink(approval)}. Waiting for the block…`);
          await V.waitForReceipt(approval, { signal });
          step("approve", "done", `Approved ${esc(display)} ${txLink(approval)}`);
        }
      }

      // 4. The transfer itself, checked against the registry before the wallet sees it.
      const data = isToken ? V.registry.transferTokenData(asset.address, to, amount, expiresAt, signature) : V.registry.transferData(to, expiresAt, signature);
      const tx = isToken ? { to: REGISTRY, data } : { to: REGISTRY, data, value: amount };
      step("send", "active", "Checking the transfer with the registry…");
      const why = await simulate({ from: account, ...tx }, signal);
      if (why) throw new Error(why);
      step(
        "send",
        "active",
        `Confirm the transfer of ${esc(display)} to <code>${esc(to)}</code> in your wallet. Your wallet names the ${esc(SITE.short || "")} registry as the recipient: the registry checks the signature, then forwards the funds to this address.`,
      );
      const hash = await wallet.sendTransaction({ from: account, ...tx });
      step("send", "done", `Sent ${txLink(hash)}`);

      // 5. Receipt and the TransferAttested event.
      step("confirm", "active", "Waiting for the block…");
      const receipt = await V.waitForReceipt(hash, { signal });
      const topic0 = V.topic(V.EVENTS.TransferAttested);
      const event = receipt.logs?.find((l) => String(l.address).toLowerCase() === REGISTRY && l.topics?.[0] === topic0);
      if (!event) throw new Error("The transaction ran but logged no TransferAttested event.");
      step("confirm", "done", `Block ${Number.parseInt(receipt.blockNumber, 16).toLocaleString("en-US")}, TransferAttested logged ${txLink(hash)}`);
      flow.done = true;
      form.reset();
      S.asset = select.value = "eth";
    } catch (err) {
      if (!live(g)) return;
      const text = problem(err, "The transfer did not go through.");
      const current = flow.steps.find((s) => s.state === "active") || flow.steps.find((s) => s.state === "wait");
      if (current) {
        current.state = "fail";
        if (!current.text.includes("<a ")) current.text = ""; // drop instructions such as "Confirm in your wallet"
      }
      flow.steps.forEach((s) => s.state === "wait" && (s.state = "off"));
      flow.error = text || "Stopped.";
    } finally {
      if (live(g)) {
        flow.busy = false;
        render();
        if (flow.done) {
          loadPortfolio();
          loadIdentity();
          loadActivity();
        }
      }
    }
  }

  /* ---------- Rendering ---------- */
  const LOCK_ICON = `<svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" aria-hidden="true"><rect x="4" y="9" width="12" height="8" rx="1"></rect><path d="M7 9V6a3 3 0 0 1 6 0v3"></path></svg>`;
  const OPEN_ICON = `<svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" aria-hidden="true"><rect x="4" y="9" width="12" height="8" rx="1"></rect><path d="M7 9V6a3 3 0 0 1 5.8-1"></path></svg>`;
  const button = (label, attrs, ghost = true) => `<button type="button" class="pq-button${ghost ? " ghost" : " pq-primary"}" ${attrs}>${label}</button>`;
  const brand = SITE.short || "Veriq";

  function sessionState() {
    if (!V) return "nolib";
    if (!S.account) return "disconnected";
    if (S.deploy === "checking") return "checking";
    if (S.deploy === "error") return "rpc-error";
    if (S.deploy === "missing") return "missing";
    if (S.idError) return "id-error";
    if (!S.id || S.local === undefined) return "checking";
    if (!S.id.registered) return "noid";
    if (S.key) return "unlocked";
    if (!S.local) return "nolocal";
    if (S.local.identity.address !== S.id.address) return "mismatch";
    return "locked";
  }

  function sessionHtml(state) {
    let title, tag, text, action = "", below = "", icon = LOCK_ICON;
    switch (state) {
      case "nolib":
        [title, tag, text] = ["Signing library missing", "Error", "The page could not load its ML-DSA-44 library. Reload the page."];
        action = button("Reload", 'data-action="reload"', false);
        break;
      case "disconnected":
        [title, tag, text] = ["Connect a wallet", "Not connected", `Connect a wallet to see your balances and send attested transfers on ${esc(NET)}.`];
        action = `<button class="pq-button pq-primary" type="button" data-wallet-connect="">Connect Wallet <span aria-hidden="true">↗</span></button>`;
        break;
      case "checking":
        [title, tag, text] = [`Checking ${esc(NET)}`, "Loading", `Looking for the ${esc(brand)} contracts and your identity.`];
        break;
      case "rpc-error":
        [title, tag, text] = [`${esc(NET)} is not reachable`, "Error", esc(S.deployError)];
        action = button("Try again", 'data-action="retry"');
        break;
      case "missing":
        [title, tag, text] = [
          "Contracts not deployed yet",
          "Not live",
          `The ${esc(brand)} registry is not on ${esc(NET)} yet. Balances work now. Attested transfers and activity turn on once it is deployed.`,
        ];
        if (REGISTRY) action = button("Check again", 'data-action="retry"');
        break;
      case "id-error":
        [title, tag, text] = ["Could not read your identity", "Error", esc(S.idError)];
        action = button("Try again", 'data-action="retry-id"');
        break;
      case "noid":
        [title, tag, text] = [
          "No post-quantum identity",
          "Not registered",
          `This wallet has no ML-DSA-44 key in the ${esc(brand)} registry. Create and register one on the Identity page, then come back to send.`,
        ];
        action = `<div class="pq-buttons"><a class="pq-button pq-primary" href="/identity/">Create identity <span aria-hidden="true">↗</span></a>${button("Check again", 'data-action="retry-id"')}</div>`;
        break;
      case "nolocal":
        [title, tag, text] = [
          "Key not on this device",
          "Registered",
          `Your identity is registered, but its encrypted key is not saved in this browser. Restore your backup on the Identity page.${S.localError ? ` (${esc(S.localError)})` : ""}`,
        ];
        action = `<div class="pq-buttons"><a class="pq-button pq-primary" href="/identity/">Restore on Identity <span aria-hidden="true">↗</span></a>${button("Check again", 'data-action="retry-id"')}</div>`;
        break;
      case "mismatch":
        [title, tag, text] = ["Saved key does not match", "Registered", "The key saved in this browser is not the one registered for this wallet. Restore the matching backup on the Identity page."];
        action = `<a class="pq-button pq-primary" href="/identity/">Open Identity <span aria-hidden="true">↗</span></a>`;
        break;
      case "locked": {
        [title, tag, text] = ["Unlock your identity", "Locked", "Enter your passphrase. The key is decrypted on this device and never leaves it."];
        const invalid = !!S.unlockError;
        action =
          `<form class="pq-form pq-unlock-form" data-form="unlock"><label for="pq-unlock-passphrase">Identity passphrase</label><div class="pq-password">` +
          `<input id="pq-unlock-passphrase" name="passphrase" type="${S.showPass ? "text" : "password"}" autocomplete="current-password" required="" maxlength="1024" aria-invalid="${invalid}"${invalid ? ' aria-describedby="pq-unlock-error"' : ""}${S.unlocking ? ' readonly=""' : ""}>` +
          `<button class="pq-button ghost" type="button" aria-controls="pq-unlock-passphrase" aria-pressed="${S.showPass}" data-action="toggle-pass">${S.showPass ? "Hide" : "Show"}</button></div>` +
          `<button class="pq-button pq-primary" type="submit"${S.unlocking ? ' disabled=""' : ""}>${S.unlocking ? "Unlocking…" : "Unlock"}</button></form>`;
        if (S.unlockError) below = `<p class="pq-session-help pq-amber" id="pq-unlock-error" role="alert">${esc(S.unlockError)}</p>`;
        break;
      }
      case "unlocked":
        icon = OPEN_ICON;
        [title, tag, text] = [
          "Identity unlocked",
          "Unlocked",
          `Transfers from this page are signed with <code title="${esc(S.key.address)}">${esc(shortId(S.key.address))}</code>. The key stays in memory until you lock it, leave the page, or 15 minutes pass without use.`,
        ];
        action = button("Lock", `data-action="lock"${S.flow?.busy ? ' disabled=""' : ""}`);
        break;
    }
    return (
      `<div class="pq-session-row"><div class="pq-session-info">${icon}<div>` +
      `<div class="pq-session-heading"><h2 id="pq-session-title" tabindex="-1">${title}</h2><span class="pq-tag" data-tone="${state}">${tag}</span></div>` +
      `<p class="pq-muted">${text}</p></div></div>${action}</div>${below}`
    );
  }

  function portfolioHtml() {
    const head = `<div class="pq-panel-head"><h2 id="pq-portfolio">Portfolio</h2><span>${esc(NET)}</span></div>`;
    if (!S.account) return head + `<p class="pq-empty pq-muted">Connect a wallet to see its balances.</p>`;
    const eth = S.eth == null ? (S.portfolioLoading ? "…" : "Unavailable") : Site.formatEth(S.eth);
    const sent = S.id ? S.sent : null;
    const received = S.activity ? S.activity.filter((a) => a.to === S.account).length : null;
    const dash = (v, loading) => (v == null ? (loading ? "…" : "–") : v.toLocaleString("en-US"));
    const tokens = S.tokens || [];
    let list;
    if (S.tokens == null) list = `<p class="pq-muted">${S.portfolioLoading ? "Loading token balances…" : "Token balances are unavailable."}</p>`;
    else if (!tokens.length) list = `<p class="pq-muted">No ERC-20 tokens found for this address.</p>`;
    else
      list =
        `<ul class="pq-holdings">` +
        tokens
          .map(
            (t) =>
              `<li data-key="${t.address}"><span><strong>${esc(t.symbol || "Unnamed token")}</strong><small>${esc(t.name || "")}${t.name ? " · " : ""}${ext(explorerUrl("token", t.address), esc(short(t.address)))}</small></span>` +
              `<span class="pq-holding-value">${esc(units(t.value, t.decimals))}<small>${t.usd != null ? `≈ ${esc(usd(t.usd))}` : "No market price"}</small></span></li>`,
          )
          .join("") +
        `</ul>`;
    // Anyone can send any token to any address: unknown tokens are often spam that copies a real name or links to a scam site.
    const spam = tokens.some((t) => t.usd == null)
      ? " Anyone can send tokens to any address. A token without a market price may be spam that copies a real name: do not visit links in its name or try to sell it."
      : "";
    const source =
      S.tokenSource === "blockscout"
        ? `Token balances from Blockscout. USD values only where Blockscout has a price.${spam}`
        : S.tokenSource === "rpc"
          ? `Blockscout is not reachable, so tokens are read from the RPC: the project token and tokens in your attested activity.${spam}`
          : "";
    return (
      head +
      `<div class="pq-content"><div class="pq-portfolio-number"><strong>${esc(eth)}</strong>${S.eth == null ? "" : ` ${esc(CUR)}`}</div>` +
      `<p class="pq-muted pq-portfolio-line"><code title="${esc(S.account)}">${esc(short(S.account))}</code> · ${ext(explorerUrl("address", S.account), "View on explorer ↗")} · <button type="button" class="pq-link" data-action="refresh-portfolio"${S.portfolioLoading ? ' disabled=""' : ""}>${S.portfolioLoading ? "Refreshing…" : "Refresh"}</button></p>` +
      (S.portfolioError ? `<p class="pq-amber" role="alert">${esc(S.portfolioError)}</p>` : "") +
      `</div>` +
      `<dl class="pq-stats"><div><dt>Token assets</dt><dd>${dash(S.tokens ? tokens.length : null, S.portfolioLoading)}</dd></div>` +
      `<div><dt>Attested sent</dt><dd>${S.deploy === "missing" ? "–" : dash(sent, S.idLoading || S.deploy === "checking")}</dd></div>` +
      `<div><dt>Attested received</dt><dd>${S.deploy === "missing" ? "–" : dash(received, S.activityLoading || S.deploy === "checking")}</dd></div></dl>` +
      `<div class="pq-content pq-tokens"><h3>Tokens</h3>${list}${source ? `<p class="pq-muted pq-small">${source}</p>` : ""}</div>`
    );
  }

  function activityHtml() {
    const busy = S.activityLoading;
    const refresh = S.deploy === "live" && S.account ? `<button type="button" class="pq-link" data-action="refresh-activity"${busy ? ' disabled=""' : ""}>${busy ? "Loading…" : "Refresh"}</button>` : "";
    const head = `<div class="pq-panel-head"><h2 id="pq-activity-title">Attested activity</h2>${refresh}</div>`;
    let body;
    if (!S.account) body = `<p class="pq-empty pq-muted">Connect a wallet to see its attested transfers.</p>`;
    else if (S.deploy === "missing") body = `<p class="pq-empty pq-muted">Attested transfers appear here once the ${esc(brand)} registry is deployed.</p>`;
    else if (S.deploy !== "live") body = `<p class="pq-empty pq-muted">${S.deploy === "error" ? `${esc(NET)} is not reachable.` : "Checking the registry…"}</p>`;
    else if (S.activityError && !S.activity) body = `<p class="pq-empty pq-amber" role="alert">${esc(S.activityError)}</p>`;
    else if (!S.activity) body = `<p class="pq-empty pq-muted">Reading TransferAttested events…</p>`;
    else if (!S.activity.length) body = `<p class="pq-empty pq-muted">No attested transfers yet. Transfers you send or receive through the registry appear here.</p>`;
    else {
      const rows = S.activity.slice(0, ACTIVITY_SHOWN).map((a) => {
        const out = a.from === S.account;
        const self = out && a.to === S.account;
        const meta = a.asset === ZERO ? { symbol: CUR, decimals: 18 } : metaCache.get(a.asset) || { symbol: null, decimals: null };
        const symbol = meta.symbol || short(a.asset);
        const ts = blockTimes.get(a.block);
        const when = ts ? `<time datetime="${new Date(ts * 1000).toISOString()}" title="${esc(dateText(ts))}">${esc(ago(ts))}</time>` : `<span>Block ${a.block.toLocaleString("en-US")}</span>`;
        const check = S.checks.get(a.key);
        const checkText = {
          checking: `<p class="pq-check pq-muted" role="status">Checking the signature…</p>`,
          valid: `<p class="pq-check pq-green" role="status">Valid: the ${a.signature.length.toLocaleString("en-US")} B ML-DSA-44 signature matches the sender's registered key and the logged digest.</p>`,
          invalid: `<p class="pq-check pq-amber" role="status">Does not verify against the sender's current key. The sender may have registered a new identity since.</p>`,
          nokey: `<p class="pq-check pq-amber" role="status">The sender has no registered key now, so the signature cannot be checked against it.</p>`,
          error: `<p class="pq-check pq-amber" role="status">Could not read the sender's key. Try again.</p>`,
        }[check] || "";
        return (
          `<li data-key="${esc(a.key)}"><span class="pq-direction" data-dir="${self ? "self" : out ? "out" : "in"}">${self ? "Self" : out ? "Sent" : "Received"}</span>` +
          `<div class="pq-activity-main"><strong>${esc(units(a.amount, meta.decimals))} ${esc(symbol)}</strong><small>${out ? "to" : "from"} ${addrLink(out ? a.to : a.from)} · nonce ${a.nonce.toString()}</small></div>` +
          `<div class="pq-activity-meta">${when}${ext(explorerUrl("tx", a.hash), "Tx ↗")}<button type="button" class="pq-link" data-action="recheck" data-item="${esc(a.key)}"${check === "checking" ? ' disabled=""' : ""}>Re-check</button></div>${checkText}</li>`
        );
      });
      const more = S.activity.length > ACTIVITY_SHOWN ? ` Showing the latest ${ACTIVITY_SHOWN} of ${S.activity.length}.` : "";
      body =
        `<ul class="pq-activity-list">${rows.join("")}</ul>` +
        (S.activityError ? `<p class="pq-empty pq-amber" role="alert">${esc(S.activityError)}</p>` : "") +
        `<p class="pq-activity-foot pq-muted">Recent TransferAttested events of the registry.${more} Re-check verifies a signature in this browser.</p>`;
    }
    return head + body;
  }

  function identityHtml() {
    const head = (tag) => `<div class="pq-panel-head"><h2 id="pq-identity-title">Identity</h2>${tag ? `<span>${tag}</span>` : ""}</div>`;
    const wrap = (inner) => `<div class="pq-content">${inner}</div>`;
    if (!V) return head("") + wrap(`<p class="pq-muted">Unavailable: the signing library did not load.</p>`);
    if (!S.account) return head("") + wrap(`<p class="pq-muted">Connect a wallet to check its ML-DSA-44 identity.</p>`);
    if (S.deploy === "missing") return head("Not live") + wrap(`<p class="pq-muted">Identities are read from the ${esc(brand)} registry once it is deployed.</p>`);
    if (S.deploy !== "live" || (!S.id && !S.idError)) return head("") + wrap(`<p class="pq-muted">${S.deploy === "error" ? `${esc(NET)} is not reachable.` : "Checking…"}</p>`);
    if (!S.id) return head("Error") + wrap(`<p class="pq-amber">${esc(S.idError)}</p>`);
    const id = S.id;
    if (!id.registered)
      return (
        head("Not registered") +
        wrap(`<p class="pq-muted">No ML-DSA-44 key is registered for this wallet.</p><a class="pq-link" href="/identity/">Create an identity ↗</a>`)
      );
    const device = S.key
      ? `<span class="pq-green">Unlocked</span>`
      : S.local
        ? S.local.identity.address === id.address
          ? "Saved, locked"
          : `<span class="pq-amber">Different key saved</span>`
        : `<span class="pq-amber">Not saved here</span>`;
    return (
      head("Registered") +
      wrap(
        `<dl class="pq-meta">` +
          `<div><dt>Identity</dt><dd><code title="${esc(id.address)}">${esc(shortId(id.address))}</code></dd></div>` +
          `<div><dt>Registered</dt><dd>${id.registeredAt ? esc(dateText(id.registeredAt)) : "–"}</dd></div>` +
          `<div><dt>Nonce</dt><dd>${id.nonce.toString()}</dd></div>` +
          `<div><dt>Proofs published</dt><dd>${id.proofCount.toLocaleString("en-US")}</dd></div>` +
          `<div><dt>Key on this device</dt><dd>${device}</dd></div>` +
          `</dl><a class="pq-link" href="/identity/">Manage on Identity ↗</a>`,
      )
    );
  }

  function receiveHtml() {
    const head = `<div class="pq-panel-head"><h2 id="pq-receive-title">Receive</h2>${S.account ? `<span>${esc(NET)}</span>` : ""}</div>`;
    if (!S.account) return head + `<div class="pq-content"><p class="pq-muted">Connect a wallet to show its address.</p></div>`;
    return (
      head +
      `<div class="pq-content"><code class="pq-address">${esc(S.account)}</code>` +
      `<div class="pq-buttons">${button(S.copied === "ok" ? "Address copied" : S.copied === "fail" ? "Copy failed, retry" : "Copy address", 'data-action="copy"', false)}${ext(explorerUrl("address", S.account), 'Explorer <span aria-hidden="true">↗</span>', "pq-button ghost")}</div>` +
      `<p class="pq-muted pq-small">Send only ${esc(CUR)} and tokens on ${esc(NET)} (chain ID ${CHAIN_ID}) to this address.</p></div>`
    );
  }

  function contractsHtml() {
    const row = (dt, dd) => `<div><dt>${dt}</dt><dd>${dd}</dd></div>`;
    const where = (c) => {
      if (!c?.address) return "Not deployed";
      if (S.deploy === "live" || (S.deploy !== "missing" && S.deploy !== "checking")) return addrLink(c.address.toLowerCase());
      return S.deploy === "checking" ? "Checking…" : `<span title="${esc(c.address)}">Not deployed</span>`;
    };
    return (
      row("Network", `${esc(NET)} <span class="pq-nowrap">· ${CHAIN_ID}</span>`) +
      row("Registry", where(CONTRACTS.registry)) +
      row("Verifier", where(CONTRACTS.verifier)) +
      row("Signature", "ML-DSA-44 · FIPS 204")
    );
  }

  function flowHtml(flow) {
    const STATE = { wait: "Waiting", active: "In progress", done: "Done", skip: "Not needed", fail: "Failed", off: "Not run" };
    const current = flow.steps.find((s) => s.state === "active");
    const status = flow.done ? "Transfer confirmed." : flow.error ? "Transfer stopped." : current ? `${STEP_LABELS[current.key]}…` : "";
    return (
      `<div class="pq-flow-head"><h3>${flow.done ? "Sent" : flow.error ? "Not sent" : "Sending"} ${esc(flow.title)}</h3>` +
      (flow.busy ? "" : `<button type="button" class="pq-link" data-action="clear-flow">${flow.done ? "New transfer" : "Dismiss"}</button>`) +
      `</div><p class="pq-visually-hidden" role="status">${esc(status)}</p>` +
      `<ol class="pq-progress">` +
      flow.steps
        .map(
          (s, i) =>
            `<li data-key="${s.key}" data-state="${s.state}"${s.state === "active" ? ' aria-current="step"' : ""}><span class="pq-step-mark" aria-hidden="true">${s.state === "done" ? "✓" : s.state === "fail" ? "!" : s.state === "skip" || s.state === "off" ? "–" : i + 1}</span>` +
            `<div><strong>${STEP_LABELS[s.key]}</strong>${s.text ? `<p>${s.text}</p>` : ""}</div><span class="pq-step-state">${STATE[s.state]}</span></li>`,
        )
        .join("") +
      `</ol>` +
      (flow.error ? `<p class="pq-flow-result pq-amber" role="alert">${esc(flow.error)}</p>` : "") +
      (flow.done ? `<p class="pq-flow-result pq-green">The registry checked your ML-DSA-44 signature and moved the funds.</p>` : "")
    );
  }

  function renderSend() {
    // Asset options: ETH plus tokens with known decimals.
    const tokens = (S.tokens || []).filter((t) => t.decimals != null);
    if (preferAsset && S.asset === "eth" && tokens.some((t) => t.address === preferAsset)) {
      S.asset = preferAsset;
      preferAsset = null;
    }
    if (S.asset !== "eth" && !tokens.some((t) => t.address === S.asset)) S.asset = "eth";
    const option = (value, label) => `<option data-key="${value}" value="${value}"${S.asset === value ? ' selected=""' : ""}>${esc(label)}</option>`;
    morph(
      select,
      option("eth", S.eth != null ? `${CUR} · ${Site.formatEth(S.eth)}` : CUR) +
        tokens.map((t) => option(t.address, `${t.symbol || short(t.address)} · ${units(t.value, t.decimals)}`)).join(""),
    );
    if (select.value !== S.asset) select.value = S.asset;

    const busy = !!S.flow?.busy;
    const reason = blocker();
    fieldset.disabled = busy;
    const canSend = !reason || (reason.startsWith("Switch") && !!S.key);
    submit.disabled = !canSend || busy;
    submit.textContent = busy ? "Sending…" : reason.startsWith("Switch") && S.key ? `Switch to ${NET} and send` : "Sign and send";
    form.querySelectorAll("input, select").forEach((el) => {
      const bad = S.formError?.field === el.name;
      el.setAttribute("aria-invalid", String(bad));
      if (bad) el.setAttribute("aria-describedby", "pq-send-hint");
      else el.removeAttribute("aria-describedby");
    });
    const hint = view("send-hint");
    hint.id = "pq-send-hint";
    const asset = selectedAsset();
    let hintHtml;
    if (S.formError) hintHtml = `<span class="pq-amber" role="alert">${esc(S.formError.text)}</span>`;
    else if (reason && !canSend) hintHtml = `<span>${esc(reason)}</span>`;
    else if (asset && asset.address !== ZERO) hintHtml = `<span>A token takes two confirmations in your wallet: approve, then send.</span>`;
    else hintHtml = `<span>Your wallet asks you to confirm once.</span>`;
    morph(hint, hintHtml);
    hint.dataset.tone = S.formError ? "error" : reason && !canSend ? "blocked" : "ready";

    const tag = view("send-tag");
    tag.textContent = busy ? "Sending" : reason.startsWith("Switch") && canSend ? "Other network" : canSend ? "Ready" : S.account ? (S.deploy === "missing" ? "Not live" : "Not ready") : "";

    const flowBox = view("flow");
    if (S.flow) {
      flowBox.hidden = false;
      morph(flowBox, flowHtml(S.flow));
    } else {
      flowBox.hidden = true;
      flowBox.textContent = "";
    }
  }

  function renderNetwork() {
    const box = view("network");
    const off = !!S.account && !!wallet.provider && !wallet.onChain;
    box.hidden = !off;
    if (off)
      morph(
        box,
        `<span>Your wallet is on another network${wallet.chainId ? ` (chain ID ${wallet.chainId})` : ""}. Balances here are read from ${esc(NET)}. Switch to send.</span>` +
          `<button type="button" class="pq-link" data-action="switch">Switch to ${esc(NET)}</button>`,
      );
  }

  function render() {
    const state = sessionState();
    session.dataset.state = state;
    morph(sessionContent, sessionHtml(state));
    renderNetwork();
    morph(view("portfolio"), portfolioHtml());
    renderSend();
    morph(view("activity"), activityHtml());
    morph(view("identity"), identityHtml());
    morph(view("receive"), receiveHtml());
    morph(view("contracts"), contractsHtml());
  }

  /* ---------- Events ---------- */
  let copyTimer = 0;
  main.addEventListener("click", (e) => {
    const el = e.target.closest("[data-action]");
    if (!el || el.disabled) return;
    const action = el.dataset.action;
    if (action === "reload") location.reload();
    else if (action === "retry") {
      loadChain();
      if (S.eth == null) loadPortfolio();
    } else if (action === "retry-id") loadIdentity();
    else if (action === "toggle-pass") {
      S.showPass = !S.showPass;
      render();
      session.querySelector('input[name="passphrase"]')?.focus();
    } else if (action === "lock") {
      wipeKey();
      render();
      session.querySelector('input[name="passphrase"]')?.focus({ preventScroll: true });
    } else if (action === "refresh-portfolio") loadPortfolio();
    else if (action === "refresh-activity") {
      loadActivity();
      loadIdentity();
    } else if (action === "recheck") recheck(el.dataset.item);
    else if (action === "clear-flow") {
      S.flow = null;
      render();
      form.querySelector('[name="amount"]')?.focus({ preventScroll: true });
    } else if (action === "switch") {
      wallet.ensureChain().catch((err) => {
        S.formError = null;
        const box = view("network");
        box.querySelector(".pq-network-error")?.remove();
        box.insertAdjacentHTML("beforeend", `<span class="pq-network-error pq-amber">${esc(problem(err, "The wallet did not switch."))}</span>`);
      });
    } else if (action === "copy") {
      const account = S.account;
      navigator.clipboard
        .writeText(account)
        .then(() => "ok", () => "fail")
        .then((result) => {
          if (S.account !== account) return;
          S.copied = result;
          render();
          clearTimeout(copyTimer);
          copyTimer = setTimeout(() => {
            S.copied = "";
            render();
          }, 1800);
        });
    }
  });
  main.addEventListener("submit", (e) => {
    e.preventDefault();
    const f = e.target;
    if (f.dataset.form === "unlock") {
      const input = f.querySelector('input[name="passphrase"]');
      const passphrase = input?.value ?? "";
      if (input) input.value = "";
      unlock(passphrase);
    } else if (f === form) send();
  });
  select.addEventListener("change", () => {
    preferAsset = null;
    S.asset = select.value;
    if (S.formError?.field !== "to") S.formError = null;
    render();
  });
  form.addEventListener("input", (e) => {
    if (S.formError && S.formError.field === e.target.name) {
      S.formError = null;
      render();
    }
  });
  window.addEventListener("pagehide", wipeKey);
  // The key is wiped when the page is left. A page brought back from the back/forward cache would still show it unlocked.
  window.addEventListener("pageshow", (e) => {
    if (e.persisted && keyUsed) location.reload();
  });

  // Prefill from the address: /wallet?to=0x…&amount=0.1. Anyone can make such a link, so the form says where
  // the values came from until the recipient is changed by hand.
  try {
    const q = new URLSearchParams(Site.search ? Site.search() : location.search);
    if (q.get("asset") === "veriq" && !EVM.testnet) {
      preferAsset = validAddress(SITE.ca);
      render();
    }
    const to = validAddress(q.get("to"));
    if (to) form.elements.to.value = to;
    const amount = q.get("amount");
    const filledAmount = !!amount && /^\d+(\.\d+)?$/.test(amount);
    if (filledAmount) form.elements.amount.value = amount;
    if (to || filledAmount) {
      const notice = document.createElement("p");
      notice.className = "pq-hint pq-prefill";
      notice.dataset.tone = "blocked";
      notice.setAttribute("role", "note");
      notice.innerHTML =
        `<span><strong>Filled in from the link you opened.</strong> ${to ? "Check the full recipient address" : "Check the amount"} before you sign: anyone can make a link like this.</span>` +
        (to ? `<code class="pq-prefill-address">${esc(to)}</code>` : "");
      form.elements.to.closest("label").after(notice);
      form.elements.to.addEventListener("input", () => notice.remove(), { once: true });
      form.addEventListener("reset", () => notice.remove(), { once: true });
    }
  } catch {}

  /* ---------- Wallet connection ---------- */
  wallet.on(() => {
    const account = wallet.address || null;
    if (account !== S.account) reset(account);
    else render(); // network changes only change what can be sent
  });
  reset(wallet.address || null);
})();
