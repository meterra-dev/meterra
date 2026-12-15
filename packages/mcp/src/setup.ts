import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { Address, Hex } from "viem";
import { generatePrivateKey, privateKeyToAddress } from "viem/accounts";
import { SITE_URL } from "@meterra/core";
import { agentKeyFile, savedConfigFile, type SavedConfig } from "./config";

export const RELEASES = "https://github.com/meterra-dev/meterra/releases/latest/download";

/** The release file for this computer, or null where Meterra ships no program. */
export function assetName(platform: string = process.platform, arch: string = process.arch): string | null {
  const a = arch === "x64" ? "x64" : arch === "arm64" ? "arm64" : null;
  if (!a) return null;
  if (platform === "linux") return `meterra-linux-${a}`;
  if (platform === "darwin") return `meterra-darwin-${a}`;
  // Windows on Arm runs the x64 program through its built-in emulation.
  if (platform === "win32") return "meterra-windows-x64.exe";
  return null;
}

/** True when running as the standalone program rather than through Node.js and npx. */
export function isStandalone(): boolean {
  return typeof (globalThis as { Bun?: unknown }).Bun !== "undefined" && /^meterra(\.exe)?$/i.test(basename(process.execPath));
}

/** How an agent app should start this Meterra: the program's full path, or npx when run from npm. */
export function selfCommand(): { command: string; args: string[] } {
  return isStandalone() ? { command: process.execPath, args: [] } : { command: "npx", args: ["-y", "meterra"] };
}

function writePrivate(file: string, content: string): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, content, { mode: 0o600 });
  try {
    chmodSync(file, 0o600);
  } catch {
    // Windows ignores POSIX modes; the file sits in the user's own profile folder.
  }
}

// --------------------------------------------------------------------------------------------------
// Agent apps
// --------------------------------------------------------------------------------------------------

export interface AppResult {
  app: string;
  status: "connected" | "already" | "not_found" | "failed";
  detail?: string;
}

type Cmd = { command: string; args: string[] };

/** Adds `meterra` to a JSON config with an mcpServers map, keeping everything else in the file. */
function addToJson(file: string, cmd: Cmd): "connected" | "already" {
  let config: Record<string, unknown> = {};
  if (existsSync(file)) {
    const text = readFileSync(file, "utf8");
    config = text.trim() ? (JSON.parse(text) as Record<string, unknown>) : {};
    if (!existsSync(`${file}.before-meterra`)) copyFileSync(file, `${file}.before-meterra`);
  }
  const servers = (config.mcpServers ?? {}) as Record<string, unknown>;
  const entry = { command: cmd.command, args: cmd.args };
  if (JSON.stringify(servers.meterra) === JSON.stringify(entry)) return "already";
  config.mcpServers = { ...servers, meterra: entry };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
  return "connected";
}

function tomlString(s: string): string {
  return `"${s.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

function yamlString(s: string): string {
  return `'${s.replaceAll("'", "''")}'`;
}

function onPath(bin: string): boolean {
  const r = spawnSync(bin, ["--version"], { stdio: "ignore", shell: process.platform === "win32", timeout: 15_000 });
  return r.status === 0;
}

