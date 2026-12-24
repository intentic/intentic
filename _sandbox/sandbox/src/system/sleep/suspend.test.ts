import { pino } from "pino";
import { type Clocks, GIVE_UP_MS, platformSleepAsk, type SleepAnswer, type SleepAsk, sleepBySuspend, sleptBetween } from "./suspend.js";
import { testConfig } from "../../env.config.testing.js";

const logger = pino({ level: "silent" });
const HOUR = 3_600_000;

// A machine's two clocks, moved only by the looks taken at them. `at` runs what happens to the machine as the look begun
// at that many milliseconds of running time ends, a freeze and its resume among them.
const machine = (events: Readonly<Record<number, (clocks: { wall: number; monotonic: number }) => void>> = {}) => {
    const now = { wall: 1_790_000_000_000, monotonic: 5_000 };
    let ran = 0;
    const clocks: Clocks = {
        wall: () => now.wall,
        monotonic: () => now.monotonic,
        wait: async (ms) => {
            // Whatever a question's answer set going lands before the next look, as it would in 200 ms.
            await new Promise((resolve) => setImmediate(resolve));
            ran += ms;
            now.wall += ms;
            now.monotonic += ms;
            events[ran]?.(now);
        },
    };
    return { clocks, ran: () => ran };
};

const answering = (answers: { readonly suspend: () => Promise<SleepAnswer>; readonly woken?: () => Promise<SleepAnswer> }) => {
    const asked: string[] = [];
    const ask: SleepAsk = (question) => {
        asked.push(question);
        return question === "suspend" ? answers.suspend() : (answers.woken ?? (async () => "suspending"))();
    };
    return { asked, ask };
};
const suspending = async (): Promise<SleepAnswer> => "suspending";

test("a resume is noticed at the first look after the clock is set right", async () => {
    const { asked, ask } = answering({ suspend: suspending });
    const { clocks, ran } = machine({ 1_000: (now) => { now.wall += 9 * HOUR; } });
    expect(await sleepBySuspend(ask, logger, clocks)).toBe(true);
    expect(ran()).toBe(1_000);
    expect(asked).toEqual(["suspend"]);
});

// The freeze takes the platform's answer with it: the socket dies, or never says anything again.
test.each([
    ["fails", () => Promise.reject(new Error("socket hang up"))],
    ["never settles", () => new Promise<SleepAnswer>(() => {})],
])("a resume is noticed though the question that asked for the sleep %s", async (_name, suspend) => {
    const { ask } = answering({ suspend });
    const { clocks, ran } = machine({ 2_000: (now) => { now.wall += HOUR; } });
    expect(await sleepBySuspend(ask, logger, clocks)).toBe(true);
    expect(ran()).toBe(2_000);
});

test("a machine the platform will not suspend stops at once", async () => {
    const { ask } = answering({ suspend: async () => "stop" });
    const { clocks, ran } = machine();
    expect(await sleepBySuspend(ask, logger, clocks)).toBe(false);
    expect(ran()).toBeLessThanOrEqual(400);
});

test("a machine woken before it slept carries on", async () => {
    const { ask } = answering({ suspend: async () => "woken" });
    expect(await sleepBySuspend(ask, logger, machine().clocks)).toBe(true);
});

// Too short a sleep to show on a clock, or a clock nothing has set right yet: the platform knows who it woke.
test("a sleep no clock shows is heard from the platform within seconds", async () => {
    const { asked, ask } = answering({ suspend: suspending, woken: async () => "woken" });
    const { clocks, ran } = machine();
    expect(await sleepBySuspend(ask, logger, clocks)).toBe(true);
    expect(ran()).toBeLessThanOrEqual(5_400);
    expect(asked).toEqual(["suspend", "woken"]);
});

// A hypervisor that moves the monotonic clock too makes a resume look like a stalled loop: only the platform can tell.
test("both clocks leaping together asks the platform there and then", async () => {
    let woken = false;
    const { asked, ask } = answering({ suspend: suspending, woken: async () => (woken ? "woken" : "suspending") });
    const { clocks, ran } = machine({
        // A stall of the loop: nobody woke it, and it goes on waiting to be frozen.
        400: (now) => { now.wall += 4_000; now.monotonic += 4_000; },
        1_000: (now) => { now.wall += HOUR; now.monotonic += HOUR; woken = true; },
    });
    expect(await sleepBySuspend(ask, logger, clocks)).toBe(true);
    expect(ran()).toBeLessThanOrEqual(1_400);
    expect(asked).toEqual(["suspend", "woken", "woken"]);
});

test("a machine nobody suspends and nobody wakes is stopped in the end", async () => {
    const { ask } = answering({ suspend: suspending });
    const { clocks, ran } = machine();
    expect(await sleepBySuspend(ask, logger, clocks)).toBe(false);
    expect(ran()).toBe(GIVE_UP_MS);
});

test("a question that failed on a machine still running ends in a stop once the platform answers", async () => {
    const { ask } = answering({ suspend: () => Promise.reject(new Error("bad gateway")) });
    const { clocks, ran } = machine();
    expect(await sleepBySuspend(ask, logger, clocks)).toBe(false);
    expect(ran()).toBeLessThan(6_000);
});

test("a stall, a clock set back and an ordinary look are no sleep", () => {
    expect(sleptBetween(200, 200)).toBe("no");
    expect(sleptBetween(1_500, 1_500)).toBe("no");
    expect(sleptBetween(-HOUR, 200)).toBe("no");
    expect(sleptBetween(HOUR, HOUR)).toBe("maybe");
    expect(sleptBetween(HOUR, 200)).toBe("yes");
});

describe("the platform's side of the question", () => {
    const servedBy = async (status: number, body: string, ask: "suspend" | "woken" = "suspend") => {
        const { createServer } = await import("node:http");
        const server = createServer((_request, response) => response.writeHead(status, { "content-type": "application/json" }).end(body));
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const address = server.address();
        const port = typeof address === "object" && address !== null ? address.port : 0;
        try {
            return await platformSleepAsk({ ...testConfig, connectToken: "tok", platform: { ...testConfig.platform, url: `http://127.0.0.1:${port}` } })(ask);
        } finally {
            server.closeAllConnections();
            server.close();
        }
    };

    it("reads its answer, and a platform from before the question as one that suspends nothing", async () => {
        expect(await servedBy(200, `{"ok":true,"sleep":"suspending"}`)).toBe("suspending");
        expect(await servedBy(404, `404 Not Found`)).toBe("stop");
    });

    it("reads an outage as no answer", async () => {
        await expect(servedBy(502, `{"error":"bad gateway"}`)).rejects.toThrow(/bad gateway/);
        await expect(servedBy(404, `{"error":"unknown"}`, "woken")).rejects.toThrow(/unknown/);
    });
});
