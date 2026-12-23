"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { LockKeyhole, UserRound } from "lucide-react";
import { useAppRouter as useRouter } from "@/components/loading/use-app-router";
import { startTransition, useRef, useState, useSyncExternalStore } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";

import { useI18n } from "@/components/i18n/i18n-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PasswordInput } from "@/components/ui/password-input";
import { translateMessage } from "@/lib/i18n";
import { getLoginDestination } from "@/lib/auth-redirect";
import { loginSchema } from "@/server/purchase-requests/purchase-request.schemas";

type LoginFormValues = z.infer<typeof loginSchema>;

const defaultValues: LoginFormValues = {
  identifier: "employee@demo.local",
  password: "Passw0rd!",
};

// Typing before hydration races react-hook-form's default values, so keep the
// fields disabled until the client has taken over (as the PR form does).
const subscribeHydration = () => () => {};
const clientHydrated = () => true;
const serverHydrated = () => false;

type LoginFormProps = {
  showDemoAccounts?: boolean;
  redirectTo?: string;
};

export function LoginForm({
  showDemoAccounts = true,
  redirectTo = "/dashboard",
}: LoginFormProps) {
  const router = useRouter();
  const [requestPending, setIsPending] = useState(false);
  const pendingRef = useRef(false);
  const isPending = requestPending || router.isPending;
  const hydrated = useSyncExternalStore(subscribeHydration, clientHydrated, serverHydrated);
  const { dictionary, locale } = useI18n();
  const form = useForm<LoginFormValues>({
    resolver: zodResolver(loginSchema),
    defaultValues: showDemoAccounts
      ? defaultValues
      : {
          identifier: "",
          password: "",
        },
  });

  function onSubmit(values: LoginFormValues) {
    if (pendingRef.current || router.isPending) return;
    pendingRef.current = true;
    setIsPending(true);
    startTransition(async () => {
      try {
        const response = await fetch("/api/auth/login", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify(values),
        });

        const payload = await response.json().catch(() => null);

        if (!response.ok) {
          toast.error(
            translateMessage(payload?.error, locale) ?? dictionary.auth.signInError,
          );
          return;
        }

        toast.success(dictionary.auth.signInSuccess);
        router.replace(getLoginDestination(redirectTo));
        router.refresh();
      } catch {
        toast.error(dictionary.auth.signInError);
      } finally {
        pendingRef.current = false;
        setIsPending(false);
      }
    });
  }

  return (
    <Card className="border-border/70 bg-card/90 shadow-xl shadow-slate-950/10 backdrop-blur">
      <CardHeader className="space-y-2">
        <CardTitle className="text-2xl">{dictionary.auth.loginTitle}</CardTitle>
        <CardDescription>
          {showDemoAccounts
            ? dictionary.auth.loginDescription
            : dictionary.auth.loginDescriptionProduction}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form method="post" action="/api/auth/login" onSubmit={form.handleSubmit(onSubmit)}>
          <fieldset data-testid="login-form-fields" className="min-w-0 space-y-5" disabled={!hydrated}>
          <div className="space-y-2">
            <Label htmlFor="identifier">{dictionary.auth.loginId}</Label>
            <div className="relative">
              <UserRound className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                id="identifier"
                type="text"
                autoComplete="username"
                className="pl-9"
                placeholder={dictionary.auth.loginIdPlaceholder}
                {...form.register("identifier")}
              />
            </div>
            {form.formState.errors.identifier ? (
              <p className="text-xs text-destructive">
                {translateMessage(form.formState.errors.identifier.message, locale)}
              </p>
            ) : null}
          </div>

          <div className="space-y-2">
            <Label htmlFor="password">{dictionary.auth.password}</Label>
            <PasswordInput
              id="password"
              autoComplete="current-password"
              leadingIcon={<LockKeyhole className="size-4" />}
              showPasswordLabel={dictionary.common.showPassword}
              hidePasswordLabel={dictionary.common.hidePassword}
              {...form.register("password")}
            />
            {form.formState.errors.password ? (
              <p className="text-xs text-destructive">
                {translateMessage(form.formState.errors.password.message, locale)}
              </p>
            ) : null}
          </div>

          <Button type="submit" className="w-full rounded-xl py-6" loading={isPending}>
            {isPending ? dictionary.auth.signingIn : dictionary.auth.signIn}
          </Button>
          </fieldset>
        </form>

        {showDemoAccounts ? (
          <div className="mt-6 rounded-2xl border border-dashed border-border/80 bg-muted/40 p-4 text-sm text-muted-foreground">
            <p className="font-medium text-foreground">{dictionary.auth.demoAccounts}</p>
            <p>`employee@demo.local` | `somchai` | `0811111111` / `Passw0rd!`</p>
            <p>`approver@demo.local` | `wipa` | `0811111112` / `Passw0rd!`</p>
            <p>`purchasing@demo.local` | `kitti` | `0811111113` / `Passw0rd!`</p>
            <p>`admin@demo.local` | `admin` | `0811111114` / `Passw0rd!`</p>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
