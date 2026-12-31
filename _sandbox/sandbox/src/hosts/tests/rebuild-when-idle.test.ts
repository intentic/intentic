import type { DeviceFlowLine, DeviceSandboxFlow } from "@intentic/sandbox-contract/schemas/devices";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { createRebuildWhenIdle, type RebuildWhenIdle, type RebuildWhenIdleDeps } from "../idle/rebuild-when-idle.js";

// "Rebuild now" cut four agents mid-turn. Asked to wait, the sandbox holds the rebuild until no agent is mid-turn, then
// hands it to the device exactly as the button would, asking the next boot to resume whatever the restart still cuts; a
// device that answers in words instead of restarting leaves nothing asked and says why. What else holds a wait is
// quiet-wait.test.ts's.

let busy: string[] = [];
let relayed: DeviceSandboxFlow[] = [];
// What the device answers: nothing (the stream dies at the cutover, as a real swap of this sandbox does), or words.
let answer: DeviceFlowLine[] = [];
let asks: string[] = [];
let waiter: RebuildWhenIdle | undefined;

const ASK = { host: "rog", hash: "approved" };
const REBUILDS = ["announce", "ask"];

const make = (over: Partial<RebuildWhenIdleDeps> = {}): RebuildWhenIdle => {
    waiter = createRebuildWhenIdle({
        holds: async () => (busy.length === 0 ? [] : [{ kind: "agents", names: [...busy] }]),
        async *relay(_host, flow) {
            relayed.push(flow);
            yield* answer;
        },
        restartResume: {
            ask: async () => void asks.push("ask"),
            withdraw: async () => void asks.push("withdraw"),
            take: async () => false,
            announce: async () => void asks.push("announce"),
        },
        slug: () => "work",
        logger: { info: () => undefined, warn: () => undefined },
        pollMs: 5,
        cutoverGraceMs: 1_000,
        now: () => 1_000,
        ...over,
    });
    return waiter;
};

const tick = (ms = 20): Promise<void> => advanceTimersByTimeAsync(ms);

beforeEach(() => {
    jest.useFakeTimers();
    busy = [];
    relayed = [];
    answer = [];
    asks = [];
});
afterEach(() => {
    waiter?.stop();
    jest.useRealTimers();
});

test("waits while an agent is mid-turn, naming it, rebuilds once none is, and says so when the device is lost on the way", async () => {
    busy = ["LEDGERLY", "ORCHESTRATOR"];
    const rebuild = make();
    await rebuild.ask(ASK);
    await tick();
    expect(relayed).toEqual([]);
    expect(rebuild.state()).toMatchObject({ ...ASK, phase: "waiting", waitingOn: ["LEDGERLY", "ORCHESTRATOR"] });

    busy = [];
    await tick();
    expect(relayed).toEqual([{ op: "rebuild", slug: "work", hash: "approved" }]);
    // The stream dying at the cutover never lets this process withdraw the resume ask.
    expect(asks).toEqual(REBUILDS);
    expect(rebuild.state()?.phase).toBe("rebuilding");
    expect(rebuild.cancel()).toBe("started");
    expect(rebuild.state()?.phase).toBe("rebuilding");

    // Still up long after: that was no cutover.
    await tick(1_000);
    expect(rebuild.state()).toMatchObject({ phase: "failed", message: expect.stringContaining("Lost contact with that device") });
});

test("a waiting rebuild is withdrawn and never starts", async () => {
    busy = ["LEDGERLY"];
    const rebuild = make();
    await rebuild.ask(ASK);
    expect(rebuild.cancel()).toBeUndefined();
    expect(rebuild.state()).toBeUndefined();
    busy = [];
    await tick();
    expect(relayed).toEqual([]);
    expect(asks).toEqual([]);
});

// A live apply goes into the running container, which cuts nobody: nothing is asked of the next boot.
test.each([
    ["rebuild", false, [...REBUILDS, "withdraw"]],
    ["live apply", true, []],
])("a %s the device refuses leaves nothing asked of the next boot and says why until dismissed; one it finishes in words just ends", async (_, live, asked) => {
    answer = [{ kind: "line", text: "checking the overlay" }, { kind: "error", message: "Manage sandboxes is off on rog." }];
    const rebuild = make();
    await rebuild.ask({ ...ASK, live });
    await tick();
    expect(asks).toEqual(asked);
    expect(rebuild.state()).toMatchObject({ phase: "failed", message: "Manage sandboxes is off on rog." });
    expect(rebuild.cancel()).toBeUndefined();
    expect(rebuild.state()).toBeUndefined();

    answer = [{ kind: "result", message: "Already running that environment." }];
    asks = [];
    await rebuild.ask({ ...ASK, live });
    await tick();
    expect(asks).toEqual(asked);
    expect(rebuild.state()).toBeUndefined();
});

test("a live apply is handed over at once, agents mid-turn or not, and a stream that just stops is a lost device", async () => {
    busy = ["LEDGERLY"];
    answer = [{ kind: "line", text: "building" }];
    const apply = make();
    await apply.ask({ ...ASK, live: true });
    await tick();
    expect(relayed).toEqual([{ op: "apply", slug: "work", hash: "approved" }]);
    expect(apply.state()).toMatchObject({ phase: "failed", live: true, message: expect.stringContaining("during the apply") });
});

// (2026-12-09) A rebuild the relay would refuse whenever it ran (the device's ic would start this sandbox without its Nix
// volume: flows/nix-volume-gate.ts) shows on the card at once, not after waiting out every agent mid-turn.
test("a rebuild the relay would refuse is failed at once with the refusal, and never relayed", async () => {
    busy = ["LEDGERLY"];
    const rebuild = make({ refusal: async (_host, flow) => `${flow.op} of ${flow.slug} would lose its Nix volume` });
    await rebuild.ask(ASK);
    expect(rebuild.state()).toMatchObject({ phase: "failed", message: "rebuild of work would lose its Nix volume", waitingOn: [] });
    busy = [];
    await tick();
    expect(relayed).toEqual([]);
    expect(asks).toEqual([]);
});
