import type { PreparingUpdate } from "@intentic/sandbox-contract/schemas/system";

// THE NEXT UPDATE'S DOWNLOAD, AS THE UPDATE CARD FOLLOWS IT. The machine that runs a sandbox downloads its next update
// by itself (the machine agent's timer, `ic sandbox prepare --auto`), and the editor asks for that same download as soon
// as an update is on offer (backgroundDownload.ts). While one runs, `ic` keeps a marker on /history with its step and how far the pull has
// got (`info.preparing`), and the card draws that in place of its buttons. Pure, so each rule is checked without a card.

/** How often the card re-reads `system.info` while a download is running: often enough that the bar moves. */
export const DOWNLOAD_POLL_MS = 3_000;
/**
 * How often while an update is on offer but not downloaded: enough to notice the machine's own timer start one. Only
 * where the daemon does not push the `update-download` domain, which says so as it happens.
 */
export const OFFER_POLL_MS = 30_000;
/** The same release's download is asked for at most once in this long, per sandbox, by every window of this browser. */
export const START_AGAIN_MS = 30 * 60_000;

/** What the sandbox says of itself that decides whether its next update is on offer, and who swaps it in. */
export interface OfferFacts {
    readonly updateAvailable: boolean;
    /** An image built on the machine runs, which only its own rebuild replaces. */
    readonly localImage: boolean;
    /** The downloaded build's pre-flight: false when it refuses this sandbox's files. */
    readonly planOk: boolean | undefined;
    readonly hosted: boolean;
    /** Compose owns the container, or likely does (composeOffer.ts). */
    readonly compose: boolean;
}

export interface UpdateOffer {
    /** On offer from the update card right now. */
    readonly offering: boolean;
    /** Downloaded, but its pre-flight refuses this sandbox's files: not offered, and the card says why. */
    readonly planRefused: boolean;
    /** `ic` swaps it, so the previous version stays parked and the machine downloads it in the background. */
    readonly throughIc: boolean;
}

/** One rule for the card and the runner that asks for the download. */
export const updateOffer = ({ updateAvailable, localImage, planOk, hosted, compose }: OfferFacts): UpdateOffer => {
    const planRefused = updateAvailable && planOk === false && !localImage;
    return { offering: updateAvailable && !localImage && !planRefused, planRefused, throughIc: !hosted && !compose };
};

/** The release on offer and the sandbox it is for, while its machine should be downloading it; undefined otherwise. */
export interface DownloadWanted {
    readonly slug: string;
    readonly version: string;
}

/** Wanted while on offer through `ic`, not yet downloaded, and not already being downloaded. */
export const downloadWanted = (
    offer: UpdateOffer,
    { staged, preparing, slug, latest }: { staged: boolean; preparing: PreparingUpdate | undefined; slug: string | undefined; latest: string | undefined },
): DownloadWanted | undefined =>
    offer.offering && offer.throughIc && !staged && preparing === undefined && slug !== undefined && latest !== undefined ? { slug, version: latest } : undefined;

export interface DownloadState {
    /** An update is on offer from this card, to a sandbox whose own machine downloads it (not hosted, not deployed). */
    readonly offered: boolean;
    /** It is already downloaded, so what is left is the restart. */
    readonly staged: boolean;
    /** The machine's word on a download running now; absent when none is, or it stopped saying so. */
    readonly preparing: PreparingUpdate | undefined;
    /** The request for the download is still out, and the machine has not started saying how far it got. */
    readonly starting: boolean;
}

/** Whether a download is running, as far as the card can tell: said by the machine, or just asked for. */
export const downloading = ({ offered, staged, preparing, starting }: DownloadState): boolean => offered && !staged && (preparing !== undefined || starting);

/**
 * How often the card re-reads, or false when nothing on it can change by itself. Where the daemon pushes what the machine
 * says of the update (`pushed`: the `update-download` domain), every window hears a download start, move to its next step
 * and end as it happens, so the card re-reads on a timer only for the bar's percent within a pull.
 */
export const downloadPollMs = (state: DownloadState, pushed: boolean): number | false => {
    if (!state.offered || state.staged) {
        return false;
    }
    if (pushed) {
        return downloading(state) && downloadPercent(state.preparing) !== undefined ? DOWNLOAD_POLL_MS : false;
    }
    return downloading(state) ? DOWNLOAD_POLL_MS : OFFER_POLL_MS;
};

/** Whether this release's download may be asked for again, given when it last was (in this browser). */
export const mayStart = (lastAsked: number | undefined, now: number): boolean => lastAsked === undefined || now - lastAsked >= START_AGAIN_MS;

/** The step a download is on, in the card's words; a step a newer `ic` names reads as the download itself. */
export type DownloadStep = `starting` | `download` | `build` | `check`;
export const downloadStep = (preparing: PreparingUpdate | undefined): DownloadStep => {
    if (preparing === undefined) {
        return `starting`;
    }
    return preparing.phase === `build` || preparing.phase === `check` ? preparing.phase : `download`;
};

/** A percent only while pulling and only when the machine measured one: every other step is a bar without an end. */
export const downloadPercent = (preparing: PreparingUpdate | undefined): number | undefined =>
    preparing !== undefined && downloadStep(preparing) === `download` && preparing.percent !== undefined ? Math.round(preparing.percent) : undefined;
