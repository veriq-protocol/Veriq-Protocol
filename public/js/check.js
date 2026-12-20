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
  const live = $("live");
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
  const testnetName = Site.NETWORKS?.testnet?.name || "the testnet";
  const hostOf = (u) => {
    try {
      return new URL(u).hostname;
    } catch {
      return "";
    }
  };
  const testnetHost = hostOf(d.testnetExplorer);
  const explorerHosts = [hostOf(d.explorer), testnetHost].filter(Boolean);
  // An address inside a link or text: exactly 40 hex characters, so a 64-character transaction hash is not read as one.
  const ADDRESS_IN_TEXT = /0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/;

  const OFFICIAL = [
    d.ca && { key: "ca", address: lower(d.ca), name: `the ${ticker} token contract`, where: `${mainnet.name} only`, kind: "token" },
    { key: "verifier", address: lower(d.verifier), name: "the ML-DSA-44 verifier contract", where: "the same address on mainnet and testnet", kind: "address" },
    { key: "registry", address: lower(d.registry), name: "the identity registry contract", where: "the same address on mainnet and testnet", kind: "address" },
    { key: "vault", address: lower(d.vault), name: "the vault contract", where: "the same address on mainnet and testnet", kind: "address" },
    d.bond && { key: "bond", address: lower(d.bond), name: "the token bond contract", where: `${mainnet.name} only`, kind: "address" },
    d.agents && { key: "agents", address: lower(d.agents), name: "the agent launchpad contract (version 4, a Uniswap v4 pool per agent and a 1% platform fee)", where: "the same address on mainnet and testnet", kind: "address" },
    d.agentsV3 && { key: "agentsV3", address: lower(d.agentsV3), name: "version 3 of the agent launchpad contract, whose agents keep their own Uniswap v4 pools without the platform fee", where: "the same address on mainnet and testnet", kind: "address" },
    d.agentsV2 && { key: "agentsV2", address: lower(d.agentsV2), name: "version 2 of the agent launchpad contract, whose agents keep their own curve", where: `${mainnet.name} only`, kind: "address" },
    d.agentsV1 && { key: "agentsV1", address: lower(d.agentsV1), name: "version 1 of the agent launchpad contract, replaced by the later versions", where: `${mainnet.name} only`, kind: "address" },
  ].filter((o) => o && /^0x[0-9a-f]{40}$/.test(o.address));

  const explorerLink = (kind, address, label, base = mainnet.explorer) =>
    `<a href="${esc(`${String(base).replace(/\/$/, "")}/${kind}/${address}`)}" target="_blank" rel="noopener noreferrer">${esc(label)}&nbsp;↗</a>`;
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
    announce();
  }
  // Screen readers: the answer box appears with its content already in it, which a live region
  // inside it would not announce. A separate, always-present live region gets the verdict a moment
  // after it is emptied, so every answer is read out, the first one included.
  let announceTimer = 0;
  function announce() {
    if (!live) return;
    const text = `${out.querySelector(".check-state span")?.textContent || ""}: ${out.querySelector("h3")?.textContent || ""}`;
    live.textContent = "";
    clearTimeout(announceTimer);
    announceTimer = setTimeout(() => (live.textContent = text), 150);
  }
  const notOfficialNote = `<p>It is not on the official list below, so it does not speak for ${esc(document.title.split("|").pop().trim())}. Do not connect a wallet, sign or send anything because of it.</p>`;

  /* ---------- Addresses ---------- */
  // testnet: the address came from a link to the testnet explorer. The token and the bond exist on
  // mainnet only, and testnet tokens have no value, so the answer says which network the link is on.
  function checkAddress(address, testnet = false) {
    const hit = OFFICIAL.find((o) => o.address === address);
    if (hit && testnet) {
      const mainnetOnly = hit.key === "ca" || hit.key === "bond";
      if (mainnetOnly) {
        return show(
          "hint",
          `This link is to ${esc(testnetName)}, and ${esc(hit.name)} is on ${esc(mainnet.name)} only.`,
          `<p>${code(address)} is ${esc(hit.name)}, but only on ${esc(mainnet.name)}. On the testnet this address is not the official contract, and testnet tokens have no value. Open it on the ${esc(mainnet.name)} explorer instead.</p><p class="check-links">${explorerLink(hit.kind === "token" ? "token" : "address", address, `${mainnet.name} explorer`)}</p>`,
        );
      }
      return show(
        "ok",
        `This is ${esc(hit.name)}, on ${esc(testnetName)}.`,
        `<p>${code(address)} is on the official list: ${esc(hit.name)}, ${esc(hit.where)}. The link is to the testnet, where tokens and ETH have no value.</p><p class="check-links">${explorerLink("address", address, "Contract on the testnet explorer", d.testnetExplorer)}<a href="${esc(Site.href("/docs/contracts"))}">Contract docs</a></p>`,
      );
    }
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
    if (testnet) {
      return show(
        "bad",
        "This address is not one of ours.",
        `<p>${code(address)} is not on the official list. The link is to ${esc(testnetName)}, where tokens have no value.</p>${notOfficialNote}`,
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
        const off = Number.parseInt(h.slice(0, 64), 16) * 2;
        const len = Number.parseInt(h.slice(off, off + 64), 16);
        if (!Number.isSafeInteger(off) || !Number.isFinite(len)) return "";
        // A very long string is cut to its first 256 bytes rather than dropped, so a padded copy is still named.
        bytes = h.slice(off + 64, off + 64 + Math.min(len, 256) * 2);
      } else bytes = h.slice(0, 64).replace(/(00)+$/, ""); // bytes32 symbols
      const arr = new Uint8Array(bytes.match(/../g)?.map((b) => Number.parseInt(b, 16)) || []);
      return new TextDecoder("utf-8", { fatal: false }).decode(arr).replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim().slice(0, 200);
    } catch {
      return "";
    }
  }
  // Invisible characters: zero-width and direction marks (Unicode format characters) and Hangul fillers.
  const HIDDEN = /[\p{Cf}͏ᅟᅠㅤﾠ]/gu;
  const hasHidden = (s) => new RegExp(HIDDEN.source, "u").test(s);
  // Letters from other alphabets that look like Latin ones, and digits used as letters.
  const CONFUSABLE = {
    а: "a", в: "b", г: "r", ԁ: "d", е: "e", һ: "h", і: "i", ј: "j", к: "k", ӏ: "l", м: "m", н: "h", о: "o", р: "p", ԛ: "q", с: "c", ѕ: "s", т: "t", у: "y", ү: "y", х: "x", ѵ: "v", ԝ: "w",
    α: "a", β: "b", γ: "y", ε: "e", η: "n", ι: "i", κ: "k", ν: "v", ο: "o", ρ: "p", τ: "t", υ: "u", χ: "x",
    ı: "i", ɩ: "i", ʀ: "r", ɑ: "a", ɡ: "g", ℓ: "l", օ: "o", ս: "u", զ: "q",
    0: "o", 1: "i", 3: "e", 4: "a", 5: "s", 7: "t",
  };
  // The plain Latin skeleton of a symbol or name, for comparing it with the ticker.
  const skeleton = (s) =>
    [...lower(String(s).normalize("NFKD").replace(/\p{M}/gu, "").replace(HIDDEN, ""))]
      .map((c) => CONFUSABLE[c] || c)
      .join("")
      .replace(/[^a-z0-9]/g, "");
  // What is shown: without invisible characters, and cut to a readable length.
  const visible = (s) => {
    const t = String(s).replace(HIDDEN, "");
    return t.length > 64 ? `${t.slice(0, 63)}…` : t;
  };
  async function call(method, params, signal) {
    const res = await Site.rpcFetch(method, params, signal, mainnet.rpc);
    if (!res.ok) throw new Error(`RPC ${res.status}`);
    const json = await res.json();
    if (json.error) throw Object.assign(new Error(json.error.message || "RPC error"), { rpc: true, code: json.error.code });
    return json.result;
  }
  // A JSON-RPC error from running the call (a revert: the contract has no symbol) is an answer; a
  // rate limit, a busy node or a failed request is not, and must not be read as "no symbol".
  const capacityError = (err) => [-32005, -32029, -32090].includes(err?.code) || /rate|limit|too many|timeout|timed out|busy|unavailable|capacity/i.test(String(err?.message || ""));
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
      const read = (data) =>
        call("eth_call", [{ to: address, data }, "latest"], signal).then(decodeString, (err) => {
          if (err?.rpc && !capacityError(err)) return "";
          throw err;
        });
      const [symbol, name, agent] = await Promise.all([read("0x95d89b41"), read("0x06fdde03"), agentToken(address, signal)]);
      if (mine !== run) return;
      if (agent) return showAgentToken(address, agent, symbol, name);
      if (!visible(symbol) && !visible(name)) {
        extra().innerHTML = `<p>On ${esc(mainnet.name)} it is a contract, not a token with a symbol, and not one of ${esc(String(OFFICIAL.length))} official contracts.</p><p class="check-links">${explorerLink("address", address, "Contract on the explorer")}</p>`;
        return;
      }
      // A right-to-left override shows the text backwards, so the reversed text is checked as well.
      const shows = (s) => {
        const k = skeleton(s);
        return k.includes(tickerWord) || (/[\u202e\u2067]/.test(s) && [...k].reverse().join("").includes(tickerWord));
      };
      const copiesSymbol = !!tickerWord && shows(symbol);
      const copiesName = !!tickerWord && shows(name);
      const copies = copiesSymbol || copiesName;
      const copied = copiesSymbol ? symbol : name;
      // The copy is disguised when the plain text does not contain the ticker: other alphabets, invisible characters or digits for letters.
      const disguised = copies && !lower(copied).includes(tickerWord);
      const hidden = hasHidden(symbol) || hasHidden(name);
      if (copies) {
        out.dataset.state = "warn";
        out.querySelector(".check-state span").textContent = STATES.warn;
        out.querySelector("h3").textContent = `A different token that uses the ${ticker} name.`;
        announce();
      }
      extra().innerHTML = `<p>On ${esc(mainnet.name)} it is a token: ${visible(symbol) ? `symbol ${code(visible(symbol))}` : "no symbol"}${visible(name) ? `, name ${code(visible(name))}` : ""}.${
        copies
          ? ` Its ${copiesSymbol ? "ticker" : "name"} copies ${esc(ticker)}${disguised ? ", disguised with look-alike letters, hidden characters or separators" : ""}, but it is not the official contract. Other tokens on ${esc(mainnet.name)} use the same ticker: only the address tells them apart.`
          : ""
      }${hidden && !disguised ? " Its symbol or name contains invisible characters, a trick used to make a copy look different or the same." : ""}</p><p class="check-links">${explorerLink("token", address, "Token on the explorer")}${d.ca ? `<a href="${esc(Site.href("/token"))}">The official ${esc(ticker)} contract</a>` : ""}</p>`;
    } catch (err) {
      if (signal.aborted || mine !== run) return;
      const box = extra();
      if (box) box.innerHTML = `<p>${esc(mainnet.name)} could not be read just now, so the check could not say what this address is. The answer above still holds: it is not on the official list.</p>`;
    }
  }

  // An agent token: a token whose agents() names one of the official launchpads (version 4 or 3, or version 2
  // or 1 on mainnet). It is genuine only if that launchpad lists that very address as the token of the agent
  // with its ticker. Returns null for any other contract, { id, version } for a genuine agent token,
  // { id: null } for one that only claims to be.
  async function agentToken(address, signal) {
    const pads = [lower(d.agents || ""), lower(d.agentsV3 || ""), lower(d.agentsV2 || ""), lower(d.agentsV1 || "")].filter((a) => /^0x[0-9a-f]{40}$/.test(a));
    const V = window.Veriq;
    if (!pads.length || !V?.keccak) return null;
    const word = (hex, i) => String(hex || "").replace(/^0x/, "").slice(i * 64, (i + 1) * 64);
    const quiet = (p) => p.catch((err) => (err?.rpc && !capacityError(err) ? "0x" : Promise.reject(err)));
    const named = await quiet(call("eth_call", [{ to: address, data: "0x58516661" }, "latest"], signal)); // agents()
    const launchpad = word(named, 0).length === 64 ? lower("0x" + word(named, 0).slice(24)) : "";
    if (!pads.includes(launchpad)) return null;
    const version = launchpad === lower(d.agentsV1 || "-") ? 1 : launchpad === lower(d.agentsV2 || "-") ? 2 : launchpad === lower(d.agentsV3 || "-") ? 3 : 4;
    const symbolHex = await quiet(call("eth_call", [{ to: address, data: "0x95d89b41" }, "latest"], signal));
    const symbol = decodeString(symbolHex);
    if (!/^[A-Z0-9]{1,10}$/.test(symbol)) return { id: null };
    const hash = V.toHex(V.keccak(V.utf8(symbol)));
    const listed = await call("eth_call", [{ to: launchpad, data: "0x5de209bd" + hash }, "latest"], signal); // agentOfSymbol(bytes32)
    const n = BigInt("0x" + (word(listed, 0) || "0"));
    if (n === 0n) return { id: null };
    const id = n - 1n;
    const rec = await call("eth_call", [{ to: launchpad, data: "0xedb1e63d" + id.toString(16).padStart(64, "0") }, "latest"], signal); // agentAt(uint256)
    // The Agent struct is returned behind one offset word; its first field is the token.
    return lower("0x" + word(rec, 1).slice(24)) === address ? { id: Number(id), version } : { id: null };
  }
  function showAgentToken(address, agent, symbol, name) {
    const brand = esc(document.title.split("|").pop().trim());
    const label = `${visible(symbol) ? code("$" + visible(symbol)) : "a token"}${visible(name) ? ` (${esc(visible(name))})` : ""}`;
    if (agent.id === null) {
      return show(
        "warn",
        "A token that claims to come from the agent launchpad, but the launchpad does not list it.",
        `<p>${code(address)} names the official agent launchpad as its maker, but the launchpad has no agent with this token. It is a copy made to look like an agent token. Do not trade it.</p>`,
        `<p class="check-links">${explorerLink("token", address, "Token on the explorer")}<a href="${esc(Site.href("/agents"))}">The agent list</a></p>`,
      );
    }
    if (agent.version === 1)
      return show(
        "info",
        `Agent #${agent.id}’s token, launched on version 1 of the ${brand} agent launchpad.`,
        `<p>${code(address)} is ${label}, the token of agent #${agent.id} on version 1 of the launchpad on ${esc(mainnet.name)}. That launchpad lists it, so it is a genuine agent token. Version 1 still works on-chain, but this site shows the agents of the later versions only.</p><p>Anyone can launch an agent. ${brand} does not review agents, what they post or their tokens, and an agent token is not ${esc(ticker || "the project token")}.</p>`,
        `<p class="check-links">${explorerLink("token", address, "Token on the explorer")}${explorerLink("address", d.agentsV1, "Launchpad, version 1")}</p>`,
      );
    const v2 = agent.version === 2;
    const older = agent.version < 4 ? `version ${agent.version} of ` : "";
    const pad = { 2: d.agentsV2, 3: d.agentsV3 }[agent.version];
    show(
      "info",
      `Agent #${agent.id}’s token, launched on ${older}the ${brand} agent launchpad.`,
      `<p>${code(address)} is ${label}, the token of agent #${agent.id} on ${older ? older + "the launchpad on " : ""}${esc(mainnet.name)}. The launchpad lists it, so it is a genuine agent token.</p><p>Anyone can launch an agent. ${brand} does not review agents, what they post or their tokens, and an agent token is not ${esc(ticker || "the project token")}. Its price moves with every trade ${v2 ? "on its curve" : "in its Uniswap v4 pool"}.</p>`,
      `<p class="check-links"><a href="${esc(Site.href(`/agent?${v2 ? "" : `v=${agent.version}&`}id=${agent.id}${Site.NETWORK === "mainnet" ? "" : "&network=mainnet"}`))}">Agent #${agent.id}</a>${explorerLink("token", address, "Token on the explorer")}${pad ? explorerLink("address", pad, `Launchpad, version ${agent.version}`) : ""}</p>`,
    );
  }

  /* ---------- Links and handles ---------- */
  function looksLike(word, official) {
    const w = lower(word).replace(/[^a-z0-9]/g, "");
    const o = lower(official).replace(/[^a-z0-9]/g, "");
    return !!w && !!o && w !== o && (distance(w, o) <= 2 || w.includes("veriq"));
  }
  const profileLink = (url) => `<p class="check-links"><a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(url)}&nbsp;↗</a></p>`;
  // on: "x" for an X link, "tg" for a Telegram link, empty for a bare @handle. A name is official on
  // its own platform only: an X account with the Telegram group's name (or the reverse) is a copy.
  function checkHandle(raw, on = "", post = false) {
    const h = raw.replace(/^@+/, "");
    const isX = !!xHandle && lower(h) === lower(xHandle);
    const isTg = !!tgHandle && lower(h) === lower(tgHandle);
    if (on === "x" && isX) {
      const postNote = post ? `<p>This is a link to a post. X opens any post at a link like this, whatever account name the link carries: check that the post on the page is by <strong>@${esc(xHandle)}</strong>.</p>` : "";
      return show("ok", `@${esc(xHandle)} is the official X account.`, `${postNote}${profileLink(d.x)}`);
    }
    if (on === "tg" && isTg) return show("ok", `t.me/${esc(tgHandle)} is the official Telegram group.`, profileLink(d.tg));
    if (on === "x" && isTg) {
      return show(
        "warn",
        `@${esc(tgHandle)} on X is not an official account.`,
        `<p>${code(tgHandle)} is the name of the official Telegram group, ${code(`t.me/${tgHandle}`)}, and it is official only there. On X, the official account is <strong>@${esc(xHandle)}</strong>. An X account that uses the Telegram group’s name does not speak for the project.</p>${notOfficialNote}`,
      );
    }
    if (!on && (isX || isTg)) {
      const here = isX ? { name: "X", url: d.x, label: `@${xHandle}`, what: "account" } : { name: "Telegram", url: d.tg, label: `t.me/${tgHandle}`, what: "group" };
      const there = isX ? (tgHandle ? { name: "Telegram", label: `t.me/${tgHandle}`, what: "group" } : null) : { name: "X", label: `@${xHandle}`, what: "account" };
      return show(
        "hint",
        `@${esc(isX ? xHandle : tgHandle)} is official on ${here.name} only.`,
        `<p>On ${here.name}, ${code(here.label)} is the project’s official ${here.what}.${
          there ? ` On ${there.name}, the official ${there.what} is ${code(there.label)}: a ${there.name} account called @${esc(h)} is not the project.` : ""
        } Where did you see this name? Paste the link to the profile to be sure.</p>${profileLink(here.url)}`,
      );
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
      if (url.protocol !== "https:") {
        return show(
          "hint",
          "The official domain, but this link is not over HTTPS.",
          `<p>${code(siteHost)} is the official website. This link starts with ${code(`${url.protocol}//`)}, so it is not encrypted until the site sends you on to HTTPS, and on an untrusted network it could be changed on the way. Type ${code(`https://${siteHost}`)} yourself or use a bookmark.</p>`,
        );
      }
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
      return checkHandle(first, "x", lower(parts[1] || "") === "status");
    }
    if (["t.me", "telegram.me", "telegram.dog"].includes(bare)) {
      if (tgHandle && first === lower(tgHandle)) return checkHandle(first, "tg");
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
      if (first === "tx") {
        return show(
          "hint",
          "That is a transaction, not an address.",
          `<p>A transaction link shows one transfer or contract call. To check where it went, open it and paste the address of the contract or wallet on its own.</p>`,
        );
      }
      const addr = (url.pathname.match(ADDRESS_IN_TEXT) || [])[0];
      if (addr) return checkAddress(lower(addr), !!testnetHost && host === testnetHost);
      return show("info", "That is the block explorer.", `<p>The explorer itself is not part of the project. Paste a link to an address or a token on it, or the address itself.</p>`);
    }
    if (bare === "heyresearch.xyz") {
      return show(
        "info",
        "An independent record, not an official channel.",
        `<p>HEY Research Lab keeps a public record of the project, read from its public sources. It is independent: it does not speak for the project, and its page is not an audit.</p><p class="check-links"><a href="${esc(Site.href("/press#records"))}">Independent records</a></p>`,
      );
    }
    const addr = (raw.match(ADDRESS_IN_TEXT) || [])[0];
    const near = bare.includes("veriq") || distance(bare, siteHost) <= 2 || distance(bare.split(".")[0], siteHost.split(".")[0]) <= 2;
    show(
      near ? "warn" : "bad",
      near ? `${esc(host)} imitates the official name.` : `${esc(host)} is not an official site.`,
      `<p>The only official website is ${code(siteHost)}.${addr ? ` The link contains the address ${code(addr)}: paste it on its own to check it.` : ""}</p>${notOfficialNote}`,
    );
  }

  // The ticker on its own ($VERIQ or VERIQ): anyone can create a token with the same symbol.
  function checkTicker() {
    return show(
      "hint",
      `${esc(ticker)} is the ticker, and a ticker can be copied.`,
      `<p>Anyone can create a token with the symbol ${code(ticker)}. On ${esc(mainnet.name)}, the official ${esc(ticker)} is only the contract ${code(d.ca)}. Check the contract address, never the name or the symbol.</p><p class="check-links">${explorerLink("token", lower(d.ca), "Official token on the explorer")}<a href="${esc(Site.href("/token"))}">Token page</a></p>`,
    );
  }

  function check(value) {
    // An upper-case 0X prefix is the same address.
    const raw = String(value || "")
      .trim()
      .replace(/^0X(?=[0-9a-fA-F]*$)/, "0x");
    run++;
    controller?.abort();
    if (!raw) return show("hint", "Paste something to check.", `<p>A contract address (0x…), a link or an @handle.</p>`);
    const address = Site.validAddress(raw);
    if (address) return checkAddress(address);
    if (d.ca && tickerWord && lower(raw).replace(/^\$/, "") === tickerWord) return checkTicker();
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
  const q = new URLSearchParams(Site.search()).get("q"); // also inside the single-file bundle
  if (q) {
    input.value = q.slice(0, 400);
    check(input.value);
  }
})();
