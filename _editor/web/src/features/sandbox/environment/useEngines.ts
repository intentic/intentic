import { errorMessage } from "@intentic/base/errors";
import { sandboxScopeGuard } from "@intentic/extension-api";
import type { EngineRow, EnginesView, EngineUpdateAllResult, EngineWriteResult } from "@intentic/sandbox-contract/schemas/engines";
import type { RawJsonInput } from "@intentic/sandbox-contract/protocol/raw/raw-json-routes";
import { type NoticeModel, noticeFrom } from "@intentic/ui/async";
import { computed } from "vue";
import { ENGINES } from "../../../lib/queryKeys";
import { queryClient } from "../../../lib/queryPersistence";
import { SandboxHttpError } from "../../../client/sandbox/sandboxHttpError";
import { sandboxRaw } from "../../../client/sandbox/sandboxRaw";
import { supportsRoute } from "../../../client/sandbox/useDaemonRoutes";
import { useSandboxQuery } from "../../../client/sandbox/useSandboxQuery";
import { type Operations, useOperations } from "../../../workbench/operations/operations";
import { t } from "@intentic/ui/i18n";

// The agent engines this sandbox runs (Claude Code, codex, Cursor SDK, opencode, ...) and which version each is on,
// read from the daemon's /engines route. Never polled: the daemon's `engines` push lands every install's start and end,
// whoever started it.
//
// EACH CHANGE IS A RUN IN THE OPERATIONS LEDGER, keyed by its engine (`environment/engines/<id>`, tagged update, revert
// or channel), so leaving the card mid-install keeps the row held when it is opened again, a second press is refused,
// and an install that ends unwatched leaves a receipt. "Update all" is one run (`environment/engines/all`) following the
// daemon's own batch (POST /engines/update-all), which goes on to its end if the page closes; the daemon marks every
// engine it will reach as installing, so every window draws the whole batch.

export const ENGINES_KEY = ENGINES.of();

const SCOPE = `environment/engines`;
const ALL = `all`;
const ACTIONS = [`update`, `revert`, `channel`] as const;
type EngineAction = (typeof ACTIONS)[number];
const actionOf = (tag: string | undefined): EngineAction | undefined => ACTIONS.find((action) => action === tag);

// A refusal in the card's words: only a maintainer changes engines (the daemon's 403, ownerDenied), and the daemon says
// why anything else failed.
const refusal =
    (wrote: string) =>
    (cause: unknown): NoticeModel =>
        cause instanceof SandboxHttpError && cause.status === 403
            ? { tone: `warning`, title: t(`sandbox.useEngines.onlySandboxMaintainerChange`) }
            : noticeFrom(cause, wrote);

// An answer after a switch describes the box left behind: it is filed nowhere.
const showView = (current: () => boolean, engines: EnginesView): void => {
    if (current()) {
        queryClient.setQueryData(ENGINES_KEY, engines);
    }
};

type EngineWrite = `POST /engines/channel` | `POST /engines/update` | `POST /engines/revert`;
const write = async <Key extends EngineWrite>(key: Key, input: RawJsonInput<Key>): Promise<void> => {
    const current = sandboxScopeGuard();
    const answer: EngineWriteResult = await sandboxRaw(key, { input });
    showView(current, answer.engines);
};

const channelInput = (engine: EngineRow, kind: `blessed` | `latest` | `pinned` | `image`): RawJsonInput<`POST /engines/channel`> => {
    // Pinning an engine with no version of its own to name pins the image's copy.
    if (kind === `pinned` && engine.running.version === undefined) {
        return { id: engine.id, kind: `image` };
    }
    return { id: engine.id, kind, ...(kind === `pinned` ? { version: engine.running.version } : {}) };
};

type Batch = Pick<EngineUpdateAllResult, `updated` | `failed`>;

// The daemon's batch, or on a daemon older than it, the same engines one request at a time from here.
const updateAll = async (targets: readonly EngineRow[]): Promise<Batch> => {
    const current = sandboxScopeGuard();
    // compat(daemon<1.454.0): POST /engines/update-all, the daemon's own batch
    if (supportsRoute(`POST /engines/update-all`)) {
        const answer = await sandboxRaw(`POST /engines/update-all`, {});
        showView(current, answer.engines);
        return answer;
    }
    const updated: EngineRow[`id`][] = [];
    const failed: Batch[`failed`][number][] = [];
    for (const engine of targets) {
        try {
            await write(`POST /engines/update`, { id: engine.id });
            updated.push(engine.id);
        } catch (error) {
            failed.push({ id: engine.id, error: errorMessage(error) });
        }
    }
    return { updated, failed };
};

// The engines a batch could not update, named in the message, each with the daemon's reason in `detail`.
class BatchRefused extends Error {
    constructor(
        title: string,
        readonly detail: string,
    ) {
        super(title);
    }
}

