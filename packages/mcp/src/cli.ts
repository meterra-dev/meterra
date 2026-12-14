import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { formatEther } from "viem";
import { MARKETPLACES, fromUnits as usdgText } from "@meterra/core";
import { ConfigError, loadConfig, type MeterraConfig } from "./config";
import { MeterraService } from "./service";
import { FileStore } from "./store";
import { createMcpServer, SERVER_INFO } from "./server";
import { TOOLS, callTool, describeError } from "./tools";
import { parseUsdg, toJson } from "./format";

const HELP = `meterra ${SERVER_INFO.version}
Buy GPU compute for AI agents within an owner-set USDG budget on Robinhood Chain.

Usage
  npx -y meterra                 Start the MCP server on stdio (what agent apps run)
  npx -y meterra serve [--port]  Start the same seven tools as a local HTTP API (127.0.0.1)
  npx -y meterra quote [--gpu H100] [--minutes 60] [--max-hourly 3]
  npx -y meterra vault           Show the vault's budget and this agent's limits
  npx -y meterra doctor          Check configuration, marketplaces and the vault
  npx -y meterra tensorgrid-key [--daily-cap 20]
                                 Sign the vault in to TensorGrid and create an API key

Environment
  METERRA_VAULT          Your vault address (from the Meterra dashboard)
  METERRA_AGENT_KEY      Private key of the agent address the owner added to the vault
  METERRA_RPC_URL        Robinhood Chain RPC (defaults to the public endpoint)
  METERRA_NETWORK        mainnet (default) or testnet
  METERRA_SSH_PUBLIC_KEY Default SSH key for rentals
  METERRA_PAYER_KEY      Optional wallet for x402 payments, approved by the owner as a destination
  TENSORGRID_API_KEY     Optional, from \`meterra tensorgrid-key\`
  IDLEX_API_KEY          Optional idlex builder key (idx_...)
`;

function arg(args: string[], name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
}

function service(config: MeterraConfig): MeterraService {
  return new MeterraService({ ...config, store: config.vault ? FileStore.forVault(config.vault) : undefined });
}

async function startMcp(config: MeterraConfig) {
  const s = service(config);
  const server = createMcpServer(s);
  await server.connect(new StdioServerTransport());
  // stdout carries the protocol; anything human goes to stderr.
  process.stderr.write(`meterra MCP server ready (${s.mode === "spend" ? "can spend from vault " + config.vault : "read-only"})\n`);
}

async function serveHttp(config: MeterraConfig, port: number) {
  const s = service(config);
  const byName = new Map(TOOLS.map((t) => [t.name, t]));
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(typeof body === "string" ? body : toJson(body));
    };
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (req.method === "GET" && url.pathname === "/v1/tools") {
        return send(200, { tools: TOOLS.map((t) => ({ name: t.name, title: t.title, description: t.description, spends: t.spends })) });
      }
      const match = /^\/v1\/tools\/([a-z_]+)$/.exec(url.pathname);
      if (req.method === "POST" && match) {
        const def = byName.get(match[1]!);
        if (!def) return send(404, { error: `No tool ${match[1]}`, code: "not_found" });
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c as Buffer);
        const raw = Buffer.concat(chunks).toString("utf8");
        let body: unknown = {};
        if (raw) {
          try {
            body = JSON.parse(raw);
          } catch {
            return send(400, { error: "Body must be JSON", code: "invalid_input" });
          }
        }
        const result = await callTool(s, def, body);
        return send(result.isError ? 400 : 200, result.content[0]!.text);
      }
      send(404, { error: "Not found. GET /v1/tools lists the tools; POST /v1/tools/<name> runs one.", code: "not_found" });
    } catch (error) {
      send(500, describeError(error));
    }
  });
  server.listen(port, "127.0.0.1", () => {
    process.stderr.write(`meterra API on http://127.0.0.1:${port}/v1/tools (${s.mode})\n`);
  });
}

async function quote(config: MeterraConfig, args: string[]) {
  const s = service(config);
  const minutes = Number(arg(args, "minutes") ?? 60);
  const res = await s.quote({ gpu: arg(args, "gpu"), durationMinutes: minutes, maxHourlyUsdg: parseUsdg(arg(args, "max-hourly"), "--max-hourly"), limit: Number(arg(args, "limit") ?? 15) });
  for (const src of res.sources) {
    if (!src.ok) process.stdout.write(`! ${MARKETPLACES[src.marketplace].name}: ${src.error}\n`);
  }
  if (res.offers.length === 0) {
    process.stdout.write("No offers match.\n");
    return;
  }
  const rows = res.offers.map((o) => [
    o.marketplace,
    `${o.gpu_count}x ${o.gpu}`,
    `${o.per_gpu_hour_usdg}/GPU-h`,
    `${o.estimated_total_usdg} for ${o.billed_minutes}m`,
    o.rentable ? (o.within_policy === false ? "outside policy" : "rentable") : (o.not_rentable_reason ?? "unavailable"),
    o.offer_id,
  ]);
  const widths = rows[0]!.map((_, i) => Math.max(...rows.map((r) => String(r[i]).length)));
  for (const r of rows) process.stdout.write(r.map((c, i) => String(c).padEnd(widths[i]!)).join("  ") + "\n");
}

