import { STATE_DIR } from "@intentic/constants";
import { classify, type Evidence, HELD_CHANGED_HERE, HELD_NOT_RUNNING, HELD_UNKNOWN, ignoreMatcher, isPortablePath, type Listed, parseListing, type ProjectChange, selectChanges } from "../project/project-files.js";
import { PROJECT_IGNORES } from "../ssh.js";

// What counts as the sandbox's change in a copy-first project, decided from two listings and the record of where they
// last agreed. The walks themselves are exercised on temp trees in project-transfer.integration.test.ts.

const hash = (letter: string): string => letter.repeat(64);
const file = (size: number, letter: string): Listed => ({ size, hash: hash(letter) });
const listing = (entries: Record<string, Listed>): ReadonlyMap<string, Listed> => new Map(Object.entries(entries));

describe("the project ignore list, as Mutagen reads it", () => {
    const ignored = ignoreMatcher(PROJECT_IGNORES);

    it.each([
        ["a matched name at any depth, and everything under a matched folder", [".env", "web/.env", ".env.local", "web/.env.development.local", "node_modules", "a/node_modules/pkg/index.js", "sub/.git/HEAD", "dist/app.js", "claude.json"]],
        ["a repository's machine-local .intentic folders", [`${STATE_DIR}/cache/search/index.db-shm`, `intentic/${STATE_DIR}/local/cache/derived/notes.pdf.md`, `a/b/${STATE_DIR}/cache`]],
        ["Cargo's build output, natively and under a target triple", ["target/debug/app", "_hosts/ic/target/release/ic", "src-tauri/target/x86_64-pc-windows-msvc/release/app.exe"]],
        ["a custom Cargo profile's caches", ["target/fast/incremental/game-1x2y/s-abc/dep-graph.bin", "crates/game/target/fast/build/wgpu-0123/out/x.rs", "target/x86_64-pc-windows-msvc/fast/deps/game-0123.exe"]],
    ])("leaves out %s", (_what, paths) => {
        expect(paths.filter((path) => !ignored(path))).toEqual([]);
    });

    it.each([
        ["the committed env files and a name the pattern only resembles", [".env.example", ".env.production", "src/.env.ts", "distribution/app.js", ".env.local.bak"]],
        ["the rest of a repository's .intentic", [`${STATE_DIR}/checks.json`, `intentic/${STATE_DIR}/checks.json`, `x${STATE_DIR}/cache/a`, `${STATE_DIR}/cached`]],
        ["a folder that is only named target", ["target/CACHEDIR.TAG", "src/target/index.ts", "target/a/b/debug", "mytarget/debug/x", "target/debugger.ts"]],
        ["a custom profile's own files", ["target/fast/game", "target/x86_64-pc-windows-msvc/fast/game.exe", "src/deps/index.ts"]],
    ])("keeps %s", (_what, paths) => {
        expect(paths.filter(ignored)).toEqual([]);
    });

    it("never lets `*` cross a folder, and anchors a pattern that starts with / to the root", () => {
        expect(ignoreMatcher([".env.*.local"])(".env.a/b.local")).toBe(false);
        expect(["build/out.js", "pkg/build/out.js"].map(ignoreMatcher(["/build"]))).toEqual([true, false]);
    });

    // Read too narrowly, a pattern would offer an ignored file (a secret among them) for bringing back.
    it("refuses a pattern it cannot match exactly rather than approximating it", () => {
        for (const pattern of ["!keep", "src/*.log", "build/", "a?", "[ab]", "**", "/", "**/build", "**/a/**/b", "**/a/../b", "a/b"]) {
            expect(() => ignoreMatcher([pattern])).toThrow("is not one this agent can match exactly");
        }
    });
});

// What NTFS did with names a Linux sandbox holds (2026-10-06): `notes:extra` failed and left an empty `.notes` behind,
// `nul` was made and then refused by PowerShell's own delete, `a|b` and `q"uote` could not be made at all.
describe("isPortablePath", () => {
    it("refuses on Windows a name Windows cannot hold, whatever its case, and keeps it everywhere else", () => {
        for (const path of ["notes:extra", "logs/2026-10-06T12:00:00.log", "nul", "src/CON", "aux.ts", "com1.txt", "LPT9", "trail.", "space ", "a|b", 'q"uote', "a<b", "a>b", "a?b", "a*b", "tab\tname"]) {
            expect(isPortablePath(path, "win32")).toBe(false);
            expect(isPortablePath(path, "linux")).toBe(true);
        }
        for (const path of ["README.md", "src/console.ts", "nullable.ts", "com10.txt", ".env", "a.b.c", "notes/..hidden"]) {
            expect(isPortablePath(path, "win32")).toBe(true);
        }
    });
});

