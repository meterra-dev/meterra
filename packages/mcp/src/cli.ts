import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { createPublicClient, createWalletClient, getAddress, http, isAddress, type Address, type Chain, type Hex, type PublicClient, type WalletClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { FACTORY_ADDRESS, LENDING_ADDRESSES, USDG_ADDRESS, explorerAddressUrl, meterraFactoryAbi, meterraVaultAbi, robinhoodChain, robinhoodTestnet } from "@meterra/core";
import {
  FUNDING_FACTORY_CONTRACT_NAME,
  constructorArgs,
  deployFactory,
  deployFundingFactory,
  fundingConstructorArgs,
  preflightDeploy,
  settleAll,
  verifyOnBlockscout,
} from "./operator";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { formatEther } from "viem";
import { MARKETPLACES, fromUnits as usdgText } from "@meterra/core";
import { ConfigError, loadConfig, meterraHome, type MeterraConfig } from "./config";
import { MeterraService } from "./service";
import { FileStore } from "./store";
import { FileLocalState } from "./local";
import { cleanUpAfterUpdate, isStandalone, openInBrowser, selfUpdate, setupAgent } from "./setup";
import { createMcpServer, SERVER_INFO } from "./server";
import { TOOLS, callTool, describeError } from "./tools";
import { parseUsdg, toJson } from "./format";

const HELP = `meterra ${SERVER_INFO.version}
Buy GPU compute for AI agents within an owner-set USDG budget on Robinhood Chain.

Getting started
  meterra setup <vault>          Make this agent's wallet here, connect your agent apps, and get the
                                 link the vault owner opens to approve it

Usage
  meterra                        Start the MCP server on stdio (what agent apps run)
  meterra serve [--port]         Start the same seven tools as a local HTTP API (127.0.0.1)
  meterra quote [--gpu H100] [--minutes 60] [--max-hourly 3]
  meterra vault                  Show the vault's budget and this agent's limits
  meterra doctor                 Check configuration, marketplaces and the vault, with a link
                                 for anything the owner still needs to approve
  meterra update                 Install the latest version of this program
  meterra tensorgrid-key [--daily-cap 20]
                                 Sign the vault in to TensorGrid now (rentals do this by themselves)

For whoever runs Meterra
  meterra deploy                 Deploy the Meterra factory (asks for anything not set below)
      [--admin 0x..] [--settler 0x..] [--fee-collector 0x..] [--fee-bps 100] [--no-funding] [--no-verify] [--yes]
  meterra deploy-funding         Deploy only the backup-funding factory (Morpho and Priors sources)
  meterra verify-factory <address>
                                 Publish the factory's source on the explorer (deploy does this too)
  meterra settle                 Settle closed jobs and take the fee (METERRA_FACTORY, METERRA_SETTLER_KEY)
      [--dry-run] [--max 50] [--after-hours 6]

With Node.js, npx -y meterra runs the same commands.

Settings (optional after meterra setup, which saves them in ~/.meterra)
  METERRA_VAULT          Your vault address
  METERRA_AGENT_KEY      Private key of the agent address the owner added to the vault
  METERRA_RPC_URL        Robinhood Chain RPC (defaults to the public endpoint)
  METERRA_NETWORK        mainnet (default) or testnet
  METERRA_HOME           Where Meterra keeps its files (default ~/.meterra)
  METERRA_SSH_PUBLIC_KEY SSH key for rentals (defaults to ~/.ssh, or one Meterra makes)
  METERRA_PAYER_KEY      Wallet for x402 payments (defaults to one derived from the agent key)
  TENSORGRID_API_KEY     TensorGrid key (Meterra signs the vault in by itself)
  IDLEX_API_KEY          idlex builder key (idx_...)
  METERRA_DEPLOYER_KEY   For deploy: key of the wallet paying gas (asked for, hidden, if not set)
  METERRA_FACTORY        For settle: the factory address (defaults to the deployed one)
  METERRA_SETTLER_KEY    For settle: the settler's private key
`;

function ask(question: string, hidden = false): Promise<string> {
  if (!process.stdin.isTTY) return Promise.reject(new ConfigError(`Missing a value for "${question.trim()}". Pass it as a flag or environment variable.`));
  const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: true });
  if (hidden) {
    // Keep the typed key off the screen: only the question itself is written.
    const r = rl as unknown as { _writeToOutput: (s: string) => void; output: NodeJS.WritableStream };
    r._writeToOutput = (text: string) => {
      if (text.includes(question)) r.output.write(question);
    };
  }
  return new Promise((resolve) =>
    rl.question(question, (answer) => {
      rl.close();
      if (hidden) process.stderr.write("\n");
      resolve(answer.trim());
    }),
  );
}

