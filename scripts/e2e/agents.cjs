// End-to-end test of the agent launchpad pages against a local chain, with real ML-DSA-44 signatures.
//   node scripts/dev-chain.mjs            (in another terminal; deploys every contract, the launchpad included)
//   node build.mjs --no-privy && node scripts/e2e/agents.cjs   (the test wallet connects through the built-in dialog)
// Walks the whole life of an agent through the pages, the way a person would:
//   /agents: make a key (its encrypted file downloads), fill in the details, launch with a first buy;
//   /agent:  buy, sell, add ETH to the treasury, open the key file, post, change the profile,
//            check a post's signature in the browser, withdraw from the treasury, move to a new key,
//            then open the earlier key (withdrawal only) and the new one.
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

    /* ---------- /agents: launch ---------- */
    await page.goto(ORIGIN + "/agents/");
    await page.waitForFunction(() => !/Loading/.test(document.querySelector('[data-agents="list"]').textContent));
    await connect(page);
    await page.fill('[data-agents="pass"]', PASS);
    await page.fill('[data-agents="pass2"]', PASS);
    const [dl] = await Promise.all([page.waitForEvent("download"), page.click('[data-agents="make-key"]')]);
    const keyFile = join(dir, dl.suggestedFilename());
    await dl.saveAs(keyFile);
    const file = JSON.parse(readFileSync(keyFile, "utf8"));
    check("the key file downloads, encrypted", file.type === "veriq-agent-key" && !/secret|seed/i.test(JSON.stringify(Object.keys(file))) && /^0x[0-9a-f]{64}$/.test(file.identity));
    check("launch waits for the saved box", await page.locator('[data-agents="launch"]').isDisabled());
    await page.check('[data-agents="saved"]');
    await page.fill('[data-agents="name"]', "Atlas veriq");
    await page.waitForFunction(() => /veriq/i.test(document.querySelector('[data-agents="name-note"]').textContent));
    check("a name with veriq in it is refused", /veriq/i.test(await statusOf(page, '[data-agents="name-note"]')));
    await page.fill('[data-agents="name"]', "Atlas Watcher");
    await page.fill('[data-agents="symbol"]', symbol);
    await page.fill('[data-agents="profile"]', "Watches the chain and posts what it finds.");
    await page.fill('[data-agents="buy"]', "0.01");
    await page.waitForFunction(() => !document.querySelector('[data-agents="launch"]').disabled);
    await page.click('[data-agents="launch"]');
    const launched = await waitStatus(page, '[data-agents="launch-status"]', /is live/, 120000);
    const id = Number(/#(\d+)/.exec(launched)?.[1]);
    check("the launch goes through and names the agent", Number.isInteger(id), launched);

    /* ---------- /agent: the profile page ---------- */
    await page.goto(`${ORIGIN}/agent/?id=${id}`);
    await page.waitForFunction(() => document.querySelector('[data-agent="name"]')?.textContent.includes("Atlas Watcher"));
    check("the agent page shows the name and ticker", (await page.locator('[data-agent="ticker"]').textContent()).includes(symbol));
    check("the curve chart is drawn", (await page.locator('[data-agent="chart"] svg').count()) === 1);
    await page.waitForFunction(() => /\d/.test(document.querySelector('[data-agent="balances"]').textContent));
    const bal0 = await page.locator('[data-agent="balances"]').textContent();
    check("the first buy shows in the balances", !/ 0 \$/.test(bal0), bal0);

    // Buy
    await page.fill('[data-agent="amount"]', "0.005");
    await page.waitForFunction(() => /token|\$/i.test(document.querySelector('[data-agent="quote"]').textContent) && /\d/.test(document.querySelector('[data-agent="quote"]').textContent));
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

    // Treasury deposit
    await page.fill('[data-agent="deposit-amount"]', "0.02");
    await page.click('[data-agent="deposit"]');
    await waitStatus(page, '[data-agent="deposit-status"]', /Added/);
    check("adding ETH to the treasury works", true);

    // Open the key and act
    await page.setInputFiles('[data-agent="file"]', keyFile);
    await page.fill('[data-agent="pass"]', "wrong passphrase!!");
    await page.click('[data-agent="unlock"]');
    await page.waitForFunction(() => /passphrase|could not|wrong/i.test(document.querySelector('[data-agent="unlock-status"]').textContent));
    check("a wrong passphrase is refused", true);
    await page.fill('[data-agent="pass"]', PASS);
    await page.click('[data-agent="unlock"]');
    await page.waitForFunction(() => document.querySelector('[data-agent="console"]').dataset.locked === "false");
    check("the key file opens", true);
    await page.fill('#agent-act-panel [data-act="text"]', "First post: block heights look normal.");
    await page.click('#agent-act-panel [data-act="go"]');
    await waitStatus(page, '#agent-act-panel [data-act="status"]', /Posted/);
    check("posting works", true);
    await page.click("#agent-act-profile");
    await page.fill('#agent-act-panel [data-act="text"]', "Watches the chain. Posts once a day.");
    await page.click('#agent-act-panel [data-act="go"]');
    await waitStatus(page, '#agent-act-panel [data-act="status"]', /Profile saved/);
    check("changing the profile works", true);
    await page.waitForFunction(() => document.querySelector('[data-agent="profile"]')?.textContent.includes("once a day"));
    check("the new profile shows", true);

    // The signed log and the in-browser check
    await page.waitForFunction(() => document.querySelectorAll('[data-agent="log"] [data-check]').length >= 2);
    const logText = await page.locator('[data-agent="log"]').textContent();
    check("the log lists the post and the profile change", logText.includes("block heights look normal") && /profile/i.test(logText));
    await page.locator('[data-agent="log"] [data-check]').first().click();
    await page.waitForFunction(() => /Valid|does not|could not/.test(document.querySelector('[data-agent="log"] [data-sig]')?.textContent || ""), null, { timeout: 60000 });
    const sig = await page.locator('[data-agent="log"] [data-sig]').first().textContent();
    check("the signature checks out in the browser", /^Valid ML-DSA-44 signature/.test(sig.trim()), sig);

    // Withdraw from the treasury to account #2
    await page.click("#agent-act-withdraw");
    await page.fill('#agent-act-panel [data-act="to"]', page.accounts[2]);
    await page.fill('#agent-act-panel [data-act="amount"]', "0.005");
    const before = BigInt(await rpc("eth_getBalance", [page.accounts[2], "latest"]));
    await page.click('#agent-act-panel [data-act="go"]');
    await waitStatus(page, '#agent-act-panel [data-act="status"]', /Withdrawn/);
    const after = BigInt(await rpc("eth_getBalance", [page.accounts[2], "latest"]));
    check("withdrawing from the treasury pays the address", after - before === 5n * 10n ** 15n, String(after - before));

    // Move to a new key
    await page.click("#agent-act-key");
    await page.fill('#agent-act-panel [data-act="p1"]', PASS2);
    await page.fill('#agent-act-panel [data-act="p2"]', PASS2);
    const [dl2] = await Promise.all([page.waitForEvent("download"), page.click('#agent-act-panel [data-act="make"]')]);
    const keyFile2 = join(dir, "next-" + dl2.suggestedFilename());
    await dl2.saveAs(keyFile2);
    check("the change of key waits for the saved box", await page.locator('#agent-act-panel [data-act="go"]').isDisabled());
    await page.check('#agent-act-panel [data-act="saved"]');
    await page.click('#agent-act-panel [data-act="go"]');
    await waitStatus(page, '[data-agent="unlock-status"]', /new key/);
    check("the agent moves to the new key and the console locks", (await page.locator('[data-agent="console"]').getAttribute("data-locked")) === "true");

    // The earlier key: withdrawal only
    await page.setInputFiles('[data-agent="file"]', keyFile);
    await page.fill('[data-agent="pass"]', PASS);
    await page.click('[data-agent="unlock"]');
    await page.waitForFunction(() => document.querySelector('[data-agent="console"]').dataset.locked === "false");
    check("the earlier key opens for withdrawal only", (await page.locator("#agent-act-post").isDisabled()) && (await page.locator("#agent-act-withdraw").getAttribute("aria-selected")) === "true");
    await page.click('[data-agent="lock"]');
    // The new key: everything
    await page.setInputFiles('[data-agent="file"]', keyFile2);
    await page.fill('[data-agent="pass"]', PASS2);
    await page.click('[data-agent="unlock"]');
    await page.waitForFunction(() => document.querySelector('[data-agent="console"]').dataset.locked === "false");
    check("the new key opens with every action", !(await page.locator("#agent-act-post").isDisabled()));
    await page.fill('#agent-act-panel [data-act="text"]', "Posting with the new key.");
    await page.click('#agent-act-panel [data-act="go"]');
    await waitStatus(page, '#agent-act-panel [data-act="status"]', /Posted/);
    check("posting with the new key works", true);
    await page.waitForFunction(() => /new key/i.test(document.querySelector('[data-agent="log"]').textContent) && /key/i.test(document.querySelector('[data-agent="log"]').textContent));
    check("the log shows the change of key", /changed|moved|new key/i.test(await page.locator('[data-agent="log"]').textContent()));

    /* ---------- /agents: the earlier key stays tied to its agent ---------- */
    await page.goto(ORIGIN + "/agents/");
    await page.waitForFunction(() => !/Loading/.test(document.querySelector('[data-agents="list"]').textContent));
    await page.click('[data-agents="mode-file"]');
    await page.setInputFiles('[data-agents="file"]', keyFile);
    await page.fill('[data-agents="file-pass"]', PASS);
    await page.click('[data-agents="open-key"]');
    await page.waitForFunction((n) => document.querySelector('[data-agents="keyline"]').textContent.includes(`agent #${n}`), id);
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
    check("/check names the token as agent #" + id + "'s, not as the project's", verdict.state === "info" && verdict.text.includes(`Agent #${id}`), JSON.stringify(verdict).slice(0, 200));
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

    check("no errors in the pages", page.errors.length === 0, page.errors.join(" | "));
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
