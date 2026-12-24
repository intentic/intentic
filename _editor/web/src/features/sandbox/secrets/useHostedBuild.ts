import type { HostedBuildState, HostedBuildStatus } from "@intentic/api-contract";
import { SWAP_WINDOW_MS } from "@intentic/sandbox-contract/models/needs-you/hosted-build-phase";
import { useQuery, useQueryClient } from "@tanstack/vue-query";
import { computed, onScopeDispose, watch } from "vue";
import { hubWorkKey } from "../../../workbench/operations/hubSection";
import { followReturn, type ReturnFollow } from "../../../workbench/operations/followReturn";
import { holdOperation } from "../../../workbench/operations/operations";
import { activeSandboxId } from "../../../app/storage/activeSandbox";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { apiClient } from "../../../lib/useApi";
import { hostedBuildKey } from "../../../models/sandbox/environment/hostedBuildKey";
import { rpcPrefix } from "../../../lib/queryKeys";
import { ENVIRONMENT_KEY } from "../../../models/sandbox/environment/useEnvironment";
import { t } from "@intentic/ui/i18n";
import { standing } from "../../capabilities/connect/hosts/sandboxSwap";

// A hosted sandbox's environment build, as followed by the Environment card: the platform builds the overlay
// since there is no local host to run `ic sandbox rebuild`. Polls every 5s only while a build is in flight; keyed under
// `sandbox` so the persisted cache never retains a build log.
const POLL_MS = 5_000;

// Whether the platform is swapping the sandbox onto a build it finished. `built` is a resting state, true of the last
// successful build for as long as it stands; without a window, opening this screen a week later would announce a restart
// that happened a week ago.
const swapping = (state: HostedBuildState | undefined, applied: string | null | undefined): boolean => {
    if (state?.state !== `built` || applied !== state.hash || state.finishedAt === undefined) {
        return false;
    }
    const finished = Date.parse(state.finishedAt);
    return Number.isFinite(finished) && Date.now() - finished < SWAP_WINDOW_MS;
};

type HostedBuilds = Pick<typeof apiClient.sandbox, `hostedBuildStatus` | `hostedRebuild`>;

export function useHostedBuild(sandboxId: () => string | undefined, api: HostedBuilds = apiClient.sandbox) {
    const queryClient = useQueryClient();
    const key = computed(() => hostedBuildKey(sandboxId() ?? ``));
    const query = useQuery({
        queryKey: key,
        queryFn: async (): Promise<HostedBuildStatus> => api.hostedBuildStatus({ sandboxId: sandboxId() ?? `` }),
        enabled: computed(() => sandboxId() !== undefined),
        // allow(product-polling): a hosted build runs on the platform, which pushes nothing to a page; only while it builds
        refetchInterval: (current) => (current.state.data?.build?.state === `building` ? POLL_MS : false),
    });
    const build = computed(() => query.data.value?.build ?? undefined);
    const applied = computed(() => query.data.value?.applied ?? undefined);

    // Re-fetches the environment query when a build finishes, since `applied` comes from the daemon, not this build
    // status.
    watch(
        () => build.value?.state,
        (state, previous) => {
            if (previous === `building` && state !== `building`) {
                void queryClient.invalidateQueries({ queryKey: ENVIRONMENT_KEY });
            }
        },
    );

    // Sends the content as shown; the platform recomputes the hash itself.
    const rebuild = async (hash: string, content: string): Promise<HostedBuildState> => {
        const id = sandboxId();
        if (id === undefined) {
            throw new Error(`no sandbox is active`);
        }
        const state = await api.hostedRebuild({ sandboxId: id, hash, content });
        queryClient.setQueryData<HostedBuildStatus>(hostedBuildKey(id), (current) => ({ build: state, applied: current?.applied ?? null }));
        // "Rebuild needed" ends with this press: the daemon hears nothing of a build the platform was asked for.
        void queryClient.invalidateQueries({ queryKey: rpcPrefix(`system.needsYou`) });
        return state;
    };

    return { build, applied, rebuild, isLoading: computed(() => query.isLoading.value) };
}

/**
 * A hosted build as a run, for the session (restartWatch.ts), marking the Environment row while it goes: the build, which
 * interrupts nothing and which only the platform's status tells of, then the platform swapping this sandbox onto the
 * image it made, a restart nothing in this browser is told has begun. It is over once the sandbox answers on that image,
 * or was given the time a swap takes; the card says a build that never got there by its own clock (hosted-build-phase.ts).
 */
export const followHostedBuild = (sandboxId: () => string | undefined, api?: HostedBuilds): void => {
    const { build, applied } = useHostedBuild(sandboxId, api);
    const { reachable } = useSandbox();
    let going: { readonly id: string; readonly follow: ReturnFollow<boolean>; readonly end: () => void } | undefined;
    const start = (id: string, hash: string): NonNullable<typeof going> => {
        const stands = standing(hash);
        const says = (over: boolean) => {
            const what = over ? t(`sandbox.useHostedBuild.restartingOntoNewEnvironment`) : t(`sandbox.useHostedBuild.buildingEnvironment`);
            return { what, endsInRestart: { quiet: { title: what, detail: t(`common.restartQuiet.detail`) } } };
        };
        const run = holdOperation(`sandbox/${id}/hosted-build`, says(false), { hub: hubWorkKey(`sandbox`, `environment`) });
        const follow = followReturn<boolean>({
            reachable: () => (activeSandboxId.value === id ? reachable.value : undefined),
            work: `silent`,
            patience: { leaving: SWAP_WINDOW_MS },
            moved: ({ work }) => run.facts(says(work === `over`)),
            landed: async (at) => (at.phase !== `working` && (await stands(at)) === `landed` ? true : undefined),
            // A sandbox can sleep and wake while the platform builds, for as long as that takes.
            gaveUp: ({ work }) => (work === `over` ? false : undefined),
        });
        void follow.ended.then(() => run.end());
        const end = (): void => {
            follow.stop();
            run.end();
        };
        return { id, follow, end };
    };
    const letGo = (): void => {
        going?.end();
        going = undefined;
    };
    watch(
        [sandboxId, () => (build.value?.state === `building` || swapping(build.value, applied.value) ? build.value?.hash : undefined), () => build.value?.state] as const,
        ([id, hash, state]) => {
            if (id === undefined || hash === undefined || going?.id !== id) {
                letGo();
            }
            if (id === undefined || hash === undefined) {
                return;
            }
            going ??= start(id, hash);
            if (state === `built`) {
                going.follow.over();
            }
        },
        { immediate: true },
    );
    onScopeDispose(letGo);
};
