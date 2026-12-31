import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { errorMessage } from "@intentic/base/errors";
import { isRecord } from "@intentic/base/escape";
import type { JsonValue } from "@intentic/base/fetch-json";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { Logger } from "pino";
import type { CommandGuard } from "../../guard/command-guard.js";
import { opt } from "../../opt.js";
import type { NotedCall } from "../daemon-tools/gate-notes.js";
import { createHookSocket, type HookAnswer, type HookEndpoint } from "../daemon-tools/hook-socket.js";
import { consultPolicy, createPolicyGate, guardFailed, type PolicyGate, type PolicyTurn, type PolicyVerdict } from "../daemon-tools/policy-gate.js";
import { AskFieldsSchema, builtInAsk, type CursorOwner, mcpAsk, shellAsk } from "./turn/cursor-approvals.js";
import { agentsHeld, COMES_WITHIN_MS, createMarkedTurns, type HeldHooks, type LeftCommand, type MarkedTurns } from "./cursor-held-hooks.js";
import { GATE_SCRIPT_NAME, gateScript, HELD_TURN_ENV, LIVE_TURNS_NAME, shieldedCommand, unshieldedCommand, wrappedCommand } from "./cursor-hook-script.js";
import { enterpriseHooksPath, hooksCover, installHooks, reclaimHooks, SOCKET_NAME, writeUnlessThere } from "./cursor-hooks-file.js";
import { type CursorSecrets, secretReadRefusal, secretWriteRefusal } from "./turn/cursor-secrets.js";
import { type CursorTerminal, paneCommand } from "./turn/cursor-terminal.js";
import { CUSTOM_TOOLS_SERVER, hookRoleRefusal, hookToolRefusal, mcpToolRefusal } from "./turn/cursor-tool-list.js";
import type { EditedRequest, GateRequest, McpRequest, ReadRequest, ShellCommandRequest, ShellOutputRequest, ToolRequest, TurnScopedRequest } from "./turn/cursor-hook-requests.js";
import type { RoleScope } from "../../roles/role-scope.js";
import { readJsonIfExists, writeFileAtomic } from "@intentic/base/fs";
import { z } from "zod";

// Owner's command rulebook enforced inside Cursor's own loop via beforeShellExecution, the owner's standing
// instructions folded onto Cursor's base prompt via beforeSubmitPrompt, the turn's tool list and per-tool cards on every
// call Cursor's own executors run (preToolUse, beforeMCPExecution), every shell command run through the hook script so
// its secrets resolve and its output is masked (and it shows in the terminal panel), and the privacy shield's hand on
// every file read, tool call and edited file (preToolUse, beforeReadFile, afterFileEdit): the hook is a process this
// daemon wrote, so it can hold the answer while a card waits on a person, unlike a clocked vendor approval channel.
// Lives at /etc/cursor/hooks.json, the enterprise layer, not ~/.cursor or the workspace's own.

export interface CursorRead {
    readonly path: string;
    readonly content: string | undefined;
    readonly image: Buffer | undefined;
    readonly document?: Buffer | undefined;
    readonly opaque?: boolean;
}

// The privacy shield's side of one turn's hooks (cursor-shield.ts builds it), present while the shield reads the turn.
// Absent, every hook it answers lets the call through untouched.
export interface CursorHookShield {
    // A file Cursor's model opens with its own read tool, which can be refused but not changed: the sentence that
    // refuses it, or undefined to let it through. Cursor hands the hook a picture's or a PDF's content as "" and sends
    // the bytes, so the script reads them where the path means what Cursor meant: `image` is a picture's bytes,
    // `document` a PDF's, each empty when too large to read; `opaque` a file Cursor read whose bytes are neither (or
    // could not be looked at), which nothing here can check.
    readonly read: (file: CursorRead) => Promise<string | undefined>;
    // A tool call before it runs: refused with a sentence, run with its input changed (tokens read back to their
    // values), or run as it is. A shell command's wrapping is the service's, which alone knows the script it runs.
    readonly toolCall: (call: {
        readonly tool: string;
        readonly input: Record<string, unknown>;
        // What a whole-file write would replace, read where its path means what Cursor meant.
        readonly existing: string | undefined;
    }) => Promise<{ readonly refuse: string } | { readonly input: Record<string, unknown> | undefined }>;
    // What a shielded command printed, as the model may read it. Throws when it cannot be masked.
    readonly shellOutput: (output: string) => Promise<string>;
    // An edited file with the tokens in its new lines read back, or undefined when there is nothing to change.
    readonly edited: (content: string, edits: readonly { readonly old_string: string; readonly new_string: string }[]) => string | undefined;
}

// A tool call's input as the shield reads and rewrites it.
type CursorHookToolInput = Parameters<CursorHookShield["toolCall"]>[0]["input"];

