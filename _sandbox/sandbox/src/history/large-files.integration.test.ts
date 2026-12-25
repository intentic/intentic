import { existsSync } from "node:fs";
import { stat, truncate } from "node:fs/promises";
import { join } from "node:path";
import { write } from "../git/git.testing.js";
import { historyOf } from "./history.testing.js";
import { MAX_SNAPSHOT_FILE_BYTES } from "./large-files.js";

const LARGE = MAX_SNAPSHOT_FILE_BYTES + 1;

// A sparse file: past the limit on disk in no time, and never read unless something stages it.
const large = async (dir: string, path: string): Promise<void> => {
    await write(dir, { [path]: "" });
    await truncate(join(dir, path), LARGE);
};

test("a file past the snapshot limit is left out, and a restore neither brings it back nor deletes it", async () => {
    const { work, history, recorded } = await historyOf();
    await write(work, { "notes.txt": "v1\n" });
    const before = await history.snapshot("user");
    await large(work, "marketing/launch film.mp4");
    await write(work, { "marketing/brief.md": "brief\n" });
    await history.snapshot("user");
    expect(await recorded()).toEqual(["marketing/brief.md", "notes.txt"]);

    expect(await history.restore(before ?? "")).toBe(true);
    expect([existsSync(join(work, "marketing/brief.md")), (await stat(join(work, "marketing/launch film.mp4"))).size]).toEqual([false, LARGE]);
});

test("a recorded file stops being recorded once it grows past the limit, and is recorded again once it shrinks back", async () => {
    const { work, history, recorded } = await historyOf();
    await write(work, { "cut.mov": "draft\n" });
    await history.snapshot("user");
    await large(work, "cut.mov");
    await write(work, { "readme.md": "hi\n" });
    await history.snapshot("user");
    expect(await recorded()).toEqual(["readme.md"]);
    await write(work, { "cut.mov": "trimmed\n" });
    await history.snapshot("user");
    expect(await recorded()).toEqual(["cut.mov", "readme.md"]);
});

test("a large file is matched by its exact name, however many wildcard or escape characters that has", async () => {
    const { work, history, recorded } = await historyOf();
    await large(work, "marketing/[final] *cut?* #2 !v\\1 ");
    // Names its pattern would also match, were the characters left as wildcards: these are recorded.
    await write(work, { "marketing/f *cut?* #2 !v\\1 ": "small\n", "marketing/[final] xcutyz #2 !v\\1 ": "small\n" });
    await history.snapshot("user");
    expect(await recorded()).toEqual(["marketing/[final] xcutyz #2 !v\\1 ", "marketing/f *cut?* #2 !v\\1 "]);
});
