// Compiles every contracts/src/*.sol file with the pinned solc (devDependency) and writes
// contracts/out/<Contract>.json with { abi, bytecode, deployedBytecode, methodIdentifiers }, and
// contracts/out/<Contract>.input.json, the exact solc standard JSON input that produced it, for source
// verification on a block explorer (Blockscout: "Solidity (Standard JSON input)") or Sourcify.
// Usage: node contracts/compile.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import solc from "solc";

const here = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.join(here, "src");
const outDir = path.join(here, "out");
export const SETTINGS = { evmVersion: "shanghai", optimizer: { enabled: true, runs: 200 }, viaIR: true };

// Per-file overrides; a file listed here is compiled on its own with these settings instead of SETTINGS.
// MLDSA44Verifier.sol is almost entirely hand-written inline assembly (4-way SIMD Keccak, NTT). Under
// viaIR the Yul optimizer hoists the repeated 256-bit lane masks of the unrolled Keccak rounds into
// stack slots and code generation fails with "stack too deep"; the legacy pipeline compiles the
// assembly as written. A high `runs` keeps the masks as PUSH32 literals (at 200 runs the constant
// optimizer turns one of them into a CODECOPY inside the hottest loop).
export const OVERRIDES = {
  "MLDSA44Verifier.sol": { evmVersion: "shanghai", optimizer: { enabled: true, runs: 1000000 }, viaIR: false },
};
// Contracts added after the first deployment are compiled in a group of their own, with the files they
// import, so the standard JSON input of the deployed contracts (and their source verification) stays as it was.
export const SEPARATE = {
  "VeriqBond.sol": ["IMLDSA44Verifier.sol"],
  "VeriqAgents.sol": ["IMLDSA44Verifier.sol"],
  // Version 2 of the launchpad reuses AgentToken from VeriqAgents.sol; only its own file is written out,
  // so the version 1 artifacts stay as deployed.
  "VeriqAgentsV2.sol": ["IMLDSA44Verifier.sol", "VeriqAgents.sol"],
  // Version 3 (a Uniswap v4 pool per agent) also reuses AgentToken; the same applies.
  "VeriqAgentsV3.sol": ["IMLDSA44Verifier.sol", "VeriqAgents.sol"],
  // The 2-of-3 recovery vault.
  "VeriqRecovery.sol": ["IMLDSA44Verifier.sol"],
  // The post-quantum inbox (ML-KEM-768 keys and encrypted messages).
  "VeriqInbox.sol": ["IMLDSA44Verifier.sol"],
};

function solcRun(files, settings) {
  const sources = {};
  for (const f of files) sources[f] = { content: fs.readFileSync(path.join(srcDir, f), "utf8") };
  const input = {
    language: "Solidity",
    sources,
    settings: {
      ...settings,
      metadata: { bytecodeHash: "none", appendCBOR: false },
      outputSelection: { "*": { "*": ["abi", "evm.bytecode.object", "evm.deployedBytecode.object", "evm.methodIdentifiers"] } },
    },
  };
  const out = JSON.parse(solc.compile(JSON.stringify(input), { import: (p) => ({ contents: fs.readFileSync(path.join(srcDir, p), "utf8") }) }));
  out.input = input;
  const errors = (out.errors || []).filter((e) => e.severity === "error");
  (out.errors || []).filter((e) => e.severity !== "error").forEach((e) => console.warn(e.formattedMessage));
  if (errors.length) throw new Error(errors.map((e) => e.formattedMessage).join("\n"));
  return out;
}

export function compile() {
  const files = fs.readdirSync(srcDir).filter((f) => f.endsWith(".sol"));
  const groups = [
    [files.filter((f) => !OVERRIDES[f] && !SEPARATE[f]), SETTINGS],
    ...files.filter((f) => OVERRIDES[f]).map((f) => [[f], OVERRIDES[f]]),
    ...files.filter((f) => SEPARATE[f]).map((f) => [[f, ...SEPARATE[f]], SETTINGS, [f]]),
  ];
  fs.mkdirSync(outDir, { recursive: true });
  const result = {};
  for (const [groupFiles, settings, emit = groupFiles] of groups) {
    if (!groupFiles.length) continue;
    const out = solcRun(groupFiles, settings);
    for (const [file, contracts] of Object.entries(out.contracts)) {
      if (!emit.includes(file)) continue; // imported from another group (e.g. interfaces)
      for (const [name, c] of Object.entries(contracts)) {
        if (!c.evm.bytecode.object) continue; // interfaces / abstract
        const art = {
          contract: name,
          source: file,
          compiler: solc.version(),
          settings,
          abi: c.abi,
          bytecode: "0x" + c.evm.bytecode.object,
          deployedBytecode: "0x" + c.evm.deployedBytecode.object,
          methodIdentifiers: c.evm.methodIdentifiers,
        };
        fs.writeFileSync(path.join(outDir, `${name}.json`), JSON.stringify(art, null, 2) + "\n");
        fs.writeFileSync(path.join(outDir, `${name}.input.json`), JSON.stringify(out.input) + "\n");
        result[name] = art;
        const size = (c.evm.deployedBytecode.object.length / 2) | 0;
        console.log(`${name.padEnd(24)} runtime ${size} bytes${size > 24576 ? "  ** over the 24,576-byte limit **" : ""}`);
      }
    }
  }
  return result;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) compile();
