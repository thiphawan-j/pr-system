import "server-only";

import { AppError } from "@/server/shared/errors";

const minimumSecretLength = 32;

/** The shared secret, or null while the HR connection is switched off. */
export function getHrProvisioningSecret() {
  const secret = process.env.HR_PROVISIONING_SECRET?.trim();
  return secret && secret.length >= minimumSecretLength ? secret : null;
}

/** Once HR is connected, new accounts are created there and nowhere else. */
export function isUserCreationInHr() {
  return getHrProvisioningSecret() !== null;
}

/** Links into HR; only http(s) URLs from our own configuration. */
function getHrUrl(path: string) {
  try {
    const url = new URL(path, process.env.HR_APP_URL);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

export const getHrUsersUrl = () => getHrUrl("/hr/users");
export const getHrPasswordUrl = () => getHrUrl("/account/password");

export function assertLocalUserCreationAllowed() {
  if (isUserCreationInHr()) {
    throw new AppError("การสร้างผู้ใช้งานย้ายไปที่ระบบ HR แล้ว", 403, "MANAGED_BY_HR");
  }
}

export function assertNotManagedByHr(user: { hrUserId: string | null }) {
  if (user.hrUserId) {
    throw new AppError("บัญชีนี้จัดการจากระบบ HR กรุณาแก้ไขที่ระบบ HR", 409, "MANAGED_BY_HR");
  }
}
