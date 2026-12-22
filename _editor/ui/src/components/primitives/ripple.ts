// THE RIPPLE OF A PRESS, drawn when there is a press. PrimeVue's directive put its ink on every button as the button was
// mounted, an element and a listener each for a mark most of them never show; this one adds the ink on the press and
// takes it off when it has run. The look is PrimeVue's own sheet (`.p-ink`, loaded in plugin.ts).

// The ink's animation (400ms), and a beat: a press whose animation never ends (reduced motion, a hidden tab) still clears.
const RUN_MS = 401;

/** What a rippling element is set to: the ink is placed in it and cut at its edge. */
export const RIPPLE_STYLE = { overflow: `hidden`, position: `relative` } as const;

/** For `mousedown` on an element wearing RIPPLE_STYLE. */
export const ripple = (event: MouseEvent): void => {
    const el = event.currentTarget;
    // Motion turned down hides the ink (motion.css); not adding it spares the press the measuring too.
    if (!(el instanceof HTMLElement) || document.documentElement.dataset[`motion`] === `reduced`) {
        return;
    }
    const box = el.getBoundingClientRect();
    const across = Math.max(box.width, box.height);
    const ink = document.createElement(`span`);
    ink.className = `p-ink p-ink-active`;
    ink.setAttribute(`role`, `presentation`);
    ink.setAttribute(`aria-hidden`, `true`);
    ink.style.width = ink.style.height = `${across}px`;
    ink.style.left = `${event.clientX - box.left - across / 2}px`;
    ink.style.top = `${event.clientY - box.top - across / 2}px`;
    el.append(ink);
    setTimeout(() => ink.remove(), RUN_MS);
};
