import type { SandboxSummary } from "@intentic/api-contract";
import {
    listingPlatformOf,
    type S2sListedOn,
    type S2sListingConsent,
    type S2sListingPlatforms,
} from "@intentic/sandbox-contract/schemas/s2s-listing";
import type { NoticeModel, Tone } from "@intentic/ui";
import { noticeFrom, noticeOf } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { ORPCError } from "@orpc/client";
import { computed, hasInjectionContext, inject, type InjectionKey, type MaybeRefOrGetter, toValue, watch } from "vue";
import { environment } from "../../app/environments/environment";
import { floorUnlessPushed } from "../../client/sandbox/daemon/runtimePushes";
import { SandboxHttpError } from "../../client/sandbox/sandboxHttpError";
import { supportsRoute, supportsRouteAt } from "../../client/sandbox/useDaemonRoutes";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { useSandboxQuery } from "../../client/sandbox/useSandboxQuery";
import { S2S_LISTED_ON } from "../../lib/queryKeys";
import { queryClient } from "../../lib/queryPersistence";
import { useListing } from "./directory";
import { listingApiAt, useMessagesApi } from "./messagesApi";

// LISTED ON OTHER PLATFORMS (contract: schemas/s2s-listing.ts). A sandbox lists through its home platform's token; on any
// other platform it is listed by its own signed word. This editor asks the sandbox, under the reader's session there, for
// a consent naming this editor's platform, and hands it to the platform (`sandbox.pinIdentity`), which pins the row to
// the sandbox's key and from then on takes its directory card with no token. Done once by itself as an address the
// attach lane probed gets in (features/setup/add/useAddAttach.ts), and by a press in Settings ▸ Messages ▸ Directory
// (ListedOnRows.vue), which also lists the other platforms it is listed on and removes one.

const LIST_HERE = `POST /s2s/me/listing/platforms`;

/** Whether the daemon keeps a list of other platforms: an older one leaves the rows out. */
export const listedOnServed = (): boolean => supportsRoute(`GET /s2s/me/listing/platforms`);
/** Whether the daemon signs a consent to be listed here: an older one offers no press. */
export const listHereServed = (): boolean => supportsRoute(LIST_HERE);

/** This editor's platform as a listing names it (its api's https origin), or undefined where it cannot list (plain http). */
export const thisPlatform = (): string | undefined => listingPlatformOf(environment.api.url);

/** A platform as the page names it: its api's host, a leading `api.` dropped (`https://api.intentic.dev` → intentic.dev). */
export const platformName = (platform: string): string => {
    const { host } = new URL(platform);
    return host.startsWith(`api.`) ? host.slice(`api.`.length) : host;
};

/** The `{host}` a platform is removed by. */
export const platformHost = (platform: string): string => new URL(platform).host;

/** The calls listing a sandbox here makes: three on the sandbox, under the reader's session there, and the pin here. */
export interface ListHereSeam {
    readonly platforms: () => Promise<S2sListingPlatforms>;
    readonly consent: (platform: string) => Promise<S2sListingConsent>;
    readonly remove: (host: string) => Promise<S2sListingPlatforms>;
    readonly pin: (input: { readonly sandboxId: string } & S2sListingConsent) => Promise<SandboxSummary>;
}

/** What a try at listing a sandbox here came to; never a throw, so a refusal is said where it was asked. */
export type ListHereOutcome =
    | { readonly kind: `pinned`; readonly row: SandboxSummary }
    /** This platform is its home, which lists it through its token: nothing to do. */
    | { readonly kind: `home` }
    /** This editor's api is no https origin, which no consent can name. */
    | { readonly kind: `no-platform` }
    | { readonly kind: `daemon-too-old` }
    | { readonly kind: `platform-too-old` }
    | { readonly kind: `refused`; readonly error: unknown };

/**
 * Lists sandbox `sandboxId` (its row here) on `platform`, this editor's: reads where it is listed, stops at its home, asks it
 * for a consent and hands that to the platform. A daemon without the list answers 404 to the read; a platform without
 * the pin answers 404 to it. A consent the platform did not take is withdrawn again, unless the platform was already on
 * the sandbox's list before, since the sandbox would otherwise keep announcing to a row that refuses it.
 */
export const listHere = async (sandboxId: string, platform: string | undefined, seam: ListHereSeam): Promise<ListHereOutcome> => {
    if (platform === undefined) {
        return { kind: `no-platform` };
    }
    let before: S2sListingPlatforms;
    try {
        before = await seam.platforms();
    } catch (error) {
        return error instanceof SandboxHttpError && error.status === 404 ? { kind: `daemon-too-old` } : { kind: `refused`, error };
    }
    if (before.home.platformId === sandboxId) {
        return { kind: `home` };
    }
    let asked: S2sListingConsent;
    try {
        asked = await seam.consent(platform);
    } catch (error) {
        return { kind: `refused`, error };
    }
    try {
        return { kind: `pinned`, row: await seam.pin({ sandboxId, identity: asked.identity, consent: asked.consent }) };
    } catch (error) {
        if (!before.platforms.some((entry) => entry.platform === platform)) {
            try {
                await seam.remove(platformHost(platform));
            } catch (undo) {
                console.warn(`The consent ${platform} did not take stays on the sandbox's list`, undo);
            }
        }
        return error instanceof ORPCError && error.status === 404 ? { kind: `platform-too-old` } : { kind: `refused`, error };
    }
};