async function addressArg(args: string[], flag: string, question: string, fallback?: Address): Promise<Address> {
  let v = arg(args, flag);
  while (true) {
    if (v === undefined) v = await ask(fallback ? `${question} [Enter for ${fallback}]: ` : `${question}: `);
    if (!v && fallback) return fallback;
    if (v && isAddress(v, { strict: false })) return getAddress(v);
    if (!process.stdin.isTTY) throw new ConfigError(`--${flag} must be an address (0x followed by 40 hex characters).`);
    process.stderr.write("That is not an address. It should be 0x followed by 40 hex characters.\n");
    v = undefined;
  }
}

function keyFrom(value: string, name: string): Hex {
  const v = (value.startsWith("0x") ? value : `0x${value}`) as Hex;
  if (!/^0x[0-9a-fA-F]{64}$/.test(v)) throw new ConfigError(`${name} must be a 32-byte hex private key.`);
  return v;
}

function chainFor(config: MeterraConfig) {
  const chain = config.network === "testnet" ? robinhoodTestnet : robinhoodChain;
  const transport = http(config.rpcUrl ?? chain.rpcUrls.default.http[0]);
  return { chain, transport, client: createPublicClient({ chain, transport }) };
}

async function deploy(config: MeterraConfig, args: string[]) {
  const { chain, transport, client } = chainFor(config);
  const id = await client.getChainId();
  if (id !== chain.id) throw new ConfigError(`The RPC is on chain ${id}, but ${config.network} is chain ${chain.id}. Check METERRA_RPC_URL.`);
  process.stderr.write(`Deploying the Meterra factory on ${chain.name} (chain ${chain.id}).\n\n`);

  const admin = await addressArg(args, "admin", "Admin address (controls the fee, settler and fee collector)");
  const feeCollector = await addressArg(args, "fee-collector", "Fee collector address (receives the 1%)", admin);
  const settler = await addressArg(args, "settler", "Settler address (the key the settle job runs with)", admin);
  const feeBps = Number(arg(args, "fee-bps") ?? 100);
  const deployerKey = keyFrom(process.env.METERRA_DEPLOYER_KEY?.trim() || (await ask("Private key of the wallet paying for the deploy (hidden): ", true)), "The deployer key");
  const wallet = createWalletClient({ chain, transport, account: privateKeyToAccount(deployerKey) });
  const input = { usdg: USDG_ADDRESS[chain.id]!, admin, settler, feeCollector, feeBps };

  const pre = await preflightDeploy(client as never, wallet.account.address, input);
  process.stderr.write(
    [
      "",
      `  Network        ${chain.name} (${chain.id})`,
      `  USDG           ${input.usdg}`,
      `  Admin          ${admin}`,
      `  Fee collector  ${feeCollector}`,
      `  Settler        ${settler}`,
      `  Fee            ${feeBps / 100}% of delivered compute`,
      `  Paid by        ${wallet.account.address} (${formatEther(pre.balance)} ETH, about ${formatEther(pre.cost)} ETH needed)`,
      "",
    ].join("\n") + "\n",
  );
  if (!args.includes("--yes")) {
    const ok = await ask('Type "deploy" to send the transaction: ');
    if (ok !== "deploy") {
      process.stderr.write("Nothing was sent.\n");
      return;
    }
  }

  const result = await deployFactory(wallet as never, client as never, input, (l) => process.stderr.write(l + "\n"));
  const link = explorerAddressUrl(result.factory, chain.id);
  process.stderr.write(`\nFactory deployed at ${result.factory}\n${link}\n`);

  const record = { network: config.network, chainId: chain.id, factory: result.factory, txHash: result.txHash, block: result.block.toString(), ...result.settings, deployedAt: new Date().toISOString() };
  saveDeployment(chain.id, record);

  if (!args.includes("--no-verify") && chain.id === robinhoodChain.id) {
    process.stderr.write("Publishing the source on the explorer...\n");
    const v = await verifyOnBlockscout({ explorer: chain.blockExplorers.default.url, address: result.factory, constructorArgs: constructorArgs(input) });
    process.stderr.write(`${v.message}\n`);
    if (!v.ok) process.stderr.write(`To try again later: meterra verify-factory ${result.factory}\n`);
  }
  let fundingFactory: Address | undefined;
  if (!args.includes("--no-funding") && LENDING_ADDRESSES[chain.id]) {
    fundingFactory = await deployFunding(wallet, client, chain, args);
  }
  process.stdout.write(`${result.factory}\n`);
  process.stderr.write(`\nNext: set NEXT_PUBLIC_METERRA_FACTORY=${result.factory} in Vercel, and METERRA_FACTORY to the same address for the settle job.\n`);
  if (fundingFactory) process.stderr.write(`Also set NEXT_PUBLIC_METERRA_FUNDING_FACTORY=${fundingFactory} in Vercel.\n`);
}

