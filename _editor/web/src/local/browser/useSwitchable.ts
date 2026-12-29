import { computed, type ComputedRef, shallowRef } from "vue";
import type { LocalBrowserHost, LocalBrowserState, LocalBrowserTab } from "../../app/environments/localHost";
import type { TabCandidate } from "../../features/browsers/omnibox/rank";
import { pageOf } from "./localTabs";

/** The open pages to go to rather than open again, in the order of the strips, this window's first: those signed in as the one
 *  in front is, since the same site with another account is not the page that is meant. A sandbox is found by its name
 *  instead, open or not. What the other windows have is asked for by `look`, as the reader comes to a field, and changes
 *  nothing while they write. */
export const useSwitchable = (
    host: Pick<LocalBrowserHost, `elsewhere`>,
    state: () => LocalBrowserState | undefined,
): { readonly switchable: ComputedRef<readonly TabCandidate[]>; readonly look: () => Promise<void> } => {
    const elsewhere = shallowRef<readonly LocalBrowserTab[]>([]);
    const switchable = computed(() => {
        const { tabs = [], active } = state() ?? {};
        const account = tabs.find((tab) => tab.id === active)?.account;
        return [...tabs.filter((tab) => tab.id !== active), ...elsewhere.value]
            .filter((tab) => tab.drawn !== `editor` && tab.program === undefined && tab.account === account)
            .map((tab) => pageOf(tab, null))
            .filter((other) => other.url !== ``)
            .map((other) => ({ session: ``, pageId: other.id, url: other.url, title: other.title, favicon: other.favicon }));
    });
    return {
        switchable,
        look: async () => {
            elsewhere.value = await host.elsewhere();
        },
    };
};
