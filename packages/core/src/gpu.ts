import { keccak256, toBytes, type Hex } from "viem";

export interface GpuModel {
  /** Short canonical key, e.g. "H100". */
  key: string;
  /** Full name; its keccak256 is the on-chain GPU id. */
  name: string;
  vramGb: number | null;
  generation: string | null;
  /** One of the five index categories from the product brief. */
  indexed: boolean;
}

interface CatalogEntry extends GpuModel {
  match: RegExp;
}

// Order matters: more specific names come before the names they contain (L40S before L40,
// A100 before A10, RTX 6000 Ada before RTX A6000).
const CATALOG: CatalogEntry[] = [
  { key: "B300", name: "NVIDIA B300", vramGb: 288, generation: "Blackwell", indexed: false, match: /\bB300\b/ },
  { key: "B200", name: "NVIDIA B200", vramGb: 192, generation: "Blackwell", indexed: false, match: /\bB200\b/ },
  { key: "GH200", name: "NVIDIA GH200", vramGb: 96, generation: "Hopper", indexed: false, match: /\bGH200\b/ },
  { key: "H200", name: "NVIDIA H200", vramGb: 141, generation: "Hopper", indexed: true, match: /\bH200\b/ },
  { key: "H100", name: "NVIDIA H100", vramGb: 80, generation: "Hopper", indexed: true, match: /\bH100\b/ },
  { key: "A100", name: "NVIDIA A100", vramGb: 80, generation: "Ampere", indexed: true, match: /\bA100\b/ },
  { key: "L40S", name: "NVIDIA L40S", vramGb: 48, generation: "Ada", indexed: true, match: /\bL40S\b/ },
  { key: "L40", name: "NVIDIA L40", vramGb: 48, generation: "Ada", indexed: false, match: /\bL40\b/ },
  { key: "L4", name: "NVIDIA L4", vramGb: 24, generation: "Ada", indexed: false, match: /\bL4\b/ },
  { key: "A40", name: "NVIDIA A40", vramGb: 48, generation: "Ampere", indexed: false, match: /\bA40\b/ },
  { key: "A10", name: "NVIDIA A10", vramGb: 24, generation: "Ampere", indexed: false, match: /\bA10G?\b/ },
  { key: "RTX 6000 Ada", name: "NVIDIA RTX 6000 Ada", vramGb: 48, generation: "Ada", indexed: false, match: /\bRTX ?6000 ?ADA\b|\b6000 ?ADA\b/ },
  { key: "RTX A6000", name: "NVIDIA RTX A6000", vramGb: 48, generation: "Ampere", indexed: false, match: /\bA6000\b/ },
  { key: "RTX A5000", name: "NVIDIA RTX A5000", vramGb: 24, generation: "Ampere", indexed: false, match: /\bA5000\b/ },
  { key: "RTX A4000", name: "NVIDIA RTX A4000", vramGb: 16, generation: "Ampere", indexed: false, match: /\bA4000\b/ },
  { key: "RTX 5090", name: "NVIDIA RTX 5090", vramGb: 32, generation: "Blackwell", indexed: false, match: /\b5090\b/ },
  { key: "RTX 4090", name: "NVIDIA RTX 4090", vramGb: 24, generation: "Ada", indexed: true, match: /\b4090\b/ },
  { key: "RTX 4080", name: "NVIDIA RTX 4080", vramGb: 16, generation: "Ada", indexed: false, match: /\b4080\b/ },
  { key: "RTX 4070", name: "NVIDIA RTX 4070", vramGb: 12, generation: "Ada", indexed: false, match: /\b4070\b/ },
  { key: "RTX 4060", name: "NVIDIA RTX 4060", vramGb: 8, generation: "Ada", indexed: false, match: /\b4060\b/ },
  { key: "RTX 3090", name: "NVIDIA RTX 3090", vramGb: 24, generation: "Ampere", indexed: false, match: /\b3090\b/ },
  { key: "RTX 3080", name: "NVIDIA RTX 3080", vramGb: 10, generation: "Ampere", indexed: false, match: /\b3080\b/ },
  { key: "RTX 3070", name: "NVIDIA RTX 3070", vramGb: 8, generation: "Ampere", indexed: false, match: /\b3070\b/ },
  { key: "RTX 3060", name: "NVIDIA RTX 3060", vramGb: 12, generation: "Ampere", indexed: false, match: /\b3060\b/ },
  { key: "RTX 2080 Ti", name: "NVIDIA RTX 2080 Ti", vramGb: 11, generation: "Turing", indexed: false, match: /\b2080 ?TI\b/ },
  { key: "V100", name: "NVIDIA V100", vramGb: 32, generation: "Volta", indexed: false, match: /\bV100\b/ },
  { key: "T4", name: "NVIDIA T4", vramGb: 16, generation: "Turing", indexed: false, match: /\bT4\b/ },
  { key: "MI300X", name: "AMD MI300X", vramGb: 192, generation: "CDNA 3", indexed: false, match: /\bMI300X\b/ },
  // Not a GPU: the id an owner approves to allow per-job marketplaces, where the buyer does not pick
  // the hardware. Its pattern never matches a marketplace label.
  { key: "JOB", name: "Per-job compute", vramGb: null, generation: null, indexed: false, match: /(?!)/ },
];

