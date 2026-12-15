import {
  createPublicClient,
  createWalletClient,
  http,
  keccak256,
  toBytes,
  zeroHash,
  type Account,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
  type Transport,
  type WalletClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  Aggregator,
  DASHBOARD_URL,
  MARKETPLACES,
  PER_JOB_GPU,
  TensorGridConnector,
  Transaction,
  USDG_ADDRESS,
  UnsupportedOperationError,
  approvalLink,
  buildReceipt,
  checkPurchase,
  closeJob,
  createConnectors,
  dashboardLink,
  estimateCost,
  feeFor,
  formatUsdg,
  isMarketplaceSlug,
  openJob,
  payJob,
  payerKeyFor,
  policyStateFor,
  readJob,
  readJobs,
  readVault,
  receiptHash,
  reconcile,
  robinhoodChain,
  robinhoodTestnet,
  spendableNow,
  vaultPayer,
  verifyReceipt,
  walletPayer,
  type ApprovalRequest,
  type Connector,
  type ExecutionStatus,
  type FetchLike,
  type JobSpec,
  type MarketplaceSlug,
  type Offer,
  type Payer,
  type Quote,
  type QuoteRequest,
  type TxState,
  type VaultPolicyState,
  type VaultSnapshot,
} from "@meterra/core";
import type { MeterraConfig } from "./config";
import type { LocalState } from "./local";
import { MemoryStore, redact, type PaymentRoute, type TransactionStore, type TxRecord } from "./store";
import { usdg } from "./format";

/** An error the agent can act on: `code` is stable, `hint` says what to do next. */
export class ServiceError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly hint?: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "ServiceError";
  }
}

type Wallet = WalletClient<Transport, Chain, Account>;

export interface ServiceOptions extends Partial<MeterraConfig> {
  /** Hosted mode serves read tools only; spending always runs where the agent's key lives. */
  hosted?: boolean;
  store?: TransactionStore;
  fetch?: FetchLike;
  connectors?: Connector[];
  publicClient?: PublicClient<Transport, Chain>;
  agentWallet?: Wallet;
  payerWallet?: Wallet;
  /** Keys the agent keeps on its own machine: the TensorGrid key it made and an SSH key. */
  local?: LocalState;
}

export interface QuoteInput {
  gpu?: string;
  maxHourlyUsdg?: bigint;
  minVramGb?: number;
  gpuCount?: number;
  marketplaces?: MarketplaceSlug[];
  durationMinutes?: number;
  rentableOnly?: boolean;
  limit?: number;
  /** Hosted mode: check eligibility against this vault and agent. */
  vault?: Address;
  agent?: Address;
}

export interface RentInput {
  offerId: string;
  durationMinutes: number;
  sshPublicKey?: string;
  dockerImage?: string;
  maxTotalUsdg?: bigint;
}

export interface RunJobInput {
  marketplace: MarketplaceSlug;
  kind: JobSpec["kind"];
  model: string;
  prompt?: string;
  texts?: string[];
  params?: Record<string, unknown>;
  maxPriceUsdg: bigint;
}

const SPEND_HINT = "Spending runs on the agent's own computer. Install Meterra there with the command on your dashboard: https://www.meterra.site/app";

export class MeterraService {
  readonly chain: Chain;
  readonly client: PublicClient<Transport, Chain>;
  readonly aggregator: Aggregator;
  readonly hosted: boolean;
  readonly vaultAddress: Address | undefined;
  private readonly agentWallet: Wallet | undefined;
  private readonly payerWallet: Wallet | undefined;
  private readonly store: TransactionStore;
  private readonly defaultSshKey: string | undefined;
  private readonly tensorgrid: TensorGridConnector | undefined;
  private hasTensorgridKey: boolean;
  private readonly hasIdlexKey: boolean;
  private readonly local: LocalState | undefined;
  private readonly dashboardUrl: string;

  constructor(options: ServiceOptions = {}) {
    this.chain = options.network === "testnet" ? robinhoodTestnet : robinhoodChain;
    const transport = http(options.rpcUrl);
    this.client = options.publicClient ?? (createPublicClient({ chain: this.chain, transport }) as PublicClient<Transport, Chain>);
    const connectors =
      options.connectors ??
      createConnectors({
        tensorgrid: { apiKey: options.tensorgridApiKey, fetch: options.fetch },
        latens: { fetch: options.fetch },
        idlex: { apiKey: options.idlexApiKey, fetch: options.fetch },
      });
    this.aggregator = new Aggregator(connectors);
    this.tensorgrid = connectors.find((c): c is TensorGridConnector => c instanceof TensorGridConnector);
    this.hasTensorgridKey = !!options.tensorgridApiKey;
    this.local = options.local;
    this.dashboardUrl = options.dashboardUrl ?? DASHBOARD_URL;
    // A key the agent made on an earlier run is reused, so TensorGrid needs no setup step.
    const savedTensorgridKey = !this.hasTensorgridKey ? this.local?.tensorgridKey() : undefined;
    if (savedTensorgridKey && this.tensorgrid) {
      this.tensorgrid.setApiKey(savedTensorgridKey);
      this.hasTensorgridKey = true;
    }
    this.hasIdlexKey = !!options.idlexApiKey;
    this.hosted = options.hosted ?? false;
    this.vaultAddress = options.vault;
    this.agentWallet =
      options.agentWallet ??
      (options.agentKey ? createWalletClient({ chain: this.chain, transport, account: privateKeyToAccount(options.agentKey) }) : undefined);
    // Without its own payer key, the agent uses a payment wallet derived from its agent key. It holds
    // nothing until the owner approves it and the vault sends it a job's exact price.
    const payerKey = options.payerKey ?? (options.agentKey ? payerKeyFor(options.agentKey) : undefined);
    this.payerWallet =
      options.payerWallet ??
      (payerKey ? createWalletClient({ chain: this.chain, transport, account: privateKeyToAccount(payerKey) }) : undefined);
    this.store = options.store ?? new MemoryStore();
    this.defaultSshKey = options.sshPublicKey;
  }

