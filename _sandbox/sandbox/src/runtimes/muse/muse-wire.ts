import { z } from "zod";
import { parseJsonWith } from "@intentic/base/json";

// The slice of the Muse Session Protocol this daemon reads, parsed at the boundary: the notifications a turn renders and
// the answers its commands get, each to the fields that are read and no further, so a field Muse renames that nobody
// here reads costs nothing. Everything else the host sends is dropped here, unread; a malformed field on a method
// this file knows fails that one notification, never the turn. Names follow the wire (@muse-code/sdk's msp.d.ts).

export type MuseJson = string | number | boolean | null | readonly MuseJson[] | { readonly [key: string]: MuseJson };
export type MuseParams = { readonly [key: string]: MuseJson };

// An answer read for nothing but its arrival: a command whose acceptance is all the loop needs.
export const AcceptedSchema = z.object({}).loose();

export const InitializeAnswerSchema = z.object({
    schema: z.object({ fingerprint: z.string() }),
});

const TokenUsageSchema = z.object({
    inputTokens: z.number(),
    outputTokens: z.number(),
    cachedTokens: z.number(),
    cacheReadTokens: z.number().optional(),
    cacheWriteTokens: z.number().optional(),
});

// One transcript item at one revision. Open on the wire (kinds, statuses); the fields read here are each optional
// because each belongs to one kind.
const ItemSchema = z.object({
    itemId: z.string(),
    kind: z.string(),
    status: z.string(),
    turnId: z.string().nullish(),
    text: z.string().optional(),
    tool: z.string().optional(),
    args: z.string().optional(),
    visibleOutput: z.string().optional(),
    failureReason: z.string().optional(),
    // Read for its presence alone: the call changed files.
    patchSummary: z.object({}).optional(),
    objective: z.string().optional(),
    result: z.object({ summary: z.string().optional(), text: z.string().optional() }).optional(),
    usage: TokenUsageSchema.optional(),
    trigger: z.string().optional(),
    tokensBefore: z.number().optional(),
    tokensAfter: z.number().optional(),
    fallbackText: z.string().optional(),
});
export type MuseItem = z.infer<typeof ItemSchema>;

const SessionSchema = z.object({
    sessionId: z.string(),
    modelId: z.string().nullish(),
    // The permission profile it stands on; null where Muse was asked for none.
    permissionState: z.object({ profileId: z.string().nullish() }).nullish(),
});

// What session/start and session/resume both answer, as far as the loop reads it.
export const SessionOpenedSchema = z.object({ session: SessionSchema });

export const TurnStartedAnswerSchema = z.object({ turnId: z.string() });

export const ModelListSchema = z.object({
    models: z.array(
        z.object({
            modelId: z.string(),
            isDefault: z.boolean(),
            // A complete ordered effort ladder, or an explicit "unknown" object the reader treats as none.
            variants: z.union([z.array(z.string()), z.object({}).loose()]).optional(),
        }),
    ),
});

const RequirementSchema = z.object({ approvalId: z.string(), sourceIndex: z.number() });
const ChoiceSchema = z.object({
    choiceId: z.string(),
    decision: z.string(),
    scope: z.string(),
    acceptsFeedback: z.boolean().optional(),
});
export type MuseApprovalChoice = z.infer<typeof ChoiceSchema>;

const ApprovalRequestedSchema = z.object({
    approvalId: z.string(),
    sessionId: z.string(),
    toolName: z.string(),
    rawArgs: z.string(),
    availableChoices: z.array(ChoiceSchema),
    currentRequirementId: RequirementSchema,
    subject: z.object({
        command: z.string().optional(),
        path: z.string().optional(),
        host: z.string().optional(),
        target: z.string().optional(),
        workspaceRoot: z.string().optional(),
    }),
});
export type MuseApprovalRequest = z.infer<typeof ApprovalRequestedSchema>;

// A multi-stage approval (a compound shell line) advances its requirement through this frame alone.
const ApprovalUpdatedSchema = z.object({
    approvalId: z.string(),
    sessionId: z.string(),
    availableChoices: z.array(ChoiceSchema),
    currentRequirementId: RequirementSchema,
});

export type MuseApprovalStage = z.infer<typeof ApprovalUpdatedSchema>;

const QuestionSchema = z.object({
    id: z.string(),
    header: z.string(),
    question: z.string(),
    options: z.array(z.object({ label: z.string(), description: z.string().optional() })),
    selection: z.object({ mode: z.enum(["single", "multiple"]) }),
});
export type MuseQuestion = z.infer<typeof QuestionSchema>;

