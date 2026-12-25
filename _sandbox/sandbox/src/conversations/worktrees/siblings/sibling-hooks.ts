import { readFile, stat, utimes } from "node:fs/promises";
import { join, relative } from "node:path";
import type { HookCallbackMatcher, HookEvent, HookInput } from "@anthropic-ai/claude-agent-sdk";
import { errorMessage } from "@intentic/base/errors";
import { z } from "zod";
import { EDIT_TOOLS } from "../../../rules/edit-tools.js";
import type { TurnPlacement } from "../isolation.js";
import { siblingOf, siblingsNamed, siblingsWritten } from "./sibling-commands.js";

// The first write into a repository the conversation has no checkout of (sibling-repos.ts) gives it one: before an edit,
// so the edit lands in the conversation's own checkout, and before a command that names the repository and does more
// than read it. A write neither foresaw is refused by the read-only mount, and its output opens the repository then, for
// the command to run again. What making a checkout takes (its lock, its record, the turn's books) is the turn's own to
// say (agent/run/placement/sibling-checkouts.ts), filed here by the checkout for as long as the turn runs.

type OpenSiblings = (repos: readonly string[]) => Promise<void>;

const OPENERS = new Map<string, OpenSiblings>();

/** Files how the turn running in `worktree` is given checkouts, until the returned release. */
export const siblingOpener = (worktree: string, open: OpenSiblings): (() => void) => {
    OPENERS.set(worktree, open);
    return () => {
        if (OPENERS.get(worktree) === open) {
            OPENERS.delete(worktree);
        }
    };
};

const EditInputSchema = z.object({ file_path: z.string() }).or(z.object({ notebook_path: z.string() }).transform(({ notebook_path: file_path }) => ({ file_path })));
const CommandInputSchema = z.object({ command: z.string() });

const READ_ONLY = /read-only file system|EROFS/iu;

type HookAnswer = Awaited<ReturnType<HookCallbackMatcher["hooks"][number]>>;

// One turn's siblings as its hooks see them: what it may still open, what it opened, and the commands now running by
// their call, since what runs is a wrapper that no longer says the agent's own words (agent/tools/agent-terminals.ts).
interface TurnSiblings {
    readonly placement: TurnPlacement;
    readonly opened: Set<string>;
    readonly running: Map<string, string>;
}

const leftIn = ({ placement }: TurnSiblings): string[] => [...(placement.plan.siblings?.keys() ?? [])];

const open = async ({ placement, opened }: TurnSiblings, repos: readonly string[]): Promise<void> => {
    const opener = OPENERS.get(placement.plan.worktree);
    if (opener === undefined) {
        throw new Error("the turn that could check it out has ended");
    }
    await opener(repos);
    repos.forEach((repo) => opened.add(repo));
};

// The new checkout's copy of a file the turn read from main keeps main's modification time while it is the same file, or
// the edit is refused as made over a file that changed since it was read.
const keepTime = async (main: string, own: string): Promise<void> => {
    const [before, now] = await Promise.all([readFile(main), readFile(own)]);
    if (before.equals(now)) {
        const { atime, mtime } = await stat(main);
        await utimes(own, atime, mtime);
    }
};

const beforeEdit = async (turn: TurnSiblings, input: HookInput): Promise<HookAnswer> => {
    const { plan } = turn.placement;
    const path = input.hook_event_name === "PreToolUse" ? EditInputSchema.safeParse(input.tool_input).data?.file_path : undefined;
    if (path === undefined) {
        return {};
    }
    const sibling = siblingOf(path, plan.root, leftIn(turn));
    if (sibling !== undefined) {
        try {
            await open(turn, [sibling]);
        } catch (error) {
            const reason = `${sibling} is read-only in this conversation and could not be checked out for it: ${errorMessage(error)}`;
            return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } };
        }
    }
    if (siblingOf(path, plan.root, turn.opened) !== undefined) {
        const rel = relative(plan.root, path);
        // allow(silent-catch): a file new to the repository has no time to keep, and one unreadable is the edit's to report.
        await keepTime(join(plan.root, rel), join(plan.worktree, rel)).catch(() => undefined);
    }
    return {};
};

const beforeCommand = async (turn: TurnSiblings, input: HookInput): Promise<HookAnswer> => {
    const command = input.hook_event_name === "PreToolUse" ? CommandInputSchema.safeParse(input.tool_input).data?.command : undefined;
    if (input.hook_event_name !== "PreToolUse" || command === undefined) {
        return {};
    }
    turn.running.set(input.tool_use_id, command);
    const written = siblingsWritten(command, input.cwd, turn.placement.plan.root, leftIn(turn));
    if (written.length > 0) {
        try {
            await open(turn, written);
        } catch {
            // allow(silent-catch): the command meets the read-only mount if it does write there, and says why then (afterRefusal).
        }
    }
    return {};
};

// The words in a tool's answer, whatever shape it comes in.
const wordsIn = (value: unknown): string => {
    if (typeof value === "string") {
        return value;
    }
    return typeof value === "object" && value !== null ? Object.values(value).map(wordsIn).join("\n") : "";
};

const afterRefusal = async (turn: TurnSiblings, input: HookInput): Promise<HookAnswer> => {
    if (input.hook_event_name !== "PostToolUse" && input.hook_event_name !== "PostToolUseFailure") {
        return {};
    }
    const command = turn.running.get(input.tool_use_id) ?? wordsIn(input.tool_input);
    turn.running.delete(input.tool_use_id);
    const output = input.hook_event_name === "PostToolUse" ? wordsIn(input.tool_response) : input.error;
    const refused = READ_ONLY.test(output) ? siblingsNamed(`${command}\n${output}`, input.cwd, turn.placement.plan.root, leftIn(turn)) : [];
    if (refused.length === 0) {
        return {};
    }
    let additionalContext: string;
    try {
        await open(turn, refused);
        additionalContext = `${refused.join(", ")} was read-only in this conversation until now. It has a checkout of its own as of this command, which did not write to it.`;
    } catch (error) {
        additionalContext = `${refused.join(", ")} is read-only in this conversation and could not be checked out for it: ${errorMessage(error)}`;
    }
    return { hookSpecificOutput: { hookEventName: input.hook_event_name, additionalContext } };
};

// Checking a repository out can wait behind a land in it.
const TIMEOUT_S = 600;
const COMMANDS = "Bash|mcp__code__run";

/** Nothing for a turn with no namespace or in a sandbox, whose view stays as it was built, or with no sibling in view. */
export const siblingRepoHooks = (placement: TurnPlacement | undefined): Partial<Record<HookEvent, HookCallbackMatcher[]>> => {
    if (placement?.anchor === undefined || placement.plan.fence !== undefined || (placement.plan.siblings?.size ?? 0) === 0) {
        return {};
    }
    const turn: TurnSiblings = { placement, opened: new Set(), running: new Map() };
    const on = (matcher: string, answer: typeof beforeEdit): HookCallbackMatcher => ({
        matcher,
        timeout: TIMEOUT_S,
        hooks: [(input) => answer(turn, input)],
    });
    return {
        PreToolUse: [on(EDIT_TOOLS, beforeEdit), on("Bash", beforeCommand)],
        PostToolUse: [on(COMMANDS, afterRefusal)],
        PostToolUseFailure: [on(COMMANDS, afterRefusal)],
    };
};
