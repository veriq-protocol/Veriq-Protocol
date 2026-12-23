/* Sign in with Veriq, for other websites. Built by scripts/build-login.mjs into
     /js/veriq-login.js   a classic script that defines window.VeriqLogin (for pages)
     /js/veriq-login.mjs  an ES module with the same functions (for servers: Node 18+, Deno, Bun; and pages)

   signIn() opens veriqprotocol.com/login in a small window. There the person picks the identity saved in
   that browser, checks the website's origin and types their passphrase in Veriq's isolated signing frame.
   The key signs a Veriq.Login digest over the website's origin and its one-time challenge, and the window
   sends back the response below. The key never leaves veriqprotocol.com.

   verify() is what the website's SERVER runs on that response. It needs no library and no key: it rebuilds
   the digest, then reads the Veriq identity registry (is this identity linked to this wallet, and with which
   public key?) and asks the Veriq ML-DSA-44 verifier contract whether the signature is valid. Both are free
   eth_call reads of Robinhood Chain; nothing is sent and no gas is paid.

   The response (version 1):
     { type: "veriq-login", version: 1, chainId, registry, wallet, identity, address, origin, challenge,
       issuedAt, expiresAt, signature }
   identity is the 32-byte identity id; address the same identity written veriq:v1:ml-dsa-44:…; wallet the
   wallet the identity is linked to in the registry; signature the 2,420-byte ML-DSA-44 signature (hex). */
import { digests, loginRules, calldata, decode, deployments, fromHex, toHex, commitment, identityFromId } from "./core.js";

const CFG = __LOGIN__; // { site, networks: { [chainId]: { name, rpc, key } } } from site.config.json
const SITE = new URL(CFG.site).origin;
const NETWORKS = CFG.networks;
const MAINNET = Number(Object.keys(NETWORKS).find((id) => NETWORKS[id].key === "mainnet"));
const HEX = (n) => new RegExp(`^0x[0-9a-f]{${n}}$`);
const fail = (message, code) => Object.assign(new Error(message), { code });

export const VERSION = 1;
export const rules = { ttl: loginRules.TTL, maxTtl: loginRules.MAX_TTL, checkOrigin: loginRules.checkOrigin, checkChallenge: loginRules.checkChallenge };

/* ---------- In the website's page ---------- */

// A fresh challenge made in the page. A website with a server should make the challenge there instead,
// keep it until the sign-in is checked and accept it once; this is for trying things out.
export function challenge() {
  return toHex(crypto.getRandomValues(new Uint8Array(32)));
}

// Opens the sign-in window and resolves with the response, or rejects with code "blocked" (the browser
// blocked the window), "cancelled", "closed" or "timeout". Call it from a click, or the window is blocked.
// site: where the sign-in window opens; leave it to the default except to try a copy of the site locally.
export function signIn({ challenge: text, network = "mainnet", timeout = 600000, site = SITE } = {}) {
  if (typeof window === "undefined") return Promise.reject(fail("signIn() runs in a web page.", "environment"));
  const bad = loginRules.checkChallenge(text);
  if (bad) return Promise.reject(fail(bad, "challenge"));
  const base = new URL(site).origin;
  const url = new URL("/login/", base);
  if (network === "testnet") url.searchParams.set("network", "testnet");
  const left = Math.max(0, (window.screenX || 0) + ((window.outerWidth || 480) - 480) / 2);
  const top = Math.max(0, (window.screenY || 0) + ((window.outerHeight || 720) - 720) / 2);
  const popup = window.open(url.href, "veriq-login", `popup,width=480,height=720,left=${Math.round(left)},top=${Math.round(top)}`);
  if (!popup) return Promise.reject(fail("The browser blocked the sign-in window. Allow pop-ups for this site, or try again from a click.", "blocked"));
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (fn, value) => {
      if (done) return;
      done = true;
      removeEventListener("message", onMessage);
      clearInterval(watch);
      clearTimeout(timer);
      fn(value);
    };
    function onMessage(e) {
      if (e.source !== popup || e.origin !== base) return;
      const m = e.data;
      if (!m || m.v !== 1) return;
      if (m.type === "veriq:login:ready") popup.postMessage({ v: 1, type: "veriq:login:request", challenge: text }, base);
      else if (m.type === "veriq:login:response") finish(resolve, m.response);
      else if (m.type === "veriq:login:cancel") finish(reject, fail("The sign-in was cancelled.", "cancelled"));
    }
    addEventListener("message", onMessage);
    const watch = setInterval(() => popup.closed && finish(reject, fail("The sign-in window was closed.", "closed")), 400);
    const timer = setTimeout(() => {
      try {
        popup.close();
      } catch {}
      finish(reject, fail("The sign-in took too long.", "timeout"));
    }, timeout);
  });
}