// One live turn's hook context, registered for as long as the turn runs and looked up by the payload's id. `push` is
// this turn's own event sink, so a permission card lands in the right conversation.
export interface CursorGateTurn {
    // Cursor's id for this turn's agent; the correlation key the hook payload carries back.
    readonly conversationId: string;
    // Capability credentials and role values for this turn, never the daemon's ambient env.
    readonly cliEnv?: Record<string, string>;
    // What the daemon adds to Cursor's own base prompt (AgentRequest.systemAppend): product guidance, the role note,
    // the workspace's standing instructions. It rides beforeSubmitPrompt's additional_context, the seam every account
    // reaches; the owner's replacement prompt goes to AgentOptions.systemPrompt instead where the account is entitled to
    // replace the base, and folds in here where it is not (cursor-agent.ts).
    readonly systemAppend?: string;
    readonly gate: CommandGuard;
    readonly push: (event: AgentEvent) => void;
    readonly shield?: CursorHookShield;
    // The turn's tool list in Claude's names (TurnPolicy.allowedTools), checked on every call a hook sees
    // (cursor-tool-list.ts); absent, nothing is checked against a list.
    readonly allowedTools?: readonly string[] | undefined;
    // The sandbox's stored secrets as this turn reaches them: resolved into a command once it may run, masked out of
    // what it prints, and a file holding one kept from the read tool (cursor-secrets.ts).
    readonly secrets?: CursorSecrets | undefined;
    // Where the turn's shell runs visibly (cursor-terminal.ts); absent, a command runs as the script's own child.
    readonly terminal?: CursorTerminal | undefined;
    // The person a `default`-mode turn puts each call to (cursor-approvals.ts); absent in every other mode.
    readonly owner?: CursorOwner | undefined;
    // Skills the role or a credential gate withholds from this turn: the read tool refuses their files, the seam the
    // Claude Code loop's `Skill(<name>)` denial stands in (cursor-skills.ts).
    readonly deniedSkills?: readonly string[] | undefined;
    // What the role withholds and the folders it works in (TurnPolicy.disallowedTools, roleScope), checked on every
    // call a hook sees in the one tool vocabulary (runtimes/daemon-tools/policy-gate.ts roleRefusal).
    readonly deniedTools?: readonly string[] | undefined;
    readonly scope?: RoleScope | undefined;
    // Set where the turn's agent outlives the daemon: its calls carry a key and wait for the turn (cursor-held-hooks.ts).
    readonly held?: HeldHooks | undefined;
}

export interface CursorHookService {
    // Opens the socket and writes the hooks file and gate script; idempotent, called once at boot.
    readonly start: () => Promise<void>;
    // Registers a live turn and returns its retire function; always call retire in a finally, or a gone turn keeps
    // answering.
    readonly register: (turn: CursorGateTurn) => () => void;
    // The key for the hooks of an agent this daemon is about to start and that may outlive it.
    readonly mint: () => string;
    // Whether the gate is actually wired, so a turn can report honestly whether its rules are enforced.
    readonly ready: () => boolean;
    // Whether the hooks file in force names this daemon's script for every hook in `hooks` (by default the ones the
    // privacy shield reads a turn through). Read from disk each time: another daemon, or an older build, can rewrite the
    // file after boot, and a turn the shield reads, or one held to a tool list, must not start on hooks that let calls past.
    readonly covers: (hooks?: readonly CursorHookName[]) => Promise<boolean>;
    // Puts this daemon's hooks back where the file names a daemon that is gone. Asked as each turn starts: a daemon's test
    // run left the file naming a script in its deleted temp folder (three times on 2026-12-22), and since the gates fail
    // closed, every tool call of every Cursor turn was then refused until the next boot. A daemon that still answers keeps
    // the file; invariant.ts reports that one.
    readonly reclaim: () => Promise<void>;
    // The socket, the script naming it, and the hooks file naming the script: the three links invariant.ts re-reads,
    // since another daemon can overwrite any of them after ready.
    readonly paths: () => { readonly socket: string; readonly script: string; readonly hooks: string };
    readonly close: () => Promise<void>;
}

// Said to the model in place of a shielded command's output when its turn is gone: it ran past the turn that started it.
const SHELL_OUTPUT_ORPHANED = "[Output withheld: the turn that ran this command has ended, so nothing can mask it.]\n";
const SHELL_OUTPUT_FAILED = "[Output withheld: it could not be masked.]\n";
const SHELL_COMMAND_GONE = "[Not run: the sandbox no longer holds this command; its turn has ended, or it already ran.]\n";

// A shell command with its values, held for the script that runs it to fetch once (POST /shell-command). Never in what
// Cursor records: Cursor writes a hook's rewrite into the call's own arguments and echoes it to its servers in the
// shell's result. What Cursor does record is the wrapper (cursor-hook-script.ts): the script's path, this turn's id, an
// opaque id and the command as the model wrote it, references and tokens in place; nothing it did not already have
// beyond the script's path, and the tmux line it runs is handed over here, not there. Dropped when fetched, when its
// turn retires, or after a day nobody ran it.
interface HeldCommand {
    readonly turn: string;
    // What runs: the privacy shield's tokens read back to their values, a secret's reference still a reference.
    readonly command: string;
    // As the model wrote it: what a card shows, the tool list and the output filter read, and the terminal names.
    readonly said: string;
    readonly cwd: string | undefined;
    readonly at: number;
    // The command with its secrets resolved, set once the gate let it run (beforeShellExecution).
    readonly resolved?: string;
    // What the daemon before this one had of it, for a command it wrapped and this one's gate was not asked about.
    readonly left?: LeftCommand | undefined;
}
const HELD_COMMAND_MS = 24 * 60 * 60 * 1000;
// Where Cursor starts a shielded command whose working directory held a token: one that exists, since the real one
// stays out of its arguments too; the script then runs the command in the real one.
const NEUTRAL_CWD = "/";

const editsOf = (value: unknown): { old_string: string; new_string: string }[] =>
    Array.isArray(value)
        ? value.flatMap((edit) =>
              isRecord(edit) && typeof edit["new_string"] === "string"
                  ? [{ old_string: typeof edit["old_string"] === "string" ? edit["old_string"] : "", new_string: edit["new_string"] }]
                  : [],
          )
        : [];

const asString = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);

// The hooks the script answers, by Cursor's names.
export type CursorHookName = "sessionStart" | "beforeSubmitPrompt" | "beforeShellExecution" | "preToolUse" | "beforeMCPExecution" | "beforeReadFile" | "afterFileEdit";

