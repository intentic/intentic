import { DEVICE_FEATURE_OS_USAGE, type DeviceFacts } from "@intentic/sandbox-contract/schemas/hosts";
import type { Zone } from "@intentic/sandbox-contract/time/zone";
import { unstubbed } from "@intentic/testing";
import { momentOf, type UsageDevice, usageDevices, usageTool, type UsageToolDeps } from "./usage-tool.js";
import type { UsageEntry } from "./usage-store.js";
import { EVENING, HOUR, report, steps } from "./usage.testing.js";

const NOW = EVENING + 14 * HOUR;
const WARSAW = "Europe/Warsaw" as Zone;
const facts = (features: DeviceFacts["features"] = [DEVICE_FEATURE_OS_USAGE]) =>
    unstubbed<DeviceFacts>("facts", {
        features,
        intenticOs: { name: "Intentic OS", edition: "desktop", version: "2026.12.28.1449", channel: "stable" },
    });
const jurek: UsageDevice = { platform: "linux", enrolled: true, online: false, facts: facts() };

const deps = (device: UsageDevice | undefined, entries: readonly UsageEntry[] = []): UsageToolDeps => ({
    store: {
        read: async (_card, since, until) => entries.filter((entry) => entry.until > since && entry.at < until),
        span: async () => {
            const [first, last] = [entries[0], entries.at(-1)];
            return first === undefined || last === undefined ? undefined : { since: first.at, until: last.until };
        },
    },
    device: async () => device,
    zone: async () => WARSAW,
    now: () => NOW,
    own: "work/3f9a1c22b07e",
});
const ask = async (tool: UsageToolDeps, args: Record<string, string> = {}): Promise<string> =>
    JSON.stringify(await usageTool(tool).call(args, "jurek"));
const night = (): UsageEntry => {
    const {
        version,
        programs,
        captures,
        steps: all,
    } = report(
        steps(EVENING, 24, { parts: [{ part: "session/browser", cpuMs: 1000, memory: 5 }], machine: { batteryJoules: 900, packageJoules: 300 } }),
    );
    return { at: EVENING, until: EVENING + 2 * HOUR, version, steps: all, programs, captures };
};

test("last night has an answer with the computer off, which says that it is and since when nothing came", async () => {
    const said = await ask(deps(jurek, [night()]), { since: "2026-12-27T20:00", until: "2026-12-28 08:00" });
    expect(said).toContain("jurek, 2026-12-27 20:00 to 2026-12-28 08:00 (Europe/Warsaw): measured for 2.0 h");
    expect(said).toContain("battery, estimated");
    expect(said).toContain("Its last figures here are of 2026-12-27 23:00 (Europe/Warsaw). It is not connected now.");
    expect(said).toContain('"isError":false');
});

test("why there is nothing is said from the first thing that is missing", async () => {
    const said = async (device: UsageDevice | undefined): Promise<string> => await ask(deps(device));
    expect(await said(undefined)).toContain("has never connected");
    expect(await said({ ...jurek, enrolled: false })).toContain("has never connected");
    expect(await said({ ...jurek, facts: undefined })).toContain("has not connected since this sandbox started");
    expect(await said({ ...jurek, platform: "windows", facts: undefined })).toContain("does not run Intentic OS");
    expect(await said({ ...jurek, facts: unstubbed<DeviceFacts>("facts", { features: [], intenticOs: undefined }) })).toContain(
        "does not run Intentic OS",
    );
    expect(await said({ ...jurek, facts: facts([]) })).toContain("too old");
    expect(await said(jurek)).toContain("its own setting `telemetry` is not `send`");
});

test("a time without figures says which times have them", async () => {
    const said = await ask(deps({ ...jurek, online: true }, [night()]), { since: "3h" });
    expect(said).toContain(
        'figures of \\"jurek\\" from 2026-12-27 21:00 to 2026-12-27 23:00 (Europe/Warsaw), and none between 2026-12-28 08:00 and 2026-12-28 11:00',
    );
    expect(said).toContain("no longer `send`");
});

test("a time is read as it was meant, and one that cannot be is answered with how to write it", async () => {
    expect(momentOf("12h", NOW, WARSAW)).toBe(NOW - 12 * HOUR);
    expect(momentOf("2026-12-27T21:00", NOW, WARSAW)).toBe(EVENING);
    expect(momentOf("2026-12-27T21:00:00+01:00", NOW, WARSAW)).toBe(EVENING);
    expect(momentOf("2026-12-27T20:00:00Z", NOW, WARSAW)).toBe(EVENING);
    expect(momentOf("2026-12-28", NOW, WARSAW)).toBe(EVENING + 3 * HOUR);
    const usage = deps(jurek, [night()]);
    for (const [args, words] of [
        [{ since: "last night" }, "are times like"],
        [{ since: "1h", until: "2h" }, "has to be before"],
        [{ every: "often" }, "is a length like"],
        [{ every: "0m" }, "is a length like"],
    ] as const) {
        const said = await ask(usage, args);
        expect(said).toContain(words);
        expect(said).toContain('"isError":true');
    }
    // A day before `until` where only that is given.
    expect(await ask(usage, { until: "2026-12-28T00:00" })).toContain("jurek, 2026-12-27 00:00 to 2026-12-28 00:00");
    // No further back than anything is kept.
    expect(await ask(usage, { since: "999d" })).toContain("jurek, 2026-09-29 12:00 to 2026-12-28 11:00");
});

test("it is listed for the computers it may have something to say of", async () => {
    const devices: Readonly<Record<string, UsageDevice>> = {
        jurek,
        fresh: { ...jurek, facts: undefined },
        z440: { ...jurek, facts: unstubbed<DeviceFacts>("facts", { features: [], intenticOs: undefined }) },
        rog: { platform: "windows", enrolled: true, online: false },
        marta: { platform: "windows", enrolled: true, online: false },
    };
    const kept = {
        device: async (id: string) => devices[id],
        store: { read: async () => [], span: async (id: string) => (id === "marta" ? { since: 0, until: 1 } : undefined) },
    };
    expect(await usageDevices(kept, [...Object.keys(devices), "gone"])).toEqual(["jurek", "fresh", "marta"]);
});
