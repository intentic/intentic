import { serialLock } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import { canonicalJson, type S2sKeySetV2, signDirectoryCard } from "@intentic/sandbox-contract/s2s";
import {
    S2S_CARD_NAME_MAX,
    S2S_CARD_VALID_MAX_MS,
    type S2sDirectoryCard,
    type S2sListing,
    type S2sListingView,
    type SandboxIdentityV2,
} from "@intentic/sandbox-contract/schemas/s2s";
import type { Logger } from "pino";
import type { S2sIdentity } from "../identity/s2s-identity.js";
import type { DirectoryPlatform } from "./directory-platform.js";
import type { JsonFile } from "../../store/json-file.js";
import { type ListingFile, openListingFile } from "./listing-store.js";

// THIS SANDBOX'S LISTING: off by default and a person's choice. While it is
// on, the daemon keeps a card signed about itself (served at GET /s2s/card), signs it again whenever what it says or the
// identity under it changes and before it lapses, and announces it to the platform's directory after every new card and
// at least daily. Turned off, the card stops being served at once and the directory is told to drop it, retried until it
// hears. The platform may refuse or hide a card; its words are kept for the Identity section.

// A card is signed again once less than this much of its week is left.
export const CARD_RENEW_BEFORE_MS = 2 * 24 * 60 * 60 * 1000;
// A card the directory took is announced again this often, less up to ANNOUNCE_JITTER_MS so a fleet does not land at once.
export const ANNOUNCE_EVERY_MS = 24 * 60 * 60 * 1000;
export const ANNOUNCE_JITTER_MS = 3 * 60 * 60 * 1000;
// A platform that could not be reached (or failed on its side, 5xx) is tried again after a minute, doubling to an hour.
export const BACKOFF_FLOOR_MS = 60 * 1000;
const BACKOFF_CAP_MS = 60 * 60 * 1000;
// A platform that refused the card (4xx) is asked again this much later, or at once when the listing changes.
export const REFUSED_RETRY_MS = 6 * 60 * 60 * 1000;
// The longest a Node timer can be set for; anything due later is set again from there.
const TIMER_MAX_MS = 2 ** 31 - 1;

export interface ListingDeps {
    readonly path: string;
    readonly identity: () => S2sIdentity;
    // Undefined when this daemon has no platform (or no connect token): the listing reads `no-platform`.
    readonly platform: DirectoryPlatform | undefined;
    readonly now: () => number;
    // In [0, 1): the jitter of the daily announce.
    readonly random?: () => number;
    readonly logger: Pick<Logger, "warn">;
    // Told when the directory's answer moved the listing (an announce or a withdraw heard back), which a person's put
    // does not cover: the Identity section reads it again on this, where it asked every five seconds while it waited.
    readonly changed?: () => void;
}

export interface S2sListingService {
    readonly view: () => Promise<S2sListingView>;
    // A person's change: on, off, or what the card says.
    readonly put: (listing: S2sListing) => Promise<S2sListingView>;
    // The card GET /s2s/card serves, signed again first when it is due; undefined while not listed.
    readonly card: () => Promise<S2sDirectoryCard | undefined>;
    // Signs a card that is due, then announces or withdraws whatever is due with the directory: what the timer runs.
    readonly tick: () => Promise<void>;
    // A tick started and not waited for, its failure logged: after a person's change, an identity change, and on the timer.
    readonly kick: () => void;
    // When a tick next has something to do with nobody asking (a retry, the daily announce, a card to renew), or
    // undefined while there is nothing to keep up (not listed, nothing to withdraw, no platform).
    readonly dueAt: () => Promise<number | undefined>;
    // Ticks now, then again whenever the last tick left something due; answers the stop.
    readonly start: () => () => void;
    // Told after a person's change and whenever a new card is signed (its words, the identity under it, its renewal):
    // what the platforms this sandbox is listed on besides its home (listed-on.ts) announce, or withdraw, on. Answers
    // the unsubscribe.
    readonly onCardChanged: (listener: () => void) => () => void;
}

// What of the identity document a card is made from: a change in any of it signs a new card.
export const basisOf = (doc: SandboxIdentityV2): string =>
    canonicalJson({ sandbox: doc.sandbox, name: doc.name, host: doc.host, domains: [...doc.domains], fingerprint: doc.fingerprint });

// Where a card says the sandbox is reached: the first own domain its document lists (each listed only while its TXT
// record checks out), else its host.
const cardAddressOf = (doc: SandboxIdentityV2): string => doc.domains[0] ?? doc.host;

const sameText = (listing: S2sListing, card: S2sDirectoryCard): boolean =>
    canonicalJson({ d: listing.description, k: listing.keywords, l: listing.languages, o: listing.offers, p: listing.personal === true }) ===
    canonicalJson({ d: card.description, k: card.keywords, l: card.languages, o: card.offers, p: card.personal === true });

