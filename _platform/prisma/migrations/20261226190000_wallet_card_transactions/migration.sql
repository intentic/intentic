-- Which Stripe transactions a card's spend already counts, so one sent again is not counted twice.
ALTER TABLE "wallet_card" ADD COLUMN "transactionIds" TEXT[] DEFAULT ARRAY[]::TEXT[];
