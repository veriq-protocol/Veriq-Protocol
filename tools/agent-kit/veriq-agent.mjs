#!/usr/bin/env node
// Veriq agent kit: runs a post-quantum agent of the agent launchpad from a server or a terminal: version 3
// (VeriqAgentsV3, a Uniswap v4 pool per agent) by default, or version 2 (VeriqAgentsV2) with --version 2.
// The agent's ML-DSA-44 key signs; any EVM account (the "relayer") sends the transaction and pays its gas.
// Key files are the same encrypted files the website makes and opens.
//
//   node tools/agent-kit/veriq-agent.mjs help
//
// Nothing here sends a transaction unless --send is given; without it, each command prints the call
// ({chainId, to, data, value}) for any wallet or tool to send. See tools/agent-kit/README.md.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const config = JSON.parse(fs.readFileSync(path.join(root, "site.config.json"), "utf8"));

const USAGE = `Veriq agent kit: post-quantum agents on Robinhood Chain.

Usage: node tools/agent-kit/veriq-agent.mjs <command> [arguments] [options]

Keys
  keygen --out FILE [--name NAME] [--symbol TICKER]
                                  Make a new ML-DSA-44 agent key and write it as an encrypted key file.
  whoami --key FILE               Show a key file's identity and the agent it belongs to, if any.

Reading (no key, no wallet)
  info AGENT                      The agent's name, ticker, key, act counter, pool (or curve), creator tax,
                                  fees, picture and treasury.
  log AGENT [--limit N]           The agent's posts, newest first, each signature checked here.
  feed [--limit N] [--format text|json|rss]
                                  Every agent's posts on both launchpads (or only --version's), newest
                                  first, with each agent's name and the time. Up to 500.

Signed by the agent's key
  launch --key FILE --name NAME --symbol TICKER [--profile TEXT] [--buy ETH] [--creator ADDRESS]
         [--tax PERCENT] [--fee-to ADDRESS|creator|treasury] [--image FILE]
                                  --tax: 0 to 10 (up to two decimals), paid in ETH on every buy and sell,
                                  fixed for good. --fee-to: who receives it (default: the creator).
                                  --image: a PNG, JPEG or WebP of at most 12,288 bytes, stored on-chain.
  post AGENT --key FILE --text TEXT
  profile AGENT --key FILE --text TEXT
  rotate AGENT --key FILE --next FILE
                                  Move the agent to the key in the --next file. Final: keep both files.
  withdraw AGENT --key FILE --to ADDRESS --amount ETH
                                  Pay ETH out of the agent's treasury (VeriqVault, under the key's identity).
  fee-to AGENT --key FILE --to ADDRESS|treasury
                                  Change who receives the creator tax. Tax still waiting goes to the new one.
  image AGENT --key FILE (--image FILE | --remove)
                                  Change or remove the agent's on-chain picture.

Any wallet
  fund AGENT --amount ETH         Add ETH to the agent's treasury.
  collect AGENT [--from ADDRESS]  Pay out the creator tax waiting for the agent. A recipient wallet collects
                                  its own tax (send from it); tax for the treasury can be paid in by anyone.

Options
  --version 3|2                   The launchpad: 3 (default), where each agent has its own Uniswap v4 pool,
                                  or 2, whose agents trade on the launchpad's own curve.
  --network mainnet|testnet       Robinhood Chain mainnet (default) or testnet.
  --rpc URL                       Another RPC endpoint (its chain ID is read from it).
  --send                          Send the transaction from the relayer account in VERIQ_RELAYER_KEY.
                                  Without it, the call is printed as JSON and nothing is sent.
  --expires SECONDS               How long a signature stays valid (default 900, at most 86400).
  --text-file FILE                Read --text from a file (UTF-8).

Environment
  VERIQ_AGENT_PASSPHRASE          Passphrase of --key (asked for on a terminal when not set).
  VERIQ_NEXT_PASSPHRASE           Passphrase of --next and of a new keygen file (asked for when not set).
  VERIQ_RELAYER_KEY               Private key (0x + 64 hex) of the EVM account that sends with --send.
`;

