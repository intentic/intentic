import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { watchPath } from "./path-watch.js";

/* The helper's watch on real folders (path-watch.ts): a door renamed into place, and one whose folder is made after the
   watch started. Each wait ends on the watch's own call, never on a timer. */

let dir: string;
beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "path-watch-"));
});
afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
});

// Resolves at the next change `watchPath` reports for `path`, closing its watch.
const nextChange = (path: string) => {
    let watching = false;
    const changed = new Promise<void>((resolve) => {
        const watch = watchPath(path, () => {
            watch.close();
            resolve();
        });
        watching = watch.watching;
    });
    return { watching, changed };
};

test("a file renamed over the one watched is seen", async () => {
    const door = join(dir, "door.json");
    await writeFile(door, "{}");
    const { watching, changed } = nextChange(door);
    expect(watching).toBe(true);
    await writeFile(join(dir, "door.json.tmp"), JSON.stringify({ token: "new" }));
    await rename(join(dir, "door.json.tmp"), door);
    await changed;
});

test("a file whose folder does not exist yet is seen from the folder above, then in its own folder once made", async () => {
    const door = join(dir, "1000", "door.json");
    const folderMade = nextChange(door);
    expect(folderMade.watching).toBe(true);
    await mkdir(join(dir, "1000"));
    await folderMade.changed;
    const written = nextChange(door);
    await writeFile(door, "{}");
    await written.changed;
});
