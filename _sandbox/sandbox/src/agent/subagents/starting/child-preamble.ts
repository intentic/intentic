import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { insideRel } from "@intentic/base/contained";
import { undefinedIfMissing } from "@intentic/base/errors";
import { MEMORY_FILE, WORKSPACE_ROOT } from "@intentic/constants";
import type { TurnNote } from "@intentic/sandbox-contract/events/transcript";
import type { ConversationActors } from "../../../conversations/actor/conversation-actors.js";
import { ROSTER, subagentRunning } from "../../../conversations/actor/subagent-roster.js";
import type { FilesInFlight } from "../../../conversations/files-in-flight.js";
import { holdsChildren, recordedTargetOf } from "../../../conversations/land/land-target.js";
import { isIsolated, type PersistedAgent, worktreeOf } from "../../../conversations/registry/agents-store.js";
import { onPath } from "../../../image/on-path.js";
import { DISPATCHED_CHILD_NOTES } from "../../../runners/held-turns/dispatched-child-notes.js";
import { CHILD_NOTE_HEADER, CHILD_NOTE_TITLE } from "../../../sessions/vocabulary/prompt-envelope.js";
import { statePath } from "../../../state-paths.js";
import type { MemoryFiles } from "../../prompt/workspace-memory.js";
import { opensWithBrief } from "./child-brief.js";
import { CHILDREN, parentOf } from "../child-records.js";
import type { SubagentRecord } from "../subagents.js";

// Environment and checkout facts attached to a child’s opening turn.

// How many siblings the note names, and how many of each one's changed files.
const SIBLINGS_NAMED = 5;
const FILES_NAMED = 3;
const TASK_CHARS = 80;
// Folders a workspace keeps that hold no repository whose rules a child would need.
const NOT_REPOS: ReadonlySet<string> = new Set(["node_modules", "target", "dist"]);
export const CHILD_BRIEF_WORDS =
    "The child receives a sandbox note with its instruction files, checkout and landing state, siblings, available build tools and artifact path. It sees the supplied prompt, not this conversation.";

// Where a subagent's finished work goes, as the registry reads it now (land-target.ts): into its parent's checkout, held
// for a parent that judges its children first, into the main tree its parent works in, or onto the main tree by the
// landing rules, as any conversation's.
type Landing = "parent" | "judged" | "main-tree" | "own";

/** One of the parent's other subagents, as the note names it. */
export interface SiblingFacts {
    readonly id: string;
    readonly task: string | undefined;
    readonly status: SubagentRecord["status"];
    // The siblings a pending one waits for (child-after.ts), "you" among them where it waits for this child.
    readonly after: readonly string[] | undefined;
    // Files it changed and has not landed (conversations/files-in-flight.ts).
    readonly files: readonly string[];
}

/** What the note is made of, every part read off the sandbox as the turn is planned. */
export interface ChildPreambleFacts {
    readonly childId: string;
    readonly parentId: string;
    // Instruction files already composed into the turn, and the repositories' own it was not given, workspace-relative.
    readonly memory: { readonly kept: readonly string[]; readonly notGiven: readonly string[] };
    // Claude Code's own loader reads CLAUDE.md files; no other loop here does (claude-builtins.ts, codex-instructions.ts).
    readonly claudeMd: boolean;
    // The loop has plan mode (the Claude Code loop alone: guidance-facts.ts RuntimeFacts.planMode).
    readonly planMode: boolean;
    readonly landing: Landing;
    // Where its evidence goes, named only for a brief that asks for some (asksForEvidence).
    readonly artifacts: string | undefined;
    readonly siblings: readonly SiblingFacts[];
    // Siblings past the ones named.
    readonly moreSiblings: number;
    // The siblings it started after (spawn's `after`, child-after.ts), whose work is in its checkout already.
    readonly after: readonly string[] | undefined;
    readonly scope?: readonly string[] | undefined;
    // What is installed of the sandbox's own build and test tools.
    readonly tools: { readonly queue: boolean; readonly quiet: boolean; readonly base: boolean; readonly digest: boolean };
}

const code = (text: string): string => `\`${text}\``;

const listed = (items: readonly string[], named = items.length): string =>
    [
        ...items.slice(0, named).map((item) => (item === "you" ? item : code(item))),
        ...(items.length > named ? [`${items.length - named} more`] : []),
    ].join(", ");

