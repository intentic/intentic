import { computed, type MaybeRefOrGetter } from "vue";
import type { Conversation } from "../../../../models/conversations/session/conversation";
import { useRunners } from "../../../../models/sandbox/devices/useRunners";
import { useFleetAdvice } from "./fleetAdvice";
import { seatOf } from "./runnerSeats";
import { useRunnerUpdate } from "./runnerUpdate";

// This sandbox's runners as one chat could use them (runnerSeats.ts), for the composer's menu and the picker behind it.
// `wanted` holds the reads of how full they are to while somebody is looking.
export const useRunnerSeats = (of: MaybeRefOrGetter<Conversation>, wanted?: () => boolean) => {
    const { runners, error, refetch } = useRunners();
    const { advice } = useFleetAdvice(of, wanted);
    const update = useRunnerUpdate();
    const updating = computed(() => (update.last.value?.kind === `running` ? update.last.value.runner : undefined));
    const seats = computed(() =>
        runners.value.map((runner) =>
            seatOf(
                runner,
                advice.value?.machines.find((machine) => machine.runner === runner.id),
                updating.value === runner.id,
            ),
        ),
    );
    // A list that could not be read is said, never drawn as a sandbox with no runners.
    const unread = computed(() => error.value !== undefined && runners.value.length === 0);
    return { seats, advice, update, unread, retry: refetch };
};
