// End-to-end test of the Messages page (/messages) against a local chain, with real ML-DSA-44 signatures and real
// ML-KEM-768 decryption in the Veriq signer frame (dist/signer.html), never in the page.
//   node scripts/dev-chain.mjs            (in another terminal; deploys every contract, the inbox included)
//   node build.mjs --no-privy && node scripts/e2e/messages.cjs   (the test wallet connects through the built-in dialog)
// Ports: E2E_PORT (the web server, default 4396) and LOCAL_RPC (the chain, default http://127.0.0.1:8545).
// Set-up: three new wallets (Alice, Bob, Carol). Alice's identity is made in the frame and saved in the browser, as
// the Identity page leaves it; Bob's is registered for his wallet and kept as a backup file. Then, through /messages
// the way a person would:
//   Bob opens his backup file in the frame (a wrong passphrase refused first) and publishes his inbox key, signed in
//   the frame; Alice unlocks her saved identity and sends Bob a signed message (the frame shows the text), an
//   unsigned one, and one with HTML in it to Bob's wallet address, which the page resolves through the registry;
//   Carol sends a copy of Alice's ciphertext and a junk message; Bob reads his inbox: one decrypt call to the frame,
//   Alice's identity on the signed message, "not signed" on the others, the HTML shown as text, the copy and the junk
//   counted as unreadable; Alice's Sent list; Bob takes his key down and the page refuses to send to him; the page on
//   a network without the inbox contract. Every step is checked on the chain as well as on the page, and the signer
//   frame must make no network request.
const { chromium } = require("playwright");
const { spawn } = require("node:child_process");
const { readFileSync, writeFileSync, mkdtempSync, rmSync } = require("node:fs");
const { randomBytes } = require("node:crypto");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { chainPage, connect, LOCAL } = require("./harness.cjs");

const root = join(__dirname, "..", "..");
const PORT = Number(process.env.E2E_PORT || 4396);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const deployments = JSON.parse(readFileSync(join(root, "src", "lib", "deployments.gen.json"), "utf8"));
const INBOX = deployments.contracts.inbox.address.toLowerCase();
const REGISTRY = deployments.contracts.registry.address;
const PASS = "correct horse battery staple";
const E18 = 10n ** 18n;
const dir = mkdtempSync(join(tmpdir(), "veriq-messages-e2e-"));
const NOT_DEPLOYED = "The inbox contract is not deployed on this network yet.";
// Chromium logs this when the signer frame (src/lib/signer.js, not this page) moves focus to its passphrase
// field or Sign button while the frame has no user activation of its own. It is not an error of the page.
const FRAME_FOCUS = /focus-without-user-activation/;
const pageErrors = (p) => p.errors.filter((e) => !FRAME_FOCUS.test(e));

