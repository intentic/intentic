import { existsSync, mkdtempSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { STATE_DIR } from "@intentic/constants";
import { SandboxSettingsSchema, type SandboxSettings } from "@intentic/sandbox-contract/schemas/settings";
import { ZoneSchema } from "@intentic/sandbox-contract/time/zone";
import { ManifestUnreadableError } from "../store/json-file.js";
import { fileSandboxSettingsStore } from "./settings-store.js";

// A store over a fresh temp path (the .intentic dir doesn't exist yet: the store must create it on write).
const tempStore = () => {
    const path = join(mkdtempSync(join(tmpdir(), "settings-")), `${STATE_DIR}`, "config", "settings.json");
    return { store: fileSandboxSettingsStore(path), path };
};

/* Store defaults come from the schema, so this test cannot drift with a duplicated list. */
const DEFAULTS: SandboxSettings = SandboxSettingsSchema.parse({});

test("get returns the defaults when the file is absent", async () => {
    const { store } = tempStore();
    expect(await store.get()).toEqual(DEFAULTS);
});

// A sandbox that never wrote the file is a new one (an older one had it written at boot, earlier-defaults-step.ts).
test("a sandbox with no manifest runs with the project map on", async () => {
    const { store } = tempStore();
    expect((await store.get()).workspaceMap).toBe(true);
});

test("set then get round-trips the full settings object", async () => {
    const { store } = tempStore();
    const enabled: SandboxSettings = { ...DEFAULTS, workspaceMap: false, chatPages: false, agentRetentionDays: 0 };
    await store.set(enabled);
    expect(await store.get()).toEqual(enabled);
    await store.set(DEFAULTS);
    expect(await store.get()).toEqual(DEFAULTS);
});

test("a corrupt or schema-invalid manifest reads as the defaults rather than throwing", async () => {
    const { store, path } = tempStore();
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "{ not valid json");
    expect(await store.get()).toEqual(DEFAULTS);
    await writeFile(path, JSON.stringify({ workspaceMap: "yes" }));
    expect(await store.get()).toEqual(DEFAULTS);
});

// (2026-12-21) The file says what was chosen. Every save wrote all of it before, so a key at its default could be the
// owner's or nobody's, and a new default reached nobody.
describe("the file", () => {
    const onDisk = async (path: string): Promise<unknown> => JSON.parse(await readFile(path, "utf8"));

    test("holds only what differs from the defaults, and a setting put back to its default is no longer named", async () => {
        const { store, path } = tempStore();
        // An editor from before `patch` sends every setting back.
        await store.set({ ...DEFAULTS, chatPages: false, retention: { ...DEFAULTS.retention, transcriptDays: 90 } });
        // On in a sandbox with no file and off in a file that does not say, so a file always says it is on.
        expect(await onDisk(path)).toEqual({ workspaceMap: true, chatPages: false, retention: { transcriptDays: 90 } });
        await store.set({ ...(await store.get()), chatPages: DEFAULTS.chatPages, workspaceMap: false });
        expect(await onDisk(path)).toEqual({ retention: { transcriptDays: 90 } });
        expect(await store.get()).toEqual({ ...DEFAULTS, workspaceMap: false, retention: { ...DEFAULTS.retention, transcriptDays: 90 } });
    });

    test("a file an earlier release wrote whole reads as it did, and the next save keeps what was chosen", async () => {
        const { store, path } = tempStore();
        await mkdir(dirname(path), { recursive: true });
        const whole = { ...DEFAULTS, chatPages: false, gpu: { shells: "all", pausedFor: "rog reported a GPU reset" } };
        await writeFile(path, JSON.stringify(whole));
        expect(await store.get()).toEqual({ ...DEFAULTS, chatPages: false, gpu: { shells: "all" } });
        // Read, never rewritten: the file is tracked, and an edit nobody commits would refuse the next land.
        expect(await onDisk(path)).toEqual(JSON.parse(JSON.stringify(whole)));
        await store.patch(() => ({ timezone: ZoneSchema.parse("Europe/Warsaw") }));
        expect(await onDisk(path)).toEqual({ workspaceMap: true, chatPages: false, gpu: { shells: "all" }, timezone: "Europe/Warsaw" });
    });

    test("keeps what a newer build wrote, in a group left at its defaults too", async () => {
        const { store, path } = tempStore();
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, JSON.stringify({ workspaceMap: true, retention: { newerDays: 3 }, newer: { on: true } }));
        await store.patch(() => ({ chatPages: false }));
        expect(await onDisk(path)).toEqual({ workspaceMap: true, chatPages: false, retention: { newerDays: 3 }, newer: { on: true } });
    });
});

