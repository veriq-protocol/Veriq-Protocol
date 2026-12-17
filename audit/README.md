# Audit preparation

This folder is for anyone reviewing the Veriq Protocol contracts, including an external auditor. It says what is in scope, how to rebuild the exact bytecode, how to run every test suite, and what is already known.

**Status:** the contracts are **live on Robinhood Chain mainnet (4663) and its testnet (46630)**, at the same addresses, with their source verified on the explorer and on Sourcify ([deployment record](../contracts/DEPLOYMENTS.md)). They **have not been audited by a third party**. They have had one internal review ([internal-review.md](internal-review.md)). Its findings are fixed or documented (section 9 of the report). That review is not an audit.

## Contents

| File | What it is |
| --- | --- |
| [`internal-review.md`](internal-review.md) | The internal security review: scope, method, 14 findings (1 Medium, 2 Low, 11 Informational), Slither triage, what was checked, and section 9, the resolution |
| [`../contracts/PROTOCOL.md`](../contracts/PROTOCOL.md) | The specification: keys, signed digests, contract interfaces, proof file format, and "Limits and trust assumptions" |
| [`../SECURITY.md`](../SECURITY.md) | How to report a vulnerability |
| [`bond-review.md`](bond-review.md) | The internal review of the token bond (`VeriqBond`), added on 2026-12-14: 4 Low and 7 Informational findings, each fixed or documented before deployment |
| [`tools-review.md`](tools-review.md) | The internal review of the post-quantum browser tools (Signature Lab, backup test, protection report, Quantum Monitor), added on 2026-12-17: 6 Low and 9 Informational findings, each fixed before publication, and the documented limitations. No contract was added or changed |

## Scope

Three contracts and one library, about 1,600 lines of Solidity:

| File | Lines | SHA-256 |
| --- | ---: | --- |
| `contracts/src/MLDSA44Verifier.sol` | 1,167 | `fdecc5ba20a68294a5e6a1fc14f908b80e80b7af0d21a61444cec8f186ef4c91` |
| `contracts/src/IMLDSA44Verifier.sol` (interface and `Veriq` library) | 35 | `f9f417e0264a3f5eef0a01c0ec1016577015876685736c019c1707df2879172d` |
| `contracts/src/VeriqRegistry.sol` | 265 | `35f7b8c4e4110acae969836e3986a376dea1cfb9a13d6d6175dc5b741fa0ef2d` |
| `contracts/src/VeriqVault.sol` | 134 | `32ef3e5584b75874e207eb3921145637cd9f406bd55023a7bc7c357b3b3e0dba` |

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

### Token bond (added 2026-12-14)

`contracts/src/VeriqBond.sol` (180 lines) locks the project token under a registered identity until a chosen time; an ML-DSA-44 signature from the identity's key releases it after that time. It is compiled in its own group, so the input files of the three deployed contracts do not change. Its review, tests and predicted address are in [`bond-review.md`](bond-review.md). It was deployed on Robinhood Chain on December 14, 2026, after this review, at `0xd47baca8c25aead7aa2c232bf3c20384183d6bc0` with the reviewed init code; see [the deployment record](../contracts/DEPLOYMENTS.md#token-bond-on-robinhood-chain-4663).

## The system in one paragraph

A user creates an ML-DSA-44 (FIPS 204) key in the browser. `VeriqRegistry` links that key to an EVM wallet, once both the wallet (by sending the transaction) and the key (by signing a `Binding` digest) agree. After that, the key can publish proofs of possession and attested ETH and ERC-20 transfers for the wallet, and only the key can replace (`rotate`) or remove (`revoke`) the link. `VeriqVault` holds ETH and tokens per identity, where an identity is `sha256("veriq:v1:ml-dsa-44:" ‖ publicKey)`, and pays out only against an ML-DSA-44 signature over a `Withdraw` digest. Both call `MLDSA44Verifier`, a FIPS 204 verifier written in inline assembly. There is no owner, admin, upgrade path, pause, `selfdestruct` or `delegatecall` in any contract.

## Build and reproduce

Requirements: Node.js 22 (CI uses 22; `package.json` allows 18 or later) and npm.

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

All three are created through the deterministic deployment proxy `0x4e59b44847b379578588920ca78fbf26c0b4956c` with the salt `keccak256("veriq-protocol/v1")`. The verifier address is a constructor argument of the registry and the vault, so it is part of their addresses. The addresses are the same on Robinhood Chain mainnet (chain ID 4663) and testnet (46630). The chain ID inside every digest keeps signatures on the two networks apart.

## Run the tests

All suites run on a local [anvil](https://github.com/foundry-rs/foundry) chain (Shanghai rules, chain ID 4663) that each test starts on a free port and stops at the end, and need no network. Install Foundry first, which includes anvil: `curl -L https://foundry.paradigm.xyz | bash`, then `foundryup` (CI uses Foundry v1.5.1). Set `ANVIL` to use an anvil binary that is not on your `PATH`.

| Command | What it checks | Time |
| --- | --- | --- |
| `npm run test:contracts` | 78 protocol checks: first registration, rotation with the current key's approval, revocation signed by the key, proofs, attested ETH and token transfers, `transferCount`, vault deposits and withdrawals, nonces, expiry, replay, and digests computed by `core.js` against the contracts. Uses a test stand-in for the verifier | a few seconds |
| `npm run test:contracts -- --real` | The same 78 checks with real ML-DSA-44 signatures and the real verifier. Prints gas | a few seconds |
| `npm run test:adversarial` | 46 checks from the internal review: hostile receivers and tokens, replays across functions, chains and contracts, identity takeover with the wallet key alone, nonce and gas griefing, vault accounting fuzzing, malformed verifier input | under a minute |
| `npm run test:adversarial -- --real` | The same with real signatures for every registry and vault test | under a minute |
| `npm run test:mldsa` | Differential test of the Solidity verifier against `@noble/post-quantum` on 147 cases: valid signatures, flipped bytes, wrong lengths, malformed hints, the z bound. Prints its seed; set `MLDSA_SEED` to replay a run | under a minute |

CI ([`.github/workflows/ci.yml`](../.github/workflows/ci.yml)) runs the generator and compiler reproduction checks, `test:contracts`, `test:adversarial` and `test:mldsa` on every push and pull request, and weekly.

For a local chain with the contracts at their real addresses, run `npm run chain` (port 8545).

## Gas

Measured with the real verifier on a local Shanghai chain (ganache, which the tests used before anvil; the same transaction uses the same gas on both):

| Call | Gas |
| --- | ---: |
| `register` | 5,352,939 |
| `rotate` | 8,778,715 |
| `revoke` | 4,295,770 |
| `publishProof` | 4,518,552 |
| `transfer` / `transferToken` | 4,418,665 / 4,426,644 |
| vault `withdraw` (ETH / token) | 4,333,470 / 4,339,104 |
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
