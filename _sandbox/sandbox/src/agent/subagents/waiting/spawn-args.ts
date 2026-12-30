import { AgentHarnessSchema, AgentProviderSchema } from "@intentic/sandbox-contract/schemas/agent";
import { z } from "zod";
import { opt } from "../../../opt.js";
import type { ChildSpawnAsk } from "../children.js";
import { ResultSchemaSchema } from "../child-result.js";
import { AFTER_WORDS } from "../starting/child-after.js";
import { ANSWER_ONLY_WORDS, foldersAsked, workspacePaths } from "./workspace-paths.js";

// The spawn tool's arguments (subagent-wait.ts mounts the tool): their schema as the model is shown it, and what a call
// asks the child engine for, one child per prompt.

// The loop a spawn or a move names: the providers listing says each provider's loops (spawn-catalog.ts loopsText), so
// they are not spelled again in every request (until 2026-11-30 this listed them, about 300 characters, twice).
export const SPAWN_HARNESS_WORDS = "Which agentic loop runs it; left out, the provider's own. `providers` names each provider's loops.";

// Where a spawned child goes by itself when its provider refuses it outright or its allowance is far from reopening.
const FALLBACKS_FIELD = z
    .array(z.object({ provider: AgentProviderSchema, model: z.string().min(1) }))
    .max(4)
    .nullish()
    .describe("Models it moves to by itself, in order, when its provider refuses it for good; you are told.");

// A result schema a parent names at spawn: any JSON object here, held to the result subset by the spawn itself
// (child-result.ts resultSchemaFault), where the refusal can say which keyword is out of bounds.
const SCHEMA_FIELD = z
    .looseObject({})
    .nullish()
    .describe("A JSON Schema for a value you want back: it gets a `result` tool of that shape, and wait hands you the value as `result`.");

// EVERY OPTIONAL FIELD TAKES NULL AS LEFT OUT (2026-12-08, ADEMark C1). A lead wrote `"paths": null` into each of its
// three `more` children, the input check refused the whole call, 9.5K characters of briefs, and the lead wrote it all
// again: 23 s and 3.6K output tokens before any child started. A model often fills an optional field with null; nothing
// a spawn means is lost by reading that as the field left out (leftOut), which is cheaper than any refusal.

// One more child a spawn starts beside the first: its own task, and its own description, folders, provider and model
// where it names them; every other field is the call's.
const MORE_CHILD = z.object({
    prompt: z.string().min(1).describe("Its whole task, self-contained."),
    description: z.string().max(200).nullish(),
    paths: workspacePaths.nullable(),
    answerOnly: z.boolean().nullish(),
    provider: AgentProviderSchema.nullish(),
    model: z.string().min(1).nullish(),
});

/* A FAN-OUT QUOTES THE TASK INSTEAD OF RETYPING IT (2026-12-08, ADEMark C1). A lead's four briefs were the person's four
   work items copied out again, 9.4K characters: about 30 s of output, the slowest stretch of a fan-out since no child
   starts before the call is whole, and the children paid for it in nothing but a paraphrase. `quoteTask` appends the
   words that started the turn to each prompt as they were written, so a brief need only say which part is the child's:
   the tokens move from the lead's output, written one after another, to the children's input, read in parallel. */
const QUOTED_TASK_HEAD =
    "Your parent's own task, word for word as it was given. Your part of it is only what the lines above name: your " +
    "parent does the rest, the other parts, merging and any report the task asks for.";
const UNQUOTABLE =
    "Nothing was started: this turn has no words of its own to quote here, so `quoteTask` cannot carry the task. Write each child's task into its prompt.";

// A child's prompt with its parent's task under it, or the prompt alone when the spawn asked for none.
const quotedPrompt = (prompt: string, quote: boolean | undefined, task: string | undefined): { readonly prompt: string } | { readonly refused: string } => {
    if (quote !== true) {
        return { prompt };
    }
    return task === undefined || task.trim() === "" ? { refused: UNQUOTABLE } : { prompt: `${prompt}\n\n---\n${QUOTED_TASK_HEAD}\n\n${task}` };
};