describe("a change to some settings", () => {
    test("two made at once both stand, where each writing back what it read lost the first", async () => {
        const { store } = tempStore();
        const { before, after } = await store.patch(() => ({ chatPages: false }));
        expect([before, after]).toEqual([DEFAULTS, { ...DEFAULTS, chatPages: false }]);
        await Promise.all([
            store.patch(() => ({ agentRetentionDays: 7 })),
            store.patch(({ retention }) => ({ retention: { ...retention, transcriptDays: 90 } })),
            store.patch(({ retention }) => ({ retention: { ...retention, cacheKeepDays: 0 } })),
        ]);
        expect(await store.get()).toEqual({
            ...DEFAULTS,
            chatPages: false,
            agentRetentionDays: 7,
            retention: { ...DEFAULTS.retention, transcriptDays: 90, cacheKeepDays: 0 },
        });
    });

    test("one that changes nothing writes no file and is heard by nobody", async () => {
        const { store, path } = tempStore();
        const heard = jest.fn();
        store.onSet(heard);
        expect(await store.patch(() => ({}))).toEqual({ before: DEFAULTS, after: DEFAULTS });
        expect(existsSync(path)).toBe(false);
        expect(heard).not.toHaveBeenCalled();
    });
});

// The owner's hand-edited manifest: what this build can't parse is theirs to fix; replacing it would lose every pick.
test("set refuses to write over a file this build could not read, and leaves the bytes alone", async () => {
    const { store, path } = tempStore();
    await mkdir(dirname(path), { recursive: true });
    for (const bytes of ["{ not valid json", JSON.stringify({ workspaceMap: "yes" })]) {
        await writeFile(path, bytes);
        await expect(store.set(DEFAULTS)).rejects.toBeInstanceOf(ManifestUnreadableError);
        expect(await readFile(path, "utf8")).toBe(bytes);
        expect(await readdir(dirname(path))).toEqual(["settings.json"]);
    }
});

test("load says when the defaults stand in for a file this build could not read", async () => {
    const { store, path } = tempStore();
    expect(await store.load()).toEqual({ settings: DEFAULTS, unreadable: false });
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify({ workspaceMap: "yes" }));
    expect(await store.load()).toEqual({ settings: DEFAULTS, unreadable: true });
});

// A manifest written before a flag existed is missing that key, which the schema fills with the flag's own
// default, so the owner's OTHER picks survive the upgrade instead of the whole object being discarded. The flag whose
// default turned on (2026-11-04) is the exception: a file that names it keeps it, one that does not keeps the old default.
test("an older manifest missing a flag keeps its picks and defaults the new one", async () => {
    const { store, path } = tempStore();
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify({ chatPages: false }));
    expect(await store.get()).toEqual({ ...DEFAULTS, chatPages: false, workspaceMap: false });
});

test("a manifest from before the project map turned on keeps it off", async () => {
    const { store, path } = tempStore();
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify({ agentRetentionDays: 7 }));
    expect(await store.get()).toEqual({ ...DEFAULTS, agentRetentionDays: 7, workspaceMap: false });
});

// Agents carry on by themselves in every sandbox once nobody has been at the editor for half an hour (2026-12-22, night
// hours until then). An off chosen under the night hours' last switch, `daily`, is the owner's own and stays; the off
// every save wrote under the switch before it, `on`, is not, and neither are the hours.
test("when away: on with no file and with one from before it, and off where the owner had switched the night hours off", async () => {
    const { store, path } = tempStore();
    const usual = { carryOn: true, afterMinutes: 30, questions: "decide" } as const;
    expect((await store.get()).whenAway).toEqual(usual);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify({ workspaceMap: true, nightHours: { on: false, from: "22:00", to: "07:00", questions: "decide" } }));
    expect((await store.get()).whenAway).toEqual(usual);
    await writeFile(path, JSON.stringify({ workspaceMap: true, nightHours: { daily: false, from: "22:00" } }));
    expect((await store.get()).whenAway).toEqual({ ...usual, carryOn: false });
    await store.patch(({ whenAway }) => ({ whenAway: { ...whenAway, afterMinutes: 90 } }));
    const stored = JSON.parse(await readFile(path, "utf8"));
    expect(stored.whenAway).toEqual({ carryOn: false, afterMinutes: 90 });
    expect(stored.nightHours).toBeUndefined();
});

