import { mapPool } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import { normalizeAddress, type ResolvedAddress, verifyAttestations, verifyDirectoryCard } from "@intentic/sandbox-contract/s2s";
import type { S2sDirectoryCard, S2sDirectoryHit, S2sDirectoryQuery, S2sDirectoryResults, SandboxIdentity } from "@intentic/sandbox-contract/schemas/s2s";
import { DIRECTORY_SEARCH_LIMIT_MAX } from "@intentic/api-contract/ingress";
import { opt } from "../../opt.js";
import { windowLimiter } from "../admission.js";
import { type ContactRow, type ContactsStore, continuityOf, foremost, foundAt } from "../contacts/contacts-store.js";
import type { S2sIdentity } from "../identity/s2s-identity.js";
import type { DirectoryPlatform, PlatformOutcome } from "./directory-platform.js";

// A SEARCH OF THE DIRECTORY: the platform answers cards, and each is checked
// here before anyone sees it, against the identity document its own address serves now, resolved as every address in
// this layer is (its TXT record, the public-host rule, a verified document). A card that document contradicts (another
// key, another sandbox, an address it does not stand for, a bad signature) is left out and counted; one whose address
// did not answer (asleep, offline) is kept, unconfirmed, with why. Never a contact: a hit leads to `contacts add`.

// Cards checked at once.
export const SEARCH_CONCURRENCY = 4;
// How long an address's resolution is reused: one that answered (or contradicted), and one that did not.
export const RESOLVE_CACHE_MS = 5 * 60 * 1000;
const RESOLVE_MISS_CACHE_MS = 60 * 1000;
// Fresh resolutions all searches together may start in a minute; past it, a card is shown unconfirmed, unchecked.
const RESOLVES_PER_MINUTE = 40;
// Addresses the cache remembers at most; past it, the oldest go.
const RESOLVE_CACHE_MAX = 1000;

export interface SearchDeps {
    readonly identity: () => Pick<S2sIdentity, "document">;
    readonly platform: DirectoryPlatform | undefined;
    // An address resolved to a verified identity (s2s-service.ts's resolveAddress over the daemon's address io).
    readonly resolve: (address: string) => Promise<ResolvedAddress>;
    // Why a host is no address this layer fetches from (s2s-wiring.ts hostProblem), or undefined.
    readonly hostProblem: (host: string) => string | undefined;
    readonly contacts: Pick<ContactsStore, "list">;
    // The issuer fingerprints this sandbox trusts for attestations.
    readonly trustedIssuers: () => Promise<readonly string[]>;
    readonly now: () => number;
}

export type SearchOutcome =
    | { readonly kind: "ok"; readonly results: S2sDirectoryResults }
    | { readonly kind: "no-platform" }
    | Exclude<PlatformOutcome<never>, { kind: "ok" }>;

export interface DirectorySearch {
    // A search, its hits' contacts cut to those `usable` says the caller may use.
    readonly search: (query: S2sDirectoryQuery, usable: (row: ContactRow) => boolean) => Promise<SearchOutcome>;
}

interface Cached {
    readonly at: number;
    readonly ttl: number;
    readonly resolved: Promise<ResolvedAddress>;
}

// Why a resolution leaves the card shown but unconfirmed (the address did not answer), rather than contradicted.
const TRANSIENT: ReadonlySet<string> = new Set(["unreachable", "dns"]);

// This sandbox's contact a hit is, among those the caller may use, an accepted one first: the one pinned to its key (the
// document's, where its address served one, else the card's), or, only while nothing served says another key is there now,
// the one last found at its address.
export const contactAt = (
    rows: readonly ContactRow[],
    hit: { readonly address: string; readonly key: Pick<SandboxIdentity, "fingerprint" | "prev">; readonly served: boolean },
    usable: (row: ContactRow) => boolean,
): S2sDirectoryHit["contact"] => {
    const mine = rows.filter(usable);
    const byKey = mine.filter((row) => continuityOf(row, hit.key) !== undefined);
    const row = foremost(byKey.length > 0 || hit.served ? byKey : mine.filter((candidate) => foundAt(candidate, hit.address)));
    return row === undefined ? undefined : { id: row.id, state: row.state };
};

const unconfirmed = (card: S2sDirectoryCard, problem: string): S2sDirectoryHit => ({
    card,
    confirmed: false,
    problem: problem.slice(0, 500),
    ownDomain: false,
    vouches: 0,
    trustedVouches: 0,
});

const withContact = (hit: S2sDirectoryHit, contact: S2sDirectoryHit["contact"]): S2sDirectoryHit =>
    contact === undefined ? hit : { ...hit, contact };

