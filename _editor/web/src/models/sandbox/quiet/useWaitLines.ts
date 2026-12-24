import { computed } from "vue";
import { useAuth } from "../../../client/auth/useAuth";
import { type QuietWait, waitLines } from "./holdLines";

/** How the daemon may name this reader among the people at the editor. */
export const useMyNames = () => {
    const { user } = useAuth();
    return computed((): readonly string[] => [user.value?.name, user.value?.email].filter((value): value is string => value !== undefined && value !== ``));
};

/** What a restart asked to wait is waiting on, a line each; none once it no longer waits. */
export const useWaitLines = (wait: () => (QuietWait & { readonly phase: string }) | undefined) => {
    const me = useMyNames();
    return computed(() => {
        const held = wait();
        return held?.phase === `waiting` ? waitLines(held, me.value, Date.now()) : [];
    });
};
