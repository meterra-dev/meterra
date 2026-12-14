/** Talks to the built CLI as a real MCP client would, over stdio. Run `npm run build` first. */
import { describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const CLI = join(__dirname, "../dist/cli.js");

describe.skipIf(!existsSync(CLI))("MCP over stdio", () => {
  it("lists the seven tools with schemas and answers calls", async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [CLI],
      // No vault and no key: the server must still start and explain what is missing.
      env: { PATH: process.env.PATH ?? "", METERRA_RPC_URL: "http://127.0.0.1:9" },
      stderr: "pipe",
    });
    const client = new Client({ name: "test", version: "1.0.0" });
    await client.connect(transport);
    try {
      expect(client.getServerVersion()).toMatchObject({ name: "meterra" });
      expect(client.getInstructions()).toMatch(/gpu_quote/);
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual(["gpu_quote", "gpu_rent", "gpu_status", "gpu_stop", "receipts", "run_job", "vault"]);
      const rent = tools.find((t) => t.name === "gpu_rent")!;
      expect(rent.inputSchema.required).toEqual(["offer_id", "duration_minutes"]);
      expect(rent.annotations?.readOnlyHint).toBe(false);
      expect(tools.find((t) => t.name === "gpu_quote")!.annotations?.readOnlyHint).toBe(true);

      const vault = await client.callTool({ name: "vault", arguments: {} });
      expect(vault.isError).toBe(true);
      expect(JSON.parse((vault.content as { text: string }[])[0]!.text)).toMatchObject({ code: "no_vault" });

      const rentCall = await client.callTool({ name: "gpu_rent", arguments: { offer_id: "latens:x", duration_minutes: 60 } });
      expect(rentCall.isError).toBe(true);
      expect(JSON.parse((rentCall.content as { text: string }[])[0]!.text)).toMatchObject({ code: "no_vault" });

      const bad = await client.callTool({ name: "gpu_quote", arguments: { max_hourly_usdg: "lots" } });
      expect(bad.isError).toBe(true);
    } finally {
      await client.close();
    }
  }, 30_000);
});
