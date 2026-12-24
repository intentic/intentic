import { z } from "zod";
import { manifestJsonSchema } from "./json-schema.js";
import { AGENT_RUNS_POWER, ExtensionManifestSchema } from "./manifest.js";
import { diffPowers, powerSentenceNow, powersOf, routeOfPower } from "./powers-diff.js";

// Every power the schema declares must COUNT: a manifest that sets the field folds to exactly one more power than the
// same manifest without it, under the key and sentence below. The powers are the owner's approval (a workspace
// extension's digest is taken over their keys), so one the fold silently drops is a power granted without being asked
// for. The list of declared powers is read off the published authoring schema, where each field's `.meta({ power })`
// lands, rather than off the walker under test: a new power with no row here fails, and so does a zod change that
// hides a field from the walker (a union's internals, a wrapper it does not see through).

// What a row sets beyond the identity every manifest carries.
type Fields = Omit<z.input<typeof ExtensionManifestSchema>, "publisher" | "name" | "version" | "engines">;
type Contributes = NonNullable<Fields["contributes"]>;
type Card = NonNullable<Contributes["capabilities"]>[number];

const manifest = (fields: Fields): ReturnType<typeof ExtensionManifestSchema.parse> =>
    ExtensionManifestSchema.parse({ publisher: "acme", name: "demo", version: "1.0.0", engines: { intentic: "^1.0.0" }, ...fields });

const contributes = (points: Contributes, fields: Fields = {}): Fields => ({ ...fields, contributes: points });

const CATALOG = { name: "Acme", description: "One line.", category: "code" };
const CLI_CARD = {
    id: "acme-cli",
    kind: "cli",
    catalog: CATALOG,
    fields: [{ key: "token", label: "Token", secret: true }],
    env: { ACME_TOKEN: "${token}" },
    skill: "skills/acme/SKILL.md",
} satisfies Card;
const VIEW = { id: "board", label: "Board", surface: "rail" } as const;
const COMMAND = { command: "acme.run", title: "Run" };
const SETTING = { key: "token", type: "string", title: "Token" } as const;
const SERVER = { server: "dist/server.js" };
const LISTENER = {
    provider: "acme",
    events: [{ type: "message", label: "A message" }],
    automation: { label: "Acme", channel: { label: "Channel", placeholder: "#general" }, starterPrompt: "Answer it." },
};
const WATCH_KIND = {
    id: "pypi",
    label: "PyPI package",
    description: "A version on PyPI.",
    sentence: "PyPI {package}",
    fields: [{ key: "package", label: "Package", required: true }],
};
// One card of each kind, so every arm of the capability union is reached through it.
const CARDS: readonly Card[] = [
    CLI_CARD,
    { id: "acme-web", kind: "browser", catalog: CATALOG, fields: [], loginUrl: "https://acme.test/login", skill: "skills/web.md" },
    { id: "acme-os", kind: "device", catalog: CATALOG, fields: [], skill: "skills/os.md" },
    { id: "acme-ext", kind: "webext", catalog: CATALOG, fields: [], skill: "skills/ext.md" },
    { id: "acme-agent", kind: "agent", catalog: CATALOG, fields: [] },
];

interface Row {
    // The power's key template, as the schema declares it.
    readonly power: string;
    readonly without: Fields;
    readonly with: Fields;
    // The one power `with` adds: its filled key and sentence.
    readonly adds: readonly [string, string];
}

