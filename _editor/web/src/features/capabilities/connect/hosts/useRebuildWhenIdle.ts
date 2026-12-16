import { sandboxScopeGuard } from "@intentic/extension-api";
import type { Environment } from "@intentic/sandbox-contract/schemas/environment";
import { useQueryClient } from "@tanstack/vue-query";
import { usePollWhile } from "@intentic/ui/async";
import { computed } from "vue";
import { sandboxRaw } from "../../../../client/sandbox/sandboxRaw";
import { ENVIRONMENT_KEY, useEnvironment } from "../../../../models/sandbox/environment/useEnvironment";
import { pushesDomain } from "../../../../client/sandbox/daemon/runtimePushes";
import { onScreen } from "../../../../workbench/window/onScreen";

// "REBUILD WHEN THEY'RE IDLE", as the page sees it. The wait itself is the sandbox's (POST /environment/rebuild-when-idle),
// so a page closed or a phone locked meanwhile loses nothing; this only asks, withdraws, and reads it back off
// /environment, which the daemon's `environment` push reads again whenever the wait, or what it waits on, moves. A daemon
// that does not push it is asked again this often while a wait is under way: the sandbox checks its agents about as often.
const POLL_MS = 5_000;

export function useRebuildWhenIdle() {
    const queryClient = useQueryClient();
    const { state, query, slug } = useEnvironment();
    // What the sandbox holds, if anything; absent too from one that cannot wait.
    const wait = computed(() => state.value?.rebuildWhenIdle);
    // Whether the sandbox can wait for its agents and resume what a restart cuts; an older one offers neither.
    const supported = computed(() => state.value?.waitsForAgents === true);

    // Re-read while the wait moves along, only from a daemon that does not push `environment`.
    // allow(product-polling): only for a daemon that does not push `environment`, and only while a wait is under way
    const followWait = () => usePollWhile(() => (wait.value?.phase === `waiting` || wait.value?.phase === `rebuilding`) && !pushesDomain(`environment`), {
        everyMs: POLL_MS,
        // Only a reading for the page: out of sight it waits, and the window coming back reads at once.
        visible: onScreen,
        check: async () => {
            await query.refetch();
        },
        immediate: false,
    });

    const send = async (answer: Promise<Environment>): Promise<void> => {
        const current = sandboxScopeGuard();
        const environment = await answer;
        if (current()) {
            queryClient.setQueryData(ENVIRONMENT_KEY, environment);
        }
    };
    // The approved overlay to build, and the device that builds it; `live`, put into the running sandbox at once instead
    // (`ic sandbox apply`), which restarts nothing and so waits for nobody.
    const ask = (host: string, hash: string, live = false): Promise<void> =>
        send(sandboxRaw(`POST /environment/rebuild-when-idle`, { input: live ? { host, hash, live } : { host, hash } }));
    const cancel = (): Promise<void> => send(sandboxRaw(`DELETE /environment/rebuild-when-idle`));

    return { wait, slug, supported, ask, cancel, followWait };
}
