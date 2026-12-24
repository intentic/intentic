// blocks: what this sandbox starts no agent on by itself. An agent that meets abuse flags one of the things its input
// came in as (protocol/doors/input-parameters.ts); from then on the daemon compares every input with the list before it
// starts anything, with no model involved.
import { z } from "zod";
import { InputParameterSchema, InputParametersSchema, PARAMETERS_MOST, ParameterRefSchema } from "../protocol/doors/input-parameters.js";

// spam: unwanted, no harm meant. harmful: meant to do damage (malicious code, an attempt to steer the agent or to get at
// secrets). newcomers: the sandbox's own, when several new senders of one service are flagged at once.
export const FLAG_KINDS = ["spam", "harmful"] as const;
export const FlagKindSchema = z.enum(FLAG_KINDS);
export type FlagKind = z.infer<typeof FlagKindSchema>;
export const BlockKindSchema = z.enum([...FLAG_KINDS, "newcomers"]);
export type BlockKind = z.infer<typeof BlockKindSchema>;

export const BLOCK_WHY_MOST = 300;

const MatchedParameterSchema = InputParameterSchema.omit({ trusted: true });

export const BlockAuthorSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("agent"), conversationId: z.string() }),
    z.object({ kind: z.literal("person"), email: z.string().optional() }),
    z.object({ kind: z.literal("sandbox") }),
]);
export type BlockAuthor = z.infer<typeof BlockAuthorSchema>;

export const BlockSchema = z.object({
    id: z.string().describe("Names it for lifting and keeping."),
    all: z.array(MatchedParameterSchema).describe("What an input must carry to be stopped, every one of them. Empty for newcomers, which `newcomers` describes."),
    newcomers: z
        .object({ service: z.string(), since: z.number() })
        .optional()
        .describe("Set for a block on newcomers: every sender of this service first seen at or after `since` (ms)."),
    kind: BlockKindSchema.describe("spam: unwanted. harmful: meant to do damage. newcomers: the sandbox's own, against many new senders at once."),
    why: z.string().max(BLOCK_WHY_MOST).describe("Why, in the words of whoever made it."),
    on: z
        .object({ title: z.string(), url: z.string().optional() })
        .optional()
        .describe("The input it was flagged on."),
    by: BlockAuthorSchema.describe("Who made it: an agent, by its conversation, a person, or the sandbox."),
    at: z.number().describe("When it was made, in milliseconds."),
    endsAt: z.number().optional().describe("When it ends by itself, in milliseconds. Absent: it stands until somebody lifts it."),
    liftedAt: z.number().optional().describe("When somebody lifted it, in milliseconds."),
    liftedBy: BlockAuthorSchema.optional().describe("Who lifted it."),
});
export type Block = z.infer<typeof BlockSchema>;

export const BlockViewSchema = BlockSchema.extend({
    stopped: z.number().int().nonnegative().describe("How many inputs it stopped in the last 30 days."),
    lastStoppedAt: z.number().optional().describe("When it last stopped one, in milliseconds."),
});
export type BlockView = z.infer<typeof BlockViewSchema>;

export const BlocksListSchema = z.object({
    blocks: z.array(BlockViewSchema).describe("The blocks that stand now, the newest first."),
});

// One thing that arrived from outside and would have started an agent, as the daemon recorded it.
export const InputSeenSchema = z.object({
    id: z.string(),
    at: z.number().describe("When it arrived, in milliseconds."),
    source: z.string().describe("The door it came through: a listener's provider, the job an extension's problem is worked on as, `webhook`."),
    title: z.string().describe("Its first line, as whoever wrote it wrote it."),
    url: z.string().optional(),
    parameters: InputParametersSchema.describe("What it came in as."),
    others: InputParametersSchema.optional().describe("Others whose words it carries: the commenters on an issue, who wrote before in the channel."),
    stoppedBy: z.string().optional().describe("The block that stopped it."),
    conversationId: z.string().optional().describe("The conversation it started or went into."),
});
export type InputSeen = z.infer<typeof InputSeenSchema>;

export const InputsQuerySchema = z.object({
    conversationId: z.string().optional().describe("Only what one conversation was given."),
    block: z.string().optional().describe("Only what one block stopped."),
    limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type InputsQuery = z.infer<typeof InputsQuerySchema>;
export const InputsListSchema = z.object({ inputs: z.array(InputSeenSchema).describe("Newest first.") });

export const BlockAddSchema = z.object({
    all: z.array(ParameterRefSchema).min(1).max(3).describe("What an input must carry to be stopped, every one of them."),
    kind: FlagKindSchema,
    why: z.string().trim().min(1).max(BLOCK_WHY_MOST),
    days: z.number().int().min(1).max(365).optional().describe("A person's own choice of how long. Absent: until lifted."),
});
export type BlockAdd = z.infer<typeof BlockAddSchema>;

export const BlockIdParamSchema = z.object({ id: z.string().describe("Which block.") });
export const BlockLiftSchema = BlockIdParamSchema.extend({
    handOver: z.boolean().optional().describe("Also hand over the messages it stopped, the newest 20, as if they had just arrived."),
});
export const BlockLiftedSchema = z.object({
    block: BlockSchema,
    handedOver: z.number().int().nonnegative().describe("How many stopped messages were handed over."),
});

export const BlockCheckSchema = z.object({
    inputs: z
        .array(z.array(InputParameterSchema.partial({ what: true, size: true })).max(PARAMETERS_MOST))
        .min(1)
        .max(500)
        .describe("What each asked input came in as: `name` and `value` are enough."),
});
export const BlockCheckedSchema = z.object({
    blocked: z
        .array(z.object({ input: z.number().int().nonnegative().describe("Which of the asked inputs, counted from 0."), block: z.string(), kind: BlockKindSchema }))
        .describe("The asked inputs a block would stop, each with its block."),
});