/** What the page says of an outcome; nothing for one that listed it, or found nothing to do. */
export const listHereNotice = (outcome: ListHereOutcome, platform: string): NoticeModel | undefined => {
    const name = platformName(platform);
    switch (outcome.kind) {
        case `pinned`:
        case `home`:
            return undefined;
        case `no-platform`:
            return noticeOf(t(`sandbox.messages.listing.platforms.noPlatform`), { tone: `warning` });
        case `daemon-too-old`:
            return noticeOf(t(`sandbox.messages.listing.platforms.daemonTooOld`), { tone: `warning` });
        case `platform-too-old`:
            return noticeOf(t(`sandbox.messages.listing.platforms.platformTooOld`, { platform: name }), { tone: `warning` });
        case `refused`:
            return noticeFrom(outcome.error, t(`sandbox.messages.listing.platforms.listHereFailed`, { platform: name }));
    }
};

// The platform's pin: useSandbox's, which lands the row it answers on the sandbox list. Injected through PIN_IDENTITY so
// a suite hands the press its fake.
const pinHere: ListHereSeam["pin"] = (input) => useSandbox().pinIdentity(input);
export const PIN_IDENTITY: InjectionKey<ListHereSeam["pin"]> = Symbol.for(`intentic.listing.pin-identity`);
export const usePinIdentity = (): ListHereSeam["pin"] => (hasInjectionContext() ? inject(PIN_IDENTITY, pinHere) : pinHere);

/**
 * Lists a sandbox just attached in this platform's directory too, where its home is elsewhere: what the attach lane runs
 * once, not awaited. It never throws, and what it came to is shown nowhere: the Directory's press says it whenever asked.
 */
export const listHereQuietly = async (sandboxId: string): Promise<ListHereOutcome> => {
    if (!supportsRouteAt(sandboxId, LIST_HERE)) {
        return { kind: `daemon-too-old` };
    }
    const { listingPlatforms, listingConsent, removeListingPlatform } = listingApiAt(sandboxId);
    const outcome = await listHere(sandboxId, thisPlatform(), {
        platforms: listingPlatforms,
        consent: listingConsent,
        remove: removeListingPlatform,
        pin: pinHere,
    });
    if (outcome.kind === `refused`) {
        console.warn(`Could not list the sandbox just attached in this platform's directory`, outcome.error);
    }
    void queryClient.invalidateQueries({ queryKey: S2S_LISTED_ON.ofSandbox(sandboxId) });
    return outcome;
};

const WITHDRAW = `DELETE /s2s/me/listing/platforms/{host}`;
// A disconnect waits this long for the sandbox, then goes on without it: one that does not answer must not hold its row.
const WITHDRAW_WAIT_MS = 5000;

/**
 * Takes this platform off the list of a sandbox being disconnected here, the undoing of `listHereQuietly`, so it stops
 * announcing its card to a row that is about to go. Best effort, and never throws: a sandbox that does not answer, or
 * is too old to list, is disconnected all the same, and its own Settings ▸ Messages ▸ Directory still removes the platform.
 */
export const withdrawHereQuietly = async (sandboxId: string): Promise<void> => {
    const platform = thisPlatform();
    if (platform === undefined || !supportsRouteAt(sandboxId, WITHDRAW)) {
        return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, WITHDRAW_WAIT_MS);
    });
    try {
        await Promise.race([listingApiAt(sandboxId).removeListingPlatform(platformHost(platform)), waited]);
    } catch (error) {
        console.warn(`The sandbox being disconnected still lists this platform`, error);
    } finally {
        clearTimeout(timer);
    }
};

// While a platform has not answered yet, or is still dropping the card, the list is read again when the daemon pushes
// `directory`, or this often from one that does not push it.
const MOVING_REFRESH_MS = 5000;
const MOVING: ReadonlySet<S2sListedOn[`state`]> = new Set([`announcing`, `withdrawing`]);

/** The other platforms the active sandbox is listed on, a maintainer's read. The card goes to each of them with the
 *  Directory switch, so every move of the home listing (listed or not, announcing, answered) reads them again. */
export const useListedOn = (enabled: MaybeRefOrGetter<boolean>) => {
    const api = useMessagesApi();
    const { query } = useSandboxQuery({
        queryKey: S2S_LISTED_ON.of(),
        queryFn: () => api.listingPlatforms(),
        enabled: computed(() => toValue(enabled) && listedOnServed()),
        // allow(product-polling): only for a daemon that does not push `directory` (floorUnlessPushed), and only while a platform's answer is out
        refetchInterval: (read) => (read.state.data?.platforms.some((entry) => MOVING.has(entry.state)) === true ? floorUnlessPushed(`directory`, MOVING_REFRESH_MS) : false),
    });
    const { view: home } = useListing(enabled);
    watch(
        () => `${String(home.value?.listing.listed)} ${home.value?.directory.state}`,
        () => void queryClient.invalidateQueries({ queryKey: S2S_LISTED_ON.of() }),
    );
    return { view: computed(() => query.data.value) };
};

/** One platform's state as a badge, and what went wrong there; `off` (the switch is off) draws none. */
export interface ListedOnWords {
    readonly badge?: { readonly label: string; readonly tone: Tone };
    readonly problem?: string;
}

export const listedOnWords = ({ state, error }: Pick<S2sListedOn, `state` | `error`>): ListedOnWords => {
    switch (state) {
        case `off`:
            return {};
        case `announcing`:
            return { badge: { label: t(`sandbox.messages.listing.state.announcing`), tone: `info` } };
        case `listed`:
            return { badge: { label: t(`sandbox.messages.listing.state.listed`), tone: `success` } };
        case `hidden`:
            return { badge: { label: t(`sandbox.messages.listing.state.hidden`), tone: `warning` } };
        case `failed`:
            return {
                badge: { label: t(`sandbox.messages.listing.state.failed`), tone: `danger` },
                problem: error ?? t(`sandbox.messages.listing.state.noReason`),
            };
        case `withdrawing`:
            return { badge: { label: t(`sandbox.messages.listing.platforms.withdrawing`), tone: `neutral` } };
    }
};
