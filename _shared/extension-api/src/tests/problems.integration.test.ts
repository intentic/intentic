import type { ListenerDispatchFrame, ListenerMessage } from "@intentic/sandbox-contract/protocol/doors/listener-protocol";
import type { ProblemDesk } from "../problems.js";
import { type FakeExtension, fakeExtensionApi, type FakeExtensionOptions } from "../testing.js";

/* `api.problems` as an extension meets it: what it says of a problem reaches the sandbox's door as whoever pressed, what it
   is owed an agent on is asked of it by id, and a wake on its own listener is followed to the conversation it opened. */

const MANIFEST = { publisher: "acme", name: "nightly", permissions: { daemon: ["POST /agent"] }, contributes: { listener: { provider: "nightly" } } };
const PROBLEM = { id: "broken-main", title: "Fix main", brief: "main is failing", nudge: "still failing" };

const fakes: FakeExtension[] = [];
const fakeOf = async (options: Partial<FakeExtensionOptions> = {}): Promise<FakeExtension> => {
    const fake = await fakeExtensionApi({ manifest: MANIFEST, ...options });
    fakes.push(fake);
    return fake;
};
afterEach(async () => {
    for (const fake of fakes.splice(0)) {
        await fake.dispose();
    }
});

const deskOf = (fake: FakeExtension): ProblemDesk => fake.api.problems.source({ job: "nightly-fix" });

test("an attempt is asked for under the source's job, as whoever pressed or as the extension, and answers what it came to", async () => {
    const fake = await fakeOf({ attempt: (asked) => (asked.mode === "start-over" ? { kind: "refused", reason: "no model can serve" } : { kind: "started", conversationId: "broken-main_2", attempt: 2 }) });
    const desk = deskOf(fake);
    fake.api.routes.mount(async (request) => Response.json(await desk.start(PROBLEM, { as: fake.api.caller(request), sendAt: 5, sendAtReopen: true })));
    const pressed = await fake.route("/press", { method: "POST" }, { caller: { kind: "person", email: "dev@example.com", tier: "collaborator" } });
    expect(await pressed.json()).toEqual({ kind: "started", conversationId: "broken-main_2", attempt: 2 });
    expect(await desk.start(PROBLEM, { mode: "start-over" })).toEqual({ kind: "refused", reason: "no model can serve" });
    expect(fake.attempts).toEqual([
        { job: "nightly-fix", problem: PROBLEM, sendAt: 5, sendAtReopen: true, caller: { kind: "person", email: "dev@example.com", tier: "collaborator" } },
        { job: "nightly-fix", problem: PROBLEM, mode: "start-over", caller: undefined },
    ]);
});

test("without POST /agent declared, nothing is sent and the refusal names the field", async () => {
    const fake = await fakeOf({ manifest: { ...MANIFEST, permissions: { daemon: [] } } });
    await expect(deskOf(fake).start(PROBLEM)).rejects.toThrow(`declare "POST /agent" in permissions.daemon`);
    expect(fake.calls).toEqual([]);
});

test("what is owed is asked afresh, one problem opened by its id, until the source lets go", async () => {
    const fake = await fakeOf();
    let owed = ["broken-main", "flaky"];
    const desk = fake.api.problems.source({
        job: "nightly-fix",
        owed: async () => owed.map((id, index) => ({ id, since: index, problem: async () => (id === "flaky" ? undefined : { ...PROBLEM, id }) })),
    });
    expect(await fake.owed("nightly-fix")).toEqual([
        { id: "broken-main", since: 0 },
        { id: "flaky", since: 1 },
    ]);
    expect(await fake.openOwed("nightly-fix", "broken-main")).toEqual(PROBLEM);
    // One that needs no agent after all, and one that was never listed.
    expect(await fake.openOwed("nightly-fix", "flaky")).toBeUndefined();
    expect(await fake.openOwed("nightly-fix", "elsewhere")).toBeUndefined();
    owed = [];
    expect(await fake.owed("nightly-fix")).toEqual([]);
    desk.dispose();
    await expect(fake.owed("nightly-fix")).rejects.toThrow("is owed no agent");
});

// Pipelines is one: main's CI repair and every other fix are two jobs, each with its own place on the ladder.
test("an extension with two jobs has a source of each, asked for what it is owed by its job", async () => {
    const fake = await fakeOf();
    const sourceOf = (job: string) => fake.api.problems.source({ job, owed: async () => [{ id: `${job}-problem`, since: 1, problem: async () => undefined }] });
    const nightly = sourceOf("nightly-fix");
    const weekly = sourceOf("weekly-fix");
    expect(await fake.owed("nightly-fix")).toEqual([{ id: "nightly-fix-problem", since: 1 }]);
    expect(await fake.owed("weekly-fix")).toEqual([{ id: "weekly-fix-problem", since: 1 }]);
    await weekly.start(PROBLEM);
    expect(fake.attempts).toMatchObject([{ job: "weekly-fix" }]);
    // One letting go leaves the other answering.
    nightly.dispose();
    await expect(fake.owed("nightly-fix")).rejects.toThrow("is owed no agent");
    expect(await fake.owed("weekly-fix")).toHaveLength(1);
});

describe("a wake on the extension's own listener", () => {
    const MESSAGE: ListenerMessage = { provider: "nightly", type: "failed", id: "m-1", channelId: "web", thread: "broken-main", author: { id: "ci", name: "CI" }, content: "main is failing", timestamp: "2026-12-21T00:00:00.000Z" };
    const waking = async (lines: readonly (ListenerDispatchFrame | string)[], status = 200) => {
        const heard: { readonly key: string | null; readonly body: unknown }[] = [];
        const fake = await fakeOf({
            daemon: async (request) => {
                if (new URL(request.url).pathname !== "/listeners/nightly/dispatch") {
                    return undefined;
                }
                heard.push({ key: request.headers.get("idempotency-key"), body: await request.json() });
                return new Response(lines.map((line) => `${typeof line === "string" ? line : JSON.stringify(line)}\n`).join(""), { status });
            },
        });
        return { fake, heard, woken: await deskOf(fake).wake(MESSAGE) };
    };

    test("answers the conversation it opened, past a line that is not a frame, the message named by its id", async () => {
        const { heard, woken } = await waking(["not a frame", { automationId: "a", queued: "after another turn" }, { automationId: "a", opened: { conversationId: "auto-1" } }]);
        expect(woken).toBe("auto-1");
        expect(heard).toEqual([{ key: "m-1", body: MESSAGE }]);
    });

    test("answers the conversation a held wake will run in", async () => {
        expect((await waking([{ automationId: "a", held: "waits for you", heldWake: { id: "h", conversationId: "auto-2" } }])).woken).toBe("auto-2");
    });

    test("answers nobody when no automation listens, or the words went into a turn already there", async () => {
        expect((await waking([])).woken).toBeUndefined();
        expect((await waking([{ automationId: "a", steered: true }, { automationId: "b", opened: { conversationId: "late" } }])).woken).toBeUndefined();
    });

    test("a failed or refused wake is said in the log, never thrown at the source", async () => {
        const failed = await waking([{ automationId: "a", failed: "no model can serve" }, { automationId: "a", end: true }]);
        expect(failed.woken).toBeUndefined();
        expect(failed.fake.logs).toEqual(["the wake on broken-main failed: no model can serve"]);
        const refused = await waking(["provider mismatch"], 400);
        expect(refused.woken).toBeUndefined();
        expect(refused.fake.logs).toEqual([expect.stringContaining("the sandbox refused the wake on broken-main (400): provider mismatch")]);
    });
});
