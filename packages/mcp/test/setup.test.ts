import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { privateKeyToAddress } from "viem/accounts";
import { loadConfig } from "../src/config";
import { assetName, registerApps, setupAgent } from "../src/setup";

const VAULT = "0x1111111111111111111111111111111111111111";
const tmp = () => mkdtempSync(join(tmpdir(), "meterra-setup-"));
const APPS = ["Claude Desktop", "Cursor", "Windsurf", "Codex", "Hermes"];

describe("meterra setup", () => {
  it("makes the agent key on this computer, saves the vault, and loadConfig needs no settings", () => {
    const home = tmp();
    const r = setupAgent({ vault: VAULT, home, userHome: tmp(), onlyApps: [] });
    expect(r.created).toBe(true);
    const key = readFileSync(r.keyFile, "utf8").trim() as `0x${string}`;
    expect(privateKeyToAddress(key)).toBe(r.agent);
    if (process.platform !== "win32") expect(statSync(r.keyFile).mode & 0o777).toBe(0o600);
    const url = new URL(r.approveUrl);
    expect(url.origin + url.pathname).toBe("https://www.meterra.site/app");
    expect(url.searchParams.get("vault")).toBe(VAULT);
    expect(url.searchParams.get("agent")).toBe(r.agent);

    const config = loadConfig({ METERRA_HOME: home });
    expect(config.vault).toBe(VAULT);
    expect(config.agentKey).toBe(key);
    // Settings in the environment still win.
    expect(loadConfig({ METERRA_HOME: home, METERRA_VAULT: "0x2222222222222222222222222222222222222222" }).agentKey).toBeUndefined();
  });

  it("keeps the same agent when run again", () => {
    const home = tmp();
    const a = setupAgent({ vault: VAULT, home, userHome: tmp(), onlyApps: [] });
    const b = setupAgent({ vault: VAULT, home, userHome: tmp(), onlyApps: [] });
    expect(b.created).toBe(false);
    expect(b.agent).toBe(a.agent);
  });

  it("connects the agent apps it finds and leaves their other settings alone", () => {
    const user = tmp();
    const cmd = { command: "/opt/meterra/meterra", args: [] };
    mkdirSync(join(user, ".cursor"));
    writeFileSync(join(user, ".cursor", "mcp.json"), JSON.stringify({ mcpServers: { other: { command: "x" } } }));
    mkdirSync(join(user, ".config", "Claude"), { recursive: true });
    mkdirSync(join(user, ".codex"));
    writeFileSync(join(user, ".codex", "config.toml"), 'model = "o5"\n');
    mkdirSync(join(user, ".hermes"));
    writeFileSync(join(user, ".hermes", "config.yaml"), "model: hermes-4\nmcp_servers:\n  files:\n    command: fs\n");

    const results = registerApps(cmd, user, APPS);
    const byApp = Object.fromEntries(results.map((r) => [r.app, r.status]));
    if (process.platform === "linux") expect(byApp["Claude Desktop"]).toBe("connected");
    expect(byApp).toMatchObject({ Cursor: "connected", Windsurf: "not_found", Codex: "connected", Hermes: "connected" });

    const cursor = JSON.parse(readFileSync(join(user, ".cursor", "mcp.json"), "utf8"));
    expect(cursor.mcpServers).toEqual({ other: { command: "x" }, meterra: { command: "/opt/meterra/meterra", args: [] } });
    expect(readFileSync(join(user, ".cursor", "mcp.json.before-meterra"), "utf8")).toContain("other");
    expect(readFileSync(join(user, ".codex", "config.toml"), "utf8")).toBe('model = "o5"\n\n[mcp_servers.meterra]\ncommand = "/opt/meterra/meterra"\nargs = []\n');
    expect(readFileSync(join(user, ".hermes", "config.yaml"), "utf8")).toBe(
      "model: hermes-4\nmcp_servers:\n  meterra:\n    command: '/opt/meterra/meterra'\n    args: []\n  files:\n    command: fs\n",
    );

    // A second run changes nothing.
    const again = Object.fromEntries(registerApps(cmd, user, APPS).map((r) => [r.app, r.status]));
    expect(again).toMatchObject({ Cursor: "already", Codex: "already", Hermes: "already" });
  });

  it("writes Windows paths so each format reads them back exactly", () => {
    const user = tmp();
    const cmd = { command: "C:\\Users\\Ada Lovelace\\AppData\\Local\\Meterra\\meterra.exe", args: [] };
    mkdirSync(join(user, ".codex"));
    mkdirSync(join(user, ".hermes"));
    writeFileSync(join(user, ".hermes", "config.yaml"), "model: hermes-4\n");
    registerApps(cmd, user, ["Codex", "Hermes"]);
    expect(readFileSync(join(user, ".codex", "config.toml"), "utf8")).toContain('command = "C:\\\\Users\\\\Ada Lovelace\\\\AppData\\\\Local\\\\Meterra\\\\meterra.exe"');
    expect(readFileSync(join(user, ".hermes", "config.yaml"), "utf8")).toContain("mcp_servers:\n  meterra:\n    command: 'C:\\Users\\Ada Lovelace\\AppData\\Local\\Meterra\\meterra.exe'");
  });

  it("names the release file for each computer", () => {
    expect(assetName("win32", "x64")).toBe("meterra-windows-x64.exe");
    expect(assetName("darwin", "arm64")).toBe("meterra-darwin-arm64");
    expect(assetName("linux", "arm64")).toBe("meterra-linux-arm64");
    expect(assetName("win32", "arm64")).toBe("meterra-windows-x64.exe");
    expect(assetName("freebsd", "x64")).toBeNull();
  });
});
