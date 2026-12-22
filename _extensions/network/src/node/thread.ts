import {
    checkEnvelope,
    CountsSchema,
    type EdgeRel,
    edgesOf,
    type Envelope,
    envelopeId,
    fail,
    formatReference,
    IndexPageSchema,
    keyOf,
    type KeySetState,
    parseReference,
    pass,
    type Verdict,
} from "@intentic/network-protocol";
import { type AuthorsDeps, type Holder, holdersOf, keySetFrom, readDoor } from "./authors.js";
import type { NodeStore } from "./node-store.js";
import type { SelfAuthor } from "./self.js";
import { suiteVerify } from "./suite-verify.js";

/* WHAT REFERENCES A TARGET, as the agent's `network_thread` reads it. A target of this node's own author is answered from
   its own index (every envelope in it was verified when it was taken). Another author's target is asked of that
   author's holders (its own node first, where deliveries about it gather, then its shelters), and every envelope one
   hands out is checked here against its own author's key set, from this node's store or that holder's `keys` door,
   before its words are shown: an index can leave things out, never put words in someone's mouth. Items that do not
   verify, or do not reference the target, are left out and named. */

export interface ThreadItem {
    readonly id: string;
    readonly envelope: Envelope;
    readonly rels: readonly EdgeRel[];
}

export interface Thread {
    readonly target: string;
    // Whose index answered: this node, or a holder of the target's author.
    readonly where: string;
    readonly counts: Partial<Record<EdgeRel, number>>;
    readonly items: readonly ThreadItem[];
    readonly leftOut: readonly string[];
}

export interface ThreadDeps extends AuthorsDeps {
    readonly self: SelfAuthor;
}

const AUTHORS_MAX = 20;

const relsOf = (envelope: Envelope, target: string): EdgeRel[] =>
    envelope.record === undefined ? [] : edgesOf(envelope.record).filter((edge) => edge.target === target).map((edge) => edge.rel);

const local = (store: NodeStore, target: string, rel: EdgeRel | undefined, limit: number): Thread => {
    const items = store.refs(target, rel, undefined, limit).flatMap((row): ThreadItem[] => {
        const envelope = store.held(row.envelope)?.envelope;
        return envelope === undefined ? [] : [{ id: row.envelope, envelope, rels: relsOf(envelope, target) }];
    });
    return { target, where: `this sandbox`, counts: store.counts(target), items, leftOut: [] };
};

// Each item's author's key set, read once per thread: this node's, merged with what the holder that answered serves.
const keySets = (deps: ThreadDeps, holder: Holder, signal: AbortSignal) => {
    const known = new Map<string, Promise<Verdict<KeySetState>>>();
    return (author: string): Promise<Verdict<KeySetState>> => {
        const found = known.get(author);
        if (found !== undefined) {
            return found;
        }
        if (known.size >= AUTHORS_MAX) {
            return Promise.resolve(fail(`more authors than one read checks`));
        }
        const reading = keySetFrom(deps, author, [holder], signal).then((set) => (set.ok ? pass(set.value.state) : fail<KeySetState>(set.reason)));
        known.set(author, reading);
        return reading;
    };
};

const checked = async (setOf: ReturnType<typeof keySets>, envelope: Envelope, target: string): Promise<Verdict<ThreadItem>> => {
    const id = envelopeId(envelope);
    const where = `${envelope.head.author} ${(envelope.record === undefined ? undefined : keyOf(envelope.record)) ?? id}`;
    const rels = relsOf(envelope, target);
    if (rels.length === 0) {
        return fail(`${where}: it does not reference the target`);
    }
    const set = await setOf(envelope.head.author);
    if (!set.ok) {
        return fail(`${where}: ${set.reason}`);
    }
    const verdict = checkEnvelope(envelope, set.value, suiteVerify);
    return verdict.ok ? pass({ id, envelope, rels }) : fail(`${where}: ${verdict.reason}`);
};

const remote = async (deps: ThreadDeps, author: string, target: string, rel: EdgeRel | undefined, limit: number, signal: AbortSignal): Promise<Thread> => {
    const holders = holdersOf(deps.store, author);
    if (holders.length === 0) {
        throw new Error(`no holder of ${author} is known here: follow it by its host or domain first, so its node can be found`);
    }
    const reasons: string[] = [];
    for (const holder of holders) {
        const page = await readDoor(deps.net, holder, `index/refs`, { target, limit, rel }, IndexPageSchema, signal);
        if (!page.ok) {
            reasons.push(page.reason);
            continue;
        }
        const counts = await readDoor(deps.net, holder, `index/counts`, { target }, CountsSchema, signal);
        const setOf = keySets(deps, holder, signal);
        const results = await Promise.all(page.value.items.map((envelope) => checked(setOf, envelope, target)));
        return {
            target,
            where: holder.url,
            counts: counts.ok ? counts.value.counts : {},
            items: results.flatMap((result) => (result.ok ? [result.value] : [])),
            leftOut: results.flatMap((result) => (result.ok ? [] : [result.reason])),
        };
    }
    throw new Error(`no holder of ${author} answered its index: ${reasons.join(`; `)}`);
};

export const readThread = async (deps: ThreadDeps, asked: string, rel: EdgeRel | undefined, limit: number, signal: AbortSignal): Promise<Thread> => {
    const ref = parseReference(asked.trim());
    // The one spelling an index keys a target by (refs.ts formatReference).
    const target = ref === undefined ? asked.trim() : formatReference(ref);
    const author = ref !== undefined && (ref.kind === `author` || ref.kind === `envelope` || ref.kind === `record`) ? ref.author : undefined;
    if (author === undefined || author === deps.self.author()) {
        return local(deps.store, target, rel, limit);
    }
    return remote(deps, author, target, rel, limit, signal);
};