  /** What this instance can do, for the `vault` tool and `meterra doctor`. */
  get mode(): "hosted" | "read_only" | "spend" {
    if (this.hosted) return "hosted";
    return this.vaultAddress && this.agentWallet ? "spend" : "read_only";
  }

  get agentAddress(): Address | undefined {
    return this.agentWallet?.account.address;
  }

  private requireSpend(): { vault: Address; wallet: Wallet } {
    if (this.hosted) throw new ServiceError("This hosted endpoint cannot spend.", "local_only", SPEND_HINT);
    if (!this.vaultAddress) throw new ServiceError("No vault is configured.", "no_vault", "Set METERRA_VAULT to your vault address.");
    if (!this.agentWallet) throw new ServiceError("No agent key is configured.", "no_agent_key", "Set METERRA_AGENT_KEY to the private key of the agent address the owner added to the vault.");
    return { vault: this.vaultAddress, wallet: this.agentWallet };
  }

  private async policyFor(vault: Address | undefined, agent: Address | undefined): Promise<{ snapshot: VaultSnapshot; state: VaultPolicyState } | null> {
    if (!vault) return null;
    const snapshot = await readVault(this.client, vault);
    return { snapshot, state: policyStateFor(snapshot, agent ?? null) };
  }

  // ------------------------------------------------------------------------------------------------
  // gpu_quote
  // ------------------------------------------------------------------------------------------------

  async quote(input: QuoteInput = {}) {
    const minutes = Math.max(1, Math.round(input.durationMinutes ?? 60));
    const vault = input.vault ?? this.vaultAddress;
    const agent = input.agent ?? this.agentAddress;
    const [result, policy] = await Promise.all([
      this.aggregator.getOffers({
        gpu: input.gpu,
        maxHourlyRate: input.maxHourlyUsdg,
        minVramGb: input.minVramGb,
        gpuCount: input.gpuCount,
        marketplaces: input.marketplaces,
        rentableOnly: input.rentableOnly ?? false,
        limit: Math.min(Math.max(input.limit ?? 10, 1), 50),
      }),
      this.policyFor(vault, agent).catch(() => null),
    ]);
    return {
      duration_minutes: minutes,
      offers: result.offers.map((o) => this.offerView(o, minutes, policy?.state ?? null)),
      sources: result.sources,
      budget: policy ? budgetView(policy.state) : null,
      fetched_at: result.fetchedAt,
      note:
        "Prices are what the marketplace charges the buyer, in USDG. estimated_total uses each marketplace's own billing rule. Meterra's fee is 1% of compute actually delivered, charged at settlement.",
    };
  }

  private offerView(o: Offer, minutes: number, state: VaultPolicyState | null) {
    const { billedMinutes, cost } = estimateCost(o, minutes);
    const check = state ? checkPurchase(state, { marketplace: o.marketplace, gpu: o.gpu.key, gpuCount: o.gpuCount, hourlyRate: o.hourlyRate, amount: cost }) : null;
    return {
      offer_id: o.id,
      marketplace: o.marketplace,
      gpu: o.gpu.key,
      gpu_label: o.gpuLabel,
      gpu_count: o.gpuCount,
      vram_gb: o.vramGb,
      hourly_usdg: usdg(o.hourlyRate),
      per_gpu_hour_usdg: usdg(o.hourlyRatePerGpu),
      billing: o.billing,
      billed_minutes: billedMinutes,
      estimated_total_usdg: usdg(cost),
      estimated_meterra_fee_usdg: usdg(feeFor(cost)),
      availability: o.availability,
      rentable: o.rentable,
      not_rentable_reason: o.notRentableReason,
      location: o.location,
      provider: o.provider,
      startup_minutes: o.startupMinutes,
      min_duration_minutes: o.minDurationMinutes,
      max_duration_minutes: o.maxDurationMinutes,
      workload: o.workloadTypes,
      payment: o.paymentModels,
      refund_terms: o.refundTerms,
      within_policy: check ? check.allowed : null,
      blocked_by: check ? check.violations.map((v) => v.message) : [],
    };
  }

  // ------------------------------------------------------------------------------------------------
  // vault
  // ------------------------------------------------------------------------------------------------

