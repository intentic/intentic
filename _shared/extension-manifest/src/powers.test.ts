import { z } from "zod";
import { manifestJsonSchema } from "./json-schema.js";
import { AGENT_RUNS_POWER, ExtensionManifestSchema } from "./manifest.js";
import { diffPowers, powerSentenceNow, powersOf, routeOfPower } from "./powers-diff.js";

// The powers a manifest folds to are the owner's approval (a workspace extension's digest is taken over their keys), so
// one the fold silently drops is a power granted without being asked for. The manifest below sets every field the schema
// declares a power on, read off the published authoring schema, where each field's `.meta({ power })` lands, rather than
// off the walker under test: a new power with nothing here fails, and so does a zod change that hides a field from the
// walker (a union's internals, a wrapper it does not see through).

type Fields = Omit<z.input<typeof ExtensionManifestSchema>, "publisher" | "name" | "version" | "engines">;
const parsed = (fields: Fields) => ExtensionManifestSchema.parse({ publisher: "acme", name: "demo", version: "1.0.0", engines: { intentic: "^1.0.0" }, ...fields });

const catalog = { name: "Acme", description: "One line.", category: "code" };
const LISTENER = {
    provider: "acme",
    events: [{ type: "message", label: "A message" }],
    automation: { label: "Acme", channel: { label: "Channel", placeholder: "#general" }, starterPrompt: "Answer it." },
};
const EVERYTHING = {
    entry: "dist/extension.js",
    server: "dist/server.js",
    permissions: {
        sandbox: ["POST /panels/*/start"],
        daemon: ["GET /workspace/tree", "POST /agent"],
        events: ["run", "activity", "ci", "devices"],
        work: true,
        exec: ["command", "toolchain"],
        fires: ["sweep"],
        turn: ["browser", "owner-browser", "jobs"],
        identity: ["sign"],
    },
    contributes: {
        views: [{ id: "board", label: "Board", surface: "rail", badge: true }],
        // path-literals: content, the extension manifest fixture declares a contributed file path.
        files: [{ path: ".intentic/config/acme.json", invalidates: ["acme"] }],
        notes: { folder: "handbook" },
        viewers: [{ id: "office", extensions: ["docx", "xlsx"], fetch: "blob", edit: true }],
        documents: [{ id: "readmes", label: "Readmes" }],
        sideViews: [{ id: "run", label: "CI run", links: true }],
        commands: [{ command: "acme.run", title: "Run", keybinding: "Ctrl+Shift+K", mac: "Mod+Alt+K" }],
        settings: [{ key: "token", type: "string", title: "Token", env: "ACME_TOKEN" }],
        processes: [{ name: "worker", command: "node worker.js", autoStart: true }],
        agent: {},
        environment: { fragment: "environment/Dockerfile" },
        bin: "bin",
        capabilities: [
            { id: "cli", kind: "cli", catalog, fields: [{ key: "token", label: "Token", secret: true }], env: { ACME_TOKEN: "${token}" }, skill: "SKILL.md", mcp: "mcp" },
            { id: "web", kind: "browser", catalog, fields: [], loginUrl: "https://acme.test/login", skill: "SKILL.md" },
            { id: "os", kind: "device", catalog, fields: [], skill: "SKILL.md" },
            { id: "ext", kind: "webext", catalog, fields: [], skill: "SKILL.md" },
            { id: "phone", kind: "phone", catalog, fields: [], skill: "SKILL.md" },
            { id: "agent", kind: "agent", catalog, fields: [] },
        ],
        listener: { ...LISTENER, strangers: "visitor" },
        publicRoutes: [{ path: "hook", methods: ["POST"], wakes: true }],
        tools: { perCard: "cli" },
        watchKinds: [{ id: "pypi", label: "PyPI", description: "A version.", sentence: "PyPI {package}", fields: [{ key: "package", label: "Package" }] }],
        appSources: { label: "Windows apps", files: [".exe"] },
    },
} satisfies Fields;

