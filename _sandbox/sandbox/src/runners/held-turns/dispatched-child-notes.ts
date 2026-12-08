import type { TurnNote } from "@intentic/sandbox-contract/events/transcript";
import type { RunnerTurn } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import type { ConversationActors } from "../../conversations/actor/conversation-actors.js";
import type { Holding } from "../../conversations/actor/conversation-holdings.js";
import type { ChildResultDoor } from "../../agent/subagents/child-records.js";
import type { ResultSchema } from "../../agent/subagents/child-result.js";

/**
 * The note its parent's sandbox wrote for a spawned child whose turn runs on this runner (the "You are a subagent" note,
 * agent/subagents/starting/child-preamble.ts), filed as the dispatched turn arrives (runner-service.ts) and taken by that
 * turn's plan. A runner holds no record of the child, its siblings or where its work lands to write one from, so the two
 * children placed on a runner in the shinobi-society audit (2026-11-21) went without it.
 */
export const DISPATCHED_CHILD_NOTES: Holding<TurnNote> = { name: "dispatched child notes" };

/**
 * The schema a spawned child's parent asked its result in, for a child whose turns run on this runner: filed as each
 * dispatched turn arrives, and read as the turn mounts its `subagents` tools (agent/run/harness/harness-servers.ts). The
 * runner holds no record of the child to mount the `result` tool from, so the four children placed on a runner with one
 * went without the tool (2026-12-08). Each dispatch replaces it, so a turn sent without one drops it.
 */
const DISPATCHED_RESULT_SCHEMAS: Holding<ResultSchema> = { name: "dispatched result schemas" };

/** Files what a dispatched turn tells this runner about its child, before the turn is planned. */
export const fileDispatchedChild = (
    conversations: Pick<ConversationActors, "holdings">,
    turn: Pick<RunnerTurn, "conversationId" | "childNote" | "resultSchema">,
): void => {
    const { conversationId } = turn;
    if (turn.childNote !== undefined) {
        conversations.holdings(DISPATCHED_CHILD_NOTES).hold(conversationId, conversationId, turn.childNote);
    }
    const schemas = conversations.holdings(DISPATCHED_RESULT_SCHEMAS);
    if (turn.resultSchema === undefined) {
        schemas.drop(conversationId);
        return;
    }
    schemas.hold(conversationId, conversationId, turn.resultSchema);
};

const NOT_TAKEN =
    "Not recorded: this conversation runs on a runner, and the sandbox it runs for did not take the value. End your turn " +
    "with the value as JSON at the end of your closing message instead: your parent reads it from there.";

/**
 * The `result` tool's door for a turn of a child dispatched here with its parent's result schema; undefined for any other.
 * The tool is one the parent runs (agent/subagents/waiting/parent-forward.ts PARENT_RUN_TOOLS), which files the value on
 * its own record of the child, where the end of the turn reads it: this door is reached only where the parent did not
 * take the call, and files nothing.
 */
export const dispatchedResultDoor = (conversations: Pick<ConversationActors, "holdings">, conversationId: string | undefined): ChildResultDoor | undefined => {
    const schema = conversationId === undefined ? undefined : conversations.holdings(DISPATCHED_RESULT_SCHEMAS).get(conversationId);
    return schema === undefined ? undefined : { schema, take: () => ({ refused: NOT_TAKEN }) };
};
