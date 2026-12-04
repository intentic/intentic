import type { Edge } from "@intentic/network-protocol";
import { parseRef } from "@intentic/network-protocol";
import { type NodeNet, postNotify } from "./node-net.js";

/* TELLING THE AUTHORS THIS NODE'S NEW ENTRY CONCERNS: after an append whose record references another author's record
   (a comment on their post, a like, a follow), or a del or an edit that takes such a reference away, each of those
   authors' nodes is sent `notify { from, seq, leaf }`, so the thread gathers at the post's own author (Webmention's
   shape). Best effort: an author whose node cannot be reached or refuses is logged, and the entry stays in this log
   either way; the receiver reads it from here and believes nothing the notify said. */

// The other authors an entry's edges (and the edges its key held before) point at.
export const notifyTargets = (ownAddresses: readonly string[], edges: readonly Edge[]): string[] => {
    const addresses = edges.flatMap((edge) => {
        const ref = parseRef(edge.target);
        return ref !== undefined && `address` in ref && !ownAddresses.includes(ref.address) ? [ref.address] : [];
    });
    return [...new Set(addresses)];
};

export interface SendDeps {
    readonly net: NodeNet;
    readonly log: (message: string) => void;
}

const NOTIFY_DEADLINE_MS = 60_000;

export const sendNotifies = async (deps: SendDeps, from: string, addresses: readonly string[], seq: number, leaf: string): Promise<void> => {
    for (const address of addresses) {
        try {
            const signal = AbortSignal.timeout(NOTIFY_DEADLINE_MS);
            const resolved = await deps.net.resolve(address);
            if (!resolved.ok) {
                deps.log(`notify to ${address} not sent: ${resolved.message}`);
                continue;
            }
            const answer = await postNotify(deps.net, resolved.host, { from, seq, leaf }, signal);
            if (answer.status >= 400) {
                deps.log(`notify to ${address} for entry ${seq} answered HTTP ${answer.status}: ${JSON.stringify(answer.body ?? null).slice(0, 300)}`);
            }
        } catch (error) {
            deps.log(`notify to ${address} for entry ${seq} failed: ${error instanceof Error ? error.message : String(error)}`);
        }
    }
};
