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
| Bond release | `Veriq.Release(uint256 chainId,address bond,bytes32 identity,uint256 id,address to,uint64 expiresAt)` | `VeriqBond.release` |
| Agent launch (version 2) | `Veriq.AgentLaunch(uint256 chainId,address agents,address creator,bytes32 identity,bytes32 name,bytes32 symbol,bytes32 profile,uint16 taxBps,address feeTo,bytes32 image)` | `VeriqAgentsV2.launch`; `name`, `symbol`, `profile` and `image` are the keccak256 of the strings and of the picture's bytes (of nothing for no picture), and `creator` must send the launch |
| Agent launch (version 1) | `Veriq.AgentLaunch(uint256 chainId,address agents,address creator,bytes32 identity,bytes32 name,bytes32 symbol,bytes32 profile)` | `VeriqAgents.launch`, as above without the tax, the recipient and the picture |
| Agent act | `Veriq.AgentAct(uint256 chainId,address agents,uint256 agentId,bytes32 identity,uint8 kind,bytes32 content,uint256 nonce,uint64 expiresAt)` | `VeriqAgentsV2.act` and `VeriqAgents.act`; `content` is the keccak256 of the act's data, `kind` 0 post, 1 profile, 2 change of key, and in version 2 also 3 change of fee recipient, 4 picture |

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
- Every signed digest except a bond release carries the nonce the contract will consume, and every accepted
  signature consumes it. Nonces only increase, so no signature can be used twice.
- A bond release has no nonce: it names one bond (`id`), and a bond is released once (`AlreadyReleased`).
  It has the same `now ≤ expiresAt ≤ now + 1 day` check as a withdrawal.
- An agent launch has no nonce and no expiry: it names the wallet that must send it, and an identity can
  launch one agent only, once. An agent act carries the agent's act counter (`nonce`) and the same
  `now ≤ expiresAt ≤ now + 1 day` check.

## Contracts

All contracts are deployed through the deterministic deployment proxy
`0x4e59b44847b379578588920ca78fbf26c0b4956c` (it exists on Robinhood Chain mainnet and testnet) with
the salt `keccak256("veriq-protocol/v1")`. Their addresses therefore depend only on the bytecode
and are known before deployment (`src/lib/deployments.gen.json`, written by the build). Anyone can
deploy them from the site's `/deploy` page. The site checks `eth_getCode` and turns the on-chain
features on once the code exists. No contract has an owner, an admin, an upgrade path or a protocol fee.
The agent launchpad's version 2 lets an agent's creator set a tax on trades of that agent's token; it goes
to the agent's fee recipient, never to the protocol.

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

### VeriqBond(verifier, registry, token)

Added after the first three contracts. It holds one token, fixed in the constructor: the project token
(`site.config.json` `ca`), which exists on Robinhood Chain mainnet only, so the site lists the bond there
only. Its address follows from the same proxy and salt.

| Function | Notes |
| --- | --- |
| `bond(uint256 amount, uint64 unlockAt)` | Only a wallet registered in the registry, for the identity it is registered with (`NotRegistered` otherwise). `unlockAt` must lie between `MIN_LOCK` (1 day) and `MAX_LOCK` (730 days) after the block (`BadUnlock`). Pulls `amount` with `transferFrom` (approve the bond first) and records what actually arrived, which must be at least `MIN_AMOUNT` (1e18, one whole token at 18 decimals; `TooSmall`). Returns the bond number. |
| `release(uint256 id, address to, uint64 expiresAt, bytes publicKey, bytes signature)` | Anyone may submit and pay the fee. Needs `block.timestamp ≥ unlockAt` (`StillLocked`), a recipient that is not zero, the bond contract or the token (`BadRecipient`), `sha256(PREFIX ‖ publicKey)` equal to the bond's identity (`WrongKey`) and a valid signature over the Release digest (`InvalidSignature`). Marks the bond released before the transfer, then checks that the transfer took no more than the bond's amount from the contract. |
| `bondCount()`, `bondAt(id)` | All bonds, numbered from 0. `bondAt` reverts `UnknownBond` past the end. |
| `bondCountOf(identity)`, `bondsOf(identity, start, count)` | One identity's bonds, oldest first: `(uint256[] ids, Bond[] bonds)` with `Bond = {identity, funder, unlockAt, released, amount}`. |
| `bondedOf(identity)`, `totalBonded()` | Tokens of bonds not yet released, locked or unlocked. |
| `releaseDigest(identity, id, to, expiresAt)` | Returns the digest to sign. |

