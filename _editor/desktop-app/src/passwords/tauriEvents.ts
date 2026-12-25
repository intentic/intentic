import type { PasswordRequest, PasswordsEvent } from "@intentic/ext-passwords/app";
import { watch } from "vue";
import { onScreen } from "../onScreen";
import { keyringApp } from "./keyringCommands";

/* WHAT HAPPENS WITHOUT ASKING, for the Passwords app on this computer (tauriPort.ts `subscribe`): the keyring's record and
   its waiting requests read again and again, each read two questions on the keyring's own pipe (src-tauri's
   keyring/pipe.rs; until 2026-12-04 each was a run of the machine agent, a quarter of a CPU core at one read every 5 s).
   A capture since the last read is a toast, a request not seen before is a request, anything else a change.

   How often depends on whether anybody looks: every 5 s while the reader is in this window, once a minute while it is on
   screen behind another (a password saved in the browser beside it still shows within a minute, and at once when they
   come back), and not at all while it is out of sight, which is what the app says (onScreen.ts): in the tray, a face
   stepped aside, or minimised with its own button. On GNOME's Wayland the document stays `visible` while minimised, since
   GTK3 is never told, and a window minimised another way (Super+H, the dock) is read as one behind another: it has lost
   the keyboard. */

const POLL_MS = 5000;
const AWAY_MS = 60_000;

/** Whether anybody looks at the window, and word when that may have changed. */
export interface Presence {
    /** On screen, as the app and the document say (onScreen.ts). */
    readonly onScreen: () => boolean;
    /** The reader is in this window: it has the keyboard. */
    readonly focused: () => boolean;
    /** `changed` called whenever either may have moved; answers the stop. */
    readonly follow: (changed: () => void) => () => void;
}

const pagePresence = (): Presence => ({
    onScreen: () => onScreen.value,
    focused: () => document.hasFocus(),
    follow: (changed) => {
        const stop = watch(onScreen, changed);
        window.addEventListener(`focus`, changed);
        window.addEventListener(`blur`, changed);
        document.addEventListener(`visibilitychange`, changed);
        return () => {
            stop();
            window.removeEventListener(`focus`, changed);
            window.removeEventListener(`blur`, changed);
            document.removeEventListener(`visibilitychange`, changed);
        };
    },
});

/** How often something is read: `near` ms after the last read while the reader is in the window, `away` behind another. */
interface Pace {
    readonly near: number;
    readonly away: number;
    /** When it was last read some other way, which puts the next read off as one of its own does. */
    readonly readAt?: () => number;
}

/** Runs `read` now and then again at its pace, one at a time, never while the window is out of sight, and at once when the
 *  reader comes back after longer than that. Answers the stop. */
export const whileSeen = (read: () => Promise<void>, { near, away, readAt = () => 0 }: Pace, presence: Presence = pagePresence()): (() => void) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let lastAt = 0;
    let reading = false;
    let stopped = false;
    // The next read from when the last one began, or none: called after each read and whenever the presence moves.
    const schedule = (): void => {
        clearTimeout(timer);
        timer = undefined;
        if (stopped || reading || !presence.onScreen()) {
            return;
        }
        const every = presence.focused() ? near : away;
        // allow(product-polling): intentic-keyring's pipe answers questions and pushes nothing; read only while the window is seen, slower behind another, and at once when the reader comes back
        timer = setTimeout(() => void run(), Math.max(0, Math.max(lastAt, readAt()) + every - Date.now()));
    };
    const run = async (): Promise<void> => {
        reading = true;
        lastAt = Date.now();
        try {
            await read();
        } finally {
            reading = false;
            schedule();
        }
    };
    const stopFollowing = presence.follow(schedule);
    schedule();
    return () => {
        stopped = true;
        clearTimeout(timer);
        stopFollowing();
    };
};

export interface PollSources {
    readonly requests: () => Promise<readonly PasswordRequest[]>;
    // A password's title as the list last read it, for the toast's words.
    readonly titleOf: (name: string) => string | undefined;
}

export const pollPasswordEvents = (listener: (event: PasswordsEvent) => void, { requests, titleOf }: PollSources): (() => void) => {
    let since = Date.now();
    const seenNeeds = new Set<string>();
    let first = true;
    const told = (requestsNow: readonly PasswordRequest[]): void => {
        for (const request of requestsNow) {
            if (!seenNeeds.has(request.id)) {
                seenNeeds.add(request.id);
                // The ones already waiting when the app opened are in its list; only a new one is news.
                if (!first) {
                    listener({ kind: `request`, request });
                }
            }
        }
    };
    const read = async (): Promise<void> => {
        try {
            const [{ lines }, waiting] = await Promise.all([keyringApp(`activity`, { limit: 50 }), requests()]);
            const fresh = lines.filter((line) => line.at > since);
            since = Math.max(since, ...lines.map((line) => line.at));
            for (const line of fresh) {
                if (line.op === `capture` && (line.outcome === `saved` || line.outcome === `updated`) && line.secret !== undefined) {
                    listener({ kind: `captured`, outcome: line.outcome, name: line.secret, title: titleOf(line.secret) ?? line.target ?? line.secret, via: line.program ?? line.target ?? ``, at: line.at });
                }
            }
            told(waiting);
            if (fresh.length > 0 && !fresh.some((line) => line.op === `capture`)) {
                listener({ kind: `changed` });
            }
            first = false;
        } catch {
            // allow(silent-catch): a locked or absent keyring answers nothing new; the next read asks again
        }
    };
    return whileSeen(read, { near: POLL_MS, away: AWAY_MS });
};
