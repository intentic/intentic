import { blockTexts, changedLines, markChanged, newBlocks, swapChildren } from "./liveSwap";

// A document drawn again while it is read (an agent rewriting the file): what changed is found, what failed to draw
// leaves the last rendering, and the reader's place is kept.

const paragraphs = (...texts: readonly string[]): HTMLElement => {
    const host = document.createElement(`div`);
    for (const text of texts) {
        const p = document.createElement(`p`);
        p.textContent = text;
        host.append(p);
    }
    return host;
};

describe(`newBlocks`, () => {
    it(`counts a repeated paragraph once per copy`, () => {
        const before = blockTexts(paragraphs(`Same`));
        expect(newBlocks(before, paragraphs(`Same`, `Same`))).toHaveLength(1);
    });

    it(`looks at the innermost blocks, so a changed cell is new and not its whole table`, () => {
        const host = document.createElement(`div`);
        host.innerHTML = `<table><tr><td><p>a</p></td><td>b</td></tr></table>`;
        const before = blockTexts(host);
        const after = document.createElement(`div`);
        after.innerHTML = `<table><tr><td><p>a</p></td><td>c</td></tr></table>`;
        expect(newBlocks(before, after).map((block) => block.tagName)).toEqual([`TD`]);
    });
});

describe(`swapChildren`, () => {
    it(`leaves the last rendering when the build throws, as a file read mid-write does`, async () => {
        const host = paragraphs(`last good`);
        await expect(
            swapChildren(
                host,
                () => {
                    throw new Error(`end of central directory not found`);
                },
                true,
            ),
        ).rejects.toThrow(`central directory`);
        expect(host.textContent).toBe(`last good`);
    });

    it(`swaps nothing when the build answers that a newer load took over`, async () => {
        const host = paragraphs(`current`);
        expect(await swapChildren(host, () => false, true)).toBe(false);
        expect(host.textContent).toBe(`current`);
    });

    it(`puts the reader's scroll back after the swap`, async () => {
        const host = paragraphs(`a`);
        host.scrollTop = 120;
        expect(await swapChildren(host, (staging) => void staging.append(paragraphs(`b`)), true)).toBe(true);
        expect(host.textContent).toBe(`b`);
        expect(host.scrollTop).toBe(120);
    });
});

describe(`markChanged`, () => {
    it(`lights nothing when most of the document changed, since that is a replacement rather than an edit`, () => {
        const host = paragraphs(`a`, `b`);
        const lit: Element[] = [];
        for (const block of host.querySelectorAll<HTMLElement>(`p`)) {
            // Only whether it was called matters; the test DOM has no animations to hand back.
            Object.defineProperty(block, `animate`, { value: () => void lit.push(block) });
        }
        markChanged(host, [...host.querySelectorAll<HTMLElement>(`p`)]);
        expect(lit).toEqual([]);
    });
});

describe(`changedLines`, () => {
    const lines = (count: number): string[] => Array.from({ length: count }, (_, index) => `line ${index + 1}`);

    const ten = lines(10);

    it.each([
        [`the lines an edit touched`, ten.with(3, `changed`).with(5, `changed too`), { first: 4, last: 6 }],
        [`appended lines`, [...ten, `new`], { first: 11, last: 11 }],
        [`where a deletion closed the text up`, ten.toSpliced(4, 1), { first: 5, last: 5 }],
    ])(`marks %s`, (_what, after, marked) => {
        expect(changedLines(ten.join(`\n`), after.join(`\n`))).toEqual(marked);
    });

    it(`says nothing for no change, or for a rewrite of most of the text`, () => {
        expect(changedLines(`a\nb`, `a\nb`)).toBeUndefined();
        expect(changedLines(lines(10).join(`\n`), lines(10).map((line) => `${line}!`).join(`\n`))).toBeUndefined();
    });
});
