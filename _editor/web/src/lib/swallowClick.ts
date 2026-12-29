// A pointer drag's release also lands as a click on whatever it was pressed on. Capture that one click before the
// pressed element's own handler (a router link, a tile's select) can act on it; a release that fires no click leaves
// nothing behind, since the capture is dropped once the current task ends.
export const swallowClick = (): void => {
    const swallow = (event: MouseEvent): void => {
        event.preventDefault();
        event.stopPropagation();
    };
    window.addEventListener(`click`, swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener(`click`, swallow, { capture: true }), 0);
};

// The clicks after a double-click that belong to it: a hand that presses three times or four is done after two, and what has
// come under the pointer by then was never what it pressed. The next click that is one of its own goes through.
export const swallowRest = (): void => {
    const swallow = (event: MouseEvent): void => {
        if (event.detail > 2) {
            event.preventDefault();
            event.stopPropagation();
        } else {
            window.removeEventListener(`click`, swallow, { capture: true });
        }
    };
    window.addEventListener(`click`, swallow, { capture: true });
};
