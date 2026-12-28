CREATE TABLE "LoginFailure" (
  "key" TEXT NOT NULL,
  "failures" INTEGER NOT NULL,
  "expiresAt" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "LoginFailure_pkey" PRIMARY KEY ("key")
);

CREATE INDEX "LoginFailure_expiresAt_idx" ON "LoginFailure"("expiresAt");
