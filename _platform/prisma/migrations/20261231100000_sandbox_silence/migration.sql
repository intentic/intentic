-- Telling an owner that a sandbox went silent, and a second computer that takes it over when they press.
-- AlterTable
ALTER TABLE "sandbox" ADD COLUMN     "goingAt" TIMESTAMP(3),
ADD COLUMN     "goingWhy" TEXT,
ADD COLUMN     "secondDroppedAt" TIMESTAMP(3),
ADD COLUMN     "secondHost" JSONB,
ADD COLUMN     "takeOverAskedAt" TIMESTAMP(3),
ADD COLUMN     "takenOver" JSONB;

-- AlterTable
ALTER TABLE "push_device" ADD COLUMN     "platformWords" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "edge_report" (
    "edge" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "heardAt" TIMESTAMP(3) NOT NULL,
    "held" TEXT[],

    CONSTRAINT "edge_report_pkey" PRIMARY KEY ("edge")
);

-- CreateTable
CREATE TABLE "edge_watch" (
    "id" TEXT NOT NULL,
    "since" TIMESTAMP(3) NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "held" TEXT[],
    "outageAt" TIMESTAMP(3),
    "outage" TEXT[] DEFAULT ARRAY[]::TEXT[],

    CONSTRAINT "edge_watch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sandbox_silence" (
    "id" TEXT NOT NULL,
    "sandboxId" TEXT NOT NULL,
    "since" TIMESTAMP(3) NOT NULL,
    "clockFrom" TIMESTAMP(3) NOT NULL,
    "ours" BOOLEAN NOT NULL DEFAULT false,
    "quiet" TEXT,
    "toldAt" TIMESTAMP(3),
    "toldOn" TEXT,
    "computer" TEXT,
    "tellId" TEXT,
    "words" JSONB,
    "backAt" TIMESTAMP(3),
    "backToldAt" TIMESTAMP(3),

    CONSTRAINT "sandbox_silence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sandbox_push_loan" (
    "sandboxId" TEXT NOT NULL,
    "sealed" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sandbox_push_loan_pkey" PRIMARY KEY ("sandboxId")
);

-- CreateIndex
CREATE INDEX "sandbox_silence_sandboxId_since_idx" ON "sandbox_silence"("sandboxId", "since");

-- CreateIndex
CREATE INDEX "sandbox_silence_backAt_idx" ON "sandbox_silence"("backAt");

-- CreateIndex
CREATE INDEX "sandbox_silence_tellId_idx" ON "sandbox_silence"("tellId");

-- AddForeignKey
ALTER TABLE "sandbox_silence" ADD CONSTRAINT "sandbox_silence_sandboxId_fkey" FOREIGN KEY ("sandboxId") REFERENCES "sandbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sandbox_push_loan" ADD CONSTRAINT "sandbox_push_loan_sandboxId_fkey" FOREIGN KEY ("sandboxId") REFERENCES "sandbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;

