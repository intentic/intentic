import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { agentsContract } from "@intentic/sandbox-contract/contracts/agents.contract";
import type { AgentScratch, ScratchPath } from "@intentic/sandbox-contract/schemas/git/git";
import { type Implementer, ORPCError } from "@orpc/server";
import type { OrpcContext } from "../app-env.js";
import type { Services } from "../composition.js";
import { pruneEmptiedDirs } from "../git/changes/changes-index.js";
import { scratchScopeOf } from "../git/changes/scratch.js";
import type { agentLookups } from "./agent-lookups.js";
import type { IsolatedAgent } from "./registry/agents-store.js";

type AgentsImplementer = Implementer<typeof agentsContract, OrpcContext, OrpcContext>;
type Lookups = Pick<ReturnType<typeof agentLookups>, "isolatedEntryOf"> & {
    // Refuses a conversation whose turn is running (agents.routes.ts).
    readonly notRunning: (id: string) => void;
};

// THE REVIEW'S PRESSES ON SCRATCH: files a conversation's copy holds that ride no land by themselves, taken into its work
// or thrown away. Each reaches a resting conversation's live copy as it stands now, and exactly the paths named: a list
// the review drew earlier must not reach a file that has since stopped looking like scratch.

interface NamedScratch {
    readonly dir: string;
    readonly named: readonly ScratchPath[];
}

// The scratch a press names, refused whole when any of it is no longer scratch.
const scratchNamed = async (services: Services, entry: IsolatedAgent, input: AgentScratch): Promise<NamedScratch> => {
    const dir = services.agentWorktrees.worktreeDir(entry.id, input.repo);
    const scratch = await services.git.scratchOf(dir, await scratchScopeOf(input.repo, services.agentWorktrees.mainDir("root")));
    const named = scratch.filter((candidate) => input.paths.includes(candidate.path));
    const stale = input.paths.filter((path) => !named.some((candidate) => candidate.path === path));
    if (stale.length > 0) {
        throw new ORPCError("CONFLICT", { message: `no longer scratch: ${stale.join(", ")}` });
    }
    return { dir, named };
};

export const scratchRoutes = (i: AgentsImplementer, services: Services, { isolatedEntryOf, notRunning }: Lookups) => {
    // Named and acted on in the land queue, since a subagent's work going into this copy reads and writes it too, and its
    // card never says so (land/land-target.ts underLeases).
    const onScratch = async (input: AgentScratch, context: OrpcContext, act: (scratch: NamedScratch) => Promise<void>): Promise<{ ok: true }> => {
        const entry = isolatedEntryOf(input.id, context);
        notRunning(input.id);
        // Refused like a second land press, not queued behind the lease: a land reads this very index.
        if (services.conversations.landing(input.id)) {
            throw new ORPCError("CONFLICT", { message: "this agent is landing, wait for it to finish" });
        }
        if (!entry.placement.repos.some((composed) => composed.repo === input.repo)) {
            throw new ORPCError("NOT_FOUND", { message: "repo not in this agent's composition" });
        }
        if (!(await services.agentWorktrees.attached(entry.id, input.repo))) {
            throw new ORPCError("CONFLICT", { message: "this conversation's copy is gone, and its scratch went with it" });
        }
        await services.conversations.withLandLock(entry.id, async () => act(await scratchNamed(services, entry, input)));
        return { ok: true };
    };
    return {
        includeScratch: i.includeScratch.handler(async ({ input, context }) =>
            onScratch(input, context, async ({ dir, named }) => {
                if (named.some((entry) => entry.reason === "checkout")) {
                    throw new ORPCError("BAD_REQUEST", { message: "a checkout of its own cannot ride a merge; add it to the workspace as a repository" });
                }
                // Staged, not committed: the next capture commits it with the rest of the work.
                await services.git.stagePaths(
                    dir,
                    named.map((entry) => entry.path),
                );
            }),
        ),
        deleteScratch: i.deleteScratch.handler(async ({ input, context }) =>
            onScratch(input, context, async ({ dir, named }) => {
                for (const entry of named) {
                    await rm(join(dir, entry.path), { recursive: true, force: true });
                }
                await pruneEmptiedDirs(
                    dir,
                    named.map((entry) => entry.path.replace(/\/$/, "")),
                );
            }),
        ),
    };
};
