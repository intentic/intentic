-- A row attached here whose sandbox's home is another platform, pinned to that sandbox's s2s identity on its signed
-- consent (api sandbox.pinIdentity): the sandbox's own id and its key's fingerprint, which the directory holds its card
-- to (api directory/listed.routes.ts). One row per key. Every existing row is pinned to none.

-- AlterTable
ALTER TABLE "sandbox" ADD COLUMN IF NOT EXISTS "listedSandbox" TEXT;
ALTER TABLE "sandbox" ADD COLUMN IF NOT EXISTS "listedKey" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "sandbox_listedKey_key" ON "sandbox"("listedKey");
