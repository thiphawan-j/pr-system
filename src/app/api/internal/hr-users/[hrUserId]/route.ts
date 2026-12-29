import { getHrProvisioningSecret } from "@/server/hr/hr-managed";
import { hrUserIdSchema, hrUserSchema } from "@/server/hr/hr-user.schemas";
import { syncUserFromHr } from "@/server/hr/hr-user.service";
import { isValidHrSignature } from "@/server/hr/request-signature";
import { toErrorResponse } from "@/server/shared/errors";

const maxBodyLength = 16 * 1024;

/** Called by the HR server only; the HMAC signature is the authentication. */
export async function PUT(
  request: Request,
  context: { params: Promise<{ hrUserId: string }> },
) {
  try {
    const secret = getHrProvisioningSecret();
    if (!secret) {
      return Response.json({ code: "NOT_CONFIGURED" }, { status: 503 });
    }

    const { hrUserId } = await context.params;
    const body = await request.text();
    const signed =
      body.length <= maxBodyLength &&
      isValidHrSignature(secret, {
        method: "PUT",
        path: `/api/internal/hr-users/${hrUserId}`,
        timestamp: request.headers.get("x-hr-timestamp") ?? "",
        signature: request.headers.get("x-hr-signature") ?? "",
        body,
      });
    if (!signed) {
      return Response.json({ code: "INVALID_SIGNATURE" }, { status: 401 });
    }

    let payload: unknown;
    try {
      payload = JSON.parse(body);
    } catch {
      return Response.json({ code: "VALIDATION", fields: [] }, { status: 400 });
    }

    const id = hrUserIdSchema.safeParse(hrUserId);
    const input = hrUserSchema.safeParse(payload);
    if (!id.success || !input.success) {
      const fields = input.success ? ["hrUserId"] : input.error.issues.map((i) => i.path.join("."));
      return Response.json({ code: "VALIDATION", fields }, { status: 400 });
    }

    const { status, ...result } = await syncUserFromHr(id.data, input.data);
    return status === "SYNCED"
      ? Response.json(result)
      : Response.json({ code: status, ...result }, { status: 409 });
  } catch (error) {
    return toErrorResponse(error);
  }
}
