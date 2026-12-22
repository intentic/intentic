import type { RuntimeDomain } from "@intentic/sandbox-contract/state/runtime-state";
import { CAPABILITY_KIND_TRAITS, PEER_KINDS, type PeerKind } from "@intentic/sandbox-contract/policy/capabilities/capability-kinds";
import type { z } from "zod";
import type { BurnDocument, CardRule, EnrollmentsDocument, RecordRules } from "./enrollment.js";

// A peer is something of the user's that dials this sandbox and serves a contract back over the socket it opened: their
// computer (hosts/), their browser (webext/), their phone (phones/), or one of this sandbox's own runners (runners/). A door is the data that
// varies between them, declared beside the code that is genuinely its own. What a door declares:
// - slug: path segment every route sits under; also what the far end dials, so it can't change casually
// - noun: the word every sentence uses for the thing on the other end
// - domain: runtime-change domain its liveness is announced on
// - store: where enrollment digests live on /history and what rides beside them
// - hub: heartbeat, tool-call ceiling, and the sentence an offline peer answers with
// - hello: first frame's schema and what of it is worth remembering
// - scopesKind: capability kind whose config is the grant pushed on connect; absent with no owner-ticked grant
// - mcp: present when reachable through the loopback bridge, with its judge/seal hooks
export type PeerSlug = "hosts" | "webext" | "phones" | "runners";

export interface PeerStoreSpec<Shape extends z.ZodRawShape> {
    // Two documents on /history, each where its own spec says: digests, and spent pairings.
    readonly documents: { readonly enrollments: EnrollmentsDocument; readonly consumed: BurnDocument };
    // The top-level key inside the enrollments file.
    readonly key: string;
    // What the durable token looks like, so a credential in a log says which door it opens.
    readonly prefix: string;
    // What an enrollment records beside its digest (runners: which computer holds the container).
    readonly extra: Shape;
    // Whether pairings end up immortal and must burn on redemption; a runner's always do, a host's vary.
    readonly replayable?: boolean;
    // How long an unredeemed pairing lives; absent means the ten minutes it takes to walk over and paste one.
    readonly pairTtlMs?: number;
    // Which capability card each enrollment is a connection of, read off its record; absent ⇒ each enrollment is its own
    // card, which is every door but the hosts one (a machine card holds every OS install on that computer).
    readonly card?: CardRule<z.infer<z.ZodObject<Shape>>>;
    // What this door adds to every write of its records, for the store under this history root.
    readonly rules?: (historyRoot: string) => RecordRules<z.infer<z.ZodObject<Shape>>>;
}

export interface PeerHubSpec {
    readonly domain: RuntimeDomain;
    readonly heartbeatMs: number;
    // Ceiling on one forwarded call, far above any tool's timeout; only catches a socket that's gone, not closed.
    readonly callTimeoutMs: number;
    // What the model reads when the peer holds no socket; asleep or shut is a normal state, not a fault.
    readonly offline: (id: string) => string;
    // Whether the peer publishes a tool table to ask for as it connects; false for a door with no `mcp` procedure (a
    // runner), where the ask is a guaranteed NOT_FOUND. An oRPC client answers any property, so the hub cannot tell.
    readonly listsTools?: boolean;
}

export interface PeerMcpSpec {
    // The `serverInfo.name` the daemon answers the handshake with while the peer is away.
    readonly serverName: (id: string) => string;
}

export interface PeerDoor<Hello extends { readonly token: string }, Announced, Shape extends z.ZodRawShape> {
    readonly slug: PeerSlug;
    readonly noun: string;
    readonly store: PeerStoreSpec<Shape>;
    readonly hub: PeerHubSpec;
    readonly hello: {
        readonly schema: z.ZodType<Hello>;
        // What of the hello is kept beside the socket: a build number, or a runner's whole parity claim.
        readonly announced: (hello: Hello) => Announced;
    };
    readonly scopesKind?: PeerKind;
    readonly mcp?: PeerMcpSpec;
    // The sentence a spent or unknown pairing is refused with, naming where a fresh one comes from.
    readonly expired: string;
}

// The capability kinds whose card is a peer: a computer, a browser, a phone (their row's `peer`).
export type { PeerKind };

// Doors reachable through the MCP bridge, by capability kind, so the turn planner needn't import a door's code. Read off
// each kind's row, so a new peer kind names its door there.
// SAFETY: PEER_KINDS is every kind whose row has a `peer`, so the entries are exactly PeerKind mapped to its row's door.
export const PEER_BRIDGES = Object.fromEntries(PEER_KINDS.map((kind) => [kind, CAPABILITY_KIND_TRAITS[kind].peer])) as {
    readonly [K in PeerKind]: (typeof CAPABILITY_KIND_TRAITS)[K]["peer"];
} satisfies Record<PeerKind, PeerSlug>;