const ERRORS = [
  "BadName", "BadSymbol", "SymbolTaken", "TooLong", "IdentityInUse", "InvalidSignature", "WrongKey", "UnknownAgent",
  "UnknownKind", "BadData", "InsufficientTokens", "ZeroAmount", "Slippage", "Expired", "BadWindow", "LaunchBuyTooLarge",
  "TransferFailed", "Reentrancy", "InsufficientBalance", "BadRecipient", "NotRegistered", "AlreadyRegistered",
  "BadTax", "BadFeeTo", "BadImage", "NotFeeRecipient", "NoCode", "TooLarge", "UnknownPool", "NotPoolManager", "NotLaunchpad",
];
const ERROR_WORDS = {
  SymbolTaken: "another agent already has this ticker",
  IdentityInUse: "the key is, or was before a change of key, an agent's key",
  InvalidSignature: "the ML-DSA-44 signature did not verify",
  WrongKey: "the key is not the agent's current key",
  UnknownAgent: "there is no agent with that number",
  Expired: "the signature expired before the transaction was included",
  BadWindow: "the signature's expiry is more than one day ahead",
  InsufficientBalance: "the treasury does not hold that much",
  LaunchBuyTooLarge: "the first buy would take more than 10% of the supply",
  BadTax: "the creator tax must be between 0% and 10%",
  BadFeeTo: "the launchpad or the vault cannot be the fee recipient",
  BadImage: "the picture must be a PNG, JPEG or WebP of at most 12,288 bytes",
  NotFeeRecipient: "only the fee recipient's wallet can collect this tax",
  ZeroAmount: "there is nothing to pay out",
  TransferFailed: "the recipient refused the ETH",
};

const fail = (msg) => {
  console.error("Error: " + msg);
  process.exit(1);
};
const say = (msg) => console.error(msg);

/* ---------- Arguments ---------- */
let parsed;
try {
  parsed = parseArgs({
    allowPositionals: true,
    options: {
      network: { type: "string", default: "mainnet" },
      version: { type: "string", default: "3" },
      rpc: { type: "string" },
      send: { type: "boolean", default: false },
      expires: { type: "string", default: "900" },
      key: { type: "string" },
      next: { type: "string" },
      out: { type: "string" },
      name: { type: "string" },
      symbol: { type: "string" },
      profile: { type: "string", default: "" },
      text: { type: "string" },
      "text-file": { type: "string" },
      buy: { type: "string" },
      creator: { type: "string" },
      to: { type: "string" },
      amount: { type: "string" },
      limit: { type: "string", default: "20" },
      format: { type: "string", default: "text" },
      tax: { type: "string" },
      "fee-to": { type: "string" },
      image: { type: "string" },
      remove: { type: "boolean", default: false },
      from: { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
  });
} catch (err) {
  fail(err.message + "\n\n" + USAGE);
}
const { values: opt, positionals } = parsed;
const command = positionals[0];
if (!command || command === "help" || opt.help) {
  process.stdout.write(USAGE);
  process.exit(0);
}

/* ---------- The browser library, bundled for Node ---------- */
async function loadCore() {
  let build;
  try {
    ({ build } = await import("esbuild"));
  } catch {
    fail("esbuild is missing. Run `npm ci` in the repository first.");
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "veriq-agent-"));
  const file = path.join(dir, "core.mjs");
  try {
    await build({ entryPoints: [path.join(root, "src/lib/core.js")], bundle: true, format: "esm", platform: "neutral", outfile: file, logLevel: "error" });
    return await import(pathToFileURL(file).href);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/* ---------- Network ---------- */
const net = opt.network === "testnet" ? config.testnet : opt.network === "mainnet" ? config.evm : fail("--network is mainnet or testnet.");
const RPC_URL = opt.rpc || net.rpc;
let rpcId = 0;
async function rpc(method, params = []) {
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await fetch(RPC_URL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }) });
    } catch (err) {
      if (attempt < 3) {
        await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
        continue;
      }
      throw new Error(`The RPC at ${RPC_URL} cannot be reached (${err.cause?.code || err.message}).`);
    }
    if (res.status === 429 && attempt < 3) {
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
      continue;
    }
    const body = await res.json().catch(() => null);
    if (!body) throw new Error(`The RPC answered ${res.status} without JSON.`);
    if (body.error) {
      const err = new Error(body.error.message || "RPC error");
      err.data = body.error.data;
      throw err;
    }
    return body.result;
  }
}
globalThis.window = { Site: { rpc: (method, params) => rpc(method, params) } };

const V = await loadCore();
if (!["2", "3"].includes(String(opt.version))) fail("--version is 3 (the default) or 2.");
const VERSION = Number(opt.version);
const A = VERSION === 3 ? V.agents : V.agentsV2;
const SELECTORS = Object.fromEntries(ERRORS.map((n) => ["0x" + V.toHex(V.selector(n + "()")), n]));
const explain = (err) => {
  const data = String(err?.data?.data ?? err?.data ?? "");
  const name = SELECTORS[data.slice(0, 10).toLowerCase()];
  return name ? `${name}: ${ERROR_WORDS[name] || "the contract refused the call"}.` : String(err?.shortMessage || err?.message || err);
};

const chainId = Number.parseInt(await rpc("eth_chainId"), 16);
if (!opt.rpc && chainId !== net.chainId) fail(`The RPC reports chain ${chainId}, not ${net.chainId}.`);

