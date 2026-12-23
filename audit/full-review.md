# Full internal review: contracts, website, build and live site

| | |
| --- | --- |
| Date | 2026-12-18 |
| Commit reviewed | `69c53d1` (the `main` branch as it was live on veriqprotocol.com) |
| Scope | The four contracts and the `Veriq` library in `contracts/src/`; the browser code in `src/lib/core.js` and `public/js/`; the build, the dependencies, the CI workflows and the repository settings; the documentation; the live site and the deployed bytecode on Robinhood Chain |
| Reviewer | Internal review by the project, in four separate passes (contracts; website code; repository, build and documentation; live site and chain). The next step is an external audit. |
| Contracts | No contract was changed. The deployed contracts have no owner or upgrade path, so nothing in them can be changed; two specification notes were corrected. |
| Status | Every finding below is fixed, and two Informational notes are documented. The one Medium finding, W-04, was documented and kept open at first; it was fixed on 2026-12-23, when signing moved into the sandboxed signer frame. |

## Summary

| Area | Critical | High | Medium | Low | Informational |
| --- | ---: | ---: | ---: | ---: | ---: |
| Contracts (`contracts/src`) | 0 | 0 | 0 | 0 | 2 |
| Website code (`src/lib`, `public/js`) | 0 | 0 | 1 | 1 | 2 |
| Repository, build, CI and documentation | 0 | 0 | 0 | 11 | 4 |
| Live site and chain | 0 | 0 | 0 | 1 | 1 |
| **Total** | **0** | **0** | **1** | **13** | **9** |

The contract pass found no way for anyone without the key to move funds or bonds, change a binding, replay a signature, or make the verifier accept a wrong signature or revert on well-formed input. The deployed bytecode of all four contracts on mainnet, and of the three protocol contracts on the testnet, matches the committed artifacts byte for byte, apart from the constructor-set addresses at the offsets solc reports.

## Method

