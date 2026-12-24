import { type BarsFigure, type DagFigure, parseFigure, splitFigureSegments } from "@intentic/ui/markdown";

// The figure fences generated documentation is authored with; lives here since @intentic/ui ships no test runner. The
// invariant under nearly every case: a figure that cannot be understood must degrade to a code block, never throw and
// never vanish.

const dag = (body: unknown): DagFigure | undefined => parseFigure(`dag`, JSON.stringify(body)) as DagFigure | undefined;
const bars = (body: unknown): BarsFigure | undefined => parseFigure(`bars`, JSON.stringify(body)) as BarsFigure | undefined;

describe(`parseFigure`, () => {
    it(`reads a dag, trimmed, with an unlabelled node named by its id and an edge to nowhere dropped`, () => {
        const figure = dag({
            title: `The request path`,
            direction: `sideways`,
            nodes: [
                { id: ` web `, label: ` Browser app `, note: `   `, accent: `1` },
                { id: `api`, accent: `7` },
            ],
            edges: [
                { from: `web`, to: `api`, dashed: true },
                { from: `web`, to: `ghost` },
            ],
        });
        expect(figure).toEqual({
            kind: `dag`,
            title: `The request path`,
            direction: `LR`,
            nodes: [
                { id: `web`, label: `Browser app`, note: undefined, accent: `1` },
                { id: `api`, label: `api`, note: undefined, accent: undefined },
            ],
            edges: [{ from: `web`, to: `api`, dashed: true }],
        });
        expect(dag({ nodes: [{ id: `a` }], direction: `TB` })?.direction).toBe(`TB`);
    });

    it(`keeps a zero bar, a real measurement, and drops one with no magnitude or a negative one`, () => {
        const items = [
            { label: `graph`, value: 1840, display: `1.8k` },
            { label: `untested`, value: 0 },
            { label: `lost`, value: -5 },
            { label: `none` },
        ];
        expect(bars({ items })?.items).toEqual([
            { label: `graph`, value: 1840, display: `1.8k`, accent: undefined },
            { label: `untested`, value: 0, display: undefined, accent: undefined },
        ]);
    });

    it.each([
        [`a non-figure language`, `ts`, `{ "nodes": [] }`],
        [`malformed JSON`, `dag`, `{ nodes: `],
        [`an array`, `dag`, `[]`],
        [`nothing`, `dag`, ``],
        [`a dag with no usable node`, `dag`, `{ "nodes": [{ "label": "no id" }] }`],
        [`bars with nothing measured`, `bars`, `{ "items": [{ "label": "a" }] }`],
        [`a stat whose value is a number, not authored text`, `stats`, `{ "items": [{ "label": "Packages", "value": 42 }] }`],
        [`an empty mermaid body`, `mermaid`, `   \n  `],
    ])(`answers nothing for %s`, (_label, language, body) => {
        expect(parseFigure(language, body)).toBeUndefined();
    });

    // Mermaid's own parser is the only thing that can validate its body, and it is a lazy import nowhere near here.
    it(`carries a mermaid body through verbatim`, () => {
        expect(parseFigure(`mermaid`, `not a diagram at all`)).toEqual({ kind: `mermaid`, code: `not a diagram at all` });
    });
});

describe(`splitFigureSegments`, () => {
    const DAG = `{ "nodes": [{ "id": "a" }] }`;
    const fenced = (language: string, body: string, fence = `\`\`\``): string => `${fence}${language}\n${body}\n${fence}`;

    it(`splits prose around its figures, in reading order, whatever the fence`, () => {
        const source = [`Before.`, ``, fenced(`dag`, DAG), fenced(`mermaid`, `flowchart LR\n    a --> b`), ``, fenced(`DAG`, DAG, `~~~`), `After.`];
        expect(splitFigureSegments(source.join(`\n`))).toMatchObject([
            { kind: `prose`, text: `Before.\n` },
            { kind: `figure`, figure: { kind: `dag` } },
            { kind: `figure`, figure: { kind: `mermaid`, code: `flowchart LR\n    a --> b` } },
            { kind: `figure`, figure: { kind: `dag` } },
            { kind: `prose`, text: `After.` },
        ]);
    });

    it.each([
        [`no figure`, `# Title\n\nSome prose.`],
        [`a malformed figure`, `Before.\n\n${fenced(`dag`, `{ not json`)}\n\nAfter.`],
        [`an ordinary code fence that mentions one`, fenced(`ts`, `const dag = { nodes: [] };`)],
        // Cutting the document there would split the list in half.
        [`an indented fence, which belongs to its list item`, `- item\n\n    \`\`\`dag\n    ${DAG}\n    \`\`\``],
        [`a fence still being written`, `Before.\n\n\`\`\`mermaid\nflowchart LR\n    a --> b`],
        [`nothing at all`, ``],
    ])(`leaves a document with %s whole, as prose`, (_label, source) => {
        expect(splitFigureSegments(source)).toEqual([{ kind: `prose`, text: source }]);
    });
});
