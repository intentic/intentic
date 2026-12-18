import { mkdtempSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AccountUsage, UsageWindow } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { allowanceGroups, type GroupSpec, type MeterSpec, windowsOf } from "@intentic/sandbox-contract/models/plan-pools";
import { accountLimitReset, fileAccountUsageStore } from "./account-usage.js";

// Path's parent directory doesn't exist yet; the store must create it on write.
const tempStore = () => {
    const path = join(mkdtempSync(join(tmpdir(), "account-usage-")), "history", "account-usage.json");
    return { store: fileAccountUsageStore(path), path };
};

const SECOND = 1000;
const HOUR = 3_600;
const WEEK = 7 * 86_400;
// Anchored once per file: two live reads of "an hour from now" could straddle a second and differ by one.
const NOW = Date.now();
const inAnHour = (): number => Math.floor((NOW + 3600 * SECOND) / SECOND);
const PLAN: GroupSpec = { id: "plan", gates: "all" };
const GEMINI_MODELS: GroupSpec = { id: "gemini", label: "Gemini models", gates: { models: ["gemini"] } };
const THIRD_PARTY_MODELS: GroupSpec = { id: "3p", label: "Claude and GPT models", gates: { models: ["claude", "gpt"] } };
// The plan's five-hour window, unless a test says otherwise.
const meter = (over: Partial<MeterSpec> = {}): MeterSpec => ({ group: PLAN, utilization: 42, resetsAt: inAnHour(), periodSeconds: 5 * HOUR, ...over });
const snapshot = (meters: readonly MeterSpec[] = [meter()], over: Partial<AccountUsage> = {}): AccountUsage => ({
    groups: allowanceGroups(meters),
    measuredAt: Date.now(),
    ...over,
});
const windowsAt = async (store: { read: () => Promise<Record<string, AccountUsage>> }, account: string): Promise<readonly UsageWindow[]> =>
    windowsOf((await store.read())[account]);

test("read is empty when the file is absent", async () => {
    const { store } = tempStore();
    expect(await store.read()).toEqual({});
});

test("a recorded snapshot survives a fresh store over the same path", async () => {
    const { store, path } = tempStore();
    const usage = snapshot();
    await store.record("acct-1", usage);
    // A new instance models the daemon restarting, or a browser reload.
    expect(await fileAccountUsageStore(path).read()).toEqual({ "acct-1": usage });
});

test("an account's disabled model family retires its prior quota windows immediately", async () => {
    const { store, path } = tempStore();
    const account = "gemini:account.json";
    const gemini = meter({ group: GEMINI_MODELS, periodSeconds: WEEK });
    const unavailableModels = { models: ["claude", "gpt"] };
    const old = [
        meter({ group: THIRD_PARTY_MODELS, periodSeconds: WEEK, missingSince: NOW / 1000 - 60 }),
        meter({ group: THIRD_PARTY_MODELS, periodSeconds: 5 * HOUR }),
    ];
    await store.record(account, snapshot([gemini, ...old]));
    await store.record(account, snapshot([], { unavailableModels }), { whole: true });
    expect(windowsOf((await fileAccountUsageStore(path).read())[account]).map(({ id, missingSince }) => [id, missingSince !== undefined])).toEqual([["gemini:7d", true]]);
    await store.record(account, snapshot([gemini]), { whole: true });
    expect((await store.read())[account]?.unavailableModels).toEqual(unavailableModels);
    const back = snapshot([gemini, ...old], { unavailableModels: "none" });
    await store.record(account, back, { whole: true });
    expect(await windowsAt(store, account)).toEqual(windowsOf(back));
});

test("snapshots for several accounts are kept side by side", async () => {
    const { store } = tempStore();
    await store.record("acct-1", snapshot([meter({ utilization: 10 })]));
    await store.record("acct-2", snapshot([meter({ utilization: 90 })]));
    expect((await windowsAt(store, "acct-1"))[0]?.utilization).toBe(10);
    expect((await windowsAt(store, "acct-2"))[0]?.utilization).toBe(90);
});

