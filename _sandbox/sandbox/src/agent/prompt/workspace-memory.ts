import { readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { insideRel } from "@intentic/base/contained";
import { MEMORY_FILE, MEMORY_MAX_CHARS } from "@intentic/constants";
import { MEMORY_NOTE_HEADER } from "../../sessions/vocabulary/prompt-envelope.js";

// The owner's standing instructions, composed by the daemon instead of left to each runtime's own discovery: the loops
// disagree about both the filename and the ceiling (Claude Code walks cwd up to `/`, Codex stops at the enclosing
// `.git`, Pi reads AGENTS.md and CLAUDE.md up to the repo root, an ACP agent whatever it likes), so which rules a turn
// ran under used to depend on which model served it. Pi is started with its own discovery off (`--no-context-files`,
// runtimes/pi/pi-rpc.ts), so it reads them once, here. Read root first, then every folder down to where the turn starts, so a nested repo's file adds to the
// workspace's rather than replacing it.

// The ceiling (MEMORY_MAX_CHARS) is over the whole block. A file that would cross it is dropped whole and named, deepest
// first: half a rule still reads as a rule. Settings draws each file against the same number (memoryFiles.ts).

interface MemoryFile {
    // Root-relative, forward-slashed: what the agent sees, not where the daemon read it from.
    readonly path: string;
    readonly text: string;
}

// Every folder from `root` down to `cwd`, root first. A `cwd` outside `root` is the root alone, matching the start
// folder the escape guard would have opened at.
const foldersFrom = (root: string, cwd: string): string[] => {
    const rel = insideRel(root, cwd) ?? "";
    if (rel === "") {
        return [root];
    }
    const folders = [root];
    for (const segment of rel.split("/")) {
        folders.push(join(folders.at(-1) ?? root, segment));
    }
    return folders;
};

const readMemory = async (root: string, folder: string): Promise<MemoryFile | undefined> => {
    const text = (await readFile(join(folder, MEMORY_FILE), "utf8").catch(() => undefined))?.trim();
    if (text === undefined || text === "") {
        return undefined;
    }
    const rel = relative(root, folder);
    return { path: rel === "" ? MEMORY_FILE : `${rel.split(sep).join("/")}/${MEMORY_FILE}`, text };
};

const memoryFilesFrom = async (root: string, cwd: string): Promise<readonly MemoryFile[]> =>
    (await Promise.all(foldersFrom(root, cwd).map((folder) => readMemory(root, folder)))).filter((file) => file !== undefined);

// Taken in root-first order while each fits, so the file a turn can least afford to lose (the workspace's own) is
// never the one dropped for a deeper folder's.
const withinBudget = (files: readonly MemoryFile[]): { readonly kept: readonly MemoryFile[]; readonly dropped: readonly string[] } => {
    const kept: MemoryFile[] = [];
    const dropped: string[] = [];
    let spent = 0;
    for (const file of files) {
        if (spent + file.text.length > MEMORY_MAX_CHARS) {
            dropped.push(file.path);
            continue;
        }
        kept.push(file);
        spent += file.text.length;
    }
    return { kept, dropped };
};

// The standing-instruction files a turn is told, root-relative: those composed into it, and those dropped for length.
export interface MemoryFiles {
    readonly kept: readonly string[];
    readonly dropped: readonly string[];
}

/** The files a turn starting at `cwd` is told: what a subagent's opening note names as already in its instructions
 *  (agent/subagents/starting/child-preamble.ts). */
export const workspaceMemoryFiles = async ({ root, cwd }: { readonly root: string; readonly cwd: string }): Promise<MemoryFiles> => {
    const { kept, dropped } = withinBudget(await memoryFilesFrom(root, cwd));
    return { kept: kept.map(({ path }) => path), dropped };
};

// What the turn is told, or undefined when the workspace has no standing instructions on the path it starts from.
// `root` and `cwd` are the daemon's own paths (an isolated turn's worktree, not the shared tree); the labels inside are
// root-relative, so they name the same file the agent would open.
export const workspaceMemoryNote = async ({ root, cwd }: { readonly root: string; readonly cwd: string }): Promise<string | undefined> => {
    const files = await memoryFilesFrom(root, cwd);
    if (files.length === 0) {
        return undefined;
    }
    // Every file dropped still says so: a turn told nothing reads as a workspace with no rules (2026-11-25: the intentic
    // repo's own file grew past the ceiling, and every turn under it ran with no rules and no word that it had any).
    const { kept, dropped } = withinBudget(files);
    return [
        MEMORY_NOTE_HEADER,
        `The owner's own rules for this workspace, from its \`${MEMORY_FILE}\` files. Follow them as you would anything ` +
            `else you are told here, and where one contradicts this harness's own guidance, the owner's rule wins.`,
        ...kept.map(({ path, text }) => `### ${path}\n\n${text}`),
        // Said out loud: a block that silently stopped would read as the whole of the owner's rules.
        ...(dropped.length === 0 ? [] : [`Too long to include here, read them yourself if the work goes near them: ${dropped.join(", ")}.`]),
    ].join("\n\n");
};
