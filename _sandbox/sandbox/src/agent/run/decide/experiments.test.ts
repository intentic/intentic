import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { armOf, EXPERIMENTS, HOLDOUTS_ENV, holdoutOf, holdoutOverrides, OUTPUT_HOLDOUT, outputHoldout } from "./experiments.js";
import { withHoldouts } from "./experiments.testing.js";

// The experiments are the engine's: no setting names a switch or a share, and a developer measuring one overrides the
// share for a process with INTENTIC_EXPERIMENT_HOLDOUTS.

const SETTINGS = SandboxSettingsSchema.parse({});
const NONE: ReadonlyMap<string, number> = new Map();

test("the engine measures each token saver on half the conversations, and the map and tool search on none", () => {
    expect(holdoutOf("stablePrompt", NONE)).toBe(0.5);
    expect(holdoutOf("coldTrim", NONE)).toBe(0.5);
    expect(holdoutOf("toolHotSet", NONE)).toBe(0.5);
    expect(holdoutOf("guidanceOnDemand", NONE)).toBe(0.5);
    expect(holdoutOf("contextPrune", NONE)).toBe(0.5);
    expect(holdoutOf("meterLine", NONE)).toBe(0.5);
    expect(holdoutOf("toolSearch", NONE)).toBe(0);
    expect(holdoutOf("workspaceMap", NONE)).toBe(0);
    expect(outputHoldout(NONE)).toBe(OUTPUT_HOLDOUT);
});

test("the lever names experiments by share, `*` for the rest, and ignores what it cannot read", () => {
    const named = holdoutOverrides("toolHotSet=1, meterLine=0 ,output=0.1,nonsense,stablePrompt=2,coldTrim=");
    expect(Object.fromEntries(named)).toEqual({ toolHotSet: 1, meterLine: 0, output: 0.1 });
    expect(holdoutOf("toolHotSet", named)).toBe(1);
    expect(holdoutOf("meterLine", named)).toBe(0);
    // Not named, not overridden: the engine's own share.
    expect(holdoutOf("stablePrompt", named)).toBe(0.5);
    expect(outputHoldout(named)).toBe(0.1);

    const all = holdoutOverrides("*=0,toolHotSet=0.25");
    expect(holdoutOf("stablePrompt", all)).toBe(0);
    expect(holdoutOf("toolHotSet", all)).toBe(0.25);
    expect(holdoutOverrides(undefined).size).toBe(0);
});

test("a conversation is held out only where a share is held, and never without an id", () => {
    expect(armOf(EXPERIMENTS.meterLine, SETTINGS, "c-1", holdoutOverrides("*=0"))).toBeUndefined();
    expect(armOf(EXPERIMENTS.meterLine, SETTINGS, undefined, holdoutOverrides("*=0.5"))).toBeUndefined();
    const arms = Array.from({ length: 64 }, (_, index) => armOf(EXPERIMENTS.meterLine, SETTINGS, `c-${index}`, holdoutOverrides("meterLine=0.5")));
    expect(arms).toContain(true);
    expect(arms).toContain(false);
    // Held out of everything: every conversation is held out, so none is treated.
    expect(armOf(EXPERIMENTS.meterLine, SETTINGS, "c-1", holdoutOverrides("meterLine=1"))).toBe(false);
});

test("the map follows its setting, and a process's lever reaches a draw with no argument", () => {
    const off = SandboxSettingsSchema.parse({ workspaceMap: false });
    expect(armOf(EXPERIMENTS.workspaceMap, off, "c-1", holdoutOverrides("workspaceMap=0.5"))).toBeUndefined();
    const before = process.env[HOLDOUTS_ENV];
    expect(withHoldouts("workspaceMap=0.5", () => armOf(EXPERIMENTS.workspaceMap, SETTINGS, "c-1"))).not.toBeUndefined();
    // The lever is put back as it was.
    expect(process.env[HOLDOUTS_ENV]).toBe(before);
});