// The address resolved, reused while its entry holds (RESOLVE_CACHE_MS, or RESOLVE_MISS_CACHE_MS for one that did not
// answer); undefined when this minute's fresh lookups are spent.
const cachedResolver = (deps: Pick<SearchDeps, "resolve" | "now">): ((address: string) => Promise<ResolvedAddress | undefined>) => {
    const cache = new Map<string, Cached>();
    const fresh = windowLimiter(deps.now, 60 * 1000);
    return async (address: string): Promise<ResolvedAddress | undefined> => {
        const now = deps.now();
        const held = cache.get(address);
        if (held !== undefined && now - held.at < held.ttl) {
            return held.resolved;
        }
        if (fresh("all", RESOLVES_PER_MINUTE)) {
            return undefined;
        }
        // A resolver that throws reads as an address that did not answer, so one card never sinks a search.
        const pending = deps
            .resolve(address)
            .catch((error: Error): ResolvedAddress => ({
                ok: false,
                code: "unreachable",
                message: `${address} could not be resolved: ${errorMessage(error)}`,
            }));
        cache.delete(address);
        cache.set(address, { at: now, ttl: RESOLVE_CACHE_MS, resolved: pending });
        for (const oldest of cache.keys()) {
            if (cache.size <= RESOLVE_CACHE_MAX) {
                break;
            }
            cache.delete(oldest);
        }
        const answer = await pending;
        if (!answer.ok && TRANSIENT.has(answer.code)) {
            cache.set(address, { at: now, ttl: RESOLVE_MISS_CACHE_MS, resolved: pending });
        }
        return answer;
    };
};

export const createDirectorySearch = (deps: SearchDeps): DirectorySearch => {
    const resolved = cachedResolver(deps);

    // A hit for the card, or "dropped" when the identity at its own address contradicts it.
    const hitOf = async (
        card: S2sDirectoryCard,
        rows: readonly ContactRow[],
        usable: (row: ContactRow) => boolean,
        trusted: readonly string[],
    ): Promise<S2sDirectoryHit | "dropped"> => {
        const address = normalizeAddress(card.address);
        // A card naming a private or local host can never be checked from here, and no contact could be made with it.
        if (address === undefined || deps.hostProblem(address) !== undefined) {
            return "dropped";
        }
        const answer = await resolved(address);
        if (answer === undefined) {
            return withContact(
                unconfirmed(card, "not checked: this sandbox looked up many addresses this minute; search again shortly"),
                contactAt(rows, { address, key: { fingerprint: card.fingerprint }, served: false }, usable),
            );
        }
        if (!answer.ok) {
            return TRANSIENT.has(answer.code) ? withContact(unconfirmed(card, answer.message), contactAt(rows, { address, key: { fingerprint: card.fingerprint }, served: false }, usable)) : "dropped";
        }
        const now = deps.now();
        if (!verifyDirectoryCard(card, answer.document, { now }).ok) {
            return "dropped";
        }
        const vouches = verifyAttestations(answer.document, { now, trustedIssuers: trusted }).filter((checked) => checked.check.ok);
        const hit: S2sDirectoryHit = {
            card,
            confirmed: true,
            // A domain's TXT record named the key the document carries (resolveAddress checked it), not a platform host alone.
            ownDomain: answer.txt !== undefined && answer.address !== answer.host,
            vouches: vouches.length,
            trustedVouches: vouches.filter((checked) => checked.check.ok && checked.check.trusted).length,
        };
        return withContact(hit, contactAt(rows, { address, key: answer.document, served: true }, usable));
    };

    return {
        search: async (query, usable) => {
            const { platform } = deps;
            if (platform === undefined) {
                return { kind: "no-platform" };
            }
            // One more than asked, since this sandbox's own card may be among them.
            const answer = await platform.search({
                ...opt("query", query.q === "" ? undefined : query.q),
                ...opt("keyword", query.keyword),
                ...opt("lang", query.lang),
                ...opt("offer", query.offer),
                limit: Math.min(query.limit + 1, DIRECTORY_SEARCH_LIMIT_MAX),
            });
            if (answer.kind !== "ok") {
                return answer;
            }
            const own = await deps.identity().document();
            const cards = answer.data.entries
                .map((entry) => entry.card)
                .filter((card) => card.sandbox !== own.sandbox && card.fingerprint !== own.fingerprint);
            const [rows, trusted] = await Promise.all([deps.contacts.list(), deps.trustedIssuers()]);
            const checked: (S2sDirectoryHit | "dropped")[] = Array.from({ length: cards.length }, () => "dropped");
            await mapPool(
                cards.map((card, index) => ({ card, index })),
                SEARCH_CONCURRENCY,
                async ({ card, index }) => {
                    checked[index] = await hitOf(card, rows, usable, trusted);
                },
            );
            const hits = checked.filter((hit): hit is S2sDirectoryHit => hit !== "dropped").slice(0, query.limit);
            return { kind: "ok", results: { hits, dropped: checked.filter((hit) => hit === "dropped").length } };
        },
    };
};
