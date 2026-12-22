import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { errnoCode } from "@intentic/base/errors";
import { statePath } from "../../state-paths.js";

// Everything here is this machine's own (caches, browser profiles, extension checkouts, Wine prefixes), so the folder
// ignores all it holds, this file included.
const IGNORE_ALL = `# Written by Intentic: machine-local state, so search tools skip it. Yours to edit; it is only written when missing.
*
`;

// Hides `.intentic/local` from agents' own search tools with an ignore file inside it.
//
// The root repo's `info/exclude` (git-layout.ts) names `.intentic` already, but the ripgrep Cursor's SDK ships (14.1.1;
// 16.0 does better) does not read that file from a linked worktree, which every isolated conversation's checkout is. The
// SDK opens each turn with a scan for rule files that follows symlinks, and a Wine prefix under here links its Z: drive
// to `/`: from 2026-12-21 the scan walked the whole machine, and Cursor turns ended on our first-reply timer
// (runtimes/cursor/cursor-agent.ts) without one word. An ignore file in the folder itself holds from any checkout.
export const ignoreLocalState = async (workspaceRoot: string): Promise<void> => {
    const path = statePath(workspaceRoot, ".intentic/local/.gitignore");
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, IGNORE_ALL, { flag: "wx" }).catch((error: unknown) => {
        if (errnoCode(error) !== "EEXIST") {
            throw error;
        }
    });
};
