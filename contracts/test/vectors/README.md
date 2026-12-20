# Test vectors

`acvp-ml-dsa-44.json` holds the ML-DSA-44 test groups of NIST's ACVP test vectors for FIPS 204
(`ML-DSA-sigVer-FIPS204` and `ML-DSA-sigGen-FIPS204`, `internalProjection.json`) from
[usnistgov/ACVP-Server](https://github.com/usnistgov/ACVP-Server), release v1.1.0.44, commit
`c719d09ba78c58c8a2083f0967c23fafb2e088bc`. The SHA-256 of both source files is pinned in
`contracts/tools/acvp-mldsa44.mjs`, which writes this file:

```
node contracts/tools/acvp-mldsa44.mjs                # downloads the two files at the pinned commit
node contracts/tools/acvp-mldsa44.mjs --from <dir>   # or reads them from a checkout of ACVP-Server
```

`npm run test:acvp` (`contracts/test/acvp.test.mjs`) checks the verifier against every case it can run.

The vectors come from the National Institute of Standards and Technology (NIST). The file keeps NIST's
notice in its `notice` field, with the changes made: only the ML-DSA-44 groups are kept, and the fields
`sk`, `deferred` and `rnd` are removed (December 19, 2026). The remaining values are unchanged.

`uniswap-v4-pool-manager.json` holds the runtime code of the Uniswap v4 PoolManager that version 3 of
the agent launchpad uses, read with `eth_getCode` at `0x8366a39CC670B4001A1121B8F6A443A643e40951` on
Robinhood Chain (chain 4663) on December 20, 2026; the testnet (chain 46630) has the same code at the same
address. `codeHash` is its keccak256. The launchpad tests (`npm run test:agents`) and the local chain
(`scripts/dev-chain.mjs`) install it at that address with `anvil_setCode`, so the launchpad runs against the
real pool manager. Uniswap v4 core is licensed under the Business Source License 1.1; this copy is used only
to run tests.
