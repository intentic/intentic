import { withoutLocalScheme } from "@intentic/sandbox-contract/text/files/file-mentions";
import DOMPurify from "dompurify";
import { Marked } from "marked";
import { computed, type ComputedRef } from "vue";
import { type CodeBlock, codeBlockHtml, escapeHtml } from "./code.js";
import { type Figure, splitFigureSegments } from "./figures.js";
import { frontmatterHtml, splitFrontmatter } from "./frontmatter.js";
import { refineTables } from "./tables.js";

// Renders untrusted markdown (workspace files, chat output, memory notes) to sanitized HTML for v-html, which does
// not sanitize on its own. The one markdown engine in the product; surface-specific behavior goes through a
// `decorate` hook, not a fork.

// Code blocks are collected out of band into an index-only placeholder. `collected` is module state, not per-call:
// `marked.parse` is synchronous, so it fills and drains within one call. Left unguarded since a replay could only
// re-render the turn's own code block.
let collected: CodeBlock[] = [];
const marked = new Marked({
    // A link agents write with a scheme of the container (`file:///work/a.md`, `sandbox:/work/a.md`) names a file there.
    // Taken off before sanitizing, which drops the address of any scheme it does not know; the decorator links the path.
    walkTokens: (token) => {
        if (token.type === `link` || token.type === `image`) {
            token.href = withoutLocalScheme(token.href);
        }
    },
    renderer: {
        code({ text, lang }) {
            collected.push({ code: text, lang: lang ?? `` });
            return `<pre data-md-code="${collected.length - 1}"></pre>`;
        },
    },
});
const CODE_PLACEHOLDER = /<pre data-md-code="(\d+)"><\/pre>/g;

// A top-level token: only `type` and `raw` are exposed, for callers (blocks.ts) that need where a block sits in
// the source, not its parsed shape.
export interface MarkdownToken {
    readonly type: string;
    readonly raw: string;
    // Child tokens, if any; their `raw`s concatenate to the parent's, so a caller can find the parent's own markers by
    // subtraction.
    readonly tokens?: readonly MarkdownToken[];
    /** A link's or a picture's target. */
    readonly href?: string;
    /** A list's items. */
    readonly items?: readonly MarkdownToken[];
    /** A table's header cells and body rows, for a caller that asks what a table holds rather than where it sits. */
    readonly header?: readonly MarkdownCell[];
    readonly rows?: readonly (readonly MarkdownCell[])[];
}

/** One table cell: its inline tokens. */
export interface MarkdownCell {
    readonly tokens: readonly MarkdownToken[];
}

// Returns undefined rather than throwing: a lexer edge case should only cost the feature built on this, not the
// render that already worked.
// A space typed at the end of a line arrives as U+00A0 until the next character does: that is how a browser keeps a
// trailing space visible in an editable element. marked trims it off a list's or a heading's end (`trimEnd` counts it
// as white space) but does not read it as a blank line either, so for one keystroke it would be a block of its own and
// the block being typed in would split, render and re-form under the caret. Lexed as the plain space it stands for;
// one character for one, so every `raw` still measures the source. Every run is matched and the line end checked after
// it, since `/\u00a0+(?=\r?\n|$)/` would rescan a long run that ends mid-line from each of its characters.
const NBSP_RUN = /\u00a0+/gu;
const endsLine = (source: string, at: number): boolean =>
    at === source.length || source[at] === "\n" || (source[at] === "\r" && source[at + 1] === "\n");

/** The source as the block lexer reads it (see NBSP_RUN): what the tokens' `raw`s reassemble into. */
export const lexedSource = (source: string): string =>
    source.replace(NBSP_RUN, (run: string, at: number) => (endsLine(source, at + run.length) ? " ".repeat(run.length) : run));

export const lexBlocks = (source: string): readonly MarkdownToken[] | undefined => {
    try {
        return marked.lexer(lexedSource(source));
    } catch {
        return undefined;
    }
};

// Inline tokens for one line, used by the surface that edits markdown as source and must tell markup from words.
// Lossless; guarded like `lexBlocks`.
export const lexInline = (source: string): readonly MarkdownToken[] | undefined => {
    try {
        return marked.Lexer.lexInline(source);
    } catch {
        return undefined;
    }
};

// Runs on the sanitized DOM before serializing, so app-specific rewrites (file-mention links) never re-admit markup
// from the source; a decorator may only author its own.
export type MarkdownDecorator = (fragment: DocumentFragment) => void;

// One prose run's sanitized HTML plus the code blocks its placeholders stand for; kept apart from substitution so
// a settled prefix parses once and still picks up later highlighting.
interface MarkdownParts {
    readonly html: string;
    readonly blocks: readonly CodeBlock[];
}

