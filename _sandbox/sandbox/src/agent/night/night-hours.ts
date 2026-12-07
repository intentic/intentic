import { type ClockTime, morningAfter, nightAt, type NightQuestions } from "@intentic/sandbox-contract/schemas/night-hours";
import type { SandboxSettings } from "@intentic/sandbox-contract/schemas/settings";
import { asZone, UTC } from "@intentic/sandbox-contract/time";

/* WHETHER IT IS THE OWNER'S NIGHT, RIGHT NOW.

   Two things together (settings `nightHours`): it is night, and nobody is at the editor (presence.ts `peopleAtEditor`:
   a tab on screen somebody touched in the last few minutes). Night is the owner's hours switched on with the sandbox's
   clock inside their window, or a night they began by hand (the Agents board's moon) whose morning has not come. The
   editor rule is what keeps a person who stayed up, or said good night and lingered, from having their questions
   answered for them while they sit at the chat: night hours stand in for a person who is asleep, never for one who is
   there.

   Asked when a turn is planned (its instructions say so), as each card night hours may answer is raised, and again on
   every moment the answer may have changed while it waits (`onChange`, parked-cards.ts): a settings write once it is
   read, somebody arriving at or leaving the editor, and the night's own start on the sandbox's clock. So a turn begun in
   the evening stops asking the moment the night has begun, where the card used to be asked again once a minute. */

// Night hours in force, as a turn is told them and a card is answered by them.
export interface NightNow {
    // What a question gets: answered with the agent's recommendation, or kept for the morning.
    readonly questions: NightQuestions;
    // When the night ends, on the sandbox's clock.
    readonly until: ClockTime;
}

type NightSettings = Pick<SandboxSettings, "nightHours" | "timezone">;

/** Night hours in force at an instant, from the settings and who is at the editor; undefined when they are not. */
export const nightNow = (settings: NightSettings | undefined, atEditor: readonly string[], at: number): NightNow | undefined => {
    if (settings === undefined || atEditor.length > 0) {
        return undefined;
    }
    // An unset zone is UTC, as for every other wall-clock rule here: the row beside the hours says which clock it is.
    const zone = asZone(settings.timezone) ?? UTC;
    return nightAt(settings.nightHours, zone, at) ? { questions: settings.nightHours.questions, until: settings.nightHours.to } : undefined;
};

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
    // Hears every change in who is at the editor (presence.ts subscribePresence); absent, only writes and the clock are.
    readonly onPresence?: (listener: () => void) => () => void;
    readonly clock?: () => number;
}

// The next instant the night window opens on the sandbox's clock, while night hours are on; undefined when they are off.
const nextNightStart = (settings: NightSettings | undefined, at: number): number | undefined =>
    settings?.nightHours.on === true ? morningAfter({ to: settings.nightHours.from }, asZone(settings.timezone) ?? UTC, at) : undefined;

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
    // One timer at the next opening of the window, only while somebody listens: a wall-clock moment, re-armed for the
    // next day's once it has rung.
    const armNightStart = (): void => {
        clearTimeout(nightStart);
        nightStart = undefined;
        const at = listeners.size === 0 ? undefined : nextNightStart(known, clock());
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
        return nightNow(known, deps.atEditor(), clock());
    };
    return {
        now,
        onChange: (listener) => {
            listen();
            listeners.add(listener);
            // Somebody leaving the editor is told at once; one who stays is told nothing new, as nothing changed.
            unpresence ??= deps.onPresence?.(tell);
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
