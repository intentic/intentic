import { join } from "node:path";
import { keyedLock, within } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import type { Log } from "@intentic/local-agent";
import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import type { StackOperationAnswer, StackOperationAsk } from "@intentic/sandbox-contract/schemas/device-stacks";
import { assertScope } from "../../../policy.js";
import { type HookRunner, machineDeploySeams } from "../deploy.js";
import { applyStep, composeFileIn, stagedSource } from "../stack-folder.js";
import { envDigestOf, secretsOf } from "../stack-state.js";
import { type Docker, inStackTurn, machineDocker, stacksRoot } from "../stacks.js";
import { type TrackedRuns, trackedDocker, trackedHook } from "./operation-process.js";
import { carryOut, type LiveOperation, type RunDeps, takeUp } from "./operation-run.js";
import { isOver, operationStore, publicOf, type StoredOperation } from "./operation-store.js";

/* DEPLOYS HANDED OVER WHOLE (`stackOperation`, schemas/device-stacks.ts). The sandbox decides and sends one complete
   operation; from the moment it is taken this computer finishes it or undoes it by itself, and keeps how it ended until
   the sandbox has collected it (operation-run.ts carries one out, operation-store.ts keeps it, stack-before.ts what it
   would go back to). Beginning an id this computer knows starts nothing: it answers how that one stands.

   One stack changes in one turn at a time, `inStackTurn`, the turn every other tool that changes a stack takes, so a
   second deploy, another sandbox's, or a `stop` from the board waits for the operation to be over. An agent that starts
   takes the turn of every unfinished operation before it answers anybody, so what waited for a dead agent's operation
   waits for the living one's. */

type Begin = Extract<StackOperationAsk, { op: "begin" }>;
type Ref = { readonly id: string; readonly name: string };

export interface OperationDeps extends Omit<RunDeps, "halted" | "longDocker" | "seams"> {
    readonly seams: Omit<RunDeps["seams"], "hook">;
    // What runs the long steps and the hooks, told when the agent stops and which process it started.
    readonly long: (runs: TrackedRuns) => { readonly docker: Docker; readonly hook: HookRunner };
    readonly turn: typeof inStackTurn;
}

export interface StackOperations {
    readonly ask: (ask: StackOperationAsk, scopes: DeviceScopes, owner: string) => Promise<StackOperationAnswer>;
    // Takes up what an agent before this one left; answers once each has its stack's turn, not once they are over.
    readonly start: () => Promise<void>;
    // Ends what runs now and leaves it to the next agent.
    readonly stop: () => Promise<void>;
    // Whether an operation is still going, for an agent that would otherwise leave as having nothing to do; and, before
    // `start`, whether the last agent left one.
    readonly busy: () => boolean;
    readonly left: () => Promise<boolean>;
}

const keyOf = (owner: string, id: string): string => `${owner}\u0000${id}`;

// Settles once `live` changes, or after `ms`.
const changed = async (live: LiveOperation, ms: number): Promise<void> => {
    const { promise, resolve } = Promise.withResolvers<void>();
    live.waiting.add(resolve);
    try {
        await within(promise, ms, undefined, { unref: true });
    } finally {
        live.waiting.delete(resolve);
    }
};

