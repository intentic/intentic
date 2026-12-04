import { join } from "node:path";
import type { ExtensionServerApi, ServerActivation } from "@intentic/extension-api";
import type { Item, Source } from "../wire.js";
import { createGuardedGet, txtOf } from "../net/public.js";
import { startCurator } from "./curator.js";
import { doorOf } from "./door.js";
import { LogStore } from "./log-store.js";
import { createPoller, settingsOf } from "./poller.js";
import { createPublisher } from "./publisher.js";
import { createNode } from "../node/node.js";
import { createNodeNet } from "../node/node-net.js";
import { nodeSettingsOf } from "../node/policy.js";
import { createPeerNet } from "../peers/net.js";
import { peerDoorOf } from "../peers/peer-doors.js";
import { PeerStore } from "../peers/peer-store.js";
import { discover, peerViewOf } from "../peers/peer-view.js";
import { syncPeer } from "../peers/sync.js";
import { routesOf } from "./routes.js";
import { createService } from "./service.js";
import { seedStarter } from "./starter.js";
import { NetworkStore } from "./store.js";
import { toolsOf } from "./tools.js";
import { createTransport, relayUrls } from "./transport.js";
import { verifyStored } from "./verify/reverify.js";

/* THE BACKEND'S ACTIVATION (dist/server.js, run by the daemon's extension host): opens the store in the extension's own
   state directory, serves the view under /x/<id>, the agent's tools, and the `poll` handler the "Read Network sources"
   automation fires. A new store starts with the starter sources (starter.ts), so the feed is not empty on first open. They
   are read when someone opens the feed and they are due; nothing is read while nobody looks until the owner switches the
   automation on. Every address a verifier reads out of network data (a PDS, a DID document's host, a handle's or a NIP-05
   domain's `.well-known`) goes through one public-host guarded reader, whose per-host gap holds across sources. */

export const DATABASE_FILE = `network.sqlite`;

// The relays a profile is read from when an item is verified; a setting that does not parse reads none, and a source read
// says why.
const relaysOf = (value: string): readonly string[] => {
    try {
        return relayUrls(value);
    } catch {
        // allow(silent-catch): the poller's read of a Nostr source reports the broken setting on the source
        return [];
    }
};

export const activateServer = (api: ExtensionServerApi): ServerActivation => {
    const store = new NetworkStore(join(api.stateDir, DATABASE_FILE));
    const seeded = seedStarter(store, Date.now());
    if (seeded > 0) {
        api.log(`added ${seeded} starter sources`);
    }
    const settings = async () => settingsOf(await api.settings.get());
    const list = (text: string): readonly string[] => text.split(/[\s,]+/u).map((word) => word.trim()).filter((word) => word !== ``);
    const peers = new PeerStore(store.db);
    const net = createPeerNet();
    const peerRead = (source: Source, signal: AbortSignal) => syncPeer({ net, peers, store, witnesses: async () => list((await settings()).witnesses), now: Date.now }, source, signal);
    // The verifiers' network (server/verify/): one guarded reader and DNS TXT, the store as their identity cache.
    const checkNet = { get: createGuardedGet(), txt: txtOf };
    const poller = createPoller(store, createTransport(), settings, Date.now, peerRead, checkNet);
    // A press of Verify: the item checked from its original, against the DID document as it is now, the Nostr key's
    // profile read from the configured relays, or the identity document pinned for the sandbox it came from.
    const verify = async (item: Item, signal: AbortSignal) =>
        verifyStored(item, {
            atproto: { ...checkNet, cache: store, now: Date.now, signal },
            pinnedIdentity: (sourceId) => peers.peer(sourceId)?.document,
            nostr: { relays: relaysOf((await settings()).nostrRelays) },
            now: Date.now,
        });
    const logs = new LogStore(store.db);
    const publisher = createPublisher({
        logs,
        identity: api.identity,
        fileApproval: async (item) => {
            await api.daemon.rpc.approvals.upsert(item);
        },
        cosignMode: async () => ((await settings()).requirePasskey ? `required` : `offered`),
        authorName: async () => (await settings()).authorName || (await api.identity.document()).name,
        now: Date.now,
    });
    const service = createService({
        store,
        poller,
        publisher,
        peers: {
            views: (current) => peers.peers().map((peer) => peerViewOf(peer, { now: Date.now(), trustedIssuers: current.trustedIssuers, witnesses: current.witnesses, verified: peer.size })),
            release: (sourceId) => peers.release(sourceId),
            discover: (current, query, signal) => discover(net, current.guides, query, signal),
        },
        settings,
        startCurator: (current, caller) => startCurator(api.daemon, current, caller),
        now: Date.now,
        log: api.log,
        verify,
    });
    api.routes.mount(routesOf(service, (request) => api.caller(request)));
    // The intentic-network/2 node (src/node/), beside v1 and apart from it: its own tables, its doors under v2/, its tools
    // and its drafts, which the shared tool list, approvals hand-over and public doors below reach first.
    const node = createNode({
        db: store.db,
        fullText: store.fullText,
        identity: api.identity,
        settings: async () => nodeSettingsOf(await api.settings.get()),
        fileApproval: async (item) => {
            await api.daemon.rpc.approvals.upsert(item);
        },
        net: createNodeNet(),
        now: Date.now,
        log: api.log,
    });
    api.tools.serve(() => [...toolsOf(service), ...node.tools]);
    api.approvals.perform(async (action) => (await node.perform(action)) ?? publisher.perform(action));
    const logDoor = doorOf({ logs, identity: api.identity, keywords: async () => list((await settings()).catalogKeywords), languages: async () => list((await settings()).catalogLanguages) });
    const peerDoor = peerDoorOf({
        peers,
        witness: { net, peers, identity: api.identity, enabled: async () => (await settings()).witnessMode, now: Date.now },
        mirror: async () => (await settings()).mirrorMode,
        guide: async () => (await settings()).guideMode,
    });
    api.publicRoutes.serve(async (request, verified) => (await node.door(request, verified)) ?? (await logDoor(request, verified)) ?? peerDoor(request, verified));
    const fires = api.automations.onFire(`poll`, (_fire, { signal }) => service.poll(signal));
    return {
        deactivate: async () => {
            fires.dispose();
            await poller.stop();
            store.close();
        },
        health: () => {
            const failing = store.sources().filter((source) => source.enabled && source.failures >= 3);
            return failing.length === 0
                ? { state: `ok` }
                : { state: `degraded`, detail: `${failing.length} source${failing.length === 1 ? `` : `s`} failing: ${failing.map((source) => source.label).join(`, `)}` };
        },
    };
};