/** Key of the pseudo model used for per-job purchases. */
export const PER_JOB_GPU = "JOB";

/** The five GPU categories the brief names for the first pricing index. */
export const INDEX_GPUS = ["H100", "A100", "H200", "L40S", "RTX 4090"] as const;

export interface NormalizedGpu extends GpuModel {
  known: boolean;
  /** True for laptop parts, which run slower than the desktop card with the same number. */
  laptop: boolean;
}

/**
 * Maps a marketplace's GPU label ("NVIDIA GeForce RTX 4090", "H100 SXM5 80GB", "a100-80gb-pcie") to
 * one canonical model. Unknown labels keep a cleaned-up version of their own name and `known: false`,
 * so they are never silently counted as another model.
 */
export function normalizeGpu(raw: string): NormalizedGpu {
  const cleaned = raw
    .toUpperCase()
    .replace(/[_\-/]+/g, " ")
    .replace(/\b(NVIDIA|GEFORCE|TESLA|QUADRO)\b/g, " ")
    .replace(/(\d)\s*GB\b/g, "$1GB")
    .replace(/\s+/g, " ")
    .trim();
  const laptop = /\bLAPTOP\b|\bMOBILE\b|\bMAX ?Q\b/.test(cleaned);
  for (const entry of CATALOG) {
    if (entry.match.test(cleaned)) {
      const { match: _match, ...model } = entry;
      return { ...model, known: true, laptop };
    }
  }
  const name = raw.trim().replace(/\s+/g, " ") || "Unknown GPU";
  return { key: name, name, vramGb: null, generation: null, indexed: false, known: false, laptop };
}

/** Finds a catalog model by key or name, case-insensitively. */
export function findGpu(keyOrName: string): GpuModel | undefined {
  const k = keyOrName.trim().toUpperCase();
  const entry = CATALOG.find((e) => e.key.toUpperCase() === k || e.name.toUpperCase() === k);
  if (!entry) return undefined;
  const { match: _match, ...model } = entry;
  return model;
}

/** All catalog models, most capable first. */
export function gpuCatalog(): GpuModel[] {
  return CATALOG.map(({ match: _match, ...model }) => model);
}

/** On-chain GPU id: keccak256 of the full model name, e.g. keccak256("NVIDIA H100"). */
export function gpuId(keyOrName: string): Hex {
  const model = findGpu(keyOrName);
  return keccak256(toBytes(model ? model.name : keyOrName.trim()));
}

/** Reverse lookup from an on-chain GPU id to a catalog model. */
export function gpuFromId(id: Hex): GpuModel | undefined {
  const lower = id.toLowerCase();
  return gpuCatalog().find((m) => keccak256(toBytes(m.name)).toLowerCase() === lower);
}

/** True when a label matches the requested model key or name. */
export function gpuMatches(raw: string, wanted: string): boolean {
  const target = findGpu(wanted)?.key ?? normalizeGpu(wanted).key;
  return normalizeGpu(raw).key.toUpperCase() === target.toUpperCase();
}
