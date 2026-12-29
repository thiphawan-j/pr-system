import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import { SignJWT } from "jose";
import type { SessionUser } from "../../src/lib/types";
import { getSessionFromToken, signSession, verifySession } from "../../src/server/auth/session";

test("legacy JWTs match version zero only and malformed version claims are rejected", async () => {
  const previous = globalThis.prismaClientSingleton;
  const previousSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = "isolated-session-version-test";
  const user: SessionUser = {
    id: "test-user", name: "Test", employeeCode: "E1", email: "test@example.test",
    phone: null, username: "test", department: "Operations", role: "EMPLOYEE", title: null,
  };
  let sessionVersion = 0;
  let reads = 0;
  globalThis.prismaClientSingleton = { user: {
    findUnique: async () => {
      reads++;
      return { ...user, isActive: true, sessionVersion };
    },
  } } as unknown as PrismaClient;
  try {
    const sign = (claims: Record<string, unknown>) => new SignJWT(claims)
      .setProtectedHeader({ alg: "HS256" }).setExpirationTime("1h")
      .sign(new TextEncoder().encode(process.env.JWT_SECRET));
    const legacy = await sign(user);
    assert.deepEqual(await getSessionFromToken(legacy), user);
    assert.equal(reads, 1);
    sessionVersion = 1;
    assert.equal(await getSessionFromToken(legacy), null);
    const token = await signSession(user, 1);
    assert.equal((await verifySession(token))?.sessionVersion, 1);
    assert.deepEqual(await getSessionFromToken(token), user);
    for (const sv of [null, "1", -1, 1.5]) {
      assert.equal(await getSessionFromToken(await sign({ ...user, sv })), null);
    }
    assert.equal(reads, 3);
  } finally {
    globalThis.prismaClientSingleton = previous;
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  }
});
