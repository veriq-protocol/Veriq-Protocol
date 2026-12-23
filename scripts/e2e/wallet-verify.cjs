// End-to-end test of the Wallet and Verify pages against a local chain, with real ML-DSA-44 signatures made in the
// signer frame (dist/signer.html). The passphrase is typed in the frame, never in the page.
//   node scripts/dev-chain.mjs            (in another terminal; deploys every contract)
//   node build.mjs --no-privy && node scripts/e2e/wallet-verify.cjs   (the test wallet connects through the built-in dialog)
// Setup, outside the pages: an ML-DSA-44 key encrypted in the identity backup format, registered for a test account
// with register(publicKey, signature), and saved in the site's IndexedDB as the Identity page would; a token with the
// ticker VERIQ at the project token's address. Then, the way a person would:
//   /wallet: unlock in the frame (a wrong passphrase refused, then the right one), send an attested ETH transfer,
//            cancel a transfer in the frame (nothing sent), send an attested token transfer (approve, then send),
//            re-check a signature from the activity list, let the frame lock the key after 15 minutes without use
//            (a test clock), unlock again, lock;
//   /verify: unlock in the frame (wrong, then right), request a challenge, cancel the signature in the frame, sign
//            it, publish it, check the proof on-chain and through the page's own Verify Proof lookup, and the
//            15-minute lock.
// Every step is checked against the chain as well as the page. The chain is put back as it was at the end.
// Ports: E2E_PORT (web server, default 4621) and LOCAL_RPC (the local chain, see harness.cjs).
const { chromium } = require("playwright");
const { spawn } = require("node:child_process");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { chainPage, connect, LOCAL } = require("./harness.cjs");

