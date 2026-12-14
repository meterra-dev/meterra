import { z } from "zod";
import { getAddress, isAddress } from "viem";
import { MarketplaceError, UnsupportedOperationError, type MarketplaceSlug } from "@meterra/core";
import { ServiceError, type MeterraService } from "./service";
import { parseUsdg, toJson } from "./format";

const marketplace = z.enum(["tensorgrid", "latens", "idlex"]);
const address = z
  .string()
  .refine((v) => isAddress(v, { strict: false }), "Must be an address: 0x followed by 40 hex characters")
  .transform((v) => getAddress(v));
const usdgAmount = z.union([z.string(), z.number()]).describe("USDG amount, for example 2.5");

export interface ToolDefinition<Shape extends z.ZodRawShape = z.ZodRawShape> {
  name: string;
  title: string;
  description: string;
  /** True for tools that can move money. */
  spends: boolean;
  /** True for tools that need the agent's machine (its key or its local records); hosted servers refuse them. */
  local: boolean;
  inputSchema: Shape;
  annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean };
  run(service: MeterraService, args: z.infer<z.ZodObject<Shape>>): Promise<unknown>;
}

function tool<Shape extends z.ZodRawShape>(def: ToolDefinition<Shape>): ToolDefinition<Shape> {
  return def;
}

