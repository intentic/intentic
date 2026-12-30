import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { workspaceMapNote, workspaceMapOf } from "./workspace-map.js";

// Pins properties nobody would notice breaking without a test: the starting position decides what's mapped, shape rules
// key on structure not naming, a purpose is never invented, and the budget sheds whole areas rather than truncating
// silently.

const dirs: string[] = [];

const scaffold = async (files: Record<string, string>): Promise<string> => {
    const dir = await mkdtemp(join(tmpdir(), "workspace-map-"));
    dirs.push(dir);
    for (const [path, content] of Object.entries(files)) {
        await mkdir(join(dir, path, ".."), { recursive: true });
        await writeFile(join(dir, path), content);
    }
    return dir;
};

afterEach(async () => {
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const pkg = (name: string, description?: string): string => JSON.stringify({ name, ...(description === undefined ? {} : { description }) });
const named = (map: { areas: readonly { name: string }[] } | undefined): string[] => (map?.areas ?? []).map((area) => area.name);

test("areas are the project's own top-level directories, biggest first", async () => {
    const root = await scaffold({
        ".git/HEAD": "ref: refs/heads/main\n",
        "server/a.py": "",
        "server/b.py": "",
        "server/c.py": "",
        "client/a.tsx": "",
        "client/b.tsx": "",
        "docs/guide.md": "",
    });

    const map = workspaceMapOf({ root, cwd: root });

    expect(named(map)).toEqual(["server", "client", "docs"]);
    expect(map?.areas[0]).toMatchObject({ files: 3, kinds: ["py"] });
});

test("the map is rooted at the project the run starts in, not at the workspace", async () => {
    const root = await scaffold({
        "toolbox/notes.md": "",
        "shop/.git/HEAD": "ref: refs/heads/main\n",
        "shop/checkout/a.ts": "",
        "shop/checkout/b.ts": "",
        "shop/catalog/a.ts": "",
    });

    // Standing two levels inside `shop`: project is `shop`; the workspace's other entries are named, not mapped.
    const map = workspaceMapOf({ root, cwd: join(root, "shop/checkout") });

    expect(map?.project).toBe("shop");
    expect(named(map)).toEqual(["checkout", "catalog"]);
    expect(map?.siblings).toEqual(["toolbox"]);
    expect(map?.areas.find((area) => area.name === "checkout")?.here).toBe(true);
    expect(map?.areas.find((area) => area.name === "catalog")?.here).toBe(false);
});

test("a repository that IS a shelf promotes its packages to areas", async () => {
    const root = await scaffold({
        ".git/HEAD": "ref: refs/heads/main\n",
        "README.md": "# monorepo\n",
        "packages/api/package.json": pkg("@x/api", "HTTP surface"),
        "packages/web/package.json": pkg("@x/web"),
        "packages/cli/package.json": pkg("@x/cli"),
    });

    const map = workspaceMapOf({ root, cwd: root });

    expect(named(map)).toEqual(["packages/api", "packages/cli", "packages/web"]);
    expect(map?.areas.find((area) => area.name === "packages/api")?.purpose).toBe("HTTP surface");
});

test("a project wrapped in one folder maps that folder's directories, from the root or from inside it", async () => {
    const files = {
        ".git/HEAD": "ref: refs/heads/main\n",
        "AGENTS.md": "",
        "refs/cloned/a.rs": "",
        "integra/Cargo.toml": "[workspace]\n",
        "integra/crates/kernel/Cargo.toml": "[package]\n",
        "integra/crates/kernel/lib.rs": "",
        "integra/crates/render/Cargo.toml": "[package]\n",
        "integra/crates/render/lib.rs": "",
        "integra/crates/ui/Cargo.toml": "[package]\n",
        "integra/crates/ui/lib.rs": "",
        "integra/games/shinobi/package.json": pkg("shinobi"),
        "integra/scripts/run.sh": "",
    };
    const root = await scaffold(files);

    const top = workspaceMapOf({ root, cwd: root });
    const inside = workspaceMapOf({ root, cwd: join(root, "integra") });

    expect(named(top)).toEqual(["integra/crates", "integra/games", "integra/scripts"]);
    expect(named(inside)).toEqual(["integra/crates", "integra/games", "integra/scripts"]);
    // Standing in the wrapper is standing nowhere in particular: the area holding most of the project still opens.
    expect(inside?.areas[0]?.children.map((child) => child.name)).toEqual([
        "integra/crates/kernel",
        "integra/crates/render",
        "integra/crates/ui",
    ]);
    expect(workspaceMapNote({ root, cwd: root })).toContain("integra/crates");
});

test("a shelf among real areas stays one line, and opens only when the run is inside it", async () => {
    const files = {
        ".git/HEAD": "ref: refs/heads/main\n",
        "docs/a.md": "",
        "docs/b.md": "",
        "docs/c.md": "",
        "docs/d.md": "",
        "infra/main.tf": "",
        "packages/api/package.json": pkg("@x/api", "HTTP surface"),
        "packages/web/package.json": pkg("@x/web"),
        "packages/cli/package.json": pkg("@x/cli"),
    };
    const outside = await scaffold(files);
    const inside = await scaffold(files);

    const shut = workspaceMapOf({ root: outside, cwd: outside });
    const open = workspaceMapOf({ root: inside, cwd: join(inside, "packages/web") });

    expect(named(shut)).toEqual(["docs", "packages", "infra"]);
    expect(named(open)).toEqual(["docs", "packages", "infra"]);
    expect(shut?.areas.find((area) => area.name === "packages")).toMatchObject({ packages: 3, children: [] });
    expect(open?.areas.find((area) => area.name === "packages")?.children.map((child) => child.name)).toEqual([
        "packages/api",
        "packages/cli",
        "packages/web",
    ]);
    expect(open?.areas.find((area) => area.name === "packages")?.children.find((child) => child.name === "packages/web")?.here).toBe(true);
});

test("at the project root the area holding most of the project is opened up", async () => {
    const root = await scaffold({
        ".git/HEAD": "ref: refs/heads/main\n",
        // Its own manifest makes this an area, not a shelf of packages.
        "app/package.json": pkg("app", "The product"),
        "app/server/a.ts": "",
        "app/server/b.ts": "",
        "app/server/c.ts": "",
        "app/ui/a.tsx": "",
        "app/ui/b.tsx": "",
        "notes/one.md": "",
    });

    const map = workspaceMapOf({ root, cwd: root });

    expect(named(map)).toEqual(["app", "notes"]);
    expect(map?.areas[0]?.children.map((child) => child.name)).toEqual(["app/server", "app/ui"]);
    expect(map?.areas[0]?.children[0]).toMatchObject({ files: 3, kinds: ["ts"], here: false });
    expect(map?.areas[0]?.here).toBe(false);
});

// The note-wide budget could otherwise let one area's forty subdirectories crowd out the rest of the note; children are
// capped independently.
test("an opened area lists at most a dozen children and counts the rest out loud", async () => {
    const root = await scaffold({
        ".git/HEAD": "ref: refs/heads/main\n",
        "notes/one.md": "",
        ...Object.fromEntries(Array.from({ length: 20 }, (_, index) => [`app/part-${index}/file.ts`, ""])),
    });

    const map = workspaceMapOf({ root, cwd: root });
    const note = workspaceMapNote({ root, cwd: root });

    expect(map?.areas[0]?.children).toHaveLength(12);
    expect(map?.areas[0]?.childrenOmitted).toBe(8);
    expect(note).toContain("… and 8 more in app");
});

test("the current package survives both the child limit and a crowded note", async () => {
    const root = await scaffold({
        ".git/HEAD": "",
        "packages/z-small/package.json": pkg("z-small"),
        ...Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`packages/large-${"x".repeat(90)}-${i}/package.json`, pkg("large")])),
        ...Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`other-${i}/a.ts`, ""])),
    });
    const input = { root, cwd: join(root, "packages/z-small") };
    const shelf = workspaceMapOf(input)?.areas.find((area) => area.name === "packages");
    expect(shelf?.children).toHaveLength(12);
    expect(shelf?.children.find((child) => child.here)?.name).toBe("packages/z-small");
    const note = workspaceMapNote(input);
    expect(note).toMatch(/packages\/z-small +1 file .*← you are here/);
    expect(note?.length).toBeLessThanOrEqual(1_400);
    const listed = note?.match(/^ +packages\//gm)?.length ?? 0;
    expect(note).toContain(`… and ${21 - listed} more in packages`);
});

