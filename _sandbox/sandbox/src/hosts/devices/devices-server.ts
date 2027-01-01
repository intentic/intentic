import { z } from "zod";
import { MCP_PROTOCOL_VERSION, type McpTool, textResult } from "@intentic/sandbox-contract/peer-mcp-server";
import type { MountCall, RpcEndpoint } from "../../agent/tools/turn-mounts.routes.js";
import type { RpcMessage } from "../../agent/tools/turn-mounts.js";
import { isJsonObject } from "@intentic/sandbox-contract/documents";
import { errorMessage } from "@intentic/base/errors";
import { opt } from "../../opt.js";
import type { HostSummary } from "@intentic/sandbox-contract/schemas/hosts";
import type { Services } from "../../composition.js";
import { hostSummaries } from "../host-peer.js";
import { usageDevices, usageTool, usageToolDeps } from "../os-usage/usage-tool.js";

// EVERY CONNECTED COMPUTER BEHIND ONE MCP SERVER. A turn granted several devices used to mount each as a server of its
// own (`mcp__rog__run_command`, `mcp__omen__run_command`, …), every one listing the same ~46 tools: about 11k tokens of
// identical schemas per device before the user typed anything, four copies with four computers connected (2026-11-16).
// Now the turn mounts one `devices` server, and each tool takes a required `device` naming the card it acts on. Routing
// is all that moved: the call, stripped of `device`, goes through the per-card bridge exactly as a call to that card's
// own server did (hosts/host-peer.ts's mcp: the environment crossing, the call gate, approval cards, the destructive
// switch, the seal and the device's own audit trail), so every refusal and error reads as it did.

// (2026-12-28) A few tools the daemon answers itself, from what it keeps about a computer (policy/devices/device-tools.ts
// DAEMON_DEVICE_TOOLS): listed and answered with every computer off, which is when they are asked.

// The argument every devices tool takes, naming the computer by its card id.
const DEVICE_ARGUMENT = "device";
// What a tool's own `device` is called here (a USB drive's /dev/sdb1, "touchpad"): two arguments of one name left a schema
// that requires `device` twice, which the model's API refuses, and os_drive_* and os_pointer_set were in no turn (2026-12-27).
const OWN_DEVICE_ARGUMENT = "target";

// Agents reach for Bash's `timeout` on run_command, whose deadline is `timeoutMs` (2026-11-16): taken as the same
// milliseconds here, so a device agent of any version reads it.
const TIMEOUT_ALIASED = new Set(["run_command"]);

// A tool the daemon answers for a computer, called with its card.
interface OwnTool {
    readonly tool: McpTool<string>;
    // Which of the granted cards it may have something to say of; on none, it is not listed.
    readonly on: (ids: readonly string[]) => Promise<readonly string[]>;
}

export interface DevicesTarget {
    readonly kind: "devices";
    readonly ids: readonly string[];
}

export interface DevicesDeps {
    // One card's own bridge: what a per-card server answered before.
    readonly device: (
        target: { readonly kind: "device"; readonly id: string },
        message: RpcMessage,
        call: MountCall,
    ) => Promise<RpcMessage | undefined>;
    // The granted cards with any side holding a socket now, for an error that names where a call could go.
    readonly connected: (ids: readonly string[]) => Promise<readonly string[]>;
    // One line per granted card (its OS and environments), said once in the server's instructions.
    readonly describe: (ids: readonly string[]) => Promise<readonly string[]>;
    // The tools/list answer the card's bridge last heard from it, which the bridge itself answers with while it is offline.
    readonly remembered: (id: string) => RpcMessage | undefined;
    // A card whose own listing did not come in time or failed, why, and whether it was listed from memory: for the log.
    readonly unlisted: (id: string, reason: string) => void;
    readonly own?: readonly OwnTool[];
}

