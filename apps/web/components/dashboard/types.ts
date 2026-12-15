/** The vault as /api/v1/vaults/[address] returns it. Amounts are USDG decimal strings. */
export interface VaultView {
  vault: string;
  owner: string;
  frozen: boolean;
  balance_usdg: string;
  available_usdg: string;
  committed_usdg: string;
  policy: {
    max_gpu_hourly_usdg: string;
    max_per_job_usdg: string;
    daily_limit_usdg: string;
    max_jobs_per_agent: number;
    destination_delay_hours: number;
    day_offset_hours: number;
  };
  today: { committed_usdg: string; remaining_usdg: string };
  open_jobs: number;
  approved_marketplaces: string[];
  approved_gpus: string[];
  destinations: { address: string; marketplace: string; active: boolean; active_from: string }[];
  agents: { address: string; active: boolean; allowance_usdg: string; open_jobs: number }[];
  backup_funding: {
    room_usdg: string;
    sources: { address: string; kind: "morpho" | "priors" | "unknown"; room_usdg: string; owed_now_usdg: string; held_back_usdg: string }[];
  } | null;
  job_count: number;
  pending_owner: string | null;
  read_at: string;
}

export interface JobView {
  job_id: string;
  status: "Open" | "Closed" | "Settled" | "Disputed" | "None";
  agent: string;
  marketplace: string;
  gpu: string;
  destination: string;
  committed_usdg: string;
  paid_usdg: string;
  refunded_usdg: string;
  delivered_seconds: number;
  delivered_value_usdg: string;
  fee_usdg: string;
  evidence: string;
  opened_at: string | null;
  closed_at: string | null;
}

export type Runner = (label: string, action: () => Promise<`0x${string}` | void>) => Promise<boolean>;

export const MARKET_NAMES: Record<string, string> = { tensorgrid: "TensorGrid", latens: "Latens", idlex: "idlex" };

export function money(value: string, decimals = 2): string {
  const n = Number(value);
  if (!Number.isFinite(n)) return value;
  if (n !== 0 && Math.abs(n) < 0.01) return n.toFixed(6).replace(/0+$/, "");
  return n.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

export function duration(seconds: number): string {
  if (!seconds) return "0m";
  const h = Math.floor(seconds / 3600);
  const m = Math.round((seconds % 3600) / 60);
  return h ? `${h}h ${m}m` : `${m}m`;
}
