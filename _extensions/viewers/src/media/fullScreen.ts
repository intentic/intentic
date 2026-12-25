// Filling the screen with one element, turned the way its picture is. A browser turns itself when asked to; the Android
// app's webview cannot be, so the app reads `data-wide` off the element and turns its own window (web/FullScreen.kt).

// Typed here because TypeScript's DOM library leaves `lock` out: Safari has no such method, and an older engine no orientation.
type Turnable = ScreenOrientation & { readonly lock?: (orientation: `landscape` | `portrait`) => Promise<void> };

/** Resolves once `element` fills the screen; rejects where the page may not take it. */
export const fillScreen = async (element: HTMLElement, wide: boolean): Promise<void> => {
    element.dataset[`wide`] = String(wide);
    // Only while it does: the app asks the page which way to turn before the page itself knows what fills it.
    const unmark = (): void => {
        if (document.fullscreenElement !== element) {
            document.removeEventListener(`fullscreenchange`, unmark);
            delete element.dataset[`wide`];
        }
    };
    document.addEventListener(`fullscreenchange`, unmark);
    await element.requestFullscreen().finally(unmark);
    // allow(silent-catch): a desktop, or a phone that will not be turned, shows it the way it is held.
    await (screen.orientation as Turnable | undefined)?.lock?.(wide ? `landscape` : `portrait`).catch(() => undefined);
};
