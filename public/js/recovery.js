/* Recovery vault (/recovery): the page for VeriqRecovery, a vault held by three ML-DSA-44 keys where any two
   sign to move ETH or ERC-20 tokens out, or to replace one of the three keys.
   - Make a key: a key file (encrypted with a passphrase typed in the signer frame) or a paper key (written down
     from the signer frame). The page gets only the identity and, for a key file, the encrypted file.
   - Open a vault for three identities, show one (keys, balances, action count), deposit ETH or tokens.
   - Move funds or replace a key: the page fixes the request (with the vault's action count and an expiry from
     chain time), then each key signs it once in the signer frame. After each signature the page checks the
     digest, the ML-DSA-44 signature and that the public key is one of the vault's keys. One signature: sign with
     another key here, or share the request as a file or text. Two: any connected wallet sends it and pays gas.
   - Open a shared request: every field is checked, the digest is computed again here, and each signature is
     verified against the vault's current keys; a request whose action count or expiry has passed is flagged.
   Chain reads go through Site.rpc, transactions through the connected wallet (Site.wallet). Passphrases, paper
   keys, seeds and secret keys exist only inside the signer frame (V.signer), never in this page. */
(() => {
  "use strict";
  const Site = window.Site;
  const V = window.Veriq;
  const main = document.querySelector("main.recovery-page");
  if (!main || !Site) return;
  const { esc, wallet, validAddress, explorerUrl } = Site;
  const EVM = Site.EVM;
  const SITE = window.SITE || {};
  const CURRENCY = EVM.currency || "ETH";
  const ETH = "0x0000000000000000000000000000000000000000";
  const ZERO_ID = "0x" + "0".repeat(64);
  const CHAIN_ID = Number(EVM.chainId);
  const RECOVERY = V?.recovery?.address ? String(V.recovery.address).toLowerCase() : null;
  const VERIFIER = V?.deployments?.contracts?.verifier?.address ? String(V.deployments.contracts.verifier.address).toLowerCase() : null;
  const MAX_WINDOW = V?.recovery?.MAX_WINDOW || 7 * 86400;
  // The project token is on mainnet only.
  const TICKER = `$${String(SITE.token?.ticker || "VERIQ").replace(/^\$/, "")}`;
  const VERIQ = !EVM.testnet ? validAddress(SITE.ca) : null;
  const MAINNET_NAME = Site.NETWORKS?.mainnet?.name || "Robinhood Chain";
  const REQUEST_TYPE = "veriq-recovery-request";
  const MAX_REQUEST = 32 * 1024;
  const RECENT_KEY = `veriq-recovery-recent:${CHAIN_ID}`;
  const WINDOWS = [
    [3600, "1 hour"],
    [6 * 3600, "6 hours"],
    [86400, "24 hours"],
    [3 * 86400, "3 days"],
    [7 * 86400, "7 days"],
  ];
  const DEFAULT_WINDOW = 86400;

  const $ = (k) => main.querySelector(`[data-rc="${k}"]`);
  const $$ = (k) => [...main.querySelectorAll(`[data-rc="${k}"]`)];
  const form = (name) => main.querySelector(`form[data-form="${name}"]`);
  const field = (formName, name) => form(formName)?.elements.namedItem(name);
  const radio = (scope, name) => scope.querySelector(`input[name="${name}"]:checked`)?.value ?? null;

  /* ---------- Small helpers ---------- */
  const short = (v, head = 6, tail = 4) => (v && v.length > head + tail + 3 ? `${v.slice(0, head + 2)}…${v.slice(-tail)}` : v || "");
  const keyName = (i) => `Key ${Number(i) + 1}`;
  const ext = (url, text, title = "") => `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer"${title ? ` title="${esc(title)}"` : ""}>${text}</a>`;
  const addrLink = (a) => ext(explorerUrl("address", a), esc(short(a)), a);
  const txLink = (h) => ext(explorerUrl("tx", h), "View transaction ↗", h);
  const fmtUnits = (v, d) => V.formatUnits(v, d, Math.min(d, 6));
  const fmtAsset = (v, meta) => (meta.raw ? `${BigInt(v).toString()} base units of ${meta.symbol}` : `${fmtUnits(v, meta.decimals)} ${meta.symbol}`);
  const fmtTime = (sec) => Site.when(Number(sec) * 1000, "datetime");
  const facts = (rows) => `<dl class="rc-facts">${rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${v}</dd></div>`).join("")}</dl>`;
  const copyButton = (text, label = "Copy") => `<button type="button" class="rc-copy" data-copy-text="${esc(text)}" aria-label="${esc(`${label}: ${text}`)}">${esc(label)}</button>`;
  const idCode = (id) => `<code class="rc-id">${esc(id)}</code>`;
  const cancelled = (err) => err?.code === "cancelled" || err?.name === "AbortError";
  const idOfKey = (publicKey) => "0x" + V.toHex(V.commitment(publicKey));
  // An identity: 0x and 64 hexadecimal characters (or the veriq:v1:ml-dsa-44: form), lower case; null otherwise.
  function parseId(text) {
    const s = String(text || "").trim().toLowerCase();
    if (V?.IDENTITY_RE?.test(s)) return V.identityId(s);
    return /^0x[0-9a-f]{64}$/.test(s) ? s : null;
  }
  function rpcMessage(err) {
    const text = String(err?.message || err || "");
    if (/failed to fetch|networkerror|load failed|network request failed/i.test(text)) return `The ${EVM.name} RPC did not answer. Check your connection and try again.`;
    return text && text.length < 240 ? text : `The ${EVM.name} RPC returned an error.`;
  }
  const selectorOf = (sig) => "0x" + V.toHex(V.keccak(sig).subarray(0, 4));
  const REVERTS = V
    ? {
        [selectorOf("BadKeys()")]: "The contract refuses these keys: the three must be different and not zero, and a new key cannot already be one of the vault’s keys.",
        [selectorOf("AlreadyOpen()")]: "This vault is already open.",
        [selectorOf("UnknownVault()")]: "No vault with this id is open.",
        [selectorOf("BadSigners()")]: "The two signatures must come from two different keys of the vault.",
        [selectorOf("WrongKey()")]: "A public key in this request is not the vault’s key at that position.",
        [selectorOf("InvalidSignature()")]: "The contract rejected an ML-DSA-44 signature.",
        [selectorOf("Expired()")]: "This request has expired. Start a new one.",
        [selectorOf("BadWindow()")]: "This request stays valid for more than 7 days from now. The contract refuses it.",
        [selectorOf("InsufficientBalance()")]: "The vault holds less than this amount.",
        [selectorOf("TransferFailed()")]: "The recipient or the token refused the transfer.",
        [selectorOf("ZeroAmount()")]: "The amount must be above zero.",
        [selectorOf("BadRecipient()")]: "The contract refuses this recipient: not the zero address, the recovery contract or the token’s own contract.",
        [selectorOf("Reentrancy()")]: "The contract refused a nested call.",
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
  function revertError(err) {
    const data = findRevertData(err?.data);
    if (data && REVERTS[data.slice(0, 10)]) return new Error(REVERTS[data.slice(0, 10)]);
    const text = String(err?.message || "");
    if (/insufficient funds/i.test(text)) return new Error(`The connected wallet does not hold enough ${CURRENCY} for gas.`);
    if (/revert/i.test(text)) return new Error("The recovery contract would reject this transaction.");
    return new Error(rpcMessage(err));
  }
  // Every recipient the contract refuses, checked before anything is signed.
  function recipientProblem(to, asset) {
    if (/^0x0{40}$/.test(to)) return "The zero address cannot receive funds. The recovery contract refuses it, and anything sent there would be lost.";
    if (RECOVERY && to === RECOVERY) return "Send to a wallet, not to the recovery contract itself. The contract refuses it.";
    if (asset !== ETH && to === asset) return "Send to a wallet, not to the token’s own contract. The contract refuses it.";
    return "";
  }
  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }
  function download(name, text) {
    const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1e3);
  }

  /* ---------- State ---------- */
  const S = {
    chain: V ? (RECOVERY ? "checking" : "missing") : "error",
    chainError: V ? "" : "The signing library did not load. Reload the page.",
    count: null,
    total: null,
    saved: [], // identities saved in this browser: { backup, id, address, wallet }
    made: [], // keys made on this page: { kind, identity, name?, file? }
    makeNote: "",
    open: { ids: null, vault: null, state: "", problems: [], flow: "" },
    vault: null, // { id, keys, nonce, eth, veriq, token, loading, error, missing }
    token: { address: null, meta: null, error: "", loading: false },
    dep: { flow: "", error: "" },
    req: null,
    reqStatus: "",
    reqError: "",
    importError: "",
    busy: null, // the running operation, one at a time
  };
  const live = () => S.chain === "live";

  /* ---------- Token metadata ---------- */
  const ETH_META = { address: ETH, symbol: CURRENCY, decimals: 18, raw: false };
  const VERIQ_META = VERIQ ? { address: VERIQ, symbol: TICKER, decimals: 18, raw: false } : null;
  const metaCache = new Map();
  function tokenMeta(address) {
    if (address === ETH) return Promise.resolve(ETH_META);
    if (!metaCache.has(address)) {
      const p = (async () => {
        const code = await Site.rpc("eth_getCode", [address, "latest"]);
        if (!code || code === "0x") throw new Error("There is no contract at this token address.");
        const m = await V.erc20.meta(address);
        if (address === VERIQ) return { ...VERIQ_META, name: m.name ?? null };
        const raw = m.decimals == null || m.decimals > 36;
        return { address, symbol: m.symbol ? m.symbol.slice(0, 16) : short(address, 4), name: m.name ? m.name.slice(0, 40) : null, decimals: raw ? 0 : m.decimals, raw };
      })();
      p.catch(() => metaCache.delete(address));
      metaCache.set(address, p);
    }
    return metaCache.get(address);
  }
  const knownMeta = (a) => (a === ETH ? ETH_META : a === VERIQ ? VERIQ_META : { address: a, symbol: short(a, 4), decimals: 0, raw: true });
  function parseAmount(text, meta) {
    const s = String(text || "").trim();
    if (!s) throw new Error("Enter an amount.");
    const v = V.parseUnits(s, meta.decimals);
    if (v <= 0n) throw new Error("Enter an amount above zero.");
    return v;
  }

  /* ---------- Identities saved in this browser (the Identity page's encrypted backups) ---------- */
  // Reads without creating the database: a first visit leaves nothing behind.
  function savedBackups() {
    if (!window.indexedDB) return Promise.resolve([]);
    return new Promise((resolve) => {
      let req;
      try {
        req = indexedDB.open("veriq-identity-v1");
      } catch {
        return resolve([]);
      }
      req.onupgradeneeded = (e) => {
        if (e.oldVersion === 0) req.transaction.abort();
      };
      req.onerror = (e) => {
        e.preventDefault();
        resolve([]);
      };
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("encrypted-identities")) {
          db.close();
          return resolve([]);
        }
        const all = db.transaction("encrypted-identities", "readonly").objectStore("encrypted-identities").getAll();
        all.onsuccess = () => {
          db.close();
          resolve(all.result || []);
        };
        all.onerror = () => {
          db.close();
          resolve([]);
        };
      };
    });
  }
  async function loadSaved() {
    if (!V) return;
    const list = [];
    for (const value of await savedBackups()) {
      try {
        if (typeof value === "string" && value.length > 2e4) continue;
        const backup = V.identityBackup.parse(value);
        const id = idOfKey(V.fromHex(backup.identity.publicKey));
        if (!list.some((x) => x.id === id)) list.push({ backup, id, address: backup.identity.address, wallet: backup.identity.wallet });
      } catch {}
    }
    S.saved = list;
    render();
  }
  const savedLabel = (s) => `${short(s.id, 8, 6)} · wallet ${short(s.wallet)}`;

  /* ---------- Contract status ---------- */
  async function checkChain() {
    if (!V || !RECOVERY) return render();
    S.chain = "checking";
    S.chainError = "";
    render();
    try {
      if (!(await V.isDeployed(RECOVERY))) S.chain = "missing";
      else {
        S.chain = "live";
        refreshTotals();
      }
    } catch (err) {
      S.chain = "error";
      S.chainError = rpcMessage(err);
    }
    render();
    if (live()) {
      checkOpen();
      const asked = parseId(new URLSearchParams(Site.search()).get("vault"));
      if (asked && !S.vault) {
        field("find", "vault").value = asked;
        loadVault(asked);
      }
    }
  }
  function refreshTotals() {
    if (!live()) return;
    Promise.all([V.recovery.vaultCount(), V.recovery.totalHeld(ETH)])
      .then(([count, total]) => {
        S.count = count;
        S.total = total;
        render();
      })
      .catch(() => {});
  }
  // The latest block's time: the contract compares expiries with it.
  const chainNow = () => V.chainTime();

  /* ---------- Make a key ---------- */
  async function makeKey(format) {
    if (S.busy || !V) return;
    S.busy = "make";
    S.makeNote = format === "paper" ? "Write down the paper key in the signing frame." : "Choose a passphrase in the signing frame.";
    render();
    try {
      const r = await V.signer.create({ format });
      const identity = String(r?.identity || "").toLowerCase();
      if (!/^0x[0-9a-f]{64}$/.test(identity) || idOfKey(V.fromHex(r.publicKey)) !== identity) throw new Error("The signing frame returned a key that does not match its identity. Nothing was kept.");
      const item = { kind: format, identity };
      if (format === "recovery") {
        const file = V.recoveryKey.parse(JSON.stringify(r.file));
        if (file.identity !== identity) throw new Error("The key file does not match the identity the signing frame returned.");
        item.file = JSON.stringify(file, null, 2);
        item.name = `veriq-recovery-key-${identity.slice(2, 10)}.json`;
        download(item.name, item.file);
        S.makeNote = "Key file made and downloaded. Keep the file, and apart from it its passphrase. Never send either to anyone.";
      } else S.makeNote = "Paper key made. Keep the paper somewhere safe, apart from this device. Never send it, or a photo of it, to anyone.";
      S.made.unshift(item);
    } catch (err) {
      S.makeNote = cancelled(err) ? "" : err?.message || "The key was not made.";
    } finally {
      S.busy = null;
      render();
    }
  }
  // Fills the first empty identity field of "Open a vault".
  function useInVault(identity) {
    const inputs = ["k0", "k1", "k2"].map((n) => field("open", n));
    if (inputs.some((i) => parseId(i.value) === identity)) return document.getElementById("open").scrollIntoView({ block: "start" });
    const empty = inputs.find((i) => !i.value.trim()) || null;
    if (!empty) {
      S.makeNote = "The three identity fields are full. Clear one first.";
      return render();
    }
    empty.value = identity;
    checkOpen();
    empty.focus();
  }

  /* ---------- Open a vault ---------- */
  let openSeq = 0;
  let openTimer = 0;
  function readOpenIds() {
    const names = ["k0", "k1", "k2"];
    const raw = names.map((n) => field("open", n).value.trim());
    const problems = [];
    const ids = raw.map((t, i) => {
      if (!t) return null;
      const id = parseId(t);
      if (!id) problems.push(`${keyName(i)}: use 0x followed by 64 hexadecimal characters.`);
      else if (id === ZERO_ID) problems.push(`${keyName(i)} is all zeros: no key has that identity.`);
      return id;
    });
    for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) if (ids[i] && ids[i] === ids[j]) problems.push(`${keyName(i)} and ${keyName(j)} are the same identity. A vault needs three different keys.`);
    const complete = ids.every((id) => id && id !== ZERO_ID) && !problems.length;
    return { ids: complete ? ids : null, problems, empty: raw.every((t) => !t) };
  }
  function checkOpen() {
    if (!V) return;
    const seq = ++openSeq;
    clearTimeout(openTimer);
    const { ids, problems, empty } = readOpenIds();
    const o = S.open;
    o.problems = problems;
    o.ids = ids;
    o.vault = ids ? V.recovery.vaultId(ids) : null;
    o.state = !ids ? (empty ? "" : "incomplete") : live() ? "checking" : "new";
    render();
    if (!ids || !live()) return;
    openTimer = setTimeout(async () => {
      try {
        const keys = await V.recovery.keysOf(o.vault);
        if (seq === openSeq) o.state = keys ? "open" : "new";
      } catch (err) {
        if (seq === openSeq) (o.state = "error"), (o.error = rpcMessage(err));
      }
      if (seq === openSeq) render();
    }, 200);
  }
  async function openVault() {
    const o = S.open;
    if (S.busy) return;
    if (!live()) return;
    const { ids, problems } = readOpenIds();
    if (!ids) {
      o.flow = `<p class="rc-error" role="alert">${esc(problems[0] || "Enter the three identities.")}</p>`;
      return render();
    }
    if (!wallet.address) {
      o.flow = `<p class="rc-error" role="alert">Connect a wallet first. It only pays the gas.</p>`;
      return render();
    }
    S.busy = "open";
    const vault = V.recovery.vaultId(ids);
    const step = (text) => ((o.flow = `<p class="rc-progress" role="status">${esc(text)}</p>`), render());
    try {
      step("Checking the vault…");
      await wallet.ensureChain();
      if (await V.recovery.keysOf(vault)) {
        o.state = "open";
        throw new Error("This vault is already open. Show it to deposit or sign.");
      }
      const from = wallet.address;
      const data = V.recovery.openData(ids);
      await preflight({ from, to: RECOVERY, data });
      step("Confirm in your wallet. It only pays the gas.");
      const hash = await wallet.sendTransaction({ from, to: RECOVERY, data });
      step("Waiting for the transaction to be included…");
      await V.waitForReceipt(hash);
      const keys = await V.recovery.keysOf(vault);
      if (!keys) throw new Error("The transaction was included, but the vault does not read as open yet. Show it again in a moment.");
      o.state = "open";
      o.flow = `<div class="rc-result" role="status"><p><strong>Vault opened.</strong> ${txLink(hash)}</p>${facts([["Vault id", idCode(vault) + copyButton(vault)]])}<p class="rc-small">Send the vault id to the other two key holders. Anyone can deposit to it; two of its keys move what it holds.</p></div>`;
      remember(vault);
      refreshTotals();
      field("find", "vault").value = vault;
      loadVault(vault);
    } catch (err) {
      o.flow = `<p class="rc-error" role="alert">${esc(err?.message || "The vault was not opened.")}</p>`;
    } finally {
      S.busy = null;
      render();
    }
  }
  // Estimates gas (which surfaces the contract's reason for a revert) and checks that the sender can pay it.
  async function preflight(tx) {
    let gas;
    try {
      gas = BigInt(await Site.rpc("eth_estimateGas", [{ from: tx.from, to: tx.to, data: tx.data, ...(tx.value ? { value: "0x" + tx.value.toString(16) } : {}) }]));
    } catch (err) {
      throw revertError(err);
    }
    const [price, balance] = await Promise.all([Site.rpc("eth_gasPrice").then(BigInt).catch(() => 0n), Site.rpc("eth_getBalance", [tx.from, "latest"]).then(BigInt)]);
    const fee = gas * price;
    if (balance < fee + (tx.value || 0n)) {
      throw new Error(
        tx.value
          ? `Your wallet holds ${fmtAsset(balance, ETH_META)}. That does not cover the amount plus about ${fmtAsset(fee, ETH_META)} for gas.`
          : `The connected wallet needs about ${fmtAsset(fee, ETH_META)} for gas and holds ${fmtAsset(balance, ETH_META)}.`,
      );
    }
    return gas;
  }

  /* ---------- Recent vaults (localStorage; vault ids are public) ---------- */
  function recent() {
    try {
      const list = JSON.parse(localStorage.getItem(RECENT_KEY) || "[]");
      return Array.isArray(list) ? list.filter((x) => typeof x === "string" && /^0x[0-9a-f]{64}$/.test(x)).slice(0, 6) : [];
    } catch {
      return [];
    }
  }
  function remember(vault) {
    try {
      localStorage.setItem(RECENT_KEY, JSON.stringify([vault, ...recent().filter((x) => x !== vault)].slice(0, 6)));
    } catch {}
  }

  /* ---------- A vault ---------- */
  let vaultSeq = 0;
  async function loadVault(id, { keep = false } = {}) {
    if (!live()) return render();
    const seq = ++vaultSeq;
    const same = S.vault?.id === id;
    S.vault = keep && same ? { ...S.vault, loading: true, error: "" } : { id, keys: null, nonce: null, eth: null, veriq: null, token: null, loading: true, error: "", missing: false };
    if (!same) S.dep = { flow: "", error: "" };
    render();
    try {
      const keys = await V.recovery.keysOf(id);
      if (seq !== vaultSeq) return;
      if (!keys) {
        Object.assign(S.vault, { keys: null, missing: true, loading: false });
        return render();
      }
      const tokenAddr = S.token.address;
      const [nonce, eth, veriq, token] = await Promise.all([
        V.recovery.nonceOf(id),
        V.recovery.balanceOf(id, ETH),
        VERIQ ? V.recovery.balanceOf(id, VERIQ).catch(() => null) : null,
        tokenAddr ? V.recovery.balanceOf(id, tokenAddr).catch(() => null) : null,
      ]);
      if (seq !== vaultSeq) return;
      Object.assign(S.vault, { keys: keys.map((k) => k.toLowerCase()), nonce, eth, veriq, token: tokenAddr ? { address: tokenAddr, balance: token } : null, loading: false, missing: false });
      remember(id);
      // A request made for an earlier action count of this vault can no longer be sent.
      const r = S.req;
      if (r && !r.sent && S.busy !== "send" && r.vault === id && nonce !== r.nonce && !r.flag) r.flag = staleText(nonce, r.nonce);
    } catch (err) {
      if (seq !== vaultSeq) return;
      Object.assign(S.vault, { loading: false, error: rpcMessage(err) });
    }
    render();
  }
  function findVault() {
    const id = parseId(field("find", "vault").value);
    if (!id) {
      S.vault = { id: null, error: "Enter a vault id: 0x followed by 64 hexadecimal characters." };
      return render();
    }
    loadVault(id);
  }
  // The optional token: its metadata and the vault's balance.
  let tokenSeq = 0;
  let tokenTimer = 0;
  function lookupToken() {
    const seq = ++tokenSeq;
    const input = document.getElementById("rc-token");
    const raw = input.value.trim();
    const address = validAddress(raw);
    S.token = { address: null, meta: null, error: raw && !address ? "Enter the token contract: 0x followed by 40 hexadecimal characters." : "", loading: false };
    if (address === ETH) S.token = { address: null, meta: null, error: `Enter a token contract. ${CURRENCY} is shown above already.`, loading: false };
    else if (address && address === VERIQ) S.token = { address: null, meta: null, error: `${TICKER} is shown above already.`, loading: false };
    else if (address) {
      S.token = { address, meta: null, error: "", loading: true };
      tokenMeta(address)
        .then(async (meta) => {
          if (seq !== tokenSeq) return;
          S.token = { address, meta, error: "", loading: false };
          if (S.vault?.keys) {
            const balance = await V.recovery.balanceOf(S.vault.id, address).catch(() => null);
            if (seq === tokenSeq && S.vault) S.vault.token = { address, balance };
          }
        })
        .catch((err) => {
          if (seq === tokenSeq) S.token = { address: null, meta: null, error: rpcMessage(err), loading: false };
        })
        .finally(() => seq === tokenSeq && render());
    }
    if (S.vault) S.vault.token = null;
    render();
  }

  /* ---------- Deposit ---------- */
  function chosenAsset(scope) {
    const v = radio(scope, "asset");
    if (v === "veriq") return VERIQ ? { asset: VERIQ } : { error: `${TICKER} is on ${MAINNET_NAME} only.` };
    if (v === "token") return S.token.address && S.token.meta ? { asset: S.token.address } : { error: "Enter the token contract in “Another ERC-20 token” first, and wait for it to be read." };
    return { asset: ETH };
  }
  async function deposit() {
    const d = S.dep;
    const v = S.vault;
    if (S.busy || !live() || !v?.keys) return;
    const pick = chosenAsset(form("deposit"));
    const fail = (text) => ((d.flow = `<p class="rc-error" role="alert">${esc(text)}</p>`), render());
    if (pick.error) return fail(pick.error);
    if (!wallet.address) return fail("Connect a wallet first.");
    const asset = pick.asset;
    const vault = v.id;
    const from = wallet.address;
    S.busy = "deposit";
    const step = (text) => ((d.flow = `<p class="rc-progress" role="status">${esc(text)}</p>`), render());
    try {
      step("Checking the amount and your balance…");
      await wallet.ensureChain();
      const meta = await tokenMeta(asset);
      const amount = parseAmount(field("deposit", "amount").value, meta);
      const before = await V.recovery.balanceOf(vault, asset);
      let hash;
      if (asset === ETH) {
        const data = V.recovery.depositData(vault);
        const balance = BigInt(await Site.rpc("eth_getBalance", [from, "latest"]));
        if (balance < amount) throw new Error(`Your wallet holds ${fmtAsset(balance, meta)}, less than ${fmtAsset(amount, meta)}.`);
        await preflight({ from, to: RECOVERY, data, value: amount });
        step("Confirm the deposit in your wallet.");
        hash = await wallet.sendTransaction({ from, to: RECOVERY, data, value: amount });
      } else {
        const balance = await V.erc20.balanceOf(asset, from);
        if (balance < amount) throw new Error(`Your wallet holds ${fmtAsset(balance, meta)}, less than ${fmtAsset(amount, meta)}.`);
        const allowance = await V.erc20.allowance(asset, from, RECOVERY);
        if (allowance < amount) {
          step("Approve the recovery contract to take this amount. Confirm in your wallet.");
          const approval = await wallet.sendTransaction({ from, to: asset, data: V.erc20.approveData(RECOVERY, amount) });
          step("Waiting for the approval to be included…");
          await V.waitForReceipt(approval);
        }
        const data = V.recovery.depositTokenData(vault, asset, amount);
        await preflight({ from, to: RECOVERY, data });
        step("Confirm the deposit in your wallet.");
        hash = await wallet.sendTransaction({ from, to: RECOVERY, data });
      }
      step("Waiting for the transaction to be included…");
      await V.waitForReceipt(hash);
      const after = await V.recovery.balanceOf(vault, asset);
      d.flow = `<div class="rc-result" role="status"><p><strong>${esc(`Deposited ${fmtAsset(after - before, meta)}.`)}</strong> ${txLink(hash)}</p>${facts([["Vault balance", esc(`${fmtAsset(before, meta)} → ${fmtAsset(after, meta)}`)]])}</div>`;
      field("deposit", "amount").value = "";
      refreshTotals();
      loadVault(vault, { keep: true });
    } catch (err) {
      d.flow = `<p class="rc-error" role="alert">${esc(err?.message || "The deposit was not made.")}</p>`;
    } finally {
      S.busy = null;
      render();
    }
  }

  /* ---------- Requests: move funds, replace a key ---------- */
  const staleText = (now, was) =>
    now > was
      ? `The vault has taken another action since this request was made: its action count is now ${now}, and the request was made at ${was}. It can no longer be sent. Start a new request.`
      : `This request was made at action count ${was}, but the vault is at ${now}. It cannot be sent.`;
  const windowSeconds = (scope) => {
    const s = Number(scope.elements.namedItem("window")?.value);
    return WINDOWS.some(([w]) => w === s) ? s : DEFAULT_WINDOW;
  };
  // The longest window sits 2 minutes inside the contract's 7-day limit, so a later block still accepts it.
  const expiryFrom = (now, seconds) => now + seconds - (seconds >= MAX_WINDOW ? 120 : 0);
  function digestOf(r) {
    return r.action === "withdraw"
      ? V.digests.recoveryWithdraw({ chainId: CHAIN_ID, recovery: RECOVERY, vault: r.vault, asset: r.asset, to: r.to, amount: r.amount, nonce: r.nonce, expiresAt: r.expiresAt })
      : V.digests.recoveryKey({ chainId: CHAIN_ID, recovery: RECOVERY, vault: r.vault, index: r.index, next: r.next, nonce: r.nonce, expiresAt: r.expiresAt });
  }
  // The contract's own digest for the same fields: both must agree before a key signs.
  async function contractDigest(r) {
    const [d] =
      r.action === "withdraw"
        ? await V.read(RECOVERY, "withdrawDigest(bytes32,address,address,uint256,uint256,uint64)", ["bytes32", "address", "address", "uint256", "uint256", "uint64"], [r.vault, r.asset, r.to, r.amount, r.nonce, r.expiresAt], ["bytes32"])
        : await V.read(RECOVERY, "keyDigest(bytes32,uint8,bytes32,uint256,uint64)", ["bytes32", "uint8", "bytes32", "uint256", "uint64"], [r.vault, r.index, r.next, r.nonce, r.expiresAt], ["bytes32"]);
    return String(d).toLowerCase();
  }
  // The request against the chain now: the vault's keys, its action count and the time. Returns a problem or "".
  async function requestIssue(r) {
    const [keys, nonce, now] = await Promise.all([V.recovery.keysOf(r.vault), V.recovery.nonceOf(r.vault), chainNow()]);
    if (!keys) return `No vault with this id is open on ${EVM.name}.`;
    if (nonce !== r.nonce) return staleText(nonce, r.nonce);
    if (now > r.expiresAt) return `This request expired at ${fmtTime(r.expiresAt)}. Start a new one.`;
    if (r.expiresAt > now + MAX_WINDOW) return "This request stays valid for more than 7 days from now. The contract refuses it.";
    const lower = keys.map((k) => k.toLowerCase());
    for (const a of r.approvals) if (idOfKey(a.publicKey) !== lower[a.index]) return `The signature for ${keyName(a.index)} is not from the vault’s current ${keyName(a.index)}.`;
    if (r.action === "replaceKey" && lower.includes(r.next)) return "The new identity is already a key of this vault.";
    r.keys = lower;
    return "";
  }
  function startRequest(r) {
    S.req = r;
    S.reqStatus = "Choose the first key that signs.";
    S.reqError = "";
    resetSigner();
    render();
    const panel = document.getElementById("request");
    panel.scrollIntoView({ block: "start" });
    document.getElementById("rc-request-title").focus({ preventScroll: true });
  }
  async function prepareWithdraw() {
    const f = form("withdraw");
    const err = $("wd-error");
    const v = S.vault;
    if (S.busy || !live() || !v?.keys) return;
    const fail = (text) => ((err.textContent = text), render());
    err.textContent = "";
    const pick = chosenAsset(f);
    if (pick.error) return fail(pick.error);
    const asset = pick.asset;
    const to = validAddress(f.elements.namedItem("to").value);
    if (!to) return fail("Enter the recipient: 0x followed by 40 hexadecimal characters.");
    const bad = recipientProblem(to, asset);
    if (bad) return fail(bad);
    S.busy = "prepare";
    render();
    try {
      const meta = await tokenMeta(asset);
      const amount = parseAmount(f.elements.namedItem("amount").value, meta);
      const vault = v.id;
      const [keys, nonce, balance, now] = await Promise.all([V.recovery.keysOf(vault), V.recovery.nonceOf(vault), V.recovery.balanceOf(vault, asset), chainNow()]);
      if (!keys) throw new Error(`No vault with this id is open on ${EVM.name}.`);
      if (balance < amount) throw new Error(`The vault holds ${fmtAsset(balance, meta)}. Lower the amount.`);
      const r = { action: "withdraw", vault, keys: keys.map((k) => k.toLowerCase()), asset, to, amount, meta, nonce, expiresAt: expiryFrom(now, windowSeconds(f)), approvals: [], flag: "", sent: null, imported: false };
      r.digest = digestOf(r);
      if ((await contractDigest(r)) !== "0x" + V.toHex(r.digest)) throw new Error("The contract computes a different digest for this request. Nothing was signed.");
      S.busy = null;
      startRequest(r);
    } catch (e) {
      err.textContent = e?.message || "The request was not made.";
    } finally {
      S.busy = null;
      render();
    }
  }
  async function prepareReplace() {
    const f = form("replace");
    const err = $("key-error");
    const v = S.vault;
    if (S.busy || !live() || !v?.keys) return;
    err.textContent = "";
    const index = Number(radio(f, "index"));
    const next = parseId(f.elements.namedItem("next").value);
    const fail = (text) => ((err.textContent = text), render());
    if (![0, 1, 2].includes(index)) return fail("Choose the key to replace.");
    if (!next) return fail("Enter the new identity: 0x followed by 64 hexadecimal characters.");
    if (next === ZERO_ID) return fail("The new identity is all zeros: no key has that identity.");
    if (v.keys.includes(next)) return fail("This identity is already a key of this vault. Choose a new key.");
    S.busy = "prepare";
    render();
    try {
      const vault = v.id;
      const [keys, nonce, now] = await Promise.all([V.recovery.keysOf(vault), V.recovery.nonceOf(vault), chainNow()]);
      if (!keys) throw new Error(`No vault with this id is open on ${EVM.name}.`);
      if (keys.map((k) => k.toLowerCase()).includes(next)) throw new Error("This identity is already a key of this vault. Choose a new key.");
      const r = { action: "replaceKey", vault, keys: keys.map((k) => k.toLowerCase()), index, next, nonce, expiresAt: expiryFrom(now, windowSeconds(f)), approvals: [], flag: "", sent: null, imported: false };
      r.digest = digestOf(r);
      if ((await contractDigest(r)) !== "0x" + V.toHex(r.digest)) throw new Error("The contract computes a different digest for this request. Nothing was signed.");
      S.busy = null;
      startRequest(r);
    } catch (e) {
      err.textContent = e?.message || "The request was not made.";
    } finally {
      S.busy = null;
      render();
    }
  }

  /* ---------- Signing in the frame ---------- */
  const signBox = () => $("sign-box");
  function resetSigner() {
    const box = signBox();
    box.querySelectorAll('input[name="source"], input[name="paperIndex"]').forEach((i) => (i.checked = false));
    const file = box.querySelector('input[name="keyfile"]');
    if (file) {
      file.value = "";
      Site.syncFile?.(file);
    }
  }
  // Saved identities that are keys of the request's vault and have not signed it yet.
  function savedFor(r) {
    if (!r) return [];
    const signed = new Set(r.approvals.map((a) => r.keys[a.index]));
    return S.saved.filter((s) => r.keys.includes(s.id) && !signed.has(s.id));
  }
  async function signRequest() {
    const r = S.req;
    if (!r || S.busy || r.flag || r.sent || r.approvals.length >= 2) return;
    const box = signBox();
    const source = radio(box, "source");
    S.reqError = "";
    const fail = (text) => ((S.reqError = text), render());
    let open;
    if (source === "saved") {
      const pick = savedFor(r).find((s) => s.id === box.querySelector('select[name="savedKey"]').value);
      if (!pick) return fail("Choose the identity that signs.");
      open = { format: "identity", file: pick.backup, identity: pick.id };
    } else if (source === "file") {
      const f = box.querySelector('input[name="keyfile"]').files?.[0];
      if (!f) return fail("Choose the key file.");
      if (f.size > 16e3) return fail("This file is too large to be a recovery key file.");
      let file;
      try {
        file = V.recoveryKey.parse(await f.text());
      } catch (e) {
        return fail(e.message);
      }
      open = { format: "recovery", file, identity: file.identity };
    } else if (source === "paper") {
      const at = radio(box, "paperIndex");
      if (at === null) return fail("Choose which key of the vault is on the paper.");
      open = { format: "paper", identity: r.keys[Number(at)] };
    } else return fail("Choose the key that signs: an identity saved here, a key file or a paper key.");
    const index = r.keys.indexOf(open.identity);
    if (index < 0) return fail("This key is not one of this vault’s three keys.");
    if (r.approvals.some((a) => a.index === index)) return fail(`${keyName(index)} already signed this request. Sign with one of the other two keys.`);
    S.busy = "sign";
    S.reqStatus = "Checking the vault…";
    render();
    try {
      const issue = await requestIssue(r);
      if (issue) {
        r.flag = issue;
        return;
      }
      const fields =
        r.action === "withdraw"
          ? { chainId: CHAIN_ID, recovery: RECOVERY, vault: r.vault, asset: r.asset, to: r.to, amount: r.amount, nonce: r.nonce, expiresAt: r.expiresAt, identity: open.identity }
          : { chainId: CHAIN_ID, recovery: RECOVERY, vault: r.vault, index: r.index, next: r.next, nonce: r.nonce, expiresAt: r.expiresAt, identity: open.identity };
      const hint = r.action === "withdraw" && r.asset !== ETH ? (r.meta.raw ? { symbol: r.meta.symbol } : { decimals: r.meta.decimals, symbol: r.meta.symbol }) : null;
      S.reqStatus = open.format === "paper" ? "Type the paper key in the signing frame and check what it signs." : "Type the key’s passphrase in the signing frame and check what it signs.";
      render();
      const res = await V.signer.open({ format: open.format, file: open.file, identity: open.identity, keep: false, sign: { kind: r.action === "withdraw" ? "recoveryWithdraw" : "recoveryKey", fields, ...(hint ? { hint } : {}) } });
      if (S.req !== r) return;
      // Checked here before the signature is kept: the digest, the signature and the key's place in the vault.
      if (!res?.digest || V.toHex(res.digest) !== V.toHex(r.digest)) throw new Error("The signing frame signed a different digest. Nothing was kept.");
      const publicKey = V.fromHex(String(res.publicKey));
      if (!(res.signature instanceof Uint8Array) || !V.pq.verify(res.signature, r.digest, publicKey)) throw new Error("The signature does not verify against the key’s public key. Nothing was kept.");
      const at = r.keys.indexOf(idOfKey(publicKey));
      if (at < 0) throw new Error("The key that signed is not one of this vault’s keys. Nothing was kept.");
      if (r.approvals.some((a) => a.index === at)) throw new Error(`${keyName(at)} already signed this request. Sign with one of the other two keys.`);
      r.approvals.push({ index: at, publicKey, signature: res.signature });
      r.approvals.sort((a, b) => a.index - b.index);
      resetSigner();
      S.reqStatus =
        r.approvals.length === 1
          ? `${keyName(at)} signed. One more signature is needed: sign with another key here, or share this request with the holder of another key.`
          : `${keyName(at)} signed. Two keys signed: the transaction can be sent.`;
    } catch (err) {
      if (cancelled(err)) S.reqStatus = r.approvals.length ? S.reqStatus : "Choose the first key that signs.";
      else S.reqError = err?.message || "The key did not sign.";
    } finally {
      S.busy = null;
      if (S.req === r && r.flag) S.reqStatus = "";
      render();
    }
  }

  /* ---------- Sharing a request ---------- */
  function requestJson(r) {
    const body = {
      type: REQUEST_TYPE,
      version: 1,
      chainId: CHAIN_ID,
      recovery: RECOVERY,
      vault: r.vault,
      action: r.action,
      ...(r.action === "withdraw" ? { asset: r.asset, to: r.to, amount: r.amount.toString() } : { index: r.index, next: r.next }),
      nonce: r.nonce.toString(),
      expiresAt: r.expiresAt,
      approvals: r.approvals.map((a) => ({ index: a.index, publicKey: V.toHex(a.publicKey), signature: V.toHex(a.signature) })),
    };
    return JSON.stringify(body, null, 2);
  }
  const requestFileName = (r) => `veriq-recovery-request-${r.vault.slice(2, 10)}-${r.nonce}-${r.approvals.map((a) => a.index + 1).join("")}.json`;

  // A shared request, checked field by field. Throws with the reason it cannot be used.
  function parseRequest(text) {
    if (typeof text !== "string" || !text.trim()) throw new Error("Paste a request or open its file.");
    if (text.length > MAX_REQUEST) throw new Error("This is larger than any request the site writes.");
    let d;
    try {
      d = JSON.parse(text);
    } catch {
      throw new Error("This is not valid JSON.");
    }
    if (!d || typeof d !== "object" || Array.isArray(d)) throw new Error("This is not a Veriq recovery request.");
    if (d.type !== REQUEST_TYPE || d.version !== 1) throw new Error(`This is not a Veriq recovery request (type ${REQUEST_TYPE}, version 1).`);
    const action = d.action;
    if (action !== "withdraw" && action !== "replaceKey") throw new Error("The request’s action must be withdraw or replaceKey.");
    const allowed = ["type", "version", "chainId", "recovery", "vault", "action", "nonce", "expiresAt", "approvals", ...(action === "withdraw" ? ["asset", "to", "amount"] : ["index", "next"])];
    const extra = Object.keys(d).find((k) => !allowed.includes(k));
    if (extra !== undefined) throw new Error(`The request has a field it should not have (${String(extra).slice(0, 24)}).`);
    const missing = allowed.find((k) => !(k in d));
    if (missing) throw new Error(`The request has no ${missing}.`);
    if (!Number.isSafeInteger(d.chainId) || d.chainId <= 0) throw new Error("The request’s chainId is not a chain number.");
    if (d.chainId !== CHAIN_ID) {
      const other = Object.values(Site.NETWORKS || {}).find((n) => Number(n.chainId) === d.chainId);
      throw new Error(other ? `This request is for ${other.name}. Switch the network in the menu to ${other.name}, then open it again.` : `This request is for chain ${d.chainId}, not ${EVM.name}.`);
    }
    if (typeof d.recovery !== "string" || validAddress(d.recovery) !== RECOVERY) throw new Error("This request names another recovery contract. It cannot be used here.");
    const hex32 = (v) => typeof v === "string" && /^0x[0-9a-fA-F]{64}$/.test(v);
    if (!hex32(d.vault)) throw new Error("The vault id is not 0x followed by 64 hexadecimal characters.");
    const vault = d.vault.toLowerCase();
    if (vault === ZERO_ID) throw new Error("The vault id is all zeros.");
    const uint = (v, what, { positive = false } = {}) => {
      if (typeof v !== "string" || !(positive ? /^[1-9]\d{0,77}$/ : /^(0|[1-9]\d{0,77})$/).test(v)) throw new Error(`The ${what} must be a whole number written as text${positive ? ", above zero" : ""}.`);
      const n = BigInt(v);
      if (n >= 1n << 256n) throw new Error(`The ${what} is too large.`);
      return n;
    };
    const nonce = uint(d.nonce, "nonce");
    if (!Number.isSafeInteger(d.expiresAt) || d.expiresAt <= 0) throw new Error("The expiry is not a Unix time.");
    const r = { action, vault, nonce, expiresAt: d.expiresAt, approvals: [], flag: "", sent: null, imported: true };
    if (action === "withdraw") {
      const asset = typeof d.asset === "string" ? validAddress(d.asset) : null;
      const to = typeof d.to === "string" ? validAddress(d.to) : null;
      if (!asset) throw new Error("The asset is not 0x followed by 40 hexadecimal characters.");
      if (!to) throw new Error("The recipient is not 0x followed by 40 hexadecimal characters.");
      const bad = recipientProblem(to, asset);
      if (bad) throw new Error(bad);
      Object.assign(r, { asset, to, amount: uint(d.amount, "amount", { positive: true }) });
    } else {
      if (!Number.isInteger(d.index) || d.index < 0 || d.index > 2) throw new Error("The key to replace must be 0, 1 or 2.");
      if (!hex32(d.next) || d.next.toLowerCase() === ZERO_ID) throw new Error("The new identity is not 0x followed by 64 hexadecimal characters, or is all zeros.");
      Object.assign(r, { index: d.index, next: d.next.toLowerCase() });
    }
    if (!Array.isArray(d.approvals) || d.approvals.length < 1 || d.approvals.length > 2) throw new Error("A request carries one or two signatures.");
    const hexOf = (v, bytes) => {
      const s = typeof v === "string" ? v.replace(/^0x/i, "") : "";
      return s.length === 2 * bytes && /^[0-9a-fA-F]+$/.test(s) ? V.fromHex(s.toLowerCase()) : null;
    };
    for (const a of d.approvals) {
      if (!a || typeof a !== "object" || Array.isArray(a) || Object.keys(a).some((k) => !["index", "publicKey", "signature"].includes(k))) throw new Error("A signature entry has fields it should not have.");
      if (!Number.isInteger(a.index) || a.index < 0 || a.index > 2) throw new Error("A signature names a key other than 0, 1 or 2.");
      if (r.approvals.some((x) => x.index === a.index)) throw new Error("Two signatures name the same key.");
      const publicKey = hexOf(a.publicKey, V.PUBLIC_KEY_BYTES);
      const signature = hexOf(a.signature, V.SIGNATURE_BYTES);
      if (!publicKey) throw new Error(`The public key for ${keyName(a.index)} is not ${V.PUBLIC_KEY_BYTES.toLocaleString("en-US")} bytes of hex.`);
      if (!signature) throw new Error(`The signature for ${keyName(a.index)} is not ${V.SIGNATURE_BYTES.toLocaleString("en-US")} bytes of hex.`);
      r.approvals.push({ index: a.index, publicKey, signature });
    }
    r.approvals.sort((a, b) => a.index - b.index);
    r.digest = digestOf(r);
    for (const a of r.approvals) if (!V.pq.verify(a.signature, r.digest, a.publicKey)) throw new Error(`The signature for ${keyName(a.index)} does not match this request. It may have been changed.`);
    return r;
  }
  async function importRequest(text) {
    if (S.busy) return;
    S.importError = "";
    if (!live()) {
      S.importError = `The recovery contract is not deployed on ${EVM.name} yet.`;
      return render();
    }
    S.busy = "import";
    render();
    try {
      const r = parseRequest(text);
      const [keys, nonce, now, onchain] = await Promise.all([V.recovery.keysOf(r.vault), V.recovery.nonceOf(r.vault), chainNow(), contractDigest(r)]);
      if (!keys) throw new Error(`No vault with this id is open on ${EVM.name}.`);
      if (onchain !== "0x" + V.toHex(r.digest)) throw new Error("The contract computes a different digest for this request.");
      r.keys = keys.map((k) => k.toLowerCase());
      if (nonce !== r.nonce) r.flag = staleText(nonce, r.nonce);
      else {
        for (const a of r.approvals) if (idOfKey(a.publicKey) !== r.keys[a.index]) throw new Error(`The signature for ${keyName(a.index)} is not from this vault’s ${keyName(a.index)}.`);
        if (r.action === "replaceKey" && r.keys.includes(r.next)) throw new Error("The new identity is already a key of this vault.");
        if (now > r.expiresAt) r.flag = `This request expired at ${fmtTime(r.expiresAt)}. Start a new one.`;
        else if (r.expiresAt > now + MAX_WINDOW) r.flag = "This request stays valid for more than 7 days from now. The contract refuses it.";
      }
      if (r.action === "withdraw") r.meta = await tokenMeta(r.asset).catch(() => knownMeta(r.asset));
      S.busy = null;
      startRequest(r);
      S.reqStatus = r.flag
        ? ""
        : r.approvals.length === 1
          ? `Opened. ${keyName(r.approvals[0].index)} signed it, and its signature checks out. Add the second signature with another key of the vault.`
          : "Opened. Two keys signed it, and both signatures check out. It can be sent.";
      field("import", "text").value = "";
      const file = field("import", "file");
      if (file) {
        file.value = "";
        Site.syncFile?.(file);
      }
      field("find", "vault").value = r.vault;
      loadVault(r.vault);
    } catch (err) {
      S.importError = err?.message || "This request cannot be used.";
    } finally {
      S.busy = null;
      render();
    }
  }

  /* ---------- Sending ---------- */
  async function sendRequest() {
    const r = S.req;
    if (!r || S.busy || r.flag || r.sent || r.approvals.length !== 2) return;
    S.reqError = "";
    if (!wallet.address) {
      S.reqError = "Connect a wallet to send. It only pays the gas.";
      return render();
    }
    S.busy = "send";
    const step = (text) => ((S.reqStatus = text), render());
    try {
      step("Checking the vault…");
      await wallet.ensureChain();
      const issue = await requestIssue(r);
      if (issue) {
        r.flag = issue;
        return;
      }
      let before = null;
      let recipientBefore = null;
      if (r.action === "withdraw") {
        before = await V.recovery.balanceOf(r.vault, r.asset);
        if (before < r.amount) throw new Error(`The vault holds ${fmtAsset(before, r.meta)}, less than this request moves.`);
        recipientBefore = await (r.asset === ETH ? Site.rpc("eth_getBalance", [r.to, "latest"]).then(BigInt) : V.erc20.balanceOf(r.asset, r.to)).catch(() => null);
      }
      const data =
        r.action === "withdraw"
          ? V.recovery.withdrawData({ vault: r.vault, asset: r.asset, to: r.to, amount: r.amount, expiresAt: r.expiresAt, approvals: r.approvals })
          : V.recovery.replaceKeyData({ vault: r.vault, index: r.index, next: r.next, expiresAt: r.expiresAt, approvals: r.approvals });
      const from = wallet.address;
      step("Estimating gas…");
      await preflight({ from, to: RECOVERY, data });
      step("Confirm in your wallet. It only pays the gas.");
      const hash = await wallet.sendTransaction({ from, to: RECOVERY, data });
      step("Waiting for the transaction to be included…");
      const receipt = await V.waitForReceipt(hash, { timeout: 300e3 });
      const nonceAfter = await V.recovery.nonceOf(r.vault).catch(() => null);
      const rows = [];
      let title;
      if (r.action === "withdraw") {
        const [after, recipientAfter] = await Promise.all([
          V.recovery.balanceOf(r.vault, r.asset).catch(() => null),
          (r.asset === ETH ? Site.rpc("eth_getBalance", [r.to, "latest"]).then(BigInt) : V.erc20.balanceOf(r.asset, r.to)).catch(() => null),
        ]);
        title = `Sent. ${fmtAsset(r.amount, r.meta)} went to ${short(r.to)}.`;
        if (after != null) rows.push(["Vault balance", esc(`${fmtAsset(before, r.meta)} → ${fmtAsset(after, r.meta)}`)]);
        if (recipientBefore != null && recipientAfter != null) rows.push(["Recipient balance", esc(`${fmtAsset(recipientBefore, r.meta)} → ${fmtAsset(recipientAfter, r.meta)}`)]);
      } else {
        const keys = await V.recovery.keysOf(r.vault).catch(() => null);
        title = `Sent. ${keyName(r.index)} is replaced.`;
        if (keys) rows.push([`${keyName(r.index)} now`, idCode(keys[r.index].toLowerCase())]);
      }
      if (nonceAfter != null) rows.push(["Action count", esc(`${r.nonce} → ${nonceAfter}`)]);
      rows.push(["Gas", esc(`${BigInt(receipt.gasUsed).toLocaleString("en-US")}, paid by ${short(from)}`)]);
      r.sent = { hash, title, rows };
      S.reqStatus = "";
      refreshTotals();
      if (S.vault?.id === r.vault) loadVault(r.vault, { keep: true });
    } catch (err) {
      S.reqStatus = "";
      S.reqError = err?.message || "The transaction was not sent.";
    } finally {
      S.busy = null;
      if (r.flag) S.reqStatus = "";
      render();
    }
  }

  /* ---------- Rendering ---------- */
  const STATUS = { checking: "Checking…", live: "Live", missing: "Not deployed", error: "Unknown" };
  function contractHtml() {
    const st = S.chain;
    const note = `<p class="rc-note" role="note"><strong>Experimental.</strong> The contracts have been reviewed internally; the next step is an external audit. Deposit only what you can afford to lose.</p>`;
    let lead = "";
    if (st === "checking") lead = `<p class="rc-muted">Reading the contract on ${esc(EVM.name)}…</p>`;
    else if (st === "missing")
      lead =
        `<p class="rc-missing"><strong>The recovery vault contract is not deployed on ${esc(EVM.name)} yet.</strong> Opening a vault, deposits and signed actions are off until it is. You can still make keys. Anyone can deploy the contracts, at their fixed addresses.</p>` +
        `<div class="rc-actions"><a class="deploy-button" href="${esc(Site.withNetwork("/deploy/"))}">Deploy the contracts →</a><button type="button" class="deploy-button" data-action="recheck">Check again</button></div>`;
    else if (st === "error")
      lead = `<p class="rc-error" role="alert">${esc(S.chainError || "The contract could not be read.")}</p><div class="rc-actions"><button type="button" class="deploy-button" data-action="recheck">Try again</button></div>`;
    const rows = [
      ["Network", esc(`${EVM.name} · chain ${CHAIN_ID}`)],
      ["Recovery contract", RECOVERY ? addrLink(RECOVERY) : "Not published yet"],
      ["Signatures checked by", VERIFIER ? `ML-DSA-44 verifier ${addrLink(VERIFIER)}` : "Not published yet"],
      ["Vaults opened", st === "live" ? (S.count != null ? esc(S.count.toLocaleString("en-US")) : "Loading…") : "None"],
      [`${CURRENCY} held in all vaults`, st === "live" ? (S.total != null ? esc(fmtAsset(S.total, ETH_META)) : "Loading…") : "None"],
      ["Control", "No owner, no admin key, no upgrade"],
      ["A signed action stays valid", "Up to 7 days"],
    ];
    return note + lead + facts(rows);
  }
  function madeHtml() {
    return S.made
      .map(
        (m, i) =>
          `<li><div class="rc-made-head"><strong>${m.kind === "paper" ? "Paper key" : "Key file"}</strong><span class="rc-muted">Identity</span></div>${idCode(m.identity)}` +
          `<div class="rc-actions">${copyButton(m.identity, "Copy identity")}` +
          (m.file ? `<button type="button" class="deploy-button" data-action="download-key" data-index="${i}">Download the key file again</button>` : "") +
          `<button type="button" class="deploy-button" data-action="use-key" data-index="${i}">Use in a new vault</button></div></li>`,
      )
      .join("");
  }
  function openCheckHtml() {
    const o = S.open;
    if (o.problems.length) return o.problems.map((p) => `<p class="rc-error">${esc(p)}</p>`).join("");
    if (!o.vault) return o.state === "incomplete" ? `<p class="rc-muted">Enter all three identities.</p>` : "";
    const state =
      o.state === "checking"
        ? `<p class="rc-muted">Checking whether it is open…</p>`
        : o.state === "open"
          ? `<p class="rc-ok"><strong>This vault is already open.</strong> Show it to deposit or sign.</p>`
          : o.state === "error"
            ? `<p class="rc-error">${esc(o.error || "Could not check the vault.")}</p>`
            : live()
              ? `<p class="rc-muted">Not open yet.</p>`
              : "";
    return facts([["Vault id", idCode(o.vault)]]) + state;
  }
  function vaultHtml() {
    const v = S.vault;
    if (!v) return `<p class="rc-muted">${live() ? "Enter a vault id, or open one above." : "Vaults can be shown once the contract is deployed."}</p>`;
    if (!v.id) return `<p class="rc-error" role="alert">${esc(v.error)}</p>`;
    if (v.loading && !v.keys) return `<p class="rc-muted">Reading vault ${esc(short(v.id, 8, 6))}…</p>`;
    if (v.error && !v.keys) return `<p class="rc-error" role="alert">${esc(v.error)}</p><div class="rc-actions"><button type="button" class="deploy-button" data-action="refresh">Try again</button></div>`;
    if (v.missing) return `<p class="rc-error" role="alert">No vault with the id ${esc(short(v.id, 8, 6))} is open on ${esc(EVM.name)}.</p>`;
    const whose = (k) => {
      const tags = [];
      if (S.saved.some((s) => s.id === k)) tags.push("saved in this browser");
      if (S.made.some((m) => m.identity === k)) tags.push("made on this page");
      return tags.length ? `<small class="rc-tag">${esc(tags.join(", "))}</small>` : "";
    };
    const rows = [["Vault id", idCode(v.id) + copyButton(v.id)]];
    v.keys.forEach((k, i) => rows.push([keyName(i), idCode(k) + whose(k)]));
    rows.push([CURRENCY, v.eth != null ? esc(fmtAsset(v.eth, ETH_META)) : "Loading…"]);
    if (VERIQ) rows.push([TICKER, v.veriq != null ? esc(fmtAsset(v.veriq, VERIQ_META)) : "Unavailable"]);
    if (S.token.address && S.token.meta) rows.push([S.token.meta.symbol, v.token?.address === S.token.address && v.token.balance != null ? esc(fmtAsset(v.token.balance, S.token.meta)) : "Loading…"]);
    rows.push(["Action count", v.nonce != null ? esc(`${v.nonce} (every signature names it, so a signed request works once)`) : "Loading…"]);
    return (
      facts(rows) +
      (v.error ? `<p class="rc-error" role="alert">${esc(v.error)}</p>` : "") +
      `<div class="rc-actions"><button type="button" class="deploy-button" data-action="refresh">${v.loading ? "Refreshing…" : "Refresh"}</button></div>`
    );
  }
  function requestSummary(r) {
    const rows = [];
    if (r.action === "withdraw") {
      rows.push(["Action", "Move funds"]);
      rows.push(["Amount", esc(`${fmtAsset(r.amount, r.meta)}`) + (r.meta.raw ? "" : `<small class="rc-tag">${esc(`${r.amount.toString()} base units`)}</small>`)]);
      rows.push(["Asset", r.asset === ETH ? esc(CURRENCY) : `${esc(r.meta.symbol)} ${addrLink(r.asset)}`]);
      rows.push(["Recipient", `<code class="rc-id">${esc(r.to)}</code>`]);
    } else {
      rows.push(["Action", esc(`Replace ${keyName(r.index)}`)]);
      if (r.keys?.[r.index]) rows.push([`${keyName(r.index)} now`, idCode(r.keys[r.index])]);
      rows.push(["New identity", idCode(r.next)]);
    }
    rows.push(["Vault", idCode(r.vault)]);
    rows.push(["Action count", esc(r.nonce.toString())]);
    rows.push(["Valid until", esc(fmtTime(r.expiresAt))]);
    rows.push(["Signed by", r.approvals.length ? r.approvals.map((a) => `<span class="rc-signed">${esc(keyName(a.index))} <code>${esc(short(r.keys?.[a.index] || idOfKey(a.publicKey), 6, 4))}</code></span>`).join("") : "No key yet"]);
    return facts(rows);
  }
  function setHidden(el, yes) {
    if (el && el.hidden !== yes) el.hidden = yes;
  }
  function setDisabled(el, yes) {
    if (el && el.disabled !== yes) el.disabled = yes;
  }
  // Regions are written only when their HTML changes, so a focused button or a "Copied" label survives a render.
  const lastHtml = new WeakMap();
  function setHtml(el, html) {
    if (!el || lastHtml.get(el) === html) return;
    el.innerHTML = html;
    lastHtml.set(el, html);
  }
  function setText(el, text) {
    if (el && el.textContent !== text) el.textContent = text;
  }
  function render() {
    const busy = !!S.busy;
    const chip = $("chip");
    chip.dataset.state = S.chain;
    setText(chip, STATUS[S.chain]);
    setHtml($("contract"), V ? contractHtml() : `<p class="rc-error" role="alert">${esc(S.chainError)}</p>`);

    // Make a key
    main.querySelectorAll('[data-action="make-file"], [data-action="make-paper"]').forEach((b) => setDisabled(b, busy || !V));
    setText($("make-note"), S.makeNote);
    setHidden($("made"), !S.made.length);
    setHtml($("made"), madeHtml());

    // Open a vault
    const savedBox = $("saved-fill");
    setHidden(savedBox, !S.saved.length);
    const savedSelect = document.getElementById("rc-saved");
    const savedOptions = `<option value="">Choose an identity…</option>` + S.saved.map((s) => `<option value="${esc(s.id)}">${esc(savedLabel(s))}</option>`).join("");
    if (savedSelect.dataset.html !== savedOptions) {
      savedSelect.innerHTML = savedOptions;
      savedSelect.dataset.html = savedOptions;
    }
    setHtml($("open-check"), openCheckHtml());
    const hasWallet = !!wallet.address;
    setHidden($("open-go"), !hasWallet);
    setHidden($("open-connect"), hasWallet);
    setDisabled($("open-go"), busy || !live() || !S.open.ids || S.open.state === "open" || S.open.state === "checking");
    const showOpened = main.querySelector('[data-action="show-opened"]');
    setHidden(showOpened, S.open.state !== "open");
    setDisabled(showOpened, busy);
    setHtml($("open-flow"), S.open.flow);

    // A vault
    const list = recent();
    setHidden($("recent"), !list.length || !live());
    setHtml($("recent"), list.length ? `<span class="rc-muted">Recent</span>${list.map((id) => `<button type="button" class="rc-chipbutton" data-action="recent" data-id="${esc(id)}" title="${esc(id)}">${esc(short(id, 8, 6))}</button>`).join("")}` : "");
    setDisabled($("find-go"), !live());
    setHtml($("vault-info"), vaultHtml());
    const shown = !!S.vault?.keys;
    setText($("vault-chip"), shown ? short(S.vault.id, 8, 6) : "None shown");
    setHidden($("token-box"), !shown);
    const t = S.token;
    setText($("token-note"), t.error || (t.loading ? "Reading the token…" : t.meta ? `${t.meta.symbol}${t.meta.name ? ` (${t.meta.name})` : ""} · ${t.meta.raw ? "no decimals(): amounts are in base units" : `${t.meta.decimals} decimals`}` : ""));
    setHidden(form("deposit"), !shown);
    $$("veriq-option").forEach((el) => setHidden(el, !VERIQ));
    $$("eth-label").forEach((el) => setText(el, CURRENCY));
    setHidden($("dep-go"), !hasWallet);
    setHidden($("dep-connect"), hasWallet);
    setDisabled($("dep-go"), busy || !live() || !shown);
    const depAsset = radio(form("deposit"), "asset");
    setText($("dep-note"), depAsset === "eth" ? "" : `Token deposits take two transactions the first time: an approval, then the deposit. The vault counts what it actually receives.`);
    setHtml($("dep-flow"), S.dep.flow);

    // Move funds and Replace a key
    setHidden($("move-empty"), shown);
    setHidden(form("withdraw"), !shown);
    setDisabled($("wd-go"), busy || !live() || !shown);
    setHidden($("replace-empty"), shown);
    setHidden(form("replace"), !shown);
    setDisabled($("key-go"), busy || !live() || !shown);
    for (let i = 0; i < 3; i++) {
      const k = S.vault?.keys?.[i];
      setText($(`replace-label-${i}`), k ? `${keyName(i)} · ${short(k, 6, 4)}` : keyName(i));
    }
    const wdNote = $("wd-note");
    const wdAsset = radio(form("withdraw"), "asset");
    setText(wdNote, wdAsset === "token" && !(S.token.address && S.token.meta) ? "Enter the token contract in “Another ERC-20 token” in the vault above first." : "");

    // The request
    const r = S.req;
    const panel = document.getElementById("request");
    setHidden(panel, !r);
    if (r) {
      const n = r.approvals.length;
      const count = $("req-count");
      count.dataset.state = r.sent ? "live" : r.flag ? "error" : n === 2 ? "live" : "checking";
      setText(count, r.sent ? "Sent" : `${n} of 2 signatures`);
      setHtml($("req-summary"), requestSummary(r));
      setHidden($("req-flag"), !r.flag);
      setText($("req-flag"), r.flag);
      const open = !r.flag && !r.sent;
      setHidden($("sign-box"), !open || n >= 2);
      setText($("sign-title"), n === 0 ? "Sign with a key" : "Sign with another key here");
      const saved = savedFor(r);
      setHidden($("src-saved-option"), !saved.length);
      const box = signBox();
      const src = radio(box, "source");
      if (src === "saved" && !saved.length) box.querySelector('input[name="source"][value="saved"]').checked = false;
      setHidden($("src-saved"), radio(box, "source") !== "saved");
      setHidden($("src-file"), radio(box, "source") !== "file");
      setHidden($("src-paper"), radio(box, "source") !== "paper");
      const select = box.querySelector('select[name="savedKey"]');
      const options = saved.map((s) => `<option value="${esc(s.id)}">${esc(`${keyName(r.keys.indexOf(s.id))} · ${savedLabel(s)}`)}</option>`).join("");
      if (select.dataset.html !== options) {
        select.innerHTML = options;
        select.dataset.html = options;
      }
      for (let i = 0; i < 3; i++) {
        const input = box.querySelector(`input[name="paperIndex"][value="${i}"]`);
        const signed = r.approvals.some((a) => a.index === i);
        setDisabled(input, signed);
        if (signed && input.checked) input.checked = false;
        setText($(`paper-label-${i}`), `${keyName(i)} · ${short(r.keys?.[i] || "", 6, 4)}${signed ? " (signed)" : ""}`);
      }
      setDisabled(box.querySelector('[data-action="sign"]'), busy);
      setHidden($("share-box"), !open || n < 1);
      const json = n ? requestJson(r) : "";
      if ($("request-text").value !== json) $("request-text").value = json;
      setHidden($("send-box"), !open || n < 2);
      const sendButton = main.querySelector('[data-action="send"]');
      setHidden(sendButton, !hasWallet);
      setHidden($("send-connect"), hasWallet);
      setDisabled(sendButton, busy);
      setText($("req-status"), S.reqStatus);
      setText($("req-error"), S.reqError);
      setHtml($("req-result"), r.sent ? `<div class="rc-result" role="status"><p><strong>${esc(r.sent.title)}</strong> ${txLink(r.sent.hash)}</p>${facts(r.sent.rows)}</div>` : "");
      const discard = main.querySelector('[data-action="discard"]');
      setText(discard, r.sent || r.flag ? "Close" : "Discard this request");
      setDisabled(discard, busy);
      main.querySelectorAll('[data-action="download-request"], [data-action="copy-request"]').forEach((b) => setDisabled(b, busy));
    }

    // Open a shared request
    setDisabled($("import-go"), busy || !live());
    setText($("import-error"), S.importError);
  }

  /* ---------- Events ---------- */
  main.addEventListener("click", async (e) => {
    const button = e.target.closest("[data-action]");
    const action = button?.dataset.action;
    if (!action || button.disabled) return;
    if (action === "recheck") checkChain();
    else if (action === "make-file") makeKey("recovery");
    else if (action === "make-paper") makeKey("paper");
    else if (action === "download-key") {
      const m = S.made[Number(button.dataset.index)];
      if (m?.file) download(m.name, m.file);
    } else if (action === "use-key") {
      const m = S.made[Number(button.dataset.index)];
      if (m) useInVault(m.identity);
    } else if (action === "show-opened" && S.open.vault) {
      field("find", "vault").value = S.open.vault;
      loadVault(S.open.vault);
      document.getElementById("vault").scrollIntoView({ block: "start" });
    } else if (action === "recent") {
      field("find", "vault").value = button.dataset.id;
      loadVault(button.dataset.id);
    } else if (action === "refresh" && S.vault?.id) {
      loadVault(S.vault.id, { keep: true });
      refreshTotals();
    } else if (action === "sign") signRequest();
    else if (action === "send") sendRequest();
    else if (action === "download-request" && S.req?.approvals.length) {
      download(requestFileName(S.req), requestJson(S.req));
      S.reqStatus = "Request file downloaded. Send it to the holder of another key of this vault.";
      render();
    } else if (action === "copy-request" && S.req?.approvals.length) {
      const ok = await copyText(requestJson(S.req));
      if (!ok) $("request-text").select();
      S.reqStatus = ok ? "Request copied. Send it to the holder of another key of this vault." : "Select the request text below and copy it.";
      render();
    } else if (action === "discard") {
      S.req = null;
      S.reqStatus = S.reqError = "";
      render();
    }
  });
  main.addEventListener("submit", (e) => {
    const f = e.target.closest("form[data-form]");
    if (!f) return;
    e.preventDefault();
    const name = f.dataset.form;
    if (name === "open") openVault();
    else if (name === "find") findVault();
    else if (name === "deposit") deposit();
    else if (name === "withdraw") prepareWithdraw();
    else if (name === "replace") prepareReplace();
    else if (name === "import") {
      const text = field("import", "text").value;
      const file = field("import", "file")?.files?.[0];
      if (!text.trim() && file) {
        if (file.size > MAX_REQUEST) {
          S.importError = "This file is larger than any request the site writes.";
          return render();
        }
        file.text().then(importRequest, () => ((S.importError = "The file could not be read."), render()));
      } else importRequest(text);
    }
  });
  main.addEventListener("input", (e) => {
    const t = e.target;
    const name = t.closest("form[data-form]")?.dataset.form;
    if (name === "open" && /^k[012]$/.test(t.name)) {
      S.open.flow = "";
      checkOpen();
    } else if (t.id === "rc-token") {
      clearTimeout(tokenTimer);
      tokenTimer = setTimeout(lookupToken, 300);
    } else if (name === "withdraw") {
      $("wd-error").textContent = "";
      render();
    } else if (name === "replace") $("key-error").textContent = "";
    else if (name === "import") {
      // The text and the file are two ways to give one request: the one used last counts.
      const file = field("import", "file");
      if (t.name === "text" && file?.files?.length) {
        file.value = "";
        Site.syncFile?.(file);
      }
      if (S.importError) {
        S.importError = "";
        render();
      }
    } else if (t.closest('[data-rc="sign-box"]') && S.reqError) {
      S.reqError = "";
      render();
    }
  });
  main.addEventListener("change", (e) => {
    const t = e.target;
    if (t.id === "rc-saved" && t.value) {
      field("open", "k0").value = t.value;
      t.value = "";
      S.open.flow = "";
      checkOpen();
    } else if (t.name === "source" || t.name === "asset" || t.name === "paperIndex") {
      S.reqError = "";
      render();
    } else if (t.name === "file" && t.closest('form[data-form="import"]')) {
      if (t.files?.length) field("import", "text").value = "";
      S.importError = "";
      render();
    }
  });
  wallet.on(() => render());

  // The "Valid for" choices.
  for (const select of $$("window")) select.innerHTML = WINDOWS.map(([s, label]) => `<option value="${s}"${s === DEFAULT_WINDOW ? " selected" : ""}>${esc(label)}</option>`).join("");
  $$("veriq-option").forEach((el) => {
    const input = el.querySelector("input");
    el.textContent = ` ${TICKER}`;
    el.prepend(input);
  });
  const askedVault = parseId(new URLSearchParams(Site.search()).get("vault"));
  if (askedVault) field("find", "vault").value = askedVault;
  render();
  loadSaved();
  checkChain();
  V?.signer?.preload();
})();
