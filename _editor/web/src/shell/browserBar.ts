import { useT } from "@intentic/ui/i18n";
import { computed, onBeforeUnmount, onMounted, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { announceBrowserBar, browserHasBar, onBrowserBar } from "../app/environments/presence/intenticBrowser";
import { activeSandboxId } from "../app/storage/activeSandbox";
import { here, isPage, page } from "../lib/routes/links";
import { type BarControl, barControls, barHasControls, carryOut, itemOf } from "../workbench/bar/barControls";
import type { BuiltinCommand } from "../workbench/commands/builtinCommands";
import { runCommand } from "../workbench/commands/useCommands";

// WHAT A SANDBOX HAS ON INTENTIC BROWSER'S BAR (2026-12-25): what the view on screen would have in a header of its own
// (workbench/bar/barControls.ts), then the search over all of it, and its settings, which its logo opens where a rail draws
// one. Only what is wanted from every page of it and has no place of its own on the screen there: what a rail tile already
// says is not said again over it.
//
// THE MIDDLE IS ALWAYS A SEARCH: the view's own where it has one, and else the one over everything, so it is in one place
// from page to page and only what it looks through changes.

const SEARCH: BuiltinCommand = `workspace.goToAnything`;

/** Keeps them there while the shell is up; nothing anywhere else. */
export const useBrowserBar = (): void => {
    if (!browserHasBar()) {
        return;
    }
    const t = useT();
    const route = useRoute();
    const router = useRouter();
    const controls = computed<readonly BarControl[]>(() => {
        if (activeSandboxId.value === undefined) {
            return [];
        }
        const own = barControls.value;
        const isMiddle = barHasControls() && !own.some((control) => control.centre === true);
        return [
            ...own,
            {
                id: `search`,
                icon: `search`,
                label: t(`ui.searchBar.search`),
                ...(isMiddle ? { centre: true } : {}),
                press: () => void runCommand({ owner: `builtin`, command: SEARCH }, `menu`),
            },
            {
                id: `settings`,
                icon: `sliders-h`,
                label: t(`shared.settings`),
                on: isPage(route, `sandboxSettings`),
                press: () => void router.push(here(page.sandboxSettings())),
            },
        ];
    });
    const items = computed(() => controls.value.map(itemOf));
    let stop: (() => void) | undefined;
    onMounted(() => {
        stop = onBrowserBar((done) => carryOut(controls.value, done));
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
