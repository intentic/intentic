import { HISTORY_ROOT } from "@intentic/constants";
import { join } from "node:path";
import { AgentHarnessSchema, type AgentHarness, type AgentProvider, AgentProviderSchema } from "@intentic/sandbox-contract/schemas/agent";
import { z } from "zod";
import type { ConversationActors } from "../../../conversations/actor/conversation-actors.js";
import { sdk } from "../../../engines/claude-sdk.js";
import { opt } from "../../../opt.js";
import { backgroundJobOf, jobFinished, jobWritten, keepBackgroundJob, type KeepOutcome, stopBackgroundJob } from "../../tools/jobs/background-jobs.js";
import { jobReport } from "../../tools/jobs/job-report.js";
import { type ChildResultDoor, resultTaken } from "../child-records.js";
import { ResultValueSchema, resultValidator } from "../child-result.js";
import { HALF_A_MOVE } from "../child-words.js";
import { type ChildRehome, type ChildSpawnResult, type ChildSupervisor, spawnedNote } from "../children.js";
import { spawnCatalogText } from "../spawn-catalog.js";
import { moveAsked } from "./move-names.js";
import { fitWaitAnswer, reportBoundOf } from "./report-bound.js";
import { SPAWN_FIELDS, type SpawnArgs, spawnArgsOf, spawnAsked, spawnsAsked } from "./spawn-args.js";
import { waitTool } from "./wait-tool.js";
import type { ChildLookups } from "./work-wait.js";

/* EVERYTHING A CONVERSATION DOES TO THE WORK IT STARTED, IN ONE TABLE (2026-12-28): spawn, wait, send, stop, and the
   rest, each under the name move-names.ts keeps for it. The agent's tools (subagent-wait.ts), the shell's `agents` and
   `contacts` commands (children.routes.ts) and the parent's door for its runners (runners/fleet/runner-subagents.routes.ts)
   each call these, and the route wrapped over them (parent-forward.ts) decides where one runs: here, or at the parent of a
   runner. Until then the shell had a door of its own onto the child engine, which that route never reached: `agents
   spawn` from a turn on a runner started a child of the runner's. A move is asked by programs, never listed to a model, so
   it carries no words; the tools' are subagent-wait.ts's. */

// One tool as the SDK's server takes it, which a move is as well: its name, its arguments' schema and its handler.
export type ServerTool = NonNullable<Parameters<ReturnType<typeof sdk>["createSdkMcpServer"]>[0]["tools"]>[number];
export type ToolResult = Awaited<ReturnType<ServerTool["handler"]>>;
// What the SDK hands a handler beside its arguments, passed through untouched.
export type ToolExtra = Parameters<ServerTool["handler"]>[1];

export interface SubagentMoveDeps {
    // The conversation whose children this turn may wait on; a parent supervises only its own.
    readonly conversationId: string | undefined;
    // Where its children and background commands are held, the queue a report a wait took is withdrawn from, and the
    // events a wait's name not found yet is looked for again on.
    readonly conversations: Pick<ConversationActors, "holdings" | "queued" | "send" | "observe">;
    // The turn's own abort; a parked wait settles when the turn is stopped.
    readonly signal: AbortSignal;
    // The child-agent engine (spawn, steer, answer); absent means the moves on children are not offered.
    readonly children?: ChildSupervisor;
    // What a wait reads of a child beyond its row, where the caller may wait but not supervise (a shell of a turn that
    // was never armed); left out, the engine's own.
    readonly lookups?: ChildLookups;
    // Where this turn hands its result, when it is a spawned child its parent gave a result schema (children.ts
    // childResultDoor); absent for every other turn, which gets no `result`.
    readonly result?: ChildResultDoor;
    // More moves for the same table, built by whoever mounts it: a turn's fan-outs (workflows/script-run-tools.ts) and the
    // shell's own (shell-moves.ts), which reach what they act on from above.
    readonly more?: readonly ServerTool[];
    readonly logsDir?: string;
    // Hands each report over whole, for a caller that bounds it where its reader can retrieve the rest: the parent answering
    // a runner's turn (runners/fleet/runner-subagents.routes.ts), whose retained file would be on the wrong machine.
    readonly wholeReports?: boolean;
    // The most characters of one answer the turn's CLI hands over, where its profile lowers its cap
    // (run/decide/profile-loop.ts turnResultCharsOf); absent, guard/mcp-output.ts MCP_RESULT_CHARS.
    readonly resultChars?: number;
    // The words that started this turn, which a spawn's `quoteTask` appends to a child's prompt word for word; absent
    // where the turn has none to quote (a runner's forwarded call), and such a spawn is refused.
    readonly task?: string | undefined;
    // How long `wait` gives a name that matches nothing yet to appear (wait-targets.ts); absent, its few seconds.
    readonly appearMs?: number;
}

