/* The signer frame: the one place on the site where a passphrase is typed and an ML-DSA-44 key is unlocked.

   build.mjs bundles this file into dist/signer.html, which pages open in <iframe sandbox="allow-scripts">.
   The sandbox gives the frame an opaque origin, so the page around it (and the wallet sign-in code loaded into
   that page) cannot read its memory, its DOM or its storage. Its own Content-Security-Policy allows no network
   connection at all (default-src 'none'): the frame can talk only to the page that opened it, by postMessage.

   What the page can ask for, and what it gets back:
     open    unlock a backup, a key file or a paper key → the identity and public key (or, once, a signature)
     create  make a new key, encrypted to a file or      → the encrypted file (none for a paper key), the
             written on paper                              identity and public key
     sign    sign one request                        → the signature and the digest
     inboxKey  the unlocked identity's ML-KEM-768 inbox key (public)
     decrypt   messages sent to the unlocked identity's inbox → their plaintext
     lock    wipe the key now
   Never a seed or a secret key. The inbox's ML-KEM-768 decryption key is derived here from the unlocked
   ML-DSA-44 key and stays here too. The page sends the fields of a request, not a digest: the frame builds the
   digest itself with the same functions the contracts mirror, shows those fields, and signs only after a click
   on Sign inside the frame. The key locks after 15 minutes without use. */
import { pq, digests, toHex, fromHex, utf8, keccak, identityAddress, identityId, identityFromId, commitment, randomSeed, identityBackup, agentKey, recoveryKey, paperKey, inbox, formatUnits, deployments, ETH, loginRules } from "./core.js";

const CFG = __SIGNER__; // { origins, chains: { [chainId]: name }, token: { address, symbol }, short }
const IDLE_MS = 15 * 60 * 1000;
const MIN_PASS = 12;
const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/;
const allowed = (origin) => CFG.origins.includes(origin) || LOCAL.test(origin);

const $ = (sel) => document.querySelector(sel);
const el = (tag, props = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") n.className = v;
    else if (k === "text") n.textContent = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) n.setAttribute(k, v === true ? "" : String(v));
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) n.append(kid);
  return n;
};
const short = (s, a = 10, b = 6) => (String(s).length > a + b + 1 ? `${String(s).slice(0, a)}…${String(s).slice(-b)}` : String(s));
const when = (seconds) =>
  new Date(Number(seconds) * 1000).toLocaleString("en-US", { timeZone: "UTC", year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }) + " UTC";
const tick = () => new Promise((r) => setTimeout(r, 20));
const lower = (a) => String(a || "").toLowerCase();

/* ---------- The parent page ---------- */
let parentOrigin = null;
const post = (msg) => parentOrigin && parent.postMessage({ v: 1, ...msg }, parentOrigin);
function sizeChanged() {
  post({ ev: "size", h: Math.ceil(document.documentElement.getBoundingClientRect().height) });
}

/* ---------- The unlocked key ---------- */
let session = null; // { format, secretKey, publicKey, identity (0x id), address, wallet, timer, kem }
function wipe(reason) {
  if (!session) return;
  clearTimeout(session.timer);
  session.secretKey.fill(0);
  session.kem?.secretKey.fill(0);
  session = null;
  if (reason) post({ ev: "locked", reason });
}
function touch() {
  if (!session) return;
  clearTimeout(session.timer);
  session.timer = setTimeout(() => {
    wipe("idle");
    if (!pending) idle();
  }, IDLE_MS);
}
// The unlocked identity's ML-KEM-768 inbox keys, derived from its ML-DSA-44 secret key on first use.
const kemOf = () => (session.kem ||= inbox.deriveKeys(session.secretKey));
const keep = (format, keys, record) => {
  wipe();
  session = { format, secretKey: keys.secretKey, publicKey: keys.publicKey, identity: "0x" + toHex(commitment(keys.publicKey)), address: identityAddress(keys.publicKey), wallet: record.wallet || null, timer: 0 };
  touch();
  return { identity: session.identity, address: session.address, publicKey: toHex(keys.publicKey), wallet: session.wallet };
};

/* ---------- What a request says ----------
   describe() builds the digest from the request's fields and the rows the frame shows for it. A request for an
   unknown chain or contract still shows, with a warning; a request for another identity is refused. */
