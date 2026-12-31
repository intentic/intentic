import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { HookCallback, HookJSONOutput, PostToolUseHookInput } from "@anthropic-ai/claude-agent-sdk";
import type { JsonValue } from "@intentic/base/fetch-json";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { type OutputRepairs, OutputRepairKindSchema } from "@intentic/sandbox-contract/schemas/providers/usage";
import { z } from "zod";
import type { AgentRequest } from "../../agent/providers/agent-request.js";
import type { HeldRun } from "../../agent/run/held/held-run.js";
import { WITHHELD, redactionHooks, withheld } from "../../agent/tools/agent-redaction.js";
import { doorJobSeed, ShellResultTextSchema } from "../../agent/tools/agent-terminals.js";
import { createShellLines } from "../decorators/shell-line.js";
import type { CommandGuard } from "../../guard/command-guard.js";
import { mcpServerOf, sealOutside } from "../../guard/outside-results.js";
import type { TurnTaint } from "../../guard/turn-taint.js";
import { globFolder } from "../../roles/role-scope.js";
import { gateNotesOf, type NotedCall } from "../daemon-tools/gate-notes.js";
import type { HookAnswer, HookEndpoint } from "../daemon-tools/hook-socket.js";
import { createPolicyGate, guardFailed, policyLimitsOf, type PolicyVerdict } from "../daemon-tools/policy-gate.js";
import { piSessionKey } from "./pi-held.js";

// The daemon's end of the Pi extension's tool hooks (pi-extension.ts): one turn's Pi posts every tool call to a socket
// of this turn's own (pi-rpc.ts) before it runs, and every result after, and does what the answer says. Before a call:
// the turn's tool list and the owner's command rules (policy-gate.ts, a held call parking on a card while Pi waits),
// then a shell line's rewrite, the one the Claude Code loop's hook makes (agent-terminals.ts): through bin/tmux-run into
// the conversation's terminal panel, its `{{secret:name}}` references resolved on the way. After a result: every stored
// secret masked to its reference (agent-redaction.ts), outside content sealed and marked (outside-results.ts), and the
// owner's `file.edited` checks run on a file an edit or write tool changed. Every answer the daemon cannot give is a
// refusal or a withheld result, never a call let through unchecked. The extension's output repair (pi-output.ts) also
// posts each intervention it makes, which is tallied here for the turn's usage row.
//
// A Pi held outside the daemon asks again whatever a restart left unanswered (pi-extension.ts). Each verdict is noted before
// it is given, so the next daemon gives the same one, and that daemon answers nothing until the turn's loop is attached.

// The one key the turn's calls are placed under: the socket is this turn's alone, so nothing else can be asking.
const TURN_KEY = "turn";

// Pi's built-in tools under the names the Claude Code loop gives the same tools: what a turn's tool list, the command
// gate's shell classification and the outside-content table are written in. An MCP tool is already `mcp__<server>__<tool>`
// on both, and any other name is checked as it is, so a list that does not name it refuses it.
const CLAUDE_NAMES: ReadonlyMap<string, string> = new Map([
    ["bash", "Bash"],
    ["read", "Read"],
    ["edit", "Edit"],
    ["write", "Write"],
    ["grep", "Grep"],
    ["find", "Glob"],
    ["ls", "LS"],
]);

const piToolName = (tool: string): string => CLAUDE_NAMES.get(tool) ?? tool;

// Pi's Windows shell, which the gate's shell table does not name: its command is handed over as the program outright,
// so the rules read it rather than wave it through as a tool that runs nothing.
const POWERSHELL = "powershell";

// A tool's input and a result's content blocks as JSON, which is all the extension can post.
const ToolInputSchema = z.record(z.string(), z.json());
type ToolInput = z.infer<typeof ToolInputSchema>;
const ContentSchema = z.array(z.json());
type Content = z.infer<typeof ContentSchema>;

// What the extension posts, as far as an answer reads it.
const ToolCallSchema = z.object({ tool: z.string(), id: z.string().optional(), input: ToolInputSchema, cwd: z.string().optional() });
const ToolResultSchema = z.object({
    tool: z.string(),
    id: z.string().optional(),
    input: ToolInputSchema,
    content: ContentSchema,
    isError: z.boolean().optional(),
    cwd: z.string().optional(),
});

// One intervention the output repair made (pi-output.ts); a kind this daemon does not know is not counted.
const RepairSchema = z.object({ kind: OutputRepairKindSchema });

// The fields of a call's input this module reads.
const CommandSchema = z.object({ command: z.string() });
const PathSchema = z.object({ path: z.string() });

const SearchSchema = z.object({ path: z.string().min(1).optional().catch(undefined), pattern: z.string().catch("") });

const UNICODE_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/gu;

