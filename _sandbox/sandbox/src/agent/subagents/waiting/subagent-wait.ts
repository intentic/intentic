import { HISTORY_ROOT } from "@intentic/constants";
import { join } from "node:path";
import { retainToolText, type McpOutputOptions } from "../../../guard/mcp-output.js";
import { spawnCatalogText } from "../spawn-catalog.js";
import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import { sdk } from "../../../engines/claude-sdk.js";
import { type AgentHarness, AgentHarnessSchema, type AgentProvider, AgentProviderSchema } from "@intentic/sandbox-contract/schemas/agent";
import { toolAnnotations } from "@intentic/sandbox-contract/peer-mcp-server";
import { isHomeConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import { z } from "zod";
import { type ChildRehome, type ChildSupervisor, type OwnLane, spawnedNote } from "../children.js";
import { SPAWN_FIELDS, SPAWN_HARNESS_WORDS, type SpawnArgs, spawnArgsOf, spawnAsked, spawnsAsked } from "./spawn-args.js";
import { type ChildResultDoor, resultTaken } from "../child-records.js";
import { ResultValueSchema, resultValidator } from "../child-result.js";
import { HALF_A_MOVE } from "../child-words.js";
import { SETTLE_WORDS } from "../child-held.js";
import { CHILD_BRIEF_WORDS } from "../starting/child-preamble.js";
import type { ChildLookups } from "./work-wait.js";
import { waitTool } from "./wait-tool.js";
import { opt } from "../../../opt.js";
import type { ConversationActors } from "../../../conversations/actor/conversation-actors.js";
import { backgroundJobOf, jobFinished, keepBackgroundJob, type KeepOutcome, stopBackgroundJob } from "../../tools/jobs/background-jobs.js";
import { jobReport } from "../../tools/jobs/job-report.js";
import { loadedTools, type ToolLoading } from "../../../engines/tool-loading.js";

// One tool as the SDK's server takes it.
export type ServerTool = NonNullable<Parameters<ReturnType<typeof sdk>["createSdkMcpServer"]>[0]["tools"]>[number];

export interface SubagentWaitDeps {
    // The conversation whose children this turn may wait on; a parent supervises only its own.
    readonly conversationId: string | undefined;
    // Where its children and background commands are held, the queue a report a wait took is withdrawn from, and the
    // events a wait's name not found yet is looked for again on.
    readonly conversations: Pick<ConversationActors, "holdings" | "queued" | "send" | "observe">;
    // The turn's own abort; a parked wait settles when the turn is stopped.
    readonly signal: AbortSignal;
    // The child-agent engine (spawn, steer, answer); absent means the spawn/send/answer tools are not offered.
    readonly children?: ChildSupervisor;
    // Where this turn hands its result, when it is a spawned child its parent gave a result schema (children.ts
    // childResultDoor); absent for every other turn, which gets no `result` tool.
    readonly result?: ChildResultDoor;
    // More tools for the same server, built by whoever mounts it: the workflow tools over this turn's runs
    // (agent/subagents/workflows/script-run-tools.ts), which reach the child engine from above, so this server never names them.
    readonly extraTools?: readonly ServerTool[];
    readonly logsDir?: string;
    // Hands each report over whole, for a caller that bounds it where its reader can retrieve the rest: the parent answering
    // a runner's turn (runners/fleet/runner-subagents.routes.ts), whose retained file would be on the wrong machine.
    readonly wholeReports?: boolean;
    // Which of the server's tools ride every request (engines/tool-loading.ts); absent loads them all.
    readonly loading?: ToolLoading;
    // The provider and model this turn runs on (child-spec.ts parentLaneOf), which the spawn's words name as what a child
    // naming neither runs on; absent, they ask for both.
    readonly lane?: OwnLane | undefined;
    // The words that started this turn, which a spawn's `quoteTask` appends to a child's prompt word for word; absent
    // where the turn has none to quote (a runner's forwarded call), and such a spawn is refused.
    readonly task?: string | undefined;
}

// How much of one report a wait hands over whole: its head and its tail, the rest kept behind a retrieval handle.
export interface ReportBound {
    readonly whole: number;
    readonly head: number;
    readonly tail: number;
}
const REPORT_BOUND: ReportBound = { whole: 12_000, head: 4_000, tail: 7_000 };
// A home conversation keeps every report it reads in a session it means to keep small (home/home-rollover.ts), and its
// policy reads the report and its verification to judge, not to rewrite it: the shape and the verdict fit in this.
export const HOME_REPORT_BOUND: ReportBound = { whole: 4_000, head: 1_500, tail: 2_000 };

// Bound each report before JSON serialization, preserving the surrounding wait status and verification fields.
export const boundChildReport = (report: string | undefined, options: McpOutputOptions, bound: ReportBound = REPORT_BOUND): string | undefined => {
    if (report === undefined || report.length <= bound.whole) {
        return report;
    }
    const path = retainToolText(report, options);
    if (path === undefined) {
        return report;
    }
    const kept = bound.head + bound.tail;
    return `${report.slice(0, bound.head)}\n… report middle omitted …\n${report.slice(-bound.tail)}\n--- ${report.length - kept} chars cut · full: retrieve-output ${path} [pattern]`;
};

/** How much of a report a turn of this conversation is handed whole. */
export const reportBoundOf = (conversationId: string | undefined): ReportBound =>
    conversationId !== undefined && isHomeConversationId(conversationId) ? HOME_REPORT_BOUND : REPORT_BOUND;

const reportOf = (deps: SubagentWaitDeps, childId: string): string | undefined =>
    deps.wholeReports === true
        ? deps.children?.report(childId)
        : boundChildReport(deps.children?.report(childId), { logsDir: deps.logsDir ?? join(HISTORY_ROOT, "logs") }, reportBoundOf(deps.conversationId));

// What a wait reads of a spawned child beyond its row, from the child engine where this turn has one.
const lookupsOf = (deps: SubagentWaitDeps): ChildLookups => ({
    pendingQuestion: (childId) => deps.children?.pendingQuestion(childId),
    report: (childId) => reportOf(deps, childId),
    landing: (childId) => deps.children?.landing(childId),
    machine: (childId) => deps.children?.machine?.(childId),
    result: (childId) => deps.children?.result(childId),
});


const KEEP_ANSWERS = {
    kept: "Kept: it keeps running for the person after your turn ends. Give them its address in your reply.",
    unknown: "No background command of this conversation has that ID.",
    ended: "That command has already exited, so there is nothing to keep running.",
    stopped: "That command is being stopped, so it cannot be kept. Start it again and keep the new one.",
} as const satisfies Record<KeepOutcome, string>;

/* A STOP THAT TAKES EVERY ID A JOB IS NAMED BY. A foreground call that runs past its time is filed as a job under the
   sandbox's own id, the only one it has, and that id is what `wait` and every note about the job name. The CLI's TaskStop
   cannot take it: its validateInput looks the id up in the CLI's own task list and answers "No task found with ID" before
   any PreToolUse hook runs (Claude Code 0.3.310), so the hook agent-terminals.ts kept for exactly this never fired, and
   about 55 stops a week failed and left the command running (170 from 10-02 to 10-26). This takes the CLI's id too, so
   one tool stops any background command whichever id the agent holds. */
const STOP_WORDS =
    "Stop a background command of yours (run_in_background, or a Bash call that outlived its window) by the ID `wait` " +
    "and its notes name it by, which TaskStop does not know, or the one its Bash call returned. Ends it and everything " +
    "it started, and answers its exit code and output tail.";

const STOP_ANSWERS = {
    stopped: "Stopped: the command and what it started were ended. Nothing more to stop.",
    ended: "That command had already exited, so there was nothing left to stop.",
    unknown: "No background command of this conversation has that ID.",
} as const;

// The tool's whole answer as one JSON text block, so the model can branch on `outcome` without parsing prose.
const answer = (payload: Record<string, unknown>): { content: [{ type: "text"; text: string }] } => ({
    content: [{ type: "text", text: JSON.stringify(payload) }],
});

// What the send tool tells the model, kept outside the server it is mounted on.
const SEND_WORDS =
    "Steer or continue a subagent you spawned: a working one gets the message mid-turn where its runtime takes one; a " +
    "finished one runs a follow-up turn in its own session, so refinement costs a message rather than a fresh agent. " +
    "Supervise it with wait. A message the owner must allow returns at once and goes when they do. Name a provider and " +
    "model to move a finished, failed or paused one there: it carries on in its own worktree from its own record, the " +
    "way on for a child refused on its provider, where a fresh spawn would start over.";

// A move with a send: the provider and model its next turn runs on, the loop and effort only where named.
const REHOME_FIELDS = {
    provider: AgentProviderSchema.optional().describe("Move it to this provider for this turn; needs `model`."),
    model: z.string().min(1).optional().describe("The model on that provider; needs `provider`."),
    harness: AgentHarnessSchema.optional().describe(SPAWN_HARNESS_WORDS),
    effort: z.string().optional().describe("How hard it should think there, where that provider offers a choice."),
};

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
const resultTool = (door: ChildResultDoor) =>
    sdk().tool(
        "result",
        "Hand your parent the structured result it asked for in your task, as `value` matching the schema it gave. Call it " +
            "once the work is done; a value that does not match is refused with why, so fix it and call again. Calling it " +
            "again replaces the value. Then end your turn with a short report.",
        { value: resultValidator(door.schema) },
        async (args) => {
            const parsed = ResultValueSchema.safeParse(args.value);
            if (!parsed.success) {
                return answer({ ok: false, message: "The value must be JSON." });
            }
            return answer(resultTaken(door.take(parsed.data)));
        },
        { annotations: toolAnnotations("write") },
    );

// The merge door's words. Loaded on every request of a turn that may delegate since 2026-12-01 (engines/tool-loading.ts),
// so they say only when it applies and what it writes: the order to merge in is the spawn's to say, where `after` is.
// Rebasing a held branch onto what landed before merging it would leave the same markers: the merge is already git's
// three-way one from the branch's own anchor (land/patch/three-way.ts), and what clashes is two children's edits to the
// same lines, which only an order (`after`) or a person resolves.
const MERGE_WORDS =
    "Bring a subagent's work held on its branch into your checkout, with conflict markers where it clashes, to resolve as " +
    "you would a branch's. Work is held when it clashed with your edits, you cancelled it, or you judge your subagents' " +
    "work before taking it (wait's `landing` says); otherwise it reaches your checkout by itself.";

// The parent's word that a held child's work is in its checkout already (child-held.ts settleHeldChild).
const settleTool = (children: ChildSupervisor) =>
    sdk().tool(
        "settle",
        SETTLE_WORDS,
        { child: z.string().min(1).describe("The subagent's id, from spawn.") },
        async (args) => answer(await children.settle(args.child)),
        { annotations: toolAnnotations("write") },
    );

// What the spawn tool tells the model, kept outside the server it is mounted on. Cut by half on 2026-11-30, since a
// delegating turn sends it with every request: what the answer, the wait tool and each field already say is theirs.
// 2026-12-01, ADEMark C1: it names the turn's own provider and model, which a child naming neither runs on (child-spec.ts
// onOwnLane), since a lead told only to "name your own" guessed `anthropic` for `claude` and lost its whole first fan-out;
// it asks for the spawn before any survey (a lead spent a minute on four commands exploring the sandbox first), for tests
// in proportion (children wrote 131K output tokens against Claude Code's 86K, briefed to test "every bullet"), and for
// merging as each child ends, in the order shared files build. 2026-12-08: it points at `quoteTask`, since a lead copied
// the person's four items out again as its briefs, the slowest stretch before any child started.
const ownLaneWords = (own: OwnLane | undefined): string => {
    if (own === undefined) {
        return "Name its `provider` and `model`; `providers` lists them.";
    }
    if (own.model === undefined) {
        return `Left out, \`provider\` is your own, \`${own.provider}\`; name a \`model\`, which \`providers\` lists.`;
    }
    const effort = own.effort === undefined ? "" : ` On it, a child thinks as hard as you, \`${own.effort}\`, unless you name an \`effort\`.`;
    return `Left out, \`provider\` and \`model\` are your own, \`${own.provider}\` and \`${own.model}\`: name them only for another model, which \`providers\` lists.${effort}`;
};

const spawnWords = (own: OwnLane | undefined): string =>
    "Start a subagent: a full agent, as its own conversation in a worktree cut from your current work. It keeps working after " +
    "your turn ends, and its finished work comes back into your checkout, or is held for merge where it clashes with your " +
    "edits. Returns its id at once: `wait` on it; if your turn ends first, its report or question wakes this conversation. " +
    `Write a self-contained prompt: it sees none of this conversation. ${CHILD_BRIEF_WORDS} ${ownLaneWords(own)} ` +
    "When the task already names the items, spawn them first, before surveying the repository or the sandbox: each " +
    "child reads the code it needs, and `quoteTask` hands it the task's own words for its item. Merge held work as each child finishes; where items share a file, chain them with " +
    "`after` or merge in the order they build on each other.";

// One child started, or why not, as the answer names it.
type SpawnAnswer = { readonly ok: true; readonly child: string; readonly note: string } | { readonly ok: false; readonly message: string };

const spawnOne = async (children: ChildSupervisor, args: Omit<SpawnArgs, "more">, task: string | undefined): Promise<SpawnAnswer> => {
    const asked = spawnAsked(args, task);
    if ("refused" in asked) {
        return { ok: false, message: asked.refused };
    }
    const result = await children.spawn(asked);
    return result.ok ? { ok: true, child: result.id, note: spawnedNote(result.id, result.note, result.held === true) } : { ok: false, message: result.message };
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

// The background commands' own tools, beside wait: keep one running for the person, or stop one.
const commandTools = (deps: SubagentWaitDeps): ServerTool[] => [
    sdk().tool(
        "keep",
        "Leave a command you ran with run_in_background running for the person after your turn ends: a dev server " +
            "or preview you started FOR them. Only this call keeps one, whatever your reply says: a server you reached " +
            "and did not keep is stopped when your turn ends. A kept command wakes nobody when it exits and the person " +
            "stops it from chat or Preview, so give them its address in your reply.",
        {
            target: z.string().min(1).describe("The background command's ID, as its Bash call returned it"),
            reason: z.string().min(1).max(200).describe('What the person gets, e.g. "dev server for you at http://localhost:5173"'),
        },
        (args) => {
            if (deps.conversationId === undefined) {
                return Promise.resolve(answer({ ok: false, message: "This turn has no conversation, so nothing it starts outlives it." }));
            }
            const outcome = keepBackgroundJob(deps.conversations, deps.conversationId, args.target, args.reason);
            return Promise.resolve(answer({ ok: outcome === "kept", message: KEEP_ANSWERS[outcome] }));
        },
        // Changes what the turn's ending does with the job, and nothing else.
        { annotations: toolAnnotations("write") },
    ),
    sdk().tool(
        "stop",
        STOP_WORDS,
        { target: z.string().min(1).describe("The background command's ID, as `wait` or the note about it named it") },
        async (args) => {
            if (deps.conversationId === undefined) {
                return answer({ ok: false, outcome: "unknown", message: STOP_ANSWERS.unknown });
            }
            const job = backgroundJobOf(deps.conversations, deps.conversationId, args.target);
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
        },
        { annotations: toolAnnotations("write") },
    ),
];

// Starting children: what they could run on, and the spawn itself.
const spawningTools = (deps: SubagentWaitDeps): ServerTool[] => [
    sdk().tool(
        "providers",
        "What a subagent could be spawned on now: each connected provider, its models, the allowance each has left " +
            "and in which pool (five-hour, weekly), how many of this sandbox's agents run on each, and when each last ran " +
            "out. Call it to choose a model other than your own, or to check room before a large fan-out; a spawn naming " +
            "none runs on your own and needs no call. Models known to be spent are left out, and a spawn naming one is " +
            "refused; a provider publishing no allowance reads as not metered. Each metered provider carries a budget " +
            "line: how many more children of its usual model fit now. Spawn what the work needs: one the accounts cannot " +
            "carry waits as pending and starts by itself when room opens.",
        {},
        async () => {
            const children = deps.children;
            if (children === undefined) {
                return answer({ ok: false, message: "This turn cannot spawn agents." });
            }
            // The listing as the CLI prints it: what each model has left and in which pool, how many
            // agents already run on each provider, when each last ran out. Raw rows once went out
            // here instead, and every word added to the listing for a fan-out never reached the model.
            return { content: [{ type: "text" as const, text: spawnCatalogText(await children.providers()) }] };
        },
        { annotations: toolAnnotations("read") },
    ),
    sdk().tool(
        "spawn",
        spawnWords(deps.lane),
        SPAWN_FIELDS,
        async (args) => {
            const children = deps.children;
            if (children === undefined) {
                return answer({ ok: false, message: "This turn cannot spawn agents." });
            }
            return answer(await spawnAll(children, spawnArgsOf(args), deps.task));
        },
        // Commits a provider's allowance to a new agent, and nothing later gives it back.
        { annotations: toolAnnotations("destructive") },
    ),
    delegateTool(deps),
];

// Handing a task to another sandbox as the person this conversation works for (links/linked-destinations.ts,
// 2026-11-24): no link card, so it lives here beside spawn; a link card keeps its own `mcp__<card>__delegate`. Since
// 2026-11-27 `to` names a contact first (links/contact-children.ts), which also has its own `mcp__<contact>__delegate`.
const delegateTool = (deps: SubagentWaitDeps): ServerTool =>
    sdk().tool(
        "delegate",
        "Hand a task to another sandbox the person you work for is in, as them: no link needed. It runs there with " +
            "their access to that sandbox and lands there by its rules, never in your checkout. Reach for it when the work " +
            "belongs in that sandbox; for more hands on this one's work, spawn instead, and for unattended work under another " +
            "sandbox's own terms, or a sandbox the person is not in, use its link's delegate. The first hand-over to a " +
            "sandbox raises a card: the answer is `open` and nothing was sent; call again once they allow it. Returns a " +
            "subagent id at once, which wait, send, answer and cancel take. Give it a self-contained task: its closing " +
            "report, read as outside content, is all that comes back. A contact named by its name or address takes it " +
            "first, as a message under the grant it gave.",
        {
            to: z.string().min(1).describe("The sandbox's name or id, as the person knows it, or a contact's name or address."),
            task: z.string().min(1).describe("The whole task, self-contained."),
            description: z.string().max(200).optional().describe("One line naming the task, for the board on both sides."),
        },
        async (args) => {
            const children = deps.children;
            if (children === undefined) {
                return answer({ ok: false, message: "This turn may not hand work on: it was started by outside content, or its role does not delegate." });
            }
            const result = await children.delegate({ to: args.to, via: "person", task: args.task, description: args.description });
            if (result.ok) {
                return answer({ ok: true, child: result.id, ...opt("note", result.note) });
            }
            return answer(result.open === undefined ? { ok: false, message: result.message } : { ok: false, state: "open", need: result.open, message: result.message });
        },
        // Starts work in another sandbox, on that person's allowance there, which nothing here can take back.
        { annotations: toolAnnotations("destructive") },
    );

// Steering children once they run: words, a stop, an answer, and bringing in or settling their held work.
const steeringTools = (children: ChildSupervisor): ServerTool[] => [
    sdk().tool(
        "send",
        SEND_WORDS,
        {
            child: z.string().min(1).describe("The subagent's id, from spawn."),
            message: z.string().min(1).describe("What to tell it, self-contained."),
            ...REHOME_FIELDS,
        },
        async (args) => {
            const rehome = rehomeOf(args);
            if (rehome === undefined && [args.provider, args.model, args.harness, args.effort].some((part) => part !== undefined)) {
                return answer(HALF_A_MOVE);
            }
            return answer(await children.send(args.child, args.message, rehome));
        },
        { annotations: toolAnnotations("write") },
    ),
    sdk().tool(
        "cancel",
        "Stop a subagent below you and every subagent below it: its running turn, a start waiting for memory, or a " +
            "re-run the sandbox booked for it (status `paused`). Any subagent below you may be named; `all` stops every " +
            "one of yours. It stays stopped, with the background jobs and watches it left, until a message reaches it. " +
            "Use it when you will do the work another way, so the original never resumes and duplicates it. What it wrote " +
            "stays on its branch, for a later send or merge. A start or message waiting on the owner's card is theirs to " +
            "decline, not yours to withdraw.",
        { child: z.string().min(1).describe("The subagent's id (from spawn, wait or `agents list`), or `all` for every one of yours.") },
        async (args) => {
            return answer(await children.cancel(args.child));
        },
        // Ends work in flight, and nothing gives it back but a new message.
        { annotations: toolAnnotations("destructive") },
    ),
    sdk().tool(
        "answer",
        "Answer a QUESTION a subagent you spawned is parked on (wait reports blocked and carries the question). " +
            "Pass one entry per question: its own text, and your picks as chosen option labels or your own words. " +
            "Only questions: a permission hold or a plan approval is the owner's consent to give, and this tool " +
            "refuses those.",
        {
            child: z.string().min(1).describe("The subagent's id, from spawn."),
            // Never z.record: the SDK's JSON-schema converter throws on one, emptying this server's tools/list.
            answers: z
                .array(
                    z.object({
                        question: z.string().min(1).describe("The question's own text."),
                        picks: z.array(z.string()).describe("The chosen option labels, or your own words."),
                    }),
                )
                .describe("Your picks, one entry per question."),
        },
        async (args) => {
            const picks = Object.fromEntries(args.answers.map((entry) => [entry.question, entry.picks]));
            return answer(await children.answer(args.child, picks));
        },
        { annotations: toolAnnotations("write") },
    ),
    sdk().tool(
        "merge",
        MERGE_WORDS,
        { child: z.string().min(1).describe("The subagent's id, from spawn.") },
        async (args) => {
            return answer(await children.merge(args.child));
        },
        { annotations: toolAnnotations("write") },
    ),
    settleTool(children),
];

/** The `wait` tool over this turn's children and commands, on the signal `deps` names. */
const subagentWaitTool = (deps: SubagentWaitDeps): ServerTool =>
    waitTool({ conversationId: deps.conversationId, conversations: deps.conversations, signal: deps.signal, lookups: lookupsOf(deps) });

// What the mount may do with the server's tools: hand some elsewhere, given a `wait` of this turn's on a signal of its own.
export type SubagentToolsWrap = (tools: ServerTool[], waitOn: (signal: AbortSignal) => ServerTool) => ServerTool[];

/** Every tool of the `subagents` server for this turn, as the server mounts them and the parent's runner door runs them. */
export const subagentTools = (deps: SubagentWaitDeps): ServerTool[] => [
    ...(deps.children === undefined ? [] : [...spawningTools(deps), ...steeringTools(deps.children)]),
    subagentWaitTool(deps),
    ...(deps.result === undefined ? [] : [resultTool(deps.result)]),
    ...(deps.extraTools ?? []),
    ...commandTools(deps),
];

export const subagentWaitServer = (deps: SubagentWaitDeps, wrap: SubagentToolsWrap = (tools) => tools): McpSdkServerConfigWithInstance =>
    sdk().createSdkMcpServer({
        name: "subagents",
        // In the prompt, not behind tool search, at least `spawn` and `wait`: a supervising parent reaches for them
        // mid-flight. `wrap` lets the mount hand some tools elsewhere (a runner's to its parent, parent-forward.ts).
        ...loadedTools("subagents", wrap(subagentTools(deps), (signal) => subagentWaitTool({ ...deps, signal })), deps.loading),
    });
