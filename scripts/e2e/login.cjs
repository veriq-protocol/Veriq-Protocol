// Sign in with Veriq, end to end against a local chain, with real ML-DSA-44 signatures made in the signer frame.
//   node scripts/dev-chain.mjs            (in another terminal; deploys every contract)
//   node build.mjs --no-privy && node scripts/e2e/login.cjs
// Setup: an identity key registered for a test account and saved in the site's IndexedDB, as the Identity page would,
// and a second saved key whose wallet has no identity. A small "other website" is served on another origin
// (http://localhost:LOGIN_RP_PORT) that loads /js/veriq-login.js from the site. Then:
//   - its button opens /login; the window shows that website's origin, the linked identity (the unregistered one
//     cannot be picked), and the signer frame shows what it signs; a wrong passphrase is refused there;
//   - the response reaches that website; verify() from /js/veriq-login.mjs accepts it with free reads of the local
//     chain, and refuses it for another origin, another challenge, a changed signature, another wallet, too late,
//     too long a validity, and another chain;
//   - Cancel in the window and closing it reject with "cancelled" and "closed"; a bad challenge never opens it;
//   - a website on plain http that is not this computer gets a warning;
//   - /login opened directly runs its try-out to three passed checks;
//   - the signer frame makes no network request, and no page logs an error.
// Ports: LOGIN_PORT (the site, default 4399), LOGIN_RP_PORT (the other website, default 4400), LOCAL_RPC.
const { chromium } = require("playwright");
const { spawn } = require("node:child_process");
const { createServer } = require("node:http");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { pathToFileURL } = require("node:url");
const { routeChain, LOCAL } = require("./harness.cjs");

const root = join(__dirname, "..", "..");
const PORT = Number(process.env.LOGIN_PORT || 4399);
const RP_PORT = Number(process.env.LOGIN_RP_PORT || 4400);
const SITE = `http://127.0.0.1:${PORT}`;
const RP = `http://localhost:${RP_PORT}`;
const RP_PLAIN = `http://127.0.0.2:${RP_PORT}`; // plain http and not this computer's name: the window warns
const deployments = JSON.parse(readFileSync(join(root, "src", "lib", "deployments.gen.json"), "utf8"));
const REGISTRY = deployments.contracts.registry.address.toLowerCase();
const CHAIN_ID = 4663;
const PASS = "correct horse battery staple";
const WRONG = "not the passphrase at all";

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
async function receipt(hash) {
  for (let i = 0; i < 100; i++) {
    const r = await rpc("eth_getTransactionReceipt", [hash]);
    if (r) return r;
    await new Promise((res) => setTimeout(res, 100));
  }
  throw new Error("no receipt for " + hash);
}
async function waitFor(url) {
  for (let i = 0; i < 50; i++) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(url + " did not start");
}
async function syncClock() {
  const latest = Number.parseInt((await rpc("eth_getBlockByNumber", ["latest", false])).timestamp, 16);
  const now = Math.floor(Date.now() / 1000);
  if (latest >= now) return;
  await rpc("evm_setNextBlockTimestamp", [now]);
  await rpc("evm_mine");
}
// The other website: one page with the button. The challenge comes from the test through window.nextChallenge.
const RP_PAGE = (site) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Another website</title></head><body>
<h1>Another website</h1><div id="veriq-login"></div><pre id="out"></pre>
<script src="${site}/js/veriq-login.js"></script>
<script>
  window.results = [];
  VeriqLogin.button("#veriq-login", {
    site: "${site}",
    challenge: () => window.nextChallenge,
    onSignIn: (response) => window.results.push({ ok: true, response }),
    onError: (error) => window.results.push({ ok: false, code: error.code, message: error.message }),
  });