const CONTRACTS = new Map(Object.values(deployments.contracts).map((c) => [lower(c.address), c.name]));
const contractRow = (label, address) => {
  const name = CONTRACTS.get(lower(address));
  return { label, value: name ? `${name} · ${short(address)}` : `${short(address)}`, title: address, warn: name ? "" : `This is not one of ${CFG.short}'s contracts.` };
};
const chainRow = (chainId) => {
  const name = CFG.chains[String(chainId)];
  return { label: "Network", value: name || `Chain ${chainId}`, warn: name ? "" : "This is not a network the site uses." };
};
const addressRow = (label, address, note = "") => ({ label, value: address, mono: true, note });
const untilRow = (expiresAt) => ({ label: "Valid until", value: when(expiresAt) });
function amountRow(asset, amount, hint = {}) {
  let text;
  if (lower(asset) === ETH) text = `${formatUnits(amount, 18, 18)} ETH`;
  else {
    const known = CFG.token.address && lower(asset) === lower(CFG.token.address);
    // The project token's decimals come from the build's configuration when it states them; any other figure
    // comes from the page, and the note says so next to the amount in base units.
    const pinned = known && Number.isInteger(CFG.token.decimals) ? CFG.token.decimals : null;
    const decimals = pinned ?? (Number.isInteger(hint.decimals) && hint.decimals >= 0 && hint.decimals <= 36 ? hint.decimals : null);
    const symbol = known ? CFG.token.symbol : String(hint.symbol || "").slice(0, 16) || "tokens";
    text = decimals === null ? `${BigInt(amount).toString()} base units` : `${formatUnits(amount, decimals, decimals)} ${symbol}`;
    if (!known) return { label: "Amount", value: text, note: `Token ${short(asset)}; its name and decimals come from the page.` };
    if (pinned === null && decimals !== null) return { label: "Amount", value: text, note: `${BigInt(amount).toString()} base units, at ${decimals} decimals as the page read them from the token` };
  }
  return { label: "Amount", value: text, note: `${BigInt(amount).toString()} base units` };
}
const textRow = (label, value) => ({ label, value: String(value), block: true });

