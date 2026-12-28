import { CapabilityContributionSchema } from "@intentic/extension-manifest";
import { RunnableProvidersSchema } from "../../contracts/providers.contract.js";
import { CapabilityKindSchema } from "../../schemas/capabilities.js";
import { REACHABLE_CREDENTIAL_KINDS } from "../../schemas/members.js";
import { isSignedInAccount } from "../role-capability.js";
import { kindsWhere, routineChange, routineRemoval, traitsOf } from "./capability-kinds.js";

// The lists that live outside the table and cannot be derived from it: each says the same kinds as its trait does.
test.each<[string, Parameters<typeof kindsWhere>[0], readonly string[]]>([
    ["what a person's reach can hold back", (traits) => traits.reachable, REACHABLE_CREDENTIAL_KINDS],
    [
        "what an extension may contribute a card for",
        (traits) => traits.tile === "card",
        // The union's discriminator values, as zod gathers them from its arms.
        [...(CapabilityContributionSchema._zod.propValues["kind"] ?? [])].map(String),
    ],
    [
        "what the providers route lists as an endpoint",
        (traits) => traits.provider === "endpoint",
        CapabilityKindSchema.options.filter(
            (kind) => RunnableProvidersSchema.pick({ endpoints: true }).safeParse({ endpoints: [{ id: "a", label: "a", kind }] }).success,
        ),
    ],
])("the table and its hand-kept twin name the same kinds: %s", (_name, trait, twin) => {
    expect(new Set<string>(kindsWhere(trait))).toEqual(new Set(twin));
});

test("a string no kind answers to, an inherited property name included, is not an account", () => {
    expect(["browser", "toString", "constructor"].map(isSignedInAccount)).toEqual([true, false, false]);
    expect(traitsOf("hasOwnProperty")).toBeUndefined();
});

// What the owner's guardrails may say yes to in an agent's request: it gives the agent nothing more and loses nothing for good.
test("only a switch turned off, or a setting that says how a connection works, is a routine change", () => {
    expect(["device", "phone", "webext"].map((kind) => routineChange(CapabilityKindSchema.parse(kind), { control: "off" }))).toEqual([true, true, true]);
    expect(routineChange("device", { control: "off", admin: "on" })).toBe(false);
    expect(routineChange("phone", { confirm: "never" })).toBe(false);
    expect(routineChange("exit", { country: "NL" })).toBe(true);
    // Each of these reaches somewhere new, spends more or drops a check, whichever way it is set.
    expect([routineChange("mcp", { url: "https://elsewhere.test" }), routineChange("wallet", { requirePasskey: "off" }), routineChange("netdisk", { access: "readwrite" })]).toEqual([false, false, false]);
    expect(routineChange("device", {})).toBe(false);
});

test("a sign-in, a wallet, a paired computer and an extension are never a routine removal", () => {
    expect(["browser", "identity", "wallet", "fleet", "device", "phone", "webext", "extension", "ssh", "docker"].filter((kind) => routineRemoval(CapabilityKindSchema.parse(kind)))).toEqual([]);
    expect(["cli", "mcp", "vpn", "endpoint"].filter((kind) => !routineRemoval(CapabilityKindSchema.parse(kind)))).toEqual([]);
});
