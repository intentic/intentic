import { z } from "zod";

/** A normalized, workspace-relative folder path. Scopes are hints for the checkout, not a security boundary. */
const workspacePath = z.string().min(1).refine((path) => {
    if (path.startsWith("/") || /^[A-Za-z]:/.test(path) || path.includes("\\")) {
        return false;
    }
    const segments = path.split("/");
    return segments.every((segment) => segment !== "" && segment !== "." && segment !== "..");
}, "Use a normalized workspace-relative folder path without `.` or `..` segments.");

export const workspacePaths = z.array(workspacePath).min(1).max(50).optional();

/* A CHILD THAT ONLY ANSWERS TAKES NO FILES (2026-12-30). A fan-out had 83 workers each sort one text given in its
   prompt, none using a tool, and each was first checked out in all twelve repositories: half of them waited 37 s or more,
   one six minutes, and two conversations a person started beside them 26 and 49 s. Such a child is asked for by name,
   never by an empty `paths`, which a model writes where it means the field left out. On its record it is that empty list:
   no folder, so no repository but the root, which is held for its few top-level files (worktree-cone.ts). */
export const ANSWER_ONLY_WORDS =
    "It answers from its prompt alone: it starts at once, with no copy of the workspace's files, and cannot read them.";

/** The folders a child's checkout holds as its spawn asks for them, every one when left out, none for one that only answers. */
export const foldersAsked = (ask: {
    readonly paths?: readonly string[] | undefined;
    readonly answerOnly?: boolean | undefined;
}): { readonly paths?: readonly string[] } | { readonly refused: string } => {
    if (ask.answerOnly !== true) {
        return ask.paths === undefined ? {} : { paths: ask.paths };
    }
    return ask.paths === undefined ? { paths: [] } : { refused: "`answerOnly` gives a subagent no files and `paths` names some: pass one of them." };
};
