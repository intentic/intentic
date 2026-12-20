import type { GuardrailRule } from "@intentic/sandbox-contract/schemas/guardrails";
import { type ClockTime, morningAfter, NIGHT_AWAY_MINUTES, nightAt, nightQuestionsBy, type NightQuestions } from "@intentic/sandbox-contract/schemas/night-hours";
import type { SandboxSettings } from "@intentic/sandbox-contract/schemas/settings";
import { asZone, UTC } from "@intentic/sandbox-contract/time";

/* WHETHER IT IS THE OWNER'S NIGHT, RIGHT NOW.

   Two things together (settings `nightHours`): it is night, and nobody is at the editor (presence.ts `peopleAtEditor`:
   a tab on screen somebody touched in the last few minutes). Night is the owner's hours switched on with the sandbox's
   clock inside their window, or a night they began by hand (the Agents board's moon) whose morning has not come. The
   editor rule is what keeps a person who stayed up, or said good night and lingered, from having their questions
   answered for them while they sit at the chat: night hours stand in for a person who is asleep, never for one who is
   there.

   With the hours switched on, nobody having been at the editor for half an hour (presence.ts `editorQuietMs`) is night
   as well, at any hour (2026-12-19): the owner out for the afternoon is as far from the chat as one asleep. It has no
   morning (`away` says so, and its `until` is the next hours' end, for readers that know nothing of it), and it ends the
   moment somebody is back.

   Asked when a turn is planned (its instructions say so), as each card night hours may answer is raised, and again on
   every moment the answer may have changed while it waits (`onChange`, parked-cards.ts): a settings write once it is
   read, somebody arriving at or leaving the editor, and the night's own start on the sandbox's clock. So a turn begun in
   the evening stops asking the moment the night has begun, where the card used to be asked again once a minute. */

// Night hours in force, as a turn is told them and a card is answered by them.
export interface NightNow {
    // What a question gets: answered with the agent's recommendation, or kept for the morning.
    readonly questions: NightQuestions;
    // When the owner's hours end, on the sandbox's clock.
    readonly until: ClockTime;
    // Set when it is night for want of anyone at the editor for half an hour rather than inside the hours: `until` is
    // then the end of the next hours and says nothing about this night, which ends when somebody is back.
    readonly away?: true;
}

type NightSettings = Pick<SandboxSettings, "nightHours" | "timezone">;

const AWAY_MS = NIGHT_AWAY_MINUTES * 60_000;

/**
 * Night hours in force at an instant, from the settings, who is at the editor and how long nobody has been; undefined
 * when they are not. `quietMs` is 0 where the caller does not know.
 */
export const nightNow = (settings: NightSettings | undefined, atEditor: readonly string[], at: number, quietMs = 0): NightNow | undefined => {
    if (settings === undefined || atEditor.length > 0) {
        return undefined;
    }
    const { nightHours } = settings;
    // An unset zone is UTC, as for every other wall-clock rule here: the row beside the hours says which clock it is.
    const zone = asZone(settings.timezone) ?? UTC;
    if (nightAt(nightHours, zone, at)) {
        return { questions: nightHours.questions, until: nightHours.to };
    }
    return nightHours.daily && quietMs >= AWAY_MS ? { questions: nightHours.questions, until: nightHours.to, away: true } : undefined;
};

/**
 * Night hours as a turn and a card read them: the settings' hours, with what a question gets answered by the owner's
 * guardrails (`agents.nightQuestions`), the settings' own `questions` only ever keeping it for the morning
 * (night-hours.ts nightQuestionsBy).
 */
export const withNightQuestions = <S extends Pick<SandboxSettings, "nightHours">>(settings: S, rule: GuardrailRule): S => ({
    ...settings,
    nightHours: { ...settings.nightHours, questions: nightQuestionsBy(rule, settings.nightHours.questions) },
});

export interface NightClock {
    // From the last settings read, for a card raised now, which cannot wait on a file: undefined before any read.
    readonly now: () => NightNow | undefined;
    // Hears each moment `now` may answer differently: settings read anew after a write, a change in who is at the editor,
    // and the night window opening on the clock (armed only while somebody listens). Answers the unsubscribe.
    readonly onChange: (listener: () => void) => () => void;
}

