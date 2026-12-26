import { computed, type ComputedRef, shallowRef, watch } from "vue";
import type { LocalBrowserAct, LocalBrowserTab } from "../../../app/environments/localHost";
import { isSameSplit } from "./splitLayout";

/** How the tabs in front share the width: as the app has it, or as a divider under the reader's hand does, until the app does
 *  too. Of what a hand asks for while one ask is on its way, only the newest goes after it. */
export const useShares = (
    panes: ComputedRef<readonly LocalBrowserTab[]>,
    /** Answers once the app has done it, or would not. */
    act: (asked: LocalBrowserAct) => Promise<void>,
) => {
    const asked = shallowRef<{ readonly ids: string; readonly shares: readonly number[] }>();
    const kept = computed(() => panes.value.map((tab) => tab.share ?? 1));
    const idsOf = (tabs: readonly LocalBrowserTab[]): string => tabs.map((tab) => tab.id).join(` `);
    const shares = computed(() => (asked.value === undefined || asked.value.ids !== idsOf(panes.value) ? kept.value : asked.value.shares));

    let isSending = false;
    const send = async (): Promise<void> => {
        if (isSending) {
            return;
        }
        isSending = true;
        for (let sent; asked.value !== undefined && sent !== asked.value;) {
            sent = asked.value;
            const { shares: now } = sent;
            // oxlint-disable-next-line no-await-in-loop -- one after another is the point
            await act({ do: `share`, shares: panes.value.map((tab, at) => [tab.id, now[at] ?? 1]) });
        }
        isSending = false;
        if (asked.value !== undefined && isSameSplit(asked.value.shares, kept.value)) {
            asked.value = undefined;
        }
    };
    watch(kept, () => {
        if (!isSending) {
            asked.value = undefined;
        }
    });
    const share = (now: readonly number[]): void => {
        asked.value = { ids: idsOf(panes.value), shares: now };
        void send();
    };
    return { shares, share };
};
