import { errorMessage } from "@intentic/base/errors";
import { ref, shallowRef } from "vue";
import { useCameraApi } from "../../../models/sandbox/camera/cameraApi";

// A watching session's Stop, for anyone who sees the sandbox: one press per session at a time, and the daemon's refusal
// in its own words. The session leaving the running list is the watch's to show (watchingWatch.ts), not this press's.

export const useWatchingStop = () => {
    const api = useCameraApi();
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
