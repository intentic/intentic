import { type EdgeRel, type Ref, refOf, RefFieldSchema } from "@intentic/network-protocol";
import type { SandboxIdentity } from "@intentic/sandbox-contract/schemas/s2s";
import { DOOR_PREFIX } from "../peers/net.js";
import type { Publishing as PublishingView } from "../wire.js";
import { commentChoice, headlineOf, postChoice, type Publication, publicationChoice, type Reaction, reactionChoice, reactionTarget, refFrom } from "./build.js";
import type { NodeNet } from "./node-net.js";
import type { NodeDraft, NodeStore } from "./node-store.js";
import { kindOf } from "./policy.js";
import type { Filed, Publishing } from "./publishing.js";
import { readThread, type Thread } from "./thread.js";

/* WHAT THE AGENT'S TOOLS, THE COMPOSER (and a suite) ASK OF THE NODE: react to a target or take a reaction back,
   comment, publish a post, an article or a blog post, withdraw one, read what references a target, and the own log as
   the Published tab lists it. Every write goes through the policy (publishing.ts); none bypasses it. */

const OVERVIEW_ROWS = 50;

// A draft as the Published tab lists it while it waits for a yes.
const waitingOf = (draft: NodeDraft): PublishingView[`waiting`][number] => ({
    id: draft.id,
    kind: draft.choice.op === `del` ? `withdraw` : `publish`,
    headline: (draft.choice.op === `put` ? headlineOf(draft.choice.record) : undefined) ?? draft.choice.key,
    createdAt: draft.createdAt,
    cosign: draft.cosign,
});

export interface ServiceDeps {
    readonly store: NodeStore;
    readonly net: NodeNet;
    readonly publishing: Publishing;
    readonly ownAddresses: () => Promise<readonly string[]>;
    readonly ownDocument: () => Promise<SandboxIdentity>;
    readonly now: () => number;
}

export const createNodeService = (deps: ServiceDeps) => {
    const { store, publishing } = deps;

    // The thread a reply joins: the parent's own thread when the parent is a comment this node holds, else its parent.
    const threadOf = async (parent: Ref): Promise<Ref | undefined> => {
        if (parent.kind !== `entry`) {
            return undefined;
        }
        const own = (await deps.ownAddresses()).includes(parent.address);
        const entry = own ? store.own(parent.seq)?.entry : store.foreign(parent.address, parent.seq)?.entry;
        const record = entry?.op === `put` ? entry.record : undefined;
        if (record?.[`@type`] !== `Comment`) {
            return undefined;
        }
        return refOf(RefFieldSchema.safeParse(record[`isPartOf`]).data) ?? refOf(RefFieldSchema.safeParse(record[`parentItem`]).data);
    };

    return {
        react: async (reaction: Reaction, target: string, undo: boolean): Promise<Filed> => {
            const choice = reactionChoice(reaction, reactionTarget(reaction, target));
            if (!undo) {
                return publishing.file(choice, `${reaction} on the Network: ${target}`, `Writes a ${reaction} of ${target} to this sandbox's public intentic-network/2 log. Anyone can read it; that author's node is told.`);
            }
            const current = store.current(choice.key);
            if (current === undefined) {
                return { kind: `unchanged`, reason: `this sandbox has no ${reaction} of that to take back` };
            }
            return publishing.file(
                { op: `del`, key: choice.key, erases: [current.seq] },
                `Take back a ${reaction} on the Network: ${target}`,
                `Removes this sandbox's ${reaction} of ${target} from its intentic-network/2 log and erases the entry that made it.`,
            );
        },
        comment: async (text: string, parentItem: string, inLanguage?: string): Promise<Filed> => {
            const parent = refFrom(parentItem);
            if (parent.kind === `author`) {
                throw new Error(`a comment answers a record, not an author: inp://<address>/<seq>/<leaf>`);
            }
            const choice = commentChoice({ text, parent, thread: await threadOf(parent), inLanguage, now: deps.now() });
            return publishing.file(choice, `Comment on the Network: ${text.slice(0, 120)}`, [`Publishes this comment on ${parentItem} to this sandbox's public intentic-network/2 log; that author's node is told.`, ``, text].join(`\n`));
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
                    `Publishes this ${kind} to this sandbox's public intentic-network/2 log under a checkpoint its key signs. Anyone can read and verify it; withdrawing it later erases its words but leaves a trace that something was there.`,
                    ``,
                    ...(input.type === `SocialMediaPosting` ? [] : [`**${title}**`, ``]),
                    input.text,
                ].join(`\n`),
            );
        },
        // Takes back a post, an article, a comment or the profile this log holds now: a del at its key that erases every
        // version of it still here, filed for a person's yes.
        retract: async (seq: number): Promise<Filed> => {
            const entry = store.own(seq)?.entry;
            if (entry?.op !== `put` || store.current(entry.key)?.seq !== seq || kindOf(entry.key) !== `authored`) {
                throw new Error(`entry ${seq} is not a record this log holds now that can be withdrawn`);
            }
            const title = headlineOf(entry.record) ?? entry.key;
            return publishing.file(
                { op: `del`, key: entry.key, erases: store.wordsAt(entry.key) },
                `Withdraw from the Network: ${title}`,
                `Removes ${entry.key} from this sandbox's intentic-network/2 log and erases its words. Copies others already took are not recalled; a reader who follows this log drops it on its next read.`,
            );
        },
        // The own log as the Published tab lists it, and the drafts waiting for a yes.
        overview: async (): Promise<Omit<PublishingView, `earlier`>> => {
            // allow(silent-catch): a daemon from before 2.60.0 names no identity; the tab then shows no address
            const host = await deps.ownDocument().then((document) => document.host, () => undefined);
            const published = store.newest(OVERVIEW_ROWS).map((row) => ({
                seq: row.seq,
                key: row.key,
                type: row.type,
                op: row.op,
                headline: row.entry?.op === `put` ? (headlineOf(row.entry.record) ?? null) : null,
                at: row.at,
                erased: row.entry === undefined,
                current: row.current,
                cosigned: row.entry?.cosign !== undefined,
            }));
            const overview: Omit<PublishingView, `earlier`> = { size: store.listedCount(), published, waiting: store.waiting().map(waitingOf) };
            return host === undefined ? overview : { ...overview, logUrl: `https://${host}${DOOR_PREFIX}/v2/log/checkpoint` };
        },
        post: (text: string): Promise<Filed> =>
            publishing.file(postChoice(text, deps.now()), `Post to the Network: ${text.slice(0, 120)}`, [`Publishes this post to this sandbox's public intentic-network/2 log.`, ``, text].join(`\n`)),
        thread: (target: string, rel: EdgeRel | undefined, limit: number, signal: AbortSignal): Promise<Thread> =>
            readThread({ store, net: deps.net, ownAddresses: deps.ownAddresses, ownDocument: deps.ownDocument, now: deps.now }, target, rel, limit, signal),
    };
};

export type NodeService = ReturnType<typeof createNodeService>;
