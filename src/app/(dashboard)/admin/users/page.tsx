import { redirect } from "next/navigation";
import { ExternalLink, ShieldCheck, Users } from "lucide-react";

import { UserCreateForm } from "@/components/admin/user-create-form";
import { UserManagementList } from "@/components/admin/user-management-list";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { adminUserListPageSize } from "@/lib/constants";
import { interpolate } from "@/lib/i18n";
import { requireSession } from "@/server/auth/session";
import { getHrUsersUrl, isUserCreationInHr } from "@/server/hr/hr-managed";
import { getCurrentDictionary } from "@/server/i18n";
import { listUsersPage } from "@/server/users/user.service";

export async function generateMetadata() {
  const dictionary = await getCurrentDictionary();
  return { title: dictionary.admin.usersTitle };
}

export default async function AdminUsersPage() {
  const [session, dictionary] = await Promise.all([
    requireSession(),
    getCurrentDictionary(),
  ]);

  if (session.role !== "ADMIN") {
    redirect("/dashboard");
  }

  const initialPage = await listUsersPage({
    page: 1,
    limit: adminUserListPageSize,
  });

  const createdInHr = isUserCreationInHr();
  const hrUsersUrl = getHrUsersUrl();

  return (
    <div className="space-y-6">
      <section className="overflow-hidden rounded-[2rem] border border-border/70 bg-card/80 p-6">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="space-y-3">
            <div className="flex w-fit items-center gap-2 rounded-full bg-primary/10 px-3 py-1 text-sm font-medium text-primary">
              <ShieldCheck className="size-4" />
              {dictionary.roles.ADMIN}
            </div>
            <div>
              <h1 className="text-3xl font-semibold tracking-tight">
                {dictionary.admin.usersTitle}
              </h1>
              <p className="max-w-2xl text-muted-foreground">
                {dictionary.admin.usersDescription}
              </p>
            </div>
          </div>
          <div className="rounded-3xl border border-border/70 bg-background/70 px-5 py-4">
            <p className="text-sm text-muted-foreground">
              {dictionary.admin.userListTitle}
            </p>
            <p className="text-2xl font-semibold">
              {interpolate(dictionary.admin.userCount, {
                count: initialPage.totalCount,
              })}
            </p>
          </div>
        </div>
      </section>

      <Card className="border-border/70">
        <CardHeader className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-3">
            <div className="flex size-10 items-center justify-center rounded-2xl bg-primary/15 text-primary">
              <Users className="size-5" />
            </div>
            <div>
              <CardTitle>{dictionary.admin.userListTitle}</CardTitle>
              <CardDescription>
                {dictionary.admin.userListDescription}
              </CardDescription>
            </div>
          </div>
          {!createdInHr ? (
            <UserCreateForm />
          ) : hrUsersUrl ? (
            <Button asChild className="w-full sm:w-auto">
              <a href={hrUsersUrl}>
                <ExternalLink />
                {dictionary.admin.addUserInHr}
              </a>
            </Button>
          ) : (
            <p className="text-sm text-muted-foreground">{dictionary.admin.createdInHr}</p>
          )}
        </CardHeader>
        <CardContent>
          {initialPage.totalCount ? (
            <UserManagementList
              currentUserId={session.id}
              initialItems={initialPage.items}
              initialHasMore={initialPage.hasMore}
              initialNextPage={initialPage.nextPage}
            />
          ) : (
            <div className="rounded-2xl border border-dashed border-border/70 p-8 text-center text-muted-foreground">
              {dictionary.admin.emptyUsers}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
