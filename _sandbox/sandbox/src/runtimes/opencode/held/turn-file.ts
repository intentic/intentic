import { join } from "node:path";
import { readTextIfExists, writeFileAtomic } from "@intentic/base/fs";
import { parseJsonOr } from "@intentic/base/json";
import type { Settled } from "../../../conversations/actor/parked-cards.js";
import { z } from "zod";
import type { TurnTokens } from "../../decorators/vendor-events.js";
import type { HandedOver } from "../opencode-turn.js";

// What of a held turn neither its rows nor its tape says (session-tape.ts), beside the tape: the messages it sent its
// session, and how each of its plan cards was answered. A turn that plans is several messages (decorators/plan-mode.ts),
// each a stretch of the tape read by a loop of its own; a daemon that goes on with the turn runs the same loops over the
// same stretches, so the last of them stands where it stood. Written before what it is about is done, so a turn cut in
// between is found where it was.

const TokensSchema = z.object({
    inputTokens: z.number(),
    outputTokens: z.number(),
    cacheReadTokens: z.number(),
    cacheCreationTokens: z.number(),
    costUsd: z.number().optional(),
});
// Checked, and typed as the turn's own: its cost is absent or a number, never undefined.
const SpentSchema = z.custom<TurnTokens>((value) => TokensSchema.safeParse(value).success);

const MessageSchema = z.object({
    // The byte of the tape its loop read from, and the last it read once it was over.
    from: z.number().int().nonnegative(),
    until: z.number().int().nonnegative().optional(),
    sessionId: z.string(),
    // The turn made the session with this message.
    created: z.boolean(),
    // What the session had spent before it.
    spent: SpentSchema.optional(),
    // The ids its words went out under, written first: OpenCode takes one id once, however often it is sent. A second one
    // is the same words asked again of another model (opencode-agent.ts healOf).
    sent: z.array(z.string()),
    // It went as a slash command, which OpenCode gives an id of its own.
    command: z.boolean().optional(),
    // It ended on this instead of the session's own ending.
    handed: z.custom<HandedOver["frame"]>((value) => typeof value === "object" && value !== null).optional(),
});
export type SentMessage = z.infer<typeof MessageSchema>;

const PlanAnswerSchema = z.object({ id: z.string(), settled: z.custom<Settled<"plan">>((value) => typeof value === "object" && value !== null) });
export type PlanAnswer = z.infer<typeof PlanAnswerSchema>;

const TurnFileSchema = z.object({ v: z.literal(1), messages: z.array(MessageSchema), plans: z.array(PlanAnswerSchema) });
export type TurnFile = z.infer<typeof TurnFileSchema>;

export const EMPTY_TURN: TurnFile = { v: 1, messages: [], plans: [] };

const pathIn = (logs: string): string => join(logs, "turn.json");

export const writeTurnFile = (logs: string, turn: TurnFile): Promise<void> => writeFileAtomic(pathIn(logs), JSON.stringify(turn), 0o600);

export const readTurnFile = async (logs: string): Promise<TurnFile | undefined> => {
    const text = await readTextIfExists(pathIn(logs));
    return text === undefined ? undefined : TurnFileSchema.safeParse(parseJsonOr(text, undefined)).data;
};