const ROWS: readonly Row[] = [
    { power: "entry", without: {}, with: { entry: "dist/extension.js" }, adds: ["entry", "runs a UI bundle in your browser"] },
    { power: "server", without: {}, with: SERVER, adds: ["server", "runs a backend bundle inside the daemon's extension host"] },
    {
        power: "sandbox:${value}",
        without: { permissions: {} },
        with: { permissions: { sandbox: ["POST /panels/*/start"] } },
        adds: ["sandbox:POST /panels/*/start", "its UI calls the sandbox route POST /panels/*/start"],
    },
    {
        power: "daemon:${value}",
        without: { permissions: {} },
        with: { permissions: { daemon: ["GET /workspace/tree"] } },
        adds: ["daemon:GET /workspace/tree", "its backend calls the daemon route GET /workspace/tree"],
    },
    {
        power: "events:run",
        without: { permissions: { events: [] } },
        with: { permissions: { events: ["run"] } },
        adds: ["events:run", "its backend hears when a conversation it started finishes a turn"],
    },
    {
        power: "events:activity",
        without: { permissions: { events: ["run"] } },
        with: { permissions: { events: ["run", "activity"] } },
        adds: ["events:activity", "its backend hears whether any agent turn is running in the sandbox"],
    },
    {
        power: "events:ci",
        without: { permissions: { events: ["run"] } },
        with: { permissions: { events: ["run", "ci"] } },
        adds: ["events:ci", "its backend hears every CI run and job the workspace's forges report"],
    },
    {
        power: "events:devices",
        without: { permissions: { events: ["run"] } },
        with: { permissions: { events: ["run", "devices"] } },
        adds: ["events:devices", "its backend hears which of the owner's computers are connected, as each comes and goes"],
    },
    {
        power: "turn:browser",
        without: { permissions: { turn: [] } },
        with: { permissions: { turn: ["browser"] } },
        adds: ["turn:browser", "its agent tools drive the sandbox's signed-in browsers, for the accounts the calling turn holds and on those accounts' own sites"],
    },
    {
        power: "turn:owner-browser",
        without: { permissions: { turn: ["browser"] } },
        with: { permissions: { turn: ["browser", "owner-browser"] } },
        adds: ["turn:owner-browser", "its agent tools use the owner's own browser when the calling turn holds it"],
    },
    {
        power: "turn:jobs",
        without: { permissions: { turn: [] } },
        with: { permissions: { turn: ["jobs"] } },
        adds: ["turn:jobs", "its agent tools start background jobs in the calling conversation"],
    },
    {
        power: "identity:sign",
        without: { permissions: { identity: [] } },
        with: { permissions: { identity: ["sign"] } },
        adds: ["identity:sign", "its backend signs records as this sandbox, which anyone can verify with the sandbox's public key"],
    },
    {
        power: "work",
        without: { permissions: { work: false } },
        with: { permissions: { work: true } },
        adds: ["work", "its backend keeps the sandbox awake, and a restart waiting, while it holds work in flight, and wakes it for work it promised"],
    },
    {
        power: "exec:command",
        without: { permissions: { exec: [] } },
        with: { permissions: { exec: ["command"] } },
        adds: ["exec:command", "its backend runs commands, admitted like an agent's"],
    },
    {
        power: "exec:toolchain",
        without: { permissions: { exec: ["command"] } },
        with: { permissions: { exec: ["command", "toolchain"] } },
        adds: ["exec:toolchain", "its backend runs heavy tools, queued with the sandbox's builds and tests"],
    },
    {
        power: "fires:${value}",
        without: { permissions: { fires: [] } },
        with: { permissions: { fires: ["sweep"] } },
        adds: ["fires:sweep", 'the sandbox\'s automations wake its backend\'s "sweep" handler'],
    },
    {
        power: "watch-kind:${id}",
        without: contributes({ watchKinds: [] }, SERVER),
        with: contributes({ watchKinds: [WATCH_KIND] }, SERVER),
        adds: ["watch-kind:pypi", 'its backend checks "PyPI package" watches for the sandbox\'s automations'],
    },
    {
        power: "app-source",
        without: contributes({}, SERVER),
        with: contributes({ appSources: { label: "Windows apps", files: [".exe"] } }, SERVER),
        adds: ["app-source", 'its backend installs and opens "Windows apps" in the Apps view'],
    },
    { power: "view:${id}", without: contributes({ views: [] }), with: contributes({ views: [VIEW] }), adds: ["view:board", 'a rail view "Board"'] },
    {
        power: "view-badge:${id}",
        without: contributes({ views: [{ ...VIEW, badge: false }] }),
        with: contributes({ views: [{ ...VIEW, badge: true }] }),
        adds: ["view-badge:board", 'may badge the "Board" tile from any screen'],
    },
    {
        power: "files:${path}",
        without: contributes({ files: [] }),
        // path-literals: content, the extension manifest fixture declares a contributed file path.
        with: contributes({ files: [{ path: ".intentic/config/acme.json", invalidates: ["acme"] }] }),
        adds: ["files:.intentic/config/acme.json", "is told when .intentic/config/acme.json changes"],
    },
    {
        power: "notes:${folder}",
        without: contributes({}),
        with: contributes({ notes: { folder: "handbook" } }),
        adds: ["notes:handbook", "keeps notes agents look up in handbook/, and has the ones nobody opens removed"],
    },
    {
        power: "viewer:${id}",
        without: contributes({ viewers: [] }),
        with: contributes({ viewers: [{ id: "office", extensions: ["docx", "xlsx"], fetch: "blob", edit: true, compare: true }] }),
        adds: ["viewer:office", "opens and edits and compares .docx, .xlsx files (blob)"],
    },
    {
        power: "document:${id}",
        without: contributes({ documents: [] }),
        with: contributes({ documents: [{ id: "readmes", label: "Readmes" }] }),
        adds: ["document:readmes", 'marks workspace directories ("Readmes")'],
    },
    {
        power: "side-view:${id}",
        without: contributes({ sideViews: [] }),
        with: contributes({ sideViews: [{ id: "run", label: "CI run" }] }),
        adds: ["side-view:run", 'shows "CI run" in the side panel'],
    },
    {
        power: "side-view-links:${id}",
        without: contributes({ sideViews: [{ id: "run", label: "CI run", links: false }] }),
        with: contributes({ sideViews: [{ id: "run", label: "CI run", links: true }] }),
        adds: ["side-view-links:run", 'opens links it recognises as "CI run" beside the chat'],
    },
    {
        power: "command:${command}",
        without: contributes({ commands: [] }),
        with: contributes({ commands: [COMMAND] }),
        adds: ["command:acme.run", 'a palette command "Run"'],
    },
    {
        power: "keybinding:${command}",
        without: contributes({ commands: [COMMAND] }),
        with: contributes({ commands: [{ ...COMMAND, keybinding: "Mod+Shift+K" }] }),
        adds: ["keybinding:acme.run", 'the global shortcut Mod+Shift+K ("Run")'],
    },
    {
        power: "keybinding-mac:${command}",
        without: contributes({ commands: [{ ...COMMAND, keybinding: "Ctrl+Shift+K" }] }),
        with: contributes({ commands: [{ ...COMMAND, keybinding: "Ctrl+Shift+K", mac: "Mod+Alt+K" }] }),
        adds: ["keybinding-mac:acme.run", 'the global shortcut Mod+Alt+K on a Mac ("Run")'],
    },
    {
        power: "setting-env:${key}",
        without: contributes({ settings: [SETTING] }),
        with: contributes({ settings: [{ ...SETTING, env: "ACME_TOKEN" }] }),
        adds: ["setting-env:token", `puts the "token" setting into the agent's environment as ACME_TOKEN`],
    },
    {
        power: "process:${name}",
        without: contributes({ processes: [] }),
        with: contributes({ processes: [{ name: "worker", command: "node worker.js", autoStart: true }] }),
        adds: ["process:worker", 'a background process "worker" (starts on boot)'],
    },
    {
        power: "agent",
        without: contributes({}),
        with: contributes({ agent: {} }),
        adds: ["agent", "contributes skills, agents and hooks to the agent's turns"],
    },
    {
        power: "environment",
        without: contributes({}),
        with: contributes({ environment: { fragment: "environment/Dockerfile" } }),
        adds: ["environment", "bakes an environment fragment into the sandbox image"],
    },
    ...CARDS.map((card): Row => ({
        power: "capability:${id}",
        without: contributes({ capabilities: [] }),
        with: contributes({ capabilities: [card] }),
        adds: [`capability:${card.id}`, `a ${card.kind} capability card "Acme"`],
    })),
    {
        power: "capability-tools:${id}",
        without: contributes({ capabilities: [CLI_CARD] }, SERVER),
        with: contributes({ capabilities: [{ ...CLI_CARD, mcp: "mcp" }] }, SERVER),
        adds: ["capability-tools:acme-cli", 'serves MCP tools to the agent for each "Acme" card'],
    },
    {
        power: "listener:${provider}",
        without: contributes({}),
        with: contributes({ listener: LISTENER }),
        adds: ["listener:acme", 'a realtime listener provider "acme"'],
    },
    {
        power: "listener-strangers:${provider}",
        without: contributes({ listener: LISTENER }),
        with: contributes({ listener: { ...LISTENER, strangers: "visitor" } }),
        adds: ["listener-strangers:acme", 'anyone on the internet can wake an agent through its "acme" listener'],
    },
    {
        power: "public:${path}",
        without: contributes({ publicRoutes: [] }, SERVER),
        with: contributes({ publicRoutes: [{ path: "hook", methods: ["POST"], signature: { scheme: "github", secret: "HOOK_SECRET" } }] }, SERVER),
        adds: ["public:hook", "anyone on the internet can call its backend at POST /hook when signed with your secret HOOK_SECRET"],
    },
    {
        power: "wakes:${path}",
        without: contributes({ publicRoutes: [{ path: "hook", methods: ["POST"] }] }, SERVER),
        with: contributes({ publicRoutes: [{ path: "hook", methods: ["POST"], wakes: true }] }, SERVER),
        adds: ["wakes:hook", "a call to /hook wakes the sandbox while it sleeps, which spends its awake hours"],
    },
    { power: "bin", without: contributes({}), with: contributes({ bin: "bin" }), adds: ["bin", "puts its shipped tools on the agent's PATH"] },
    {
        power: "tools${perCard?-${perCard}:}",
        without: contributes({}, SERVER),
        with: contributes({ tools: {} }, SERVER),
        adds: ["tools", "gives the agent MCP tools"],
    },
    {
        power: "tools${perCard?-${perCard}:}",
        without: contributes({ capabilities: [CLI_CARD] }, SERVER),
        with: contributes({ capabilities: [CLI_CARD], tools: { perCard: "acme-cli" } }, SERVER),
        adds: ["tools-acme-cli", 'gives the agent MCP tools, one server for each "acme-cli" card'],
    },
];