// HOW LONG ONE COMPUTER'S TOOL LIST IS WAITED ON (2026-12-09). The server's tools/list waited for every granted card's
// own, so one computer that held its socket but had stopped answering held the whole list: at 22:55 rog went quiet, the
// merged list answered only when rog's heartbeat dropped it 50 s later, about 20 s after Claude Code had given up on it.
// plate-ryzc's turn read "connected, but listing their tools failed: devices" and had no device tool on any computer for
// the rest of the turn. A well computer lists in about 100 ms. One that has not answered in this long is listed from
// what it said last, as its bridge answers for an offline one, and its own answer, when it comes, is remembered for the
// next listing (peers/peer-routes.ts forwarded).
const DEVICE_LISTING_MS = 5_000;

const ListedTool = z.looseObject({
    name: z.string(),
    description: z.string().optional(),
    inputSchema: z.looseObject({ properties: z.record(z.string(), z.unknown()).optional(), required: z.array(z.string()).optional() }).optional(),
});
type ListedTool = z.infer<typeof ListedTool>;
const Listing = z.looseObject({ tools: z.array(z.unknown()) });
const CallParams = z.looseObject({ name: z.string(), arguments: z.record(z.string(), z.unknown()).optional() });

const errorResult = (message: RpcMessage, text: string): RpcMessage | undefined =>
    message.id === undefined ? undefined : { jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text }], isError: true } };

const listOf = (ids: readonly string[]): string => (ids.length === 0 ? "none" : ids.map((id) => `"${id}"`).join(", "));

// One tool as the devices server lists it: its own schema with `device` first and required. The enum says what `device`
// takes; a description rides only on a tool some computers lack, since 46 copies of one sentence cost ~1k tokens.
const withDevice = (tool: ListedTool, ids: readonly string[], on: readonly string[]): ListedTool => {
    const schema = tool.inputSchema ?? {};
    const device = { type: "string", enum: [...ids], ...opt("description", on.length < ids.length ? `Only on ${on.join(", ")}.` : undefined) };
    const aliased = TIMEOUT_ALIASED.has(tool.name) && schema.properties?.["timeoutMs"] !== undefined;
    const timeout = { type: "integer", exclusiveMinimum: 0, description: "Same as timeoutMs, in milliseconds." };
    const { [DEVICE_ARGUMENT]: ownDevice, ...others } = schema.properties ?? {};
    const properties = {
        [DEVICE_ARGUMENT]: device,
        ...opt(OWN_DEVICE_ARGUMENT, ownDevice),
        ...others,
        ...opt("timeout", aliased ? timeout : undefined),
    };
    const required = (schema.required ?? []).map((name) => (name === DEVICE_ARGUMENT ? OWN_DEVICE_ARGUMENT : name));
    return { ...tool, inputSchema: { type: "object", ...schema, properties, required: [DEVICE_ARGUMENT, ...required] } };
};

// The union of what each device lists, first listing first; a tool only some devices have says which.
const mergedListing = (listings: readonly { readonly id: string; readonly tools: readonly ListedTool[] }[], ids: readonly string[]): ListedTool[] => {
    const order: string[] = [];
    const first = new Map<string, ListedTool>();
    const holders = new Map<string, string[]>();
    for (const { id, tools } of listings) {
        for (const tool of tools) {
            let list = holders.get(tool.name);
            if (list === undefined) {
                first.set(tool.name, tool);
                order.push(tool.name);
                list = [];
                holders.set(tool.name, list);
            }
            list.push(id);
        }
    }
    const listed = listings.map((listing) => listing.id);
    return order.flatMap((name) => {
        const tool = first.get(name);
        const on = holders.get(name) ?? [];
        return tool === undefined ? [] : [withDevice(tool, ids, on.length === listed.length ? ids : on)];
    });
};

// Memoized by the listing's `result` object reference, which PeerHub.knownTools keeps stable until tools change.
const parsedToolsCache = new WeakMap<object, ListedTool[] | null>();
const ownDeviceToolsCache = new WeakMap<object, ReadonlySet<string>>();