function quoteForShell(s: string): string {
  return /[\s"]/.test(s) ? `"${s.replaceAll('"', '\\"')}"` : s;
}

/** Connects Meterra to every agent app found on this computer. Apps that are not installed are skipped. */
export function registerApps(cmd: Cmd, home = homedir(), only?: string[]): AppResult[] {
  const results: AppResult[] = [];
  const attempt = (app: string, fn: () => AppResult["status"] | null) => {
    if (only && !only.includes(app)) return;
    try {
      const status = fn();
      results.push({ app, status: status ?? "not_found" });
    } catch (error) {
      results.push({ app, status: "failed", detail: (error as Error).message.split("\n")[0] });
    }
  };

  attempt("Claude Code", () => {
    if (!onPath("claude")) return null;
    const win = process.platform === "win32";
    const run = (args: string[]) =>
      spawnSync("claude", win ? args.map(quoteForShell) : args, { encoding: "utf8", shell: win, timeout: 30_000 });
    run(["mcp", "remove", "meterra", "--scope", "user"]);
    const r = run(["mcp", "add", "meterra", "--scope", "user", "--", cmd.command, ...cmd.args]);
    if (r.status !== 0) throw new Error((r.stderr || r.stdout || "claude mcp add failed").trim());
    return "connected";
  });

  attempt("Claude Desktop", () => {
    const dir =
      process.platform === "darwin"
        ? join(home, "Library", "Application Support", "Claude")
        : process.platform === "win32"
          ? join(process.env.APPDATA ?? join(home, "AppData", "Roaming"), "Claude")
          : join(home, ".config", "Claude");
    if (!existsSync(dir)) return null;
    return addToJson(join(dir, "claude_desktop_config.json"), cmd);
  });

  attempt("Cursor", () => (existsSync(join(home, ".cursor")) ? addToJson(join(home, ".cursor", "mcp.json"), cmd) : null));

  attempt("Windsurf", () => {
    const dir = join(home, ".codeium", "windsurf");
    return existsSync(dir) ? addToJson(join(dir, "mcp_config.json"), cmd) : null;
  });

  attempt("Codex", () => {
    const dir = join(home, ".codex");
    if (!existsSync(dir)) return null;
    const file = join(dir, "config.toml");
    const text = existsSync(file) ? readFileSync(file, "utf8") : "";
    if (/^\[mcp_servers\.meterra\]/m.test(text)) return "already";
    const block = `\n[mcp_servers.meterra]\ncommand = ${tomlString(cmd.command)}\nargs = [${cmd.args.map(tomlString).join(", ")}]\n`;
    writeFileSync(file, text.replace(/\s*$/, "\n") + block);
    return "connected";
  });

  attempt("Hermes", () => {
    const file = join(home, ".hermes", "config.yaml");
    if (!existsSync(file)) return null;
    const text = readFileSync(file, "utf8");
    if (/^\s{2}meterra:\s*$/m.test(text)) return "already";
    const entry = `  meterra:\n    command: ${yamlString(cmd.command)}\n    args: [${cmd.args.map(yamlString).join(", ")}]\n`;
    if (!existsSync(`${file}.before-meterra`)) copyFileSync(file, `${file}.before-meterra`);
    const next = /^mcp_servers:\s*$/m.test(text)
      ? text.replace(/^mcp_servers:\s*\n/m, (m) => `${m}${entry}`)
      : /^mcp_servers:/m.test(text)
        ? null
        : `${text.replace(/\s*$/, "\n")}\nmcp_servers:\n${entry}`;
    if (next === null) throw new Error("mcp_servers in config.yaml is written on one line; add meterra to it by hand.");
    writeFileSync(file, next);
    return "connected";
  });

  return results;
}

// --------------------------------------------------------------------------------------------------
// meterra setup
// --------------------------------------------------------------------------------------------------

export interface SetupResult {
  agent: Address;
  keyFile: string;
  created: boolean;
  approveUrl: string;
  apps: AppResult[];
}

/**
 * Prepares this computer to spend from `vault`: makes the agent's own key here (or keeps the one already
 * made), remembers the vault, and connects Meterra to the agent apps it finds. The owner then approves
 * the agent from the link it returns. The key never leaves this computer.
 */
export function setupAgent(options: {
  vault: Address;
  home: string;
  network?: "mainnet" | "testnet";
  rpcUrl?: string;
  apps?: boolean;
  siteUrl?: string;
  userHome?: string;
  onlyApps?: string[];
}): SetupResult {
  const keyFile = agentKeyFile(options.home, options.vault);
  let key: Hex;
  let created = false;
  if (existsSync(keyFile)) {
    key = readFileSync(keyFile, "utf8").trim() as Hex;
  } else {
    key = generatePrivateKey();
    writePrivate(keyFile, `${key}\n`);
    created = true;
  }
  const agent = privateKeyToAddress(key);
  const saved: SavedConfig = { vault: options.vault, network: options.network ?? "mainnet", ...(options.rpcUrl ? { rpcUrl: options.rpcUrl } : {}) };
  writePrivate(savedConfigFile(options.home), `${JSON.stringify(saved, null, 2)}\n`);
  const url = new URL(`${options.siteUrl ?? SITE_URL}/app`);
  url.searchParams.set("vault", options.vault);
  url.searchParams.set("agent", agent);
  const apps = options.apps === false ? [] : registerApps(selfCommand(), options.userHome, options.onlyApps);
  return { agent, keyFile, created, approveUrl: url.toString(), apps };
}

/** Opens `url` in the default browser. Best effort: a headless computer simply shows the link. */
export function openInBrowser(url: string): void {
  try {
    const child =
      process.platform === "darwin"
        ? spawn("open", [url], { stdio: "ignore", detached: true })
        : process.platform === "win32"
          ? spawn("cmd", ["/c", "start", '""', `"${url}"`], { stdio: "ignore", detached: true, windowsVerbatimArguments: true })
          : spawn("xdg-open", [url], { stdio: "ignore", detached: true });
    child.on("error", () => undefined);
    child.unref();
  } catch {
    // No browser here; the link is printed.
  }
}

// --------------------------------------------------------------------------------------------------
// meterra update
// --------------------------------------------------------------------------------------------------

function sha256(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

/** Replaces this program with the latest release after checking its SHA-256 against the published list. */
export async function selfUpdate(log: (line: string) => void, fetchImpl: typeof fetch = fetch): Promise<"updated" | "current"> {
  if (!isStandalone()) throw new Error("This copy runs through npx, which always starts the latest version. Nothing to update.");
  const asset = assetName();
  if (!asset) throw new Error(`No Meterra program is published for ${process.platform} ${process.arch}.`);
  const sumsRes = await fetchImpl(`${RELEASES}/SHA256SUMS`);
  if (!sumsRes.ok) throw new Error(`Could not read the release checksums (HTTP ${sumsRes.status}).`);
  const line = (await sumsRes.text()).split("\n").find((l) => l.trim().endsWith(` ${asset}`) || l.trim().endsWith(`*${asset}`));
  const expected = line?.trim().split(/\s+/)[0]?.toLowerCase();
  if (!expected || !/^[0-9a-f]{64}$/.test(expected)) throw new Error(`The release has no checksum for ${asset}.`);
  const self = process.execPath;
  if (sha256(readFileSync(self)) === expected) return "current";

  log(`Downloading ${asset}...`);
  const res = await fetchImpl(`${RELEASES}/${asset}`);
  if (!res.ok) throw new Error(`Download failed (HTTP ${res.status}).`);
  const data = new Uint8Array(await res.arrayBuffer());
  if (sha256(data) !== expected) throw new Error("The download does not match its published checksum. Nothing was changed.");
  const next = `${self}.new`;
  writeFileSync(next, data, { mode: 0o755 });
  if (process.platform === "win32") {
    // A running .exe cannot be overwritten, but it can be renamed out of the way.
    const old = self.replace(/\.exe$/i, ".old.exe");
    rmSync(old, { force: true });
    renameSync(self, old);
  }
  renameSync(next, self);
  return "updated";
}

/** Removes the copy a Windows update left behind. */
export function cleanUpAfterUpdate(): void {
  if (process.platform !== "win32" || !isStandalone()) return;
  try {
    rmSync(process.execPath.replace(/\.exe$/i, ".old.exe"), { force: true });
  } catch {
    // Still in use by another running copy; the next start removes it.
  }
}