// A path as Pi's file tools read it before they open it (1.10.0, utils/paths.js normalizePath): its odd spaces as plain
// ones, one leading `@` dropped, a file URL as the path it names.
const piPath = (path: string): string => {
    const bare = path.replace(UNICODE_SPACES, " ").replace(/^@/u, "");
    if (!bare.startsWith("file://")) {
        return bare;
    }
    try {
        return fileURLToPath(bare);
    } catch {
        // allow(silent-catch): a URL that names no local path (another host's) fails in Pi's own reading of it too.
        return bare;
    }
};

// What a file tool's call points at, for the role's folders; undefined for a call that names no path, which a search reads
// as the folder it runs in.
const piPaths = (name: string, input: ToolInput): readonly string[] | undefined => {
    const { path, pattern } = SearchSchema.parse(input);
    const named = path === undefined ? undefined : piPath(path);
    if (name === "Glob") {
        return [globFolder(named, pattern)];
    }
    return named === undefined ? undefined : [named];
};

// What the Claude Code loop's hooks answer, as far as a Pi call takes it: a refusal, a changed input, a changed result
// (the redaction hook's sentence in place of a result it could not mask, or the masked blocks).
const HookSaidSchema = z.object({
    hookSpecificOutput: z
        .object({
            permissionDecision: z.string().optional(),
            permissionDecisionReason: z.string().optional(),
            updatedInput: ToolInputSchema.optional(),
            updatedToolOutput: z.union([z.string(), ContentSchema]).optional(),
        })
        .optional(),
});
const SealedSchema = z.object({ content: ContentSchema });
type HookSaid = NonNullable<z.infer<typeof HookSaidSchema>["hookSpecificOutput"]>;

export const UNREADABLE_CALL =
    "The sandbox could not read this tool call, so nothing could check it against your owner's rules and it did not run.";

// The live half of a turn, attached by the loop once it has its gate (pi-agent.ts).
export interface PiHookTurn {
    readonly gate: CommandGuard;
    readonly taint: TurnTaint;
    // The turn's stream: a held call's card, the terminal frame.
    readonly push: (event: AgentEvent) => void;
    // The turn's watchdog hold, taken while a card waits on a person.
    readonly hold: () => () => void;
}

export interface PiHooks {
    // What the turn's socket answers, by path (hook-socket.ts).
    readonly endpoints: Readonly<Record<string, HookEndpoint>>;
    // Settles when the extension has loaded and reached the socket: a Pi that never says so has nothing in front of its
    // tools, and the turn does not start on it.
    readonly ready: Promise<void>;
    // Names the Pi session the turn runs, whose id names the terminal panel's tmux session.
    readonly session: (sessionFile: string) => void;
    readonly attach: (turn: PiHookTurn) => () => void;
    // Ends the commands the turn left open: Pi SIGKILLs a command's process group, wrapper and all (shell-line.ts).
    readonly endOpen: (stopped: boolean) => void;
    // What the output repair did since the last call, for a prompt's usage frame; undefined when it did nothing.
    readonly repairs: () => OutputRepairs | undefined;
}

export interface PiHooksOptions {
    // Whether a shell line runs through bin/tmux-run (agent-terminals.ts tmuxRunEnabled).
    readonly tmux: boolean;
    // The daemon's own servers, whose results the door already sealed (daemon-servers.ts): sealed again here they would
    // carry two envelopes.
    readonly sealedAtDoor: ReadonlySet<string>;
    // Set where the turn's Pi outlives the daemon.
    readonly held?: HeldRun | undefined;
}

// A type rather than an interface: a JSON value, which an interface's open shape is not.
type TextBlock = { readonly type: "text"; readonly text: string };

const textBlock = (text: string): TextBlock => ({ type: "text", text });

// The Claude Code loop's mask hook, called here on a Pi result shaped as its input.
const postToolUse = (tool: string, input: ToolInput, response: Content, cwd: string): PostToolUseHookInput => ({
    hook_event_name: "PostToolUse",
    tool_name: tool,
    tool_input: input,
    tool_response: response,
    tool_use_id: "",
    session_id: "",
    transcript_path: "",
    cwd,
});

// What a hook said, or undefined for an answer that changes nothing or that this reading does not recognise.
const saidBy = (output: HookJSONOutput): HookSaid | undefined => HookSaidSchema.safeParse(output).data?.hookSpecificOutput;

