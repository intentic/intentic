import { serialLock } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import { signListingStatement } from "@intentic/sandbox-contract/protocol/s2s/listing-statement";
import type { S2sKeySetV2 } from "@intentic/sandbox-contract/s2s";
import type { S2sDirectoryCard, SandboxIdentityV2 } from "@intentic/sandbox-contract/schemas/s2s";
import {
    listingPlatformOf,
    S2S_LISTING_STATEMENT_VALID_MAX_MS,
    type S2sListedOn,
    type S2sListingConsent,
    type S2sListingPlatforms,
} from "@intentic/sandbox-contract/schemas/s2s-listing";
import type { Logger } from "pino";
import { opt } from "../../opt.js";
import type { JsonFile } from "../../store/json-file.js";
import type { S2sIdentity } from "../identity/s2s-identity.js";
import {
    ANNOUNCE_EVERY_MS,
    ANNOUNCE_JITTER_MS,
    BACKOFF_FLOOR_MS,
    backoffMs,
    dueTimer,
    REFUSED_RETRY_MS,
    type S2sListingService,
} from "./directory-listing.js";
import type { ListedPlatform, PlatformOutcome } from "./directory-platform.js";
import { type ListedOnFile, type ListedOnRow, openListedOnFile } from "./listed-on-store.js";

// LISTED ON OTHER PLATFORMS BESIDES ITS HOME (sandbox-contract schemas/s2s-listing.ts). A person attaches this sandbox on
// another platform's editor by its address; that editor asks this daemon for a consent signed under its key, naming the
// person's own account there, and the platform pins its row to this sandbox's identity. This daemon then hands that
// platform's directory the same card the home listing serves (directory-listing.ts), with the identity document and no
// token, whenever the card changes and at least daily, while this sandbox is listed; and a signed `withdraw` when the
// listing goes off or a person removes the platform here. Nothing that platform signs is trusted, and it holds no secret
// of this sandbox's. Each platform keeps its own state, retries and backoff, on the home listing's cadence.

// How many platforms one sandbox may be listed on besides its home.
const LISTED_ON_MAX = 100;

export interface ListedOnDeps {
    readonly path: string;
    readonly identity: () => S2sIdentity;
    // The home listing: whether this sandbox is listed, and the card it serves, signed again first when due.
    readonly home: Pick<S2sListingService, "view">;
    // The home platform's api origin (listingPlatformOf of the platform URL), undefined with none: never listed on as another.
    readonly homePlatform: string | undefined;
    // This sandbox's row on its home platform (store/platform-row.ts), undefined before an announce named it.
    readonly platformRow: () => Promise<string | undefined>;
    // The directory of one platform, by its origin (directory-platform.ts listedDirectory).
    readonly directory: (platform: string) => ListedPlatform;
    // Why a host is no address this sandbox posts to (s2s-wiring.ts hostProblem), or undefined; none behind the
    // private-hosts switch.
    readonly hostProblem: (host: string) => string | undefined;
    readonly now: () => number;
    // In [0, 1): the jitter of the daily announce.
    readonly random?: () => number;
    readonly logger: Pick<Logger, "warn">;
    // Told when a platform's answer moved its state, which no person's change covers.
    readonly changed?: () => void;
}

export interface ListedOnRefusal {
    readonly refused: string;
    readonly status: 400 | 409;
}

export const isListedOnRefusal = <T extends object>(value: T | ListedOnRefusal): value is ListedOnRefusal => "refused" in value;

