import type { TxtAnswer } from "@intentic/sandbox-contract/s2s";
import { z } from "zod";
import type { GuardedGet } from "../../net/public.js";
import { DAY_MS, freshIdentity, HOUR_MS, IdentityError, type IdentityCache } from "./identity-cache.js";

/* WHO AN ATPROTO ACCOUNT IS: its DID resolved to a DID document (`did:plc` at plc.directory, `did:web` at the host's
   `/.well-known/did.json`), and from it the handles it claims (`alsoKnownAs`), its repository signing key (the `#atproto`
   verification method) and its PDS (the `#atproto_pds` service, https). A handle is only the account's when the
   document claims it AND the handle points back at the DID (`_atproto.<handle>` TXT `did=<did>`, or
   `https://<handle>/.well-known/atproto-did`). Every address read here comes from network data, so it goes through the
   public-host guard. */

type Json = z.core.util.JSONType;

const PLC_DIRECTORY = `https://plc.directory`;
const DOCUMENT_LIMIT = 64 * 1024;
const WELL_KNOWN_LIMIT = 2 * 1024;
const PLC = /^did:plc:[a-z2-7]{24}$/u;
const WEB = /^did:web:([a-z0-9.-]+)$/u;
const HANDLE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;

const DID_TTL_MS = HOUR_MS;
const HANDLE_TTL_MS = DAY_MS;

export interface DidIdentity {
    readonly did: string;
    readonly alsoKnownAs: readonly string[];
    // The first handle the document claims (`at://<handle>`), lower-cased; claimed, not checked.
    readonly handle: string | undefined;
    // The `#atproto` key's multibase (`z…`).
    readonly signingKey: string | undefined;
    // The PDS's https origin, without a trailing slash.
    readonly pds: string | undefined;
}

export interface DidDeps {
    readonly get: GuardedGet;
    readonly cache: IdentityCache;
    readonly now?: (() => number) | undefined;
    readonly signal?: AbortSignal | undefined;
}
export interface HandleDeps extends DidDeps {
    // A TXT lookup, stopped with the check's signal.
    readonly txt: (name: string, signal?: AbortSignal) => Promise<TxtAnswer>;
}

export const isAtprotoDid = (value: string): boolean => PLC.test(value) || isHandle(WEB.exec(value)?.[1] ?? ``);
export const isHandle = (value: string): boolean => HANDLE.test(value);

// Where a DID's document is served; throws for a DID ATProto does not use.
const didDocumentUrl = (did: string): string => {
    if (PLC.test(did)) {
        return `${PLC_DIRECTORY}/${did}`;
    }
    const host = WEB.exec(did)?.[1];
    if (host !== undefined && isHandle(host)) {
        return `https://${host}/.well-known/did.json`;
    }
    throw new IdentityError(`invalid`, `${did.slice(0, 100)} is not a did:plc or a host-level did:web`);
};

const DocumentSchema = z.looseObject({
    id: z.string().max(2048),
    alsoKnownAs: z.array(z.string().max(2048)).max(64).optional(),
    verificationMethod: z.array(z.looseObject({ id: z.string().max(2048), type: z.string().max(200), publicKeyMultibase: z.string().max(512).optional() })).max(64).optional(),
    service: z.array(z.looseObject({ id: z.string().max(2048), type: z.string().max(200), serviceEndpoint: z.union([z.string().max(2048), z.json()]) })).max(64).optional(),
});

// A document's `#fragment` entry: ids are written relative (`#atproto`) or whole (`did:…#atproto`).
const namedAs = (id: string, did: string, fragment: string): boolean => id === `#${fragment}` || id === `${did}#${fragment}`;

const pdsOf = (endpoint: Json | undefined): string | undefined => {
    const text = z.string().safeParse(endpoint);
    if (!text.success || !URL.canParse(text.data)) {
        return undefined;
    }
    const url = new URL(text.data);
    const plainHttp = url.protocol === `http:` && process.env[`S2S_PRIVATE_HOSTS`] === `1`;
    return (url.protocol === `https:` || plainHttp) && url.username === `` && url.password === `` && url.search === `` ? url.href.replace(/\/+$/u, ``) : undefined;
};

// What a DID document says about the account, checked to be this DID's own.
export const readDidDocument = (document: Json, did: string): DidIdentity => {
    const parsed = DocumentSchema.safeParse(document);
    if (!parsed.success) {
        throw new IdentityError(`invalid`, `the DID document is not a DID document`);
    }
    if (parsed.data.id !== did) {
        throw new IdentityError(`invalid`, `the DID document is for another DID`);
    }
    const alsoKnownAs = parsed.data.alsoKnownAs ?? [];
    const handle = alsoKnownAs.find((entry) => entry.startsWith(`at://`))?.slice(5).toLowerCase();
    const method = parsed.data.verificationMethod?.find((entry) => namedAs(entry.id, did, `atproto`));
    const service = parsed.data.service?.find((entry) => namedAs(entry.id, did, `atproto_pds`) && entry.type === `AtprotoPersonalDataServer`);
    return { did, alsoKnownAs, handle: handle !== undefined && isHandle(handle) ? handle : undefined, signingKey: method?.publicKeyMultibase, pds: pdsOf(service?.serviceEndpoint) };
};

