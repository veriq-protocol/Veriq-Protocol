# Changelog

Notable changes to Veriq Protocol, newest first. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Agent launchpad, version 4: a 1% platform fee

- **`VeriqAgentsV4`**: version 4 of the agent launchpad. It keeps all of version 3 (the pool per agent with its liquidity locked for good, the hook, the creator tax, the signed log, the picture and the token) and adds a **platform fee of 1%** of every buy and sell after the launch, in ETH, on top of the creator tax, in all four of Uniswap v4's swap modes, so trades through any app or router pay it too. The launch buy pays neither.
- **One recipient wallet, fixed at deployment**: the constructor takes `(verifier, vault, poolManager, platformFeeTo)`, so the recipient is part of the launchpad's address. Only that wallet can collect the fee (`collectPlatformFees`) or offer the role to another wallet, which takes it by accepting (`offerPlatformFeeTo`, `acceptPlatformFeeTo`). It has no other power: it cannot touch agents, pools, taxes, treasuries or tokens. The build reads it from `site.config.json` (`platformFeeTo`).
- **Held apart**: the fee is an ERC-6909 claim in the pool manager, counted in `platformFees`, apart from the pools' liquidity and the creator tax. Each trade logs `PlatformFee`; `Trade.fee` stays the creator tax alone.
- **Full fills**: a swap whose specified amount is ETH must fill in full, so a price limit can never leave a cut on ETH that was not swapped.
- **Versions 2 and 3 keep working**: their agents keep their curves and pools, without the platform fee, at `/agent/?id=N` and `/agent/?v=3&id=N`, and the site lists them, marked **v2** and **v3**. Version 4's agents are at `/agent/?v=4&id=N`. New agents launch on version 4 once it is deployed, and on version 3 until then.
- `/agents` and `/agent` show the platform fee in the launch summary, the facts and every quote; `/agents` has a **Platform fee** panel where the recipient collects it and hands the role on. `/deploy` names the recipient; `/check`, `/press` and the docs name all three versions.
- Agent kit: `--version 4|3|2` (version 4 by default); `info` and `launch` show the platform fee.
- `npm run test:agents-v4`: 282 checks against the real Uniswap v4 pool manager code from mainnet (279 with real ML-DSA-44 signatures), asserting the exact creator tax and platform fee of every trade in every swap mode, the recipient role, solvency, and partial fills. CI runs both modes. The agent kit tests (54 checks), the browser test of the Agents pages (101 steps, with a version 2 and a version 3 agent beside a version 4 one, and the recipient collecting the fee and handing the role on) and the browser test of `/deploy` (15 checks) pass.
- `audit/agents-review.md`: the internal review of version 4: 4 low and 8 informational findings, each fixed, accepted or documented before its deployment. Next: an external audit.

### Agent launchpad, version 3: a Uniswap v4 pool per agent

