// Privy sign-in for the static site, with an external wallet (site.config.json → privy.loginMethods
// limits the methods; the site uses ["wallet"]). public/js/site.js loads this bundle (dist/js/privy/privy.js) only when it is needed and calls
// mount(). The bundle reports one state at a time; site.js then uses the Privy wallet's EIP-1193 provider
// exactly like a browser wallet's.
//
// States: loading · signed-out · waiting-wallet · connected {address, provider, name, embedded}
//         · login-error {reason} (Privy's modal stays open and offers a retry)
//         · closed (the modal was closed without signing in) · error {message}
import { Component, useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { PrivyProvider, usePrivy, useWallets, useLogin, useModalStatus } from "@privy-io/react-auth";
import { defineChain } from "viem";

function pickWallet(wallets, user) {
  const linked = user?.wallet?.address?.toLowerCase();
  return (
    wallets.find((w) => w.address.toLowerCase() === linked) ||
    wallets.find((w) => w.walletClientType === "privy") ||
    wallets[0] ||
    null
  );
}

function Bridge({ ctl }) {
  const { ready, authenticated, logout, user } = usePrivy();
  const { wallets, ready: walletsReady } = useWallets();
  const { login } = useLogin({
    onError: (reason) => ctl.emit({ status: "login-error", reason: String(reason) }),
  });
  const { isOpen } = useModalStatus();
  const wasOpen = useRef(false);
  ctl.login = login;
  ctl.logout = logout;

  useEffect(() => {
    if (isOpen) wasOpen.current = true;
    else if (wasOpen.current) {
      wasOpen.current = false;
      if (!authenticated) ctl.emit({ status: "closed" });
    }
  }, [isOpen, authenticated]);

  useEffect(() => {
    if (!ready) return;
    if (!authenticated) return ctl.emit({ status: "signed-out" });
    if (!walletsReady) return;
    const w = pickWallet(wallets, user);
    ctl.wallet = w;
    if (!w) return ctl.emit({ status: "waiting-wallet" });
    let live = true;
    w.getEthereumProvider()
      .then((provider) => {
        if (!live) return;
        const embedded = w.walletClientType === "privy";
        ctl.emit({ status: "connected", address: w.address, provider, embedded, name: embedded ? "Privy wallet" : w.meta?.name || "Wallet" });
      })
      .catch((e) => live && ctl.emit({ status: "error", message: e?.message || "Privy could not open the wallet." }));
    return () => {
      live = false;
    };
  }, [ready, authenticated, walletsReady, wallets, user]);
  return null;
}

// Privy renders inside React; if it throws while rendering, report it instead of failing silently.
class Guard extends Component {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error) {
    this.props.ctl.emit({ status: "error", message: error?.message || "Privy stopped working." });
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

export function mount(opts) {
  const ctl = {
    state: { status: "loading" },
    listeners: new Set(),
    login: null,
    logout: null,
    wallet: null,
    /* Asks the wallet to move to `chainId` through Privy, which knows how each kind of wallet does it
       (a wallet app linked by WalletConnect included), and returns a new provider: Privy's providers keep
       the chain they were made on, so the old one would still report the old chain. */
    async switchChain(chainId) {
      const w = ctl.wallet;
      if (!w) throw new Error("Connect a wallet first.");
      await w.switchChain(chainId);
      return await w.getEthereumProvider();
    },
    // A provider made now, for when the wallet changed networks by itself.
    async freshProvider() {
      return ctl.wallet ? await ctl.wallet.getEthereumProvider() : null;
    },
    emit(state) {
      ctl.state = state;
      ctl.listeners.forEach((fn) => fn(state));
    },
    on(fn) {
      ctl.listeners.add(fn);
      return () => ctl.listeners.delete(fn);
    },
  };
  const c = opts.chain;
  const chain = defineChain({
    id: c.id,
    name: c.name,
    nativeCurrency: { name: "Ether", symbol: c.currency, decimals: 18 },
    rpcUrls: { default: { http: [c.rpc] } },
    blockExplorers: { default: { name: `${c.name} explorer`, url: c.explorer } },
  });
  const config = {
    appearance: {
      theme: opts.theme,
      accentColor: opts.accent,
      logo: opts.logo,
      landingHeader: opts.header,
      walletChainType: "ethereum-only",
    },
    // People sign in with their own wallet, so Privy creates no wallet for anyone.
    embeddedWallets: { ethereum: { createOnLogin: "off" } },
    defaultChain: chain,
    supportedChains: [chain],
    legal: { termsAndConditionsUrl: opts.terms || null, privacyPolicyUrl: opts.privacy || null },
  };
  if (Array.isArray(opts.loginMethods) && opts.loginMethods.length) config.loginMethods = opts.loginMethods;

  const host = document.createElement("div");
  host.id = "privy-root";
  document.body.appendChild(host);
  createRoot(host).render(
    <Guard ctl={ctl}>
      <PrivyProvider appId={opts.appId} clientId={opts.clientId || undefined} config={config}>
        <Bridge ctl={ctl} />
      </PrivyProvider>
    </Guard>
  );
  return ctl;
}
