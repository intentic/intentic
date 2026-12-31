// A PRESS ON A SCREEN STILL TURNING IS A PRESS ON WHAT IS UNDER THE POINTER. While the browser plays its two pictures nothing
// of the page itself is there to be hit: whatever is pressed, it hands to the root, and a second quick press, the other half
// of a double-click or a tap on the page sliding in would be lost. So the press ends the turn, which puts the page back under
// the pointer at once, and is made again on what stands there.

const root = (): HTMLElement => document.documentElement;

// What the press under way went down on, for as long as its later events still come to the root.
let under: Element | undefined;
// While a press is made again, it comes by the same listeners.
let isHanding = false;

const FOCUSABLE = `a[href], button, input, select, textarea, [tabindex], [contenteditable=""], [contenteditable="true"]`;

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

/** Has every press made while `isTurning` land on the page: `end` is to put it back under the pointer in that very call. */
export const pressThrough = (isTurning: () => boolean, end: () => void): void => {
    const isLost = (event: Event): boolean => event.target === root();
    const down = (event: PointerEvent): void => {
        if (isHanding) {
            return;
        }
        under = undefined;
        if (!isTurning() || !isLost(event)) {
            return;
        }
        end();
        under = document.elementFromPoint(event.clientX, event.clientY) ?? undefined;
        if (under !== undefined) {
            again(event, under);
        }
    };
    const later = (event: MouseEvent): void => {
        if (isHanding || under === undefined || !isLost(event)) {
            return;
        }
        // Gone with its screen, or let go of somewhere else: no click, as anywhere.
        const at = event.type === `mousedown` ? under : document.elementFromPoint(event.clientX, event.clientY);
        const on = at === null || under.contains(at) ? under : at.contains(under) ? at : undefined;
        if (at !== null && on !== undefined && on.isConnected) {
            again(event, on);
        }
    };
    const wheel = (event: WheelEvent): void => {
        if (isTurning() && isLost(event)) {
            end();
        }
    };
    globalThis.window?.addEventListener(`pointerdown`, down, { capture: true });
    for (const type of [`mousedown`, `click`, `auxclick`, `contextmenu`, `dblclick`] as const) {
        globalThis.window?.addEventListener(type, later, { capture: true });
    }
    globalThis.window?.addEventListener(`wheel`, wheel, { capture: true, passive: true });
};
