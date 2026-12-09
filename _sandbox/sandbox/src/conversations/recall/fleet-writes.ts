import type { Context } from "hono";
import { z } from "zod";
import { AgentHarnessSchema, AgentProviderSchema } from "@intentic/sandbox-contract/schemas/agent";
import type { AppEnv } from "../../app-env.js";
import type { Services } from "../../composition.js";
import type { PersistedAgent } from "../registry/agents-store.js";
import { candidateOf } from "./fleet-recall.js";
import { resolveFleetHandle } from "./fleet-handles.js";
import { type FleetReaderOf, readableHandle } from "./fleet-reads.js";
import { messageConversation, type SenderTurnRead } from "./fleet-message.js";
import { type ResumeAsk, resumeConversation } from "./fleet-resume.js";

// The fleet's two WRITES a person also makes in a conversation's chat, apart from the doors that serve them: `message`
// says something to it (fleet-message.ts), rate-limited and attributed there, and `resume` presses its Continue
// (fleet-resume.ts). Served to this sandbox's own turns (fleet.routes.ts), and to a turn a runner runs for a conversation
// this sandbox placed there (runners/fleet/runner-fleet.routes.ts), each with its own word on who is writing.

// Ceiling on one message: a peer needs a paragraph or two, not a file. Anything longer is a file to point at.
const MAX_MESSAGE_CHARS = 8_000;

// A wait's default and ceiling, the children's own (children.routes.ts): long enough for a real turn, short enough that a
// forgotten wait still returns.
const WAIT_DEFAULT_S = 600;
const WAIT_MAX_S = 1800;

const MessageBodySchema = z.object({
    to: z.string().min(1),
    message: z.string().min(1).max(MAX_MESSAGE_CHARS),
    // `agents message --wait`: answer once the turn the message reached settles, with how it ended (fleet-message-wait.ts).
    wait: z.boolean().optional(),
    timeoutSeconds: z.number().positive().max(WAIT_MAX_S).optional(),
});

// Where a resumed turn goes; every field left out keeps the conversation's own.
const ResumeBodySchema = z.object({
    to: z.string().min(1),
    provider: AgentProviderSchema.optional(),
    harness: AgentHarnessSchema.optional(),
    model: z.string().min(1).optional(),
    account: z.string().min(1).optional(),
    effort: z.string().min(1).optional(),
});

// A write's body as its schema reads it, or undefined for one that is not JSON or not that shape: the caller answers
// either with its own usage line.
const bodyOf = async <T>(c: Context<AppEnv>, schema: z.ZodType<T>): Promise<T | undefined> => {
    // allow(silent-catch): an unreadable body is answered as a 400 naming the shape it should have had.
    const parsed = schema.safeParse(await c.req.json().catch(() => undefined));
    return parsed.success ? parsed.data : undefined;
};

/** Who is writing (undefined for a shell carrying no conversation), or the refusal of a name that does not prove itself. */
export type FleetCaller = { readonly from: string | undefined } | { readonly refused: Response };

/** A door's word on a write: who sends it, what that sender may reach, and, where it runs elsewhere, its turn's taint. */
export interface FleetWriter {
    readonly callerOf: (c: Context<AppEnv>) => FleetCaller;
    readonly readerOf: FleetReaderOf;
    // The sender's live turn as read where it runs; left out, this daemon reads its own (fleet-message.ts senderTaintOf).
    readonly senderTurnOf?: (c: Context<AppEnv>) => SenderTurnRead;
}

// A refused write as the CLI reads it, with the conversations an ambiguous handle matched when there were some.
interface WriteRefusal {
    readonly ok: false;
    readonly message: string;
    readonly candidates?: readonly ReturnType<typeof candidateOf>[];
}
const refusalBody = (message: string, candidates: readonly PersistedAgent[] | undefined): WriteRefusal =>
    candidates === undefined ? { ok: false, message } : { ok: false, message, candidates: candidates.map(candidateOf) };

// Full Services, not a Pick: `message` and `resume` start turns, and a turn is the whole daemon.
export const createFleetWrites = (services: Services, writer: FleetWriter) => ({
    /** POST …/message: say something to another conversation — steered into its live turn, opening one, or queued
     *  behind one; with `wait`, answered once the turn it reached settles. */
    message: async (c: Context<AppEnv>): Promise<Response> => {
        const body = await bodyOf(c, MessageBodySchema);
        if (body === undefined) {
            return c.json(
                {
                    ok: false,
                    message: `Pass JSON like {"to": "<handle>", "message": "…"}, with "wait": true and "timeoutSeconds" up to ${WAIT_MAX_S} to wait for the turn it reaches.`,
                },
                400,
            );
        }
        const caller = writer.callerOf(c);
        if ("refused" in caller) {
            return caller.refused;
        }
        const wait =
            body.wait === true ? { timeoutMs: Math.round((body.timeoutSeconds ?? WAIT_DEFAULT_S) * 1000), signal: c.req.raw.signal } : undefined;
        // Words in front of a conversation this turn may not read would read its reply back (`--wait`): as no conversation.
        if (readableHandle(await resolveFleetHandle(services, body.to), await writer.readerOf(c)).kind === "unknown") {
            return c.json(refusalBody(`No conversation answers to \`${body.to}\`. Search for one with \`agents find "<text>"\`.`, undefined), 404);
        }
        const outcome = await messageConversation(services, caller.from, body.to, body.message, undefined, wait, writer.senderTurnOf?.(c));
        return outcome.ok ? c.json(outcome) : c.json(refusalBody(outcome.message, outcome.candidates), outcome.status);
    },
    /** POST …/resume: press another conversation's Continue — its held turn again, or carry on where it ended. */
    resume: async (c: Context<AppEnv>): Promise<Response> => {
        const body = await bodyOf(c, ResumeBodySchema);
        if (body === undefined) {
            return c.json(
                {
                    ok: false,
                    message: 'Pass JSON like {"to": "<handle>", "provider": "claude", "model": "claude-opus-5-5"}; every field but `to` is optional.',
                },
                400,
            );
        }
        const caller = writer.callerOf(c);
        if ("refused" in caller) {
            return caller.refused;
        }
        const { to, ...ask } = body;
        const outcome = await resumeConversation(services, caller.from, to, ask satisfies ResumeAsk);
        return outcome.ok ? c.json(outcome) : c.json(refusalBody(outcome.message, outcome.candidates), outcome.status);
    },
});
