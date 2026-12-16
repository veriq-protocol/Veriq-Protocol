/* First steps on the testnet: a five-step checklist that ticks itself off. Steps 1 and 2 are read from
   this browser (the encrypted identity in IndexedDB, and the note the Identity page keeps when a backup
   was exported); steps 3 to 5 from the registry and vault contracts on the testnet, through the public
   RPC. Nothing is signed or sent. */
(() => {
  "use strict";
  const { esc, explorerUrl, formatEth, EVM, scanAddress } = window.Site;
  const V = window.Veriq;
  const root = document.querySelector("main.start-page");
  if (!root) return;
  const $ = (k) => root.querySelector(`[data-start="${k}"]`);
  const progress = $("progress");
  const switchBox = $("switch");
  const select = $("select");
  const input = $("wallet");
  const refresh = $("refresh");
  const balance = $("balance");
  const list = $("steps");
  const message = $("message");
  const faucetHtml = balance.innerHTML;

  const DB_NAME = "veriq-identity-v1";
  const STORE = "encrypted-identities";
  const EXPORT_KEY = (address) => `veriq-identity-exported:${address}`;
  const DEPLOYED_AT = { 4663: 134805431, 46630: 163407912 };
  const SPAN = 9_999_000;
  const onTestnet = !!EVM?.testnet;
  const link = (path) => window.Site.href(window.Site.withNetwork(path));
  const short = (a) => (a ? `${a.slice(0, 8)}…${a.slice(-6)}` : "");
  const shortId = (id) => (id ? `${V.PREFIX}${String(id).replace(/^0x/, "").slice(0, 8)}…` : "");

  const STEPS = [
    {
      key: "identity",
      title: "Create an identity",
      text: "Make an ML-DSA-44 key pair on the Identity page. The key is created in this browser and saved here, encrypted with your passphrase.",
      action: ["/identity", "Open Identity"],
    },
    {
      key: "backup",
      title: "Save the encrypted backup",
      text: "Export the encrypted backup file from the Identity page and keep it away from this device. It is the only way back to the key if this browser’s data is cleared.",
      action: ["/identity", "Export the backup"],
    },
    {
      key: "register",
      title: "Register on the testnet",
      text: "Bind the identity to your wallet in the registry contract. The contract checks an ML-DSA-44 signature before it accepts the binding.",
      action: ["/identity", "Register"],
    },
    {
      key: "transfer",
      title: "Send an attested transfer",
      text: "Send a small amount of testnet ETH from the Wallet page. The registry forwards it only after it has verified your ML-DSA-44 signature.",
      action: ["/wallet", "Open Wallet"],
    },
    {
      key: "deposit",
      title: "Make a small vault deposit",
      text: "Deposit a little testnet ETH into the vault. It can leave the vault only with a withdrawal signed by your ML-DSA-44 key.",
      action: ["/vault", "Open Vault"],
    },
  ];

  /* ---------- This browser ---------- */
  async function hasDb() {
    if (!indexedDB.databases) return true;
    try {
      return (await indexedDB.databases()).some((d) => d.name === DB_NAME);
    } catch {
      return true;
    }
  }
  // Identities saved by the Identity page: [{ wallet, address, createdAt }], public parts only.
  async function localIdentities() {
    if (!window.indexedDB || !(await hasDb())) return [];
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onerror = () => reject(new Error("This browser’s storage could not be read."));
      req.onsuccess = () => resolve(req.result);
    });
    try {
      const values = await new Promise((resolve, reject) => {
        const req = db.transaction(STORE).objectStore(STORE).getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => reject(new Error("This browser’s storage could not be read."));
      });
      const out = [];
      for (const raw of values) {
        try {
          const id = JSON.parse(raw)?.identity;
          const wallet = scanAddress(String(id?.wallet || ""));
          if (wallet && V.IDENTITY_RE.test(String(id.address))) out.push({ wallet, address: id.address, createdAt: id.createdAt || "" });
        } catch {}
      }
      return out.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    } finally {
      db.close();
    }
  }
  function exported(address) {
    try {
      return !!localStorage.getItem(EXPORT_KEY(address));
    } catch {
      return false;
    }
  }

  /* ---------- The testnet ---------- */
  async function deposits(identityId, signal) {
    const vault = V.deployments.contracts.vault?.address;
    const latest = Number.parseInt(await window.Site.rpc("eth_blockNumber", [], signal), 16);
    const from = DEPLOYED_AT[EVM.chainId] ?? Math.max(0, latest - SPAN);
    const topic = V.topic(V.EVENTS.Deposited);
    const out = [];
    for (let start = from; start <= latest; start += SPAN + 1) {
      const end = Math.min(latest, start + SPAN);
      const part = await window.Site.rpc(
        "eth_getLogs",
        [{ address: vault, topics: [topic, identityId.toLowerCase()], fromBlock: "0x" + start.toString(16), toBlock: end === latest ? "latest" : "0x" + end.toString(16) }],
        signal,
      );
      if (!Array.isArray(part)) throw new Error("The RPC returned an unexpected answer.");
      out.push(...part);
    }
    return out;
  }

  /* ---------- Render ---------- */
  let shown = null; // the states last drawn
  function render(states) {
    shown = states;
    let firstOpen = true;
    const done = states.filter((s) => s.done).length;
    progress.textContent = `${done} of ${STEPS.length} done`;
    list.innerHTML = STEPS.map((step, i) => {
      const s = states[i];
      const label = s.done ? "Done" : s.pending ? "Checking" : s.state || "To do";
      let action = "";
      if (!s.done && !s.pending) {
        action = `<div class="deploy-actions"><a class="deploy-button${firstOpen ? " deploy-button--primary" : ""}" href="${esc(link(step.action[0]))}">${esc(step.action[1])}</a></div>`;
        firstOpen = false;
      }
      return (
        `<li class="deploy-item" data-step="${step.key}" data-done="${!!s.done}"><div class="deploy-item-main"><span class="deploy-index">${s.done ? "✓" : i + 1}</span>` +
        `<div><h3>${esc(step.title)}</h3><p>${esc(step.text)}</p>${s.note ? `<small>${s.note}</small>` : ""}</div>` +
        `<span class="deploy-state">${esc(label)}</span></div>${action}</li>`
      );
    }).join("");
    if (done === STEPS.length) {
      message.dataset.error = "false";
      message.textContent = "All five steps are done on the testnet. You have used every part of the protocol with ETH that has no value.";
    }
  }

  let identities = [];
  let current = null;

  function chosenWallet() {
    const typed = input.value.trim();
    if (typed) return scanAddress(typed);
    if (!select.hidden && select.value) return select.value;
    return identities[0]?.wallet || window.Site.wallet?.address?.toLowerCase() || null;
  }

  async function check() {
    current?.abort();
    const controller = new AbortController();
    current = controller;
    const { signal } = controller;
    // A check this one replaces never resets the button itself, so every check starts with it enabled.
    refresh.disabled = false;
    message.textContent = "";
    message.dataset.error = "false";
    const typed = input.value.trim();
    const wallet = chosenWallet();
    if (typed && !wallet) {
      message.dataset.error = "true";
      message.textContent = "Enter a valid wallet address (0x followed by 40 hex characters).";
      // Steps left "Checking" by the check this one replaced.
      if (shown?.some((st) => st.pending)) render(shown.map((st) => (st.pending ? { done: false, state: "To do", note: "Enter a valid wallet address above to check this step." } : st)));
      return;
    }
    const local = wallet ? identities.find((x) => x.wallet === wallet) : identities[0];
    const states = STEPS.map(() => ({ done: false }));

    // Steps 1 and 2: this browser.
    if (local) {
      states[0] = { done: true, note: `Saved for wallet <code>${esc(short(local.wallet))}</code> · identity <code>${esc(shortId(V.identityId(local.address)))}</code>` };
      states[1] = exported(local.address) ? { done: true, note: "This browser exported or restored a backup of this identity." } : { done: false, note: "No backup of this identity has been exported from this browser yet." };
    } else {
      states[0] = { done: false, note: identities.length ? `This browser has no identity for wallet <code>${esc(short(wallet))}</code>.` : "No identity is saved in this browser yet." };
      states[1] = { done: false, note: "Comes after step 1." };
    }

    if (!wallet) {
      for (const i of [2, 3, 4]) states[i] = { done: false, state: "To do", note: "Create an identity, or enter a wallet address above to check it." };
      render(states);
      balance.innerHTML = faucetHtml;
      return;
    }
    if (!onTestnet) {
      for (const i of [2, 3, 4]) states[i] = { done: false, state: "Testnet", note: "Read from the testnet. Switch networks above to check this step." };
      render(states);
      return;
    }

    for (const i of [2, 3, 4]) states[i] = { pending: true };
    render(states);
    refresh.disabled = true;
    try {
      if (!V) throw new Error("The contract library did not load. Reload the page.");
      const st = await V.status(signal);
      if (!st.registry || !st.vault) throw new Error(`The ${window.SITE.short} contracts are not deployed on ${EVM.name}.`);
      const [rec, transfers, wei] = await Promise.all([
        V.registry.identityOf(wallet, signal),
        V.registry.transferCount(wallet, signal),
        window.Site.rpc("eth_getBalance", [wallet, "latest"], signal),
      ]);
      const eth = formatEth(BigInt(wei || "0x0"));
      balance.innerHTML =
        `Wallet <a href="${esc(explorerUrl("address", wallet))}" target="_blank" rel="noreferrer"><code>${esc(short(wallet))}</code></a> holds <strong>${esc(eth)} ${esc(EVM.currency)}</strong> on the testnet. ` +
        faucetHtml;

      if (rec.registered) {
        const matches = !local || V.identityId(local.address).toLowerCase() === String(rec.identity).toLowerCase();
        states[2] = {
          done: true,
          note: `Registered identity <code>${esc(shortId(rec.identity))}</code>${matches ? "" : " · not the identity saved in this browser for this wallet"}`,
        };
      } else states[2] = { done: false, note: `No identity is registered for <code>${esc(short(wallet))}</code> on the testnet.` };

      states[3] = transfers > 0 ? { done: true, note: `${transfers.toLocaleString("en-US")} attested transfer${transfers === 1 ? "" : "s"} from this wallet.` } : { done: false, note: "No attested transfer from this wallet yet." };

      const idForVault = rec.registered ? rec.identity : local ? V.identityId(local.address) : null;
      if (idForVault) {
        const logs = await deposits(idForVault, signal);
        if (logs.length) {
          const last = logs[logs.length - 1];
          states[4] = {
            done: true,
            note: `${logs.length.toLocaleString("en-US")} deposit${logs.length === 1 ? "" : "s"} for this identity · <a href="${esc(explorerUrl("tx", last.transactionHash))}" target="_blank" rel="noreferrer">latest ↗</a>`,
          };
        } else states[4] = { done: false, note: "No vault deposit for this identity yet." };
      } else states[4] = { done: false, note: "Comes after step 3: deposits are held per identity." };
      render(states);
    } catch (err) {
      if (signal.aborted) return;
      for (const i of [2, 3, 4]) if (states[i].pending) states[i] = { done: false, state: "Unknown", note: "Could not be read." };
      render(states);
      message.dataset.error = "true";
      message.textContent = err instanceof Error && !(err instanceof TypeError) ? err.message : `Could not reach ${EVM.name}. Check your connection and check again.`;
    } finally {
      if (current === controller) refresh.disabled = false;
    }
  }

  async function init() {
    if (!onTestnet && window.Site.NETWORKS?.testnet) {
      switchBox.hidden = false;
      $("to-testnet").addEventListener("click", () => window.Site.setNetwork("testnet"));
    }
    try {
      identities = await localIdentities();
    } catch (err) {
      message.dataset.error = "true";
      message.textContent = err.message;
    }
    if (identities.length > 1) {
      select.innerHTML = identities.map((x) => `<option value="${esc(x.wallet)}">${esc(`${short(x.wallet)} · ${shortId(V.identityId(x.address))}`)}</option>`).join("");
      select.hidden = false;
      input.placeholder = "Or another wallet address (0x…)";
    }
    const asked = new URLSearchParams(window.Site.search()).get("wallet");
    if (asked && scanAddress(asked)) input.value = scanAddress(asked);
    check();
  }

  select.addEventListener("change", () => {
    input.value = "";
    check();
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      check();
    }
  });
  input.addEventListener("change", check);
  refresh.addEventListener("click", check);
  window.addEventListener("site:wallet", () => {
    if (!identities.length && !input.value.trim()) check();
  });
  init();
})();
