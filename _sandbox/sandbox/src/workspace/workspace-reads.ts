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
export const workspaceReads = (services: Pick<Services, "agents" | "workspaceScope">) => {
    // The caller's own fence, read per request so a change of folders lands on the very next one rather than at next sign-in.
    const fenceFor = async (context: OrpcContext): Promise<Fence> => callerFence(context.actor.reach);
    // A conversation's checkout is its own. A caller who may not see the conversation may not read out of it either,
    // or every fence would have a second door marked with somebody else's id.
    const refuseUnseenAgent = (context: OrpcContext, agent: string | undefined): void => {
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
        refuseUnseenAgent(context, scope.agent);
        refuseFenced(await fenceFor(context), relPath);
        return scopedTarget(services.workspaceScope, scope, relPath);
    };
    return { fenceFor, refuseUnseenAgent, scopedRead };
};

/** A selection of files and folders as this caller may take it out of the workspace, each path resolved now; a 404 names the one that is gone. */
export const downloadPlan = async (services: Pick<Services, "agents" | "workspaceScope">, context: OrpcContext, scope: ReadScope, paths: readonly string[]): Promise<DownloadPlan> => {
    const { scopedRead } = workspaceReads(services);
    const { names, filename } = nameSelection(paths, "workspace");
    const items: DownloadItem[] = [];
    for (const [path, name] of names) {
        const { target, shared } = await scopedRead(context, scope, path);
        if (!(await pathExists(target))) {
            throw new ORPCError("NOT_FOUND", { message: `${path} is not there any more` });
        }
        items.push({ target, name, root: shared ? services.workspaceScope.main : await workspaceRootFor(services.workspaceScope, scope) });
    }
    return { items, filename };
};