test("a long sibling list cannot crowd out a nested project or overflow the budget", async () => {
    const root = await scaffold({
        "shop/.git/HEAD": "",
        "shop/api/a.ts": "",
        "shop/web/b.ts": "",
        ...Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`another-project-under-this-root-${i}/a.ts`, ""])),
    });
    const note = workspaceMapNote({ root, cwd: join(root, "shop/api") });
    expect(note).toMatch(/api +1 file .*← you are here/);
    const siblings = note?.match(/another-project-under-this-root-\d+\//g)?.length ?? 0;
    expect(siblings).toBeGreaterThan(0);
    expect(note).toContain(`… and ${80 - siblings} more`);
    expect(note?.length).toBeLessThanOrEqual(1_400);
});

// 2026-12-29: this workspace's own map gave up the names of nine folders beside the project to keep one more purpose line.
test("a few siblings are named in a note too long for every purpose", async () => {
    const root = await scaffold({
        "shop/.git/HEAD": "",
        ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`shop/area-${i}/package.json`, pkg(`area-${i}`, `What area ${i} is for, ${"in a few more words ".repeat(4)}`)])),
        ...Object.fromEntries(["docs", "infra", "marketing", "video"].map((name) => [`${name}/a.md`, ""])),
    });
    const note = workspaceMapNote({ root, cwd: join(root, "shop") });
    expect(note).toContain("Also under the workspace root: docs/, infra/, marketing/, video/");
    expect(note?.match(/What area/g)?.length).toBeLessThan(12);
    expect(note?.length).toBeLessThanOrEqual(1_400);
});

