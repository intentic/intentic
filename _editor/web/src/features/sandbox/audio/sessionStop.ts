import { errorMessage } from "@intentic/base/errors";
import { ref, shallowRef } from "vue";
import { useAudioApi } from "../../../models/sandbox/audio/audioApi";

// A listening session's Stop, for anyone who sees the sandbox: one press per session at a time, and the daemon's refusal
// in its own words. The session leaving the list is the watch's to show (listeningWatch.ts), not this press's.

export const useSessionStop = () => {
    const api = useAudioApi();
    const stopping = shallowRef<ReadonlySet<string>>(new Set());
    const failure = ref<string | undefined>();
    const stop = async (id: string): Promise<void> => {
        if (stopping.value.has(id)) {
            return;
        }
        failure.value = undefined;
        stopping.value = new Set([...stopping.value, id]);
        try {
            await api.stop(id);
        } catch (error) {
            failure.value = errorMessage(error);
        } finally {
            stopping.value = new Set([...stopping.value].filter((held) => held !== id));
        }
    };
    return { stopping, failure, stop };
};
