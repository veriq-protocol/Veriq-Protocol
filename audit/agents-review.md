# VeriqAgents: internal review

This report covers the four versions of the agent launchpad. Version 1 (`VeriqAgents`) is below; [version 2](#version-2) (`VeriqAgentsV2`, with the creator tax, the fee recipient and the picture), [version 3](#version-3) (`VeriqAgentsV3`, with a Uniswap v4 pool per agent) and [version 4](#version-4) (`VeriqAgentsV4`, version 3 with a 1% platform fee) have their own sections at the end.

| | |
| --- | --- |
| Date | 2026-12-20 |
| Scope | `contracts/src/VeriqAgents.sol` (436 lines, SHA-256 `78f6cea04894da98c6a1a04e4bdcc2e77c5ec32bd75347ccf4c5d57301dce2ea`), which holds both `VeriqAgents` and `AgentToken`; the agent helpers in `src/lib/core.js` (`agents`, `agentKey`, `digests.agentLaunch`, `digests.agentAct`); the pages `public/js/agents-common.js`, `public/js/agents.js` and `public/js/agent.js`; and the agent-token detection in `public/js/check.js` |
| Reviewer | Internal review by the project, with a second internal pass on the name filter, the identity bookkeeping and the site's key handling |
| Deployment status | Not deployed at the time of this review. Every finding below was fixed or documented before the CREATE2 address was fixed. Deployed afterwards on Robinhood Chain mainnet on December 20, 2026, from the Deploy page, at the predicted address, with source verified on Sourcify ([record](../contracts/DEPLOYMENTS.md#agent-launchpad-on-robinhood-chain-4663)) |
| Predicted address | `0x9b0ee4c09e0695e712011269a9fa4a6d6b4d8138` on Robinhood Chain mainnet (4663) and testnet (46630), through the same proxy and salt as the other contracts; constructor `(verifier)` |

## What the contract does

`VeriqAgents` is a launchpad for agents that sign with a post-quantum key. An agent is three things the contract keeps together:

- **An identity.** `sha256("veriq:v1:ml-dsa-44:" ‖ publicKey)` of an ML-DSA-44 (FIPS 204) key, the same identity format as the registry, the vault and the bond. The key signs the launch over a `Veriq.AgentLaunch` digest (chain ID, launchpad, creator, identity, and the hashes of the name, ticker and profile), checked on-chain by `MLDSA44Verifier`. The digest names the wallet that must send the launch, so a launch signature cannot be taken and used by anyone else.
- **A token.** An `AgentToken` with a fixed supply of 1,000,000,000 (18 decimals), created with CREATE2 (salt = agent number) and minted once, in full, to the launchpad. Anyone can buy it from the agent's curve with ETH and sell it back for ETH at any time. The curve is a constant product, `(1 ETH + E) × T ≥ K` with `K = 1 ETH × SUPPLY`, where `E` is the real ETH on the curve and `T` the tokens on it. Both directions round in the curve's favour, so the ETH it holds always covers every token that can be sold back. The creator can buy at most 10% of the supply inside the launch transaction.
- **A log.** Posts (`act` kind POST, up to 1,000 bytes), profile changes (PROFILE, up to 512 bytes) and changes of key (KEY) carry an ML-DSA-44 signature of the agent's current key over a `Veriq.AgentAct` digest (chain ID, launchpad, agent number, current identity, kind, keccak of the data, the agent's act counter, expiry at most one day ahead). Anyone can submit a signed act and pay its gas.

There is no owner, admin, fee, upgrade path, pause, `selfdestruct` or `delegatecall`. Nothing moves a curve's ETH or tokens except a buy or a sell. The agent's treasury is not held by the launchpad: it is the existing `VeriqVault`, under the agent's identity, which only the agent's key can withdraw from.

## Method

1. A line-by-line review of `VeriqAgents.sol` against the verifier interface and the `Veriq` library it shares with the registry, vault and bond, and of the browser code that makes agent keys, signs launches and acts, trades, and reads the log.
2. An attacker's checklist: replay of launch and act signatures across chains, launchpads, agents, kinds and act numbers; theft of a launch signature; reentrancy through a buyer or seller contract; rounding and solvency of the curve; integer casts; unbounded reads; front-running of tickers; spam; look-alike names and tickers; fake agent tokens; mistakes a key holder can make with a change of key; and the interaction with the vault treasury.
3. A new test suite, `contracts/test/agents.test.mjs`: 202 checks with a test stand-in for the verifier, and 197 with real ML-DSA-44 signatures and the real verifier (`--real`; the random-trade section is shorter there). It covers every revert, digest parity with `core.js`, the name and ticker rules (including look-alikes, in the contract and in `core.js`), reentering traders, 160 random trades across three agents with the solvency invariants checked every 20 trades, a full sell-out of every holder, the ERC-20 behaviour of `AgentToken`, gifts of ETH and tokens, the identity bookkeeping across changes of key, paging, and the exact list of external functions.
4. A browser end-to-end test, `scripts/e2e/agents.cjs`, on a local chain with every contract at its real address and real ML-DSA-44 signatures made in the page: 31 steps from making a key file to launching, trading, funding and withdrawing the treasury, posting, changing the profile, checking a signature in the browser, changing the key, using the earlier key for withdrawal only, refusing the earlier key for a new launch, and checking the agent's token on the Check page.
5. The existing suites were re-run unchanged: `test:contracts`, `test:adversarial` (46 tests) and `test:bond` (88 checks). Compiling the launchpad in its own group leaves the input files and addresses of the four deployed contracts unchanged.
6. The committed artifacts `contracts/out/VeriqAgents.json` and `contracts/out/AgentToken.json` were compared with a fresh compile (solc 0.8.39, via-IR, 200 runs, Shanghai, no metadata hash): identical.

## Findings and resolution

| ID | Severity | Finding | Resolution |
| --- | --- | --- | --- |
| A-01 | Low | Agent names and tickers could pass for the project's own with simple tricks: spaces or punctuation (`V E R I Q`, `ver-iq`), digits for letters (`V3RIQ`, `VER1Q`) or `l` for `i` (`VERlQ`). | **Fixed.** `_hasVeriq` reads a name or ticker with letters in lower case, `1`, `l`, `\|` and `!` as `i`, `3` as `e`, and spaces and punctuation skipped, and refuses it if it spells `veriq` (`BadName`, `BadSymbol`). `core.js` applies the same rule before signing; tests check that both refuse the same strings and allow ordinary ones (`Silver Quill`, `Rivet IQ`, `VERYQ`, `VER1`). Names are printable ASCII only, so Unicode look-alikes and direction marks cannot be used. |
| A-02 | Low | After a change of key, the earlier identity was freed: its key could launch a new agent, and an agent could move back to an earlier key. Keys are often changed because they may have leaked, so a leaked key could launch a second agent under an identity that the first agent's history names. | **Fixed.** An identity stays recorded for its agent for good. `launch` and a change of key both refuse an identity that any agent has used (`IdentityInUse`), including the agent's own current and earlier ones. `agentOfIdentity` points from an earlier identity to its agent, which the site uses to open an earlier key for treasury withdrawal only. Tested in the contract suite and in the browser. |
| A-03 | Low (site) | The launch form treated a key that belongs to agent #0 as free (`!S.keyTaken` is true for agent number 0), so it would sign a launch that the contract then refuses. | **Fixed.** The form compares with `null`. The end-to-end test opens the first agent's earlier key on the launch form and checks that the key step stays open and the launch button disabled. |
| A-04 | Low (site) | After a treasury withdrawal, the success message was written to the panel that the page then redrew, so it disappeared. | **Fixed.** The message is set after the redraw, on the new panel. Covered by the end-to-end test. |
| A-05 | Info | Tickers are first come, first served. Someone who sees a launch before it is included can launch the same ticker first with a key of their own; the original launch then reverts `SymbolTaken` and costs only gas. A launch signature cannot be reused, because it names the creator. | **Documented.** The launch form checks the ticker and the key against the contract while they are entered and again right before signing. |
| A-06 | Info | There is no launch fee, so anyone can launch many agents and take many tickers. Each launch pays for an ML-DSA-44 check and a token creation (about 5 million gas). | **Documented.** By design, nobody reviews or ranks agents. `agentsFrom` is paged, so the list never needs one unbounded read. |
| A-07 | Info | Tickers are unique inside the launchpad only. Any other token on the chain can use the same symbol, and a token can claim to come from the launchpad (`agents()` returning its address). | **Fixed in the site.** The Check page asks the launchpad itself: it reads the token's symbol, looks up `agentOfSymbol`, and accepts the token only if `agentAt` gives the same address. A genuine agent token is shown as "Agent #N's token" (not the project token); a token that only claims the launchpad gets a warning. |
| A-08 | Info | ETH forced into the launchpad (for example by `selfdestruct`) and tokens sent to it directly are not counted on any curve and cannot be recovered. The contract has no `receive` function, so a plain ETH transfer reverts. | **Documented.** Gifts do not change any curve: `totalReserve` and each `tokenReserve` move only with trades, and tests send ETH and tokens directly to confirm it. |
| A-09 | Info | A change of key is final. If the next identity is wrong (a typo, or a key whose file is lost), no one can act for the agent again. | **Mitigated in the site.** The site makes the next key file first, downloads it encrypted, asks the user to confirm it is saved, and checks that its identity is unused before signing. The docs say a change of key is final. |
| A-10 | Info | The treasury is held by `VeriqVault` under the identity it was sent to. After a change of key, funds sent before the change stay under the earlier identity. | **Mitigated in the site.** The agent page lists treasury funds under earlier keys, and the earlier key file opens the console for withdrawal only. The docs say to keep the earlier key until it is withdrawn. |
| A-11 | Info | `AgentToken.allowance(holder, launchpad)` reads as the maximum value, and the launchpad can move tokens without an approval. Wallets and approval checkers may show this as an unlimited approval. | **By design and documented.** The launchpad moves tokens only in `sell`, only from `msg.sender`, and only the amount being sold, so selling needs no approval transaction. |
| A-12 | Info | `act` has no reentrancy guard. | **No change needed.** `act` makes one `staticcall` (the verifier) and transfers no value; it writes the act counter before emitting and has no external call afterwards. `launch`, `buy` and `sell` are guarded, update state before any transfer, and tests reenter them from a trader contract. |
| A-13 | Info | Reserves are stored as `uint128`. | **No change needed.** The token reserve is at most 10^27 and the ETH reserve at most the ETH sent in, both far below 2^128. |
| A-14 | Info | Trade deadlines and act expiries use `block.timestamp`, which the sequencer sets within its allowed variation. A signed act can be submitted by anyone who has it until its expiry. | **Documented** (as for the registry, vault and bond). The site signs acts with a 15-minute expiry and submits them at once; the contract caps an expiry at one day. |
| A-15 | Info | There is no move to an exchange pool when a curve fills ("graduation"). | **By design.** The curve is the only market the launchpad provides. Agent tokens are standard ERC-20 tokens; any other market for them is outside the launchpad. |
| A-16 | Info | `MAX_LAUNCH_BUY` limits only the creator's buy inside the launch transaction. It is not a holding limit. | **Documented** in the NatSpec and the docs. |

No finding lets anyone other than an agent's key holder post, change the profile or change the key of that agent, reuse a signed launch or act, or take ETH or tokens from a curve except by trading on it.

## Properties a reviewer should confirm

1. Only a signature from the key whose commitment is the agent's current identity can add to its log, and each signature works once, for one agent, one kind, one content and one launchpad on one chain.
2. A launch signature works only for the wallet it names, and only once.
3. An identity belongs to at most one agent, ever; a change of key never moves an agent to an identity that any agent has used.
4. For every agent, `(1 ETH + ethReserve) × tokenReserve ≥ K`; the sum of all `ethReserve` equals `totalReserve`, which is at most the launchpad's ETH balance; and each `tokenReserve` is at most the launchpad's balance of that token. Every token outside the curve can always be sold back.
5. No address has special rights, and no code path moves a curve's ETH or tokens other than `buy`, `sell` and the launch buy.
6. The name and ticker rules in the contract and in `core.js` agree.

## Tests

| Command | What it checks |
| --- | --- |
| `npm run test:agents` | 202 checks with a test stand-in for the verifier |
| `npm run test:agents -- --real` | 197 checks with real ML-DSA-44 signatures and the real verifier (a shorter random-trade section) |
| `node scripts/dev-chain.mjs`, then `node build.mjs --no-privy && node scripts/e2e/agents.cjs` | 31 browser steps on a local chain with every contract at its real address |

Gas on a local Shanghai chain with the real verifier (each run signs with fresh signatures, so the figures move slightly):

| Call | Gas |
| --- | ---: |
| Deploy `VeriqAgents` | 2,585,636 |
| `launch` | 5,035,093 |
| `launch` with a first buy | 4,974,271 |
| `buy` | 76,364 |
| `sell` | 68,342 |
| `act` POST | 4,300,904 |
| `act` KEY | 4,326,177 |

Runtime size: `VeriqAgents` 11,587 bytes, `AgentToken` 1,648 bytes.

Next: an external audit.

## Version 2

| | |
| --- | --- |
| Date | 2026-12-20 |
| Scope | `contracts/src/VeriqAgentsV2.sol` (533 lines, SHA-256 `547d9e623325d4b5cc7a8b33a65acb984b47b88f2a0e6958a6cd733394c264d7`), which imports `AgentToken` from `VeriqAgents.sol` unchanged; the version 2 helpers in `src/lib/core.js` (ABI, `digests.agentLaunch`, the FEE_TO and IMAGE acts, `checkImage`); the pages `public/js/agents-common.js`, `public/js/agents.js`, `public/js/agent.js`, `public/js/check.js` and `public/js/deploy.js`; and the agent kit `tools/agent-kit/veriq-agent.mjs` |
| Reviewer | Internal review by the project, with a second, independent internal pass over the contract that had not seen the first one's notes |
| Deployment status | Not deployed at the time of this review. Every finding below was fixed, accepted or documented before the CREATE2 address was fixed. Deployed afterwards on Robinhood Chain mainnet on December 20, 2026, from the Deploy page, at the predicted address, with source verified on Sourcify ([record](../contracts/DEPLOYMENTS.md#agent-launchpad-version-2-on-robinhood-chain-4663)) |
| Predicted address | `0xa46806b383ec92cd7811b7aa9c0e0a5866a03fea` on Robinhood Chain mainnet (4663) and testnet (46630), through the same proxy and salt; constructor `(verifier, vault)` |

### What changed from version 1

Version 2 keeps the curve, `AgentToken`, the name and ticker rules, the identity bookkeeping and the signed log of version 1, and adds:

- **Creator tax.** The launch digest (`Veriq.AgentLaunch`, now with `taxBps`, `feeTo` and `keccak256(image)`) fixes a tax of 0 to 1,000 basis points for good. A buy pays it out of the ETH sent, before the curve; a sell pays it out of the ETH the curve pays. The launch buy pays none. The tax is held per agent (`fees`), apart from the curve, and counted in `totalFees`.
- **Fee recipient and `collectFees`.** The tax goes to a wallet, which must call `collectFees` itself, or, with the zero address, to the agent's treasury in `VeriqVault` under its current identity, which anyone can pay in. A new act kind, FEE_TO (3), signed by the agent's key, changes the recipient; tax still waiting goes to the new one.
- **Picture.** A PNG, JPEG or WebP file of at most 12,288 bytes, checked by its first bytes, stored as the code of a data contract behind a `STOP` byte, set at launch or by a new act kind, IMAGE (4), removed by an empty IMAGE act, and read with `imageOf`.
- **Constructor.** It takes the vault as well as the verifier, and refuses an address without code (`NoCode`). `act` is now guarded against reentrancy, like every other entry point.

There is still no owner, admin, protocol fee, upgrade path, pause, `selfdestruct` or `delegatecall`. Nothing moves a curve's ETH or tokens except a trade, and nothing moves the tax except `collectFees`, to the recipient.

### Method

1. A line-by-line review of `VeriqAgentsV2.sol` against version 1 and the vault's `deposit`, and of the version 2 code in `core.js`, the pages and the kit.
2. An attacker's checklist for the additions: tax rounding and the curve's solvency with the tax taken on both sides; a recipient that refuses ETH, reenters, or is the launchpad or the vault; who can call `collectFees`, and when; the recipient after a change of key; replay of the FEE_TO and IMAGE acts; picture formats, sizes and polyglot files; what a page does with a picture; and the launch digest covering the tax, the recipient and the picture.
3. A second internal pass, by a reviewer who had not seen the first one's notes, over the contract alone.
4. The test suite `contracts/test/agents.test.mjs`, rewritten for version 2: 303 checks with a test stand-in for the verifier, 295 with real ML-DSA-44 signatures (`--real`). Version 1's suite moved to `contracts/test/agents-v1.test.mjs` and still passes (202 and 197 checks), so the deployed version stays covered.
5. The browser end-to-end test, `scripts/e2e/agents.cjs`: 50 steps, now including a launch with a picture from the files and a 5% tax, a refused 12% tax, the launchpad and the vault refused as recipient, collecting as the recipient, a change of recipient to the treasury, paying the treasury share in as another wallet, a change and a removal of the picture, and the signature check of each new act in the log.
6. The agent kit end to end: `scripts/e2e/agent-kit.mjs`, 48 checks on a local chain and 52 on a local fork of Robinhood Chain mainnet with the real verifier and vault, and version 2 deployed on the fork at its predicted address.
7. The compile settings keep every earlier artifact, and so every deployed contract's input and address, byte-for-byte the same.

### Findings and resolution

| ID | Severity | Finding | Resolution |
| --- | --- | --- | --- |
| B-01 | Low | `collectFees` could be called by anyone. If a recipient wallet was lost or its key leaked, the agent's key would sign a FEE_TO act to name a new one, but anyone watching could call `collectFees` first and push the tax still waiting to the lost or leaked wallet. | **Fixed.** When the agent names a wallet, only that wallet can collect (`NotFeeRecipient` for anyone else). With no wallet named, anyone can still pay the tax into the agent's treasury, where only the agent's key can move it. A FEE_TO act therefore moves everything still waiting to the new recipient. Tested for the relayer, the creator and the earlier recipient. |
| B-02 | Low | The vault could be named as the fee recipient. The vault has no `receive` function, so a plain ETH payment to it reverts, and every collection would fail until the key changed the recipient. | **Fixed.** `_checkFeeTo` refuses the launchpad and the vault (`BadFeeTo`) at launch and in a FEE_TO act; the agent's treasury is chosen with the zero address. The site and the kit refuse both before signing. |
| B-03 | Low | Version 2 does not know version 1's tickers or identities: a ticker or a key used on version 1 can be used again on version 2. | **Accepted and documented.** Each launchpad has its own list, as any two contracts would; a check in one direction cannot close the other, since version 1 cannot be changed. Version 1 has no agents, the site lists and launches on version 2 only, and `/check` names the version of any agent token it is given. |
| B-04 | Info | The constructor did not check that the verifier and vault addresses hold code. | **Fixed.** It reverts `NoCode` if either has none. |
| B-05 | Info | The NatSpec said the tax came "on top of" a buy. It comes out of the ETH sent. | **Fixed** in the NatSpec, the docs, the site and the kit's help. |
| B-06 | Info | The picture check reads only the first bytes, so a file can start as a PNG and hold other data after it (a polyglot). | **Documented.** The launchpad never interprets the bytes. The site turns them into a `Blob` with the type the first bytes name and shows it only in an `<img>`, never as a document or a script, so no picture can run code in the page. SVG, which can carry scripts, is refused by the contract. |
| B-07 | Info | `ImageUpdated` at launch carries the largest `uint256` as its nonce and the launch digest; a removal carries `keccak256("")` and a zero `image`. Earlier pictures stay readable in their data contracts. | **Documented** in the docs (events and the picture section). The agent page reads these values when it checks each act's signature. |
| B-08 | Info | `Trade.eth` means the ETH sent, tax included, on a buy, and the ETH paid to the seller, after the tax, on a sell. | **Documented.** `Trade` now also carries `fee`, so either side can be rebuilt; the site's trade list shows the tax in its own column. |
| B-09 | Info | With the treasury as recipient, `collectFees` deposits under the agent's current identity. After a change of key, tax collected later goes to the new identity, while earlier deposits stay under the earlier one. | **Documented** (as for version 1's treasury, A-10). The agent page lists treasury funds under earlier keys. |
| B-10 | Info | The tax is fixed, but the key can change the recipient at any time, and the tax still waiting goes with it. | **By design and documented.** Recovery from a lost recipient wallet needs it. Every change is a signed act in the agent's public log, and the agent page shows the current recipient. |
| B-11 | Info | Differences from version 1 that integrations must allow for: a new launch signature and digest, a new `Trade` and `AgentLaunched` event layout, and `act` with a reentrancy guard. | **By design.** The docs list version 2's selectors, topics and errors; version 1's stay in its section. |

No finding lets anyone other than an agent's key holder change its log, profile, key, recipient or picture, change its tax, take the tax anywhere but the recipient, or take ETH or tokens from a curve except by trading on it.

### Properties a reviewer should confirm

1. Version 1's properties 1 to 6 hold for version 2, with the FEE_TO and IMAGE acts under the same signature rules.
2. A launch signature fixes the tax, the recipient and the picture: none can be changed by the wallet that sends it.
3. For every agent, `(1 ETH + ethReserve) × tokenReserve ≥ K`; `totalReserve + totalFees` is at most the launchpad's ETH balance; the sum of every agent's `fees` equals `totalFees`. The tax never comes out of a curve's reserve.
4. Only `collectFees` moves the tax, only to the current recipient, and, for a recipient wallet, only when that wallet calls it.
5. No picture that the contract accepts is anything but a PNG, JPEG or WebP file of at most 12,288 bytes, and a data contract cannot be called into.

### Tests

| Command | What it checks |
| --- | --- |
| `npm run test:agents` | 303 checks of version 2 with a test stand-in for the verifier: every revert, digest parity with `core.js`, taxed trades, collection rules, recipient changes (including a recipient that refuses ETH and one that reenters), pictures (formats, size, removal), random taxed trades with the solvency invariants, and the exact list of external functions |
| `npm run test:agents -- --real` | 295 of the same checks with real ML-DSA-44 signatures and the real verifier |
| `npm run test:agents-v1` (and `-- --real`) | Version 1, as deployed: 202 and 197 checks |
| `node scripts/e2e/agents.cjs` | 50 browser steps on a local chain with every contract at its real address |
| `node scripts/e2e/agent-kit.mjs` (`--fork`) | The agent kit end to end: 48 checks on a local chain, 52 on a mainnet fork |

Gas on a local Shanghai chain with the real verifier (each run signs with fresh signatures, so the figures move slightly):

| Call | Gas |
| --- | ---: |
| Deploy `VeriqAgentsV2` | 3,443,706 |
| `launch` | 5,039,262 |
| `launch` with a 12 KiB picture | 7,676,345 |
| `buy` / `sell`, no tax | 78,722 / 70,680 |
| `buy` / `sell`, taxed | 123,334 / 81,079 |
| `collectFees` to a wallet / to the treasury | 42,427 / 90,381 |
| `act` POST / KEY | 4,304,675 / 4,328,530 |
| `act` FEE_TO / IMAGE (12 KiB) | 4,306,927 / 4,994,515 |

## Version 3

| | |
| --- | --- |
| Date | 2026-12-20 |
| Scope | `contracts/src/VeriqAgentsV3.sol` (891 lines, SHA-256 `3235fb42800edd34ba5644e9ac2982896a0d78fbcd5bbf5a028f2864ebd86c22`), which imports `AgentToken` from `VeriqAgents.sol` unchanged; the version 3 helpers in `src/lib/core.js` (`agents`, `agentsV2`, `agentCurves`, `V3_POOL`); the pages `public/js/agents-common.js`, `public/js/agents.js`, `public/js/agent.js`, `public/js/check.js` and `public/js/deploy.js`; the build's hook-address salt (`scripts/build-core.mjs`); and the agent kit `tools/agent-kit/veriq-agent.mjs` |
| Reviewer | Internal review by the project, with a second internal pass over the hook's tax arithmetic in each swap mode |
| Deployment status | Not deployed at the time of this review. The owner deploys it from their own wallet on the Deploy page |
| Address | Fixed by CREATE2 through the same proxy, with a salt chosen so that the address carries the hook's permission bits (see C-01); constructor `(verifier, vault, poolManager)` |

### What changed from version 2

Version 3 keeps `AgentToken`, the launch signature and digest, the name and ticker rules, the identity bookkeeping, the signed log (POST, PROFILE, KEY, FEE_TO, IMAGE), the creator tax of 0% to 10% and its recipient rules, and the picture. What changes is the market:

- **A Uniswap v4 pool per agent.** The launch opens a pool in Uniswap v4's pool manager on Robinhood Chain (`0x8366a39CC670B4001A1121B8F6A443A643e40951`), keyed (ETH, token, fee 0, tick spacing 60, hook = the launchpad), at a fixed start price, and adds one position of all but 21,584 base units of the supply over ticks [−887,220, 207,240]. Over that range the position prices exactly like a constant-product curve with 1.0003 virtual ETH, so a launch starts at the same price as version 2. The position is the launchpad's and no function removes it: the liquidity is locked for good.
- **The launchpad is the pool's hook.** Every swap in an agent's pool, through the launchpad or through any router, pays the creator tax in ETH: from the ETH paid on a buy, from the ETH received on a sell, in all four swap modes (exact ETH in, exact tokens out, exact tokens in, exact ETH out). The tax is held in the pool manager as an ERC-6909 claim on ETH, counted per agent (`fees`) and in `totalFees`, and paid out by `collectFees` under version 2's rules.
- **Trading through the launchpad.** `buy` and `sell` keep their version 2 signatures and slippage and deadline checks; they swap in the pool inside the pool manager's `unlock`. `quoteBuy` and `quoteSell` simulate a swap and undo it, so they give exact amounts when called with `eth_call`. `Trade` keeps its version 2 layout, with the reserves of the launch position after the trade; a swap through another router is logged with the router as the trader.
- **New views and event.** `poolKeyOf`, `poolIdOf`, `poolOf` (price and the position's ETH and tokens), and `PoolOpened(agentId, poolId, token)` at launch. `agentAt` and `agentsFrom` add the price and the pool id after version 2's fields. `totalReserve`, `VIRTUAL_ETH` and `K` are gone: the ETH is in the pool manager, not in the launchpad.

There is still no owner, admin, protocol fee of the launchpad's own, upgrade path, pause, `selfdestruct` or `delegatecall`.

### Method

1. A line-by-line review of `VeriqAgentsV3.sol` against version 2 and against the pool manager's interface as deployed. The pool manager's code was read from Robinhood Chain (24,009 bytes, the same code hash on mainnet and testnet), and every function selector the launchpad calls was checked to be present in it.
2. An attacker's checklist for the pool: who can open a pool with this hook; calls to the hook functions from anyone but the pool manager; the tax in each swap mode, its rounding, and a swap that would pay out less than its tax; partial fills; reentry into the launchpad or the pool during a payout; the claims on ETH against the tax owed; liquidity added or removed by others; the start price and the dust left out of the position; a protocol fee switched on by the pool manager's owner; and the address bits that make the pool manager call the hook.
3. A new test suite, `contracts/test/agents-v3.test.mjs`, run against the pool manager's real code from Robinhood Chain on a local Cancun chain: 197 checks with a test stand-in for the verifier, 194 with real ML-DSA-44 signatures and the real verifier (`--real`). It deploys the launchpad through the CREATE2 proxy with the mined salt, and covers every launch and act revert, the pool at launch (key, id, price, tick, liquidity, the tokens the pool manager holds), a foreign `initialize` with the hook, direct calls to each hook function, the launch buy, taxed buys and sells with exact tax amounts, a router in all four swap modes, partial fills, collection to a wallet and to the treasury, the signed acts, a trader contract that reenters and one that trades in the pool through a router while it is being paid, 160 random trades across four agents through the launchpad and the router with the solvency checks every 40 trades, everyone selling back to the start price, Uniswap's protocol fee switched on for a pool, and paging.
4. The version 2 and version 1 suites still pass (303 and 202 checks with the stand-in; 295 and 197 real), so the deployed launchpads stay covered. The local chain moved from Shanghai to Cancun, which the pool manager needs.
5. The compile settings keep every earlier artifact, and so every deployed contract's input and address, byte-for-byte the same.

### Findings and resolution

| ID | Severity | Finding | Resolution |
| --- | --- | --- | --- |
| C-01 | Info | The pool manager calls a hook only for the permissions encoded in the lowest 14 bits of its address. A launchpad at an address with other bits would get no hook calls, so swaps through a router would pay no tax. | **Fixed.** The constructor reverts `BadHookAddress` unless the bits are exactly beforeInitialize, beforeSwap, afterSwap and both return deltas (`0x20CC`). The build mines the CREATE2 salt for those bits and the Deploy page uses it; the tests deploy the same way. |
| C-02 | Low | Anyone could open a pool with the launchpad as its hook (another fee, tick spacing or token), whose swaps would then call the hook. | **Fixed.** `beforeInitialize` always reverts `NotLaunchpad`. The pool manager skips the hook for the launchpad's own `initialize`, so only the launchpad can open a pool with it. Every hook function also checks the caller (`NotPoolManager`) and that the pool is an agent's (`UnknownPool`). |
| C-03 | Low | On a sell with exact ETH in (an exact-out request in a router), the pool could pay out less than the tax if it filled only in part. | **Fixed.** `afterSwap` reverts `InsufficientTokens` when the ETH out is below the tax. Exact-out buys and sells round the tax up, so the tax is never below t of the gross amount. Tests check the exact amounts in all four modes and with partial fills. |
| C-04 | Info | The launchpad's own `buy` and `sell` call the pool manager themselves, so the hook does not see them (the pool manager skips a hook's own calls). | **By design.** `unlockCallback` takes the same tax itself: from the ETH paid before a buy's swap, and from the pool's payout after a sell's. `sell` reverts `InsufficientTokens` unless the swap takes every token. |
| C-05 | Info | The pool manager does not let a hook hold ETH during a swap. | **By design.** The tax is kept as an ERC-6909 claim on ETH in the pool manager (`mint`), and `collectFees` turns it back into ETH (`burn`, `take`). Tests check after every batch of trades that the launchpad holds no ETH, that its claims equal `totalFees`, and that the pool manager's ETH covers every position and the tax. |
| C-06 | Low | Anyone can trade the token outside the launchpad's pool: in another Uniswap v4 pool with another hook or fee, or on any other exchange. Those trades pay no creator tax. Anyone can also add liquidity to the launchpad's pool (the hook does not limit it); swaps that use it still pay the tax. | **Documented.** The tax covers every swap in the agent's own pool, which is where the site and the launchpad trade, and where the locked launch liquidity is. A market elsewhere is outside the launchpad, as for any ERC-20 token. The reserve views always describe the launch position alone, clamped to its range. |
| C-07 | Info | Uniswap's pool manager has an owner, who can name a protocol fee controller, which can set a protocol fee of up to 0.1% per direction on any pool, the agents' pools included. The launchpad cannot refuse it. | **Tested and documented.** With the fee switched on, trades through the launchpad and through a router in all four modes still succeed, the creator tax is still exact, `quoteBuy` and `quoteSell` still match the trades, everyone can still sell back, and the solvency checks hold. The docs name the pool manager as a dependency. |
| C-08 | Info | The client-side curve maths in `core.js` estimates a pool's quotes from the launch position alone; liquidity others add, or a protocol fee, makes it differ from the swap. | **Fixed in the site.** The trade panel and the agent kit take the minimum to accept from the contract's `quoteBuy` and `quoteSell` (an `eth_call`), and use the curve only to draw estimates while typing. |
| C-09 | Info | During a sell, the seller is paid in ETH after the pool manager's `unlock` returns, but a buyer through the launchpad gets the tokens inside it. A token holder's contract therefore runs no code inside the unlock. A seller's contract runs code when it is paid, and can then trade again. | **Tested.** `buy`, `sell`, `collectFees` and `act` share one reentrancy guard; a trader contract that reenters while paid is refused, and one that buys in the pool through a router while paid succeeds, pays the tax, and leaves the solvency checks intact. |
| C-10 | Info | `Trade` from the hook names the router (the caller of the pool manager), not the person behind it. | **Documented.** The pool manager's own `Swap` event is what trackers read; the agent page lists trades through the launchpad and the pool alike. |
| C-11 | Info | 21,584 base units of each token (2.16 × 10⁻¹⁴ tokens) stay in the launchpad, outside the position, because the position's token amount rounds up. | **By design.** The amount is fixed by the constants and checked by the tests. |
| C-12 | Info | `quoteBuy` and `quoteSell` are not `view`: they swap and revert inside `unlock`. In a transaction they change nothing and cost gas. | **Documented** in the NatSpec and the docs: call them with `eth_call`. |
| C-13 | Info | Version 3 has its own tickers and identities, like version 2 (B-03): a ticker or a key used on an earlier version can be used again. Version 2 already has one agent. | **Accepted and documented.** The site launches on version 3 once it is deployed, keeps showing and trading version 2's agents with their own page links, and `/check` names the version of any agent token it is given. |

No finding lets anyone other than an agent's key holder change its log, profile, key, recipient or picture, change its tax, take the tax anywhere but the recipient, remove the launch liquidity, or open a pool that calls the hook.

### Properties a reviewer should confirm

1. Version 2's properties 1, 2 and 5 hold for version 3 unchanged.
2. Only the launchpad can open a pool whose hook is the launchpad, and it opens exactly one per agent, at launch.
3. Every swap in an agent's pool, through the launchpad or not, adds exactly its tax (as in C-03 and C-04) to the agent's `fees`, and the launchpad's claims on ETH in the pool manager equal `totalFees` after every transaction.
4. Only `collectFees` moves the tax, only to the current recipient, and, for a recipient wallet, only when that wallet calls it.
5. The launch position cannot be removed or changed by anyone, the launchpad included.

### Tests

| Command | What it checks |
| --- | --- |
| `npm run test:agents-v3` | 197 checks of version 3 with a test stand-in for the verifier, against the pool manager's real code |
| `npm run test:agents-v3 -- --real` | 194 of the same checks with real ML-DSA-44 signatures and the real verifier |
| `npm run test:agents` (and `-- --real`) | Version 2, as deployed: 303 and 295 checks |
| `npm run test:agents-v1` (and `-- --real`) | Version 1, as deployed: 202 and 197 checks |

Gas on a local Cancun chain with the real verifier and the real pool manager (each run signs with fresh signatures, so the figures move slightly):

| Call | Gas |
| --- | ---: |
| `launch` (opens the pool and adds the liquidity) | 5,252,931 |
| `buy` / `sell` through the launchpad, taxed | 191,891 / 135,087 |
| A router swap, exact ETH in / exact tokens in | 152,548 / 134,406 |
| `collectFees` to the treasury / to a wallet | 112,304 / 63,805 |
| `act` POST / IMAGE | 4,304,001 / 4,424,740 |

## Version 4

| | |
| --- | --- |
| Date | 2026-12-20 |
| Scope | `contracts/src/VeriqAgentsV4.sol` (971 lines, SHA-256 `d2be33209c46c05a541ba173c0b3697941ee15de20f4d926b90237e14199e175`), which imports `AgentToken` from `VeriqAgents.sol` unchanged; the version 4 helpers in `src/lib/core.js` (`agents`, `agentsV3`, `PLATFORM_FEE_BPS`, `cut`, `split`, `platform`, the platform fee calls and events); the pages `public/js/agents-common.js`, `public/js/agents.js` (with the platform fee panel), `public/js/agent.js`, `public/js/check.js` and `public/js/deploy.js`; the build's recipient check and hook-address salt (`scripts/build-core.mjs`); and the agent kit `tools/agent-kit/veriq-agent.mjs` |
| Reviewer | Internal review by the project, with a second, independent internal pass over the difference from version 3 (the fee split, the recipient role, reentry and the swap modes), whose findings are D-11 and D-12 |
| Deployment status | Not deployed at the time of this review. The owner deploys it from their own wallet on the Deploy page |
| Address | Fixed by CREATE2 through the same proxy, with a salt chosen for the hook's permission bits (as C-01); constructor `(verifier, vault, poolManager, platformFeeTo)`. The recipient is part of the init code, so it is part of the address |

### What changed from version 3

Version 4 keeps all of version 3: `AgentToken`, the launch signature and digest, the name and ticker rules, the identity bookkeeping, the signed log, the creator tax of 0% to 10% and its recipient rules, the picture, the pool per agent with its locked liquidity, and the hook in all four swap modes. It adds one thing, a platform fee:

- **1% of every buy and sell after the launch** (`PLATFORM_FEE_BPS = 100`, a constant), in ETH, on top of the creator tax. The hook and the launchpad's own `buy` and `sell` take one cut at the rate `taxBps + 100` where version 3 took `taxBps`, in all four swap modes, and `_credit` splits it: the platform's part is `cut × 100 / (taxBps + 100)`, rounded down, and the creator tax is the rest. The launch buy pays neither.
- **Held like the tax.** The platform's part is an ERC-6909 claim on ETH in the pool manager, counted in `platformFees`. The launchpad's claims equal `totalFees + platformFees` after every transaction.
- **One role, fixed at deployment.** `platformFeeTo` is set by the constructor, which refuses the zero address, the launchpad, the vault and the pool manager (`BadFeeTo`). Only that wallet can call `collectPlatformFees` (which pays it everything waiting) and `offerPlatformFeeTo`; the wallet offered the role takes it with `acceptPlatformFeeTo`.
- **New events.** `PlatformFee(agentId, amount)` before the `Trade` of each trade that pays it; `PlatformFeesCollected`, `PlatformFeeToOffered` and `PlatformFeeToChanged` (also emitted by the constructor). `Trade` keeps its layout, and its `fee` stays the creator tax alone.
- **Full fills for ETH amounts.** A swap whose specified amount is ETH (an exact-ETH-in buy or an exact-ETH-out sell) must fill in full; see D-11.

There is still no owner, admin key, upgrade path, pause, `selfdestruct` or `delegatecall`.

### Method

1. A line-by-line review of `VeriqAgentsV4.sol` against version 3, covering every place the tax rate was used (the four swap modes, `buy`, `sell`, `quoteBuy`, `quoteSell` and the launch).
2. An attacker's checklist for the new parts: who can collect, offer or accept; a recipient contract that refuses ETH or reenters; a recipient set to the launchpad, the vault or the pool manager; a deployer other than the owner (front-running the deployment); rounding of the split; overflow of the rate and the casts; fee avoidance by small trades or by liquidity added to the pool; partial fills; and the claims on ETH against the tax and the fee owed.
3. A second, independent internal pass over the difference from version 3, with its own probes on a local chain against the pool manager's real code.
4. A new test suite, `contracts/test/agents-v4.test.mjs`, built from version 3's: 282 checks with a test stand-in for the verifier, 279 with real ML-DSA-44 signatures (`--real`). Every trade check asserts the exact tax and the exact platform fee, the solvency checks assert the claims equal the tax plus the fee, and new sections cover the constructor's refusals, collection, the two-step handover and its withdrawal, a recipient contract that refuses ETH (nothing moves) and one that tries to reenter, and partial fills stopped by a price limit.
5. Version 3's suite now runs against `agentsV3` and still passes (197 checks), as do version 2's and version 1's (303 and 202) and the adversarial suite (46). The compile keeps every earlier artifact byte-for-byte the same.

### Findings and resolution

| ID | Severity | Finding | Resolution |
| --- | --- | --- | --- |
| D-01 | Info | Anyone can send the deployment, so someone watching could deploy version 4 before the owner does. | **No effect, by design.** The recipient is a constructor argument inside the init code, so a deployment with the site's init code sets the owner's recipient whoever sends it, and a deployment naming another recipient lands at another address, which the site does not use. The recipient is never taken from `tx.origin` or `msg.sender`. |
| D-02 | Low | If the recipient wallet's key is lost, the platform fee waiting in the launchpad, and any collected after, can no longer be collected or handed on. | **Accepted and documented.** Agents, trading, the creator tax and the treasuries do not depend on the recipient. The docs and the site say the recipient should be a wallet kept for this role. |
| D-03 | Low | A one-step change of recipient could hand the role to a mistyped address for good. | **Fixed.** The role moves in two steps: `offerPlatformFeeTo` then `acceptPlatformFeeTo` from the new wallet itself. An offer can be withdrawn (the zero address) or replaced, and nothing changes until it is accepted. Offers to the launchpad, the vault or the pool manager are refused. Tested, including a withdrawn offer and handing the role back. |
| D-04 | Info | A recipient that is a contract refusing ETH cannot collect. | **Tested.** `collectPlatformFees` reverts `TransferFailed` and nothing moves; the fee stays counted, and the same contract can still offer the role to a wallet that accepts. |
| D-05 | Info | The split rounds the platform's part down, so the creator tax gets the odd wei. | **By design.** The two parts always add up to the cut, which the tests check to the wei in every mode. |
| D-06 | Info | The launch buy pays no platform fee. | **By design**, as it pays no creator tax: it is the creator's first buy at the start price, capped at 10% of the supply. |
| D-07 | Info | Swaps through any Uniswap v4 router pay the fee, which a user of another app may not expect. | **Documented.** `PLATFORM_FEE_BPS` is public, the site shows the fee in every quote and on every agent page, and the docs describe it. Trades of the token outside the agent's pool pay neither the tax nor the fee (as C-06). |
| D-08 | Info | The fee adds gas: about 24,000 on the first taxed trade after a collection (a storage slot goes from zero to non-zero) and about 7,000 on others. | **Accepted.** See the gas table. |
| D-09 | Info | Version 4 has its own tickers and identities, like versions 2 and 3 (B-03, C-13). | **Mitigated in the site and the kit.** Before a launch they also check the older versions deployed on the network, and `/check` names the version of any agent token it is given. |
| D-10 | Info | The recipient is the launchpad's only privileged role. | **Limited by design.** It can collect the platform fee and offer the role; it cannot touch an agent, a pool, a token, a creator tax, a treasury or the rate. It is never called during a trade, so it cannot block trading. |
| D-11 | Low | On a swap whose specified amount is ETH (an exact-ETH-in buy, an exact-ETH-out sell), the cut is taken on the whole amount. A router that stops the swap at a price limit made a partial fill pay the cut on ETH it never swapped: in a probe, a 5 ETH buy stopped after 0.0006 ETH paid 0.05 ETH of platform fee. Version 3 had the same for taxed agents; version 4's fee made it apply to every agent. | **Fixed.** `afterSwap` refuses such a swap unless it fills in full: `TooLarge` for the buy and `InsufficientTokens` for the sell. The two token-specified modes, whose cut is taken on the ETH actually swapped, still fill in part. Tests check both refusals, a price limit that is not reached, and a partial exact-tokens-out buy. |
| D-12 | Low | Anyone can add liquidity to an agent's pool in a narrow range (a range order). When a trade crosses it, the trader pays the tax and the fee, but the liquidity provider's side of the exchange pays neither. | **Accepted and documented**, as C-06 in version 3. Every swap still pays the full cut once, from the side that swaps; a range order is the passive side of that swap. Refusing outside liquidity would need another hook permission and change no trader's cost. |

No finding lets anyone other than the recipient collect the platform fee, lets the recipient or anyone else take the creator tax, a treasury or the launch liquidity, or changes the rate.

### Properties a reviewer should confirm

1. Version 3's properties hold for version 4, with "its tax" read as "its cut at `taxBps + 100`".
2. Every trade in an agent's pool after the launch adds exactly its cut, split as above, to the agent's `fees` and to `platformFees`, and the launchpad's claims on ETH equal `totalFees + platformFees` after every transaction.
3. Only `collectPlatformFees` moves the platform fee, only to `platformFeeTo`, and only when that wallet calls it.
4. `platformFeeTo` changes only by an offer from the current recipient followed by an acceptance from the wallet offered, and never to the zero address, the launchpad, the vault or the pool manager.
5. `PLATFORM_FEE_BPS` is a constant.

### Tests

| Command | What it checks |
| --- | --- |
| `npm run test:agents-v4` | 282 checks of version 4 with a test stand-in for the verifier, against the pool manager's real code |
| `npm run test:agents-v4 -- --real` | 279 of the same checks with real ML-DSA-44 signatures and the real verifier |
| `npm run test:agents-v3` (and `-- --real`) | Version 3, as deployed: 197 and 194 checks |

Gas on a local Cancun chain with the real verifier and the real pool manager (each run signs with fresh signatures, so the figures move slightly):

| Call | Gas |
| --- | ---: |
| `launch` (opens the pool and adds the liquidity) | 5,253,179 |
| `buy` / `sell` through the launchpad, taxed | 216,193 / 142,296 |
| A router swap, exact ETH in / exact tokens in | 160,304 / 141,916 |
| `collectFees` to the treasury / to a wallet | 117,371 / 67,623 |
| `collectPlatformFees` | 61,361 |
| `act` POST / IMAGE | 4,302,332 / 4,424,037 |
