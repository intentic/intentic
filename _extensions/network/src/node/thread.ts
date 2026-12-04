import {
    type Bundle,
    checkBundle,
    CountsSchema,
    type EdgeRel,
    edgesOf,
    type Entry,
    fail,
    formatRef,
    IndexPageSchema,
    parseRef,
    pass,
    type Verdict,
} from "@intentic/network-protocol";
import type { SandboxIdentity } from "@intentic/sandbox-contract/schemas/s2s";
import { pinAuthor, verifierFor } from "./authors.js";
import { bundlerFor } from "./bundles.js";
import { type NodeNet, V2_PREFIX } from "./node-net.js";
import type { NodeStore } from "./node-store.js";

/* WHAT REFERENCES A TARGET, as the agent's `network_thread` reads it. A target of this node's own is answered from its
   own index (every foreign item in it was verified when its notify was taken). Another author's target is asked of that
   author's node, where its thread gathers, and every bundle it hands out is checked here against its own author's pinned
   identity before its words are shown: an index can leave things out, never put words in someone's mouth. Items that do
   not verify, or do not reference the target, are left out and named. */

export interface ThreadItem {
    readonly address: string;
    readonly seq: number;
    readonly entry: Entry;
    readonly rels: readonly EdgeRel[];
}

export interface Thread {
    readonly target: string;
    // Whose index answered: this node, or the target's author.
    readonly where: string;
    readonly counts: Partial<Record<EdgeRel, number>>;
    readonly items: readonly ThreadItem[];
    readonly leftOut: readonly string[];
}

export interface ThreadDeps {
    readonly store: NodeStore;
    readonly net: NodeNet;
    readonly ownAddresses: () => Promise<readonly string[]>;
    readonly ownDocument: () => Promise<SandboxIdentity>;
    readonly now: () => number;
}

const AUTHORS_MAX = 20;

const relsOf = (entry: Entry, target: string): EdgeRel[] =>
    entry.op === `put` && entry.record !== undefined ? edgesOf(entry.record).filter((edge) => edge.target === target).map((edge) => edge.rel) : [];

const local = async (deps: ThreadDeps, target: string, rel: EdgeRel | undefined, limit: number): Promise<Thread> => {
    const bundle = bundlerFor(deps.store, await deps.ownAddresses());
    const items = deps.store.refs(target, rel, undefined, limit).flatMap((row) => {
        const found = bundle(row.address, row.seq);
        return found === undefined ? [] : [{ address: found.address, seq: found.seq, entry: found.entry, rels: relsOf(found.entry, target) }];
    });
    return { target, where: `this sandbox`, counts: deps.store.counts(target), items, leftOut: [] };
};

// Each item's author's identity, pinned on first sight; this node's own for its own items.
const identities = (deps: ThreadDeps) => {
    const known = new Map<string, Promise<Verdict<SandboxIdentity>>>();
    return async (address: string): Promise<Verdict<SandboxIdentity>> => {
        if ((await deps.ownAddresses()).includes(address)) {
            return pass(await deps.ownDocument());
        }
        const found = known.get(address);
        if (found !== undefined) {
            return found;
        }
        if (known.size >= AUTHORS_MAX) {
            return fail(`more authors than one read checks`);
        }
        const pinning = pinAuthor(deps.net, deps.store, address, deps.now()).then((pinned) => (pinned.ok ? pass(pinned.author.document) : fail<SandboxIdentity>(pinned.reason)));
        known.set(address, pinning);
        return pinning;
    };
};

const checked = async (identityOf: ReturnType<typeof identities>, bundle: Bundle, target: string): Promise<Verdict<ThreadItem>> => {
    const where = `${bundle.address} entry ${bundle.seq}`;
    const rels = relsOf(bundle.entry, target);
    if (rels.length === 0) {
        return fail(`${where}: it does not reference the target`);
    }
    const identity = await identityOf(bundle.address);
    if (!identity.ok) {
        return fail(`${where}: ${identity.reason}`);
    }
    const verdict = await checkBundle(bundle, verifierFor(identity.value));
    return verdict.ok ? pass({ address: bundle.address, seq: bundle.seq, entry: bundle.entry, rels }) : fail(`${where}: ${verdict.reason}`);
};

const remote = async (deps: ThreadDeps, author: string, target: string, rel: EdgeRel | undefined, limit: number, signal: AbortSignal): Promise<Thread> => {
    const pinned = await pinAuthor(deps.net, deps.store, author, deps.now());
    if (!pinned.ok) {
        throw new Error(`${author}'s node cannot be read: ${pinned.reason}`);
    }
    const query = `target=${encodeURIComponent(target)}`;
    const [page, counts] = await Promise.all([
        deps.net.get(pinned.author.host, `${V2_PREFIX}/index/refs?${query}&limit=${limit}${rel === undefined ? `` : `&rel=${rel}`}`, signal),
        deps.net.get(pinned.author.host, `${V2_PREFIX}/index/counts?${query}`, signal),
    ]);
    const items = IndexPageSchema.safeParse(page.body);
    if (page.status !== 200 || !items.success) {
        throw new Error(`${author}'s node answered no index page (HTTP ${page.status})`);
    }
    const identityOf = identities(deps);
    const results = await Promise.all(items.data.items.map((bundle) => checked(identityOf, bundle, target)));
    return {
        target,
        where: author,
        counts: CountsSchema.safeParse(counts.body).data?.counts ?? {},
        items: results.flatMap((result) => (result.ok ? [result.value] : [])),
        leftOut: results.flatMap((result) => (result.ok ? [] : [result.reason])),
    };
};

export const readThread = async (deps: ThreadDeps, asked: string, rel: EdgeRel | undefined, limit: number, signal: AbortSignal): Promise<Thread> => {
    const ref = parseRef(asked.trim());
    // The one spelling an index keys a target by (refs.ts formatRef).
    const target = ref === undefined ? asked.trim() : formatRef(ref);
    const author = ref !== undefined && `address` in ref ? ref.address : undefined;
    if (author === undefined || (await deps.ownAddresses()).includes(author)) {
        return local(deps, target, rel, limit);
    }
    return remote(deps, author, target, rel, limit, signal);
};