test("concurrent records leave a parseable file holding every account", async () => {
    const { store, path } = tempStore();
    // Turns on different accounts finish independently; the write queue keeps the file parseable regardless.
    const ids = Array.from({ length: 12 }, (_, index) => `acct-${index}`);
    await Promise.all(
        ids.map((id, index) => store.record(id, snapshot([meter({ utilization: index * 8, periodSeconds: (index + 1) * HOUR })]))),
    );
    expect(Object.keys(JSON.parse(await readFile(path, "utf8"))).toSorted()).toEqual(ids.toSorted());
});

// Dropping the reset window is how an account whose re-reads kept failing lost its five-hour row within hours while its
// weekly rows stayed: a partial card that read as complete.
test("a window that has reset stays on its account as lapsed, at the floor, beside the windows still live", async () => {
    const { store } = tempStore();
    const closedAt = Math.floor((Date.now() - 60 * SECOND) / SECOND);
    const rolledOver = meter({ utilization: 99, resetsAt: closedAt, rounded: true });
    await store.record("acct-1", snapshot([rolledOver, meter({ utilization: 40, periodSeconds: WEEK })]));
    expect(await windowsAt(store, "acct-1")).toEqual([
        { id: "plan:7d", utilization: 40, resetsAt: inAnHour(), periodSeconds: WEEK, gates: "all" },
        { id: "plan:5h", utilization: 0, periodSeconds: 5 * HOUR, gates: "all", within: "plan:7d", lapsedAt: closedAt },
    ]);
});

test("an account left with no live window is absent, not reported as measured-and-empty", async () => {
    const { store } = tempStore();
    await store.record("fresh", snapshot());
    await store.record("rolled-over", snapshot([meter({ resetsAt: Math.floor((Date.now() - 60 * SECOND) / SECOND) })]));
    expect(Object.keys(await store.read())).toEqual(["fresh"]);
});

// A five-hour pool nothing has spent yet is published with no reset instant at all, so retiring windows by that instant
// alone left the one reading most likely to go wrong as the only one nothing could ever retire. An idle 0% read at
// breakfast still said 0% at midnight, under a provider that had been refusing re-reads all day.
test("a window with no reset instant is retired by its own length", async () => {
    const { store } = tempStore();
    const idle = (agoMs: number): AccountUsage =>
        snapshot([meter({ utilization: 0, resetsAt: undefined })], { measuredAt: Date.now() - agoMs });

    // Inside the five hours it describes, the reading can still be true, and measuredAt carries the staleness caveat.
    await store.record("acct-1", idle(4 * 3600 * SECOND));
    expect(Object.keys(await store.read())).toEqual(["acct-1"]);

    // Past them a whole window has opened and closed since, so the figure describes nothing. An account left with no
    // live window is absent, which every reader takes as "no reading" rather than "no limits".
    await store.record("acct-1", idle(6 * 3600 * SECOND));
    expect(await store.read()).toEqual({});
});

test("a window whose length nothing states still rests on its reset instant alone", async () => {
    const { store } = tempStore();
    // The provider's answer did not say how long this runs, so there is nothing to retire it by but a reset.
    const unstated = meter({ id: "plan:tangelo", resetsAt: undefined, periodSeconds: undefined });
    await store.record("acct-1", snapshot([unstated], { measuredAt: Date.now() - 5 * 24 * 3600 * SECOND }));
    expect(Object.keys(await store.read())).toEqual(["acct-1"]);
});

test("clear forgets one account's snapshot and leaves the rest", async () => {
    const { store } = tempStore();
    await store.record("acct-1", snapshot());
    await store.record("acct-2", snapshot());
    await store.clear("acct-1");
    expect(Object.keys(await store.read())).toEqual(["acct-2"]);
});

test("a half-written or foreign file degrades to empty instead of throwing", async () => {
    const { store, path } = tempStore();
    await store.record("acct-1", snapshot());
    await writeFile(path, "{ not json");
    expect(await fileAccountUsageStore(path).read()).toEqual({});
});