// A "Sign in with Veriq" button in `target` (an element or a CSS selector). challenge: a string, or a
// function that returns one (or a promise of one), called on each click, e.g. to fetch it from the server.
export function button(target, { challenge: get, network, site, onSignIn, onError, label = "Sign in with Veriq" } = {}) {
  const host = typeof target === "string" ? document.querySelector(target) : target;
  if (!host) throw new Error("The element for the Sign in with Veriq button was not found.");
  const b = document.createElement("button");
  b.type = "button";
  b.className = "veriq-login-button";
  b.style.cssText =
    "display:inline-flex;align-items:center;gap:.6em;min-height:44px;padding:.55em 1.1em;border:1px solid #10201c;border-radius:4px;background:#10201c;color:#f2f0e9;font:600 15px/1.2 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;cursor:pointer";
  const mark = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  mark.setAttribute("viewBox", "0 0 16 16");
  mark.setAttribute("width", "16");
  mark.setAttribute("height", "16");
  mark.setAttribute("aria-hidden", "true");
  mark.innerHTML = '<rect x="1" y="1" width="14" height="14" rx="2" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M4.5 5l3.5 6.5L11.5 5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>';
  b.append(mark, document.createTextNode(label));
  b.addEventListener("click", async () => {
    b.disabled = true;
    try {
      // The window has to open in the click itself, so a challenge from a function must not take long.
      const text = typeof get === "function" ? await get() : get;
      const response = await signIn({ challenge: text, network, ...(site ? { site } : {}) });
      await onSignIn?.(response);
    } catch (err) {
      if (onError) onError(err);
      else if (err.code !== "cancelled" && err.code !== "closed") console.error(err);
    } finally {
      b.disabled = false;
    }
  });
  host.append(b);
  return b;
}

/* ---------- On the website's server (or anywhere) ---------- */

async function ethCall(rpc, to, data, f) {
  const res = await f(rpc, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to, data }, "latest"] }) });
  if (!res.ok) throw fail(`The RPC at ${rpc} answered ${res.status}.`, "rpc");
  const body = await res.json();
  if (body.error) throw fail(`The RPC refused the read: ${body.error.message || "error"}.`, "rpc");
  if (!body.result || body.result === "0x") throw fail("A Veriq contract returned no data on this network.", "rpc");
  return body.result;
}

// Checks a response. expected: { origin, challenge } exactly as the website issued them. Options: chainId
// (default Robinhood Chain mainnet), rpc (default the public RPC), now (seconds), maxAge (seconds since it was
// signed, default 600), fetch. Resolves with { identity, address, wallet, chainId, origin, issuedAt, expiresAt }
// when every check passes; rejects with an Error whose code says which check failed.
export async function verify(response, expected = {}, options = {}) {
  const r = response || {};
  const chainId = Number(options.chainId ?? MAINNET);
  const net = NETWORKS[String(chainId)];
  const rpc = options.rpc || net?.rpc;
  const f = options.fetch || globalThis.fetch;
  const now = Math.floor(Number(options.now ?? Date.now() / 1000));
  const maxAge = Number(options.maxAge ?? loginRules.MAX_TTL);
  if (!rpc) throw fail(`No RPC for chain ${chainId}; pass options.rpc.`, "rpc");
  if (r.type !== "veriq-login" || r.version !== VERSION) throw fail("This is not a Sign in with Veriq response (version 1).", "format");
  if (Number(r.chainId) !== chainId) throw fail(`The response is for chain ${r.chainId}, not ${chainId}.`, "chain");
  const registry = String(deployments.contracts.registry.address).toLowerCase();
  const verifier = String(deployments.contracts.verifier.address).toLowerCase();
  if (String(r.registry).toLowerCase() !== registry) throw fail("The response names another registry.", "registry");
  if (!expected.origin || r.origin !== expected.origin) throw fail("The response was signed for another website.", "origin");
  if (!expected.challenge || r.challenge !== expected.challenge) throw fail("The response answers another challenge.", "challenge");
  const bad = loginRules.checkOrigin(r.origin) || loginRules.checkChallenge(r.challenge);
  if (bad) throw fail(bad, "format");
  const wallet = String(r.wallet || "").toLowerCase();
  const identity = String(r.identity || "").toLowerCase();
  const signature = String(r.signature || "").toLowerCase();
  if (!HEX(40).test(wallet) || !HEX(64).test(identity) || !HEX(4840).test(signature)) throw fail("The response's wallet, identity or signature is malformed.", "format");
  const issuedAt = Number(r.issuedAt);
  const expiresAt = Number(r.expiresAt);
  if (!Number.isSafeInteger(issuedAt) || !Number.isSafeInteger(expiresAt) || expiresAt <= issuedAt) throw fail("The response's times are malformed.", "format");
  if (expiresAt - issuedAt > loginRules.MAX_TTL) throw fail("The signature is valid for longer than a sign-in should be.", "expired");
  if (issuedAt > now + 120) throw fail("The signature is dated in the future; check the server's clock.", "expired");
  if (expiresAt < now || now - issuedAt > maxAge) throw fail("The signature has expired. Sign in again.", "expired");
  const digest = digests.login({ chainId, registry, wallet, identity, origin: r.origin, challenge: r.challenge, issuedAt, expiresAt });

  // Free reads: the identity linked to the wallet, its public key, then the verifier contract's answer.
  const [linked] = decode(["bytes32"], await ethCall(rpc, registry, calldata("identityOf(address)", ["address"], [wallet]), f));
  if (String(linked).toLowerCase() !== identity) throw fail("This identity is not linked to this wallet in the Veriq registry.", "registry");
  const [publicKey] = decode(["bytes"], await ethCall(rpc, registry, calldata("publicKeyOf(address)", ["address"], [wallet]), f));
  if ("0x" + toHex(commitment(publicKey)) !== identity) throw fail("The registry's public key does not match the identity.", "registry");
  const [ok] = decode(["uint256"], await ethCall(rpc, verifier, calldata("verify(bytes,bytes,bytes)", ["bytes", "bytes", "bytes"], [publicKey, digest, fromHex(signature)]), f));
  if (ok !== 1n) throw fail("The ML-DSA-44 signature is not valid.", "signature"); // the contracts accept only the word 1
  return { identity, address: identityFromId(identity), wallet, chainId, origin: r.origin, issuedAt, expiresAt };
}
