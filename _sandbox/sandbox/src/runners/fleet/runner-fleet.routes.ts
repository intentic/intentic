import {
    RUNNER_FLEET_CONVERSATION_HEADER,
    RUNNER_FLEET_DOOR_HEADER,
    RUNNER_FLEET_SENDER_TURN_HEADER,
    type RunnerFleetNotPlaced,
    RunnerMoveHereSchema,
    RunnerSenderTurnSchema,
} from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import type { Context } from "hono";
import type { AppEnv } from "../../app-env.js";
import { conversationTurnReader } from "../../auth/scope/turn-reader.js";
import type { Services } from "../../composition.js";
import { recordedPromptReader } from "../../agent/prompt/prompt-disclosure.js";
import { createFleetReads } from "../../conversations/recall/fleet-reads.js";
import { createFleetWrites, type FleetWriter } from "../../conversations/recall/fleet-writes.js";
import type { SenderTurnRead } from "../../conversations/recall/fleet-message.js";
import type { AskDeps } from "../../guard/ask-person.js";
import { askOffRunner } from "../../loops/asked-move.js";
import { createFleetLoopWrites } from "../../loops/fleet-loop.routes.js";
import { mayLeaveRunner } from "../../manage/manage-gate.js";
import { worktreeOf } from "../../conversations/registry/agents-store.js";
import { answerResponse, jsonAnswer, refusalAnswer } from "../../http/cli-answer.js";
import { heldAnswer } from "../../http/held-answer.js";
import { defineRawRoutes } from "../../http/raw-route-server.js";
import { bearerPeer } from "../../peers/peer-store.js";

/* THE PARENT'S FLEET DOOR FOR ITS RUNNERS (2026-11-22). A turn this sandbox placed on a runner runs there as a local turn,
   so its `agents ls|find|show|bundle` asked the runner's daemon, which knows only the turns it ran: no other conversation,
   and not even this one's turns that ran here. Every record is here, so the runner asks here (parent-fleet.ts), and is
   answered exactly as `GET /fleet…` answers a turn of that conversation running here: what its people may read, its own
   conversation always. On the runner's own bearer, and only for a conversation placed on that runner, the trust the wake
   door already rests on (ownership/wake.routes.ts): the runner proved the turn is that conversation's, and this sandbox
   chose to run that conversation there.
   AND ITS WRITES (2026-12-08): `agents message|resume|loop|continue` from such a turn, done exactly as `POST /fleet/…`
   does them for a turn of that conversation running here: sent as that conversation, reaching what its people may. A
   message carries what the sending turn had taken in as the runner read it, where the turn is; nothing here can see it.
   AND ITS ASK TO COME HERE (2026-12-28): `manage agents.moveHere` from such a turn on its own conversation, through the
   gate a turn here meets for the same press, then booked for when the turn ends (loops/asked-move.ts). */

export type RunnerFleetDeps = Pick<Services, "runners" | "agents">;

/**
 * The conversation a runner's request names, where this sandbox placed it on that runner; otherwise the answer that
 * refuses it, marked with `doorHeader` so the runner tells this door's refusal from a parent without the door.
 */
