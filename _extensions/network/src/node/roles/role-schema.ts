/* THE ROLES ON DISK: migration 10 of server/store.ts, beside the node's own tables (schema.ts NODE3_MIGRATION). What a
   shelter, a registry and a guide keep for others, and what this sandbox keeps as a client of theirs:
   - node3_inbox       deliveries a shelter holds for the authors it shelters, oldest first, until the author pulls and
                       acknowledges them or their sender erases them (node-store.ts applyErasures): the envelope, the
                       sender's statements carried with it, its size and when it came;
   - node3_nonces      the nonce of every signed request this holder took in the last five minutes, so none is taken twice;
   - node3_shelters    this author's own shelters as it last pushed to and pulled from them: the shelter's author id, how
                       many of this author's counts it holds of how many there are, when, and what went wrong;
   - node3_scope       the authors a registry keeps, why each is in scope, and how its last sync went (the holders that
                       answered, and why it fell short);
   - guide3_holders    the holders a guide knows, how it heard of each (a seed, an announcement, another page's `peers`),
                       and the last time it read and verified that holder's catalog;
   - guide3_pages      every catalog page it verified, as signed, so it hands out the holder's own words;
   - guide3_entries    one row per author a page lists, with its types and languages: what a search reads;
   - node3_checks      a reader's spot checks of holders: per holder and author, how many counts it asked and which ones
                       the holder could not back; a holder that missed any loses rank at this reader;
   - follow3_authors.ranked   the holders the last read of a followed author used, each with its coverage and checks. */

export const ROLES_MIGRATION = `CREATE TABLE node3_inbox (
        seq INTEGER PRIMARY KEY, recipient TEXT NOT NULL, id TEXT NOT NULL, envelope TEXT NOT NULL, statements TEXT,
        bytes INTEGER NOT NULL, receivedAt INTEGER NOT NULL, UNIQUE (recipient, id)
    );
    CREATE TABLE node3_nonces (nonce TEXT PRIMARY KEY, at INTEGER NOT NULL);
    CREATE INDEX node3_nonces_at ON node3_nonces(at);
    CREATE TABLE node3_shelters (
        url TEXT PRIMARY KEY, holder TEXT, held INTEGER NOT NULL DEFAULT 0, known INTEGER NOT NULL DEFAULT 0,
        pushedAt INTEGER, pulledAt INTEGER, pulled INTEGER NOT NULL DEFAULT 0, error TEXT
    );
    CREATE TABLE node3_scope (
        author TEXT PRIMARY KEY, why TEXT NOT NULL, syncedAt INTEGER, holders TEXT NOT NULL DEFAULT '[]', problem TEXT
    );
    CREATE TABLE guide3_holders (
        url TEXT PRIMARY KEY, holder TEXT, via TEXT NOT NULL, roles TEXT NOT NULL DEFAULT '[]', addedAt INTEGER NOT NULL,
        fetchedAt INTEGER, problem TEXT
    );
    CREATE TABLE guide3_pages (url TEXT NOT NULL, offset INTEGER NOT NULL, page TEXT NOT NULL, PRIMARY KEY (url, offset));
    CREATE TABLE guide3_entries (
        url TEXT NOT NULL, offset INTEGER NOT NULL, author TEXT NOT NULL, types TEXT NOT NULL, languages TEXT NOT NULL,
        PRIMARY KEY (url, author)
    );
    CREATE INDEX guide3_entries_author ON guide3_entries(author);
    CREATE TABLE node3_checks (
        url TEXT NOT NULL, author TEXT NOT NULL, checkedAt INTEGER NOT NULL, asked INTEGER NOT NULL, missed TEXT NOT NULL,
        PRIMARY KEY (url, author)
    );
    ALTER TABLE follow3_authors ADD COLUMN ranked TEXT NOT NULL DEFAULT '[]';`;
