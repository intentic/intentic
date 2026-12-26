import type { ExtensionCaller } from "@intentic/extension-api";
import type { GuardedAnswer, GuardedGet } from "../net/public.js";
import { type RolesView, SettingsSchema } from "../wire.js";
import { testIdentity } from "./identity.testing.js";
import { LogStore } from "./log-store.js";
import { createPoller, type PollVerify } from "./poller.js";
import { createPublisher } from "./publisher.js";
import type { BridgeItem } from "./records.js";
import { createService, type NetworkServiceDeps, type VerifyItem } from "./service.js";
import { NetworkStore } from "./store.js";
import type { HttpRead, Transport } from "./transport.js";

// The Roles tab of a sandbox that plays none.
const NO_ROLES: RolesView = {
    shelter: { on: false, authors: [], unresolved: [], limits: { authorBytes: 0, inboxCount: 0, inboxBytes: 0 } },
    registry: { on: false, types: [], languages: [], authors: [], syncedAt: null },
    guide: { on: false, holders: [], authors: 0, pages: 0, crawledAt: null },
    guides: [],
    refused: [],
};
const nothing = async () => ({ kind: `unchanged` as const, reason: `not here` });

export const caller = (tier: `collaborator` | `owner`): ExtensionCaller => ({
    kind: `person`,
    email: `${tier}@example.com`,
    tier,
    reaches: () => true,
    expiresAt: Date.now() + 60_000,
    assertion: `test`,
});

export const jsonAnswer = (value: object): GuardedAnswer => ({
    status: 200,
    contentType: `application/json`,
    bytes: new TextEncoder().encode(JSON.stringify(value)),
});
export const carAnswer = (bytes: Uint8Array): GuardedAnswer => ({ status: 200, contentType: `application/vnd.ipld.car`, bytes });

// A guarded reader over fixed answers, by the whole address or by its origin and path; anything else does not answer.
export const routesGet =
    (routes: ReadonlyMap<string, GuardedAnswer>, asked: string[] = []): GuardedGet =>
    async (url) => {
        asked.push(url);
        const { origin, pathname } = new URL(url);
        const found = routes.get(url) ?? routes.get(`${origin}${pathname}`);
        if (found === undefined) {
            throw new Error(`${origin} did not answer`);
        }
        return found;
    };

interface HarnessInput {
    readonly now: number;
    readonly http: (url: string) => Partial<HttpRead> | Promise<Partial<HttpRead>>;
    readonly nostr?: (relay: string) => readonly BridgeItem[];
    // What a read verifies with, and what a press of Verify does.
    readonly checkNet?: PollVerify;
    readonly verify?: (store: NetworkStore) => VerifyItem;
    readonly startCurator?: NetworkServiceDeps[`startCurator`];
    readonly curatesUnasked?: boolean;
}

// The store, poller and service as server.ts wires them, on a fake transport. These suites read: the envelopes the node
// would publish are node/'s suites' to cover.
export const networkHarness = ({
    now,
    http,
    nostr = () => [],
    checkNet,
    verify,
    startCurator = async () => `network-curate-x`,
    curatesUnasked = true,
}: HarnessInput) => {
    const store = new NetworkStore(`:memory:`);
    const transport: Transport = {
        http: async (url) => ({ body: ``, status: 200, etag: null, lastModified: null, ...(await http(url)) }),
        nostr: async (relay) => [...nostr(relay)],
    };
    const settings = async () => SettingsSchema.parse({});
    const service = createService({
        store,
        poller: createPoller(store, transport, settings, () => now, undefined, checkNet),
        publisher: createPublisher({
            logs: new LogStore(store.db),
            identity: testIdentity(),
            fileApproval: async () => undefined,
            cosignMode: async () => `offered`,
            authorName: async () => `A`,
            now: () => now,
        }),
        node: {
            publish: nothing,
            retract: nothing,
            setShelters: nothing,
            overview: async () => ({ size: 0, published: [], shelters: [], waiting: [] }),
            earlier: () => ({ v3: { size: 0, published: [] }, v2: { size: 0, published: [] } }),
            roles: async () => NO_ROLES,
            rolesPoll: async () => {},
        },
        peers: { views: () => [], release: () => undefined, discover: async () => [] },
        settings,
        startCurator,
        curatesUnasked: async () => curatesUnasked,
        now: () => now,
        log: () => undefined,
        verify: verify?.(store),
    });
    return { service, store };
};