let passed = 0;
const failures = [];
function check(name, ok, detail = "") {
  if (ok) passed++;
  else failures.push(`${name}${detail ? `: ${detail}` : ""}`);
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${!ok && detail ? ` (${String(detail).replace(/\s+/g, " ").slice(0, 400)})` : ""}`);
}
async function rpc(method, params = []) {
  const r = await fetch(LOCAL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const j = await r.json();
  if (j.error) throw new Error(j.error.message);
  return j.result;
}
let keccak;
async function selector(sig) {
  keccak ||= (await import("@noble/hashes/sha3.js")).keccak_256;
  return Buffer.from(keccak(Buffer.from(sig))).toString("hex").slice(0, 8);
}
const topicOf = async (sig) => {
  keccak ||= (await import("@noble/hashes/sha3.js")).keccak_256;
  return "0x" + Buffer.from(keccak(Buffer.from(sig))).toString("hex");
};
const word = (v) => (typeof v === "bigint" || typeof v === "number" ? BigInt(v).toString(16) : String(v).replace(/^0x/, "").toLowerCase()).padStart(64, "0");
async function call(to, sig, ...args) {
  return rpc("eth_call", [{ to, data: "0x" + (await selector(sig)) + args.map(word).join("") }, "latest"]);
}
const words = (hex) => hex.slice(2).match(/.{64}/g) || [];
async function send(from, to, data, value = 0n) {
  const hash = await rpc("eth_sendTransaction", [{ from, ...(to ? { to } : {}), data, value: "0x" + value.toString(16), gas: "0x1c9c380" }]);
  let r = null;
  for (let i = 0; i < 100 && !r; i++) {
    r = await rpc("eth_getTransactionReceipt", [hash]);
    if (!r) await new Promise((ok) => setTimeout(ok, 100));
  }
  if (r?.status !== "0x1") throw new Error(`transaction to ${to} reverted`);
  return r;
}
const messageCount = async () => Number(BigInt(await call(INBOX, "messageCount()")));
// kemKeyOf(identity) → { length of the key in bytes, version }
async function kemKeyOf(identity) {
  const w = words(await call(INBOX, "kemKeyOf(bytes32)", identity));
  const at = Number(BigInt("0x" + w[0])) / 32;
  return { length: Number(BigInt("0x" + w[at])), version: BigInt("0x" + w[1]) };
}
async function messageLogs(filters) {
  return rpc("eth_getLogs", [{ address: INBOX, fromBlock: "0x0", toBlock: "latest", topics: [await topicOf("Message(bytes32,address,uint256,uint256,bytes,bytes)"), ...filters] }]);
}
const topicAddr = (a) => "0x" + "0".repeat(24) + a.replace(/^0x/, "").toLowerCase();

async function waitForServer() {
  for (let i = 0; i < 50; i++) {
    try {
      if ((await fetch(ORIGIN + "/")).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("the local server did not start");
}
const signerFrame = async (page) => (await page.waitForSelector(".vq-signer iframe", { state: "attached" })).contentFrame();
const signerShown = (page) => page.evaluate(() => !!document.querySelector(".vq-signer") && !document.querySelector(".vq-signer").hidden);
async function waitText(page, sel, re, timeout = 120000) {
  await page.waitForFunction(([s, src]) => new RegExp(src).test(document.querySelector(s)?.textContent || ""), [sel, re.source], { timeout });
  return page.locator(sel).first().textContent();
}
// Waits for a flow to end: its result, or its error (thrown, so the test stops with the page's message).
async function flowResult(page, scope, re, timeout = 120000) {
  const sel = `${scope} .vault-flow`;
  await page.waitForFunction(
    ([s, src]) => {
      const f = document.querySelector(s);
      return !!f && (new RegExp(src).test(f.querySelector(".vault-result")?.textContent || "") || !!f.querySelector(".vault-error"));
    },
    [sel, re.source],
    { timeout },
  );
  const { err, result } = await page.evaluate((s) => ({ err: document.querySelector(`${s} .vault-error`)?.textContent, result: document.querySelector(`${s} .vault-result`)?.textContent }), sel);
  if (err) throw new Error(`${scope}: ${err}`);
  return result;
}
// Saves an encrypted identity backup in this origin's IndexedDB, as the Identity page does.
async function saveBackup(page, wallet, json) {
  await page.evaluate(
    ({ wallet, json }) =>
      new Promise((resolve, reject) => {
        const req = indexedDB.open("veriq-identity-v1", 1);
        req.onupgradeneeded = () => req.result.createObjectStore("encrypted-identities");
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction("encrypted-identities", "readwrite");
          tx.objectStore("encrypted-identities").put(json, wallet);
          tx.oncomplete = () => (db.close(), resolve());
          tx.onerror = () => reject(tx.error);
        };
      }),
    { wallet, json },
  );
}
// Types the passphrase in the frame's unlock view; with wrongFirst, a wrong one first, which the frame must refuse.
async function passphraseInFrame(page, { wrongFirst = false, label = "" } = {}) {
  const f = await signerFrame(page);
  await f.waitForSelector("text=Unlock your identity");
  if (wrongFirst) {
    await f.fill("#pass", "not the right passphrase");
    await f.click("#go");
    await f.waitForFunction(() => document.querySelector("#err")?.textContent.length > 0, null, { timeout: 60000 });
    check(`${label}: a wrong passphrase is refused in the frame`, /incorrect/.test(await f.textContent("#err")));
    check(`${label}: the page stays locked while the frame refuses the passphrase`, !(await page.evaluate(() => Veriq.signer.unlocked)));
  }
  await f.fill("#pass", PASS);
  await f.click("#go");
  await waitText(page, ".msg-session h2", /Identity unlocked/, 60000);
  return f;
}
const write = 'form[data-form="write"]';
// Fills the write form and waits for the recipient lookup to settle.
async function compose(page, to, text, { sign }) {
  await page.fill(`${write} input[name=to]`, ""); // a new lookup even when the recipient is the same
  await page.fill(`${write} input[name=to]`, to);
  await page.waitForFunction(() => {
    const r = document.querySelector('form[data-form="write"] [data-recipient]');
    return r && !/Looking up/.test(r.textContent);
  });
  await page.fill(`${write} textarea[name=text]`, text);
  const box = page.locator(`${write} input[name=sign]`);
  if ((await box.isChecked()) !== sign) await box.click();
}

(async () => {
  if ((await rpc("eth_getCode", [INBOX, "latest"])) === "0x") throw new Error(`No inbox contract on ${LOCAL}: start node scripts/dev-chain.mjs first.`);

  // A static check: the page script holds no passphrase field, decrypts nothing and signs nothing itself, and never
  // writes HTML with innerHTML (the panels are morphed from escaped strings; messages are built with textContent).
  const source = readFileSync(join(root, "public", "js", "messages.js"), "utf8");
  check(
    "messages.js has no passphrase field, key, decryption or signing of its own",
    !/type="password"|pq\.sign\(|pq\.keygen\(|secretKey|PBKDF2|deriveKeys|crypto\.subtle/.test(source) && !/(?<!signer)\.decrypt\(/.test(source),
  );
  check("messages.js never sets innerHTML or outerHTML, and uses no insertAdjacentHTML", !/innerHTML|outerHTML|insertAdjacentHTML/.test(source));
  check("the message text is set with textContent", /node\("p", "msg-text", clean\(m\.text\)\)/.test(source) && /n\.textContent = text/.test(source));

  const server = spawn(process.execPath, [join(root, "scripts", "serve.mjs"), String(PORT)], { stdio: "ignore" });
  let browser;
  const people = [];
  const outside = [];
  const dialogs = [];
  const pages = [];
  try {
    await waitForServer();
    browser = await chromium.launch();

    /* ---------- Three new wallets for every run (anvil signs for them once impersonated) ---------- */
    const [alice, bob, carol] = [0, 1, 2].map(() => "0x" + randomBytes(20).toString("hex"));
    for (const who of [alice, bob, carol]) {
      await rpc("anvil_impersonateAccount", [who]);
      await rpc("anvil_setBalance", [who, "0x" + (100n * E18).toString(16)]);
      people.push(who);
    }
    const pageFor = async (account) => {
      const p = await chainPage(browser, { account: (await rpc("eth_accounts")).map((a) => a.toLowerCase()).indexOf(account) });
      if (p.account.toLowerCase() !== account) throw new Error("The test wallet is not the new account.");
      p.setDefaultTimeout(120000);
      // The signer frame has no network access: any request from a frame but its own document is a failure.
      p.on("request", (r) => {
        if (r.frame() !== p.mainFrame() && !r.url().startsWith(ORIGIN + "/signer.html")) outside.push(r.url());
      });
      p.on("dialog", (d) => {
        dialogs.push(d.message());
        d.dismiss().catch(() => {});
      });
      pages.push(p);
      return p;
    };

    /* ---------- Alice: an identity made in the frame and saved in this browser ---------- */
    const pa = await pageFor(alice);
    await pa.goto(ORIGIN + "/lab/");
    await pa.waitForFunction(() => window.Veriq && window.Veriq.signer);
    const making = pa.evaluate((wallet) => Veriq.signer.create({ format: "identity", wallet }).then((r) => ({ identity: r.identity, address: r.address, publicKey: r.publicKey, file: JSON.stringify(r.file) })), alice);
    {
      const f = await signerFrame(pa);
      await f.waitForSelector("#pass2");
      await f.fill("#pass", PASS);
      await f.fill("#pass2", PASS);
      await f.click("#go");
    }
    const A = await making;
    check("Alice's identity is made in the frame", /^veriq:v1:ml-dsa-44:[0-9a-f]{64}$/.test(A.address) && A.identity === "0x" + A.address.slice(-64));
    await pa.evaluate(() => Veriq.signer.lock());
    await saveBackup(pa, alice, A.file);

    /* ---------- Bob: an identity registered for his wallet, kept as a backup file ---------- */
    const pb = await pageFor(bob);
    await pb.goto(ORIGIN + "/lab/");
    await pb.waitForFunction(() => window.Veriq && window.Veriq.identityBackup);
    const B = await pb.evaluate(
      async ({ wallet, pass, registry }) => {
        const V = window.Veriq;
        const seed = V.randomSeed();
        const keys = V.pq.keygen(seed);
        const address = V.identityAddress(keys.publicKey);
        const identity = V.identityId(address);
        const backup = await V.identityBackup.encrypt({ address, publicKey: V.toHex(keys.publicKey), wallet, createdAt: new Date().toISOString() }, seed, pass);
        const digest = V.digests.binding({ chainId: 4663, registry, wallet, identity, nonce: 0n });
        const data = V.registry.registerData(keys.publicKey, V.pq.sign(digest, keys.secretKey));
        seed.fill(0);
        keys.secretKey.fill(0);
        return { address, identity, backup: JSON.stringify(backup), data };
      },
      { wallet: bob, pass: PASS, registry: REGISTRY },
    );
    await send(bob, REGISTRY, B.data);
    check("Bob's identity is registered for his wallet", "0x" + words(await call(REGISTRY, "identityOf(address)", bob))[0] === B.identity);
    const bobFile = join(dir, "bob-identity-backup.json");
    writeFileSync(bobFile, B.backup);

    /* ---------- Bob opens his backup file in the frame ---------- */
    await pb.goto(ORIGIN + "/messages/");
    await waitText(pb, "[data-fact=status]", /Live/);
    check("the inbox contract shows as live", /Live/.test(await pb.textContent(".msg-contract .vault-status")));
    await connect(pb);
    await waitText(pb, ".msg-session h2", /No identity on this device/);
    check("without a saved identity the page offers a backup file", (await pb.locator('.msg-session [data-action="file"]').count()) === 1);
    check("the page has no passphrase field", (await pb.locator("main input[type=password]").count()) === 0);
    await pb.setInputFiles("[data-backup-file]", bobFile);
    await passphraseInFrame(pb, { wrongFirst: true, label: "Bob's backup file" });
    const bobSession = await pb.textContent(".msg-session");
    check("Bob's backup file unlocks his identity in the frame", bobSession.includes(B.address) && /Opened from a backup file/.test(bobSession) && (await pb.evaluate(() => Veriq.signer.identity)) === B.identity);
    check("the signer hides once unlocked", !(await signerShown(pb)));
    check("the page still has no passphrase field", (await pb.locator("main input[type=password]").count()) === 0);

    /* ---------- Bob publishes his inbox key, signed in the frame ---------- */
    await waitText(pb, ".msg-key .vault-status", /Not published/);
    await pb.click('.msg-key [data-action="publish"]');
    {
      const f = await signerFrame(pb);
      await f.waitForSelector("text=Publish your inbox key");
      const view = await f.textContent("#view");
      check("the frame shows Bob's own inbox key, its version and the inbox contract", view.includes("This identity's own ML-KEM-768 key") && /Key version\s*1/.test(view) && view.includes("Inbox"), view.slice(0, 300));
      await f.click("#go");
    }
    const published = await flowResult(pb, ".msg-key", /Published your inbox key/);
    check("the page reports the publication", /Published your inbox key, version 1/.test(published), published);
    const bk = await kemKeyOf(B.identity);
    check("on-chain, Bob's inbox key is 1,184 bytes at version 1", bk.length === 1184 && bk.version === 1n, JSON.stringify({ ...bk, version: String(bk.version) }));
    await waitText(pb, ".msg-key .vault-status", /^Published$/);
    const keyPanel = await pb.textContent(".msg-key");
    check("the key panel says published, version 1, and that it is the frame's own key", /Version\s*1/.test(keyPanel) && /Yes, made in the Veriq signer/.test(keyPanel), keyPanel.slice(0, 400));

    /* ---------- Alice unlocks her saved identity ---------- */
    await pa.goto(ORIGIN + "/messages/");
    await waitText(pa, "[data-fact=status]", /Live/);
    await connect(pa);
    await pa.waitForSelector('.msg-session [data-action="unlock"]');
    check("Alice's page offers her saved identity", (await pa.textContent(".msg-session")).includes(A.address));
    await pa.click('.msg-session [data-action="unlock"]');
    await passphraseInFrame(pa, { label: "Alice's saved identity" });
    check("Alice's identity is unlocked in the frame", (await pa.evaluate(() => Veriq.signer.identity)) === A.identity);

    /* ---------- Alice sends Bob a signed message ---------- */
    const signedText = "Hello Bob. This one is signed with my ML-DSA-44 key. Ünïcödé ✓";
    let n = await messageCount();
    await compose(pa, B.address, signedText, { sign: true });
    check("the recipient lookup finds Bob's inbox key", /Inbox key published, version 1/.test(await pa.textContent(`${write} [data-recipient]`)));
    const counter = await pa.textContent(`${write} [data-counter]`);
    check("the byte counter counts UTF-8 bytes", counter.includes(`${Buffer.byteLength(signedText)} / 4,000 bytes`), counter);
    check("signing is on by default once unlocked", await pa.isChecked(`${write} input[name=sign]`));
    const publicNote = await pa.textContent(`${write} [data-public]`);
    check("before sending, the page says what is public", /Public once sent/.test(publicNote) && publicNote.includes(alice.slice(0, 8)) && /recipient’s identity, the time, and the size/.test(publicNote), publicNote);
    await pa.click(`${write} button[type=submit]`);
    {
      const f = await signerFrame(pa);
      await f.waitForSelector("text=Sign your message");
      const view = await f.textContent("#view");
      check("the frame shows the text and the recipient before signing", view.includes(signedText) && view.includes(`veriq:v1:ml-dsa-44:${B.identity.slice(2)}`), view.slice(0, 300));
      await f.click("#go");
    }
    let sent = await flowResult(pa, write, new RegExp(`Sent message #${n} `));
    check("the page reports the signed message", sent.includes(`Sent message #${n}`) && /Yes, with your ML-DSA-44 key/.test(sent), sent);
    const signedId = n;
    let logs = await messageLogs([B.identity, topicAddr(alice)]);
    check("on-chain, a Message to Bob's identity from Alice's wallet", (await messageCount()) === n + 1 && logs.some((l) => BigInt(l.topics[3]) === BigInt(signedId)));
    check("the text is not on the chain in clear", !logs.some((l) => l.data.includes(Buffer.from("Hello Bob").toString("hex"))));

    /* ---------- An unsigned message: no frame ---------- */
    // It also carries a right-to-left override, which the page must show as a visible mark, not apply.
    const unsignedText = "And this one is not signed. \u202edengis ton";
    n = await messageCount();
    await compose(pa, B.address, unsignedText, { sign: false });
    check("the public note drops the signer's identity when unsigned", !/your identity, which signs it/.test(await pa.textContent(`${write} [data-public]`)));
    await pa.click(`${write} button[type=submit]`);
    sent = await flowResult(pa, write, new RegExp(`Sent message #${n} `));
    check("the page reports the unsigned message", /No: the recipient sees only your wallet/.test(sent), sent);
    check("an unsigned message never opens the frame", !(await signerShown(pa)));
    const unsignedId = n;

    /* ---------- HTML in a message, to Bob's wallet address (resolved through the registry) ---------- */
    const htmlText = "<img src=x onerror=alert(1)>";
    n = await messageCount();
    await compose(pa, bob, htmlText, { sign: false });
    const resolved = await pa.textContent(`${write} [data-resolved]`);
    check("a wallet address resolves to its registered identity, named on the page", resolved.includes(B.address) && /is registered with identity/.test(resolved), resolved);
    await pa.click(`${write} button[type=submit]`);
    sent = await flowResult(pa, write, new RegExp(`Sent message #${n} `));
    check("the message to the wallet address went to Bob's identity", sent.includes(B.address.slice(0, 26)), sent);
    const htmlId = n;

    /* ---------- Carol: a copy of Alice's ciphertext, and junk ---------- */
    const copyData = await pa.evaluate(async ({ to, id }) => {
      const list = await Veriq.inbox.messages({ to });
      const m = list.find((x) => x.id === id);
      return Veriq.inbox.sendData(m.to, m.version, m.kemCiphertext, m.payload);
    }, { to: B.identity, id: signedId });
    await send(carol, INBOX, copyData);
    const junkPayload = randomBytes(300);
    const junk = await pa.evaluate(({ to, ct, payload }) => Veriq.inbox.sendData(to, 1n, Veriq.fromHex(ct), Veriq.fromHex(payload)), { to: B.identity, ct: randomBytes(1088).toString("hex"), payload: junkPayload.toString("hex") });
    await send(carol, INBOX, junk);
    logs = await messageLogs([B.identity, topicAddr(carol)]);
    check("Carol's copy and junk are on the chain, to Bob", logs.length === 2);

    /* ---------- Bob reads his inbox: one decrypt call to the frame ---------- */
    await pb.evaluate(() => {
      const decrypt = Veriq.signer.decrypt;
      window.__decrypts = [];
      Veriq.signer.decrypt = (messages, o) => (window.__decrypts.push(messages.length), decrypt(messages, o));
    });
    await pb.click('.msg-inbox [data-action="inbox-refresh"]');
    await waitText(pb, "[data-inbox-count]", /3 messages to your identity/);
    check("all five messages are decrypted with one call to the frame", JSON.stringify(await pb.evaluate(() => window.__decrypts)) === "[5]", JSON.stringify(await pb.evaluate(() => window.__decrypts)));
    const unreadable = await pb.textContent("[data-unreadable]");
    check("the copy and the junk are counted as unreadable", /^2 messages could not be read with your key/.test(unreadable), unreadable);
    const items = await pb.$$eval(".msg-list .msg-item", (els) =>
      els.map((li) => ({
        id: Number(li.dataset.id),
        text: li.querySelector(".msg-text").textContent,
        dir: li.querySelector(".msg-text").getAttribute("dir"),
        sender: li.querySelector(".msg-sender").textContent,
        state: li.querySelector(".msg-sender").dataset.state,
        from: li.querySelector(".msg-from a").textContent,
        tx: li.querySelector('a[href*="/tx/"]')?.getAttribute("href") || "",
      })),
    );
    check("three readable messages are listed, newest first", items.length === 3 && items[0].id === htmlId && items[1].id === unsignedId && items[2].id === signedId, JSON.stringify(items.map((i) => i.id)));
    const sm = items.find((i) => i.id === signedId);
    check("the signed message shows Alice's identity, checked in the browser", sm?.text === signedText && sm.state === "signed" && sm.sender.includes(`Signed with ML-DSA-44 by ${A.address}`), JSON.stringify(sm));
    check("each message names the sending wallet and links its transaction", items.every((i) => i.from === alice && /\/tx\/0x[0-9a-f]{64}$/.test(i.tx)));
    const um = items.find((i) => i.id === unsignedId);
    check("the unsigned message says only the sending wallet is known", um?.state === "unsigned" && um.sender === "Not signed: only the sending wallet is known", JSON.stringify(um));
    check("a direction override in a message is shown as a visible mark", um?.text === unsignedText.replace("\u202e", "\ufffd"), JSON.stringify(um?.text));
    const hm = items.find((i) => i.id === htmlId);
    check("HTML in a message is shown as text", hm?.text === htmlText && (await pb.locator(".msg-list img").count()) === 0, JSON.stringify(hm));
    check("no script from a message ran", dialogs.length === 0, dialogs.join(" | "));
    const inboxText = await pb.textContent(".msg-inbox");
    check("nothing of the unreadable messages is shown", !inboxText.includes(junkPayload.toString("hex").slice(0, 24)) && !inboxText.includes(carol));

    /* ---------- Alice's Sent list ---------- */
    await pa.click('.msg-sent [data-action="sent-refresh"]');
    await waitText(pa, "[data-sent-count]", /3 messages sent/);
    const sentPanel = await pa.textContent(".msg-sent");
    check("Alice's Sent list shows her three messages, readable only by the recipient", (await pa.locator(".msg-sent-list li").count()) === 3 && /readable only by its recipient/.test(sentPanel) && sentPanel.includes("bytes"), sentPanel.slice(0, 300));

    /* ---------- Bob takes his key down; sending to him is refused ---------- */
    await pb.click('.msg-key [data-action="take-down"]');
    {
      const f = await signerFrame(pb);
      await f.waitForSelector("text=Take your inbox key down");
      check("the frame says new messages are refused until the key is published again", /refused until you publish it again/.test(await f.textContent("#view")));
      await f.click("#go");
    }
    const down = await flowResult(pb, ".msg-key", /Took your inbox key down/);
    check("the page reports the take-down", /Took your inbox key down \(version 2\)/.test(down), down);
    const bk2 = await kemKeyOf(B.identity);
    check("on-chain, Bob has no inbox key, at version 2", bk2.length === 0 && bk2.version === 2n);
    await waitText(pb, ".msg-key .vault-status", /Taken down/);
    n = await messageCount();
    await compose(pa, B.address, "Are you there?", { sign: false });
    const refused = await pa.textContent(`${write} [data-recipient]`);
    check("sending to Bob is refused with the page's message", /took its inbox key down/.test(refused) && (await pa.locator(`${write} button[type=submit]`).isDisabled()), refused);
    check("nothing was sent to Bob after the take-down", (await messageCount()) === n);
    await pb.click('.msg-inbox [data-action="inbox-refresh"]');
    await pb.waitForFunction(() => window.__decrypts.length === 2);
    await waitText(pb, "[data-inbox-count]", /3 messages to your identity/);
    check("Bob's earlier messages stay readable after the take-down", (await pb.locator(".msg-list .msg-item").count()) === 3);

    /* ---------- Lock: the decrypted messages leave the page ---------- */
    await pb.click('.msg-session [data-action="lock"]');
    await waitText(pb, ".msg-inbox-body", /Unlock your identity to read its messages/);
    check("Lock now locks the frame and clears the messages from the page", (await pb.locator(".msg-list .msg-item").count()) === 0 && !(await pb.evaluate(() => Veriq.signer.unlocked)));
    check("Lock now disables signing", await pa.locator(`${write} input[name=sign]`).isEnabled() && (await pb.locator(`${write} input[name=sign]`).isDisabled()));

    check("the signer frame made no network request", outside.length === 0, outside.join(", "));
    check("no errors in Alice's page", pageErrors(pa).length === 0, pageErrors(pa).join(" | "));
    check("no errors in Bob's page", pageErrors(pb).length === 0, pageErrors(pb).join(" | "));

    /* ---------- A network without the inbox contract ---------- */
    {
      const p = await pageFor(carol);
      // The node says there is no code at the inbox's address; every other call goes to the chain.
      await p.context().route(/^https:\/\/rpc\.mainnet\.chain\.robinhood\.com\/?/, async (route) => {
        let body = null;
        try {
          body = JSON.parse(route.request().postData() || "null");
        } catch {}
        if (body?.method === "eth_getCode" && String(body.params?.[0]).toLowerCase() === INBOX)
          return route.fulfill({ status: 200, headers: { "content-type": "application/json", "access-control-allow-origin": "*" }, body: JSON.stringify({ jsonrpc: "2.0", id: body.id, result: "0x" }) });
        return route.fallback();
      });
      await p.goto(ORIGIN + "/messages/");
      await waitText(p, "[data-fact=status]", /Not deployed/);
      await connect(p);
      await waitText(p, ".msg-contract", new RegExp(NOT_DEPLOYED.replace(/\./g, "\\.")));
      check("without the contract the page says it is not deployed", (await p.textContent(".msg-contract [data-missing]")).includes(NOT_DEPLOYED));
      check(
        "without the contract there is nothing to publish, read or send",
        (await p.locator('[data-action="publish"], [data-action="take-down"], [data-action="inbox-refresh"], [data-action="sent-refresh"]').count()) === 0 &&
          (await p.locator(write).count()) === 0 &&
          (await p.textContent(".msg-write")).includes(NOT_DEPLOYED),
      );
      check("the explainer stays readable", (await p.locator(".msg-how").isVisible()) && /ML-KEM-768 \(FIPS 203\)/.test(await p.textContent(".msg-how")));
      check("no errors in the page without the contract", pageErrors(p).length === 0, pageErrors(p).join(" | "));
    }
  } catch (err) {
    failures.push(err.message);
    console.log("FAIL", err.message.split("\n")[0]);
    for (const [i, p] of pages.entries()) {
      const where = join(dir, `failure-${i}.png`);
      await p.screenshot({ path: where, fullPage: true }).catch(() => {});
      console.log("  screenshot:", where);
      if (p.errors.length) console.log("  page errors:", p.errors.join(" | "));
    }
  } finally {
    await browser?.close();
    server.kill();
    for (const who of people) await rpc("anvil_stopImpersonatingAccount", [who]).catch(() => {});
    // The test backup goes; the folder stays only when it holds failure screenshots.
    rmSync(failures.length ? join(dir, "bob-identity-backup.json") : dir, { recursive: true, force: true });
  }
  console.log(`\n${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
})();