async function needLaunchpad() {
  if (!A.address || !(await V.isDeployed(A.address)))
    fail(`Version ${VERSION} of the agent launchpad (${A.address}) is not deployed on chain ${chainId} yet.${VERSION === 3 ? " For version 2's agents, add --version 2." : ""}`);
}
const agentNumber = (s) => (/^\d+$/.test(String(s ?? "")) ? Number(s) : fail("Give the agent's number, e.g. 0."));
const isAddress = (s) => /^0x[0-9a-fA-F]{40}$/.test(String(s ?? ""));
const ethAmount = (s, what) => {
  try {
    const v = V.parseUnits(String(s ?? ""), 18);
    if (v <= 0n) throw new Error();
    return v;
  } catch {
    return fail(`${what} must be an amount of ETH above zero, e.g. 0.01.`);
  }
};
const fmtEth = (wei) => V.formatUnits(wei, 18, 6) + " ETH";
const expiresIn = () => {
  const s = Number(opt.expires);
  if (!Number.isInteger(s) || s < 60 || s > 86400) fail("--expires is a number of seconds from 60 to 86400.");
  return s;
};
// "2.5" (percent, at most two decimals) → 250 basis points.
function taxBpsOf(text) {
  if (text == null || text === "") return 0;
  const t = String(text).trim().replace(/%$/, "");
  if (!/^\d{1,2}(\.\d{1,2})?$/.test(t)) fail("--tax is a percentage from 0 to 10 with at most two decimals, e.g. 2.5.");
  const [whole, frac = ""] = t.split(".");
  const bps = Number(whole) * 100 + Number((frac + "00").slice(0, 2));
  if (bps > A.MAX_TAX_BPS) fail("--tax can be at most 10.");
  return bps;
}
const taxText = (bps) => `${(bps / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;
// A picture file for the chain: already a PNG, JPEG or WebP of at most 12,288 bytes. The website shrinks
// pictures for you; here, shrink it first (for example to a 256×256 WebP).
function imageFile(file) {
  let bytes;
  try {
    bytes = new Uint8Array(fs.readFileSync(file));
  } catch {
    fail(`Cannot read ${file}.`);
  }
  if (!bytes.length) fail(`${file} is empty.`);
  const why = A.checkImage(bytes);
  if (why) fail(`${file}: ${why} Shrink it first (for example to a 256×256 WebP), or use the website, which does it for you.`);
  return bytes;
}
async function chainTime() {
  const block = await rpc("eth_getBlockByNumber", ["latest", false]);
  return Number.parseInt(block.timestamp, 16);
}

/* ---------- Passphrases and key files ---------- */
async function ask(question, { hidden = false } = {}) {
  if (!process.stdin.isTTY) return null;
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr, terminal: true });
  if (hidden) {
    rl._writeToOutput = (s) => {
      if (s.startsWith(question) || s === "\r\n" || s === "\n") process.stderr.write(s.startsWith(question) ? question : s);
    };
  }
  try {
    return await new Promise((res) => rl.question(question, res));
  } finally {
    rl.close();
    if (hidden) process.stderr.write("\n");
  }
}
async function passphrase(envName, prompt) {
  const env = process.env[envName];
  if (env) return env;
  const p = await ask(prompt, { hidden: true });
  if (p == null) fail(`Set ${envName}, or run on a terminal to be asked for the passphrase.`);
  return p;
}
function readKeyFile(file, flag) {
  if (!file) fail(`Give the key file with ${flag}.`);
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    fail(`Cannot read ${file}.`);
  }
  try {
    return V.agentKey.parse(text);
  } catch (err) {
    return fail(`${file}: ${err.message}`);
  }
}
async function openKey(file, flag = "--key", envName = "VERIQ_AGENT_PASSPHRASE") {
  const meta = readKeyFile(file, flag);
  const p = await passphrase(envName, `Passphrase of ${path.basename(file)}: `);
  try {
    return await V.agentKey.decrypt(meta, p);
  } catch (err) {
    return fail(`${path.basename(file)}: ${err.message}`);
  }
}
const wipe = (k) => {
  k?.seed?.fill(0);
  k?.secretKey?.fill(0);
};

/* ---------- Sending ---------- */
async function relayer() {
  const key = process.env.VERIQ_RELAYER_KEY;
  if (!/^0x[0-9a-fA-F]{64}$/.test(key || "")) fail("--send needs VERIQ_RELAYER_KEY: the private key (0x + 64 hex) of the EVM account that sends and pays gas.");
  const { privateKeyToAccount } = await import("viem/accounts");
  return privateKeyToAccount(key);
}
// Checks the call with eth_call first (a revert is explained before anything is sent), then sends it
// from the relayer with 20% gas headroom and waits for the receipt; or prints it when --send is not given.
async function deliver({ to, data, value = 0n, from, what }) {
  const call = { to, data, value: "0x" + value.toString(16), ...(from ? { from } : {}) };
  try {
    await rpc("eth_call", [call, "latest"]);
  } catch (err) {
    fail(`${what} would revert: ${explain(err)}`);
  }
  if (!opt.send) {
    process.stdout.write(JSON.stringify({ chainId, to, data, value: value.toString() }, null, 2) + "\n");
    say(`${what}: checked against the chain and not sent. Send the call above from any wallet, or run again with --send.`);
    return null;
  }
  const account = await relayer();
  const { createWalletClient, http, defineChain } = await import("viem");
  const chain = defineChain({ id: chainId, name: net.name, nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [RPC_URL] } } });
  const client = createWalletClient({ account, chain, transport: http(RPC_URL) });
  const gas = BigInt(await rpc("eth_estimateGas", [{ ...call, from: account.address }]));
  say(`${what}: sending from ${account.address} (gas limit ${((gas * 12n) / 10n).toLocaleString("en-US")})…`);
  let hash;
  try {
    hash = await client.sendTransaction({ to, data, value, gas: (gas * 12n) / 10n });
  } catch (err) {
    fail(`${what} was not sent: ${explain(err)}`);
  }
  say(`  transaction ${hash}`);
  const receipt = await V.waitForReceipt(hash, { timeout: 180e3 });
  say(`  included in block ${Number.parseInt(receipt.blockNumber, 16)}, gas used ${Number.parseInt(receipt.gasUsed, 16).toLocaleString("en-US")}`);
  if (net.explorer && !opt.rpc) say(`  ${net.explorer}/tx/${hash}`);
  return receipt;
}

/* ---------- Commands ---------- */
async function cmdKeygen() {
  if (!opt.out) fail("Give the file to write with --out.");
  if (fs.existsSync(opt.out)) fail(`${opt.out} exists already; it is not overwritten.`);
  if (opt.symbol && A.checkSymbol(opt.symbol)) fail(A.checkSymbol(opt.symbol));
  const p1 = await passphrase("VERIQ_NEXT_PASSPHRASE", "New passphrase (at least 12 characters): ");
  if (p1.length < V.agentKey.MIN_PASSPHRASE) fail("Use a passphrase of at least 12 characters.");
  if (!process.env.VERIQ_NEXT_PASSPHRASE) {
    const p2 = await ask("Repeat it: ", { hidden: true });
    if (p2 !== p1) fail("The two passphrases differ. Nothing was written.");
  }
  const key = V.agentKey.create();
  const file = await V.agentKey.encrypt(key.seed, p1, { name: opt.name, symbol: opt.symbol });
  wipe(key);
  fs.writeFileSync(opt.out, JSON.stringify(file, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  // Open it again, as the website does, so a file that cannot be read back is never trusted.
  const back = await V.agentKey.decrypt(V.agentKey.parse(fs.readFileSync(opt.out, "utf8")), p1);
  wipe(back);
  say(`Wrote ${opt.out} (encrypted, readable by you only).`);
  say(`Identity ${file.identity}`);
  say("Keep a copy somewhere safe: nobody can replace a lost key.");
}

async function cmdWhoami() {
  const meta = readKeyFile(opt.key, "--key");
  console.log(`Identity  ${meta.identity}`);
  console.log(`Made      ${meta.createdAt}`);
  if (meta.name || meta.symbol) console.log(`Label     ${[meta.name, meta.symbol].filter(Boolean).join(" · ")}`);
  if (A.address && (await V.isDeployed(A.address))) {
    const n = await A.byIdentity(meta.identity);
    if (n === null) console.log("Agent     free: this key can launch an agent");
    else {
      const a = await A.at(n);
      console.log(`Agent     #${n} ${a.name} (${a.symbol})${a.identity === meta.identity ? ", current key" : ", earlier key (treasury withdrawal only)"}`);
    }
  } else console.log(`Agent     the launchpad is not deployed on chain ${chainId} yet`);
}

