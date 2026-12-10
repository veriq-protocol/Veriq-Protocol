# Veriq protocol on Robinhood Chain (v1)

Veriq adds a post-quantum key (ML-DSA-44, NIST FIPS 204) next to an ordinary EVM wallet on
Robinhood Chain (chainId 4663, an Arbitrum Orbit L2, native currency ETH). Wallets keep using
secp256k1/ECDSA, which a large quantum computer could break. Veriq records an ML-DSA-44 public key
on-chain, has every ML-DSA-44 signature verified on-chain, and keeps vault funds that only the
ML-DSA-44 key can move.

## Keys and identities

| Item | Value |
| --- | --- |
| Signature scheme | ML-DSA-44, pure mode, empty context (`@noble/post-quantum` `ml_dsa44`) |
| Seed | 32 random bytes from `crypto.getRandomValues`, used as the input to `ml_dsa44.keygen(seed)` |
| Public key | 1,312 bytes |
| Signature | 2,420 bytes |
| Identity commitment | `SHA-256("veriq:v1:ml-dsa-44:" ‖ publicKey)`, 32 bytes. Solidity computes it with `sha256(abi.encodePacked(PREFIX, publicKey))` |
| Identity address | `veriq:v1:ml-dsa-44:` followed by the 64-character lowercase hex of the commitment |
| Identity id (on-chain) | the commitment as `bytes32` (`0x` + the 64 hex characters) |

The seed is kept only on the user's device, in IndexedDB database `veriq-identity-v1`, store
`encrypted-identities`, key = wallet address (lowercase `0x…`). The stored value is a JSON backup:

```json
{
  "version": 1,
  "identity": { "address": "veriq:v1:ml-dsa-44:<64 hex>", "publicKey": "<2624 hex>", "wallet": "0x<40 hex, lowercase>", "createdAt": "<ISO time>" },
  "salt": "<16 bytes hex>", "iv": "<12 bytes hex>", "ciphertext": "<48 bytes hex: AES-GCM(seed) + tag>"
}
```

Encryption: PBKDF2-SHA-256 (600,000 iterations, 16-byte salt) gives an AES-256-GCM key; the
additional data is UTF-8 `JSON.stringify(["Veriq Identity Vault v1", wallet, address, publicKey, createdAt])`.
Unlocking re-derives the key pair from the seed and checks that the public key and address match.

## What the ML-DSA-44 key signs

Every signature covers a 32-byte digest: `keccak256(abi.encode(TYPEHASH, chainId, contract, …fields))`,
where `TYPEHASH = keccak256(<type string>)`. The signed message passed to ML-DSA-44 is those 32 bytes.

| Kind | Type string | Contract function |
| --- | --- | --- |
| Binding | `Veriq.Binding(uint256 chainId,address registry,address wallet,bytes32 identity,uint256 nonce)` | `VeriqRegistry.register` / `rotate` (signed by the new key) |
| Unbind | `Veriq.Unbind(uint256 chainId,address registry,address wallet,bytes32 identity,bytes32 next,uint256 nonce,uint64 expiresAt)` | `VeriqRegistry.rotate` (`next` = the new identity) / `revoke` (`next` = 0), signed by the current key |
| Proof of possession | `Veriq.Proof(uint256 chainId,address registry,address wallet,bytes32 identity,uint256 nonce,uint64 issuedAt,uint64 expiresAt)` | `VeriqRegistry.publishProof` |
| Attested transfer | `Veriq.Transfer(uint256 chainId,address registry,address wallet,bytes32 identity,address asset,address to,uint256 amount,uint256 nonce,uint64 expiresAt)` | `VeriqRegistry.transfer` / `transferToken` |
| Vault withdrawal | `Veriq.Withdraw(uint256 chainId,address vault,bytes32 identity,address asset,address to,uint256 amount,uint256 nonce,uint64 expiresAt)` | `VeriqVault.withdraw` |

Notes:
- `asset` is `address(0)` for ETH.
- Times are Unix seconds, compared with `block.timestamp`, which the chain's sequencer sets.
- Proofs: `issuedAt ≤ now + 10 minutes` (`CLOCK_SKEW`), `issuedAt < expiresAt`, `expiresAt − issuedAt ≤ 1 day`
  (`MAX_WINDOW`) and `now ≤ expiresAt`.
- Transfers, withdrawals and unbinds: `now ≤ expiresAt ≤ now + 1 day`, checked when the transaction runs.
  These digests have no start time, so a signature with a later expiry becomes usable once it is within
  a day of it. It stays usable until it expires or its nonce is used; there is no separate cancel.
- The registry nonce is per wallet and shared by bindings, unbinds, proofs and transfers. The vault nonce
  is per identity.
- Every signed digest except a proof's carries the nonce the contract will consume, and every accepted
  signature consumes it. Nonces only increase, so no signature can be used twice.

