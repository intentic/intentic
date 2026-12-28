import type { Sheet } from "../../../../models/workspace/viewers/delimitedSheet";
import { tableDiff } from "./tableDiff";
import { diffTables } from "./tableDiffClient";

const oneColumn = (rows: number): Sheet => ({ name: `S`, rows: Array.from({ length: rows }, (_, index) => [String(index)]) });

// Rows times rows is what pairing costs when every row changed: on the render thread a large pair froze the page.
it(`answers a small pair at once, drawn in the first frame, and hands a large one to the worker`, () => {
    const small = { before: [oneColumn(20)], after: [oneColumn(21)] };
    expect(diffTables(small)).toEqual(tableDiff(small.before, small.after));
    expect(diffTables({ before: [oneColumn(1500)], after: [oneColumn(1500)] })).toBeInstanceOf(Promise);
    // A sheet only one side holds is paired with nothing.
    expect(diffTables({ before: [oneColumn(5000)], after: [{ name: `Other`, rows: [[`x`]] }] })).toBeInstanceOf(Array);
});
