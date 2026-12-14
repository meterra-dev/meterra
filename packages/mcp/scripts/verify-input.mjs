// Rebuilds verify/MeterraFactory.input.json: the exact compiler input for the factory, used to publish
// its source on the explorer. Needs Foundry. Run after changing anything in contracts/src.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const contracts = join(here, "../../../contracts");
const tmp = mkdtempSync(join(tmpdir(), "meterra-verify-"));
execFileSync("forge", ["build", "--build-info", "--skip", "test", "--skip", "script", "--out", join(tmp, "out"), "--cache-path", join(tmp, "cache")], { cwd: contracts, stdio: "inherit" });
const infoDir = join(tmp, "out", "build-info");
const info = JSON.parse(readFileSync(join(infoDir, readdirSync(infoDir)[0]), "utf8"));
const keep = ["remappings", "optimizer", "metadata", "evmVersion", "viaIR", "libraries"];
const input = {
  language: info.input.language,
  sources: Object.fromEntries(Object.entries(info.input.sources).filter(([path]) => !path.startsWith("test/"))),
  settings: {
    ...Object.fromEntries(keep.filter((k) => k in info.input.settings).map((k) => [k, info.input.settings[k]])),
    outputSelection: { "*": { "*": ["abi", "evm.bytecode.object", "evm.deployedBytecode.object", "metadata"] } },
  },
};
input.settings.remappings = input.settings.remappings.filter((r) => !r.startsWith("forge-std"));
writeFileSync(join(here, "../verify/MeterraFactory.input.json"), JSON.stringify(input));
console.log(`verify/MeterraFactory.input.json written with ${Object.keys(input.sources).length} sources`);
