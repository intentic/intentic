import { join } from "node:path";
import { RUNNER_SUBAGENTS_DOOR_HEADER, type RunnerSubagentNoTool } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import type { Context } from "hono";
import { z } from "zod";
import type { AppEnv } from "../../app-env.js";
import type { Services } from "../../composition.js";
import { childSupervisor } from "../../agent/subagents/children.js";
import { childResultDoor } from "../../agent/subagents/child-records.js";
import { opt } from "../../opt.js";
import { receiptedSupervisor } from "../../agent/subagents/retries/call-receipts.js";
import { moveAsked } from "../../agent/subagents/waiting/move-names.js";
import { movesOf, type ServerTool, subagentMoves } from "../../agent/subagents/waiting/moves.js";
import { shellMoves } from "../../agent/subagents/waiting/shell-moves.js";
import { fanoutMoves } from "../../agent/subagents/workflows/script-run-tools.js";
import { scriptRunDoor } from "../../agent/subagents/workflows/script-runs.js";
import { heldAnswer } from "../../http/held-answer.js";
import { defineRawRoutes } from "../../http/raw-route-server.js";
import type { SenderTurnRead } from "../../conversations/recall/fleet-message.js";
import { PARENT_RUN_MOVES } from "../../agent/subagents/waiting/parent-forward.js";
import { RUNNER_SUBAGENT_CALL_HEADER } from "./parent-subagents.js";
import { placedOnRunner, type RunnerFleetDeps, senderTurnOf } from "./runner-fleet.routes.js";

/* THE PARENT'S SUBAGENTS DOOR FOR ITS RUNNERS (2026-11-23). A turn this sandbox placed on a runner runs there as a local
   turn, and its `subagents` tools once acted on the runner's registry, so a child it spawned was the runner's: placed by
   the runner, off this board, never supervised or landed here. The runner hands each such call here (parent-subagents.ts),
   and it runs through the very moves a turn of that conversation running here makes (agent/subagents/waiting/moves.ts),
   with that conversation's children engine and fan-outs, so the child is this sandbox's like any:
   placed by its fleet rules (here, on a runner, that same runner), cut and landed as a child of a parent on a runner is
   (land-target.ts: as any conversation lands), on this board, and its report wakes the conversation here, whose next turn
   is dispatched to the runner as every wake is. The trust is the fleet door's (runner-fleet.routes.ts): the runner's own
   bearer, the runner proved the turn is that conversation's, and this sandbox chose to run that conversation there. The
   runner mounted these tools only where the turn's role may delegate, as it would here. A child this sandbox placed on a
   runner hands its `result` here the same way (2026-12-08): the value is filed on this sandbox's record of the child,
   where the end of its turn reads it; the runner, holding no record, mounted the tool from the schema the dispatch sent. */

/**
 * The moves a turn of `conversationId` running here would make, over this sandbox's registry; `signal` ends a wait,
 * `callId`, the runner's id for this call, answers a retry of a spawn, send or cancel from its receipt (call-receipts.ts),
 * and `senderTurn` reads what the turn had taken in where it runs, for its words to another conversation.
 */
export type ParentMovesFor = (conversationId: string, signal: AbortSignal, callId?: string, senderTurn?: SenderTurnRead) => readonly ServerTool[];

const ArgsSchema = z.looseObject({});

const noTool = (c: Context<AppEnv>, tool: string): Response => {
    const refusal: RunnerSubagentNoTool = { ok: false, tool: false, message: `This sandbox runs no \`${tool}\` for its runners' turns.` };
    return c.json(refusal, 404, { [RUNNER_SUBAGENTS_DOOR_HEADER]: "1" });
};

// A refusal the turn reads as the tool's own answer, so a bad call costs it a retry, never a broken link.
const refused = (c: Context<AppEnv>, message: string): Response =>
    c.json({ content: [{ type: "text", text: JSON.stringify({ ok: false, message }) }], isError: true }, 200, { [RUNNER_SUBAGENTS_DOOR_HEADER]: "1" });

const argsOf = async (c: Context<AppEnv>): Promise<z.infer<typeof ArgsSchema> | undefined> => {
    try {
        const parsed = ArgsSchema.safeParse(await c.req.json());
        return parsed.success ? parsed.data : undefined;
    } catch {
        // a body that is not JSON is refused as such by the caller
        return undefined;
    }
};

/** One move from a runner's turn, made here for the conversation placed on it. */
export const runnerSubagentsDoor =
    (services: RunnerFleetDeps, movesFor: ParentMovesFor, beatMs?: number) =>
    async (c: Context<AppEnv>): Promise<Response> => {
        const placed = await placedOnRunner(services, c, RUNNER_SUBAGENTS_DOOR_HEADER);
        if (placed instanceof Response) {
            return placed;
        }
        const named = c.req.param("tool") ?? "";
        const args = await argsOf(c);
        // As a move of today: a runner not yet updated sends the fan-out's older names (move-names.ts).
        const asked = moveAsked(named, args ?? {});
        // The runner's dropped link aborts the request, which ends a wait parked on it.
        const moves = PARENT_RUN_MOVES.has(asked.name)
            ? movesOf(movesFor(placed, c.req.raw.signal, c.req.header(RUNNER_SUBAGENT_CALL_HEADER), senderTurnOf(c)))
            : undefined;
        if (moves?.offers(asked.name) !== true) {
            return noTool(c, asked.name);
        }
        if (args === undefined) {
            return refused(c, `The \`${asked.name}\` call's arguments did not arrive as a JSON object.`);
        }
        // A wait parks for up to 31 minutes, longer than a silent answer lives on the way back.
        const answer = await heldAnswer(moves.make(asked.name, asked.args).then((made) => c.json(made)), beatMs);
        answer.headers.set(RUNNER_SUBAGENTS_DOOR_HEADER, "1");
        return answer;
    };

/** The moves a turn of this conversation makes here, on this sandbox's children engine, fan-outs and child records. */
export const parentMovesFor =
    (services: Services): ParentMovesFor =>
    (conversationId, signal, callId, senderTurn) => {
        // This sandbox's copy of the conversation's checkout, as the parent turn's own tree is named here.
        const parent = { conversationId, cwd: services.agentWorktrees.conversationDir(conversationId) };
        return subagentMoves({
            conversationId,
            conversations: services.conversations,
            signal,
            children: receiptedSupervisor(
                { conversations: services.conversations, historyRoot: services.config.historyRoot, logger: services.logger },
                conversationId,
                callId,
                childSupervisor(services, parent, senderTurn),
            ),
            more: [...fanoutMoves(scriptRunDoor(services, parent), signal), ...shellMoves(services, conversationId)],
            // A child placed on the runner hands its result here, to this sandbox's record of it.
            ...opt("result", childResultDoor(services, conversationId)),
            logsDir: join(services.config.historyRoot, "logs"),
            // Bounded on the runner, where the rest is kept for its turn to retrieve (agent/subagents/waiting/parent-forward.ts).
            wholeReports: true,
        });
    };

export const runnerSubagentsRawRoutes = defineRawRoutes((services: Services) => ({
    "POST /system/runners/subagents/{tool}": runnerSubagentsDoor(services, parentMovesFor(services)),
}));
