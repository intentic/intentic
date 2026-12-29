import { readFileSync } from "node:fs";
import { join } from "node:path";
import { repoRoot } from "@intentic/constants/node";
import { type IntenticOsUsage, type IntenticOsUsageAsk, IntenticOsUsageSchema } from "@intentic/sandbox-contract/schemas/intentic-os-usage";
import { OsUsageReportSchema, type OsUsageReport } from "@intentic/sandbox-contract/schemas/os-usage-report";
import { refusedFetchError } from "@intentic/testing/real-failures";
import { z } from "zod";
import { startUsageReports, usageRounds } from "./usage-reports.js";

/* What this computer hands to its sandbox of its use, and that nothing goes anywhere while its setting keeps it here. */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOW = Date.parse("2026-12-28T08:03:20Z");
const NEWEST = Date.parse("2026-12-28T08:00:00Z");

const [EXAMPLE] = z
    .object({ usage: z.array(IntenticOsUsageSchema) })
    .parse(JSON.parse(readFileSync(join(repoRoot(import.meta.url), "_shared/sandbox-contract/golden/intentic-os.json"), "utf8"))).usage;

// The system's answer to one ask: the golden's figures, in the steps that were asked for. `off` are times it was not on.
const answered = (ask: IntenticOsUsageAsk, telemetry: IntenticOsUsage["telemetry"], off: (at: number) => boolean): IntenticOsUsage => {
    const [step] = EXAMPLE?.steps ?? [];
    if (EXAMPLE === undefined || step === undefined) {
        throw new Error("the golden has no example of a computer that sends its figures");
    }
    const { since, until = NOW, steps = 1 } = ask;
    const length = (until - since) / steps;
    const all = Array.from({ length: steps }, (_, index) => since + index * length);
    const measured = (at: number) => (off(at) ? { seconds: 0, asleepSeconds: 0 } : { seconds: length / 1000, asleepSeconds: 0 });
    return { ...EXAMPLE, telemetry, steps: telemetry === "off" ? [] : all.map((at) => ({ ...step, at, until: at + length, ...measured(at) })) };
};

interface World {
    now: number;
    telemetry: IntenticOsUsage["telemetry"];
    // What each sandbox holds, and how it answers when it is not well.
    until: number | undefined;
    status: number;
    links: { sandboxUrl: string; token: string }[];
}

const setUp = (start: Partial<World> = {}, off: (at: number) => boolean = () => false) => {
    const world: World = {
        now: NOW,
        telemetry: "send",
        until: undefined,
        status: 200,
        links: [{ sandboxUrl: "https://alpha.example", token: "iht_a" }],
        ...start,
    };
    const asks: IntenticOsUsageAsk[] = [];
    const calls: { method: string; url: string; auth: string | null }[] = [];
    const posted: OsUsageReport[] = [];
    const said: string[] = [];
    let broken: Error | undefined;
    const round = usageRounds({
        links: () => world.links,
        now: () => world.now,
        log: (line) => void said.push(line),
        read: async (ask) => {
            asks.push(ask);
            if (broken !== undefined) {
                throw broken;
            }
            return answered(ask, world.telemetry, off);
        },
        // A sandbox as the daemon's own store answers (hosts/os-usage/usage-store.ts).
        fetch: async (input, init) => {
            calls.push({ method: init?.method ?? "GET", url: new URL(String(input)).href, auth: new Headers(init?.headers).get("authorization") });
            if (world.status === 0) {
                throw await refusedFetchError();
            }
            if (world.status !== 200) {
                return new Response("{}", { status: world.status });
            }
            if (init?.method !== "POST") {
                return Response.json({ until: world.until });
            }
            const body: unknown = JSON.parse(String(init.body));
            const report = OsUsageReportSchema.strict().parse(body);
            if (world.until !== undefined && (report.steps[0]?.at ?? 0) < world.until) {
                return Response.json({ taken: false, until: world.until });
            }
            posted.push(report);
            world.until = report.steps.at(-1)?.until;
            return Response.json({ taken: true, until: world.until });
        },
    });
    return { world, asks, calls, posted, said, round, breakIc: (error: Error | undefined) => void (broken = error) };
};

test("with a setting that is not send no sandbox is even asked, and the next look is a while away", async () => {
    for (const telemetry of ["local", "off"] as const) {
        const { round, calls, asks, said } = setUp({ telemetry });
        expect(await round()).toBe(HOUR);
        expect(calls).toEqual([]);
        expect(asks).toHaveLength(1);
        expect(said).toEqual([]);
    }
});

