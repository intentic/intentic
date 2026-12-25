import { ExtensionManifestSchema } from "../manifest.js";
import { toolServersOf } from "../tool-servers.js";

// What one field of a manifest needs of the others, which no field's own schema can say: a declaration nothing would
// serve, or one that reaches past the extension's own cards, listener or folders, is refused where the manifest is read.

const CARD = {
    id: "probe",
    kind: "cli",
    catalog: { name: "Probe", description: "A probe.", category: "business" },
    fields: [{ key: "token", label: "Token", secret: true }],
    env: { PROBE_TOKEN: "${token}" },
    skill: "SKILL.md",
};
const WATCH = { id: "pypi", label: "PyPI", description: "A version.", sentence: "PyPI {name}", fields: [{ key: "name", label: "Package" }] };
const LISTENER = {
    provider: "crashes",
    events: [{ type: "report", label: "Reports" }],
    automation: { label: "Crashes", channel: { label: "Site", placeholder: "every site" }, starterPrompt: "A crash arrived." },
};
const REPORT = { path: "*/report", methods: ["POST"], automation: true };
const SERVED = { server: "server.js" };
const TOTP = { ...CARD, fields: [...CARD.fields, { key: "seed", label: "Seed", secret: true, totp: true }] };

const parse = (fields: object) => ExtensionManifestSchema.safeParse({ publisher: "acme", name: "kit", version: "1.0.0", engines: { intentic: "^2.56.0" }, ...fields });

test.each<[string, object, readonly RegExp[]]>([
    ["tools with a backend", { ...SERVED, contributes: { tools: {} } }, []],
    ["tools nothing serves", { contributes: { tools: {} } }, [/need a `server` bundle/u]],
    ["tools of a process that is not declared", { contributes: { tools: { process: "gone", path: "mcp" } } }, [/must name a process/u]],
    ["a card's tools nothing serves", { contributes: { capabilities: [{ ...CARD, mcp: "mcp" }] } }, [/only a `server` bundle can answer/u]],
    ["tools for a card it does not have", { ...SERVED, contributes: { tools: { perCard: "github" } } }, [/must name one of this extension's cli cards/u]],
    ["tools needing its own card", { ...SERVED, contributes: { capabilities: [CARD], tools: { needs: ["probe"] } } }, []],
    ["tools needing another extension's card", { ...SERVED, contributes: { tools: { needs: ["github"] } } }, [/"github" is neither browser/u]],
    ["tools needing a browser it declares", { ...SERVED, permissions: { turn: ["browser"] }, contributes: { tools: { needs: ["browser"] } } }, []],
    ["tools needing a browser it does not declare", { ...SERVED, permissions: { turn: ["browser"] }, contributes: { tools: { needs: ["owner-browser"] } } }, [/permissions\.turn must declare/u]],
    ["a per-card server with needs and findings", { ...SERVED, contributes: { capabilities: [CARD], tools: { perCard: "probe", needs: ["probe"], inbox: { list: "items" } } } }, [/tools\.needs is for a server with no card/u, /tools\.inbox is for a server with no card/u]],
    ["watch kinds nothing answers", { contributes: { watchKinds: [WATCH] } }, [/watch kinds need a `server` bundle/u]],
    ["a watch reaching another extension's card", { ...SERVED, contributes: { watchKinds: [{ ...WATCH, capabilities: ["github"] }] } }, [/"github" is not one of this extension's own/u]],
    ["one watch kind twice", { ...SERVED, contributes: { watchKinds: [WATCH, WATCH] } }, [/"pypi" is declared twice/u]],
    ["public routes nothing answers", { contributes: { publicRoutes: [REPORT], listener: LISTENER } }, [/public routes need a `server` bundle/u]],
    ["an automation's route with no listener of its own", { ...SERVED, contributes: { publicRoutes: [REPORT] } }, [/`contributes\.listener`, which it does not declare/u]],
    ["one public route twice", { ...SERVED, contributes: { publicRoutes: [REPORT, REPORT], listener: LISTENER } }, [/paths must be unique/u]],
    ["public routes served and listened for", { ...SERVED, contributes: { publicRoutes: [REPORT], listener: LISTENER } }, []],
    ["notes kept in a folder of the workspace", { contributes: { notes: { folder: "docs/handbook" } } }, []],
    ["notes kept above the workspace", { contributes: { notes: { folder: "docs/../.." } } }, [/./u]],
    ["notes kept at the root", { contributes: { notes: { folder: "/etc" } } }, [/./u]],
    ["notes pointed elsewhere by a setting that is no path", { contributes: { notes: { folder: "docs", setting: "on" }, settings: [{ key: "on", type: "boolean", title: "On" }] } }, [/"on" is not one of this extension's own string settings/u]],
    ["a totp card handing the agent its seed", { contributes: { capabilities: [{ ...TOTP, env: { SEED: "${seed}" } }] } }, [/must not reference the totp field "seed"/u]],
    ["a card's link naming its secret", { contributes: { capabilities: [{ ...CARD, catalog: { ...CARD.catalog, links: [{ label: "Page", url: "https://x.test/${token}" }] } }] } }, [/names the secret field "token"/u]],
])("%s", (_name, fields, refusals) => {
    const messages = parse(fields).error?.issues.map((issue) => issue.message) ?? [];
    expect(messages).toEqual(refusals.map((refusal) => expect.stringMatching(refusal)));
});

test("a manifest's tool servers: its own under what it needs, and one for each card its deprecated `mcp` names", () => {
    const servers = (tools: object | undefined, card: object) => toolServersOf(ExtensionManifestSchema.parse(parse({ ...SERVED, contributes: { capabilities: [card], tools } }).data));
    expect(servers({ needs: ["probe"], inbox: { list: "items" } }, CARD)).toEqual([{ needs: ["probe"], inbox: { list: "items" }, serve: { by: "host" } }]);
    expect(servers(undefined, { ...CARD, mcp: "mcp" })).toEqual([{ perCard: "probe", serve: { by: "backend", path: "mcp" } }]);
    // `tools` naming the same card wins over its alias.
    expect(servers({ perCard: "probe", path: "tools" }, { ...CARD, mcp: "mcp" })).toEqual([{ perCard: "probe", serve: { by: "backend", path: "tools" } }]);
});
