# meterra

MCP server and CLI that let an AI agent buy GPU compute on TensorGrid, Latens and idlex, paid in USDG from an owner-controlled Meterra vault on Robinhood Chain. The vault enforces the owner's limits; the agent's key only opens, pays and closes its own jobs within them.

Public preview: the contracts are tested but not yet audited.

## Install

On the computer where your agent runs. No Node.js needed:

```sh
# macOS or Linux
curl -fsSL https://www.meterra.site/install.sh | sh -s 0xYourVault

# Windows (PowerShell)
$env:METERRA_VAULT='0xYourVault'; irm https://www.meterra.site/install.ps1 | iex
```

This installs the `meterra` program, makes the agent's wallet on that computer, connects Claude Code, Claude Desktop, Cursor, Windsurf, Codex and Hermes if they are installed, and opens a link where the vault owner approves the agent. Any other MCP client runs the command `meterra`. With Node.js, `npx -y meterra setup 0xYourVault` does the same.

## Tools

| Tool | Moves money | What it does |
| --- | --- | --- |
| `gpu_quote` | No | Compare offers across marketplaces, with an estimated total and whether the vault's policy allows each |
| `gpu_rent` | Yes | Check policy, commit funds, pay the approved address and start a rental |
| `run_job` | Yes | Run one image, text or embeddings job, never above the price you set |
| `gpu_status` | No | Rental or job state, SSH details, billed time, output, and the on-chain record |
| `gpu_stop` | Yes | Stop a rental, reconcile, write the receipt and close the vault job |
| `receipts` | No | Receipts and whether each matches the hash recorded on chain |
| `vault` | No | Balance, limits, what is left today and what this agent can spend now |

## Commands

```
meterra setup 0xYourVault      Set up this computer's agent for a vault
meterra                        MCP server on stdio
meterra serve                  The same tools as a local HTTP API on 127.0.0.1:8402
meterra quote --gpu H100 --minutes 120
meterra vault
meterra update                 Install the latest version
meterra doctor                 Check the RPC, gas, vault, limits and marketplaces, with one link
                               for any payment address the owner still needs to approve
meterra tensorgrid-key         Sign the vault in to TensorGrid now (rentals do this by themselves)
```

## Settings

All optional after `meterra setup`, which saves the vault and the agent key in `~/.meterra`. Environment variables override them.

| Variable | Required | Purpose |
| --- | --- | --- |
| `METERRA_VAULT` | No | Vault address |
| `METERRA_AGENT_KEY` | No | Agent wallet key. Needs a little ETH for gas; never holds the budget |
| `METERRA_SSH_PUBLIC_KEY` | No | SSH key for rentals. Defaults to yours in `~/.ssh`, or one Meterra makes in `~/.meterra/ssh` |
| `METERRA_RPC_URL` | No | Robinhood Chain RPC |
| `METERRA_NETWORK` | No | `mainnet` or `testnet` |
| `TENSORGRID_API_KEY` | No | TensorGrid key. Meterra signs the vault in by itself on first use and keeps the key locally |
| `METERRA_PAYER_KEY` | No | Wallet for x402 payments. Defaults to one derived from the agent key |
| `METERRA_DASHBOARD_URL` | No | Dashboard that approval links open (defaults to the Meterra dashboard) |
| `IDLEX_API_KEY` | No | idlex builder key for jobs paid from Compute Pass credits |

Transaction records, including rental access tokens, are kept in `~/.meterra/<vault>/transactions.json`, and the TensorGrid key in `~/.meterra/<vault>/tensorgrid.json`, both readable only by your user. Nothing is sent anywhere else.

When a purchase needs a payment address the owner has not approved yet, nothing is paid and the tool answers with `approval_needed` and an `approve_url`. The agent sends that link to its owner; it opens the dashboard on that address, and one confirmation approves it.

Website and dashboard: https://www.meterra.site
Docs: https://www.meterra.site/docs
Source: https://github.com/meterra-dev/meterra
