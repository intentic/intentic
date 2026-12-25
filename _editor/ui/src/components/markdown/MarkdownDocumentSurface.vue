<!-- The editing half of <MarkdownDocument>: one `contenteditable` whose text is the markdown source (markdownSourceDom.ts). -->
<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch, watchEffect } from "vue";
import { highlightVersion } from "../../markdown/code.js";
import { continueList, indentLines, insertLink, newlineInCode, onListLine, outdentLines, type TextEdit, toggleWrap } from "../../markdown/edits.js";
import { createMarkdownHistory, type EditKind } from "../../markdown/history.js";
import { splitMarkdownBlocks } from "../../markdown/index.js";
import type { MarkdownDecorator } from "../../markdown/render.js";
import { blockBody, buildBlockElement, caretAtOffset, FIGURE_HOLDER, offsetOfCaret, RENDERED } from "../../markdown/sourceDom.js";
import { useT } from "../../i18n/index.js";
import { isApplePlatform, primaryHeld } from "../../lib/input/keys.js";
import { useTheme } from "../../composables/useTheme.js";
import { drawFigures } from "./figureDrawing.js";
import { alignContainers, createRenderedDrawing, sourceOffsetOfPress } from "./richBlocks.js";

const t = useT();
const {
    source,
    placeholder = ``,
    decorate,
} = defineProps<{
    source: string;
    placeholder?: string;
    /** The rendered document's pass over its DOM (file links, a picture's path), applied to the blocks drawn rendered at rest. */
    decorate?: MarkdownDecorator;
}>();
const emit = defineEmits<{ change: [value: string]; save: [value: string] }>();

const host = ref<HTMLElement>();
// Last-built blocks: each entry's text, trailing blanks (held here, since the DOM collapses them), and element.
let built: { body: string; gap: string; element: HTMLElement }[] = [];
let composing = false;
let syncing = false;

// Reassembled from the DOM's children, not `built`, so a joined block loses the right gap, not an orphaned one.
const text = (): string => {
    const root = host.value;
    if (root === undefined) {
        return ``;
    }
    return [...root.children].map((element, index) => `${blockBody(element)}${built[index]?.gap ?? `\n\n`}`).join(``);
};

// The document's own children, which are the blocks. `built` mirrors them, but the DOM is the truth.
const blockElements = (): Element[] => [...(host.value?.children ?? [])];

// Where each block starts in the source: accumulated text length plus its trailing gap.
const blockStarts = (): number[] => {
    let at = 0;
    return blockElements().map((element, index) => {
        const start = at;
        at += blockBody(element).length + (built[index]?.gap ?? `\n\n`).length;
        return start;
    });
};

// Which block the selection is in, by walking up to the child of the root that holds it.
const activeIndex = (): number => {
    const root = host.value;
    const selection = window.getSelection();
    const node = selection === null || selection.rangeCount === 0 ? undefined : selection.getRangeAt(0).startContainer;
    if (root === undefined || node === undefined || !root.contains(node)) {
        return -1;
    }
    return blockElements().findIndex((element) => element === node || element.contains(node));
};

// DOM position as a source offset, resolved from a node, not the selection start, so it works for either end.
const sourceOffsetOf = (node: Node, offset: number): number | undefined => {
    const root = host.value;
    if (root === undefined || !root.contains(node)) {
        return undefined;
    }
    const index = blockElements().findIndex((element) => element === node || element.contains(node));
    const element = blockElements()[index];
    if (element === undefined) {
        return undefined;
    }
    // Block text comes from the DOM; blocks before it come from `built`, since gaps aren't in the DOM to count.
    return (blockStarts()[index] ?? 0) + offsetOfCaret(element as HTMLElement, node, offset);
};

const liveRange = (): Range | undefined => {
    const selection = window.getSelection();
    return selection === null || selection.rangeCount === 0 ? undefined : selection.getRangeAt(0);
};

/** Where the caret is, as an offset into the document's source. */
const caretOffset = (): number | undefined => {
    const range = liveRange();
    return range === undefined ? undefined : sourceOffsetOf(range.startContainer, range.startOffset);
};

