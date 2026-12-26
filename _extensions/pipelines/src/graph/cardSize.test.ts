import type { PipelineJob } from "@intentic/sandbox-contract/schemas/ci";
import {
    CALLER_LINE,
    CARD_MAX_WIDTH,
    columnWidths,
    HEADER_LINE,
    jobLineHeight,
    type MeasureText,
    NAME_LINE,
    rowCardRows,
    rowCardWidths,
    rowHeight,
    textsAsked,
} from "./cardSize";
import { pipelineDag, pipelineStages } from "./pipelineDag";

// The boxes the layout places are computed here and filled by the template, so they have to agree. One px per character
// keeps the arithmetic readable.
const perChar: MeasureText = (text) => text.length;
const job = (name: string, needs: string[] = [], extra: Partial<PipelineJob> = {}): PipelineJob => ({ name, status: `success`, needs, ...extra });
const cardsOf = (jobs: PipelineJob[]) => pipelineDag(pipelineStages(jobs)).nodes;

it(`gives a column the width of its longest line, a caller or a name but never the two side by side, within bounds`, () => {
    const widthOf = (...jobs: PipelineJob[]) => columnWidths(cardsOf(jobs), new Map(), perChar).get(0) ?? 0;
    const hundred = widthOf(job(`x`.repeat(100)));
    expect(hundred).toBeGreaterThan(100);
    expect(widthOf(job(`x`.repeat(110)), job(`short`, [], { matrix: `m` })) - hundred).toBe(10);
    expect(widthOf(job(`${`c`.repeat(100)} / ${`t`.repeat(70)}`))).toBe(hundred);
    expect(widthOf(job(`a`))).toBeLessThan(hundred);
    expect(widthOf(job(`y`.repeat(400)))).toBe(CARD_MAX_WIDTH);
});

it(`stacks a row's caller and a name's second line, and says a call a whole card shares once`, () => {
    const plain = rowHeight(job(`a`), CARD_MAX_WIDTH, perChar);
    expect(rowHeight(job(`release / a`), CARD_MAX_WIDTH, perChar) - plain).toBe(CALLER_LINE);
    expect(rowHeight(job(`a`.repeat(200)), CARD_MAX_WIDTH, perChar) - plain).toBe(NAME_LINE);

    const rowsOf = (...names: string[]): number => {
        const [card] = cardsOf(names.map((name) => job(name, [], { matrix: `m` })));
        expect(card?.data.jobs).toHaveLength(names.length);
        return card === undefined ? 0 : rowCardRows(card.data) - names.length * jobLineHeight(job(`plain`), card.data);
    };
    expect(rowsOf(`release / build`, `release / verify`)).toBe(HEADER_LINE);
    expect(rowsOf(`lint`, `unit`)).toBe(0);
});

// Every string measured one at a time laid the page out again for each, up to a second on a long run's first draw.
it.each([[`columns`, columnWidths] as const, [`rows`, rowCardWidths] as const])(
    `names every string the %s pass measures, each once`,
    (_layout, widths) => {
        const nodes = cardsOf([job(`release / build`), job(`release / verify`, [`release / build`]), job(`lint`, [`release / build`])]);
        const measured = new Set<string>();
        widths(nodes, new Map([[`lint`, 3]]), (text, size) => {
            measured.add(`${size}:${text}`);
            return text.length;
        });
        expect(textsAsked((measure) => widths(nodes, new Map([[`lint`, 3]]), measure)).map(([text, size]) => `${size}:${text}`)).toEqual([
            ...measured,
        ]);
        expect(measured).toContain(`badge:×3`);
    },
);