// Parse count since load, kept proportional to a message's block count rather than its frame count by the
// streaming split; renderMarkdown.test.ts asserts this. Exported only for that test.
let parses = 0;
export const markdownParseCount = (): number => parses;

// Elements that count as visible content on their own; anything else with no text renders as nothing (see
// `vanished`).
const SELF_SHOWING = `img, hr, svg, video, audio, canvas, input`;

// True when text went in but nothing visible came out (no text, code block, or self-showing element); a bare "4."
// parses as an empty list item. Caller then falls back to the escaped source.
const vanished = (holder: HTMLElement, text: string): boolean =>
    collected.length === 0 && text.trim() !== `` && (holder.textContent ?? ``).trim() === `` && holder.querySelector(SELF_SHOWING) === null;

// Never throws: a chat bubble re-runs this on every streamed delta, so any failure falls back to the escaped raw
// text. Sanitizes to a DOM fragment, not a string, so a decorator can rewrite it without a second parse.
// `leading` says this text starts the document, the only place metadata can open one; everywhere else `---` is a rule.
const parseParts = (text: string, decorate: MarkdownDecorator | undefined, leading: boolean): MarkdownParts => {
    parses += 1;
    collected = [];
    try {
        const matter = leading ? splitFrontmatter(text) : undefined;
        const body = matter?.rest ?? text;
        // Prepended before sanitizing, not after: the header is built from escaped text and still answers to DOMPurify.
        const source = (matter === undefined ? `` : frontmatterHtml(matter.matter)) + marked.parse(body, { async: false });
        const fragment = DOMPurify.sanitize(source, { RETURN_DOM_FRAGMENT: true });
        // DOMPurify answers null where it left no document at all: nothing visible came out.
        if (fragment === null) {
            return { html: escapeHtml(text), blocks: [] };
        }
        refineTables(fragment);
        decorate?.(fragment);
        const holder = document.createElement(`div`);
        holder.append(fragment);
        // Measured against the prose alone; metadata that renders as nothing must not cost the document its parse.
        return vanished(holder, body) ? { html: escapeHtml(text), blocks: [] } : { html: holder.innerHTML, blocks: collected };
    } catch {
        return { html: escapeHtml(text), blocks: [] };
    }
};

// Swaps each placeholder for its real markup. Runs on every render, not cached with the parse, so a block picks up
// highlighting once it settles. `above` is how many code blocks of the same prose come before this run of it, for the
// cap on how many are coloured (code.ts).
const substitute = (parts: MarkdownParts, colour: boolean, above = 0): string =>
    parts.blocks.length === 0
        ? parts.html
        : parts.html.replace(CODE_PLACEHOLDER, (match, index: string) => {
              const at = Number(index);
              const block = parts.blocks[at];
              return block === undefined ? match : codeBlockHtml(block, above + at, colour);
          });

const asText = (source: string): string => (typeof source === `string` ? source : String(source ?? ``));

// Renders one prose run to an HTML string. The document-level API is built from this and is the only shape a
// figure fits in.
export const renderMarkdown = (source: string, decorate?: MarkdownDecorator): string => substitute(parseParts(asText(source), decorate, true), true);

// Documents render as a list of parts, prose already sanitized to HTML and figures as data, since a figure fence
// cannot sit inside an HTML string. A document without figures is just one part.
export type MarkdownPart = { readonly kind: "html"; readonly html: string } | { readonly kind: "figure"; readonly figure: Figure };

export type RenderedMarkdown = readonly MarkdownPart[];

// The parse, held between renders. Prose keeps its parsed parts rather than finished HTML because substitution
// reruns on every render (see `substitute`).
type ParsedPart = { readonly kind: "prose"; readonly parts: MarkdownParts } | { readonly kind: "figure"; readonly figure: Figure };

// `leading` is the document's own start, which only the first segment can be: a figure ahead of the metadata means
// the document did not open with it.
const parseDocument = (text: string, decorate: MarkdownDecorator | undefined, leading: boolean): readonly ParsedPart[] =>
    splitFigureSegments(text).map((segment, index) =>
        segment.kind === `prose`
            ? { kind: `prose`, parts: parseParts(segment.text, decorate, leading && index === 0) }
            : { kind: `figure`, figure: segment.figure },
    );

