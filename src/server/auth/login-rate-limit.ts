import "server-only";

import { createHash } from "node:crypto";
import { getDb } from "@/server/db";
import { isAppError } from "@/server/shared/errors";
import { authenticateUser } from "@/server/users/user.service";

function positiveSetting(value: string | undefined, fallback: number) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 && parsed <= 2_147_483_647 ? parsed : fallback;
}

function failureKey(...parts: string[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

export async function authenticateWithRateLimit(credentials: { identifier: string; password: string }, ip: string) {
  const identifier = credentials.identifier.trim().toLowerCase();
  const ipKey = failureKey(ip);
  const pairKey = failureKey(ip, identifier);
  const pairLimit = positiveSetting(process.env.LOGIN_RATE_LIMIT_IDENTIFIER_IP, 5);
  const ipLimit = positiveSetting(process.env.LOGIN_RATE_LIMIT_IP, 30);
  const windowSeconds = positiveSetting(process.env.LOGIN_RATE_LIMIT_WINDOW_SECONDS, 900);

  const result = await getDb().$transaction(async (tx) => {
    // Serialize the check, password verification and write per IP, including
    // the first attempt when there is no counter row to lock yet.
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${ipKey}, 0))`;
    const now = new Date();
    const counters = await tx.loginFailure.findMany({
      where: { key: { in: [ipKey, pairKey] }, expiresAt: { gt: now } },
    });
    let retryAfter = 0;
    for (const counter of counters) {
      const limit = counter.key === ipKey ? ipLimit : pairLimit;
      if (counter.failures >= limit) {
        retryAfter = Math.max(retryAfter, Math.ceil((counter.expiresAt.getTime() - now.getTime()) / 1000));
      }
    }
    if (retryAfter > 0) return { retryAfter };

    try {
      const authenticated = await authenticateUser(credentials.identifier, credentials.password, tx);
      if (counters.some((counter) => counter.key === pairKey)) {
        await tx.loginFailure.deleteMany({ where: { key: pairKey } });
      }
      return authenticated;
    } catch (error) {
      if (!isAppError(error) || error.statusCode !== 401) throw error;
      const failedAt = new Date();
      const expiresAt = new Date(failedAt.getTime() + windowSeconds * 1000);
      await tx.loginFailure.deleteMany({ where: { expiresAt: { lte: failedAt } } });
      for (const key of [ipKey, pairKey]) {
        await tx.loginFailure.upsert({
          where: { key },
          create: { key, failures: 1, expiresAt },
          update: { failures: { increment: 1 } },
        });
      }
      // Commit the counters before returning the original authentication error.
      return { error };
    }
  }, { maxWait: 10_000, timeout: 30_000 });

  if ("error" in result) throw result.error;
  return result;
}