export const createStackOperations = (deps: OperationDeps): StackOperations => {
    const { store, turn } = deps;
    const stopping = new AbortController();
    const live = new Map<string, LiveOperation>();
    const running = new Set<Promise<void>>();
    // One answer at a time about an id, so two begins of it cannot both find it new.
    const aboutOne = keyedLock<string>();

    const depsFor = (operation: LiveOperation): RunDeps => {
        const { docker: longDocker, hook } = deps.long({
            signal: stopping.signal,
            spawned: (child) => {
                if (process.platform !== "linux") {
                    operation.stored = { ...operation.stored, child };
                    // a number that was not kept costs the next agent the wait for it, no more
                    void store.put(operation.stored).catch(() => undefined);
                }
            },
        });
        return { ...deps, longDocker, seams: { ...deps.seams, hook }, halted: () => stopping.signal.aborted };
    };

    // In the stack's turn from now on, whatever is ahead of it; held until it is over.
    const launch = (operation: LiveOperation, work: (deps: RunDeps, operation: LiveOperation) => Promise<void>): void => {
        const key = keyOf(operation.stored.owner, operation.stored.id);
        live.set(key, operation);
        const run = turn(operation.stored.deploy.name, async () => {
            if (!stopping.signal.aborted) {
                await work(depsFor(operation), operation);
            }
        })
            .catch((error: unknown) => deps.log(`stack ${operation.stored.deploy.name}: ${errorMessage(error)}`))
            .finally(() => {
                running.delete(run);
                if (!stopping.signal.aborted) {
                    live.delete(key);
                }
            });
        running.add(run);
    };

    const known = async (owner: string, id: string, collectedAs: () => StackOperationAnswer): Promise<StackOperationAnswer | undefined> => {
        const held = live.get(keyOf(owner, id));
        if (held !== undefined) {
            return held.gone ? {} : { operation: publicOf(held.stored) };
        }
        const kept = await store.get(owner, id);
        if (kept?.kind === "collected") {
            return collectedAs();
        }
        return kept === undefined ? undefined : { operation: publicOf(kept.operation) };
    };

    const begin = async (asked: Begin, scopes: DeviceScopes, owner: string): Promise<StackOperationAnswer> => {
        assertScope(scopes, "shell");
        assertScope(scopes, "programs");
        const before = await known(owner, asked.id, () => {
            throw new Error(`The deploy ${asked.id} ran on this computer before, and how it ended was collected: a deploy to run again needs an id of its own.`);
        });
        if (before?.operation !== undefined) {
            return before;
        }
        const { env, registries, ...deploy } = asked.deploy;
        const source = await stagedSource(deploy.source, owner);
        // Checked before the operation is taken, so a wrong name is the call's own failure and changes nothing.
        await composeFileIn(source, deploy.composeFile, "the pushed repository");
        const startedAt = deps.seams.now();
        const stored: StoredOperation = {
            id: asked.id,
            owner,
            deploy: { ...deploy, source },
            ...(env === undefined ? {} : { bringsEnv: envDigestOf(env) }),
            ...(asked.back === undefined ? {} : { back: asked.back }),
            ...(asked.secretMarks === undefined ? {} : { secretMarks: asked.secretMarks }),
            state: "running",
            step: "accepted",
            revision: 1,
            startedAt,
            deadlineAt: startedAt + asked.limitSeconds * 1000,
            path: join(stacksRoot(), deploy.name),
            output: "",
        };
        // Taken once this is on the disk, and only then.
        await store.put(stored);
        launch({ stored, brings: { env, registries }, secrets: secretsOf({ env, registries }), writing: Promise.resolve(), waiting: new Set(), gone: false }, carryOut);
        // what is past its keeping goes whenever a new one comes; one left over is tried again then
        void store.prune(startedAt).catch(() => undefined);
        return { operation: publicOf(stored) };
    };

    const read = async ({ id, seen, waitSeconds }: Ref & { readonly seen?: number | undefined; readonly waitSeconds?: number | undefined }, owner: string): Promise<StackOperationAnswer> => {
        const held = live.get(keyOf(owner, id));
        if (held !== undefined && seen !== undefined && waitSeconds !== undefined && held.stored.revision <= seen && !isOver(held.stored) && !held.gone) {
            await changed(held, waitSeconds * 1000);
        }
        if (held !== undefined) {
            return held.gone ? {} : { operation: publicOf(held.stored) };
        }
        // After a begin of it that is being taken this moment: "none by that id" is the sandbox's leave to begin it again.
        return await aboutOne(keyOf(owner, id), async () => {
            const kept = await known(owner, id, () => ({}));
            return kept ?? {};
        });
    };

    const collect = async ({ id }: Ref, owner: string): Promise<StackOperationAnswer> => {
        const held = live.get(keyOf(owner, id))?.stored;
        const kept = held ?? (await store.get(owner, id).then((found) => (found?.kind === "operation" ? found.operation : undefined)));
        if (kept === undefined) {
            return {};
        }
        // One that has ended but is still clearing up would write its file again over the stub.
        if (!isOver(kept) || (held !== undefined && held.tidied !== true)) {
            throw new Error(`The deploy ${id} is still going on this computer: it is collected once it is over.`);
        }
        await store.collect(owner, id, deps.seams.now());
        return {};
    };

    // A folder that cannot be read is said and costs the operations in it, never the agent's start.
    const all = async (): Promise<readonly StoredOperation[]> =>
        await store.all().catch((error: unknown) => {
            deps.log(`the stack deploys left here could not be read, so none is taken up: ${errorMessage(error)}`);
            return [];
        });

    return {
        ask: async (asked, scopes, owner) => {
            if (asked.op === "read") {
                return await read(asked, owner);
            }
            return await aboutOne(keyOf(owner, asked.id), async () => (asked.op === "begin" ? await begin(asked, scopes, owner) : await collect(asked, owner)));
        },
        start: async () => {
            for (const stored of await all()) {
                if (!isOver(stored) || stored.tidied !== true) {
                    launch({ stored, brings: {}, secrets: [], writing: Promise.resolve(), waiting: new Set(), gone: false }, takeUp);
                }
            }
        },
        stop: async () => {
            stopping.abort();
            await Promise.allSettled(running);
        },
        busy: () => [...live.values()].some((operation) => !isOver(operation.stored)),
        left: async () => (await all()).some((stored) => !isOver(stored)),
    };
};

let machine: StackOperations | undefined;
/** The operations of this computer, one for the agent: its links ask it, and its start and stop drive it. */
export const machineStackOperations = (log: Log): StackOperations => {
    machine ??= createStackOperations({
        store: operationStore(),
        docker: machineDocker,
        long: (runs) => ({ docker: trackedDocker(runs), hook: trackedHook(runs) }),
        seams: machineDeploySeams,
        copy: applyStep,
        turn: inStackTurn,
        log,
    });
    return machine;
};