// A tools/list answer's tools, a malformed one dropped; undefined for anything that is not a listing.
const toolsOf = (answer: RpcMessage | undefined): ListedTool[] | undefined => {
    const raw = answer?.result;
    if (!isJsonObject(raw)) {
        return undefined;
    }
    const cached = parsedToolsCache.get(raw);
    if (cached !== undefined) {
        return cached ?? undefined;
    }
    const listing = Listing.safeParse(raw);
    const parsed = listing.success ? listing.data.tools.flatMap((entry) => ListedTool.safeParse(entry).data ?? []) : null;
    parsedToolsCache.set(raw, parsed);
    return parsed ?? undefined;
};

const ownDeviceNamesOf = (answer: RpcMessage | undefined): ReadonlySet<string> | undefined => {
    const raw = answer?.result;
    if (!isJsonObject(raw)) {
        return undefined;
    }
    const cached = ownDeviceToolsCache.get(raw);
    if (cached !== undefined) {
        return cached;
    }
    const tools = toolsOf(answer);
    if (tools === undefined) {
        return undefined;
    }
    const names = new Set<string>();
    for (const tool of tools) {
        if (tool.inputSchema?.properties?.[DEVICE_ARGUMENT] !== undefined) {
            names.add(tool.name);
        }
    }
    ownDeviceToolsCache.set(raw, names);
    return names;
};

// One card's listing: its own answer within `waitMs`, else what its bridge remembers it listing, else none. `failure` is
// what the card said instead, or that it said nothing in time, for when no card lists anything.
interface CardListing {
    readonly id: string;
    readonly tools: readonly ListedTool[] | undefined;
    readonly failure: RpcMessage | undefined;
}

type Settled = { readonly answer: RpcMessage | undefined } | { readonly threw: string } | { readonly late: true };

// Why a card's own answer was not used, for the log and for the error said when nothing lists.
const reasonOf = (settled: Settled, waitMs: number): string => {
    if ("late" in settled) {
        return `no answer within ${waitMs} ms`;
    }
    if ("threw" in settled) {
        return `its bridge threw: ${settled.threw}`;
    }
    return `it answered something other than a listing: ${JSON.stringify(settled.answer?.error ?? settled.answer ?? null)}`;
};

const cardListing = async (deps: DevicesDeps, id: string, message: RpcMessage, call: MountCall, waitMs: number): Promise<CardListing> => {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<Settled>((resolve) => {
        timer = setTimeout(() => resolve({ late: true }), waitMs);
    });
    // Settled into a value first, so a bridge that throws, at once or after the deadline, rejects nothing left unwatched.
    const asked = (async () => await deps.device({ kind: "device", id }, { jsonrpc: "2.0", id: message.id ?? 0, method: "tools/list" }, call))().then(
        (answer): Settled => ({ answer }),
        (error: Error): Settled => ({ threw: errorMessage(error) }),
    );
    const settled = await Promise.race([asked, late]).finally(() => clearTimeout(timer));
    const own = "answer" in settled ? toolsOf(settled.answer) : undefined;
    if (own !== undefined) {
        return { id, tools: own, failure: undefined };
    }
    const reason = reasonOf(settled, waitMs);
    const remembered = toolsOf(deps.remembered(id));
    deps.unlisted(id, `${reason}; ${remembered === undefined ? "left out of the listing" : "listed from what it said last"}`);
    const said = "answer" in settled ? settled.answer : undefined;
    const failure: RpcMessage = said ?? {
        jsonrpc: "2.0",
        id: message.id ?? null,
        error: { code: -32000, message: `"${id}" did not list its tools: ${reason}.` },
    };
    return { id, tools: remembered, failure };
};

// The daemon's own tools, each for the computers it may have something to say of.
const ownListing = async (deps: DevicesDeps, ids: readonly string[]): Promise<ListedTool[]> => {
    const listed = await Promise.all(
        (deps.own ?? []).map(async ({ tool: { name, description, inputSchema, annotations }, on }) => {
            // history that cannot be read costs this one tool, never the computers' own
            const cards = await on(ids).catch(() => []);
            return cards.length === 0 ? [] : [withDevice(ListedTool.parse({ name, description, inputSchema, annotations }), ids, cards)];
        }),
    );
    return listed.flat();
};

