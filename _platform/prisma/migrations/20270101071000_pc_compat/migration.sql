CREATE TABLE "pc_compat_report" (
    "id" SERIAL PRIMARY KEY,
    "maker" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "devices" JSONB NOT NULL,
    "answers" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "pc_compat_report_createdAt_idx" ON "pc_compat_report"("createdAt");
