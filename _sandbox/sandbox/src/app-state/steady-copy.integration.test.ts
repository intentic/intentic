import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { steadyCopy } from "./steady-copy.js";

let root = "";

beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "steady-copy-"));
    await mkdir(join(root, "app/deep"), { recursive: true });
    await writeFile(join(root, "app/deep/data"), "one");
});

afterEach(async () => {
    await rm(root, { recursive: true, force: true });
});

const from = () => ({ id: "config", path: join(root, "app"), about: "an app" });

describe("steadyCopy", () => {
    test("copies the folder, and goes over an earlier copy only for what moved since", async () => {
        const to = join(root, "copy");
        await mkdir(to);
        await writeFile(join(to, "left-over"), "");
        expect(await steadyCopy(from(), to, new AbortController().signal)).toBe(true);
        expect(await readdir(to)).toEqual(["deep"]);
        expect(await readFile(join(to, "deep/data"), "utf8")).toBe("one");
        await writeFile(join(root, "app/deep/data"), "two, and longer");
        await writeFile(join(root, "app/new"), "new");
        expect(await steadyCopy(from(), to, new AbortController().signal)).toBe(true);
        expect((await readdir(to)).toSorted()).toEqual(["deep", "new"]);
        expect(await readFile(join(to, "deep/data"), "utf8")).toBe("two, and longer");
    });

    test("stops when it is told to", async () => {
        await expect(steadyCopy(from(), join(root, "copy"), AbortSignal.abort())).rejects.toThrow();
    });
});