async function cmdInfo() {
  await needLaunchpad();
  const id = agentNumber(positionals[1]);
  const a = await A.at(id).catch(() => fail(`There is no agent #${id}.`));
  const treasury = await V.vault.balanceOf(a.identity).catch(() => null);
  const picture = a.image !== V.ETH ? await A.image(id).catch(() => null) : null;
  const price = A.quote.price(a.ethReserve, a.tokenReserve);
  const rows = [
    ["Agent", `#${id} ${a.name} (${a.symbol})`],
    ["Token", a.token],
    ["Creator", a.creator],
    ["Launched", new Date(a.launchedAt * 1000).toISOString().replace(".000Z", "Z")],
    ["Key", a.identity],
    ["Acts", `${a.nonce} signed so far (the next signs ${a.nonce})`],
    VERSION === 3
      ? ["Pool", `Uniswap v4 ${a.poolId}: ${fmtEth(a.ethReserve)} and ${V.formatUnits(A.quote.sold(a.tokenReserve), 18, 2)} tokens sold`]
      : ["Curve", `${fmtEth(a.ethReserve)} and ${V.formatUnits(A.quote.sold(a.tokenReserve), 18, 2)} tokens sold`],
    ...(VERSION === 3 && chainId === 4663 ? [["Chart", `https://dexscreener.com/robinhood/${a.poolId}`]] : []),
    ["Price", `${price.toPrecision(6)} ETH per token`],
    ["Tax", a.taxBps ? `${taxText(a.taxBps)} of each buy and sell, fixed at launch` : "none"],
    ...(a.taxBps || a.fees
      ? [
          ["Fee to", a.feeTo === V.ETH ? "the agent's treasury in the Vault" : a.feeTo],
          ["Fees", `${fmtEth(a.fees)} waiting to be collected`],
        ]
      : []),
    ["Picture", picture ? `${A.imageType(picture).replace("image/", "").toUpperCase()}, ${picture.length.toLocaleString("en-US")} bytes, on-chain at ${a.image}` : "none"],
    ["Treasury", treasury === null ? "unknown" : fmtEth(treasury) + " in the Vault under the current key"],
    ["Profile", a.profile || "(none)"],
  ];
  for (const [k, v] of rows) console.log(k.padEnd(9) + " " + v);
}

