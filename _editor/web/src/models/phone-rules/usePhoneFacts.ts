import type { PhoneSummary } from "@intentic/sandbox-contract/schemas/phone";
import { computed, type MaybeRefOrGetter, toValue } from "vue";
import { useSandboxQuery } from "../../client/sandbox/useSandboxQuery";
import { PHONE_DOOR } from "../sandbox/devices/usePeerConnect";

/**
 * What a paired phone says of itself (its model, its system, its build, the apps on it), off the roster every other
 * reader of it shares. The roster is for whoever manages the sandbox, so nobody else's page asks for it.
 */
export const usePhoneFacts = (phone: MaybeRefOrGetter<string>, enabled: MaybeRefOrGetter<boolean>) => {
    const { query } = useSandboxQuery<PhoneSummary[]>({
        queryKey: PHONE_DOOR.family.of(),
        queryFn: async () => [...(await PHONE_DOOR.read())],
        enabled: computed(() => toValue(enabled)),
    });
    return computed(() => query.data.value?.find((each) => each.id === toValue(phone))?.facts);
};