// One engine's change, as its run under the engine's id.
const engineActions = (ops: Operations<void, NoticeModel>) => {
    const act = async (engine: EngineRow, tag: EngineAction, run: { what: string; done?: string; wrote: string; task: () => Promise<void> }): Promise<void> => {
        await ops.run(engine.id, {
            what: run.what,
            tag,
            failed: refusal(run.wrote),
            ...(run.done === undefined ? { quiet: true } : { done: () => run.done }),
            task: run.task,
        });
    };
    return {
        update: (engine: EngineRow): Promise<void> =>
            act(engine, `update`, {
                what: t(`sandbox.enginesCard.updatingEngine`, { label: engine.label }),
                done: t(`sandbox.useEngines.updated`, { label: engine.label }),
                wrote: t(`sandbox.useEngines.couldNotUpdate`, { label: engine.label }),
                task: () => write(`POST /engines/update`, { id: engine.id }),
            }),
        revert: (engine: EngineRow): Promise<void> =>
            act(engine, `revert`, {
                what: t(`sandbox.enginesCard.revertingEngine`, { label: engine.label }),
                done: t(`sandbox.useEngines.reverted`, { label: engine.label }),
                wrote: t(`sandbox.useEngines.couldNotRevert`, { label: engine.label }),
                task: () => write(`POST /engines/revert`, { id: engine.id }),
            }),
        // A settings write that lands at once: the picker shows it, so no receipt.
        setChannel: (engine: EngineRow, kind: `blessed` | `latest` | `pinned` | `image`): Promise<void> =>
            act(engine, `channel`, {
                what: t(`sandbox.useEngines.changingSource`, { label: engine.label }),
                wrote: t(`sandbox.useEngines.couldNotChangeSource`, { label: engine.label }),
                task: () => write(`POST /engines/channel`, channelInput(engine, kind)),
            }),
    };
};

// "Update all" as one run under `all`, naming every engine the batch could not update with the daemon's reason.
const runUpdateAll = async (ops: Operations<void, NoticeModel>, targets: readonly EngineRow[], engines: readonly EngineRow[]): Promise<void> => {
    if (targets.length === 0) {
        return;
    }
    const labelOf = (id: string): string => engines.find((engine) => engine.id === id)?.label ?? id;
    await ops.run(ALL, {
        what: t(`sandbox.enginesCard.updatingAgentEngines`),
        done: () => t(`sandbox.useEngines.allUpdated`),
        failed: (cause) =>
            cause instanceof BatchRefused ? { tone: `danger`, title: cause.message, detail: cause.detail } : refusal(t(`sandbox.useEngines.couldNotUpdateAll`))(cause),
        task: async () => {
            const { failed } = await updateAll(targets);
            if (failed.length > 0) {
                throw new BatchRefused(
                    t(`sandbox.useEngines.couldNotUpdate`, { label: failed.map((one) => labelOf(one.id)).join(`, `) }),
                    failed.map((one) => `${labelOf(one.id)}: ${one.error}`).join(`\n`),
                );
            }
        },
    });
};

export function useEngines() {
    const { query, loaded } = useSandboxQuery({
        queryKey: ENGINES_KEY,
        queryFn: () => sandboxRaw(`GET /engines`),
    });
    const view = computed<EnginesView | undefined>(() => query.data.value);
    const engines = computed<readonly EngineRow[]>(() => view.value?.engines ?? []);
    const ops = useOperations(SCOPE);

    // A boolean, not the ref: reaching through vue-query's object in a template doesn't unwrap it (see useEnvironment).
    const isFetching = computed<boolean>(() => query.isFetching.value);

    // Rows with an update waiting; derived here since the shell's own banner counts the same thing.
    const updatable = computed<readonly EngineRow[]>(() => engines.value.filter((engine: EngineRow) => engine.offered !== undefined));

    const pressed = (engine: EngineRow): EngineAction | undefined => {
        const run = ops.at(engine.id);
        return run?.state === `running` ? actionOf(run.tag) : undefined;
    };
    const updatingAll = computed(() => ops.at(ALL)?.state === `running`);

    const isEngineUpdating = (engine: EngineRow): boolean =>
        engine.installing === true || pressed(engine) === `update` || (updatingAll.value && engine.offered !== undefined);
    const isEngineReverting = (engine: EngineRow): boolean => pressed(engine) === `revert`;
    const isEngineBusy = (engine: EngineRow): boolean => isEngineUpdating(engine) || pressed(engine) !== undefined;
    const isAnyBusy = computed<boolean>(() => isFetching.value || ops.busy.value || engines.value.some((engine: EngineRow) => engine.installing));

    // The card's one notice line: the newest change's refusal, until another change starts.
    const actionNotice = computed<NoticeModel | undefined>(() => {
        const newest = ops.all.value.at(-1);
        return newest?.state === `failed` ? newest.failure : undefined;
    });

    const { update, revert, setChannel } = engineActions(ops);
    const updateAllEngines = (): Promise<void> => runUpdateAll(ops, updatable.value, engines.value);

    return {
        view,
        engines,
        updatable,
        query,
        isFetching,
        loaded,
        isAnyBusy,
        updatingAll,
        actionNotice,
        isEngineUpdating,
        isEngineReverting,
        isEngineBusy,
        setChannel,
        update,
        revert,
        updateAll: updateAllEngines,
    };
}