const instructionsLine = ({ memory, claudeMd }: ChildPreambleFacts): string => {
    const { kept, notGiven } = memory;
    const given =
        kept.length === 0
            ? `No ${code(MEMORY_FILE)} is on your path.`
            : `${listed(kept)} ${kept.length === 1 ? "is" : "are"} already in your instructions.`;
    const not = notGiven.length === 0 ? "" : ` Repository instruction files not included here: ${listed(notGiven)}.`;
    const claude = claudeMd ? " Claude Code loads `CLAUDE.md` files by itself." : "";
    return `- Instructions: ${given}${not}${claude}`;
};
const answersLine = ({ planMode }: ChildPreambleFacts): string =>
    `- Your parent supplied this task, receives your question cards and reads your final response.${
        planMode ? " Plan approvals go to the owner rather than your parent." : ""
    }`;

const LANDING_WORDS = {
    parent: "When your turn ends, the sandbox brings your changes into your parent's checkout, uncommitted; any that clash with your parent's edits wait on your branch for your parent to merge.",
    judged: "When your turn ends, your changes wait on your branch for your parent to review and merge.",
    "main-tree":
        "When your turn ends, the sandbox brings your changes into the main tree your parent works in, uncommitted; any that clash wait on your branch for your parent to merge.",
    own: "When your turn ends, your changes land in the main tree as any conversation's do, under the owner's landing rules.",
} as const satisfies Record<Landing, string>;

const siblingLine = (sibling: SiblingFacts): string => {
    const task = sibling.task === undefined ? "" : ` ("${sibling.task.slice(0, TASK_CHARS)}")`;
    const after =
        sibling.status === "pending" && sibling.after !== undefined && sibling.after.length > 0 ? `, starts after ${listed(sibling.after)}` : "";
    const files = sibling.files.length === 0 ? "" : `; changed, not landed: ${listed(sibling.files, FILES_NAMED)}`;
    return `  - ${code(sibling.id)}${task}: ${sibling.status}${after}${files}`;
};

const siblingLines = ({ siblings, moreSiblings }: ChildPreambleFacts): string[] =>
    siblings.length === 0
        ? ["- Siblings: none; your parent has no other subagents right now."]
        : [
              "- Siblings, your parent's other subagents, as they stood when this turn began:",
              ...siblings.map(siblingLine),
              ...(moreSiblings > 0 ? [`  - and ${moreSiblings} more (\`agents ls\`)`] : []),
          ];

const toolLines = ({ tools }: ChildPreambleFacts): string[] => {
    const lines = [
        tools.queue
            ? "  - The heavy-command queue sets build and test parallelism (cargo's `-j` and test threads included) and takes turns across conversations."
            : undefined,
        tools.quiet ? "  - `quiet -- <command>` runs one command at a time sandbox-wide after every running build ends." : undefined,
        tools.base
            ? "  - `base run <command>` runs a command at the commit your work started from, to tell a failure you caused from one you found."
            : undefined,
        tools.digest
            ? "  - A failing test run ends with a digest placing each failure against main: passed there, never run there, or failing there too."
            : undefined,
    ].filter((line) => line !== undefined);
    return lines.length === 0 ? [] : ["- Builds and tests:", ...lines];
};

// A brief asking for something to look at or keep beside the work, rather than the work itself.
const EVIDENCE = /\b(?:screenshots?|screen captures?|recordings?|videos?|artifacts?|evidence)\b/iu;

/** Whether the parent's brief asks for evidence, the one case the note names a folder for it. */
const asksForEvidence = (brief: string): boolean => EVIDENCE.test(brief);

// What of the workspace its checkout holds, where its parent chose: some folders, or none for a child that only answers.
const scopeLines = ({ scope }: ChildPreambleFacts): string[] => {
    if (scope === undefined) {
        return [];
    }
    return scope.length === 0
        ? ["- Files: your parent started you without a copy of the workspace's files, to answer from the task alone. If it needs a file you were not given, say which in your answer."]
        : [`- Checkout scope: only ${listed(scope)} and repository root-level files are present.`];
};

/** The note's text, from facts already read. */
const childPreambleText = (facts: ChildPreambleFacts): string =>
    [
        CHILD_NOTE_HEADER,
        "",
        `You are ${code(facts.childId)}, a subagent of ${code(facts.parentId)}. The sandbox adds this note to every subagent's first message; your parent wrote only the task.`,
        "",
        answersLine(facts),
        instructionsLine(facts),
        `- Your work: ${LANDING_WORDS[facts.landing]}`,
        ...(facts.artifacts === undefined ? [] : [`- Artifacts (screenshots, logs, probe scripts) go in ${code(`${facts.artifacts}/`)}.`]),
        ...(facts.after === undefined || facts.after.length === 0
            ? []
            : [
                  `- You started once ${listed(facts.after)} had finished: ${facts.after.length === 1 ? "its" : "their"} work is in your checkout already.`,
              ]),
        ...siblingLines(facts),
        ...scopeLines(facts),
        ...(facts.scope?.length === 0 ? [] : toolLines(facts)),
    ].join("\n");

