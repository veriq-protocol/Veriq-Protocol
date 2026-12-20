# VeriqAgents: internal review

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