// The text a wait's answer is handed over in: bounded here, or whole for a caller that bounds it where its reader can
// retrieve the rest (wholeReports).
const answerTextOf = (deps: SubagentMoveDeps): ((json: string) => string) | undefined =>
    deps.wholeReports === true
        ? undefined
        : (json) =>
              fitWaitAnswer(
                  json,
                  { logsDir: deps.logsDir ?? join(HISTORY_ROOT, "logs"), conversationId: deps.conversationId },
                  reportBoundOf(deps.conversationId),
                  deps.resultChars,
              );

// What a wait reads of a spawned child beyond its row, from the child engine where this turn has one.
const lookupsOf = (deps: SubagentMoveDeps): ChildLookups =>
    deps.lookups ?? {
        pendingQuestion: (childId) => deps.children?.pendingQuestion(childId),
        // Whole: the wait's answer bounds every report it carries together (report-bound.ts fitWaitAnswer).
        report: (childId) => deps.children?.report(childId),
        landing: (childId) => deps.children?.landing(childId),
        machine: (childId) => deps.children?.machine?.(childId),
        result: (childId) => deps.children?.result(childId),
    };

const KEEP_ANSWERS = {
    kept: "Kept: it keeps running for the person after your turn ends.",
    unknown: "No background command of this conversation has that ID.",
    ended: "That command has already exited, so there is nothing to keep running.",
    stopped: "That command is being stopped, so it cannot be kept.",
} as const satisfies Record<KeepOutcome, string>;

const STOP_ANSWERS = {
    stopped: "Stopped: the command and what it started were ended. Nothing more to stop.",
    ended: "That command had already exited, so there was nothing left to stop.",
    unknown: "No background command of this conversation has that ID.",
} as const;

/** A whole answer as one JSON text block, so its reader can branch on `ok` or `outcome` without parsing prose. */
export const answer = (payload: object): ToolResult => ({ content: [{ type: "text", text: JSON.stringify(payload) }] });

/** One move. */
export const move = <Shape extends z.ZodRawShape>(
    name: string,
    fields: Shape,
    run: (args: z.infer<z.ZodObject<Shape>>) => Promise<ToolResult> | ToolResult,
): ServerTool => {
    const schema = z.object(fields);
    return sdk().tool(name, name, fields, async (args) => run(schema.parse(args)));
};

const CHILD_FIELD = { child: z.string().min(1) };

const rehomeOf = (args: {
    readonly provider?: AgentProvider | undefined;
    readonly model?: string | undefined;
    readonly harness?: AgentHarness | undefined;
    readonly effort?: string | undefined;
}): ChildRehome | undefined =>
    args.provider === undefined || args.model === undefined
        ? undefined
        : { provider: args.provider, model: args.model, ...opt("harness", args.harness), ...opt("effort", args.effort) };

// The child's own door for its result: the input is the parent's schema itself, so its runtime shows the model the exact
// shape and the SDK refuses a value that does not match before the handler runs, said back to the model to fix.
const resultMove = (door: ChildResultDoor): ServerTool =>
    move("result", { value: resultValidator(door.schema) }, (args) => {
        const parsed = ResultValueSchema.safeParse(args.value);
        return answer(parsed.success ? resultTaken(door.take(parsed.data)) : { ok: false, message: "The value must be JSON." });
    });

// One child started, or why not, as the answer names it. `held` where it waits for a person, a seat or memory first.
type SpawnAnswer = { readonly ok: true; readonly child: string; readonly note: string; readonly held?: true } | { readonly ok: false; readonly message: string };

