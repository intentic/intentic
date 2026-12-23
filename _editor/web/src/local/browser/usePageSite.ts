import type { BrowserPermission, PermissionSetting, SitePermissions } from "@intentic/sandbox-contract/schemas/browser-tools";
import { errorMessage } from "@intentic/base/errors";
import { computed, type Ref, ref, shallowRef } from "vue";
import type { LocalBrowserHost } from "../../app/environments/localHost";
import { siteOf, type SiteInfoTools } from "../../features/browsers/siteInfo/useSiteInfo";

// The padlock's popover over a page that runs here (features/browsers/siteInfo/SiteInfo.vue), answered by the app instead of
// a sandbox: what the site in front may use of this computer, and clearing what it keeps.
export const usePageSite = (host: Pick<LocalBrowserHost, `permissions` | `permit` | `clearSite`>, url: Ref<string | undefined>): SiteInfoTools => {
    const open = ref(false);
    const anchor = ref<HTMLElement>();
    const site = shallowRef<SitePermissions>();
    const error = ref<string>();
    const origin = computed(() => siteOf(url.value));

    const about = async (work: () => Promise<void>): Promise<void> => {
        error.value = undefined;
        try {
            await work();
        } catch (caught) {
            error.value = errorMessage(caught);
        }
    };
    const read = async (): Promise<void> => {
        site.value = { origin: origin.value ?? ``, permissions: [...(await host.permissions())], location: false };
    };

    return {
        open,
        anchor,
        origin,
        site,
        error,
        // Drawn once it is known what this computer has to give, so no row comes or goes under the pointer.
        show: (from) => {
            anchor.value = from;
            if (open.value) {
                open.value = false;
                return;
            }
            void about(read).then(() => (open.value = true));
        },
        set: (permission: BrowserPermission, setting: PermissionSetting) =>
            about(async () => {
                await host.permit(permission, setting);
                await read();
            }),
        clear: () =>
            about(async () => {
                await host.clearSite();
                open.value = false;
            }),
    };
};
