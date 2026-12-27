import { mkdir, readFile, readlink, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CopyJob } from "@intentic/sandbox-contract/schemas/sandbox-copies";
import {
    beingRead,
    contentsOf,
    type CopySandbox,
    copySandbox,
    ended,
    filed,
    filesBelow,
    jobWhen,
    planFrom,
    secretKind,
    thingKind,
    until,
} from "./engine.testing.js";

// The engine over two sandboxes with kinds of the suite's own: what a plan says, what is refused, and that what is copied
// arrives whole, is kept for undo, and is put away.

const open: CopySandbox[] = [];
const pair = async (): Promise<{ readonly from: CopySandbox; readonly to: CopySandbox }> => {
    const kinds: Parameters<typeof copySandbox>[1]["kinds"] = (sandbox) => [secretKind(sandbox), thingKind(sandbox)];
    const [from, to] = [await copySandbox("source", { kinds }), await copySandbox("target", { kinds })];
    open.push(from, to);
    return { from, to };
};
afterEach(async () => {
    await Promise.all(open.splice(0).map(async (sandbox) => sandbox.close()));
});

test("a plan says what is new, the same and different, and Everything never takes what would be replaced", async () => {
    const { from, to } = await pair();
    await filed(from.workspace, { "things/new/a": "1", "things/same/a": "1", "things/other/a": "1" });
    await filed(to.workspace, { "things/same/a": "1", "things/other/a": "2", "things/mine/a": "1" });
    from.secrets.set("KEY", "source value");
    const plan = await planFrom(to, from);
    expect(plan).toMatchObject({ from: { name: "source", sandboxId: "source-id" }, credentials: true });
    expect(plan.items.map(({ id, state, recommended }) => [id, state, recommended]).toSorted()).toEqual([
        ["files:new", "new", true],
        ["files:other", "changed", false],
        ["files:same", "same", false],
        ["secret:KEY", "new", true],
    ]);
    expect(JSON.stringify(await from.engine().state())).not.toContain("source value");
});

test("an item that brings steps to the image says so in the plan and among the parts of another, and its kind is told what was said", async () => {
    const listed = (id: string, buildSteps?: true) => ({ id, label: id, credentials: false, fingerprint: id, ...(buildSteps && { buildSteps }) });
    const steps = (sandbox: Parameters<typeof thingKind>[0]) =>
        thingKind(sandbox, {
            list: async () => [listed("files:plain"), { ...listed("files:app", true), expandable: true }],
            children: async () => [listed("files:app/one", true), listed("files:app/two")],
            pack: async () => ({ document: {}, trees: [] }),
        });
    const told: (readonly [string, boolean | undefined])[] = [];
    const listening = (sandbox: Parameters<typeof thingKind>[0]) =>
        thingKind(sandbox, {
            place: async ({ id, buildSteps }) => {
                told.push([id, buildSteps]);
                return {};
            },
        });
    const [from, to] = [await copySandbox("source", { kinds: (s) => [steps(s)] }), await copySandbox("target", { kinds: (s) => [listening(s)] })];
    open.push(from, to);
    const plan = await planFrom(to, from);
    const inside = await to.engine().children(plan.token, "files:app");
    expect([...plan.items, ...inside].map(({ id, buildSteps }) => [id, buildSteps])).toEqual([
        ["files:plain", undefined],
        ["files:app", true],
        ["files:app/one", true],
        ["files:app/two", undefined],
    ]);

    const items = ["files:plain", "files:app/one", "files:app/two"];
    const { id } = await to.engine().start({ token: plan.token, items, credentials: true }, undefined);
    expect((await jobWhen(to, id, ended)).items.map(({ phase }) => phase)).toEqual(["done", "done", "done"]);
    expect(told.toSorted()).toEqual([
        ["files:app/one", true],
        ["files:app/two", false],
        ["files:plain", false],
    ]);
});

