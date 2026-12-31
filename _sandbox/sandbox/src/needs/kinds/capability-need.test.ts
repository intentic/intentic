import { CAPABILITY_CATALOG, type CapabilityCatalogEntry } from "@intentic/capability-catalog";
import { type Capability, CapabilitySchema, type CapabilityStatus } from "@intentic/sandbox-contract/schemas/capabilities";
import type { CredentialGate } from "@intentic/sandbox-contract/schemas/secrets";
import type { Need } from "@intentic/sandbox-contract/schemas/needs";
import { RolePowersSchema } from "@intentic/sandbox-contract/schemas/roles";
import type { TurnStanding } from "../../conversations/actor/turn-standing.js";
import type { AskContext, Resolved } from "../need-kinds.js";
import { capabilityNeed, hostOf, servesTarget } from "./capability-need.js";

// The capability ask answered for the asking turn. Three of its answers were once all "already connected, use it":
// a connection for another site, one the role withholds, one whose credential is
// refused. Each has a case of its own here, taken from the session that met it.

const WEBSITE: CapabilityCatalogEntry = {
    id: "website",
    name: "Browser session",
    kind: "browser",
    category: "extend",
    description: "Sign into any site; the agent acts as you.",
    fields: [
        { key: "platform", label: "", value: "website" },
        { key: "homeUrl", label: "Page to open" },
        { key: "loginUrl", label: "Sign-in page" },
        { key: "purpose", label: "What you will use it for" },
    ],
};
const KOMODO: CapabilityCatalogEntry = {
    id: "komodo",
    name: "Komodo",
    kind: "cli",
    category: "deploy",
    description: "Stacks and deployments.",
    fields: [
        { key: "provider", label: "", value: "komodo" },
        { key: "url", label: "Address" },
        { key: "apiKey", label: "API key", secret: true },
    ],
};
const DOCKER: CapabilityCatalogEntry = {
    id: "docker",
    name: "Docker",
    kind: "docker",
    category: "platform",
    description: "Run containers, its own Engine + Compose.",
    singleton: true,
    fields: [{ key: "gpu", label: "GPU access" }],
};

// Parsed by the manifest's own schema, so a fixture that stops being a connection fails here rather than passing.
const browser = (id: string, homeUrl: string): Capability => CapabilitySchema.parse({ id, kind: "browser", config: { platform: "website", homeUrl } });
const komodo = (id: string): Capability => CapabilitySchema.parse({ id, kind: "cli", config: { provider: "komodo", url: "https://komodo.acme.dev" } });
const docker = (gpu: "on" | "off"): Capability => CapabilitySchema.parse({ id: "docker", kind: "docker", config: { gpu } });

const standing = (over: Partial<TurnStanding> = {}): TurnStanding => ({
    at: 0,
    unattended: false,
    role: undefined,
    granted: [],
    withheldByRole: [],
    withheldByGate: [],
    withheldByReach: [],
    fence: undefined,
    powers: RolePowersSchema.parse({}),
    runtime: "claude-code",
    secrets: "masked",
    ...over,
});

interface World {
    capabilities: Capability[];
    statuses: Map<string, CapabilityStatus>;
    gates: CredentialGate[];
    entries?: CapabilityCatalogEntry[];
}

const kind = (world: World) =>
    capabilityNeed({
        entries: async () => [WEBSITE, KOMODO, DOCKER, ...(world.entries ?? [])],
        capabilities: async () => world.capabilities,
        status: async (capability) => world.statuses.get(capability.id) ?? { state: "active" },
        gates: async () => world.gates,
        usableNow: async (capability) => (capability.kind === "cli" ? [`KOMODO_API_KEY_${capability.id.toUpperCase()}={{secret:${capability.id}/apiKey}}`] : []),
        change: async (capability, changes) => {
            world.capabilities = world.capabilities.map((held) => (held.id === capability.id ? CapabilitySchema.parse({ ...held, config: { ...held.config, ...changes } }) : held));
        },
        remove: async (capability) => {
            world.capabilities = world.capabilities.filter((held) => held.id !== capability.id);
        },
    });

