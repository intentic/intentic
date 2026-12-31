import type { OpenCodeClient, OpenCodeEvent, PermissionRule } from "@opencode/client";
import { type PolicyCall, type PolicyTurn, roleRefusal } from "../daemon-tools/policy-gate.js";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { displayNameOf } from "@intentic/agent-context/tool-calls";
import { globFolder } from "../../roles/role-scope.js";
import type { Approval } from "../../agent/person/person.js";
import type { CommandGuard } from "../../guard/command-guard.js";
import { opt } from "../../opt.js";
import { allowlistRefusal, toolAllowed } from "../../agent/tools/tool-allowlist.js";
import type { ShellRoute } from "./shell/opencode-shell.js";
import { z } from "zod";
import type { SessionDoor } from "./held/session-door.js";
import { answerVendorAsk, askCwdOf, askProgramOf, VendorToolInputSchema } from "../decorators/vendor-ask.js";

// Who answers OpenCode's permission asks. The server's rules ask about every shell command (opencode-config.ts), and a
// turn in `default` mode asks about edits and fetches as well (DEFAULT_MODE_ASKS); an ask lands on the server's one
// event stream, and this answers it.

// What answers one session's permission asks: the turn's rulebook gate, where the cards it raises go (the turn's own
// stream, in order with its events), and the turn watchdog's hold, taken while an ask waits on the daemon's answer so a
// card open on a person is not read as a stalled turn.
export interface SessionJudge {
    readonly gate: CommandGuard;
    readonly push: (event: AgentEvent) => void;
    readonly hold: () => () => void;
    // Everything the turn drew is on disk, waited for before the session hears an answer (held/held-session.ts). Absent for
    // a turn no later daemon goes on with.
    readonly settled?: () => Promise<void>;
    // A turn in `default` mode: the per-tool card an ask the rulebook let through goes to, answered by a person. Absent,
    // the rulebook's yes is the answer.
    readonly approve?: (ask: PermissionAsk) => Promise<Approval>;
    // The turn's tool list. Its session's rules already offer only the listed tools (allowlist/opencode-allowlist.ts); what they
    // cannot read is a shell entry narrowed to a command, so every command is asked about and checked here.
    readonly allowedTools?: readonly string[];
    // What the role withholds and its folders (policy-gate.ts roleRefusal): an ask for a withheld tool, or for a file or a
    // search outside the folders, is refused before the rulebook or a person is asked.
    readonly role?: Pick<PolicyTurn, "deniedTools" | "scope">;
    // How the turn's sessions' shell commands run once allowed: in its terminal pane, secrets resolved, output masked
    // (shell/opencode-shell.ts). Absent, the daemon's shell script runs them as written.
    readonly shell?: ShellRoute;
}

// The session rules a `default`-mode turn adds, so the calls the Claude loop's default mode asks a person about reach
// one here too: a file write or edit, and a page fetched. Shell commands are already asked about by the server's rules.
export const DEFAULT_MODE_ASKS: readonly PermissionRule[] = [
    { action: "edit", resource: "*", effect: "ask" },
    { action: "webfetch", resource: "*", effect: "ask" },
];

// Who answers each session's asks while its turn runs, keyed by OpenCode session id, the only key the detached stream
// and a turn's rules share; an ask for a session with none gets the standing yes, or, on a server that outlives the daemon,
// waits for its turn and is refused where none comes (held/session-door.ts).
export interface SessionJudges {
    readonly register: (sessionId: string, judge: SessionJudge) => void;
    readonly release: (sessionId: string) => void;
}

export interface PermissionAsk {
    readonly id: string;
    readonly sessionID: string;
    // Which action: `shell`, `edit`, or one this config does not mention.
    readonly kind: string;
    // What the ask is about, as OpenCode names it: the command line, the files, the URL, a search's pattern.
    readonly resources: readonly string[];
    // What the classifier reads: the command the metadata names, else the resources the ask is about. A shell ask's is only
    // OpenCode's split of the command, replaced by the call's own before anything is judged (`wholeAsk`).
    readonly program: string | undefined;
    // The tool call that raised it, by its message and its id there.
    readonly call?: { readonly messageID: string; readonly id: string };
    // Where it runs: the directory the metadata names, else the one the session runs in.
    readonly cwd?: string;
    // The folder or file a search is pointed at, which its metadata names; absent, it searches where it runs.
    readonly path?: string;
}

// The rulebook reads commands, and only a shell ask is about one: an edit's resources are paths, which read as a command
// would be judged as nonsense.
const RULEBOOK_READS = "shell";
// OpenCode's own name for the tool whose call is one command.
const SHELL_TOOL = "shell";

