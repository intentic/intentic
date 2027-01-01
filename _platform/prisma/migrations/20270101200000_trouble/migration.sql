ALTER TABLE "sandbox" ADD COLUMN "saysSteps" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "sandbox" ADD COLUMN "firstModelAt" TIMESTAMP(3);
ALTER TABLE "sandbox" ADD COLUMN "firstMessageAt" TIMESTAMP(3);

CREATE TABLE "trouble" (
    "sandboxId" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "words" TEXT,
    "version" TEXT NOT NULL,
    "provider" TEXT,
    "runtime" TEXT,
    "count" INTEGER NOT NULL,
    "firstAt" TIMESTAMP(3) NOT NULL,
    "lastAt" TIMESTAMP(3) NOT NULL,
    "pastAt" TIMESTAMP(3),

    CONSTRAINT "trouble_pkey" PRIMARY KEY ("sandboxId","id")
);
CREATE INDEX "trouble_lastAt_idx" ON "trouble"("lastAt");
CREATE INDEX "trouble_ownerId_idx" ON "trouble"("ownerId");
ALTER TABLE "trouble" ADD CONSTRAINT "trouble_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;
