import { execFileSync } from "node:child_process";
import { closeSync, constants, openSync } from "node:fs";
import { chmod, chown, link, lstat, readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sleep } from "@intentic/base/async";
import { diskTree } from "../disk-tree.testing.js";
import { openWorkspaceFile, readWorkspaceFile, readWorkspaceFileWindow, writeWorkspaceFile } from "./workspace-files.js";

const windowOf = async (content: string | Uint8Array, offset?: number, limit?: number) =>
    readWorkspaceFileWindow(join(await diskTree({ file: content }), "file"), offset, limit);

// Decoded as UTF-8, a UTF-16 file (Windows' desktop.ini) was half NULs, which the editor took for binary, and a Latin-1
// one opened editable with its é already lost, so a save wrote that over the byte. Lossy is what stops the save.
test("a file that is not UTF-8 reads as text marked lossy, and a UTF-8 one is not marked", async () => {
    const utf16 = Buffer.concat([Uint8Array.from([0xff, 0xfe]), Buffer.from("\r\n[.Shell]\r\n", "utf16le")]);
    expect(await windowOf(utf16)).toEqual({ content: "\r\n[.Shell]\r\n", size: utf16.length, offset: 0, bytes: utf16.length, lossy: true });
    expect(await windowOf(Buffer.from("café\nnaïve\n", "latin1"))).toEqual({ content: "caf\uFFFD\nna\uFFFDve\n", size: 11, offset: 0, bytes: 11, lossy: true });
    expect(await windowOf("café\nnaïve\n")).toEqual({ content: "café\nnaïve\n", size: 13, offset: 0, bytes: 13 });
});

// Ten lines of nine bytes.
const LOG = Array.from({ length: 10 }, (_, line) => `line-${String(line).padStart(3, "0")}\n`).join("");

test.each([
    ["cuts at the last whole line, never mid-line", LOG, 0, 25, { content: "line-000\nline-001\n", offset: 0, bytes: 18 }],
    ["continues exactly where the last one ended", LOG, 18, 25, { content: "line-002\nline-003\n", offset: 18, bytes: 18 }],
    ["reads the tail for a negative offset, from a line's start to the end", LOG, -30, undefined, { content: "line-007\nline-008\nline-009\n", offset: 63, bytes: 27 }],
    ["never splits a multi-byte character", "🙂".repeat(20), 0, 10, { content: "🙂🙂", offset: 0, bytes: 8 }],
    ["keeps part of a line longer than itself rather than nothing", "x".repeat(500), 0, 100, { content: "x".repeat(100), offset: 0, bytes: 100 }],
    ["serves nothing past the end", "ok\n", 999, undefined, { content: "", offset: 3, bytes: 0 }],
])("a window %s", async (_what, content, offset, limit, expected) => {
    expect(await windowOf(content, offset, limit)).toEqual({ ...expected, size: Buffer.byteLength(content) });
});

// The raw route's validator: it must move whenever the bytes may have, or a browser keeps a stale picture forever.
test("an opened file's validator moves when it is rewritten, grows or is replaced, and its bytes stream whole", async () => {
    const dir = await diskTree({ "a.bin": "one", empty: "" });
    const path = join(dir, "a.bin");
    const first = await openWorkspaceFile(path);
    expect(first?.size).toBe(3);
    expect(await new Response(first?.body()).text()).toBe("one");
    expect((await openWorkspaceFile(path))?.tag).toBe(first?.tag);
    await writeFile(path, "two!");
    const grown = await openWorkspaceFile(path);
    expect(grown?.tag).not.toBe(first?.tag);
    await writeFile(join(dir, "b.bin"), "two!");
    await rename(join(dir, "b.bin"), path);
    expect((await openWorkspaceFile(path))?.tag).not.toBe(grown?.tag);
    expect(await new Response((await openWorkspaceFile(join(dir, "empty")))?.body()).text()).toBe("");
    expect([await openWorkspaceFile(dir), await openWorkspaceFile(join(dir, "missing"))]).toEqual([undefined, undefined]);
});

// A caller that reads, merges and writes back (the imported memory file, the workspace identity) must never be handed
// "absent" for a file that is there.
test("a read is undefined only for a missing path or a directory, and throws on any other failure", async () => {
    // A link to itself: a read that fails with ELOOP, not ENOENT, whoever runs the test.
    const dir = await diskTree({ "looped.md": { link: "looped.md" } });
    expect([await readWorkspaceFile(join(dir, "nope.md")), await readWorkspaceFile(dir), await readWorkspaceFileWindow(join(dir, "nope.md"))]).toEqual([undefined, undefined, undefined]);
    await expect(readWorkspaceFile(join(dir, "looped.md"))).rejects.toMatchObject({ code: "ELOOP" });
});

// Opened plainly, a pipe nobody writes to is waited on for good, and the wait holds one of the daemon's file threads.
test("a named pipe, or a link to one, is answered at once as not there to read, by both reads", async () => {
    const dir = await diskTree({ "linked.log": { link: "pipe.log" } });
    const pipe = join(dir, "pipe.log");
    execFileSync("mkfifo", [pipe]);
    const reads = Promise.all([pipe, join(dir, "linked.log")].flatMap((path) => [readWorkspaceFile(path), readWorkspaceFileWindow(path)]));
    try {
        expect(await Promise.race([reads, sleep(2_000).then(() => "still waiting")])).toEqual([undefined, undefined, undefined, undefined]);
    } finally {
        // Lets go of a read that did wait: a writer that comes and goes, opened here since the waits may hold every thread.
        closeSync(openSync(pipe, constants.O_RDWR | constants.O_NONBLOCK));
    }
});

// The daemon's one write of a workspace file (an editor save, the environment overlay) is whole or not at all, and a
// reader sees nothing else change: the mode, the owner, a link and its target stay as they were.
test("a write replaces a file whole and keeps its mode, the link it was reached through and its other names", async () => {
    const dir = await diskTree({ "run.sh": "old", "shared.txt": "old", "linked.sh": { link: "run.sh" } });
    await chmod(join(dir, "run.sh"), 0o750);
    await link(join(dir, "shared.txt"), join(dir, "other-name.txt"));
    await writeWorkspaceFile(join(dir, "run.sh"), "new");
    expect([await readFile(join(dir, "run.sh"), "utf8"), (await stat(join(dir, "run.sh"))).mode & 0o777]).toEqual(["new", 0o750]);
    await writeWorkspaceFile(join(dir, "linked.sh"), "newer");
    expect([await readFile(join(dir, "run.sh"), "utf8"), (await lstat(join(dir, "linked.sh"))).isSymbolicLink()]).toEqual(["newer", true]);
    await writeWorkspaceFile(join(dir, "shared.txt"), "new");
    expect(await readFile(join(dir, "other-name.txt"), "utf8")).toBe("new");
    await writeWorkspaceFile(join(dir, "made/deep/file.txt"), "hello");
    expect(await readFile(join(dir, "made/deep/file.txt"), "utf8")).toBe("hello");
    // No staging file left behind by any of them.
    expect((await readdir(dir)).toSorted()).toEqual(["linked.sh", "made", "other-name.txt", "run.sh", "shared.txt"]);
});

// Only root can hand a new inode back to another user; anywhere else this has nothing to show.
test.if(process.getuid?.() === 0)("a write run as root gives the file back to the user who owned it", async () => {
    const path = join(await diskTree({ "owned.txt": "before" }), "owned.txt");
    await chown(path, 1234, 1234);
    await writeWorkspaceFile(path, "after");
    expect(await stat(path)).toMatchObject({ uid: 1234, gid: 1234, size: 5 });
});