// Converted documents and raw command output are kept 30 and 14 days in every sandbox (2026-12-20): the zero every save
// wrote under the old keys takes those, a period of the owner's own carries over, and a zero under the new keys stays.
test("retention: an old stored zero for converted documents and raw output takes the new defaults", async () => {
    const { store, path } = tempStore();
    await mkdir(dirname(path), { recursive: true });
    await writeFile(
        path,
        JSON.stringify({
            workspaceMap: true,
            retention: { transcriptDays: 0, restorePointKeepDays: 30, privacyVaultDays: 0, cacheDays: 0, rawOutputDays: 0 },
        }),
    );
    expect((await store.get()).retention).toEqual({
        transcriptDays: 0,
        restorePointKeepDays: 30,
        privacyVaultDays: 0,
        cacheKeepDays: 30,
        rawOutputKeepDays: 14,
    });
    await writeFile(path, JSON.stringify({ workspaceMap: true, retention: { cacheDays: 60, rawOutputDays: 0 } }));
    expect((await store.get()).retention).toMatchObject({ cacheKeepDays: 60, rawOutputKeepDays: 14 });
    await store.set({ ...(await store.get()), retention: { ...DEFAULTS.retention, cacheKeepDays: 0, rawOutputKeepDays: 0 } });
    expect((await store.get()).retention).toMatchObject({ cacheKeepDays: 0, rawOutputKeepDays: 0 });
});

// What acts by a setting re-reads on its write rather than on its next beat (the resume pass's answers, 2026-10-20).
test("a write is heard once it is down, and not after the listener leaves", async () => {
    const { store } = tempStore();
    const read: SandboxSettings[] = [];
    const unhear = store.onSet(() => void store.get().then((settings) => read.push(settings)));
    await store.set({ ...DEFAULTS, workspaceMap: false });
    unhear();
    await store.set(DEFAULTS);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(read.map((settings) => settings.workspaceMap)).toEqual([false]);
});

// A hands-off sandbox owns its land, version and back-up rules (sandbox-mode.ts): every read hands them back standing,
// whatever the file says, and never writes the file to say so, since an uncommitted settings.json in the main tree would
// read as the owner's own edit and refuse the next land.
describe("a hands-off sandbox", () => {
    const managedIds = (settings: SandboxSettings): string[] => settings.rules.filter((rule) => rule.enabled).map((rule) => rule.id);

    test("reads its three rules standing, and leaves the file as it was", async () => {
        const { store, path } = tempStore();
        await mkdir(dirname(path), { recursive: true });
        const written = JSON.stringify({ mode: "hands-off" });
        await writeFile(path, written);

        expect(managedIds(await store.get())).toEqual(["auto-land", "auto-version", "auto-push"]);
        expect((await store.load()).settings.rules).toHaveLength(3);
        expect(await readFile(path, "utf8")).toBe(written);
    });

    test("keeps them standing through a save that switched one off, and writes that down", async () => {
        const { store, path } = tempStore();
        await store.set({ ...DEFAULTS, mode: "hands-off" });
        const run = await store.get();
        await store.set({ ...run, rules: run.rules.map((rule) => (rule.id === "auto-land" ? { ...rule, enabled: false } : rule)) });

        expect(managedIds(await store.get())).toEqual(["auto-land", "auto-version", "auto-push"]);
        const onDisk = SandboxSettingsSchema.parse(JSON.parse(await readFile(path, "utf8")));
        expect(managedIds(onDisk)).toEqual(["auto-land", "auto-version", "auto-push"]);
    });

    test("leaves a hands-on sandbox's rules exactly as the owner set them", async () => {
        const { store } = tempStore();
        await store.set({ ...DEFAULTS, mode: "hands-on" });
        expect((await store.get()).rules).toEqual([]);
    });

    // Its backups need the remote's work in (git/remote/backup/backup-status.ts), so following the remote stands too.
    test("reads following the remote as on whatever the file says, and a hands-on sandbox's switch as written", async () => {
        const { store, path } = tempStore();
        await mkdir(dirname(path), { recursive: true });
        const written = JSON.stringify({ mode: "hands-off", followOrigin: false });
        await writeFile(path, written);
        expect((await store.get()).followOrigin).toBe(true);
        expect(await readFile(path, "utf8")).toBe(written);

        await store.set({ ...DEFAULTS, mode: "hands-on", followOrigin: false });
        expect((await store.get()).followOrigin).toBe(false);
    });

    // Switching back is not a reset: what stood is the owner's from then on.
    test("switched back to hands-on, keeps the rules that stood", async () => {
        const { store } = tempStore();
        await store.set({ ...DEFAULTS, mode: "hands-off" });
        await store.set({ ...(await store.get()), mode: "hands-on" });
        expect(managedIds(await store.get())).toEqual(["auto-land", "auto-version", "auto-push"]);
    });
});
