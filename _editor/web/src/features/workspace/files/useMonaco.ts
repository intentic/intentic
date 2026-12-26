import { useHighlighter, useTheme } from "@intentic/ui";
import { loadChunk } from "@intentic/ui/chunk";
import { useTextSize } from "@intentic/ui/text-size";
import type * as Monaco from "monaco-editor-core";
import { watch } from "vue";
import { reportIncompleteBundle } from "../../../app/appUpdate";
import { describeError, reportClient } from "../../../app/clientDiagnostics";
import { toScreenPx } from "../../../workbench/window/uiScale";
import { EDITOR_ICON_CSS } from "./monacoIcons";

// Single Monaco integration point for the code surface (CodeView + DiffView), lazy-loaded on first use so other
// viewers skip it. Highlighting stays on Shiki, bridged into Monaco's tokenizer so code matches the <Code> HTML
// preview. One active theme at a time; a light/dark toggle re-tokenizes via setTheme().

declare global {
    interface Window {
        MonacoEnvironment?: Monaco.Environment;
    }
}

type ShikiToMonaco = (typeof import("@shikijs/monaco"))["shikiToMonaco"];

type ShikiCore = Awaited<ReturnType<ReturnType<typeof useHighlighter>[`ensureCore`]>>;

const activeTheme = (): string => (useTheme().scheme.value === `dark` ? `dark-plus` : `light-plus`);

const channel = (n: number): string => n.toString(16).padStart(2, `0`);

// Monaco theme colors must be concrete #rrggbb strings; oklch()/color() computed values are rasterized on a 1x1
// canvas to read sRGB bytes. Read live so it reflects the active scheme and look.
const resolveEditorBg = (): string => {
    const probe = document.createElement(`span`);
    probe.style.color = `var(--color-canvas)`;
    document.body.appendChild(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    const ctx = document.createElement(`canvas`).getContext(`2d`)!;
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 1, 1);
    const [r = 0, g = 0, b = 0] = ctx.getImageData(0, 0, 1, 1).data;
    return `#${channel(r)}${channel(g)}${channel(b)}`;
};

// Overrides the editor/gutter background to the app's canvas token before the bridge runs, so it bakes into the
// active theme. Only those two keys are touched; token colors stay shared with the <Code> HTML highlighter.
const patchEditorSurface = (core: NonNullable<ShikiCore>): void => {
    const bg = resolveEditorBg();
    const colors = (core.getTheme(activeTheme()).colors ??= {});
    colors[`editor.background`] = bg;
    colors[`editorGutter.background`] = bg;
    // Painted always, not on hover, as the only position marker with no scrollbar.
    colors[`minimapSlider.background`] = `#7f7f7f40`;
    colors[`minimapSlider.hoverBackground`] = `#7f7f7f59`;
    colors[`minimapSlider.activeBackground`] = `#7f7f7f73`;
};

let ready: Promise<typeof Monaco> | undefined;
let standing = false;
let bridge: ShikiToMonaco | undefined;
// Grammars already registered and bridged; re-opening the same language is a no-op.
const bridged = new Set<string>();

// (Re)installs the Shiki tokenizer for every loaded grammar. shikiToMonaco resets the active theme each call,
// so the theme is re-applied right after.
const applyBridge = (monaco: typeof Monaco, core: NonNullable<ShikiCore>): void => {
    patchEditorSurface(core);
    bridge?.(core, monaco);
    monaco.editor.setTheme(activeTheme());
};

// Every chunk first, then every side effect: a load that fails has touched nothing, so the next open starts clean.
const init = async (): Promise<typeof Monaco> => {
    const [monaco, { default: EditorWorker }, { shikiToMonaco }] = await Promise.all([
        loadChunk(() => import(`monaco-editor-core`)),
        loadChunk(() => import(`./editorWorker?worker`)),
        loadChunk(() => import(`@shikijs/monaco`)),
    ]);
    // With no grammars loaded, the bridge still sets the themes, so even plaintext renders the right background.
    const core = await useHighlighter().ensureCore();
    const icons = document.createElement(`style`);
    icons.dataset[`intenticEditorIcons`] = ``;
    icons.textContent = EDITOR_ICON_CSS;
    document.head.append(icons);
    // Ships only the editor worker; no language workers. Own entry: monaco's module never calls start().
    self.MonacoEnvironment = { getWorker: () => new EditorWorker() };
    bridge = shikiToMonaco;
    applyBridge(monaco, core);
    // Monaco measures the mono face once, as its first editor opens. A face still downloading then is measured as its
    // fallback, and every line wraps at the fallback's width: on a phone, past the pane's right edge and out of sight.
    // Measured again as soon as a face finishes loading, which re-wraps every open editor.
    document.fonts?.addEventListener(`loadingdone`, () => monaco.editor.remeasureFonts());
    void document.fonts?.ready.then(() => monaco.editor.remeasureFonts());
    // Reruns the bridge (not setTheme) on a scheme change, so the background is re-resolved and rebaked.
    const { scheme } = useTheme();
    watch(scheme, () => applyBridge(monaco, core));
    // Monaco stops its worker whenever no text is open, so every file opened after another closed started it anew, and a
    // diff waited for that to be marked. This one stays open; idle, the worker still stops by itself after five minutes.
    monaco.editor.createModel(``);
    standing = true;
    return monaco;
};