// Every power key template the authoring schema carries, wherever it sits: the serializer visits every node.
const PowerNode = z.object({ power: z.object({ key: z.string() }) });
const declaredPowers = (): Set<string> => {
    const keys = new Set<string>();
    JSON.stringify(manifestJsonSchema(), (_key, node) => {
        const declared = PowerNode.safeParse(node);
        if (declared.success) {
            keys.add(declared.data.power.key);
        }
        return node;
    });
    return keys;
};

describe("powersOf", () => {
    test("a manifest declaring nothing consequential folds to no powers", () => {
        expect([...powersOf(manifest({}))]).toEqual([]);
    });

    test("every power the schema declares has a row below, and every row names a declared power", () => {
        expect([...declaredPowers()].toSorted()).toEqual([...new Set(ROWS.map((row) => row.power))].toSorted());
    });

    test.each(ROWS.map((row) => [row.adds[0], row] as const))("%s counts", (_key, row) => {
        const before = powersOf(manifest(row.without));
        const after = powersOf(manifest(row.with));
        expect([...after].filter(([key]) => !before.has(key))).toEqual([[...row.adds]]);
        expect([...before].filter(([key]) => !after.has(key))).toEqual([]);
    });
});

// (2026-11-28) Signing as the sandbox is a power of its own: an update that starts declaring it asks again, naming it.
test("an update that declares permissions.identity sign asks for it as a new power", () => {
    const before = manifest(SERVER);
    const after = manifest({ ...SERVER, permissions: { identity: ["sign"] } });
    expect(diffPowers(before, after)).toEqual({
        added: ["its backend signs records as this sandbox, which anyone can verify with the sandbox's public key"],
        removed: [],
        unchanged: ["runs a backend bundle inside the daemon's extension host"],
    });
    expect(diffPowers(after, after).added).toEqual([]);
});

