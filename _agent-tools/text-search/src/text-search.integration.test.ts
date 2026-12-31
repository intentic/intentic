import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { STATE_DIR } from "@intentic/constants";
import { findText, scanText, TextPatternError } from "./text-search.js";
import { type RgRunner, runRg } from "./walk.js";

// The box's text search over a real tree with a real rg: which files the walk admits, how a scope narrows it, where the
// ceiling stops it, and its recoveries.

let parent: string;
let root: string;

const put = async (path: string, content: string): Promise<void> => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
};

beforeAll(async () => {
    parent = await mkdtemp(join(tmpdir(), "text-search-"));
    root = join(parent, "work");
    await put(".gitignore", "*.log\n/build/\n");
    await put("app/src/widget.ts", "export const needle = 1;\n");
    await put("app/src/widget.test.ts", "needle in a test\n");
    await put("app/.gitignore", "generated/\n");
    await put("app/generated/out.ts", "needle generated\n");
    await put("app/notes.log", "needle logged\n");
    await put("build/bundle.js", "needle built\n");
    await put("node_modules/pkg/index.js", "needle installed\n");
    await put(".env.example", "NEEDLE=1\n");
    await put(`${STATE_DIR}/local/cache/derived/index.txt`, "needle in a cache\n");
    await put("docs/many.md", Array.from({ length: 60 }, (_, line) => `needle ${line}`).join("\n"));
    await put("refs/other/a.ts", "needle on the shelf\n");
});
afterAll(() => rm(parent, { recursive: true, force: true }));

const paths = async (options: Partial<Parameters<typeof scanText>[0]> = {}): Promise<string[]> =>
    (await scanText({ root, pattern: "needle", literal: true, ...options })).groups.map((group) => group.path);

test("the walk admits what the workspace tree does: .gitignore at any depth without a repository, dotfiles in, junk and the shelf out", async () => {
    expect(await paths()).toEqual([".env.example", "app/src/widget.test.ts", "app/src/widget.ts", "docs/many.md"]);
});

test("ignored widens into everything a .gitignore or the junk list names, and the floor still holds", async () => {
    const found = await paths({ ignored: true });
    expect(found).toContain("node_modules/pkg/index.js");
    expect(found).toContain("app/generated/out.ts");
    expect(found).toContain("app/notes.log");
    expect(found).toContain("build/bundle.js");
    expect(found.some((path) => path.startsWith(`${STATE_DIR}/`))).toBe(false);
});

test("a subtree narrows the walk and keeps the ignore files above it; a missing one finds nothing", async () => {
    const widgets = ["app/src/widget.test.ts", "app/src/widget.ts"];
    for (const given of [["app"], ["./app/src////"], ["app/notes.log", "app/src"]]) {
        expect({ given, found: await paths({ paths: given }) }).toEqual({ given, found: widgets });
    }
    // An ignored file or folder, one below an ignored folder, by a nested .gitignore, through the junk list or the shelf,
    // or by a detour.
    for (const given of ["app/notes.log", "build", "build/bundle.js", "app/generated", "node_modules/pkg", "refs/other", "app/../build"]) {
        expect({ given, found: await paths({ paths: [given] }) }).toEqual({ given, found: [] });
    }
    expect(await paths({ paths: ["app/notes.log"], ignored: true })).toEqual(["app/notes.log"]);
    expect(await paths({ paths: ["app/generated"], ignored: true })).toEqual(["app/generated/out.ts"]);
    expect(await paths({ paths: ["nowhere"] })).toEqual([]);
    expect(await paths({ paths: [] })).toEqual([]);
});

test("with a .gitignore above the root, a subtree is still narrowed and the rules above the root never apply", async () => {
    await writeFile(join(parent, ".gitignore"), "*.ts\n");
    try {
        expect(await paths({ paths: ["app"] })).toEqual(["app/src/widget.test.ts", "app/src/widget.ts"]);
        expect(await paths()).toContain("app/src/widget.ts");
    } finally {
        await rm(join(parent, ".gitignore"));
    }
});

test("the include box's globs select and exclude after the walk, so a glob never lets in what a .gitignore drops", async () => {
    expect(await paths({ globs: ["**/*.ts"] })).toEqual(["app/src/widget.test.ts", "app/src/widget.ts"]);
    expect(await paths({ globs: ["**/*.ts"], notGlobs: ["**/*.test.ts"] })).toEqual(["app/src/widget.ts"]);
    expect(await paths({ globs: ["**/*.log"] })).toEqual([]);
    // Anchored prefix globs narrow the walk while still honoring `.gitignore` and full glob matching.
    expect(await paths({ globs: ["./app/src/**"] })).toEqual(["app/src/widget.test.ts", "app/src/widget.ts"]);
    expect(await paths({ globs: ["./build/**"] })).toEqual([]);
    expect(await paths({ globs: ["./build/**"], ignored: true })).toEqual(["build/bundle.js"]);
    // `?` is one character, however many bytes it takes.
    await put("app/é.txt", "needle abroad\n");
    expect(await paths({ globs: ["?.txt"] })).toEqual(["app/é.txt"]);
    await rm(join(root, "app/é.txt"));
    // Unclosed bracket/brace globs are treated literally (never make rg exit 2).
    expect(await paths({ globs: ["app/[unclosed"] })).toEqual([]);
});

