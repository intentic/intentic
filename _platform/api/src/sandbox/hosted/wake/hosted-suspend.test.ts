import { CONNECT_TOKEN_HEADER } from "@intentic/api-contract";
import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { type FakeFly, installFakeFly } from "@intentic/testing/fly-fake";
import { refusedFetchError } from "@intentic/testing/real-failures";
import { pino } from "pino";
import { fakeHostedAppLock } from "../../../testing.js";
import { fakeWakeAlarms, hostedWakeConfig, type WakeAlarmRow, wakeAlarmRow } from "./hosted-wake.testing.js";

jest.doMock(`../hosted-app-lock.js`, () => ({ withHostedAppLock: fakeHostedAppLock }));
// The bounded wait for the app's lock ends at once, as it does when the holder keeps it.
jest.doMock(`node:timers/promises`, () => ({ setTimeout: async () => undefined }));
const { hostedSuspendRoutes } = await import("./hosted-suspend.js");

const logger = pino({ level: "silent" });
const MINUTE = 60_000;
// Met here, before the fake stands in for the fetch that meets it.
const unanswered = await refusedFetchError();
let fly: FakeFly;

beforeEach(() => {
    fly = installFakeFly((name, value) => stubGlobal(name, value));
});
afterEach(() => {
    unstubAllGlobals();
});

// One hosted sandbox asleep-to-be: its machine up on the fake, idle since before anyone could have woken it.
const idle = (change: (row: WakeAlarmRow & { hosted: NonNullable<WakeAlarmRow["hosted"]> }) => void = () => undefined, maxMb = 4_096) => {
    const row = wakeAlarmRow(null);
    if (row.hosted === null) {
        throw new Error("the row under test is hosted");
    }
    const hosted = row.hosted;
    const { machine } = fly.seedSandbox(hosted.appName);
    hosted.machineId = machine.id;
    hosted.wokeAt = new Date(Date.now() - 30 * MINUTE);
    row.personSeenAt = new Date(Date.now() - 25 * MINUTE);
    const sleeper = { ...row, hosted };
    change(sleeper);
    machine.config = { guest: { memory_mb: sleeper.hosted.memoryMb } };
    const config = hostedWakeConfig();
    config.hosted.suspendMaxMemoryMb = maxMb;
    const { prisma } = fakeWakeAlarms([sleeper]);
    const app = hostedSuspendRoutes({ prisma, config, logger });
    const ask = async (question: string, token = "connect-s1") => {
        const response = await app.request("/sandbox/hosted/sleep", {
            method: "POST",
            headers: { "content-type": "application/json", [CONNECT_TOKEN_HEADER]: token },
            body: JSON.stringify({ ask: question }),
        });
        return { status: response.status, body: (await response.json()) as { ok?: boolean; sleep?: string } };
    };
    return { ask, machine, row: sleeper };
};
const suspends = (): number => fly.called("POST", "/suspend").length;

test.each([
    ["suspending is off, as it is until the setting says how large a machine it is for", 4_096, hostedWakeConfig().hosted.suspendMaxMemoryMb],
    ["the machine is past the size", 8_192, 4_096],
])("stops, asking the provider nothing, when %s", async (_name, memoryMb, maxMb) => {
    const { ask, machine } = idle((row) => {
        row.hosted.memoryMb = memoryMb;
    }, maxMb);
    expect(await ask("suspend")).toEqual({ status: 200, body: { ok: true, sleep: "stop" } });
    expect(machine.state).toBe("started");
    expect(suspends()).toBe(0);
});

test("an idle machine within the size is suspended", async () => {
    const { ask, machine } = idle();
    expect(await ask("suspend")).toEqual({ status: 200, body: { ok: true, sleep: "suspending" } });
    expect(machine.state).toBe("suspended");
});

test("a machine the provider will not suspend stops", async () => {
    // Allowed by the setting and refused by the provider, which is the last word on its own limit.
    const { ask, machine } = idle((row) => {
        row.hosted.memoryMb = 8_192;
    }, 16_384);
    expect((await ask("suspend")).body.sleep).toBe("stop");
    expect(suspends()).toBe(1);
    expect(machine.state).toBe("started");
    fly.fail({ status: 503 });
    expect((await ask("suspend")).body.sleep).toBe("stop");
});

