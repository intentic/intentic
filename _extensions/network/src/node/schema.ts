/* THE intentic-network/2 NODE ON DISK (2026-12-04 to 2026-12-05): migration 6 of server/store.ts. Nothing writes these
   tables any more and nothing deletes them: the sandbox's own v2 entries are listed read-only under Earlier
   (earlier/earlier-v2.ts), and the rest stays as it was. The intentic-network/3 node's tables are NODE3_MIGRATION below, and the
   intentic-network/4 node's NODE4_MIGRATION after them.
   As it was, every table prefixed `node_`:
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


/* THE intentic-network/3 NODE ON DISK (2026-12-05 to 2026-12-06): migration 8 of server/store.ts, every table prefixed
   `node3_`. Nothing writes these tables any more and nothing deletes them: v3 data is not carried into v4 (author ids
   changed, and v3 lived under a day), and the sandbox's own v3 envelopes are listed read-only under Earlier
   (earlier/earlier-v3.ts). As it was, one store for every author's envelopes:
   - node3_envelopes   every envelope held: who (author, signer, lane, count), its id, record key, type, op and signed
                       time, its canonical JSON (NULL once an eraser named its slot), and when and from where it came
                       (`self`, `deliver`, or the holder it was read from);
   - node3_erasures    the slots an eraser this node holds named (author, signer, lane, count), with the eraser's id: what
                       is served as a stub, and what an envelope arriving later is stored erased against;
   - node3_statements  every key-log statement held, per author; the log is read from them (key-log.ts checkKeyLog);
   - node3_heads       per author and device key, the highest count this node verified an envelope at: a max is only
                       trusted once shown;
   - node3_edges       the reverse index (record-edges.ts) of every current public record: a later version at the key
                       replaces its rows, a del or an erasure of the current version removes them;
   - node3_texts       the words of each current public record, what index/search reads (FTS5 over it where SQLite has
                       it, created by node-store.ts, else LIKE);
   - node3_drafts      envelopes waiting for a person's yes in the approvals queue, by the queue item's id;
   - node3_self        which author is this sandbox's own: its genesis key's id, signed once;
   - node3_locators    hosts proven to be an author's own node (its catalog names the author, it serves the key log, and
                       its s2s identity document names a key in force there): where a delivery to that author goes when
                       its profile lists no shelter;
   - node3_outbox      deliveries of this sandbox's envelopes to the authors they concern, tried until accepted. */

export const NODE3_MIGRATION = `CREATE TABLE node3_envelopes (
        id TEXT PRIMARY KEY, author TEXT NOT NULL, signer TEXT NOT NULL, lane TEXT NOT NULL CHECK (lane IN ('public', 'sealed')),
        n INTEGER NOT NULL, key TEXT NOT NULL, type TEXT NOT NULL, op TEXT NOT NULL CHECK (op IN ('put', 'del')), at TEXT NOT NULL,
        envelope TEXT, via TEXT NOT NULL, receivedAt INTEGER NOT NULL
    );
    CREATE INDEX node3_envelopes_slot ON node3_envelopes(author, signer, lane, n);
    CREATE INDEX node3_envelopes_key ON node3_envelopes(author, key, at, id);
    CREATE INDEX node3_envelopes_received ON node3_envelopes(author, receivedAt);
    CREATE TABLE node3_erasures (
        author TEXT NOT NULL, signer TEXT NOT NULL, lane TEXT NOT NULL CHECK (lane IN ('public', 'sealed')), n INTEGER NOT NULL,
        by TEXT NOT NULL, PRIMARY KEY (author, signer, lane, n)
    );
    CREATE TABLE node3_statements (author TEXT NOT NULL, id TEXT NOT NULL, n INTEGER NOT NULL, statement TEXT NOT NULL, receivedAt INTEGER NOT NULL, PRIMARY KEY (author, id));
    CREATE TABLE node3_heads (author TEXT NOT NULL, signer TEXT NOT NULL, max INTEGER NOT NULL, PRIMARY KEY (author, signer));
    CREATE TABLE node3_edges (
        id INTEGER PRIMARY KEY, target TEXT NOT NULL, rel TEXT NOT NULL, author TEXT NOT NULL, key TEXT NOT NULL,
        envelope TEXT NOT NULL, at TEXT NOT NULL, UNIQUE (target, rel, author, key)
    );
    CREATE INDEX node3_edges_target ON node3_edges(target, rel, at, id);
    CREATE INDEX node3_edges_author ON node3_edges(author, key);
    CREATE TABLE node3_texts (
        id INTEGER PRIMARY KEY, author TEXT NOT NULL, key TEXT NOT NULL, envelope TEXT NOT NULL, type TEXT NOT NULL,
        lang TEXT, at TEXT NOT NULL, text TEXT NOT NULL, UNIQUE (author, key)
    );
    CREATE INDEX node3_texts_at ON node3_texts(at, id);
    CREATE TABLE node3_drafts (
        id TEXT PRIMARY KEY, choice TEXT NOT NULL, digest TEXT NOT NULL, cosign TEXT NOT NULL CHECK (cosign IN ('offered', 'required')),
        createdAt INTEGER NOT NULL, done TEXT
    );
    CREATE TABLE node3_self (id INTEGER PRIMARY KEY CHECK (id = 1), author TEXT NOT NULL, createdAt INTEGER NOT NULL);
    CREATE TABLE node3_locators (author TEXT NOT NULL, host TEXT NOT NULL, boundAt INTEGER NOT NULL, PRIMARY KEY (author, host));
    CREATE TABLE node3_outbox (
        id INTEGER PRIMARY KEY, envelope TEXT NOT NULL, recipient TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
        nextAt INTEGER NOT NULL, lastError TEXT, createdAt INTEGER NOT NULL, doneAt INTEGER, outcome TEXT,
        UNIQUE (envelope, recipient)
    );
    CREATE INDEX node3_outbox_due ON node3_outbox(doneAt, nextAt);`;


