-- What an organisation's admins are asked for from its sandboxes, with their answers, and whether a sandbox let them in.
CREATE TABLE "org_ask" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "sandboxId" TEXT NOT NULL,
    "section" TEXT NOT NULL,
    "need" TEXT,
    "title" TEXT NOT NULL,
    "why" TEXT,
    "askedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "answer" TEXT,
    "answeredBy" TEXT,
    "answeredAt" TIMESTAMP(3),
    "note" TEXT,
    "until" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "mailedAt" TIMESTAMP(3),

    CONSTRAINT "org_ask_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "org_ask_orgId_answeredAt_idx" ON "org_ask"("orgId", "answeredAt");

CREATE INDEX "org_ask_sandboxId_answeredAt_idx" ON "org_ask"("sandboxId", "answeredAt");

CREATE INDEX "org_ask_answeredAt_mailedAt_idx" ON "org_ask"("answeredAt", "mailedAt");

ALTER TABLE "org_ask" ADD CONSTRAINT "org_ask_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "org_ask" ADD CONSTRAINT "org_ask_sandboxId_fkey" FOREIGN KEY ("sandboxId") REFERENCES "sandbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "organisation" ADD COLUMN "asksMailedAt" TIMESTAMP(3);

ALTER TABLE "sandbox" ADD COLUMN "orgJoined" BOOLEAN NOT NULL DEFAULT false;
