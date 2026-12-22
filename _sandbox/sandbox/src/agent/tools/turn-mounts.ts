import { opt } from "../../opt.js";
import { isPeerKind, type PeerKind } from "@intentic/sandbox-contract/policy/capabilities/capability-kinds";
import { createHash, randomBytes } from "node:crypto";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { rawRoutePath } from "@intentic/sandbox-contract/protocol/raw/raw-routes";
import type { ToolSchemaDialect } from "@intentic/sandbox-contract/protocol/tool-schemas/tool-schema-dialect";
import type { AgentTool } from "./agent-tools.js";

// Every MCP endpoint the daemon hosts for a turn, behind one door (`/mcp/<name>`, turn-mounts.routes.ts): the turn's
// browser routers, the connected machines and browsers it was granted, and its extension cards' endpoints. Each turn
// holds a bearer of its own, minted with its first mount and forgotten when it ends, and its lease names the servers
// that bearer reaches: two turns of one conversation running at once never reach each other's mounts.
// The one exception is a warm session (an ACP agent's), which keeps the MCP config it was opened with across turns: its
// turns share the conversation's bearer, each leasing it what that turn mounted, and between turns it reaches nothing.
// Even then a bearer serves one live turn at a time: a turn that starts while another holds it gets its own.

// Where the door answers, up to and excluding the server name.
export const TURN_MOUNT_BASE = rawRoutePath("ALL /mcp/{mount}").replace("/{mount}", "");

// One JSON-RPC 2.0 message, the only thing the door's own endpoints read or answer.
export interface RpcMessage {
    readonly jsonrpc?: "2.0";
    readonly id?: string | number | null;
    readonly method?: string;
    readonly params?: Record<string, unknown>;
    readonly result?: unknown;
    readonly error?: unknown;
}

// One MCP server living in this daemon for a turn (a browser router, browser/tools/browser-router.ts), by what the door
// and the lease need of it. Structural, so this module imports no subsystem and every runtime can reach it.
export interface InProcessServer {
    // Answers one client message; undefined for a notification. `signal` is the HTTP request's own.
    readonly handle: (message: RpcMessage, signal?: AbortSignal) => Promise<RpcMessage | undefined>;
    readonly close: () => void;
}

// What one mounted name reaches. The door answers for the target, never for the name: a bearer that names a server its
// current lease does not hold is refused, whatever it names.
export type MountTarget =
    // A server living in this daemon (a turn's own browser router, or the sandbox desktop's); closed with the lease
    // that opened it.
    | { readonly kind: "browser"; readonly router: InProcessServer }
    // One of the daemon's own tool servers (watch, subagents, ui, the policy gate…), built for this turn and served
    // through the door so a runtime that cannot hold a live in-process object reaches it over HTTP (sdk-door.ts);
    // closed with the lease like a router.
    | { readonly kind: "daemon"; readonly server: InProcessServer }
    // A connected machine (device card), one of the owner's own browsers (webext card) or phones (phone card), through
    // its peer socket.
    | { readonly kind: "device"; readonly id: string }
    // Every connected machine the turn was granted, behind one server whose tools take `device` (hosts/devices/devices-server.ts).
    | { readonly kind: "devices"; readonly ids: readonly string[] }
    | { readonly kind: "webext"; readonly id: string }
    | { readonly kind: "phone"; readonly id: string }
    // An extension's tools (`contributes.tools`), answered by its backend host from `api.tools.serve`; `card` names the
    // card a per-card server was mounted for, whose settings the door hands over with each message.
    | { readonly kind: "tools"; readonly extension: string; readonly card?: string }
    // (2026-12-19) The one inbox of findings: every enabled extension whose tools say `contributes.tools.inbox`, behind one
    // server whose `findings` calls each one's list tool and whose `brief` calls the named one's (extensions/turn/inbox-mcp.ts).
    | { readonly kind: "inbox"; readonly sources: readonly InboxMountSource[] }
    // An extension's MCP endpoint that speaks Streamable HTTP itself: at `path` in its backend namespace, or on a declared
    // process's port; with a card, at `<path>/<card>`.
    | { readonly kind: "extension"; readonly extension: string; readonly card?: string; readonly path: string; readonly process?: string }
    // A remote MCP server the owner connected (an mcp-kind card): forwarded with the card's credential attached at the
    // door (a pasted token, or a sign-in's access token kept fresh), a call's secret references resolved and its answer
    // masked on the way (capabilities/mcp-oauth/mcp-remote.ts), so the agent never holds the credential.
    | { readonly kind: "remote"; readonly capability: string };

