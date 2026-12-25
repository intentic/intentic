import type { Need, NeedAnswer } from "@intentic/sandbox-contract/schemas/needs";
import { t } from "@intentic/ui/i18n";
import { computed, type MaybeRefOrGetter, toValue } from "vue";
import type { NoticeModel } from "@intentic/ui";
import type { ConnectRun } from "../../models/capabilities/connect/connectRun";
import { useNeeds } from "../../models/needs/useNeeds";
import { type OperationReport, useOperationProgress, useOperations } from "../../workbench/operations/operations";

// A NEED IS ANSWERED ONCE, WHEREVER IT IS DRAWN. Its chat card and the inbox's detail draw the same answer and the daemon
// takes the first, so the answer in flight and how it ended belong to the need, in the operations ledger under its id,
// not to the card that was pressed: a card drawn again mid-answer (the chat scrolled, the inbox reopened) finds its
// buttons still held, and one drawn after a refusal still says why. The yes and "Not now" share the need, so neither
// can be pressed while the other runs.

/** The kind's yes, or the decline beside it. */
type NeedAct = `answer` | `decline`;

/** What a running yes tells its card: its output, and for one that connects something, which step it is on. */
type NeedReport = OperationReport<ConnectRun>;

interface NeedAnswerOptions {
    readonly failed: string | ((caught: unknown) => NoticeModel);
    readonly task: (report: NeedReport) => Promise<unknown>;
    /** Present tense for the receipt if it ends unwatched; the need's own title by default. */
    readonly what?: string;
    /** Which yes, where a kind offers several. */
    readonly tag?: string;
    /** The connection a yes makes or changes, as the first step it is on. */
    readonly progress?: ConnectRun;
}

export const useNeedAnswer = (need: MaybeRefOrGetter<Pick<Need, `id` | `title`>>) => {
    const ops = useOperations<void, NoticeModel, ConnectRun>(() => `needs/${toValue(need).id}`);
    const run = (act: NeedAct, { failed, task, what, tag, progress }: NeedAnswerOptions) =>
        ops.run(act, {
            what:
                what ??
                (act === `decline`
                    ? t(`needs.card.declining`, { title: toValue(need).title })
                    : t(`needs.card.answering`, { title: toValue(need).title })),
            failed,
            tag,
            progress,
            task: async (report) => {
                await task(report);
            },
        });
    return {
        /** Either act on this need is out. */
        busy: ops.busy,
        /** Why the yes was refused, until it is pressed again. */
        notice: computed(() => ops.at(`answer`)?.failure),
        /** The connection a yes is making, as the step it is on, while it runs. */
        run: computed(() => {
            const operation = ops.at(`answer`);
            return operation?.state === `running` ? operation.progress : undefined;
        }),
        meter: useOperationProgress(() => ops.at(`answer`)),
        /** The service was asked and said no, so nothing was accepted or saved: the yes can still go through without asking. */
        refused: computed(() => {
            const operation = ops.at(`answer`);
            return operation?.state === `failed` && operation.progress?.step === `check`;
        }),
        declineNotice: computed(() => ops.at(`decline`)?.failure),
        answer: (options: NeedAnswerOptions) => run(`answer`, options),
        decline: (options: NeedAnswerOptions) => run(`decline`, options),
    };
};

/**
 * The yes most kinds have, told to the daemon: `reply` is the answer, or what makes it. What the yes has to do first (a
 * contact made, a payment approved) happens in there, so a failure of it answers nothing and stays on the card.
 */
export const useNeedYes = (need: MaybeRefOrGetter<Pick<Need, `id` | `title`>>) => {
    const needs = useNeeds();
    const { busy, notice, answer } = useNeedAnswer(need);
    const yes = async (reply: NeedAnswer | (() => Promise<NeedAnswer>) = { kind: `approve` }, tag?: string): Promise<void> => {
        const { id } = toValue(need);
        await answer({
            tag,
            failed: t(`needs.card.couldNotAnswer`),
            task: async () => needs.answer.mutateAsync({ id, answer: typeof reply === `function` ? await reply() : reply }),
        });
    };
    return { busy, notice, yes };
};