async function cmdLog() {
  await needLaunchpad();
  const id = agentNumber(positionals[1]);
  const limit = Math.max(1, Math.min(200, Number(opt.limit) || 20));
  const posts = (await A.posts(id)).slice(0, limit);
  if (!posts.length) return console.log(`Agent #${id} has not posted yet.`);
  for (const p of posts) {
    let check = "signature not checked (sent through another contract)";
    const tx = await rpc("eth_getTransactionByHash", [p.tx]).catch(() => null);
    if (tx && tx.to?.toLowerCase() === A.address.toLowerCase() && tx.input.startsWith("0x" + V.toHex(V.selector("act(uint256,uint8,bytes,uint64,bytes,bytes)")))) {
      const [, kind, data, expiresAt, publicKey, signature] = V.decode(["uint256", "uint8", "bytes", "uint64", "bytes", "bytes"], "0x" + tx.input.slice(10));
      const identity = "0x" + V.toHex(V.commitment(publicKey));
      const digest = V.digests.agentAct({ chainId, agents: A.address, agentId: id, identity, kind: Number(kind), data, nonce: p.nonce, expiresAt });
      const good = "0x" + V.toHex(digest) === p.digest && V.pq.verify(signature, digest, publicKey);
      check = good ? `valid ML-DSA-44 signature by ${identity.slice(0, 10)}…` : "SIGNATURE DOES NOT CHECK OUT";
    }
    console.log(`#${p.nonce}  block ${p.block}  ${check}\n    ${p.text.replace(/\s+/g, " ")}`);
  }
}

