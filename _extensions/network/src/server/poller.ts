import type { z } from "zod";
import { AddSourceSchema, SettingsSchema, type Settings, type Source } from "../wire.js";
import { WebUrlSchema, type BridgeItem } from "./records.js";
import { parseFeed } from "./bridges/rss.js";
import { parseBluesky } from "./bridges/bluesky.js";
import { nostrAuthor } from "./bridges/nostr.js";
import { parseAtlas } from "./bridges/atlas.js";
import type { NetworkStore } from "./store.js";
import { relayUrls, type Transport } from "./transport.js";
import { normalizeAddress, type TxtAnswer } from "@intentic/sandbox-contract/s2s";
import { AUTHOR_ID, KEY_ID } from "@intentic/network-protocol";
import type { GuardedGet } from "../net/public.js";
import { pendingPost, verifyAtprotoPost } from "./verify/atproto.js";
import { fetchNostrProfile, type NostrProfile, type RelayQuery, withProfile } from "./verify/nostr-profile.js";

// How a source of kind `intentic` or `intentic4` (another sandbox's v1 log, an intentic-network/4 author) is read, and an
// `intentic2` or `intentic3` one moved to `intentic4` first: peers/sync.ts and node/follow/, handed in so the poller needs
// no network of its own. Each commits its feed changes with what it verified.
export type PeerReader = (source: Source, signal: AbortSignal) => Promise<{ readonly items: readonly BridgeItem[] }>;

// What a read verifies with (server/verify/): the public-host guarded reader, DNS TXT lookups and, for Nostr profiles, a
// relay read (transport.ts `queryRelay` when left out). Left out, a read checks nothing past what its bridge checks.
export interface PollVerify {
    readonly get: GuardedGet;
    readonly txt: (name: string, signal?: AbortSignal) => Promise<TxtAnswer>;
    readonly query?: RelayQuery | undefined;
}
// The unchecked Bluesky posts one read checks against their repositories, newest first; the rest wait for the next read.
const VERIFY_BATCH = 25;
// The most one source's verify pass may take: 25 posts on one PDS take about 25 seconds at the per-host gap.
const VERIFY_DEADLINE_MS = 90_000;