/** The selection as source offsets, or undefined when it is not in this document. */
const selectionRange = (): { start: number; end: number } | undefined => {
    const range = liveRange();
    if (range === undefined) {
        return undefined;
    }
    const start = sourceOffsetOf(range.startContainer, range.startOffset);
    const end = sourceOffsetOf(range.endContainer, range.endOffset);
    return start === undefined || end === undefined ? undefined : { start: Math.min(start, end), end: Math.max(start, end) };
};

// The place in the DOM a source offset names, for putting a caret or a selection edge back after a rebuild.
const domPointAt = (offset: number): { node: Node; offset: number } | undefined => {
    const starts = blockStarts();
    const elements = blockElements();
    // Last block whose start is at or before the offset: a caret in a gap belongs at the block before it.
    let index = 0;
    for (let at = 0; at < starts.length; at += 1) {
        if ((starts[at] ?? 0) <= offset) {
            index = at;
        }
    }
    const element = elements[index];
    if (element === undefined) {
        return undefined;
    }
    const local = Math.min(offset - (starts[index] ?? 0), blockBody(element).length);
    return caretAtOffset(element as HTMLElement, Math.max(0, local));
};

const putSelection = (start: number, end: number): void => {
    const from = domPointAt(start);
    const to = domPointAt(end);
    if (from === undefined || to === undefined) {
        return;
    }
    const range = document.createRange();
    range.setStart(from.node, Math.min(from.offset, from.node.textContent?.length ?? 0));
    range.setEnd(to.node, Math.min(to.offset, to.node.textContent?.length ?? 0));
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
};

const putCaret = (offset: number): void => putSelection(offset, offset);

// A closed ```mermaid block draws its diagram at rest, as the reader does; every rebuild ends in markActive, so drawing
// there reaches each new holder. Both scheme and skin move the CSS tokens the diagram's palette is baked from.
const { scheme, skinVersion } = useTheme();
const drawDiagrams = (): void => {
    if (host.value !== undefined) {
        drawFigures(host.value, scheme.value, `${scheme.value}:${skinVersion.value}`, t(`ui.markdownDocumentSurface.drawingDiagram`));
    }
};
watch(() => [scheme.value, skinVersion.value], drawDiagrams);

// Blocks drawn as their rendering at rest (raw HTML, pictures, inline tags; sourceDom.ts), filled here with what the
// rendered document would draw. `definitions` is the document's link reference definitions, which a block rendered on
// its own needs to resolve `[![ci][badge]][ci]`; refreshed wherever the document is re-split.
const rendered = createRenderedDrawing(() => decorate);
let definitions = ``;
// Bumped after every rebuild, so the effect below fills the new holders; the effect also re-runs by itself when
// something a rendering read changes (a picture's bytes landing), which no rebuild would have announced.
const drawVersion = ref(0);
watchEffect(
    () => {
        if (drawVersion.value > 0 && host.value !== undefined) {
            rendered.draw(host.value, definitions);
        }
    },
    { flush: `sync` },
);

// A `<div align="center">` in one block centres the blocks after it, up to the block that closes it.
const alignBlocks = (): void => alignContainers(built);

// A link is inert while it is being written, so it carries its target in a tooltip: the host follows it on Ctrl/Cmd+click.
const titleLinks = (): void => {
    for (const link of host.value?.querySelectorAll<HTMLAnchorElement>(`a[data-md-href]:not([title]), .${RENDERED} a[href]:not([data-md-titled])`) ?? []) {
        const target = link.dataset[`mdHref`] ?? link.getAttribute(`href`) ?? ``;
        link.dataset[`mdTitled`] = ``;
        link.title = t(`ui.markdownDocumentSurface.followLink`, { target: link.title === `` ? target : link.title, key: isApplePlatform() ? `⌘` : t(`ui.keys.ctrl`) });
    }
};

