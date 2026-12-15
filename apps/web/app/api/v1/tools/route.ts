import { z } from "zod";
import { TOOLS } from "meterra/tools";
import { json } from "@/lib/hosted";

export const dynamic = "force-static";

/** The seven agent tools, with their input schemas. */
export function GET() {
  return json(
    {
      tools: TOOLS.map((t) => ({
        name: t.name,
        title: t.title,
        description: t.description,
        moves_money: t.spends,
        available_here: !t.local,
        input_schema: z.toJSONSchema(z.object(t.inputSchema), { io: "input" }),
      })),
      note: "Tools that move money or need the agent's local records run only on the agent's computer (install: https://www.meterra.site/docs#connect). This hosted API serves the others.",
    },
    { cache: "public, max-age=300" },
  );
}