const SearchMetadataSchema = z.object({ path: z.string().min(1).optional().catch(undefined) }).catch({});

/** The ask an event raises, or undefined for every other event. */
export const permissionAskOf = (event: OpenCodeEvent): PermissionAsk | undefined => {
    if (event.type !== "permission.asked") {
        return undefined;
    }
    const { id, sessionID, action, resources, metadata, source } = event.data;
    const input = VendorToolInputSchema.parse(metadata);
    return {
        id,
        sessionID,
        kind: action,
        resources,
        // A shell ask's resources are the commands OpenCode parsed out of the line, one each, so a line apart here.
        program: askProgramOf(input, resources.join(action === RULEBOOK_READS ? "\n" : " ")),
        ...opt("call", source === undefined ? undefined : { messageID: source.messageID, id: source.id }),
        ...opt("cwd", askCwdOf(input, event.location?.directory)),
        ...opt("path", SearchMetadataSchema.parse(metadata).path),
    };
};

/**
 * A shell ask with the command its call would really run, and where, read from the call itself. 2026-12-31: since some
 * version after 2.0.26 the ask only lists the simple commands in the line (seen in 2.6.7), without the pipes, `&&`,
 * assignments and `cd` between them. Joined by spaces, `rm -rf /tmp/x && ls -d /` asked as a delete of `/`, while
 * `echo 'rm -rf /history/x' | sh` asked nobody. The list is what is left to judge where the call cannot be read, or is
 * not the shell's own (a script that runs commands).
 */
const wholeAsk = async (client: OpenCodeClient, ask: PermissionAsk): Promise<PermissionAsk> => {
    const { call } = ask;
    if (ask.kind !== RULEBOOK_READS || call === undefined) {
        return ask;
    }
    try {
        const message = await client.session.message.get({ sessionID: ask.sessionID, messageID: call.messageID });
        const part = message.type === "assistant" ? message.content.find((each) => each.type === "tool" && each.id === call.id) : undefined;
        if (part?.type !== "tool" || part.name !== SHELL_TOOL || typeof part.state.input === "string") {
            return ask;
        }
        const input = VendorToolInputSchema.parse(part.state.input);
        return { ...ask, program: input.command ?? ask.program, ...opt("cwd", askCwdOf(input, ask.cwd)) };
    } catch {
        // a call that cannot be read is judged by the commands the ask lists
        return ask;
    }
};

// One answer as OpenCode takes it. A refusal carries its reason, which OpenCode hands the model as the call's failure
// and keeps the turn going. Never `always`, even where no rule is watching: OpenCode 2 turns it into a saved rule for
// the whole project, which every later ask there would then skip, the owner's rulebook included once a turn enforces it.
type PermissionReply = { readonly decision: "once" } | { readonly decision: "reject"; readonly message: string };

// A shell command off the turn's list: the sentence it is refused with, before the rulebook or a person is asked. A shell
// ask with no command to read is refused too, since nothing could be checked against the list.
const listRefusal = (judge: SessionJudge | undefined, ask: PermissionAsk, program: string | undefined): string | undefined => {
    const list = judge?.allowedTools;
    if (list === undefined || ask.kind !== RULEBOOK_READS) {
        return undefined;
    }
    const call = { name: "Bash", command: program };
    return program !== undefined && toolAllowed(list, call) ? undefined : allowlistRefusal(call, list);
};

// OpenCode's permission actions as the one tool vocabulary names them, for the role's check.
const ASK_TOOLS: ReadonlyMap<string, string> = new Map([
    ["shell", "Bash"],
    ["read", "Read"],
    ["edit", "Edit"],
    ["glob", "Glob"],
    ["grep", "Grep"],
    ["webfetch", "WebFetch"],
    ["websearch", "WebSearch"],
    ["subagent", "Task"],
]);

// The searches, asked about only so the role's folders can read their path (roleRules): once those let one through, no
// person is asked, as the Claude loop's default mode asks nobody about a search.
const SEARCH_ASKS: ReadonlySet<string> = new Set(["glob", "grep"]);

// What an ask points at, as the role's folders read it. A file action's resources are the files, by their path from the
// folder it runs in; a search's one resource is its pattern, which ripgrep anchors at the folder searched even where it
// starts with a slash.
const askTargetOf = (ask: PermissionAsk): Pick<PolicyCall, "input" | "paths"> => {
    switch (ask.kind) {
        case "read":
        case "edit":
            return { input: {}, paths: ask.resources };
        case "glob":
            return { input: {}, paths: [globFolder(ask.path, ask.resources.join(" ").replace(/^\/+/u, ""))] };
        case "grep":
            return { input: { path: ask.path } };
        default:
            return { input: {}, paths: [] };
    }
};

