-- How many sandboxes ran each daemon release per UTC day (api admin/admin-versions.ts, written by the daily rollup), so
-- the platform keeps an upgrade curve rather than only each sandbox's latest version. Counts only.

-- CreateTable
CREATE TABLE IF NOT EXISTS "sandbox_version_day" (
    "id" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "hosted" BOOLEAN NOT NULL,
    "sandboxes" INTEGER NOT NULL,

    CONSTRAINT "sandbox_version_day_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "sandbox_version_day_day_version_hosted_key" ON "sandbox_version_day"("day", "version", "hosted");