// The picture is not editable, so a press on it would land the caret wherever the browser guesses; it opens the
// diagram's source instead, at the first line after its opening fence.
const onFigurePress = (event: MouseEvent): void => {
    if (onRenderedPress(event)) {
        return;
    }
    const view = host.value?.ownerDocument.defaultView ?? window;
    const holder = event.target instanceof view.Element ? event.target.closest(`.${FIGURE_HOLDER}`) : null;
    const index = holder === null ? -1 : blockElements().findIndex((element) => element.contains(holder));
    const block = blockElements()[index];
    const start = blockStarts()[index];
    if (block === undefined || start === undefined) {
        return;
    }
    event.preventDefault();
    host.value?.focus({ preventScroll: true });
    putCaret(start + (block.querySelector(`[data-md-row]`)?.textContent?.length ?? 0) + 1);
    markActive();
};

// A press on a block drawn rendered opens its source with the caret where the press was: on the word, or at a picture's
// `alt`. Ctrl/Cmd on a link is the host's (it follows the link), so the caret stays where it is.
const onRenderedPress = (event: MouseEvent): boolean => {
    const target = event.target instanceof Element ? event.target : undefined;
    const holder = target?.closest<HTMLElement>(`.${RENDERED}`);
    if (target === undefined || holder === undefined || holder === null) {
        return false;
    }
    if (primaryHeld(event) && target.closest(`a`) !== null) {
        event.preventDefault();
        return true;
    }
    // The document's own child, which a rendering can sit one wrapper deep in (a block with definitions under it).
    const index = blockElements().findIndex((element) => element.contains(holder));
    const block = blockElements()[index];
    const start = blockStarts()[index];
    if (block === undefined || start === undefined) {
        return true;
    }
    event.preventDefault();
    const at = sourceOffsetOfPress(event, holder, blockBody(block));
    host.value?.focus({ preventScroll: true });
    putCaret(start + at);
    markActive();
    return true;
};

// A link inside a rendering is a real anchor, so a click on it would leave the app; the press above already decided
// what it means.
const onRenderedClick = (event: MouseEvent): void => {
    if (event.target instanceof Element && event.target.closest(`.${RENDERED} a`) !== null) {
        event.preventDefault();
    }
};

// Marks whichever block holds the caret, regardless of how it got there (click, arrow key, find, rewrite).
// A block drawn as something at rest (a rendering, a diagram) that the caret opens into its source: its source is
// usually shorter than the picture it drew, and everything under it would jump up by the difference just as the reader
// clicked. So the block keeps the height it had at rest while the caret is in it, its source centred in that room; it
// can still grow past it while being typed in. Measured the moment it opens, before the class changes what it draws.
const DRAWS_AT_REST = `.md-src-rich:not([data-md-quiet]), .md-code-block[data-md-drawn], .md-code-block[data-md-drawing]`;
let held: { index: number; height: number } | undefined;

const holdHeight = (index: number): void => {
    const element = blockElements()[index];
    if (held?.index !== index) {
        const opening = element !== undefined && !element.classList.contains(`md-block-active`);
        const draws = element?.matches(DRAWS_AT_REST) === true || element?.querySelector(DRAWS_AT_REST) !== null;
        held = opening && draws && element !== undefined ? { index, height: element.getBoundingClientRect().height } : undefined;
    }
    // Set on every pass, not once: a keystroke in the block rebuilds its element, which must keep the room it was given.
    blockElements().forEach((each, at) => {
        if (!(each instanceof HTMLElement)) {
            return;
        }
        // The attribute is what the stylesheet centres the source by: a keystroke rebuilds the element without what
        // made it a picture (`data-md-drawn`), and the source must not jump to the top of its room when it does.
        if (held !== undefined && at === held.index) {
            each.style.setProperty(`--md-rest-height`, `${held.height}px`);
            each.dataset[`mdHeld`] = ``;
        } else {
            each.style.removeProperty(`--md-rest-height`);
            delete each.dataset[`mdHeld`];
        }
    });
};

const markActive = (): void => {
    const index = activeIndex();
    holdHeight(index);
    blockElements().forEach((element, at) => element.classList.toggle(`md-block-active`, at === index));
    drawDiagrams();
};

