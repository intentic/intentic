import { DOOR_MOUNT, type EdgeRel, type NetworkRecord, PersonSchema, type Reference, RefFieldSchema, referenceOf, SCHEMA_ORG, SHELTER_CONTACT } from "@intentic/network-protocol";
import type { Publishing as PublishingView, ShelterLink } from "../wire.js";
import { type AuthorsDeps, PERSON_KEY } from "./authors.js";
import { commentChoice, headlineOf, postChoice, type Publication, publicationChoice, type Reaction, reactionChoice, reactionTarget, refFrom } from "./build.js";
import type { NodeDraft, NodeQueue } from "./node-queue.js";
import { kindOf } from "./policy.js";
import type { Filed, Publishing } from "./publishing.js";
import type { SelfAuthor } from "./self.js";
import { readThread, type Thread } from "./thread.js";

/* WHAT THE AGENT'S TOOLS, THE COMPOSER (and a suite) ASK OF THE NODE: react to a target or take a reaction back,
   comment, publish a post, an article or a blog post, withdraw one, read what references a target, and this author's
   envelopes as the Published tab lists them. Every write goes through the policy (publishing.ts); none bypasses it. */

const OVERVIEW_ROWS = 50;
// The most earlier versions one withdrawal erases.
const ERASED_PER_WITHDRAWAL = 16;

// A draft as the Published tab lists it while it waits for a yes.
const waitingOf = (draft: NodeDraft): PublishingView[`waiting`][number] => ({
    id: draft.id,
    kind: draft.choice.op === `del` ? `withdraw` : `publish`,
    headline: (draft.choice.op === `put` ? headlineOf(draft.choice.record) : undefined) ?? draft.choice.key,
    createdAt: draft.createdAt,
    cosign: draft.cosign,
});

export interface ServiceDeps extends AuthorsDeps {
    readonly queue: NodeQueue;
    readonly self: SelfAuthor;
    readonly publishing: Publishing;
    // This author's shelters as last reached (client/shelter-client.ts); left out, none are shown.
    readonly shelters?: (() => ShelterLink[]) | undefined;
}

// This author's envelopes as the Published tab lists them, and the drafts waiting for a yes.
const overviewOf = (deps: ServiceDeps): Omit<PublishingView, `earlier`> => {
    const { store } = deps;
    const author = deps.self.author();
    const waiting = deps.queue.waiting().map(waitingOf);
    const problem = deps.self.problem();
    const base = problem === undefined ? {} : { problem };
    if (author === undefined) {
        return { ...base, size: 0, published: [], shelters: [], waiting };
    }
    const published = store.newest(author, OVERVIEW_ROWS).map((row) => ({
        id: row.id,
        n: row.n,
        key: row.key,
        type: row.type,
        op: row.op,
        headline: row.envelope?.head.op === `put` ? (headlineOf(row.envelope.record) ?? null) : null,
        at: row.at,
        erased: row.envelope === undefined,
        current: row.current,
        cosigned: row.envelope?.head[`cosign`] !== undefined,
    }));
    const host = deps.self.known()?.document.host;
    const located = host === undefined ? {} : { catalogUrl: `https://${host}${DOOR_MOUNT}catalog` };
    return { ...base, ...located, size: store.listedCount(author), author, published, shelters: deps.shelters?.() ?? [], waiting };
};

// This author's profile with the shelters given, first preferred, in place of the ones it lists: its other contact points
// and fields kept, and a name taken from what it said before, or the sandbox's own.
const personWith = (current: NetworkRecord | undefined, shelters: readonly string[], fallbackName: string): NetworkRecord => {
    const person = PersonSchema.safeParse(current).data;
    const others = (person?.contactPoint ?? []).filter((point) => point.contactType !== SHELTER_CONTACT);
    const points = [...shelters.map((url) => ({ "@type": `ContactPoint` as const, contactType: SHELTER_CONTACT, url })), ...others].slice(0, 8);
    const { contactPoint: _old, ...rest } = person ?? { "@context": SCHEMA_ORG, "@type": `Person`, name: fallbackName };
    return points.length === 0 ? { ...rest, "@type": `Person` } : { ...rest, "@type": `Person`, contactPoint: points };
};

