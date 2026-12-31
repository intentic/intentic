import type { Fence } from "@intentic/sandbox-contract/policy/fence-paths";
import { pathExists } from "@intentic/base/fs";
import { ORPCError } from "@orpc/server";
import type { OrpcContext } from "../app-env.js";
import { callerFence } from "../auth/caller-fence.js";
import { provenanceOf, refuseUnlessListed } from "../auth/fleet-scope.js";
import type { Services } from "../composition.js";
import { refuseFenced } from "./layout/workspace-fence.js";
import { scopedTarget, workspaceRootFor } from "./layout/workspace-scope.js";
import { type DownloadItem, type DownloadPlan, nameSelection } from "./files/download/workspace-download.js";
import type { ReadScope } from "./layout/branch-view.js";

// The questions every workspace read asks of its caller before a path reaches the resolver, shared by the workspace's
// routes (workspace.routes.ts) and the tickets that stand in for a bearer (workspace-tickets.routes.ts), so the two
// cannot disagree on who may look where.
export const workspaceReads = (services: Pick<Services, "agents" | "workspaceScope" | "boot">) => {
    // The caller's own fence, read per request so a change of folders lands on the very next one rather than at next sign-in.
    const fenceFor = async (context: OrpcContext): Promise<Fence> => callerFence(context.actor.reach);
    // A conversation's checkout is its own. A caller who may not see the conversation may not read out of it either,
    // or every fence would have a second door marked with somebody else's id.
    // Files open before the conversations are loaded, and until they are an id nobody may read looks like one nobody has:
    // so a copy, a branch's too, is asked about once they are.
    const refuseUnseenCopy = async (context: OrpcContext, { agent, branch }: ReadScope): Promise<void> => {
        const held = agent === undefined && branch === undefined ? undefined : await services.boot.admitted("agents");
        if (held !== undefined) {
            throw new ORPCError("SERVICE_UNAVAILABLE", { message: held });
        }
        if (agent === undefined) {
            return;
        }
        const entry = services.agents.entry(agent);
        // An unknown id stays NOT_FOUND from the scope resolver; saying FORBIDDEN here would answer whether it exists.
        if (entry !== undefined) {
            refuseUnlessListed(context.actor.reach, provenanceOf(entry));
        }
    };
    // Every scoped read asks both questions before a path reaches the resolver: whose copy, and whether this caller
    // may look there at all. A branch is read by whoever may read the shared tree, behind the same fence: it is the
    // same workspace at another commit, nobody's own copy.
    const scopedRead = async (context: OrpcContext, scope: ReadScope, relPath: string) => {
        await refuseUnseenCopy(context, scope);
        const fence = await fenceFor(context);
        refuseFenced(fence, relPath);
        return scopedTarget(services.workspaceScope, scope, relPath, fence);
    };
    return { fenceFor, refuseUnseenCopy, scopedRead };
};

/** A selection of files and folders as this caller may take it out of the workspace, each path resolved now; a 404 names the one that is gone. */
export const downloadPlan = async (services: Pick<Services, "agents" | "workspaceScope" | "boot">, context: OrpcContext, scope: ReadScope, paths: readonly string[]): Promise<DownloadPlan> => {
    const { fenceFor, scopedRead } = workspaceReads(services);
    const { names, filename } = nameSelection(paths, "workspace");
    const items: DownloadItem[] = [];
    for (const [path, name] of names) {
        const { target, shared } = await scopedRead(context, scope, path);
        if (!(await pathExists(target))) {
            throw new ORPCError("NOT_FOUND", { message: `${path} is not there any more` });
        }
        items.push({ target, name, root: shared ? services.workspaceScope.main : await workspaceRootFor(services.workspaceScope, scope) });
    }
    // Kept with the plan: a folder's links are followed only when the archive is made.
    return { items, filename, fence: await fenceFor(context) };
};
