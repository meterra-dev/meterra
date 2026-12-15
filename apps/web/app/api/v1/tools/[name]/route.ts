import { TOOLS, callTool } from "meterra/tools";
import { hostedService, json } from "@/lib/hosted";

export const dynamic = "force-dynamic";

/** Runs one read-only tool. Tools that move money answer 403 with how to run them locally. */
export async function POST(request: Request, { params }: { params: Promise<{ name: string }> }) {
  const { name } = await params;
  const def = TOOLS.find((t) => t.name === name);
  if (!def) return json({ error: `No tool named ${name}`, code: "not_found" }, { status: 404 });
  if (def.local) {
    return json({ error: `${name} runs only next to the agent, where its key and records are.`, code: "local_only", hint: "Install Meterra on the agent's computer with the command on your dashboard: https://www.meterra.site/app" }, { status: 403 });
  }
  let body: unknown = {};
  const text = await request.text();
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      return json({ error: "Body must be JSON", code: "invalid_input" }, { status: 400 });
    }
  }
  const result = await callTool(hostedService(), def, body);
  const payload = JSON.parse(result.content[0]!.text);
  return json(payload, { status: result.isError ? (payload.code === "invalid_input" ? 400 : payload.code === "local_only" ? 403 : 502) : 200 });
}

export function GET() {
  return json({ error: "Use POST with a JSON body of tool arguments.", code: "method_not_allowed" }, { status: 405 });
}
