import { lineDiff } from "./line-diff.js";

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
