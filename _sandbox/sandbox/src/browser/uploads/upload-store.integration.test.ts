import { mkdtempSync, readFileSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sweepUploads, UploadRefused, uploadedFiles, uploadPath, writeUploadPart } from "./upload-store.js";

/* The uploads folder on a real temp tree: parts land in place, a file past its cap is refused and removed, the folder as
   a whole is capped, an old upload is swept, and nothing either side sends can put a file anywhere else. */

const LIMITS = { fileBytes: 10, totalBytes: 15, keepMs: 1000 };

let root: string;
beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "browser-uploads-test-"));
});
afterEach(() => {
    rmSync(root, { recursive: true, force: true });
});

const part = (id: string, text: string, offset = 0): Promise<string> => writeUploadPart({ id, name: `${id}.txt`, offset, body: new Blob([text]).stream() }, root, LIMITS);

test("parts are written where their offsets say", async () => {
    const path = await part("upload-one", "hello");
    await part("upload-one", " you", 5);
    expect(readFileSync(path, "utf8")).toBe("hello you");
    expect(await uploadedFiles(["upload-one"], root)).toEqual([path]);
});

test("a file past its cap is refused and leaves nothing, in one part or a later one; so is a later part with no first", async () => {
    await expect(part("upload-big", "x".repeat(11))).rejects.toMatchObject({ status: 413 });
    await expect(uploadedFiles(["upload-big"], root)).rejects.toThrow(UploadRefused);
    await part("upload-two", "x".repeat(8));
    await expect(part("upload-two", "xxx", 8)).rejects.toMatchObject({ status: 413 });
    await expect(part("upload-none", "x", 4)).rejects.toMatchObject({ status: 404 });
});

test("an upload is refused once the folder holds its total, and an old one is swept out of it", async () => {
    await part("upload-old", "x".repeat(10));
    await part("upload-new", "x".repeat(5));
    await expect(part("upload-over", "x")).rejects.toMatchObject({ status: 507 });
    const past = (Date.now() - 5000) / 1000;
    utimesSync(join(root, "upload-old"), past, past);
    await sweepUploads(Date.now(), root, LIMITS);
    await expect(uploadedFiles(["upload-old"], root)).rejects.toThrow(UploadRefused);
    expect(await uploadedFiles(["upload-new"], root)).toEqual([join(root, "upload-new", "upload-new.txt")]);
});

test.each(["../etc", "short", "a/b/c/d/e", "abcd1234/..", "x".repeat(65), "abc 1234"])("an id that is not one plain segment is refused: %s", (id) => {
    expect(() => uploadPath(root, id, "file.txt")).toThrow(UploadRefused);
});

test.each([
    ["Quarterly report (final).pdf", "Quarterly report (final).pdf"],
    ["../../etc/passwd", "_.._etc_passwd"],
    ["..", "download"],
    ["", "download"],
    [".bashrc", "bashrc"],
    ["a\\b\u0000c", "a_b_c"],
    ["a".repeat(300), "a".repeat(200)],
])("a name cannot climb out, hide or run long: %s", (name, safe) => {
    expect(uploadPath(root, "abcd1234", name)).toBe(join(root, "abcd1234", safe));
});
