import type { GuardrailRule } from "@intentic/sandbox-contract/schemas/guardrails";
import type { SandboxSettings } from "@intentic/sandbox-contract/schemas/settings";
import { nightQuestionsBy, type NightQuestions, type ServedWhenAway } from "@intentic/sandbox-contract/schemas/when-away";

/* WHETHER THE OWNER IS AWAY, RIGHT NOW (settings `whenAway`, contract schemas/when-away.ts).

   Nobody is at the editor (presence.ts `peopleAtEditor`: a tab on screen somebody touched in the last few minutes), and
   either nobody has been for as long as the owner chose (`editorQuietMs`, while they let agents carry on by themselves),
   or the owner said they were leaving (`leftAt`, the Agents board's moon), which asks for no wait. It ends the moment
   somebody is back: what stands in for a person who is not there never answers for one who is.

   Asked when a turn is planned (its instructions say so), as each card that may be answered this way is raised, and again
   on every moment the answer may have changed while it waits (`onChange`, parked-cards.ts): a settings write once it is
   read, somebody arriving at or leaving the editor, and the wait running out. So a turn begun with the owner there stops
   asking the moment they count as away. */

// The owner away, as a turn is told it and a card is answered by it.
export interface AwayNow {
    // What a question gets: answered with the agent's recommendation, or kept for the owner.
    readonly questions: NightQuestions;
    // How many minutes nobody had to have been at the editor; absent where the owner had said they were leaving.
    readonly minutes?: number;
}

// The settings with what a question gets then, which is the guardrails' to say (withAwayQuestions).
interface AwaySettings {
    readonly whenAway: ServedWhenAway;
}

const waitMs = ({ whenAway }: AwaySettings): number => whenAway.afterMinutes * 60_000;

/** The owner away, from the settings, who is at the editor and how long nobody has been; undefined while they are not. */
export const awayNow = (settings: AwaySettings | undefined, atEditor: readonly string[], quietMs: number): AwayNow | undefined => {
    if (settings === undefined || atEditor.length > 0) {
        return undefined;
    }
    const { carryOn, afterMinutes, questions, leftAt } = settings.whenAway;
    if (leftAt !== undefined) {
        return { questions };
    }
    return carryOn && quietMs >= waitMs(settings) ? { questions, minutes: afterMinutes } : undefined;
};

/** The settings as a turn, a card and a page read them: with what the owner's guardrails answer a question then (`agents.nightQuestions`). */
export const withAwayQuestions = <S extends Pick<SandboxSettings, "whenAway">>(settings: S, rule: GuardrailRule): S & AwaySettings => ({
    ...settings,
    whenAway: { ...settings.whenAway, questions: nightQuestionsBy(rule) },
});

export interface AwayClock {
    // From the last settings read, for a card raised now, which cannot wait on a file: undefined before any read.
    readonly now: () => AwayNow | undefined;
    // Hears each moment `now` may answer differently: settings read anew after a write, a change in who is at the editor,
    // and the wait running out (armed only while somebody listens). Answers the unsubscribe.
    readonly onChange: (listener: () => void) => () => void;
}

export interface AwayClockDeps {
    readonly read: () => Promise<AwaySettings | undefined>;
    // Hears every settings write, so a change the owner just saved is the one the next card is answered by.
    readonly onSet: (listener: () => void) => () => void;
    readonly atEditor: () => readonly string[];
    // How long nobody has been at the editor (presence.ts editorQuietMs).
    readonly quietMs: () => number;
    // Hears every change in who is at the editor (presence.ts subscribePresence); absent, only writes and the clock are.
    readonly onPresence?: (listener: () => void) => () => void;
    readonly clock?: () => number;
}

// How long until the wait runs out by the clock alone; undefined where it is not running, or has.
const untilAway = (settings: AwaySettings | undefined, { atEditor, quietMs }: AwayClockDeps): number | undefined => {
    if (settings?.whenAway.carryOn !== true || atEditor().length > 0) {
        return undefined;
    }
    const left = waitMs(settings) - quietMs();
    return left > 0 ? left : undefined;
};

// How old the last read may be before a card asks for a fresh one: a hand edit of settings.json is heard by no write.
const STALE_MS = 60_000;

/** A clock over a settings snapshot it keeps fresh itself: read on first use, on every write, and once stale. */
export const awayClock = (deps: AwayClockDeps): AwayClock => {
    const clock = deps.clock ?? Date.now;
    let known: AwaySettings | undefined;
    let readAt = Number.NEGATIVE_INFINITY;
    let reading = false;
    // A write heard while a read was already on its way, which that read may predate: read once more after it.
    let again = false;
    let listening = false;
    const listeners = new Set<() => void>();
    let unpresence: (() => void) | undefined;
    let waiting: NodeJS.Timeout | undefined;
    const tell = (): void => {
        for (const listener of listeners) {
            listener();
        }
    };
    // One timer for the wait running out, only while somebody listens.
    const armWait = (): void => {
        clearTimeout(waiting);
        waiting = undefined;
        const left = listeners.size === 0 ? undefined : untilAway(known, deps);
        if (left === undefined) {
            return;
        }
        waiting = setTimeout(() => {
            waiting = undefined;
            tell();
            armWait();
        }, left);
        waiting.unref();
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
                armWait();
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
    const now = (): AwayNow | undefined => {
        listen();
        if (clock() - readAt > STALE_MS) {
            refresh();
        }
        return awayNow(known, deps.atEditor(), deps.quietMs());
    };
    return {
        now,
        onChange: (listener) => {
            listen();
            listeners.add(listener);
            // Somebody leaving the editor is told at once, and the wait begins to be counted; one who stays is told
            // nothing new, as nothing changed.
            unpresence ??= deps.onPresence?.(() => {
                armWait();
                tell();
            });
            armWait();
            return () => {
                listeners.delete(listener);
                if (listeners.size === 0) {
                    unpresence?.();
                    unpresence = undefined;
                    armWait();
                }
            };
        },
    };
};