const world = (over: Partial<World> = {}): World => ({ capabilities: [], statuses: new Map(), gates: [], ...over });
const asked = (context: Partial<AskContext> = {}): AskContext => ({ conversationId: "conv-1", standing: standing(), ...context });

const needOf = (subject: Need["subject"]): Need => ({ id: "need-1", conversationId: "conv-1", subject, title: "", status: "open", createdAt: 1, updatedAt: 1 });

describe("capability need", () => {
    it("reads a host the way a stored setting holds it, and matches a site's subdomains both ways", () => {
        expect(hostOf("https://www.GitHub.com/intentic/intentic?tab=1")).toBe("github.com");
        expect(hostOf("deploy@box.example.com:2222")).toBe("box.example.com");
        expect(servesTarget(browser("gh", "https://github.com/login"), "github.com")).toBe(true);
        expect(servesTarget(browser("gist", "https://gist.github.com"), "github.com")).toBe(true);
        expect(servesTarget(browser("ph", "https://www.producthunt.com/"), "github.com")).toBe(false);
    });

    it("refuses an entry nobody has heard of, naming where the list is", async () => {
        expect(await kind(world()).resolve({ kind: "capability", entry: "notion" }, asked())).toEqual({
            kind: "refused",
            code: "unknown_capability",
            message: 'No catalog entry or connection is named "notion": `capabilities list` names what exists.',
        });
    });

    it("refuses a credential in --set, since only a person types that, on the card", async () => {
        const answer = await kind(world()).resolve({ kind: "capability", entry: "komodo", set: { apiKey: "k" } }, asked());
        expect(answer).toMatchObject({ kind: "refused", code: "credential_field" });
    });

    it("asks to connect a new one, filling in the site and the settings the agent gave", async () => {
        const answer = await kind(world()).resolve({ kind: "capability", entry: "website", target: "github.com", set: { purpose: "submit the resource form" } }, asked());
        expect(answer).toEqual({
            kind: "raise",
            title: "Connect Browser session for github.com",
            subject: {
                kind: "capability",
                entry: "website",
                name: "Browser session",
                mode: "connect",
                target: "github.com",
                prefill: { homeUrl: "https://github.com", purpose: "submit the resource form" },
            },
        });
    });

    // 2026-08-28: asked for github.com, told "Browser session is already connected as producthunt-radarsuspam, use it".
    it("asks for the site it was asked for when the only session is for another site", async () => {
        const answer = await kind(world({ capabilities: [browser("producthunt-radarsuspam", "https://www.producthunt.com/")] })).resolve(
            { kind: "capability", entry: "website", target: "github.com" },
            asked(),
        );
        expect(answer).toMatchObject({
            kind: "raise",
            subject: { mode: "connect", target: "github.com", reason: '"producthunt-radarsuspam" is connected, but not for github.com.' },
        });
    });

    it("asks for a second connection when the address in its settings is another's, and moves one only when it is named", async () => {
        const held = world({ capabilities: [browser("producthunt-radarsuspam", "https://www.producthunt.com/")] });
        const set = { homeUrl: "https://github.com/login" };
        expect(await kind(held).resolve({ kind: "capability", entry: "website", set }, asked())).toMatchObject({
            kind: "raise",
            title: "Connect Browser session for github.com",
            subject: { mode: "connect", target: set.homeUrl, prefill: set },
        });
        expect(await kind(held).resolve({ kind: "capability", entry: "producthunt-radarsuspam", set }, asked())).toMatchObject({
            kind: "raise",
            subject: { mode: "change", instance: "producthunt-radarsuspam", changes: set },
        });
        // A first one's address is still the person's to correct on the card.
        const first = await kind(world()).resolve({ kind: "capability", entry: "website", set }, asked());
        expect(first).toMatchObject({ kind: "raise", title: "Connect Browser session", subject: { mode: "connect", prefill: set } });
        expect(first).not.toHaveProperty("subject.target");
    });

    // 2026-12-31: asked for a second extension on GitHub, the card read "Change Extension (intentic-saldeo)", and saving it
    // would have replaced the first.
    describe("an extension or plugin, told apart by its repository", () => {
        const [ONE, TWO] = ["a".repeat(40), "b".repeat(40)];
        const extension = (id: string, url: string, path?: string): Capability =>
            CapabilitySchema.parse({ id, kind: "extension", config: { url, ref: ONE, registry: "https://github.com/acme/registry", ...(path === undefined ? {} : { path }) } });
        const held = (...capabilities: Capability[]) => world({ capabilities, entries: CAPABILITY_CATALOG.filter(({ id }) => id === "extension") });
        const books = extension("acme-books", "https://github.com/acme/books.git");
        const ask = (set: Record<string, string>, over: object = {}) => ({ kind: "capability" as const, entry: "extension", set, ...over });

        it("asks to connect a second one on the same host, and an installed one does not answer that card", async () => {
            const live = held(books);
            const chat = "https://github.com/acme/chat";
            const answer = await kind(live).resolve(ask({ url: chat, ref: TWO }), asked());
            expect(answer).toEqual({
                kind: "raise",
                title: "Connect Extension for github.com/acme/chat",
                subject: { kind: "capability", entry: "extension", name: "Extension", mode: "connect", target: chat, prefill: { url: chat, ref: TWO } },
            });
            const need = needOf(answer.kind === "raise" ? answer.subject : { kind: "secret", name: "X" });
            expect(await kind(live).check(need)).toBeUndefined();
            expect(await kind(live).answer(need, { kind: "apply" }, { email: "owner@acme.dev" })).toHaveProperty("refused");
            live.capabilities = [books, extension("chat", "https://github.com/Acme/Chat.git")];
            expect(await kind(live).check(need)).toMatchObject({ result: 'Extension is connected as "chat".' });
            // By its address alone it is told apart as well.
            expect(await kind(held(books)).resolve({ kind: "capability", entry: "extension", target: chat }, asked())).toMatchObject({ kind: "raise", subject: { mode: "connect", target: chat } });
        });

        it("asks to change the one from that repository, however its address is spelled, and the folder of one that shares it", async () => {
            expect(await kind(held(books)).resolve(ask({ url: "https://github.com/Acme/books.git", ref: TWO }), asked())).toMatchObject({
                kind: "raise",
                subject: { mode: "change", instance: "acme-books", changes: { ref: TWO } },
            });
            const mono = "https://github.com/acme/mono";
            const left = extension("left", mono, "left");
            expect(await kind(held(left)).resolve(ask({ url: mono, ref: TWO, path: "right" }), asked())).toMatchObject({ kind: "raise", subject: { mode: "connect" } });
            expect(await kind(held(left, extension("right", mono, "right"))).resolve(ask({ url: mono, ref: TWO, path: "right" }), asked())).toMatchObject({
                kind: "raise",
                subject: { mode: "change", instance: "right", changes: { ref: TWO } },
            });
        });

        it("counts asks for two repositories, or two folders of one, as two needs, and one repository spelled twice as one", () => {
            const { key } = kind(world());
            const of = (target: string, path?: string) =>
                key({ kind: "capability", entry: "extension", name: "Extension", mode: "connect", target, ...(path === undefined ? {} : { prefill: { path } }) });
            expect(of("https://github.com/acme/chat")).toBe(of("git@github.com:acme/chat.git"));
            expect(new Set([of("https://github.com/acme/chat"), of("https://github.com/acme/books"), of("https://github.com/acme/books", "left"), of("https://github.com/acme/books", "right")]).size).toBe(4);
        });
    });

    // 2026-08-16: Reddit was connected for another chat's role; the ask said "use it" to a turn that could not.
    it("asks for a grant when the connection exists but this conversation's role leaves it out", async () => {
        const answer = await kind(world({ capabilities: [browser("reddit-radarsuspam", "https://www.reddit.com/")] })).resolve(
            { kind: "capability", entry: "reddit-radarsuspam" },
            asked({ standing: standing({ withheldByRole: ["reddit-radarsuspam"], role: { id: "research", name: "Research" } }) }),
        );
        expect(answer).toEqual({
            kind: "raise",
            title: 'Let this conversation use "reddit-radarsuspam"',
            subject: { kind: "grant", subject: "capability", what: "reddit-radarsuspam", label: '"reddit-radarsuspam" (Browser session)', role: "Research" },
        });
    });

    it("asks the gate's approvers for a release when a gate holds it for the conversation, and explains a per-use gate", async () => {
        const held = world({ capabilities: [komodo("komodo")], gates: [{ subject: "komodo", kind: "capability", approvers: ["bob@acme.dev"], scope: "conversation" }] });
        const answer = await kind(held).resolve({ kind: "capability", entry: "komodo" }, asked({ standing: standing({ withheldByGate: ["komodo"] }) }));
        expect(answer).toEqual({
            kind: "raise",
            title: 'Release "komodo" to this conversation',
            subject: { kind: "release", subject: "komodo", approvers: ["bob@acme.dev"] },
        });
        held.gates = [{ subject: "komodo", kind: "capability", approvers: ["bob@acme.dev"], scope: "use" }];
        expect(await kind(held).resolve({ kind: "capability", entry: "komodo" }, asked({ standing: standing({ withheldByGate: ["komodo"] }) }))).toMatchObject({
            kind: "refused",
            code: "gated_per_use",
        });
    });

    it("tells a turn about a connection made after it started: usable now through its references, loaded next turn", async () => {
        const answer = await kind(world({ capabilities: [komodo("komodo")] })).resolve({ kind: "capability", entry: "komodo" }, asked());
        expect(answer).toEqual({
            kind: "met",
            message:
                'Komodo is connected as "komodo", after this turn started, so its tools and skill load on your next turn. In this turn, set its variables from their references, which the sandbox fills in at execution: KOMODO_API_KEY_KOMODO={{secret:komodo/apiKey}}',
        });
    });

    // 2026-08-18: Komodo refused its key with a 401 while probing fine; the ask answered "already connected".
    it("asks for a new credential on --reconnect, and a probe that still looks fine does not meet it: the person's word does", async () => {
        const live = world({ capabilities: [komodo("komodo")] });
        const handler = kind(live);
        const answer = await handler.resolve({ kind: "capability", entry: "komodo", reconnect: true }, asked());
        expect(answer).toMatchObject({ kind: "raise", title: 'Reconnect Komodo ("komodo")', subject: { mode: "reconnect", instance: "komodo", reported: true } });
        const need = needOf(answer.kind === "raise" ? answer.subject : { kind: "secret", name: "X" });
        expect(await handler.check(need)).toBeUndefined();
        expect(await handler.answer(need, { kind: "apply" }, { email: "owner@acme.dev" })).toMatchObject({ status: "met", result: 'Komodo is connected as "komodo".' });
    });

    // 2026-10-27: the owner widened a Cloudflare token in place and said so in the chat; the card had no way to close.
    it("lets the agent close only a reported reconnect on its own word, since no probe can see that one fixed", async () => {
        const broken = world({ capabilities: [komodo("komodo")], statuses: new Map([["komodo", { state: "error", detail: "401 Invalid user credentials" }]]) });
        const reported = needOf({ kind: "capability", entry: "komodo", name: "Komodo", mode: "reconnect", instance: "komodo", reported: true });
        const probed = needOf({ kind: "capability", entry: "komodo", name: "Komodo", mode: "reconnect", instance: "komodo", reason: "401" });
        const connect = needOf({ kind: "capability", entry: "komodo", name: "Komodo", mode: "connect" });
        expect(kind(broken).agentMayClose?.(reported)).toBe(true);
        expect(kind(broken).agentMayClose?.(probed)).toBe(false);
        expect(kind(broken).agentMayClose?.(connect)).toBe(false);
    });

    it("asks for a new credential when the connection is broken, with the probe's own reason", async () => {
        const broken = world({ capabilities: [komodo("komodo")], statuses: new Map([["komodo", { state: "error", detail: "401 Invalid user credentials" }]]) });
        expect(await kind(broken).resolve({ kind: "capability", entry: "komodo" }, asked())).toMatchObject({
            kind: "raise",
            subject: { mode: "reconnect", instance: "komodo", reason: "401 Invalid user credentials" },
        });
    });

    it("asks to change a connected one's setting, is met once the change is applied, and needs nothing when it already holds", async () => {
        const off = world({ capabilities: [docker("off")] });
        const answer = await kind(off).resolve({ kind: "capability", entry: "docker", set: { gpu: "on" } }, asked({ standing: standing({ granted: ["docker"] }) }));
        expect(answer).toEqual({
            kind: "raise",
            title: 'Change Docker ("docker")',
            subject: { kind: "capability", entry: "docker", name: "Docker", mode: "change", instance: "docker", changes: { gpu: "on" } },
        });
        const need = needOf(answer.kind === "raise" ? answer.subject : { kind: "secret", name: "X" });
        expect(await kind(off).check(need)).toBeUndefined();
        // The person's word alone does not meet it.
        expect(await kind(off).answer(need, { kind: "apply" }, { email: "owner@acme.dev" })).toMatchObject({ refused: expect.any(String) });
        off.capabilities = [docker("on")];
        expect(await kind(off).answer(need, { kind: "apply" }, { email: "owner@acme.dev" })).toMatchObject({ status: "met" });
        expect(await kind(off).check(need)).toMatchObject({ use: [] });
        expect(await kind(off).resolve({ kind: "capability", entry: "docker", set: { gpu: "on" } }, asked({ standing: standing({ granted: ["docker"] }) }))).toMatchObject({
            kind: "met",
        });
    });

    it("meets a connect need once a connection for its site comes live, saying what works now and next turn", async () => {
        const later = world();
        const need = needOf({ kind: "capability", entry: "komodo", name: "Komodo", mode: "connect" });
        expect(await kind(later).check(need)).toBeUndefined();
        later.capabilities = [komodo("komodo")];
        later.statuses.set("komodo", { state: "pending", detail: "rebuild required" });
        expect(await kind(later).check(need)).toBeUndefined();
        later.statuses.set("komodo", { state: "active" });
        expect(await kind(later).check(need)).toEqual({
            result: 'Komodo is connected as "komodo".',
            use: [
                "To use it before your next turn, set its variables from their references: KOMODO_API_KEY_KOMODO={{secret:komodo/apiKey}}",
                "From your next turn its tools, variables and skill load by themselves.",
            ],
        });
    });

    // 2026-11-05: "Connect Your Chrome for localhost" stayed up, in the chat and over the composer, after Chrome paired:
    // a browser card holds no site, so read as a filter the target matched no connection ever.
    it("lets a browser of the person's own meet an ask for a site, since its card holds none", async () => {
        const CHROME: CapabilityCatalogEntry = { id: "chrome", name: "Your Chrome", kind: "webext", category: "devices", description: "", fields: [] };
        const chrome = CapabilitySchema.parse({ id: "chrome", kind: "webext", config: { platform: "chrome" } });
        const later = world();
        const handler = () =>
            capabilityNeed({
                entries: async () => [CHROME],
                capabilities: async () => later.capabilities,
                status: async (capability) => later.statuses.get(capability.id) ?? { state: "active" },
                gates: async () => [],
                usableNow: async () => [],
                change: async () => undefined,
                remove: async () => undefined,
            });
        const raised = await handler().resolve({ kind: "capability", entry: "chrome", target: "localhost:7880" }, asked());
        expect(raised).toMatchObject({ kind: "raise", title: "Connect Your Chrome for localhost", subject: { mode: "connect", target: "localhost:7880" } });
        const need = needOf({ kind: "capability", entry: "chrome", name: "Your Chrome", mode: "connect", target: "localhost:7880" });
        later.capabilities = [chrome];
        later.statuses.set("chrome", { state: "pending", detail: "that browser is closed" });
        expect(await handler().check(need)).toBeUndefined();
        later.statuses.set("chrome", { state: "active" });
        expect(await handler().check(need)).toMatchObject({ result: 'Your Chrome is connected as "chrome".' });
        expect(await handler().resolve({ kind: "capability", entry: "chrome", target: "localhost:7880" }, asked())).toMatchObject({ kind: "met" });
    });

    it("counts two asks for the same site on one entry as one need, and another site as another", () => {
        const handler = kind(world());
        const github = { kind: "capability" as const, entry: "website", name: "Browser session", mode: "connect" as const, target: "https://github.com" };
        expect(handler.key(github)).toBe(handler.key({ ...github, target: "github.com" }));
        expect(handler.key(github)).not.toBe(handler.key({ ...github, target: "gitlab.com" }));
    });

    // (2026-12-28) Under Comfort a connection taken away or a switch turned off waited on a card like a new power would.
    describe("what the guardrails may answer", () => {
        const COMPUTER: CapabilityCatalogEntry = { id: "linux", name: "Linux computer", kind: "device", category: "devices", description: "", fields: [] };
        const rog = CapabilitySchema.parse({ id: "rog", kind: "device", config: { platform: "linux", destructive: "on" } });
        const komodo = CapabilitySchema.parse({ id: "ops", kind: "cli", config: { provider: "komodo", apiKey: "k" } });
        const change = (changes: Record<string, string>) => needOf({ kind: "capability", entry: COMPUTER.id, name: COMPUTER.name, mode: "change", instance: "rog", changes });
        const remove = (instance: string) => needOf({ kind: "capability", entry: "x", name: "x", mode: "remove", instance });

        it("turns a computer's switch off itself, and leaves turning one on or widening its folders to a person", async () => {
            const held = world({ capabilities: [rog], entries: [COMPUTER] });
            const handler = kind(held);
            expect(await handler.routine?.(change({ destructive: "off" }))).toBe(true);
            expect(await handler.routine?.(change({ destructive: "off", screen: "on" }))).toBe(false);
            expect(await handler.routine?.(change({ roots: "/" }))).toBe(false);
            expect(await handler.answer(change({ destructive: "off" }), { kind: "approve" }, { email: undefined, guardrails: true })).toMatchObject({ status: "met" });
            expect(held.capabilities[0]?.config).toMatchObject({ destructive: "off" });
            expect(await handler.answer(change({ admin: "on" }), { kind: "approve" }, { email: undefined, guardrails: true })).toHaveProperty("refused");
            expect(held.capabilities[0]?.config).not.toMatchObject({ admin: "on" });
        });

        it("removes a service's connection itself, never an account, a computer or one kept for an approver", async () => {
            const held = world({ capabilities: [rog, komodo, browser("gh", "https://github.com")] });
            const handler = kind(held);
            expect([await handler.routine?.(remove("ops")), await handler.routine?.(remove("gh")), await handler.routine?.(remove("rog"))]).toEqual([true, false, false]);
            expect(await kind(world({ capabilities: [komodo], gates: [{ subject: "ops", approvers: ["ann@example.com"] } as CredentialGate] })).routine?.(remove("ops"))).toBe(false);
            expect(await handler.answer(remove("ops"), { kind: "approve" }, { email: undefined, guardrails: true })).toMatchObject({ status: "met" });
            expect(held.capabilities.map(({ id }) => id)).toEqual(["rog", "gh"]);
        });

        it("never connects anything", async () => {
            const connect = needOf({ kind: "capability", entry: "komodo", name: "Komodo", mode: "connect" });
            expect(await kind(world()).routine?.(connect)).toBe(false);
            expect(await kind(world()).answer(connect, { kind: "approve" }, { email: undefined, guardrails: true })).toHaveProperty("refused");
        });
    });

    // 2026-10-15: cleaning up after a link check, the agent had no way to ask for a card's removal and drove the
    // owner's own browser to the Remove menu instead.
    describe("a removal", () => {
        const SERVER: CapabilityCatalogEntry = {
            id: "mcp",
            name: "MCP server",
            kind: "mcp",
            category: "extend",
            description: "Tools from a server of your own.",
            fields: [
                { key: "url", label: "Its address" },
                { key: "token", label: "Token", secret: true },
            ],
        };
        const connected = (id: string): Capability => CapabilitySchema.parse({ id, kind: "mcp", config: { url: `https://${id}.tools.test/mcp` } });
        const withServers = (capabilities: Capability[]) =>
            capabilityNeed({
                entries: async () => [WEBSITE, SERVER],
                capabilities: async () => capabilities,
                status: async () => ({ state: "active" }),
                gates: async () => [],
                usableNow: async () => [],
                change: async () => undefined,
                remove: async () => undefined,
            });

        it("asks to remove the one connection it names, by its id or as the entry's only one", async () => {
            const handler = withServers([connected("lintest")]);
            const raised: Resolved = {
                kind: "raise",
                title: 'Remove MCP server ("lintest")',
                subject: { kind: "capability", entry: "mcp", name: "MCP server", mode: "remove", instance: "lintest" },
            };
            expect(await handler.resolve({ kind: "capability", entry: "lintest", remove: true }, asked())).toEqual(raised);
            expect(await handler.resolve({ kind: "capability", entry: "mcp", remove: true }, asked())).toEqual(raised);
        });

        it("is met when nothing is there to remove, and refuses to guess between several", async () => {
            expect(await withServers([]).resolve({ kind: "capability", entry: "mcp", remove: true }, asked())).toMatchObject({ kind: "met" });
            expect(await withServers([connected("ops"), connected("dev")]).resolve({ kind: "capability", entry: "mcp", remove: true }, asked())).toMatchObject({
                kind: "refused",
                code: "ambiguous",
            });
        });

        it("refuses one the people this conversation works for were not given, and a removal that also changes something", async () => {
            const handler = withServers([connected("ops")]);
            expect(
                await handler.resolve({ kind: "capability", entry: "ops", remove: true }, asked({ standing: standing({ withheldByReach: ["ops"] }) })),
            ).toMatchObject({ kind: "refused", code: "out_of_reach" });
            expect(await handler.resolve({ kind: "capability", entry: "ops", remove: true, set: { name: "x" } }, asked())).toMatchObject({
                kind: "refused",
                code: "invalid",
            });
        });

        it("is met once the connection is gone, wherever it was removed, and tells the agent at once", async () => {
            const capabilities = [connected("ops")];
            const handler = withServers(capabilities);
            const need = needOf({ kind: "capability", entry: "mcp", name: "MCP server", mode: "remove", instance: "ops" });
            expect(await handler.check(need)).toBeUndefined();
            expect(await handler.answer(need, { kind: "apply" }, { email: "owner@example.com" })).toMatchObject({ refused: expect.any(String) });
            capabilities.pop();
            expect(await handler.check(need)).toEqual({ result: 'MCP server "ops" is removed from this sandbox.', use: [] });
            expect(await handler.answer(need, { kind: "apply" }, { email: "owner@example.com" })).toMatchObject({ status: "met" });
            expect(handler.nextTurn(need)).toBe(false);
        });

    });
});
