-- Shared links (api share/, api-contract share-schemas.ts): the encrypted copies a sandbox hands over so a link opens
-- while it is off, their blobs, who opened them, reports, invite sign-in codes, the daily salt anonymous visitors are
-- keyed under, and the ciphertext still to be deleted from the share store. Nothing here can open a copy: the key is in
-- the link's fragment. A trigger records a purge for every deleted share, a sandbox's or an account's cascade included,
-- so no delete path leaves bytes in the store.

-- CreateTable
CREATE TABLE "share" (
    "id" TEXT NOT NULL,
    "sandboxId" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'draft',
    "accessKind" TEXT NOT NULL,
    "passwordSalt" TEXT,
    "passwordDigest" TEXT,
    "invitees" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "expiresAt" TIMESTAMP(3),
    "notifyLabel" TEXT,
    "notifiedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 0,
    "manifestBlobId" TEXT,
    "bytes" BIGINT NOT NULL DEFAULT 0,
    "views" INTEGER NOT NULL DEFAULT 0,
    "lastViewedAt" TIMESTAMP(3),
    "heldAt" TIMESTAMP(3),
    "heldReason" TEXT,
    "endedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "share_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "share_blob" (
    "shareId" TEXT NOT NULL,
    "blobId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "size" BIGINT NOT NULL DEFAULT 0,
    "storageKey" TEXT NOT NULL,
    "complete" BOOLEAN NOT NULL DEFAULT false,
    "live" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "share_blob_pkey" PRIMARY KEY ("shareId","blobId")
);

-- CreateTable
CREATE TABLE "share_viewer" (
    "id" TEXT NOT NULL,
    "shareId" TEXT NOT NULL,
    "visitorKey" TEXT NOT NULL,
    "email" TEXT,
    "views" INTEGER NOT NULL DEFAULT 1,
    "firstAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "share_viewer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "share_visitor_salt" (
    "day" TEXT NOT NULL,
    "salt" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "share_visitor_salt_pkey" PRIMARY KEY ("day")
);

-- CreateTable
CREATE TABLE "share_report" (
    "id" TEXT NOT NULL,
    "shareId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "details" TEXT,
    "secret" TEXT,
    "email" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "share_report_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "share_sign_in_code" (
    "shareId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "share_sign_in_code_pkey" PRIMARY KEY ("shareId","email")
);

-- CreateTable
CREATE TABLE "share_purge" (
    "id" TEXT NOT NULL,
    "shareId" TEXT NOT NULL,
    "key" TEXT,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "share_purge_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "share_sandboxId_idx" ON "share"("sandboxId");

-- CreateIndex
CREATE INDEX "share_ownerId_idx" ON "share"("ownerId");

-- CreateIndex
CREATE INDEX "share_expiresAt_idx" ON "share"("expiresAt");

-- CreateIndex
CREATE INDEX "share_endedAt_idx" ON "share"("endedAt");

-- CreateIndex
CREATE INDEX "share_viewer_lastAt_idx" ON "share_viewer"("lastAt");

-- CreateIndex
CREATE UNIQUE INDEX "share_viewer_shareId_visitorKey_key" ON "share_viewer"("shareId", "visitorKey");

-- CreateIndex
CREATE INDEX "share_report_shareId_idx" ON "share_report"("shareId");

-- CreateIndex
CREATE INDEX "share_report_createdAt_idx" ON "share_report"("createdAt");

-- CreateIndex
CREATE INDEX "share_sign_in_code_expiresAt_idx" ON "share_sign_in_code"("expiresAt");

-- CreateIndex
CREATE INDEX "share_purge_at_idx" ON "share_purge"("at");

-- AddForeignKey
ALTER TABLE "share" ADD CONSTRAINT "share_sandboxId_fkey" FOREIGN KEY ("sandboxId") REFERENCES "sandbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "share" ADD CONSTRAINT "share_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "share_blob" ADD CONSTRAINT "share_blob_shareId_fkey" FOREIGN KEY ("shareId") REFERENCES "share"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "share_viewer" ADD CONSTRAINT "share_viewer_shareId_fkey" FOREIGN KEY ("shareId") REFERENCES "share"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "share_report" ADD CONSTRAINT "share_report_shareId_fkey" FOREIGN KEY ("shareId") REFERENCES "share"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "share_sign_in_code" ADD CONSTRAINT "share_sign_in_code_shareId_fkey" FOREIGN KEY ("shareId") REFERENCES "share"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Every share that goes, however it goes, leaves a purge of everything the store holds under it.
CREATE FUNCTION "share_purge_record"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO "share_purge" ("id", "shareId", "key") VALUES (gen_random_uuid()::text, OLD."id", NULL);
    RETURN NULL;
END;
$$;

CREATE TRIGGER "share_purge_on_delete" AFTER DELETE ON "share"
    FOR EACH ROW EXECUTE FUNCTION "share_purge_record"();
