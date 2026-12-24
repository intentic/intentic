import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { type FakeFly, installFakeFly } from "@intentic/testing/fly-fake";
import { pino } from "pino";
import { hostedWakeConfig } from "./hosted-wake.testing.js";

const pause = jest.fn(async (): Promise<undefined> => undefined);
jest.doMock("node:timers/promises", () => ({ setTimeout: pause }));
const { startHosted } = await import("./start-hosted.js");

const logger = pino({ level: "silent" });
let fly: FakeFly;

beforeEach(() => { fly = installFakeFly((name, value) => stubGlobal(name, value)); pause.mockReset(); });
afterEach(() => { unstubAllGlobals(); });

const asleep = (state: string) => {
    const { machine } = fly.seedSandbox("app");
    machine.state = state;
    machine.snapshot = state === "suspended";
    return { machine, start: () => startHosted(hostedWakeConfig(), { appName: "app", machineId: machine.id }, logger) };
};

test("a suspended machine resumes on one start, and one whose snapshot is gone boots on the same start", async () => {
    const { machine, start } = asleep("suspended");
    await start();
    expect(machine.cameUp).toBe("resumed");
    machine.state = "suspended";
    machine.snapshot = false;
    await start();
    expect(machine.cameUp).toBe("booted");
    expect(fly.called("POST", "/start")).toHaveLength(2);
    expect(fly.called("POST", "/stop")).toEqual([]);
});

// A snapshot Fly holds and cannot restore would refuse every start for good: thrown away, the disk boots.
test("a machine that will not resume has its snapshot discarded and boots cold", async () => {
    const { machine, start } = asleep("suspended");
    fly.fail({ snapshotWontResume: true });
    await start();
    expect([machine.state, machine.cameUp]).toEqual(["started", "booted"]);
    // Refused twice before it is given up: one refusal may be the provider's hiccup.
    expect(fly.called("POST", "/start")).toHaveLength(3);
    expect(fly.called("POST", "/stop")).toHaveLength(1);
    expect(fly.indexOf("POST", "/stop")).toBeGreaterThan(fly.indexOf("POST", "/start"));
});

test("a snapshot outlives a host with no room for it", async () => {
    const { machine, start } = asleep("suspended");
    const answer = globalThis.fetch;
    stubGlobal("fetch", (input: string, init?: RequestInit) =>
        String(input).endsWith("/start")
            ? Promise.resolve(new Response(JSON.stringify({ error: "insufficient resources available to fulfill request: could not reserve resource for machine" }), { status: 412 }))
            : answer(input, init),
    );
    await expect(start()).rejects.toThrow(/insufficient resources/);
    expect(machine).toMatchObject({ state: "suspended", snapshot: true });
    expect(fly.called("POST", "/stop")).toEqual([]);
});

test("a machine still being suspended is asked again until it takes the start", async () => {
    const { machine, start } = asleep("suspending");
    const answer = globalThis.fetch;
    let refusals = 0;
    stubGlobal("fetch", (input: string, init?: RequestInit) => {
        if (machine.state === "suspending" && String(input).endsWith("/start")) {
            refusals += 1;
            return Promise.resolve(new Response(JSON.stringify({ error: "machine is suspending" }), { status: 412 }));
        }
        return answer(input, init);
    });
    pause.mockImplementation(async () => {
        if (refusals === 3) {
            machine.state = "suspended";
            machine.snapshot = true;
        }
        return undefined;
    });
    await start();
    expect(refusals).toBe(3);
    expect(machine.cameUp).toBe("resumed");
    expect(fly.called("POST", "/stop")).toEqual([]);
});

test("a machine stuck being suspended ends in the provider's refusal, not in a wait without end", async () => {
    const { start } = asleep("suspending");
    const answer = globalThis.fetch;
    stubGlobal("fetch", (input: string, init?: RequestInit) =>
        String(input).endsWith("/start") ? Promise.resolve(new Response(JSON.stringify({ error: "machine is suspending" }), { status: 412 })) : answer(input, init),
    );
    await expect(start()).rejects.toThrow(/suspending/);
    expect(pause.mock.calls.length).toBeLessThan(30);
});