// The output repair's interventions as the socket tallies them, taken by each prompt's usage frame. The daemon that goes on
// with a turn has the one prompt it is on to count for (pi-held.ts), so it starts from all that were noted.
const repairTally = (held: HeldRun | undefined) => {
    let repaired: OutputRepairs = {};
    const count = (kind: keyof OutputRepairs): void => {
        repaired[kind] = (repaired[kind] ?? 0) + 1;
    };
    for (const note of held?.takeover?.notes ?? []) {
        const kind = RepairSchema.safeParse(note).data?.kind;
        if (kind !== undefined) {
            count(kind);
        }
    }
    const endpoint: HookEndpoint = {
        answer: async (payload) => {
            const kind = RepairSchema.safeParse(payload).data?.kind;
            if (kind !== undefined) {
                count(kind);
                await held?.note({ kind } satisfies z.infer<typeof RepairSchema>);
            }
            return {};
        },
        unreadable: {},
    };
    const take = (): OutputRepairs | undefined => {
        const taken = repaired;
        repaired = {};
        return Object.keys(taken).length === 0 ? undefined : taken;
    };
    return { endpoint, take };
};

export const createPiHooks = (request: AgentRequest, options: PiHooksOptions): PiHooks => {
    const policy = createPolicyGate();
    const { held } = options;
    const verdicts = gateNotesOf(held);
    let settleAttached: () => void = () => {};
    // A call is placed in a turn that runs, or refused; one of a Pi an earlier daemon started waits for its turn to.
    const attached = held?.takeover === undefined ? undefined : new Promise<void>((settle) => (settleAttached = settle));
    let live: PiHookTurn | undefined;
    let sessionKey: string | undefined;
    // Marks a result made before the loop attached: the taint bit may only err toward set, so none is dropped.
    const marks: string[] = [];
    const mark = (source: string): void => {
        if (live === undefined) {
            marks.push(source);
            return;
        }
        live.taint.mark(source);
    };
    const tally = repairTally(held);
    let settleReady: () => void = () => {};
    // One an earlier daemon started said so before it was told its prompt.
    const ready = held?.takeover === undefined ? new Promise<void>((settle) => (settleReady = settle)) : Promise.resolve();

    const tools = request.tools;
    const maskHook: HookCallback | undefined = tools.secrets === undefined ? undefined : redactionHooks(tools.secrets.list).PostToolUse?.[0]?.hooks[0];

    // A shell line as it will run, through the one command runner every judged shell shares (shell-line.ts): in the
    // panel's tmux session once Pi has named its session, else with its secret references resolved in place. Unmasked
    // there, since every result reaches the model through toolResult's mask. A reference the turn may not use refuses it.
    const shell = createShellLines({
        tools,
        isolation: request.spec.isolation,
        owner: request.spec.conversationId,
        terminals: options.tmux,
        mask: false,
        // The first line through the panel's session puts it in the panel, as ACP's first terminal does.
        onPanel: (session) => live?.push({ kind: "terminal", session }),
        // A line the panel returned still running is filed as a job the agent waits on (toolResult below).
        jobs: doorJobSeed(request),
    });
    const shellLine = async (input: ToolInput, id: string, cwd: string): Promise<{ readonly refuse: string } | { readonly input: ToolInput }> => {
        const command = CommandSchema.safeParse(input).data?.command;
        if (command === undefined) {
            return { input };
        }
        const said = await shell.line(command, { session: sessionKey, cwd, id }, request.signal);
        return "refuse" in said ? said : { input: said.command === command ? input : { ...input, command: said.command } };
    };

    // The policy's word on a call, a card included: the one an earlier daemon had already given, where its answer was lost.
    const verdictOf = async (made: NotedCall, call: Parameters<typeof policy.consult>[1]): Promise<PolicyVerdict> => {
        const given = verdicts.given(made)?.verdict;
        if (given !== undefined) {
            return given;
        }
        const verdict = await policy.consult(TURN_KEY, call, { failed: guardFailed });
        await verdicts.keep(made, verdict);
        return verdict;
    };

    const toolCall = async (payload: JsonValue): Promise<HookAnswer> => {
        const parsed = ToolCallSchema.safeParse(payload);
        if (!parsed.success) {
            return { block: true, reason: UNREADABLE_CALL };
        }
        const { tool, input, id = "", cwd = request.spec.cwd } = parsed.data;
        const name = piToolName(tool);
        const program = tool === POWERSHELL ? CommandSchema.safeParse(input).data?.command : undefined;
        const verdict = await verdictOf(parsed.data, { tool: name, input, cwd, program, paths: piPaths(name, input), session: sessionKey });
        if (verdict.decision === "deny") {
            return { block: true, reason: verdict.reason };
        }
        // A rewrite the policy asked for (none does on this turn today) hands back a JSON object, or the call is refused.
        const allowed = verdict.decision === "rewrite" ? ToolInputSchema.safeParse(verdict.input).data : input;
        if (allowed === undefined) {
            return { block: true, reason: UNREADABLE_CALL };
        }
        const line = name === "Bash" ? await shellLine(allowed, id, cwd) : { input: allowed };
        if ("refuse" in line) {
            return { block: true, reason: line.refuse };
        }
        const answer: Record<string, JsonValue> = {};
        if (line.input !== input) {
            answer["input"] = line.input;
        }
        if (verdict.context !== undefined) {
            answer["context"] = verdict.context;
        }
        return answer;
    };

    // The owner's per-edit checks on a file an edit or write tool changed, as Claude Code's are said after its Edit.
    const editNotes = async (name: string, input: ToolInput, cwd: string): Promise<string[]> => {
        const path = PathSchema.safeParse(input).data?.path;
        const reviewers = request.hooks.editReviewers ?? [];
        if ((name !== "Edit" && name !== "Write") || path === undefined || reviewers.length === 0) {
            return [];
        }
        const file = isAbsolute(path) ? path : resolve(cwd, path);
        const notes = await Promise.all(
            reviewers.map((reviewer) =>
                reviewer(file, "this edit").catch(
                    // a reviewer that throws has nothing to say about this edit, as on the Claude loop
                    () => undefined,
                ),
            ),
        );
        return notes.filter((note): note is string => note !== undefined);
    };

    // A shell line the panel returned still running, filed as a job, with the id the agent waits on. Read before the mask:
    // what tmux-run printed of it names no stored value.
    const overrunOf = (name: string, id: string | undefined, content: Content): Promise<string | undefined> =>
        name === "Bash" && id !== undefined ? shell.settle(id, ShellResultTextSchema.parse(content), request.signal) : Promise.resolve(undefined);

    const toolResult = async (payload: JsonValue): Promise<HookAnswer> => {
        const parsed = ToolResultSchema.safeParse(payload);
        if (!parsed.success) {
            return { content: [textBlock(WITHHELD)] };
        }
        const { tool, id, input, isError = false, cwd = request.spec.cwd } = parsed.data;
        const name = piToolName(tool);
        let content = parsed.data.content;
        const overran = await overrunOf(name, id, content);
        if (maskHook !== undefined) {
            const masked = saidBy(await maskHook(postToolUse(name, input, content, cwd), undefined, { signal: request.signal }))?.updatedToolOutput;
            // A result the secrets could not be read to mask comes back as one sentence in its place.
            content = masked === undefined ? content : Array.isArray(masked) ? masked : [textBlock(masked)];
        }
        const server = mcpServerOf(name);
        if (server === undefined || !options.sealedAtDoor.has(server)) {
            // Sealed as an MCP result is, `{ content }`, whose text blocks are what the envelope wraps.
            const unsealed = { content };
            const sealed = sealOutside(name, input, unsealed, mark);
            content = sealed === unsealed ? content : (SealedSchema.safeParse(sealed).data?.content ?? content);
        }
        const notes = [overran, ...(isError ? [] : await editNotes(name, input, cwd))].filter((note): note is string => note !== undefined);
        if (notes.length > 0) {
            content = [...content, textBlock(notes.join("\n\n"))];
        }
        return content === parsed.data.content ? {} : { content };
    };

    // Answered once the turn runs and stands where its Pi does, and once what it drew is on disk, where a daemon after this one may
    // go on with it.
    const answering =
        (answer: (payload: JsonValue) => Promise<HookAnswer>): HookEndpoint["answer"] =>
        async (payload) => {
            await attached;
            await held?.pastPlayed;
            const answered = await answer(payload);
            await held?.written();
            return answered;
        };

    return {
        endpoints: {
            "/ready": {
                answer: () => {
                    settleReady();
                    return {};
                },
                unreadable: {},
            },
            "/tool-call": {
                answer: answering(toolCall),
                unreadable: { block: true, reason: UNREADABLE_CALL },
                failed: (error) => ({ block: true, reason: guardFailed(error) }),
            },
            "/tool-result": {
                answer: answering(toolResult),
                unreadable: { content: [textBlock(WITHHELD)] },
                failed: (error) => ({ content: [textBlock(withheld(error))] }),
            },
            // allow(route-literal): a path on the turn's own hook socket, which the extension posts to, not an app route
            "/repair": tally.endpoint,
        },
        ready,
        session: (sessionFile) => {
            sessionKey = piSessionKey(sessionFile);
        },
        repairs: tally.take,
        endOpen: shell.endOpen,
        attach: (turn) => {
            live = turn;
            for (const source of marks.splice(0)) {
                turn.taint.mark(source);
            }
            const retire = policy.register(TURN_KEY, {
                gate: turn.gate,
                push: turn.push,
                hold: turn.hold,
                ...policyLimitsOf(request.policy),
            });
            settleAttached();
            return () => {
                retire();
                if (live === turn) {
                    live = undefined;
                }
            };
        },
    };
};
