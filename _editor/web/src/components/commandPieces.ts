import type { CommandSpan } from "@intentic/sandbox-contract/policy/command-classes";
import type { CodeToken } from "@intentic/ui";

// One held command cut into the pieces a permission card paints: Shiki's colour merged with the gate's own
// `spans`, since colour alone can't say which fragment stopped it. A mark boundary cuts through whichever
// colour token it falls in, so each half keeps its colour and only one keeps the mark. Pure; called with no
// tokens it returns the same pieces uncoloured.

// One run of the command uniform in both rulers: same colour token, same side of a mark.
export interface CommandPiece {
    readonly text: string;
    // Shiki's inline dual-theme style, undefined while the grammar loads or for a language none ships.
    readonly style: Record<string, string> | undefined;
    // Inside one of the gate's spans: the fragment the card is holding the command for.
    readonly marked: boolean;
}

// One rendered line with where it started in the whole text, so a caller can map a whole-program span onto it.
export interface CommandLine {
    readonly start: number;
    readonly text: string;
    readonly pieces: readonly CommandPiece[];
}

// Lines with their offsets, keeping empty ones (a blank heredoc line still counts; dropping it would renumber
// later spans). Per-line since Shiki tokenizes a line at a time and the card wraps each line on its own.
const splitLines = (text: string): readonly { readonly text: string; readonly start: number }[] => {
    const lines: { text: string; start: number }[] = [];
    let start = 0;
    for (const line of text.split(`\n`)) {
        lines.push({ text: line, start });
        start += line.length + 1;
    }
    return lines;
};

// `tokens` are Shiki's, offset into this line; `spans` are the gate's, rebased from the whole program. Every token is
// cut at each mark edge that falls in it, so both halves keep its colour and only the marked one keeps the mark,
// whatever order the spans come in.
const linePieces = (
    line: { readonly text: string; readonly start: number },
    spans: readonly CommandSpan[],
    tokens: readonly CodeToken[] | undefined,
): readonly CommandPiece[] => {
    const local = spans.map((span) => ({ start: span.start - line.start, end: span.end - line.start }));
    const colours: readonly CodeToken[] = tokens ?? [{ content: line.text, offset: 0, htmlStyle: undefined }];
    return colours.flatMap(({ offset, content, htmlStyle }) => {
        const to = offset + content.length;
        const edges = local.flatMap((span) => [span.start, span.end]).filter((at) => at > offset && at < to);
        const cuts = [...new Set([offset, ...edges, to])].toSorted((a, b) => a - b);
        return cuts.slice(1).map((end, index) => {
            const from = cuts[index] ?? offset;
            return { text: line.text.slice(from, end), style: htmlStyle, marked: local.some((span) => span.start <= from && span.end >= end) };
        });
    });
};

// `tokens` is one entry per line, or undefined for a program with no grammar (yet or ever), which renders
// plain but still marked — marks don't depend on colour.
export const commandLines = (
    text: string,
    spans: readonly CommandSpan[],
    tokens: readonly (readonly CodeToken[] | undefined)[] | undefined,
): readonly CommandLine[] =>
    splitLines(text).map((line, index) => ({ ...line, pieces: linePieces(line, spans, tokens?.[index]) }));
