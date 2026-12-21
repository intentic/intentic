import type { SandboxPresence } from "../../../client/sandbox/wake/sandboxPresence";
import { desktopApp, openDesktopLink } from "../desktop";

// HOW EACH SANDBOX STANDS, TOLD TO THE DESKTOP APP FOR THIS COMPUTER'S RAIL (2026-12-21). Both faces of the app list the
// same sandboxes, but only the workspace's page can ask one anything: a window on a folder of this computer reaches
// loopback and the app, and every daemon refuses its origin. So the workspace says what it reads, the app keeps it
// (desktop-app presence.rs) and a local window draws that (localHost.ts `presence`): one reading, worn by both rails, and
// a press on This computer takes no dot and no count off them.

/** One sandbox as a rail's tile wears it (the app's presence.rs `Presence`). */
export interface DesktopPresence {
    readonly id: string;
    readonly presence: SandboxPresence;
    /** How many cards wait for the reader there; left out until it has answered once. */
    readonly needsYou?: number | undefined;
    /** How many of its agents work, as its last answer said. */
    readonly working?: number | undefined;
}

/** Whether this app carries it: only the workspace of a build that says so (its scripts.rs `presence`), and never the face
 *  on this computer's own sandboxes (local.ts `sandboxFace`), whose list is not the account's. */
export const desktopTakesPresence = (): boolean => desktopApp()?.presence === true && window.__INTENTIC_SANDBOX_FACE__ !== true;

const desktopPresenceLink = (rows: readonly DesktopPresence[]): string =>
    `intentic://presence?${new URLSearchParams({
        list: JSON.stringify(rows.map(({ id, presence, needsYou, working }) => ({ id, presence, needsYou, working }))),
    }).toString()}`;

// allow(module-state): the last list handed over, so a poll that found nothing new sends nothing
let sent: string | undefined;

/** Tells the app how the sandboxes stand, when that changed since it was last told. */
export const announceDesktopPresence = (rows: readonly DesktopPresence[]): void => {
    if (!desktopTakesPresence()) {
        return;
    }
    const link = desktopPresenceLink(rows);
    if (link !== sent) {
        sent = link;
        openDesktopLink(link);
    }
};
