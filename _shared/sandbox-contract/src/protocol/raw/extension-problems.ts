import { z } from "zod";
import { ModelRoleSchema } from "../../models/model-roles.js";
import { AgentRunPickSchema, ConversationIdSchema } from "../../schemas/agent.js";
import { InputParametersSchema } from "../doors/input-parameters.js";
import { rawRouteUrl } from "./raw-routes.js";

/* (2026-12-21) A PROBLEM AN EXTENSION FOUND, AND THE AGENT ON IT (`api.problems` in @intentic/extension-api): a failed
 * run, an issue, an error in production. The extension says what the problem is and what its agent is told; the daemon
 * plans the attempt (continue the last one, start over, leave one in play alone), starts it, and starts one nobody
 * pressed for within the bounds every source shares (the sandbox's extensions/problems/). */

export const ExtensionProblemSchema = z.object({
    id: ConversationIdSchema.describe("The conversation its first attempt runs in, derived from the problem, so the same problem is always the same conversation. Later attempts are `<id>_<n>`."),
    title: z.string().min(1).describe("What the board calls the agent on it; a later attempt has its number appended."),
    brief: z.string().min(1).describe("What a fresh attempt is told."),
    nudge: z.string().min(1).describe("What an attempt that ended without settling it is told, in the conversation it already has."),
    outside: z.string().min(1).optional().describe("Whose words from outside the brief carries (`GitHub`), when it carries any: the turn is held as one that read them."),
    parameters: InputParametersSchema.optional().describe("What the problem came in as, where somebody outside brought it: compared with the sandbox's blocks before an agent starts on it without a press."),
    others: InputParametersSchema.optional().describe("Others whose words the brief carries, such as an issue's commenters."),
    url: z.string().optional().describe("The problem's own page, where it has one."),
});
export type ExtensionProblem = z.infer<typeof ExtensionProblemSchema>;

// POST /extension/problems/attempts: an agent put on a problem now, as whoever pressed when the request carries their
// assertion (EXTENSION_CALLER_HEADER, held to their access as POST /agent holds it), else as the extension. Needs
// `POST /agent` in `permissions.daemon`, the power it is.
export const ExtensionAttemptAskSchema = z.object({
    job: ModelRoleSchema,
    problem: ExtensionProblemSchema,
    // What the run button was pressed with: the verb over an attempt that exists (absent: the plain press), a model
    // picked at the caret, and the booking of a spent allowance's reopen.
    mode: z.enum(["continue", "start-over"]).optional(),
    pick: AgentRunPickSchema,
    sendAt: z.number().int().positive().optional(),
    sendAtReopen: z.boolean().optional(),
});
export type ExtensionAttemptAsk = z.input<typeof ExtensionAttemptAskSchema>;
export const ExtensionAttemptSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("started"), conversationId: z.string(), attempt: z.number() }),
    // The latest attempt is still in play: working, waiting on a person, or holding a fix to review.
    z.object({ kind: z.literal("busy"), conversationId: z.string(), reason: z.string() }),
    // The sandbox would not start it, or would not set the earlier attempt aside; its words.
    z.object({ kind: z.literal("refused"), reason: z.string() }),
]);
export type ExtensionAttempt = z.infer<typeof ExtensionAttemptSchema>;

// POST /extension/problems/owed: which problems are owed an agent nobody pressed for may have moved. The daemon asks the
// extension's backend for them once the burst is over, through the host's `POST /problems/<id>` door, by the job they run
// as, each of an extension's jobs being a source of its own: which there are (no `open`), then, one at a time as there is
// room, the one it is about to start on (`open`). No `problem` in the answer is one that needs no agent after all. Needs
// `POST /agent` declared as well.
export const ExtensionOwedChangedSchema = z.object({ job: ModelRoleSchema });
export const ExtensionOwedAskSchema = z.object({ job: ModelRoleSchema, open: z.string().optional() });
export type ExtensionOwedAsk = z.infer<typeof ExtensionOwedAskSchema>;
export const ExtensionOwedAnswerSchema = z.object({
    // `parameters` and `title` (2026-12-24): what each came in as, so a blocked one is passed over without its brief being
    // asked for, and what the list of what was stopped calls it.
    owed: z
        .array(
            z.object({
                id: ConversationIdSchema,
                since: z.number(),
                title: z.string().optional(),
                url: z.string().optional(),
                parameters: InputParametersSchema.optional(),
                // (2026-12-30) One that cannot wait for the night's batch (schemas/findings.ts) and starts at once.
                urgent: z.boolean().optional(),
            }),
        )
        .optional(),
    problem: ExtensionProblemSchema.optional(),
});
export type ExtensionOwedAnswer = z.infer<typeof ExtensionOwedAnswerSchema>;

export const extensionAttemptsUrl = (): string => rawRouteUrl("POST /extension/problems/attempts");
export const extensionOwedUrl = (): string => rawRouteUrl("POST /extension/problems/owed");
