import type { Automation } from "@intentic/sandbox-contract/schemas/automations";
import {
    automationConfig,
    memoryAccessProfiles,
    memoryMembersStore,
    memoryRolesStore,
    memoryServicesStore,
} from "../harness/route-stores.testing.js";
import { refuseServiceMismatch } from "./automation-runs-as.js";

// An automation's service is checked as it is saved: it must exist, and what it pairs with it (a role's accounts, the
// models it may run on) must be something the service could ever use.

const deps = {
    services: memoryServicesStore([
        { id: "bot", label: "Marketing bot", steward: "ada@example.com", profile: "marketing" },
        { id: "free", steward: "ada@example.com" },
    ]),
    accessProfiles: memoryAccessProfiles([{ id: "marketing", credentials: { capabilities: ["reddit-work"], secrets: [] }, aiAccounts: ["claude:work"] }]),
    members: memoryMembersStore([]),
    ownerEmail: async () => "ada@example.com",
    roles: memoryRolesStore([
        { id: "poster", label: "Poster", capabilities: ["reddit-work"] },
        { id: "tweeter", label: "Tweeter", capabilities: ["x-main"] },
    ]),
};

const MODELS: Automation["models"] = [{ provider: "claude", model: "claude-sonnet-5-5" }];

test("an automation acting for the owner, or as a service that limits nothing it pairs, saves", async () => {
    await expect(refuseServiceMismatch(deps, automationConfig("plain", { actsAs: "tweeter" }))).resolves.toBeUndefined();
    await expect(refuseServiceMismatch(deps, automationConfig("free", { runAs: "free", actsAs: "tweeter" }))).resolves.toBeUndefined();
    await expect(refuseServiceMismatch(deps, automationConfig("fits", { runAs: "bot", actsAs: "poster", models: MODELS }))).resolves.toBeUndefined();
});

test.each<[string, Automation, string]>([
    ["a service nobody wrote", automationConfig("ghost", { runAs: "ghost" }), `no bot is called "ghost"`],
    [
        "a sender rule naming one",
        automationConfig("rule", { trigger: { kind: "listener", provider: "discord" }, senders: { rules: [{ ids: ["1"], runAs: "ghost" }], others: "ignore" } }),
        `no bot is called "ghost"`,
    ],
    ["a role whose account the service may not use", automationConfig("x", { runAs: "bot", actsAs: "tweeter" }), `speaks through "x-main"`],
    ["models outside the service's AI accounts", automationConfig("codex", { runAs: "bot", models: [{ provider: "codex", model: "gpt-6.1-sol" }] }), "none of the models"],
    ["an account outside them", automationConfig("pinned", { runAs: "bot", models: MODELS, account: "personal" }), "the account it pays with"],
])("%s is refused", async (_what, automation, refusal) => {
    await expect(refuseServiceMismatch(deps, automation)).rejects.toThrow(refusal);
});