test("excluding a basename glob never prunes a directory whose name matches it", async () => {
    await put("dir.ts/inside.js", "needle in dir named like a file\n");
    try {
        expect(await paths({ notGlobs: ["**/*.ts"] })).toContain("dir.ts/inside.js");
    } finally {
        await rm(join(root, "dir.ts"), { recursive: true, force: true });
    }
});

test("with a .gitignore above the root, narrowing stays scoped to the target when no intermediate .gitignore sits between", async () => {
    await writeFile(join(parent, ".gitignore"), "*.ts\n");
    const seen: string[] = [];
    const run: RgRunner = (at, args, onLine, signal) => {
        seen.push(args.at(-1) ?? "");
        return runRg("rg", at, args, signal, onLine);
    };
    try {
        expect(await paths({ paths: ["docs"], run })).toEqual(["docs/many.md"]);
        expect(seen).toEqual(["docs"]);
        // When an intermediate directory has its own `.gitignore`, the walk still falls back and honors it.
        expect(await paths({ paths: ["app/src"] })).toEqual(["app/src/widget.test.ts", "app/src/widget.ts"]);
    } finally {
        await rm(join(parent, ".gitignore"));
    }
});

test("a file keeps fifty lines and says it had more; every match is spanned", async () => {
    const scan = await scanText({ root, pattern: "needle", literal: true, paths: ["docs"] });
    const [group] = scan.groups;
    expect(group?.hits).toHaveLength(50);
    expect(group?.capped).toBe(true);
    expect(group?.hits[0]).toEqual({ line: 1, text: "needle 0", spans: [{ start: 0, end: 6 }], tags: [{ kind: "text" }] });
    expect(scan.ceiling).toBe(false);
});

test("the ceiling stops the scan after the file it lands in, and each file is handed over as it completes", async () => {
    const streamed: string[] = [];
    const scan = await scanText({ root, pattern: "needle", literal: true, maxHits: 1, onGroup: (group) => streamed.push(group.path) });
    expect(scan.ceiling).toBe(true);
    expect(scan.groups).toHaveLength(1);
    expect(streamed).toEqual(scan.groups.map((group) => group.path));
});

test("case, whole words and patterns read as the box's switches say", async () => {
    expect(await paths({ caseSensitive: true, pattern: "NEEDLE" })).toEqual([".env.example"]);
    expect(await paths({ literal: false, pattern: "need(le|ful) \\d+" })).toEqual(["docs/many.md"]);
    expect(await paths({ word: true, pattern: "needl" })).toEqual([]);
});

test("a pattern rg cannot read runs as plain text, and grep-style escapes that matched nothing are rewritten", async () => {
    await put("app/open.txt", "needle (open\n");
    const literal = await findText({ root, pattern: "needle (", paths: ["app"] });
    expect(literal.note).toContain("ran as literal text");
    expect(literal.groups.map((group) => group.path)).toEqual(["app/open.txt"]);
    await rm(join(root, "app/open.txt"));
    const rewritten = await findText({ root, pattern: "needle \\(generated\\|in a\\)", paths: ["app"] });
    expect(rewritten.note).toContain("grep-style escapes rewritten");
    expect(rewritten.groups.map((group) => group.path)).toEqual(["app/src/widget.test.ts"]);
});

test("no glob leads the walk through a link, whether or not a .gitignore lies above the root", async () => {
    await mkdir(join(parent, "outside"));
    await writeFile(join(parent, "outside", "a.txt"), "needle outside\n");
    await symlink("../outside", join(root, "link"));
    try {
        expect(await paths({ globs: ["link/**"] })).toEqual([]);
        expect(await paths({ globs: ["./link/a.txt"], ignored: true })).toEqual([]);
        await writeFile(join(parent, ".gitignore"), "*.log\n");
        expect(await paths({ globs: ["link/**"] })).toEqual([]);
        expect(await paths({ paths: ["link"] })).toEqual([]);
    } finally {
        await Promise.all([".gitignore", "outside", "work/link"].map((path) => rm(join(parent, path), { recursive: true, force: true })));
    }
});

test("an aborted search rejects and leaves nothing running", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(scanText({ root, pattern: "needle", signal: controller.signal })).rejects.toThrow();
});

// A folder on someone's own disk is searched by the same walk under its caller's own rules, by an rg its caller runs.
describe("a caller with rules of its own", () => {
    test("what it admits stands in for the workspace's floor", async () => {
        const found = await paths({ ignored: true, admits: (path) => !path.startsWith("app/") });
        expect(found).toContain(`${STATE_DIR}/local/cache/derived/index.txt`);
        expect(found.some((path) => path.startsWith("app/"))).toBe(false);
    });

    test("a file it names is read though the walk leaves its kind out", async () => {
        expect(await paths({ prune: ["!.*"] })).not.toContain(".env.example");
        expect(await paths({ prune: ["!.*"], named: [".env.example"] })).toContain(".env.example");
    });

    test("its own way of running rg is used for the search and for telling a bad pattern", async () => {
        const ran: string[] = [];
        const run: RgRunner = (at, args, onLine, signal) => {
            ran.push(args.at(-1) ?? "");
            return runRg("rg", at, args, signal, onLine);
        };
        expect(await paths({ run, rgPath: "/no/such/rg" })).toContain("app/src/widget.ts");
        await expect(scanText({ root, pattern: "(needle", run })).rejects.toBeInstanceOf(TextPatternError);
        expect(ran).toEqual(["./", "./", "-"]);
    });
});
