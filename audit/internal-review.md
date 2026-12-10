# Veriq Protocol contracts: internal security review

| | |
| --- | --- |
| Date | 2026-12-10 |
| Commit | `1525a9fec70d85bdd9e6641454af3f73a93aa94d` ("Mark the site as live on veriqprotocol.com"). The reviewed files are identical at `33b2dc483ba771a3c8e3f1671447a333b8c6ee99` (see the scope notes) |
| Reviewer | Claude (AI-assisted internal review). This is **not** an external audit. |
| Target chain | Robinhood Chain (Arbitrum Orbit L2, chain ID 4663), contracts compiled for EVM Shanghai |
| Deployment status | Not deployed at the time of this review, so every finding could still be fixed before the CREATE2 addresses were fixed. The contracts were deployed afterwards, on 2026-12-10, on Robinhood Chain and its testnet ([deployment record](../contracts/DEPLOYMENTS.md)). |
| Resolution | All findings were fixed or documented on 2026-12-10, before deployment. See [section 9](#9-resolution). |

## 1. Scope

| File | Lines | SHA-256 |
| --- | ---: | --- |
| `contracts/src/MLDSA44Verifier.sol` | 1,167 | `78822d9bc81fa94f83a5259f4cece4c450796132dc158a6baa06b7bf5a615c5c` |
| `contracts/src/IMLDSA44Verifier.sol` (interface + `Veriq` library) | 33 | `8d7fa9c8a4465d73bfc58822ee51c4cda4615c8d6fe0e27b7cb2e28fa3014eca` |
| `contracts/src/VeriqRegistry.sol` | 222 | `2e2529c56a0a911af884da6cf752d7a2da09e06e7fee33240d8316be7ce9c1db` |
| `contracts/src/VeriqVault.sol` | 123 | `2aa76cd0c8aa04c2e86200879c507aefbb9c12c76ecfa1c3c7f96dd22e9d4820` |
| `contracts/PROTOCOL.md` (specification) | | `379245676f346aeba7b1851e79ee11f8d8495858bd84b058e29b8d1dbd1f8837` |
| `src/lib/core.js` (browser digests and ABI, checked against the contracts) | 352 | `f41071ec56e6a7905952e470de56a9a01c9bd600393ba692edc90dbdba7c17df` |
| `contracts/tools/gen-mldsa44.mjs` (generator of the verifier's machine-written sections) | 270 | `8ce6629261f674db773f824080f9fae580fb352fa9a59495986913204967bca1` |

Notes on scope:

- The files above were identical to the commit for the whole review (`git diff` on `contracts/`, `src/lib/core.js` and `PROTOCOL.md` was empty). While the review ran, someone else changed other files and then committed them as `a5d3cd5` ("Sign in with Privy on Connect Wallet": README.md, build.mjs, package.json, public/js/*, src/pages/*, a new `src/privy/`). A second commit, `33b2dc4` ("Add CI …"), followed. Neither commit touches the files above (the SHA-256 hashes were checked again at `33b2dc4`), and solc stays at 0.8.39, so the findings apply unchanged to `33b2dc4`. Their changes were not reviewed. The new CI workflow runs `npm run test:contracts` and `npm run test:mldsa`, not `contracts/test/adversarial.test.mjs`. If that suite is added to CI, it will fail until M-01, L-01 and L-02 are fixed, which is intended. The README statement quoted in M-01 is unchanged in both commits (lines 334–337 at `1525a9f`, 335–338 at `33b2dc4`).
- The committed artifacts in `contracts/out/` were compared with an in-memory compilation of the sources (solc 0.8.39, the settings in `contracts/compile.mjs`): the bytecode of all three contracts matches.
- The generated sections of `MLDSA44Verifier.sol` (Keccak rounds, round constants, zetas, NTT, inverse NTT) were compared with the output of `contracts/tools/gen-mldsa44.mjs`: all five sections match the generator exactly, so there are no hand edits inside them.
- Out of scope: the website (`public/js/*`, pages, build), except where a page shows how the contracts are used (noted where relevant), and the deterministic deployment proxy.

## 2. Summary

No issue was found that lets a third party take vault funds, forge an ML-DSA-44 signature for an honestly generated key, or replay a signed withdrawal, transfer or proof. The verifier matched FIPS 204 in every area reviewed. It returned `false` without reverting for every malformed key or signature tested, including inputs that the existing differential test does not cover.

The most important finding is a design issue in the registry (**M-01**). A wallet's ECDSA key alone can replace or revoke the wallet's ML-DSA-44 identity. Whoever obtains that ECDSA key (by a quantum attack, which is the threat the protocol exists for, or by ordinary key theft) can therefore swap in their own ML-DSA-44 key, then publish "proofs of possession" and make "attested transfers" for the wallet. Those records pass every check in PROTOCOL.md. This contradicts the README's security model. The site's own threat model page does acknowledge it, so the documentation contradicts itself. A tested fix is given below.

| Severity | Count |
| --- | ---: |
| Critical | 0 |
| High | 0 |
| Medium | 1 |
| Low | 2 |
| Informational | 11 |

## 3. Method

1. Manual line-by-line review of all four Solidity files, including the inline-assembly verifier, against FIPS 204 (Algorithms 3, 8, 21, 23, 27–30, 32, 36, 40–42) and against `PROTOCOL.md`, `src/lib/core.js`, the README "Security model" and the site's docs (`src/docs/security/*`, `src/docs/wallet/replace-revoke.html`, `src/docs/cryptography/signed-digests.html`).
2. An attacker's checklist: replay across chains, contracts, functions, wallets and identities; nonce and expiry handling; identity replacement and revocation; front-running; reentrancy (ETH receivers, ERC-777-style hooks); non-standard ERC-20s; vault accounting; integer bounds; ABI decoding; gas griefing; unbounded arrays; events; spec drift.
3. Static analysis with Slither (all detectors), using the project's compiler settings (`--via-ir` for the registry and vault; legacy pipeline with 1,000,000 optimizer runs for the verifier). Every result is triaged in section 7.
4. A new adversarial test suite, `contracts/test/adversarial.test.mjs`, with hostile helper contracts in `contracts/test/Adversarial.sol.txt`. It reuses `chain.mjs` (in-process ganache with Shanghai rules and chain ID 4663) and the browser core bundled with esbuild, as `protocol.test.mjs` does. It compiles the contracts in memory from the sources, so `contracts/out` is neither read nor written. It was run against the current code, with real ML-DSA-44 signatures (`--real`), and against a scratch copy with the fixes proposed here (`VERIQ_CONTRACTS_SRC`, `VERIQ_CORE`).
5. The existing suites were re-run: `npm run test:contracts` (mock and `--real`) and `npm run test:mldsa`.

## 4. Tools and versions

| Tool | Version |
| --- | --- |
| solc (solc-js, as the project uses) | 0.8.39+commit.ce47f2c8 |
| solc native (for Slither, via solc-select 1.2.0) | 0.8.39+commit.ce47f2c8.Linux |
| Slither / crytic-compile | 0.11.6 / 0.4.2 |
| Node.js | 22.23.5 |
| ganache | 7.9.2 (hardfork `shanghai`, chain ID 4663) |
| @noble/post-quantum / @noble/hashes | 0.8.0 / 2.5.0 |
| esbuild | 0.28.2 |

## 5. Findings

| ID | Title | Severity | Status |
| --- | --- | --- | --- |
| M-01 | The wallet's ECDSA key alone can replace or revoke its ML-DSA-44 identity, so attestations and proofs offer no protection once ECDSA is compromised | Medium | **Fixed** (section 9) |
| L-01 | A binding signature has no nonce or expiry: it can be replayed to re-bind a key that has since moved, without the key's consent | Low | **Fixed** (section 9) |
| L-02 | Vault solvency depends on how a token transfers: a token that charges the sender a fee lets one vault spend other vaults' deposits; rebasing tokens are unsupported | Low | **Fixed** for sender-fee tokens; rebasing tokens documented as unsupported (section 9) |
| I-01 | Proofs and transfers share a nonce, and anyone can publish a signed proof: a leaked or exported unpublished proof invalidates a pending transfer | Informational | **Documented** (section 9) |
| I-02 | `MAX_WINDOW` limits the time to expiry at submission, not how long a signature is valid; there is no way to cancel a signed intent | Informational | **Documented** (section 9) |
| I-03 | Expiry checks trust the Orbit sequencer's `block.timestamp` | Informational | **Documented** (section 9) |
| I-04 | Degenerate public keys (for example t1 = 0) are accepted, and anyone can forge signatures for them (inherent to FIPS 204) | Informational | **Documented** (section 9) |
| I-05 | `Veriq.verify` reverts, instead of returning false, when the verifier returns a 32-byte word other than 0 or 1 | Informational | **Fixed** (section 9) |
| I-06 | `verify()` reverts on a malformed ABI envelope: "never reverts" holds only for well-formed calls | Informational | **Documented** (section 9) |
| I-07 | `VeriqVault.withdraw` does not check that the token still has code: withdrawing a destroyed token succeeds and moves nothing | Informational | **Fixed** (section 9) |
| I-08 | With fee-on-transfer tokens, `TransferAttested` reports the signed amount, not the amount received | Informational | **Documented** (section 9) |
| I-09 | Specification and documentation do not match the code in several places | Informational | **Fixed** (section 9) |
| I-10 | Some funds are unrecoverable by design: deposits to an unknown or zero identity, tokens sent directly, forced ETH; vault keys cannot be rotated | Informational | **Documented** (section 9) |
| I-11 | Floating `pragma ^0.8.24`: the deterministic addresses depend on the exact compiler and settings | Informational | **Fixed**: pragma pinned to 0.8.39 (section 9) |

---

### M-01. The wallet's ECDSA key alone can replace or revoke its ML-DSA-44 identity

**Severity: Medium.** Contracts: `VeriqRegistry.register`, `VeriqRegistry.revoke`.

**Description.** `register(publicKey, signature)` needs a signature from the new key over `bindingDigest(msg.sender, id)` and nothing from the key it replaces. `revoke()` needs no ML-DSA-44 signature at all. Both are authorized only by `msg.sender`, that is, by the wallet's secp256k1 key:

```solidity
function register(bytes calldata publicKey, bytes calldata signature) external {
    bytes32 id = Veriq.commitment(publicKey);
    ...
    if (!Veriq.verify(verifier, publicKey, bindingDigest(msg.sender, id), signature)) revert InvalidSignature();
    Identity storage entry = _identities[msg.sender];
    bytes32 previous = entry.id;
    if (previous != bytes32(0)) delete walletOf[previous];   // the old key is never asked
    ...
}
function revoke() external { ... }                            // no ML-DSA-44 signature
```

The attacker the protocol is built against holds the wallet's ECDSA key. With it, the attacker can:

1. generate their own ML-DSA-44 key E and call `register(E, sig_E(binding(wallet, E)))` from the victim's wallet;
2. publish proofs of possession for the victim's wallet signed by E (anyone may submit);
3. send attested transfers from the victim's wallet signed by E, which emit `TransferAttested`.

All of these pass PROTOCOL.md's proof checks 1–4, including check 4 ("`identityOf(wallet)` still names this identity").

There is a second consequence. If the wallet's ECDSA key is compromised, the ML-DSA-44 key holder has no way to release their key from that wallet: only `revoke()` from the wallet can do it. Every other wallet then gets `IdentityInUse` for that key.

**Impact.** No funds held by the contracts are at risk: the vault does not use the registry, and an attacker with the ECDSA key could move the wallet's own funds directly anyway. What breaks is the registry's purpose. Its two products, proofs of possession and attested transfers, are meant to be evidence that ECDSA compromise cannot fake. Anyone who relies on them (a counterparty accepting an attested transfer, a verifier of a proof file, an integrator who resolves a wallet's identity with `identityOf`) can be deceived by exactly the attacker the protocol targets.

The documentation contradicts itself. The README "Security model" (commit 1525a9f, lines 334–337) says: "If an attacker someday derives your ECDSA private key, they still cannot … make an attested transfer or publish a proof in your name, because those need the ML-DSA-44 key too." Three docs pages say the opposite: `src/docs/security/threat-model.html` ("revoke or replace your registered identity, and then send attested transfers with their own ML-DSA-44 key"), `src/docs/security/limitations.html` and `src/docs/wallet/replace-revoke.html`.

The rating is Medium, not High, because no contract-held value is lost and the site's threat model partly documents the behaviour. If the team treats it as accepted design, the README and PROTOCOL.md must still be corrected (see "If the design is kept").

**Reproduction.** These tests in `contracts/test/adversarial.test.mjs` fail today:

- `[M-01] a wallet key alone (e.g. a broken ECDSA key) cannot replace a registered ML-DSA-44 identity`
- `[M-01] a wallet key alone cannot revoke the identity`
- `[M-01] impact: after a wallet-only key swap, the attacker's ML-DSA-44 key cannot publish proofs or attest transfers for alice`
- `[M-01] the ML-DSA-44 key holder can release its key from a wallet whose ECDSA key is compromised`

**Recommended fix.** Every change to an existing binding needs the current ML-DSA-44 key. `register` is only for a wallet's first identity. A new `rotate` needs the new key's binding and an `Unbind` signed by the current key naming the new identity. `revoke` needs an `Unbind` with `next = 0` and can be submitted by anyone, so the key holder can free its key from a compromised wallet. Binding and unbinding consume the wallet nonce, which also fixes L-01. The patch was applied to a scratch copy and tested: all M-01 and L-01 tests pass, and the rest of the suite still passes.

```diff
--- a/contracts/src/VeriqRegistry.sol
+++ b/contracts/src/VeriqRegistry.sol
@@ -14,7 +14,11 @@
 contract VeriqRegistry {
     bytes32 public constant BINDING_TYPEHASH =
-        keccak256("Veriq.Binding(uint256 chainId,address registry,address wallet,bytes32 identity)");
+        keccak256("Veriq.Binding(uint256 chainId,address registry,address wallet,bytes32 identity,uint256 nonce)");
+    /// Signed by the CURRENT key to release a wallet: `next` is the identity replacing it, or 0 to revoke.
+    bytes32 public constant UNBIND_TYPEHASH = keccak256(
+        "Veriq.Unbind(uint256 chainId,address registry,address wallet,bytes32 identity,bytes32 next,uint256 nonce,uint64 expiresAt)"
+    );
     bytes32 public constant PROOF_TYPEHASH = keccak256(
@@ -64,6 +68,7 @@
     error InvalidSignature();
     error NotRegistered();
     error IdentityInUse();
+    error AlreadyRegistered();
     error Expired();
@@ -75,20 +80,46 @@
     /// @notice Digest the ML-DSA-44 key signs to bind itself to `wallet`.
+    /// The binding covers the wallet's current nonce, which registering consumes: a binding signature is single-use.
     function bindingDigest(address wallet, bytes32 identity) public view returns (bytes32) {
-        return keccak256(abi.encode(BINDING_TYPEHASH, block.chainid, address(this), wallet, identity));
+        return keccak256(abi.encode(BINDING_TYPEHASH, block.chainid, address(this), wallet, identity, nonces[wallet]));
+    }
+
+    function unbindDigest(address wallet, bytes32 identity, bytes32 next, uint256 nonce, uint64 expiresAt) public view returns (bytes32) {
+        return keccak256(abi.encode(UNBIND_TYPEHASH, block.chainid, address(this), wallet, identity, next, nonce, expiresAt));
     }
 
-    /// @notice Registers (or replaces) the caller's post-quantum identity. The caller's wallet signs the
+    /// @notice Registers the caller's first post-quantum identity. The caller's wallet signs the
     /// transaction; the ML-DSA-44 key signs the binding digest, so both keys agree to the link.
     function register(bytes calldata publicKey, bytes calldata signature) external {
+        if (_identities[msg.sender].id != bytes32(0)) revert AlreadyRegistered();
+        _bind(publicKey, signature, bytes32(0));
+    }
+
+    /// @notice Replaces the caller's identity. The new key signs the binding and the CURRENT key signs an
+    /// Unbind naming the new identity, so a wallet key alone (e.g. a broken ECDSA key) cannot swap it.
+    function rotate(bytes calldata publicKey, bytes calldata signature, uint64 expiresAt, bytes calldata currentSignature) external {
+        bytes32 previous = _identities[msg.sender].id;
+        if (previous == bytes32(0)) revert NotRegistered();
+        _checkUnbind(msg.sender, previous, Veriq.commitment(publicKey), expiresAt, currentSignature);
+        _bind(publicKey, signature, previous);
+    }
+
+    function _checkUnbind(address wallet, bytes32 identity, bytes32 next, uint64 expiresAt, bytes calldata signature) private view {
+        if (block.timestamp > expiresAt) revert Expired();
+        if (expiresAt > block.timestamp + MAX_WINDOW) revert BadWindow();
+        bytes32 digest = unbindDigest(wallet, identity, next, nonces[wallet], expiresAt);
+        if (!Veriq.verify(verifier, _publicKeys[wallet], digest, signature)) revert InvalidSignature();
+    }
+
+    function _bind(bytes calldata publicKey, bytes calldata signature, bytes32 previous) private {
         bytes32 id = Veriq.commitment(publicKey);
         address holder = walletOf[id];
         if (holder != address(0) && holder != msg.sender) revert IdentityInUse();
         if (!Veriq.verify(verifier, publicKey, bindingDigest(msg.sender, id), signature)) revert InvalidSignature();
+        nonces[msg.sender]++;
 
         Identity storage entry = _identities[msg.sender];
-        bytes32 previous = entry.id;
         if (previous != bytes32(0)) delete walletOf[previous];
         else {
             _directory.push(msg.sender);
@@ -101,10 +132,13 @@
         emit IdentityRegistered(msg.sender, id, previous);
     }
 
-    /// @notice Removes the caller's identity from the registry and the directory.
-    function revoke() external {
-        Identity memory entry = _identities[msg.sender];
+    /// @notice Removes `wallet`'s identity from the registry and the directory. Anyone may submit it; the
+    /// wallet's current ML-DSA-44 key must sign an Unbind with next = 0.
+    function revoke(address wallet, uint64 expiresAt, bytes calldata signature) external {
+        Identity memory entry = _identities[wallet];
         if (entry.id == bytes32(0)) revert NotRegistered();
+        _checkUnbind(wallet, entry.id, bytes32(0), expiresAt, signature);
+        nonces[wallet]++;
         uint256 last = _directory.length - 1;
         uint256 index = entry.slot - 1;
         if (index != last) {
@@ -114,9 +148,9 @@
         }
         _directory.pop();
         delete walletOf[entry.id];
-        delete _identities[msg.sender];
-        delete _publicKeys[msg.sender];
-        emit IdentityRevoked(msg.sender, entry.id);
+        delete _identities[wallet];
+        delete _publicKeys[wallet];
+        emit IdentityRevoked(wallet, entry.id);
     }
```

In `rotate`, both signatures cover the same nonce `n = nonces[wallet]`, and `_bind` then sets it to `n + 1`.

The same change must be made in `src/lib/core.js` (tested with `VERIQ_CORE`). Without it, the two core.js consistency tests in the suite fail, as they should:

```diff
--- a/src/lib/core.js
+++ b/src/lib/core.js
@@ -135,7 +135,8 @@
 const T = {
-  binding: "Veriq.Binding(uint256 chainId,address registry,address wallet,bytes32 identity)",
+  binding: "Veriq.Binding(uint256 chainId,address registry,address wallet,bytes32 identity,uint256 nonce)",
+  unbind: "Veriq.Unbind(uint256 chainId,address registry,address wallet,bytes32 identity,bytes32 next,uint256 nonce,uint64 expiresAt)",
   proof: "Veriq.Proof(uint256 chainId,address registry,address wallet,bytes32 identity,uint256 nonce,uint64 issuedAt,uint64 expiresAt)",
@@ -146,7 +147,12 @@
 export const digests = {
   types: T,
-  binding: ({ chainId, registry, wallet, identity }) => typed("binding", ["uint256", "address", "address", "bytes32"], [chainId, registry, wallet, identity]),
+  // nonce = registry.nonces(wallet) when the binding is submitted; registering consumes it.
+  binding: ({ chainId, registry, wallet, identity, nonce }) =>
+    typed("binding", ["uint256", "address", "address", "bytes32", "uint256"], [chainId, registry, wallet, identity, nonce]),
+  // Signed by the CURRENT key: next = the replacing identity (rotate), or 32 zero bytes (revoke).
+  unbind: ({ chainId, registry, wallet, identity, next, nonce, expiresAt }) =>
+    typed("unbind", ["uint256", "address", "address", "bytes32", "bytes32", "uint256", "uint64"], [chainId, registry, wallet, identity, next, nonce, expiresAt]),
@@ -270,7 +276,9 @@
   registerData: (publicKey, signature) => calldata("register(bytes,bytes)", ["bytes", "bytes"], [publicKey, signature]),
-  revokeData: () => calldata("revoke()"),
+  revokeData: (wallet, expiresAt, signature) => calldata("revoke(address,uint64,bytes)", ["address", "uint64", "bytes"], [wallet, expiresAt, signature]),
+  rotateData: (publicKey, signature, expiresAt, currentSignature) =>
+    calldata("rotate(bytes,bytes,uint64,bytes)", ["bytes", "bytes", "uint64", "bytes"], [publicKey, signature, expiresAt, currentSignature]),
```

These also need updating (not done, out of scope): `public/js/identity.js` (read the nonce before signing a binding; sign an Unbind with the current key to replace or revoke), `contracts/test/protocol.test.mjs` (it calls `register` again and `revoke()`), `PROTOCOL.md`, `src/docs/wallet/replace-revoke.html`, `src/docs/cryptography/signed-digests.html` and the threat-model page.

*Trade-off.* With this fix, a wallet whose ML-DSA-44 key is lost can never change or remove its identity. It can still use another wallet, and the vault is unaffected. If that is unacceptable, add a slow ECDSA-only recovery path: `requestReset()` records `resetAfter = now + 7 days` and emits an event; the current key can cancel it with a signed `Unbind` submitted by anyone; `finalizeReset()` only works after the delay. A watcher then has a week to react, instead of no time at all.

*If the design is kept.* At minimum: fix the README "Security model" statement. Add to PROTOCOL.md's proof checks that `identityOf` only shows the current binding, and that a verifier must look at `registeredAt` and the `IdentityRegistered`/`IdentityRevoked` history before treating a proof or attested transfer as protected against ECDSA compromise.

---

### L-01. A binding signature has no nonce or expiry and can be replayed

**Severity: Low.** Contract: `VeriqRegistry.register` / `bindingDigest`.

**Description.** `bindingDigest(wallet, identity)` covers only the chain ID, the registry, the wallet and the identity. Once a key K has signed a binding for wallet W, that signature (public in W's `register` transaction) stays valid forever for W. `src/docs/cryptography/signed-digests.html` says so ("The Binding digest has no nonce or expiry"), but PROTOCOL.md claims "Nonces only increase, so a signature cannot be replayed."

**Impact.** Whoever controls W can re-bind K to W whenever K is free, without K's current consent. Example: K's holder moves K from W to W2, later releases it from W2 to move it to W3, and W front-runs W3 by replaying its old binding. W3 then gets `IdentityInUse`, and K is held by a wallet its owner left (squatting). Revocation is not durable either: replaying the old signature undoes it. Only the wallet that was once legitimately bound can do this, and it gains no signing power over K, so the impact is denial of service and false records. This becomes more relevant once M-01 is fixed, because a key-signed revoke could otherwise be undone by the wallet's ECDSA key alone.

**Reproduction.** These fail today:

- `[L-01] a binding signature is single-use: replaying a register() call after that binding was revoked fails`
- `[L-01] a wallet the key has left cannot reclaim it with a stale binding signature and lock out the key's next wallet`

**Recommended fix.** Bind the wallet nonce into the binding digest and consume it on registration. The `BINDING_TYPEHASH`, `bindingDigest` and `nonces[msg.sender]++` lines of the M-01 diff do this. On its own (without the rest of M-01):

```diff
-        keccak256("Veriq.Binding(uint256 chainId,address registry,address wallet,bytes32 identity)");
+        keccak256("Veriq.Binding(uint256 chainId,address registry,address wallet,bytes32 identity,uint256 nonce)");
 ...
-        return keccak256(abi.encode(BINDING_TYPEHASH, block.chainid, address(this), wallet, identity));
+        return keccak256(abi.encode(BINDING_TYPEHASH, block.chainid, address(this), wallet, identity, nonces[wallet]));
 ...
         if (!Veriq.verify(verifier, publicKey, bindingDigest(msg.sender, id), signature)) revert InvalidSignature();
+        nonces[msg.sender]++;
```

In that case `revoke()` should also run `nonces[msg.sender]++`. Otherwise a binding signed before a revoke, and never submitted, stays valid after it.

---

### L-02. Vault solvency depends on how a token transfers

**Severity: Low.** Contract: `VeriqVault.withdraw` (and `depositToken`).

**Description.** `depositToken` credits what the vault actually received, which is correct. `withdraw`, however, debits exactly `amount` and assumes the token takes exactly `amount` from the vault. Two kinds of token break that:

- **Sender-side fees** (the sender loses `amount + fee`, the recipient gets `amount`). Each withdrawal takes more from the vault than it debits, and the difference comes out of other vaults holding the same token.
- **Negative rebases** (stETH- or AMPL-style shares). The vault's balance shrinks under fixed accounting. Positive rebases leave a surplus that nobody can recover.

Accounting is kept per token, so other assets are never affected.

**Impact.** For an affected token, the first withdrawers are paid in full and the last ones cannot withdraw (the token transfer reverts). In the test, A and B deposit 100 each of a 10% sender-fee token; A withdraws 100; the vault holds 90 but owes 100; B's withdrawal of 90 fails. Anyone can deposit any token for any identity, but only holders of that particular token are exposed.

**Reproduction.** This fails today:

- `[L-02] a token that takes more than \`amount\` from the vault (sender-side fee) must not make other vaults insolvent`

`[L-02 documents] negative rebase: …` passes and records the rebase case, which no simple patch fixes.

**Recommended fix.** Measure what actually left the vault and charge any excess to the withdrawing vault. Also refuse to call a token address that has no code (I-07). Tested: the L-02 test passes, and the vault accounting fuzz test and all token tests still pass.

```diff
--- a/contracts/src/VeriqVault.sol
+++ b/contracts/src/VeriqVault.sol
@@ -116,8 +116,19 @@
             (bool ok,) = to.call{value: amount}("");
             if (!ok) revert TransferFailed();
         } else {
+            if (asset.code.length == 0) revert TransferFailed();
+            uint256 before = IERC20Min(asset).balanceOf(address(this));
             (bool ok, bytes memory data) = asset.call(abi.encodeCall(IERC20Min.transfer, (to, amount)));
             if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert TransferFailed();
+            // A token that takes more than `amount` from the vault (a sender-side fee) is charged to this
+            // vault, not to the other vaults holding the same token.
+            uint256 spent = before - IERC20Min(asset).balanceOf(address(this));
+            if (spent > amount) {
+                uint256 extra = spent - amount;
+                if (balanceOf[identity][asset] < extra) revert InsufficientBalance();
+                balanceOf[identity][asset] -= extra;
+                totalHeld[asset] -= extra;
+            }
         }
     }
```

The writes after the external call are covered by `nonReentrant`, and `deposit()`, the only unguarded entry point, does not touch token balances. Slither reports them as `reentrancy-no-eth` / `reentrancy-balance`; these are false positives here. Rebasing tokens would need share-based accounting. Document them as unsupported (the site's deposit form could warn).

---

### I-01. Shared nonce plus permissionless `publishProof`

`publishProof` can be submitted by anyone, and proofs share one nonce sequence per wallet with attested transfers. A signed proof that has not been published yet is a live claim on the current nonce until it expires. That includes a proof exported as a file: the site's verifier accepts "not published on-chain" proof files. Whoever holds it can publish it at any time in its window (up to one day). This consumes the nonce, and a transfer the user signed meanwhile for the same nonce fails with `InvalidSignature`. Nothing is lost; the user signs again. *Test:* `[I-01 documents] an unpublished proof can be published by anyone and consumes the nonce shared with a pending transfer`. *Recommendation:* document it, publish proofs before sharing them, or give proofs their own nonce sequence.

### I-02. `MAX_WINDOW` bounds the time to expiry at submission, not the validity period

`_attest` and `withdraw` check `now <= expiresAt <= now + 1 day` when the transaction runs, and the digests carry no "not before" time. A signature with `expiresAt` 30 days ahead is rejected today and accepted on day 29, as long as the nonce has not moved. PROTOCOL.md's "a window may be at most one day" reads as a limit on validity, which it is not. There is also no cancel function: a signed withdrawal is a bearer instruction until it expires or its nonce is used, and moving the vault nonce means signing and executing another withdrawal. *Test:* `[I-02 documents] MAX_WINDOW bounds the time left at submission, …`. *Recommendation:* document it, or add `issuedAt` to the Transfer and Withdraw digests and apply the same rule as proofs (`issuedAt <= now + CLOCK_SKEW`, `expiresAt - issuedAt <= MAX_WINDOW`).

### I-03. Expiry checks trust the sequencer's timestamp

On Arbitrum Orbit chains the sequencer chooses `block.timestamp` within the SequencerInbox's `maxTimeVariation` (by default up to 24 hours behind and 1 hour ahead of L1). A misbehaving sequencer could therefore execute an "expired" intent up to about a day late. Slither's `timestamp` results point at these checks. *Recommendation:* document the sequencer as trusted for expiries; keep windows short.

### I-04. Degenerate public keys can be forged by anyone

FIPS 204 does not validate public keys. For a key whose t1 is zero, `w = A·z − c·t1·2^d = 0` when z = 0, so `c~ = H(mu ‖ w1Encode(0))` and the signature `(c~, z = 0, no hints)` is valid for any message. Both noble and `MLDSA44Verifier` accept it. Nobody can do this against an honestly generated key, and the owner of a degenerate key only exposes themselves. However, a vault is named by a hash, so a depositor cannot see the key behind it before the first withdrawal. *Test:* `[I-04 documents] degenerate public key (t1 = 0): anyone can forge signatures …`, which also empties a vault funded for that identity using a forged withdrawal. *Recommendation:* document it. Clients should create keys only with `ml_dsa44.keygen` and should not deposit to identities they did not get from their owner. Rejecting an all-zero t1 on-chain would only block this one case.

### I-05. `Veriq.verify` reverts on a non-boolean return word

The library comment says a verifier that "returns malformed data counts as a failed verification". For a 32-byte word other than 0 or 1, `abi.decode(data, (bool))` reverts with empty data instead of returning false. It still fails closed, and the deployed verifier only returns 0 or 1. *Test:* `[I-05 documents] a verifier that returns malformed data fails closed`. *Fix* (tested; mode 0 then reverts with `InvalidSignature`):

```diff
--- a/contracts/src/IMLDSA44Verifier.sol
+++ b/contracts/src/IMLDSA44Verifier.sol
@@ -28,6 +28,6 @@
         if (!success || data.length != 32) return false;
-        ok = abi.decode(data, (bool));
+        ok = abi.decode(data, (uint256)) == 1; // a non-boolean word is a failed verification, not a revert
```

### I-06. `verify()` reverts on a malformed ABI envelope

Solidity's calldata decoder reverts when an offset or length points outside the calldata. So "returns false, never reverts, on malformed input" (PROTOCOL.md and the interface comment) holds for well-formed calls with bad key or signature bytes, not for broken encodings. `Veriq.verify` always encodes correctly and treats a revert as `false`, so the registry and vault are unaffected. Non-canonical but valid encodings (reordered tails, dirty padding) verify correctly. *Tests:* `[I-06 documents] a malformed ABI envelope …`, `non-canonical ABI encoding …`. *Recommendation:* reword the comment.

### I-07. No code check on the token in `withdraw`

`depositToken` and `transferToken` refuse code-less token addresses; `withdraw` does not. For a token whose code was removed after a deposit (a pre-Cancun `SELFDESTRUCT`, or a destroyed metamorphic token), `asset.call(transfer)` succeeds with empty return data. The vault then debits the balance and sends nothing. Only the withdrawing identity's record of a dead token is affected. Under EIP-6780 (Cancun) this needs a token destroyed in the transaction that created it. *Test:* `[I-07 documents] a token whose code is gone …` (today: "SUCCEEDED and moved nothing"; with the L-02 patch: `TransferFailed`). *Fix:* the `asset.code.length` line in the L-02 diff.

### I-08. Fee-on-transfer tokens and `TransferAttested`

`transferToken` emits the signed `amount`; with a fee-on-transfer token the recipient receives less (90 of 100 in the test). The attestation is about intent, not receipt. *Test:* `[I-08 documents] fee-on-transfer token: …`. *Recommendation:* document it, or emit the recipient's balance change.

### I-09. Specification and documentation mismatches

- README "Security model" vs the docs' threat model on identity replacement (M-01).
- PROTOCOL.md "Nonces only increase, so a signature cannot be replayed": binding signatures have no nonce (L-01).
- PROTOCOL.md "A window (expiresAt − now) may be at most one day": for proofs the bound is `expiresAt − issuedAt ≤ 1 day` with `issuedAt ≤ now + 10 min`, so `expiresAt` can be up to 1 day + 10 minutes after now. `CLOCK_SKEW` is not in PROTOCOL.md. See I-02 for transfers and withdrawals.
- PROTOCOL.md and `IMLDSA44Verifier`: "never reverts" (I-06); "malformed data counts as failed" (I-05).
- `src/docs/developers/proof-format.html` describes signing as deterministic (`extraEntropy: false`); `core.js` `pq.sign` uses noble's default. This does not affect the contracts.
- `MLDSA44Verifier.verify` is declared `view`, but it could be `pure` (compiler warning). This is harmless.

### I-10. Funds that are unrecoverable by design

There is no owner and no sweep function. Unrecoverable: ETH or tokens deposited for an identity nobody holds (including `bytes32(0)`); tokens sent straight to the vault or registry, including a withdrawal or attested transfer whose `to` is the vault or registry itself; ETH forced in with `SELFDESTRUCT` or as block rewards; surplus from positive rebases. Vault identities cannot be rotated: if a vault key leaks, the only defence is to withdraw first, racing the attacker. *Recommendation:* document these. The site's deposit form could refuse the zero identity.

### I-11. Floating pragma and deterministic addresses

All files use `pragma solidity ^0.8.24`, while the CREATE2 addresses depend on the exact bytecode, and therefore on the exact compiler and settings. `package-lock.json` pins solc 0.8.39 and `compile.mjs` pins the settings. *Recommendation:* pin `pragma solidity 0.8.39;` (or document the build pin next to the addresses), so that a rebuild with another compiler cannot silently produce different addresses.

## 6. Tests

New files (no other files were modified):

- `contracts/test/adversarial.test.mjs`: 46 tests (38 on registry, vault and core.js logic; 8 on the real verifier). Run it with `node contracts/test/adversarial.test.mjs`. It prints a pass/fail line per test, a summary and the list of failing tests, and exits non-zero on any failure. Options: `--real` (real ML-DSA-44 signatures for the registry and vault tests, about 8 minutes), `--skip-verifier`, `VERIQ_CONTRACTS_SRC`, `VERIQ_CORE`, `ADV_SEED`, `ADV_ONLY=<regex>`.
- `contracts/test/Adversarial.sol.txt`: the helper contracts. `Reenterer` is a generic reentrant ETH receiver and ERC-777-style hook target. `GasHungryReceiver`, `GasBurnerVerifier` and `WeirdVerifier` (malformed return data) are the other non-token doubles. The tokens are `KillableToken`, `FeeOnTransferToken`, `SenderFeeToken`, `NoReturnToken`, `FalseToken`, `RevertOnZeroToken`, `HookToken` (ERC-777-style hooks) and `RebasingToken`. The file is named `.sol.txt` like `MockVerifier.sol.txt`, so `compile.mjs` never picks it up.

Results:

| Run | Result |
| --- | --- |
| Current code, mock verifier + real-verifier section (default) | 39 passed, 7 failed: the 4 × M-01, 2 × L-01 and 1 × L-02 tests. About 80 s |
| Current code, `--real` (real ML-DSA-44 signatures for every registry and vault test, plus the verifier section) | 39 passed, 7 failed: the same 7 tests. About 9 minutes. (A first `--real` run also failed the nonce gas sweep: real signatures cost more calldata gas, so the first successful withdrawal needed 2.55 M gas while the sweep stopped at 2.4 M. That was a test bound, not a contract issue; the sweep now goes up to 6 M and passes in both modes.) |
| Fixed copy (diffs above), current core.js, `--skip-verifier` | 36 passed, 2 failed: the core.js binding digest and `revoke()` selector checks, as expected until core.js changes |
| Fixed copy + core.js diff, `--skip-verifier` | 38 passed, 0 failed |
| `npm run test:contracts` (existing) | 57 passed, 0 failed (mock); 57 passed, 0 failed (`--real`) |
| `npm run test:mldsa` (existing, `MLDSA_SEED=a11ce0b5e55ed000`) | 147 passed, 0 failed (valid 25, byte flip 43, wrong length 8, malformed hint 65, z bound 6). `verify` = 4,191,357 gas inside STATICCALL. The test rewrites `contracts/out` through `compile()`; the files came out byte-identical, so nothing changed |

Gas measured with the real verifier (ganache, Shanghai): one `verify()` with a 32-byte message ≈ 4.27 M (`eth_estimateGas`); `register` 5.33 M, `publishProof` 4.52 M, `transfer` 4.40 M, `transferToken` 4.42 M, vault `withdraw` 4.33 M. All fit within Arbitrum's 32 M per-transaction limit. Runtime sizes: verifier 14,787 bytes, registry 7,414 bytes (9,041 bytes with the M-01 patch), vault 2,979 bytes, all under 24,576.

## 7. Slither triage

Slither 0.11.6 with all detectors, run per file with the project's settings. There were 153 results: verifier 131, registry 12, vault 9, and 1 for the interface file (a duplicate of a registry result). None is an exploitable issue.

| Detector (impact / confidence) | Where | # | Triage | Reason |
| --- | --- | ---: | --- | --- |
| `arbitrary-send-eth` (High/Med) | `VeriqVault.withdraw` `to.call{value: amount}` | 1 | False positive | `to` and `amount` are covered by the ML-DSA-44 signature over the Withdraw digest; whoever submits cannot change them (test: withdraw replay matrix). |
| `reentrancy-balance` (High/Med) | `VeriqVault.depositToken`: `balanceOf` read before `transferFrom` | 1 | False positive | This is the intended balance-difference pattern. The function is `nonReentrant`, and `received` is computed after the call. Tests: ERC-777 sender-hook reentry gets `Reentrancy()`; fee-on-transfer credits the received amount. |
| `incorrect-equality` (Med/High) | Registry `entry.id == bytes32(0)` (`revoke`, `publishProof`, `_attest`); vault `received == 0` | 4 | False positive | Checks for exact sentinel values; no balance or timestamp equality is involved. |
| `divide-before-multiply` (Med/Med) | Verifier `finishRow`: `r1 = (r + 95231) / 190464`, then `r1 * 190464` | 1 | False positive | This is intended: r1 = HighBits(r) (Decompose, FIPS 204 Alg. 36), and `r1 * 2γ2` rebuilds `r − r0` to test the sign of r0 in UseHint (Alg. 40). It was checked by hand, including the r1 = 44 corner. |
| `write-after-write` (Med/High) | Verifier `chainStep`: `busy` set at lines 937 and 940 | 1 | False positive | Line 937 is followed by `leave`. Slither does not model Yul `leave`. |
| `reentrancy-benign` (Low/Med) | Vault `depositToken` writes after `transferFrom` | 1 | False positive | Inside `nonReentrant`; the credit must follow the measured transfer. |
| `missing-zero-check` (Low/Med) | Registry `transfer`/`transferToken` `to`; vault `withdraw` `to` | 3 | Informational | `to` is chosen and signed by the key holder; a zero recipient burns ETH (most tokens revert). This could be refused in the UI. |
| `timestamp` (Low/Med) | Registry `_attest`, `_checkWindow`, `revoke`, `publishProof`; vault `withdraw` | 5 | Informational (I-03) | The expiry checks are intended. The `revoke` and `publishProof` entries compare struct fields, not timestamps (Slither taint over-approximation). |
| `low-level-calls` (Info) | `Veriq.verify` staticcall; registry ETH/token calls; vault token/ETH calls | 7 | Informational | Intended: fail-closed verifier call, and handling of tokens that return no data or false. Each path is tested with no-return, false-returning and code-less tokens. |
| `assembly` (Info) | `MLDSA44Verifier` | 21 | Informational | By design; reviewed by hand (section 8). |
| `too-many-digits` (Info) | `MLDSA44Verifier` | 108 | Informational | Generated constants (Keccak lane masks, zetas, `K = q·2^64`); they match the generator byte for byte. |
| Compiler warning | `MLDSA44Verifier.verify` could be `pure` | 1 | Informational | Harmless (I-09). |

Slither on the patched copy reports the same classes, plus `reentrancy-no-eth`/`reentrancy-balance` for the L-02 balance-delta lines in `withdraw` (false positives under `nonReentrant`, see L-02). It finds nothing new in the registry patch apart from the same `incorrect-equality` and `timestamp` patterns in `rotate`/`revoke`.

## 8. Checked, no issue found

**Replay and domain separation.**
- Every digest includes the chain ID, the contract address and a type hash that differs per kind.
- Proof, Transfer and Withdraw digests include the wallet or identity, a nonce and the expiry. The Binding digest has no nonce (L-01).
- Tested and rejected: a proof replayed on another registry, with chain ID 1, for another wallet, with another identity or nonce, or with a changed window; binding, proof, transfer and withdraw signatures submitted to one another's functions; an ETH attestation used as a token transfer; a withdraw signature on another vault, or with another identity, key, asset, recipient, amount, expiry or chain ID; duplicate submission.
- An attested transfer is bound to `msg.sender`.
- Deterministic deployment gives the same addresses on every chain, but the chain ID keeps the digests apart.

**Nonces.**
- Each failure path reverts the whole transaction, so a nonce is never consumed by a failed attempt. That covers a bad signature, a verifier starved of gas (a gas sweep with a gas-burning verifier), a recipient starved of gas, a reverting recipient, false-returning or code-less tokens, and a token that reverts on zero amounts.
- The registry nonce is never reset by revoke or re-registration.
- `publishProof` and `_attest` increment the nonce before verifying and before any external call (CEI holds). The vault increments its nonce after verification and before the external call.

**Reentrancy.**
- Vault: `withdraw` and `depositToken` are `nonReentrant`, and both ETH and token paths update state before the external call. A reentrant receiver gets `Reentrancy()`; ERC-777-style sender and receiver hooks are blocked; reentering the unguarded `deposit()` keeps `totalHeld == Σ balances == ETH held`.
- Registry: no balances are held. A reentrant receiver of an attested ETH transfer cannot reuse the nonce in flight (it gets `InvalidSignature`).

**ERC-20 behaviour.**
- Tokens that return no data, return false, have no code, revert on zero, take a fee on transfer, or have hooks all behave as expected; the exceptions are L-02, I-07 and I-08.
- Return data shorter than 32 bytes, or a non-bool word, makes the call revert (it fails closed).

**Vault accounting.**
- `Σ balanceOf == totalHeld ≤ actual holdings` held across 50 random deposits and withdrawals of ETH, a standard token, a fee-on-transfer token and a no-return token.
- Withdrawals check the balance first; arithmetic is checked (0.8).

**Registry directory and arrays.**
- The swap-and-pop slot bookkeeping held across 60 random register, replace and revoke operations on 5 wallets and 7 keys. After every step the size, uniqueness and identities were right, and `walletOf` pointed back (or was cleared for unbound keys).
- `directory`/`proofsOf` paging cannot overflow and does not revert for extreme `start`/`count`.
- No unbounded loop exists in a state-changing function; `revoke` is O(1). Only a key holder can grow its own `_proofs`. Directory spam costs a full ML-DSA-44 registration (about 5.3 M gas) per entry and only affects off-chain listing.
- `uint32` slot and `uint64` timestamp casts cannot overflow in practice.

**ABI and lengths.**
- `Veriq.verify` rejects keys that are not 1,312 bytes and signatures that are not 2,420 bytes before any external call. The verifier checks again.
- The commitment is over the decoded key bytes only (padding is ignored).
- `withdraw` checks `sha256(PREFIX ‖ publicKey) == identity` before verifying.

**Events.**
- `IdentityRegistered` carries the previous identity (zero on first registration) and `IdentityRevoked` the removed one; `Withdrawn` carries the consumed nonce and the signed digest; `Deposited` carries the amount actually received (all tested). `ProofPublished` and `TransferAttested` carry the nonce, digest and signature (reviewed; `TransferAttested` amount: I-08).
- `TransferAttested`/`Withdrawn` are emitted before the external call, in the same transaction, so a failed transfer emits nothing.

**Spec, core.js and contracts.**
- The core.js digests equal the contracts' `*Digest()` at type extremes (uint64 and uint256 maxima).
- core.js `EVENTS` signatures exist in the compiled ABIs, and every core.js calldata builder's selector exists in the contracts.
- The identity commitment matches.

**Verifier, FIPS 204.**
- Lengths are checked first.
- pk and sig decoding (Alg. 23, 27) read only the intended bytes; over-reads into the next ABI field are masked off.
- HintBitUnpack (Alg. 21) matches step by step: per-row bound `y[ω+i] ∈ [Index, ω]`, strictly increasing indices within a row, zero padding.
- The z bound: `79 ≤ x ≤ 262065 ⇔ ‖z‖∞ ≤ γ1 − β − 1 = 130993`, checked for all 1,024 coefficients before any hashing.
- tr = H(pk, 64) uses 10 blocks with correct padding. μ = H(tr ‖ 0x00 ‖ 0x00 ‖ M, 64) handles any message length, including the case where `0x1f` and `0x80` share a byte.
- SampleInBall (Alg. 29) is correct: sign bits, the rejection rule, τ = 39, and resumption across squeeze blocks. The multi-block path cannot be reached with valid signatures (it would need about 128 rejected bytes) and was reviewed by hand.
- ExpandA uses the byte order ρ ‖ s ‖ r (Alg. 32), and RejNTTPoly uses 23-bit candidates below q. The fast-path carry argument holds.
- Lazy reduction bounds: forward NTT outputs stay below 10q; accumulators below 2^52; the inverse NTT's sum branch stays below 2^58 against an underflow guard `K = q·2^64` (about 2^87); the last inverse layer reduces fully. No overflow is possible.
- Decompose and UseHint (Alg. 36, 40) are correct, including r1 = 44 → 0 and r0 = 0. w1Encode packs 6 bits; the c̃ comparison covers all 32 bytes.
- The memory map has no overlapping regions, and fresh-memory assumptions hold because each call is a new external call.
- Encodings are canonical (strict hint encoding, bijective z), and the protocol does not rely on signatures being non-malleable.
- Results not covered by `mldsa.test.mjs` and confirmed here: a 5,373-byte message, non-canonical ABI encodings, random and all-0 / all-0xff keys and signatures, and the most extreme in-bound z together with all-1023 or all-0 t1. In each case the result matched noble and there was no revert.

**Deployment and administration.**
- There is no owner, admin, upgrade path, `selfdestruct` or `delegatecall`.
- A missing verifier (no code at the address) makes every verification fail closed.
- The CREATE2 addresses depend on the verifier address through the constructor argument, so a registry or vault built against another verifier gets a different address.

## 9. Resolution

All findings were addressed on 2026-12-10, before any deployment, in the commit "Fix the internal security review's findings before deployment". The team took the strict fix for M-01 rather than keeping the design. Sections 1–8 above are left as written at review time; this section records what changed and how it was checked.

### 9.1 Status per finding

| ID | Status | What changed |
| --- | --- | --- |
| M-01 | Fixed | `register` is now only for a wallet's first identity (`AlreadyRegistered` otherwise). A new `rotate(publicKey, signature, expiresAt, currentSignature)` needs the new key's Binding and an `Unbind` signed by the current key that names the new identity as `next`. `revoke(wallet, expiresAt, signature)` needs an `Unbind` from the current key with `next = 0`, and anyone may submit it, so the key holder can free its key from a wallet whose ECDSA key is lost or broken. The wallet's ECDSA key alone can no longer replace or remove an identity. |
| L-01 | Fixed | `Veriq.Binding` now includes the wallet nonce, and `register`, `rotate` and `revoke` consume it. A binding signature is single-use, and a revoke cannot be undone by replaying an old binding. |
| L-02 | Fixed (sender-fee tokens); documented (rebasing) | `withdraw` measures the vault's token balance before and after the transfer and charges anything taken beyond `amount` to the withdrawing identity (it reverts with `InsufficientBalance` if that identity cannot cover it). The check is written as `before > left && before - left > amount`, so a token that pays the vault during the transfer cannot cause an underflow. Rebasing tokens are documented as unsupported in PROTOCOL.md "Limits and trust assumptions". |
| I-01 | Documented | PROTOCOL.md proof checks: an unpublished proof is a live claim on the wallet nonce until it expires; publish proofs before sharing them. |
| I-02 | Documented | PROTOCOL.md says what `MAX_WINDOW` bounds (time to expiry at submission) and how proof windows use `CLOCK_SKEW`. No `issuedAt` was added to Transfer or Withdraw. |
| I-03 | Documented | PROTOCOL.md "Limits and trust assumptions": the sequencer's timestamp is trusted for expiries; keep windows short. |
| I-04 | Documented | Same section: degenerate keys, create keys only with `ml_dsa44.keygen`, deposit only to identities received from their owner. |
| I-05 | Fixed | `Veriq.verify` decodes the return word as `uint256` and accepts only `1`. A non-boolean word is now a failed verification, not a revert. |
| I-06 | Documented | The interface comment and PROTOCOL.md now say that `verify` returns false for well-formed calls with bad key or signature bytes, and may revert on a broken ABI envelope (which `Veriq.verify` never builds and treats as false). |
| I-07 | Fixed | `withdraw` reverts with `TransferFailed` when the token address has no code. |
| I-08 | Documented | PROTOCOL.md: `TransferAttested.amount` is the signed intent, not what the recipient received. |
| I-09 | Fixed | README, PROTOCOL.md and the docs pages now agree with the code: identity changes need the ML-DSA-44 key, binding signatures carry a nonce, window and `CLOCK_SKEW` rules, verifier revert semantics, and proof-format signing (deterministic only for the published test fixture; the site signs hedged, noble's default). `MLDSA44Verifier.verify` stays `view`: making it `pure` changes nothing on-chain and would only touch the ABI. |
| I-10 | Documented | PROTOCOL.md lists the funds that cannot be recovered (no owner, no sweep; vault identities cannot rotate). The site's vault form refuses a deposit to the all-zero identity. |
| I-11 | Fixed | Every contract now uses `pragma solidity 0.8.39;`. The verifier's bytecode is unchanged by this, so its address is unchanged. |

### 9.2 Change made after the review

One change goes beyond the review's recommendations, and it was not part of the reviewed code:

- **`transferCount(wallet)`** (a new public counter, incremented in `_attest` for ETH and token attested transfers). With the fix, the wallet nonce also counts bindings, rotations and revocations, so the Scanner can no longer use the nonce as a count of attested transfers. It now reads `transferCount`. The protocol tests check the counter after ETH and token transfers and that it is unchanged by proofs, rotation and revocation.

Website changes that follow from the fix (outside the review's scope, listed for completeness):

- Identity page: a wallet already linked to another key gets a "Replace with this key" form. It asks for the previous key's backup file and passphrase, decrypts it in the worker, signs the `Unbind`, and wipes the secret key afterwards. Revoke signs an `Unbind` with `next = 0`.
- Verify page: recovers registered keys from both `register` and `rotate` calldata.
- Scanner: counts attested transfers with `transferCount`.
- Vault: refuses a deposit to the all-zero identity.
- `src/lib/core.js`: `digests.binding` takes `nonce`; new `digests.unbind`, `registry.rotateData`, `registry.revokeData` and `registry.transferCount`.

### 9.3 Code after the fix

| File | Lines | SHA-256 |
| --- | ---: | --- |
| `contracts/src/MLDSA44Verifier.sol` | 1,167 | `fdecc5ba20a68294a5e6a1fc14f908b80e80b7af0d21a61444cec8f186ef4c91` |
| `contracts/src/IMLDSA44Verifier.sol` | 35 | `f9f417e0264a3f5eef0a01c0ec1016577015876685736c019c1707df2879172d` |
| `contracts/src/VeriqRegistry.sol` | 265 | `35f7b8c4e4110acae969836e3986a376dea1cfb9a13d6d6175dc5b741fa0ef2d` |
| `contracts/src/VeriqVault.sol` | 134 | `32ef3e5584b75874e207eb3921145637cd9f406bd55023a7bc7c357b3b3e0dba` |
| `contracts/PROTOCOL.md` | 189 | `78d63668141b0d7616aa09d22ae83768d5b5007838df4dd72e6c7709ce085b36` |
| `src/lib/core.js` | 365 | `fe83d883819530f4bbcedf80c5dd986076a4ef3ce78b24bc868856a1a88fa824` |
| `contracts/tools/gen-mldsa44.mjs` (unchanged) | 270 | `8ce6629261f674db773f824080f9fae580fb352fa9a59495986913204967bca1` |

Type hashes:

- `Veriq.Binding(uint256 chainId,address registry,address wallet,bytes32 identity,uint256 nonce)` = `0xdccdff4cc3ad9508d5bd4ee132b277b374468bfea74d98dd4365421f34429ad0`
- `Veriq.Unbind(uint256 chainId,address registry,address wallet,bytes32 identity,bytes32 next,uint256 nonce,uint64 expiresAt)` = `0x4e8065888d23a8d7be4a97659cbdc526cff4d430b59af78fe24c4db6a8f289ae`

Deterministic addresses (CREATE2 through `0x4e59b44847b379578588920ca78fbf26c0b4956c`, salt `keccak256("veriq-protocol/v1")`). The registry and vault changed, so their addresses changed:

| Contract | Address | Runtime size |
| --- | --- | ---: |
| `MLDSA44Verifier` (unchanged) | `0xa11dc29f0ad03c5270ccdbd562b5fd950ea8a832` | 14,787 bytes |
| `VeriqRegistry` | `0x0c66a3312d3db14fbffbd2d08f1a9cd487760e5a` | 9,142 bytes |
| `VeriqVault` | `0x57f5601c7ebf1a6717e01179132fff7f057ef10b` | 3,342 bytes |

All three stay under the 24,576-byte limit.

### 9.4 Tests after the fix

| Run | Result |
| --- | --- |
| `npm run test:adversarial` (this review's suite, now in CI) | 46 passed, 0 failed. The M-01, L-01 and L-02 tests that failed at review time now pass. |
| `npm run test:adversarial -- --real` (real ML-DSA-44 signatures for every registry and vault test) | 46 passed, 0 failed. About 9 minutes. The dead-token withdrawal now reverts with `TransferFailed` (I-07), and a verifier returning malformed data now gives `InvalidSignature` in all four modes (I-05). |
| `npm run test:mldsa` (`MLDSA_SEED` printed by the run) | 147 passed, 0 failed (valid 25, byte flip 43, wrong length 8, malformed hint 65, z bound 6). The verifier's bytecode is unchanged by the fix. |
| Reproducibility | `node contracts/tools/gen-mldsa44.mjs` leaves `MLDSA44Verifier.sol` unchanged, and `npm run contracts` rewrites `contracts/out/` byte for byte. |
| `npm run test:contracts` (mock verifier) | 78 passed, 0 failed. The suite grew from 57 checks: binding and unbind digests, first-registration only, rotate and revoke (bad and expired signatures, wrong `next`, wrong signer, relayer-submitted revoke, replays of the revoke and of the old binding, re-registration after revoke), and `transferCount`. |
| `npm run test:contracts -- --real` (real ML-DSA-44 signatures) | 78 passed, 0 failed |
| Identity page end to end (Playwright, local chain with the real verifier, the site's own worker and wallet code) | 16 of 16 checks passed: register; revoke signed by the key; register again; a second device sees "linked to another key" and no Register button; a wrong passphrase and a wrong backup file are refused; rotate with the previous key's approval; the first device then sees "linked to another key"; publish a proof with the new key; revoke with the new key; no page errors. The wallet nonce moved 1 → 2 → 3 → 4 → 5 → 6 as expected. |

Gas with the real verifier (ganache, Shanghai, chain ID 4663):

| Call | Gas |
| --- | ---: |
| `register` | 5,352,939 |
| `rotate` (two ML-DSA-44 verifications) | 8,778,715 |
| `revoke` | 4,295,770 |
| `publishProof` | 4,518,552 |
| `transfer` (ETH) | 4,418,665 |
| `transferToken` | 4,426,644 |
| vault `deposit` (ETH) | 68,575 |
| vault `withdraw` (ETH) | 4,333,470 |
| vault `withdraw` (token) | 4,339,104 |

Every call fits Arbitrum's 32 M gas per-transaction limit, `rotate` included.

### 9.5 What remains

- This review is not an external audit. The contracts have not been audited by a third party. They were not deployed at the time of this review; they were deployed afterwards on Robinhood Chain and its testnet (see [`contracts/DEPLOYMENTS.md`](../contracts/DEPLOYMENTS.md)).
- The trust assumptions listed in PROTOCOL.md "Limits and trust assumptions" remain by design: a lost ML-DSA-44 key freezes its identity (it can be neither rotated nor revoked), vault identities cannot rotate, the sequencer's clock is trusted for expiries, degenerate keys can be forged by anyone, rebasing tokens are unsupported, and there is no sweep function.
- `audit/README.md` describes how an external auditor can reproduce the build and run every suite.
