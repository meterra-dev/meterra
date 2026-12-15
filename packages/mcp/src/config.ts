import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { getAddress, isAddress, isHex, type Address, type Hex } from "viem";

export interface MeterraConfig {
  network: "mainnet" | "testnet";
  rpcUrl: string | undefined;
  vault: Address | undefined;
  /** Private key of the agent's own key on the vault. Pays gas; never holds the budget. */
  agentKey: Hex | undefined;
  /** Optional wallet for x402 payments, which a vault cannot sign. Must be an approved destination. */
  payerKey: Hex | undefined;
  tensorgridApiKey: string | undefined;
  idlexApiKey: string | undefined;
  sshPublicKey: string | undefined;
  /** Owner dashboard that approval links point to. */
  dashboardUrl: string | undefined;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

function key(name: string, value: string | undefined): Hex | undefined {
  if (!value) return undefined;
  const v = value.trim().startsWith("0x") ? value.trim() : `0x${value.trim()}`;
  if (!isHex(v) || v.length !== 66) throw new ConfigError(`${name} must be a 32-byte hex private key.`);
  return v as Hex;
}

/** Where Meterra keeps its files: METERRA_HOME, or .meterra in the user's home folder. */
export function meterraHome(env: Record<string, string | undefined> = process.env): string {
  return env.METERRA_HOME?.trim() || join(homedir(), ".meterra");
}

/** What `meterra setup` saved: the default vault and its network, so agent apps need no settings. */
export interface SavedConfig {
  vault?: string;
  network?: string;
  rpcUrl?: string;
}

export function savedConfigFile(home: string): string {
  return join(home, "config.json");
}

export function agentKeyFile(home: string, vault: Address): string {
  return join(home, vault.toLowerCase(), "agent.key");
}

function readSaved(home: string): SavedConfig {
  const file = savedConfigFile(home);
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(readFileSync(file, "utf8")) as SavedConfig;
  } catch {
    throw new ConfigError(`${file} is not valid JSON. Run meterra setup again, or delete the file.`);
  }
}

/**
 * Reads configuration from environment variables, falling back to what `meterra setup` saved. Invalid
 * values stop startup with a clear message.
 */
export function loadConfig(env: Record<string, string | undefined> = process.env, options: { files?: boolean } = {}): MeterraConfig {
  const home = meterraHome(env);
  const saved = options.files === false ? {} : readSaved(home);
  const network = (env.METERRA_NETWORK ?? saved.network ?? "mainnet").toLowerCase();
  if (network !== "mainnet" && network !== "testnet") throw new ConfigError("METERRA_NETWORK must be mainnet or testnet.");
  const vault = env.METERRA_VAULT?.trim() || saved.vault?.trim();
  if (vault && !isAddress(vault, { strict: false })) throw new ConfigError("METERRA_VAULT must be a vault address (0x followed by 40 hex characters).");
  let agentKeyValue = env.METERRA_AGENT_KEY;
  if (!agentKeyValue && vault && options.files !== false) {
    const file = agentKeyFile(home, getAddress(vault));
    if (existsSync(file)) agentKeyValue = readFileSync(file, "utf8").trim();
  }
  return {
    network,
    rpcUrl: env.METERRA_RPC_URL?.trim() || saved.rpcUrl || undefined,
    vault: vault ? getAddress(vault) : undefined,
    agentKey: key("METERRA_AGENT_KEY", agentKeyValue),
    payerKey: key("METERRA_PAYER_KEY", env.METERRA_PAYER_KEY),
    tensorgridApiKey: env.TENSORGRID_API_KEY?.trim() || undefined,
    idlexApiKey: env.IDLEX_API_KEY?.trim() || undefined,
    sshPublicKey: env.METERRA_SSH_PUBLIC_KEY?.trim() || undefined,
    dashboardUrl: env.METERRA_DASHBOARD_URL?.trim() || undefined,
  };
}
