import { type Capture, outsideBand, round } from "./imprintCapture.js";
import type { ImprintBlock, ImprintNode, ImprintText } from "./imprintModel.js";

// Words, as bars: how many lines they filled, how long each was, how far in it starts, and how narrow the whole could be.

// A text bar is a little thinner than the type it stands for, as SkeletonRows' are.
const BAR_OF_FONT = 0.8;
const MIN_BAR = 6;
const CLOSING_WIDTH = 6;
const MAX_BAR = 24;
export const FALLBACK_FONT = 14;

interface Line {
    readonly top: number;
    readonly bottom: number;
    left: number;
    right: number;
}

/** A run of words: the text nodes with no element between them, which the page lays out as one. */
export type Words = readonly [Text, ...Text[]];

// Text whose spaces and breaks are drawn as typed: code, a log.
const preserved = (style: CSSStyleDeclaration): boolean => /pre|break-spaces/.test(style.whiteSpace);

// The lines a run of words filled: its client rects, joined where several share a line (a bidi run, an inline break). A
// break in text drawn as typed is a rect of no width, and alone on its line it is a blank line of it.
const linesOf = (capture: Capture, words: Words, blanks: boolean): Line[] => {
    capture.range.setStartBefore(words[0]);
    capture.range.setEndAfter(words.at(-1) ?? words[0]);
    const lines: Line[] = [];
    for (const rect of capture.range.getClientRects()) {
        const last = lines.at(-1);
        if (rect.width < 0.5 && !blanks) {
            continue;
        }
        if (last !== undefined && Math.abs(rect.top - last.top) < rect.height / 2) {
            last.left = Math.min(last.left, rect.left);
            last.right = Math.max(last.right, rect.right);
        } else {
            lines.push({ top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right });
        }
    }
    return lines;
};

const MIN_SPACE = 0.5;
const widthOf = (capture: Capture, node: Text, from: number, to: number): number => {
    if (from >= to) {
        return 0;
    }
    capture.range.setStart(node, from);
    capture.range.setEnd(node, to);
    // From end to end, not added up: letters on a line that ends in an ellipsis are listed twice.
    const rects = [...capture.range.getClientRects()].filter(({ width }) => width > 0);
    return rects.length === 0 ? 0 : Math.max(...rects.map(({ right }) => right)) - Math.min(...rects.map(({ left }) => left));
};

// The spaces that part the words from what stands beside them on their line, as wide as each was drawn: none at the start
// of a line, where a browser draws none.
const spacesOf = (capture: Capture, words: Words, style: CSSStyleDeclaration): readonly [before: number, after: number] => {
    if (preserved(style)) {
        return [0, 0];
    }
    const [first, last] = [words[0], words.at(-1) ?? words[0]];
    return [
        widthOf(capture, first, 0, /^[ \t\n]+(?=[^ \t\n])/.exec(first.data)?.[0].length ?? 0),
        widthOf(capture, last, last.length - (/(?<=[^ \t\n])[ \t\n]+$/.exec(last.data)?.[0].length ?? 0), last.length),
    ];
};

export const barOf = (fontSize: number): number => round(Math.min(MAX_BAR, Math.max(MIN_BAR, fontSize * BAR_OF_FONT)));

// What a line cannot break inside: a word up to a dash, a question mark or an ellipsis in it, and one character of a script
// written without spaces (as Chromium breaks them, tried 2026-12-23; a slash or a dot is no such place).
const UNBROKEN =
    /[\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}]|[^ \t\n\r\f\u200B\-–—?…\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}]*[-–—?…]+|[^ \t\n\r\f\u200B\-–—?…\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}]+/gu;

// How narrow the words could be pressed: the piece of them with the most letters, measured where it stands. Until
// 2026-12-23 it was that piece's share of the letters, and a table's columns and a tight row on a phone, whose widths are
// made of exactly this, came back up to 24px off. None where the words never break.
const pressed = (capture: Capture, words: Words, style: CSSStyleDeclaration): number | undefined => {
    if (/nowrap|^pre$/.test(style.whiteSpace) || style.textWrapMode === `nowrap`) {
        return undefined;
    }
    if (style.wordBreak === `break-all` || style.overflowWrap === `anywhere`) {
        return 0;
    }
    let longest: { readonly node: Text; readonly from: number; readonly length: number } | undefined;
    for (const node of words) {
        for (const { 0: piece, index } of node.data.matchAll(UNBROKEN)) {
            if (piece.length > (longest?.length ?? 0)) {
                longest = { node, from: index, length: piece.length };
            }
        }
    }
    if (longest === undefined) {
        return undefined;
    }
    capture.range.setStart(longest.node, longest.from);
    capture.range.setEnd(longest.node, longest.from + longest.length);
    // Broken in two after all, it is as wide as its halves.
    return round([...capture.range.getClientRects()].reduce((sum, rect) => sum + rect.width, 0) / capture.scale);
};

// Each line's leading spaces, by their share of its letters, which in type of one width is their width. Only while the
// lines drawn are the lines typed: a line that wrapped has no indentation of its own to read.
const indentsOf = (words: Words, lines: readonly Line[], width: (line: Line) => number): readonly number[] | undefined => {
    const typed = words
        .map((node) => node.data)
        .join(``)
        .replace(/\n$/, ``)
        .split(`\n`);
    if (typed.length !== lines.length || !typed.some((line) => /^\s+\S/.test(line))) {
        return undefined;
    }
    return lines.map((line, index) => {
        const letters = typed[index] ?? ``;
        return letters.length === 0 ? 0 : Math.round((width(line) * (letters.length - letters.trimStart().length) * 10) / letters.length) / 10;
    });
};

