# VeriqBond: internal review

| | |
| --- | --- |
| Date | 2026-12-14 |
| Scope | `contracts/src/VeriqBond.sol` (180 lines, SHA-256 `76c4d36d740be4582186f71fe43718fbce40009006a9c7d998a31304e2aaf96a`), the bond helpers in `src/lib/core.js`, the Bond tab in `public/js/vault.js`, and the bond notes in `public/js/identity.js` |
| Reviewer | Internal review by the project, with a second independent internal pass. The next step is an external audit. |
| Deployment status | Not deployed at the time of this review. Every finding below was fixed or documented before the CREATE2 address was fixed. Deployed afterwards, on December 14, 2026, at `0xd47baca8c25aead7aa2c232bf3c20384183d6bc0` with the reviewed init code ([record](../contracts/DEPLOYMENTS.md#token-bond-on-robinhood-chain-4663)). |
| Predicted address | `0xd47baca8c25aead7aa2c232bf3c20384183d6bc0` (same proxy and salt as the other contracts; constructor `(verifier, registry, token)`) |

## What the contract does

`VeriqBond` locks one token, fixed in the constructor (the project token, `site.config.json` `ca`), under a Veriq identity until a time chosen when the bond is made. Only a wallet registered in `VeriqRegistry` can bond, and only for the identity it is registered with. Each bond keeps its own amount and unlock time. After the unlock time, a bond is released only with an ML-DSA-44 signature from the identity's key over a `Veriq.Release` digest (chain ID, bond contract, identity, bond number, recipient, expiry), verified on-chain by `MLDSA44Verifier`. The account that submits a release only pays the fee. There is no owner, admin, upgrade path, fee, yield, slashing or rescue function.

## Method

1. Line-by-line review of `VeriqBond.sol` against the registry and vault it builds on, and of the browser code that signs and submits bonds and releases.
2. An attacker's checklist: replay across chains, contracts, bonds and digest kinds; signature malleability of the fields; reentrancy through token hooks; non-standard ERC-20 behaviour (fee on transfer, no return value, `false` return, sender-side fees, rebasing, missing code); integer bounds; unbounded reads; front-running; griefing of another identity's bond list.
3. A new test suite, `contracts/test/bond.test.mjs` (88 checks), run with a test stand-in for the verifier and with real ML-DSA-44 signatures (`--real`). It covers every revert, the digest parity with `core.js`, paging, the token cases above with hostile helper contracts, a reentering recipient, a revocation and re-registration, and the exact list of external functions.
4. The existing suites were re-run unchanged: `test:contracts` (78 checks) and `test:adversarial` (46 tests, including the event and calldata consistency check, which now covers the bond).
5. The committed artifact `contracts/out/VeriqBond.json` was compared with a fresh compile (solc 0.8.39, via-IR, 200 runs, Shanghai, no metadata hash): identical. Compiling the bond in its own group leaves the input files of the three deployed contracts unchanged.

## Findings and resolution

| ID | Severity | Finding | Resolution |
| --- | --- | --- | --- |
| B-01 | Low | No minimum bond: a wallet registered to an identity could pad that identity's list with many dust bonds. A long list made the site's summary fail (a spread over a very large array). | **Fixed.** `MIN_AMOUNT = 1e18` (one whole token), checked on the amount and on what arrived (`TooSmall`). The site's summary uses `reduce`, and the Bond tab shows at most 50 bonds, releasable ones first. |
| B-02 | Low | A signed release to the bond contract itself or to the token contract succeeded and left the tokens stuck, since there is no rescue function. | **Fixed.** `release` reverts `BadRecipient` for the zero address, the bond contract and the token. The site refuses both before signing. |
| B-03 | Low (site) | Rotating or revoking an identity does not move its bonds. A user who discards the old backup after a rotation could strand bonds that unlock later. | **Fixed in the site and documented.** The Identity page warns, after a rotation or revocation, when the previous identity still holds unreleased bonds, and its rotate and revoke panels say that bonds stay with the identity. The Bond tab also lists bonds under identities the wallet funded before (from `Bonded` events). PROTOCOL.md and the Vault docs describe it. |
| B-04 | Low | `bondsOf(identity, start, count)` reverted on overflow for a very large `count`. | **Fixed.** The end index uses `all.length - start < count`, as the registry's `directory` does. Tested with `count = 2^256 - 1`. |
| B-05 | Info | `bondedOf` and `totalBonded` include bonds that have unlocked but are not released, so they are not "locked" amounts. | **Documented.** The site labels the total "Bonded, not yet released" and shows locked and unlocked amounts per identity, computed from `bondsOf` and the chain time. |
| B-06 | Info | A release can be signed long before it is used (with an expiry just after the unlock time) and cannot be withdrawn once shared. The NatSpec of `MAX_WINDOW` described it as a validity period. | **NatSpec corrected and documented.** The site signs releases only for unlocked bonds, with a 15-minute expiry, right before it submits them. |
| B-07 | Info | Everything depends on the fixed token behaving as a standard ERC-20. A pause, a blocklist or a rebase could delay or short releases. | **Documented.** On Robinhood Chain mainnet, `owner()`, `paused()` and `admin()` revert on the token and its EIP-1967 implementation slot is empty. These reads do not rule out every restriction a token can have, so the bond's docs say it trusts its token. Fee-on-transfer, no-return, `false`-return, sender-fee, hook and rebasing behaviour are covered by tests. |
| B-08 | Info | `contracts/deployments.json` does not pin the bond address yet, and the deploy page did not know that the bond is mainnet only. | **Fixed.** The deploy page lists the bond on mainnet only and waits for the verifier and the registry. After deployment the address was added to `contracts/deployments.json` and `DEPLOYMENTS.md`, so the build refuses any change that would move it. |
| B-09 | Info | The browser ABI encoder accepted an address of the wrong length (padding it into another address) and integers of 2^256 or more (wrapping them). The bond UI was not affected: it validates addresses and compares its digest with the contract's `releaseDigest` before signing. | **Fixed.** `core.js` now refuses an address that is not exactly 20 bytes and an integer that does not fit in 256 bits. |
| B-10 | Info | Unlock and expiry checks use `block.timestamp`, which the sequencer sets within its allowed variation. | **Documented** (as for the registry and vault). |
| B-11 | Info | The after-transfer balance check in `release` could underflow for a token whose balance rises during a transfer. | **Fixed while writing.** The check is `before > left && before - left > amount`. |

No finding lets anyone other than the identity's key holder move a bond, release it before its unlock time, release it twice, or replay a release across chains, contracts, bonds or the registry and vault digests.

## Properties a reviewer should confirm

1. Only a signature from the key whose commitment is the bond's identity can release it, only after `unlockAt`, only once, and only to the signed recipient.
2. A bond can be made only by a wallet registered to the identity it is made for, for at least one whole token, with an unlock time between 1 and 730 days ahead.
3. For a standard token, `totalBonded` equals the sum of unreleased bond amounts and is at most the contract's balance.
4. There is no privileged address and no code path that moves tokens other than `release`.

## Tests

| Command | What it checks |
| --- | --- |
| `npm run test:bond` | 88 checks with a test stand-in for the verifier |
| `npm run test:bond -- --real` | The same 88 checks with real ML-DSA-44 signatures and the real verifier |

Gas on a local Shanghai chain: `bond` 235,647; `release` 4,344,896 with the real verifier (most of it is the signature check).
