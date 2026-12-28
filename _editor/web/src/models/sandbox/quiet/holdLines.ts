import type { AutoUpdateHold } from "@intentic/sandbox-contract/schemas/updates";
import type { IconName } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import { formatUntil } from "@intentic/ui/time";

// WHAT A RESTART THAT WAITS FOR A QUIET MOMENT WAITS FOR, IN WORDS: the update that takes itself (autoUpdate.ts), a
// rebuild asked to wait and a checkout rebuild's restart. The daemon decides what holds them (seams/restart/quiet-holds.ts).

/** One thing a restart is waiting on, as a line under its card's status. */
export interface HoldLine {
    readonly kind: string;
    readonly icon: IconName;
    readonly text: string;
}

const lower = (value: string): string => value.toLowerCase();

/** Who is at the editor, with this reader said as "you": the daemon names people as their name, else their email. */
const peopleLine = (names: readonly string[], me: readonly string[]): string => {
    const mine = new Set(me.map(lower));
    const others = names.filter((name) => !mine.has(lower(name)));
    const youToo = others.length < names.length;
    if (youToo) {
        return others.length === 0 ? t(`sandbox.autoUpdate.holdPeopleYou`) : t(`sandbox.autoUpdate.holdPeopleYouAnd`, { count: others.length });
    }
    const [first] = others;
    if (first === undefined) {
        return t(`sandbox.autoUpdate.holdOther`);
    }
    return others.length === 1 ? t(`sandbox.autoUpdate.holdPeopleOne`, { name: first }) : t(`sandbox.autoUpdate.holdPeopleMany`, { name: first, count: others.length - 1 });
};

const agentsLine = (names: readonly string[]): string => {
    const [first, second] = names;
    if (first === undefined) {
        return t(`sandbox.autoUpdate.holdAgentsSome`);
    }
    if (second === undefined) {
        return t(`sandbox.autoUpdate.holdAgentsOne`, { name: first });
    }
    return names.length === 2 ? t(`sandbox.autoUpdate.holdAgentsTwo`, { first, second }) : t(`sandbox.autoUpdate.holdAgentsMany`, { name: first, count: names.length - 1 });
};

/** One hold in the card's words. A kind this build does not know still says something true. */
export const holdLine = (hold: AutoUpdateHold, me: readonly string[], now: number): HoldLine => {
    const when = hold.until === undefined ? undefined : formatUntil(hold.until, now);
    switch (hold.kind) {
        case `agents`:
            return { kind: hold.kind, icon: `robot`, text: agentsLine(hold.names ?? []) };
        case `people`:
            return { kind: hold.kind, icon: `user`, text: peopleLine(hold.names ?? [], me) };
        case `screen-app`:
            return { kind: hold.kind, icon: `apps`, text: t(`sandbox.autoUpdate.holdScreenApp`) };
        case `terminal`:
            return { kind: hold.kind, icon: `terminal`, text: t(`sandbox.autoUpdate.holdTerminal`) };
        case `schedule`:
            return { kind: hold.kind, icon: `automations`, text: when === undefined ? t(`sandbox.autoUpdate.holdScheduleSoon`) : t(`sandbox.autoUpdate.holdSchedule`, { when }) };
        case `paused`:
            return { kind: hold.kind, icon: `pause`, text: when === undefined ? t(`sandbox.autoUpdate.holdPausedOpen`) : t(`sandbox.autoUpdate.holdPaused`, { when }) };
        case `machine`:
            return { kind: hold.kind, icon: `desktop`, text: t(`sandbox.autoUpdate.holdMachine`) };
        case `retry`:
            return { kind: hold.kind, icon: `refresh`, text: when === undefined ? t(`sandbox.autoUpdate.holdRetrySoon`) : t(`sandbox.autoUpdate.holdRetry`, { when }) };
        case `consent`:
            return { kind: hold.kind, icon: `code`, text: t(`sandbox.autoUpdate.holdConsent`) };
        case `guardrails`:
            return { kind: hold.kind, icon: `shield`, text: t(`sandbox.autoUpdate.holdGuardrails`) };
        default:
            return { kind: hold.kind, icon: `clock`, text: t(`sandbox.autoUpdate.holdOther`) };
    }
};

/** What a restart asked to wait for a quiet moment is waiting on, as the daemon says it (`Environment` rebuildWhenIdle, devSwapWhenIdle). */
export interface QuietWait {
    readonly waitingOn: readonly string[];
    readonly holds?: readonly AutoUpdateHold[] | undefined;
}

export const waitLines = ({ waitingOn, holds }: QuietWait, me: readonly string[], now: number): HoldLine[] =>
    // compat(daemon<1.470.0): it waited for its agents alone, and names only them.
    (holds ?? (waitingOn.length === 0 ? [] : [{ kind: `agents`, names: [...waitingOn] }])).map((hold) => holdLine(hold, me, now));
