-- Cards for one purchase each (2026-12-21; api wallet/wallet-cards.routes.ts). The agent buys from an ordinary merchant
-- with a card made for that one purchase: a Stripe Issuing virtual card or a card from the owner's Link wallet, against
-- the owner's approval of exactly that rail, merchant host, amount and currency. An approval of a card purchase names no
-- network, recipient or USD amount, so those columns go nullable and the card's own fields join them. Never a card
-- number or CVC anywhere: the platform reads those from the rail each time it serves them. The Link tokens and device
-- code are written encrypted (api crypto.ts).

-- AlterTable
ALTER TABLE "wallet_approval" ADD COLUMN     "amountMinor" INTEGER,
ADD COLUMN     "currency" TEXT,
ADD COLUMN     "rail" TEXT,
ALTER COLUMN "network" DROP NOT NULL,
ALTER COLUMN "payTo" DROP NOT NULL,
ALTER COLUMN "amountUsd" DROP NOT NULL;

-- CreateTable
CREATE TABLE "wallet_card" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "rail" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "merchantHost" TEXT NOT NULL,
    "merchantUrl" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "limitMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "providerId" TEXT,
    "last4" TEXT,
    "brand" TEXT,
    "expMonth" INTEGER,
    "expYear" INTEGER,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "purchaseId" TEXT NOT NULL,
    "approvalId" TEXT,
    "approved" TEXT NOT NULL,
    "sandboxId" TEXT,
    "conversationId" TEXT,
    "authorizedMinor" INTEGER NOT NULL DEFAULT 0,
    "verificationAuths" INTEGER NOT NULL DEFAULT 0,
    "spentMinor" INTEGER,
    "merchantName" TEXT,
    "approvalUrl" TEXT,
    "reason" TEXT,
    "usedAt" TIMESTAMP(3),
    "railCanceledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "wallet_card_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wallet_card_account" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "stripeCardholderId" TEXT,
    "linkAccessToken" TEXT,
    "linkRefreshToken" TEXT,
    "linkTokenExpiresAt" TIMESTAMP(3),
    "linkEmail" TEXT,
    "linkDeviceCode" TEXT,
    "linkDeviceUrl" TEXT,
    "linkUserCode" TEXT,
    "linkDeviceExpiresAt" TIMESTAMP(3),
    "linkDeviceInterval" INTEGER,
    "linkDevicePolledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "wallet_card_account_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "wallet_card_providerId_key" ON "wallet_card"("providerId");

-- CreateIndex
CREATE UNIQUE INDEX "wallet_card_approvalId_key" ON "wallet_card"("approvalId");

-- CreateIndex
CREATE INDEX "wallet_card_userId_createdAt_idx" ON "wallet_card"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "wallet_card_status_expiresAt_idx" ON "wallet_card"("status", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "wallet_card_userId_purchaseId_key" ON "wallet_card"("userId", "purchaseId");

-- CreateIndex
CREATE UNIQUE INDEX "wallet_card_account_userId_key" ON "wallet_card_account"("userId");

-- AddForeignKey
ALTER TABLE "wallet_card" ADD CONSTRAINT "wallet_card_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallet_card" ADD CONSTRAINT "wallet_card_approvalId_fkey" FOREIGN KEY ("approvalId") REFERENCES "wallet_approval"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallet_card_account" ADD CONSTRAINT "wallet_card_account_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