export interface S2sListedOnService {
    // The home platform's row, and every other platform with where this sandbox's card stands there.
    readonly view: () => Promise<S2sListingPlatforms>;
    // A person let `platform` list this sandbox under their `account` there: the consent its editor hands that platform,
    // and the platform added here (revived, when it was being withdrawn). The account is the asking session's, never one
    // a request names.
    readonly add: (platform: string, account: string) => Promise<S2sListingConsent | ListedOnRefusal>;
    // A person removed the platform by its origin's host: its card is withdrawn there and it is gone once that lands, or at
    // once when none was ever sent. Undefined for a host this sandbox is not listed on.
    readonly remove: (host: string) => Promise<S2sListingPlatforms | undefined>;
    // Announces or withdraws whatever is due on every platform: what the timer runs.
    readonly tick: () => Promise<void>;
    // A tick started and not waited for, its failure logged: after a person's change, a new card, and on the timer.
    readonly kick: () => void;
    // When a tick next has something to do with nobody asking, or undefined while nothing is (no platforms, or none with a
    // card to keep up or to drop).
    readonly dueAt: () => Promise<number | undefined>;
    // Ticks now, then again whenever the last tick left something due; answers the stop.
    readonly start: () => () => void;
}

// What the home listing serves, as each tick reads it.
interface Served {
    readonly listed: boolean;
    // Null while listed means no card could be signed: nothing is announced until one is.
    readonly card: S2sDirectoryCard | null;
}

type Work = { readonly kind: "announce"; readonly card: S2sDirectoryCard } | { readonly kind: "withdraw" };

const hostOf = (platform: string): string => new URL(platform).host;

// The answer's fields dropped: what a row is once its state moved without a platform's word.
const bare = (row: ListedOnRow): ListedOnRow => {
    const { at: _at, error: _error, nextAt: _next, ...rest } = row;
    return { ...rest, misses: 0 };
};

// A row's state as the listing now stands: off while it is not listed (a card still held there is withdrawn at once), and
// announcing again once it is listed after being off. A withdrawing row stays so until its withdraw lands.
const reconciled = (row: ListedOnRow, listed: boolean): ListedOnRow => {
    if (row.state === "withdrawing" || (row.state === "off") === !listed) {
        return row;
    }
    return { ...bare(row), state: listed ? "announcing" : "off" };
};

// Whether a row has anything to keep up: a card to announce, or one to drop.
const pending = (row: ListedOnRow): boolean => row.state !== "off" || row.holds;

const isDue = (row: ListedOnRow, now: number): boolean => row.nextAt === undefined || now >= row.nextAt;

/** What a row needs now, given what the home serves: an announce of this card (a new one at once), a withdraw, or nothing. */
const workOf = (row: ListedOnRow, served: Served, now: number): Work | undefined => {
    if (row.state === "withdrawing" || !served.listed) {
        return row.holds && isDue(row, now) ? { kind: "withdraw" } : undefined;
    }
    if (served.card === null) {
        return undefined;
    }
    return row.seq !== served.card.seq || isDue(row, now) ? { kind: "announce", card: served.card } : undefined;
};

/** When a tick next has work with nobody asking, from the rows as held; undefined while none has any. */
const listedOnDueAt = (file: ListedOnFile, now: number): number | undefined => {
    const due = file.platforms.filter(pending).map((row) => row.nextAt ?? now);
    return due.length === 0 ? undefined : Math.min(...due);
};

// The view's state: `off` while not listed and `announcing` once listed until it is, whatever the row last heard, which
// a tick catches up with.
const viewOf = (row: ListedOnRow, listed: boolean): S2sListedOn => {
    const now = reconciled(row, listed);
    const kept = now === row;
    return {
        platform: row.platform,
        addedAt: row.addedAt,
        state: now.state,
        ...opt("at", kept ? row.at : undefined),
        ...opt("error", kept ? row.error : undefined),
    };
};

type Outcome = PlatformOutcome<unknown>;

// What a missed try leaves: its words, and when to try again (a minute doubling to an hour while unreachable or failing on
// its side, six hours on a refusal).
const missed = (row: ListedOnRow, outcome: Exclude<Outcome, { kind: "ok" }>, now: number, state: ListedOnRow["state"]): ListedOnRow => {
    const transient = outcome.kind === "unreachable" || outcome.status >= 500;
    const host = hostOf(row.platform);
    const error = outcome.kind === "unreachable" ? `${host} could not be reached: ${outcome.error}` : outcome.error;
    return {
        ...row,
        state,
        at: now,
        error: error.slice(0, 500),
        nextAt: now + (transient ? backoffMs(row.misses) : REFUSED_RETRY_MS),
        misses: transient ? row.misses + 1 : 0,
    };
};

