-- Every upload to a shared link adds up what the account's shares hold, under the account's lock (api share-sandbox.ts
-- accountBytes), and read each blob's row for its size. With the size in the index the sum reads the index alone. Uploads
-- and commits wait while it builds: 0.3 s for 320,000 blobs.
CREATE INDEX IF NOT EXISTS "share_blob_shareId_size_idx" ON "share_blob"("shareId", "size");
