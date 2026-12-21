-- The signer enforces the owner's whole policy itself (2026-12-21): a "pay without asking" ceiling defaulting to the old
-- per-payment default so an existing wallet signs as it did, allow and deny host lists, and approvals made on the
-- platform from the owner's own session or pinned passkey. A payment row now says what became of its authorization
-- (signed, settled, expired, read off the chain by its nonce), which approval released it, and which sandbox asked.

-- AlterTable
ALTER TABLE "wallet" ADD COLUMN     "allowHosts" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "denyHosts" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "requirePasskey" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "unaskedMaxUsd" TEXT NOT NULL DEFAULT '1.00';

-- An existing wallet signs unasked up to the ceiling its owner set, as it did before approvals existed.
UPDATE "wallet" SET "unaskedMaxUsd" = "perPaymentMaxUsd";

-- AlterTable
ALTER TABLE "wallet_payment" ADD COLUMN     "approvalId" TEXT,
ADD COLUMN     "approved" TEXT NOT NULL DEFAULT 'unasked',
ADD COLUMN     "conversationId" TEXT,
ADD COLUMN     "kind" TEXT NOT NULL DEFAULT 'x402',
ADD COLUMN     "nonce" TEXT,
ADD COLUMN     "sandboxId" TEXT,
ADD COLUMN     "settledAt" TIMESTAMP(3),
ADD COLUMN     "status" TEXT NOT NULL DEFAULT 'signed',
ADD COLUMN     "transaction" TEXT,
ADD COLUMN     "validBefore" TIMESTAMP(3);

-- A row from before this carries no nonce to read on the chain and no window: it ran at most ten minutes (the signer's
-- validity ceiling), and it is counted as spent, as the daily cap always counted it.
UPDATE "wallet_payment" SET "validBefore" = "createdAt" + INTERVAL '10 minutes', "status" = 'settled';
ALTER TABLE "wallet_payment" ALTER COLUMN "validBefore" SET NOT NULL;

-- CreateTable
CREATE TABLE "wallet_approver" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "credentialId" TEXT NOT NULL,
    "publicKey" JSONB NOT NULL,
    "rpId" TEXT NOT NULL,
    "label" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "wallet_approver_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wallet_approval" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "digest" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "network" TEXT NOT NULL,
    "payTo" TEXT NOT NULL,
    "amountUsd" TEXT NOT NULL,
    "host" TEXT,
    "sandboxId" TEXT NOT NULL,
    "item" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "credentialId" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "spentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "wallet_approval_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "wallet_approver_userId_credentialId_key" ON "wallet_approver"("userId", "credentialId");

-- CreateIndex
CREATE INDEX "wallet_approval_userId_digest_idx" ON "wallet_approval"("userId", "digest");

-- CreateIndex
CREATE INDEX "wallet_approval_expiresAt_idx" ON "wallet_approval"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "wallet_payment_approvalId_key" ON "wallet_payment"("approvalId");

-- CreateIndex
CREATE INDEX "wallet_payment_status_validBefore_idx" ON "wallet_payment"("status", "validBefore");

-- CreateIndex
CREATE UNIQUE INDEX "wallet_payment_walletId_nonce_key" ON "wallet_payment"("walletId", "nonce");

-- AddForeignKey
ALTER TABLE "wallet_payment" ADD CONSTRAINT "wallet_payment_approvalId_fkey" FOREIGN KEY ("approvalId") REFERENCES "wallet_approval"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallet_approver" ADD CONSTRAINT "wallet_approver_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallet_approval" ADD CONSTRAINT "wallet_approval_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