// Builds the shared Monaco namespace once, with workers, the Shiki bridge, and theme sync wired up. A failed build is
// forgotten rather than cached, so the next file opened asks again instead of failing for the life of the tab.
const ensureMonaco = (): Promise<typeof Monaco> =>
    (ready ??= init().catch((error: unknown) => {
        ready = undefined;
        throw error;
    }));

// The grammar's own lazy chunk. A fetch that fails leaves every file in that language plain for the rest of the
// document's life — the browser won't ask for that module again, so reopening the file changes nothing — and on
// screen that is indistinguishable from a language we ship no grammar for. Hence both the report and the offer of
// the one thing that does fix it.
const loadGrammar = async (lang: string): Promise<ShikiCore | undefined> => {
    try {
        return await useHighlighter().ensureLang(lang);
    } catch (error) {
        reportClient(`editor.grammar-unreachable`, `the ${lang} grammar did not load, so ${lang} files render plain`, {
            level: `warn`,
            fields: { lang, ...describeError(error).fields },
        });
        reportIncompleteBundle();
        return undefined;
    }
};

// Registers `lang` with Monaco, loads its grammar, and reruns the bridge for a tokens provider. Anything missing
// falls through to plaintext without marking it bridged, so the next open asks again.
const ensureLanguage = async (monaco: typeof Monaco, lang: string | undefined): Promise<string | undefined> => {
    if (lang === undefined || bridged.has(lang)) {
        return lang;
    }
    const core = await loadGrammar(lang);
    if (core === undefined) {
        return undefined;
    }
    try {
        if (!monaco.languages.getLanguages().some((entry) => entry.id === lang)) {
            monaco.languages.register({ id: lang });
        }
        applyBridge(monaco, core);
        bridged.add(lang);
        return lang;
    } catch (error) {
        // The grammar arrived but the tokenizer or theme didn't take it; the file renders plain, which is worth
        // saying even though a reload would not help.
        reportClient(`editor.grammar-not-bridged`, `the ${lang} grammar loaded but Monaco kept plaintext`, {
            level: `warn`,
            fields: { lang, ...describeError(error).fields },
        });
        return undefined;
    }
};

// Both surfaces share this; Monaco paints raw pixels, so a size change needs watchEditorType on an open editor.
const TYPE_PX = {
    file: { font: 13, line: 20 },
    diff: { font: 12, line: 17 },
} as const;

export type EditorSurface = keyof typeof TYPE_PX;

export const editorType = (surface: EditorSurface = `file`): { fontSize: number; lineHeight: number } => ({
    fontSize: toScreenPx(TYPE_PX[surface].font),
    lineHeight: toScreenPx(TYPE_PX[surface].line),
});

/** The face and size a diff is drawn in. */
export const diffType = (): { fontFamily: string; fontSize: number; lineHeight: number } => ({
    fontFamily: getComputedStyle(document.documentElement).getPropertyValue(`--font-mono`).trim() || `monospace`,
    ...editorType(`diff`),
});

/** Keep an editor's type current for as long as the component holding it lives. */
export const watchEditorType = (apply: (type: { fontSize: number; lineHeight: number }) => void, surface: EditorSurface = `file`): void => {
    watch(useTextSize().scale, () => apply(editorType(surface)));
};

/**
 * Binds a key to `run` while one of `editors` holds the caret, until disposed. In place of an editor's own `addCommand`,
 * whose binding is the page's: nothing takes it back when its editor is disposed, so every file and diff ever opened
 * stayed in memory behind its key, and with two editors open the one opened last answered for both.
 */
export const bindEditorKey = (
    monaco: typeof Monaco,
    editors: readonly Monaco.editor.ICodeEditor[],
    key: number,
    run: () => void,
): Monaco.IDisposable => {
    const command = `intentic.editorKey.${key}.${editors[0]?.getId()}`;
    const registered = monaco.editor.addCommand({ id: command, run });
    const bound = monaco.editor.addKeybindingRule({ keybinding: key, command, when: editors.map((editor) => `editorId == '${editor.getId()}'`).join(` || `) });
    return {
        dispose: () => {
            bound.dispose();
            registered.dispose();
        },
    };
};

// The comparison each diff editor shows, ours to end.
const comparisons = new WeakMap<Monaco.editor.IStandaloneDiffEditor, Monaco.editor.IDiffEditorViewModel>();

/**
 * Puts two models in a diff editor. Handed the models themselves, Monaco (0.57) makes the comparison and never ends it:
 * a diff closed before its worker answered went on waiting, and reported "no diff result available" for 8 in 117 closed
 * within half a second of opening (2026-12-26).
 */
