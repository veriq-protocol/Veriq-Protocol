/* Shared site behaviour: header, theme, scramble labels, mobile menu, wallet connection. */
(() => {
  "use strict";

  const SITE = window.SITE || {};
  const THEME_KEY = "site-theme";
  const THEME_EVENT = "site:themechange";
  const WALLET_KEY = "site-wallet";

  const clamp = (v, min = 0, max = 1) => Math.min(max, Math.max(min, v));

  // Calls `fn(rect)` on scroll/resize, throttled to animation frames. Returns an unsubscribe.
  function observeRect(el, fn) {
    let frame = 0;
    const run = () => {
      frame = 0;
      fn(el.getBoundingClientRect());
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(run);
    };
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    run();
    return () => {
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      cancelAnimationFrame(frame);
    };
  }

  const esc = (s) =>
    String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  /* ---------- Routes ----------
     Pages use clean URLs (/identity, /docs/quickstart). The offline HTML export sets SITE.root
     (relative path to the site root) and stores each page as a .html file instead. */
  const ROUTE = SITE.route || location.pathname.replace(/\/index\.html$/, "").replace(/(.)\/+$/, "$1") || "/";
  const OFFLINE = typeof SITE.root === "string";
  // All-in-one HTML file: every page lives in one file and is shown in a frame by
  // a small router in the parent, which also hands over the query and fragment.
  const BUNDLE = !!SITE.bundle && window.parent !== window && !!window.parent.__app;
  const search = () => (BUNDLE ? SITE.search || "" : location.search);
  const fragment = () => (BUNDLE ? SITE.hash || "" : location.hash);
  // Go to another page of the site (path such as "/scanner?address=…").
  function go(path) {
    if (BUNDLE) window.parent.__app.go(path);
    else location.href = href(path);
  }
  // Absolute link to a page, for "copy link" buttons; empty when there is no public address.
  function shareUrl(path) {
    const base = (SITE.url || "").replace(/\/$/, "") || (/^https?:$/.test(location.protocol) ? location.origin : "");
    return base ? base + pagePath(path) : "";
  }
  const ASSET = /^\/(css|js|fonts|brand)\/|\.(json|svg|png|ico|woff2?|mp4|webm|jpg|webp|xml|txt|pdf)$/;
  // Pages are served at "<route>/" (GitHub Pages redirects "/docs" to "/docs/"), so page links get the
  // trailing slash: "/scanner?address=…" becomes "/scanner/?address=…". Assets and "/" stay as they are.
  function pagePath(path) {
    if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//")) return path;
    const m = path.match(/^([^?#]*)(.*)$/);
    if (m[1] === "/" || m[1].endsWith("/") || ASSET.test(m[1])) return path;
    return m[1] + "/" + m[2];
  }
  function href(path) {
    if (!OFFLINE || typeof path !== "string" || !path.startsWith("/") || path.startsWith("//")) return pagePath(path);
    const m = path.match(/^([^?#]*)(.*)$/);
    const clean = m[1].replace(/\/+$/, "");
    if (ASSET.test(clean)) return SITE.root + clean.slice(1) + m[2];
    return SITE.root + (clean ? clean.slice(1) : "index") + ".html" + m[2];
  }
  function relink(root) {
    if (!OFFLINE) return;
    const fix = (a) => {
      const v = a.getAttribute("href");
      if (v && v.startsWith("/") && !v.startsWith("//") && !v.startsWith("/api/")) a.setAttribute("href", href(v));
    };
    if (root.matches?.("a[href]")) fix(root);
    root.querySelectorAll?.("a[href]").forEach(fix);
  }

  /* ---------- Chain ----------
     The site runs on an EVM network (site.config.json → evm): accounts are 0x addresses
     (secp256k1 keys), the native currency is ETH and reads go through its public JSON-RPC.
     With a testnet configured (→ testnet), visitors can switch to it in the menu or with
     ?network=testnet. The menu choice is kept in localStorage; a ?network= link lasts only for
     this browser tab (sessionStorage), so a shared link cannot move later visits to the testnet.
     Every page script reads the chosen network as Site.EVM. Contract addresses are the same on
     both networks. */
  const NETWORK_KEY = "veriq-network";
  const NETWORKS = {
    mainnet: { name: "Robinhood Chain", chainId: 4663, currency: "ETH", rpc: "https://rpc.mainnet.chain.robinhood.com", explorer: "https://robinhoodchain.blockscout.com", ...(SITE.evm || {}), testnet: false },
    ...(SITE.testnet ? { testnet: { currency: "ETH", ...SITE.testnet, testnet: true } } : {}),
  };
  const NETWORK = (() => {
    let pick = null;
    try {
      const asked = new URLSearchParams(location.search).get("network");
      if (asked && NETWORKS[asked]) sessionStorage.setItem(NETWORK_KEY, asked);
      pick = sessionStorage.getItem(NETWORK_KEY) || localStorage.getItem(NETWORK_KEY);
    } catch {}
    return pick && NETWORKS[pick] ? pick : "mainnet";
  })();
  const EVM = NETWORKS[NETWORK];
  // A page path for links people copy or share: on the testnet it carries ?network=testnet, so the
  // link opens on the same network as the result it shows.
  function withNetwork(path) {
    if (NETWORK === "mainnet" || typeof path !== "string" || !path.startsWith("/")) return path;
    const m = path.match(/^([^#]*)(.*)$/);
    const url = new URL(m[1], "https://x.invalid");
    url.searchParams.set("network", NETWORK);
    return url.pathname + url.search + m[2];
  }
  const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
  // Normalised (lowercase) address, or null.
  function validAddress(value) {
    const v = String(value || "").trim();
    return EVM_ADDRESS.test(v) ? v.toLowerCase() : null;
  }
  const scanAddress = validAddress;
  const addressHint = `${EVM.name} address (0x followed by 40 hexadecimal characters)`;

  let rpcId = 0;
  // Public RPCs limit how fast one visitor may call them. A request turned away with 429 (too many
  // requests) or 502-504 (busy), or one that never reached the server, is tried again twice, after
  // a short wait (Retry-After when the server sends one, up to 5 seconds).
  const RPC_RETRY = new Set([429, 502, 503, 504]);
  const rpcWait = (ms, signal) =>
    new Promise((resolve, reject) => {
      const t = setTimeout(resolve, ms);
      signal?.addEventListener("abort", () => (clearTimeout(t), reject(signal.reason)), { once: true });
    });
  async function rpcFetch(method, params, signal, url = EVM.rpc) {
    const body = JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params });
    for (let attempt = 0; ; attempt++) {
      let res;
      try {
        res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body, cache: "no-store", signal });
      } catch (err) {
        if (signal?.aborted || attempt >= 2) throw err;
        await rpcWait(700 * (attempt + 1), signal);
        continue;
      }
      if (res.ok || !RPC_RETRY.has(res.status) || attempt >= 2) return res;
      const after = Number(res.headers.get("retry-after"));
      await rpcWait(after > 0 ? Math.min(after * 1000, 5000) : 700 * (attempt + 1), signal);
    }
  }
  async function rpc(method, params = [], signal) {
    const res = await rpcFetch(method, params, signal);
    if (!res.ok) throw new Error(`${EVM.name} RPC ${method} failed (${res.status})`);
    const json = await res.json();
    if (json.error) {
      // Keep the JSON-RPC code and revert data, so callers can decode custom errors.
      const err = new Error(json.error.message || `${EVM.name} RPC ${method} error`);
      err.code = json.error.code;
      err.data = json.error.data;
      throw err;
    }
    return json.result;
  }
  function explorerUrl(kind, value) {
    return `${EVM.explorer.replace(/\/$/, "")}/${kind}/${encodeURIComponent(value)}`;
  }
  // Wei (hex string or bigint) to a readable ETH amount.
  function formatEth(wei, digits = 6) {
    const v = typeof wei === "bigint" ? wei : BigInt(wei || 0);
    const whole = v / 10n ** 18n;
    let frac = (v % 10n ** 18n).toString().padStart(18, "0").slice(0, digits).replace(/0+$/, "");
    if (v > 0n && whole === 0n && !frac) return `< 0.${"0".repeat(Math.max(0, digits - 1))}1`; // dust, not zero
    return `${whole.toLocaleString("en-US")}${frac ? "." + frac : ""}`;
  }

  /* ---------- Theme ---------- */
  function isDark() {
    return document.documentElement.dataset.theme === "dark";
  }
  function syncThemeButtons() {
    document.querySelectorAll(".theme-switch").forEach((b) => b.setAttribute("aria-pressed", String(isDark())));
  }
  function toggleTheme() {
    const next = isDark() ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {}
    window.dispatchEvent(new Event(THEME_EVENT));
  }
  // The browser's toolbar colour (<meta name="theme-color">) matches the page colour of the current theme.
  function syncThemeColor() {
    const meta = document.querySelector('meta[name="theme-color"]');
    const color = meta?.dataset[isDark() ? "dark" : "light"];
    if (color) meta.setAttribute("content", color);
  }
  window.addEventListener(THEME_EVENT, syncThemeButtons);
  window.addEventListener(THEME_EVENT, syncThemeColor);
  window.addEventListener("storage", (e) => {
    if (e.key === THEME_KEY || e.key === null) {
      document.documentElement.dataset.theme = e.newValue === "dark" ? "dark" : "light";
      window.dispatchEvent(new Event(THEME_EVENT));
    }
  });

  /* ---------- Motion ----------
     Animations (3D scenes, the home hero video and sphere) stop when the system asks for reduced motion, or
     when the visitor presses a "Pause" button, which is remembered in localStorage (site-motion).
     Site.reducedMotion works like a MediaQueryList for both: .matches and "change" listeners. */
  const MOTION_KEY = "site-motion";
  const osReduced = matchMedia("(prefers-reduced-motion: reduce)");
  let motionPaused = false;
  try {
    motionPaused = localStorage.getItem(MOTION_KEY) === "paused";
  } catch {}
  const motionListeners = new Set();
  const reducedMotion = {
    get matches() {
      return osReduced.matches || motionPaused;
    },
    addEventListener(type, fn) {
      if (type === "change") motionListeners.add(fn);
    },
    removeEventListener(type, fn) {
      motionListeners.delete(fn);
    },
  };
  const motionChanged = () =>
    motionListeners.forEach((fn) => {
      try {
        fn({ matches: reducedMotion.matches });
      } catch {}
    });
  osReduced.addEventListener("change", motionChanged);
  function syncMotion() {
    document.documentElement.dataset.motion = motionPaused ? "paused" : "running";
    document.querySelectorAll(".motion-toggle").forEach((b) => {
      b.querySelector(".motion-toggle-text").textContent = motionPaused ? "Play" : "Pause";
      b.dataset.paused = String(motionPaused);
    });
  }
  function setMotionPaused(on) {
    motionPaused = !!on;
    try {
      if (motionPaused) localStorage.setItem(MOTION_KEY, "paused");
      else localStorage.removeItem(MOTION_KEY);
    } catch {}
    syncMotion();
    motionChanged();
  }
  // A small "Pause / Play" button (its accessible name ends in "animation"); every one controls all animations.
  function motionToggle() {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "motion-toggle";
    b.innerHTML =
      '<svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true"><path class="motion-icon-pause" d="M3.5 2v8M8.5 2v8" fill="none" stroke="currentColor" stroke-width="1.6"/><path class="motion-icon-play" d="M3 2l7 4-7 4z" fill="currentColor"/></svg><span class="motion-toggle-text">Pause</span><span class="sr-only"> animation</span>';
    b.addEventListener("click", () => setMotionPaused(!motionPaused));
    b.querySelector(".motion-toggle-text").textContent = motionPaused ? "Play" : "Pause";
    b.dataset.paused = String(motionPaused);
    return b;
  }
  window.addEventListener("storage", (e) => {
    if (e.key === MOTION_KEY || e.key === null) {
      motionPaused = e.newValue === "paused";
      syncMotion();
      motionChanged();
    }
  });
  function initMotion() {
    syncMotion();
    // The home hero: video backdrop and sphere.
    document.querySelector(".hero-sphere-caption")?.append(motionToggle());
  }

  /* ---------- Scramble label ---------- */
  const SCRAMBLE = "#%*=+01";
  function scramble(span) {
    const text = span.dataset.text || span.textContent;
    span.dataset.text = text;
    const mq = matchMedia("(prefers-reduced-motion: reduce), (hover: none)");
    if (mq.matches) return;
    cancelAnimationFrame(span._scramble || 0);
    const chars = [...text];
    const start = performance.now();
    const step = (now) => {
      const p = mq.matches ? 1 : Math.min((now - start) / 230, 1);
      const shown = Math.floor(p * chars.length);
      const tick = Math.floor((now - start) / 36);
      span.textContent = chars
        .map((c, i) => (i <= shown || !/[a-z0-9]/i.test(c) ? c : SCRAMBLE[(3 * i + tick) % SCRAMBLE.length]))
        .join("");
      if (p < 1) span._scramble = requestAnimationFrame(step);
    };
    span._scramble = requestAnimationFrame(step);
  }
  function bindScramble(root = document) {
    root
      .querySelectorAll(".desktop-nav a > span, .mobile-links a > span, .action-link > span[aria-hidden]")
      .forEach((span) => {
        if (span._scrambleBound) return;
        span._scrambleBound = true;
        span.addEventListener("pointerenter", () => scramble(span));
      });
  }

  /* ---------- Header ---------- */
  function initHeader() {
    const header = document.querySelector(".site-header");
    if (!header) return;
    const isHome = ROUTE === "/";
    if (isHome) {
      let floating = false;
      let frame = 0;
      const update = () => {
        frame = 0;
        const y = window.scrollY;
        floating = floating ? y > 25 : y >= 72;
        header.dataset.floating = String(floating);
      };
      const schedule = () => {
        if (!frame) frame = requestAnimationFrame(update);
      };
      window.addEventListener("scroll", schedule, { passive: true });
      window.addEventListener("pageshow", schedule);
      schedule();
    }

    header.querySelectorAll(".theme-switch").forEach((b) => b.addEventListener("click", toggleTheme));
    syncThemeButtons();

    const menu = header.querySelector(".mobile-menu");
    const trigger = header.querySelector(".menu-trigger");
    if (menu && trigger) {
      trigger.addEventListener("click", () => {
        // The button shows only where the menu is used (below 1400px). A closed <dialog> always computes
        // to display: none, so the check is on the button: a modal that cannot be seen would block the page.
        if (menu.open || getComputedStyle(trigger).display === "none") return;
        menu.showModal();
        trigger.setAttribute("aria-expanded", "true");
      });
      menu.addEventListener("close", () => trigger.setAttribute("aria-expanded", "false"));
      menu.querySelector(".menu-close")?.addEventListener("click", () => menu.close());
      menu.querySelectorAll("a").forEach((a) => a.addEventListener("click", () => menu.close()));
      matchMedia("(min-width: 1400px)").addEventListener("change", (e) => e.matches && menu.open && menu.close());
    }
  }

  /* ---------- Wallet ----------
     Browser wallets announce themselves with EIP-6963; older ones only set window.ethereum.
     Every request goes through the wallet's EIP-1193 provider, so keys never reach the page. */
  const INSTALLS = [
    { name: "MetaMask", url: "https://metamask.io/download/" },
    { name: "Rabby", url: "https://rabby.io/" },
    { name: "Coinbase Wallet", url: "https://www.coinbase.com/wallet/downloads" },
  ];
  const CHAIN_HEX = "0x" + Number(EVM.chainId).toString(16);
  const announced = new Map();
  window.addEventListener("eip6963:announceProvider", (e) => {
    const d = e.detail;
    if (!d?.info?.uuid || !d.provider) return;
    announced.set(d.info.uuid, d);
    if (document.getElementById("wallet-selection")?.open) renderChoices();
  });
  window.dispatchEvent(new Event("eip6963:requestProvider"));

  function injectedName(p) {
    if (p.isRabby) return "Rabby";
    if (p.isCoinbaseWallet) return "Coinbase Wallet";
    if (p.isBraveWallet) return "Brave Wallet";
    if (p.isOkxWallet || p.isOKExWallet) return "OKX Wallet";
    if (p.isTrust || p.isTrustWallet) return "Trust Wallet";
    if (p.isMetaMask) return "MetaMask";
    return "Browser wallet";
  }
  function detectedWallets() {
    const list = [...announced.values()].map((d) => ({ id: d.info.rdns || d.info.uuid, name: d.info.name || "Browser wallet", icon: d.info.icon, instance: d.provider }));
    const eth = window.ethereum;
    if (!list.length && eth?.request) list.push({ id: "injected", name: injectedName(eth), icon: null, instance: eth });
    return list;
  }

  const wallet = {
    address: null,
    name: null,
    id: null,
    provider: null,
    chainId: null,
    connecting: null,
    listeners: new Set(),
    on(fn) {
      this.listeners.add(fn);
      return () => this.listeners.delete(fn);
    },
    emit() {
      this.listeners.forEach((fn) => fn(this));
      window.dispatchEvent(new CustomEvent("site:wallet", { detail: this.address }));
    },
    get onChain() {
      return this.chainId === Number(EVM.chainId);
    },
    request(method, params) {
      if (!this.provider) return Promise.reject(new Error("Connect a wallet first."));
      return this.provider.request(params === undefined ? { method } : { method, params });
    },
    async readChain() {
      this.chainId = Number.parseInt(await this.request("eth_chainId"), 16);
      return this.chainId;
    },
    // Ask the wallet to use the configured chain, adding it to the wallet when it is unknown.
    async ensureChain() {
      if (!this.provider) throw new Error("Connect a wallet first.");
      if (this.onChain) return;
      // The wallet may have changed networks without telling the page: ask it again first.
      await this.readChain().catch(() => {});
      if (this.onChain) return this.emit();
      // A wallet signed in through Privy (a wallet app linked to this browser among them) moves through
      // Privy, which then gives a provider that knows the new chain.
      if (this.id === PRIVY_ID && privyLoad) {
        try {
          const ctl = await privyLoad;
          const fresh = (await ctl.switchChain(Number(EVM.chainId)).catch(async (err) => {
            if (err?.code === 4001 || /user (rejected|denied)|rejected by user|cancel/i.test(String(err?.message || ""))) throw err;
            return await ctl.freshProvider();
          })) || null;
          if (fresh && fresh !== this.provider) useProvider(fresh);
          await this.readChain();
          if (this.onChain) return this.emit();
        } catch (err) {
          if (err?.code === 4001 || /user (rejected|denied)|rejected by user|cancel/i.test(String(err?.message || ""))) throw friendly(err, "");
        }
      }
      try {
        await this.request("wallet_switchEthereumChain", [{ chainId: CHAIN_HEX }]);
      } catch (err) {
        const code = err?.code ?? err?.data?.originalError?.code;
        if (code !== 4902 && !/unrecognized|not been added|unknown chain|unsupported|not approved/i.test(err?.message || "")) throw friendly(err, chainHelp(this.chainId));
        await this.request("wallet_addEthereumChain", [
          { chainId: CHAIN_HEX, chainName: EVM.name, nativeCurrency: { name: "Ether", symbol: EVM.currency, decimals: 18 }, rpcUrls: [EVM.rpc], blockExplorerUrls: [EVM.explorer] },
        ]).catch((e) => {
          throw friendly(e, `Add ${EVM.name} to your wallet to continue.`);
        });
      }
      // Some wallets answer first and change networks a moment later.
      for (let i = 0; i < 12; i++) {
        await this.readChain().catch(() => {});
        if (this.onChain) break;
        await new Promise((r) => setTimeout(r, 500));
      }
      if (!this.onChain) throw new Error(chainHelp(this.chainId));
      this.emit();
    },
    // EIP-191 personal_sign of a UTF-8 message; returns the 65-byte signature as hex.
    async signMessage(text) {
      const hex = "0x" + [...new TextEncoder().encode(text)].map((b) => b.toString(16).padStart(2, "0")).join("");
      return this.request("personal_sign", [hex, this.address]).catch((e) => {
        throw friendly(e, "The wallet did not sign the message.");
      });
    },
    // Sends a transaction from the connected account on the configured chain; resolves with its hash.
    // A flow that checked one account passes it as tx.from: if the wallet has switched to another
    // account since, nothing is sent, so a bond or an approval cannot go out from an account the page did not check.
    async sendTransaction(tx) {
      if (tx.from !== undefined && validAddress(tx.from) !== validAddress(this.address)) {
        throw new Error("Your wallet switched to another account during this step. Nothing was sent: start again with the account you want to use.");
      }
      await this.ensureChain();
      // The cached chain ID only changes through chainChanged events, so read it again right before
      // sending: the contracts have the same addresses on every network.
      await this.readChain();
      if (!this.onChain) throw new Error(chainHelp(this.chainId));
      const clean = { from: this.address, chainId: CHAIN_HEX, ...tx };
      if (typeof clean.value === "bigint") clean.value = "0x" + clean.value.toString(16);
      if (typeof clean.gas === "bigint") clean.gas = "0x" + clean.gas.toString(16);
      return this.request("eth_sendTransaction", [clean]).catch((e) => {
        throw friendly(e, "The wallet did not send the transaction.");
      });
    },
  };
  // What to do when the wallet still reports another chain, naming the chain it reports.
  function chainHelp(id) {
    const now = Number.isFinite(id) ? `Your wallet reports chain ${id}, not ${EVM.name} (chain ${Number(EVM.chainId)}). ` : "";
    return `${now}Switch your wallet to ${EVM.name}. If it already shows ${EVM.name}, disconnect here and connect again, or open this page in your wallet app’s own browser.`;
  }
  // Takes a new provider for the connected wallet, such as Privy's after a change of network.
  function useProvider(p) {
    unbindProvider();
    wallet.provider = p;
    bindProvider(p);
  }
  function friendly(err, fallback) {
    const code = err?.code;
    const text = String(err?.message || "");
    const keep = (e) => Object.assign(e, { code, data: err?.data ?? err?.error?.data });
    if (code === 4001 || /user (rejected|denied)|rejected by user|cancel/i.test(text)) return keep(new Error("You declined the request in your wallet."));
    if (/insufficient funds/i.test(text)) return keep(new Error(`Not enough ${EVM.currency} on ${EVM.name} to pay for this transaction.`));
    return keep(new Error(text && text.length < 160 ? text : fallback));
  }

  let bound = null;
  function bindProvider(p) {
    unbindProvider();
    const accounts = (list) => {
      const next = validAddress(list?.[0]);
      if (!next) return disconnectWallet();
      if (next === wallet.address) return;
      wallet.address = next;
      closeAccount();
      renderTrigger();
      wallet.emit();
    };
    const chain = (id) => {
      wallet.chainId = Number.parseInt(id, 16);
      renderTrigger();
      if (document.querySelector(".wallet-account")) openAccount();
      wallet.emit();
    };
    const gone = () => disconnectWallet();
    p.on?.("accountsChanged", accounts);
    p.on?.("chainChanged", chain);
    p.on?.("disconnect", gone);
    bound = () => {
      p.removeListener?.("accountsChanged", accounts);
      p.removeListener?.("chainChanged", chain);
      p.removeListener?.("disconnect", gone);
    };
  }
  function unbindProvider() {
    bound?.();
    bound = null;
  }

  async function connectWallet(entry, silent = false) {
    wallet.connecting = entry.name;
    renderTrigger();
    renderChoices();
    try {
      const list = await entry.instance.request({ method: silent ? "eth_accounts" : "eth_requestAccounts" });
      const address = validAddress(list?.[0]);
      if (!address) {
        if (silent) return false;
        throw new Error("The wallet returned no account.");
      }
      wallet.address = address;
      wallet.name = entry.name;
      wallet.id = entry.id;
      wallet.provider = entry.instance;
      wallet.chainId = Number.parseInt(await entry.instance.request({ method: "eth_chainId" }), 16);
      bindProvider(entry.instance);
      try {
        localStorage.setItem(WALLET_KEY, entry.id);
      } catch {}
      return true;
    } catch (err) {
      if (!silent) showFeedback(friendly(err, "Wallet connection failed.").message);
      return false;
    } finally {
      wallet.connecting = null;
      renderTrigger();
      renderChoices();
      wallet.emit();
    }
  }

  async function disconnectWallet() {
    if (wallet.id === PRIVY_ID) privySignOut();
    // EIP-1193 has no disconnect; drop the site's permission where the wallet supports it.
    else wallet.provider?.request?.({ method: "wallet_revokePermissions", params: [{ eth_accounts: {} }] }).catch(() => {});
    unbindProvider();
    wallet.address = wallet.name = wallet.id = wallet.provider = wallet.chainId = null;
    try {
      localStorage.removeItem(WALLET_KEY);
    } catch {}
    closeAccount();
    renderTrigger();
    wallet.emit();
  }

  let feedbackTimer = 0;
  function showFeedback(text) {
    const control = document.querySelector(".site-header .wallet-control");
    if (!control) return;
    let el = control.querySelector(".wallet-feedback");
    if (!el) {
      el = document.createElement("p");
      el.className = "wallet-feedback";
      el.setAttribute("role", "status");
      control.append(el);
    }
    el.textContent = text;
    clearTimeout(feedbackTimer);
    feedbackTimer = setTimeout(() => el.remove(), 4200);
  }

  const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;

  function renderTrigger() {
    const btn = document.querySelector(".site-header .wallet-trigger");
    if (!btn) return;
    if (wallet.address) {
      const off = !wallet.onChain;
      btn.innerHTML = `<i class="wallet-connected-dot"${off ? ' data-off="true"' : ""}></i><span>${short(wallet.address)}</span><span aria-hidden="true">⌄</span>`;
      btn.setAttribute("aria-label", `Connected wallet ${short(wallet.address)}${off ? `, not on ${EVM.name}` : ""}`);
      btn.removeAttribute("aria-haspopup");
      btn.setAttribute("aria-expanded", String(!!document.querySelector(".wallet-account")));
      btn.setAttribute("aria-disabled", "false");
    } else if (wallet.connecting) {
      btn.innerHTML = `<i class="wallet-spinner"></i>Connecting…`;
      btn.setAttribute("aria-label", "Connecting wallet");
      btn.setAttribute("aria-disabled", "true");
    } else {
      btn.innerHTML = `Connect<span class="wallet-trigger-extra"> Wallet</span><span class="wallet-trigger-arrow" aria-hidden="true">↗</span>`;
      btn.setAttribute("aria-label", "Connect Wallet");
      btn.setAttribute("aria-haspopup", "dialog");
      btn.removeAttribute("aria-expanded");
      btn.setAttribute("aria-disabled", "false");
    }
  }

  // Link that opens this page inside a wallet app's own browser (phones have no extensions).
  function inAppLinks() {
    if (!/^https?:$/.test(location.protocol) || /^(localhost|127\.|\[::1\])/.test(location.hostname)) return [];
    const page = shareUrl(ROUTE) || location.href;
    const bare = page.replace(/^https?:\/\//, "");
    return [
      { name: "MetaMask app", url: `https://metamask.app.link/dapp/${bare}` },
      { name: "Coinbase Wallet app", url: `https://go.cb-w.com/dapp?cb_url=${encodeURIComponent(page)}` },
    ];
  }

  function renderChoices() {
    const box = document.querySelector("#wallet-selection .wallet-choices");
    if (!box) return;
    const found = detectedWallets();
    const rows = [];
    const row = (inner, attrs) => `<${attrs.tag} class="wallet-row" ${attrs.extra}>${inner}<span class="wallet-row-arrow" aria-hidden="true">↗</span></${attrs.tag}>`;
    const generic = `<i class="wallet-generic-icon"></i>`;
    if (!found.length) {
      const phone = matchMedia("(hover: none) and (pointer: coarse)").matches;
      rows.push(
        `<p class="wallet-availability">${phone ? "Phones have no wallet extensions. Open this page inside your wallet app's browser, or install a wallet below." : "No browser wallet found. Install one below, then reload this page."}</p>`,
      );
      if (phone)
        inAppLinks().forEach((w) =>
          rows.push(row(`<span class="wallet-row-icon" aria-hidden="true">${generic}</span><span><strong>${esc(w.name)}</strong><small>Open ${esc(SITE.brand || "")} there</small></span>`, { tag: "a", extra: `href="${esc(w.url)}" rel="noopener noreferrer"` })),
        );
    }
    found.forEach((w, i) => {
      const icon = w.icon && /^data:image\/(png|svg\+xml|webp|jpeg)[;,]/.test(w.icon) ? `<img src="${esc(w.icon)}" width="27" height="27" alt="">` : generic;
      rows.push(
        row(`<span class="wallet-row-icon" aria-hidden="true">${icon}</span><span><strong>${esc(w.name)}</strong><small>${wallet.connecting === w.name ? "Connecting…" : "Detected"}</small></span>`, {
          tag: "button",
          extra: `type="button" data-connect="${i}"${wallet.connecting ? " disabled" : ""}`,
        }),
      );
    });
    INSTALLS.filter((w) => !found.some((f) => f.name.toLowerCase().startsWith(w.name.toLowerCase()))).forEach((w) => {
      rows.push(row(`<span class="wallet-row-icon" aria-hidden="true">${generic}</span><span><strong>${w.name}</strong><small>Install</small></span>`, { tag: "a", extra: `href="${w.url}" target="_blank" rel="noopener noreferrer"` }));
    });
    box.innerHTML = rows.join("");
    box.querySelectorAll("[data-connect]").forEach((b) =>
      b.addEventListener("click", async () => {
        const entry = found[Number(b.dataset.connect)];
        if (entry && (await connectWallet(entry))) document.getElementById("wallet-selection")?.close();
      }),
    );
  }

  let returnFocus = null;
  function openWalletDialog(from, browserWallets = false) {
    if (PRIVY && !privyFailed && !browserWallets) return connectWithPrivy(from);
    const dialog = document.getElementById("wallet-selection");
    if (!dialog || dialog.open || wallet.connecting) return;
    if (wallet.address) return;
    returnFocus = from || document.activeElement;
    window.dispatchEvent(new Event("eip6963:requestProvider"));
    renderChoices();
    dialog.showModal();
  }

  function closeAccount() {
    document.querySelector(".wallet-account")?.remove();
    const btn = document.querySelector(".site-header .wallet-trigger");
    if (btn && wallet.address) btn.setAttribute("aria-expanded", "false");
  }

  function openAccount() {
    const control = document.querySelector(".site-header .wallet-control");
    if (!control || !wallet.address) return;
    closeAccount();
    const off = !wallet.onChain;
    const box = document.createElement("div");
    box.className = "wallet-account";
    box.id = "connected-wallet-account";
    box.setAttribute("role", "region");
    box.setAttribute("aria-label", "Connected wallet account");
    box.innerHTML =
      `<div class="wallet-account-summary"><div class="wallet-account-provider"><span><i${off ? ' data-off="true"' : ""}></i>${esc(wallet.name)}</span><small>${off ? "Other network" : esc(EVM.name)}</small></div>` +
      `<code class="wallet-full-address">${esc(wallet.address)}</code>` +
      `<div class="wallet-balance"><span>Balance on ${esc(EVM.name)}</span><strong aria-live="polite">Loading…</strong></div></div>` +
      `<div class="wallet-account-actions">` +
      (off ? `<button type="button" data-switch>Switch to ${esc(EVM.name)}<span aria-hidden="true">⇄</span></button>` : "") +
      `<button type="button" data-copy>Copy address<span aria-hidden="true">⧉</span></button><a href="${explorerUrl("address", wallet.address)}" target="_blank" rel="noopener noreferrer">View on explorer<span aria-hidden="true">↗</span></a><button type="button" class="wallet-disconnect">Disconnect<span aria-hidden="true">↘</span></button></div>`;
    control.append(box);
    control.querySelector(".wallet-trigger").setAttribute("aria-expanded", "true");
    const balance = box.querySelector(".wallet-balance strong");
    rpc("eth_getBalance", [wallet.address, "latest"])
      .then((wei) => (balance.textContent = `${formatEth(wei)} ${EVM.currency}`))
      .catch(() => (balance.textContent = "Unavailable"));
    box.querySelector("[data-switch]")?.addEventListener("click", () => wallet.ensureChain().catch((e) => showFeedback(e.message)));
    const copy = box.querySelector("[data-copy]");
    copy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(wallet.address);
        copy.firstChild.textContent = "Address copied";
      } catch {
        copy.firstChild.textContent = "Copy failed · retry";
      }
      setTimeout(() => copy.isConnected && (copy.firstChild.textContent = "Copy address"), 1800);
    });
    box.querySelector(".wallet-disconnect").addEventListener("click", () => {
      disconnectWallet();
      control.querySelector(".wallet-trigger")?.focus({ preventScroll: true });
    });
  }

  /* ---------- Privy ----------
     With privy.appId in site.config.json, connecting goes through Privy's sign-in window, limited to external
     wallets (privy.loginMethods). The bundle in js/privy/ loads only when someone clicks Connect, or on a later
     visit to a page that uses the wallet, to restore the session. Privy needs HTTPS (or localhost), so the
     offline export keeps the browser-wallet list. If Privy does not load or does not answer, the browser-wallet
     list opens instead. */
  const PRIVY_ID = "privy";
  const WALLET_PAGE = /^\/(identity|wallet|vault|verify|deploy)$/.test(ROUTE);
  const PRIVY =
    SITE.privy && !BUNDLE && (location.protocol === "https:" || /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)) ? SITE.privy : null;
  let privyLoad = null;
  let privyFailed = false;

  function timeout(promise, ms, message) {
    let timer;
    return Promise.race([promise, new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(message)), ms)))]).finally(() => clearTimeout(timer));
  }
  // Resolves with the first Privy state that `test` accepts (the current one included).
  function privyState(ctl, test, ms, message) {
    if (test(ctl.state)) return Promise.resolve(ctl.state);
    let off;
    return timeout(new Promise((resolve) => (off = ctl.on((s) => test(s) && resolve(s)))), ms, message).finally(() => off?.());
  }
  function loadPrivy() {
    privyLoad ||= timeout(import(PRIVY.src), 20000, "Privy did not load.")
      .then((mod) => {
        const look = isDark() ? PRIVY.dark : PRIVY.light;
        const ctl = mod.mount({
          appId: PRIVY.appId,
          clientId: PRIVY.clientId,
          loginMethods: PRIVY.loginMethods,
          chain: { id: Number(EVM.chainId), name: EVM.name, currency: EVM.currency, rpc: EVM.rpc, explorer: EVM.explorer },
          theme: look.theme,
          accent: look.accent,
          logo: new URL("/brand/logo-mark.svg", location.href).href,
          header: `Connect to ${SITE.brand || "this site"}`,
          // Linked in the footer of Privy's sign-in window.
          terms: new URL("/terms/", location.href).href,
          privacy: new URL("/privacy/", location.href).href,
        });
        ctl.on(onPrivyState);
        return ctl;
      })
      .catch((err) => {
        privyLoad = null; // a later click may try again
        throw new Error(/did not load/.test(err?.message || "") ? err.message : "Privy could not load.");
      });
    return privyLoad;
  }
  function privyFallback(from, err) {
    privyFailed = true; // for the rest of this page
    wallet.connecting = null;
    renderTrigger();
    showFeedback(`${err?.message || "Privy is not available."} Choose a browser wallet instead.`);
    openWalletDialog(from, true);
  }
  async function connectWithPrivy(from) {
    if (wallet.connecting || wallet.address) return;
    returnFocus = from || document.activeElement;
    wallet.connecting = "Privy";
    renderTrigger();
    try {
      const ctl = await loadPrivy();
      const state = await privyState(ctl, (s) => s.status !== "loading", 15000, "Privy is not responding.");
      if (state.status === "error") throw new Error(state.message);
      if (state.status === "connected") return adoptPrivy(state);
      if (!ctl.login) throw new Error("Privy is not ready.");
      ctl.login(); // Privy's modal; the outcome arrives in onPrivyState
    } catch (err) {
      privyFallback(from, err);
    }
  }
  async function adoptPrivy(state) {
    const address = validAddress(state.address);
    if (!address || (wallet.id === PRIVY_ID && wallet.address === address && wallet.provider === state.provider)) {
      wallet.connecting = null;
      renderTrigger();
      return;
    }
    if (wallet.id === PRIVY_ID) unbindProvider();
    wallet.connecting = null;
    const ok = await connectWallet({ id: PRIVY_ID, name: state.name, icon: null, instance: state.provider }, true);
    if (!ok) showFeedback("Privy connected, but the wallet shared no account.");
    if (returnFocus) {
      returnFocus = null;
      requestAnimationFrame(() => {
        if (!document.activeElement || document.activeElement === document.body) document.querySelector(".site-header .wallet-trigger")?.focus({ preventScroll: true });
      });
    }
  }
  // Privy is loaded only on a click or to restore a Privy session, so a Privy sign-in is always wanted,
  // unless a browser wallet was connected through the fallback list meanwhile.
  function onPrivyState(state) {
    if (state.status === "connected") {
      if (!wallet.address || wallet.id === PRIVY_ID) adoptPrivy(state);
    } else if (state.status === "signed-out") {
      if (wallet.id === PRIVY_ID) disconnectWallet();
    } else if (state.status === "closed" || state.status === "error") {
      if (wallet.connecting === "Privy") {
        wallet.connecting = null;
        renderTrigger();
        if (state.status === "error") showFeedback(state.message);
        restoreFocus();
      }
    }
  }
  // After Privy's window closes, keyboard focus goes back to the button that opened it (or the header
  // button, when the page has re-drawn that one), unless Privy has already put it somewhere.
  function restoreFocus() {
    const target = returnFocus?.isConnected ? returnFocus : document.querySelector(".site-header .wallet-trigger");
    returnFocus = null;
    requestAnimationFrame(() => {
      if (!document.activeElement || document.activeElement === document.body) target?.focus({ preventScroll: true });
    });
  }
  function privySignOut() {
    privyLoad?.then((ctl) => ctl.logout?.()).catch(() => {});
  }
  // A visitor who signed in through Privy before: load Privy quietly and reconnect if the session is still valid.
  function restorePrivy() {
    loadPrivy()
      .then((ctl) => privyState(ctl, (s) => !["loading", "waiting-wallet"].includes(s.status), 20000, "Privy did not answer."))
      .then((state) => {
        if (state.status === "connected") return adoptPrivy(state);
        try {
          localStorage.removeItem(WALLET_KEY);
        } catch {}
      })
      .catch(() => {});
  }

  function initWallet() {
    const dialog = document.getElementById("wallet-selection");
    const trigger = document.querySelector(".site-header .wallet-trigger");
    if (!dialog || !trigger) return;
    trigger.addEventListener("click", () => {
      if (wallet.connecting) return;
      if (wallet.address) {
        document.querySelector(".wallet-account") ? closeAccount() : openAccount();
      } else openWalletDialog(trigger);
    });
    dialog.querySelector(".wallet-dialog-close")?.addEventListener("click", () => dialog.close());
    dialog.addEventListener("click", (e) => e.target === dialog && dialog.close());
    dialog.addEventListener("close", () => {
      const target = returnFocus?.isConnected ? returnFocus : trigger;
      returnFocus = null;
      target?.focus({ preventScroll: true });
    });
    document.addEventListener("pointerdown", (e) => {
      const control = document.querySelector(".site-header .wallet-control");
      if (document.querySelector(".wallet-account") && !control.contains(e.target)) closeAccount();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && document.querySelector(".wallet-account")) {
        closeAccount();
        trigger.focus({ preventScroll: true });
      }
    });
    // Any page button marked data-wallet-connect opens the wallet selection.
    document.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-wallet-connect]");
      if (btn) {
        e.preventDefault();
        openWalletDialog(btn);
      }
    });
    // Reconnect silently (eth_accounts never prompts) when this site was connected before.
    let remembered = null;
    try {
      remembered = localStorage.getItem(WALLET_KEY);
    } catch {}
    if (remembered === PRIVY_ID) {
      // Privy's code is large, so it is restored only on pages that use the wallet. Elsewhere (docs,
      // legal pages) the header offers Connect, which signs in again at once while the session is valid.
      if (PRIVY && WALLET_PAGE) restorePrivy();
    } else if (remembered) {
      setTimeout(() => {
        const entry = detectedWallets().find((w) => w.id === remembered);
        if (entry) connectWallet(entry, true);
      }, 250);
    }
  }

  /* ---------- DOM morph: patch existing nodes so CSS transitions keep running ---------- */
  function sameNode(a, b) {
    return (
      a.nodeType === b.nodeType &&
      a.nodeName === b.nodeName &&
      (a.nodeType !== 1 || a.getAttribute("data-key") === b.getAttribute("data-key"))
    );
  }
  function morphChildren(target, source) {
    const current = [...target.childNodes];
    const next = [...source.childNodes];
    next.forEach((node, i) => {
      const existing = current[i];
      if (!existing) return target.appendChild(node);
      if (!sameNode(existing, node)) return target.replaceChild(node, existing);
      if (node.nodeType !== 1) {
        if (existing.nodeValue !== node.nodeValue) existing.nodeValue = node.nodeValue;
        return;
      }
      for (const { name } of [...existing.attributes]) if (!node.hasAttribute(name)) existing.removeAttribute(name);
      for (const { name, value } of [...node.attributes]) if (existing.getAttribute(name) !== value) existing.setAttribute(name, value);
      morphChildren(existing, node);
    });
    for (let i = current.length - 1; i >= next.length; i--) current[i].remove();
  }
  function morph(target, html) {
    const tpl = document.createElement("template");
    tpl.innerHTML = html;
    morphChildren(target, tpl.content);
  }

  /* ---------- Tablist with arrow-key navigation ---------- */
  function tablist(el, { onSelect, orientation = "horizontal" }) {
    const mobile = matchMedia("(max-width: 760px)");
    const dir = () => (mobile.matches ? "horizontal" : orientation);
    const sync = () => el.setAttribute("aria-orientation", dir());
    mobile.addEventListener("change", sync);
    sync();
    const buttons = () => [...el.querySelectorAll('[role="tab"]')];
    el.addEventListener("click", (e) => {
      const btn = e.target.closest('[role="tab"]');
      if (btn) onSelect(buttons().indexOf(btn));
    });
    el.addEventListener("keydown", (e) => {
      const btn = e.target.closest('[role="tab"]');
      if (!btn) return;
      const prev = dir() === "vertical" ? "ArrowUp" : "ArrowLeft";
      const next = dir() === "vertical" ? "ArrowDown" : "ArrowRight";
      if (![prev, next, "Home", "End"].includes(e.key)) return;
      e.preventDefault();
      const list = buttons();
      const i = list.indexOf(btn);
      const to = e.key === "Home" ? 0 : e.key === "End" ? list.length - 1 : (list.length + i + (e.key === prev ? -1 : 1)) % list.length;
      onSelect(to);
      list[to]?.focus();
    });
    return {
      set(active) {
        buttons().forEach((b, i) => {
          b.setAttribute("aria-selected", String(i === active));
          b.tabIndex = i === active ? 0 : -1;
        });
      },
    };
  }

  /* ---------- HD canvas rendering ----------
     Canvases draw at the screen's full pixel density (up to 3×) and up to 60
     frames per second. frameGuard() reports a device that cannot keep up, so
     the canvas can fall back to a lighter density and frame rate. */
  const HD_MAX_RATIO = 3;
  const HD_FPS = 60;
  function hdRatio(w, h, budget) {
    return Math.max(1, Math.min(devicePixelRatio || 1, HD_MAX_RATIO, Math.sqrt(budget / Math.max(1, w * h))));
  }
  // Calls onSlow once when draws cost too much or frames arrive too late.
  function frameGuard(onSlow) {
    const WARMUP = 10;
    let n = -WARMUP,
      cost = 0,
      gap = 0,
      gaps = 0,
      tripped = false;
    const guard = (drawMs, gapMs, targetMs) => {
      if (tripped || ++n <= 0) return;
      cost += drawMs;
      if (gapMs > 0) {
        gap += Math.min(gapMs, 250);
        gaps++;
      }
      if (n < 30) return;
      const slow = cost / n > 9 || (gaps > 20 && gap / gaps > targetMs * 1.7);
      n = cost = gap = gaps = 0;
      if (slow) {
        tripped = true;
        onSlow();
      }
    };
    guard.reset = () => {
      if (tripped) return;
      n = -WARMUP;
      cost = gap = gaps = 0;
    };
    return guard;
  }

  /* ---------- Network switch ----------
     Buttons with data-network inside .network-switch (in the menu, and on the deploy page) pick the
     network; the page then reloads so every script starts on the new one. On the testnet a badge
     next to the logo says so, and elements marked data-network-name show the network's name. */
  function setNetwork(name) {
    if (!NETWORKS[name]) return;
    try {
      localStorage.setItem(NETWORK_KEY, name);
      sessionStorage.removeItem(NETWORK_KEY);
    } catch {}
    if (name === NETWORK) return;
    const url = new URL(location.href);
    if (url.searchParams.has("network")) {
      url.searchParams.delete("network");
      location.replace(url.href);
    } else location.reload();
  }
  function initNetwork() {
    if (!NETWORKS.testnet) return;
    document.querySelectorAll(".network-switch [data-network]").forEach((btn) => {
      btn.setAttribute("aria-pressed", String(btn.dataset.network === NETWORK));
      btn.addEventListener("click", () => setNetwork(btn.dataset.network));
    });
    document.querySelectorAll("[data-network-name]").forEach((el) => (el.textContent = EVM.name));
    document.documentElement.dataset.network = NETWORK;
    if (NETWORK !== "testnet") return;
    const actions = document.querySelector(".site-header .site-actions");
    if (actions && !document.querySelector(".network-badge")) {
      const badge = document.createElement("button");
      badge.type = "button";
      badge.className = "network-badge";
      badge.textContent = "Testnet";
      badge.title = `${EVM.name} (chain ID ${EVM.chainId}). Its ETH has no value. Click to switch back to ${NETWORKS.mainnet.name}.`;
      badge.setAttribute("aria-label", `${EVM.name}, test ETH has no value. Switch back to ${NETWORKS.mainnet.name}`);
      badge.addEventListener("click", () => setNetwork("mainnet"));
      actions.prepend(badge);
    }
  }

  /* ---------- English-only form controls ----------
     A visible <input type="file"> draws its own button and "No file chosen" text in the visitor's
     language, and the browser's validation bubbles use that language too. Each file input is wrapped
     in a .file-pick with an English button and the chosen file's name, the real input lying invisible
     on top (so a tap, a keyboard press or a dropped file still reach it), and validation messages are
     set in English. */
  // Dates and times are shown in UTC and say so, so every visitor reads the same moment in the same
  // words, whatever the device's time zone or language. `value` is a Date or milliseconds.
  const WHEN = {
    datetime: { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" },
    full: { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" },
    date: { day: "numeric", month: "short", year: "numeric" },
    long: { day: "numeric", month: "long", year: "numeric" },
    time: { hour: "2-digit", minute: "2-digit" },
    seconds: { hour: "2-digit", minute: "2-digit", second: "2-digit" },
  };
  function when(value, kind = "datetime") {
    const d = value instanceof Date ? value : new Date(value);
    if (!Number.isFinite(d.getTime())) return "";
    const o = WHEN[kind] || WHEN.datetime;
    const text = d.toLocaleString("en-US", { ...o, timeZone: "UTC", hourCycle: "h23" });
    return o.hour ? `${text} UTC` : text;
  }
  const FILE_SKIP = ".file-pick, .pqt-file";
  function syncFile(input) {
    const wrap = input?.closest?.(".file-pick");
    if (!wrap) return;
    const file = input.files?.[0];
    wrap.querySelector(".file-pick-name").textContent = file ? file.name : wrap.dataset.empty || "No file chosen"; input.title = file ? file.name : wrap.dataset.empty || "No file chosen"; // else the browser's own, in its language
    wrap.classList.toggle("is-set", !!file);
  }
  function filePick(input) {
    if (input.hidden || input.closest(FILE_SKIP)) return;
    const wrap = document.createElement("span");
    wrap.className = "file-pick";
    const image = /image/.test(input.accept || "");
    wrap.dataset.empty = input.dataset.empty || "No file chosen";
    const button = document.createElement("span");
    button.className = "file-pick-button";
    button.setAttribute("aria-hidden", "true");
    button.textContent = input.dataset.button || (image ? "Choose a picture" : "Choose a file");
    const name = document.createElement("span");
    name.className = "file-pick-name";
    name.setAttribute("aria-hidden", "true");
    input.classList.remove("pqt-input");
    input.before(wrap);
    wrap.append(input, button, name);
    syncFile(input);
  }
  const filePicks = (root) => {
    if (root.nodeType !== 1) return;
    if (root.matches('input[type="file"]')) filePick(root);
    else root.querySelectorAll?.('input[type="file"]').forEach(filePick);
  };
  const VALIDITY = (el) => {
    const v = el.validity;
    if (v.valueMissing) return el.type === "file" ? "Choose a file." : el.type === "checkbox" ? "Tick this box to go on." : el.tagName === "SELECT" ? "Choose an option." : "Fill in this field.";
    if (v.tooShort) return `Use at least ${el.minLength} characters (now ${el.value.length}).`;
    if (v.tooLong) return `Use at most ${el.maxLength} characters.`;
    if (v.typeMismatch) return el.type === "email" ? "Enter an email address." : el.type === "url" ? "Enter a full web address." : "Check this value.";
    if (v.patternMismatch) return el.title || "Use the format shown.";
    if (v.rangeUnderflow) return `Enter ${el.min} or more.`;
    if (v.rangeOverflow) return `Enter ${el.max} or less.`;
    if (v.badInput) return "Enter a number.";
    if (v.stepMismatch) return "Enter a value in the allowed steps.";
    return "Check this field.";
  };
  function initForms() {
    filePicks(document.body);
    new MutationObserver((list) => list.forEach((m) => m.addedNodes.forEach(filePicks))).observe(document.body, { subtree: true, childList: true });
    document.addEventListener("change", (e) => e.target.matches?.('.file-pick input[type="file"]') && syncFile(e.target), true);
    document.addEventListener("reset", (e) => setTimeout(() => e.target.querySelectorAll?.('.file-pick input[type="file"]').forEach(syncFile)), true);
    // The browser's own messages follow the visitor's language: replace them with English ones.
    document.addEventListener(
      "invalid",
      (e) => {
        const el = e.target;
        if (!el.validity || (el.validity.customError && !el.dataset.siteValidity)) return;
        el.setCustomValidity(VALIDITY(el));
        el.dataset.siteValidity = "1";
      },
      true,
    );
    const clearOwn = (el) => {
      if (el?.dataset?.siteValidity) {
        el.setCustomValidity("");
        delete el.dataset.siteValidity;
      }
    };
    for (const type of ["input", "change"]) document.addEventListener(type, (e) => clearOwn(e.target), true);
    // Before a form is checked again, drop the messages set last time, so the browser checks the current values.
    document.addEventListener(
      "click",
      (e) => {
        const button = e.target.closest?.('button, input[type="submit"]');
        if (button?.form && (button.type === "submit" || button.type === "image")) Array.from(button.form.elements).forEach(clearOwn);
      },
      true,
    );
  }

  window.Site = { clamp, observeRect, esc, validAddress, rpc, rpcFetch, explorerUrl, formatEth, wallet, openWalletDialog, bindScramble, morph, tablist, THEME_EVENT, href, go, search, fragment, shareUrl, pagePath, withNetwork, bundle: BUNDLE, route: ROUTE, hdRatio, frameGuard, HD_FPS, HD_MAX_RATIO, EVM, NETWORK, NETWORKS, setNetwork, scanAddress, addressHint, reducedMotion, motionToggle, syncFile, when };

  function boot() {
    if (OFFLINE) {
      relink(document);
      new MutationObserver((list) => list.forEach((m) => (m.type === "attributes" ? relink(m.target) : m.addedNodes.forEach(relink)))).observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ["href"],
      });
    }
    initHeader();
    syncThemeColor();
    initMotion();
    initNetwork();
    initForms();
    initWallet();
    bindScramble();
    initShortPlaceholders();
    initTocSpy();
  }

  // Legal pages: mark the table-of-contents link of the section being read.
  function initTocSpy() {
    const links = [...document.querySelectorAll(".legal-toc a[href^='#']")];
    if (!links.length || !("IntersectionObserver" in window)) return;
    const map = new Map();
    links.forEach((a) => {
      const id = decodeURIComponent(a.getAttribute("href").slice(1));
      const el = id && document.getElementById(id);
      if (el) map.set(el.closest("section") || el, a);
    });
    if (!map.size) return;
    const visible = new Set();
    const update = () => {
      let best = null;
      for (const el of map.keys()) if (visible.has(el) && (!best || el.getBoundingClientRect().top < best.getBoundingClientRect().top)) best = el;
      if (!best) return;
      links.forEach((a) => a.removeAttribute("aria-current"));
      map.get(best).setAttribute("aria-current", "true");
    };
    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((e) => (e.isIntersecting ? visible.add(e.target) : visible.delete(e.target)));
        update();
      },
      { rootMargin: "-20% 0px -55% 0px" }
    );
    map.forEach((_, el) => io.observe(el));
  }

  // Inputs with data-placeholder-short swap to the short text on narrow screens, so the hint is not cut off.
  function initShortPlaceholders() {
    const inputs = [...document.querySelectorAll("[data-placeholder-short]")];
    if (!inputs.length || !window.matchMedia) return;
    inputs.forEach((el) => (el.dataset.placeholderLong = el.placeholder));
    const mq = matchMedia("(max-width: 520px)");
    const apply = () => inputs.forEach((el) => (el.placeholder = mq.matches ? el.dataset.placeholderShort : el.dataset.placeholderLong));
    apply();
    if (mq.addEventListener) mq.addEventListener("change", apply);
    else if (mq.addListener) mq.addListener(apply);
  }
  // Copy buttons that carry their text (the contract address in the footers): one handler for all of them.
  const copyLabels = new WeakMap();
  document.addEventListener("click", async (event) => {
    const button = event.target instanceof Element ? event.target.closest("button[data-copy-text]") : null;
    if (!button) return;
    if (!copyLabels.has(button)) copyLabels.set(button, button.textContent);
    try {
      await navigator.clipboard.writeText(button.dataset.copyText);
      button.textContent = "Copied";
    } catch {
      button.textContent = "Copy failed";
    }
    clearTimeout(Number(button.dataset.copyTimer) || 0);
    button.dataset.copyTimer = String(setTimeout(() => (button.textContent = copyLabels.get(button)), 1800));
  });
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
