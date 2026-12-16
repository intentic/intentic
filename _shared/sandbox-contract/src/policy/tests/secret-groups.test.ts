import type { CapabilityKind } from "../../schemas/capabilities.js";
import type { SecretInventoryEntry } from "../../schemas/secrets.js";
import { registrableDomain, secretGroups, type SecretGroupFacts } from "../secrets/secret-groups.js";

// Each rule of the ladder by the case that made it: a stack's names, tokens for one API spelled three ways, a password
// named after a computer, a crowd of identities, and the few names nothing explains.

type Entry = Pick<SecretInventoryEntry, "key" | "kind" | "hosts" | "lastUse">;
const env = (key: string, hosts?: readonly string[]): Entry =>
    hosts === undefined ? { key, kind: "env" } : { key, kind: "env", hosts: { guard: true, list: [...hosts], source: "owner" } };
const connection = (key: string, hosts?: readonly string[]): Entry =>
    hosts === undefined ? { key, kind: "capability" } : { key, kind: "capability", hosts: { guard: true, list: [...hosts], source: "connector" } };

const groupsOf = (entries: readonly Entry[], facts: SecretGroupFacts = {}): Record<string, string> =>
    Object.fromEntries([...secretGroups(entries, facts)].map(([key, group]) => [key, group.name === undefined ? group.by : `${group.by}:${group.name}`]));

describe("registrableDomain", () => {
    it("names the domain a host is registered under, an address as itself", () => {
        expect(registrableDomain("api.anthropic.com")).toBe("anthropic.com");
        expect(registrableDomain("*.githubusercontent.com")).toBe("githubusercontent.com");
        expect(registrableDomain("files.example.co.uk")).toBe("example.co.uk");
        expect(registrableDomain("192.168.0.168")).toBe("192.168.0.168");
        expect(registrableDomain("localhost")).toBeUndefined();
        expect(registrableDomain("rog · FortiClient.exe")).toBeUndefined();
    });
});

describe("secretGroups", () => {
    it("files a stack's names under the stack, before any prefix they share", () => {
        const entries = [env("SHOP__DB_PASSWORD"), env("SHOP__STRIPE_KEY"), env("SHOP__SIGNING_KEY")];
        const facts = { stacks: [{ stack: "shop-api", secrets: ["SHOP__DB_PASSWORD", "SHOP__STRIPE_KEY"] }] };
        expect(groupsOf(entries, facts)).toEqual({
            SHOP__DB_PASSWORD: "stack:shop-api",
            SHOP__STRIPE_KEY: "stack:shop-api",
            // Not granted: the namespace needs two, and one is left, so nothing explains it.
            SHOP__SIGNING_KEY: "other",
        });
    });

    it("puts tokens for one API together whatever their names start with", () => {
        const entries = [env("LLM_API_KEY", ["api.anthropic.com"]), env("CODE_OAUTH_TOKEN", ["api.anthropic.com"]), env("BENCH_TOKEN", ["*.anthropic.com"])];
        expect(groupsOf(entries)).toEqual({
            LLM_API_KEY: "service:anthropic.com",
            CODE_OAUTH_TOKEN: "service:anthropic.com",
            BENCH_TOKEN: "service:anthropic.com",
        });
    });

    it("joins a connection and a token that go to one service, and leaves a lone one where it was", () => {
        const entries = [connection("github", ["api.github.com", "uploads.github.com", "*.githubusercontent.com"]), env("GH_TOKEN", ["api.github.com"]), connection("discord", ["discord.com"])];
        expect(groupsOf(entries)).toEqual({ github: "service:github.com", GH_TOKEN: "service:github.com", discord: "connections" });
    });

    it("reads where a secret was last sent when it has no host list", () => {
        const sent = (key: string, detail: string): Entry => ({ key, kind: "env", lastUse: { at: 1, lane: "gateway", detail } });
        expect(groupsOf([sent("A_KEY", "api.posthog.com"), sent("B_KEY", "us.posthog.com")])).toEqual({ A_KEY: "service:posthog.com", B_KEY: "service:posthog.com" });
    });

    it("files keyring entries, machine connections and names after a paired computer under computers", () => {
        const kinds = new Map<string, CapabilityKind>([["nas", "netdisk"], ["build-box", "ssh"]]);
        const entries: Entry[] = [{ key: "BANK_PIN", kind: "device" }, connection("nas"), connection("build-box"), env("JUREK_WINDOWS_PASSWORD"), env("HOME_SERVER_ROOT")];
        expect(groupsOf(entries, { kinds, computers: ["jurek", "home-server"] })).toEqual({
            BANK_PIN: "computers",
            nas: "computers",
            "build-box": "computers",
            JUREK_WINDOWS_PASSWORD: "computers",
            HOME_SERVER_ROOT: "computers",
        });
    });

    it("keeps every signed-in account together", () => {
        const kinds = new Map<string, CapabilityKind>([["spam2", "identity"], ["spam3", "identity"], ["work", "browser"]]);
        expect(groupsOf([connection("spam2"), connection("spam3"), connection("work")], { kinds })).toEqual({ spam2: "accounts", spam3: "accounts", work: "accounts" });
    });

    it("groups a namespace from two names and a first word from three", () => {
        const entries = [env("ACME__A"), env("ACME__B"), env("TURBO_TOKEN"), env("TURBO_TEAM"), env("AWS_KEY"), env("AWS_SECRET"), env("AWS_REGION"), env("X")];
        expect(groupsOf(entries)).toEqual({
            ACME__A: "name:ACME",
            ACME__B: "name:ACME",
            TURBO_TOKEN: "other",
            TURBO_TEAM: "other",
            AWS_KEY: "name:AWS",
            AWS_SECRET: "name:AWS",
            AWS_REGION: "name:AWS",
            X: "other",
        });
    });

    it("lets a person's pick win over everything, an agent's over what is worked out, and merges both with a group of the same name", () => {
        const picks = new Map([
            ["LLM_API_KEY", { name: "Research", by: "owner" as const }],
            ["STRAY", { name: "shop-api", by: "agent" as const }],
        ]);
        const facts = { picks, stacks: [{ stack: "shop-api", secrets: ["DB_URL"] }] };
        const groups = secretGroups([env("LLM_API_KEY", ["api.anthropic.com"]), env("STRAY"), env("DB_URL")], facts);
        expect(groups.get("LLM_API_KEY")).toEqual({ key: "#research", by: "owner", name: "Research" });
        expect(groups.get("STRAY")?.key).toBe(groups.get("DB_URL")?.key);
        expect(groups.get("STRAY")?.by).toBe("agent");
    });

    it("files a model account under connections", () => {
        expect(groupsOf([{ key: "anthropic:acct", kind: "provider" }])).toEqual({ "anthropic:acct": "connections" });
    });
});
