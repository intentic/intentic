import { type CapabilityContribution, fieldApplies } from "@intentic/extension-manifest";
import { LOCAL_DECISION_MODELS } from "@intentic/sandbox-contract/models/endpoints/local-decision-models";
import { kindsWhere } from "@intentic/sandbox-contract/policy/capabilities/capability-kinds";
import {
    CapabilityKindSchema,
    LOCAL_MODEL_WINDOW_DEFAULT,
    LOCAL_MODEL_WINDOWS,
    LOCAL_MODELS,
    localModelChoice,
    SshConfigSchema,
} from "@intentic/sandbox-contract/schemas/capabilities";
import { WebExtScopesSchema, type WebExtSwitch, webextSwitchedOff } from "@intentic/sandbox-contract/schemas/webext";
import { CAPABILITY_CATALOG, capabilityFieldAvailable, contributionEntry, coreFields, instancesOf, localModelMemory } from "./index.js";

const entryOf = (id: string) => CAPABILITY_CATALOG.find((entry) => entry.id === id)!;

// The built-in tiles are exactly the kinds whose row says `tile: "catalog"`; the rest are cards an extension contributes
// (the contract's own test holds those to the manifest's arms), so between them every kind has a tile.
it("the catalog's kinds are the kinds whose tile is the catalog's", () => {
    const catalog = [...new Set(CAPABILITY_CATALOG.map((entry) => entry.kind))].toSorted();
    expect(catalog).toEqual([...kindsWhere((traits) => traits.tile === "catalog")].toSorted());
    const cards = kindsWhere((traits) => traits.tile === "card");
    expect([...catalog, ...cards].toSorted()).toEqual([...CapabilityKindSchema.options].toSorted());
});

describe("contributionEntry", () => {
    const catalog = { name: "Site", description: "Sign into a site", category: "totally-custom" };

    it("pins the card's own id as the discriminator, and keeps the core's fields unless the card declares the key itself", () => {
        const site: CapabilityContribution = {
            id: "customsite",
            kind: "browser",
            catalog,
            fields: [{ key: "username", label: "Login handle" }],
            skill: "skills/customsite/SKILL.md",
        };
        const tile = contributionEntry(site);
        expect(tile.category).toBe("extend");
        expect(tile.fields[0]).toEqual({ key: "platform", label: "", value: "customsite" });
        expect(tile.fields.slice(1).map((field) => field.key)).toEqual(["username", "password", "identity", "exit"]);
        expect(tile.fields[1]?.label).toBe("Login handle");
        // Required would demand a password from someone who signs in by hand.
        expect(tile.fields[2]).toMatchObject({ secret: true, optional: true });
        // Two cards of one kind tell their connections apart by that discriminator.
        const live = [
            { kind: "browser", config: { platform: "customsite" } },
            { kind: "browser", config: { platform: "reddit" } },
        ];
        expect(instancesOf(tile, live)).toEqual([live[0]!]);
    });

    it("pins no discriminator for a preset kind, whose tiles differ only in their defaults", () => {
        const preset: CapabilityContribution = { id: "opencode", kind: "agent", catalog, fields: [{ key: "command", label: "Command" }] };
        expect(contributionEntry(preset).fields.map((field) => field.key)).toEqual(["command"]);
    });
});

