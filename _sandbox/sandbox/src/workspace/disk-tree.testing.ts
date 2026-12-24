import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// A folder on disk as a suite describes it: `"src/a.ts": "text"` is a file, `"empty/": ""` a folder with nothing in it,
// and `{ link }` a symlink with that text. Written under `root`, or a temp folder of its own. Not part of the build.
export const diskTree = async (entries: Readonly<Record<string, string | Uint8Array | { readonly link: string }>>, root?: string): Promise<string> => {
    const at = root ?? (await mkdtemp(join(tmpdir(), "disk-tree-")));
    for (const [path, content] of Object.entries(entries)) {
        const absPath = join(at, path);
        if (path.endsWith("/")) {
            await mkdir(absPath, { recursive: true });
            continue;
        }
        await mkdir(dirname(absPath), { recursive: true });
        await (typeof content === "object" && "link" in content ? symlink(content.link, absPath) : writeFile(absPath, content));
    }
    return at;
};
