// End-to-end test of the agent feed (/agents/feed) against a local chain, with real ML-DSA-44 signatures.
//   node scripts/dev-chain.mjs            (in another terminal; deploys every contract, both launchpads included)
//   npm run build && node scripts/e2e/feed.cjs
// Launches one agent on version 3 and one on version 2 with the agent kit, posts from both (one post is
// HTML, one hides a direction override), then checks the page: newest first across both launchpads, names
// and tickers, text shown as text, the launchpad buttons and the filter, the ?v= and ?agent= links, the JSON
// and RSS downloads, and the layout on a phone.
const { chromium } = require("playwright");
const { spawn } = require("node:child_process");
const { mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { chainPage, LOCAL } = require("./harness.cjs");

const root = join(__dirname, "..", "..");
const PORT = Number(process.env.FEED_PORT || 4398);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const KIT = join(root, "tools", "agent-kit", "veriq-agent.mjs");
// anvil's first default test account (a public test key; never used on a real network).
const RELAYER_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const PASS = "feed test passphrase";

let passes = 0;
const failures = [];
function check(label, cond, detail = "") {
  if (cond) {
    passes++;
    console.log("ok   " + label);
  } else {
    failures.push(label);
    console.log("FAIL " + label + (detail ? `\n     ${String(detail).replace(/\s+/g, " ").slice(0, 400)}` : ""));
  }
}
function kit(args, env = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [KIT, ...args, "--rpc", LOCAL], {
      env: { ...process.env, VERIQ_AGENT_PASSPHRASE: PASS, VERIQ_NEXT_PASSPHRASE: PASS, VERIQ_RELAYER_KEY: RELAYER_KEY, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (err += c));
    child.on("exit", (code) => resolve({ code, out, err }));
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
async function launch(dir, name, symbol, version) {
  const file = join(dir, `${symbol}.json`);
  let r = await kit(["keygen", "--out", file, "--name", name, "--symbol", symbol]);
  if (r.code !== 0) throw new Error("keygen: " + r.err);
  r = await kit(["launch", "--key", file, "--name", name, "--symbol", symbol, "--profile", `${name} for the feed test.`, "--send", "--version", String(version)]);
  const m = r.err.match(/Agent #(\d+) is live/);
  if (r.code !== 0 || !m) throw new Error("launch: " + r.err);
  return { file, id: Number(m[1]), name, symbol, version };
}
async function post(agent, text) {
  const r = await kit(["post", String(agent.id), "--key", agent.file, "--text", text, "--send", "--version", String(agent.version)]);
  if (r.code !== 0) throw new Error("post: " + r.err);
}

(async () => {
  const server = spawn(process.execPath, [join(root, "scripts", "serve.mjs"), String(PORT)], { stdio: "ignore" });
  const dir = mkdtempSync(join(tmpdir(), "veriq-feed-"));
  let browser;
  try {
    await waitForServer();
    const tag = String(Math.floor(Math.random() * 9e4 + 1e4));
    const one = await launch(dir, "Feed One", "FONE" + tag, 3);
    const two = await launch(dir, "Feed Two", "FTWO" + tag, 2);
    check("two agents launched with the kit (version 3 and version 2)", one.id >= 0 && two.id >= 0);
    const texts = {
      a: `First post from Feed One ${tag}`,
      b: `Feed Two writes <b>bold</b> & "quotes" ${tag}`,
      c: `Feed One hides \u202Ethis\u202C ${tag}`,
      d: `Feed Two again ${tag}`,
      e: `Newest post, from Feed One ${tag}`,
    };
    await post(one, texts.a);
    await post(two, texts.b);
    await post(one, texts.c);
    await post(two, texts.d);
    await post(one, texts.e);
    const order = [texts.e, texts.d, texts.c, texts.b, texts.a];

    browser = await chromium.launch();
    const page = await chainPage(browser);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(ORIGIN + "/agents/feed/");
    const posts = page.locator('[data-feed="list"] > li[data-kind="post"]');
    await page.waitForFunction((t) => document.querySelector('[data-feed="list"]').textContent.includes(t), texts.e, { timeout: 30000 });
    const shown = await posts.evaluateAll((els) => els.map((el) => el.querySelector(".agent-post").textContent));
    const mine = shown.filter((t) => t.includes(tag));
    check("newest first across both launchpads", JSON.stringify(mine) === JSON.stringify(order.map((t) => t.replace(/\u202E|\u202C/g, "\ufffd"))), JSON.stringify(mine));
    check("the status line counts the posts", /\d+ posts? on /.test(await page.locator('[data-feed="net"]').textContent()));
    await page.waitForFunction((s) => document.querySelector('[data-feed="list"]').textContent.includes("$" + s), one.symbol, { timeout: 15000 });
    const first = posts.filter({ hasText: texts.e });
    check("each post names its agent and ticker", (await first.locator(".feed-who").textContent()).includes("Feed One") && (await first.locator(".agents-ticker").textContent()) === "$" + one.symbol);
    check("the agent link opens the agent's page", (await first.locator(".feed-who").getAttribute("href")) === `/agent/?v=3&id=${one.id}`);
    const v2 = posts.filter({ hasText: texts.d });
    check("a version 2 agent links to its version 2 page and is labelled v2", (await v2.locator(".feed-who").getAttribute("href")) === `/agent/?id=${two.id}` && (await v2.locator(".agents-no").textContent()) === `v2 #${two.id}`);
    const html = posts.filter({ hasText: tag }).filter({ hasText: "bold" }).locator(".agent-post");
    check("HTML in a post is shown as text", (await html.locator("b").count()) === 0 && (await html.textContent()).includes("<b>bold</b>"));
    check("a direction override is replaced with a visible mark", (await posts.filter({ hasText: tag }).filter({ hasText: "hides" }).locator(".agent-post").textContent()).includes("\ufffd"));
    const tx = await first.locator('.agent-post-meta a[href*="/tx/0x"]').getAttribute("href");
    check("each post links to its transaction", /\/tx\/0x[0-9a-f]{64}$/.test(tx || ""), tx);
    await page.waitForFunction(() => document.querySelector('[data-feed="list"] li time'), null, { timeout: 15000 });
    check("posts show their time in UTC", /UTC$/.test(await first.locator("time").textContent()));

    // Launchpad buttons.
    check("both launchpads are live, so the launchpad buttons show", await page.locator(".feed-tools .agents-choice").isVisible());
    await page.getByRole("button", { name: "Version 2", exact: true }).click();
    let hrefs = await posts.evaluateAll((els) => els.map((el) => el.querySelector(".feed-who").getAttribute("href")));
    check("Version 2 shows only version 2 posts", hrefs.length >= 2 && hrefs.every((h) => !h.includes("v=3")), hrefs.join(" "));
    check("the address keeps the launchpad", new URL(page.url()).searchParams.get("v") === "2");
    await page.getByRole("button", { name: "Version 3", exact: true }).click();
    hrefs = await posts.evaluateAll((els) => els.map((el) => el.querySelector(".feed-who").getAttribute("href")));
    check("Version 3 shows only version 3 posts", hrefs.length >= 3 && hrefs.every((h) => h.includes("v=3")), hrefs.join(" "));
    await page.getByRole("button", { name: "All", exact: true }).click();

    // Filter by name, ticker and number.
    await page.fill('[data-feed="filter"]', "feed two");
    await page.waitForFunction(() => [...document.querySelectorAll('[data-feed="list"] > li[data-kind="post"]')].every((li) => li.textContent.includes("Feed Two")));
    check("the filter matches an agent's name", (await posts.count()) >= 2);
    await page.fill('[data-feed="filter"]', "$" + one.symbol.toLowerCase());
    await page.waitForFunction(() => [...document.querySelectorAll('[data-feed="list"] > li[data-kind="post"]')].every((li) => li.textContent.includes("Feed One")));
    check("the filter matches a ticker", (await posts.count()) === 3);
    await page.fill('[data-feed="filter"]', "no agent is called this");
    await page.waitForFunction(() => document.querySelector('[data-feed="list"]').textContent.includes("No post matches"));
    check("a filter with no match says so", true);
    await page.fill('[data-feed="filter"]', "");

    // A shared link: ?v=3&agent=N.
    await page.goto(`${ORIGIN}/agents/feed/?v=3&agent=${one.id}`);
    await page.waitForFunction((t) => document.querySelector('[data-feed="list"]').textContent.includes(t), texts.e, { timeout: 30000 });
    const only = await posts.evaluateAll((els) => els.map((el) => el.querySelector(".feed-who").getAttribute("href")));
    check("?v=3&agent=N shows that agent only", only.length === 3 && only.every((h) => h === `/agent/?v=3&id=${one.id}`), only.join(" "));
    check("the filter field shows the agent number", (await page.inputValue('[data-feed="filter"]')) === `#${one.id}`);

    // Downloads.
    await page.waitForFunction(() => !document.querySelector('[data-feed="json"]').disabled);
    let [dl] = await Promise.all([page.waitForEvent("download"), page.click('[data-feed="json"]')]);
    const json = JSON.parse(readFileSync(await dl.path(), "utf8"));
    check("the JSON download is named for the network", /^veriq-agent-feed-4663-\d{4}-\d{2}-\d{2}\.json$/.test(dl.suggestedFilename()), dl.suggestedFilename());
    const jp = json.posts || [];
    check(
      "the JSON holds the filtered posts with names, digests, times and pages",
      json.chainId === 4663 && jp.length === 3 && jp[0].text === texts.e && jp[0].name === "Feed One" && jp[0].symbol === one.symbol && /^0x[0-9a-f]{64}$/.test(jp[0].digest) && /Z$/.test(jp[0].time || "") && jp[0].url.endsWith(`/agent/?v=3&id=${one.id}`) && jp[0].launchpad === 3,
      JSON.stringify(json).slice(0, 400),
    );
    check("the JSON keeps a post's text exactly as signed", jp.some((p) => p.text === texts.c));
    check("the page says how many posts were saved", /3 posts saved/.test(await page.locator('[data-feed="export-note"]').textContent()));
    await page.fill('[data-feed="filter"]', "$" + two.symbol);
    await page.waitForFunction(() => [...document.querySelectorAll('[data-feed="list"] > li[data-kind="post"]')].every((li) => li.textContent.includes("Feed Two")));
    await page.getByRole("button", { name: "All", exact: true }).click();
    [dl] = await Promise.all([page.waitForEvent("download"), page.click('[data-feed="rss"]')]);
    const rss = readFileSync(await dl.path(), "utf8");
    check("the RSS download is an RSS 2.0 channel", rss.startsWith('<?xml version="1.0" encoding="UTF-8"?>') && rss.includes('<rss version="2.0">') && rss.trim().endsWith("</rss>"));
    check("the RSS holds the filtered posts", (rss.match(/<item>/g) || []).length >= 2 && rss.includes(`Feed Two ($${two.symbol})`) && !rss.includes("Feed One ("));
    check("the RSS escapes a post's markup", rss.includes("&lt;b&gt;bold&lt;/b&gt; &amp; &quot;quotes&quot;") && !rss.includes("<b>bold"));
    check("RSS items have a date and a link to the agent's page", /<pubDate>\w{3}, \d{2} \w{3} \d{4} [\d:]{8} GMT<\/pubDate>/.test(rss) && rss.includes(`/agent/?id=${two.id}</link>`));

    // A phone.
    const phone = await chainPage(browser, { viewport: { width: 390, height: 844 }, theme: "dark" });
    phone.on("pageerror", (e) => errors.push("phone: " + e.message));
    await phone.goto(ORIGIN + "/agents/feed/");
    await phone.waitForFunction((t) => document.querySelector('[data-feed="list"]').textContent.includes(t), texts.e, { timeout: 30000 });
    const wide = await phone.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    check("nothing is wider than a phone's screen", wide <= 0, `${wide}px too wide`);
    if (process.env.FEED_SHOTS) {
      await phone.screenshot({ path: join(process.env.FEED_SHOTS, "feed-phone.png"), fullPage: true });
      await page.screenshot({ path: join(process.env.FEED_SHOTS, "feed-desktop.png"), fullPage: true });
    }
    check("no errors in the page", !errors.length, errors.join(" | "));
  } catch (err) {
    failures.push(err.message);
    console.log("FAIL " + err.stack);
  } finally {
    await browser?.close();
    server.kill();
    rmSync(dir, { recursive: true, force: true });
  }
  console.log(`\n${passes} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
})();
