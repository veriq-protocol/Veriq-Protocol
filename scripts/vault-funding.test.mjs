// Run with node --test scripts/vault-funding.test.mjs. No wallet or network needed.
import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { decodeFunctionData, erc20Abi, parseAbi } from "viem";
import { confirmDeposit, vaultOrder } from "../src/privy/vault-order.js";

// Load the same calldata helpers as the browser, including its pinned vault.
const { outputFiles } = await build({ entryPoints: ["src/lib/core.js"], bundle: true, format: "esm", platform: "neutral", write: false });
const V = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));
const from = "0x" + "12".repeat(20);
const id = "0x" + "34".repeat(32);
const token = "0x5fc5360d0400a0fd4f2af552add042d716f1d168";
const amount = 10_000_001n;
const order = { V, from, token, id, amount, current: () => true, needsApproval: true, sourceChains: [1, 56, 137, 143, 4114, 8453, 42161, 99901] };
const ctx = { chainId: 4663, destinationToken: token, executorAddress: from, beneficiary: from };
const hash = "0x" + "ab".repeat(32);
const vault = V.vault.address;

test("fixed USDG output approves only the selected amount and deposits to the selected identity", () => {
  const plan = vaultOrder(order);
  assert.equal(plan.paymentAmount, "10.000001");
  assert.equal(plan.amountDirection, "output");
  assert.equal(plan.actionExecution.wallet, "external");
  const [approval, deposit] = plan.buildActionCalls(amount, ctx);
  assert.deepEqual([approval.to, deposit.to, approval.value, deposit.value], [token, vault, 0n, 0n]);
  const approve = decodeFunctionData({ abi: erc20Abi, data: approval.data });
  assert.equal(approve.functionName, "approve");
  assert.deepEqual([approve.args[0].toLowerCase(), approve.args[1]], [vault, amount]);
  const abi = parseAbi(["function depositToken(bytes32 identity, address token, uint256 amount)"]);
  const decoded = decodeFunctionData({ abi, data: deposit.data });
  assert.deepEqual([decoded.args[0], decoded.args[1].toLowerCase(), decoded.args[2]], [id, token, amount]);
  const sufficient = vaultOrder({ ...order, needsApproval: false });
  assert.deepEqual(sufficient.buildActionCalls(amount, ctx), [deposit]);
  const key = plan.actionExecution.recoveryKey;
  assert.equal(key, sufficient.actionExecution.recoveryKey);
  for (const change of [{ id: hash }, { amount: amount + 1n }]) {
    assert.notEqual(key, vaultOrder({ ...order, ...change }).actionExecution.recoveryKey);
  }
});

test("changed wallet, chain, destination, amount or vault cannot authorize a different deposit", () => {
  const plan = vaultOrder(order);
  for (const change of [{ chainId: 46630 }, { executorAddress: token }, { beneficiary: vault }, { destinationToken: from }]) {
    assert.throws(() => plan.buildActionCalls(amount, { ...ctx, ...change }));
  }
  assert.throws(() => plan.buildActionCalls(amount - 1n, ctx));
  const changed = vaultOrder({ ...order, current: () => false });
  assert.throws(() => changed.buildActionCalls(amount, ctx));
  assert.throws(() => changed.beforeSubmit({ feeQuote: null }));
});

test("review requires a funded source with fees, current inventory and the exact output", () => {
  const { beforeSubmit } = vaultOrder(order);
  const asset = { chainId: 8453, owner: from, balance: amount + 100n };
  const feeQuote = { preview: {}, sourceSpendCap: amount + 100n, destinationAmount: amount };
  const review = (source, quote) => beforeSubmit({ selectedAsset: { asset: { ...asset, ...source } }, feeQuote: { ...feeQuote, ...quote } });
  for (const chainId of order.sourceChains) review({ chainId });
  // BNB Chain USDC uses 18 decimals, while the fixed output remains six-decimal USDG.
  const cap = 10_150_000_000_000_000_000n;
  review({ chainId: 56, balance: cap }, { sourceSpendCap: cap });
  assert.throws(() => review({ chainId: 56, balance: cap - 1n }, { sourceSpendCap: cap }));
  for (const change of [{ balance: amount }, { balanceStatus: "stale" }, { balanceError: "offline" }, { chainId: 4663 }, { owner: token }]) {
    assert.throws(() => review(change));
  }
  for (const change of [{ sourceSpendCap: 0n }, { preview: null }, { destinationAmount: 1n }, { externalGasUnavailable: true }]) {
    assert.throws(() => review({}, change));
  }
});

test("only a matching successful vault receipt triggers an awaited balance read", async () => {
  const topics = [V.topic(V.EVENTS.Deposited), id, V.topicAddress(token), V.topicAddress(from)];
  const log = { address: vault, topics, data: V.topicUint(amount) };
  const receipt = { status: "0x1", from, to: vault, transactionHash: hash, logs: [log] };
  const reads = [];
  function confirm(change, failRead = false) {
    const api = {
      ...V,
      waitForReceipt: async (tx) => { assert.equal(tx, hash); return { ...receipt, ...change }; },
      vault: { ...V.vault, balanceOf: async (...args) => {
        reads.push(args);
        if (failRead) throw new Error("RPC unavailable");
        return 2n * amount;
      } },
    };
    return confirmDeposit({ ...order, V: api }, hash);
  }
  for (const change of [{ status: "0x0" }, { transactionHash: id }, { from: token }, { to: token }, { logs: [] }]) {
    await assert.rejects(confirm(change));
  }
  for (const change of [{ removed: true }, { address: token }, { data: V.topicUint(amount - 1n) },
    ...topics.map((_, index) => ({ topics: topics.map((topic, i) => i === index ? hash : topic) }))]) {
    await assert.rejects(confirm({ logs: [{ ...log, ...change }] }));
  }
  assert.deepEqual(reads, []);
  await assert.rejects(confirm({}, true), /RPC unavailable/);
  assert.deepEqual(await confirm({}), { hash, balance: 2n * amount });
  assert.deepEqual(reads, [[id, token], [id, token]]);
});
