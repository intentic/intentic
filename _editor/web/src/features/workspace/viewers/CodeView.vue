<script lang="ts">
import type * as Monaco from "monaco-editor-core";
// View state (scroll, cursor, folding) per file, module-scoped so toggling Edit/Preview keeps position.
const viewStates = new Map<string, Monaco.editor.ICodeEditorViewState>();
</script>

<script setup lang="ts">
import { primaryHeld } from "@intentic/ui/keys";
import { useDevice, useLoadingReveal } from "@intentic/ui";
import { leaveLook } from "@intentic/ui/motion";
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { modelLineOf } from "@intentic/code-read";
import { changedLines, followsEdits } from "@intentic/ext-viewers/live-swap";
import { requestCodeAnalysis } from "../health/codeAnalysisClient";
import { takeCaret } from "../files/caretRequest";
import { normalizationEdits } from "../files/normalizeOnSave";
import { useEditorSelection } from "../../../models/workspace/files/useEditorSelection";
import { followHostSize, onceShown, roomFor } from "../files/editorLayout";
import { bindEditorKey, editorType, useMonaco, watchEditorType } from "../files/useMonaco";
import type { LineJump } from "../../../models/workspace/tabs/workspaceTabs";
import { glides, owedJump, restingTop, spendJump, type Spot, spotOf, untilReaderMoves } from "./landing";
import DiffSkeleton from "./DiffSkeleton.vue";
import FirstLines from "./FirstLines.vue";
import { afterPaint } from "../../../lib/afterPaint";

// Single Monaco editor for both read-only preview and (with `editable`) editing, coloured by Shiki; no lang or
// over the highlight cap opens as plaintext. `hideComments` removes (not folds) comments, keeping the file's own
// line numbers for the gutter/jumps/selection; never applied while editing, or a save would drop them from disk.

const { code, lang, scrollToLine, editable, path, hideComments } = defineProps<{
    code: string;
    lang?: string;
    scrollToLine?: LineJump;
    editable?: boolean;
    path?: string;
    hideComments?: boolean;
}>();
const emit = defineEmits<{ change: [value: string]; save: [value: string] }>();

const { ensureMonaco, ensureLanguage, isWarm } = useMonaco();
const editorSelection = useEditorSelection();

// Position indicator by pointer. A mouse gets the minimap, its slider shown always since the scrollbar is off (size 0
// too, since `hidden` alone still reserves its 14px strip). A finger gets a slim scrollbar instead: the minimap would
// spend a seventh of a phone's width on a picture nobody can drag.
const { coarse } = useDevice();
// Its gutter is the digits and a gap: room for five of them and for a folding mark only a hovering pointer brings up was a
// sixth of a phone's width, off every line. The line it is on is marked for a caret, which a reader has none of.
const pointerOptions = (): Pick<
    Monaco.editor.IStandaloneEditorConstructionOptions,
    `minimap` | `scrollbar` | `folding` | `glyphMargin` | `lineNumbersMinChars` | `lineDecorationsWidth` | `renderLineHighlight`
> =>
    coarse.value
        ? {
              minimap: { enabled: false },
              scrollbar: { vertical: `auto`, verticalScrollbarSize: 6 },
              folding: false,
              glyphMargin: false,
              lineNumbersMinChars: 2,
              lineDecorationsWidth: 10,
              renderLineHighlight: editable === true ? `line` : `none`,
          }
        : { minimap: { enabled: true, showSlider: `always` }, scrollbar: { vertical: `hidden`, verticalScrollbarSize: 0 } };

const host = ref<HTMLElement>();
let stopFollowing = (): void => {};
let saveKey: Monaco.IDisposable | undefined;
const editor = shallowRef<Monaco.editor.IStandaloneCodeEditor>();
const slowToOpen = useLoadingReveal(
    computed(() => editor.value === undefined),
    computed(() => path ?? ``),
);
// What stands here until the editor does: the file's own words (FirstLines.vue), where the editor would open on them, which
// is not at a place asked for or left earlier, nor with the comments out. Under a finger at once and before anything else,
// the editor next and its colours last, since each holds a phone's page for half a second or more; at a desk in the
// placeholder's stead, so a file that opens at once still opens coloured.
const words = !isWarm(lang) && scrollToLine === undefined && !(path !== undefined && viewStates.has(path)) && (editable === true || hideComments !== true);
const wordsFirst = words && coarse.value;
let monaco: typeof Monaco | undefined;
let model: Monaco.editor.ITextModel | undefined;
// Grammar Monaco loaded; undefined on a failed chunk, so editor and stripper share one plaintext fallback.
let modelLang: string | undefined;
let disposed = false;
// File line each model line came from, while comments are out; undefined when model equals file.
let sourceLines: number[] | undefined;

