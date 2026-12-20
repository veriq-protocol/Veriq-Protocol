# Deployments

The three contracts have the same addresses on every network that has the standard CREATE2 deployment proxy (`0x4e59b44847b379578588920ca78fbf26c0b4956c`), because each address depends only on the proxy, the salt `keccak256("veriq-protocol/v1")` and the init code. See [the README](../README.md#smart-contracts) for how the addresses are derived.

| Network | Chain ID | Status |
|---|---|---|
| Robinhood Chain | 4663 | Deployed on December 10, 2026, source verified |
| Robinhood Chain Testnet | 46630 | Deployed on December 10, 2026, source verified, tested end to end |

On both networks the runtime code at each address is byte-for-byte the same. The contracts have not had an external audit. Testnet ETH has no value.

### Token bond (`VeriqBond`)

A fourth contract, added on December 14, 2026, after an [internal review](../audit/bond-review.md). It holds the project token (`0x66C090e327A147122B36A83F729c03E3418EFeaC`), which exists on Robinhood Chain mainnet only, so it is deployed there only. It was deployed on December 14, 2026 at `0xd47baca8c25aead7aa2c232bf3c20384183d6bc0`, the address predicted from the same proxy and salt; see [Token bond on Robinhood Chain](#token-bond-on-robinhood-chain-4663) below.

### Agent launchpad (`VeriqAgents`)

A fifth contract, added on December 20, 2026, after an [internal review](../audit/agents-review.md). Its constructor takes only the verifier, so its address is the same on Robinhood Chain mainnet and testnet: `0x9b0ee4c09e0695e712011269a9fa4a6d6b4d8138`, predicted from the same proxy and salt. It was deployed on Robinhood Chain mainnet on December 20, 2026, from the [Deploy page](https://veriqprotocol.com/deploy/), at that address; see [Agent launchpad on Robinhood Chain](#agent-launchpad-on-robinhood-chain-4663) below. It is not deployed on the testnet. Its address is pinned in `contracts/deployments.json` (as `agentsV1`), so the build refuses any change that would move it. Version 2 below replaces it on the site; it stays on-chain, unused, and cannot be changed or switched off.

### Agent launchpad, version 2 (`VeriqAgentsV2`)

Added on December 20, 2026, after an [internal review](../audit/agents-review.md#version-2). It keeps version 1's curve, token and signed log and adds a creator tax of 0% to 10% on every buy and sell, paid in ETH to a fee recipient the agent names, and a picture of up to 12 KiB stored on-chain. Its constructor takes the verifier and the vault (which holds each agent's treasury), so its address is the same on Robinhood Chain mainnet and testnet: `0xa46806b383ec92cd7811b7aa9c0e0a5866a03fea`, predicted from the same proxy and salt. Runtime size: 15,525 bytes. It was deployed on Robinhood Chain mainnet on December 20, 2026, from the [Deploy page](https://veriqprotocol.com/deploy/), at that address; see [Agent launchpad, version 2, on Robinhood Chain](#agent-launchpad-version-2-on-robinhood-chain-4663) below. It is not deployed on the testnet. Its address is pinned in `contracts/deployments.json` (as `agentsV2`), so the build refuses any change that would move it.

### Agent launchpad, version 3 (`VeriqAgentsV3`)

Added on December 20, 2026, after an [internal review](../audit/agents-review.md#version-3). It keeps version 2's launch signature, acts, creator tax, fee recipient, picture and token, and gives each agent's token its own Uniswap v4 pool, with the launchpad as the pool's hook and the launch liquidity locked in it for good. Its constructor takes the verifier, the vault and Robinhood Chain's Uniswap v4 pool manager (`0x8366a39CC670B4001A1121B8F6A443A643e40951`). As a hook, its address must end in its hook flags (`0x20CC`), so it is the one contract created with a salt of its own: `scripts/build-core.mjs` takes the first salt counting up from `keccak256("veriq-protocol/v1")` that gives such an address, through the same proxy, and writes it next to the init code. That gives `0xa0fe331db3eb28a951b4ae850e5890b0626b20cc`. Runtime size: 21,873 bytes; deploying it used 4,820,480 gas on a local chain. Before deployment, the same init code was deployed on a local fork of Robinhood Chain mainnet at this address and traded in a real pool there (`node scripts/e2e/agent-kit.mjs --fork`, 55 checks), and from the Deploy page itself in a browser (`npm run e2e:deploy`, 13 checks). It was deployed on Robinhood Chain mainnet on December 20, 2026, from the [Deploy page](https://veriqprotocol.com/deploy/), at that address; see [Agent launchpad, version 3, on Robinhood Chain](#agent-launchpad-version-3-on-robinhood-chain-4663) below. New agents launch on it until version 4 is deployed. It is not deployed on the testnet. Its address is pinned in `contracts/deployments.json` (as `agentsV3`, since version 4 took the `agents` key), so the build refuses any change that would move it.

### Agent launchpad, version 4 (`VeriqAgentsV4`)

Added on December 20, 2026, after an [internal review](../audit/agents-review.md#version-4). It is version 3 with a platform fee of 1% of every buy and sell, in ETH, for one recipient wallet. Its constructor takes the verifier, the vault, the Uniswap v4 pool manager and that recipient, read from `site.config.json` (`platformFeeTo`), so the recipient is part of its init code and of its address. Like version 3, it is created through the same proxy with a salt of its own, the first counting up from `keccak256("veriq-protocol/v1")` that gives an address ending in the hook flags `0x20CC`; the build writes it next to the init code. Runtime size: 22,868 bytes; deploying it uses about 5.06 million gas on a local chain. It is not deployed yet: anyone can deploy it from the [Deploy page](https://veriqprotocol.com/deploy/), which shows its address and recipient.

## Source

The deployed source of the verifier, the registry and the vault is `contracts/src` as of commit `d8517fa` ("Fix the internal security review's findings before deployment"); those files are unchanged at `HEAD`. `VeriqBond.sol` was added, and deployed, from commit `7f378b3` (December 14, 2026), which changed no other contract file. `VeriqAgents.sol` (with `AgentToken`) was added, and deployed, from commit `f4dee74` (December 20, 2026), which changed no other contract file. `VeriqAgentsV2.sol` was added, and deployed, from commit `10527a6` later the same day; it imports `AgentToken` from `VeriqAgents.sol` and changed no deployed contract file, and the compiler settings keep every earlier artifact byte-for-byte the same. `VeriqAgentsV3.sol` was added, and deployed, from commit `e4c6d72` that evening, in the same way. The verification inputs are the solc standard JSON files `contracts/out/<Contract>.input.json` (added in `8dbe789`, unchanged since); the sources they contain are identical to the files in `contracts/src`.

## Robinhood Chain Testnet (46630)

Deployed on December 10, 2026, between 14:45:26 and 14:45:29 UTC, from `0x1DAC3Ad98Dfa6fC925470CC964c8798BB3768a9C`. That address paid the gas and holds no rights over the contracts, which have no owner, admin key or upgrade path. Anyone sending the same init code through the proxy gets the same contracts at the same addresses.

| Contract | Address | Block | Runtime size | Code hash (keccak256) | Deployment transaction |
|---|---|---|---|---|---|
| `MLDSA44Verifier` | [`0xa11dc29f0ad03c5270ccdbd562b5fd950ea8a832`](https://explorer.testnet.chain.robinhood.com/address/0xa11dc29f0ad03c5270ccdbd562b5fd950ea8a832) | 163407912 | 14,787 bytes | `0x9f028095dbb82bcff6d5da9039433785f8f18023da45b699f52187103c7c5ee6` | [`0x6c48a1ba…de0f39`](https://explorer.testnet.chain.robinhood.com/tx/0x6c48a1ba1de32be99375fb3b2e5ba4f311c495c8720048aeea768d77bcde0f39) |
| `VeriqRegistry` | [`0x0c66a3312d3db14fbffbd2d08f1a9cd487760e5a`](https://explorer.testnet.chain.robinhood.com/address/0x0c66a3312d3db14fbffbd2d08f1a9cd487760e5a) | 163407921 | 9,142 bytes | `0xeceb4a55b1eb11463381a970724cace66a6403e794bb38755a781bf859bc8ff7` | [`0x2194ed21…2f449183`](https://explorer.testnet.chain.robinhood.com/tx/0x2194ed219546b7e1499899b36c9f232dd40869ac44a560a5d32084bd2f449183) |
| `VeriqVault` | [`0x57f5601c7ebf1a6717e01179132fff7f057ef10b`](https://explorer.testnet.chain.robinhood.com/address/0x57f5601c7ebf1a6717e01179132fff7f057ef10b) | 163407925 | 3,342 bytes | `0x7f127fde44bb8ed79946caefd78f67cde5ce36946105b5355f59f230ec3dfe39` | [`0x635279bd…aa461d6c2`](https://explorer.testnet.chain.robinhood.com/tx/0x635279bd1c68df0e95e2f3f00291dad0a489dc27bd75c300db61871aa461d6c2) |

### Checks after deployment

- **Addresses.** Before each transaction, an `eth_call` through the proxy returned the address in `src/lib/deployments.gen.json`.
- **Bytecode.** The verifier's runtime code on-chain is byte-for-byte identical to `deployedBytecode` in `contracts/out/MLDSA44Verifier.json`. The registry's and the vault's runtime code differ from `contracts/out` only in the slots of the immutable `verifier` address, which the compiler leaves as zeros and the constructor fills in with `0xa11dc29f…a832`.
- **Source verification.** All three contracts are verified on the [testnet explorer](https://explorer.testnet.chain.robinhood.com/address/0x0c66a3312d3db14fbffbd2d08f1a9cd487760e5a?tab=contract) and on [Sourcify](https://repo.sourcify.dev/46630/0x0c66a3312d3db14fbffbd2d08f1a9cd487760e5a), from the solc standard JSON input in `contracts/out/<Contract>.input.json`, which `contracts/compile.mjs` writes next to each artifact (CI checks that a fresh compile gives the same files). Both report a partial match, which is expected: the build turns off the metadata hash (`bytecodeHash: "none"`, `appendCBOR: false`) so that the bytecode depends only on the source and the settings. The creation code and the runtime code both match.

### End-to-end run

Right after deployment, a script using the site's own library (`src/lib/core.js`) ran every write path against the live contracts with a fresh ML-DSA-44 key. Each signature was checked on-chain by `MLDSA44Verifier`.

| Step | Gas used | Transaction |
|---|---|---|
| `register`: bind the identity `veriq:v1:ml-dsa-44:68e48cf0…7ed69` to the wallet | 5,353,436 | [`0xe19b6a2d…4c7a6d`](https://explorer.testnet.chain.robinhood.com/tx/0xe19b6a2d6ec307682aeaeac448ee4bc666d8bd261d13718a4325257f634c7a6d) |
| `publishProof`: publish a signed, time-limited proof | 4,521,239 | [`0xe96db6bc…e2d`](https://explorer.testnet.chain.robinhood.com/tx/0xe96db6bcf10a2ee127ff4fe8812002b22928ca29f2c27156d9fb17a67caadd2d) |
| `deposit`: 0.00001 ETH into the identity's vault | 68,575 | [`0xb0a66b8a…be4bc6`](https://explorer.testnet.chain.robinhood.com/tx/0xb0a66b8a9460f4b70815d77cb5cea700711d43f97dedbe72b40caef57dfe4bc6) |
| `withdraw`: 0.000005 ETH, authorized by an ML-DSA-44 signature | 4,333,693 | [`0x4c75e242…1c9b3a`](https://explorer.testnet.chain.robinhood.com/tx/0x4c75e2423c762f1f4c351280ac61b3dbdb6bdbf5d59d02e92f6774462b1c9b3a) |

After each step the script read the state back (`identityOf`, `publicKeyOf`, `walletOf`, `proofsOf`, `balanceOf`, `nonceOf`) and found the expected values. With `eth_call`, which spends no gas, it also checked that the contracts reject each of these:

| Attempt | Result |
|---|---|
| Registering with a signature from a different key | Reverted with `InvalidSignature()` |
| Replaying the same registration | Reverted with `AlreadyRegistered()` |
| Publishing a proof signed by a different key | Reverted with `InvalidSignature()` |
| Withdrawing with a different public key and its signature | Reverted with `WrongKey()` |
| Withdrawing a larger amount than the one signed | Reverted with `InvalidSignature()` |
| Replaying the same withdrawal | Reverted with `InvalidSignature()`, because the nonce has moved on |

The remaining 0.000005 test ETH stays in the vault.

## Robinhood Chain (4663)

Deployed on December 10, 2026, between 15:22:50 and 15:22:53 UTC, from `0x1DAC3Ad98Dfa6fC925470CC964c8798BB3768a9C`, the same address that deployed on the testnet. It holds no rights over the contracts. The three transactions cost 0.00012474 ETH in total, at a gas price of about 0.0205 gwei.

| Contract | Address | Block | Gas used | Deployment transaction |
|---|---|---|---|---|
| `MLDSA44Verifier` | [`0xa11dc29f0ad03c5270ccdbd562b5fd950ea8a832`](https://robinhoodchain.blockscout.com/address/0xa11dc29f0ad03c5270ccdbd562b5fd950ea8a832?tab=contract) | 134805431 | 3,230,350 | [`0xf8dbd52a…69dae9`](https://robinhoodchain.blockscout.com/tx/0xf8dbd52ad94d018550891592fda526bc8abf52154bfa7f3bbd0d2b6ab469dae9) |
| `VeriqRegistry` | [`0x0c66a3312d3db14fbffbd2d08f1a9cd487760e5a`](https://robinhoodchain.blockscout.com/address/0x0c66a3312d3db14fbffbd2d08f1a9cd487760e5a?tab=contract) | 134805443 | 2,035,538 | [`0xedabbd7f…ab85f8`](https://robinhoodchain.blockscout.com/tx/0xedabbd7f6ce10910da5e1efd51243f186729aa709e9aa2a4a5963128c5ab85f8) |
| `VeriqVault` | [`0x57f5601c7ebf1a6717e01179132fff7f057ef10b`](https://robinhoodchain.blockscout.com/address/0x57f5601c7ebf1a6717e01179132fff7f057ef10b?tab=contract) | 134805455 | 801,287 | [`0xd4626aed…b083a8`](https://robinhoodchain.blockscout.com/tx/0xd4626aed64e876a7fce77ea13870558fed424962a5010beb98a4ef5a94b083a8) |

### Checks after deployment

- **Addresses.** Before each transaction, an `eth_call` through the proxy returned the address in `src/lib/deployments.gen.json`.
- **Bytecode.** The runtime code of all three contracts has the same size and code hash as on the testnet (see the table above), so it matches `contracts/out` in the same way.
- **Source verification.** All three contracts are verified on [Sourcify](https://repo.sourcify.dev/4663/0x0c66a3312d3db14fbffbd2d08f1a9cd487760e5a) from the same `contracts/out/<Contract>.input.json`, with the creation code and the runtime code both matching, and the [explorer](https://robinhoodchain.blockscout.com/address/0x0c66a3312d3db14fbffbd2d08f1a9cd487760e5a?tab=contract) shows them as verified (partial match, for the reason given above).

### Checks of behaviour, without transactions

No transaction was sent on mainnet after deployment. With `eth_call` and `eth_estimateGas`, which change nothing and cost nothing, a script using the site's own library checked the live contracts with a fresh ML-DSA-44 key:

| Check | Result |
|---|---|
| `VeriqRegistry.verifier()` and `VeriqVault.verifier()` | Both return `0xa11dc29f…a832` |
| `MLDSA44Verifier.verify` with a valid signature | `true` |
| The same signature with one bit flipped, or over a changed message | `false` |
| `register` from the wallet the binding signature names | Succeeds (estimated at about 5.4 million gas; the exact figure varies with the signature) |
| `register` with a signature from a different key | Reverted with `InvalidSignature()` |
| `register` with a signature made for the testnet (chain ID 46630) | Reverted with `InvalidSignature()` |
| `register` sent from a different wallet | Reverted with `InvalidSignature()` |
| `deposit` of 0.00001 ETH to an identity | Succeeds |

The full write path (register, publish a proof, deposit and withdraw) ran with real transactions on the testnet, against the same code; see above.

## Token bond on Robinhood Chain (4663)

Deployed on December 14, 2026 at 11:01:49 UTC, through the same proxy and salt, by a wallet that paid the gas and holds no rights over the contract. `VeriqBond` has no owner, admin key or upgrade path. Anyone sending the same init code through the proxy gets the same contract at the same address. It is not deployed on the testnet, because the token it holds exists on mainnet only.

| Contract | Address | Block | Gas used | Runtime size | Code hash (keccak256) | Deployment transaction |
|---|---|---|---|---|---|---|
| `VeriqBond` | [`0xd47baca8c25aead7aa2c232bf3c20384183d6bc0`](https://robinhoodchain.blockscout.com/address/0xd47baca8c25aead7aa2c232bf3c20384183d6bc0?tab=contract) | 137799909 | 1,129,041 | 4,844 bytes | `0x7da915aba2b689fc6743e6f4cb1020a3bed98cf2dde92e464819c8adb8a2e83c` | [`0xbac7a320…1fcc46`](https://robinhoodchain.blockscout.com/tx/0xbac7a320781e01be89d7b8332497b246a3fe57ce3908369acfecce0ae71fcc46) |

The transaction cost 0.0000226 ETH, at a gas price of about 0.0200 gwei.

### Checks after deployment

- **Init code.** The transaction's input is the salt `keccak256("veriq-protocol/v1")` followed by `bytecode` from `contracts/out/VeriqBond.json` and the constructor arguments: the verifier `0xa11dc29f…a832`, the registry `0x0c66a331…0e5a` and the token `0x66C090e3…EFeaC`. It is byte-for-byte the init code in `src/lib/deployments.gen.json`.
- **Bytecode.** The runtime code on-chain has the same length as `deployedBytecode` in `contracts/out/VeriqBond.json` and differs from it only in eight 20-byte immutable slots, which the compiler leaves as zeros. The constructor filled them with the verifier, the registry and the token above, and `verifier()`, `registry()` and `token()` return the same three addresses.
- **Source verification.** Verified on [Sourcify](https://repo.sourcify.dev/4663/0xd47baca8c25aead7aa2c232bf3c20384183d6bc0) from `contracts/out/VeriqBond.input.json` (solc 0.8.39, via-IR, 200 runs, Shanghai), with the deployment transaction: the creation code and the runtime code both match.
- **Pinned.** `contracts/deployments.json` holds the address, so a build whose compiled bond would land elsewhere stops.

### Checks of behaviour, without transactions

No transaction was sent to the bond after deployment. With `eth_call`, which changes nothing and costs nothing:

| Check | Result |
|---|---|
| `MIN_AMOUNT()`, `MIN_LOCK()`, `MAX_LOCK()` | 1 token (10^18), 1 day, 730 days |
| `bondCount()`, `totalBonded()` | 0, 0 |
| `bond` of 1 token for 30 days from a wallet with no registered identity | Reverted with `NotRegistered()` |
| `release` of bond #0 before any bond exists | Reverted with `UnknownBond()` |
| `bondAt(0)` | Reverted with `UnknownBond()` |
| `bondedOf`, `bondCountOf` for an identity with no bonds | 0, 0 |
| `bondsOf(identity, 0, 2^256 - 1)` | An empty list, without overflowing |

The full bond and release path ran in the browser against a local fork of Robinhood Chain mainnet with this init code before deployment, and on a local chain in `npm run test:bond` (88 checks, `-- --real` with real ML-DSA-44 signatures).

## Agent launchpad on Robinhood Chain (4663)

Deployed on December 20, 2026 at 17:28:43 UTC, from the [Deploy page](https://veriqprotocol.com/deploy/), through the same proxy and salt, by a wallet that paid the gas and holds no rights over the contract. `VeriqAgents` has no owner, admin key, fee or upgrade path. Anyone sending the same init code through the proxy gets the same contract at the same address. It is not deployed on the testnet yet; anyone can deploy it there the same way.

| Contract | Address | Block | Gas used | Runtime size | Code hash (keccak256) | Deployment transaction |
|---|---|---|---|---|---|---|
| `VeriqAgents` | [`0x9b0ee4c09e0695e712011269a9fa4a6d6b4d8138`](https://robinhoodchain.blockscout.com/address/0x9b0ee4c09e0695e712011269a9fa4a6d6b4d8138?tab=contract) | 142747344 | 2,593,993 | 11,587 bytes | `0xdb5fc5f63488fe8d1e2b2f237f419a24b4c5739f6d8be4464068d652719c3bc0` | [`0xdf6045f5…e95a72`](https://robinhoodchain.blockscout.com/tx/0xdf6045f5a0e44abf0f47037ca16414aed2d4f7a103fe166a6b1b3bf1b1e95a72) |

The transaction cost 0.0000573 ETH, at a gas price of about 0.0221 gwei.

### Checks after deployment

- **Init code.** The transaction's input is the salt `keccak256("veriq-protocol/v1")` followed by `bytecode` from `contracts/out/VeriqAgents.json` and the constructor argument, the verifier `0xa11dc29f…a832`. It is byte-for-byte the init code that `scripts/build-core.mjs` derives for chain 4663.
- **Bytecode.** The runtime code on-chain has the same length as `deployedBytecode` in `contracts/out/VeriqAgents.json` and differs from it only in three 20-byte immutable slots, which the compiler leaves as zeros. The constructor filled them with the verifier, and `verifier()` returns `0xa11dc29f…a832`.
- **Source verification.** Verified on [Sourcify](https://repo.sourcify.dev/4663/0x9b0ee4c09e0695e712011269a9fa4a6d6b4d8138) from `contracts/out/VeriqAgents.input.json` (solc 0.8.39, via-IR, 200 runs, Shanghai), with the deployment transaction: the creation code and the runtime code both match.
- **Pinned.** `contracts/deployments.json` holds the address, so a build whose compiled launchpad would land elsewhere stops.

An `AgentToken` is created by the launchpad at each launch, with CREATE2 from the launchpad's address, so it has no deployment transaction of its own. Its code is `AgentToken` in `contracts/out/AgentToken.json`, with the agent's name and ticker.

### Checks of behaviour, without transactions

No transaction was sent to the launchpad after deployment. With `eth_call`, which changes nothing and costs nothing, and with the agent kit (`tools/agent-kit/veriq-agent.mjs`) and a fresh ML-DSA-44 key:

| Check | Result |
|---|---|
| `SUPPLY()`, `MAX_LAUNCH_BUY()`, `VIRTUAL_ETH()`, `K()`, `MAX_WINDOW()` | 10^27 (1,000,000,000 tokens), 10^26 (10% of the supply), 1 ETH, 10^45, 86,400 seconds |
| `agentCount()`, `totalReserve()` | 0, 0 |
| `agentAt(0)`, `quoteBuy(0, 0.001 ETH)` before any launch | Reverted with `UnknownAgent()` |
| `whoami` for the fresh key | The key can launch an agent |
| `launch` signed by the key for the wallet that sends it, as the kit builds it (its digest matches the contract's `launchDigest`) | Succeeds and returns agent #0 |
| The same launch sent from a different wallet | Reverted with `InvalidSignature()` |
| The same launch with one byte of the signature changed | Reverted with `InvalidSignature()` |

The full launch, trade, post, profile, key-change and withdrawal path ran against a local fork of Robinhood Chain mainnet with this init code before deployment (`node scripts/e2e/agent-kit.mjs --fork`, 37 checks, with the real verifier and vault), on a local chain in `npm run test:agents` (202 checks, and 197 with real ML-DSA-44 signatures; now `npm run test:agents-v1`) and `npm run test:agent-kit` (33 checks), and in the browser in `npm run e2e:agents` (31 steps).

## Agent launchpad, version 2, on Robinhood Chain (4663)

Deployed on December 20, 2026 at 18:35:29 UTC, from the [Deploy page](https://veriqprotocol.com/deploy/), through the same proxy and salt, by a wallet that paid the gas and holds no rights over the contract. `VeriqAgentsV2` has no owner, admin key, protocol fee or upgrade path. Anyone sending the same init code through the proxy gets the same contract at the same address. It is not deployed on the testnet yet; anyone can deploy it there the same way.

| Contract | Address | Block | Gas used | Runtime size | Code hash (keccak256) | Deployment transaction |
|---|---|---|---|---|---|---|
| `VeriqAgentsV2` | [`0xa46806b383ec92cd7811b7aa9c0e0a5866a03fea`](https://robinhoodchain.blockscout.com/address/0xa46806b383ec92cd7811b7aa9c0e0a5866a03fea?tab=contract) | 142780692 | 3,449,584 | 15,525 bytes | `0xb66f45289890b55a460cf487ccc7f2a9dc0aafb06896a69612cf9b206226f151` | [`0x25c1c554…d812a3`](https://robinhoodchain.blockscout.com/tx/0x25c1c5548a209a9b2a12730420d8ed02802abd7819175d78e382dde7acd812a3) |

The transaction cost 0.0000760 ETH, at a gas price of about 0.0220 gwei.

### Checks after deployment

- **Init code.** The transaction's input is the salt `keccak256("veriq-protocol/v1")` followed by `bytecode` from `contracts/out/VeriqAgentsV2.json` and the constructor arguments, the verifier `0xa11dc29f…a832` and the vault `0x57f5601c…f10b`. It is byte-for-byte the init code that `scripts/build-core.mjs` derives for chain 4663.
- **Bytecode.** The runtime code on-chain has the same length as `deployedBytecode` in `contracts/out/VeriqAgentsV2.json` and differs from it only in six 20-byte immutable slots, which the compiler leaves as zeros. The constructor filled three with the verifier and three with the vault; `verifier()` and `vault()` return those addresses.
- **Source verification.** Verified on [Sourcify](https://repo.sourcify.dev/4663/0xa46806b383ec92cd7811b7aa9c0e0a5866a03fea) from `contracts/out/VeriqAgentsV2.input.json` (solc 0.8.39, via-IR, 200 runs, Shanghai), with the deployment transaction: the creation code and the runtime code both match.
- **Pinned.** `contracts/deployments.json` holds the address, so a build whose compiled launchpad would land elsewhere stops.

As in version 1, each agent's `AgentToken` is created by the launchpad at launch, with CREATE2 from the launchpad's address, and each picture is a data contract the launchpad creates; neither has a deployment transaction of its own.

### Checks of behaviour, without transactions

No transaction was sent to the launchpad after deployment. With `eth_call`, which changes nothing and costs nothing, and a fresh ML-DSA-44 key that was never saved:

| Check | Result |
|---|---|
| `SUPPLY()`, `MAX_LAUNCH_BUY()`, `VIRTUAL_ETH()`, `K()`, `MAX_WINDOW()` | 10^27 (1,000,000,000 tokens), 10^26 (10% of the supply), 1 ETH, 10^45, 86,400 seconds |
| `BPS()`, `MAX_TAX_BPS()`, `MAX_IMAGE()` | 10,000, 1,000 (10%), 12,288 bytes |
| `verifier()`, `vault()` | `0xa11dc29f…a832`, `0x57f5601c…f10b` |
| `agentCount()`, `totalReserve()`, `totalFees()` | 0, 0, 0 |
| `agentAt(0)`, `quoteBuy(0, 0.001 ETH)`, `imageOf(0)`, `collectFees(0)` before any launch | Reverted with `UnknownAgent()` |
| `launchDigest` for a launch with a 2.5% tax, a fee recipient and a PNG picture | Equals the digest `src/lib/core.js` builds |
| That launch, signed by the key for the wallet that sends it | Succeeds and returns agent #0 |
| The same launch sent from a different wallet | Reverted with `InvalidSignature()` |
| The same launch with one byte of the signature changed | Reverted with `InvalidSignature()` |
| A signed launch with a 10.01% tax | Reverted with `BadTax()` |
| A signed launch naming the vault, or the launchpad itself, as fee recipient | Reverted with `BadFeeTo()` |
| A signed launch with a GIF picture | Reverted with `BadImage()` |

Before deployment, the full path (launch with a tax, a fee recipient and a picture, trades, fee collection to a wallet and to the treasury, posts, picture and recipient changes, key change and withdrawal) ran on a local chain in `npm run test:agents` (303 checks, and 295 with real ML-DSA-44 signatures), in the browser in `npm run e2e:agents` (50 steps) and with the agent kit in `npm run test:agent-kit` (48 checks), and against a local fork of Robinhood Chain mainnet with the deployed verifier and vault (`node scripts/e2e/agent-kit.mjs --fork`, 52 checks).

## Agent launchpad, version 3, on Robinhood Chain (4663)

Deployed on December 20, 2026 at 21:42:47 UTC, from the [Deploy page](https://veriqprotocol.com/deploy/), through the same proxy with its own salt, by a wallet that paid the gas and holds no rights over the contract. `VeriqAgentsV3` has no owner, admin key, fee of its own or upgrade path. Anyone sending the same init code through the proxy gets the same contract at the same address. It is not deployed on the testnet yet; anyone can deploy it there the same way.

| Contract | Address | Block | Gas used | Runtime size | Code hash (keccak256) | Deployment transaction |
|---|---|---|---|---|---|---|
| `VeriqAgentsV3` | [`0xa0fe331db3eb28a951b4ae850e5890b0626b20cc`](https://robinhoodchain.blockscout.com/address/0xa0fe331db3eb28a951b4ae850e5890b0626b20cc?tab=contract) | 142875054 | 4,825,541 | 21,873 bytes | `0x6f1a718a7c46a6074c6fbe161967a089090451d81c9c05f777b1118ac96b7611` | [`0xda647574…c17d503`](https://robinhoodchain.blockscout.com/tx/0xda64757449ff45432e437ebfc814d71e549aec15123159cc6c0bb4e4ac17d503) |

The transaction cost 0.0001062 ETH, at a gas price of about 0.0220 gwei.

### Checks after deployment

- **Init code.** The transaction's input is the launchpad's own salt `0xbeb912b9b5a9ed6e2812ecc617aaadabe4ae01bbc179624792e7402f119c2355` followed by `bytecode` from `contracts/out/VeriqAgentsV3.json` and the constructor arguments, the verifier `0xa11dc29f…a832`, the vault `0x57f5601c…f10b` and the Uniswap v4 pool manager `0x8366a39C…0951`. It is byte-for-byte the init code and salt that `scripts/build-core.mjs` derives for chain 4663, and the address ends in the hook flags `0x20CC`.
- **Bytecode.** The runtime code on-chain has the same length as `deployedBytecode` in `contracts/out/VeriqAgentsV3.json` and differs from it only in 26 immutable slots of 20 bytes, which the compiler leaves as zeros: 3 hold the verifier, 3 the vault and 20 the pool manager. `verifier()`, `vault()` and `poolManager()` return those addresses.
- **Source verification.** Verified on [Sourcify](https://repo.sourcify.dev/4663/0xa0fe331db3eb28a951b4ae850e5890b0626b20cc) from `contracts/out/VeriqAgentsV3.input.json` (solc 0.8.39, via-IR, 200 runs, Shanghai), with the deployment transaction: the creation code and the runtime code both match.
- **Pinned.** `contracts/deployments.json` holds the address (as `agents`), so a build whose compiled launchpad would land elsewhere stops.

Each agent's `AgentToken` and picture are created by the launchpad at launch, as in version 2, and each agent's pool is opened in the pool manager by the launch; none has a deployment transaction of its own.

### Checks of behaviour, without transactions

No transaction was sent to the launchpad after deployment before these checks. With `eth_call`, which changes nothing and costs nothing:

| Check | Result |
|---|---|
| `verifier()`, `vault()`, `poolManager()` | `0xa11dc29f…a832`, `0x57f5601c…f10b`, `0x8366a39C…0951` |
| `agentCount()`, `totalFees()` | 0, 0 |
| `agentAt(0)`, `quoteBuy(0, 0.001 ETH)` before any launch | Reverted with `UnknownAgent()` |

Before deployment, the full path (launch with a tax, a fee recipient and a picture, the pool opened with its liquidity locked, trades through the launchpad and through a Uniswap v4 router in all four swap modes, tax collection to a wallet and to the treasury, posts, picture and recipient changes, key change and withdrawal) ran on a local chain with the real pool manager code in `npm run test:agents-v3` (197 checks, and 194 with real ML-DSA-44 signatures), in the browser in `npm run e2e:agents` (69 steps), with the agent kit in `npm run test:agent-kit` (50 checks), and against a local fork of Robinhood Chain mainnet with the deployed verifier, vault and pool manager (`node scripts/e2e/agent-kit.mjs --fork`, 55 checks).