// One extension behind the inbox server: its install id (what its backend is reached by), its `name` (what the model and
// the turn's shell call it), and the tools that list and brief its findings.
export interface InboxMountSource {
    readonly extension: string;
    readonly name: string;
    readonly list: string;
    readonly brief?: string;
}

export interface MountSpec {
    // The MCP server name: what the model sees as `mcp__<name>__…`, and the path segment the door is reached at.
    readonly name: string;
    readonly target: MountTarget;
    // How long a client should wait on one call, where a runtime takes it (a browser's page can take minutes).
    readonly timeoutMs?: number;
}

// One turn's hold: every server it mounts rides the turn's bearer, and release ends the turn's reach (and closes what
// only it held, its browser routers) however the turn ended.
export interface TurnLease {
    readonly open: (mount: MountSpec) => AgentTool;
    readonly release: () => void;
    // The turn's watchdog hold (runtimes/daemon-tools/turn-relay.ts), handed over once the turn's relay exists: the door
    // takes it for every forwarded tools/call, so a call that runs minutes on a peer (a device command, a browser's
    // wait_for) is not read as a silent turn by a loop's inactivity limit.
    readonly holdWith: (hold: TurnHold) => void;
}

// Takes the turn's watchdog hold; the returned release gives it back, once.
export type TurnHold = () => () => void;

// (2026-11-26) What the turn behind a request holds: the capabilities it was granted (its role and the reach of the people
// it is for), and what it mounted, read live, so a lease released since reaches nothing. How an extension tool's call is
// told the turn's grants and reaches its browser (extensions/turn/tool-grants.ts), never more than the turn holds.
export interface TurnHolding {
    readonly granted: readonly string[];
    readonly mounted: () => ReadonlyMap<string, MountTarget>;
}

// What the door resolved a request to, or why it would not.
export type MountReach =
    | {
          readonly target: MountTarget;
          readonly conversationId: string | undefined;
          readonly cleanOutput?: false;
          readonly hold?: TurnHold;
          readonly clientCeilingMs?: number;
          readonly exchangeLimitMs?: number;
          readonly resultChars?: number;
          readonly turn?: TurnHolding;
          // What the turn's tool listings are written in (TurnMounts.listIn); absent, as each server published them.
          readonly schemaDialect?: ToolSchemaDialect;
      }
    // unknown: no live bearer by that value; unleased: a live bearer whose turn holds no server by that name right now.
    | { readonly refused: "unknown" | "unleased" };

export interface LeaseOptions {
    // The runtime keeps one session's MCP config across turns (ACP), so the turn takes its conversation's bearer when no
    // other turn holds it now.
    readonly warmSession?: boolean;
    // Claude cleans in PostToolUse; its HTTP door must not count held-out output twice, and cleans only a result the
    // CLI would save to a file before its hook runs (turn-mounts.routes.ts).
    readonly cleanOutput?: boolean;
    // The longest this runtime's MCP client waits on one call, for a runtime whose client cannot be told a longer
    // timeout (Cursor: 60 s). A peer answering through the door shortens what it does to fit (webext-peer.ts).
    readonly clientCeilingMs?: number;
    // The age at which this runtime's MCP client drops an HTTP exchange, whatever is said on it, for one that picks a
    // dropped stream up again by `Last-Event-ID` (Devin: 120 s): the door carries a longer call over several exchanges
    // (answering/resumable-calls.ts), so unlike a ceiling it bounds no call. Absent, a call is answered in the exchange that made it.
    readonly exchangeLimitMs?: number;
    // The most characters of one result's text the turn's CLI hands over, where its profile lowers its cap
    // (guard/mcp-output.ts resultCharsFor); the door cuts to it.
    readonly resultChars?: number;
    // The capability ids the turn was granted (TurnHolding); none when absent.
    readonly granted?: readonly string[];
}