- **`VeriqAgentsV3`**: version 3 of the agent launchpad, with no owner, admin, Veriq fee or upgrade path. It keeps version 2's launch signature, name and ticker rules, signed acts, creator tax, fee recipient, picture and token, and gives each agent's token its own **Uniswap v4 pool** against ETH, in Robinhood Chain's Uniswap v4 pool manager (`0x8366a39CC670B4001A1121B8F6A443A643e40951`).
- **Locked liquidity**: the launch opens the pool at version 2's starting price and puts all the tokens in one position that belongs to the launchpad. No function removes or changes it, so the liquidity is locked for good, and the pool always holds ETH for sellers.
- **The launchpad is the pool's hook**: it takes the creator tax in ETH on every swap in the pool, in all four of Uniswap v4's swap modes, so a trade through any Uniswap v4 router pays the same tax as a trade on the agent page. The tax is held in the pool manager for the launchpad, counted per agent, and `collectFees` pays it out as before.
- **Charts**: a Uniswap v4 pool is what trackers of Uniswap v4 pools, such as DexScreener, list; each agent page links to its pool there. `quoteBuy` and `quoteSell` give exact quotes from the pool, and the site and the agent kit set their slippage limits from them.
- Its address must carry its hook flags (`0x20CC`), so it is created through the same deployment proxy with a salt of its own, which the build finds and pins next to its init code: `0xa0fe331db3eb28a951b4ae850e5890b0626b20cc` (constructor: the verifier, the vault and the pool manager). `/deploy` shows the salt and the pool manager and waits for the verifier and the vault. Deployed on Robinhood Chain mainnet on December 20, 2026 (block 142875054), from `/deploy`, at that address; source verified on Sourcify (creation and runtime code match). New agents launch on it.
- **Version 2 keeps working**: its agents keep their curves, and the site lists them, marked **v2**, and trades them as before at `/agent/?id=N`. Version 3's agents are at `/agent/?v=3&id=N`. New agents launch on version 3. A new agent's ticker or key cannot be one a version 2 agent already has.
- `/agents`, `/agent`, `/check`, `/press` and the docs name both versions; `/check` says which version an agent token comes from and whether it trades on a curve or in a Uniswap v4 pool.
- Agent kit: `--version 3|2` (version 3 by default); `info` shows the pool id and the chart link.
- `npm run test:agents-v3`: 197 checks against the real Uniswap v4 pool manager code from mainnet (194 with real ML-DSA-44 signatures), including swaps through a router in all four modes, solvency, and Uniswap's protocol fee switched on. CI runs both modes. The agent kit tests (50 checks on a local chain, 55 on a mainnet fork, where version 3 is deployed at its real address and trades in a real pool next to the version 2 agents already there), the browser test of the Agents pages (69 steps, with a version 2 agent beside a version 3 one) and a new browser test of `/deploy` (`npm run e2e:deploy`, 13 checks) pass.
- `audit/agents-review.md`: the internal review of version 3: 3 low and 10 informational findings, each fixed, accepted or documented before its address was fixed. Next: an external audit.

### Agent launchpad, version 2

