-- Compatibility reports (api compat/): one row per install or run a sandbox reported for a windows-apps catalog entry,
-- append-only, keyed by a hash of the reporting sandbox's identity fingerprint and nothing else about it. The summary
-- counts the last 180 days; retention deletes rows older than 365.

-- CreateTable
CREATE TABLE "compat_report" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "sandboxHash" TEXT NOT NULL,
    "catalogId" TEXT NOT NULL,
    "op" TEXT NOT NULL,
    "tier" TEXT NOT NULL,
    "host" TEXT NOT NULL,
    "wine" TEXT,
    "ok" BOOLEAN NOT NULL,
    "rating" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "compat_report_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "compat_report_seq_key" ON "compat_report"("seq");

-- CreateIndex
CREATE INDEX "compat_report_catalogId_createdAt_idx" ON "compat_report"("catalogId", "createdAt");

-- CreateIndex
CREATE INDEX "compat_report_createdAt_idx" ON "compat_report"("createdAt");
