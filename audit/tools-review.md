# Post-quantum browser tools: internal review

| | |
| --- | --- |
| Date | 2026-12-17 |
| Scope | The Signature Lab (`/lab`), the backup test (`/backup`), the protection report (`/protection`) and the refreshed Quantum Monitor (`/monitor`): the files and hashes below, plus the link from the Identity page's backup card (`public/js/identity.js`) |
| Reviewer | Internal review by the project, with a second independent internal pass. The next step is an external audit. |
| Contracts | None added or changed. The tools only read the deployed contracts with `eth_call`; none of them sends a transaction. |
| Status | Every finding below was fixed or documented before the tools were published. |

| File | Lines | SHA-256 |
| --- | ---: | --- |
| `src/pages/lab.html` | 197 | `e538cb02b609ee35931265511d0eb9b598f6b96dcb2fb9c294309a875b898edd` |
| `public/js/lab.js` | 370 | `bf79a4ab77054af71685d67cc08922b78436e5ad8bfec97eece74639c9ebbcae` |
| `src/pages/backup.html` | 93 | `86a5c772e1859fdef1a69980eba448d090765e788fc3dbea858054b7b26fb876` |
| `public/js/backup.js` | 348 | `43f25cdaef165722335f184b55ec363cc9a4120baa30df52245b1e2a051c8419` |
| `src/pages/protection.html` | 86 | `3a1080e68e1f9792acfb820c363d09e623661dff0e96eaf634f2679422a5398d` |
| `public/js/protection.js` | 245 | `7fe0b2f110e0fe53d7a4d2a8b9f81707c1ec8db7d0626f93220fecb864eccb9a` |
| `public/css/pqtools.css` | 115 | `8a0c63ef5ebd4e47dd66ceea08f4697131666050d8fcf4f59b936e30671d67eb` |
| `src/pages/monitor.html` | 260 | `2db6e8bbb780c5e15bc1bf40b0d7cac87b56f487668ec18c1e388c6bcd94cafe` |

Check the hashes with:

```bash
sha256sum src/pages/{lab,backup,protection,monitor}.html public/js/{lab,backup,protection}.js public/css/pqtools.css
```

## What the tools do

- **Signature Lab.** Makes a throwaway ML-DSA-44 key in the tab, signs any text with it, and checks the signature twice: with `@noble/post-quantum` 0.8.0 in the browser, and with `verify(bytes,bytes,bytes)` on the deployed `MLDSA44Verifier`, read with `eth_call`. Buttons change one letter, flip one bit of the signature or swap in another public key, and both checks should then fail. A second panel checks any ML-DSA-44 signature given as JSON.
- **Backup test.** Opens an identity backup file (the format the Identity page writes: PBKDF2-SHA-256 with 600,000 rounds, then AES-256-GCM), rebuilds the key pair from the decrypted seed, compares the public key and identity with the file, and signs and verifies a test message. It then reads, without a wallet, whether the wallet in the file is registered with that identity and what the vault and the bond hold under it.
- **Protection report.** For any wallet address, reads the ETH and $VERIQ held at the address (guarded by its ECDSA key alone) and, when an identity is registered, what the vault and the bond hold under it (guarded by its ML-DSA-44 key). It lists the next steps and shows no prices.
- **Quantum Monitor.** Reference figures and a dated log of public sources: resource estimates, NIST standards and the NIST transition plan.

## Method

1. Line-by-line review, by the project, of the three scripts, their pages and the style sheet, with an attacker's checklist: where secrets live and when they are zeroed, what is written to storage or sent over the network, every `innerHTML` write, file parsing limits, aborted and overlapping requests, and network switching.
2. A second, independent internal pass by a reviewer given the code and the backup format in `public/js/identity.js`, not the first pass's notes. It covered secret handling, script injection, logic and races, format parity with the Identity page, and usability and accessibility. Its findings are T-02 to T-12 and T-15 below.
3. Static checks: none of the three scripts uses `localStorage`, `sessionStorage`, IndexedDB, cookies, `fetch` outside the site's RPC helper, `postMessage` or the console. Every `innerHTML` value is escaped with `esc()` or is fixed text and numbers; the Lab writes only with `textContent`.
4. Backup format parity with `public/js/identity.js`: the same size limit, field checks, additional data (the JSON array and its field order), PBKDF2 parameters, AES-GCM key size, IV and salt lengths, and the same public key and identity checks after the key is rebuilt.
5. Functional tests in Chromium on Robinhood Chain mainnet (desktop) and on the testnet (phone width, 390 px), with no page errors:
   - Lab: a key, a signature, both checks valid; each change (letter, bit, key) makes both checks invalid and "put it all back" makes both valid; an edited message is checked in the browser and the on-chain check waits for the button; the downloaded file, loaded back, checks valid; invalid JSON is refused.
   - Backup: a file that is not a backup is refused; a wrong passphrase fails and clears the field; a good file passes the four backup checks and reads the registry, the vault and the bond; a file whose public key was altered does not open (the public key is part of the AES-GCM additional data); "Clear everything" during a running test leaves a clean page.
   - Protection: an invalid address is refused; a report is drawn for a random address and for a known one; when the RPC fails for a second address, the first address's report is hidden.
6. On-chain: `verify(bytes,bytes,bytes)` on the mainnet verifier returned `true` for a valid signature over a long Unicode message and `false` after one flipped bit.
7. Monitor: each figure and date was checked against its primary source on December 17, 2026 (NIST CSRC and NIST news, arXiv, the IACR ePrint archive, the UK NCSC, the European Commission, Nature). Preprints are labelled as preprints.
8. `npm run build`, `npm run check` (links, anchors, Content Security Policy hashes, integrity list, sitemap) and the smoke test of every page on desktop and phone.

