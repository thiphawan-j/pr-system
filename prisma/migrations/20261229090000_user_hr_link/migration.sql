-- Links an account to its owner record in the HR system. NULL = still managed here.
ALTER TABLE "User" ADD COLUMN "hrUserId" TEXT;
CREATE UNIQUE INDEX "User_hrUserId_key" ON "User"("hrUserId");
