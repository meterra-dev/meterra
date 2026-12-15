/**
 * Tools for whoever runs Meterra itself: deploying the factory, verifying its source, and settling closed
 * jobs. None of this is needed by an agent or a vault owner.
 */
import { readFileSync } from "node:fs";
import { encodeAbiParameters, formatEther, getAddress, parseAbiParameters, type Address, type Hex, type PublicClient, type WalletClient } from "viem";
import {
  DEFAULT_SETTLE_AFTER_SECONDS,
  fromUnits,
  meterraFactoryAbi,
  meterraFundingFactoryAbi,
  readFunding,
  meterraVaultAbi,
  planSettlement,
  readJob,
  type SettlementPlan,
} from "@meterra/core";
import { meterraFactoryBytecode, meterraFundingFactoryBytecode } from "@meterra/core/bytecode";

/** The exact compiler settings the factory was built with, as published for source verification. */
export const COMPILER_VERSION = "v0.8.28+commit.7893614a";
export const FACTORY_CONTRACT_NAME = "src/MeterraFactory.sol:MeterraFactory";
export const FUNDING_FACTORY_CONTRACT_NAME = "src/funding/MeterraFundingFactory.sol:MeterraFundingFactory";
const SETTLED = 3;

type Log = (line: string) => void;

export interface DeployInput {
  usdg: Address;
  admin: Address;
  settler: Address;
  feeCollector: Address;
  feeBps: number;
}

export function constructorArgs(input: DeployInput): Hex {
  return encodeAbiParameters(parseAbiParameters("address, address, address, address, uint16"), [
    input.usdg,
    input.admin,
    input.settler,
    input.feeCollector,
    input.feeBps,
  ]);
}

/** Checks everything that can be checked before spending gas. Throws with a plain reason on any problem. */
export async function preflightDeploy(client: PublicClient, deployer: Address, input: DeployInput) {
  if (!Number.isInteger(input.feeBps) || input.feeBps < 0 || input.feeBps > 100) throw new Error("The fee must be a whole number of basis points from 0 to 100 (100 is 1%).");
  for (const [name, a] of [["Admin", input.admin], ["Fee collector", input.feeCollector], ["Settler", input.settler]] as const) {
    if (/^0x0{40}$/i.test(a)) throw new Error(`${name} cannot be the zero address.`);
  }
  const code = await client.getCode({ address: input.usdg });
  if (!code || code === "0x") throw new Error(`There is no USDG contract at ${input.usdg} on this network. Check METERRA_NETWORK and METERRA_RPC_URL.`);
  const gas = await client.estimateGas({ account: deployer, data: (meterraFactoryBytecode + constructorArgs(input).slice(2)) as Hex });
  const gasPrice = await client.getGasPrice();
  const cost = (gas * gasPrice * 13n) / 10n;
  const balance = await client.getBalance({ address: deployer });
  if (balance < cost) {
    throw new Error(`The deploying wallet ${deployer} has ${formatEther(balance)} ETH and needs about ${formatEther(cost)} ETH for gas. Send it a little ETH on Robinhood Chain and run this again.`);
  }
  return { gas, cost, balance };
}

export async function deployFactory(wallet: WalletClient, client: PublicClient, input: DeployInput, log: Log = () => {}) {
  const account = wallet.account!;
  const hash = await wallet.deployContract({
    abi: meterraFactoryAbi,
    bytecode: meterraFactoryBytecode,
    args: [input.usdg, input.admin, input.settler, input.feeCollector, input.feeBps],
    account,
    chain: wallet.chain,
  });
  log(`Sent the deploy transaction ${hash}. Waiting for it to be included...`);
  const receipt = await client.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success" || !receipt.contractAddress) throw new Error(`The deploy transaction failed: ${hash}`);
  const factory = getAddress(receipt.contractAddress);

  // Read every setting back from the chain rather than trusting the input.
  const read = <T>(functionName: "usdg" | "admin" | "settler" | "feeCollector" | "feeBps") =>
    client.readContract({ address: factory, abi: meterraFactoryAbi, functionName }) as Promise<T>;
  const onChain = {
    usdg: getAddress(await read<Address>("usdg")),
    admin: getAddress(await read<Address>("admin")),
    settler: getAddress(await read<Address>("settler")),
    feeCollector: getAddress(await read<Address>("feeCollector")),
    feeBps: Number(await read<number>("feeBps")),
  };
  const expected = { ...input, usdg: getAddress(input.usdg), admin: getAddress(input.admin), settler: getAddress(input.settler), feeCollector: getAddress(input.feeCollector) };
  for (const k of Object.keys(expected) as (keyof DeployInput)[]) {
    if (onChain[k] !== expected[k]) throw new Error(`The deployed factory reports ${k} = ${onChain[k]}, expected ${expected[k]}.`);
  }
  return { factory, txHash: hash, block: receipt.blockNumber, settings: onChain };
}

export interface FundingDeployInput {
  morpho: Address;
  priorsPool: Address;
  priorsSeatVault: Address;
}

