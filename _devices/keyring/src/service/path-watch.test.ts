import { type FolderWatcher, type WatchFolder, watchPath } from "./path-watch.js";

/* What the session helper waits on instead of reading it again on a timer: a file seen through the folder holding it,
   so one renamed over is seen too; where that folder cannot be listed (the Linux door's, --x), the folder above it.
   The folders are fakes here; path-watch.integration.test.ts watches real ones. */

// Folders as a test lists them: `refused` cannot be watched; `change(dir, name)` tells whoever watches `dir`.
const folders = (refused: Set<string>) => {
    const listeners = new Map<string, (name: string | null) => void>();
    const folder: WatchFolder = (at, listener): FolderWatcher => {
        if (refused.has(at)) {
            throw Object.assign(new Error(`EACCES: ${at}`), { code: "EACCES" });
        }
        listeners.set(at, listener);
        return { close: () => listeners.delete(at), on: () => undefined };
    };
    return { folder, listeners, change: (at: string, name: string | null) => listeners.get(at)?.(name) };
};

test("where the file's folder cannot be listed, the folder above it is watched for that folder's own entry", () => {
    const fake = folders(new Set(["/run/intentic-keyring/1000"]));
    let changes = 0;
    const watch = watchPath("/run/intentic-keyring/1000/door.json", () => (changes += 1), { folder: fake.folder });
    expect([...fake.listeners.keys()]).toEqual(["/run/intentic-keyring"]);
    // Another user's door folder is not this one's.
    fake.change("/run/intentic-keyring", "1001");
    expect(changes).toBe(0);
    // The service's last step, its folder's ACL, changes this user's entry.
    fake.change("/run/intentic-keyring", "1000");
    expect(changes).toBe(1);
    // Still not listable, so the folder above it is still what is watched.
    expect([...fake.listeners.keys()]).toEqual(["/run/intentic-keyring"]);
    watch.close();
    expect(fake.listeners.size).toBe(0);
    expect(watch.watching).toBe(false);
});

test("with `within`, every change in the folder counts", () => {
    const fake = folders(new Set());
    let changes = 0;
    const watch = watchPath("/run/systemd/sessions", () => (changes += 1), { within: true, folder: fake.folder });
    fake.change("/run/systemd/sessions", "2");
    fake.change("/run/systemd/sessions", ".#2abc");
    fake.change("/run/systemd/sessions", null);
    expect(changes).toBe(3);
    watch.close();
});

test("says it watches nothing where no folder on the way can be watched", () => {
    const fake = folders(new Set(["/a/b", "/a", "/"]));
    const watch = watchPath("/a/b/c", () => undefined, { folder: fake.folder });
    expect(watch.watching).toBe(false);
    watch.close();
});
