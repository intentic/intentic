-- Every Google sign-in looks its account up by the provider's own id for the person (Better Auth's findAccountOwnerByKey),
-- which read the whole table, tokens included. Not unique: a duplicate from before would stop the migration.
CREATE INDEX IF NOT EXISTS "account_providerId_accountId_idx" ON "account"("providerId", "accountId");