// A 404 from either listed route: that platform holds no row pinned to this identity.
const unpinned = (outcome: Outcome): boolean => outcome.kind === "refused" && outcome.status === 404;

const announced = (row: ListedOnRow, outcome: PlatformOutcome<{ readonly state: "listed" | "hidden" }>, now: number, random: () => number): ListedOnRow => {
    if (outcome.kind === "ok") {
        const { error: _error, ...rest } = row;
        return { ...rest, state: outcome.data.state, at: now, nextAt: now + ANNOUNCE_EVERY_MS - Math.floor(random() * ANNOUNCE_JITTER_MS), misses: 0 };
    }
    if (unpinned(outcome) && row.consentAt !== undefined && now < row.consentAt + S2S_LISTING_STATEMENT_VALID_MAX_MS) {
        // Its editor is still handing that platform the consent: asked again as soon as an unreachable one would be.
        const { error: _error, ...rest } = row;
        return { ...rest, state: "announcing", holds: false, nextAt: now + backoffMs(row.misses), misses: row.misses + 1 };
    }
    if (unpinned(outcome)) {
        const error = `${hostOf(row.platform)} holds no sandbox pinned to this identity: attach it there again`;
        return { ...row, state: "failed", at: now, error, holds: false, nextAt: now + REFUSED_RETRY_MS, misses: 0 };
    }
    return missed(row, outcome, now, "failed");
};

// A withdraw heard (or a 404: nothing is held there): a removed platform is gone, any other holds nothing any more.
const withdrawn = (row: ListedOnRow, outcome: Outcome, now: number): ListedOnRow | undefined => {
    if (outcome.kind === "ok" || unpinned(outcome)) {
        if (row.state === "withdrawing") {
            return undefined;
        }
        return row.state === "off" ? { ...bare(row), holds: false, at: now } : { ...row, holds: false };
    }
    return missed(row, outcome, now, row.state === "withdrawing" ? "withdrawing" : "off");
};

// Every row changed (or dropped, for undefined); the file itself when none was, so nothing is written.
const mapped = (file: ListedOnFile, change: (row: ListedOnRow) => ListedOnRow | undefined): ListedOnFile => {
    const platforms = file.platforms.flatMap((row) => {
        const next = change(row);
        return next === undefined ? [] : [next];
    });
    return platforms.length === file.platforms.length && platforms.every((row, at) => row === file.platforms[at]) ? file : { platforms };
};

const replaced = (file: ListedOnFile, platform: string, change: (row: ListedOnRow) => ListedOnRow | undefined): ListedOnFile =>
    mapped(file, (row) => (row.platform === platform ? change(row) : row));

// Every row whose work could not be done for a reason of this sandbox's own (no card signed, the identity unreadable)
// tried again after the backoff's floor, so a timer never fires at once again for it.
const paused = (file: ListedOnFile, which: (row: ListedOnRow) => boolean, now: number): ListedOnFile =>
    mapped(file, (row) => (pending(row) && which(row) && isDue(row, now) ? { ...row, nextAt: now + BACKOFF_FLOOR_MS } : row));