const listTools = async (deps: DevicesDeps, ids: readonly string[], message: RpcMessage, call: MountCall, waitMs: number): Promise<RpcMessage> => {
    const [cards, own] = await Promise.all([
        Promise.all(ids.map(async (id) => await cardListing(deps, id, message, call, waitMs))),
        ownListing(deps, ids),
    ]);
    const listings = cards.flatMap(({ id, tools }) => (tools === undefined ? [] : [{ id, tools }]));
    if (listings.length === 0 && own.length === 0) {
        // Nothing listed at all, nor remembered: the first bridge's own error says why, as one device's server did.
        return cards[0]?.failure ?? { jsonrpc: "2.0", id: message.id ?? null, result: { tools: [] } };
    }
    return { jsonrpc: "2.0", id: message.id ?? null, result: { tools: [...mergedListing(listings, ids), ...own] } };
};

// (2026-11-17, the shinobi-society audit) Agents moved tarballs and binaries with `docker cp` through run_command, which
// only works where this sandbox's container runs on that computer: the copy command is said where every device turn reads.
const instructionsOf = (lines: readonly string[]): string =>
    `The owner's connected computers, one server for all of them: every tool takes \`${DEVICE_ARGUMENT}\`, the computer it acts on. ` +
    `Call describe once on a computer before your first command there. A file or a folder moves between this sandbox and a computer, ` +
    `either way, with \`devices copy <from> <to>\` in your shell, one side written <device>:<path>: its bytes never pass through you, ` +
    `and it is never docker cp through run_command. A build, a test or a GPU run of this checkout on a computer is \`devices exec <device> -- <command>\`: ` +
    `a mirror of the checkout kept there by content hash, the output streamed back, results brought home with --fetch.\n${lines.map((line) => `- ${line}`).join("\n")}`;

// Whether any card lists this tool with a `device` of its own, which only the listing it last sent says.
const hasOwnDevice = (deps: DevicesDeps, ids: readonly string[], name: string): boolean =>
    ids.some((id) => ownDeviceNamesOf(deps.remembered(id))?.has(name) === true);

// The call as the named card's bridge reads it: `device` taken out and the tool's own put back under that name, and
// run_command's `timeout` read as timeoutMs.
const forwardedCall = (message: RpcMessage, params: z.infer<typeof CallParams>, ownDevice: boolean): RpcMessage => {
    const { [DEVICE_ARGUMENT]: _named, ...given } = params.arguments ?? {};
    const { [OWN_DEVICE_ARGUMENT]: own, ...others } = given;
    const rest = ownDevice && own !== undefined ? { ...others, [DEVICE_ARGUMENT]: own } : given;
    const { timeout, ...kept } = rest;
    const args =
        TIMEOUT_ALIASED.has(params.name) && timeout !== undefined && kept["timeoutMs"] === undefined ? { ...kept, timeoutMs: timeout } : rest;
    return { ...message, params: { ...params, arguments: args } };
};

const callTool = async (deps: DevicesDeps, ids: readonly string[], message: RpcMessage, call: MountCall): Promise<RpcMessage | undefined> => {
    const params = CallParams.safeParse(message.params);
    if (!params.success) {
        return message.id === undefined
            ? undefined
            : { jsonrpc: "2.0", id: message.id, error: { code: -32602, message: "tools/call needs a tool name" } };
    }
    const named = z.string().safeParse(params.data.arguments?.[DEVICE_ARGUMENT]);
    // Card ids are lower-case slugs; a model's "ROG" means rog.
    const id = named.success ? ids.find((candidate) => candidate.toLowerCase() === named.data.toLowerCase()) : undefined;
    if (id === undefined) {
        const connected = await deps.connected(ids);
        const said = named.success
            ? `No connected computer is named "${named.data}".`
            : `${params.data.name} needs \`${DEVICE_ARGUMENT}\`: which computer to act on.`;
        return errorResult(
            message,
            `${said} Connected now: ${listOf(connected)}${connected.length < ids.length ? `; granted to this turn: ${listOf(ids)}` : ""}.`,
        );
    }
    const own = deps.own?.find(({ tool }) => tool.name === params.data.name);
    if (own !== undefined) {
        const { [DEVICE_ARGUMENT]: _named, ...args } = params.data.arguments ?? {};
        // A file it cannot read is this call's failure, said as one.
        const result = await own.tool.call(args, id).catch((error: unknown) => textResult(errorMessage(error), true));
        return message.id === undefined ? undefined : { jsonrpc: "2.0", id: message.id, result };
    }
    const ownDevice = params.data.arguments?.[OWN_DEVICE_ARGUMENT] !== undefined && hasOwnDevice(deps, ids, params.data.name);
    const answer = await deps.device({ kind: "device", id }, forwardedCall(message, params.data, ownDevice), call);
    if (answer?.error === undefined) {
        return answer;
    }
    // A transport error (the computer asleep, gone quiet mid-call) reads with where else a call could go.
    const connected = await deps.connected(ids);
    const others = connected.filter((other) => other !== id);
    const error = z.looseObject({ message: z.string() }).safeParse(answer.error);
    return error.success && others.length > 0
        ? { ...answer, error: { ...error.data, message: `${error.data.message} Connected now: ${listOf(others)}.` } }
        : answer;
};

