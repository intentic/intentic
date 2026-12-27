import { watch } from "vue";
import { useOwnSandbox } from "../../app/environments/presence/ownSandbox";
import { useSandbox } from "../../client/sandbox/useSandbox";

/**
 * The sandbox this PC came with is made by the app and not by a page, so no write of this page's puts it on the account's
 * list: once the app says it is there, a list without it is read again. For as long as the window stands.
 */
export const startOwnSandboxListing = (): void => {
    const own = useOwnSandbox();
    const { sandboxes, listAnswered, refresh } = useSandbox();
    watch(
        () => (own.value?.making === undefined ? own.value?.id : undefined),
        (id) => {
            // A list still on its way is the newest there is.
            if (id !== undefined && listAnswered.value && !sandboxes.value.some((box) => box.id === id && box.lastSeenAt !== null)) {
                // the page asks again by itself wherever it goes next
                refresh().catch(() => undefined);
            }
        },
        { immediate: true },
    );
};