export interface TurnMounts {
    readonly lease: (conversationId?: string, options?: LeaseOptions) => TurnLease;
    // The dialect the conversation's turns list their tools in from here on (tool-schema-dialect.ts): a local model's
    // server reads a subset of JSON Schema, and one schema outside it fails the request for the whole tool set.
    // Declared by planning, which knows what the turn runs on, before the arm leases; each lease keeps what stood
    // declared when it was taken, so a turn still running keeps its own after the conversation moves to another model.
    readonly listIn: (conversationId: string, dialect: ToolSchemaDialect) => void;
    readonly resolve: (token: string | undefined, name: string) => MountReach;
    // Whether a live turn of this conversation holds a mount on exactly this target: how a shell route the agent calls
    // (not its MCP door) is held to what the turn was planned to reach, role and all.
    readonly reaches: (conversationId: string, target: { readonly kind: PeerKind; readonly id: string }) => boolean;
    // What the conversation's live turns hold, by mounted name: how a shell route reaches the same server the turn's MCP
    // door does (a card's tools, for that card's own CLI), and nothing the turn was not planned to reach.
    readonly mountedIn: (conversationId: string) => ReadonlyMap<string, MountTarget>;
    // What the conversation's live turns hold together, for a shell route reaching a server the turn mounted (a card's
    // tools from its CLI); undefined when no turn of it runs.
    readonly holdingIn: (conversationId: string) => TurnHolding | undefined;
    readonly closeAll: () => void;
}

interface Lease {
    readonly cleanOutput?: false;
    readonly clientCeilingMs?: number;
    readonly exchangeLimitMs?: number;
    readonly resultChars?: number;
    readonly schemaDialect?: ToolSchemaDialect;
    readonly targets: Map<string, MountTarget>;
    readonly openedAt: number;
    readonly granted: readonly string[];
    hold?: TurnHold;
}

interface Mount {
    readonly token: string;
    readonly conversationId: string | undefined;
    readonly leases: Map<string, Lease>;
    idleSince: number;
}

// The mount a turn's lease joined, under the key it is filed by.
interface HeldMount {
    readonly key: string;
    readonly mount: Mount;
}

// A turn that was planned but never run leaves its lease behind with nothing to release it; a day bounds the map, and a
// lease that old is past any turn. Its browser routers hold no process until a call spawns one.
const ABANDONED_MS = 24 * 3_600_000;

// Keyed by the bearer's digest, so a lookup compares no secret byte by byte and the map holds nothing a dump could replay.
const digestOf = (token: string): string => createHash("sha256").update(token).digest("hex");

const closeTarget = (target: MountTarget): void => {
    if (target.kind === "browser") {
        target.router.close();
    }
    if (target.kind === "daemon") {
        target.server.close();
    }
};

const closeLease = (lease: Lease): void => {
    for (const target of lease.targets.values()) {
        closeTarget(target);
    }
    lease.targets.clear();
};

const newLease = (openedAt: number, options: LeaseOptions, hold: TurnHold | undefined, schemaDialect: ToolSchemaDialect | undefined): Lease => ({
    targets: new Map(),
    openedAt,
    granted: options.granted ?? [],
    ...opt("cleanOutput", options.cleanOutput === false ? (false as const) : undefined),
    ...opt("clientCeilingMs", options.clientCeilingMs),
    ...opt("exchangeLimitMs", options.exchangeLimitMs),
    ...opt("resultChars", options.resultChars),
    ...opt("schemaDialect", schemaDialect),
    ...opt("hold", hold),
});

// What one lease holds, read live: its targets map is emptied when it is released.
const holdingOf = (lease: Lease): TurnHolding => ({ granted: lease.granted, mounted: () => lease.targets });

// Resolve the server and its cleaning policy from the same live lease.
const reachOf = (mount: Mount, name: string): MountReach => {
    // One live turn per bearer (acquire), so this is that turn's lease or none.
    let target: MountTarget | undefined;
    let cleanOutput: false | undefined;
    let holder: Lease | undefined;
    for (const lease of mount.leases.values()) {
        const found = lease.targets.get(name);
        if (found !== undefined) {
            target = found;
            holder = lease;
        }
        cleanOutput = lease.cleanOutput;
    }
    return target === undefined
        ? { refused: "unleased" }
        : {
              target,
              conversationId: mount.conversationId,
              ...opt("cleanOutput", cleanOutput),
              ...opt("hold", holder?.hold),
              ...opt("clientCeilingMs", holder?.clientCeilingMs),
              ...opt("exchangeLimitMs", holder?.exchangeLimitMs),
              ...opt("resultChars", holder?.resultChars),
              ...opt("schemaDialect", holder?.schemaDialect),
              ...opt("turn", holder === undefined ? undefined : holdingOf(holder)),
          };
};

