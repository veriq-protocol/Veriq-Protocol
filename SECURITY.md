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

- The contracts in `contracts/src/`: `MLDSA44Verifier`, the `Veriq` library, `VeriqRegistry`, `VeriqVault` and `VeriqBond`.
- The browser library `src/lib/core.js`, which builds every digest and transaction the site signs or sends.
- Key handling on the site: key generation, encryption and backup files, and signing in `public/js/`.
- The specification, `contracts/PROTOCOL.md`, where it disagrees with the code.

Out of scope:

- The limits listed in [PROTOCOL.md, "Limits and trust assumptions"](contracts/PROTOCOL.md#limits-and-trust-assumptions) and in section 9 of the [internal review](audit/internal-review.md), unless you find a way around them that is not described there.
- Third-party services: GitHub Pages, Privy, wallets, Robinhood Chain and its RPC endpoints.
- Denial of service against the website, spam, and social engineering.
- Findings from automated scanners without a working attack.

## Status

The contracts are **live on Robinhood Chain mainnet (chain ID 4663) and its testnet (46630)**, at the same addresses, with their source verified on the explorer and on Sourcify ([deployment record](contracts/DEPLOYMENTS.md)). They **have not been audited by a third party**. The verifier, the registry and the vault have had one internal review before deployment, and `VeriqBond` its own; the reports and the fixes are in [`audit/`](audit/). There is no bug bounty programme at this time.

## Supported versions

Only the latest commit on `main` is supported. The deployed contracts cannot be upgraded: there is no owner or admin key. A fix would mean new contracts at new addresses, and this file would then say which addresses are current. The current addresses, on both networks:

| Contract | Address |
| --- | --- |
| `MLDSA44Verifier` | `0xa11dc29f0ad03c5270ccdbd562b5fd950ea8a832` |
| `VeriqRegistry` | `0x0c66a3312d3db14fbffbd2d08f1a9cd487760e5a` |
| `VeriqVault` | `0x57f5601c7ebf1a6717e01179132fff7f057ef10b` |

`VeriqBond`, the token bond, exists on Robinhood Chain mainnet only, because the token it holds exists there only: `0xd47baca8c25aead7aa2c232bf3c20384183d6bc0`.
