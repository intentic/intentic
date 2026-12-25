import type { ModelListItem } from "@cursor/sdk";
import { EFFORT_TIERS } from "@intentic/sandbox-contract/models/agent-catalog";
import { seedCatalog, selectionFor, toCatalog, toModel } from "./cursor-models.js";

const model = (id: string, over: Partial<ModelListItem> = {}): ModelListItem => ({ id, displayName: id, ...over });
const parameter = (id: string, ...values: string[]) => ({ id, values: values.map((value) => ({ value })) });

const composer = model("composer-2.5", { displayName: "Composer 2.5", description: "Cursor's own.", parameters: [parameter("reasoning_effort", "low", "medium", "high")] });
// Every Claude model Cursor vends lists a `thinking` switch ahead of `effort`: the order below is the vendor's own.
const claude = model("claude-opus-5", {
    parameters: [parameter("thinking", "false", "true"), parameter("context", "300k", "1m"), parameter("effort", "low", "medium", "high", "xhigh", "max"), parameter("fast", "false", "true")],
});
// Cursor spells two rungs its own way.
const gpt = model("gpt-5.5", { parameters: [parameter("context", "272k", "1m"), parameter("reasoning", "none", "low", "medium", "high", "extra-high")] });

test("a model's tiers are its effort dial's, found by name, in words the picker can rank; an on/off switch is no dial", () => {
    expect(toModel(composer)).toEqual({ id: "composer-2.5", label: "Composer 2.5", description: "Cursor's own.", efforts: ["low", "medium", "high"] });
    expect(toModel(claude).efforts).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect(toModel(gpt).efforts).toEqual(["minimal", "low", "medium", "high", "xhigh"]);
    for (const published of [composer, claude, gpt]) {
        expect(EFFORT_TIERS).toEqual(expect.arrayContaining(toModel(published).efforts ?? []));
    }
    // A model whose only named parameter IS the switch, or that names none, offers no scale at all.
    expect(toModel(model("claude-haiku-4-5", { displayName: "", parameters: [parameter("thinking", "false", "true"), parameter("temperature", "0.2")] }))).toEqual({
        id: "claude-haiku-4-5",
        label: "Claude Haiku 4.5",
    });
});

test.each([
    [composer, "HIGH", [{ id: "reasoning_effort", value: "high" }]],
    // The shared scale's top tier lands on the model's own highest.
    [composer, "max", [{ id: "reasoning_effort", value: "high" }]],
    [claude, "max", [{ id: "effort", value: "max" }]],
    [gpt, "minimal", [{ id: "reasoning", value: "none" }]],
    [gpt, "xhigh", [{ id: "reasoning", value: "extra-high" }]],
    [model("bare"), "high", undefined],
])("a tier picked on the shared scale reaches the model in Cursor's own spelling: %#", (picked, effort, params) => {
    expect(selectionFor(picked, effort)).toEqual(params === undefined ? { id: picked.id } : { id: picked.id, params });
});

test("a tier the model does not publish, or none, falls back to the variant Cursor itself marks default", () => {
    const params = [{ id: "reasoning_effort", value: "high" }];
    const auto = model("auto", { parameters: [parameter("reasoning_effort", "low", "high")], variants: [{ params: [], displayName: "Fast" }, { params, displayName: "Thorough", isDefault: true }] });
    expect(selectionFor(auto, "minimal")).toEqual({ id: "auto", params });
    expect(selectionFor(auto, undefined)).toEqual({ id: "auto", params });
});

// Cursor's order is the vendor's own preference (unlike Codex's unordered /v1/models), so it passes through unranked.
test("the default is `auto` wherever it is offered, else the head of the vendor's order, and never nothing", () => {
    const catalog = toCatalog([composer, model("auto"), claude]);
    expect([catalog.models.map(({ id }) => id), catalog.default]).toEqual([["composer-2.5", "auto", "claude-opus-5"], "auto"]);
    expect(toCatalog([composer, claude]).default).toBe("composer-2.5");
    expect(toCatalog([]).default).toBe("auto");
    expect(seedCatalog([]).default).toBe("auto");
});
