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

/** Reads configuration from environment variables. Invalid values stop startup with a clear message. */
export function loadConfig(env: Record<string, string | undefined> = process.env): MeterraConfig {
  const network = (env.METERRA_NETWORK ?? "mainnet").toLowerCase();
  if (network !== "mainnet" && network !== "testnet") throw new ConfigError("METERRA_NETWORK must be mainnet or testnet.");
  const vault = env.METERRA_VAULT?.trim();
  if (vault && !isAddress(vault, { strict: false })) throw new ConfigError("METERRA_VAULT must be a vault address (0x followed by 40 hex characters).");
  return {
    network,
    rpcUrl: env.METERRA_RPC_URL?.trim() || undefined,
    vault: vault ? getAddress(vault) : undefined,
    agentKey: key("METERRA_AGENT_KEY", env.METERRA_AGENT_KEY),
    payerKey: key("METERRA_PAYER_KEY", env.METERRA_PAYER_KEY),
    tensorgridApiKey: env.TENSORGRID_API_KEY?.trim() || undefined,
    idlexApiKey: env.IDLEX_API_KEY?.trim() || undefined,
    sshPublicKey: env.METERRA_SSH_PUBLIC_KEY?.trim() || undefined,
    dashboardUrl: env.METERRA_DASHBOARD_URL?.trim() || undefined,
  };
}
