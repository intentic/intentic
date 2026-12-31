import type { AutoUpdate } from "@intentic/sandbox-contract/schemas/updates";
import type { IconName } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import { formatUntil } from "@intentic/ui/time";
import { formatDuration } from "@intentic/ui/format";
import { type HoldLine, holdLine } from "../../../../models/sandbox/quiet/holdLines";

// WHAT AN UPDATE THAT TAKES ITSELF SAYS. The daemon decides the moment (system/updates/auto-update.ts) and says where it
// stands on /info: waiting and on what, counting down, handing itself to the machine. This turns that into the card's
// and the lane's words, and decides which of the owner's three answers apply (not today, not now, resume). Pure, so every
// sentence and every rule is checked without mounting anything (autoUpdate.test.ts).
//
// The tone throughout is a promise kept rather than a warning: what will happen, when, and what it will not interrupt.
// A list of who it is waiting for reads as consideration ("LEDGERLY is working"), never as blame.

/** "1:30", "0:07": what is left of a countdown, never below zero. */
// Rounded up: a countdown that reads "0:00" has run out, not got under a second left.
export const countdownClock = (startsAt: number, now: number): string => formatDuration(Math.max(0, Math.ceil((startsAt - now) / 1000)));

/**
 * "Not today", as a moment: the next 04:00 on the reader's own clock that is at least four hours off. Overnight is
 * when a quiet moment is likeliest, so "not today" still lets it happen tonight; pressed after midnight, it means the
 * night after, since the reader is plainly still at it.
 */
export const notTodayUntil = (now: number): number => {
    const at = new Date(now);
    at.setHours(4, 0, 0, 0);
    while (at.getTime() - now < 4 * 60 * 60_000) {
        at.setDate(at.getDate() + 1);
    }
    return at.getTime();
};

/** "Not now", from the countdown: an hour, long enough to finish a thought, short enough not to forget it. */
export const NOT_NOW_MS = 60 * 60_000;

/** The owner's answers that apply right now, as the card draws them. */
export type AutoUpdateAnswer = `not-today` | `not-now` | `resume`;

export interface AutoUpdateStatus {
    readonly tone: `info` | `progress` | `paused` | `consent`;
    readonly icon: IconName;
    readonly spin: boolean;
    readonly title: string;
    readonly detail: string | undefined;
    /** What it waits on, one line each, the longest-lasting first; never the pause or the consent the title already says. */
    readonly lines: readonly HoldLine[];
    /** The last try's words, while that is still the news. */
    readonly failure: string | undefined;
    readonly answer: AutoUpdateAnswer | undefined;
}

export interface StatusFacts {
    readonly auto: AutoUpdate | undefined;
    /** An update is on offer but still downloading: the card says it will install itself once it is in. */
    readonly downloading: boolean;
    /** This reader's own name and email, so a hold on the person at the editor reads "you". */
    readonly me: readonly string[];
    readonly now: number;
}

// (2026-12-31) What it does to what runs here. A switch ends the daemon alone, for some seconds; a restart brings what
// earlier switches left for one and changes no version. Everything else, and every older sandbox, makes a new container.
interface WayWords {
    readonly quiet: () => string;
    readonly counting: () => string;
    readonly noticed: (version: string | undefined) => string;
    readonly updating: () => string;
}

const REPLACE: WayWords = {
    quiet: () => t(`sandbox.autoUpdate.quietMomentDetail`),
    counting: () => t(`sandbox.autoUpdate.countdownDetail`),
    noticed: (version) => (version === undefined ? t(`sandbox.autoUpdate.countdownNoticeUnnamed`) : t(`sandbox.autoUpdate.countdownNotice`, { version })),
    updating: () => t(`sandbox.autoUpdate.updatingDetail`),
};
const SWITCH: WayWords = {
    quiet: () => t(`sandbox.autoUpdate.switchQuietDetail`),
    counting: () => t(`sandbox.autoUpdate.switchCountdownDetail`),
    noticed: (version) => (version === undefined ? t(`sandbox.autoUpdate.switchCountdownDetail`) : t(`sandbox.autoUpdate.switchCountdownNotice`, { version })),
    updating: () => t(`sandbox.autoUpdate.switchUpdatingDetail`),
};
const RESTART: WayWords = {
    quiet: () => t(`sandbox.autoUpdate.quietMomentDetail`),
    counting: () => t(`sandbox.autoUpdate.restartCountdownDetail`),
    noticed: () => t(`sandbox.autoUpdate.restartCountdownDetail`),
    updating: () => t(`sandbox.autoUpdate.restartUpdatingDetail`),
};
const wordsOf = ({ way }: AutoUpdate): WayWords => (way === `switch` ? SWITCH : way === `restart` ? RESTART : REPLACE);

