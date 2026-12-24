import { statSync } from "node:fs";
import { basename } from "node:path";

/* THE OWNER'S SCREEN, WHEREVER THIS SANDBOX RUNS (2026-12-22). One path in every sandbox: a Wayland socket on the computer
   it runs on, in a folder that computer mounts read-only. An app started on it (bin/on-screen) opens a window of that
   computer's own, with no picture streamed and nothing installed there. Two hosts serve it:
   - Intentic OS: a listener of this sandbox's own in the compositor (ic's os/screen.rs), which frames its windows.
   - Windows, for a sandbox on Intentic's own engine: WSLg, the Wayland server WSL runs for that engine's distro, whose
     windows Windows shows among its own (ic's engine/screen.blood). Only the Wayland socket is mounted, never WSLg's X
     display, which would let one sandbox read another's windows and keys.
   Anywhere else there is no socket, and an app opens on the sandbox's own desktop, streamed into a Browsers tab. */
export const SCREEN_SOCKET = "/run/intentic/screen/wayland-0";

// The one window on the owner's screen an agent can read and act in (2026-12-07): a Chromium-family browser this sandbox
// shows there, through the DevTools port bin/on-screen gives it. The rest of the screen stays out of reach.
export const ON_SCREEN_BROWSER =
    "The one exception is a browser this sandbox shows there (`on-screen chromium`, or google-chrome, brave, microsoft-edge; the owner can also open it from their screen's launcher): `on-screen --devtools` prints its DevTools port, and the `browser` server's browser_connect with that port drives the window the owner sees, by ref, on the sites the owner lets agents use (in Intentic, under Sandbox ▸ Access ▸ Allowed): nothing until they allow one, and a refused site is not retried. It keeps what the owner signs into there, so act in it only for what they asked. Nothing else on their screen can be seen or driven.";

// Read when the desktop is described, not at daemon startup: sway can restart while the sandbox keeps running.
export const onScreenGuidance = (socket: string = SCREEN_SOCKET): string => {
    try {
        return statSync(socket).isSocket()
            ? ` When the owner asks to have an app on their own screen, run \`on-screen <command>\` (\`on-screen --x11 <command>\` for one that speaks only X11); you cannot see or screenshot it there, so check it on your own desktop first. ${ON_SCREEN_BROWSER}`
            : "";
    // allow(silent-catch): a missing or inaccessible host screen is not offered to the agent
    } catch {
        // No mount, a stopped session or an inaccessible socket all mean there is no owner's screen to offer.
        return "";
    }
};

// THE BROWSERS `on-screen` STARTS DRIVABLE: the same names as its own `case` (bin/on-screen), by the command's file name.
// `chrome` is the sandbox's own Chromium (Playwright's build), as Google's binary is also named.
const CHROMIUM_FAMILY = /^(?:chrome|chromium|chromium-browser|google-chrome(?:-stable|-beta|-unstable)?|brave|brave-browser(?:-stable|-beta|-nightly)?|microsoft-edge(?:-stable|-beta|-dev)?)$/;

/** Whether `on-screen` starts this command with a DevTools port the sandbox's agent can connect to. Pure. */
export const drivableBrowser = (argv: readonly string[]): boolean => argv[0] !== undefined && CHROMIUM_FAMILY.test(basename(argv[0]));
