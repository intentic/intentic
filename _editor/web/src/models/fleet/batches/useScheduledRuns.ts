import { computed } from "vue";
import { rpcQuery } from "../../../client/sandbox/rpcQuery";
import { supportsRoute } from "../../../client/sandbox/useDaemonRoutes";
import { useSandboxQuery } from "../../../client/sandbox/useSandboxQuery";
import { type ScheduledRun, scheduledRuns } from "./upcoming";

/**
 * The runs automations have booked, the soonest first. Pushed with the automations, and read again by their own badge's
 * backstop, so it never goes stale by the clock: told to, it armed a timer after each of those reads on a board left open.
 */
export const useScheduledRuns = () => {
    const { query } = useSandboxQuery({ ...rpcQuery(`automations.list`), staleTime: Number.POSITIVE_INFINITY, enabled: () => supportsRoute(`automations.list`) });
    return { scheduled: computed<readonly ScheduledRun[]>(() => scheduledRuns(query.data.value?.automations ?? [])) };
};