// The hooks the privacy shield reads a Cursor turn through; each must name this daemon's script for a shielded turn to run.
export const SHIELD_HOOKS: readonly CursorHookName[] = ["preToolUse", "beforeReadFile", "afterFileEdit"];
// The hooks that can refuse a call. An agent that outlives the daemon is held only where each of them names this daemon's
// script, since nothing else keeps its calls from running while no daemon is there.
export const GATE_HOOKS: readonly CursorHookName[] = ["preToolUse", "beforeShellExecution", "beforeMCPExecution", "beforeReadFile"];
// The hooks a tool list is checked through: every built-in call, the shell's narrowing, and an MCP server's tools.
export const LIST_HOOKS: readonly CursorHookName[] = ["preToolUse", "beforeShellExecution", "beforeMCPExecution"];

// Said when a call arrives naming no tool at all on a turn held to a list: nothing can tell whether the list allows it.
const UNNAMED_CALL = "This call named no tool this turn's tool list could be checked against, so it was refused.";

// A refusal, in the shape every hook that can refuse reads.
// A type, not an interface, so it is a HookAnswer: an interface carries no index signature.
type HookRefusal = {
    readonly permission: "deny";
    readonly user_message: string;
    readonly agent_message: string;
};
const denied = (reason: string): HookRefusal => ({ permission: "deny", user_message: reason, agent_message: reason });

// The skill folders Cursor reads skills from (its own, Claude's, the workspace's canonical one).
const SKILL_DIRS = ["/.agents/skills/", "/.claude/skills/", "/.cursor/skills/"] as const;

// The refusal for a read of a withheld skill's files, or undefined.
const deniedSkillRefusal = (path: string, withheld: readonly string[] | undefined): string | undefined => {
    const name = withheld?.find((skill) => SKILL_DIRS.some((dir) => path.includes(`${dir}${skill}/`)));
    return name === undefined ? undefined : `The ${name} skill is not available to this conversation: its role or an approval gate withholds it.`;
};

// SAFETY: every Cursor hook sends a JSON object; each field the handlers read is checked where it is read (asString,
// isRecord), so a payload of another shape reads as naming nothing.
const fields = <T>(payload: JsonValue): T => payload as T;

// A tool input handed back to Cursor, rewritten or not.
const inputAnswer = (input: CursorHookToolInput): JsonValue =>
    // SAFETY: the input came in as parsed JSON (the hook's payload), and a rewrite only puts strings into it.
    input as JsonValue;

// Where a hook's call lands: its turn, outside every turn (the owner's own Cursor, no turn live), or refused.
type Placement = { readonly turn: CursorGateTurn; readonly policy: PolicyTurn } | { readonly outside: true } | { readonly refused: string };

// The live turns as every handler reads them, built once per service.
interface TurnRegistry {
    readonly turns: Map<string, CursorGateTurn>;
    readonly held: Map<string, HeldCommand>;
    // The owner's command rules, asked through the runtime-neutral policy gate (runtimes/daemon-tools/policy-gate.ts),
    // which places a call in its turn and refuses one it cannot place. A call while no turn at all is live is a Cursor
    // process this daemon never started (the owner's own, reading the same machine-wide hooks file), which no turn's
    // rules govern.
    readonly policy: PolicyGate;
    // The Cursor turn behind each registered policy turn, so a placement answers both.
    readonly behind: WeakMap<PolicyTurn, CursorGateTurn>;
    // The turns whose terminal the panel has been told about, so each is surfaced once.
    readonly surfaced: WeakSet<CursorGateTurn>;
    // The turns whose agents outlive the daemon, by the key their calls carry.
    readonly marked: MarkedTurns<CursorGateTurn>;
    // The turns that were live when the daemon before this one died, while an agent of one can still be at work.
    readonly left: Set<string>;
    readonly scriptPath: string;
    readonly logger: Logger;
}

// Every hook that can refuse a call places it the way the gate does: its exact turn, the only live one, outside every
// turn when none is live, and refused when several are and it names none of them.
const placeIn = (registry: TurnRegistry, conversationId: string | undefined): Placement => {
    const placed = registry.policy.place(conversationId);
    if ("turn" in placed) {
        const turn = registry.behind.get(placed.turn);
        return turn === undefined ? { refused: guardFailed(new Error("the turn's hooks are not registered")) } : { turn, policy: placed.turn };
    }
    return placed;
};

// The turn a shield hook speaks for: its exact id, else the only turn running.
const turnIn = (registry: TurnRegistry, conversationId: string | undefined): CursorGateTurn | undefined => {
    const exact = conversationId === undefined ? undefined : registry.turns.get(conversationId);
    if (exact !== undefined) {
        return exact;
    }
    return registry.turns.size === 1 ? [...registry.turns.values()][0] : undefined;
};

// The shield a hook speaks for, found as the gate finds its turn, since a privacy check that names the wrong turn errs
// toward checking. With several turns live and none named, any one the shield reads stands in, so a call nothing can
// place is checked rather than waved through.
const shieldIn = (registry: TurnRegistry, conversationId: string | undefined): CursorHookShield | undefined => {
    const turn = turnIn(registry, conversationId);
    return turn === undefined ? [...registry.turns.values()].find((each) => each.shield !== undefined)?.shield : turn.shield;
};

const holdIn = (registry: TurnRegistry, command: HeldCommand): string => {
    for (const [id, each] of registry.held) {
        if (command.at - each.at > HELD_COMMAND_MS) {
            registry.held.delete(id);
        }
    }
    const id = randomUUID();
    registry.held.set(id, command);
    return id;
};