## Contracts

All three contracts are deployed through the deterministic deployment proxy
`0x4e59b44847b379578588920ca78fbf26c0b4956c` (it exists on Robinhood Chain mainnet and testnet) with
the salt `keccak256("veriq-protocol/v1")`. Their addresses therefore depend only on the bytecode
and are known before deployment (`src/lib/deployments.gen.json`, written by the build). Anyone can
deploy them from the site's `/deploy` page. The site checks `eth_getCode` and turns the on-chain
features on once the code exists. No contract has an owner, an admin, an upgrade path or a fee.

### MLDSA44Verifier

`verify(bytes publicKey, bytes message, bytes signature) view returns (bool)`

- This is the FIPS 204 ML-DSA-44 verification algorithm in Solidity.
- It returns false for a key or signature of the wrong length or with malformed contents. A call whose ABI
  encoding is itself broken (an offset or length outside the calldata) reverts in Solidity's decoder.
- The registry and vault call it through `Veriq.verify`, which encodes correctly and treats a revert, a
  missing verifier or any return word other than 1 as a failed verification.
- It is checked against `@noble/post-quantum` in `contracts/test/mldsa.test.mjs`.

### VeriqRegistry(verifier)

| Function | Notes |
| --- | --- |
| `register(bytes publicKey, bytes signature)` | Binds `msg.sender`, which has no identity yet, to the key (`AlreadyRegistered` otherwise). The key signs the Binding digest with the wallet's current nonce, which this consumes. A key can belong to only one wallet. |
| `rotate(bytes publicKey, bytes signature, uint64 expiresAt, bytes currentSignature)` | Replaces the caller's identity. The new key signs the Binding digest; the current key signs an Unbind with `next` = the new identity. Both cover the same nonce, which this consumes. |
| `revoke(address wallet, uint64 expiresAt, bytes signature)` | Removes `wallet`'s identity. The current key signs an Unbind with `next` = 0. Anyone may submit it, so the key holder can release the key from a wallet whose ECDSA key is compromised. Consumes the nonce. |
| `publishProof(address wallet, uint64 issuedAt, uint64 expiresAt, bytes signature)` | Anyone may submit. Uses nonce `nonces[wallet]`, verifies on-chain, then stores `{nonce, identity, digest, issuedAt, expiresAt, publishedAt}`. |
| `transfer(address to, uint64 expiresAt, bytes signature)` (payable) | Sends `msg.value` to `to`, only if the caller's ML-DSA key signed this exact transfer. |
| `transferToken(address token, address to, uint256 amount, uint64 expiresAt, bytes signature)` | The same for an ERC-20, through `transferFrom`. The caller must first approve the registry. |
| `identityOf(address)` | Returns `(bytes32 identity, uint64 registeredAt, uint256 nonce, uint256 proofCount)`. |
| `publicKeyOf(address)` | Returns `bytes`. |
| `walletOf(bytes32)` | Returns `address`. |
| `directorySize()` | Size of the directory. |
| `directory(start, count)` | Returns `(address[], bytes32[])`. |
| `proofsOf(wallet, start, count)` | Returns `Proof[]` in publication order. Proofs and transfers share the nonce, so a proof's position is not its nonce: read `nonce` from the record. |
| `proofOf(wallet, nonce)` | Returns the proof published with `nonce`, or an empty record (`publishedAt = 0`) if that nonce was not used by a proof. |
| `nonces(address)` | The wallet's current nonce. |
| `bindingDigest(wallet, identity)` | The Binding digest with the wallet's current nonce. |
| `unbindDigest(wallet, identity, next, nonce, expiresAt)`, `proofDigest(...)`, `transferDigest(...)` | Return the digests to sign. |

Events:
- `IdentityRegistered(wallet, identity, previous)`
- `IdentityRevoked(wallet, identity)`
- `ProofPublished(wallet, identity, nonce, digest, signature)`
- `TransferAttested(wallet, to, asset, amount, nonce, digest, signature)`

### VeriqVault(verifier)

| Function | Notes |
| --- | --- |
| `deposit(bytes32 identity)` (payable) | Anyone can deposit ETH into any vault. Nothing checks that someone holds the key: a deposit for an identity nobody holds (such as `bytes32(0)`) can never be withdrawn. |
| `depositToken(bytes32 identity, address token, uint256 amount)` | Anyone can deposit an ERC-20. The caller must approve the vault first. The amount actually received is credited. |
| `withdraw(bytes32 identity, address asset, address to, uint256 amount, uint64 expiresAt, bytes publicKey, bytes signature)` | Anyone may submit and pay the fee. The contract checks that `sha256(PREFIX ‖ publicKey) == identity` and verifies the signature over the Withdraw digest with nonce `nonceOf[identity]`. It then pays `to`. For a token it refuses an address with no code, measures what left the vault and charges any amount above `amount` (a sender-side fee) to this vault. |
| `balanceOf(bytes32 identity, address asset)` | The vault's balance of one asset. |
| `nonceOf(bytes32)` | The vault's current nonce. |
| `totalHeld(address asset)` | The total held across all vaults. |
| `withdrawDigest(...)` | Returns the digest to sign. |

