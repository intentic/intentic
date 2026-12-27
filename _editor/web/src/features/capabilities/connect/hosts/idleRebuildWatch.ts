import type { HostedBuildStatus } from "@intentic/api-contract";
import { HOSTED_REBUILD_HOST } from "@intentic/sandbox-contract/schemas/environment";
import { noticeFrom, usePollWhile } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { onScopeDispose, watch } from "vue";
import { activeSandboxId } from "../../../../app/storage/activeSandbox";
import { useSandbox } from "../../../../client/sandbox/useSandbox";
import { queryClient } from "../../../../lib/queryPersistence";
import { useAgents } from "../../../../models/fleet/useAgents";
import { hostedBuildKey } from "../../../../models/sandbox/environment/hostedBuildKey";
import { runOperation } from "../../../../workbench/operations/operations";
import { onScreen } from "../../../../workbench/window/onScreen";
import { quietOf, workingWords } from "./recreateWords";
import { followSwap, SWAP, type SwapEnd } from "./sandboxSwap";
import { useRebuildWhenIdle } from "./useRebuildWhenIdle";

// /environment also tells a newly loaded editor about a rebuild the daemon started while the page was closed.
// There is no stream here. Either the device answers the daemon, or the sandbox goes quiet and returns on the new build.
export const startIdleRebuildWatch = (): void => {
    const { refresh } = useAgents();
    const { reachable } = useSandbox();
    const { wait, slug, followWait } = useRebuildWhenIdle();
    followWait();
    followHostedBuild(wait);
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
            const request = wait.value;
            if (phase !== `rebuilding` || live === true || request?.host === HOSTED_REBUILD_HOST) {
                if (!down || phase === `failed`) {
                    finish?.(phase === `failed` ? (request?.message ?? t(`capabilities.hostRecreate.idleRebuildFailed`)) : undefined);
                }
                return;
            }
            if (box === undefined || request === undefined) {
                return;
            }
            const what = workingWords(`Rebuild`);
            void runOperation(SWAP(box), {
                what,
                tag: `Rebuild`,
                failed: (error) => noticeFrom(error, t(`capabilities.hostRecreate.idleRebuildFailed`)),
                quietWhen: () => !watching,
                endsInRestart: { quiet: quietOf(`Rebuild`) },
                task: async (report) => {
                    const answer = Promise.withResolvers<SwapEnd>();
                    const follow = followSwap(request.hash, {
                        reachable: () => (watching ? reachable.value : undefined),
                        // The device narrates to the daemon alone.
                        work: `silent`,
                        moved: (at) => {
                            down = at.wentDown;
                            report.progress({ at });
                        },
                    });
                    finish = (failure) => {
                        follow.stop();
                        if (failure === undefined) {
                            answer.resolve({ said: `` });
                        } else {
                            answer.reject(new Error(failure));
                        }
                    };
                    try {
                        const end = await Promise.race([answer.promise, follow.landed]);
                        if (`landed` in end && watching) {
                            void refresh();
                        }
                        return end;
                    } finally {
                        finish = undefined;
                        follow.stop();
                    }
                },
            });
        },
        { immediate: true },
    );
};

// A HOSTED sandbox's held rebuild is the platform's build once it starts (host HOSTED_REBUILD_HOST): the sandbox keeps
// working through a build that outlasts a swap's patience, and the build status follows it to the swap and onto the
// restart ledger (useHostedBuild, held at the root by restartWatch.ts). The platform pushes nothing to a page, so this
// asks for that status until it names the build the sandbox started; the status's own poll takes over from there.
const followHostedBuild = (wait: ReturnType<typeof useRebuildWhenIdle>[`wait`]): void => {
    // allow(product-polling): only while a hosted sandbox's own rebuild is starting, until the platform's status names it
    usePollWhile(() => wait.value?.host === HOSTED_REBUILD_HOST && wait.value.phase === `rebuilding` && activeSandboxId.value !== undefined, {
        everyMs: 5_000,
        visible: onScreen,
        check: async () => {
            const sandbox = activeSandboxId.value;
            const hash = wait.value?.hash;
            if (sandbox === undefined || hash === undefined) {
                return true;
            }
            await queryClient.invalidateQueries({ queryKey: hostedBuildKey(sandbox) });
            const known = queryClient.getQueryData<HostedBuildStatus>(hostedBuildKey(sandbox))?.build;
            return known?.hash === hash && known.state !== `failed`;
        },
    });
};
