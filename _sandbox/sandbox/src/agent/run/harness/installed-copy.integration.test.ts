import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { STATE_DIR } from "@intentic/constants";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { observeGitCommands } from "@intentic/base/git";
import { useCheckoutFeed } from "../../../git/feed/checkout-feed.js";
import { installedCopyDirtyPaths, installedCopyOf, installedCopyReviewer } from "./installed-copy.js";

// A real workspace on disk: an install is a git clone under .intentic/local/extensions/<capability id>, its source is a
// nested repo whose origin is the install's url, and a baked extension sits under the image's extensions dir. The note
// reads all three off the filesystem and git, so the suite builds them rather than describing them.

const URL = "https://github.com/acme/extension-widgets.git";
const SHA = "0123456789abcdef0123456789abcdef01234567";
const MANIFEST = JSON.stringify({ publisher: "acme", name: "widgets", version: "1.0.0", engines: { intentic: ">=0.0.0" } });

const git = (cwd: string, ...args: string[]): void => {
    execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd, stdio: "ignore" });
};

const repoAt = (dir: string, remote?: string): void => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "intentic-extension.json"), MANIFEST);
    mkdirSync(join(dir, "dist"), { recursive: true });
    writeFileSync(join(dir, "dist", "extension.js"), "export default 1;\n");
    git(dir, "init", "-q");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "start");
    if (remote !== undefined) {
        git(dir, "remote", "add", "origin", remote);
    }
};

const root = mkdtempSync(join(tmpdir(), "installed-copy-"));
const baked = mkdtempSync(join(tmpdir(), "installed-copy-baked-"));
const install = join(root, STATE_DIR, "local", "extensions", "acme-widgets");
repoAt(install, URL);
const capabilities: Capability[] = [{ id: "acme-widgets", kind: "extension", config: { url: URL, ref: SHA } } as Capability];
afterAll(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(baked, { recursive: true, force: true });
});

const reviewerFor = () =>
    installedCopyReviewer({
        root,
        bakedRoot: () => baked,
        capabilities: async () => capabilities,
        relative: (file) => (file.startsWith(`${root}/`) ? file.slice(root.length + 1) : file.startsWith("/") ? undefined : file),
    });

const INSTALLED = { kind: "installed", dir: "acme-widgets" } as const;
test.each([
    [".intentic/local/extensions/acme-widgets/src/View.vue", INSTALLED],
    ["/mnt/intentic-main/.intentic/local/extensions/acme-widgets/dist/extension.js", INSTALLED],
    // An update's side copy is the same install.
    [".intentic/local/extensions/.acme-widgets.previous/a.ts", INSTALLED],
    ["/opt/extensions/viewers/src/a.ts", { kind: "baked", name: "viewers" } as const],
    // Source checkouts, other state and the install's own folder are none of them.
    ["extensions/widgets/src/View.vue", undefined],
    [".intentic/config/extension-enablement.json", undefined],
    [".intentic/local/extensions/acme-widgets", undefined],
])("the running copy %s is in", (file, hit) => {
    expect(installedCopyOf(file, "/opt/extensions")).toEqual(hit);
});

test(`the note on an edit to an install names its pin and source checkout, once per install per turn, and says when there is no checkout`, async () => {
    const without = await reviewerFor()(`${STATE_DIR}/local/extensions/acme-widgets/src/View.vue`, "this command");
    expect(without).toContain("No checkout of it is in this workspace");
    expect(without).not.toContain("extension dev");

    repoAt(join(root, "extensions", "widgets"), "git@github.com:acme/extension-widgets");
    const reviewer = reviewerFor();
    const note = await reviewer(join(install, "src", "View.vue"), "this edit");
    for (const fact of ["`.intentic/local/extensions/acme-widgets/src/View.vue`", "acme.widgets", `${URL} at 0123456`, "`extensions/widgets`", "`extension dev widgets`"]) {
        expect(note).toContain(fact);
    }
    expect(await reviewer(join(install, "b.ts"), "this command")).toBeUndefined();
    rmSync(join(root, "extensions"), { recursive: true, force: true });
});

test(`the note on an edit to a baked extension points at the product's own source when the workspace has it, and says when it does not`, async () => {
    const edited = join(baked, "viewers", "src", "a.ts");
    expect(await reviewerFor()(edited, "this edit")).toContain("which this workspace has no checkout of");
    const source = join(root, "intentic", "_extensions", "viewers");
    mkdirSync(source, { recursive: true });
    writeFileSync(join(source, "intentic-extension.json"), MANIFEST);
    git(join(root, "intentic"), "init", "-q");
    expect(await reviewerFor()(edited, "this edit")).toContain("Its source is `intentic/_extensions/viewers`");
    rmSync(join(root, "intentic"), { recursive: true, force: true });
});

describe(`shell writes into an install`, () => {
    test(`are listed workspace-relative, so the shell edit tracker hands them to the note`, async () => {
        writeFileSync(join(install, "dist", "extension.js"), "export default 2;\n");
        expect(await installedCopyDirtyPaths(root)()).toEqual([".intentic/local/extensions/acme-widgets/dist/extension.js"]);
        git(install, "checkout", "--", "dist/extension.js");
        expect(await installedCopyDirtyPaths(root)()).toEqual([]);
    });

    test(`a workspace with no installs lists nothing`, async () => {
        expect(await installedCopyDirtyPaths(join(root, "nowhere"))()).toEqual([]);
    });
});

// On the checkout feed an install nothing touched answers from memory; one whose tracked files sit where git ignores (a
// committed dist/ its .gitignore names) is out of netd's walk, so it is read from git every time.
describe(`an install's status on the checkout feed`, () => {
    const counts = new Map<string, number>();
    let statuses = 0;
    beforeEach(() => {
        statuses = 0;
        observeGitCommands(({ args }) => {
            statuses += args.includes("status") ? 1 : 0;
        });
        useCheckoutFeed({ generation: async (dir) => counts.get(dir) ?? 0 });
    });
    afterEach(() => {
        useCheckoutFeed(undefined);
        observeGitCommands(() => undefined);
    });

    test(`is read once per generation, and again once the count moves`, async () => {
        const read = installedCopyDirtyPaths(root);
        expect(await read()).toEqual([]);
        expect(await read()).toEqual([]);
        expect(statuses).toBe(1);
        writeFileSync(join(install, "dist", "extension.js"), "export default 3;\n");
        counts.set(install, 1);
        expect(await read()).toEqual([".intentic/local/extensions/acme-widgets/dist/extension.js"]);
        expect(statuses).toBe(2);
        git(install, "checkout", "--", "dist/extension.js");
        counts.set(install, 2);
    });

    test(`is read from git every time where a tracked file is one git ignores`, async () => {
        writeFileSync(join(install, ".gitignore"), "dist/\n");
        counts.set(install, 3);
        const read = installedCopyDirtyPaths(root);
        try {
            expect(await read()).toEqual([".intentic/local/extensions/acme-widgets/.gitignore"]);
            // The generation stands still: netd never saw this write, since it walks no ignored directory.
            writeFileSync(join(install, "dist", "extension.js"), "export default 4;\n");
            expect((await read()).toSorted()).toEqual([
                ".intentic/local/extensions/acme-widgets/.gitignore",
                ".intentic/local/extensions/acme-widgets/dist/extension.js",
            ]);
            expect(statuses).toBe(2);
        } finally {
            rmSync(join(install, ".gitignore"));
            git(install, "checkout", "--", "dist/extension.js");
            counts.set(install, 4);
        }
    });
});
