import { randomBytes } from "node:crypto";
import { expect, test } from "@playwright/test";
import { authenticate, expectStatus } from "./receipt-support";
import { credentials } from "./support";

// Failure counters survive seed resets and retries. Give each test its own
// documentation-only address so repeated runs can share the same database.
function testIp() {
  const suffix = randomBytes(4).toString("hex");
  return `2001:db8:${suffix.slice(0, 4)}:${suffix.slice(4)}::1`;
}

test("five failed logins lock only the normalized identifier and client IP", async ({ request }) => {
  test.setTimeout(90_000);
  const ip = testIp();
  const login = (identifier: string, password: string, forwarded: string) =>
    request.post("/api/auth/login", {
      headers: { "X-Forwarded-For": forwarded },
      data: { identifier, password },
    });

  // Different leftmost values must not create different counters.
  for (let i = 0; i < 5; i++) {
    const response = await login(i % 2 ? " SOMCHAI " : "somchai", "WrongPassw0rd!", `198.51.100.${i + 1}, ${ip}`);
    expect(response.status()).toBe(401);
    expect((await response.json()).error).toBe("ข้อมูลเข้าสู่ระบบหรือรหัสผ่านไม่ถูกต้อง");
  }
  const blocked = await login("somchai", credentials.employee.password, ip);
  expect(blocked.status()).toBe(429);
  const retry = Number(blocked.headers()["retry-after"]);
  expect(retry).toBeGreaterThan(0);
  expect(retry).toBeLessThanOrEqual(900);
  expect((await blocked.json()).error).toMatch(/พยายามเข้าสู่ระบบหลายครั้งเกินไป กรุณารอ \d+ นาทีแล้วลองใหม่/);
  expect((await login(credentials.employee2.identifier, credentials.employee2.password, ip)).status()).toBe(200);
  expect((await login(credentials.employee.identifier, credentials.employee.password, testIp())).status()).toBe(200);
});

test("username, email and phone spellings of one account share a counter", async ({ request }) => {
  test.setTimeout(90_000);
  const ip = testIp();
  const login = (identifier: string, password = "WrongPassw0rd!") => request.post("/api/auth/login", {
    headers: { "X-Forwarded-For": ip }, data: { identifier, password },
  });
  const spellings = ["somchai", "employee@demo.local", "0811111111", "081-111-1111", "081 111 1111"];
  for (const identifier of spellings) expect((await login(identifier)).status()).toBe(401);
  for (const identifier of [...spellings, "08-11111111"]) {
    expect((await login(identifier, credentials.employee.password)).status()).toBe(429);
  }
  expect((await login(credentials.employee2.identifier, credentials.employee2.password)).status()).toBe(200);
});

test("parallel requests count exactly five failures and block the rest", async ({ request }) => {
  test.setTimeout(90_000);
  const ip = testIp();
  const responses = await Promise.all(Array.from({ length: 7 }, () =>
    request.post("/api/auth/login", {
      headers: { "X-Forwarded-For": ip },
      data: { identifier: "unknown-parallel-user", password: "WrongPassw0rd!" },
    }),
  ));
  expect(responses.map((response) => response.status()).sort()).toEqual([401, 401, 401, 401, 401, 429, 429]);
});

test("successful login clears only the pair and the IP limit still applies", async ({ request }) => {
  test.setTimeout(90_000);
  const ip = testIp();
  const login = (identifier: string, password = "WrongPassw0rd!") => request.post("/api/auth/login", {
    headers: { "X-Forwarded-For": ip }, data: { identifier, password },
  });
  const { identifier, password } = credentials.employeeByEmail;
  for (let i = 0; i < 4; i++) expect((await login(identifier)).status()).toBe(401);
  expect((await login(identifier, password)).status()).toBe(200);
  expect((await login(identifier)).status()).toBe(401);
  expect((await login(identifier, password)).status()).toBe(200);
  for (let i = 0; i < 25; i++) expect((await login(`missing-user-${i}`)).status()).toBe(401);
  const blocked = await login(credentials.employee2.identifier, credentials.employee2.password);
  expect(blocked.status()).toBe(429);
  expect(Number(blocked.headers()["retry-after"])).toBeGreaterThan(0);
});

test("a disabled account is disclosed only after a correct password and never receives a session", async ({ page, request }) => {
  await authenticate(page, credentials.admin);
  const suffix = String(Date.now()).slice(-8);
  const identifier = `inactive${suffix}`;
  const password = "InitialPassw0rd!";
  const created = await page.request.post("/api/admin/users", { data: {
    employeeCode: identifier, username: identifier, email: `${identifier}@example.test`,
    name: "Disabled login test", phone: `08${suffix}`, department: "Operations", role: "EMPLOYEE", password,
  } });
  await expectStatus(created, 201);
  const { user } = await created.json();
  await expectStatus(await page.request.post(`/api/admin/users/${user.id}/activation`, {
    data: { isActive: false },
  }), 200);

  const ip = testIp();
  const login = (password: string) => request.post("/api/auth/login", {
    headers: { "X-Forwarded-For": ip }, data: { identifier, password },
  });
  const wrong = await login("WrongPassw0rd!");
  expect(wrong.status()).toBe(401);
  expect((await wrong.json()).error).toBe("ข้อมูลเข้าสู่ระบบหรือรหัสผ่านไม่ถูกต้อง");
  expect(wrong.headers()["set-cookie"]).toBeUndefined();

  const correct = await login(password);
  expect(correct.status()).toBe(403);
  expect((await correct.json()).error).toBe("บัญชีผู้ใช้งานนี้ถูกปิดการใช้งาน");
  expect(correct.headers()["set-cookie"]).toBeUndefined();
});
