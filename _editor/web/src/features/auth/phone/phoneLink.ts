import type { LocationQuery } from "vue-router";
import { toTop } from "../../../lib/routes/links";

// THE LINK THE CODE CARRIES, both ends of it: Intentic OS's screen writes it (phoneSignIn.ts), and /desktop-auth reads it on
// the reader's phone (DesktopAuth.vue). Its mark, `phone=1`, is what tells the page it is not in a browser of the computer
// that asked.

/** The absolute address of /desktop-auth for one attempt, on the asking page's own origin and base. Pure. */
export const phoneSignInLink = (origin: string, base: string, state: string, challenge: string): string =>
    new URL(`${base.replace(/\/$/, ``)}${toTop(`desktopAuth`, {}, { state, challenge, phone: `1` })}`, origin).toString();

/** Opened on the reader's phone from that code. The computer that asked finds the hand-off on the platform by itself, so no
 *  `intentic://` link goes back (a phone has no app to take it, and its browser calls the address invalid), and the page
 *  speaks of that computer rather than of an app on this device. Pure. */
export const openedOnPhone = (query: LocationQuery): boolean => query[`phone`] === `1`;