export const sourceInput = (input: z.input<typeof AddSourceSchema>): z.infer<typeof AddSourceSchema> => {
    const source = AddSourceSchema.parse(input);
    if (source.kind === "nostr") {return { ...source, address: nostrAuthor(source.address) };}
    // An author of intentic-network/4 by its author id, or by a host or domain it is found at; a v2 log or a v3 author is
    // followed as one.
    if (source.kind === "intentic4" || source.kind === "intentic3" || source.kind === "intentic2") {
        const id = source.address.trim().replace(/^inp:\/\//u, "");
        if (AUTHOR_ID.test(id)) {return { ...source, kind: "intentic4", address: id };}
        if (KEY_ID.test(id)) {throw new Error("That is an intentic-network/3 author id (ik…); an intentic-network/4 author's id starts with ia…. Follow it by its new id, or by its sandbox's host or own domain");}
        const address = normalizeAddress(source.address);
        if (address === undefined) {throw new Error("Expected an author id (ia…), or a sandbox's host or its own domain");}
        return { ...source, kind: "intentic4", address };
    }
    if (source.kind === "intentic") {
        const address = normalizeAddress(source.address);
        if (address === undefined) {throw new Error("Expected a sandbox's host or its own domain");}
        return { ...source, address };
    }
    if (source.kind === "bluesky") {
        const address = source.address.replace(/^@/u, "");
        if (!/^(?:[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+|did:[a-z0-9]+:[a-zA-Z0-9._:%-]+)$/u.test(address)) {throw new Error("Expected a Bluesky handle or DID");}
        return { ...source, address };
    }
    return { ...source, address: WebUrlSchema.parse(source.address) };
};
export const settingsOf = (values: Readonly<Record<string, string | number | boolean>>): Settings => SettingsSchema.parse(values);
const backoffMs = (failures: number, minutes: number): number => Math.min(86400000, minutes * 60000 * 2 ** Math.min(failures, 10));

const httpAddress = (source: Source): string => {
    // The account's own posts and what it reposts, without its replies, which read as half a conversation out of context.
    if (source.kind === "bluesky") {return `https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?actor=${encodeURIComponent(source.address)}&limit=100&filter=posts_no_replies`;}
    if (source.kind === "atlas") {return `${source.address.replace(/\/$/u, "")}/envelopes/type/${encodeURIComponent(source.schemaType)}`;}
    return source.address;
};
const relayItems = async (transport: Transport, source: Source, settings: Settings, signal: AbortSignal): Promise<BridgeItem[]> => {
    const items = new Map<string, BridgeItem>();
    const errors: string[] = [];
    let successes = 0;
    for (const relay of relayUrls(settings.nostrRelays)) {
        try {
            for (const item of await transport.nostr(relay, nostrAuthor(source.address), signal)) {
                if (items.get(item.nativeId)?.proof.status !== "verified") {items.set(item.nativeId, item);}
            }
            successes++;
        } catch (error) { errors.push(error instanceof Error ? error.message : "Relay failed"); }
    }
    if (!successes) {throw new Error(errors.join("; "));}
    return [...items.values()].slice(0, 100);
};

interface SourceRead { readonly items?: BridgeItem[]; readonly etag: string | null; readonly lastModified: string | null }

const parseBody = (source: Source, body: string): BridgeItem[] => {
    if (source.kind === "rss") {return parseFeed(body, source.address);}
    if (source.kind === "bluesky") {return parseBluesky(body, source.address);}
    return parseAtlas(body, source.address);
};

// A source's face, as this read found it: a feed's logo, or the avatar of the Bluesky account the source names (one of its
// own posts, not a repost). A Nostr source's face is its key's profile picture (server/verify/nostr-profile.ts).
const iconOf = (source: Source, items: readonly BridgeItem[]): string | undefined => {
    if (source.kind === "rss") {return items.find((item) => item.record.publisher?.logo !== undefined)?.record.publisher?.logo;}
    if (source.kind !== "bluesky") {return undefined;}
    const account = source.address.toLowerCase();
    const own = items.find(({ record }) => record.author?.image !== undefined && [record.author.alternateName, record.author.identifier].some((name) => name?.toLowerCase() === account));
    return own?.record.author?.image;
};

// One source read through its bridge; a 304 keeps the validators it had when the server sends none.
const readSource = async (transport: Transport, source: Source, settings: Settings, signal: AbortSignal, peerRead: PeerReader | undefined): Promise<SourceRead> => {
    if (source.kind === "intentic" || source.kind === "intentic2" || source.kind === "intentic3" || source.kind === "intentic4") {
        if (peerRead === undefined) {throw new Error("Following other sandboxes is not wired here");}
        // The peer reader commits feed changes with the verified checkpoint.
        await peerRead(source, signal);
        return { etag: null, lastModified: null };
    }
    if (source.kind === "nostr") {return { items: await relayItems(transport, source, settings, signal), etag: source.etag, lastModified: source.lastModified };}
    const response = await transport.http(httpAddress(source), source, signal);
    if (response.status === 304) {return { items: [], etag: response.etag ?? source.etag, lastModified: response.lastModified ?? source.lastModified };}
    return { items: parseBody(source, response.body), etag: response.etag, lastModified: response.lastModified };
};

export const createPoller = (store: NetworkStore, transport: Transport, getSettings: () => Promise<Settings>, now: () => number = Date.now, peerRead?: PeerReader, verify?: PollVerify) => {
    let running: Promise<void> | undefined;
    const controller = new AbortController();
    // The Nostr key's profile (a day in the identity cache), or undefined: a profile that cannot be read changes nothing.
    const profileOf = async (source: Source, settings: Settings, signal: AbortSignal): Promise<NostrProfile | undefined> => {
        if (verify === undefined || source.kind !== "nostr") {return undefined;}
        try {
            return await fetchNostrProfile(nostrAuthor(source.address), { relays: relayUrls(settings.nostrRelays), query: verify.query, get: verify.get, cache: store, now, signal });
        // allow(silent-catch): a profile that cannot be read leaves the items as the relays gave them
        } catch { return undefined; }
    };
    // What one read brings into the store: its items (named as the key's profile names its author), the source's face, and
    // its state. A read that found no face keeps the one an earlier read found.
    const keep = (source: Source, settings: Settings, read: SourceRead, profile: NostrProfile | undefined): void => {
        const items = profile === undefined ? read.items : read.items?.map((item) => withProfile(item, profile));
        if (items !== undefined) {store.ingest(source.id, items, now());}
        const icon = items === undefined ? undefined : profile?.picture ?? iconOf(source, items);
        if (icon !== undefined && icon !== source.icon) {store.setIcon(source.id, icon);}
        store.polled(source.id, { lastPollAt: now(), nextPollAt: now() + settings.pollMinutes * 60000, failures: 0, lastError: null, etag: read.etag, lastModified: read.lastModified });
    };
    // Whether the read went through; a failed read is recorded on the source.
    const readOne = async (source: Source, settings: Settings, signal: AbortSignal): Promise<boolean> => {
        try {
            const read = await readSource(transport, source, settings, signal, peerRead);
            const profile = read.items === undefined ? undefined : await profileOf(source, settings, signal);
            // A source removed or disabled while its request was in flight stays removed or disabled.
            if (!store.source(source.id)?.enabled) {return false;}
            keep(source, settings, read, profile);
            return true;
        } catch (error) {
            if (signal.aborted) {throw error;}
            const lastError = (error instanceof Error ? error.message : "Source read failed").slice(0, 2000);
            store.polled(source.id, { lastPollAt: now(), nextPollAt: now() + backoffMs(source.failures + 1, settings.pollMinutes), failures: source.failures + 1, lastError, etag: source.etag, lastModified: source.lastModified });
            return false;
        }
    };
    // Each unchecked Bluesky post checked against its author's repository (server/verify/atproto.ts), until the poll's
    // signal ends the pass. A post that cannot be checked stays pending, saying why, and never fails the source's read.
    const verifyPending = async (source: Source, poll: AbortSignal): Promise<void> => {
        if (verify === undefined || source.kind !== "bluesky") {return;}
        // A read the feed starts has no deadline of its own; this pass does, so a host that stalls each request to its
        // timeout cannot hold the poll (and every refresh waiting on it) for the whole batch.
        const signal = AbortSignal.any([poll, AbortSignal.timeout(VERIFY_DEADLINE_MS)]);
        const deps = { get: verify.get, txt: verify.txt, cache: store, now, signal };
        for (const item of store.pendingProofs(source.id, VERIFY_BATCH)) {
            const post = pendingPost(item);
            if (signal.aborted) {return;}
            if (post === undefined) {continue;}
            try {
                const { proof, original } = await verifyAtprotoPost(post, deps);
                if (signal.aborted) {return;}
                store.setProof(item.id, proof.status === "pending" ? { ...item.proof, detail: proof.detail, checkedAt: proof.checkedAt } : proof, original);
            // allow(silent-catch): one post's check that throws leaves it pending for the next read; the others go on
            } catch { continue; }
        }
    };
    const pollOne = async (source: Source, settings: Settings, signal: AbortSignal): Promise<void> => {
        if (!(await readOne(source, settings, signal))) {return;}
        // Retention first: an account's feed carries posts older than it keeps, and checking them against their
        // repositories only for the end of the poll to delete them would spend the batch on every read.
        store.prune(now(), settings.retentionDays, settings.maxItems);
        await verifyPending(source, signal);
    };
    const once = async (force: boolean, only?: string, parent?: AbortSignal): Promise<void> => {
        const settings = await getSettings();
        const signal = parent ? AbortSignal.any([controller.signal, parent]) : controller.signal;
        const isDue = (source: Source): boolean => source.enabled && (!only || source.id === only) && (force || source.nextPollAt <= now());
        const due = store.sources().filter(isDue).sort((a, b) => a.nextPollAt - b.nextPollAt).slice(0, 20);
        for (const source of due) {
            signal.throwIfAborted();
            await pollOne(source, settings, signal);
        }
        store.prune(now(), settings.retentionDays, settings.maxItems);
    };
    return {
        refresh(force = false, only?: string, signal?: AbortSignal): Promise<void> {
            // One read at a time: a press during a read joins it, but a source named on its own (one just added) may not be
            // among those the running read lists, so it is read right after.
            if (running && only === undefined) {return running;}
            const read = (): Promise<void> => once(force, only, signal);
            const turn = (running === undefined ? read() : running.then(read, read)).finally(() => { if (running === turn) {running = undefined;} });
            running = turn;
            return turn;
        },
        // Whether a read is in flight now, as the feed says while its first items arrive.
        reading(): boolean { return running !== undefined; },
        // allow(silent-catch): a read that ends in error while stopping is the stop itself; nothing is left to report
        async stop(): Promise<void> { controller.abort(); await running?.catch(() => {}); },
    };
};
export type Poller = ReturnType<typeof createPoller>;
