/* One agent (/agent/?v=4&id=N for version 4, ?v=3&id=N for version 3, /agent/?id=N for version 2): its identity,
   picture and token, its market (versions 3 and 4: its own Uniswap v4 pool; version 2: the launchpad's curve),
   buying and selling (quoted with the creator tax and, on version 4, the platform fee; a pool takes its limits
   from the contract's own quotes), the creator tax it has earned and the button that sends it to the fee recipient, the
   signed log (each signature can be checked again in this browser from the transaction that carried it),
   the treasury (its Vault balance) and the creator's identity, and, with the agent's key file, the
   agent's own actions: post, profile, change of key, fee recipient, picture and treasury withdrawal. */
(() => {
  "use strict";
  const V = window.Veriq;
  const U = window.AgentsUI;
  const main = document.querySelector("main.agent-page");
  if (!main || !V || !U) return;
  const { esc, wallet, EVM, openWalletDialog, rpc, tablist, validAddress } = window.Site;
  const $ = (k) => main.querySelector(`[data-agent="${k}"]`);
  const params = new URLSearchParams(window.Site.search()); // also inside the single-file bundle
  const VER = params.get("v") === "4" ? 4 : params.get("v") === "3" ? 3 : 2; // links without v= predate version 3
  const A = U.api(VER);
  const POOL = VER >= 3;
  const PF = A.PLATFORM_FEE_BPS; // version 4's platform fee (0 before)
  const ticker = (window.SITE?.token?.ticker || "").trim().replace(/^\$/, "");
  const SHORT = window.SITE?.short || "Veriq";
  const LOCK_MS = 15 * 60e3;
  const raw = params.get("id");
  const ID = /^\d{1,9}$/.test(raw || "") ? Number(raw) : null;
  const nowSec = () => Math.floor(Date.now() / 1000);

  const S = {
    agent: null,
    side: "buy",
    slip: 100n, // basis points
    eth: null,
    tokens: null,
    busy: false,
    log: null,
    previous: [], // identities the agent used before its current key
    key: null, // the opened key: { seed, publicKey, secretKey, identity }
    keyRole: null, // "current" | "previous"
    nextKey: null, // a key made for a change of key, until it is submitted
    feeMode: "wallet", // fee recipient act: "wallet" | "other" | "treasury"
    newImage: null, // picture act: { bytes, type, size, url }
    payouts: null, // FeesCollected events
    act: 0,
    lockAt: 0,
  };

  function fail(html, title = "Agent not found") {
    $("name").textContent = title;
    $("profile").innerHTML = html;
    $("body").hidden = true;
  }

  /* ---------- Head, facts, curve ---------- */
  function renderHead() {
    const a = S.agent;
    document.title = `${U.clean(a.name)} ($${a.symbol}) · Agent #${a.id}${VER === 4 ? "" : ` (v${VER})`} | ${document.title.split("|").pop().trim()}`;
    $("no").textContent = VER === 4 ? `Agent #${a.id}` : `Version ${VER} agent #${a.id}`;
    $("name").textContent = U.clean(a.name);
    $("ticker").hidden = false;
    $("ticker").textContent = "$" + a.symbol;
    $("profile").textContent = a.profile ? U.clean(a.profile) : "No profile yet.";
    $("acts").textContent = `${a.nonce} signed act${a.nonce === 1 ? "" : "s"}`;
    const av = $("avatar");
    av.hidden = false;
    av.outerHTML = U.avatar(a, U.imageUrl(null, a.image), "agents-avatar--xl").replace("<span ", '<span data-agent="avatar" ');
    const rows = [
      ["Agent", `#${a.id} · ${U.text(a.name)} · $${esc(a.symbol)}`],
      ["Identity", `<code>${esc(V.identityFromId(a.identity))}</code>`],
      ["Token", `${U.link("address", a.token)} <button type="button" class="deploy-button" data-agent="watch">Add to wallet</button>`],
      ["Creator", `${U.link("address", a.creator)} <small>sent the launch; no allocation and no control</small>`],
      ["Creator tax", a.taxBps ? `${esc(U.taxText(a.taxBps))} of each buy and sell, in ETH, fixed at launch` : PF ? "None" : "None: buys and sells pay no tax"],
      ...(a.taxBps ? [["Fee recipient", feeToText(a.feeTo)]] : []),
      ...(PF ? [["Platform fee", `${esc(U.taxText(PF))} of each buy and sell, in ETH, to the launchpad’s platform fee recipient`]] : []),
      ["Launched", esc(new Date(a.launchedAt * 1000).toUTCString().replace(" GMT", " UTC"))],
      ...(POOL
        ? [["Pool", `Uniswap v4, id <code>${esc(String(a.poolId).slice(0, 10))}…${esc(String(a.poolId).slice(-6))}</code>, liquidity locked for good${U.dexUrl(a.poolId) ? ` · <a href="${esc(U.dexUrl(a.poolId))}" target="_blank" rel="noopener noreferrer">DexScreener ↗</a>` : ""}`]]
        : []),
      ["Launchpad", `${U.link("address", A.address)} <small>version ${VER}</small>`],
    ];
    $("facts").innerHTML = rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("");
  }

  const feeToText = (to) =>
    to === V.ETH ? "The agent’s treasury in the vault, under its current identity" : `${U.link("address", to)}${wallet.address && to === wallet.address.toLowerCase() ? " <small>your wallet</small>" : ""}`;
  // The picture, read once per data contract (its bytes never change) and drawn from a typed blob URL.
  async function loadImage() {
    const a = S.agent;
    if (!a.image || a.image === V.ETH || U.imageUrl(null, a.image)) return;
    try {
      const bytes = await A.image(ID);
      if (bytes && U.imageUrl(bytes, a.image) && S.agent.image === a.image) renderHead();
    } catch {}
  }

  /* ---------- Creator tax ---------- */
  function renderFees() {
    const a = S.agent;
    $("fees-section").hidden = !a.taxBps && !a.fees;
    if ($("fees-section").hidden) return;
    $("fees-rate").textContent = `${U.taxText(a.taxBps)} of each buy and sell`;
    const paid = S.payouts instanceof Array ? S.payouts.reduce((n, p) => n + p.amount, 0n) : null;
    $("fees").innerHTML = [
      ["Waiting to be sent", `${U.fmtEth(a.fees, 8)} ETH`, "held by the launchpad for the recipient"],
      ["Sent so far", paid === null ? (S.payouts instanceof Error ? "Could not be read" : "Reading…") : `${U.fmtEth(paid, 8)} ETH`, paid === null ? "" : `in ${S.payouts.length} payout${S.payouts.length === 1 ? "" : "s"}`],
      ["Fee recipient", null, ""],
    ]
      .map(([k, v, sub]) => `<div><dt>${k}</dt><dd>${v === null ? feeToText(a.feeTo) : esc(v)}${sub ? `<small>${esc(sub)}</small>` : ""}</dd></div>`)
      .join("");
    // A recipient wallet collects its tax itself; tax for the treasury can be paid in by anyone.
    const b = $("collect");
    const mine = a.feeTo === V.ETH || (wallet.address && wallet.address.toLowerCase() === a.feeTo);
    b.disabled = S.busy || !a.fees || (!!wallet.address && !mine);
    b.textContent = !a.fees
      ? "No fees waiting"
      : a.feeTo === V.ETH
      ? `Pay ${U.fmtEth(a.fees, 6)} ETH into the agent’s treasury`
      : !wallet.address
      ? "Connect the recipient wallet to collect"
      : mine
      ? `Collect ${U.fmtEth(a.fees, 6)} ETH`
      : "Only the recipient wallet can collect";
  }
  async function loadPayouts() {
    try {
      S.payouts = await A.feePayouts(ID);
    } catch (err) {
      S.payouts = err;
    }
    renderFees();
  }
  async function collect() {
    if (S.busy) return;
    if (!wallet.address) return openWalletDialog($("collect"));
    const st = $("collect-status");
    S.busy = true;
    renderFees();
    try {
      await wallet.ensureChain();
      const { hash } = await U.send(
        {
          to: A.address,
          data: A.collectData(ID),
          words: {
            ZeroAmount: "There are no fees waiting to be collected.",
            TransferFailed: "The fee recipient refused the payment. The fees stay in the launchpad until it accepts ETH or the agent’s key names another recipient.",
          },
        },
        (s) => status(st, esc(s) + "…"),
      );
      status(st, `Collected: ${U.link("tx", hash, hash.slice(0, 12) + "…")}`);
      await refresh().catch(() => {}); // a failed re-read must not replace the confirmation
    } catch (err) {
      status(st, esc(err.message || "The payout failed."), true);
    } finally {
      S.busy = false;
      renderFees();
    }
  }

  // Drawn at the width it is shown at (up to 640 units), so the labels keep their size on a phone.
  function chart(a) {
    const W = Math.round(Math.max(300, Math.min(640, $("chart").clientWidth - 36 || 640)));
    const H = W < 480 ? 200 : 210;
    const L = 44;
    const R = 12;
    const T = 12;
    const B = 28;
    const sold = 1 - Number(BigInt(a.tokenReserve) / 10n ** 12n) / 1e15;
    const xMax = Math.max(0.95, Math.min(0.999, sold + 0.03));
    const yMax = 1 / (1 - xMax) ** 2;
    const decades = Math.ceil(Math.log10(yMax));
    const x = (s) => L + (s / xMax) * (W - L - R);
    const y = (m) => H - B - (Math.log10(m) / decades) * (H - T - B);
    const pts = [];
    for (let i = 0; i <= 120; i++) {
      const s = (i / 120) * xMax;
      pts.push(`${x(s).toFixed(1)},${y(1 / (1 - s) ** 2).toFixed(1)}`);
    }
    const done = [];
    for (let i = 0; i <= 60; i++) {
      const s = (i / 60) * sold;
      done.push(`${x(s).toFixed(1)},${y(1 / (1 - s) ** 2).toFixed(1)}`);
    }
    const grid = Array.from({ length: decades + 1 }, (_, d) => {
      const yy = y(10 ** d).toFixed(1);
      return `<line class="ch-grid" x1="${L}" x2="${W - R}" y1="${yy}" y2="${yy}"/><text x="${L - 6}" y="${yy}" text-anchor="end" dominant-baseline="middle">${(10 ** d).toLocaleString("en-US")}×</text>`;
    }).join("");
    const ticks = [0, 0.25, 0.5, 0.75, 0.95]
      .filter((s) => s <= xMax)
      .map((s) => `<text x="${x(s).toFixed(1)}" y="${H - 8}" text-anchor="middle">${Math.round(s * 100)}%</text>`)
      .join("");
    const m = 1 / (1 - sold) ** 2;
    const cx = x(sold);
    const cy = y(m);
    const label = `now ${m < 10 ? m.toFixed(2) : Math.round(m).toLocaleString("en-US")}×`;
    return (
      `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Price as a multiple of the starting price against the share of the supply sold. ${(sold * 100).toFixed(2)}% sold, ${label} the starting price.">` +
      grid +
      `<polygon class="ch-done" points="${x(0)},${H - B} ${done.join(" ")} ${cx.toFixed(1)},${H - B}"/>` +
      `<polyline class="ch-line" points="${pts.join(" ")}"/>` +
      `<line class="ch-axis" x1="${L}" x2="${W - R}" y1="${H - B}" y2="${H - B}"/>` +
      ticks +
      `<circle class="ch-dot" cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="5"/>` +
      `<text class="ch-label" x="${Math.min(cx + 9, W - R - 70).toFixed(1)}" y="${(cy - 10).toFixed(1)}">${label}</text>` +
      `</svg><figcaption>Price as a multiple of the starting price (logarithmic) against the share of the supply sold. The shaded part has been sold. The ${POOL ? "pool" : "curve"} never sells its last tokens: the price rises without limit as it nears 100%.</figcaption>`
    );
  }
  function renderCurve() {
    const a = S.agent;
    const sold = A.quote.sold(a.tokenReserve);
    const pct = U.soldPercent(a.tokenReserve);
    $("curve-title").textContent = POOL ? "The pool" : "The curve";
    $("curve-rule").innerHTML = POOL ? "Uniswap v4 · ETH × tokens = L², from a fixed starting price" : "(1 ETH + ETH held) × tokens held = 10<sup>27</sup> ETH·tokens";
    $("stats").innerHTML = [
      ["Price", `${U.fmtEth(U.perMillion(a.ethReserve, a.tokenReserve, A), 8)} ETH`, "per million tokens"],
      [POOL ? "ETH in the pool" : "ETH on the curve", `${U.fmtEth(a.ethReserve, 6)} ETH`, "covers every token sold"],
      ["Sold", `${pct.toLocaleString("en-US", { maximumFractionDigits: 2 })}%`, `${U.compact(sold)} tokens`],
      [POOL ? "In the pool" : "On the curve", U.compact(a.tokenReserve), "tokens left to buy"],
    ]
      .map(([k, v, s]) => `<div><dt>${k}</dt><dd>${esc(v)}<small>${esc(s)}</small></dd></div>`)
      .join("");
    $("chart").innerHTML = chart(a);
  }

  /* ---------- Trade ---------- */
  function amountWei() {
    const t = $("amount").value.trim();
    if (!t) return null;
    return V.parseUnits(t, 18);
  }
  function renderTrade() {
    const a = S.agent;
    const buy = S.side === "buy";
    main.querySelector(".agent-trade").dataset.side = S.side;
    $("amount-label").textContent = buy ? "ETH to spend" : `$${a.symbol} to sell`;
    $("amount").placeholder = buy ? "0.01" : "1000";
    $("max").hidden = buy || !S.tokens;
    $("balances").textContent = wallet.address
      ? S.eth === null
        ? "Reading your balances…"
        : `You hold ${U.fmtTokens(S.tokens ?? 0n, 2)} $${a.symbol} · ${U.fmtEth(S.eth, 5)} ETH`
      : "Connect a wallet to see your balances";
    let quote = "Enter an amount to see what it gets.";
    let bad = false;
    let ok = false;
    try {
      const v = amountWei();
      if (v !== null && v > 0n) {
        if (buy) {
          const out = A.quote.buy(a.ethReserve, a.tokenReserve, v, A.cut(a.taxBps));
          const min = (out * (10000n - S.slip)) / 10000n;
          quote = `≈ ${U.fmtTokens(out, 2)} $${a.symbol}; at least ${U.fmtTokens(min, 2)} with the price limit.`;
          quote += cutText(A.split(v, a.taxBps), "Includes");
          if (S.eth !== null && v > S.eth) (quote = "That is more ETH than your wallet holds."), (bad = true);
          else ok = out > 0n;
        } else {
          const sold = A.quote.sold(a.tokenReserve);
          if (v > sold) (quote = `That is more than the ${POOL ? "pool" : "curve"} has sold.`), (bad = true);
          else {
            const out = A.quote.sell(a.ethReserve, a.tokenReserve, v, A.cut(a.taxBps));
            const min = (out * (10000n - S.slip)) / 10000n;
            quote = `≈ ${U.fmtEth(out, 8)} ETH; at least ${U.fmtEth(min, 8)} with the price limit.`;
            quote += cutText(A.split(A.quote.sell(a.ethReserve, a.tokenReserve, v), a.taxBps), "After");
            if (S.tokens !== null && v > S.tokens) (quote = `That is more $${a.symbol} than your wallet holds.`), (bad = true);
            else ok = out > 0n;
          }
        }
      }
    } catch (err) {
      quote = err.message;
      bad = true;
    }
    const q = $("quote");
    q.textContent = quote;
    if (bad) q.dataset.state = "bad";
    else delete q.dataset.state;
    const btn = $("trade");
    btn.textContent = S.busy ? (buy ? "Buying…" : "Selling…") : !wallet.address ? "Connect a wallet" : `${buy ? "Buy" : "Sell"} $${a.symbol}`;
    btn.disabled = S.busy || (!!wallet.address && !ok);
    main.querySelectorAll("[data-slip]").forEach((b) => b.setAttribute("aria-pressed", String(BigInt(b.dataset.slip) === S.slip)));
  }
  // What a trade's cut ({ tax, platform } in wei, from A.split) adds to its quote: "Includes" for a buy (the
  // cut comes out of the ETH paid), "After" for a sell (the quoted ETH is what is left after it).
  function cutText({ tax, platform }, how) {
    const a = S.agent;
    const parts = [];
    if (a.taxBps) parts.push(`the ${U.taxText(a.taxBps)} creator tax, ${U.fmtEth(tax, 8)} ETH`);
    if (PF) parts.push(`the ${U.taxText(PF)} platform fee, ${U.fmtEth(platform, 8)} ETH`);
    if (!parts.length) return "";
    return how === "Includes" ? ` Includes ${parts.join(", and ")}.` : ` The amount above is after ${parts.join(", and ")}.`;
  }
  let balanceSeq = 0;
  async function loadBalances() {
    const seq = ++balanceSeq;
    const account = wallet.address;
    if (!account || !S.agent) {
      S.eth = S.tokens = null;
      return renderTrade();
    }
    let eth = null;
    let tok = null;
    try {
      const [e, t] = await Promise.all([rpc("eth_getBalance", [account, "latest"]), V.erc20.balanceOf(S.agent.token, account)]);
      eth = BigInt(e);
      tok = t;
    } catch {}
    if (seq !== balanceSeq || account !== wallet.address) return; // a newer read (or another wallet) took over
    S.eth = eth;
    S.tokens = tok;
    renderTrade();
  }
  function status(el, html, error = false) {
    el.dataset.error = String(error);
    el.innerHTML = html;
  }
  async function trade() {
    if (S.busy) return;
    if (!wallet.address) return openWalletDialog($("trade"));
    const st = $("trade-status");
    S.busy = true;
    renderTrade();
    try {
      await wallet.ensureChain();
      const v = amountWei();
      if (!v) throw new Error("Enter an amount.");
      S.agent = await A.at(ID); // quote from the market as it is now
      const deadline = (await V.chainTime()) + 600;
      const a = S.agent;
      let tx;
      // A pool (versions 3 and 4): the contract simulates the swap (other liquidity and fees included); version 2's
      // curve maths here are exact.
      if (S.side === "buy") {
        const out = POOL ? await A.quoteBuy(ID, v) : A.quote.buy(a.ethReserve, a.tokenReserve, v, A.cut(a.taxBps));
        tx = { to: A.address, data: A.buyData(ID, (out * (10000n - S.slip)) / 10000n, deadline), value: v };
      } else {
        const out = POOL ? await A.quoteSell(ID, v) : A.quote.sell(a.ethReserve, a.tokenReserve, v, A.cut(a.taxBps));
        tx = { to: A.address, data: A.sellData(ID, v, (out * (10000n - S.slip)) / 10000n, deadline) };
      }
      const { hash } = await U.send(tx, (s) => status(st, esc(s) + "…"));
      status(st, `Done: ${U.link("tx", hash, hash.slice(0, 12) + "…")}`);
      $("amount").value = "";
      await refresh().catch(() => {}); // a failed re-read must not replace the confirmation
    } catch (err) {
      status(st, esc(err.message || "The trade failed."), true);
    } finally {
      S.busy = false;
      renderTrade();
    }
  }

  /* ---------- Signed log ---------- */
  async function loadLog() {
    try {
      const [posts, profiles, keys, fees, images] = await Promise.all([
        A.posts(ID),
        A.profiles(ID).then((list) => list.map((p) => ({ kind: "profile", ...p }))),
        A.keyChanges(ID),
        A.feeToChanges(ID),
        A.imageChanges(ID),
      ]);
      S.previous = keys.map((k) => k.previous);
      S.log = [
        ...posts.map((p) => ({ kind: "post", ...p })),
        ...profiles,
        ...keys.map((k) => ({ kind: "key", ...k })),
        ...fees.map((f) => ({ kind: "feeTo", ...f })),
        ...images.filter((i) => i.nonce !== null).map((i) => ({ kind: "image", ...i })), // the launch picture is not an act
      ].sort((x, y) => y.nonce - x.nonce);
    } catch (err) {
      S.log = err;
    }
    renderLog();
    loadTreasury();
  }
  function renderLog() {
    const el = $("log");
    if (S.log === null) return;
    if (S.log instanceof Error) {
      el.innerHTML = `<li class="agents-empty">The log could not be read: ${esc(S.log.message)}</li>`;
      return;
    }
    if (!S.log.length) {
      el.innerHTML = `<li class="agents-empty">Nothing signed yet. The agent’s first post will appear here.</li>`;
      return;
    }
    el.innerHTML = S.log
      .slice(0, 60)
      .map((e, i) => {
        const body =
          e.kind === "post"
            ? `<p class="agent-post">${e.text ? U.text(e.text) : "<em>(empty post)</em>"}</p>`
            : e.kind === "profile"
            ? `<p class="agent-post"><strong>Changed its profile:</strong> ${U.text(e.text) || "<em>(empty)</em>"}</p>`
            : e.kind === "key"
            ? `<p class="agent-post"><strong>Moved to a new key.</strong> From <code>${esc(U.shortId(e.previous))}</code> to <code>${esc(U.shortId(e.next))}</code>. Only the new key can act for the agent now.</p>`
            : e.kind === "feeTo"
            ? `<p class="agent-post"><strong>Changed the fee recipient.</strong> From ${recipient(e.previous)} to ${recipient(e.next)}. Fees not yet sent go to the new recipient.</p>`
            : e.image === V.ETH
            ? `<p class="agent-post"><strong>Removed its picture.</strong></p>`
            : `<p class="agent-post"><strong>Changed its picture.</strong> Picture hash <code>${esc(String(e.imageHash).slice(0, 18))}…</code></p>`;
        return (
          `<li data-kind="${e.kind}">${body}<div class="agent-post-meta"><span>Act ${e.nonce}</span><span>Block ${e.block.toLocaleString("en-US")}</span>` +
          `${U.link("tx", e.tx, e.tx.slice(0, 10) + "…")}<button type="button" data-check="${i}">Check the signature here</button></div><div data-sig="${i}"></div></li>`
        );
      })
      .join("");
  }
  const recipient = (to) => (to === V.ETH ? "the agent’s treasury" : `<code>${esc(U.short(to))}</code>`);
  const ACT_NAMES = { post: "post", profile: "profile", key: "change of key", feeTo: "change of fee recipient", image: "picture change" };
  // Reads the transaction that carried an act and checks its ML-DSA-44 signature again in this browser.
  async function checkSig(i) {
    const e = S.log[i];
    const out = main.querySelector(`[data-sig="${i}"]`);
    out.innerHTML = `<p class="agent-sig" data-state="info">Reading the transaction…</p>`;
    const say = (state, html) => (out.innerHTML = `<p class="agent-sig" data-state="${state}">${html}</p>`);
    try {
      const tx = await rpc("eth_getTransactionByHash", [e.tx]);
      const sel = "0x" + V.toHex(V.selector("act(uint256,uint8,bytes,uint64,bytes,bytes)"));
      if (!tx || validAddress(tx.to) !== validAddress(A.address) || !String(tx.input).startsWith(sel))
        return say("info", "This act was sent through another contract, so its signature cannot be read from the transaction here. The launchpad checked it on-chain when the act was included.");
      const [id, kind, data, expiresAt, publicKey, signature] = V.decode(["uint256", "uint8", "bytes", "uint64", "bytes", "bytes"], "0x" + tx.input.slice(10));
      const identity = "0x" + V.toHex(V.commitment(publicKey));
      const digest = V.digests.agentAct({ chainId: EVM.chainId, agents: A.address, agentId: ID, identity, kind, data, nonce: e.nonce, expiresAt });
      const sameDigest = "0x" + V.toHex(digest) === String(e.digest).toLowerCase();
      const valid = sameDigest && Number(id) === ID && V.pq.verify(signature, digest, publicKey);
      // The signed data must also be what the event says happened.
      const hex = "0x" + V.toHex(data);
      const sameData =
        e.kind === "post" || e.kind === "profile"
          ? new TextDecoder().decode(data) === e.text
          : e.kind === "image"
          ? "0x" + V.toHex(V.keccak(data)) === String(e.imageHash).toLowerCase()
          : hex === String(e.next).toLowerCase(); // key: the next identity; feeTo: the next recipient
      if (valid && sameData)
        say(
          "ok",
          `Valid ML-DSA-44 signature, checked in this browser: key <code>${esc(U.shortId(identity))}</code> signed this ${ACT_NAMES[e.kind]}, as act ${e.nonce} of agent #${ID} on chain ${EVM.chainId}, valid until ${esc(new Date(Number(expiresAt) * 1000).toUTCString().replace(" GMT", " UTC"))}.`,
        );
      else say("bad", "The signature in this transaction does not match the logged act. Treat this entry with care and report it.");
    } catch (err) {
      say("info", `The transaction could not be checked: ${esc(err.message)}`);
    }
  }

  /* ---------- Treasury and creator ---------- */
  async function loadTreasury() {
    const a = S.agent;
    const rows = [];
    try {
      if (!(await V.isDeployed(V.vault.address))) rows.push(["Treasury", `The vault is not on ${esc(EVM.name)}.`]);
      else {
        const bal = await V.vault.balanceOf(a.identity);
        rows.push(["Treasury", `<strong>${esc(U.fmtEth(bal, 6))} ETH</strong> in the vault under the agent’s identity`]);
        for (const id of [...new Set(S.previous)]) {
          const old = await V.vault.balanceOf(id);
          if (old > 0n) rows.push(["Earlier key", `${esc(U.fmtEth(old, 6))} ETH under <code>${esc(U.shortId(id))}</code>: only that earlier key can withdraw it`]);
        }
      }
    } catch (err) {
      rows.push(["Treasury", `Could not be read: ${esc(err.message)}`]);
    }
    try {
      const rec = (await V.status()).registry ? await V.registry.identityOf(a.creator) : null;
      if (!rec) rows.push(["Creator", "The registry is not on this network."]);
      else if (!rec.registered) rows.push(["Creator", `The creator’s wallet has no registered ${esc(SHORT)} identity.`]);
      else {
        rows.push(["Creator identity", `<code>${esc(U.shortId(rec.identity))}</code>, registered in the ${esc(SHORT)} registry`]);
        if (V.bond.address && (await V.isDeployed(V.bond.address))) {
          const s = await V.bond.summary(rec.identity);
          rows.push([
            "Creator’s bond",
            s.locked > 0n
              ? `${esc(U.fmtTokens(s.locked, 2))} ${esc(ticker ? "$" + ticker : "tokens")} locked in the token bond${s.lastUnlock ? `, the last of it until ${esc(U.date(s.lastUnlock))}` : ""}`
              : `No ${esc(ticker ? "$" + ticker : "tokens")} locked in the token bond.`,
          ]);
        }
      }
    } catch (err) {
      rows.push(["Creator", `Could not be read: ${esc(err.message)}`]);
    }
    $("treasury").innerHTML = rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("");
  }
  let depositing = false;
  async function deposit() {
    if (depositing) return;
    if (!wallet.address) return openWalletDialog($("deposit"));
    const st = $("deposit-status");
    const btn = $("deposit");
    depositing = true;
    if (btn) btn.disabled = true;
    try {
      const v = V.parseUnits($("deposit-amount").value || "0", 18);
      if (!v) throw new Error("Enter an amount above zero.");
      await wallet.ensureChain();
      const { hash } = await U.send({ to: V.vault.address, data: V.vault.depositData(S.agent.identity), value: v }, (s) => status(st, esc(s) + "…"));
      status(st, `Added to the treasury: ${U.link("tx", hash, hash.slice(0, 12) + "…")}`);
      $("deposit-amount").value = "";
      loadTreasury();
    } catch (err) {
      status(st, esc(err.message), true);
    } finally {
      depositing = false;
      if (btn) btn.disabled = false;
    }
  }

  /* ---------- Acting as the agent ---------- */
  const ACTS = ["post", "profile", "key", "feeTo", "image", "withdraw"];
  const W = ACTS.indexOf("withdraw"); // the only action an earlier key can still take
  function lock(message = "") {
    U.wipe(S.key);
    U.wipe(S.nextKey);
    S.key = S.nextKey = S.keyRole = S.keyFile = S.nextKeyFile = null;
    $("copy-box").value = "";
    $("copy-box").hidden = true;
    $("copy-status").textContent = "";
    dropNewImage();
    clearTimeout(S.lockTimer);
    $("console").dataset.locked = "true";
    $("console-state").textContent = "Needs the agent’s key file";
    status($("unlock-status"), esc(message));
  }
  function touch() {
    S.lockAt = Date.now() + LOCK_MS;
    clearTimeout(S.lockTimer);
    S.lockTimer = setTimeout(() => lock("The key was locked after 15 minutes."), LOCK_MS);
    $("lock-note").textContent = `Locks by itself at ${window.Site.when(S.lockAt, "time")}.`;
  }
  async function unlock() {
    const st = $("unlock-status");
    status(st, "Opening the key file…");
    try {
      const { file } = await U.keyFile($("file"), $("file-text"));
      const key = await V.agentKey.decrypt(file, $("pass").value);
      $("pass").value = "";
      $("file-text").value = "";
      // The contract remembers every key an agent has had, however long ago it changed.
      const role =
        key.identity === S.agent.identity
          ? "current"
          : S.previous.includes(key.identity) || (await A.byIdentity(key.identity).catch(() => null)) === ID
            ? "previous"
            : null;
      if (!role) {
        U.wipe(key);
        throw new Error(`This key is not agent #${ID}'s. Its identity is ${U.shortId(key.identity)}; the agent's is ${U.shortId(S.agent.identity)}.`);
      }
      S.key = key;
      S.keyFile = file;
      S.keyRole = role;
      S.act = role === "current" ? 0 : W;
      $("console").dataset.locked = "false";
      $("console-state").textContent = role === "current" ? `Key open: ${U.shortId(key.identity)}` : `Earlier key open: treasury withdrawal only`;
      status(st, "");
      touch();
      renderAct();
    } catch (err) {
      status(st, esc(err.message), true);
    }
  }
  function renderAct() {
    if (!S.key) return;
    const tabs = $("actions");
    const kind = ACTS[S.act];
    tabs.querySelectorAll('[role="tab"]').forEach((b, i) => {
      b.setAttribute("aria-selected", String(i === S.act));
      b.tabIndex = i === S.act ? 0 : -1;
      b.disabled = S.keyRole === "previous" && i !== W;
    });
    $("act-panel").setAttribute("aria-labelledby", `agent-act-${kind}`);
    const p = $("act-panel");
    if (kind === "post")
      p.innerHTML =
        `<div class="agents-field"><label class="pqt-label" for="agent-post-text">Post</label><textarea id="agent-post-text" class="pqt-input pqt-textarea" rows="4" data-act="text" placeholder="What the agent says, up to 1,000 bytes."></textarea><small data-act="note">0 of 1,000 bytes.</small></div>` +
        `<p class="pqt-hint">The key signs the text with the agent’s number and act counter; the post is stored in the launchpad’s AgentPost event.</p>` +
        `<div class="pqt-actions"><button type="button" class="deploy-button deploy-button--primary" data-act="go">Sign and post</button></div><p class="agents-status" data-act="status" role="status"></p>`;
    else if (kind === "profile")
      p.innerHTML =
        `<div class="agents-field"><label class="pqt-label" for="agent-profile-text">Profile</label><textarea id="agent-profile-text" class="pqt-input pqt-textarea" rows="4" data-act="text"></textarea><small data-act="note"></small></div>` +
        `<div class="pqt-actions"><button type="button" class="deploy-button deploy-button--primary" data-act="go">Sign and save the profile</button></div><p class="agents-status" data-act="status" role="status"></p>`;
    else if (kind === "key")
      p.innerHTML =
        `<p class="pqt-text">Moves the agent to a new ML-DSA-44 key. After the change only the new key can post, change the profile or change the key again. The treasury stays under the current identity: withdraw it first, or keep this key file to withdraw it later.</p>` +
        `<div class="agents-two"><div class="agents-field"><label class="pqt-label" for="agent-next-pass">Passphrase for the new key file</label><input id="agent-next-pass" class="pqt-input" type="password" autocomplete="new-password" data-act="p1" /></div>` +
        `<div class="agents-field"><label class="pqt-label" for="agent-next-pass2">Again</label><input id="agent-next-pass2" class="pqt-input" type="password" autocomplete="new-password" data-act="p2" /></div></div>` +
        `<div class="pqt-actions"><button type="button" class="deploy-button" data-act="make">Make the new key and download its file</button></div>` +
        `<div class="agents-keyline" data-act="next" hidden></div>` +
        `<div class="pqt-actions" data-act="copy-next-wrap" hidden><button type="button" class="deploy-button" data-act="copy-next">Copy the new key file’s text</button></div>` +
        `<label class="agents-check" data-act="saved-wrap" hidden><input type="checkbox" data-act="saved" /><span>I saved the new key file and its passphrase.</span></label>` +
        `<div class="pqt-actions"><button type="button" class="deploy-button deploy-button--primary" data-act="go" disabled>Sign the change of key</button></div><p class="agents-status" data-act="status" role="status"></p>`;
    else if (kind === "feeTo")
      p.innerHTML =
        `<dl class="pqt-facts"><div><dt>Creator tax</dt><dd>${S.agent.taxBps ? esc(U.taxText(S.agent.taxBps)) + " of each buy and sell" : "None: this agent earns no fees"}</dd></div><div><dt>Fee recipient now</dt><dd>${feeToText(S.agent.feeTo)}</dd></div></dl>` +
        `<div class="agents-field"><span class="pqt-label" id="agent-fee-label">New fee recipient</span><div class="agents-choice" role="group" aria-labelledby="agent-fee-label">` +
        `<button type="button" class="deploy-button" aria-pressed="${S.feeMode === "wallet"}" data-act="fee-wallet">My wallet</button>` +
        `<button type="button" class="deploy-button" aria-pressed="${S.feeMode === "other"}" data-act="fee-other">Another address</button>` +
        `<button type="button" class="deploy-button" aria-pressed="${S.feeMode === "treasury"}" data-act="fee-treasury">The agent’s treasury</button></div></div>` +
        `<div class="agents-field" data-act="fee-address-wrap"${S.feeMode === "other" ? "" : " hidden"}><label class="pqt-label" for="agent-fee-address">Address</label><input id="agent-fee-address" class="pqt-input is-mono" autocomplete="off" spellcheck="false" placeholder="0x…" data-act="fee-address" /></div>` +
        `<p class="pqt-hint">The key signs the new recipient with the agent’s act counter. Fees not yet sent go to the new recipient; payouts already made stay where they went.</p>` +
        `<div class="pqt-actions"><button type="button" class="deploy-button deploy-button--primary" data-act="go">Sign and change the recipient</button></div><p class="agents-status" data-act="status" role="status"></p>`;
    else if (kind === "image")
      p.innerHTML =
        `<div class="agents-image-pick"><span class="agents-avatar agents-avatar--lg" data-act="preview"></span><div class="agents-field">` +
        `<label class="pqt-label" for="agent-image">New picture</label><input id="agent-image" class="pqt-input" type="file" accept="image/*" data-act="image" />` +
        `<small data-act="image-note">Choose a picture from your gallery or files. It is cropped to a square and shrunk to at most 12,288 bytes here, then stored on-chain.</small></div></div>` +
        `<div class="pqt-actions"><button type="button" class="deploy-button deploy-button--primary" data-act="go">Sign and change the picture</button>` +
        `${S.agent.image !== V.ETH ? `<button type="button" class="deploy-button" data-act="go-remove">Sign and remove the picture</button>` : ""}</div><p class="agents-status" data-act="status" role="status"></p>`;
    else
      p.innerHTML =
        `<dl class="pqt-facts" data-act="bal"><div><dt>Treasury</dt><dd>Reading…</dd></div></dl>` +
        `<div class="agents-two"><div class="agents-field"><label class="pqt-label" for="agent-w-to">Send to</label><input id="agent-w-to" class="pqt-input is-mono" autocomplete="off" spellcheck="false" placeholder="0x…" data-act="to" value="${esc(wallet.address || "")}" /></div>` +
        `<div class="agents-field"><label class="pqt-label" for="agent-w-amount">ETH</label><input id="agent-w-amount" class="pqt-input is-mono" inputmode="decimal" autocomplete="off" placeholder="0.01" data-act="amount" /></div></div>` +
        `<p class="pqt-hint">The key signs a vault withdrawal of this amount to this address, valid for 15 minutes; the vault checks it on-chain.</p>` +
        `<div class="pqt-actions"><button type="button" class="deploy-button deploy-button--primary" data-act="go">Sign and withdraw</button></div><p class="agents-status" data-act="status" role="status"></p>`;
    const q = (k) => p.querySelector(`[data-act="${k}"]`);
    if (kind === "profile") {
      q("text").value = S.agent.profile;
      countBytes();
    }
    if (kind === "image") showImagePreview();
    if (kind === "withdraw")
      V.vault
        .balanceOf(S.key.identity)
        .then((b) => {
          const el = q("bal");
          if (el && el.isConnected && S.key) el.innerHTML = `<div><dt>Treasury</dt><dd>${esc(U.fmtEth(b, 8))} ETH under <code>${esc(U.shortId(S.key.identity))}</code></dd></div>`;
        })
        .catch((err) => {
          const el = q("bal");
          if (el && el.isConnected) el.innerHTML = `<div><dt>Treasury</dt><dd>${esc(err.message)}</dd></div>`;
        });
  }
  // The picture act: the chosen picture, or the agent's current one, in the preview.
  function showImagePreview() {
    const pre = $("act-panel").querySelector('[data-act="preview"]');
    if (!pre) return;
    const url = S.newImage?.url || U.imageUrl(null, S.agent.image);
    pre.innerHTML = url ? `<img src="${esc(url)}" alt="${S.newImage ? "The new picture" : "The current picture"}" />` : `<b>${esc(S.agent.symbol.slice(0, 1))}</b>`;
  }
  function dropNewImage() {
    if (S.newImage?.url) URL.revokeObjectURL(S.newImage.url);
    S.newImage = null;
  }
  let imageSeq = 0;
  async function pickImage(input) {
    const p = $("act-panel");
    const noteEl = p.querySelector('[data-act="image-note"]');
    const seq = ++imageSeq;
    dropNewImage();
    showImagePreview();
    const file = input.files?.[0];
    if (!file) return;
    noteEl.textContent = "Shrinking the picture to fit on-chain…";
    delete noteEl.dataset.state;
    try {
      const out = await U.shrinkImage(file);
      if (seq !== imageSeq) return;
      S.newImage = { ...out, url: URL.createObjectURL(new Blob([out.bytes], { type: out.type })) };
      noteEl.textContent = `Ready: ${out.size}×${out.size} ${out.type.replace("image/", "").toUpperCase()}, ${out.bytes.length.toLocaleString("en-US")} of 12,288 bytes.`;
      noteEl.dataset.state = "ok";
    } catch (err) {
      if (seq !== imageSeq) return;
      noteEl.textContent = err.message;
      noteEl.dataset.state = "bad";
    }
    showImagePreview();
    touch();
  }
  function countBytes() {
    const p = $("act-panel");
    const text = p.querySelector('[data-act="text"]');
    const noteEl = p.querySelector('[data-act="note"]');
    if (!text || !noteEl) return;
    const max = ACTS[S.act] === "post" ? A.MAX_POST : A.MAX_PROFILE;
    const n = new TextEncoder().encode(text.value).length;
    noteEl.textContent = `${n.toLocaleString("en-US")} of ${max.toLocaleString("en-US")} bytes.`;
    if (n > max) noteEl.dataset.state = "bad";
    else delete noteEl.dataset.state;
  }
  async function makeNext() {
    const p = $("act-panel");
    const q = (k) => p.querySelector(`[data-act="${k}"]`);
    const st = q("status");
    const a = q("p1").value;
    if (a.length < 12) return status(st, "Use a passphrase of at least 12 characters.", true);
    if (a !== q("p2").value) return status(st, "The two passphrases differ.", true);
    try {
      status(st, "Making the key and encrypting its file…");
      U.wipe(S.nextKey);
      const { key, file } = await U.newKeyFile(a, { name: S.agent.name, symbol: S.agent.symbol });
      S.nextKey = key;
      S.nextKeyFile = file;
      q("p1").value = q("p2").value = "";
      if ((await A.byIdentity(key.identity)) !== null) throw new Error("That key is already tied to an agent. Make another.");
      q("next").hidden = false;
      q("next").innerHTML = `<b>Next identity</b><span>${esc(V.identityFromId(key.identity))}</span>`;
      q("saved-wrap").hidden = false;
      q("copy-next-wrap").hidden = false;
      status(st, `The new key file (${esc(U.keyFileName(key.identity, S.agent.symbol))}) was downloaded. Move it somewhere safe, then confirm below. If this browser saved no file, copy its text and keep that instead.`);
      touch();
    } catch (err) {
      status(st, esc(err.message), true);
    }
  }
  async function go(remove = false) {
    if (!S.key || S.busy) return;
    if (!wallet.address) return openWalletDialog($("act-panel").querySelector('[data-act="go"]'));
    const kind = ACTS[S.act];
    const p = $("act-panel");
    const q = (k) => p.querySelector(`[data-act="${k}"]`);
    const st = q("status");
    S.busy = true;
    q("go").disabled = true;
    touch();
    try {
      await wallet.ensureChain();
      const expiresAt = (await V.chainTime()) + 900;
      if (kind === "withdraw") {
        const to = validAddress(q("to").value);
        if (!to) throw new Error("Enter the address to send to (0x and 40 hexadecimal characters).");
        const amount = V.parseUnits(q("amount").value || "0", 18);
        if (!amount) throw new Error("Enter an amount above zero.");
        const identity = S.key.identity;
        const nonce = await V.vault.nonceOf(identity);
        const digest = V.digests.withdraw({ chainId: EVM.chainId, vault: V.vault.address, identity, asset: V.ETH, to, amount, nonce, expiresAt });
        const [theirs] = await V.read(
          V.vault.address,
          "withdrawDigest(bytes32,address,address,uint256,uint256,uint64)",
          ["bytes32", "address", "address", "uint256", "uint256", "uint64"],
          [identity, V.ETH, to, amount, nonce, expiresAt],
          ["bytes32"],
        );
        if (theirs !== "0x" + V.toHex(digest)) throw new Error("The vault computes another digest than this page. Nothing was signed.");
        const signature = V.pq.sign(digest, S.key.secretKey);
        const data = V.vault.withdrawData({ identity, asset: V.ETH, to, amount, expiresAt, publicKey: S.key.publicKey, signature });
        const { hash } = await U.send({ to: V.vault.address, data, words: { InsufficientBalance: "The treasury does not hold that much." } }, (s) => status(st, esc(s) + "…"));
        loadTreasury();
        renderAct(); // redraws the panel with the new balance, so the message goes on the new one
        status($("act-panel").querySelector('[data-act="status"]'), `Withdrawn: ${U.link("tx", hash, hash.slice(0, 12) + "…")}`);
        return;
      }
      // An act of the agent: read its counter and identity now, sign, and check the digest with the contract.
      S.agent = await A.at(ID);
      if (S.agent.identity !== S.key.identity) throw new Error("The agent has moved to another key since this one was opened.");
      let data;
      if (kind === "key") {
        if (!S.nextKey || !q("saved").checked) throw new Error("Make the new key and confirm that you saved its file first.");
        data = V.fromHex(S.nextKey.identity);
      } else if (kind === "feeTo") {
        let to = null;
        if (S.feeMode === "wallet") to = wallet.address;
        else if (S.feeMode === "other") {
          to = validAddress(q("fee-address").value.trim());
          if (!to || to === V.ETH) throw new Error("Enter the address that should receive the tax (0x and 40 hexadecimal characters).");
          if (to.toLowerCase() === A.address.toLowerCase()) throw new Error("The launchpad itself cannot be the fee recipient.");
          if (to.toLowerCase() === String(V.deployments?.contracts?.vault?.address || "").toLowerCase()) throw new Error("The vault itself cannot be the fee recipient. Choose the agent’s treasury instead.");
        }
        if (to && to.toLowerCase() === S.agent.feeTo) throw new Error("That is already the fee recipient.");
        if (!to && S.agent.feeTo === V.ETH) throw new Error("The agent’s treasury is already the fee recipient.");
        data = A.feeToData(to);
      } else if (kind === "image") {
        if (remove) data = new Uint8Array();
        else {
          if (!S.newImage) throw new Error("Choose a picture first.");
          const why = A.checkImage(S.newImage.bytes);
          if (why) throw new Error(why);
          data = S.newImage.bytes;
        }
      } else {
        data = q("text").value;
        const max = kind === "post" ? A.MAX_POST : A.MAX_PROFILE;
        const err = A.checkText(data, max);
        if (err) throw new Error(err);
      }
      const code = A.KIND[{ post: "POST", profile: "PROFILE", key: "KEY", feeTo: "FEE_TO", image: "IMAGE" }[kind]];
      const digest = V.digests.agentAct({ chainId: EVM.chainId, agents: A.address, agentId: ID, identity: S.agent.identity, kind: code, data, nonce: S.agent.nonce, expiresAt });
      const content = "0x" + V.toHex(V.keccak(typeof data === "string" ? V.utf8(data) : data));
      const [theirs] = await V.read(A.address, "actDigest(uint256,uint8,bytes32,uint64)", ["uint256", "uint8", "bytes32", "uint64"], [ID, code, content, expiresAt], ["bytes32"]);
      if (theirs !== "0x" + V.toHex(digest)) throw new Error("The contract computes another digest than this page. Nothing was signed.");
      const signature = V.pq.sign(digest, S.key.secretKey);
      const { hash } = await U.send({ to: A.address, data: A.actData({ id: ID, kind: code, data, expiresAt, publicKey: S.key.publicKey, signature }) }, (s) => status(st, esc(s) + "…"));
      const done = `${
        { post: "Posted", profile: "Profile saved", key: "The agent moved to the new key", feeTo: "Fee recipient changed", image: remove ? "Picture removed" : "Picture changed" }[kind]
      }: ${U.link("tx", hash, hash.slice(0, 12) + "…")}`;
      if (kind === "key") {
        lock();
        status($("unlock-status"), `${done}. Open the new key file to act for the agent.`);
      } else {
        if (kind === "post") q("text").value = "";
        if (kind === "image") dropNewImage();
        status(st, done);
      }
      await refresh().catch(() => {}); // a failed re-read must not replace the confirmation
      if (kind === "feeTo" || kind === "image") {
        renderAct(); // redraw with the new recipient or picture, keeping the message
        status($("act-panel").querySelector('[data-act="status"]'), done);
      }
    } catch (err) {
      status(st, esc(err.message || "The action failed."), true);
    } finally {
      S.busy = false;
      const b = $("act-panel").querySelector('[data-act="go"]');
      if (b) b.disabled = kind === "key" && !(S.nextKey && q("saved")?.checked);
    }
  }

  async function watch() {
    try {
      await wallet.request("wallet_watchAsset", { type: "ERC20", options: { address: S.agent.token, symbol: S.agent.symbol.slice(0, 11), decimals: 18 } });
    } catch (err) {
      if (!wallet.address) openWalletDialog($("facts").querySelector('[data-agent="watch"]'));
    }
  }

  /* ---------- Loading ---------- */
  async function loadTrades() {
    const body = $("trades");
    try {
      const list = await A.trades(ID);
      body.innerHTML = list.length
        ? list
            .slice(0, 25)
            .map(
              (t) =>
                `<tr class="agent-trade-row" data-side="${t.buy ? "buy" : "sell"}"><td>${t.buy ? "Buy" : "Sell"}</td><td>${esc(U.fmtEth(t.eth, 6))}</td><td>${t.fee ? esc(U.fmtEth(t.fee, 6)) : "—"}</td><td>${esc(U.compact(t.tokens))}</td>` +
                `<td>${U.link("address", t.trader, U.short(t.trader))}</td><td>${U.link("tx", t.tx, t.tx.slice(0, 10) + "…")}</td></tr>`,
            )
            .join("")
        : `<tr><td colspan="6">No trades yet.</td></tr>`;
    } catch (err) {
      body.innerHTML = `<tr><td colspan="6">Could not be read: ${esc(err.message)}</td></tr>`;
    }
  }
  async function refresh() {
    S.agent = await A.at(ID);
    renderHead();
    renderCurve();
    renderFees();
    await loadBalances();
    loadImage();
    loadTrades();
    loadLog();
    if (S.agent.taxBps || S.agent.fees) loadPayouts();
  }
  async function load() {
    if (ID === null) return fail(`Choose an agent from the <a href="${esc(window.Site.withNetwork("/agents/"))}">list of agents</a>.`, "Choose an agent");
    try {
      if (!(await U.deployed(undefined, A))) {
        const n = $("notice");
        n.hidden = false;
        n.innerHTML = `Version ${VER} of the agent launchpad is not deployed on ${esc(EVM.name)} yet. Its address is fixed (<code>${esc(A.address || "")}</code>); anyone can deploy it from the <a href="${esc(window.Site.withNetwork("/deploy/"))}">Contracts page</a>.`;
        return fail("There are no agents on this network yet.", "No launchpad here yet");
      }
      const count = await A.count();
      if (ID >= count) return fail(`There is no agent #${ID} on ${esc(EVM.name)}. There ${count === 1 ? "is" : "are"} ${count} so far: see the <a href="${esc(window.Site.withNetwork("/agents/"))}">list of agents</a>.`);
      S.agent = await A.at(ID);
    } catch (err) {
      return fail(`${esc(EVM.name)} could not be reached: ${esc(err.message)}. Reload the page to try again.`, "Agent");
    }
    $("body").hidden = false;
    renderHead();
    renderCurve();
    renderFees();
    renderTrade();
    loadBalances();
    loadImage();
    loadLog();
    loadTrades();
    if (S.agent.taxBps || S.agent.fees) loadPayouts();
  }

  /* ---------- Events ---------- */
  const sideTabs = tablist($("tabs"), {
    onSelect(i) {
      S.side = i === 0 ? "buy" : "sell";
      sideTabs.set(i);
      $("panel").setAttribute("aria-labelledby", i === 0 ? "agent-tab-buy" : "agent-tab-sell");
      $("amount").value = "";
      status($("trade-status"), "");
      renderTrade();
    },
  });
  const actTabs = tablist($("actions"), {
    onSelect(i) {
      if (S.keyRole === "previous" && i !== W) return;
      S.act = i;
      actTabs.set(i);
      renderAct();
    },
  });
  main.addEventListener("click", (e) => {
    const slip = e.target.closest("[data-slip]");
    if (slip) {
      S.slip = BigInt(slip.dataset.slip);
      return renderTrade();
    }
    const chk = e.target.closest("[data-check]");
    if (chk) return checkSig(Number(chk.dataset.check));
    const act = e.target.closest("[data-act]")?.dataset.act;
    if (act === "go") return go();
    if (act === "go-remove") return go(true);
    if (act === "make") return makeNext();
    if (act === "copy-next" && S.nextKeyFile) {
      U.copyKeyFile(S.nextKeyFile, $("copy-status"), $("copy-box"));
      return touch();
    }
    if (act === "fee-wallet" || act === "fee-other" || act === "fee-treasury") {
      S.feeMode = act.slice(4);
      const p = $("act-panel");
      p.querySelectorAll('[data-act^="fee-"][aria-pressed]').forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.act === act)));
      p.querySelector('[data-act="fee-address-wrap"]').hidden = S.feeMode !== "other";
      if (S.feeMode === "other") p.querySelector('[data-act="fee-address"]').focus();
      return touch();
    }
    const k = e.target.closest("[data-agent]")?.dataset.agent;
    if (k === "trade") trade();
    else if (k === "collect") collect();
    else if (k === "max" && S.tokens) {
      $("amount").value = V.formatUnits(S.tokens, 18, 18).replaceAll(",", "");
      renderTrade();
    } else if (k === "deposit") deposit();
    else if (k === "unlock") unlock();
    else if (k === "lock") lock("Locked. The key was cleared from this page.");
    else if (k === "copy-file" && S.keyFile) {
      U.copyKeyFile(S.keyFile, $("copy-status"), $("copy-box"));
      touch();
    }
    else if (k === "watch") watch();
  });
  main.addEventListener("input", (e) => {
    if (e.target.dataset?.agent === "amount") renderTrade();
    if (e.target.dataset?.act === "text") {
      countBytes();
      touch();
    }
  });
  main.addEventListener("change", (e) => {
    if (e.target.dataset?.act === "image") return pickImage(e.target);
    if (e.target.dataset?.act === "saved") {
      const b = $("act-panel").querySelector('[data-act="go"]');
      if (b) b.disabled = !(S.nextKey && e.target.checked);
    }
  });
  wallet.on(() => {
    if (!S.agent) return;
    loadBalances();
    renderHead();
    renderFees();
  });
  U.pairKeyInputs($("file"), $("file-text"));
  addEventListener("pagehide", () => lock());
  let chartWidth = 0;
  new ResizeObserver(() => {
    const w = $("chart").clientWidth;
    if (S.agent && Math.abs(w - chartWidth) > 24) (chartWidth = w), ($("chart").innerHTML = chart(S.agent));
  }).observe($("chart"));
  load();
})();
