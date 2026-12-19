import type { ExtensionManifest } from "./manifest.js";

// Every MCP server one manifest serves the agent, whichever way it declares it: `contributes.tools`, or a cli card's
// `mcp` (the alias kept one release, points/capabilities.ts). One reading, so the daemon's mounts, the /x refusal and
// the effects a card discloses cannot disagree about what a manifest serves.

export type ToolServe =
    // The host serves what the backend's `api.tools.serve` returns; nothing in the namespace answers MCP itself.
    | { readonly by: "host" }
    // The backend answers Streamable HTTP itself, at this path in its /x namespace.
    | { readonly by: "backend"; readonly path: string }
    // A declared process answers it on its port, at this path.
    | { readonly by: "process"; readonly process: string; readonly path: string };

export interface ToolServer {
    // The cli card kind whose every granted card gets a server named by the card's id; absent, one server for the
    // extension named by its `name`.
    readonly perCard?: string;
    // What a turn must hold, any one of, for a server with no card to mount into it (`contributes.tools.needs`):
    // `browser`, `owner-browser`, or one of the extension's own cli card ids. Absent mounts it into every turn.
    readonly needs?: readonly string[];
    // What its tools are for, where most turns never call them (`contributes.tools.onDemand`): a Claude Code turn lists
    // them only once their loader is called.
    readonly onDemand?: string;
    // (2.81.0) The tools that list and brief this extension's findings (`contributes.tools.inbox`): the server mounts as
    // part of the one `inbox` server instead of under its own name.
    readonly inbox?: { readonly list: string; readonly brief?: string };
    readonly serve: ToolServe;
}

// One server as it is put together, a field at a time.
type ToolServerDraft = { -readonly [K in keyof ToolServer]: ToolServer[K] };

type ToolsPoint = NonNullable<NonNullable<ExtensionManifest["contributes"]>["tools"]>;

// The server `contributes.tools` declares, apart from any a card of the extension's own serves.
const declaredServerOf = (tools: ToolsPoint): ToolServer => {
    const serve: ToolServe =
        tools.process !== undefined
            ? { by: "process", process: tools.process, path: tools.path ?? "" }
            : tools.path !== undefined
              ? { by: "backend", path: tools.path }
              : { by: "host" };
    const server: ToolServerDraft = { serve };
    if (tools.perCard !== undefined) {
        server.perCard = tools.perCard;
    }
    if (tools.needs !== undefined) {
        server.needs = tools.needs;
    }
    if (tools.onDemand !== undefined) {
        server.onDemand = tools.onDemand;
    }
    if (tools.inbox !== undefined) {
        server.inbox = tools.inbox.brief === undefined ? { list: tools.inbox.list } : { list: tools.inbox.list, brief: tools.inbox.brief };
    }
    return server;
};

export const toolServersOf = (manifest: ExtensionManifest): ToolServer[] => {
    const tools = manifest.contributes?.tools;
    const servers: ToolServer[] = tools === undefined ? [] : [declaredServerOf(tools)];
    for (const card of manifest.contributes?.capabilities ?? []) {
        // `tools` naming the same card wins: a manifest may keep `mcp` for a host older than `tools`.
        if (card.kind === "cli" && card.mcp !== undefined && tools?.perCard !== card.id) {
            servers.push({ perCard: card.id, serve: { by: "backend", path: card.mcp } });
        }
    }
    return servers;
};

// The server a card of this cli kind gets, if the manifest serves one per card of it.
export const toolServerForCard = (manifest: ExtensionManifest, cardKind: string): ToolServer | undefined =>
    toolServersOf(manifest).find((server) => server.perCard === cardKind);

// The /x paths (relative to the namespace) the backend answers MCP at itself: what /x/* refuses, since only the door
// checks the calling turn's lease.
export const backendToolPathsOf = (manifest: ExtensionManifest): string[] =>
    toolServersOf(manifest).flatMap((server) => (server.serve.by === "backend" ? [server.serve.path] : []));
