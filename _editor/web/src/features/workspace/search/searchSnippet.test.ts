import "@intentic/testing/dom";
import type { WorkspaceSearchHit } from "@intentic/sandbox-contract/schemas/workspace/workspace-search";
import { useHighlighter } from "@intentic/ui";
import { snippetPieces, snippetWindow } from "./searchSnippet";

// Needs jsdom: the @intentic/ui barrel (useHighlighter) touches window.matchMedia at import. Nothing under test
// touches the DOM.

// Colours asserted against the real TypeScript grammar via Shiki's tokenizeLine, the same call snippetTokens' cache
// wraps.
const tokensFor = (text: string, lang = `typescript`): Promise<readonly { content: string; offset: number }[]> =>
    useHighlighter()
        .tokenizeLine(text, lang)
        .then((tokens) => tokens ?? []);

const hit = (text: string, ...spans: readonly (readonly [number, number])[]): WorkspaceSearchHit => ({
    line: 12,
    text,
    tags: [],
    spans: spans.map(([start, end]) => ({ start, end })),
});

// What the row shows as marked, span by span.
const spanTexts = (snippet: { text: string; spans: readonly { start: number; end: number }[] }): string[] =>
    snippet.spans.map((span) => snippet.text.slice(span.start, span.end));

const rendered = (pieces: readonly { text: string }[]): string => pieces.map((piece) => piece.text).join(``);
const marked = (pieces: readonly { text: string; hit: boolean }[]): string[] => pieces.filter((piece) => piece.hit).map((piece) => piece.text);

it.each<[what: string, hit: WorkspaceSearchHit, text: string, marked: string[], elided: boolean]>([
    [`drops indentation and moves the offsets with it`, hit(`        const test = 1;`, [14, 18]), `const test = 1;`, [`test`], false],
    [`keeps every occurrence on the line`, hit(`  own its own sandbox`, [2, 5], [10, 13]), `own its own sandbox`, [`own`, `own`], false],
    [`marks nothing when the daemon reported no offsets`, hit(`  const answer = compute();`), `const answer = compute();`, [], false],
    [`cuts a far-right match into view and says so`, hit(`${`x`.repeat(120)}needle after`, [120, 126]), `xxxxxxneedle after`, [`needle`], true],
    // Just under the elision threshold, so the line's own lead survives uncut.
    [`keeps the lead of a match near the front`, hit(`    export const answer = 1;`, [17, 23]), `export const answer = 1;`, [`answer`], false],
    [`bounds a minified line`, hit(`a`.repeat(20_000), [4, 8]), `a`.repeat(240), [`aaaa`], false],
    // Stale after an edit: an empty span beats marking the wrong characters.
    [`drops offsets past the end of the line`, hit(`short`, [40, 90]), `short`, [], false],
])(`snippetWindow %s`, (_, line, text, marks, elided) => {
    const snippet = snippetWindow(line);
    expect([snippet.text, spanTexts(snippet), snippet.elided]).toEqual([text, marks, elided]);
});

test(`snippetPieces colours every piece and still marks exactly the match`, async () => {
    const snippet = snippetWindow(hit(`const test = 1;`, [6, 10]));
    const pieces = snippetPieces(snippet, await tokensFor(snippet.text));
    expect(rendered(pieces)).toBe(`const test = 1;`);
    expect(marked(pieces)).toEqual([`test`]);
    // `const` and `test` differ in kind, so distinct colours here mean real tokenization, not a uniform style.
    const colours = new Set(pieces.map((piece) => piece.style?.[`color`]));
    expect(colours.size).toBeGreaterThan(1);
    expect(colours.has(undefined)).toBe(false);
    // Dark mode reads the same tokens through a CSS var; every piece must carry one.
    expect(pieces.every((piece) => piece.style?.[`--shiki-dark`] !== undefined)).toBe(true);
});

test(`snippetPieces renders the whole snippet before its colours land, marking the match`, () => {
    const pieces = snippetPieces(snippetWindow(hit(`  const test = 1;`, [8, 12])), undefined);
    expect([rendered(pieces), marked(pieces)]).toEqual([`const test = 1;`, [`test`]]);
});

test(`snippetPieces cuts a match out of the colour tokens it starts and ends inside`, async () => {
    // `ompu` inside the token `compute`: one token becomes three pieces of one colour.
    const inside = snippetPieces(snippetWindow(hit(`compute(1);`, [1, 5])), await tokensFor(`compute(1);`));
    expect(inside.slice(0, 3).map((piece) => [piece.text, piece.hit])).toEqual([
        [`c`, false],
        [`ompu`, true],
        [`te`, false],
    ]);
    expect(new Set(inside.slice(0, 3).map((piece) => piece.style?.[`color`])).size).toBe(1);
    // `const test` spans a keyword and an identifier, and a second occurrence follows: nothing merged, nothing lost.
    const line = `export const test = test;`;
    const across = snippetPieces(snippetWindow(hit(line, [7, 17], [20, 24])), await tokensFor(line));
    expect(rendered(across)).toBe(line);
    expect(marked(across).join(``)).toBe(`const testtest`);
    expect(marked(across).length).toBeGreaterThan(2);
});