  async vault(input: { vault?: Address; agent?: Address } = {}) {
    const vault = input.vault ?? this.vaultAddress;
    if (!vault) throw new ServiceError("No vault given.", "no_vault", "Pass a vault address, or run meterra setup 0xYourVault.");
    const agent = input.agent ?? this.agentAddress;
    const s = await readVault(this.client, vault);
    const state = policyStateFor(s, agent ?? null);
    return {
      vault,
      owner: s.owner,
      frozen: s.frozen,
      mode: this.mode,
      balance_usdg: usdg(s.balance),
      available_usdg: usdg(s.available),
      committed_usdg: usdg(s.committed),
      backup_funding: s.funding.length
        ? {
            note: "When a job needs more than the vault holds, the vault borrows the difference from these sources and pays it back from refunds and deposits.",
            room_usdg: usdg(s.backupRoom),
            sources: s.funding.map((f) => ({ address: f.address, kind: f.kind, room_usdg: usdg(f.room), owed_now_usdg: usdg(f.owed), held_back_usdg: usdg(f.reserved) })),
          }
        : null,
      policy: {
        max_gpu_hourly_usdg: usdg(s.policy.maxGpuHourlyRate),
        max_per_job_usdg: usdg(s.policy.maxPerJob),
        daily_limit_usdg: usdg(s.policy.dailyLimit),
        max_jobs_per_agent: s.policy.maxJobsPerAgent,
        destination_delay_hours: s.destinationDelay / 3600,
        day_offset_hours: s.dayOffset / 3600,
      },
      today: { committed_usdg: usdg(s.spentToday), remaining_usdg: usdg(s.remainingToday) },
      open_jobs: s.openJobCount,
      approved_marketplaces: s.marketplaces.map((m) => m.slug ?? m.id),
      approved_gpus: s.gpus.map((g) => g.key ?? g.id),
      destinations: s.destinations.map((d) => ({
        address: d.address,
        marketplace: d.marketplace ?? d.marketplaceId,
        active: d.active,
        active_from: new Date(d.activeAt * 1000).toISOString(),
      })),
      agents: s.agents.map((a) => ({ address: a.address, active: a.active, allowance_usdg: usdg(a.allowance), open_jobs: a.openJobs })),
      job_count: s.jobCount,
      pending_owner: s.pendingOwner === "0x0000000000000000000000000000000000000000" ? null : s.pendingOwner,
      read_at: new Date(s.readAt * 1000).toISOString(),
      dashboard_url: dashboardLink(vault, { base: this.dashboardUrl }),
      agent: agent
        ? {
            address: agent,
            active: state.agent?.active ?? false,
            allowance_usdg: usdg(state.agent?.allowance ?? 0n),
            can_spend_now_usdg: usdg(spendableNow(state)),
          }
        : null,
    };
  }

  // ------------------------------------------------------------------------------------------------
  // gpu_rent
  // ------------------------------------------------------------------------------------------------

  async rent(input: RentInput) {
    const { vault, wallet } = this.requireSpend();
    const slug = input.offerId.split(":")[0] ?? "";
    if (!isMarketplaceSlug(slug)) throw new ServiceError(`Unknown offer id ${input.offerId}.`, "bad_offer", "Use an offer_id from gpu_quote.");
    const connector = this.aggregator.connector(slug);
    if (connector.capabilities.rental === "unsupported") {
      throw new ServiceError(`${MARKETPLACES[slug].name} does not rent machines.`, "unsupported", "Use run_job for this marketplace.");
    }
    const offers = await connector.getOffers({ limit: 200 });
    const offer = offers.find((o) => o.id === input.offerId);
    if (!offer) throw new ServiceError("That offer is no longer listed.", "offer_gone", "Run gpu_quote again and pick a current offer.");
    if (!offer.rentable) throw new ServiceError(`That offer cannot be rented: ${offer.notRentableReason ?? "unavailable"}.`, "not_rentable");
    const minutes = Math.round(input.durationMinutes);
    if (minutes < offer.minDurationMinutes) {
      throw new ServiceError(`The shortest rental for this offer is ${offer.minDurationMinutes} minutes.`, "too_short");
    }
    if (offer.maxDurationMinutes !== null && minutes > offer.maxDurationMinutes) {
      throw new ServiceError(`The longest rental this offer allows right now is ${offer.maxDurationMinutes} minutes.`, "too_long");
    }
    let ssh = input.sshPublicKey ?? this.defaultSshKey;
    let sshKeyFile: string | null = null;
    if (offer.workloadTypes.includes("ssh") && !ssh && this.local) {
      const key = this.local.sshKey();
      ssh = key.publicKey;
      sshKeyFile = key.privateKeyPath;
    }
    if (offer.workloadTypes.includes("ssh") && !ssh) {
      throw new ServiceError("This rental needs an SSH public key.", "ssh_key_required", "Pass ssh_public_key, or set METERRA_SSH_PUBLIC_KEY.");
    }

    const snapshot = await readVault(this.client, vault);
    const route = await this.rentalRoute(slug, snapshot, vault, wallet);
    const request: QuoteRequest = { offer, durationMinutes: minutes, payer: route.payer, sshPublicKey: ssh, dockerImage: input.dockerImage };
    const tx = new Transaction();
    const record = this.newRecord({ kind: "rental", marketplace: slug, vault, agent: wallet.account.address, route: route.route, offerId: offer.id, gpu: offer.gpu.key, model: null });

    const { quote, destination, jobId } = await this.beforeFunding(record, tx, async () => {
      const quote = await connector.getQuote(request);
      this.advance(record, tx, "QUOTED");
      record.quote = quoteView(quote);
      if (input.maxTotalUsdg !== undefined && quote.total > input.maxTotalUsdg) {
        this.fail(record, tx, `The quote is ${formatUsdg(quote.total)}, above your ${formatUsdg(input.maxTotalUsdg)} limit.`, "CANCELLED");
        throw new ServiceError(record.error!, "over_limit");
      }
      const destination = await this.rentalDestination(slug, route.route, quote);
      record.destination = destination;
      // Check the stricter of the listed and the quoted hourly price, so a quote that disagrees with
      // its own listing can never slip an offer past the owner's hourly limit.
      const hourlyRate = quote.hourlyRate > offer.hourlyRate ? quote.hourlyRate : offer.hourlyRate;
      this.requirePolicy(record, tx, snapshot, { marketplace: slug, gpu: offer.gpu.key, gpuCount: offer.gpuCount, hourlyRate, amount: quote.total, destination });
      const { jobId } = await openJob(wallet, this.client, vault, {
        marketplace: slug,
        gpu: offer.gpu.key,
        gpuCount: offer.gpuCount,
        destination,
        hourlyRate,
        maxAmount: quote.total,
        quoteRef: keccak256(toBytes(`${slug}:${quote.nativeQuoteId ?? offer.id}:${record.createdAt}`)),
      });
      return { quote, destination, jobId };
    });
    record.jobId = jobId.toString();
    record.committed = quote.total.toString();
    this.advance(record, tx, "FUNDED");

    try {
      this.advance(record, tx, "PAYMENT_INITIATED");
      let payer: Payer;
      if (route.route === "x402_relay") {
        const hash = await payJob(wallet, this.client, vault, jobId, quote.total);
        this.logPayment(record, hash, quote.total, destination, "x402_relay");
        payer = walletPayer(this.payerWallet!, USDG_ADDRESS[this.chain.id]!, this.client);
      } else {
        payer = this.recordingPayer(record, vaultPayer(wallet, this.client, vault, { id: jobId, destination }), route.route);
      }
      const handle = await connector.createRental(quote, request, payer);
      record.handle = handle;
      this.advance(record, tx, "ACTIVE", `${MARKETPLACES[slug].name} rental ${handle.nativeId}`);
      return {
        transaction: this.publicRecord(record),
        ...(sshKeyFile ? { ssh_private_key_file: sshKeyFile } : {}),
        next: `Call gpu_status to get connection details${sshKeyFile ? ` and connect with ssh -i "${sshKeyFile}"` : ""}, and gpu_stop when the work is done so unused funds return to the vault.`,
      };
    } catch (error) {
      await this.releaseAfterFailure(record, tx, error);
      throw error;
    }
  }