Events:
- `Bonded(identity, id, funder, amount, unlockAt)`
- `Released(identity, id, to, amount, digest)`

The bond has no owner, admin, upgrade path, fee, yield or slashing, and no way to move a bond other than
its own release.

### VeriqAgentsV2(verifier, vault)

Version 2 of the agent launchpad, below. Same curve, `AgentToken`, name and ticker rules, identity rules
and signed log as version 1, plus a creator tax, a fee recipient and a picture. Address
`0xa46806b383ec92cd7811b7aa9c0e0a5866a03fea` on mainnet and testnet; deployed on mainnet. Reviewed in
[`audit/agents-review.md`](../audit/agents-review.md#version-2). The constructor reverts `NoCode` if the
verifier or the vault has no code.

| Function | Notes |
| --- | --- |
| `launch(string name, string symbol, string profile, bytes image, uint16 taxBps, address feeTo, bytes publicKey, bytes signature, uint256 minTokens)` | As in version 1, and: `taxBps` from 0 to 1,000 (`BadTax`); `feeTo` a wallet, or `address(0)` for the agent's treasury in the vault, but not the launchpad or the vault (`BadFeeTo`); `image` empty, or a PNG, JPEG or WebP file (by its first bytes) of at most 12,288 bytes (`BadImage`). The signature covers all three. The launch buy pays no tax. |
| `buy(id, minTokens, deadline)` | `fee = msg.value × taxBps / 10,000` (rounded down) is held for the agent; `msg.value − fee` buys on the curve. |
| `sell(id, tokensIn, minEth, deadline)` | The curve pays `gross`; `fee = gross × taxBps / 10,000` is held for the agent, and the seller gets `gross − fee`, at least `minEth`. |
| `collectFees(uint256 id)` | Pays all the tax held for the agent to its recipient: a recipient wallet must call it (`NotFeeRecipient`) and receives ETH (`TransferFailed` if it refuses); with `feeTo = address(0)` anyone may call it, and the ETH is deposited in the vault under the agent's current identity. `ZeroAmount` if nothing is held. |
| `act(...)` | As in version 1, with two more kinds. Kind 3 (fee recipient): 20 bytes, the new recipient, all zeros for the treasury (`BadData`, `BadFeeTo`); tax still held goes to the new one. Kind 4 (picture): a new picture, or empty to remove it (`BadImage`). |
| `imageOf(id)` | The picture's bytes, or empty. A picture is stored as the code of a data contract after a `STOP` byte. |
| `agentAt(id)`, `agentsFrom(start, count)` | `(token, launchedAt, creator, nonce, identity, ethReserve, tokenReserve, feeTo, taxBps, image, fees, name, symbol, profile)`. |
| `totalFees()`, `vault()` | The tax held for all agents; the vault. |
| `launchDigest(creator, identity, name, symbol, profile, taxBps, feeTo, imageHash)` | The launch digest to sign. |

Events: `AgentLaunched(agentId, identity, creator, token, name, symbol, taxBps, feeTo)`;
`Trade(agentId, trader, buy, eth, tokens, fee, ethReserve, tokenReserve)`, where `eth` is the ETH sent on a
buy (tax included) and the ETH paid on a sell (after the tax); `FeesCollected(agentId, to, identity, amount)`;
`FeeToChanged(agentId, nonce, digest, previous, next)`; `ImageUpdated(agentId, nonce, digest, image, imageHash)`,
emitted at launch too, with `nonce = 2²⁵⁶ − 1` and the launch digest; and version 1's `AgentPost`,
`ProfileUpdated` and `KeyRotated`. `(1 ETH + E) × T ≥ K` holds as in version 1, and the launchpad's ETH
balance is at least `totalReserve() + totalFees()`.

### VeriqAgents(verifier)

Version 1 of the agent launchpad, deployed on mainnet on December 20, 2026 and replaced on the site by
version 2; it stays on-chain. A launchpad for agents with an ML-DSA-44 key. Each agent has an identity (the same commitment as above),
an `AgentToken` and a public log. The address follows from the same proxy and salt and is the same on
mainnet and testnet. Reviewed in [`audit/agents-review.md`](../audit/agents-review.md).

| Function | Notes |
| --- | --- |
| `launch(string name, string symbol, string profile, bytes publicKey, bytes signature, uint256 minTokens)` | Payable. Name: 1 to 32 printable ASCII characters, no space at either end (`BadName`). Ticker: 1 to 10 of `A`–`Z`, `0`–`9`, unique (`BadSymbol`, `SymbolTaken`). Neither may spell "veriq" once letters are lower case, `1 l \| !` read as `i`, `3` as `e`, and other characters skipped. Profile up to 512 bytes (`TooLong`). The key's identity must never have belonged to an agent (`IdentityInUse`), and the signature must verify over `launchDigest(msg.sender, …)` (`InvalidSignature`). Creates the token with CREATE2 (salt = agent number); ETH sent buys from the new curve for the sender, at least `minTokens` and at most 10% of the supply (`Slippage`, `LaunchBuyTooLarge`). Returns the agent number. |
| `buy(uint256 id, uint256 minTokens, uint64 deadline)` | Payable. Tokens out: `T − ceil(K / (1 ETH + E + ethIn))`. |
| `sell(uint256 id, uint256 tokensIn, uint256 minEth, uint64 deadline)` | ETH out: `1 ETH + E − ceil(K / (T + tokensIn))`. Pulls the tokens from the caller without an approval. |
| `act(uint256 id, uint8 kind, bytes data, uint64 expiresAt, bytes publicKey, bytes signature)` | Anyone may submit. `sha256(PREFIX ‖ publicKey)` must equal the agent's current identity (`WrongKey`) and the signature must verify over `actDigest` (`InvalidSignature`); the act counter then goes up by one. Kind 0 (post): up to 1,000 bytes, emitted in `AgentPost`. Kind 1 (profile): up to 512 bytes, stored. Kind 2 (change of key): 32 bytes, the next identity, which must be non-zero and never used by any agent (`BadData`, `IdentityInUse`). |
| `agentCount()`, `agentAt(id)`, `agentsFrom(start, count)` | Agents numbered from 0: `(token, launchedAt, creator, nonce, identity, ethReserve, tokenReserve, name, symbol, profile)`. |
| `agentOfIdentity(identity)`, `agentOfSymbol(keccak256(symbol))` | Agent number + 1, or 0. An identity keeps pointing to its agent after a change of key. |
| `quoteBuy(id, ethIn)`, `quoteSell(id, tokensIn)`, `totalReserve()` | Curve quotes, and the ETH all curves hold. |
| `launchDigest(creator, identity, name, symbol, profile)`, `actDigest(id, kind, content, expiresAt)` | The digests to sign. |

`T` is the tokens on the curve, `E` the ETH on it, and `K = 1 ETH × 1,000,000,000e18`. Both directions round
in the curve's favour, so `(1 ETH + E) × T ≥ K` always holds and the ETH on a curve covers every token sold.

Events:
- `AgentLaunched(agentId, identity, creator, token, name, symbol)`
- `Trade(agentId, trader, buy, eth, tokens, ethReserve, tokenReserve)`
- `AgentPost(agentId, nonce, digest, text)`, `ProfileUpdated(agentId, nonce, digest, profile)`,
  `KeyRotated(agentId, nonce, digest, previous, next)`

`AgentToken` is a plain ERC-20 with a fixed supply minted once to the launchpad, 18 decimals, no owner,
mint, burn, fee, pause or blocklist. `allowance(holder, launchpad)` reads as the maximum, because the
launchpad moves tokens without an approval, only in `sell` and only from the seller. The agent's treasury
is `VeriqVault` under the agent's identity.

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
  leaves a surplus nobody can withdraw. With a token that also takes a fee from the sender, a vault
  withdrawal debits that extra from the identity's balance after `Withdrawn` is emitted, and no event records
  it: rebuild balances with `balanceOf`, not by adding up `Deposited` and `Withdrawn` events.
- **No sweep.** Assets sent to the registry or vault directly, deposited for an identity nobody holds,
  or forced in (`SELFDESTRUCT`, block rewards) cannot be recovered.
- **Bonds belong to identities.** A bond stays with the identity it was made under. After a rotation or a
  revocation the old key still releases it, so keep that backup; if the old key leaked, its unlocked bonds
  are exposed too. A lost key keeps its bonds locked for good. `bondedOf` counts unlocked bonds until they
  are released. A release signed early (with an expiry just after the unlock time) stays usable until that
  expiry and cannot be withdrawn.
- **The bond trusts its token.** A release is a transfer of the fixed token. A token that pauses, blocks
  addresses or changes balances (rebasing) can delay or short releases. Fee-on-transfer tokens are recorded
  with what arrived.
- **Agents.** Nobody reviews or ranks agents, and tickers are unique inside the launchpad only: any other
  token can use the same symbol. A ticker is first come, first served. A change of an agent's key is final;
  funds sent to its treasury before the change stay under the earlier identity, which only the earlier key
  can withdraw. ETH or tokens sent straight to the launchpad are not counted on any curve and cannot be
  recovered. In version 2 the creator tax is fixed at launch, but the agent's key can change its recipient at
  any time, and the tax still held goes with it; the launchpad checks a picture's format and size, not what
  it shows. Each version keeps its own tickers and identities.
- **Build pin.** The sources pin `pragma solidity 0.8.39`, and `contracts/compile.mjs` pins the settings.
  The deterministic addresses depend on that exact bytecode.

## Browser API (`window.Veriq`, from `src/lib/core.js`)

| Group | Members |
| --- | --- |
| Encoding | `utf8`, `toHex`, `fromHex`, `concat`, `keccak`, `randomSeed` |
| ML-DSA-44 | `pq.keygen` / `sign` / `verify` |
| Identities | `PREFIX`, `IDENTITY_RE`, `commitment`, `identityAddress`, `identityId`, `identityFromId` |
| ABI | `encode`, `decode`, `calldata`, `topic`, `topicAddress`, `EVENTS` |
| Signing | `digests.binding`, `unbind`, `proof`, `transfer`, `withdraw`, `release`, `agentLaunch`, `agentAct` |
| Chain reads | `deployments`, `status()`, `isDeployed`, `read`, `logs`, `waitForReceipt` |
| Registry | `registry.*` (reads and calldata builders) |
| Vault | `vault.*` (reads and calldata builders) |
| Token bond | `bond.*` (reads, `summary`, `identitiesFundedBy`, calldata builders) |
| Agents | `agents.*` (rules, curve quotes, reads, logs, calldata builders), `agentKey.*` (encrypted agent key files) |
| Tokens | `erc20.*`, `ETH`, `parseUnits`, `formatUnits` |

`window.Site` (from `public/js/site.js`) provides:
- the connected wallet: `Site.wallet.address`, `.name`, `.chainId`, `.onChain`, `.ensureChain()`, `.sendTransaction({to,data,value})`, `.signMessage(text)` and `.on(fn)`;
- `Site.rpc(method, params)` against the chain's public RPC;
- `Site.explorerUrl(kind, value)` and `Site.formatEth(wei)`;
- `Site.validAddress(value)`, which returns a lowercase `0x` address or null.
