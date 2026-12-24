import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { diskTree } from "../disk-tree.testing.js";
import { UploadTooLargeError, writeWorkspaceFileStream } from "./workspace-files-upload.js";

const bodyOf = (text: string): ReadableStream<Uint8Array> => new Blob([text]).stream();

test("a body lands whole, and later parts at their offset, a re-sent one over itself", async () => {
    const target = join(await diskTree({}), "nested/deep/file.bin");
    await writeWorkspaceFileStream(target, bodyOf("abc"), 6);
    await writeWorkspaceFileStream(target, bodyOf("def"), 6, 3);
    await writeWorkspaceFileStream(target, bodyOf("xyz"), 6, 3);
    expect(await readFile(target, "utf8")).toBe("abcxyz");
    // The offset counts against the limit, and a later part that fails keeps what the earlier ones wrote.
    await expect(writeWorkspaceFileStream(target, bodyOf("pq"), 6, 5)).rejects.toBeInstanceOf(UploadTooLargeError);
    expect(await readFile(target, "utf8")).toStartWith("abcxy");
});

// A chunked upload declares no length, so the route's header check never sees it; the writer's count is the cap. This
// body never ends: the write must stop as the count passes the limit, rather than buffer or write it whole.
test("an endless body is cut at the limit and leaves nothing on disk", async () => {
    const dir = await diskTree({});
    let pulled = 0;
    const endless = new ReadableStream<Uint8Array>({
        pull(controller) {
            pulled += 4096;
            controller.enqueue(new Uint8Array(4096));
        },
    });
    await expect(writeWorkspaceFileStream(join(dir, "endless.bin"), endless, 64 * 1024)).rejects.toBeInstanceOf(UploadTooLargeError);
    expect(await readdir(dir)).toEqual([]);
    expect(pulled).toBeLessThan(64 * 1024 + 32 * 4096);
});

test("an upload over an existing file replaces it only once it is whole: cut off or too large, the file there stays", async () => {
    const dir = await diskTree({ "report.docx": "the only copy" });
    const target = join(dir, "report.docx");
    const cutOff = new ReadableStream<Uint8Array>({
        pull(controller) {
            controller.enqueue(new TextEncoder().encode("half"));
            controller.error(new Error("connection reset"));
        },
    });
    await expect(writeWorkspaceFileStream(target, cutOff, 1024)).rejects.toThrow("connection reset");
    await expect(writeWorkspaceFileStream(target, bodyOf("x".repeat(2048)), 1024)).rejects.toBeInstanceOf(UploadTooLargeError);
    expect(await readFile(target, "utf8")).toBe("the only copy");
    await writeWorkspaceFileStream(target, bodyOf("v2"), 1024);
    expect(await readFile(target, "utf8")).toBe("v2");
    expect(await readdir(dir)).toEqual(["report.docx"]);
});
