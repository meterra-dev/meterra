import { defineChain, type Address } from "viem";

/** Robinhood Chain mainnet: an Arbitrum Orbit L2 with ETH as the gas token. */
export const robinhoodChain = defineChain({
  id: 4663,
  name: "Robinhood Chain",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: ["https://rpc.mainnet.chain.robinhood.com"] } },
  blockExplorers: { default: { name: "Blockscout", url: "https://robinhoodchain.blockscout.com" } },
});

/** Robinhood Chain testnet. */
export const robinhoodTestnet = defineChain({
  id: 46630,
  name: "Robinhood Chain Testnet",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: ["https://rpc.testnet.chain.robinhood.com"] } },
  blockExplorers: { default: { name: "Explorer", url: "https://explorer.testnet.chain.robinhood.com" } },
  testnet: true,
});

/** CAIP-2 id used by x402 for Robinhood Chain mainnet. */
export const ROBINHOOD_CAIP2 = "eip155:4663";

/** USDG (Global Dollar) on each network. EIP-712 domain: name "Global Dollar", version "1". */
export const USDG_ADDRESS: Record<number, Address> = {
  4663: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
  46630: "0x7E955252E15c84f5768B83c41a71F9eba181802F",
};

export const USDG_EIP712_DOMAIN = { name: "Global Dollar", version: "1" } as const;

export function explorerTxUrl(hash: string, chainId = 4663): string {
  const base = chainId === 4663 ? robinhoodChain.blockExplorers.default.url : robinhoodTestnet.blockExplorers.default.url;
  return `${base}/tx/${hash}`;
}

export function explorerAddressUrl(address: string, chainId = 4663): string {
  const base = chainId === 4663 ? robinhoodChain.blockExplorers.default.url : robinhoodTestnet.blockExplorers.default.url;
  return `${base}/address/${address}`;
}