const countdownTitle = ({ way }: AutoUpdate, startsAt: number, now: number): string => {
    const time = countdownClock(startsAt, now);
    return way === `restart` ? t(`sandbox.autoUpdate.restartCountdownTitle`, { time }) : t(`sandbox.autoUpdate.countdownTitle`, { time });
};

const updatingTitle = ({ way, version }: AutoUpdate): string => {
    if (way === `restart`) {
        return t(`sandbox.autoUpdate.restartUpdatingTitle`);
    }
    return version === undefined ? t(`sandbox.autoUpdate.updatingTitleUnnamed`) : t(`sandbox.autoUpdate.updatingTitle`, { version });
};

const waitsTitle = (dueAt: number, now: number): string =>
    dueAt > now ? t(`sandbox.autoUpdate.waitsFrom`, { when: formatUntil(dueAt, now) }) : t(`sandbox.autoUpdate.waitsNow`);

/**
 * Where an update that takes itself stands, as the update card says it beside its button; undefined when there is
 * nothing to say (turned off, which the switch already says, or nothing on offer and nothing paused).
 */
export const autoUpdateStatus = ({ auto, downloading, me, now }: StatusFacts): AutoUpdateStatus | undefined => {
    if (auto === undefined || !auto.enabled) {
        return undefined;
    }
    const paused = auto.pausedUntil !== undefined && auto.pausedUntil > now ? auto.pausedUntil : undefined;
    const base = { spin: false, detail: undefined, lines: [], failure: auto.failure, answer: undefined } as const;
    if (auto.phase === `updating`) {
        return {
            ...base,
            tone: `progress`,
            icon: `refresh`,
            spin: true,
            title: updatingTitle(auto),
            detail: wordsOf(auto).updating(),
            failure: undefined,
        };
    }
    if (auto.phase === `countdown` && auto.startsAt !== undefined) {
        return {
            ...base,
            tone: `progress`,
            icon: `clock`,
            title: countdownTitle(auto, auto.startsAt, now),
            detail: wordsOf(auto).counting(),
            answer: `not-now`,
        };
    }
    if (paused !== undefined) {
        return { ...base, tone: `paused`, icon: `pause`, title: t(`sandbox.autoUpdate.pausedTitle`, { when: formatUntil(paused, now) }), answer: `resume` };
    }
    if (auto.phase === `waiting`) {
        // A release that changes what developers build on is the owner's to take, whatever else is going on.
        if (auto.holds.some((hold) => hold.kind === `consent`)) {
            return { ...base, tone: `consent`, icon: `code`, title: t(`sandbox.autoUpdate.consentTitle`), detail: t(`sandbox.autoUpdate.consentDetail`) };
        }
        // The owner's guardrails ask before the sandbox restarts (Secure): every update is their press, quiet or not.
        if (auto.holds.some((hold) => hold.kind === `guardrails`)) {
            return { ...base, tone: `consent`, icon: `shield`, title: t(`sandbox.autoUpdate.consentTitle`), detail: t(`sandbox.autoUpdate.guardrailsDetail`) };
        }
        return {
            ...base,
            tone: `info`,
            icon: `clock`,
            title: auto.way === `restart` ? waitsTitle(now, now) : t(`sandbox.autoUpdate.quietMoment`),
            detail: wordsOf(auto).quiet(),
            lines: auto.holds.filter((hold) => hold.kind !== `paused`).map((hold) => holdLine(hold, me, now)),
            answer: `not-today`,
        };
    }
    // Nothing staged yet: once the download is in, the same promise applies.
    if (downloading) {
        return { ...base, tone: `info`, icon: `clock`, title: t(`sandbox.autoUpdate.afterDownload`), failure: undefined };
    }
    // Up to date, and earlier updates left something for the next restart.
    return auto.waits === undefined ? undefined : { ...base, tone: `info`, icon: `clock`, title: waitsTitle(auto.waits.dueAt, now), failure: undefined };
};

/**
 * The lane's card, for whoever is still connected while the sandbox is about to restart, or already handing itself to
 * the machine: shown only while the sandbox still answers, since the outage that follows has its own card (the restart
 * ledger, armed by the watch). Undefined for everything else, which waits quietly on the update card.
 */
export interface AutoUpdateNotice {
    readonly title: string;
    readonly detail: string;
    readonly spin: boolean;
    readonly counting: boolean;
}

export const autoUpdateNotice = (auto: AutoUpdate | undefined, now: number): AutoUpdateNotice | undefined => {
    if (auto?.enabled !== true) {
        return undefined;
    }
    if (auto.phase === `countdown` && auto.startsAt !== undefined) {
        return {
            title: countdownTitle(auto, auto.startsAt, now),
            detail: wordsOf(auto).noticed(auto.version),
            spin: false,
            counting: true,
        };
    }
    if (auto.phase === `updating`) {
        return {
            title: updatingTitle(auto),
            detail: wordsOf(auto).updating(),
            spin: true,
            counting: false,
        };
    }
    return undefined;
};
