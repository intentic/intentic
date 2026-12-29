import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { insideRel, isInside } from "@intentic/base/contained";
import { agentSessionName } from "@intentic/sandbox-contract/ids/session-names";
import { AGENT_HOME } from "../workload/domain/agent-domain.js";
import { SESSION_STATE } from "../workload/worktree-paths.js";

// WHERE THE MACHINE HOLDS THE WORKSPACE AGAIN, outside the workspace itself: every conversation's checkout and transcript on
// the history volume, and what each runtime keeps of the files its sessions read. A role kept to its folders reads none of
// it (role-scope.ts), except what the daemon or its own runtime put there for the very turn that asks.

export interface CopyPlaces {
    // The history volume: checkouts, transcripts, snapshots, a runner's copy of the main tree, logs.
    readonly history: string;
    // Where the sign-ins are kept, which is also where the runtimes beside Claude Code keep their sessions.
    readonly auth?: string | undefined;
    // The conversation the turn belongs to, which the tool answers kept for it are named by (guard/mcp-output.ts).
    readonly conversationId?: string | undefined;
    // The folders the daemon made for this turn, where it puts the files it points the turn at.
    readonly handed?: readonly string[] | undefined;
}

// One look at a path: whether by a search, which covers what is under it, and in which session of the runtime's.
export interface CopyLook {
    readonly search: boolean;
    readonly session?: string | undefined;
}

// Stores in the home folder of the runtimes beside Claude Code, each with the words of every conversation it served.
const RUNTIME_STORES = [
    ".codex/archived_sessions",
    ".codex/sessions",
    ".cursor/chats",
    ".cursor/projects",
    ".cache/claude-cli-nodejs",
    ".cache/devin",
    ".cache/opencode",
    ".local/share/devin",
    ".local/share/intentic",
    ".local/share/muse",
    ".local/share/opencode",
    ".local/state/opencode",
] as const;

// The home folders a turn may run with: the daemon's, and the one every turn under its own user shares.
const homes = (): string[] => [homedir(), AGENT_HOME];
const claudeConfigs = (): string[] => [
    ...new Set([process.env["CLAUDE_CONFIG_DIR"] ?? join(homedir(), ".claude"), ...homes().map((home) => join(home, ".claude"))]),
];

// What of it holds a session: the state the store keeps (sessions/session-store.ts), and the files a session changed, as
// they were before.
const CLAUDE_STATE = [...SESSION_STATE, "file-history"];

// Where the Claude CLI puts what background work prints, by session. Always under /tmp, whatever TMPDIR says.
const claudeTmp = (): string => `/tmp/claude-${process.getuid?.() ?? 0}`;

const copyFolders = ({ history, auth }: CopyPlaces): string[] =>
    [
        history,
        auth ?? "",
        ...claudeConfigs().flatMap((config) => CLAUDE_STATE.map((state) => join(config, state))),
        ...homes().flatMap((home) => RUNTIME_STORES.map((store) => join(home, store))),
        claudeTmp(),
        // The archives people opened in the editor, unpacked (workspace/files/archive/workspace-archive-browse.ts).
        join(tmpdir(), "intentic-archives"),
    ].filter((folder) => folder !== "");

// The segments of a path under a folder; none when it is the folder itself, or not inside it.
const under = (folder: string, path: string): readonly string[] => {
    const rel = insideRel(folder, path) ?? "";
    return rel === "" ? [] : rel.split("/");
};

const KEPT_ANSWER = /^[0-9a-f-]{36}\.log$/u;

// A log kept for this turn: by its conversation, a tool's whole answer or what setting its checkout up printed
// (conversations/worktrees/lifecycle/checkout-hooks.ts); by its session, what its commands printed.
const isOwnLog = ({ history, conversationId }: CopyPlaces, path: string, { session }: CopyLook): boolean => {
    const [folder, name, ...deeper] = under(join(history, "logs"), path);
    if (name === undefined || deeper.length > 0) {
        return false;
    }
    if (folder === "checkout-hooks") {
        return conversationId !== undefined && name.startsWith(`${conversationId}-`);
    }
    if (folder !== "raw-output" && folder !== "terminals") {
        return false;
    }
    const answers = `mcp-${conversationId}-`;
    if (conversationId !== undefined && name.startsWith(answers) && KEPT_ANSWER.test(name.slice(answers.length))) {
        return true;
    }
    const terminal = session === undefined ? undefined : agentSessionName(session);
    return terminal !== undefined && name.startsWith(`${terminal}-`);
};

// What Claude Code keeps for the session that asks. Two files are let through by their whole name, never found by a search,
// since only the turn they were given to has it: the plan being written, and a result saved before the session was trimmed,
// whose notes still name the file under the session's old id (agent/providers/claude/claude-session-copy.ts).
const isOwnSession = (path: string, { search, session }: CopyLook): boolean => {
    const mine = (segments: readonly string[]): boolean =>
        session !== undefined && session !== "" && segments.some((segment) => segment === session || segment === `${session}.jsonl`);
    if (mine(under(claudeTmp(), path))) {
        return true;
    }
    return claudeConfigs().some((config) => {
        const segments = under(config, path);
        const [state, , , folder] = segments;
        const named = (state === "plans" && segments.length === 2) || (state === "projects" && folder === "tool-results" && segments.length === 5);
        return mine(segments) || (named && !search);
    });
};

// A long output the runtime saved and named to its model in full: OpenCode beside the sign-ins, Cursor in the home folder.
const isNamedOutput = ({ auth }: CopyPlaces, path: string, { search }: CopyLook): boolean =>
    !search &&
    ((auth !== undefined && under(join(auth, "opencode/tool-output"), path).length === 1) ||
        homes().some((home) => {
            const segments = under(join(home, ".cursor/projects"), path);
            return segments.length === 3 && segments[1] === "agent-tools";
        }));

/**
 * What a path outside the workspace shows of it again: `other` inside one of the places above, or for a search a folder with
 * one of them under it; `own` for what of them is the turn's; undefined for the rest of the machine.
 */
export const copyAt = (places: CopyPlaces, path: string, look: CopyLook): "other" | "own" | undefined => {
    const folders = copyFolders(places);
    if (look.search && folders.some((folder) => isInside(path, folder))) {
        return "other";
    }
    if (!folders.some((folder) => isInside(folder, path))) {
        return undefined;
    }
    const own =
        places.handed?.some((folder) => isInside(folder, path)) === true ||
        isOwnLog(places, path, look) ||
        isOwnSession(path, look) ||
        isNamedOutput(places, path, look);
    return own ? "own" : "other";
};
