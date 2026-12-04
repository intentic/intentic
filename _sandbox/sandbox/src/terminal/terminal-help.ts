import { agentSessionName } from "@intentic/sandbox-contract/session-names";
import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import { forkedExec } from "@intentic/base/git";
import { sdk } from "../engines/claude-sdk.js";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { toolAnnotations } from "@intentic/sandbox-contract/peer-mcp-server";
import { z } from "zod";
import { wrapOutsideContent } from "@intentic/base/outside-text";
import { publishRuntimeChange } from "../seams/runtime-feed.js";
import { captureScrollback } from "./terminal-session.js";
import type { ParkedCards } from "../conversations/actor/parked-cards.js";

// Hands the terminal back to the person, the browser handover's twin: every Bash command runs in a tmux window the
// owner can type into, so a prompt is one keystroke from being answered. Parks only on a command already waiting; the
// hand-back carries the pane's own recent output, bounded to a screenful.

// How much of the pane rides back: enough for an install's tail, not so much it turns into a log dump.
const HANDBACK_LINES = 200;

const ok = (text: string) => ({ content: [{ type: "text" as const, text }] });
const fail = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });

// One open ask, keyed by session rather than turn, since the terminals list and the panel's banner both render by
// session; a turn parks on at most one at a time.
interface TerminalHelp {
    readonly requestId: string;
    readonly message: string;
    readonly requestedAt: number;
}

// Each open ask with how to settle it as not-helped, bound by the turn that raised it.
const asks = new Map<string, { readonly help: TerminalHelp; readonly abandon: (note: string) => void }>();

// The newest window whose pane is alive (a dead one is a finished command tmux-run kept for its output), by
// window_activity since tmux renumbers. Name last, space-separated: a tab sanitizes to an underscore off UTF-8.
export const liveWindow = async (session: string): Promise<{ id: string; name: string } | undefined> => {
    let stdout: string;
    try {
        ({ stdout } = await forkedExec("tmux", [
            "list-panes",
            "-s",
            "-t",
            `=${session}`,
            "-F",
            "#{pane_dead} #{window_id} #{window_activity} #{window_name}",
        ]));
    } catch {
        // No such session, or no tmux server at all, both are "nothing to hand over".
        return undefined;
    }
    const live = stdout
        .split("\n")
        .flatMap((line) => {
            const [dead, id, activity, ...name] = line.split(" ");
            if (dead !== "0" || id === undefined || id === "") {
                return [];
            }
            const at = Number(activity);
            return [{ id, name: name.join(" ") || "run", at: Number.isFinite(at) ? at : 0 }];
        })
        .toSorted((a, b) => a.at - b.at);
    const newest = live.at(-1);
    return newest === undefined ? undefined : { id: newest.id, name: newest.name };
};

// An attaching client opens on the session's current window, so this puts the owner on the right one instead of
// whatever ran last. Best-effort: a vanished window is a race the banner survives.
export const selectWindow = async (id: string): Promise<void> => {
    await forkedExec("tmux", ["select-window", "-t", id]).catch(() => undefined);
};

// Raise the ask against a session, the state half the terminals list renders from.
export const raiseTerminalHelp = (session: string, help: TerminalHelp, abandon: (note: string) => void): void => {
    asks.set(session, { help, abandon });
    publishRuntimeChange("terminals");
};

// Clears the banner however the waiter settled (answered, dismissed, aborted). Keyed by requestId, not session, so a
// stale settle can't clear a newer ask.
export const clearTerminalHelp = (requestId: string): void => {
    for (const [session, { help }] of asks) {
        if (help.requestId === requestId) {
            asks.delete(session);
            publishRuntimeChange("terminals");
        }
    }
};

// What the terminals list hangs on the session's row.
export const terminalHelpFor = (session: string): TerminalHelp | undefined => asks.get(session)?.help;

// Called when the session dies under a parked ask (killed or reaped); settles it as not-helped, since nothing else
// would ever release a wait on a person. Idempotent: a racing turn-abort settle finds the request already gone.
export const settleTerminalHelpFor = (session: string): void => {
    const ask = asks.get(session);
    if (ask === undefined) {
        return;
    }
    ask.abandon("the terminal was closed before anyone could help");
    asks.delete(session);
    publishRuntimeChange("terminals");
};

/** The newest `agent-` session a conversation's commands stamped as its own (tmux-run's `@intentic_owner`, from the
 *  INTENTIC_TURN_OWNER its wrapper inherits): how a loop the daemon serves at its door names its terminal, whatever id
 *  the loop cut the session's name from. Undefined with no tmux server, or none of the conversation's. */
