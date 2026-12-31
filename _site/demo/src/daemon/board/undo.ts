import type { AgentUndoResult, LandedUpdate, LandedUpdates } from "@intentic/sandbox-contract/schemas/agent-undo";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import type { SandboxHandlerInput } from "@intentic/sandbox-contract/protocol/procedure-types";
import { refuse } from "@intentic/contract-serve";
import { RELEASE_NOTES_AGENT_ID } from "../../fixture/fleet";
import { landedPaths, takeOutLanded } from "../../fixture/workspace";
import { reopen } from "../git/gitIndex";
import { inTime, PACE } from "../git/pace";
import { listeners, OWNER, patchAgent, roster } from "./roster";
import { refuseWhileRunning } from "./review";

// Undo on a landed card, as the sandbox answers it (its conversations/land/undo/): what each has landed, one update at a
// time, and this page load's presses on them. Land again puts back what a press took out.

const minutes = (count: number): number => count * 60_000;

// Worked on in three rounds, the newest not in a commit yet; every other landed card brought its work in one.
const ROUNDS: Readonly<Record<string, (at: number) => LandedUpdate[]>> = {
    [RELEASE_NOTES_AGENT_ID]: (at) => [
        { key: `notes-3`, title: `Draft the release notes for 2.4`, at, files: 1, repos: [`docs`], committed: false },
        { key: `notes-2`, title: `docs(releases): group the fixes by app`, at: at - minutes(22), files: 2, repos: [`docs`], committed: true },
        {
            key: `notes-1`,
            title: `docs(releases): add the 2.4 page and link it from the changelog`,
            at: at - minutes(58),
            files: 4,
            repos: [`docs`, `web`],
            committed: true,
            with: [{ id: `sub-bold-reef-3c4d`, title: `Summarise the breaking changes` }],
        },
    ],
};
// The card whose work something later was built on: its undo is refused, naming the file.
const BUILT_ON: Readonly<Record<string, AgentUndoResult>> = {
    cnv_busy_done_exports: { undone: false, conflicts: [{ repo: `api`, clean: 4, mainBranch: `main`, paths: [{ path: `src/exports/stream.ts`, reason: `diverged` }] }] },
};

const undone = new Map<string, Set<string>>();

const cardOf = (id: string): AgentSummary => roster.agents.find((agent) => agent.id === id) ?? refuse(`No such conversation.`, 404);

const everyUpdate = (id: string): LandedUpdate[] => {
    const card = cardOf(id);
    const at = card.updatedAt;
    return ROUNDS[id]?.(at) ?? [{ key: `${id}-1`, title: card.title ?? id, at, files: card.diff?.files ?? 1, repos: [`web`], committed: false }];
};

const standing = (id: string): LandedUpdate[] => everyUpdate(id).filter(({ key }) => undone.get(id)?.has(key) !== true);

const treeMoved = (id: string): void => {
    const paths = landedPaths(id);
    reopen(paths);
    for (const listener of listeners) {
        listener({ kind: `workspaceChanged`, paths });
    }
};

export const landedUpdates = ({ id }: SandboxHandlerInput<`agents`, `landedUpdates`>): LandedUpdates => ({
    updates: cardOf(id).undoable === true ? standing(id) : [],
});

export const undoLanded = ({ id, updates }: SandboxHandlerInput<`agents`, `undo`>): AgentUndoResult | Promise<AgentUndoResult> => {
    refuseWhileRunning(id);
    return inTime(PACE.land, () => {
        const refused = BUILT_ON[id];
        if (refused !== undefined) {
            return refused;
        }
        undone.set(id, new Set([...(undone.get(id) ?? []), ...updates]));
        const left = standing(id);
        const files = (of: readonly LandedUpdate[]): number => of.reduce((sum, update) => sum + update.files, 0);
        if (left.length === 0) {
            takeOutLanded(id);
        }
        patchAgent(id, {
            undoable: left.length > 0 ? true : undefined,
            landedPresence: { landed: files(everyUpdate(id)), present: files(left), removedBy: { kind: `person`, email: OWNER.email, name: OWNER.name }, undone: true },
        });
        treeMoved(id);
        return { undone: true };
    });
};

/** Land again: everything a press took out is back. */
export const redoLanded = (id: string): void => {
    if (undone.delete(id)) {
        patchAgent(id, { landedPresence: undefined });
    }
};