// The exchange with every platform: announce the card held, or withdraw it, where due; one tick at a time.
const talkerOf = (file: JsonFile<ListedOnFile>, deps: ListedOnDeps): (() => Promise<void>) => {
    const random = deps.random ?? Math.random;
    const talking = serialLock();

    const announce = async (row: ListedOnRow, card: S2sDirectoryCard, identity: SandboxIdentityV2): Promise<void> => {
        // Marked first: an announce that times out may still have landed, so a removal withdraws it.
        await file.update((current) => replaced(current, row.platform, (held) => ({ ...held, seq: card.seq, holds: true })));
        const outcome = await deps.directory(row.platform).announce({ card, identity });
        const now = deps.now();
        await file.update((current) =>
            // Removed, or another card sent, while it was out: what came back is about a card it no longer wants there.
            replaced(current, row.platform, (held) => (held.state === "withdrawing" || held.seq !== card.seq ? held : announced(held, outcome, now, random))),
        );
    };

    const withdraw = async (row: ListedOnRow, identity: SandboxIdentityV2, keySet: S2sKeySetV2): Promise<void> => {
        const now = deps.now();
        const statement = signListingStatement(
            { act: "withdraw", sandbox: identity.sandbox, platform: row.platform, issuedAt: now, validUntil: now + S2S_LISTING_STATEMENT_VALID_MAX_MS },
            keySet,
        );
        const outcome = await deps.directory(row.platform).withdraw({ identity, statement });
        const heard = deps.now();
        await file.update((current) => replaced(current, row.platform, (held) => withdrawn(held, outcome, heard)));
    };

    return async (): Promise<void> =>
        talking(async () => {
            const now = deps.now();
            if ((await file.read()).platforms.length === 0) {
                return;
            }
            let served: Served;
            try {
                const view = await deps.home.view();
                served = { listed: view.listing.listed, card: view.card };
            } catch (error) {
                deps.logger.warn({ err: error }, "s2s directory: the listing could not be read for the other platforms");
                await file.update((current) => paused(current, () => true, now));
                return;
            }
            // A removed platform that holds nothing has nothing left to hear: gone (removal drops one at once; this is the guard).
            const rows = (await file.update((current) => mapped(current, (row) => (row.state === "withdrawing" && !row.holds ? undefined : reconciled(row, served.listed))))).platforms;
            if (served.listed && served.card === null) {
                await file.update((current) => paused(current, (row) => row.state !== "withdrawing", now));
            }
            const due = rows.flatMap((row) => {
                const work = workOf(row, served, now);
                return work === undefined ? [] : [{ row, work }];
            });
            if (due.length === 0) {
                return;
            }
            try {
                const identity = deps.identity();
                const keySet = await identity.current();
                const doc = await identity.document();
                await Promise.all(
                    due.map(async ({ row, work }) => (work.kind === "announce" ? announce(row, work.card, doc) : withdraw(row, doc, keySet))),
                );
            } catch (error) {
                deps.logger.warn({ err: error }, "s2s directory: keeping the listing on the other platforms failed");
                const platforms = new Set(due.map(({ row }) => row.platform));
                await file.update((current) => paused(current, (row) => platforms.has(row.platform), now));
            } finally {
                deps.changed?.();
            }
        });
};

// The consent for one platform, signed under the current key: refused for the home platform, for one this sandbox could
// not post to, and while it has no s2s/2 identity to sign with.
const consentFor = async (deps: ListedOnDeps, platform: string, account: string): Promise<S2sListingConsent | ListedOnRefusal> => {
    const origin = listingPlatformOf(platform);
    if (origin === undefined || origin !== platform) {
        return { refused: "that is no platform: name its api by its https origin, with no path", status: 400 };
    }
    const host = hostOf(origin);
    if (origin === deps.homePlatform) {
        return { refused: `${host} is this sandbox's home platform, which lists it through its own connect token: no consent is needed there`, status: 409 };
    }
    const problem = deps.hostProblem(host);
    if (problem !== undefined) {
        return { refused: `${host} is no platform this sandbox can be listed on: ${problem}`, status: 400 };
    }
    let keySet: S2sKeySetV2;
    let identity: SandboxIdentityV2;
    try {
        keySet = await deps.identity().current();
        identity = await deps.identity().document();
    } catch (error) {
        return { refused: `this sandbox has no s2s/2 identity yet: ${errorMessage(error)}`, status: 409 };
    }
    if (identity.fingerprint !== keySet.fingerprint) {
        return { refused: "this sandbox's key changed while the consent was being signed: ask again", status: 409 };
    }
    const now = deps.now();
    try {
        const consent = signListingStatement(
            { act: "consent", sandbox: identity.sandbox, platform: origin, account, issuedAt: now, validUntil: now + S2S_LISTING_STATEMENT_VALID_MAX_MS },
            keySet,
        );
        return { identity, consent };
    } catch (error) {
        return { refused: errorMessage(error), status: 400 };
    }
};

