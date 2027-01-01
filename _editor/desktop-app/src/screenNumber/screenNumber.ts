// WHICH SCREEN IS WHICH (src-tauri/src/shell/identify.rs shows it for a moment, ScreenNumber.vue draws it): the number a
// screen has on the map in System settings (systemSettings/ScreenMap.vue), on that screen.

declare global {
    interface Window {
        /** This window says the number of the screen it is on. */
        __INTENTIC_SCREEN_NUMBER__?: number;
    }
}

export const readScreenNumber = (): number | undefined => window.__INTENTIC_SCREEN_NUMBER__;
