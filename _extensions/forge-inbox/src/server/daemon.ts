import type { DaemonDoors, ExtensionCaller, ExtensionServerApi } from "@intentic/extension-api";
import type { MessageReceipt } from "@intentic/sandbox-contract/schemas/agent";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import type { PipelineRun } from "@intentic/sandbox-contract/schemas/ci";
import type { JobPlacement } from "@intentic/sandbox-contract/state/fixes/auto-fix";
import type { z } from "zod";
import type { Alert, Item } from "../wire.js";

/* WHAT THE BACKEND ASKS THE DAEMON, each route declared in the manifest's `permissions.daemon`: the forges' issues and
   pull requests and security alerts through the core's connected accounts (GET /forge/repos, POST /forge/items…), the runs the Pipelines
   board shows (GET /ci/runs), the conversations its agents run in, where its job sits on the model ladder, and its own
   listener's wakes. Everything else reads the
   daemon through this alone, so a test stands one in. */

type Rpc = ExtensionServerApi["daemon"]["rpc"];
type Forge = Rpc["forge"];
type Answer<P extends keyof Forge> = Forge[P] extends (...args: never[]) => PromiseLike<infer A> ? A : never;
// What POST /agent takes, as the typed client asks for it.
export type AgentRun = Parameters<Rpc["agent"]["run"]>[0];
export type ForgeRepo = Answer<"repos">["repos"][number];
export type ForgeItems = Answer<"items">;
export type ForgeIssue = ForgeItems["issues"][number];
export type ForgePull = ForgeItems["pulls"][number];
export type ForgeItem = Answer<"item">;
export type ItemRef = Parameters<Forge["item"]>[0];

/** An issue or a pull request as the forge's item routes name it. A batch of alerts is neither: no press or wake that
 *  reaches here is offered on one. */
export const itemRefOf = (item: Pick<Item, "repo" | "kind" | "number">): ItemRef => {
    if (item.kind !== `issue` && item.kind !== `pull`) {
        throw new Error(`${item.kind} alerts are not an item the forge reads or writes by number`);
    }
    return { repo: item.repo, kind: item.kind, number: item.number };
};

// One wake on this extension's own listener source, as the daemon's listener door takes it.
export interface ListenerMessage {
    readonly provider: string;
    readonly type: string;
    readonly id: string;
    readonly channelId: string;
    readonly thread: string;
    readonly author: { readonly id: string; readonly name: string };
    readonly content: string;
    readonly timestamp: string;
    readonly extra: Readonly<Record<string, z.core.util.JSONType>>;
}

export interface ForgeDaemon {
    readonly repos: () => Promise<readonly ForgeRepo[]>;
    readonly items: (repo: string) => Promise<ForgeItems>;
    readonly item: (ref: ItemRef) => Promise<ForgeItem>;
    // A repository's open malware and code scanning alerts.
    readonly alerts: (repo: string) => Promise<readonly Alert[]>;
    readonly comment: (ref: ItemRef, body: string) => Promise<void>;
    readonly close: (ref: ItemRef, comment: string | undefined) => Promise<void>;
    readonly reopen: (ref: ItemRef) => Promise<void>;
    readonly merge: (repo: string, number: number, sha: string | undefined) => Promise<{ readonly merged: boolean; readonly message?: string | undefined }>;
    // The runs the Pipelines board shows, from the daemon's cache.
    readonly ciRuns: () => Promise<readonly PipelineRun[]>;
    readonly roster: () => Promise<readonly AgentSummary[]>;
    readonly archivedIds: () => Promise<readonly string[]>;
    // The jobs a model setup is chosen for, each with the setup it is on now (GET /settings/model-roles): what says
    // whether this extension's own job starts without a press (auto.ts).
    readonly jobs: () => Promise<readonly JobPlacement[]>;
    // Words into a conversation (POST /agent), as the extension or as the person a caller assertion names.
    readonly say: (turn: AgentRun, as?: ExtensionCaller) => Promise<MessageReceipt>;
    readonly stop: (conversationId: string) => Promise<void>;
    // Files a conversation away; answers why it would not.
    readonly archive: (conversationId: string) => Promise<string | undefined>;
    // Hands a message to the listener door, its decisions streamed back one JSON frame a line.
    readonly dispatch: (message: ListenerMessage) => Promise<Response>;
}

// The provider this extension's listener fires on.
export const FORGE_PROVIDER = `forge`;

export const daemonOf = (doors: ExtensionServerApi["daemon"]): ForgeDaemon => {
    const { rpc } = doors;
    const on = (as: ExtensionCaller | undefined): DaemonDoors => (as === undefined ? doors : doors.asCaller(as));
    return {
        repos: async () => (await rpc.forge.repos()).repos,
        items: (repo) => rpc.forge.items({ repo }),
        item: (ref) => rpc.forge.item(ref),
        alerts: async (repo) => (await rpc.forge.alerts({ repo })).alerts,
        comment: async (ref, body) => {
            await rpc.forge.comment({ ...ref, body });
        },
        close: async (ref, comment) => {
            await rpc.forge.close(comment === undefined ? ref : { ...ref, comment });
        },
        reopen: async (ref) => {
            await rpc.forge.reopen(ref);
        },
        merge: (repo, number, sha) => rpc.forge.merge(sha === undefined ? { repo, number } : { repo, number, sha }),
        ciRuns: async () => (await rpc.ci.runs()).runs,
        roster: async () => (await rpc.agents.list()).agents,
        archivedIds: async () => (await rpc.agents.archived()).agents.map((agent) => agent.id),
        jobs: async () => (await rpc.settings.modelRoles()).roles,
        say: (turn, as) => on(as).rpc.agent.run(turn),
        stop: async (conversationId) => {
            await rpc.agent.stop({ conversationId, live: true });
        },
        archive: async (conversationId) => (await rpc.agents.archive({ ids: [conversationId] })).failed[0]?.reason,
        dispatch: (message) =>
            doors.request(`/listeners/${FORGE_PROVIDER}/dispatch?stream=1`, {
                method: `POST`,
                headers: { "content-type": `application/json`, "idempotency-key": message.id },
                body: JSON.stringify(message),
            }),
    };
};
