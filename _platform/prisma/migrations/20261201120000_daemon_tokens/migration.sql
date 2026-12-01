-- The platform's version-2 (hsig/1) tokens a sandbox's daemon said on its last announce that it verifies (api
-- hybrid-keys.ts): the platform mints those to it in place of the Ed25519 ones. Every existing row names none until its
-- daemon, on a release that verifies them, announces.

-- AlterTable
ALTER TABLE "sandbox" ADD COLUMN IF NOT EXISTS "daemonTokens" TEXT[] DEFAULT ARRAY[]::TEXT[];
