import { computed, effectScope, watch } from "vue";
import { rpcQuery } from "./rpcQuery";
import { useSandboxQuery } from "./useSandboxQuery";
import { supportsRoute } from "./useDaemonRoutes";
import { rpcKey } from "../../lib/queryKeys";
import { queryClient } from "../../lib/queryPersistence";
import { adoptSandboxMode } from "../../app/useAudience";

// Reads the words off the sandbox: its mode decides them for everyone on it (`settings.audience`), plain on a hands-off
// sandbox and git's own on a hands-on one, and this window wears them. Nothing is sent: the words are nobody's choice.
// Started once per window (main.ts).

// A daemon older than the route is never asked: this browser's last words stay on screen there.
// compat(daemon<1.318.0): the settings.audience route
const daemonSays = (): boolean => supportsRoute(`settings.audience`);

const audienceKey = rpcKey(`settings.audience`);

/** Read the words again, after something that changes them for everyone: the sandbox's mode switched. */
export const refreshSandboxWords = (): Promise<void> => queryClient.invalidateQueries({ queryKey: audienceKey });

let started = false;

export const startAudienceSync = (): void => {
    if (started) {
        return;
    }
    started = true;
    // Detached: the read lives as long as the window, not as long as whichever screen first asked for words.
    effectScope(true).run(() => {
        const { query } = useSandboxQuery({ ...rpcQuery(`settings.audience`, undefined, { background: true }), enabled: computed(daemonSays) });
        watch(
            () => query.data.value,
            // compat(daemon<1.395.0): the audience read's `mode` field; a daemon without it runs hands-on, and reads so.
            (said) => {
                if (said !== undefined) {
                    adoptSandboxMode(said.mode);
                }
            },
            { immediate: true },
        );
    });
};