async function doctor(config: MeterraConfig) {
  const s = service(config);
  const line = (ok: boolean | null, text: string) => process.stdout.write(`${ok === null ? "-" : ok ? "ok" : "!!"}  ${text}\n`);
  line(true, `Network: ${s.chain.name} (${s.chain.id})`);
  line(!!config.vault, config.vault ? `Vault: ${config.vault}` : "No METERRA_VAULT set: quotes work, spending does not");
  line(!!config.agentKey, s.agentAddress ? `Agent key: ${s.agentAddress}` : "No METERRA_AGENT_KEY set");
  try {
    const block = await s.client.getBlockNumber();
    line(true, `RPC answering at block ${block}`);
  } catch (error) {
    line(false, `RPC: ${(error as Error).message.split("\n")[0]}`);
  }
  if (s.agentAddress) {
    try {
      const gas = await s.client.getBalance({ address: s.agentAddress });
      line(gas > 0n, `Agent gas balance: ${formatEther(gas)} ETH${gas === 0n ? " (needs a little ETH on Robinhood Chain to send transactions)" : ""}`);
    } catch {
      line(null, "Could not read the agent's gas balance");
    }
  }
  if (config.vault) {
    try {
      const v = await s.vault();
      line(!v.frozen, `Vault balance ${v.balance_usdg} USDG, available ${v.available_usdg}${v.frozen ? ", FROZEN by the owner" : ""}`);
      line(!!v.agent?.active, v.agent?.active ? `Agent active, can spend ${v.agent.can_spend_now_usdg} USDG now` : "This agent is not active on the vault; the owner adds it in the dashboard");
      line(v.approved_marketplaces.length > 0, `Approved marketplaces: ${v.approved_marketplaces.join(", ") || "none"}`);
    } catch (error) {
      line(false, `Vault: ${describeError(error).error}`);
    }
  }
  if (config.tensorgridApiKey) {
    try {
      const tg = s.aggregator.connector("tensorgrid") as import("@meterra/core").TensorGridConnector;
      const account = await tg.getAccount();
      line(!!account.depositPayTo, `TensorGrid credits: ${account.available !== null ? usdgText(account.available) : "unknown"} USDG; deposit address to approve as a TensorGrid destination: ${account.depositPayTo ?? "not returned"}`);
    } catch (error) {
      line(false, `TensorGrid account: ${describeError(error).error}`);
    }
  }
  for (const h of await s.aggregator.health()) {
    line(h.ok, `${MARKETPLACES[h.marketplace].name}: ${h.detail}${h.latencyMs !== null ? ` (${h.latencyMs} ms)` : ""}`);
  }
}

async function main() {
  const [command = "mcp", ...args] = process.argv.slice(2);
  if (command === "--help" || command === "-h" || command === "help") return void process.stdout.write(HELP);
  if (command === "--version" || command === "-v") return void process.stdout.write(`${SERVER_INFO.version}\n`);
  const config = loadConfig();
  switch (command) {
    case "mcp":
      return startMcp(config);
    case "serve":
      return serveHttp(config, Number(arg(args, "port") ?? 8402));
    case "quote":
      return quote(config, args);
    case "vault":
      return void process.stdout.write(toJson(await service(config).vault()) + "\n");
    case "doctor":
      return doctor(config);
    case "tensorgrid-key": {
      const key = await service(config).tensorgridKey(parseUsdg(arg(args, "daily-cap"), "--daily-cap"));
      process.stdout.write(`TensorGrid API key created for the vault. Set it as TENSORGRID_API_KEY:\n${key}\n`);
      return;
    }
    default:
      process.stderr.write(`Unknown command "${command}".\n\n${HELP}`);
      process.exitCode = 2;
  }
}

main().catch((error) => {
  if (error instanceof ConfigError) {
    process.stderr.write(`Configuration problem: ${error.message}\n`);
  } else {
    const d = describeError(error);
    process.stderr.write(`${d.error}${d.hint ? `\n${d.hint}` : ""}\n`);
  }
  process.exitCode = 1;
});