export function fundingConstructorArgs(input: FundingDeployInput): Hex {
  return encodeAbiParameters(parseAbiParameters("address, address, address"), [input.morpho, input.priorsPool, input.priorsSeatVault]);
}

/** Deploys the backup-funding factory, which vault owners use to create Morpho and Priors sources. */
export async function deployFundingFactory(wallet: WalletClient, client: PublicClient, input: FundingDeployInput, log: Log = () => {}) {
  for (const [name, address] of Object.entries(input)) {
    const code = await client.getCode({ address: address as Address });
    if (!code || code === "0x") throw new Error(`There is no contract at the ${name} address ${address} on this chain.`);
  }
  const hash = await wallet.deployContract({
    abi: meterraFundingFactoryAbi,
    bytecode: meterraFundingFactoryBytecode,
    args: [input.morpho, input.priorsPool, input.priorsSeatVault],
    account: wallet.account!,
    chain: wallet.chain,
  });
  log(`Sent the funding factory deploy transaction ${hash}. Waiting for it to be included...`);
  const receipt = await client.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success" || !receipt.contractAddress) throw new Error(`The deploy transaction failed: ${hash}`);
  const fundingFactory = getAddress(receipt.contractAddress);
  const read = (functionName: "MORPHO" | "PRIORS_POOL" | "PRIORS_SEAT_VAULT") =>
    client.readContract({ address: fundingFactory, abi: meterraFundingFactoryAbi, functionName }) as Promise<Address>;
  const onChain = { morpho: getAddress(await read("MORPHO")), priorsPool: getAddress(await read("PRIORS_POOL")), priorsSeatVault: getAddress(await read("PRIORS_SEAT_VAULT")) };
  for (const k of Object.keys(onChain) as (keyof FundingDeployInput)[]) {
    if (onChain[k] !== getAddress(input[k])) throw new Error(`The funding factory reports ${k} = ${onChain[k]}, expected ${input[k]}.`);
  }
  return { fundingFactory, txHash: hash, block: receipt.blockNumber, settings: onChain };
}

export function verificationInput(): string {
  return readFileSync(new URL("../verify/MeterraFactory.input.json", import.meta.url), "utf8");
}

/**
 * Publishes the factory's source on a Blockscout explorer through its Etherscan-compatible API, then
 * waits for the result. Returns a plain-language outcome; it never throws for an explorer problem.
 */
export async function verifyOnBlockscout(options: {
  explorer: string;
  address: Address;
  constructorArgs: Hex;
  /** Defaults to the vault factory. */
  contractName?: string;
  fetch?: typeof fetch;
  pollMs?: number;
  attempts?: number;
}): Promise<{ ok: boolean; message: string }> {
  const f = options.fetch ?? fetch;
  const api = `${options.explorer.replace(/\/$/, "")}/api`;
  try {
    const body = new URLSearchParams({
      module: "contract",
      action: "verifysourcecode",
      codeformat: "solidity-standard-json-input",
      contractaddress: options.address,
      contractname: options.contractName ?? FACTORY_CONTRACT_NAME,
      compilerversion: COMPILER_VERSION,
      sourceCode: verificationInput(),
      constructorArguements: options.constructorArgs.slice(2),
      licenseType: "mit",
    });
    const res = await f(api, { method: "POST", body, headers: { "content-type": "application/x-www-form-urlencoded" } });
    const sent = (await res.json().catch(() => ({}))) as { status?: string; result?: string; message?: string };
    if (/already verified/i.test(`${sent.result} ${sent.message}`)) return { ok: true, message: "The source was already verified." };
    if (sent.status !== "1" || !sent.result) return { ok: false, message: `The explorer did not accept the source: ${sent.result ?? sent.message ?? res.status}` };
    const guid = sent.result;
    for (let i = 0; i < (options.attempts ?? 20); i++) {
      await new Promise((r) => setTimeout(r, options.pollMs ?? 3000));
      const s = await f(`${api}?module=contract&action=checkverifystatus&guid=${encodeURIComponent(guid)}`);
      const st = (await s.json().catch(() => ({}))) as { status?: string; result?: string };
      if (st.status === "1" || /pass|verified/i.test(st.result ?? "")) return { ok: true, message: "Source verified on the explorer." };
      if (/fail/i.test(st.result ?? "")) return { ok: false, message: `Verification failed: ${st.result}` };
    }
    return { ok: false, message: "The explorer is still checking. It usually finishes within a few minutes; look at the contract page later." };
  } catch (error) {
    return { ok: false, message: `Could not reach the explorer: ${(error as Error).message}` };
  }
}

export interface SettleSummary {
  vaults: number;
  scanned: number;
  settled: { vault: Address; plan: Extract<SettlementPlan, { action: "settle" }>; txHash?: Hex }[];
  waiting: number;
  failed: { vault: Address; jobId: bigint; error: string }[];
  feesTaken: bigint;
  /** Vaults whose backup funding was paid back (or would be, in a dry run). */
  repaid: { vault: Address; owed: bigint; txHash?: Hex }[];
  repayFailed: { vault: Address; error: string }[];
}