describe("parseListing", () => {
    // On Linux, where a newline can be part of a name (Windows refuses one, isPortablePath).
    it("reads NUL-separated entries whole, spaces, quotes and newlines included", () => {
        const odd = "notes/a 'quoted'\nname.md";
        expect([...parseListing(`${odd}\u00002\u0000${hash("a")}\u0000link\u0000-\u0000-\u0000`, "linux")]).toEqual([
            [odd, { size: 2, hash: hash("a") }],
            ["link", "other"],
        ]);
        expect([...parseListing("")]).toEqual([]);
    });

    it("refuses a listing cut short, or one it did not write", () => {
        expect(() => parseListing(`a.txt\u00002\u0000${hash("a")}`)).toThrow("the sandbox's file listing ended early");
        expect(() => parseListing("a.txt\u00002\u0000not-a-hash\u0000")).toThrow('is not one this agent wrote (at "a.txt")');
        expect(() => parseListing(`a.txt\u0000-1\u0000${hash("a")}\u0000`)).toThrow("is not one this agent wrote");
    });

    // A backslash is a folder separator on Windows and an ordinary character on Linux: such a name has no one spelling.
    it("leaves out a name no path on this device could spell", () => {
        expect([...parseListing(`a\\b\u00001\u0000${hash("a")}\u0000../up\u00001\u0000${hash("b")}\u0000`)]).toEqual([]);
    });
});