  /** Decides how a rental is paid, before any money moves. */
  private async rentalRoute(slug: MarketplaceSlug, snapshot: VaultSnapshot, vault: Address, wallet: Wallet): Promise<{ route: PaymentRoute; payer: Address }> {
    if (slug === "tensorgrid") {
      if (!this.hasTensorgridKey && this.local) await this.ensureTensorgridKey(vault, wallet);
      if (this.hasTensorgridKey) return { route: "credits", payer: snapshot.address };
      const payer = this.activePayerDestination(snapshot, slug);
      if (payer) return { route: "x402_relay", payer };
      throw new ServiceError(
        "TensorGrid needs either an account key or a payer wallet.",
        "route_unavailable",
        "Run `meterra tensorgrid-key` to sign the vault in to TensorGrid and create a key, or set METERRA_PAYER_KEY to a wallet the owner approved as a TensorGrid destination.",
      );
    }
    if (slug === "latens") return { route: "vault_transfer", payer: snapshot.address };
    throw new ServiceError(
      "idlex bookings are paid from a Compute Pass held by a signing key, which a vault cannot top up yet.",
      "unsupported",
      "Use run_job for idlex instead; per-job payments work through a payer wallet.",
    );
  }

  private async rentalDestination(slug: MarketplaceSlug, route: PaymentRoute, quote: Quote): Promise<Address> {
    if (route === "x402_relay") return this.payerWallet!.account.address;
    if (slug === "tensorgrid") {
      const account = await this.tensorgrid!.getAccount();
      if (!account.depositPayTo) throw new ServiceError("TensorGrid did not return a deposit address.", "marketplace_error");
      return account.depositPayTo;
    }
    if (!quote.payTo) throw new ServiceError("The marketplace did not say where to pay.", "marketplace_error");
    return quote.payTo;
  }

  private activePayerDestination(snapshot: VaultSnapshot, slug: MarketplaceSlug): Address | null {
    if (!this.payerWallet) return null;
    const addr = this.payerWallet.account.address.toLowerCase();
    const d = snapshot.destinations.find((x) => x.address.toLowerCase() === addr && x.marketplace === slug && x.active);
    return d ? d.address : null;
  }

  // ------------------------------------------------------------------------------------------------
  // run_job
  // ------------------------------------------------------------------------------------------------

