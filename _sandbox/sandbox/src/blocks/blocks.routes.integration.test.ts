import { createApp } from "../app.js";
import { clientFor, errorCode, proven } from "../harness/route-client.testing.js";
import { services } from "../harness/route-services.testing.js";
import { clearTurnTaint, createTurnTaint, publishTurnTaint, settleTurnTaint } from "../guard/turn-taint.js";
import { provenTurnHeaders } from "../seams/workload-stamp.testing.js";
import { account, input, repository } from "./blocks-slice.testing.js";

// The blocks door over the app: a person's changes, and an agent's held to its own turn by the turn's proof and by what
// that turn has read.

const mallory = account(66, { shown: "mallory" });
const REF = { name: "github.account", value: "66" };
const TURN = "for-9";

const setup = async () => {
    const composed = services({ auth: { authorize: async () => proven("ada@acme.dev", "owner") } });
    await composed.blocks.arrive(input("9", [mallory, repository]));
    await composed.blocks.taken(["9"], TURN);
    const app = createApp(composed);
    const agent = async (path: string, body: unknown, turn: string | null = TURN) => {
        const headers = { "x-intentic-agent": "agent-secret", "content-type": "application/json", ...(turn === null ? {} : provenTurnHeaders(turn)) };
        const response = await app.request(path, { method: "POST", headers, body: JSON.stringify(body) });
        // SAFETY: a test's reading of whichever answer it asserts on.
        return { status: response.status, body: (await response.json()) as { id?: string; message?: string; block?: { liftedBy?: unknown } } };
    };
    return { composed, app, agent, person: clientFor(app, { bearer: "person" }).blocks };
};

const reads = (turn: string, outside?: string) => publishTurnTaint(turn, createTurnTaint(outside));
afterEach(() => ["for-9", "clean", "tainted"].forEach(clearTurnTaint));

test("a person blocks until lifted, keeps, lifts, and reads what a block stopped", async () => {
    const { composed, person } = await setup();
    const block = await person.add({ all: [REF], kind: "harmful", why: "Malicious patch." });
    expect(block).toMatchObject({ by: { kind: "person", email: "ada@acme.dev" }, all: [{ shown: "mallory" }] });
    expect(block.endsAt).toBeUndefined();
    await composed.blocks.arrive(input("10", [mallory], { title: "Again" }));
    expect((await person.list()).blocks).toMatchObject([{ id: block.id, stopped: 1 }]);
    expect((await person.inputs({ block: block.id, limit: 5 })).inputs).toMatchObject([{ title: "Again", stoppedBy: block.id }]);
    expect((await person.check({ inputs: [[REF], [{ name: "github.account", value: "1" }]] })).blocked).toEqual([{ input: 0, block: block.id, kind: "harmful" }]);
    expect(await person.lift({ id: block.id })).toMatchObject({ block: { liftedBy: { kind: "person" } }, handedOver: 0 });
    expect((await person.list()).blocks).toEqual([]);
    expect(await errorCode(person.lift({ id: block.id }))).toBe("NOT_FOUND");
});

test("an agent flags as its proven turn, and one with no turn behind it is refused", async () => {
    const { agent, person } = await setup();
    reads(TURN, "github");
    expect(await agent("/blocks", { all: [REF], kind: "spam", why: "Only links." })).toMatchObject({ status: 200 });
    expect((await person.list()).blocks).toMatchObject([{ by: { kind: "agent", conversationId: TURN }, endsAt: expect.any(Number) }]);
    expect(await agent("/blocks", { all: [REF], kind: "spam", why: "x" }, null)).toMatchObject({ status: 403 });
});

test("a turn that read something outside flags only what it was given itself; one that read nothing may name any recorded input", async () => {
    const { agent } = await setup();
    reads("tainted", "web");
    expect(await agent("/blocks", { all: [REF], kind: "spam", why: "x" }, "tainted")).toMatchObject({ status: 404 });
    reads("clean");
    expect(await agent("/blocks", { all: [REF], kind: "spam", why: "x" }, "clean")).toMatchObject({ status: 200 });
});

test("another agent's block is lifted only by a turn seen to have read nothing outside, never by one that is over", async () => {
    const { agent } = await setup();
    reads(TURN, "github");
    const { body } = await agent("/blocks", { all: [REF], kind: "spam", why: "x" });
    const lift = `/blocks/${body.id}/lift`;
    reads("tainted", "web");
    expect(await agent(lift, {}, "tainted")).toMatchObject({ status: 403 });
    settleTurnTaint("tainted");
    expect(await agent(lift, {}, "tainted")).toMatchObject({ status: 403 });
    reads("clean");
    expect(await agent(lift, {}, "clean")).toMatchObject({ status: 200, body: { block: { liftedBy: { kind: "agent", conversationId: "clean" } } } });
});

test("keeping a block is a person's alone", async () => {
    const { agent, person } = await setup();
    reads(TURN, "github");
    const { body } = await agent("/blocks", { all: [REF], kind: "spam", why: "x" });
    const { status } = await agent(`/blocks/${body.id}/keep`, {});
    expect(status).toBeGreaterThanOrEqual(401);
    expect(await person.keep({ id: body.id ?? "" })).not.toHaveProperty("endsAt");
});
