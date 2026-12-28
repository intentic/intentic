import { interleaved, isOpenable } from "./computerFiles";
import { PREVIEW_WHOLE_BYTES, previewPlan } from "./filePreview";

it(`takes one from each computer in turn, so the first to be listed does not hold the whole screen`, () => {
    expect(interleaved([[`a1`, `a2`, `a3`], [], [`b1`]])).toEqual([`a1`, `b1`, `a2`, `a3`]);
    expect(interleaved([])).toEqual([]);
});

it(`opens a file, never a folder, a device or what the computer keeps closed`, () => {
    const entry = { name: `x`, path: `/x` };
    expect([
        isOpenable({ ...entry, kind: `file` }),
        isOpenable({ ...entry, kind: `folder` }),
        isOpenable({ ...entry, kind: `other` }),
        isOpenable({ ...entry, kind: `file`, closed: true }),
    ]).toEqual([true, false, false, false]);
});

it(`reads a file by what its name says it is, one with a name nothing knows to find out, and nothing of an empty one`, () => {
    const plan = (name: string, size = 2000) => previewPlan({ name, size }).kind;
    expect([plan(`Carrier rates.csv`), plan(`notes.md`), plan(`setup.log`), plan(`main.ts`), plan(`node.msi`), plan(`notes.md`, 0)]).toEqual([
        `table`,
        `prose`,
        `text`,
        `text`,
        `text`,
        `empty`,
    ]);
    // A log is read only as far as anyone looks, so its length is no reason not to.
    expect(plan(`setup.log`, PREVIEW_WHOLE_BYTES * 20)).toBe(`text`);
});
