import { afterPaint } from "../afterPaint";
import { desktopVersion, openDesktopLink } from "../../app/environments/desktop";
import { nativeTakesBack } from "../../app/environments/nativeApp";

// THE FIRST SCREEN, SAID TO THE APP ONCE IT IS DRAWN (2026-11-29). The desktop app builds a face (This computer's window,
// the workspace) the first time a press asks for it, under the face on screen, and swaps it in once its page says the
// screen it will be seen with is drawn (the app's windows.rs `when_drawn`). It used to swap on the bar's `ready`, which
// WindowControls sends as the page's root mounts, before the route's shell has drawn anything. Recorded at 240 fps on
// Windows, the first press on This computer then showed the page's bare background with the window's three buttons on it
// for 116 ms, then a rail with no sandbox on it for 340 ms more, where every later press showed the screen whole.
//
// So the page says `drawn` once its first route has mounted (App.vue), every part of that screen that would otherwise
// come in a moment later has let go (`holdFirstScreenUntil`), and a frame of it has been painted. `ready` promises it
// (`screen=later`): an app waits for a `drawn` only from a page that said one follows, and an app from before the verb
// drops the link. Outside an app nothing is said.
//
// The Android app waits for its page's screens the same way, the first one with these holds (nativeDrawn.ts).

// The longest the page holds its first screen back for its parts, from its first route mounting: a part whose wait never
// ends (a sidecar that never says hello) must not hold the app's press for good. The app has a cap of its own.
const LONGEST_MS = 3_000;
// In the Android app nothing waits on a press meanwhile, and the cover says it is loading: the page may take its time.
const LONGEST_NATIVE_MS = 8_000;

// allow(module-state): one page, one first screen
let routeMounted = false;
// allow(module-state): parts of the first screen still coming
let holds = 0;
// allow(module-state): whether `drawn` has been said, once per page
let said = false;
let drawn: () => void = () => undefined;
/** Resolves once the first screen is drawn, inside an app; never outside one, where nothing waits for it. */
export const firstScreen = new Promise<void>((resolve) => (drawn = resolve));
// allow(module-state): the cap on the holds, from the route mounting
let cap: ReturnType<typeof setTimeout> | undefined;

const inDesktop = (): boolean => desktopVersion() !== undefined;
const inApp = (): boolean => inDesktop() || nativeTakesBack();

const say = async (): Promise<void> => {
    if (said) {
        return;
    }
    said = true;
    clearTimeout(cap);
    // Two painted frames: the one with the screen in it, and one for it to have reached the compositor.
    await afterPaint();
    await afterPaint();
    if (inDesktop()) {
        openDesktopLink(`intentic://window?do=drawn`);
    }
    drawn();
};

const settle = (): void => {
    if (routeMounted && holds === 0) {
        void say();
    }
};

/** The bar is up, and the first screen will be said when drawn (WindowControls.vue, as it mounts). */
export const announceBarReady = (): void => {
    if (inDesktop()) {
        openDesktopLink(`intentic://window?do=ready&screen=later`);
    }
};

/**
 * Holds the first screen back until `drawn` settles, either way: a part of it that would otherwise come in a moment after
 * the screen is shown (the rail's sandboxes, the chat's column). Called while that screen is being built, before its
 * route has finished mounting; once the screen is said, or LONGEST_MS after its route mounted, a hold changes nothing.
 */
export const holdFirstScreenUntil = (drawn: Promise<unknown>): void => {
    if (said || !inApp()) {
        return;
    }
    holds += 1;
    const release = (): void => {
        holds -= 1;
        settle();
    };
    drawn.then(release, release);
};

/** The first route's components have mounted (App.vue): the screen is drawn once its parts have let go. */
export const firstRouteMounted = (): void => {
    if (routeMounted || !inApp()) {
        return;
    }
    routeMounted = true;
    cap = setTimeout(() => void say(), inDesktop() ? LONGEST_MS : LONGEST_NATIVE_MS);
    settle();
};