</script></body></html>`;

(async () => {
  if ((await rpc("eth_getCode", [REGISTRY, "latest"])) === "0x") throw new Error(`No registry at ${REGISTRY}: start node scripts/dev-chain.mjs first.`);
  await syncClock();
  const snapshot = await rpc("evm_snapshot");
  const server = spawn(process.execPath, [join(root, "scripts", "serve.mjs"), String(PORT)], { stdio: "ignore" });
  const rp = createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(RP_PAGE(SITE));
  }).listen(RP_PORT, "0.0.0.0");
  const { verify } = await import(pathToFileURL(join(root, "dist", "js", "veriq-login.mjs")).href);
  let browser;
  try {
    await waitFor(SITE + "/login/");
    await waitFor(RP + "/");
    browser = await chromium.launch();
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
    await routeChain(context);
    const errors = [];
    const outside = [];
    const watch = (p) => {
      p.on("pageerror", (e) => errors.push(`${p.url()}: ${e.message}`));
      p.on("console", (m) => m.type() === "error" && errors.push(`${p.url()}: ${m.text()}`));
      p.on("request", (r) => {
        if (r.frame() !== p.mainFrame() && !r.url().startsWith(SITE + "/signer.html")) outside.push(r.url());
      });
    };
    context.on("page", watch);

    /* ---------- Setup: a registered identity, and a saved key whose wallet has none ---------- */
    const list = (await rpc("eth_accounts")).map((a) => a.toLowerCase());
    const free = [];
    for (let i = 2; i < list.length && free.length < 2; i++) {
      const r = await rpc("eth_call", [{ to: REGISTRY, data: "0x" + (await selector("identityOf(address)")) + list[i].slice(2).padStart(64, "0") }, "latest"]);
      if (/^0x0{64}/.test(r)) free.push(list[i]);
    }
    if (free.length < 2) throw new Error("not enough test accounts without an identity: restart the local chain");
    const [wallet, other] = free;
    const setup = await context.newPage();
    await setup.goto(SITE + "/lab/");
    await setup.waitForFunction(() => window.Veriq?.identityBackup && window.Site);
    const made = await setup.evaluate(
      async ({ wallet, other, pass, registry }) => {
        const V = window.Veriq;
        const save = (key, backup) =>
          new Promise((resolve, reject) => {
            const req = indexedDB.open("veriq-identity-v1");
            req.onupgradeneeded = () => req.result.objectStoreNames.contains("encrypted-identities") || req.result.createObjectStore("encrypted-identities");
            req.onerror = () => reject(req.error);
            req.onsuccess = () => {
              const tx = req.result.transaction("encrypted-identities", "readwrite");
              tx.objectStore("encrypted-identities").put(JSON.stringify(backup), key);
              tx.oncomplete = () => (req.result.close(), resolve());
              tx.onerror = () => reject(tx.error);
            };
          });
        const key = async (account) => {
          const seed = V.randomSeed();
          const keys = V.pq.keygen(seed);
          const address = V.identityAddress(keys.publicKey);
          const backup = await V.identityBackup.encrypt({ address, publicKey: V.toHex(keys.publicKey), wallet: account, createdAt: new Date().toISOString() }, seed, pass);
          seed.fill(0);
          await save(account, backup);
          return { keys, address, identity: "0x" + V.toHex(V.commitment(keys.publicKey)) };
        };
        const a = await key(wallet);
        const b = await key(other);
        b.keys.secretKey.fill(0);
        const { nonce } = await V.registry.identityOf(wallet);
        const digest = V.digests.binding({ chainId: window.Site.EVM.chainId, registry, wallet, identity: a.identity, nonce });
        const data = V.registry.registerData(a.keys.publicKey, V.pq.sign(digest, a.keys.secretKey));
        a.keys.secretKey.fill(0);
        return { data, identity: a.identity, address: a.address, unlinked: b.address };
      },
      { wallet, other, pass: PASS, registry: REGISTRY },
    );
    const reg = await receipt(await rpc("eth_sendTransaction", [{ from: wallet, to: REGISTRY, data: made.data, gas: "0x1c9c380" }]));
    check("the identity is registered for the test wallet", reg.status === "0x1");
    await setup.close();

    /* ---------- Another website signs in ---------- */
    const site = await context.newPage();
    await site.goto(RP + "/");
    await site.waitForSelector("#veriq-login button");
    check("the script draws the Sign in with Veriq button", /Sign in with Veriq/.test(await site.textContent("#veriq-login button")));
    const challenge = "rp-" + Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString("hex");
    await site.evaluate((c) => (window.nextChallenge = c), challenge);
    let [popup] = await Promise.all([context.waitForEvent("page"), site.click("#veriq-login button")]);
    await popup.waitForSelector('[data-login="ask"]:not([hidden])');
    check("the window opens /login on the site", popup.url().startsWith(SITE + "/login/"));
    check("the window shows the website's origin from the browser", (await popup.textContent('[data-login="origin"]')).trim() === RP);
    check("no plain-http warning for this computer", await popup.isHidden('[data-login="origin-warn"]'));
    await popup.waitForSelector('.login-id[data-state="linked"]');
    await popup.waitForFunction(() => !document.querySelector('.login-id[data-state="checking"]'));
    const ids = await popup.$$eval(".login-id", (els) => els.map((e) => ({ state: e.dataset.state, text: e.textContent, disabled: e.querySelector("input").disabled, checked: e.querySelector("input").checked })));
    const linked = ids.find((x) => x.state === "linked");
    const none = ids.find((x) => x.state === "none");
    check("the registered identity is listed as linked and picked", !!linked && linked.checked && !linked.disabled);
    check("the identity without a registration cannot be picked", !!none && none.disabled && /Not registered/.test(none.text));
    check("Continue is enabled for the linked identity", await popup.isEnabled('[data-login="go"]'));
    check("the window has no passphrase field", (await popup.locator("main input[type=password]").count()) === 0);

    await popup.click('[data-login="go"]');
    let f = await (await popup.waitForSelector(".vq-signer iframe", { state: "attached" })).contentFrame();
    await f.waitForSelector("text=Sign in to a website");
    const shown = await f.textContent("#view");
    check("the signer shows the website it signs in to", shown.includes(RP));
    check("the signer shows the challenge", shown.includes(challenge.slice(0, 20)));
    check("the signer says the signature moves nothing", /moves nothing and costs no gas/.test(shown));
    // The frame turns its fields on, and focuses the first, once it has been in full view for 700 ms.
    check("the signer's passphrase field has focus", await f.waitForFunction(() => document.activeElement?.id === "pass", null, { timeout: 5000 }).then(() => true, () => false));
    await f.fill("#pass", WRONG);
    await f.click("#go");
    await f.waitForFunction(() => document.querySelector("#err")?.textContent.length > 0, null, { timeout: 30000 });
    check("a wrong passphrase is refused in the frame", (await site.evaluate(() => window.results.length)) === 0 && !popup.isClosed());
    await f.fill("#pass", PASS);
    await f.click("#go");
    await site.waitForFunction(() => window.results.length === 1, null, { timeout: 60000 });
    const first = await site.evaluate(() => window.results[0]);
    check("the website receives a response", first.ok, first.message);
    const r = first.response;
    check("the response is version 1 for the wallet and identity", r.type === "veriq-login" && r.version === 1 && r.wallet === wallet && r.identity === made.identity && r.address === made.address);
    check("the response names the website and its challenge", r.origin === RP && r.challenge === challenge && r.registry === REGISTRY && r.chainId === CHAIN_ID);
    check("the response is valid for five minutes", r.expiresAt - r.issuedAt === 300 && Math.abs(r.issuedAt - Date.now() / 1000) < 120);
    check("the response carries a 2,420-byte signature and no key", /^0x[0-9a-f]{4840}$/.test(r.signature) && !("publicKey" in r));
    await popup.waitForEvent("close", { timeout: 5000 }).catch(() => {});
    check("the window closes after signing", popup.isClosed());

    /* ---------- The website's server checks it ---------- */
    const opts = { chainId: CHAIN_ID, rpc: LOCAL };
    const expected = { origin: RP, challenge };
    const user = await verify(r, expected, opts).catch((e) => e);
    check("verify() accepts the response with reads of the chain", user.identity === made.identity && user.wallet === wallet && user.address === made.address, user.message);
    const refuses = async (name, resp, exp, o, code) => {
      const e = await verify(resp, exp, o).then(() => null, (err) => err);
      check(`verify() refuses ${name}`, e && e.code === code, e ? `${e.code}: ${e.message}` : "accepted");
    };
    await refuses("another origin", r, { origin: "https://example.com", challenge }, opts, "origin");
    await refuses("another challenge", r, { origin: RP, challenge: challenge + "x" }, opts, "challenge");
    const flipped = r.signature.slice(0, 100) + (r.signature[100] === "0" ? "1" : "0") + r.signature.slice(101);
    await refuses("a changed signature", { ...r, signature: flipped }, expected, opts, "signature");
    await refuses("a changed time", { ...r, expiresAt: r.expiresAt - 1 }, expected, opts, "signature");
    await refuses("another wallet", { ...r, wallet: other }, expected, opts, "registry");
    await refuses("a response after it expired", r, expected, { ...opts, now: r.expiresAt + 1 }, "expired");
    await refuses("a response older than maxAge", r, expected, { ...opts, maxAge: 1, now: r.issuedAt + 5 }, "expired");
    await refuses("too long a validity", { ...r, expiresAt: r.issuedAt + 3600 }, expected, opts, "expired");
    await refuses("another chain", r, expected, { chainId: 46630, rpc: LOCAL }, "chain");
    await refuses("another registry", { ...r, registry: "0x" + "33".repeat(20) }, expected, opts, "registry");
    await refuses("something else", { hello: 1 }, expected, opts, "format");

    /* ---------- Cancel, close, a bad challenge ---------- */
    await site.evaluate((c) => (window.nextChallenge = c), "rp-" + "c".repeat(30));
    [popup] = await Promise.all([context.waitForEvent("page"), site.click("#veriq-login button")]);
    await popup.waitForSelector('[data-login="ask"]:not([hidden])');
    await popup.click('[data-login="cancel"]');
    await site.waitForFunction(() => window.results.length === 2);
    check("Cancel in the window rejects with code cancelled", (await site.evaluate(() => window.results[1].code)) === "cancelled");
    [popup] = await Promise.all([context.waitForEvent("page"), site.click("#veriq-login button")]);
    await popup.waitForSelector('[data-login="ask"]:not([hidden])');
    await popup.close();
    await site.waitForFunction(() => window.results.length === 3, null, { timeout: 5000 });
    check("closing the window rejects with code closed", (await site.evaluate(() => window.results[2].code)) === "closed");
    await site.evaluate(() => (window.nextChallenge = "short"));
    const pages = context.pages().length;
    await site.click("#veriq-login button");
    await site.waitForFunction(() => window.results.length === 4);
    check("a bad challenge is refused before any window opens", (await site.evaluate(() => window.results[3].code)) === "challenge" && context.pages().length === pages);

    /* ---------- A website on plain http that is not this computer ---------- */
    const plain = await context.newPage();
    await plain.goto(RP_PLAIN + "/");
    await plain.waitForSelector("#veriq-login button");
    await plain.evaluate(() => (window.nextChallenge = "plain-" + "d".repeat(30)));
    [popup] = await Promise.all([context.waitForEvent("page"), plain.click("#veriq-login button")]);
    await popup.waitForSelector('[data-login="ask"]:not([hidden])');
    check("the window warns about a website without HTTPS", (await popup.textContent('[data-login="origin"]')).trim() === RP_PLAIN && (await popup.isVisible('[data-login="origin-warn"]')));
    await popup.click('[data-login="cancel"]');
    await plain.close();

    /* ---------- /login opened directly: the try-out ---------- */
    const info = await context.newPage();
    await info.goto(SITE + "/login/");
    await info.waitForSelector('[data-login="try"] button');
    check("opened directly, /login explains and offers the try-out", await info.isHidden('[data-login="request"]'));
    [popup] = await Promise.all([context.waitForEvent("page"), info.click('[data-login="try"] button')]);
    await popup.waitForSelector('.login-id[data-state="linked"]');
    check("the try-out's window names this site", (await popup.textContent('[data-login="origin"]')).trim() === SITE);
    await popup.click('[data-login="go"]');
    f = await (await popup.waitForSelector(".vq-signer iframe", { state: "attached" })).contentFrame();
    await f.waitForSelector("#pass");
    await f.fill("#pass", PASS);
    await f.click("#go");
    await info.waitForFunction(() => [...document.querySelectorAll('[data-login="checks"] li')].every((li) => li.dataset.state === "ok" || li.dataset.state === "bad"), null, { timeout: 60000 });
    const states = await info.$$eval('[data-login="checks"] li', (els) => els.map((e) => e.dataset.state));
    check("the try-out passes its three checks", states.length === 3 && states.every((s) => s === "ok"), states.join(","));
    check("the try-out shows the identity and wallet", (await info.textContent('[data-login="facts"]')).includes(made.address) && (await info.textContent('[data-login="facts"]')).includes(wallet));
    if (process.env.LOGIN_SHOTS) await info.screenshot({ path: join(process.env.LOGIN_SHOTS, "login-info.png"), fullPage: true });

    check("the signer frame made no network request", outside.length === 0, outside.slice(0, 3).join(" "));
    check("no page logged an error", errors.length === 0, errors.slice(0, 3).join(" | "));
  } catch (err) {
    failures.push(`stopped: ${err.stack || err.message}`);
    console.log("FAIL stopped:", err.message);
  } finally {
    await browser?.close();
    server.kill();
    rp.close();
    await rpc("evm_revert", [snapshot]).catch(() => {});
  }
  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) {
    failures.forEach((f) => console.log(" - " + f));
    process.exit(1);
  }
})();

let keccak;
async function selector(sig) {
  keccak ||= (await import("@noble/hashes/sha3.js")).keccak_256;
  return Buffer.from(keccak(Buffer.from(sig))).toString("hex").slice(0, 8);
}