// Whether one mounted target reaches exactly this peer: itself, or a card of the devices server.
const targetReaches = (target: MountTarget, wanted: Parameters<TurnMounts["reaches"]>[1]): boolean => {
    if (target.kind === "devices") {
        return wanted.kind === "device" && target.ids.includes(wanted.id);
    }
    return isPeerKind(target.kind) && "id" in target && target.kind === wanted.kind && target.id === wanted.id;
};

// Every target a live turn of the conversation holds, by its mounted name (TurnMounts.mountedIn).
const conversationTargets = (mounts: Iterable<Mount>, conversationId: string): ReadonlyMap<string, MountTarget> => {
    const found = new Map<string, MountTarget>();
    for (const mount of mounts) {
        if (mount.conversationId !== conversationId) {
            continue;
        }
        for (const lease of mount.leases.values()) {
            for (const [name, target] of lease.targets) {
                found.set(name, target);
            }
        }
    }
    return found;
};

// What the conversation's live turns hold together (TurnMounts.holdingIn), read live like one lease's.
const conversationHolding = (mounts: Iterable<Mount>, conversationId: string): TurnHolding | undefined => {
    const leases = [...mounts].filter((mount) => mount.conversationId === conversationId).flatMap((mount) => [...mount.leases.values()]);
    if (leases.length === 0) {
        return undefined;
    }
    return {
        granted: [...new Set(leases.flatMap((lease) => lease.granted))],
        mounted: () => new Map(leases.flatMap((lease) => [...lease.targets])),
    };
};

// Whether a live turn of the conversation holds a mount on exactly this peer (TurnMounts.reaches).
const conversationReaches = (mounts: Iterable<Mount>, conversationId: string, wanted: Parameters<TurnMounts["reaches"]>[1]): boolean => {
    for (const mount of mounts) {
        if (mount.conversationId !== conversationId) {
            continue;
        }
        for (const lease of mount.leases.values()) {
            for (const target of lease.targets.values()) {
                if (targetReaches(target, wanted)) {
                    return true;
                }
            }
        }
    }
    return false;
};

// The dialect each conversation's turns list their tools in (TurnMounts.listIn), kept only where it is not as published:
// the few conversations on a local model.
const createDialects = () => {
    const declared = new Map<string, ToolSchemaDialect>();
    return {
        declare: (conversationId: string, dialect: ToolSchemaDialect): void => {
            if (dialect === "as-is") {
                declared.delete(conversationId);
            } else {
                declared.set(conversationId, dialect);
            }
        },
        of: (conversationId: string | undefined): ToolSchemaDialect | undefined =>
            conversationId === undefined ? undefined : declared.get(conversationId),
        clear: (): void => declared.clear(),
    };
};

