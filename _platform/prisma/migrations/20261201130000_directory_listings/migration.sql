-- The platform's directory (api directory/): one signed card per listed sandbox, as it announced it, with the fields a
-- search reads copied beside it. Goes with its sandbox; a lapsed one is swept 30 days after it lapsed.

-- CreateTable
CREATE TABLE "directory_listing" (
    "sandboxId" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "keywords" TEXT[],
    "languages" TEXT[],
    "offers" TEXT[],
    "seq" INTEGER NOT NULL,
    "card" JSONB NOT NULL,
    "validUntil" TIMESTAMP(3) NOT NULL,
    "listedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "hiddenAt" TIMESTAMP(3),
    "hiddenReason" TEXT,

    CONSTRAINT "directory_listing_pkey" PRIMARY KEY ("sandboxId")
);

-- CreateIndex
CREATE INDEX "directory_listing_validUntil_idx" ON "directory_listing"("validUntil");

-- AddForeignKey
ALTER TABLE "directory_listing" ADD CONSTRAINT "directory_listing_sandboxId_fkey" FOREIGN KEY ("sandboxId") REFERENCES "sandbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;
