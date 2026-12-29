import { NextResponse } from "next/server";

import { getSessionCookieConfig, requireSession, signSession } from "@/server/auth/session";
import { toErrorResponse } from "@/server/shared/errors";
import { changePasswordSchema } from "@/server/users/user.schemas";
import { changeOwnPassword } from "@/server/users/user.service";

export async function POST(request: Request) {
  try {
    const session = await requireSession();
    const payload = changePasswordSchema.parse(await request.json());

    const { user, sessionVersion } = await changeOwnPassword(session, payload);
    const token = await signSession(user, sessionVersion);
    const response = NextResponse.json({ ok: true });
    response.cookies.set({ ...getSessionCookieConfig(), value: token });
    return response;
  } catch (error) {
    return toErrorResponse(error);
  }
}
