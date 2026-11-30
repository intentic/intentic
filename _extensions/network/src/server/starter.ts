import type { z } from "zod";
import type { AddSourceSchema } from "../wire.js";
import { sourceInput } from "./poller.js";
import type { NetworkStore } from "./store.js";

/* THE STARTER SOURCES: what a new Network reads before its owner has chosen anything, so the feed has something in it the
   first time it is opened, without anyone learning what a relay or a handle is first. Public, read without signing in, and
   each read live through these bridges on 2026-11-30. Seeded once per store: a starter the owner removes stays removed,
   and the Sources tab offers them again only when no source is left. */

type StarterSource = z.input<typeof AddSourceSchema> & { readonly label: string };

export const STARTER_SOURCES: readonly StarterSource[] = [
    { kind: `rss`, address: `https://hnrss.org/frontpage`, label: `Hacker News` },
    { kind: `rss`, address: `https://lobste.rs/rss`, label: `Lobsters` },
    { kind: `rss`, address: `https://simonwillison.net/atom/everything/`, label: `Simon Willison` },
    { kind: `rss`, address: `https://github.blog/feed/`, label: `GitHub Blog` },
    { kind: `rss`, address: `https://feeds.arstechnica.com/arstechnica/index`, label: `Ars Technica` },
    { kind: `rss`, address: `https://huggingface.co/blog/feed.xml`, label: `Hugging Face` },
    { kind: `bluesky`, address: `bsky.app`, label: `Bluesky` },
    { kind: `bluesky`, address: `atproto.com`, label: `AT Protocol` },
    // fiatjaf, who started Nostr; its notes arrive signed, so the feed shows what a verified source looks like.
    { kind: `nostr`, address: `3bf0c63fcb93463407af97a5e5ee64fa883d107ef9e558472c4eb9aaaefa459d`, label: `fiatjaf` },
];

const SEEDED = `starter-seeded`;

// Adds every starter source this store does not read yet, and answers how many it added. Run inside a transaction or
// alone; it opens none of its own, so a caller's transaction holds it.
const addMissing = (store: NetworkStore, now: number): number => {
    const known = new Set(store.sources().map((source) => `${source.kind} ${source.address}`));
    const missing = STARTER_SOURCES.map(sourceInput).filter((source) => !known.has(`${source.kind} ${source.address}`));
    // A millisecond apart, so the Sources tab lists them in this order (it sorts by when each was added).
    for (const [index, source] of missing.entries()) {
        store.add(source, now + index);
    }
    return missing.length;
};

// The first activation's seed: the starters, into a store with no sources, once. A store that already reads something
// (one from before starters existed) keeps exactly what its owner chose.
export const seedStarter = (store: NetworkStore, now: number): number =>
    store.transaction(() => {
        if (store.flag(SEEDED)) {
            return 0;
        }
        const added = store.sources().length === 0 ? addMissing(store, now) : 0;
        store.setFlag(SEEDED);
        return added;
    });

// A person asking for the starters back (the Sources tab's empty list): the ones missing, each read when next due.
export const addStarter = (store: NetworkStore, now: number): number => store.transaction(() => addMissing(store, now));
