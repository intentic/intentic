import { followAuthor } from "../node/follow/follow.js";
import { FollowStore } from "../node/follow/follow-store.js";
import { followViewOf } from "../node/follow/follow-view.js";
import { moveToV4 } from "../node/follow/migrate.js";
import type { Finder } from "../node/client/holders.js";
import type { NodeNet } from "../node/node-net.js";
import type { NodeStore } from "../node/node-store.js";
import type { RoleStore } from "../node/roles/role-store.js";
import { createPeerNet } from "../peers/net.js";
import { PeerStore } from "../peers/peer-store.js";
import { discover, peerViewOf } from "../peers/peer-view.js";
import { syncPeer } from "../peers/sync.js";
import type { Settings, Source } from "../wire.js";
import type { PeerAccess } from "./service.js";
import type { NetworkStore } from "./store.js";

/* THE AUTHORS AND LOGS THIS SANDBOX FOLLOWS: another sandbox's intentic-network/1 log (a source of kind `intentic`,
   peers/) and an intentic-network/4 author (kind `intentic4`, node/follow/). Each is read by its own reader, through
   the public-host guard. A source of kind `intentic2` (an intentic-network/2 log) or `intentic3` (an intentic-network/3
   author) is moved to `intentic4` when it is next read (node/follow/migrate.ts); one that cannot move fails its read
   saying why and stays listed as it was. The Peers tab lists them all, and a press of Verify finds the identity pinned
   for any. */

const lines = (text: string): readonly string[] =>
    text
        .split(/[\s,]+/u)
        .map((word) => word.trim())
        .filter((word) => word !== ``);

export interface FollowingNode {
    readonly node: NodeStore;
    readonly net: NodeNet;
    // The registries the guides name for an author, each page checked against its own registry (node/client/holders.ts).
    readonly finder?: Finder | undefined;
    // Where a reader's spot checks are kept.
    readonly roles?: RoleStore | undefined;
}

export const createFollowing = (store: NetworkStore, settings: () => Promise<Settings>, { node, net: nodeNet, finder, roles }: FollowingNode) => {
    const peers = new PeerStore(store.db);
    const follows = new FollowStore(store.db);
    const net = createPeerNet();
    const witnesses = async (): Promise<readonly string[]> => lines((await settings()).witnesses);
    const v4 = { store, follows, node, net: nodeNet, finder, roles, now: Date.now };
    const access: PeerAccess = {
        views: (current) => [
            ...peers.peers().map((peer) => peerViewOf(peer, { now: Date.now(), trustedIssuers: current.trustedIssuers, witnesses: current.witnesses, verified: peer.size })),
            ...follows.all().map((followed) => followViewOf(followed, { now: Date.now(), trustedIssuers: current.trustedIssuers })),
            ...follows.waitingV3().map((followed) => followViewOf(followed, { now: Date.now(), trustedIssuers: current.trustedIssuers, protocol: 3 })),
            ...follows.waitingV2().map((log) => peerViewOf(log, { now: Date.now(), trustedIssuers: current.trustedIssuers, witnesses: current.witnesses, verified: log.size, protocol: 2 })),
        ],
        // Only a v1 peer is ever held; releasing a source it does not hold changes nothing.
        release: (sourceId) => {
            peers.release(sourceId);
        },
        discover: (current, query, signal) => discover(net, current.guides, query, signal),
    };
    const readV4 = (source: Source, signal: AbortSignal) => followAuthor(v4, source, signal);
    return {
        peers,
        net,
        follows,
        access,
        // One followed author or log read and verified, its feed changes committed with what it verified.
        read: async (source: Source, signal: AbortSignal) => {
            if (source.kind === `intentic4`) {
                return readV4(source, signal);
            }
            if (source.kind === `intentic2` || source.kind === `intentic3`) {
                const moved = await moveToV4({ store: node, net: nodeNet, now: Date.now, feed: store, follows }, { ...source, kind: source.kind }, signal);
                if (!moved.ok) {
                    throw new Error(moved.reason);
                }
                return readV4(moved.value, signal);
            }
            return syncPeer({ net, peers, store, witnesses, now: Date.now }, source, signal);
        },
        pinnedIdentity: (sourceId: string) => peers.peer(sourceId)?.document ?? follows.document(sourceId),
    };
};
