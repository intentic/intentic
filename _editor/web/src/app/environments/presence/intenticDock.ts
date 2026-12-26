import type { DockApp, DockView } from "../localHost/dockHost";
import { desktopApp, openDesktopLink } from "../desktop";

// THE DOCK OF INTENTIC OS'S SCREEN, SEEN FROM A SANDBOX'S PAGE (the app's dock.rs). It holds the views and apps of what its
// reader put there, and is drawn by the app, whether or not a page of any of them is up: so each page says what its sandbox
// has to go to, and an app pressed there that opens on this screen is opened by the page, which can ask its sandbox to.

/** Whether this screen has one. */
export const screenHasDock = (): boolean => desktopApp()?.dock === true;

/** What `sandbox` has for it from now on; what is left out stays as it was said last. */
export const offerToDock = (sandbox: string, offer: { readonly views?: readonly DockView[]; readonly apps?: readonly DockApp[] }): void => {
    if (screenHasDock()) {
        const said = new URLSearchParams({ sandbox });
        for (const [name, list] of Object.entries(offer)) {
            said.set(name, JSON.stringify(list));
        }
        openDesktopLink(`intentic://dock?${said.toString()}`);
    }
};

const hear = <T>(name: string, read: (detail: unknown) => T | undefined, heard: (said: T) => void): (() => void) => {
    const listen = (event: Event): void => {
        const said = event instanceof CustomEvent ? read(event.detail) : undefined;
        if (said !== undefined) {
            heard(said);
        }
    };
    window.addEventListener(name, listen);
    return () => window.removeEventListener(name, listen);
};

/** Hears which sandboxes are in it: as this page first offers something, and whenever that changes. */
export const onDocked = (heard: (sandboxes: readonly string[]) => void): (() => void) =>
    hear(`intentic-docked`, (detail) => (Array.isArray(detail) ? detail.filter((id) => typeof id === `string`) : undefined), heard);

/** Hears the key of each app of this page's sandbox that was pressed there and opens on this screen. */
export const onDockOpen = (heard: (key: string) => void): (() => void) =>
    hear(
        `intentic-dock-open`,
        (detail) => {
            const key = (detail as { readonly key?: unknown } | null)?.key;
            return typeof key === `string` ? key : undefined;
        },
        heard,
    );
