/* Docs: sidebar navigation, search, "On this page" scrollspy and the interactive documentation widgets.
   Widget text lives in the page markup (data-* attributes and <template> elements). Pages that verify
   or encode load veriq-core.js first, which provides window.Veriq (ML-DSA-44, digests, ABI, contract reads). */
(() => {
  "use strict";
  const { esc, morph, validAddress } = window.Site;
  const SITE = window.SITE || {};
  const EVM = window.Site.EVM || { chainId: 4663, name: "Robinhood Chain", explorer: "" };

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  const flag = (name, on) => (on ? ` ${name}=""` : "");
  const fragment = (html) => {
    const tpl = document.createElement("template");
    tpl.innerHTML = html;
    return tpl.content.firstElementChild;
  };
  const core = () => window.Veriq || null;
  const NO_CORE = "The verification library (veriq-core.js) did not load. Reload the page to try again.";

  /* ================================================================== */
  /* Test fixture                                                        */
  /* ================================================================== */

  // Unpublished test fixture: a version 1 proof file signed offline with @noble/post-quantum.
  // Seed: 32 bytes of 0x07. Wallet and registry are placeholder addresses. Deterministic signing
  // (extraEntropy: false), so anyone can reproduce it. Never published on any chain.
  const FIXTURE = {
    version: 1,
    type: "veriq.proof",
    chainId: 4663,
    registry: "0x2222222222222222222222222222222222222222",
    wallet: "0x1111111111111111111111111111111111111111",
    identity: "veriq:v1:ml-dsa-44:a84a0ac8342f7ceb38bcb11eca943a71cab56ddcaa2507bf599ed143cbb94506",
    nonce: "0",
    issuedAt: 1765300000,
    expiresAt: 1765300300,
    publicKey: "224c619220720e1a170540ab01a770a466d3975ffe006bffc9c9aa18a7d165caaded4b21613ce8cfbf97f6d2c2d1560e1dae8eb89cc55addcee02b997fb9f4ccf7ea26bc9ffd8a17158f32e5da5597be2deeb0d0667547b6df36e24b7cd845df44d75ab8085f57b792932c466afcbdbfd16e3a272a8fd99fad9782b28fc210dc499a425f668b0204221fbe4883397e79818710d6add1822f71f53291e842677be80639a346302eee89c67246479e676609ec57e075a4c72d0f4f4e0fbcc35c26b893edc307c446cc06d02c61614ad137400e9b93e272734d98d407efd0cd2f2e4119749476f2fc81e5ad28027cdab005f667b1274c1b2e4e662be0814b097a4eff9fabc196928b2ecacf84db5ce8d910b0f50df75ca0ef5c838a5e1a87e12e5d01f2c6a74deff83265dbc2fba744aaad622e4784d4b6e29d5e477e47dfd11d4d30ba5bc4edbd312593a74bde5326b5a6abe87e36eb463872e1b6f8f7461975de613803b08da3469f2d41b23b3d97d23f3893191d99f7299e22f5c1c2b8138a7f3d9bbdc65d6ca894859399b5a5a75d6b8b44227f81f6ccbf8ca4f51d5435816f241ed3acfb817349ca7bc02ce1e70d12d9725f6f69ac04e023a11f96cb6c7d748f4d618a33a694c5b273b6f512832dd4deb452a393ea5ee0c25537361e78bade7894079d819597c30fe5b3e0cb750953840bf3cd3ea5d764748dade95383b743321ac2f211a7e4c7e363666712e0c4fdd90a0d522e62919cbd3c86124329cda46d01871b685c14ae119899e809549e0f0ef8fbf4d000cc1a988c3614477849ff4a042bed52357c98eb6ccbef7c4f5f11829878dbd5185ec5b935515a94aca02e006afcdd7004e729aaada294f02246f2c334a531f440a322d49b9f816a483d4d58d64192f5faf98719e2f81036c229e5644e780ff2ad90408599d8934312255ef0ce2baa2f4e0cc5600b436e7e7b26018236d934c7d28aeccc220f5c9d74fe68dee189ec922db22d5deefdd53896b68bc62dcc56d139abdfac12dc5dcb915972a9d9069070c6251e87310218082531b03cc1529fea52dd28a0b05680dab320d7fb46a2fcca5a7441faa90cd7e2467476b7f8867a3d8d845171aec90f2c5783cae573e52717c4f8deed31f9cf8937cfdaf4792a20c2b82a336607e887f004b2ff91f15af3e98b6552ac224ee08a2d2cea92f98fc90d547a7df7287325bbced147bc93c776651adb4bc0fcdbd83e61298d6796b59aa667005a6391b6876e153b4dcf7e2c73f9b280d0b4b64c3656bf1bdd73aeb02834e1631efa8a48003eda7eed0b6fff6d84183708abc552c1a5afd5136cfe378143299efec0ab5e36f30eade085b8b0e1cef0f2c06b4c899fe91b64c3f44d139fd88f687ae343ef58ff3ae21c32910a55a57e7d701393a964cd0671d08971425245117330ad9697f848a2539e05594572a30903a6ad12cf687628d16560d1fc8e837136f6278cae3725d4105f5cc330d513d3f0ed58d221dd1cae602834ee94649ff55455789c6f821bed82e699ff5a360d65ec2f2c77b4cc285a70953007089247b2937b9c7da3a7dc67de9e8f6517e57910389f6a449e42a42adb6eb46472ff7b18f036c03978c42f816f3302c2db7ec1923ba07aed1f93e0d06517901c3c2ac91ee60e4a1a4a67e554efa639c3c13027e8b7f5a7ce84acefdc3d75769d0a5626931cfb2bbcffba794cd588a662029a3735f7ded6784714e360a7c638c7495c888315ea4aa93ad919c7f88dd8f0477c5d15b6505774b06c37c9de0758a1b8b3ee2301be76cb8744c6ac123be21f7b1e694083b5eeb8cfa66b709747c3b9359621740981ede0046c2432c6f6",
    signature: "0e0cc0961aab019c33eea73233c910374c8511179542760e531ac4e40fca77e3141516dbb35dce3e84b3bd4277f87dff306a4597486d03b1b4608757c93ed91ad9bedd8cd3bb20793c2423c557d41ec6a4f2dfdf27e49309a1e60045f7f81ef756c0c00ef02db45e61119cbc05841a351b2d83168c4a04847c26f4c53cc83f50b4fe7a771db122eecc65af0e245ddec456d3d6a31238ad4d421b7e1658f3c91e5853eb8ebd1705086104d473ab24f4a3a511d660c6a18734af6058b4a5365aaa6db9a2b032f4eb21f19c137586e7418ef0f0f5a8a9450ee525907e36f1c42dcda2a409e2517f0b91a8ce3064f87242d5b0146dcb10f7efb1d702f74554a550ef6ad59fee8a3c3e21e464134a0c60d3238a60aa7a6b145c75e7d9b63000013e3fe5f0fe7fbe75541fdcfdb7662807e46996244dadc38a60396651278fd4e8a95aafeef92b9b357d8f0e59d4a89e9b567d3f81ecd73bc143832d2789d5e4eab2fd377f96ab5077043f489282facfc5a01f32379f02014af48ed33b5032145da28352fe09a1217d3184ba2336edaabec4139002cdcda0a4f808fc98fb3a65b8730cbe4717f8a3975e2d6e2b2e7fd99e8457632645bcdf539f70da2fb916c879faaae103a0248ee313437c0d67f3c3f6981b0139eddb957468bf91eaca81df2371cac09e5123eb2a513ef89c1aac44c4189fcb24ed71f1e52acb7bddf68d12c415c1e739c32401879b2bd98f36b29383af31a9735b75f9478bca01148dd82a3ffc8579a936ca98fc1925c90543dcf97672690d0b8f136362c6d05d7fac8bad008357fb778091371d7aa7218c372ba06ba0163d4597071612295cfb1606ce814cefc8fbd6f8c4dd3b4484208effc8286d1ca8346bf7528b686c20b6c854c806999eaf08c22ffe535ee4efa3aa79240f07580e573601698fb79a11e859729fe6a98de0380fadbc8b544fbe5f75d1e5f4a5c0273df5e9b740ffd5019a259ea93cd8c2cb341aad4c0793cb82a8e1efe3ca72a278a8d4cc59b66f7bccd65b320785c44af728c06f38e2a6e024b3a92975aa4092834618a99317f15bf46f6d7b5fe8b20d76b67c5f7fe3b7160403fb64ae8a1446b9a084992bef833775d57b60d4a689c12796b1f034e659e0b2a6fc6db6abf8a8b9c0c75aa860fed1f2ebc0db0168b8c1abae475d699486089106f95d65533aca905b9c2b6adac2aedfa37d25b962ef4ce6f7beedff36bc3c5db91647a460029350c702a7ca2fdf24c9fb7256b1a09e64f0282d0c7b36edf7df28da6eca23a3dd5c71eb73431384cc551ba6dac03d89d4b724b6c8602e66c708300354618a0f9309c99870b2aa272a1abbf1d0ea659dc3cc48fdb7d4bf7c0f19d43e7a4ee2846eb36bb065d32b27d2c9e2b500633d6a525f6430fa5ac7f9f8813cc10ff5a1edbe3d62e99766aa8472d5873316381bcb2e58f64efd38ce11184ceccf6943e49584910b8323b2023f9b29344f959d3a9cf56b3cab22ea936f22fe16a69f19ba8bc55e5db48b0e495495b5b5ca449d466c4e1269f79d77fe56d14a0ff8cdb03f9d3f2b504d2231bb2dc9829f9f818a546b736f00047b455125e46d5899ccfe43a7f9ec4775c45c5a791ee989e670bd40c0670ea66b88f2d3b625d9ec6f481feee8f158471b2ae7e7260862bfedd2fc38ccb3f0f8112ae493066e710fa95839ec015ee2d89e186e469f711a3f586cafa3dff287043cc6f15833833edf04f42ad0e438e2c5005935f3bcc3ebb30d279418df0fa3fc3691f3153ae8aba2dbe13c423fc196a6e4846fbcf898546889b8b55be70fa499e1e911c30588862d00a4581c20de1cc3a4e3302e5d761b218e041c856283a8c3178622a27e2b48198197f0845c46c6f18cf0e265a8c31690b1dd1fe40d92cb1dfcf5a93f80729e06d70dd9e3c146a539241fcf7a35f23f6f3e49f86839b7f3d4ae6ad2cff1fdd4bd46a45c5fd273121dc9b0ef79c583e5a8d6ac9f574c3f5b0183b216e77568839fba2e524ba8c541bbc8edb8556444b9918799ad10a27267d1362605ff550536addb1557b90d33f6a647b27953467c993e0cb61ca2401e7843fddea489145d609df6cf09e11ada6ead45b052321c98ec9a084ed5477bad3de5d4843663f9a00b7404f7798906a9d449378f55d17bcd6ea09deba0706184b0b1214751647faa1574da352759b3ba514957a9b6226d1dc564b9e5a10fae5b74b9ad92d4d3f6fe643c47ac25afb096c1f626c9c775a20d4fb119e084602a8a34f7f744239b1364c448d9e0e7853d5903a2a983af57d8202a0a4dbe74e9ca3e06cf59d8dbfd2400756c607d9f8c5ef0c1f54eaf9d754419a3e08643d8ad6277b40ca67d7bceacc6c6f5b464ff440f8081d4e4c5004aaaa5317b28040d22b0df161973c696d0df6f4f5847e040d4e24c8a483a0713fa97c26de9187e531779e53ce9ed400062c96b134f23a787d6bc4dea2399278ee8884506721b50204cfa796dc734b6236c6539311001511766091685d601fe6fa57fa85f537bdfab3a937514e134daa4b23cbae1ed530c9eb274cae681678391a84f408cce5ef91c99a9793e0fc3b92fecb3f7f6eadbdc25d5fb025776a569febfc13e5beed9091934113fb712c2f8845f5a067e8462d3d60b07c519c3c6a4fb66056aa6a4685288cf9abf91f1aec50c4ac44f0becb9c0e85102c01b5a78aa189305e9ca25fd924d4aa8fb27e7de9e972e1b46b3e21899e7358eb0335e70297a0205f4cbe134247a168e0df5ccf70ac23673b2b55f3e0b996c477e53cb1a07d07b63366002774c1bbfd760d2b612503e2d85f86e415fdb4a5945f1e4dbfc0a9625f5b98f6fabc474d95e0d22298c8dc4918e9fc6ad054899fa8da359245a55a4f4a6a1169a6b5ac0b64c04625e223f5f29e8969d0913bc880f0d97c2c38ddb5644f14aef802ea7c590935b4edb98740650d7688426a2b719c036e8e50b20b11e9330b501ab600e9b8c1087004329f7d82f3de70b4bbc594c78003a45d43685e17ddccc25bd63013e5c4295c76ec43cc6bdcd5ceaad726807c7168b946bfe47394d47d023069708a3693d2cd5d8a7c2f36b5ab0ed4b9b600766fc2b29a82e10ff457471c1b6b711ff13570c65caf4fa1dabb7b23583ef19f403a8b02e441aa8fc02c180bdf4d40bc1ede2ec37e2ce23c48579bf3b14f96f876157f20e16c56a25f86ebf110efa58ed2516609f416272c2beb1f937feee45b94e2fbce9f371b6874beda456beb46248cce4cae1559716891f60bbb52bc8362b91b6ea6950763e8eba2de83b0cda3ecc9943fcf9131c35393f4d889fa8db0c20353b414360727a8791a6bbcccddbe5e9f1f2f81d284456656b7778898bacebf40b2c368a90abc2c3cdd0f4000000000000000000000000000000000000000000000000000a1f2c37",
  };
  const ETH = "0x0000000000000000000000000000000000000000";
  // Digest calculator defaults: the test vectors listed on the Signed digests page.
  const VECTORS = {
    binding: { chainId: "4663", registry: "0x2222222222222222222222222222222222222222", wallet: "0x1111111111111111111111111111111111111111", identity: "", nonce: "0" },
    unbind: { chainId: "4663", registry: "0x2222222222222222222222222222222222222222", wallet: "0x1111111111111111111111111111111111111111", identity: "", next: "0x" + "0".repeat(64), nonce: "3", expiresAt: "1765303600" },
    proof: { chainId: "4663", registry: "0x2222222222222222222222222222222222222222", wallet: "0x1111111111111111111111111111111111111111", identity: "", nonce: "0", issuedAt: "1765300000", expiresAt: "1765300300" },
    transfer: { chainId: "4663", registry: "0x2222222222222222222222222222222222222222", wallet: "0x1111111111111111111111111111111111111111", identity: "", asset: ETH, to: "0x4444444444444444444444444444444444444444", amount: "10000000000000000", nonce: "1", expiresAt: "1765303600" },
    withdraw: { chainId: "4663", vault: "0x3333333333333333333333333333333333333333", identity: "", asset: ETH, to: "0x4444444444444444444444444444444444444444", amount: "50000000000000000", nonce: "0", expiresAt: "1765303600" },
  };

  /* ================================================================== */
  /* Code highlighting (same tokenizer as the docs generator)            */
  /* ================================================================== */

  const TOKEN =
    /("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`|\/\/[^\n]*|#[^\n]*|\b(?:const|let|async|await|return|if|else|for|of|throw|import|from|export|function|new|true|false|null|curl)\b|\b0x[0-9a-fA-F]+\b|\b\d+(?:\.\d+)?n?\b)/g;
  function highlight(text) {
    return String(text)
      .split(TOKEN)
      .map((part, i) => {
        if (i % 2 === 0) return esc(part);
        const kind = /^["'`]/.test(part) ? "string" : /^\d|^0x/.test(part) ? "number" : /^(\/\/|#)/.test(part) ? "comment" : "keyword";
        return `<span class="docs-token-${kind}">${esc(part)}</span>`;
      })
      .join("");
  }
  const codeBlock = (text) => `<pre class="docs-pre" tabindex="0"><code>${highlight(text)}</code></pre>`;
  // JSON with BigInt values written as decimal strings.
  const toJson = (value) => JSON.stringify(value, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2);

  /* ================================================================== */
  /* Public proof files (version 1)                                      */
  /* ================================================================== */

  const PREFIX = "veriq:v1:ml-dsa-44:";
  const IDENTITY_RE = /^veriq:v1:ml-dsa-44:[a-f0-9]{64}$/;
  const MAX_PROOF = 16384;
  const SECRET_FIELD = /^(ciphertext|recovery|private.?key|secret.?key|passphrase|seed|mnemonic)$/i;
  const isRecord = (v) => !!(v && typeof v === "object" && !Array.isArray(v));
  const hexOf = (v, bytes) => typeof v === "string" && v.length === 2 * bytes && /^[0-9a-f]+$/i.test(v);

  // Strict parser: returns a normalized proof file or throws a readable error. No network.
  function parseProof(text) {
    if (new TextEncoder().encode(text).length > MAX_PROOF) throw new Error("The file is larger than 16 KiB. A proof file is about 7.7 KB.");
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error("The file is not valid JSON.");
    }
    if (!isRecord(json)) throw new Error("The file is not a proof file.");
    const stack = [json];
    while (stack.length) {
      const item = stack.pop();
      for (const [key, value] of Object.entries(item)) {
        if (SECRET_FIELD.test(key)) throw new Error("This file contains secret material, such as a backup. Open a public proof file instead.");
        if (value && typeof value === "object") stack.push(value);
      }
    }
    if (json.version !== 1 || json.type !== "veriq.proof") throw new Error("This is not a version 1 proof file (type \"veriq.proof\").");
    const wallet = validAddress(json.wallet);
    const registry = validAddress(json.registry);
    const time = (v) => Number.isSafeInteger(v) && v >= 0;
    if (!Number.isSafeInteger(json.chainId) || json.chainId <= 0) throw new Error("chainId must be a positive integer.");
    if (!registry || !wallet) throw new Error("registry and wallet must be 0x addresses.");
    if (typeof json.identity !== "string" || !IDENTITY_RE.test(json.identity)) throw new Error("identity must be veriq:v1:ml-dsa-44: followed by 64 lowercase hex digits.");
    if (typeof json.nonce !== "string" || !/^(0|[1-9]\d{0,76})$/.test(json.nonce)) throw new Error("nonce must be a decimal string.");
    if (!time(json.issuedAt) || !time(json.expiresAt) || json.expiresAt <= json.issuedAt) throw new Error("issuedAt and expiresAt must be Unix seconds, with expiresAt after issuedAt.");
    if (!hexOf(json.publicKey, 1312)) throw new Error("publicKey must be 1,312 bytes as 2,624 hex characters.");
    if (!hexOf(json.signature, 2420)) throw new Error("signature must be 2,420 bytes as 4,840 hex characters.");
    if (json.transaction !== undefined && !(typeof json.transaction === "string" && /^0x[0-9a-f]{64}$/i.test(json.transaction)))
      throw new Error("transaction, when present, must be a 32-byte 0x hash.");
    const out = {
      version: 1,
      type: "veriq.proof",
      chainId: json.chainId,
      registry,
      wallet,
      identity: json.identity,
      nonce: json.nonce,
      issuedAt: json.issuedAt,
      expiresAt: json.expiresAt,
      publicKey: json.publicKey.toLowerCase(),
      signature: json.signature.toLowerCase(),
    };
    if (json.transaction) out.transaction = json.transaction.toLowerCase();
    return out;
  }
  const proofFields = (V, p) => ({
    chainId: p.chainId,
    registry: p.registry,
    wallet: p.wallet,
    identity: V.identityId(p.identity),
    nonce: BigInt(p.nonce),
    issuedAt: p.issuedAt,
    expiresAt: p.expiresAt,
  });
  const proofDigest = (V, p) => "0x" + V.toHex(V.digests.proof(proofFields(V, p)));
  const registryAddress = (V) => V.deployments?.contracts?.registry?.address || null;

  /* ================================================================== */
  /* Shared rendering helpers                                            */
  /* ================================================================== */

  // Templates put <!-- --> between adjacent text runs so they become separate text nodes, as React renders them.


  // JSONTree: nested <details> with the root open.
  function jsonTree(value, name = "Response", depth = 0) {
    if (value && typeof value === "object") {
      const entries = Object.entries(value);
      return (
        `<details class="docs-json-node"${flag("open", depth === 0)}><summary><span>${esc(name)}</span> <small>${Array.isArray(value) ? "Array" : "Object"}<!-- --> · <!-- -->${entries.length}</small></summary>` +
        `<div>${entries.map(([k, v]) => jsonTree(v, k, depth + 1)).join("")}</div></details>`
      );
    }
    const json = JSON.stringify(value);
    const text = json === undefined ? "" : json;
    // Keys and signatures run to thousands of characters: show both ends, full value on demand.
    if (text.length > 80) {
      const length = typeof value === "string" ? value.length : text.length;
      return (
        `<div class="docs-json-value"><span>${esc(name)}</span><details class="docs-json-long"><summary><code>${esc(text.slice(0, 30) + "…" + text.slice(-9))}</code>` +
        ` <small>${length.toLocaleString("en-US")} characters</small></summary><code>${esc(text)}</code></details></div>`
      );
    }
    return `<div class="docs-json-value"><span>${esc(name)}</span><code>${esc(text)}</code></div>`;
  }

  // Patch an existing JSON tree in place (like React reconciling by key), keeping nested open/closed state.
  function patchJsonTree(details, value, name) {
    const open = new Set();
    const walk = (el, path) => {
      for (const child of el.children) {
        if (child.tagName !== "DETAILS") continue;
        const key = path + "/" + (child.querySelector(":scope > summary > span")?.textContent ?? "");
        if (child.open) open.add(key);
        const body = child.querySelector(":scope > div");
        if (body) walk(body, key);
      }
    };
    const rootBody = details.querySelector(":scope > div");
    if (rootBody) walk(rootBody, "");
    morph(details, jsonTree(value, name).replace(/^<details[^>]*>|<\/details>$/g, ""));
    details.open = true;
    const restore = (el, path) => {
      for (const child of el.children) {
        if (child.tagName !== "DETAILS") continue;
        const key = path + "/" + (child.querySelector(":scope > summary > span")?.textContent ?? "");
        if (open.has(key)) child.open = true;
        const body = child.querySelector(":scope > div");
        if (body) restore(body, key);
      }
    };
    const body = details.querySelector(":scope > div");
    if (body) restore(body, "");
  }

  // CopyButton: shows "Copied" / "Copy unavailable" until it loses focus.
  async function copyInto(value, setText) {
    try {
      await navigator.clipboard.writeText(typeof value === "string" ? value : value());
      setText("Copied");
    } catch {
      setText("Copy unavailable");
    }
  }
  function copyButton(btn, value, label = "Copy") {
    btn.addEventListener("click", () => copyInto(value, (t) => (btn.textContent = t)));
    btn.addEventListener("blur", () => (btn.textContent = label));
  }



  /* ================================================================== */
  /* Navigation: groups, drawer, search dialog                          */
  /* ================================================================== */

  function initNavigation() {
    // A sidebar taller than the screen scrolls on its own: start it at the current page's link.
    const sidebar = $(".docs-sidebar");
    const current = sidebar?.querySelector('a[aria-current="page"]');
    if (sidebar && current && sidebar.scrollHeight > sidebar.clientHeight + 4) {
      const offset = current.getBoundingClientRect().top - sidebar.getBoundingClientRect().top + sidebar.scrollTop;
      sidebar.scrollTop = Math.max(0, offset - sidebar.clientHeight / 3);
    }
    const drawer = $(".docs-drawer");
    const search = $(".docs-search");
    const input = $("#docs-query");
    const status = $(".docs-search-status");
    const list = $("#docs-search-results");

    // Sidebar and drawer render the same groups from one shared state.
    const groupButtons = $$(".docs-nav-group > button");
    const groupOf = (btn) => (btn.getAttribute("aria-controls") || "").replace(/^(sidebar|drawer)-/, "");
    function setGroup(name, open) {
      for (const btn of groupButtons) {
        if (groupOf(btn) !== name) continue;
        btn.setAttribute("aria-expanded", String(open));
        const sign = btn.querySelector("span");
        if (sign) sign.textContent = open ? "−" : "+";
        const ul = document.getElementById(btn.getAttribute("aria-controls"));
        if (ul) ul.hidden = !open;
      }
    }
    for (const btn of groupButtons) btn.addEventListener("click", () => setGroup(groupOf(btn), btn.getAttribute("aria-expanded") !== "true"));
    for (const a of $$(".docs-menu a")) a.addEventListener("click", () => drawer?.close());

    const closeOf = (dialog) => dialog && $(".docs-dialog-head button", dialog);
    closeOf(drawer)?.addEventListener("click", () => drawer.close());
    closeOf(search)?.addEventListener("click", () => search.close());

    function openSearch() {
      if (search && !search.open) search.showModal();
      input?.focus();
      loadIndex();
    }
    $(".docs-search-trigger")?.addEventListener("click", openSearch);
    const [menuButton, searchButton] = $$(".docs-mobile-bar button");
    menuButton?.addEventListener("click", () => drawer && !drawer.open && drawer.showModal());
    searchButton?.addEventListener("click", openSearch);
    window.addEventListener("keydown", (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key && e.key.toLowerCase() === "k") {
        e.preventDefault();
        openSearch();
      }
    });
    if (!search || !input || !status || !list) return;

    // Search index is fetched once, on first use.
    let index = null;
    let loading = null;
    function loadIndex() {
      if (!loading)
        loading = (window.DOCS_INDEX
          ? Promise.resolve(window.DOCS_INDEX)
          : window.Site.route && typeof (window.SITE || {}).root === "string"
          ? new Promise((resolve) => {
              // Offline export: file:// pages cannot fetch JSON, so the index ships as a script.
              const s = document.createElement("script");
              s.src = (window.SITE.root || "") + "docs-index.js";
              s.onload = () => resolve(window.DOCS_INDEX || []);
              s.onerror = () => resolve([]);
              document.head.append(s);
            })
          : fetch("/docs-index.json").then((res) => (res.ok ? res.json() : []))
        )
          .catch(() => [])
          .then((data) => {
            index = Array.isArray(data) ? data : [];
            update();
          });
      return loading;
    }

    let query = input.value;
    let selected = 0;
    let terms = [];
    let results = [];
    function compute() {
      terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
      results = terms.length
        ? (index || [])
            .map((entry) => {
              const title = String(entry.title).toLowerCase();
              const page = String(entry.page).toLowerCase();
              const text = String(entry.text).toLowerCase();
              const scores = terms.map((t) => (title.includes(t) ? 8 : page.includes(t) ? 4 : 2 * !!text.includes(t)));
              return { entry, score: scores.every(Boolean) ? scores.reduce((a, b) => a + b, 0) : 0 };
            })
            .filter(({ score }) => score)
            .sort((a, b) => b.score - a.score)
            .slice(0, 10)
            .map(({ entry }) => entry)
        : [];
    }
    function mark(text) {
      text = String(text);
      if (!terms.length) return esc(text);
      const re = RegExp("(" + terms.map((t) => t.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&")).join("|") + ")", "gi");
      return text
        .split(re)
        .map((part, i) => (i % 2 ? `<mark>${esc(part)}</mark>` : esc(part)))
        .join("");
    }
    function excerpt(text) {
      text = String(text);
      const hits = terms.map((t) => text.toLowerCase().indexOf(t)).filter((i) => i >= 0);
      const start = hits.length ? Math.max(0, Math.min(...hits) - 30) : 0;
      return (start ? "…" : "") + text.slice(start, start + 150) + (text.length > start + 150 ? "…" : "");
    }
    function renderStatus() {
      status.textContent = terms.length
        ? results.length
          ? results.length + " matching results · " + results[selected].title
          : "No matching documentation"
        : "Search headings, article text and contract functions.";
    }
    function update() {
      if (!index && query.trim()) {
        loadIndex();
        return;
      }
      compute();
      morph(
        list,
        results
          .map(
            (r, i) =>
              `<li><a data-selected="${i === selected}" href="${esc(r.href)}"><strong>${mark(r.title)}</strong><span>${mark(r.page)}<!-- --> · <!-- -->${mark(excerpt(r.text))}</span></a></li>`,
          )
          .join(""),
      );
      renderStatus();
    }
    const links = () => $$("a", list);
    function select(i) {
      if (i < 0 || i >= results.length) return;
      selected = i;
      links().forEach((a, j) => a.setAttribute("data-selected", String(j === i)));
      renderStatus();
    }

    input.addEventListener("input", () => {
      query = input.value;
      selected = 0;
      update();
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && results.length) {
        e.preventDefault();
        links()[selected]?.click();
      } else if (results.length && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
        e.preventDefault();
        const next = (selected + (e.key === "ArrowDown" ? 1 : -1) + results.length) % results.length;
        select(next);
        links()[next]?.scrollIntoView({ block: "nearest" });
      }
    });
    list.addEventListener("focusin", (e) => {
      const a = e.target.closest("a");
      if (a) select(links().indexOf(a));
    });
    list.addEventListener(
      "mouseenter",
      (e) => {
        if (e.target instanceof Element && e.target.matches("a")) select(links().indexOf(e.target));
      },
      true,
    );
    list.addEventListener("click", (e) => {
      if (!e.target.closest("a")) return;
      search.close();
      drawer?.close();
    });
  }

  /* ================================================================== */
  /* "On this page" scrollspy                                           */
  /* ================================================================== */

  function initContents() {
    const links = $$('.docs-toc a[href^="#"]');
    const ids = [...new Set(links.map((a) => a.getAttribute("href").slice(1)))];
    if (!ids.length) return;
    let current;
    function update() {
      let id = ids[0];
      for (const section of ids) {
        const el = document.getElementById(section);
        if (el && el.getBoundingClientRect().top <= 150) id = section;
      }
      if (Math.ceil(window.scrollY + window.innerHeight) >= document.documentElement.scrollHeight) {
        const hashed = ids.find((section) => window.Site.fragment() === "#" + section);
        if (hashed) id = hashed;
        else if (window.scrollY > 0) id = ids.at(-1) ?? id;
      }
      if (id === current) return;
      current = id;
      for (const a of links) {
        if (a.getAttribute("href") === "#" + id) a.setAttribute("aria-current", "location");
        else a.removeAttribute("aria-current");
      }
    }
    update();
    window.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    window.addEventListener("hashchange", update);
  }


  /* ================================================================== */
  /* Protocol map / trust-boundary explorer                             */
  /* ================================================================== */

  // Nodes come from the buttons' data attributes; "data-next" lists the arrows, in path order.
  function initArchitecture(panel) {
    const buttons = $$(".docs-boundary button", panel);
    const columns = $$(".docs-boundary", panel).map((b) => $("h3", b)?.textContent.trim() ?? "");
    const nodes = buttons.map((btn) => ({
      name: btn.textContent.trim(),
      boundary: columns[$$(".docs-boundary", panel).indexOf(btn.closest(".docs-boundary"))] || "",
      detail: btn.dataset.detail || "",
      input: btn.dataset.input || "",
      output: btn.dataset.output || "",
      link: btn.dataset.link || "/docs",
      next: (btn.dataset.next || "").split(",").filter(Boolean).map(Number),
    }));
    const edges = nodes.flatMap(({ next }, from) => next.map((to) => [from, to]));
    const paths = $$(".docs-map-lines > path", panel);
    const detail = $(".docs-node", panel);
    const pressed = buttons.findIndex((b) => b.getAttribute("aria-pressed") === "true");
    let selected = pressed >= 0 ? pressed : 0;

    function render() {
      const node = nodes[selected];
      buttons.forEach((btn, i) => {
        btn.setAttribute("aria-pressed", String(i === selected));
        btn.setAttribute("data-related", String(node.next.includes(i) || nodes[i].next.includes(selected)));
      });
      paths.forEach((path, k) => {
        if (!edges[k]) return;
        const [from, to] = edges[k];
        const cls = from === selected || to === selected ? "docs-active-path" : "";
        if (path.getAttribute("class") !== cls) path.setAttribute("class", cls);
      });
      if (detail)
        morph(
          detail,
          `<div><h3>${esc(node.name)}</h3><p>${esc(node.detail)}</p><a href="${esc(node.link)}">Related documentation →</a></div>` +
            `<dl><dt>Boundary</dt><dd>${esc(node.boundary)}</dd><dt>Inputs</dt><dd>${esc(node.input)}</dd><dt>Outputs</dt><dd>${esc(node.output)}</dd>` +
            `<dt>Direct connections</dt><dd>${esc(node.next.length ? node.next.map((i) => nodes[i].name).join(", ") : "End of this flow")}</dd></dl>`,
        );
    }
    buttons.forEach((btn, i) =>
      btn.addEventListener("click", () => {
        selected = i;
        render();
      }),
    );
  }

  /* ================================================================== */
  /* Sequence player                                                    */
  /* ================================================================== */

  function initSequence(panel) {
    const stepButtons = $$(".docs-sequence-grid ol button", panel);
    const steps = stepButtons.map((b) => [b.lastChild?.textContent.trim() ?? "", b.dataset.text || "", b.dataset.href || "", b.dataset.action || "", b.dataset.note || ""]);
    if (!steps.length) return;
    const count = $(".docs-panel-head .docs-muted", panel);
    const [prev, next, replay] = $$(".docs-controls button", panel);
    let stage = $(".docs-stage", panel);
    let step = 0;
    let replays = 0;
    let playing = false;
    let timer = 0;
    let stageKey = "0:0";

    function stageHTML() {
      const [title, text, href, action, note] = steps[step];
      let html = action
        ? `<div class="docs-preview" aria-label="Interface preview"><span>${esc(title)}</span><span aria-hidden="true">${esc(action)}</span></div>`
        : `<div class="docs-progress" aria-hidden="true">${steps.map((_, i) => `<i data-current="${i <= step}"></i>`).join("")}</div>`;
      html += `<h3>${esc(title)}</h3><p>${esc(text)}</p>`;
      if (note) html += `<p class="docs-muted">${esc(note)}</p>`;
      if (href) html += `<a href="${esc(href)}">Open <!-- -->${esc(href.slice(1))}<!-- --> →</a>`;
      return `<div class="docs-stage" aria-live="polite">${html}</div>`;
    }
    function render() {
      if (count) count.innerHTML = `${step + 1}<!-- --> / <!-- -->${steps.length}`;
      stepButtons.forEach((b, i) => (i === step ? b.setAttribute("aria-current", "step") : b.removeAttribute("aria-current")));
      const key = step + ":" + replays;
      if (key !== stageKey && stage) {
        // A new key re-mounts the stage so its entry animation runs again.
        const fresh = fragment(stageHTML());
        stage.replaceWith(fresh);
        stage = fresh;
        stageKey = key;
      }
      if (prev) prev.disabled = step === 0;
      if (next) next.disabled = step + 1 === steps.length;
      if (replay) replay.textContent = playing ? "Pause replay" : "Replay";
      schedule();
    }
    function schedule() {
      clearTimeout(timer);
      if (!playing) return;
      timer = setTimeout(() => {
        if (step + 1 === steps.length) playing = false;
        else step += 1;
        render();
      }, 2800);
    }
    function go(i) {
      playing = false;
      step = i;
      render();
    }
    stepButtons.forEach((b, i) => b.addEventListener("click", () => go(i)));
    prev?.addEventListener("click", () => go(step - 1));
    next?.addEventListener("click", () => go(step + 1));
    replay?.addEventListener("click", () => {
      if (playing) playing = false;
      else {
        step = 0;
        replays += 1;
        playing = true;
      }
      render();
    });
  }

  /* ================================================================== */
  /* Field anatomy tabs                                                 */
  /* ================================================================== */

  function initAnatomy(group) {
    const buttons = $$("button", group);
    const help = group.nextElementSibling;
    if (!help) return;
    buttons.forEach((btn, i) =>
      btn.addEventListener("click", () => {
        buttons.forEach((b, j) => b.setAttribute("aria-pressed", String(i === j)));
        help.textContent = btn.dataset.help || "";
      }),
    );
  }

  /* ================================================================== */
  /* Code examples (tabs + copy)                                        */
  /* ================================================================== */

  // The first tab is in the <pre>; the others are <template data-tab> elements in the same panel.
  function initCode(panel) {
    const buttons = $$('[aria-label="Example language"] button', panel);
    const copy = $(".docs-code-nav > button", panel);
    const code = $(".docs-pre code", panel);
    if (!buttons.length || !code) return;
    const labels = buttons.map((b) => b.textContent.trim());
    const texts = { [labels[0]]: code.textContent };
    for (const tpl of $$(":scope > template[data-tab]", panel)) texts[tpl.dataset.tab] = tpl.content.textContent;
    code.innerHTML = highlight(texts[labels[0]]);
    let current = labels[0];
    buttons.forEach((btn, i) =>
      btn.addEventListener("click", () => {
        if (!(labels[i] in texts)) return;
        current = labels[i];
        buttons.forEach((b, j) => b.setAttribute("aria-pressed", String(i === j)));
        code.innerHTML = highlight(texts[current]);
      }),
    );
    if (copy) copyButton(copy, () => texts[current], "Copy");
  }

  /* ================================================================== */
  /* Threat explorer                                                    */
  /* ================================================================== */

  function initThreats(select) {
    const out = select.nextElementSibling;
    if (!out) return;
    select.addEventListener("change", () => {
      const o = select.selectedOptions[0];
      if (!o) return;
      morph(out, `<h3>${esc(o.textContent.trim())}</h3><p>${esc(o.dataset.detail || "")}</p><p><strong>Precaution.</strong> <!-- -->${esc(o.dataset.precaution || "")}</p>`);
    });
  }

  /* ================================================================== */
  /* Scanner exposure classifier                                        */
  /* ================================================================== */

  const EXPOSURE = {
    exposed: "Public key exposed",
    hidden: "Public key not revealed",
    contract: "No key pair",
  };
  function initClassification(out) {
    const panel = out.closest(".docs-panel");
    const inputs = Object.fromEntries($$(".docs-check input[data-key]", panel).map((i) => [i.dataset.key, i]));
    const short = SITE.short || "";
    function render() {
      const s = Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.checked]));
      const state = s.code && !s.delegation ? "contract" : s.delegation || s.sent ? "exposed" : "hidden";
      const text =
        state === "contract"
          ? "The address holds contract code. No private key exists for it. Its safety depends on the code and on whoever can call or upgrade it."
          : state === "hidden"
            ? "The account has never sent a transaction on this chain, so only a keccak256 hash of its public key is public. Its first transaction reveals the key."
            : s.delegation
              ? "The account delegates to contract code under EIP-7702. Setting the delegation needed a signature from its key, so the secp256k1 public key can be recovered."
              : "The account has signed at least one transaction on this chain. Its secp256k1 public key can be recovered from that signature.";
      // Same order as Scanner: contract code, then attested transfers, then a registered identity.
      const level = state === "contract" ? "Undetermined" : s.attested ? "PQ Attested" : s.identity ? "Identity Linked" : "Classical";
      const summary = {
        Undetermined: "The protection depends on the contract's rules and on the keys of whoever can call or upgrade it.",
        "PQ Attested": "At least one transfer only executed because the registered ML-DSA-44 key signed it. The ETH at this address is still held by an ECDSA key.",
        "Identity Linked": `A ${short} identity is registered. It adds a post-quantum key next to the wallet, and ECDSA still authorizes every transfer.`,
        Classical: "A secp256k1 key controls this account. An ECDSA signature authorizes every transfer, and no post-quantum control was observed.",
      }[level];
      morph(
        out,
        `<p class="docs-muted">Protection level: <strong>${esc(level)}</strong></p><h3>${esc(EXPOSURE[state])}</h3><p>${esc(text)}</p><p class="docs-muted">${esc(summary)}</p>`,
      );
    }
    for (const [key, input] of Object.entries(inputs))
      input.addEventListener("change", () => {
        // A delegation is a kind of code: keep the two boxes consistent.
        if (key === "delegation" && input.checked && inputs.code) inputs.code.checked = true;
        if (key === "code" && !input.checked && inputs.delegation) inputs.delegation.checked = false;
        render();
      });
    render();
  }

  /* ================================================================== */
  /* Contract addresses of this build                                   */
  /* ================================================================== */

  function initDeployments(panel) {
    const rows = $$("tr[data-key]", panel);
    const V = core();
    if (!V) {
      rows.forEach((r) => ($("[data-state]", r).textContent = NO_CORE));
      return;
    }
    rows.forEach(async (row) => {
      const c = V.deployments?.contracts?.[row.dataset.key];
      const cell = $("[data-address]", row);
      const state = $("[data-state]", row);
      if (!c?.address) {
        cell.textContent = "Not listed in this build";
        state.textContent = "Unknown until the contracts are compiled into the build";
        return;
      }
      cell.parentElement.innerHTML = `<a href="${esc(window.Site.explorerUrl("address", c.address))}" target="_blank" rel="noopener noreferrer"><code>${esc(c.address)}</code></a>`;
      state.textContent = "Checking…";
      try {
        state.textContent = (await V.isDeployed(c.address)) ? "Deployed" : "No code yet. Deploy it from the deploy page.";
      } catch {
        state.textContent = "The RPC did not answer. Try again later.";
      }
    });
  }

  /* ================================================================== */
  /* Read playground (eth_call through the public RPC)                  */
  /* ================================================================== */

  // VeriqRegistry.Proof: { uint256 nonce; bytes32 identity; bytes32 digest; uint64 issuedAt; uint64 expiresAt; uint64 publishedAt; }
  const PROOF_FIELDS = ["uint256", "bytes32", "bytes32", "uint64", "uint64", "uint64"];
  const PROOF_NAMES = ["nonce", "identity", "digest", "issuedAt", "expiresAt", "publishedAt"];
  const OPS = {
    identityOf: { c: "registry", sig: "identityOf(address)", arg: "address", label: "Wallet address", returns: ["bytes32", "uint64", "uint256", "uint256"], names: ["identity", "registeredAt", "nonce", "proofCount"] },
    publicKeyOf: { c: "registry", sig: "publicKeyOf(address)", arg: "address", label: "Wallet address", returns: ["bytes"], names: ["publicKey"] },
    walletOf: { c: "registry", sig: "walletOf(bytes32)", arg: "bytes32", label: "Identity (address or bytes32)", returns: ["address"], names: ["wallet"] },
    nonces: { c: "registry", sig: "nonces(address)", arg: "address", label: "Wallet address", returns: ["uint256"], names: ["nonce"] },
    proofOf: { c: "registry", sig: "proofOf(address,uint256)", arg: "address", label: "Wallet address", nonce: true, returns: PROOF_FIELDS, names: PROOF_NAMES },
    proofsOf: { c: "registry", sig: "proofsOf(address,uint256,uint256)", arg: "address", label: "Wallet address", tail: [0, 10], returns: [`tuple(${PROOF_FIELDS})[]`], names: ["proofs"], fields: PROOF_NAMES },
    directorySize: { c: "registry", sig: "directorySize()", returns: ["uint256"], names: ["size"] },
    directory: { c: "registry", sig: "directory(uint256,uint256)", head: [0, 10], returns: ["address[]", "bytes32[]"], names: ["wallets", "identities"] },
    balanceOf: { c: "vault", sig: "balanceOf(bytes32,address)", arg: "bytes32", label: "Identity (address or bytes32)", tail: [ETH], returns: ["uint256"], names: ["balance"] },
    nonceOf: { c: "vault", sig: "nonceOf(bytes32)", arg: "bytes32", label: "Identity (address or bytes32)", returns: ["uint256"], names: ["nonce"] },
    totalHeld: { c: "vault", sig: "totalHeld(address)", arg: "address", label: "Asset (the zero address for ETH)", returns: ["uint256"], names: ["total"] },
  };
  const NAMES = { registry: "VeriqRegistry", vault: "VeriqVault" };
  function parseNonce(raw) {
    const v = String(raw ?? "").trim();
    if (!/^\d{1,20}$/.test(v)) throw new Error("Enter the nonce as a whole number.");
    return BigInt(v);
  }
  function parseArg(type, raw) {
    const v = raw.trim();
    if (type === "address") {
      const a = validAddress(v);
      if (!a) throw new Error("Enter a 0x address with 40 hex digits.");
      return a;
    }
    if (type === "bytes32") {
      if (IDENTITY_RE.test(v)) return "0x" + v.slice(PREFIX.length);
      if (/^0x[0-9a-fA-F]{64}$/.test(v)) return v.toLowerCase();
      throw new Error("Enter an identity address (veriq:v1:ml-dsa-44:…) or a 0x bytes32 value.");
    }
    return v;
  }

  function initPlayground(panel) {
    const form = $("form", panel);
    const select = $('select[name="op"]', form);
    const label = $("label[data-arg]", form);
    const input = $('input[name="arg"]', form);
    const nonceLabel = $("label[data-nonce]", form);
    const nonceInput = $('input[name="nonce"]', form);
    const path = $(".docs-api-path code", form);
    const submit = $('button[type="submit"]', form);
    const reset = $('[data-act="reset"]', form);
    const copy = $('[data-act="copy"]', form);
    if (!form || !select || !input || !path) return;
    const defaults = { address: FIXTURE.wallet, bytes32: FIXTURE.identity };
    const initial = (op) => (op === "totalHeld" ? ETH : OPS[op].arg ? defaults[OPS[op].arg] : "");
    let op = select.value in OPS ? select.value : "identityOf";
    let busy = false;
    let errorEl = null;
    let responseEl = null;

    function request() {
      const V = core();
      const t = OPS[op];
      const to = V?.deployments?.contracts?.[t.c]?.address || null;
      const args = [...(t.head || []), ...(t.arg ? [parseArg(t.arg, input.value)] : []), ...(t.nonce ? [parseNonce(nonceInput?.value)] : []), ...(t.tail || [])];
      const types = t.sig.slice(t.sig.indexOf("(") + 1, -1).split(",").filter(Boolean);
      const data = V ? V.calldata(t.sig, types, args) : "";
      const body = { jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to: to || `<${NAMES[t.c]} address>`, data }, "latest"] };
      return { t, to, args, data, body };
    }
    function show(err, result) {
      errorEl?.remove();
      errorEl = null;
      responseEl?.remove();
      responseEl = null;
      if (err) {
        errorEl = fragment('<p role="alert" class="docs-error"></p>');
        errorEl.textContent = err;
        form.appendChild(errorEl);
      }
      if (result) {
        responseEl = fragment(
          `<div class="docs-response"><div class="docs-panel-head"><span role="status">${esc(result.status)}</span><button type="button" aria-live="polite">Copy response</button></div>${codeBlock(result.text)}</div>`,
        );
        copyButton($("button", responseEl), result.text, "Copy response");
        panel.appendChild(responseEl);
      }
    }
    function preview() {
      const t = OPS[op];
      label.hidden = !t.arg;
      if (label.firstChild?.nodeType === 3) label.firstChild.textContent = t.label || "";
      input.required = !!t.arg;
      if (nonceLabel) nonceLabel.hidden = !t.nonce;
      let shown = t.sig;
      try {
        const { args } = request();
        shown = `${t.sig.slice(0, t.sig.indexOf("("))}(${args.join(", ")})`;
      } catch {}
      path.textContent = `${NAMES[t.c]}.${shown}`;
      submit.disabled = busy;
      submit.textContent = busy ? "Sending…" : "Send request";
    }
    function choose(next) {
      op = next;
      input.value = initial(op);
      if (nonceInput) nonceInput.value = "0";
      show();
      preview();
    }
    select.addEventListener("change", () => choose(select.value));
    input.addEventListener("input", preview);
    nonceInput?.addEventListener("input", preview);
    reset?.addEventListener("click", () => choose(op));
    if (copy)
      copyButton(
        copy,
        () => {
          try {
            return `curl -s ${EVM.rpc} -H 'Content-Type: application/json' --data '${JSON.stringify(request().body)}'`;
          } catch (err) {
            return err.message;
          }
        },
        "Copy request",
      );
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (busy) return;
      const V = core();
      if (!V) return show(NO_CORE);
      let req;
      try {
        req = request();
      } catch (err) {
        return show(err.message);
      }
      const request_ = toJson(req.body);
      if (!req.to) return show(`This build lists no ${NAMES[req.t.c]} address yet, so there is nothing to call. The request would be:`, { status: "Not sent", text: request_ });
      busy = true;
      form.setAttribute("aria-busy", "true");
      preview();
      show();
      const started = performance.now();
      try {
        const raw = await window.Site.rpc("eth_call", req.body.params);
        const ms = Math.round(performance.now() - started);
        if (!raw || raw === "0x") {
          show(`No contract code answered at ${req.to}. It may not be deployed yet: see the deploy page.`, { status: `Empty result · ${ms} ms`, text: `// Request\n${request_}\n\n// Result\n"${raw}"` });
        } else {
          const values = V.decode(req.t.returns, raw);
          const decoded = Object.fromEntries(
            req.t.names.map((n, i) => {
              let v = values[i];
              if (v instanceof Uint8Array) v = v.length ? "0x" + V.toHex(v) : "0x";
              if (req.t.fields) v = v.map((row) => Object.fromEntries(req.t.fields.map((f, j) => [f, row[j]])));
              return [n, v];
            }),
          );
          if (op === "identityOf") decoded.registered = !/^0x0{64}$/.test(decoded.identity);
          if (op === "proofOf") decoded.found = BigInt(decoded.publishedAt) !== 0n;
          show("", { status: `eth_call · ${ms} ms`, text: `// Request\n${request_}\n\n// Decoded result\n${toJson(decoded)}` });
        }
      } catch (err) {
        show(err instanceof Error ? err.message : "The request failed.");
      } finally {
        busy = false;
        form.setAttribute("aria-busy", "false");
        preview();
      }
    });
    choose(op);
  }

  /* ================================================================== */
  /* Digest calculator                                                  */
  /* ================================================================== */

  function initDigest(panel) {
    const form = $("form", panel);
    const select = $('select[name="kind"]', form);
    const grid = $("[data-fields]", form);
    const out = $("[data-output]", form);
    const V = core();
    if (!form || !select || !grid || !out) return;
    if (!V) {
      out.insertAdjacentHTML("beforeend", `<p class="docs-error">${esc(NO_CORE)}</p>`);
      return;
    }
    const fieldsOf = (kind) =>
      V.digests.types[kind]
        .slice(V.digests.types[kind].indexOf("(") + 1, -1)
        .split(",")
        .map((f) => f.split(" "));
    const values = {};
    function parse(type, name, raw) {
      const v = raw.trim();
      if (type === "address") {
        const a = validAddress(v);
        if (!a) throw new Error(`${name}: enter a 0x address.`);
        return a;
      }
      if (type === "bytes32") return parseArg("bytes32", v);
      if (!/^(\d+|0x[0-9a-fA-F]+)$/.test(v)) throw new Error(`${name}: enter a whole number.`);
      const n = BigInt(v);
      const bits = Number(type.slice(4) || 256);
      if (n >= 1n << BigInt(bits)) throw new Error(`${name}: too large for ${type}.`);
      return n;
    }
    function compute() {
      const kind = select.value;
      const fields = fieldsOf(kind);
      try {
        const parsed = Object.fromEntries(fields.map(([type, name]) => [name, parse(type, name, values[kind][name])]));
        const types = ["bytes32", ...fields.map(([t]) => t)];
        const typehash = "0x" + V.toHex(V.keccak(V.digests.types[kind]));
        const words = V.encode(types, [typehash, ...fields.map(([, n]) => parsed[n])]);
        const digest = "0x" + V.toHex(V.digests[kind](parsed));
        const rows = [["type hash", typehash], ...fields.map(([, n], i) => [n, "0x" + V.toHex(words.subarray(32 * (i + 1), 32 * (i + 2)))])];
        morph(
          out,
          `<p class="docs-muted">${esc(V.digests.types[kind])}</p>` +
            `<div class="docs-table-wrap" tabindex="0"><table><thead><tr><th scope="col">Word</th><th scope="col">32 bytes</th></tr></thead><tbody>${rows
              .map(([n, w]) => `<tr><th scope="row">${esc(n)}</th><td><code>${esc(w)}</code></td></tr>`)
              .join("")}</tbody></table></div>` +
            `<p><strong>Digest</strong> <!-- -->keccak256 of the ${rows.length} words</p>${codeBlock(digest)}`,
        );
      } catch (err) {
        morph(out, `<p role="alert" class="docs-error">${esc(err.message)}</p>`);
      }
    }
    function renderFields() {
      const kind = select.value;
      values[kind] ??= { ...VECTORS[kind], identity: FIXTURE.identity, chainId: String(VECTORS[kind].chainId) };
      grid.innerHTML = fieldsOf(kind)
        .map(
          ([type, name]) =>
            `<label>${esc(name)} <small>${esc(type)}</small><input data-name="${esc(name)}" spellcheck="false" autocomplete="off" value="${esc(values[kind][name])}" /></label>`,
        )
        .join("");
      compute();
    }
    grid.addEventListener("input", (e) => {
      const name = e.target.dataset?.name;
      if (!name) return;
      values[select.value][name] = e.target.value;
      compute();
    });
    select.addEventListener("change", renderFields);
    form.addEventListener("submit", (e) => e.preventDefault());
    renderFields();
  }

  /* ================================================================== */
  /* Public proof inspector                                             */
  /* ================================================================== */

  function initProofInspector(panel) {
    const body = $(".docs-widget-body", panel);
    const muted = $(".docs-panel-head .docs-muted", panel);
    const openButton = $('[data-act="open"]', body);
    const resetButton = $('[data-act="reset"]', body);
    const copy = $('[data-act="copy"]', body);
    const fileInput = $('input[type="file"]', body);
    const tabs = $$(".docs-field-tabs button", body);
    const help = $(".docs-field-tabs + p", body);
    const pre = $(".docs-field-tabs + p + pre code", body);
    const tree = $(":scope > details.docs-json-node", body);
    const verifyButton = $(":scope > button.docs-primary", body);
    if (!body || !tree || !verifyButton || !pre || !help || !FIXTURE) return;

    let proof = FIXTURE;
    let isFixture = true;
    let field = tabs.find((b) => b.getAttribute("aria-pressed") === "true")?.textContent.trim() || "Identity";
    let error = "";
    let rows = null;
    let verifying = false;
    let errorEl = null;
    let resultEl = null;

    function fieldValue(name) {
      const V = core();
      switch (name) {
        case "Identity":
          return proof.identity;
        case "Public key":
          return proof.publicKey;
        case "Challenge":
          return [
            `chainId    ${proof.chainId}`,
            `registry   ${proof.registry}`,
            `wallet     ${proof.wallet}`,
            `identity   0x${proof.identity.slice(PREFIX.length)}`,
            `nonce      ${proof.nonce}`,
            `issuedAt   ${proof.issuedAt}  (${new Date(proof.issuedAt * 1000).toISOString()})`,
            `expiresAt  ${proof.expiresAt}  (${new Date(proof.expiresAt * 1000).toISOString()})`,
          ].join("\n");
        case "Digest":
          return V ? proofDigest(V, proof) : NO_CORE;
        case "Signature":
          return proof.signature;
        default:
          return proof.transaction || "Not included in this file.";
      }
    }
    function render() {
      if (muted) muted.textContent = isFixture ? "Unpublished test fixture" : "Opened proof file";
      for (const b of [openButton, resetButton]) if (b) b.disabled = verifying;
      tabs.forEach((b) => b.setAttribute("aria-pressed", String(b.textContent.trim() === field)));
      help.textContent = tabs.find((b) => b.textContent.trim() === field)?.dataset.help || "";
      const html = highlight(fieldValue(field));
      if (pre.innerHTML !== html) pre.innerHTML = html;
      patchJsonTree(tree, proof, "Proof file");
      if (error) {
        if (!errorEl) {
          errorEl = fragment('<p role="alert" class="docs-error"></p>');
          body.insertBefore(errorEl, verifyButton);
        }
        errorEl.textContent = error;
      } else if (errorEl) {
        errorEl.remove();
        errorEl = null;
      }
      verifyButton.disabled = verifying;
      verifyButton.textContent = verifying ? "Verifying…" : "Verify proof";
      resultEl?.remove();
      resultEl = null;
      if (rows) {
        const failed = rows.some((r) => r[1] === "fail");
        resultEl = fragment(
          `<div role="status" class="docs-checks"><p><strong>${failed ? "Invalid" : rows.slice(0, 2).every((r) => r[1] === "pass") ? "Signature valid" : "Not checked"}</strong>${
            isFixture ? "<!-- --> · test fixture, not a real proof" : ""
          }</p><div class="docs-table-wrap" tabindex="0"><table><thead><tr><th scope="col">Check</th><th scope="col">Result</th></tr></thead><tbody>${rows
            .map(([name, state, text]) => `<tr><th scope="row">${esc(name)}</th><td><span class="docs-state docs-state-${state}">${state === "pass" ? "Pass" : state === "fail" ? "Fail" : "Not checked"}</span> <!-- -->${esc(text)}</td></tr>`)
            .join("")}</tbody></table></div></div>`,
        );
        verifyButton.after(resultEl);
      }
    }
    function load(text, fixture = false) {
      error = "";
      rows = null;
      proof = parseProof(text);
      isFixture = fixture;
      render();
    }

    // Checks 1 and 2 run locally; 3 and 4 read the registry when the file names this build's registry.
    async function verify() {
      const V = core();
      if (!V) throw new Error(NO_CORE);
      const out = [];
      const pk = V.fromHex(proof.publicKey);
      const keyOk = V.identityAddress(pk) === proof.identity;
      out.push(["1. Key matches identity", keyOk ? "pass" : "fail", keyOk ? "SHA-256 of the prefix and the public key equals the identity." : "The public key does not hash to the identity."]);
      const digest = proofDigest(V, proof);
      const sigOk = keyOk && V.pq.verify(V.fromHex(proof.signature), V.fromHex(digest), pk);
      out.push([
        "2. ML-DSA-44 signature",
        keyOk ? (sigOk ? "pass" : "fail") : "skip",
        keyOk ? (sigOk ? `Valid over the Proof digest ${digest.slice(0, 10)}…${digest.slice(-6)}.` : "The signature does not match the file's fields.") : "Skipped because check 1 failed.",
      ]);
      const reg = registryAddress(V);
      const skip = (why) => out.push(["3. On-chain record", "skip", why], ["4. Current identity", "skip", why]);
      if (!sigOk) skip("Skipped because the signature is not valid.");
      else if (proof.chainId !== Number(EVM.chainId)) skip(`The file is for chain ${proof.chainId}, not ${EVM.name} (${EVM.chainId}).`);
      else if (!reg) skip("This build lists no registry address, so there is nothing to compare with.");
      else if (proof.registry !== reg) skip(`The file names registry ${proof.registry}. This build uses ${reg}.`);
      else {
        try {
          if (!(await V.isDeployed(reg))) skip("The registry has no code on-chain yet.");
          else {
            const [id, record] = await Promise.all([V.registry.identityOf(proof.wallet), V.registry.proofOf(proof.wallet, BigInt(proof.nonce))]);
            const same = !!record && String(record.digest).toLowerCase() === digest;
            out.push([
              "3. On-chain record",
              same ? "pass" : "fail",
              same
                ? `proofOf(wallet, ${proof.nonce}) holds this digest, published ${new Date(record.publishedAt * 1000).toLocaleString("en-US")}.`
                : record
                  ? `The proof stored with nonce ${proof.nonce} has a different digest.`
                  : `No proof with nonce ${proof.nonce} is stored for the wallet.`,
            ]);
            out.push([
              "4. Current identity",
              id.address === proof.identity ? "pass" : "skip",
              id.address === proof.identity ? "The wallet still uses this identity." : id.registered ? "The wallet now uses another identity. The proof remains a historical record." : "The wallet has no identity now. The proof remains a historical record.",
            ]);
          }
        } catch (err) {
          skip(`The RPC did not answer: ${err instanceof Error ? err.message : "unknown error"}.`);
        }
      }
      return out;
    }

    tabs.forEach((b) =>
      b.addEventListener("click", () => {
        field = b.textContent.trim();
        render();
      }),
    );
    openButton?.addEventListener("click", () => fileInput?.click());
    fileInput?.addEventListener("change", async () => {
      const file = fileInput.files?.[0];
      fileInput.value = "";
      if (!file) return;
      try {
        if (file.size > MAX_PROOF) throw new Error("The file is larger than 16 KiB. A proof file is about 7.7 KB.");
        load(await file.text());
      } catch (err) {
        error = err instanceof Error ? err.message : "The file could not be read.";
        rows = null;
        render();
      }
    });
    resetButton?.addEventListener("click", () => load(JSON.stringify(FIXTURE), true));
    if (copy) copyButton(copy, () => JSON.stringify(proof, null, 2), "Copy JSON");
    verifyButton.addEventListener("click", async () => {
      verifying = true;
      error = "";
      rows = null;
      render();
      try {
        rows = await verify();
      } catch (err) {
        error = err instanceof Error ? err.message : "Verification failed.";
      } finally {
        verifying = false;
        render();
      }
    });
    render();
  }

  /* ================================================================== */
  /* Boot                                                               */
  /* ================================================================== */

  function boot() {
    const safely = (fn, ...args) => {
      try {
        fn(...args);
      } catch (err) {
        console.warn("Docs widget failed to start:", err);
      }
    };
    safely(initNavigation);
    safely(initContents);
    $$(".docs-architecture").forEach((p) => safely(initArchitecture, p));
    $$(".docs-sequence").forEach((p) => safely(initSequence, p));
    $$('.docs-field-tabs[aria-label="Select protocol field"]').forEach((g) => safely(initAnatomy, g));
    $$(".docs-code").forEach((p) => safely(initCode, p));
    const threat = $("#docs-threat");
    if (threat) safely(initThreats, threat);
    $$(".docs-classification").forEach((o) => safely(initClassification, o));
    $$(".docs-deployments").forEach((p) => safely(initDeployments, p));
    $$(".docs-playground").forEach((p) => safely(initPlayground, p));
    $$(".docs-digest").forEach((p) => safely(initDigest, p));
    $$(".docs-inspector").forEach((p) => safely(initProofInspector, p));
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
