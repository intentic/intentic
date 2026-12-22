import { z } from "zod";
import type { GuardedGet } from "../../net/public.js";
import { type BridgeItem, type Proof, WebUrlSchema } from "../records.js";
import { queryRelay, type RelayFilter } from "../transport.js";
import { isHandle } from "./did.js";
import { DAY_MS, freshIdentity, type IdentityCache } from "./identity-cache.js";
import { type AnyNostrEvent, AnyNostrEventSchema, checkAnyNostr } from "./nostr-event.js";

/* WHO A NOSTR KEY SAYS IT IS: its newest kind-0 event from the relays, signed by the key (checked, so a relay cannot
   speak for it), read as `{ name, display_name, picture, nip05, about }`, and its NIP-05 name checked at the domain it
   names (`https://<domain>/.well-known/nostr.json?name=<local>`, through the public-host guard, no redirect followed, as
   NIP-05 asks). The name and picture are the key's own claims; only a NIP-05 name that maps back to the key ties it to a
   domain. Kept for a day. */

type Json = z.core.util.JSONType;

const NOSTR_JSON_LIMIT = 256 * 1024;
const LOCAL_PART = /^[a-z0-9._-]{1,64}$/u;
const PROFILE_TTL_MS = DAY_MS;
const KIND = `nostr-profile`;

export type RelayQuery = (relay: string, filter: RelayFilter, signal: AbortSignal) => Promise<readonly Json[]>;

export interface Nip05Deps {
    readonly get: GuardedGet;
    readonly signal?: AbortSignal | undefined;
}
export interface NostrProfileDeps extends Nip05Deps {
    readonly relays: readonly string[];
    readonly cache: IdentityCache;
    // A relay read (transport.ts `queryRelay`); a suite hands in recorded events.
    readonly query?: RelayQuery | undefined;
    readonly now?: (() => number) | undefined;
}

export interface NostrProfile {
    readonly pubkey: string;
    readonly name: string | undefined;
    readonly displayName: string | undefined;
    readonly about: string | undefined;
    // An http(s) address; anything else the profile names is dropped.
    readonly picture: string | undefined;
    readonly nip05: string | undefined;
    // Whether the NIP-05 name's domain maps it back to this key.
    readonly verified: boolean;
    // The kind-0 event it was read from, verified: what a re-check runs on.
    readonly event: AnyNostrEvent;
}

const bounded = (max: number) => z.string().transform((value) => value.trim().slice(0, max)).pipe(z.string().min(1)).optional().catch(undefined);
const ContentSchema = z.object({
    name: bounded(100),
    display_name: bounded(100),
    about: bounded(2000),
    nip05: bounded(320),
    picture: z.string().max(4096).pipe(WebUrlSchema).optional().catch(undefined),
});

// What a profile event says, bounded; an event whose content is not a JSON object says nothing.
const contentOf = (event: AnyNostrEvent): z.infer<typeof ContentSchema> => {
    try {
        return ContentSchema.parse(JSON.parse(event.content));
    } catch {
        // allow(silent-catch): a profile whose content is not JSON names nothing
        return ContentSchema.parse({});
    }
};

interface Nip05Name {
    readonly local: string;
    readonly domain: string;
}

// `local@domain`, or a bare `domain` for its root name `_`; lower-cased as NIP-05 compares them.
export const parseNip05 = (nip05: string): Nip05Name | undefined => {
    const text = nip05.trim().toLowerCase();
    const at = text.lastIndexOf(`@`);
    const local = at < 0 ? `_` : text.slice(0, at);
    const domain = at < 0 ? text : text.slice(at + 1);
    return LOCAL_PART.test(local) && isHandle(domain) ? { local, domain } : undefined;
};

const NostrJsonSchema = z.object({ names: z.record(z.string(), z.json()) });

// Whether the domain a NIP-05 name names maps it to `pubkey`.
export const checkNip05 = async (nip05: string, pubkey: string, deps: Nip05Deps): Promise<boolean> => {
    const name = parseNip05(nip05);
    if (name === undefined) {
        return false;
    }
    try {
        const answer = await deps.get(`https://${name.domain}/.well-known/nostr.json?name=${encodeURIComponent(name.local)}`, { accept: `application/json`, limit: NOSTR_JSON_LIMIT, signal: deps.signal });
        if (answer.status !== 200) {
            return false;
        }
        const body = NostrJsonSchema.safeParse(JSON.parse(Buffer.from(answer.bytes).toString(`utf8`)));
        return body.success && body.data.names[name.local] === pubkey.toLowerCase();
    } catch {
        // allow(silent-catch): a domain that cannot be read or answers no JSON vouches for nothing
        return false;
    }
};

// The newest of the key's own verified kind-0 events; the lowest id breaks a tie, as NIP-01 keeps replaceable events.
export const newestProfile = (events: readonly Json[], pubkey: string): AnyNostrEvent | undefined => {
    let newest: AnyNostrEvent | undefined;
    for (const raw of events) {
        const parsed = AnyNostrEventSchema.safeParse(raw);
        if (!parsed.success || parsed.data.kind !== 0 || parsed.data.pubkey !== pubkey) {
            continue;
        }
        const event = parsed.data;
        const later = newest === undefined || event.created_at > newest.created_at || (event.created_at === newest.created_at && event.id < newest.id);
        if (later && checkAnyNostr(event).signature) {
            newest = event;
        }
    }
    return newest;
};

