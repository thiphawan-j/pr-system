import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import { getLoginClientIp } from "../../src/server/auth/login-client-ip";
import { authenticateWithRateLimit } from "../../src/server/auth/login-rate-limit";
import { hashPassword } from "../../src/server/auth/password";
import { AppError } from "../../src/server/shared/errors";

test("login uses only the rightmost forwarded address and falls back to unknown", () => {
  for (const [header, expected] of [
    ["198.51.100.1, 192.0.2.15", "192.0.2.15"],
    ["2001:db8::1", "2001:db8::1"],
    ["192.0.2.12, ", "unknown"],
    ["bad address", "unknown"],
    ["", "unknown"],
  ]) {
    assert.equal(getLoginClientIp(new Headers({ "X-Forwarded-For": header })), expected);
  }
  assert.equal(getLoginClientIp(new Headers()), "unknown");
});

test("only 401s count, success resets the pair, and expired counters are discarded", async (t) => {
  const previous = globalThis.prismaClientSingleton;
  const settings = ["LOGIN_RATE_LIMIT_IDENTIFIER_IP", "LOGIN_RATE_LIMIT_IP", "LOGIN_RATE_LIMIT_WINDOW_SECONDS"];
  const original = settings.map((key) => process.env[key]);
  t.after(() => {
    globalThis.prismaClientSingleton = previous;
    settings.forEach((key, index) => {
      if (original[index] === undefined) delete process.env[key];
      else process.env[key] = original[index];
    });
  });
  process.env.LOGIN_RATE_LIMIT_IDENTIFIER_IP = "2";
  process.env.LOGIN_RATE_LIMIT_IP = "4";
  process.env.LOGIN_RATE_LIMIT_WINDOW_SECONDS = "60";
  type Counter = { key: string; failures: number; expiresAt: Date };
  const rows = new Map<string, Counter>();
  const user = { id: "u1", isActive: true, sessionVersion: 0, passwordHash: await hashPassword("ValidPass1!") };
  const tx = {
    $queryRaw: async () => [],
    user: { findFirst: async ({ where }: { where: { OR: Record<string, string>[] } }) => {
      const values = where.OR.flatMap((condition) => Object.values(condition));
      return values.some((value) => ["alice", "alice@example.test", "0812345678"].includes(value)) ? user : null;
    } },
    loginFailure: {
      findMany: async ({ where }: { where: { key: { in: string[] }; expiresAt: { gt: Date } } }) =>
        [...rows.values()].filter((row) => where.key.in.includes(row.key) && row.expiresAt > where.expiresAt.gt),
      deleteMany: async ({ where }: { where: { key?: string; expiresAt?: { lte: Date } } }) => {
        for (const [key, row] of rows) {
          if (key === where.key || (where.expiresAt && row.expiresAt <= where.expiresAt.lte)) rows.delete(key);
        }
      },
      upsert: async ({ create, update }: { create: Counter; update: { failures: { increment: number } } }) => {
        const current = rows.get(create.key);
        if (current) current.failures += update.failures.increment;
        else rows.set(create.key, create);
      },
    },
  };
  globalThis.prismaClientSingleton = {
    $transaction: async (callback: (transaction: typeof tx) => unknown) => callback(tx),
  } as unknown as PrismaClient;
  const login = (identifier: string, password = "WrongPass1!") =>
    authenticateWithRateLimit({ identifier, password }, "192.0.2.1");
  const fails = (identifier: string) => assert.rejects(login(identifier), (error) => error instanceof AppError && error.statusCode === 401);

  user.isActive = false;
  await assert.rejects(login("Alice"), (error) =>
    error instanceof AppError && error.statusCode === 401 && error.message === "ข้อมูลเข้าสู่ระบบหรือรหัสผ่านไม่ถูกต้อง");
  assert.equal(rows.size, 2);
  await assert.rejects(login("Alice", "ValidPass1!"), (error) =>
    error instanceof AppError && error.statusCode === 403 && error.message === "บัญชีผู้ใช้งานนี้ถูกปิดการใช้งาน");
  assert.equal(rows.size, 2);
  assert.ok([...rows.values()].every((row) => row.failures === 1));
  user.isActive = true;
  await login("alice", "ValidPass1!");
  assert.equal(rows.size, 1);
  await fails(" ALICE ");
  await fails("alice");
  const blocked = await login("Alice", "ValidPass1!");
  assert.ok("retryAfter" in blocked && blocked.retryAfter === 60);
  assert.ok("retryAfter" in await login("081-234 5678", "ValidPass1!"));
  assert.ok("retryAfter" in await login("alice@example.test", "ValidPass1!"));
  await fails("Bob");
  assert.ok("retryAfter" in await login("Charlie"));

  for (const row of rows.values()) row.expiresAt = new Date(0);
  await fails("Charlie");
  assert.equal(rows.size, 2);
  assert.ok([...rows.values()].every((row) => row.failures === 1));
  process.env.LOGIN_RATE_LIMIT_IDENTIFIER_IP = "0";
  process.env.LOGIN_RATE_LIMIT_IP = "-1";
  process.env.LOGIN_RATE_LIMIT_WINDOW_SECONDS = "0";
  for (let i = 0; i < 4; i++) await fails("Charlie");
  assert.ok("retryAfter" in await login("Charlie"));
});
