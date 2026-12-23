// The signer frame (dist/signer.html), end to end in Chromium:
//   npm run build && node scripts/e2e/signer.cjs
// Creates an identity key in the frame, signs a transfer and a proof after a click on Sign, checks every
// signature against the public key, opens the backup again with a wrong and then the right passphrase, signs
// once with a backup that is not kept, tests a backup (probe), makes and opens an agent key, and checks that:
//   - the page cannot read the frame's document (opaque origin) and the frame cannot reach the network;
//   - a request for another identity, an unknown kind, or a request while locked is refused;
//   - Cancel in the frame and an aborted signal both reject with code "cancelled";
//   - the frame refuses messages from an origin that is not the site's.
const { chromium } = require("playwright");
const { spawn } = require("node:child_process");
const { join } = require("node:path");

const root = join(__dirname, "..", "..");
const PORT = Number(process.env.SIGNER_PORT || 4397);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const PASS = "correct horse battery staple";
const WALLET = "0x1234567890abcdef1234567890abcdef12345678";

async function waitForServer() {
  for (let i = 0; i < 50; i++) {
    try {
      if ((await fetch(ORIGIN + "/")).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("the local server did not start");
}

(async () => {
  const server = spawn(process.execPath, [join(root, "scripts", "serve.mjs"), String(PORT)], { stdio: "ignore" });
  let browser;
  const failures = [];
  const check = (ok, what) => {
    console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
    if (!ok) failures.push(what);
  };
  try {
    await waitForServer();
    browser = await chromium.launch();
    const page = await browser.newPage();
    const errors = [];
    const outside = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("request", (r) => {
      if (r.frame() !== page.mainFrame() && !r.url().startsWith(ORIGIN + "/signer.html")) outside.push(r.url());
    });
    await page.goto(ORIGIN + "/lab/");
    await page.waitForFunction(() => window.Veriq && window.Veriq.signer);
    const frameOf = async () => {
      const h = await page.waitForSelector(".vq-signer iframe", { state: "attached" });
      return h.contentFrame();
    };
    const visible = () => page.evaluate(() => !document.querySelector(".vq-signer").hidden);

    // 1. Create an identity key.
    const created = page.evaluate((wallet) => Veriq.signer.create({ format: "identity", wallet }).then((r) => ({ ...r, file: JSON.stringify(r.file) })), WALLET);
    let f = await frameOf();
    await f.waitForSelector("#pass");
    check(await visible(), "the signer shows itself for create");
    await f.fill("#pass", PASS);
    await f.fill("#pass2", PASS + "x");
    await f.click("#go");
    check((await f.textContent("#err")).includes("do not match"), "mismatched passphrases are refused in the frame");
    await f.fill("#pass2", PASS);
    await f.click("#go");
    const id = await created;
    check(/^veriq:v1:ml-dsa-44:[0-9a-f]{64}$/.test(id.address) && id.wallet === WALLET && id.publicKey.length === 2624, "create returns the identity, wallet and public key");
    check(!(await visible()), "the signer hides once the request is done");
    check(!JSON.stringify(id).match(/secret|seed/i), "nothing named secret or seed comes back");

    // 2. The page cannot look inside.
    const peek = await page.evaluate(() => {
      try {
        return document.querySelector(".vq-signer iframe").contentDocument === null ? "blocked" : "readable";
      } catch {
        return "blocked";
      }
    });
    check(peek === "blocked", "the page cannot read the frame's document");

    // 3. Sign a transfer after a click on Sign; check the signature.
    const fields = { chainId: 4663, registry: "0x0c66a3312d3db14fbffbd2d08f1a9cd487760e5a", wallet: WALLET, identity: id.identity, asset: "0x0000000000000000000000000000000000000000", to: "0x00000000000000000000000000000000000000aa", amount: 1500000000000000000n, nonce: 3n, expiresAt: 1900000000 };
    const signing = page.evaluate(({ fields, pub }) => Veriq.signer.sign({ kind: "transfer", fields }).then((r) => Veriq.pq.verify(r.signature, r.digest, Veriq.fromHex(pub)) && Veriq.toHex(r.digest) === Veriq.toHex(Veriq.digests.transfer(fields))), { fields, pub: id.publicKey });
    await f.waitForSelector("text=Send from your wallet");
    const shown = await f.textContent("#view");
    check(shown.includes("1.5 ETH") && shown.includes("0x00000000000000000000000000000000000000aa") && shown.includes("Identity registry") && shown.includes("Robinhood Chain"), "the frame shows the amount, recipient, contract and network it signs");
    await f.click("#go");
    check(await signing, "the transfer signature verifies, over the digest the page computes");
    const verified = await page.evaluate(async ({ fields, pub }) => {
      const p = Veriq.signer.sign({ kind: "proof", fields: { chainId: 4663, registry: fields.registry, wallet: fields.wallet, identity: fields.identity, nonce: 1n, issuedAt: 1800000000, expiresAt: 1900000000 } });
      window.__p = p.then((r) => ({ ok: Veriq.pq.verify(r.signature, r.digest, Veriq.fromHex(pub)), same: Veriq.toHex(r.digest) === Veriq.toHex(Veriq.digests.proof({ chainId: 4663, registry: fields.registry, wallet: fields.wallet, identity: fields.identity, nonce: 1n, issuedAt: 1800000000, expiresAt: 1900000000 })) }));
      return true;
    }, { fields, pub: id.publicKey });
    await f.waitForSelector("text=Sign a proof that you hold this key");
    await f.click("#go");
    const proof = await page.evaluate(() => window.__p);
    check(verified && proof.ok && proof.same, "a proof signed in the frame verifies, over the digest the page computes");

    // 4. Refusals.
    const other = await page.evaluate((fields) => Veriq.signer.sign({ kind: "transfer", fields: { ...fields, identity: "0x" + "11".repeat(32) } }).then(() => "signed", (e) => e.message), fields);
    check(/different identity/.test(other), "a request for another identity is refused");
    const unknown = await page.evaluate(() => Veriq.signer.sign({ kind: "types", fields: {} }).then(() => "signed", (e) => e.message));
    check(/does not know/.test(unknown), "an unknown kind is refused");

    // 5. Cancel in the frame, and abort from the page.
    const cancelled = page.evaluate((fields) => Veriq.signer.sign({ kind: "transfer", fields }).then(() => "signed", (e) => e.code), fields);
    await f.waitForSelector("text=Send from your wallet");
    await f.click("text=Cancel");
    check((await cancelled) === "cancelled", "Cancel in the frame rejects with code cancelled");
    const aborted = await page.evaluate(async (fields) => {
      const c = new AbortController();
      const p = Veriq.signer.sign({ kind: "transfer", fields }, { signal: c.signal }).then(() => "signed", (e) => (e && e.name) || String(e));
      await new Promise((r) => setTimeout(r, 300));
      c.abort();
      return p;
    }, fields);
    check(aborted === "AbortError", "an aborted signal cancels the request");

    // 6. Lock, then a sign request is refused; open with a wrong, then the right passphrase.
    await page.evaluate(() => Veriq.signer.lock());
    const locked = await page.evaluate((fields) => Veriq.signer.sign({ kind: "transfer", fields }).then(() => "signed", (e) => e.code), fields);
    check(locked === "locked", "after lock, sign is refused with code locked");
    const opening = page.evaluate((file) => Veriq.signer.open({ format: "identity", file, keep: true }), id.file);
    await f.waitForSelector("text=Unlock your identity");
    await f.fill("#pass", "wrong passphrase here");
    await f.click("#go");
    await f.waitForFunction(() => document.querySelector("#err").textContent.length > 0);
    check((await f.textContent("#err")).includes("incorrect"), "a wrong passphrase is refused in the frame");
    await f.fill("#pass", PASS);
    await f.click("#go");
    const reopened = await opening;
    check(reopened.address === id.address && (await page.evaluate(() => Veriq.signer.unlocked)), "the right passphrase unlocks the same identity");
    await page.evaluate(() => Veriq.signer.lock());

    // 7. Sign once with a backup that is not kept (an approval), and test a backup (probe).
    const unbind = { chainId: 4663, registry: fields.registry, wallet: WALLET, identity: id.identity, next: "0x" + "22".repeat(32), nonce: 4n, expiresAt: 1900000000 };
    const once = page.evaluate(({ file, unbind }) => Veriq.signer.open({ format: "identity", file, keep: false, sign: { kind: "unbind", fields: unbind } }).then((r) => ({ ok: Veriq.pq.verify(r.signature, r.digest, Veriq.fromHex(r.publicKey)), unlocked: Veriq.signer.unlocked })), { file: id.file, unbind });
    await f.waitForSelector("text=Replace your identity on this wallet");
    await f.fill("#pass", PASS);
    await f.click("#go");
    const onceR = await once;
    check(onceR.ok && !onceR.unlocked, "a one-time signature verifies and leaves nothing unlocked");
    const stillLocked = await page.evaluate(() => Veriq.signer.status());
    check(!stillLocked.unlocked, "the frame holds no key after a one-time signature");
    const probe = page.evaluate((file) => Veriq.signer.open({ format: "identity", file, keep: false, probe: true }).then((r) => Veriq.pq.verify(r.probe.signature, r.probe.message, Veriq.fromHex(r.publicKey))), id.file);
    await f.waitForSelector("text=Open your backup to test it");
    await f.fill("#pass", PASS);
    await f.click("#go");
    check(await probe, "a backup test signs a fresh message that verifies");

    // 8. An agent key: make it, sign a post, open the file again.
    const agent = page.evaluate(() => Veriq.signer.create({ format: "agent", note: { name: "Test agent", symbol: "TEST" } }).then((r) => ({ ...r, file: JSON.stringify(r.file) })));
    await f.waitForSelector("text=Make the agent's key");
    await f.fill("#pass", PASS);
    await f.fill("#pass2", PASS);
    await f.click("#go");
    const ag = await agent;
    check(/^0x[0-9a-f]{64}$/.test(ag.identity) && JSON.parse(ag.file).type === "veriq-agent-key", "an agent key file is made in the frame");
    const post = page.evaluate((identity) => Veriq.signer.sign({ kind: "agentAct", fields: { chainId: 4663, agents: "0xa0fe331db3eb28a951b4ae850e5890b0626b20cc", agentId: 7n, identity, kind: 0, data: "Hello from the frame", nonce: 0n, expiresAt: 1900000000 } }).then((r) => r.signature.length), ag.identity);
    await f.waitForSelector("text=Publish a post");
    check((await f.textContent("#view")).includes("Hello from the frame"), "the frame shows the post text it signs");
    await f.click("#go");
    check((await post) === 2420, "the agent's post signature is 2,420 bytes");

    // 9. The inbox: the frame's own ML-KEM-768 key, its publication, a message signature, decryption.
    await page.evaluate(() => Veriq.signer.lock());
    const reopen = page.evaluate((file) => Veriq.signer.open({ format: "identity", file, keep: true }), id.file);
    await f.waitForSelector("text=Unlock your identity");
    await f.fill("#pass", PASS);
    await f.click("#go");
    await reopen;
    const kem = await page.evaluate(() => Veriq.signer.inboxKey());
    check(kem.identity === id.identity && kem.kemKey.length === 2368 && !JSON.stringify(kem).match(/secret|seed/i), "inboxKey gives the identity's ML-KEM-768 public key only");
    const again = await page.evaluate(() => Veriq.signer.inboxKey());
    check(again.kemKey === kem.kemKey, "the inbox key is the same on every request");
    const ib = await page.evaluate(() => Veriq.deployments.contracts.inbox.address);
    const keyFields = { chainId: 4663, inbox: ib, identity: id.identity, kemKey: "0x" + kem.kemKey, version: 1n, expiresAt: 1900000000 };
    const foreign = await page.evaluate((k) => Veriq.signer.sign({ kind: "inboxKey", fields: { ...k, kemKey: "0x" + "ab".repeat(1184) } }).then(() => "signed", (e) => e.message), keyFields);
    check(/did not make/.test(foreign), "the frame refuses to sign an inbox key it did not make");
    const pub = page.evaluate((k) => Veriq.signer.sign({ kind: "inboxKey", fields: k }).then((r) => Veriq.toHex(r.digest) === Veriq.toHex(Veriq.digests.inboxKey(k))), keyFields);
    await f.waitForSelector("text=Publish your inbox key");
    check((await f.textContent("#view")).includes("made in this frame"), "the frame says the inbox key is its own");
    await f.click("#go");
    check(await pub, "the inbox key publication is signed over the digest the page computes");
    const down = page.evaluate((k) => Veriq.signer.sign({ kind: "inboxKey", fields: { ...k, kemKey: "0x", version: 2n } }).then((r) => r.signature.length), keyFields);
    await f.waitForSelector("text=Take your inbox key down");
    await f.click("#go");
    check((await down) === 2420, "a take-down (empty key) is signed");
    const msgSig = page.evaluate(({ ib, identity }) => Veriq.signer.sign({ kind: "inboxMessage", fields: { chainId: 4663, inbox: ib, identity, to: "0x" + "33".repeat(32), text: "Meet at noon <b>tomorrow</b>" } }).then((r) => r.signature.length), { ib, identity: id.identity });
    await f.waitForSelector("text=Sign your message");
    check((await f.textContent("#view")).includes("Meet at noon <b>tomorrow</b>"), "the frame shows the message text, as text, before signing it");
    await f.click("#go");
    check((await msgSig) === 2420, "the message signature is 2,420 bytes");
    // A message encrypted in the page to this identity's key is decrypted in the frame; one made for another
    // recipient is not.
    const dec = await page.evaluate(
      async ({ ib, identity, kemKey }) => {
        const from = "0x00000000000000000000000000000000000000bb";
        const make = async (to) => {
          const { kemCiphertext, payload } = await Veriq.inbox.encrypt({ chainId: 4663, inbox: ib, to, version: 1n, from, kemKey: "0x" + kemKey, plaintext: Veriq.inbox.pack({ text: "private text ✓" }) });
          return { chainId: 4663, inbox: ib, version: 1n, from, kemCiphertext, payload };
        };
        return Veriq.signer.decrypt([await make(identity), await make("0x" + "44".repeat(32))]);
      },
      { ib, identity: id.identity, kemKey: kem.kemKey },
    );
    check(dec[0].text === "private text ✓" && dec[0].publicKey === null && /could not be decrypted/.test(dec[1].error || ""), "the frame decrypts a message to this identity and not one made for another");
    await page.evaluate(() => Veriq.signer.lock());
    const lockedKem = await page.evaluate(() => Veriq.signer.inboxKey().then(() => "ok", (e) => e.code));
    check(lockedKem === "locked", "after lock, inboxKey is refused with code locked");

    // 10. The frame ignores a parent on another origin.
    const evil = await browser.newPage();
    await evil.route("http://evil.invalid/", (r) => r.fulfill({ contentType: "text/html", body: `<iframe sandbox="allow-scripts" src="${ORIGIN}/signer.html"></iframe><script>window.got=[];addEventListener("message",e=>got.push(e.data));document.querySelector("iframe").onload=()=>document.querySelector("iframe").contentWindow.postMessage({v:1,id:1,op:"status"},"*")</script>` }));
    await evil.goto("http://evil.invalid/");
    await evil.waitForTimeout(1200);
    check((await evil.evaluate(() => window.got.length)) === 0, "the frame does not answer a page on another origin");
    await evil.close();

    check(outside.length === 0, `the frame made no network request${outside.length ? ": " + outside.join(", ") : ""}`);
    check(errors.length === 0, `no page errors${errors.length ? ": " + errors.join(" | ") : ""}`);
  } catch (err) {
    failures.push(err.stack || String(err));
    console.log("FAIL", err.stack || err);
  } finally {
    await browser?.close();
    server.kill();
  }
  console.log(failures.length ? `\n${failures.length} failed` : "\nAll signer checks passed.");
  process.exit(failures.length ? 1 : 0);
})();
