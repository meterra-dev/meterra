import type { Address, Hex } from "viem";
import { ROBINHOOD_CAIP2, USDG_ADDRESS } from "../chain.js";
import { asArray, asRecord, base64Json, fromBase64Json, num, str } from "./base.js";

/** One payment option from an x402 `402 Payment Required` answer. */
export interface X402Accept {
  scheme: string;
  network: string;
  asset: Address;
  payTo: Address;
  amount: bigint;
  extra: Record<string, unknown>;
}

/**
 * Reads the payment options from a 402 answer: the v1 JSON body, or the v2 `PAYMENT-REQUIRED` header
 * when the body has none. Only USDG on Robinhood Chain is accepted; anything else is dropped, so
 * Meterra never signs for another chain or token by mistake.
 */
export function parse402(body: unknown, headers?: Headers): X402Accept[] {
  let accepts = asArray(asRecord(body).accepts);
  if (accepts.length === 0 && headers) {
    const header = headers.get("payment-required");
    if (header) {
      try {
        accepts = asArray(asRecord(fromBase64Json(header)).accepts);
      } catch {
        accepts = [];
      }
    }
  }
  const usdg = USDG_ADDRESS[4663]!.toLowerCase();
  const out: X402Accept[] = [];
  for (const raw of accepts) {
    const a = asRecord(raw);
    const network = str(a.network) ?? "";
    const asset = (str(a.asset) ?? "") as Address;
    const payTo = (str(a.payTo) ?? str(a.pay_to) ?? "") as Address;
    const amountText = str(a.maxAmountRequired) ?? str(a.amount) ?? (num(a.amount) !== null ? String(num(a.amount)) : null);
    if (network !== ROBINHOOD_CAIP2 || asset.toLowerCase() !== usdg || !/^0x[0-9a-fA-F]{40}$/.test(payTo)) continue;
    if (!amountText || !/^\d+$/.test(amountText)) continue;
    out.push({ scheme: str(a.scheme) ?? "", network, asset, payTo, amount: BigInt(amountText), extra: asRecord(a.extra) });
  }
  return out;
}

/** Builds the v1 `X-PAYMENT` header for a signed `exact` (EIP-3009) payment. */
export function xPaymentHeader(params: {
  signature: Hex;
  authorization: Record<string, unknown>;
  quoteToken?: string | null;
}): string {
  const authorization = Object.fromEntries(
    Object.entries(params.authorization).map(([k, v]) => [k, typeof v === "bigint" ? v.toString() : String(v)]),
  );
  return base64Json({
    x402Version: 1,
    scheme: "exact",
    network: ROBINHOOD_CAIP2,
    payload: {
      signature: params.signature,
      authorization,
      ...(params.quoteToken ? { quote_token: params.quoteToken } : {}),
    },
  });
}

/** Checks the typed data a marketplace asks us to sign really is a USDG transfer of the quoted amount. */
export function assertUsdgAuthorization(typedData: unknown, expected: { payTo: Address; amount: bigint; from: Address }): void {
  const td = asRecord(typedData);
  const domain = asRecord(td.domain);
  const message = asRecord(td.message);
  const usdg = USDG_ADDRESS[4663]!.toLowerCase();
  const problems: string[] = [];
  if (str(td.primaryType) !== "TransferWithAuthorization") problems.push("primaryType is not TransferWithAuthorization");
  if (String(domain.verifyingContract ?? "").toLowerCase() !== usdg) problems.push("token is not USDG");
  if (Number(domain.chainId) !== 4663) problems.push("chain is not Robinhood Chain");
  if (String(message.to ?? "").toLowerCase() !== expected.payTo.toLowerCase()) problems.push("recipient differs from the quote");
  if (String(message.from ?? "").toLowerCase() !== expected.from.toLowerCase()) problems.push("payer differs");
  if (String(message.value ?? "") !== expected.amount.toString()) problems.push("amount differs from the quote");
  if (problems.length) throw new Error(`Refusing to sign the payment: ${problems.join(", ")}.`);
}
