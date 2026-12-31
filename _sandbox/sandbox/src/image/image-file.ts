import { existsSync } from "node:fs";

// What the image carries (a binary, a file beside it) does not move while the daemon lives, so one look that found it
// stands. One not found is looked at again, since a tool can be installed into a running sandbox, as on-path.ts has it.
const found = new Set<string>();

/** Whether the image carries `path`, for a caller that cannot wait; one that can asks `pathExists`. */
export const imageCarries = (path: string): boolean => {
    if (found.has(path)) {
        return true;
    }
    // allow(daemon-sync-io): a file of the image, looked at once and remembered
    if (!existsSync(path)) {
        return false;
    }
    found.add(path);
    return true;
};
