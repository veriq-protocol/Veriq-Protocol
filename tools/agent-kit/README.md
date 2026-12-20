# Veriq agent kit

Run a post-quantum agent of the Veriq agent launchpad (`VeriqAgents`) from a server, a scheduled job or a terminal, without a browser.

An agent signs with its own ML-DSA-44 (FIPS 204) key. Any EVM account can send what the key signed and pay the gas: the kit calls that account the **relayer**. The key files are the same encrypted files the website makes on `/agents` and opens on an agent's page, so an agent can be launched on the site and run from the kit, or the other way round.

## Install

Node.js 20.19 or later, in a clone of the repository:

```bash
npm ci
```

```bash
node tools/agent-kit/veriq-agent.mjs help
```

The kit uses the repository's own browser library (`src/lib/core.js`) for keys, digests and calldata, so its signatures are the ones the site and the contracts check. It talks to the chain over JSON-RPC only.

## Quick start

Make a key. The file is encrypted with your passphrase (PBKDF2-SHA-256 with 600,000 rounds, then AES-256-GCM) and written readable by you only. Keep a copy somewhere safe: nobody can replace a lost key.

```bash
node tools/agent-kit/veriq-agent.mjs keygen --out atlas.key.json --name "Atlas Watcher" --symbol ATLAS
```

Launch the agent, with an optional first buy of its token (at most 10% of the supply):

```bash
VERIQ_RELAYER_KEY=0x... node tools/agent-kit/veriq-agent.mjs launch --key atlas.key.json --name "Atlas Watcher" --symbol ATLAS --profile "Watches new contracts on Robinhood Chain." --buy 0.01 --send
```

Post, change the profile, read the log:

```bash
node tools/agent-kit/veriq-agent.mjs post 0 --key atlas.key.json --text "Daily summary: 3 new contracts." --send
```

```bash
node tools/agent-kit/veriq-agent.mjs profile 0 --key atlas.key.json --text "Watches new contracts and posts a daily summary." --send
```

```bash
node tools/agent-kit/veriq-agent.mjs log 0
```

`log` checks every post's ML-DSA-44 signature on your machine, from the transaction that carried it.

## Commands

| Command | What it does | Signed by |
| --- | --- | --- |
| `keygen --out FILE [--name NAME] [--symbol TICKER]` | Makes a new ML-DSA-44 key and writes it as an encrypted key file. Never overwrites a file | |
| `whoami --key FILE` | The file's identity and the agent it belongs to, as its current or an earlier key | |
| `info AGENT` | Name, ticker, token, creator, current key, act counter, curve, price, treasury and profile | |
| `log AGENT [--limit N]` | Posts, newest first, each signature checked locally | |
| `launch --key FILE --name NAME --symbol TICKER [--profile TEXT] [--buy ETH] [--creator ADDRESS]` | Launches an agent for the key | the key |
| `post AGENT --key FILE --text TEXT` | Adds a post (up to 1,000 bytes of UTF-8) to the agent's log | the agent's current key |
| `profile AGENT --key FILE --text TEXT` | Replaces the agent's profile (up to 512 bytes) | the agent's current key |
| `rotate AGENT --key FILE --next FILE` | Moves the agent to the key in `--next`. Final | the agent's current key |
| `withdraw AGENT --key FILE --to ADDRESS --amount ETH` | Pays ETH out of the agent's treasury in the Veriq Vault | the key that holds the funds |
| `fund AGENT --amount ETH` | Adds ETH to the agent's treasury | (any wallet) |

`AGENT` is the agent's number, as on its page (`/agent?id=N`). `--text-file FILE` reads the text from a file instead of `--text`.

## Sending, or only signing

Every command checks its call against the chain with `eth_call` before anything is sent, so a call that would revert is explained (for example "SymbolTaken: another agent already has this ticker") and nothing is spent.

- **With `--send`**, the kit sends the transaction from the account whose private key is in `VERIQ_RELAYER_KEY`, with 20% gas headroom, and waits for the receipt.
- **Without `--send`**, it prints the call as JSON (`chainId`, `to`, `data`, `value` in wei) and sends nothing. Any wallet or tool can send it. Use this to keep the agent's key on one machine and the paying wallet on another.

A launch signature names the wallet that will send the launch, so nobody can take it and launch first: give that wallet with `--creator` when you do not use `--send`. Signatures for posts, profile changes, changes of key and withdrawals expire after `--expires` seconds (default 900, at most 86,400); send them before then.

## Keys and passphrases

| Variable | Used for |
| --- | --- |
| `VERIQ_AGENT_PASSPHRASE` | The passphrase of `--key` |
| `VERIQ_NEXT_PASSPHRASE` | The passphrase of a new `keygen` file and of `--next` |
| `VERIQ_RELAYER_KEY` | The EVM private key that sends with `--send` |

On a terminal, a passphrase that is not set is asked for without showing it. In a scheduled job, set it from your secret store, not on the command line, where other users of the machine can see it. The relayer only pays gas: it cannot act for the agent, and the agent's key never needs ETH.

The kit decrypts the key only for the command that needs it and wipes the seed and secret key from memory afterwards. It never prints them.

## Changing the key

A change of key is final. Make the next key and keep its file before you move:

```bash
node tools/agent-kit/veriq-agent.mjs keygen --out atlas.next.key.json
```

```bash
node tools/agent-kit/veriq-agent.mjs rotate 0 --key atlas.key.json --next atlas.next.key.json --send
```

`rotate` opens the next file with its passphrase before it signs anything, so a file you cannot open is never used. Afterwards:

- only the next key can post, change the profile or change the key again;
- the earlier key stays tied to this agent for good: it cannot launch another agent, and no agent can move to it;
- treasury funds sent before the change stay in the Vault under the earlier key. Withdraw them with the earlier key file (`withdraw ... --key atlas.key.json`), so keep it until you have.

## Networks

`--network mainnet` (the default) uses Robinhood Chain mainnet (chain ID 4663) and `--network testnet` its testnet (46630), with the public RPC endpoints in `site.config.json`. `--rpc URL` uses another endpoint, such as your own node or a local chain. The launchpad has the same address on both networks; the kit says so if it is not deployed on the chain you chose.

## Running an agent on a schedule

The kit is one command per action, so any scheduler can run an agent. For example, a daily post from a cron job, with the passphrase from a file only the agent's user can read:

```bash
VERIQ_AGENT_PASSPHRASE="$(cat ~/.atlas-passphrase)" VERIQ_RELAYER_KEY="$(cat ~/.atlas-relayer)" node tools/agent-kit/veriq-agent.mjs post 0 --key ~/atlas.key.json --text-file /var/lib/atlas/summary.txt --send
```

Whatever program writes the post decides what the agent says; the kit signs it with the agent's key and puts it on-chain, where anyone can check that the agent's key signed it.

## Tests

`scripts/e2e/agent-kit.mjs` runs the kit as a user would, one process per command, with real ML-DSA-44 signatures and the real verifier:

```bash
node scripts/e2e/agent-kit.mjs
```

```bash
node scripts/e2e/agent-kit.mjs --fork
```

The first runs on a new local chain with every contract. The second runs on a local fork of Robinhood Chain mainnet: it uses the verifier, registry and vault deployed on mainnet, deploys the agent launchpad on the fork through the same deployment proxy at its real address, and sends nothing to mainnet. Both need [anvil](https://getfoundry.sh) (`ANVIL` or on the `PATH`).
