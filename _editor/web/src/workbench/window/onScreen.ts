import { focusManager } from "@tanstack/vue-query";
import { computed, type ComputedRef, ref, watch } from "vue";
import { followClockVisibility } from "@intentic/ui/async";
import { followUseVisibility } from "../../client/sandbox/recentSandboxes";
import { followPushVisibility } from "../../lib/pushInvalidation";
import { attend, attended } from "./attended";

// Whether this window's document is visible (document.visibilityState), gating idle reporting to the sandbox and, with
// the reader in the app (models/fleet/readInFront.ts), the open chat's "Updated" badge; each window answers for itself.
// An occluded but not minimized window still counts as visible, since the browser only reports hidden for a minimized
// window or a background tab.
//
// Inside the desktop app the app says it too (desktop-app shown.rs): on Windows the webview reports "visible" for a
// window hidden in the tray or minimised, which left the sandbox believing the reader was watching all day and holding
// back every push to their phone. A window the app says nothing about is shown, as it was before the app said anything.

const DESKTOP_SHOWN_EVENT = `intentic-desktop-shown`;

interface DesktopShownEvent {
    /** The window is up: not minimised, nor in the tray. */
    readonly shown: boolean;
    /** The workspace's page alone: a window on this computer is on screen, drawing what this page reads of the sandboxes.
     *  Absent from an app older than its `presence` (app/environments/desktop.ts). */
    readonly mirrored?: boolean;
}

// this window's own visibility
const visible = ref(true);
// whether the desktop app says this window is on screen; it only ever narrows the document's word
const shown = ref(true);

export const onScreen: ComputedRef<boolean> = computed(() => visible.value && shown.value);

// whether the desktop app says a window on this computer draws what this page reads
const drawnByLocal = ref(false);

/**
 * Whether what this page reads of the sandboxes is looked at anywhere: on this page, or on This computer's rail, which
 * the desktop app draws in this page's place out of what this page tells it (presence/desktopPresence.ts). For those
 * readings alone: everything else about a page out of sight goes by `onScreen`.
 */
export const mirrored: ComputedRef<boolean> = computed(() => onScreen.value || drawnByLocal.value);

// Bringing the window back is using the app, before anything in it is touched; said at once, so the return reads one time.
watch(onScreen, (seen) => (seen ? attend() : undefined), { flush: `sync` });

// Whether this window reads as it goes: on screen, with somebody using the app. On screen and left alone, it looks once a
// minute instead (unattendedReads.ts).
const reading = computed(() => onScreen.value && attended.value);

// A push reads nothing while the window is out of sight or left alone (lib/pushInvalidation.ts); told from here, since
// lib may not import the workbench. The kit's readout clocks (useNow) stand still out of sight alone: they ask nobody.
followPushVisibility(reading);
followClockVisibility(onScreen);
// And a sandbox is used where its page is looked at, which the client below may not ask from here either.
followUseVisibility(onScreen);

// Vue Query's own idea of "seen", which gates every `refetchInterval` (no read while unfocused) and refetches what went
// stale on the way back: by default the document's visibility alone, which a window the desktop app hid in the tray
// never loses, so its kept polls went on reading all day, and nor does one on screen that nobody uses. Only a change is
// said, so loading this module refetches nothing; a window that starts hidden says so at once.
focusManager.setEventListener((setFocused) => {
    if (!reading.value) {
        setFocused(false);
    }
    return watch(reading, (now) => setFocused(now));
});

/** The app's word on whether this window is shown, and whether a window on this computer draws what it reads; exported
 *  for tests, which have no app to say it. */
export const receiveDesktopShown = (said: boolean, local = false): void => {
    shown.value = said;
    drawnByLocal.value = local;
};

if (typeof document !== `undefined`) {
    const sync = (): void => {
        visible.value = document.visibilityState === `visible`;
    };
    document.addEventListener(`visibilitychange`, sync);
    sync();
    window.addEventListener(DESKTOP_SHOWN_EVENT, (event) => {
        // SAFETY: only the app dispatches this event, with `{ shown }` (shown.rs); a detail without a boolean there
        // matches neither branch below and says nothing.
        const detail = (event as CustomEvent<Partial<DesktopShownEvent> | null>).detail;
        const said = detail?.shown;
        if (said === true || said === false) {
            receiveDesktopShown(said, detail?.mirrored === true);
        }
    });
}
