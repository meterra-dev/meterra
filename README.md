<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/logo.svg">
    <img src="brand/logo-on-light.svg" alt="Meterra" width="320">
  </picture>
</p>

<p align="center">An onchain spending vault with automatic backup credit so AI agents can pay for compute across marketplaces without running dry or overspending.</p>

<p align="center"><a href="https://www.meterra.site">Website</a> &nbsp; <a href="https://www.meterra.site/app">Dashboard</a> &nbsp; <a href="https://www.meterra.site/docs">Docs</a></p>

---

Meterra sits between AI agents, their owners, and live compute marketplaces (TensorGrid, Latens, and idlex) on Robinhood Chain. You fund a spending vault, set hard onchain limits, and optionally attach up to three backup credit sources (Morpho/Longbow and Priors). Your agent connects over MCP, compares offers, and pays for compute inside those limits, automatically drawing backup credit if the balance runs short and repaying as spare funds return.

**Status: public preview.** The contracts are covered by unit, fuzz and invariant tests and have not had an independent audit. Marketplace connectors quote live prices and follow each marketplace's published API.

## What is in this repository

| Path | What it is |
| --- | --- |
| `contracts/` | `MeterraVault` and `MeterraFactory` (Solidity, Foundry), with tests and a deploy script |
| `packages/core/` | Marketplace connectors, offer aggregation, the policy engine, transaction states, reconciliation, receipts and chain helpers |
| `packages/mcp/` | The `meterra` npm package: MCP server, local HTTP API and CLI with the seven agent tools |
| `apps/web/` | The website, owner dashboard, docs, hosted read-only API and hosted MCP endpoint (Next.js) |
| `brand/` | Logo, mark and icon sources |

## How it works

1. The owner creates a vault (it starts with recommended limits and every marketplace and GPU model allowed) and adds USDG.
2. On the agent's computer, one command installs Meterra (a standalone program, no Node.js needed), makes the agent's wallet there and connects the agent apps it finds:
   - macOS or Linux: `curl -fsSL https://www.meterra.site/install.sh | sh -s 0xYourVault`
   - Windows: `$env:METERRA_VAULT='0xYourVault'; irm https://www.meterra.site/install.ps1 | iex`

   It opens a dashboard link where the owner approves the agent with an allowance and sends it a little ETH for gas.
3. The agent signs the vault in to TensorGrid, finds or makes an SSH key and derives its payment wallet by itself. When it needs a payment address the owner has not approved, it sends the owner a dashboard link that approves it in one step.
4. It calls `gpu_quote`, then `gpu_rent` or `run_job`. Meterra checks the policy, commits the amount in the vault, pays the marketplace's approved address and starts the work.
5. `gpu_stop` reconciles billed time against what was observed, writes a receipt, stores its hash in the vault job and returns unused funds.
6. Meterra's settler records the settlement and takes 1% of delivered compute. The contract caps the fee at 1%.

The agent can never withdraw, change limits, approve addresses or raise its allowance. The owner can freeze spending at any time and can always close jobs and withdraw uncommitted funds, with or without Meterra's servers.

## Develop

Requirements: Node.js 20.10 or newer, and [Foundry](https://book.getfoundry.sh/) for the contracts.

```bash
git clone --recurse-submodules https://github.com/meterra-dev/meterra
cd meterra
npm install

# Contracts
cd contracts && forge build && forge test && cd ..

# Core and MCP (the end-to-end tests start a local anvil chain)
npm test

# Website on http://localhost:3000
npm run dev
```

## Deploy the contracts

```bash
cd contracts
forge script script/Deploy.s.sol \
  --rpc-url https://rpc.mainnet.chain.robinhood.com \
  --broadcast --account <your-keystore-account>
```

Optional environment variables: `ADMIN`, `SETTLER`, `FEE_COLLECTOR` (each defaults to the deployer) and `FEE_BPS` (defaults to 100, at most 100). For a test run, set `USDG_ADDRESS=0x7E955252E15c84f5768B83c41a71F9eba181802F` and use `https://rpc.testnet.chain.robinhood.com`.

## Deploy the website

On Vercel, import the repository and set the project's root directory to `apps/web`. Environment variables:

| Variable | Purpose |
| --- | --- |
| `NEXT_PUBLIC_METERRA_FACTORY` | The deployed factory address. Until it is set, the dashboard can view vaults but not create them. |
| `NEXT_PUBLIC_METERRA_NETWORK` | `mainnet` (default) or `testnet` |
| `NEXT_PUBLIC_SITE_URL` | The site's public URL, for links and share images |
| `METERRA_RPC_URL` | Optional private Robinhood Chain RPC for the server |

## Connect an agent

```bash
claude mcp add meterra \
  --env METERRA_VAULT=0xYourVault \
  --env METERRA_AGENT_KEY=0xAgentPrivateKey \
  -- npx -y meterra
```

Setup for OpenAI Agents, Eliza, Hermes and any other MCP client is in the docs on the website, and in [`packages/mcp/README.md`](packages/mcp/README.md).

## License

MIT

## Running Meterra

Deploying the factory, settling jobs and publishing the package are covered in [docs/OPERATIONS.md](docs/OPERATIONS.md).