// The rules on a shell command, with whether they put it on a card of their own, which a `default`-mode turn's card
// would only repeat. Named for Cursor's own tool, so the card, transcript and runtime all agree on what ran; the shell's
// own cwd places an install the way Claude Code's hook input does.
const rulesOn = async (
    registry: TurnRegistry,
    policy: PolicyTurn,
    command: string,
    cwd: string | undefined,
): Promise<{ readonly verdict: Awaited<ReturnType<typeof consultPolicy>>; readonly carded: boolean }> => {
    let carded = false;
    const noting: PolicyTurn = {
        ...policy,
        push: (event) => {
            carded ||= event.kind === "permission";
            policy.push(event);
        },
    };
    const verdict = await consultPolicy(
        noting,
        { tool: "Shell", input: { command }, program: command, cwd },
        {
            // A gate that failed refuses at once, as the hook's failClosed does for a script that never answered.
            failed: (error) => {
                registry.logger.error({ err: error }, "cursor: command gate failed, refusing the command");
                return guardFailed(error);
            },
        },
    );
    return { verdict, carded };
};

// The command a gate payload stands for: what will run (with the privacy shield's values and a secret's reference, held
// by the wrapper's id), as the model wrote it, and the held entry, if preToolUse wrapped it (it runs first).
const gatedCommand = (registry: TurnRegistry, raw: string | undefined) => {
    const wrapped = raw === undefined ? undefined : wrappedCommand(raw);
    const holding = wrapped === undefined ? undefined : registry.held.get(wrapped.id);
    const command = wrapped === undefined ? raw : (holding?.command ?? wrapped.shown);
    return { command, said: holding?.said ?? wrapped?.shown ?? command, held: wrapped === undefined || holding === undefined ? undefined : { id: wrapped.id, holding } };
};

// The command's secrets, resolved once it may run, after the rules and the person read it with its references, so nobody
// is asked to release a value for a command that was refused. The refusal, or undefined once the held entry carries them.
const resolveHeld = async (registry: TurnRegistry, turn: CursorGateTurn, held: { readonly id: string; readonly holding: HeldCommand } | undefined): Promise<string | undefined> => {
    if (held === undefined || turn.secrets === undefined) {
        return undefined;
    }
    const resolved = await turn.secrets.resolve(held.holding.command);
    if ("refusal" in resolved) {
        return resolved.refusal;
    }
    registry.held.set(held.id, { ...held.holding, resolved: resolved.command });
    return undefined;
};

// A shell command the turn's list or its role does not allow: the refusal, else undefined.
const shellRefusal = async (turn: CursorGateTurn, said: string): Promise<string | undefined> =>
    (turn.allowedTools === undefined ? undefined : hookToolRefusal(turn.allowedTools, "Shell", said)) ?? (await hookRoleRefusal(turn, "Shell", {}));

// What the rules and the person made of a call, asked once: a held turn's call whose answer died with its daemon is asked about
// again, and is given the same one.
const judged = async ({ held }: CursorGateTurn, call: NotedCall, judge: () => Promise<PolicyVerdict>): Promise<PolicyVerdict> => {
    const given = held?.verdicts.given(call)?.verdict;
    if (given !== undefined) {
        return given;
    }
    const verdict = await judge();
    await held?.verdicts.keep(call, verdict);
    return verdict;
};

// The person's word on a call as a verdict; one nobody asks about is allowed.
const personally = async (owner: CursorOwner | undefined, ask: Parameters<CursorOwner["approve"]>[0]): Promise<PolicyVerdict> => {
    const answer = await owner?.approve(ask);
    return answer?.allow === false ? { decision: "deny", reason: answer.reason } : { decision: "allow" };
};

// beforeShellExecution: the tool list's narrowing, the owner's rules, the person in `default` mode, and then the
// command's secrets, in that order.
const gateHandler = async (registry: TurnRegistry, payload: GateRequest): Promise<HookAnswer> => {
    const { command, said, held } = gatedCommand(registry, asString(payload.command));
    const placed = command === undefined ? ({ outside: true } as const) : placeIn(registry, asString(payload.conversation_id));
    if (command === undefined || said === undefined || "outside" in placed) {
        return { permission: "allow" };
    }
    if ("refused" in placed) {
        return denied(placed.refused);
    }
    const { turn } = placed;
    // Again here, as well as in preToolUse: a call whose preToolUse never ran is still held to the list and the role.
    const listed = await shellRefusal(turn, said);
    if (listed !== undefined) {
        return denied(listed);
    }
    const cwd = held?.holding.cwd ?? asString(payload.cwd);
    const verdict = await judged(turn, { id: asString(payload.ask), tool: "Shell", input: { command: said }, cwd }, async () => {
        const rules = await rulesOn(registry, placed.policy, command, cwd);
        if (rules.verdict.decision === "deny" || rules.carded) {
            return rules.verdict;
        }
        const answer = await personally(turn.owner, shellAsk(said));
        return answer.decision === "deny" ? answer : rules.verdict;
    });
    if (verdict.decision === "deny") {
        return denied(verdict.reason);
    }
    const refusal = await resolveHeld(registry, turn, held);
    if (refusal !== undefined) {
        return denied(refusal);
    }
    const holding = held === undefined ? undefined : registry.held.get(held.id);
    if (held !== undefined && holding !== undefined && turn.held !== undefined) {
        registry.held.set(held.id, { ...holding, left: undefined });
        await turn.held.commands.allowed(held.id);
    }
    // What the gate had to say about an allowed command (where an install writes) goes to the agent alone.
    return verdict.context === undefined ? { permission: "allow" } : { permission: "allow", agent_message: verdict.context };
};

