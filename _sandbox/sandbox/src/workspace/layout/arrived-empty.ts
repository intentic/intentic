import { readdirSync } from "node:fs";
import { REFERENCE_DIR } from "@intentic/workspace-ignore";

// Whether disk content, not git history, is empty: a handed-in checkout has no history either but is not empty. Dotted
// entries are the daemon's own and are skipped, so a pool machine's volume, whose one boot wrote only those, reads as
// empty to the person who claims it. Asked once at composition, before this daemon writes anything.
export const workspaceArrivedEmpty = (root: string): boolean => {
    try {
        // allow(daemon-sync-io): boot-only, one listing at composition, before the daemon serves anything
        return readdirSync(root).every((entry) => entry.startsWith(".") || entry === REFERENCE_DIR);
    } catch {
        // allow(silent-catch): no workspace root to read is not a workspace to fill, and the boot step that makes it says why
        return false;
    }
};
