import { recordOptions, type SessionModels, thoughtFor } from "./model.js";

const levels = (...values: string[]): SessionModels => ({ configId: "thought", current: values[0] ?? "", choices: values.map((value) => ({ value, name: value })) });

test.each([
    { effort: "medium", offered: ["low", "medium", "high"], picked: "medium" },
    // No level of that name: the nearest below, else the nearest above.
    { effort: "max", offered: ["low", "medium", "high"], picked: "high" },
    { effort: "minimal", offered: ["medium", "high"], picked: "medium" },
    // Levels that name no tier, and an effort that is none.
    { effort: "high", offered: ["fast", "deep"], picked: undefined },
    { effort: "turbo", offered: ["low", "high"], picked: undefined },
])("$effort among $offered picks $picked", ({ effort, offered, picked }) => {
    expect(thoughtFor(levels(...offered), effort)).toBe(picked);
});

test("a level named by its label rather than its value still counts", () => {
    const named: SessionModels = { configId: "t", current: "a", choices: [{ value: "a", name: "Low" }, { value: "b", name: "High" }] };
    expect(thoughtFor(named, "high")).toBe("b");
});

test("one answer records both options, and an answer naming neither forgets them", () => {
    const state = { models: new Map<string, SessionModels>(), thoughts: new Map<string, SessionModels>() };
    recordOptions(state, "s", [
        { id: "model", name: "Model", category: "model", type: "select", currentValue: "swe", options: [{ value: "swe", name: "SWE" }] },
        { id: "effort", name: "Thinking", category: "thought_level", type: "select", currentValue: "low", options: [{ value: "low", name: "Low" }] },
    ]);
    expect([state.models.get("s")?.current, state.thoughts.get("s")?.configId]).toEqual(["swe", "effort"]);
    recordOptions(state, "s", []);
    expect([state.models.has("s"), state.thoughts.has("s")]).toEqual([false, false]);
});
