import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { armOf, holdoutOf, holdoutOverrides, outputHoldout } from "./experiments.js";

// The experiments are the engine's: no setting names a switch or a share, and a developer measuring one overrides the
// share for a process with INTENTIC_EXPERIMENT_HOLDOUTS.

const SETTINGS = SandboxSettingsSchema.parse({});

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

test("a conversation is held out only where a share is held", () => {
    expect(armOf("meterLine", SETTINGS, "c-1", holdoutOverrides("*=0"))).toBeUndefined();
    const arms = Array.from({ length: 64 }, (_, index) => armOf("meterLine", SETTINGS, `c-${index}`, holdoutOverrides("meterLine=0.5")));
    expect(arms).toContain(true);
    expect(arms).toContain(false);
    // Held out of everything: every conversation is held out, so none is treated.
    expect(armOf("meterLine", SETTINGS, "c-1", holdoutOverrides("meterLine=1"))).toBe(false);
});
