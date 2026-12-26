-- The key an organisation's install stick carries, and which computer a sandbox it brought up runs on.
CREATE TABLE "org_install_key" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "digest" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3),

    CONSTRAINT "org_install_key_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "org_install_key_digest_key" ON "org_install_key"("digest");

CREATE INDEX "org_install_key_orgId_idx" ON "org_install_key"("orgId");

CREATE INDEX "org_install_key_userId_idx" ON "org_install_key"("userId");

ALTER TABLE "org_install_key" ADD CONSTRAINT "org_install_key_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "org_install_key" ADD CONSTRAINT "org_install_key_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "sandbox" ADD COLUMN "installComputer" TEXT, ADD COLUMN "installKeyId" TEXT;

CREATE UNIQUE INDEX "sandbox_orgId_installComputer_key" ON "sandbox"("orgId", "installComputer");

ALTER TABLE "sandbox" ADD CONSTRAINT "sandbox_installKeyId_fkey" FOREIGN KEY ("installKeyId") REFERENCES "org_install_key"("id") ON DELETE SET NULL ON UPDATE CASCADE;