function describe(req, identity) {
  const f = req?.fields || {};
  const kind = req?.kind;
  if (!digests[kind] || kind === "types") throw new Error("The page asked for a kind of signature the frame does not know.");
  if (lower(f.identity) !== lower(identity)) throw new Error("The page asked for a signature for a different identity. Nothing was signed.");
  const digest = digests[kind](f);
  let title;
  let rows;
  switch (kind) {
    case "binding":
      title = "Link your identity to this wallet";
      rows = [addressRow("Wallet", f.wallet), contractRow("Registry", f.registry), { label: "Nonce", value: String(f.nonce) }];
      break;
    case "unbind":
      title = /^0x0{64}$/.test(lower(f.next)) ? "Revoke your identity from this wallet" : "Replace your identity on this wallet";
      rows = [addressRow("Wallet", f.wallet), ...(/^0x0{64}$/.test(lower(f.next)) ? [] : [addressRow("New identity", f.next)]), contractRow("Registry", f.registry), untilRow(f.expiresAt)];
      break;
    case "proof":
      title = "Sign a proof that you hold this key";
      rows = [addressRow("Wallet", f.wallet), { label: "Issued", value: when(f.issuedAt) }, untilRow(f.expiresAt), contractRow("Registry", f.registry)];
      break;
    case "transfer":
      title = "Send from your wallet";
      rows = [amountRow(f.asset, f.amount, req.hint), addressRow("To", f.to), addressRow("From wallet", f.wallet), untilRow(f.expiresAt), contractRow("Registry", f.registry)];
      break;
    case "withdraw":
      title = "Withdraw from your vault";
      rows = [amountRow(f.asset, f.amount, req.hint), addressRow("To", f.to), untilRow(f.expiresAt), contractRow("Vault", f.vault)];
      break;
    case "release":
      title = "Release a token bond";
      rows = [{ label: "Bond", value: `#${String(f.id)}` }, addressRow("To", f.to), untilRow(f.expiresAt), contractRow("Bond contract", f.bond)];
      break;
    case "agentLaunch":
      title = "Launch this agent";
      rows = [
        { label: "Name", value: String(f.name) },
        { label: "Ticker", value: String(f.symbol) },
        addressRow("Creator wallet", f.creator),
        { label: "Creator tax", value: `${(Number(f.taxBps || 0) / 100).toFixed(2).replace(/\.?0+$/, "")}% on every buy and sell` },
        addressRow("Tax goes to", f.feeTo && lower(f.feeTo) !== ETH ? f.feeTo : "The agent's treasury"),
        { label: "Picture", value: f.image?.length ? `${f.image.length.toLocaleString("en-US")} bytes` : "None" },
        textRow("Profile", f.profile || ""),
        contractRow("Launchpad", f.agents),
      ];
      break;
    case "login": {
      title = "Sign in to a website";
      const insecure = loginRules.insecure(f.origin);
      rows = [
        {
          label: "Website",
          value: String(f.origin),
          mono: true,
          note: "Sign in only to a website you opened yourself. This signature moves nothing and costs no gas.",
          warn: insecure ? "This website does not use HTTPS." : "",
        },
        { label: "Challenge", value: String(f.challenge).length > 28 ? String(f.challenge).slice(0, 27) + "…" : String(f.challenge), title: String(f.challenge) },
        { label: "Issued", value: when(f.issuedAt) },
        untilRow(f.expiresAt),
        contractRow("Registry", f.registry),
      ];
      break;
    }
    case "recoveryWithdraw":
      title = "Move funds out of a recovery vault";
      rows = [
        amountRow(f.asset, f.amount, req.hint),
        addressRow("To", f.to),
        addressRow("Vault", f.vault, "Two of the vault's three keys sign this same request."),
        { label: "Action number", value: String(f.nonce), note: "Valid only while the vault has taken this many actions." },
        untilRow(f.expiresAt),
        contractRow("Recovery contract", f.recovery),
      ];
      break;
    case "recoveryKey": {
      const n = Number(f.index);
      title = "Replace a key of a recovery vault";
      rows = [
        addressRow("Vault", f.vault, "Two of the vault's three keys sign this same request."),
        { label: "Key replaced", value: n >= 0 && n <= 2 ? `Key ${n + 1} of 3` : `Position ${String(f.index)}`, warn: n >= 0 && n <= 2 ? "" : "The vault has no key at this position." },
        addressRow("New key", f.next, "Its holder can then sign for this vault with one other key."),
        { label: "Action number", value: String(f.nonce), note: "Valid only while the vault has taken this many actions." },
        untilRow(f.expiresAt),
        contractRow("Recovery contract", f.recovery),
      ];
      break;
    }
    case "inboxKey": {
      // Only this identity's own inbox key is signed: a page cannot have it publish a key someone else holds.
      const k = typeof f.kemKey === "string" ? fromHex(f.kemKey) : f.kemKey instanceof Uint8Array ? f.kemKey : new Uint8Array(0);
      if (k.length) {
        if (!session || lower(session.identity) !== lower(identity)) throw new Error("Unlock your key first: the frame checks that the inbox key is this identity's own.");
        if (toHex(k) !== toHex(kemOf().publicKey)) throw new Error("The page asked to publish an inbox key that this identity did not make. Nothing was signed.");
      }
      title = k.length ? "Publish your inbox key" : "Take your inbox key down";
      rows = [
        k.length
          ? { label: "Inbox key", value: "This identity's own ML-KEM-768 key, made in this frame", note: `keccak256 ${short("0x" + toHex(keccak(k)), 12, 8)}` }
          : { label: "Inbox key", value: "None. New messages to you are refused until you publish it again." },
        { label: "Key version", value: String(f.version) },
        untilRow(f.expiresAt),
        contractRow("Inbox", f.inbox),
      ];
      break;
    }
    case "inboxMessage":
      title = "Sign your message";
      rows = [addressRow("To", identityFromId(String(f.to))), textRow("Message", f.text), contractRow("Inbox", f.inbox)];
      break;
    case "agentAct": {
      const K = { 0: "Publish a post", 1: "Change the profile", 2: "Move the agent to a new key", 3: "Change where the tax goes", 4: "Change the picture" };
      const k = Number(f.kind);
      title = K[k] || "Sign an agent action";
      const data = f.data;
      const detail =
        k === 0 || k === 1
          ? [textRow(k === 0 ? "Post" : "Profile", data)]
          : k === 2
            ? [addressRow("New key", "0x" + toHex(data))]
            : k === 3
              ? [addressRow("Tax goes to", /^0{40}$/.test(toHex(data)) ? "The agent's treasury" : "0x" + toHex(data))]
              : [{ label: "Picture", value: data?.length ? `${data.length.toLocaleString("en-US")} bytes` : "None" }];
      rows = [{ label: "Agent", value: `#${String(f.agentId)}` }, ...detail, untilRow(f.expiresAt), contractRow("Launchpad", f.agents)];
      break;
    }
    default:
      title = "Sign a request";
      rows = [];
  }
  return { title, rows: [...rows, chainRow(f.chainId)], digest };
}