/** Where a subagent keeps what it makes while it works, beside every other conversation's artifacts. */
export const childArtifactsDir = (childId: string): string => statePath(WORKSPACE_ROOT, ".intentic/records/artifacts/", "subagents", childId);

// The repositories one folder below the root whose own instruction file the turn was not given: what a child working in
// one of them would otherwise not know it has to read. One folder deep only, where a workspace keeps its repositories.
const instructionFilesBelow = async (root: string, kept: readonly string[], file: string): Promise<string[]> => {
    try {
        const folders = (await readdir(root, { withFileTypes: true })).filter(
            (dirent) => dirent.isDirectory() && !dirent.name.startsWith(".") && !NOT_REPOS.has(dirent.name),
        );
        const held = await Promise.all(folders.map(async (dirent) => (await readdir(join(root, dirent.name))).includes(file)));
        return folders
            .filter((_, index) => held[index] === true)
            .map((dirent) => `${dirent.name}/${file}`)
            .filter((path) => !kept.includes(path))
            .toSorted();
    } catch {
        // an unreadable root names no repository's file, and the note says only what it read
        return [];
    }
};

// Whether a CLAUDE.md sits on the turn's path or at a repository's top: only then is there one for Claude Code to load.
const claudeMdNear = async (root: string, start: string): Promise<boolean> => {
    // A start outside the root reads from the root alone, as the turn's own instructions do (workspace-memory.ts).
    const rel = insideRel(root, start) ?? "";
    const path = rel === "" ? [] : rel.split("/");
    const folders = [root, ...path.map((_, index) => join(root, ...path.slice(0, index + 1)))];
    // a folder that cannot be read holds nothing the note could name
    const has = (folder: string): Promise<boolean> => readdir(folder).then((names) => names.includes("CLAUDE.md"), () => false);
    return (await Promise.all(folders.map(has))).includes(true) || (await instructionFilesBelow(root, [], "CLAUDE.md")).length > 0;
};

// Its record once its checkout is composed (land-target.ts recordedTargetOf); before that, which is its first turn's
// planning, the same reading of its parent alone, for a child carrying only repositories its parent does.
const landingOf = (agents: ChildPreambleDeps["agents"], childId: string, parentId: string): Landing => {
    const parent = agents.entry(parentId);
    if (holdsChildren(parent)) {
        return "judged";
    }
    const entry = agents.entry(childId);
    if (entry !== undefined && isIsolated(entry)) {
        const target = recordedTargetOf(agents, entry);
        return target.kind === "parent" ? "parent" : target.ruled ? "own" : "main-tree";
    }
    if (parent === undefined || parent.archivedAt !== undefined) {
        return "own";
    }
    if (parent.placement.kind === "main") {
        return "main-tree";
    }
    return worktreeOf(parent)?.runner === undefined ? "parent" : "own";
};

// Live siblings first, then the ones that ended, newest first within each.
const siblingsOf = (deps: ChildPreambleDeps, childId: string, parentId: string): SiblingFacts[] =>
    deps.conversations
        .holdings(ROSTER)
        .of(parentId)
        .filter((row) => row.kind === "spawned" && row.id !== childId)
        .toSorted((left, right) => Number(subagentRunning(right)) - Number(subagentRunning(left)) || right.startedAt - left.startedAt)
        .map((row) => {
            const after = deps.conversations
                .holdings(CHILDREN)
                .get(row.id)
                ?.after?.map((id) => (id === childId ? "you" : id));
            return { id: row.id, task: row.description, status: row.status, after, files: deps.inFlight?.pathsOf(row.id) ?? [] };
        });

// The sandbox's build and test tools a shell here has, read off PATH once per daemon (image/on-path.ts caches it).
const toolsInstalled = async (outputCleaners: string): Promise<ChildPreambleFacts["tools"]> => {
    const [queue, quiet, base, filter] = await Promise.all(["queue-run", "quiet", "base", "agent-output-filter"].map((binary) => onPath(binary)));
    return { queue: queue === true, quiet: quiet === true, base: base === true, digest: filter === true && outputCleaners !== "off" };
};

// A build heavy enough for the queue's parallelism to matter, by its manifest at the child's root or start folder.
const HEAVY_BUILD_FILES = ["Cargo.toml", "CMakeLists.txt", "Makefile", "build.gradle", "build.gradle.kts", "pom.xml", "WORKSPACE", "BUILD.bazel"];
const heavyBuildAt = async (turn: Pick<ChildTurn, "root" | "start">): Promise<boolean> => {
    const found = await Promise.all(
        [...new Set([turn.root, turn.start])].flatMap((dir) =>
            HEAVY_BUILD_FILES.map(async (file) => (await stat(join(dir, file)).catch(undefinedIfMissing)) !== undefined),
        ),
    );
    return found.includes(true);
};

