import "@intentic/testing/dom";
import { followOnScreen, onScreen } from "./onScreen";

// The app's own word beside the document's: a Windows webview hidden in the tray still calls its document visible.
it(`is off screen while either the app or the document says so, and takes nothing from a detail of another shape`, () => {
    let visibility: DocumentVisibilityState = `visible`;
    Object.defineProperty(document, `visibilityState`, { configurable: true, get: () => visibility });
    const say = (detail: unknown): boolean => {
        window.dispatchEvent(new CustomEvent(`intentic-desktop-shown`, { detail }));
        return onScreen.value;
    };
    const turn = (state: DocumentVisibilityState): boolean => {
        visibility = state;
        document.dispatchEvent(new Event(`visibilitychange`));
        return onScreen.value;
    };
    followOnScreen();
    expect([say({ shown: false }), say({ shown: true }), turn(`hidden`), turn(`visible`), say({ shown: `no` }), say(null)]).toEqual([false, true, false, true, true, true]);
});