/* ---------- Views ---------- */
const view = () => $("#view");
let pending = null; // { id, op, resolve, reject, busy }
function show(...nodes) {
  view().replaceChildren(...nodes.filter(Boolean));
  disarm(true);
  sizeChanged();
}

/* ---------- A frame the page covers, fades, resizes or flashes up ----------
   The page decides where the frame sits and how it looks, so code in the page could cover or fade it, or show it
   under the pointer just before a click, to get a click on Sign that the person did not mean. So the primary
   button (Sign, Unlock, Make the key…) turns on only ARM_MS after the frame was last shown, resized or brought
   back into view; and where the browser can tell (IntersectionObserver v2, in Chromium-based browsers), it stays
   off while any part of the frame is covered, faded or transformed by the page. A new view turns on all of its
   fields and buttons together, ARM_MS after it is shown (Chromium also drops input to a frame that moved in the
   last half second once the frame watches its own visibility). */
const ARM_MS = 700;
const COVERED = "Part of this frame is covered or faded by the page, so its button stays off until the frame is fully in view.";
let armed = false;
let armTimer = null;
let shown = null; // what IntersectionObserver v2 last said; null where the browser cannot tell
function disarm(all) {
  armed = false;
  clearTimeout(armTimer);
  if (!$("#go")) return;
  for (const c of view().querySelectorAll(all === true ? "button, input" : "#go")) c.disabled = true;
  armTimer = setTimeout(() => {
    // Still hidden or covered: say so (only now, so a frame that is just opening shows no warning), and arm again
    // once it is back in view.
    if (shown === false) return setError(COVERED);
    if (document.visibilityState !== "visible") return;
    armed = true;
    if (pending?.busy) return;
    for (const c of view().querySelectorAll("button, input")) c.disabled = false;
    if (!view().contains(document.activeElement)) focusFirst();
  }, ARM_MS);
}
const ready = () => armed && shown !== false && document.visibilityState === "visible";
try {
  if ("isVisible" in IntersectionObserverEntry.prototype) {
    new IntersectionObserver(
      (entries) => {
        const v = !!entries[entries.length - 1].isVisible;
        if (v === shown) return;
        shown = v;
        if (v && $("#err")?.textContent === COVERED) setError("");
        disarm();
      },
      { trackVisibility: true, delay: 100 },
    ).observe(document.documentElement);
  }
} catch {
  shown = null;
}
addEventListener("resize", disarm);
document.addEventListener("visibilitychange", disarm);
function idle() {
  show(
    el(
      "div",
      { class: "idle" },
      el("p", { class: "lead", text: session ? "Your key is unlocked in this frame." : "No key is unlocked." }),
      el("p", { class: "muted", text: session ? `${short(session.address, 26, 6)} · locks after 15 minutes without use.` : "Keys are unlocked and used here, apart from the page." }),
    ),
  );
}
function rowsView(rows) {
  return el(
    "dl",
    { class: "rows" },
    rows.map((r) =>
      el(
        "div",
        { class: "row" + (r.block ? " row--block" : "") + (r.warn ? " row--warn" : "") },
        el("dt", { text: r.label }),
        el("dd", { class: r.mono ? "mono" : "", title: r.title || null }, el("span", { text: r.value }), r.note ? el("small", { text: r.note }) : null, r.warn ? el("strong", { text: r.warn }) : null),
      ),
    ),
  );
}
const errorLine = () => el("p", { class: "error", role: "alert", id: "err" });
function setError(text) {
  const e = $("#err");
  if (e) e.textContent = text || "";
  sizeChanged();
}
function busy(on, label) {
  if (pending) pending.busy = on;
  document.querySelectorAll("#view button, #view input").forEach((b) => (b.disabled = on || (b.id === "go" && !armed)));
  const s = $("#stage");
  if (s) s.textContent = on ? label || "Working…" : "";
  sizeChanged();
}
function actions(primary, onPrimary) {
  return el(
    "div",
    { class: "actions" },
    el("button", { type: "button", class: "primary", id: "go", disabled: true, onclick: () => ready() && onPrimary() }, primary),
    el("button", { type: "button", class: "ghost", onclick: () => cancel() }, "Cancel"),
    el("span", { class: "stage", id: "stage", role: "status" }),
  );
}
const passField = (id, label, autocomplete) =>
  el("label", { class: "field" }, el("span", { text: label }), el("input", { id, type: "password", autocomplete, maxlength: 1024, spellcheck: "false", autocapitalize: "off" }));