describe("the local model tile", () => {
    const field = (key: string) => entryOf("localmodel").fields.find((entry) => entry.key === key)!;

    // A default that cannot hold a full turn is the wrong thing to hand someone who accepted the form untouched.
    it("defaults to a curated model and a window a full agent turn fits in", () => {
        expect(localModelChoice(String(field("model").default))?.tier).toBe("work");
        expect(field("context").default).toBe(LOCAL_MODEL_WINDOW_DEFAULT);
        expect(Number(LOCAL_MODEL_WINDOW_DEFAULT)).toBeGreaterThanOrEqual(65_536);
        expect(LOCAL_MODEL_WINDOWS).toContain(LOCAL_MODEL_WINDOW_DEFAULT);
    });

    it("asks for a typed window only when the rungs are declined, and nothing about a conversation of a decision model", () => {
        const asked = (values: Record<string, string>): string[] =>
            ["context", "contextTokens", "profile"].filter((key) => fieldApplies(field(key), values));
        expect(asked({ model: LOCAL_MODELS[0]!.id, context: "custom" })).toEqual(["context", "contextTokens", "profile"]);
        expect(asked({ model: LOCAL_MODELS[0]!.id, context: LOCAL_MODEL_WINDOW_DEFAULT })).toEqual(["context", "profile"]);
        expect(asked({ model: LOCAL_DECISION_MODELS[0]!.id, context: "custom" })).toEqual([]);
    });

    it("prices a decision model at its own window, and leaves a figure it cannot know out", () => {
        expect(localModelMemory({ model: LOCAL_DECISION_MODELS[0]!.id, context: "custom", contextTokens: "1048576" })).toEqual({
            weightsGb: 1,
            windowGb: 0.1,
            totalGb: 1.1,
        });
        expect(localModelMemory({ model: "custom", context: "custom", contextTokens: "a lot" })).toEqual({ weightsGb: undefined, windowGb: undefined, totalGb: undefined });
        expect(localModelMemory({ model: "custom", context: LOCAL_MODEL_WINDOW_DEFAULT })).toMatchObject({ weightsGb: undefined, totalGb: undefined });
    });
});

// The form and the daemon read one list of sign-ins: a choice the schema refuses is a form that can never save, and an
// arm the form never offers is a way in nobody can pick.
describe("the ssh tile", () => {
    const { fields } = entryOf("ssh");
    const choicesOf = (key: string): string[] => (fields.find((field) => field.key === key)?.options ?? []).map((option) => option.value).toSorted();

    it("offers every sign-in the daemon's schema accepts, and defaults to the one that never puts a private key in the browser", () => {
        expect(choicesOf("auth")).toEqual(SshConfigSchema.options.map((arm) => arm.shape.auth.value).toSorted());
        expect(fields.find((field) => field.key === "auth")?.default).toBe("generated");
        for (const arm of SshConfigSchema.options) {
            expect(choicesOf("adminPasswordOf")).toEqual([...arm.shape.adminPasswordOf.unwrap().options].toSorted());
        }
    });

    it.each([
        ["generated", "privateKey"],
        ["key", "privateKey"],
        ["password", "password"],
    ])("asks a %s sign-in for the one credential its schema arm requires, as a secret", (auth, credential) => {
        const required = fields.filter((field) => field.secret === true && field.optional !== true && fieldApplies(field, { auth }));
        expect(required.map((field) => field.key)).toEqual([credential]);
    });
});

// The extension refuses with "<switch> is switched off … Turn it on in its capability card", so every switch it
// enforces has to be on that card, under the name the refusal uses and at the default it falls back to.
it("the browser card's switches are the ones the extension enforces, by the names its refusals use", () => {
    const fields = coreFields("webext");
    expect(Object.fromEntries(fields.map((field) => [field.key, field.default]))).toEqual({ ...WebExtScopesSchema.parse({}) });
    for (const field of fields.filter((candidate) => candidate.boolean === true)) {
        // SAFETY: the assertion above holds the keys to the schema's own.
        expect(webextSwitchedOff(field.key as WebExtSwitch)).toContain(`"${field.label}"`);
    }
});

it("a field only one kind of machine can use is offered on that kind alone", () => {
    const docker = entryOf("docker");
    const card = { kind: "cli" as const, fields: [{ key: "botToken" }, { key: "wakeOnMention", hosted: true }] };
    const offered = (entry: Parameters<typeof capabilityFieldAvailable>[0], key: string) => [true, false].map((hosted) => capabilityFieldAvailable(entry, key, hosted));
    expect(offered(docker, "gpu")).toEqual([false, true]);
    expect(offered(docker, "registryMirror")).toEqual([true, true]);
    expect(offered(card, "wakeOnMention")).toEqual([true, false]);
    expect(offered(card, "botToken")).toEqual([true, true]);
});