// After a rebuild: what each new block draws at rest, and the alignment a container around it gives it.
const decorateBlocks = (): void => {
    alignBlocks();
    drawVersion.value += 1;
    titleLinks();
};

// A block's span, split into the part that is drawn and the blank lines that follow it (which are not).
const partsOf = (block: string): { body: string; gap: string } => {
    const gap = /\n*$/u.exec(block)?.[0] ?? ``;
    return { body: block.slice(0, block.length - gap.length), gap };
};

// Markdown has no block for "nothing", so a document with nothing in it would draw no children at all: a
// `contenteditable` with nowhere to click, nothing to focus and no line to put a caret in. It gets one blank
// paragraph instead, and blank lines alone count as nothing, so `text()` reads back as empty as the file is.
const EMPTY = [{ body: ``, gap: `` }];
const nothingIn = (parts: readonly { body: string; gap: string }[]): boolean => parts.every((part) => part.body === ``);

// Draws the whole document: one element per block, in order.
const layout = (parts: readonly { body: string; gap: string }[]): void => {
    const root = host.value;
    if (root === undefined) {
        return;
    }
    root.replaceChildren();
    built = (nothingIn(parts) ? EMPTY : parts).map((part) => {
        // An empty block is a blank line, not a construct: `buildBlockElement` would draw it as verbatim source.
        const element = part.body === `` ? document.createElement(`p`) : buildBlockElement(part.body);
        root.appendChild(element);
        return { body: part.body, gap: part.gap, element };
    });
    decorateBlocks();
};

const render = (next: string): void => {
    const { blocks, defs } = splitMarkdownBlocks(next);
    definitions = defs;
    layout(blocks.map((block) => partsOf(next.slice(block.start, block.end))));
};

// `contenteditable=true`, not `plaintext-only`: Chromium forces `white-space:pre-wrap` on plaintext-only below the
// cascade, rendering this document's structural newlines as visible blank lines.
// Rebuilds only the blocks whose text actually changed: the DOM's text is already right, only its markup is stale, so a
// long file's typing cost is one paragraph, not the whole document.
const sync = (): void => {
    if (host.value === undefined || composing) {
        return;
    }
    const current = text();
    const { blocks, defs } = splitMarkdownBlocks(current);
    definitions = defs;
    const wanted = blocks.map((block) => partsOf(current.slice(block.start, block.end)));
    const offset = caretOffset();
    const elements = blockElements();
    // An empty block (the caret's transient line) is left alone; re-splitting would find one fewer block and rebuild it
    // away. It is the caret's line only while the DOM still matches the model: fewer elements than that means the
    // browser deleted some of its own, and what it leaves behind (a hollowed-out heading, after select-all-delete) is
    // markup the document no longer contains.
    const pending = elements.length === built.length && elements.some((element) => blockBody(element) === ``);
    syncing = true;
    try {
        if (wanted.length === 0) {
            // Nothing left in the document at all: the blank line it gets typed back into, in place of whatever the
            // browser's own delete left standing (Ctrl-A Backspace empties a heading's element without removing it).
            layout(wanted);
        } else if (wanted.length !== built.length && pending) {
            // Nothing to do: the extra element is the empty line, and it is not the document's business.
        } else if (wanted.length !== built.length || elements.length !== built.length) {
            // A structural edit (blank line, blocks joined, a delete the browser performed itself): counts no longer
            // line up, so the cheapest fix is relaying out.
            layout(wanted);
        } else {
            wanted.forEach((part, index) => {
                const previous = built[index];
                if (previous === undefined) {
                    return;
                }
                if (previous.body !== part.body) {
                    const element = buildBlockElement(part.body);
                    previous.element.replaceWith(element);
                    built[index] = { body: part.body, gap: part.gap, element };
                    return;
                }
                built[index] = { body: previous.body, gap: part.gap, element: previous.element };
            });
        }
    } finally {
        syncing = false;
    }
    decorateBlocks();
    if (offset !== undefined) {
        putCaret(offset);
    }
    markActive();
};

