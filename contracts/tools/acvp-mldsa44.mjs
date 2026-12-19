// Extracts the ML-DSA-44 cases of NIST's ACVP test vectors (FIPS 204, sigVer and sigGen) into
// contracts/test/vectors/acvp-ml-dsa-44.json, the file `npm run test:acvp` checks the verifier against.
//   node contracts/tools/acvp-mldsa44.mjs                 (downloads the two files at the pinned commit)
//   node contracts/tools/acvp-mldsa44.mjs --from <dir>    (reads them from a checkout of usnistgov/ACVP-Server)
// Either way the SHA-256 of each source file must match the pin below, so the output is the same on
// every machine. The output keeps every ML-DSA-44 test group and drops the other parameter sets, the
// secret keys (`sk`), the ACVP bookkeeping fields (`deferred`) and the hedged-signing randomness (`rnd`).
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(here, "..", "test", "vectors", "acvp-ml-dsa-44.json");

export const ACVP = {
  repository: "https://github.com/usnistgov/ACVP-Server",
  release: "v1.1.0.44",
  commit: "c719d09ba78c58c8a2083f0967c23fafb2e088bc",
  files: {
    sigVer: {
      path: "gen-val/json-files/ML-DSA-sigVer-FIPS204/internalProjection.json",
      sha256: "4854f7925098fab1a5d934ad9d18c7173588257fded326749977630d5fe9173a",
    },
    sigGen: {
      path: "gen-val/json-files/ML-DSA-sigGen-FIPS204/internalProjection.json",
      sha256: "ba88872cab864233a00a440bd8702fc6592ab28c46f556d608c82e36a6b0d3b6",
    },
  },
};

const NOTICE =
  "Test vectors from NIST's ACVP-Server (https://github.com/usnistgov/ACVP-Server). NIST-developed software is provided by NIST " +
  "as a public service. You may use, copy, and distribute copies of the software in any medium, provided that you keep intact " +
  "this entire notice. You may improve, modify, and create derivative works of the software or any portion of the software, and " +
  "you may copy and distribute such modifications or works. Modified works should carry a notice stating that you changed the " +
  "software and should note the date and nature of any such change. Please explicitly acknowledge the National Institute of " +
  "Standards and Technology as the source of the software. " +
  "Changes (Veriq Protocol, 2026-12-19): kept the ML-DSA-44 test groups of the two files above and removed the other parameter " +
  "sets and the fields sk, deferred and rnd; the remaining values are unchanged.";

async function load(name, from) {
  const { path: rel, sha256 } = ACVP.files[name];
  let buf;
  if (from) buf = fs.readFileSync(path.join(from, rel));
  else {
    const url = `https://raw.githubusercontent.com/usnistgov/ACVP-Server/${ACVP.commit}/${rel}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    buf = Buffer.from(await res.arrayBuffer());
  }
  const got = crypto.createHash("sha256").update(buf).digest("hex");
  if (got !== sha256) throw new Error(`${rel}: SHA-256 ${got}, expected ${sha256}`);
  return JSON.parse(buf.toString("utf8"));
}

function pick(file, doc) {
  if (doc.algorithm !== "ML-DSA" || doc.revision !== "FIPS204" || doc.mode !== file) throw new Error(`unexpected ${file} file header`);
  const cases = [];
  for (const g of doc.testGroups) {
    if (g.parameterSet !== "ML-DSA-44") continue;
    for (const t of g.tests) {
      const c = {
        id: `${file}/tg${g.tgId}/tc${t.tcId}`,
        file,
        tgId: g.tgId,
        tcId: t.tcId,
        signatureInterface: g.signatureInterface,
        preHash: g.preHash,
        externalMu: g.externalMu,
      };
      if (file === "sigGen") c.deterministic = g.deterministic;
      // sigGen cases are signatures NIST's reference produced: each one must verify.
      c.expected = file === "sigVer" ? t.testPassed : true;
      c.reason = file === "sigVer" ? t.reason : `${g.deterministic ? "deterministic" : "hedged"} signature from sigGen`;
      c.hashAlg = t.hashAlg;
      c.pk = t.pk;
      if (g.externalMu) c.mu = t.mu;
      else c.message = t.message;
      if (g.signatureInterface === "external") c.context = t.context ?? "";
      c.signature = t.signature;
      cases.push(c);
    }
  }
  return cases;
}

const fromIdx = process.argv.indexOf("--from");
const from = fromIdx > 0 ? process.argv[fromIdx + 1] : null;
const cases = [...pick("sigVer", await load("sigVer", from)), ...pick("sigGen", await load("sigGen", from))];
const header = { source: ACVP, notice: NOTICE, parameterSet: "ML-DSA-44", count: cases.length };
// one case per line, so a change shows up as a readable diff
const body = JSON.stringify(header, null, 2).replace(/\n}$/, ',\n  "cases": [\n') + cases.map((c) => "    " + JSON.stringify(c)).join(",\n") + "\n  ]\n}\n";
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, body);
console.log(`${path.relative(process.cwd(), OUT)}: ${cases.length} ML-DSA-44 cases (${ACVP.release}, ${ACVP.commit.slice(0, 10)})`);