const fetchDocument = async (did: string, deps: DidDeps): Promise<Json> => {
    const url = didDocumentUrl(did);
    let answer;
    try {
        answer = await deps.get(url, { accept: `application/did+ld+json, application/json`, limit: DOCUMENT_LIMIT, signal: deps.signal });
    } catch (error) {
        throw new IdentityError(`unreachable`, `could not read ${did}'s DID document: ${error instanceof Error ? error.message : `failed`}`);
    }
    if (answer.status === 404 || answer.status === 410) {
        throw new IdentityError(`invalid`, `${did} is unknown or deactivated (HTTP ${answer.status})`);
    }
    if (answer.status !== 200) {
        throw new IdentityError(`unreachable`, `${new URL(url).host} answered HTTP ${answer.status} for ${did}`);
    }
    try {
        return z.json().parse(JSON.parse(Buffer.from(answer.bytes).toString(`utf8`)));
    } catch {
        // A 200 that is not JSON is a proxy's or a portal's page, not the directory's word: asked again later.
        throw new IdentityError(`unreachable`, `${new URL(url).host} answered something other than JSON for ${did}`);
    }
};

export interface ResolvedDid {
    readonly identity: DidIdentity;
    // The document as served, for a later re-check.
    readonly document: Json;
}

// A DID's document, from the cache while it is younger than an hour (or always fetched, with `refresh`).
export const resolveDid = async (did: string, deps: DidDeps, refresh = false): Promise<ResolvedDid> => {
    const now = deps.now?.() ?? Date.now();
    const cached = refresh ? undefined : freshIdentity(deps.cache, did, `did`, DID_TTL_MS, now);
    const document = cached ?? (await fetchDocument(did, deps));
    const identity = readDidDocument(document, did);
    if (cached === undefined) {
        deps.cache.setIdentity(did, `did`, document, now);
    }
    return { identity, document };
};

// The DID a TXT answer names (`did=<did>`), when exactly one is named.
const didInTxt = (answer: TxtAnswer): string | undefined => {
    if (answer.kind !== `records`) {
        return undefined;
    }
    const named = [...new Set(answer.records.map((chunks) => chunks.join(``)).filter((text) => text.startsWith(`did=`)).map((text) => text.slice(4)))];
    return named.length === 1 && named[0] !== undefined && isAtprotoDid(named[0]) ? named[0] : undefined;
};

interface HandleAnswer {
    readonly did: string | undefined;
    // Whether the answer is a definite one (a record, or a server's own answer), worth keeping.
    readonly definite: boolean;
}

const wellKnownDid = async (handle: string, deps: HandleDeps): Promise<HandleAnswer> => {
    try {
        const answer = await deps.get(`https://${handle}/.well-known/atproto-did`, { accept: `text/plain`, limit: WELL_KNOWN_LIMIT, signal: deps.signal });
        const text = Buffer.from(answer.bytes).toString(`utf8`).trim();
        return { did: answer.status === 200 && isAtprotoDid(text) ? text : undefined, definite: true };
    } catch {
        // allow(silent-catch): an unreachable host names no DID; the answer is not kept, so it is asked again
        return { did: undefined, definite: false };
    }
};

// The DID a handle points at, from the cache while it is younger than a day; undefined when it points at none.
const resolveHandle = async (handle: string, deps: HandleDeps): Promise<string | undefined> => {
    const name = handle.toLowerCase();
    if (!isHandle(name)) {
        return undefined;
    }
    const now = deps.now?.() ?? Date.now();
    const cached = z.object({ did: z.string().nullable() }).safeParse(freshIdentity(deps.cache, `handle:${name}`, `handle`, HANDLE_TTL_MS, now));
    if (cached.success) {
        return cached.data.did ?? undefined;
    }
    const txt = await deps.txt(`_atproto.${name}`, deps.signal);
    const fromTxt = didInTxt(txt);
    const answer = fromTxt === undefined ? await wellKnownDid(name, deps) : { did: fromTxt, definite: true };
    if (answer.definite && (answer.did !== undefined || txt.kind !== `failed`)) {
        deps.cache.setIdentity(`handle:${name}`, `handle`, { did: answer.did ?? null }, now);
    }
    return answer.did;
};

// Whether `handle` is the account's: claimed by its DID document, and pointing back at its DID.
export const handleBelongs = async (handle: string, identity: DidIdentity, deps: HandleDeps): Promise<boolean> => {
    const name = handle.toLowerCase();
    return identity.alsoKnownAs.some((entry) => entry.toLowerCase() === `at://${name}`) && (await resolveHandle(name, deps)) === identity.did;
};
