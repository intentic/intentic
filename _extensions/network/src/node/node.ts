import type { DatabaseSync } from "node:sqlite";
import type { IdentityReach, PublicRouteHandler } from "@intentic/extension-api";
import { DOOR_MOUNT } from "@intentic/network-protocol";
import type { RolesView } from "../wire.js";
import type { ApprovalItem } from "../server/publisher.js";
import { createCatalog } from "./catalog.js";
import { createDelivery } from "./deliver.js";
import { nodeDoorOf } from "./doors.js";
import type { PeerNet } from "../peers/net.js";
import { NodeQueue } from "./node-queue.js";
import { createNodeService } from "./node-service.js";
import { NodeStore } from "./node-store.js";
import { nodeToolsOf } from "./node-tools.js";
import { createOutbox } from "./outbox.js";
import type { NodeSettings } from "./policy.js";
import { createPublishing } from "./publishing.js";
import { createRoles } from "./roles/roles.js";
import { createSelf } from "./self.js";
import { streamDoor } from "./stream.js";
import { createWriter } from "./writer.js";

/* THE intentic-network/4 NODE, whole: this sandbox as an author (its key set), its envelope writer, the store of every
   author's envelopes it holds, its doors, its outbox and its tools, built from what the extension API hands the backend
   (the database the extension already keeps, `api.identity` to sign as the sandbox's device key, the approvals door, the
   settings) and a network seam. server.ts wires it in at one place; nothing here reaches the feed reader, the v1 log or
   the v1 peers, or the daemon by any other road. */

export interface NodeDeps {
    readonly db: DatabaseSync;
    readonly fullText: boolean;
    readonly identity: IdentityReach;
    readonly settings: () => Promise<NodeSettings>;
    // Files an item in the approvals queue as "proposed": only a person's yes there moves it on.
    readonly fileApproval: (item: ApprovalItem) => Promise<void>;
    readonly net: PeerNet;
    readonly now: () => number;
    readonly log: (message: string) => void;
    // The proof of work `deliver` asks for, in zero bits; DELIVER_BITS when left out.
    readonly deliverBits?: number | undefined;
    // The proof of work `guide/announce` asks for, in zero bits; the guide's own default when left out.
    readonly announceBits?: number | undefined;
}

// About 65 thousand hashes a delivery: a few tens of milliseconds for a sender, a cost for a flood.
const DELIVER_BITS = 16;

export const createNode = (deps: NodeDeps) => {
    const store = new NodeStore(deps.db, deps.fullText);
    const queue = new NodeQueue(deps.db);
    const deliverBits = deps.deliverBits ?? DELIVER_BITS;
    const self = createSelf({ store, identity: deps.identity, now: deps.now, log: deps.log });
    const writer = createWriter({ store, self, identity: deps.identity, now: deps.now });
    const outbox = createOutbox({ store, queue, self, net: deps.net, now: deps.now, log: deps.log });
    const roles = createRoles({ ...deps, node: store, self });
    const publishing = createPublishing({ ...deps, store, queue, writer, self, deliver: outbox.enqueue, written: roles.client.kick });
    const service = createNodeService({ store, queue, self, publishing, net: deps.net, now: deps.now, shelters: roles.client.links });
    const door: PublicRouteHandler = nodeDoorOf({
        store,
        catalog: createCatalog({ store, self, identity: deps.identity, now: deps.now, deliverBits, roles: roles.catalogRoles }),
        stream: streamDoor({ onEnvelope: (listener) => store.onEnvelope(listener), onStatement: (listener) => store.onStatement(listener) }),
        deliver: createDelivery({ store, self, deliverBits, now: deps.now, log: deps.log, shelter: roles.intake }),
        roles: roles.doors,
    });
    // What the view and the poll reach of the roles and this author's shelters (server/service.ts NodeAccess).
    const access = {
        setShelters: async (urls: readonly string[]) => service.setShelters(urls, (await deps.settings()).authorName || (await deps.identity.document()).name),
        roles: (): Promise<RolesView> => {
            const host = self.known()?.document.host;
            return roles.view(host === undefined ? undefined : `https://${host}${DOOR_MOUNT}catalog`);
        },
        rolesPoll: roles.poll,
    };
    return {
        store,
        queue,
        self,
        access,
        outbox,
        roles,
        service,
        door,
        tools: nodeToolsOf(service),
        perform: publishing.perform,
        // Deliveries tried, and the roles' work done, in the background from now on; and stopped.
        start: (): void => {
            outbox.start();
            roles.start();
        },
        stop: (): void => {
            outbox.stop();
            roles.stop();
        },
        // The outbox pass and the push to the shelters running now, settled.
        idle: async (): Promise<void> => {
            await outbox.idle();
            await roles.client.idle();
        },
    };
};

export type Node = ReturnType<typeof createNode>;