function saveDeployment(chainId: number, fields: Record<string, unknown>) {
  const dir = join(homedir(), ".meterra", "deployments");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${chainId}.json`);
  let existing: Record<string, unknown> = {};
  try {
    existing = JSON.parse(readFileSync(file, "utf8"));
  } catch {}
  writeFileSync(file, JSON.stringify({ ...existing, ...fields }, null, 2) + "\n");
  process.stderr.write(`Saved the details to ${file}\n`);
}

/** Deploys the backup-funding factory with the chain's Morpho and Priors addresses, then publishes its source. */
async function deployFunding(wallet: WalletClient, client: PublicClient, chain: Chain, args: string[]): Promise<Address> {
  const lending = LENDING_ADDRESSES[chain.id];
  if (!lending) throw new ConfigError(`Backup funding has no lending addresses for chain ${chain.id}.`);
  const input = { morpho: lending.morpho, priorsPool: lending.priorsPool, priorsSeatVault: lending.priorsSeatVault };
  process.stderr.write(
    [
      "",
      "Backup funding factory",
      `  Morpho         ${input.morpho}`,
      `  Priors pool    ${input.priorsPool}`,
      `  Priors seats   ${input.priorsSeatVault}`,
      "",
    ].join("\n") + "\n",
  );
  const result = await deployFundingFactory(wallet as never, client as never, input, (l) => process.stderr.write(l + "\n"));
  process.stderr.write(`\nFunding factory deployed at ${result.fundingFactory}\n${explorerAddressUrl(result.fundingFactory, chain.id)}\n`);
  saveDeployment(chain.id, { fundingFactory: result.fundingFactory, fundingTxHash: result.txHash, fundingBlock: result.block.toString(), lending: result.settings });
  if (!args.includes("--no-verify") && chain.id === robinhoodChain.id) {
    process.stderr.write("Publishing the funding factory source on the explorer...\n");
    const v = await verifyOnBlockscout({
      explorer: chain.blockExplorers!.default.url,
      address: result.fundingFactory,
      constructorArgs: fundingConstructorArgs(input),
      contractName: FUNDING_FACTORY_CONTRACT_NAME,
    });
    process.stderr.write(`${v.message}\n`);
  }
  return result.fundingFactory;
}

async function deployFundingOnly(config: MeterraConfig, args: string[]) {
  const { chain, transport, client } = chainFor(config);
  const id = await client.getChainId();
  if (id !== chain.id) throw new ConfigError(`The RPC is on chain ${id}, but ${config.network} is chain ${chain.id}. Check METERRA_RPC_URL.`);
  const deployerKey = keyFrom(process.env.METERRA_DEPLOYER_KEY?.trim() || (await ask("Private key of the wallet paying for the deploy (hidden): ", true)), "The deployer key");
  const wallet = createWalletClient({ chain, transport, account: privateKeyToAccount(deployerKey) });
  if (!args.includes("--yes")) {
    const ok = await ask(`Deploy the backup-funding factory on ${chain.name}? Type "deploy" to send the transaction: `);
    if (ok !== "deploy") {
      process.stderr.write("Nothing was sent.\n");
      return;
    }
  }
  const fundingFactory = await deployFunding(wallet as never, client as never, chain, args);
  process.stdout.write(`${fundingFactory}\n`);
  process.stderr.write(`\nNext: set NEXT_PUBLIC_METERRA_FUNDING_FACTORY=${fundingFactory} in Vercel.\n`);
}

async function verifyFactory(config: MeterraConfig, args: string[]) {
  const { chain, client } = chainFor(config);
  const text = args.find((a) => !a.startsWith("--"));
  if (!text || !isAddress(text, { strict: false })) throw new ConfigError("Usage: meterra verify-factory <factory address>");
  const factory = getAddress(text);
  const read = (functionName: "usdg" | "admin" | "settler" | "feeCollector" | "feeBps") =>
    client.readContract({ address: factory, abi: meterraFactoryAbi, functionName }) as Promise<never>;
  // Constructor arguments are the factory's settings at deploy time. If any were changed since, pass them as flags.
  const input = {
    usdg: (arg(args, "usdg") as Address) ?? (await read("usdg")),
    admin: (arg(args, "admin") as Address) ?? (await read("admin")),
    settler: (arg(args, "settler") as Address) ?? (await read("settler")),
    feeCollector: (arg(args, "fee-collector") as Address) ?? (await read("feeCollector")),
    feeBps: Number(arg(args, "fee-bps") ?? (await read("feeBps"))),
  };
  process.stderr.write(`Publishing the factory source for ${factory} on ${chain.blockExplorers.default.url}...\n`);
  const v = await verifyOnBlockscout({ explorer: chain.blockExplorers.default.url, address: factory, constructorArgs: constructorArgs(input) });
  process.stderr.write(`${v.message}\n`);
  if (!v.ok) process.exitCode = 1;
}

async function settle(config: MeterraConfig, args: string[]) {
  const { chain, transport, client } = chainFor(config);
  const factoryText = arg(args, "factory") ?? (process.env.METERRA_FACTORY?.trim() || FACTORY_ADDRESS[chain.id]);
  if (!factoryText || !isAddress(factoryText, { strict: false })) throw new ConfigError("Set METERRA_FACTORY (or --factory) to the factory address.");
  const dryRun = args.includes("--dry-run");
  const keyText = process.env.METERRA_SETTLER_KEY?.trim();
  if (!dryRun && !keyText) throw new ConfigError("Set METERRA_SETTLER_KEY to the settler's private key, or pass --dry-run.");
  const wallet = keyText ? createWalletClient({ chain, transport, account: privateKeyToAccount(keyFrom(keyText, "METERRA_SETTLER_KEY")) }) : undefined;
  if (wallet) {
    const eth = await client.getBalance({ address: wallet.account.address });
    if (eth < 10n ** 14n) process.stderr.write(`Warning: the settler ${wallet.account.address} has only ${formatEther(eth)} ETH for gas.\n`);
  }
  const hours = Number(arg(args, "after-hours") ?? process.env.METERRA_SETTLE_AFTER_HOURS ?? 6);
  const summary = await settleAll({
    client: client as never,
    wallet: wallet as never,
    factory: getAddress(factoryText),
    settleAfterSeconds: Math.round(hours * 3600),
    max: Number(arg(args, "max") ?? 50),
    dryRun,
    log: (l) => process.stderr.write(l + "\n"),
  });
  process.stderr.write(
    `${dryRun ? "Dry run: " : ""}${summary.vaults} vaults, ${summary.scanned} jobs checked, ${summary.settled.length} ${dryRun ? "ready to settle" : "settled"}, ${summary.waiting} waiting, ${summary.failed.length} failed. Fees: ${usdgText(summary.feesTaken)} USDG.` +
      (summary.repaid.length ? ` Backup funding ${dryRun ? "to pay back" : "paid back"} in ${summary.repaid.length} vaults.` : "") +
      "\n",
  );
  if (summary.failed.length || summary.repayFailed.length) process.exitCode = 1;
}

function arg(args: string[], name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
}

function service(config: MeterraConfig): MeterraService {
  return new MeterraService({
    ...config,
    store: config.vault ? FileStore.forVault(config.vault) : undefined,
    local: config.vault ? new FileLocalState(config.vault) : undefined,
  });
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
  line(!!config.vault, config.vault ? `Vault: ${config.vault}` : "No vault set up: quotes work, spending does not. Run meterra setup 0xYourVault");
  line(!!config.agentKey, s.agentAddress ? `Agent key: ${s.agentAddress}` : "No agent key: run meterra setup 0xYourVault");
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
  if (config.vault && s.agentAddress) {
    try {
      const links = await s.setupLinks();
      for (const a of links?.approvals ?? []) {
        const what = a.payer ? `Agent payment wallet for ${MARKETPLACES[a.marketplace].name}` : `${MARKETPLACES[a.marketplace].name} deposit address`;
        line(a.active, `${what} ${a.address}: ${a.active ? "approved" : "not approved yet"}`);
      }
      if (links?.approve_url) process.stdout.write(`\nApprove them in one step from the owner wallet:\n${links.approve_url}\n\n`);
    } catch (error) {
      line(null, `Payment addresses: ${describeError(error).error}`);
    }
  }
  for (const h of await s.aggregator.health()) {
    line(h.ok, `${MARKETPLACES[h.marketplace].name}: ${h.detail}${h.latencyMs !== null ? ` (${h.latencyMs} ms)` : ""}`);
  }
}

async function setup(args: string[]) {
  const vaultArg = args.find((a) => !a.startsWith("--")) ?? process.env.METERRA_VAULT;
  if (!vaultArg || !isAddress(vaultArg, { strict: false })) {
    throw new ConfigError("Give your vault address: meterra setup 0xYourVault (it is on your dashboard at https://www.meterra.site/app).");
  }
  const vault = getAddress(vaultArg);
  const env = loadConfig({ ...process.env, METERRA_VAULT: vault }, { files: false });
  const out = (line = "") => process.stdout.write(`${line}\n`);

  const client = createPublicClient({ chain: env.network === "testnet" ? robinhoodTestnet : robinhoodChain, transport: http(env.rpcUrl) });
  let owner: Address | null = null;
  try {
    owner = await client.readContract({ address: vault, abi: meterraVaultAbi, functionName: "owner" });
  } catch {
    out(`Could not read ${vault} on ${env.network === "testnet" ? "Robinhood Chain testnet" : "Robinhood Chain"}. Check the address; continuing anyway.`);
  }

  const r = setupAgent({ vault, home: meterraHome(), network: env.network, rpcUrl: env.rpcUrl, apps: !args.includes("--no-apps") });
  let onVault = false;
  if (owner) {
    try {
      const a = await client.readContract({ address: vault, abi: meterraVaultAbi, functionName: "agent", args: [r.agent] });
      onVault = a.active;
    } catch {
      // Treated as not added yet.
    }
  }

  out("");
  out("Meterra is set up on this computer.");
  out(`  Vault   ${vault}`);
  out(`  Agent   ${r.agent}${r.created ? " (new wallet; its key stays on this computer)" : ""}`);
  out(`  Key     ${r.keyFile}`);
  const connected = r.apps.filter((a) => a.status === "connected" || a.status === "already").map((a) => a.app);
  const failed = r.apps.filter((a) => a.status === "failed");
  out("");
  out(connected.length ? `Connected to ${connected.join(", ")}. Restart any of them that were open.` : "No agent apps found to connect automatically.");
  for (const f of failed) out(`Could not connect ${f.app}: ${f.detail}`);
  if (!connected.length || failed.length) {
    out(`For any other MCP app, the command is: ${isStandalone() ? process.execPath : "npx -y meterra"}`);
  }
  out("");
  if (onVault) {
    out("This agent is already on the vault. Ask your agent for a GPU.");
  } else {
    out("Last step: open this link with the vault owner's wallet and approve the agent.");
    out(`  ${r.approveUrl}`);
    if (!args.includes("--no-open")) openInBrowser(r.approveUrl);
    out("");
    out("Then ask your agent for a GPU.");
  }
}

async function update() {
  const result = await selfUpdate((line) => process.stdout.write(`${line}\n`));
  process.stdout.write(result === "current" ? `meterra ${SERVER_INFO.version} is the latest version.\n` : "Updated. Restart your agent apps to use the new version.\n");
}

async function main() {
  const [command = "mcp", ...args] = process.argv.slice(2);
  if (command === "--help" || command === "-h" || command === "help") return void process.stdout.write(HELP);
  if (command === "--version" || command === "-v") return void process.stdout.write(`${SERVER_INFO.version}\n`);
  cleanUpAfterUpdate();
  if (command === "setup") return setup(args);
  if (command === "update") return update();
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
    case "deploy":
      return deploy(config, args);
    case "deploy-funding":
      return deployFundingOnly(config, args);
    case "settle":
      return settle(config, args);
    case "verify-factory":
      return verifyFactory(config, args);
    case "tensorgrid-key": {
      await service(config).tensorgridKey(parseUsdg(arg(args, "daily-cap"), "--daily-cap"));
      process.stdout.write(`TensorGrid API key created for the vault and saved on this machine. Rentals use it automatically.\n`);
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
