import type { ModelOffer } from "@intentic/sandbox-contract/models/model-offer";
import type { Role } from "@intentic/sandbox-contract/schemas/roles";
import { type PresetLists, pickForWeight, routeDecision } from "./chat-route-decision.js";

// The router's reading as typed questions, and the owner's lists its answer is looked up on.

const OFFER: ModelOffer = {
    models: [
        { provider: "claude", model: "opus", label: "Opus", efforts: ["low", "high"] },
        { provider: "claude", model: "sonnet", label: "Sonnet", efforts: ["low", "medium"] },
        { provider: "gemini", model: "flash", label: "Flash", efforts: [] },
    ],
    accounts: { claude: [{ id: "work", label: "work", windows: [] }] },
};
const LISTS: PresetLists = {
    low: [{ provider: "codex", model: "spent-today" }, { provider: "gemini", model: "flash", effort: "low" }],
    medium: [{ provider: "claude", model: "sonnet", effort: "medium" }],
    high: [{ provider: "claude", model: "opus", effort: "high", account: "work" }],
};
const ROLES: readonly Role[] = [
    { id: "backend", label: "Backend", capabilities: ["github"], brief: "Backend work on billing." },
    { id: "bare", capabilities: [] },
];
const nowhere = (): undefined => undefined;

test("each weight of work opens on the first model of its list this chat may run, at that entry's effort", () => {
    // Codex is not on offer (spent, or not this person's), so the list's next entry answers; Flash takes no effort.
    expect(pickForWeight("light", LISTS, OFFER)).toEqual({ provider: "gemini", model: "flash" });
    expect(pickForWeight("medium", LISTS, OFFER)).toEqual({ provider: "claude", model: "sonnet", effort: "medium" });
    // The account is left to whichever has the most room, even where the list names one.
    expect(pickForWeight("heavy", LISTS, OFFER)).toEqual({ provider: "claude", model: "opus", effort: "high" });
});

test("where its own list has nothing to run, a stronger list is tried before a weaker one", () => {
    expect(pickForWeight("medium", { ...LISTS, medium: [] }, OFFER)).toMatchObject({ model: "opus" });
    expect(pickForWeight("medium", { low: LISTS.low, medium: [], high: [] }, OFFER)).toMatchObject({ model: "flash" });
    expect(pickForWeight("light", { low: [], medium: [], high: [] }, OFFER)).toBeUndefined();
});

test("only the halves a chat asked for are questions, and a role says of itself what the text prompt shows", () => {
    const both = routeDecision({ offer: OFFER, roles: ROLES }, "Opening message: fix the totals", nowhere, LISTS).request;
    expect(Object.keys(both.questions)).toEqual(["role", "weight"]);
    expect(both.questions["role"]?.options).toEqual({
        backend: "Backend. Backend work on billing. Speaks through: github.",
        bare: null,
        none: "The message is general or fits no role clearly better than the rest",
    });
    expect(Object.keys(routeDecision({ roles: ROLES }, "", nowhere, undefined).request.questions)).toEqual(["role"]);
    expect(Object.keys(routeDecision({ offer: OFFER }, "", nowhere, LISTS).request.questions)).toEqual(["weight"]);
});

test("an answer is read as the verdict a text model's reply is, and a guess at either half is no answer", () => {
    const { read } = routeDecision({ offer: OFFER, roles: ROLES }, "", nowhere, LISTS);
    const answers = (role: string, weight: string, probability = 0.9) => ({ role: { choice: role, probability }, weight: { choice: weight, probability: 0.9 } });
    expect(read(answers("backend", "heavy"))).toEqual({
        role: { id: "backend", token: "backend" },
        model: { pick: { provider: "claude", model: "opus", effort: "high" }, token: "heavy" },
    });
    expect(read(answers("none", "light")).role).toEqual({ id: undefined, token: "none" });
    expect(() => read(answers("backend", "heavy", 0.4))).toThrow("too little to act on");
    const stranded = routeDecision({ offer: OFFER }, "", nowhere, { low: [], medium: [], high: [] });
    expect(() => stranded.read({ weight: { choice: "light", probability: 0.99 } })).toThrow("no model on the Low, Medium and High lists is one this chat may run");
});