// Figures pass through by identity so a streaming diagram is not redrawn, or re-imported, every frame. Empty prose
// runs are dropped rather than rendered as blank wrappers, since surfaces style the first/last block by position.
// `above` counts the code blocks before this stretch of a streamed document, which only its opening prose carries on.
const renderDocument = (document: readonly ParsedPart[], colour: boolean, above = 0): MarkdownPart[] =>
    document.flatMap((part, index): MarkdownPart[] => {
        if (part.kind === `figure`) {
            return [part];
        }
        const html = substitute(part.parts, colour, index === 0 ? above : 0);
        return html === `` ? [] : [{ kind: `html`, html }];
    });

// A whole message parsed and sanitized, its code blocks still placeholders; what a surface holds between renders.
export type ParsedMarkdown = readonly ParsedPart[];

// The expensive half of a whole-message render (marked, DOMPurify, the decorator), which reads nothing reactive about
// highlighting; a surface caches it on its source so a highlight landing or a copy press re-runs only the render below.
export const parseMarkdownParts = (source: string, decorate?: MarkdownDecorator): ParsedMarkdown => parseDocument(asText(source), decorate, true);

// The cheap half: code blocks swapped in, coloured once their highlight has landed, and figures passed through.
export const renderParsedMarkdown = (parsed: ParsedMarkdown): RenderedMarkdown => renderDocument(parsed, true);

// Whole-message render: every code block gets coloured and every closed figure fence gets drawn.
export const renderMarkdownParts = (source: string, decorate?: MarkdownDecorator): RenderedMarkdown =>
    renderParsedMarkdown(parseMarkdownParts(source, decorate));

// Streaming re-render splits the message at the last point provably finished: that prefix returns byte-identical HTML
// from frame to frame, so Vue skips patching it (preserving selection), and only the short tail is re-parsed.

