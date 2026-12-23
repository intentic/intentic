import { isAbsolute, posix, relative } from "node:path";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { ToolCallContent } from "@intentic/sandbox-contract/events/requests";

/* THE MARKDOWN FILES A TURN OPENED OR WROTE ONE BY ONE (2026-12-23), read off its tool-call frames as the skills it
   loaded are (store/skills/skill-uses.ts), so it holds on every runtime. The fold knows no notes folder: which of these
   are notes is asked once the turn settles (note-uses.ts), against what the enabled extensions declare then.

   An open is an agent choosing one file: a read tool's path, a path a shell reader is handed, or a path a command prints
   alone on a line, which counts only where that command is an extension's declared note reader. A search over the folder
   or a glob names no file it chose, and counts for none. Measured on 2026-12-22 over 30 days of this workspace's turns,
   notes were opened mostly by `cat` and `sed`, then by the notes command, and by read tools hardly at all. */

export interface NoteTouch {
    // Relative to the workspace, forward-slash, as the turn's checkout holds it.
    readonly path: string;
    readonly how: "opened" | "written";
    // The command that printed the path, for a path known only from its output.
    readonly printedBy?: string;
}

// Commands that take in the files they are handed. A grep belongs: handed one file by name, it is reading that file.
const SHELL_READERS = new Set(["cat", "head", "tail", "less", "more", "bat", "sed", "nl", "awk", "rg", "grep", "fileq"]);
// Where one simple command ends and the next begins; quoted separators split too, which only costs a count.
const COMMAND_BREAK = /[;&|\n()]+/u;
const MARKDOWN = /\.md$/iu;
const PRINTED_PATH = /^[^\s:*?"'`<>|]+\.md$/iu;
// A turn's own ceiling: past this it is walking files, not choosing them.
const MAX_TOUCHES = 400;

const unquoted = (word: string): string => word.replace(/^["']|["']$/gu, "");

// A path as the workspace holds it, or undefined for one outside it or naming no single markdown file. `cwd` is where the
// words are read from, itself relative to `root`.
const workspacePath = (written: string, root: string, cwd = ""): string | undefined => {
    if (!MARKDOWN.test(written) || /[*?{}$~]/u.test(written)) {
        return undefined;
    }
    const inside = isAbsolute(written) ? relative(root, written) : posix.join(cwd, written);
    const path = posix.normalize(inside.replaceAll("\\", "/"));
    return path.startsWith("../") || isAbsolute(path) ? undefined : path;
};

/** The markdown files one shell command hands to a reader, following the `cd`s before it. */
export const filesReadBy = (command: string, root: string): string[] => {
    const found: string[] = [];
    let cwd = "";
    for (const simple of command.split(COMMAND_BREAK)) {
        const [program, ...words] = simple.trim().split(/\s+/u).map(unquoted);
        if (program === "cd" && words[0] !== undefined) {
            cwd = isAbsolute(words[0]) ? relative(root, words[0]) : posix.join(cwd, words[0]);
        } else if (program !== undefined && SHELL_READERS.has(program)) {
            // What follows a redirection is where the output goes, not a file it reads.
            const until = words.findIndex((word) => word.startsWith(">"));
            const read = until === -1 ? words : words.slice(0, until);
            found.push(...read.flatMap((word) => workspacePath(word, root, cwd) ?? []));
        }
    }
    return found;
};

const printedLines = (content: readonly ToolCallContent[] | undefined): string[] =>
    (content ?? []).flatMap((entry) => (entry.type === "text" ? entry.text.split("\n") : [])).map((line) => line.trim()).filter((line) => PRINTED_PATH.test(line));

type CallFrame = Extract<AgentEvent, { kind: "tool_call" }>;
type Call = Pick<CallFrame, "category" | "target" | "locations" | "content">;

const WRITES = new Set<CallFrame["category"]>(["edit", "move"]);

// Everything one call says it touched. A command's `locations` are the files it wrote (tools/produced-documents.ts).
const touchesOf = (call: Call, root: string): NoteTouch[] => {
    const located = (call.locations ?? []).flatMap((location) => workspacePath(location.path, root) ?? []);
    if (call.category === "read") {
        const read = located.length > 0 ? located : [workspacePath(call.target ?? "", root)];
        return read.flatMap((path) => (path === undefined ? [] : [{ path, how: "opened" }]));
    }
    if (WRITES.has(call.category)) {
        return located.map((path) => ({ path, how: "written" }));
    }
    if (call.category !== "execute") {
        return [];
    }
    const command = call.target ?? "";
    return [
        // Written first: a command that wrote a note and printed it back did not look it up.
        ...located.map((path): NoteTouch => ({ path, how: "written" })),
        ...filesReadBy(command, root).map((path): NoteTouch => ({ path, how: "opened" })),
        ...printedLines(call.content).flatMap((line): NoteTouch[] => {
            const path = workspacePath(line, root);
            return path === undefined ? [] : [{ path, how: "opened", printedBy: command }];
        }),
    ];
};

export interface NoteTouches {
    readonly note: (event: AgentEvent) => void;
    // Each file the turn touched, in the order it did; one it wrote and then read back says only that it was written.
    readonly reading: () => readonly NoteTouch[];
}

/** The turn's fold: every call it makes, a subagent's included. `root` is the tree as the agent names paths in it. */
export const createNoteTouches = (root: string): NoteTouches => {
    const touches = new Map<string, NoteTouch>();
    const calls = new Map<string, Pick<CallFrame, "category" | "target">>();
    const add = (call: Call): void => {
        for (const touch of touchesOf(call, root)) {
            const key = `${touch.how} ${touch.printedBy === undefined ? "" : "printed "}${touch.path}`;
            if (touch.how === "opened" && touches.has(`written ${touch.path}`)) {
                continue;
            }
            if (!touches.has(key) && touches.size < MAX_TOUCHES) {
                touches.set(key, touch);
            }
        }
    };
    return {
        note: (event) => {
            if (event.kind === "tool_call") {
                calls.set(event.id, { category: event.category, target: event.target });
                add(event);
            } else if (event.kind === "tool_call_update" && (event.content !== undefined || event.locations !== undefined || event.target !== undefined)) {
                const call = calls.get(event.id);
                if (call !== undefined) {
                    add({ category: call.category, target: event.target ?? call.target, locations: event.locations, content: event.content });
                }
            }
        },
        reading: () => [...touches.values()],
    };
};
