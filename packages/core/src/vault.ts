import {
  type Account,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
  type Transport,
  type WalletClient,
  parseEventLogs,
  toHex,
} from "viem";
import { meterraFactoryAbi, meterraVaultAbi, morphoFundingSourceAbi, priorsFundingSourceAbi } from "./abi";
import { gpuFromId, gpuId } from "./gpu";
import { marketplaceFromId, marketplaceId, type MarketplaceSlug } from "./marketplaces";
import type { Payer } from "./connectors/base";
import type { VaultPolicyState } from "./policy";

export const JOB_STATUS = ["None", "Open", "Closed", "Settled", "Disputed"] as const;
export type JobStatus = (typeof JOB_STATUS)[number];

export interface VaultPolicy {
  /** Highest price per GPU per hour. A rental of n GPUs may cost n times this. */
  maxGpuHourlyRate: bigint;
  maxPerJob: bigint;
  dailyLimit: bigint;
  /** Most jobs each agent may have open at once. */
  maxJobsPerAgent: number;
}

export interface VaultDestination {
  address: Address;
  marketplace: MarketplaceSlug | null;
  marketplaceId: Hex;
  activeAt: number;
  active: boolean;
}

export interface VaultAgent {
  address: Address;
  active: boolean;
  allowance: bigint;
  openJobs: number;
}

export interface VaultSnapshot {
  address: Address;
  owner: Address;
  pendingOwner: Address;
  frozen: boolean;
  balance: bigint;
  available: bigint;
  committed: bigint;
  policy: VaultPolicy;
  destinationDelay: number;
  /** Seconds added to UTC to find the owner's day; the daily limit resets at that midnight. */
  dayOffset: number;
  openJobCount: number;
  jobCount: number;
  spentToday: bigint;
  remainingToday: bigint;
  marketplaces: { id: Hex; slug: MarketplaceSlug | null }[];
  gpus: { id: Hex; key: string | null }[];
  destinations: VaultDestination[];
  agents: VaultAgent[];
  /** Backup funding sources, in the order the vault tries them. Empty when none are plugged in. */
  funding: VaultFundingSource[];
  /** What the sources could add right now, in total. */
  backupRoom: bigint;
  readAt: number;
}

export interface VaultFundingSource {
  address: Address;
  /** "morpho" borrows against collateral; "priors" draws on an agent's credit line. */
  kind: "morpho" | "priors" | "unknown";
  /** What it could lend the vault right now. */
  room: bigint;
  /** What it wants back now. */
  owed: bigint;
  /** Vault money held back for a repayment due soon. */
  reserved: bigint;
}

export interface VaultJob {
  id: bigint;
  agent: Address;
  destination: Address;
  marketplace: MarketplaceSlug | null;
  marketplaceId: Hex;
  gpu: string | null;
  gpuId: Hex;
  gpuCount: number;
  quoteRef: Hex;
  evidence: Hex;
  hourlyRate: bigint;
  maxAmount: bigint;
  paid: bigint;
  refunded: bigint;
  deliveredValue: bigint;
  fee: bigint;
  openedAt: number;
  closedAt: number;
  deliveredSeconds: number;
  status: JobStatus;
}

type Client = PublicClient<Transport, Chain | undefined>;