test("what came since is posted in steps of five minutes on the link's token, without names and pages", async () => {
    const { round, world, calls, posted, asks } = setUp({ until: NEWEST - 15 * MINUTE });
    expect(await round()).toBe(15 * MINUTE);
    expect(calls).toEqual([
        { method: "GET", url: "https://alpha.example/system/hosts/os-usage", auth: "Bearer iht_a" },
        { method: "POST", url: "https://alpha.example/system/hosts/os-usage", auth: "Bearer iht_a" },
    ]);
    expect(posted[0]?.steps.map((step) => (NEWEST - step.at) / MINUTE)).toEqual([15, 10, 5]);
    expect(posted[0]).toMatchObject({ telemetry: "send", version: EXAMPLE?.version, programs: EXAMPLE?.programs, captures: EXAMPLE?.captures });
    expect(asks.every((ask) => ask.names === undefined)).toBe(true);

    // The next round goes on from there without asking the sandbox again.
    world.now += 15 * MINUTE;
    await round();
    expect(calls).toHaveLength(3);
    expect(posted[1]?.steps.map((step) => (step.at - NEWEST) / MINUTE)).toEqual([0, 5, 10]);
});

test("a sandbox with nothing gets the last 14 days, in rounds that follow closely until it has caught up", async () => {
    const { round, world, posted } = setUp({}, (at) => at < NEWEST - 11 * HOUR);
    const waits: number[] = [];
    while (waits.at(-1) !== 15 * MINUTE && waits.length < 60) {
        waits.push(await round());
    }
    // 14 days are 4,032 steps, 120 an ask.
    expect(waits).toHaveLength(34);
    expect(new Set(waits.slice(0, -1))).toEqual(new Set([MINUTE]));
    // The days it was off are no report at all.
    expect(posted.flatMap((report) => report.steps)).toHaveLength(11 * 12);
    expect(Math.max(...posted.map((report) => report.steps.length))).toBeLessThanOrEqual(120);
    expect(world.until).toBe(NEWEST);
});

test("a report whose answer was lost is not sent a second time", async () => {
    const { round, world, calls, posted } = setUp({ until: NEWEST - 10 * MINUTE });
    await round();
    world.status = 502;
    world.now += 15 * MINUTE;
    expect(await round()).toBe(15 * MINUTE);
    // It had taken it all the same.
    world.status = 200;
    world.until = NEWEST + 15 * MINUTE;
    world.now += 15 * MINUTE;
    await round();
    expect(calls.at(-2)?.method).toBe("GET");
    expect(posted.at(-1)?.steps.map((step) => (step.at - NEWEST) / MINUTE)).toEqual([15, 20, 25]);
});

test("a sandbox that is down is said once, and tried again each round", async () => {
    const { round, world, said, calls, posted } = setUp({ status: 0, until: NEWEST - 5 * MINUTE });
    for (let times = 0; times < 4; times += 1) {
        expect(await round()).toBe(15 * MINUTE);
    }
    expect(calls).toHaveLength(4);
    expect(said).toHaveLength(1);
    world.status = 200;
    await round();
    expect(posted).toHaveLength(1);
});

test("a daemon without the route is left alone for a day and not spoken of, one that refuses for an hour", async () => {
    const older = setUp({ status: 404 });
    for (let at = 0; at < DAY; at += 15 * MINUTE) {
        older.world.now = NOW + at;
        await older.round();
    }
    expect(older.calls).toHaveLength(1);
    expect(older.said).toEqual([]);
    older.world.now = NOW + DAY;
    await older.round();
    expect(older.calls).toHaveLength(2);

    const refusing = setUp({ status: 401 });
    for (let at = 0; at < 2 * HOUR; at += 15 * MINUTE) {
        refusing.world.now = NOW + at;
        await refusing.round();
    }
    expect(refusing.calls).toHaveLength(2);
    expect(refusing.said).toHaveLength(1);
});

test("one sandbox that fails costs the others nothing", async () => {
    const { round, world, calls } = setUp({ until: NEWEST - 5 * MINUTE });
    world.links = [{ sandboxUrl: "not a url", token: "iht_x" }, ...world.links];
    await round();
    expect(calls.map((call) => call.method)).toContain("POST");
});

test("an ic or a system without the figures is said once, and asked again seldom", async () => {
    const { round, said, calls, breakIc, posted } = setUp({ until: NEWEST - 5 * MINUTE });
    breakIc(new Error("`ic os telemetry show` failed.\n\nerror: unrecognized subcommand 'telemetry'"));
    expect([await round(), await round(), await round()]).toEqual([15 * MINUTE, HOUR, HOUR]);
    expect(said).toHaveLength(1);
    expect(said[0]).not.toContain("\n");
    expect(calls).toEqual([]);
    breakIc(undefined);
    expect(await round()).toBe(15 * MINUTE);
    expect(posted).toHaveLength(1);
});

test("a setting that is changed stops it at once, with nothing sent after", async () => {
    const { round, world, calls } = setUp({ until: NEWEST - 5 * MINUTE });
    await round();
    world.telemetry = "local";
    world.now += 15 * MINUTE;
    const before = calls.length;
    expect(await round()).toBe(HOUR);
    expect(await round()).toBe(HOUR);
    expect(calls).toHaveLength(before);
});

test("with no sandbox connected, and on a computer without Intentic OS, nothing is asked", async () => {
    const { round, asks } = setUp({ links: [] });
    expect(await round()).toBe(15 * MINUTE);
    expect(asks).toEqual([]);
    expect(
        startUsageReports(
            () => undefined,
            () => [],
            { release: "/nowhere/release.json" },
        ),
    ).toBeUndefined();
});