Events:
- `Deposited(identity, asset, from, amount)`
- `Withdrawn(identity, asset, to, amount, nonce, digest)`

## Public proof file (v1)

```json
{
  "version": 1, "type": "veriq.proof", "chainId": 4663,
  "registry": "0x…", "wallet": "0x…", "identity": "veriq:v1:ml-dsa-44:…",
  "nonce": "0", "issuedAt": 1765300000, "expiresAt": 1765300300,
  "publicKey": "<2624 hex>", "signature": "<4840 hex>", "transaction": "0x… (optional)"
}
```

Checks, from strongest to weakest:
1. The commitment of `publicKey` equals `identity`.
2. The ML-DSA-44 signature verifies over the Proof digest.
3. `proofOf(wallet, nonce)` on-chain holds the same digest, published at a block time.
4. `identityOf(wallet)` still names this identity. Revocation does not invalidate a historical proof.

`identityOf` shows the current binding only. Since every change to an existing binding needs the current
ML-DSA-44 key (`rotate` and `revoke`), the wallet's ECDSA key alone cannot replace the identity and then
sign proofs or attested transfers with a key of its own. To judge how long a binding has stood, read
`registeredAt` and the `IdentityRegistered` / `IdentityRevoked` history.

A proof that is signed but not yet published (for example a proof file shared before publishing) can be
published by anyone until it expires. It then consumes the wallet's nonce, and a transfer signed for the
same nonce in the meantime fails and must be signed again. Publish a proof before sharing it.

## Limits and trust assumptions

- **A lost key freezes the binding.** Changing or removing an identity needs its current ML-DSA-44 key. If
  that key is lost, the wallet's identity cannot change; use another wallet for a new identity. The vault
  is not affected by the registry.
- **Vault identities cannot be rotated.** If a vault key leaks, the only defence is to withdraw first.
- **Sequencer time.** Expiry checks use `block.timestamp`. On an Arbitrum Orbit chain the sequencer can
  move it within its allowed variation, so keep windows short.
- **Keys must come from `ml_dsa44.keygen`.** FIPS 204 does not validate public keys. A degenerate key
  (for example one with `t1 = 0`) has signatures anyone can forge. Only its owner is exposed, but a
  vault is named by a hash, so do not deposit to an identity you did not get from its owner.
- **Tokens.** Fee-on-transfer tokens are credited with what the vault received, and `TransferAttested`
  reports the signed amount, not what the recipient received. Rebasing tokens are not supported: the
  vault keeps fixed balances, so a negative rebase leaves the last withdrawers short and a positive one
  leaves a surplus nobody can withdraw.
- **No sweep.** Assets sent to the registry or vault directly, deposited for an identity nobody holds,
  or forced in (`SELFDESTRUCT`, block rewards) cannot be recovered.
- **Build pin.** The sources pin `pragma solidity 0.8.39`, and `contracts/compile.mjs` pins the settings.
  The deterministic addresses depend on that exact bytecode.

## Browser API (`window.Veriq`, from `src/lib/core.js`)

| Group | Members |
| --- | --- |
| Encoding | `utf8`, `toHex`, `fromHex`, `concat`, `keccak`, `randomSeed` |
| ML-DSA-44 | `pq.keygen` / `sign` / `verify` |
| Identities | `PREFIX`, `IDENTITY_RE`, `commitment`, `identityAddress`, `identityId`, `identityFromId` |
| ABI | `encode`, `decode`, `calldata`, `topic`, `topicAddress`, `EVENTS` |
| Signing | `digests.binding`, `unbind`, `proof`, `transfer`, `withdraw` |
| Chain reads | `deployments`, `status()`, `isDeployed`, `read`, `logs`, `waitForReceipt` |
| Registry | `registry.*` (reads and calldata builders) |
| Vault | `vault.*` (reads and calldata builders) |
| Tokens | `erc20.*`, `ETH`, `parseUnits`, `formatUnits` |

`window.Site` (from `public/js/site.js`) provides:
- the connected wallet: `Site.wallet.address`, `.name`, `.chainId`, `.onChain`, `.ensureChain()`, `.sendTransaction({to,data,value})`, `.signMessage(text)` and `.on(fn)`;
- `Site.rpc(method, params)` against the chain's public RPC;
- `Site.explorerUrl(kind, value)` and `Site.formatEth(wei)`;
- `Site.validAddress(value)`, which returns a lowercase `0x` address or null.