/** Reads everything the dashboard and the policy engine need from a vault, in two batches of calls. */
export async function readVault(client: Client, vault: Address): Promise<VaultSnapshot> {
  const c = { address: vault, abi: meterraVaultAbi } as const;
  const [owner, pendingOwner, frozen, balance, available, committed, policy, delay, dayOffset, openJobCount, jobCount, spentToday, remainingToday, markets, gpus, destinations, agents, block] =
    await Promise.all([
      client.readContract({ ...c, functionName: "owner" }),
      client.readContract({ ...c, functionName: "pendingOwner" }),
      client.readContract({ ...c, functionName: "frozen" }),
      client.readContract({ ...c, functionName: "balance" }),
      client.readContract({ ...c, functionName: "available" }),
      client.readContract({ ...c, functionName: "committed" }),
      client.readContract({ ...c, functionName: "policy" }),
      client.readContract({ ...c, functionName: "destinationDelay" }),
      client.readContract({ ...c, functionName: "dayOffset" }),
      client.readContract({ ...c, functionName: "openJobCount" }),
      client.readContract({ ...c, functionName: "jobCount" }),
      client.readContract({ ...c, functionName: "spentToday" }),
      client.readContract({ ...c, functionName: "remainingToday" }),
      client.readContract({ ...c, functionName: "marketplaceList" }),
      client.readContract({ ...c, functionName: "gpuList" }),
      client.readContract({ ...c, functionName: "destinationList" }),
      client.readContract({ ...c, functionName: "agentList" }),
      client.getBlock(),
    ]);
  const now = Number(block.timestamp);
  const [destinationDetails, agentDetails, funding] = await Promise.all([
    Promise.all(destinations.map((d) => client.readContract({ ...c, functionName: "destination", args: [d] }))),
    Promise.all(agents.map((a) => client.readContract({ ...c, functionName: "agent", args: [a] }))),
    readFunding(client, vault),
  ]);
  return {
    address: vault,
    owner,
    pendingOwner,
    frozen,
    balance,
    available,
    committed,
    policy: {
      maxGpuHourlyRate: policy.maxGpuHourlyRate,
      maxPerJob: policy.maxPerJob,
      dailyLimit: policy.dailyLimit,
      maxJobsPerAgent: Number(policy.maxJobsPerAgent),
    },
    destinationDelay: Number(delay),
    dayOffset: Number(dayOffset),
    openJobCount: Number(openJobCount),
    jobCount: Number(jobCount),
    spentToday,
    remainingToday,
    marketplaces: markets.map((id) => ({ id, slug: marketplaceFromId(id) ?? null })),
    gpus: gpus.map((id) => ({ id, key: gpuFromId(id)?.key ?? null })),
    destinations: destinations.map((address, i) => {
      const d = destinationDetails[i]!;
      return {
        address,
        marketplaceId: d.marketplace,
        marketplace: marketplaceFromId(d.marketplace) ?? null,
        activeAt: Number(d.activeAt),
        active: d.listed && now >= Number(d.activeAt),
      };
    }),
    agents: agents.map((address, i) => {
      const a = agentDetails[i]!;
      return { address, active: a.active, allowance: a.allowance, openJobs: Number(a.openJobs) };
    }),
    funding,
    backupRoom: funding.reduce((sum, f) => sum + f.room, 0n),
    readAt: now,
  };
}

/** Reads the vault's backup funding. Vaults made before backup funding existed have none. */
export async function readFunding(client: Client, vault: Address): Promise<VaultFundingSource[]> {
  let sources: readonly Address[];
  try {
    sources = await client.readContract({ address: vault, abi: meterraVaultAbi, functionName: "fundingSources" });
  } catch {
    return [];
  }
  return Promise.all(
    sources.map(async (address) => {
      const c = { address, abi: morphoFundingSourceAbi } as const;
      const safe = async <T>(p: Promise<T>, fallback: T): Promise<T> => p.catch(() => fallback);
      const [room, owed, reserved, isMorpho, isPriors] = await Promise.all([
        safe(client.readContract({ ...c, functionName: "room" }), 0n),
        safe(client.readContract({ ...c, functionName: "owed" }), 0n),
        safe(client.readContract({ ...c, functionName: "reserved" }), 0n),
        safe(client.readContract({ ...c, functionName: "MARKET_ID" }).then(() => true), false),
        safe(client.readContract({ address, abi: priorsFundingSourceAbi, functionName: "AGENT_ID" }).then(() => true), false),
      ]);
      return { address, kind: isMorpho ? ("morpho" as const) : isPriors ? ("priors" as const) : ("unknown" as const), room, owed, reserved };
    }),
  );
}

