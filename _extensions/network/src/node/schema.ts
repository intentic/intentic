/* THE intentic-network/2 NODE ON DISK: migration 6 of server/store.ts, in the extension's one SQLite file, every table
   prefixed `node_` so nothing of the feed reader's, the v1 log's or the v1 peers' is touched.
   - node_entries      this sandbox's own v2 log: each entry with its leaf, the entry's canonical JSON (NULL once a later
                       entry erased it; the leaf stays, so the tree still verifies), and its key, type, op and time;
   - node_checkpoints  every checkpoint signed, by tree size;
   - node_foreign      entries of other authors' logs this node accepted from a notify: each with the checkpoint and the
                       inclusion proof it was verified with, so it is handed out again as the bundle it came as;
   - node_edges        the reverse index (record-edges.ts): what each CURRENT record, own or foreign, references, by rel;
                       a superseding put replaces a key's rows and a del removes them, so a count is a count of records;
   - node_texts        the words of each current record, what index/search reads (FTS5 over it where SQLite has it,
                       created by node-store.ts, else LIKE);
   - node_drafts       v2 entries waiting for a person's yes in the approvals queue, by the queue item's id;
   - node_authors      the identity pinned for each author that notified this node, and the last checkpoint verified. */

export const NODE_MIGRATION = `CREATE TABLE node_entries (
        seq INTEGER PRIMARY KEY, leaf TEXT NOT NULL, entry TEXT, key TEXT NOT NULL, type TEXT NOT NULL,
        op TEXT NOT NULL CHECK (op IN ('put', 'del')), at TEXT NOT NULL
    );
    CREATE INDEX node_entries_key ON node_entries(key, seq);
    CREATE TABLE node_checkpoints (size INTEGER PRIMARY KEY, checkpoint TEXT NOT NULL, signedAt INTEGER NOT NULL);
    CREATE TABLE node_foreign (
        address TEXT NOT NULL, seq INTEGER NOT NULL, leaf TEXT NOT NULL, entry TEXT, key TEXT NOT NULL, type TEXT NOT NULL,
        op TEXT NOT NULL CHECK (op IN ('put', 'del')), at TEXT NOT NULL, checkpoint TEXT NOT NULL, proof TEXT NOT NULL,
        verifiedAt INTEGER NOT NULL, PRIMARY KEY (address, seq)
    );
    CREATE INDEX node_foreign_key ON node_foreign(address, key, seq);
    CREATE TABLE node_edges (
        id INTEGER PRIMARY KEY, target TEXT NOT NULL, rel TEXT NOT NULL, address TEXT NOT NULL, seq INTEGER NOT NULL,
        key TEXT NOT NULL, at TEXT NOT NULL, UNIQUE (target, rel, address, key)
    );
    CREATE INDEX node_edges_target ON node_edges(target, rel, at, id);
    CREATE INDEX node_edges_author ON node_edges(address, key);
    CREATE TABLE node_texts (
        id INTEGER PRIMARY KEY, address TEXT NOT NULL, seq INTEGER NOT NULL, key TEXT NOT NULL, type TEXT NOT NULL,
        lang TEXT, at TEXT NOT NULL, text TEXT NOT NULL, UNIQUE (address, key)
    );
    CREATE INDEX node_texts_at ON node_texts(at, id);
    CREATE TABLE node_drafts (
        id TEXT PRIMARY KEY, choice TEXT NOT NULL, digest TEXT NOT NULL, cosign TEXT NOT NULL CHECK (cosign IN ('offered', 'required')),
        createdAt INTEGER NOT NULL, doneSeq INTEGER
    );
    CREATE TABLE node_authors (
        address TEXT PRIMARY KEY, host TEXT NOT NULL, document TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('ok', 'held')),
        problem TEXT, checkpoint TEXT, pinnedAt INTEGER NOT NULL, seenAt INTEGER NOT NULL
    );`;
