/* The PDF reader's control arithmetic, kept apart from pdf.js so it reads and tests without a canvas. */

// What the page field holds once the reader has typed in it: a page that exists, or nothing to go to. A number past the
// end goes to the last page, which is where a reader typing 999 meant to land.
export const pageFromInput = (text: string, count: number): number | undefined => {
    const typed = Number.parseInt(text.trim(), 10);
    if (!Number.isFinite(typed) || count < 1) {
        return undefined;
    }
    return Math.min(count, Math.max(1, typed));
};

// A trackpad pinch (and a precise wheel) arrives as many small pixel deltas, a mouse wheel as notches. A pinch scales by
// how far it moved, so it follows the fingers; a notch steps one zoom stop, so a mouse zooms at the same rate as the
// buttons. deltaMode 0 is pixels; lines and pages are always notches.
const NOTCH_PX = 50;
// Pixels of pinch per e-fold of zoom: about 1.1× for an ordinary trackpad pinch event burst.
const PINCH_PX = 100;

export type WheelZoom = { readonly scaleFactor: number } | { readonly steps: number };

export const wheelZoom = (deltaY: number, deltaMode: number): WheelZoom | undefined => {
    if (deltaY === 0) {
        return undefined;
    }
    if (deltaMode === 0 && Math.abs(deltaY) < NOTCH_PX) {
        return { scaleFactor: Math.exp(-deltaY / PINCH_PX) };
    }
    return { steps: deltaY < 0 ? 1 : -1 };
};

// The primary modifier as the app reads it (@intentic/ui's primaryHeld, which the extension kit does not carry): ⌘ alone
// on a Mac, Ctrl alone elsewhere, so a Mac's ⌃ chords stay its text fields'.
export const isApple = (): boolean => /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent);
export const primaryHeld = (event: Pick<KeyboardEvent, `ctrlKey` | `metaKey`>, apple: boolean): boolean =>
    apple ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;

// A chord as a tooltip draws it: ⌘F on a Mac, Ctrl+F elsewhere, with the reader's own word for Ctrl.
export const chord = (key: string, apple: boolean, ctrl: string): string => (apple ? `⌘${key}` : `${ctrl}+${key}`);

// The zoom readout: pdf.js reports a scale where 1 is the page at its printed size in CSS pixels.
export const zoomPercent = (scale: number): number => Math.round(scale * 100);
