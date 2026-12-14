import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { createMcpServer } from "meterra/server";
import { hostedService } from "@/lib/hosted";

export const dynamic = "force-dynamic";

/**
 * Hosted MCP endpoint (Streamable HTTP, stateless). It lists all seven tools; the ones that move money
 * explain how to run them locally, since spending needs the agent's own key.
 */
async function handle(request: Request): Promise<Response> {
  const server = createMcpServer(hostedService());
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  try {
    return await transport.handleRequest(request);
  } finally {
    void server.close();
  }
}

export const POST = handle;
export const GET = handle;
export const DELETE = handle;