export async function readJob(client: Client, vault: Address, jobId: bigint): Promise<VaultJob> {
  const j = await client.readContract({ address: vault, abi: meterraVaultAbi, functionName: "job", args: [jobId] });
  return {
    id: jobId,
    agent: j.agent,
    destination: j.destination,
    marketplaceId: j.marketplace,
    marketplace: marketplaceFromId(j.marketplace) ?? null,
    gpuId: j.gpu,
    gpu: gpuFromId(j.gpu)?.key ?? null,
    gpuCount: Number(j.gpuCount),
    quoteRef: j.quoteRef,
    evidence: j.evidence,
    hourlyRate: j.hourlyRate,
    maxAmount: j.maxAmount,
    paid: j.paid,
    refunded: j.refunded,
    deliveredValue: j.deliveredValue,
    fee: j.fee,
    openedAt: Number(j.openedAt),
    closedAt: Number(j.closedAt),
    deliveredSeconds: Number(j.deliveredSeconds),
    status: JOB_STATUS[j.status] ?? "None",
  };
}

/** Newest jobs first. */
export async function readJobs(client: Client, vault: Address, options: { limit?: number; before?: bigint } = {}): Promise<VaultJob[]> {
  const count = options.before ?? (await client.readContract({ address: vault, abi: meterraVaultAbi, functionName: "jobCount" })) + 1n;
  const limit = BigInt(options.limit ?? 25);
  const ids: bigint[] = [];
  for (let id = count - 1n; id >= 1n && BigInt(ids.length) < limit; id--) ids.push(id);
  return Promise.all(ids.map((id) => readJob(client, vault, id)));
}

/** Converts a snapshot into the policy engine's view for one agent. */
export function policyStateFor(snapshot: VaultSnapshot, agent: Address | null): VaultPolicyState {
  const a = agent ? snapshot.agents.find((x) => x.address.toLowerCase() === agent.toLowerCase()) : undefined;
  return {
    frozen: snapshot.frozen,
    maxGpuHourlyRate: snapshot.policy.maxGpuHourlyRate,
    maxPerJob: snapshot.policy.maxPerJob,
    dailyLimit: snapshot.policy.dailyLimit,
    remainingToday: snapshot.remainingToday,
    maxJobsPerAgent: snapshot.policy.maxJobsPerAgent,
    openJobCount: snapshot.openJobCount,
    available: snapshot.available,
    backupRoom: snapshot.frozen ? 0n : snapshot.backupRoom,
    approvedMarketplaces: snapshot.marketplaces.map((m) => m.slug).filter((s): s is MarketplaceSlug => s !== null),
    approvedGpus: snapshot.gpus.map((g) => g.key).filter((k): k is string => k !== null),
    activeDestinations: snapshot.destinations
      .filter((d) => d.active && d.marketplace)
      .map((d) => ({ address: d.address, marketplace: d.marketplace! })),
    agent: a
      ? { address: a.address, active: a.active, allowance: a.allowance, openJobs: a.openJobs }
      : agent
        ? { address: agent, active: false, allowance: 0n, openJobs: 0 }
        : null,
  };
}

// ---------------------------------------------------------------------------------------------------
// Writes, for an agent key or the owner's wallet
// ---------------------------------------------------------------------------------------------------

type Wallet = WalletClient<Transport, Chain, Account>;

export interface OpenJobInput {
  marketplace: MarketplaceSlug;
  gpu: string;
  /** GPUs in the rental. Defaults to one; per-job compute counts as one. */
  gpuCount?: number;
  destination: Address;
  hourlyRate: bigint;
  maxAmount: bigint;
  quoteRef: Hex;
}

/** Opens a job and returns its id, read from the JobOpened event in the receipt. */
export async function openJob(wallet: Wallet, client: Client, vault: Address, input: OpenJobInput): Promise<{ jobId: bigint; txHash: Hex }> {
  const txHash = await wallet.writeContract({
    address: vault,
    abi: meterraVaultAbi,
    functionName: "openJob",
    args: [
      {
        marketplace: marketplaceId(input.marketplace),
        gpu: gpuId(input.gpu),
        gpuCount: Math.max(1, Math.round(input.gpuCount ?? 1)),
        destination: input.destination,
        hourlyRate: input.hourlyRate,
        maxAmount: input.maxAmount,
        quoteRef: input.quoteRef,
      },
    ],
  });
  const receipt = await client.waitForTransactionReceipt({ hash: txHash });
  if (receipt.status !== "success") throw new Error(`openJob reverted in ${txHash}`);
  const events = parseEventLogs({ abi: meterraVaultAbi, logs: receipt.logs, eventName: "JobOpened" });
  const jobId = events[0]?.args.jobId;
  if (jobId === undefined) throw new Error("JobOpened event not found");
  return { jobId, txHash };
}

