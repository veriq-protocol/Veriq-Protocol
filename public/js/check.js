/* Is it official? Classifies what a visitor pastes (a contract address, a link or an @handle) against the
   official list in the page's data attributes: the website, the X account, the Telegram group, the source
   repository, the token and the four protocol contracts. Look-alikes get a warning: an address that starts
   and ends like an official one, a domain one or two letters away, or letters from another alphabet. For an
   address that is not official, it reads the chain (mainnet) to say whether it is a contract and, for a
   token, its symbol and name, so a token that copies the ticker is named as such. Nothing is signed or sent. */
(() => {
  "use strict";
  const Site = window.Site;
  const root = document.querySelector("main.check-page");
  if (!Site || !root) return;
  const { esc } = Site;
  const $ = (k) => root.querySelector(`[data-check="${k}"]`);
  const form = $("form");
  const input = $("input");
  const out = $("result");
  const d = root.dataset;

  const lower = (s) => String(s || "").toLowerCase();
  const siteHost = (() => {
    try {
      return new URL(d.site).hostname.replace(/^www\./, "");
    } catch {
      return "";
    }
  })();
  const pathPart = (url, i = 0) => {
    try {
      return new URL(url).pathname.split("/").filter(Boolean)[i] || "";
    } catch {
      return "";
    }
  };
  const xHandle = pathPart(d.x);
  const tgHandle = pathPart(d.tg);
  const repoPath = (() => {
    try {
      return lower(new URL(d.repo).pathname.replace(/\/+$/, ""));
    } catch {
      return "";
    }
  })();
  const repoOwner = repoPath.split("/")[1] || "";
  const ticker = d.ticker || "";
  const tickerWord = lower(ticker.replace(/^\$/, ""));
  const mainnet = Site.NETWORKS?.mainnet || Site.EVM;
  const explorerHosts = [d.explorer, d.testnetExplorer]
    .map((u) => {
      try {
        return new URL(u).hostname;
      } catch {
        return "";
      }
    })
    .filter(Boolean);

  const OFFICIAL = [
    d.ca && { key: "ca", address: lower(d.ca), name: `the ${ticker} token contract`, where: `${mainnet.name} only`, kind: "token" },
    { key: "verifier", address: lower(d.verifier), name: "the ML-DSA-44 verifier contract", where: "the same address on mainnet and testnet", kind: "address" },
    { key: "registry", address: lower(d.registry), name: "the identity registry contract", where: "the same address on mainnet and testnet", kind: "address" },
    { key: "vault", address: lower(d.vault), name: "the vault contract", where: "the same address on mainnet and testnet", kind: "address" },
    d.bond && { key: "bond", address: lower(d.bond), name: "the token bond contract", where: `${mainnet.name} only`, kind: "address" },
  ].filter((o) => o && /^0x[0-9a-f]{40}$/.test(o.address));

  const explorerLink = (kind, address, label) =>
    `<a href="${esc(`${mainnet.explorer.replace(/\/$/, "")}/${kind}/${address}`)}" target="_blank" rel="noopener noreferrer">${esc(label)}&nbsp;↗</a>`;
  const code = (s) => `<code translate="no">${esc(s)}</code>`;

  // Edit distance, for domains and handles one or two letters away from an official one.
  function distance(a, b) {
    if (Math.abs(a.length - b.length) > 3) return 9;
    let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
      const row = [i];
      for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = row;
    }
    return prev[b.length];
  }
  // Characters in common at the start and at the end of two addresses (without 0x).
  function sharedEnds(a, b) {
    const x = a.slice(2),
      y = b.slice(2);
    let s = 0,
      e = 0;
    while (s < x.length && x[s] === y[s]) s++;
    while (e < x.length && x[x.length - 1 - e] === y[y.length - 1 - e]) e++;
    return { s, e };
  }

  /* ---------- Results ---------- */
  const STATES = {
    ok: "Official",
    info: "Independent",
    warn: "Look-alike",
    bad: "Not official",
    hint: "Check",
  };
  let run = 0;
  let controller = null;
  function show(state, title, body, extra = "") {
    out.hidden = false;
    out.dataset.state = state;
    out.innerHTML = `<p class="check-state"><span>${esc(STATES[state])}</span></p><h3>${title}</h3>${body}${extra ? `<div class="check-extra" data-check="extra">${extra}</div>` : ""}`;
  }
  const notOfficialNote = `<p>It is not on the official list below, so it does not speak for ${esc(document.title.split("|").pop().trim())}. Do not connect a wallet, sign or send anything because of it.</p>`;

  /* ---------- Addresses ---------- */
  function checkAddress(address) {
    const hit = OFFICIAL.find((o) => o.address === address);
    if (hit) {
      const label = hit.kind === "token" ? "Token on the explorer" : "Contract on the explorer";
      return show(
        "ok",
        `This is ${esc(hit.name)}.`,
        `<p>${code(address)} is on the official list: ${esc(hit.name)}, ${esc(hit.where)}.</p><p class="check-links">${explorerLink(hit.kind === "token" ? "token" : "address", address, label)}${hit.kind === "token" ? `<a href="${esc(Site.href("/token"))}">Token page</a>` : `<a href="${esc(Site.href("/docs/contracts"))}">Contract docs</a>`}</p>`,
      );
    }
    let near = null;
    for (const o of OFFICIAL) {
      const { s, e } = sharedEnds(address, o.address);
      if ((s >= 4 && e >= 4) || s >= 6 || e >= 6) near = near && near.score >= s + e ? near : { o, s, e, score: s + e };
    }
    if (near) {
      return show(
        "warn",
        `This address imitates ${esc(near.o.name)}.`,
        `<p>${code(address)} starts and ends like the official ${code(near.o.address)}, but it is a different address. Address poisoning works this way: a copy that looks right at a glance. Do not send to it or trade it.</p><p>Always compare the whole address, every character, with the one on the official list.</p>`,
      );
    }
    show("bad", "This address is not one of ours.", `<p>${code(address)} is not on the official list.</p>${notOfficialNote}`, `<p class="check-reading">Reading ${esc(mainnet.name)}…</p>`);
    readChain(address);
  }

  // What the address is on mainnet: a wallet or a contract, and for a token its symbol and name.
  function decodeString(hex) {
    const h = String(hex || "").replace(/^0x/, "");
    if (!h) return "";
    try {
      let bytes;
      if (h.length >= 128) {
        const off = parseInt(h.slice(0, 64), 16) * 2;
        const len = parseInt(h.slice(off, off + 64), 16);
        if (!Number.isSafeInteger(len) || len > 256) return "";
        bytes = h.slice(off + 64, off + 64 + len * 2);
      } else bytes = h.slice(0, 64).replace(/(00)+$/, ""); // bytes32 symbols
      const arr = new Uint8Array(bytes.match(/../g)?.map((b) => parseInt(b, 16)) || []);
      return new TextDecoder("utf-8", { fatal: false }).decode(arr).replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 64);
    } catch {
      return "";
    }
  }
  async function call(method, params, signal) {
    const res = await Site.rpcFetch(method, params, signal, mainnet.rpc);
    if (!res.ok) throw new Error(`RPC ${res.status}`);
    const json = await res.json();
    if (json.error) throw Object.assign(new Error(json.error.message || "RPC error"), { rpc: true });
    return json.result;
  }
  async function readChain(address) {
    const mine = ++run;
    controller?.abort();
    controller = new AbortController();
    const { signal } = controller;
    const extra = () => out.querySelector('[data-check="extra"]');
    try {
      const codeHex = await call("eth_getCode", [address, "latest"], signal);
      if (mine !== run) return;
      if (!codeHex || codeHex === "0x") {
        extra().innerHTML = `<p>On ${esc(mainnet.name)} it is a wallet, not a contract. Nobody from the project will ask you to send funds to a wallet.</p><p class="check-links">${explorerLink("address", address, "Address on the explorer")}</p>`;
        return;
      }
      const read = (data) => call("eth_call", [{ to: address, data }, "latest"], signal).then(decodeString, () => "");
      const [symbol, name] = await Promise.all([read("0x95d89b41"), read("0x06fdde03")]);
      if (mine !== run) return;
      if (!symbol && !name) {
        extra().innerHTML = `<p>On ${esc(mainnet.name)} it is a contract, not a token with a symbol, and not one of ${esc(String(OFFICIAL.length))} official contracts.</p><p class="check-links">${explorerLink("address", address, "Contract on the explorer")}</p>`;
        return;
      }
      const copies = tickerWord && (lower(symbol).includes(tickerWord) || lower(name).includes(tickerWord));
      if (copies) {
        out.dataset.state = "warn";
        out.querySelector(".check-state span").textContent = STATES.warn;
        out.querySelector("h3").textContent = `A different token that uses the ${ticker} name.`;
      }
      extra().innerHTML = `<p>On ${esc(mainnet.name)} it is a token: ${symbol ? `symbol ${code(symbol)}` : "no symbol"}${name ? `, name ${code(name)}` : ""}.${
        copies ? ` Its ${symbol && lower(symbol).includes(tickerWord) ? "ticker" : "name"} copies ${esc(ticker)}, but it is not the official contract. Other tokens on ${esc(mainnet.name)} use the same ticker: only the address tells them apart.` : ""
      }</p><p class="check-links">${explorerLink("token", address, "Token on the explorer")}${d.ca ? `<a href="${esc(Site.href("/token"))}">The official ${esc(ticker)} contract</a>` : ""}</p>`;
    } catch (err) {
      if (signal.aborted || mine !== run) return;
      const box = extra();
      if (box) box.innerHTML = `<p>${esc(mainnet.name)} could not be read just now, so the check could not say what this address is. The answer above still holds: it is not on the official list.</p>`;
    }
  }

  /* ---------- Links and handles ---------- */
  function looksLike(word, official) {
    const w = lower(word).replace(/[^a-z0-9]/g, "");
    const o = lower(official).replace(/[^a-z0-9]/g, "");
    return !!w && !!o && w !== o && (distance(w, o) <= 2 || w.includes("veriq"));
  }
  function checkHandle(raw) {
    const h = raw.replace(/^@+/, "");
    if (lower(h) === lower(xHandle)) {
      return show("ok", `@${esc(xHandle)} is the official X account.`, `<p class="check-links"><a href="${esc(d.x)}" target="_blank" rel="noopener noreferrer">${esc(d.x)}&nbsp;↗</a></p>`);
    }
    if (tgHandle && lower(h) === lower(tgHandle)) {
      return show("ok", `@${esc(tgHandle)} is the official Telegram group.`, `<p class="check-links"><a href="${esc(d.tg)}" target="_blank" rel="noopener noreferrer">${esc(d.tg)}&nbsp;↗</a></p>`);
    }
    const near = looksLike(h, xHandle) || (tgHandle && looksLike(h, tgHandle));
    show(
      near ? "warn" : "bad",
      near ? `@${esc(h)} looks like an official account, but it is not.` : `@${esc(h)} is not an official account.`,
      `<p>The official accounts are <strong>@${esc(xHandle)}</strong> on X${tgHandle ? ` and <strong>@${esc(tgHandle)}</strong> on Telegram` : ""}. Check the handle letter by letter: a copy often swaps, adds or drops one character.</p>${notOfficialNote}`,
    );
  }
  function checkUrl(raw) {
    let url;
    try {
      url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
    } catch {
      return show("hint", "That does not look like an address, a link or a handle.", `<p>Paste a contract address (0x and 40 characters), a link such as ${code(siteHost)} or an @handle.</p>`);
    }
    const host = lower(url.hostname).replace(/\.$/, "");
    const bare = host.replace(/^www\./, "");
    const parts = url.pathname.split("/").filter(Boolean);
    const first = lower(parts[0] || "");
    if (url.username || url.password) {
      return show("warn", "This link hides its real destination.", `<p>Text before an ${code("@")} in a link is a disguise: the link goes to ${code(host)}, not to the name in front of it.</p>${notOfficialNote}`);
    }
    if (bare === siteHost) {
      if (url.protocol !== "https:") return show("warn", "The right site, but not over HTTPS.", `<p>${esc(siteHost)} is served over HTTPS only. Open ${code(`https://${siteHost}`)} instead.</p>`);
      return show("ok", `${esc(host)} is the official website.`, `<p>The official site is ${code(siteHost)} (and ${code(`www.${siteHost}`)}), served over HTTPS.</p><p class="check-links"><a href="${esc(Site.href("/integrity"))}">Verify this site’s files</a></p>`);
    }
    if (host.split(".").some((label) => label.startsWith("xn--"))) {
      return show("warn", "This domain uses letters from another alphabet.", `<p>${code(host)} is written with characters that can look like Latin letters. It is not ${code(siteHost)}.</p>${notOfficialNote}`);
    }
    if (bare.endsWith(`.${siteHost}`) || bare.startsWith(`${siteHost}.`) || bare.includes(`${siteHost}-`)) {
      return show("warn", `This domain only contains ${esc(siteHost)}.`, `<p>${code(host)} is a different site that uses the official name as part of its own. The official site is exactly ${code(siteHost)}.</p>${notOfficialNote}`);
    }
    if (["x.com", "twitter.com", "mobile.twitter.com", "mobile.x.com"].includes(bare)) {
      if (!first) return show("hint", "That is X itself, not an account.", `<p>The official account is <strong>@${esc(xHandle)}</strong>.</p>`);
      return checkHandle(first);
    }
    if (["t.me", "telegram.me", "telegram.dog"].includes(bare)) {
      if (tgHandle && first === lower(tgHandle)) return checkHandle(first);
      return show(
        looksLike(first, tgHandle || xHandle) ? "warn" : "bad",
        "This is not the official Telegram group.",
        `<p>${tgHandle ? `The official group is ${code(`t.me/${tgHandle}`)}.` : "There is no official Telegram group."} Groups and bots with a similar name do not speak for the project.</p>${notOfficialNote}`,
      );
    }
    if (bare === "github.com") {
      const path = lower(`/${parts.slice(0, 2).join("/")}`);
      if (repoPath && (path === repoPath || (parts.length === 1 && first === repoOwner))) {
        return show("ok", "This is the official source code.", `<p class="check-links"><a href="${esc(d.repo)}" target="_blank" rel="noopener noreferrer">${esc(d.repo)}&nbsp;↗</a></p>`);
      }
      return show("bad", "This is not the official repository.", `<p>${repoPath ? `The official source code is ${code(d.repo.replace(/^https:\/\//, ""))}.` : ""} Forks and copies can change the code.</p>${notOfficialNote}`);
    }
    if (explorerHosts.includes(host)) {
      const addr = (url.pathname.match(/0x[0-9a-fA-F]{40}/) || [])[0];
      if (addr) return checkAddress(lower(addr));
      return show("info", "That is the block explorer.", `<p>The explorer itself is not part of the project. Paste a link to an address or a token on it, or the address itself.</p>`);
    }
    if (bare === "heyresearch.xyz") {
      return show(
        "info",
        "An independent record, not an official channel.",
        `<p>HEY Research Lab keeps a public record of the project, read from its public sources. It is independent: it does not speak for the project, and its page is not an audit.</p><p class="check-links"><a href="${esc(Site.href("/press#records"))}">Independent records</a></p>`,
      );
    }
    const addr = (raw.match(/0x[0-9a-fA-F]{40}/) || [])[0];
    const near = bare.includes("veriq") || distance(bare, siteHost) <= 2 || distance(bare.split(".")[0], siteHost.split(".")[0]) <= 2;
    show(
      near ? "warn" : "bad",
      near ? `${esc(host)} imitates the official name.` : `${esc(host)} is not an official site.`,
      `<p>The only official website is ${code(siteHost)}.${addr ? ` The link contains the address ${code(addr)}: paste it on its own to check it.` : ""}</p>${notOfficialNote}`,
    );
  }

  function check(value) {
    const raw = String(value || "").trim();
    run++;
    controller?.abort();
    if (!raw) return show("hint", "Paste something to check.", `<p>A contract address (0x…), a link or an @handle.</p>`);
    const address = Site.validAddress(raw) || Site.validAddress((raw.match(/^0x[0-9a-fA-F]{40}$/) || [])[0]);
    if (address) return checkAddress(address);
    if (/^0x[0-9a-f]*$/i.test(raw)) {
      return show("hint", "That is not a complete address.", `<p>An address is ${code("0x")} followed by 40 characters from 0 to 9 and a to f. This one has ${raw.length - 2}.</p>`);
    }
    if (/^@[A-Za-z0-9_]{1,32}$/.test(raw)) return checkHandle(raw);
    if (/^[A-Za-z0-9_]{3,32}$/.test(raw) && !raw.includes(".")) return checkHandle(raw);
    return checkUrl(raw);
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    check(input.value);
    try {
      const url = new URL(location.href);
      if (input.value.trim()) url.searchParams.set("q", input.value.trim());
      else url.searchParams.delete("q");
      history.replaceState(history.state, "", url);
    } catch {}
  });
  root.querySelectorAll("[data-check-example]").forEach((button) =>
    button.addEventListener("click", () => {
      input.value = button.dataset.checkExample;
      form.requestSubmit();
    }),
  );
  const q = new URLSearchParams(location.search).get("q");
  if (q) {
    input.value = q.slice(0, 400);
    check(input.value);
  }
})();
