/* Share card for scan results.
   Renders the result as a 1200×630 card at 2× (2400×1260 PNG) with a still of
   the 3D exposure model, then offers a download, the system share sheet
   (images included, where the browser supports it) and a prepared post on X. */
(() => {
  "use strict";
  const SITE = window.SITE || {};
  const W = 1200;
  const H = 630;
  const SCALE = 2;
  const M = 36; // outer margin of the frame

  function palette() {
    const root = getComputedStyle(document.documentElement);
    const scene = document.querySelector(".scene");
    const sceneStyle = scene ? getComputedStyle(scene) : root;
    const read = (style, name, fallback) => style.getPropertyValue(name).trim() || fallback;
    const dark = document.documentElement.dataset.theme === "dark";
    return {
      page: read(root, "--page", "#f2f2f0"),
      surface: read(root, "--surface", "#fff"),
      ink: read(root, "--ink", "#111"),
      muted: read(root, "--muted", "#666"),
      border: read(root, "--border", "#d0d0d0"),
      amber: read(sceneStyle, "--scene-amber", dark ? "#e0b56c" : "#82551a"),
      green: read(sceneStyle, "--scene-green", dark ? "#80bd9c" : "#216242"),
      mono: read(root, "--font-mono", '"IBM Plex Mono", "Courier New", monospace'),
      body: read(root, "--font-body", "Arial, sans-serif"),
    };
  }

  // Links in shared posts only make sense on a public address, not on file:// or a local server.
  const local = /^(localhost|127\.|\[::1\]|0\.0\.0\.0)/.test(location.hostname);
  const origin = () => (SITE.url ? SITE.url.replace(/\/$/, "") : /^https?:$/.test(location.protocol) && !local ? location.origin : "");
  // On the testnet the link carries ?network=testnet, so it opens on the network the card describes.
  const scanLink = (address) => (origin() ? origin() + window.Site.withNetwork(`/scanner/?${new URLSearchParams({ address })}`) : "");
  const shortAddress = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;

  // Fit text to a width by shrinking the font, then wrapping onto two lines.
  function fitLines(ctx, text, maxWidth, weight, size, min, family) {
    for (let s = size; s >= min; s -= 2) {
      ctx.font = `${weight} ${s}px ${family}`;
      if (ctx.measureText(text).width <= maxWidth) return { size: s, lines: [text] };
    }
    const words = text.split(" ");
    for (let s = size; s >= min; s -= 2) {
      ctx.font = `${weight} ${s}px ${family}`;
      for (let k = words.length - 1; k > 0; k--) {
        const a = words.slice(0, k).join(" ");
        const b = words.slice(k).join(" ");
        if (ctx.measureText(a).width <= maxWidth && ctx.measureText(b).width <= maxWidth) return { size: s, lines: [a, b] };
      }
    }
    return { size: min, lines: [text] };
  }

  async function render(data) {
    const c = palette();
    try {
      await Promise.all([
        document.fonts.load(`600 48px ${c.mono}`),
        document.fonts.load(`400 18px ${c.mono}`),
        document.fonts.load(`400 18px ${c.body}`),
      ]);
    } catch {}
    const canvas = document.createElement("canvas");
    canvas.width = W * SCALE;
    canvas.height = H * SCALE;
    const ctx = canvas.getContext("2d");
    ctx.scale(SCALE, SCALE);
    const accent = data.exposure === "exposed" ? c.amber : data.exposure === "hidden" ? c.green : c.ink;

    // Page, measuring grid and frame
    ctx.fillStyle = c.page;
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = c.ink;
    ctx.lineWidth = 1;
    ctx.globalAlpha = 0.05;
    ctx.beginPath();
    for (let x = M; x <= W - M; x += 24) {
      ctx.moveTo(x + 0.5, M);
      ctx.lineTo(x + 0.5, H - M);
    }
    for (let y = M; y <= H - M; y += 24) {
      ctx.moveTo(M, y + 0.5);
      ctx.lineTo(W - M, y + 0.5);
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(M, M, W - 2 * M, H - 2 * M);
    ctx.lineWidth = 1;
    for (const [x, y] of [
      [M, M],
      [W - M, M],
      [M, H - M],
      [W - M, H - M],
    ]) {
      ctx.beginPath();
      ctx.moveTo(x - 12, y);
      ctx.lineTo(x + 12, y);
      ctx.moveTo(x, y - 12);
      ctx.lineTo(x, y + 12);
      ctx.stroke();
    }

    // Header strip
    const strip = 44;
    ctx.fillStyle = c.ink;
    ctx.fillRect(M, M, W - 2 * M, strip);
    ctx.fillStyle = c.page;
    ctx.textBaseline = "middle";
    ctx.font = `600 15px ${c.mono}`;
    ctx.textAlign = "left";
    ctx.fillText(`${String(SITE.brand || "Scanner").toUpperCase()}  ·  QUANTUM EXPOSURE SCAN`, M + 20, M + strip / 2 + 1);
    ctx.textAlign = "right";
    ctx.font = `500 14px ${c.mono}`;
    ctx.fillText(String(data.network).toUpperCase(), W - M - 20, M + strip / 2 + 1);

    // Left column
    const left = M + 34;
    const colWidth = 560;
    let y = M + strip + 50;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle = c.muted;
    ctx.font = `500 14px ${c.mono}`;
    ctx.fillText("QUANTUM EXPOSURE", left, y);
    ctx.fillStyle = accent;
    ctx.fillRect(left, y + 14, 14, 14);
    const title = fitLines(ctx, data.exposureLabel, colWidth - 28, 600, 50, 34, c.mono);
    ctx.font = `600 ${title.size}px ${c.mono}`;
    ctx.fillStyle = c.ink;
    y += 14 + title.size * 0.82;
    title.lines.forEach((line, i) => ctx.fillText(line, left + 28, y + i * title.size * 1.1));
    y += (title.lines.length - 1) * title.size * 1.1 + 34;

    ctx.font = `400 17px ${c.mono}`;
    ctx.fillStyle = c.ink;
    let address = data.address;
    while (ctx.measureText(address).width > colWidth && address.length > 20) address = `${data.address.slice(0, address.length / 2 - 2)}…${data.address.slice(-8)}`;
    ctx.fillStyle = c.surface;
    ctx.fillRect(left, y - 4, colWidth, 40);
    ctx.strokeStyle = c.border;
    ctx.strokeRect(left + 0.5, y - 3.5, colWidth - 1, 39);
    ctx.fillStyle = c.ink;
    ctx.textBaseline = "middle";
    ctx.fillText(address, left + 14, y + 16);
    y += 66;

    const rows = [
      ["Protection level", data.level],
      ["Signing", data.signing],
      ["Account", data.type],
      [data.exposure === "contract" ? "Code" : "Activity", data.detail],
    ].filter(([, v]) => v);
    for (const [k, v] of rows) {
      ctx.strokeStyle = c.border;
      ctx.beginPath();
      ctx.moveTo(left, y + 15.5);
      ctx.lineTo(left + colWidth, y + 15.5);
      ctx.stroke();
      ctx.font = `400 15px ${c.mono}`;
      ctx.fillStyle = c.muted;
      ctx.textAlign = "left";
      ctx.fillText(k, left, y);
      ctx.fillStyle = c.ink;
      ctx.textAlign = "right";
      ctx.font = `500 15px ${c.mono}`;
      ctx.fillText(String(v), left + colWidth, y);
      y += 36;
    }

    // One or two lines on why the state matters, if they fit above the footer
    const foot = H - M - 26;
    if (data.why) {
      ctx.font = `400 16px ${c.body}`;
      ctx.fillStyle = c.muted;
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
      const lines = [];
      let line = "";
      for (const word of data.why.split(" ")) {
        const next = line ? `${line} ${word}` : word;
        if (ctx.measureText(next).width > colWidth && line) {
          lines.push(line);
          line = word;
        } else line = next;
      }
      if (line) lines.push(line);
      y += 6;
      lines.slice(0, 3).forEach((l, i) => {
        if (y + i * 23 < foot - 44) ctx.fillText(l, left, y + i * 23);
      });
    }

    // Footer line inside the frame
    ctx.strokeStyle = c.ink;
    ctx.globalAlpha = 0.25;
    ctx.beginPath();
    ctx.moveTo(M, foot - 22.5);
    ctx.lineTo(W - M, foot - 22.5);
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.font = `400 13px ${c.mono}`;
    ctx.fillStyle = c.muted;
    ctx.textAlign = "left";
    ctx.fillText(`Read-only scan · ${new Date(data.scannedAt).toUTCString().replace(/:\d\d GMT$/, " UTC")}`, left, foot);
    ctx.textAlign = "right";
    const host = origin().replace(/^https?:\/\//, "");
    ctx.fillText(host ? `${host}/scanner` : `${SITE.short || ""} Scanner`.trim(), W - M - 34, foot);

    // Right column: the 3D model
    const box = { x: 668, y: M + strip + 26, w: W - M - 34 - 668, h: foot - 22 - 22 - (M + strip + 26) };
    ctx.fillStyle = c.surface;
    ctx.fillRect(box.x, box.y, box.w, box.h);
    ctx.strokeStyle = c.ink;
    ctx.lineWidth = 1;
    ctx.strokeRect(box.x + 0.5, box.y + 0.5, box.w - 1, box.h - 1);
    ctx.fillStyle = c.muted;
    ctx.font = `500 12px ${c.mono}`;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText("FIG. — EXPOSURE MODEL", box.x + 14, box.y + 18);
    ctx.textAlign = "right";
    ctx.fillText("3D", box.x + box.w - 14, box.y + 18);
    ctx.globalAlpha = 0.3;
    ctx.beginPath();
    ctx.moveTo(box.x, box.y + 34.5);
    ctx.lineTo(box.x + box.w, box.y + 34.5);
    ctx.stroke();
    ctx.globalAlpha = 1;
    window.Scene3D?.drawStill(ctx, "exposure", { state: data.exposure }, {
      x: box.x + 1,
      y: box.y + 36,
      w: box.w - 2,
      h: box.h - 37,
      t: 3.4,
      colors: { ink: c.ink, page: c.surface, muted: c.muted, amber: c.amber, green: c.green, font: c.mono },
    });
    ctx.globalAlpha = 1;
    ctx.setLineDash([]);
    return canvas;
  }

  function postText(data) {
    const who = shortAddress(data.address);
    if (data.exposure === "contract") return `${data.network} contract ${who} has no key pair: code controls it. Check any address for quantum exposure:`;
    if (data.exposure === "hidden") return `My ${data.network} address ${who} has not revealed its public key yet. Protection level: ${data.level}. Check yours:`;
    return `My ${data.network} address ${who}: public key exposed to future quantum attacks. Protection level: ${data.level}. Check yours:`;
  }
  function xUrl(data) {
    const params = new URLSearchParams({ text: postText(data) });
    const link = scanLink(data.address);
    if (link) params.set("url", link);
    const handle = String(SITE.x || "").match(/(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})/);
    if (handle) params.set("via", handle[1]);
    return `https://x.com/intent/tweet?${params}`;
  }

  let dialog = null;
  let objectUrl = "";
  function build() {
    dialog = document.createElement("dialog");
    dialog.className = "share-dialog";
    dialog.setAttribute("aria-labelledby", "share-title");
    dialog.innerHTML =
      `<div class="share-head"><h2 id="share-title">Share this scan</h2><button type="button" class="share-close" aria-label="Close">×</button></div>` +
      `<div class="share-preview"><img alt="" width="1200" height="630" /><span class="share-loading">Rendering card…</span></div>` +
      `<div class="share-actions"><button type="button" class="pq-button" data-share="download">Download PNG</button>` +
      `<button type="button" class="pq-button ghost" data-share="native" hidden>Share image…</button>` +
      `<a class="pq-button ghost" data-share="x" target="_blank" rel="noreferrer">Post on X ↗</a>` +
      `<button type="button" class="pq-button ghost" data-share="copy">Copy link</button></div>` +
      `<p class="share-note">The card shows the public address and what the scan observed, nothing else. A post link cannot carry an image: download the card and attach it on X.</p>` +
      `<p class="share-status" role="status"></p>`;
    document.body.append(dialog);
    dialog.querySelector(".share-close").addEventListener("click", () => dialog.close());
    dialog.addEventListener("click", (e) => {
      if (e.target === dialog) dialog.close();
    });
    dialog.addEventListener("close", () => {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      objectUrl = "";
    });
  }

  async function open(data) {
    if (!dialog) build();
    const img = dialog.querySelector("img");
    const status = dialog.querySelector(".share-status");
    const loading = dialog.querySelector(".share-loading");
    const download = dialog.querySelector('[data-share="download"]');
    const native = dialog.querySelector('[data-share="native"]');
    const copy = dialog.querySelector('[data-share="copy"]');
    const link = scanLink(data.address);
    img.removeAttribute("src");
    img.alt = `Share card: ${data.exposureLabel}, ${data.level}, ${data.network}`;
    loading.hidden = false;
    status.textContent = "";
    download.disabled = true;
    native.hidden = true;
    copy.hidden = !link;
    dialog.querySelector('[data-share="x"]').href = xUrl(data);
    if (!dialog.open) dialog.showModal();

    const canvas = await render(data);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) {
      status.textContent = "This browser could not create the image.";
      return;
    }
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = URL.createObjectURL(blob);
    img.src = objectUrl;
    loading.hidden = true;
    const name = `${SITE.handle || "scan"}-${data.address.slice(0, 10).toLowerCase()}.png`;
    const file = new File([blob], name, { type: "image/png" });

    download.disabled = false;
    download.onclick = () => {
      const a = document.createElement("a");
      a.href = objectUrl;
      a.download = name;
      document.body.append(a);
      a.click();
      a.remove();
      status.textContent = `Saved ${name}`;
    };
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      native.hidden = false;
      native.onclick = async () => {
        try {
          await navigator.share({ files: [file], title: `${SITE.short || ""} scan`.trim(), text: `${postText(data)}${link ? ` ${link}` : ""}` });
          status.textContent = "Shared";
        } catch (err) {
          if (err && err.name !== "AbortError") status.textContent = "Sharing failed. Download the card instead.";
        }
      };
    }
    copy.onclick = async () => {
      try {
        await navigator.clipboard.writeText(link);
        status.textContent = "Link copied";
      } catch {
        status.textContent = link;
      }
    };
  }

  window.ShareCard = { open, render };
})();
