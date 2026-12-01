import type { NoticeModel } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { ref, shallowRef } from "vue";
import { type QueryFamily, S2S_ME } from "../../../../lib/queryKeys";
import { queryClient } from "../../../../lib/queryPersistence";

// One write to this sandbox's identity at a time, its refusal said where it was pressed: each answers the identity (or,
// for the directory listing, the listing) as it now stands, which replaces the shared entry at once, so every part
// reading it agrees without reading it again.

export const useIdentityWrite = () => {
    const busy = ref<string>();
    const notice = shallowRef<NoticeModel>();
    const run = async <Answer>(what: string, task: () => Promise<Answer | undefined>, failed: string, into: QueryFamily = S2S_ME): Promise<boolean> => {
        if (busy.value !== undefined) {
            return false;
        }
        busy.value = what;
        notice.value = undefined;
        try {
            const answer = await task();
            if (answer !== undefined) {
                queryClient.setQueryData(into.of(), answer);
            }
            return true;
        } catch (error) {
            notice.value = noticeFrom(error, failed);
            return false;
        } finally {
            busy.value = undefined;
        }
    };
    return { busy, notice, run };
};
