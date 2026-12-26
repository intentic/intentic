import type { ExtensionCaller } from "@intentic/extension-api";
import type { z } from "zod";
import type { Publication } from "../node/build.js";
import type { Filed } from "../node/publishing.js";
import type { AddSourceSchema, CuratePress, CurateSchema, DiscoverHitView, FeedPage, FeedQuery, Item, PeerView, Publishing, RolesView, Search, Settings, Snapshot, Source } from "../wire.js";
import type { Poller } from "./poller.js";
import { type DraftInput, DraftInputSchema, type Publisher } from "./publisher.js";
import type { Proof } from "./records.js";
import { sourceInput } from "./poller.js";
import { addStarter } from "./starter.js";
import type { NetworkStore } from "./store.js";

/* WHAT THE VIEW, THE TOOLS AND THE POLL HANDLER SHARE: the store, the poller and the settings, behind one object a test
   stands up with a fake transport. Curator runs go through `startCurator`, handed in, so no test starts an agent. */

// A signature check run on one item now (server/verify/): the proof it found, and the original it checked when it read one.
export type VerifyItem = (item: Item, signal: AbortSignal) => Promise<{ readonly proof: Proof; readonly original?: Item[`original`] }>;

// The followed sandboxes, as the Peers and Discover tabs reach them (server.ts builds it on peers/).
export interface PeerAccess {
    readonly views: (settings: Settings) => PeerView[];
    readonly release: (sourceId: string) => void;
    readonly discover: (settings: Settings, query: { readonly type?: string | undefined; readonly keyword?: string | undefined }, signal: AbortSignal) => Promise<DiscoverHitView[]>;
}

// This sandbox's intentic-network/4 author, as the composer, `network_publish` and the Published tab reach it
// (node/node-service.ts): every write filed through the node's policy, so a post waits for a person's yes. `earlier` is
// what it published before, read-only: as an intentic-network/3 author (node/earlier/earlier-v3.ts) and to its
// intentic-network/2 log (node/earlier/earlier-v2.ts).
export interface NodeAccess {
    readonly publish: (input: Publication) => Promise<Filed>;
    readonly retract: (id: string) => Promise<Filed>;
    readonly overview: () => Omit<Publishing, `earlier`> | Promise<Omit<Publishing, `earlier`>>;
    readonly earlier: () => Omit<Publishing[`earlier`], `v1`>;
    // The author's shelters set (door addresses), as a `Person/self` filed for a yes.
    readonly setShelters: (urls: readonly string[]) => Promise<Filed>;
    // The Roles tab, and the roles' work (node/roles/roles.ts), run in the poll.
    readonly roles: () => Promise<RolesView>;
    readonly rolesPoll: (signal: AbortSignal) => Promise<void>;
}

export interface NetworkServiceDeps {
    readonly store: NetworkStore;
    readonly poller: Poller;
    // The intentic-network/1 log: read, withdrawn from, and its drafts still waiting carried out; no new posts.
    readonly publisher: Publisher;
    readonly node: NodeAccess;
    readonly peers: PeerAccess;
    readonly settings: () => Promise<Settings>;
    readonly startCurator: (settings: Settings, caller?: ExtensionCaller, press?: CuratePress) => Promise<string>;
    // Whether a scheduled read that brought something new starts the curator (curator-switch.ts).
    readonly curatesUnasked: () => Promise<boolean>;
    readonly now: () => number;
    readonly log: (message: string) => void;
    // Left out, a press of Verify answers the item as it is stored.
    readonly verify?: VerifyItem | undefined;
}

// The Published tab's view: this author's envelopes, what waits for a yes (for either), and what it published before: the
// v2 log, read-only, and the v1 log.
const publishingOf = async (deps: Pick<NetworkServiceDeps, `publisher` | `node`>): Promise<Publishing> => {
    const [current, earlier] = await Promise.all([deps.node.overview(), deps.publisher.overview()]);
    const { waiting, ...v1 } = earlier;
    return { ...current, waiting: [...current.waiting, ...waiting], earlier: { ...deps.node.earlier(), v1 } };
};

// One curator run at a time from this backend: a second press within ten minutes answers the first run, and so does one
// made while the first is still starting (two at once both found no run before 2026-12-16, and each started one). A start
// that fails frees the slot for the next press.
const curatorRuns = (deps: Pick<NetworkServiceDeps, `settings` | `startCurator` | `now`>): ((caller: ExtensionCaller | undefined, press?: CuratePress) => Promise<string>) => {
    // The run started last, held from the moment it is asked for: a second press while the first start is still being
    // answered joins it rather than starting a second run beside it.
    let curating: { readonly run: Promise<string>; readonly at: number } | undefined;
    return async (caller, press) => {
        if (curating !== undefined && deps.now() - curating.at < 10 * 60_000) {
            return await curating.run;
        }
        const run = (async (): Promise<string> => deps.startCurator(await deps.settings(), caller, press))();
        const held = { run, at: deps.now() };
        curating = held;
        try {
            return await run;
        } catch (error) {
            if (curating === held) {
                curating = undefined;
            }
            throw error;
        }
    };
};