  async runJob(input: RunJobInput) {
    const { vault, wallet } = this.requireSpend();
    const connector = this.aggregator.connector(input.marketplace);
    if (connector.capabilities.job === "unsupported" || !connector.priceJob) {
      throw new ServiceError(`${MARKETPLACES[input.marketplace].name} does not run jobs.`, "unsupported", "Use gpu_rent for this marketplace.");
    }
    const spec: JobSpec = { kind: input.kind, model: input.model, prompt: input.prompt, texts: input.texts, params: input.params, maxPrice: input.maxPriceUsdg };
    const snapshot = await readVault(this.client, vault);
    const useCredits = (input.marketplace === "idlex" && this.hasIdlexKey) || (input.marketplace === "tensorgrid" && this.hasTensorgridKey);
    const tx = new Transaction();
    const record = this.newRecord({
      kind: "job",
      marketplace: input.marketplace,
      vault,
      agent: wallet.account.address,
      route: useCredits ? "credits" : "x402_relay",
      offerId: null,
      gpu: PER_JOB_GPU,
      model: input.model,
    });

    const price = await this.beforeFunding(record, tx, () => connector.priceJob!(spec));
    this.advance(record, tx, "QUOTED");
    record.quote = {
      total: price.amount.toString(),
      hourlyRate: "0",
      billedMinutes: 0,
      exposure: connector.capabilities.exposure,
      nativeQuoteId: null,
      meterraFee: feeFor(price.amount).toString(),
      refundTerms: connector.capabilities.refundTerms,
    };
    if (price.amount > input.maxPriceUsdg) {
      this.fail(record, tx, `This job costs ${formatUsdg(price.amount)}, above your ${formatUsdg(input.maxPriceUsdg)} limit.`, "CANCELLED");
      throw new ServiceError(record.error!, "over_limit");
    }

    if (useCredits) {
      // Paid from marketplace credits that earlier vault payments funded. The vault's limits still apply.
      const state = policyStateFor(snapshot, wallet.account.address);
      const check = checkPurchase(state, { marketplace: input.marketplace, gpu: PER_JOB_GPU, hourlyRate: 0n, amount: price.amount, destination: null });
      const blocking = check.violations.filter((v) => v.code !== "DestinationNotActive" && v.code !== "InsufficientAvailable" && v.code !== "AllowanceExceeded" && v.code !== "DailyLimitExceeded");
      if (blocking.length) {
        this.fail(record, tx, blocking.map((v) => v.message).join(" "), "CANCELLED");
        throw new ServiceError(record.error!, "policy", "Ask the owner to change the vault policy.", blocking);
      }
      this.advance(record, tx, "POLICY_APPROVED");
      this.advance(record, tx, "FUNDED", "Paid from marketplace credits");
      this.advance(record, tx, "PAYMENT_INITIATED");
      const signer = this.signOnlyPayer(vault, wallet);
      const { handle, amount } = await connector.submitJob(spec, signer);
      record.handle = handle;
      record.payments.push({ txHash: null, amount: (amount ?? price.amount).toString(), to: null, route: "credits", at: new Date().toISOString() });
      this.advance(record, tx, "ACTIVE", `Job ${handle.nativeId}`);
      return { transaction: this.publicRecord(record), next: "Call gpu_status until the job finishes; it is charged only once its result is verified." };
    }

    const payer = this.activePayerDestination(snapshot, input.marketplace);
    if (!payer) {
      if (!this.payerWallet) {
        const msg = "Per-job payments need a payer wallet (METERRA_PAYER_KEY) or a marketplace API key.";
        this.fail(record, tx, msg, "CANCELLED");
        throw new ServiceError(msg, "route_unavailable", "Set METERRA_AGENT_KEY so Meterra can derive the agent's payment wallet, or configure an API key.");
      }
      const url = approvalLink(vault, [{ address: this.payerWallet.account.address, marketplace: input.marketplace, payer: true }], this.dashboardUrl);
      const msg = `The owner has not approved this agent's payment wallet ${this.payerWallet.account.address} for ${MARKETPLACES[input.marketplace].name} yet. Nothing was paid.`;
      this.fail(record, tx, msg, "CANCELLED");
      throw new ServiceError(msg, "approval_needed", `Send your owner this link to approve it in one step: ${url} Then call run_job again.`, { approve_url: url });
    }
    record.destination = payer;
    const { jobId } = await this.beforeFunding(record, tx, async () => {
      this.requirePolicy(record, tx, snapshot, { marketplace: input.marketplace, gpu: PER_JOB_GPU, hourlyRate: 0n, amount: price.amount, destination: payer });
      return openJob(wallet, this.client, vault, {
        marketplace: input.marketplace,
        gpu: PER_JOB_GPU,
        destination: payer,
        hourlyRate: 0n,
        maxAmount: price.amount,
        quoteRef: keccak256(toBytes(`${input.marketplace}:${input.model}:${record.createdAt}`)),
      });
    });
    record.jobId = jobId.toString();
    record.committed = price.amount.toString();
    this.advance(record, tx, "FUNDED");
    try {
      this.advance(record, tx, "PAYMENT_INITIATED");
      const hash = await payJob(wallet, this.client, vault, jobId, price.amount);
      this.logPayment(record, hash, price.amount, payer, "x402_relay");
      const { handle } = await connector.submitJob(spec, walletPayer(this.payerWallet!, USDG_ADDRESS[this.chain.id]!, this.client));
      record.handle = handle;
      this.advance(record, tx, "ACTIVE", `Job ${handle.nativeId}`);
      return { transaction: this.publicRecord(record), next: "Call gpu_status until the job finishes; it is charged only once its result is verified." };
    } catch (error) {
      await this.releaseAfterFailure(record, tx, error);
      throw error;
    }
  }

  // ------------------------------------------------------------------------------------------------
  // gpu_status
  // ------------------------------------------------------------------------------------------------

  async status(input: { transactionId: string }) {
    if (this.hosted) throw new ServiceError("Rental status needs the rental's access token, which stays on the agent's machine.", "local_only", SPEND_HINT);
    const record = this.getRecord(input.transactionId);
    let live: ExecutionStatus | null = null;
    let liveError: string | null = null;
    if (record.handle && !["SETTLED", "REFUNDED", "CANCELLED"].includes(record.state)) {
      try {
        live = await this.aggregator.connector(record.marketplace).getStatus(record.handle);
      } catch (error) {
        liveError = (error as Error).message;
      }
    }
    // A per-job purchase finishes by itself; settle its vault job as soon as the marketplace is done.
    if (record.kind === "job" && record.state === "ACTIVE" && live && ["completed", "failed", "refunded"].includes(live.state)) {
      await this.finish(record, live);
    }
    const onchain = record.jobId ? await readJob(this.client, record.vault, BigInt(record.jobId)) : null;
    return {
      transaction: this.publicRecord(record),
      marketplace_status: live
        ? {
            state: live.state,
            billed_seconds: live.billedSeconds,
            runtime_seconds: live.runtimeSeconds,
            charged_usdg: usdg(live.charged),
            connect: live.connect,
            ends_at: live.endsAt,
            output: live.output,
          }
        : null,
      marketplace_error: liveError,
      vault_job: onchain
        ? { id: onchain.id.toString(), status: onchain.status, committed_usdg: usdg(onchain.maxAmount), paid_usdg: usdg(onchain.paid), delivered_seconds: onchain.deliveredSeconds }
        : null,
    };
  }

  // ------------------------------------------------------------------------------------------------
  // gpu_stop
  // ------------------------------------------------------------------------------------------------

