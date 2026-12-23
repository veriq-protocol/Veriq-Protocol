# VeriqInbox: internal review

| | |
| --- | --- |
| Date | 2026-12-23 |
| Scope | `contracts/src/VeriqInbox.sol` (92 lines, SHA-256 `f36f3a0ea2a6b6c48ce90a157f33c171df4d1e6e6be34cbdd9324371e564ca38`), the inbox module of `src/lib/core.js` (digests, key derivation, message format, encryption and decryption, reads, call data, message logs) and the inbox operations of the signer frame (`src/lib/signer.js`) |
| Reviewer | Internal review by the project. The next step is an external audit. |
| Deployment status | Not deployed at the time of this review. The owner deploys it from the /deploy page with their own wallet; the address is then pinned in `contracts/deployments.json`, so the build refuses any change that would move it. |
| Predicted address | `0x685c6a8afa4f3b09100ab0120832ee41212cc3c4` (the same deployment proxy and salt as the other contracts; constructor `(verifier)`) |

## What it does

`VeriqInbox` lets an ML-DSA-44 identity receive messages that only it can read. The identity first publishes an ML-KEM-768 (FIPS 203) encapsulation key with `publishKey`; the call carries the identity's ML-DSA-44 public key and a signature over a digest that names the chain, this contract, the identity, the keccak256 of the key, the next version number and an expiry at most one day ahead. The Veriq ML-DSA-44 verifier checks the signature on-chain. Each publication, and each take-down (an empty key), adds one to the identity's version.

Anyone can then `send` the identity a message for its current version: an ML-KEM-768 ciphertext (1,088 bytes) and an AES-256-GCM payload (28 to 8,192 bytes). The contract stores no message. It checks the sizes and the version, numbers the message and emits it in an event. The chain therefore carries only ciphertext; the recipient, the sending wallet, the time, the size and the key version are public.

There is no owner, admin, upgrade path, fee or payable function, and the contract holds no ETH or tokens.

In the browser (`core.js`):

- **Inbox key.** The identity's ML-KEM-768 key pair is derived inside the signer frame from its ML-DSA-44 secret key: HKDF-SHA-256 (salt `"Veriq Inbox Key v1"`, info `"ML-KEM-768"`, 64 bytes) as the ML-KEM-768 key-generation seed. The backup that restores an identity therefore restores its inbox key, and the decryption key never leaves the frame.
- **Encryption.** Each message is a fresh ML-KEM-768 encapsulation to the recipient's key. The shared secret goes through HKDF-SHA-256 (info `"Veriq Inbox v1"` followed by the context) to a 256-bit AES-GCM key. The context, `abi.encode(chainId, inbox, to, version, from)`, is also the AES-GCM additional data. The IV is 12 random bytes.
- **Sender signature (optional).** Inside the plaintext, the sender can add its ML-DSA-44 public key and a signature over `Veriq.InboxMessage(chainId, inbox, identity, to, keccak256(text))`. The contract's `messageDigest` pins the encoding. The recipient's browser checks it; the contract never sees it.

## Method

1. Line-by-line review of `VeriqInbox.sol`, of the inbox module of `core.js` and of the frame's new operations (`inboxKey`, `decrypt`, and the `inboxKey` and `inboxMessage` requests).
2. An attacker's checklist:
   - publishing a key for someone else's identity;
   - replaying a publication: across versions, chains, contracts and digest kinds;
   - stale and far-future expiries;
   - keys and ciphertexts of the wrong size, and keys that are not valid ML-KEM-768 keys;
   - messages for an old version, and messages after a take-down;
   - copying another sender's ciphertext;
   - tampering with the KEM ciphertext or the payload;
   - decrypting with the wrong key or the wrong context;
   - a page asking the frame to publish a key the identity does not hold;
   - text with markup in it;
   - ETH sent to the contract.
3. A new test suite, `contracts/test/inbox.test.mjs` (96 checks), run with a test stand-in for the verifier and with real ML-DSA-44 signatures and the real verifier (`--real`). In both modes the messages use real ML-KEM-768 and AES-256-GCM, through the same `core.js` functions the site uses. Each message is encrypted, sent, read back from the chain's logs and decrypted. The suite covers:
   - type hash, digest and constant parity with `core.js`;
   - every revert;
   - key versions and the take-down;
   - decryption with the right and the wrong keys and contexts;
   - a copied ciphertext;
   - the longest message the site sends;
   - the exact list of external functions.
4. The signer frame's end-to-end test (`npm run e2e:signer`, 35 checks) now covers the inbox key, the refusal of a key the frame did not make, a take-down, a signed message whose text is shown before signing, decryption, and the refusals when the key is locked.
5. The existing suites were re-run: `test:contracts` (78 checks) and `test:adversarial` (46 tests). The adversarial suite's event and calldata consistency check now covers the inbox contract.
6. The committed artifact `contracts/out/VeriqInbox.json` was compared with a fresh compile (solc 0.8.39, via-IR, 200 runs, Shanghai, no metadata hash): identical. The contract is compiled in its own group, so the input files of the deployed contracts are unchanged, and the build still finds every pinned address.

## Findings and resolution

