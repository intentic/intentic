import { type AskWitnesses, followAuthor } from "../node/follow/follow.js";
import { FollowStore } from "../node/follow/follow-store.js";
import { createNodeNet } from "../node/node-net.js";
import { createPeerNet } from "../peers/net.js";
import { PeerStore } from "../peers/peer-store.js";
import { discover, peerViewOf } from "../peers/peer-view.js";
import { askWitnesses, syncPeer } from "../peers/sync.js";
import type { Settings, Source } from "../wire.js";
import type { PeerAccess } from "./service.js";
import type { NetworkStore } from "./store.js";

/* THE LOGS THIS SANDBOX FOLLOWS, OF EITHER PROTOCOL: another sandbox's intentic-network/1 log (a source of kind
   `intentic`, peers/) and an author's intentic-network/2 log (kind `intentic2`, node/follow/). Each is read by its own
   reader, through the public-host guard, and both ask the same witnesses to cosign what they read. The Peers tab lists
   both, a held one of either is let run again by the same press, and a press of Verify finds the identity pinned for
   either. */

const lines = (text: string): readonly string[] => text.split(/[\s,]+/u).map((word) => word.trim()).filter((word) => word !== ``);

export const createFollowing = (store: NetworkStore, settings: () => Promise<Settings>) => {
    const peers = new PeerStore(store.db);
    const follows = new FollowStore(store.db);
    const net = createPeerNet();
    const nodeNet = createNodeNet();
    const witnesses = async (): Promise<readonly string[]> => lines((await settings()).witnesses);
    const askV2: AskWitnesses = async (address, checkpoint, facts, signal) => ({ kept: await askWitnesses({ net, witnesses }, address, checkpoint, facts, signal), of: (await witnesses()).length });
    const v2 = { store, follows, net: nodeNet, witnesses: askV2, now: Date.now };
    const access: PeerAccess = {
        views: (current) => [
            ...peers.peers().map((peer) => peerViewOf(peer, { now: Date.now(), trustedIssuers: current.trustedIssuers, witnesses: current.witnesses, verified: peer.size })),
            ...follows.all().map((author) => peerViewOf(author, { now: Date.now(), trustedIssuers: current.trustedIssuers, witnesses: current.witnesses, verified: author.size, protocol: 2 })),
        ],
        // A source is one log or the other; releasing it in both stores touches only the one that holds it.
        release: (sourceId) => {
            peers.release(sourceId);
            follows.release(sourceId);
        },
        discover: (current, query, signal) => discover(net, current.guides, query, signal),
    };
    return {
        peers,
        net,
        nodeNet,
        access,
        // One followed log read and verified, its feed changes committed with its checkpoint.
        read: (source: Source, signal: AbortSignal) => (source.kind === `intentic2` ? followAuthor(v2, source, signal) : syncPeer({ net, peers, store, witnesses, now: Date.now }, source, signal)),
        pinnedIdentity: (sourceId: string) => peers.peer(sourceId)?.document ?? follows.followed(sourceId)?.document,
    };
};
