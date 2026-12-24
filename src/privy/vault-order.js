// Veriq owns the vault destination and credit check. Spice Flow owns the funding
// quote, source payment, delivery and recovery of the connected wallet's calls.
import { concatHex, formatUnits, keccak256 } from "viem";

export function vaultOrder({ V, from, token, id, amount, current, needsApproval, sourceChains }) {
  const vault = V.vault.address;
  const data = V.vault.depositTokenData(id, token, amount);
  const same = (a, b) => a?.toLowerCase() === b.toLowerCase();
  const check = () => {
    if (!current()) throw new Error("The wallet or vault changed. Review your deposit again.");
  };
  return {
    destinationToken: { chainId: 4663, address: token, symbol: "USDG", decimals: 6 },
    amountDirection: "output",
    amountInputMode: "fixed",
    paymentAmount: formatUnits(amount, 6),
    sourceChains,
    actionExecution: {
      wallet: "external",
      // Reopening the same deposit must find it even if approval has since landed.
      recoveryKey: "veriq-" + keccak256(concatHex([vault, data])),
    },
    buildActionCalls(delivered, ctx) {
      check();
      if (delivered !== amount || ctx.chainId !== 4663 || !same(ctx.destinationToken, token) ||
          !same(ctx.executorAddress, from) || !same(ctx.beneficiary, from)) {
        throw new Error("The USDG amount or connected wallet changed.");
      }
      const calls = [];
      if (needsApproval) calls.push({ to: token, data: V.erc20.approveData(vault, amount), value: 0n });
      calls.push({ to: vault, data, value: 0n });
      return calls;
    },
    beforeSubmit({ selectedAsset, feeQuote }) {
      check();
      // The SDK resumes already-funded external calls without a new source quote.
      if (feeQuote === null) return;
      const source = selectedAsset?.asset;
      if (!source || !sourceChains.includes(source.chainId) || !same(source.owner, from) ||
          source.balanceError || source.balanceStatus === "stale" || !feeQuote?.preview ||
          !feeQuote.sourceSpendCap || feeQuote.sourceSpendCap > source.balance ||
          feeQuote.destinationAmount !== amount || feeQuote.externalGasUnavailable) {
        throw new Error("Review the source balance, USDG amount and fees again.");
      }
    },
  };
}

export async function confirmDeposit({ V, from, token, id, amount }, hash) {
  const receipt = await V.waitForReceipt(hash);
  const lower = (v) => v?.toLowerCase();
  const vault = lower(V.vault.address);
  const topics = [V.topic(V.EVENTS.Deposited), id, V.topicAddress(token), V.topicAddress(from)];
  if (receipt.status !== "0x1" || lower(receipt.transactionHash) !== lower(hash) ||
      lower(receipt.to) !== vault || lower(receipt.from) !== lower(from) ||
      !receipt.logs?.some((log) => !log.removed && lower(log.address) === vault &&
        topics.every((topic, i) => lower(log.topics[i]) === lower(topic)) && BigInt(log.data) === amount)) {
    throw new Error("Vault credit could not be confirmed. Check the transaction before depositing again.");
  }
  const balance = await V.vault.balanceOf(id, token);
  return { hash, balance };
}
