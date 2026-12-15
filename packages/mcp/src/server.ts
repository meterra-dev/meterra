import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { MeterraService } from "./service";
import { TOOLS, callTool } from "./tools";
import { toJson } from "./format";

export const SERVER_INFO = { name: "meterra", version: "0.2.1" } as const;

const INSTRUCTIONS = `Meterra lets you buy GPU compute across marketplaces within a budget your owner set on chain.
Typical flow: vault (see your limits) -> gpu_quote (compare offers) -> gpu_rent or run_job -> gpu_status -> gpu_stop -> receipts.
You cannot raise your own limits, add payment addresses or withdraw funds; ask the owner for that.
Always stop rentals you no longer need: unused committed funds return to the vault when you do.`;

/** Builds an MCP server exposing the seven Meterra tools. Hosted servers answer spending tools with a pointer to the local server. */
export function createMcpServer(service: MeterraService): McpServer {
  const server = new McpServer(SERVER_INFO, { instructions: INSTRUCTIONS, capabilities: { tools: {} } });
  for (const def of TOOLS) {
    server.registerTool(
      def.name,
      {
        title: def.title,
        description: service.hosted && def.local ? `${def.description} On this hosted server it explains how to run it locally instead, since it needs your agent key or local records.` : def.description,
        inputSchema: def.inputSchema as z.ZodRawShape,
        annotations: { title: def.title, ...def.annotations },
      },
      async (args: unknown) => {
        if (service.hosted && def.local) {
          return {
            content: [
              {
                type: "text" as const,
                text: toJson({
                  error: "This tool runs only next to your agent; this hosted Meterra server is read-only.",
                  code: "local_only",
                  hint: "Run the Meterra MCP server next to your agent with your agent key: npx -y meterra. Setup guide: https://github.com/meterra-dev/meterra#connect-an-agent",
                }),
              },
            ],
            isError: true,
          };
        }
        return callTool(service, def, args);
      },
    );
  }
  return server;
}
