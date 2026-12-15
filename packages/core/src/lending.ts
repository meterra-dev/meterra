import { erc20Abi, getAddress, type Address, type Chain, type Hex, type PublicClient, type Transport } from "viem";
import { LENDING_ADDRESSES } from "./deployments";
import { USDG_ADDRESS } from "./chain";
import { meterraVaultAbi, morphoFundingSourceAbi, priorsFundingSourceAbi, priorsPoolAbi } from "./abi";

type Client = PublicClient<Transport, Chain | undefined>;

/** The parts of Morpho Blue that backup funding reads. */
export const morphoAbi = [
  {
    type: "function",
    name: "market",
    stateMutability: "view",
    inputs: [{ name: "id", type: "bytes32" }],
    outputs: [
      { name: "totalSupplyAssets", type: "uint128" },
      { name: "totalSupplyShares", type: "uint128" },
      { name: "totalBorrowAssets", type: "uint128" },
      { name: "totalBorrowShares", type: "uint128" },
      { name: "lastUpdate", type: "uint128" },
      { name: "fee", type: "uint128" },
    ],
  },
  {
    type: "function",
    name: "idToMarketParams",
    stateMutability: "view",
    inputs: [{ name: "id", type: "bytes32" }],
    outputs: [
      { name: "loanToken", type: "address" },
      { name: "collateralToken", type: "address" },
      { name: "oracle", type: "address" },
      { name: "irm", type: "address" },
      { name: "lltv", type: "uint256" },
    ],
  },
] as const;

const irmAbi = [
  {
    type: "function",
    name: "borrowRateView",
    stateMutability: "view",
    inputs: [
      {
        name: "marketParams",
        type: "tuple",
        components: [
          { name: "loanToken", type: "address" },
          { name: "collateralToken", type: "address" },
          { name: "oracle", type: "address" },
          { name: "irm", type: "address" },
          { name: "lltv", type: "uint256" },
        ],
      },
      {
        name: "market",
        type: "tuple",
        components: [
          { name: "totalSupplyAssets", type: "uint128" },
          { name: "totalSupplyShares", type: "uint128" },
          { name: "totalBorrowAssets", type: "uint128" },
          { name: "totalBorrowShares", type: "uint128" },
          { name: "lastUpdate", type: "uint128" },
          { name: "fee", type: "uint128" },
        ],
      },
    ],
    outputs: [{ type: "uint256" }],
  },
] as const;

export interface MorphoMarketParams {
  loanToken: Address;
  collateralToken: Address;
  oracle: Address;
  irm: Address;
  lltv: bigint;
}

export interface MorphoMarket {
  id: Hex;
  params: MorphoMarketParams;
  /** True when Morpho lists the market in its own app. Unlisted markets have not been reviewed by Morpho. */
  listed: boolean;
  collateral: { address: Address; symbol: string; decimals: number };
  /** Liquidation loan-to-value, in basis points (6250 = 62.5%). */
  lltvBps: number;
  /** USDG that can be borrowed from the market right now, in base units. */
  liquidity: bigint;
  /** Yearly borrow cost at the current rate, as a fraction (0.04 = 4%). */
  borrowApy: number;
  /** USDG (base units) one whole collateral token is worth at the market's oracle, or null if it cannot be read. */
  price: bigint | null;
}

const SECONDS_PER_YEAR = 31_536_000;
const MORPHO_API = "https://api.morpho.org/v0/blue/markets";

/** Ids of the USDG markets Morpho lists on this chain, from Morpho's public API. */
export async function listedUsdgMarketIds(chainId: number, fetchImpl: typeof fetch = fetch): Promise<Hex[]> {
  const usdg = USDG_ADDRESS[chainId];
  if (!usdg) return [];
  const ids: Hex[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 5; page++) {
    const url = `${MORPHO_API}?loan_token=${chainId}:${usdg}&listed=true&limit=500${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const res = await fetchImpl(url);
    if (!res.ok) throw new Error(`Morpho's market list answered ${res.status}.`);
    const body = (await res.json()) as { data?: { market_id: Hex; chain_id: number }[]; cursor?: string | null };
    for (const m of body.data ?? []) if (m.chain_id === chainId) ids.push(m.market_id);
    if (!body.cursor) break;
    cursor = body.cursor;
  }
  return ids;
}

