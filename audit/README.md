# Audit preparation

This folder is for anyone reviewing the Veriq Protocol contracts, including an external auditor. It says what is in scope, how to rebuild the exact bytecode, how to run every test suite, and what is already known.

**Status:** the contracts are **live on Robinhood Chain mainnet (4663) and its testnet (46630)**, at the same addresses, with their source verified on the explorer and on Sourcify ([deployment record](../contracts/DEPLOYMENTS.md)). Their reviews so far are internal; **the next step is an external audit**. The verifier, the registry and the vault had one internal review before deployment ([internal-review.md](internal-review.md)); its findings are fixed or documented (section 9 of the report). `VeriqBond` had its own ([bond-review.md](bond-review.md)). A full internal review of the contracts, the website code, the build and the live site followed on 2026-12-18 ([full-review.md](full-review.md)). The 2-of-3 recovery vault (`VeriqRecovery`) and the post-quantum inbox (`VeriqInbox`) were reviewed internally before deployment ([recovery-review.md](recovery-review.md), [inbox-review.md](inbox-review.md)).

## Contents

| File | What it is |
| --- | --- |
| [`internal-review.md`](internal-review.md) | The internal security review: scope, method, 14 findings (1 Medium, 2 Low, 11 Informational), Slither triage, what was checked, and section 9, the resolution |
| [`../contracts/PROTOCOL.md`](../contracts/PROTOCOL.md) | The specification: keys, signed digests, contract interfaces, proof file format, and "Limits and trust assumptions" |
| [`../SECURITY.md`](../SECURITY.md) | How to report a vulnerability |
| [`bond-review.md`](bond-review.md) | The internal review of the token bond (`VeriqBond`), added on 2026-12-14: 4 Low and 7 Informational findings, each fixed or documented before deployment |
| [`full-review.md`](full-review.md) | The full internal review of 2026-12-18: the four contracts, the website code, the build and CI, the documentation, the live site and the deployed bytecode. No finding above Informational in the contracts; 1 Medium (documented, open), 13 Low and 9 Informational in all |
| [`agents-review.md`](agents-review.md) | The internal review of the agent launchpad (`VeriqAgents` and `AgentToken`), added on 2026-12-20: 4 Low and 12 Informational findings, each fixed or documented before its address was fixed. Its [version 2 section](agents-review.md#version-2) reviews `VeriqAgentsV2` (creator tax, fee recipient, on-chain picture): 3 Low and 8 Informational findings, each fixed, accepted or documented before its address was fixed. Its [version 3 section](agents-review.md#version-3) reviews `VeriqAgentsV3` (a Uniswap v4 pool per agent, with the launchpad as the pool's hook): 3 Low and 10 Informational findings, each fixed, tested, accepted or documented before deployment |
| [`recovery-review.md`](recovery-review.md) | The internal review of the 2-of-3 recovery vault (`VeriqRecovery`), added on 2026-12-23: 2 Low and 10 Informational findings, each fixed or documented before deployment |
| [`inbox-review.md`](inbox-review.md) | The internal review of the post-quantum inbox (`VeriqInbox`: ML-KEM-768 keys signed with ML-DSA-44, encrypted messages) and its browser code, added on 2026-12-23: 1 Low and 14 Informational findings, each fixed, accepted or documented before deployment |
| [`tools-review.md`](tools-review.md) | The internal review of the post-quantum browser tools (Signature Lab, backup test, protection report, Quantum Monitor), added on 2026-12-17: 6 Low and 9 Informational findings, each fixed before publication, and the documented limitations. No contract was added or changed |

## Scope

Four contracts and one library, 1,781 lines of Solidity:

| File | Lines | SHA-256 |
| --- | ---: | --- |
| `contracts/src/MLDSA44Verifier.sol` | 1,167 | `fdecc5ba20a68294a5e6a1fc14f908b80e80b7af0d21a61444cec8f186ef4c91` |
| `contracts/src/IMLDSA44Verifier.sol` (interface and `Veriq` library) | 35 | `f9f417e0264a3f5eef0a01c0ec1016577015876685736c019c1707df2879172d` |
| `contracts/src/VeriqRegistry.sol` | 265 | `35f7b8c4e4110acae969836e3986a376dea1cfb9a13d6d6175dc5b741fa0ef2d` |
| `contracts/src/VeriqVault.sol` | 134 | `32ef3e5584b75874e207eb3921145637cd9f406bd55023a7bc7c357b3b3e0dba` |
| `contracts/src/VeriqBond.sol` | 180 | `76c4d36d740be4582186f71fe43718fbce40009006a9c7d998a31304e2aaf96a` |

Closely related, and worth reading alongside:

| File | Why |
| --- | --- |
| `contracts/tools/gen-mldsa44.mjs` | Writes the machine-generated parts of the verifier (Keccak rounds, round constants, zetas, NTT, inverse NTT). CI checks that it reproduces the committed source byte for byte |
| `contracts/compile.mjs` | The compiler settings that fix the bytecode, and therefore the addresses |
| `src/lib/core.js` | The browser library that builds every digest and calldata. Its digests are tested against the contracts |
| `scripts/build-core.mjs` | Computes the CREATE2 addresses |

Check the hashes with:

```bash
sha256sum contracts/src/*.sol
```

### Agent launchpad (added 2026-12-20)

`contracts/src/VeriqAgents.sol` (436 lines, SHA-256 `78f6cea04894da98c6a1a04e4bdcc2e77c5ec32bd75347ccf4c5d57301dce2ea`) holds `VeriqAgents`, a launchpad for agents with an ML-DSA-44 key, and `AgentToken`, the fixed-supply token each agent gets. A launch, every post, every profile change and every change of key carries a signature of the agent's key, checked by `MLDSA44Verifier`; each token trades on its own constant-product curve held by the launchpad. It has no owner, admin, fee or upgrade path, and it is compiled in its own group, so the four deployed contracts do not change. Its review, tests and predicted address (`0x9b0ee4c09e0695e712011269a9fa4a6d6b4d8138`, constructor `(verifier)`, the same on mainnet and testnet) are in [`agents-review.md`](agents-review.md). The owner deployed it from their own wallet on the Deploy page.

### Agent launchpad, version 3 (added 2026-12-20)

`contracts/src/VeriqAgentsV3.sol` (891 lines, SHA-256 `3235fb42800edd34ba5644e9ac2982896a0d78fbcd5bbf5a028f2864ebd86c22`) holds `VeriqAgentsV3`. It keeps version 2's `AgentToken` (imported unchanged), launch signature, signed log, creator tax and picture, and moves each agent's market into its own Uniswap v4 pool on Robinhood Chain's pool manager (`0x8366a39CC670B4001A1121B8F6A443A643e40951`), with the launch liquidity locked for good. The launchpad is the pool's hook, so every swap in the pool pays the creator tax, through the launchpad or any router. No owner, admin, protocol fee of its own or upgrade path. It is compiled in its own group, so the deployed contracts do not change. Its address is fixed by CREATE2 with a salt that gives it the hook's permission bits; constructor `(verifier, vault, poolManager)`. Its review and tests are in [`agents-review.md`](agents-review.md#version-3). The owner deployed it from their own wallet on the Deploy page on December 20, 2026 (block 142875054); see `contracts/DEPLOYMENTS.md`.

### Agent launchpad, version 2 (added 2026-12-20)

`contracts/src/VeriqAgentsV2.sol` (533 lines, SHA-256 `547d9e623325d4b5cc7a8b33a65acb984b47b88f2a0e6958a6cd733394c264d7`) holds `VeriqAgentsV2`. It keeps version 1's curve, `AgentToken` (imported unchanged) and signed log, and adds a creator tax of 0% to 10% on every buy and sell, held apart from the curve and paid by `collectFees` to the agent's fee recipient (a wallet, which must call it, or the agent's treasury in `VeriqVault`), the FEE_TO and IMAGE acts, and a PNG, JPEG or WebP picture of up to 12,288 bytes stored as the code of a data contract. No owner, admin, protocol fee or upgrade path. It is compiled in its own group, so the five deployed contracts do not change. Its review, tests and predicted address (`0xa46806b383ec92cd7811b7aa9c0e0a5866a03fea`, constructor `(verifier, vault)`) are in [`agents-review.md`](agents-review.md#version-2). The owner deployed it from their own wallet on the Deploy page.

### Token bond (added 2026-12-14)

`contracts/src/VeriqBond.sol` (180 lines) locks the project token under a registered identity until a chosen time; an ML-DSA-44 signature from the identity's key releases it after that time. It is compiled in its own group, so the input files of the three deployed contracts do not change. Its review, tests and predicted address are in [`bond-review.md`](bond-review.md). It was deployed on Robinhood Chain on December 14, 2026, after this review, at `0xd47baca8c25aead7aa2c232bf3c20384183d6bc0` with the reviewed init code; see [the deployment record](../contracts/DEPLOYMENTS.md#token-bond-on-robinhood-chain-4663).

## The system in one paragraph

A user creates an ML-DSA-44 (FIPS 204) key in the browser. `VeriqRegistry` links that key to an EVM wallet, once both the wallet (by sending the transaction) and the key (by signing a `Binding` digest) agree. After that, the key can publish proofs of possession and attested ETH and ERC-20 transfers for the wallet, and only the key can replace (`rotate`) or remove (`revoke`) the link. `VeriqVault` holds ETH and tokens per identity, where an identity is `sha256("veriq:v1:ml-dsa-44:" ‖ publicKey)`, and pays out only against an ML-DSA-44 signature over a `Withdraw` digest. Both call `MLDSA44Verifier`, a FIPS 204 verifier written in inline assembly. There is no owner, admin, upgrade path, pause, `selfdestruct` or `delegatecall` in any contract.

## Build and reproduce

Requirements: Node.js 20.19 or later (`package.json` engines; CI uses 22) and npm.

```bash
npm ci
```

The verifier generator reproduces the committed source:

```bash
node contracts/tools/gen-mldsa44.mjs && git diff --exit-code -- contracts/src
```

The pinned compiler (solc-js 0.8.39 from `package-lock.json`, with the settings in `contracts/compile.mjs`) reproduces the committed artifacts:

```bash
npm run contracts && git diff --exit-code -- contracts/out
```

| Contract | Pipeline | Optimizer runs | EVM | Runtime size |
| --- | --- | ---: | --- | ---: |
| `MLDSA44Verifier` | legacy | 1,000,000 | Shanghai | 14,787 bytes |
| `VeriqRegistry` | via-IR | 200 | Shanghai | 9,142 bytes |
| `VeriqVault` | via-IR | 200 | Shanghai | 3,342 bytes |
| `VeriqBond` | via-IR | 200 | Shanghai | 4,844 bytes |
| `VeriqAgents` | via-IR | 200 | Shanghai | 11,587 bytes |
| `AgentToken` (created by `VeriqAgents`) | via-IR | 200 | Shanghai | 1,648 bytes |
| `VeriqAgentsV2` | via-IR | 200 | Shanghai | 15,525 bytes |

The metadata hash and CBOR are turned off, so comments do not change the bytecode.

Print the deterministic addresses:

```bash
node --input-type=module -e 'import {deployments} from "./scripts/build-core.mjs"; for (const c of deployments(process.cwd(), 4663).list) console.log(c.contract, c.address)'
```

| Contract | Address |
| --- | --- |
| `MLDSA44Verifier` | `0xa11dc29f0ad03c5270ccdbd562b5fd950ea8a832` |
| `VeriqRegistry` | `0x0c66a3312d3db14fbffbd2d08f1a9cd487760e5a` |
| `VeriqVault` | `0x57f5601c7ebf1a6717e01179132fff7f057ef10b` |
| `VeriqBond` | `0xd47baca8c25aead7aa2c232bf3c20384183d6bc0` |
| `VeriqAgents` | `0x9b0ee4c09e0695e712011269a9fa4a6d6b4d8138` (deployed on Robinhood Chain mainnet on December 20, 2026, from the Deploy page; [record](../contracts/DEPLOYMENTS.md#agent-launchpad-on-robinhood-chain-4663)) |
| `VeriqAgentsV2` | `0xa46806b383ec92cd7811b7aa9c0e0a5866a03fea` (deployed on Robinhood Chain mainnet on December 20, 2026, from the Deploy page; [record](../contracts/DEPLOYMENTS.md#agent-launchpad-version-2-on-robinhood-chain-4663)) |

All four are created through the deterministic deployment proxy `0x4e59b44847b379578588920ca78fbf26c0b4956c` with the salt `keccak256("veriq-protocol/v1")`. The verifier address is a constructor argument of the registry, the vault and the bond (the bond also takes the registry and the token), so it is part of their addresses. The verifier, registry and vault addresses are the same on Robinhood Chain mainnet (chain ID 4663) and testnet (46630); the bond is on mainnet only, because its token is. The chain ID inside every digest keeps signatures on the two networks apart.

## Run the tests

All suites run on a local [anvil](https://github.com/foundry-rs/foundry) chain (Shanghai rules, chain ID 4663) that each test starts on a free port and stops at the end, and need no network. Install Foundry first, which includes anvil: `curl -L https://foundry.paradigm.xyz | bash`, then `foundryup` (CI uses Foundry v1.5.1). Set `ANVIL` to use an anvil binary that is not on your `PATH`.

| Command | What it checks | Time |
| --- | --- | --- |
| `npm run test:contracts` | 78 protocol checks: first registration, rotation with the current key's approval, revocation signed by the key, proofs, attested ETH and token transfers, `transferCount`, vault deposits and withdrawals, nonces, expiry, replay, and digests computed by `core.js` against the contracts. Uses a test stand-in for the verifier | a few seconds |
| `npm run test:contracts -- --real` | The same 78 checks with real ML-DSA-44 signatures and the real verifier. Prints gas | a few seconds |
| `npm run test:adversarial` | 46 checks from the internal review: hostile receivers and tokens, replays across functions, chains and contracts, identity takeover with the wallet key alone, nonce and gas griefing, vault accounting fuzzing, malformed verifier input | under a minute |
| `npm run test:adversarial -- --real` | The same with real signatures for every registry and vault test | under a minute |
| `npm run test:bond` | 88 checks of the token bond: who may bond, lock limits, minimum amount, release timing, expiry, recipient checks, the key commitment, replay of a release, fee-on-transfer and hostile tokens. Uses a test stand-in for the verifier | a few seconds |
| `npm run test:bond -- --real` | The same 88 checks with real ML-DSA-44 signatures and the real verifier | a few seconds |
| `npm run test:agents-v3` | 197 checks of the agent launchpad, version 3, against the real code of Uniswap v4's pool manager on Robinhood Chain: the pool opened at launch, nobody else opening a pool with the hook, the creator tax in every swap mode (through the launchpad and through a router), partial fills, collection, the signed acts, reentry during a payout, random trades with the solvency checks, and Uniswap's protocol fee switched on (`-- --real`: 194, with real ML-DSA-44 signatures) | under a minute |
| `npm run test:agents` | 303 checks of the agent launchpad, version 2: launch and act signatures, name and ticker rules (look-alikes included), the curve, taxed trades, who can collect the tax, changes of fee recipient (including recipients that refuse ETH or reenter), pictures, random taxed trades with the solvency invariants, the identity rules across changes of key, and `AgentToken`. Uses a test stand-in for the verifier | a few seconds |
| `npm run test:agents -- --real` | 295 of the same checks with real ML-DSA-44 signatures and the real verifier (a shorter random-trade section) | under a minute |
| `npm run test:agents-v1` | 202 checks of version 1, as deployed (`-- --real`: 197) | a few seconds |
| `npm run test:mldsa` | Differential test of the Solidity verifier against `@noble/post-quantum` on 147 cases: valid signatures, flipped bytes, wrong lengths, malformed hints, the z bound. Prints its seed; set `MLDSA_SEED` to replay a run | under a minute |
| `npm run test:acvp` | Known-answer test of the Solidity verifier against NIST's ACVP test vectors for ML-DSA-44 (sigVer and sigGen, ACVP-Server v1.1.0.44): 135 cases against NIST's expected result. Pure, empty-context cases also run on the verifier as deployed; the rest on a test build that takes M' whole. The 45 external-mu cases are not run | seconds |

CI ([`.github/workflows/ci.yml`](../.github/workflows/ci.yml)) runs the generator and compiler reproduction checks, `test:contracts`, `test:adversarial`, `test:bond`, `test:agents-v3`, `test:agents` and `test:agents-v1` (both modes each), `test:mldsa` and `test:acvp` on every push and pull request, and weekly. The site is published only after all of them pass.

For a local chain with the contracts at their real addresses, run `npm run chain` (port 8545).

## Gas

Measured once with the real verifier on a local Shanghai chain. Each run signs with new random keys, so the figures move by a few thousand gas from run to run:

| Call | Gas |
| --- | ---: |
| `register` | 5,352,939 |
| `rotate` | 8,778,715 |
| `revoke` | 4,295,770 |
| `publishProof` | 4,518,552 |
| `transfer` / `transferToken` | 4,418,665 / 4,426,644 |
| vault `withdraw` (ETH / token) | 4,333,470 / 4,339,104 |
| bond `release` | about 4.35 million |
| agents `launch` / `act` POST | about 5.04 million / 4.30 million |
| agents `buy` / `sell` | 76,364 / 68,342 |
| agents v2 `buy` / `sell`, taxed | 123,334 / 81,079 |
| agents v2 `collectFees` (wallet / treasury) | 42,427 / 90,381 |
| agents v2 `launch` with a 12 KiB picture | about 7.68 million |
| One `verify` inside `staticcall` | about 4.19 million |

## Properties a review should confirm

1. **Verifier.** `MLDSA44Verifier.verify(publicKey, message, signature)` returns true exactly when FIPS 204 ML-DSA-44 verification (pure, empty context) accepts. For a well-formed call it never reverts, whatever the key and signature bytes.
2. **Binding.** An identity is linked to a wallet only with both the wallet's transaction and the key's `Binding` signature over the wallet's current nonce.
3. **Key control.** After registration, only the registered key can replace (`rotate`, with an `Unbind` naming the new identity) or remove (`revoke`, with an `Unbind` naming zero) the link. The wallet's ECDSA key alone cannot.
4. **No replay.** Every signature covers the chain ID, the contract address, a per-kind type hash, the wallet or identity, and a nonce that is consumed on use. Proof, transfer, unbind and withdraw signatures also carry an expiry.
5. **Vault custody.** Only a signature from the key whose commitment is the identity can move that identity's balance, and only to the signed recipient, asset and amount.
6. **Vault solvency.** For each asset, the sum of balances equals `totalHeld`, which is at most what the vault holds, for standard tokens, tokens that return no data, and tokens that take a fee on either side of a transfer.
7. **No admin.** No address has special rights, and no code path can change the verifier or move funds without a signature.

## Known limits and trust assumptions

These are by design and are listed in [PROTOCOL.md, "Limits and trust assumptions"](../contracts/PROTOCOL.md#limits-and-trust-assumptions):

- A lost ML-DSA-44 key freezes its identity: it can be neither rotated nor revoked.
- Vault identities cannot be rotated. If a vault key leaks, the owner can only race to withdraw first.
- Expiries trust the sequencer's `block.timestamp`.
- Degenerate public keys (t1 = 0) can be forged by anyone; honestly generated keys cannot.
- Rebasing tokens are not supported. `TransferAttested.amount` is the signed amount, not what a fee-on-transfer token delivers.
- There is no sweep function, so assets sent to the contracts directly, or deposited for an identity nobody holds, stay there.
- An unpublished proof is a live claim on the wallet nonce until it expires, and anyone holding it can publish it.

## Suggested focus

- The inline-assembly verifier: decoding, hint unpacking, the z bound, SampleInBall, ExpandA, NTT bounds and the memory map (the review's section 8 lists what was checked).
- `rotate` and `revoke` in `VeriqRegistry`: nonce handling, the directory's swap-and-pop bookkeeping, and `walletOf`.
- The balance-difference accounting in `VeriqVault.withdraw` and `depositToken`.
- Agreement between `src/lib/core.js`, PROTOCOL.md and the contracts.

## Contact

Report security issues privately, as described in [SECURITY.md](../SECURITY.md). Please do not open a public issue.
