import type { CapabilityContribution, ExtensionManifest } from "@intentic/extension-manifest";
import { type CapabilityEffectInput, capabilityEffects } from "./effects.js";

// The cli arm specifically; `Partial<CapabilityContribution>` over the discriminated union would let an override widen
// `kind` back to the whole union.
type CliContribution = Extract<CapabilityContribution, { kind: "cli" }>;

const connector = (overrides?: Partial<CliContribution>): CliContribution => ({
    id: "github",
    kind: "cli",
    catalog: { name: "GitHub", description: "Issues and PRs.", category: "code" },
    fields: [{ key: "token", label: "Token", secret: true }],
    env: { GITHUB_TOKEN: "${token}" },
    skill: "skills/github/SKILL.md",
    ...overrides,
});

const manifest = (contributes: ExtensionManifest["contributes"]): ExtensionManifest => ({
    publisher: "acme",
    name: "tools",
    version: "1.0.0",
    engines: { intentic: "^0.2.0" },
    contributes,
});

const ON_DISK = { kind: "secret", exposure: "disk" } as const;
const IN_ENV = { kind: "secret", exposure: "agent-env" } as const;

// The credential arrives raw while the form is being filled, and as a masked `has…` echo once the card is stored.
it.each([
    ["plugin", "token", "hasToken"],
    ["mcp", "token", "hasToken"],
    ["extension", "token", "hasToken"],
    ["netdisk", "password", "hasPassword"],
    ["browser", "password", "hasPassword"],
    ["identity", "password", "hasPassword"],
    ["endpoint", "apiKey", "hasSecret"],
    ["endpoint", "headers", "hasHeaders"],
    ["agent", "env", "hasSecret"],
] as const)("a %s discloses a stored secret when its %s is typed or its %s is echoed, and only then", (kind, field, echo) => {
    expect(capabilityEffects({ kind, id: "x", config: { [field]: "s" } })).toContainEqual(ON_DISK);
    expect(capabilityEffects({ kind, id: "x", config: { [echo]: true } })).toContainEqual(ON_DISK);
    expect(capabilityEffects({ kind, id: "x", config: { [field]: "", [echo]: false } })).not.toContainEqual(ON_DISK);
});

it("a network disk names its share once both halves are typed, and says whether it is writable", () => {
    const mount = (config: CapabilityEffectInput["config"]) => capabilityEffects({ kind: "netdisk", config })[0];
    expect(mount({ server: "nas.local", share: "archive", access: "read" })).toEqual({ kind: "mount", target: "//nas.local/archive", writable: false });
    expect(mount({ server: "nas.local", access: "readwrite" })).toEqual({ kind: "mount", target: "", writable: true });
});

it("a geo exit asks for a privilege or a credential only from the providers that need them", () => {
    const base = [{ kind: "skill", name: "geo" }, { kind: "image" }] as const;
    const tunnel = { kind: "runtime", level: "net-admin" } as const;
    expect(capabilityEffects({ kind: "exit", config: {} })).toEqual(base);
    expect(capabilityEffects({ kind: "exit", config: { provider: "vpngate" } })).toEqual([...base, tunnel]);
    expect(capabilityEffects({ kind: "exit", config: { provider: "wireguard" } })).toEqual([...base, tunnel, ON_DISK]);
});

it("docker discloses the host's GPUs and an engine restart only when a field asks for them", () => {
    const kinds = (config: CapabilityEffectInput["config"]) => capabilityEffects({ kind: "docker", config }).map((effect) => effect.kind);
    expect(kinds({})).toEqual(["image", "runtime", "process"]);
    expect(kinds({ gpu: "on", registryMirror: "https://m.example" })).toEqual(["image", "runtime", "gpu", "restart", "process"]);
});

describe("a cli card", () => {
    const effects = (contribution?: CliContribution, rest?: Partial<CapabilityEffectInput>) =>
        capabilityEffects({ kind: "cli", id: "books", config: {}, contribution, ...rest });
    const skill = { kind: "skill", name: "books" } as const;

    it("discloses a secret its contribution declares, or the echoed one when the contribution is not at hand", () => {
        expect(effects(connector())).toEqual([skill, IN_ENV]);
        expect(effects(undefined, { config: { hasSecret: true } })).toEqual([skill, IN_ENV]);
        expect(effects()).toEqual([skill]);
    });

    it("discloses an image rebuild for a fragment or a named pack", () => {
        expect(effects(connector({ fragment: "env/postgres.Dockerfile" }))).toContainEqual({ kind: "image" });
        expect(effects(connector({ pack: "whisper" }))).toContainEqual({ kind: "image" });
    });

    it("discloses the MCP server it registers, through its own `mcp` or its extension's `tools` naming it", () => {
        const tools = manifest({ tools: { perCard: "ledger" } });
        expect(effects(connector({ id: "ledger", mcp: "mcp" }))).toEqual([skill, IN_ENV, { kind: "mcp" }]);
        expect(effects(connector({ id: "ledger" }), { manifest: tools })).toEqual([skill, IN_ENV, { kind: "mcp" }]);
        expect(effects(connector(), { manifest: tools })).toEqual([skill, IN_ENV]);
    });
});

it("an extension's processes, image and tools are read off its installed manifest", () => {
    const config = { url: "https://github.com/o/e" };
    const installing = [{ kind: "trusted-code" }, { kind: "clone", url: config.url }] as const;
    expect(capabilityEffects({ kind: "extension", config })).toEqual(installing);
    const contributes = { processes: [{ name: "gateway", command: "node gateway.js" }], environment: { fragment: "env/tools.Dockerfile" } };
    expect(capabilityEffects({ kind: "extension", config, manifest: manifest(contributes) })).toEqual([
        ...installing,
        { kind: "image" },
        { kind: "process", names: ["gateway"] },
    ]);
});

// An untouched form posts nothing for the switches, so the defaults are the disclosure the user reads.
it.each([
    ["device", {}, ["run commands", "read files", "capture the screen"]],
    ["device", { shell: "off", write: "on", screen: "off", sandboxes: "on" }, ["read files", "write and trash files", "start and stop its sandboxes"]],
    ["webext", {}, ["read the pages you allow", "click and type on them"]],
    ["webext", { read: "off", act: "off", cookies: "on" }, ["hand a site's session to this sandbox"]],
    ["phone", {}, ["see the screen", "read the folders you pick", "open apps and links"]],
    ["phone", { screen: "off", files: "off", apps: "off", notifications: "on" }, ["read notifications"]],
    ["phone", { screen: "off", files: "off", apps: "off", debug: "on" }, ["install apps it builds and read their logs"]],
] as const)("a %s with switches %j grants exactly what they allow", (kind, config, grants) => {
    expect(capabilityEffects({ kind, id: "laptop", config })[0]).toMatchObject({ grants });
});

// A generic session's tile is "website", so the profile is named by the host of the typed address, once it reads as one.
it.each([
    [{ platform: "reddit" }, "reddit"],
    [{ platform: "website", homeUrl: "https://admin.acme.com/dashboard" }, "admin.acme.com"],
    [{ platform: "website", homeUrl: "http://localhost:3000/admin" }, "localhost:3000"],
    [{ platform: "website", loginUrl: "https://id.acme.com/signin" }, "id.acme.com"],
    [{ platform: "website", homeUrl: "admin.acme.com" }, "website"],
])("a browser account %j keeps the profile of %s", (config, platform) => {
    expect(capabilityEffects({ kind: "browser", id: "acme", config })).toContainEqual({ kind: "profile", platform });
});