function onEnter(handler) {
  view().querySelectorAll("input").forEach((i) => i.addEventListener("keydown", (e) => e.key === "Enter" && !e.isComposing && (e.preventDefault(), ready() && handler())));
}
function focusFirst() {
  const i = view().querySelector("input, #go");
  i?.focus({ preventScroll: true });
}

/* ---------- Requests ---------- */
function finish(result) {
  const p = pending;
  pending = null;
  idle();
  p?.resolve(result);
}
function fail(err, code) {
  const p = pending;
  p?.onCancel?.();
  pending = null;
  idle();
  p?.reject(Object.assign(new Error(err?.message || String(err)), { code: code || err?.code || "error" }));
}
function cancel() {
  if (pending && !pending.busy) fail(new Error("Cancelled in the signer."), "cancelled");
}

// The kinds of key the frame opens. identity: the encrypted backup of a wallet's identity; agent and recovery:
// encrypted key files (an agent's key, a recovery vault key); paper: a recovery vault key typed from paper.
const FILES = { agent: agentKey, recovery: recoveryKey };
const KINDS = {
  identity: { noun: "backup", unlock: "Unlock your identity", label: "Passphrase", fact: "Identity" },
  agent: { noun: "key file", unlock: "Unlock the agent's key", label: "Agent key passphrase", fact: "Agent key" },
  recovery: { noun: "key file", unlock: "Unlock your recovery key", label: "Key file passphrase", fact: "Recovery key" },
  paper: { noun: "paper key", unlock: "Type your paper key", label: "Paper key (14 groups of 4)", fact: "Paper key" },
};
const formatOf = (f) => (Object.hasOwn(KINDS, f) ? f : "identity");
const paperField = () =>
  el(
    "label",
    { class: "field" },
    el("span", { text: KINDS.paper.label }),
    el("input", { id: "pass", type: "text", autocomplete: "off", maxlength: 120, spellcheck: "false", autocapitalize: "characters", class: "mono", placeholder: "XXXX-XXXX-XXXX-…" }),
  );