export const placedOnRunner = async (services: RunnerFleetDeps, c: Context<AppEnv>, doorHeader: string): Promise<string | Response> => {
    const runner = await bearerPeer(services.runners, c);
    if (runner instanceof Response) {
        return runner;
    }
    const conversationId = c.req.header(RUNNER_FLEET_CONVERSATION_HEADER) ?? "";
    if (conversationId !== "" && worktreeOf(services.agents.entry(conversationId))?.runner === runner) {
        return conversationId;
    }
    // Said apart from a handle nobody answers to, so the runner reads its own record instead: a conversation this sandbox
    // never placed there (a child a runner turn started) is the runner's.
    const refusal: RunnerFleetNotPlaced = {
        ok: false,
        placed: false,
        message: `This sandbox placed no conversation ${conversationId === "" ? "" : `\`${conversationId}\` `}on the runner "${runner}".`,
    };
    return c.json(refusal, 404, { [doorHeader]: "1" });
};

/**
 * One fleet read or write behind the door: answered only for a runner asking for a conversation placed on it, and held
 * open where it takes long (a message's `--wait`, a move a person is asked about).
 */
export const runnerFleetDoor =
    (services: RunnerFleetDeps, read: (c: Context<AppEnv>) => Promise<Response>, beatMs?: number) =>
    async (c: Context<AppEnv>): Promise<Response> => {
        const placed = await placedOnRunner(services, c, RUNNER_FLEET_DOOR_HEADER);
        if (placed instanceof Response) {
            return placed;
        }
        const answer = await heldAnswer(read(c), beatMs);
        answer.headers.set(RUNNER_FLEET_DOOR_HEADER, "1");
        return answer;
    };

// The sending turn as its runner read it: what it had taken in, `source` absent for nothing; left off, or unreadable, a
// turn nobody can see, which a message from outside its family is judged as a stranger's (fleet-message.ts messageTaint).
export const senderTurnOf = (c: Context<AppEnv>): SenderTurnRead => {
    const carried = c.req.header(RUNNER_FLEET_SENDER_TURN_HEADER);
    let turn: { readonly source: string | undefined } | undefined;
    try {
        const parsed = carried === undefined ? undefined : RunnerSenderTurnSchema.safeParse(JSON.parse(decodeURIComponent(carried)));
        turn = parsed?.success === true ? { source: parsed.data.source } : undefined;
    } catch {
        // a header that does not read is a turn not seen, which fails closed
        turn = undefined;
    }
    return () => turn;
};

/** Who writes through the door: the conversation the runner names, which the door has already found placed on it. */
export const runnerFleetWriter = (services: Pick<Services, "agents" | "members" | "ownerEmail">): FleetWriter => {
    const placed = (c: Context<AppEnv>): string => c.req.header(RUNNER_FLEET_CONVERSATION_HEADER) ?? "";
    return { callerOf: (c) => ({ from: placed(c) }), readerOf: async (c) => await conversationTurnReader(services, placed(c)), senderTurnOf };
};

/** A turn's ask to come off its runner: gated as the same press made here is, then booked for when it ends. */
export const runnerMoveHere =
    (services: Services, deps?: AskDeps) =>
    async (c: Context<AppEnv>): Promise<Response> => {
        const conversationId = c.req.header(RUNNER_FLEET_CONVERSATION_HEADER) ?? "";
        const asked = RunnerMoveHereSchema.safeParse(await c.req.json().catch(() => undefined));
        if (!asked.success) {
            return answerResponse(c, refusalAnswer(400, "invalid_request", "A move says why, as `why`."));
        }
        const goes = await mayLeaveRunner(services, { conversationId, why: asked.data.why, turn: senderTurnOf(c)(conversationId), signal: c.req.raw.signal }, deps);
        if ("body" in goes) {
            return answerResponse(c, goes);
        }
        const booked = await askOffRunner(services, conversationId, goes, Date.now());
        return answerResponse(c, booked.ok ? jsonAnswer(200, booked) : refusalAnswer(409, "cannot_move", booked.message));
    };

export const runnerFleetRawRoutes = defineRawRoutes((services: Services) => {
    // Called only once the door has let the request through, so the header names a conversation placed on that runner.
    const writer = runnerFleetWriter(services);
    const reads = createFleetReads(services, writer.readerOf, recordedPromptReader(services.promptRecord, services.workspace.root));
    const writes = createFleetWrites(services, writer);
    const loops = createFleetLoopWrites(services, writer.readerOf);
    const behind = (read: (c: Context<AppEnv>) => Promise<Response>) => runnerFleetDoor(services, read);
    return {
        "GET /system/runners/fleet": behind(reads.list),
        "GET /system/runners/fleet/{handle}": behind(reads.show),
        "GET /system/runners/fleet/{handle}/bundle": behind(reads.bundle),
        "POST /system/runners/fleet/message": behind(writes.message),
        "POST /system/runners/fleet/resume": behind(writes.resume),
        "POST /system/runners/fleet/loop": behind(loops.loop),
        "POST /system/runners/fleet/loop/stop": behind(loops.stop),
        "POST /system/runners/fleet/continue": behind(loops.continue),
        "POST /system/runners/fleet/move-here": behind(runnerMoveHere(services)),
    };
});
