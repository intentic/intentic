import { join } from "node:path";
import { pathExists } from "@intentic/base/fs";
import { defaultGit } from "@intentic/base/git";
import { commitAll, type Files, read, sh, tempDir, write } from "../tests/land-workspace.testing.js";
import { ignoredBeforeLand, settleUnhidden, unhiddenSentences } from "./unhidden.js";

// A land that moves a folder and its .gitignore lines leaves the build output the old lines hid behind, hidden by
// nothing (shinobi-society, 2026-11-21: 4,992 files). Replayed here as a land writes it: the delta's patch applied to a
// main tree holding ignored files the branch never had.

// A main tree at `from` holding `ignored` build files, and the delta from..tip a branch made with `change`, written into
// the tree as a land writes it (apply of the binary patch). Answers what the tree ignored before the write.
const landed = async (tracked: Files, ignored: Files, change: (branch: string) => Promise<void>) => {
    const root = await tempDir();
    const main = join(root, "main");
    const branch = join(root, "branch");
    const patch = join(root, "land.patch");
    await write(main, tracked);
    await sh(main, "init", "-q", "-b", "main");
    const from = await commitAll(main);
    await write(main, ignored);
    await sh(main, "worktree", "add", "-q", "-b", "agent", branch);
    await change(branch);
    const tip = await commitAll(branch);
    const before = await ignoredBeforeLand(main, from, tip, defaultGit);
    await sh(main, "diff", "--binary", `--output=${patch}`, from, tip);
    await sh(main, "apply", patch);
    const shown = async (): Promise<string[]> => (await sh(main, "ls-files", "--others", "--exclude-standard")).split("\n").filter(Boolean);
    return {
        main,
        before,
        shown,
        // On show without the land having written it: its own new files are uncommitted there too.
        leftOut: async () => {
            const written = (await sh(main, "diff", "--name-only", from, tip)).split("\n");
            return (await shown()).filter((path) => !written.includes(path));
        },
        settle: async () => settleUnhidden("root", main, before!, from, tip, defaultGit),
    };
};

const CLIENT = {
    ".gitignore": "/target\n/games/client-web/www/pkg\n/games/client-web/www/assets\n/games/client-web/www/**/*.gz\n",
    "games/client-web/src/lib.rs": "pub fn run() {}\n",
    "games/client-web/src/world.rs": "pub fn world() {}\n",
    "games/client-web/www/index.html": "<html></html>\n",
};
const BUILT = {
    "games/client-web/www/pkg/client.wasm": "wasm",
    "games/client-web/www/assets/ninja.imodel": "model",
    "games/client-web/www/assets/nested/oni.imodel": "model",
    "games/client-web/www/index.html.gz": "gz",
};

// The branch's move: `games/client-web` to `games/client/web`, its ignore lines with it.
const moveClient = async (branch: string): Promise<void> => {
    await write(branch, { ".gitignore": CLIENT[".gitignore"].replaceAll("/games/client-web/", "/games/client/web/"), "games/client/.keep": "" });
    await sh(branch, "mv", "games/client-web", "games/client/web");
};

test("build output follows the folder a land renamed, still ignored, and the old folder is gone", async () => {
    const { main, leftOut, settle } = await landed(CLIENT, BUILT, moveClient);
    expect(await leftOut()).toHaveLength(4);
    const settled = await settle();
    expect(await leftOut()).toEqual([]);
    expect(await read(main, "games/client/web/www/pkg/client.wasm")).toBe("wasm");
    expect(await read(main, "games/client/web/www/assets/nested/oni.imodel")).toBe("model");
    expect(await pathExists(join(main, "games/client/web/www/index.html.gz"))).toBe(true);
    expect(await pathExists(join(main, "games/client-web"))).toBe(false);
    expect(settled).toEqual({ repo: "root", moved: [{ path: "games/client-web/", to: "games/client/web/", files: 4, bytes: 16 }], kept: [] });
    expect(unhiddenSentences(settled!)).toEqual(["Moved 4 ignored files (16 B) along with games/client-web/ to games/client/web/, where the new ignore rules hide them."]);
});

test("what no rename carries is hidden where it is, by the paths the old rules hid, and nothing is deleted", async () => {
    const tracked = { ".gitignore": "/target\n/saves\n", "src/main.rs": "fn main() {}\n" };
    const { main, leftOut, settle } = await landed(tracked, { "saves/world-1.db": "world", "target/debug/app": "bin" }, async (branch) => {
        await write(branch, { ".gitignore": "/target\n" });
    });
    expect(await leftOut()).toEqual(["saves/world-1.db"]);
    const settled = await settle();
    expect(await leftOut()).toEqual([]);
    expect(await read(main, "saves/world-1.db")).toBe("world");
    const exclude = await read(main, ".git/info/exclude");
    expect(exclude).toContain("# intentic: kept hidden after a land changed the ignore rules that hid them\n/saves/\n");
    expect(settled).toEqual({ repo: "root", moved: [], kept: [{ path: "saves/", files: 1, bytes: 5 }] });
});

test("a file whose new place is taken stays, hidden, and the rest of its folder still moves", async () => {
    const { main, leftOut, settle } = await landed(CLIENT, BUILT, async (branch) => {
        await moveClient(branch);
        // The branch commits a file where one of main's ignored ones would go: not ignored there, so it cannot be overwritten.
        await write(branch, { "games/client/web/www/index.html.gz": "committed" });
        await write(branch, { ".gitignore": "/target\n/games/client/web/www/pkg\n/games/client/web/www/assets\n" });
    });
    const settled = await settle();
    expect(await leftOut()).toEqual([]);
    expect(await read(main, "games/client/web/www/index.html.gz")).toBe("committed");
    expect(await read(main, "games/client-web/www/index.html.gz")).toBe("gz");
    expect(settled?.moved).toEqual([{ path: "games/client-web/", to: "games/client/web/", files: 3, bytes: 14 }]);
    expect(settled?.kept).toEqual([{ path: "games/client-web/www/", files: 1, bytes: 2 }]);
});

test("a land that starts versioning a folder its rules hid keeps its own files on show and hides only the old ones", async () => {
    const tracked = { ".gitignore": "/dist\n", "src/app.ts": "app\n" };
    const { shown, settle } = await landed(tracked, { "dist/old.js": "stale" }, async (branch) => {
        await write(branch, { ".gitignore": "" });
        await write(branch, { "dist/app.js": "built" });
    });
    const settled = await settle();
    expect(await shown()).toEqual(["dist/app.js"]);
    expect(settled?.kept).toEqual([{ path: "dist/", files: 1, bytes: 5 }]);
});

test("a land that changes no ignore file reads nothing more than its names", async () => {
    const { before } = await landed(CLIENT, BUILT, async (branch) => {
        await write(branch, { "games/client-web/src/lib.rs": "pub fn run() { /* faster */ }\n" });
    });
    expect(before).toBeUndefined();
});