export const createTurnMounts = (deps: {
    // Where the door answers, up to and excluding the name: http://127.0.0.1:<port>/mcp
    readonly baseUrl: () => string;
    readonly now?: () => number;
}): TurnMounts => {
    const now = deps.now ?? Date.now;
    const mounts = new Map<string, Mount>();
    const keyOf = new Map<string, string>();
    const dialects = createDialects();
    const drop = (key: string): void => {
        const mount = mounts.get(key);
        if (mount === undefined) {
            return;
        }
        for (const lease of mount.leases.values()) {
            closeLease(lease);
        }
        keyOf.delete(digestOf(mount.token));
        mounts.delete(key);
    };
    const sweep = (): void => {
        const cutoff = now() - ABANDONED_MS;
        for (const [key, mount] of mounts) {
            for (const [id, lease] of mount.leases) {
                if (lease.openedAt <= cutoff) {
                    closeLease(lease);
                    mount.leases.delete(id);
                }
            }
            if (mount.leases.size === 0 && mount.idleSince <= cutoff) {
                drop(key);
            }
        }
    };
    const mountFor = (key: string, conversationId: string | undefined): Mount => {
        const existing = mounts.get(key);
        if (existing !== undefined) {
            return existing;
        }
        const created: Mount = { token: randomBytes(32).toString("hex"), conversationId, leases: new Map(), idleSince: now() };
        mounts.set(key, created);
        keyOf.set(digestOf(created.token), key);
        return created;
    };
    // A warm session's turn takes the conversation's bearer while no other turn holds it; every other turn mints its own.
    const acquire = (conversationId: string | undefined, options: LeaseOptions): HeldMount => {
        if (options.warmSession === true && conversationId !== undefined) {
            const key = `conversation:${conversationId}`;
            if ((mounts.get(key)?.leases.size ?? 0) === 0) {
                return { key, mount: mountFor(key, conversationId) };
            }
        }
        const key = `turn:${randomBytes(12).toString("hex")}`;
        return { key, mount: mountFor(key, conversationId) };
    };
    return {
        lease: (conversationId, options = {}) => {
            sweep();
            const leaseId = randomBytes(8).toString("hex");
            // Read as the lease is taken, not when it first mounts: by then the conversation may have been planned again.
            const schemaDialect = dialects.of(conversationId);
            let held: HeldMount | undefined;
            let released = false;
            let hold: TurnHold | undefined;
            return {
                open: ({ name, target, timeoutMs }) => {
                    const tool = (token: string): AgentTool => ({
                        name,
                        url: `${deps.baseUrl()}/${encodeURIComponent(name)}`,
                        token,
                        ...(timeoutMs === undefined ? {} : { timeoutMs }),
                    });
                    if (released) {
                        // A mount after the turn ended reaches nothing: its target is closed at once, and no bearer minted.
                        closeTarget(target);
                        return tool(held?.mount.token ?? "");
                    }
                    // Minted on the first mount, so a turn that mounts nothing leaves no bearer behind. The lease joins
                    // the mount in the same tick, so a second turn acquiring after this one sees the bearer held.
                    if (held === undefined) {
                        held = acquire(conversationId, options);
                        held.mount.leases.set(leaseId, newLease(now(), options, hold, schemaDialect));
                    }
                    const lease = held.mount.leases.get(leaseId);
                    if (lease === undefined) {
                        // Swept as abandoned while the turn still ran: it reaches nothing more.
                        closeTarget(target);
                        return tool(held.mount.token);
                    }
                    const replaced = lease.targets.get(name);
                    if (replaced !== undefined && replaced !== target) {
                        closeTarget(replaced);
                    }
                    lease.targets.set(name, target);
                    return tool(held.mount.token);
                },
                holdWith: (taken) => {
                    hold = taken;
                    const lease = held?.mount.leases.get(leaseId);
                    if (lease !== undefined) {
                        lease.hold = taken;
                    }
                },
                release: () => {
                    if (released) {
                        return;
                    }
                    released = true;
                    if (held === undefined) {
                        return;
                    }
                    const { key, mount } = held;
                    const lease = mount.leases.get(leaseId);
                    if (lease !== undefined) {
                        closeLease(lease);
                        mount.leases.delete(leaseId);
                    }
                    if (mount.leases.size > 0) {
                        return;
                    }
                    mount.idleSince = now();
                    // A turn's own bearer goes with it; only a warm session's outlives the turn, reaching nothing.
                    if (key.startsWith("turn:")) {
                        drop(key);
                    }
                },
            };
        },
        listIn: dialects.declare,
        resolve: (token, name) => {
            const key = token === undefined || token === "" ? undefined : keyOf.get(digestOf(token));
            const mount = key === undefined ? undefined : mounts.get(key);
            if (mount === undefined) {
                return { refused: "unknown" };
            }
            return reachOf(mount, name);
        },
        reaches: (conversationId, wanted) => conversationReaches(mounts.values(), conversationId, wanted),
        mountedIn: (conversationId) => conversationTargets(mounts.values(), conversationId),
        holdingIn: (conversationId) => conversationHolding(mounts.values(), conversationId),
        closeAll: () => {
            // Deleting the entry being visited is safe for a Map iterator.
            for (const key of mounts.keys()) {
                drop(key);
            }
            keyOf.clear();
            dialects.clear();
        },
    };
};

// A turn's loop that releases its lease when it ends, however it ends: the mounts live in the daemon, so nothing else
// notices the turn is over and kills the browsers its routers started. Here, beside the lease, so a runtime's arm reaches
// it without importing the subsystems that mount things.
export const releasingMounts = <R>(loop: (request: R) => AsyncGenerator<AgentEvent>, held: Pick<TurnLease, "release">) =>
    async function* (request: R): AsyncGenerator<AgentEvent> {
        try {
            yield* loop(request);
        } finally {
            held.release();
        }
    };
