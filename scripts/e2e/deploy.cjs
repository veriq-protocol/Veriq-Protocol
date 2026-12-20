// End-to-end test of the /deploy page against a local chain that has only the deployment proxy and the
// Uniswap v4 pool manager, the way an owner deploys from their own wallet:
//   export VERIQ_PLATFORM_FEE_TO=0x90F79bf6EB2c4f870365E785982E1f101E93b906   (or any address: build and chain alike)
//   node scripts/dev-chain.mjs --no-deploy   (in another terminal)
//   node build.mjs --no-privy && node scripts/e2e/deploy.cjs
// Deploys each contract from the page in the order the page asks for, and checks that every one lands at the
// address the site expects; the agent launchpad (version 4) with its own salt, so that its address carries its
// Uniswap v4 hook flags, with the pool manager and the platform fee recipient the page names. The earlier
// launchpads (versions 1 to 3), never deployed on this chain, are not offered.
const { chromium } = require("playwright");
const { spawn } = require("node:child_process");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { chainPage, connect, LOCAL } = require("./harness.cjs");

const root = join(__dirname, "..", "..");
const PORT = Number(process.env.E2E_PORT || 4394);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const contracts = JSON.parse(readFileSync(join(root, "src", "lib", "deployments.gen.json"), "utf8")).contracts;
const POOL_MANAGER = "0x8366a39cc670b4001a1121b8f6a443a643e40951";
const PLATFORM_TO = String(contracts.agents.platformFeeTo || "").toLowerCase();
const HOOK_FLAGS = 0x20cc; // beforeInitialize, beforeAddLiquidity, beforeSwap, afterSwap, beforeSwapReturnDelta, afterSwapReturnDelta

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
const hasCode = async (address) => (await rpc("eth_getCode", [address, "latest"])) !== "0x";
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
  if (await hasCode(contracts.verifier.address)) throw new Error("The verifier is already deployed: start node scripts/dev-chain.mjs --no-deploy first.");
  if (!(await hasCode(POOL_MANAGER))) throw new Error("No Uniswap v4 pool manager on the local chain.");
  const server = spawn(process.execPath, [join(root, "scripts", "serve.mjs"), String(PORT)], { stdio: "ignore" });
  let browser, page;
  try {
    await waitForServer();
    browser = await chromium.launch();
    page = await chainPage(browser, { account: 0 });
    page.setDefaultTimeout(90000);
    await page.goto(ORIGIN + "/deploy/");
    await page.waitForFunction(() => document.querySelectorAll('[data-deploy="items"] button[data-key]').length > 0);
    const list = await page.locator('[data-deploy="items"]').textContent();
    check("the launchpad lists its own salt and the Uniswap v4 pool manager", /its own, so the address ends in the Uniswap v4 hook flags/.test(list) && list.toLowerCase().includes(POOL_MANAGER), list.slice(0, 300));
    check("the page names the platform fee recipient fixed in the launchpad", /Platform fee recipient/.test(list) && !!PLATFORM_TO && list.toLowerCase().includes(PLATFORM_TO), list.slice(0, 300));
    check("the earlier launchpads are not offered where they were never deployed", !(await page.locator('button[data-key="agentsV3"], button[data-key="agentsV2"], button[data-key="agentsV1"]').count()));
    check("the launchpad waits for the verifier", /Deploy the verifier first/.test(await page.locator('button[data-key="agents"]').textContent()));
    await connect(page);

    for (const key of ["verifier", "registry", "vault", "bond", "agents"]) {
      const c = contracts[key];
      if (!c) continue;
      const button = page.locator(`button[data-key="${key}"]`);
      await page.waitForFunction((k) => {
        const b = document.querySelector(`button[data-key="${k}"]`);
        return b && !b.disabled && b.textContent.trim() === "Deploy";
      }, key);
      await button.click();
      await page.waitForFunction(
        (k) => !document.querySelector(`button[data-key="${k}"]`) || document.querySelector('[data-deploy="message"]').dataset.error === "true",
        key,
        { timeout: 120000 },
      );
      const message = await page.locator('[data-deploy="message"]').textContent();
      check(`${c.contract || key} deploys from the page to ${c.address}`, await hasCode(c.address), message);
    }

    const pad = contracts.agents.address;
    check("the launchpad's address carries its hook flags", (Number(BigInt(pad) & 0x3fffn)) === HOOK_FLAGS, pad);
    const pm = await rpc("eth_call", [{ to: pad, data: "0xdc4c90d3" }, "latest"]); // poolManager()
    check("the launchpad was built with the pool manager", pm.slice(-40) === POOL_MANAGER.slice(2), pm);
    const vault = await rpc("eth_call", [{ to: pad, data: "0xfbfa77cf" }, "latest"]); // vault()
    check("the launchpad was built with the vault", vault.slice(-40) === contracts.vault.address.slice(2).toLowerCase(), vault);
    const feeTo = await rpc("eth_call", [{ to: pad, data: "0x352842ef" }, "latest"]); // platformFeeTo()
    check("the launchpad was built with the platform fee recipient", "0x" + feeTo.slice(-40) === PLATFORM_TO, feeTo);
    await page.waitForFunction(() => !document.querySelector('[data-deploy="items"] button[data-key]'));
    check("every contract shows as deployed", true);
    check("no errors in the page", page.errors.length === 0, page.errors.join(" | "));
  } catch (err) {
    failures.push(err.message);
    console.log("FAIL", err.message.split("\n")[0]);
    if (page) console.log("  page says:", (await page.locator('[data-deploy="message"]').textContent().catch(() => "")).slice(0, 400));
  } finally {
    await browser?.close();
    server.kill();
  }
  console.log(`\n${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
})();