test("what is picked arrives whole, replaces only what was named, and goes back on undo", async () => {
    const { from, to } = await pair();
    await filed(from.workspace, {
        "things/tree/a": "one",
        "things/tree/deep/er/b": "two",
        "things/tree/empty": "",
        "things/other/a": "theirs",
        "things/big/file": Buffer.alloc(3_000_000, "ab"),
    });
    await mkdir(join(from.workspace, "things/tree/hollow"), { mode: 0o750 });
    await symlink("deep/er", join(from.workspace, "things/tree/link"));
    await writeFile(join(from.workspace, "things/tree/run.sh"), "#!/bin/sh\n", { mode: 0o755 });
    await filed(to.workspace, { "things/other/a": "mine" });
    from.secrets.set("KEY", "value");
    const plan = await planFrom(to, from);
    const started = await to.engine().start({ token: plan.token, items: plan.items.map(({ id }) => id), credentials: true }, undefined);
    const done = await jobWhen(to, started.id, ended);
    // Secrets before what may need them, whatever order they were picked in.
    expect(done.items[0]?.id).toBe("secret:KEY");
    expect(done.items.map(({ id, phase, undoable }) => [id, phase, undoable]).toSorted()).toEqual([
        ...["big", "other", "tree"].map((name) => [`files:${name}`, "done", true]),
        ["secret:KEY", "done", true],
    ]);
    expect(await contentsOf(join(to.workspace, "things"))).toEqual(await contentsOf(join(from.workspace, "things")));
    const tree = join(to.workspace, "things/tree");
    expect(await readlink(join(tree, "link"))).toBe("deep/er");
    expect((await stat(join(tree, "run.sh"))).mode & 0o777).toBe(0o755);
    expect((await stat(join(tree, "hollow"))).mode & 0o777).toBe(0o750);
    expect((await stat(join(tree, "a"))).mtimeMs).toBeCloseTo((await stat(join(from.workspace, "things/tree/a"))).mtimeMs, -1);
    expect(to.secrets.get("KEY")).toBe("value");
    // The source keeps nothing of a copy that ended.
    await until(async () => !(await beingRead(from)));

    await to.engine().undo(done.id);
    await jobWhen(to, done.id, (job) => job.items.every(({ phase }) => phase === "undone"));
    expect(await contentsOf(join(to.workspace, "things"))).toEqual([`other/a=${Buffer.from("mine").toString("base64")}`]);
    expect(to.secrets.size).toBe(0);

    await to.engine().dismiss();
    expect((await to.engine().state()).jobs).toEqual([]);
    expect(await contentsOf(join(to.workspace, ".intentic/local/copies"))).toEqual([]);
});

test("one that could not go in is tried once more after the others, and undoing goes back through the order they went in", async () => {
    const calls: string[] = [];
    const kinds: Parameters<typeof copySandbox>[1]["kinds"] = (sandbox) => {
        const [secrets, things] = [secretKind(sandbox), thingKind(sandbox)];
        return [
            {
                ...secrets,
                place: async (placing) => {
                    calls.push(`place ${placing.id}`);
                    if (
                        placing.id === "secret:NEVER" ||
                        (placing.id === "secret:LATE" && (await contentsOf(join(sandbox.workspace, "things"))).length === 0)
                    ) {
                        throw new Error("It needs a thing.");
                    }
                    return await secrets.place(placing);
                },
                undo: async (id, undo) => {
                    calls.push(`undo ${id}`);
                    await secrets.undo?.(id, undo);
                },
            },
            {
                ...things,
                undo: async (id, undo) => {
                    calls.push(`undo ${id}`);
                    await things.undo?.(id, undo);
                },
            },
        ];
    };
    const [from, to] = [await copySandbox("source", { kinds }), await copySandbox("target", { kinds })];
    open.push(from, to);
    await filed(from.workspace, { "things/a/a": "1" });
    from.secrets.set("LATE", "1");
    const plan = await planFrom(to, from);
    const late = await to.engine().start({ token: plan.token, items: ["secret:LATE", "files:a"], credentials: true }, undefined);
    const done = await jobWhen(to, late.id, ended);
    expect(done.items.map(({ id, phase, error }) => [id, phase, error])).toEqual([
        ["secret:LATE", "done", undefined],
        ["files:a", "done", undefined],
    ]);
    expect(calls).toEqual(["place secret:LATE", "place secret:LATE"]);
    calls.length = 0;
    await to.engine().undo(late.id);
    await jobWhen(to, late.id, (job) => job.items.every(({ phase }) => phase === "undone"));
    expect(calls).toEqual(["undo secret:LATE", "undo files:a"]);

    // With nothing gone in since, the same thing would only fail again.
    calls.length = 0;
    from.secrets.set("NEVER", "1");
    const next = await planFrom(to, from);
    const never = await to.engine().start({ token: next.token, items: ["secret:NEVER"], credentials: true }, undefined);
    expect((await jobWhen(to, never.id, ended)).items[0]).toMatchObject({ phase: "failed", error: "It needs a thing." });
    expect(calls).toEqual(["place secret:NEVER"]);
});