// beforeMCPExecution: an MCP server's tool, the one hook that names the server, so the one place an `mcp__server__tool`
// entry is read.
const mcpHandler = async (registry: TurnRegistry, payload: McpRequest): Promise<HookAnswer> => {
    const placed = placeIn(registry, asString(payload.conversation_id));
    if ("outside" in placed) {
        return { permission: "allow" };
    }
    if ("refused" in placed) {
        return denied(placed.refused);
    }
    const { turn } = placed;
    const server = asString(payload.mcp_server_name);
    const tool = asString(payload.tool_name);
    if (server === undefined || tool === undefined) {
        return turn.allowedTools === undefined ? { permission: "allow" } : denied(UNNAMED_CALL);
    }
    const listed = turn.allowedTools === undefined ? undefined : mcpToolRefusal(turn.allowedTools, server, tool);
    if (listed !== undefined) {
        return denied(listed);
    }
    // The daemon's own custom tools ask in their handlers, which every call to one reaches.
    if (turn.owner === undefined || server === CUSTOM_TOOLS_SERVER) {
        return { permission: "allow" };
    }
    const answer = await judged(turn, { id: asString(payload.ask), tool: `${server} ${tool}`, input: {} }, () => personally(turn.owner, mcpAsk(server, tool)));
    return answer.decision === "deny" ? denied(answer.reason) : { permission: "allow" };
};

// beforeReadFile: a withheld skill's files and a file holding a stored value are refused for whichever turn the read is
// placed in (every live one when nothing places it, since a check that names the wrong turn errs toward checking), then
// the privacy shield reads it.
const readHandler = async (registry: TurnRegistry, payload: ReadRequest): Promise<{ permission: "allow" | "deny"; user_message?: string }> => {
    const path = asString(payload.file_path);
    if (path === undefined) {
        return { permission: "allow" };
    }
    const content = typeof payload.content === "string" ? payload.content : undefined;
    const placed = turnIn(registry, asString(payload.conversation_id));
    for (const turn of placed === undefined ? registry.turns.values() : [placed]) {
        const refusal =
            deniedSkillRefusal(path, turn.deniedSkills) ??
            (await hookRoleRefusal(turn, "Read", { file_path: path })) ??
            ((await turn.secrets?.holds(path, content)) === true ? secretReadRefusal(path) : undefined);
        if (refusal !== undefined) {
            return { permission: "deny", user_message: refusal };
        }
    }
    const shield = shieldIn(registry, asString(payload.conversation_id));
    if (shield === undefined) {
        return { permission: "allow" };
    }
    const bytes = (field: unknown): Buffer | undefined => (typeof field === "string" ? Buffer.from(field, "base64") : undefined);
    const refusal = await shield.read({
        path,
        content,
        image: bytes(payload.image_base64),
        document: bytes(payload.document_base64),
        opaque: payload.opaque === true,
    });
    return refusal === undefined ? { permission: "allow" } : { permission: "deny", user_message: refusal };
};

// What stops a built-in call before the shield reads it: the turn's list, and a whole-file write over a file holding a
// stored value, whose result would echo it. An MCP call is checked in beforeMCPExecution, which names its server.
const preToolRefusal = async (turn: CursorGateTurn, tool: string, said: string | undefined, payload: ToolRequest): Promise<string | undefined> => {
    const listed = tool.startsWith("MCP:") || turn.allowedTools === undefined ? undefined : hookToolRefusal(turn.allowedTools, tool, said);
    const withheld = listed ?? (tool.startsWith("MCP:") ? undefined : await hookRoleRefusal(turn, tool, payload.tool_input));
    if (withheld !== undefined) {
        return withheld;
    }
    const target = tool === "Write" ? AskFieldsSchema.safeParse(payload.tool_input).data?.file_path : undefined;
    const existing = typeof payload.existing_content === "string" ? payload.existing_content : undefined;
    return target !== undefined && (await turn.secrets?.holds(target, existing)) === true ? secretWriteRefusal(target) : undefined;
};

// The person's word on a built-in call in `default` mode; a shell command is put to them in beforeShellExecution, after
// the rules, whose own card stands in for theirs, and an MCP call in beforeMCPExecution.
const ownerRefusal = async (turn: CursorGateTurn, call: NotedCall, input: CursorHookToolInput): Promise<string | undefined> => {
    const ask = builtInAsk(call.tool, AskFieldsSchema.safeParse(input).data ?? {});
    if (ask === undefined || turn.owner === undefined) {
        return undefined;
    }
    const answer = await judged(turn, call, () => personally(turn.owner, ask));
    return answer.decision === "deny" ? answer.reason : undefined;
};

// A shell command, wrapped so the script runs it: Cursor's arguments keep the command as the model wrote it, inside a
// wrapper naming the held one; a working directory whose token was read back stays out of them too.
const wrapShell = async (registry: TurnRegistry, turn: CursorGateTurn, original: CursorHookToolInput, input: CursorHookToolInput, command: string, said: string): Promise<HookAnswer> => {
    const cwd = typeof input["cwd"] === "string" && input["cwd"] !== original["cwd"] ? input["cwd"] : undefined;
    const id = holdIn(registry, { turn: turn.conversationId, command: unshieldedCommand(command), said, cwd, at: Date.now() });
    // With its tokens in place, as the command is.
    await turn.held?.commands.wrapped(id, { said, cwd: cwd === undefined ? undefined : asString(original["cwd"]) });
    return {
        updated_input: inputAnswer({
            ...original,
            ...(cwd === undefined ? {} : { cwd: NEUTRAL_CWD }),
            command: shieldedCommand(registry.scriptPath, turn.conversationId, id, said),
        }),
    };
};