// The spawn tool's arguments.
export const SPAWN_FIELDS = {
    prompt: z.string().min(1).describe("The subagent's whole task, self-contained."),
    quoteTask: z
        .boolean()
        .nullish()
        .describe("Append your turn's opening message to each prompt verbatim; the prompt then names the child's part."),
    description: z.string().max(200).nullish().describe("One line naming the task, for the board."),
    provider: AgentProviderSchema.nullish().describe("Which provider serves it; left out, your own."),
    model: z.string().min(1).nullish().describe("One of that provider's models; left out, your own."),
    harness: AgentHarnessSchema.nullish().describe(SPAWN_HARNESS_WORDS),
    effort: z.string().nullish().describe("How hard it thinks; left out, yours on your own model, else xhigh where offered."),
    on: z.string().nullish().describe('Leave it out for the fleet to place it. A runner, or "here", only when the task needs that machine.'),
    fallbacks: FALLBACKS_FIELD,
    avoidAccounts: z.array(z.string().min(1)).max(8).nullish().describe("Accounts it and its own subagents keep off, by name."),
    schema: SCHEMA_FIELD,
    after: z.array(z.string().min(1)).max(16).nullish().describe(AFTER_WORDS),
    retryOf: z.string().min(1).nullish().describe("The failed or cancelled subagent of yours this one retries."),
    paths: workspacePaths.nullable().describe("The workspace folders its checkout holds (and repository root files), for a fan-out over a large workspace."),
    answerOnly: z.boolean().nullish().describe(ANSWER_ONLY_WORDS),
    freshOf: z
        .object({
            conversationId: z.string().min(1).describe("The child whose work it judges."),
            kind: z.enum(["review", "test"]),
        })
        .nullish()
        .describe("A review or test pass on a finished child's work instead of a task, without that child's messages; its edits go into that work."),
    more: z
        .array(MORE_CHILD)
        .min(1)
        .max(15)
        .nullish()
        .describe("More children started at once, each on this call's other fields."),
};

// An object with each null field dropped, as the field left out.
type LeftOut<T> = { [K in keyof T]: Exclude<T[K], null> };
const leftOut = <T extends object>(fields: T): LeftOut<T> =>
    // SAFETY: only entries whose value is null are removed, which is exactly what Exclude<…, null> takes off each type.
    Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== null)) as LeftOut<T>;

type RawSpawnArgs = z.infer<z.ZodObject<typeof SPAWN_FIELDS>>;
export type SpawnArgs = Omit<LeftOut<RawSpawnArgs>, "more"> & { readonly more?: readonly LeftOut<z.infer<typeof MORE_CHILD>>[] };
export const spawnArgsOf = (raw: RawSpawnArgs): SpawnArgs => {
    const { more, ...rest } = leftOut(raw);
    return { ...rest, ...opt("more", more?.map(leftOut)) };
};

// The spawn the tool's arguments ask for, each knob only where named, or why its result schema is no JSON object.
export const spawnAsked = (args: Omit<SpawnArgs, "more">, task: string | undefined): ChildSpawnAsk | { readonly refused: string } => {
    const schema = args.schema === undefined ? undefined : ResultSchemaSchema.safeParse(args.schema);
    if (schema !== undefined && !schema.success) {
        return { refused: "The result schema must be a JSON object: a JSON Schema describing the value you want back." };
    }
    const quoted = quotedPrompt(args.prompt, args.quoteTask, task);
    if ("refused" in quoted) {
        return quoted;
    }
    if (args.answerOnly === true && args.freshOf !== undefined) {
        return { refused: "A review or test pass reads the work it judges, so `freshOf` cannot be `answerOnly`." };
    }
    const folders = foldersAsked(args);
    if ("refused" in folders) {
        return folders;
    }
    return {
        prompt: quoted.prompt,
        ...opt("provider", args.provider),
        ...opt("model", args.model),
        ...opt("description", args.description),
        ...opt("harness", args.harness),
        ...opt("effort", args.effort),
        ...opt("on", args.on),
        ...opt("fallbacks", args.fallbacks),
        ...opt("avoidAccounts", args.avoidAccounts),
        ...opt("result", schema?.data === undefined ? undefined : { schema: schema.data }),
        ...opt("freshOf", args.freshOf),
        ...opt("after", args.after),
        ...opt("retryOf", args.retryOf),
        ...folders,
    };
};

// Every child one spawn call asks for: the call's own, then each of `more` on the call's fields with its own over them.
// A retry and a fresh session each name one child, so neither carries over to the rest. Which files a child gets is one
// choice in two fields, so a child that makes it takes neither of the call's.
export const spawnsAsked = ({ more, ...first }: SpawnArgs): readonly Omit<SpawnArgs, "more">[] => {
    const { retryOf: _retry, freshOf: _fresh, paths, answerOnly, ...shared } = first;
    return [
        first,
        ...(more ?? []).map((child) => ({
            ...shared,
            ...(child.paths === undefined && child.answerOnly === undefined ? { ...opt("paths", paths), ...opt("answerOnly", answerOnly) } : {}),
            ...Object.fromEntries(Object.entries(child).filter(([, value]) => value !== undefined)),
        })),
    ];
};
