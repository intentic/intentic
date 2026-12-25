import { existsSync } from "node:fs";
import { mkdir, readFile, stat, symlink, utimes } from "node:fs/promises";
import { join } from "node:path";
import { IGNORED_OUTPUTS_LISTED } from "@intentic/sandbox-contract/schemas/git/git";
import { newRepo, sh, tempDir, write } from "../git.testing.js";
import { copyIntoMain, ignoredOutputsOf, namedIgnoredOutputs } from "./ignored-outputs.js";

// Against real git and a real worktree: what an ignore rule hides is git's answer, and whose file it is is the main
// tree's, so no stub could say either.

// A main tree and a conversation's copy of it cut as a worktree, which holds the tracked files and nothing ignored.
const setup = async (): Promise<{ main: string; copy: string; outside: string }> => {
    const base = await tempDir();
    const ignore = "out/\ndist/\ntarget/\n*.mp4\nnode_modules/\n__pycache__/\n*.log\n.env\n.cache/\n";
    const main = await newRepo(join(base, "main"), { ".gitignore": ignore, "src/app.ts": "export {};\n" });
    await sh(main, "worktree", "add", "-q", "-b", "agent/c1", join(base, "copy"));
    await mkdir(join(base, "outside"));
    return { main, copy: join(base, "copy"), outside: join(base, "outside") };
};

const listed = async (copy: string, main: string, skip: readonly string[] = []): Promise<string[]> =>
    (await ignoredOutputsOf(copy, main, skip)).paths.map(({ path, kind, bytes }) => `${kind} ${path} ${bytes}`);

test("lists the ignored files a person opens that main lacks or holds differently, in an ignored folder and in a new one", async () => {
    const { main, copy } = await setup();
    await write(main, { "out/same.pdf": "same bytes", "out/edited.csv": "version A", "out/grown.pdf": "short" });
    await write(copy, {
        "out/same.pdf": "same bytes",
        "out/grown.pdf": "longer than before",
        // Same size, other bytes, other time: only a read tells them apart.
        "out/edited.csv": "version B",
        "out/plates/one.PNG": "1",
        "out/nested/theirs.png": "a repository inside it",
        // A new folder git would add, holding a file an ignore rule names: `ls-files --directory` drops this one.
        "renders/notes.md": "# notes\n",
        "renders/cut.mp4": "mp4",
        // A two-part extension, beside the one a build writes with every bundle.
        "dist/site.tar.gz": "tar",
        "dist/bundle.js.gz": "gz",
    });
    await utimes(join(copy, "out/edited.csv"), new Date(2_000_000_000_000), new Date(2_000_000_000_000));
    expect(await listed(copy, main, ["out/nested"])).toEqual([
        "new dist/site.tar.gz 3",
        "changed out/edited.csv 9",
        "changed out/grown.pdf 18",
        "new out/plates/one.PNG 1",
        "new renders/cut.mp4 3",
    ]);
});

test("build output, dependencies, hidden files, caches, logs, links and other checkouts are never listed", async () => {
    const { main, copy, outside } = await setup();
    await write(outside, { "secret.png": "not yours" });
    await write(copy, {
        "node_modules/left-pad/logo.png": "x",
        "out/node_modules/dep/logo.png": "x",
        "tools/__pycache__/plot.png": "x",
        ".env": "TOKEN=1\n",
        ".cache/blob.png": "x",
        "out/.hidden/kept.png": "x",
        "out/run.log": "x",
        "out/sub/.git": "gitdir: elsewhere\n",
        "out/sub/inside.png": "x",
        "dist/index.js": "x",
        "dist/index.js.map": "{}",
        "out/report.json": "{}",
        // Cargo's `target/`: tagged as a cache, so not even the binary it built is entered.
        "target/CACHEDIR.TAG": "Signature: 8a477f597d28d172789f06886806bc55\n",
        "target/release/app.exe": "MZ",
        "out/kept.png": "kept",
    });
    await symlink(outside, join(copy, "out", "linked"));
    await symlink(join(outside, "secret.png"), join(copy, "out", "secret.png"));
    expect(await listed(copy, main)).toEqual(["new out/kept.png 4"]);
});

test("a render's worth of frames is listed up to the ceiling and counted past it", async () => {
    const { main, copy } = await setup();
    await write(copy, Object.fromEntries(Array.from({ length: IGNORED_OUTPUTS_LISTED + 15 }, (_, index) => [`out/frame-${String(index).padStart(4, "0")}.png`, "x"])));
    const { paths, more } = await ignoredOutputsOf(copy, main, []);
    expect([paths.length, paths[0]?.path, more]).toEqual([IGNORED_OUTPUTS_LISTED, "out/frame-0000.png", 15]);
});

test("copying puts the bytes at the same path in main, never in git's index, and the listing then drops it", async () => {
    const { main, copy } = await setup();
    await write(main, { "out/old.csv": "version A" });
    await write(copy, { "out/deep/film.mp4": "film", "out/old.csv": "version B, longer" });
    const paths = ["out/deep/film.mp4", "out/old.csv"];
    const { named, ...rest } = await namedIgnoredOutputs(copy, main, paths, []);
    expect(named).toEqual([
        { path: "out/deep/film.mp4", kind: "new", bytes: 4 },
        { path: "out/old.csv", kind: "changed", bytes: 17 },
    ]);
    expect(rest).toEqual({ outside: [], not: [], same: [] });
    await copyIntoMain(copy, main, named);

    expect([await readFile(join(main, "out/deep/film.mp4"), "utf8"), await readFile(join(main, "out/old.csv"), "utf8")]).toEqual(["film", "version B, longer"]);
    // The source's time, which is how the listing knows the two for the same file without reading.
    expect(Math.trunc((await stat(join(main, "out/old.csv"))).mtimeMs)).toBe(Math.trunc((await stat(join(copy, "out/old.csv"))).mtimeMs));
    expect(await sh(main, "status", "--porcelain", "--untracked-files=all")).toBe("");
    expect(existsSync(join(copy, "out/deep/film.mp4"))).toBe(true);
    expect(await listed(copy, main)).toEqual([]);
    expect(await namedIgnoredOutputs(copy, main, paths, [])).toEqual({ outside: [], not: [], same: paths, named: [] });
});

test("a path that leaves the repository is refused on either side, and one that is no ignored output is named as such", async () => {
    const { main, copy, outside } = await setup();
    await write(outside, { "secret.png": "not yours" });
    await symlink(outside, join(copy, "out"));
    await write(copy, { "renders/cut.mp4": "mp4", "src/app.ts": "changed\n", "dist/index.js": "x", "docs/diagram.png": "png" });
    await mkdir(join(main, "renders"));
    await symlink(join(outside, "secret.png"), join(main, "renders", "cut.mp4"));
    // Of a deliverable's type, but tracked: git does not ignore it, so no copy beside git is its way to main.
    await sh(copy, "add", "docs/diagram.png");

    const outsidePaths = ["../outside/secret.png", "/etc/passwd", "out/secret.png", "renders/cut.mp4"];
    const not = ["src/app.ts", ".env", "dist/index.js", "docs/diagram.png"];
    expect(await namedIgnoredOutputs(copy, main, [...outsidePaths, ...not], [])).toEqual({ outside: outsidePaths, not, same: [], named: [] });
});
