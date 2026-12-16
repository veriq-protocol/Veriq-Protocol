/* Verify this site: reads /integrity.json (written by the build: the commit and the SHA-256 of every file
   in the site), lists it, and on request downloads each file again without the browser's cache and
   compares its SHA-256 with the list. Nothing is sent anywhere; everything is read from this site. */
(() => {
  "use strict";
  const { esc } = window.Site;
  const root = document.querySelector("main.tool-page");
  if (!root) return;
  const $ = (k) => root.querySelector(`[data-integrity="${k}"]`);
  const summary = $("summary");
  const facts = $("facts");
  const button = $("check");
  const mediaBox = $("media");
  const mediaSize = $("media-size");
  const progress = $("progress");
  const bar = progress?.querySelector("span");
  const message = $("message");
  const mismatch = $("mismatch");
  const filesBox = $("files");
  const repo = (root.dataset.repo || "").replace(/\/+$/, "");
  const offline = location.protocol === "file:" || typeof window.SITE?.root === "string" || !!window.SITE?.bundle;

  const GROUPS = [
    { key: "html", title: "Pages", test: (e) => e === "html" },
    { key: "js", title: "Scripts", test: (e) => e === "js" },
    { key: "css", title: "Stylesheets", test: (e) => e === "css" },
    { key: "font", title: "Fonts", media: true, test: (e) => ["woff2", "woff", "ttf", "otf"].includes(e) },
    { key: "media", title: "Images and video", media: true, test: (e) => ["png", "jpg", "jpeg", "gif", "webp", "avif", "svg", "ico", "mp4", "webm"].includes(e) },
    { key: "other", title: "Data and text", test: () => true },
  ];
  const ext = (path) => {
    const name = path.split("/").pop();
    const dot = name.lastIndexOf(".");
    return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
  };
  const groupOf = (path) => GROUPS.find((g) => g.test(ext(path)));
  const size = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : n >= 1e3 ? `${Math.round(n / 1e3)} KB` : `${n} bytes`);
  const plural = (n, one, many = one + "s") => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
  const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
  const isHash = (h) => /^[0-9a-f]{64}$/.test(h);

  let list = null;
  const rows = new Map();

  function say(text, error = false) {
    message.textContent = text;
    message.dataset.error = String(Boolean(error));
  }

  function fact(label, html) {
    return `<div><dt>${esc(label)}</dt><dd>${html}</dd></div>`;
  }

  function renderList(data) {
    const files = data.files;
    const total = files.reduce((n, f) => n + f.bytes, 0);
    summary.textContent = `${plural(files.length, "file")} · ${size(total)}`;
    const commit = String(data.commit || "");
    const commitHtml = /^[0-9a-f]{40}$/.test(commit)
      ? repo
        ? `<a href="${esc(`${repo}/commit/${commit}`)}" target="_blank" rel="noopener"><code>${esc(commit)}</code></a>`
        : `<code>${esc(commit)}</code>`
      : "Not recorded in this build";
    facts.innerHTML = [
      fact("Commit", commitHtml),
      fact("Files", esc(`${plural(files.length, "file")}, ${size(total)}`)),
      fact("Hash", "SHA-256 of each file’s bytes"),
      fact("Built for", `<code>${esc(data.site || location.origin)}</code>`),
    ].join("");
    for (const el of root.querySelectorAll('[data-integrity="commit"]')) el.textContent = /^[0-9a-f]{40}$/.test(commit) ? commit : "main";

    const media = files.filter((f) => groupOf(f.path).media);
    if (mediaSize) mediaSize.textContent = media.length ? `(${plural(media.length, "file")}, ${size(media.reduce((n, f) => n + f.bytes, 0))})` : "";

    const parts = [];
    for (const g of GROUPS) {
      const own = files.filter((f) => groupOf(f.path) === g);
      if (!own.length) continue;
      const body = own
        .map(
          (f) =>
            `<tr data-path="${esc(f.path)}"><td><a href="/${esc(f.path)}" target="_blank" rel="noopener">${esc(f.path)}</a></td><td>${esc(size(f.bytes))}</td><td><code>${esc(f.sha256)}</code></td><td class="tool-state" aria-live="off"></td></tr>`,
        )
        .join("");
      parts.push(
        `<details class="tool-group"><summary><span>${esc(g.title)}</span><small>${esc(`${plural(own.length, "file")} · ${size(own.reduce((n, f) => n + f.bytes, 0))}`)}</small></summary>` +
          `<div class="tool-table-wrap"><table class="tool-table"><thead><tr><th scope="col">Path</th><th scope="col">Size</th><th scope="col">SHA-256</th><th scope="col"><span class="visually-hidden">Check</span></th></tr></thead><tbody>${body}</tbody></table></div></details>`,
      );
    }
    filesBox.innerHTML = parts.join("");
    rows.clear();
    for (const tr of filesBox.querySelectorAll("tr[data-path]")) rows.set(tr.dataset.path, tr);
  }

  function mark(path, state, note) {
    const tr = rows.get(path);
    if (!tr) return;
    tr.dataset.state = state;
    const cell = tr.querySelector(".tool-state");
    if (cell) cell.textContent = note;
  }

  async function checkOne(file) {
    let res;
    try {
      res = await fetch("/" + file.path.split("/").map(encodeURIComponent).join("/"), { cache: "no-store", credentials: "omit", redirect: "error" });
    } catch {
      return { file, ok: false, reason: "could not be downloaded" };
    }
    if (!res.ok) return { file, ok: false, reason: `the site answered HTTP ${res.status}` };
    // The connection can drop while the body arrives: that file fails, the check goes on.
    let bytes, got;
    try {
      bytes = await res.arrayBuffer();
      got = hex(await crypto.subtle.digest("SHA-256", bytes));
    } catch {
      return { file, ok: false, reason: "could not be downloaded in full" };
    }
    if (got === file.sha256) return { file, ok: true, bytes: bytes.byteLength };
    return { file, ok: false, reason: `SHA-256 is ${got.slice(0, 16)}…, the list says ${file.sha256.slice(0, 16)}…`, bytes: bytes.byteLength };
  }

  async function runCheck() {
    if (!list) return;
    if (!window.crypto?.subtle) {
      say("This browser cannot compute SHA-256 here. Open the page over HTTPS in a current browser.", true);
      return;
    }
    const withMedia = Boolean(mediaBox?.checked);
    const files = list.files.filter((f) => withMedia || !groupOf(f.path).media);
    button.disabled = true;
    if (mediaBox) mediaBox.disabled = true;
    mismatch.hidden = true;
    mismatch.innerHTML = "";
    progress.hidden = false;
    bar.style.width = "0%";
    for (const tr of rows.values()) {
      delete tr.dataset.state;
      const cell = tr.querySelector(".tool-state");
      if (cell) cell.textContent = "";
    }
    say(`Checking ${plural(files.length, "file")}…`);

    const bad = [];
    let done = 0;
    let read = 0;
    let next = 0;
    let stopped = null;
    async function worker() {
      while (next < files.length) {
        const file = files[next++];
        const r = await checkOne(file);
        done += 1;
        read += r.bytes || 0;
        if (r.ok) mark(file.path, "ok", "Match");
        else {
          bad.push(r);
          mark(file.path, "bad", "Differs");
        }
        bar.style.width = `${Math.round((done / files.length) * 100)}%`;
        if (done % 10 === 0 || done === files.length) say(`Checked ${done.toLocaleString("en-US")} of ${plural(files.length, "file")}…`);
      }
    }
    // Whatever happens, the controls come back, so the page never needs a reload to check again.
    try {
      await Promise.all(Array.from({ length: 6 }, worker));
    } catch (err) {
      stopped = err;
    } finally {
      button.disabled = false;
      if (mediaBox) mediaBox.disabled = false;
      progress.hidden = true;
    }
    if (stopped) {
      say(`The check stopped after ${plural(done, "file")}: ${stopped?.message || "an error in this browser"}. Press the button to check again.`, true);
      return;
    }
    const skipped = list.files.length - files.length;
    const tail = skipped ? ` Images, fonts and video (${plural(skipped, "file")}) were not checked: tick the box to include them.` : "";
    if (!bad.length) {
      say(`All ${plural(files.length, "file")} match the list (${size(read)} read without the cache).${tail}`);
      return;
    }
    say(`${plural(bad.length, "file")} of ${files.length.toLocaleString("en-US")} did not match the list.${tail} A file can differ for a few minutes after an update while caches catch up: check again later. If it still differs, do not use the site and report it.`, true);
    mismatch.innerHTML = bad
      .slice(0, 50)
      .map((r) => `<li><code>${esc(r.file.path)}</code> <span>${esc(r.reason)}</span></li>`)
      .join("") + (bad.length > 50 ? `<li>…and ${plural(bad.length - 50, "more file")}</li>` : "");
    mismatch.hidden = false;
  }

  async function load() {
    try {
      // The offline export (a folder of files, or one HTML file) has no integrity.json to read.
      if (offline) throw new Error("offline copy");
      const res = await fetch("/integrity.json", { cache: "no-store", credentials: "omit" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!data || !Array.isArray(data.files) || !data.files.every((f) => f && typeof f.path === "string" && Number.isFinite(f.bytes) && isHash(f.sha256))) {
        throw new Error("unexpected format");
      }
      list = data;
      renderList(data);
      button.disabled = false;
    } catch (err) {
      summary.textContent = "Not available";
      filesBox.innerHTML = `<p class="deploy-empty">The file list could not be read.</p>`;
      say(
        offline
          ? "This page reads /integrity.json from the site. Open it on the site itself to check the files."
          : `integrity.json could not be read (${err.message}). Reload the page to try again.`,
        true,
      );
    }
  }

  button?.addEventListener("click", runCheck);
  load();
})();