// The file's line `line` of the model holds: identity when nothing was stripped.
const fileLine = (line: number): number => sourceLines?.[line - 1] ?? line;

// What the model should hold, plus the mapping back to its file lines. `undefined` lines means unchanged text:
// every editable surface, or a file the stripper declines (no grammar, over budget, all-comment).
const display = async (text: string): Promise<{ text: string; lines?: number[] }> => {
    if (editable === true || hideComments !== true) {
        return { text };
    }
    const analysis = await requestCodeAnalysis(text, modelLang);
    if (analysis === undefined || analysis.code.text.trim() === `` || (asked !== undefined && leavesOut(analysis.code, asked))) {
        return { text };
    }
    return analysis.code;
};

// ---- a jump ----
// The line asked for last, until the reader sets comments themselves: a match inside a comment is shown with them in.
let asked: LineJump | undefined;
// Whether taking the comments out takes the jump's line, or the words found on it, with them.
const leavesOut = (stripped: { text: string; lines: number[] }, jump: LineJump): boolean => {
    const at = stripped.lines.indexOf(jump.line);
    const span = jump.match?.spans?.[0];
    return at === -1 || (span !== undefined && !(stripped.text.split(`\n`)[at] ?? ``).includes(jump.match?.text.slice(span.start, span.end) ?? ``));
};

// The jump on screen and where its text stands in the model, held in sight until the reader moves (landing.ts).
let landing: { readonly jump: LineJump; readonly spot: Spot } | undefined;
let stopWaiting = (): void => {};
// The line lit for a moment, and the matched words lit until the caret goes somewhere else.
let flash: Monaco.editor.IEditorDecorationsCollection | undefined;
let mark: Monaco.editor.IEditorDecorationsCollection | undefined;
let stopFlash = (): void => {};
const FLASH_MS = 1500;

const spotIn = (jump: LineJump, held: Monaco.editor.ITextModel): Spot =>
    spotOf(
        { line: sourceLines === undefined ? jump.line : modelLineOf(sourceLines, jump.line), match: jump.match },
        held.getLineCount(),
        (line) => held.getLineContent(line),
    );

const letGo = (): void => {
    stopWaiting();
    if (landing !== undefined) {
        spendJump(landing.jump);
        landing = undefined;
    }
};

// Rows of the file kept readable above and below the match before the page is moved for it.
const LEAD_ROWS = 3;
// Scrolls to the landing by the row its words are on, since a long line wraps to many rows and the line's own top can be
// screens above them. Run again whenever the text moves under the reader: at once then, never as a second glide.
const showLanding = (glide: boolean): void => {
    const view = editor.value;
    if (landing === undefined || view === undefined || monaco === undefined) {
        return;
    }
    const { line, start } = landing.spot;
    const row = view.getOption(monaco.editor.EditorOption.lineHeight);
    const pane = { top: view.getScrollTop(), height: view.getLayoutInfo().height };
    const top = restingTop({ top: view.getTopForPosition(line, start + 1), height: row }, pane, LEAD_ROWS * row);
    if (top !== undefined) {
        view.setScrollTop(top, glide && glides(pane.top, top, pane.height) ? monaco.editor.ScrollType.Smooth : monaco.editor.ScrollType.Immediate);
    }
};

const markLanding = (): void => {
    if (landing === undefined || monaco === undefined) {
        return;
    }
    const { line, start, end } = landing.spot;
    mark?.set(end > start ? [{ range: new monaco.Range(line, start + 1, line, end + 1), options: { inlineClassName: `ws-match-mark` } }] : []);
};

