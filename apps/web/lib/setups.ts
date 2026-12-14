/** Agent framework setup snippets, shared by the home page and the docs. */
export const SETUPS = [
  {
    id: "claude",
    label: "Claude Code",
    code: `claude mcp add meterra \\
  --env METERRA_VAULT=0xYourVault \\
  --env METERRA_AGENT_KEY=0xAgentPrivateKey \\
  -- npx -y meterra`,
    note: "Claude Code starts the server when it needs it. Run /mcp in Claude Code to check it is connected.",
  },
  {
    id: "openai",
    label: "OpenAI Agents",
    code: `from agents import Agent
from agents.mcp import MCPServerStdio

meterra = MCPServerStdio(params={
    "command": "npx",
    "args": ["-y", "meterra"],
    "env": {"METERRA_VAULT": "0xYourVault", "METERRA_AGENT_KEY": "0xAgentPrivateKey"},
})

agent = Agent(name="Trainer", mcp_servers=[meterra])`,
    note: "Uses the OpenAI Agents SDK's MCP support. Wrap your run in an async with block on the server so it starts and stops cleanly.",
  },
  {
    id: "eliza",
    label: "Eliza",
    code: `"plugins": ["@elizaos/plugin-mcp"],
"settings": {
  "mcp": {
    "servers": {
      "meterra": {
        "type": "stdio",
        "command": "npx",
        "args": ["-y", "meterra"],
        "env": { "METERRA_VAULT": "0xYourVault", "METERRA_AGENT_KEY": "0xAgentPrivateKey" }
      }
    }
  }
}`,
    note: "Add both keys to your character file and install the plugin with bun add @elizaos/plugin-mcp.",
  },
  {
    id: "hermes",
    label: "Hermes",
    code: `mcp_servers:
  meterra:
    command: "npx"
    args: ["-y", "meterra"]
    env:
      METERRA_VAULT: "0xYourVault"
      METERRA_AGENT_KEY: "0xAgentPrivateKey"`,
    note: "Add this to ~/.hermes/config.yaml and restart Hermes. Hermes passes only the env values written here to the server, so the agent key goes in this block; keep the file private.",
  },
  {
    id: "other",
    label: "Any MCP client",
    code: `{
  "mcpServers": {
    "meterra": {
      "command": "npx",
      "args": ["-y", "meterra"],
      "env": {
        "METERRA_VAULT": "0xYourVault",
        "METERRA_AGENT_KEY": "0xAgentPrivateKey"
      }
    }
  }
}`,
    note: "The standard MCP configuration. No MCP support? Run npx -y meterra serve for the same tools over a local HTTP API.",
  },
] as const;
