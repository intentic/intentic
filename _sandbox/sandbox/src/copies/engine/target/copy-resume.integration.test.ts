import { rename } from "node:fs/promises";
import { join } from "node:path";
import type { CopyKind } from "../../kind.js";
import { beingRead, contentsOf, type CopySandbox, copySandbox, ended, filed, jobOf, jobWhen, planFrom, thingKind, until } from "../engine.testing.js";
import { PART_BYTES } from "./stage.js";

// A copy that is cut short: by its source going away, by this daemon stopping or dying, by a person, by the disk.

const open: CopySandbox[] = [];
const pair = async (more: Partial<CopyKind> = {}): Promise<{ readonly from: CopySandbox; readonly to: CopySandbox }> => {
    const from = await copySandbox("source", { kinds: (sandbox) => [thingKind(sandbox)] });
    const to = await copySandbox("target", { kinds: (sandbox) => [thingKind(sandbox, more)] });
    open.push(from, to);
    return { from, to };
};
afterEach(async () => {
    await Promise.all(open.splice(0).map(async (sandbox) => sandbox.close()));
});

const started = async (to: CopySandbox, from: CopySandbox, items: readonly string[]): Promise<string> => {
    const plan = await planFrom(to, from);
    return (await to.engine().start({ token: plan.token, items: [...items], credentials: false }, undefined)).id;
};

// Lets the first answers of a file's contents through and holds the rest until told, counting them.
const gated = (sandbox: CopySandbox, through: number) => {
    const gate = { asked: 0, open: (): void => undefined };
    const opened = new Promise<void>((resolve) => {
        gate.open = resolve;
    });
    sandbox.relay = async (path, response) => {
        if (!path.endsWith("/bytes")) {
            return response;
        }
        gate.asked += 1;
        if (gate.asked > through) {
            await opened;
        }
        return response;
    };
    return gate;
};

test("a large file goes on from the parts it has, after the daemon was stopped in the middle of it", async () => {
    const { from, to } = await pair();
    const large = Buffer.alloc(PART_BYTES * 2 + 1000, "0123456789abcde");
    large.write("the end", large.length - 7);
    await filed(from.workspace, { "things/big/file": large });
    const gate = gated(from, 2);
    const id = await started(to, from, ["files:big"]);
    // Two of its three parts.
    await jobWhen(to, id, ({ progress }) => progress.done >= PART_BYTES + 1000);
    await new Promise((resolve) => setTimeout(resolve, 200));
    await to.restart();
    gate.open();
    expect((await jobWhen(to, id, ended)).items).toMatchObject([{ phase: "done", progress: { done: large.length, total: large.length } }]);
    expect(gate.asked).toBe(4);
    const arrived = await contentsOf(join(to.workspace, "things"));
    expect(arrived).toEqual(await contentsOf(join(from.workspace, "things")));
    expect(Buffer.from(await Bun.file(join(to.workspace, "things/big/file")).arrayBuffer()).equals(large)).toBe(true);
});

test("an item that was being put in place when the process died ends as if it had not, and still goes back", async () => {
    let dies = true;
    const died = Promise.withResolvers<void>();
    const { from, to } = await pair({
        place: async (placing) => {
            const plain = thingKind({ workspace: to.workspace }).place;
            if (dies) {
                dies = false;
                // The old one is kept, the new one is not in: the worst moment there is.
                await rename(join(to.workspace, "things/a"), join(await placing.keep("workspace"), "before"));
                died.resolve();
                await new Promise(() => undefined);
            }
            return await plain(placing);
        },
    });
    await filed(from.workspace, { "things/a/x": "theirs" });
    await filed(to.workspace, { "things/a/x": "mine" });
    const id = await started(to, from, ["files:a"]);
    await died.promise;
    // The source is not needed for what is here already.
    await from.offline();
    await to.crash();
    expect((await jobWhen(to, id, ended)).items).toMatchObject([{ phase: "done", undoable: true }]);
    expect(await contentsOf(join(to.workspace, "things"))).toEqual([`a/x=${Buffer.from("theirs").toString("base64")}`]);
    await to.engine().undo(id);
    await jobWhen(to, id, ({ items }) => items[0]?.phase === "undone");
    expect(await contentsOf(join(to.workspace, "things"))).toEqual([`a/x=${Buffer.from("mine").toString("base64")}`]);
});

test("a source that goes away pauses the copy, which goes on by itself when it is back", async () => {
    const { from, to } = await pair();
    await filed(from.workspace, { "things/a/x": "1", "things/b/x": "2" });
    const gate = gated(from, 0);
    const id = await started(to, from, ["files:a", "files:b"]);
    await jobWhen(to, id, () => gate.asked > 0);
    await from.offline();
    expect(await jobWhen(to, id, ({ phase }) => phase === "paused")).toMatchObject({ note: expect.stringContaining("source does not answer") });
    gate.open();
    // Through a restart of its own while it waits, too.
    await to.restart();
    await from.online();
    const done = await jobWhen(to, id, ended);
    expect(done).toMatchObject({ phase: "done", items: [{ phase: "done" }, { phase: "done" }] });
    expect(done.note).toBeUndefined();
});

test("a stopped copy keeps what is in place and leaves nothing of the rest", async () => {
    const { from, to } = await pair();
    await filed(from.workspace, { "things/a/x": "1" });
    await filed(from.workspace, { "things/b/x": "2" });
    const plan = await planFrom(to, from);
    const first = await to.engine().start({ token: plan.token, items: ["files:a"], credentials: false }, undefined);
    await jobWhen(to, first.id, ended);
    gated(from, 0);
    const { id } = await to.engine().start({ token: plan.token, items: ["files:b"], credentials: false }, undefined);
    await jobWhen(to, id, ({ items }) => items[0]?.phase === "copying");
    await expect(to.engine().start({ token: plan.token, items: ["files:b"], credentials: false }, undefined)).rejects.toThrow("already");
    expect(await to.engine().cancel(id)).toMatchObject({ phase: "cancelled", items: [{ phase: "cancelled" }] });
    await expect(to.engine().retry(id)).rejects.toThrow("Start a new one");
    expect(await contentsOf(join(to.workspace, "things"))).toHaveLength(1);
    expect((await contentsOf(join(to.workspace, ".intentic/local/copies", id))).length).toBe(0);
    await until(async () => !(await beingRead(from)));
});

test("a full disk ends the item it does not hold, says so, and takes nothing with it", async () => {
    const { from, to } = await pair();
    await filed(from.workspace, { "things/big/x": Buffer.alloc(3_000_000, "x"), "things/small/x": "1" });
    const plan = await planFrom(to, from);
    // Room for the small one beside what is always left free.
    to.volume = { free: 6_000_000, total: 100_000_000 };
    const { id } = await to.engine().start({ token: plan.token, items: ["files:big", "files:small"], credentials: false }, undefined);
    const job = await jobWhen(to, id, ended);
    expect(job.items.map(({ id: item, phase }) => [item, phase]).toSorted()).toEqual([
        ["files:big", "failed"],
        ["files:small", "done"],
    ]);
    expect(job.items.find(({ phase }) => phase === "failed")?.error).toMatch(/not enough room here: it needs 2.9 MB/u);
    // What the disk had of it is given back.
    expect((await contentsOf(join(to.workspace, ".intentic/local/copies"))).length).toBe(0);
    to.volume = undefined;
    await to.engine().retry(id);
    expect((await jobWhen(to, id, ended)).items.every(({ phase }) => phase === "done")).toBe(true);
    expect((await jobOf(to, id)).items).toHaveLength(2);
});