/**
 * Why a new card is due, or undefined when the one held still serves: none held, the listing's words changed, the
 * identity under it changed (a rotation, a recovery, a domain added or dropped, a rename), or less than two days are left.
 */
export const cardDue = (file: Pick<ListingFile, "listing" | "card" | "basis">, basis: string, now: number): string | undefined => {
    if (file.card === null) {
        return "no card yet";
    }
    if (!sameText(file.listing, file.card)) {
        return "the listing changed";
    }
    if (file.basis !== basis) {
        return "the identity changed";
    }
    return file.card.validUntil - now < CARD_RENEW_BEFORE_MS ? "it lapses within two days" : undefined;
};

const cardFor = (file: ListingFile, doc: SandboxIdentityV2, keySet: S2sKeySetV2, now: number): S2sDirectoryCard =>
    signDirectoryCard(
        {
            sandbox: doc.sandbox,
            address: cardAddressOf(doc),
            name: doc.name.trim().slice(0, S2S_CARD_NAME_MAX).trim() || doc.sandbox,
            description: file.listing.description,
            keywords: [...file.listing.keywords],
            languages: [...file.listing.languages],
            offers: [...file.listing.offers],
            personal: file.listing.personal === true,
            seq: file.seq + 1,
            issuedAt: now,
            validUntil: now + S2S_CARD_VALID_MAX_MS,
        },
        keySet,
    );

export const backoffMs = (misses: number): number => Math.min(BACKOFF_FLOOR_MS * 2 ** Math.min(misses, 20), BACKOFF_CAP_MS);

// The file once a person set the listing: turned off, the card is served no more from this moment and the directory is
// told next, and again until it hears; turned on or reworded, it waits on the directory again.
const afterPut = (current: ListingFile, put: S2sListing, now: number): ListingFile => {
    const was = current.listing;
    // An editor from before the mark says nothing of it, and must not take it off with its next word changed.
    const listing: S2sListing = { ...put, personal: put.personal ?? was.personal === true };
    if (!listing.listed) {
        const { nextAt: _next, ...rest } = current;
        const pending = current.withdraw || was.listed;
        return { ...rest, listing, card: null, withdraw: pending, misses: 0, directory: pending ? { state: "off", at: now } : current.directory };
    }
    const unchanged = was.listed && canonicalJson(was) === canonicalJson(listing);
    return unchanged ? current : { ...current, listing, withdraw: false, misses: 0, directory: { state: "announcing" } };
};

// The exchange with the directory: announce the card held, or withdraw it, when it is due; one at a time.
const talkerOf = (file: JsonFile<ListingFile>, deps: ListingDeps): (() => Promise<void>) => {
    const random = deps.random ?? Math.random;
    const talking = serialLock();
    // What a missed try leaves: the state the view shows (kept `off` for a withdraw), and when to try again.
    const missed = (
        current: ListingFile,
        outcome: { kind: "refused"; status: number; error: string } | { kind: "unreachable"; error: string },
        now: number,
    ): ListingFile => {
        const transient = outcome.kind === "unreachable" || outcome.status >= 500;
        const error = outcome.kind === "unreachable" ? `the platform could not be reached: ${outcome.error}` : outcome.error;
        return {
            ...current,
            directory: { state: current.listing.listed ? "failed" : "off", at: now, error: error.slice(0, 500) },
            nextAt: now + (transient ? backoffMs(current.misses) : REFUSED_RETRY_MS),
            misses: transient ? current.misses + 1 : 0,
        };
    };

    const announce = async (platform: DirectoryPlatform, card: S2sDirectoryCard): Promise<void> => {
        const identity = await deps.identity().document();
        const outcome = await platform.announce({ card, identity });
        const now = deps.now();
        await file.update((current) => {
            // Turned off, or signed again, while it was out: what came back is about a card no longer served.
            if (!current.listing.listed || current.card?.seq !== card.seq) {
                return current;
            }
            if (outcome.kind !== "ok") {
                return missed(current, outcome, now);
            }
            return {
                ...current,
                directory: { state: outcome.data.state, at: now },
                nextAt: now + ANNOUNCE_EVERY_MS - Math.floor(random() * ANNOUNCE_JITTER_MS),
                misses: 0,
            };
        });
        deps.changed?.();
    };

    const withdraw = async (platform: DirectoryPlatform): Promise<void> => {
        const outcome = await platform.withdraw();
        const now = deps.now();
        await file.update((current) => {
            // Listed again while it was out: the next announce supersedes it.
            if (current.listing.listed || !current.withdraw) {
                return current;
            }
            if (outcome.kind !== "ok") {
                return missed(current, outcome, now);
            }
            const { nextAt: _next, ...rest } = current;
            return { ...rest, withdraw: false, misses: 0, directory: { state: "off", at: now } };
        });
        deps.changed?.();
    };

    return async (): Promise<void> =>
        talking(async () => {
            const held = await file.read();
            const { platform } = deps;
            if (platform === undefined || (held.nextAt !== undefined && deps.now() < held.nextAt)) {
                return;
            }
            if (held.listing.listed && held.card !== null) {
                await announce(platform, held.card);
            } else if (!held.listing.listed && held.withdraw) {
                await withdraw(platform);
            }
        });
};

