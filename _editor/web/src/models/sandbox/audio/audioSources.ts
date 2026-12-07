import type { AudioSources } from "@intentic/sandbox-contract/schemas/audio";
import { computed, type MaybeRefOrGetter, toValue } from "vue";
import { useSandboxScope } from "../../../client/sandbox/scope/useSandboxScope";
import { useSandboxQuery } from "../../../client/sandbox/useSandboxQuery";
import { audioApiOf } from "./audioApi";

// What the sandbox may hear on every connected computer, granted or not (`audio.sources`), for a device page. The
// listing changes when a card switch flips (the page reads it again then, DeviceSound.vue), a session starts or stops
// (again, on the watch's frame), or a program starts or stops playing on the computer, which nothing tells the sandbox:
// a slow read while the page is open catches that.
const SOURCES_POLL_MS = 30_000;

export const useAudioSources = (enabled: MaybeRefOrGetter<boolean>) => {
    const scope = useSandboxScope();
    const api = audioApiOf(scope);
    const { query } = useSandboxQuery<AudioSources>(
        {
            queryKey: computed(() => scope.key(`audio.sources`)),
            queryFn: () => api.sources(),
            enabled: computed(() => toValue(enabled)),
            // allow(product-polling): a program starting or stopping sound on the owner's computer tells the sandbox nothing; only while the list is open
            refetchInterval: SOURCES_POLL_MS,
            // A refusal is the answer, said where the list would be; asking again at once says it twice.
            retry: false,
        },
        () => scope.at(),
    );
    return query;
};
