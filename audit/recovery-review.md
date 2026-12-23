# VeriqRecovery: internal review

| | |
| --- | --- |
| Date | 2026-12-23 |
| Scope | `contracts/src/VeriqRecovery.sol` (226 lines, SHA-256 `52e61012aff024a8f4d92353713a5a5ef68b48b7bd5e92d10a56adca8d5517d5`), the recovery helpers in `src/lib/core.js` (digests, vault id, call data, the tuple encoder, recovery key files and paper keys) and the recovery requests and key formats in the signer frame (`src/lib/signer.js`) |
| Reviewer | Internal review by the project. The next step is an external audit. |
| Deployment status | Not deployed at the time of this review. The owner deploys it from the /deploy page with their own wallet; the address is then pinned in `contracts/deployments.json`, so the build refuses any change that would move it. |
| Predicted address | `0xee0375786c737329927f1e358c725a2f4d3cdb51` (the same deployment proxy and salt as the other contracts; constructor `(verifier)`) |

## What the contract does

`VeriqRecovery` holds ETH and ERC-20 tokens in vaults that move only with two of three ML-DSA-44 keys: for example the owner's device, a paper key and someone they trust. A vault is three identities (the SHA-256 commitments of ML-DSA-44 public keys, the same identities the Veriq registry uses). Anyone can open a vault for three different, non-zero identities; its id is `keccak256(abi.encode(a, b, c))` with the identities in ascending order, so the same three identities give the same vault, once. Anyone can deposit into an open vault.

Two actions need two keys: `withdraw` (an asset, a recipient, an amount) and `replaceKey` (one of the three keys for a new identity). Both take the positions, public keys and signatures of two different keys of the vault over one digest that names the chain, this contract, the vault, every field of the action, the vault's action count (`nonceOf`) and an expiry at most 7 days ahead. Each signature is checked on-chain by the Veriq ML-DSA-44 verifier. The account that submits only pays the fee and cannot change a field. There is no owner, admin, upgrade path, fee, pause or rescue function.

## Method

1. Line-by-line review of `VeriqRecovery.sol` against `VeriqVault.sol`, whose deposit and token handling it follows, and of the browser code that builds its digests and call data and signs its requests.
2. An attacker's checklist: one key acting alone; one key signing twice or at two positions; a key from another vault; replay across vaults, nonces, chains, contracts and digest kinds (including the registry, vault, bond, launchpad and sign-in digests a device key may also sign); expired and far-future expiries; reentrancy through ETH recipients and token hooks; non-standard ERC-20 behaviour (fee on transfer, sender-side fees, no return value, missing code); recipients that strand funds; front-running of `open`; the vault id after a key change.
3. A new test suite, `contracts/test/recovery.test.mjs` (98 checks), run with a test stand-in for the verifier and with real ML-DSA-44 signatures and the real verifier (`--real`). It checks the digest, type hash, window and vault id parity with `core.js`; every revert; withdrawals with each pair of keys; a signature made six days before it is sent; replays; tokens with fees on either side; a recipient that refuses ETH and one that tries to take a withdrawal again; key replacement and the old key's loss of power; two vaults sharing a key; solvency (`totalHeld` against the contract's balances); and the exact list of external functions.
4. The existing suites were re-run: `test:contracts` (78 checks) and `test:adversarial` (46 tests). The adversarial suite's event and calldata consistency check now covers the recovery contract.
5. The committed artifact `contracts/out/VeriqRecovery.json` was compared with a fresh compile (solc 0.8.39, via-IR, 200 runs, Shanghai, no metadata hash): identical. The contract is compiled in its own group, so the input files of the deployed contracts are unchanged, and the build still finds every pinned address.
6. Paper keys and key files were checked separately: 300 random paper keys round-trip, lower case, spaces and the letters O, I and L are read as intended, and changing any single character is caught by the check; a recovery key file is refused as an agent key file and the reverse, and a ciphertext with its type changed does not decrypt.

## Findings and resolution

