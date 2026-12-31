import type { ExtensionServerApi } from "@intentic/extension-api";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import type { PipelineRun } from "@intentic/sandbox-contract/schemas/ci";
import type { Alert, AlertKind, Item } from "../wire.js";

/* WHAT THE BACKEND ASKS THE DAEMON, each route declared in the manifest's `permissions.daemon`: the forges' issues and
   pull requests and GitHub's security alerts through the core's connected accounts (GET /forge/repos, POST
   /forge/items…, /forge/alerts…), the runs the Pipelines board shows (GET /ci/runs) and the conversations its agents run in. Everything
   else reads the daemon through this alone, save the agents it puts on items (`api.problems`), so a test stands one in. */

type Rpc = ExtensionServerApi["daemon"]["rpc"];
type Forge = Rpc["forge"];
type Answer<P extends keyof Forge> = Forge[P] extends (...args: never[]) => PromiseLike<infer A> ? A : never;
export type ForgeRepo = Answer<"repos">["repos"][number];
export type ForgeItems = Answer<"items">;
export type ForgeIssue = ForgeItems["issues"][number];
export type ForgePull = ForgeItems["pulls"][number];
export type ForgeItem = Answer<"item">;
export type ForgeFile = Answer<"file">;
export type FileRef = Parameters<Forge["file"]>[0];
export type ItemRef = Parameters<Forge["item"]>[0];

/** An issue or a pull request as the forge's item routes name it. A batch of alerts is neither: no press or wake that
 *  reaches here is offered on one. */
export const itemRefOf = (item: Pick<Item, "repo" | "kind" | "number">): ItemRef => {
    if (item.kind !== `issue` && item.kind !== `pull`) {
        throw new Error(`${item.kind} alerts are not an item the forge reads or writes by number`);
    }
    return { repo: item.repo, kind: item.kind, number: item.number };
};

type CameInAs = Item["parameters"];
export interface Blocked {
    readonly block: string;
    readonly kind: "spam" | "harmful" | "newcomers";
}
// How many inputs one question about blocks may name (the contract's BlockCheckSchema).
const CHECKED_AT_ONCE = 500;

export interface ForgeDaemon {
    readonly repos: () => Promise<readonly ForgeRepo[]>;
    readonly items: (repo: string) => Promise<ForgeItems>;
    readonly item: (ref: ItemRef) => Promise<ForgeItem>;
    readonly file: (ref: FileRef) => Promise<ForgeFile>;
    // A repository's open security alerts, and which of GitHub's lists are switched off for it.
    readonly alerts: (repo: string) => Promise<{ readonly alerts: readonly Alert[]; readonly off?: AlertKind[] | undefined }>;
    // Has GitHub watch a repository's dependencies.
    readonly alertsOn: (repo: string) => Promise<void>;
    readonly comment: (ref: ItemRef, body: string) => Promise<void>;
    readonly close: (ref: ItemRef, comment: string | undefined) => Promise<void>;
    readonly reopen: (ref: ItemRef) => Promise<void>;
    readonly merge: (repo: string, number: number, sha: string | undefined) => Promise<{ readonly merged: boolean; readonly message?: string | undefined }>;
    // The runs the Pipelines board shows, from the daemon's cache.
    readonly ciRuns: () => Promise<readonly PipelineRun[]>;
    readonly roster: () => Promise<readonly AgentSummary[]>;
    // Which of these a block keeps agents off, by what each came in as: its place in the list asked, and the block.
    readonly blocked: (inputs: readonly CameInAs[]) => Promise<ReadonlyMap<number, Blocked>>;
}

export const daemonOf = ({ rpc }: Pick<ExtensionServerApi["daemon"], "rpc">): ForgeDaemon => ({
    repos: async () => (await rpc.forge.repos()).repos,
    items: (repo) => rpc.forge.items({ repo }),
    item: (ref) => rpc.forge.item(ref),
    file: (ref) => rpc.forge.file(ref),
    alerts: (repo) => rpc.forge.alerts({ repo }),
    alertsOn: async (repo) => {
        await rpc.forge.alertsOn({ repo });
    },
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
    blocked: async (inputs) => {
        const known = inputs.flatMap((parameters, at) => (parameters === undefined || parameters.length === 0 ? [] : [{ at, parameters }]));
        const found = new Map<number, Blocked>();
        for (let from = 0; from < known.length; from += CHECKED_AT_ONCE) {
            const asked = known.slice(from, from + CHECKED_AT_ONCE);
            const { blocked } = await rpc.blocks.check({ inputs: asked.map(({ parameters }) => parameters) });
            for (const { input, block, kind } of blocked) {
                const at = asked[input]?.at;
                if (at !== undefined) {
                    found.set(at, { block, kind });
                }
            }
        }
        return found;
    },
});
