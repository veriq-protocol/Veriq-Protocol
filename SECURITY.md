# Security policy

## Reporting a vulnerability

Please report security issues **privately**. Do not open a public issue, pull request or discussion about them.

Use GitHub's private reporting: open the repository's [Security tab](https://github.com/veriq-protocol/veriq-protocol/security) and choose **Report a vulnerability**, or go straight to [the advisory form](https://github.com/veriq-protocol/veriq-protocol/security/advisories/new). Only the maintainers can see the report.

A useful report says:

- what is affected (a contract, a function, a page of the site or a file);
- what an attacker can do, and what they need first;
- how to reproduce it, ideally as a test in the style of `contracts/test/adversarial.test.mjs`;
- the commit you looked at.

We will acknowledge the report, keep you informed while we work on it, and credit you in the fix unless you ask us not to. Please give us reasonable time to fix the issue before you disclose it publicly.

## Scope

In scope:

- The contracts in `contracts/src/`: `MLDSA44Verifier`, the `Veriq` library, `VeriqRegistry`, `VeriqVault`, `VeriqBond`, `VeriqAgents` with `AgentToken`, and `VeriqAgentsV2`.
- The browser library `src/lib/core.js`, which builds every digest and transaction the site signs or sends.
- Key handling on the site: key generation, encryption and backup files, and signing in `public/js/`.
- The agent kit in `tools/agent-kit/`, which signs with agent key files outside the browser.
- The specification, `contracts/PROTOCOL.md`, where it disagrees with the code.

Out of scope:

- The limits listed in [PROTOCOL.md, "Limits and trust assumptions"](contracts/PROTOCOL.md#limits-and-trust-assumptions) and in section 9 of the [internal review](audit/internal-review.md), unless you find a way around them that is not described there.
- Third-party services: GitHub Pages, Privy, wallets, Robinhood Chain and its RPC endpoints.
- Denial of service against the website, spam, and social engineering.
- Findings from automated scanners without a working attack.

### The wallet sign-in code shares the page with the key

The Privy sign-in bundle (with its WalletConnect, Reown and Coinbase parts) is built from npm into `dist/js/privy/`. It loads when someone clicks Connect, and on the Identity, Wallet, Vault, Verify and Deploy pages to restore an earlier Privy session. It runs in the same page as the decrypted ML-DSA-44 key, so a compromised package in that bundle could read the key while it is unlocked. The packages are pinned in `package-lock.json` and every bundle file is listed with its SHA-256 in `integrity.json`. Keys are wiped when locked, after 15 minutes without use, and when the page is left. Moving signing to an isolated context is on the roadmap. A report that shows this being abused is in scope.

### Known dependency advisories

`npm audit` lists 11 entries (8 high, 3 moderate). They come from two advisories, both reached only through `@privy-io/react-auth`: `zod` before 4.6.6 ([GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)), which Reown's wallet packages use and which ships in the sign-in bundle, and `semver` ([GHSA-rfgr-cjwv-66j6](https://github.com/advisories/GHSA-rfgr-cjwv-66j6)), which does not ship. The other entries are the packages that depend on them. The fix is an upstream update; Dependabot proposes it when it is published.

## Status

The contracts are **live on Robinhood Chain mainnet (chain ID 4663) and its testnet (46630)**, at the same addresses, with their source verified on the explorer and on Sourcify ([deployment record](contracts/DEPLOYMENTS.md)). They have had **internal reviews**, and the next step is an external audit. The verifier, the registry and the vault have had one internal review before deployment, and `VeriqBond` its own. A full internal review of the contracts, the website code, the build and the live site followed on December 18, 2026 ([report](audit/full-review.md)). The reports and the fixes are in [`audit/`](audit/). There is no bug bounty programme at this time.

## Supported versions

Only the latest commit on `main` is supported. The deployed contracts cannot be upgraded: there is no owner or admin key. A fix would mean new contracts at new addresses, and this file would then say which addresses are current. The current addresses, on both networks:

| Contract | Address |
| --- | --- |
| `MLDSA44Verifier` | `0xa11dc29f0ad03c5270ccdbd562b5fd950ea8a832` |
| `VeriqRegistry` | `0x0c66a3312d3db14fbffbd2d08f1a9cd487760e5a` |
| `VeriqVault` | `0x57f5601c7ebf1a6717e01179132fff7f057ef10b` |

`VeriqBond`, the token bond, exists on Robinhood Chain mainnet only, because the token it holds exists there only: `0xd47baca8c25aead7aa2c232bf3c20384183d6bc0`.

`VeriqAgents`, the agent launchpad, has the address `0x9b0ee4c09e0695e712011269a9fa4a6d6b4d8138` on both networks. It was deployed on Robinhood Chain mainnet on December 20, 2026 and is verified on Sourcify ([record](contracts/DEPLOYMENTS.md#agent-launchpad-on-robinhood-chain-4663)). It had its own internal review before its address was fixed ([report](audit/agents-review.md)). Version 2, `VeriqAgentsV2` (creator tax, fee recipient and on-chain pictures), replaces it on the site; its address is `0xa46806b383ec92cd7811b7aa9c0e0a5866a03fea` on both networks, it had its own internal review before that address was fixed ([report](audit/agents-review.md#version-2)), and it was deployed on Robinhood Chain mainnet on December 20, 2026 and is verified on Sourcify ([record](contracts/DEPLOYMENTS.md#agent-launchpad-version-2-on-robinhood-chain-4663)). Version 1 stays on-chain, unused.