const spawnOne = async (children: ChildSupervisor, args: Omit<SpawnArgs, "more">, task: string | undefined): Promise<SpawnAnswer> => {
    const asked = spawnAsked(args, task);
    if ("refused" in asked) {
        return { ok: false, message: asked.refused };
    }
    const result = await children.spawn(asked);
    return result.ok
        ? { ok: true, child: result.id, note: spawnedNote(result.id, result.note, result.held === true), ...opt("held", result.held) }
        : { ok: false, message: result.message };
};

// One child answers as it always did; several start together, since the supervisor already admits concurrent spawns (a
// workflow's agents start eight at once) and the tool runs alone, so a fan-out of separate calls started one per round
// trip, about 9 s apart on 2026-11-30. Each still answers for itself: one refused does not undo its siblings.
const spawnAll = async (
    children: ChildSupervisor,
    args: SpawnArgs,
    task: string | undefined,
): Promise<SpawnAnswer | { readonly ok: boolean; readonly children: readonly SpawnAnswer[] }> => {
    const asked = spawnsAsked(args);
    if (asked.length === 1) {
        return spawnOne(children, args, task);
    }
    const started = await Promise.all(asked.map((each) => spawnOne(children, each, task)));
    return { ok: started.some((each) => each.ok), children: started };
};

// The background commands' own moves: keep one running for the person, or stop one. They run where the command does.
const commandMoves = (deps: SubagentMoveDeps): ServerTool[] => [
    move("keep", { target: z.string().min(1), reason: z.string().min(1).max(200) }, async (args) => {
        if (deps.conversationId === undefined) {
            return answer({ ok: false, message: "This turn has no conversation, so nothing it starts outlives it." });
        }
        const outcome = keepBackgroundJob(deps.conversations, deps.conversationId, args.target, args.reason);
        const job = backgroundJobOf(deps.conversations, deps.conversationId, args.target);
        if (job !== undefined) {
            await jobWritten(job);
        }
        return answer({ ok: outcome === "kept", message: KEEP_ANSWERS[outcome] });
    }),
    move("stop", { target: z.string().min(1) }, async (args) => {
        const job = deps.conversationId === undefined ? undefined : backgroundJobOf(deps.conversations, deps.conversationId, args.target);
        if (job === undefined) {
            return answer({ ok: false, outcome: "unknown", message: STOP_ANSWERS.unknown });
        }
        // A job an earlier turn's ending handed to a watch keeps it, as on TaskStop's path: its exit then wakes
        // the conversation once, saying it ended.
        const outcome = (await stopBackgroundJob(deps.conversations, job, "agent")) ? "stopped" : "ended";
        return answer({
            ok: true,
            outcome,
            message: STOP_ANSWERS[outcome],
            ...opt("job", jobFinished(job) ? await jobReport(deps.conversations, job) : undefined),
        });
    }),
];

// A hand-over's answer; `open` names the card asking the person for their first leave, so nothing was sent.
const handedOver = (result: ChildSpawnResult): object => {
    if (result.ok) {
        return { ok: true, child: result.id, ...opt("note", result.note) };
    }
    return result.open === undefined ? { ok: false, message: result.message } : { ok: false, state: "open", need: result.open, message: result.message };
};

// Starting work: what a child could run on, a child, and a task in another sandbox (links/linked-destinations.ts), which
// `to` names as a contact first (links/contact-children.ts).
const startingMoves = (children: ChildSupervisor, task: string | undefined): ServerTool[] => [
    // `all` names every unmetered model, which the listing counts the tail of; `rows` answers it as data beside its text.
    // A parent from before either answers the text alone.
    move("providers", { all: z.boolean().optional(), rows: z.boolean().optional() }, async ({ all, rows }) => {
        const providers = await children.providers();
        const text = spawnCatalogText(providers, Date.now(), { all: all === true });
        return rows === true ? answer({ providers, text }) : { content: [{ type: "text", text }] };
    }),
    move("spawn", SPAWN_FIELDS, async (args) => answer(await spawnAll(children, spawnArgsOf(args), task))),
    move(
        "delegate",
        {
            to: z.string().min(1),
            task: z.string().min(1),
            description: z.string().max(200).optional(),
            // Whose contact is meant where both have one: the person's this conversation works for, unless it says the
            // sandbox's. A parent from before reads neither, and takes the person's.
            via: z.enum(["person", "sandbox"]).optional(),
        },
        async ({ to, task: asked, description, via }) => answer(handedOver(await children.delegate({ to, ...(via === "sandbox" ? {} : { via: "person" }), task: asked, description }))),
    ),
];