export interface NightClockDeps {
    readonly read: () => Promise<NightSettings | undefined>;
    // Hears every settings write, so a change the owner just saved is the one the next card is answered by.
    readonly onSet: (listener: () => void) => () => void;
    readonly atEditor: () => readonly string[];
    // How long nobody has been at the editor (presence.ts editorQuietMs); absent, absence alone is never night.
    readonly quietMs?: () => number;
    // Hears every change in who is at the editor (presence.ts subscribePresence); absent, only writes and the clock are.
    readonly onPresence?: (listener: () => void) => () => void;
    readonly clock?: () => number;
}

// The next instant the night window opens on the sandbox's clock, while night hours are on; undefined when they are off.
const nextNightStart = (settings: NightSettings | undefined, at: number): number | undefined =>
    settings?.nightHours.daily === true ? morningAfter({ to: settings.nightHours.from }, asZone(settings.timezone) ?? UTC, at) : undefined;

// The instant nobody having been at the editor reaches half an hour, while night hours are on and nobody is there now.
const awayStart = (settings: NightSettings | undefined, deps: NightClockDeps, at: number): number | undefined => {
    const quiet = deps.quietMs?.();
    if (quiet === undefined || settings?.nightHours.daily !== true || deps.atEditor().length > 0 || quiet >= AWAY_MS) {
        return undefined;
    }
    return at + (AWAY_MS - quiet);
};

// The next moment the answer may change by the clock alone: the window opening (a wall-clock moment) or the editor
// having stood empty for half an hour, whichever comes first; undefined when neither is coming.
const nextChange = (settings: NightSettings | undefined, deps: NightClockDeps, at: number): number | undefined => {
    const moments = [nextNightStart(settings, at), awayStart(settings, deps, at)].filter((moment): moment is number => moment !== undefined);
    return moments.length === 0 ? undefined : Math.min(...moments);
};

// How old the last read may be before a card asks for a fresh one: a hand edit of settings.json is heard by no write.
const STALE_MS = 60_000;

/** A night clock over a settings snapshot it keeps fresh itself: read on first use, on every write, and once stale. */
export const nightClock = (deps: NightClockDeps): NightClock => {
    const clock = deps.clock ?? Date.now;
    let known: NightSettings | undefined;
    let readAt = Number.NEGATIVE_INFINITY;
    let reading = false;
    // A write heard while a read was already on its way, which that read may predate: read once more after it.
    let again = false;
    let listening = false;
    const listeners = new Set<() => void>();
    let unpresence: (() => void) | undefined;
    let nightStart: NodeJS.Timeout | undefined;
    const tell = (): void => {
        for (const listener of listeners) {
            listener();
        }
    };
    // One timer at the next moment the answer may change by the clock alone, only while somebody listens, re-armed once
    // it has rung.
    const armNightStart = (): void => {
        clearTimeout(nightStart);
        nightStart = undefined;
        if (listeners.size === 0) {
            return;
        }
        const at = nextChange(known, deps, clock());
        if (at === undefined) {
            return;
        }
        nightStart = setTimeout(() => {
            nightStart = undefined;
            tell();
            armNightStart();
        }, Math.max(0, at - clock()));
        nightStart.unref();
    };
    const refresh = (): void => {
        readAt = clock();
        if (reading) {
            again = true;
            return;
        }
        reading = true;
        void deps
            .read()
            .then((settings) => {
                known = settings ?? known;
                armNightStart();
                tell();
            })
            // allow(silent-catch): an unreadable settings file keeps the last snapshot; the next card asks again.
            .catch(() => undefined)
            .finally(() => {
                reading = false;
                if (again) {
                    again = false;
                    refresh();
                }
            });
    };
    const listen = (): void => {
        if (!listening) {
            listening = true;
            deps.onSet(refresh);
        }
    };
    const now = (): NightNow | undefined => {
        listen();
        if (clock() - readAt > STALE_MS) {
            refresh();
        }
        return nightNow(known, deps.atEditor(), clock(), deps.quietMs?.());
    };
    return {
        now,
        onChange: (listener) => {
            listen();
            listeners.add(listener);
            // Somebody leaving the editor is told at once, and the half hour of its absence begins to be counted; one who
            // stays is told nothing new, as nothing changed.
            unpresence ??= deps.onPresence?.(() => {
                armNightStart();
                tell();
            });
            armNightStart();
            return () => {
                listeners.delete(listener);
                if (listeners.size === 0) {
                    unpresence?.();
                    unpresence = undefined;
                    armNightStart();
                }
            };
        },
    };
};
