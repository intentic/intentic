import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export const plant = async (root: string, files: Record<string, string>): Promise<void> => {
    for (const [path, content] of Object.entries(files)) {
        await mkdir(dirname(join(root, path)), { recursive: true });
        await writeFile(join(root, path), content);
    }
};

/** A new directory holding `files`; the run's own temporary directory is removed with it. */
export const scaffold = async (files: Record<string, string>): Promise<string> => {
    const dir = await mkdtemp(join(tmpdir(), "repo-apps-"));
    await plant(dir, files);
    return dir;
};

export const pkg = (name: string, blocks: Record<string, unknown> = {}): string => JSON.stringify({ name, ...blocks });

export const workspaceYaml = (...globs: string[]): string => `packages:\n${globs.map((glob) => `  - "${glob}"\n`).join("")}`;