describe("classify", () => {
    // A running session a flush had just taken through a whole cycle, and nothing Mutagen reported.
    const current: Evidence = { current: true, unchangedHere: new Map() };

    it("with no record, offers what the sandbox added, holds what differs, and never offers a file only this device holds", () => {
        const local = listing({ "same.ts": file(1, "a"), "edited.ts": file(1, "a"), "made-here.ts": file(1, "c") });
        const remote = listing({ "same.ts": file(1, "a"), "edited.ts": file(2, "b"), "new.ts": file(3, "d") });
        expect(classify(local, remote, new Map(), current)).toEqual({
            changes: [
                { path: "edited.ts", kind: "modified", size: 2, held: HELD_UNKNOWN },
                { path: "new.ts", kind: "added", size: 3 },
            ],
            agreed: new Map([["same.ts", hash("a")]]),
        });
    });

    // The record is what tells whose change a difference is, and a copy here that moved away from it is never written over.
    it("puts each difference down to the side that moved away from the last agreement, and holds one both moved", () => {
        const agreed = new Map([
            ["changed-there.ts", hash("a")],
            ["changed-here.ts", hash("a")],
            ["changed-both.ts", hash("a")],
            ["deleted-there.ts", hash("a")],
            ["deleted-here.ts", hash("a")],
            ["deleted-here-changed-there.ts", hash("a")],
            ["deleted-there-changed-here.ts", hash("a")],
        ]);
        const local = listing({
            "changed-there.ts": file(1, "a"),
            "changed-here.ts": file(1, "b"),
            "changed-both.ts": file(1, "b"),
            "deleted-there.ts": file(1, "a"),
            "deleted-there-changed-here.ts": file(1, "b"),
        });
        const remote = listing({
            "changed-there.ts": file(1, "b"),
            "changed-here.ts": file(1, "a"),
            "changed-both.ts": file(1, "c"),
            "deleted-here.ts": file(1, "a"),
            "deleted-here-changed-there.ts": file(1, "c"),
        });
        expect(classify(local, remote, agreed, current).changes).toEqual([
            { path: "changed-both.ts", kind: "modified", size: 1, held: HELD_CHANGED_HERE },
            { path: "changed-there.ts", kind: "modified", size: 1 },
            { path: "deleted-here-changed-there.ts", kind: "added", size: 1 },
            { path: "deleted-there.ts", kind: "deleted" },
        ]);
    });

    // Without a cycle that just carried this device's edits over, a difference cannot be put down to either side.
    it("holds every modified path when the session was not running a cycle, record or not", () => {
        const agreed = new Map([["a.ts", hash("a")]]);
        expect(
            classify(listing({ "a.ts": file(1, "a") }), listing({ "a.ts": file(1, "b") }), agreed, { current: false, unchangedHere: new Map() })
                .changes,
        ).toEqual([{ path: "a.ts", kind: "modified", size: 1, held: HELD_NOT_RUNNING }]);
    });

    // Mutagen's record of the last agreement is fresh every cycle, where the listing's is only as fresh as the last listing.
    it("takes Mutagen's word for the files it reported, over the listing record either way", () => {
        const agreed = new Map([["said-unchanged.ts", hash("x")]]);
        const local = listing({ "said-unchanged.ts": file(1, "a"), "said-changed.ts": file(1, "a"), "unreported.ts": file(1, "a") });
        const remote = listing({ "said-unchanged.ts": file(1, "b"), "said-changed.ts": file(1, "b"), "unreported.ts": file(1, "b") });
        const said: Evidence = {
            current: true,
            unchangedHere: new Map([
                ["said-unchanged.ts", true],
                ["said-changed.ts", false],
            ]),
        };
        expect(classify(local, remote, agreed, said).changes).toEqual([
            { path: "said-changed.ts", kind: "modified", size: 1, held: HELD_CHANGED_HERE },
            { path: "said-unchanged.ts", kind: "modified", size: 1 },
            { path: "unreported.ts", kind: "modified", size: 1, held: HELD_UNKNOWN },
        ]);
    });

    it("records agreement where the copies are equal, keeps the old one where they differ, and forgets a path both dropped", () => {
        const agreed = new Map([
            ["differs.ts", hash("a")],
            ["gone.ts", hash("a")],
            ["now-equal.ts", hash("a")],
        ]);
        const local = listing({ "differs.ts": file(1, "b"), "now-equal.ts": file(1, "c") });
        const remote = listing({ "differs.ts": file(1, "c"), "now-equal.ts": file(1, "c") });
        expect(classify(local, remote, agreed, current).agreed).toEqual(
            new Map([
                ["differs.ts", hash("a")],
                ["now-equal.ts", hash("c")],
            ]),
        );
    });

    // A link that replaced a file in the sandbox must not read as that file's deletion, and is never carried back.
    it("never compares anything that is not a regular file on either side", () => {
        const agreed = new Map([["was-a-file", hash("a")]]);
        expect(
            classify(listing({ "was-a-file": file(1, "a"), here: "other" }), listing({ "was-a-file": "other", here: file(1, "b") }), agreed, current),
        ).toEqual({
            changes: [],
            agreed: new Map(),
        });
    });

    // Size first: a local file whose size already differs, and that no record needs, is not read, and still differs.
    it("counts a file of another size as changed without its hash", () => {
        expect(classify(listing({ "a.ts": { size: 1 } }), listing({ "a.ts": file(2, "b") }), new Map(), current).changes).toEqual([
            { path: "a.ts", kind: "modified", size: 2, held: HELD_UNKNOWN },
        ]);
    });
});

describe("selectChanges", () => {
    const changes: ProjectChange[] = [
        { path: "src/a.ts", kind: "added" },
        { path: "src/deep/b.ts", kind: "modified" },
        { path: "srcs/c.ts", kind: "deleted" },
    ];

    it("takes every change with no path given, a file by its path, and a folder with everything under it", () => {
        expect(selectChanges(changes, [])).toEqual({ selected: changes, unmatched: [] });
        expect(selectChanges(changes, ["src/", "srcs/c.ts"])).toEqual({ selected: changes, unmatched: [] });
        expect(selectChanges(changes, ["src/deep"]).selected).toEqual([{ path: "src/deep/b.ts", kind: "modified" }]);
    });

    it("names a path that matches no change, a folder's namesake prefix included", () => {
        expect(selectChanges(changes, ["sr", "other.ts"])).toEqual({ selected: [], unmatched: ["sr", "other.ts"] });
    });
});
