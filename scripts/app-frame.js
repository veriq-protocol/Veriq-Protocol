/* All-in-one HTML file: runs first in every page frame. Hands navigation and
   the theme to the router in the parent window (see app-shell.js). */
(() => {
  const app = parent.__app;
  const root = document.documentElement;
  if (app.theme === "dark") root.dataset.theme = "dark";
  new MutationObserver(() => {
    app.theme = root.dataset.theme === "dark" ? "dark" : "light";
    parent.document.documentElement.classList.toggle("dark", app.theme === "dark");
  }).observe(root, { attributes: true, attributeFilter: ["data-theme"] });

  // Browser wallets announce themselves on the top window only.
  try {
    if (!window.ethereum && parent.ethereum) window.ethereum = parent.ethereum;
  } catch {}
  // EIP-6963: replay the wallets the parent has heard from whenever this page asks.
  const announce = (d) => dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail: Object.freeze({ info: d.info, provider: d.provider }) }));
  addEventListener("eip6963:requestProvider", () => app.wallets.forEach(announce));
  app.onWallet = announce;
  window.DOCS_INDEX = app.docsIndex;

  // Page scripts keep the address up to date with history.replaceState.
  history.replaceState = (state, title, url) => {
    if (url != null) app.replace(String(url));
  };
  history.pushState = (state, title, url) => {
    if (url != null) app.go(String(url));
  };

  // Links: site pages go through the router; "#section" links scroll here
  // (in a frame like this one they would otherwise reload the whole file).
  addEventListener("click", (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = e.target.closest && e.target.closest("a[href]");
    if (!a || a.hasAttribute("download")) return;
    const href = a.getAttribute("href") || "";
    const target = (a.getAttribute("target") || "").toLowerCase();
    if (href[0] === "#") {
      e.preventDefault();
      const id = decodeURIComponent(href.slice(1));
      const el = id && document.getElementById(id);
      if (el) el.scrollIntoView();
      else if (!id) scrollTo(0, 0);
      app.replace(href);
      return;
    }
    if (href[0] === "/" && href[1] !== "/") {
      e.preventDefault();
      app.go(href);
      return;
    }
    if (/^(https?:|mailto:)/i.test(href) && (!target || target === "_self")) {
      e.preventDefault();
      open(href, "_blank", "noopener");
    }
  });
})();