// open: unlocks a key: a backup or a key file with a passphrase typed here, or a paper key typed here.
//   keep: true  → the key stays unlocked for later sign requests
//   sign        → a request signed once with this key, which is then wiped (keep must be false)
//   probe: true → a fresh message signed once, to show the key still signs (keep must be false)
//   identity    → (paper keys) the identity the typed key must have; a request's fields.identity also sets it
function opOpen(msg) {
  const format = formatOf(msg.format);
  const kind = KINDS[format];
  let file = null;
  let record;
  if (format === "paper") {
    const want = lower(msg.identity || msg.sign?.fields?.identity || "");
    if (want && !/^0x[0-9a-f]{64}$/.test(want)) throw new Error("The page sent an identity that is not 32 bytes.");
    record = { identity: want, wallet: null };
  } else if (FILES[format]) {
    file = FILES[format].parse(typeof msg.file === "string" ? msg.file : JSON.stringify(msg.file));
    record = { identity: file.identity, wallet: null };
  } else {
    file = identityBackup.parse(msg.file);
    record = { identity: identityId(file.identity.address), wallet: file.identity.wallet };
  }
  if (msg.wallet && lower(msg.wallet) !== lower(record.wallet)) throw new Error("This backup belongs to another wallet.");
  const once = !msg.keep;
  if (msg.probe && !once) throw new Error("A backup test does not keep the key.");
  let plan = null;
  if (once && msg.sign) {
    if (format === "paper" && !record.identity) throw new Error("The page did not say which key should sign.");
    plan = describe(msg.sign, record.identity);
  }
  const title = plan ? plan.title : msg.probe ? `Open your ${kind.noun} to test it` : kind.unlock;
  const intro =
    format === "paper"
      ? plan
        ? "Type the key from your paper. It is used only for this signature, then wiped from the frame."
        : "Type the key from your paper. It stays in this frame; the page gets only its public key and, later, signatures."
      : plan
        ? `This ${kind.noun} is opened only for this signature, then wiped from the frame.`
        : msg.probe
          ? `The ${kind.noun} is opened in this frame, checked and wiped. Nothing is kept.`
          : "Your passphrase is typed and your key unlocked inside this frame. The page gets only signatures.";
  const facts =
    format === "paper"
      ? record.identity
        ? [addressRow("Key", record.identity)]
        : []
      : [
          addressRow(kind.fact, format === "identity" ? short(file.identity.address, 26, 6) : record.identity),
          ...(record.wallet ? [addressRow("Wallet", record.wallet)] : []),
        ];
  const submit = async () => {
    const pass = $("#pass").value;
    if (!pass) return setError(format === "paper" ? "Type the paper key." : "Enter the passphrase.");
    setError("");
    busy(true, format === "paper" ? "Reading the key…" : "Decrypting in this frame…");
    await tick();
    let seed;
    let keys = null;
    try {
      if (format === "paper") {
        seed = paperKey.decode(pass);
        keys = pq.keygen(seed);
        if (record.identity && "0x" + toHex(commitment(keys.publicKey)) !== record.identity) throw new Error("This paper key is not the key this request is for.");
      } else if (FILES[format]) {
        const k = await FILES[format].decrypt(file, pass);
        k.seed.fill(0);
        keys = { publicKey: k.publicKey, secretKey: k.secretKey };
      } else {
        seed = await identityBackup.decrypt(file, pass);
        keys = pq.keygen(seed);
        if (toHex(keys.publicKey) !== file.identity.publicKey) throw new Error("The decrypted key does not match this backup's identity.");
      }
    } catch (err) {
      keys?.secretKey.fill(0);
      busy(false);
      $("#pass").value = "";
      setError(err.message);
      $("#pass").focus();
      return;
    } finally {
      seed?.fill(0);
    }
    $("#pass").value = "";
    const identity = "0x" + toHex(commitment(keys.publicKey));
    const info = { identity: record.identity || identity, address: identityAddress(keys.publicKey), publicKey: toHex(keys.publicKey), wallet: record.wallet };
    try {
      if (plan) {
        busy(true, "Signing…");
        await tick();
        const signature = pq.sign(plan.digest, keys.secretKey);
        if (!pq.verify(signature, plan.digest, keys.publicKey)) throw new Error("The signature did not verify in the frame.");
        return finish({ ...info, signature, digest: plan.digest });
      }
      if (msg.probe) {
        const message = utf8(`${CFG.short} backup test ${toHex(randomSeed())}`);
        const signature = pq.sign(message, keys.secretKey);
        return finish({ ...info, probe: { message, signature } });
      }
      return finish(keep(format, keys, record));
    } catch (err) {
      fail(err);
    } finally {
      if (once || plan || msg.probe) keys.secretKey.fill(0);
    }
  };
  show(
    el("h1", { text: title }),
    el("p", { class: "muted", text: intro }),
    facts.length || plan ? rowsView(plan ? [...facts, ...plan.rows] : facts) : null,
    plan ? el("p", { class: "digest", text: `Digest 0x${toHex(plan.digest)}` }) : null,
    format === "paper" ? paperField() : passField("pass", kind.label, "current-password"),
    errorLine(),
    actions(plan ? (format === "paper" ? "Sign" : "Unlock and sign") : msg.probe ? "Open and test" : format === "paper" ? "Use this key" : "Unlock", submit),
  );
  onEnter(submit);
}

