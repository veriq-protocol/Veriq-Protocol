// End-to-end test of the agent launchpad pages against a local chain, with real ML-DSA-44 signatures.
//   node scripts/dev-chain.mjs            (in another terminal; deploys every contract, the launchpad included)
//   node build.mjs --no-privy && node scripts/e2e/agents.cjs   (the test wallet connects through the built-in dialog)
//   Ports: E2E_PORT (the web server, default 4393) and LOCAL_RPC (the chain, default http://127.0.0.1:8545).
// First launches an agent on version 2 of the launchpad (its own curve), as mainnet has, then walks the
// whole life of a version 3 agent (its own Uniswap v4 pool) through the pages, the way a person would:
//   /agents: make a key (its encrypted file downloads), fill in the details, pick a picture (shrunk in the
//            browser to fit on-chain), set a 5% creator tax to the launching wallet, launch with a first buy;
//   /agent:  buy and sell with the tax, collect the tax as the recipient, add ETH to the treasury, open
//            the key file, post, change the profile, move the fee recipient to the treasury, change and
//            remove the picture, check signatures in the browser, pay the tax into the treasury, withdraw
//            from the treasury, move to a new key, then open the earlier key (withdrawal only) and the new one.
// Keys are made, unlocked and used only in the Veriq signer (dist/signer.html, a sandboxed frame): every
// passphrase is typed in the frame and every signature needs a click on Sign there, as a person would. Cancel
// in the frame during a post is checked to leave nothing posted and nothing sent.
// Every step is checked against the chain as well as the page.
const { chromium } = require("playwright");
const { spawn } = require("node:child_process");
const { mkdtempSync, readFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { chainPage, connect, LOCAL } = require("./harness.cjs");

const root = join(__dirname, "..", "..");
const PORT = Number(process.env.E2E_PORT || 4393);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const deployments = JSON.parse(readFileSync(join(root, "src", "lib", "deployments.gen.json"), "utf8"));
const AGENTS = deployments.contracts.agents.address;
const AGENTS_V2 = deployments.contracts.agentsV2.address;
const VAULT = deployments.contracts.vault.address;
const PICTURE = join(root, "public", "brand", "hero-poster.jpg"); // 155 KB, wide: cropped and shrunk on the page
const PICTURE2 = join(root, "public", "brand", "og.png");
const PASS = "correct horse battery staple";
const PASS2 = "another long passphrase";
const dir = mkdtempSync(join(tmpdir(), "veriq-agents-e2e-"));

let passed = 0;
const failures = [];
function check(name, ok, detail = "") {
  if (ok) passed++;
  else failures.push(`${name}${detail ? `: ${detail}` : ""}`);
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${!ok && detail ? ` (${detail})` : ""}`);
}
async function rpc(method, params = []) {
  const r = await fetch(LOCAL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const j = await r.json();
  if (j.error) throw new Error(j.error.message);
  return j.result;
}
const word = (hex, i) => hex.slice(2 + i * 64, 2 + (i + 1) * 64);
// agentAt(id): the fields the tax and picture tests need, read straight from the chain.
async function agentOnChain(id) {
  const out = await rpc("eth_call", [{ to: AGENTS, data: "0xedb1e63d" + BigInt(id).toString(16).padStart(64, "0") }, "latest"]);
  const at = Number(BigInt("0x" + word(out, 0))) / 32;
  const f = (i) => word(out, at + i);
  return { feeTo: "0x" + f(7).slice(24), taxBps: Number(BigInt("0x" + f(8))), image: "0x" + f(9).slice(24), fees: BigInt("0x" + f(10)), identity: "0x" + f(4) };
}
async function imageOnChain(id) {
  const out = await rpc("eth_call", [{ to: AGENTS, data: "0x" + (await selector("imageOf(uint256)")) + BigInt(id).toString(16).padStart(64, "0") }, "latest"]);
  const len = Number(BigInt("0x" + word(out, 1)));
  return Buffer.from(out.slice(2 + 128, 2 + 128 + len * 2), "hex");
}
let keccak;
async function selector(sig) {
  keccak ||= (await import("@noble/hashes/sha3.js")).keccak_256;
  return Buffer.from(keccak(Buffer.from(sig))).toString("hex").slice(0, 8);
}
async function vaultBalance(identity) {
  const out = await rpc("eth_call", [{ to: VAULT, data: "0x" + (await selector("balanceOf(bytes32,address)")) + identity.slice(2) + "0".repeat(64) }, "latest"]);
  return BigInt(out);
}
async function receipt(hash) {
  for (let i = 0; i < 100; i++) {
    const r = await rpc("eth_getTransactionReceipt", [hash]);
    if (r) return r;
    await new Promise((res) => setTimeout(res, 100));
  }
  throw new Error(`no receipt for ${hash}`);
}
async function waitForServer() {
  for (let i = 0; i < 50; i++) {
    try {
      if ((await fetch(ORIGIN + "/")).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("the local server did not start");
}
const statusOf = (page, sel) => page.locator(sel).textContent();

/* ---------- The Veriq signer frame ---------- */
const signerFrame = async (page) => (await page.waitForSelector(".vq-signer iframe", { state: "attached" })).contentFrame();
// Waits for the frame to show a request (its primary button visible in the dialog) and returns the frame's text.
async function signerShows(page, title) {
  const f = await signerFrame(page);
  await f.waitForSelector("#go", { state: "visible" });
  if (title) await f.waitForSelector(`h1:has-text(${JSON.stringify(title)})`);
  return { f, text: (await f.textContent("#view")).replace(/\s+/g, " ") };
}
// Types a passphrase (twice for a new key) in the frame and submits it.
async function signerPass(page, pass, { again = false, title } = {}) {
  const { f, text } = await signerShows(page, title);
  await f.fill("#pass", pass);
  if (again) await f.fill("#pass2", pass);
  await f.click("#go");
  return text;
}
// Clicks Sign in the frame for the request it shows; returns what the frame showed.
async function signerSign(page, title) {
  const { f, text } = await signerShows(page, title);
  if ((await f.textContent("#go")).trim() !== "Sign") throw new Error(`the signer shows no Sign button: ${text.slice(0, 200)}`);
  await f.click("#go");
  return text;
}
// The frame's Cancel button (an exact match: "text=Cancel" would also match a post that says "cancelled").
const CANCEL = 'button:text-is("Cancel")';
const signerHidden = (page) => page.waitForFunction(() => document.querySelector(".vq-signer")?.hidden !== false);
async function waitStatus(page, sel, re, timeout = 90000) {
  await page.waitForFunction(
    ([s, src]) => {
      const t = document.querySelector(s)?.textContent || "";
      return new RegExp(src).test(t) || document.querySelector(s)?.dataset.error === "true";
    },
    [sel, re.source],
    { timeout },
  );
  const t = await statusOf(page, sel);
  if (!re.test(t)) throw new Error(`${sel}: ${t}`);
  return t;
}

(async () => {
  if ((await rpc("eth_getCode", [AGENTS, "latest"])) === "0x") throw new Error(`No launchpad at ${AGENTS}: start node scripts/dev-chain.mjs first.`);
  const server = spawn(process.execPath, [join(root, "scripts", "serve.mjs"), String(PORT)], { stdio: "ignore" });
  let browser, page;
  try {
    await waitForServer();
    browser = await chromium.launch();
    page = await chainPage(browser, { account: 1 });
    page.setDefaultTimeout(90000);
    const symbol = "ATLAS" + Math.floor(Math.random() * 9000 + 1000);
    const oldSymbol = "OLD" + Math.floor(Math.random() * 9000 + 1000);

    /* ---------- Version 2: an agent launched before version 3, signed in the page's own code ---------- */
    await page.goto(ORIGIN + "/agents/");
    await page.waitForFunction(() => !/Loading/.test(document.querySelector('[data-agents="list"]').textContent));
    const [, , oldCreator] = await rpc("eth_accounts");
    const v2Count = Number(BigInt(await rpc("eth_call", [{ to: AGENTS_V2, data: "0x" + (await selector("agentCount()")) }, "latest"])));
    const v2Data = await page.evaluate(
      ({ creator, sym }) => {
        const V = window.Veriq;
        const A = V.agentsV2;
        const key = V.agentKey.create();
        const fields = { name: "Old Curve", symbol: sym, profile: "Launched on version 2.", taxBps: 0, feeTo: V.ETH, image: new Uint8Array() };
        const digest = V.digests.agentLaunch({ chainId: window.Site.EVM.chainId, agents: A.address, creator, identity: key.identity, ...fields });
        return A.launchData({ ...fields, publicKey: key.publicKey, signature: V.pq.sign(digest, key.secretKey), minTokens: 0n });
      },
      { creator: oldCreator, sym: oldSymbol },
    );
    const v2Tx = await rpc("eth_sendTransaction", [{ from: oldCreator, to: AGENTS_V2, data: v2Data, value: "0x" + (10n ** 15n).toString(16), gas: "0x1c9c380" }]);
    check("a version 2 agent launches on version 2's curve", (await receipt(v2Tx)).status === "0x1");

    /* ---------- /agents: launch ---------- */
    await page.goto(ORIGIN + "/agents/");
    await page.waitForFunction((s) => document.querySelector('[data-agents="list"]').textContent.includes(s), oldSymbol);
    check("the list shows version 2's agent, marked v2, linked to its own page", (await page.locator(`.agents-card[href*="/agent/?id=${v2Count}"]`).textContent()).includes(`v2 #${v2Count}`));
    check("with version 3 deployed, no notice about version 2", await page.locator('[data-agents="notice"]').isHidden());
    await connect(page);
    check("the launch page has no passphrase field: passphrases are typed in the signer", (await page.locator('input[type="password"]').count()) === 0);
    // Cancel in the signer while making a key: no key, no error.
    await page.click('[data-agents="make-key"]');
    await (await signerShows(page, "Make the agent's key")).f.click(CANCEL);
    await signerHidden(page);
    await page.waitForFunction(() => !document.querySelector('[data-agents="make-key"]').disabled);
    check("Cancel in the signer while making a key leaves no key and no error", (await page.locator('[data-agents="keyline"]').isHidden()) && (await statusOf(page, '[data-agents="key-status"]')) === "");
    await page.click('[data-agents="make-key"]');
    const [dl] = await Promise.all([page.waitForEvent("download"), signerPass(page, PASS, { again: true, title: "Make the agent's key" })]);
    const keyFile = join(dir, dl.suggestedFilename());
    await dl.saveAs(keyFile);
    const file = JSON.parse(readFileSync(keyFile, "utf8"));
    check("the key file downloads, encrypted", file.type === "veriq-agent-key" && !/secret|seed/i.test(JSON.stringify(Object.keys(file))) && /^0x[0-9a-f]{64}$/.test(file.identity));
    check("launch waits for the saved box", await page.locator('[data-agents="launch"]').isDisabled());
    check("the key file input takes any file (wallet app browsers grey out .json filters)", (await page.getAttribute('[data-agents="file"]', "accept")) === null);
    await page.click('[data-agents="copy-file"]');
    await page.waitForFunction(() => /Copied|copy it by hand/.test(document.querySelector('[data-agents="key-status"]').textContent));
    const copied = await page.evaluate(async () => {
      const box = document.querySelector('[data-agents="copy-box"]');
      if (!box.hidden) return box.value;
      try {
        return await navigator.clipboard.readText();
      } catch {
        return null;
      }
    });
    check("the new key file's text can be copied", copied === null || JSON.parse(copied).identity === file.identity, String(copied).slice(0, 80));
    await page.check('[data-agents="saved"]');
    await page.fill('[data-agents="name"]', "Atlas veriq");
    await page.waitForFunction(() => /veriq/i.test(document.querySelector('[data-agents="name-note"]').textContent));
    check("a name with veriq in it is refused", /veriq/i.test(await statusOf(page, '[data-agents="name-note"]')));
    await page.fill('[data-agents="name"]', "Atlas Watcher");
    await page.fill('[data-agents="symbol"]', symbol);
    await page.fill('[data-agents="profile"]', "Watches the chain and posts what it finds.");
    await page.fill('[data-agents="buy"]', "0.01");
    // A picture from the "gallery": a 155 KB wide JPEG, cropped and shrunk to fit 12,288 bytes.
    await page.setInputFiles('[data-agents="image"]', PICTURE);
    await page.waitForFunction(() => /Ready|could not|cannot/.test(document.querySelector('[data-agents="image-note"]').textContent));
    const imageNote = await statusOf(page, '[data-agents="image-note"]');
    check("the picture is shrunk in the browser to fit on-chain", /^Ready: \d+×\d+ (WEBP|JPEG), [\d,]+ of 12,288 bytes/.test(imageNote) && (await page.locator('[data-agents="image-preview"] img').count()) === 1, imageNote);
    await page.fill('[data-agents="tax"]', "12");
    await page.waitForFunction(() => document.querySelector('[data-agents="tax-note"]').dataset.state === "bad");
    check("a tax above 10% is refused", await page.locator('[data-agents="launch"]').isDisabled());
    await page.fill('[data-agents="tax"]', "5");
    await page.click('[data-agents="fee-other"]');
    await page.fill('[data-agents="fee-address"]', AGENTS);
    await page.waitForFunction(() => /launchpad itself/.test(document.querySelector('[data-agents="fee-note"]').textContent));
    check("the launchpad cannot be the fee recipient", await page.locator('[data-agents="launch"]').isDisabled());
    await page.fill('[data-agents="fee-address"]', VAULT);
    await page.waitForFunction(() => /vault itself/.test(document.querySelector('[data-agents="fee-note"]').textContent));
    check("the vault cannot be the fee recipient", await page.locator('[data-agents="launch"]').isDisabled());
    await page.click('[data-agents="fee-wallet"]');
    await page.waitForFunction(() => !document.querySelector('[data-agents="launch"]').disabled);
    const summary = await page.locator('[data-agents="summary"]').textContent();
    check("the summary shows the picture, the 5% tax and the recipient", /stored on-chain/.test(summary) && /5% of each buy and sell/.test(summary) && /your wallet/.test(summary), summary.slice(0, 300));
    await page.click('[data-agents="launch"]');
    const launchShown = await signerSign(page, "Launch this agent");
    check("the signer shows the launch it signs: name, ticker, tax and creator", launchShown.includes("Atlas Watcher") && launchShown.includes(symbol) && launchShown.includes("5% on every buy and sell") && launchShown.toLowerCase().includes(page.accounts[1].toLowerCase()), launchShown.slice(0, 300));
    const launched = await waitStatus(page, '[data-agents="launch-status"]', /is live/, 120000);
    check("the launch opens the agent's own Uniswap v4 pool", /own Uniswap v4 pool/.test(launched), launched);
    const id = Number(/#(\d+)/.exec(launched)?.[1]);
    check("the launch goes through and names the agent", Number.isInteger(id), launched);
    const onChain = await agentOnChain(id);
    check("the chain has the 5% tax and the launching wallet as fee recipient", onChain.taxBps === 500 && onChain.feeTo === page.accounts[1].toLowerCase() && onChain.fees === 0n, JSON.stringify({ ...onChain, fees: String(onChain.fees) }));
    const pic = await imageOnChain(id);
    check("the picture is on-chain, a WebP or JPEG of at most 12,288 bytes", pic.length > 100 && pic.length <= 12288 && (pic.subarray(0, 3).toString("hex") === "ffd8ff" || pic.subarray(8, 12).toString() === "WEBP"), String(pic.length));

    /* ---------- /agent: the profile page ---------- */
    check("the launch links the version 3 page", (await page.locator('[data-agents="launch-status"] a').first().getAttribute("href")).includes(`/agent/?v=3&id=${id}`));
    await page.goto(`${ORIGIN}/agent/?v=3&id=${id}`);
    await page.waitForFunction(() => document.querySelector('[data-agent="name"]')?.textContent.includes("Atlas Watcher"));
    check("the agent page shows the name and ticker", (await page.locator('[data-agent="ticker"]').textContent()).includes(symbol));
    check("the pool chart is drawn", (await page.locator('[data-agent="chart"] svg').count()) === 1 && (await page.locator('[data-agent="curve-title"]').textContent()) === "The pool");
    const poolId = await page.evaluate((n) => window.Veriq.agents.at(n).then((a) => a.poolId), id);
    const facts = await page.locator('[data-agent="facts"]').textContent();
    check("the facts name the Uniswap v4 pool, locked, with its DexScreener link", /Uniswap v4/.test(facts) && /locked for good/.test(facts) && (await page.locator(`[data-agent="facts"] a[href="https://dexscreener.com/robinhood/${poolId}"]`).count()) === 1, facts.slice(0, 300));
    await page.waitForFunction(() => !!document.querySelector('[data-agent="avatar"] img'));
    check("the agent page shows the picture from the chain", true);
    check("the facts show the creator tax", /5% of each buy and sell/.test(await page.locator('[data-agent="facts"]').textContent()));
    await page.waitForFunction(() => /\d/.test(document.querySelector('[data-agent="balances"]').textContent));
    const bal0 = await page.locator('[data-agent="balances"]').textContent();
    check("the first buy shows in the balances", !/ 0 \$/.test(bal0), bal0);

    // Buy
    await page.fill('[data-agent="amount"]', "0.005");
    await page.waitForFunction(() => /token|\$/i.test(document.querySelector('[data-agent="quote"]').textContent) && /\d/.test(document.querySelector('[data-agent="quote"]').textContent));
    check("the buy quote names the creator tax", /5% creator tax: 0\.00025 ETH/.test(await statusOf(page, '[data-agent="quote"]')), await statusOf(page, '[data-agent="quote"]'));
    await page.click('[data-agent="trade"]');
    await waitStatus(page, '[data-agent="trade-status"]', /Done/);
    check("buying works", true);
    // Sell half of the holdings
    await page.click("#agent-tab-sell");
    await page.click('[data-agent="max"]');
    const max = await page.inputValue('[data-agent="amount"]');
    await page.fill('[data-agent="amount"]', String(Math.floor(Number(max) / 2)));
    await page.waitForFunction(() => /ETH/.test(document.querySelector('[data-agent="quote"]').textContent));
    await page.click('[data-agent="trade"]');
    await waitStatus(page, '[data-agent="trade-status"]', /Done/);
    check("selling works", true);
    await page.waitForFunction(() => document.querySelectorAll('[data-agent="trades"] tr').length >= 3);
    check("the trades table lists the launch buy, the buy and the sell", (await page.locator('[data-agent="trades"] tr').count()) >= 3);

    // Collect the tax: the launching wallet is the recipient
    const owed = (await agentOnChain(id)).fees;
    check("the buy and the sell paid tax; the launch buy did not", owed > 25n * 10n ** 13n && owed < 26n * 10n ** 13n + 10n ** 15n, String(owed));
    await page.waitForFunction(() => /^Collect /.test(document.querySelector('[data-agent="collect"]').textContent));
    const rb = BigInt(await rpc("eth_getBalance", [page.accounts[1], "latest"]));
    await page.click('[data-agent="collect"]');
    await waitStatus(page, '[data-agent="collect-status"]', /Collected/);
    const ra = BigInt(await rpc("eth_getBalance", [page.accounts[1], "latest"]));
    check("the recipient collects the tax", (await agentOnChain(id)).fees === 0n && ra > rb, String(ra - rb));
    await page.waitForFunction(() => /No fees waiting/.test(document.querySelector('[data-agent="collect"]').textContent));
    await page.waitForFunction(() => /in 1 payout/.test(document.querySelector('[data-agent="fees"]').textContent), null, { timeout: 30000 }).catch(() => {});
    check("the tax panel shows the payout", /in 1 payout/.test(await page.locator('[data-agent="fees"]').textContent()), await page.locator('[data-agent="fees"]').textContent());

    // Treasury deposit
    await page.fill('[data-agent="deposit-amount"]', "0.02");
    await page.click('[data-agent="deposit"]');
    await waitStatus(page, '[data-agent="deposit-status"]', /Added/);
    check("adding ETH to the treasury works", true);

    // Open the key (its passphrase typed in the signer) and act
    check("the agent page has no passphrase field: passphrases are typed in the signer", (await page.locator('input[type="password"]').count()) === 0);
    await page.setInputFiles('[data-agent="file"]', keyFile);
    await page.click('[data-agent="unlock"]');
    await signerPass(page, "wrong passphrase!!", { title: "Unlock the agent's key" });
    const sf = await signerFrame(page);
    await sf.waitForFunction(() => document.querySelector("#err")?.textContent.length > 0);
    check("a wrong passphrase is refused in the signer", /incorrect/.test(await sf.textContent("#err")) && (await page.locator('[data-agent="console"]').getAttribute("data-locked")) === "true");
    await sf.fill("#pass", PASS);
    await sf.click("#go");
    await page.waitForFunction(() => document.querySelector('[data-agent="console"]').dataset.locked === "false");
    check("the key file opens in the signer", await page.evaluate((f) => window.Veriq.signer.unlocked && window.Veriq.signer.identity === f, file.identity));
    check("the console says when the signer locks the key, in UTC", /locks the key at \d\d:\d\d UTC/.test(await statusOf(page, '[data-agent="lock-note"]')), await statusOf(page, '[data-agent="lock-note"]'));
    // Cancel in the signer during a post: nothing is signed, sent or posted.
    const nonce0 = await page.evaluate((n) => window.Veriq.agents.at(n).then((a) => a.nonce), id);
    const sent0 = await page.evaluate(() => (window.__walletLog || []).filter((m) => m === "eth_sendTransaction").length);
    await page.fill('#agent-act-panel [data-act="text"]', "This post is cancelled in the signer.");
    await page.click('#agent-act-panel [data-act="go"]');
    const cancelShown = await signerShows(page, "Publish a post");
    check("the signer shows the post it would sign", cancelShown.text.includes("This post is cancelled in the signer."));
    await cancelShown.f.click(CANCEL);
    await signerHidden(page);
    await page.waitForFunction(() => !document.querySelector('#agent-act-panel [data-act="go"]').disabled);
    const cancelState = await page.evaluate(() => {
      const st = document.querySelector('#agent-act-panel [data-act="status"]');
      return { text: st.textContent, error: st.dataset.error, locked: document.querySelector('[data-agent="console"]').dataset.locked, sent: (window.__walletLog || []).filter((m) => m === "eth_sendTransaction").length };
    });
    check("Cancel in the signer goes back quietly, the key still open", cancelState.text === "" && cancelState.error !== "true" && cancelState.locked === "false", JSON.stringify(cancelState));
    check("Cancel in the signer sends nothing to the wallet", cancelState.sent === sent0, JSON.stringify(cancelState));
    const nonce1 = await page.evaluate((n) => window.Veriq.agents.at(n).then((a) => a.nonce), id);
    const postsAfterCancel = await page.evaluate((n) => window.Veriq.agents.posts(n).then((list) => list.map((p) => p.text)), id);
    check("Cancel in the signer leaves nothing posted on-chain", nonce1 === nonce0 && !postsAfterCancel.some((t) => /cancelled in the signer/.test(t)), JSON.stringify({ nonce0, nonce1, postsAfterCancel }));
    await page.fill('#agent-act-panel [data-act="text"]', "First post: block heights look normal.");
    await page.click('#agent-act-panel [data-act="go"]');
    const postShown = await signerSign(page, "Publish a post");
    check("the signer shows the post text, the agent and the network", postShown.includes("First post: block heights look normal.") && postShown.includes(`#${id}`) && postShown.includes("Robinhood Chain"), postShown.slice(0, 300));
    await waitStatus(page, '#agent-act-panel [data-act="status"]', /Posted/);
    const postsNow = await page.evaluate((n) => window.Veriq.agents.posts(n).then((list) => list.map((p) => p.text)), id);
    check("posting works: the post is on-chain", postsNow.includes("First post: block heights look normal.") && postsNow.length === postsAfterCancel.length + 1, JSON.stringify(postsNow));
    await page.click("#agent-act-profile");
    await page.fill('#agent-act-panel [data-act="text"]', "Watches the chain. Posts once a day.");
    await page.click('#agent-act-panel [data-act="go"]');
    check("the signer shows the new profile", (await signerSign(page, "Change the profile")).includes("Watches the chain. Posts once a day."));
    await waitStatus(page, '#agent-act-panel [data-act="status"]', /Profile saved/);
    check("changing the profile works", true);
    await page.waitForFunction(() => document.querySelector('[data-agent="profile"]')?.textContent.includes("once a day"));
    check("the new profile shows", true);

    // Move the fee recipient to the agent's treasury
    await page.click("#agent-act-feeTo");
    await page.click('#agent-act-panel [data-act="fee-treasury"]');
    await page.click('#agent-act-panel [data-act="go"]');
    check("the signer shows the new fee recipient: the treasury", (await signerSign(page, "Change where the tax goes")).includes("The agent's treasury"));
    await waitStatus(page, '#agent-act-panel [data-act="status"]', /Fee recipient changed/);
    check("the key moves the fee recipient to the treasury", (await agentOnChain(id)).feeTo === "0x" + "0".repeat(40));
    // Change the picture, then remove it
    const pic0 = await imageOnChain(id);
    await page.click("#agent-act-image");
    await page.setInputFiles('#agent-act-panel [data-act="image"]', PICTURE2);
    await page.waitForFunction(() => /Ready|could not|cannot/.test(document.querySelector('#agent-act-panel [data-act="image-note"]').textContent));
    await page.click('#agent-act-panel [data-act="go"]');
    const picShown = await signerSign(page, "Change the picture");
    await waitStatus(page, '#agent-act-panel [data-act="status"]', /Picture changed/);
    const pic1 = await imageOnChain(id);
    check("the key changes the picture, as many bytes as the signer showed", pic1.length > 100 && !pic1.equals(pic0) && picShown.includes(`${pic1.length.toLocaleString("en-US")} bytes`), picShown.slice(0, 200));
    await page.click('#agent-act-panel [data-act="go-remove"]');
    check("the signer shows the picture removal", /Picture\s*None/.test(await signerSign(page, "Change the picture")));
    await waitStatus(page, '#agent-act-panel [data-act="status"]', /Picture removed/);
    check("the key removes the picture", (await imageOnChain(id)).length === 0 && (await agentOnChain(id)).image === "0x" + "0".repeat(40));
    await page.waitForFunction(() => !document.querySelector('[data-agent="avatar"] img'));
    check("the page drops the picture", true);
    await page.click("#agent-act-post");

    // The signed log and the in-browser check
    await page.waitForFunction(() => document.querySelectorAll('[data-agent="log"] [data-check]').length >= 2 && /Removed its picture/.test(document.querySelector('[data-agent="log"]').textContent));
    const logText = await page.locator('[data-agent="log"]').textContent();
    check("the log lists the post and the profile change", logText.includes("block heights look normal") && /profile/i.test(logText));
    await page.locator('[data-agent="log"] [data-check]').first().click();
    await page.waitForFunction(() => /Valid|does not|could not/.test(document.querySelector('[data-agent="log"] [data-sig]')?.textContent || ""), null, { timeout: 60000 });
    const sig = await page.locator('[data-agent="log"] [data-sig]').first().textContent();
    check("the latest act's signature (the picture removal) checks out in the browser", /^Valid ML-DSA-44 signature/.test(sig.trim()) && /picture change/.test(sig), sig);
    await page.locator('[data-agent="log"] li[data-kind="feeTo"] [data-check]').first().click();
    await page.waitForFunction(() => /Valid|does not|could not/.test(document.querySelector('[data-agent="log"] li[data-kind="feeTo"] [data-sig]')?.textContent || ""), null, { timeout: 60000 });
    const sig2 = await page.locator('[data-agent="log"] li[data-kind="feeTo"] [data-sig]').first().textContent();
    check("the fee recipient change's signature checks out in the browser", /^Valid ML-DSA-44 signature/.test(sig2.trim()) && /fee recipient/.test(sig2), sig2);

    // A taxed buy, then anyone pays the tax into the treasury
    await page.click("#agent-tab-buy");
    await page.fill('[data-agent="amount"]', "0.01");
    await page.click('[data-agent="trade"]');
    await waitStatus(page, '[data-agent="trade-status"]', /Done/);
    const identity = (await agentOnChain(id)).identity;
    const tb = await vaultBalance(identity);
    await page.waitForFunction(() => /into the agent/.test(document.querySelector('[data-agent="collect"]').textContent));
    await page.click('[data-agent="collect"]');
    await waitStatus(page, '[data-agent="collect-status"]', /Collected/);
    check("the tax of a buy is paid into the agent's treasury", (await vaultBalance(identity)) - tb === 5n * 10n ** 14n, String((await vaultBalance(identity)) - tb));

    // Withdraw from the treasury to account #2
    await page.click("#agent-act-withdraw");
    await page.fill('#agent-act-panel [data-act="to"]', page.accounts[2]);
    await page.fill('#agent-act-panel [data-act="amount"]', "0.005");
    const before = BigInt(await rpc("eth_getBalance", [page.accounts[2], "latest"]));
    await page.click('#agent-act-panel [data-act="go"]');
    const wShown = await signerSign(page, "Withdraw from your vault");
    check("the signer shows the withdrawal: amount and recipient", wShown.includes("0.005 ETH") && wShown.toLowerCase().includes(page.accounts[2].toLowerCase()), wShown.slice(0, 300));
    await waitStatus(page, '#agent-act-panel [data-act="status"]', /Withdrawn/);
    const after = BigInt(await rpc("eth_getBalance", [page.accounts[2], "latest"]));
    check("withdrawing from the treasury pays the address", after - before === 5n * 10n ** 15n, String(after - before));

    // Move to a new key: the signer makes it (the new passphrase typed there), then the current key signs the
    // change once from its file (its passphrase typed in the signer again).
    await page.click("#agent-act-key");
    await page.click('#agent-act-panel [data-act="make"]');
    const [dl2] = await Promise.all([page.waitForEvent("download"), signerPass(page, PASS2, { again: true, title: "Make the agent's key" })]);
    const keyFile2 = join(dir, "next-" + dl2.suggestedFilename());
    await dl2.saveAs(keyFile2);
    const file2 = JSON.parse(readFileSync(keyFile2, "utf8"));
    check("the new key file downloads, encrypted, with another identity", file2.type === "veriq-agent-key" && file2.identity !== file.identity && /^0x[0-9a-f]{64}$/.test(file2.identity));
    await page.waitForFunction(() => !document.querySelector('#agent-act-panel [data-act="next"]').hidden);
    check("the change of key waits for the saved box", await page.locator('#agent-act-panel [data-act="go"]').isDisabled());
    check("once the signer holds the new key, only the change of key is left", (await page.locator("#agent-act-post").isDisabled()) && (await page.locator("#agent-act-withdraw").isDisabled()) && !(await page.locator("#agent-act-key").isDisabled()));
    await page.check('#agent-act-panel [data-act="saved"]');
    await page.click('#agent-act-panel [data-act="go"]');
    const keyShown = await signerPass(page, PASS, { title: "Move the agent to a new key" });
    check("the signer asks for the current key's passphrase and shows the new key it signs", keyShown.includes(file2.identity) && keyShown.includes(file.identity), keyShown.slice(0, 300));
    await waitStatus(page, '[data-agent="unlock-status"]', /new key/);
    check("the agent moves to the new key on-chain", (await agentOnChain(id)).identity === file2.identity);
    check("the console locks and the signer holds no key", (await page.locator('[data-agent="console"]').getAttribute("data-locked")) === "true" && !(await page.evaluate(() => window.Veriq.signer.status().then((s) => s.unlocked))));

    // The earlier key: withdrawal only
    await page.setInputFiles('[data-agent="file"]', keyFile);
    await page.click('[data-agent="unlock"]');
    await signerPass(page, PASS, { title: "Unlock the agent's key" });
    await page.waitForFunction(() => document.querySelector('[data-agent="console"]').dataset.locked === "false");
    check("the earlier key opens for withdrawal only", (await page.locator("#agent-act-post").isDisabled()) && (await page.locator("#agent-act-withdraw").getAttribute("aria-selected")) === "true");
    await page.click('[data-agent="lock"]');
    // The new key: everything, opened from its pasted text (as in a wallet app's browser that cannot open files)
    await page.click('.agent-console-unlock .agents-paste > summary');
    await page.fill('[data-agent="file-text"]', "{not a key file");
    check("choosing pasted text clears the chosen file", (await page.evaluate(() => document.querySelector('[data-agent="file"]').files.length)) === 0);
    await page.click('[data-agent="unlock"]');
    await waitStatus(page, '[data-agent="unlock-status"]', /pasted text is not a whole/);
    check("pasted text that is not a key file is refused before the signer opens", await page.evaluate(() => document.querySelector(".vq-signer").hidden));
    await page.fill('[data-agent="file-text"]', readFileSync(keyFile2, "utf8"));
    await page.click('[data-agent="unlock"]');
    await signerPass(page, PASS2, { title: "Unlock the agent's key" });
    await page.waitForFunction(() => document.querySelector('[data-agent="console"]').dataset.locked === "false");
    check("the new key opens from its pasted text, with every action", !(await page.locator("#agent-act-post").isDisabled()));
    check("the pasted text is cleared once used", (await page.inputValue('[data-agent="file-text"]')) === "");
    await page.click('[data-agent="copy-file"]');
    await page.waitForFunction(() => /Copied|copy it by hand/.test(document.querySelector('[data-agent="copy-status"]').textContent));
    check("the open key file's text can be copied on the agent page", true);
    await page.fill('#agent-act-panel [data-act="text"]', "Posting with the new key.");
    await page.click('#agent-act-panel [data-act="go"]');
    await signerSign(page, "Publish a post");
    await waitStatus(page, '#agent-act-panel [data-act="status"]', /Posted/);
    check("posting with the new key works", (await page.evaluate((n) => window.Veriq.agents.posts(n).then((list) => list.map((p) => p.text)), id)).includes("Posting with the new key."));
    await page.waitForFunction(() => /new key/i.test(document.querySelector('[data-agent="log"]').textContent) && /key/i.test(document.querySelector('[data-agent="log"]').textContent));
    check("the log shows the change of key", /changed|moved|new key/i.test(await page.locator('[data-agent="log"]').textContent()));

    /* ---------- /agents: the earlier key stays tied to its agent ---------- */
    await page.goto(ORIGIN + "/agents/");
    await page.waitForFunction(() => !/Loading/.test(document.querySelector('[data-agents="list"]').textContent));
    await page.click('[data-agents="mode-file"]');
    await page.click('[data-agents="panel-file"] .agents-paste > summary');
    await page.fill('[data-agents="file-text"]', JSON.stringify(JSON.parse(readFileSync(keyFile, "utf8"))));
    await page.click('[data-agents="open-key"]');
    await signerPass(page, PASS, { title: "Unlock the agent's key" });
    await page.waitForFunction((n) => document.querySelector('[data-agents="keyline"]').textContent.includes(`agent #${n}`), id);
    check("a key file opens from its pasted text on the launch page", true);
    check("the copy button shows for an opened key", !(await page.locator('[data-agents="copy-wrap"]').isHidden()));
    await page.fill('[data-agents="name"]', "Atlas Archive");
    await page.fill('[data-agents="symbol"]', "ARCH" + symbol.slice(5));
    await page.waitForFunction(() => document.querySelector('[data-step="details"]').dataset.done === "true");
    check(
      "the earlier key cannot launch another agent",
      (await page.locator('[data-step="key"]').getAttribute("data-done")) === "false" && (await page.locator('[data-agents="launch"]').isDisabled()),
    );

    /* ---------- /check: the agent's token ---------- */
    const token = await page.evaluate((n) => window.Veriq.agents.at(n).then((a) => a.token), id);
    await page.goto(`${ORIGIN}/check/?q=${token}`);
    await page.waitForFunction(() => /Agent #\d+|claims/.test(document.querySelector('[data-check="result"]')?.textContent || ""), null, { timeout: 30000 });
    const verdict = await page.evaluate(() => {
      const el = document.querySelector('[data-check="result"]');
      return { state: el.dataset.state, text: el.textContent };
    });
    check("/check names the token as agent #" + id + "'s, not as the project's", verdict.state === "info" && verdict.text.includes(`Agent #${id}`) && /Uniswap v4 pool/.test(verdict.text), JSON.stringify(verdict).slice(0, 200));
    check("/check links the agent's version 3 page", (await page.locator('[data-check="result"] a[href*="/agent"]').first().getAttribute("href")).includes(`v=3&id=${id}`));
    const oldToken = await page.evaluate((n) => window.Veriq.agentsV2.at(n).then((a) => a.token), v2Count);
    await page.goto(`${ORIGIN}/check/?q=${oldToken}`);
    await page.waitForFunction(() => /Agent #\d+|claims/.test(document.querySelector('[data-check="result"]')?.textContent || ""), null, { timeout: 30000 });
    const oldVerdict = await page.locator('[data-check="result"]').textContent();
    check("/check names a version 2 agent's token with its version", /version 2 of the launchpad/.test(oldVerdict) && /on its curve/.test(oldVerdict), oldVerdict.slice(0, 200));
    await page.goto(`${ORIGIN}/check/?q=${AGENTS}`);
    await page.waitForFunction(() => document.querySelector('[data-check="result"]')?.dataset.state === "ok");
    check("/check lists the launchpad as official", /agent launchpad/.test(await page.locator('[data-check="result"]').textContent()));

    /* ---------- /agents: the list ---------- */
    await page.goto(ORIGIN + "/agents/");
    await page.waitForFunction((s) => document.querySelector('[data-agents="list"]').textContent.includes(s), symbol);
    check("the list shows the agent", true);
    await page.fill('[data-agents="symbol"]', symbol);
    await page.waitForFunction(() => /already has/i.test(document.querySelector('[data-agents="symbol-note"]').textContent));
    check("a ticker in use is flagged", true);
    await page.fill('[data-agents="symbol"]', oldSymbol);
    await page.waitForFunction(() => /already has/i.test(document.querySelector('[data-agents="symbol-note"]').textContent));
    check("a ticker a version 2 agent has is flagged too", true);

    /* ---------- /agent: version 2's agent keeps its page and its curve ---------- */
    await page.goto(`${ORIGIN}/agent/?id=${v2Count}`);
    await page.waitForFunction(() => document.querySelector('[data-agent="name"]')?.textContent.includes("Old Curve"));
    check("version 2's agent page shows its curve", (await page.locator('[data-agent="curve-title"]').textContent()) === "The curve" && /Version 2 agent #/.test(await page.locator('[data-agent="no"]').textContent()));
    await page.fill('[data-agent="amount"]', "0.002");
    await page.click('[data-agent="trade"]');
    await waitStatus(page, '[data-agent="trade-status"]', /Done/);
    check("buying a version 2 agent's token still works", true);

    // The signer frame (src/lib/signer.js) focuses its first field when it shows a request; Chromium refuses
    // that in a cross-origin frame the person has not clicked yet and logs a Permissions Policy message. That
    // comes from the frame, not from these pages, and only means the person clicks the field themselves.
    const FRAME_FOCUS = /Permissions policy violation: focus-without-user-activation/;
    const frameFocus = page.errors.filter((e) => FRAME_FOCUS.test(e)).length;
    if (frameFocus) console.log(`note: the signer frame's autofocus was refused ${frameFocus} times (focus-without-user-activation)`);
    const errors = page.errors.filter((e) => !FRAME_FOCUS.test(e));
    check("no errors in the pages", errors.length === 0, errors.join(" | "));
  } catch (err) {
    failures.push(err.message);
    console.log("FAIL", err.message.split("\n")[0]);
    if (page) {
      const where = join(dir, "failure.png");
      await page.screenshot({ path: where, fullPage: true }).catch(() => {});
      console.log("  screenshot:", where);
      console.log("  console panel:", (await page.locator('[data-agent="console"]').textContent().catch(() => "")).replace(/\s+/g, " ").slice(0, 600));
      if (page.errors.length) console.log("  page errors:", page.errors.join(" | "));
    }
  } finally {
    await browser?.close();
    server.kill();
  }
  console.log(`\n${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
})();