// No-break spaces before the first letter, which any text draws as typed: a code editor writes a line's indentation in them.
const heldIn = (capture: Capture, words: Words, lines: readonly Line[]): readonly number[] | undefined => {
    const [held = ``] = /^\u00A0+(?=[^\s])/.exec(words[0].data) ?? [];
    const wide = Math.round((widthOf(capture, words[0], 0, held.length) * 10) / capture.scale) / 10;
    return wide === 0 ? undefined : lines.map((_, index) => (index === 0 ? wide : 0));
};

// Whether the words are the first thing in their box, or a box of their own (in a flex row or a grid each run of them is).
const opens = (words: Words, style: CSSStyleDeclaration): boolean => {
    if (/flex|grid/.test(style.display)) {
        return true;
    }
    for (let before = words[0].previousSibling; before !== null; before = before.previousSibling) {
        if (before instanceof Element || (before instanceof Text && /\S/.test(before.data))) {
            return false;
        }
    }
    return true;
};

// A comma or a full stop that closed the line of the thing before it, with the rest of its words on the next: no line may
// part the two, and one may part any two bars, so it is drawn as nothing rather than alone on a line of its own.
const closes = (words: Words, first: number, more: boolean): boolean =>
    more && first <= CLOSING_WIDTH && words[0].previousSibling instanceof Element && /^[^\s\p{L}\p{N}]/u.test(words[0].data);

// One bar per line the words filled inside the band, as tall as their type makes it.
const textOf = (capture: Capture, words: Words, style: CSSStyleDeclaration, [before, after]: readonly [number, number]): ImprintText | undefined => {
    const typed = preserved(style);
    const lines = linesOf(capture, words, typed);
    const [opening, closing] = [lines[0], lines.at(-1)];
    if (opening !== undefined && closing !== undefined) {
        opening.left += before;
        closing.right -= after;
    }
    const width = (line: Line): number => (line.right - line.left) / capture.scale;
    const drawn = lines.map((line, index) => ({ line, index })).filter(({ line }) => !outsideBand(capture, line.top, line.bottom));
    const widths = drawn.map(({ line }) => round(width(line)));
    if (widths.every((entry) => entry === 0)) {
        return undefined;
    }
    if (closes(words, widths[0] ?? 0, lines.length > 1)) {
        widths[0] = 0;
    }
    const text: ImprintText = { h: barOf(Number.parseFloat(style.fontSize) || FALLBACK_FONT), w: widths };
    const indents = typed ? indentsOf(words, lines, width) : heldIn(capture, words, lines);
    if (indents !== undefined) {
        text.d = drawn.map(({ index }) => indents[index] ?? 0);
        text.w = widths.map((entry, at) => Math.max(0, round(entry - (text.d?.[at] ?? 0))));
    }
    const run = lines.reduce((sum, line) => sum + width(line), 0);
    const narrowest = pressed(capture, words, style);
    if (narrowest !== undefined && narrowest < Math.max(...widths)) {
        text.m = narrowest;
    }
    if (lines.length > 1 && style.display !== `inline` && opens(words, style)) {
        text.f = Math.ceil(run);
    }
    return text;
};

// Spaces that take room of their own: a code line's indentation, in a span by itself. As wide as they stood, unless they
// broke the line, which a space in the same kind of text does not do for them.
const gapOf = (capture: Capture, words: Words, style: CSSStyleDeclaration): ImprintBlock | undefined => {
    if (!preserved(style) && !words.some((node) => node.data.includes(`\u00A0`))) {
        return undefined;
    }
    const [line, ...more] = linesOf(capture, words, false);
    return line === undefined || more.length > 0 ? undefined : { b: [round((line.right - line.left) / capture.scale), 1], i: 1, g: 1 };
};

// What a run of words becomes: whitespace a space (`0`) or the gap it left, anything else its bars, with a space each side
// that had one, or the bars either side of it touch. An empty text node is where Vue marks a fragment's ends, and says
// nothing.
export const wordsOf = (capture: Capture, words: Words, style: CSSStyleDeclaration): readonly ImprintNode[] => {
    const said = words.some((node) => /\S/.test(node.data));
    if (!said) {
        return words.some((node) => node.data !== ``) ? [gapOf(capture, words, style) ?? 0] : [];
    }
    capture.nodes += 1;
    const spaces = spacesOf(capture, words, style);
    const text = textOf(capture, words, style, spaces);
    if (text === undefined) {
        return [];
    }
    capture.traced?.(text, words[0]);
    return [...(spaces[0] > MIN_SPACE ? [0 as const] : []), text, ...(spaces[1] > MIN_SPACE ? [0 as const] : [])];
};

// A parent's children as the page lays them out: its elements, and between them each run of words as one, whatever
// markers and comments a framework left inside it. Two runs where the page had one were two items of a flex row, a gap
// apart.
export const laidOut = (parent: Element): (Element | Words)[] => {
    const parts: (Element | [Text, ...Text[]])[] = [];
    for (const node of parent.childNodes) {
        const last = parts.at(-1);
        if (node instanceof Element) {
            parts.push(node);
        } else if (node instanceof Text) {
            if (Array.isArray(last)) {
                last.push(node);
            } else {
                parts.push([node]);
            }
        }
    }
    return parts;
};