// create: a new key from 32 random bytes made here, encrypted with a passphrase typed here, or (paper) shown
// here to be written down, then checked by typing two of its groups back.
function opCreate(msg) {
  const format = formatOf(msg.format);
  if (format === "paper") return createPaper();
  const wallet = lower(msg.wallet);
  if (format === "identity" && !/^0x[0-9a-f]{40}$/.test(wallet)) throw new Error("Connect a wallet first.");
  const submit = async () => {
    const a = $("#pass").value;
    const b = $("#pass2").value;
    if (a.length < MIN_PASS) return setError(`Use a passphrase of at least ${MIN_PASS} characters.`);
    if (a !== b) return setError("The passphrases do not match.");
    setError("");
    busy(true, "Making 32 random bytes…");
    await tick();
    const seed = randomSeed();
    let keys;
    try {
      keys = pq.keygen(seed);
      busy(true, "Encrypting with your passphrase…");
      await tick();
      let file;
      if (FILES[format]) file = await FILES[format].encrypt(seed, a, format === "agent" ? { name: msg.note?.name, symbol: msg.note?.symbol } : {});
      else file = await identityBackup.encrypt({ address: identityAddress(keys.publicKey), publicKey: toHex(keys.publicKey), wallet, createdAt: new Date().toISOString() }, seed, a);
      if (format === "recovery" && !msg.keep) {
        const info = { identity: "0x" + toHex(commitment(keys.publicKey)), address: identityAddress(keys.publicKey), publicKey: toHex(keys.publicKey), wallet: null };
        keys.secretKey.fill(0);
        return finish({ ...info, file });
      }
      const info = keep(format, keys, { wallet: format === "identity" ? wallet : null });
      finish({ ...info, file });
    } catch (err) {
      keys?.secretKey.fill(0);
      fail(err);
    } finally {
      seed.fill(0);
    }
  };
  const heading = { identity: "Create your identity key", agent: "Make the agent's key", recovery: "Make a recovery key file" }[format];
  show(
    el("h1", { text: heading }),
    el("p", { class: "muted", text: "The key is made and encrypted inside this frame. The page gets the encrypted file and the public key." }),
    format === "identity" ? rowsView([addressRow("Wallet", wallet)]) : null,
    passField("pass", "New passphrase (12 characters or more)", "new-password"),
    passField("pass2", "Confirm the passphrase", "new-password"),
    errorLine(),
    actions(format === "identity" ? "Create the key" : "Make the key", submit),
  );
  onEnter(submit);
}

// A paper key: made here, shown only here, and given to the page only as its public key once two of its
// groups have been typed back.
function createPaper() {
  let seed = randomSeed();
  const text = paperKey.encode(seed);
  const groups = text.split("-");
  const pick = [];
  const r = randomSeed();
  pick.push(r[0] % 7, 7 + (r[1] % 7));
  r.fill(0);
  const wipeSeed = () => seed && (seed.fill(0), (seed = null));
  const confirm = async () => {
    const got = pick.map((_, i) => String($(`#g${i}`).value).toUpperCase().replace(/[\s-]+/g, "").replace(/O/g, "0").replace(/[IL]/g, "1"));
    if (got.some((g, i) => g !== groups[pick[i]])) return setError("A group does not match. Check what you wrote, then type them again.");
    setError("");
    busy(true, "Making the public key…");
    await tick();
    let keys;
    try {
      keys = pq.keygen(seed);
      const info = { identity: "0x" + toHex(commitment(keys.publicKey)), address: identityAddress(keys.publicKey), publicKey: toHex(keys.publicKey), wallet: null };
      finish(info);
    } catch (err) {
      fail(err);
    } finally {
      keys?.secretKey.fill(0);
      wipeSeed();
    }
  };
  const step2 = () => {
    show(
      el("h1", { text: "Check what you wrote" }),
      el("p", { class: "muted", text: `Type groups ${pick[0] + 1} and ${pick[1] + 1} from your paper. The key is not shown again.` }),
      ...pick.map((g, i) =>
        el("label", { class: "field" }, el("span", { text: `Group ${g + 1}` }), el("input", { id: `g${i}`, type: "text", autocomplete: "off", maxlength: 8, spellcheck: "false", autocapitalize: "characters", class: "mono" })),
      ),
      errorLine(),
      actions("Check and finish", confirm),
    );
    onEnter(confirm);
    $("#g0").focus({ preventScroll: true });
  };
  show(
    el("h1", { text: "Write down your paper key" }),
    el(
      "p",
      { class: "muted", text: "Write these 14 groups on paper, in order, and keep the paper somewhere safe and apart from this device. Do not photograph it or store it online. It is shown only here, never to the page." },
    ),
    el("ol", { class: "paper" }, groups.map((g) => el("li", { class: "mono", text: g }))),
    el("p", { class: "muted", text: "This key is one of a vault's three. Alone it moves nothing; with one other key of the vault it moves everything." }),
    errorLine(),
    actions("I wrote it down", step2),
  );
  pending.onCancel = wipeSeed;
}

