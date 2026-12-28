import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import type { Said } from "../../seams/turn-starter.js";
import { type ParentWake, parentWake } from "./wake.js";

/* A runner's wake while its parent is away: into the turn running here, else kept on disk and handed over in order. */

type Answer = "away" | "slow" | number | object;

const FORWARDED = { forwarded: true, said: { delivered: "started", run: "r1" } };
const FAST = { floorMs: 5, capMs: 10 };

const real = globalThis.fetch;
const roots: string[] = [];
const wakes: ParentWake[] = [];

afterEach(async () => {
    globalThis.fetch = real;
    for (const { queue } of wakes.splice(0)) {
        queue.stop();
    }
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const world = async (options: { readonly live?: boolean; readonly root?: string } = {}) => {
    const root = options.root ?? (await mkdtemp(join(tmpdir(), "runner-wakes-")));
    roots.push(root);
    const parent = { answer: "away" as Answer, heard: [] as { conversationId: string; prompt: string; messageId?: string }[] };
    globalThis.fetch = (async (_url: unknown, init: { readonly body: string }) => {
        if (parent.answer === "away") {
            throw new TypeError("fetch failed");
        }
        if (parent.answer === "slow") {
            throw new DOMException("The operation timed out.", "TimeoutError");
        }
        if (typeof parent.answer === "number") {
            return new Response("{}", { status: parent.answer });
        }
        parent.heard.push(JSON.parse(init.body));
        return Response.json(parent.answer);
        // SAFETY: the credentials module calls fetch with a string url and a JSON body, all this stands in for.
    }) as unknown as typeof fetch;
    const steered: unknown[] = [];
    const here: { readonly said: Said; readonly where: "here" | undefined }[] = [];
    const woken = parentWake({
        identity: { parentUrl: "http://parent.test", id: "omen", token: "t", enrolledAt: 0 },
        historyRoot: root,
        turns: {
            steer: async (_id, steer) => {
                steered.push(steer);
                return options.live === true;
            },
            say: async (said, where) => {
                here.push({ said, where });
                return { delivered: "started", run: "r2" };
            },
        },
        logger: { info: () => undefined, warn: () => undefined },
        retry: FAST,
    });
    wakes.push(woken);
    return { root, parent, steered, here, ...woken };
};

const said = (prompt: string, conversationId = "c1", messageId?: string): Said => ({
    voice: "sandbox",
    turn: { conversationId, prompt, ...(messageId === undefined ? {} : { messageId }), speaker: { kind: "sandbox", source: "automation:watch-1" } },
});

const until = (settled: () => boolean): Promise<void> => waitFor(() => expect(settled()).toBe(true), SETTLES);

test("a parent that answers says the wake, under a message id the runner names where the wake had none", async () => {
    const { parent, wake, steered } = await world();
    parent.answer = FORWARDED;
    expect(await wake(said("done"))).toEqual({ delivered: "started", run: "r1" });
    expect(parent.heard).toHaveLength(1);
    expect(parent.heard[0]?.messageId).toBeString();
    expect(steered).toEqual([]);
});

test("a person's words and a conversation that is the runner's own stay here", async () => {
    const { parent, wake } = await world();
    expect(await wake({ ...said("hi"), voice: "person" })).toBeUndefined();
    parent.answer = { forwarded: false };
    expect(await wake(said("hi"))).toBeUndefined();
    // A parent from before the door.
    parent.answer = 404;
    expect(await wake(said("hi"))).toBeUndefined();
});

test("a conversation that moved off this runner starts no turn here", async () => {
    const { parent, wake } = await world();
    parent.answer = { forwarded: false, elsewhere: true };
    expect(await wake(said("hi"))).toHaveProperty("why");
});

test("a wake no parent answered waits on disk, and is handed over in the order it was said once one does", async () => {
    const { parent, wake, here, root } = await world();
    expect(await wake(said("first", "c1", "m1"))).toEqual({ delivered: "queued" });
    expect(await wake(said("second", "c1", "m2"))).toEqual({ delivered: "queued" });
    expect(await wake(said("other", "c2", "m3"))).toEqual({ delivered: "queued" });
    expect(await readFile(join(root, "runner-wakes.json"), "utf8")).toContain("second");
    parent.answer = FORWARDED;
    await until(() => parent.heard.length === 3);
    expect(parent.heard.map((wakeUp) => wakeUp.messageId)).toEqual(["m1", "m2", "m3"]);
    expect(here).toEqual([]);
});

test("a wake said while one for its conversation waits goes behind it, though the parent answers by then", async () => {
    const { parent, wake, queue } = await world();
    queue.stop();
    await wake(said("first", "c1", "m1"));
    parent.answer = FORWARDED;
    expect(await wake(said("second", "c1", "m2"))).toEqual({ delivered: "queued" });
    expect(await wake(said("other", "c2", "m3"))).toEqual({ delivered: "started", run: "r1" });
});

test("what waited outlives the runner's daemon, and goes when the link is up again", async () => {
    const before = await world();
    before.queue.stop();
    await before.wake(said("first", "c1", "m1"));
    const after = await world({ root: before.root });
    after.parent.answer = FORWARDED;
    after.queue.kick();
    await until(() => after.parent.heard.length === 1);
    expect(after.parent.heard[0]).toMatchObject({ conversationId: "c1", prompt: "first", messageId: "m1", source: "automation:watch-1" });
});

test("the turn running here takes a wake its parent is not there for", async () => {
    const { wake, steered, root } = await world({ live: true });
    expect(await wake(said("done", "c1", "m1"))).toEqual({ delivered: "steered" });
    expect(steered).toEqual([{ text: "done", voice: "sandbox", messageId: "m1" }]);
    expect(await readFile(join(root, "runner-wakes.json"), "utf8").catch(() => "none")).toBe("none");
});

test("a wake whose answer never came is left to the parent, which may have taken it", async () => {
    const { parent, wake, steered } = await world({ live: true });
    parent.answer = "slow";
    expect(await wake(said("done", "c1", "m1"))).toEqual({ delivered: "queued" });
    expect(steered).toEqual([]);
    parent.answer = FORWARDED;
    await until(() => parent.heard.length === 1);
    expect(parent.heard[0]?.messageId).toBe("m1");
});

test("a parent that is restarting or cannot read its enrollments is waited for; one that refuses the wake is not", async () => {
    for (const status of [401, 429, 502, 503]) {
        const { parent, wake } = await world();
        parent.answer = status;
        expect(await wake(said("done"))).toEqual({ delivered: "queued" });
    }
    const { parent, wake } = await world();
    parent.answer = 400;
    expect(await wake(said("done"))).toHaveProperty("invalid");
});

test("a wake that waited and is the runner's own after all is said here", async () => {
    const { parent, wake, here } = await world();
    await wake(said("done", "c1", "m1"));
    parent.answer = { forwarded: false };
    await until(() => here.length === 1);
    expect(here[0]).toEqual({ said: said("done", "c1", "m1"), where: "here" });
});