| ID | Severity | Finding | Resolution |
| --- | --- | --- | --- |
| R-01 | Low | A withdrawal to the zero address, to the recovery contract itself or (for a token) to the token contract succeeded. ETH to the zero address is burned; tokens sent to the contract itself left the vault's balance but stayed in the contract, credited to no vault, and there is no rescue function. | **Fixed.** `withdraw` reverts `BadRecipient` for all three. Four tests cover them. The Recovery page refuses them before anything is signed. |
| R-02 | Low (design) | `replaceKey` keeps the vault's id and everything it holds, so after a change the id is no longer the hash of the vault's current keys. Someone who computes an id from the current keys gets another id, of a vault that is not open (which anyone could then open, as a separate vault). | **Documented.** The vault id is the handle: the site keeps it, reads the keys with `keysOf`, and never derives an id from keys except when opening. `vaultId()` says it is for opening. The docs explain it. |
| R-03 | Info | Any two keys together have full control: they can move everything and replace the third key. Two keys kept together (a device and its paper key in the same place) are one point of failure. | **Documented.** The page and the docs ask for three keys kept apart, held by different people or in different places. |
| R-04 | Info | A vault opened with an identity nobody holds (a typo, or a key that was never saved) has fewer usable keys. With two such identities, nothing can leave it. | **Documented and checked by the site.** Identities must be 32-byte values, different and non-zero; the page shows the vault's three keys before a deposit and suggests a small withdrawal first, to prove that two keys sign. |
| R-05 | Info | A signature cannot be taken back. It stays usable until its expiry (at most 7 days) or until the vault's action count moves. One signature alone is useless, but once two exist and are shared, anyone can submit them. | **Documented.** To cancel a request that two keys have signed, two keys sign another action (any action moves the count). The page shows the expiry and the action count with every request, and flags a request whose count is stale. |
| R-06 | Info | Each withdrawal or key change checks two ML-DSA-44 signatures: about 8.6 million gas on a local chain, almost all of it in the verifier. | **Documented** with the measured gas below. |
| R-07 | Info | ETH or tokens that arrive without `deposit` or `depositToken` (a plain token transfer, or ETH forced in by another contract) are credited to no vault and cannot be withdrawn. A plain ETH transfer is refused, since the contract has no receive function. | **Documented**, as for `VeriqVault`. |
| R-08 | Info | Non-standard tokens: a fee taken from the recipient is handled by crediting what arrived; a fee taken from the sender on a withdrawal is charged to the withdrawing vault (and the withdrawal fails if that vault cannot cover it); a rebasing token can make `totalHeld` differ from the balance. | **Tested and documented.** Test doubles cover both kinds of fee, missing return values and missing code. |
| R-09 | Info | `open` can be called by anyone, so someone can open a vault before its owner does. | **No action.** The result is the same vault with the same keys; the owner just deposits. |
| R-10 | Info (signer) | A paper key is not encrypted, so whoever finds the paper holds one of the three keys. | **By design, documented.** Alone it moves nothing. It is made and shown only inside the signer frame, never given to the page, and the frame asks for two of its groups back before it finishes. Its 4 check characters catch a mistyped character before anything is signed. |
| R-11 | Info | Domain separation: a device key can also be a Veriq identity that signs registry, vault, bond, launchpad and sign-in requests. | **Confirmed.** `Veriq.RecoveryWithdraw` and `Veriq.RecoveryKey` are type hashes of their own, and both digests name the chain and this contract, so no other Veriq signature is valid here and these are valid nowhere else. A test submits withdrawal signatures as a key change and is refused. |
| R-12 | Info | The adversarial suite's check that `core.js` events and call data match the compiled ABIs did not know the new contract, and failed once the recovery events were added to `core.js`. | **Fixed while writing.** The check includes the recovery contract's events and its five call builders. |

No finding lets one key, a wallet key or the submitting account move anything from a vault, change its keys, or replay an action across vaults, nonces, chains, contracts or digest kinds.

## Properties a reviewer should confirm

1. Funds leave a vault only through `withdraw`, only with valid ML-DSA-44 signatures over the same digest from two different current keys of that vault, and only once per action count.
2. A vault's keys change only through `replaceKey`, with the same two-key rule, and the three keys stay different and non-zero.
3. For standard tokens and ETH, `totalHeld[asset]` equals the sum of the vaults' balances of that asset and is at most the contract's balance.
4. There is no privileged address and no other code path that moves funds.

## Tests

| Command | What it checks |
| --- | --- |
| `npm run test:recovery` | 98 checks with a test stand-in for the verifier |
| `npm run test:recovery -- --real` | The same 98 checks with real ML-DSA-44 signatures and the real verifier |
| `npm run test:adversarial` | 46 tests, including the event and calldata consistency check for every contract |

Gas on a local Shanghai chain with the real verifier: `open` 114,929; `deposit` 70,857; `withdraw` 8,599,451; `replaceKey` 8,565,655.