// A brief about measuring time, the only work `quiet` is for.
const TIMING = /\b(?:bench(?:mark)?s?|profil(?:e|es|ing)|timings?|latency|throughput|perf(?:ormance)?)\b/iu;

/**
 * The tools a child is told of: installed, and of use to this task (2026-12-01, ADEMark C1). Every line used to go to
 * every child; the queue's `-j` line now goes where a heavy build lives and `quiet` to a brief that times something,
 * while `base run` and the failure digest stay, since a failing run is where they matter.
 */
const toolsFor = (installed: ChildPreambleFacts["tools"], heavyBuild: boolean, brief: string): ChildPreambleFacts["tools"] => ({
    ...installed,
    queue: installed.queue && heavyBuild,
    quiet: installed.quiet && TIMING.test(brief),
});

/** What the note reads: the children's records and roster rows, the registry, and the files each sibling is changing. */
export interface ChildPreambleDeps {
    readonly conversations: Pick<ConversationActors, "holdings">;
    readonly agents: { readonly entry: (id: string) => PersistedAgent | undefined };
    readonly inFlight?: Pick<FilesInFlight, "pathsOf"> | undefined;
    // The standing-instruction files a turn starting at `cwd` is told (agent/prompt/workspace-memory.ts), passed in by
    // the turn's plan: a value import of agent/prompt from here would close agent/subagents -> prompt -> run -> subagents.
    readonly memoryFiles: (at: { readonly root: string; readonly cwd: string }) => Promise<MemoryFiles>;
}

/** The turn as its plan reads it. */
export interface ChildTurn {
    readonly conversationId: string | undefined;
    readonly prompt: string;
    // The session the turn resumes; undefined opens a fresh one, which holds nothing said before.
    readonly sessionId: string | undefined;
    // The child's checkout as the daemon reaches it, and the folder its turn starts in.
    readonly root: string;
    readonly start: string;
    // The loop running it (AgentCapabilities["runtime"]): only Claude Code loads CLAUDE.md files itself.
    readonly runtime: string;
    // The output cleaners' setting, which the test digest rides on.
    readonly outputCleaners: string;
}

/**
 * The note a spawned child's turn opens with: on a turn that carries its brief, unless the session it resumes already
 * read the brief. Undefined for every other turn. On a runner, the one its parent sent with the turn.
 */
export const childNoteFor = async (deps: ChildPreambleDeps, turn: ChildTurn): Promise<TurnNote | undefined> => {
    const childId = turn.conversationId;
    const dispatched = childId === undefined ? undefined : deps.conversations.holdings(DISPATCHED_CHILD_NOTES).get(childId);
    if (childId !== undefined && dispatched !== undefined) {
        deps.conversations.holdings(DISPATCHED_CHILD_NOTES).drop(childId);
        return dispatched;
    }
    const kid = childId === undefined ? undefined : deps.conversations.holdings(CHILDREN).get(childId);
    const parentId = childId === undefined ? undefined : parentOf(deps.conversations, childId);
    if (childId === undefined || kid === undefined || parentId === undefined || !opensWithBrief(kid, turn) || (kid.briefRead === true && turn.sessionId !== undefined)) {
        return undefined;
    }
    const { kept } = await deps.memoryFiles({ root: turn.root, cwd: turn.start });
    const notGiven = await instructionFilesBelow(turn.root, kept, MEMORY_FILE);
    const claudeMd = turn.runtime === "claude-code" && (await claudeMdNear(turn.root, turn.start));
    const siblings = siblingsOf(deps, childId, parentId);
    const text = childPreambleText({
        childId,
        parentId,
        memory: { kept, notGiven },
        claudeMd,
        planMode: turn.runtime === "claude-code",
        landing: landingOf(deps.agents, childId, parentId),
        artifacts: asksForEvidence(kid.spec.prompt) ? childArtifactsDir(childId) : undefined,
        siblings: siblings.slice(0, SIBLINGS_NAMED),
        moreSiblings: Math.max(0, siblings.length - SIBLINGS_NAMED),
        after: kid.after,
        scope: kid.spec.paths,
        tools: toolsFor(await toolsInstalled(turn.outputCleaners), await heavyBuildAt(turn), kid.spec.prompt),
    });
    return { title: CHILD_NOTE_TITLE, text };
};
