// Lazy entry point for the online vault. Only use the provider already selected
// by Veriq, including when several injected wallets are available.
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { getChainConfig, SpiceGuestSupply } from "@spicenet-io/spiceflow-ui";
import { WagmiProvider, createConfig, http, injected } from "wagmi";
import { getConnection, reconnect } from "wagmi/actions";
import { confirmDeposit, vaultOrder } from "./vault-order.js";

const configs = new WeakMap();

async function connectedWallet(provider, from, rpc) {
  if (!configs.has(provider)) {
    const chains = Object.entries(rpc).map(([id, url]) => ({
      ...getChainConfig(Number(id)).viemChain,
      rpcUrls: { default: { http: [url] } },
    }));
    configs.set(provider, createConfig({
      chains,
      multiInjectedProviderDiscovery: false,
      storage: null,
      connectors: [injected({ shimDisconnect: false, target: { id: "veriq", name: "Connected wallet", provider: () => provider } })],
      transports: Object.fromEntries(chains.map(({ id }) => [id, http(rpc[id])])),
    }));
  }
  const config = configs.get(provider);
  if (!getConnection(config).isConnected) await reconnect(config);
  if (getConnection(config).address?.toLowerCase() !== from.toLowerCase()) throw new Error("Reconnect your original wallet.");
  return config;
}

export async function fundDeposit(order) {
  const { V, wallet, from, token, amount, id, config, onSubmit } = order;
  const provider = wallet.provider;
  const wagmi = await connectedWallet(provider, from, config.rpcOverrides);
  const allowance = await V.erc20.allowance(token, from, V.vault.address);
  const current = () => order.current() && wallet.provider === provider && getConnection(wagmi).address?.toLowerCase() === from.toLowerCase();
  if (!current()) throw new Error("Check your wallet and vault before continuing.");
  const supportedChainIds = wagmi.chains.map((c) => c.id);
  const sourceChains = supportedChainIds.filter((chainId) => chainId !== 4663);
  const props = vaultOrder({ ...order, current, needsApproval: allowance < amount, sourceChains });
  const flow = { ...config, network: "mainnet", supportedChainIds };
  const container = document.createElement("div");
  document.body.append(container);
  const client = new QueryClient();
  let root, off;
  try {
    return await new Promise((resolve, reject) => {
      let state, checkingReceipt = false;
      function close(reason) {
        if (checkingReceipt || state?.finalizing || state?.finalizationError) {
          reject(new Error("Check the deposit transaction and your vault balance. Do not send another payment."));
        } else if (state?.pending || state?.isExecuting || state?.sourceTransfer) {
          reject(new Error("Deposit not confirmed. Check the original wallet’s activity before sending anything else."));
        } else reject(reason || new DOMException("Closed", "AbortError"));
      }
      off = wallet.on(() => {
        if (!current()) close(new Error("The wallet changed. Check your original wallet’s activity."));
      });
      root = createRoot(container, {
        onUncaughtError: () => close(new Error("Unable to display funding. Check your wallet’s activity.")),
      });
      root.render(
        <WagmiProvider config={wagmi} reconnectOnMount={false}>
          <QueryClientProvider client={client}>
            <SpiceGuestSupply
              {...props}
              isOpen
              flow={flow}
              dark={document.documentElement.dataset.theme === "dark"}
              actionLabel={`Deposit to ${id.slice(0, 8)}…${id.slice(-4)}`}
              onStateChange={(next) => { state = next; }}
              onSubmit={onSubmit}
              onClose={() => close()}
              onSuccess={async (hash) => {
                checkingReceipt = true;
                order.onReceipt(hash);
                // Let the SDK retry a failed read without resubmitting the deposit.
                resolve(await confirmDeposit(order, hash));
              }}
            />
          </QueryClientProvider>
        </WagmiProvider>,
      );
    });
  } finally {
    off?.();
    root?.unmount();
    client.clear();
    container.remove();
  }
}