// A code block's colours arrive after it is drawn (Shiki loads and highlights off the render path), and this
// surface builds its DOM imperatively, so there is no computed for a landing highlight to invalidate. Only blocks
// that gain something are rebuilt: a document with more code blocks than the highlighter's cache holds would
// otherwise re-schedule itself on every batch it triggers.
const recolour = (): void => {
    if (host.value === undefined || composing) {
        return;
    }
    const offset = caretOffset();
    let redrawn = false;
    syncing = true;
    try {
        built.forEach((part, index) => {
            const code = part.element.classList.contains(`md-code-block`) || part.element.dataset[`mdHasCode`] !== undefined;
            if (!code || part.element.dataset[`mdColoured`] !== undefined) {
                return;
            }
            const element = buildBlockElement(part.body);
            if (element.dataset[`mdColoured`] === undefined) {
                return;
            }
            part.element.replaceWith(element);
            built[index] = { body: part.body, gap: part.gap, element };
            redrawn = true;
        });
    } finally {
        syncing = false;
    }
    if (!redrawn) {
        return;
    }
    decorateBlocks();
    if (offset !== undefined) {
        putCaret(offset);
    }
    markActive();
};

watch(highlightVersion, recolour);

// Own undo stack: rebuilding a block is a DOM write, which drops the browser's native stack immediately.
const history = createMarkdownHistory();

// Records document state after each edit, once settled, so the caret recorded is the one to return to.
const remember = (kind: EditKind): void => history.record({ text: text(), caret: caretOffset() ?? 0 }, kind, Date.now());

/** Put `next` on screen, tell the world, and restore the selection the edit asks for. */
const apply = (edit: TextEdit, kind: EditKind = `structural`): void => {
    render(edit.text);
    emit(`change`, edit.text);
    putSelection(edit.start, edit.end);
    markActive();
    remember(kind);
};

// An edit's kind from the browser; insertions/deletions coalesce into runs, everything else its own step.
const kindOf = (inputType: string): EditKind =>
    inputType.startsWith(`insert`) ? `typing` : inputType.startsWith(`delete`) ? `deleting` : `structural`;

// After any edit: read the text back, reparse changed blocks, record the step. One path for keystroke or IME.
const commitInput = (kind: EditKind): void => {
    emit(`change`, text());
    sync();
    remember(kind);
};

const onInput = (event: Event): void => {
    if (composing) {
        return;
    }
    commitInput(kindOf(event instanceof InputEvent ? event.inputType : ``));
};

// IME mid-word: reparsing now would rewrite text under the candidate list; nothing happens until committed.
const onCompositionStart = (): void => {
    composing = true;
};

const onCompositionEnd = (): void => {
    composing = false;
    // A committed composition is a word arriving: typing, so it coalesces with the run around it.
    commitInput(`typing`);
};

// Splices into the source and re-renders, not the DOM, so it takes the same re-split path as every edit.
const insertAtCaret = (insert: string): void => {
    // Over the selection, not just the caret: replaces selected words, as the browser would have if left alone.
    const at = selectionRange();
    if (at === undefined) {
        return;
    }
    const current = text();
    const next = current.slice(0, at.start) + insert + current.slice(at.end);
    apply({ text: next, start: at.start + insert.length, end: at.start + insert.length });
};

// Enter at a paragraph's end needs a caret-only line markdown can't represent as a block, so an empty element is added
// to the DOM but not the document, left alone until typed into. Mid-block Enter just splits the paragraph in two.
/** The caret at the very start of an element, for a block that has no source offset to aim at yet. */
const caretInto = (element: HTMLElement): void => {
    const range = document.createRange();
    range.setStart(element, 0);
    range.collapse(true);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
};

// Widens a block's trailing gap to a blank line, so a transient paragraph after it starts a real paragraph instead of a
// CommonMark lazy continuation onto the item above.
const separate = (index: number): void => {
    const above = built[index];
    if (above !== undefined && !above.gap.includes(`\n\n`)) {
        built[index] = { ...above, gap: `\n\n` };
    }
};

