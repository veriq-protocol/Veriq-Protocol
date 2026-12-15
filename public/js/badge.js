/* Verified with Veriq badge: reads the registry for a wallet and, only if it has a registered ML-DSA-44
   identity, shows the badge and its embed code (HTML and Markdown). The badge links to the Scanner for that
   wallet, on the network it was checked on, so anyone can check it live. Nothing is signed or sent. */
(() => {
  "use strict";
  const Site = window.Site;
  const V = window.Veriq;
  const root = document.querySelector("main.badge-page");
  if (!Site || !V || !root) return;
  const { esc, EVM } = Site;
  const $ = (k) => root.querySelector(`[data-badge="${k}"]`);
  const form = $("form");
  const input = $("input");
  const message = $("message");
  const output = $("output");
  const net = $("network");
  net.textContent = `Reads the registry on ${EVM.name}`;

  let controller = null;
  let last = null;
  const theme = () => form.querySelector('input[name="theme"]:checked')?.value || "dark";
  const say = (text, state = "") => {
    message.textContent = text;
    message.dataset.error = String(state === "error");
  };

  function render() {
    if (!last) return;
    const site = Site.shareUrl("/") || location.origin + "/";
    const img = `${site.replace(/\/$/, "")}/brand/badge/verified-${theme()}.svg`;
    const link = Site.shareUrl(Site.withNetwork(`/scanner?address=${last.address}`)) || `${site}scanner/?address=${last.address}`;
    const alt = "Verified with Veriq: registered ML-DSA-44 key";
    const html = `<a href="${link}" title="Check this wallet on the Veriq Scanner"><img src="${img}" width="196" height="36" alt="${alt}"></a>`;
    const md = `[![${alt}](${img})](${link})`;
    $("preview").innerHTML = `<div class="badge-sample badge-sample--${theme()}"><a href="${esc(link)}" target="_blank" rel="noopener"><img src="${esc(Site.href(`/brand/badge/verified-${theme()}.svg`))}" width="196" height="36" alt="${esc(alt)}" /></a></div><p>Links to <a href="${esc(link)}" target="_blank" rel="noopener">${esc(link.replace(/^https?:\/\//, ""))}</a></p>`;
    $("html").textContent = html;
    $("md").textContent = md;
    $("copy-html").dataset.copyText = html;
    $("copy-md").dataset.copyText = md;
    output.hidden = false;
  }

  async function make(value) {
    const address = Site.validAddress(value);
    controller?.abort();
    last = null;
    output.hidden = true;
    if (!address) return say(`Enter a ${Site.addressHint}.`, "error");
    controller = new AbortController();
    const { signal } = controller;
    say(`Reading the registry on ${EVM.name}…`);
    try {
      const id = await V.registry.identityOf(address, signal);
      if (signal.aborted) return;
      if (!id.registered) {
        return say(`This wallet has no registered identity on ${EVM.name}, so there is no badge for it. Register one on the Wallet page first.`, "error");
      }
      last = { address, identity: id.address };
      const when = id.registeredAt ? new Date(id.registeredAt * 1000).toISOString().slice(0, 10) : "";
      say(`Registered${when ? ` since ${when}` : ""}: ${id.address.slice(0, V.PREFIX.length + 12)}…`, "ok");
      render();
    } catch (err) {
      if (signal.aborted) return;
      say(`${EVM.name} could not be read just now. Try again in a moment.`, "error");
    }
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    make(input.value);
  });
  form.querySelectorAll('input[name="theme"]').forEach((r) => r.addEventListener("change", render));
  const q = new URLSearchParams(Site.search()).get("address");
  if (q) {
    input.value = q.slice(0, 64);
    make(input.value);
  }
})();
