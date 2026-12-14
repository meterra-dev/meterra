import "server-only";
import { MeterraService } from "meterra/service";
import { describeError } from "meterra/tools";
import { toJson } from "meterra/format";
import { NETWORK, RPC_URL } from "./site";

let service: MeterraService | undefined;

/** The hosted service: reads marketplaces and vaults, never spends. */
export function hostedService(): MeterraService {
  service ??= new MeterraService({ hosted: true, network: NETWORK, rpcUrl: RPC_URL });
  return service;
}

const STATUS: Record<string, number> = {
  invalid_input: 400,
  no_vault: 400,
  not_found: 404,
  local_only: 403,
  unsupported: 422,
};

export function json(body: unknown, init: { status?: number; cache?: string } = {}): Response {
  return new Response(toJson(body), {
    status: init.status ?? 200,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": init.cache ?? "no-store",
      "access-control-allow-origin": "*",
    },
  });
}

export function errorResponse(error: unknown): Response {
  const d = describeError(error);
  return json(d, { status: STATUS[d.code] ?? (d.code === "vault_reverted" ? 400 : 502) });
}