// Every power key template the authoring schema carries, wherever it sits: the serializer visits every node.
const PowerNode = z.object({ power: z.object({ key: z.string() }) });
const declaredPowers = (): string[] => {
    const keys = new Set<string>();
    JSON.stringify(manifestJsonSchema(), (_key, node) => {
        const declared = PowerNode.safeParse(node);
        if (declared.success) {
            keys.add(declared.data.power.key);
        }
        return node;
    });
    return [...keys];
};

test("a manifest that sets every field folds to every power the schema declares", () => {
    const powers = powersOf(parsed(EVERYTHING));
    expect([...powers.keys()].toSorted()).toEqual(
        [
            "entry", "server", "sandbox:POST /panels/*/start", "daemon:GET /workspace/tree", "daemon:POST /agent",
            "events:run", "events:activity", "events:ci", "events:devices", "work", "exec:command", "exec:toolchain", "fires:sweep",
            "turn:browser", "turn:owner-browser", "turn:jobs", "identity:sign",
            "view:board", "view-badge:board", "files:.intentic/config/acme.json", "notes:handbook", "viewer:office", "document:readmes",
            "side-view:run", "side-view-links:run", "command:acme.run", "keybinding:acme.run", "keybinding-mac:acme.run", "setting-env:token",
            "process:worker", "agent", "environment", "bin", "capability:cli", "capability:web", "capability:os", "capability:ext", "capability:phone", "capability:agent",
            "capability-tools:cli", "listener:acme", "listener-strangers:acme", "public:hook", "wakes:hook", "tools-cli", "watch-kind:pypi", "app-source",
        ].toSorted(),
    );
    const held = [...powers.keys()];
    const heads = declaredPowers().map((template) => template.split("${")[0] ?? "");
    expect(heads.filter((head) => !held.some((key) => key.startsWith(head)))).toEqual([]);
    // A template's three forms: a value, a joined list, a choice by what is set.
    expect(powers.get("viewer:office")).toBe("opens and edits .docx, .xlsx files (blob)");
    expect(powers.get("process:worker")).toBe('a background process "worker" (starts on boot)');
});

test("what is switched off or empty is no power", () => {
    const off: Fields = {
        permissions: { sandbox: [], daemon: [], events: [], work: false, exec: [], fires: [], turn: [], identity: [] },
        contributes: { views: [], commands: [], settings: [{ key: "token", type: "string", title: "Token" }] },
    };
    expect([...powersOf(parsed(off))]).toEqual([]);
    expect([...powersOf(parsed({ contributes: { listener: LISTENER, sideViews: [{ id: "run", label: "CI run", links: false }] } })).keys()]).toEqual(["side-view:run", "listener:acme"]);
});

test("an update asks for the powers it adds, under the words they have now", () => {
    const before = parsed({ server: "dist/server.js" });
    const after = parsed({ server: "dist/server.js", permissions: { daemon: ["POST /agent"] } });
    // Starting agent runs spends the owner's subscriptions, which "calls the daemon route POST /agent" never said.
    expect(diffPowers(before, after)).toEqual({ added: [AGENT_RUNS_POWER.sentence], removed: [], unchanged: ["runs a backend bundle inside the daemon's extension host"] });
    expect(diffPowers(after, before).removed).toEqual([AGENT_RUNS_POWER.sentence]);
    // An approval pinned under the old sentence reads in today's; any other as it was kept.
    expect(powerSentenceNow("daemon:POST /agent", "its backend calls the daemon route POST /agent")).toBe(AGENT_RUNS_POWER.sentence);
    expect(powerSentenceNow("daemon:GET /secrets", "as it was kept")).toBe("as it was kept");
});

test("a route power reads back as its route, any other power as none", () => {
    const powers = powersOf(parsed({ permissions: { sandbox: ["GET /ci/runs"], daemon: ["DELETE /system/devices/*/stacks/*", "POST /agent"] } }));
    expect([...powers.values()].map(routeOfPower)).toEqual([
        { half: "sandbox", method: "GET", path: "/ci/runs" },
        { half: "daemon", method: "DELETE", path: "/system/devices/*/stacks/*" },
        undefined,
    ]);
});