// preToolUse: a call on its way, held to the turn's list, read by the shield, put to a person in `default` mode, and,
// for a shell command, wrapped so the script runs it: its secrets resolved, its output masked, its run in the panel.
const toolHandler = async (registry: TurnRegistry, payload: ToolRequest): Promise<HookAnswer> => {
    const tool = asString(payload.tool_name);
    const original = isRecord(payload.tool_input) ? payload.tool_input : undefined;
    const placed = tool === undefined || original === undefined ? ({ outside: true } as const) : placeIn(registry, asString(payload.conversation_id));
    if (tool === undefined || original === undefined || "outside" in placed) {
        return {};
    }
    if ("refused" in placed) {
        return denied(placed.refused);
    }
    const { turn } = placed;
    const said = typeof original["command"] === "string" ? unshieldedCommand(original["command"]) : undefined;
    const refused = await preToolRefusal(turn, tool, said, payload);
    if (refused !== undefined) {
        return denied(refused);
    }
    const existing = typeof payload.existing_content === "string" ? payload.existing_content : undefined;
    const verdict = turn.shield === undefined ? { input: undefined } : await turn.shield.toolCall({ tool, input: original, existing });
    if ("refuse" in verdict) {
        return denied(verdict.refuse);
    }
    const input = verdict.input ?? original;
    const declined = await ownerRefusal(turn, { id: asString(payload.ask), tool, input: original }, input);
    if (declined !== undefined) {
        return denied(declined);
    }
    const command = input["command"];
    if (tool === "Shell" && typeof command === "string" && command !== "") {
        return wrapShell(registry, turn, original, input, command, said ?? "");
    }
    return verdict.input === undefined ? {} : { updated_input: inputAnswer(verdict.input) };
};

// A command an earlier daemon wrapped, held here again: its tokens read back by the shield as they were then, and its secrets
// resolved where it goes out.
const recall = async (registry: TurnRegistry, turn: CursorGateTurn, id: string | undefined): Promise<void> => {
    const left = id === undefined || registry.held.has(id) ? undefined : turn.held?.commands.left(id);
    if (id === undefined || left === undefined) {
        return;
    }
    const read = await turn.shield?.toolCall({ tool: "Shell", input: { command: left.said, ...opt("cwd", left.cwd) }, existing: undefined });
    if (read !== undefined && "refuse" in read) {
        return;
    }
    registry.held.set(id, {
        turn: turn.conversationId,
        command: unshieldedCommand(asString(read?.input?.["command"]) ?? left.said),
        said: left.said,
        cwd: left.cwd === undefined ? undefined : (asString(read?.input?.["cwd"]) ?? left.cwd),
        at: Date.now(),
        left,
    });
};

// Whether a command the daemon before this one held may still go out: its gate let it run, and nobody was handed it but the
// very run of the script that asks again.
const goesOut = (left: LeftCommand | undefined, to: string | undefined): boolean => left === undefined || (left.allowed && (left.to === undefined || left.to === to));

// Exact turn and id only, and once: the script that runs a wrapped command takes it from here, as the tmux line that runs
// it in the panel where the turn has one, with its secrets resolved where the gate let it run.
const shellCommandHandler = async (registry: TurnRegistry, payload: ShellCommandRequest): Promise<{ command: string; cwd?: string; aimed?: true } | { refused: string }> => {
    const id = asString(payload.id);
    const command = id === undefined ? undefined : registry.held.get(id);
    const turn = command === undefined ? undefined : registry.turns.get(command.turn);
    if (id === undefined || command === undefined || turn === undefined || command.turn !== asString(payload.conversation_id)) {
        return { refused: SHELL_COMMAND_GONE };
    }
    registry.held.delete(id);
    if (!goesOut(command.left, asString(payload.ask))) {
        return { refused: SHELL_COMMAND_GONE };
    }
    await turn.held?.commands.handed(id, asString(payload.ask));
    const ready = command.left === undefined || turn.secrets === undefined ? { command: command.resolved ?? command.command } : await turn.secrets.resolve(command.command);
    if ("refusal" in ready) {
        return { refused: ready.refusal };
    }
    const resolved = ready.command;
    const terminal = turn.terminal;
    if (terminal !== undefined && !registry.surfaced.has(turn)) {
        registry.surfaced.add(turn);
        turn.push({ kind: "terminal", session: terminal.session });
    }
    return {
        command: terminal === undefined ? resolved : await paneCommand(terminal, resolved, command.said),
        ...opt("cwd", command.cwd),
        ...opt("aimed", turn.secrets?.aimed(command.said) === true ? (true as const) : undefined),
    };
};

// Exact id only: the wrapper names the turn it was made for, and output that outlived its turn is withheld, since nothing
// that could mask it is left. Stored values first, so one becomes its reference before the shield reads the rest.
const shellOutputHandler = async (registry: TurnRegistry, payload: ShellOutputRequest): Promise<{ output: string }> => {
    const conversationId = asString(payload.conversation_id);
    const turn = conversationId === undefined ? undefined : registry.turns.get(conversationId);
    if (turn === undefined) {
        return { output: SHELL_OUTPUT_ORPHANED };
    }
    const output = typeof payload.output === "string" ? payload.output : "";
    const unvalued = turn.secrets === undefined ? output : await turn.secrets.mask(output, payload.aimed === true);
    return { output: turn.shield === undefined ? unvalued : await turn.shield.shellOutput(unvalued) };
};

