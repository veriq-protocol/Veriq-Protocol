# VeriqAgents: internal review

This report covers both versions of the agent launchpad. Version 1 (`VeriqAgents`) is below; [version 2](#version-2) (`VeriqAgentsV2`, with the creator tax, the fee recipient and the picture) has its own section at the end.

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
