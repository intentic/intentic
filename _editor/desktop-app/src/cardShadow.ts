/* A window that is all card (the quit card, the picker, this computer's settings) on Linux: the desktop draws no shadow
   under a window without a title bar, so the app makes it transparent with room around the card (close.rs `card_gutter`,
   the card's `p-6`) and the card draws its own. Windows draws one itself. */

declare global {
    interface Window {
        /** Set by the app before the page runs, on Linux only (close.rs). */
        __INTENTIC_CARD_SHADOW__?: boolean;
    }
}

/** Whether this window's card draws its own shadow; the page behind it is cleared for it when it does. */
export const clearForCardShadow = (): boolean => {
    if (window.__INTENTIC_CARD_SHADOW__ !== true) {
        return false;
    }
    document.documentElement.style.background = `transparent`;
    document.body.style.background = `transparent`;
    return true;
};
