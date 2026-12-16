# Running Meterra

These steps are for whoever operates Meterra itself. Agents and vault owners do not need them.

## 1. Deploy the factory

The factory creates every vault and records three roles:

| Role | What it can do |
| --- | --- |
| Admin | Change the settler, the fee collector and the fee (never above 1%). Cannot touch any vault's money. |
| Fee collector | Receives the 1% fee. Can be the admin. |
| Settler | Records a closed job's outcome and takes the fee. Can be the admin for now and changed later. |

From a clone of this repository (Node 20.10 or newer):

```
npm ci
npm run deploy
```

The command asks for the three addresses and, with hidden input, the private key of the wallet paying for gas. It checks
the network, the USDG contract and the wallet's ETH before sending anything, shows a summary, and only deploys after you type
`deploy`. It then reads every setting back from the chain, saves the details to `~/.meterra/deployments/<chain id>.json`
and publishes the source on the explorer. The explorer sometimes blocks scripted requests with a bot check; if publishing
fails, verify it on the explorer's contract page instead: "Verify & publish", method "Solidity (Standard JSON input)",
compiler v0.8.28+commit.7893614a, contract `src/MeterraFactory.sol:MeterraFactory`, and upload
`packages/mcp/verify/MeterraFactory.input.json`.

Use `METERRA_NETWORK=testnet` for the testnet, and `METERRA_RPC_URL` for a private RPC.

## 2. Record the address

Add the new address to `packages/core/src/deployments.ts` and push. The website, the CLI and the settle job all use it from
<<<<<<< HEAD
there, so nothing needs setting in Vercel. The mainnet factory is `0x7E663CcC6a2A726a2D505702D2cdABF3DE2699Fb`, and the backup-funding factory is
`0x4B2636A9771E465B51e511409BA78b48511D66Cd`.
=======
there, so nothing needs setting in Vercel. The mainnet factory is `0x7E663CcC6a2A726a2D505702D2cdABF3DE2699Fb`.
>>>>>>> main

Optional Vercel settings: `NEXT_PUBLIC_METERRA_FACTORY` to override the address, `NEXT_PUBLIC_SITE_URL` once the site has
its own domain (Vercel's production domain is used until then), and `METERRA_RPC_URL` for a private RPC.

## 3. Turn on settlement

The `Settle jobs` workflow runs every hour on GitHub Actions. It stays idle until the repository secret
`METERRA_SETTLER_KEY` holds the settler's private key. The settler wallet needs a little ETH for gas.

Each run settles closed jobs that closed at least 6 hours earlier and takes 1% of their delivered value. Jobs the owner
disputed are left alone. Run it by hand with "Run workflow", optionally as a dry run that only reports.

## 4. Publish the agent package

`meterra` is on npm and publishes through npm trusted publishing: on the package's npm settings, GitHub Actions is the
trusted publisher for `meterra-dev/meterra` and `publish.yml`, so no token is stored anywhere. To release, raise the
version in `packages/mcp/package.json`, push, and run the `Publish to npm` workflow. Agents install Meterra with
`npx -y meterra`.

## When the contracts change

Run `npm run abi -w @meterra/core` (after `forge build`) and `npm run verify-input -w meterra`, and commit both outputs. A
test fails if the published source no longer matches `contracts/src`.
