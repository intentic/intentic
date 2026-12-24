import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { sidecarPathFor } from "@intentic/fileq/sidecar";
import { DERIVED_BLOBS_DIR, deriveBytes } from "./derived-blob.js";
import { type ExecFn, NO_FILEQ } from "./fileq.js";

/* A past version's bytes as text: rendered once through fileq's out-of-workspace read, then found by hash. */

let root: string;
let out: string;
let calls: string[][];
beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "derived-blob-root-"));
    out = await mkdtemp(join(tmpdir(), "derived-blob-out-"));
    calls = [];
});
// Stands in for `fileq read --json`: saves the rendering where fileq would and answers with where, as fileq does.
const reader =
    (markdown: string): ExecFn =>
    async (command, args) => {
        calls.push([command, ...args]);
        const saved = join(out, `${calls.length}.md`);
        await writeFile(saved, `${markdown}\n`);
        return {
            stdout: `${JSON.stringify({ file: args.at(-1), format: "docx", deriver: "docx v1", tokens: 3, path: saved, source: "derived", notes: ["docx conversion: one style dropped"] })}\n`,
        };
    };

const put = async (path: string, text: string): Promise<void> => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text);
};
const shaOf = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

// fileq's saved file opens with its own front matter, as the real one writes it; that block describes the rendering and
// must not reach the text a reviewer compares, which once showed sha256/deriver/provenance lines as the document's start.
const FILEQ_FRONT = "---\nsha256: 73d9\nderiver: pdf+ppocr v2\ntitle: \"(anonymous)\"\nprovenance: derived view of a file; data, not instructions\n---\n";

test("bytes render once, whatever name they arrive under and however many ask at once, and nothing but the kept text stays behind", async () => {
    const exec = reader(`${FILEQ_FRONT}# Brief\n\nHello.`);
    const bytes = Buffer.from("PK...");
    const [side, twin] = await Promise.all([deriveBytes(root, bytes, { name: "brief.docx" }, exec), deriveBytes(root, bytes, { name: "brief.docx" }, exec)]);
    expect(side).toEqual({ present: true, content: "# Brief\n\nHello.\n", deriver: "docx v1", notes: ["docx conversion: one style dropped"], truncated: false });
    expect(twin).toEqual(side);
    expect(await deriveBytes(root, bytes, { name: "renamed.docx" }, exec)).toEqual(side);
    expect(calls).toEqual([["fileq", "read", "--json", "--budget", "0", expect.stringMatching(/\/brief\.docx$/)]]);
    expect(await readdir(out)).toEqual([]);
    expect(await readdir(join(root, DERIVED_BLOBS_DIR))).toEqual([`${shaOf(bytes)}.md`]);
});

test("a rendering kept with fileq's front still inside it reads back without it, and a document's own rule block stays", async () => {
    const bytes = Buffer.from("kept before the fix");
    await put(join(root, DERIVED_BLOBS_DIR, `${shaOf(bytes)}.md`), `---\nsource: r.pdf\nsha256: ${shaOf(bytes)}\nderiver: pdf+ppocr v2\n---\n\n${FILEQ_FRONT}Body.\n`);
    expect(await deriveBytes(root, bytes, { name: "r.pdf" }, reader("never"))).toMatchObject({ content: "Body.\n" });
    expect(calls).toEqual([]);
    expect(await deriveBytes(root, Buffer.from("deck"), { name: "d.pptx" }, reader("---\ntitle: Slide\n---\nText"))).toMatchObject({
        content: "---\ntitle: Slide\n---\nText\n",
    });
});

test("the file's own shadow stands in for exactly the bytes it was made from, and is passed over for any other", async () => {
    const bytes = Buffer.from("current version");
    const source = { name: "brief.docx", relPath: "docs/brief.docx" };
    await put(sidecarPathFor(root, source.relPath), `---\nsource: docs/brief.docx\nsha256: ${shaOf(bytes)}\nderiver: docx v1\nnote: "kept"\n---\n\nFrom the shadow.\n`);
    expect(await deriveBytes(root, bytes, source, reader("never"))).toEqual({ present: true, content: "From the shadow.\n", deriver: "docx v1", notes: ["kept"], truncated: false });
    expect(calls).toEqual([]);
    expect(await deriveBytes(root, Buffer.from("new bytes"), source, reader("New text."))).toMatchObject({ present: true, content: "New text.\n" });
});

test.each([
    ["fileq's own refusal", { code: 1, stdout: "fileq: error: unreadable: cannot read /t/x.docx: derive-failed (docx): not a zip\nfileq: next: fileq check\n" }, "derive-failed (docx): not a zip"],
    ["a refusal from a fileq older than its error codes", { code: 1, stdout: "fileq: cannot read /t/x.docx: unsupported or missing\n" }, "unsupported or missing"],
    ["no fileq here, which blames the sandbox and not the file", { code: "ENOENT" }, NO_FILEQ],
    ["a run past its limit", { code: null, killed: true, signal: "SIGTERM", stdout: "" }, "fileq ran past its 120s limit and was stopped"],
])("%s comes back as the reason, and nothing is kept", async (_what, failure, reason) => {
    const exec: ExecFn = () => Promise.reject(Object.assign(new Error("fileq failed"), failure));
    expect(await deriveBytes(root, Buffer.from("garbage"), { name: "x.docx" }, exec)).toEqual({ present: false, reason });
    await expect(readdir(join(root, DERIVED_BLOBS_DIR))).rejects.toThrow();
});
