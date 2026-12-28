import { NextResponse } from "next/server";

import { getSessionCookieConfig, signSession } from "@/server/auth/session";
import { toErrorResponse } from "@/server/shared/errors";
import { loginSchema } from "@/server/purchase-requests/purchase-request.schemas";
import { authenticateUser } from "@/server/users/user.service";

export async function POST(request: Request) {
  // Native HTML submissions must never reach JSON parsing/error logging.
  // The hydrated login form sends JSON; the HTML fallback fails closed.
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return NextResponse.json(
      { error: "กรุณากลับไปหน้าเข้าสู่ระบบและรอให้หน้าโหลดเสร็จ / Wait for the login page to finish loading and try again." },
      { status: 415, headers: { "Cache-Control": "no-store" } },
    );
  }

  try {
    const body = await request.json();
    const credentials = loginSchema.parse(body);
    const { user, sessionVersion } = await authenticateUser(
      credentials.identifier,
      credentials.password,
    );

    const token = await signSession(user, sessionVersion);
    const response = NextResponse.json({ user });

    response.cookies.set({
      ...getSessionCookieConfig(),
      value: token,
    });

    return response;
  } catch (error) {
    return toErrorResponse(error);
  }
}