export const createService = (deps: NetworkServiceDeps) => {
    const { store, poller } = deps;
    const curateNow = curatorRuns(deps);
    return {
        snapshot: async (canWrite = true): Promise<Snapshot> => {
            const settings = await deps.settings();
            return {
                sources: store.sources(),
                counts: store.counts(),
                settings,
                canWrite,
                uncurated: store.uncuratedCount(),
                publishing: await publishingOf(deps),
                peers: deps.peers.views(settings),
                roles: await deps.node.roles(),
                reading: poller.reading(),
            };
        },
        // Someone opened the feed: the sources due by their own interval are read now, in the background, so what they
        // see is as fresh as the owner's poll interval allows without anyone switching an automation on. Nothing due,
        // nothing read; a read already running is left to finish.
        readDue: (): void => {
            const now = deps.now();
            if (poller.reading() || !store.sources().some((source) => source.enabled && source.nextPollAt <= now)) {
                return;
            }
            poller.refresh(false).catch((error: Error) => deps.log(`reading due sources failed: ${error.message}`));
        },
        // The starter sources a person asked for again (starter.ts), read when the feed is next opened.
        addStarter: (): number => addStarter(store, deps.now()),
        // A held peer a person looked at and lets run again; its evidence stays on record.
        releasePeer: (sourceId: string): void => deps.peers.release(sourceId),
        discover: async (query: { readonly type?: string | undefined; readonly keyword?: string | undefined }, signal: AbortSignal) => deps.peers.discover(await deps.settings(), query, signal),
        search: (search: Partial<Search>): Item[] => store.search(search),
        // The agent's feed (network_feed): best curator score first, then newest.
        feed: (limit: number): Item[] => store.search({ limit }, true),
        // The view's feed, a page at a time (store.feed).
        feedPage: (query: Partial<FeedQuery>): FeedPage => store.feed(query),
        item: (id: string): Item | undefined => store.item(id),
        // Check one item's signature again now, as a maintainer asked; the answer is stored and the envelope returned.
        verifyItem: async (id: string, signal: AbortSignal): Promise<Item | undefined> => {
            const item = store.item(id);
            if (item === undefined || deps.verify === undefined) {
                return item;
            }
            const answer = await deps.verify(item, signal);
            // A check the network kept from running (`pending`) never undoes a proof already settled, as a poll never does.
            if (answer.proof.status === `pending` && item.proof.status !== `pending`) {
                return item;
            }
            store.setProof(id, answer.proof, answer.original);
            return store.item(id);
        },
        addSource: async (input: z.input<typeof AddSourceSchema>): Promise<Source> => {
            const source = store.add(sourceInput(input), deps.now());
            // Read at once so the person (or agent) who added it sees whether it works.
            await poller.refresh(true, source.id).catch((error: Error) => deps.log(`first read of ${source.id} failed: ${error.message}`));
            return store.source(source.id) ?? source;
        },
        removeSource: (id: string): void => store.remove(id),
        // A publication as an intentic-network/4 envelope, the withdrawal of one, or of an entry of the v1 log, filed in the
        // approvals queue: nothing is published or taken back until a person approves it.
        draftPublish: async (input: DraftInput): Promise<Filed> => {
            const { type, text, headline, url, inLanguage, keywords, identifier } = DraftInputSchema.parse(input);
            return deps.node.publish({ type, text, headline, url, inLanguage, keywords, identifier });
        },
        draftRetract: (id: string): Promise<Filed> => deps.node.retract(id),
        setShelters: (urls: readonly string[]): Promise<Filed> => deps.node.setShelters(urls),
        // The roles' work now, as a person asked from the Roles tab.
        syncRoles: (signal: AbortSignal): Promise<void> => deps.node.rolesPoll(signal),
        draftWithdraw: (seq: number) => deps.publisher.draftWithdraw(seq),
        enableSource: (id: string, enabled: boolean): void => store.enable(id, enabled),
        curate: (entries: readonly z.infer<typeof CurateSchema>[]): void => store.curate(entries, deps.now()),
        refresh: (source?: string, signal?: AbortSignal): Promise<void> => poller.refresh(true, source, signal),
        // The scheduled poll: due sources only, the roles' work (this author's shelters pushed to and their inboxes pulled,
        // the guide's and the registry's passes), then a curator run when something new was read and its job is on a rung.
        poll: async (signal: AbortSignal): Promise<void> => {
            const before = store.uncuratedCount();
            await poller.refresh(false, undefined, signal);
            await deps.node.rolesPoll(signal).catch((error: Error) => deps.log(`the roles' pass failed: ${error.message}`));
            if (store.uncuratedCount() > before) {
                const started = deps.curatesUnasked().then(async (unasked) => (unasked ? await curateNow(undefined) : undefined));
                await started.catch((error: Error) => deps.log(`curator run did not start: ${error.message}`));
            }
        },
        curateNow,
    };
};

export type NetworkService = ReturnType<typeof createService>;