test("a bounded walk labels partial file counts", async () => {
    const root = await scaffold({ "app/main.ts": "", "app/a/b/c/d/e/deep.ts": "", "notes/readme.md": "" });
    expect(workspaceMapNote({ root, cwd: root })).toMatch(/app +1\+ files/);
});

test("a purpose is read from whatever manifest the ecosystem uses, and a README when there is none", async () => {
    const root = await scaffold({
        ".git/HEAD": "ref: refs/heads/main\n",
        "node-thing/package.json": pkg("thing", "A node thing"),
        "node-thing/a.ts": "",
        "rust-thing/Cargo.toml": '[package]\nname = "rust-thing"\ndescription = "A rust thing"\n',
        "rust-thing/a.rs": "",
        "py-thing/pyproject.toml": '[project]\nname = "py-thing"\ndescription = "A python thing"\n',
        "py-thing/a.py": "",
        "go-thing/go.mod": "module github.com/acme/go-thing\n\ngo 1.22\n",
        "go-thing/a.go": "",
        // No manifest: purpose is the README's first line of prose, after the title, badges, and block quote.
        "read-thing/README.md":
            "# read-thing\n\n[![build](https://img.shields.io/x.svg)](https://ci.example)\n\n> a pull quote\n\nA documented thing.\n",
        "read-thing/a.md": "",
        // Nothing to say, and an empty purpose is the answer, not a guess.
        "quiet-thing/a.txt": "",
    });

    const purposes = Object.fromEntries((workspaceMapOf({ root, cwd: root })?.areas ?? []).map((area) => [area.name, area.purpose]));

    expect(purposes).toEqual({
        "node-thing": "A node thing",
        "rust-thing": "A rust thing",
        "py-thing": "A python thing",
        "go-thing": "Go module acme/go-thing",
        "read-thing": "A documented thing.",
        "quiet-thing": "",
    });
});

test("build output, dependencies and the workspace's reserved directories are not areas", async () => {
    const root = await scaffold({
        "src/a.ts": "",
        "lib/b.ts": "",
        "node_modules/dep/index.js": "",
        "dist/bundle.js": "",
        ".cache/x": "",
        // Reserved only at the workspace's top level: the reference shelf and the public outbox.
        "refs/cloned-repo/a.ts": "",
        "public/report.html": "",
    });

    // Sorted here since these two tie in size; alphabetical tie-break is a ranking detail, not an area rule.
    expect(named(workspaceMapOf({ root, cwd: root })).toSorted()).toEqual(["lib", "src"]);
});

test("what a .gitignore ignores is neither an area nor counted, at whatever depth the .gitignore sits", async () => {
    const root = await scaffold({
        ".git/HEAD": "ref: refs/heads/main\n",
        ".gitignore": "/logs\n",
        "logs/a.log": "",
        "logs/b.log": "",
        "logs/c.log": "",
        "game/.gitignore": "/target\n*.snap\n!keep.snap\n",
        "game/Cargo.toml": "[workspace]\n",
        "game/target/debug/a.o": "",
        "game/target/debug/b.o": "",
        "game/target/debug/c.o": "",
        "game/crates/a.rs": "",
        "game/crates/b.rs": "",
        "game/crates/old.snap": "",
        "game/crates/keep.snap": "",
        "game/scripts/run.sh": "",
    });

    const map = workspaceMapOf({ root, cwd: root });

    expect(named(map)).toEqual(["game/crates", "game/scripts"]);
    expect(map?.areas[0]).toMatchObject({ files: 3, kinds: ["rs", "snap"] });
});

test("nothing worth saying yields no note at all", async () => {
    const bare = await scaffold({ "only/a.ts": "" });
    const empty = await scaffold({ "README.md": "# nothing here\n" });

    expect(workspaceMapOf({ root: bare, cwd: bare })).toBeUndefined();
    expect(workspaceMapNote({ root: empty, cwd: empty })).toBeUndefined();
    // A path that is not there is an ordinary outcome, never a throw: this is help nobody asked for on this turn.
    expect(workspaceMapNote({ root: join(bare, "gone"), cwd: join(bare, "gone") })).toBeUndefined();
});

