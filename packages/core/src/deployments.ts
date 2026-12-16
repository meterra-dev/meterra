import type { Address } from "viem";

/** Meterra factories deployed by the project, by chain id. */
export const FACTORY_ADDRESS: Record<number, Address> = {
  // Robinhood Chain mainnet, deployed December 15, 2026.
  4663: "0x7E663CcC6a2A726a2D505702D2cdABF3DE2699Fb",
<<<<<<< HEAD
};

/** Meterra backup-funding factories, by chain id. */
export const FUNDING_FACTORY_ADDRESS: Record<number, Address> = {
  // Robinhood Chain mainnet, deployed December 15, 2026.
  4663: "0x4B2636A9771E465B51e511409BA78b48511D66Cd",
};

/** Lending protocols that backup funding draws on, by chain id. */
export const LENDING_ADDRESSES: Record<
  number,
  { morpho: Address; priorsPool: Address; priorsSeatVault: Address; priorsStockVault: Address; identityRegistry: Address }
> = {
  4663: {
    // Morpho Blue, the canonical contract (also used by Longbow's markets).
    morpho: "0x9D53d5E3bd5E8d4Cbfa6DB1ca238AEA02E651010",
    // Priors CreditPoolV2 and its backers.
    priorsPool: "0x281210097f0de7A8FB6F87310AF0f089c9C8DE21",
    priorsSeatVault: "0xC999014C6218EC41f0aE412d49AE8f2aA4c539fD",
    priorsStockVault: "0xbEcd07EC689988e16b870C121756C4c2C8cb02B6",
    // ERC-8004 identity registry.
    identityRegistry: "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432",
  },
=======
>>>>>>> main
};