/** When a tick next has something to do with nobody asking, from the file as held; undefined while nothing is. */
export const listingDueAt = (held: Pick<ListingFile, "listing" | "card" | "withdraw" | "nextAt">, platform: boolean, now: number): number | undefined => {
    if (!platform || (!held.listing.listed && !held.withdraw)) {
        return undefined;
    }
    // A withdraw to send, or to try again.
    if (!held.listing.listed) {
        return held.nextAt ?? now;
    }
    // A listing whose card could not be signed tries again after the backoff's floor.
    if (held.card === null) {
        return now + BACKOFF_FLOOR_MS;
    }
    return Math.min(held.nextAt ?? now, held.card.validUntil - CARD_RENEW_BEFORE_MS);
};

// The one timer, set after every tick for whatever that tick left due; none at all while nothing is, or before `start`.
export const dueTimer = (dueAt: () => Promise<number | undefined>, fire: () => void, now: () => number) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let started = false;
    return {
        arm: async (): Promise<void> => {
            clearTimeout(timer);
            timer = undefined;
            const at = started ? await dueAt().catch(() => now() + BACKOFF_FLOOR_MS) : undefined;
            if (at !== undefined && started) {
                timer = setTimeout(fire, Math.min(TIMER_MAX_MS, Math.max(0, at - now())));
                timer.unref();
            }
        },
        start: (): void => {
            started = true;
        },
        stop: (): void => {
            started = false;
            clearTimeout(timer);
        },
    };
};

export const createListing = (deps: ListingDeps): S2sListingService => {
    const file = openListingFile(deps.path);
    // One signing at a time, so two callers never sign two cards with the same seq.
    const signing = serialLock();
    const talk = talkerOf(file, deps);
    const listeners = new Set<() => void>();
    const cardChanged = (): void => {
        for (const listener of listeners) {
            listener();
        }
    };

    const refresh = async (): Promise<ListingFile> =>
        signing(async () => {
            const held = await file.read();
            if (!held.listing.listed) {
                return held;
            }
            const identity = deps.identity();
            const doc = await identity.document();
            const basis = basisOf(doc);
            const now = deps.now();
            if (cardDue(held, basis, now) === undefined) {
                return held;
            }
            const keySet = await identity.current();
            let signed = false;
            const written = await file.update((current) => {
                if (!current.listing.listed) {
                    return current;
                }
                try {
                    const card = cardFor(current, doc, keySet, now);
                    // A new card is announced at once: the directory keeps the highest seq it was shown.
                    const { nextAt: _next, ...rest } = current;
                    signed = true;
                    return { ...rest, seq: card.seq, card, basis, misses: 0 };
                } catch (error) {
                    return {
                        ...current,
                        card: null,
                        directory: { state: "failed", at: now, error: `no card could be signed: ${errorMessage(error)}`.slice(0, 500) },
                    };
                }
            });
            if (signed) {
                cardChanged();
            }
            return written;
        });

    const dueAt = async (): Promise<number | undefined> => listingDueAt(await file.read(), deps.platform !== undefined, deps.now());
    const timer = dueTimer(dueAt, () => kick(), deps.now);

    const tick = async (): Promise<void> => {
        try {
            await refresh();
            await talk();
        } finally {
            await timer.arm();
        }
    };
    const kick = (): void => {
        void tick().catch((error: Error) => deps.logger.warn({ err: error }, "s2s directory: keeping the listing failed"));
    };

    const viewOf = (held: ListingFile): S2sListingView => {
        const directory = held.listing.listed && deps.platform === undefined ? { state: "no-platform" as const } : held.directory;
        // `personal` is always answered: its absence is how the editor knows a sandbox too old to keep it.
        return { listing: { ...held.listing, personal: held.listing.personal === true }, card: held.listing.listed ? held.card : null, directory };
    };

    return {
        view: async () => viewOf(await refresh()),
        put: async (listing) => {
            const now = deps.now();
            await file.update((current) => afterPut(current, listing, now));
            const view = viewOf(await refresh());
            cardChanged();
            return view;
        },
        card: async () => {
            const held = await refresh();
            return held.listing.listed && held.card !== null ? held.card : undefined;
        },
        tick,
        kick,
        dueAt,
        start: () => {
            timer.start();
            kick();
            return timer.stop;
        },
        onCardChanged: (listener) => {
            listeners.add(listener);
            return () => void listeners.delete(listener);
        },
    };
};