  async stop(input: { transactionId: string; agentSeconds?: number }) {
    this.requireSpend();
    const record = this.getRecord(input.transactionId);
    if (record.state !== "ACTIVE") {
      throw new ServiceError(`This transaction is ${record.state}; only an active one can be stopped.`, "wrong_state");
    }
    const connector = this.aggregator.connector(record.marketplace);
    let stopNote = "";
    if (record.handle) {
      try {
        await connector.stopJob(record.handle);
      } catch (error) {
        if (!(error instanceof UnsupportedOperationError)) throw error;
        stopNote = error.reason;
      }
    }
    let live: ExecutionStatus | null = null;
    try {
      live = record.handle ? await connector.getStatus(record.handle) : null;
    } catch {
      live = null;
    }
    await this.finish(record, live, input.agentSeconds);
    return {
      transaction: this.publicRecord(record),
      note: stopNote || "Stopped. Unused committed funds are back in the vault. Settlement and the 1% fee on delivered compute happen when Meterra reconciles the job.",
    };
  }

  /** Reconciles, writes the receipt, and closes the vault job with the receipt hash as evidence. */
  private async finish(record: TxRecord, live: ExecutionStatus | null, agentSeconds?: number): Promise<void> {
    const { wallet } = this.requireSpend();
    const tx = this.rehydrate(record);
    const connector = this.aggregator.connector(record.marketplace);
    const job = record.jobId ? await readJob(this.client, record.vault, BigInt(record.jobId)) : null;
    const paid = job?.paid ?? record.payments.reduce((sum, p) => sum + BigInt(p.amount), 0n);
    const r = reconcile({
      billing: connector.capabilities.billing,
      hourlyRate: BigInt(record.quote?.hourlyRate ?? "0"),
      paid,
      billedSeconds: live?.billedSeconds ?? null,
      marketplaceRuntimeSeconds: live?.runtimeSeconds ?? null,
      agentSeconds: agentSeconds ?? null,
      jobVerified: record.kind === "job" ? (live ? live.state === "completed" : null) : undefined,
    });
    record.reconciliation = { ...r, deliveredValue: r.deliveredValue.toString() };
    this.advance(record, tx, live?.state === "failed" || live?.state === "refunded" ? "FAILED" : "COMPLETED");
    this.advance(record, tx, "RECONCILING");
    const receipt = buildReceipt({
      chainId: this.chain.id,
      vault: record.vault,
      jobId: record.jobId ?? "0",
      agent: record.agent,
      marketplace: record.marketplace,
      gpu: record.gpu ?? PER_JOB_GPU,
      nativeId: record.handle?.nativeId ?? null,
      hourlyRate: BigInt(record.quote?.hourlyRate ?? "0"),
      committed: BigInt(record.committed),
      paid,
      state: "RECONCILING",
      reconciliation: r,
      evidence: record.payments.filter((p) => p.txHash).map((p) => ({ kind: "payment_tx", ref: p.txHash! })),
      openedAt: record.createdAt,
      closedAt: new Date().toISOString(),
    });
    record.receipt = receipt;
    record.receiptHash = receiptHash(receipt);
    if (job && job.status === "Open") {
      record.closeTx = await closeJob(wallet, this.client, record.vault, job.id, r.deliveredSeconds ?? 0, record.receiptHash);
    }
    this.save(record);
  }

  // ------------------------------------------------------------------------------------------------
  // receipts
  // ------------------------------------------------------------------------------------------------

  async receipts(input: { transactionId?: string; vault?: Address; jobId?: string; limit?: number } = {}) {
    if (input.transactionId) {
      if (this.hosted) throw new ServiceError("Local receipts live on the agent's machine.", "local_only", "Pass vault and job_id to read the on-chain record instead.");
      const record = this.getRecord(input.transactionId);
      return { receipts: [await this.receiptView(record)] };
    }
    const vault = input.vault ?? this.vaultAddress;
    if (input.jobId !== undefined) {
      if (!vault) throw new ServiceError("No vault given.", "no_vault");
      const job = await readJob(this.client, vault, BigInt(input.jobId));
      if (job.status === "None") throw new ServiceError(`Job ${input.jobId} does not exist on this vault.`, "not_found");
      const local = this.hosted ? undefined : this.store.list().find((r) => r.vault.toLowerCase() === vault.toLowerCase() && r.jobId === input.jobId);
      return { receipts: [local ? await this.receiptView(local) : { onchain: onchainJobView(job), receipt: null, receipt_matches_chain: null }] };
    }
    if (!this.hosted && this.store.list().length > 0) {
      const records = this.store.list().slice(0, Math.min(input.limit ?? 10, 50));
      return { receipts: await Promise.all(records.map((r) => this.receiptView(r))) };
    }
    if (!vault) throw new ServiceError("No vault given.", "no_vault", "Pass a vault address.");
    const jobs = await readJobs(this.client, vault, { limit: Math.min(input.limit ?? 10, 50) });
    return { receipts: jobs.map((j) => ({ onchain: onchainJobView(j), receipt: null, receipt_matches_chain: null })) };
  }

  private async receiptView(record: TxRecord) {
    const job = record.jobId ? await readJob(this.client, record.vault, BigInt(record.jobId)).catch(() => null) : null;
    return {
      transaction_id: record.id,
      state: record.state,
      onchain: job ? onchainJobView(job) : null,
      receipt: record.receipt,
      receipt_hash: record.receiptHash,
      receipt_matches_chain: record.receipt && job && job.evidence !== zeroHash ? verifyReceipt(record.receipt, job.evidence) : null,
      payments: record.payments,
    };
  }

  // ------------------------------------------------------------------------------------------------
  // Owner and setup helpers
  // ------------------------------------------------------------------------------------------------

