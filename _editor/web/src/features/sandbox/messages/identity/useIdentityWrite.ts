import { sandboxScopeGuard, sandboxShallowRef } from "@intentic/extension-api";
import type { S2sRecoveryMinted } from "@intentic/sandbox-contract/schemas/s2s";
import { useMessagesApi } from "../../../../models/messages/messagesApi";
import { identityChanged } from "../../../../models/messages/useMessages";
import type { NoticeModel } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { computed } from "vue";
import { type QueryFamily, S2S_ME } from "../../../../lib/queryKeys";
import { queryClient } from "../../../../lib/queryPersistence";
import { operationKey, useOperation } from "../../../../workbench/operations/operations";

// Profile and Directory both save the whole card. Hold that one subject until the shared query has the
// answer, even when the press started in Add contact and the next reader is in Settings.
type Subject = `listing` | `domains` | `security` | `recovery` | `platforms`;
const identityWork = operationKey<void>()((subject: Subject) => `messages/identity/${subject}`);

export const useIdentityWrite = (subject: Subject) => {
    const work = useOperation(identityWork(subject));
    const busy = computed(() => (work.busy.value ? work.operation.value?.tag : undefined));
    const run = async <Answer>(
        tag: string,
        task: () => Promise<Answer | undefined>,
        failed: string | ((error: unknown) => NoticeModel),
        into: QueryFamily = S2S_ME,
        what = t(`ui.action.save`),
    ): Promise<boolean> => {
        const current = sandboxScopeGuard();
        const ended = await work.run({
            what,
            tag,
            failed,
            task: async () => {
                const answer = await task();
                if (answer !== undefined && current()) {
                    queryClient.setQueryData(into.of(), answer);
                }
            },
        });
        return ended?.state === `done`;
    };
    // The write `notice` refuses, for the parts that share a subject and each say only their own.
    const refused = computed(() => (work.failure.value === undefined ? undefined : work.operation.value?.tag));
    return { busy, notice: work.failure, refused, dismiss: work.dismiss, run };
};

// Only this window may show a minted secret. The operation shares its status and failure, never its result.
const minted = sandboxShallowRef<S2sRecoveryMinted | undefined>(() => undefined);

export const useRecovery = () => {
    const api = useMessagesApi();
    const { run, busy, notice } = useIdentityWrite(`recovery`);
    const mint = () => {
        const current = sandboxScopeGuard();
        return run(
            `mint`,
            async () => {
                const answer = await api.mintRecovery();
                if (current()) {
                    minted.value = answer;
                    await identityChanged();
                }
                return undefined;
            },
            t(`sandbox.messages.recovery.mintFailed`),
            S2S_ME,
            t(`sandbox.messages.recovery.make`),
        );
    };
    const recover = (secret: string) => run(`recover`, () => api.recover(secret), t(`sandbox.messages.recovery.recoverFailed`), S2S_ME, t(`sandbox.messages.recovery.recover`));
    return { busy, notice, mint, minted, recover };
};