// The role's refusal for an ask: a tool it withholds, or a file or a search outside its folders.
const askRoleRefusal = async (judge: SessionJudge | undefined, ask: PermissionAsk): Promise<string | undefined> => {
    const tool = ASK_TOOLS.get(ask.kind);
    return judge?.role === undefined || tool === undefined
        ? undefined
        : roleRefusal(judge.role, { tool, cwd: ask.cwd, session: ask.sessionID.slice(-8), ...askTargetOf(ask) });
};

const refuse = (client: OpenCodeClient, ask: PermissionAsk, message: string): Promise<unknown> =>
    client.permission.reply({ sessionID: ask.sessionID, requestID: ask.id, decision: "reject", message });

// What a call is refused with where the server outlives the daemon and no turn answers for its session: a yes with nobody
// behind it could be a command the owner's rules would have refused.
const NOBODY_ANSWERS = "Not run: the turn this call belongs to has ended in the sandbox, so nobody could answer for it.";

/**
 * Answers one permission: a command off the turn's tool list is refused outright; then the owner's rulebook if this
 * session has a judge and the ask is a command, then, for a turn in `default` mode, a person on a per-tool card; the
 * standing yes where neither applies. A hold parks on a card
 * like Codex's: the turn's watchdog is held for the whole consult, and the card's frames reach the turn's stream through
 * the judge. A consult that fails is a refusal: an unanswered ask would stall the turn instead.
 */
export const answerPermission = async (client: OpenCodeClient, judge: SessionJudge | undefined, asked: PermissionAsk): Promise<void> => {
    const ask = judge === undefined ? asked : await wholeAsk(client, asked);
    const program = ask.kind === RULEBOOK_READS ? ask.program : undefined;
    const listed = listRefusal(judge, ask, program) ?? (await askRoleRefusal(judge, ask));
    if (listed !== undefined) {
        await refuse(client, ask, listed);
        return;
    }
    const ruled = await answerVendorAsk(judge, { tool: displayNameOf(ask.kind), program, cwd: ask.cwd, canRefuse: true });
    const carded = ruled.allow && !ruled.asked && !SEARCH_ASKS.has(ask.kind);
    const answer = carded && judge?.approve !== undefined ? await judge.approve(ask) : ruled;
    await judge?.settled?.();
    const reply: PermissionReply = answer.allow ? { decision: "once" } : { decision: "reject", message: answer.reason };
    await client.permission.reply({ sessionID: ask.sessionID, requestID: ask.id, ...reply });
};

/**
 * Answers every ask the server raises, once each: one heard live and again in a read-back after a reopened stream
 * (`standing`, which reads every judged session's open asks) is answered by whichever came first. An id is forgotten
 * once its reply went out. With a `door` (a server that outlives the daemon) an ask with no judge waits for its turn, and
 * is refused where none comes.
 */
export const permissionAnswers = (judges: ReadonlyMap<string, SessionJudge>, door?: Pick<SessionDoor, "judgeOf">) => {
    const answered = async (client: OpenCodeClient, ask: PermissionAsk): Promise<void> => {
        const judge = judges.get(ask.sessionID) ?? (await door?.judgeOf(ask.sessionID));
        await (judge === undefined && door !== undefined ? refuse(client, ask, NOBODY_ANSWERS) : answerPermission(client, judge, ask));
    };
    const answering = new Set<string>();
    const answer = (client: OpenCodeClient, ask: PermissionAsk): void => {
        if (answering.has(ask.id)) {
            return;
        }
        answering.add(ask.id);
        void answered(client, ask)
            // a failed reply just leaves the ask standing, which the turn's watchdog ends
            .catch(() => {})
            .finally(() => answering.delete(ask.id));
    };
    return {
        answer,
        // The read-back for one server's client, started by calling what this returns.
        standing: (client: OpenCodeClient) => async (): Promise<void> => {
            await Promise.all(
                [...judges.keys()].map(async (sessionID) => {
                    // a session whose asks cannot be read keeps them standing, which its watchdog ends
                    const standing = await client.permission.list({ sessionID }).catch(() => []);
                    for (const request of standing) {
                        const ask = permissionAskOf({ id: request.id, created: Date.now(), type: "permission.asked", data: request });
                        if (ask !== undefined) {
                            answer(client, ask);
                        }
                    }
                }),
            );
        },
    };
};
