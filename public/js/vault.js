/* Vault page: contract status, the identity session, deposits, ML-DSA-44 signed withdrawals
   (submitted by any wallet), token bonds, vault activity and the interactive structure map.
   Chain reads go through Site.rpc; transactions go through the connected wallet (Site.wallet);
   digests and calldata come from window.Veriq (src/lib/core.js). The key itself never enters this page:
   the saved backup is unlocked, and every withdrawal and release signed, in the Veriq signer (V.signer),
   a sandboxed frame with no network access that this page cannot read. The page checks each signature it
   gets back against the public key before it sends anything. */
(() => {
  "use strict";
  const Site = window.Site;
  const V = window.Veriq;
  const main = document.querySelector("main.vault-page");
  if (!main || !Site) return;
  const { esc, morph, wallet, validAddress, explorerUrl } = Site;
  const EVM = Site.EVM;
  const SITE = window.SITE || {};
  const CURRENCY = EVM.currency || "ETH";

  const WINDOW_S = 15 * 60; // signed withdrawals expire 15 minutes after signing
  const ETH = "0x0000000000000000000000000000000000000000";
  const ETH_META = { address: ETH, symbol: CURRENCY, decimals: 18, raw: false };
  const DB_NAME = "veriq-identity-v1";
  const STORE = "encrypted-identities";
  const ACTIVITY_LIMIT = 25;
  const CONTRACTS = V?.deployments?.contracts || {};
  const VAULT = CONTRACTS.vault?.address || null;
  const VERIFIER = CONTRACTS.verifier?.address || null;
  // The project token exists on mainnet only. The token bond (VeriqBond) is fixed to it, so it is mainnet only too.
  const TICKER = `$${SITE.token?.ticker || "VERIQ"}`;
  const MAINNET_NAME = Site.NETWORKS?.mainnet?.name || "Robinhood Chain";
  const VERIQ = !EVM.testnet ? validAddress(SITE.ca) : null;
  const BOND = CONTRACTS.bond?.address || null;
  const BOND_READY = !!(VERIQ && BOND && validAddress(CONTRACTS.bond?.token) === VERIQ);
  const BOND_DAYS = [30, 90, 180, 365, 730];
  const BOND_ROWS = 50;
  const DAY = 86400;
  // Gas measured on scripts/dev-chain.mjs (execution only: on Robinhood Chain the live estimate also
  // covers the data fee). withdraw: gasUsed of withdraw() with the real MLDSA44Verifier; 0 shows
  // "Estimated when you sign" until it is set. Deposits: later / first deposit into a vault.
  const MEASURED = { withdraw: 4334093, depositEth: [34375, 68575], depositToken: 105284, bond: 235647, release: 4344896 };

  /* ---------- Small helpers ---------- */
  const nowSec = () => Math.floor(Date.now() / 1000);
  const short = (v, head = 6) => (v && v.length > head + 6 ? `${v.slice(0, head + 2)}…${v.slice(-4)}` : v || "");
  const num = (v) => BigInt(v).toLocaleString("en-US");
  const ext = (url, text, title = "") => `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer"${title ? ` title="${esc(title)}"` : ""}>${text}</a>`;
  const addrLink = (a, full = true) => ext(explorerUrl("address", a), esc(full ? a : short(a)), a);
  const txLink = (h, text) => ext(explorerUrl("tx", h), esc(text || `${short(h, 8)} ↗`), h);
  const plainUnits = (v, d) => {
    const base = 10n ** BigInt(d);
    const frac = (v % base).toString().padStart(d, "0").replace(/0+$/, "");
    return (v / base).toString() + (frac ? "." + frac : "");
  };
  const fmtUnits = (v, d) => V.formatUnits(v, d, Math.min(d, 6));
  const fmtAsset = (v, meta) => `${fmtUnits(v, meta.decimals)} ${meta.symbol}`;
  const fmtEth = (v) => `${fmtUnits(v, 18)} ${CURRENCY}`;
  const fmtTime = (sec) => window.Site.when(sec * 1000, "datetime");
  const fmtClock = (sec) => window.Site.when(sec * 1000, "time");
  const facts = (rows, cls = "") => `<dl class="vault-facts${cls ? " " + cls : ""}">${rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${v}</dd></div>`).join("")}</dl>`;
  const hidden = (yes) => (yes ? " hidden" : "");
  const disabled = (yes) => (yes ? " disabled" : "");
  const isHex = (v, bytes) => typeof v === "string" && v.length === 2 * bytes && /^[0-9a-f]+$/.test(v);
  const hexOf = (v) => String(v || "").trim().replace(/^0x/i, "").toLowerCase();

  function rpcMessage(err) {
    const text = String(err?.message || err || "");
    if (/failed to fetch|networkerror|load failed|network request failed/i.test(text)) return `The ${EVM.name} RPC did not answer. Check your connection and try again.`;
    return text && text.length < 200 ? text : `The ${EVM.name} RPC returned an error.`;
  }
  function parseAmount(text, decimals) {
    const s = String(text || "").trim();
    if (!s) throw new Error("Enter an amount.");
    const v = V.parseUnits(s, decimals);
    if (v <= 0n) throw new Error("Enter an amount above zero.");
    return v;
  }
  // A vault is named by an identity address (veriq:v1:ml-dsa-44:<64 hex>) or its bytes32 id.
  function parseVaultId(text) {
    const s = String(text || "").trim().toLowerCase();
    if (V.IDENTITY_RE.test(s)) return V.identityId(s);
    if (/^0x[0-9a-f]{64}$/.test(s)) return s;
    return null;
  }

  // JSON-RPC call that keeps the error data, so contract reverts can be explained.
  async function rpcRaw(method, params) {
    const res = await Site.rpcFetch(method, params);
    if (!res.ok) throw new Error(`${EVM.name} RPC ${method} failed (${res.status})`);
    const json = await res.json();
    if (json.error) {
      const e = new Error(json.error.message || `${EVM.name} RPC error`);
      e.data = json.error.data;
      throw e;
    }
    return json.result;
  }
  const selectorOf = (sig) => "0x" + V.toHex(V.keccak(sig).subarray(0, 4));
  const REVERTS = V
    ? {
        [selectorOf("InvalidSignature()")]: "The vault rejected the ML-DSA-44 signature.",
        [selectorOf("WrongKey()")]: "The public key does not belong to this vault.",
        [selectorOf("Expired()")]: "This signed withdrawal has expired. Sign a new one.",
        [selectorOf("BadWindow()")]: "The expiry is more than one day away. The vault refuses it.",
        [selectorOf("InsufficientBalance()")]: "The vault holds less than this amount.",
        [selectorOf("TransferFailed()")]: "The recipient or the token refused the transfer.",
        [selectorOf("ZeroAmount()")]: "The amount must be above zero.",
      }
    : {};
  function findRevertData(d, depth = 0) {
    if (depth > 3 || d == null) return null;
    if (typeof d === "string") return /^0x[0-9a-f]{8}/i.test(d) ? d.toLowerCase() : null;
    if (typeof d === "object") {
      for (const k of ["data", "result", "originalError"]) {
        const v = findRevertData(d[k], depth + 1);
        if (v) return v;
      }
    }
    return null;
  }
  // The token bond's errors (contracts/src/VeriqBond.sol), with its own wording for the shared ones.
  const BOND_REVERTS = V
    ? {
        ...REVERTS,
        [selectorOf("InvalidSignature()")]: "The bond contract rejected the ML-DSA-44 signature.",
        [selectorOf("WrongKey()")]: "The unlocked key is not the identity that owns this bond.",
        [selectorOf("Expired()")]: "The signed release expired. Try again.",
        [selectorOf("BadWindow()")]: "The signed release expires more than one day ahead. The bond contract refuses it.",
        [selectorOf("TransferFailed()")]: "The token refused the transfer.",
        [selectorOf("NotRegistered()")]: "This wallet has no registered identity. Register one on the Identity page first.",
        [selectorOf("BadUnlock()")]: "The unlock time must be between 1 day and 730 days from now.",
        [selectorOf("UnknownBond()")]: "There is no bond with this number.",
        [selectorOf("AlreadyReleased()")]: "This bond was already released.",
        [selectorOf("StillLocked()")]: "This bond is still locked.",
        [selectorOf("BadRecipient()")]: "Release to a wallet: not the zero address, the bond contract or the token contract.",
        [selectorOf("TooSmall()")]: "A bond needs at least one whole token (after any transfer fee).",
      }
    : {};
  function revertError(err, reverts = REVERTS, contract = "vault contract") {
    const data = findRevertData(err?.data);
    if (data && reverts[data.slice(0, 10)]) return new Error(reverts[data.slice(0, 10)]);
    const text = String(err?.message || "");
    if (/insufficient funds/i.test(text)) return new Error(`The connected wallet does not hold enough ${CURRENCY} for gas.`);
    if (/revert/i.test(text)) return new Error(`The ${contract} would reject this transaction.`);
    return new Error(rpcMessage(err));
  }

  /* ---------- State ---------- */
  const flow = () => ({ busy: false, steps: [], at: -1, failed: false, error: "", note: "", result: null, hash: "" });
  const S = {
    chain: { state: V ? (VAULT && VERIFIER ? "checking" : "missing") : "error", error: V ? "" : "The signing library did not load. Reload the page.", total: null, gasPrice: null },
    account: null,
    storage: "idle",
    storageError: "",
    backup: null,
    key: null, // { publicKey, address, id } while the Veriq signer holds the unlocked key
    unlock: { busy: false, stage: "", error: "" },
    notice: "",
    mine: { loading: false, error: "", eth: null, nonce: null, tokens: [] },
    log: { loading: false, error: "", items: null },
    walletEth: null,
    mode: "deposit",
    dep: { target: "mine", other: "", asset: "eth", token: "", amount: "", info: null, ...flow() },
    wd: { asset: "eth", token: "", to: "", amount: "", info: null, signed: "", ...flow() },
    relay: { text: "", check: null, ...flow() },
    // Token bond: contract state, the connected wallet's registered identity, its bonds, the form and releases.
    bond: { state: !EVM.testnet && BOND_READY ? "checking" : "off", error: "", total: null },
    reg: { account: null, loading: false, error: "", identity: null },
    bonds: { loading: false, error: "", lists: new Map(), balance: null, funded: [] },
    bf: { amount: "", days: "90", ...flow() },
    rel: { id: null, to: "", ...flow() },
    op: null,
    gas: { estimate: null, used: null },
  };
  const live = () => S.chain.state === "live";
  // Canonical Robinhood Chain USDG. The offline export and testnet keep local deposits only.
  const USDG = SITE.vaultFunding && !EVM.testnet && Number(EVM.chainId) === 4663 ? "0x5fc5360d0400a0fd4f2af552add042d716f1d168" : null;
  const depositToken = () => (S.dep.asset === "usdg" ? USDG : S.dep.asset === "veriq" ? VERIQ : S.dep.asset === "token" ? validAddress(S.dep.token) : null);
  const bondLive = () => S.bond.state === "live";
  const depTarget = () => (S.key ? S.dep.target : "other");

  /* ---------- Token metadata ---------- */
  const metaCache = new Map();
  // $VERIQ has 18 decimals (read from the contract, and the bond contract's one-token minimum is 1e18), so a
  // failed decimals() read can never turn an amount typed in tokens into base units.
  const VERIQ_META = VERIQ ? { address: VERIQ, symbol: TICKER.replace(/^\$/, ""), name: null, decimals: 18, raw: false } : null;
  const metaKnown = new Map([[ETH, ETH_META], ...(VERIQ ? [[VERIQ, VERIQ_META]] : [])]);
  function tokenMeta(address) {
    if (address === ETH) return Promise.resolve(ETH_META);
    if (!metaCache.has(address)) {
      const p = (async () => {
        const code = await Site.rpc("eth_getCode", [address, "latest"]);
        if (!code || code === "0x") throw new Error("There is no contract at this token address.");
        const m = await V.erc20.meta(address);
        if (address === VERIQ) {
          const meta = { ...VERIQ_META, symbol: m.symbol ? m.symbol.slice(0, 16) : VERIQ_META.symbol, name: m.name ?? null };
          metaKnown.set(address, meta);
          return meta;
        }
        const raw = m.decimals == null || m.decimals > 36;
        const meta = { address, symbol: m.symbol ? m.symbol.slice(0, 16) : short(address, 4), name: m.name, decimals: raw ? 0 : m.decimals, raw };
        metaKnown.set(address, meta);
        return meta;
      })();
      // A token read without decimals() is read again next time: the failure may have been a passing RPC error.
      p.then(
        (meta) => meta.raw && metaCache.delete(address),
        () => metaCache.delete(address),
      );
      metaCache.set(address, p);
    }
    return metaCache.get(address);
  }
  const knownMeta = (a) => metaKnown.get(a) || { address: a, symbol: short(a, 4), decimals: 0, raw: true };
  const assetBalance = (asset, owner) => (asset === ETH ? Site.rpc("eth_getBalance", [owner, "latest"]).then(BigInt) : V.erc20.balanceOf(asset, owner));

  /* ---------- Contract status ---------- */
  let chainSeq = 0;
  async function checkChain() {
    const seq = ++chainSeq;
    if (!V) return update();
    refreshGasPrice();
    if (!VAULT || !VERIFIER) {
      S.chain.state = "missing";
      return update();
    }
    S.chain.state = "checking";
    S.chain.error = "";
    update();
    try {
      const st = await V.status();
      if (seq !== chainSeq) return;
      if (st.vault) {
        S.chain.total = await V.vault.totalHeld(ETH);
        S.chain.state = "live";
      } else S.chain.state = "missing";
    } catch (err) {
      if (seq !== chainSeq) return;
      S.chain.state = "error";
      S.chain.error = rpcMessage(err);
    }
    update();
    if (live() && S.key) refreshMine();
  }
  function refreshTotals() {
    if (!live()) return;
    V.vault
      .totalHeld(ETH)
      .then((t) => {
        S.chain.total = t;
        update();
      })
      .catch(() => {});
  }
  function refreshGasPrice() {
    Site.rpc("eth_gasPrice")
      .then((p) => {
        S.chain.gasPrice = BigInt(p);
        update();
      })
      .catch(() => {});
  }
  function refreshWallet() {
    const account = S.account;
    if (!account) return;
    Site.rpc("eth_getBalance", [account, "latest"])
      .then((b) => {
        if (S.account !== account) return;
        S.walletEth = BigInt(b);
        update();
      })
      .catch(() => {});
  }

  /* ---------- Local identity (IndexedDB veriq-identity-v1, see contracts/PROTOCOL.md) ---------- */
  // Reads without creating the database: a first-time visitor leaves no empty database behind.
  function readStored(account) {
    return new Promise((resolve, reject) => {
      let req;
      try {
        req = indexedDB.open(DB_NAME);
      } catch {
        return reject(new Error("This browser blocks local storage."));
      }
      req.onupgradeneeded = (e) => {
        if (e.oldVersion === 0) req.transaction.abort();
      };
      req.onerror = (e) => {
        e.preventDefault();
        if (req.error?.name === "AbortError") resolve(undefined);
        else reject(new Error("This browser's identity storage is unavailable."));
      };
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) {
          db.close();
          return resolve(undefined);
        }
        const get = db.transaction(STORE, "readonly").objectStore(STORE).get(account);
        get.onsuccess = () => {
          db.close();
          resolve(get.result);
        };
        get.onerror = () => {
          db.close();
          reject(new Error("The saved identity could not be read."));
        };
      };
    });
  }
  // The frame checks the backup again when it opens it; reading it here first lets the page show the saved
  // identity, and explain a damaged or foreign backup, before the person is asked for anything.
  function parseBackup(value, account) {
    if (typeof value === "string" && value.length > 2e4) throw new Error("The saved identity is too large.");
    let backup;
    try {
      backup = V.identityBackup.parse(value);
    } catch {
      throw new Error(`The saved identity is not in the ${SITE.short || "Veriq"} v1 format.`);
    }
    if (backup.identity.wallet !== account) throw new Error("The saved identity belongs to a different wallet.");
    return backup;
  }
  let loadSeq = 0;
  async function loadBackup() {
    const seq = ++loadSeq;
    const account = S.account;
    if (!account) return;
    S.storage = "loading";
    update();
    try {
      const value = await readStored(account);
      if (seq !== loadSeq) return;
      S.backup = value === undefined ? null : parseBackup(value, account);
      S.storage = S.backup ? "ready" : "none";
      if (S.backup) V.signer.preload(); // load the signer now, so it opens at once on Unlock
    } catch (err) {
      if (seq !== loadSeq) return;
      S.storage = "error";
      S.storageError = err.message;
    }
    update();
  }

  /* ---------- Session: the key is unlocked and used in the Veriq signer, never in this page ---------- */
  // Aborted when the session locks or the wallet changes, so a passphrase or Sign prompt still open in the
  // signer closes with it.
  let signerCtl = new AbortController();
  function abortSigner() {
    signerCtl.abort();
    signerCtl = new AbortController();
  }
  const cancelled = (err) => err?.code === "cancelled" || err?.name === "AbortError";
  function lock(notice = "") {
    abortSigner();
    V?.signer?.lock();
    S.key = null;
    S.notice = notice;
    S.mine = { loading: false, error: "", eth: null, nonce: null, tokens: [] };
    S.log = { loading: false, error: "", items: null };
    S.wd.signed = "";
    S.wd.result = null;
    mineSeq++;
    update();
  }
  async function unlock() {
    if (S.unlock.busy || !S.backup || !V) return;
    const account = S.account;
    const backup = S.backup;
    const { signal } = signerCtl;
    S.unlock.busy = true;
    S.unlock.error = "";
    S.notice = "";
    S.unlock.stage = "Enter your passphrase in the Veriq signer.";
    update();
    try {
      const r = await V.signer.open({ format: "identity", file: backup, keep: true, wallet: account }, { signal });
      // The wallet changed (or the page locked) while the signer was decrypting: do not keep that key.
      if (S.account !== account || signal.aborted) return void V.signer.lock();
      if (r.publicKey !== backup.identity.publicKey || r.address !== backup.identity.address || r.identity !== V.identityId(backup.identity.address)) {
        V.signer.lock();
        throw new Error("The signer unlocked a different key than the saved identity.");
      }
      S.key = { publicKey: V.fromHex(r.publicKey), address: r.address, id: r.identity };
      S.dep.target = "mine";
      // A withdrawal or release that failed because the last session locked starts clean.
      for (const f of [S.wd, S.rel]) if (!f.busy && f.failed) Object.assign(f, { steps: [], at: -1, failed: false, error: "", note: "" });
      refreshMine();
      refreshBonds();
    } catch (err) {
      if (!cancelled(err)) S.unlock.error = err?.message || "Unlocking failed.";
    } finally {
      S.unlock.busy = false;
      S.unlock.stage = "";
      update();
    }
  }
  // The signer locks the key by itself after 15 minutes without use.
  V?.signer?.onLock(() => {
    if (S.key) lock("The key locked after 15 minutes without use. Unlock it again to continue.");
  });
  // Asks the signer to sign one request with the unlocked key, after a click on Sign in the frame. The
  // signature is checked here against the public key and the digest this page computed before it is used.
  async function signInFrame(kind, fields, digest, hint) {
    const key = S.key;
    if (!key) throw new Error("The key is locked. Unlock it and try again.");
    const r = await V.signer.sign({ kind, fields, ...(hint ? { hint } : {}) }, { signal: signerCtl.signal });
    if (S.key?.id !== key.id) throw Object.assign(new Error("The key locked. Nothing was sent."), { code: "locked" });
    if (V.toHex(r.digest) !== V.toHex(digest)) throw new Error("The signer signed a different digest. Nothing was sent.");
    if (!V.pq.verify(r.signature, digest, key.publicKey)) throw new Error("The signature did not verify against your public key. Nothing was sent.");
    return { signature: r.signature, publicKey: key.publicKey };
  }

  /* ---------- Your vault: balances, nonce, tokens and activity ---------- */
  let mineSeq = 0;
  const blockTimes = new Map();
  const word = (data, i) => BigInt("0x" + (data.slice(2 + 64 * i, 2 + 64 * (i + 1)) || "0"));
  const topicAddr = (t) => "0x" + String(t).slice(26).toLowerCase();
  async function refreshMine() {
    if (!S.key || !live()) return update();
    const seq = ++mineSeq;
    const id = S.key.id;
    const stale = () => seq !== mineSeq || S.key?.id !== id;
    S.mine.loading = S.log.loading = true;
    S.mine.error = S.log.error = "";
    update();
    try {
      const [eth, nonce] = await Promise.all([V.vault.balanceOf(id, ETH), V.vault.nonceOf(id)]);
      if (stale()) return;
      S.mine.eth = eth;
      S.mine.nonce = nonce;
    } catch (err) {
      if (!stale()) S.mine.error = rpcMessage(err);
    }
    update();
    try {
      const [deps, wds] = await Promise.all([V.logs(VAULT, V.EVENTS.Deposited, [id]), V.logs(VAULT, V.EVENTS.Withdrawn, [id])]);
      if (stale()) return;
      const items = [
        ...deps.map((l) => ({ kind: "deposit", asset: topicAddr(l.topics[2]), party: topicAddr(l.topics[3]), amount: word(l.data, 0), nonce: null, log: l })),
        ...wds.map((l) => ({ kind: "withdraw", asset: topicAddr(l.topics[2]), party: topicAddr(l.topics[3]), amount: word(l.data, 0), nonce: word(l.data, 1), log: l })),
      ].map((e) => ({ ...e, hash: e.log.transactionHash, block: Number.parseInt(e.log.blockNumber, 16), index: Number.parseInt(e.log.logIndex, 16) }));
      items.sort((a, b) => b.block - a.block || b.index - a.index);
      const tokens = [...new Set(items.map((e) => e.asset).filter((a) => a !== ETH))];
      const [metas] = await Promise.all([
        Promise.all(tokens.map((t) => tokenMeta(t).catch(() => knownMeta(t)))),
        Promise.all(
          [...new Set(items.slice(0, ACTIVITY_LIMIT).map((e) => e.block))]
            .filter((b) => !blockTimes.has(b))
            .map((b) => Site.rpc("eth_getBlockByNumber", ["0x" + b.toString(16), false]).then((blk) => blockTimes.set(b, Number.parseInt(blk.timestamp, 16)))),
        ),
      ]);
      const balances = await Promise.all(tokens.map((t) => V.vault.balanceOf(id, t)));
      if (stale()) return;
      S.mine.tokens = metas.map((m, i) => ({ ...m, balance: balances[i] }));
      S.log.items = items;
    } catch (err) {
      if (!stale()) S.log.error = rpcMessage(err);
    } finally {
      if (seq === mineSeq) S.mine.loading = S.log.loading = false;
      update();
    }
  }
  function refreshAll() {
    refreshTotals();
    refreshWallet();
    refreshGasPrice();
    refreshMine();
    if (S.relay.check?.parsed) checkRelay();
  }

  /* ---------- Operations (shared runner: one wallet operation at a time) ---------- */
  async function runFlow(f, steps, task) {
    if (S.op) return false;
    S.op = f;
    Object.assign(f, { busy: true, steps, at: 0, failed: false, error: "", note: "", result: null, hash: "" });
    update();
    try {
      await task((i, note = "") => {
        f.at = i;
        f.note = note;
        update();
      });
      f.at = steps.length;
      f.note = "";
      return true;
    } catch (err) {
      // Cancel (or Escape) in the signer goes back quietly: nothing was signed or sent.
      if (cancelled(err)) {
        Object.assign(f, { steps: [], at: -1, failed: false, error: "", note: "", result: null, hash: "" });
        return false;
      }
      f.failed = true;
      f.note = "";
      f.error = err?.message || "Something went wrong.";
      if (err?.code === "locked" && S.key) lock("The key locked. Unlock it again to continue.");
      return false;
    } finally {
      f.busy = false;
      S.op = null;
      update();
    }
  }
  function fail(f, message) {
    Object.assign(f, { steps: [], at: -1, failed: false, note: "", result: null, hash: "", error: message });
    update();
  }
  // Estimates gas (surfacing contract reverts) and checks that the sender can pay it.
  async function preflight(tx, { remember = false, reverts = REVERTS, contract = "vault contract" } = {}) {
    let gas;
    try {
      gas = BigInt(await rpcRaw("eth_estimateGas", [{ from: tx.from, to: tx.to, data: tx.data, ...(tx.value ? { value: "0x" + tx.value.toString(16) } : {}) }]));
    } catch (err) {
      throw revertError(err, reverts, contract);
    }
    if (remember) S.gas.estimate = gas;
    const [price, balance] = await Promise.all([
      Site.rpc("eth_gasPrice").then(BigInt).catch(() => S.chain.gasPrice || 0n),
      Site.rpc("eth_getBalance", [tx.from, "latest"]).then(BigInt),
    ]);
    S.chain.gasPrice = price;
    const fee = gas * price;
    if (balance < fee + (tx.value || 0n)) {
      throw new Error(tx.value ? `Your wallet holds ${fmtEth(balance)}. That does not cover the amount plus about ${fmtEth(fee)} for gas.` : `The connected wallet needs about ${fmtEth(fee)} for gas and holds ${fmtEth(balance)}.`);
    }
    return gas;
  }

  /* ---------- Deposit ---------- */
  const depositId = () => depTarget() === "mine" ? S.key?.id : parseVaultId(S.dep.other);

  async function deposit(routed = false) {
    if (S.op) return;
    const d = S.dep;
    if (!live()) return fail(d, "The vault contract is not deployed yet.");
    const id = depositId();
    if (!id) return fail(d, "Enter a vault identity address: veriq:v1:ml-dsa-44: followed by 64 hexadecimal characters.");
    // Nobody holds a key for the all-zero identity, so a deposit there could never be withdrawn.
    if (/^0x0{64}$/.test(id)) return fail(d, "That identity is all zeros. No key can ever withdraw from it.");
    const token = depositToken();
    if (d.asset === "veriq" && !token) return fail(d, `${TICKER} is on ${MAINNET_NAME} only.`);
    if (d.asset === "token" && !token) return fail(d, "Enter the token contract address (0x followed by 40 hexadecimal characters).");
    if (!wallet.address) return fail(d, "Connect a wallet first.");
    const from = wallet.address;
    const asset = token || ETH;
    if (routed && (!USDG || token !== USDG)) return fail(d, "Select Robinhood Chain USDG.");
    d.routed = routed;
    const steps = routed ? ["Review funding", "Deposit", "Confirmed"] : token ? ["Check balance", "Approve the vault", "Deposit", "Confirmed"] : ["Check balance", "Confirm in wallet", "Confirmed"];
    const done = await runFlow(d, steps, async (step) => {
      await wallet.ensureChain();
      const meta = await tokenMeta(asset);
      const amount = parseAmount(d.amount, meta.decimals);
      const before = await V.vault.balanceOf(id, asset);
      let hash, after;
      if (routed) {
        if (meta.raw || meta.decimals !== 6) throw new Error("Could not verify USDG decimals.");
        const { fundDeposit } = await import("/js/privy/vault-funding.js");
        const current = () => live() && S.mode === "deposit" && wallet.address === from && depositId() === id &&
          depositToken() === token && parseAmount(d.amount, 6) === amount;
        ({ hash, balance: after } = await fundDeposit({
          V, wallet, from, id, token, amount, current, config: SITE.vaultFunding,
          onSubmit: () => step(1, "Confirm funding and the vault transactions in your wallet."),
          onReceipt: (tx) => {
            d.hash = tx;
            step(2, "Checking the vault deposit…");
          },
        }));
      } else if (!token) {
        const data = V.vault.depositData(id);
        const balance = BigInt(await Site.rpc("eth_getBalance", [from, "latest"]));
        if (balance < amount) throw new Error(`Your wallet holds ${fmtEth(balance)}, less than ${fmtEth(amount)}.`);
        await preflight({ from, to: VAULT, data, value: amount });
        step(1, "Confirm the deposit in your wallet.");
        hash = d.hash = await wallet.sendTransaction({ from, to: VAULT, data, value: amount });
        step(2, "Waiting for the transaction to be included…");
        await V.waitForReceipt(hash);
      } else {
        const balance = await V.erc20.balanceOf(token, from);
        if (balance < amount) throw new Error(`Your wallet holds ${fmtAsset(balance, meta)}, less than ${fmtAsset(amount, meta)}.`);
        const allowance = await V.erc20.allowance(token, from, VAULT);
        if (allowance < amount) {
          step(1, "Approve the vault to take this amount. Confirm in your wallet.");
          const approval = (d.hash = await wallet.sendTransaction({ from, to: token, data: V.erc20.approveData(VAULT, amount) }));
          step(1, "Waiting for the approval to be included…");
          await V.waitForReceipt(approval);
        }
        step(2, "Confirm the deposit in your wallet.");
        const data = V.vault.depositTokenData(id, token, amount);
        await preflight({ from, to: VAULT, data });
        hash = d.hash = await wallet.sendTransaction({ from, to: VAULT, data });
        step(3, "Waiting for the transaction to be included…");
        await V.waitForReceipt(hash);
      }
      if (!routed) after = await V.vault.balanceOf(id, asset);
      d.result = {
        title: `Deposited ${fmtAsset(routed ? amount : after - before, meta)}.`,
        hash,
        rows: [
          ["Vault", `<code title="${esc(id)}">${esc(depTarget() === "mine" && S.key?.id === id ? "Your vault" : short(V.identityFromId(id), 24))}</code>`],
          ["Vault balance", `${esc(fmtAsset(before, meta))} → ${esc(fmtAsset(after, meta))}`],
        ],
      };
      d.amount = "";
    });
    if (done) refreshAll();
    else refreshWallet();
  }

  /* ---------- Withdraw: sign in the Veriq signer, verify here, submit from any wallet ---------- */
  function signedJson(p) {
    return JSON.stringify(
      {
        version: 1,
        type: "veriq.withdrawal",
        chainId: Number(EVM.chainId),
        vault: VAULT,
        identity: p.identity,
        asset: p.asset,
        to: p.to,
        amount: String(p.amount),
        nonce: String(p.nonce),
        expiresAt: p.expiresAt,
        publicKey: V.toHex(p.publicKey),
        signature: V.toHex(p.signature),
      },
      null,
      2,
    );
  }
  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }
  function withdrawAsset() {
    const w = S.wd;
    if (w.asset === "eth") return ETH;
    if (w.asset === "custom") return validAddress(w.token);
    return validAddress(w.asset);
  }
  async function withdraw(submit) {
    const w = S.wd;
    if (!S.key) return fail(w, "Unlock your identity first.");
    if (!live()) return fail(w, "The vault contract is not deployed yet.");
    const asset = withdrawAsset();
    if (!asset) return fail(w, "Enter the token contract address (0x followed by 40 hexadecimal characters).");
    const to = validAddress(w.to);
    if (!to) return fail(w, "Enter the recipient address (0x followed by 40 hexadecimal characters).");
    // The vault sends to any address it is given; funds sent to the zero address or back to the vault are lost.
    if (/^0x0{40}$/.test(to)) return fail(w, "The zero address cannot receive funds: anything sent there is lost.");
    if (VAULT && to === String(VAULT).toLowerCase()) return fail(w, "Withdraw to a wallet, not to the vault contract itself.");
    if (submit && !wallet.address) return fail(w, "Connect a wallet to submit, or use Copy signed withdrawal.");
    const steps = ["Read nonce and balance", "Sign in the Veriq signer", "Verify the signature", ...(submit ? ["Submit (wallet pays gas)", "Confirmed"] : ["Copy"])];
    w.signed = "";
    w.copied = "";
    const done = await runFlow(w, steps, async (step) => {
      if (submit) await wallet.ensureChain();
      const meta = await tokenMeta(asset);
      const amount = parseAmount(w.amount, meta.decimals);
      const id = S.key?.id;
      if (!id) throw new Error("The session locked. Unlock and try again.");
      const [nonce, balance] = await Promise.all([V.vault.nonceOf(id), V.vault.balanceOf(id, asset)]);
      if (balance < amount) throw new Error(`The vault holds ${fmtAsset(balance, meta)}. Lower the amount.`);
      const expiresAt = (await chainNow()) + WINDOW_S;
      const fields = { chainId: EVM.chainId, vault: VAULT, identity: id, asset, to, amount, nonce, expiresAt };
      const digest = V.digests.withdraw(fields);
      const [onchain] = await V.read(
        VAULT,
        "withdrawDigest(bytes32,address,address,uint256,uint256,uint64)",
        ["bytes32", "address", "address", "uint256", "uint256", "uint64"],
        [id, asset, to, amount, nonce, expiresAt],
        ["bytes32"],
      );
      if (onchain !== "0x" + V.toHex(digest)) throw new Error("The contract computes a different digest. Nothing was signed.");
      if (S.key?.id !== id) throw new Error("The session locked. Unlock and try again.");
      step(1, "Check the withdrawal in the Veriq signer, then click Sign there.");
      // The signer shows a token amount with the decimals and symbol read here ($VERIQ under its own name).
      const hint = asset === ETH ? null : meta.raw ? { symbol: meta.symbol } : { decimals: meta.decimals, symbol: meta.symbol };
      const signed = await signInFrame("withdraw", fields, digest, hint);
      step(2);
      const p = { identity: id, asset, to, amount, nonce, expiresAt, publicKey: signed.publicKey, signature: signed.signature };
      w.signed = signedJson(p);
      if (!submit) {
        step(3);
        const copied = await copyText(w.signed);
        w.result = {
          title: copied ? "Signed withdrawal copied." : "Signed withdrawal ready. Copy it from the box below.",
          rows: [
            ["Sends", esc(`${fmtAsset(amount, meta)} to ${short(to)}`)],
            ["Valid until", esc(`${fmtClock(expiresAt)}, while the vault nonce is ${nonce}`)],
            ["Submit with", "Any wallet, in Submit a signed withdrawal"],
          ],
        };
        return;
      }
      const data = V.vault.withdrawData(p);
      step(3, "Estimating gas…");
      await preflight({ from: wallet.address, to: VAULT, data }, { remember: true });
      const recipientBefore = await assetBalance(asset, to);
      step(3, "Confirm in your wallet. It only pays the gas.");
      const hash = (w.hash = await wallet.sendTransaction({ to: VAULT, data }));
      step(4, "Waiting for the transaction to be included…");
      const receipt = await V.waitForReceipt(hash);
      const [nonceAfter, balanceAfter, recipientAfter] = await Promise.all([V.vault.nonceOf(id), V.vault.balanceOf(id, asset), assetBalance(asset, to)]);
      S.gas.used = BigInt(receipt.gasUsed);
      w.result = {
        title: `Withdrew ${fmtAsset(amount, meta)} to ${short(to)}.`,
        hash,
        rows: [
          ["Vault balance", `${esc(fmtAsset(balance, meta))} → ${esc(fmtAsset(balanceAfter, meta))}`],
          ["Vault nonce", `${nonce} → ${nonceAfter}`],
          ["Recipient balance", `${esc(fmtAsset(recipientBefore, meta))} → ${esc(fmtAsset(recipientAfter, meta))}`],
          ["Gas used", `${num(receipt.gasUsed)}, paid by ${esc(short(wallet.address || receipt.from))}`],
        ],
      };
      w.signed = "";
      w.amount = "";
    });
    if (done && submit) refreshAll();
    else if (!done) refreshMine();
  }

  /* ---------- Submit a signed withdrawal (any wallet pays the gas) ---------- */
  function parseSigned(text) {
    let d;
    try {
      d = JSON.parse(text);
    } catch {
      throw new Error("This is not valid JSON.");
    }
    if (d?.type !== "veriq.withdrawal" || d.version !== 1) throw new Error("This is not a signed Veriq withdrawal (type veriq.withdrawal, version 1).");
    if (Number(d.chainId) !== Number(EVM.chainId)) throw new Error(`This withdrawal is for chain ${String(d.chainId).slice(0, 12)}, not ${EVM.name}.`);
    if (!VAULT || validAddress(d.vault) !== VAULT) throw new Error("This withdrawal names a different vault contract.");
    const identity = String(d.identity || "").toLowerCase();
    if (!/^0x[0-9a-f]{64}$/.test(identity)) throw new Error("The vault id is not a 32-byte hex value.");
    const asset = validAddress(d.asset);
    const to = validAddress(d.to);
    if (!asset || !to) throw new Error("The asset or recipient is not a valid address.");
    if (!/^\d{1,78}$/.test(String(d.amount)) || !/^\d{1,78}$/.test(String(d.nonce))) throw new Error("The amount and nonce must be whole numbers.");
    const expiresAt = Number(d.expiresAt);
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= 0) throw new Error("The expiry is not a Unix time.");
    const pk = hexOf(d.publicKey);
    const sig = hexOf(d.signature);
    if (!isHex(pk, V.PUBLIC_KEY_BYTES) || !isHex(sig, V.SIGNATURE_BYTES)) throw new Error("The public key or signature has the wrong length.");
    const p = { identity, asset, to, amount: BigInt(d.amount), nonce: BigInt(d.nonce), expiresAt, publicKey: V.fromHex(pk), signature: V.fromHex(sig) };
    if (p.amount <= 0n) throw new Error("The amount must be above zero.");
    if ("0x" + V.toHex(V.commitment(p.publicKey)) !== identity) throw new Error("The public key does not belong to this vault id.");
    const digest = V.digests.withdraw({ chainId: EVM.chainId, vault: VAULT, ...p });
    if (!V.pq.verify(p.signature, digest, p.publicKey)) throw new Error("The ML-DSA-44 signature does not match these fields.");
    return p;
  }
  // Compares a parsed withdrawal with the chain: expiry, nonce and balance. Returns an issue or "".
  async function relayIssue(p, meta) {
    const [nonce, balance, block] = await Promise.all([V.vault.nonceOf(p.identity), V.vault.balanceOf(p.identity, p.asset), Site.rpc("eth_getBlockByNumber", ["latest", false])]);
    const chainNow = Math.max(nowSec(), Number.parseInt(block.timestamp, 16));
    if (p.expiresAt <= chainNow) return { nonce, balance, issue: `This signed withdrawal expired at ${fmtClock(p.expiresAt)}. Ask the vault owner to sign a new one.` };
    if (p.expiresAt > chainNow + 86400) return { nonce, balance, issue: "The expiry is more than one day away. The vault refuses it." };
    if (nonce > p.nonce) return { nonce, balance, issue: `This signature was already used, or a later withdrawal replaced it. The vault nonce is now ${nonce}.` };
    if (nonce < p.nonce) return { nonce, balance, issue: `This was signed for nonce ${p.nonce}, but the vault is at nonce ${nonce}.` };
    if (balance < p.amount) return { nonce, balance, issue: `The vault holds ${fmtAsset(balance, meta)}, less than the amount.` };
    return { nonce, balance, issue: "" };
  }
  let relaySeq = 0;
  let relayTimer = 0;
  async function checkRelay() {
    const seq = ++relaySeq;
    const r = S.relay;
    const text = r.text.trim();
    if (!text) {
      r.check = null;
      return update();
    }
    let p;
    try {
      if (!V) throw new Error("The signing library did not load. Reload the page.");
      if (!live()) throw new Error("The vault contract is not deployed yet.");
      p = parseSigned(text);
    } catch (err) {
      r.check = { parsed: null, error: err.message };
      return update();
    }
    r.check = { parsed: p, meta: knownMeta(p.asset), loading: true, issue: "", nonce: null, balance: null };
    update();
    try {
      const meta = await tokenMeta(p.asset);
      const state = await relayIssue(p, meta);
      if (seq !== relaySeq) return;
      r.check = { parsed: p, meta, loading: false, ...state };
    } catch (err) {
      if (seq !== relaySeq) return;
      r.check = { parsed: p, meta: knownMeta(p.asset), loading: false, issue: rpcMessage(err), nonce: null, balance: null };
    }
    update();
  }
  async function relay() {
    const r = S.relay;
    const p = r.check?.parsed;
    if (!p) return fail(r, r.check?.error || "Paste a signed withdrawal first.");
    if (!wallet.address) return fail(r, "Connect a wallet first.");
    const done = await runFlow(r, ["Check signature and nonce", "Submit (wallet pays gas)", "Confirmed"], async (step) => {
      await wallet.ensureChain();
      const meta = await tokenMeta(p.asset);
      const state = await relayIssue(p, meta);
      if (state.issue) throw new Error(state.issue);
      const data = V.vault.withdrawData(p);
      await preflight({ from: wallet.address, to: VAULT, data }, { remember: true });
      const recipientBefore = await assetBalance(p.asset, p.to);
      step(1, "Confirm in your wallet. It only pays the gas.");
      const hash = (r.hash = await wallet.sendTransaction({ to: VAULT, data }));
      step(2, "Waiting for the transaction to be included…");
      const receipt = await V.waitForReceipt(hash);
      const [nonceAfter, balanceAfter, recipientAfter] = await Promise.all([V.vault.nonceOf(p.identity), V.vault.balanceOf(p.identity, p.asset), assetBalance(p.asset, p.to)]);
      S.gas.used = BigInt(receipt.gasUsed);
      r.result = {
        title: `Submitted. ${fmtAsset(p.amount, meta)} went to ${short(p.to)}.`,
        hash,
        rows: [
          ["Vault balance", `${esc(fmtAsset(state.balance, meta))} → ${esc(fmtAsset(balanceAfter, meta))}`],
          ["Vault nonce", `${state.nonce} → ${nonceAfter}`],
          ["Recipient balance", `${esc(fmtAsset(recipientBefore, meta))} → ${esc(fmtAsset(recipientAfter, meta))}`],
          ["Gas paid by", `${esc(short(wallet.address || ""))} (${num(receipt.gasUsed)} gas)`],
        ],
      };
    });
    if (done) {
      r.check = null;
      r.text = "";
      relaySeq++;
      refreshAll();
    }
  }

  /* ---------- Token bond (VeriqBond): lock the project token under the wallet's registered identity ---------- */
  // Chain time from the latest block: the bond contract compares unlock times with block.timestamp.
  async function chainNow() {
    const block = await Site.rpc("eth_getBlockByNumber", ["latest", false]);
    return Number.parseInt(block.timestamp, 16) || nowSec();
  }
  let bondSeq = 0;
  async function checkBond() {
    if (S.bond.state === "off" || !V) return update();
    const seq = ++bondSeq;
    S.bond.state = "checking";
    S.bond.error = "";
    update();
    try {
      const yes = await V.isDeployed(BOND);
      const total = yes ? await V.bond.totalBonded() : null;
      if (seq !== bondSeq) return;
      Object.assign(S.bond, { state: yes ? "live" : "missing", total });
    } catch (err) {
      if (seq !== bondSeq) return;
      Object.assign(S.bond, { state: "error", error: rpcMessage(err) });
    }
    update();
    refreshBonds();
  }
  let bondsSeq = 0;
  // Reads the wallet's registered identity and token balance, then every bond of that identity and of the
  // unlocked key (they differ after a rotation). Only while the Bond tab is open.
  async function refreshBonds() {
    if (!bondLive() || S.mode !== "bond" || !V) return update();
    const seq = ++bondsSeq;
    const account = S.account;
    const keyId = S.key?.id || null;
    const stale = () => seq !== bondsSeq || S.account !== account;
    const b = S.bonds;
    b.loading = true;
    b.error = "";
    if (account && S.reg.account !== account) S.reg = { account, loading: true, error: "", identity: null };
    update();
    try {
      let identity = null;
      if (account) {
        const [reg, balance, funded] = await Promise.all([
          V.registry.identityOf(account),
          V.erc20.balanceOf(VERIQ, account),
          // Identities this wallet bonded under before (a rotation leaves those bonds with the old key).
          V.bond.identitiesFundedBy(account).catch(() => []),
          tokenMeta(VERIQ),
        ]);
        if (stale()) return;
        identity = reg.identity;
        S.reg = { account, loading: false, error: "", identity };
        b.balance = balance;
        b.funded = funded;
      } else await tokenMeta(VERIQ);
      const ids = [...new Set([identity, keyId, ...(account ? b.funded || [] : [])].filter(Boolean))];
      const now = await chainNow();
      const [sums, total] = await Promise.all([Promise.all(ids.map((id) => V.bond.summary(id, undefined, now))), V.bond.totalBonded()]);
      if (stale()) return;
      b.lists = new Map(ids.map((id, i) => [id, sums[i]]));
      b.now = now;
      S.bond.total = total;
    } catch (err) {
      if (stale()) return;
      b.error = rpcMessage(err);
      if (S.reg.loading) S.reg = { ...S.reg, loading: false, error: b.error };
    } finally {
      if (seq === bondsSeq) b.loading = false;
      update();
    }
  }
  async function bondCreate() {
    const f = S.bf;
    if (!bondLive()) return fail(f, "The token bond contract is not deployed yet.");
    if (!wallet.address) return fail(f, "Connect a wallet first.");
    const days = Number(f.days);
    if (!BOND_DAYS.includes(days)) return fail(f, "Choose how long to lock the bond.");
    const from = wallet.address;
    await runFlow(f, ["Check identity and balance", "Approve the bond contract", "Bond", "Confirmed"], async (step) => {
      await wallet.ensureChain();
      const meta = await tokenMeta(VERIQ);
      const amount = parseAmount(f.amount, meta.decimals);
      if (amount < V.bond.MIN_AMOUNT) throw new Error(`A bond needs at least ${fmtAsset(V.bond.MIN_AMOUNT, meta)}.`);
      const reg = await V.registry.identityOf(from);
      if (!reg.registered) throw new Error("This wallet has no registered identity. A bond belongs to the identity registered for the wallet that makes it: register one on the Identity page first.");
      const balance = await V.erc20.balanceOf(VERIQ, from);
      if (balance < amount) throw new Error(`Your wallet holds ${fmtAsset(balance, meta)}, less than ${fmtAsset(amount, meta)}.`);
      const allowance = await V.erc20.allowance(VERIQ, from, BOND);
      if (allowance < amount) {
        step(1, "Approve the bond contract to take this amount. Confirm in your wallet.");
        const approval = (f.hash = await wallet.sendTransaction({ from, to: VERIQ, data: V.erc20.approveData(BOND, amount) }));
        step(1, "Waiting for the approval to be included…");
        await V.waitForReceipt(approval);
      }
      // The longest lock sits 5 minutes inside the contract's 730-day limit, so a slightly later block still accepts it.
      const unlockAt = (await chainNow()) + days * DAY - (days * DAY >= V.bond.MAX_LOCK ? 300 : 0);
      const data = V.bond.bondData(amount, unlockAt);
      step(2, "Estimating gas…");
      await preflight({ from, to: BOND, data }, { reverts: BOND_REVERTS, contract: "bond contract" });
      const count = await V.bond.bondCountOf(reg.identity);
      step(2, "Confirm the bond in your wallet.");
      const hash = (f.hash = await wallet.sendTransaction({ from, to: BOND, data }));
      step(3, "Waiting for the transaction to be included…");
      await V.waitForReceipt(hash);
      const [made] = await V.bond.bondsOf(reg.identity, count, 1).catch(() => []);
      f.result = {
        title: `Bonded ${fmtAsset(made?.amount ?? amount, meta)}.`,
        hash,
        rows: [
          ["Bond", made ? `#${made.id}` : "Created"],
          ["Identity", `<code title="${esc(reg.address)}">${esc(short(reg.address, 24))}</code>`],
          ["Unlocks", esc(fmtTime(made?.unlockAt ?? unlockAt))],
          ["Release", "After that time, signed with this identity's key"],
        ],
      };
      f.amount = "";
    });
    refreshWallet();
    refreshBonds();
  }
  async function bondRelease(id) {
    const f = S.rel;
    if (!bondLive()) return fail(f, "The token bond contract is not deployed yet.");
    if (!S.key) return fail(f, "Unlock your identity first. A release is signed with its key.");
    if (!wallet.address) return fail(f, "Connect a wallet to submit the release. It only pays the gas.");
    const to = validAddress(f.to || wallet.address);
    if (!to) return fail(f, "Enter the recipient address (0x followed by 40 hexadecimal characters).");
    if (/^0x0{40}$/.test(to)) return fail(f, "The zero address cannot receive tokens: anything sent there is lost.");
    if (to === String(BOND).toLowerCase() || to === VERIQ) return fail(f, "Release to a wallet, not to the bond or token contract.");
    f.id = id;
    await runFlow(f, ["Check the bond", "Sign in the Veriq signer", "Verify the signature", "Submit (wallet pays gas)", "Confirmed"], async (step) => {
      await wallet.ensureChain();
      const meta = await tokenMeta(VERIQ);
      const key = S.key;
      if (!key) throw new Error("The session locked. Unlock and try again.");
      const b = await V.bond.bondAt(id);
      if (b.identity !== key.id) throw new Error("This bond belongs to another identity. Unlock the key it was made under.");
      if (b.released) throw new Error("This bond was already released.");
      // The expiry is counted from chain time, which the contract compares it with, not from this device's clock.
      const now = await chainNow();
      if (now < b.unlockAt) throw new Error(`This bond is locked until ${fmtTime(b.unlockAt)}.`);
      const expiresAt = now + WINDOW_S;
      const fields = { chainId: EVM.chainId, bond: BOND, identity: b.identity, id, to, expiresAt };
      const digest = V.digests.release(fields);
      const [onchain] = await V.read(BOND, "releaseDigest(bytes32,uint256,address,uint64)", ["bytes32", "uint256", "address", "uint64"], [b.identity, id, to, expiresAt], ["bytes32"]);
      if (onchain !== "0x" + V.toHex(digest)) throw new Error("The contract computes a different digest. Nothing was signed.");
      if (S.key?.id !== key.id) throw new Error("The session locked. Unlock and try again.");
      step(1, "Check the release in the Veriq signer, then click Sign there.");
      const { signature, publicKey } = await signInFrame("release", fields, digest);
      step(2);
      const data = V.bond.releaseData({ id, to, expiresAt, publicKey, signature });
      step(3, "Estimating gas…");
      await preflight({ from: wallet.address, to: BOND, data }, { reverts: BOND_REVERTS, contract: "bond contract" });
      const before = await V.erc20.balanceOf(VERIQ, to);
      step(3, "Confirm in your wallet. It only pays the gas.");
      const hash = (f.hash = await wallet.sendTransaction({ to: BOND, data }));
      step(4, "Waiting for the transaction to be included…");
      const receipt = await V.waitForReceipt(hash);
      const after = await V.erc20.balanceOf(VERIQ, to);
      f.result = {
        title: `Released bond #${id}: ${fmtAsset(b.amount, meta)} to ${short(to)}.`,
        hash,
        rows: [
          ["Recipient balance", `${esc(fmtAsset(before, meta))} → ${esc(fmtAsset(after, meta))}`],
          ["Gas used", `${num(receipt.gasUsed)}, paid by ${esc(short(wallet.address || receipt.from))}`],
        ],
      };
    });
    refreshWallet();
    refreshBonds();
  }

  /* ---------- Vault structure map ---------- */
  const STRUCTURE = [
    {
      title: "Identity commitment",
      border: "SHA-256 · bytes32",
      text: `A vault is named by SHA-256 of the prefix "veriq:v1:ml-dsa-44:" and the public key. It is the same commitment as your ${SITE.short || "Veriq"} identity. Anyone can deposit to it.`,
    },
    {
      title: "ML-DSA-44 signature",
      border: "In the Veriq signer",
      text: "Your key signs the asset, recipient, amount, nonce and a 15-minute expiry. The seed is decrypted in the Veriq signer, a sandboxed frame with no network access that the page cannot read, and never leaves this browser.",
    },
    {
      title: "On-chain verification",
      border: "Verifier contract",
      text: "The vault checks that the public key matches the vault id. The verifier contract then checks the ML-DSA-44 signature (FIPS 204). A bad signature reverts.",
    },
    {
      title: "Vault custody",
      border: "Vault contract",
      text: "The vault contract holds the ETH and tokens. It has no owner, admin or upgrade path. Each withdrawal raises the nonce, so a signature works once.",
    },
    {
      title: "Destination and fee payer",
      border: "Any account can submit",
      text: "Funds go only to the signed recipient. The account that submits the transaction pays the gas and cannot change any signed field.",
    },
  ];
  const map = main.querySelector(".vault-structure-map");
  let structure = 0;
  function selectStructure(index) {
    if (!map || index < 0 || index === structure) return;
    structure = index;
    map.querySelectorAll("button").forEach((b, i) => b.setAttribute("aria-pressed", String(i === index)));
    map.querySelectorAll(".vault-structure-wires rect").forEach((r, i) => r.setAttribute("data-active", String(i === index)));
    const detail = map.parentElement.querySelector(".vault-structure-detail");
    if (!detail) return;
    // A new element replays the entry animation.
    const next = document.createElement("div");
    next.className = "vault-structure-detail";
    next.setAttribute("aria-live", "polite");
    next.innerHTML = `<h3>${esc(STRUCTURE[index].border)}</h3><p>${esc(STRUCTURE[index].text)}</p>`;
    detail.replaceWith(next);
  }
  map?.addEventListener("click", (e) => {
    const button = e.target.closest("button");
    if (button) selectStructure([...map.querySelectorAll("button")].indexOf(button));
  });

  /* ---------- Rendering ---------- */
  const ICONS = {
    wait: `<svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true"><rect x="3" y="3" width="6" height="6" transform="rotate(45 6 6)"/></svg>`,
    done: `<svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 6.5l2.6 2.6L10 3.5" stroke-width="1.6"/></svg>`,
    fail: `<svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 3l6 6M9 3l-6 6" stroke-width="1.6"/></svg>`,
  };
  function flowHtml(f) {
    const steps = f.steps.length
      ? `<ol class="vault-pipeline">${f.steps
          .map((s, i) => {
            const complete = i < f.at;
            const failedHere = f.failed && i === f.at;
            const active = !complete && !failedHere && i === f.at && f.busy;
            return `<li data-active="${active}" data-complete="${complete}" data-failed="${failedHere}">${complete ? ICONS.done : failedHere ? ICONS.fail : ICONS.wait}${esc(s)}</li>`;
          })
          .join("")}</ol>`
      : "";
    const note = f.busy && f.note ? `<p class="vault-progress" role="status">${esc(f.note)}</p>` : "";
    const error = f.error ? `<p class="vault-error" role="alert">${esc(f.error)}${f.hash ? ` ${txLink(f.hash, "View transaction ↗")}` : ""}</p>` : "";
    const result = f.result
      ? `<div class="vault-result" role="status"><p><strong>${esc(f.result.title)}</strong>${f.result.hash ? ` ${txLink(f.result.hash, "View transaction ↗")}` : ""}</p>${facts(f.result.rows)}</div>`
      : "";
    return `<div class="vault-flow">${steps}${note}${error}${result}</div>`;
  }
  const chip = (text, state) => `<span class="vault-status" data-state="${state}">${esc(text)}</span>`;
  const STATUS_TEXT = { checking: "Checking…", live: "Live", missing: "Not deployed", error: "Unknown" };

  function contractHtml() {
    const st = S.chain.state;
    const codeNote = (a) => (a ? addrLink(a, false) + (st === "missing" ? `<span class="vault-muted vault-code-note">Not deployed yet</span>` : "") : "Not published yet");
    const rows = [
      ["Network", esc(`${EVM.name} · chain ${EVM.chainId}`)],
      ["Vault contract", codeNote(VAULT)],
      ["Verifier", codeNote(VERIFIER)],
      ["Total ETH held", st === "live" && S.chain.total != null ? esc(fmtEth(S.chain.total)) : st === "live" || st === "checking" ? "Loading…" : st === "error" ? "Unavailable" : "None"],
      ["Control", "No owner, no admin, no upgrade"],
      [
        `Token bond (${TICKER})`,
        S.bond.state === "off"
          ? EVM.testnet
            ? `${esc(MAINNET_NAME)} only`
            : "Not available"
          : addrLink(BOND, false) + (S.bond.state === "missing" ? `<span class="vault-muted vault-code-note">Not deployed yet</span>` : ""),
      ],
    ];
    let lead = "";
    if (st === "checking") lead = `<p class="vault-muted">Reading the contracts on ${esc(EVM.name)}…</p>`;
    else if (st === "missing")
      lead =
        `<p class="vault-missing"><strong>Contracts not deployed yet.</strong> The vault contract has no code on ${esc(EVM.name)}, so deposits and withdrawals are off. Anyone can deploy the contracts, at fixed addresses.</p>` +
        `<div class="vault-actions"><a class="vault-button-link" href="/deploy/">Deploy the contracts →</a><button type="button" data-action="recheck">Check again</button></div>`;
    else if (st === "error")
      lead = `<p class="vault-error" role="alert">${esc(S.chain.error || "The contract state could not be read.")}</p><div class="vault-actions"><button type="button" data-action="recheck">Try again</button></div>`;
    return (
      `<div class="vault-panel-head"><h2 id="vault-contract-title">Vault contract</h2>${chip(STATUS_TEXT[st], st)}</div>` +
      `<div class="vault-panel-body"><p class="vault-warning" role="note"><strong>Experimental.</strong> The contracts have had internal reviews; the next step is an external audit. Deposit only what you can afford to lose.</p>${lead}${facts(rows, "vault-facts-grid")}</div>`
    );
  }

  function sessionHtml() {
    const account = S.account;
    const u = S.unlock;
    const wrongNet = account && !wallet.onChain;
    const netLine = wrongNet
      ? `<p class="vault-session-feedback" role="status">Your wallet is on another network. <button type="button" data-action="switch">Switch to ${esc(EVM.name)}</button></p>`
      : "";
    const walletLine = account ? `<p>Wallet ${addrLink(account, false)}${wallet.name ? ` · ${esc(wallet.name)}` : ""}</p>` : "";
    let title = "Vault session locked";
    let body = "";
    let action = "";
    if (!account) {
      body = `<p>Connect your wallet to unlock the identity saved on this device. You can fund any vault without unlocking.</p>`;
      action = `<button class="vault-primary" type="button" data-wallet-connect="">Connect Wallet <span aria-hidden="true">↗</span></button>`;
    } else if (S.key) {
      title = "Identity unlocked";
      body = `<code title="${esc(S.key.address)}">${esc(S.key.address)}</code>${walletLine}<p>The key stays in the Veriq signer, a separate frame this page cannot read, and is wiped after 15 minutes without use. You confirm every signature there.</p>`;
      action = `<div class="vault-actions"><button type="button" data-action="lock">Lock now</button></div>`;
    } else if (S.storage === "loading" || S.storage === "idle") {
      body = `${walletLine}<p>Looking for a saved identity…</p>`;
    } else if (S.storage === "none") {
      title = "No identity on this device";
      body = `${walletLine}<p>This browser has no saved identity for this wallet. Create one, or restore a backup, on the Identity page.</p>`;
      action = `<a class="vault-button-link" href="/identity/">Open Identity →</a>`;
    } else if (S.storage === "error") {
      title = "Identity unavailable";
      body = `${walletLine}<p>${esc(S.storageError)}</p>`;
      action = `<a class="vault-button-link" href="/identity/">Open Identity →</a>`;
    } else {
      body =
        `<code title="${esc(S.backup.identity.address)}">${esc(S.backup.identity.address)}</code>${walletLine}` +
        `<p>Your passphrase is typed in the Veriq signer, a separate frame this page cannot read. The key is unlocked there and signs only after you click Sign.</p>`;
      action = `<div class="vault-actions vault-unlock"><button type="button" class="vault-primary" data-action="unlock"${disabled(u.busy)}>${u.busy ? "Waiting for the signer…" : "Unlock in the signer"}</button></div>`;
    }
    const feedback = u.stage || u.error || S.notice;
    return (
      `<div><h2 id="vault-session-title">${esc(title)}</h2>${body}</div>${action}` +
      netLine +
      (feedback ? `<p class="vault-session-feedback${u.error ? " vault-error" : ""}" role="status">${esc(feedback)}</p>` : "")
    );
  }

  function mineHtml() {
    const m = S.mine;
    let chipHtml = chip("Locked", "locked");
    let body;
    if (!S.key) body = `<p class="vault-balance">Locked</p><p class="vault-muted">Unlock your identity to read its vault. Deposits to another vault work without unlocking.</p>`;
    else {
      const rows = [["Vault id", `<code>${esc(S.key.id)}</code>`]];
      if (!live()) {
        chipHtml = chip(STATUS_TEXT[S.chain.state], S.chain.state);
        body = `<p class="vault-balance">${S.chain.state === "checking" ? "Checking…" : "Not deployed"}</p>${facts(rows)}<p class="vault-muted">Your vault id is ready. Balances appear once the vault contract is deployed.</p>`;
      } else {
        chipHtml = chip("Live", "live");
        const tokens = m.tokens.filter((t) => t.balance > 0n);
        rows.push(
          ["Withdrawal nonce", m.nonce != null ? String(m.nonce) : "Loading…"],
          ["Tokens", m.loading && !m.tokens.length ? "Loading…" : tokens.length ? tokens.map((t) => `<span title="${esc(t.address)}">${esc(fmtAsset(t.balance, t))}</span>`).join("<br>") : "None"],
        );
        const bonded = S.bonds.lists.get(S.key.id);
        if (bonded && bonded.locked + bonded.unlocked > 0n) rows.push([`Bonded ${TICKER}`, esc(fmtAsset(bonded.locked + bonded.unlocked, knownMeta(VERIQ)))]);
        body =
          `<p class="vault-balance" data-balance>${m.eth != null ? esc(fmtEth(m.eth)) : m.error ? "Unavailable" : "Loading…"}</p>` +
          (m.error ? `<p class="vault-error" role="alert">${esc(m.error)}</p>` : "") +
          facts(rows) +
          `<div class="vault-actions"><button type="button" data-action="refresh"${disabled(m.loading)}>${m.loading ? "Refreshing…" : "Refresh"}</button></div>`;
      }
    }
    return `<div class="vault-panel-head"><h2 id="vault-balance">Your vault</h2>${chipHtml}</div><div class="vault-panel-body">${body}</div>`;
  }

  const MODES = { deposit: "Deposit", withdraw: "Withdraw", bond: "Bond" };
  function opsHeadHtml() {
    return (
      `<h2 id="vault-operations">Vault operations</h2><div class="vault-switch" role="group" aria-label="Vault operation">` +
      Object.entries(MODES).map(([m, label]) => `<button type="button" aria-pressed="${S.mode === m}" data-mode="${m}">${label}</button>`).join("") +
      `</div>`
    );
  }
  function walletButton(label, busy, extra = "") {
    if (!wallet.address) return `<button type="button" class="vault-primary" data-wallet-connect="">Connect Wallet <span aria-hidden="true">↗</span></button>`;
    return `<button type="submit" class="vault-primary"${disabled(busy || !live() || !!S.op)}${extra}>${esc(label)}</button>`;
  }
  function depositHtml() {
    const d = S.dep;
    const target = depTarget();
    const token = d.asset !== "eth";
    const custom = d.asset === "token";
    const info = d.info;
    let tokenLine = "";
    if (token && info?.error) tokenLine = `<span class="vault-error">${esc(info.error)}</span>`;
    else if (token && info?.meta)
      tokenLine = esc(
        `${info.meta.symbol}${info.meta.name ? ` (${info.meta.name})` : ""} · ${info.meta.raw ? "no decimals(): amounts are in base units" : `${info.meta.decimals} decimals`}` +
          (info.balance != null ? ` · wallet holds ${fmtAsset(info.balance, info.meta)}` : ""),
      );
    else if (token && info?.loading) tokenLine = "Reading the token…";
    const walletBal = !wallet.address ? "Connect a wallet to deposit." : token ? "" : S.walletEth != null ? `Wallet balance: ${fmtEth(S.walletEth)}` : "";
    const symbol = token ? info?.meta?.symbol || "tokens" : CURRENCY;
    const label = token ? `Approve and deposit ${symbol}` : `Deposit ${CURRENCY}`;
    // The Identity page records an export (or a restore from a file) per key in this browser.
    let backedUp = true;
    if (target === "mine" && S.key)
      try {
        backedUp = !!localStorage.getItem(`veriq-identity-exported:${S.key.address}`);
      } catch {}
    return (
      `<form class="vault-operation-form" data-form="deposit" novalidate${d.busy && d.routed ? " inert" : ""}>` +
      `<fieldset class="vault-choice"><legend>Deposit to</legend>` +
      `<label><input type="radio" name="target" value="mine"${target === "mine" ? " checked" : ""}${disabled(!S.key)}> My vault${S.key ? "" : " (unlock first)"}</label>` +
      `<label><input type="radio" name="target" value="other"${target === "other" ? " checked" : ""}> Another vault</label></fieldset>` +
      `<label${hidden(target !== "other")}>Vault identity address<input name="other" value="${esc(d.other)}" placeholder="veriq:v1:ml-dsa-44:…" autocomplete="off" spellcheck="false"></label>` +
      `<fieldset class="vault-choice"><legend>Asset</legend>` +
      `<label><input type="radio" name="asset" value="eth"${token ? "" : " checked"}> ${esc(CURRENCY)}</label>` +
      (VERIQ ? `<label><input type="radio" name="asset" value="veriq"${d.asset === "veriq" ? " checked" : ""}> ${esc(TICKER)}</label>` : "") +
      (USDG ? `<label><input type="radio" name="asset" value="usdg"${d.asset === "usdg" ? " checked" : ""}> USDG</label>` : "") +
      `<label><input type="radio" name="asset" value="token"${custom ? " checked" : ""}> Other ERC-20 token</label></fieldset>` +
      `<label${hidden(!custom)}>Token contract<input name="token" value="${esc(d.token)}" placeholder="0x…" autocomplete="off" spellcheck="false"></label>` +
      `<p class="vault-muted vault-hint"${hidden(!tokenLine)}>${tokenLine}</p>` +
      `<label>Amount<input name="amount" value="${esc(d.amount)}" inputmode="decimal" placeholder="0.0" autocomplete="off"></label>` +
      `<p class="vault-muted vault-hint"${hidden(!walletBal)}>${esc(walletBal)}</p>` +
      `<p class="vault-muted"${hidden(!token)}>Token deposits take two transactions: an approval, then the deposit. The vault credits what it actually receives.</p>` +
      (backedUp
        ? ""
        : `<p class="vault-warning" role="note"><strong>No backup recorded.</strong> This browser has no record of an exported backup for this key. Only this key can withdraw from your vault: <a href="/identity/">export an encrypted backup on the Identity page</a> before you deposit.</p>`) +
      `<div class="vault-actions">${walletButton(d.busy ? "Depositing…" : label, d.busy)}` +
      (USDG && depositToken() === USDG && wallet.address
        ? `<button type="button" data-action="fund-usdg"${disabled(!live() || !!S.op)}>Fund from another chain</button>`
        : "") +
      `</div>` +
      flowHtml(d) +
      `</form>`
    );
  }
  function withdrawHtml() {
    const w = S.wd;
    if (!S.key) return `<div class="vault-empty"><h3>Unlock to withdraw</h3><p class="vault-muted">A withdrawal needs your ML-DSA-44 key. Unlock your identity above: it is signed in the Veriq signer, a separate frame this page cannot read.</p></div>`;
    if (!live())
      return `<div class="vault-empty"><h3>Withdrawals are off</h3><p class="vault-muted">The vault contract is not deployed yet.</p><a class="vault-button-link" href="/deploy/">Deploy the contracts →</a></div>`;
    const tokens = S.mine.tokens;
    const options = [
      `<option value="eth"${w.asset === "eth" ? " selected" : ""}>${esc(CURRENCY)}${S.mine.eth != null ? ` · ${esc(fmtUnits(S.mine.eth, 18))} in vault` : ""}</option>`,
      ...tokens.map((t) => `<option value="${t.address}"${w.asset === t.address ? " selected" : ""}>${esc(t.symbol)} · ${esc(fmtUnits(t.balance, t.decimals))} in vault</option>`),
      `<option value="custom"${w.asset === "custom" ? " selected" : ""}>Other token…</option>`,
    ].join("");
    const custom = w.asset === "custom";
    const info = w.info;
    let tokenLine = "";
    if (custom && info?.error) tokenLine = `<span class="vault-error">${esc(info.error)}</span>`;
    else if (custom && info?.meta) tokenLine = esc(`${info.meta.symbol} · ${info.meta.raw ? "amounts in base units" : `${info.meta.decimals} decimals`} · vault holds ${info.balance != null ? fmtAsset(info.balance, info.meta) : "…"}`);
    const busy = w.busy || !!S.op;
    return (
      `<form class="vault-operation-form" data-form="withdraw" novalidate>` +
      `<label>Asset<select name="asset">${options}</select></label>` +
      `<label${hidden(!custom)}>Token contract<input name="token" value="${esc(w.token)}" placeholder="0x…" autocomplete="off" spellcheck="false"></label>` +
      `<p class="vault-muted vault-hint"${hidden(!tokenLine)}>${tokenLine}</p>` +
      `<label>Recipient<input name="to" value="${esc(w.to)}" placeholder="${esc(wallet.address || "0x…")}" autocomplete="off" spellcheck="false"></label>` +
      `<label>Amount<span class="vault-amount"><input name="amount" value="${esc(w.amount)}" inputmode="decimal" placeholder="0.0" autocomplete="off"><button type="button" data-action="max">Max</button></span></label>` +
      facts([
        ["Expires", "15 minutes after signing"],
        ["Signed fields", "Asset, recipient, amount, nonce, expiry"],
        ["Gas", wallet.address ? `Paid by ${addrLink(wallet.address, false)}` : "Paid by whoever submits"],
      ]) +
      `<p class="vault-note">Your key signs in the Veriq signer, which shows the asset, amount and recipient before you click Sign. The connected wallet only submits the transaction and pays the gas. It cannot change what was signed.</p>` +
      `<div class="vault-actions">` +
      (wallet.address ? `<button type="submit" class="vault-primary"${disabled(busy)}>${w.busy && w.steps.length === 5 ? "Withdrawing…" : "Sign and withdraw"}</button>` : `<button type="button" class="vault-primary" data-wallet-connect="">Connect wallet to submit</button>`) +
      `<button type="button" data-action="sign-copy"${disabled(busy)}>Copy signed withdrawal</button></div>` +
      flowHtml(w) +
      `<div class="vault-signed"${hidden(!w.signed)}><label>Signed withdrawal (JSON)<textarea readonly rows="5" spellcheck="false" data-signed>${esc(w.signed)}</textarea></label>` +
      `<div class="vault-actions"><button type="button" data-action="copy-signed">Copy again</button><span class="vault-muted" role="status">${esc(w.copied)}</span></div></div>` +
      `</form>`
    );
  }

  const fmtDate = (sec) => window.Site.when(sec * 1000, "date");
  const lockLabel = (d) => (d % 365 === 0 ? `${d / 365} year${d === 365 ? "" : "s"}` : `${d} days`);
  function bondListHtml() {
    const b = S.bonds;
    const r = S.rel;
    const meta = knownMeta(VERIQ);
    const now = b.now || nowSec();
    const head = `<div class="vault-bond-head"><h3>Your bonds</h3><button type="button" data-action="bond-refresh"${disabled(b.loading)}>${b.loading ? "Reading…" : "Refresh"}</button></div>`;
    if (b.error) return head + `<p class="vault-error" role="alert">${esc(b.error)}</p>`;
    if (!b.lists.size) return head + `<p class="vault-muted">${b.loading ? "Reading bonds…" : S.account || S.key ? "No bonds yet." : "Connect a wallet to see its identity's bonds."}</p>`;
    let releasable = false;
    const groups = [...b.lists.entries()].map(([identity, sum]) => {
      const mine = S.key?.id === identity;
      const label = identity === S.reg.identity ? "Registered identity" : mine ? "Unlocked key (not the registered identity)" : "Earlier identity of this wallet";
      // Releasable bonds first, then locked ones by unlock time, then released ones, newest first.
      const rank = (x) => (x.released ? 2 : x.unlockAt <= now ? 0 : 1);
      const sorted = [...sum.bonds].sort((x, y) => rank(x) - rank(y) || (rank(x) === 1 ? x.unlockAt - y.unlockAt : y.id - x.id));
      const items = sorted.slice(0, BOND_ROWS);
      const more = sorted.length > items.length ? `<p class="vault-muted">Showing ${items.length} of ${sorted.length} bonds: unlocked ones first.</p>` : "";
      const rows = items.length
        ? `<ol class="vault-bonds">${items
            .map((x) => {
              const open = !x.released && x.unlockAt <= now;
              if (open && mine) releasable = true;
              const status = x.released ? "Released" : open ? "Unlocked" : `Locked until ${fmtDate(x.unlockAt)}`;
              const action = open
                ? mine
                  ? `<button type="button" data-action="release" data-id="${x.id}"${disabled(!!S.op)}>${r.busy && r.id === x.id ? "Releasing…" : "Sign and release"}</button>`
                  : `<span class="vault-muted">Unlock its key to release</span>`
                : "";
              return `<li data-state="${x.released ? "released" : open ? "open" : "locked"}"><span class="vault-event-kind">Bond #${x.id}</span><strong>${esc(fmtAsset(x.amount, meta))}</strong><time datetime="${new Date(x.unlockAt * 1000).toISOString()}" title="${esc(fmtTime(x.unlockAt))}">${esc(status)}</time>${action}</li>`;
            })
            .join("")}</ol>${more}`
        : `<p class="vault-muted">No bonds under this identity.</p>`;
      return (
        `<div class="vault-bond-group"><p class="vault-muted"><span>${esc(label)}</span> <code title="${esc(V.identityFromId(identity))}">${esc(short(V.identityFromId(identity), 24))}</code></p>` +
        facts([
          ["Locked", esc(fmtAsset(sum.locked, meta))],
          ["Unlocked, not released", esc(fmtAsset(sum.unlocked, meta))],
          ["Next unlock", sum.nextUnlock ? esc(fmtTime(sum.nextUnlock)) : "None"],
        ]) +
        rows +
        `</div>`
      );
    });
    const toField = releasable
      ? `<label class="vault-field">Release to<input name="to" value="${esc(r.to)}" placeholder="${esc(wallet.address || "0x…")}" autocomplete="off" spellcheck="false"></label>` +
        `<p class="vault-note">Your key signs the release in the Veriq signer: bond number, recipient and a 15-minute expiry, shown there before you click Sign. The connected wallet only submits it and pays the gas.</p>`
      : "";
    return head + `<form class="vault-bond-list" data-form="release" novalidate>${groups.join("")}${toField}${flowHtml(r)}</form>`;
  }
  function bondHtml() {
    if (EVM.testnet || !VERIQ)
      return `<div class="vault-empty"><h3>Bonds are on ${esc(MAINNET_NAME)}</h3><p class="vault-muted">A bond locks ${esc(TICKER)}, the project token on ${esc(MAINNET_NAME)}. ${EVM.testnet ? `Switch the network back to ${esc(MAINNET_NAME)} in the menu to use it.` : "The token contract is not published yet."}</p></div>`;
    const st = S.bond.state;
    if (st === "off" || st === "missing")
      return `<div class="vault-empty"><h3>Token bond not deployed yet</h3><p class="vault-muted">The bond contract has no code on ${esc(EVM.name)} yet. Anyone can deploy it at its fixed address from the Deploy page. Until then, ${esc(TICKER)} works in the vault as a deposit.</p><a class="vault-button-link" href="/deploy/">Deploy the contracts →</a></div>`;
    if (st === "checking") return `<p class="vault-muted">Reading the token bond contract on ${esc(EVM.name)}…</p>`;
    if (st === "error")
      return `<div class="vault-empty"><h3>Bond contract unavailable</h3><p class="vault-error" role="alert">${esc(S.bond.error || "The bond contract could not be read.")}</p><div class="vault-actions"><button type="button" data-action="bond-recheck">Try again</button></div></div>`;
    const f = S.bf;
    const meta = knownMeta(VERIQ);
    const intro =
      `<p class="vault-muted">Lock ${esc(TICKER)} under your registered identity until a date you choose. Nobody can move it before then, you included. After it, only an ML-DSA-44 signature from that identity's key releases it. A bond pays no yield or rewards, and the bond contract has no owner or admin.</p>` +
      facts([
        ["Bond contract", addrLink(BOND, false)],
        ["Bonded, not yet released", S.bond.total != null ? esc(fmtAsset(S.bond.total, meta)) : "Loading…"],
      ]);
    let form;
    if (!wallet.address) form = `<div class="vault-actions"><button type="button" class="vault-primary" data-wallet-connect="">Connect Wallet <span aria-hidden="true">↗</span></button></div>`;
    else if (S.reg.error) form = `<p class="vault-error" role="alert">${esc(S.reg.error)}</p><div class="vault-actions"><button type="button" data-action="bond-refresh">Try again</button></div>`;
    else if (S.reg.loading || S.reg.account !== S.account) form = `<p class="vault-muted">Reading the identity registered for this wallet…</p>`;
    else if (!S.reg.identity)
      form = `<div class="vault-empty"><h3>Register an identity first</h3><p class="vault-muted">A bond belongs to the identity registered for the wallet that makes it. This wallet has none on ${esc(EVM.name)}.</p><a class="vault-button-link" href="/identity/">Open Identity →</a></div>`;
    else {
      const days = Number(f.days) || 90;
      const address = V.identityFromId(S.reg.identity);
      form =
        `<form class="vault-operation-form" data-form="bond" novalidate>` +
        facts([
          ["Bonds go to", `<code title="${esc(address)}">${esc(short(address, 24))}</code>`],
          ["Wallet holds", S.bonds.balance != null ? esc(fmtAsset(S.bonds.balance, meta)) : "Loading…"],
        ]) +
        `<label>Amount (${esc(TICKER)})<span class="vault-amount"><input name="amount" value="${esc(f.amount)}" inputmode="decimal" placeholder="0.0" autocomplete="off"><button type="button" data-action="bond-max"${disabled(!S.bonds.balance)}>Max</button></span></label>` +
        `<fieldset class="vault-choice"><legend>Lock for</legend>${BOND_DAYS.map((d) => `<label><input type="radio" name="days" value="${d}"${d === days ? " checked" : ""}> ${lockLabel(d)}</label>`).join("")}</fieldset>` +
        `<p class="vault-muted vault-hint">Unlocks around ${esc(fmtDate(nowSec() + days * DAY))}. At least 1 ${esc(TICKER)} per bond. A bond cannot be released early, extended or cancelled.</p>` +
        `<p class="vault-warning" role="note"><strong>Only this identity's key can release it.</strong> Keep its encrypted backup: if the key is lost, the bond stays locked for good. Rotating or revoking the identity does not move a bond: it still needs the key it was made under.</p>` +
        `<p class="vault-muted"${hidden(!f.amount)}>Bonding takes two transactions the first time: an approval, then the bond.</p>` +
        `<div class="vault-actions"><button type="submit" class="vault-primary"${disabled(f.busy || !!S.op)}>${f.busy ? "Bonding…" : `Approve and bond ${esc(TICKER)}`}</button></div>` +
        flowHtml(f) +
        `</form>`;
    }
    return intro + form + bondListHtml();
  }

  function relayHtml() {
    const r = S.relay;
    const c = r.check;
    let summary = "";
    let issue = "";
    if (c?.error) issue = c.error;
    else if (c?.parsed) {
      const p = c.parsed;
      const meta = c.meta;
      const left = p.expiresAt - nowSec();
      summary = facts([
        ["Vault", `<code title="${esc(p.identity)}">${esc(short(V.identityFromId(p.identity), 24))}</code>`],
        ["Sends", esc(fmtAsset(p.amount, meta))],
        ["Recipient", addrLink(p.to, false)],
        ["Expires", esc(`${fmtClock(p.expiresAt)}${left > 0 ? ` (in ${Math.ceil(left / 60)} min)` : " (expired)"}`)],
        ["Nonce", esc(c.loading ? `${p.nonce} (checking…)` : c.nonce != null ? `${p.nonce} (vault is at ${c.nonce})` : String(p.nonce))],
        ["Signature", "Valid ML-DSA-44, checked here"],
      ]);
      issue = c.issue || "";
    }
    const ready = !!(c?.parsed && !c.loading && !c.issue);
    const busy = r.busy || !!S.op;
    const button = !wallet.address
      ? `<button type="button" class="vault-primary" data-wallet-connect="">Connect Wallet <span aria-hidden="true">↗</span></button>`
      : `<button type="button" class="vault-primary" data-action="relay"${disabled(!ready || busy)}>${r.busy ? "Submitting…" : "Submit withdrawal"}</button>`;
    return (
      `<div class="vault-panel-head"><h2 id="vault-relay-title">Submit a signed withdrawal</h2><span class="vault-muted">Any wallet</span></div>` +
      `<div class="vault-panel-body"><p class="vault-muted">Paste a signed withdrawal. The connected wallet pays the gas. It cannot change the recipient, asset or amount.</p>` +
      `<label class="vault-field">Signed withdrawal (JSON)<textarea name="relay" rows="3" spellcheck="false" autocomplete="off" placeholder='{"type": "veriq.withdrawal", …}'>${esc(r.text)}</textarea></label>` +
      `<p class="vault-muted vault-hint"${hidden(!c?.pending)}>Checking the signature…</p>` +
      `<div class="vault-relay-summary"${hidden(!summary)}>${summary}</div>` +
      `<p class="vault-error" role="alert"${hidden(!issue)}>${esc(issue)}</p>` +
      `<div class="vault-actions">${button}<button type="button" data-action="relay-clear"${disabled(!r.text || r.busy)}>Clear</button></div>` +
      flowHtml(r) +
      `</div>`
    );
  }

  function activityHtml() {
    const l = S.log;
    let body;
    if (!S.key) body = `<p class="vault-muted">Unlock your identity to see its deposits and withdrawals.</p>`;
    else if (!live()) body = `<p class="vault-muted">Activity appears once the vault contract is deployed.</p>`;
    else if (l.error) body = `<p class="vault-error" role="alert">${esc(l.error)}</p>`;
    else if (!l.items) body = `<p class="vault-muted">Reading vault events…</p>`;
    else if (!l.items.length) body = `<p class="vault-muted">No deposits or withdrawals yet.</p>`;
    else {
      const shown = l.items.slice(0, ACTIVITY_LIMIT);
      body =
        `<ol class="vault-events">` +
        shown
          .map((e) => {
            const meta = knownMeta(e.asset);
            const t = blockTimes.get(e.block);
            const dep = e.kind === "deposit";
            return (
              `<li data-kind="${e.kind}"><span class="vault-event-kind">${dep ? "Deposit" : `Withdrawal #${e.nonce}`}</span>` +
              `<strong>${dep ? "+" : "−"}${esc(fmtAsset(e.amount, meta))}</strong>` +
              `<span>${dep ? "from" : "to"} ${addrLink(e.party, false)}</span>` +
              `<time${t ? ` datetime="${new Date(t * 1000).toISOString()}"` : ""}>${t ? esc(fmtTime(t)) : `Block ${e.block}`}</time>` +
              `${txLink(e.hash, "Tx ↗")}</li>`
            );
          })
          .join("") +
        `</ol>` +
        (l.items.length > shown.length ? `<p class="vault-muted">Showing the latest ${shown.length} of ${l.items.length} events.</p>` : "");
    }
    const head = `<div class="vault-panel-head"><h2 id="vault-activity">Vault activity</h2>${S.key && live() ? `<button type="button" data-action="refresh"${disabled(l.loading)}>${l.loading ? "Reading…" : "Refresh"}</button>` : ""}</div>`;
    return `${head}<div class="vault-panel-body">${body}</div>`;
  }

  function protectionHtml() {
    return (
      facts([
        ["Signature check", "ML-DSA-44 (FIPS 204), on-chain"],
        ["Verifier", VERIFIER ? addrLink(VERIFIER, false) : "Not published yet"],
        ["Withdrawal nonce", S.key ? (live() ? (S.mine.nonce != null ? String(S.mine.nonce) : "Loading…") : "Not deployed") : "Unlock to read"],
        ["Upgrade authority", "None"],
        ["Owner or admin", "None"],
        ["Supported assets", "ETH and standard ERC-20"],
        ["Signature window", "15 minutes (contract limit: 1 day)"],
        ["Identity key", "Encrypted on this device, unlocked only in the Veriq signer"],
      ]) + `<a href="/docs/vault/">Read the Vault documentation →</a>`
    );
  }

  function costsHtml() {
    const price = S.chain.gasPrice;
    const live_ = S.gas.used ?? S.gas.estimate;
    const gas = live_ ?? (MEASURED.withdraw ? BigInt(MEASURED.withdraw) : null);
    const gasText = S.gas.used
      ? `${num(S.gas.used)} (last withdrawal sent here)`
      : S.gas.estimate
        ? `${num(S.gas.estimate)} (estimated now)`
        : MEASURED.withdraw
          ? `≈ ${num(MEASURED.withdraw)} (measured on a test chain)`
          : "Estimated when you sign";
    return (
      facts([
        ["Withdrawal gas", esc(gasText)],
        ["Gas price", price != null ? esc(`${V ? V.formatUnits(price, 9, 4) : "?"} gwei`) : "Unavailable"],
        ["Withdrawal fee", gas != null && price != null ? esc(`≈ ${fmtEth(gas * price)}`) : "Unavailable"],
        ["Deposit gas", esc(`≈ ${num(MEASURED.depositEth[0])} to ${num(MEASURED.depositEth[1])} (${CURRENCY}), ≈ ${num(MEASURED.depositToken)} (token)`)],
        ...(BOND_READY && !EVM.testnet ? [["Bond gas", esc(`≈ ${num(MEASURED.bond)} (bond), ≈ ${num(MEASURED.release)} (release)`)]] : []),
        ["Paid by", "The account that submits"],
      ]) + `<p>Any account can submit a signed withdrawal and pay the gas. It cannot change the asset, recipient or amount. Most of the gas goes to verifying the 2,420-byte signature.</p>`
    );
  }

  const el = {
    fact: main.querySelector('[data-fact="status"]'),
    contract: main.querySelector(".vault-contract"),
    session: main.querySelector(".vault-session"),
    mine: main.querySelector(".vault-mine"),
    opsHead: main.querySelector(".vault-ops .vault-panel-head"),
    relay: main.querySelector(".vault-relay"),
    log: main.querySelector(".vault-log"),
    protection: main.querySelector(".vault-protection .vault-panel-body"),
    costs: main.querySelector(".vault-costs .vault-panel-body"),
  };
  let renderedMode = null;
  function update() {
    if (el.fact) el.fact.textContent = STATUS_TEXT[S.chain.state];
    if (el.contract) morph(el.contract, contractHtml());
    if (el.session) morph(el.session, sessionHtml());
    if (el.mine) morph(el.mine, mineHtml());
    if (el.opsHead) morph(el.opsHead, opsHeadHtml());
    const body = main.querySelector(".vault-ops .vault-operation");
    if (body) {
      const html = S.mode === "deposit" ? depositHtml() : S.mode === "withdraw" ? withdrawHtml() : bondHtml();
      if (renderedMode !== S.mode) {
        // A new element replays the entry animation.
        const next = document.createElement("div");
        next.className = "vault-panel-body vault-operation";
        next.innerHTML = html;
        body.replaceWith(next);
        renderedMode = S.mode;
      } else morph(body, html);
    }
    if (el.relay) morph(el.relay, relayHtml());
    if (el.log) morph(el.log, activityHtml());
    if (el.protection) morph(el.protection, protectionHtml());
    if (el.costs) morph(el.costs, costsHtml());
    syncFields();
  }
  // morph() patches attributes, which no longer move a field the user has edited. Fields mirror
  // the state on every input event, so pushing the state back only changes what the code reset.
  const FIELDS = {
    deposit: { other: () => S.dep.other, token: () => S.dep.token, amount: () => S.dep.amount, target: depTarget, asset: () => S.dep.asset },
    withdraw: { token: () => S.wd.token, to: () => S.wd.to, amount: () => S.wd.amount, asset: () => S.wd.asset },
    bond: { amount: () => S.bf.amount, days: () => S.bf.days },
    release: { to: () => S.rel.to },
  };
  function syncFields() {
    for (const [form, fields] of Object.entries(FIELDS)) {
      main.querySelectorAll(`form[data-form="${form}"] [name]`).forEach((f) => {
        const get = fields[f.name];
        if (!get) return;
        const want = String(get() ?? "");
        if (f.type === "radio") f.checked = f.value === want;
        else if (f.tagName === "SELECT") {
          if (f.value !== want && [...f.options].some((o) => o.value === want)) f.value = want;
        } else if (f.value !== want) f.value = want;
      });
    }
    const relayArea = main.querySelector('textarea[name="relay"]');
    if (relayArea && relayArea.value !== S.relay.text) relayArea.value = S.relay.text;
  }

  /* ---------- Token lookups for the forms ---------- */
  let depTokenSeq = 0;
  function lookupDepositToken() {
    const seq = ++depTokenSeq;
    const d = S.dep;
    const token = depositToken();
    if (d.asset === "eth" || !token) {
      d.info = d.token.trim() && d.asset === "token" ? { error: "Enter 0x followed by 40 hexadecimal characters." } : null;
      return update();
    }
    d.info = { loading: true };
    update();
    tokenMeta(token)
      .then(async (meta) => {
        const balance = wallet.address ? await V.erc20.balanceOf(token, wallet.address).catch(() => null) : null;
        if (seq === depTokenSeq) d.info = { meta, balance };
      })
      .catch((err) => {
        if (seq === depTokenSeq) d.info = { error: rpcMessage(err) };
      })
      .finally(update);
  }
  let wdTokenSeq = 0;
  function lookupWithdrawToken() {
    const seq = ++wdTokenSeq;
    const w = S.wd;
    const token = validAddress(w.token);
    if (w.asset !== "custom" || !token || !S.key) {
      w.info = w.token.trim() && w.asset === "custom" ? { error: "Enter 0x followed by 40 hexadecimal characters." } : null;
      return update();
    }
    w.info = { loading: true };
    update();
    const id = S.key.id;
    tokenMeta(token)
      .then(async (meta) => {
        const balance = await V.vault.balanceOf(id, token).catch(() => null);
        if (seq === wdTokenSeq) w.info = { meta, balance };
      })
      .catch((err) => {
        if (seq === wdTokenSeq) w.info = { error: rpcMessage(err) };
      })
      .finally(update);
  }
  const debounce = (fn, ms) => {
    let t = 0;
    return () => {
      clearTimeout(t);
      t = setTimeout(fn, ms);
    };
  };
  const lookupDepositSoon = debounce(lookupDepositToken, 350);
  const lookupWithdrawSoon = debounce(lookupWithdrawToken, 350);

  async function setMax() {
    const w = S.wd;
    const asset = withdrawAsset();
    if (!S.key || !asset) return;
    try {
      const meta = await tokenMeta(asset);
      const balance = await V.vault.balanceOf(S.key.id, asset);
      w.amount = plainUnits(balance, meta.decimals);
      w.error = "";
    } catch (err) {
      w.error = rpcMessage(err);
    }
    update();
  }

  /* ---------- Events ---------- */
  main.addEventListener("click", async (e) => {
    const mode = e.target.closest("[data-mode]")?.dataset.mode;
    if (mode && mode !== S.mode && MODES[mode]) {
      if (S.dep.busy && S.dep.routed) return;
      S.mode = mode;
      if (mode === "bond") refreshBonds();
      return update();
    }
    const button = e.target.closest("[data-action]");
    const action = button?.dataset.action;
    if (!action) return;
    if (action === "recheck") checkChain();
    else if (action === "lock") lock("");
    else if (action === "unlock") unlock();
    else if (action === "switch") wallet.ensureChain().catch((err) => ((S.notice = err.message), update()));
    else if (action === "refresh") refreshAll();
    else if (action === "fund-usdg") deposit(true);
    else if (action === "max") setMax();
    else if (action === "sign-copy") withdraw(false);
    else if (action === "copy-signed") {
      const ok = await copyText(S.wd.signed);
      if (!ok) main.querySelector("[data-signed]")?.select();
      S.wd.copied = ok ? "Copied." : "Select the text and copy it.";
      update();
    } else if (action === "relay") relay();
    else if (action === "bond-recheck") checkBond();
    else if (action === "bond-refresh") refreshBonds();
    else if (action === "release") bondRelease(Number(button.dataset.id));
    else if (action === "bond-max") {
      if (S.bonds.balance != null) S.bf.amount = plainUnits(S.bonds.balance, knownMeta(VERIQ).decimals);
      update();
    }
    else if (action === "relay-clear") {
      S.relay.text = "";
      S.relay.check = null;
      S.relay.error = "";
      S.relay.result = null;
      S.relay.steps = [];
      relaySeq++;
      update();
    }
  });
  main.addEventListener("submit", (e) => {
    const form = e.target.closest("form[data-form]");
    if (!form) return;
    e.preventDefault();
    if (form.dataset.form === "deposit") deposit();
    else if (form.dataset.form === "withdraw") withdraw(true);
    else if (form.dataset.form === "bond") bondCreate();
  });
  main.addEventListener("input", (e) => {
    const t = e.target;
    const form = t.closest("form[data-form]")?.dataset.form;
    if (t.name === "relay") {
      S.relay.text = t.value;
      S.relay.check = t.value.trim() ? { parsed: null, pending: true } : null;
      relaySeq++;
      if (!S.relay.busy) Object.assign(S.relay, { error: "", result: null, steps: [] });
      clearTimeout(relayTimer);
      relayTimer = setTimeout(checkRelay, 250);
      return update();
    }
    if (form === "deposit") {
      if (S.dep.busy && S.dep.routed) return;
      if (t.name === "target") S.dep.target = t.value;
      else if (t.name === "asset") {
        S.dep.asset = t.value;
        lookupDepositToken();
      } else if (t.name === "other") S.dep.other = t.value;
      else if (t.name === "token") {
        S.dep.token = t.value;
        lookupDepositSoon();
      } else if (t.name === "amount") S.dep.amount = t.value;
      if (!S.dep.busy) S.dep.error = "";
      update();
    } else if (form === "withdraw") {
      if (t.name === "asset") {
        S.wd.asset = t.value;
        S.wd.amount = "";
        lookupWithdrawToken();
      } else if (t.name === "token") {
        S.wd.token = t.value;
        lookupWithdrawSoon();
      } else if (t.name === "to") S.wd.to = t.value;
      else if (t.name === "amount") S.wd.amount = t.value;
      if (!S.wd.busy) S.wd.error = "";
      update();
    } else if (form === "bond") {
      if (t.name === "amount") S.bf.amount = t.value;
      else if (t.name === "days") S.bf.days = t.value;
      if (!S.bf.busy) S.bf.error = "";
      update();
    } else if (form === "release") {
      if (t.name === "to") S.rel.to = t.value;
      if (!S.rel.busy) S.rel.error = "";
      update();
    }
  });
  /* ---------- Wallet connection ---------- */
  function onWallet() {
    const account = wallet.address || null;
    if (account !== S.account) {
      const previous = S.account;
      if (S.key || S.unlock.busy) lock("");
      S.account = account;
      S.backup = null;
      S.storage = account ? "loading" : "idle";
      S.storageError = "";
      S.unlock.error = "";
      S.unlock.stage = "";
      S.walletEth = null;
      if (!S.wd.to || S.wd.to === previous) S.wd.to = account || "";
      for (const f of [S.dep, S.wd, S.relay]) if (!f.busy) Object.assign(f, { steps: [], at: -1, failed: false, error: "", note: "", result: null });
      if (account) {
        loadBackup();
        refreshWallet();
      }
      if (S.dep.asset !== "eth") lookupDepositToken();
      S.reg = { account: null, loading: false, error: "", identity: null };
      S.bonds.balance = null;
      S.bonds.funded = [];
      S.bonds.lists = new Map();
      for (const f of [S.bf, S.rel]) if (!f.busy) Object.assign(f, { steps: [], at: -1, failed: false, error: "", note: "", result: null });
      if (!S.rel.to || S.rel.to === previous) S.rel.to = account || "";
      refreshBonds();
    }
    update();
  }
  wallet.on(onWallet);
  window.addEventListener("pagehide", () => lock(""));

  // Links can open a tab or preselect the token: ?mode=bond, ?mode=withdraw, ?asset=veriq.
  const params = new URLSearchParams(Site.search());
  const askedMode = params.get("mode");
  if (askedMode && Object.prototype.hasOwnProperty.call(MODES, askedMode)) S.mode = askedMode;
  if (params.get("asset") === "veriq" && VERIQ) S.dep.asset = "veriq";

  onWallet();
  checkChain();
  checkBond();
  if (S.dep.asset === "veriq") lookupDepositToken();
})();
