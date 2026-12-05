import type { SignInOptions } from "@intentic/api-contract";
import { desktopApp } from "../../app/environments/desktop";

// THE WAYS IN ON INTENTIC OS'S SCREEN (2026-12-05). There the desktop app is the whole screen and the machine carries no
// browser, so Google's sign-in, which refuses embedded webviews and so has always been handed to the browser from the
// app (environments/desktop.ts `signInThroughBrowser`), has nowhere to finish. Every sign-in surface that can show there
// reads its ways in through here: the emailed code, always, and never Google.

/** What a sign-in surface offers here: the platform's ways in, less what this screen cannot finish. */
export interface WaysIn {
    readonly google: boolean;
    readonly email: boolean;
    /** The platform offers Google and this screen leaves it out, which the surface says, so a reader looking for it knows
     *  why it is gone. */
    readonly googleWithheld: boolean;
}

/** Whether this page is Intentic OS's screen, as the app says before the page loads (shell/os/osShell.ts `osShell`,
 *  which nothing below the shell may import). */
export const onOsScreen = (): boolean => desktopApp()?.osShell === true;

/** The ways in `options` leaves this screen (`osScreen`, [onOsScreen]). Elsewhere, the platform's as they are; on Intentic
 *  OS's screen the emailed code alone, even from a platform that says it offers Google only (GOOGLE_ONLY, also what an
 *  unanswered ask reads as), since an empty sign-in would leave no way in at all. Pure. */
export const waysInHere = (options: SignInOptions, osScreen: boolean): WaysIn =>
    osScreen
        ? { google: false, email: true, googleWithheld: options.google }
        : { google: options.google, email: options.email, googleWithheld: false };
