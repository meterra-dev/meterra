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
and publishes the source on the explorer. If publishing fails, run `npx -y meterra verify-factory <address>` later.

Use `METERRA_NETWORK=testnet` for the testnet, and `METERRA_RPC_URL` for a private RPC.

## 2. Point the website at it

In Vercel, set:

- `NEXT_PUBLIC_METERRA_FACTORY`: the factory address. The dashboard can create vaults and the main button becomes "Open dashboard".
- `NEXT_PUBLIC_SITE_URL`: the site's address, used for canonical links and the sitemap.
- `METERRA_RPC_URL`: optional, a private RPC for the hosted API.

## 3. Turn on settlement

The `Settle jobs` workflow runs every hour on GitHub Actions. It stays idle until both are set in the repository settings:

- Variable `METERRA_FACTORY`: the factory address.
- Secret `METERRA_SETTLER_KEY`: the settler's private key. The settler wallet needs a little ETH for gas.

Each run settles closed jobs that closed at least 24 hours earlier and takes 1% of their delivered value. Jobs the owner
disputed are left alone. Run it by hand with "Run workflow", optionally as a dry run that only reports.

## 4. Publish the agent package

Add an npm automation token as the repository secret `NPM_TOKEN`, then run the `Publish to npm` workflow. Agents install
Meterra with `npx -y meterra`.

## When the contracts change

Run `npm run abi -w @meterra/core` (after `forge build`) and `npm run verify-input -w meterra`, and commit both outputs. A
test fails if the published source no longer matches `contracts/src`.
