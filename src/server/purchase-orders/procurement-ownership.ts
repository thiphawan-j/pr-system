import { AppError } from "@/server/shared/errors";

export function poOwnsProcurement() {
  return process.env.PO_WORKSPACE_ENABLED?.trim().toLowerCase() === "true";
}

/** Cross-app links use only a trusted deployment origin and a typed internal path. */
function poWorkspaceUrl(resource: "purchase-requests" | "purchase-orders", id: string, configuredOrigin?: string): string | null {
  if (!poOwnsProcurement() || !configuredOrigin || !/^[A-Za-z0-9_-]+$/.test(id)) return null;
  try {
    const origin = new URL(configuredOrigin);
    if (!["http:", "https:"].includes(origin.protocol) || origin.username || origin.password ||
      origin.pathname !== "/" || origin.search || origin.hash) return null;
    return new URL(`/${resource}/${id}`, origin.origin).href;
  } catch {
    return null;
  }
}

export function poReceivingUrl(requestId: string, configuredOrigin = process.env.PO_APP_URL): string | null {
  return poWorkspaceUrl("purchase-requests", requestId, configuredOrigin);
}

export function poManagementUrl(orderId: string, configuredOrigin = process.env.PO_APP_URL): string | null {
  return poWorkspaceUrl("purchase-orders", orderId, configuredOrigin);
}

/** Opt-in deployment boundary. Restart every legacy PR instance at cutover. */
export function assertLegacyProcurementWriter() {
  if (poOwnsProcurement()) {
    throw new AppError(
      "ฝ่ายจัดซื้อและการรับสินค้าได้ย้ายไประบบ PO แล้ว กรุณาดำเนินการในระบบ PO",
      409,
      "PO_WORKSPACE_OWNS_PROCUREMENT",
    );
  }
}