// (2026-12-14) Starting agent runs spends the owner's subscriptions, which "calls the daemon route POST /agent" never said:
// that one route reads as what it does, under the key every approval of it is pinned to, and every other route keeps
// the route sentence.
describe("the agent-runs power", () => {
    test("POST /agent reads as starting runs on the owner's models, under the route's own key", () => {
        const powers = powersOf(manifest({ ...SERVER, permissions: { daemon: ["POST /agent", "GET /workspace/tree"] } }));
        expect(powers.get("daemon:POST /agent")).toBe("starts agent runs on your models and subscriptions");
        expect(powers.get("daemon:GET /workspace/tree")).toBe("its backend calls the daemon route GET /workspace/tree");
        expect(AGENT_RUNS_POWER.key).toBe("daemon:POST /agent");
    });

    test("an approval kept with the old sentence reads in today's words, and any other sentence as kept", () => {
        expect(powerSentenceNow("daemon:POST /agent", "its backend calls the daemon route POST /agent")).toBe(AGENT_RUNS_POWER.sentence);
        expect(powerSentenceNow("daemon:GET /secrets", "its backend calls the daemon route GET /secrets")).toBe(
            "its backend calls the daemon route GET /secrets",
        );
    });
});

test("a route power reads back as its route, any other power as none", () => {
    const powers = powersOf(
        manifest({ permissions: { sandbox: ["GET /ci/runs"], daemon: ["DELETE /system/devices/*/stacks/*", "POST /agent"] } }),
    );
    expect(routeOfPower(powers.get("sandbox:GET /ci/runs") ?? "")).toEqual({ half: "sandbox", method: "GET", path: "/ci/runs" });
    expect(routeOfPower(powers.get("daemon:DELETE /system/devices/*/stacks/*") ?? "")).toEqual({
        half: "daemon",
        method: "DELETE",
        path: "/system/devices/*/stacks/*",
    });
    expect(routeOfPower(powers.get("daemon:POST /agent") ?? "")).toBeUndefined();
    expect(routeOfPower("runs a UI bundle in your browser")).toBeUndefined();
});
