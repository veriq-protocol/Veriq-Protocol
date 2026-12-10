/* Scanner page: read-only inspection of any address on the configured EVM chain (public RPC data,
   or on an EVM chain's public RPC when the site config names one. */
(() => {
  "use strict";
  const { esc, explorerUrl, scanAddress, addressHint } = window.Site;
  const SITE = window.SITE || {};
  const EVM = window.Site.EVM; // { name, chainId, rpc, explorer, currency } or null

  const main = document.querySelector("main.scan-workspace");
  if (!main) return;
  const form = main.querySelector(".scan-form");
  const input = form.querySelector("#scanner-address");
  const control = form.querySelector(".scan-control");
  const submit = form.querySelector(".scan-submit");
  const note = form.querySelector("#scan-input-note");
  const output = main.querySelector(".scan-output");

  /* ---------- Constants ---------- */
  const RECENT_KEY = "veriq-scans-v1";
  const RECENT_MAX = 12;
  const EVIDENCE_MS = 11000;
  const CLIENT_TIMEOUT_MS = 18000;
  const CACHE_MS = { complete: 45000, partial: 15000 };
  const TOKEN_LIST_MAX = 50;
  const TOKEN_MS = 7000;

  const LEVELS = [
    { id: "PQ_ENFORCED", label: "PQ Enforced", description: "A contract requires a post-quantum signature to move the assets." },
    { id: "PQ_ATTESTED", label: "PQ Attested", description: "At least one outgoing transfer was gated by a post-quantum signature verified on-chain." },
    { id: "IDENTITY_LINKED", label: "Identity Linked", description: `A ${SITE.short} Identity is registered to this address.` },
    { id: "CLASSICAL", label: "Classical", description: "Native ECDSA (secp256k1) authorization only." },
    { id: "UNDETERMINED", label: "Undetermined", description: "Contract code or incomplete evidence: the protection depends on rules this scan cannot read." },
  ];
  const levelLabel = (id) => LEVELS.find((l) => l.id === id)?.label ?? "Undetermined";
  const CHECKS = [
    { id: "account", title: "Account classification", description: "Tell a key-controlled account from a contract or an EIP-7702 delegated account." },
    { id: "exposure", title: "Public key exposure", description: "Determine whether the secp256k1 public key can be recovered from signatures." },
    { id: "history", title: "Signature history", description: `Count the transactions this address has signed on ${EVM.name}.` },
    { id: "identity", title: "Post-quantum identity", description: `Look this address up in the ${SITE.short} registry contract.` },
    { id: "attestations", title: "PQ attestations", description: "Count proofs and transfers this address had verified on-chain with ML-DSA-44." },
    { id: "assets", title: "Assets", description: `Read the ${EVM.currency} balance and ERC-20 token balances.` },
  ];
  const SUMMARY = {
    PQ_ENFORCED: "A contract requires a post-quantum signature to move these assets.",
    PQ_ATTESTED: `This address has sent transfers that only executed because its ML-DSA-44 key signed them. Its ${EVM.currency} is still held by an ECDSA key, so a quantum attacker who recovers that key could move it directly.`,
    IDENTITY_LINKED: `A ${SITE.short} Identity is registered to this address. The link adds a post-quantum key next to the wallet; ${EVM.name} still authorizes transfers with ECDSA.`,
    CLASSICAL: "A secp256k1 key controls this account. An ECDSA signature authorizes every transfer, and no post-quantum control was observed.",
    UNDETERMINED: "This address holds contract code. Its protection depends on the contract’s rules and on the keys of whoever can call or upgrade it.",
  };

  /* ---------- Helpers ---------- */
  const short = (a) => `${a.slice(0, 8)}…${a.slice(-6)}`;
  function formatAmount(value, decimals = 9) {
    const s = String(value).padStart(decimals + 1, "0");
    if (!decimals) return s;
    const frac = s.slice(-decimals).replace(/0+$/, "");
    return s.slice(0, -decimals) + (frac ? `.${frac}` : "");
  }
  function anySignal(signals) {
    if (AbortSignal.any) return AbortSignal.any(signals);
    const c = new AbortController();
    for (const s of signals) {
      if (s.aborted) {
        c.abort(s.reason);
        break;
      }
      s.addEventListener("abort", () => c.abort(s.reason), { once: true });
    }
    return c.signal;
  }
  const timeoutSignal = (ms) => (AbortSignal.timeout ? AbortSignal.timeout(ms) : (() => {
    const c = new AbortController();
    setTimeout(() => c.abort(new DOMException("Timed out", "TimeoutError")), ms);
    return c.signal;
  })());

  /* ---------- Chain reads ---------- */
  const cache = new Map();
  async function evmCall(method, params, signal) {
    const res = await window.Site.rpcFetch(method, params, signal);
    if (!res.ok) throw new Error(`${EVM.name} RPC answered with HTTP ${res.status}. Try again shortly.`);
    const body = await res.json();
    if (body.error) throw new Error(`${EVM.name} RPC error: ${body.error.message || "unknown"}.`);
    return body.result;
  }
  const hexInt = (v) => BigInt(typeof v === "string" && /^0x[0-9a-f]*$/i.test(v) ? (v === "0x" ? "0x0" : v) : "0x0");
  // EIP-7702: an EOA that delegates to code carries 0xef0100 followed by the target address.
  const DELEGATION = /^0xef0100([0-9a-f]{40})$/;

  // Registry record of the address, when the Veriq contracts are deployed.
  async function readIdentity(address, signal) {
    const V = window.Veriq;
    if (!V) return { availability: "unavailable", reason: "The post-quantum library did not load." };
    try {
      const st = await V.status(signal);
      if (!st.registry) return { availability: "undeployed" };
      const rec = await V.registry.identityOf(address, signal);
      // The nonce also counts bindings, unbinds and proofs, so transfers come from their own counter.
      const transfers = rec.nonce ? await V.registry.transferCount(address, signal) : 0;
      // ETH this identity holds in the vault: only its ML-DSA-44 key can withdraw it.
      let vault = null;
      if (rec.registered && st.vault) vault = await V.vault.balanceOf(rec.identity, V.ETH, signal).catch(() => null);
      return { availability: "complete", ...rec, nonce: Number(rec.nonce), transfers, vault };
    } catch (err) {
      if (signal.aborted) throw err;
      return { availability: "unavailable", reason: err.message };
    }
  }

  // ERC-20 balances. The explorer's API knows every token; when it cannot be reached, fall back to
  // reading the project's own token (site config) straight from the chain.
  async function readTokens(address, signal) {
    const out = { availability: "unavailable", source: "", list: [] };
    // The explorer can be slow for busy addresses; give it its own, shorter deadline.
    const own = anySignal([signal, timeoutSignal(TOKEN_MS)]);
    try {
      const res = await fetch(`${EVM.explorer.replace(/\/$/, "")}/api/v2/addresses/${address}/token-balances`, { signal: own, headers: { accept: "application/json" } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const rows = await res.json();
      if (!Array.isArray(rows)) throw new Error("Unexpected response");
      out.list = rows
        .filter((r) => r?.token?.address_hash && (r.token.type === "ERC-20" || !r.token.type) && r.value && r.value !== "0")
        .map((r) => {
          const decimals = Number(r.token.decimals ?? 18) || 0;
          const amount = Number(r.value) / 10 ** decimals;
          const rate = Number(r.token.exchange_rate);
          return {
            address: String(r.token.address_hash).toLowerCase(),
            symbol: String(r.token.symbol || "?").slice(0, 16),
            name: String(r.token.name || "").slice(0, 48),
            value: String(r.value),
            decimals,
            usd: Number.isFinite(rate) && rate > 0 ? amount * rate : null,
            priced: Number.isFinite(rate) && rate > 0,
          };
        })
        .sort((a, b) => (b.usd ?? -1) - (a.usd ?? -1))
        .slice(0, TOKEN_LIST_MAX);
      out.availability = "complete";
      out.source = "explorer";
      return out;
    } catch (err) {
      if (signal.aborted) throw err;
    }
    const ca = window.Site.validAddress(SITE.ca);
    if (ca && window.Veriq) {
      try {
        const [meta, value] = await Promise.all([window.Veriq.erc20.meta(ca, signal), window.Veriq.erc20.balanceOf(ca, address, signal)]);
        if (value > 0n) out.list.push({ address: ca, symbol: meta.symbol || SITE.token?.ticker || "TOKEN", name: meta.name || "", value: value.toString(), decimals: meta.decimals ?? 18, usd: null });
        out.availability = "partial";
        out.source = "chain";
      } catch {}
    }
    return out;
  }

  /* Veriq's own contracts. Their rules are known from the verified source: no owner, admin key or upgrade
     path, and every ML-DSA-44 signature is checked on-chain by the verifier. */
  const VERIQ = {
    verifier: {
      summary: `${SITE.short} ML-DSA-44 verifier. It checks post-quantum signatures for the registry and the vault, holds no funds, and has no owner, admin key or upgrade path.`,
      enforcement: "Verifies ML-DSA-44 signatures (FIPS 204)",
    },
    registry: {
      summary: `${SITE.short} identity registry. It binds wallets to ML-DSA-44 identities and checks every signature on-chain through the verifier. It holds no funds of its own and has no owner, admin key or upgrade path.`,
      enforcement: "Checks an ML-DSA-44 signature for every registry action",
    },
    vault: {
      summary: `${SITE.short} vault. Funds here are held per identity and leave only with a valid ML-DSA-44 signature, checked on-chain by the verifier. The contract has no owner, admin key or upgrade path.`,
      enforcement: "Withdrawals need an ML-DSA-44 signature checked on-chain",
    },
  };
  function veriqContract(address) {
    const list = window.Veriq?.deployments?.contracts || {};
    const key = Object.keys(list).find((k) => String(list[k].address).toLowerCase() === address && VERIQ[k]);
    return key ? { key, name: list[key].contract || list[key].name || key } : null;
  }

  async function scanEvm(address, outer) {
    const hit = cache.get(address);
    if (hit && hit.expires > Date.now()) return { scan: hit.scan, cached: true };
    const scannedAt = new Date().toISOString();
    const evidence = anySignal([outer, timeoutSignal(EVIDENCE_MS)]);
    let answers;
    try {
      answers = await Promise.all([
        evmCall("eth_chainId", [], evidence),
        evmCall("eth_blockNumber", [], evidence),
        evmCall("eth_getTransactionCount", [address, "latest"], evidence),
        evmCall("eth_getBalance", [address, "latest"], evidence),
        evmCall("eth_getCode", [address, "latest"], evidence),
        readIdentity(address, evidence),
        readTokens(address, evidence),
      ]);
    } catch (err) {
      outer.throwIfAborted();
      if (evidence.aborted) throw new Error(`${EVM.name} RPC did not answer in time. Try again.`);
      throw err;
    }
    const [chainId, block, nonce, balance, code, identity, tokens] = answers;
    const chain = Number(hexInt(chainId));
    if (chain !== Number(EVM.chainId)) throw new Error(`The RPC endpoint answered for chain ${chain}, not ${EVM.name} (${EVM.chainId}).`);
    const bytecode = String(code || "0x").toLowerCase();
    const delegation = bytecode.match(DELEGATION);
    const contract = bytecode !== "0x" && !delegation;
    const sent = Number(hexInt(nonce));
    const exposure = contract ? "contract" : delegation || sent > 0 ? "exposed" : "hidden";
    const type = contract ? "Contract" : delegation ? "Delegated account (EIP-7702)" : "Externally owned account";
    const evm = {
      chainId: chain,
      block: Number(hexInt(block)),
      nonce: sent,
      wei: hexInt(balance).toString(),
      codeBytes: Math.max(0, (bytecode.length - 2) / 2),
      delegate: delegation ? `0x${delegation[1]}` : null,
      type,
    };
    const registered = identity.availability === "complete" && identity.registered;
    const veriq = contract ? veriqContract(address) : null;
    const protection = contract ? (veriq?.key === "vault" ? "PQ_ENFORCED" : "UNDETERMINED") : identity.availability === "complete" && identity.transfers > 0 ? "PQ_ATTESTED" : registered ? "IDENTITY_LINKED" : "CLASSICAL";
    const partial = identity.availability === "unavailable" || tokens.availability !== "complete";
    const scan = { kind: "evm", address, network: EVM.name, scannedAt, protection, exposure, evm, identity, tokens, partial, veriq };
    cache.set(address, { scan, expires: Date.now() + (partial ? CACHE_MS.partial : CACHE_MS.complete) });
    return { scan, cached: false };
  }

  /* ---------- Recent scans (this browser) ---------- */
  function loadRecent() {
    try {
      const list = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
      if (!Array.isArray(list)) return [];
      return list
        .filter(
          (s) =>
            s &&
            typeof s.address === "string" &&
            scanAddress(s.address) === s.address &&
            s.network === EVM.name &&
            typeof s.scannedAt === "string" &&
            Number.isFinite(Date.parse(s.scannedAt)) &&
            LEVELS.some(({ id }) => id === s.protection),
        )
        .slice(0, RECENT_MAX)
        .map(({ address, network, scannedAt, protection }) => ({ address, network, scannedAt, protection }));
    } catch {
      return [];
    }
  }
  function saveRecent({ address, network, scannedAt, protection }) {
    const list = [{ address, network, scannedAt, protection }, ...loadRecent().filter((s) => s.address !== address || s.network !== network)].slice(0, RECENT_MAX);
    try {
      localStorage.setItem(RECENT_KEY, JSON.stringify(list));
    } catch {}
    return list;
  }

  /* ---------- Markup ---------- */
  function mark(level) {
    const i = LEVELS.findIndex(({ id }) => id === level);
    return (
      `<svg aria-hidden="true" class="scan-mark" viewBox="0 0 16 16" width="16" height="16">` +
      `<rect x="1.5" y="1.5" width="13" height="13" fill="${i === 0 ? "currentColor" : "none"}" stroke="currentColor"></rect>` +
      (i === 1 ? `<path d="m2 8 6-6m-6 13L15 2m-7 13 7-7" stroke="currentColor"></path>` : "") +
      (i === 2 ? `<rect x="5" y="5" width="6" height="6" fill="currentColor"></rect>` : "") +
      (i === 4 ? `<path d="M5 8h6" stroke="currentColor"></path>` : "") +
      `</svg>`
    );
  }
  const panel = (title, note, body) =>
    `<section class="scan-panel"><header class="scan-strip"><h2>${esc(title)}</h2>${note ? `<span>${esc(note)}</span>` : ""}</header><div class="scan-panel-body">${body}</div></section>`;
  const details = (rows) => `<dl class="scan-details">${rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${v}</dd></div>`).join("")}</dl>`;
  const txt = (v) => esc(String(v));

  function recentPanel(scans, busy) {
    const body = scans.length
      ? `<ul class="scan-recent">${scans
          .map(
            (s) =>
              `<li><button type="button"${busy ? ' disabled=""' : ""} title="${esc(s.address)}"><code>${esc(s.address.slice(0, 8))}…${esc(
                s.address.slice(-6),
              )}</code><span>${esc(levelLabel(s.protection))}</span><span class="scan-muted">${esc(s.network)} · ${esc(
                new Date(s.scannedAt).toLocaleString("en-US"),
              )}</span></button></li>`,
          )
          .join("")}</ul><div class="scan-recent-footer"><p class="scan-muted">Previous findings may be outdated.</p><button class="scan-text-button" type="button">Clear history</button></div>`
      : `<div class="scan-empty"><strong>No scans yet</strong><p>Wallets you inspect will appear here.</p></div>`;
    return panel("Recent scans", "This browser", body);
  }

  function defaultGrid(scans) {
    const checks = CHECKS.map(
      (c) => `<li><i aria-hidden="true"></i><div><strong>${esc(c.title)}</strong><p>${esc(c.description)}</p></div></li>`,
    ).join("");
    const levels = LEVELS.map((l) => `<li>${mark(l.id)}<div><strong>${esc(l.label)}</strong><p>${esc(l.description)}</p></div></li>`).join("");
    return (
      `<div class="scan-grid"><div>${panel("What we inspect", "06 checks", `<ul class="scan-checklist">${checks}</ul>`)}</div>` +
      `<div>${panel("Protection levels", "", `<ul class="scan-levels">${levels}</ul><p class="scan-panel-note">Levels summarize observable evidence at the time of the scan.</p>`)}` +
      `${recentPanel(scans, false)}</div></div>`
    );
  }

  function scanningView(address) {
    const queued = CHECKS.map((c) => `<li><i aria-hidden="true"></i><strong>${esc(c.title)}</strong><span>Pending evidence</span></li>`).join("");
    return panel(
      "Inspecting wallet",
      "Read-only",
      `<p class="scan-executing" role="status"><span aria-hidden="true"></span>Reading chain and registry evidence…</p><code class="scan-full-address">${esc(
        address,
      )}</code><ul class="scan-checklist scan-queued">${queued}</ul>`,
    );
  }

  /* ---------- Assets and identity ---------- */
  const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 });
  function tokenListInner(tokens, expanded) {
    const list = tokens.list;
    let body;
    if (list.length) {
      body = `<ul class="scan-data-list">${list
        .slice(0, expanded ? TOKEN_LIST_MAX : 6)
        .map(
          (t) =>
            `<li><span><a href="${esc(explorerUrl("token", t.address))}" title="${esc(t.address)}" target="_blank" rel="noreferrer"><code>${esc(t.symbol)}</code> ↗</a><small>${esc(
              (t.name ? t.name + " · " : "") + short(t.address),
            )}</small></span><code>${esc(formatNative(t.value, t.decimals))}<small>${t.usd !== null ? ` ≈ ${esc(usd.format(t.usd))}` : " · no market price"}</small></code></li>`,
        )
        .join("")}</ul>`;
    } else
      body = `<p class="scan-muted">${
        tokens.availability === "complete" ? "No ERC-20 balances." : "The token list could not be read from the explorer right now. Scan again in a moment."
      }</p>`;
    const toggle = list.length > 6 ? `<button class="scan-text-button" type="button" data-tokens-toggle>${expanded ? "Show fewer" : `Show all ${list.length} tokens`}</button>` : "";
    return `<h3>ERC-20 tokens</h3>${body}${toggle}`;
  }
  function assetsView(scan) {
    const t = scan.tokens;
    const total = t.list.reduce((n, x) => n + (x.usd ?? 0), 0);
    return panel(
      "Assets",
      t.availability === "complete" ? "Read" : "Partial",
      details([
        [`${EVM.currency}`, `${txt(formatNative(scan.evm.wei))}`],
        ["Tokens with a balance", t.availability === "unavailable" ? "Unavailable" : txt(t.list.length)],
        ...(total > 0 ? [["Token value (explorer prices)", txt(usd.format(total))]] : []),
      ]) +
        `<section class="scan-token-group">${tokenListInner(t, false)}</section>` +
        `<p class="scan-panel-note">${[
          t.source === "explorer"
            ? "Token balances come from the Blockscout explorer; prices are its estimates. Anyone can send tokens to any address, and a token without a market price may be spam that copies a real name."
            : t.source === "chain"
              ? `Token balances are read from ${esc(EVM.name)} directly.`
              : "",
          scan.veriq?.key === "vault"
            ? "Assets here leave only with an ML-DSA-44 signature that the contract checks on-chain."
            : scan.exposure === "contract"
              ? "The contract's code decides how these assets can move."
              : "Every asset here moves with the same ECDSA key.",
        ]
          .filter(Boolean)
          .join(" ")}</p>`,
    );
  }
  function identityView(scan) {
    const c = scan.identity;
    let body;
    if (c.availability === "complete" && c.registered)
      body =
        `<code class="scan-full-address">${esc(c.address)}</code>` +
        details([
          ["Scheme", "ML-DSA-44 · FIPS 204"],
          ["Registered", esc(new Date(c.registeredAt * 1e3).toLocaleString("en-US"))],
          ["Proofs published", txt(c.proofCount)],
          ["Attested transfers", txt(c.transfers)],
          ...(c.vault != null ? [["In the vault", `${txt(Site.formatEth(c.vault))} ${esc(EVM.currency)} <small>ML-DSA-44 only</small>`]] : []),
        ]) +
        `<a href="${esc(Site.href(`/verify/?identity=${encodeURIComponent(c.address)}`))}">Inspect this identity →</a>`;
    else if (c.availability === "complete")
      body = `<p>No ${esc(SITE.short)} Identity is registered to this address.</p><a href="${esc(Site.href("/identity"))}">Create one →</a>`;
    else if (c.availability === "undeployed") body = `<p>The ${esc(SITE.short)} registry contract is not deployed on ${esc(EVM.name)} yet, so there is nothing to look up.</p>`;
    else body = `<p>The registry could not be read: ${esc(c.reason || "unknown error")}.</p>`;
    return panel(`${SITE.short} Identity`, c.availability === "complete" ? (c.registered ? "Registered" : "None") : c.availability === "undeployed" ? "Not deployed" : "Unavailable", body);
  }

  /* ---------- Quantum exposure ---------- */
  const addressUrl = (a) => explorerUrl("address", a);
  const exposureOf = (scan) => scan.exposure;
  const EXPOSURE_LABEL = { exposed: "Public key exposed", hidden: "Public key not revealed", contract: "No key pair" };
  function exposureCopy(scan) {
    const state = exposureOf(scan);
    {
      const e = scan.evm;
      if (state === "contract")
        return scan.veriq
          ? "This address holds contract code, so no private key exists for it. The contract has no owner, admin key or upgrade path, so no key can change its rules."
          : "This address holds contract code, so no private key exists for it. Its safety depends on the code and on the keys of whoever can call or upgrade it.";
      if (state === "hidden")
        return `No transaction has been sent from this address on ${EVM.name}, so only a Keccak-256 hash of its public key is on-chain. The first signature reveals the key. Signing on another chain, or signing a message with the same key, reveals it too.`;
      return e.delegate
        ? "This account delegates to contract code under EIP-7702. Setting the delegation required an ECDSA signature, so its secp256k1 public key can be recovered."
        : `This account has signed ${e.nonce.toLocaleString("en-US")} transaction${e.nonce === 1 ? "" : "s"} on ${EVM.name}. Anyone can recover the secp256k1 public key from an ECDSA signature, and that key is the input Shor’s algorithm needs.`;
    }
  }
  function exposureView(scan) {
    const state = exposureOf(scan);
    const steps = {
      exposed: "Move long-term holdings to a fresh address that has never signed, and publish a post-quantum proof with Identity.",
      hidden: "Keep this address receive-only for long-term holdings, and spend from a separate address.",
      contract: scan.veriq ? "Read the contract's verified source on the explorer." : "Review who can upgrade or administer the contract, and how their keys are held.",
    };
    return (
      `<section class="scan-panel scan-exposure" data-exposure="${esc(state)}"><header class="scan-strip"><h2>Quantum exposure</h2><span>${esc(
        EXPOSURE_LABEL[state],
      )}</span></header><div class="scan-panel-body scan-exposure-body">` +
      `<figure class="scene scan-exposure-figure" data-scene="exposure" data-state="${esc(state)}" aria-label="${esc(
        `3D model: ${EXPOSURE_LABEL[state]}`,
      )}"><figcaption class="scene-bar"><span><i></i>Exposure model</span><span data-readout></span></figcaption><div class="scene-stage"></div></figure>` +
      `<div class="scan-exposure-copy"><p class="scan-exposure-state"><i aria-hidden="true"></i>${esc(EXPOSURE_LABEL[state])}</p><p>${esc(
        exposureCopy(scan),
      )}</p><ul class="scan-exposure-legend">${["exposed", "hidden", "contract"]
        .map((k) => `<li${k === state ? ' aria-current="true"' : ""}><i data-k="${k}" aria-hidden="true"></i>${esc(EXPOSURE_LABEL[k])}</li>`)
        .join("")}</ul><p class="scan-exposure-step"><strong>Next</strong> ${esc(steps[state])}</p></div></div></section>`
    );
  }

  function formatNative(wei, decimals = 18) {
    const full = formatAmount(wei, decimals);
    const [whole, frac = ""] = full.split(".");
    const cut = frac.slice(0, 6).replace(/0+$/, "");
    if (whole === "0" && !cut && String(wei) !== "0") return "< 0.000001";
    return Number(whole).toLocaleString("en-US") + (cut ? `.${cut}` : "");
  }

  function evmSummaryView({ scan, cached }) {
    const e = scan.evm;
    return (
      `<section class="scan-summary"><div class="scan-summary-top"><div><h2>${mark(scan.protection)}${esc(levelLabel(scan.protection))}</h2><p>${esc(e.type)} · ${esc(
        EVM.name,
      )}</p></div><div class="scan-actions"><button type="button" class="scan-button" data-action="rescan">Scan again</button><button type="button" class="scan-button" data-action="share">Share card</button><a class="scan-button" href="${esc(
        addressUrl(scan.address),
      )}" target="_blank" rel="noreferrer">Explorer ↗</a></div></div>` +
      `<div class="scan-address-row"><code class="scan-full-address">${esc(scan.address)}</code><button class="scan-text-button" type="button">Copy address</button><span class="sr-only" role="status"></span></div>` +
      details([
        ["Native authorization", e.type === "Contract" ? "Contract code · no key pair" : "secp256k1 ECDSA"],
        [`${EVM.currency} balance`, `${txt(formatNative(e.wei))} ${esc(EVM.currency)}`],
        ["Scanned", `<time datetime="${esc(scan.scannedAt)}">${esc(new Date(scan.scannedAt).toLocaleString("en-US"))}</time>`],
        ["Coverage", `Account state at block ${txt(e.block.toLocaleString("en-US"))}${cached ? " · cached response" : " · fresh request"}`],
      ]) +
      `</section>`
    );
  }

  function identityRow(c) {
    if (c.availability === "complete")
      return c.registered
        ? { result: "Identity registered", status: "complete", evidence: `Registered ${new Date(c.registeredAt * 1e3).toLocaleDateString("en-US")}. The contract checked its ML-DSA-44 signature.` }
        : { result: "No identity", status: "complete", evidence: "The registry has no post-quantum key for this address." };
    if (c.availability === "undeployed") return { result: "Registry not deployed", status: "unavailable", evidence: `The registry contract is not on ${EVM.name} yet.` };
    return { result: "Registry unreadable", status: "unavailable", evidence: c.reason || "The registry could not be read." };
  }
  function attestationRow(c) {
    if (c.availability !== "complete") return { result: "Not checked", status: "unavailable", evidence: "Proofs and attested transfers are counted once the registry can be read." };
    const total = c.proofCount + c.transfers;
    return {
      result: total ? `${c.proofCount} proof${c.proofCount === 1 ? "" : "s"} · ${c.transfers} transfer${c.transfers === 1 ? "" : "s"}` : "None",
      status: "complete",
      evidence: total ? "Each one carried an ML-DSA-44 signature that the contract verified before accepting it." : "No ML-DSA-44 signature from this address has been verified on-chain.",
    };
  }

  function evmInspectionView(scan) {
    const e = scan.evm;
    const state = exposureOf(scan);
    const rows = [
      {
        result: e.type,
        status: "complete",
        evidence: e.codeBytes ? `The address holds ${e.codeBytes.toLocaleString("en-US")} bytes of code.` : "The address holds no code, so a private key controls it.",
      },
      {
        result: EXPOSURE_LABEL[state],
        status: "complete",
        evidence:
          state === "contract"
            ? "Contracts have no key pair."
            : state === "hidden"
              ? "Only the address, a hash of the public key, is on-chain. Other chains and signed messages are outside this scan."
              : "ECDSA signatures reveal the signer’s public key to anyone who reads them.",
      },
      {
        result: state === "contract" ? `Contract nonce ${e.nonce}` : `${e.nonce.toLocaleString("en-US")} transactions sent`,
        status: "complete",
        evidence: state === "contract" ? "A contract’s nonce counts the contracts it created." : "The account nonce counts every transaction this address has signed on this chain.",
      },
      identityRow(scan.identity),
      attestationRow(scan.identity),
      {
        result: `${formatNative(e.wei)} ${EVM.currency}${scan.tokens.list.length ? ` · ${scan.tokens.list.length} token${scan.tokens.list.length === 1 ? "" : "s"}` : ""}`,
        status: scan.tokens.availability === "complete" ? "complete" : "partial",
        evidence:
          scan.tokens.availability === "complete"
            ? `The ${EVM.currency} balance and every ERC-20 balance the explorer knows were read.`
            : `The ${EVM.currency} balance was read. The explorer's token list was unavailable, so ERC-20 balances may be missing.`,
      },
    ];
    const items = CHECKS.map((check, n) => {
      const r = rows[n];
      return `<li><details><summary><span class="scan-check-index" aria-hidden="true">${String(n + 1).padStart(2, "0")}</span><span><strong>${esc(
        check.title,
      )}</strong><span>${esc(r.result)}</span></span><span class="scan-check-state" data-status="${esc(r.status)}" data-verified="false">${esc(
        r.status,
      )}</span></summary><p>${esc(check.description)} ${esc(r.evidence)}</p></details></li>`;
    }).join("");
    return panel("Inspection results", "06 checks", `<ol class="scan-inspection">${items}</ol>`);
  }

  function evmProfileView(scan) {
    const e = scan.evm;
    const state = exposureOf(scan);
    return panel(
      "Cryptographic profile",
      "",
      details([
        ["Account type", txt(e.type)],
        ["Native signing", state === "contract" ? "None (contract code)" : "ECDSA over secp256k1"],
        ["Address derivation", "Last 20 bytes of Keccak-256(public key)"],
        ["Public key exposure", txt(EXPOSURE_LABEL[state])],
        ["Code size", `${txt(e.codeBytes.toLocaleString("en-US"))} bytes`],
        ["Delegates to", e.delegate ? `<a href="${esc(addressUrl(e.delegate))}" target="_blank" rel="noreferrer"><code>${esc(e.delegate)}</code></a>` : "None"],
        ["Chain ID", txt(e.chainId)],
        ["Block read", txt(e.block.toLocaleString("en-US"))],
        ["On-chain PQ enforcement", scan.veriq ? txt(VERIQ[scan.veriq.key].enforcement) : scan.protection === "PQ_ATTESTED" ? "Attested transfers through the registry" : "None observed"],
      ]),
    );
  }

  function evmResultView(response, scans) {
    const scan = response.scan;
    const state = exposureOf(scan);
    const next = scan.veriq
      ? `<p>Read the verified source in <a href="${esc(addressUrl(scan.address))}?tab=contract" target="_blank" rel="noreferrer">Explorer ↗</a>, see the <a href="${esc(
          Site.href("/deploy"),
        )}">deployment status</a>${scan.veriq.key === "vault" ? `, or open the <a href="${esc(Site.href("/vault"))}">Vault</a>` : ""}.</p>`
      : state === "contract"
        ? `<p>Review the contract in <a href="${esc(addressUrl(scan.address))}" target="_blank" rel="noreferrer">Explorer ↗</a>, including who can upgrade it.</p>`
        : `<p><a href="${esc(Site.href("/identity"))}">Explore Identity ↗</a> to learn how to publish independent post-quantum proofs, and read the <a href="${esc(
            Site.href("/monitor"),
          )}">Quantum Monitor ↗</a> for the current threat estimates.</p>`;
    return (
      evmSummaryView(response) +
      exposureView(scan) +
      `<div class="scan-grid"><div>${evmInspectionView(scan)}${assetsView(scan)}</div>` +
      `<div>${evmProfileView(scan)}${identityView(scan)}${panel("Protection summary", scan.veriq ? esc(scan.veriq.name) : "", `<p>${esc(scan.veriq ? VERIQ[scan.veriq.key].summary : SUMMARY[scan.protection])}</p>`)}${panel(
        "Next steps",
        "",
        next,
      )}${recentPanel(scans, false)}</div></div>`
    );
  }

  const resultView = (response, scans) => evmResultView(response, scans);

  // What the share card shows; the card itself lives in share-card.js.
  function shareData(scan) {
    const state = exposureOf(scan);
    const balance = `${formatNative(scan.evm.wei)} ${EVM.currency}`;
    return {
      address: scan.address,
      network: scan.network,
      level: levelLabel(scan.protection),
      exposure: state,
      exposureLabel: EXPOSURE_LABEL[state],
      type: scan.evm.type,
      signing: state === "contract" ? "Contract code" : "secp256k1 ECDSA",
      detail: state === "contract" ? `${scan.evm.codeBytes.toLocaleString("en-US")} bytes of code` : `${scan.evm.nonce.toLocaleString("en-US")} transactions signed`,
      balance,
      why: {
        exposed: "Anyone can recover this account’s public key from its signatures. That key is what a quantum attack on ECDSA needs.",
        hidden: "Only a hash of the public key is on-chain. The first outgoing transaction reveals the key.",
        contract: scan.veriq
          ? "Code controls this address. There is no private key to attack, and no owner, admin key or upgrade path."
          : "Code controls this address. There is no private key to attack; review who can upgrade it.",
      }[state],
      scannedAt: scan.scannedAt,
    };
  }

  /* ---------- State ---------- */
  const state = { input: input.value, inputError: "", phase: { phase: "idle" }, recent: [] };
  let current = null; // { address, controller }

  function renderForm() {
    const scanning = state.phase.phase === "scanning";
    if (input.value !== state.input) input.value = state.input;
    input.setAttribute("value", state.input);
    input.setAttribute("aria-invalid", String(!!state.inputError));
    input.setAttribute("aria-describedby", state.inputError ? "scan-input-error" : "scan-input-note");
    let clear = control.querySelector(".scan-clear");
    if (state.input && !clear) {
      clear = document.createElement("button");
      clear.className = "scan-clear";
      clear.type = "button";
      clear.setAttribute("aria-label", "Clear address");
      clear.textContent = "×";
      clear.addEventListener("click", () => {
        clearScan();
        input.focus();
      });
      submit.before(clear);
    } else if (!state.input && clear) clear.remove();
    submit.disabled = scanning;
    submit.textContent = scanning ? "Scanning…" : "Scan";
    let error = form.querySelector("#scan-input-error");
    if (state.inputError) {
      if (!error) {
        error = document.createElement("p");
        error.id = "scan-input-error";
        error.setAttribute("role", "alert");
        error.className = "scan-error";
        note.before(error);
      }
      if (error.textContent !== state.inputError) error.textContent = state.inputError;
    } else error?.remove();
  }

  // A live region outside the output, present from page load, says what the scan is doing.
  const announcer = document.getElementById("scan-announcer");
  function announce() {
    if (!announcer) return;
    const p = state.phase;
    const text =
      p.phase === "scanning"
        ? `Scanning ${short(p.address)}…`
        : p.phase === "result"
          ? `Scan complete: ${levelLabel(p.response.scan.protection)}. ${p.response.scan.evm.type} on ${p.response.scan.network}.`
          : "";
    if (announcer.textContent !== text) announcer.textContent = text;
  }

  function renderOutput() {
    const { phase } = state.phase;
    announce();
    output.setAttribute("aria-busy", String(phase === "scanning"));
    if (phase === "scanning") output.innerHTML = scanningView(state.phase.address);
    else if (phase === "result") output.innerHTML = resultView(state.phase.response, state.recent);
    else
      output.innerHTML = (phase === "error" ? `<p role="alert" class="scan-error">${esc(state.phase.message)}</p>` : "") + defaultGrid(state.recent);
    bindOutput();
    window.Scene3D?.mountAll(output);
  }

  function render() {
    renderForm();
    renderOutput();
  }

  function recentSection() {
    return [...output.querySelectorAll(".scan-panel")].find((s) => s.querySelector(".scan-strip h2")?.textContent === "Recent scans");
  }

  function bindRecent() {
    const section = recentSection();
    if (!section) return;
    section.querySelectorAll(".scan-recent button").forEach((b) => b.addEventListener("click", () => start(b.title)));
    section.querySelector(".scan-recent-footer .scan-text-button")?.addEventListener("click", clearHistory);
  }

  function bindOutput() {
    bindRecent();
    if (state.phase.phase !== "result") return;
    const { scan } = state.phase.response;
    output.querySelector('.scan-summary [data-action="rescan"]')?.addEventListener("click", () => {
      cache.delete(scan.address);
      start(scan.address);
    });
    output.querySelector('.scan-summary [data-action="share"]')?.addEventListener("click", () => window.ShareCard?.open(shareData(scan)));
    const row = output.querySelector(".scan-address-row");
    const status = row?.querySelector('[role="status"]');
    row?.querySelector(".scan-text-button")?.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(scan.address);
        status.textContent = "Copied";
      } catch {
        status.textContent = "Clipboard unavailable";
      }
    });
    const section = output.querySelector(".scan-token-group");
    let expanded = false;
    section?.addEventListener("click", (e) => {
      if (!e.target.closest("[data-tokens-toggle]")) return;
      expanded = !expanded;
      window.Site.morph(section, tokenListInner(scan.tokens, expanded));
    });
  }

  function clearHistory() {
    try {
      localStorage.removeItem(RECENT_KEY);
    } catch {}
    state.recent = [];
    const section = recentSection();
    if (section) {
      const tpl = document.createElement("template");
      tpl.innerHTML = recentPanel([], state.phase.phase === "scanning");
      section.replaceWith(tpl.content);
    }
  }

  function clearScan() {
    current?.controller.abort();
    current = null;
    state.input = "";
    state.inputError = "";
    state.phase = { phase: "idle" };
    window.history.replaceState(null, "", Site.href(Site.withNetwork("/scanner")));
    render();
  }

  function start(value, replace = true) {
    const address = scanAddress(value);
    if (!address) {
      state.inputError = value.trim() ? `Enter a valid ${addressHint}.` : `Enter a ${EVM.name} address to scan.`;
      renderForm();
      return false;
    }
    if (current?.address === address) return true;
    current?.controller.abort();
    const controller = new AbortController();
    current = { address, controller };
    state.input = address;
    state.inputError = "";
    state.phase = { phase: "scanning", address };
    const params = new URLSearchParams({ address });
    if (replace) window.history.replaceState(null, "", Site.href(Site.withNetwork(`/scanner?${params}`)));
    render();
    const signal = anySignal([controller.signal, timeoutSignal(CLIENT_TIMEOUT_MS)]);
    scanEvm(address, signal)
      .then((response) => {
        if (controller.signal.aborted) return;
        state.recent = saveRecent(response.scan);
        state.phase = { phase: "result", response };
        render();
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        state.phase = {
          phase: "error",
          message: signal.aborted
            ? "The scan timed out. Try again."
            : err instanceof Error && !(err instanceof TypeError)
              ? err.message
              : `Could not reach ${EVM.name}. Check your connection and retry.`,
        };
        render();
      })
      .finally(() => {
        if (current?.controller === controller) current = null;
      });
    return true;
  }

  /* ---------- Wiring ---------- */
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    if (!start(state.input)) input.focus();
  });
  input.addEventListener("input", () => {
    state.input = input.value;
    state.inputError = "";
    renderForm();
  });

  // Same query handling as the original page: one `address` value, trimmed and validated.
  const params = new URLSearchParams(Site.search());
  const values = params.getAll("address");
  let initialAddress = null;
  let invalidQuery = false;
  if (values.length) {
    const valid = values.length === 1 ? scanAddress(values[0]) : null;
    if (valid) initialAddress = valid;
    else invalidQuery = true;
  }
  state.input = initialAddress ?? "";
  if (invalidQuery) state.inputError = `The shared link does not contain a valid ${EVM.name} address.`;
  renderForm();

  setTimeout(() => {
    state.recent = loadRecent();
    if (initialAddress) start(initialAddress, false);
    else if (state.recent.length || EVM) renderOutput();
  }, 0);
})();
