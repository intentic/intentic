import type { DatabaseSync } from "node:sqlite";
import type { IdentityReach, PublicRouteHandler } from "@intentic/extension-api";
import { type Json, type NotifySchema, SIGNING } from "@intentic/network-protocol";
import type { SandboxIdentity } from "@intentic/sandbox-contract/schemas/s2s";
import { z } from "zod";
import type { ApprovalItem } from "../server/publisher.js";
import { nodeDoorOf } from "./doors.js";
import { type IntakeOutcome, takeNotify } from "./intake.js";
import type { NodeNet } from "./node-net.js";
import { NodeStore } from "./node-store.js";
import type { NodeSettings } from "./policy.js";
import { createPublishing } from "./publishing.js";
import { createNodeService } from "./node-service.js";
import { streamDoor } from "./stream.js";
import { nodeToolsOf } from "./node-tools.js";
import { createWriter } from "./writer.js";

/* THE intentic-network/2 NODE, whole: its store, its log writer, its doors and its tools, built from what the extension
   API hands the backend (the database the extension already keeps, `api.identity` to sign checkpoints as the sandbox,
   the approvals door, the settings) and a network seam. server.ts wires it in at one place; nothing here reaches the
   feed reader, the v1 log or the v1 peers, or the daemon by any other road. */

export interface NodeDeps {
    readonly db: DatabaseSync;
    readonly fullText: boolean;
    readonly identity: IdentityReach;
    readonly settings: () => Promise<NodeSettings>;
    // Files an item in the approvals queue as "proposed": only a person's yes there moves it on.
    readonly fileApproval: (item: ApprovalItem) => Promise<void>;
    readonly net: NodeNet;
    readonly now: () => number;
    readonly log: (message: string) => void;
}

type Refusal = { readonly ok: false; readonly status: 429 | 503 | 502; readonly error: string };

const NOTIFY_PER_MINUTE = 20;
const TAKING_MAX = 4;
const IDENTITY_KEPT_MS = 60_000;
const INTAKE_DEADLINE_MS = 60_000;

const asJson = <T>(value: T): Json => z.json().parse(JSON.parse(JSON.stringify(value)));

// At most `perMinute` notifies a minute from one sender, counted here (the door's own window counts by caller address).
const senderLimit = (perMinute: number) => {
    const seen = new Map<string, number[]>();
    return (sender: string, now: number): boolean => {
        if (seen.size > 5000) {
            seen.clear();
        }
        const recent = (seen.get(sender) ?? []).filter((at) => now - at < 60_000);
        const allowed = recent.length < perMinute;
        seen.set(sender, allowed ? [...recent, now] : recent);
        return allowed;
    };
};

// The notify door's gate: a sender's minute, and how many notifies are read at once (each reads the sender's node).
const intakeOf = (deps: Pick<NodeDeps, `net` | `now`> & { readonly store: NodeStore; readonly ownAddresses: () => Promise<readonly string[]> }) => {
    const allow = senderLimit(NOTIFY_PER_MINUTE);
    let taking = 0;
    return async (body: z.infer<typeof NotifySchema>): Promise<IntakeOutcome | Refusal> => {
        if (!allow(body.from, deps.now())) {
            return { ok: false, status: 429, error: `${body.from} notified this node too often; slow down` };
        }
        if (taking >= TAKING_MAX) {
            return { ok: false, status: 503, error: `this node is reading other notifies; try again shortly` };
        }
        taking += 1;
        try {
            return await takeNotify(deps, body, AbortSignal.timeout(INTAKE_DEADLINE_MS));
        } catch (error) {
            return { ok: false, status: 502, error: error instanceof Error ? error.message : `the sender's node could not be read` };
        } finally {
            taking -= 1;
        }
    };
};

export const createNode = (deps: NodeDeps) => {
    const store = new NodeStore(deps.db, deps.fullText);
    let kept: { readonly document: SandboxIdentity; readonly at: number } | undefined;
    const ownDocument = async (): Promise<SandboxIdentity> => {
        if (kept === undefined || deps.now() - kept.at > IDENTITY_KEPT_MS) {
            kept = { document: await deps.identity.document(), at: deps.now() };
        }
        return kept.document;
    };
    const ownAddresses = async (): Promise<readonly string[]> => {
        const document = await ownDocument();
        return [document.host, ...document.domains];
    };
    const writer = createWriter({
        store,
        address: async () => (await ownDocument()).host,
        now: deps.now,
        sign: async ({ body }) => {
            const signed = await deps.identity.sign(SIGNING.purpose, { body });
            return { sig: asJson(signed.sig), fingerprint: signed.fingerprint };
        },
    });
    const publishing = createPublishing({ ...deps, store, writer, ownAddresses, sandbox: async () => (await ownDocument()).sandbox });
    const service = createNodeService({ store, net: deps.net, publishing, ownAddresses, ownDocument, now: deps.now });
    const door: PublicRouteHandler = nodeDoorOf({
        store,
        ownAddresses,
        notify: intakeOf({ store, net: deps.net, ownAddresses, now: deps.now }),
        stream: streamDoor({ latest: () => store.checkpoint(), onCheckpoint: writer.onCheckpoint }),
    });
    return { store, service, door, tools: nodeToolsOf(service), perform: publishing.perform, idle: publishing.idle };
};

export type Node = ReturnType<typeof createNode>;
