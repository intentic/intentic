import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { changedFiles } from "./changed.js";

const made: string[] = [];
const fixture = (): string => {
    const dir = mkdtempSync(join(tmpdir(), "lsp-changed-"));
    made.push(dir);
    return dir;
};
afterEach(() => {
    for (const dir of made.splice(0)) {
        rmSync(dir, { recursive: true, force: true });
    }
});

const write = (root: string, files: Readonly<Record<string, string>>): void => {
    for (const [path, text] of Object.entries(files)) {
        mkdirSync(join(root, path, ".."), { recursive: true });
        writeFileSync(join(root, path), text);
    }
};

describe("the files a change touched", () => {
    const git = (cwd: string, ...args: string[]): void => {
        const run = spawnSync("git", args, { cwd, encoding: "utf8" });
        if (run.status !== 0) {
            throw new Error(run.stderr);
        }
    };

    const repository = (branch: string): string => {
        const root = fixture();
        git(root, "init", "-q", "-b", branch);
        git(root, "config", "user.email", "t@t");
        git(root, "config", "user.name", "t");
        return root;
    };
    const commitAll = (root: string): void => {
        git(root, "add", ".");
        git(root, "commit", "-qm", "work");
    };

    test("committed since the branch point, staged, unstaged, untracked and deleted, but not ignored", () => {
        const root = repository("main");
        write(root, { "a.ts": "1", "gone.ts": "1", "same.ts": "1", ".gitignore": "ignored.ts\n" });
        commitAll(root);
        git(root, "checkout", "-qb", "work");
        write(root, { "a.ts": "2", "committed.ts": "1" });
        commitAll(root);
        // main moves on after the branch point: none of its files are this change's.
        git(root, "checkout", "-q", "main");
        write(root, { "mainline.ts": "1" });
        commitAll(root);
        git(root, "checkout", "-q", "work");
        write(root, { "same.ts": "2", 'zażółć "x".ts': "1", "ignored.ts": "1" });
        rmSync(join(root, "gone.ts"));
        const found = changedFiles(root);
        expect(found).toMatchObject({ baseName: "the branch point with main" });
        expect("files" in found ? found.files.map((file) => file.slice(root.length + 1)) : found).toEqual([
            "a.ts",
            "committed.ts",
            "gone.ts",
            "same.ts",
            'zażółć "x".ts',
        ]);
    });

    test("with no main line, what is not committed yet", () => {
        const root = repository("trunk");
        write(root, { "a.ts": "1" });
        commitAll(root);
        write(root, { "a.ts": "2" });
        const found = changedFiles(root);
        expect(found).toMatchObject({ files: [join(root, "a.ts")] });
    });

    test("outside a repository it says so", () => {
        expect(changedFiles(fixture())).toEqual({ failure: expect.stringMatching(/is not inside a git repository$/u) });
    });
});
