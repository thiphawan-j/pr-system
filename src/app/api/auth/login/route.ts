import { NextResponse } from "next/server";

import { getSessionCookieConfig, signSession } from "@/server/auth/session";
import { toErrorResponse } from "@/server/shared/errors";
import { loginSchema } from "@/server/purchase-requests/purchase-request.schemas";
import { getLoginClientIp } from "@/server/auth/login-client-ip";
import { authenticateWithRateLimit } from "@/server/auth/login-rate-limit";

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
    const result = await authenticateWithRateLimit(credentials, getLoginClientIp(request.headers));
    if ("retryAfter" in result) {
      const minutes = Math.ceil(result.retryAfter / 60);
      return NextResponse.json(
        { error: `พยายามเข้าสู่ระบบหลายครั้งเกินไป กรุณารอ ${minutes} นาทีแล้วลองใหม่` },
        { status: 429, headers: { "Retry-After": String(result.retryAfter), "Cache-Control": "no-store" } },
      );
    }

    const { user, sessionVersion } = result;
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
