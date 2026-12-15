// Compiles one contract with an exact solc version from npm, resolving imports from the given roots.
const fs = require("fs"), path = require("path");
const [,, solcDir, root, file, contract, settingsJson, outFile, ...remaps] = process.argv;
const solc = require(path.join(solcDir, "node_modules/solc"));
const remappings = remaps.map((r) => r.split("="));
function resolve(p) {
  for (const [from, to] of remappings) if (p.startsWith(from)) return path.join(to, p.slice(from.length));
  return path.join(root, p);
}
const input = { language: "Solidity", sources: { [file]: { content: fs.readFileSync(path.join(root, file), "utf8") } },
  settings: { ...JSON.parse(settingsJson), outputSelection: { "*": { "*": ["abi", "evm.bytecode.object", "evm.bytecode.linkReferences"] } } } };
const out = JSON.parse(solc.compile(JSON.stringify(input), { import: (p) => { try { return { contents: fs.readFileSync(resolve(p), "utf8") }; } catch (e) { return { error: "not found: " + p }; } } }));
const errs = (out.errors || []).filter((e) => e.severity === "error");
if (errs.length) { console.error(errs.map((e) => e.formattedMessage).join("\n")); process.exit(1); }
const c = out.contracts[file][contract];
fs.writeFileSync(outFile, JSON.stringify({ abi: c.abi, bytecode: { object: "0x" + c.evm.bytecode.object, linkReferences: c.evm.bytecode.linkReferences } }));
console.log(contract, (c.evm.bytecode.object.length / 2) + " bytes", Object.keys(c.evm.bytecode.linkReferences).length ? "needs linking" : "");
