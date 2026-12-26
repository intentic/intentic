import type { CodeToken } from "@intentic/ui";
import { commandLines } from "../commandPieces.js";

// Stand-in for Shiki's output (colour boundaries) without loading a grammar.
const tokensFor = (line: string, cuts: readonly number[]): CodeToken[] => {
    const bounds = [0, ...cuts, line.length];
    return bounds
        .slice(0, -1)
        .map((start, index) => ({ content: line.slice(start, bounds[index + 1]), offset: start, htmlStyle: { color: `c${index}` } }));
};

// Each line as `text` pieces, the marked ones in brackets and each one's colour after it.
const painted = (text: string, spans: readonly (readonly [number, number])[], cuts?: readonly number[]): string[][] =>
    commandLines(
        text,
        spans.map(([start, end]) => ({ start, end })),
        cuts === undefined ? undefined : text.split(`\n`).map((line) => tokensFor(line, cuts)),
    ).map(({ pieces }) => pieces.map((piece) => `${piece.marked ? `[${piece.text}]` : piece.text}${piece.style?.[`color`] ?? ``}`));

/* The mark is the fragment the gate holds the command for: moved, stretched or lost, the card points at an argument and
   not at the credential beside it. */
it.each<[string, string, [number, number][], number[] | undefined, string[][]]>([
    [`without a grammar`, `cat .env now`, [[4, 8]], undefined, [[`cat `, `[.env]`, ` now`]]],
    [`inside one coloured token, which keeps its colour on both sides`, `cat .env now`, [[4, 8]], [], [[`cat c0`, `[.env]c0`, ` nowc0`]]],
    [`across two tokens, each keeping its own colour`, `cat .env now`, [[0, 8]], [4], [[`[cat ]c0`, `[.env]c1`, ` nowc1`]]],
    [
        `more than once, in whatever order the gate names them`,
        `cat .env .npmrc`,
        [
            [9, 15],
            [4, 8],
        ],
        undefined,
        [[`cat `, `[.env]`, ` `, `[.npmrc]`]],
    ],
    [`on the line it falls on, counting the empty ones`, `cd /work\n\ncat .env`, [[14, 18]], undefined, [[`cd /work`], [], [`cat `, `[.env]`]]],
    [`across a line break`, `rm -rf \\\n  /work`, [[0, 16]], undefined, [[`[rm -rf \\]`], [`[  /work]`]]],
])(`marks a fragment %s`, (_where, text, spans, cuts, lines) => {
    expect(painted(text, spans, cuts)).toEqual(lines);
});
