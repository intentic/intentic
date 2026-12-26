import { CapabilityContributionSchema } from "@intentic/extension-manifest";
import { RunnableProvidersSchema } from "../../contracts/providers.contract.js";
import { CapabilityKindSchema } from "../../schemas/capabilities.js";
import { REACHABLE_CREDENTIAL_KINDS } from "../../schemas/members.js";
import { isSignedInAccount } from "../role-capability.js";
import { kindsWhere, traitsOf } from "./capability-kinds.js";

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
