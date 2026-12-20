<p align="center">
  <a href="https://veriqprotocol.com"><img src=".github/assets/banner.jpg" alt="Veriq Protocol: a second, quantum-safe key for every wallet on Robinhood Chain" width="100%"></a>
</p>

<h3 align="center">Post-quantum security infrastructure for Robinhood Chain</h3>

<p align="center">
  <a href="https://veriqprotocol.com"><b>Website</b></a> ·
  <a href="https://veriqprotocol.com/docs/">Docs</a> ·
  <a href="https://veriqprotocol.com/docs/quickstart/">Quickstart</a> ·
  <a href="contracts/PROTOCOL.md">Protocol spec</a> ·
  <a href="launch/whitepaper.pdf">Whitepaper</a> ·
  <a href="CHANGELOG.md">Changelog</a> ·
  <a href="https://veriqprotocol.com/scanner/">Scan a wallet</a> ·
  <a href="https://veriqprotocol.com/deploy/">Contract status</a> ·
  <a href="https://x.com/veriqprotocol">X (@veriqprotocol)</a> ·
  <a href="https://t.me/veriqprotocolRH">Telegram</a>
</p>

<p align="center">
  <a href="https://github.com/veriq-protocol/veriq-protocol/actions/workflows/ci.yml"><img src="https://github.com/veriq-protocol/veriq-protocol/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/veriq-protocol/veriq-protocol/actions/workflows/uptime.yml"><img src="https://github.com/veriq-protocol/veriq-protocol/actions/workflows/uptime.yml/badge.svg" alt="Uptime"></a>
  <a href="https://github.com/veriq-protocol/veriq-protocol/actions/workflows/codeql.yml"><img src="https://github.com/veriq-protocol/veriq-protocol/actions/workflows/codeql.yml/badge.svg" alt="CodeQL"></a>
  <img src="https://img.shields.io/badge/signature-ML--DSA--44%20%C2%B7%20FIPS%20204-caeae7?labelColor=0f1a19" alt="ML-DSA-44, NIST FIPS 204">
  <img src="https://img.shields.io/badge/network-Robinhood%20Chain%20%C2%B7%204663-caeae7?labelColor=0f1a19" alt="Robinhood Chain, chain ID 4663">
  <img src="https://img.shields.io/badge/solidity-0.8.39-caeae7?labelColor=0f1a19" alt="Solidity 0.8.39">
  <img src="https://img.shields.io/badge/node-%E2%89%A520.19-caeae7?labelColor=0f1a19" alt="Node.js 20.19 or newer">
  <img src="https://img.shields.io/badge/contracts-live%20on%20mainnet%20%C2%B7%20unaudited-e0a84a?labelColor=0f1a19" alt="Contracts live on mainnet, unaudited">
</p>

---

Ordinary EVM wallets sign with **secp256k1 ECDSA**. A large enough quantum computer running Shor's algorithm could work out an ECDSA private key from its public key, and the public key of every account that has ever sent a transaction can be read back from its signatures.

**Veriq Protocol adds a second key next to your wallet: an ML-DSA-44 key (NIST FIPS 204).** Your browser generates it and keeps it encrypted. Four Solidity contracts on Robinhood Chain record that key and check its signatures **on-chain**, so you can:

- prove that a wallet holds a post-quantum key,
- send ETH and ERC-20 tokens only when that key signed the exact transfer, and
- keep funds in a vault that **only** the post-quantum key can withdraw, not even the wallet that deposited them.

The site is fully static: no server, no database, no API keys, no analytics of its own. Everything it shows comes from the public Robinhood Chain RPC, the Blockscout explorer and the contracts themselves.

<p align="center">
  <a href="https://veriqprotocol.com"><img src=".github/assets/hero.jpg" alt="Veriq Protocol homepage" width="100%"></a>
</p>

## Contents

