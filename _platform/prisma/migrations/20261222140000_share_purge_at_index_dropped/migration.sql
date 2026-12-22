-- No query reads a purge by when it was recorded: they are taken in id order, all or one share's (api share-lifecycle.ts).
DROP INDEX IF EXISTS "share_purge_at_idx";
