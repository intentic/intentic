import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { ModelChoice } from "@intentic/sandbox-contract/models/model-pins";
import type { Services } from "../../../../composition.js";
import type { ConversationTurn, TurnInput } from "../../../../seams/turn-starter.js";
import { opt } from "../../../../opt.js";
import { spentRung } from "../../../models/role-model-quota.js";
import { sendableAt } from "../../../../conversations/actor/limit-booking.js";

/* THE SANDBOX DOES NOT SEND ITS OWN TURNS INTO AN ALLOWANCE IT KNOWS IS SPENT. A rebuild's restart re-ran three Codex
   subagents onto an allowance every account read as spent, logging "expect the provider to refuse it" as it did; the
   translator refused with a Retry-After of 3h48m, and two of them sat as working on it (2026-10-13). A turn the sandbox
   starts by itself (a restart's re-run, a parent's message to its child, a peer's, a watch or an automation waking a
   conversation) onto a provider and model the records call spent, with a known reopening still ahead, is held there
   instead: no request goes out, nothing is filed against the provider (the records already say it), and the hold is the
   one a refusal would have left, booked for the reopening, its card and a parent's report saying so. A person's own
   message and a person's press on a held turn are never held on the records alone: they may know what those do not. Only
   a reading taken as they sent it holds one (spent-reading.ts). */

type ErrorFrame = Extract<AgentEvent, { kind: "error" }>;

/** Whether nobody pressed anything for this turn: a restart's re-run, or words no person typed. */
export const sandboxStarted = (turn: Pick<TurnInput, "resume" | "speaker">): boolean => {
    if (turn.resume === "restart") {
        return true;
    }
    // Every other re-run (a held turn's press or booking, a person's Continue, a parked answer) is somebody's own word.
    if (turn.resume !== undefined) {
        return false;
    }
    return turn.speaker?.kind !== "person";
};

/**
 * Whether the account this turn names is a person's own pick for it (`accountPicked`), which outranks what the records
 * say about that account (turn-facts.ts accountRouteOf). Never a turn the sandbox started by itself: a pick it carries
 * from an earlier press is not anybody's word now. Except the pick standing for this very turn (`pick`,
 * conversations/registry/pick/standing-pick.ts), which a person made for whatever started it.
 */
export const handPicked = (turn: Pick<TurnInput, "account" | "accountPicked" | "pick" | "resume" | "speaker">): boolean =>
    turn.accountPicked === true && turn.account !== undefined && (turn.pick?.account === true || !sandboxStarted(turn));

export const HELD_AT_THE_DOOR =
    "The sandbox did not send this turn: its own records say the provider would refuse it, so it is held for when the allowance reopens rather than spent on a refusal.";

/**
 * What the records say of a model they call spent on every account `on` is judged over (its own alone where it names
 * one), with its reopening named and still ahead; undefined for any other. An unmeasured one may answer, and one with no
 * reopening would be held for a press that nothing tells anyone to make.
 */
export const spentAhead = async (services: Services, on: ModelChoice, now: number = Date.now()): Promise<{ readonly reason: string; readonly reopensAt: number } | undefined> => {
    const spent = await spentRung(services, on, now);
    return spent?.reopensAt === undefined || sendableAt(spent.reopensAt) <= now ? undefined : { reason: spent.reason, reopensAt: spent.reopensAt };
};

/** The refusal a sandbox-started turn is held on before anything is sent (spentAhead), or undefined to send it. */
export const spentDoor = async (
    services: Services,
    turn: Pick<ConversationTurn, "account" | "accountPicked" | "pick" | "resume" | "speaker" | "conversationId" | "model"> & { readonly agent: string },
    now: number = Date.now(),
): Promise<ErrorFrame | undefined> => {
    if (!sandboxStarted(turn) || handPicked(turn)) {
        return undefined;
    }
    const spent = await spentAhead(services, { provider: turn.agent, model: turn.model ?? "" }, now);
    if (spent === undefined) {
        return undefined;
    }
    services.logger.info(
        { conversationId: turn.conversationId, provider: turn.agent, ...opt("model", turn.model), reopensAt: new Date(spent.reopensAt * 1000).toISOString(), why: spent.reason },
        "turn held at the door: the records call its allowance spent, so nothing was sent",
    );
    return { kind: "error", code: "rate_limit", message: `${spent.reason} ${HELD_AT_THE_DOOR}`, resetsAt: spent.reopensAt };
};

/** The loop a turn held at the door runs in place of its runtime: the refusal it is held on, and nothing else. */
export const heldAtTheDoor =
    (refusal: ErrorFrame) =>
    async function* (): AsyncGenerator<AgentEvent> {
        yield refusal;
    };