export const createNodeService = (deps: ServiceDeps) => {
    const { store, publishing } = deps;

    // The record a reference names, as this node holds it.
    const recordAt = (ref: Reference): NetworkRecord | undefined => {
        if (ref.kind === `envelope`) {
            return store.held(ref.id)?.envelope?.record;
        }
        return ref.kind === `record` ? store.currentRecord(ref.author, ref.key)?.record : undefined;
    };

    // The thread a reply joins: the parent's own thread when the parent is a comment this node holds, else its parent.
    const threadOf = (parent: Reference): Reference | undefined => {
        const record = recordAt(parent);
        if (record?.[`@type`] !== `Comment`) {
            return undefined;
        }
        return referenceOf(RefFieldSchema.safeParse(record[`isPartOf`]).data) ?? referenceOf(RefFieldSchema.safeParse(record[`parentItem`]).data);
    };

    return {
        react: async (reaction: Reaction, target: string, undo: boolean): Promise<Filed> => {
            const choice = reactionChoice(reaction, reactionTarget(reaction, target));
            if (!undo) {
                return publishing.file(choice, `${reaction} on the Network: ${target}`, `Publishes a ${reaction} of ${target} as this sandbox's intentic-network/3 author. Anyone can read it; that author is sent it.`);
            }
            const { author } = await deps.self.ensure();
            const erases = store.versionsAt(author, choice.key, ERASED_PER_WITHDRAWAL);
            if (store.current(author, choice.key)?.op !== `put` || erases.length === 0) {
                return { kind: `unchanged`, reason: `this sandbox has no ${reaction} of that to take back` };
            }
            return publishing.file({ op: `del`, key: choice.key, erases }, `Take back a ${reaction} on the Network: ${target}`, `Removes this sandbox's ${reaction} of ${target} and erases the envelope that made it.`);
        },
        comment: async (text: string, parentItem: string, inLanguage?: string): Promise<Filed> => {
            const parent = refFrom(parentItem);
            if (parent.kind === `author`) {
                throw new Error(`a comment answers a record, not an author: inp://<author id>/<Type>/<rkey>`);
            }
            const choice = commentChoice({ text, parent, thread: threadOf(parent), inLanguage, now: deps.now() });
            return publishing.file(choice, `Comment on the Network: ${text.slice(0, 120)}`, [`Publishes this comment on ${parentItem} as this sandbox's intentic-network/3 author; that author is sent it.`, ``, text].join(`\n`));
        },
        // A post, an article or a blog post, filed for a person's yes (authored content always waits for one).
        publish: async (input: Publication): Promise<Filed> => {
            const choice = publicationChoice(input, deps.now());
            const title = headlineOf(choice.record) ?? input.text.slice(0, 120);
            const kind = input.type === `SocialMediaPosting` ? `post` : input.type === `Article` ? `article` : `blog post`;
            return publishing.file(
                choice,
                `Publish to the Network: ${title}`,
                [
                    `Publishes this ${kind} as this sandbox's intentic-network/3 author, in an envelope its device key signs. Anyone can read and verify it; withdrawing it later erases its words but leaves a trace that something was there.`,
                    ``,
                    ...(input.type === `SocialMediaPosting` ? [] : [`**${title}**`, ``]),
                    input.text,
                ].join(`\n`),
            );
        },
        // Takes back a post, an article, a comment or the profile this author holds now: a del at its key that erases every
        // version of it still here, filed for a person's yes.
        retract: async (id: string): Promise<Filed> => {
            const { author } = await deps.self.ensure();
            const held = store.held(id);
            const record = held?.envelope?.record;
            if (held === undefined || held.author !== author || record === undefined || store.current(author, held.key)?.id !== id || kindOf(held.key) !== `authored`) {
                throw new Error(`envelope ${id} is not a record this sandbox holds now that can be withdrawn`);
            }
            const title = headlineOf(record) ?? held.key;
            return publishing.file(
                { op: `del`, key: held.key, erases: store.versionsAt(author, held.key, ERASED_PER_WITHDRAWAL) },
                `Withdraw from the Network: ${title}`,
                `Removes ${held.key} and erases its words. Copies others already took are not recalled; a reader that follows this author drops it on its next read.`,
            );
        },
        overview: (): Omit<PublishingView, `earlier`> => overviewOf(deps),
        // This author's shelters set (door addresses, first preferred; none to sleep without one): its `Person/self`
        // written with them, filed for a person's yes like any profile change.
        setShelters: async (urls: readonly string[], name: string): Promise<Filed> => {
            const { author } = await deps.self.ensure();
            const record = personWith(store.currentRecord(author, PERSON_KEY)?.record, urls, name);
            const listed = urls.length === 0 ? `no shelter` : urls.join(`, `);
            return publishing.file(
                { op: `put`, key: PERSON_KEY, record },
                `Set this author's shelters on the Network: ${listed.slice(0, 120)}`,
                urls.length === 0
                    ? `Writes this sandbox's intentic-network/3 profile without shelters: readers reach it only while it is awake, and what it is sent waits for it to wake.`
                    : [`Writes this sandbox's intentic-network/3 profile naming these shelters, first preferred. What it publishes is pushed to them, so readers can read it while the sandbox sleeps, and what it is sent waits in their inboxes.`, ``, ...urls.map((url) => `- ${url}`)].join(`\n`),
            );
        },
        post: (text: string): Promise<Filed> =>
            publishing.file(postChoice(text, deps.now()), `Post to the Network: ${text.slice(0, 120)}`, [`Publishes this post as this sandbox's intentic-network/3 author.`, ``, text].join(`\n`)),
        thread: (target: string, rel: EdgeRel | undefined, limit: number, signal: AbortSignal): Promise<Thread> => readThread(deps, target, rel, limit, signal),
    };
};

export type NodeService = ReturnType<typeof createNodeService>;
