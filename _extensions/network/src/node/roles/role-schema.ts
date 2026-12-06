/* THE ROLES ON DISK: migration 13 of server/store.ts, beside the node's own tables (schema.ts NODE4_MIGRATION). What a
   shelter, a registry and a guide keep for others, and what this sandbox keeps as a client of theirs. Migration 10 made
   the same tables for intentic-network/3 (`node3_`, `guide3_`), which nothing reads any more; ROLES_MIGRATION below is
   kept as it ran. The v4 ones:
   - node4_inbox       deliveries a shelter holds for the authors it shelters, oldest first, until the author pulls and
                       acknowledges them or a DeleteAction of their sender covers them (node-store.ts): the envelope, the
                       sender's statements carried with it, its size and when it came;
   - node4_nonces      the nonce of every signed request this holder took in the last five minutes, so none is taken twice;
   - node4_shelters    this author's own shelters as it last pushed to and pulled from them: the shelter's author id, how
                       many of this author's counts it holds of how many there are, when, and what went wrong;
   - node4_scope       the authors a registry keeps, why each is in scope, and how its last sync went (the holders that
                       answered, and why it fell short);
   - guide4_holders    the holders a guide knows, how it heard of each (a seed, an announcement, another page's `peers`),
                       and the last time it read and verified that holder's catalog;
   - guide4_pages      every catalog page it verified, as signed, so it hands out the holder's own words;
   - guide4_entries    one row per author a page lists, with its types and languages: what a search reads;
   - node4_checks      a reader's spot checks of holders: per holder and author, how many counts it asked and which ones
                       the holder could not back; a holder that missed any loses rank at this reader;
   (follow4_authors.ranked keeps the holders the last read of a followed author used, each with its coverage and checks.) */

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

export const ROLES4_MIGRATION = `CREATE TABLE node4_inbox (
        seq INTEGER PRIMARY KEY, recipient TEXT NOT NULL, id TEXT NOT NULL, envelope TEXT NOT NULL, statements TEXT,
        bytes INTEGER NOT NULL, receivedAt INTEGER NOT NULL, UNIQUE (recipient, id)
    );
    CREATE TABLE node4_nonces (nonce TEXT PRIMARY KEY, at INTEGER NOT NULL);
    CREATE INDEX node4_nonces_at ON node4_nonces(at);
    CREATE TABLE node4_shelters (
        url TEXT PRIMARY KEY, holder TEXT, held INTEGER NOT NULL DEFAULT 0, known INTEGER NOT NULL DEFAULT 0,
        pushedAt INTEGER, pulledAt INTEGER, pulled INTEGER NOT NULL DEFAULT 0, error TEXT
    );
    CREATE TABLE node4_scope (
        author TEXT PRIMARY KEY, why TEXT NOT NULL, syncedAt INTEGER, holders TEXT NOT NULL DEFAULT '[]', problem TEXT
    );
    CREATE TABLE guide4_holders (
        url TEXT PRIMARY KEY, holder TEXT, via TEXT NOT NULL, roles TEXT NOT NULL DEFAULT '[]', addedAt INTEGER NOT NULL,
        fetchedAt INTEGER, problem TEXT
    );
    CREATE TABLE guide4_pages (url TEXT NOT NULL, offset INTEGER NOT NULL, page TEXT NOT NULL, PRIMARY KEY (url, offset));
    CREATE TABLE guide4_entries (
        url TEXT NOT NULL, offset INTEGER NOT NULL, author TEXT NOT NULL, types TEXT NOT NULL, languages TEXT NOT NULL,
        PRIMARY KEY (url, author)
    );
    CREATE INDEX guide4_entries_author ON guide4_entries(author);
    CREATE TABLE node4_checks (
        url TEXT NOT NULL, author TEXT NOT NULL, checkedAt INTEGER NOT NULL, asked INTEGER NOT NULL, missed TEXT NOT NULL,
        PRIMARY KEY (url, author)
    );`;