const startBlock = (): void => {
    const root = host.value;
    const index = activeIndex();
    const element = blockElements()[index];
    const offset = caretOffset();
    if (root === undefined || element === undefined || offset === undefined) {
        return;
    }
    const start = blockStarts()[index] ?? 0;
    const length = blockBody(element).length;
    if (offset > start && offset < start + length) {
        insertAtCaret(`\n\n`);
        return;
    }
    const at = offset === start ? index : index + 1;
    separate(at - 1);
    const blank = document.createElement(`p`);
    root.insertBefore(blank, root.children[at] ?? null);
    built.splice(at, 0, { body: ``, gap: `\n\n`, element: blank });
    caretInto(blank);
    emit(`change`, text());
    alignBlocks();
    markActive();
    remember(`structural`);
};

// Restores history by re-laying out the document: an undo can cross blocks, so a partial patch could disagree.
const travel = (state: { text: string; caret: number } | undefined): boolean => {
    if (state === undefined) {
        return false;
    }
    render(state.text);
    emit(`change`, state.text);
    putCaret(state.caret);
    markActive();
    return true;
};

// Applies a formatting shortcut to the selection; returns false with no selection, so the caller lets the browser
// handle the key.
const format = (edit: (text: string, start: number, end: number) => TextEdit): boolean => {
    const at = selectionRange();
    if (at === undefined) {
        return false;
    }
    apply(edit(text(), at.start, at.end));
    return true;
};

// Ctrl+B/I/K write the markdown characters directly (asterisks, a link), not the browser's own `formatBold`: a `<b>`
// means nothing here and would vanish on rebuild.
const onFormatKey = (event: KeyboardEvent, key: string): boolean => {
    if (event.altKey || (key !== `b` && key !== `i` && key !== `k`)) {
        return false;
    }
    if (key === `k` ? format(insertLink) : format((body, start, end) => toggleWrap(body, start, end, key === `b` ? `**` : `*`))) {
        event.preventDefault();
    }
    return true;
};

// Save, undo/redo, and formatting keys under the primary modifier alone (⌃ on a Mac is the field's: ⌃B back a character,
// ⌃K kill the line, ⌃Y yank), split out of `onKeydown`. Each returns whether it claimed the key.
const onChordKey = (event: KeyboardEvent, key: string): boolean => {
    if (key === `s`) {
        event.preventDefault();
        emit(`save`, text());
        return true;
    }

    // Both redo spellings are bound: Ctrl+Shift+Z everywhere, plus Ctrl+Y from a generation of Windows editors.
    if (key === `z` && !event.shiftKey) {
        event.preventDefault();
        travel(history.undo());
        return true;
    }
    if ((key === `z` && event.shiftKey) || key === `y`) {
        event.preventDefault();
        travel(history.redo());
        return true;
    }

    return onFormatKey(event, key);
};

// Shift+Enter writes markdown's trailing-space line break; at a block's end that has nothing to break into, so it
// starts a new block instead of writing whitespace that would just collapse away.
const softBreak = (): void => {
    const at = selectionRange();
    const index = activeIndex();
    const element = blockElements()[index];
    const endOfBlock = at === undefined || element === undefined || at.end === (blockStarts()[index] ?? 0) + blockBody(element).length;
    if (endOfBlock) {
        startBlock();
    } else {
        insertAtCaret(`  \n`);
    }
};

// Enter starts a new block (a blank line), since a single newline in markdown is just a space and would type invisibly.
// On a list it opens the next item instead (`continueList`).
// Tab indents a list only; everywhere else it must stay the keyboard's way out of the document.
const onTabKey = (event: KeyboardEvent): void => {
    const at = selectionRange();
    if (at !== undefined && onListLine(text(), at.start)) {
        event.preventDefault();
        apply((event.shiftKey ? outdentLines : indentLines)(text(), at.start, at.end));
    }
};

