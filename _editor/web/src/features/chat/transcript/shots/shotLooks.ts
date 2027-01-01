import { STATE_DIR } from "@intentic/constants";
import { lazyByPath } from "../../../../client/sandbox/lazyByPath";
import { SandboxHttpError } from "../../../../client/sandbox/sandboxHttpError";
import { forgetPicture, renditionBlob } from "../../../../models/workspace/home/thumbnails";
import { agentScope } from "../../../../app/workspaceScope";
import { judgeShot } from "./judgeShot";
import { GONE, type ShotLook, UNJUDGED } from "./shotLook";

// Each shot's look (shotLook.ts), read off the daemon's `tile` rendition: the whole picture inside 256 px, a few KB,
// where the strip's rendition is cut from the top and would call a tall page plain for its empty header.

// Final answers that there is nothing to draw: bad path, no access, no such file, its checkout cleaned up.
const NOT_THERE = new Set([400, 403, 404, 412]);
// Final answers that the daemon draws no rendition of it (too big, an SVG): judged nothing, so it shows as it would have.
const NOT_RENDERED = new Set([413, 415]);

const looks = lazyByPath(async (key: string): Promise<ShotLook> => {
    // SAFETY: every key is written by shotLook below, as JSON of exactly this pair.
    const [scope, path] = JSON.parse(key) as [string | null, string];
    let blob: Blob;
    try {
        blob = await renditionBlob(agentScope(scope ?? undefined), path, `tile`);
    } catch (error) {
        if (error instanceof SandboxHttpError && NOT_THERE.has(error.status)) {
            return GONE;
        }
        if (error instanceof SandboxHttpError && NOT_RENDERED.has(error.status)) {
            return UNJUDGED;
        }
        // Anything else is lazyByPath's to retry.
        throw error;
    }
    return judgeShot(blob);
});

// A shot's look, starting its read on first ask; undefined while it is on its way. The sandbox's own state is one
// directory every checkout shares, so a shot in it is one entry whatever the scope.
const lookKey = (scope: string | undefined, path: string): string => JSON.stringify([path.startsWith(`${STATE_DIR}/`) ? null : (scope ?? null), path]);

export const shotLook = (scope: string | undefined, path: string): ShotLook | undefined => looks.get(lookKey(scope, path));

// A shot taken anew under the same name is drawn and judged again: what was held of it is the picture before it.
export const forgetShot = (scope: string | undefined, path: string): void => {
    forgetPicture(agentScope(scope), path);
    looks.drop(lookKey(scope, path));
};
