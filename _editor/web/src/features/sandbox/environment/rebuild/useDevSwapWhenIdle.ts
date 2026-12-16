import type { Environment } from "@intentic/sandbox-contract/schemas/environment";
import { usePollWhile } from "@intentic/ui/async";
import { computed } from "vue";
import { sandboxRaw } from "../../../../client/sandbox/sandboxRaw";
import { queryClient } from "../../../../lib/queryPersistence";
import { ENVIRONMENT_KEY, useEnvironment } from "../../../../models/sandbox/environment/useEnvironment";
import { pushesDomain } from "../../../../client/sandbox/daemon/runtimePushes";
import { onScreen } from "../../../../workbench/window/onScreen";

// "RESTART ONCE NO AGENT IS MID-TURN", for a checkout rebuild, as the page sees it. The rebuild holds at its swap gate and
// the sandbox lets it through (POST /environment/dev-swap-when-idle): the sandbox is what knows who is mid-turn, and it
// is still there when this page is closed or the phone holding it locks. The ask and the withdrawal are module doors,
// pulled by the rebuild's levers (devRebuildLevers.ts) rather than the card; the card reads the wait back off
// /environment, which the daemon's `environment` push reads again whenever the wait, or what it waits on, moves. A
// daemon that does not push it is asked again this often while one waits: the sandbox looks at its agents about as often.
const POLL_MS = 5_000;

// Each answer is the environment as it now stands, filed where the card reads it.
const told = async (answer: Promise<Environment>): Promise<void> => {
    queryClient.setQueryData(ENVIRONMENT_KEY, await answer);
};

/** Asks the sandbox to let the rebuild on `host` (the device whose gate it holds) through once no agent is mid-turn. */
export const askSwapWhenIdle = (host: string): Promise<void> => told(sandboxRaw(`POST /environment/dev-swap-when-idle`, { input: { host } }));

/** Takes that ask back, so the machine's own hold decides again. */
export const withdrawSwapWhenIdle = (): Promise<void> => told(sandboxRaw(`DELETE /environment/dev-swap-when-idle`));

/** Whether the sandbox holds such an ask now, as last read. */
export const swapWhenIdleAsked = (): boolean => queryClient.getQueryData<Environment>(ENVIRONMENT_KEY)?.devSwapWhenIdle !== undefined;

export function useDevSwapWhenIdle() {
    const { state, query } = useEnvironment();
    const wait = computed(() => state.value?.devSwapWhenIdle);

    // allow(product-polling): only for a daemon that does not push `environment`, and only while a wait is under way
    usePollWhile(() => wait.value?.phase === `waiting` && !pushesDomain(`environment`), {
        everyMs: POLL_MS,
        // Only a reading for the page: out of sight it waits, and the window coming back reads at once.
        visible: onScreen,
        check: async () => {
            await query.refetch();
        },
        immediate: false,
    });

    return { wait };
}