export const ownedAgentSession = async (conversationId: string): Promise<string | undefined> => {
    let stdout: string;
    try {
        ({ stdout } = await forkedExec("tmux", ["list-sessions", "-F", "#{session_activity} #{session_name} #{@intentic_owner}"]));
    } catch {
        // allow(silent-catch): no tmux server at all is nothing to hand over, the same answer as no session of its own.
        return undefined;
    }
    return stdout
        .split("\n")
        .flatMap((line) => {
            const [activity, name, owner] = line.split(" ");
            return name?.startsWith("agent-") === true && owner === conversationId ? [{ name, at: Number(activity) || 0 }] : [];
        })
        .toSorted((a, b) => a.at - b.at)
        .at(-1)?.name;
};

/** The Claude Code loop's terminal: the session its own id names, once its init frame has said it. */
export const sessionOfShell =
    (shell: { readonly sessionId: string | undefined }) =>
    async (): Promise<string | undefined> =>
        shell.sessionId === undefined ? undefined : agentSessionName(shell.sessionId);

export interface TerminalHelpDeps {
    // The tmux session the turn's commands run in, read at call time, not captured: a fresh session only learns its id
    // from the init frame.
    readonly session: () => Promise<string | undefined>;
    readonly conversationId?: string | undefined;
    readonly signal: AbortSignal;
    readonly push: (event: AgentEvent) => void;
    // Where the ask's card is parked, and settled when the terminal closes under it.
    readonly cards: Pick<ParkedCards, "create" | "resolve">;
}

export const terminalHelpServer = (deps: TerminalHelpDeps): McpSdkServerConfigWithInstance =>
    sdk().createSdkMcpServer({
        name: "terminal",
        // Deferred behind tool search, so a turn is told of the handover at the moment it matters: the shell's own answer
        // names this tool when a command comes back at a prompt only a person can answer (terminal-handoff.ts).
        // The description holds the rest of what the system prompt used to say of it, the stdin fact last (2026-12-04).
        tools: [
            sdk().tool(
                "request_help",
                "Ask the owner to type into your terminal and clear something only a person can, a one-time password, a security-key touch, a confirmation you cannot answer. Use it when a command you started is SITTING AT A PROMPT (Bash handed the turn back saying it is still running): the command keeps waiting, the owner is shown your message over that very terminal, types, and hands back. This call waits for them and returns what the terminal says afterwards. Say precisely what you need typed, rather than writing the command out for them to run in their own shell. A command's stdin is empty, so a prompt that reads stdin ends at once instead of waiting: run one the owner should answer (npm's one-time password) with `</dev/tty`, then call this.",
                {
                    message: z.string().min(1).describe("What you need the owner to do at the terminal, in one or two sentences"),
                },
                async ({ message }) => {
                    const session = await deps.session();
                    if (session === undefined) {
                        return fail("this turn has no terminal of its own: run the command with Bash first");
                    }
                    // Checked before parking: a session with no live window has no prompt for the owner to answer.
                    const window = await liveWindow(session);
                    if (window === undefined) {
                        return fail(
                            `nothing is waiting in your terminal: run the command that needs a person first, and ask once Bash tells you it is still running`,
                        );
                    }
                    await selectWindow(window.id);
                    const { id, wait } = deps.cards.create(
                        "terminal_help",
                        { kind: "terminal_help", requestId: "", helped: false, note: "the turn ended before anyone could help" },
                        deps.conversationId,
                    );
                    raiseTerminalHelp(session, { requestId: id, message, requestedAt: Date.now() }, (note) =>
                        deps.cards.resolve({ kind: "terminal_help", requestId: id, helped: false, note }),
                    );
                    deps.push({ kind: "terminal_help", requestId: id, session, message });
                    const { reply, resolved } = await wait(deps.signal);
                    clearTerminalHelp(id);
                    deps.push(resolved);
                    const note = reply.note === undefined || reply.note === "" ? "" : ` They say: ${reply.note}`;
                    if (!reply.helped) {
                        return ok(`The owner could not help right now: note where you are stuck and continue with what you can.${note}`);
                    }
                    // Reads back whatever the owner ended on; wrapped, since these are a command's bytes and could be
                    // anyone's, matching how Bash wraps output that touched the open internet. Only that field, not the
                    // surrounding sentence.
                    const screen = await captureScrollback(session, HANDBACK_LINES);
                    const tail =
                        screen === undefined || screen.text === ""
                            ? ""
                            : `\n\nThe terminal now reads:\n${wrapOutsideContent(screen.text, { source: "terminal" })}`;
                    return ok(`The owner stepped in and is done.${note}${tail}`);
                },
                // The owner's keystrokes move the waiting command on, and a session holds one ask at a time.
                { annotations: toolAnnotations("write") },
            ),
        ],
    });
