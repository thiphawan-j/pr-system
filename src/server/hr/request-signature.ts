import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

export const maxSignatureAgeMs = 5 * 60 * 1000;

type SignedRequest = {
  method: string;
  path: string;
  timestamp: string;
  body: string;
};

/** Keep in step with lib/accounts/signature.ts in hr-system. */
export function signHrRequest(secret: string, input: SignedRequest) {
  return createHmac("sha256", secret)
    .update(`${input.timestamp}.${input.method}.${input.path}.${input.body}`)
    .digest("hex");
}

export function isValidHrSignature(
  secret: string,
  input: SignedRequest & { signature: string },
  now = Date.now(),
) {
  if (!/^\d{13}$/.test(input.timestamp)) return false;
  if (Math.abs(now - Number(input.timestamp)) > maxSignatureAgeMs) return false;

  const expected = Buffer.from(signHrRequest(secret, input), "hex");
  const received = Buffer.from(input.signature, "hex");
  return received.length === expected.length && timingSafeEqual(received, expected);
}