| ID | Severity | Finding | Resolution |
| --- | --- | --- | --- |
| I-01 | Low | The contract checks only the length of a published key, so an identity can publish 1,184 bytes that are not a valid ML-KEM-768 key (coefficients out of range). A sender's library refuses such a key with a technical error. | **Fixed in the browser.** `inbox.encrypt` runs FIPS 203's input check and says "The recipient's inbox key is not a valid ML-KEM-768 key" before anything is sent. A test publishes such a key and checks the refusal. The frame publishes only keys it derived itself, so the site never publishes one. |
| I-02 | Info (design) | Metadata is public: the recipient's identity, the sending wallet, the block time, the message size and the key version. | **By design, documented** on the page and in the docs. Only the text is encrypted. The size is shown only in steps of 256 bytes (I-15). |
| I-03 | Info (design) | No forward secrecy. The inbox key is derived from the identity, so whoever later holds the identity's backup and passphrase (or its secret key) can read every past message, and the chain keeps the ciphertext. | **By design, documented.** This is what lets a restored backup read old messages. ML-KEM-768 protects against later decryption by a quantum computer, not against a stolen key. Keep the backup and passphrase as safe as the messages need to be. |
| I-04 | Info | Anyone can send any number of messages to a published inbox; gas is the only cost. Junk can push real messages out of the newest ones the page reads. | **Documented.** The page reads the newest messages and shows the count of those it cannot decrypt, without their bytes. A take-down stops new messages until the key is published again. |
| I-05 | Info | The sending wallet is authenticated by the chain's ECDSA signature, which is not post-quantum. Only the optional ML-DSA-44 signature inside the message names the sender post-quantum. | **Documented.** The page shows "Signed with ML-DSA-44 by …" only when that signature verifies for this recipient and text; otherwise it says only the sending wallet is known. |
| I-06 | Info | A signed message proves to anyone the recipient shows it to that the sender wrote that text to that recipient. The signature is not bound to a time, so the recipient could also send the same signed text to themselves again. | **Documented.** The signature names the recipient and the text, so it cannot be presented as a message to anyone else. Senders who do not want a transferable proof can send unsigned. |
| I-07 | Info | A copy of another message's ciphertext, sent by another wallet, would otherwise show the copier as the sender of someone else's text. | **Confirmed handled.** The sending wallet is in the HKDF context and the AES-GCM additional data, so a copy does not decrypt and the page shows it as unreadable. A test sends such a copy. |
| I-08 | Info | A signed publication stays valid until its expiry (at most one day) or until the version moves. If a publication and a take-down are signed for the same version, whichever lands first wins. | **Documented.** Sign another take-down for the next version if needed. The page signs one request at a time, with a one-hour expiry. |
| I-09 | Info | The frame decrypts on the page's request without a click, while the key is unlocked. Code running in the page could ask for the user's messages. | **Accepted.** The page shows those messages anyway; the decryption key itself never leaves the frame, and the frame decrypts only messages addressed to the unlocked identity (the recipient is part of the context). Signing, including a publication or a take-down, always needs a click in the frame. |
| I-10 | Info | Domain separation: the identity key that publishes an inbox key also signs registry, vault, bond, launchpad, recovery and sign-in requests. | **Confirmed.** `Veriq.InboxKey` and `Veriq.InboxMessage` are type hashes of their own, and both digests name the chain and this contract. The ML-KEM seed is derived with its own HKDF labels, and the message key with another. |
| I-11 | Info | AES-GCM with a random 96-bit IV. | **No action.** Every message has a fresh ML-KEM shared secret, so each AES key is used once and an IV collision cannot repeat a key and IV pair. A changed KEM ciphertext decapsulates to an unrelated secret (ML-KEM's implicit rejection), so decryption fails without telling the attacker why. |
| I-12 | Info | Message text is chosen by the sender. | **Handled in the page.** Text is shown with `textContent`, never parsed as HTML. The frame shows the text of a message it signs, as text. |
| I-13 | Info | The contract declared an error, `WrongKey`, that no code path raises. | **Fixed.** Removed. The bytecode, and therefore the address, did not change; the ABI no longer lists it. |
| I-14 | Info | The adversarial suite's check that `core.js` events and call data match the compiled ABIs did not know the new contract. | **Fixed while writing.** The check includes the inbox contract's events and both call builders. |
| I-15 | Info | Without padding, the payload's size gave away the exact length of the text, and whether the message was signed. Found while building the Messages page. | **Fixed.** The plaintext carries the text's length and is padded with zeros so that every payload is a multiple of 256 bytes; `unpack` refuses non-zero padding and a length past the end. A signed message is still at least 3,840 bytes, which the docs say. 11 checks added. |

No finding lets anyone publish or take down a key for an identity without that identity's ML-DSA-44 signature, read a message without the recipient's inbox key, or move ETH or tokens (the contract holds none).

## Properties a reviewer should confirm

1. `_kemKey[identity]` and `versionOf[identity]` change only through `publishKey`, only with a valid ML-DSA-44 signature by that identity's key over the next version, and each signature is usable once.
2. `send` succeeds only to an identity with a published key, for its current version, with a 1,088-byte KEM ciphertext and a 28 to 8,192-byte payload, and changes nothing but `messageCount`.
3. There is no privileged address, no payable function and no external call other than the verifier's `staticcall`.
4. In the browser: the AES key and additional data depend on the chain, contract, recipient, version and sending wallet; the frame signs an `inboxKey` request only for its own derived key or an empty key; and the decryption key is never returned to the page.

## Tests

| Command | What it checks |
| --- | --- |
| `npm run test:inbox` | 96 checks with a test stand-in for the verifier (real ML-KEM-768 and AES-256-GCM) |
| `npm run test:inbox -- --real` | The same 96 checks with real ML-DSA-44 signatures and the real verifier |
| `npm run e2e:signer` | 35 checks of the signer frame, including the inbox key, publication, message signature and decryption |
| `npm run test:adversarial` | 46 tests, including the event and calldata consistency check for every contract |

Gas on a local Shanghai chain with the real verifier:

| Call | Gas |
| --- | --- |
| `publishKey` (one ML-DSA-44 check, 1,184 bytes stored) | 5,181,502 |
| A signed message of 52 characters | 172,284 |
| A short unsigned message (padded to 256 bytes) | 68,629 |
| The longest signed message the site sends (4,000 bytes of text) | 254,214 |