- **Contracts.** Each of the seven properties in [README.md](README.md#properties-a-review-should-confirm) checked against the code, and `VeriqBond` against [bond-review.md](bond-review.md) and the specification. The verifier was read line by line against FIPS 204: the memory map, key and signature decoding, `HintBitUnpack`, the z bound, SHAKE padding, `SampleInBall`, `ExpandA`, the lazy NTT and inverse NTT bounds, `Decompose`/`UseHint` and the final compare. Digest construction was compared across the contracts, `src/lib/core.js` and `contracts/PROTOCOL.md`. Every suite was run in both modes, and a separate harness built valid signatures with hand-chosen hints and z values at the limits.
- **Website code.** Every file in `public/js/` and `src/lib/core.js`: where the secret key lives and when it is wiped, the backup format and its encryption, every digest the site signs, the network and address checks before a transaction, every HTML sink that can receive untrusted data, number and address parsing, the look-alike checks of `/check`, the Content Security Policy and Subresource Integrity, and how the wallet sign-in code is loaded.
- **Repository, build and documentation.** `npm audit` with and without development packages, the lockfile's sources and install scripts, what ships in `dist/`, the build scripts, every GitHub Actions workflow (permissions, pinning, triggers, concurrency), the branch rules, the public metadata (sitemap, robots, `security.txt`, canonical URLs), a search of the files and the full git history for secrets, and every number and claim in the documentation compared with the code: line counts, hashes, test counts, gas, compiler settings, addresses, dates and finding counts.
- **Live site and chain.** All 57 sitemap routes and the 404 page, loaded one at a time at 1440 × 900 and at 390 × 844 (116 page loads): console errors, failed requests, sideways scroll, images, titles and descriptions, duplicate ids, 512 internal links and 305 anchors, the theme switch and the mobile menu. The deployed runtime code was read with `eth_getCode` and compared with `contracts/out/`, with the immutable offsets confirmed by recompiling the committed solc inputs.

## Tools and versions

Node.js 22.23.5, solc-js 0.8.39, `@noble/post-quantum` 0.8.0, anvil 1.5.1 (Foundry), Playwright 1.63.0 with Chromium, `npm audit`, `sha256sum`, and JSON-RPC to the public Robinhood Chain endpoints (seven calls).

## Findings and resolution

### Contracts

| ID | Severity | Finding | Resolution |
| --- | --- | --- | --- |
| C-01 | Informational | `PROTOCOL.md` said every signed digest except a proof's carries the consumed nonce. A proof does carry it (`publishProof` uses `nonces[wallet]++`); the digest without a nonce is the bond release. | Fixed in the specification. |
| C-02 | Informational | With a token that takes a fee from the sender, `VeriqVault.withdraw` debits that extra from the identity's balance after `Withdrawn` is emitted, and no event records it. Balances rebuilt from events would be too high. Solvency is not affected, and the site reads balances from the contract. | Documented under "Limits and trust assumptions" in `PROTOCOL.md`. The deployed vault cannot change. |

### Website code

| ID | Severity | Finding | Resolution |
| --- | --- | --- | --- |
| W-01 | Low | Restoring a backup with "Replace the identity saved on this device" deletes the saved key from the browser. The box was ticked in advance when the saved key differed from the registered one, and the page never checked that a backup of the saved key existed. A key that was never exported, with vault funds or bonds that only it can release, could be lost. Downloading a locked key also did not record the export. | Fixed in `public/js/identity.js`: the box is never ticked in advance, replacing is refused until a backup of the saved key has been downloaded on the device, the notice says so, and a download of a locked key now counts as a backup. |
| W-02 | Informational | The Wallet and Verify pages wipe the key when the page is left, but a page brought back from the back/forward cache still showed "Unlocked", with no key in memory. Nothing could be signed; the display was wrong. | Fixed: both pages reload when restored from the cache after a key was unlocked, as the Signature Lab does. |
| W-03 | Informational | The Wallet page kept an unlocked key until Lock or leaving the page; the Identity, Vault and Verify pages lock after 15 minutes. | Fixed: the Wallet page locks after 15 minutes without use, never in the middle of a transfer, and says so. |
| W-04 | Medium | The wallet sign-in bundle (Privy, with WalletConnect, Reown and Coinbase code) runs in the same page as the decrypted ML-DSA-44 key on the Identity, Wallet, Vault, Verify and Deploy pages. A compromised package in that bundle could read the key while it is unlocked. Its chunks are loaded with `import()` and carry no Subresource Integrity attribute. An earlier report said the key is decrypted "in the worker"; there is no Web Worker. | Documented in `SECURITY.md` ("The wallet sign-in code shares the page with the key"), on `/integrity` and in `internal-review.md`. Every bundle file is listed with its SHA-256 in `integrity.json`. Moving signing to an isolated context was listed as open on `/roadmap`. **Fixed on 2026-12-23**: passphrases are typed, and keys unlocked and used, only in `signer.html`, a frame sandboxed without `allow-same-origin` (opaque origin) under its own Content-Security-Policy `default-src 'none'`, so it has no network. Pages, and the sign-in code loaded into them, talk to it by `postMessage` and get back public keys, encrypted files and signatures, never a passphrase, seed or secret key. The frame builds each digest from the request's fields, shows them, and signs only after a click on Sign in the frame; that button turns on only once the frame has been in full view for 700 ms. Tested by `scripts/e2e/signer.cjs` and by every page's end-to-end test. |

### Repository, build, CI and documentation

| ID | Severity | Finding | Resolution |
| --- | --- | --- | --- |
| R-01 | Low | Every library that ships to visitors was listed as a development dependency, so `npm audit --omit=dev` reported nothing while `npm audit` reported 11 entries (8 high, 3 moderate). They come from two advisories reached only through `@privy-io/react-auth`: `zod` before 4.6.6, which ships in the sign-in bundle, and `semver`, which does not. Neither was documented. | Fixed: the shipped libraries are now `dependencies`, and `SECURITY.md` lists both advisories. The advisories themselves wait for an upstream update. |
| R-02 | Low | The notices file of the sign-in bundle called every package open source. The Reown and WalletConnect packages are under community licences with conditions. | Fixed: it says "third-party packages". The licence terms are for the project owner to review. |
| R-03 | Low | A manual "Deploy site" workflow could publish from any branch without running the tests. | Fixed: the workflow is removed. A manual run of the CI workflow on `main` runs every check before it publishes. |
| R-04 | Low | The weekly CI run on `main` could cancel a push run that was publishing the site. | Fixed: only pull-request runs are cancelled by a newer run. |
| R-05 | Low | Publishing did not wait for the ML-DSA-44 differential test, although `/security` says every test runs before the site is published. | Fixed: the publish job needs the `mldsa` job too. |
| R-06 | Low | `audit/README.md` said `package.json` allows Node.js 18; it requires 20.19 or later. | Fixed. |
| R-07 | Low | Several documents still described three contracts: the audit scope (without `VeriqBond`), the README, the local chain description and the docs search index. | Fixed: `VeriqBond` is in the audit scope with its line count, hash, compiler settings and address, and every document says four contracts. |
| R-08 | Low | Some pages said the contracts had one internal review; the bond had its own. | Fixed on the FAQ, the limitations page, the README and `audit/README.md`. |
| R-09 | Low | `contracts/DEPLOYMENTS.md` called `d8517fa` the last commit that changed `contracts/src`; `7f378b3` added `VeriqBond`. | Fixed. |
| R-10 | Low | The bond test suite (88 checks) was missing from the test tables of the README, `CONTRIBUTING.md` and `audit/README.md`. | Fixed. |
| R-11 | Low | The README counted 21 pages (there are 24 and a 404 page) and its file list missed `VeriqBond.sol`, the bond tests and two review reports. | Fixed. |
| R-12 | Informational | `CODEOWNERS` said every change is reviewed by the project account; the branch rule requires a pull request and the CI checks, not an approval. The weekly contributors workflow pushes to `main` directly, which the branch rule may refuse; the rule's bypass list could not be read. | The wording is fixed. The workflow is unchanged and will be checked on its next run. |
| R-13 | Informational | Wording: two test files called the earlier review "independent"; the README's contributor table used a generic label. | Fixed: "internal review"; the contributor role reads "Co-author" (in `scripts/update-contributors.mjs` too). |
| R-14 | Informational | The gas tables were one sample. Each run signs with new random keys, so figures move by a few thousand gas. | Labelled as one run in the README and `audit/README.md`. |
| R-15 | Informational | Smaller items: `/roadmap` said the integrity list covers the files the site is built from (it covers the files it serves); the whitepaper and one-pager predate the bond; the local dev server crashed on a malformed `%` escape; CI checkouts keep their default credentials; Playwright and Foundry are installed in CI outside the lockfile. | The first three are fixed. The last two are accepted: no CI job that checks out code has write access, and both tools are pinned to a version. |

### Live site and chain

| ID | Severity | Finding | Resolution |
| --- | --- | --- | --- |
| L-01 | Low | `/integrity` was wider than the screen on phones (797 px wide or less): a long command line in the code block widened the page's grid column, so the text ran off the right edge. | Fixed in `public/css/deploy.css` for every page that uses that layout. |
| L-02 | Informational | The product tabs on the home page linked to `/identity` and four other pages without the trailing slash, which costs a redirect. | Fixed in `public/js/home.js`. |

## Deployed bytecode

| Contract | Network | Runtime size | Result |
| --- | --- | ---: | --- |
| `MLDSA44Verifier` | mainnet and testnet | 14,787 bytes | Identical to `contracts/out/MLDSA44Verifier.json` (no immutables) |
| `VeriqRegistry` | mainnet and testnet | 9,142 bytes | Identical except the verifier address at the 4 immutable offsets solc reports |
| `VeriqVault` | mainnet and testnet | 3,342 bytes | Identical except the verifier address at the 2 immutable offsets |
| `VeriqBond` | mainnet | 4,844 bytes | Identical except the token (4), registry (2) and verifier (2) addresses at their immutable offsets |

## Tests

All suites were run on the reviewed commit and again after the fixes, on anvil 1.5.1:

| Suite | Result |
| --- | --- |
| Verifier generator and compiler reproduction | Byte for byte, no diff |
| `npm run test:contracts` (mock verifier, then `-- --real`) | 78 / 78 passed, both modes |
| `npm run test:adversarial` (both modes) | 46 / 46 passed, both modes |
| `npm run test:bond` (both modes) | 88 / 88 passed, both modes |
| `npm run test:mldsa` | 147 / 147 passed |
| Hint and z-bound harness (this review, not committed) | 72 / 72: 24 valid signatures for degenerate test keys (t1 = 0), with up to 254 hints in the wrap region and \|z\| at the bound, accepted by the contract and by `@noble/post-quantum`; 48 variants one past the bound, rejected by both |
| `npm run build` and `npm run check` | 58 pages, every internal link and asset resolved |

## What remains

- **W-04** is fixed (2026-12-23): signing runs in the sandboxed signer frame. A browser extension with access to every site can still read what is typed into the frame, so lock the key when you are done (it also locks itself after 15 minutes without use) and keep vault and bond amounts small.
- The two dependency advisories wait for an upstream update of the sign-in packages.
- **Next: an external audit.** This review, like the earlier ones, was carried out by the project. The scope, build and test instructions for an external auditor are in [README.md](README.md).