const editedHandler = (registry: TurnRegistry, payload: EditedRequest) => {
    const shield = shieldIn(registry, asString(payload.conversation_id));
    if (shield === undefined || typeof payload.content !== "string") {
        return {};
    }
    const restored = shield.edited(payload.content, editsOf(payload.edits));
    return restored === undefined ? {} : { content: restored };
};

// Never uses the gate's single-live-turn fallback: a sessionStart hook can come from an owner's own hand-run Cursor
// process, and handing it a turn's environment would cross the capability boundary. No exact id, no environment.
const environmentHandler = (registry: TurnRegistry, payload: TurnScopedRequest) => {
    const conversationId = asString(payload.conversation_id);
    return { env: (conversationId === undefined ? undefined : registry.turns.get(conversationId)?.cliEnv) ?? {} };
};

// Exact id only, for the same reason as the environment above: the append carries the workspace's own standing
// instructions and the role this turn acts as, neither of which belongs in a Cursor process this daemon didn't start.
// An empty append is omitted rather than sent blank, so Cursor's own prompt is left exactly as it was. `continue` is
// stated rather than left unset: false is how this hook family blocks a prompt outright, and no answer of ours ever means
// that.
const instructionsHandler = (registry: TurnRegistry, payload: TurnScopedRequest) => {
    const conversationId = asString(payload.conversation_id);
    const append = conversationId === undefined ? undefined : registry.turns.get(conversationId)?.systemAppend;
    return append === undefined || append === "" ? { continue: true } : { continue: true, additional_context: append };
};

// An endpoint's answer to its own failure, logged with `said`.
const failing =
    (logger: Logger, said: string, answer: NonNullable<HookEndpoint["failed"]>): NonNullable<HookEndpoint["failed"]> =>
    (error) => {
        logger.error({ err: error }, `cursor: ${said}`);
        return answer(error);
    };

// Said to a call of a turn that was to go on with this daemon and did not, or that is over.
const TURN_GONE = "The turn this call belongs to is not running in the sandbox any more, so nothing could check it against your owner's rules and it was refused.";
const REFUSED_GONE = denied(TURN_GONE);

// How an endpoint answers a call that carries the key of a turn whose agent outlives the daemon (cursor-held-hooks.ts).
interface Unplaced {
    /** What it answers where that turn is over, or does not come. */
    readonly gone: HookAnswer;
    /** It answers by the exact id alone, a subagent's never, and at once while this daemon opens the agent, which may be waiting for it. */
    readonly exact?: true;
}

// An endpoint as such a call reaches it: once its turn is here and stands where its agent does, as a call of that turn's
// whatever conversation it names, and answered once what the turn drew over it is on disk. Any other call is answered as ever.
const waiting =
    <T extends TurnScopedRequest>(registry: TurnRegistry, handler: (registry: TurnRegistry, payload: T) => Promise<HookAnswer> | HookAnswer, { gone, exact }: Unplaced): HookEndpoint["answer"] =>
    async (payload) => {
        const asked = fields<GateRequest & ShellCommandRequest>(payload);
        const key = asString(asked.held);
        const named = asString(asked.conversation_id);
        if (key === undefined && named !== undefined && registry.left.has(named)) {
            // The agent of a turn the daemon before this one left, whose calls ought to carry a key and lost it.
            registry.logger.error({ conversation: named }, "cursor: a call of a turn left by the daemon before this one carried no key, refusing it");
            return gone;
        }
        const known = key === undefined && named !== undefined ? registry.turns.get(named) : undefined;
        if ((key === undefined && known?.held === undefined) || (exact === true && key !== undefined && registry.marked.opening(key))) {
            return handler(registry, fields<T>(payload));
        }
        const turn = key === undefined ? known : await registry.marked.of(key);
        await turn?.held?.stands();
        // It may have ended meanwhile, and a call of no turn is let through.
        if (turn === undefined || registry.turns.get(turn.conversationId) !== turn) {
            return gone;
        }
        await recall(registry, turn, asString(asked.id) ?? wrappedCommand(asString(asked.command) ?? "")?.id);
        const answered = await handler(registry, { ...fields<T>(payload), ...(exact === true ? {} : { conversation_id: turn.conversationId }) });
        await turn.held?.written();
        return answered;
    };

// Every endpoint the script posts to, each with the harmless answer its script writes when it cannot reach this socket at
// all. The gate and the shield's own fail closed when they fail, since a command, a read or an output that could not be
// checked is exactly what must not reach the model.
const cursorEndpoints = (registry: TurnRegistry, logger: Logger) =>
    ({
        "/session-env": { answer: waiting<TurnScopedRequest>(registry, environmentHandler, { gone: {}, exact: true }), unreadable: {} },
        "/prompt": { answer: waiting<TurnScopedRequest>(registry, instructionsHandler, { gone: { continue: true }, exact: true }), unreadable: { continue: true } },
        "/read": {
            answer: waiting<ReadRequest>(registry, readHandler, { gone: { permission: "deny", user_message: TURN_GONE } }),
            unreadable: { permission: "allow" },
            failed: failing(logger, "a file read could not be checked, refusing it", (error) => ({
                permission: "deny",
                user_message: `This file could not be checked (${errorMessage(error)}), so it was not read.`,
            })),
        },
        "/pre-tool": {
            answer: waiting<ToolRequest>(registry, toolHandler, { gone: REFUSED_GONE }),
            unreadable: {},
            failed: failing(logger, "a tool call could not be checked, refusing it", (error) => denied(`This tool call could not be checked (${errorMessage(error)}), so it did not run.`)),
        },
        "/shell-command": { answer: waiting<ShellCommandRequest>(registry, shellCommandHandler, { gone: { refused: SHELL_COMMAND_GONE }, exact: true }), unreadable: {} },
        "/shell-output": {
            answer: waiting<ShellOutputRequest>(registry, shellOutputHandler, { gone: { output: SHELL_OUTPUT_ORPHANED }, exact: true }),
            unreadable: {},
            failed: failing(logger, "a command's output could not be masked, withholding it", () => ({ output: SHELL_OUTPUT_FAILED })),
        },
        "/edited": { answer: waiting<EditedRequest>(registry, editedHandler, { gone: {} }), unreadable: {} },
        "/mcp": {
            answer: waiting<McpRequest>(registry, mcpHandler, { gone: REFUSED_GONE }),
            unreadable: { permission: "allow" },
            failed: failing(logger, "an MCP call could not be checked, refusing it", (error) => denied(`This MCP call could not be checked (${errorMessage(error)}), so it did not run.`)),
        },
        // The policy gate already turns a failed consult into a refusal (runtimes/daemon-tools/policy-gate.ts); this is only a throw past it.
        "/gate": {
            answer: waiting<GateRequest>(registry, gateHandler, { gone: REFUSED_GONE }),
            unreadable: { permission: "allow" },
            failed: failing(logger, "command gate failed, refusing the command", (error) => denied(guardFailed(error))),
        },
    }) satisfies Record<string, HookEndpoint>;

