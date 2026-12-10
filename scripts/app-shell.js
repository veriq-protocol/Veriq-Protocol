/* All-in-one HTML file: router.
   Every page of the site is stored in this one file. The page being viewed is
   drawn into a full-window frame, and the address keeps it in the fragment
   (#/scanner?address=…), so Back, Forward and reload work, also when the file
   is opened from a phone's Downloads folder, where neighbouring files cannot
   be reached. */
(() => {
  "use strict";
  const DATA = JSON.parse(document.getElementById("site-data").textContent);
  const app = (window.__app = { theme: null, go, replace, docsIndex: DATA.docsIndex, wallets: new Map(), onWallet: null });
  // Wallet extensions announce themselves (EIP-6963) to this top window; page frames replay them.
  addEventListener("eip6963:announceProvider", (e) => {
    const d = e.detail;
    if (!d?.info?.uuid || !d.provider) return;
    app.wallets.set(d.info.uuid, d);
    try {
      app.onWallet?.(d);
    } catch {}
  });
  dispatchEvent(new Event("eip6963:requestProvider"));
  try {
    app.theme = localStorage.getItem("site-theme");
  } catch {}
  const has = (route) => Object.prototype.hasOwnProperty.call(DATA.pages, route);
  let current = null; // { frame, route, search, hash }

  function split(path) {
    let p = String(path || "/").trim();
    if (p[0] !== "/") p = `/${p}`;
    const m = p.match(/^([^?#]*)(\?[^#]*)?(#.*)?$/) || [];
    let route = (m[1] || "/").replace(/\/index\.html$/, "/").replace(/\.html$/, "").replace(/(.)\/+$/, "$1") || "/";
    if (route === "/index") route = "/";
    return { route, search: m[2] && m[2] !== "?" ? m[2] : "", hash: m[3] && m[3] !== "#" ? m[3] : "" };
  }
  // Paths from the pages: "/vault", "/scanner?address=…", "?mode=proof" or "#section".
  function resolve(path) {
    const s = String(path || "/");
    if (current && s[0] === "#") return { route: current.route, search: current.search, hash: s };
    if (current && s[0] === "?") {
      const m = s.match(/^(\?[^#]*)(#.*)?$/);
      return { route: current.route, search: m[1] === "?" ? "" : m[1], hash: m[2] || "" };
    }
    return split(s);
  }
  const fragmentFor = (p) => `#${p.route}${p.search}${p.hash}`;
  const samePage = (p) => current && p.route === current.route && p.search === current.search;

  function go(path) {
    const next = resolve(path);
    if (samePage(next)) {
      current.hash = next.hash;
      try {
        history.pushState(null, "", fragmentFor(next));
      } catch {}
      reveal(next.hash);
      return;
    }
    location.hash = fragmentFor(next).slice(1);
  }
  function replace(path) {
    const next = resolve(path);
    if (current) Object.assign(current, { search: next.search, hash: next.hash });
    try {
      history.replaceState(null, "", fragmentFor(next));
    } catch {}
  }
  function reveal(hash) {
    if (!current) return;
    try {
      const doc = current.frame.contentDocument;
      if (!hash) return;
      const el = doc && doc.getElementById(decodeURIComponent(hash.slice(1)));
      if (el) el.scrollIntoView();
    } catch {}
  }

  const escHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const json = (v) => JSON.stringify(v).replace(/</g, "\\u003c");
  function documentFor(page, site) {
    const css = page.css.map((n) => `<style>${DATA.css[n] || ""}</style>`).join("");
    const js = page.js.map((n) => `<script>${DATA.js[n] || ""}<\/script>`).join("");
    const body = page.body.replace(/"\/brand\/([^"]+)"/g, (m, name) => (DATA.assets[name] ? `"${DATA.assets[name]}"` : m));
    return (
      `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8" />` +
      `<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />` +
      `<title>${escHtml(page.title)}</title>${css}` +
      `<script>window.SITE=${json(site)};${DATA.frame}<\/script></head><body>${body}${js}</body></html>`
    );
  }

  function render() {
    const next = split(location.hash.slice(1) || "/");
    if (samePage(next)) {
      current.hash = next.hash;
      reveal(next.hash);
      return;
    }
    const known = has(next.route);
    const page = DATA.pages[known ? next.route : "/404"];
    const site = Object.assign({}, page.site, { bundle: true, search: next.search, hash: next.hash, missingPath: known ? "" : next.route });
    const frame = document.createElement("iframe");
    frame.className = "page";
    frame.title = page.title;
    frame.setAttribute("allow", "clipboard-read; clipboard-write; web-share");
    current = { frame, route: next.route, search: next.search, hash: next.hash };
    frame.addEventListener(
      "load",
      () => {
        if (!current || current.frame !== frame) return;
        frame.classList.add("ready");
        // Cross-fade: the old page stays under the new one until the fade ends.
        const old = [...document.querySelectorAll("iframe.page")].filter((f) => f !== frame);
        setTimeout(() => old.forEach((f) => f.remove()), matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 340);
        try {
          frame.contentWindow.focus();
        } catch {}
        reveal(next.hash);
      },
      { once: true },
    );
    frame.srcdoc = documentFor(page, site);
    document.body.append(frame);
    document.title = page.title;
  }

  if (app.theme === "dark") document.documentElement.classList.add("dark");
  addEventListener("hashchange", render);
  render();
})();