export const gpuQuote = tool({
  name: "gpu_quote",
  title: "Compare GPU offers",
  description:
    "Find and compare GPU offers across TensorGrid, Latens and idlex. Returns offers sorted cheapest per GPU hour first, each with an estimated total for the duration you ask about, the billing rule, refund terms, and whether the vault's policy would allow it. Moves no money.",
  spends: false,
  local: false,
  inputSchema: {
    gpu: z.string().optional().describe("GPU model, for example H100, A100, H200, L40S or RTX 4090"),
    max_hourly_usdg: usdgAmount.optional().describe("Highest price per hour for the whole offer, in USDG"),
    min_vram_gb: z.number().int().positive().optional(),
    gpu_count: z.number().int().positive().optional(),
    marketplaces: z.array(marketplace).optional().describe("Limit to these marketplaces"),
    duration_minutes: z.number().int().positive().max(10_080).optional().describe("How long you need the GPU, for the cost estimate. Default 60"),
    rentable_only: z.boolean().optional().describe("Hide offers that cannot be rented right now"),
    limit: z.number().int().min(1).max(50).optional().describe("Number of offers to return. Default 10"),
    vault: address.optional().describe("Vault to check policy against. Defaults to the configured vault"),
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  run: (s, a) =>
    s.quote({
      gpu: a.gpu,
      maxHourlyUsdg: parseUsdg(a.max_hourly_usdg, "max_hourly_usdg"),
      minVramGb: a.min_vram_gb,
      gpuCount: a.gpu_count,
      marketplaces: a.marketplaces as MarketplaceSlug[] | undefined,
      durationMinutes: a.duration_minutes,
      rentableOnly: a.rentable_only,
      limit: a.limit,
      vault: a.vault,
    }),
});

export const gpuRent = tool({
  name: "gpu_rent",
  title: "Rent a GPU",
  description:
    "Rent the GPU offer `offer_id` from gpu_quote for `duration_minutes`. Meterra checks the owner's policy, commits the amount in the vault, pays the marketplace's approved address and starts the rental. Returns a transaction id for gpu_status and gpu_stop. Spends USDG from the vault.",
  spends: true,
  local: true,
  inputSchema: {
    offer_id: z.string().min(3).describe("offer_id from gpu_quote"),
    duration_minutes: z.number().int().positive().max(10_080),
    ssh_public_key: z.string().min(20).optional().describe("Public key to install on the machine. Defaults to METERRA_SSH_PUBLIC_KEY"),
    docker_image: z.string().optional(),
    max_total_usdg: usdgAmount.optional().describe("Refuse if the quoted total is higher than this"),
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  run: (s, a) =>
    s.rent({
      offerId: a.offer_id,
      durationMinutes: a.duration_minutes,
      sshPublicKey: a.ssh_public_key,
      dockerImage: a.docker_image,
      maxTotalUsdg: parseUsdg(a.max_total_usdg, "max_total_usdg"),
    }),
});

export const runJob = tool({
  name: "run_job",
  title: "Run a compute job",
  description:
    "Run one AI job (image, text or embeddings) on a per-job marketplace such as idlex or TensorGrid's pay-per-output models. You set the most you will pay; Meterra gets the exact price first and refuses anything above it. idlex charges only after the result is verified. Spends USDG.",
  spends: true,
  local: true,
  inputSchema: {
    marketplace: z.enum(["idlex", "tensorgrid"]),
    kind: z.enum(["image", "text", "embed"]),
    model: z.string().min(1).describe("Model id, for example sd15, flux-schnell or qwen2.5-7b"),
    prompt: z.string().max(8000).optional(),
    texts: z.array(z.string().max(2000)).max(32).optional().describe("For embeddings"),
    params: z.record(z.string(), z.unknown()).optional().describe("Model options, for example width, height, steps, seed, maxTokens"),
    max_price_usdg: usdgAmount.describe("Most you will pay for this job"),
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  run: (s, a) =>
    s.runJob({
      marketplace: a.marketplace,
      kind: a.kind,
      model: a.model,
      prompt: a.prompt,
      texts: a.texts,
      params: a.params,
      maxPriceUsdg: parseUsdg(a.max_price_usdg, "max_price_usdg")!,
    }),
});

export const gpuStatus = tool({
  name: "gpu_status",
  title: "Check a rental or job",
  description:
    "Status of a rental or job started with gpu_rent or run_job: the marketplace's state, SSH connection details, time billed so far, job output, and the vault's on-chain record. Moves no money.",
  spends: false,
  local: true,
  inputSchema: { transaction_id: z.string().min(3) },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  run: (s, a) => s.status({ transactionId: a.transaction_id }),
});

export const gpuStop = tool({
  name: "gpu_stop",
  title: "Stop a rental",
  description:
    "Stop an active rental. Meterra stops it at the marketplace, reconciles billed against delivered time, writes a receipt and closes the vault job so unused committed funds return to the vault. Save your work first: the machine is shut down.",
  spends: true,
  local: true,
  inputSchema: {
    transaction_id: z.string().min(3),
    agent_seconds: z.number().int().nonnegative().optional().describe("Seconds your workload actually ran, as evidence for reconciliation"),
  },
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  run: (s, a) => s.stop({ transactionId: a.transaction_id, agentSeconds: a.agent_seconds }),
});

export const receipts = tool({
  name: "receipts",
  title: "Payment and execution receipts",
  description:
    "Standard receipts for your purchases: what was committed and paid, delivered time, reconciliation result, fee, and whether the receipt matches the hash recorded on chain. Give a transaction_id, a vault job_id, or nothing for the latest. Moves no money.",
  spends: false,
  local: false,
  inputSchema: {
    transaction_id: z.string().optional(),
    vault: address.optional(),
    job_id: z.string().regex(/^\d+$/).optional(),
    limit: z.number().int().min(1).max(50).optional(),
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  run: (s, a) => s.receipts({ transactionId: a.transaction_id, vault: a.vault, jobId: a.job_id, limit: a.limit }),
});

export const vault = tool({
  name: "vault",
  title: "Budget and limits",
  description:
    "The vault's balance, what is committed, the owner's limits (hourly price, per job, daily, concurrent jobs), what is left today, approved marketplaces, GPUs and payment addresses, and how much this agent can spend right now. Moves no money.",
  spends: false,
  local: false,
  inputSchema: { vault: address.optional(), agent: address.optional() },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  run: (s, a) => s.vault({ vault: a.vault, agent: a.agent }),
});

export const TOOLS = [gpuQuote, gpuRent, runJob, gpuStatus, gpuStop, receipts, vault] as unknown as ToolDefinition[];

export interface ToolResult {
  [key: string]: unknown;
  content: { type: "text"; text: string }[];
  isError?: boolean;
}

/** Runs a tool and turns every failure into an answer the agent can read and act on. */
export async function callTool(service: MeterraService, def: ToolDefinition, args: unknown): Promise<ToolResult> {
  try {
    const parsed = z.object(def.inputSchema).parse(args ?? {});
    const result = await def.run(service, parsed);
    return { content: [{ type: "text", text: toJson(result) }] };
  } catch (error) {
    return { content: [{ type: "text", text: toJson(describeError(error)) }], isError: true };
  }
}

export function describeError(error: unknown): { error: string; code: string; hint?: string; details?: unknown } {
  if (error instanceof ServiceError) return { error: error.message, code: error.code, hint: error.hint, details: error.details };
  if (error instanceof z.ZodError) {
    return { error: error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; "), code: "invalid_input" };
  }
  if (error instanceof UnsupportedOperationError) return { error: error.message, code: "unsupported" };
  if (error instanceof MarketplaceError) {
    return { error: `${error.marketplace}: ${error.message}`, code: error.code ?? "marketplace_error", hint: error.retryable ? "This may be temporary; try again shortly or use another marketplace." : undefined };
  }
  const message = (error as Error)?.message ?? String(error);
  // viem contract reverts carry the custom error name; surface it plainly.
  const revert = /reverted with the following reason:\s*\n?(.+)|Error: (\w+)\(/.exec(message);
  return { error: revert ? `The vault refused: ${(revert[1] ?? revert[2])!.trim()}` : message.split("\n")[0]!, code: revert ? "vault_reverted" : "error" };
}