// Whether a source offset is inside code the caret's block holds (a fence's lines, raw HTML), short of the block's very
// end: Enter there breaks a line of code, and at the end it still starts the paragraph after the block.
const CODE = `.md-code-block, .md-src-verbatim`;
const insideCode = (offset: number): boolean => {
    const index = activeIndex();
    const element = blockElements()[index];
    const start = blockStarts()[index];
    if (element === undefined || start === undefined || !(element.matches(CODE) || element.querySelector(CODE) !== null)) {
        return false;
    }
    return offset > start && offset < start + blockBody(element).length;
};

const onEnterKey = (event: KeyboardEvent): void => {
    event.preventDefault();
    if (event.shiftKey) {
        softBreak();
        return;
    }
    const at = selectionRange();
    if (at !== undefined && insideCode(at.end)) {
        apply(newlineInCode(text(), at.start, at.end), `typing`);
        return;
    }
    const continued = at?.start === at?.end && at !== undefined ? continueList(text(), at.start) : undefined;
    if (continued === undefined) {
        startBlock();
        return;
    }
    apply(continued.edit);
    // Leaving a list removes the marker; the caret needs a non-item line to land on, which `startBlock` provides.
    if (continued.ended) {
        startBlock();
    }
};

const onStructureKey = (event: KeyboardEvent): boolean => {
    if (event.altKey) {
        return false;
    }
    if (event.key === `Tab`) {
        onTabKey(event);
        return true;
    }
    if (event.key === `Enter`) {
        onEnterKey(event);
        return true;
    }
    return false;
};

// Which gap a boundary delete closes: Backspace at a block's start closes the gap above, Delete at its end closes the
// one below.
const seamAt = (key: string): number | undefined => {
    const index = activeIndex();
    const element = blockElements()[index];
    if (element === undefined) {
        return undefined;
    }
    const starts = blockStarts();
    const start = starts[index] ?? 0;
    const offset = caretOffset();
    const seam = key === `Backspace` ? (offset === start ? index - 1 : -1) : offset === start + blockBody(element).length ? index : -1;
    return seam >= 0 && seam < starts.length - 1 ? seam : undefined;
};

/** The document with the gap after block `seam` taken out, and the caret at the join. */
const joinAt = (seam: number): TextEdit => {
    const gap = (built[seam]?.gap ?? `\n\n`).length;
    const element = blockElements()[seam];
    const cut = (blockStarts()[seam] ?? 0) + (element === undefined ? 0 : blockBody(element).length);
    const current = text();
    return { text: current.slice(0, cut) + current.slice(cut + gap), start: cut, end: cut };
};

// Joins two blocks by editing the source directly: the gap between them isn't in the DOM, so an unhandled Backspace
// there would silently eat the wrong character instead.
const onJoinKey = (event: KeyboardEvent): void => {
    const deleting = event.key === `Backspace` || event.key === `Delete`;
    if (!deleting || event.altKey || window.getSelection()?.isCollapsed === false) {
        return;
    }
    const seam = seamAt(event.key);
    if (seam !== undefined) {
        event.preventDefault();
        apply(joinAt(seam));
    }
};

const onKeydown = (event: KeyboardEvent): void => {
    // An IME is mid-word. Every key below would act on text the user has not committed yet.
    if (composing) {
        return;
    }
    if (primaryHeld(event)) {
        onChordKey(event, event.key.toLowerCase());
        return;
    }
    if (!onStructureKey(event)) {
        onJoinKey(event);
    }
};

// Selection moves without an edit (click, arrow key); listened for on the document, the only place this event fires.
const onSelectionChange = (): void => {
    if (!syncing) {
        markActive();
    }
};

const makeEditable = (root: HTMLElement): void => {
    root.setAttribute(`contenteditable`, `true`);
    // Set here, not the template: what this element is to a screen reader belongs with the editable-making line.
    root.setAttribute(`spellcheck`, `true`);
    root.setAttribute(`role`, `textbox`);
    root.setAttribute(`aria-multiline`, `true`);
};

// Paste is the text and only the text: a document's formatting lives in its markdown, so pasted styling is not a claim
// this file can make.
const onPaste = (event: ClipboardEvent): void => {
    event.preventDefault();
    insertAtCaret(event.clipboardData?.getData(`text/plain`) ?? ``);
};

