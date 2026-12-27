import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import type { CredentialGate } from "@intentic/sandbox-contract/schemas/secrets";
import { envSuffix } from "@intentic/sandbox-contract/policy/capability-env";
import { gatedCapabilities, gatedCliEnv, gatedSkills } from "./credential-gating.js";

// Gated capabilities and connector env vars are asserted absent, since browser/identity/mcp mounts and cli env are
// fixed before a turn starts, leaving no later moment to refuse. The note keeps that absence from reading as "not
// connected".

const gate = (over: Partial<CredentialGate> = {}): CredentialGate => ({
    subject: "reddit",
    kind: "capability",
    approvers: ["bob@corp.com"],
    scope: "conversation",
    ...over,
});

const capability = (id: string, kind: Capability["kind"]): Capability => ({ id, kind, config: {} }) as Capability;

const manifest: Capability[] = [
    capability("reddit", "browser"),
    capability("identity", "identity"),
    capability("notion", "mcp"),
    capability("komodo", "cli"),
];

it("withholds a gated browser, identity and mcp capability, and reports what it took", () => {
    const gates = [gate(), gate({ subject: "identity" }), gate({ subject: "notion" })];
    const { capabilities, withheld } = gatedCapabilities(manifest, gates, new Set());
    expect(capabilities.map((entry) => entry.id)).toEqual(["komodo"]);
    expect(withheld.map((entry) => entry.subject)).toEqual(["reddit", "identity", "notion"]);
});

it("keeps a capability this conversation already holds a release for", () => {
    const { capabilities, withheld } = gatedCapabilities(manifest, [gate()], new Set(["reddit"]));
    expect(capabilities.map((entry) => entry.id)).toContain("reddit");
    expect(withheld).toEqual([]);
    expect(gatedCapabilities(manifest, [gate()], new Set(["notion"])).withheld.map((entry) => entry.subject)).toEqual(["reddit"]);
});

it("strips every variable carrying a gated connector's suffix, and leaves the rest of the environment alone", () => {
    const env = {
        KOMODO_API_KEY_KOMODO: "k",
        KOMODO_URL_KOMODO: "https://komodo",
        GITHUB_TOKEN_GITHUB: "g",
        PATH: "/usr/local/bin",
    };
    const { cliEnv, withheld } = gatedCliEnv(
        env,
        [capability("komodo", "cli"), capability("github", "cli")],
        [gate({ subject: "komodo" })],
        new Set(),
        envSuffix,
    );
    expect(cliEnv).toEqual({ GITHUB_TOKEN_GITHUB: "g", PATH: "/usr/local/bin" });
    expect(withheld.map((entry) => entry.subject)).toEqual(["komodo"]);
    expect(gatedCliEnv(env, [capability("komodo", "cli")], [gate({ subject: "komodo" })], new Set(["komodo"]), envSuffix).cliEnv).toEqual(env);
});

it(`takes a withheld credential's skill out of the turn along with the credential`, () => {
    expect(gatedSkills([gate(), gate({ subject: `komodo` })])).toEqual([`Skill(reddit)`, `Skill(komodo)`]);
    expect(gatedSkills([gate({ subject: `komodo` }), gate({ subject: `komodo` })])).toEqual([`Skill(komodo)`]);
    expect(gatedSkills([])).toEqual([]);
});
