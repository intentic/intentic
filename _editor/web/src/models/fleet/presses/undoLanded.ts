import type { AgentUndoResult, LandedUpdate } from "@intentic/sandbox-contract/schemas/agent-undo";
import type { NoticeModel } from "@intentic/ui/async";
import { formatList } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";
import { computed, shallowRef } from "vue";
import type { RunOptions } from "../../../workbench/operations/operations";
import { turnInFlight } from "../../agent-status/agentStatus-standing";
import { agentDisplayTitle } from "../../agent-status/agentStatus-meta";
import { type AgentReach, agentWork, invalidateAgentAction, undoLandedUpdates } from "../agentActions";
import type { FleetAgent } from "../useAgents-fleet";
import { refusalWords } from "./landPress";

// UNDO, FOR WORK A CONVERSATION HAS LANDED (2026-12-31): the changes were let in to see them live, and are not wanted.
// Until then the ways back were asking the agent, one revert per commit in History, or discarding files by hand. The menu's
// row asks one question (features/agents/undo/UndoLandedDialog.vue), the sandbox takes the updates out whole or not at all
// (its conversations/land/undo/), and Land again puts them back.

/**
 * Whether the menu offers it. The sandbox says there is something to take out; a turn at work, or a land under way, is
 * still changing what that is, and the sandbox refuses it until it is over.
 */
export const offersUndo = (agent: FleetAgent): boolean =>
    agent.undoable === true && agent.archivedAt === undefined && agent.status !== `landing` && !turnInFlight(agent);

/** How much goes: the newest update alone, or every one of them. */
export type UndoReach = `latest` | `all`;

export const updatesFor = (updates: readonly LandedUpdate[], reach: UndoReach): readonly LandedUpdate[] =>
    reach === `all` ? updates : updates.slice(0, 1);

/** The other conversations whose work goes out with it, by name, each once; undefined where it is this one's alone. */
export const sharedWith = (updates: readonly LandedUpdate[]): string | undefined => {
    const others = new Map(updates.flatMap((update) => update.with ?? []).map(({ id, title }) => [id, title ?? id]));
    return others.size === 0 ? undefined : formatList([...others.values()]);
};

/** The ledger's key for one conversation's undo, whichever surface asked. */
export const undoWork = (id: string, at: AgentReach): string => `${agentWork(id, at)}/undo`;

/** The undo as the ledger runs it: what stood in its way is its value, said in the dialog, or in a receipt once that is put away. */
export const undoRun = ({ id, sandboxId, title }: UndoLandedAsk, updates: readonly LandedUpdate[]): RunOptions<AgentUndoResult, NoticeModel> => ({
    what: t(`agents.undoLanded.undoing`, { name: title }),
    failed: t(`agents.undoLanded.failed`),
    done: (result) => (result.undone ? t(`agents.undoLanded.done`, { name: title }) : undoRefusal(result)),
    task: async () => {
        const result = await undoLandedUpdates(
            id,
            updates.map(({ key }) => key),
            sandboxId,
        );
        await invalidateAgentAction(id, sandboxId);
        return result;
    },
});

/** Why nothing was undone; undefined when it was. */
export const undoRefusal = (result: AgentUndoResult | undefined): string | undefined =>
    result === undefined || result.undone ? undefined : refusalWords(result.conflicts, `undo`);

/** Which conversation's undo is asked about. */
export interface UndoLandedAsk {
    readonly id: string;
    readonly sandboxId: string | undefined;
    readonly title: string;
}

// The window's one such dialog, asked for by any agent's menu and drawn by the shell, as its settings are.
const asked = shallowRef<UndoLandedAsk>();
export const undoLandedAsk = computed(() => asked.value);
export const askUndoLanded = (agent: FleetAgent): void => {
    asked.value = { id: agent.id, sandboxId: agent.sandboxId, title: agentDisplayTitle(agent) };
};
export const closeUndoLanded = (): void => {
    asked.value = undefined;
};
