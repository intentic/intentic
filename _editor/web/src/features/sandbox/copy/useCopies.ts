import type { SandboxSummary } from "@intentic/api-contract";
import type { CopyItem, CopyJob, CopyPlan } from "@intentic/sandbox-contract/schemas/sandbox-copies";
import { errorMessage } from "@intentic/base/errors";
import type { NoticeModel } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { computed, type Ref } from "vue";
import { sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { rpcQuery } from "../../../client/sandbox/rpcQuery";
import { supportsRoute } from "../../../client/sandbox/useDaemonRoutes";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { useSandboxQuery } from "../../../client/sandbox/useSandboxQuery";
import { currentJob, jobGoing, lastEnded } from "../../../models/copies/copyJob";
import { planStale } from "../../../models/copies/copyPlan";
import { type CopyCalls, daemonCopyCalls, HereSilent, readPlan, type ReadingStep, SourceSilent, SourceTooOld } from "../../../models/copies/readPlan";
import { useOperation, useOperations } from "../../../workbench/operations/operations";

// THE COPY PAGE'S ONE READ AND ITS PRESSES. The read is the daemon's whole answer (the plan being looked at, the copies,
// who may copy from here), pushed as it moves; the presses live in the operations ledger, so leaving the page leaves them
// going and a failure is still there to be read. A copy itself is the daemon's, and goes on with every window closed.

/** A reading that failed: the sentence, and whether the other sandbox is only too old for it. */
export interface ReadingFailure {
    readonly notice: NoticeModel;
    readonly tooOld: boolean;
}

const READING = `workspace/copies/read`;
const PRESSES = `workspace/copies/press`;

const readingFailed =
    (name: string) =>
    (error: unknown): ReadingFailure => {
        if (error instanceof SourceTooOld) {
            return { tooOld: true, notice: { tone: `warning`, title: t(`sandbox.copy.tooOldThere`, { name }) } };
        }
        if (error instanceof HereSilent) {
            return { tooOld: false, notice: { tone: `danger`, title: t(`sandbox.copy.noAnswerHere`) } };
        }
        return {
            tooOld: false,
            notice:
                error instanceof SourceSilent
                    ? { tone: `danger`, title: t(`sandbox.copy.noAnswer`, { name }) }
                    : { tone: `danger`, title: t(`sandbox.copy.couldntRead`, { name }), detail: errorMessage(error) },
        };
    };

export const useCopies = (source: Ref<SandboxSummary | undefined>, calls: CopyCalls = daemonCopyCalls) => {
    // A sandbox from before copying has no such route; the page says so, with the way to update it.
    const available = computed(() => supportsRoute(`copies.state`));
    const { query, loaded, error } = useSandboxQuery({ ...rpcQuery(`copies.state`), enabled: available });
    const refresh = async (): Promise<void> => void (await query.refetch());

    const jobs = computed(() => query.data.value?.jobs ?? []);
    const job = computed(() => currentJob(jobs.value));
    const going = computed(() => job.value !== undefined && jobGoing(job.value));
    const held = computed(() => query.data.value?.plan);
    const reading = useOperation<CopyPlan, ReadingFailure, ReadingStep>(READING);
    // Only of the sandbox on the page: another picked meanwhile has its own.
    const read = computed(() => (reading.operation.value?.tag === source.value?.id ? reading.operation.value : undefined));
    // The plan of the sandbox on the page: the daemon holds one at a time, and it may be another's. One this page read of
    // it is its own whatever name it bears, or the page would read it again for ever.
    const plan = computed((): CopyPlan | undefined =>
        held.value !== undefined &&
        source.value !== undefined &&
        (held.value.from.sandboxId === source.value.id || held.value.token === read.value?.value?.token)
            ? held.value
            : undefined,
    );
    const stale = (): boolean => plan.value === undefined || planStale(plan.value, Date.now(), lastEnded(jobs.value));

    /** Reads what the other sandbox has. `asleep`: it is woken first and waited for. */
    const look = (from: Pick<SandboxSummary, `id` | `name`>, asleep: boolean): void =>
        void reading.start({
            what: t(`sandbox.copy.readingWhat`, { name: from.name }),
            tag: from.id,
            failed: readingFailed(from.name),
            quiet: true,
            busy: `queue`,
            task: async ({ signal, progress }) => {
                const answer = await readPlan(calls, { id: from.id, name: from.name, asleep }, signal, progress);
                await refresh();
                return answer;
            },
        });

    const presses = useOperations<unknown>(PRESSES);
    const press = async (sub: string, what: string, failed: string, task: () => Promise<unknown>): Promise<boolean> => {
        const ended = await presses.run(sub, {
            what,
            failed,
            quiet: true,
            task: async () => {
                await task();
                await refresh();
            },
        });
        return ended?.state === `done`;
    };

    const begin = (token: string, items: readonly CopyItem[], credentials: boolean): Promise<boolean> =>
        press(`start`, t(`sandbox.copy.starting`), t(`sandbox.copy.couldntStart`), () =>
            sandboxRpc.copies.start({ token, items: items.map((item) => item.id), credentials }),
        );

    const onJob = (act: `retry` | `undo` | `cancel`, failed: string, { id }: Pick<CopyJob, `id`>, items?: readonly string[]): Promise<boolean> =>
        press(`${act}/${items?.join(`,`) ?? ``}`, t(`sandbox.copy.title`), failed, () =>
            act === `cancel`
                ? sandboxRpc.copies.cancel({ job: id })
                : sandboxRpc.copies[act]({ job: id, ...(items === undefined ? {} : { items: [...items] }) }),
        );

    const { wake } = useSandbox();
    return {
        available,
        loaded,
        error,
        plan,
        stale,
        jobs,
        job,
        going,
        offers: computed(() => query.data.value?.offers ?? []),
        reading: read,
        look,
        begin,
        retry: (of: CopyJob, items?: readonly string[]) => onJob(`retry`, t(`sandbox.copy.couldntRetry`), of, items),
        undo: (of: CopyJob, items?: readonly string[]) => onJob(`undo`, t(`sandbox.copy.couldntUndo`), of, items),
        cancel: (of: CopyJob) => onJob(`cancel`, t(`sandbox.copy.couldntStop`), of),
        putAway: () => press(`dismiss`, t(`sandbox.copy.title`), t(`sandbox.copy.couldntPutAway`), () => sandboxRpc.copies.dismiss()),
        revoke: (offer: string) =>
            press(`revoke/${offer}`, t(`sandbox.copy.title`), t(`sandbox.copy.couldntStop`), () => sandboxRpc.copies.revoke({ offer })),
        wakeSource: (id: string) => press(`wake`, t(`sandbox.copy.title`), t(`sandbox.copy.couldntWake`), () => wake(id, `retry`)),
        /** Whether a press is on its way, for its button to say so. */
        pressing: (sub: string): boolean => presses.at(sub)?.state === `running`,
        /** The last press that failed, until the next one or until it is put away. */
        failure: computed(() => presses.all.value.findLast((each) => each.state === `failed`)?.failure),
        forgetFailures: (): void => {
            for (const each of presses.all.value) {
                if (each.state === `failed`) {
                    presses.dismiss(each.key.slice(`${PRESSES}/`.length));
                }
            }
        },
    };
};

export type Copies = ReturnType<typeof useCopies>;