async function send(wallet: Wallet, client: Client, request: Parameters<Wallet["writeContract"]>[0]): Promise<Hex> {
  const hash = await wallet.writeContract(request);
  const receipt = await client.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`Transaction reverted: ${hash}`);
  return hash;
}

export function payJob(wallet: Wallet, client: Client, vault: Address, jobId: bigint, amount: bigint): Promise<Hex> {
  return send(wallet, client, { address: vault, abi: meterraVaultAbi, functionName: "pay", args: [jobId, amount], chain: wallet.chain, account: wallet.account });
}

export function closeJob(wallet: Wallet, client: Client, vault: Address, jobId: bigint, deliveredSeconds: number, evidence: Hex): Promise<Hex> {
  return send(wallet, client, {
    address: vault,
    abi: meterraVaultAbi,
    functionName: "closeJob",
    args: [jobId, Math.max(0, Math.min(2 ** 32 - 1, Math.round(deliveredSeconds))), evidence],
    chain: wallet.chain,
    account: wallet.account,
  });
}

export function recordRefund(wallet: Wallet, client: Client, vault: Address, jobId: bigint, amount: bigint, ref: Hex): Promise<Hex> {
  return send(wallet, client, { address: vault, abi: meterraVaultAbi, functionName: "recordRefund", args: [jobId, amount, ref], chain: wallet.chain, account: wallet.account });
}

/** ERC-1271 accepts any signature bytes for a hash the vault approved; marketplaces still expect 65 bytes. */
export const VAULT_SIGNATURE_PLACEHOLDER: Hex = `0x${"00".repeat(65)}`;

/**
 * A Payer backed by a vault job. `transfer` pays the job's destination through `vault.pay`, and
 * refuses any other recipient before a transaction is sent. `signMessage` approves the message on
 * chain so the vault answers ERC-1271 checks for it.
 */
export function vaultPayer(wallet: Wallet, client: Client, vault: Address, job: { id: bigint; destination: Address }): Payer {
  return {
    address: vault,
    kind: "vault",
    async transfer(to: Address, amount: bigint): Promise<Hex> {
      if (to.toLowerCase() !== job.destination.toLowerCase()) {
        throw new Error(`Payment address ${to} is not this job's approved destination ${job.destination}.`);
      }
      return payJob(wallet, client, vault, job.id, amount);
    },
    async signMessage(message: string): Promise<Hex> {
      await send(wallet, client, {
        address: vault,
        abi: meterraVaultAbi,
        functionName: "approveMessage",
        args: [toHex(message)],
        chain: wallet.chain,
        account: wallet.account,
      });
      return VAULT_SIGNATURE_PLACEHOLDER;
    },
  };
}

/** A Payer for an ordinary wallet that can sign x402 authorizations. Its USDG is outside vault limits. */
export function walletPayer(wallet: Wallet, usdg: Address, client: Client): Payer {
  const erc20 = [
    { type: "function", name: "transfer", stateMutability: "nonpayable", inputs: [{ name: "to", type: "address" }, { name: "amount", type: "uint256" }], outputs: [{ type: "bool" }] },
  ] as const;
  return {
    address: wallet.account.address,
    kind: "wallet",
    transfer: (to, amount) => send(wallet, client, { address: usdg, abi: erc20, functionName: "transfer", args: [to, amount], chain: wallet.chain, account: wallet.account }),
    signMessage: (message) => wallet.signMessage({ account: wallet.account, message }),
    signTypedData: (typedData) => wallet.signTypedData({ account: wallet.account, ...(typedData as Parameters<Wallet["signTypedData"]>[0]) }),
  };
}

export async function vaultsOf(client: Client, factory: Address, owner: Address): Promise<readonly Address[]> {
  return client.readContract({ address: factory, abi: meterraFactoryAbi, functionName: "vaultsOf", args: [owner] });
}
