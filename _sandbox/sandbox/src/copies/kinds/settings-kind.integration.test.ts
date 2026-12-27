import { type SandboxSettings, SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { carry, itemOf, LISTING, removeSandboxes, sandboxAt, stateOf, takeBack, type TestSandbox } from "./kinds.testing.js";
import { SETTINGS_LEFT_OUT, SETTINGS_SECTIONS, settingsKind } from "./settings-kind.js";

afterEach(removeSandboxes);

const set = async (settings: Partial<SandboxSettings>): Promise<TestSandbox> => {
    const sandbox = await sandboxAt();
    await sandbox.services.sandboxSettings.patch(() => settings);
    return sandbox;
};

test("every setting is in one section or left out on purpose", () => {
    const covered = [...Object.values(SETTINGS_SECTIONS).flatMap(({ keys }) => keys), ...SETTINGS_LEFT_OUT];
    expect(covered.toSorted()).toEqual(Object.keys(SandboxSettingsSchema.shape).toSorted() as typeof covered);
});

test("a sandbox nobody changed lists nothing, and a section arrives whole while the others stay", async () => {
    const from = await set({ whenAway: { carryOn: false, afterMinutes: 45, leftAt: 5 }, memoryPolicy: "wait" });
    const to = await set({ contextContinues: 3, whenAway: { carryOn: true, afterMinutes: 90, leftAt: 7 }, documentSearch: false });
    const [source, target] = [settingsKind(from.services), settingsKind(to.services)];
    expect(await settingsKind((await sandboxAt()).services).list(LISTING)).toEqual([]);
    expect((await source.list(LISTING)).map((item) => item.id)).toEqual(["settings:interruptions"]);

    const before = await to.services.sandboxSettings.get();
    const { packed, placed, again } = await carry(source, { kind: target, at: to }, "settings:interruptions");
    expect(await again()).toEqual(placed);
    expect(JSON.stringify(packed.document)).not.toContain("leftAt");
    const now = await to.services.sandboxSettings.get();
    // Its own moment of leaving stays, and what the other never touched is untouched here too.
    expect(now.whenAway).toEqual({ carryOn: false, afterMinutes: 45, leftAt: 7 });
    expect(now.contextContinues).toBe(0);
    expect(now.documentSearch).toBe(false);
    expect(stateOf((await itemOf(source, "settings:interruptions"))!, await itemOf(target, "settings:interruptions"))).toBe("same");

    await takeBack(target, "settings:interruptions", placed);
    expect(await to.services.sandboxSettings.get()).toEqual(before);
});

const FAST = { provider: "claude", model: "claude-haiku-4-5" } as const;
const DEEP = { provider: "codex", model: "gpt-6" } as const;

test("the models of each job arrive without accounts, and an automation here keeps the models it runs on", async () => {
    const from = await set({
        modelSetups: [
            { id: "setup-1", name: "Quick", pins: [{ ...FAST, account: "acc-there" }] },
            { id: "setup-2", name: "Only a role's", pins: [DEEP] },
        ],
        roleSetups: { "session-title": "setup-1", "role-writer": "setup-2" },
    });
    // The same id, on other models.
    const to = await set({
        modelSetups: [{ id: "setup-1", name: "Nightly", pins: [DEEP] }],
        roleSetups: { "automation-nightly": "setup-1", "session-title": "high" },
    });
    const [source, target] = [settingsKind(from.services), settingsKind(to.services)];
    const ID = "settings:models";
    const before = await to.services.sandboxSettings.get();
    const { packed, placed, again } = await carry(source, { kind: target, at: to }, ID);
    expect(await again()).toEqual(placed);
    expect(JSON.stringify(packed.document)).not.toContain("acc-there");
    expect(JSON.stringify(packed.document)).not.toContain("Only a role's");

    const { modelSetups, roleSetups } = await to.services.sandboxSettings.get();
    expect(modelSetups.find((setup) => setup.id === roleSetups?.["session-title"])).toEqual({ id: "setup-1", name: "Quick", pins: [FAST] });
    expect(modelSetups.find((setup) => setup.id === roleSetups?.["automation-nightly"])).toEqual({ id: "setup-2", name: "Nightly", pins: [DEEP] });
    expect(stateOf((await itemOf(source, ID))!, await itemOf(target, ID))).toBe("same");

    await takeBack(target, ID, placed);
    const after = await to.services.sandboxSettings.get();
    expect(after.roleSetups?.["session-title"]).toBe("high");
    expect(after.modelSetups.find((setup) => setup.id === after.roleSetups?.["automation-nightly"])?.pins).toEqual(before.modelSetups[0]!.pins);
});