/* THE intentic-network/4 NODE ON DISK: migration 11 of server/store.ts, every table prefixed `node4_`. One store for every
   author's envelopes, this sandbox's own and others' alike (followed, delivered, pushed), so a shelter or a registry is
   the same store and doors holding more authors:
   - node4_envelopes   every envelope held: who (author, signer, lane, count), its id and signed time, the record key it
                       is a version at (derived from its record, `keyOf`; a DeleteAction's is the key it takes down; NULL
                       for a one-off, a sealed record, or a husk this node never saw whole), its record's type, the
                       envelope a DeleteAction names by id (`names`), the envelope as served (whole, or its husk once
                       this node dropped its content: `husk`, and `deletedBy` when a DeleteAction covered it), and when
                       and from where it came (`self`, `deliver`, `push`, or the holder it was read from);
   - node4_statements  every key statement held, per author, by id: an author's key set, read with checkKeySet (key-sets.ts);
   - node4_heads       per author and device key, the highest count this node verified an envelope or a husk at: a max is
                       only trusted once shown;
   - node4_edges       the reverse index (record-edges.ts) of every public record that stands, by the reference it stands
                       at (`inp://<author>/<Type>/<rkey>`, or `inp://<author>/<envelope id>` for a one-off): a later
                       version replaces its rows, a DeleteAction removes them;
   - node4_texts       the words of each public record that stands, what index/search reads (FTS5 over it where SQLite
                       has it, created by node-store.ts, else LIKE);
   - node4_drafts      records waiting for a person's yes in the approvals queue, by the queue item's id;
   - node4_self        which author is this sandbox's own: the hash of its inception, signed once;
   - node4_locators    hosts proven to be an author's own node (its catalog names the author, it serves the key set, and
                       its s2s identity document names a key in force there): where a delivery to that author goes when
                       its profile lists no shelter;
   - node4_outbox      deliveries of this sandbox's envelopes to the authors they concern, tried until accepted. */

export const NODE4_MIGRATION = `CREATE TABLE node4_envelopes (
        id TEXT PRIMARY KEY, author TEXT NOT NULL, signer TEXT NOT NULL, lane TEXT NOT NULL CHECK (lane IN ('public', 'sealed')),
        n INTEGER NOT NULL, at TEXT NOT NULL, key TEXT, type TEXT, names TEXT, envelope TEXT NOT NULL,
        husk INTEGER NOT NULL DEFAULT 0 CHECK (husk IN (0, 1)), deletedBy TEXT, via TEXT NOT NULL, receivedAt INTEGER NOT NULL
    );
    CREATE INDEX node4_envelopes_slot ON node4_envelopes(author, signer, lane, n);
    CREATE INDEX node4_envelopes_key ON node4_envelopes(author, key, at, id);
    CREATE INDEX node4_envelopes_names ON node4_envelopes(names);
    CREATE INDEX node4_envelopes_received ON node4_envelopes(author, receivedAt);
    CREATE TABLE node4_statements (author TEXT NOT NULL, id TEXT NOT NULL, statement TEXT NOT NULL, ord INTEGER NOT NULL, receivedAt INTEGER NOT NULL, PRIMARY KEY (author, id));
    CREATE TABLE node4_heads (author TEXT NOT NULL, signer TEXT NOT NULL, max INTEGER NOT NULL, PRIMARY KEY (author, signer));
    CREATE TABLE node4_edges (
        id INTEGER PRIMARY KEY, target TEXT NOT NULL, rel TEXT NOT NULL, author TEXT NOT NULL, ref TEXT NOT NULL,
        envelope TEXT NOT NULL, at TEXT NOT NULL, UNIQUE (target, rel, ref)
    );
    CREATE INDEX node4_edges_target ON node4_edges(target, rel, at, id);
    CREATE INDEX node4_edges_ref ON node4_edges(ref);
    CREATE TABLE node4_texts (
        id INTEGER PRIMARY KEY, author TEXT NOT NULL, ref TEXT NOT NULL UNIQUE, envelope TEXT NOT NULL, type TEXT NOT NULL,
        lang TEXT, at TEXT NOT NULL, text TEXT NOT NULL
    );
    CREATE INDEX node4_texts_at ON node4_texts(at, id);
    CREATE INDEX node4_texts_author ON node4_texts(author);
    CREATE TABLE node4_drafts (
        id TEXT PRIMARY KEY, choice TEXT NOT NULL, digest TEXT NOT NULL, cosign TEXT NOT NULL CHECK (cosign IN ('offered', 'required')),
        createdAt INTEGER NOT NULL, done TEXT
    );
    CREATE TABLE node4_self (id INTEGER PRIMARY KEY CHECK (id = 1), author TEXT NOT NULL, createdAt INTEGER NOT NULL);
    CREATE TABLE node4_locators (author TEXT NOT NULL, host TEXT NOT NULL, boundAt INTEGER NOT NULL, PRIMARY KEY (author, host));
    CREATE TABLE node4_outbox (
        id INTEGER PRIMARY KEY, envelope TEXT NOT NULL, recipient TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
        nextAt INTEGER NOT NULL, lastError TEXT, createdAt INTEGER NOT NULL, doneAt INTEGER, outcome TEXT,
        UNIQUE (envelope, recipient)
    );
    CREATE INDEX node4_outbox_due ON node4_outbox(doneAt, nextAt);`;