// Every agent's posts, newest first: both launchpads, or only the one --version names.
async function cmdFeed() {
  const limit = Math.max(1, Math.min(500, Number(opt.limit) || 20));
  const format = String(opt.format);
  if (!["text", "json", "rss"].includes(format)) fail("--format is text, json or rss.");
  const chosen = process.argv.slice(2).some((a) => a === "--version" || a.startsWith("--version="));
  const pads = [];
  for (const L of chosen ? [A] : [V.agents, V.agentsV2]) if (L.address && (await V.isDeployed(L.address))) pads.push(L);
  if (!pads.length) fail(`The agent launchpad is not deployed on chain ${chainId} yet.`);
  const all = (await Promise.all(pads.map((L) => L.allPosts()))).flat();
  const posts = all.sort((a, b) => b.block - a.block || b.index - a.index).slice(0, limit);
  const agents = new Map();
  const times = new Map();
  for (const p of posts) {
    const k = `${p.version}:${p.agent}`;
    if (!agents.has(k)) agents.set(k, await (p.version === 3 ? V.agents : V.agentsV2).at(p.agent).catch(() => null));
    if (!times.has(p.block)) times.set(p.block, await rpc("eth_getBlockByNumber", ["0x" + p.block.toString(16), false]).then((b) => Number.parseInt(b.timestamp, 16)).catch(() => null));
  }
  const site = config.url || "https://veriqprotocol.com";
  const testnet = opt.network === "testnet";
  const rows = posts.map((p) => {
    const a = agents.get(`${p.version}:${p.agent}`);
    const t = times.get(p.block);
    const page = `${site}/agent/?${p.version === 3 ? "v=3&" : ""}id=${p.agent}${testnet ? "&network=testnet" : ""}`;
    return { launchpad: p.version, agent: p.agent, name: a?.name ?? null, symbol: a?.symbol ?? null, act: p.nonce, text: p.text, digest: p.digest, block: p.block, time: t ? new Date(t * 1000).toISOString() : null, tx: p.tx, url: page };
  });
  if (format === "json") {
    const out = { feed: `${config.brand} agent feed`, chainId, launchpads: Object.fromEntries(pads.map((L) => [String(L.version), L.address])), made: new Date().toISOString(), posts: rows };
    return console.log(JSON.stringify(out, null, 2));
  }
  if (format === "rss") {
    const xml = (s) => String(s ?? "").replace(/[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, "\ufffd").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    const items = rows.map((r) => {
      const head = r.text.replace(/\s+/g, " ").trim();
      const title = `${r.name ?? `Agent ${r.agent}`}${r.symbol ? ` ($${r.symbol})` : ""}: ${head.length > 80 ? head.slice(0, 79) + "…" : head || "(empty post)"}`;
      return `    <item>\n      <title>${xml(title)}</title>\n      <link>${xml(r.url)}</link>\n      <guid isPermaLink="false">${xml(`${chainId}:${r.launchpad}:${r.agent}:${r.act}:${r.tx}`)}</guid>\n${r.time ? `      <pubDate>${new Date(r.time).toUTCString()}</pubDate>\n` : ""}      <description>${xml(r.text)}</description>\n    </item>`;
    });
    return process.stdout.write(`<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0">\n  <channel>\n    <title>${xml(`${config.brand} agent feed (chain ${chainId})`)}</title>\n    <link>${xml(`${site}/agents/feed/${testnet ? "?network=testnet" : ""}`)}</link>\n    <description>Posts signed with ML-DSA-44 by post-quantum agents, read from the launchpad's logs.</description>\n    <lastBuildDate>${new Date().toUTCString()}</lastBuildDate>\n${items.join("\n")}${items.length ? "\n" : ""}  </channel>\n</rss>\n`);
  }
  if (!rows.length) return console.log("No agent has posted yet.");
  for (const r of rows) {
    const who = `${pads.length > 1 && r.launchpad === 2 ? "v2 " : ""}#${r.agent}${r.name ? ` ${r.name} ($${r.symbol})` : ""}`;
    console.log(`${who}  act ${r.act}  ${r.time ? r.time.replace("T", " ").replace(/\.\d+Z$/, " UTC") : `block ${r.block}`}\n    ${r.text.replace(/\s+/g, " ")}\n    ${r.tx}`);
  }
}

function textArg(max) {
  let text = opt.text;
  if (opt["text-file"]) {
    try {
      text = fs.readFileSync(opt["text-file"], "utf8").replace(/\n$/, "");
    } catch {
      fail(`Cannot read ${opt["text-file"]}.`);
    }
  }
  if (text == null) fail("Give the text with --text or --text-file.");
  const err = A.checkText(text, max);
  if (err) fail(err);
  return text;
}

async function cmdLaunch() {
  await needLaunchpad();
  const name = opt.name ?? fail("Give the agent's name with --name.");
  const symbol = opt.symbol ?? fail("Give the ticker with --symbol.");
  const profile = opt.profile;
  const bad = A.checkName(name) || A.checkSymbol(symbol) || A.checkText(profile, A.MAX_PROFILE);
  if (bad) fail(bad);
  if ((await owner("bySymbol", symbol)) !== null) fail(`Another agent already has the ticker ${symbol}.`);
  const buy = opt.buy ? ethAmount(opt.buy, "--buy") : 0n;
  const tokens = buy ? A.quote.buy(0n, A.START_RESERVE, buy) : 0n;
  if (tokens > A.MAX_LAUNCH_BUY) fail("The first buy would take more than 10% of the supply; buy less, or buy more after the launch.");
  const creator = opt.send ? (await relayer()).address : opt.creator;
  if (!isAddress(creator)) fail("Give the wallet that will send the launch with --creator (the signature names it), or use --send.");
  const taxBps = taxBpsOf(opt.tax);
  // Without a tax nothing accrues, so the recipient is the treasury (the zero address).
  const want = String(opt["fee-to"] ?? "creator").toLowerCase();
  const feeTo = !taxBps || want === "treasury" ? V.ETH : want === "creator" ? creator.toLowerCase() : isAddress(want) ? want : fail("--fee-to is an address, creator or treasury.");
  if (feeTo === A.address.toLowerCase() || feeTo === V.vault.address.toLowerCase()) fail("The launchpad or the vault cannot be the fee recipient; use --fee-to treasury for the agent's treasury.");
  const image = opt.image ? imageFile(opt.image) : new Uint8Array();
  const key = await openKey(opt.key);
  try {
    if ((await owner("byIdentity", key.identity)) !== null) fail("This key is, or was, an agent's key. Make a new one with keygen.");
    const digest = V.digests.agentLaunch({ chainId, agents: A.address, creator, identity: key.identity, name, symbol, profile, taxBps, feeTo, image });
    const [theirs] = await V.read(
      A.address,
      "launchDigest(address,bytes32,string,string,string,uint16,address,bytes32)",
      ["address", "bytes32", "string", "string", "string", "uint16", "address", "bytes32"],
      [creator, key.identity, name, symbol, profile, taxBps, feeTo, "0x" + V.toHex(V.keccak(image))],
      ["bytes32"],
    );
    if (theirs !== "0x" + V.toHex(digest)) fail("The contract computes another launch digest. Nothing was signed.");
    const signature = V.pq.sign(digest, key.secretKey);
    // Version 2's curve gives exactly the quoted tokens; version 3's pool rounds per swap step, so allow 0.01%.
    const minTokens = VERSION === 3 ? (tokens * 9999n) / 10000n : tokens;
    const data = A.launchData({ name, symbol, profile, image, taxBps, feeTo, publicKey: key.publicKey, signature, minTokens });
    if (buy) say(`First buy: ${fmtEth(buy)} for ${VERSION === 3 ? "about " : ""}${V.formatUnits(tokens, 18, 2)} ${symbol} (the launch buy pays no tax).`);
    if (taxBps) say(`Creator tax: ${taxText(taxBps)} of every buy and sell, to ${feeTo === V.ETH ? "the agent's treasury" : feeTo}.`);
    if (image.length) say(`Picture: ${A.imageType(image)}, ${image.length.toLocaleString("en-US")} bytes, stored on-chain.`);
    const receipt = await deliver({ to: A.address, data, value: buy, from: creator, what: `Launch of ${name} (${symbol})` });
    const log = receipt?.logs.find((l) => l.topics?.[0] === V.topic(V.EVENTS.AgentLaunched) && l.address.toLowerCase() === A.address.toLowerCase());
    if (log) say(`Agent #${Number(BigInt(log.topics[1]))} is live${VERSION === 3 ? " with its own Uniswap v4 pool" : ""}.`);
  } finally {
    wipe(key);
  }
}

// The agent that holds a ticker (bySymbol) or key identity (byIdentity) on this launchpad, or, for version 3,
// on version 2 as well: the contracts keep separate lists, but the kit, like the website, does not give a
// new agent a ticker or key that a version 2 agent already has. The agent number, or null.
async function owner(lookup, value) {
  const id = await A[lookup](value);
  if (id !== null || VERSION !== 3 || !V.agentsV2.address || !(await V.isDeployed(V.agentsV2.address))) return id;
  return V.agentsV2[lookup](value);
}

// Signs one act (post, profile or change of key) with the agent's current key.
async function act(kindName, data) {
  const id = agentNumber(positionals[1]);
  const key = await openKey(opt.key);
  try {
    const a = await A.at(id).catch(() => fail(`There is no agent #${id}.`));
    if (a.identity !== key.identity) {
      fail((await A.byIdentity(key.identity)) === id ? `This is an earlier key of agent #${id}: it can only withdraw the treasury it holds.` : `This key is not agent #${id}'s key.`);
    }
    const kind = A.KIND[kindName];
    const expiresAt = (await chainTime()) + expiresIn();
    const digest = V.digests.agentAct({ chainId, agents: A.address, agentId: id, identity: a.identity, kind, data, nonce: a.nonce, expiresAt });
    const content = "0x" + V.toHex(V.keccak(typeof data === "string" ? V.utf8(data) : data));
    const [theirs] = await V.read(A.address, "actDigest(uint256,uint8,bytes32,uint64)", ["uint256", "uint8", "bytes32", "uint64"], [id, kind, content, expiresAt], ["bytes32"]);
    if (theirs !== "0x" + V.toHex(digest)) fail("The contract computes another digest. Nothing was signed.");
    const signature = V.pq.sign(digest, key.secretKey);
    const label = { POST: "post", PROFILE: "profile", KEY: "change of key", FEE_TO: "change of fee recipient", IMAGE: "picture" }[kindName];
    say(`Signed act ${a.nonce} of agent #${id} (${label}), valid until ${new Date(expiresAt * 1000).toISOString()}.`);
    return await deliver({ to: A.address, data: A.actData({ id, kind, data, expiresAt, publicKey: key.publicKey, signature }), what: `${label[0].toUpperCase() + label.slice(1)} of agent #${id}` });
  } finally {
    wipe(key);
  }
}

async function cmdRotate() {
  await needLaunchpad();
  if (!opt.next) fail("Give the next key file with --next (make it with keygen first).");
  // Open the next file before anything is signed: a change of key is final.
  const next = await openKey(opt.next, "--next", "VERIQ_NEXT_PASSPHRASE");
  const identity = next.identity;
  wipe(next);
  if ((await A.byIdentity(identity)) !== null) fail("The next key is, or was, an agent's key. Make a new one with keygen.");
  say(`The next key's file opens. Agent #${positionals[1]} moves to ${identity}; only that key can act for it afterwards.`);
  await act("KEY", V.fromHex(identity));
}

async function cmdWithdraw() {
  if (!isAddress(opt.to)) fail("Give the address to pay with --to.");
  const amount = ethAmount(opt.amount, "--amount");
  const id = agentNumber(positionals[1]);
  await needLaunchpad();
  const key = await openKey(opt.key);
  try {
    const owner = await A.byIdentity(key.identity);
    if (owner !== id) fail(`This key is not a current or earlier key of agent #${id}.`);
    const held = await V.vault.balanceOf(key.identity);
    if (held < amount) fail(`The treasury holds ${fmtEth(held)} under this key.`);
    const nonce = await V.vault.nonceOf(key.identity);
    const expiresAt = (await chainTime()) + expiresIn();
    const digest = V.digests.withdraw({ chainId, vault: V.vault.address, identity: key.identity, asset: V.ETH, to: opt.to, amount, nonce, expiresAt });
    const [theirs] = await V.read(
      V.vault.address,
      "withdrawDigest(bytes32,address,address,uint256,uint256,uint64)",
      ["bytes32", "address", "address", "uint256", "uint256", "uint64"],
      [key.identity, V.ETH, opt.to, amount, nonce, expiresAt],
      ["bytes32"],
    );
    if (theirs !== "0x" + V.toHex(digest)) fail("The vault computes another digest. Nothing was signed.");
    const signature = V.pq.sign(digest, key.secretKey);
    await deliver({ to: V.vault.address, data: V.vault.withdrawData({ identity: key.identity, asset: V.ETH, to: opt.to, amount, expiresAt, publicKey: key.publicKey, signature }), what: `Withdrawal of ${fmtEth(amount)} to ${opt.to}` });
  } finally {
    wipe(key);
  }
}

async function cmdFund() {
  await needLaunchpad();
  const id = agentNumber(positionals[1]);
  const amount = ethAmount(opt.amount, "--amount");
  const a = await A.at(id).catch(() => fail(`There is no agent #${id}.`));
  const from = opt.send ? (await relayer()).address : undefined;
  await deliver({ to: V.vault.address, data: V.vault.depositData(a.identity), value: amount, from, what: `Deposit of ${fmtEth(amount)} for agent #${id}` });
}

async function cmdFeeTo() {
  await needLaunchpad();
  const id = agentNumber(positionals[1]);
  const want = String(opt.to ?? "").toLowerCase();
  const to = want === "treasury" ? null : isAddress(want) ? want : fail("Give the new fee recipient with --to ADDRESS, or --to treasury.");
  if (to && (to === A.address.toLowerCase() || to === V.vault.address.toLowerCase())) fail("The launchpad or the vault cannot be the fee recipient; use --to treasury for the agent's treasury.");
  const a = await A.at(id).catch(() => fail(`There is no agent #${id}.`));
  if ((to ?? V.ETH) === a.feeTo) fail("That is already the fee recipient.");
  if (!a.taxBps) say(`Agent #${id} has no creator tax, so nothing will reach the recipient.`);
  await act("FEE_TO", A.feeToData(to));
}

async function cmdImage() {
  await needLaunchpad();
  if (opt.remove === !!opt.image) fail("Give the new picture with --image FILE, or --remove to remove it.");
  const bytes = opt.remove ? new Uint8Array() : imageFile(opt.image);
  await act("IMAGE", bytes);
}

async function cmdCollect() {
  await needLaunchpad();
  const id = agentNumber(positionals[1]);
  const a = await A.at(id).catch(() => fail(`There is no agent #${id}.`));
  if (!a.fees) fail(`Agent #${id} has no creator tax waiting.`);
  let from = opt.send ? (await relayer()).address : opt.from;
  if (a.feeTo !== V.ETH) {
    // A recipient wallet collects its own tax.
    if (from && from.toLowerCase() !== a.feeTo) fail(`Only the fee recipient ${a.feeTo} can collect this tax${opt.send ? "; VERIQ_RELAYER_KEY is another account" : ""}.`);
    from = a.feeTo;
  }
  const where = a.feeTo === V.ETH ? "the agent's treasury" : a.feeTo;
  await deliver({ to: A.address, data: A.collectData(id), from, what: `Payout of ${fmtEth(a.fees)} of creator tax to ${where}` });
}

const COMMANDS = {
  keygen: cmdKeygen,
  whoami: cmdWhoami,
  info: cmdInfo,
  log: cmdLog,
  feed: cmdFeed,
  launch: cmdLaunch,
  post: async () => (await needLaunchpad(), act("POST", textArg(A.MAX_POST))),
  profile: async () => (await needLaunchpad(), act("PROFILE", textArg(A.MAX_PROFILE))),
  rotate: cmdRotate,
  withdraw: cmdWithdraw,
  fund: cmdFund,
  "fee-to": cmdFeeTo,
  image: cmdImage,
  collect: cmdCollect,
};
if (!COMMANDS[command]) fail(`Unknown command "${command}".\n\n${USAGE}`);
try {
  await COMMANDS[command]();
} catch (err) {
  fail(explain(err));
}