test("accountLimitReset answers with the fullest pool's reset, the one that refused the turn", async () => {
    const { store } = tempStore();
    await store.record("acct-1", snapshot([meter({ utilization: 40, resetsAt: inAnHour() }), meter({ periodSeconds: WEEK, utilization: 98, resetsAt: inAnHour() + 900 })]));
    expect(await accountLimitReset(store, "acct-1", undefined)).toBe(inAnHour() + 900);
    expect(await accountLimitReset(store, "acct-unknown", undefined)).toBeUndefined();
    expect(await accountLimitReset(store, undefined, undefined)).toBeUndefined();
});

test("accountLimitReset names the reset of the pool the refused MODEL spends, not the account's fullest", async () => {
    // Opus reopens far off, the weekly pool the refused Sonnet turn spends reopens soon: naming Opus's reset would send
    // the user away for days.
    const { store } = tempStore();
    await store.record(
        "acct-1",
        snapshot([
            meter({ periodSeconds: WEEK, utilization: 90, resetsAt: inAnHour() }),
            meter({ periodSeconds: WEEK, label: "Opus", utilization: 100, resetsAt: inAnHour() + 86_400, gates: { models: ["Opus"] } }),
        ]),
    );
    expect(await accountLimitReset(store, "acct-1", { id: "claude-sonnet-4-6" })).toBe(inAnHour());
    expect(await accountLimitReset(store, "acct-1", { id: "claude-opus-4-6" })).toBe(inAnHour() + 86_400);
});

// The store is where a whole reading meets the one it replaces, in one write.
test("a whole reading keeps the window the last one named and this one does not, marked missing", async () => {
    const { store } = tempStore();
    const gemini = meter({ group: GEMINI_MODELS, periodSeconds: WEEK });
    const thirdParty = meter({ group: THIRD_PARTY_MODELS, utilization: 100, periodSeconds: WEEK });
    await store.record("gemini:a.json", snapshot([gemini, thirdParty]));
    const measuredAt = Date.now();
    await store.record("gemini:a.json", snapshot([thirdParty], { measuredAt }), { whole: true });
    expect((await windowsAt(store, "gemini:a.json")).map(({ id, missingSince }) => [id, missingSince])).toEqual([
        ["3p:7d", undefined],
        ["gemini:7d", Math.floor(measuredAt / 1000)],
    ]);
    // Without `whole` a reading replaces the snapshot, as a turn's partial one always has.
    await store.record("gemini:a.json", snapshot([thirdParty]));
    expect((await windowsAt(store, "gemini:a.json")).map(({ id }) => id)).toEqual(["3p:7d"]);
});

// (2026-12-17) A file written before allowance groups holds each account's pools as one flat list keyed by the endpoint's
// own word. It reads as today's readers place the same answer, so the first reading after the upgrade matches it by id.
test("a reading stored as a flat list of pools reads as allowance groups", async () => {
    const { store, path } = tempStore();
    await store.record("acct-0", snapshot());
    const flat = {
        windows: [
            { kind: "five_hour", utilization: 30, resetsAt: inAnHour(), gates: "all" },
            { kind: "seven_day", utilization: 60, resetsAt: inAnHour() + 86_400, gates: "all" },
            { kind: "seven_day_opus", utilization: 90, resetsAt: inAnHour() + 86_400, gates: { models: ["opus"] } },
        ],
        measuredAt: Date.now(),
    };
    await writeFile(path, JSON.stringify({ "acct-1": flat }));
    const [plan] = (await fileAccountUsageStore(path).read())["acct-1"]?.groups ?? [];
    expect(plan?.id).toBe("plan");
    expect(plan?.windows.map(({ id, within, utilization }) => [id, within, utilization])).toEqual([
        ["plan:7d", undefined, 60],
        ["plan:7d:opus", "plan:7d", 90],
        ["plan:5h", "plan:7d", 30],
    ]);
    // The next save writes the new shape.
    await fileAccountUsageStore(path).record("acct-2", snapshot());
    const written = await readFile(path, "utf8");
    expect(written).toContain(`"groups"`);
    expect(written).not.toContain(`"windows":[{"kind"`);
});