/**
 * Settles every closed job that has waited long enough, across all vaults the factory created.
 * With `dryRun`, reports what it would do and sends nothing.
 */
export async function settleAll(options: {
  client: PublicClient;
  wallet?: WalletClient;
  factory: Address;
  nowSeconds?: number;
  settleAfterSeconds?: number;
  max?: number;
  dryRun?: boolean;
  log?: Log;
}): Promise<SettleSummary> {
  const { client, wallet, factory } = options;
  const log = options.log ?? (() => {});
  const dryRun = options.dryRun ?? false;
  const max = options.max ?? 50;
  const after = options.settleAfterSeconds ?? DEFAULT_SETTLE_AFTER_SECONDS;
  const now = options.nowSeconds ?? Number((await client.getBlock()).timestamp);

  const settler = getAddress((await client.readContract({ address: factory, abi: meterraFactoryAbi, functionName: "settler" })) as Address);
  const feeBps = Number(await client.readContract({ address: factory, abi: meterraFactoryAbi, functionName: "feeBps" }));
  if (!dryRun) {
    if (!wallet?.account) throw new Error("Settling needs the settler's key. Set METERRA_SETTLER_KEY, or pass --dry-run to only report.");
    if (getAddress(wallet.account.address) !== settler) {
      throw new Error(`This key is ${wallet.account.address}, but the factory's settler is ${settler}. Only the settler can settle jobs.`);
    }
  }

  const count = Number(await client.readContract({ address: factory, abi: meterraFactoryAbi, functionName: "vaultCount" }));
  const summary: SettleSummary = { vaults: count, scanned: 0, settled: [], waiting: 0, failed: [], feesTaken: 0n, repaid: [], repayFailed: [] };
  for (let i = 0; i < count; i++) {
    const vault = getAddress((await client.readContract({ address: factory, abi: meterraFactoryAbi, functionName: "vaultAt", args: [BigInt(i)] })) as Address);
    const jobs = Number(await client.readContract({ address: vault, abi: meterraVaultAbi, functionName: "jobCount" }));
    for (let id = 1; id <= jobs; id++) {
      if (summary.settled.length >= max) break;
      summary.scanned++;
      const job = await readJob(client as never, vault, BigInt(id));
      const plan = planSettlement(job, now, feeBps, after);
      if (plan.action === "skip") {
        if (plan.reason.startsWith("waiting")) summary.waiting++;
        continue;
      }
      const line = `${vault} job ${id}: delivered ${fromUnits(plan.deliveredValue)} USDG, fee ${fromUnits(plan.fee)} (${plan.reason})`;
      if (dryRun) {
        log(`Would settle ${line}`);
        summary.settled.push({ vault, plan });
        summary.feesTaken += plan.fee;
        continue;
      }
      try {
        const hash = await wallet!.writeContract({
          address: vault,
          abi: meterraVaultAbi,
          functionName: "settleJob",
          args: [BigInt(id), SETTLED, plan.deliveredValue, `0x${"0".repeat(64)}`],
          account: wallet!.account!,
          chain: wallet!.chain,
        });
        const receipt = await client.waitForTransactionReceipt({ hash });
        if (receipt.status !== "success") throw new Error(`transaction ${hash} reverted`);
        const after = await readJob(client as never, vault, BigInt(id));
        summary.settled.push({ vault, plan, txHash: hash });
        summary.feesTaken += after.fee;
        log(`Settled ${line}, fee taken ${fromUnits(after.fee)}, tx ${hash}`);
      } catch (error) {
        summary.failed.push({ vault, jobId: BigInt(id), error: (error as Error).message.split("\n")[0]! });
        log(`Could not settle ${vault} job ${id}: ${(error as Error).message.split("\n")[0]}`);
      }
    }
    await repayFunding(vault);
  }
  return summary;

  /** Pays back what the vault's backup funding wants now, once its jobs are settled. Anyone may do this. */
  async function repayFunding(vault: Address) {
    const sources = await readFunding(client as never, vault);
    const owed = sources.reduce((sum, f) => sum + f.owed, 0n);
    if (owed === 0n) return;
    if (dryRun) {
      log(`Would pay back ${fromUnits(owed)} USDG of backup funding for ${vault}`);
      summary.repaid.push({ vault, owed });
      return;
    }
    try {
      const hash = await wallet!.writeContract({
        address: vault,
        abi: meterraVaultAbi,
        functionName: "settleFunding",
        account: wallet!.account!,
        chain: wallet!.chain,
      });
      const receipt = await client.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") throw new Error(`transaction ${hash} reverted`);
      summary.repaid.push({ vault, owed, txHash: hash });
      log(`Paid back backup funding for ${vault} (owed ${fromUnits(owed)} USDG), tx ${hash}`);
    } catch (error) {
      summary.repayFailed.push({ vault, error: (error as Error).message.split("\n")[0]! });
      log(`Could not pay back backup funding for ${vault}: ${(error as Error).message.split("\n")[0]}`);
    }
  }
}