## Findings and resolution

| ID | Severity | Finding | Resolution |
| --- | --- | --- | --- |
| T-01 | Low | Backup: a test still running when a new file was chosen or "Clear everything" was pressed could keep writing its step results into the cleared page, and the rebuilt secret key stayed in memory across a repaint. | **Fixed.** The test stops after every await once it is cancelled, file loading ignores a result that arrives after a newer choice, and the key is rebuilt, compared, used for the test signature and zeroed in one block with no await. |
| T-02 | Low | Backup: when the wallet in the file is now registered with another identity, the summary still said "This backup works. Keep it where it is" in green. A user testing an old backup could think their current key is covered. | **Fixed.** The summary is a warning that names both identities and asks for a test of the current key's backup. The registry line no longer assumes the file holds an earlier key. |
| T-03 | Low | Protection: a wallet that delegates to contract code under EIP-7702 (code `0xef0100…`) was reported as a contract, although its ECDSA key still controls it and its public key is visible. For a real contract, the summary said its assets were guarded by "its ECDSA key alone". | **Fixed.** A delegation is reported as a wallet with a visible public key. For a contract, the summary says its contract code guards what it holds. |
| T-04 | Low | Protection: after a report for one wallet, a failed read for another left the first report on the page under the new address. | **Fixed.** The report and the next steps are hidden when another address is read and when a read fails. |
| T-05 | Low | Lab: making a new key while the on-chain check was running re-enabled "Check on-chain again" with nothing to check. | **Fixed.** A cancelled check no longer touches the button. |
| T-06 | Low | Lab: the key is wiped when the page is left, but a page brought back with the Back button still showed "Key ready", and Sign silently did nothing. | **Fixed.** A page restored from the back/forward cache after a key was made reloads. |
| T-07 | Info | Backup: cancelling the file picker, in browsers that clear the choice, left the previous file's details and an enabled Test button that did nothing. | **Fixed.** Cancelling resets the page. |
| T-08 | Info | Backup: an unexpected error (for example a browser without Web Crypto) left the running step at "Checking"; a failed test signature left the later steps at "To do" instead of "Not run". | **Fixed.** Running steps turn to "Failed" with the error below, and the later steps read "Not run". |
| T-09 | Info | Lab: the "Checking …" line described the last button pressed, not what was being checked, for example after an edit followed by another key. | **Fixed.** The line is worked out from what differs from the signed message, signature and key. |
| T-10 | Info | Lab and Protection: the network name in some headings was fixed when the site was built, so the testnet showed the mainnet name; the Lab's Sourcify link always pointed to mainnet. | **Fixed.** Those names follow the selected network, and the Sourcify link uses its chain ID. |
| T-11 | Info | Protection: "public key not visible yet" did not say that signing on another chain, or signing a message with the same key, also reveals it. | **Fixed.** The note says so, as the Scanner does. |
| T-12 | Info | Accessibility: the Lab's verdicts and the backup and protection summaries were not announced to screen readers. | **Fixed.** They are live regions. |
| T-13 | Info | Protection: an empty, unregistered address got the summary "Everything this wallet holds is guarded by its ECDSA key alone". | **Fixed.** It says that nothing is held and no identity is registered. |
| T-14 | Info | Backup: the progress line counted the registry and vault reads, so a good backup on an unregistered wallet read "4 of 6 passed". | **Fixed.** It counts the four backup checks; the chain reads are shown as information. |
| T-15 | Info | Small wording and parity gaps: the page named the Identity page's button "Export the backup" (it is "Export encrypted backup"), and the passphrase field had no 1,024-character limit as on the Identity page. | **Fixed.** |

No finding exposes a secret key, a seed or a passphrase, sends one over the network, stores one, or allows script injection.

## Documented limitations

These are properties of the design, stated on the pages, not defects to fix:

1. **Strings cannot be wiped.** The passphrase field is cleared after each test and its encoded bytes are zeroed, and the seed and secret key are zeroed after use. The passphrase and Lab message as JavaScript strings stay in memory until the browser frees them.
2. **The public RPC sees what is read.** The backup test and the protection report send the wallet address and identity to the network's public RPC endpoint. The Lab's on-chain check sends the public key, the message and the signature. No tool asks for a wallet connection, a signature from a wallet or a fee.
3. **Two implementations, both from this project's stack.** The browser check uses the same library the Identity page signs with. The on-chain check uses the Solidity verifier written for this project. CI tests the verifier against that library on 147 cases (`npm run test:mldsa`). Neither has had an external audit.
4. **The protection report is partial by design.** It reads ETH and $VERIQ only, under the identity registered now. Assets under an earlier identity, other tokens, and anything on other chains are not counted, and it shows no prices.
5. **A passed backup test is about this file.** It shows that this file opens with this passphrase in this browser. It says nothing about where other copies are kept.
6. **Lab keys are throwaway.** A Lab signature proves nothing about a person or a wallet; the downloaded file says so and holds only the public key.
7. **Monitor sources are dated.** Figures were checked on December 17, 2026, and the page says so. A source that could not be retrieved and checked (the NSA's CNSA 2.0 dates) was left out.

## Properties a reviewer should confirm

1. No secret key, seed or passphrase leaves the tab, is written to storage, or is shown on the page.
2. Every value read from a file, a form or the chain is escaped before it is written as HTML.
3. The backup test accepts exactly the files the Identity page writes and opens, and refuses an altered one.
4. A cancelled or superseded operation never writes into a newer one's results.
