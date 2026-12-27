import { computed, type ComputedRef, type MaybeRefOrGetter, toValue } from "vue";
import { useAccess } from "../../../../client/sandbox/access/useAccess";
import { useCapabilities } from "../../../capabilities/useCapabilities";

// Whose screen may be opened, as each phone's card says it (its `remoteView` switch), for whoever may open one here.
// compat(daemon<1.478.0): a sandbox from before phones had a screen here writes no such switch on a phone's card.
const switches = (): ComputedRef<ReadonlyMap<string, unknown>> => {
    const { capabilities } = useCapabilities();
    const { can } = useAccess();
    return computed(
        () =>
            new Map(
                can(`remote.openScreen`)
                    ? capabilities.value.flatMap((card) => {
                          const view = card.kind === `phone` ? card.config[`remoteView`] : undefined;
                          return view === undefined ? [] : [[card.id, view] as const];
                      })
                    : [],
            ),
    );
};

/** The phones whose screen people may see now. */
export const phonesShown = (): ComputedRef<ReadonlySet<string>> => {
    const views = switches();
    return computed(() => new Set([...views.value].flatMap(([phone, view]) => (view === `on` ? [phone] : []))));
};

/** Whether a phone's screen has a place here at all, its switch on or still to turn on. */
export const usePhoneScreen = (phone: MaybeRefOrGetter<string>) => {
    const views = switches();
    return { offered: computed(() => views.value.has(toValue(phone))) };
};
