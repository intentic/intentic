import type { S2sFilesWriteInput } from "@intentic/sandbox-contract/schemas/s2s";
import { applyEdits, applyWrite, type Current, planWrite, type PlanDeps, sha256Of } from "./files-write.js";

// A contact's write is checked whole against what the files hold now and written only when every change still applies:
// a create where nothing is, a replace or delete of the very bytes it read (its sha256), edits that each find their text.

const text = (value: string): Buffer => Buffer.from(value, "utf8");
const b64 = (value: string): string => text(value).toString("base64");

// A shared tree in memory: paths under `docs` are writable, and `docs/out` leads elsewhere on disk.
const tree = (files: Record<string, string | "folder">): PlanDeps => ({
    locate: async (path) => (path.startsWith("docs/out") ? { ok: false, why: "it leads outside the shared folders" } : { ok: true, abs: `/w/${path}` }),
    current: async (abs): Promise<Current> => {
        const held = files[abs.slice("/w/".length)];
        return held === undefined ? { kind: "absent" } : held === "folder" ? { kind: "folder" } : { kind: "file", bytes: text(held) };
    },
});

const plan = async (files: Record<string, string | "folder">, changes: S2sFilesWriteInput["changes"]) => planWrite(tree(files), ["docs"], { changes });

test("edits apply in order, each to what the one before left, once unless `all`", () => {
    expect(applyEdits("a b a", [{ old: "b", new: "c" }])).toEqual({ ok: true, text: "a c a" });
    expect(applyEdits("a b a", [{ old: "a", new: "x", all: true }, { old: "b", new: "x" }])).toEqual({ ok: true, text: "x x x" });
    expect(applyEdits("a b a", [{ old: "a", new: "x" }])).toEqual({ ok: false, reason: "edit-ambiguous", edit: 0 });
    expect(applyEdits("a b", [{ old: "b", new: "c" }, { old: "b", new: "d" }])).toEqual({ ok: false, reason: "edit-missing", edit: 1 });
    // A replacement holding `$&` is written as it is, not read as a pattern.
    expect(applyEdits("price", [{ old: "price", new: "$& $1" }])).toEqual({ ok: true, text: "$& $1" });
});

test("every change that no longer holds is answered, and nothing is planned", async () => {
    const files = { "docs/a.md": "old", "docs/b.md": "bee", "docs/dir": "folder" } as const;
    const answered = await plan(files, [
        { op: "create", path: "docs/a.md", data: b64("new") },
        { op: "replace", path: "docs/b.md", base: sha256Of(text("stale")), data: b64("x") },
        { op: "delete", path: "docs/gone.md", base: sha256Of(text("x")) },
        { op: "edit", path: "docs/b.md2", edits: [{ old: "a", new: "b" }] },
    ]);
    expect(answered).toEqual({
        kind: "conflicts",
        conflicts: [
            { path: "docs/a.md", reason: "exists", sha256: sha256Of(text("old")) },
            { path: "docs/b.md", reason: "changed", sha256: sha256Of(text("bee")) },
            { path: "docs/gone.md", reason: "missing" },
            { path: "docs/b.md2", reason: "missing" },
        ],
    });
    expect(await plan(files, [{ op: "edit", path: "docs/a.md", edits: [{ old: "nope", new: "b" }] }])).toMatchObject({
        kind: "conflicts",
        conflicts: [{ path: "docs/a.md", reason: "edit-missing", edit: 0 }],
    });
});

test("changes that all hold are planned with their new bytes, a delete as none", async () => {
    const files = { "docs/a.md": "alpha", "docs/b.md": "bee" };
    expect(
        await plan(files, [
            { op: "edit", path: "docs/a.md", edits: [{ old: "alpha", new: "omega" }] },
            { op: "delete", path: "./docs/b.md", base: sha256Of(text("bee")) },
            { op: "create", path: "docs/new/c.md", data: b64("sea") },
        ]),
    ).toEqual({
        kind: "planned",
        steps: [
            { path: "docs/a.md", abs: "/w/docs/a.md", next: text("omega") },
            { path: "docs/b.md", abs: "/w/docs/b.md", next: null },
            { path: "docs/new/c.md", abs: "/w/docs/new/c.md", next: text("sea") },
        ],
    });
});

test("a path out of reach, a file named twice, or data that is not base64 refuses the whole call", async () => {
    expect(await plan({}, [{ op: "create", path: "secret/a.md", data: b64("x") }])).toMatchObject({ kind: "refused", status: 403 });
    expect(await plan({}, [{ op: "create", path: "docs/out/a.md", data: b64("x") }])).toMatchObject({ kind: "refused", status: 403, error: expect.stringContaining("outside") });
    expect(
        await plan({}, [
            { op: "create", path: "docs/a.md", data: b64("x") },
            { op: "create", path: "docs/./a.md", data: b64("y") },
        ]),
    ).toMatchObject({ kind: "refused", status: 400, error: expect.stringContaining("named twice") });
    expect(await plan({}, [{ op: "create", path: "docs/a.md", data: "not base64!" }])).toMatchObject({ kind: "refused", status: 400 });
});

test("steps are written in order; one that fails stops there and says what was written before it", async () => {
    const written: string[] = [];
    const deps = {
        write: async (abs: string) => {
            if (abs.endsWith("b.md")) {
                throw new Error("disk full");
            }
            written.push(abs);
        },
        remove: async (abs: string) => void written.push(`rm ${abs}`),
    };
    const steps = [
        { path: "docs/a.md", abs: "/w/docs/a.md", next: text("a") },
        { path: "docs/z.md", abs: "/w/docs/z.md", next: null },
        { path: "docs/b.md", abs: "/w/docs/b.md", next: text("b") },
    ];
    expect(await applyWrite(deps, steps)).toEqual({ ok: false, done: ["docs/a.md", "docs/z.md"], failed: "docs/b.md", error: "disk full" });
    expect(written).toEqual(["/w/docs/a.md", "rm /w/docs/z.md"]);
    expect(await applyWrite(deps, steps.slice(0, 2))).toEqual({
        ok: true,
        files: [
            { path: "docs/a.md", sha256: sha256Of(text("a")) },
            { path: "docs/z.md", sha256: null },
        ],
    });
});