// Steering what runs: words, a stop, an answer, and bringing in or settling its held work.
const steeringMoves = (children: ChildSupervisor): ServerTool[] => [
    move(
        "send",
        { ...CHILD_FIELD, message: z.string().min(1), provider: AgentProviderSchema.optional(), model: z.string().min(1).optional(), harness: AgentHarnessSchema.optional(), effort: z.string().optional() },
        async (args) => {
            const rehome = rehomeOf(args);
            if (rehome === undefined && [args.provider, args.model, args.harness, args.effort].some((part) => part !== undefined)) {
                return answer(HALF_A_MOVE);
            }
            return answer(await children.send(args.child, args.message, rehome));
        },
    ),
    move("cancel", CHILD_FIELD, async ({ child }) => answer(await children.cancel(child))),
    move(
        "answer",
        {
            ...CHILD_FIELD,
            // Never z.record: the SDK's JSON-schema converter throws on one, emptying the server's tools/list.
            answers: z.array(z.object({ question: z.string().min(1), picks: z.array(z.string()) })).optional(),
            // A bare answer, onto the question the child is parked on; on a card of several the rest are unanswered.
            text: z.string().min(1).optional(),
        },
        async ({ child, answers, text }) => {
            if (answers === undefined && text === undefined) {
                return answer({ ok: false, message: "Give the picks for its question." });
            }
            const picks =
                answers === undefined
                    ? { [children.pendingQuestion(child)?.questions?.[0]?.question ?? ""]: [text ?? ""] }
                    : Object.fromEntries(answers.map((entry) => [entry.question, entry.picks]));
            return answer(await children.answer(child, picks));
        },
    ),
    move("merge", CHILD_FIELD, async ({ child }) => answer(await children.merge(child))),
    // The parent's word that a held child's work is in its checkout already (child-held.ts settleHeldChild).
    move("settle", CHILD_FIELD, async ({ child }) => answer(await children.settle(child))),
];

/** The `wait` move over this conversation's children and commands, on the signal `deps` names. */
export const waitMove = (deps: SubagentMoveDeps): ServerTool =>
    waitTool({
        conversationId: deps.conversationId,
        conversations: deps.conversations,
        signal: deps.signal,
        lookups: lookupsOf(deps),
        ...opt("answerText", answerTextOf(deps)),
        ...opt("appearMs", deps.appearMs),
    });

/** Every move of this conversation's, run here. */
export const subagentMoves = (deps: SubagentMoveDeps): ServerTool[] => [
    ...(deps.children === undefined ? [] : [...startingMoves(deps.children, deps.task), ...steeringMoves(deps.children)]),
    waitMove(deps),
    ...(deps.result === undefined ? [] : [resultMove(deps.result)]),
    ...(deps.more ?? []),
    ...commandMoves(deps),
];

/** A `wait` of this turn's on a signal of its own, and, with `appearMs`, its own patience for a name it does not know. */
export type WaitOn = (signal: AbortSignal, appearMs?: number) => ServerTool;

/** Where the moves run: hands some elsewhere (a runner's to its parent), given this turn's own waits. */
export type MovesRoute = (moves: ServerTool[], waitOn: WaitOn) => ServerTool[];

/** The moves as one caller makes them: by name, wherever each runs. */
export interface Moves {
    readonly offers: (name: string) => boolean;
    // The move's own schema checked first, as the SDK checks a tool's call; undefined for a move not offered.
    readonly make: (name: string, args: Readonly<Record<string, unknown>>, extra?: ToolExtra) => Promise<ToolResult | undefined>;
}

export const movesOf = (moves: readonly ServerTool[]): Moves => {
    const named = new Map(moves.map((each) => [each.name, each]));
    return {
        offers: (name) => named.has(name),
        make: async (name, args, extra) => {
            const asked = moveAsked(name, args);
            const found = named.get(asked.name);
            if (found === undefined) {
                return undefined;
            }
            const checked = z.object(found.inputSchema).safeParse(asked.args);
            if (!checked.success) {
                return { ...answer({ ok: false, message: `The \`${asked.name}\` call's arguments do not fit it: ${checked.error.message}` }), isError: true };
            }
            return await found.handler(checked.data, extra ?? {});
        },
    };
};
