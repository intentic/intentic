import { NO_SCREEN_BROWSER_ACCESS, type ScreenBrowserAccess, type ScreenBrowserAnswer, screenBrowserSite } from "@intentic/sandbox-contract/schemas/screen-browser";
import type { NoticeModel } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { computed, type MaybeRefOrGetter, ref, shallowRef, toValue } from "vue";
import { rpcQuery } from "../../../../client/sandbox/rpcQuery";
import { sandboxRpc } from "../../../../client/sandbox/sandboxRpc";
import { useSandboxQuery } from "../../../../client/sandbox/useSandboxQuery";
import { rpcKey } from "../../../../lib/queryKeys";
import { queryClient } from "../../../../lib/queryPersistence";

// The sites the owner lets this sandbox's agents use in the browser it shows on their own screen (sandbox
// browser/tools/apps/screen-browser-sites.ts), and the pause that takes all of them back at once. The owner's alone: the
// daemon floors both routes at owner, so `enabled` holds the read for anyone else. A write is the whole list, answered as
// stored, which replaces the read at once; an agent attached to that browser is told by the daemon, not by this page.

// What a press may change: one more site, one fewer, or the pause.
export type ScreenBrowserChange = { readonly kind: `add`; readonly site: string } | { readonly kind: `remove`; readonly site: string } | { readonly kind: `pause`; readonly paused: boolean };

// Why a typed site was not added, before anything is sent.
export type SiteProblem = { readonly kind: `notASite`; readonly value: string } | { readonly kind: `already`; readonly site: string };

/** The site a typed value names, or why it cannot be added to `current`. */
export const siteToAdd = (current: ScreenBrowserAccess, typed: string): { readonly site: string } | SiteProblem => {
    const site = screenBrowserSite(typed);
    if (site === undefined) {
        return { kind: `notASite`, value: typed.trim() };
    }
    return current.sites.some((entry) => entry.site === site) ? { kind: `already`, site } : { site };
};

/** The whole write a change makes of the list as it stands. */
export const writeOf = (current: ScreenBrowserAccess, change: ScreenBrowserChange) => {
    const sites = current.sites.map((entry) => entry.site);
    if (change.kind === `pause`) {
        return { paused: change.paused, sites };
    }
    // A new site leads, as the list shows the newest first.
    return { paused: current.paused, sites: change.kind === `add` ? [change.site, ...sites] : sites.filter((site) => site !== change.site) };
};

/** Whether the page has a browser to talk about: one was opened on the owner's screen, or a choice about it stands. Before
 * that no agent can meet the list, and "agents can't use this browser" would read as the owner's own or the agents'. A
 * daemon from before `opened` cannot say, and its refusals send the owner here, so there the list is shown. */
export const hasScreenBrowser = (access: ScreenBrowserAnswer | undefined): boolean =>
    // allow(compat-untagged): `opened` ships after v1.468.0, in a release not yet tagged to name here
    access !== undefined && (access.opened !== false || access.paused || access.sites.length > 0);

export function useScreenBrowserAccess(enabled: MaybeRefOrGetter<boolean>) {
    const { query, error, loaded } = useSandboxQuery({ ...rpcQuery(`system.screenBrowserAccess`), enabled: computed(() => toValue(enabled)) });
    const access = computed<ScreenBrowserAnswer | undefined>(() => query.data.value);
    const busy = ref(false);
    const notice = shallowRef<NoticeModel>();
    // One write at a time, its refusal said under the list; true once the daemon stored it.
    const change = async (next: ScreenBrowserChange, failed: string): Promise<boolean> => {
        if (busy.value) {
            return false;
        }
        busy.value = true;
        notice.value = undefined;
        try {
            const stored = await sandboxRpc.system.setScreenBrowserAccess(writeOf(access.value ?? NO_SCREEN_BROWSER_ACCESS, next));
            queryClient.setQueryData(rpcKey(`system.screenBrowserAccess`), stored);
            return true;
        } catch (refused) {
            notice.value = noticeFrom(refused, failed);
            return false;
        } finally {
            busy.value = false;
        }
    };
    return { access, loaded, busy, notice, change, error };
}
