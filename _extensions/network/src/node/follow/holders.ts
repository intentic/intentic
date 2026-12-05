import { fail, pass, type Verdict } from "@intentic/network-protocol";
import type { SandboxIdentity } from "@intentic/sandbox-contract/schemas/s2s";
import type { z } from "zod";
import type { PeerAnswer } from "../../peers/net.js";
import { type NodeNet, V2_PREFIX } from "../node-net.js";

/* WHO MAY SERVE AN AUTHOR'S LOG. A follower reads an author's checkpoint, entries and proofs from any holder: the
   author's own node first, then whoever else keeps a copy. Every answer is checked against the identity pinned for the
   author, never against the holder's, so a holder can withhold or lag but cannot speak for the author. What an author's
   own node serves is the author's word: a checkpoint it signed that cannot follow the last one verified is evidence. A
   copy elsewhere that lags or is mangled only makes that copy useless, and the next holder is tried.

   v2 mirrors do not exist yet, so the list is the origin alone; a mirror is one more `Holder` built from its own address
   and path, handed in as `extra`. */

export interface Holder {
    // Who served it: the author's address, or the holder's own.
    readonly via: string;
    // Whether it is the author's own node.
    readonly origin: boolean;
    // GET <door> (a protocol door, `log/checkpoint`, `log/entries?…`) from this holder.
    readonly get: (door: string, signal: AbortSignal) => Promise<PeerAnswer>;
}

export interface FollowedAuthor {
    readonly address: string;
    readonly host: string;
    readonly document: SandboxIdentity;
}

// The other holders of an author's log, in the order they are tried after its own node.
export type ExtraHolders = (author: FollowedAuthor) => readonly Holder[];

// The author's own node, at the host its address resolved to, through the guarded transport.
const originHolder = (net: Pick<NodeNet, `get`>, author: FollowedAuthor): Holder => ({
    via: author.address,
    origin: true,
    get: (door, signal) => net.get(author.host, `${V2_PREFIX}/${door}`, signal),
});

export const holdersOf = (net: Pick<NodeNet, `get`>, author: FollowedAuthor, extra: ExtraHolders = () => []): readonly Holder[] => [originHolder(net, author), ...extra(author)];

// One door's answer read as `schema`; `missing` for a 404, which the origin answers while it has no log.
export const readDoor = async <T>(holder: Holder, door: string, schema: z.ZodType<T>, signal: AbortSignal): Promise<Verdict<T> & { readonly missing?: boolean }> => {
    let answer: PeerAnswer;
    try {
        answer = await holder.get(door, signal);
    } catch (error) {
        signal.throwIfAborted();
        return fail(`${holder.via} could not be read: ${error instanceof Error ? error.message : `unreachable`}`);
    }
    const name = door.split(`?`)[0] ?? door;
    if (answer.status === 404) {
        return { ok: false, reason: `${holder.via} has no ${name}`, missing: true };
    }
    if (answer.status !== 200) {
        return fail(`${holder.via} answered HTTP ${answer.status} for ${name}`);
    }
    const parsed = schema.safeParse(answer.body);
    return parsed.success ? pass(parsed.data) : fail(`${holder.via}'s ${name} is not what the protocol serves`);
};