test("the note holds its budget by shedding detail, and says how much it shed", async () => {
    const files: Record<string, string> = { ".git/HEAD": "ref: refs/heads/main\n" };
    for (let i = 0; i < 60; i += 1) {
        files[`area-${String(i).padStart(2, "0")}/package.json`] = pkg(
            `@x/a${i}`,
            `The ${i}th area of a rather large repository, described at some length`,
        );
        files[`area-${String(i).padStart(2, "0")}/a.ts`] = "";
    }
    const root = await scaffold(files);

    const note = workspaceMapNote({ root, cwd: root });

    expect(note?.length).toBeLessThanOrEqual(1_400);
    // What was dropped is counted out loud: the list must never merely stop.
    expect(note).toMatch(/not listed|and \d+ more/);
});

test("a purpose is its first sentence, without markup, cut at a clause rather than mid-word", async () => {
    const root = await scaffold({
        ".git/HEAD": "ref: refs/heads/main\n",
        "intro/README.md": "# intro\n\nRun several agents side by side, each on its own worktree.<br>\nSecond sentence.\n",
        "intro/a.ts": "",
        "long/package.json": pkg(
            "long",
            "One private box per project where the code and its coding agents live, owned by the daemon and reached from everywhere. More.",
        ),
        "long/a.ts": "",
    });

    const purposes = Object.fromEntries((workspaceMapOf({ root, cwd: root })?.areas ?? []).map((area) => [area.name, area.purpose]));

    expect(purposes).toEqual({
        intro: "Run several agents side by side, each on its own worktree.",
        long: "One private box per project where the code and its coding agents live",
    });
});

// The map is read on the daemon's one thread, where a wait for a writer stops everything the sandbox does.
test("named pipes where the files it reads belong hold nothing, and are not waited on", async () => {
    const root = await scaffold({ ".git/HEAD": "ref: refs/heads/main\n", "server/a.py": "", "client/a.tsx": "", "client/b.tsx": "" });
    const pipes = [join(root, ".gitignore"), join(root, "server", "README.md"), join(root, "client", "package.json")];
    execFileSync("mkfifo", pipes);
    // A plain open of one would never return, so in the end this opens each to write, which lets it go, and says it had to.
    const released = join(await scaffold({}), "released");
    const release = spawn("sh", ["-c", 'sleep 10; : > "$0"; while :; do for pipe; do : 3<>"$pipe"; done; sleep 0.1; done', released, ...pipes], { stdio: "ignore" });
    try {
        const map = workspaceMapOf({ root, cwd: root });
        expect(existsSync(released)).toBe(false);
        expect(named(map)).toEqual(["client", "server"]);
        expect(map?.areas.map((area) => area.purpose)).toEqual(["", ""]);
    } finally {
        release.kill();
    }
});

// A workspace says what its folders are for in its own settings (the sandbox daemon's filing/): that line wins over what the
// folder's files say, is the last to be left out, and shows a folder deep in a closed area that nothing else would.
test("a line written about a folder is its purpose, and shows the folder wherever it is", async () => {
    const root = await scaffold({
        ".intentic/config/filing.json": JSON.stringify({ on: true, folders: { health: { line: "Medical results and prescriptions" }, "clients/acme": { line: "Website of Acme Bakery" }, gone: { line: "Nothing" } } }),
        "health/README.md": "# Health\n\nSomething older.",
        "health/blood.pdf": "",
        "clients/acme/brief.docx": "",
        "clients/other/brief.docx": "",
        "code/a.ts": "",
        "code/b.ts": "",
        "code/c.ts": "",
    });
    const map = workspaceMapOf({ root, cwd: root });
    expect(map?.areas.find((area) => area.name === "health")?.purpose).toBe("Medical results and prescriptions");
    expect(map?.areas.find((area) => area.name === "clients")?.children.map(({ name, purpose }) => [name, purpose])).toEqual([["clients/acme", "Website of Acme Bakery"]]);
    expect(workspaceMapNote({ root, cwd: root })).toContain("Website of Acme Bakery");
});

test("written lines outlast the ones read off a folder's files, where the note is short of room", async () => {
    const readmes = Object.fromEntries(Array.from({ length: 20 }, (_, at) => [`area-${String(at)}/README.md`, `The part of it that has to do with number ${String(at)}, and with everything around it.`]));
    const root = await scaffold({ ...readmes, ".intentic/config/filing.json": JSON.stringify({ folders: { "area-0": { line: "Bills and invoices" } } }) });
    const note = workspaceMapNote({ root, cwd: root }) ?? "";
    expect(note.length).toBeLessThanOrEqual(1_400);
    expect(note).toContain("Bills and invoices");
    expect(note).not.toContain("number 1,");
});
