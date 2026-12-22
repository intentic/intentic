import { access } from "node:fs/promises";
import { join } from "node:path";
import { ORPCError } from "@orpc/server";
import type { Caller } from "../auth/auth.js";
import { callerEditFence } from "../areas/area-scope.js";
import type { Services } from "../composition.js";
import { resolveWorkspacePath } from "./files/workspace-files-paths.js";
import { fenceOpens } from "./layout/workspace-fence.js";

// Where taking files another sandbox handed this one writes them (s2s/messages/messages.routes.ts), or the refusal:
// inside the workspace, outside its locked state, within the caller's fence, and onto no file already there. Copying never
// overwrites: a name already in the folder refuses the whole take.

export const takeTarget = async (
    services: Pick<Services, "workspace" | "areas">,
    caller: Caller | undefined,
    dest: string,
    names: readonly string[],
    what: string,
): Promise<string> => {
    const resolved = await resolveWorkspacePath(services.workspace.root, dest);
    if (resolved.kind !== "inside") {
        throw new ORPCError("BAD_REQUEST", { message: `${dest} is not a folder of this workspace ${what} can be taken into` });
    }
    const fence = callerEditFence(await services.areas.list(), caller);
    if (!fenceOpens(fence, resolved.realRel)) {
        throw new ORPCError("FORBIDDEN", { message: "outside your access to this workspace" });
    }
    for (const name of names) {
        // allow(silent-catch): a file that cannot be reached is one that is not there, which is what this asks.
        const there = await access(join(resolved.path, name)).then(() => true, () => false);
        if (there) {
            throw new ORPCError("CONFLICT", { message: `${dest} already holds ${name}: take it into another folder` });
        }
    }
    return resolved.path;
};
