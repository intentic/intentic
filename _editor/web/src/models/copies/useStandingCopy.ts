import type { CopyJob } from "@intentic/sandbox-contract/schemas/sandbox-copies";
import { computed, type ComputedRef, type Ref } from "vue";
import { rpcQuery } from "../../client/sandbox/rpcQuery";
import { supportsRoute } from "../../client/sandbox/useDaemonRoutes";
import { useSandboxQuery } from "../../client/sandbox/useSandboxQuery";
import { currentJob, jobGoing } from "./copyJob";

// THE COPY INTO THIS SANDBOX, FOR THE PLACES THAT ONLY SPEAK OF IT: a new sandbox's first screen, Environment's row and its
// mark in the settings index. The copy page reads the same answer with the presses on it (features/sandbox/copy/useCopies.ts).

export interface StandingCopy {
    /** Whether the daemon has answered: until then there is no telling that nothing was copied. */
    readonly answered: ComputedRef<boolean>;
    /** The one under way, else the last to end that nobody has put away. */
    readonly job: ComputedRef<CopyJob | undefined>;
    /** The same, while it goes on. */
    readonly going: ComputedRef<CopyJob | undefined>;
}

/** Nothing is asked while `wanted` says no, nor of a sandbox from before copying. */
export const useStandingCopy = (wanted: Readonly<Ref<boolean>>): StandingCopy => {
    const enabled = computed(() => wanted.value && supportsRoute(`copies.state`));
    const { query } = useSandboxQuery({ ...rpcQuery(`copies.state`), enabled });
    const jobs = computed(() => (enabled.value ? query.data.value?.jobs : undefined));
    const job = computed(() => currentJob(jobs.value ?? []));
    return {
        answered: computed(() => jobs.value !== undefined),
        job,
        going: computed(() => (job.value !== undefined && jobGoing(job.value) ? job.value : undefined)),
    };
};
