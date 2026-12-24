import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { quickLookLines, quickLookPlan } from "./quickLookContent";

// A size only when the case gives one: the listing leaves it out for a file it could not stat.
const file = (name: string, size?: number): WorkspaceTreeEntry => {
    const entry: WorkspaceTreeEntry = { name, path: `dir/${name}`, type: `file` };
    return size === undefined ? entry : { ...entry, size };
};
const dir = (name: string): WorkspaceTreeEntry => ({ name, path: name, type: `dir`, children: [] });

it.each([
    [dir(`src`), { kind: `folder` }],
    [file(`index.ts`), { kind: `text`, lang: `typescript` }],
    [file(`NOTES`), { kind: `text` }],
    [file(`README.md`), { kind: `markdown` }],
    [file(`icon.svg`), { kind: `picture` }],
    [file(`empty.png`, 0), { kind: `none` }],
    [file(`clip.webm`), { kind: `video` }],
    [file(`brief.docx`, 40_000), { kind: `document` }],
    // Too big to parse under the pointer.
    [file(`thesis.docx`, 40 * 1024 * 1024), { kind: `none` }],
    [file(`site.zip`), { kind: `none` }],
])(`a hover over %p shows %p`, (entry, plan) => {
    expect(quickLookPlan(entry)).toEqual(plan as never);
});

it(`cuts the card's text to whole lines within its budget`, () => {
    expect(quickLookLines(`a\nb\nc`, 5, 5)).toBe(`a\nb\nc`);
    // The window cut the last line mid-way.
    expect(quickLookLines(`a\nb\nc`, 5, 40)).toBe(`a\nb`);
    const many = `line\n`.repeat(400);
    expect(quickLookLines(many, many.length, many.length).split(`\n`).length).toBeLessThan(40);
});
