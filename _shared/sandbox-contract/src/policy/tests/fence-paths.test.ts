import { fenceAllows, fenceCovers, fenceIntersection, fenceReaches, foldPath, pathInsideFolder } from "../fence-paths.js";

test.each([
    ["a/./b", "a/b"],
    ["a//b/", "a/b"],
    ["a\\b", "a/b"],
    ["a/c/../b", "a/b"],
    // The workspace root is an answer, not a miss.
    [".", ""],
    ["", ""],
    // What climbs out, or opens at a root, names something this workspace does not own.
    ["../elsewhere", undefined],
    ["a/../../elsewhere", undefined],
    ["/etc/passwd", undefined],
    ["C:/Windows", undefined],
])("%p folds to %p", (path, folded) => {
    expect(foldPath(path)).toBe(folded);
});

test.each([
    ["apps/web", "apps/web", true],
    ["apps/web", "apps/web/src/main.ts", true],
    ["", "anything/at/all", true],
    // By segment, not by string prefix.
    ["apps/web", "apps/web2/main.ts", false],
    ["apps/web", "apps/web/../../secrets", false],
])("%p holds %p: %p", (folder, path, inside) => {
    expect(pathInsideFolder(folder, path)).toBe(inside);
});

// `undefined` is "unfenced", [] is "fenced to nothing".
test.each<[readonly string[] | undefined, string, { readonly allows: boolean; readonly reaches: boolean }]>([
    [undefined, "finance/ledger.csv", { allows: true, reaches: true }],
    [[], "anything", { allows: false, reaches: false }],
    [["support", "docs"], "support/tickets/1.md", { allows: true, reaches: true }],
    [["support", "docs"], "finance/payroll.csv", { allows: false, reaches: false }],
    // An ancestor may be listed, or the allowed folder would be unreachable in a tree.
    [["finance/reports"], "finance", { allows: false, reaches: true }],
    [["finance/reports"], "", { allows: false, reaches: true }],
    [["finance/reports"], "finance/payroll", { allows: false, reaches: false }],
])("the fence %j at %p", (fence, path, answer) => {
    expect({ allows: fenceAllows(fence, path), reaches: fenceReaches(fence, path) }).toEqual(answer);
});

type Fence = readonly string[] | undefined;
test.each<[Fence, Fence, boolean, Fence]>([
    [undefined, undefined, true, undefined],
    [undefined, ["apps/web"], true, ["apps/web"]],
    [["apps/web"], undefined, false, ["apps/web"]],
    // The tighter folder is what survives, from whichever side, so a role asking for more than its starter holds gets the starter's answer.
    [["apps"], ["apps/web", "apps/api"], true, ["apps/web", "apps/api"]],
    [["apps/web"], ["apps"], false, ["apps/web"]],
    [["apps/web"], ["finance"], false, []],
    [["apps/web"], [], true, []],
    [["apps", "apps/web"], ["apps/web"], true, ["apps/web"]],
])("%j over %j: covers %p, and they meet at %j", (held, asked, covers, meet) => {
    expect(fenceCovers(held, asked)).toBe(covers);
    expect(fenceIntersection(held, asked)).toEqual(meet);
});
