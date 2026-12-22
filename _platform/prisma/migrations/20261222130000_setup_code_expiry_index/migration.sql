-- The setup-failure mail's sweep (api setup-failure-email.ts) looks every two minutes for setup codes that ran out within
-- the last day, and read the whole table for them. The column changes only when a code is minted, so an announce, which
-- every sandbox sends hourly, still updates its row in place.
CREATE INDEX IF NOT EXISTS "sandbox_setupCodeExpiresAt_idx" ON "sandbox"("setupCodeExpiresAt");
