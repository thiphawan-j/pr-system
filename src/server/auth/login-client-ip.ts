import { isIP } from "node:net";

// Caddy is the only proxy in front of the app. Trust only the address it appended.
export function getLoginClientIp(headers: Headers) {
  const forwarded = headers.get("x-forwarded-for");
  const address = forwarded?.split(",").at(-1)?.trim();
  return address && isIP(address) ? address : "unknown";
}
