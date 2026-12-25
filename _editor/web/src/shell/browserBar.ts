import { useT } from "@intentic/ui/i18n";
import { computed, onBeforeUnmount, onMounted, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { announceBrowserBar, type BrowserBarItem, browserHasBar, onBrowserBar } from "../app/environments/presence/intenticBrowser";
import { activeSandboxId } from "../app/storage/activeSandbox";
import { here, isPage, page } from "../lib/routes/links";
import type { BuiltinCommand } from "../workbench/commands/builtinCommands";
import { runCommand } from "../workbench/commands/useCommands";

// WHAT A SANDBOX HAS ON INTENTIC BROWSER'S BAR, after its address (2026-12-25): the search over all of it, and its settings,
// which its logo opens where a rail draws one. Only what is wanted from every page of it and has no place of its own on the
// screen there: what a rail tile already says is not said again over it.

const SEARCH: BuiltinCommand = `workspace.goToAnything`;

/** Keeps them there while the shell is up; nothing anywhere else. */
export const useBrowserBar = (): void => {
    if (!browserHasBar()) {
        return;
    }
    const t = useT();
    const route = useRoute();
    const router = useRouter();
    const items = computed<readonly BrowserBarItem[]>(() =>
        activeSandboxId.value === undefined
            ? []
            : [
                  { id: `search`, icon: `search`, label: t(`ui.searchBar.search`), on: false },
                  { id: `settings`, icon: `sliders-h`, label: t(`shared.settings`), on: isPage(route, `sandboxSettings`) },
              ],
    );
    const press = (id: string): void => {
        if (id === `search`) {
            runCommand({ owner: `builtin`, command: SEARCH }, `menu`);
        } else if (id === `settings`) {
            void router.push(here(page.sandboxSettings()));
        }
    };
    let stop: (() => void) | undefined;
    onMounted(() => {
        stop = onBrowserBar(press);
        // By what they say: the route is read for one of them, and most of its changes change nothing there.
        watch(
            () => JSON.stringify(items.value),
            () => announceBrowserBar(items.value),
            { immediate: true },
        );
    });
    onBeforeUnmount(() => {
        stop?.();
        announceBrowserBar([]);
    });
};
