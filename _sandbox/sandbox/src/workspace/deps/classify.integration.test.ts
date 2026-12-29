import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WorkspaceClassification } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { classifyWorkspace } from "./classify.js";
import { walkWorkspaceTree } from "../files/workspace-tree.js";
import { makePipe, unlessWaitingOn } from "../named-pipe.testing.js";

test("a walked tree is sorted by repo markers, magic bytes, extension and text, and what the walk ignores is left out", async () => {
    const root = await mkdtemp(join(tmpdir(), "classify-"));
    const files: Record<string, string | Buffer> = {
        "myrepo/package.json": "{}",
        "myrepo/src/index.ts": "export {};",
        "report.pdf": "%PDF-1.4\n1 0 obj<<>>endobj\n",
        // The bytes answer before the name does.
        "logo.txt": Buffer.from("GIF89a\u0001\u0000\u0001\u0000\u0000\u0000\u0000;"),
        "bundle.zip": Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]),
        "notes.md": "# notes",
        "READMEnoext": "just some plain text, no extension",
        "blob": Buffer.from([1, 2, 0, 3]),
        "node_modules/left-pad/index.js": "module.exports = 1;",
        ".gitignore": "*.log\n",
        "debug.log": "noise",
    };
    for (const [path, content] of Object.entries(files)) {
        await mkdir(join(root, path, ".."), { recursive: true });
        await writeFile(join(root, path), content);
    }
    const { classifications } = await classifyWorkspace(root, await walkWorkspaceTree(root));
    expect(Object.fromEntries(classifications.map(({ path, bucket }) => [path, bucket]))).toEqual({
        myrepo: "repositories",
        "report.pdf": "documents",
        "logo.txt": "media",
        "bundle.zip": "archives",
        "notes.md": "documents",
        READMEnoext: "documents",
        blob: "other",
        ".gitignore": "documents",
    });
});

// The walk lists a pipe as a file, and one whose name says nothing was opened to see whether it reads as text.
test("a named pipe, or a link to one, is sorted as neither text nor anything else, without waiting on it", async () => {
    const root = await mkdtemp(join(tmpdir(), "classify-pipe-"));
    const pipe = makePipe(join(root, "control"));
    await symlink("control", join(root, "linked"));
    const { classifications } = (await unlessWaitingOn([pipe], walkWorkspaceTree(root).then((tree) => classifyWorkspace(root, tree)))) as WorkspaceClassification;
    expect(classifications).toEqual([
        { path: "control", bucket: "other", reason: "unknown" },
        { path: "linked", bucket: "other", reason: "unknown" },
    ]);
});