/** Reads one market from the chain: its terms, collateral token, free liquidity and borrow rate. */
export async function readMorphoMarket(client: Client, chainId: number, id: Hex, listed = false): Promise<MorphoMarket> {
  const lending = LENDING_ADDRESSES[chainId];
  if (!lending) throw new Error(`Backup funding is not available on chain ${chainId}.`);
  const morpho = lending.morpho;
  const [p, m] = await Promise.all([
    client.readContract({ address: morpho, abi: morphoAbi, functionName: "idToMarketParams", args: [id] }),
    client.readContract({ address: morpho, abi: morphoAbi, functionName: "market", args: [id] }),
  ]);
  const [loanToken, collateralToken, oracle, irm, lltv] = p;
  if (loanToken === "0x0000000000000000000000000000000000000000") throw new Error("There is no Morpho market with that id.");
  const params: MorphoMarketParams = { loanToken: getAddress(loanToken), collateralToken: getAddress(collateralToken), oracle: getAddress(oracle), irm: getAddress(irm), lltv };
  const [totalSupplyAssets, totalSupplyShares, totalBorrowAssets, totalBorrowShares, lastUpdate, fee] = m;
  const state = { totalSupplyAssets, totalSupplyShares, totalBorrowAssets, totalBorrowShares, lastUpdate, fee };
  const [symbol, decimals, rate, oraclePrice] = await Promise.all([
    client.readContract({ address: params.collateralToken, abi: erc20Abi, functionName: "symbol" }).catch(() => "?"),
    client.readContract({ address: params.collateralToken, abi: erc20Abi, functionName: "decimals" }).catch(() => 18),
    irm === "0x0000000000000000000000000000000000000000"
      ? Promise.resolve(0n)
      : client.readContract({ address: params.irm, abi: irmAbi, functionName: "borrowRateView", args: [params, state] }).catch(() => 0n),
    client
      .readContract({ address: params.oracle, abi: [{ type: "function", name: "price", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] }] as const, functionName: "price" })
      .catch(() => null),
  ]);
  return {
    id,
    params,
    listed,
    collateral: { address: params.collateralToken, symbol, decimals: Number(decimals) },
    lltvBps: Number(lltv / 10n ** 14n),
    liquidity: totalSupplyAssets > totalBorrowAssets ? totalSupplyAssets - totalBorrowAssets : 0n,
    borrowApy: Math.expm1((Number(rate) / 1e18) * SECONDS_PER_YEAR),
    // Morpho prices collateral in loan-token base units, scaled by 1e36.
    price: oraclePrice === null ? null : (oraclePrice * 10n ** BigInt(Number(decimals))) / 10n ** 36n,
  };
}

/** Every USDG market Morpho lists on this chain, with live terms, most liquid first. */
export async function listUsdgMarkets(client: Client, chainId: number, fetchImpl: typeof fetch = fetch): Promise<MorphoMarket[]> {
  const usdg = USDG_ADDRESS[chainId];
  const ids = await listedUsdgMarketIds(chainId, fetchImpl);
  const markets = await Promise.all(ids.map((id) => readMorphoMarket(client, chainId, id, true).catch(() => null)));
  return markets
    .filter((m): m is MorphoMarket => !!m && !!usdg && m.params.loanToken.toLowerCase() === usdg.toLowerCase())
    .sort((a, b) => (b.liquidity > a.liquidity ? 1 : b.liquidity < a.liquidity ? -1 : 0));
}

/**
 * A safe default for how far a Morpho source may borrow: 80% of the market's liquidation LTV, so prices can
 * fall about a fifth before liquidation is near. The contract refuses anything above 95% of it.
 */
export function defaultMaxLtvBps(lltvBps: number): number {
  return Math.floor((lltvBps * 80) / 100);
}

export function maxAllowedLtvBps(lltvBps: number): number {
  return Math.floor((lltvBps * 95) / 100);
}

// ---------------------------------------------------------------------------------------------------
// Priors

