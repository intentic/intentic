import { WORKSPACE_ROOT } from "@intentic/constants";
import { ARTIFACTS_DIR } from "@intentic/sandbox-contract/text/files/artifacts-dir";
import { endsWithPath, folderOf, type ReferenceView, resolveReference } from "./resolve-reference.js";

type Answer = Awaited<ReturnType<typeof resolveReference>>;

const WORKSPACE = [
    "_editor/web/src/pages/workspace/WorkspaceDesktop.vue",
    "_editor/web/src/pages/sandbox/SandboxSync.vue",
    "docs/pages/index.md",
    "src/foo.ts",
];

// One copy as the route presents it: existence, the two listings over the same files, and the copy's renames.
const viewOf = (files: readonly string[], renamed: ReadonlyMap<string, string> = new Map()): ReferenceView => ({
    holds: async (relPath) => (files.includes(relPath) ? "file" : files.some((file) => file.startsWith(`${relPath}/`)) ? "folder" : undefined),
    endingWith: async (tail) => files.filter((file) => endsWithPath(file, tail)),
    inFolder: async (folder) => files.filter((file) => endsWithPath(folderOf(file), folder)),
    renamed,
});

const resolve = (reference: string, files: readonly string[] = WORKSPACE, renamed?: ReadonlyMap<string, string>, artifacts: readonly string[] = []) =>
    resolveReference(reference, WORKSPACE_ROOT, viewOf(files, renamed), viewOf(artifacts));

test.each<[string, string, string[], Answer]>([
    ["a path that names a real file", "src/foo.ts", WORKSPACE, { path: "src/foo.ts" }],
    ["the short form an agent writes once the area is established", "pages/workspace/WorkspaceDesktop.vue", WORKSPACE, { path: "_editor/web/src/pages/workspace/WorkspaceDesktop.vue" }],
    ["an isolated turn's worktree path, as the file it mirrors", "/history/worktrees/agent-7/src/foo.ts", WORKSPACE, { path: "src/foo.ts" }],
    ["a folder, saying it is one", "docs/pages/", WORKSPACE, { path: "docs/pages", folder: true }],
    ["nothing, for a path the workspace has no file for", "/usr/lib/node/repl.js", WORKSPACE, {}],
    ["the shallowest of several, naming the others", "pages/index.md", ["b/c/pages/index.md", "a/pages/index.md"], { path: "a/pages/index.md", others: ["b/c/pages/index.md"] }],
    // The longer tail is the more specific answer, so `other/lib/a.ts` is no second match.
    ["the longest tail that matches, alone", "x/lib/a.ts", ["deep/er/x/lib/a.ts", "other/lib/a.ts"], { path: "deep/er/x/lib/a.ts" }],
])("a reference answers %s", async (_what, reference, files, answer) => {
    expect(await resolve(reference, files)).toEqual(answer);
});

test("a file the conversation renamed opens where it went, from its full path or a short form, though the shared tree still has the old name", async () => {
    const renamed = new Map([["app/installer/config.toml", "app/installer/bib-config.toml"]]);
    const moved = { path: "app/installer/bib-config.toml", renamedFrom: "app/installer/config.toml" };
    expect(await resolve("app/installer/config.toml", ["app/installer/bib-config.toml", "app/installer/config.toml"], renamed)).toEqual(moved);
    expect(await resolve("installer/config.toml", ["app/installer/bib-config.toml"], renamed)).toEqual(moved);
});

describe("a reference nothing matches offers", () => {
    test("the file renamed in place, from the most specific folder that still exists", async () => {
        // Created and renamed within one turn, so git has no rename to follow: only the folder's contents say it.
        const files = ["app/os-image/installer/bib-config.toml", "app/os-image/installer/ks.cfg", "elsewhere/installer/my-config.toml"];
        expect(await resolve("os-image/installer/config.toml", files)).toEqual({ nearby: ["app/os-image/installer/bib-config.toml"] });
    });

    test("the same name elsewhere, closest to where it was first", async () => {
        const files = ["a/b/zz/config.toml", "far/away/config.toml", "app/_hosts/os-image/x/config.toml"];
        const { nearby } = await resolve("_hosts/os-image/installer/config.toml", files);
        expect(nearby?.[0]).toBe("app/_hosts/os-image/x/config.toml");
        expect(nearby).toHaveLength(3);
    });

    test("no name merely sharing an extension, and no stem too short to mean anything", async () => {
        expect(await resolve("installer/config.toml", ["installer/other.toml", "installer/co.toml", "installer/config.json"])).toEqual({});
    });
});

describe("the artifacts folder", () => {
    const FOLDER = ARTIFACTS_DIR.slice(0, -1);
    // Paths from the artifacts folder, as its own view answers them.
    const LEFT = ["blood-port/cut-over.md", "blood-port/reports/a.md", "repro/src/bar.ts"];
    const report = { path: `${FOLDER}/blood-port/cut-over.md` };
    const offered = { nearby: [`${FOLDER}/repro/src/bar.ts`] };

    test.each<[string, Answer]>([
        ["blood-port/cut-over.md", report],
        ["artifacts/blood-port/cut-over.md", report],
        [`/history/worktrees/agent-7/${FOLDER}/blood-port/cut-over.md`, report],
        ["blood-port/reports/", { path: `${FOLDER}/blood-port/reports`, folder: true }],
        // A path that spells the folder out never opens a file of the code that ends alike.
        [`/work/${FOLDER}/gone/src/foo.ts`, {}],
        [`/work/${FOLDER}/gone/src/bar.ts`, offered],
        // A code path the workspace lacks is not answered with one an agent left there, only offered it.
        ["src/bar.ts", offered],
    ])("%s", async (reference, answer) => {
        expect(await resolve(reference, WORKSPACE, undefined, LEFT)).toEqual(answer);
    });

    test("a file of the code goes first", async () => {
        expect(await resolve("blood-port/cut-over.md", ["docs/blood-port/cut-over.md"], undefined, LEFT)).toEqual({ path: "docs/blood-port/cut-over.md" });
    });
});
