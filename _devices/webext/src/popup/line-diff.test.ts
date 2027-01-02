import { aroundChanges, lineDiff } from "./line-diff.js";

// An update's review shows what changed and a little around it, so a one-line fix in a long script reads as one line.

test("an update reads as the lines it adds and removes, in order", () => {
    expect(lineDiff("a\nb\nc", "a\nB\nc\nd")).toEqual([
        { kind: "same", text: "a" },
        { kind: "added", text: "B" },
        { kind: "removed", text: "b" },
        { kind: "same", text: "c" },
        { kind: "added", text: "d" },
    ]);
});

test("a long script with a small update still reads as that update", () => {
    const long = Array.from({ length: 20_000 }, (_, index) => String(index)).join("\n");
    const lines = lineDiff(long, `${long.replace("\n10000\n", "\nten thousand\n")}\nmore`)!;
    expect(lines.filter((line) => line.kind !== "same")).toEqual([
        { kind: "added", text: "ten thousand" },
        { kind: "removed", text: "10000" },
        { kind: "added", text: "more" },
    ]);
});

test("long versions with little in common are left to be shown whole", () => {
    const long = (tag: string) => Array.from({ length: 2100 }, (_, index) => `${tag} ${index}`).join("\n");
    expect(lineDiff(long("old"), long("new"))).toBeUndefined();
});

test("table fallback past a shared prefix keeps exact additions-before-removals order, and aroundChanges folds unchanged runs", () => {
    const prefix = Array.from({ length: 50 }, (_, i) => `same ${i}`).join("\n");
    const diff = lineDiff(`${prefix}\na\nb\nc`, `${prefix}\nx\ny\nz`)!;
    expect(diff.slice(0, 50).every((line) => line.kind === "same")).toBe(true);
    expect(diff.slice(50)).toEqual([
        { kind: "added", text: "x" },
        { kind: "added", text: "y" },
        { kind: "added", text: "z" },
        { kind: "removed", text: "a" },
        { kind: "removed", text: "b" },
        { kind: "removed", text: "c" },
    ]);

    const folded = aroundChanges(diff);
    expect(folded[0]).toBe("fold");
    expect(folded.slice(1, 4)).toEqual([
        { kind: "same", text: "same 47" },
        { kind: "same", text: "same 48" },
        { kind: "same", text: "same 49" },
    ]);
    expect(folded.slice(4)).toEqual(diff.slice(50));
});