// Fly may have taken it, and a daemon told to stop would be frozen halfway through stopping.
test("a suspend the provider never answered is waited out, not stopped over", async () => {
    const { ask } = idle();
    const answer = globalThis.fetch;
    stubGlobal("fetch", (input: string, init?: RequestInit) =>
        String(input).endsWith("/suspend") ? Promise.reject(unanswered) : answer(input, init),
    );
    expect((await ask("suspend")).body.sleep).toBe("suspending");
});

test.each([
    ["an image on trial", { unprovenImage: "registry.test/next" }],
    ["an image on probation", { probationSince: new Date() }],
    ["a build under way", { buildingId: "b1" }],
    ["a move under way", { migratingId: "m1" }],
    ["a move left half done", { strandedAt: new Date() }],
])("%s stops the machine, so its next start is a boot", async (_name, held) => {
    const { ask } = idle((row) => {
        Object.assign(row.hosted, held);
    });
    expect((await ask("suspend")).body.sleep).toBe("stop");
    expect(suspends()).toBe(0);
});

test.each([
    [
        "a person",
        (row: WakeAlarmRow) => {
            row.personSeenAt = new Date();
        },
    ],
    [
        "a request at a wake door",
        (row: WakeAlarmRow) => {
            row.requestWakeAt = new Date(Date.now() - 5 * MINUTE);
        },
    ],
    [
        "the alarm",
        (row: WakeAlarmRow) => {
            row.scheduledWakeRetryAt = new Date(Date.now() + 5 * MINUTE);
        },
    ],
    [
        "a start already metered",
        (row: WakeAlarmRow) => {
            if (row.hosted !== null) {
                row.hosted.wokeAt = new Date();
            }
        },
    ],
])("a wake by %s while the daemon was going to sleep wins over the sleep", async (_name, woke) => {
    const { ask } = idle(woke);
    expect((await ask("suspend")).body.sleep).toBe("woken");
    expect(suspends()).toBe(0);
    expect((await ask("woken")).body.sleep).toBe("woken");
});

// The daemon let its tunnel go before it asked, so the visitor's wake found the machine still running and started nothing:
// a stop now would lose it, whether or not this machine could have been suspended.
test.each([
    ["suspending is off", {}, 0],
    ["the machine is past the size", { memoryMb: 8_192 }, 4_096],
    ["its image is on trial", { unprovenImage: "registry.test/next" }, 4_096],
])("a visit while the daemon was going to sleep keeps it up although %s", async (_name, held, maxMb) => {
    const { ask, machine } = idle((row) => {
        Object.assign(row.hosted, held);
        row.personSeenAt = new Date();
    }, maxMb);
    expect((await ask("suspend")).body.sleep).toBe("woken");
    expect(machine.state).toBe("started");
    expect(suspends()).toBe(0);
});

test("asking only whether anybody woke it suspends nothing", async () => {
    const { ask } = idle();
    expect((await ask("woken")).body.sleep).toBe("suspending");
    expect(suspends()).toBe(0);
});

test("a machine whose app is held by a change stops, and one held by a wake carries on", async () => {
    const { ask, row } = idle();
    const release = Promise.withResolvers<void>();
    const holding = fakeHostedAppLock(hostedWakeConfig(), row.hosted.appName, true, () => release.promise);
    expect((await ask("suspend")).body.sleep).toBe("stop");
    row.personSeenAt = new Date();
    expect((await ask("suspend")).body.sleep).toBe("woken");
    release.resolve();
    await holding;
    expect(suspends()).toBe(0);
});

test("only a hosted sandbox's own token asks, and only a question there is", async () => {
    const { ask } = idle();
    expect((await ask("suspend", "somebody-else")).status).toBe(404);
    expect((await ask("hibernate")).status).toBe(400);
    expect(suspends()).toBe(0);
});
