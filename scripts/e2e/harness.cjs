// Playwright helpers for end-to-end tests against scripts/dev-chain.mjs.
//   const { chainPage } = require("./harness.cjs");
//   const page = await chainPage(browser, { account: 0 });   // wallet "Test Wallet" with account #0
// - Requests to the public Robinhood Chain RPC are answered by the local node.
// - A test wallet is announced through EIP-6963 (and as window.ethereum). It signs with the local
//   node's unlocked accounts, so eth_sendTransaction and personal_sign just work.
const LOCAL = process.env.LOCAL_RPC || "http://127.0.0.1:8545";
const PUBLIC_RPC = /^https:\/\/rpc\.mainnet\.chain\.robinhood\.com\/?/;

async function routeChain(context) {
  await context.route(PUBLIC_RPC, async (route) => {
    const res = await fetch(LOCAL, { method: "POST", headers: { "content-type": "application/json" }, body: route.request().postData() });
    await route.fulfill({ status: res.status, headers: { "content-type": "application/json", "access-control-allow-origin": "*" }, body: await res.text() });
  });
}

async function accounts() {
  const res = await fetch(LOCAL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_accounts", params: [] }) });
  return (await res.json()).result;
}

function walletScript(account) {
  return `(() => {
    const RPC = "https://rpc.mainnet.chain.robinhood.com";
    let chainId = "0x1237";
    const listeners = {};
    const call = async (method, params) => {
      const r = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: Date.now(), method, params }) });
      const j = await r.json();
      if (j.error) { const e = new Error(j.error.message); e.code = j.error.code; throw e; }
      return j.result;
    };
    const provider = {
      isTestWallet: true,
      async request({ method, params = [] }) {
        window.__walletLog = (window.__walletLog || []).concat(method);
        if (window.__walletReject && window.__walletReject.includes(method)) { const e = new Error("User rejected the request."); e.code = 4001; throw e; }
        switch (method) {
          case "eth_requestAccounts": case "eth_accounts": return ["${account}"];
          case "eth_chainId": return chainId;
          case "wallet_switchEthereumChain": chainId = params[0].chainId; (listeners.chainChanged || []).forEach((f) => f(chainId)); return null;
          case "wallet_addEthereumChain": return null;
          case "wallet_revokePermissions": return null;
          // Sent as eth_sign, which applies the same EIP-191 prefix on the local node (anvil).
          case "personal_sign": {
            const msg = String(params[0]);
            const hex = /^0x[0-9a-f]*$/i.test(msg) ? msg : "0x" + [...new TextEncoder().encode(msg)].map((b) => b.toString(16).padStart(2, "0")).join("");
            return call("eth_sign", [params[1] || "${account}", hex]);
          }
          case "eth_sendTransaction": return call(method, [{ ...params[0], gas: params[0].gas || "0x1c9c380" }]);
          default: return call(method, params);
        }
      },
      on(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
      removeListener(ev, fn) { listeners[ev] = (listeners[ev] || []).filter((f) => f !== fn); },
      __setChain(id) { chainId = id; (listeners.chainChanged || []).forEach((f) => f(id)); },
    };
    window.ethereum = provider;
    const info = { uuid: "00000000-0000-4000-8000-00000000test", name: "Test Wallet", icon: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 8 8'%3E%3Crect width='8' height='8'/%3E%3C/svg%3E", rdns: "test.wallet" };
    const announce = () => window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail: Object.freeze({ info, provider }) }));
    window.addEventListener("eip6963:requestProvider", announce);
    announce();
  })();`;
}

async function chainPage(browser, { account = 0, viewport = { width: 1440, height: 1000 }, theme } = {}) {
  const list = await accounts();
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  await routeChain(context);
  await context.addInitScript(walletScript(list[account]));
  if (theme) await context.addInitScript(`try{localStorage.setItem("site-theme","${theme}")}catch{}`);
  const page = await context.newPage();
  page.errors = [];
  page.on("pageerror", (e) => page.errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && page.errors.push(m.text()));
  page.account = list[account];
  page.accounts = list;
  return page;
}

// Connects the test wallet through the site's own dialog.
async function connect(page) {
  await page.click(".site-header .wallet-trigger");
  await page.click("#wallet-selection [data-connect]");
  await page.waitForFunction(() => window.Site?.wallet?.address);
}

module.exports = { chainPage, connect, routeChain, accounts, LOCAL };