// Opens or closes a code block; inside one, a blank line is content, not a block boundary.
const FENCE = /^ {0,3}(?:```|~~~)/;
// Matches a list item; a boundary is never taken between two of these, since splitting them restarts numbering and
// breaks a loose list.
const LIST_ITEM = /^ {0,3}(?:[-*+]|\d+[.)])\s/;
// 4 spaces or a tab continues the block above; a boundary just before one would cut it in half.
const CONTINUATION = /^(?: {4}|\t)/;

// Last non-blank line ending at `end`, so the boundary check knows what the settled text left off with.
const lineBefore = (text: string, end: number): string => {
    for (let stop = end; stop > 0;) {
        const start = text.lastIndexOf(`\n`, stop - 1) + 1;
        const line = text.slice(start, stop);
        if (line.trim() !== ``) {
            return line;
        }
        stop = start - 1 > 0 ? start - 1 : 0;
        if (start === 0) {
            break;
        }
    }
    return ``;
};

// Index up to which `text` is finished; scanning only from `from` (always a line start outside a fence) keeps the
// walk incremental. A blank line becomes a boundary only once the next line confirms it, so the line currently
// being typed never settles.
export const settledEnd = (text: string, from: number): number => {
    let settled = from;
    let inFence = false;
    let previous = lineBefore(text, from);
    // Index just past a blank line, held until the next non-blank line proves it's safe to cut there.
    let pending: number | undefined;
    let lineStart = from;
    for (let index = from; index <= text.length; index += 1) {
        if (index < text.length && text[index] !== `\n`) {
            continue;
        }
        const line = text.slice(lineStart, index);
        lineStart = index + 1;
        if (FENCE.test(line)) {
            // A fence line always starts a new block, so a pending boundary in front of it is safe to take; only an
            // opening
            // fence can have one pending here.
            if (pending !== undefined) {
                settled = pending;
                pending = undefined;
            }
            inFence = !inFence;
            previous = line;
            continue;
        }
        if (inFence) {
            continue;
        }
        if (line.trim() === ``) {
            pending ??= lineStart;
            continue;
        }
        if (pending !== undefined && !CONTINUATION.test(line) && !(LIST_ITEM.test(line) && LIST_ITEM.test(previous))) {
            settled = pending;
        }
        pending = undefined;
        previous = line;
    }
    return settled;
};

/* THE SETTLED PART IS HELD IN RUNS. Each block that settled used to have the whole settled prefix parsed again and its
   DOM replaced, so a reply cost the square of its length: 80 KB of prose set 22.6 MB of HTML, and its last frames took
   14ms each against 2ms at the start (2026-12-22). Only the newest run is parsed again as blocks join it; past RUN_CHARS
   it closes in front of its last block, and a closed run keeps its parse, its markup and its DOM until the turn ends.
   The last block stays open because it alone can still grow past a blank line (a list taking another item). */
const RUN_CHARS = 2048;

// A line that defines a link (`[ref]: url`), which every `[text][ref]` in the document reads, above it as well as below.
const DEFINITION = /^ {0,3}\[[^\]\n]+\]:/m;

// Where a run's last block starts, 0 while it holds one block. Undefined when the blocks before it cannot stand apart
// from what follows: raw HTML may be closed by a later block, a definition is read by later ones, and offsets that do not
// add up to the source (CRLF) say nothing about where a block starts.
const lastBlockStart = (source: string, leading: boolean): number | undefined => {
    const head = leading ? (splitFrontmatter(source)?.matter.raw.length ?? 0) : 0;
    const body = source.slice(head);
    try {
        const tokens = marked.lexer(body);
        let standsAlone = true;
        marked.walkTokens(tokens, (token) => {
            standsAlone &&= token.type !== `html` && token.type !== `def`;
        });
        let start = 0;
        let end = 0;
        for (const token of tokens) {
            start = token.type === `space` ? start : end;
            end += token.raw.length;
        }
        if (!standsAlone || end !== body.length) {
            return undefined;
        }
        return start === 0 ? 0 : head + start;
    } catch {
        // allow(silent-catch): text the lexer will not read cannot be cut, which is what undefined says; the parse that draws it meets the same error.
        return undefined;
    }
};

// One run of settled text as it is drawn. Computeds, so a frame that only wrote the tail hands back the same parts, and
// what a run was drawn from still reaches it: a highlight landing or a copy press draws it again, and whatever its
// decorator read (a picture still on its way, the tree its file links resolved against) parses that run alone again.
interface SettledRun {
    readonly drawn: ComputedRef<readonly MarkdownPart[]>;
    // Code blocks in the prose this run ends on, counting that prose's earlier runs (`above` for the next one).
    readonly codeBlocks: number;
}

const settledRun = (source: string, decorate: MarkdownDecorator | undefined, leading: boolean, above: number): SettledRun => {
    const parsed = computed(() => parseDocument(source, decorate, leading));
    const last = parsed.value.at(-1);
    const own = last?.kind === `prose` ? last.parts.blocks.length : 0;
    return {
        drawn: computed(() => renderDocument(parsed.value, true, above)),
        codeBlocks: parsed.value.some((part) => part.kind === `figure`) ? own : above + own,
    };
};

export interface StreamingMarkdown {
    readonly render: (source: string) => RenderedMarkdown;
}

// One renderer per streaming message; the caller holds it for that message's lifetime.
export const createStreamingMarkdown = (decorate?: MarkdownDecorator): StreamingMarkdown => {
    let boundary = 0;
    let settledSource = ``;
    let closed: SettledRun[] = [];
    // The run still taking blocks: everything settled from `openFrom` on.
    let open: SettledRun | undefined;
    let openFrom = 0;
    // Whether runs can still be closed (lastBlockStart); a document that cannot be cut keeps one run, parsed whole.
    let cuts = true;
    const reset = (): void => {
        closed = [];
        openFrom = 0;
    };
    const run = (from: number, to: number): SettledRun =>
        settledRun(settledSource.slice(from, to), decorate, from === 0, closed.at(-1)?.codeBlocks ?? 0);
    const settle = (arrived: string): void => {
        if (closed.length > 0 && DEFINITION.test(arrived)) {
            reset();
            cuts = false;
        }
        if (cuts && boundary - openFrom > RUN_CHARS) {
            const cut = lastBlockStart(settledSource.slice(openFrom), openFrom === 0);
            cuts = cut !== undefined;
            if (cut !== undefined && cut > 0) {
                closed.push(run(openFrom, openFrom + cut));
                openFrom += cut;
            }
        }
        open = run(openFrom, boundary);
    };
    return {
        render: (source) => {
            const text = asText(source);
            // Not an append, a rewrite (an edited re-run, or the bubble reused for a new turn); start over.
            if (!text.startsWith(settledSource)) {
                boundary = 0;
                settledSource = ``;
                open = undefined;
                cuts = true;
                reset();
            }
            const next = settledEnd(text, boundary);
            if (next > boundary) {
                const arrived = text.slice(boundary, next);
                boundary = next;
                settledSource = text.slice(0, next);
                settle(arrived);
            }
            // Tail renders as parts too, not one string, so a trailing diagram draws immediately instead of waiting for
            // text
            // after it; left uncoloured since it changes every frame.
            // The tail starts the document only while nothing has settled in front of it.
            return [
                ...closed.flatMap((settled) => settled.drawn.value),
                ...(open?.drawn.value ?? []),
                ...renderDocument(parseDocument(text.slice(boundary), decorate, boundary === 0), false),
            ];
        },
    };
};
