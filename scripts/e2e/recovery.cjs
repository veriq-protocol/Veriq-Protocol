// End-to-end test of the Recovery vault page (/recovery) against a local chain, with real ML-DSA-44 keys and
// signatures made in the Veriq signer frame (dist/signer.html), never in the page, and checked on-chain by the real
// ML-DSA-44 verifier.
//   node build.mjs --no-privy && node scripts/e2e/recovery.cjs
// The test starts its own chain (scripts/dev-chain.mjs on RECOVERY_CHAIN_PORT, default 8671; ANVIL names the anvil
// binary) and a static server for dist/ (E2E_PORT, default 4671), and stops both at the end. With LOCAL_RPC set, it
// uses that chain instead (it must have every contract deployed, as dev-chain.mjs does).
// Through the page, the way people would use it:
//   - make a key file (downloaded) and a paper key (its groups read inside the frame and two typed back) in the
//     frame, and a second key file; open a vault with the three identities; the vault id matches the contract's;
//   - deposit ETH, $VERIQ (a test token at the project token's address) and another ERC-20 with 6 decimals;
//   - move ETH with the key file and the paper key in one browser (a wrong passphrase and a mistyped paper key are
//     refused in the frame first); Cancel in the frame leaves no error; recipients the contract refuses (zero
//     address, the recovery contract, the token's own contract) are refused before anything is signed;
//   - a request signed by one key, shared as a file, opened in a second browser with another wallet, signed there
//     with the third key and sent; a request made before another action is flagged as stale when opened;
//   - replace a key with two signatures (keysOf changes, the vault id does not), then move funds with the new key,
//     an identity saved in the browser;
//   - the page says when the contract is not deployed; no page errors; no horizontal overflow at 360px.
// Every on-chain effect is read back from the chain. Prints "N passed, M failed".
const { chromium } = require("playwright");
const { spawn } = require("node:child_process");
const { readFileSync, writeFileSync, mkdtempSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const solc = require("solc");

const root = join(__dirname, "..", "..");
const CHAIN_PORT = Number(process.env.RECOVERY_CHAIN_PORT || 8671);
const OWN_CHAIN = !process.env.LOCAL_RPC;
if (OWN_CHAIN) process.env.LOCAL_RPC = `http://127.0.0.1:${CHAIN_PORT}`;
const { chainPage, connect, LOCAL } = require("./harness.cjs");

const PORT = Number(process.env.E2E_PORT || 4671);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const config = JSON.parse(readFileSync(join(root, "site.config.json"), "utf8"));
const deployments = JSON.parse(readFileSync(join(root, "src", "lib", "deployments.gen.json"), "utf8"));
const RECOVERY = deployments.contracts.recovery.address.toLowerCase();
const VERIQ = String(config.ca).toLowerCase();
const ETH = "0x0000000000000000000000000000000000000000";
const PASS_A = "correct horse battery staple";
const PASS_C = "another long passphrase here";
const PASS_D = "the saved identity passphrase";
const E18 = 10n ** 18n;
const dir = mkdtempSync(join(tmpdir(), "veriq-recovery-e2e-"));
// Chromium logs this when the signer frame moves focus to its first field without a user activation of its own.
const FRAME_FOCUS = /focus-without-user-activation/;
const pageErrors = (p) => p.errors.filter((e) => !FRAME_FOCUS.test(e));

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
async function selector(sig) {
  keccak ||= (await import("@noble/hashes/sha3.js")).keccak_256;
  return Buffer.from(keccak(Buffer.from(sig))).toString("hex").slice(0, 8);
}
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
const keysOf = async (vault) => words(await call(RECOVERY, "keysOf(bytes32)", vault)).map((w) => "0x" + w);
const balanceOf = async (vault, asset) => BigInt(await call(RECOVERY, "balanceOf(bytes32,address)", vault, asset));
const nonceOf = async (vault) => BigInt(await call(RECOVERY, "nonceOf(bytes32)", vault));
const tokenBalance = async (token, owner) => BigInt(await call(token, "balanceOf(address)", owner));
const ethBalance = async (owner) => BigInt(await rpc("eth_getBalance", [owner, "latest"]));
const randomAddress = () => "0x" + [...crypto.getRandomValues(new Uint8Array(20))].map((b) => b.toString(16).padStart(2, "0")).join("");

// Two small ERC-20s: TestVeriq goes at the project token's address with anvil_setCode; SixToken is deployed normally.
const TOKENS = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
abstract contract Base {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    function mint(address to, uint256 amount) external { balanceOf[to] += amount; }
    function approve(address spender, uint256 amount) external returns (bool) { allowance[msg.sender][spender] = amount; return true; }
    function transfer(address to, uint256 amount) external returns (bool) { balanceOf[msg.sender] -= amount; balanceOf[to] += amount; return true; }
    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        allowance[from][msg.sender] -= amount; balanceOf[from] -= amount; balanceOf[to] += amount; return true;
    }
}
contract TestVeriq is Base {
    function name() external pure returns (string memory) { return "Veriq"; }
    function symbol() external pure returns (string memory) { return "VERIQ"; }
    function decimals() external pure returns (uint8) { return 18; }
}
contract SixToken is Base {
    function name() external pure returns (string memory) { return "Six Test Dollar"; }
    function symbol() external pure returns (string memory) { return "TSIX"; }
    function decimals() external pure returns (uint8) { return 6; }
}`;
function compileTokens() {
  const input = { language: "Solidity", sources: { "T.sol": { content: TOKENS } }, settings: { optimizer: { enabled: true, runs: 200 }, outputSelection: { "*": { "*": ["evm.bytecode.object", "evm.deployedBytecode.object"] } } } };
  const out = JSON.parse(solc.compile(JSON.stringify(input)));
  const errs = (out.errors || []).filter((e) => e.severity === "error");
  if (errs.length) throw new Error(errs.map((e) => e.formattedMessage).join("\n"));
  const c = out.contracts["T.sol"];
  return { veriqRuntime: "0x" + c.TestVeriq.evm.deployedBytecode.object, six: "0x" + c.SixToken.evm.bytecode.object };
}

function startChain() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(root, "scripts", "dev-chain.mjs"), "--port", String(CHAIN_PORT)], { stdio: ["ignore", "pipe", "pipe"], env: process.env });
    let out = "";
    const timer = setTimeout(() => reject(new Error(`the local chain did not start:\n${out}`)), 90000);
    const onData = (d) => {
      out += d;
      if (/Local \d+ chain on/.test(out)) {
        clearTimeout(timer);
        resolve(child);
      }
    };
    child.stdout.setEncoding("utf8").on("data", onData);
    child.stderr.setEncoding("utf8").on("data", (d) => (out += d));
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`the local chain stopped (exit ${code}):\n${out}`));
    });
  });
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
const signerFrame = async (page) => (await page.waitForSelector(".vq-signer iframe", { state: "attached" })).contentFrame();
const signerShown = (page) => page.evaluate(() => !!document.querySelector(".vq-signer") && !document.querySelector(".vq-signer").hidden);
async function waitText(page, sel, re, timeout = 120000) {
  await page.waitForFunction(([s, src]) => new RegExp(src).test(document.querySelector(s)?.textContent || ""), [sel, re.source], { timeout });
  return page.locator(sel).first().textContent();
}
const text = (page, sel) => page.evaluate((s) => document.querySelector(s)?.textContent || "", sel);
const visible = (page, sel) => page.evaluate((s) => {
  const el = document.querySelector(s);
  return !!el && !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
}, sel);
// Waits for a flow area to show a result or an error; throws with the page's error.
async function flowResult(page, sel, re, timeout = 180000) {
  await page.waitForFunction(
    ([s, src]) => {
      const f = document.querySelector(s);
      return !!f && (new RegExp(src).test(f.querySelector(".rc-result")?.textContent || "") || !!f.querySelector(".rc-error"));
    },
    [sel, re.source],
    { timeout },
  );
  const { err, result } = await page.evaluate((s) => ({ err: document.querySelector(`${s} .rc-error`)?.textContent, result: document.querySelector(`${s} .rc-result`)?.textContent }), sel);
  if (err) throw new Error(`${sel}: ${err}`);
  return result;
}
async function download(page, click) {
  const [dl] = await Promise.all([page.waitForEvent("download", { timeout: 60000 }), click()]);
  const path = join(dir, `${Date.now()}-${dl.suggestedFilename()}`);
  await dl.saveAs(path);
  return { path, name: dl.suggestedFilename(), text: readFileSync(path, "utf8") };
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
const reqCount = (page) => text(page, '[data-rc="req-count"]');
// Signs the page's current request with a key, in the frame. source: "file" (path), "paper" (key index + text) or "saved".
async function signWith(page, { source, path, index, paper, pass, wrong }) {
  await page.check(`[data-rc="sign-box"] input[name="source"][value="${source}"]`);
  if (source === "file") await page.setInputFiles("#rc-sign-file", path);
  if (source === "paper") await page.check(`[data-rc="src-paper"] input[name="paperIndex"][value="${index}"]`);
  await page.click('[data-action="sign"]');
  const f = await signerFrame(page);
  await f.waitForSelector("#pass", { timeout: 60000 });
  await page.waitForFunction(() => !document.querySelector(".vq-signer").hidden);
  let wrongError = "";
  if (wrong) {
    await f.fill("#pass", wrong);
    await f.click("#go");
    await f.waitForFunction(() => document.querySelector("#err")?.textContent.length > 0, null, { timeout: 60000 });
    wrongError = await f.textContent("#err");
  }
  const view = await f.textContent("#view");
  await f.fill("#pass", source === "paper" ? paper : pass);
  await f.click("#go");
  await page.waitForFunction(() => document.querySelector(".vq-signer").hidden, null, { timeout: 60000 });
  return { view, wrongError };
}
async function noOverflow(page, width = 360) {
  await page.setViewportSize({ width, height: 800 });
  await page.waitForTimeout(400);
  const w = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, win: window.innerWidth }));
  return { ok: w.doc <= w.win + 1, detail: `${w.doc}px wide on a ${w.win}px screen` };
}

(async () => {
  // A static check: the page script holds no passphrase field, decrypts nothing and signs nothing itself.
  const source = readFileSync(join(root, "public", "js", "recovery.js"), "utf8");
  const html = readFileSync(join(root, "src", "pages", "recovery.html"), "utf8");
  check(
    "recovery.js and recovery.html have no passphrase field, decryption, key generation or signing of their own",
    !/type="password"|crypto\.subtle|pq\.sign\(|pq\.keygen\(|secretKey|PBKDF2|\.decrypt\(|\.encrypt\(|paperKey\./.test(source) && !/type="password"/.test(html),
  );

  let chain = null;
  if (OWN_CHAIN) chain = await startChain();
  const server = spawn(process.execPath, [join(root, "scripts", "serve.mjs"), String(PORT)], { stdio: "ignore" });
  let browser;
  let page;
  let page2;
  try {
    if ((await rpc("eth_getCode", [RECOVERY, "latest"])) === "0x") throw new Error(`No recovery contract on ${LOCAL}.`);
    await waitForServer();
    browser = await chromium.launch();
    const accounts = (await rpc("eth_accounts")).map((a) => a.toLowerCase());
    const [deployer, me, other] = accounts;
    const { veriqRuntime, six } = compileTokens();
    await rpc("anvil_setCode", [VERIQ, veriqRuntime]);
    const SIX = (await send(deployer, null, six)).contractAddress.toLowerCase();
    await send(deployer, VERIQ, "0x" + (await selector("mint(address,uint256)")) + word(me) + word(1000n * E18));
    await send(deployer, SIX, "0x" + (await selector("mint(address,uint256)")) + word(me) + word(1000n * 10n ** 6n));

    page = await chainPage(browser, { account: 1 });
    page.setDefaultTimeout(120000);
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: ORIGIN });

    /* ---------- An identity saved in this browser (as the Identity page leaves it), used later as a new key ---------- */
    await page.goto(ORIGIN + "/lab/");
    await page.waitForFunction(() => window.Veriq && window.Veriq.identityBackup);
    const D = await page.evaluate(
      async ({ pass, wallet }) => {
        const V = window.Veriq;
        const seed = V.randomSeed();
        const keys = V.pq.keygen(seed);
        const address = V.identityAddress(keys.publicKey);
        const backup = await V.identityBackup.encrypt({ address, publicKey: V.toHex(keys.publicKey), wallet, createdAt: new Date().toISOString() }, seed, pass);
        seed.fill(0);
        keys.secretKey.fill(0);
        return { id: V.identityId(address), backup: JSON.stringify(backup) };
      },
      { pass: PASS_D, wallet: randomAddress() },
    );
    await saveBackup(page, "0x" + "d".repeat(40), D.backup);

    /* ---------- The page ---------- */
    await page.goto(ORIGIN + "/recovery/");
    await waitText(page, '[data-rc="chip"]', /Live/);
    check("the contract status reads Live, with no owner or admin key", /No owner, no admin key/.test(await text(page, '[data-rc="contract"]')));
    check("the page has no passphrase field", (await page.locator("main input[type=password]").count()) === 0);
    await connect(page);

    /* ---------- Make a key file ---------- */
    await page.click('[data-action="make-file"]');
    let f = await signerFrame(page);
    await f.waitForSelector("text=Make a recovery key file");
    await f.fill("#pass", PASS_A);
    await f.fill("#pass2", PASS_A);
    const fileA = await download(page, () => f.click("#go"));
    const keyA = JSON.parse(fileA.text);
    await waitText(page, '[data-rc="made"]', /Key file/);
    check("a key file is made in the frame and downloaded", keyA.type === "veriq-recovery-key" && /^0x[0-9a-f]{64}$/.test(keyA.identity) && fileA.name === `veriq-recovery-key-${keyA.identity.slice(2, 10)}.json`, fileA.name);
    check("the page shows the key file's identity with Copy", (await text(page, '[data-rc="made"] li:first-child')).includes(keyA.identity) && (await page.locator(`[data-rc="made"] [data-copy-text="${keyA.identity}"]`).count()) === 1);
    check("the page says the key file is never sent to anyone", /Never send either to anyone/.test(await text(page, '[data-rc="make-note"]')));

    /* ---------- Make a paper key: read the groups in the frame, type two back ---------- */
    await page.click('[data-action="make-paper"]');
    f = await signerFrame(page);
    await f.waitForSelector("text=Write down your paper key");
    const groups = await f.$$eval("ol.paper li", (li) => li.map((x) => x.textContent.trim()));
    check("the frame shows 14 groups of 4 characters", groups.length === 14 && groups.every((g) => /^[0-9A-Z]{4}$/.test(g)), groups.join("-"));
    check("the page never sees the paper key", !(await page.evaluate((g) => document.body.innerText.includes(g), groups.join("-"))));
    await f.click("#go");
    await f.waitForSelector("text=Check what you wrote");
    const [g0, g1] = (/Type groups (\d+) and (\d+)/.exec(await f.textContent("#view")) || []).slice(1).map(Number);
    await f.fill("#g0", groups[g0 - 1]);
    await f.fill("#g1", groups[g1 - 1] === "0000" ? "1111" : "0000");
    await f.click("#go");
    await f.waitForFunction(() => /does not match/.test(document.querySelector("#err")?.textContent || ""));
    check("a group typed back wrong is refused in the frame", true);
    await f.fill("#g1", groups[g1 - 1]);
    await f.click("#go");
    await waitText(page, '[data-rc="made"] li:first-child', /Paper key/);
    const paperB = groups.join("-");
    const idB = await page.evaluate(() => document.querySelector('[data-rc="made"] li:first-child .rc-id').textContent.trim());
    check("the paper key's identity is shown once its groups check out", /^0x[0-9a-f]{64}$/.test(idB));

    /* ---------- A second key file, for the second browser ---------- */
    await page.click('[data-action="make-file"]');
    f = await signerFrame(page);
    await f.waitForSelector("text=Make a recovery key file");
    await f.fill("#pass", PASS_C);
    await f.fill("#pass2", PASS_C);
    const fileC = await download(page, () => f.click("#go"));
    const keyC = JSON.parse(fileC.text);
    await waitText(page, '[data-rc="made"] li:first-child', new RegExp(keyC.identity.slice(2, 20)));

    /* ---------- Open a vault ---------- */
    check("an identity saved in this browser can fill Key 1", await visible(page, '[data-rc="saved-fill"]'));
    await page.selectOption("#rc-saved", D.id);
    check("choosing it fills Key 1 with its identity", (await page.inputValue("#rc-k0")) === D.id);
    await page.fill("#rc-k0", "");
    await page.fill("#rc-k1", "0x1234");
    await waitText(page, '[data-rc="open-check"]', /Key 2: use 0x followed by 64/);
    check("a malformed identity is refused", true);
    await page.fill("#rc-k1", "");
    // "Use in a new vault" fills the next empty field: key file A, paper key B, key file C.
    for (const id of [keyA.identity, idB, keyC.identity]) await page.click(`[data-rc="made"] li:has(code:text-is("${id}")) [data-action="use-key"]`);
    check("Use in a new vault fills the three fields", (await page.inputValue("#rc-k0")) === keyA.identity && (await page.inputValue("#rc-k1")) === idB && (await page.inputValue("#rc-k2")) === keyC.identity);
    await waitText(page, '[data-rc="open-check"]', /Not open yet/);
    const VAULT = (await page.evaluate(() => document.querySelector('[data-rc="open-check"] .rc-id').textContent.trim())).toLowerCase();
    const fromContract = "0x" + words(await call(RECOVERY, "vaultId(bytes32,bytes32,bytes32)", keyA.identity, idB, keyC.identity))[0];
    check("the vault id shown is the contract's vaultId", VAULT === fromContract, `${VAULT} vs ${fromContract}`);
    await page.click('[data-rc="open-go"]');
    const opened = await flowResult(page, '[data-rc="open-flow"]', /Vault opened/);
    check("the page reports the vault opened, with the transaction", /Vault opened/.test(opened) && (await page.locator('[data-rc="open-flow"] a[href*="/tx/0x"]').count()) === 1);
    const keys0 = await keysOf(VAULT);
    check("on-chain, keysOf holds the three identities in ascending order", JSON.stringify(keys0) === JSON.stringify([keyA.identity, idB, keyC.identity].sort()));
    await waitText(page, '[data-rc="open-check"]', /already open/);
    check("the same three identities now read as already open", /already open/.test(await text(page, '[data-rc="open-check"]')) && (await page.locator('[data-rc="open-go"]').isDisabled()));
    await waitText(page, '[data-rc="vault-info"]', /Action count/);
    const info = await text(page, '[data-rc="vault-info"]');
    check("the vault shows its three keys in contract order and its action count", keys0.every((k, i) => info.includes(`Key ${i + 1}${k}`)) && /Action count0/.test(info), info.slice(0, 400));
    const iA = keys0.indexOf(keyA.identity);
    const iB = keys0.indexOf(idB);
    const iC = keys0.indexOf(keyC.identity);

    /* ---------- Deposits ---------- */
    const dep = 'form[data-form="deposit"]';
    await page.fill(`${dep} input[name=amount]`, "2");
    await page.click('[data-rc="dep-go"]');
    check("the ETH deposit completes on the page", /Deposited 2 ETH/.test(await flowResult(page, '[data-rc="dep-flow"]', /Deposited/)));
    await page.check(`${dep} input[name=asset][value=veriq]`);
    await page.fill(`${dep} input[name=amount]`, "100");
    await page.click('[data-rc="dep-go"]');
    check("the $VERIQ deposit (approve, then deposit) completes on the page", /Deposited 100 \$VERIQ/.test(await flowResult(page, '[data-rc="dep-flow"]', /Deposited 100/)));
    await page.fill("#rc-token", SIX);
    await waitText(page, '[data-rc="token-note"]', /TSIX.*6 decimals/);
    await page.check(`${dep} input[name=asset][value=token]`);
    await page.fill(`${dep} input[name=amount]`, "250");
    await page.click('[data-rc="dep-go"]');
    check("the other token's deposit completes on the page", /Deposited 250 TSIX/.test(await flowResult(page, '[data-rc="dep-flow"]', /Deposited 250/)));
    check("on-chain, the vault holds 2 ETH, 100 $VERIQ and 250 TSIX", (await balanceOf(VAULT, ETH)) === 2n * E18 && (await balanceOf(VAULT, VERIQ)) === 100n * E18 && (await balanceOf(VAULT, SIX)) === 250n * 10n ** 6n);
    await waitText(page, '[data-rc="vault-info"]', /250 TSIX/);
    check("the vault shows the three balances", /2 ETH/.test(await text(page, '[data-rc="vault-info"]')) && /100 \$VERIQ/.test(await text(page, '[data-rc="vault-info"]')));

    /* ---------- Recipients the contract refuses: refused before anything is signed ---------- */
    const wd = 'form[data-form="withdraw"]';
    {
      const nonce = await nonceOf(VAULT);
      const refuse = async (asset, to, re, label) => {
        await page.check(`${wd} input[name=asset][value=${asset}]`);
        await page.fill(`${wd} input[name=to]`, to);
        await page.fill(`${wd} input[name=amount]`, "1");
        await page.click('[data-rc="wd-go"]');
        await waitText(page, '[data-rc="wd-error"]', re, 10000).catch(() => "");
        const err = await text(page, '[data-rc="wd-error"]');
        check(`${label} is refused before signing`, re.test(err) && !(await visible(page, "#request")) && !(await signerShown(page)), err);
      };
      await refuse("eth", ETH, /zero address/, "the zero address");
      await refuse("eth", RECOVERY, /not to the recovery contract itself/, "the recovery contract");
      await refuse("token", SIX, /token’s own contract/, "the token's own contract (for that token)");
      check("nothing was signed or sent for the refused recipients", (await nonceOf(VAULT)) === nonce);
    }

    /* ---------- Move ETH with the key file and the paper key, in one browser ---------- */
    const R1 = randomAddress();
    {
      await page.check(`${wd} input[name=asset][value=eth]`);
      await page.fill(`${wd} input[name=to]`, R1);
      await page.fill(`${wd} input[name=amount]`, "0.5");
      await page.click('[data-rc="wd-go"]');
      await page.waitForSelector("#request:not([hidden])");
      check("the request starts at 0 of 2 signatures", (await reqCount(page)) === "0 of 2 signatures");
      const a = await signWith(page, { source: "file", path: fileA.path, pass: PASS_A, wrong: "not the right passphrase" });
      check("a wrong key file passphrase shows the frame's error", /passphrase is incorrect/.test(a.wrongError), a.wrongError);
      check("the frame shows the amount, recipient, vault and action number", a.view.includes("0.5 ETH") && a.view.includes(R1) && a.view.includes(VAULT) && /Action number0/.test(a.view) && a.view.includes("Robinhood Chain"), a.view.slice(0, 400));
      await waitText(page, '[data-rc="req-count"]', /1 of 2/);
      check("after one signature: 1 of 2, sign with another key here, share this request", (await visible(page, '[data-rc="sign-box"]')) && /another key here/.test(await text(page, '[data-rc="sign-title"]')) && (await visible(page, '[data-rc="share-box"]')) && !(await visible(page, '[data-rc="send-box"]')));
      const wrongPaper = paperB.slice(0, -1) + (paperB.endsWith("0") ? "1" : "0");
      const b = await signWith(page, { source: "paper", index: iB, paper: paperB, wrong: wrongPaper });
      check("a mistyped paper key shows the frame's error", /mistake/.test(b.wrongError), b.wrongError);
      await waitText(page, '[data-rc="req-count"]', /2 of 2/);
      check("after two signatures: Send the transaction", (await visible(page, '[data-action="send"]')) && !(await visible(page, '[data-rc="sign-box"]')));
      check("no signature moved anything yet", (await nonceOf(VAULT)) === 0n && (await balanceOf(VAULT, ETH)) === 2n * E18);
      await page.click('[data-action="send"]');
      const sent = await flowResult(page, '[data-rc="req-result"]', /Sent/);
      check("the page reports the withdrawal with its transaction", /Sent\. 0\.5 ETH went to/.test(sent) && (await page.locator('[data-rc="req-result"] a[href*="/tx/0x"]').count()) === 1, sent);
      check("on-chain, the recipient got 0.5 ETH, the vault holds 1.5 ETH and the action count is 1", (await ethBalance(R1)) === E18 / 2n && (await balanceOf(VAULT, ETH)) === (3n * E18) / 2n && (await nonceOf(VAULT)) === 1n);
      await waitText(page, '[data-rc="vault-info"]', /1\.5 ETH/);
      check("the vault's balances refresh after sending", /Action count1/.test(await text(page, '[data-rc="vault-info"]')));
      await page.click('[data-action="discard"]');
    }

    /* ---------- Cancel in the frame: back quietly ---------- */
    {
      await page.fill(`${wd} input[name=amount]`, "0.1");
      await page.click('[data-rc="wd-go"]');
      await page.waitForSelector("#request:not([hidden])");
      await page.check('[data-rc="sign-box"] input[name="source"][value="file"]');
      await page.setInputFiles("#rc-sign-file", fileA.path);
      await page.click('[data-action="sign"]');
      f = await signerFrame(page);
      await f.waitForSelector("text=Move funds out of a recovery vault");
      await f.click("text=Cancel");
      await page.waitForFunction(() => document.querySelector(".vq-signer").hidden);
      await page.waitForFunction(() => !document.querySelector('[data-action="sign"]').disabled);
      check("Cancel in the frame leaves no error and no signature", (await text(page, '[data-rc="req-error"]')) === "" && (await reqCount(page)) === "0 of 2 signatures");
      check("Cancel moved nothing on-chain", (await nonceOf(VAULT)) === 1n && (await balanceOf(VAULT, ETH)) === (3n * E18) / 2n);
      await page.click('[data-action="discard"]');
      check("Discard closes the request", !(await visible(page, "#request")));
    }

    /* ---------- A request shared as a file, signed and sent in a second browser ---------- */
    const R2 = randomAddress();
    let shared;
    {
      await page.check(`${wd} input[name=asset][value=veriq]`);
      await page.fill(`${wd} input[name=to]`, R2);
      await page.fill(`${wd} input[name=amount]`, "40");
      await page.click('[data-rc="wd-go"]');
      await page.waitForSelector("#request:not([hidden])");
      const a = await signWith(page, { source: "file", path: fileA.path, pass: PASS_A });
      check("the frame shows the token amount under its own name", a.view.includes("40 $VERIQ"), a.view.slice(0, 300));
      await waitText(page, '[data-rc="req-count"]', /1 of 2/);
      shared = await download(page, () => page.click('[data-action="download-request"]'));
      const req = JSON.parse(shared.text);
      check(
        "the request file holds the request and one signature, and no key",
        req.type === "veriq-recovery-request" && req.version === 1 && req.chainId === 4663 && req.recovery === RECOVERY && req.vault === VAULT && req.action === "withdraw" &&
          req.asset === VERIQ && req.to === R2 && req.amount === String(40n * E18) && req.nonce === "1" && req.approvals.length === 1 && req.approvals[0].index === iA &&
          req.approvals[0].signature.length === 4840 && req.approvals[0].publicKey === keyA.publicKey && !("index" in req) && !("next" in req) && !/ciphertext|salt/.test(shared.text),
        shared.text.slice(0, 300),
      );
      await page.click('[data-action="copy-request"]');
      await waitText(page, '[data-rc="req-status"]', /copied/);
      check("Copy as text copies the same request", (await page.evaluate(() => navigator.clipboard.readText())) === shared.text && (await page.inputValue('[data-rc="request-text"]')) === shared.text);
    }
    page2 = await chainPage(browser, { account: 2 });
    page2.setDefaultTimeout(120000);
    {
      await page2.goto(ORIGIN + "/recovery/");
      await waitText(page2, '[data-rc="chip"]', /Live/);
      await connect(page2);
      // A request changed after signing is refused.
      const changed = JSON.parse(shared.text);
      changed.amount = String(41n * E18);
      await page2.fill("#rc-import-text", JSON.stringify(changed));
      await page2.click('[data-rc="import-go"]');
      await waitText(page2, '[data-rc="import-error"]', /does not match this request/);
      check("a request changed after signing is refused", !(await visible(page2, "#request")));
      const otherChain = { ...JSON.parse(shared.text), chainId: 46630 };
      await page2.fill("#rc-import-text", JSON.stringify(otherChain));
      await page2.click('[data-rc="import-go"]');
      await waitText(page2, '[data-rc="import-error"]', /Testnet/);
      check("a request for another network is refused", true);
      const otherContract = { ...JSON.parse(shared.text), recovery: randomAddress() };
      await page2.fill("#rc-import-text", JSON.stringify(otherContract));
      await page2.click('[data-rc="import-go"]');
      await waitText(page2, '[data-rc="import-error"]', /another recovery contract/);
      check("a request for another contract is refused", true);
      await page2.fill("#rc-import-text", "");
      await page2.setInputFiles("#rc-import-file", shared.path);
      await page2.click('[data-rc="import-go"]');
      await page2.waitForSelector("#request:not([hidden])");
      await waitText(page2, '[data-rc="req-status"]', /signature checks out/);
      check("the second browser opens the file: 1 of 2, its signature checked", (await reqCount(page2)) === "1 of 2 signatures" && /40 \$VERIQ/.test(await text(page2, '[data-rc="req-summary"]')));
      const c = await signWith(page2, { source: "file", path: fileC.path, pass: PASS_C });
      check("the frame in the second browser shows the same request", c.view.includes("40 $VERIQ") && c.view.includes(R2));
      await waitText(page2, '[data-rc="req-count"]', /2 of 2/);
      const before = await balanceOf(VAULT, VERIQ);
      await page2.click('[data-action="send"]');
      const sent = await flowResult(page2, '[data-rc="req-result"]', /Sent/);
      check("the second browser's wallet sends it", /Sent\. 40 \$VERIQ went to/.test(sent), sent);
      const hash = await page2.evaluate(() => document.querySelector('[data-rc="req-result"] a[href*="/tx/"]').href.split("/tx/")[1]);
      const receipt = await rpc("eth_getTransactionReceipt", [hash]);
      check("on-chain, R2 got 40 $VERIQ from the vault, paid for by the second wallet", (await tokenBalance(VERIQ, R2)) === 40n * E18 && (await balanceOf(VAULT, VERIQ)) === before - 40n * E18 && (await nonceOf(VAULT)) === 2n && receipt.from.toLowerCase() === other);
    }

    /* ---------- A request made before another action is stale ---------- */
    let staleText;
    {
      await page.click('[data-action="discard"]');
      await page.click('[data-action="refresh"]');
      await waitText(page, '[data-rc="vault-info"]', /Action count2/);
      await page.check(`${wd} input[name=asset][value=token]`);
      await page.fill(`${wd} input[name=to]`, randomAddress());
      await page.fill(`${wd} input[name=amount]`, "10");
      await page.click('[data-rc="wd-go"]');
      await page.waitForSelector("#request:not([hidden])");
      const a = await signWith(page, { source: "file", path: fileA.path, pass: PASS_A });
      check("the frame shows the other token with the decimals and symbol from the page", a.view.includes("10 TSIX"), a.view.slice(0, 300));
      await waitText(page, '[data-rc="req-count"]', /1 of 2/);
      staleText = await page.inputValue('[data-rc="request-text"]');
      await page.click('[data-action="discard"]');
    }

    /* ---------- Replace a key with two signatures ---------- */
    {
      await page.check(`form[data-form="replace"] input[name=index][value="${iC}"]`);
      await page.fill("#rc-next", keyA.identity);
      await page.click('[data-rc="key-go"]');
      await waitText(page, '[data-rc="key-error"]', /already a key/);
      check("an identity that is already a key is refused as the new key", !(await visible(page, "#request")));
      await page.fill("#rc-next", D.id);
      await page.click('[data-rc="key-go"]');
      await page.waitForSelector("#request:not([hidden])");
      const a = await signWith(page, { source: "file", path: fileA.path, pass: PASS_A });
      check("the frame shows the key replaced and the new key", a.view.includes(`Key ${iC + 1} of 3`) && a.view.includes(D.id), a.view.slice(0, 400));
      await signWith(page, { source: "paper", index: iB, paper: paperB });
      await waitText(page, '[data-rc="req-count"]', /2 of 2/);
      await page.click('[data-action="send"]');
      const sent = await flowResult(page, '[data-rc="req-result"]', /Sent/);
      check("the page reports the key replaced", new RegExp(`Key ${iC + 1} is replaced`).test(sent), sent);
      const keys1 = await keysOf(VAULT);
      check("on-chain, keysOf has the new key in that place and the vault id is unchanged", keys1[iC] === D.id && keys1[iA] === keyA.identity && keys1[iB] === idB && (await nonceOf(VAULT)) === 3n && (await balanceOf(VAULT, ETH)) === (3n * E18) / 2n);
      await waitText(page, '[data-rc="vault-info"]', new RegExp(D.id.slice(2, 30)));
      check("the vault shows the new key, saved in this browser", (await text(page, '[data-rc="vault-info"]')).includes(`Key ${iC + 1}${D.id}saved in this browser`));
      await page.click('[data-action="discard"]');
    }

    /* ---------- The stale request, opened after that action ---------- */
    {
      await page2.click('[data-action="discard"]');
      await page2.fill("#rc-import-text", staleText);
      await page2.click('[data-rc="import-go"]');
      await page2.waitForSelector("#request:not([hidden])");
      await waitText(page2, '[data-rc="req-flag"]', /another action/);
      check(
        "a request made before another action is flagged and cannot be signed or sent",
        (await visible(page2, '[data-rc="req-flag"]')) && !(await visible(page2, '[data-rc="sign-box"]')) && !(await visible(page2, '[data-rc="send-box"]')) && !(await visible(page2, '[data-rc="share-box"]')),
      );
      check("at 360px the second browser has no horizontal overflow", (await noOverflow(page2)).ok, (await noOverflow(page2)).detail);
    }

    /* ---------- Move funds with the new key (an identity saved in this browser) and the paper key ---------- */
    {
      const R3 = randomAddress();
      await page.check(`${wd} input[name=asset][value=token]`);
      await page.fill(`${wd} input[name=to]`, R3);
      await page.fill(`${wd} input[name=amount]`, "12.5");
      await page.click('[data-rc="wd-go"]');
      await page.waitForSelector("#request:not([hidden])");
      check("the saved identity is offered once it is a key of the vault", await visible(page, '[data-rc="src-saved-option"]'));
      await page.check('[data-rc="sign-box"] input[name="source"][value="saved"]');
      await page.selectOption("#rc-sign-saved", D.id);
      const d = await signWith(page, { source: "saved", pass: PASS_D });
      check("the saved identity signs in the frame", /Move funds out of a recovery vault/.test(d.view) && d.view.includes("12.5 TSIX"));
      await waitText(page, '[data-rc="req-count"]', /1 of 2/);
      // The old key file C is no longer a key of the vault.
      await page.check('[data-rc="sign-box"] input[name="source"][value="file"]');
      await page.setInputFiles("#rc-sign-file", fileC.path);
      await page.click('[data-action="sign"]');
      await waitText(page, '[data-rc="req-error"]', /not one of this vault/);
      check("the replaced key file is refused before the frame opens", !(await signerShown(page)));
      await signWith(page, { source: "paper", index: iB, paper: paperB });
      await waitText(page, '[data-rc="req-count"]', /2 of 2/);
      await page.click('[data-action="send"]');
      const sent = await flowResult(page, '[data-rc="req-result"]', /Sent/);
      check("the page reports 12.5 TSIX sent", /Sent\. 12\.5 TSIX went to/.test(sent), sent);
      check("on-chain, R3 holds 12.5 TSIX and the action count is 4", (await tokenBalance(SIX, R3)) === 12_500_000n && (await balanceOf(VAULT, SIX)) === 237_500_000n && (await nonceOf(VAULT)) === 4n);
      const o = await noOverflow(page);
      check("at 360px the page has no horizontal overflow", o.ok, o.detail);
    }

    /* ---------- Recent vaults ---------- */
    {
      const p3 = await page.context().newPage();
      p3.errors = [];
      p3.on("pageerror", (e) => p3.errors.push(e.message));
      await p3.goto(ORIGIN + "/recovery/");
      await waitText(p3, '[data-rc="chip"]', /Live/);
      await p3.waitForSelector(`[data-action="recent"][data-id="${VAULT}"]`);
      await p3.click(`[data-action="recent"][data-id="${VAULT}"]`);
      await waitText(p3, '[data-rc="vault-info"]', /Action count4/);
      check("a recent vault id is remembered in this browser and shows the vault", true);
      check("no errors in the third page", p3.errors.length === 0, p3.errors.join(" | "));
      await p3.close();
    }

    check("no errors in the first page", pageErrors(page).length === 0, pageErrors(page).join(" | "));
    check("no errors in the second page", pageErrors(page2).length === 0, pageErrors(page2).join(" | "));

    /* ---------- The contract not deployed ---------- */
    {
      const ctx = await browser.newContext({ viewport: { width: 360, height: 800 } });
      await ctx.route(/^https:\/\/rpc\.mainnet\.chain\.robinhood\.com\/?/, async (route) => {
        const body = JSON.parse(route.request().postData() || "{}");
        if (body.method === "eth_getCode") return route.fulfill({ status: 200, headers: { "content-type": "application/json", "access-control-allow-origin": "*" }, body: JSON.stringify({ jsonrpc: "2.0", id: body.id, result: "0x" }) });
        const res = await fetch(LOCAL, { method: "POST", headers: { "content-type": "application/json" }, body: route.request().postData() });
        await route.fulfill({ status: res.status, headers: { "content-type": "application/json", "access-control-allow-origin": "*" }, body: await res.text() });
      });
      const p4 = await ctx.newPage();
      const errors = [];
      p4.on("pageerror", (e) => errors.push(e.message));
      await p4.goto(ORIGIN + "/recovery/");
      await waitText(p4, '[data-rc="chip"]', /Not deployed/);
      const t = await text(p4, '[data-rc="contract"]');
      check(
        "without the contract: says so, links to /deploy/, keeps key-making and turns the on-chain actions off",
        t.includes("The recovery vault contract is not deployed on Robinhood Chain yet.") &&
          (await p4.locator('[data-rc="contract"] a[href="/deploy/"]').count()) === 1 &&
          (await p4.locator('[data-action="make-file"]').isEnabled()) &&
          (await p4.locator('[data-rc="find-go"]').isDisabled()) &&
          (await p4.locator('[data-rc="import-go"]').isDisabled()),
        t.slice(0, 200),
      );
      const o = await noOverflow(p4);
      check("without the contract, 360px has no horizontal overflow", o.ok, o.detail);
      check("no errors without the contract", errors.length === 0, errors.join(" | "));
      await ctx.close();
    }
  } catch (err) {
    failures.push(err.message);
    console.log("FAIL", err.message.split("\n")[0]);
    for (const [name, p] of [["page", page], ["page2", page2]]) {
      if (!p) continue;
      const where = join(dir, `failure-${name}.png`);
      await p.screenshot({ path: where, fullPage: true }).catch(() => {});
      console.log(`  ${name} screenshot:`, where);
      if (p.errors?.length) console.log(`  ${name} errors:`, p.errors.join(" | "));
    }
  } finally {
    await browser?.close();
    server.kill();
    if (chain) chain.kill("SIGTERM");
  }
  writeFileSync(join(dir, "result.txt"), `${passed} passed, ${failures.length} failed\n${failures.join("\n")}\n`);
  console.log(`\n${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
})();
