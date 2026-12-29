import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";

import { PUT } from "../../src/app/api/internal/hr-users/[hrUserId]/route";
import { signHrRequest } from "../../src/server/hr/request-signature";
import {
  assertLocalUserCreationAllowed,
  assertNotManagedByHr,
} from "../../src/server/hr/hr-managed";

const secret = "unit-test-secret-that-is-32-characters-long";
const id = "hruser0001";
const previousSecret = process.env.HR_PROVISIONING_SECRET;

beforeEach(() => {
  process.env.HR_PROVISIONING_SECRET = secret;
});
after(() => {
  if (previousSecret === undefined) delete process.env.HR_PROVISIONING_SECRET;
  else process.env.HR_PROVISIONING_SECRET = previousSecret;
});

function send(body: string, options: { signature?: string; timestamp?: string; signedBody?: string } = {}) {
  const path = `/api/internal/hr-users/${id}`;
  const timestamp = options.timestamp ?? String(Date.now());
  const signature =
    options.signature ??
    signHrRequest(secret, { method: "PUT", path, timestamp, body: options.signedBody ?? body });
  return PUT(
    new Request(`http://localhost${path}`, {
      method: "PUT",
      body,
      headers: { "x-hr-timestamp": timestamp, "x-hr-signature": signature },
    }),
    { params: Promise.resolve({ hrUserId: id }) },
  );
}

test("the endpoint is off without a strong secret", async () => {
  for (const value of ["", "too-short"]) {
    process.env.HR_PROVISIONING_SECRET = value;
    assert.equal((await send("{}")).status, 503);
  }
});

test("unsigned, altered and old requests are rejected before validation", async () => {
  assert.equal((await send("{}", { signature: "" })).status, 401);
  assert.equal((await send('{"role":"ADMIN"}', { signedBody: "{}" })).status, 401);
  const old = String(Date.now() - 6 * 60 * 1000);
  assert.equal((await send("{}", { timestamp: old })).status, 401);
});

test("signed requests are still validated", async () => {
  const response = await send(JSON.stringify({ passwordHash: "plain-password" }));
  assert.equal(response.status, 400);
  const payload = await response.json();
  assert.equal(payload.code, "VALIDATION");
  assert.ok(payload.fields.includes("passwordHash"));
});

test("local creation stops only while HR is connected", () => {
  assert.throws(assertLocalUserCreationAllowed);
  process.env.HR_PROVISIONING_SECRET = "";
  assert.doesNotThrow(assertLocalUserCreationAllowed);
  assert.throws(() => assertNotManagedByHr({ hrUserId: id }));
  assert.doesNotThrow(() => assertNotManagedByHr({ hrUserId: null }));
});
