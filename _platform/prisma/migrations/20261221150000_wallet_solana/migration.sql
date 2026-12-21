-- USDC on Solana (2026-12-21): a Solana payment row is keyed by its message's hash in "nonce" and expires by block height,
-- the last one at which its transaction could land, which the platform bounds from its own reading of the chain.

-- AlterTable
ALTER TABLE "wallet_payment" ADD COLUMN     "lastValidBlockHeight" BIGINT;
