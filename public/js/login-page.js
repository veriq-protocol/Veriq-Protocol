/* Sign in with Veriq (/login).
   Opened by another website (window.opener, through /js/veriq-login.js): waits for that website's request,
   takes its origin from the browser (the message's origin, never from the request itself), lets the person
   pick an identity saved in this browser (or a backup file), checks in the registry that it is linked to its
   wallet, and has the isolated signing frame sign a Veriq.Login digest once. The response goes back to that
   origin only. Opened directly: explains it, and plays the website in a try-out that checks the answer with
   the same script websites use. */
(() => {
  "use strict";
  const V = window.Veriq;
  const main = document.querySelector("main.login-page");
  if (!main || !V) return;
  const { esc, EVM } = window.Site;
  const $ = (k) => main.querySelector(`[data-login="${k}"]`);
  const RULES = V.loginRules;
  const short = (s, a = 10, b = 6) => (s && s.length > a + b + 1 ? `${s.slice(0, a)}…${s.slice(-b)}` : s || "");
  const framed = (() => {
    try {
      return window.top !== window.self;
    } catch {
      return true;
    }
  })();
  const opener = !framed && window.opener && window.opener !== window ? window.opener : null;

  /* ---------- Identities saved in this browser (the Identity page's encrypted backups) ---------- */
  function savedBackups() {
    if (!window.indexedDB) return Promise.resolve([]);
    return new Promise((resolve) => {
      const req = indexedDB.open("veriq-identity-v1");
      req.onupgradeneeded = () => req.result.objectStoreNames.contains("encrypted-identities") || req.result.createObjectStore("encrypted-identities");
      req.onerror = () => resolve([]);
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("encrypted-identities")) {
          db.close();
          return resolve([]);
        }
        const all = db.transaction("encrypted-identities").objectStore("encrypted-identities").getAll();
        all.onsuccess = () => {
          db.close();
          resolve(all.result || []);
        };
        all.onerror = () => {
          db.close();
          resolve([]);
        };
      };
    });
  }
  // A choice: one backup, with what the registry says about its wallet.
  function choice(text, source) {
    const backup = V.identityBackup.parse(text);
    return { backup, source, wallet: backup.identity.wallet, identity: V.identityId(backup.identity.address), address: backup.identity.address, state: "checking" };
  }
  async function checkLink(c) {
    try {
      const r = await V.registry.identityOf(c.wallet);
      c.state = !r.registered ? "none" : r.identity.toLowerCase() === c.identity.toLowerCase() ? "linked" : "other";
    } catch {
      c.state = "unknown";
    }
  }
  const STATE = {
    checking: "Checking the registry…",
    linked: "Linked to this wallet",
    none: `Not registered on ${EVM.name}. Register it on the Identity page first.`,
    other: "This wallet is now linked to another identity.",
    unknown: `${EVM.name} could not be reached. Try again in a moment.`,
  };

  /* ---------- Opened by a website ---------- */
  function requestMode() {
    $("info").hidden = true;
    $("request").hidden = false;
    let req = null;
    let busy = false;
    const choices = [];
    let pick = null;
    const post = (msg, origin) => {
      try {
        opener.postMessage({ v: 1, ...msg }, origin);
      } catch {}
    };
    addEventListener("message", (e) => {
      if (req || e.source !== opener) return;
      const m = e.data;
      if (!m || m.v !== 1 || m.type !== "veriq:login:request") return;
      const bad = RULES.checkOrigin(e.origin) || RULES.checkChallenge(m.challenge);
      if (bad) {
        $("wait").textContent = `This sign-in request cannot be used: ${bad}`;
        return;
      }
      req = { origin: e.origin, challenge: String(m.challenge) };
      ask();
    });
    // Nothing secret: it only tells the website the window is ready for its request.
    post({ type: "veriq:login:ready" }, "*");
    setTimeout(() => {
      if (!req) $("wait").textContent = "The website did not send a sign-in request. Close this window and start again from the website.";
    }, 10000);

    function renderIds() {
      const box = $("ids");
      if (!choices.length) {
        box.innerHTML = `<p class="login-note">No identity is saved in this browser. Open your backup file below, or make an identity on the <a href="${esc(window.Site.withNetwork("/identity/"))}" target="_blank" rel="noopener">Identity</a> page.</p>`;
      } else {
        box.innerHTML = choices
          .map((c, i) => {
            const ok = c.state === "linked";
            return (
              `<label class="login-id" data-state="${c.state}"><input type="radio" name="login-id" value="${i}"${pick === c ? " checked" : ""}${ok ? "" : " disabled"} />` +
              `<span><b>${esc(short(c.address, 26, 6))}</b><small>Wallet <code>${esc(short(c.wallet))}</code>${c.source === "file" ? " · from a file" : ""}</small><em>${esc(STATE[c.state])}</em></span></label>`
            );
          })
          .join("");
      }
      $("go").disabled = busy || !pick || pick.state !== "linked";
    }
    async function ask() {
      $("wait").hidden = true;
      $("ask").hidden = false;
      $("origin").textContent = req.origin;
      $("origin-warn").hidden = !RULES.insecure(req.origin);
      for (const text of await savedBackups()) {
        try {
          choices.push(choice(text, "saved"));
        } catch {}
      }
      renderIds();
      await Promise.all(choices.map(checkLink));
      if (!pick) pick = choices.find((c) => c.state === "linked") || null;
      renderIds();
    }
    $("ids").addEventListener("change", (e) => {
      if (e.target.name !== "login-id") return;
      pick = choices[Number(e.target.value)] || null;
      renderIds();
    });
    $("file").addEventListener("change", async () => {
      const f = $("file").files?.[0];
      if (!f) return;
      $("note").textContent = "";
      try {
        if (f.size > 64e3) throw new Error("This file is too large to be an identity backup.");
        const c = choice(await f.text(), "file");
        const same = choices.findIndex((x) => x.identity === c.identity && x.wallet === c.wallet);
        if (same >= 0) choices.splice(same, 1);
        choices.push(c);
        pick = c;
        renderIds();
        await checkLink(c);
        renderIds();
      } catch (err) {
        $("note").textContent = err.message;
      }
    });
    $("go").addEventListener("click", async () => {
      if (!req || !pick || busy) return;
      busy = true;
      renderIds();
      $("note").textContent = "Type your passphrase in the signing frame.";
      const c = pick;
      const issuedAt = Math.floor(Date.now() / 1000);
      const fields = {
        chainId: EVM.chainId,
        registry: V.registry.address.toLowerCase(),
        wallet: c.wallet,
        identity: c.identity,
        origin: req.origin,
        challenge: req.challenge,
        issuedAt,
        expiresAt: issuedAt + RULES.TTL,
      };
      try {
        const r = await V.signer.open({ format: "identity", file: c.backup, keep: false, sign: { kind: "login", fields } });
        const response = { type: "veriq-login", version: 1, ...fields, address: c.address, signature: "0x" + V.toHex(r.signature) };
        if (opener.closed) throw new Error("The website's window was closed. Start again from the website.");
        post({ type: "veriq:login:response", response }, req.origin);
        $("ask").hidden = true;
        $("done").hidden = false;
        $("done-origin").textContent = req.origin;
        setTimeout(() => window.close(), 1500);
      } catch (err) {
        $("note").textContent = err.code === "cancelled" ? "Cancelled. Nothing was signed." : err.message;
      } finally {
        busy = false;
        renderIds();
      }
    });
    $("cancel").addEventListener("click", () => {
      if (req) post({ type: "veriq:login:cancel" }, req.origin);
      window.close();
    });
  }

  /* ---------- Opened directly: the try-out ---------- */
  function infoMode() {
    const L = window.VeriqLogin;
    const note = $("try-note");
    if (framed) return;
    if (!L || !/^https?:$/.test(location.protocol)) {
      note.textContent = "The try-out needs the site served over the web.";
      return;
    }
    let challenge = null;
    const rows = () => [...$("checks").querySelectorAll("li")];
    const mark = (key, state, text) => {
      const li = $("checks").querySelector(`[data-check="${key}"]`);
      li.dataset.state = state;
      li.querySelector(".pqt-verdict").textContent = text;
    };
    async function check(response) {
      $("checks").hidden = false;
      $("facts").hidden = true;
      rows().forEach((li) => mark(li.dataset.check, "busy", "Checking…"));
      note.textContent = "";
      try {
        const user = await L.verify(response, { origin: location.origin, challenge }, { chainId: EVM.chainId });
        ["origin", "registry", "signature"].forEach((k) => mark(k, "ok", "Passed"));
        const fact = (k, v) => `<div><dt>${esc(k)}</dt><dd>${v}</dd></div>`;
        $("facts").innerHTML =
          fact("Identity", `<code>${esc(user.address)}</code>`) +
          fact("Wallet", `<code>${esc(user.wallet)}</code>`) +
          fact("Website", `<code>${esc(user.origin)}</code>`) +
          fact("Signed", esc(window.Site.when(user.issuedAt * 1000))) +
          fact("Valid until", esc(window.Site.when(user.expiresAt * 1000)));
        $("facts").hidden = false;
        note.textContent = "Signed in. This is everything a website learns.";
      } catch (err) {
        const step = { origin: "origin", challenge: "origin", format: "origin", expired: "origin", chain: "origin", registry: "registry", signature: "signature" }[err.code];
        let failed = false;
        for (const k of ["origin", "registry", "signature"]) {
          if (failed) mark(k, "idle", "Not checked");
          else if (k === step) (mark(k, "bad", "Failed"), (failed = true));
          else if (!step) (mark(k, "unknown", "Could not check"), (failed = true));
          else mark(k, "ok", "Passed");
        }
        note.textContent = err.message;
      }
    }
    L.button($("try"), {
      challenge: () => (challenge = L.challenge()),
      site: location.origin,
      network: window.Site.NETWORK,
      onSignIn: check,
      onError: (err) => (note.textContent = err.code === "cancelled" || err.code === "closed" ? "The sign-in was cancelled." : err.message),
    });
  }

  if (opener) requestMode();
  else infoMode();
})();