// The turns the daemon before this one had live as it died, which the script still reads (cursor-hook-script.ts).
const leftLive = async (livePath: string, logger: Logger): Promise<readonly string[]> => {
    try {
        return (await readJsonIfExists(livePath, z.array(z.string()))) ?? [];
    } catch (error) {
        logger.warn({ err: error }, "cursor: what the daemon before this one had live could not be read");
        return [];
    }
};

export const createCursorHookService = (
    socketDir: string,
    logger: Logger,
    // How long a call waits for a daemon, and at one for its turn.
    { comesWithinMs = COMES_WITHIN_MS }: { readonly comesWithinMs?: number } = {},
): CursorHookService => {
    const socketPath = join(socketDir, SOCKET_NAME);
    const scriptPath = join(socketDir, GATE_SCRIPT_NAME);
    const livePath = join(socketDir, LIVE_TURNS_NAME);
    const registry: TurnRegistry = {
        turns: new Map(),
        held: new Map(),
        policy: createPolicyGate({ logger, noLiveTurn: "allow" }),
        behind: new WeakMap(),
        surfaced: new WeakSet(),
        marked: createMarkedTurns(comesWithinMs),
        left: new Set(),
        scriptPath,
        logger,
    };
    const { turns, held } = registry;

    // The live turns' ids, for the script to refuse their calls by when this socket cannot answer it
    // (cursor-hook-script.ts). Written whole, one write after another, renamed into place so the script never reads half.
    let writing = Promise.resolve();
    const publishLive = (): void => {
        const ids = JSON.stringify([...turns.keys()]);
        writing = writing.then(async () => {
            try {
                await writeFileAtomic(livePath, ids, 0o644);
            } catch (error) {
                logger.warn({ err: error }, "cursor: could not record the live turns for the hook script");
            }
        });
    };

    const socket = createHookSocket(socketPath, cursorEndpoints(registry, logger));

    const start = async (): Promise<void> => {
        // A daemon started from the shell of an agent like that has its key, and would hand it on to agents of its own.
        delete process.env[HELD_TURN_ENV];
        if (agentsHeld()) {
            for (const id of await leftLive(livePath, logger)) {
                registry.left.add(id);
            }
            // By then the holder of an agent nobody went on with has ended it, and the id is anybody's again.
            setTimeout(() => registry.left.clear(), comesWithinMs).unref();
        }
        await socket.listen();
        publishLive();
        await writeUnlessThere(scriptPath, gateScript(socketPath, livePath, comesWithinMs), 0o755);
        await installHooks(scriptPath, logger);
    };
    // One start, whoever asks first: the boot, or a turn that goes on with an agent before the boot got to it.
    let starting: Promise<void> | undefined;

    return {
        start: () => {
            if (socket.listening() && starting === undefined) {
                return Promise.resolve();
            }
            starting ??= start().finally(() => {
                starting = undefined;
            });
            return starting;
        },
        mint: registry.marked.mint,
        register: (turn) => {
            turns.set(turn.conversationId, turn);
            registry.left.delete(turn.conversationId);
            const unmark = turn.held === undefined ? undefined : registry.marked.register(turn.held.key, turn);
            const registered: PolicyTurn = { gate: turn.gate, push: turn.push };
            registry.behind.set(registered, turn);
            const retirePolicy = registry.policy.register(turn.conversationId, registered);
            publishLive();
            return () => {
                unmark?.();
                retirePolicy();
                if (turns.get(turn.conversationId) !== turn) {
                    return;
                }
                turns.delete(turn.conversationId);
                for (const [id, command] of held) {
                    if (command.turn === turn.conversationId) {
                        held.delete(id);
                    }
                }
                publishLive();
            };
        },
        ready: () => socket.listening(),
        covers: async (hooks = SHIELD_HOOKS) => socket.listening() && (await hooksCover(scriptPath, hooks)),
        reclaim: async () => (socket.listening() ? reclaimHooks(scriptPath, logger) : undefined),
        paths: () => ({ socket: socketPath, script: scriptPath, hooks: enterpriseHooksPath() }),
        close: async () => {
            for (const [id, { held: outlives }] of turns) {
                if (outlives === undefined) {
                    turns.delete(id);
                }
            }
            registry.marked.close();
            // The turns whose agents go on stay named, for a script that finds nobody to ask.
            publishLive();
            await writing;
            await socket.close();
        },
    };
};
