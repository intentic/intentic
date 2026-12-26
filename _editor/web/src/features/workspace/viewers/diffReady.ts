import { codeLangForPath, highlightLangFor } from "@intentic/code-read";
import type { FileDiff } from "@intentic/sandbox-contract/schemas/history";
import { formatOf } from "@intentic/ui/file-format";
import { watch } from "vue";
import { useLayout } from "../../../workbench/window/useLayout";
import { useMonaco } from "../files/useMonaco";
import { requestCodeAnalysis } from "../health/codeAnalysisClient";

// What DiffView works out before it can draw a file's two sides, and how to have it worked out before the file is opened.

/** The language both sides are read in; the cap on size is held against the larger one, by characters. */
export const diffLang = (path: string, before: string | undefined, after: string | undefined): string | undefined =>
    highlightLangFor(path, Math.max(before?.length ?? 0, after?.length ?? 0), after ?? before ?? ``);

/** Whether drawing the diff reads its sides' code first: to leave the comments out, or to land past the imports. */
export const readsCode = (): boolean => {
    const { showComments, diffOpen } = useLayout();
    return !showComments.value || diffOpen.value !== `top`;
};

// Past this a side is read as it is opened: the reader may never open it, and the one worker that reads code would be held
// for a large part of a second.
const READY_CHARS = 200_000;

// allow(silent-catch): asked for again by the diff that needs it, where a failure shows.
const readSide = (text: string, lang: string | undefined): Promise<unknown> => requestCodeAnalysis(text, lang).catch(() => undefined);

/**
 * Readies the editor for one file's diff: Monaco with the file's grammar, and beside it the reading of its two sides, one
 * after the other so a file opened meanwhile waits for one side at most. Nothing for a diff another viewer draws.
 */
export const readyDiff = async (path: string, { before, after, binary }: FileDiff): Promise<void> => {
    if (binary === true || (before === undefined && after === undefined) || formatOf(path).reads !== undefined) {
        return;
    }
    const lang = diffLang(path, before, after);
    // allow(silent-catch): an editor that does not load says so where it is opened.
    const rehearsed = useMonaco()
        .rehearseDiff(lang, before ?? ``, after ?? ``)
        .catch(() => undefined);
    for (const side of readsCode() ? [before ?? ``, after ?? ``] : []) {
        if (side.length <= READY_CHARS) {
            await readSide(side, lang);
        }
    }
    await rehearsed;
};

/** Starts loading Monaco and the grammar of the file at `path`; nothing for a file another viewer draws. */
export const loadEditorFor = (path: string): void => {
    const lang = formatOf(path).reads === undefined ? codeLangForPath(path) : undefined;
    if (lang !== undefined) {
        useMonaco().warmEditor(lang);
    }
};

/**
 * Loads the editor for the diff at `path` while its two sides are read, once the press that asked for them is drawn. Left
 * to the viewer, which is there only once they are, a diff tapped straight after Changes opened came 0.3 s later
 * (2026-12-26).
 */
export const useEditorFor = (path: () => string | undefined): void => {
    watch(
        path,
        (now) => {
            if (now !== undefined) {
                requestAnimationFrame(() => setTimeout(() => loadEditorFor(now)));
            }
        },
        { immediate: true },
    );
};