// Lights a stretch for FLASH_MS of being seen: a pane still under its placeholder starts counting once it is shown.
const flashOn = (lit: Monaco.editor.IModelDeltaDecoration): void => {
    if (monaco === undefined || host.value === undefined) {
        return;
    }
    stopFlash();
    flash?.set([lit]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stopLooking = onceShown(host.value, () => {
        timer = setTimeout(() => flash?.clear(), FLASH_MS);
    });
    stopFlash = () => {
        stopLooking();
        clearTimeout(timer);
    };
};

const wholeLines = (m: typeof Monaco, first: number, last: number): Monaco.editor.IModelDeltaDecoration => ({
    range: new m.Range(first, 1, last, 1),
    options: { isWholeLine: true, className: `ws-line-flash` },
});

// A line longer than this wraps to more rows than an eye takes in at once: only the text around its match is lit, or a
// minified file would light the whole pane and point at nothing.
const FLASH_LINE = 480;
const FLASH_AROUND = 80;
const flashLanding = (m: typeof Monaco, held: Monaco.editor.ITextModel, { line, start, end }: Spot): void => {
    const length = held.getLineLength(line);
    flashOn(
        length <= FLASH_LINE
            ? wholeLines(m, line, line)
            : {
                  range: new m.Range(line, Math.max(1, start + 1 - FLASH_AROUND), line, Math.min(length, end + FLASH_AROUND) + 1),
                  options: { inlineClassName: `ws-line-flash` },
              },
    );
};

// Shows a jump's place: caret, scroll, and light. `glide` where the file was already on screen, so a short way is seen.
const land = (jump: LineJump, glide: boolean): void => {
    if (editor.value === undefined || monaco === undefined || model === undefined || host.value === undefined) {
        return;
    }
    stopWaiting();
    landing = { jump, spot: spotIn(jump, model) };
    stopWaiting = untilReaderMoves(host.value, letGo);
    editor.value.setPosition({ lineNumber: landing.spot.line, column: landing.spot.start + 1 });
    showLanding(glide);
    markLanding();
    flashLanding(monaco, model, landing.spot);
};

let rendered = 0;
// Sets `text` in the model, keeping the reader's place; the later of two concurrent calls wins, since a stale
// one mislabels the gutter. Scrolled to the anchored file line exactly, or toggling twice would drift the view.
const render = async (text: string): Promise<void> => {
    const view = editor.value;
    if (model === undefined || view === undefined) {
        return;
    }
    const id = ++rendered;
    const top = view.getVisibleRanges()[0]?.startLineNumber;
    const anchor = top === undefined ? undefined : fileLine(top);
    const next = await display(text);
    if (disposed || id !== rendered || model.getValue() === next.text) {
        return;
    }
    sourceLines = next.lines;
    model.setValue(next.text);
    if (anchor !== undefined) {
        view.setScrollTop(view.getTopForLineNumber(next.lines === undefined ? anchor : modelLineOf(next.lines, anchor)));
    }
    // A match the reader has not moved from yet is what they are looking at, wherever the new text puts it.
    if (landing !== undefined) {
        landing = { jump: landing.jump, spot: spotIn(landing.jump, model) };
        showLanding(false);
        markLanding();
    }
};

// Save normalizes first (LF EOLs, no trailing whitespace but markdown hard breaks, one final newline) via
// pushEditOperations, so cursor/undo survive and disk matches exactly what the agent's exact-string edits expect.
const doSave = (): void => {
    if (!editable || monaco === undefined || model === undefined) {
        return;
    }
    const m = monaco;
    const target = model;
    if (target.getEOL() !== `\n`) {
        target.setEOL(m.editor.EndOfLineSequence.LF);
    }
    const lines = Array.from({ length: target.getLineCount() }, (_, index) => target.getLineContent(index + 1));
    const edits = normalizationEdits(lines, lang !== `markdown`);
    if (edits.length > 0) {
        target.pushEditOperations(
            [],
            edits.map((edit) => ({ range: new m.Range(edit.startLine, edit.startColumn, edit.endLine, edit.endColumn), text: edit.text })),
            () => null,
        );
    }
    emit(`save`, target.getValue());
};
// Appends text for the windowed big-file viewer's next slice. An edit, not a new `code` prop: setValue() would
// rebuild the model and lose the view state (and scroll position); this only tokenizes/paints what changed.
const appendText = (text: string): void => {
    if (monaco === undefined || model === undefined) {
        return;
    }
    const end = model.getFullModelRange().getEndPosition();
    model.applyEdits([{ range: new monaco.Range(end.lineNumber, end.column, end.lineNumber, end.column), text }]);
};

// Scroll the last line into view: how a tail-follow lands its newly appended bytes.
const revealEnd = (): void => {
    if (model !== undefined) {
        letGo();
        editor.value?.revealLine(model.getLineCount());
    }
};

// The toolbar Save button (FileViewer) saves through this too, so both triggers normalize identically.
defineExpose({ save: doSave, append: appendText, revealEnd });

// The grammar, for a file whose editor stood before it.
const colour = async (m: typeof Monaco): Promise<void> => {
    await afterPaint();
    const id = await ensureLanguage(m, lang);
    if (disposed || model === undefined || id === undefined) {
        return;
    }
    modelLang = id;
    m.editor.setModelLanguage(model, id);
    // Asked for while there was no grammar to tell a comment by.
    if (hideComments === true) {
        void render(code);
    }
};

onMounted(async () => {
    if (wordsFirst) {
        await afterPaint();
    }
    const m = await ensureMonaco();
    modelLang = wordsFirst ? undefined : await ensureLanguage(m, lang);
    if (disposed || host.value === undefined) {
        return; // unmounted (fast file-switch) while Monaco/grammar loaded
    }
    monaco = m;
    asked = owedJump(scrollToLine);
    // Stripped before the model exists, so comments-off never flashes them first.
    const first = await display(code);
    if (disposed || host.value === undefined) {
        return; // unmounted (fast file-switch) while the stripper tokenized
    }
    sourceLines = first.lines;
    model = m.editor.createModel(first.text, modelLang);
    if (editable) {
        model.updateOptions({ tabSize: 2, insertSpaces: true });
    }
    const mono = getComputedStyle(document.documentElement).getPropertyValue(`--font-mono`).trim() || `monospace`;
    const view = m.editor.create(host.value, {
        model,
        // Out of sight behind its region's placeholder, the pane it will fill, so every line wraps where it will.
        dimension: roomFor(host.value),
        readOnly: !editable,
        domReadOnly: !editable,
        ...pointerOptions(),
        // Wraps a long line to be read, not scrolled to; continuation rows carry no gutter number. `bounded` wraps at
        // the viewport when narrow, else past this repo's 150-column width, so only real overflow folds.
        wordWrap: `bounded`,
        wordWrapColumn: 160,
        // Always the file's own numbering: with comments stripped, the model's own line count wouldn't match anything
        // the reader can act on (a jump, a chat reference, the diff). Identity when nothing is stripped.
        lineNumbers: (line) => String(fileLine(line)),
        overviewRulerLanes: 0,
        hideCursorInOverviewRuler: true,
        scrollBeyondLastLine: false,
        fontFamily: mono,
        ...editorType(),
        padding: { top: 12, bottom: 12 },
        smoothScrolling: true,
        fixedOverflowWidgets: true,
    });
    editor.value = view;
    flash = view.createDecorationsCollection();
    mark = view.createDecorationsCollection();
    // Laid out to its host as it resizes, held while a resize handle is dragged (editorLayout.ts).
    stopFollowing = followHostSize(host.value, view);

    // A file the reader has just created takes the caret: typing into it is the next thing they do (caretRequest.ts).
    if (editable && path !== undefined && takeCaret(path)) {
        view.focus();
    }

    if (editable) {
        model.onDidChangeContent(() => emit(`change`, model?.getValue() ?? ``));
        saveKey = bindEditorKey(m, [view], m.KeyMod.CtrlCmd | m.KeyCode.KeyS, doSave);
        // The binding takes the key, but Ctrl/Cmd+S still reaches the browser's Save-page dialog: stop it.
        view.onKeyDown((event) => {
            if (primaryHeld(event) && event.keyCode === m.KeyCode.KeyS) {
                event.preventDefault();
            }
        });
    }

    // Publishes the live selection for the chat's editor-context chip. A collapsed cursor clears it, and the chip
    // falls back to the whole file.
    if (path !== undefined) {
        const filePath = path;
        view.onDidChangeCursorSelection((event) => {
            const selection = event.selection;
            if (selection.isEmpty() || model === undefined) {
                editorSelection.clear(filePath);
                return;
            }
            editorSelection.report({
                path: filePath,
                // The file's lines, not the view's: the agent reads the file from disk, comments and all.
                startLine: fileLine(selection.startLineNumber),
                endLine: fileLine(selection.endLineNumber),
                text: model.getValueInRange(selection),
            });
        });
    }

    // Whatever moves the text while a landing is held (the pane taking its size, a face loading, a fold opening for the
    // caret) puts it back in sight in the same frame, before that frame is drawn.
    view.onDidLayoutChange(() => showLanding(false));
    view.onDidContentSizeChange(() => showLanding(false));
    // The caret put somewhere by the reader takes the mark off the words it was drawn to.
    view.onDidChangeCursorPosition((event) => {
        if (event.source !== `api`) {
            mark?.clear();
        }
    });

    // Where the reader left the file, then over it the line they asked for: placed before the editor's first frame, so
    // the file opens at the match rather than at its top on the way there.
    const saved = path !== undefined ? viewStates.get(path) : undefined;
    if (saved !== undefined) {
        view.restoreViewState(saved);
    }
    const jump = owedJump(scrollToLine);
    if (jump !== undefined) {
        land(jump, false);
    }
    if (wordsFirst) {
        void colour(m);
    }
});

// Later jumps land on the live editor, once the file is already open (the mount path above covers opening
// jumps). A fresh object (seq) re-reveals even the same line.
watch(
    () => scrollToLine,
    async (next) => {
        if (next === undefined) {
            return;
        }
        asked = next;
        // With comments out, a match in one needs them back before there is a line to land on.
        if (sourceLines !== undefined) {
            await render(code);
        }
        if (!disposed && asked === next) {
            land(next, true);
        }
    },
);

// What an external change touched lights for a moment, and, where the reader follows the edits (an ancestor's
// `data-follow-edits`, FileViewer's Live chip), is brought into view: how an agent's write to an open file reads.
const markLanded = (before: string, after: string): void => {
    const range = changedLines(before, after);
    const view = editor.value;
    if (range === undefined || monaco === undefined || view === undefined || host.value === undefined) {
        return;
    }
    const first = sourceLines === undefined ? range.first : modelLineOf(sourceLines, range.first);
    const last = sourceLines === undefined ? range.last : modelLineOf(sourceLines, range.last);
    flashOn(wholeLines(monaco, first, last));
    if (followsEdits(host.value)) {
        letGo();
        view.revealLineInCenterIfOutsideViewport(first);
    }
};

// Read-only mirrors the incoming prop (refetch, external change) in place, keeping the reader's line; editable is
// uncontrolled and remounted per file via :key, so this never clobbers live text.
watch(
    () => code,
    (next, previous) => {
        if (!editable) {
            void render(next).then(() => markLanded(previous, next));
        }
    },
);

// Toggles comments in place, no remount; the setting persists (useLayout) as the reader moves between files.
watch(
    () => hideComments,
    () => {
        asked = undefined;
        void render(code);
    },
);

// Same for text size: the open file re-types live instead of waiting to be reopened.
watchEditorType((type) => editor.value?.updateOptions(type));

onBeforeUnmount(() => {
    disposed = true;
    stopWaiting();
    stopFlash();
    if (path !== undefined) {
        editorSelection.clear(path);
    }
    if (path !== undefined && editor.value !== undefined) {
        const state = editor.value.saveViewState();
        if (state !== null) {
            viewStates.set(path, state);
        }
    }
    stopFollowing();
    saveKey?.dispose();
    // The page it is on may stand a moment longer, over the next one.
    leaveLook(host.value, () => {
        model?.dispose();
        editor.value?.dispose();
    });
});
</script>

<template>
<!-- Every press here is the editor's: its gutter selects lines under an arrow cursor (workbench/window/windowGesture.ts). -->
    <div class="relative h-full w-full bg-canvas" data-window-no-drag>
        <!-- Monaco keeps its old width during a seam drag; clip it until followHostSize catches up. -->
        <div ref="host" class="absolute inset-0 overflow-hidden"></div>
        <!-- The session's first file waits for the editor itself, after its text has arrived. -->
        <template v-if="editor === undefined">
            <FirstLines v-if="words && (wordsFirst || slowToOpen)" :code="code" :touch="coarse" class="absolute inset-0" />
            <DiffSkeleton v-else-if="slowToOpen" single class="absolute inset-0" />
        </template>
    </div>
</template>