const profileOf = (event: AnyNostrEvent, verified: boolean): NostrProfile => {
    const content = contentOf(event);
    return { pubkey: event.pubkey, name: content.name ?? content.display_name, displayName: content.display_name, about: content.about, picture: content.picture, nip05: content.nip05, verified, event };
};

const CachedSchema = z.object({ event: AnyNostrEventSchema.nullable(), verified: z.boolean() });

// The cached answer younger than `maxAge`: a profile (its event checked again), or null for a key no relay had one for.
const cachedProfile = (pubkey: string, deps: NostrProfileDeps, now: number, maxAge = PROFILE_TTL_MS): NostrProfile | null | undefined => {
    const cached = CachedSchema.safeParse(freshIdentity(deps.cache, `${KIND}:${pubkey}`, KIND, maxAge, now));
    if (!cached.success) {
        return undefined;
    }
    const { event, verified } = cached.data;
    if (event === null) {
        return null;
    }
    return event.pubkey === pubkey && checkAnyNostr(event).signature ? profileOf(event, verified) : undefined;
};

// A key's profile, from the cache while it is younger than a day; undefined when no relay holds one. When no relay
// answers at all, the last profile kept is the answer (the store keeps it a week): a failed read changes nothing.
export const fetchNostrProfile = async (pubkey: string, deps: NostrProfileDeps): Promise<NostrProfile | undefined> => {
    const now = deps.now?.() ?? Date.now();
    const cached = cachedProfile(pubkey, deps, now);
    if (cached !== undefined) {
        return cached ?? undefined;
    }
    const query = deps.query ?? queryRelay;
    const signal = deps.signal ?? new AbortController().signal;
    const answers = await Promise.allSettled(deps.relays.map((relay) => query(relay, { authors: [pubkey], kinds: [0], limit: 4 }, signal)));
    if (answers.every((answer) => answer.status === `rejected`)) {
        return cachedProfile(pubkey, deps, now, Number.POSITIVE_INFINITY) ?? undefined;
    }
    const event = newestProfile(answers.flatMap((answer) => (answer.status === `fulfilled` ? answer.value : [])), pubkey);
    if (event === undefined) {
        if (answers.every((answer) => answer.status === `fulfilled`)) {
            deps.cache.setIdentity(`${KIND}:${pubkey}`, KIND, { event: null, verified: false }, now);
        }
        return undefined;
    }
    const { nip05 } = contentOf(event);
    const verified = nip05 === undefined ? false : await checkNip05(nip05, pubkey, deps);
    deps.cache.setIdentity(`${KIND}:${pubkey}`, KIND, { event, verified }, now);
    return profileOf(event, verified);
};

// The domain a verified NIP-05 name ties the key to.
const profileDomain = (profile: NostrProfile | undefined): string | undefined =>
    profile?.verified === true && profile.nip05 !== undefined ? parseNip05(profile.nip05)?.domain : undefined;

// How a NIP-05 name reads beside the author's name: `local@domain`, or the bare domain for its root name `_`.
const nip05Label = (nip05: string | undefined): string | undefined => {
    const name = nip05 === undefined ? undefined : parseNip05(nip05);
    return name === undefined ? undefined : name.local === `_` ? name.domain : `${name.local}@${name.domain}`;
};

// A verified event's binding as the profile settles it: the domain its NIP-05 name maps back to the key, or the key itself.
export const profileBinding = (proof: Proof, profile: NostrProfile | undefined): Proof => {
    if (proof.status !== `verified` || profile === undefined || proof.signer !== profile.pubkey) {
        return proof;
    }
    const domain = profileDomain(profile);
    const checks = proof.checks.filter((check) => check.check !== `domain`);
    return domain === undefined
        ? { ...proof, binding: { kind: `key`, value: profile.pubkey, verified: true }, checks }
        : { ...proof, binding: { kind: `domain`, value: domain, verified: true }, checks: [...checks, { check: `domain`, ok: true, value: domain }] };
};

// One of the key's items as its profile names the author: display name, picture and NIP-05 name (each a claim of the
// key's), and the binding the NIP-05 check settled.
export const withProfile = (item: BridgeItem, profile: NostrProfile): BridgeItem => {
    const { author } = item.record;
    if (author === undefined || author.identifier !== profile.pubkey) {
        return item;
    }
    const name = profile.displayName ?? profile.name ?? author.name;
    // A NIP-05 name stands beside the author only once its domain maps it back to the key: an unchecked `bob@nytimes.com`
    // next to a verified seal would read as the newspaper's.
    const label = profile.verified ? nip05Label(profile.nip05) : undefined;
    const named = { ...author, name, image: profile.picture ?? author.image, alternateName: label ?? author.alternateName };
    return { ...item, record: { ...item.record, author: named }, proof: profileBinding(item.proof, profile) };
};