/** The parts of Priors' StockVault used to open a credit line backed by stock tokens. */
export const priorsStockVaultAbi = [
  { type: "function", name: "agentId", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "paused", stateMutability: "view", inputs: [], outputs: [{ type: "bool" }] },
  { type: "function", name: "assetList", stateMutability: "view", inputs: [], outputs: [{ type: "address[]" }] },
  {
    type: "function",
    name: "assets",
    stateMutability: "view",
    inputs: [{ name: "token", type: "address" }],
    outputs: [
      { name: "feed", type: "address" },
      { name: "maxAge", type: "uint64" },
      { name: "tokenDecimals", type: "uint8" },
      { name: "feedDecimals", type: "uint8" },
      { name: "enabled", type: "bool" },
      { name: "ltvBps", type: "uint16" },
      { name: "lineCap", type: "uint128" },
    ],
  },
  {
    type: "function",
    name: "params",
    stateMutability: "view",
    inputs: [],
    outputs: [
      { name: "ltvBps", type: "uint256" },
      { name: "maxLine", type: "uint256" },
      { name: "epochCap", type: "uint256" },
      { name: "epochLength", type: "uint64" },
    ],
  },
  { type: "function", name: "openLinesOf", stateMutability: "view", inputs: [{ type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "ltvOf", stateMutability: "view", inputs: [{ name: "id", type: "uint256" }, { name: "token", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "lendStatus", stateMutability: "view", inputs: [{ name: "token", type: "address" }], outputs: [{ type: "uint8" }] },
  {
    type: "function",
    name: "valueOf",
    stateMutability: "view",
    inputs: [{ name: "token", type: "address" }, { name: "amount", type: "uint256" }],
    outputs: [{ name: "ok", type: "bool" }, { name: "value", type: "uint256" }],
  },
  {
    type: "function",
    name: "open",
    stateMutability: "nonpayable",
    inputs: [
      { name: "id", type: "uint256" },
      { name: "token", type: "address" },
      { name: "amount", type: "uint256" },
      {
        name: "c",
        type: "tuple",
        components: [
          { name: "agentId", type: "uint256" },
          { name: "sponsorId", type: "uint256" },
          { name: "owner", type: "address" },
          { name: "maxPremiumBps", type: "uint256" },
          { name: "nonce", type: "uint256" },
          { name: "deadline", type: "uint256" },
        ],
      },
      { name: "sig", type: "bytes" },
    ],
    outputs: [{ name: "line", type: "uint256" }],
  },
] as const;

/** The ERC-8004 identity registry: agents are ERC-721 tokens whose id is the agent id. */
export const identityRegistryAbi = [
  { type: "function", name: "register", stateMutability: "nonpayable", inputs: [{ name: "agentURI", type: "string" }], outputs: [{ name: "agentId", type: "uint256" }] },
  { type: "function", name: "ownerOf", stateMutability: "view", inputs: [{ name: "agentId", type: "uint256" }], outputs: [{ type: "address" }] },
  {
    type: "event",
    name: "Transfer",
    inputs: [
      { name: "from", type: "address", indexed: true },
      { name: "to", type: "address", indexed: true },
      { name: "tokenId", type: "uint256", indexed: true },
    ],
  },
] as const;

/** The EIP-712 consent an identity's owner signs so a Priors backer can vouch for it. */
export function priorsConsentTypedData(chainId: number, consent: { agentId: bigint; sponsorId: bigint; owner: Address; maxPremiumBps: bigint; nonce: bigint; deadline: bigint }) {
  const lending = LENDING_ADDRESSES[chainId];
  if (!lending) throw new Error(`Priors is not available on chain ${chainId}.`);
  return {
    domain: { name: "Priors Credit", version: "2", chainId, verifyingContract: lending.priorsPool },
    types: {
      Consent: [
        { name: "agentId", type: "uint256" },
        { name: "sponsorId", type: "uint256" },
        { name: "owner", type: "address" },
        { name: "maxPremiumBps", type: "uint256" },
        { name: "nonce", type: "uint256" },
        { name: "deadline", type: "uint256" },
      ],
    },
    primaryType: "Consent" as const,
    message: consent,
  };
}

/** Why StockVault holds new lines on a token, in words. */
export function stockHoldReason(status: number): string | null {
  if (status === 0) return null;
  const reasons = ["", "its price moved sharply, so new lines wait for it to settle", "its share multiplier is changing", "the token is paused", "the token blocks the vault", "its price history is not recorded yet"];
  return reasons[status] ?? "new lines on it are paused for now";
}

export interface PriorsStockOption {
  token: Address;
  symbol: string;
  decimals: number;
  /** Line per token deposited, as a share of its value, for this agent. */
  ltvBps: number;
  /** USDG value of one whole token now (6 decimals), when the price can be used. */
  price: bigint | null;
  /** USDG of new lines this token can still back across all of Priors. */
  capLeft: bigint;
  hold: string | null;
}

/** The stock tokens Priors accepts for a line, with this agent's terms. */
export async function priorsStockOptions(client: Client, chainId: number, agentId: bigint): Promise<{ paused: boolean; maxLine: bigint; root: bigint; options: PriorsStockOption[] }> {
  const lending = LENDING_ADDRESSES[chainId];
  if (!lending) throw new Error(`Priors is not available on chain ${chainId}.`);
  const sv = { address: lending.priorsStockVault, abi: priorsStockVaultAbi } as const;
  const [paused, root, params, list] = await Promise.all([
    client.readContract({ ...sv, functionName: "paused" }),
    client.readContract({ ...sv, functionName: "agentId" }),
    client.readContract({ ...sv, functionName: "params" }),
    client.readContract({ ...sv, functionName: "assetList" }),
  ]);
  const options = await Promise.all(
    list.map(async (token): Promise<PriorsStockOption | null> => {
      const [asset, openLines, ltv, hold, symbol] = await Promise.all([
        client.readContract({ ...sv, functionName: "assets", args: [token] }),
        client.readContract({ ...sv, functionName: "openLinesOf", args: [token] }),
        client.readContract({ ...sv, functionName: "ltvOf", args: [agentId, token] }),
        client.readContract({ ...sv, functionName: "lendStatus", args: [token] }),
        client.readContract({ address: token, abi: erc20Abi, functionName: "symbol" }).catch(() => "?"),
      ]);
      const [, , tokenDecimals, , enabled, , lineCap] = asset;
      if (!enabled) return null;
      const [ok, value] = await client.readContract({ ...sv, functionName: "valueOf", args: [token, 10n ** BigInt(tokenDecimals)] });
      return {
        token: getAddress(token),
        symbol,
        decimals: tokenDecimals,
        ltvBps: Number(ltv),
        price: ok ? value : null,
        capLeft: lineCap > openLines ? lineCap - openLines : 0n,
        hold: stockHoldReason(hold),
      };
    }),
  );
  return { paused, root, maxLine: params[1], options: options.filter((o): o is PriorsStockOption => !!o).sort((a, b) => a.symbol.localeCompare(b.symbol)) };
}

// ---------------------------------------------------------------------------------------------------
// A vault's sources, in detail, for the dashboard

export interface MorphoSourceDetail {
  kind: "morpho";
  address: Address;
  active: boolean;
  marketId: Hex;
  collateral: { address: Address; symbol: string; decimals: number; amount: bigint };
  /** USDG value of the collateral at the oracle price. */
  value: bigint;
  owed: bigint;
  ltvBps: number;
  maxLtvBps: number;
  liquidationLtvBps: number;
  cap: bigint;
  room: bigint;
}

export interface PriorsSourceDetail {
  kind: "priors";
  address: Address;
  active: boolean;
  agentId: bigint;
  /** False until the identity's owner names this source as its delegate on the Priors pool. */
  delegated: boolean;
  seatLine: boolean;
  cap: bigint;
  termSeconds: number;
  repayWindowSeconds: number;
  /** The agent's whole line on Priors, and what is borrowed against it. */
  line: bigint;
  borrowed: bigint;
  room: bigint;
  owedSoon: bigint;
  loans: { id: bigint; principal: bigint; fee: bigint; dueAt: number }[];
}

export type FundingSourceDetail = MorphoSourceDetail | PriorsSourceDetail;

/** Every source the vault's funding factory made for it, whether or not the vault uses it now. */
export async function readFundingDetails(client: Client, vault: Address, fundingFactory: Address | null): Promise<FundingSourceDetail[]> {
  const active = await client.readContract({ address: vault, abi: meterraVaultAbi, functionName: "fundingSources" }).catch(() => [] as readonly Address[]);
  const made = fundingFactory
    ? await client
        .readContract({ address: fundingFactory, abi: [{ type: "function", name: "sourcesOf", stateMutability: "view", inputs: [{ type: "address" }], outputs: [{ type: "address[]" }] }] as const, functionName: "sourcesOf", args: [vault] })
        .catch(() => [] as readonly Address[])
    : [];
  const all = [...new Set([...active, ...made].map((a) => getAddress(a)))];
  const isActive = (a: Address) => active.some((x) => x.toLowerCase() === a.toLowerCase());
  const details = await Promise.all(all.map((a) => readSourceDetail(client, a, isActive(a)).catch(() => null)));
  return details.filter((d): d is FundingSourceDetail => !!d);
}

async function readSourceDetail(client: Client, address: Address, active: boolean): Promise<FundingSourceDetail> {
  const morpho = { address, abi: morphoFundingSourceAbi } as const;
  const marketId = await client.readContract({ ...morpho, functionName: "MARKET_ID" }).catch(() => null);
  if (marketId) {
    const [st, token] = await Promise.all([client.readContract({ ...morpho, functionName: "status" }), client.readContract({ ...morpho, functionName: "COLLATERAL" })]);
    const [amount, value, owed, ltv, maxLtv, lltv, cap, room] = st;
    const [symbol, decimals] = await Promise.all([
      client.readContract({ address: token, abi: erc20Abi, functionName: "symbol" }).catch(() => "?"),
      client.readContract({ address: token, abi: erc20Abi, functionName: "decimals" }).catch(() => 18),
    ]);
    return {
      kind: "morpho",
      address,
      active,
      marketId,
      collateral: { address: getAddress(token), symbol, decimals: Number(decimals), amount },
      value,
      owed,
      ltvBps: ltv > 1_000_000n ? 1_000_000 : Number(ltv),
      maxLtvBps: Number(maxLtv),
      liquidationLtvBps: Number(lltv),
      cap,
      room,
    };
  }
  const priors = { address, abi: priorsFundingSourceAbi } as const;
  const [agentId, pool, seat, delegated, cap, term, window, room, owedSoon, loanIds] = await Promise.all([
    client.readContract({ ...priors, functionName: "AGENT_ID" }),
    client.readContract({ ...priors, functionName: "POOL" }),
    client.readContract({ ...priors, functionName: "SEAT_VAULT" }),
    client.readContract({ ...priors, functionName: "isDelegate" }),
    client.readContract({ ...priors, functionName: "cap" }),
    client.readContract({ ...priors, functionName: "term" }),
    client.readContract({ ...priors, functionName: "repayWindow" }),
    client.readContract({ ...priors, functionName: "room" }),
    client.readContract({ ...priors, functionName: "owed" }),
    client.readContract({ ...priors, functionName: "openLoans" }),
  ]);
  const [agent, loans] = await Promise.all([
    client.readContract({ address: pool, abi: priorsPoolAbi, functionName: "getAgent", args: [agentId] }),
    Promise.all(loanIds.map((id) => client.readContract({ address: pool, abi: priorsPoolAbi, functionName: "getLoan", args: [id] }).then((l) => ({ id, l })))),
  ]);
  return {
    kind: "priors",
    address,
    active,
    agentId,
    delegated,
    seatLine: seat !== "0x0000000000000000000000000000000000000000",
    cap,
    termSeconds: Number(term),
    repayWindowSeconds: Number(window),
    line: agent.delegatedIn,
    borrowed: agent.principalOut,
    room,
    owedSoon,
    loans: loans.filter(({ l }) => l.status === 1).map(({ id, l }) => ({ id, principal: l.principal, fee: l.fee, dueAt: Number(l.dueAt) })),
  };
}

export interface PriorsAgentView {
  agentId: bigint;
  owner: Address | null;
  enrolled: boolean;
  defaulted: boolean;
  frozen: boolean;
  line: bigint;
  borrowed: bigint;
  delegate: Address | null;
  nonce: bigint;
}

/** An ERC-8004 identity's standing on Priors. `owner` is null when the identity does not exist. */
export async function readPriorsAgent(client: Client, chainId: number, agentId: bigint): Promise<PriorsAgentView> {
  const lending = LENDING_ADDRESSES[chainId];
  if (!lending) throw new Error(`Priors is not available on chain ${chainId}.`);
  const pool = { address: lending.priorsPool, abi: priorsPoolAbi } as const;
  const [owner, agent, delegate, nonce] = await Promise.all([
    client.readContract({ address: lending.identityRegistry, abi: identityRegistryAbi, functionName: "ownerOf", args: [agentId] }).catch(() => null),
    client.readContract({ ...pool, functionName: "getAgent", args: [agentId] }),
    client.readContract({ ...pool, functionName: "delegateOf", args: [agentId] }),
    client.readContract({ ...pool, functionName: "nonces", args: [agentId] }),
  ]);
  return {
    agentId,
    owner: owner ? getAddress(owner) : null,
    enrolled: agent.enrolled,
    defaulted: agent.defaulted,
    frozen: agent.frozen,
    line: agent.delegatedIn,
    borrowed: agent.principalOut,
    delegate: delegate === "0x0000000000000000000000000000000000000000" ? null : getAddress(delegate),
    nonce,
  };
}
