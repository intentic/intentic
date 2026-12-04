import { type EdgeRel, type Ref, refOf, RefFieldSchema } from "@intentic/network-protocol";
import type { SandboxIdentity } from "@intentic/sandbox-contract/schemas/s2s";
import { commentChoice, postChoice, type Reaction, reactionChoice, reactionTarget, refFrom } from "./build.js";
import type { NodeNet } from "./node-net.js";
import type { NodeStore } from "./node-store.js";
import type { Filed, Publishing } from "./publishing.js";
import { readThread, type Thread } from "./thread.js";

/* WHAT THE AGENT'S TOOLS (and a suite) ASK OF THE NODE: react to a target or take a reaction back, comment, post, and
   read what references a target. Every write goes through the policy (publishing.ts); none bypasses it. */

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
        post: (text: string): Promise<Filed> =>
            publishing.file(postChoice(text, deps.now()), `Post to the Network: ${text.slice(0, 120)}`, [`Publishes this post to this sandbox's public intentic-network/2 log.`, ``, text].join(`\n`)),
        thread: (target: string, rel: EdgeRel | undefined, limit: number, signal: AbortSignal): Promise<Thread> =>
            readThread({ store, net: deps.net, ownAddresses: deps.ownAddresses, ownDocument: deps.ownDocument, now: deps.now }, target, rel, limit, signal),
    };
};

export type NodeService = ReturnType<typeof createNodeService>;
