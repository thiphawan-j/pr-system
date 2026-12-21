import { redirect } from "next/navigation";
import { headers } from "next/headers";

import { AppShell } from "@/components/layout/app-shell";
import { getShellContext } from "@/server/purchase-requests/purchase-request.service";
import { getCurrentSession } from "@/server/auth/session";
import { getCurrentDictionary } from "@/server/i18n";
import { getLoginPath, LOGIN_RETURN_PATH_HEADER } from "@/lib/auth-redirect";

export const dynamic = "force-dynamic";

export default async function DashboardLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  // Only a missing session redirects to login. A database failure must reach the
  // error page instead of looking like the user was signed out.
  const session = await getCurrentSession();

  if (!session) {
    const requestHeaders = await headers();
    redirect(getLoginPath(requestHeaders.get(LOGIN_RETURN_PATH_HEADER)));
  }

  const [shellContext, dictionary] = await Promise.all([
    getShellContext(session),
    getCurrentDictionary(),
  ]);

  return (
    <AppShell
      session={session}
      notifications={shellContext.notifications}
      unreadNotificationCount={shellContext.unreadNotificationCount}
      dictionary={dictionary}
    >
      {children}
    </AppShell>
  );
}
