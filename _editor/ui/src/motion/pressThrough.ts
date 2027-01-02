// A PRESS ON A SCREEN STILL TURNING IS A PRESS ON WHAT IS UNDER THE POINTER. While the browser plays its two pictures nothing
// of the page itself is there to be hit: whatever is pressed, it hands to the root, and a second quick press, the other half
// of a double-click or a tap on the page sliding in would be lost. So the press has the turn run out at once, in a few frames,
// and is made again on what then stands under the pointer. Cut off where it was, half a screen changed in one frame, and
// what the press itself opened began from there (2027-01-01): a press is let go of later than that anyway.
//
// Not while the page opened is still being made ready under the picture of the one left: ended then, that page was in full view,
// half made, until whatever was pressed had its own turn (2027-01-01: 23 frames of it, on any two quick presses). What the
// reader pressed is found by where it stood instead, and the turn goes on.

const root = (): HTMLElement => document.documentElement;

// What the press under way went down on, for as long as its later events still come to the root.
let under: Element | undefined;
// While a press is made again, it comes by the same listeners.
let isHanding = false;

const FOCUSABLE = `a[href], button, input, select, textarea, [tabindex], [contenteditable=""], [contenteditable="true"]`;
/** What of a page answers a press, including containers marked `data-turn-press`. */
export const PRESSABLE = `${FOCUSABLE}, label, summary, [role="button"], [data-turn-press]`;

const again = (event: MouseEvent, on: Element): void => {
    event.stopImmediatePropagation();
    // the same kind of event with all it says: where, which button, which keys are held.
    const Kind = event.constructor as typeof MouseEvent;
    isHanding = true;
    const isLeft = on.dispatchEvent(new Kind(event.type, event));
    isHanding = false;
    if (!isLeft) {
        event.preventDefault();
    } else if (event.type === `mousedown`) {
        // The root's own answer to a press is to take the focus away from where this one puts it.
        event.preventDefault();
        on.closest<HTMLElement>(FOCUSABLE)?.focus({ preventScroll: true });
    }
};

export interface Turning {
    readonly isTurning: () => boolean;
    /** Puts the page back under the pointer, in this very call. */
    readonly end: () => void;
    /** Puts it back as soon as what moves can be seen to arrive. */
    readonly hurry: () => Promise<unknown>;
    /** Whether the page is still made ready under the picture of the one being left, which is what the reader is looking at. */
    readonly isHeld: () => boolean;
    /** What answers a press at a point of that picture, where it is on the page still: nothing else was meant by it. */
    readonly stoodAt: (x: number, y: number) => Element | undefined;
}

/** Has every press made while the screen is turning land on the page, where it is on something the reader could see. */
export const pressThrough = ({ isTurning, end, hurry, isHeld, stoodAt }: Turning): void => {
    const isLost = (event: Event): boolean => event.target === root();
    // Of a press made while the turn ran out: what it began with.
    let begun: readonly MouseEvent[] = [];
    const land = (): void => {
        const all = begun;
        begun = [];
        for (const event of all) {
            under ??= document.elementFromPoint(event.clientX, event.clientY) ?? undefined;
            if (under !== undefined) {
                again(event, under);
            }
        }
    };
    // What comes of a press next is for the page: it is there from here on.
    const landNow = (): void => {
        if (begun.length > 0) {
            end();
            land();
        }
    };
    const down = (event: PointerEvent): void => {
        if (isHanding) {
            return;
        }
        landNow();
        under = undefined;
        if (!isTurning() || !isLost(event)) {
            return;
        }
        if (isHeld()) {
            under = stoodAt(event.clientX, event.clientY);
            if (under !== undefined) {
                again(event, under);
            }
            return;
        }
        event.stopImmediatePropagation();
        begun = [event];
        void hurry().then(() => begun[0] === event && landNow());
    };
    const later = (event: MouseEvent): void => {
        if (isHanding) {
            return;
        }
        if (begun.length > 0 && event.type === `mousedown` && isLost(event)) {
            event.stopImmediatePropagation();
            event.preventDefault();
            begun = [...begun, event];
            return;
        }
        landNow();
        if (event.type === `mouseup` || under === undefined || !isLost(event)) {
            return;
        }
        const target = under;
        const point = (): Element | null => {
            const hit = document.elementFromPoint(event.clientX, event.clientY);
            // A click that starts a new turn retargets elementFromPoint back to the root before dblclick arrives.
            return event.type === `dblclick` && hit === root() && isTurning() ? target : hit;
        };
        // Gone with its screen, or let go of somewhere else: no click, as anywhere.
        const at = event.type === `mousedown` ? target : isHeld() ? (stoodAt(event.clientX, event.clientY) ?? null) : point();
        const on = at === null || target.contains(at) ? target : at.contains(target) ? at : undefined;
        if (at !== null && on !== undefined && on.isConnected) {
            again(event, on);
        }
    };
    const wheel = (event: WheelEvent): void => {
        // A page scrolled a moment before the press goes on sending these by itself.
        if (isTurning() && !isHeld() && isLost(event)) {
            void hurry();
        }
    };
    globalThis.window?.addEventListener(`pointerdown`, down, { capture: true });
    // Flush queued presses on mouseup rather than click: skipping a view transition and hit-testing inside click suppresses Chromium's dblclick.
    for (const type of [`mousedown`, `mouseup`, `click`, `auxclick`, `contextmenu`, `dblclick`] as const) {
        globalThis.window?.addEventListener(type, later, { capture: true });
    }
    globalThis.window?.addEventListener(`wheel`, wheel, { capture: true, passive: true });
};