const UserInputRequestedSchema = z.object({
    userInputId: z.string(),
    sessionId: z.string(),
    questions: z.array(QuestionSchema),
});
export type MuseUserInputRequest = z.infer<typeof UserInputRequestedSchema>;

const TurnErrorSchema = z.object({
    kind: z.string(),
    message: z.string(),
    retryable: z.boolean(),
    quota: z.object({ resetsAtMs: z.number() }).optional(),
});
export type MuseTurnError = z.infer<typeof TurnErrorSchema>;

// One notification as the host delivered it; its params are read only through readMuseEvent below.
export interface MuseNotification {
    readonly method: string;
    readonly params?: unknown;
}

// What the plan has left, as the last model answer that carried it said.
const PlanUsageSchema = z.object({
    window: z.object({ usedPercent: z.number(), windowDurationMins: z.number(), resetsAtMs: z.number() }),
    weekly: z.object({ usedPercent: z.number(), resetsAtMs: z.number() }),
});

// usage/read: absent until some answer has carried one.
export const UsageAnswerSchema = z.object({ usage: PlanUsageSchema.optional() });

const event = <M extends string, P extends z.ZodType>(method: M, params: P) => z.object({ method: z.literal(method), params });

const ItemEventSchema = z.object({ item: ItemSchema });

// Every notification the loop acts on, discriminated by its method; any other method is dropped unread.
const MuseEventSchema = z.discriminatedUnion("method", [
    event("item/started", ItemEventSchema),
    event("item/updated", ItemEventSchema),
    event("item/completed", ItemEventSchema),
    // An absent field path means the item's text (tdd SS4.3.1).
    event("item/delta", z.object({ itemId: z.string(), field: z.string().default("text"), delta: z.string() })),
    event(
        "turn/completed",
        z.object({
            turnId: z.string(),
            terminal: z.string(),
            error: TurnErrorSchema.optional(),
            reason: z.string().optional(),
            durationMs: z.number().optional(),
        }),
    ),
    event(
        "turn/retryScheduled",
        z.object({
            turnId: z.string(),
            nextAttempt: z.number(),
            maxAttempts: z.number(),
            retryDelayMs: z.number(),
            httpStatus: z.number().optional(),
        }),
    ),
    event("turn/modelAttemptStarted", z.object({ turnId: z.string() })),
    event("session/tokenUsage", z.object({ turnId: z.string(), promptTokens: z.number(), usage: TokenUsageSchema })),
    event("session/contextUsage", z.object({ usedTokens: z.number(), windowTokens: z.number().optional() })),
    event("session/modelChanged", z.object({ modelId: z.string() })),
    // Said a moment after a model answer moved it, which for a turn's last answer is after the turn has ended.
    event("usage/changed", PlanUsageSchema),
    event("approval/requested", ApprovalRequestedSchema),
    event("approval/updated", ApprovalUpdatedSchema),
    event("userInput/requested", UserInputRequestedSchema),
]);
export type MuseEvent = z.infer<typeof MuseEventSchema>;

/** The notification as the loop reads it, or undefined for one it does not act on or cannot read. */
export const readMuseEvent = (notification: MuseNotification): MuseEvent | undefined => MuseEventSchema.safeParse(notification).data;

// A tool call's argument JSON, verbatim from the model, read for the few fields a card names. Malformed or another
// shape reads as naming nothing: the model wrote it, and a bad argument is the tool's to refuse.
const ToolArgsSchema = z
    .object({
        command: z.string().optional(),
        path: z.string().optional(),
        content: z.string().optional(),
        find: z.string().optional(),
        replace: z.string().optional(),
        pattern: z.string().optional(),
        url: z.string().optional(),
        query: z.string().optional(),
        workdir: z.string().optional(),
        chars: z.string().optional(),
        plan: z.array(z.object({ step: z.string(), status: z.enum(["pending", "in_progress", "completed"]) })).optional(),
    })
    .catch({});
export type MuseToolArgs = z.infer<typeof ToolArgsSchema>;

export const toolArgsOf = (raw: string | undefined): MuseToolArgs => {
    if (raw === undefined || raw.trim() === "") {
        return {};
    }
    // Almost-JSON from the model names nothing, the same as an absent argument.
    return parseJsonWith(raw, ToolArgsSchema) ?? {};
};

// What a finished shell call carries in its visible output: Muse's own envelope around the command's text and exit.
const ShellResultSchema = z.object({ output: z.string(), exit_code: z.number().optional() });

export const shellResultOf = (visible: string | undefined): z.infer<typeof ShellResultSchema> | undefined => {
    // A shell result that is not Muse's envelope is shown as the text it is.
    return visible === undefined ? undefined : parseJsonWith(visible, ShellResultSchema);
};
