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
| Binding | `Veriq.Binding(uint256 chainId,address registry,address wallet,bytes32 identity)` | `VeriqRegistry.register` |
| Proof of possession | `Veriq.Proof(uint256 chainId,address registry,address wallet,bytes32 identity,uint256 nonce,uint64 issuedAt,uint64 expiresAt)` | `VeriqRegistry.publishProof` |
| Attested transfer | `Veriq.Transfer(uint256 chainId,address registry,address wallet,bytes32 identity,address asset,address to,uint256 amount,uint256 nonce,uint64 expiresAt)` | `VeriqRegistry.transfer` / `transferToken` |
| Vault withdrawal | `Veriq.Withdraw(uint256 chainId,address vault,bytes32 identity,address asset,address to,uint256 amount,uint256 nonce,uint64 expiresAt)` | `VeriqVault.withdraw` |

Notes:
- `asset` is `address(0)` for ETH.
- Times are Unix seconds.
- A window (`expiresAt - now`) may be at most one day.
- The registry nonce is per wallet and shared by proofs and transfers. The vault nonce is per identity.
- Nonces only increase, so a signature cannot be replayed.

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
- It returns false and never reverts on bad input.
- It is checked against `@noble/post-quantum` in `contracts/test/mldsa.test.mjs`.

### VeriqRegistry(verifier)

| Function | Notes |
| --- | --- |
| `register(bytes publicKey, bytes signature)` | Binds `msg.sender` to the key. The signature is over the Binding digest. Calling it again replaces the identity. A key can belong to only one wallet. |
| `revoke()` | Removes the caller's identity. |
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
| `bindingDigest(...)`, `proofDigest(...)`, `transferDigest(...)` | Return the digests to sign. |

Events:
- `IdentityRegistered(wallet, identity, previous)`
- `IdentityRevoked(wallet, identity)`
- `ProofPublished(wallet, identity, nonce, digest, signature)`
- `TransferAttested(wallet, to, asset, amount, nonce, digest, signature)`

### VeriqVault(verifier)

| Function | Notes |
| --- | --- |
| `deposit(bytes32 identity)` (payable) | Anyone can deposit ETH into any vault. |
| `depositToken(bytes32 identity, address token, uint256 amount)` | Anyone can deposit an ERC-20. The caller must approve the vault first. The amount actually received is credited. |
| `withdraw(bytes32 identity, address asset, address to, uint256 amount, uint64 expiresAt, bytes publicKey, bytes signature)` | Anyone may submit and pay the fee. The contract checks that `sha256(PREFIX ‖ publicKey) == identity` and verifies the signature over the Withdraw digest with nonce `nonceOf[identity]`. It then pays `to`. |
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

## Browser API (`window.Veriq`, from `src/lib/core.js`)

| Group | Members |
| --- | --- |
| Encoding | `utf8`, `toHex`, `fromHex`, `concat`, `keccak`, `randomSeed` |
| ML-DSA-44 | `pq.keygen` / `sign` / `verify` |
| Identities | `PREFIX`, `IDENTITY_RE`, `commitment`, `identityAddress`, `identityId`, `identityFromId` |
| ABI | `encode`, `decode`, `calldata`, `topic`, `topicAddress`, `EVENTS` |
| Signing | `digests.binding`, `proof`, `transfer`, `withdraw` |
| Chain reads | `deployments`, `status()`, `isDeployed`, `read`, `logs`, `waitForReceipt` |
| Registry | `registry.*` (reads and calldata builders) |
| Vault | `vault.*` (reads and calldata builders) |
| Tokens | `erc20.*`, `ETH`, `parseUnits`, `formatUnits` |

`window.Site` (from `public/js/site.js`) provides:
- the connected wallet: `Site.wallet.address`, `.name`, `.chainId`, `.onChain`, `.ensureChain()`, `.sendTransaction({to,data,value})`, `.signMessage(text)` and `.on(fn)`;
- `Site.rpc(method, params)` against the chain's public RPC;
- `Site.explorerUrl(kind, value)` and `Site.formatEth(wei)`;
- `Site.validAddress(value)`, which returns a lowercase `0x` address or null.
