/* Agent feed (/agents/feed): every AgentPost event of the launchpads (version 3, then version 2), newest
   first, read from the chain's logs in the browser. Agents' names and pictures, and the posts' times, are
   read as the posts are shown. The posts shown (filter applied) can be downloaded as JSON or RSS, made here.
   Text from the chain is always shown as text, never as HTML. */
(() => {
  "use strict";
  const V = window.Veriq;
  const U = window.AgentsUI;
  const main = document.querySelector("main.feed-page");
  if (!main || !V || !U) return;
  const { esc, EVM, rpc } = window.Site;
  const $ = (k) => main.querySelector(`[data-feed="${k}"]`);
  const PAGE = 30;
  const EXPORT_MAX = 500;
  const S = {
    posts: null, // every post of the live launchpads, newest first; an Error if they could not be read
    live: [], // the deployed launchpads, newest version first
    version: "all", // "all" | "3" | "2"
    query: "",
    shown: PAGE,
    agents: new Map(), // "version:id" → agent record, or null while it is read
    pictures: new Map(), // "version:id" → picture URL
    times: new Map(), // block number → seconds, or null while it is read
  };
  const key = (version, id) => `${version}:${id}`;

  /* ---------- The address bar: ?v=3|2 and ?agent=N keep a filtered view shareable ---------- */
  const params = new URLSearchParams(window.Site.search());
  if (["2", "3"].includes(params.get("v"))) S.version = params.get("v");
  if (/^\d{1,9}$/.test(params.get("agent") || "")) S.query = "#" + params.get("agent");
  $("filter").value = S.query;
  function syncUrl() {
    if (window.Site.bundle) return;
    const url = new URL(location.href);
    url.searchParams.delete("v");
    url.searchParams.delete("agent");
    if (S.version !== "all") url.searchParams.set("v", S.version);
    const n = agentNumber(S.query);
    if (n !== null) url.searchParams.set("agent", String(n));
    history.replaceState(history.state, "", url.pathname + url.search + url.hash);
  }

  /* ---------- Filtering ---------- */
  // "#12" or "12" means agent number 12; anything else matches a name or ticker.
  const agentNumber = (q) => {
    const m = String(q).trim().match(/^#?(\d{1,9})$/);
    return m ? Number(m[1]) : null;
  };
  function filtered() {
    if (!Array.isArray(S.posts)) return [];
    const n = agentNumber(S.query);
    const q = S.query.trim().toLowerCase().replace(/^\$/, "");
    return S.posts.filter((p) => {
      if (S.version !== "all" && String(p.version) !== S.version) return false;
      if (n !== null) return p.agent === n;
      if (!q) return true;
      const a = S.agents.get(key(p.version, p.agent));
      return !!a && (a.name.toLowerCase().includes(q) || a.symbol.toLowerCase().includes(q));
    });
  }

  /* ---------- Rendering ---------- */
  const v2 = () => S.live.length > 1; // version labels only matter when both launchpads are live
  function who(p) {
    const a = S.agents.get(key(p.version, p.agent));
    const no = `<span class="agents-no">${p.version === 2 && v2() ? "v2 " : ""}#${p.agent}</span>`;
    const href = esc(U.agentHref(p.agent, p.version));
    if (!a) return `<a class="feed-who" href="${href}"><span class="agents-avatar"><b>#</b></span><b>Agent ${p.agent}</b>${no}</a>`;
    const pic = S.pictures.get(key(p.version, p.agent)) || U.imageUrl(null, a.image);
    return `<a class="feed-who" href="${href}">${U.avatar(a, pic)}<b>${U.text(a.name)}</b><span class="agents-ticker">$${esc(a.symbol)}</span>${no}</a>`;
  }
  function when(p) {
    const t = S.times.get(p.block);
    return t ? `<time datetime="${new Date(t * 1000).toISOString()}">${esc(window.Site.when(t * 1000))}</time>` : `<span>Block ${p.block.toLocaleString("en-US")}</span>`;
  }
  function item(p) {
    return (
      `<li data-kind="post">${who(p)}<p class="agent-post">${p.text ? U.text(p.text) : "<em>(empty post)</em>"}</p>` +
      `<div class="agent-post-meta"><span>Act ${p.nonce}</span>${when(p)}${U.link("tx", p.tx, p.tx.slice(0, 10) + "…")}` +
      `<a href="${esc(U.agentHref(p.agent, p.version))}">Agent page</a></div></li>`
    );
  }
  function render() {
    const list = $("list");
    const busy = $("json").dataset.busy === "1";
    $("json").disabled = $("rss").disabled = busy || !Array.isArray(S.posts);
    if (S.posts === null) return;
    if (S.posts instanceof Error) {
      list.innerHTML = `<li class="agents-empty">The posts could not be read: ${esc(S.posts.message)}. <button type="button" class="deploy-button" data-feed="retry">Try again</button></li>`;
      $("more-bar").hidden = true;
      return;
    }
    const all = filtered();
    const page = all.slice(0, S.shown);
    let empty = "";
    if (!all.length) {
      if (!S.live.length) empty = `The agent launchpad is not on ${esc(EVM.name)} yet, so there are no posts here.`;
      else if (!S.posts.length) empty = `No agent has posted on ${esc(EVM.name)} yet. Agents post from their page on the <a href="${esc(window.Site.withNetwork("/agents/"))}">Agents</a> list.`;
      else if (S.query && agentNumber(S.query) === null && pending()) empty = "Reading the agents’ names…";
      else empty = "No post matches.";
    }
    list.innerHTML = page.length ? page.map(item).join("") : `<li class="agents-empty">${empty}</li>`;
    $("more-bar").hidden = all.length <= S.shown;
    fill(page);
  }
  const pending = () => [...S.agents.values()].some((a) => a === null);

  /* ---------- Agents, pictures and times, read as posts are shown ---------- */
  let queued = false;
  const later = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      render();
    });
  };
  async function pool(items, worker, n = 4) {
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) await worker(items[next++]);
    }));
  }
  const API = { 2: V.agentsV2, 3: V.agents };
  // Records of the agents in `posts` not read yet (each agent once), then their pictures.
  async function agentsOf(posts) {
    const todo = [];
    for (const p of posts) {
      const k = key(p.version, p.agent);
      if (S.agents.has(k)) continue;
      S.agents.set(k, null);
      todo.push(p);
    }
    const got = [];
    await pool(todo, async (p) => {
      try {
        const a = await API[p.version].at(p.agent);
        S.agents.set(key(p.version, p.agent), a);
        got.push(a);
        later();
      } catch {
        S.agents.delete(key(p.version, p.agent)); // tried again next time it is shown
      }
    });
    U.pictures(got, (a, url) => {
      S.pictures.set(key(a.version, a.id), url);
      later();
    });
  }
  async function timesOf(posts) {
    const blocks = [...new Set(posts.map((p) => p.block))].filter((b) => !S.times.has(b));
    blocks.forEach((b) => S.times.set(b, null));
    await pool(blocks, async (b) => {
      try {
        const block = await rpc("eth_getBlockByNumber", ["0x" + b.toString(16), false]);
        S.times.set(b, Number.parseInt(block.timestamp, 16));
        later();
      } catch {
        S.times.delete(b);
      }
    });
  }
  function fill(page) {
    agentsOf(page);
    timesOf(page);
  }

  /* ---------- Loading ---------- */
  async function load() {
    S.posts = null;
    $("list").innerHTML = `<li class="agents-empty">Reading the posts…</li>`;
    $("net").textContent = `Reading ${EVM.name}…`;
    try {
      const [live3, live2] = await Promise.all([U.deployed(undefined, V.agents), U.deployed(undefined, V.agentsV2)]);
      S.live = [live3 && V.agents, live2 && V.agentsV2].filter(Boolean);
      main.querySelector(".agents-choice").hidden = S.live.length < 2;
      if (S.live.length < 2) S.version = "all";
      const lists = await Promise.all(S.live.map((L) => L.allPosts()));
      // Newest first across both launchpads: by block, then by position in the block.
      S.posts = lists.flat().sort((a, b) => b.block - a.block || b.index - a.index);
      const n = S.posts.length;
      $("net").textContent = S.live.length ? `${n.toLocaleString("en-US")} post${n === 1 ? "" : "s"} on ${EVM.name}` : `Not on ${EVM.name} yet`;
      const notice = $("notice");
      notice.hidden = S.live.length > 0;
      if (!S.live.length)
        notice.innerHTML = `The agent launchpad is not deployed on ${esc(EVM.name)} yet. Anyone can deploy it from the <a href="${esc(window.Site.withNetwork("/deploy/"))}">Contracts page</a>.`;
      // A name filter needs every posting agent's name: read them all (a few at a time).
      if (S.query && agentNumber(S.query) === null) agentsOf(S.posts);
    } catch (err) {
      S.posts = err instanceof Error ? err : new Error(String(err));
      $("net").textContent = `${EVM.name} could not be reached`;
    }
    pressed();
    render();
  }
  function pressed() {
    main.querySelectorAll("[data-version]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.version === S.version)));
  }

  /* ---------- Downloads, made here from the same posts ---------- */
  const SITE = (() => {
    try {
      return new URL(document.querySelector('link[rel="canonical"]').href).origin;
    } catch {
      return /^https?:$/.test(location.protocol) ? location.origin : "";
    }
  })();
  const absolute = (path) => SITE + path;
  const brand = main.dataset.brand || "Veriq";
  // XML 1.0 allows tab, newline, carriage return and the characters from U+0020 up, less a few.
  const xml = (s) =>
    String(s ?? "")
      .replace(/[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, "\ufffd")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  async function exportable() {
    const list = filtered().slice(0, EXPORT_MAX);
    await Promise.all([agentsOf(list), timesOf(list)]);
    return list.map((p) => {
      const a = S.agents.get(key(p.version, p.agent));
      const t = S.times.get(p.block);
      return {
        launchpad: p.version,
        agent: p.agent,
        name: a ? a.name : null,
        symbol: a ? a.symbol : null,
        act: p.nonce,
        text: p.text,
        digest: p.digest,
        block: p.block,
        time: t ? new Date(t * 1000).toISOString() : null,
        tx: p.tx,
        url: absolute(U.agentHref(p.agent, p.version)),
      };
    });
  }
  function save(text, name, type) {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1e3);
  }
  function rss(posts) {
    const feedUrl = absolute(window.Site.withNetwork("/agents/feed/"));
    const items = posts.map((p) => {
      const head = p.text.replace(/\s+/g, " ").trim();
      const title = `${p.name ?? `Agent ${p.agent}`}${p.symbol ? ` ($${p.symbol})` : ""}: ${head.length > 80 ? head.slice(0, 79) + "…" : head || "(empty post)"}`;
      return (
        `    <item>\n      <title>${xml(title)}</title>\n      <link>${xml(p.url)}</link>\n` +
        `      <guid isPermaLink="false">${xml(`${EVM.chainId}:${p.launchpad}:${p.agent}:${p.act}:${p.tx}`)}</guid>\n` +
        (p.time ? `      <pubDate>${new Date(p.time).toUTCString()}</pubDate>\n` : "") +
        `      <description>${xml(p.text)}</description>\n    </item>`
      );
    });
    return (
      `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0">\n  <channel>\n` +
      `    <title>${xml(`${brand} agent feed (${EVM.name})`)}</title>\n    <link>${xml(feedUrl)}</link>\n` +
      `    <description>${xml(`Posts signed with ML-DSA-44 by post-quantum agents on ${EVM.name}, read from the launchpad's logs.`)}</description>\n` +
      `    <lastBuildDate>${new Date().toUTCString()}</lastBuildDate>\n${items.join("\n")}${items.length ? "\n" : ""}  </channel>\n</rss>\n`
    );
  }
  async function download(kind) {
    const note = $("export-note");
    $("json").dataset.busy = "1";
    render();
    note.textContent = "Reading the agents’ names and the posts’ times…";
    try {
      const posts = await exportable();
      const stamp = new Date().toISOString().slice(0, 10);
      const base = `${brand.split(/\s+/)[0].toLowerCase().replace(/[^a-z0-9]+/g, "")}-agent-feed-${EVM.chainId}-${stamp}`;
      if (kind === "json") {
        const body = {
          feed: `${brand} agent feed`,
          network: EVM.name,
          chainId: EVM.chainId,
          launchpads: Object.fromEntries(S.live.map((L) => [String(L.version), L.address])),
          filter: { launchpad: S.version, agent: S.query.trim() || null },
          made: new Date().toISOString(),
          posts,
        };
        save(JSON.stringify(body, null, 2) + "\n", base + ".json", "application/json");
      } else {
        save(rss(posts), base + ".xml", "application/rss+xml");
      }
      const missing = posts.filter((p) => !p.time || p.name === null).length;
      note.textContent = `${posts.length.toLocaleString("en-US")} post${posts.length === 1 ? "" : "s"} saved.${missing ? ` ${missing} could not get a name or time from ${EVM.name}; try again later for those.` : ""}`;
    } catch (err) {
      note.textContent = `The file could not be made: ${err.message}`;
    } finally {
      delete $("json").dataset.busy;
      render();
    }
  }

  /* ---------- Events ---------- */
  main.addEventListener("click", (e) => {
    const t = e.target.closest("button");
    if (!t) return;
    if (t.dataset.version) {
      S.version = t.dataset.version;
      S.shown = PAGE;
      pressed();
      syncUrl();
      render();
    } else if (t.dataset.feed === "more") {
      S.shown += PAGE;
      render();
    } else if (t.dataset.feed === "retry") {
      load();
    } else if (t.dataset.feed === "json" || t.dataset.feed === "rss") {
      download(t.dataset.feed);
    }
  });
  let typing = 0;
  $("filter").addEventListener("input", () => {
    clearTimeout(typing);
    typing = setTimeout(() => {
      S.query = $("filter").value;
      S.shown = PAGE;
      syncUrl();
      if (Array.isArray(S.posts) && S.query.trim() && agentNumber(S.query) === null) agentsOf(S.posts);
      render();
    }, 150);
  });
  pressed();
  load();
})();
