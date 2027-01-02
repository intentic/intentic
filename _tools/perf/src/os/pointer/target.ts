/* What is pointed at: a target that fills every screen, stands over whatever is open there, and writes down each thing the
   pointer and the fingers do to it, with the moment it heard of it. One for Wayland and one for X11. */

/** A screen, in the pixels an agent's desktop counts in. */
export interface Screen {
    readonly name: string;
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
}

export type Happened =
    | "move"
    | "press"
    | "release"
    | "scroll"
    | "scroll-stop"
    | "finger-down"
    | "finger-move"
    | "finger-up"
    | "swipe"
    | "swipe-end"
    | "pinch"
    | "pinch-end"
    | "key"
    /** What was picked up was let go of over something that took it, or over nothing. */
    | "dropped"
    | "refused";

/** Ctrl held during a press, in the bit X11 and Wayland both have for it. */
export const CTRL = 4;

export interface Event {
    readonly what: Happened;
    /** Where, in the same pixels; the pointer's own place for what has none. */
    readonly x: number;
    readonly y: number;
    /** When it was heard, in this process's milliseconds. */
    readonly at: number;
    /** The button, or the finger. */
    readonly which?: number;
    /** How far it scrolled or went, or how much a pinch spread. */
    readonly by?: number;
    readonly sideways?: boolean;
    /** The notches of a wheel in it, where it was one. */
    readonly notches?: number;
    /** Of a press: the modifier keys that were down. */
    readonly holding?: number;
    /** What was under the pointer: the target's own number for it. */
    readonly over?: number;
}

export interface Target {
    readonly screens: readonly Screen[];
    /** Everything since the last `clear`, oldest first. */
    readonly events: readonly Event[];
    clear(): void;
    /** Resolves with the first event `wanted` picks, or undefined once `withinMs` have passed. */
    until(wanted: (event: Event) => boolean, withinMs: number): Promise<Event | undefined>;
    /** Waits until all that was done before now has been heard. */
    caughtUp(): Promise<void>;
    /** Whether a press of a button or a key changes what is seen, this many milliseconds after it; undefined leaves the screen as it is. */
    answers(afterMs: number | undefined): void;
    /** A person's hand on the mouse, moving all the time, until it is stopped. Undefined where nobody can play one. */
    hand?(everyMs: number): { readonly stop: () => void };
    /** Whether a press that moves on picks something up, to be dropped elsewhere on the target. A program says so itself, this
     *  many milliseconds after the pointer moved: a web browser takes 40 to 110. Undefined where the target cannot. */
    carries?(afterMs: number | undefined): void;
    /** Shows a white square of this many pixels a side over the target, where a screen's name and a place say, and tells whether
     *  an event was on it. */
    control(
        at: { readonly screen: string; readonly x: number; readonly y: number },
        side: number,
    ): Promise<{ readonly on: (event: Event) => boolean; readonly gone: () => void }>;
    /** Whether a wheel turns here by nothing less than a whole notch. */
    readonly wholeNotches: boolean;
    close(): void;
}

/** The events a target heard, and who waits for one. */
export class Log {
    events: Event[] = [];
    readonly #waiting = new Set<(event: Event) => void>();

    add(event: Event): void {
        this.events.push(event);
        for (const waiting of this.#waiting) {
            waiting(event);
        }
    }

    clear(): void {
        this.events = [];
    }

    async until(wanted: (event: Event) => boolean, withinMs: number): Promise<Event | undefined> {
        const there = this.events.find(wanted);
        if (there !== undefined) {
            return there;
        }
        return await new Promise((resolve) => {
            const done = (event: Event | undefined): void => {
                clearTimeout(timer);
                this.#waiting.delete(look);
                resolve(event);
            };
            const look = (event: Event): void => {
                if (wanted(event)) {
                    done(event);
                }
            };
            const timer = setTimeout(() => done(undefined), withinMs);
            this.#waiting.add(look);
        });
    }
}
