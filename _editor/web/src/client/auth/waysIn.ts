import type { SignInOptions } from "@intentic/api-contract";
import { desktopApp } from "../../app/environments/desktop";

// THE WAYS IN ON INTENTIC OS'S SCREEN (2026-12-05). There the desktop app is the whole screen and the machine carries no
// browser, so Google's sign-in, which refuses embedded webviews and so has always been handed to the browser from the
// app (environments/desktop.ts `signInThroughBrowser`), has nowhere to finish. Every sign-in surface that can show there
// reads its ways in through here: the emailed code, always, and Google only through the reader's phone, which scans a
// code on the screen and finishes Google's sign-in in its own browser (features/auth/phone/phoneSignIn.ts, 2026-12-21).
// _(2026-12-05 to 2026-12-21) Google was left out with a line saying why. An account bound to its sandboxes by Google
// signed in by email, then met its own sandbox's wall, which asks for a Google proof the screen had no way to get._

/** What a sign-in surface offers here: the platform's ways in, as this screen can finish them. */
export interface WaysIn {
    /** Google's own sign-in, in this window or handed to the machine's browser. */
    readonly google: boolean;
    readonly email: boolean;
    /** Google through the reader's phone (features/auth/phone/PhoneSignIn.vue): the platform offers Google and this screen
     *  has no browser to finish it in. */
    readonly phone: boolean;
}

/** Whether this page is Intentic OS's screen, as the app says before the page loads (shell/os/osShell.ts `osShell`,
 *  which nothing below the shell may import). */
export const onOsScreen = (): boolean => desktopApp()?.osShell === true;

/** The ways in `options` leaves this screen (`osScreen`, [onOsScreen]). Elsewhere, the platform's as they are; on Intentic
 *  OS's screen Google through the phone where the platform offers it, and the emailed code always, even from a platform
 *  that says it offers Google only (GOOGLE_ONLY, also what an unanswered ask reads as), since a phone may not be at hand.
 *  Pure. */
export const waysInHere = (options: SignInOptions, osScreen: boolean): WaysIn =>
    osScreen
        ? { google: false, email: true, phone: options.google }
        : { google: options.google, email: options.email, phone: false };
