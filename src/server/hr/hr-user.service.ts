import "server-only";

import { Prisma, Role } from "@prisma/client";

import { getDb } from "@/server/db";
import type { HrUserInput } from "@/server/hr/hr-user.schemas";

const identityFields = ["employeeCode", "username", "phone", "email"] as const;
type IdentityField = (typeof identityFields)[number];

export type HrUserSyncResult =
  | { status: "SYNCED"; id: string | null }
  | {
      status: "ACCOUNT_EXISTS";
      existing: { name: string; email: string; role: Role; isActive: boolean };
    }
  | { status: "IDENTITY_CONFLICT"; field: IdentityField }
  | { status: "LAST_ADMIN" };

/**
 * Makes the local account match HR. Safe to repeat: HR always sends the full
 * state, so a retry after a timeout ends in the same place.
 */
export async function syncUserFromHr(
  hrUserId: string,
  input: HrUserInput,
): Promise<HrUserSyncResult> {
  const { linkExisting, ...account } = input;
  const data = { ...account, title: account.title ?? null };

  try {
    return await getDb().$transaction(
      async (tx) => {
        const linked = await tx.user.findUnique({ where: { hrUserId } });
        const sameEmail = linked
          ? null
          : await tx.user.findUnique({ where: { email: data.email } });

        if (sameEmail?.hrUserId) {
          return { status: "IDENTITY_CONFLICT", field: "email" } as const;
        }

        if (sameEmail && !linkExisting) {
          return {
            status: "ACCOUNT_EXISTS",
            existing: {
              name: sameEmail.name,
              email: sameEmail.email,
              role: sameEmail.role,
              isActive: sameEmail.isActive,
            },
          } as const;
        }

        const current = linked ?? sameEmail;

        if (!current && !data.isActive) {
          return { status: "SYNCED", id: null } as const;
        }

        const taken = await tx.user.findFirst({
          where: {
            id: current ? { not: current.id } : undefined,
            OR: identityFields.map((field) => ({ [field]: data[field] })),
          },
        });
        if (taken) {
          const field = identityFields.find((name) => taken[name] === data[name]) ?? "email";
          return { status: "IDENTITY_CONFLICT", field } as const;
        }

        if (!current) {
          const created = await tx.user.create({ data: { ...data, hrUserId } });
          return { status: "SYNCED", id: created.id } as const;
        }

        const losesAdmin =
          current.role === Role.ADMIN &&
          current.isActive &&
          !(data.role === Role.ADMIN && data.isActive);
        if (losesAdmin) {
          const otherAdmins = await tx.user.count({
            where: { role: Role.ADMIN, isActive: true, id: { not: current.id } },
          });
          if (otherAdmins === 0) return { status: "LAST_ADMIN" } as const;
        }

        // Existing sessions must not outlive a new password or a deactivation.
        const revokeSessions =
          current.passwordHash !== data.passwordHash || (current.isActive && !data.isActive);
        await tx.user.update({
          where: { id: current.id },
          data: {
            ...data,
            hrUserId,
            sessionVersion: revokeSessions ? { increment: 1 } : undefined,
          },
        });
        return { status: "SYNCED", id: current.id } as const;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const target = JSON.stringify(error.meta ?? {});
      return {
        status: "IDENTITY_CONFLICT",
        field: identityFields.find((name) => target.includes(name)) ?? "email",
      };
    }
    throw error;
  }
}
