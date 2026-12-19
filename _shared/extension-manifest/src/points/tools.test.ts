import { ExtensionManifestSchema } from "../manifest.js";
import { toolServersOf } from "../tool-servers.js";

// (2026-12-01) What a card-less tool server needs a turn to hold before the daemon mounts it: a browser its tools may
// drive, or a card of the extension's own kinds; and the reading the daemon mounts by.

const CARD = {
    id: "probe",
    kind: "cli",
    catalog: { name: "Probe", icon: "plug", description: "A probe.", category: "business" },
    fields: [{ key: "token", label: "Token", secret: true }],
    env: { PROBE_TOKEN: "${token}" },
    skill: "SKILL.md",
};

const manifestWith = (fields: object) => ({ publisher: "acme", name: "kit", version: "1.0.0", engines: { intentic: "^2.56.0" }, server: "server.js", ...fields });

const messages = (manifest: object): string[] => ExtensionManifestSchema.safeParse(manifest).error?.issues.map((issue) => issue.message) ?? [];

test("a server needs a browser its permissions.turn declares, or one of the extension's own cli cards", () => {
    const browsers = manifestWith({ permissions: { turn: ["browser", "owner-browser"] }, contributes: { tools: { needs: ["browser", "owner-browser"] } } });
    expect(messages(browsers)).toEqual([]);
    expect(messages(manifestWith({ contributes: { capabilities: [CARD], tools: { needs: ["probe"] } } }))).toEqual([]);
    expect(messages(manifestWith({ permissions: { turn: ["browser"] }, contributes: { tools: { needs: ["browser", "owner-browser"] } } }))).toEqual([
        'tools.needs names "owner-browser", which permissions.turn must declare for the tools to use it',
    ]);
    expect(messages(manifestWith({ contributes: { tools: { needs: ["github"] } } }))).toEqual([
        'tools.needs entry "github" is neither browser, owner-browser nor one of this extension\'s cli cards',
    ]);
    expect(messages(manifestWith({ contributes: { tools: { needs: [] } } }))).toHaveLength(1);
});

test("a per-card server needs nothing more than its card", () => {
    expect(messages(manifestWith({ contributes: { capabilities: [CARD], tools: { perCard: "probe", needs: ["probe"] } } }))).toEqual([
        "tools.needs is for a server with no card: a perCard server mounts only with its card already",
    ]);
});

test("the server reading carries what it needs, and nothing where it names none", () => {
    const parsed = ExtensionManifestSchema.parse(manifestWith({ contributes: { capabilities: [CARD], tools: { needs: ["probe"] } } }));
    expect(toolServersOf(parsed)).toEqual([{ needs: ["probe"], serve: { by: "host" } }]);
    expect(toolServersOf(ExtensionManifestSchema.parse(manifestWith({ contributes: { tools: {} } })))).toEqual([{ serve: { by: "host" } }]);
});

test("a server whose findings join the inbox says which tools list and brief them, and has no card", () => {
    const parsed = ExtensionManifestSchema.parse(manifestWith({ contributes: { tools: { inbox: { list: "items", brief: "item_brief" } } } }));
    expect(toolServersOf(parsed)).toEqual([{ inbox: { list: "items", brief: "item_brief" }, serve: { by: "host" } }]);
    expect(toolServersOf(ExtensionManifestSchema.parse(manifestWith({ contributes: { tools: { inbox: { list: "main_failures" } } } })))).toEqual([
        { inbox: { list: "main_failures" }, serve: { by: "host" } },
    ]);
    expect(messages(manifestWith({ contributes: { capabilities: [CARD], tools: { perCard: "probe", inbox: { list: "items" } } } }))).toEqual([
        "tools.inbox is for a server with no card: the inbox joins an extension's findings, not a card's",
    ]);
    expect(messages(manifestWith({ contributes: { tools: { inbox: { list: "no spaces" } } } }))).toHaveLength(1);
});
