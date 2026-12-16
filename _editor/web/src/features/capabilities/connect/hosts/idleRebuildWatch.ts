import { noticeFrom } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { onScopeDispose, watch } from "vue";
import { useSandboxScope } from "../../../../client/sandbox/scope/useSandboxScope";
import { useAgents } from "../../../../models/fleet/useAgents";
import { expectRestart } from "../../../../models/sandbox/live/sandboxRestart";
import { runOperation } from "../../../../workbench/operations/operations";
import { quietOf, workingWords } from "./recreateWords";
import { SWAP, standing } from "./sandboxSwap";
import { followSwap, type SwapEnd } from "./swapFollow";
import { useRebuildWhenIdle } from "./useRebuildWhenIdle";

// /environment also tells a newly loaded editor about a rebuild the daemon started while the page was closed.
// There is no stream here. Either the device answers the daemon, or the sandbox goes quiet and returns on the new build.
export const startIdleRebuildWatch = (scope = useSandboxScope()): void => {
    const { refresh } = useAgents();
    const { wait, slug, followWait } = useRebuildWhenIdle();
    followWait();
    let finish: ((failure?: string) => void) | undefined;
    let down = false;
    let watching = true;
    onScopeDispose(() => {
        watching = false;
        finish?.();
    });
    watch(
        [slug, () => wait.value?.phase, () => wait.value?.live, () => wait.value?.requestedAt],
        ([box, phase, live]) => {
            const sandbox = scope.id.value;
            const request = wait.value;
            if (phase !== `rebuilding` || live === true) {
                if (!down || phase === `failed`) {
                    finish?.(phase === `failed` ? (request?.message ?? t(`capabilities.hostRecreate.idleRebuildFailed`)) : undefined);
                }
                return;
            }
            if (box === undefined || sandbox === undefined || request === undefined) {
                return;
            }
            const what = workingWords(`Rebuild`);
            void runOperation(SWAP(box), {
                what,
                tag: `Rebuild`,
                failed: (error) => noticeFrom(error, t(`capabilities.hostRecreate.idleRebuildFailed`)),
                quietWhen: () => !watching,
                task: async (report) => {
                    const answer = Promise.withResolvers<SwapEnd>();
                    const release = expectRestart({ sandbox, id: `recreate`, what, quiet: quietOf(`Rebuild`), untilAnswered: true });
                    const follow = followSwap({
                        reachable: () => scope.reachable.value,
                        here: () => watching,
                        verdict: standing(request.hash),
                        streaming: false,
                        progress: (now) => {
                            down = now.wentDown;
                            report.progress(now);
                        },
                    });
                    finish = (failure) => {
                        release();
                        follow.stop();
                        if (failure === undefined) {
                            answer.resolve({ said: `` });
                        } else {
                            answer.reject(new Error(failure));
                        }
                    };
                    try {
                        const end = await Promise.race([answer.promise, follow.landed.then((): SwapEnd => ({ landed: true }))]);
                        if (`landed` in end && watching) {
                            void refresh();
                        }
                        return end;
                    } finally {
                        finish = undefined;
                        follow.stop();
                        release();
                    }
                },
            });
        },
        { immediate: true },
    );
};