- **`VeriqAgentsV2`**: version 2 of the agent launchpad, with no owner, admin, protocol fee or upgrade path. It keeps version 1's curve, token and signed log and adds a creator tax, a fee recipient and a picture.
- **Creator tax**: 0% to 10% of every buy and sell, in ETH, signed into the launch and fixed for good; the launch buy pays none. It collects apart from the curve, so the curve still holds the ETH to buy back every token sold.
- **Fee recipient**: a wallet, which collects the tax itself from the agent page (or `collectFees`), or the agent's own treasury in the Vault, which anyone can pay the tax into. The agent's key can name a new recipient with a signed act, and the tax still waiting goes with it.
- **Picture**: PNG, JPEG or WebP, up to 12 KiB, stored on-chain with the agent, set at launch or changed and removed later by the agent's key. Never SVG.
- Its address is fixed by its code: `0xa46806b383ec92cd7811b7aa9c0e0a5866a03fea`, on mainnet and testnet (constructor: the verifier and the vault). Deployed on Robinhood Chain mainnet on December 20, 2026 (block 142780692), from `/deploy`, at that address; source verified on Sourcify (creation and runtime code match). The Agents pages run on it. Version 1 (`0x9b0ee4c09e0695e712011269a9fa4a6d6b4d8138`) stays on-chain, unused; the site no longer offers it, and `/check` names the version of any agent token.
- `/agents`: the launch form takes a picture from the phone's gallery or the computer's files, crops it to a square and shrinks it in the browser to fit on-chain, and sets the tax and the fee recipient (your wallet, another address or the agent's treasury). Agent cards show the picture and the tax.
- `/agent?id=N`: the picture, a **Creator tax** panel (rate, tax waiting, paid so far, recipient, and a button for the recipient to collect or for anyone to pay the treasury's share in), the tax in every quote and in the trade list, and two new console tabs for the key holder: **Fees** (change the recipient) and **Picture** (change or remove it). Each new act's signature is checked in the browser like a post's.
- Agent kit: `launch --tax --fee-to --image`, and the new commands `collect`, `fee-to` and `image`; `info` shows the tax, the recipient, the tax waiting and the picture.
- `npm run test:agents`: 303 checks of version 2 (295 with real ML-DSA-44 signatures). Version 1's suite is now `npm run test:agents-v1` (202 and 197 checks), and CI runs both versions in both modes. The browser test (58 steps) and the agent kit tests (48 checks on a local chain, 52 on a mainnet fork) cover the tax, the recipient and the picture.
- `audit/agents-review.md`: the internal review of version 2: 3 low and 8 informational findings, each fixed, accepted or documented before its address was fixed. Next: an external audit.
- Docs: **Agent launchpad** now documents version 2 (creator tax and fees, picture, `collectFees`, the new acts, events and errors) and keeps a section on version 1. The contracts overview, the address table, `/deploy` and `/check` list both versions.

### Security

- `audit/full-review.md`: a full internal review (not an external audit) of the four contracts, the website code, the build and CI, the documentation, the live site and the deployed bytecode. Nothing above informational in the contracts, and the deployed bytecode of all four matches the published source. 1 medium finding (documented and open), 13 low and 9 informational, all fixed or documented. `/security` lists it.
- Identity page: restoring a backup no longer offers to replace the saved key by default, and refuses to replace it until a backup of it has been downloaded, so a key that holds vault funds or bonds cannot be deleted by mistake.
- Wallet page: the unlocked key locks after 15 minutes without use, as on the Identity, Vault and Verify pages. The Wallet and Verify pages reload when brought back from the browser's back/forward cache, instead of showing a key as unlocked.
- `SECURITY.md`, `/integrity` and `/roadmap`: the wallet sign-in code shares the page with an unlocked key; the known dependency advisories; key isolation listed as open.
- CI: publishing waits for the ML-DSA-44 differential test too, and a scheduled run no longer cancels a publish. The manual deploy workflow, which skipped the tests, is removed.

### Added

- **Agent launchpad** (`VeriqAgents`, with `AgentToken`): a fifth contract, with no owner, admin, fee or upgrade path, for post-quantum agents. Each agent has an ML-DSA-44 key, a fixed-supply token (1,000,000,000, all of it on the agent's curve at launch) and a public log. The key signs the launch, every post, every profile change and every change of key, and the verifier checks each signature on-chain; anyone can submit what the key signed. The token trades only against its own constant-product curve, `(1 ETH + E) × T ≥ K`, which always holds enough ETH to buy back every token sold. Names and tickers cannot spell "veriq", also not with spaces, punctuation or look-alikes; tickers are unique in the launchpad; an identity belongs to one agent for good. The agent's treasury is the existing Vault, under the agent's identity. Predicted address `0x9b0ee4c09e0695e712011269a9fa4a6d6b4d8138` on mainnet and testnet (constructor: the verifier); the owner deploys it from the Deploy page.
- The agent launchpad is deployed on Robinhood Chain mainnet (December 20, 2026) at `0x9b0ee4c09e0695e712011269a9fa4a6d6b4d8138`, the address fixed by its code, and verified on Sourcify; the address is pinned in `contracts/deployments.json`. The record, with the checks after deployment, is in `contracts/DEPLOYMENTS.md`.
- `/agents`: the launched agents, and the launch flow: make an encrypted agent key file (or open one), name, ticker and profile checked with the contract's own rules, an optional first buy, and a launch signed in the browser.
- `/agent?id=N`: one agent's page, with its curve (chart, buy and sell with a minimum and a deadline), trades, treasury, log (each signature checked in the browser from the transaction that carried it) and a console for the key holder: post, change the profile, change the key (the next key file is made and confirmed first), fund and withdraw the treasury. An earlier key opens for treasury withdrawal only.
- Agent kit (`tools/agent-kit/veriq-agent.mjs`, `npm run agent`): run an agent from a server or a scheduled job with the same key files: `keygen`, `whoami`, `info`, `log`, `launch`, `post`, `profile`, `rotate`, `withdraw` and `fund`. It checks every call with `eth_call` first, then sends it from a relayer account (`--send`) or prints it for any wallet to send.
- `npm run test:agents`: 202 checks of the launchpad with a test stand-in for the verifier, and 197 with real ML-DSA-44 signatures (`--real`), including random trades with the solvency invariants checked throughout. CI runs both. `npm run test:agent-kit` runs the kit end to end on a local chain (CI runs it), and `--fork` on a local fork of Robinhood Chain mainnet with the deployed verifier and vault. `npm run e2e:agents` drives both pages in a browser against a local chain (31 steps).
- `audit/agents-review.md`: the internal review of the launchpad and its pages: 4 low and 12 informational findings, each fixed or documented before its address was fixed. Next: an external audit.
- Docs: **Agent launchpad** (`/docs/contracts/agents`): constants, the curve, functions with selectors and examples, events with topics, errors and what it trusts. The contracts overview, the address table and the Deploy page list the launchpad.
- `/check`: recognises the launchpad as an official contract and an agent's token as that agent's (not `$VERIQ`), and warns about a token that only claims to come from the launchpad.
- Header and menu: **Agents**. Link-preview images for `/agents` and `/agent`.
- `npm run test:acvp`: the Solidity ML-DSA-44 verifier against NIST's ACVP test vectors (FIPS 204 sigVer and sigGen, ACVP-Server v1.1.0.44, commit `c719d09`), the ML-DSA-44 groups pinned in `contracts/test/vectors/acvp-ml-dsa-44.json` and regenerated by `contracts/tools/acvp-mldsa44.mjs`, which checks the SHA-256 of both source files. 135 cases, each against NIST's expected result: valid signatures, and signatures with a modified message, z, hint or commitment, with contexts, pre-hash (12 hash functions) and the internal interface. Cases with pure ML-DSA and an empty context also run on the verifier exactly as deployed; the rest run on a test build of the same source that takes M' whole (two lines differ). The 45 cases that supply mu directly are not run, because the verifier always computes mu itself. CI runs it with the differential test, so publishing waits for it too. No contract was changed.
- `/lab` (**Signature Lab**): makes a throwaway ML-DSA-44 key in the tab's memory, signs any text (up to 1,000 characters) and checks the signature twice: with `@noble/post-quantum` in the browser and with `verify(publicKey, message, signature)` on the verifier contract, read with `eth_call` (no wallet, no fee). Buttons change one letter of the message, flip one bit of the signature or swap in another public key, and both checks fail. It compares key and signature sizes with ECDSA, downloads the signed message as JSON and checks any such file. The seed is zeroed at once and the secret key when another key is made or the page is left.
- `/backup` (**Test your backup**): opens an encrypted identity backup in memory with its passphrase, exactly as the Identity page restores one (PBKDF2-SHA-256 with 600,000 rounds, AES-256-GCM with the identity as additional data), rebuilds the key, compares it byte for byte with the public key and identity in the file, signs and verifies a test message, then reads the registry for the backup's wallet and, on mainnet, what the vault and the bond hold under that identity. Nothing is imported or saved; the seed and the secret key are zeroed and the passphrase field is cleared when the test ends.
- `/protection` (**Protection report**): for any wallet, the ETH and `$VERIQ` at the address, guarded by its ECDSA key alone, beside the ETH and `$VERIQ` in the vault and the `$VERIQ` bonded under its registered identity, which move only with an ML-DSA-44 signature; whether the wallet's public key is already visible on-chain; per-asset bars (never a total or a price); and the next steps, ticked from the same reads. Read-only; `?wallet=` fills it in.
- Link-preview images for the three pages (`public/brand/og/lab.png`, `backup.png`, `protection.png`), and links from the home footer, the Identity page's backup card, the first steps page, the roadmap and the Quantum Monitor.
- `audit/tools-review.md`: the internal review of the three pages and the Quantum Monitor changes, with a second independent internal pass: 6 low and 9 informational findings, all fixed before release, and the documented limitations. `/security` lists it with the other internal reviews.
- `/roadmap`: what has shipped, by date, each step with a public link that shows it, and what is still open with no dates (an external audit, the token allocation, the operator details). It says what it will not contain: price targets, listings, partnerships or dates for work not done.
- `/changelog`: this file as a page, rendered by the build (`build.mjs`), with a table of contents per version.
- `/security`: the security status (no external audit; the internal reviews of the protocol contracts and of the bond, with their findings; the test counts; no admin keys; no bug bounty), how to report a vulnerability privately, the scope, how a fix would ship and how to stay safe.
- `/check` (**Is it official?**): paste a contract address, a link or an @handle to see whether it is one of the official contracts, sites or accounts. It flags look-alike addresses (same start and end as an official one), domains one or two letters away or written with letters from another alphabet, links that hide their destination, and other tokens that copy the `$VERIQ` ticker, whose symbol and name it reads from Robinhood Chain. `?q=` fills it in.
- `/badge`: the **Verified with Veriq** badge (`public/brand/badge/verified-dark.svg` and `verified-light.svg`) for a wallet with a registered identity, linked to its scan on the Scanner. The page reads the registry and offers the HTML and Markdown code only for a registered wallet.
- Docs: **Bond contract** (`/docs/contracts/bond`): constants, functions with selectors, events with topics, errors and what the bond trusts. The contracts overview lists four contracts with the bond's deployment, and the integration guide has **Token bonds** and **Show the badge**.
- The home footer and every legal footer link the new pages.
- Telegram: the Veriq Protocol group ([t.me/veriqprotocolRH](https://t.me/veriqprotocolRH)) is linked from the header, the menu, the home footer, the official links on `/press` and the contact section of the legal pages, and is listed in the structured data (`sameAs`). Set by `telegram` in `site.config.json`.
- Token page: **Add $VERIQ to wallet** (EIP-747). It moves the wallet to Robinhood Chain first (adding the network if the wallet does not know it), then adds the token with the symbol and decimals read from the contract, and waits for that read if it is still running. Declines, a missing wallet and errors are explained beside the button.
- Token page: **Add $VERIQ by hand**, with the network, the contract address (with a copy button), the symbol and the decimals, and four steps for wallets without EIP-747.
- Token page: a link to the token's holders and transfers on the explorer.
- Every footer shows the `$VERIQ` contract address in full, with a copy button and a link to the Token page.
- `/press`: a press kit with the logo (SVG and PNG), name and ticker, approved descriptions, the token and protocol contract addresses, the official links, the link-preview images and what not to claim. Linked from every footer.
- Token page: **Tracked on HEY Research Lab**, an independent record. HEY's token check reads "Project names this contract", and HEY lists other Robinhood Chain tokens that use the `$VERIQ` ticker; the page links to HEY's record and says what it is not.
- Token page: the first safety check now warns that other tokens on Robinhood Chain use the `$VERIQ` ticker.
- `/press`: an **Independent records** section with the HEY Research Lab page.
- `/stats`: live protocol stats for the network you pick (registered wallets, key rotations, revocations, proofs, attested transfers, vault deposits and withdrawals, ETH in the vault) and the latest events, counted in the browser from the contracts' events and state.
- `/integrity` (**Verify this site**) and `/integrity.json`: the commit the site was built from and the SHA-256 of every file in it. The page downloads every file again without the cache and compares, and shows how to rebuild the site and diff the list.
- Every script and stylesheet tag carries a Subresource Integrity hash (`sha384`) and a content version (`?v=`), so a cached old file is never paired with a new page. `npm run check` checks both and the file list. The offline export leaves them out, as `file://` pages cannot use SRI.
- Scanner: **Batch scan** of up to 20 addresses, with CSV and JSON downloads, and a **Watchlist** of up to 50 addresses per network in local storage, with **Check all** and what changed since the last check. A **Watch** button on each scan result.
- `/start`: **First steps on the testnet**, a five-step checklist that ticks itself off from this browser and the testnet.
- Docs: "Batch scan and watchlist" in the Scanner methodology and "Site code" in the security model.
- `VeriqBond`, a fourth contract with no owner, admin or upgrade path: it locks $VERIQ under a registered identity until a chosen date (1 to 730 days ahead, at least one token per bond), and only an ML-DSA-44 signature from that identity's key releases it afterwards. No yield, rewards or slashing. Deployed on Robinhood Chain on December 14, 2026 at `0xd47baca8c25aead7aa2c232bf3c20384183d6bc0`, verified on Sourcify ([record](contracts/DEPLOYMENTS.md#token-bond-on-robinhood-chain-4663)). Internal review in [`audit/bond-review.md`](audit/bond-review.md); `npm run test:bond` runs its 88 checks.
- Vault: a **Bond** tab to bond $VERIQ for 30 days, 90 days, 180 days, 1 year or 2 years, list your bonds and release them; **$VERIQ** as a ready deposit asset with the official contract filled in (`?asset=veriq`, `?mode=bond`).
- Wallet: `?asset=veriq` preselects $VERIQ for an attested transfer.
- Token page: **Use $VERIQ with Veriq** (`/token/#use`). `/stats`: the $VERIQ held in the vault, the $VERIQ bonded and the open bonds.
- Scanner: the $VERIQ bonded under a registered identity. Identity page: a warning that bonds stay with the identity they were made under after a rotation or a revocation.
- Deploy page: the token bond as a fourth item, on mainnet only, after the verifier and the registry.

### Changed

- `/monitor`: the elliptic-curve indicator follows the 2026 estimates (under 1,200 logical qubits for secp256k1, Babbush et al., preprint; 1,193 qubits, Chevignard, Fouque and Schrottenloher, EUROCRYPT 2026), with Roetteler et al. 2017 (2,330) kept as the baseline. The deadline indicator cites NIST IR 8547 as finalized in October 2026, which deprecates every quantum-vulnerable signature algorithm after 2030 and disallows them after 2035. A new dated log lists each change with its source, marks preprints, and names what is not published yet (FIPS 206 and a standard for HQC). Sources checked on December 17, 2026.
- Token page: the HEY Research Lab record adds HEY's builder status, **Verified Builder · Shipping** (two counted ships in two weeks, the latest on December 16, 2026), and says the date it was read.
- Token page: the HEY Research Lab record as read on December 19, 2026: **Verified Builder · Shipping**, three counted ships in 30 days and a two-week shipping streak, the latest on December 19, and 23 other Robinhood Chain tokens that use the `$VERIQ` ticker.
- `/roadmap`: the full internal review of December 18, 2026 has its own entry.
- Site and docs: the contracts' review is described as an internal review, not an external audit. The review report is still linked.
- `/press` and the docs list four protocol contracts, with the token bond on Robinhood Chain only. `SECURITY.md` includes `VeriqBond` in its scope and status.
- The uptime check also retries an answer with a 5xx status, up to three tries, before it counts a page as down.

### Fixed

- Some wallet apps' own browsers could not open an agent's key file, so the agent could not be launched or used there. The key file inputs on `/agents` and `/agent` now take any file (a `.json` filter greyed the file out in some phone pickers), and both pages also take the key file's text, pasted: a new **Copy the key file's text** button copies it, still encrypted with its passphrase, from a browser that can open files. A newly made key can be copied the same way when a wallet app's browser saves no file.
- A wallet app linked to a phone browser through Privy could keep reporting its old network after the person switched it to Robinhood Chain, so sending stopped at "Switch your wallet to Robinhood Chain". The site now asks the wallet to switch through Privy and takes a provider that knows the new network, reads the network again before asking, and waits a few seconds for wallets that switch after answering. If the wallet still reports another chain, the message names that chain and what to do next.
- The website speaks English only, whatever the language of the visitor's browser: file pickers (the agent picture, key files, backups and proofs) show the site's own "Choose a picture / Choose a file" button and file name instead of the browser's, form checks show the site's own messages, and clearing the scanner's watchlist asks with a second press instead of a browser dialog.
- Dates and times are shown in UTC, labelled "UTC", on every page, so every visitor reads the same moment.
- Amounts typed with a decimal comma (for example "0,5" from a phone keypad) are read as 0.5, on every page; before, the Wallet page read "0,5" as 5. Thousands groups such as "1,234.5" still work, and an ambiguous "1,000" is refused with a hint. The creator tax also takes "2,5".
- Deadlines and expiries for trades, agent acts, vault withdrawals and identity changes count from the chain's clock instead of the device's, so a phone whose clock is behind no longer signs something already expired.
- Agent page: an earlier key of the agent is recognised however long ago it was replaced (the contract is asked), and the signed log and trades are read from the launchpad's deployment block, not only from the last few weeks.
- Agent page: a confirmed trade, payout or act keeps its confirmation when the page cannot re-read the chain right after; adding to the treasury cannot be sent twice; balances follow the wallet that is connected now.
- Agent page: the sell quote says that the creator tax is already taken from the amount shown.
- `/agents`: the ticker is checked again once the launchpad is found; a failed check no longer blocks the launch (it is checked again right before signing); "Show older agents" loads one page at a time; an agent number that is not a number says so; the launch is sent only from the wallet that signed it; the opened key is cleared when the page is left.
- `/check` opens an agent's page on mainnet, where it was found, and reads `?q=` in the single-file version too; `/deploy` drops its "could not be reached" note once the chain answers again.
- `/check`, `/press` and the docs showed a raw template placeholder instead of version 1's launchpad address (the build skipped placeholder names with digits), so `/check` also did not recognise version 1's launchpad. The build now fills them, and `npm run check` catches any that are left.
- Phones: docs tables with long code fit the screen (a wider table shows a shadow where it scrolls); contract addresses on `/press` and `/token` fit one line; the press kit's links are shown without `https://`.
- Docs: the "Search docs" button stays at the top of the sidebar on long pages. The home page's sphere caption keeps its width. An amount below the smallest digit shown reads "< 0.000001" instead of "0".
- `/integrity` no longer runs off the screen on phones; the home page's product links point straight at each page.
- Documentation: four contracts everywhere (audit scope, README, docs index), `VeriqBond` in the audit package, the bond test suite in every test table, the Node.js requirement, the deployment record's source note, the page count, and a corrected nonce note in `PROTOCOL.md`.

- `/check`: a name is official on its own platform only. An X link with the Telegram group's name (`x.com/veriqprotocolRH`) is now a look-alike, not "Official"; a bare @handle says on which platform it is official and asks for the profile link; an X post link reminds you that X opens any post at such a link, whatever name it carries.
- `/check`: a transaction link on the explorer is no longer read as an address; a testnet explorer link says it is on the testnet, and the token and the bond are official on Robinhood Chain only; `0X…` addresses are accepted; `$VERIQ` on its own explains that a ticker can be copied; an `http://` link to the official domain is a caution, not a look-alike.
- `/check`: a token that copies the ticker with letters from another alphabet, digits for letters, invisible or right-to-left characters, or a padded name is still named as a copy; invisible characters are not shown. A rate-limited or failed read says the chain could not be read, instead of "not a token". Screen readers announce every answer, the first one included.
- Scanner: **Check all** keeps the last full reading when the registry cannot be read, instead of reporting a false level change or missing a revocation later. A saved watchlist entry in an unexpected shape no longer stops the page. The token bond is listed as one of the project's contracts (PQ Enforced), and batch checks skip the vault and bond reads they do not show.
- Vault: `$VERIQ` amounts always use its 18 decimals, even when the decimals read fails; a bond, a deposit or an approval is not sent if the wallet switched accounts during the flow (also on the Wallet page); a bond release counts its expiry from chain time, so a wrong device clock cannot make it fail; `?mode=` works in the single-file export and ignores unknown values.
- Token page: **Add $VERIQ to wallet** stops if the wallet added Robinhood Chain but stayed on another network, and reads the token again if the first read failed.
- `/integrity`: a download that breaks off marks that file and lets the check finish, instead of leaving the page stuck. `/start`: **Check again** is never left disabled.
- Touch screens: taller hit areas for links in breadcrumbs, fact lists, cards and docs tables, and a 24 px box for the `#` link beside docs headings. `security.txt` also points to `/security`.

## [1.0.0] - 2026-12-11

The first release: the website at [veriqprotocol.com](https://veriqprotocol.com) and the three contracts that were deployed on Robinhood Chain (chain ID 4663) and Robinhood Chain Testnet (chain ID 46630) on December 10, 2026.

**The contracts have not had an external audit.** They have had one internal review (not an external audit), which found no critical or high-severity issues; its fixes are in the deployed contracts ([report](audit/internal-review.md)). Veriq Protocol is experimental software: use it only with amounts you can afford to lose.

### Added

#### Contracts

| Contract | Role | Address on both networks |
|---|---|---|
| `MLDSA44Verifier` | ML-DSA-44 signature verification (NIST FIPS 204) in Solidity | `0xa11DC29F0aD03c5270cCdBD562b5fd950ea8a832` |
| `VeriqRegistry` | Identities, proofs of possession, attested ETH and ERC-20 transfers | `0x0C66A3312d3DB14FbFFBd2d08f1a9cd487760e5a` |
| `VeriqVault` | Deposits that only the ML-DSA-44 key can withdraw | `0x57F5601C7EbF1A6717E01179132fFf7f057Ef10b` |

- Deployed on December 10, 2026 on Robinhood Chain and on Robinhood Chain Testnet, at the same addresses, through the CREATE2 deployment proxy `0x4e59b44847b379578588920ca78fbf26c0b4956c` with the salt `keccak256("veriq-protocol/v1")`. Each address depends only on the bytecode. Source verified on both explorers and on Sourcify; every write path was run end to end on the testnet ([deployment record](contracts/DEPLOYMENTS.md)).
- No contract has an owner, an admin key, an upgrade path or a fee.
- Registry: `register` binds a wallet's first ML-DSA-44 identity; `rotate` and `revoke` need a signature from the current ML-DSA-44 key, so the wallet's ECDSA key alone cannot replace or remove it. `publishProof` records time-limited proofs of possession. `transfer` and `transferToken` move ETH and ERC-20 tokens only when the ML-DSA-44 key signed that exact recipient, asset, amount, nonce and expiry; `transferCount` counts them.
- Vault: anyone can deposit ETH or ERC-20 tokens for an identity; a withdrawal needs that identity's ML-DSA-44 signature, a per-identity nonce and an expiry of at most one day, and anyone may submit it.
- Compiled with solc 0.8.39 for EVM Shanghai (registry and vault via-IR, the verifier on the legacy pipeline). `contracts/out/` holds the artifacts and the exact solc standard JSON input of each contract; `contracts/tools/gen-mldsa44.mjs` generates the verifier's tables and Keccak.
- The protocol specification, [contracts/PROTOCOL.md](contracts/PROTOCOL.md): key and backup formats, every signed digest, the contract interfaces, the proof file and the browser API.

#### Website

- 13 pages and 32 documentation pages, in light and dark themes, from 320 px phones to 2560 px screens: Identity, Wallet, Vault, Scanner, Verify, Monitor, Token, Deploy, the docs and the legal pages.
- ML-DSA-44 key generation, encryption with a passphrase (PBKDF2 and AES-256-GCM), backup and signing in the browser. The key stays on the device, except as a backup file the user downloads.
- Connect Wallet signs in with Privy, by wallet only, and falls back to a list of browser wallets (EIP-1193 and EIP-6963).
- Robinhood Chain Testnet alongside mainnet, chosen under **Network** in the menu, on the deploy page or with `?network=testnet`.
- A read-only Scanner with share cards, proof verification on `/verify`, and `/deploy`, which shows the contracts' status and can deploy them from the visitor's wallet at their fixed addresses.
- An offline export (`npm run export`): every page in one HTML file, and as a folder and a zip.
- A link-preview image for each app page and for the docs, a sitemap, `security.txt`, and an IndexNow key with `npm run indexnow` to submit the sitemap.
- The [whitepaper](launch/whitepaper.pdf) and [one-pager](launch/one-pager.pdf) as PDFs with their HTML sources, and a 43-second [promo video](launch/promo.mp4).

#### Tests, CI and repository

- Contract tests: 78 protocol checks (`npm run test:contracts`), 46 adversarial checks from the internal review (`npm run test:adversarial`) and 147 cases of the Solidity verifier against `@noble/post-quantum` (`npm run test:mldsa`). The site has a link, anchor and metadata check (`npm run check`) and a browser smoke test of every page on a desktop and a phone (`npm run test:smoke`).
- CI on every push and pull request, and weekly: the site build, links and offline export; the browser smoke test; checks that the verifier generator and the pinned compiler reproduce the committed source and artifacts; and the contract and verifier tests. The site is published to GitHub Pages from CI only after the site, smoke and contract jobs pass.
- CodeQL scanning of the JavaScript and the workflows, an uptime and certificate check that runs about every hour and opens an issue when the site is down, monthly Dependabot updates (the Solidity compiler stays pinned) and a weekly refresh of the README's contributor list.
- The MIT license, [SECURITY.md](SECURITY.md) (private vulnerability reports), [CONTRIBUTING.md](CONTRIBUTING.md) and an audit-preparation package in [audit/README.md](audit/README.md).

### Changed

- The contract tests, the verifier test and `npm run chain` run on anvil, the local chain from [Foundry](https://github.com/foundry-rs/foundry), instead of Ganache. `scripts/anvil.mjs` starts anvil (Shanghai rules, chain ID 4663) and stops it at the end; each test run gets its own anvil on a free port. The tests and their checks are unchanged. Install Foundry with `curl -L https://foundry.paradigm.xyz | bash`, then `foundryup`; CI installs Foundry v1.5.1.
- The `ganache` development dependency is removed, and with it the packages Ganache bundled, which carried almost all of the repository's Dependabot alerts. None of them shipped with the site.

### Security

- One internal review (not an external audit) of the contracts before deployment found 1 medium, 2 low and 11 informational issues, and no critical or high ones. All were fixed or documented on December 10, 2026, before the contracts were deployed ([report](audit/internal-review.md)). The medium finding (M-01): the wallet's ECDSA key alone could replace or revoke its ML-DSA-44 identity; `rotate` and the signed `revoke` now need the current ML-DSA-44 key.

[Unreleased]: https://github.com/veriq-protocol/veriq-protocol/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/veriq-protocol/veriq-protocol/releases/tag/v1.0.0