// The consent, and the platform added (or revived, when it was being withdrawn). One already listed on keeps its state and
// is asked again at once: a person attaching it there again (after removing it there) is pinning it anew.
const addPlatform = async (deps: ListedOnDeps, file: JsonFile<ListedOnFile>, platform: string, account: string): Promise<S2sListingConsent | ListedOnRefusal> => {
    const answer = await consentFor(deps, platform, account);
    if (isListedOnRefusal(answer)) {
        return answer;
    }
    const { listed } = (await deps.home.view()).listing;
    const now = deps.now();
    const fresh = { platform: answer.consent.platform, consentAt: now, state: listed ? ("announcing" as const) : ("off" as const), misses: 0 };
    let full = false;
    await file.update((current) => {
        const held = current.platforms.find((row) => row.platform === fresh.platform);
        if (held === undefined) {
            full = current.platforms.length >= LISTED_ON_MAX;
            return full ? current : { platforms: [...current.platforms, { ...fresh, addedAt: now, holds: false }] };
        }
        // Asked again while it is being withdrawn: kept, its card (if one is still held there) the next tick's to keep up.
        if (held.state === "withdrawing") {
            return replaced(current, fresh.platform, (row) => ({ ...fresh, addedAt: row.addedAt, holds: row.holds, ...opt("seq", row.seq) }));
        }
        return replaced(current, fresh.platform, (row) => {
            const { nextAt: _next, ...rest } = row;
            return { ...rest, consentAt: now, misses: 0 };
        });
    });
    return full ? { refused: `this sandbox is listed on ${LISTED_ON_MAX} other platforms already: remove one first`, status: 409 } : answer;
};

// A platform removed by its origin's host: gone at once when no card was ever sent there, else withdrawing until its
// withdraw lands. False for a host this sandbox is not listed on.
const removePlatform = async (file: JsonFile<ListedOnFile>, host: string): Promise<boolean> => {
    const wanted = host.trim().toLowerCase();
    let found = false;
    await file.update((current) => {
        const row = current.platforms.find((held) => hostOf(held.platform) === wanted);
        if (row === undefined) {
            return current;
        }
        found = true;
        if (!row.holds) {
            return { platforms: current.platforms.filter((held) => held !== row) };
        }
        return row.state === "withdrawing" ? current : replaced(current, row.platform, (held) => ({ ...bare(held), state: "withdrawing" }));
    });
    return found;
};

/** The platforms this sandbox is listed on besides its home, and the card kept up with each. */
export const createListedOn = (deps: ListedOnDeps): S2sListedOnService => {
    const file = openListedOnFile(deps.path);
    const talk = talkerOf(file, deps);
    const dueAt = async (): Promise<number | undefined> => listedOnDueAt(await file.read(), deps.now());
    const timer = dueTimer(dueAt, () => kick(), deps.now);

    const tick = async (): Promise<void> => {
        try {
            await talk();
        } finally {
            await timer.arm();
        }
    };
    const kick = (): void => {
        void tick().catch((error: Error) => deps.logger.warn({ err: error }, "s2s directory: keeping the listing on the other platforms failed"));
    };

    const view = async (): Promise<S2sListingPlatforms> => {
        const [held, home, platformId] = await Promise.all([file.read(), deps.home.view(), deps.platformRow()]);
        return { home: { ...opt("platformId", platformId) }, platforms: held.platforms.map((row) => viewOf(row, home.listing.listed)) };
    };

    return {
        view,
        add: async (platform, account) => addPlatform(deps, file, platform, account),
        remove: async (host) => ((await removePlatform(file, host)) ? view() : undefined),
        tick,
        kick,
        dueAt,
        start: () => {
            timer.start();
            kick();
            return timer.stop;
        },
    };
};