test("nothing waits for an independent kind but the items that name it", async () => {
    const calls: string[] = [];
    let release = (): void => undefined;
    const slow = new Promise<void>((resolve) => {
        release = resolve;
    });
    const kinds: Parameters<typeof copySandbox>[1]["kinds"] = (sandbox) => {
        const [secrets, things] = [secretKind(sandbox), thingKind(sandbox)];
        return [
            {
                ...secrets,
                independent: true,
                place: async (placing) => {
                    await slow;
                    calls.push(placing.id);
                    return await secrets.place(placing);
                },
            },
            {
                ...things,
                after: async (id, document) => (id === "files:waits" && document !== undefined ? ["secret"] : []),
                place: async (placing) => {
                    calls.push(placing.id);
                    return await things.place(placing);
                },
            },
        ];
    };
    const [from, to] = [await copySandbox("source", { kinds }), await copySandbox("target", { kinds })];
    open.push(from, to);
    await filed(from.workspace, { "things/waits/a": "1", "things/goes/a": "1" });
    from.secrets.set("SLOW", "1");
    const plan = await planFrom(to, from);
    const { id } = await to.engine().start({ token: plan.token, items: plan.items.map((item) => item.id), credentials: true }, undefined);
    const phases = (job: CopyJob): Record<string, string> => Object.fromEntries(job.items.map((item) => [item.id, item.phase]));
    await jobWhen(
        to,
        id,
        (job) => phases(job)["files:goes"] === "done" && phases(job)["files:waits"] === "waiting" && phases(job)["secret:SLOW"] === "setting-up",
    );
    release();
    await jobWhen(to, id, ended);
    expect(calls).toEqual(["files:goes", "secret:SLOW", "files:waits"]);
});

test("a source that did not offer its credentials sends none, whatever is asked of it", async () => {
    const { from, to } = await pair();
    from.secrets.set("KEY", "never leaves");
    await filed(from.workspace, { "things/a/x": "1" });
    const plan = await planFrom(to, from, false);
    expect(plan.items.find(({ id }) => id === "secret:KEY")).toMatchObject({
        state: "blocked",
        recommended: false,
        reason: expect.stringContaining("not offered"),
    });
    await expect(to.engine().start({ token: plan.token, items: ["secret:KEY"], credentials: true }, undefined)).rejects.toThrow("KEY");
    // A target that asks anyway, past its own check: one whose plan was read under an offer that did let them go.
    const generous = await planFrom(to, from, true);
    expect(generous.items.find(({ id }) => id === "secret:KEY")?.state).toBe("new");
    const refusing = await to
        .engine()
        .start({ token: generous.token, items: ["secret:KEY", "files:a"], credentials: true }, undefined)
        .then(async ({ id }) => jobWhen(to, id, ended));
    expect(refusing.items.map(({ phase }) => phase)).toEqual(["done", "done"]);
    await expect(to.engine().start({ token: generous.token, items: ["secret:KEY"], credentials: false }, undefined)).rejects.toThrow("KEY");
});

test("the note of a secret is sealed on the disk, and in no log", async () => {
    const { from, to } = await pair();
    from.secrets.set("KEY", "hunter2-hunter2");
    to.secrets.set("KEY", "old-old-old");
    const plan = await planFrom(to, from);
    const { id } = await to.engine().start({ token: plan.token, items: ["secret:KEY"], credentials: true }, undefined);
    await jobWhen(to, id, ended);
    const disk = [...(await filesBelow(join(to.root, "history"))).values()].map((bytes) => bytes.toString("latin1")).join("\n");
    const job = await readFile(join(to.root, "history/copies/jobs", `${id}.json`), "utf8");
    for (const secret of ["hunter2-hunter2", "old-old-old"]) {
        expect([disk, job, to.logged.join("\n"), from.logged.join("\n")].some((text) => text.includes(secret))).toBe(false);
    }
    // Sealed, not lost.
    await to.engine().undo(id);
    await jobWhen(to, id, (now) => now.items.every(({ phase }) => phase === "undone"));
    expect(to.secrets.get("KEY")).toBe("old-old-old");
});
