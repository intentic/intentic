import {
    deletionOf,
    DOOR_MOUNT,
    type EdgeRel,
    formatReference,
    keyOf,
    type NetworkRecord,
    PersonSchema,
    type Reference,
    RefFieldSchema,
    referenceOf,
    SCHEMA_ORG,
    SHELTER_CONTACT,
} from "@intentic/network-protocol";
import type { Publishing as PublishingView, ShelterLink } from "../wire.js";
import { type AuthorsDeps, PERSON_KEY } from "./authors.js";
import { commentChoice, deleteChoice, headlineOf, postChoice, type Publication, publicationChoice, type Reaction, reactionChoice, reactionTarget, refFrom } from "./build.js";
import type { NodeDraft, NodeQueue } from "./node-queue.js";
import { envelopeRef, type HeldEnvelope, keyRef } from "./node-store.js";
import { kindOf } from "./policy.js";
import type { Filed, Publishing } from "./publishing.js";
import type { SelfAuthor } from "./self.js";
import { readThread, type Thread } from "./thread.js";

/* WHAT THE AGENT'S TOOLS, THE COMPOSER (and a suite) ASK OF THE NODE: react to a target or take a reaction back,
   comment, publish a post, an article or a blog post (or a new version of one), withdraw one, read what references a
   target, and this author's envelopes as the Published tab lists them. Taking something back is a DeleteAction of its
   key: every holder that applies it drops what was there and keeps a husk. Every write goes through the policy
   (publishing.ts); none bypasses it. */

const OVERVIEW_ROWS = 50;

// A draft as the Published tab lists it while it waits for a yes.
const waitingOf = (draft: NodeDraft): PublishingView[`waiting`][number] => {
    const deletion = deletionOf(draft.choice.record);
    return {
        id: draft.id,
        kind: deletion === undefined ? `publish` : `withdraw`,
        headline: (deletion === undefined ? headlineOf(draft.choice.record) : formatReference(deletion)) ?? draft.choice.record[`@type`],
        createdAt: draft.createdAt,
        cosign: draft.cosign,
    };
};

// One of this author's envelopes as the Published tab lists it.
const publishedOf = (row: HeldEnvelope & { readonly current: boolean }): PublishingView[`published`][number] => {
    const deletes = row.names === undefined ? (row.type === `DeleteAction` && row.key !== undefined ? keyRef(row.author, row.key) : null) : envelopeRef(row.author, row.names);
    return {
        id: row.id,
        n: row.n,
        key: row.key ?? null,
        type: row.type ?? (row.lane === `sealed` ? `sealed` : `unknown`),
        headline: deletes === null ? (headlineOf(row.envelope?.record) ?? null) : null,
        at: row.at,
        deletes,
        husk: row.husk,
        deleted: row.deletedBy !== undefined,
        current: row.current,
        cosigned: row.served.head[`cosign`] !== undefined,
    };
};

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
    const published = store.newest(author, OVERVIEW_ROWS).map(publishedOf);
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
                return publishing.file(choice, `${reaction} on the Network: ${target}`, `Publishes a ${reaction} of ${target} as this sandbox's intentic-network/4 author. Anyone can read it; that author is sent it.`);
            }
            const { author } = await deps.self.ensure();
            const key = keyOf(choice.record) ?? ``;
            if (store.currentRecord(author, key) === undefined) {
                return { kind: `unchanged`, reason: `this sandbox has no ${reaction} of that to take back` };
            }
            return publishing.file(deleteChoice(author, key), `Take back a ${reaction} on the Network: ${target}`, `Publishes a DeleteAction of this sandbox's ${reaction} of ${target}: every reader that applies it drops the ${reaction}.`);
        },
        comment: async (text: string, parentItem: string, inLanguage?: string): Promise<Filed> => {
            const parent = refFrom(parentItem);
            if (parent.kind === `author`) {
                throw new Error(`a comment answers a record, not an author: inp://<author id>/<Type>/<rkey>`);
            }
            const choice = commentChoice({ text, parent, thread: threadOf(parent), inLanguage, now: deps.now() });
            return publishing.file(choice, `Comment on the Network: ${text.slice(0, 120)}`, [`Publishes this comment on ${parentItem} as this sandbox's intentic-network/4 author; that author is sent it.`, ``, text].join(`\n`));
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
                    `Publishes this ${kind} as this sandbox's intentic-network/4 author, in an envelope its device key signs. Anyone can read and verify it; withdrawing it later takes its words down everywhere it is applied, leaving a husk that shows something was there.`,
                    ``,
                    ...(input.type === `SocialMediaPosting` ? [] : [`**${title}**`, ``]),
                    input.text,
                ].join(`\n`),
            );
        },
        // Takes back a post, an article, a comment or the profile this author holds now: a DeleteAction of its key, which
        // takes every version of it down, filed for a person's yes.
        retract: async (id: string): Promise<Filed> => {
            const { author } = await deps.self.ensure();
            const held = store.held(id);
            const record = held?.envelope?.record;
            const key = held?.key;
            if (held === undefined || held.author !== author || record === undefined || key === undefined || store.currentRecord(author, key)?.id !== id || kindOf(key) !== `authored`) {
                throw new Error(`envelope ${id} is not a record this sandbox holds now that can be withdrawn`);
            }
            const title = headlineOf(record) ?? key;
            return publishing.file(
                deleteChoice(author, key),
                `Withdraw from the Network: ${title}`,
                `Publishes a DeleteAction of ${key}: this node and every holder and reader that applies it drop its words and keep only a husk, so its count stays accounted for. Copies someone saved outside the network are not recalled.`,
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
                { record },
                `Set this author's shelters on the Network: ${listed.slice(0, 120)}`,
                urls.length === 0
                    ? `Writes this sandbox's intentic-network/4 profile without shelters: readers reach it only while it is awake, and what it is sent waits for it to wake.`
                    : [`Writes this sandbox's intentic-network/4 profile naming these shelters, first preferred. What it publishes is pushed to them, so readers can read it while the sandbox sleeps, and what it is sent waits in their inboxes.`, ``, ...urls.map((url) => `- ${url}`)].join(`\n`),
            );
        },
        post: (text: string): Promise<Filed> =>
            publishing.file(postChoice(text, deps.now()), `Post to the Network: ${text.slice(0, 120)}`, [`Publishes this post as this sandbox's intentic-network/4 author.`, ``, text].join(`\n`)),
        thread: (target: string, rel: EdgeRel | undefined, limit: number, signal: AbortSignal): Promise<Thread> => readThread(deps, target, rel, limit, signal),
    };
};

export type NodeService = ReturnType<typeof createNodeService>;
