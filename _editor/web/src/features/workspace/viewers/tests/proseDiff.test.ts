import { blocksOf, foldUnchanged, proseDiff } from "../proseDiff";

const words = (segments: readonly { kind: string; text: string }[], kind: string): string =>
    segments.flatMap((segment) => (segment.kind === kind ? [segment.text] : [])).join(``);

it(`splits paragraphs on blank lines, trims them, and accepts Windows line endings`, () => {
    expect(blocksOf(`# Title\r\n\r\nfirst\nline\r\n\r\n\r\n  second  \n`)).toEqual([`# Title`, `first\nline`, `second`]);
});

it(`pairs an edited paragraph with itself and words it, a heading's level kept off its words`, () => {
    const blocks = proseDiff(`## Opening hours\n\nWe bake daily.\n\nClosed.`, `## Opening times\n\nWe bake fresh daily.\n\nClosed.\n\nNew.`);
    expect(blocks.map((block) => block.kind)).toEqual([`changed`, `changed`, `same`, `added`]);
    expect([blocks[0]!.heading, words(blocks[0]!.segments, `same`), words(blocks[1]!.segments, `added`)]).toEqual([2, `Opening `, `fresh `]);
    expect(proseDiff(`One.\n\nTwo.`, `One.`).map((block) => block.kind)).toEqual([`same`, `removed`]);
});

const same = (label: string) => ({ kind: `same` as const, segments: [{ kind: `same` as const, text: label }] });
const changed = { kind: `changed` as const, segments: [{ kind: `added` as const, text: `x` }] };

it.each([
    [`one paragraph of context each side of a change, the rest folded`, [...`abcd`].map(same), [changed, ...[...`efgh`].map(same)], [3, `same`, `changed`, `same`, 3]],
    [`a run too short to be worth its fold line in full`, [...`ab`].map(same), [changed], [`same`, `same`, `changed`]],
    [`a document with no change in full`, [...`abc`].map(same), [], [`same`, `same`, `same`]],
])(`shows %s`, (_, before, after, shown) => {
    expect<unknown>(foldUnchanged([...before, ...after]).map((run) => (run.kind === `fold` ? run.count : run.block.kind))).toEqual(shown);
});
