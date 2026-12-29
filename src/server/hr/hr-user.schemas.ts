import { z } from "zod";

import { updateUserSchema } from "@/server/users/user.schemas";

/** bcrypt only, with a bounded cost so a bad value cannot stall logins. */
const bcryptHashPattern = /^\$2[aby]\$1[0-4]\$[./A-Za-z0-9]{53}$/;

export const hrUserIdSchema = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);

export const hrUserSchema = updateUserSchema.extend({
  passwordHash: z.string().regex(bcryptHashPattern),
  isActive: z.boolean(),
  // True only after an HR admin confirmed taking over the account with the same email.
  linkExisting: z.boolean().default(false),
});

export type HrUserInput = z.output<typeof hrUserSchema>;
