import { homePath, topPath } from "@intentic/sandbox-contract/app-routes";
import type { RouteLocationRaw } from "vue-router";
import { z } from "zod";

/* WHERE A READER WITH NOTHING TO OPEN LANDS: HOME, IN A BROWSER AND IN THE DESKTOP APP ALIKE (2026-10-26). The shell's
gate answers `/setup` for an account with no sandbox, and `/setup?sandbox=<id>` for one with a setup of its own left
unfinished (router/setupGate.ts). Both land on Home's first run (features/home/HomeNoSandbox.vue), which says what a
sandbox is, makes one on a press, and offers the unfinished one by name, finished in place in a tile of Home's rail
(features/home/newSandbox/). Nobody is moved out of Home for either: the setup page that used to answer them made a
sandbox by arriving, and in the desktop app handed its install over with This computer swapped in over the workspace; it
is gone, and its old addresses land on Home too (router/setupRoutes.ts). _(2026-10-22) The app put the reader on This
computer instead, with the workspace waiting behind it on a page saying there was nothing to open._

(2026-12-08) The desktop app no longer OPENS on this page: a launch with no sandbox to open (a first launch, a new
account's, any after a sign-out) puts the reader on This computer's Agents instead, where an agent needs no account and
no sandbox (the app's state.rs `opening`), and this page's "Open This computer" goes there too. Inside the workspace
nothing changes: a reader who comes to it with nothing to open still lands here, the only page there is in a browser. */

/**
 * The place for an account with nothing to open: Home's first run. The same address as lib/routes/firstScreens.ts
 * `HOME_PATH`, made here from the shared table since `app` sits below `lib` and may not import it back.
 */
export const NOTHING_TO_OPEN_PATH = homePath();

// The setup page's address, which the gate still names (setupGate.ts) and which lands on Home now (setupRoutes.ts).
const SETUP_PATH = topPath(`setup`);

export interface NothingToOpen {
    /** The shell gate's answer as it stands here: any setup it names is Home's first run. */
    readonly settle: <Gate extends boolean | RouteLocationRaw>(gate: Gate) => Gate | typeof NOTHING_TO_OPEN_PATH;
}

/** The gate's answer that names a setup of the reader's own (setupGate.ts `setupRedirect`): `/setup` with the row named. */
const ResumedSetup = z.object({ path: z.literal(SETUP_PATH) });

export const createNothingToOpen = (): NothingToOpen => ({
    settle: (gate) => (gate === SETUP_PATH || ResumedSetup.safeParse(gate).success ? NOTHING_TO_OPEN_PATH : gate),
});

export const nothingToOpen: NothingToOpen = createNothingToOpen();