// sign: one request, signed with the unlocked key after a click on Sign.
function opSign(msg) {
  if (!session) throw Object.assign(new Error("The key is locked. Unlock it again."), { code: "locked" });
  const plan = describe(msg.request, session.identity);
  touch();
  const submit = async () => {
    if (!session) return fail(new Error("The key locked. Unlock it again."), "locked");
    busy(true, "Signing…");
    await tick();
    try {
      const signature = pq.sign(plan.digest, session.secretKey);
      if (!pq.verify(signature, plan.digest, session.publicKey)) throw new Error("The signature did not verify in the frame.");
      touch();
      finish({ signature, digest: plan.digest });
    } catch (err) {
      fail(err);
    }
  };
  show(
    el("h1", { text: plan.title }),
    el("p", { class: "muted", text: `Signed by ${short(session.address, 26, 6)}. Check the details, then sign.` }),
    rowsView(plan.rows),
    el("p", { class: "digest", text: `Digest 0x${toHex(plan.digest)}` }),
    errorLine(),
    actions("Sign", submit),
  );
}

const OPS = {
  hello: () => ({ ok: true, unlocked: !!session }),
  status: () => ({ unlocked: !!session, identity: session?.identity || null, address: session?.address || null, publicKey: session ? toHex(session.publicKey) : null }),
  lock: () => (wipe(), idle(), {}),
  theme: (m) => (document.documentElement.dataset.theme = m.theme === "dark" ? "dark" : "light", {}),
  // Sent by the page once it has shown the frame: a hidden frame cannot take focus.
  focus: () => (pending && focusFirst(), {}),
  inboxKey: () => {
    if (!session) throw Object.assign(new Error("The key is locked. Unlock it again."), { code: "locked" });
    touch();
    return { identity: session.identity, kemKey: toHex(kemOf().publicKey) };
  },
  // messages: up to 200 of { chainId, inbox, version, from, kemCiphertext, payload }, sent to the unlocked
  // identity. Each comes back as { text, publicKey, signature } or { error }.
  decrypt: async (m) => {
    if (!session) throw Object.assign(new Error("The key is locked. Unlock it again."), { code: "locked" });
    const list = Array.isArray(m.messages) ? m.messages.slice(0, 200) : [];
    const { secretKey } = kemOf();
    const to = session.identity;
    touch();
    const out = [];
    for (const x of list) {
      let plain = null;
      try {
        plain = await inbox.decrypt({ chainId: x.chainId, inbox: x.inbox, to, version: x.version, from: x.from, kemCiphertext: x.kemCiphertext, payload: x.payload, kemSecretKey: secretKey });
        const { text, publicKey, signature } = inbox.unpack(plain);
        out.push({ text, publicKey: publicKey ? toHex(publicKey) : null, signature: signature ? toHex(signature) : null });
      } catch (err) {
        out.push({ error: err.message });
      } finally {
        plain?.fill(0);
      }
    }
    return out;
  },
};
const VIEWS = { open: opOpen, create: opCreate, sign: opSign };

addEventListener("message", (e) => {
  if (e.source !== parent || !allowed(e.origin)) return;
  if (parentOrigin && e.origin !== parentOrigin) return;
  parentOrigin = e.origin;
  const msg = e.data;
  if (!msg || msg.v !== 1 || typeof msg.op !== "string") return;
  const reply = (body) => post({ id: msg.id, ...body });
  if (msg.op === "cancel") {
    if (pending && pending.id === msg.target && !pending.busy) fail(new Error("Cancelled by the page."), "cancelled");
    return;
  }
  if (OPS[msg.op]) {
    new Promise((resolve) => resolve(OPS[msg.op](msg))).then(
      (result) => reply({ ok: true, result }),
      (err) => reply({ ok: false, error: err.message, code: err.code || "error" }),
    );
    return;
  }
  if (!VIEWS[msg.op]) return reply({ ok: false, error: "Unknown request.", code: "error" });
  if (pending) return reply({ ok: false, error: "The signer is busy with another request.", code: "busy" });
  pending = {
    id: msg.id,
    busy: false,
    resolve: (result) => reply({ ok: true, result }),
    reject: (err) => reply({ ok: false, error: err.message, code: err.code || "error" }),
  };
  try {
    VIEWS[msg.op](msg);
    post({ ev: "show", id: msg.id });
  } catch (err) {
    fail(err);
  }
});
addEventListener("keydown", (e) => e.key === "Escape" && cancel());
addEventListener("pagehide", () => wipe());
new ResizeObserver(sizeChanged).observe(document.documentElement);
const theme = /[#&]theme=(dark|light)/.exec(location.hash);
if (theme) document.documentElement.dataset.theme = theme[1];
idle();