export const fillDiffEditor = (editor: Monaco.editor.IStandaloneDiffEditor, models: Monaco.editor.IDiffEditorModel): void => {
    const comparison = editor.createViewModel(models);
    comparisons.set(editor, comparison);
    editor.setModel(comparison);
};

// Takes a diff editor's comparison and its two texts off it, and answers with what frees them.
const takeOff = (editor: Monaco.editor.IStandaloneDiffEditor): (() => void) => {
    const held = editor.getModel();
    const comparison = comparisons.get(editor);
    editor.setModel(null);
    return () => {
        comparison?.dispose();
        held?.original.dispose();
        held?.modified.dispose();
    };
};

/**
 * Closes a diff editor and the two texts it compares. Its model goes first: a diff editor disposed while it still holds
 * one is never collected, and kept both sides' text and its whole DOM with it, for every diff ever looked at.
 */
export const closeDiffEditor = (editor: Monaco.editor.IStandaloneDiffEditor): void => {
    const free = takeOff(editor);
    editor.dispose();
    free();
};

/** Readies the editor for a file in `lang`: the grammar is asked for beside the editor, so neither waits out the other's fetch. */
const warmEditor = (lang: string | undefined): void => {
    if (lang !== undefined) {
        // allow(silent-catch): asked for again below, where a grammar that does not load is reported.
        void useHighlighter().ensureLang(lang).catch(() => undefined);
    }
    // allow(silent-catch): an editor that does not load is asked for again by the file that opens, and says so there.
    void ensureMonaco()
        .then((monaco) => ensureLanguage(monaco, lang))
        .catch(() => undefined);
};

// Languages a diff was rehearsed in, and how much of a file one takes: about a screenful.
const rehearsed = new Set<string | undefined>();
const REHEARSED_LINES = 60;
const REHEARSAL_MS = 2_000;
const opening = (text: string): string => text.split(`\n`, REHEARSED_LINES).join(`\n`);

// The one hidden diff editor every rehearsal is held in, never closed: an editor open elsewhere makes its hover hints
// through whichever editor was created last, and one closed since breaks it (Monaco 0.57).
let stage: Monaco.editor.IStandaloneDiffEditor | undefined;
const stageOf = (monaco: typeof Monaco): Monaco.editor.IStandaloneDiffEditor => {
    if (stage === undefined) {
        const host = document.createElement(`div`);
        host.inert = true;
        host.style.cssText = `position:fixed;top:0;left:-200vw;width:60vw;height:60vh;visibility:hidden;contain:strict`;
        document.body.append(host);
        stage = monaco.editor.createDiffEditor(host, { readOnly: true, ...diffType() });
    }
    return stage;
};

const rehearse = async (lang: string | undefined, before: string, after: string): Promise<void> => {
    const monaco = await ensureMonaco();
    const language = await ensureLanguage(monaco, lang);
    const editor = stageOf(monaco);
    const drawn = new Promise<void>((resolve) => {
        const subscription = editor.onDidUpdateDiff(() => resolve());
        setTimeout(() => {
            subscription.dispose();
            resolve();
        }, REHEARSAL_MS);
    });
    fillDiffEditor(editor, {
        original: monaco.editor.createModel(opening(before), language),
        modified: monaco.editor.createModel(opening(after), language),
    });
    await drawn;
    takeOff(editor)();
};

let lastRehearsal: Promise<void> = Promise.resolve();

/**
 * Opens a diff where nobody sees it, once per language and one at a time. A page's first diff editor builds Monaco's
 * themes, measures the code face and starts its worker, and a language's first lines compile its grammar, all on the
 * page's own thread: most of what a first diff took to open once its text no longer had to be waited for (2026-12-26).
 * Paid while the reader is still looking at the list, it is not paid at the press.
 */
const rehearseDiff = (lang: string | undefined, before: string, after: string): Promise<void> => {
    if (rehearsed.has(lang)) {
        return lastRehearsal;
    }
    rehearsed.add(lang);
    const rehearsal = lastRehearsal.then(() => rehearse(lang, before, after));
    // allow(silent-catch): the caller hears of it; the next language is rehearsed all the same.
    lastRehearsal = rehearsal.catch(() => undefined);
    return rehearsal;
};

/** Whether an editor in this language would stand coloured without waiting for Monaco or a grammar. */
const isWarm = (lang: string | undefined): boolean => standing && (lang === undefined || bridged.has(lang));

export function useMonaco() {
    return { ensureMonaco, ensureLanguage, warmEditor, rehearseDiff, isWarm };
}

/**
 * Starts loading Monaco once the reader reaches into a workspace page's files (a pointer over them, focus in them; on a
 * phone, the rest after a touch), so the first file opened isn't cold; a list of changed files loads it by itself, since
 * it is there to be opened (viewers/useReviewAhead.ts). A page never loads it on mount: the window often opens on one and
 * never opens a file, and Monaco loaded unused held its script twice, 7.5 MB as a V8 string and 10.5 MB in the browser's
 * script cache, before its compiled code and its own state (2026-11-21). A pointer that passes over the page, or a file
 * opened, loads it all the same.
 */
export const warmMonaco = (): void => void ensureMonaco();