/** The devices server's endpoint: answers the handshake itself, merges the cards' tool lists, routes each call by `device`. */
export const createDevicesEndpoint =
    (deps: DevicesDeps, listingMs = DEVICE_LISTING_MS): RpcEndpoint<DevicesTarget> =>
    async (target, message, call) => {
        switch (message.method) {
            case "initialize":
                return {
                    jsonrpc: "2.0",
                    id: message.id ?? null,
                    result: {
                        protocolVersion: MCP_PROTOCOL_VERSION,
                        capabilities: { tools: {} },
                        serverInfo: { name: "intentic-devices", version: "1" },
                        instructions: instructionsOf(await deps.describe(target.ids)),
                    },
                };
            case "tools/list":
                return await listTools(deps, target.ids, message, call, listingMs);
            case "tools/call":
                return await callTool(deps, target.ids, message, call);
            case "ping":
                return { jsonrpc: "2.0", id: message.id ?? null, result: {} };
            default:
                // Notifications (initialized, cancelled) expect no answer; anything else is not a method this server has.
                return message.id === undefined
                    ? undefined
                    : { jsonrpc: "2.0", id: message.id, error: { code: -32601, message: `no method ${message.method ?? ""}` } };
        }
    };

// A summary's line in the server's instructions: `rog: Windows, environments native, wsl:archlinux (offline)`.
const summaryLine = (summary: HostSummary): string => {
    const sides = summary.environments.map((environment) => `${environment.key}${environment.online ? "" : " (offline)"}`);
    return `${summary.id}: ${summary.facts?.os ?? summary.platform}, environments ${sides.join(", ")}`;
};

const ownTools = (services: Services): readonly OwnTool[] => {
    const usage = usageToolDeps(services);
    return [{ tool: usageTool(usage), on: (ids) => usageDevices(usage, ids) }];
};

/** The devices server's reach into the hosts door, read off the summaries every screen reads. */
export const hostDevicesDeps = (services: Services, device: DevicesDeps["device"]): DevicesDeps => ({
    device,
    own: ownTools(services),
    // A card's key is its Windows side, the connection a tools/list always goes to (host-call-route.ts reroutes calls only).
    remembered: (id) => {
        const known = services.hostHub.knownTools(id);
        return known === undefined ? undefined : { jsonrpc: "2.0", result: known };
    },
    unlisted: (id, reason) => services.logger.info({ id, reason }, "devices: a computer's own tool list did not come in time or failed"),
    connected: async (ids) =>
        (await hostSummaries(services))
            .filter((summary) => ids.includes(summary.id) && summary.environments.some((side) => side.online))
            .map((summary) => summary.id),
    describe: async (ids) => {
        const summaries = await hostSummaries(services);
        return ids.map((id) => {
            const summary = summaries.find((candidate) => candidate.id === id);
            return summary === undefined ? `${id}: not connected yet` : summaryLine(summary);
        });
    },
});
