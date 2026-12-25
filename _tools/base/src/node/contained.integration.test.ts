import { mkdirSync, mkdtempSync, realpathSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type InsideOptions, insideRel, isInside, realInside, realPathThrough, windowsHolds } from "./contained.js";

const WINDOWS: InsideOptions = { platform: "win32" };
const FOLDED: InsideOptions = { platform: "darwin", foldCase: true };

// `insideRel` and `isInside` answer one question; undefined is outside.
test.each<[why: string, root: string, path: string, rel: string | undefined, options: InsideOptions]>([
    ["the root itself", "/work/app", "/work/app", "", {}],
    ["below it", "/work/app", "/work/app/src/a.ts", "src/a.ts", {}],
    ["below the filesystem's root", "/", "/a", "a", {}],
    ["a sibling sharing its prefix", "/work/app", "/work/app-other/a.ts", undefined, {}],
    ["above it", "/work/app", "/work", undefined, {}],
    ["a legal name starting with two dots", "/work/app", "/work/app/..notes", "..notes", {}],
    ["a climb out", "/work/app", "/work/app/src/../../etc", undefined, {}],
    ["another Windows drive", "C:\\Users\\me", "D:\\Users\\me\\a", undefined, WINDOWS],
    ["a Windows path in another case", "C:\\Users\\me", "c:\\users\\ME\\code\\a", "code/a", WINDOWS],
    ["another case on a POSIX volume", "/Users/me/Code", "/Users/me/code/app", undefined, { platform: "darwin" }],
    ["another case on one that ignores it, spelled as the path has it", "/Users/me/Code", "/Users/me/code/App", "App", FOLDED],
])("%s", (_why, root, path, rel, options) => {
    expect(insideRel(root, path, options)).toBe(rel);
    expect(isInside(root, path, options)).toBe(rel !== undefined);
});

test("realInside refuses a link that leads out, and resolves a path not made yet through its parent", async () => {
    const at = realpathSync(mkdtempSync(join(tmpdir(), "contained-")));
    mkdirSync(join(at, "root"));
    mkdirSync(join(at, "outside"));
    symlinkSync(join(at, "outside"), join(at, "root", "link"));

    expect(await realInside(join(at, "root"), join(at, "root", "link", "file"))).toBeUndefined();
    expect(await realInside(join(at, "root"), join(at, "root", "new", "file"))).toBe(join(at, "root", "new", "file"));
    expect(await realPathThrough(join(at, "root", "link", "a"))).toBe(join(at, "outside", "a"));
});

test("windowsHolds refuses what NTFS cannot hold as a name", () => {
    expect(["a.txt:ads", "nul", "COM1.txt", "trailing.", "trailing ", "a\u0001b", "lpt¹"].filter(windowsHolds)).toEqual([]);
    expect(["notes.txt", "..x", "console.log", "nullable"].every(windowsHolds)).toBe(true);
});