const root = join(__dirname, "..", "..");
const PORT = Number(process.env.E2E_PORT || 4621);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const deployments = JSON.parse(readFileSync(join(root, "src", "lib", "deployments.gen.json"), "utf8"));
const config = JSON.parse(readFileSync(join(root, "site.config.json"), "utf8"));
const REGISTRY = deployments.contracts.registry.address.toLowerCase();
const CA = String(config.ca).toLowerCase(); // the project token: the signer frame names it $VERIQ
const TOKEN_ARTIFACT = JSON.parse(readFileSync(join(root, "contracts", "out", "AgentToken.json"), "utf8"));
const PASS = "correct horse battery staple";
const WRONG = "not the passphrase at all";
const ETH = 10n ** 18n;
const SUPPLY = 1_000_000n * ETH;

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
  if (j.error) throw new Error(`${method}: ${j.error.message}`);
  return j.result;
}
let keccak;
const hash = async (hex) => {
  keccak ||= (await import("@noble/hashes/sha3.js")).keccak_256;
  return Buffer.from(keccak(Buffer.from(hex, "hex"))).toString("hex");
};
const selector = async (sig) => (await hash(Buffer.from(sig).toString("hex"))).slice(0, 8);
const word = (v) => BigInt(v).toString(16).padStart(64, "0");
const addr = (a) => a.toLowerCase().replace(/^0x/, "").padStart(64, "0");
const words = (hex) => hex.replace(/^0x/, "").match(/.{64}/g) || [];
async function call(to, sig, args = "") {
  return rpc("eth_call", [{ to, data: "0x" + (await selector(sig)) + args }, "latest"]);
}
const balance = async (a) => BigInt(await rpc("eth_getBalance", [a, "latest"]));
const tokenBalance = async (a) => BigInt(await call(CA, "balanceOf(address)", addr(a)));
async function identityOf(wallet) {
  const [identity, registeredAt, nonce, proofCount] = words(await call(REGISTRY, "identityOf(address)", addr(wallet)));
  return { identity: "0x" + identity, registered: !/^0+$/.test(identity), registeredAt: Number(BigInt("0x" + registeredAt)), nonce: BigInt("0x" + nonce), proofCount: Number(BigInt("0x" + proofCount)) };
}
const transferCount = async (wallet) => Number(BigInt(await call(REGISTRY, "transferCount(address)", addr(wallet))));
async function receipt(txHash) {
  for (let i = 0; i < 100; i++) {
    const r = await rpc("eth_getTransactionReceipt", [txHash]);
    if (r) return r;
    await new Promise((res) => setTimeout(res, 100));
  }
  throw new Error(`no receipt for ${txHash}`);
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
// The token: AgentToken("Veriq", "VERIQ", 1,000,000), its code and storage copied to the project token's address.
async function deployToken(owner) {
  const str = (s) => {
    const hex = Buffer.from(s).toString("hex");
    return word(s.length) + hex.padEnd(64 * Math.max(1, Math.ceil(hex.length / 64)), "0");
  };
  const args = word(0x60) + word(0xa0) + word(SUPPLY) + str("Veriq") + str("VERIQ");
  const tx = await rpc("eth_sendTransaction", [{ from: owner, data: TOKEN_ARTIFACT.bytecode.replace(/^(0x)?/, "0x") + args, gas: "0x1c9c380" }]);
  const r = await receipt(tx);
  if (r.status !== "0x1") throw new Error("deploying the test token failed");
  const at = r.contractAddress;
  await rpc("anvil_setCode", [CA, await rpc("eth_getCode", [at, "latest"])]);
  const balanceSlot = "0x" + (await hash(addr(owner) + word(2))); // balanceOf is the third slot
  for (const slot of ["0x0", "0x1", balanceSlot]) {
    const value = await rpc("eth_getStorageAt", [at, slot, "latest"]);
    await rpc("anvil_setStorageAt", [CA, "0x" + word(BigInt(slot)), value]);
  }
}
const textOf = (page, sel) => page.locator(sel).first().textContent();
// Keeps the chain's clock on real time: reverting to a snapshot also sets the clock back to the snapshot's time,
// and the pages date their signatures by this computer's clock.
async function syncClock() {
  const latest = Number.parseInt((await rpc("eth_getBlockByNumber", ["latest", false])).timestamp, 16);
  const now = Math.floor(Date.now() / 1000);
  if (latest >= now) return;
  await rpc("evm_setNextBlockTimestamp", [now]);
  await rpc("evm_mine");
}

(async () => {
  if ((await rpc("eth_getCode", [REGISTRY, "latest"])) === "0x") throw new Error(`No registry at ${REGISTRY}: start node scripts/dev-chain.mjs first.`);
  await syncClock();
  const snapshot = await rpc("evm_snapshot");
  const server = spawn(process.execPath, [join(root, "scripts", "serve.mjs"), String(PORT)], { stdio: "ignore" });
  let browser, page;
  try {
    await waitForServer();
    browser = await chromium.launch();
    // A test account with no identity yet, and another one to receive.
    const list = await rpc("eth_accounts");
    let index = -1;
    for (let i = 2; i < list.length; i++) if (!(await identityOf(list[i])).registered) (index = i), (i = list.length);
    if (index < 0) throw new Error("every test account already has an identity: restart the local chain");
    const recipient = list[(index + 1) % list.length].toLowerCase();
    page = await chainPage(browser, { account: index });
    page.setDefaultTimeout(90000);
    // A clock the test can move forward, in the pages and in the signer frame, for the 15-minute lock.
    await page.clock.install();
    // Moves the browser's clock and the chain's together, so the signatures' time windows stay valid.
    const later = async (seconds) => {
      await page.clock.fastForward(seconds * 1000);
      await rpc("evm_increaseTime", [seconds]);
      await rpc("evm_mine");
    };
    const account = page.account.toLowerCase();
    // Blockscout is not reachable in the test: the Wallet page reads tokens from the RPC instead.
    await page.context().route(/blockscout\.com/, (r) => r.abort());
    const notFromSigner = []; // console errors filtered below, when they do not come from the signer frame
    page.on("console", (m) => /focus-without-user-activation/.test(m.text()) && !m.location().url.startsWith(ORIGIN + "/signer.html") && notFromSigner.push(m.text()));
    const outside = [];
    page.on("request", (r) => {
      if (r.frame() !== page.mainFrame() && !r.url().startsWith(ORIGIN + "/signer.html")) outside.push(r.url());
    });
    await deployToken(account);
    check("the test token sits at the project token's address", (await tokenBalance(account)) === SUPPLY);

    /* ---------- Setup: an identity registered on-chain and saved in this browser ---------- */
    await page.goto(ORIGIN + "/lab/");
    await page.waitForFunction(() => window.Veriq?.identityBackup && window.Site);
    const made = await page.evaluate(
      async ({ account, pass, registry }) => {
        const V = window.Veriq;
        const seed = V.randomSeed();
        const keys = V.pq.keygen(seed);
        const publicKey = V.toHex(keys.publicKey);
        const address = V.identityAddress(keys.publicKey);
        const backup = await V.identityBackup.encrypt({ address, publicKey, wallet: account, createdAt: new Date().toISOString() }, seed, pass);
        const identity = "0x" + V.toHex(V.commitment(keys.publicKey));
        const { nonce } = await V.registry.identityOf(account);
        const digest = V.digests.binding({ chainId: window.Site.EVM.chainId, registry, wallet: account, identity, nonce });
        const data = V.registry.registerData(keys.publicKey, V.pq.sign(digest, keys.secretKey));
        keys.secretKey.fill(0);
        seed.fill(0);
        await new Promise((resolve, reject) => {
          const req = indexedDB.open("veriq-identity-v1");
          req.onupgradeneeded = () => req.result.objectStoreNames.contains("encrypted-identities") || req.result.createObjectStore("encrypted-identities");
          req.onerror = () => reject(req.error);
          req.onsuccess = () => {
            const tx = req.result.transaction("encrypted-identities", "readwrite");
            tx.objectStore("encrypted-identities").put(JSON.stringify(backup), account);
            tx.oncomplete = () => (req.result.close(), resolve());
            tx.onerror = () => reject(tx.error);
          };
        });
        return { data, identity, address, publicKey };
      },
      { account, pass: PASS, registry: REGISTRY },
    );
    const reg = await receipt(await rpc("eth_sendTransaction", [{ from: account, to: REGISTRY, data: made.data, gas: "0x1c9c380" }]));
    const registered = await identityOf(account);
    // A chain used by other tests may hold earlier proofs for this account: count only the ones made from here on.
    const startBlock = reg.blockNumber;
    check("the identity is registered for the test wallet", reg.status === "0x1" && registered.identity === made.identity, `status ${reg.status}`);

    /* ---------- /wallet: unlock in the signer ---------- */
    await page.goto(ORIGIN + "/wallet/");
    await connect(page);
    await page.waitForFunction(() => document.querySelector(".pq-session")?.dataset.state === "locked");
    check("the Wallet page has no passphrase field", (await page.locator("main input[type=password]").count()) === 0);
    check("the locked state says the passphrase is typed in the signer", /typed in the Veriq signer, a separate frame this page cannot read/.test(await textOf(page, ".pq-session")));
    const frameOf = async () => (await page.waitForSelector(".vq-signer iframe", { state: "attached" })).contentFrame();
    const signerShown = () => page.evaluate(() => !!document.querySelector(".vq-signer") && !document.querySelector(".vq-signer").hidden);
    await page.click('.pq-session [data-action="unlock"]');
    let f = await frameOf();
    await f.waitForSelector("text=Unlock your identity");
    check("Unlock opens the signer over the page", await signerShown());
    check("the signer names the wallet of the backup", (await f.textContent("#view")).includes(account));
    check("the page waits for the signer", /Waiting for the signer/.test(await textOf(page, '.pq-session [data-action="unlock"]')));
    await f.fill("#pass", WRONG);
    await f.click("#go");
    await f.waitForFunction(() => document.querySelector("#err")?.textContent.length > 0, null, { timeout: 30000 });
    check("a wrong passphrase is refused in the frame", /incorrect/.test(await f.textContent("#err")));
    check("the page stays locked after a wrong passphrase", (await page.locator(".pq-session").getAttribute("data-state")) === "locked");
    await f.fill("#pass", PASS);
    await f.click("#go");
    await page.waitForFunction(() => document.querySelector(".pq-session")?.dataset.state === "unlocked");
    check("the right passphrase unlocks the registered identity", (await page.evaluate(() => window.Veriq.signer.address)) === made.address && !(await signerShown()));
    check("the page shows the identity unlocked in the signer", /Identity unlocked/.test(await textOf(page, ".pq-session")) && /in the Veriq signer/.test(await textOf(page, ".pq-session")));

    /* ---------- /wallet: an attested ETH transfer ---------- */
    await page.waitForFunction(() => /ETH ·/.test(document.querySelector('select[name="asset"]')?.textContent || ""));
    const ethBefore = await balance(recipient);
    await page.fill('.pq-send-form [name="amount"]', "0.25");
    await page.fill('.pq-send-form [name="to"]', recipient);
    check("the send hint says to sign in the signer, then once in the wallet", /Sign in the Veriq signer, then confirm once in your wallet/.test(await textOf(page, '[data-view="send-hint"]')));
    await page.click('.pq-send-form button[type="submit"]');
    f = await frameOf();
    await f.waitForSelector("text=Send from your wallet");
    let shown = await f.textContent("#view");
    check("the signer shows the ETH amount, recipient, registry and network", shown.includes("0.25 ETH") && shown.includes(recipient) && shown.includes("Identity registry") && shown.includes("Robinhood Chain"));
    check("the page tells the person to confirm in the signer", /Confirm the transfer of 0\.25 ETH .* in the Veriq signer/.test(await textOf(page, '[data-view="flow"]')));
    await f.click("#go");
    await page.waitForFunction(() => /moved the funds|Not sent/.test(document.querySelector('[data-view="flow"]')?.textContent || ""));
    const ethFlow = await textOf(page, '[data-view="flow"]');
    check("the ETH transfer is confirmed on the page", /moved the funds/.test(ethFlow), ethFlow.replace(/\s+/g, " ").slice(0, 400));
    check("the page verified the signer's signature", /2,420 B from the Veriq signer, verified on this page/.test(ethFlow));
    check("the recipient got exactly 0.25 ETH", (await balance(recipient)) - ethBefore === ETH / 4n, String((await balance(recipient)) - ethBefore));
    check("the registry counts one attested transfer", (await transferCount(account)) === 1);
    const ethLogs = await rpc("eth_getLogs", [{ address: REGISTRY, fromBlock: "0x0", toBlock: "latest", topics: ["0x" + (await hash(Buffer.from("TransferAttested(address,address,address,uint256,uint256,bytes32,bytes)").toString("hex"))), "0x" + addr(account)] }]);
    check("a TransferAttested event names the recipient and amount", ethLogs.length === 1 && ethLogs[0].topics[2] === "0x" + addr(recipient) && BigInt("0x" + words(ethLogs[0].data)[0]) === ETH / 4n);

    /* ---------- /wallet: a transfer cancelled in the signer ---------- */
    await page.click('[data-action="clear-flow"]');
    const nonceBefore = (await identityOf(account)).nonce;
    const ethBefore2 = await balance(recipient);
    const sentBefore = (await page.evaluate(() => window.__walletLog || [])).filter((m) => m === "eth_sendTransaction").length;
    await page.fill('.pq-send-form [name="amount"]', "0.1");
    await page.fill('.pq-send-form [name="to"]', recipient);
    await page.click('.pq-send-form button[type="submit"]');
    f = await frameOf();
    await f.waitForSelector("text=Send from your wallet");
    check("the signer shows the second transfer", (await f.textContent("#view")).includes("0.1 ETH"));
    await f.click("text=Cancel");
    await page.waitForFunction(() => /Cancelled in the Veriq signer/.test(document.querySelector('[data-view="send-hint"]')?.textContent || ""));
    check("Cancel in the signer comes back quietly", (await page.locator('[data-view="send-hint"] [role="alert"]').count()) === 0 && (await page.locator('[data-view="flow"]').isHidden()) && !(await signerShown()));
    check("the key stays unlocked after a cancel", (await page.locator(".pq-session").getAttribute("data-state")) === "unlocked");
    const sentAfter = (await page.evaluate(() => window.__walletLog || [])).filter((m) => m === "eth_sendTransaction").length;
    check("nothing reached the wallet after the cancel", sentAfter === sentBefore);
    check("nothing was sent on-chain after the cancel", (await balance(recipient)) === ethBefore2 && (await identityOf(account)).nonce === nonceBefore && (await transferCount(account)) === 1);

    /* ---------- /wallet: an attested token transfer ---------- */
    await page.waitForSelector(`select[name="asset"] option[value="${CA}"]`, { state: "attached" });
    await page.selectOption('select[name="asset"]', CA);
    const tokBefore = { from: await tokenBalance(account), to: await tokenBalance(recipient) };
    await page.fill('.pq-send-form [name="amount"]', "12.5");
    await page.fill('.pq-send-form [name="to"]', recipient);
    check("the send hint names the approval for a token", /confirm twice in your wallet: approve, then send/.test(await textOf(page, '[data-view="send-hint"]')));
    await page.click('.pq-send-form button[type="submit"]');
    f = await frameOf();
    await f.waitForSelector("text=Send from your wallet");
    shown = await f.textContent("#view");
    check("the signer shows the token amount as $VERIQ", shown.includes("12.5 $VERIQ") && shown.includes(recipient), shown.replace(/\s+/g, " ").slice(0, 300));
    await f.click("#go");
    await page.waitForFunction(() => /moved the funds|Not sent/.test(document.querySelector('[data-view="flow"]')?.textContent || ""));
    const tokFlow = await textOf(page, '[data-view="flow"]');
    check("the token transfer is confirmed on the page, after an approval", /moved the funds/.test(tokFlow) && /Approved 12\.5 VERIQ/.test(tokFlow), tokFlow.replace(/\s+/g, " ").slice(0, 400));
    const tokAfter = { from: await tokenBalance(account), to: await tokenBalance(recipient) };
    check("12.5 VERIQ moved on-chain from the wallet to the recipient", tokAfter.to - tokBefore.to === 125n * ETH / 10n && tokBefore.from - tokAfter.from === 125n * ETH / 10n);
    check("the registry used up the approval", BigInt(await call(CA, "allowance(address,address)", addr(account) + addr(REGISTRY))) === 0n);
    check("the registry counts two attested transfers", (await transferCount(account)) === 2);

    /* ---------- /wallet: activity, re-check, lock ---------- */
    await page.waitForFunction(() => document.querySelectorAll(".pq-activity-list li").length >= 2);
    const activity = await textOf(page, ".pq-activity-list");
    check("the activity lists both transfers", /12\.5 VERIQ/.test(activity) && /0\.25 ETH/.test(activity));
    await page.click('.pq-activity-list li:first-child [data-action="recheck"]');
    await page.waitForFunction(() => /Valid:|Does not verify|Could not/.test(document.querySelector(".pq-activity-list li:first-child .pq-check")?.textContent || ""));
    check("re-check verifies the transfer's signature in the browser", /^Valid:/.test(await textOf(page, ".pq-activity-list li:first-child .pq-check")));
    // 16 minutes without use: the frame locks the key by itself and the page shows it locked.
    await later(16 * 60);
    await page.waitForFunction(() => document.querySelector(".pq-session")?.dataset.state === "locked");
    check("after 15 minutes without use the frame locks the key and the page says so", /locked after 15 minutes without use/.test(await textOf(page, ".pq-session")) && !(await page.evaluate(() => window.Veriq.signer.unlocked)));
    await page.click('.pq-session [data-action="unlock"]');
    f = await frameOf();
    await f.waitForSelector("text=Unlock your identity");
    await f.fill("#pass", PASS);
    await f.click("#go");
    await page.waitForFunction(() => document.querySelector(".pq-session")?.dataset.state === "unlocked");
    check("the key unlocks again after the idle lock", (await page.evaluate(() => window.Veriq.signer.address)) === made.address);
    await page.click('.pq-session [data-action="lock"]');
    await page.waitForFunction(() => document.querySelector(".pq-session")?.dataset.state === "locked");
    check("Lock wipes the key in the signer", !(await page.evaluate(() => window.Veriq.signer.status().then((s) => s.unlocked))));
    check("the send form waits for an unlock again", /Unlock your identity above to sign/.test(await textOf(page, '[data-view="send-hint"]')) && (await page.locator('.pq-send-form button[type="submit"]').isDisabled()));

    /* ---------- /verify: unlock in the signer ---------- */
    await page.goto(ORIGIN + "/verify/");
    await page.waitForFunction(() => window.Site?.wallet, null, { timeout: 10000 });
    if (!(await page.waitForFunction(() => window.Site.wallet.address, null, { timeout: 5000 }).catch(() => null))) await connect(page);
    await page.waitForSelector('.verify-grid [data-action="unlock"]');
    check("the Verify page has no passphrase field", (await page.locator("main input[type=password]").count()) === 0);
    check("the Verify page says the passphrase is typed in the signer", /typed in the Veriq signer, a separate frame this page cannot read/.test(await textOf(page, ".verify-session")));
    await page.click('.verify-grid [data-action="unlock"]');
    f = await frameOf();
    await f.waitForSelector("text=Unlock your identity");
    await f.fill("#pass", WRONG);
    await f.click("#go");
    await f.waitForFunction(() => document.querySelector("#err")?.textContent.length > 0, null, { timeout: 30000 });
    check("a wrong passphrase is refused in the frame (Verify)", /incorrect/.test(await f.textContent("#err")));
    await f.fill("#pass", PASS);
    await f.click("#go");
    await page.waitForFunction(() => /Unlocked/.test(document.querySelector(".verify-frame .verify-panel-head .verify-state")?.textContent || ""));
    await page.waitForFunction(() => /Registered to this wallet/.test(document.querySelector(".verify-session")?.textContent || ""));
    check("the Verify page shows the key unlocked in the signer", /Unlocked in the Veriq signer/.test(await textOf(page, ".verify-trace-list")) && (await page.evaluate(() => window.Veriq.signer.address)) === made.address);

    /* ---------- /verify: challenge, a cancelled signature, then sign and publish ---------- */
    await page.click('[data-action="challenge"]');
    await page.waitForSelector(".verify-challenge");
    const digest = (await page.locator(".verify-challenge .verify-meta div", { hasText: "Digest" }).locator("dd").textContent()).trim();
    const nonce = (await page.locator(".verify-challenge .verify-meta div", { hasText: "Nonce" }).locator("dd").textContent()).trim();
    check("the challenge uses the wallet's next nonce", BigInt(nonce) === (await identityOf(account)).nonce, nonce);
    await page.click('[data-action="sign"]');
    f = await frameOf();
    await f.waitForSelector("text=Sign a proof that you hold this key");
    shown = await f.textContent("#view");
    check("the signer shows the proof's wallet, registry and digest", shown.includes(account) && shown.includes("Identity registry") && shown.includes(digest));
    await f.click("text=Cancel");
    await page.waitForFunction(() => !document.querySelector(".verify-inflight"));
    check("Cancel in the signer leaves no error and no signature", (await page.locator('.verify-grid [role="alert"]').count()) === 0 && (await page.locator('[data-action="sign"]').isEnabled()) && (await page.locator('[data-action="publish"]').isDisabled()));
    await page.click('[data-action="sign"]');
    f = await frameOf();
    await f.waitForSelector("text=Sign a proof that you hold this key");
    await f.click("#go");
    await page.waitForFunction(() => /ML-DSA-44 signature/.test(document.querySelector(".verify-trace-list")?.textContent || "") && !document.querySelector(".verify-inflight"));
    check("the proof is signed in the signer and verified on the page", /Signed in the Veriq signer: 2,420 bytes over the challenge digest, verified on this page/.test(await textOf(page, ".verify-trace-list")));
    await page.click('[data-action="publish"]');
    await page.waitForFunction(() => document.querySelector(".verify-result") || document.querySelector('.verify-step-error [role="alert"]'));
    const resultText = await textOf(page, ".verify-result, .verify-step-error");
    check("the page shows the proof published", /Proof published/.test(resultText) && /Published/.test(await textOf(page, ".verify-result .verify-state")), resultText.replace(/\s+/g, " ").slice(0, 300));
    check("the trace shows the on-chain record", /proofOf holds this digest/.test(await textOf(page, ".verify-trace-list")));

    /* ---------- The proof on-chain ---------- */
    const rec = words(await call(REGISTRY, "proofOf(address,uint256)", addr(account) + word(nonce)));
    check("proofOf(wallet, nonce) holds the challenge digest and identity", "0x" + rec[2] === digest && "0x" + rec[1] === made.identity && BigInt("0x" + rec[5]) > 0n);
    check("the registry counts one more published proof", (await identityOf(account)).proofCount === registered.proofCount + 1);
    const proofLogs = await rpc("eth_getLogs", [{ address: REGISTRY, fromBlock: startBlock, toBlock: "latest", topics: ["0x" + (await hash(Buffer.from("ProofPublished(address,bytes32,uint256,bytes32,bytes)").toString("hex"))), "0x" + addr(account)] }]);
    check("a ProofPublished event carries the 2,420-byte signature", proofLogs.length === 1 && BigInt("0x" + words(proofLogs[0].data)[3]) === 2420n);

    // 16 minutes without use on the Verify page: the frame locks the key and the page shows it locked.
    await later(16 * 60);
    await page.waitForFunction(() => /locked after 15 minutes without use/.test(document.querySelector(".verify-session")?.textContent || ""));
    check("the Verify page shows the 15-minute lock", /Locked/.test(await textOf(page, ".verify-frame .verify-panel-head .verify-state")) && (await page.locator('.verify-grid [data-action="unlock"]').count()) === 1);

    /* ---------- The proof through Verify Proof ---------- */
    await page.goto(`${ORIGIN}/verify/?wallet=${account}&nonce=${nonce}`);
    await page.waitForSelector(".verify-result");
    const lookup = await textOf(page, ".verify-result");
    check("Verify Proof finds the published proof valid", /Valid proof/.test(lookup) && /Valid/.test(await textOf(page, ".verify-result .verify-state")), lookup.replace(/\s+/g, " ").slice(0, 300));
    check("the published signature verifies in the browser", /The published signature verifies in this browser/.test(await textOf(page, ".verify-trace-list")));

    check("the signer frame made no network request", outside.length === 0, outside.join(", "));
    // Blockscout is blocked on purpose. The signer frame (not these pages) tries to focus its passphrase field
    // while its dialog is still hidden, which Chromium reports once per page as a permissions policy violation.
    const errors = [...page.errors.filter((e) => !/Failed to load resource|focus-without-user-activation/.test(e)), ...notFromSigner];
    check("no errors in the pages", errors.length === 0, errors.join(" | "));
  } catch (err) {
    failures.push(err.message);
    console.log("FAIL", err.message.split("\n")[0]);
    if (page) {
      const where = join(require("node:os").tmpdir(), `wallet-verify-failure-${Date.now()}.png`);
      await page.screenshot({ path: where, fullPage: true }).catch(() => {});
      console.log("  screenshot:", where);
      if (page.errors.length) console.log("  page errors:", page.errors.join(" | "));
    }
  } finally {
    await browser?.close();
    server.kill();
    await rpc("evm_revert", [snapshot])
      .then(syncClock)
      .catch(() => {});
  }
  console.log(`\n${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
})();
