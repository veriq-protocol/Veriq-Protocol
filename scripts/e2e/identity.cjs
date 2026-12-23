// End-to-end test of the Identity and "Test your backup" pages against a local chain, with real ML-DSA-44 keys.
//   node scripts/dev-chain.mjs            (in another terminal; deploys every contract)
//   node build.mjs --no-privy && node scripts/e2e/identity.cjs   (the test wallet connects through the built-in dialog)
// Every passphrase is typed in the Veriq signer (the sandboxed frame), never in the page. Walks, the way a person would:
//   /identity: create an identity key in the signer, check the encrypted backup saved in IndexedDB, export it, lock,
//              cancel an unlock, refuse a wrong passphrase and unlock again, register on the chain (the key signs
//              the binding), publish a proof; in a fresh browser, restore the exported backup; in another, make a
//              new key and rotate to it (the old key's backup approves the unbind once, in the signer, then the
//              new key signs the binding); restore the new key's backup over the old one saved on the first
//              device (replace), then revoke.
//   /backup:   test a backup in the signer (a wrong passphrase is refused there, the right one passes and the page
//              verifies the test signature), an old key's backup (registered to another identity) and a Cancel.
// Every on-chain step is checked against the chain as well as the page.
const { chromium } = require("playwright");
const { spawn } = require("node:child_process");
const { mkdtempSync, readFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { chainPage, connect, LOCAL } = require("./harness.cjs");

const root = join(__dirname, "..", "..");
const PORT = Number(process.env.E2E_PORT || 4398);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const ACCOUNT = Number(process.env.E2E_ACCOUNT || 2);
const deployments = JSON.parse(readFileSync(join(root, "src", "lib", "deployments.gen.json"), "utf8"));
const REGISTRY = deployments.contracts.registry.address;
const PASS = "correct horse battery staple";
const PASS2 = "another long passphrase";
const PREFIX = "veriq:v1:ml-dsa-44:";
const dir = mkdtempSync(join(tmpdir(), "veriq-identity-e2e-"));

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
let keccak;
async function selector(sig) {
  keccak ||= (await import("@noble/hashes/sha3.js")).keccak_256;
  return Buffer.from(keccak(Buffer.from(sig))).toString("hex").slice(0, 8);
}
const word = (hex, i) => hex.slice(2 + i * 64, 2 + (i + 1) * 64);
// identityOf(wallet) on the registry: { identity: bytes32 or null, nonce, proofCount }.
async function onChain(wallet) {
  const out = await rpc("eth_call", [{ to: REGISTRY, data: "0x" + (await selector("identityOf(address)")) + wallet.slice(2).padStart(64, "0") }, "latest"]);
  const id = "0x" + word(out, 0);
  return { identity: /^0x0{64}$/.test(id) ? null : id, nonce: Number(BigInt("0x" + word(out, 2))), proofCount: Number(BigInt("0x" + word(out, 3))) };
}
const idOf = (address) => "0x" + address.slice(PREFIX.length);
async function waitForServer() {
  for (let i = 0; i < 50; i++) {
    try {
      if ((await fetch(ORIGIN + "/")).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("the local server did not start");
}

/* ---------- The page and the signer frame ---------- */
const STATUS = ".identity-preview-context [role=status]";
const status = (page) => page.locator(STATUS).textContent();
// Waits until the console's status line matches re; fails early on a message that is not the expected one.
async function waitStatus(page, re, timeout = 90000) {
  try {
    await page.waitForFunction(([s, src]) => new RegExp(src).test(document.querySelector(s)?.textContent || ""), [STATUS, re.source], { timeout });
  } catch {
    throw new Error(`status line: "${await status(page)}" (expected ${re})`);
  }
  return status(page);
}
const session = (page) => page.locator(".identity-console").getAttribute("data-session");
async function frameOf(page) {
  const h = await page.waitForSelector(".vq-signer iframe", { state: "attached" });
  return h.contentFrame();
}
const signerShown = (page) => page.evaluate(() => !!document.querySelector(".vq-signer") && !document.querySelector(".vq-signer").hidden);
const signerHidden = (page) => page.waitForFunction(() => !document.querySelector(".vq-signer") || document.querySelector(".vq-signer").hidden);
// The frame's current view: its title, then the click on its primary button (with a passphrase typed first).
async function inSigner(page, title, { pass, pass2 } = {}) {
  const f = await frameOf(page);
  await f.waitForSelector(`h1:text-is(${JSON.stringify(title)})`);
  if (pass !== undefined) await f.fill("#pass", pass);
  if (pass2 !== undefined) await f.fill("#pass2", pass2);
  await f.click("#go");
  return f;
}
const passwordFields = (page) => page.locator("input[type=password]").count();
async function savedBackup(page, wallet) {
  return page.evaluate(
    (w) =>
      new Promise((resolve, reject) => {
        const req = indexedDB.open("veriq-identity-v1", 1);
        req.onerror = () => reject(new Error("no IndexedDB"));
        req.onsuccess = () => {
          const get = req.result.transaction("encrypted-identities").objectStore("encrypted-identities").get(w);
          get.onsuccess = () => (req.result.close(), resolve(get.result ? JSON.parse(get.result) : null));
          get.onerror = () => reject(new Error("read failed"));
        };
      }),
    wallet,
  );
}
async function download(page, click) {
  const [dl] = await Promise.all([page.waitForEvent("download"), click()]);
  const path = join(dir, `${Date.now()}-${dl.suggestedFilename()}`);
  await dl.saveAs(path);
  return { path, name: dl.suggestedFilename(), data: JSON.parse(readFileSync(path, "utf8")) };
}
async function openIdentity(page) {
  await page.goto(ORIGIN + "/identity/");
  await page.waitForFunction(() => window.Veriq?.signer && window.Site?.wallet);
  if (!(await page.evaluate(() => window.Site.wallet.address))) await connect(page);
  // The saved backup and the registry are read once a wallet is connected.
  await page.waitForFunction(() => !/Reading local vault/.test(document.querySelector(".identity-onboarding")?.textContent || "x"));
}

(async () => {
  if ((await rpc("eth_getCode", [REGISTRY, "latest"])) === "0x") throw new Error(`No registry at ${REGISTRY}: start node scripts/dev-chain.mjs first.`);
  const server = spawn(process.execPath, [join(root, "scripts", "serve.mjs"), String(PORT)], { stdio: "ignore" });
  let browser;
  const pages = [];
  try {
    await waitForServer();
    browser = await chromium.launch();
    const open = async () => {
      const p = await chainPage(browser, { account: ACCOUNT });
      p.setDefaultTimeout(90000);
      pages.push(p);
      return p;
    };
    const page = await open();
    const wallet = page.account;
    if ((await onChain(wallet)).identity) throw new Error(`Wallet ${wallet} is already registered on the local chain: restart scripts/dev-chain.mjs or set E2E_ACCOUNT.`);

    /* ---------- Create ---------- */
    await openIdentity(page);
    await page.waitForSelector('[data-action="create"]');
    check("no passphrase field on the Identity page", (await passwordFields(page)) === 0);
    check("the page explains the passphrase is typed in the signer", /typed? (it )?only in the Veriq signer|in the Veriq signer/.test(await page.locator(".identity-onboarding").textContent()));
    await page.click('[data-action="create"]');
    let f = await frameOf(page);
    await f.waitForSelector("h1:text-is('Create your identity key')");
    check("the signer shows itself to create the key", await signerShown(page));
    check("the signer shows the wallet the key is for", (await f.textContent("#view")).includes(wallet));
    await f.fill("#pass", PASS);
    await f.fill("#pass2", PASS + "x");
    await f.click("#go");
    check("mismatched passphrases are refused in the signer", (await f.textContent("#err")).includes("do not match"));
    await f.fill("#pass2", PASS);
    await f.click("#go");
    await page.waitForSelector('.identity-console[data-session="unlocked"]');
    await waitStatus(page, /Identity created and saved/);
    await signerHidden(page);
    const addressA = (await page.locator(".identity-profile-main code").textContent()).trim();
    check("the console shows the new identity", /^veriq:v1:ml-dsa-44:[0-9a-f]{64}$/.test(addressA), addressA);
    check("the signer holds the key the page shows", await page.evaluate((a) => Veriq.signer.unlocked && Veriq.signer.address === a, addressA));
    check("the console says the key is unlocked in the signer", (await page.locator(".identity-console-head").textContent()).includes("Unlocked in the signer"));
    const savedA = await savedBackup(page, wallet);
    check(
      "the encrypted backup is saved in IndexedDB for this wallet",
      savedA?.version === 1 && savedA.identity.address === addressA && savedA.identity.wallet === wallet && /^[0-9a-f]{96}$/.test(savedA.ciphertext),
      JSON.stringify(savedA)?.slice(0, 120),
    );
    check("nothing named seed or secret key is saved", !/seed|secret/i.test(JSON.stringify(savedA)));
    check("the public-key matrix shows the key's first bytes", (await page.locator(".identity-matrix button").count()) === 256);

    /* ---------- Export ---------- */
    check("registering waits for an exported backup", await page.locator('.identity-commitment [data-action="prepare"]').isDisabled());
    const exportA = await download(page, () => page.click('.identity-recovery [data-action="export"]'));
    check("the exported file is the saved encrypted backup", JSON.stringify(exportA.data) === JSON.stringify(savedA) && /-identity-[0-9a-f]{8}-v1\.json$/.test(exportA.name), exportA.name);
    await waitStatus(page, /Encrypted backup downloaded/);
    check("once exported, registering is offered", await page.locator('.identity-commitment [data-action="prepare"]').isEnabled());

    /* ---------- Lock, cancel, wrong passphrase, unlock ---------- */
    await page.click('[data-action="lock"]');
    await page.waitForSelector('.identity-console[data-session="locked"]');
    check("Lock now locks the key in the signer", !(await page.evaluate(() => Veriq.signer.unlocked)) && !(await page.evaluate(() => Veriq.signer.status())).unlocked);
    check("the locked console offers Unlock in the signer", (await page.locator('[data-action="unlock"]').textContent()).includes("Unlock in the signer"));
    await page.click('[data-action="unlock"]');
    f = await frameOf(page);
    await f.waitForSelector("h1:text-is('Unlock your identity')");
    await f.click("text=Cancel");
    await waitStatus(page, /Cancelled in the Veriq signer/);
    check("Cancel in the signer goes back quietly, still locked", (await session(page)) === "locked" && (await signerHidden(page), true));
    await page.click('[data-action="unlock"]');
    f = await frameOf(page);
    await f.waitForSelector("h1:text-is('Unlock your identity')");
    await f.fill("#pass", "not the right passphrase");
    await f.click("#go");
    await f.waitForFunction(() => document.querySelector("#err")?.textContent.length > 0);
    check("a wrong passphrase is refused in the signer", (await f.textContent("#err")).includes("incorrect"));
    check("the page stays locked while the signer waits", (await session(page)) === "locked");
    await f.fill("#pass", PASS);
    await f.click("#go");
    await page.waitForSelector('.identity-console[data-session="unlocked"]');
    await waitStatus(page, /Identity unlocked in the Veriq signer/);
    check("the right passphrase unlocks the same identity", (await page.locator(".identity-profile-main code").textContent()).trim() === addressA);

    /* ---------- Register ---------- */
    await page.waitForSelector('.identity-commitment [data-action="prepare"]:not([disabled])');
    await page.click('.identity-commitment [data-action="prepare"]');
    f = await frameOf(page);
    await f.waitForSelector("h1:text-is('Link your identity to this wallet')");
    check("the page asks to confirm in the signer", /Confirm the link in the Veriq signer/.test(await status(page)));
    const linkView = await f.textContent("#view");
    check("the signer shows the wallet, the registry and the network it signs for", linkView.includes(wallet) && linkView.includes("Identity registry") && linkView.includes("Robinhood Chain"));
    await f.click("#go");
    await waitStatus(page, /^Registered\./);
    let rec = await onChain(wallet);
    check("the registry links the wallet to the new identity", rec.identity === idOf(addressA), rec.identity);
    check("the page shows the registration", (await page.locator(".identity-commitment .identity-pane-head").textContent()).includes("Registered"));

    /* ---------- Proof ---------- */
    // Proofs stay with the wallet across registrations, so count from what is there now.
    const proofsBefore = rec.proofCount;
    await page.click('[data-action="prove"]');
    f = await frameOf(page);
    await f.waitForSelector("h1:text-is('Sign a proof that you hold this key')");
    await f.click("#go");
    const proofStatus = await waitStatus(page, /Proof #\d+ published and verified by the contract/);
    rec = await onChain(wallet);
    check("the proof is on the chain", rec.proofCount === proofsBefore + 1, `${proofsBefore} then ${rec.proofCount}`);
    check("the proof log lists it", (await page.locator(".identity-proof-list li").count()) === Math.min(20, rec.proofCount) && proofStatus.includes(`#${rec.nonce - 1}`));
    const proof = await download(page, () => page.click('[data-action="download-proof"]'));
    check("the proof file carries the signature and the public key", proof.data.identity === addressA && proof.data.signature.length === 4840 && proof.data.publicKey === savedA.identity.publicKey, proofStatus);
    await page.click("#verify-proof summary");
    await page.fill("#verify-proof textarea", JSON.stringify(proof.data));
    await page.click('#verify-proof button[type="submit"]');
    await page.waitForFunction(() => /published on-chain|Invalid|not/.test(document.querySelector("#verify-proof .identity-feedback").textContent));
    check("the proof verifies on the page and on-chain", /Signature valid .* published on-chain/.test(await page.locator("#verify-proof .identity-feedback").textContent()));

    /* ---------- Restore in a fresh browser ---------- */
    const page2 = await open();
    await openIdentity(page2);
    await page2.waitForSelector(".identity-onboarding form input[name=backup]");
    check("a fresh browser for a registered wallet offers Restore first", (await page2.locator(".identity-onboarding h2").textContent()).includes("Restore your registered identity"));
    check("no passphrase field in the restore form", (await passwordFields(page2)) === 0);
    await page2.setInputFiles(".identity-onboarding form input[name=backup]", exportA.path);
    await page2.click('.identity-onboarding form button[type="submit"]');
    await inSigner(page2, "Unlock your identity", { pass: PASS });
    await page2.waitForSelector('.identity-console[data-session="unlocked"]');
    await waitStatus(page2, /Backup restored and saved/);
    check("the backup restores the same identity", (await page2.locator(".identity-profile-main code").textContent()).trim() === addressA);
    const saved2 = await savedBackup(page2, wallet);
    check("the restored backup is saved in the fresh browser", JSON.stringify(saved2) === JSON.stringify(savedA));
    check(
      "the restored key is the registered one",
      await page2
        .waitForFunction(() => document.querySelector(".identity-commitment .identity-pane-head")?.textContent.includes("Registered"), null, { timeout: 30000 })
        .then(() => true, () => false),
    );

    /* ---------- Rotate to a new key ---------- */
    const page3 = await open();
    await openIdentity(page3);
    await page3.waitForSelector(".identity-onboarding form input[name=backup]");
    await page3.click("summary:text-is('Create a new key instead')");
    await page3.click('.identity-onboarding [data-action="create"]');
    await inSigner(page3, "Create your identity key", { pass: PASS2, pass2: PASS2 });
    await page3.waitForSelector('.identity-console[data-session="unlocked"]');
    const addressB = (await page3.locator(".identity-profile-main code").textContent()).trim();
    check("a second key is made for the same wallet", /^veriq:v1:ml-dsa-44:/.test(addressB) && addressB !== addressA);
    await page3.waitForSelector('form[data-form="rotate"] input[name=backup]');
    check("the new key is offered to replace the registered one, with no passphrase field", (await passwordFields(page3)) === 0);
    const exportB = await download(page3, () => page3.click('.identity-recovery [data-action="export"]'));
    check("the new key's backup exports", exportB.data.identity.address === addressB);
    await page3.setInputFiles('form[data-form="rotate"] input[name=backup]', exportA.path);
    await page3.click('form[data-form="rotate"] button[type="submit"]');
    f = await frameOf(page3);
    await f.waitForSelector("h1:text-is('Replace your identity on this wallet')");
    const approveView = await f.textContent("#view");
    check("the signer shows the old key's approval: the new identity and the registry", approveView.includes(idOf(addressB)) && approveView.includes("Identity registry"));
    check("the page asks to approve with the registered key in the signer", /Approve with the registered key in the Veriq signer/.test(await status(page3)));
    await f.fill("#pass", PASS2);
    await f.click("#go");
    await f.waitForFunction(() => document.querySelector("#err")?.textContent.length > 0);
    check("the old backup refuses the new key's passphrase", (await f.textContent("#err")).includes("incorrect"));
    await f.fill("#pass", PASS);
    await f.click("#go");
    await f.waitForSelector("h1:text-is('Link your identity to this wallet')");
    check("then the new key signs the binding", /Confirm the new link in the Veriq signer/.test(await status(page3)));
    check("the old key was not kept in the signer", await page3.evaluate((b) => Veriq.signer.address === b, addressB));
    await f.click("#go");
    await waitStatus(page3, /^Replaced\./);
    rec = await onChain(wallet);
    check("the registry now points to the new identity", rec.identity === idOf(addressB), rec.identity);
    check("the page shows the new key registered", (await page3.locator(".identity-commitment .identity-pane-head").textContent()).includes("Registered"));

    /* ---------- Test your backup ---------- */
    const page4 = await open();
    await page4.goto(ORIGIN + "/backup/");
    await page4.waitForFunction(() => window.Veriq?.signer);
    check("no passphrase field on the backup page", (await passwordFields(page4)) === 0);
    await page4.setInputFiles('[data-backup="file"]', exportB.path);
    await page4.waitForSelector('[data-step="format"][data-state="done"]');
    await page4.click('[data-backup="test"]');
    f = await frameOf(page4);
    await f.waitForSelector("h1:text-is('Open your backup to test it')");
    await f.fill("#pass", "a wrong passphrase");
    await f.click("#go");
    await f.waitForFunction(() => document.querySelector("#err")?.textContent.length > 0);
    check("the backup test refuses a wrong passphrase in the signer", (await f.textContent("#err")).includes("incorrect"));
    check("the page waits on step 2 while the signer refuses", (await page4.getAttribute('[data-step="open"]', "data-state")) === "busy");
    await f.fill("#pass", PASS2);
    await f.click("#go");
    await page4.waitForFunction(() => !document.querySelector('[data-backup="summary"]').hidden);
    const states = await page4.$$eval("[data-step]", (els) => Object.fromEntries(els.map((e) => [e.dataset.step, e.dataset.state])));
    check("the right passphrase passes all four backup checks", ["format", "open", "key", "sign"].every((k) => states[k] === "done"), JSON.stringify(states));
    check("the backup is the identity registered to the wallet", states.registry === "done", JSON.stringify(states));
    check("the summary says the backup works", (await page4.locator('[data-backup="summary"]').getAttribute("data-state")) === "ok" && /This backup works/.test(await page4.locator('[data-backup="summary"]').textContent()));
    check("the test signature is over a message the signer chose", /backup test [0-9a-f]+/.test(await page4.locator('[data-step="sign"]').textContent()));
    check("the signer wiped the tested key", !(await page4.evaluate(() => Veriq.signer.status())).unlocked);
    // The old key's backup: it opens, but the wallet is registered with the new identity now.
    await page4.setInputFiles('[data-backup="file"]', exportA.path);
    await page4.waitForFunction(() => document.querySelector('[data-step="format"]')?.dataset.state === "done" && document.querySelector('[data-step="open"]')?.dataset.state === "todo");
    await page4.click('[data-backup="test"]');
    await inSigner(page4, "Open your backup to test it", { pass: PASS });
    await page4.waitForFunction(() => !document.querySelector('[data-backup="summary"]').hidden);
    check("an earlier key's backup opens but is flagged as not the registered key", (await page4.locator('[data-backup="summary"]').getAttribute("data-state")) === "warn");
    // Cancel in the signer: the page goes back quietly.
    await page4.click('[data-backup="test"]');
    f = await frameOf(page4);
    await f.waitForSelector("h1:text-is('Open your backup to test it')");
    await f.click("text=Cancel");
    await page4.waitForFunction(() => /Cancelled in the Veriq signer/.test(document.querySelector('[data-backup="message"]').textContent));
    check("Cancel in the signer stops the test quietly", (await page4.getAttribute('[data-backup="message"]', "data-error")) === "false" && (await page4.getAttribute('[data-step="open"]', "data-state")) === "todo");

    /* ---------- Replace the saved key with a restored backup, then revoke ---------- */
    await openIdentity(page);
    await page.waitForSelector('.identity-onboarding input[name="replace"]');
    check("the first browser sees the wallet registered with a different key", /registered with a different key/.test(await page.locator(".identity-onboarding").textContent()));
    await page.setInputFiles(".identity-onboarding form input[name=backup]", exportB.path);
    await page.check('.identity-onboarding input[name="replace"]');
    await page.click('.identity-onboarding form button[type="submit"]');
    await inSigner(page, "Unlock your identity", { pass: PASS2 });
    await waitStatus(page, /Backup restored\. It replaced the identity/);
    check("the restored backup replaced the saved one", (await savedBackup(page, wallet))?.identity.address === addressB);
    await page.waitForFunction(() => document.querySelector(".identity-commitment .identity-pane-head")?.textContent.includes("Registered"));
    await page.click("summary:text-is('Remove this registration')");
    await page.click('[data-action="revoke"]');
    f = await frameOf(page);
    await f.waitForSelector("h1:text-is('Revoke your identity from this wallet')");
    check("the page asks to confirm the revocation in the signer", /Confirm the revocation in the Veriq signer/.test(await status(page)));
    await f.click("#go");
    await waitStatus(page, /^Registration removed/);
    rec = await onChain(wallet);
    check("the registry no longer links the wallet", rec.identity === null, String(rec.identity));
    check("the page shows the key as not registered", (await page.locator(".identity-commitment .identity-pane-head").textContent()).includes("Not registered"));

    // The signer frame logs one line each time it opens: it focuses its first field before its dialog is shown,
    // which Chrome refuses in a sandboxed frame without user activation (src/lib/core.js and signer.js).
    const known = /Permissions policy violation: focus-without-user-activation/;
    for (const p of pages) {
      const errors = p.errors.filter((e) => !known.test(e));
      check(`no page errors in ${new URL(p.url()).pathname}`, errors.length === 0, errors.join(" | "));
    }
  } catch (err) {
    const text = String(err.stack || err).split("\n").slice(0, 4).join("\n").slice(0, 1200);
    failures.push(text);
    console.log("FAIL", text);
  } finally {
    await browser?.close();
    server.kill();
  }
  console.log(failures.length ? `\n${failures.length} failed, ${passed} passed` : `\nAll ${passed} identity checks passed.`);
  process.exit(failures.length ? 1 : 0);
})();