  /** Signs the vault in to TensorGrid (ERC-1271) and returns a new API key for its credits. */
  async tensorgridKey(dailyCap?: bigint): Promise<string> {
    const { vault, wallet } = this.requireSpend();
    if (!this.tensorgrid) throw new ServiceError("TensorGrid connector is not loaded.", "unsupported");
    const key = await this.tensorgrid.createApiKey(this.signOnlyPayer(vault, wallet), { dailyCap });
    this.local?.saveTensorgridKey(key);
    this.hasTensorgridKey = true;
    return key;
  }

  /**
   * Signs the vault in to TensorGrid and keeps the key on this machine, the first time a TensorGrid
   * rental needs it. The agent approves the sign-in message on the vault (ERC-1271); no money moves.
   */
  private async ensureTensorgridKey(vault: Address, wallet: Wallet): Promise<void> {
    if (!this.tensorgrid) return;
    try {
      const key = await this.tensorgrid.createApiKey(this.signOnlyPayer(vault, wallet), { name: "meterra" });
      this.local?.saveTensorgridKey(key);
      this.hasTensorgridKey = true;
    } catch (error) {
      throw new ServiceError(
        `Could not sign the vault in to TensorGrid: ${(error as Error).message.split("\n")[0]}`,
        "tensorgrid_sign_in",
        "Try again shortly. Nothing was paid.",
      );
    }
  }

  /** Approval links for the payment addresses this agent may need, for `meterra doctor` and the vault tool. */
  async setupLinks(): Promise<{ approvals: (ApprovalRequest & { active: boolean })[]; approve_url: string | null; dashboard_url: string } | null> {
    if (!this.vaultAddress) return null;
    const snapshot = await readVault(this.client, this.vaultAddress);
    const wanted: ApprovalRequest[] = [];
    if (this.payerWallet) wanted.push({ address: this.payerWallet.account.address, marketplace: "idlex", payer: true });
    if (this.hasTensorgridKey && this.tensorgrid) {
      try {
        const account = await this.tensorgrid.getAccount();
        if (account.depositPayTo) wanted.push({ address: account.depositPayTo, marketplace: "tensorgrid" });
      } catch {
        // The account is unreachable right now; the rental itself will ask again.
      }
    }
    const approvals = wanted.map((w) => ({
      ...w,
      active: snapshot.destinations.some((d) => d.address.toLowerCase() === w.address.toLowerCase() && d.marketplace === w.marketplace && d.active),
    }));
    const missing = approvals.filter((a) => !a.active);
    return {
      approvals,
      approve_url: missing.length ? approvalLink(this.vaultAddress, missing, this.dashboardUrl) : null,
      dashboard_url: dashboardLink(this.vaultAddress, { base: this.dashboardUrl }),
    };
  }

  // ------------------------------------------------------------------------------------------------
  // Records
  // ------------------------------------------------------------------------------------------------