const onDrop = (event: DragEvent): void => {
    event.preventDefault();
    insertAtCaret(event.dataTransfer?.getData(`text/plain`) ?? ``);
};

// Refuses `formatBold`-style commands (a `<b>` this file can't hold) from a context menu or touch bar, and
// `historyUndo`/`historyRedo`, which would restore DOM this surface's own rebuilds already invalidated.
const onBeforeInput = (event: InputEvent): void => {
    if (event.inputType.startsWith(`format`)) {
        event.preventDefault();
        return;
    }
    if (event.inputType === `historyUndo` || event.inputType === `historyRedo`) {
        event.preventDefault();
        travel(event.inputType === `historyUndo` ? history.undo() : history.redo());
    }
};

onMounted(() => {
    if (host.value !== undefined) {
        makeEditable(host.value);
    }
    render(source);
    document.addEventListener(`selectionchange`, onSelectionChange);
    markActive();
    history.reset({ text: source, caret: 0 });
});

// A new document replaces the screen; the surface's own edits are ignored there, unchanged; history resets too.
watch(
    () => source,
    (next) => {
        if (next !== text()) {
            render(next);
            history.reset({ text: next, caret: 0 });
        }
    },
);

onBeforeUnmount(() => document.removeEventListener(`selectionchange`, onSelectionChange));

// What a stretch of the source is drawn as: its block, and its own text where the block draws it. Asked of a document
// nobody is in yet (a search landing), so it moves neither the caret nor the focus.
const placeOf = (start: number, end: number): { readonly block: HTMLElement; readonly range: Range } | undefined => {
    const from = domPointAt(start);
    const to = domPointAt(end);
    const block = from === undefined ? undefined : blockElements().find((element) => element.contains(from.node));
    if (from === undefined || to === undefined || !(block instanceof HTMLElement)) {
        return undefined;
    }
    const range = document.createRange();
    range.setStart(from.node, from.offset);
    range.setEnd(to.node, to.offset);
    return { block, range };
};

// Focuses the editor; given viewport coordinates (from clicking a reading view), places the caret at that point.
const focus = (point?: { readonly x: number; readonly y: number }): void => {
    const root = host.value;
    if (root === undefined) {
        return;
    }
    root.focus(point === undefined ? undefined : { preventScroll: true });
    if (point === undefined) {
        return;
    }
    const doc = root.ownerDocument as Document & {
        caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
        caretRangeFromPoint?: (x: number, y: number) => Range | null;
    };
    let node: Node | undefined;
    let offset = 0;
    const pos = doc.caretPositionFromPoint?.(point.x, point.y);
    if (pos !== null && pos !== undefined) {
        node = pos.offsetNode;
        offset = pos.offset;
    } else {
        const range = doc.caretRangeFromPoint?.(point.x, point.y);
        if (range !== null && range !== undefined) {
            node = range.startContainer;
            offset = range.startOffset;
        }
    }
    if (node === undefined || !root.contains(node)) {
        return;
    }
    const sourceAt = sourceOffsetOf(node, offset);
    if (sourceAt !== undefined) {
        putCaret(sourceAt);
        markActive();
    }
};

defineExpose({ text, placeOf, focus });
</script>

<template>
    <!-- The caller supplies the prose measure so both halves align. -->
    <!-- Ghost text for a document with nothing in it, drawn by the editing skin off this attribute; a blank line alone looks like a pane that failed to load. -->
    <div
        ref="host"
        class="md-prose md-editing"
        :aria-label="t(`ui.markdownDocumentSurface.document`)"
        :data-placeholder="placeholder === `` ? undefined : placeholder"
        @input="onInput"
        @beforeinput="onBeforeInput"
        @keydown="onKeydown"
        @mousedown="onFigurePress"
        @click="onRenderedClick"
        @paste="onPaste"
        @drop="onDrop"
        @compositionstart="onCompositionStart"
        @compositionend="onCompositionEnd"
    ></div>
</template>