- [Why Veriq](#why-veriq)
- [How it works](#how-it-works)
- [Products](#products)
  - [Identity](#veriq-identity)
  - [Wallet](#veriq-wallet)
  - [Vault](#veriq-vault)
  - [Scanner](#veriq-scanner)
  - [Verify, Monitor, Token and Docs](#verify-monitor-token-and-docs)
- [Protocol flows](#protocol-flows)
- [Cryptography](#cryptography)
- [Smart contracts](#smart-contracts)
- [Security model](#security-model)
- [Design and responsiveness](#design-and-responsiveness)
- [Tech stack](#tech-stack)
- [Getting started](#getting-started)
- [Configuration](#configuration)
- [Testing](#testing)
- [Offline HTML export](#offline-html-export)
- [Deployment: GitHub Pages and veriqprotocol.com](#deployment-github-pages-and-veriqprotocolcom)
- [Project structure](#project-structure)
- [Status and roadmap](#status-and-roadmap)
- [FAQ](#faq)
- [Contributors](#contributors)
- [Contributing](#contributing)
- [Disclaimer](#disclaimer)
- [License](#license)

## Why Veriq

Nobody knows when a quantum computer able to break elliptic-curve keys will exist. What is known is how large it would need to be, and when standards bodies want quantum-vulnerable signatures gone. These are the reference figures the site's [Monitor](https://veriqprotocol.com/monitor/) page shows. They are published estimates and proposed dates, not live measurements of any machine.

| Indicator | Figure | Source |
|---|---|---|
| Breaking a 256-bit elliptic curve (the problem behind ECDSA and Ed25519) | about **2,330 logical qubits** for Shor's algorithm | [Roetteler, Naehrig, Svore & Lauter, 2017](https://arxiv.org/abs/1706.06752) |
| Breaking RSA-2048 in under a week | **fewer than 1 million noisy qubits**, about 20× less than the 2019 estimate of 20 million | [Gidney, 2025](https://arxiv.org/abs/2505.15917) |
| First post-quantum standards | **August 2024**: FIPS 203 (ML-KEM), FIPS 204 (ML-DSA), FIPS 205 (SLH-DSA) | [NIST FIPS 204](https://csrc.nist.gov/pubs/fips/204/final) |
| Proposed transition dates | weakest quantum-vulnerable signatures **deprecated after 2030**, ECDSA and EdDSA **disallowed after 2035** | [NIST IR 8547, initial public draft](https://csrc.nist.gov/pubs/ir/8547/ipd) |

Wallets on Robinhood Chain still authorize everything with elliptic-curve keys, and that will not change overnight. Veriq does not replace your wallet. It adds post-quantum evidence **alongside** it today, so that ownership, transfers and custody can be tied to a key that stays secure against quantum attacks.

## How it works

```mermaid
flowchart LR
  subgraph Device["Your device"]
    direction TB
    UI["Veriq site<br/>static HTML and JavaScript"]
    KEY["ML-DSA-44 key<br/>encrypted in IndexedDB"]
    WAL["Browser wallet<br/>secp256k1 ECDSA, EIP-1193"]
  end
  subgraph Chain["Robinhood Chain, chain ID 4663"]
    direction TB
    REG["VeriqRegistry<br/>identities, proofs, attested transfers"]
    VAULT["VeriqVault<br/>post-quantum custody"]
    VER["MLDSA44Verifier<br/>FIPS 204 verification"]
  end
  PUB["Public RPC and Blockscout"]

  KEY -- "signs 32-byte digests" --> UI
  UI -- "asks to send transactions" --> WAL
  WAL -- "ECDSA-signed transactions" --> REG
  WAL -- "ECDSA-signed transactions" --> VAULT
  REG -- "verify()" --> VER
  VAULT -- "verify()" --> VER
  UI -- "reads state and events" --> PUB
```

1. **Your browser generates an ML-DSA-44 key.** A 32-byte random seed becomes a key pair. The seed is encrypted with your passphrase (PBKDF2 + AES-256-GCM) and stored in IndexedDB. It never leaves the device, except as a backup file you download yourself.
2. **The key signs a 32-byte digest** that names the chain, the contract and every field of the action (wallet, recipient, asset, amount, nonce, expiry). A signature for one action cannot be reused for another.
3. **Your normal wallet sends the transaction.** The ML-DSA-44 public key (1,312 bytes) and signature (2,420 bytes) travel as calldata.
4. **The contract verifies the signature on-chain** with `MLDSA44Verifier`, a Solidity implementation of FIPS 204 verification. If it does not verify, nothing happens.

The full specification (key format, backup format, every signed digest, contract interfaces, proof file and browser API) is in [`contracts/PROTOCOL.md`](contracts/PROTOCOL.md).

## Products

<p align="center">
  <img src=".github/assets/products.jpg" alt="Product explorer on the homepage" width="100%">
</p>

### Veriq Identity

<p align="center">
  <a href="https://veriqprotocol.com/identity/"><img src=".github/assets/identity.jpg" alt="Veriq Identity page" width="100%"></a>
</p>

Create a post-quantum identity and link it to your wallet.

- Generate an ML-DSA-44 key in the browser, protected by a passphrase.
- Lock, unlock and download an encrypted backup file. Restore it on another device.
- **Register** the key to your wallet on-chain: the registry checks an ML-DSA-44 signature over a binding digest before it records anything.
- **Publish proofs of possession**: short-lived signed statements, verified and stored on-chain, that anyone can check later.
- Replace or revoke the identity. Both need the current ML-DSA-44 key, so a stolen wallet key alone cannot swap it.

Your identity address looks like `veriq:v1:ml-dsa-44:<64 hex>`: the SHA-256 commitment of the public key, with a version and scheme prefix.

### Veriq Wallet

<p align="center">
  <a href="https://veriqprotocol.com/wallet/"><img src=".github/assets/wallet.jpg" alt="Veriq Wallet page" width="100%"></a>
</p>

Send ETH and ERC-20 tokens with a post-quantum signature attached.

- Your wallet authorizes the transaction with ECDSA as usual. Your ML-DSA-44 key attests to it.
- The registry moves the funds **only** if the ML-DSA-44 signature covers this exact recipient, asset, amount, nonce and expiry.
- Every attested transfer emits a `TransferAttested` event with the digest and signature, so anyone can check it again later.
- Shows your portfolio (ETH and tokens), your identity status and a receive address.

### Veriq Vault

<p align="center">
  <a href="https://veriqprotocol.com/vault/"><img src=".github/assets/vault.jpg" alt="Veriq Vault page in the dark theme, with the live vault contract" width="100%"></a>
</p>

Custody that only the post-quantum key can move.

- Anyone can deposit ETH or ERC-20 tokens into a vault, which is identified by the identity commitment.
- Withdrawals need an ML-DSA-44 signature over the withdraw digest. **The wallet that deposited cannot withdraw on its own.**
- Anyone may submit a signed withdrawal and pay the gas, so even a compromised ECDSA wallet cannot block or redirect it.
- Each withdrawal uses a per-identity nonce and an expiry of at most one day, so a signature cannot be replayed.
- **$VERIQ** can be deposited like any ERC-20 (the deposit form offers it on mainnet), and the **Bond** tab locks $VERIQ under your registered identity for 30 days to 2 years. After the unlock time only your ML-DSA-44 key releases it. A bond pays no yield; see [Token bond](#token-bond).

### Veriq Scanner

<p align="center">
  <a href="https://veriqprotocol.com/scanner/"><img src=".github/assets/scanner.jpg" alt="Veriq Scanner rating the live vault contract PQ Enforced" width="100%"></a>
</p>

A read-only quantum-exposure check for any address on Robinhood Chain. No wallet connection needed.

- Reads the address's type (account or contract), transaction history, ETH balance and ERC-20 balances.
- Classifies exposure: has the public key been revealed by a signed transaction? Is a Veriq identity registered? Are there published proofs or attested transfers?
- Produces a shareable scan card (PNG) and a link that opens the same scan.
- **Batch scan**: up to 20 addresses at once (one per line), with the same checks except the ERC-20 token list, and the results as CSV or JSON.
- **Watchlist**: up to 50 addresses per network, kept in this browser's local storage and never uploaded. **Check all** reads them again and lists what changed since the last check: a first signed transaction, new transactions, an identity registered, rotated or revoked, new attested transfers, a new protection level or balance.

### Veriq Agents

A launchpad for post-quantum agents ([/agents](https://veriqprotocol.com/agents/)). Each agent is an ML-DSA-44 key with a token, a picture and a public log:

- **Launch.** Make an encrypted agent key file in the browser (or open one), choose a name, a ticker, a profile and a picture from your gallery, set a creator tax, and add an optional first buy. The key signs the launch and the verifier checks it on-chain.
- **Token and pool.** 1,000,000,000 tokens, all in the agent's own Uniswap v4 pool, opened at launch against ETH. The launchpad holds the pool's liquidity and nothing can remove it: it is locked for good. Anyone can buy with ETH and sell back for ETH at any time, on the agent page, with the agent kit or through any Uniswap v4 router, and the pool always holds ETH for sellers. Because it is a Uniswap v4 pool, trackers of Uniswap v4 pools such as DexScreener can show it; the agent page links its chart. No Veriq fee, no owner, no mint after launch.
- **Creator tax.** 0% to 10% of every buy and sell, in ETH, fixed for good at launch (the launch buy pays none). The launchpad is the pool's hook, so every swap in the pool pays it, whichever app or router sends it. It collects apart from the pool's liquidity and goes only to the agent's fee recipient: a wallet, which collects it from the agent page, or the agent's own treasury in the Vault. The agent's key can name a new recipient, and the tax still waiting goes with it.
- **Picture.** PNG, JPEG or WebP, picked from the phone's gallery or the computer's files, cropped and shrunk in the browser to fit 12 KiB, and stored on-chain with the agent. Only the agent's key can change or remove it.
- **Log.** Every post, profile change, picture change, change of fee recipient and change of key carries a signature of the agent's key, checked on-chain. The agent page checks each signature again in the browser from the transaction that carried it.
- **Treasury.** The existing Vault, under the agent's identity: only the agent's key can pay it out.
- **Agent kit.** [`tools/agent-kit`](tools/agent-kit/README.md) runs an agent from a server or a scheduled job with the same key files: launch (with a tax and a picture), post, change the profile, the picture, the fee recipient or the key, collect the tax, fund and withdraw.

Names and tickers cannot spell "veriq", also not with spaces, punctuation or look-alikes, and an agent's token is never `$VERIQ`: `/check` tells them apart. Agents launched on version 2 of the launchpad keep their own curve; the site lists them, marked v2, and trades them as before. See [Agent launchpad](#agent-launchpad).

### Verify, Monitor, Token and Docs

<p align="center">
  <img src=".github/assets/pages.jpg" alt="Verify, Monitor, Token and Docs pages" width="100%">
</p>

| Page | What it does |
|---|---|
| [**/verify**](https://veriqprotocol.com/verify/) | Check a public proof file, a transaction hash or an address against the chain: commitment, signature, on-chain record and current registration |
| [**/monitor**](https://veriqprotocol.com/monitor/) | Reference indicators on quantum computing and the post-quantum transition, with sources, and a dated log of standards, policy and research changes (preprints marked) |
| [**/token**](https://veriqprotocol.com/token/) | The `$VERIQ` contract address on Robinhood Chain, the only place it is published, with "Copy address", a link to the explorer and a live check that the address holds a contract. Supply, decimals and the on-chain name are read from the contract when the page loads; no allocation has been published, and the page never shows placeholder numbers. "Add $VERIQ to wallet" (EIP-747) switches the wallet to Robinhood Chain first, adding it if needed, then adds the token with the symbol and decimals read from the contract; a section below lists the four details for adding it by hand. Also network details, "Add Robinhood Chain to wallet" and a link to holders and transfers on the explorer |
| [**/docs**](https://veriqprotocol.com/docs/) | 34 documentation pages: quickstart, architecture, identity, wallet, vault, scanner, verify, cryptography, contracts (with the token bond and the agent launchpad), integration guide, security model, threat model, glossary and FAQ. Searchable |
| [**/stats**](https://veriqprotocol.com/stats/) | Live counts for the registry and vault on the network you pick: registered wallets, key rotations, revocations, proofs, attested transfers, vault deposits and withdrawals, and the ETH the vault holds, with the latest events. Counted in the browser from the contracts' events (`eth_getLogs`) and state; there is no indexer |
| [**/integrity**](https://veriqprotocol.com/integrity/) | Verify this site: the commit the site was built from and the SHA-256 of every file it serves (`/integrity.json`). It can download every file again without the cache and compare, and shows the commands to rebuild the site and diff the list. Every script and stylesheet tag also carries a Subresource Integrity hash (`sha384`) |
| [**/start**](https://veriqprotocol.com/start/?network=testnet) | First steps on the testnet: a five-step checklist (create an identity, save the encrypted backup, register, send an attested transfer, make a small vault deposit) that ticks itself off from this browser and the testnet |
| [**/lab**](https://veriqprotocol.com/lab/) | Signature Lab: a throwaway ML-DSA-44 key made in the tab's memory signs any text, and the signature is checked in the browser and by the verifier contract with a free `eth_call`. Change one letter, flip one bit or swap the key, and both checks fail. Compares sizes with ECDSA; downloads and checks signed-message JSON |
| [**/backup**](https://veriqprotocol.com/backup/) | Test your backup: opens an encrypted identity backup in memory with its passphrase, rebuilds the key, checks it against the file and the registry, signs a test message and shows what the vault and the bond hold under that identity. Nothing is imported or saved; the key is zeroed after the test |
| [**/protection**](https://veriqprotocol.com/protection/) | Protection report: for any wallet, what its ECDSA key alone guards (ETH and `$VERIQ` at the address, and whether its public key is visible) beside what the vault and the bond hold under its ML-DSA-44 identity, with the next steps ticked from the same reads. Read-only; no prices, no totals |
| [**/deploy**](https://veriqprotocol.com/deploy/) | Deployment status of the contracts on the network you pick (the token bond on mainnet only; the agent launchpad on both, version 4 with its own salt so that its address carries its Uniswap v4 hook flags, and with its platform fee recipient), with their fixed addresses. On a network where they are missing, deploy them from your own wallet (see [Deploying the contracts](#deploying-the-contracts)) |
| [**/press**](https://veriqprotocol.com/press/) | Press kit: the logo as SVG and PNG, name and ticker, approved descriptions, the token and protocol contract addresses, the official links, what not to claim (no external audit, no affiliation) and the link-preview images |
| [**/roadmap**](https://veriqprotocol.com/roadmap/) | What has shipped, by date, each step with a public link that shows it (explorer, Sourcify, review report, deployment record), and what is still open, with no dates: an external audit, the token allocation and the operator details. No price targets, listings or partnerships |
| [**/changelog**](https://veriqprotocol.com/changelog/) | This `CHANGELOG.md`, rendered as a page by the build, with a table of contents per version |
| [**/security**](https://veriqprotocol.com/security/) | Where security stands: no external audit yet, the internal reviews and their findings, the test counts, no admin keys, how to report a vulnerability privately, the scope, and how visitors can keep themselves safe |
| [**/check**](https://veriqprotocol.com/check/) | Is it official? Paste a contract address, a link or an @handle: it says whether it is one of the official contracts, sites or accounts, flags look-alikes (an address that starts and ends like an official one, a domain one or two letters away, letters from another alphabet) and, for another token, reads its symbol and name from Robinhood Chain so a copy of the `$VERIQ` ticker is named as such. `?q=` fills it in |
| [**/badge**](https://veriqprotocol.com/badge/) | The **Verified with Veriq** badge (SVG, light and dark) for a wallet with a registered identity, linked to its scan. The page reads the registry and offers the HTML and Markdown code only for a registered wallet |
| **/privacy**, **/terms**, **/disclaimer** | Legal pages, with a table of contents that follows your reading position |

Every footer shows the `$VERIQ` contract address in full, with a copy button and a link to the Token page.

The homepage also explains the cryptography interactively: an exploded view of the protocol layers and a workbench that compares secp256k1, WOTS+, XMSS, ML-DSA and SLH-DSA.

<table>
  <tr>
    <td width="50%"><img src=".github/assets/architecture.jpg" alt="Protocol architecture explorer"></td>
    <td width="50%"><img src=".github/assets/workbench.jpg" alt="Cryptographic workbench"></td>
  </tr>
  <tr>
    <td align="center"><sub>Protocol architecture, layer by layer</sub></td>
    <td align="center"><sub>Cryptographic workbench</sub></td>
  </tr>
</table>

## Protocol flows

### Registering an identity

```mermaid
sequenceDiagram
  autonumber
  actor U as You
  participant B as Browser (Veriq site)
  participant W as Wallet (ECDSA)
  participant R as VeriqRegistry
  participant V as MLDSA44Verifier
  U->>B: Create identity and choose a passphrase
  B->>B: 32-byte seed to ML-DSA-44 key pair
  B->>B: Encrypt seed (PBKDF2 + AES-256-GCM), store in IndexedDB
  B->>R: Read the wallet's nonce
  B->>B: Binding digest = keccak256(TYPEHASH, chainId, registry, wallet, identity, nonce)
  B->>B: Sign the digest with ML-DSA-44
  B->>W: register(publicKey, signature)
  W->>R: Transaction signed with ECDSA
  R->>V: verify(publicKey, digest, signature)
  V-->>R: true
  R-->>U: IdentityRegistered(wallet, identity, previous)
```

### Withdrawing from the vault

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser (Veriq site)
  participant S as Any account (pays gas)
  participant VA as VeriqVault
  participant V as MLDSA44Verifier
  B->>B: Unlock the key with your passphrase
  B->>B: Sign the Withdraw digest (asset, to, amount, nonce, expiry)
  B->>S: withdraw(identity, asset, to, amount, expiresAt, publicKey, signature)
  S->>VA: Transaction
  VA->>VA: Check sha256(prefix and publicKey) equals identity
  VA->>V: verify(publicKey, digest, signature)
  V-->>VA: true
  VA->>VA: Increase the identity's nonce
  VA-->>B: Funds sent to the recipient, Withdrawn event
```

### What the key signs

Every signature covers `keccak256(abi.encode(TYPEHASH, chainId, contract, …fields))`:

| Kind | Fields | Used by |
|---|---|---|
| Binding | chainId, registry, wallet, identity, nonce | `VeriqRegistry.register` / `rotate` (signed by the new key) |
| Unbind | chainId, registry, wallet, identity, next, nonce, expiresAt | `VeriqRegistry.rotate` / `revoke` (signed by the current key) |
| Proof of possession | chainId, registry, wallet, identity, nonce, issuedAt, expiresAt | `VeriqRegistry.publishProof` |
| Attested transfer | chainId, registry, wallet, identity, asset, to, amount, nonce, expiresAt | `VeriqRegistry.transfer` / `transferToken` |
| Vault withdrawal | chainId, vault, identity, asset, to, amount, nonce, expiresAt | `VeriqVault.withdraw` |
| Bond release | chainId, bond, identity, id, to, expiresAt | `VeriqBond.release` |
| Agent launch | chainId, agents, creator, identity, keccak(name), keccak(symbol), keccak(profile), taxBps, feeTo, keccak(image) | `VeriqAgentsV4.launch`, `VeriqAgentsV3.launch` and `VeriqAgentsV2.launch` (signed by the agent's key; `creator` must send it). Version 1 signs the first seven fields only |
| Agent act | chainId, agents, agentId, identity, kind, keccak(data), nonce, expiresAt | `VeriqAgentsV4.act`, `VeriqAgentsV3.act` and `VeriqAgentsV2.act`: a post, a profile change, a change of key, of fee recipient or of picture |

`asset` is `address(0)` for ETH. An expiry may be at most one day after the block time when the transaction runs. Every accepted signature uses up its nonce and nonces only go up, so no signature works twice. The browser library computes the same digests as the contracts, and the test suite checks that they match.

## Cryptography

| Item | Value |
|---|---|
| Signature scheme | **ML-DSA-44** (NIST FIPS 204), pure mode, empty context |
| Library in the browser | [`@noble/post-quantum`](https://github.com/paulmillr/noble-post-quantum), bundled with esbuild |
| Seed | 32 random bytes from `crypto.getRandomValues` |
| Public key | 1,312 bytes |
| Signature | 2,420 bytes |
| Identity commitment | `SHA-256("veriq:v1:ml-dsa-44:" ‖ publicKey)`, 32 bytes |
| Identity address | `veriq:v1:ml-dsa-44:` + 64 lowercase hex characters |
| Key storage | IndexedDB `veriq-identity-v1`, store `encrypted-identities`, one entry per wallet |
| Key encryption | PBKDF2-SHA-256 (600,000 iterations, 16-byte salt) → AES-256-GCM. The additional data binds the wallet, identity, public key and creation time |
| On-chain verification | `MLDSA44Verifier`: FIPS 204 verification in Solidity. Returns `false` for a malformed key or signature |

Unlocking re-derives the key pair from the seed and checks that the public key and identity address match before anything is signed.

## Smart contracts

| Contract | Role | Address | Mainnet (4663) | Testnet (46630) |
|---|---|---|---|---|
| `MLDSA44Verifier` | ML-DSA-44 signature verification (FIPS 204) | `0xa11dc29f0ad03c5270ccdbd562b5fd950ea8a832` | [Deployed, verified](https://robinhoodchain.blockscout.com/address/0xa11dc29f0ad03c5270ccdbd562b5fd950ea8a832?tab=contract) | [Deployed, verified](https://explorer.testnet.chain.robinhood.com/address/0xa11dc29f0ad03c5270ccdbd562b5fd950ea8a832?tab=contract) |
| `VeriqRegistry` | Identities, proofs of possession, attested transfers | `0x0c66a3312d3db14fbffbd2d08f1a9cd487760e5a` | [Deployed, verified](https://robinhoodchain.blockscout.com/address/0x0c66a3312d3db14fbffbd2d08f1a9cd487760e5a?tab=contract) | [Deployed, verified](https://explorer.testnet.chain.robinhood.com/address/0x0c66a3312d3db14fbffbd2d08f1a9cd487760e5a?tab=contract) |
| `VeriqVault` | Deposits that only the ML-DSA-44 key can withdraw | `0x57f5601c7ebf1a6717e01179132fff7f057ef10b` | [Deployed, verified](https://robinhoodchain.blockscout.com/address/0x57f5601c7ebf1a6717e01179132fff7f057ef10b?tab=contract) | [Deployed, verified](https://explorer.testnet.chain.robinhood.com/address/0x57f5601c7ebf1a6717e01179132fff7f057ef10b?tab=contract) |
| `VeriqBond` | $VERIQ bonds that only the identity's ML-DSA-44 key releases | `0xd47baca8c25aead7aa2c232bf3c20384183d6bc0` | [Deployed, verified](https://repo.sourcify.dev/4663/0xd47baca8c25aead7aa2c232bf3c20384183d6bc0) | Mainnet only |
| `VeriqAgentsV4` | Post-quantum agents: launch, a Uniswap v4 pool per agent with locked liquidity, creator tax and a 1% platform fee on every swap, on-chain picture and signed log | Fixed by its init code, which includes the platform fee recipient: see [/deploy](https://veriqprotocol.com/deploy/) | Not deployed yet | Not deployed |
| `VeriqAgentsV3` | Version 3 of the agent launchpad: the same pools without the platform fee; its agents keep trading in them | `0xa0fe331db3eb28a951b4ae850e5890b0626b20cc` | [Deployed, verified](https://repo.sourcify.dev/4663/0xa0fe331db3eb28a951b4ae850e5890b0626b20cc) | Not deployed |
| `VeriqAgentsV2` | Version 2 of the agent launchpad: token curve, creator tax, on-chain picture and signed log; its agents keep trading on their curves | `0xa46806b383ec92cd7811b7aa9c0e0a5866a03fea` | [Deployed, verified](https://repo.sourcify.dev/4663/0xa46806b383ec92cd7811b7aa9c0e0a5866a03fea) | Not deployed |
| `VeriqAgents` | Version 1 of the agent launchpad, replaced by `VeriqAgentsV2`; stays on-chain, unused | `0x9b0ee4c09e0695e712011269a9fa4a6d6b4d8138` | [Deployed, verified](https://repo.sourcify.dev/4663/0x9b0ee4c09e0695e712011269a9fa4a6d6b4d8138) | Not deployed |

Both deployments (December 10, 2026), the token bond's mainnet deployment (December 14, 2026), the agent launchpad's mainnet deployments (December 20, 2026), their source verification, an end-to-end run of every write path on the testnet and read-only checks on mainnet are recorded in [contracts/DEPLOYMENTS.md](contracts/DEPLOYMENTS.md).

The addresses are fixed before deployment. The sources pin `pragma solidity 0.8.39` and `contracts/compile.mjs` pins the settings, so a rebuild gives the same bytecode and the same addresses. Every contract is created through the standard CREATE2 deployment proxy `0x4e59b44847b379578588920ca78fbf26c0b4956c` with the salt `keccak256("veriq-protocol/v1")`, so each address depends only on the bytecode. The build writes them to `src/lib/deployments.gen.json`. For source verification on an explorer, `contracts/out/<Contract>.input.json` holds the exact solc standard JSON input of each contract.

**No contract has an owner, an admin key or an upgrade path.** One contract takes a fee of its own: version 4 of the agent launchpad, 1% of every buy and sell of an agent's token, in ETH, which only its platform fee recipient, a wallet fixed in its code at deployment, can collect; that wallet can hand the role to another wallet and has no other power. (An agent's creator can also set a tax on trades of that agent's token; it goes to the agent's fee recipient, never to Veriq.)

Versions 3 and 4 of the agent launchpad are the contracts with a salt of their own: as a Uniswap v4 hook, each address must end in its hook flags (`0x20CC`), so the build (`scripts/build-core.mjs`) takes the first salt counting up from the project salt that gives such an address and writes it next to the init code. The address is still fixed by the proxy, the salt and the bytecode alone, and a rebuild finds the same salt.

### Token bond

`VeriqBond` (`contracts/src/VeriqBond.sol`) is a fourth contract, added on December 14, 2026. It locks $VERIQ (`0x66C090e327A147122B36A83F729c03E3418EFeaC`, fixed in its constructor) under the identity registered for the wallet that bonds, until a time between 1 and 730 days ahead, for at least one whole token per bond. After that time, an ML-DSA-44 signature from the identity's key over the bond number, the recipient and an expiry releases it, and any wallet can submit the release. Anyone can read `bondedOf(identity)` and `bondsOf(identity, start, count)`. It has no owner, admin, upgrade path, fee, yield or slashing.

It is deployed on Robinhood Chain mainnet only, because the token exists there only: [`0xd47baca8c25aead7aa2c232bf3c20384183d6bc0`](https://robinhoodchain.blockscout.com/address/0xd47baca8c25aead7aa2c232bf3c20384183d6bc0?tab=contract), the address the same proxy and salt give, deployed on December 14, 2026 and verified on [Sourcify](https://repo.sourcify.dev/4663/0xd47baca8c25aead7aa2c232bf3c20384183d6bc0) (creation and runtime code match). See [the record](contracts/DEPLOYMENTS.md#token-bond-on-robinhood-chain-4663). It has had an [internal review](audit/bond-review.md) and no external audit. `npm run test:bond` runs its 88 checks (`-- --real` with real signatures).

### Agent launchpad

`VeriqAgentsV4` (`contracts/src/VeriqAgentsV4.sol`) is version 4 of the launchpad, added on December 20, 2026: version 3, described below, with a platform fee. New agents launch on it once it is deployed, and on version 3 until then.

- **The platform fee.** `PLATFORM_FEE_BPS` is 100: 1% of every buy and sell after the launch, in ETH, on top of the creator tax, taken by the hook in all four swap modes, so a trade through any Uniswap v4 router pays it too. The launch buy pays neither. Each trade's cut is the creator tax plus 1%, taken as one amount and split: the platform's part rounded down, the creator tax the rest. A swap whose specified amount is ETH must fill in full, so a price limit can never leave a cut on ETH that was not swapped.
- **Held apart.** The fee is held in the pool manager as an ERC-6909 claim of the launchpad, like the creator tax, and counted in `platformFees`, apart from the pools' liquidity and every agent's tax. `PlatformFee(agentId, amount)` is logged with each trade, and `Trade.fee` stays the creator tax alone.
- **One recipient, fixed at deployment.** The constructor takes `(verifier, vault, poolManager, platformFeeTo)`, so the recipient is part of the init code and of the address; the build reads it from `site.config.json` (`platformFeeTo`). Only that wallet can call `collectPlatformFees`, which pays it everything waiting, and `offerPlatformFeeTo`; the role moves only when the wallet offered it calls `acceptPlatformFeeTo`. It cannot touch agents, pools, taxes, treasuries or tokens. The launchpad, the vault and the pool manager cannot hold the role (`BadFeeTo`).

It has had an [internal review](audit/agents-review.md#version-4) before its deployment: 4 low and 8 informational findings, each fixed, accepted or documented; next is an external audit. `npm run test:agents-v4` runs its 282 checks against the real Uniswap v4 pool manager code from mainnet (`-- --real`: 279 with real signatures). The Agents pages show the fee in every quote and have a panel where the recipient collects it and hands the role on.

`VeriqAgentsV3` (`contracts/src/VeriqAgentsV3.sol`) is version 3 of the launchpad, added on December 20, 2026. It keeps version 2's launch signature, name and ticker rules, signed acts, creator tax, fee recipient, picture and `AgentToken`, and changes the market: each agent's token trades in its own Uniswap v4 pool, in Robinhood Chain's Uniswap v4 pool manager (`0x8366a39CC670B4001A1121B8F6A443A643e40951`), and the launchpad is that pool's hook.

- **The pool.** Pool key (ETH, the agent token, fee 0, tick spacing 60, the launchpad as hook). The launch opens it at version 2's starting price (tick 207,240) and adds one position over ticks −887,220 to 207,240 that holds all but 21,584 base units of the supply. The position belongs to the launchpad and no function removes or changes it: the liquidity is locked for good.
- **The tax on every swap.** The hook takes the creator tax in ETH in each of Uniswap v4's four swap modes (exact ETH in, exact tokens out, exact tokens in, exact ETH out), so a swap through any router pays the same tax as the launchpad's own `buy` and `sell`. The tax is held in the pool manager as an ERC-6909 claim of the launchpad, counted per agent, until `collectFees` pays it out as in version 2.
- **Quotes.** `quoteBuy` and `quoteSell` simulate a trade in the pool and undo it (call them with `eth_call`); the site and the agent kit set their slippage limits from them. `poolKeyOf`, `poolIdOf` and `poolOf` read the pool. The pool id is the pair address that trackers of Uniswap v4 pools, such as DexScreener, use; each agent page links to it.
- **What it trusts beyond version 2.** Uniswap's pool manager holds every pool's ETH and tokens and the uncollected tax. Its owner can name a protocol fee controller, which can set a Uniswap protocol fee of at most 0.1% a swap on any pool; the launchpad cannot refuse it, and the tests check that trades, the tax and payouts still work with it. Anyone can add liquidity to an agent's pool (swaps that use it still pay the tax) or trade the token in another pool, which pays no creator tax.

Its constructor takes the verifier, the vault and the pool manager, and it is created through the same proxy with a salt of its own, so its address is `0xa0fe331db3eb28a951b4ae850e5890b0626b20cc` on mainnet (the testnet has the same pool manager code at the same address). It was deployed on Robinhood Chain mainnet on December 20, 2026, from [/deploy](https://veriqprotocol.com/deploy/), at [`0xa0fe331db3eb28a951b4ae850e5890b0626b20cc`](https://robinhoodchain.blockscout.com/address/0xa0fe331db3eb28a951b4ae850e5890b0626b20cc?tab=contract), and verified on [Sourcify](https://repo.sourcify.dev/4663/0xa0fe331db3eb28a951b4ae850e5890b0626b20cc) ([record](contracts/DEPLOYMENTS.md#agent-launchpad-version-3-on-robinhood-chain-4663)); new agents launch on it until version 4 is deployed, and its agents keep trading in their pools without the platform fee after that. It has had an [internal review](audit/agents-review.md#version-3) before its address was fixed; next is an external audit. `npm run test:agents-v3` runs its 197 checks against the real Uniswap v4 pool manager code from mainnet (`-- --real`: 194 with real signatures), and `npm run test:agent-kit -- --fork` deploys it on a local fork of Robinhood Chain mainnet, at its address, and trades in a real pool.

`VeriqAgentsV2` (`contracts/src/VeriqAgentsV2.sol`) is version 2 of the launchpad, added on December 20, 2026. Its agents keep their curves, and the site lists and trades them, marked v2. It keeps version 1's curve, `AgentToken` and signed log, described below, and adds:

- **A creator tax** of 0 to 1,000 basis points (0% to 10%), signed into the launch and fixed for good. A buy pays it out of the ETH sent, a sell out of the ETH the curve pays; the launch buy pays none. It is held per agent, apart from the curve, until `collectFees` pays it to the fee recipient: a wallet, which must call it itself, or the agent's treasury in `VeriqVault` (the zero address), which anyone can pay in.
- **A fee recipient** that the agent's key can change with a FEE_TO act; tax still waiting goes to the new one. The launchpad and the vault cannot be the recipient.
- **A picture**: PNG, JPEG or WebP, at most 12,288 bytes, checked by its first bytes (never SVG), stored as the code of a data contract, set at launch or with an IMAGE act, read with `imageOf`.

Its constructor takes the verifier and the vault, so its address is `0xa46806b383ec92cd7811b7aa9c0e0a5866a03fea` on mainnet and testnet. It was deployed on Robinhood Chain mainnet on December 20, 2026, from [/deploy](https://veriqprotocol.com/deploy/), at [`0xa46806b383ec92cd7811b7aa9c0e0a5866a03fea`](https://robinhoodchain.blockscout.com/address/0xa46806b383ec92cd7811b7aa9c0e0a5866a03fea?tab=contract), and verified on [Sourcify](https://repo.sourcify.dev/4663/0xa46806b383ec92cd7811b7aa9c0e0a5866a03fea) ([record](contracts/DEPLOYMENTS.md#agent-launchpad-version-2-on-robinhood-chain-4663)); new agents launched on it until version 3 was deployed the same evening. It has had an [internal review](audit/agents-review.md#version-2) before its address was fixed; next is an external audit. `npm run test:agents` runs its 303 checks (`-- --real`: 295 with real signatures).

`VeriqAgents` (`contracts/src/VeriqAgents.sol`, with `AgentToken`), version 1, is the fifth contract, added and deployed on December 20, 2026. It launches agents: an ML-DSA-44 key signs a `Veriq.AgentLaunch` digest naming the wallet that sends the launch, the name, the ticker and the profile, and the verifier checks it on-chain. The launch creates the agent's `AgentToken` with CREATE2 (1,000,000,000 tokens, 18 decimals, all held by the launchpad) and an optional first buy of at most 10% of the supply. Each token trades only against its own curve, `(1 ETH + E) × T ≥ K` with `K = 1 ETH × supply`, rounding in the curve's favour; selling needs no approval. `act` records a post (up to 1,000 bytes), a profile change (up to 512 bytes) or a change of key, each signed by the agent's current key over a `Veriq.AgentAct` digest with the agent's act counter and an expiry of at most one day; anyone can submit it. An identity belongs to one agent for good. There is no owner, admin, fee or upgrade path.

Its address is `0x9b0ee4c09e0695e712011269a9fa4a6d6b4d8138` on mainnet and testnet (constructor: the verifier). It was deployed on Robinhood Chain mainnet on December 20, 2026, from [/deploy](https://veriqprotocol.com/deploy/), at [`0x9b0ee4c09e0695e712011269a9fa4a6d6b4d8138`](https://robinhoodchain.blockscout.com/address/0x9b0ee4c09e0695e712011269a9fa4a6d6b4d8138?tab=contract), and verified on [Sourcify](https://repo.sourcify.dev/4663/0x9b0ee4c09e0695e712011269a9fa4a6d6b4d8138) ([record](contracts/DEPLOYMENTS.md#agent-launchpad-on-robinhood-chain-4663)). Version 2 replaces it on the site; it stays on-chain and cannot be changed or switched off. It has had an [internal review](audit/agents-review.md) before its address was fixed; next is an external audit. `npm run test:agents-v1` runs its 202 checks (`-- --real`: 197 with real signatures), `npm run test:agent-kit` runs the [agent kit](tools/agent-kit/README.md) end to end on a local chain, and `-- --fork` on a local fork of Robinhood Chain mainnet with the deployed verifier and vault.

### Compiler settings

| Contract | Compiler | Pipeline | Optimizer runs |
|---|---|---|---|
| `VeriqRegistry`, `VeriqVault`, `VeriqBond`, `VeriqAgents` (with `AgentToken`), `VeriqAgentsV2`, `VeriqAgentsV3`, `VeriqAgentsV4` | solc 0.8.39, EVM Shanghai | via-IR | 200 |
| `MLDSA44Verifier` | solc 0.8.39, EVM Shanghai | legacy | 1,000,000 |

The verifier's tables and unrolled Keccak are generated by `contracts/tools/gen-mldsa44.mjs`, which reproduces the source byte for byte. Runtime size: 14,787 bytes. The compiled artifacts are committed in `contracts/out/`.

### Gas

Measured once with the real verifier on a local chain. Each run signs with new random keys, so the figures move by a few thousand gas from run to run:

| Action | Gas |
|---|---|
| One ML-DSA-44 verification | about 4.19 million |
| `register` | 5,352,939 |
| `rotate` (two verifications) | 8,778,715 |
| `revoke` | 4,295,770 |
| `publishProof` | 4,518,552 |
| `transfer` / `transferToken` | 4,418,665 / 4,426,644 |
| `withdraw` (ETH / token) | 4,333,470 / 4,339,104 |
| `deposit` | 68,575 (first), about 34,000 after |
| Deploying all three contracts | about 6.07 million (verifier 3.23, registry 2.04, vault 0.80) |
| Agent `launch` / `act` post | about 5.04 million / 4.30 million |
| Agent `launch` with a 12 KiB picture | about 7.68 million |
| Agent `buy` / `sell` (no tax / taxed) | 78,722 / 70,680; 123,334 / 81,079 |
| Agent `collectFees` (to a wallet / to the treasury) | 42,427 / 90,381 |
| Deploying `VeriqAgents` / `VeriqAgentsV2` / `VeriqAgentsV3` | 2,585,636 / 3,443,706 / 4,820,480 |
| Version 3: `launch` (opens the pool) / `act` post | about 5.25 million / 4.30 million |
| Version 3: taxed `buy` / `sell` | 191,891 / 135,087 |
| Version 3: taxed swap through a Uniswap v4 router (buy / sell) | 152,548 / 134,406 |
| Version 3: `collectFees` (to a wallet / to the treasury) | 63,805 / 112,304 |
| Deploying `VeriqAgentsV4` | about 5.06 million |
| Version 4: taxed `buy` / `sell`, with the platform fee | 216,193 / 142,296 |
| Version 4: taxed swap through a Uniswap v4 router (buy / sell) | 160,304 / 141,916 |
| Version 4: `collectFees` (to a wallet / to the treasury) / `collectPlatformFees` | 67,623 / 117,371 / 61,361 |

At the 0.02 gwei Robinhood Chain charged on December 9, 2026, a registration costs about 0.00011 ETH. The chain also charges for posting calldata to its parent chain, so the wallet's estimate is somewhat higher.

### Deploying the contracts

<p align="center">
  <img src=".github/assets/deploy.jpg" alt="The /deploy page" width="100%">
</p>

The contracts are already live on Robinhood Chain and its testnet, so `/deploy` shows them as deployed there. These steps are for a local chain, or for another network that has the same deployment proxy.

1. Open [veriqprotocol.com/deploy/](https://veriqprotocol.com/deploy/) (or `/deploy` on a local build).
2. Pick the network. Start with **Testnet**: its ETH is free from the [faucet](https://faucet.testnet.chain.robinhood.com) and has no value.
3. Connect a wallet that holds a little ETH on that network.
4. Deploy the verifier first, then the registry and the vault. The agent launchpad needs the verifier and the vault (version 1 needed only the verifier), and versions 3 and 4 also the Uniswap v4 pool manager, which the page checks for; the token bond (mainnet only) needs the verifier and the registry.

Anyone can do this, and the result is the same whoever pays. The site checks `eth_getCode` at the fixed addresses and switches its on-chain features on by itself: nothing needs to be rebuilt. The addresses are the same on mainnet and on the testnet, because the deployment proxy at `0x4e59b448…4956c` exists on both, so a testnet run is a full rehearsal of the mainnet deployment. Deploying the verifier used 3,230,350 gas, the registry 2,035,538 and the vault 801,287, the same on both networks. On mainnet the three together cost 0.00012474 ETH. Both deployments went through this proxy with the same init code; see [contracts/DEPLOYMENTS.md](contracts/DEPLOYMENTS.md).

## Security model

**What stays on your device.** The ML-DSA-44 seed, encrypted with your passphrase. The site never sends it anywhere. There is no Veriq server to send it to.

**What is public.** Everything on the chain: your wallet address, your ML-DSA-44 public key and identity commitment, every proof, attested transfer and vault movement.

**What Veriq protects against.** If an attacker someday derives your ECDSA private key, they still cannot:

- withdraw from your Veriq Vault, because that needs the ML-DSA-44 key;
- make an attested transfer or publish a proof in your name, because those need the ML-DSA-44 key too;
- replace or remove your registered identity, because every change needs the current ML-DSA-44 key. Your key, in turn, can remove the registration from any account if you stop trusting the wallet.

**What it does not protect against.**

- Funds held directly in your ECDSA wallet. Only funds in the vault are held by the post-quantum key alone.
- Losing both your passphrase and your backup file. Nobody can recover the key for you, and the wallet's registered identity can then never be changed or removed. Your vault is not affected by the registry, but its funds need that key too.
- Malware or a malicious browser extension on your device while the key is unlocked.
- Bugs in the contracts or the site. **The contracts have not had an external audit.** The verifier, registry and vault had one internal review before deployment, which found no critical or high-severity issues; its fixes are in the current contracts ([report](audit/internal-review.md)). `VeriqBond` had its own ([report](audit/bond-review.md)). A full internal review of the contracts, the site, the build and the live site on December 18, 2026 found nothing above informational in the contracts ([report](audit/full-review.md)). None of these is an external audit. Keep vault amounts small.

**Signing in with Privy.** Connecting goes through [Privy](https://www.privy.io/), with a wallet you already have; sign-in is by wallet only. The wallet keeps its own key and Privy only checks a sign-in message. The ML-DSA-44 key is generated and kept on your device as before, and the vault still needs it.

**Privacy.** The site adds no analytics or tracking of its own. It talks to the public Robinhood Chain RPC, the Blockscout explorer API and your wallet. Privy's sign-in code (served from this site) loads only when you choose **Connect Wallet** or when a page restores an earlier Privy session. It then contacts Privy, sends Privy's own usage events and error reports, and loads wallet names and logos from WalletConnect. Privy keeps a sign-in account that holds your wallet address. The [privacy page](https://veriqprotocol.com/privacy/) lists every request and what is stored in your browser.

The full threat model and implementation limitations are in the docs: [Security model](https://veriqprotocol.com/docs/security/), [Threat model](https://veriqprotocol.com/docs/security/threat-model/), [Limitations](https://veriqprotocol.com/docs/security/limitations/).

## Design and responsiveness

<p align="center">
  <img src=".github/assets/mobile.jpg" alt="Veriq on phones: home, identity, scanner, wallet and the menu" width="100%">
</p>

The layout was checked by hand from **320 px phones to 2560 px screens**, in portrait and landscape, in light and dark themes. The automated smoke test (`scripts/e2e/smoke.cjs`, `npm run test:smoke`) opens every page in at least two viewports, 1280 × 800 and 390 × 844, opens and closes the navigation menu, and fails on horizontal overflow, page errors, files that do not load or a menu that does not open.

<p align="center">
  <img src=".github/assets/themes.jpg" alt="The Identity page in the light and dark theme" width="100%">
</p>

- **Light and dark themes**, following the system setting, with a toggle in the header. The colours come from `site.config.json`.
- **3D figures** on every app page, drawn by `public/js/scene3d.js` at the screen's full pixel density. On a device that cannot keep up, they lower the density and frame rate by themselves.
- **A looping 3D video** behind the homepage hero (WebM and MP4, 720p on small screens). It loads only when visible, pauses when off-screen, and is replaced by a still image when the system asks for reduced motion or the browser asks to save data.
- **Reduced motion** is respected everywhere: figures are drawn once, page transitions are instant, smooth scrolling is off.
- **Accessible by default**: semantic HTML, visible focus rings, keyboard navigation, labelled controls.
- **Lighthouse** (13.8, December 10, 2026, on a local build): accessibility, best practices and SEO score 100 on the home page, every app page, a legal page and the documentation pages tested; performance scores 91 to 100 on a simulated mid-range phone and 100 on desktop.
- **Typography**: IBM Plex Mono and Archivo, self-hosted (SIL Open Font License). No external font requests.

## Tech stack

| Layer | Technology |
|---|---|
| Site | Static HTML, CSS and vanilla JavaScript. The one framework is React inside Privy's sign-in, loaded only when you connect |
| Build | A small Node.js build script (`build.mjs`): templates, front matter, theme, sitemap |
| Post-quantum crypto | [`@noble/post-quantum`](https://github.com/paulmillr/noble-post-quantum) (ML-DSA-44), bundled by [esbuild](https://esbuild.github.io/) |
| Browser crypto | Web Crypto API: PBKDF2, AES-256-GCM, SHA-256 |
| Smart contracts | Solidity 0.8.39 compiled with [solc-js](https://github.com/ethereum/solc-js) |
| Local chain and tests | [anvil](https://github.com/foundry-rs/foundry), Foundry's local Ethereum node |
| End-to-end tests | [Playwright](https://playwright.dev/) |
| Sign-in and wallets | [Privy](https://www.privy.io/) ([`@privy-io/react-auth`](https://www.npmjs.com/package/@privy-io/react-auth)): sign-in with a wallet you already have, wallets only. Plain EIP-1193 / EIP-6963 wallet list as the fallback |
| Network | Robinhood Chain (chain ID 4663) and Robinhood Chain Testnet (46630), public RPC and Blockscout |
| Hosting | GitHub Pages, deployed by GitHub Actions |

## Getting started

You need **Node.js 20.19 or newer** (the ML-DSA library needs it). CI and the deploy use Node.js 22, which `.nvmrc` names.

The contract tests and `npm run chain` also need **anvil**, the local chain from [Foundry](https://github.com/foundry-rs/foundry). Building and serving the site do not. Install Foundry with its official installer, then run `foundryup`, which installs `forge`, `cast`, `anvil` and `chisel`:

```bash
curl -L https://foundry.paradigm.xyz | bash
```

```bash
foundryup
```

The scripts run `anvil` from your `PATH`; set `ANVIL` to the path of the binary to use another one. CI uses Foundry v1.5.1.

```bash
git clone https://github.com/veriq-protocol/veriq-protocol.git
```

```bash
cd veriq-protocol
```

```bash
npm install
```

```bash
npm run dev
```

This builds the site into `dist/` and serves it at http://localhost:4173.

| Command | What it does |
|---|---|
| `npm run dev` | Build, then serve `dist/` at http://localhost:4173 |
| `npm run build` | Build only |
| `npm start` | Serve an existing `dist/` |
| `npm run export` | Build, then write the offline HTML files to `export/` |
| `npm run contracts` | Compile `contracts/src` into `contracts/out/` |
| `npm test` | `test:contracts`, `test:adversarial`, `test:bond`, `test:agents-v4`, `test:agents-v3`, `test:agents`, then `test:agents-v1` |
| `npm run test:contracts` | Protocol tests on a local anvil chain |
| `npm run test:adversarial` | Attack and edge-case tests from the internal review |
| `npm run test:bond` | Token bond tests |
| `npm run test:agents-v4` | Agent launchpad tests for version 4, against the Uniswap v4 pool manager's code from mainnet |
| `npm run test:agents-v3` | Agent launchpad tests for version 3, against the Uniswap v4 pool manager's code from mainnet |
| `npm run test:agents` | Agent launchpad tests for version 2, as deployed |
| `npm run test:agents-v1` | Agent launchpad tests for version 1, as deployed |
| `npm run test:agent-kit` | The agent kit end to end on a local chain (`-- --fork`: on a local fork of Robinhood Chain mainnet) |
| `npm run e2e:agents` | The Agents pages in a browser against `npm run chain` (build with `node build.mjs --no-privy` first; set `VERIQ_PLATFORM_FEE_TO` to test account 3, `0x90F79bf6EB2c4f870365E785982E1f101E93b906`, for both, so the test can collect the platform fee and hand the role on) |
| `npm run e2e:deploy` | The Deploy page in a browser against `npm run chain -- --no-deploy`: deploys every contract from the page |
| `npm run agent` | The [agent kit](tools/agent-kit/README.md) (`npm run agent -- help`) |
| `npm run test:mldsa` | Solidity verifier against `@noble/post-quantum` |
| `npm run chain` | Local chain with the contracts deployed |

`npm install` is needed once, for the build tools: esbuild bundles the ML-DSA-44 library into `dist/js/veriq-core.js` and Privy's sign-in into `dist/js/privy/`, and solc compiles the contracts. The built site is plain static files, with no server of its own.

### Wallets

**Connect Wallet** opens Privy's sign-in. People pick a wallet they already have (MetaMask, Rabby, Coinbase Wallet, phone wallets through WalletConnect); sign-in is by wallet only. The site uses the wallet that signed in, through the same EIP-1193 interface as any browser wallet, and a session is restored on the next visit until the person disconnects.

Privy's code (about 3 MB, split into chunks) is only downloaded when someone presses **Connect Wallet**, or when a page restores an earlier Privy session. If it cannot load, for example behind a strict content blocker, the site falls back to its own list of browser wallets. That list is also what the offline export and pages opened from `file://` use, because Privy needs `https://` or `localhost`. Without Privy, any browser wallet that supports EIP-1193 works; wallets that announce themselves through EIP-6963 are listed by name, and on a phone without a wallet extension the menu opens the site inside the MetaMask or Coinbase Wallet app.

When the wallet is on another network, the site asks it to switch to Robinhood Chain, and to add the network first if the wallet does not know it.

## Configuration

Everything brand-, network- and theme-specific lives in [`site.config.json`](site.config.json). Edit it, then rebuild.

| Field | Used for |
|---|---|
| `brand`, `short`, `handle` | Full name (titles, headings, footer), short name ("Veriq Identity") and the lowercase terminal handle (`veriq@security:~$`) |
| `tagline` | The line under the brand name |
| `chain`, `chainUrl`, `chainOwner` | The chain's name in the copy, the footer link and the trademark line |
| `chainLogo`, `chainLogoDark` | Optional logo before "Built on …", placed in `public/brand/` |
| `evm` | The main network: `name`, `chainId`, `rpc`, `explorer`, `currency` |
| `testnet` | Optional second network with the same fields plus `faucet`: Robinhood Chain Testnet (chain ID 46630) by default. Visitors switch to it under **Network** in the menu, on the deploy page or with `?network=testnet`; a **Testnet** badge shows in the header while it is on. Remove the field to hide the switch |
| `url` | The public address (`https://veriqprotocol.com`). Makes share links and preview images absolute and adds `og:url`, canonical links, `sitemap.xml` and the GitHub Pages `CNAME` file |
| `privy` | Sign-in: `appId` from the [Privy dashboard](https://dashboard.privy.io/) (25 characters, checked by the build), an optional `clientId`, and `loginMethods`. This site sets `["wallet"]`, so sign-in is by wallet only; an empty list uses the dashboard's settings. With an empty `appId`, Connect Wallet shows the plain browser-wallet list |
| `x` | X profile URL, set to `https://x.com/veriqprotocol`. It adds the X button in the header and menu, an X contact on the legal pages, `twitter:site` and the `sameAs` link in the structured data. When empty, the X button shows "coming soon" |
| `telegram` | Telegram group link, set to `https://t.me/veriqprotocolRH` (the build only accepts `https://t.me/<name>`). It adds the Telegram button in the header and menu, beside X in the home footer, a Telegram row in the official links on `/press`, a Telegram contact on the legal pages and the `sameAs` link in the structured data. When empty, none of these appear |
| `ca` | Token contract address for the hero and the Token page. When empty, both say it is not published yet |
| `platformFeeTo` | The platform fee recipient of the agent launchpad's version 4: a public wallet address, written into the launchpad's init code and so into its address. The build stops if it is missing or not an address; `VERIQ_PLATFORM_FEE_TO` overrides it for local tests |
| `token` | Token page data: `name`, `ticker`, `supply`, `decimals`, `buyUrl`, `chartUrl` and `allocation` entries `{ "label": "Community", "percent": 40, "note": "optional" }`. The build warns when allocations do not add up to 100. Empty fields show "To be announced" |
| `legal` | `entity`, `email` and `jurisdiction` for the Privacy, Terms and Disclaimer pages. Empty fields are fine: with `repo` set, the pages then say the site is run by "the maintainers of the open-source Veriq Protocol project" and give the X profile (when `x` is set), the Telegram group (when `telegram` is set), the GitHub issue tracker and the private vulnerability form as contacts (without `repo`, "the operators of Veriq Protocol" and the X profile and Telegram group, if any), and leave out the governing-law clause |
| `theme` | Light and dark colours: `page`, `surface`, `ink`, `muted`, `border` and `signal`. Written to `css/theme.css` |
| `year` | Copyright year in the footer |

### Brand assets

| File | Used for |
|---|---|
| `public/brand/logo-mark.svg` | Logo and favicon |
| `public/brand/app-icon.svg` | Edge-to-edge mark for home-screen icons |
| `public/brand/og.png` | Link-preview image (1200×630) for the home page, the legal pages and the 404 page |
| `public/brand/og/<page>.png`, `og/alt.json` | A preview for each app page (Identity, Wallet, Vault, Scanner, Verify, Monitor, Token, Deploy) and one for all documentation pages, with their alt text. The build picks the file that matches the first part of a page's address |
| `public/brand/badge/verified-dark.svg`, `verified-light.svg` | The **Verified with Veriq** badge (196 × 36), made on `/badge` and embedded by others with a link to the wallet's scan |
| `public/brand/apple-touch-icon.png`, `icon-512.png` | App icons |
| `public/brand/hero-loop.webm`, `hero-loop.mp4` | 1920×1080 hero video for desktop |
| `public/brand/hero-loop-720.mp4` | 1280×720 hero video for screens up to 900 px wide |
| `public/brand/hero-poster.jpg` | First frame, shown until the video plays |

The link-preview images and app icons are drawn by `node build.mjs && node scripts/og-image.mjs` (needs Playwright) with the site's own fonts and 3D figures. Run it again after changing the logo, brand or colours, then build again. Each page's title, line of text and figure are listed in `PAGES` at the top of the script.

The [whitepaper](launch/whitepaper.pdf) and [one-pager](launch/one-pager.pdf) are written in HTML in `launch/` and rendered to A4 PDF by `node scripts/launch-pdf.mjs` (needs Playwright), with the same fonts and no network access. Edit the HTML, run the script again and commit both files. They are not part of the website build. Both were written on December 12, 2026, before the token bond (`VeriqBond`) was added, so they describe three contracts.

The [promo video](launch/promo.mp4) (43 seconds, 1920×1080, no audio) is `launch/promo.html` rendered frame by frame by `node build.mjs && node scripts/launch-video.mjs` (needs Playwright and ffmpeg). The script first screenshots the built site, then draws every frame with the site's own fonts and 3D figures. Its only network request is the Scanner's read of the public RPC.

## Testing

| Command | Checks |
|---|---|
| `npm run test:contracts` | **78 checks** on a local anvil chain that the test starts and stops: registration, replacement with the previous key's approval, revocation signed by the key, proofs, attested ETH and ERC-20 transfers, vault deposits and withdrawals, nonces, expiry and replay. Also checks that the browser library computes the same digests as the contracts. Add `-- --real` to use the real verifier instead of a test stand-in |
| `npm run test:adversarial` | **46 checks** from the [internal review](audit/internal-review.md) (not an external audit): hostile receivers and tokens (reentrant, fee-on-transfer, no-return, rebasing, hooks), replays across functions, chains and contracts, identity takeover attempts with the wallet key alone, nonce and gas griefing, and malformed verifier input. `-- --real` signs every registry and vault test with real ML-DSA-44 keys (under a minute) |
| `npm run test:mldsa` | The Solidity verifier against `@noble/post-quantum` on **147 cases**: valid signatures for random keys and message lengths, flipped bytes, wrong lengths, malformed hints and the z bound. Takes under a minute. Set `MLDSA_SEED` to repeat a run |
| `npm run test:acvp` | The Solidity verifier against **NIST's ACVP test vectors** for ML-DSA-44 (FIPS 204 sigVer and sigGen, [ACVP-Server](https://github.com/usnistgov/ACVP-Server) v1.1.0.44, pinned in `contracts/test/vectors/`): **135 cases**, each against NIST's expected result. sigVer cases are valid signatures and signatures with a modified message, z, hint or commitment; sigGen cases are signatures NIST's reference produced. The cases with pure ML-DSA and an empty context also run on the verifier exactly as deployed; contexts, pre-hash and the internal interface run on a test build of the same source that takes M' whole (two lines differ). The 45 cases that supply mu directly are not run: the verifier always computes mu itself. Takes seconds |
| `npm run check` | After a build: every internal link, script, image and `#anchor` in `dist/` resolves, no template text is left, every page has a title, description, canonical link and preview image, and `sitemap.xml` matches the pages |
| `npm run test:smoke` | After a build: opens all pages in Chromium on a desktop (light theme) and a phone (dark theme), with requests to other sites blocked, and opens and closes the navigation menu on both. Fails on an uncaught error, a file that does not load, a page wider than the screen or a menu that does not open. Needs Playwright (`npm i --no-save playwright && npx playwright install chromium`) |
| `npm run chain` | A local anvil chain on port 8545 (chain ID 4663) with the contracts at their real addresses and six funded test accounts (anvil's default accounts). Set `evm.rpc` to `http://127.0.0.1:8545` to use it. `--fast-verifier` installs a verifier that accepts everything, for quick UI work. `--no-deploy` installs only the deployment proxy, to try `/deploy` |

The contract tests, the verifier test and `npm run chain` run on anvil (see [Getting started](#getting-started)). Each test run starts its own anvil on a free port (`ANVIL_PORT` picks one) and stops it at the end; `scripts/anvil.mjs` starts it and fails with install instructions when anvil is missing.

The [CI](.github/workflows/ci.yml) workflow runs every command in this table except `npm run chain`, `npm run agent`, `npm run e2e:agents` and `npm run e2e:deploy` on every push and pull request, and weekly; of the `-- --real` options it runs `npm run test:bond -- --real`, `npm run test:agents-v4 -- --real`, `npm run test:agents-v3 -- --real`, `npm run test:agents -- --real` and `npm run test:agents-v1 -- --real`. It also checks that `contracts/tools/gen-mldsa44.mjs` and the pinned compiler reproduce the committed verifier source and `contracts/out/` byte for byte, and that the offline export builds. The [CodeQL](.github/workflows/codeql.yml) workflow scans the JavaScript and the workflow files for security problems on pushes to `main`, on pull requests to `main` and weekly; its results are under **Security → Code scanning**.

`scripts/e2e/harness.cjs` provides Playwright helpers for end-to-end tests against the local chain: it routes the public RPC to the local node and announces a test wallet through EIP-6963. The full identity flow (create, lock and unlock, register, publish a proof, verify it, reject a tampered one) has been run end to end with it, and so has key management with the real verifier: register, revoke with the key, register again, replace the key from a second device with the previous key's approval, and revoke with the new key.

## Offline HTML export

```bash
npm run export
```

| Output in `export/` | What it is |
|---|---|
| `veriq-protocol.html` | **Every page in one file**, with CSS, fonts, logo and scripts inside. Works on phones: send it, download it and open it. Every link and the Back button work inside the file |
| `veriq-protocol-html/` | Every page as a plain `.html` file with relative links. Double-click `index.html` on a computer, or upload the folder to any host |
| `veriq-protocol-html.zip` | The same folder, zipped |

The export is built without Privy (`node build.mjs --no-privy`), because Privy only runs on `https://` or `localhost`; its Connect Wallet button lists browser wallets instead, and its privacy page says so. Wallet extensions do not run on `file://` pages in most browsers either. To connect a wallet, serve the site over HTTP or HTTPS. `npm run export` leaves the Privy-free build in `dist/`, so run `npm run build` again before serving the full site.

## Deployment: GitHub Pages and veriqprotocol.com

The site deploys itself. On every push to `main`, the [CI](.github/workflows/ci.yml) workflow runs the site checks, the browser smoke test and the contract tests. Only when all of them pass does it build `dist/` and publish it to GitHub Pages, so a failing check never reaches the live site. To publish again by hand, run the CI workflow on `main` from the Actions tab: it runs every check before it publishes.

### 1. Turn on GitHub Pages

In the repository, open **Settings → Pages**:

1. **Source**: GitHub Actions.
2. **Custom domain**: `veriqprotocol.com`, then **Save**.
3. When the DNS check passes, tick **Enforce HTTPS**.

### 2. Add the DNS records

At the registrar or DNS provider for `veriqprotocol.com`, add these records. Remove any other `A`, `AAAA` or `CNAME` records on `@` and `www` first, such as a registrar's parking page.

| Type | Name (host) | Value |
|---|---|---|
| `A` | `@` | `185.199.108.153` |
| `A` | `@` | `185.199.109.153` |
| `A` | `@` | `185.199.110.153` |
| `A` | `@` | `185.199.111.153` |
| `AAAA` | `@` | `2606:50c0:8000::153` |
| `AAAA` | `@` | `2606:50c0:8001::153` |
| `AAAA` | `@` | `2606:50c0:8002::153` |
| `AAAA` | `@` | `2606:50c0:8003::153` |
| `CNAME` | `www` | `veriq-protocol.github.io` |

With these records, both `veriqprotocol.com` and `www.veriqprotocol.com` serve the site, and `www` redirects to the apex. DNS changes can take from a few minutes to 24 hours to spread. GitHub issues the HTTPS certificate once they have.

To check the records from a terminal:

```bash
dig veriqprotocol.com +noall +answer
```

```bash
dig www.veriqprotocol.com +noall +answer
```

**Recommended: verify the domain.** In your GitHub account settings, under **Pages → Add a domain**, GitHub gives you a `TXT` record to add. Verifying stops anyone else from pointing a GitHub Pages site at `veriqprotocol.com` or its subdomains.

### 3. Allow the domain in Privy

In the [Privy dashboard](https://dashboard.privy.io/), open the app, then **Configuration → App settings → Domains**, and add `https://veriqprotocol.com` and `https://www.veriqprotocol.com`. Once domains are listed, Privy refuses sign-in from pages on any other origin, so also add `http://localhost:4173` if you test locally with the same app, or use a separate Privy app for development.

### 4. Uptime and certificate check

The [Uptime](.github/workflows/uptime.yml) workflow runs `scripts/uptime.mjs` about every hour (GitHub may delay or skip scheduled runs). It checks that every page in the sitemap returns 200 with the site's HTML, that `robots.txt`, `favicon.ico`, the web manifest, the preview image and `site.js` load, that an unknown address returns 404, that `http://` and `www` redirect to `https://veriqprotocol.com`, and that the TLS certificate is trusted, covers the domain and has at least 14 days left. Each request is tried up to three times, five and then ten seconds apart, before it counts as failed; an answer with a 5xx status is tried again the same way, as GitHub Pages sometimes answers one request with a passing 503.

When a check fails, the run fails and an issue labelled `uptime` is opened with the report, which notifies everyone who watches the repository. (For a scheduled run, GitHub emails the failed run only to the account that last changed its schedule.) While it stays open, a comment is added only when the set of failing checks changes. The workflow closes the issue once every check passes again. Run the same check from a terminal with `node scripts/uptime.mjs`.

GitHub pauses scheduled workflows in a public repository after 60 days without activity. If that happens, turn it back on under **Actions → Uptime → Enable workflow**.

### 5. Search engines

The site is registered in Google Search Console and Bing Webmaster Tools, both reading `https://veriqprotocol.com/sitemap.xml`. Bing, Yandex, Seznam, Naver and other engines that take [IndexNow](https://www.indexnow.org/) can also be told about changed pages straight away. The key is the file `public/<key>.txt`, whose content is the key; the build copies it to the site root, which proves that the request comes from whoever controls the site. The key is public by design and only lets someone ask for this site's pages to be crawled again.

After a deploy that changed pages, run `npm run indexnow` to submit every URL in the live sitemap, or `npm run indexnow -- <url> ...` for chosen pages. It checks that the key file is live first; `-- --dry-run` prints the request without sending it. There is no need to run it for every commit.

### Other hosts

`dist/` is a plain static folder, so any static host works as well (Vercel, Netlify, Cloudflare Pages, S3, nginx). Pages use clean URLs: `/identity` resolves to `/identity/index.html`. The build also writes `404.html`, `robots.txt`, `site.webmanifest`, `sitemap.xml`, `CNAME` and `.nojekyll`. Hosts other than GitHub Pages ignore the last two.

## Project structure

```
.github/
  workflows/ci.yml        tests: site, links, every page in a browser, contracts; then deploys main to Pages
  workflows/contributors.yml  refreshes the contributor list in this README
  workflows/uptime.yml    check of the live site and its certificate, about every hour
  workflows/codeql.yml    CodeQL code scanning of the JavaScript and the workflows
  dependabot.yml          monthly dependency update pull requests
  ISSUE_TEMPLATE/config.yml  sends security reports to the private advisory form
  pull_request_template.md   what changed and how it was tested
  assets/                 images used in this README
audit/
  README.md               audit-preparation package: scope, build, tests, known issues
  internal-review.md      internal review of the verifier, registry and vault (not an external audit)
  bond-review.md          internal review of VeriqBond
  agents-review.md        internal review of VeriqAgents, VeriqAgentsV2, VeriqAgentsV3, VeriqAgentsV4 and the Agents pages
  tools-review.md         internal review of the post-quantum browser tools
  full-review.md          full internal review of contracts, site, build and live site (2026-12-18)
launch/
  whitepaper.html, .pdf   whitepaper: HTML source and the rendered PDF
  one-pager.html, .pdf    one-page summary
  print.css, assets/      shared print styles and cover art
  promo.html, .mp4        promo video: HTML source and the rendered MP4
contracts/
  src/                    MLDSA44Verifier, VeriqRegistry, VeriqVault, VeriqBond, VeriqAgents, VeriqAgentsV2, VeriqAgentsV3, VeriqAgentsV4 (+ interface)
  out/                    compiled artifacts (ABI + bytecode) and the solc input used to verify source
  test/                   protocol, adversarial, bond, agents and verifier tests, chain.mjs (local anvil chain),
                          *.sol.txt test contracts (mock verifier, hostile tokens and receivers)
  tools/gen-mldsa44.mjs   generates the verifier's tables and Keccak
  compile.mjs             compiles src/ into out/
  PROTOCOL.md             protocol specification
  DEPLOYMENTS.md          where the contracts are deployed, with checks
public/
  brand/                  logo, icons, preview images (og.png, og/), hero video
  css/                    stylesheets
  fonts/                  IBM Plex Mono and Archivo (SIL Open Font License)
  js/site.js              header, theme, wallet connection (Privy or browser wallets), RPC helpers
  js/scene3d.js           3D figures
  js/<page>.js            page scripts
  .well-known/security.txt  security contact (RFC 9116)
  favicon.ico             16, 32 and 48 px icon for browsers that do not use the SVG
scripts/
  build-core.mjs          bundles core.js and computes the contract addresses
  dev-chain.mjs           local chain with the contracts deployed
  anvil.mjs               starts and stops anvil for the tests and dev-chain.mjs
  serve.mjs               local static server
  export.mjs              offline folder, zip and single file
  app-shell.js, app-frame.js  router and page-frame script of the single-file export
  og-image.mjs            link-preview images and app icons
  uptime.mjs              checks the live site: pages, redirects, 404, certificate
  indexnow.mjs            tells IndexNow search engines (Bing and others) about the pages
  launch-pdf.mjs          renders the whitepaper and one-pager to PDF
  launch-video.mjs        renders the promo video to MP4
  check-site.mjs          checks links, anchors, metadata and the sitemap in dist/
  e2e/harness.cjs         Playwright helpers for end-to-end tests
  e2e/smoke.cjs           opens every page and the menu on a desktop and a phone
  e2e/agents.cjs          drives /agents and /agent in a browser against the local chain
  e2e/deploy.cjs          deploys every contract from /deploy in a browser against the local chain
  e2e/agent-kit.mjs       runs the agent kit end to end (local chain or mainnet fork)
  update-contributors.mjs writes the contributor list into this README
  build-privy.mjs         bundles Privy's sign-in into dist/js/privy/
tools/
  agent-kit/              run a post-quantum agent from a server (veriq-agent.mjs, README.md)
src/
  lib/core.js             browser library: ML-DSA-44, digests, ABI, contract calls
  lib/deployments.gen.json  contract addresses, written by build-core.mjs
  docs-index.json         search index of the documentation
  pages/*.html            pages (JSON front matter on line 1)
  docs/**/*.html          documentation
  partials/header.html    shared header
  privy/bridge.jsx        mounts Privy and hands its wallet to site.js
build.mjs                 builds src/ + public/ into dist/
site.config.json          brand, network, token, legal and theme
SECURITY.md               how to report a vulnerability
CHANGELOG.md              what each release contains
CONTRIBUTING.md           how to propose a change and which checks to run
.nvmrc                    Node.js version used by CI and the deploy
LICENSE                   MIT license
```

## Status and roadmap

- [x] Website: 24 pages and a 404 page, 33 documentation pages, light and dark themes, responsive from 320 px to 2560 px
- [x] ML-DSA-44 key generation, encryption, backup and signing in the browser
- [x] `MLDSA44Verifier`, `VeriqRegistry` and `VeriqVault`, compiled and tested (78 protocol checks, 46 adversarial checks, 147 verifier cases)
- [x] The verifier checked against NIST's ACVP test vectors for ML-DSA-44 in CI (135 cases, all matching NIST's expected result)
- [x] One internal review of the contracts (not an external audit), with every finding fixed or documented ([report](audit/internal-review.md))
- [x] One-click contract deployment page with fixed CREATE2 addresses
- [x] Read-only Scanner with share cards, and proof verification
- [x] Offline single-file and folder export
- [x] Live at [veriqprotocol.com](https://veriqprotocol.com): GitHub Pages with a custom domain, HTTPS, and a deploy on every push to `main`
- [x] A link-preview image for each app page and for the docs, and an uptime and certificate check that runs about every hour (GitHub may delay or skip scheduled runs) and opens an issue when the site is down
- [x] [Whitepaper](launch/whitepaper.pdf), [one-pager](launch/one-pager.pdf) and [promo video](launch/promo.mp4)
- [x] Open-source under the [MIT license](LICENSE)
- [x] X profile: [@veriqprotocol](https://x.com/veriqprotocol)
- [x] Telegram group: [t.me/veriqprotocolRH](https://t.me/veriqprotocolRH)
- [x] Contracts deployed on Robinhood Chain Testnet, with source verified on the explorer and Sourcify and every write path run end to end on-chain ([record](contracts/DEPLOYMENTS.md))
- [x] Contracts deployed on Robinhood Chain mainnet, at the same addresses, with source verified on the explorer and Sourcify ([record](contracts/DEPLOYMENTS.md#robinhood-chain-4663))
- [x] `VeriqBond`, the token bond, deployed on Robinhood Chain mainnet with source verified on Sourcify, after its own internal review ([report](audit/bond-review.md), [record](contracts/DEPLOYMENTS.md#token-bond-on-robinhood-chain-4663))
- [x] [Roadmap](https://veriqprotocol.com/roadmap/), [changelog](https://veriqprotocol.com/changelog/), [security](https://veriqprotocol.com/security/), [Is it official?](https://veriqprotocol.com/check/) and the [Verified with Veriq badge](https://veriqprotocol.com/badge/)
- [x] Agent launchpad (`VeriqAgents`), its pages and the agent kit, after an internal review ([report](audit/agents-review.md))
- [x] `VeriqAgents` deployed on Robinhood Chain mainnet with source verified on Sourcify ([record](contracts/DEPLOYMENTS.md#agent-launchpad-on-robinhood-chain-4663))
- [x] Agent launchpad version 2 (`VeriqAgentsV2`): creator tax with a fee recipient, and pictures from the gallery stored on-chain, after an internal review ([report](audit/agents-review.md#version-2))
- [x] `VeriqAgentsV2` deployed on Robinhood Chain mainnet with source verified on Sourcify ([record](contracts/DEPLOYMENTS.md#agent-launchpad-version-2-on-robinhood-chain-4663)) (offered on [/deploy](https://veriqprotocol.com/deploy/))
- [x] Agent launchpad version 3 (`VeriqAgentsV3`): a Uniswap v4 pool per agent with its liquidity locked for good and the creator tax on every swap, after an internal review ([report](audit/agents-review.md#version-3))
- [x] `VeriqAgentsV3` deployed on Robinhood Chain mainnet with source verified on Sourcify ([record](contracts/DEPLOYMENTS.md#agent-launchpad-version-3-on-robinhood-chain-4663))
- [x] Agent launchpad version 4 (`VeriqAgentsV4`): a platform fee of 1% of every buy and sell for a recipient wallet fixed at deployment, after an internal review ([report](audit/agents-review.md#version-4))
- [ ] `VeriqAgentsV4` deployed on Robinhood Chain mainnet (offered on [/deploy](https://veriqprotocol.com/deploy/))
- [ ] External security audit of the contracts
- [x] Token ticker decided: `$VERIQ`
- [x] `$VERIQ` contract address published on the [Token page](https://veriqprotocol.com/token/), with supply read from the chain
- [ ] Token allocation
- [ ] Legal entity, contact email and jurisdiction for the legal pages

## FAQ

**Do I need to move my funds to use Veriq?**
No. Identity, proofs and attested transfers work with your existing wallet. Only the Vault holds funds, and only what you deposit.

**Can the Veriq team access my key or my vault?**
No. The key is generated and stored on your device, and the contracts have no owner, admin key or upgrade path.

**What happens if I lose my passphrase?**
The encrypted key cannot be opened without it. Keep the backup file and the passphrase safe. Funds in a vault can only be withdrawn with the key.

**Why is a transaction so expensive in gas?**
Verifying a 2,420-byte ML-DSA-44 signature in the EVM takes about 4.19 million gas. On Robinhood Chain that is still a small amount of ETH (about 0.00011 ETH for a registration at 0.02 gwei).

**Do I need a crypto wallet already?**
Yes, for anything that writes to the chain. Sign-in is by wallet only: connect a wallet you already have, such as MetaMask or Rabby, and keep a little ETH on Robinhood Chain in it to pay for transactions. The Scanner works without one.

**Can I try it without real money?**
Yes. Open the menu and choose **Network → Testnet**, or add `?network=testnet` to any address. Testnet ETH comes free from the [Robinhood Chain faucet](https://faucet.testnet.chain.robinhood.com) and has no value. The contracts are live on the testnet at the same addresses as on mainnet.

**Does the Scanner need my wallet?**
No. It only reads public data from the chain.

More answers are in the [FAQ](https://veriqprotocol.com/docs/faq/).

## Contributors

Everyone and everything that has worked on this repository, in three groups: Claude, which co-wrote it, the bots that keep it running, and the people behind it.

<table>
  <tr>
    <th colspan="1" align="center">Co-author</th>
    <th colspan="2" align="center">Bots</th>
    <th colspan="1" align="center">People</th>
  </tr>
  <tr>
    <td align="center" width="25%">
      <a href="https://github.com/claude"><img src="https://avatars.githubusercontent.com/u/81847?v=4&s=144" width="72" alt="claude"><br><b>@claude</b></a><br>
      <sub>Claude, by Anthropic</sub><br>
      <sub>Co-author: site, contracts, tests, docs and design</sub>
    </td>
    <td align="center" width="25%">
      <a href="https://github.com/features/actions"><img src="https://avatars.githubusercontent.com/in/15368?s=120&v=4" width="72" alt="github-actions[bot]"><br><b>github-actions[bot]</b></a><br>
      <sub>Deploys veriqprotocol.com<br>and keeps the list below current</sub>
    </td>
    <td align="center" width="25%">
      <a href="https://docs.github.com/code-security/dependabot"><img src="https://avatars.githubusercontent.com/in/29110?s=120&v=4" width="72" alt="dependabot[bot]"><br><b>dependabot[bot]</b></a><br>
      <sub>Monthly pull requests for<br>npm and Actions updates</sub>
    </td>
    <td align="center" width="25%">
      <a href="https://github.com/veriq-protocol"><img src="https://avatars.githubusercontent.com/u/367352625?v=4&s=144" width="72" alt="veriq-protocol"><br><b>@veriq-protocol</b></a><br>
      <sub>Project owner and maintainer</sub>
    </td>
  </tr>
</table>

Commits made with Claude carry a `Co-Authored-By: Claude` trailer, so the history shows which work Claude took part in. dependabot[bot] joins GitHub's contributor count once one of its pull requests is merged. The contract tests used to run on Ganache, whose bundled packages, which never shipped to the site, carried almost all of the repository's Dependabot alerts; they now run on Foundry's anvil, which is not an npm package. One advisory does reach the site: zod 3.22.4 ([GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5), memory exhaustion when validating oversized collections) is part of the Privy sign-in bundle through WalletConnect, which pins that version. The fix exists only in zod 4.6.6 and later, so it will close with a Privy or WalletConnect update; forcing zod 4 under WalletConnect could break wallet connections.

Everyone who has authored a commit on `main` ([full graph](https://github.com/veriq-protocol/veriq-protocol/graphs/contributors)). github-actions[bot] refreshes this list every Monday through the [Update contributors](.github/workflows/contributors.yml) workflow:

<!-- contributors:start -->
<table>
  <tr>
    <td align="center" width="128"><a href="https://github.com/claude"><img src="https://avatars.githubusercontent.com/u/81847?v=4&amp;s=96" width="64" alt="claude"><br><sub><b>claude</b></sub></a><br><sub>Co-author</sub></td>
    <td align="center" width="128"><a href="https://github.com/apps/github-actions"><img src="https://avatars.githubusercontent.com/in/15368?v=4&amp;s=96" width="64" alt="github-actions[bot]"><br><sub><b>github-actions[bot]</b></sub></a><br><sub>Bot</sub></td>
    <td align="center" width="128"><a href="https://github.com/veriq-protocol"><img src="https://avatars.githubusercontent.com/u/367352625?v=4&amp;s=96" width="64" alt="veriq-protocol"><br><sub><b>veriq-protocol</b></sub></a><br><sub>Maintainer</sub></td>
  </tr>
</table>
<!-- contributors:end -->

### Built on the work of

These people did not commit to this repository, but Veriq would not exist without their work:

| Who | Work used or cited |
|---|---|
| The [CRYSTALS-Dilithium](https://pq-crystals.org/dilithium/) team and [NIST](https://csrc.nist.gov/projects/post-quantum-cryptography) | The signature scheme standardized as ML-DSA in FIPS 204 |
| [Paul Miller](https://paulmillr.com/) | [`@noble/post-quantum`](https://github.com/paulmillr/noble-post-quantum), the ML-DSA-44 implementation used in the browser |
| Martin Roetteler, Michael Naehrig, Krysta M. Svore and Kristin Lauter | [Quantum resource estimates for elliptic-curve discrete logarithms](https://arxiv.org/abs/1706.06752) (2017) |
| Craig Gidney | [How to factor 2048-bit RSA integers with less than a million noisy qubits](https://arxiv.org/abs/2505.15917) (2025) |
| Mike Abbink and Bold Monday, for IBM | [IBM Plex Mono](https://github.com/IBM/plex) |
| Omnibus-Type | [Archivo](https://github.com/Omnibus-Type/Archivo) |
| Evan Wallace | [esbuild](https://esbuild.github.io/) |
| Privy | [`@privy-io/react-auth`](https://www.npmjs.com/package/@privy-io/react-auth), the wallet sign-in |
| The Solidity team | [Solidity and solc-js](https://soliditylang.org/) |

## Contributing

Issues and pull requests are welcome.

1. Fork the repository and create a branch from `main`.
2. Run `npm install`, then `npm run dev` to see your change at http://localhost:4173.
3. If you touch the contracts or `src/lib/core.js`, run `npm run contracts`, `npm run test:contracts` and `npm run test:adversarial`. For changes to the verifier, also run `npm run test:mldsa`. These tests need anvil from Foundry: `curl -L https://foundry.paradigm.xyz | bash`, then `foundryup` (see [Getting started](#getting-started)).
4. Open a pull request that says what changed and how you checked it.

[CONTRIBUTING.md](CONTRIBUTING.md) lists the checks CI runs and how to run them yourself.

By contributing, you agree that your contribution is released under the [MIT license](LICENSE).

Please do not report security issues in a public issue. Open a [private security advisory](https://github.com/veriq-protocol/veriq-protocol/security/advisories/new) instead, as described in [SECURITY.md](SECURITY.md). Auditors can start from [audit/README.md](audit/README.md).

## Disclaimer

Veriq Protocol is experimental software. **The contracts have not been audited.** Nothing on the site or in this repository is financial, investment or legal advice. Use it at your own risk and only with amounts you can afford to lose.

Robinhood marks belong to Robinhood Markets, Inc. Veriq Protocol is an independent project and is **not affiliated with, endorsed by or sponsored by Robinhood Markets, Inc.**

## License

The code in this repository is released under the [MIT license](LICENSE): the site, the scripts, the contracts and their tests. You may use, copy, change and redistribute it, including commercially, as long as the copyright notice and the license text come with it. It comes without any warranty.

The license covers the code, not the Veriq Protocol name and logo, which identify the project and are not licensed for use by other projects.

Third-party work keeps its own license:

- The bundled fonts, IBM Plex Mono and Archivo, are under the SIL Open Font License 1.1.
- [`@noble/post-quantum`](https://github.com/paulmillr/noble-post-quantum), bundled into `dist/js/veriq-core.js`, is under the MIT license.
- [`@privy-io/react-auth`](https://www.npmjs.com/package/@privy-io/react-auth), bundled into `dist/js/privy/`, is under the Apache License 2.0. It brings in WalletConnect and Reown packages, which are under their own community license terms, and about 190 other packages. None of this code is stored in the repository; `npm run build` adds it to the built site, together with `dist/js/privy/THIRD-PARTY-NOTICES.txt`, which lists every bundled package with its version and license and includes the license and notice files each one ships with.

---

<p align="center">
  <a href="https://veriqprotocol.com"><img src="public/brand/logo-mark.svg" alt="Veriq Protocol" width="44"></a>
  <br>
  <sub><a href="https://veriqprotocol.com">veriqprotocol.com</a></sub>
</p>
