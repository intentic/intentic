import { access, constants } from "node:fs/promises";
import { join } from "node:path";

// Whether a binary is present in this image: core vs. standard packs (image/packs.ts) put codex, opencode and
// cli-proxy-api on some images and not others. Read straight off PATH rather than spawning `command -v`. What is found
// is kept for the daemon's life, since PATH is fixed at container start; a miss is not, since a binary can be installed
// into a running sandbox.
const pathCache = new Map<string, Promise<string | undefined>>();

const probe = async (binary: string): Promise<string | undefined> => {
    for (const dir of (process.env["PATH"] ?? "").split(":").filter((entry) => entry !== "")) {
        const candidate = join(dir, binary);
        const executable = await access(candidate, constants.X_OK).then(
            () => true,
            () => false,
        );
        if (executable) {
            return candidate;
        }
    }
    return undefined;
};

// Resolves `binary` to its absolute path on PATH, or undefined if this image doesn't carry it; for callers that need
// the path itself, such as the Codex adapter spawning the pack's app-server binary.
export const resolveOnPath = (binary: string): Promise<string | undefined> => {
    const known = pathCache.get(binary);
    if (known !== undefined) {
        return known;
    }
    const found = probe(binary).then((path) => {
        if (path === undefined) {
            pathCache.delete(binary);
        }
        return path;
    });
    pathCache.set(binary, found);
    return found;
};

// Yes/no form of resolveOnPath, for callers that only need to know whether to spawn a helper.
export const onPath = async (binary: string): Promise<boolean> => (await resolveOnPath(binary)) !== undefined;