  private newRecord(p: { kind: TxRecord["kind"]; marketplace: MarketplaceSlug; vault: Address; agent: Address; route: PaymentRoute; offerId: string | null; gpu: string | null; model: string | null }): TxRecord {
    const now = new Date().toISOString();
    const id = `mtx_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    const record: TxRecord = {
      id,
      ...p,
      state: "REQUESTED",
      history: [{ state: "REQUESTED", at: now }],
      jobId: null,
      destination: null,
      quote: null,
      committed: "0",
      payments: [],
      handle: null,
      reconciliation: null,
      receipt: null,
      receiptHash: null,
      closeTx: null,
      error: null,
      createdAt: now,
      updatedAt: now,
    };
    this.save(record);
    return record;
  }

  private rehydrate(record: TxRecord): Transaction {
    const tx = new Transaction(record.history[0]);
    for (const e of record.history.slice(1)) tx.to(e.state, e.note);
    return tx;
  }

  private advance(record: TxRecord, tx: Transaction, state: TxState, note?: string): void {
    tx.to(state, note);
    record.state = tx.state;
    record.history = [...tx.history];
    this.save(record);
  }

  private fail(record: TxRecord, tx: Transaction, message: string, state: "FAILED" | "CANCELLED"): void {
    record.error = message;
    this.advance(record, tx, state, message);
  }

  private requirePolicy(record: TxRecord, tx: Transaction, snapshot: VaultSnapshot, p: Parameters<typeof checkPurchase>[1]): void {
    const check = checkPurchase(policyStateFor(snapshot, record.agent), p);
    if (!check.allowed) {
      this.fail(record, tx, check.violations.map((v) => v.message).join(" "), "CANCELLED");
      const onlyDestination = check.violations.every((v) => v.code === "DestinationNotActive");
      if (onlyDestination && p.destination) {
        const payer = this.payerWallet?.account.address.toLowerCase() === p.destination.toLowerCase();
        const url = approvalLink(record.vault, [{ address: p.destination, marketplace: p.marketplace as MarketplaceSlug, ...(payer ? { payer: true } : {}) }], this.dashboardUrl);
        throw new ServiceError(
          `The owner has not approved ${MARKETPLACES[p.marketplace as MarketplaceSlug]?.name ?? p.marketplace}'s payment address ${p.destination} yet. Nothing was paid.`,
          "approval_needed",
          `Send your owner this link to approve it in one step: ${url} Then call this tool again.`,
          { approve_url: url, violations: check.violations },
        );
      }
      const url = dashboardLink(record.vault, { section: "controls", base: this.dashboardUrl });
      throw new ServiceError(
        `Not allowed by the vault policy: ${record.error}`,
        "policy",
        `Pick another offer, or ask the owner to change the limit here: ${url}`,
        { dashboard_url: url, violations: check.violations },
      );
    }
    this.advance(record, tx, "POLICY_APPROVED");
  }

  private logPayment(record: TxRecord, txHash: Hex, amount: bigint, to: Address, route: PaymentRoute): void {
    record.payments.push({ txHash, amount: amount.toString(), to, route, at: new Date().toISOString() });
    this.save(record);
  }

  private recordingPayer(record: TxRecord, payer: Payer, route: PaymentRoute): Payer {
    return {
      ...payer,
      transfer: async (to, amount) => {
        const hash = await payer.transfer(to, amount);
        this.logPayment(record, hash, amount, to, route);
        return hash;
      },
    };
  }

  /** A payer that can only sign messages for the vault, never move money. */
  private signOnlyPayer(vault: Address, wallet: Wallet): Payer {
    const inner = vaultPayer(wallet, this.client, vault, { id: 0n, destination: vault });
    return {
      address: vault,
      kind: "vault",
      transfer: async () => {
        throw new ServiceError("This step may not move money.", "not_allowed");
      },
      signMessage: (m) => inner.signMessage(m),
    };
  }

  /** Runs the steps before any money is committed; a failure there is recorded and nothing needs undoing. */
  private async beforeFunding<T>(record: TxRecord, tx: Transaction, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      if (record.state === "REQUESTED" || record.state === "QUOTED" || record.state === "POLICY_APPROVED") {
        this.fail(record, tx, (error as Error).message, "FAILED");
      }
      throw error;
    }
  }

  private async releaseAfterFailure(record: TxRecord, tx: Transaction, error: unknown): Promise<void> {
    record.error = (error as Error).message;
    const paid = record.payments.reduce((s, p) => s + BigInt(p.amount), 0n);
    this.advance(record, tx, "FAILED", paid > 0n ? `Paid ${formatUsdg(paid)} before the failure; ${record.quote?.refundTerms ?? ""}` : "Nothing was paid.");
    if (record.jobId && this.agentWallet) {
      try {
        record.closeTx = await closeJob(this.agentWallet, this.client, record.vault, BigInt(record.jobId), 0, zeroHash);
        if (paid === 0n) this.advance(record, tx, "REFUNDED", "No payment was made; the commitment was released.");
      } catch (closeError) {
        record.error += ` Closing the vault job also failed: ${(closeError as Error).message}. The owner can close it from the dashboard.`;
      }
    }
    this.save(record);
  }

  private getRecord(id: string): TxRecord {
    const r = this.store.get(id);
    if (!r) throw new ServiceError(`No transaction ${id} on this machine.`, "not_found", "Use the transaction id returned by gpu_rent or run_job.");
    return r;
  }

  private save(record: TxRecord): void {
    record.updatedAt = new Date().toISOString();
    this.store.put(record);
  }

  private publicRecord(record: TxRecord) {
    const r = redact(record);
    return {
      id: r.id,
      kind: r.kind,
      state: r.state,
      marketplace: r.marketplace,
      offer_id: r.offerId,
      gpu: r.gpu,
      model: r.model,
      vault_job_id: r.jobId,
      payment_route: r.route,
      destination: r.destination,
      quote: r.quote
        ? { total_usdg: usdg(r.quote.total), hourly_usdg: usdg(r.quote.hourlyRate), billed_minutes: r.quote.billedMinutes, exposure: r.quote.exposure, meterra_fee_if_delivered_usdg: usdg(r.quote.meterraFee), refund_terms: r.quote.refundTerms }
        : null,
      committed_usdg: usdg(r.committed),
      payments: r.payments.map((p) => ({ ...p, amount_usdg: usdg(p.amount) })),
      marketplace_id: r.handle?.nativeId ?? null,
      reconciliation: r.reconciliation,
      receipt_hash: r.receiptHash,
      error: r.error,
      history: r.history,
      created_at: r.createdAt,
      updated_at: r.updatedAt,
    };
  }
}

function quoteView(q: Quote): NonNullable<TxRecord["quote"]> {
  return {
    total: q.total.toString(),
    hourlyRate: q.hourlyRate.toString(),
    billedMinutes: q.billedMinutes,
    exposure: q.exposure,
    nativeQuoteId: q.nativeQuoteId,
    meterraFee: q.meterraFee.toString(),
    refundTerms: q.refundTerms,
  };
}

function budgetView(state: VaultPolicyState) {
  return {
    frozen: state.frozen,
    can_spend_now_usdg: usdg(spendableNow(state)),
    remaining_today_usdg: usdg(state.remainingToday),
    max_per_job_usdg: usdg(state.maxPerJob),
    max_gpu_hourly_usdg: usdg(state.maxGpuHourlyRate),
    max_jobs_per_agent: state.maxJobsPerAgent,
    approved_marketplaces: state.approvedMarketplaces,
    approved_gpus: state.approvedGpus,
  };
}

function onchainJobView(j: Awaited<ReturnType<typeof readJob>>) {
  return {
    job_id: j.id.toString(),
    status: j.status,
    agent: j.agent,
    marketplace: j.marketplace ?? j.marketplaceId,
    gpu: j.gpu ?? j.gpuId,
    destination: j.destination,
    committed_usdg: usdg(j.maxAmount),
    paid_usdg: usdg(j.paid),
    refunded_usdg: usdg(j.refunded),
    delivered_seconds: j.deliveredSeconds,
    delivered_value_usdg: usdg(j.deliveredValue),
    fee_usdg: usdg(j.fee),
    evidence: j.evidence,
    opened_at: j.openedAt ? new Date(j.openedAt * 1000).toISOString() : null,
    closed_at: j.closedAt ? new Date(j.closedAt * 1000).toISOString() : null,
  };
}
