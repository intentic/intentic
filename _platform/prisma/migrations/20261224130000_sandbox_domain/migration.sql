-- A sandbox's own domain: whether its daemon can answer at one, and the domain itself with its certificate.
ALTER TABLE "sandbox" ADD COLUMN "answersOwnDomains" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "sandbox_domain" (
    "sandboxId" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "look" JSONB NOT NULL,
    "checkedAt" TIMESTAMP(3) NOT NULL,
    "nextCheckAt" TIMESTAMP(3) NOT NULL,
    "certificate" TEXT,
    "privateKey" TEXT,
    "notAfter" TIMESTAMP(3),
    "issuedAt" TIMESTAMP(3),
    "orderedAt" TIMESTAMP(3),
    "orderError" TEXT,
    "readyAt" TIMESTAMP(3),
    "servedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sandbox_domain_pkey" PRIMARY KEY ("sandboxId")
);

CREATE INDEX "sandbox_domain_domain_idx" ON "sandbox_domain"("domain");

CREATE INDEX "sandbox_domain_nextCheckAt_idx" ON "sandbox_domain"("nextCheckAt");

ALTER TABLE "sandbox_domain" ADD CONSTRAINT "sandbox_domain_sandboxId_fkey" FOREIGN KEY ("sandboxId") REFERENCES "sandbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;
